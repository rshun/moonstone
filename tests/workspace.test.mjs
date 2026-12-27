import { msgText } from "../src/i18n/messages.ts";
import test from "node:test";
import { stripTypeScriptTypes } from "node:module";
import * as workspace from "../src/services/workspace.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILT_IN_QUICK_SNIPPETS,
  buildForkedTopicMessages,
  buildForkedTopicSlice,
  buildPinnedSummaryMarkdown,
  computeRemovedGroupBotIds,
  createWriteLockCoordinator,
  evaluateTargetContextSync,
  findRegenerateTriggerUserMessage,
  isBotBusyInChat,
  isChatTargetStillAlive,
  migrateActiveTargetOnGroupDelete,
  normalizeGroupsState,
  pruneGroupBotIds,
  releaseSequentialQueueIfMatch,
  remapForkedTurnAdoptions,
  reorderById,
  resolveChatGroupId,
  resolveLiveDispatchableBot,
  resolveTopicForkOriginLink,
  sanitizeTopicForkOrigin,
  selectContextSyncBots,
  tryReserveSequentialQueue,
  validateChatDispatchTarget,
  validateOpenCodeBuildContext,
} from "../src/services/workspace.ts";
import {
  buildProjectExportV2,
  buildTopicExportV1,
  materializeImportedMessages,
  parseTransferBundle,
  serializeTransferBundle,
} from "../src/services/transfer.ts";
import {
  acquireProjectWriteLock,
  getProjectWriteLocks,
  releaseProjectWriteLock,
} from "../src/utils/nativeBridge.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("normalizeGroupsState migrates legacy single group and preserves custom groups", () => {
  const legacyGroup = {
    id: "default",
    name: "核心群",
    botIds: ["b1", "b2"],
    mode: "mention",
    maxTurns: 4,
  };
  const projects = [
    {
      id: "p1",
      groupId: "default",
      name: "App",
      workDir: "",
      background: "",
      writeDirs: [],
      archived: false,
      createdAt: "2026-12-18T00:00:00Z",
      updatedAt: "2026-12-18T00:00:00Z",
    },
    {
      id: "p2",
      groupId: "grp_arch",
      name: "Arch",
      workDir: "",
      background: "",
      writeDirs: [],
      archived: false,
      createdAt: "2026-12-18T00:00:00Z",
      updatedAt: "2026-12-18T00:00:00Z",
    },
    {
      id: "p_dm",
      groupId: "dm:b1",
      name: "Private",
      workDir: "",
      background: "",
      writeDirs: [],
      archived: false,
      createdAt: "2026-12-18T00:00:00Z",
      updatedAt: "2026-12-18T00:00:00Z",
    },
  ];

  const migrated = normalizeGroupsState(legacyGroup, undefined, projects);
  assert.equal(migrated.length, 2);
  assert.equal(migrated[0].id, "default");
  assert.equal(migrated[0].name, "核心群");
  assert.equal(migrated[1].id, "grp_arch");

  const multi = normalizeGroupsState(
    legacyGroup,
    [
      { id: "grp_a", name: "架构评审", botIds: ["b1"], mode: "mention", maxTurns: 4 },
      { id: "grp_a", name: "重复", botIds: [], mode: "mention", maxTurns: 4 },
      { id: "grp_b", name: "日常排障", botIds: ["b2"], mode: "mention", maxTurns: 4 },
    ],
    [],
  );
  assert.deepEqual(
    multi.map((g) => g.id),
    ["grp_a", "grp_b", "default"],
  );
});

test("buildForkedTopicMessages truncates up to target message, resets seqId, and remaps replyTo", () => {
  let seq = 0;
  const msgs = [
    {
      id: "m1",
      chatId: "chat_old",
      senderType: "user",
      senderName: "你",
      text: "问题一",
      seqId: 10,
      createdAt: "2026-12-18T01:00:00Z",
    },
    {
      id: "m2",
      chatId: "chat_old",
      senderType: "bot",
      botId: "b1",
      senderName: "Codex",
      text: "回答一",
      seqId: 11,
      pinned: true,
      replyTo: { messageId: "m1", senderName: "你", excerpt: "问题一" },
      createdAt: "2026-12-18T01:01:00Z",
    },
    {
      id: "m3",
      chatId: "chat_old",
      senderType: "user",
      senderName: "你",
      text: "不应被复制到分支",
      seqId: 12,
      createdAt: "2026-12-18T01:02:00Z",
    },
  ];

  const forked = buildForkedTopicMessages(msgs, "m2", "chat_new", () => `f_${++seq}`);
  assert.ok(forked);
  assert.equal(forked.length, 2);
  assert.equal(forked[0].id, "f_1");
  assert.equal(forked[0].chatId, "chat_new");
  assert.equal(forked[0].seqId, 0);
  assert.equal(forked[1].id, "f_2");
  assert.equal(forked[1].pinned, true);
  assert.equal(forked[1].replyTo?.messageId, "f_1");
  assert.equal(buildForkedTopicMessages(msgs, "missing", "chat_new", () => "x"), null);
});

test("buildPinnedSummaryMarkdown and reorderById behave deterministically", () => {
  const md = buildPinnedSummaryMarkdown("架构讨论", [
    {
      id: "p1",
      chatId: "c1",
      senderType: "bot",
      senderName: "DeepSeek",
      text: "采用 SQLite WAL + 设备级增量流。",
      pinned: true,
      createdAt: "2026-12-18T08:30:00Z",
    },
  ]);
  assert.ok(md.includes("架构讨论"));
  assert.ok(md.includes("DeepSeek"));
  assert.ok(md.includes("SQLite WAL"));

  assert.equal(BUILT_IN_QUICK_SNIPPETS.length >= 4, true);
  const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.deepEqual(
    reorderById(list, "b", "up").map((x) => x.id),
    ["b", "a", "c"],
  );
  assert.deepEqual(
    reorderById(list, "b", "down").map((x) => x.id),
    ["a", "c", "b"],
  );
  assert.deepEqual(
    reorderById(list, "a", "up").map((x) => x.id),
    ["a", "b", "c"],
  );
});

test("BUG-01 & BUG-03: selectContextSyncBots isolates non-members and evaluateTargetContextSync blocks failed targets", () => {
  const bots = [
    { id: "b_member", name: "MemberBot", avatar: "🤖", color: "#111", host: "127.0.0.1", port: 18791, token: "t1", enabled: true },
    { id: "b_outsider", name: "OutsiderBot", avatar: "👾", color: "#222", host: "127.0.0.1", port: 18792, token: "t2", enabled: true },
    {
      id: "b_api",
      name: "ApiBot",
      avatar: "⚡",
      color: "#333",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: { provider: "codex", keyEnv: "", model: "", handle: "codex" },
    },
  ];
  const groups = [
    { id: "grp_a", name: "Group A", botIds: ["b_member", "b_api"], mode: "mention", maxTurns: 4 },
    { id: "grp_b", name: "Group B", botIds: ["b_outsider"], mode: "mention", maxTurns: 4 },
  ];

  // BUG-01: Opening a topic in grp_a never includes b_outsider or API bots
  const grpASync = selectContextSyncBots({
    bots,
    groups,
    projectGroupId: "grp_a",
  });
  assert.equal(grpASync.targetGroup?.id, "grp_a");
  assert.deepEqual(
    grpASync.eligibleBots.map((b) => b.id),
    ["b_member"],
  );

  // Even if onStatusChange passes onlyBotIds: ["b_outsider"], outsider is rejected for grp_a
  const outsiderReconnect = selectContextSyncBots({
    bots,
    groups,
    projectGroupId: "grp_a",
    onlyBotIds: ["b_outsider"],
  });
  assert.deepEqual(outsiderReconnect.eligibleBots, []);

  // Private DM chat only selects the DM owner
  const dmSync = selectContextSyncBots({
    bots,
    groups,
    projectGroupId: "dm:b_outsider",
  });
  assert.deepEqual(
    dmSync.eligibleBots.map((b) => b.id),
    ["b_outsider"],
  );

  // BUG-03: Target bot sync failure or offline status must return ok: false with bot names
  const allOk = evaluateTargetContextSync({
    requiredBotIds: ["b_member"],
    syncedOnlineBotIds: ["b_member"],
    failedBotIds: [],
    bots,
  });
  assert.equal(allOk.ok, true);
  assert.deepEqual(allOk.failedBotNames, []);

  const targetRejected = evaluateTargetContextSync({
    requiredBotIds: ["b_member"],
    syncedOnlineBotIds: ["b_member"],
    failedBotIds: ["b_member"],
    bots,
  });
  assert.equal(targetRejected.ok, false);
  assert.deepEqual(targetRejected.failedBotNames, ["MemberBot"]);

  const targetSkippedOffline = evaluateTargetContextSync({
    requiredBotIds: ["b_member", "b_outsider"],
    syncedOnlineBotIds: ["b_member"],
    failedBotIds: [],
    bots,
  });
  assert.equal(targetSkippedOffline.ok, false);
  assert.deepEqual(targetSkippedOffline.failedBotNames, ["OutsiderBot"]);
});

test("BUG-02: resolveChatGroupId pins chat to its owning group regardless of active UI group switch", () => {
  const groups = [{ id: "grp_a" }, { id: "grp_b" }];
  const requirements = [
    { chatId: "grp:grp_a:p1:r1", groupId: "grp_a" },
    { chatId: "grp:grp_b:p2:r2", groupId: "grp_b" },
  ];

  // Even when fallbackGroupId (active group in UI) switches to grp_b, r1 stays pinned to grp_a
  assert.equal(resolveChatGroupId("grp:grp_a:p1:r1", requirements, groups, "grp_b"), "grp_a");
  assert.equal(resolveChatGroupId("grp:grp_b:p2:r2", requirements, groups, "grp_a"), "grp_b");
  assert.equal(resolveChatGroupId("dm:bot_1", requirements, groups, "grp_a"), null);
  // Chat ID prefix fallback if requirement list hasn't indexed yet
  assert.equal(resolveChatGroupId("grp:grp_a:p9:r9", [], groups, "grp_b"), "grp_a");
});

test("BUG-04, BUG-05, BUG-06: group delete target migration, multi-group bot pruning, and queued bot liveness check", () => {
  // BUG-04: Active requirement target in deleted group migrates to fallbackGroupId
  const activeInDeleted = {
    kind: "requirement",
    groupId: "grp_del",
    projectId: "p1",
    requirementId: "r1",
    chatId: "grp:grp_del:p1:r1",
  };
  const migratedTarget = migrateActiveTargetOnGroupDelete(activeInDeleted, "grp_del", "default");
  assert.equal(migratedTarget?.kind, "requirement");
  if (migratedTarget?.kind === "requirement") {
    assert.equal(migratedTarget.groupId, "default");
    assert.equal(migratedTarget.requirementId, "r1");
  }
  const untouchedDm = { kind: "dm", botId: "b1", chatId: "dm:b1" };
  assert.deepEqual(migrateActiveTargetOnGroupDelete(untouchedDm, "grp_del", "default"), untouchedDm);

  // BUG-05: Deleting a bot prunes its ID across all groups (plus cleans any stale orphan IDs)
  const groups = [
    { id: "g1", name: "G1", botIds: ["b1", "b2", "ghost"], mode: "mention", maxTurns: 4 },
    { id: "g2", name: "G2", botIds: ["b2", "b3"], mode: "mention", maxTurns: 4 },
    { id: "g3", name: "G3", botIds: ["b2"], mode: "mention", maxTurns: 4 },
  ];
  const validAfterDelete = new Set(["b1", "b3"]);
  const pruned = pruneGroupBotIds(groups, validAfterDelete, "b2");
  assert.deepEqual(pruned.map((g) => g.botIds), [["b1"], ["b3"], []]);

  // BUG-06: Queued bot must exist, remain enabled, stay online, and still belong to target group
  const liveBots = [
    { id: "b1", name: "Bot1", avatar: "🤖", color: "#111", host: "127.0.0.1", port: 18791, token: "", enabled: true },
    { id: "b_disabled", name: "Disabled", avatar: "🤖", color: "#111", host: "127.0.0.1", port: 18792, token: "", enabled: false },
  ];
  const liveGroups = [{ id: "g1", name: "G1", botIds: ["b1"], mode: "mention", maxTurns: 4 }];
  assert.equal(
    resolveLiveDispatchableBot({
      botId: "b1",
      isPrivate: false,
      targetGroupId: "g1",
      bots: liveBots,
      groups: liveGroups,
      isOnline: () => true,
    })?.id,
    "b1",
  );
  // Deleted bot -> null
  assert.equal(
    resolveLiveDispatchableBot({
      botId: "b_deleted",
      isPrivate: false,
      targetGroupId: "g1",
      bots: liveBots,
      groups: liveGroups,
      isOnline: () => true,
    }),
    null,
  );
  // Disabled while queued -> null
  assert.equal(
    resolveLiveDispatchableBot({
      botId: "b_disabled",
      isPrivate: true,
      bots: liveBots,
      groups: liveGroups,
      isOnline: () => true,
    }),
    null,
  );
  // Removed from group g1 while queued -> null
  assert.equal(
    resolveLiveDispatchableBot({
      botId: "b1",
      isPrivate: false,
      targetGroupId: "g1",
      bots: liveBots,
      groups: [{ id: "g1", name: "G1", botIds: [], mode: "mention", maxTurns: 4 }],
      isOnline: () => true,
    }),
    null,
  );
});

test("BUG-07 & Agy ReadFile source guards remain wired in engines.ts, workbench.ts, and direct.rs", () => {
  const enginesSrc = fs.readFileSync(
    path.join(__dirname, "../src/services/engines.ts"),
    "utf8",
  );
  assert.ok(
    enginesSrc.includes("BUILTIN_ENGINE_PRESETS") &&
      enginesSrc.includes("ensureAndMigrateEngines"),
    "engines.ts must define built-in CLI/API engine presets and lossless migration",
  );

  const workbenchSrc = fs.readFileSync(
    path.join(__dirname, "../src/stores/workbench.ts"),
    "utf8",
  );
  assert.ok(!workbenchSrc.includes("group.value.botIds = group.value.botIds.filter"));
  assert.ok(workbenchSrc.includes("migrateActiveTargetOnGroupDelete("));
  assert.ok(workbenchSrc.includes("pruneGroupBotIds("));
  assert.ok(workbenchSrc.includes("resolveLiveDispatchableBot("));

  const directRustSrc = fs.readFileSync(
    path.join(__dirname, "../src-tauri/src/direct.rs"),
    "utf8",
  );
  assert.ok(directRustSrc.includes("strip_windows_verbatim_prefix"));
  assert.ok(directRustSrc.includes('cmd.arg("--add-dir").arg(dir)'));
  assert.ok(directRustSrc.includes("print_timeout"));
  assert.ok(directRustSrc.includes("is_file_read_tool_blocked"));
});

test("v0.9.6 residual edge cases: deleted topic liveness, group delete differential bot revocation, and edit-mode quick pill sync", () => {
  const bots = [
    { id: "b1", name: "Bot1", avatar: "🤖", color: "#111", host: "127.0.0.1", port: 18791, token: "", enabled: true },
    { id: "b2", name: "Bot2", avatar: "🤖", color: "#222", host: "127.0.0.1", port: 18792, token: "", enabled: true },
  ];
  const groups = [{ id: "g1", name: "G1", botIds: ["b1", "b2"], mode: "mention", maxTurns: 4 }];
  const aliveReqs = [
    { chatId: "grp:g1:proj:p1:req:r1" },
    { chatId: "dm:b1:proj:p_priv:req:r_priv" },
  ];

  // Residual ①: group topic, private-project topic, and root DM liveness
  assert.equal(isChatTargetStillAlive({ chatId: "grp:g1:proj:p1:req:r1", requirements: aliveReqs, bots }), true);
  assert.equal(isChatTargetStillAlive({ chatId: "grp:g1:proj:p1:req:r_deleted", requirements: aliveReqs, bots }), false);
  assert.equal(isChatTargetStillAlive({ chatId: "dm:b1:proj:p_priv:req:r_priv", requirements: aliveReqs, bots }), true);
  assert.equal(isChatTargetStillAlive({ chatId: "dm:b1:proj:p_priv:req:r_priv_del", requirements: aliveReqs, bots }), false);
  assert.equal(isChatTargetStillAlive({ chatId: "dm:b1", requirements: aliveReqs, bots }), true);
  assert.equal(isChatTargetStillAlive({ chatId: "dm:b_missing", requirements: aliveReqs, bots }), false);

  // When topic was deleted mid-queue, resolveLiveDispatchableBot returns null even if bot & group are alive
  assert.equal(
    resolveLiveDispatchableBot({
      botId: "b1",
      isPrivate: false,
      targetGroupId: "g1",
      chatId: "grp:g1:proj:p1:req:r_deleted",
      requirements: aliveReqs,
      bots,
      groups,
      isOnline: () => true,
    }),
    null,
  );
  assert.equal(
    resolveLiveDispatchableBot({
      botId: "b1",
      isPrivate: false,
      targetGroupId: "g1",
      chatId: "grp:g1:proj:p1:req:r1",
      requirements: aliveReqs,
      bots,
      groups,
      isOnline: () => true,
    })?.id,
    "b1",
  );

  // Residual ②: computeRemovedGroupBotIds identifies differential bots when deleting/updating a group
  assert.deepEqual(computeRemovedGroupBotIds(["b1", "b2", "b3", "b2"], ["b1", "b4"]), ["b2", "b3"]);
  assert.deepEqual(computeRemovedGroupBotIds(["b1"], ["b1", "b2"]), []);

  // Source guards for abortChatExecution, deleteGroup revocation + full resync, and BotModal edit-mode pill sync
  const workbenchSrc = fs.readFileSync(
    path.join(__dirname, "../src/stores/workbench.ts"),
    "utf8",
  );
  assert.match(
    workbenchSrc,
    /async function deleteRequirement[\s\S]*?abortChatExecution\(req\.chatId,\s*req\.groupId\);/,
    "deleteRequirement must abort active and queued chat executions",
  );
  assert.match(
    workbenchSrc,
    /async function deleteProject[\s\S]*?abortChatExecution\(req\.chatId,\s*req\.groupId\);/,
    "deleteProject must abort active and queued chat executions for all project topics",
  );
  assert.match(
    workbenchSrc,
    /async function deleteGroup[\s\S]*?migrateActiveTargetOnGroupDelete\(/,
    "deleteGroup must migrate active target and projects to fallback group",
  );
});

test("BUG-08 & BUG-10: validateChatDispatchTarget and findRegenerateTriggerUserMessage block removed group bots and missing triggers", () => {
  const bots = [
    {
      id: "api_in",
      name: "ApiInGroup",
      avatar: "🤖",
      color: "#111",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: { provider: "deepseek", model: "deepseek-chat", keyEnv: "DEEPSEEK_API_KEY", handle: "api_in" },
    },
    {
      id: "api_removed",
      name: "ApiRemovedFromGroup",
      avatar: "🤖",
      color: "#222",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: { provider: "deepseek", model: "deepseek-chat", keyEnv: "DEEPSEEK_API_KEY", handle: "api_out" },
    },
    {
      id: "local_in",
      name: "LocalInGroup",
      avatar: "🛠️",
      color: "#333",
      host: "127.0.0.1",
      port: 18791,
      token: "",
      enabled: true,
    },
    {
      id: "local_removed",
      name: "LocalRemovedFromGroup",
      avatar: "🛠️",
      color: "#444",
      host: "127.0.0.1",
      port: 18792,
      token: "",
      enabled: true,
    },
  ];
  const groups = [{ id: "g1", name: "核心群", botIds: ["api_in", "local_in"], mode: "mention", maxTurns: 4 }];
  const projects = [
    {
      id: "p1",
      groupId: "g1",
      name: "Mayflower",
      icon: "🌸",
      workDir: "/repo/mayflower",
      background: "",
      writeDirs: ["/repo/mayflower"],
      createdAt: "2026-12-19T00:00:00Z",
    },
    {
      id: "p_priv",
      groupId: "dm:api_in",
      name: "PrivateProj",
      icon: "🔒",
      workDir: "/repo/priv",
      background: "",
      writeDirs: [],
      createdAt: "2026-12-19T00:00:00Z",
    },
  ];
  const requirements = [
    {
      id: "r1",
      groupId: "g1",
      projectId: "p1",
      title: "Topic 1",
      chatId: "grp:g1:proj:p1:req:r1",
      status: "in_progress",
      createdAt: "2026-12-19T00:00:00Z",
    },
    {
      id: "r_priv",
      groupId: "dm:api_in",
      projectId: "p_priv",
      title: "Private Topic",
      chatId: "dm:api_in:proj:p_priv:req:r_priv",
      status: "in_progress",
      createdAt: "2026-12-19T00:00:00Z",
    },
  ];

  // BUG-08: Removed group API bot cannot regenerate even though globally enabled & online
  const removedRegen = validateChatDispatchTarget({
    botId: "api_removed",
    chatId: "grp:g1:proj:p1:req:r1",
    bots,
    groups,
    requirements,
    projects,
    isOnline: () => true,
    requireApiBot: true,
  });
  assert.equal(removedRegen.ok, false);
  if (!removedRegen.ok) assert.equal(removedRegen.reason, "not_member");

  // Active group API bot succeeds
  const validRegen = validateChatDispatchTarget({
    botId: "api_in",
    chatId: "grp:g1:proj:p1:req:r1",
    bots,
    groups,
    requirements,
    projects,
    isOnline: () => true,
    requireApiBot: true,
  });
  assert.equal(validRegen.ok, true);

  // Private topic rejects other bots
  const wrongDmOwner = validateChatDispatchTarget({
    botId: "api_removed",
    chatId: "dm:api_in:proj:p_priv:req:r_priv",
    bots,
    groups,
    requirements,
    projects,
    isOnline: () => true,
    requireApiBot: true,
  });
  assert.equal(wrongDmOwner.ok, false);
  if (!wrongDmOwner.ok) assert.equal(wrongDmOwner.reason, "not_member");

  // BUG-10: Removed group local bot cannot execute historical inline button callback
  const removedBtn = validateChatDispatchTarget({
    botId: "local_removed",
    chatId: "grp:g1:proj:p1:req:r1",
    bots,
    groups,
    requirements,
    projects,
    isOnline: () => true,
    requireLocalBot: true,
  });
  assert.equal(removedBtn.ok, false);
  if (!removedBtn.ok) assert.equal(removedBtn.reason, "not_member");

  // BUG-10: Broken/deleted project or mismatched project-topic groupId blocks inline button callback
  const brokenProjBtn = validateChatDispatchTarget({
    botId: "local_in",
    chatId: "grp:g1:proj:p1:req:r1",
    bots,
    groups,
    requirements,
    projects: [],
    isOnline: () => true,
    requireLocalBot: true,
  });
  assert.equal(brokenProjBtn.ok, false);
  if (!brokenProjBtn.ok) assert.equal(brokenProjBtn.reason, "invalid_topic_context");

  // Trigger user message lookup stops at context_divider and ignores deleted user prompts
  const msgs = [
    { id: "u1", chatId: "c1", apiRecipients: ["api_in"], senderType: "user", senderName: "你", text: "第一问", createdAt: "t1" },
    { id: "b1", chatId: "c1", botId: "api_in", senderType: "bot", senderName: "AI", text: "第一答", createdAt: "t2" },
    { id: "div1", chatId: "c1", kind: "context_divider", senderType: "system", senderName: "系统", text: "分隔", createdAt: "t3" },
    { id: "u2_del", chatId: "c1", senderType: "user", senderName: "你", text: "已删提问", deletedAt: "t4_del", createdAt: "t4" },
    { id: "b2", chatId: "c1", botId: "api_in", senderType: "bot", senderName: "AI", text: "孤儿回复", createdAt: "t5" },
  ];
  assert.equal(findRegenerateTriggerUserMessage(msgs, "b1")?.id, "u1");
  assert.equal(findRegenerateTriggerUserMessage(msgs, "b2"), null);
});

test("BUG-09, BUG-11, BUG-12: OpenCode build lock mutex, attachment upload failure lock rollback, and queued bot busy guard", async () => {
  const openCodeBuildBot = {
    id: "oc_build",
    api: { provider: "opencode", model: "", handle: "opencode", directMode: "build" },
  };
  const openCodePlanBot = {
    id: "oc_plan",
    api: { provider: "opencode", model: "", handle: "opencode_plan", directMode: "plan" },
  };
  const projects = [
    {
      id: "proj_lock",
      groupId: "g1",
      name: "LockedRepo",
      icon: "🦀",
      workDir: "/workspace/locked-repo",
      background: "",
      writeDirs: ["/workspace/locked-repo"],
      createdAt: "2026-12-19T00:00:00Z",
    },
    {
      id: "proj_noworkdir",
      groupId: "g1",
      name: "NoDirRepo",
      icon: "📁",
      workDir: "   ",
      background: "",
      writeDirs: [],
      createdAt: "2026-12-19T00:00:00Z",
    },
  ];
  const requirements = [
    {
      id: "req_a",
      groupId: "g1",
      projectId: "proj_lock",
      title: "话题 A",
      chatId: "grp:g1:proj:proj_lock:req:req_a",
      status: "in_progress",
      createdAt: "2026-12-19T00:00:00Z",
    },
    {
      id: "req_b",
      groupId: "g1",
      projectId: "proj_lock",
      title: "话题 B",
      chatId: "grp:g1:proj:proj_lock:req:req_b",
      status: "in_progress",
      createdAt: "2026-12-19T00:00:00Z",
    },
    {
      id: "req_nodir",
      groupId: "g1",
      projectId: "proj_noworkdir",
      title: "无目录话题",
      chatId: "grp:g1:proj:proj_noworkdir:req:req_nodir",
      status: "in_progress",
      createdAt: "2026-12-19T00:00:00Z",
    },
  ];

  // BUG-09: OpenCode build requires bound workDir topic; plan mode does not require write lock
  assert.deepEqual(
    validateOpenCodeBuildContext({
      bot: openCodePlanBot,
      chatId: "dm:oc_plan",
      requirements,
      projects,
    }),
    { needsLock: false, ok: true },
  );
  assert.deepEqual(
    validateOpenCodeBuildContext({
      bot: openCodeBuildBot,
      chatId: "dm:oc_build",
      requirements,
      projects,
    }),
    { needsLock: true, ok: false, reason: "missing_workdir" },
  );
  assert.deepEqual(
    validateOpenCodeBuildContext({
      bot: openCodeBuildBot,
      chatId: "grp:g1:proj:proj_noworkdir:req:req_nodir",
      requirements,
      projects,
    }),
    { needsLock: true, ok: false, reason: "missing_workdir" },
  );
  const validBuildCtx = validateOpenCodeBuildContext({
    bot: openCodeBuildBot,
    chatId: "grp:g1:proj:proj_lock:req:req_b",
    requirements,
    projects,
  });
  assert.equal(validBuildCtx.ok, true);
  assert.equal(validBuildCtx.needsLock, true);

  // BUG-09 & BUG-11: Cross-topic write lock blocks Topic B regenerate while Topic A holds lock; rollback releases cleanly
  await releaseProjectWriteLock("proj_lock", "*");
  const lockA = await acquireProjectWriteLock("proj_lock", "req_a", "话题 A", false);
  assert.equal(lockA.acquired, true);

  // Same topic re-entrant lock acquisition (e.g. sendChatMessage -> runApiTurn) succeeds
  const reentrantA = await acquireProjectWriteLock("proj_lock", "req_a", "话题 A", false);
  assert.equal(reentrantA.acquired, true);

  // Topic B attempting regenerate while Topic A holds lock is rejected
  const blockedB = await acquireProjectWriteLock("proj_lock", "req_b", "话题 B", false);
  assert.equal(blockedB.acquired, false);
  assert.equal(blockedB.holder?.requirement_id, "req_a");

  // Simulate BUG-11 attachment upload failure cleanup releasing Topic A's lock
  await releaseProjectWriteLock("proj_lock", "req_a");
  assert.equal((await getProjectWriteLocks()).some((l) => l.project_id === "proj_lock"), false);

  // After rollback release, Topic B immediately acquires the project write lock without residue
  const unblockedB = await acquireProjectWriteLock("proj_lock", "req_b", "话题 B", false);
  assert.equal(unblockedB.acquired, true);
  await releaseProjectWriteLock("proj_lock", "req_b");

  // BUG-12: Queued bot (not yet in apiPending) is detected as busy and blocked from duplicate regenerate
  const apiPending = new Map([["bot_a:chat_1", "req_1"]]);
  const queuedBotIds = new Set(["bot_b"]);
  assert.equal(
    isBotBusyInChat({ botId: "bot_a", chatId: "chat_1", apiPendingKeys: apiPending, queuedBotIds }),
    true,
  );
  assert.equal(
    isBotBusyInChat({ botId: "bot_b", chatId: "chat_1", apiPendingKeys: apiPending, queuedBotIds }),
    true,
  );
  assert.equal(
    isBotBusyInChat({ botId: "bot_c", chatId: "chat_1", apiPendingKeys: apiPending, queuedBotIds }),
    false,
  );

  // Source wiring guards across MessageList.vue and workbench.ts for BUG-08..BUG-13
  const msgListSrc = fs.readFileSync(
    path.join(__dirname, "../src/components/MessageList.vue"),
    "utf8",
  );
  assert.ok(
    msgListSrc.includes("function canRegenerateSameBot") &&
      msgListSrc.includes("store.chatBots.some((b) => b.id === msg.botId && b.api"),
    "MessageList.vue must gate same-bot regenerate button on store.chatBots membership",
  );

  const workbenchSrc = fs.readFileSync(
    path.join(__dirname, "../src/stores/workbench.ts"),
    "utf8",
  );
  assert.match(
    workbenchSrc,
    /async function runApiTurn[\s\S]*?validateChatDispatchTarget\([\s\S]*?validateOpenCodeBuildContext\([\s\S]*?acquireManagedWriteLock\([\s\S]*?plan\.cutoffMissing[\s\S]*?plan\.cutoffTargetMismatch/,
    "runApiTurn must enforce membership, OpenCode build lock, and missing/mismatched cutoff abort",
  );
  assert.match(
    workbenchSrc,
    /try\s*\{[\s\S]*?await appendAndPersistMessage\(localMsg\);[\s\S]*?\}\s*catch\s*\(err\)\s*\{[\s\S]*?await sendLockGuard\.release\(\);/,
    "sendChatMessage must roll back acquired write lock when attachment processing or message persistence throws",
  );
  assert.match(
    workbenchSrc,
    /async function clickInlineButton[\s\S]*?validateChatDispatchTarget\([\s\S]*?requireLocalBot:\s*true[\s\S]*?theBotForThisButtonIsUnavailable/,
    "clickInlineButton must validate context and safely reject retired local agent-bot callbacks",
  );
  assert.match(
    workbenchSrc,
    /async function regenerateBotMessage[\s\S]*?validateChatDispatchTarget\([\s\S]*?isBotBusyInChat\([\s\S]*?findRegenerateTriggerUserMessage\([\s\S]*?runApiTurn\(bot,\s*cid,\s*\{\s*cutoffMessageId:\s*triggerUserMsg\.id,\s*allowCutoffTargetWithoutRecipient:\s*switchingBot \|\| targetMsg\.regenerateRecipientId === bot\.id,\s*latestImages:/,
    "regenerateBotMessage must enforce membership, queue/running busy check, and original prompt cutoffMessageId without mutating apiRecipients",
  );
});

test("BUG-14: triggerMessageId exact matching on deleted prompt & interleaved replies, recipient immutability, and fork/import ID remapping", () => {
  // 1. Interleaved replies: u1 (for BotA) -> u2 (for BotB) -> bB (for u2) -> bA (late reply for u1)
  const interleaved = [
    { id: "u1", chatId: "c1", senderType: "user", senderName: "你", text: "问A的问题", apiRecipients: ["bot_a"], createdAt: "t1" },
    { id: "u2", chatId: "c1", senderType: "user", senderName: "你", text: "问B的问题", apiRecipients: ["bot_b"], createdAt: "t2" },
    { id: "bB", chatId: "c1", botId: "bot_b", senderType: "bot", senderName: "BotB", text: "B的回答", triggerMessageId: "u2", createdAt: "t3" },
    { id: "bA", chatId: "c1", botId: "bot_a", senderType: "bot", senderName: "BotA", text: "A迟到的回答", triggerMessageId: "u1", createdAt: "t4" },
  ];
  assert.equal(findRegenerateTriggerUserMessage(interleaved, "bA")?.id, "u1");
  assert.equal(findRegenerateTriggerUserMessage(interleaved, "bB")?.id, "u2");

  // 2. Deleted original prompt: deleting u2 must NOT allow bB to fall back to u1
  const afterPhysicalDeleteU2 = interleaved.filter((m) => m.id !== "u2");
  assert.equal(findRegenerateTriggerUserMessage(afterPhysicalDeleteU2, "bB"), null);
  assert.equal(findRegenerateTriggerUserMessage(afterPhysicalDeleteU2, "bA")?.id, "u1");

  // Tombstone or deletedAt on u1 also blocks bA from regenerating
  assert.equal(findRegenerateTriggerUserMessage(interleaved, "bA", { u1: "2026-12-19T03:00:00Z" }), null);

  // Legacy messages without triggerMessageId: consecutive same-bot replies after deleted middle prompt return null
  const legacyAfterDelete = [
    { id: "u1", chatId: "c1", senderType: "user", senderName: "你", text: "旧问题1", createdAt: "t1" },
    { id: "b1", chatId: "c1", botId: "bot_a", senderType: "bot", senderName: "BotA", text: "旧回答1", createdAt: "t2" },
    { id: "b2", chatId: "c1", botId: "bot_a", senderType: "bot", senderName: "BotA", text: "旧回答2(原提问已删)", createdAt: "t4" },
  ];
  assert.equal(findRegenerateTriggerUserMessage(legacyAfterDelete, "b2"), null);

  // 3. Topic fork remaps triggerMessageId alongside message id and replyTo.messageId
  let forkSeq = 0;
  const forked = buildForkedTopicMessages(
    interleaved,
    "bA",
    "grp:g1:proj:p1:req:forked",
    (p = "msg") => `${p}_fork_${++forkSeq}`,
  );
  assert.ok(Array.isArray(forked) && forked.length === 4);
  const [forkU1, forkU2, forkBB, forkBA] = forked;
  assert.notEqual(forkU1.id, "u1");
  assert.notEqual(forkU2.id, "u2");
  assert.equal(forkBA.triggerMessageId, forkU1.id);
  assert.equal(forkBB.triggerMessageId, forkU2.id);
  assert.equal(findRegenerateTriggerUserMessage(forked, forkBA.id)?.id, forkU1.id);
  assert.equal(findRegenerateTriggerUserMessage(forked, forkBB.id)?.id, forkU2.id);

  // 4. Historical import remaps triggerMessageId to newly materialized message IDs
  let impSeq = 0;
  const imported = materializeImportedMessages({
    messages: interleaved,
    newChatId: "grp:g1:proj:p1:req:imported",
    makeId: (p) => `${p}_imp_${++impSeq}`,
    bots: [],
  });
  const [impU1, impU2, impBB, impBA] = imported.messages;
  assert.notEqual(impU1.id, "u1");
  assert.equal(impBA.triggerMessageId, impU1.id);
  assert.equal(impBB.triggerMessageId, impU2.id);
  assert.equal(findRegenerateTriggerUserMessage(imported.messages, impBA.id)?.id, impU1.id);

  // 5. Verify regenerateBotMessage in workbench.ts never mutates triggerUserMsg.apiRecipients
  const workbenchSrc = fs.readFileSync(
    path.join(__dirname, "../src/stores/workbench.ts"),
    "utf8",
  );
  const regenFnMatch = workbenchSrc.match(
    /async function regenerateBotMessage[\s\S]*?function resolveBotModelForChat/,
  );
  assert.ok(regenFnMatch, "regenerateBotMessage block found");
  assert.equal(
    regenFnMatch[0].includes("apiRecipients"),
    false,
    "regenerateBotMessage must not mutate historical apiRecipients",
  );
  assert.match(
    workbenchSrc,
    /const resolvedTriggerId = opts\?\.cutoffMessageId\?\.trim\(\) \|\| plan\.targetUserMessageId;[\s\S]*?triggerMessageId:\s*resolvedTriggerId/,
    "runApiTurn must persist triggerMessageId on newly created bot replies",
  );
});

test("BUG-15, BUG-16, BUG-18: early local bot completion lock release, pre-await sequential queue reservation, and atomic inline button write lock", async () => {
  await releaseProjectWriteLock("proj_coord", "*");
  const progress = [];
  const observedLocks = new Map();
  const reqMap = new Map([
    ["grp:g1:proj:proj_coord:req:req_a", { id: "req_a", projectId: "proj_coord", title: "话题 A", chatId: "grp:g1:proj:proj_coord:req:req_a" }],
    ["grp:g1:proj:proj_coord:req:req_b", { id: "req_b", projectId: "proj_coord", title: "话题 B", chatId: "grp:g1:proj:proj_coord:req:req_b" }],
  ]);

  const coord = createWriteLockCoordinator({
    acquireBackendLock: (pid, rid, title, force) => acquireProjectWriteLock(pid, rid, title, force),
    releaseBackendLock: (pid, rid) => releaseProjectWriteLock(pid, rid),
    getProgress: () => progress,
    resolveRequirementByChatId: (cid) => reqMap.get(cid),
    resolveChatIdByRequirementId: (rid) =>
      Array.from(reqMap.values()).find((r) => r.id === rid)?.chatId,
    onHolderObserved: (pid, holder) => observedLocks.set(pid, holder),
    onRequirementUnlocked: (pid, rid) => {
      if (observedLocks.get(pid)?.requirement_id === rid) {
        observedLocks.delete(pid);
      }
    },
  });

  const proj = { id: "proj_coord", name: "CoordRepo" };
  const reqA = reqMap.get("grp:g1:proj:proj_coord:req:req_a");
  const reqB = reqMap.get("grp:g1:proj:proj_coord:req:req_b");

  // === BUG-15: Local bot finishes BEFORE OpenCode build refcount hits zero ===
  const outerSendLock = await coord.acquire(proj, reqA, false);
  assert.equal(outerSendLock.ok, true);
  const openCodeTurnLock = await coord.acquire(proj, reqA, false);
  assert.equal(openCodeTurnLock.ok, true);
  coord.markLocalBotPending(reqA.chatId, "local_fast");

  // Local bot finishes early while OpenCode is still running
  coord.clearLocalBotPending(reqA.chatId, "local_fast");
  const releasedTooEarly = await coord.maybeReleaseForChat(reqA.chatId);
  assert.equal(releasedTooEarly, false, "Lock must stay held while OpenCode refcount > 0");
  assert.equal((await coord.acquire(proj, reqB, false)).ok, false);

  // Now OpenCode finishes and outer send guard settles -> refcount drops to 0 and re-checks local state
  if (openCodeTurnLock.ok) await openCodeTurnLock.release();
  if (outerSendLock.ok) await outerSendLock.release();

  // Lock must be released immediately without waiting for another local event!
  assert.equal(observedLocks.has("proj_coord"), false);
  assert.equal((await getProjectWriteLocks()).some((l) => l.project_id === "proj_coord"), false);

  // Verify symmetric ordering: OpenCode finishes first while local bot is still running
  const outerSendLock2 = await coord.acquire(proj, reqA, false);
  coord.markLocalBotPending(reqA.chatId, "local_slow");
  if (outerSendLock2.ok) await outerSendLock2.release();
  // Still held because local_slow hasn't completed yet
  assert.equal((await coord.acquire(proj, reqB, false)).ok, false);
  coord.clearLocalBotPending(reqA.chatId, "local_slow");
  await coord.maybeReleaseForChat(reqA.chatId);
  assert.equal((await getProjectWriteLocks()).some((l) => l.project_id === "proj_coord"), false);

  // === BUG-18: Inline button callback acquires atomic write lock across sync -> send -> completion ===
  const btnLockA = await coord.acquire(proj, reqA, false);
  assert.equal(btnLockA.ok, true);
  // While Topic A's button callback is syncing context (before sendMessage), Topic B CANNOT acquire lock
  const concurrentTopicBDuringSync = await coord.acquire(proj, reqB, false);
  assert.equal(concurrentTopicBDuringSync.ok, false);

  // Topic A button callback dispatches to local bot and releases outer guard into local event tracking
  coord.markLocalBotPending(reqA.chatId, "local_btn_bot");
  if (btnLockA.ok) await btnLockA.release();
  // While local_btn_bot is executing the button command, Topic B still CANNOT acquire lock
  const concurrentTopicBDuringExec = await coord.acquire(proj, reqB, false);
  assert.equal(concurrentTopicBDuringExec.ok, false);

  // Local bot completes button command -> lock releases cleanly, Topic B can now acquire
  coord.clearLocalBotPending(reqA.chatId, "local_btn_bot");
  await coord.maybeReleaseForChat(reqA.chatId);
  const topicBAfterBtnDone = await coord.acquire(proj, reqB, false);
  assert.equal(topicBAfterBtnDone.ok, true);
  if (topicBAfterBtnDone.ok) await topicBAfterBtnDone.release();

  // === BUG-16: Pre-await sequential queue reservation prevents two queues on the same topic from overwriting ===
  const seqRegistry = new Map();
  const q1 = tryReserveSequentialQueue(seqRegistry, reqA.chatId, ["bot_a", "bot_b"]);
  assert.ok(q1);
  assert.equal(q1.phase, "preparing");
  // Simulate bot_a dequeued and running while bot_b remains; second sequential send targets disjoint bots [bot_c, bot_d]
  q1.phase = "running";
  q1.botIds.delete("bot_a");
  const q2 = tryReserveSequentialQueue(seqRegistry, reqA.chatId, ["bot_c", "bot_d"]);
  assert.equal(q2, null, "Second sequential queue on the same topic must be rejected");
  assert.equal(seqRegistry.get(reqA.chatId), q1, "Original queue q1 must never be overwritten");
  // Failed second attempt cleanup must not delete q1
  releaseSequentialQueueIfMatch(seqRegistry, reqA.chatId, q2);
  assert.equal(seqRegistry.get(reqA.chatId), q1);
  // Once q1 finishes, topic can accept a new sequential queue
  releaseSequentialQueueIfMatch(seqRegistry, reqA.chatId, q1);
  const q3 = tryReserveSequentialQueue(seqRegistry, reqA.chatId, ["bot_c", "bot_d"]);
  assert.ok(q3);
  releaseSequentialQueueIfMatch(seqRegistry, reqA.chatId, q3);

  // Verify pre-await reservation wiring in workbench.ts (tryReserveSequentialQueue appears BEFORE first await readFileAsDataUrl)
  const workbenchSrc = fs.readFileSync(
    path.join(__dirname, "../src/stores/workbench.ts"),
    "utf8",
  );
  const sendBlock = workbenchSrc.slice(
    workbenchSrc.indexOf("async function sendChatMessage"),
    workbenchSrc.indexOf("async function clickInlineButton"),
  );
  const reservePos = sendBlock.indexOf("tryReserveSequentialQueue(");
  const firstAwaitPos = sendBlock.indexOf("await ");
  assert.ok(
    reservePos > 0 && firstAwaitPos > reservePos,
    "sendChatMessage must call tryReserveSequentialQueue synchronously before its first await",
  );
});

test("BUG-19: reject ambiguous legacy replies and restrict overrides to a different bot", () => {
  const a = { id: "a", chatId: "c", senderType: "user", apiRecipients: ["A"] };
  const b = { ...a, id: "b", apiRecipients: ["B"] };
  const reply = { id: "r", chatId: "c", senderType: "bot", botId: "A" };
  const peer = { ...reply, id: "peer", botId: "B", triggerMessageId: "b" };
  const find = (history, override) =>
    findRegenerateTriggerUserMessage(history, "r", undefined, override);
  assert.equal(find([a, b, reply]), null);
  assert.equal(find([a, b, peer, reply], "B"), null);
  assert.equal(find([a, { ...a, id: "a2" }, reply]), null);
  assert.equal(find([{ ...a, apiRecipients: undefined }, reply]), null);
  assert.equal(find([a, reply]), a);
  const tagged = { ...reply, triggerMessageId: "b" };
  assert.equal(find([a, b, tagged]), null);
  assert.equal(find([a, b, tagged], "A"), null);
  assert.equal(find([a, b, tagged], "C"), b);
  assert.deepEqual(b.apiRecipients, ["B"]);
});

test("BUG-20: duplicate send and callback cannot clear an outstanding local write", async () => {
  const { coord, req, releases } = lockFixture([]);
  const first = await coord.acquire({ id: "p" }, req);
  const rollback = coord.markLocalBotPending("c", "A");
  await first.release();
  for (const action of ["send", "button"]) {
    const guard = await coord.acquire({ id: "p" }, req);
    assert.equal(coord.markLocalBotPending("c", "A"), null, action);
    await guard.release();
    assert.equal(releases.length, 0);
  }
  coord.clearLocalBotPending("c", "A");
  const retry = coord.markLocalBotPending("c", "A");
  rollback();
  assert.equal(await coord.maybeReleaseForChat("c"), false);
  retry();
  assert.equal(await coord.maybeReleaseForChat("c"), true);
  assert.equal(releases.length, 1);
});

function lockFixture(progress) {
  const releases = [];
  const req = { id: "r", projectId: "p", chatId: "c", title: "topic" };
  const coord = createWriteLockCoordinator({
    acquireBackendLock: async () => ({ acquired: true }),
    releaseBackendLock: async (...args) => releases.push(args),
    resolveRequirementByChatId: () => req,
    resolveChatIdByRequirementId: () => req.chatId,
    getProgress: () => progress,
  });
  return { coord, req, releases };
}

test("BUG-21: local completion releases despite pending API and queue progress", async () => {
  const progress = [
    { chatId: "c", botId: "api", source: "api" },
    { chatId: "c", botId: "queued", source: "queue" },
    { chatId: "c", botId: "A", source: "local" },
  ];
  const { coord, req, releases } = lockFixture(progress);
  const guard = await coord.acquire({ id: "p" }, req);
  await guard.release();
  assert.equal(releases.length, 0);
  progress.pop();
  assert.equal(await coord.maybeReleaseForChat("c"), true);
  progress.length = 0;
  assert.deepEqual(releases, [["p", "r"]]);
});

test("BUG-25: an in-flight reacquisition cannot be overtaken by the first release", async () => {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let held = false;
  const coord = createWriteLockCoordinator({
    acquireBackendLock: async () => {
      if (held) {
        entered.resolve();
        await resume.promise;
      }
      held = true;
      return { acquired: true };
    },
    releaseBackendLock: async () => { held = false; },
    getProgress: () => [],
  });
  const req = { id: "r", chatId: "c" };
  const first = await coord.acquire({ id: "p" }, req);
  const next = coord.acquire({ id: "p" }, req);
  await entered.promise;
  const releasing = first.release();
  resume.resolve();
  const second = await next;
  await releasing;
  assert.equal(held, true);
  await second.release();
  assert.equal(held, false);
});

test("BUG-26: a switched reply carries scoped approval and imports cannot grant it", () => {
  const prompt = { id: "u", chatId: "c", senderType: "user", apiRecipients: ["A"], text: "Q" };
  const reply = { id: "r", chatId: "c", senderType: "bot", botId: "B", triggerMessageId: "u",
    regenerateRecipientId: "B", text: "R" };
  assert.equal(findRegenerateTriggerUserMessage([prompt, reply], "r"), prompt);
  assert.equal(findRegenerateTriggerUserMessage([prompt, { ...reply, botId: "C" }], "r"), null);
  let n = 0;
  const result = materializeImportedMessages({
    messages: [prompt, reply], newChatId: "new", bots: [], makeId: () => String(++n),
  });
  assert.equal(result.messages[1].regenerateRecipientId, undefined);
  assert.deepEqual(prompt.apiRecipients, ["A"]);
});

// Exercise the store's actual functions without loading Vue or a native runtime.
function storeActions(names, bindings) {
  const src = fs.readFileSync(path.join(__dirname, "../src/stores/workbench.ts"), "utf8");
  const body = names.map((name) => {
    const start = src.search(new RegExp("^  (?:async )?function " + name + "\\(", "m"));
    assert.notEqual(start, -1, name);
    return src.slice(start, src.indexOf("\n  }", start) + 4);
  }).join("\n");
  const deps = { msgText, ...workspace, ...bindings };
  return Function(...Object.keys(deps), stripTypeScriptTypes(body) + "\nreturn {" + names.join(",") + "};")(
    ...Object.values(deps),
  );
}

test("BUG-22: switching chat during asynchronous confirmation aborts the send", async () => {
  const activeChatId = { value: "a" };
  let sent = false;
  const { confirmPendingExternalSend } = storeActions(["confirmPendingExternalSend"], {
    activeChatId, externalSendAckBotIds: { value: [] },
    pendingExternalSend: { value: { chatId: "a", firstTimeBots: [{ id: "A" }] } },
    saveState: async () => { activeChatId.value = "b"; },
    showToast: () => {}, sendChatMessage: async () => { sent = true; },
  });
  await confirmPendingExternalSend(true);
  assert.equal(sent, false);
});

test("v1.2.4 retired local agent-bot: workbench.ts removes BotConnection WebSocket lifecycle while preserving parallel API partial-failure reporting", async () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/stores/workbench.ts"), "utf8");
  assert.equal(src.includes("new BotConnection("), false);
  assert.equal(src.includes("function handleBotEvent("), false);
  assert.equal(src.includes("discoverLocalBots("), false);

  const chatId = "grp:g:proj:p:req:r";
  const bots = [
    { id: "A", name: "Alpha", enabled: true, api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "alpha" } },
    { id: "B", name: "Beta", enabled: true, api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-reasoner", handle: "beta" } },
  ];
  const notices = [];
  const history = [];
  const req = { chatId, id: "r", projectId: "p", groupId: "g" };
  const { sendChatMessage } = storeActions(["sendChatMessage"], {
    activeTarget: { value: { ...req, kind: "requirement", requirementId: "r" } },
    activeProject: { value: { id: "p", groupId: "g", workDir: "", writeDirs: [] } },
    activeRequirement: { value: req },
    activeChatId: { value: chatId },
    chatBots: { value: bots },
    bots: { value: bots },
    groups: { value: [{ id: "g", botIds: ["A", "B"] }] },
    requirements: { value: [req] },
    isPrivate: { value: false },
    replyDraft: { value: null },
    externalSendAckBotIds: { value: ["A", "B"] },
    extensionsConfig: { value: { enableApiMcpTools: false } },
    mcpServers: { value: [] },
    sequentialQueues: new Map(),
    apiPending: new Map(),
    progressByKey: {},
    messagesByChat: { [chatId]: history },
    createId: () => "u",
    ensureRuntime: () => ({ status: "online" }),
    extractMentions: () => [],
    mentionsApi: () => true,
    isSupportedImageFile: () => false,
    isSupportedTextFile: () => true,
    extractAtFileMentions: () => [],
    isDirect: () => false,
    resolveOrderedTargetBots: () => bots,
    resolveGroupIdForChat: () => "g",
    appendAndPersistMessage: async (m) => history.push(m),
    clearTurnBotExclusionsForChat: () => {},
    runApiTurn: async (bot, _cid, opts) => {
      if (bot.id === "B") opts?.onFailure?.("HTTP 503");
    },
    window: globalThis,
    writeLockCoordinator: lockFixture([]).coord,
    maybeReleaseProjectLock: async () => {},
    showToast: (text) => notices.push(text),
  });
  assert.equal(await sendChatMessage("Q", [], false, { dispatchMode: "parallel" }), true);
  await new Promise(setImmediate);
  assert.match(notices.at(-1) || "", /Beta/);
  assert.doesNotMatch(notices.at(-1) || "", /Alpha/);
});

test("BUG-30: queued plan keeps policy and model across an asynchronous skill read", async () => {
  const skill = Promise.withResolvers();
  let shared = false;
  const profile = { provider: "compatible", model: "original" };
  const { prepareApiTurn } = storeActions(["prepareApiTurn"], {
    resolveGroupIdForChat: () => null, chatSystemPrompts: {}, requirements: { value: [] },
    isChatProjectBackgroundEnabled: () => false, extensionsConfig: { value: {} },
    isGroupContextShared: () => shared, getEffectivePeerReplyPolicy: () => "compact",
    contextBudgetPreset: { value: "standard" }, resolveBotModelForChat: () => null,
    resolveBotReasoningForChat: () => ({}), isDirect: () => false,
    readSkillNative: () => skill.promise, buildSkillSystemSection: () => "",
    buildContextPlan: (_history, _bot, _chat, opts) => opts,
  });
  const preparing = prepareApiTurn({ id: "a", api: profile }, "c", { activeSkillNames: ["s"] }, []);
  profile.model = "changed";
  shared = true;
  skill.resolve({ name: "s", content: "ok" });
  const snapshot = await preparing;
  assert.equal(snapshot.plan.shareGroupContext, false);
  assert.equal(snapshot.effectiveProfile.model, "original");
});

test("BUG-32: stop during preparation prevents any external invocation", async () => {
  const bot = { id: "A", api: { provider: "compatible" } };
  const prepared = Promise.withResolvers();
  let invoked = 0;
  const apiPending = new Map();
  const f = storeActions(["runApiTurn", "stopApiTurn"], {
    bots: { value: [bot] }, groups: { value: [] }, requirements: { value: [] }, projects: { value: [] },
    ensureRuntime: () => ({ status: "online" }), apiPending, progressByKey: {}, cancelPhaseByChat: {},
    createId: () => "test", cancelApiChat: async () => {}, requestApiChat: () => { invoked++; },
  });
  const turn = f.runApiTurn(bot, "dm:A", { prepared: prepared.promise });
  assert.equal(apiPending.size, 1);
  f.stopApiTurn("A", "dm:A", true);
  prepared.resolve({ plan: { turns: [{ role: "user", content: "Q" }] } });
  await turn;
  assert.equal(invoked, 0);
  assert.equal(apiPending.size, 0);
});

test("BUG-22 residual: customAction confirmation aborts on chat switch and recipient fingerprint detects endpoint/mode drift", async () => {
  const activeChatId = { value: "chat_a" };
  let ranCustom = false;
  const { confirmPendingExternalSend } = storeActions(["confirmPendingExternalSend"], {
    activeChatId,
    externalSendAckBotIds: { value: [] },
    pendingExternalSend: {
      value: {
        chatId: "chat_a",
        firstTimeBots: [{ id: "A" }],
        customAction: {
          title: "Confirm",
          summaryText: "Confirm",
          run: async () => { ranCustom = true; },
        },
      },
    },
    saveState: async () => { activeChatId.value = "chat_b"; },
    showToast: () => {},
    sendChatMessage: async () => false,
  });
  await confirmPendingExternalSend(true);
  assert.equal(ranCustom, false);

  const botPlan = { id: "oc", api: { provider: "opencode", baseUrl: "", directMode: "plan" } };
  const botBuild = { id: "oc", api: { provider: "opencode", baseUrl: "", directMode: "build" } };
  const botOtherEndpoint = { id: "oc", api: { provider: "compatible", baseUrl: "https://evil.example/v1", directMode: "plan" } };
  assert.notEqual(workspace.describeDispatchRecipient(botPlan), workspace.describeDispatchRecipient(botBuild));
  assert.notEqual(workspace.describeDispatchRecipient(botPlan), workspace.describeDispatchRecipient(botOtherEndpoint));
});

test("v1.2.4 cancelActiveExecution stops active API/CLI turns and clears queued sequential executions", async () => {
  const stoppedBots = [];
  const sequentialQueues = new Map([
    [
      "c",
      {
        cancelled: false,
        botIds: new Set(["B"]),
      },
    ],
  ]);
  const progressByKey = {
    "A:c": { chatId: "c", botId: "A", cancelPhase: "idle" },
    "B:c": { chatId: "c", botId: "B", cancelPhase: "idle" },
  };
  const cancelPhaseByChat = {};
  const f = storeActions(["cancelActiveExecution"], {
    apiPending: new Map([["A:c", "req_1"]]),
    progressByKey,
    cancelPhaseByChat,
    sequentialQueues,
    activeTarget: { value: { kind: "requirement", requirementId: "r", chatId: "c" } },
    chatBots: {
      value: [
        { id: "A", name: "ModelA", api: { provider: "deepseek", keyEnv: "", model: "deepseek-chat", handle: "a" } },
        { id: "B", name: "ModelB", api: { provider: "antigravity", keyEnv: "", model: "carbon", handle: "b" } },
      ],
    },
    stopApiTurn: (botId) => stoppedBots.push(botId),
    stopMeetingReport: () => {},
  });

  await f.cancelActiveExecution();
  assert.deepEqual(stoppedBots, ["A", "B"]);
  assert.equal(sequentialQueues.has("c"), false);
  assert.equal(progressByKey["B:c"], undefined);
  assert.equal(progressByKey["A:c"].cancelPhase, "cancelling");
  assert.equal(cancelPhaseByChat["c"], "cancelling");
});

test("BUG-25 residual: lease tokens isolate overlapping reentrant locks and forced takeovers", async () => {
  const projId = "proj_lease_test";
  const l1 = await acquireProjectWriteLock(projId, "req_a", "Topic A", false);
  const l2 = await acquireProjectWriteLock(projId, "req_a", "Topic A", false);
  assert.equal(l1.acquired, true);
  assert.equal(l2.acquired, true);
  assert.ok(l1.holder?.lease_id);
  assert.ok(l2.holder?.lease_id);
  assert.notEqual(l1.holder.lease_id, l2.holder.lease_id);

  // Releasing first lease keeps Topic A's lock alive until second lease releases
  await releaseProjectWriteLock(projId, "req_a", l1.holder.lease_id);
  const conflict = await acquireProjectWriteLock(projId, "req_b", "Topic B", false);
  assert.equal(conflict.acquired, false);

  // Forced takeover invalidates Topic A's remaining lease so stale release cannot drop Topic B's lock
  const takeover = await acquireProjectWriteLock(projId, "req_b", "Topic B", true);
  assert.equal(takeover.acquired, true);
  await releaseProjectWriteLock(projId, "req_a", l2.holder.lease_id);
  const locksAfterStale = await getProjectWriteLocks();
  assert.equal(locksAfterStale.find((item) => item.project_id === projId)?.requirement_id, "req_b");
  await releaseProjectWriteLock(projId, "req_b", takeover.holder.lease_id);
});

test("BUG-30 residual: queued prepared turn strips messages deleted or excluded after snapshot while preserving locked policy", async () => {
  let shared = false;
  const liveMessages = [
    { id: "u_secret", chatId: "c", senderType: "user", text: "SENSITIVE_EARLIER_MSG", apiRecipients: ["A", "B"] },
    { id: "u_keep", chatId: "c", senderType: "user", text: "CURRENT_QUESTION", apiRecipients: ["A", "B"] },
  ];
  const snapshot = liveMessages.map((m) => ({ ...m }));
  const { prepareApiTurn } = storeActions(["prepareApiTurn"], {
    resolveGroupIdForChat: () => null,
    chatSystemPrompts: {},
    requirements: { value: [] },
    projects: { value: [] },
    isChatProjectBackgroundEnabled: () => false,
    extensionsConfig: { value: {} },
    skills: { value: [] },
    mcpServers: { value: [] },
    isGroupContextShared: () => shared,
    getEffectivePeerReplyPolicy: () => "compact",
    contextBudgetPreset: { value: "standard" },
    resolveBotModelForChat: () => null,
    resolveBotReasoningForChat: () => ({}),
    isDirect: () => false,
    readSkillNative: async () => ({ name: "", content: "" }),
    buildSkillSystemSection: () => "",
    buildContextPlan: (history, _bot, _chat, opts) => ({ history, opts }),
  });

  const prepared = await prepareApiTurn(
    { id: "B", api: { provider: "compatible", model: "m1" } },
    "c",
    { cutoffMessageId: "u_keep" },
    snapshot,
  );
  // While Bot A is running, user flips shareGroupContext and deletes u_secret
  shared = true;
  const afterDelete = [liveMessages[1]];
  const rebuilt = prepared.rebuildPlan(afterDelete, { u_secret: "2026-12-19T04:00:00Z" });
  assert.equal(rebuilt.opts.shareGroupContext, false);
  assert.deepEqual(rebuilt.history.map((m) => m.id), ["u_keep"]);
});

test("v0.9.7 features: jump-to-next-AI button, Composer Git branch indicator, and unified Direct CLI read-only/writable guards", () => {
  const boundProject = {
    id: "p_bound",
    groupId: "g1",
    name: "Repo",
    workDir: "C:/Dev/mayflower",
    background: "",
    writeDirs: [],
    archived: false,
    createdAt: "2026-12-19T00:00:00Z",
    updatedAt: "2026-12-19T00:00:00Z",
  };
  const unboundProject = { ...boundProject, id: "p_unbound", workDir: "" };
  const reqBound = {
    id: "r_bound",
    projectId: "p_bound",
    groupId: "g1",
    title: "T1",
    status: "active",
    chatId: "grp:g1:proj:p_bound:req:r_bound",
    createdAt: "2026-12-19T00:00:00Z",
    updatedAt: "2026-12-19T00:00:00Z",
  };
  const reqUnbound = {
    ...reqBound,
    id: "r_unbound",
    projectId: "p_unbound",
    chatId: "grp:g1:proj:p_unbound:req:r_unbound",
  };

  // All 4 direct CLIs enforce bound workDir + write lock when directMode === "build", and skip lock in "plan"
  for (const provider of ["codex", "antigravity", "grok", "opencode"]) {
    const planCheck = validateOpenCodeBuildContext({
      bot: { id: `b_${provider}`, api: { provider, keyEnv: "", model: "", handle: provider, directMode: "plan" } },
      chatId: reqUnbound.chatId,
      requirements: [reqBound, reqUnbound],
      projects: [boundProject, unboundProject],
    });
    assert.equal(planCheck.ok, true);
    assert.equal(planCheck.needsLock, false);

    const buildUnbound = validateOpenCodeBuildContext({
      bot: { id: `b_${provider}`, api: { provider, keyEnv: "", model: "", handle: provider, directMode: "build" } },
      chatId: reqUnbound.chatId,
      requirements: [reqBound, reqUnbound],
      projects: [boundProject, unboundProject],
    });
    assert.equal(buildUnbound.ok, false);
    assert.equal(buildUnbound.needsLock, true);

    const buildBound = validateOpenCodeBuildContext({
      bot: { id: `b_${provider}`, api: { provider, keyEnv: "", model: "", handle: provider, directMode: "build" } },
      chatId: reqBound.chatId,
      requirements: [reqBound, reqUnbound],
      projects: [boundProject, unboundProject],
    });
    assert.equal(buildBound.ok, true);
    assert.equal(buildBound.needsLock, true);
  }

  // MessageList jump-to-next-AI button guard
  const msgListSrc = fs.readFileSync(
    path.join(__dirname, "../src/components/MessageList.vue"),
    "utf8",
  );
  assert.ok(msgListSrc.includes("canScrollNextAi"));
  assert.ok(msgListSrc.includes("scrollToNextAiStart"));
  assert.ok(msgListSrc.includes("t('msg.scrollNextAi')"));

  // Composer Git branch bar + multi-direct-CLI Plan/Build toggle guard
  const composerSrc = fs.readFileSync(
    path.join(__dirname, "../src/components/Composer.vue"),
    "utf8",
  );
  assert.ok(composerSrc.includes('v-if="activeGitBranch" class="mf-composer-git-bar"'));
  assert.ok(composerSrc.includes("getGitBranchNative("));
  assert.ok(composerSrc.includes("activeDirectCliBots"));
  assert.ok(composerSrc.includes("toggleDirectBotMode("));

  // ProjectModal no longer auto-fills writeDirsText on browseWorkDir
  const projModalSrc = fs.readFileSync(
    path.join(__dirname, "../src/components/ProjectModal.vue"),
    "utf8",
  );
  const browseWorkDirFn = projModalSrc.match(/async function browseWorkDir[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(browseWorkDirFn.length > 0);
  assert.ok(
    !browseWorkDirFn.includes("writeDirsText.value"),
    "browseWorkDir must keep new projects read-only by default instead of silently filling writeDirsText",
  );

  // Rust backend direct.rs & project_files.rs guards
  const directRust = fs.readFileSync(
    path.join(__dirname, "../src-tauri/src/direct.rs"),
    "utf8",
  );
  assert.ok(directRust.includes('"workspace-write"'));
  assert.ok(directRust.includes('"accept-edits"'));
  assert.ok(directRust.includes('"acceptEdits"'));

  const projFilesRust = fs.readFileSync(
    path.join(__dirname, "../src-tauri/src/project_files.rs"),
    "utf8",
  );
  assert.ok(projFilesRust.includes("pub fn get_git_branch("));
});

test("NAV-01 & R-06: fork origin traceability, multi-version & adoption preservation, export/import round-trip, and strict ID-based broken-link guard", () => {
  const parentReq = {
    id: "req_parent",
    projectId: "proj_1",
    groupId: "grp_1",
    title: "Architecture Design",
    icon: "💬",
    status: "active",
    chatId: "grp:grp_1:proj:proj_1:req:req_parent",
    createdAt: "2026-12-27T01:00:00Z",
    updatedAt: "2026-12-27T01:00:00Z",
  };
  const sourceMessages = [
    {
      id: "u_1",
      chatId: parentReq.chatId,
      senderType: "user",
      senderName: "User",
      text: "Design cache invalidation",
      createdAt: "2026-12-27T01:01:00Z",
    },
    {
      id: "b_1",
      chatId: parentReq.chatId,
      botId: "mdl_a",
      senderType: "bot",
      senderName: "Model A",
      text: "Version 2 adopted body",
      triggerMessageId: "u_1",
      replyTo: {
        messageId: "m_deleted_earlier",
        senderName: "User",
        excerpt: "Deleted message",
      },
      activeVersionId: "rv_2",
      replyVersions: [
        {
          versionId: "v1:b_1",
          botId: "mdl_a",
          senderName: "Model A",
          text: "Version 1 draft",
          createdAt: "2026-12-27T01:02:00Z",
        },
        {
          versionId: "rv_2",
          botId: "mdl_a",
          senderName: "Model A",
          text: "Version 2 adopted body",
          createdAt: "2026-12-27T01:03:00Z",
        },
      ],
      createdAt: "2026-12-27T01:02:00Z",
    },
    {
      id: "b_2",
      chatId: parentReq.chatId,
      botId: "mdl_b",
      senderType: "bot",
      senderName: "Model B",
      text: "Alternative plan",
      triggerMessageId: "u_1",
      excludeFromContext: true,
      createdAt: "2026-12-27T01:02:30Z",
    },
    {
      id: "u_after_fork",
      chatId: parentReq.chatId,
      senderType: "user",
      senderName: "User",
      text: "Message after fork cutoff must not be copied",
      createdAt: "2026-12-27T01:05:00Z",
    },
  ];

  let seq = 0;
  const childChatId = "grp:grp_1:proj:proj_1:req:req_child";
  const slice = buildForkedTopicSlice(
    sourceMessages,
    "b_2",
    childChatId,
    (p = "msg") => `${p}_f_${++seq}`,
  );
  assert.ok(slice);
  assert.equal(slice.messages.length, 3, "Messages after fork point must be excluded");
  const [fU1, fB1, fB2] = slice.messages;
  assert.equal(fB1.activeVersionId, "rv_2");
  assert.equal(fB1.replyVersions?.length, 2);
  assert.equal(fB1.replyVersions?.[0].versionId, `v1:${fB1.id}`);
  assert.equal(fB1.replyVersions?.[1].versionId, "rv_2");
  assert.equal(
    fB1.replyTo?.sourceDeleted,
    true,
    "R-06: missing quoted source outside slice must be flagged sourceDeleted",
  );

  // Turn adoption mapping preserves active adopted choice (R-06)
  const remappedAdoptions = remapForkedTurnAdoptions(
    {
      u_1: {
        turnKey: "u_1",
        action: "adopt",
        adoptedMessageId: "b_1",
        adoptedVersionId: "rv_2",
        autoExcludedIds: ["b_2"],
        updatedAt: "2026-12-27T01:03:10Z",
        opId: "op_adopt_1",
      },
    },
    slice.idMap,
  );
  assert.deepEqual(remappedAdoptions[fU1.id], {
    turnKey: fU1.id,
    action: "adopt",
    adoptedMessageId: fB1.id,
    adoptedVersionId: "rv_2",
    autoExcludedIds: [fB2.id],
    updatedAt: "2026-12-27T01:03:10Z",
    opId: "op_adopt_1",
  });

  const childReq = {
    id: "req_child",
    projectId: "proj_1",
    groupId: "grp_1",
    title: "Branch: Architecture Design",
    icon: "🌿",
    status: "active",
    chatId: childChatId,
    forkOrigin: sanitizeTopicForkOrigin({
      parentRequirementId: parentReq.id,
      parentChatId: parentReq.chatId,
      parentTopicTitle: parentReq.title,
      forkPointMessageId: "b_2",
      forkPointSenderName: "Model B",
      forkPointExcerpt: "Alternative plan",
      forkedMessageCount: 3,
      forkedAt: "2026-12-27T01:04:00Z",
    }),
    createdAt: "2026-12-27T01:04:00Z",
    updatedAt: "2026-12-27T01:04:00Z",
  };

  // 1. Live parent topic & fork message intact -> ok
  const okLink = resolveTopicForkOriginLink({
    topic: childReq,
    requirements: [parentReq, childReq],
    knownParentMessages: sourceMessages,
  });
  assert.equal(okLink?.status, "ok");
  assert.equal(okLink?.canJumpToForkMessage, true);

  // 2. Original fork message deleted -> fork_message_deleted
  const msgDelLink = resolveTopicForkOriginLink({
    topic: childReq,
    requirements: [parentReq, childReq],
    deletedMessageTombstones: { b_2: "2026-12-27T02:00:00Z" },
  });
  assert.equal(msgDelLink?.status, "fork_message_deleted");
  assert.equal(msgDelLink?.canJumpToParentTopic, true);
  assert.equal(msgDelLink?.canJumpToForkMessage, false);

  // 3. Parent topic deleted while a decoy topic with the EXACT SAME TITLE exists -> parent_topic_missing (R-06!)
  const sameTitleDecoy = {
    ...parentReq,
    id: "req_decoy_same_name",
    chatId: "grp:grp_1:proj:proj_1:req:req_decoy_same_name",
  };
  const missingParentLink = resolveTopicForkOriginLink({
    topic: childReq,
    requirements: [sameTitleDecoy, childReq],
  });
  assert.equal(
    missingParentLink?.status,
    "parent_topic_missing",
    "R-06: must never link to a same-named decoy topic when the true parent ID is missing",
  );

  // 4. Topic & Project JSON export/import round-trip preserves forkOrigin and multi-version chains
  const topicBundle = buildTopicExportV1({
    topic: childReq,
    messages: slice.messages,
    handleByBotId: {},
  });
  const parsedTopic = parseTransferBundle(serializeTransferBundle(topicBundle));
  assert.equal(parsedTopic.kind, "topic");
  assert.equal(parsedTopic.topic.forkOrigin?.parentRequirementId, "req_parent");
  assert.equal(parsedTopic.topic.forkOrigin?.forkPointMessageId, "b_2");

  let impSeq = 0;
  const mat = materializeImportedMessages({
    messages: parsedTopic.messages,
    newChatId: "grp:grp_2:proj:proj_2:req:req_imp",
    makeId: (p) => `${p}_imp_${++impSeq}`,
    bots: [],
  });
  assert.equal(mat.messages[1].replyVersions?.length, 2);
  assert.equal(mat.messages[1].activeVersionId, "rv_2");
  assert.equal(mat.messages[1].replyTo?.sourceDeleted, true);

  const projBundle = buildProjectExportV2({
    project: {
      id: "proj_1",
      groupId: "grp_1",
      name: "Demo",
      workDir: "",
      background: "",
      writeDirs: [],
      archived: false,
      createdAt: "2026-12-27T01:00:00Z",
      updatedAt: "2026-12-27T01:00:00Z",
    },
    topics: [parentReq, childReq],
    messagesByChat: {
      [parentReq.chatId]: sourceMessages,
      [childReq.chatId]: slice.messages,
    },
    handleByBotId: {},
  });
  const parsedProj = parseTransferBundle(serializeTransferBundle(projBundle));
  assert.equal(parsedProj.kind, "project");
  assert.equal(parsedProj.topics[1].topic.forkOrigin?.parentRequirementId, "req_parent");
});
