import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import { createPinia, setActivePinia } from "pinia";
import {
  appendReplyVersion,
  collectAutoExcludedPeerIdsForAdoption,
  computeUndoAdoptionPreview,
  isPeerReviewCardMessage,
  legacyVersionIdForMessage,
  reconcileMessagesWithTurnAdoptions,
} from "../src/services/replyVersions.ts";
import { groupMessagesForDisplay } from "../src/services/compare.ts";
import { resolveSameTurnPeerReplyIds } from "../src/services/messageHistory.ts";
import { mergePeerReviewsForSync } from "../src/services/peerReview.ts";
import { materializeImportedMessages } from "../src/services/transfer.ts";
import { isChatTargetStillAlive } from "../src/services/workspace.ts";
import {
  applySyncPatch,
  buildSyncStateSnapshot,
  classifySyncOpCompatibility,
  isSuppressedByDeletionTombstone,
  mergeSyncMessages,
  mergeSyncStates,
  prepareSyncOutboxBatch,
  sanitizeMessageForSync,
} from "../src/services/syncEngine.ts";
import { buildSyntheticTopicHistory } from "./helpers/historyFixtures.mjs";

test("BUG-01 & BUG-02 (pure domain): manualExcludeFromContext & replyVersions pass v1 compatibility, sync via patch/upsert, and head-of-line local-only ops never starve or loop outbox", async () => {
  // 1. Multi-version reply + manualExcludeFromContext pass classifySyncOpCompatibility
  const baseBotMsg = {
    id: "m_bot_v",
    chatId: "grp:default:proj:p1:req:r1",
    botId: "b_local",
    botHandle: "claude",
    senderType: "bot",
    senderName: "Claude",
    text: "v1 answer",
    triggerMessageId: "u_1",
    regenerateRecipientId: "b_local",
    manualExcludeFromContext: false,
    createdAt: "2027-01-01T01:00:00.000Z",
  };
  const { updated: multiVerMsg } = appendReplyVersion(baseBotMsg, {
    versionId: "ver_2",
    botId: "b_local",
    botHandle: "claude",
    senderName: "Claude",
    text: "v2 regenerated answer",
    createdAt: "2027-01-01T01:02:00.000Z",
  });
  const sanitized = sanitizeMessageForSync(multiVerMsg, { b_local: "claude" });
  assert.equal(sanitized.regenerateRecipientId, undefined);

  const upsertOp = {
    schema: "moonstone.sync_op.v1",
    opId: "op_ups_multiver",
    deviceId: "win-a",
    createdAt: "2027-01-01T01:02:00.000Z",
    op: "upsert_message",
    targetId: sanitized.id,
    chatId: sanitized.chatId,
    message: sanitized,
  };
  const patchOp = {
    schema: "moonstone.sync_op.v1",
    opId: "op_patch_manual_excl",
    deviceId: "win-a",
    createdAt: "2027-01-01T01:03:00.000Z",
    op: "patch_message",
    targetId: sanitized.id,
    chatId: sanitized.chatId,
    patch: {
      excludeFromContext: true,
      manualExcludeFromContext: true,
      updatedAt: "2027-01-01T01:03:00.000Z",
    },
  };

  assert.equal(classifySyncOpCompatibility(upsertOp).compatible, true);
  assert.equal(classifySyncOpCompatibility(patchOp).compatible, true);

  // Applying sync patch preserves manualExcludeFromContext across devices
  const merged = mergeSyncMessages({
    messagesByChat: {},
    remoteOps: [upsertOp, patchOp],
    deletedMessageTombstones: {},
    bots: [],
  });
  const syncedMsg = merged.messagesByChat[sanitized.chatId][0];
  assert.equal(syncedMsg.excludeFromContext, true);
  assert.equal(syncedMsg.manualExcludeFromContext, true);
  assert.equal(syncedMsg.replyVersions?.length, 2);
  assert.equal(syncedMsg.activeVersionId, "ver_2");

  // 2. BUG-02: >500 incompatible head-of-line ops must NOT starve subsequent valid ops,
  //    and hasMoreSendable accurately distinguishes remaining sendable ops from local-only held ops
  const incompatibleHead = Array.from({ length: 505 }, (_, i) => ({
    schema: "moonstone.sync_op.v1",
    opId: `op_incompat_${i}`,
    deviceId: "win-a",
    createdAt: "2027-01-01T01:00:00.000Z",
    op: "future_unknown_op_v9",
    targetId: `m_${i}`,
  }));
  const batch1 = await prepareSyncOutboxBatch([...incompatibleHead, upsertOp, patchOp], {
    deviceId: "win-a",
    snapshotE2ee: false,
    isStillValid: () => true,
    passphrase: "",
    maxBatchSize: 500,
  });
  assert.equal(batch1.heldLocalOnlyOpIds.length, 505);
  assert.deepEqual(batch1.sentOpIds, ["op_ups_multiver", "op_patch_manual_excl"]);
  assert.equal(batch1.outLines.length, 2);
  assert.equal(batch1.hasMoreSendable, false);

  // When only incompatible items remain, hasMoreSendable is false (no infinite 3s retry loop)
  const batchHeldOnly = await prepareSyncOutboxBatch(incompatibleHead, {
    deviceId: "win-a",
    snapshotE2ee: false,
    isStillValid: () => true,
    passphrase: "",
    maxBatchSize: 500,
  });
  assert.equal(batchHeldOnly.sentOpIds.length, 0);
  assert.equal(batchHeldOnly.heldLocalOnlyOpIds.length, 505);
  assert.equal(batchHeldOnly.hasMoreSendable, false);
});

test("BUG-03, BUG-06, BUG-07 & BUG-08 (pure domain): mergeSyncStates prunes deleted topics/projects from peerReviews & turnAdoptions, merges turnAdoptions & model overrides via botHandle, and marks matchedRepos binding as changed", () => {
  const projAlive = {
    id: "proj_alive",
    groupId: "default",
    name: "Moonstone",
    workDir: "",
    repoHint: "moonstone",
    background: "",
    writeDirs: [],
    archived: false,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T01:00:00.000Z",
  };
  const chatAlive = "grp:default:proj:proj_alive:req:req_alive";
  const chatDeletedReq = "grp:default:proj:proj_alive:req:req_del";
  const chatDeletedProj = "grp:default:proj:proj_del:req:req_orphan";

  const reqAlive = {
    id: "req_alive",
    projectId: "proj_alive",
    groupId: "default",
    title: "Alive Topic",
    status: "active",
    chatId: chatAlive,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T01:00:00.000Z",
  };

  const deviceABots = [
    {
      id: "bot_devA_claude",
      name: "Claude",
      avatar: "🧠",
      color: "#d97706",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: {
        provider: "anthropic",
        keyEnv: "",
        model: "claude-sonnet-4-5",
        handle: "claude",
      },
    },
    {
      id: "bot_devA_codex",
      name: "Codex",
      avatar: "⚡",
      color: "#10a37f",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: {
        provider: "codex",
        keyEnv: "",
        model: "gpt-5.4",
        handle: "codex-cli",
      },
    },
  ];

  const deviceBBots = [
    {
      id: "bot_devB_claude_999",
      name: "Claude B",
      avatar: "🧠",
      color: "#d97706",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: {
        provider: "anthropic",
        keyEnv: "",
        model: "claude-sonnet-4-5",
        handle: "claude",
        cachedModels: ["claude-sonnet-4-5", "claude-opus-4-5"],
      },
    },
    {
      id: "bot_devB_codex_888",
      name: "Codex B",
      avatar: "⚡",
      color: "#10a37f",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: {
        provider: "codex",
        keyEnv: "",
        model: "gpt-5.4",
        handle: "codex-cli",
      },
    },
  ];

  const remoteSnap = buildSyncStateSnapshot({
    deviceId: "win-a",
    updatedAt: "2027-01-01T01:00:00.000Z",
    projects: [projAlive],
    requirements: [reqAlive],
    deletedProjects: { proj_del: "2027-01-01T02:00:00.000Z" },
    deletedRequirements: { req_del: "2027-01-01T02:00:00.000Z" },
    projectModelOverrides: {
      proj_alive: {
        bot_devA_claude: "claude-opus-4-5",
        bot_devA_codex: "", // CLI default model override
      },
      proj_del: {
        bot_devA_claude: "claude-opus-4-5",
      },
    },
    topicModelOverrides: {
      [chatAlive]: {
        bot_devA_claude: "nonexistent-model-not-in-cache",
        bot_devA_codex: "--injected-cli-flag",
      },
      [chatDeletedReq]: {
        bot_devA_claude: "claude-opus-4-5",
      },
    },
    turnAdoptionsByChat: {
      [chatAlive]: {
        u1: {
          turnKey: "u1",
          action: "adopt",
          adoptedMessageId: "m1",
          adoptedVersionId: legacyVersionIdForMessage("m1"),
          autoExcludedIds: ["m2"],
          updatedAt: "2027-01-01T01:30:00.000Z",
          opId: "adopt_remote_1",
        },
      },
      [chatDeletedReq]: {
        u_dead: {
          turnKey: "u_dead",
          action: "adopt",
          adoptedMessageId: "m_dead",
          adoptedVersionId: "v1:m_dead",
          autoExcludedIds: [],
          updatedAt: "2027-01-01T01:30:00.000Z",
          opId: "adopt_dead",
        },
      },
    },
    peerReviewsByMessageId: {
      rev_alive: {
        reviewId: "r_alive",
        reviewMessageId: "rev_alive",
        chatId: chatAlive,
        criteria: "correctness",
        shuffled: false,
        shareGroupContextWasOff: false,
        hadScopedExcludedInput: false,
        solutions: [],
        critiques: [],
        verdict: null,
        createdAt: "2027-01-01T01:10:00.000Z",
        updatedAt: "2027-01-01T01:10:00.000Z",
      },
      rev_deleted_req: {
        reviewId: "r_del_req",
        reviewMessageId: "rev_deleted_req",
        chatId: chatDeletedReq,
        criteria: "correctness",
        shuffled: false,
        shareGroupContextWasOff: false,
        hadScopedExcludedInput: false,
        solutions: [],
        critiques: [],
        verdict: null,
        createdAt: "2027-01-01T01:10:00.000Z",
        updatedAt: "2027-01-01T01:10:00.000Z",
      },
      rev_deleted_proj: {
        reviewId: "r_del_proj",
        reviewMessageId: "rev_deleted_proj",
        chatId: chatDeletedProj,
        criteria: "correctness",
        shuffled: false,
        shareGroupContextWasOff: false,
        hadScopedExcludedInput: false,
        solutions: [],
        critiques: [],
        verdict: null,
        createdAt: "2027-01-01T01:10:00.000Z",
        updatedAt: "2027-01-01T01:10:00.000Z",
      },
    },
    bots: deviceABots,
  });

  // Snapshot remapped local botIds to portable botHandles and independently filtered deleted-topic peer reviews (BUG-03)
  assert.equal(remoteSnap.projectModelOverrides?.proj_alive?.claude, "claude-opus-4-5");
  assert.equal(remoteSnap.projectModelOverrides?.proj_alive?.["codex-cli"], "");
  assert.deepEqual(Object.keys(remoteSnap.peerReviewsByMessageId || {}), ["rev_alive"]);

  // First verify BUG-08 in pure isolation: local already has identical project & requirement with workDir: "",
  // remote metadata is completely identical, only matchedRepos binds workDir -> changed MUST be true!
  const repoOnlyMerge = mergeSyncStates({
    localProjects: [projAlive],
    localRequirements: [reqAlive],
    localProjectPaths: {},
    deletedProjects: {},
    deletedRequirements: {},
    chatSystemPrompts: {},
    includeProjectBgByChat: {},
    shareGroupContextByChat: {},
    peerReplyPolicyByChat: {},
    matchedRepos: { moonstone: "/Users/bob/dev/moonstone" },
    remoteStates: [
      {
        schema: "moonstone.sync_state.v1",
        deviceId: "win-a",
        updatedAt: "2027-01-01T01:00:00.000Z",
        projects: [projAlive],
        requirements: [reqAlive],
      },
    ],
  });
  assert.equal(repoOnlyMerge.changed, true, "BUG-08: auto-binding workDir via matchedRepos must set changed=true");
  assert.equal(repoOnlyMerge.projects[0].workDir, "/Users/bob/dev/moonstone");
  assert.equal(repoOnlyMerge.localProjectPaths.proj_alive?.workDir, "/Users/bob/dev/moonstone");

  // Full merge verifying BUG-03 + BUG-06 + BUG-07
  const merged = mergeSyncStates({
    localProjects: [projAlive],
    localRequirements: [reqAlive],
    localPeerReviewsByMessageId: {
      rev_local_deleted_proj: {
        reviewId: "r_loc_del",
        reviewMessageId: "rev_local_deleted_proj",
        chatId: chatDeletedProj,
        criteria: "security",
        shuffled: false,
        shareGroupContextWasOff: false,
        hadScopedExcludedInput: false,
        solutions: [],
        critiques: [],
        verdict: null,
        createdAt: "2027-01-01T01:00:00.000Z",
        updatedAt: "2027-01-01T01:00:00.000Z",
      },
    },
    localTurnAdoptionsByChat: {},
    localProjectModelOverrides: {},
    localTopicModelOverrides: {},
    bots: deviceBBots,
    localProjectPaths: {},
    deletedProjects: {},
    deletedRequirements: {},
    chatSystemPrompts: {},
    includeProjectBgByChat: {},
    shareGroupContextByChat: {},
    peerReplyPolicyByChat: {},
    remoteStates: [remoteSnap],
  });

  assert.equal(merged.changed, true);
  // BUG-03: Deleted topic and deleted project peer reviews are pruned from both local & remote
  assert.deepEqual(Object.keys(merged.peerReviewsByMessageId), ["rev_alive"]);
  assert.equal(
    Object.keys(
      mergePeerReviewsForSync({
        localReviews: { dead: { reviewMessageId: "dead", chatId: chatDeletedReq, updatedAt: "2027-01-01T01:00:00Z" } },
        deletedChatIds: new Set([chatDeletedReq]),
      }),
    ).length,
    0,
  );
  // BUG-06: Surviving chat turn adoption is merged; deleted topic adoption is pruned
  assert.equal(merged.turnAdoptionsByChat[chatAlive]?.u1?.adoptedMessageId, "m1");
  assert.equal(merged.turnAdoptionsByChat[chatDeletedReq], undefined);
  // BUG-07: Valid overrides are mapped to Device B's local bot IDs; invalid models, CLI flags & deleted scopes are rejected
  assert.deepEqual(merged.projectModelOverrides, {
    proj_alive: {
      bot_devB_claude_999: "claude-opus-4-5",
      bot_devB_codex_888: "",
    },
  });
  assert.deepEqual(merged.topicModelOverrides, {});
});

test("BUG-04 & BUG-10 (pure domain): Delete-Wins converges identically across orderings and never retains deferred patches for deleted messages", () => {
  const userMsgT0 = {
    id: "m_user_1",
    chatId: "c1",
    senderType: "user",
    senderName: "You",
    text: "Original prompt",
    createdAt: "2027-01-01T10:00:00.000Z",
    updatedAt: "2027-01-01T10:00:00.000Z",
  };
  const userMsgOfflineEditedT2 = applySyncPatch(
    userMsgT0,
    { pinned: true, updatedAt: "2027-01-01T10:05:00.000Z" },
    "op_pin_t2",
  );
  const delOpT1 = {
    schema: "moonstone.sync_op.v1",
    opId: "op_del_t1",
    deviceId: "dev-a",
    createdAt: "2027-01-01T10:02:00.000Z",
    op: "delete_message",
    targetId: "m_user_1",
    chatId: "c1",
    deletedAt: "2027-01-01T10:02:00.000Z",
  };
  const upsertOpT2 = {
    schema: "moonstone.sync_op.v1",
    opId: "op_ups_t2",
    deviceId: "dev-b",
    createdAt: "2027-01-01T10:05:00.000Z",
    op: "upsert_message",
    targetId: "m_user_1",
    chatId: "c1",
    message: userMsgOfflineEditedT2,
  };
  const latePatchOpT3 = {
    schema: "moonstone.sync_op.v1",
    opId: "op_patch_t3",
    deviceId: "dev-b",
    createdAt: "2027-01-01T10:08:00.000Z",
    op: "patch_message",
    targetId: "m_user_1",
    chatId: "c1",
    patch: {
      excludeFromContext: true,
      manualExcludeFromContext: true,
      updatedAt: "2027-01-01T10:08:00.000Z",
    },
  };

  // Device A: already deleted at T1, receives offline upsert T2 + late patch T3
  const devA = mergeSyncMessages({
    messagesByChat: { c1: [] },
    deletedMessageTombstones: { m_user_1: "2027-01-01T10:02:00.000Z" },
    remoteOps: [upsertOpT2, latePatchOpT3],
    bots: [],
  });
  assert.equal(devA.messagesByChat.c1.length, 0);
  assert.equal(devA.deferredPatches.length, 0, "BUG-10: patch newer than tombstone must NOT stay deferred");

  // Device B: locally holds offline-edited message at T2, then receives delete op from T1 + late patch T3
  const devB = mergeSyncMessages({
    messagesByChat: { c1: [userMsgOfflineEditedT2] },
    deletedMessageTombstones: {},
    remoteOps: [delOpT1, latePatchOpT3],
    bots: [],
  });
  assert.equal(devB.messagesByChat.c1.length, 0, "BUG-04: Device B must converge to deleted state");
  assert.deepEqual(devB.deletedIdsByChat, { c1: ["m_user_1"] });
  assert.equal(devB.deferredPatches.length, 0);
  assert.equal(isSuppressedByDeletionTombstone(userMsgOfflineEditedT2, devB.deletedMessageTombstones), true);
});

test("BUG-05 (pure domain): switching adoption A -> B preserves auto-excluded C while keeping manually-excluded D untouched", () => {
  const mA = {
    id: "mA",
    chatId: "c1",
    senderType: "bot",
    senderName: "Bot A",
    text: "Plan A",
    excludeFromContext: false,
    createdAt: "2027-01-01T10:00:00.000Z",
  };
  const mB = {
    id: "mB",
    chatId: "c1",
    senderType: "bot",
    senderName: "Bot B",
    text: "Plan B",
    excludeFromContext: false,
    createdAt: "2027-01-01T10:00:01.000Z",
  };
  const mC = {
    id: "mC",
    chatId: "c1",
    senderType: "bot",
    senderName: "Bot C",
    text: "Plan C",
    excludeFromContext: false,
    createdAt: "2027-01-01T10:00:02.000Z",
  };
  const mDManual = {
    id: "mD",
    chatId: "c1",
    senderType: "bot",
    senderName: "Bot D",
    text: "Plan D (manually excluded before adoption)",
    excludeFromContext: true,
    manualExcludeFromContext: true,
    createdAt: "2027-01-01T10:00:03.000Z",
  };

  // Step 1: Adopt A
  const step1 = collectAutoExcludedPeerIdsForAdoption({
    chosenMsgId: "mA",
    peerMessages: [mB, mC, mDManual],
    priorAdoption: null,
  });
  assert.deepEqual(step1.autoExcludedIds, ["mB", "mC"]);
  mB.excludeFromContext = true;
  mB.manualExcludeFromContext = false;
  mC.excludeFromContext = true;
  mC.manualExcludeFromContext = false;
  const adoptARec = {
    turnKey: "u1",
    action: "adopt",
    adoptedMessageId: "mA",
    adoptedVersionId: legacyVersionIdForMessage("mA"),
    autoExcludedIds: step1.autoExcludedIds,
    updatedAt: "2027-01-01T10:01:00.000Z",
    opId: "adopt_A",
  };

  // Step 2: Switch directly to Adopt B (without undoing A first)
  mB.excludeFromContext = false;
  mB.manualExcludeFromContext = false;
  const step2 = collectAutoExcludedPeerIdsForAdoption({
    chosenMsgId: "mB",
    peerMessages: [mA, mC, mDManual],
    priorAdoption: adoptARec,
  });
  assert.deepEqual(step2.autoExcludedIds, ["mA", "mC"]);
  assert.deepEqual(
    step2.newlyExcludedMessages.map((m) => m.id),
    ["mA"],
  );
  mA.excludeFromContext = true;
  mA.manualExcludeFromContext = false;

  // Step 3: Undo B -> both mA and mC restore, while mDManual remains excluded!
  const undoBRec = {
    turnKey: "u1",
    action: "undo",
    adoptedMessageId: "mB",
    adoptedVersionId: legacyVersionIdForMessage("mB"),
    autoExcludedIds: step2.autoExcludedIds,
    updatedAt: "2027-01-01T10:02:00.000Z",
    opId: "undo_B",
  };
  const reconciled = reconcileMessagesWithTurnAdoptions([mA, mB, mC, mDManual], { u1: undoBRec });
  assert.equal(reconciled.messages.find((m) => m.id === "mA")?.excludeFromContext, false);
  assert.equal(reconciled.messages.find((m) => m.id === "mB")?.excludeFromContext, false);
  assert.equal(reconciled.messages.find((m) => m.id === "mC")?.excludeFromContext, false);
  assert.equal(reconciled.messages.find((m) => m.id === "mD")?.excludeFromContext, true);
});

test("Store & UI end-to-end: BUG-01 manual exclude not misidentified as adopted, BUG-05 sequential adopt/undo, BUG-03 topic/project delete cleanup, and BUG-09 pagination vs clear/delete race", async () => {
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const bridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { createSSRApp } = await import("vue");
    const { renderToString } = await import("vue/server-renderer");
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { default: MessageList } = await vite.ssrLoadModule("/src/components/MessageList.vue");

    bridge.resetFallbackMessageStoreForTests();
    setLocale("en");

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    await store.bootstrap();

    store.bots = [
      {
        id: "bot_1",
        name: "Alpha",
        avatar: "🅰️",
        color: "#3b82f6",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "alpha" },
      },
      {
        id: "bot_2",
        name: "Beta",
        avatar: "🅱️",
        color: "#10b981",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "beta" },
      },
      {
        id: "bot_3",
        name: "Gamma",
        avatar: "🌀",
        color: "#8b5cf6",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "gamma" },
      },
    ];
    const groupId = store.groups[0].id;
    store.groups[0].botIds = ["bot_1", "bot_2", "bot_3"];
    const chatId1 = `grp:${groupId}:proj:proj_b:req:req_b1`;
    const chatId2 = `grp:${groupId}:proj:proj_b:req:req_b2`;
    store.projects = [
      {
        id: "proj_b",
        groupId,
        name: "BugVerifyProj",
        icon: "📁",
        workDir: "",
        background: "",
        writeDirs: [],
        archived: false,
        createdAt: "2027-01-01T00:00:00.000Z",
        updatedAt: "2027-01-01T00:00:00.000Z",
      },
    ];
    store.requirements = [
      {
        id: "req_b1",
        projectId: "proj_b",
        groupId,
        title: "Topic One",
        status: "active",
        chatId: chatId1,
        createdAt: "2027-01-01T00:00:00.000Z",
        updatedAt: "2027-01-01T00:00:00.000Z",
      },
      {
        id: "req_b2",
        projectId: "proj_b",
        groupId,
        title: "Topic Two",
        status: "active",
        chatId: chatId2,
        createdAt: "2027-01-01T00:00:00.000Z",
        updatedAt: "2027-01-01T00:00:00.000Z",
      },
    ];

    // Seed 3-reply compare turn in chatId1
    const turnMsgs = [
      {
        id: "u_turn",
        chatId: chatId1,
        senderType: "user",
        senderName: "You",
        text: "Compare three designs",
        createdAt: "2027-01-01T01:00:00.000Z",
      },
      {
        id: "r_1",
        chatId: chatId1,
        botId: "bot_1",
        senderType: "bot",
        senderName: "Alpha",
        text: "Design 1",
        triggerMessageId: "u_turn",
        createdAt: "2027-01-01T01:00:01.000Z",
      },
      {
        id: "r_2",
        chatId: chatId1,
        botId: "bot_2",
        senderType: "bot",
        senderName: "Beta",
        text: "Design 2",
        triggerMessageId: "u_turn",
        createdAt: "2027-01-01T01:00:02.000Z",
      },
      {
        id: "r_3",
        chatId: chatId1,
        botId: "bot_3",
        senderType: "bot",
        senderName: "Gamma",
        text: "Design 3",
        triggerMessageId: "u_turn",
        createdAt: "2027-01-01T01:00:03.000Z",
      },
    ];
    for (const m of turnMsgs) {
      await bridge.persistMessage(m);
    }
    await store.selectRequirement("req_b1");
    store.compareViewByChat[chatId1] = true;

    // 1. BUG-01 & TEST-02: Manually exclude r_2 and r_3 -> r_1 MUST NOT be rendered as "Adopted"!
    await store.toggleMessageExcludeFromContext(chatId1, "r_2");
    await store.toggleMessageExcludeFromContext(chatId1, "r_3");
    const htmlManualExcl = await renderToString(createSSRApp(MessageList).use(pinia));
    assert.equal(
      htmlManualExcl.includes("is-adopted"),
      false,
      "BUG-01: Manually excluding peer replies must NOT falsely mark remaining reply as Adopted",
    );
    // Legacy sync data without manualExcludeFromContext & without turnAdoption record must ALSO not
    // infer Adopted or restore peers via undoAdoptCompareReply.
    for (const pid of ["r_2", "r_3"]) {
      const msg = store.messagesByChat[chatId1].find((m) => m.id === pid);
      if (msg) msg.manualExcludeFromContext = undefined;
    }
    const htmlLegacyExcl = await renderToString(createSSRApp(MessageList).use(pinia));
    assert.equal(
      htmlLegacyExcl.includes("is-adopted"),
      false,
      "BUG-01: Legacy excluded peers without adoption record must NOT infer Adopted",
    );
    const legacyUndo = await store.undoAdoptCompareReply(chatId1, "r_1");
    assert.equal(legacyUndo.restoredCount, 0, "BUG-01: undo without explicit adoption record must be a no-op");
    assert.equal(store.messagesByChat[chatId1].find((m) => m.id === "r_2")?.excludeFromContext, true);
    assert.equal(store.messagesByChat[chatId1].find((m) => m.id === "r_3")?.excludeFromContext, true);

    // Restore r_2 and r_3 back into context
    await store.toggleMessageExcludeFromContext(chatId1, "r_2");
    await store.toggleMessageExcludeFromContext(chatId1, "r_3");

    // 2. BUG-05: Adopt r_1 -> switch directly to Adopt r_2 -> Undo Adopt r_2 -> ALL THREE (r_1, r_2, r_3) restored!
    await store.adoptCompareReply(chatId1, "r_1", ["r_2", "r_3"]);
    const htmlAdopted = await renderToString(createSSRApp(MessageList).use(pinia));
    assert.equal(
      htmlAdopted.includes("is-adopted"),
      true,
      "TEST-02: Adopted reply must render with is-adopted class",
    );
    assert.equal(store.messagesByChat[chatId1].find((m) => m.id === "r_2")?.excludeFromContext, true);
    assert.equal(store.messagesByChat[chatId1].find((m) => m.id === "r_3")?.excludeFromContext, true);

    await store.adoptCompareReply(chatId1, "r_2", ["r_1", "r_3"]);
    assert.equal(store.messagesByChat[chatId1].find((m) => m.id === "r_1")?.excludeFromContext, true);
    assert.equal(store.messagesByChat[chatId1].find((m) => m.id === "r_2")?.excludeFromContext, false);
    assert.equal(store.messagesByChat[chatId1].find((m) => m.id === "r_3")?.excludeFromContext, true);

    const undoRes = await store.undoAdoptCompareReply(chatId1, "r_2");
    assert.equal(undoRes.restoredCount, 2);
    assert.equal(store.messagesByChat[chatId1].find((m) => m.id === "r_1")?.excludeFromContext, false);
    assert.equal(store.messagesByChat[chatId1].find((m) => m.id === "r_2")?.excludeFromContext, false);
    assert.equal(store.messagesByChat[chatId1].find((m) => m.id === "r_3")?.excludeFromContext, false);

    // 3. BUG-09 & TEST-01: Pagination & locate in-flight races against clearActiveChatMessages()
    const history501 = buildSyntheticTopicHistory({ chatId: chatId2, totalCount: 501 });
    for (const m of history501) {
      await bridge.persistMessage(m);
    }
    await store.selectRequirement("req_b2");
    assert.equal(store.activeMessages.length, 500);
    assert.equal(store.activeChatWindowState?.hasMoreBefore, true);

    // Fire loadOlderChatMessages WITHOUT awaiting yet, then immediately clearActiveChatMessages!
    const pendingOlder = store.loadOlderChatMessages(chatId2);
    const clearDone = store.clearActiveChatMessages();
    const [addedAfterClear] = await Promise.all([pendingOlder, clearDone]);
    assert.equal(addedAfterClear, 0, "BUG-09: stale pagination resolved after clear must be discarded");
    assert.equal(store.messagesByChat[chatId2].length, 0, "BUG-09: cleared chat must remain empty");

    // Re-seed chatId2 and verify locateMessageInChat + pendingLocateViewSwitch.onConfirm after clear
    for (const m of history501) {
      await bridge.persistMessage(m);
    }
    await store.selectRequirement("req_b2");
    store.compareViewByChat[chatId2] = true;
    const locatePromptStatus = await store.locateMessageInChat(chatId2, "msg_00001");
    assert.equal(locatePromptStatus, "prompt_view_switch");
    await store.clearActiveChatMessages();
    assert.equal(store.messagesByChat[chatId2].length, 0);
    await store.confirmPendingLocateViewSwitch();
    assert.equal(
      store.messagesByChat[chatId2].length,
      0,
      "BUG-09: stale pendingLocateViewSwitch.onConfirm after clear must not restore cleared messages",
    );

    // 4. BUG-03: deleteRequirement & deleteProject clean up peerReviewsByMessageId & turnAdoptionsByChat
    store.peerReviewsByMessageId["rev_in_b1"] = {
      reviewId: "pr_1",
      reviewMessageId: "rev_in_b1",
      chatId: chatId1,
      criteria: "comprehensive",
      shuffled: false,
      shareGroupContextWasOff: false,
      hadScopedExcludedInput: false,
      solutions: [],
      critiques: [],
      verdict: null,
      createdAt: "2027-01-01T02:00:00.000Z",
      updatedAt: "2027-01-01T02:00:00.000Z",
    };
    store.peerReviewsByMessageId["rev_in_b2"] = {
      reviewId: "pr_2",
      reviewMessageId: "rev_in_b2",
      chatId: chatId2,
      criteria: "security",
      shuffled: false,
      shareGroupContextWasOff: false,
      hadScopedExcludedInput: false,
      solutions: [],
      critiques: [],
      verdict: null,
      createdAt: "2027-01-01T02:00:00.000Z",
      updatedAt: "2027-01-01T02:00:00.000Z",
    };
    store.turnAdoptionsByChat[chatId2] = {
      u_b2: {
        turnKey: "u_b2",
        action: "adopt",
        adoptedMessageId: "m_x",
        adoptedVersionId: "v1:m_x",
        autoExcludedIds: [],
        updatedAt: "2027-01-01T02:00:00.000Z",
        opId: "op_b2",
      },
    };

    await store.deleteRequirement("req_b1");
    assert.equal(store.peerReviewsByMessageId["rev_in_b1"], undefined);
    assert.equal(store.turnAdoptionsByChat[chatId1], undefined);
    assert.ok(store.peerReviewsByMessageId["rev_in_b2"], "other topic review remains intact");

    await store.deleteProject("proj_b");
    assert.equal(store.peerReviewsByMessageId["rev_in_b2"], undefined);
    assert.equal(store.turnAdoptionsByChat[chatId2], undefined);
  } finally {
    await vite.close();
  }
});

test("BUG-11, BUG-12, BUG-13 & BUG-07 (LWW updates/clears): adoption reconciliation protects peer review cards, req: chatId stays alive, and model override edits/clears sync via LWW tombstones", () => {
  // 1. BUG-11 & BUG-13: reconcileMessagesWithTurnAdoptions must NOT un-exclude protected peer review cards
  const reviewCard = {
    id: "rev_card_1",
    chatId: "grp:default:proj:p1:req:r1",
    senderType: "bot",
    senderName: "Peer Review",
    text: "Confidential peer review",
    excludeFromContext: true,
    manualExcludeFromContext: false,
    createdAt: "2027-01-01T01:05:00.000Z",
  };
  const replyA = {
    id: "m_a",
    chatId: "grp:default:proj:p1:req:r1",
    senderType: "bot",
    senderName: "Alpha",
    text: "Plan A",
    excludeFromContext: false,
    manualExcludeFromContext: false,
    createdAt: "2027-01-01T01:00:01.000Z",
  };
  const replyB = {
    id: "m_b",
    chatId: "grp:default:proj:p1:req:r1",
    senderType: "bot",
    senderName: "Beta",
    text: "Plan B",
    excludeFromContext: false,
    manualExcludeFromContext: false,
    createdAt: "2027-01-01T01:00:02.000Z",
  };
  const { messages: reconciled } = reconcileMessagesWithTurnAdoptions(
    [replyA, replyB, reviewCard],
    {
      u1: {
        turnKey: "u1",
        action: "adopt",
        adoptedMessageId: "m_a",
        adoptedVersionId: legacyVersionIdForMessage("m_a"),
        autoExcludedIds: ["m_b"],
        updatedAt: "2027-01-01T01:06:00.000Z",
        opId: "adopt_1",
      },
    },
  );
  assert.equal(reconciled.find((m) => m.id === "m_b")?.excludeFromContext, true);
  assert.equal(
    reconciled.find((m) => m.id === "rev_card_1")?.excludeFromContext,
    true,
    "BUG-11/13: Protected peer review card must stay excluded during adoption reconciliation",
  );
  assert.equal(
    reconciled.find((m) => m.id === "rev_card_1"),
    reviewCard,
    "BUG-11/13: Unrelated messages must keep original reference untouched",
  );

  // 2. BUG-12: isChatTargetStillAlive accepts req: format when present in requirements
  assert.equal(
    isChatTargetStillAlive({
      chatId: "req:grp_default:proj_demo:req_m1",
      requirements: [{ chatId: "req:grp_default:proj_demo:req_m1" }],
      bots: [],
    }),
    true,
  );
  assert.equal(
    isChatTargetStillAlive({
      chatId: "req:grp_default:proj_demo:req_deleted",
      requirements: [{ chatId: "req:grp_default:proj_demo:req_m1" }],
      bots: [],
    }),
    false,
  );
  assert.equal(
    isChatTargetStillAlive({
      chatId: "dm:bot_1",
      requirements: [],
      bots: [{ id: "bot_1" }],
    }),
    true,
  );

  // 3. BUG-07: Model override updates and clears propagate across devices via LWW timestamps & tombstones
  const proj = {
    id: "proj_lww",
    groupId: "default",
    name: "LWW Proj",
    workDir: "",
    background: "",
    writeDirs: [],
    archived: false,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T01:00:00.000Z",
  };
  const chatId = "grp:default:proj:proj_lww:req:req_lww";
  const req = {
    id: "req_lww",
    projectId: "proj_lww",
    groupId: "default",
    title: "LWW Topic",
    status: "active",
    chatId,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T01:00:00.000Z",
  };
  const bots = [
    {
      id: "bot_a",
      name: "Claude",
      avatar: "🧠",
      color: "#d97706",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: {
        provider: "anthropic",
        keyEnv: "",
        model: "claude-sonnet-4-5",
        handle: "claude",
        cachedModels: ["claude-sonnet-4-5", "claude-opus-4-5", "claude-haiku-4-5"],
      },
    },
  ];

  // Newer remote update overwrites older local override
  const snapUpdateT2 = buildSyncStateSnapshot({
    deviceId: "dev-b",
    updatedAt: "2027-01-01T02:00:00.000Z",
    projects: [proj],
    requirements: [req],
    projectModelOverrides: { proj_lww: { bot_a: "claude-haiku-4-5" } },
    projectModelOverrideMeta: { proj_lww: { bot_a: { updatedAt: "2027-01-01T02:00:00.000Z" } } },
    bots,
  });
  const mergedUpdate = mergeSyncStates({
    localProjects: [proj],
    localRequirements: [req],
    localProjectModelOverrides: { proj_lww: { bot_a: "claude-opus-4-5" } },
    localProjectModelOverrideMeta: { proj_lww: { bot_a: { updatedAt: "2027-01-01T01:00:00.000Z" } } },
    bots,
    localProjectPaths: {},
    deletedProjects: {},
    deletedRequirements: {},
    chatSystemPrompts: {},
    includeProjectBgByChat: {},
    shareGroupContextByChat: {},
    peerReplyPolicyByChat: {},
    remoteStates: [snapUpdateT2],
  });
  assert.equal(mergedUpdate.changed, true);
  assert.equal(mergedUpdate.projectModelOverrides.proj_lww?.bot_a, "claude-haiku-4-5");

  // Newer remote clear (deleted: true) removes local override and blocks stale resurrection
  const snapClearT3 = buildSyncStateSnapshot({
    deviceId: "dev-b",
    updatedAt: "2027-01-01T03:00:00.000Z",
    projects: [proj],
    requirements: [req],
    projectModelOverrides: {},
    projectModelOverrideMeta: {
      proj_lww: { bot_a: { updatedAt: "2027-01-01T03:00:00.000Z", deleted: true } },
    },
    bots,
  });
  const mergedClear = mergeSyncStates({
    localProjects: [proj],
    localRequirements: [req],
    localProjectModelOverrides: mergedUpdate.projectModelOverrides,
    localProjectModelOverrideMeta: mergedUpdate.projectModelOverrideMeta,
    bots,
    localProjectPaths: {},
    deletedProjects: {},
    deletedRequirements: {},
    chatSystemPrompts: {},
    includeProjectBgByChat: {},
    shareGroupContextByChat: {},
    peerReplyPolicyByChat: {},
    remoteStates: [snapClearT3, snapUpdateT2],
  });
  assert.equal(mergedClear.changed, true);
  assert.equal(mergedClear.projectModelOverrides.proj_lww, undefined);
  assert.equal(mergedClear.projectModelOverrideMeta.proj_lww?.bot_a?.deleted, true);
});

test("BUG-11 & BUG-13 (full cross-device chain + >500-message window parity): synced & legacy-overwritten peer review cards stay out of autoExcludedIds and retain privacy across adopt, undo, delete & sync reconciliation", async () => {
  const chatId = "grp:default:proj:proj_pr:req:req_pr";
  const deviceBBots = [
    {
      id: "bot_1",
      name: "Alpha",
      avatar: "🅰️",
      color: "#3b82f6",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "alpha" },
    },
    {
      id: "bot_2",
      name: "Beta",
      avatar: "🅱️",
      color: "#10b981",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "beta" },
    },
    {
      id: "bot_3",
      name: "Gamma",
      avatar: "🌀",
      color: "#8b5cf6",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "gamma" },
    },
  ];

  // 1. Cross-device sync via mergeSyncMessages matching local bots by handle
  const remoteOps = [
    {
      schema: "moonstone.sync_op.v1",
      opId: "op_u_turn",
      deviceId: "dev-a",
      createdAt: "2027-01-01T01:00:00.000Z",
      op: "upsert_message",
      targetId: "u_turn",
      chatId,
      message: {
        id: "u_turn",
        chatId,
        senderType: "user",
        senderName: "You",
        text: "Compare architectures",
        createdAt: "2027-01-01T01:00:00.000Z",
      },
    },
    {
      schema: "moonstone.sync_op.v1",
      opId: "op_r1",
      deviceId: "dev-a",
      createdAt: "2027-01-01T01:00:01.000Z",
      op: "upsert_message",
      targetId: "r_1",
      chatId,
      message: {
        id: "r_1",
        chatId,
        botId: "remote_b1",
        botHandle: "alpha",
        senderType: "bot",
        senderName: "Alpha Remote",
        senderAvatar: "🤖",
        text: "Architecture Plan 1",
        triggerMessageId: "u_turn",
        createdAt: "2027-01-01T01:00:01.000Z",
      },
    },
    {
      schema: "moonstone.sync_op.v1",
      opId: "op_r2",
      deviceId: "dev-a",
      createdAt: "2027-01-01T01:00:02.000Z",
      op: "upsert_message",
      targetId: "r_2",
      chatId,
      message: {
        id: "r_2",
        chatId,
        botId: "remote_b2",
        botHandle: "beta",
        senderType: "bot",
        senderName: "Beta Remote",
        senderAvatar: "🤖",
        text: "Architecture Plan 2",
        triggerMessageId: "u_turn",
        createdAt: "2027-01-01T01:00:02.000Z",
      },
    },
    {
      schema: "moonstone.sync_op.v1",
      opId: "op_r3",
      deviceId: "dev-a",
      createdAt: "2027-01-01T01:00:03.000Z",
      op: "upsert_message",
      targetId: "r_3",
      chatId,
      message: {
        id: "r_3",
        chatId,
        botId: "remote_b3",
        botHandle: "gamma",
        senderType: "bot",
        senderName: "Gamma Remote",
        senderAvatar: "🤖",
        text: "Architecture Plan 3",
        triggerMessageId: "u_turn",
        createdAt: "2027-01-01T01:00:03.000Z",
      },
    },
    {
      schema: "moonstone.sync_op.v1",
      opId: "op_review",
      deviceId: "dev-a",
      createdAt: "2027-01-01T01:00:04.000Z",
      op: "upsert_message",
      targetId: "review",
      chatId,
      message: {
        id: "review",
        chatId,
        botId: "remote_b1",
        botHandle: "alpha",
        senderType: "bot",
        senderName: "Anonymous Review · Alpha Remote",
        senderAvatar: "🎭",
        text: "## 🎭 Anonymous Cross-Review (3 Plans)\n> Frozen Mapping: **Plan A** -> Alpha (v1)",
        excludeFromContext: true,
        manualExcludeFromContext: false,
        createdAt: "2027-01-01T01:00:04.000Z",
      },
    },
  ];

  const mergedSync = mergeSyncMessages({
    messagesByChat: {},
    remoteOps,
    deletedMessageTombstones: {},
    bots: deviceBBots,
  });
  const syncedMsgs = mergedSync.messagesByChat[chatId];
  const syncedReview = syncedMsgs.find((m) => m.id === "review");
  assert.ok(syncedReview);
  assert.equal(syncedReview.botId, "bot_1");
  assert.equal(syncedReview.senderAvatar, "🎭", "BUG-11: mergeSyncMessages must preserve peer review 🎭 avatar");
  assert.equal(syncedReview.senderName, "Anonymous Review · Alpha Remote");
  assert.equal(syncedReview.excludeFromContext, true);

  // Import bundle materialization also preserves 🎭 avatar
  const imported = materializeImportedMessages({
    messages: [remoteOps[4].message],
    newChatId: chatId,
    makeId: () => "imp_review_1",
    bots: deviceBBots,
  });
  assert.equal(imported.messages[0].senderAvatar, "🎭");

  // Simulate a legacy already-overwritten synced review card from an older client DB
  // (where senderAvatar was previously overwritten to "🅰️" and senderName to "Alpha")
  const legacyOverwrittenCard = {
    ...syncedReview,
    id: "review_legacy",
    senderAvatar: "🅰️",
    senderName: "Alpha",
    text: "Confidential legacy card body without heading",
    triggerMessageId: "u_turn",
    excludeFromContext: true,
    manualExcludeFromContext: false,
    createdAt: "2027-01-01T01:00:05.000Z",
  };

  assert.equal(isPeerReviewCardMessage(syncedReview), true);
  assert.equal(
    isPeerReviewCardMessage({ ...legacyOverwrittenCard, text: syncedReview.text }),
    true,
    "card heading alone identifies peer review card even when avatar/name were overwritten",
  );
  assert.equal(
    isPeerReviewCardMessage(legacyOverwrittenCard, { review_legacy: { reviewId: "pr_leg" } }),
    true,
    "peerReviewsByMessageId identifies peer review card even without avatar or heading",
  );

  // Even without ANY card markers or peerReviewsByMessageId, collectAutoExcludedPeerIdsForAdoption
  // must NEVER absorb an already-excluded message (manualExcludeFromContext === false) that was not in priorAutoSet!
  const tightenedCollect = collectAutoExcludedPeerIdsForAdoption({
    chosenMsgId: "r_1",
    peerMessages: [
      syncedMsgs.find((m) => m.id === "r_2"),
      syncedMsgs.find((m) => m.id === "r_3"),
      legacyOverwrittenCard,
    ],
    priorAdoption: null,
  });
  assert.deepEqual(tightenedCollect.autoExcludedIds, ["r_2", "r_3"]);
  assert.equal(tightenedCollect.autoExcludedIds.includes("review_legacy"), false);

  // groupMessagesForDisplay & resolveSameTurnPeerReplyIds exclude synced and known review cards
  const displayGroups = groupMessagesForDisplay(
    [...syncedMsgs, legacyOverwrittenCard],
    true,
    (m) => m.id === "review_legacy",
  );
  const cmpGroup = displayGroups.find((g) => g.kind === "compare_group");
  assert.deepEqual(
    cmpGroup?.replies.map((r) => r.id),
    ["r_1", "r_2", "r_3"],
  );
  assert.deepEqual(
    resolveSameTurnPeerReplyIds(
      [...syncedMsgs, legacyOverwrittenCard],
      "r_1",
      (m) => m.id === "review_legacy",
    ),
    ["r_2", "r_3"],
  );

  // Poisoned legacy TurnAdoptionRecord (action: "undo") must NOT strip privacy exclusion during sync reconciliation
  const poisonedUndoReconcile = reconcileMessagesWithTurnAdoptions(
    [
      { ...syncedMsgs.find((m) => m.id === "r_1"), excludeFromContext: false },
      { ...syncedMsgs.find((m) => m.id === "r_2"), excludeFromContext: true, manualExcludeFromContext: false },
      { ...syncedMsgs.find((m) => m.id === "r_3"), excludeFromContext: true, manualExcludeFromContext: false },
      syncedReview,
      legacyOverwrittenCard,
    ],
    {
      u_turn: {
        turnKey: "u_turn",
        action: "undo",
        adoptedMessageId: "r_1",
        adoptedVersionId: legacyVersionIdForMessage("r_1"),
        autoExcludedIds: ["r_2", "r_3", "review", "review_legacy"],
        updatedAt: "2027-01-01T01:10:00.000Z",
        opId: "undo_poisoned",
      },
    },
    {},
    { knownPeerReviewIds: { review_legacy: { reviewId: "pr_leg" } } },
  );
  assert.equal(poisonedUndoReconcile.messages.find((m) => m.id === "r_2")?.excludeFromContext, false);
  assert.equal(poisonedUndoReconcile.messages.find((m) => m.id === "r_3")?.excludeFromContext, false);
  assert.equal(poisonedUndoReconcile.messages.find((m) => m.id === "review")?.excludeFromContext, true);
  assert.equal(poisonedUndoReconcile.messages.find((m) => m.id === "review_legacy")?.excludeFromContext, true);
  assert.deepEqual(
    computeUndoAdoptionPreview(
      [...syncedMsgs, legacyOverwrittenCard],
      {
        turnKey: "u_turn",
        action: "adopt",
        adoptedMessageId: "r_1",
        adoptedVersionId: legacyVersionIdForMessage("r_1"),
        autoExcludedIds: ["r_2", "r_3", "review", "review_legacy"],
        updatedAt: "2027-01-01T01:09:00.000Z",
        opId: "adopt_poisoned",
      },
      { review_legacy: { reviewId: "pr_leg" } },
    ).map((i) => i.messageId),
    ["r_2", "r_3"],
  );

  // BUG-13 pure domain: priorTurnAdoptions restores dropped autoExcludedIds identically while keeping review cards excluded
  const supersededReconcile = reconcileMessagesWithTurnAdoptions(
    [
      { ...syncedMsgs.find((m) => m.id === "r_1"), excludeFromContext: false },
      { ...syncedMsgs.find((m) => m.id === "r_2"), excludeFromContext: true, manualExcludeFromContext: false },
      { ...syncedMsgs.find((m) => m.id === "r_3"), excludeFromContext: true, manualExcludeFromContext: false },
      syncedReview,
    ],
    {
      u_turn: {
        turnKey: "u_turn",
        action: "adopt",
        adoptedMessageId: "r_2",
        adoptedVersionId: legacyVersionIdForMessage("r_2"),
        autoExcludedIds: ["r_1"],
        updatedAt: "2027-01-01T01:12:00.000Z",
        opId: "adopt_r2_superseded",
      },
    },
    {},
    {
      priorTurnAdoptions: {
        u_turn: {
          turnKey: "u_turn",
          action: "adopt",
          adoptedMessageId: "r_1",
          adoptedVersionId: legacyVersionIdForMessage("r_1"),
          autoExcludedIds: ["r_2", "r_3"],
          updatedAt: "2027-01-01T01:08:00.000Z",
          opId: "adopt_r1_old",
        },
      },
    },
  );
  assert.equal(supersededReconcile.messages.find((m) => m.id === "r_1")?.excludeFromContext, true);
  assert.equal(supersededReconcile.messages.find((m) => m.id === "r_2")?.excludeFromContext, false);
  assert.equal(
    supersededReconcile.messages.find((m) => m.id === "r_3")?.excludeFromContext,
    false,
    "BUG-13: peer excluded by superseded priorTurnAdoptions must be cleanly restored",
  );
  assert.equal(supersededReconcile.messages.find((m) => m.id === "review")?.excludeFromContext, true);

  // 2. Real Store end-to-end verification (exact repro chain + poisoned legacy record + >500-msg window parity)
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const bridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");

    bridge.resetFallbackMessageStoreForTests();
    setLocale("en");

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    await store.bootstrap();

    store.bots = deviceBBots;
    const groupId = store.groups[0].id;
    store.groups[0].botIds = ["bot_1", "bot_2", "bot_3"];
    const storeChat1 = `grp:${groupId}:proj:proj_pr:req:req_pr1`;
    const storeChat2 = `grp:${groupId}:proj:proj_pr:req:req_pr2`;
    store.projects = [
      {
        id: "proj_pr",
        groupId,
        name: "PrivacyVerifyProj",
        icon: "📁",
        workDir: "",
        background: "",
        writeDirs: [],
        archived: false,
        createdAt: "2027-01-01T00:00:00.000Z",
        updatedAt: "2027-01-01T00:00:00.000Z",
      },
    ];
    store.requirements = [
      {
        id: "req_pr1",
        projectId: "proj_pr",
        groupId,
        title: "Cross-Device Privacy Topic",
        status: "active",
        chatId: storeChat1,
        createdAt: "2027-01-01T00:00:00.000Z",
        updatedAt: "2027-01-01T00:00:00.000Z",
      },
      {
        id: "req_pr2",
        projectId: "proj_pr",
        groupId,
        title: "Out-Of-Window Parity Topic",
        status: "active",
        chatId: storeChat2,
        createdAt: "2027-01-01T00:00:00.000Z",
        updatedAt: "2027-01-01T00:00:00.000Z",
      },
    ];

    for (const m of [...syncedMsgs, legacyOverwrittenCard]) {
      await bridge.persistMessage({ ...m, chatId: storeChat1 });
    }
    store.peerReviewsByMessageId["review"] = {
      reviewId: "pr_synced",
      reviewMessageId: "review",
      chatId: storeChat1,
      criteria: "security",
      shuffled: false,
      shareGroupContextWasOff: true,
      hadScopedExcludedInput: false,
      solutions: [],
      critiques: [],
      verdict: null,
      createdAt: "2027-01-01T01:00:04.000Z",
      updatedAt: "2027-01-01T01:00:04.000Z",
    };
    store.peerReviewsByMessageId["review_legacy"] = {
      reviewId: "pr_legacy",
      reviewMessageId: "review_legacy",
      chatId: storeChat1,
      criteria: "security",
      shuffled: false,
      shareGroupContextWasOff: true,
      hadScopedExcludedInput: false,
      solutions: [],
      critiques: [],
      verdict: null,
      createdAt: "2027-01-01T01:00:05.000Z",
      updatedAt: "2027-01-01T01:00:05.000Z",
    };

    await store.selectRequirement("req_pr1");

    // Step A: Adopt r_1 -> neither synced `review` nor `review_legacy` enters autoExcludedIds!
    await store.adoptCompareReply(storeChat1, "r_1", ["r_2", "r_3"]);
    const adoptRec = store.turnAdoptionsByChat[storeChat1]?.u_turn;
    assert.ok(adoptRec);
    assert.equal(adoptRec.autoExcludedIds.includes("review"), false);
    assert.equal(adoptRec.autoExcludedIds.includes("review_legacy"), false);
    assert.deepEqual(adoptRec.autoExcludedIds, ["r_2", "r_3"]);

    // Step B: Undo adoption -> restoredCount is strictly 2, both review cards remain excludeFromContext === true!
    const undoResult = await store.undoAdoptCompareReply(storeChat1, "r_1");
    assert.equal(undoResult.restoredCount, 2);
    const reviewAfterUndo = store.messagesByChat[storeChat1].find((m) => m.id === "review");
    const legacyReviewAfterUndo = store.messagesByChat[storeChat1].find((m) => m.id === "review_legacy");
    assert.equal(reviewAfterUndo?.excludeFromContext, true);
    assert.equal(legacyReviewAfterUndo?.excludeFromContext, true);

    // Step C: Compatibility with pre-existing poisoned adoption record on undo & on deleting adopted reply
    await store.adoptCompareReply(storeChat1, "r_1", ["r_2", "r_3"]);
    store.turnAdoptionsByChat[storeChat1].u_turn.autoExcludedIds = [
      "r_2",
      "r_3",
      "review",
      "review_legacy",
    ];
    const poisonedUndo = await store.undoAdoptCompareReply(storeChat1, "r_1");
    assert.equal(poisonedUndo.restoredCount, 2);
    assert.equal(store.messagesByChat[storeChat1].find((m) => m.id === "review")?.excludeFromContext, true);
    assert.equal(
      store.messagesByChat[storeChat1].find((m) => m.id === "review_legacy")?.excludeFromContext,
      true,
    );

    await store.adoptCompareReply(storeChat1, "r_1", ["r_2", "r_3"]);
    store.turnAdoptionsByChat[storeChat1].u_turn.autoExcludedIds = [
      "r_2",
      "r_3",
      "review",
      "review_legacy",
    ];
    await store.deleteMessagesByIds(storeChat1, ["r_1"]);
    assert.equal(store.messagesByChat[storeChat1].find((m) => m.id === "r_2")?.excludeFromContext, false);
    assert.equal(store.messagesByChat[storeChat1].find((m) => m.id === "r_3")?.excludeFromContext, false);
    assert.equal(store.messagesByChat[storeChat1].find((m) => m.id === "review")?.excludeFromContext, true);
    assert.equal(
      store.messagesByChat[storeChat1].find((m) => m.id === "review_legacy")?.excludeFromContext,
      true,
    );

    // Step D (BUG-13): >500-message topic where early turn + rev_out_window are OUT OF WINDOW
    // while rev_in_window is IN WINDOW — adopt & undo keep out-of-window and in-window states identical!
    const earlyTurn = [
      {
        id: "u_early",
        chatId: storeChat2,
        senderType: "user",
        senderName: "You",
        text: "Early out-of-window question",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "e_1",
        chatId: storeChat2,
        botId: "bot_1",
        senderType: "bot",
        senderName: "Alpha",
        senderAvatar: "🅰️",
        text: "Early Plan 1",
        triggerMessageId: "u_early",
        createdAt: "2026-01-01T00:00:01.000Z",
      },
      {
        id: "e_2",
        chatId: storeChat2,
        botId: "bot_2",
        senderType: "bot",
        senderName: "Beta",
        senderAvatar: "🅱️",
        text: "Early Plan 2",
        triggerMessageId: "u_early",
        createdAt: "2026-01-01T00:00:02.000Z",
      },
      {
        id: "e_3",
        chatId: storeChat2,
        botId: "bot_3",
        senderType: "bot",
        senderName: "Gamma",
        senderAvatar: "🌀",
        text: "Early Plan 3",
        triggerMessageId: "u_early",
        createdAt: "2026-01-01T00:00:03.000Z",
      },
      {
        id: "rev_out_window",
        chatId: storeChat2,
        botId: "bot_1",
        senderType: "bot",
        senderName: "Alpha",
        senderAvatar: "🅰️",
        text: "## 🎭 Anonymous Cross-Review (3 Plans)\n> Out-of-window review card",
        excludeFromContext: true,
        manualExcludeFromContext: false,
        createdAt: "2026-01-01T00:00:04.000Z",
      },
    ];
    const filler502 = buildSyntheticTopicHistory({ chatId: storeChat2, totalCount: 502 });
    const inWindowReview = {
      id: "rev_in_window",
      chatId: storeChat2,
      botId: "bot_1",
      senderType: "bot",
      senderName: "Alpha",
      senderAvatar: "🅰️",
      text: "## 🎭 Anonymous Cross-Review (2 Plans)\n> In-window review card",
      excludeFromContext: true,
      manualExcludeFromContext: false,
      createdAt: "2028-01-01T00:00:00.000Z",
    };
    for (const m of [...earlyTurn, ...filler502, inWindowReview]) {
      await bridge.persistMessage(m);
    }
    await store.selectRequirement("req_pr2");
    assert.equal(store.messagesByChat[storeChat2].length, 500);
    assert.equal(
      store.messagesByChat[storeChat2].some((m) => m.id === "e_1" || m.id === "rev_out_window"),
      false,
      "early turn and rev_out_window must be outside the 500-message loaded window",
    );
    assert.equal(
      store.messagesByChat[storeChat2].some((m) => m.id === "rev_in_window"),
      true,
      "rev_in_window must be inside the 500-message loaded window",
    );

    await store.adoptCompareReply(storeChat2, "e_1", ["e_2"]);
    assert.deepEqual(store.turnAdoptionsByChat[storeChat2]?.u_early?.autoExcludedIds, ["e_2", "e_3"]);
    const persistedAfterAdopt = await bridge.loadSyncMessages(
      ["e_1", "e_2", "e_3", "rev_out_window", "rev_in_window"],
      [storeChat2],
    );
    const byIdAdopt = new Map(persistedAfterAdopt.map((m) => [m.id, m]));
    assert.equal(Boolean(byIdAdopt.get("e_1")?.excludeFromContext), false);
    assert.equal(byIdAdopt.get("e_2")?.excludeFromContext, true);
    assert.equal(byIdAdopt.get("e_3")?.excludeFromContext, true);
    assert.equal(byIdAdopt.get("rev_out_window")?.excludeFromContext, true);
    assert.equal(byIdAdopt.get("rev_in_window")?.excludeFromContext, true);

    const outOfWindowUndo = await store.undoAdoptCompareReply(storeChat2, "e_1");
    assert.equal(outOfWindowUndo.restoredCount, 2);
    const persistedAfterUndo = await bridge.loadSyncMessages(
      ["e_2", "e_3", "rev_out_window", "rev_in_window"],
      [storeChat2],
    );
    const byIdUndo = new Map(persistedAfterUndo.map((m) => [m.id, m]));
    assert.equal(byIdUndo.get("e_2")?.excludeFromContext, false);
    assert.equal(byIdUndo.get("e_3")?.excludeFromContext, false);
    assert.equal(byIdUndo.get("rev_out_window")?.excludeFromContext, true);
    assert.equal(byIdUndo.get("rev_in_window")?.excludeFromContext, true);
    assert.equal(
      store.messagesByChat[storeChat2].find((m) => m.id === "rev_in_window")?.excludeFromContext,
      true,
    );
  } finally {
    await vite.close();
  }
});
