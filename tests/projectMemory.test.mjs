import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { createServer } from "vite";
import { createPinia, setActivePinia } from "pinia";
import {
  detectSupersededMemoriesInReport,
  evaluateMemoryAuthorizationForBot,
  inspectMemorySourceLink,
  isExactDuplicateOfProjectBackground,
  mergeProjectMemoriesForSync,
  parseExtractedMemoryCandidates,
  prepareMemoryExtractionPlan,
  resolveProjectMemorySelection,
  searchProjectMemoriesForTargets,
  supersedeProjectMemory,
} from "../src/services/projectMemory.ts";
import {
  buildSendSnapshotBundle,
  createSharedPreviewMaterials,
  createSingleUseSnapshotApproval,
} from "../src/services/contextPreview.ts";
import { mergeSyncStates } from "../src/services/syncEngine.ts";
import { buildProjectExportV2, parseTransferBundle } from "../src/services/transfer.ts";

test("MEM-01: project/DM isolation, allowedBotIds whitelist, shareGroupContext origin isolation, supersede chain, and broken-link detection", () => {
  const baseMem = {
    id: "mem_1",
    projectId: "proj_a",
    category: "decision",
    title: "Use Rust SQLite WAL",
    content: "All desktop persistence runs through SQLite WAL mode.",
    status: "active",
    injectionMode: "always",
    allowedBotIds: ["bot_codex"],
    source: {
      chatId: "req:g1:proj_a:r1",
      topicTitle: "Storage ADR",
      messageId: "msg_rep_1",
      versionId: "ver_2",
      sourceKind: "pinned_message",
      originBotIds: ["bot_codex"],
    },
    createdAt: "2026-12-26T01:00:00Z",
    updatedAt: "2026-12-26T01:00:00Z",
  };

  // 1. Private DM never reads or injects project memories
  assert.deepEqual(
    evaluateMemoryAuthorizationForBot(baseMem, {
      projectId: "proj_a",
      botId: "bot_codex",
      isPrivate: true,
      isTopicChat: false,
    }),
    { allowed: false, reason: "private_chat" },
  );

  // 2. Other projects never read or inject proj_a memories
  assert.deepEqual(
    evaluateMemoryAuthorizationForBot(baseMem, {
      projectId: "proj_b",
      botId: "bot_codex",
      isPrivate: false,
      isTopicChat: true,
    }),
    { allowed: false, reason: "wrong_project" },
  );

  // 3. allowedBotIds strictly blocks unauthorized models even if explicitly passed via @memory
  assert.deepEqual(
    evaluateMemoryAuthorizationForBot(baseMem, {
      projectId: "proj_a",
      botId: "bot_deepseek",
      isPrivate: false,
      isTopicChat: true,
    }),
    { allowed: false, reason: "bot_not_allowed" },
  );
  const unauthorizedExplicit = resolveProjectMemorySelection({
    items: [baseMem],
    projectId: "proj_a",
    botId: "bot_deepseek",
    isPrivate: false,
    isTopicChat: true,
    shareGroupContext: true,
    explicitMemoryIds: ["mem_1"],
    includeProjectBg: false,
    projectBackground: "",
  });
  assert.equal(unauthorizedExplicit.includedEntries.length, 0);
  assert.equal(unauthorizedExplicit.formattedSection, "");

  // 4. Unshared group context blocks memories extracted from another model's reply
  const unsharedOriginMem = { ...baseMem, allowedBotIds: undefined };
  assert.deepEqual(
    evaluateMemoryAuthorizationForBot(unsharedOriginMem, {
      projectId: "proj_a",
      botId: "bot_deepseek",
      isPrivate: false,
      isTopicChat: true,
      shareGroupContext: false,
    }),
    { allowed: false, reason: "share_scope_restricted" },
  );
  assert.equal(
    evaluateMemoryAuthorizationForBot(unsharedOriginMem, {
      projectId: "proj_a",
      botId: "bot_deepseek",
      isPrivate: false,
      isTopicChat: true,
      shareGroupContext: true,
    }).allowed,
    true,
  );

  // 5. Broken-link inspection for deleted topic, deleted message, and missing reply version
  assert.deepEqual(
    inspectMemorySourceLink(baseMem, { existingChatIds: new Set() }),
    { hasSource: true, broken: true, reason: "topic_missing" },
  );
  assert.deepEqual(
    inspectMemorySourceLink(baseMem, {
      existingChatIds: new Set(["req:g1:proj_a:r1"]),
      messagesById: new Map(),
    }),
    { hasSource: true, broken: true, reason: "message_missing" },
  );
  assert.deepEqual(
    inspectMemorySourceLink(baseMem, {
      existingChatIds: new Set(["req:g1:proj_a:r1"]),
      messagesById: new Map([
        [
          "msg_rep_1",
          {
            id: "msg_rep_1",
            chatId: "req:g1:proj_a:r1",
            senderType: "bot",
            senderName: "Codex",
            text: "v1",
            replyVersions: [{ versionId: "ver_1", text: "v1", senderName: "Codex", createdAt: "2026-12-26T00:00:00Z" }],
            createdAt: "2026-12-26T00:00:00Z",
          },
        ],
      ]),
    }),
    { hasSource: true, broken: true, reason: "version_missing" },
  );
  assert.deepEqual(
    inspectMemorySourceLink(baseMem, {
      existingChatIds: new Set(["req:g1:proj_a:r1"]),
      messagesById: new Map([
        [
          "msg_rep_1",
          {
            id: "msg_rep_1",
            chatId: "req:g1:proj_a:r1",
            senderType: "bot",
            senderName: "Codex",
            text: "v2",
            replyVersions: [{ versionId: "ver_2", text: "v2", senderName: "Codex", createdAt: "2026-12-26T00:00:00Z" }],
            createdAt: "2026-12-26T00:00:00Z",
          },
        ],
      ]),
    }),
    { hasSource: true, broken: false, reason: null },
  );

  // 6. Atomic supersede updates status & bidirectional pointers
  const afterSupersede = supersedeProjectMemory(
    [baseMem],
    "mem_1",
    {
      id: "mem_2",
      projectId: "proj_a",
      category: "decision",
      title: "Use Rust SQLite WAL + Single-File Backup",
      content: "Persist in WAL and export via allowlist.",
    },
    "2026-12-26T02:00:00Z",
  );
  const newRec = afterSupersede.find((m) => m.id === "mem_2");
  const oldRec = afterSupersede.find((m) => m.id === "mem_1");
  assert.equal(newRec?.status, "active");
  assert.equal(newRec?.supersedesId, "mem_1");
  assert.equal(oldRec?.status, "superseded");
  assert.equal(oldRec?.supersededById, "mem_2");
});

test("MEM-02, P-14 & R-29: candidate extraction strips excluded messages, tainted reports, and discarded reply versions; flags conflicts and defaults to on_demand", () => {
  const excludedSecretMsg = {
    id: "m_excluded_secret",
    chatId: "req:g1:proj_a:r1",
    senderType: "user",
    senderName: "You",
    text: "EXCLUDED_RAW_MARKER_991",
    pinned: true,
    excludeFromContext: true,
    manualExcludeFromContext: true,
    createdAt: "2026-12-26T01:00:00Z",
  };
  const taintedReport = {
    id: "m_tainted_rep",
    kind: "context_divider",
    chatId: "req:g1:proj_a:r1",
    senderType: "system",
    senderName: "System",
    text: "Report",
    summary: "Summary leaking TAINTED_REPORT_MARKER_992",
    summarySourceIds: ["m_excluded_secret"],
    createdAt: "2026-12-26T01:05:00Z",
  };
  const multiVersionPin = {
    id: "m_pin_ver",
    chatId: "req:g1:proj_a:r1",
    botId: "bot_agy",
    senderType: "bot",
    senderName: "Antigravity",
    text: "DISCARDED_V1_MARKER_993",
    pinned: true,
    activeVersionId: "ver_2_adopted",
    replyVersions: [
      {
        versionId: "ver_1_old",
        botId: "bot_agy",
        senderName: "Antigravity",
        text: "DISCARDED_V1_MARKER_993",
        createdAt: "2026-12-26T01:10:00Z",
      },
      {
        versionId: "ver_2_adopted",
        botId: "bot_codex",
        senderName: "Codex",
        text: "ACTIVE_ADOPTED_RULE_994: Never install dependencies without approval.",
        createdAt: "2026-12-26T01:12:00Z",
      },
    ],
    createdAt: "2026-12-26T01:10:00Z",
  };

  const allMap = new Map([
    [excludedSecretMsg.id, excludedSecretMsg],
    [taintedReport.id, taintedReport],
    [multiVersionPin.id, multiVersionPin],
  ]);

  const plan = prepareMemoryExtractionPlan({
    projectId: "proj_a",
    extractorBotId: "bot_ds",
    selectedMessages: [excludedSecretMsg, taintedReport, multiVersionPin],
    allProjectMessagesById: allMap,
    topicTitlesByChatId: { "req:g1:proj_a:r1": "Redlines Topic" },
    shareGroupContextByChat: { "req:g1:proj_a:r1": false },
  });

  assert.equal(plan.skippedExcludedCount, 1);
  assert.equal(plan.skippedTaintedReportCount, 1);
  assert.equal(plan.eligibleSources.length, 1);
  assert.equal(plan.eligibleSources[0].versionId, "ver_2_adopted");
  assert.equal(plan.requiresCrossBotForwardConfirm, true);
  assert.equal(plan.promptForExtractorModel.includes("EXCLUDED_RAW_MARKER_991"), false);
  assert.equal(plan.promptForExtractorModel.includes("TAINTED_REPORT_MARKER_992"), false);
  assert.equal(plan.promptForExtractorModel.includes("DISCARDED_V1_MARKER_993"), false);
  assert.equal(plan.promptForExtractorModel.includes("ACTIVE_ADOPTED_RULE_994"), true);

  // Parse candidates: defaults to on_demand and links side-by-side conflictWithId
  const existingActive = [
    {
      id: "mem_existing_dep",
      projectId: "proj_a",
      category: "convention",
      title: "Dependency Installation Redline",
      content: "Ask before npm install.",
      status: "active",
      injectionMode: "always",
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
    },
  ];
  const rawModelJson = JSON.stringify([
    {
      category: "convention",
      title: "Dependency Installation Redline",
      content: "Never run npm/cargo install without explicit user approval.",
    },
    {
      category: "pitfall",
      title: "PowerShell 5.1 Chaining",
      content: "Do not use && in Windows PowerShell 5.1; use ; and check $LASTEXITCODE.",
    },
  ]);

  let seq = 0;
  const candidates = parseExtractedMemoryCandidates({
    projectId: "proj_a",
    rawOutput: `\`\`\`json\n${rawModelJson}\n\`\`\``,
    primarySource: {
      chatId: "req:g1:proj_a:r1",
      messageId: multiVersionPin.id,
      versionId: "ver_2_adopted",
      sourceKind: "pinned_message",
    },
    existingActiveMemories: existingActive,
    idFactory: () => `cand_${++seq}`,
  });

  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].injectionMode, "on_demand");
  assert.equal(candidates[0].conflictWithId, "mem_existing_dep");
  assert.equal(candidates[1].injectionMode, "on_demand");
  assert.equal(candidates[1].conflictWithId, null);
});

test("MEM-03, R-03, R-12 & Snapshot Drift: budget priority, exact-duplicate dedup + dual-source warning, superseded report guard, and memory_changed drift invalidation", async () => {
  const bot = {
    id: "bot_codex",
    name: "Codex CLI",
    avatar: "💻",
    color: "#10b981",
    host: "127.0.0.1",
    port: 0,
    token: "",
    enabled: true,
    api: {
      provider: "codex",
      keyEnv: "",
      model: "gpt-5.3-codex",
      handle: "codex",
      directMode: "plan",
    },
  };
  const project = {
    id: "proj_a",
    groupId: "g1",
    name: "Moonstone",
    workDir: "",
    background: "- Always keep Chinese text in UTF-8 encoding.\n- Preserve legacy migrations.",
    writeDirs: [],
    archived: false,
    createdAt: "2026-12-20T00:00:00Z",
    updatedAt: "2026-12-26T00:00:00Z",
  };

  // 1. R-03: Exact duplicate vs similar-but-different rules
  assert.equal(
    isExactDuplicateOfProjectBackground(
      { title: "UTF-8", content: "Always keep Chinese text in UTF-8 encoding." },
      project.background,
    ),
    true,
  );
  assert.equal(
    isExactDuplicateOfProjectBackground(
      { title: "UTF-8 BOM", content: "Always keep Chinese text in UTF-8 without BOM in CSV exports." },
      project.background,
    ),
    false,
  );

  const memDupBg = {
    id: "mem_dup",
    projectId: "proj_a",
    category: "convention",
    title: "Encoding",
    content: "Always keep Chinese text in UTF-8 encoding.",
    status: "active",
    injectionMode: "always",
    createdAt: "2026-12-26T00:00:00Z",
    updatedAt: "2026-12-26T00:00:00Z",
  };
  const memExplicit = {
    id: "mem_explicit",
    projectId: "proj_a",
    category: "decision",
    title: "Explicit Backup Rule",
    content: "Use explicit SQLite field allowlist for backups.",
    status: "active",
    injectionMode: "on_demand",
    createdAt: "2026-12-26T00:00:00Z",
    updatedAt: "2026-12-26T00:00:00Z",
  };
  const memAlwaysHeavy = {
    id: "mem_always_heavy",
    projectId: "proj_a",
    category: "pitfall",
    title: "Large Resident Pitfall",
    content: "Very detailed historical pitfall note ".repeat(40),
    status: "active",
    injectionMode: "always",
    createdAt: "2026-12-26T00:00:00Z",
    updatedAt: "2026-12-26T00:00:00Z",
  };

  // Budget priority: explicit @memory stays included while heavy resident `always` is omitted
  const tightSel = resolveProjectMemorySelection({
    items: [memDupBg, memExplicit, memAlwaysHeavy],
    projectId: "proj_a",
    botId: bot.id,
    isPrivate: false,
    isTopicChat: true,
    shareGroupContext: true,
    explicitMemoryIds: ["mem_explicit"],
    includeProjectBg: true,
    projectBackground: project.background,
    availableBudgetTokens: 80,
  });
  assert.deepEqual(
    tightSel.includedEntries.map((e) => e.item.id),
    ["mem_explicit"],
  );
  assert.equal(tightSel.dedupedWithProjectBgEntries.length, 1);
  assert.equal(tightSel.dedupedWithProjectBgEntries[0].item.id, "mem_dup");
  assert.equal(tightSel.omittedAlwaysEntries.length, 1);
  assert.equal(tightSel.omittedAlwaysEntries[0].item.id, "mem_always_heavy");

  // Dual-source warning when user excludes ONLY mem_dup while projectBackground still carries the exact rule
  const dualWarnSel = resolveProjectMemorySelection({
    items: [memDupBg],
    projectId: "proj_a",
    botId: bot.id,
    isPrivate: false,
    isTopicChat: true,
    shareGroupContext: true,
    tempExcludedMemoryIds: new Set(["mem_dup"]),
    includeProjectBg: true,
    projectBackground: project.background,
  });
  assert.equal(dualWarnSel.dualSourceRemainingWarnings.length, 1);
  assert.equal(dualWarnSel.dualSourceRemainingWarnings[0].remainingActiveSource, "project_bg");

  // 2. R-12: Old report containing superseded decision keeps report text intact, blocks unreviewed anchor, and never injects superseded memory
  const memOldSuperseded = {
    id: "mem_old_auth",
    projectId: "proj_a",
    category: "decision",
    title: "Store Tokens in LocalStorage",
    content: "Save desktop tokens directly in browser localStorage.",
    status: "superseded",
    injectionMode: "always",
    supersededById: "mem_new_auth",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-20T00:00:00Z",
  };
  const memNewReplacement = {
    id: "mem_new_auth",
    projectId: "proj_a",
    category: "decision",
    title: "Store Tokens in OS Keychain / DPAPI",
    content: "Encrypt all secrets in OS credential vault; never store in localStorage.",
    status: "active",
    injectionMode: "always",
    supersedesId: "mem_old_auth",
    createdAt: "2026-12-20T00:00:00Z",
    updatedAt: "2026-12-20T00:00:00Z",
  };
  const legacyAnchorReport = {
    id: "rep_legacy_1",
    kind: "context_divider",
    chatId: "req:g1:proj_a:r1",
    senderType: "system",
    senderName: "System",
    text: "Phase 1 Report",
    summary: "Agreed architecture: Save desktop tokens directly in browser localStorage.",
    summarySourceIds: ["m_1"],
    useAsContextAnchor: true,
    createdAt: "2026-12-02T00:00:00Z",
  };

  const detectedConflicts = detectSupersededMemoriesInReport(
    legacyAnchorReport,
    [memOldSuperseded, memNewReplacement],
    "proj_a",
  );
  assert.equal(detectedConflicts.length, 1);
  assert.equal(detectedConflicts[0].superseded.id, "mem_old_auth");
  assert.equal(detectedConflicts[0].replacement?.id, "mem_new_auth");
  // Historical report summary text is preserved 100% untouched
  assert.equal(
    legacyAnchorReport.summary,
    "Agreed architecture: Save desktop tokens directly in browser localStorage.",
  );

  const shared1 = createSharedPreviewMaterials({
    chatId: "req:g1:proj_a:r1",
    isPrivate: false,
    isTopicChat: true,
    rawUserText: "Review auth storage flow",
    project,
    projectMemories: [memOldSuperseded, memNewReplacement],
    selectedMemoryIds: [],
    projectBgEnabled: true,
    shareGroupContext: true,
    peerPolicy: "compact",
    budgetPreset: "standard",
    dispatchMode: "parallel",
    history: [legacyAnchorReport],
  });
  const spec = {
    bot,
    chatSystemPrompt: "",
    resolvedModelId: "gpt-5.3-codex",
    resolvedModelLabel: "gpt-5.3-codex",
    shouldEnableMcp: false,
    sequentialOrderIndex: 0,
    precedingSequentialBots: [],
  };
  const bundle1 = buildSendSnapshotBundle({
    bundleId: "b_1",
    shared: shared1,
    targets: [spec],
  });
  const snap1 = bundle1.byBotId[bot.id];
  assert.equal(snap1.anchorStatus, "blocked_superseded_conflict");
  assert.equal(snap1.supersededReportConflicts?.length, 1);
  const sysContent = snap1.turns.find((t) => t.role === "system")?.content || "";
  assert.equal(sysContent.includes("Save desktop tokens directly in browser localStorage."), false);
  assert.equal(sysContent.includes("Store Tokens in OS Keychain / DPAPI"), true);

  // 3. Snapshot Drift Invalidation ("memory_changed") when project memory mutates before send
  const approval = createSingleUseSnapshotApproval(bundle1);
  const sharedAfterEdit = createSharedPreviewMaterials({
    chatId: "req:g1:proj_a:r1",
    isPrivate: false,
    isTopicChat: true,
    rawUserText: "Review auth storage flow",
    project,
    projectMemories: [
      memOldSuperseded,
      {
        ...memNewReplacement,
        content: "Encrypt all secrets in OS credential vault with namespace isolation.",
        updatedAt: "2026-12-26T06:00:00Z",
      },
    ],
    selectedMemoryIds: [],
    projectBgEnabled: true,
    shareGroupContext: true,
    peerPolicy: "compact",
    budgetPreset: "standard",
    dispatchMode: "parallel",
    history: [legacyAnchorReport],
  });
  const bundle2 = buildSendSnapshotBundle({
    bundleId: "b_2",
    shared: sharedAfterEdit,
    targets: [spec],
  });
  const driftRes = approval.verifyAndConsume(bundle2);
  assert.equal(driftRes.ok, false);
  assert.equal(driftRes.reason, "stale");
  assert.ok(driftRes.staleBots?.[0]?.reasons.includes("memory_changed"));

  // 4. Store excludeBothBgAndMemoryForBot integration check
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    store.excludeBothBgAndMemoryForBot("req:g1:proj_a:r1", bot.id, "mem_dup");
    const ex = store.getTurnBotExclusions("req:g1:proj_a:r1", bot.id);
    assert.equal(ex.excludeProjectBg, true);
    assert.ok(ex.excludedMemoryIds?.includes("mem_dup"));
  } finally {
    await vite.close();
  }
});

test("R-38, P-07 & Transfer V2: deletion tombstones block resurrection from offline sync peers, v1.2 peers do not wipe memories, and project export/import round-trips memories", () => {
  const localMemAlive = {
    id: "mem_keep",
    projectId: "proj_a",
    category: "convention",
    title: "Keep UTF-8",
    content: "Always use UTF-8.",
    status: "active",
    injectionMode: "on_demand",
    createdAt: "2026-12-25T00:00:00Z",
    updatedAt: "2026-12-26T01:00:00Z",
  };
  const zombieFromOfflinePeer = {
    id: "mem_deleted_yesterday",
    projectId: "proj_a",
    category: "decision",
    title: "Deleted Old Rule",
    content: "Should never resurrect.",
    status: "active",
    injectionMode: "always",
    createdAt: "2026-12-20T00:00:00Z",
    updatedAt: "2026-12-24T00:00:00Z",
  };

  // 1. R-38: Offline peer re-uploading deleted memory is blocked by tombstone
  const mergedWithOfflinePeer = mergeProjectMemoriesForSync({
    localMemories: [localMemAlive],
    localDeletedMemories: { mem_deleted_yesterday: "2026-12-25T12:00:00Z" },
    deletedProjects: {},
    remoteStates: [
      {
        schema: "moonstone.sync_state.v1",
        deviceId: "dev_offline_laptop",
        updatedAt: "2026-12-24T01:00:00Z",
        projects: [],
        requirements: [],
        projectMemories: [zombieFromOfflinePeer, localMemAlive],
      },
    ],
  });
  assert.equal(
    mergedWithOfflinePeer.memories.some((m) => m.id === "mem_deleted_yesterday"),
    false,
    "R-38: deleted project memory must never resurrect from an offline peer state",
  );
  assert.equal(mergedWithOfflinePeer.memories.length, 1);
  assert.equal(mergedWithOfflinePeer.memories[0].id, "mem_keep");

  // 2. P-07: Syncing with an older v1.2 peer whose SyncDeviceState lacks `projectMemories` preserves local memories
  const mergedSyncFull = mergeSyncStates({
    localProjects: [
      {
        id: "proj_a",
        groupId: "default",
        name: "Alpha",
        workDir: "",
        background: "",
        writeDirs: [],
        archived: false,
        createdAt: "2026-12-20T00:00:00Z",
        updatedAt: "2026-12-26T00:00:00Z",
      },
    ],
    localRequirements: [],
    localProjectMemories: [localMemAlive],
    localProjectPaths: {},
    deletedProjects: {},
    deletedRequirements: {},
    deletedProjectMemories: { mem_deleted_yesterday: "2026-12-25T12:00:00Z" },
    chatSystemPrompts: {},
    includeProjectBgByChat: {},
    shareGroupContextByChat: {},
    peerReplyPolicyByChat: {},
    remoteStates: [
      {
        schema: "moonstone.sync_state.v1",
        deviceId: "dev_legacy_v12",
        updatedAt: "2026-12-26T03:00:00Z",
        projects: [],
        requirements: [],
      },
    ],
  });
  assert.equal(mergedSyncFull.projectMemories.length, 1);
  assert.equal(mergedSyncFull.projectMemories[0].id, "mem_keep");
  assert.equal(mergedSyncFull.deletedProjectMemories.mem_deleted_yesterday, "2026-12-25T12:00:00Z");

  // 3. Project Export V2 -> Import round-trips projectMemories cleanly (stripping local allowedBotIds)
  const topic = {
    id: "req_1",
    projectId: "proj_a",
    groupId: "default",
    title: "Topic 1",
    status: "active",
    chatId: "req:default:proj_a:req_1",
    createdAt: "2026-12-20T00:00:00Z",
    updatedAt: "2026-12-26T00:00:00Z",
  };
  const bundle = buildProjectExportV2({
    project: {
      id: "proj_a",
      groupId: "default",
      name: "Alpha",
      workDir: "C:\\Secret\\LocalPath",
      background: "BG",
      writeDirs: ["C:\\Secret\\LocalPath"],
      archived: false,
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-26T00:00:00Z",
    },
    topics: [topic],
    messagesByChat: { [topic.chatId]: [] },
    projectMemories: [
      {
        ...localMemAlive,
        allowedBotIds: ["bot_local_only"],
        source: { chatId: topic.chatId, topicTitle: "Topic 1", messageId: "m1" },
      },
    ],
    handleByBotId: {},
  });
  const imported = parseTransferBundle(JSON.stringify(bundle));
  assert.equal(imported.kind, "project");
  assert.equal(imported.projectMemories?.length, 1);
  assert.equal(imported.projectMemories?.[0].title, "Keep UTF-8");
  assert.equal(imported.projectMemories?.[0].allowedBotIds, undefined);
  assert.equal(imported.projectMemories?.[0].source?.chatId, topic.chatId);
});

test("PERF-06: 1,000 project memories permission-filtered keyword search completes with p95 <= 200ms", () => {
  const dataset = [];
  for (let i = 0; i < 1000; i += 1) {
    dataset.push({
      id: `mem_perf_${i}`,
      projectId: i % 10 === 0 ? "proj_other" : "proj_perf",
      category: i % 3 === 0 ? "decision" : i % 3 === 1 ? "convention" : "pitfall",
      title: `Architectural Rule #${i} (${i % 7 === 0 ? "sqlite allowlist" : "context pipeline"})`,
      content: `Detailed engineering constraint entry number ${i} verifying O(N) scan latency and permission filtering across models.`,
      status: i % 11 === 0 ? "superseded" : "active",
      injectionMode: i % 5 === 0 ? "always" : "on_demand",
      allowedBotIds: i % 4 === 0 ? ["bot_codex"] : undefined,
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: `2026-12-26T00:${String(i % 60).padStart(2, "0")}:00Z`,
    });
  }

  const queries = ["sqlite allowlist", "constraint 42", "pipeline", "architectural", ""];
  const durationsMs = [];
  for (let run = 0; run < 40; run += 1) {
    const q = queries[run % queries.length];
    const t0 = performance.now();
    const hits = searchProjectMemoriesForTargets(dataset, {
      projectId: "proj_perf",
      targetBotIds: ["bot_codex", "bot_ds"],
      query: q,
      isPrivate: false,
      isTopicChat: true,
      shareGroupContext: true,
      limit: 30,
    });
    const elapsed = performance.now() - t0;
    durationsMs.push(elapsed);
    assert.ok(hits.length > 0 && hits.length <= 30);
    assert.equal(hits.some((h) => h.projectId !== "proj_perf" || h.status !== "active"), false);
  }

  durationsMs.sort((a, b) => a - b);
  const p95Index = Math.min(durationsMs.length - 1, Math.ceil(durationsMs.length * 0.95) - 1);
  const p95Ms = durationsMs[p95Index];
  assert.ok(
    p95Ms <= 200,
    `PERF-06 failed: expected 1,000-item memory search p95 <= 200ms, got ${p95Ms.toFixed(2)}ms`,
  );
});
