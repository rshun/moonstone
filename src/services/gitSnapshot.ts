import { translate } from "../i18n/core.ts";
import type {
  BuildDiffFileEntry,
  BuildDiffSummary,
  GitChangeCategory,
  GitChangeScope,
  GitExecutionFileEntry,
  GitExecutionSnapshot,
  GitUncertainReason,
} from "../types/workbench.ts";

const MAX_BUILD_DIFF_TOTAL_CHARS = 48_000;
const MAX_BUILD_DIFF_FILE_CHARS = 12_000;
const MAX_BUILD_DIFF_FILES = 40;

const SENSITIVE_EXACT_NAMES = new Set([
  "id_rsa",
  "id_ed25519",
  "id_dsa",
  "id_ecdsa",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".htpasswd",
  "secrets.json",
  "secrets.yaml",
  "secrets.yml",
  "credentials.json",
]);

const SENSITIVE_EXTENSIONS = new Set([
  "pem",
  "key",
  "p12",
  "pfx",
  "jks",
  "keystore",
  "kdbx",
]);

const SAFE_ENV_TEMPLATES = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
]);

/**
 * Frontend mirror of Rust `project_files::is_sensitive_rel_path`.
 * Enforced both during snapshot comparison and before sending any diff/file list for AI review.
 */
export function isSensitiveRelPath(rawRelPath: string): boolean {
  const normalized = rawRelPath.trim().replace(/\\/g, "/");
  if (!normalized) return true;
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return true;
  for (const seg of segments) {
    if (seg.toLowerCase() === ".git") return true;
  }
  const fileName = segments[segments.length - 1].toLowerCase();
  if (SAFE_ENV_TEMPLATES.has(fileName)) return false;
  if (
    fileName === ".env" ||
    fileName.startsWith(".env.") ||
    fileName.endsWith(".env") ||
    SENSITIVE_EXACT_NAMES.has(fileName)
  ) {
    return true;
  }
  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx > 0 && dotIdx < fileName.length - 1) {
    const ext = fileName.slice(dotIdx + 1);
    if (SENSITIVE_EXTENSIONS.has(ext)) return true;
  }
  return false;
}

function normalizeSlashPath(p: string): string {
  return p.trim().replace(/\\/g, "/").replace(/\/+$/, "");
}

/**
 * Computes repo-relative directory prefixes that are approved for writing.
 * Returns `null` when the entire `repoRoot` is approved; returns an array of repo-relative
 * prefixes (e.g. `["packages/web", "shared"]`) when constrained to subdirectories.
 */
export function resolveApprovedRepoRelPrefixes(opts: {
  repoRoot: string;
  workDir: string;
  workDirRelPrefix?: string;
  authorizedWriteDirs?: readonly string[];
}): string[] | null {
  const repoNorm = normalizeSlashPath(opts.repoRoot);
  if (!repoNorm) return null;
  const isWinPath = /^[a-zA-Z]:/.test(repoNorm) || repoNorm.startsWith("//");
  const normCmp = (s: string) => (isWinPath ? s.toLowerCase() : s);
  const repoCmp = normCmp(repoNorm);

  const rawDirs =
    opts.authorizedWriteDirs && opts.authorizedWriteDirs.length > 0
      ? [...opts.authorizedWriteDirs]
      : opts.workDir
        ? [opts.workDir]
        : [];

  if (rawDirs.length === 0) {
    const fallbackPrefix = normalizeSlashPath(opts.workDirRelPrefix || "");
    return fallbackPrefix ? [fallbackPrefix] : null;
  }

  const prefixes: string[] = [];
  for (const rawDir of rawDirs) {
    const cleanDir = normalizeSlashPath(rawDir);
    if (!cleanDir) continue;
    const dirCmp = normCmp(cleanDir);
    if (dirCmp === repoCmp) {
      // Whole repo root is explicitly authorized
      return null;
    }
    if (dirCmp.startsWith(`${repoCmp}/`)) {
      const rel = cleanDir.slice(repoNorm.length + 1).replace(/^\/+|\/+$/g, "");
      if (!rel) return null;
      prefixes.push(rel);
    } else {
      // Relative path passed directly
      const isAbs = /^[a-zA-Z]:\//.test(cleanDir) || cleanDir.startsWith("/");
      if (!isAbs) {
        const base = normalizeSlashPath(opts.workDirRelPrefix || "");
        const combined = base ? `${base}/${cleanDir}` : cleanDir;
        prefixes.push(combined.replace(/^\/+|\/+$/g, ""));
      }
    }
  }

  if (prefixes.length === 0) {
    const fallbackPrefix = normalizeSlashPath(opts.workDirRelPrefix || "");
    return fallbackPrefix ? [fallbackPrefix] : null;
  }
  return Array.from(new Set(prefixes));
}

export function isRepoRelPathWithinPrefixes(
  relPath: string,
  approvedPrefixes: readonly string[] | null,
): boolean {
  if (approvedPrefixes === null) return true;
  if (approvedPrefixes.length === 0) return false;
  const clean = normalizeSlashPath(relPath);
  if (!clean || clean.split("/").includes("..")) return false;
  return approvedPrefixes.some((prefix) => {
    const p = normalizeSlashPath(prefix);
    if (!p) return true;
    return clean === p || clean.startsWith(`${p}/`);
  });
}

function formatEntryContent(
  entry: GitExecutionFileEntry,
  scope: GitChangeScope,
  maxChars: number,
): string {
  const parts: string[] = [];
  if (scope === "staged") {
    if (entry.stagedDiff) {
      parts.push(entry.stagedDiff);
    } else {
      parts.push(`[staged ${entry.indexStatus}${entry.worktreeStatus}] ${entry.relPath}`);
    }
  } else if (scope === "worktree") {
    if (entry.unstagedDiff) {
      parts.push(entry.unstagedDiff);
    } else if (entry.untrackedPreview) {
      parts.push(entry.untrackedPreview);
    } else {
      parts.push(`[worktree ${entry.indexStatus}${entry.worktreeStatus}] ${entry.relPath}`);
    }
  } else if (scope === "both") {
    if (entry.stagedDiff) {
      parts.push(`# Staged (index)\n${entry.stagedDiff}`);
    }
    if (entry.unstagedDiff) {
      parts.push(`# Unstaged (worktree)\n${entry.unstagedDiff}`);
    } else if (entry.untrackedPreview) {
      parts.push(entry.untrackedPreview);
    }
    if (parts.length === 0) {
      parts.push(`[${entry.indexStatus}${entry.worktreeStatus}] ${entry.relPath}`);
    }
  } else {
    if (entry.unstagedDiff) parts.push(entry.unstagedDiff);
    else if (entry.stagedDiff) parts.push(entry.stagedDiff);
    else if (entry.untrackedPreview) parts.push(entry.untrackedPreview);
    else parts.push(`[${entry.indexStatus}${entry.worktreeStatus}] ${entry.relPath}`);
  }

  const joined = parts.join("\n\n").trim();
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars)}\n… (truncated)`;
}

function isDigestVerifiable(entry: GitExecutionFileEntry): boolean {
  return entry.digestStatus === "ok" || entry.digestStatus === "missing";
}

export interface CompareGitSnapshotsOptions {
  authorizedWriteDirs?: readonly string[];
  externalInterference?: boolean;
  turnInterrupted?: boolean;
}

/**
 * Pure GIT-01 comparison of pre-execution (`before`) and post-execution (`after`) Git snapshots.
 * Covers Section 3.3, Section 3.6, P-06, R-07, R-18, and R-19.
 */
export function compareGitExecutionSnapshots(
  before: GitExecutionSnapshot | null | undefined,
  after: GitExecutionSnapshot | null | undefined,
  opts?: CompareGitSnapshotsOptions,
): BuildDiffSummary | undefined {
  // Non-Git repositories keep standard chat behavior without generating a Git change card.
  if (after && !after.isGitRepo && !after.error && (!before || !before.isGitRepo)) {
    return undefined;
  }
  if (!after && (!before || !before.isGitRepo)) {
    return undefined;
  }

  const capturedAt = after?.capturedAt || new Date().toISOString();
  const branch = after?.branch || before?.branch || "HEAD";
  const workDir = after?.workDir || before?.workDir || "";
  const repoRoot = after?.repoRoot || before?.repoRoot || workDir;

  const uncertainReasons: GitUncertainReason[] = [];
  if (!before || !after || Boolean(before.error) || Boolean(after.error)) {
    uncertainReasons.push("snapshot_failed");
  }
  if (before?.truncated || after?.truncated) {
    uncertainReasons.push("snapshot_truncated");
  }
  if (before && after && before.isGitRepo && after.isGitRepo) {
    if (before.branch !== after.branch) {
      uncertainReasons.push("branch_changed");
    }
    if ((before.headOid || null) !== (after.headOid || null)) {
      uncertainReasons.push("head_changed");
    }
  }
  if (opts?.externalInterference) {
    uncertainReasons.push("external_edit");
  }

  const hasGlobalUncertainty = uncertainReasons.length > 0;
  const approvedPrefixes = resolveApprovedRepoRelPrefixes({
    repoRoot,
    workDir,
    workDirRelPrefix: after?.workDirRelPrefix ?? before?.workDirRelPrefix,
    authorizedWriteDirs: opts?.authorizedWriteDirs,
  });

  let filteredSensitiveCount = Math.max(
    before?.filteredSensitiveCount ?? 0,
    after?.filteredSensitiveCount ?? 0,
  );

  const beforeMap = new Map<string, GitExecutionFileEntry>();
  for (const e of before?.entries || []) {
    if (isSensitiveRelPath(e.relPath) || (e.origRelPath && isSensitiveRelPath(e.origRelPath))) {
      filteredSensitiveCount += 1;
      continue;
    }
    beforeMap.set(e.relPath, e);
  }

  const afterMap = new Map<string, GitExecutionFileEntry>();
  for (const e of after?.entries || []) {
    if (isSensitiveRelPath(e.relPath) || (e.origRelPath && isSensitiveRelPath(e.origRelPath))) {
      filteredSensitiveCount += 1;
      continue;
    }
    afterMap.set(e.relPath, e);
  }

  const rawFiles: BuildDiffFileEntry[] = [];
  let usedChars = 0;

  // 1) Inspect all entries present in `after`
  for (const [relPath, aEntry] of afterMap.entries()) {
    if (rawFiles.length >= MAX_BUILD_DIFF_FILES) break;
    const bEntry = beforeMap.get(relPath);
    const statusCode = `${aEntry.indexStatus}${aEntry.worktreeStatus}`;
    const inScope =
      isRepoRelPathWithinPrefixes(relPath, approvedPrefixes) &&
      (!aEntry.origRelPath || isRepoRelPathWithinPrefixes(aEntry.origRelPath, approvedPrefixes));

    let category: GitChangeCategory;
    let changeScope: GitChangeScope = "worktree";
    let mixedChange = false;
    let fileUncertainReason: GitUncertainReason | undefined;

    if (!bEntry) {
      // Previously clean in `before`
      const hasStaged = aEntry.indexStatus !== " " && aEntry.indexStatus !== "?";
      const hasWorktree = aEntry.worktreeStatus !== " ";
      changeScope = hasStaged && hasWorktree ? "both" : hasStaged ? "staged" : "worktree";

      if (!isDigestVerifiable(aEntry)) {
        category = "uncertain";
        fileUncertainReason = "digest_incomplete";
      } else if (hasGlobalUncertainty) {
        category = "uncertain";
        fileUncertainReason = uncertainReasons[0];
        mixedChange = Boolean(opts?.externalInterference);
      } else {
        category = "added_in_turn";
      }
    } else {
      // Already dirty in `before`
      if (!isDigestVerifiable(bEntry) || !isDigestVerifiable(aEntry)) {
        category = "uncertain";
        fileUncertainReason = "digest_incomplete";
        changeScope = "both";
      } else {
        const worktreeChanged =
          bEntry.existsInWorktree !== aEntry.existsInWorktree ||
          (bEntry.worktreeSha256 || "") !== (aEntry.worktreeSha256 || "");
        const stagedChanged =
          (bEntry.indexOid || "") !== (aEntry.indexOid || "") ||
          bEntry.indexStatus !== aEntry.indexStatus;
        const renameChanged = (bEntry.origRelPath || "") !== (aEntry.origRelPath || "");

        if (!worktreeChanged && !stagedChanged && !renameChanged) {
          category = "preexisting_unchanged";
          changeScope = "none";
        } else {
          changeScope =
            worktreeChanged && stagedChanged
              ? "both"
              : stagedChanged
                ? "staged"
                : "worktree";
          // Mixed change when the modified plane already carried uncommitted edits before the turn
          const hadPriorWorktreeEdit = bEntry.worktreeStatus !== " ";
          const hadPriorStagedEdit = bEntry.indexStatus !== " " && bEntry.indexStatus !== "?";
          mixedChange =
            Boolean(opts?.externalInterference) ||
            (worktreeChanged && hadPriorWorktreeEdit) ||
            (stagedChanged && hadPriorStagedEdit);

          if (hasGlobalUncertainty) {
            category = "uncertain";
            fileUncertainReason = uncertainReasons[0];
          } else {
            category = "preexisting_changed";
          }
        }
      }
    }

    const outOfScope = category !== "preexisting_unchanged" && !inScope;
    const remaining = Math.max(256, MAX_BUILD_DIFF_TOTAL_CHARS - usedChars);
    const cap = Math.min(MAX_BUILD_DIFF_FILE_CHARS, remaining);
    const content =
      category === "preexisting_unchanged"
        ? `[${statusCode}] ${relPath}`
        : formatEntryContent(aEntry, changeScope, cap);
    const charCount = content.length;
    if (category !== "preexisting_unchanged") {
      usedChars += charCount;
    }

    const defaultSelectedForReview =
      category === "added_in_turn" ||
      (category === "preexisting_changed" && !opts?.externalInterference);

    if (fileUncertainReason && !uncertainReasons.includes(fileUncertainReason)) {
      uncertainReasons.push(fileUncertainReason);
    }

    rawFiles.push({
      relPath,
      ...(aEntry.origRelPath ? { origRelPath: aEntry.origRelPath } : {}),
      content,
      charCount,
      category,
      changeScope,
      mixedChange,
      outOfScope,
      ...(fileUncertainReason ? { uncertainReason: fileUncertainReason } : {}),
      defaultSelectedForReview,
      statusCode,
    });
  }

  // 2) Entries that were dirty in `before` and became clean in `after` (without HEAD/branch change)
  if (before && after && !uncertainReasons.includes("head_changed") && !uncertainReasons.includes("branch_changed")) {
    for (const [relPath, bEntry] of beforeMap.entries()) {
      if (afterMap.has(relPath) || rawFiles.length >= MAX_BUILD_DIFF_FILES) continue;
      // Skip if it was renamed to an entry in `after`
      const renamedIntoAfter = Array.from(afterMap.values()).some((a) => a.origRelPath === relPath);
      if (renamedIntoAfter) continue;

      const inScope = isRepoRelPathWithinPrefixes(relPath, approvedPrefixes);
      const category: GitChangeCategory = hasGlobalUncertainty ? "uncertain" : "preexisting_changed";
      const content = `[restored/clean] ${relPath} (was ${bEntry.indexStatus}${bEntry.worktreeStatus} before turn)`;
      rawFiles.push({
        relPath,
        content,
        charCount: content.length,
        category,
        changeScope: bEntry.indexStatus !== " " && bEntry.indexStatus !== "?" ? "both" : "worktree",
        mixedChange: true,
        outOfScope: !inScope,
        ...(hasGlobalUncertainty ? { uncertainReason: uncertainReasons[0] } : {}),
        defaultSelectedForReview: !hasGlobalUncertainty,
        statusCode: "  ",
      });
    }
  }

  // Sort: out-of-scope & turn changes first, preexisting_unchanged last
  const catOrder: Record<GitChangeCategory, number> = {
    added_in_turn: 0,
    preexisting_changed: 1,
    uncertain: 2,
    preexisting_unchanged: 3,
  };
  rawFiles.sort((a, b) => {
    if (Boolean(a.outOfScope) !== Boolean(b.outOfScope)) return a.outOfScope ? -1 : 1;
    const ca = catOrder[a.category || "added_in_turn"];
    const cb = catOrder[b.category || "added_in_turn"];
    if (ca !== cb) return ca - cb;
    return a.relPath.localeCompare(b.relPath);
  });

  const activeChangedFiles = rawFiles.filter((f) => f.category !== "preexisting_unchanged");
  const outOfScopeCount = activeChangedFiles.filter((f) => f.outOfScope).length;
  const headOrBranchChanged =
    uncertainReasons.includes("head_changed") || uncertainReasons.includes("branch_changed");

  let outcome: NonNullable<BuildDiffSummary["outcome"]>;
  if (headOrBranchChanged) {
    outcome = "head_or_branch_changed";
  } else if (uncertainReasons.length > 0) {
    outcome = "uncertain";
  } else if (activeChangedFiles.length > 0) {
    outcome = "changes_detected";
  } else {
    outcome = "no_net_change";
  }

  // When a turn was interrupted/failed and there are zero changes and no uncertainty, omit empty card
  if (opts?.turnInterrupted && outcome === "no_net_change" && rawFiles.length === 0) {
    return undefined;
  }

  const totalChars = rawFiles.reduce((sum, f) => sum + f.charCount, 0);

  return {
    branch,
    ...(before?.branch ? { beforeBranch: before.branch } : {}),
    beforeHeadOid: before?.headOid ?? null,
    afterHeadOid: after?.headOid ?? null,
    repoRoot,
    workDir,
    kind: "snapshot_v2",
    outcome,
    ...(uncertainReasons.length > 0 ? { uncertainReasons } : {}),
    ...(outOfScopeCount > 0 ? { outOfScopeCount } : {}),
    ...(opts?.turnInterrupted ? { turnInterrupted: true } : {}),
    files: rawFiles,
    totalChars,
    filteredSensitiveCount,
    capturedAt,
  };
}

/**
 * Formats selected files from a BuildDiffSummary for AI code review.
 * Re-enforces `isSensitiveRelPath` and annotates mixed/staged/uncertain attribution caveats (R-07 / Section 3.3).
 */
export function buildReviewPayloadFromSummary(
  summary: BuildDiffSummary,
  opts?: {
    selectedPaths?: ReadonlySet<string> | readonly string[];
    locale?: "zh-CN" | "en";
  },
): {
  includedFiles: BuildDiffFileEntry[];
  fileListMarkdown: string;
  diffBody: string;
  attributionNotes: string[];
} {
  const loc = opts?.locale === "en" ? "en" : "zh-CN";
  const explicitSet = opts?.selectedPaths
    ? opts.selectedPaths instanceof Set
      ? opts.selectedPaths
      : new Set(opts.selectedPaths)
    : null;

  const includedFiles = summary.files.filter((f) => {
    if (isSensitiveRelPath(f.relPath)) return false;
    if (f.origRelPath && isSensitiveRelPath(f.origRelPath)) return false;
    if (explicitSet) return explicitSet.has(f.relPath);
    if (f.defaultSelectedForReview !== undefined) return f.defaultSelectedForReview;
    return f.category !== "preexisting_unchanged";
  });

  const fileLines: string[] = [];
  for (const f of includedFiles) {
    const tags: string[] = [];
    if (f.category === "added_in_turn") {
      tags.push(translate(loc, "msg.buildDiffCatAdded"));
    } else if (f.category === "preexisting_changed") {
      tags.push(translate(loc, "msg.buildDiffCatPreChanged"));
    } else if (f.category === "uncertain") {
      tags.push(translate(loc, "msg.buildDiffCatUncertain"));
    } else if (f.category === "preexisting_unchanged") {
      tags.push(translate(loc, "msg.buildDiffCatPreUnchanged"));
    }
    if (f.changeScope === "staged") {
      tags.push(translate(loc, "msg.buildDiffScopeStaged"));
    } else if (f.changeScope === "both") {
      tags.push(translate(loc, "msg.buildDiffScopeBoth"));
    }
    if (f.mixedChange) {
      tags.push(translate(loc, "msg.buildDiffReviewMixedTag"));
    }
    if (f.outOfScope) {
      tags.push(translate(loc, "msg.buildDiffOutOfScopeTag"));
    }
    const suffix = tags.length > 0 ? ` (${tags.join(", ")})` : "";
    fileLines.push(`- ${f.relPath}${suffix}`);
  }

  const attributionNotes: string[] = [];
  if (
    summary.beforeHeadOid !== undefined &&
    summary.afterHeadOid !== undefined &&
    summary.beforeHeadOid !== summary.afterHeadOid
  ) {
    const bShort = summary.beforeHeadOid
      ? summary.beforeHeadOid.slice(0, 7)
      : translate(loc, "msg.buildDiffUnbornHead");
    const aShort = summary.afterHeadOid
      ? summary.afterHeadOid.slice(0, 7)
      : translate(loc, "msg.buildDiffUnbornHead");
    attributionNotes.push(
      translate(loc, "msg.buildDiffReviewNoteHead", { before: bShort, after: aShort }),
    );
  }
  if (summary.beforeBranch && summary.beforeBranch !== summary.branch) {
    attributionNotes.push(
      translate(loc, "msg.buildDiffReviewNoteBranch", {
        before: summary.beforeBranch,
        after: summary.branch,
      }),
    );
  }
  if (
    includedFiles.some((f) => f.mixedChange) ||
    summary.uncertainReasons?.includes("external_edit")
  ) {
    attributionNotes.push(translate(loc, "msg.buildDiffReviewNoteMixed"));
  }
  if ((summary.outOfScopeCount ?? 0) > 0) {
    attributionNotes.push(
      translate(loc, "msg.buildDiffReviewNoteOutOfScope", {
        count: summary.outOfScopeCount ?? 0,
      }),
    );
  }

  return {
    includedFiles,
    fileListMarkdown: fileLines.join("\n"),
    diffBody: includedFiles.map((f) => f.content).join("\n\n"),
    attributionNotes,
  };
}
