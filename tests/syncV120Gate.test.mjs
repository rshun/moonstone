import assert from "node:assert/strict";
import test from "node:test";
import {
  assertStreamPositionInvariants,
  classifySyncOpCompatibility,
  decodeRemoteOpsWithStreamPositions,
  evaluateSyncSpaceFormatIsolation,
  mergeSyncMessages,
  prepareSyncOutboxBatch,
  recoverSyncSpaceAfterUpgrade,
  replayQuarantinedSyncEvents,
  resolveIsolatedSyncV2Dir,
} from "../src/services/syncEngine.ts";

const CHAT_ALIVE = "req:default:proj_sync:req_alive";
const CHAT_DELETED = "req:default:proj_sync:req_deleted";

test("R-26 (P-07 / SYNC-01): v1.1.1 & v1.1.2 mixed-version isolation + Events 100 normal, 101 unknown, 102..104 normal with quarantine save failure, restart, pause disclosure, and upgrade replay", async () => {
  // 1. Format isolation: legacy v1.1.1 / v1.1.2 peers must NEVER see incompatible v2 structures in the root v1 space
  const isolation = evaluateSyncSpaceFormatIsolation({
    peerStates: [
      {
        schema: "mayflower.sync_state.v1", // v1.1.1 legacy peer
        deviceId: "win-legacy111",
        updatedAt: "2026-12-01T00:00:00.000Z",
        projects: [],
        requirements: [],
      },
      {
        schema: "moonstone.sync_state.v1", // v1.1.2 peer
        deviceId: "mac-legacy112",
        updatedAt: "2026-12-10T00:00:00.000Z",
        projects: [],
        requirements: [],
      },
    ],
  });
  assert.equal(isolation.canWriteIncompatibleToLegacyRoot, false);
  assert.equal(isolation.isolatedSubspaceRequired, true);
  assert.deepEqual(isolation.legacyPeerDeviceIds, ["win-legacy111", "mac-legacy112"]);
  assert.equal(
    resolveIsolatedSyncV2Dir("C:\\Users\\demo\\Dropbox\\moonstone"),
    "C:\\Users\\demo\\Dropbox\\moonstone\\v2_isolated",
  );

  const validV1Op = {
    schema: "moonstone.sync_op.v1",
    opId: "op_100",
    deviceId: "win-new120",
    createdAt: "2026-12-24T01:00:00.000Z",
    op: "upsert_message",
    targetId: "m_100",
    chatId: CHAT_ALIVE,
    message: {
      id: "m_100",
      chatId: CHAT_ALIVE,
      senderType: "user",
      senderName: "You",
      text: "EVENT_100_NORMAL",
      createdAt: "2026-12-24T01:00:00.000Z",
    },
  };
  const incompatibleFutureOp = {
    schema: "moonstone.sync_op.v1",
    opId: "op_future_v2",
    deviceId: "win-new121",
    createdAt: "2026-12-24T01:01:00.000Z",
    op: "adopt_reply_version",
    targetId: "m_100",
    chatId: CHAT_ALIVE,
  };

  const outboxPrepared = await prepareSyncOutboxBatch([validV1Op, incompatibleFutureOp], {
    deviceId: "win-new120",
    snapshotE2ee: false,
    isStillValid: () => true,
    passphrase: "",
  });
  assert.deepEqual(outboxPrepared.sentOpIds, ["op_100"]);
  assert.deepEqual(outboxPrepared.heldLocalOnlyOpIds, ["op_future_v2"]);
  assert.equal(
    outboxPrepared.outLines.length,
    1,
    "incompatible op must be held local-only and never written to legacy v1 sync folder",
  );

  // 2. Build stream entries: 100 normal (nextOffset=100), 101 unknown (nextOffset=200), 102..104 normal (nextOffset=300..500)
  const makeNormalOp = (num) => ({
    schema: "moonstone.sync_op.v1",
    opId: `op_${num}`,
    deviceId: "mac-future",
    createdAt: `2026-12-24T01:0${num - 100}:00.000Z`,
    op: "upsert_message",
    targetId: `m_${num}`,
    chatId: CHAT_ALIVE,
    message: {
      id: `m_${num}`,
      chatId: CHAT_ALIVE,
      senderType: "user",
      senderName: "You",
      text: `EVENT_${num}_BODY`,
      createdAt: `2026-12-24T01:0${num - 100}:00.000Z`,
    },
  });
  const unknownEvent101 = {
    schema: "moonstone.sync_op.v1",
    opId: "op_101_unknown",
    deviceId: "mac-future",
    createdAt: "2026-12-24T01:01:00.000Z",
    op: "adopt_reply_version",
    targetId: "m_100",
    chatId: CHAT_ALIVE,
  };
  assert.equal(classifySyncOpCompatibility(unknownEvent101).compatible, false);

  const streamKey = "mac-future/ops-2026-12.jsonl";
  const allEntries = [
    { watermarkKey: streamKey, nextOffset: 100, rawLine: JSON.stringify(makeNormalOp(100)) },
    { watermarkKey: streamKey, nextOffset: 200, rawLine: JSON.stringify(unknownEvent101) },
    { watermarkKey: streamKey, nextOffset: 300, rawLine: JSON.stringify(makeNormalOp(102)) },
    { watermarkKey: streamKey, nextOffset: 400, rawLine: JSON.stringify(makeNormalOp(103)) },
    { watermarkKey: streamKey, nextOffset: 500, rawLine: JSON.stringify(makeNormalOp(104)) },
  ];

  // 2a. Simulate quarantine save FAILURE on first attempt:
  //     - Event 100 applies (offset 100)
  //     - Event 101 fails quarantine persistence -> safelySavedOffset MUST NOT exceed 100!
  let persistedQuarantineDisk = [];
  const attemptFailSave = await decodeRemoteOpsWithStreamPositions({
    spaceKey: "c:/sync/moonstone",
    initialWatermarks: {},
    pull: {
      remoteOps: [],
      remoteOpEntries: allEntries,
      newWatermarks: { [streamKey]: 500 },
    },
    passphrase: "",
    persistQuarantine: async () => {
      throw new Error("Simulated disk full during quarantine write");
    },
  });

  assert.deepEqual(
    attemptFailSave.decodedOps.map((o) => o.opId),
    ["op_100"],
    "only Event 100 may execute; 102..104 behind unknown 101 must not execute",
  );
  const posAfterFail = attemptFailSave.streamPositions[streamKey];
  assertStreamPositionInvariants(posAfterFail);
  assert.equal(posAfterFail.appliedOffset, 100);
  assert.equal(
    posAfterFail.safelySavedOffset,
    100,
    "when Event 101 is not safely saved, safelySavedOffset must NOT cross 100",
  );
  assert.equal(posAfterFail.readOffset, 500);
  assert.equal(
    attemptFailSave.confirmedWatermarks[streamKey],
    100,
    "persisted pull watermark stays at 100 so restart re-reads from 101",
  );
  assert.equal(attemptFailSave.hasPausedStreams, true);

  // 2b. Simulate app RESTART reading from confirmedWatermarks (offset 100 -> entries 101..104) with working disk:
  //     - 101..104 are durably quarantined -> safelySavedOffset advances to 500
  //     - contiguous appliedOffset STILL STAYS AT 100!
  //     - pause reason & backlog (4 events) are surfaced; 102..104 remain unexecuted!
  const entriesAfter100 = allEntries.filter((e) => e.nextOffset > attemptFailSave.confirmedWatermarks[streamKey]);
  const attemptAfterRestart = await decodeRemoteOpsWithStreamPositions({
    spaceKey: "c:/sync/moonstone",
    initialWatermarks: attemptFailSave.confirmedWatermarks,
    initialPositions: {
      [streamKey]: {
        readOffset: 100,
        safelySavedOffset: 100,
        appliedOffset: 100,
      },
    },
    existingQuarantine: persistedQuarantineDisk,
    pull: {
      remoteOps: [],
      remoteOpEntries: entriesAfter100,
      newWatermarks: { [streamKey]: 500 },
    },
    passphrase: "",
    persistQuarantine: async (events) => {
      persistedQuarantineDisk = events.map((e) => ({ ...e }));
      return true;
    },
  });

  assert.equal(attemptAfterRestart.decodedOps.length, 0, "102..104 must not execute while 101 is unresolved");
  const posAfterSave = attemptAfterRestart.streamPositions[streamKey];
  assertStreamPositionInvariants(posAfterSave);
  assert.equal(posAfterSave.appliedOffset, 100, "contiguous appliedOffset remains at 100 after quarantine save");
  assert.equal(posAfterSave.safelySavedOffset, 500, "safelySavedOffset advances to 500 once 101..104 are on disk");
  assert.equal(posAfterSave.readOffset, 500);
  assert.equal(posAfterSave.paused, true);
  assert.equal(posAfterSave.backlogCount, 4);
  assert.match(posAfterSave.pauseReason || "", /unknown_op\(adopt_reply_version\)/);
  assert.equal(persistedQuarantineDisk.length, 4);
  assert.equal(attemptAfterRestart.hasPausedStreams, true);
  assert.ok(attemptAfterRestart.warnings.length > 0);

  // 2c. Simulate CLIENT UPGRADE adding support for `adopt_reply_version`:
  //     - Quarantined events 101..104 replay in exact sourceOrder, advancing appliedOffset to 500 and unpausing stream!
  const upgradedSpec = {
    supportedOps: new Set([
      "upsert_message",
      "patch_message",
      "delete_message",
      "delete_project",
      "delete_requirement",
      "adopt_reply_version",
    ]),
  };
  const replayed = replayQuarantinedSyncEvents({
    quarantinedEvents: persistedQuarantineDisk,
    streamPositions: attemptAfterRestart.streamPositions,
    capabilitySpec: upgradedSpec,
  });
  assert.deepEqual(
    replayed.readyOps.map((o) => o.opId),
    ["op_101_unknown", "op_102", "op_103", "op_104"],
  );
  assert.equal(replayed.remainingQuarantine.length, 0);
  assert.equal(replayed.updatedPositions[streamKey].appliedOffset, 500);
  assert.equal(replayed.updatedPositions[streamKey].paused, false);
});

test("R-27 (P-07 & P-02): long-offline legacy peer echo preserves extension fields and never resurrects deletions; over-advanced watermark recovery converges idempotently from logs or full state and blocks when both are missing", () => {
  // 1. Legacy v1.1.2 peer echoes back a full ChatMessage after starring (`pinned: true`), omitting newer `summarySourceIds`
  const localMsgWithNewFields = {
    id: "rep_anchor_1",
    kind: "context_divider",
    chatId: CHAT_ALIVE,
    senderType: "system",
    senderName: "System",
    text: "Meeting Report",
    summary: "Agreed architecture plan",
    summaryMode: "meeting_report",
    summarySourceIds: ["u_1", "b_2"],
    summaryEdited: false,
    useAsContextAnchor: true,
    createdAt: "2026-12-20T01:00:00.000Z",
    updatedAt: "2026-12-20T01:00:00.000Z",
  };
  const legacyFullEchoMissingNewFields = {
    id: "rep_anchor_1",
    kind: "context_divider",
    chatId: CHAT_ALIVE,
    senderType: "system",
    senderName: "System",
    text: "Meeting Report",
    summary: "Agreed architecture plan",
    summaryMode: "meeting_report",
    useAsContextAnchor: true,
    pinned: true,
    syncFieldVersions: {
      pinned: { at: "2026-12-21T01:00:00.000Z", opId: "op_legacy_pin" },
    },
    createdAt: "2026-12-20T01:00:00.000Z",
    updatedAt: "2026-12-21T01:00:00.000Z",
  };

  const mergedEcho = mergeSyncMessages({
    messagesByChat: { [CHAT_ALIVE]: [localMsgWithNewFields] },
    remoteOps: [
      {
        schema: "moonstone.sync_op.v1",
        opId: "op_legacy_echo",
        deviceId: "win-legacy112",
        createdAt: "2026-12-21T01:00:00.000Z",
        op: "upsert_message",
        targetId: "rep_anchor_1",
        chatId: CHAT_ALIVE,
        message: legacyFullEchoMissingNewFields,
      },
    ],
    deletedMessageTombstones: {},
    bots: [],
  });
  const survivingReport = mergedEcho.messagesByChat[CHAT_ALIVE][0];
  assert.equal(survivingReport.pinned, true, "legacy pin change takes effect");
  assert.deepEqual(
    survivingReport.summarySourceIds,
    ["u_1", "b_2"],
    "missing newer fields on legacy echo must NEVER erase local extension fields",
  );

  // 2. Setup R-27 upgrade recovery fixtures:
  //    - Local device had an over-advanced watermark that previously missed `m_gap_55`
  //    - Message `m_deleted_old` and topic `req_deleted` were deleted (`2026-12-22`),
  //      while a long-offline legacy peer still holds stale `2026-12-15` copies of them!
  const localBase = {
    localProjects: [
      {
        id: "proj_sync",
        groupId: "default",
        name: "SyncProj",
        workDir: "C:\\Dev\\SyncProj",
        background: "",
        writeDirs: [],
        archived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    localRequirements: [
      {
        id: "req_alive",
        projectId: "proj_sync",
        groupId: "default",
        title: "Alive Topic",
        status: "active",
        chatId: CHAT_ALIVE,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    localProjectPaths: {
      proj_sync: { workDir: "C:\\Dev\\SyncProj", writeDirs: [] },
    },
    localMessagesByChat: {
      [CHAT_ALIVE]: [survivingReport],
    },
    deletedMessageTombstones: {
      m_deleted_old: "2026-12-22T00:00:00.000Z",
    },
    deletedProjects: {},
    deletedRequirements: {
      req_deleted: "2026-12-22T00:00:00.000Z",
    },
    bots: [],
  };

  const gapMsg = {
    id: "m_gap_55",
    chatId: CHAT_ALIVE,
    senderType: "user",
    senderName: "You",
    text: "RECOVERED_GAP_MESSAGE_55",
    createdAt: "2026-12-19T00:00:00.000Z",
  };
  const staleDeletedMsgFromOfflinePeer = {
    id: "m_deleted_old",
    chatId: CHAT_ALIVE,
    senderType: "user",
    senderName: "You",
    text: "STALE_DELETED_PRIVACY_DATA_MUST_NOT_RESURRECT",
    createdAt: "2026-12-15T00:00:00.000Z",
  };
  const staleDeletedTopicMsg = {
    id: "m_in_deleted_topic",
    chatId: CHAT_DELETED,
    senderType: "user",
    senderName: "You",
    text: "DELETED_TOPIC_MSG",
    createdAt: "2026-12-15T00:00:00.000Z",
  };

  const fullOpLogs = [
    {
      schema: "moonstone.sync_op.v1",
      opId: "op_stale_del_msg",
      deviceId: "mac-offline-old",
      createdAt: "2026-12-15T00:00:00.000Z",
      op: "upsert_message",
      targetId: "m_deleted_old",
      chatId: CHAT_ALIVE,
      message: staleDeletedMsgFromOfflinePeer,
    },
    {
      schema: "moonstone.sync_op.v1",
      opId: "op_stale_del_topic_msg",
      deviceId: "mac-offline-old",
      createdAt: "2026-12-15T00:00:00.000Z",
      op: "upsert_message",
      targetId: "m_in_deleted_topic",
      chatId: CHAT_DELETED,
      message: staleDeletedTopicMsg,
    },
    {
      schema: "moonstone.sync_op.v1",
      opId: "op_gap_55",
      deviceId: "win-peer",
      createdAt: "2026-12-19T00:00:00.000Z",
      op: "upsert_message",
      targetId: "m_gap_55",
      chatId: CHAT_ALIVE,
      message: gapMsg,
    },
  ];

  const staleAndTrustedPeerState = {
    schema: "moonstone.sync_state.v1",
    deviceId: "mac-offline-old",
    updatedAt: "2026-12-15T00:00:00.000Z",
    projects: localBase.localProjects,
    requirements: [
      ...localBase.localRequirements,
      {
        id: "req_deleted",
        projectId: "proj_sync",
        groupId: "default",
        title: "Stale Deleted Topic",
        status: "active",
        chatId: CHAT_DELETED,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-15T00:00:00.000Z",
      },
    ],
  };

  // Branch A: Logs available -> converges and is idempotent across repeated runs
  let logRec = recoverSyncSpaceAfterUpgrade({
    ...localBase,
    availableOpLogs: fullOpLogs,
    trustedFullState: {
      deviceState: staleAndTrustedPeerState,
      messagesByChat: {},
    },
  });
  assert.equal(logRec.status, "converged_from_logs");
  assert.equal(logRec.anomalyRetained, false);
  for (let repeat = 0; repeat < 2; repeat += 1) {
    logRec = recoverSyncSpaceAfterUpgrade({
      ...localBase,
      localProjects: logRec.projects,
      localRequirements: logRec.requirements,
      localMessagesByChat: logRec.messagesByChat,
      deletedMessageTombstones: logRec.deletedMessageTombstones,
      deletedProjects: logRec.deletedProjects,
      deletedRequirements: logRec.deletedRequirements,
      availableOpLogs: fullOpLogs,
      trustedFullState: {
        deviceState: staleAndTrustedPeerState,
        messagesByChat: {},
      },
    });
  }
  assert.equal(logRec.requirements.some((r) => r.id === "req_deleted"), false, "deleted topic never resurrects");
  assert.equal(logRec.messagesByChat[CHAT_DELETED], undefined, "deleted topic messages never resurrect");
  assert.deepEqual(
    logRec.messagesByChat[CHAT_ALIVE].map((m) => m.id),
    ["m_gap_55", "rep_anchor_1"],
    "gap message recovered once, deleted message suppressed, repeated runs add zero duplicates",
  );

  // Branch B: Logs missing/compacted, only full authoritative state available -> converges idempotently
  let stateRec = recoverSyncSpaceAfterUpgrade({
    ...localBase,
    availableOpLogs: null,
    trustedFullState: {
      deviceState: staleAndTrustedPeerState,
      messagesByChat: {
        [CHAT_ALIVE]: [staleDeletedMsgFromOfflinePeer, gapMsg, legacyFullEchoMissingNewFields],
        [CHAT_DELETED]: [staleDeletedTopicMsg],
      },
    },
  });
  assert.equal(stateRec.status, "converged_from_full_state");
  assert.equal(stateRec.anomalyRetained, false);
  stateRec = recoverSyncSpaceAfterUpgrade({
    ...localBase,
    localProjects: stateRec.projects,
    localRequirements: stateRec.requirements,
    localMessagesByChat: stateRec.messagesByChat,
    deletedMessageTombstones: stateRec.deletedMessageTombstones,
    deletedProjects: stateRec.deletedProjects,
    deletedRequirements: stateRec.deletedRequirements,
    availableOpLogs: null,
    trustedFullState: {
      deviceState: staleAndTrustedPeerState,
      messagesByChat: {
        [CHAT_ALIVE]: [staleDeletedMsgFromOfflinePeer, gapMsg, legacyFullEchoMissingNewFields],
        [CHAT_DELETED]: [staleDeletedTopicMsg],
      },
    },
  });
  assert.equal(stateRec.requirements.some((r) => r.id === "req_deleted"), false);
  assert.deepEqual(
    stateRec.messagesByChat[CHAT_ALIVE].map((m) => m.id),
    ["m_gap_55", "rep_anchor_1"],
  );
  assert.deepEqual(
    stateRec.messagesByChat[CHAT_ALIVE].find((m) => m.id === "rep_anchor_1").summarySourceIds,
    ["u_1", "b_2"],
  );

  // Branch C: Neither logs nor trusted full state available -> retains anomaly, never overwrites or reports success
  const missingRec = recoverSyncSpaceAfterUpgrade({
    ...localBase,
    availableOpLogs: null,
    trustedFullState: null,
  });
  assert.equal(missingRec.status, "blocked_missing_source");
  assert.equal(missingRec.anomalyRetained, true);
  assert.ok(missingRec.warning);
  assert.deepEqual(
    missingRec.messagesByChat[CHAT_ALIVE].map((m) => m.id),
    ["rep_anchor_1"],
    "original local data preserved intact when no reliable source exists",
  );
});
