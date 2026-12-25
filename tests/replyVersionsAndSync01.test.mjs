import test from "node:test";
import assert from "node:assert/strict";
import {
  appendReplyVersion,
  computeUndoAdoptionPreview,
  evaluateTurnAdoption,
  findMatchingReplyVersion,
  getActiveVersion,
  getMessageVersions,
  getViewingVersion,
  legacyVersionIdForMessage,
  mergeReplyVersionsUnion,
  reconcileMessagesWithTurnAdoptions,
  remapForkedMessagesWithVersions,
  setActiveReplyVersion,
} from "../src/services/replyVersions.ts";
import {
  mergeSyncMessages,
  mergeTurnAdoptionsMaps,
} from "../src/services/syncEngine.ts";

function makeBotMsg(id, overrides = {}) {
  return {
    id,
    chatId: "req:c1",
    botId: "b1",
    botHandle: "bot1",
    senderType: "bot",
    senderName: "Bot One",
    text: "initial answer",
    modelName: "gpt-5",
    triggerMessageId: "u1",
    createdAt: "2026-12-25T10:00:00.000Z",
    ...overrides,
  };
}

test("UX-05: legacy single-version message uses stable ID, regenerate appends without replacing adopted version", () => {
  const legacy = makeBotMsg("m1");
  const v1List = getMessageVersions(legacy);
  assert.equal(v1List.length, 1);
  assert.equal(v1List[0].versionId, legacyVersionIdForMessage("m1"));
  // Repeated loads never synthesize duplicate versions (P-07 / P-08)
  assert.equal(getMessageVersions(legacy)[0].versionId, v1List[0].versionId);

  // Normal regenerate sets new version active
  const { updated: afterRegen } = appendReplyVersion(legacy, {
    versionId: "ver_2",
    botId: "b2",
    botHandle: "bot2",
    senderName: "Bot Two",
    text: "second answer from Bot Two",
    modelName: "claude-4",
    createdAt: "2026-12-25T10:01:00.000Z",
  });
  assert.equal(getMessageVersions(afterRegen).length, 2);
  assert.equal(getActiveVersion(afterRegen).versionId, "ver_2");
  assert.equal(afterRegen.text, "second answer from Bot Two");

  // Adopted reply regenerate preserves active adopted version while appending history
  const { updated: afterAdoptedRegen } = appendReplyVersion(
    afterRegen,
    {
      versionId: "ver_3",
      botId: "b1",
      botHandle: "bot1",
      senderName: "Bot One",
      text: "third draft while adopted",
      modelName: "gpt-5",
      createdAt: "2026-12-25T10:02:00.000Z",
    },
    { preserveActiveBecauseAdopted: true },
  );
  assert.equal(getMessageVersions(afterAdoptedRegen).length, 3);
  assert.equal(getActiveVersion(afterAdoptedRegen).versionId, "ver_2");
  assert.equal(afterAdoptedRegen.text, "second answer from Bot Two");

  // Viewing historical version does not alter active version
  const viewing = getViewingVersion(afterAdoptedRegen, "ver_3");
  assert.equal(viewing.index, 2);
  assert.equal(viewing.total, 3);
  assert.equal(viewing.isActive, false);
  assert.equal(getActiveVersion(afterAdoptedRegen).versionId, "ver_2");

  // Explicitly setting active version switches top-level projected text
  const switched = setActiveReplyVersion(afterAdoptedRegen, "ver_3");
  assert.ok(switched);
  assert.equal(switched.activeVersionId, "ver_3");
  assert.equal(switched.text, "third draft while adopted");
});

test("UX-03 & P-01: undo adoption restores auto-excluded peers while preserving pre-existing and post-adoption manual exclusions", () => {
  const m1 = makeBotMsg("m1", { senderName: "Alpha", excludeFromContext: false, manualExcludeFromContext: false });
  const m2 = makeBotMsg("m2", { senderName: "Beta", excludeFromContext: true, manualExcludeFromContext: false });
  const m3 = makeBotMsg("m3", { senderName: "Gamma", excludeFromContext: true, manualExcludeFromContext: true });

  const adoptRec = {
    turnKey: "u1",
    action: "adopt",
    adoptedMessageId: "m1",
    adoptedVersionId: legacyVersionIdForMessage("m1"),
    autoExcludedIds: ["m2", "m3"],
    updatedAt: "2026-12-25T10:05:00.000Z",
    opId: "adopt_1",
  };

  // Preview shows m2 will restore, m3 stays manually excluded
  const preview = computeUndoAdoptionPreview([m1, m2, m3], adoptRec);
  assert.equal(preview.length, 2);
  assert.equal(preview.find((p) => p.messageId === "m2")?.willRestore, true);
  assert.equal(preview.find((p) => p.messageId === "m3")?.willRestore, false);
  assert.equal(preview.find((p) => p.messageId === "m3")?.keptExcludedManually, true);

  // Undo reconciliation restores m2 but keeps m3 excluded
  const undoRec = {
    ...adoptRec,
    action: "undo",
    updatedAt: "2026-12-25T10:06:00.000Z",
    opId: "adopt_2",
  };
  const { messages: afterUndo, resolutions } = reconcileMessagesWithTurnAdoptions(
    [m1, m2, m3],
    { u1: undoRec },
  );
  assert.equal(resolutions.u1.status, "undone");
  assert.equal(afterUndo.find((m) => m.id === "m2")?.excludeFromContext, false);
  assert.equal(afterUndo.find((m) => m.id === "m3")?.excludeFromContext, true);
});

test("R-13 (P-01): concurrent offline regenerations & competing adoptions converge identically regardless of replay order", () => {
  const base = makeBotMsg("m1", { text: "v1" });
  const { updated: devAMsg } = appendReplyVersion(base, {
    versionId: "ver_A",
    senderName: "Bot A",
    text: "answer A",
    createdAt: "2026-12-25T10:01:00.000Z",
  });
  const { updated: devBMsg } = appendReplyVersion(base, {
    versionId: "ver_B",
    senderName: "Bot B",
    text: "answer B",
    createdAt: "2026-12-25T10:02:00.000Z",
  });

  // Version union is identical in both orders and preserves all 3 versions without duplication
  const mergedAB = mergeReplyVersionsUnion(devAMsg, devBMsg);
  const mergedBA = mergeReplyVersionsUnion(devBMsg, devAMsg);
  assert.deepEqual(
    getMessageVersions(mergedAB).map((v) => v.versionId),
    getMessageVersions(mergedBA).map((v) => v.versionId),
  );
  assert.equal(getMessageVersions(mergedAB).length, 3);

  // Competing adoptions converge deterministically regardless of merge order
  const adoptA = {
    "req:c1": {
      u1: {
        turnKey: "u1",
        action: "adopt",
        adoptedMessageId: "m1",
        adoptedVersionId: "ver_A",
        autoExcludedIds: ["m2"],
        updatedAt: "2026-12-25T10:03:00.000Z",
        opId: "op_A",
      },
    },
  };
  const adoptB = {
    "req:c1": {
      u1: {
        turnKey: "u1",
        action: "adopt",
        adoptedMessageId: "m2",
        adoptedVersionId: legacyVersionIdForMessage("m2"),
        autoExcludedIds: ["m1"],
        updatedAt: "2026-12-25T10:03:00.000Z",
        opId: "op_B",
      },
    },
  };
  const mapAB = mergeTurnAdoptionsMaps(adoptA, adoptB);
  const mapBA = mergeTurnAdoptionsMaps(adoptB, adoptA);
  assert.deepEqual(mapAB, mapBA);
  assert.equal(mapAB["req:c1"].u1.adoptedMessageId, "m2");

  // Adoption arriving before target version reports waiting_sync instead of substituting another version
  const waiting = evaluateTurnAdoption([base], {
    turnKey: "u1",
    action: "adopt",
    adoptedMessageId: "m1",
    adoptedVersionId: "ver_not_arrived_yet",
    autoExcludedIds: ["m2"],
    updatedAt: "2026-12-25T10:04:00.000Z",
    opId: "op_wait",
  });
  assert.equal(waiting.status, "waiting_sync");
});

test("R-14 (P-02): deletion tombstone prevents offline regeneration from resurrecting deleted reply and clears adoption", () => {
  const base = makeBotMsg("m1", { text: "original" });
  const { updated: offlineRegen } = appendReplyVersion(base, {
    versionId: "ver_offline",
    senderName: "Bot One",
    text: "offline regen after remote delete",
    createdAt: "2026-12-25T10:10:00.000Z",
  });

  const merged = mergeSyncMessages({
    messagesByChat: { "req:c1": [base] },
    deletedMessageTombstones: {},
    bots: [],
    remoteOps: [
      {
        schema: "moonstone.sync_op.v1",
        opId: "del_1",
        deviceId: "dev_A",
        createdAt: "2026-12-25T10:05:00.000Z",
        op: "delete_message",
        targetId: "m1",
        chatId: "req:c1",
        deletedAt: "2026-12-25T10:05:00.000Z",
      },
      {
        schema: "moonstone.sync_op.v1",
        opId: "ups_offline",
        deviceId: "dev_B",
        createdAt: "2026-12-25T10:10:00.000Z",
        op: "upsert_message",
        targetId: "m1",
        chatId: "req:c1",
        message: offlineRegen,
      },
    ],
  });

  assert.equal(merged.messagesByChat["req:c1"].length, 0);
  assert.ok(merged.deletedMessageTombstones["m1"]);

  const res = evaluateTurnAdoption(
    [],
    {
      turnKey: "u1",
      action: "adopt",
      adoptedMessageId: "m1",
      adoptedVersionId: "ver_offline",
      autoExcludedIds: ["m2"],
      updatedAt: "2026-12-25T10:04:00.000Z",
      opId: "op_1",
    },
    merged.deletedMessageTombstones,
  );
  assert.equal(res.status, "deleted");
});

test("R-15 (P-07): legacy client pinning a multi-version message preserves full version chain on replay", () => {
  const base = makeBotMsg("m1", { text: "v1" });
  const { updated: multiVer } = appendReplyVersion(base, {
    versionId: "ver_2",
    senderName: "Bot One",
    text: "v2",
    createdAt: "2026-12-25T10:01:00.000Z",
  });

  // Legacy client sends back an upsert without replyVersions/activeVersionId, only setting pinned: true
  const legacyUpsert = {
    id: "m1",
    chatId: "req:c1",
    botId: "b1",
    botHandle: "bot1",
    senderType: "bot",
    senderName: "Bot One",
    text: "v2",
    pinned: true,
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:05:00.000Z",
  };

  const merged = mergeSyncMessages({
    messagesByChat: { "req:c1": [multiVer] },
    deletedMessageTombstones: {},
    bots: [],
    remoteOps: [
      {
        schema: "moonstone.sync_op.v1",
        opId: "legacy_pin",
        deviceId: "old_v112",
        createdAt: "2026-12-25T10:05:00.000Z",
        op: "upsert_message",
        targetId: "m1",
        chatId: "req:c1",
        message: legacyUpsert,
      },
    ],
  });

  const finalMsg = merged.messagesByChat["req:c1"][0];
  assert.equal(finalMsg.pinned, true);
  assert.equal(getMessageVersions(finalMsg).length, 2);
  assert.equal(finalMsg.activeVersionId, "ver_2");
});

test("R-39 (UX-05): keyword matching only a historical version locates that version without changing active or exclusion", () => {
  const base = makeBotMsg("m1", { text: "unique_historical_token in v1" });
  const { updated } = appendReplyVersion(base, {
    versionId: "ver_2",
    senderName: "Bot One",
    text: "brand new active text without that keyword",
    createdAt: "2026-12-25T10:01:00.000Z",
  });

  const hit = findMatchingReplyVersion(updated, "unique_historical_token");
  assert.ok(hit);
  assert.equal(hit.isHistorical, true);
  assert.equal(hit.versionId, legacyVersionIdForMessage("m1"));
  assert.equal(hit.versionIndex, 0);
  // Active version remains ver_2
  assert.equal(getActiveVersion(updated).versionId, "ver_2");
});

test("R-06: fork/import remaps multi-version chains and marks missing quoted sources as sourceDeleted", () => {
  const base = makeBotMsg("m1", {
    text: "v1",
    replyTo: {
      messageId: "missing_origin",
      senderName: "User",
      excerpt: "deleted or outside fork",
    },
  });
  const { updated: multi } = appendReplyVersion(base, {
    versionId: "ver_2",
    senderName: "Bot One",
    text: "v2",
    createdAt: "2026-12-25T10:01:00.000Z",
  });

  const idMap = new Map([["m1", "m1_forked"]]);
  const remapped = remapForkedMessagesWithVersions([multi], idMap);
  assert.equal(remapped.length, 1);
  assert.equal(remapped[0].id, "m1_forked");
  assert.equal(remapped[0].replyVersions?.length, 2);
  assert.equal(remapped[0].replyVersions?.[0].versionId, legacyVersionIdForMessage("m1_forked"));
  assert.equal(remapped[0].replyTo?.sourceDeleted, true);
});
