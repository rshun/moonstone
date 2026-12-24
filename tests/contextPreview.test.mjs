import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import { createPinia, setActivePinia } from "pinia";
import {
  applyTurnExclusionPreset,
  buildBotSendSnapshot,
  buildDirectHostPromptPreview,
  buildSendSnapshotBundle,
  createSharedPreviewMaterials,
  createSingleUseSnapshotApproval,
  formatBotSnapshotForClipboard,
  verifySnapshotBundleFreshness,
} from "../src/services/contextPreview.ts";

const CHAT = "req:default:proj_m5:req_m5";

test("R-16 (P-03): excluded source messages never leak back via auto-derived summaries, linked anchors, or unverified/edited legacy reports unless scoped single-turn retention is confirmed per Bot", () => {
  const UNIQUE_MARKER = "UNIQUE_EXCLUDED_MARKER_R16_998877";

  const baseHistory = [
    {
      id: "u_secret",
      chatId: CHAT,
      senderType: "user",
      senderName: "You",
      text: `Please analyze ${UNIQUE_MARKER}`,
      apiRecipients: ["bot_a", "bot_b"],
      excludeFromContext: true,
      createdAt: "2026-12-23T01:00:00.000Z",
    },
    {
      id: "b_reply",
      chatId: CHAT,
      botId: "bot_a",
      senderType: "bot",
      senderName: "BotA",
      text: "Here is a safe general architecture note.",
      triggerMessageId: "u_secret",
      createdAt: "2026-12-23T01:01:00.000Z",
    },
  ];

  // Case 1: Linked auto-derived anchor (`summarySourceIds` includes `u_secret`, `!summaryEdited`) -> automatically excluded as a whole
  const linkedAnchorHistory = [
    ...baseHistory,
    {
      id: "rep_linked",
      kind: "context_divider",
      chatId: CHAT,
      senderType: "system",
      senderName: "System",
      text: "Meeting Report (2 messages)",
      summary: `Auto summary mentioning ${UNIQUE_MARKER}`,
      summaryMode: "meeting_report",
      summarySourceIds: ["u_secret", "b_reply"],
      summaryEdited: false,
      useAsContextAnchor: true,
      createdAt: "2026-12-23T01:02:00.000Z",
    },
    {
      id: "u_post",
      chatId: CHAT,
      senderType: "user",
      senderName: "You",
      text: "Continue design",
      apiRecipients: ["bot_a"],
      createdAt: "2026-12-23T01:03:00.000Z",
    },
  ];

  const botASpec = {
    bot: {
      id: "bot_a",
      name: "DeepSeek-A",
      avatar: "🤖",
      color: "#3b82f6",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "dsa" },
    },
    chatSystemPrompt: "Be concise.",
    resolvedModelId: "deepseek-chat",
    resolvedModelLabel: "deepseek-chat",
    shouldEnableMcp: false,
    sequentialOrderIndex: 0,
    precedingSequentialBots: [],
  };
  const botBSpec = {
    ...botASpec,
    bot: {
      ...botASpec.bot,
      id: "bot_b",
      name: "Claude-B",
      api: { provider: "anthropic", keyEnv: "ANTHROPIC_API_KEY", model: "claude-sonnet-4-5", handle: "clb" },
    },
    resolvedModelId: "claude-sonnet-4-5",
    resolvedModelLabel: "claude-sonnet-4-5",
  };

  const sharedLinked = createSharedPreviewMaterials({
    chatId: CHAT,
    isPrivate: false,
    isTopicChat: true,
    rawUserText: "Next step?",
    projectBgEnabled: false,
    shareGroupContext: true,
    peerPolicy: "compact",
    budgetPreset: "standard",
    dispatchMode: "parallel",
    history: linkedAnchorHistory,
  });

  const snapLinked = buildBotSendSnapshot(sharedLinked, botASpec);
  assert.equal(snapLinked.anchorStatus, "excluded_tainted_source");
  const joinedLinked = snapLinked.turns.map((t) => t.content).join("\n");
  assert.equal(
    joinedLinked.includes(UNIQUE_MARKER),
    false,
    "linked auto-summary tainted by excluded message must never enter request",
  );

  // Case 2: Legacy report missing `summarySourceIds` (or manually edited report) -> blocked by default with disclosure;
  // confirming retention applies ONLY to Bot A in this turn, leaving Bot B blocked!
  const legacyAnchorHistory = [
    ...baseHistory,
    {
      id: "rep_legacy",
      kind: "context_divider",
      chatId: CHAT,
      senderType: "system",
      senderName: "System",
      text: "Legacy Report",
      summary: `Legacy report body possibly containing ${UNIQUE_MARKER}`,
      summaryMode: "meeting_report",
      useAsContextAnchor: true,
      createdAt: "2026-12-23T01:02:00.000Z",
    },
  ];

  const sharedLegacy = createSharedPreviewMaterials({
    chatId: CHAT,
    isPrivate: false,
    isTopicChat: true,
    rawUserText: "Review status",
    projectBgEnabled: false,
    shareGroupContext: true,
    peerPolicy: "compact",
    budgetPreset: "standard",
    dispatchMode: "parallel",
    history: legacyAnchorHistory,
  });

  const defaultBundle = buildSendSnapshotBundle({
    bundleId: "b_r16_default",
    shared: sharedLegacy,
    targets: [botASpec, botBSpec],
  });
  assert.equal(defaultBundle.byBotId.bot_a.anchorStatus, "blocked_unverified_report");
  assert.ok(defaultBundle.byBotId.bot_a.unverifiedReport);
  assert.equal(defaultBundle.byBotId.bot_a.unverifiedReport.retainedForThisBot, false);
  assert.equal(
    defaultBundle.byBotId.bot_a.turns.some((t) => t.content.includes(UNIQUE_MARKER)),
    false,
    "unverified legacy report must be excluded by default",
  );

  // Explicitly confirm retaining `rep_legacy` ONLY for `bot_a` in this turn
  const scopedConfirmedBundle = buildSendSnapshotBundle({
    bundleId: "b_r16_scoped",
    shared: sharedLegacy,
    targets: [botASpec, botBSpec],
    exclusionsByBotId: {
      bot_a: { confirmedRetainReportIds: ["rep_legacy"] },
    },
  });
  assert.equal(scopedConfirmedBundle.byBotId.bot_a.anchorStatus, "retained_unverified_report");
  assert.equal(
    scopedConfirmedBundle.byBotId.bot_a.turns.some((t) => t.content.includes(UNIQUE_MARKER)),
    true,
    "explicitly confirmed recipient receives selected legacy report",
  );
  assert.equal(scopedConfirmedBundle.byBotId.bot_b.anchorStatus, "blocked_unverified_report");
  assert.equal(
    scopedConfirmedBundle.byBotId.bot_b.turns.some((t) => t.content.includes(UNIQUE_MARKER)),
    false,
    "confirmation for Bot A must never leak legacy report to Bot B",
  );
});

test("R-30 (P-13): 5 Bots with Skills, Git summary, CLI host prompts, and shared large attachment share immutable materials, isolate per-Bot exclusions, disclose unknown items, and release references on cancel", () => {
  const bigAttachmentBody = Array.from(
    { length: 1200 },
    (_, i) => `export const SPEC_LINE_${i} = "SHARED_LARGE_ATTACHMENT_PAYLOAD_${i}";`,
  ).join("\n"); // ~82 KB
  const gitSummary =
    "Host-provided read-only Git summary. Never run git or read .git/. Current branch = dev/v1.2.0. 2 changes (M src/app.ts).\n";

  const history = [
    {
      id: "u1",
      chatId: CHAT,
      senderType: "user",
      senderName: "You",
      text: "Compare caching approaches",
      apiRecipients: ["b_codex", "b_agy", "b_ds", "b_claude"],
      createdAt: "2026-12-23T02:00:00.000Z",
    },
    {
      id: "r_peer",
      chatId: CHAT,
      botId: "b_ds",
      senderType: "bot",
      senderName: "DeepSeek",
      text: "PEER_REPLY_FROM_DEEPSEEK_MARKER",
      triggerMessageId: "u1",
      createdAt: "2026-12-23T02:01:00.000Z",
    },
  ];

  const targets = [
    {
      bot: {
        id: "b_codex",
        name: "Codex",
        avatar: "⚡",
        color: "#10a37f",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "codex", keyEnv: "", model: "", handle: "codex", directMode: "plan" },
      },
      chatSystemPrompt: "Architecture review mode.",
      resolvedModelId: "",
      resolvedModelLabel: "CLI Default",
      shouldEnableMcp: false,
      sequentialOrderIndex: 0,
      precedingSequentialBots: [],
    },
    {
      bot: {
        id: "b_agy",
        name: "Antigravity",
        avatar: "🚀",
        color: "#3b82f6",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "antigravity", keyEnv: "", model: "gemini-3-pro", handle: "agy", directMode: "plan" },
      },
      chatSystemPrompt: "Architecture review mode.",
      resolvedModelId: "gemini-3-pro",
      resolvedModelLabel: "gemini-3-pro",
      shouldEnableMcp: false,
      sequentialOrderIndex: 1,
      precedingSequentialBots: [{ id: "b_codex", name: "Codex" }],
    },
    {
      bot: {
        id: "b_ds",
        name: "DeepSeek",
        avatar: "🐋",
        color: "#0ea5e9",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "ds" },
      },
      chatSystemPrompt: "Architecture review mode.",
      resolvedModelId: "deepseek-chat",
      resolvedModelLabel: "deepseek-chat",
      shouldEnableMcp: true,
      sequentialOrderIndex: 2,
      precedingSequentialBots: [
        { id: "b_codex", name: "Codex" },
        { id: "b_agy", name: "Antigravity" },
      ],
    },
    {
      bot: {
        id: "b_claude",
        name: "Claude",
        avatar: "✴️",
        color: "#d97757",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "anthropic", keyEnv: "ANTHROPIC_API_KEY", model: "claude-sonnet-4-5", handle: "claude" },
      },
      chatSystemPrompt: "Architecture review mode.",
      resolvedModelId: "claude-sonnet-4-5",
      resolvedModelLabel: "claude-sonnet-4-5",
      shouldEnableMcp: false,
      sequentialOrderIndex: 3,
      precedingSequentialBots: [
        { id: "b_codex", name: "Codex" },
        { id: "b_agy", name: "Antigravity" },
        { id: "b_ds", name: "DeepSeek" },
      ],
    },
    {
      bot: {
        id: "b_local",
        name: "LocalAgent",
        avatar: "🛠️",
        color: "#14b8a6",
        host: "127.0.0.1",
        port: 19800,
        token: "your_token_here",
        enabled: true,
        engine: "agent-bot",
      },
      chatSystemPrompt: "",
      resolvedModelId: "agent-bot",
      resolvedModelLabel: "agent-bot",
      shouldEnableMcp: false,
      sequentialOrderIndex: 4,
      precedingSequentialBots: [
        { id: "b_codex", name: "Codex" },
        { id: "b_agy", name: "Antigravity" },
        { id: "b_ds", name: "DeepSeek" },
        { id: "b_claude", name: "Claude" },
      ],
    },
  ];

  const shared = createSharedPreviewMaterials({
    chatId: CHAT,
    isPrivate: false,
    isTopicChat: true,
    rawUserText: "FINAL_USER_QUESTION_R30",
    project: {
      id: "proj_m5",
      groupId: "default",
      name: "Moonstone",
      workDir: "C:\\Dev\\RepoM5",
      background: "PROJECT_BG_MARKER_R30",
      writeDirs: [],
      archived: false,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    projectBgEnabled: true,
    shareGroupContext: true,
    peerPolicy: "compact",
    budgetPreset: "large",
    dispatchMode: "sequential",
    gitBranch: "dev/v1.2.0",
    readonlyGitHeadSummary: gitSummary,
    activeSkills: [
      {
        name: "arch-checklist",
        scope: "project",
        content: "ACTIVE_SKILL_CHECKLIST_MARKER_R30",
      },
    ],
    attachments: [
      {
        id: "staged:0:big-spec.ts",
        source: "staged_file",
        label: "big-spec.ts",
        mime: "text/typescript",
        size: bigAttachmentBody.length,
        isImage: false,
        textContent: bigAttachmentBody,
      },
    ],
    history,
  });

  // Shared materials are deeply frozen and shared by reference
  assert.equal(Object.isFrozen(shared), true);
  assert.equal(Object.isFrozen(shared.attachments), true);

  // Per-Bot distinct exclusions:
  // - b_codex: full default (includes Skill, Git summary, CLI host prompt, Project BG, peer reply, big attachment)
  // - b_agy: "only_current" preset + excludes big attachment
  // - b_ds: "exclude_peers" preset + excludes active Skill ( wait: r_peer is b_ds's own reply! Let's check b_claude for exclude_peers!)
  // - b_claude: "exclude_peers" preset (excludes b_ds's PEER_REPLY_FROM_DEEPSEEK_MARKER)
  // - b_local: excludes big attachment
  const agyOnlyCurrent = applyTurnExclusionPreset("only_current", shared, "b_agy", {
    excludedAttachmentIds: ["staged:0:big-spec.ts"],
  });
  const claudeNoPeers = applyTurnExclusionPreset("exclude_peers", shared, "b_claude");

  let lastBundle = null;
  for (let cycle = 0; cycle < 6; cycle += 1) {
    const bundle = buildSendSnapshotBundle({
      bundleId: `r30_cycle_${cycle}`,
      shared,
      targets,
      exclusionsByBotId: {
        b_agy: agyOnlyCurrent,
        b_ds: { excludedSkillNames: ["arch-checklist"] },
        b_claude: claudeNoPeers,
        b_local: { excludedAttachmentIds: ["staged:0:big-spec.ts"] },
      },
    });
    const approval = createSingleUseSnapshotApproval(bundle);
    assert.equal(approval.peekBundle(), bundle);
    if (cycle < 5) {
      approval.dispose();
      assert.equal(approval.peekBundle(), null);
      assert.equal(approval.isDisposed(), true);
    } else {
      lastBundle = bundle;
    }
  }

  assert.ok(lastBundle);
  assert.equal(lastBundle.shared, shared, "all 5 Bot snapshots reuse the single frozen SharedPreviewMaterials");

  // 1. Verify b_codex against simulated Direct CLI receiver (`buildDirectHostPromptPreview`)
  const codexSnap = lastBundle.byBotId.b_codex;
  const expectedCodexHost = buildDirectHostPromptPreview({
    provider: "codex",
    directMode: "plan",
    turns: codexSnap.turns,
    boundWorkDir: "C:\\Dev\\RepoM5",
    readonlyGitHeadSummary: gitSummary,
  });
  assert.equal(codexSnap.directHostPreview.getStdinPayload(), expectedCodexHost.stdinPayload);
  assert.ok(codexSnap.directHostPreview.getStdinPayload().includes(gitSummary.trim()));
  assert.ok(codexSnap.directHostPreview.getStdinPayload().includes("ACTIVE_SKILL_CHECKLIST_MARKER_R30"));
  assert.ok(codexSnap.directHostPreview.getStdinPayload().includes("SHARED_LARGE_ATTACHMENT_PAYLOAD_0"));
  assert.ok(codexSnap.byteMetrics.hostWrappedInputBytes > codexSnap.byteMetrics.serializedRequestBytes);
  assert.equal(codexSnap.unknownItems.length, 1);

  // 2. Verify b_agy ("only_current" + excluded attachment + sequential "pending_generation" for Codex)
  const agySnap = lastBundle.byBotId.b_agy;
  const agyJoined = agySnap.turns.map((t) => t.content).join("\n");
  assert.equal(agyJoined.includes("PROJECT_BG_MARKER_R30"), false);
  assert.equal(agyJoined.includes("PEER_REPLY_FROM_DEEPSEEK_MARKER"), false);
  assert.equal(agyJoined.includes("SHARED_LARGE_ATTACHMENT_PAYLOAD_0"), false);
  assert.equal(agyJoined.includes("FINAL_USER_QUESTION_R30"), true);
  assert.deepEqual(agySnap.pendingSequentialBotNames, ["Codex"]);
  assert.ok(agySnap.sourceItems.some((it) => it.statusTag === "pending_generation"));
  assert.ok(agySnap.requiredRetainedLabels.includes("Current Input"));
  // Antigravity stdin uses NDJSON envelope
  assert.ok(agySnap.directHostPreview.getStdinPayload().startsWith('{"event":"user"'));

  // 3. Verify b_ds excluded active Skill without affecting Codex or Claude
  const dsSnap = lastBundle.byBotId.b_ds;
  assert.equal(
    dsSnap.turns.some((t) => t.content.includes("ACTIVE_SKILL_CHECKLIST_MARKER_R30")),
    false,
  );

  // 4. Verify b_claude ("exclude_peers" removed DeepSeek peer reply while keeping Skill & Project BG)
  const claudeSnap = lastBundle.byBotId.b_claude;
  const claudeJoined = claudeSnap.turns.map((t) => t.content).join("\n");
  assert.equal(claudeJoined.includes("PEER_REPLY_FROM_DEEPSEEK_MARKER"), false);
  assert.equal(claudeJoined.includes("ACTIVE_SKILL_CHECKLIST_MARKER_R30"), true);
  assert.equal(claudeJoined.includes("PROJECT_BG_MARKER_R30"), true);

  // 5. Verify b_local excluded attachment & discloses agent-bot unknown remote state
  const localSnap = lastBundle.byBotId.b_local;
  assert.deepEqual(localSnap.includedAttachmentIds, []);
  assert.equal(localSnap.unknownItems.length, 1);

  // 6. UX-12 clipboard formatter omits excluded items & unknown items
  const clipText = formatBotSnapshotForClipboard(agySnap);
  assert.equal(clipText.includes("FINAL_USER_QUESTION_R30"), true);
  assert.equal(clipText.includes("SHARED_LARGE_ATTACHMENT_PAYLOAD_0"), false);
  assert.equal(clipText.includes("AGENTS.md"), true); // CLI host guard text is included, external unknown section is not
  assert.equal(clipText.includes(agySnap.unknownItems[0]), false);
});

test("R-05 & R-31 (P-13): new reply arrival or mutating same-name attachment, Skill, @project file, or Git summary invalidates confirmation without silent re-read, and re-confirmation dispatches at most once", async () => {
  const hadWindow = "window" in globalThis;
  const prevWindow = globalThis.window;
  if (!hadWindow) {
    globalThis.window = {
      setTimeout: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        timer.unref?.();
        return timer;
      },
      clearTimeout: (id) => clearTimeout(id),
    };
  }

  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });

  try {
    const nativeBridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");

    nativeBridge.resetFallbackMessageStoreForTests({});
    let skillBody = "SKILL_V1_APPROVED";
    let projFileBody = "export const VERSION = 1;";
    let gitHeadSummary = "Host-provided read-only Git summary. Current branch = dev/v1.2.0. Clean working tree.\n";
    const refreshMocks = () => {
      nativeBridge.setNativePreviewMocksForTests({
        gitHeadSummaries: {
          "C:\\Dev\\RepoR31": gitHeadSummary,
        },
        skills: {
          "security-audit": {
            name: "security-audit",
            description: "Audit skill",
            scope: "project",
            content: skillBody,
            truncated: false,
          },
        },
        projectFiles: {
          "C:\\Dev\\RepoR31::src/version.ts": {
            relPath: "src/version.ts",
            name: "version.ts",
            size: projFileBody.length,
            mime: "text/typescript",
            isImage: false,
            textContent: projFileBody,
          },
        },
      });
    };
    refreshMocks();

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    store.bots = [
      {
        id: "bot_codex",
        name: "Codex",
        avatar: "⚡",
        color: "#10a37f",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "codex", keyEnv: "", model: "", handle: "codex", directMode: "plan" },
      },
    ];
    store.botRuntime["bot_codex"] = { status: "online", lastSeqId: 0 };
    store.groups = [{ id: "default", name: "Group Chats", botIds: ["bot_codex"] }];
    store.projects = [
      {
        id: "proj_r31",
        groupId: "default",
        name: "RepoR31",
        icon: "🛡️",
        workDir: "C:\\Dev\\RepoR31",
        background: "",
        writeDirs: [],
        archived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    store.requirements = [
      {
        id: "req_r31",
        projectId: "proj_r31",
        groupId: "default",
        title: "Topic R31",
        icon: "💬",
        status: "active",
        chatId: "req:default:proj_r31:req_r31",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    await store.selectRequirement("req_r31");

    const makeFile = (name, body) => new File([body], name, { type: "text/plain" });
    const baseOpts = () => ({
      stagedProjectFiles: [{ relPath: "src/version.ts", size: projFileBody.length, isImage: false, isText: true }],
      activeSkillNames: ["security-audit"],
    });

    // Helper: trigger first-time external send confirmation, then mutate something BEFORE confirming!
    // 1. Same-name staged attachment content replaced
    let mutableAttachmentBody = "ATTACHMENT_V1_SAFE";
    const dynamicSameNameFile = {
      name: "notes.txt",
      type: "text/plain",
      get size() {
        return mutableAttachmentBody.length;
      },
      lastModified: 1700000000000,
      async text() {
        return mutableAttachmentBody;
      },
    };
    await store.sendChatMessage("@codex Check @src/version.ts", [dynamicSameNameFile], false, baseOpts());
    assert.ok(store.pendingExternalSend, "first send opens external send confirmation with pinned snapshot");
    mutableAttachmentBody = "ATTACHMENT_V2_UNAPPROVED_MUTATION";
    await store.confirmPendingExternalSend(false);
    assert.equal(store.activeMessages.length, 0, "mutated same-name attachment must invalidate confirmation and block dispatch");
    assert.match(store.toastMessage || "", /Codex/);

    // 2. Skill content modified after confirmation snapshot
    await store.sendChatMessage("@codex Check @src/version.ts", [makeFile("notes.txt", "SAFE")], false, baseOpts());
    assert.ok(store.pendingExternalSend);
    skillBody = "SKILL_V2_UNAPPROVED_MUTATION";
    refreshMocks();
    await store.confirmPendingExternalSend(false);
    assert.equal(store.activeMessages.length, 0, "modified Skill must invalidate confirmation");

    // 3. @project file modified after confirmation snapshot
    await store.sendChatMessage("@codex Check @src/version.ts", [makeFile("notes.txt", "SAFE")], false, baseOpts());
    assert.ok(store.pendingExternalSend);
    projFileBody = "export const VERSION = 999; // UNAPPROVED";
    refreshMocks();
    await store.confirmPendingExternalSend(false);
    assert.equal(store.activeMessages.length, 0, "modified @project file must invalidate confirmation");

    // 4. Git summary changed after confirmation snapshot
    await store.sendChatMessage("@codex Check @src/version.ts", [makeFile("notes.txt", "SAFE")], false, baseOpts());
    assert.ok(store.pendingExternalSend);
    gitHeadSummary = "Host-provided read-only Git summary. Current branch = hotfix/secret. 9 changes.\n";
    refreshMocks();
    await store.confirmPendingExternalSend(false);
    assert.equal(store.activeMessages.length, 0, "modified Git summary must invalidate confirmation");

    // 5. R-05: New message arrives in topic while preview/confirmation is open
    const previewBundle = await store.openOrRefreshSendPreview({
      rawText: "@codex Summarize",
      stagedFiles: [makeFile("notes.txt", "SAFE")],
      ...baseOpts(),
    });
    assert.ok(previewBundle);
    await nativeBridge.persistMessage({
      id: "late_bot_reply",
      chatId: "req:default:proj_r31:req_r31",
      botId: "bot_codex",
      senderType: "bot",
      senderName: "Codex",
      text: "LATE_ARRIVING_REPLY_R05",
      createdAt: "2026-12-23T05:00:00.000Z",
    });
    await store.loadChatHistory("req:default:proj_r31:req_r31");
    const liveAfterReply = await store.openOrRefreshSendPreview({
      rawText: "@codex Summarize",
      stagedFiles: [makeFile("notes.txt", "SAFE")],
      ...baseOpts(),
    });
    const r05Check = verifySnapshotBundleFreshness(previewBundle, liveAfterReply);
    assert.equal(r05Check.fresh, false);
    assert.ok(r05Check.staleBots[0].reasons.includes("history_changed"));

    // 6. R-31 Single-use consumption: re-confirming clean snapshot and triggering duplicate dispatch consumes at most ONCE!
    const cleanBundle = await store.openOrRefreshSendPreview({
      rawText: "@codex Final clean send",
      stagedFiles: [makeFile("notes.txt", "SAFE")],
      ...baseOpts(),
    });
    const singleUseApproval = createSingleUseSnapshotApproval(cleanBundle);
    // Remember bot so externalSendConfirmModal doesn't intercept; test direct double-send with the same approval token
    await store.sendChatMessage("@codex Final clean send", [makeFile("notes.txt", "SAFE")], false, {
      ...baseOpts(),
      approvedSnapshot: singleUseApproval,
    });
    assert.ok(store.pendingExternalSend);
    // Concurrent double confirmation on pendingExternalSend
    await Promise.all([
      store.confirmPendingExternalSend(true),
      store.confirmPendingExternalSend(true),
    ]);
    const userMsgsAfterDoubleConfirm = store.activeMessages.filter((m) => m.senderType === "user");
    assert.equal(
      userMsgsAfterDoubleConfirm.length,
      1,
      "concurrent duplicate confirmation must dispatch at most once",
    );

    // Trying to reuse the already-consumed approval token a second time is rejected with zero new user messages
    const replayOk = await store.sendChatMessage(
      "@codex Final clean send",
      [makeFile("notes.txt", "SAFE")],
      false,
      {
        ...baseOpts(),
        approvedSnapshot: singleUseApproval,
      },
    );
    assert.equal(replayOk, false);
    assert.equal(
      store.activeMessages.filter((m) => m.senderType === "user").length,
      1,
      "replaying an already-consumed snapshot approval must never dispatch again",
    );
  } finally {
    const nativeBridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts").catch(() => null);
    nativeBridge?.setNativePreviewMocksForTests(null);
    await vite.close();
    if (!hadWindow) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});
