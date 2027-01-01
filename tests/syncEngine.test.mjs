import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import {
  acknowledgeSyncOutbox,
  applySyncPatch,
  buildSyncOpsFileName,
  syncOutboxForSpace,
  buildSyncStateSnapshot,
  computeSyncSpaceKey,
  decodeRemoteOpsWithWatermarks,
  decryptSyncEnvelope,
  detectRemoteEncryptionRequirement,
  encodeSyncPayloadForWrite,
  encryptSyncEnvelope,
  isEncryptedSyncEnvelope,
  isSuppressedByDeletionTombstone,
  mergeSyncMessages,
  mergeSyncStates,
  nextE2eeKeyEpochOnPassphraseSave,
  normalizeCloudSyncDir,
  normalizeE2eeKeyEpoch,
  prepareSyncOutboxBatch,
  reconcileConcurrentMessageUpdate,
  resolveSyncConfigUpdate,
  sanitizeMessageForSync,
  shouldPausePlaintextUpload,
  SyncEpochAbortedError,
} from "../src/services/syncEngine.ts";

test("E2EE Web Crypto envelope round-trips and fails cleanly with wrong passphrase", async () => {
  const secretPayload = JSON.stringify({ projects: [{ id: "p1", name: "Alpha" }] });
  const encrypted = await encryptSyncEnvelope(secretPayload, "passphrase-with spaces-99");
  assert.equal(isEncryptedSyncEnvelope(encrypted), true);
  assert.equal(JSON.parse(encrypted).schema, "moonstone.e2ee.v1");
  assert.ok(!encrypted.includes("Alpha"));

  const decrypted = await decryptSyncEnvelope(encrypted, "passphrase-with spaces-99");
  assert.equal(decrypted, secretPayload);

  // Legacy Mayflower E2EE envelopes remain recognized and decryptable.
  const legacyEncrypted = JSON.stringify({
    ...JSON.parse(encrypted),
    schema: "mayflower.e2ee.v1",
  });
  assert.equal(isEncryptedSyncEnvelope(legacyEncrypted), true);
  assert.equal(
    await decryptSyncEnvelope(legacyEncrypted, "passphrase-with spaces-99"),
    secretPayload,
  );

  await assert.rejects(() => decryptSyncEnvelope(encrypted, "wrong-passphrase-123"));
});

test("buildSyncStateSnapshot strips OS paths and merges state with entity LWW + tombstones + repo match", () => {
  const localProjects = [
    {
      id: "p_win",
      groupId: "default",
      name: "Mayflower",
      workDir: "C:\\Dev\\mayflower",
      background: "Local bg",
      writeDirs: ["C:\\Dev\\mayflower"],
      archived: false,
      createdAt: "2026-12-17T01:00:00Z",
      updatedAt: "2026-12-17T02:00:00Z",
    },
    {
      id: "p_del_local",
      groupId: "default",
      name: "Stale Project",
      workDir: "",
      background: "",
      writeDirs: [],
      archived: false,
      createdAt: "2026-12-17T01:00:00Z",
      updatedAt: "2026-12-17T01:30:00Z",
    },
  ];

  const snapshot = buildSyncStateSnapshot({
    deviceId: "win-00112233",
    projects: localProjects,
    requirements: [],
  });
  assert.equal(snapshot.projects[0].workDir, "");
  assert.deepEqual(snapshot.projects[0].writeDirs, []);
  assert.equal(snapshot.projects[0].repoHint, "mayflower");

  const merged = mergeSyncStates({
    localProjects: [localProjects[1]],
    localRequirements: [],
    localProjectPaths: {},
    deletedProjects: {},
    deletedRequirements: {},
    chatSystemPrompts: {},
    includeProjectBgByChat: {},
    shareGroupContextByChat: {},
    peerReplyPolicyByChat: {},
    matchedRepos: { mayflower: "/Users/dev/code/mayflower" },
    remoteStates: [
      {
        schema: "mayflower.sync_state.v1",
        deviceId: "win-00112233",
        updatedAt: "2026-12-17T02:00:00Z",
        projects: snapshot.projects.slice(0, 1),
        requirements: [
          {
            id: "r1",
            projectId: "p_win",
            groupId: "default",
            title: "Synced Topic",
            status: "active",
            chatId: "grp:default:proj:p_win:req:r1",
            createdAt: "2026-12-17T02:00:00Z",
            updatedAt: "2026-12-17T02:00:00Z",
          },
        ],
        deletedProjects: {
          p_del_local: "2026-12-17T03:00:00Z",
        },
      },
    ],
  });

  assert.equal(merged.projects.length, 1);
  assert.equal(merged.projects[0].id, "p_win");
  assert.equal(merged.projects[0].workDir, "/Users/dev/code/mayflower");
  assert.equal(merged.localProjectPaths["p_win"]?.workDir, "/Users/dev/code/mayflower");
  assert.equal(merged.requirements.length, 1);
  assert.equal(merged.deletedProjects["p_del_local"], "2026-12-17T03:00:00Z");
});

test("mergeSyncMessages handles botHandle alignment, seqId zeroing, patch, and delete tombstones", () => {
  const bots = [
    {
      id: "local_bot_claude",
      name: "Claude Local",
      avatar: "🧠",
      color: "#3b82f6",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: { provider: "anthropic", keyEnv: "", model: "claude-sonnet-4-5", handle: "claude" },
    },
  ];

  const sanitized = sanitizeMessageForSync(
    {
      id: "m1",
      chatId: "c1",
      botId: "remote_uuid_999",
      seqId: 42,
      senderType: "bot",
      senderName: "Claude Remote",
      text: "Hello",
      attachments: [
        {
          attachment_id: "a1",
          name: "doc.txt",
          mime: "text/plain",
          size: 10,
          is_image: false,
          url: "http://127.0.0.1:9001/file?token=supersecret",
        },
      ],
      createdAt: "2026-12-17T01:00:00Z",
    },
    { remote_uuid_999: "claude" },
  );
  assert.equal(sanitized.seqId, 0);
  assert.equal(sanitized.botHandle, "claude");
  assert.ok(!sanitized.attachments[0].url.includes("supersecret"));

  const merged1 = mergeSyncMessages({
    messagesByChat: {},
    deletedMessageTombstones: {},
    bots,
    remoteOps: [
      {
        schema: "moonstone.sync_op.v1",
        opId: "op1",
        deviceId: "win-1",
        createdAt: "2026-12-17T01:00:01Z",
        op: "upsert_message",
        targetId: "m1",
        message: sanitized,
      },
      {
        schema: "moonstone.sync_op.v1",
        opId: "op2",
        deviceId: "win-1",
        createdAt: "2026-12-17T01:01:00Z",
        op: "patch_message",
        targetId: "m1",
        patch: {
          excludeFromContext: true,
          updatedAt: "2026-12-17T01:01:00Z",
        },
      },
    ],
  });

  assert.equal(merged1.messagesByChat.c1.length, 1);
  assert.equal(merged1.messagesByChat.c1[0].botId, "local_bot_claude");
  assert.equal(merged1.messagesByChat.c1[0].excludeFromContext, true);

  // Remote delete tombstone suppresses resurrection even if older upsert is replayed
  const merged2 = mergeSyncMessages({
    messagesByChat: merged1.messagesByChat,
    deletedMessageTombstones: merged1.deletedMessageTombstones,
    bots,
    remoteOps: [
      {
        schema: "mayflower.sync_op.v1",
        opId: "op3",
        deviceId: "mac-1",
        createdAt: "2026-12-17T01:05:00Z",
        op: "delete_message",
        targetId: "m1",
        deletedAt: "2026-12-17T01:05:00Z",
      },
      {
        schema: "mayflower.sync_op.v1",
        opId: "op1_replay",
        deviceId: "win-1",
        createdAt: "2026-12-17T01:00:01Z",
        op: "upsert_message",
        targetId: "m1",
        message: sanitized,
      },
    ],
  });
  assert.equal(merged2.messagesByChat.c1.length, 0);
  assert.equal(merged2.deletedMessageTombstones.m1, "2026-12-17T01:05:00Z");
});

test("newly created local topics survive mergeSyncStates when no deletion tombstone exists", () => {
  const localProj = {
    id: "p_active",
    groupId: "default",
    name: "Active Project",
    workDir: "C:\\Dev\\active",
    background: "",
    writeDirs: [],
    archived: false,
    createdAt: "2026-12-19T01:00:00Z",
    updatedAt: "2026-12-19T01:00:00Z",
  };
  const newTopic = {
    id: "r_new",
    projectId: "p_active",
    groupId: "default",
    title: "Fresh Topic",
    status: "active",
    chatId: "grp:default:proj:p_active:req:r_new",
    createdAt: "2026-12-19T01:10:00Z",
    updatedAt: "2026-12-19T01:10:00Z",
  };

  const mergedNoPeer = mergeSyncStates({
    localProjects: [localProj],
    localRequirements: [newTopic],
    localProjectPaths: {},
    deletedProjects: {},
    deletedRequirements: {},
    chatSystemPrompts: {},
    includeProjectBgByChat: {},
    shareGroupContextByChat: {},
    peerReplyPolicyByChat: {},
    remoteStates: [],
  });
  assert.equal(mergedNoPeer.requirements.length, 1);
  assert.equal(mergedNoPeer.requirements[0].id, "r_new");

  const mergedWithPeer = mergeSyncStates({
    localProjects: [localProj],
    localRequirements: [newTopic],
    localProjectPaths: {},
    deletedProjects: {},
    deletedRequirements: {},
    chatSystemPrompts: {},
    includeProjectBgByChat: {},
    shareGroupContextByChat: {},
    peerReplyPolicyByChat: {},
    remoteStates: [
      {
        schema: "moonstone.sync_state.v1",
        deviceId: "mac-peer01",
        updatedAt: "2026-12-19T01:09:00Z",
        projects: [{ ...localProj, workDir: "", writeDirs: [] }],
        requirements: [],
        deletedProjects: {},
        deletedRequirements: {},
      },
    ],
  });
  assert.equal(mergedWithPeer.requirements.length, 1);
  assert.equal(mergedWithPeer.requirements[0].id, "r_new");
});

test("workbench store only writes project/requirement tombstones in delete actions", () => {
  const src = fs.readFileSync(new URL("../src/stores/workbench.ts", import.meta.url), "utf8");
  const reqWrites = [...src.matchAll(/deletedRequirementTombstones\[[^\]]+\]\s*=/g)];
  const projWrites = [...src.matchAll(/deletedProjectTombstones\[[^\]]+\]\s*=/g)];
  assert.equal(
    reqWrites.length,
    2,
    `Expected exactly 2 deletedRequirementTombstones assignments (deleteRequirement + deleteProject), got ${reqWrites.length}`,
  );
  assert.equal(
    projWrites.length,
    1,
    `Expected exactly 1 deletedProjectTombstones assignment (deleteProject), got ${projWrites.length}`,
  );
});

test("BUG-26: sync sanitization and merge strip device-local regenerateRecipientId", () => {
  const localMsg = {
    id: "m_regen",
    chatId: "c1",
    botId: "bot_b",
    senderType: "bot",
    senderName: "BotB",
    text: "Regenerated reply",
    triggerMessageId: "u1",
    regenerateRecipientId: "bot_b",
    createdAt: "2026-12-19T03:00:00Z",
  };
  const sanitized = sanitizeMessageForSync(localMsg, [
    { id: "bot_b", name: "BotB", api: { provider: "openai", handle: "botb" } },
  ]);
  assert.equal(sanitized.regenerateRecipientId, undefined);

  const merged = mergeSyncMessages({
    messagesByChat: {},
    deletedMessageTombstones: {},
    bots: [{ id: "bot_b", name: "BotB", api: { provider: "openai", handle: "botb" } }],
    remoteOps: [
      {
        schema: "moonstone.sync_op.v1",
        opId: "op_regen",
        deviceId: "peer-1",
        createdAt: "2026-12-19T03:00:01Z",
        op: "upsert_message",
        targetId: "m_regen",
        message: { ...sanitized, regenerateRecipientId: "bot_b" },
      },
    ],
  });
  assert.equal(merged.messagesByChat.c1[0].regenerateRecipientId, undefined);
});

test("Dropbox and OneDrive sync directories always pin under moonstone while custom dirs stay intact", () => {
  assert.equal(normalizeCloudSyncDir("C:\\Users\\alice\\Dropbox"), "C:\\Users\\alice\\Dropbox\\moonstone");
  assert.equal(
    normalizeCloudSyncDir("C:\\Users\\alice\\Dropbox\\MoonstoneSync\\"),
    "C:\\Users\\alice\\Dropbox\\moonstone",
  );
  assert.equal(
    normalizeCloudSyncDir("D:\\OneDrive - Acme Corp\\Team\\Subfolder"),
    "D:\\OneDrive - Acme Corp\\moonstone",
  );
  assert.equal(
    normalizeCloudSyncDir("/Users/alice/Library/CloudStorage/OneDrive-Personal"),
    "/Users/alice/Library/CloudStorage/OneDrive-Personal/moonstone",
  );
  assert.equal(
    normalizeCloudSyncDir("/Users/alice/Library/CloudStorage/Dropbox-Work/MayflowerSync"),
    "/Users/alice/Library/CloudStorage/Dropbox-Work/moonstone",
  );
  assert.equal(normalizeCloudSyncDir("/Users/alice/Dropbox/moonstone"), "/Users/alice/Dropbox/moonstone");

  // Non-Dropbox/OneDrive custom paths and Windows OneDriveTemp cache are not hijacked
  assert.equal(normalizeCloudSyncDir("D:\\NAS\\CustomSync\\"), "D:\\NAS\\CustomSync");
  assert.equal(normalizeCloudSyncDir("D:\\OneDriveTemp\\scratch"), "D:\\OneDriveTemp\\scratch");
  assert.equal(normalizeCloudSyncDir("/tmp/moonstone-test-sync"), "/tmp/moonstone-test-sync");
});

test("BUG-01 & BUG-03: outbox survives encryption/write failures, blocks mid-sync plaintext leak, and deduplicates replay", async () => {
  const outbox = [
    {
      schema: "moonstone.sync_op.v1",
      opId: "op_1",
      deviceId: "local",
      createdAt: "2026-12-19T10:00:00Z",
      op: "upsert_message",
      targetId: "m_1",
      chatId: "c1",
      message: {
        id: "m_1",
        chatId: "c1",
        senderType: "user",
        senderName: "我",
        text: "First queued message",
        createdAt: "2026-12-19T10:00:00Z",
      },
    },
    {
      schema: "moonstone.sync_op.v1",
      opId: "op_2",
      deviceId: "local",
      createdAt: "2026-12-19T10:00:05Z",
      op: "upsert_message",
      targetId: "m_2",
      chatId: "c1",
      message: {
        id: "m_2",
        chatId: "c1",
        senderType: "user",
        senderName: "我",
        text: "Second queued message",
        createdAt: "2026-12-19T10:00:05Z",
      },
    },
  ];

  // BUG-03: E2EE enabled without passphrase must reject instead of writing plaintext
  await assert.rejects(
    () =>
      prepareSyncOutboxBatch(outbox, {
        deviceId: "win-device001",
        snapshotE2ee: true,
        isStillValid: () => true,
        passphrase: "",
      }),
    /禁止写入明文/,
  );
  assert.equal(outbox.length, 2);

  // BUG-03: Mid-sync config epoch flip (e.g. user enables E2EE while plaintext run is in flight) aborts write
  let epochValid = true;
  await assert.rejects(
    async () => {
      epochValid = false;
      await encodeSyncPayloadForWrite("{\"projects\":[]}", {
        snapshotE2ee: false,
        isStillValid: () => epochValid,
        passphrase: "",
      });
    },
    (err) => err instanceof SyncEpochAbortedError,
  );

  // BUG-01: Write failure leaves outbox untouched; newly added op_3 during flight is preserved after op_1/op_2 ack
  const prepared = await prepareSyncOutboxBatch(outbox, {
    deviceId: "win-device001",
    snapshotE2ee: true,
    isStillValid: () => true,
    passphrase: "correct-horse-battery-staple",
  });
  assert.equal(outbox.length, 2); // Not spliced before disk write succeeds!

  // Simulate new message op_3 arriving while disk write is in flight
  outbox.push({
    ...outbox[0],
    opId: "op_3",
    targetId: "m_3",
    message: { ...outbox[0].message, id: "m_3", text: "Arrived during write" },
  });

  // Simulate successful disk write -> acknowledge only prepared.sentOpIds
  acknowledgeSyncOutbox(outbox, prepared.sentOpIds);
  assert.deepEqual(
    outbox.map((o) => o.opId),
    ["op_3"],
  );

  // Duplicate opId replay in mergeSyncMessages is idempotent
  const merged = mergeSyncMessages({
    messagesByChat: {},
    deletedMessageTombstones: {},
    bots: [],
    remoteOps: [
      {
        schema: "moonstone.sync_op.v1",
        opId: "dup_op",
        deviceId: "mac-peer001",
        createdAt: "2026-12-19T10:01:00Z",
        op: "upsert_message",
        targetId: "m_dup",
        chatId: "c1",
        message: {
          id: "m_dup",
          chatId: "c1",
          senderType: "user",
          senderName: "我",
          text: "Original",
          createdAt: "2026-12-19T10:01:00Z",
        },
      },
      {
        schema: "moonstone.sync_op.v1",
        opId: "dup_op",
        deviceId: "mac-peer001",
        createdAt: "2026-12-19T10:02:00Z",
        op: "delete_message",
        targetId: "m_dup",
        deletedAt: "2026-12-19T10:02:00Z",
      },
    ],
  });
  assert.equal(merged.messagesByChat.c1.length, 1);
});

test("BUG-02: undecryptable remote ops hold file watermark and recover 100% after passphrase fix", async () => {
  const rightPass = "shared-vault-passphrase-123";
  const op1Plain = JSON.stringify({
    schema: "moonstone.sync_op.v1",
    opId: "op_plain_1",
    deviceId: "mac-peer001",
    createdAt: "2026-12-19T11:00:00Z",
    op: "upsert_message",
    targetId: "m_p1",
    chatId: "c1",
    message: { id: "m_p1", chatId: "c1", senderType: "user", senderName: "我", text: "Plain 1", createdAt: "2026-12-19T11:00:00Z" },
  });
  const op2Enc = await encryptSyncEnvelope(
    JSON.stringify({
      schema: "moonstone.sync_op.v1",
      opId: "op_enc_2",
      deviceId: "mac-peer001",
      createdAt: "2026-12-19T11:01:00Z",
      op: "upsert_message",
      targetId: "m_e2",
      chatId: "c1",
      message: { id: "m_e2", chatId: "c1", senderType: "user", senderName: "我", text: "Encrypted 2", createdAt: "2026-12-19T11:01:00Z" },
    }),
    rightPass,
  );
  const op3Enc = await encryptSyncEnvelope(
    JSON.stringify({
      schema: "moonstone.sync_op.v1",
      opId: "op_enc_3",
      deviceId: "mac-peer001",
      createdAt: "2026-12-19T11:02:00Z",
      op: "upsert_message",
      targetId: "m_e3",
      chatId: "c1",
      message: { id: "m_e3", chatId: "c1", senderType: "user", senderName: "我", text: "Encrypted 3", createdAt: "2026-12-19T11:02:00Z" },
    }),
    rightPass,
  );

  const wmKey = "mac-peer001/ops-2026-12.jsonl";
  const pull = {
    remoteOps: [op1Plain, op2Enc, op3Enc],
    remoteOpEntries: [
      { watermarkKey: wmKey, nextOffset: 100, rawLine: op1Plain },
      { watermarkKey: wmKey, nextOffset: 350, rawLine: op2Enc },
      { watermarkKey: wmKey, nextOffset: 600, rawLine: op3Enc },
    ],
    newWatermarks: { [wmKey]: 600 },
  };

  // Attempt 1: wrong passphrase -> Plain 1 is applied (offset 100), but Encrypted 2 & 3 hold watermark at 100!
  const wrongAttempt = await decodeRemoteOpsWithWatermarks({
    initialWatermarks: {},
    pull,
    passphrase: "wrong-passphrase-000",
  });
  assert.deepEqual(
    wrongAttempt.decodedOps.map((o) => o.opId),
    ["op_plain_1"],
  );
  assert.equal(wrongAttempt.confirmedWatermarks[wmKey], 100);
  assert.deepEqual(wrongAttempt.blockedFiles, [wmKey]);
  assert.ok(wrongAttempt.warnings.length > 0);

  // Attempt 2: user fixes passphrase -> pull resumes from offset 100 and recovers both Encrypted 2 & 3!
  const resumePull = {
    remoteOps: [op2Enc, op3Enc],
    remoteOpEntries: [
      { watermarkKey: wmKey, nextOffset: 350, rawLine: op2Enc },
      { watermarkKey: wmKey, nextOffset: 600, rawLine: op3Enc },
    ],
    newWatermarks: { [wmKey]: 600 },
  };
  const recovered = await decodeRemoteOpsWithWatermarks({
    initialWatermarks: wrongAttempt.confirmedWatermarks,
    pull: resumePull,
    passphrase: rightPass,
  });
  assert.deepEqual(
    recovered.decodedOps.map((o) => o.opId),
    ["op_enc_2", "op_enc_3"],
  );
  assert.equal(recovered.confirmedWatermarks[wmKey], 600);
  assert.deepEqual(recovered.blockedFiles, []);
});

test("BUG-06: switching sync directories isolates watermarks per sync space", () => {
  const initial = {
    enabled: true,
    syncDir: "C:\\Users\\alice\\Dropbox",
    deviceId: "win-local001",
    e2eeEnabled: false,
    devRoots: [],
    watermarks: { "mac-1/ops-2026-12.jsonl": 4096 },
  };
  // Updating devRoots in same Dropbox space keeps pinned dir and watermarks
  const sameSpace = resolveSyncConfigUpdate(initial, { devRoots: ["C:\\Dev"] });
  assert.equal(sameSpace.spaceChanged, false);
  assert.equal(sameSpace.next.syncDir, "C:\\Users\\alice\\Dropbox\\moonstone");
  assert.equal(sameSpace.next.watermarks["mac-1/ops-2026-12.jsonl"], 4096);

  // Switching to OneDrive pins to OneDrive\moonstone and starts with clean {} watermarks
  const switched = resolveSyncConfigUpdate(sameSpace.next, {
    syncDir: "C:\\Users\\alice\\OneDrive\\OldSubdir",
  });
  assert.equal(switched.spaceChanged, true);
  assert.equal(switched.next.syncDir, "C:\\Users\\alice\\OneDrive\\moonstone");
  assert.deepEqual(switched.next.watermarks, {});

  // Switching back to Dropbox restores Dropbox's previously saved watermarks
  const switchedBack = resolveSyncConfigUpdate(switched.next, {
    syncDir: "C:\\Users\\alice\\Dropbox\\moonstone",
  });
  assert.equal(switchedBack.spaceChanged, true);
  assert.equal(
    switchedBack.next.watermarks["mac-1/ops-2026-12.jsonl"],
    4096,
  );
  assert.notEqual(
    computeSyncSpaceKey("C:\\Users\\alice\\Dropbox"),
    computeSyncSpaceKey("C:\\Users\\alice\\OneDrive"),
  );
  // Windows drive and UNC paths are case-insensitive, while POSIX paths remain case-sensitive
  assert.equal(
    computeSyncSpaceKey("c:\\Users\\Alice\\Dropbox"),
    computeSyncSpaceKey("C:\\users\\alice\\dropbox\\moonstone"),
  );
  assert.equal(
    computeSyncSpaceKey("\\\\NAS\\Share\\SyncDir"),
    computeSyncSpaceKey("\\\\nas\\share\\syncdir\\"),
  );
  assert.notEqual(computeSyncSpaceKey("/data/A"), computeSyncSpaceKey("/data/a"));
});

test("scoped outboxes survive serialization, directory changes and 5001 pending operations", () => {
  const queues = new Map();
  const a = computeSyncSpaceKey("/data/A");
  const b = computeSyncSpaceKey("/data/a");
  for (let i = 0; i < 5001; i++) syncOutboxForSpace(queues, a).push({ opId: String(i) });
  const restored = new Map(Object.entries(JSON.parse(JSON.stringify(Object.fromEntries(queues)))));
  assert.deepEqual(syncOutboxForSpace(restored, b), []);
  const pending = syncOutboxForSpace(restored, a);
  assert.equal(pending.length, 5001);
  acknowledgeSyncOutbox(pending, pending.slice(0, 500).map((op) => op.opId));
  assert.equal(pending.length, 4501);
  assert.equal(pending[0].opId, "500");
});

test("cold delete, newer message protection and patch replay across pulls", () => {
  const createdAt = "2026-12-01T00:00:00Z";
  const updatedAt = "2026-12-02T00:00:00Z";
  const base = { chatId: "c", targetId: "m", createdAt };
  const message = { id: "m", chatId: "c", createdAt, text: "sample" };
  const del = { ...base, op: "delete_message", opId: "del", deletedAt: createdAt };
  const patch = { ...base, op: "patch_message", opId: "patch", patch: { updatedAt, excludeFromContext: true } };
  const add = { ...base, op: "upsert_message", opId: "add", message };
  const merge = (remoteOps, messagesByChat = {}) => mergeSyncMessages({
    remoteOps, messagesByChat, bots: [], deletedMessageTombstones: {},
  });
  assert.deepEqual(merge([del]).deletedIdsByChat, { c: ["m"] });
  // P-02 / BUG-04: Deletion tombstones unconditionally win over offline edits (Delete-Wins)
  assert.deepEqual(merge([del], { c: [{ ...message, updatedAt }] }).deletedIdsByChat, { c: ["m"] });
  const waiting = merge([patch]).deferredPatches;
  assert.deepEqual(waiting, [patch]);
  const retry = merge([...JSON.parse(JSON.stringify(waiting)), add]);
  assert.equal(retry.upsertedMessages[0].excludeFromContext, true);
  assert.deepEqual(retry.deferredPatches, []);
  assert.equal(merge([patch], { c: [message] }).upsertedMessages[0].excludeFromContext, true);
});

test("independent message fields converge after offline edits, reload and full replay", () => {
  const createdAt = "2026-01-01T10:00:00Z";
  const base = { id: "m", chatId: "c", createdAt, pinned: false, excludeFromContext: false };
  const a = { updatedAt: "2026-01-01T10:01:00Z", excludeFromContext: true, summary: "edited" };
  const b = { updatedAt: "2026-01-01T10:02:00Z", pinned: true, useAsContextAnchor: true };
  const receive = (msg, patch, opId) => mergeSyncMessages({
    bots: [], messagesByChat: { c: [structuredClone(msg)] }, deletedMessageTombstones: {},
    remoteOps: [{ op: "patch_message", targetId: "m", chatId: "c", opId, patch }],
  }).messagesByChat.c[0];
  const first = receive(applySyncPatch(base, a, "a"), b, "b");
  const second = receive(applySyncPatch(base, b, "b"), a, "a");
  assert.deepEqual(first, second);
  assert.equal(first.updatedAt, b.updatedAt);
  assert.equal(first.summary, "edited");
  assert.ok(first.pinned && first.excludeFromContext && first.useAsContextAnchor);
  assert.deepEqual(receive(first, { updatedAt: a.updatedAt, pinned: false }, "z"), first);
  const replay = mergeSyncMessages({
    bots: [], messagesByChat: { c: [second] }, deletedMessageTombstones: {},
    remoteOps: [{ op: "upsert_message", opId: "r", message: { ...base, updatedAt: b.updatedAt } }],
  }).messagesByChat.c[0];
  assert.ok(replay.pinned && replay.excludeFromContext);
  assert.equal(replay.summary, "edited");
});

test("same-field ties use operation ID independently of arrival order", () => {
  const msg = { createdAt: "2026-01-01T00:00:00Z" };
  const updatedAt = "2026-01-01T00:01:00Z";
  const pin = (m) => applySyncPatch(m, { updatedAt, pinned: true }, "b");
  const unpin = (m) => applySyncPatch(m, { updatedAt, pinned: false }, "a");
  assert.deepEqual(pin(unpin(msg)), unpin(pin(msg)));
  assert.equal(unpin(pin(msg)).pinned, true);
});

test("pending SQLite writes retain the original space and enabled flag", async () => {
  const src = fs.readFileSync(new URL("../src/stores/workbench.ts", import.meta.url), "utf8");
  const section = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));
  const body = section("async function appendAndPersistMessage", "async function resetActiveDmSession")
    + section("function captureSyncSpace", "function scheduleSyncPush");
  const syncConfig = { value: { enabled: true, syncDir: "/A" } };
  const syncOutboxes = new Map();
  const writes = [];
  const env = {
    syncConfig, syncOutboxes, computeSyncSpaceKey, syncOutboxForSpace, sanitizeMessageForSync,
    messagesByChat: { c: [] }, bots: { value: [] }, botRuntime: {}, createId: () => "id",
    buildBotHandleLookup: () => ({ handleByBotId: {} }), scheduleSyncPush: () => {},
    persistMessage: async (_, ops) => { writes.push(ops); return true; },
  };
  const append = new Function(...Object.keys(env), stripTypeScriptTypes(body) + ";return appendAndPersistMessage")(...Object.values(env));
  const pending = append({ id: "m", chatId: "c" });
  syncConfig.value.syncDir = "/B";
  await pending;
  assert.equal(writes[0][0].spaceKey, "/A");
  assert.equal(syncOutboxes.get("/A")[0].targetId, "m");
  syncConfig.value.enabled = false;
  const disabled = append({ id: "n", chatId: "c" });
  syncConfig.value.enabled = true;
  await disabled;
  assert.deepEqual(writes[1], []);
  assert.equal(syncOutboxes.has("/B"), false);
});

test("journal owns new operations and stale snapshots cannot redirect them", async () => {
  const src = fs.readFileSync(new URL("../src/stores/workbench.ts", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("async function restoreSyncOutboxes"), src.indexOf("function captureSyncSpace"));
  const op = { opId: "new", op: "delete_message", targetId: "m", deletedAt: "2026-01-01T00:00:00Z" };
  const old = { opId: "old" };
  const journal = [{ spaceKey: "/A", op }];
  const env = {
    computeSyncSpaceKey, syncOutboxForSpace, syncOutboxes: new Map(), legacyOutboxes: new Map(),
    deletedMessageTombstones: {}, loadSyncJournal: async () => journal,
  };
  const restore = new Function(...Object.keys(env), stripTypeScriptTypes(body) + ";return restoreSyncOutboxes")(...Object.values(env));
  await restore({ "/B": [op], "/A": [old] });
  assert.deepEqual(env.syncOutboxes.get("/A"), [old, op]);
  assert.equal(env.syncOutboxes.has("/B"), false);
  assert.equal(env.deletedMessageTombstones.m, op.deletedAt);
  const snapshot = Object.fromEntries(env.legacyOutboxes);
  assert.deepEqual(snapshot, { "/A": [old] });
  journal.length = 0;
  await restore(snapshot);
  assert.deepEqual(env.syncOutboxes.get("/A"), [old]);
});

test("P1-01: detectRemoteEncryptionRequirement identifies encrypted spaces and blocks plaintext upload", async () => {
  const plainPull = {
    peerStates: [{ deviceId: "mac-a", payload: JSON.stringify({ projects: [], requirements: [] }) }],
    remoteOps: [],
    remoteOpEntries: [],
  };
  assert.equal(detectRemoteEncryptionRequirement(plainPull), false);

  const encState = await encryptSyncEnvelope(JSON.stringify({ projects: [], requirements: [] }), "pw-a");
  assert.equal(
    detectRemoteEncryptionRequirement({
      peerStates: [{ deviceId: "mac-a", payload: encState }],
      remoteOps: [],
      remoteOpEntries: [],
    }),
    true,
  );

  const encOp = await encryptSyncEnvelope(JSON.stringify({ schema: "moonstone.sync_op.v1", op: "delete_message" }), "pw-a");
  assert.equal(
    detectRemoteEncryptionRequirement({
      peerStates: [],
      remoteOps: [],
      remoteOpEntries: [{ watermarkKey: "mac-a/ops-2026-12.jsonl", nextOffset: 100, rawLine: encOp }],
    }),
    true,
  );

  const wbSrc = fs.readFileSync(new URL("../src/stores/workbench.ts", import.meta.url), "utf8");
  assert.match(wbSrc, /const uploadGuard = shouldPausePlaintextUpload\(/);
  assert.match(wbSrc, /if \(uploadGuard\.blocked\)/);

  // Round-5 P1-03: fail-closed on manifest e2eeRequired, unreadable remote, and remembered space E2EE
  assert.equal(
    shouldPausePlaintextUpload({
      pull: { peerStates: [], remoteOps: [], remoteOpEntries: [], e2eeRequired: true },
      snapshotE2ee: false,
      passphrase: "",
      spaceE2eeRequired: false,
    }).blocked,
    true,
  );
  assert.equal(
    shouldPausePlaintextUpload({
      pull: { peerStates: [], remoteOps: [], remoteOpEntries: [], hasUnreadableRemote: true },
      snapshotE2ee: false,
      passphrase: "",
      spaceE2eeRequired: false,
    }).blocked,
    true,
  );
  assert.equal(
    shouldPausePlaintextUpload({
      pull: plainPull,
      snapshotE2ee: false,
      passphrase: "",
      spaceE2eeRequired: true,
    }).blocked,
    true,
  );
  assert.equal(
    shouldPausePlaintextUpload({
      pull: plainPull,
      snapshotE2ee: false,
      passphrase: "",
      spaceE2eeRequired: false,
    }).blocked,
    false,
  );
});

test("P1-02: cross-device clock skew never drops deferred patches when base message arrives", () => {
  const msg = {
    id: "m_skew",
    chatId: "chat_skew",
    sender: "user",
    senderName: "Me",
    text: "hello",
    createdAt: "2026-12-20T10:02:00.000Z",
    seqId: 1,
  };
  // Patch created on a peer whose clock is 1 minute behind (10:01 < 10:02)
  const skewedPatch = {
    schema: "moonstone.sync_op.v1",
    opId: "op_patch_skew",
    deviceId: "mac-b",
    createdAt: "2026-12-20T10:01:00.000Z",
    op: "patch_message",
    chatId: "chat_skew",
    targetId: "m_skew",
    patch: { updatedAt: "2026-12-20T10:01:00.000Z", excludeFromContext: true },
  };
  const baseUpsert = {
    schema: "moonstone.sync_op.v1",
    opId: "op_upsert_skew",
    deviceId: "win-a",
    createdAt: "2026-12-20T10:02:00.000Z",
    op: "upsert_message",
    chatId: "chat_skew",
    targetId: "m_skew",
    message: msg,
  };

  // Sync 1: only patch arrives -> stays deferred
  const first = mergeSyncMessages({
    messagesByChat: {},
    remoteOps: [skewedPatch],
    deletedMessageTombstones: {},
    bots: [],
  });
  assert.equal(first.deferredPatches.length, 1);

  // Sync 2: base message arrives alongside deferred patch -> patch MUST be applied, NOT dropped
  const second = mergeSyncMessages({
    messagesByChat: first.messagesByChat,
    remoteOps: [...first.deferredPatches, baseUpsert],
    deletedMessageTombstones: first.deletedMessageTombstones,
    bots: [],
  });
  assert.equal(second.deferredPatches.length, 0);
  assert.equal(second.messagesByChat.chat_skew[0].excludeFromContext, true);
  assert.equal(second.upsertedMessages[0].excludeFromContext, true);
});

test("P1-03: reconcileConcurrentMessageUpdate preserves local edits made during async SQLite persistence", () => {
  const base = {
    id: "m_conc",
    chatId: "chat_conc",
    sender: "bot",
    senderName: "Bot",
    text: "answer",
    createdAt: "2026-12-20T10:00:00.000Z",
    seqId: 1,
  };
  // Remote merge computed at T2 (pinned=true)
  const remoteMerged = applySyncPatch(base, { updatedAt: "2026-12-20T10:01:00.000Z", pinned: true }, "op_remote_pin");
  // Local user edit applied at T4 while SQLite write was awaiting (excludeFromContext=true)
  const liveLocal = applySyncPatch(base, { updatedAt: "2026-12-20T10:02:00.000Z", excludeFromContext: true }, "op_local_excl");

  const reconciled = reconcileConcurrentMessageUpdate(liveLocal, remoteMerged);
  assert.equal(reconciled.pinned, true);
  assert.equal(reconciled.excludeFromContext, true);
  assert.equal(reconciled.updatedAt, "2026-12-20T10:02:00.000Z");

  // Round-5 P1-02: concurrent local deletion tombstone suppresses stale merged row resurrection
  const deletedTombstones = { m_conc: "2026-12-20T10:03:00.000Z" };
  assert.equal(isSuppressedByDeletionTombstone(remoteMerged, deletedTombstones), true);
  assert.equal(isSuppressedByDeletionTombstone(reconciled, deletedTombstones), true);
  assert.equal(isSuppressedByDeletionTombstone(remoteMerged, { m_conc: "2026-12-20T09:59:00.000Z" }), true);
  assert.equal(isSuppressedByDeletionTombstone(remoteMerged, {}), false);

  const wbSrc = fs.readFileSync(new URL("../src/stores/workbench.ts", import.meta.url), "utf8");
  assert.match(wbSrc, /if \(isSuppressedByDeletionTombstone\(candidate, deletedMessageTombstones\)\) \{\s*await deletePersistedMessagesByIds/);
  assert.match(wbSrc, /!isSuppressedByDeletionTombstone\(nextRow, deletedMessageTombstones\)/);
});

test("P2-01: rotated E2EE key epoch writes separate ops file so new devices are not blocked by old passphrase logs", async () => {
  assert.equal(buildSyncOpsFileName("2026-12"), "ops-2026-12.jsonl");
  assert.equal(buildSyncOpsFileName("2026-12", 0), "ops-2026-12.jsonl");
  assert.equal(buildSyncOpsFileName("2026-12", 1), "ops-2026-12-k1.jsonl");
  assert.equal(buildSyncOpsFileName("2026-12", 3), "ops-2026-12-k3.jsonl");

  const oldOp = {
    schema: "moonstone.sync_op.v1",
    opId: "op_old_key",
    deviceId: "mac-a",
    createdAt: "2026-12-20T09:00:00.000Z",
    op: "delete_message",
    targetId: "m_old",
  };
  const newOp = {
    schema: "moonstone.sync_op.v1",
    opId: "op_new_key",
    deviceId: "mac-a",
    createdAt: "2026-12-20T10:00:00.000Z",
    op: "delete_message",
    targetId: "m_new",
  };
  const oldLine = await encryptSyncEnvelope(JSON.stringify(oldOp), "old-passphrase");
  const newLine = await encryptSyncEnvelope(JSON.stringify(newOp), "new-passphrase");

  const oldFileKey = `mac-a/${buildSyncOpsFileName("2026-12", 0)}`;
  const newFileKey = `mac-a/${buildSyncOpsFileName("2026-12", 1)}`;

  const decoded = await decodeRemoteOpsWithWatermarks({
    initialWatermarks: {},
    passphrase: "new-passphrase",
    pull: {
      remoteOps: [oldLine, newLine],
      remoteOpEntries: [
        { watermarkKey: oldFileKey, nextOffset: oldLine.length + 1, rawLine: oldLine },
        { watermarkKey: newFileKey, nextOffset: newLine.length + 1, rawLine: newLine },
      ],
      newWatermarks: {
        [oldFileKey]: oldLine.length + 1,
        [newFileKey]: newLine.length + 1,
      },
    },
  });

  // Old passphrase file is blocked without losing its watermark, while new key-epoch file succeeds!
  assert.deepEqual(decoded.blockedFiles, [oldFileKey]);
  assert.equal(decoded.confirmedWatermarks[oldFileKey], undefined);
  assert.equal(decoded.confirmedWatermarks[newFileKey], newLine.length + 1);
  assert.equal(decoded.decodedOps.length, 1);
  assert.equal(decoded.decodedOps[0].opId, "op_new_key");

  // Round-5 P1-01 & P2-01: first-time E2EE keeps epoch 0 (v0.9.9 compatible), rotation increments,
  // and restart restore preserves e2eeKeyEpoch without falling back or reusing old segments.
  const epochFirst = nextE2eeKeyEpochOnPassphraseSave(undefined, false);
  assert.equal(epochFirst, 0);
  assert.equal(buildSyncOpsFileName("2026-12", epochFirst), "ops-2026-12.jsonl");

  const epochRotated1 = nextE2eeKeyEpochOnPassphraseSave(epochFirst, true);
  assert.equal(epochRotated1, 1);
  assert.equal(buildSyncOpsFileName("2026-12", epochRotated1), "ops-2026-12-k1.jsonl");

  // Simulated restart restore preserves epoch=1, and rotating again moves to k2 (never reuses k1)
  const restoredEpoch = normalizeE2eeKeyEpoch(epochRotated1);
  assert.equal(restoredEpoch, 1);
  assert.equal(buildSyncOpsFileName("2026-12", restoredEpoch), "ops-2026-12-k1.jsonl");
  const epochRotated2 = nextE2eeKeyEpochOnPassphraseSave(restoredEpoch, true);
  assert.equal(epochRotated2, 2);
  assert.equal(buildSyncOpsFileName("2026-12", epochRotated2), "ops-2026-12-k2.jsonl");

  const wbSrc = fs.readFileSync(new URL("../src/stores/workbench.ts", import.meta.url), "utf8");
  assert.match(wbSrc, /e2eeKeyEpoch:\s*normalizeE2eeKeyEpoch\(loaded\.syncConfig\.e2eeKeyEpoch\)/);
  assert.match(wbSrc, /e2eeRequiredByDir:/);
});
