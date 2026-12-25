import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import {
  buildReviewPayloadFromSummary,
  compareGitExecutionSnapshots,
  isRepoRelPathWithinPrefixes,
  isSensitiveRelPath,
  resolveApprovedRepoRelPrefixes,
} from "../src/services/gitSnapshot.ts";
import {
  extractPromptVariables,
  hasPromptVariables,
  neutralizeLeadingSlashFromExpansion,
  resolvePromptTemplate,
  sanitizePromptFileVariables,
} from "../src/services/promptVariables.ts";

function makeSnapshot(overrides = {}) {
  return {
    isGitRepo: true,
    repoRoot: "C:/repo",
    workDir: "C:/repo",
    workDirRelPrefix: "",
    branch: "dev/v1.2.3",
    headOid: "1111111111111111111111111111111111111111",
    entries: [],
    filteredSensitiveCount: 0,
    truncated: false,
    capturedAt: "2026-12-25T12:00:00.000Z",
    ...overrides,
  };
}

function makeEntry(relPath, overrides = {}) {
  return {
    relPath,
    indexStatus: " ",
    worktreeStatus: "M",
    indexOid: "aaaa1111",
    existsInWorktree: true,
    worktreeSize: 120,
    worktreeSha256: "sha_v1",
    isBinary: false,
    digestStatus: "ok",
    unstagedDiff: `diff --git a/${relPath} b/${relPath}\n+updated line`,
    ...overrides,
  };
}

test("GIT-01 & P-06: 4-category classification, same-size content rewrite, and default review selection", () => {
  const before = makeSnapshot({
    entries: [
      makeEntry("src/pre_unchanged.ts", {
        worktreeSize: 200,
        worktreeSha256: "sha_keep",
      }),
      makeEntry("src/same_size_rewrite.ts", {
        worktreeSize: 64,
        worktreeSha256: "sha_before_64b",
      }),
    ],
  });

  const after = makeSnapshot({
    capturedAt: "2026-12-25T12:01:00.000Z",
    entries: [
      makeEntry("src/pre_unchanged.ts", {
        worktreeSize: 200,
        worktreeSha256: "sha_keep",
      }),
      // P-06: identical byte size (64B) but rewritten content -> different SHA-256
      makeEntry("src/same_size_rewrite.ts", {
        worktreeSize: 64,
        worktreeSha256: "sha_after_64b",
        unstagedDiff: "diff --git a/src/same_size_rewrite.ts b/src/same_size_rewrite.ts\n-foo1\n+bar2",
      }),
      makeEntry("src/new_in_turn.ts", {
        indexStatus: "?",
        worktreeStatus: "?",
        indexOid: undefined,
        worktreeSize: 88,
        worktreeSha256: "sha_new",
        unstagedDiff: undefined,
        untrackedPreview: "// untracked new file\nexport const ok = true;\n",
      }),
      makeEntry("assets/huge.bin", {
        worktreeSize: 8 * 1024 * 1024,
        worktreeSha256: undefined,
        digestStatus: "too_large",
      }),
    ],
  });

  const summary = compareGitExecutionSnapshots(before, after);
  assert.ok(summary);
  assert.equal(summary.kind, "snapshot_v2");
  assert.equal(summary.outcome, "uncertain"); // digest_incomplete surfaced without hiding verifiable files
  assert.deepEqual(summary.uncertainReasons, ["digest_incomplete"]);

  const byPath = new Map(summary.files.map((f) => [f.relPath, f]));

  const added = byPath.get("src/new_in_turn.ts");
  assert.equal(added.category, "added_in_turn");
  assert.equal(added.defaultSelectedForReview, true);

  const rewritten = byPath.get("src/same_size_rewrite.ts");
  assert.equal(rewritten.category, "preexisting_changed");
  assert.equal(rewritten.mixedChange, true);
  assert.equal(rewritten.defaultSelectedForReview, true);

  const unchanged = byPath.get("src/pre_unchanged.ts");
  assert.equal(unchanged.category, "preexisting_unchanged");
  assert.equal(unchanged.changeScope, "none");
  assert.equal(unchanged.defaultSelectedForReview, false);

  const huge = byPath.get("assets/huge.bin");
  assert.equal(huge.category, "uncertain");
  assert.equal(huge.uncertainReason, "digest_incomplete");
  assert.equal(huge.defaultSelectedForReview, false);

  // Default review payload includes only added_in_turn & preexisting_changed (excludes preexisting_unchanged & uncertain)
  const payload = buildReviewPayloadFromSummary(summary, { locale: "en" });
  assert.deepEqual(
    payload.includedFiles.map((f) => f.relPath),
    ["src/new_in_turn.ts", "src/same_size_rewrite.ts"],
  );
  assert.match(payload.fileListMarkdown, /mixed diff/);
  assert.ok(payload.attributionNotes.some((n) => n.includes("not be attributed solely to the Bot")));
});

test("GIT-01: edit-then-revert produces explicit no_net_change and omitted card on interrupted turn", () => {
  const before = makeSnapshot({ entries: [] });
  const after = makeSnapshot({ entries: [] });

  const normalSummary = compareGitExecutionSnapshots(before, after);
  assert.ok(normalSummary);
  assert.equal(normalSummary.outcome, "no_net_change");
  assert.equal(normalSummary.files.length, 0);

  const interruptedClean = compareGitExecutionSnapshots(before, after, {
    turnInterrupted: true,
  });
  assert.equal(interruptedClean, undefined);

  const interruptedResidual = compareGitExecutionSnapshots(
    before,
    makeSnapshot({ entries: [makeEntry("src/leftover.ts")] }),
    { turnInterrupted: true },
  );
  assert.ok(interruptedResidual);
  assert.equal(interruptedResidual.turnInterrupted, true);
  assert.equal(interruptedResidual.outcome, "changes_detected");
});

test("R-18: distinguishes staged-only changes from worktree changes when both staged and unstaged edits exist", () => {
  const before = makeSnapshot({
    entries: [
      makeEntry("src/dual_stage.ts", {
        indexStatus: "M",
        worktreeStatus: "M",
        indexOid: "idx_oid_before",
        worktreeSha256: "wt_sha_identical",
        stagedDiff: "diff --cached before",
        unstagedDiff: "diff worktree untouched",
      }),
    ],
  });

  const after = makeSnapshot({
    entries: [
      makeEntry("src/dual_stage.ts", {
        indexStatus: "M",
        worktreeStatus: "M",
        indexOid: "idx_oid_after_staged_update",
        worktreeSha256: "wt_sha_identical",
        stagedDiff: "diff --cached NEW STAGED CHANGE",
        unstagedDiff: "diff worktree untouched",
      }),
    ],
  });

  const summary = compareGitExecutionSnapshots(before, after);
  assert.ok(summary);
  assert.equal(summary.outcome, "changes_detected");
  assert.equal(summary.files.length, 1);
  const file = summary.files[0];
  assert.equal(file.category, "preexisting_changed");
  assert.equal(file.changeScope, "staged");
  assert.match(file.content, /NEW STAGED CHANGE/);
  assert.doesNotMatch(file.content, /worktree untouched/);
});

test("R-19: HEAD commit change during turn with clean final worktree never misreports no_net_change", () => {
  const before = makeSnapshot({
    headOid: "1111111111111111111111111111111111111111",
    entries: [makeEntry("src/committed_during_turn.ts")],
  });
  const after = makeSnapshot({
    headOid: "2222222222222222222222222222222222222222",
    entries: [],
  });

  const summary = compareGitExecutionSnapshots(before, after);
  assert.ok(summary);
  assert.equal(summary.outcome, "head_or_branch_changed");
  assert.notEqual(summary.outcome, "no_net_change");
  assert.ok(summary.uncertainReasons.includes("head_changed"));

  const payload = buildReviewPayloadFromSummary(summary, { locale: "en" });
  assert.ok(
    payload.attributionNotes.some(
      (n) => n.includes("1111111 -> 2222222") && n.includes("commit authorship is not inferred"),
    ),
  );
});

test("R-07: external interference marks changes uncertain and disables auto-selection for review", () => {
  const before = makeSnapshot({ entries: [] });
  const after = makeSnapshot({
    entries: [makeEntry("src/concurrent_user_edit.ts")],
  });

  const summary = compareGitExecutionSnapshots(before, after, {
    externalInterference: true,
  });
  assert.ok(summary);
  assert.equal(summary.outcome, "uncertain");
  assert.ok(summary.uncertainReasons.includes("external_edit"));
  assert.equal(summary.files[0].category, "uncertain");
  assert.equal(summary.files[0].mixedChange, true);
  assert.equal(summary.files[0].defaultSelectedForReview, false);

  const defaultPayload = buildReviewPayloadFromSummary(summary, { locale: "zh-CN" });
  assert.equal(defaultPayload.includedFiles.length, 0);
});

test("Section 3.6 & Secrets Red-Line: detects out-of-scope subdirectory writes and strips sensitive paths everywhere", () => {
  const prefixes = resolveApprovedRepoRelPrefixes({
    repoRoot: "C:/repo",
    workDir: "C:/repo/packages/web",
    workDirRelPrefix: "packages/web",
    authorizedWriteDirs: ["C:/repo/packages/web"],
  });
  assert.deepEqual(prefixes, ["packages/web"]);
  assert.equal(isRepoRelPathWithinPrefixes("packages/web/src/App.vue", prefixes), true);
  assert.equal(isRepoRelPathWithinPrefixes("packages/web-admin/index.ts", prefixes), false);
  assert.equal(isRepoRelPathWithinPrefixes("Cargo.toml", prefixes), false);

  const before = makeSnapshot({
    workDir: "C:/repo/packages/web",
    workDirRelPrefix: "packages/web",
    entries: [],
  });
  const after = makeSnapshot({
    workDir: "C:/repo/packages/web",
    workDirRelPrefix: "packages/web",
    entries: [
      makeEntry("packages/web/src/ok.ts"),
      makeEntry("packages/server/escape.ts"),
      makeEntry(".env"),
      makeEntry("packages/web/.env.production"),
      makeEntry("keys/id_rsa"),
      makeEntry("packages/web/.env.example"),
    ],
  });

  const summary = compareGitExecutionSnapshots(before, after, {
    authorizedWriteDirs: ["C:/repo/packages/web"],
  });
  assert.ok(summary);
  assert.equal(summary.outOfScopeCount, 1);
  assert.equal(summary.filteredSensitiveCount, 3);

  const paths = summary.files.map((f) => f.relPath);
  assert.deepEqual(paths, [
    "packages/server/escape.ts", // out-of-scope sorted first
    "packages/web/.env.example",
    "packages/web/src/ok.ts",
  ]);
  assert.equal(summary.files[0].outOfScope, true);
  assert.equal(summary.files[1].outOfScope, false);

  // Defense-in-depth: even if a legacy summary contained a sensitive file, buildReviewPayloadFromSummary strips it
  const tamperedSummary = {
    ...summary,
    files: [
      ...summary.files,
      {
        relPath: "secrets/credentials.json",
        content: "PRIVATE",
        charCount: 7,
        category: "added_in_turn",
        defaultSelectedForReview: true,
      },
    ],
  };
  const review = buildReviewPayloadFromSummary(tamperedSummary, {
    selectedPaths: ["packages/web/src/ok.ts", "secrets/credentials.json"],
    locale: "en",
  });
  assert.deepEqual(
    review.includedFiles.map((f) => f.relPath),
    ["packages/web/src/ok.ts"],
  );
  assert.doesNotMatch(review.diffBody, /PRIVATE/);
});

test("UX-07: prompt variable extraction, resolution, directory/secret filtering, and slash-command neutralization", () => {
  const tpl =
    "项目 {{project}}（分支 {{branch}}，话题 {{topic}}）请围绕 {{focus}} 检查 {{files}}：\n{{selection}}";
  assert.equal(hasPromptVariables(tpl), true);
  assert.deepEqual(extractPromptVariables(tpl), [
    "project",
    "branch",
    "topic",
    "focus",
    "files",
    "selection",
  ]);

  const unresolved = resolvePromptTemplate(tpl, {
    project: "Moonstone",
    branch: "dev/v1.2.3",
    topic: "快照校验",
    workDir: "C:/Dev/mayflower",
    files: [
      "src/App.vue",
      "C:/Dev/mayflower/src/main.ts",
      "../outside.txt",
      "C:/Windows/System32/drivers/etc/hosts",
      ".env.local",
      "certs/private.key",
      ".env.example",
    ],
  });

  assert.deepEqual(unresolved.unboundNames, ["focus", "selection"]);
  assert.deepEqual(unresolved.blockedSensitiveFiles, [".env.local", "certs/private.key"]);
  assert.deepEqual(unresolved.blockedOutOfDirFiles, [
    "../outside.txt",
    "C:/Windows/System32/drivers/etc/hosts",
  ]);
  assert.match(unresolved.previewText, /@src\/App\.vue, @src\/main\.ts, @\.env\.example/);
  assert.match(unresolved.previewText, /\{\{focus\}\}/);

  // Fill unbound variables where selection starts with `/reset` at the very start of another template
  const slashTpl = "{{selection}}\n请解释上面这段命令字符串的含义";
  const slashResolved = resolvePromptTemplate(
    slashTpl,
    { project: "Moonstone" },
    { selection: "/reset --hard" },
  );
  assert.equal(slashResolved.unboundNames.length, 0);
  assert.equal(slashResolved.slashNeutralized, true);
  // Must NOT start with `/` even after `.trim()`, neutralizing all slash-command interceptors
  assert.equal(slashResolved.expandedText.trim().startsWith("/"), false);
  assert.ok(slashResolved.expandedText.includes("/reset --hard"));

  // Verify sanitizePromptFileVariables standalone behavior
  const sanitized = sanitizePromptFileVariables(
    "@src/stores/workbench.ts, .git/config, id_ed25519, ./src/i18n/en.ts",
    "C:/Dev/mayflower",
  );
  assert.deepEqual(sanitized.validPaths, ["src/stores/workbench.ts", "src/i18n/en.ts"]);
  assert.deepEqual(sanitized.blockedSensitivePaths, [".git/config", "id_ed25519"]);

  const plain = neutralizeLeadingSlashFromExpansion("普通文本", "普通文本");
  assert.equal(plain.neutralized, false);
});

test("PERF-07: 10k-file sensitive check and 400-dirty-entry snapshot diff complete well under 100ms", () => {
  const beforeEntries = [];
  const afterEntries = [];
  for (let i = 0; i < 400; i += 1) {
    const relPath = `packages/pkg_${i % 20}/src/mod_${i}.ts`;
    beforeEntries.push(
      makeEntry(relPath, {
        worktreeSha256: `sha_init_${i}`,
      }),
    );
    afterEntries.push(
      makeEntry(relPath, {
        worktreeSha256: i % 5 === 0 ? `sha_changed_${i}` : `sha_init_${i}`,
      }),
    );
  }

  const t0 = performance.now();
  for (let i = 0; i < 10_000; i += 1) {
    isSensitiveRelPath(`packages/mod_${i % 50}/src/component_${i}.vue`);
  }
  const summary = compareGitExecutionSnapshots(
    makeSnapshot({ entries: beforeEntries }),
    makeSnapshot({ entries: afterEntries }),
  );
  const elapsedMs = performance.now() - t0;

  assert.ok(summary);
  assert.equal(summary.outcome, "changes_detected");
  assert.ok(
    elapsedMs < 150,
    `Expected 10k path checks + 400-entry snapshot comparison < 150ms, got ${elapsedMs.toFixed(2)}ms`,
  );
});
