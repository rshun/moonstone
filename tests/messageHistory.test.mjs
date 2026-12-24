import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";
import { createPinia, setActivePinia } from "pinia";
import {
  applyLiveUpsertToWindow,
  buildOutlineFromStoredDtos,
  buildWindowStateFromPage,
  INITIAL_CHAT_WINDOW_LIMIT,
  locateInMemoryStoredWindow,
  mergeLocatedPageIntoWindow,
  mergeNewerPageIntoWindow,
  mergeOlderPageIntoWindow,
  parseStoredMessagePage,
  queryInMemoryStoredPage,
  readCompleteChatHistoryWithPager,
  resolveSameTurnPeerReplyIds,
} from "../src/services/messageHistory.ts";
import {
  buildSameTimestampCrossPageSample,
  buildSyntheticTopicHistory,
  toStoredMessageDtos,
} from "./helpers/historyFixtures.mjs";

test("BASE-01 & PERF-10: 500/501, 2000/2001, and 10,000-message topics open latest window first and paginate backward losslessly", async () => {
  for (const totalCount of [499, 500, 501, 1999, 2000, 2001, 10_000]) {
    const msgs = buildSyntheticTopicHistory({
      chatId: `req:grp:proj:t_${totalCount}`,
      totalCount,
      anchorAtIndex: totalCount >= 60 ? 50 : 0,
      pinnedIndices: [1, Math.max(1, Math.floor(totalCount / 2))],
    });
    const rows = toStoredMessageDtos(msgs);

    // 1. Opening topic fetches at most INITIAL_CHAT_WINDOW_LIMIT (500) latest messages
    const firstPage = parseStoredMessagePage(
      queryInMemoryStoredPage(rows, { mode: "latest", limit: INITIAL_CHAT_WINDOW_LIMIT }),
    );
    const expectedFirstLen = Math.min(totalCount, INITIAL_CHAT_WINDOW_LIMIT);
    assert.equal(firstPage.messages.length, expectedFirstLen);
    assert.equal(
      firstPage.messages[firstPage.messages.length - 1].id,
      `msg_${String(totalCount).padStart(5, "0")}`,
      `latest message must be visible for count=${totalCount}`,
    );
    assert.equal(firstPage.hasMoreBefore, totalCount > INITIAL_CHAT_WINDOW_LIMIT);
    assert.equal(firstPage.hasMoreAfter, false);

    // 2. Walk backward page-by-page to message #1
    let windowMsgs = firstPage.messages;
    let windowState = buildWindowStateFromPage(firstPage);
    while (windowState.hasMoreBefore) {
      const older = parseStoredMessagePage(
        queryInMemoryStoredPage(rows, {
          mode: "before",
          limit: 500,
          cursor: windowState.oldestCursor,
        }),
      );
      const merged = mergeOlderPageIntoWindow(windowMsgs, windowState, older);
      assert.ok(merged.addedCount > 0);
      windowMsgs = merged.messages;
      windowState = merged.state;
    }
    assert.equal(windowMsgs.length, totalCount);
    assert.equal(windowMsgs[0].id, "msg_00001");
    assert.equal(
      windowMsgs[windowMsgs.length - 1].id,
      `msg_${String(totalCount).padStart(5, "0")}`,
    );

    // 3. Complete read with fixed upperBound snapshot ignores concurrent post-start writes
    const mutableRows = [...rows];
    let injectedConcurrent = false;
    const complete = await readCompleteChatHistoryWithPager(
      `req:grp:proj:t_${totalCount}`,
      async (_cid, params) => {
        const res = parseStoredMessagePage(queryInMemoryStoredPage(mutableRows, params));
        if (!injectedConcurrent && params?.mode === "earliest") {
          injectedConcurrent = true;
          mutableRows.push(
            ...toStoredMessageDtos([
              {
                id: "msg_99999_concurrent",
                chatId: `req:grp:proj:t_${totalCount}`,
                senderType: "user",
                senderName: "You",
                text: "Concurrent write after snapshot boundary",
                createdAt: "2099-01-01T00:00:00.000Z",
              },
            ]),
          );
        }
        return res;
      },
      500,
    );
    assert.equal(complete.messages.length, totalCount);
    assert.ok(!complete.messages.some((m) => m.id === "msg_99999_concurrent"));
  }
});

test("R-25: identical-timestamp cross-page pagination is deterministic and free of duplicates or omissions", () => {
  const { canonical, shuffledForInsertion } = buildSameTimestampCrossPageSample({
    sameTimestampCount: 25,
  });
  const shuffledRows = toStoredMessageDtos(shuffledForInsertion);
  const expectedIds = canonical.map((m) => m.id);

  // Backward pagination across 4 pages of size 7
  const first = parseStoredMessagePage(
    queryInMemoryStoredPage(shuffledRows, { mode: "latest", limit: 7 }),
  );
  let winMsgs = first.messages;
  let winState = buildWindowStateFromPage(first);
  while (winState.hasMoreBefore) {
    const older = parseStoredMessagePage(
      queryInMemoryStoredPage(shuffledRows, {
        mode: "before",
        limit: 7,
        cursor: winState.oldestCursor,
      }),
    );
    const merged = mergeOlderPageIntoWindow(winMsgs, winState, older);
    winMsgs = merged.messages;
    winState = merged.state;
  }
  assert.deepEqual(
    winMsgs.map((m) => m.id),
    expectedIds,
  );

  // Forward pagination across 4 pages of size 7
  const earliest = parseStoredMessagePage(
    queryInMemoryStoredPage(shuffledRows, { mode: "earliest", limit: 7 }),
  );
  let fwdMsgs = earliest.messages;
  let fwdState = buildWindowStateFromPage(earliest);
  while (fwdState.hasMoreAfter) {
    const newer = parseStoredMessagePage(
      queryInMemoryStoredPage(shuffledRows, {
        mode: "after",
        limit: 7,
        cursor: fwdState.newestCursor,
      }),
    );
    const merged = mergeNewerPageIntoWindow(fwdMsgs, fwdState, newer);
    fwdMsgs = merged.messages;
    fwdState = merged.state;
  }
  assert.deepEqual(
    fwdMsgs.map((m) => m.id),
    expectedIds,
  );
});

test("BASE-01: locate window, outline index, live-window gap protection, and corrupted JSON degradation tracking", async () => {
  const msgs = buildSyntheticTopicHistory({
    chatId: "req:grp:proj:locate_1k",
    totalCount: 1000,
    anchorAtIndex: 120,
    pinnedIndices: [5, 888],
  });
  // Corrupt 2 rows out of 1,000 (simulating R-24 degradation metadata)
  const rows = toStoredMessageDtos(msgs, [15, 612]);

  const outline = buildOutlineFromStoredDtos(rows);
  assert.ok(outline.some((n) => n.id === "msg_00005" && n.pinned));
  assert.ok(outline.some((n) => n.id === "msg_00120" && n.kind === "context_divider" && n.useAsContextAnchor));

  // Open latest 500 (#501..#1000)
  const tailPage = parseStoredMessagePage(
    queryInMemoryStoredPage(rows, { mode: "latest", limit: 500 }),
  );
  let curMsgs = tailPage.messages;
  let curState = buildWindowStateFromPage(tailPage);
  assert.equal(curState.degradedCount, 1); // #612 is inside #501..#1000

  // Locate #50 (far outside #501..#1000 -> switches to detached window with hasMoreAfter=true)
  const rawLocated = locateInMemoryStoredWindow(rows, "msg_00050", 20, 20);
  assert.equal(rawLocated.found, true);
  const locatedPage = parseStoredMessagePage(rawLocated.page);
  const detachedMerge = mergeLocatedPageIntoWindow(curMsgs, curState, locatedPage);
  assert.equal(detachedMerge.detached, true);
  assert.equal(detachedMerge.state.hasMoreBefore, true);
  assert.equal(detachedMerge.state.hasMoreAfter, true);
  assert.equal(detachedMerge.messages[0].id, "msg_00030");
  assert.equal(detachedMerge.messages[detachedMerge.messages.length - 1].id, "msg_00070");

  // Live incoming message #1001 while viewing #30..#70 must NOT bridge the unloaded #71..#1000 gap in memory
  const liveApplied = applyLiveUpsertToWindow(detachedMerge.messages, detachedMerge.state, {
    id: "msg_01001",
    chatId: "req:grp:proj:locate_1k",
    senderType: "user",
    senderName: "You",
    text: "New live turn",
    createdAt: "2026-12-30T00:00:00.000Z",
  });
  assert.equal(liveApplied.insertedOrUpdated, false);
  assert.equal(liveApplied.messages.length, detachedMerge.messages.length);
  assert.equal(liveApplied.state.hasMoreAfter, true);

  // Complete read reports all 1,000 rows and exact 2 degraded records (#15 and #612)
  const complete = await readCompleteChatHistoryWithPager(
    "req:grp:proj:locate_1k",
    async (_cid, params) => parseStoredMessagePage(queryInMemoryStoredPage(rows, params)),
    300,
  );
  assert.equal(complete.messages.length, 1000);
  assert.deepEqual(
    complete.degradedRecords.map((d) => d.id),
    ["msg_00015", "msg_00612"],
  );
});

test("R-23 end-to-end store regression: 501 messages after restart keep regenerate, adopt, fork, report, context, search, save & sync invariant to scroll window", async () => {
  const hadWindow = "window" in globalThis;
  const prevWindow = globalThis.window;
  if (!hadWindow) {
    globalThis.window = {
      setTimeout: (fn, ms) => {
        const t = setTimeout(fn, ms);
        t.unref?.();
        return t;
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
    const { findRegenerateTriggerUserMessage } = await vite.ssrLoadModule("/src/services/workspace.ts");
    const { findActiveContextAnchor } = await vite.ssrLoadModule("/src/services/contextPipeline.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");

    const chatId = "req:default:proj_r23:req_r23";
    const history501 = buildSyntheticTopicHistory({
      chatId,
      totalCount: 501,
      anchorAtIndex: 50,
      pinnedIndices: [1, 2],
      recipientBotIds: ["bot_alpha", "bot_beta"],
    });
    nativeBridge.resetFallbackMessageStoreForTests({
      [chatId]: toStoredMessageDtos(history501),
    });

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();

    store.bots = [
      {
        id: "bot_alpha",
        name: "AlphaBot",
        avatar: "🅰️",
        color: "#3b82f6",
        url: "",
        token: "",
        enabled: true,
        api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "alpha" },
      },
      {
        id: "bot_beta",
        name: "BetaBot",
        avatar: "🅱️",
        color: "#10b981",
        url: "",
        token: "",
        enabled: true,
        api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "beta" },
      },
    ];
    store.groups = [
      {
        id: "default",
        name: "Group Chats",
        botIds: ["bot_alpha", "bot_beta"],
      },
    ];
    store.group = store.groups[0];
    store.projects = [
      {
        id: "proj_r23",
        groupId: "default",
        name: "Project R23",
        icon: "📁",
        workDir: "",
        background: "Baseline R23 background.",
        writeDirs: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    store.requirements = [
      {
        id: "req_r23",
        projectId: "proj_r23",
        groupId: "default",
        title: "Topic 501",
        icon: "💬",
        status: "active",
        chatId,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    store.shareGroupContextByChat[chatId] = true;

    // Simulate opening the 501-message topic right after app restart
    await store.selectRequirement("req_r23");

    // 1. First screen: latest #501 is visible, window holds 500 items (#2..#501), #1 is outside window
    assert.equal(store.activeMessages.length, 500);
    assert.equal(store.activeMessages[0].id, "msg_00002");
    assert.equal(store.activeMessages[499].id, "msg_00501");
    assert.equal(store.activeChatWindowState?.hasMoreBefore, true);
    assert.equal(store.activeChatWindowState?.hasMoreAfter, false);

    // Whole-topic outline still exposes pinned message #1 even before paging
    assert.ok(store.activeChatOutline.some((n) => n.id === "msg_00001" && n.pinned));

    // 2. Search before paging finds #1 (outside display window)
    const searchHitsBefore = await nativeBridge.searchPersistedMessages("SYNTHETIC_Q1_MARKER", chatId, 20);
    assert.equal(searchHitsBefore.length, 1);
    assert.equal(searchHitsBefore[0].id, "msg_00001");

    // 3. Business queries BEFORE paging (while #1 is outside `messagesByChat[chatId]`):
    const planBefore = await store.computeAuthoritativeContextPlan({
      chatId,
      targetBotIds: ["bot_alpha"],
      draftMessage: { text: "Next follow-up question" },
    });
    assert.ok(planBefore);
    assert.equal(planBefore.anchorMessageId, "msg_00050");

    // Regenerate trigger lookup for `msg_00002` (in window) finds `msg_00001` (outside window!)
    const authBefore = await store.getAuthoritativeChatMessages(chatId);
    const triggerBefore = findRegenerateTriggerUserMessage(authBefore, "msg_00002", {});
    assert.equal(triggerBefore?.id, "msg_00001");

    // Meeting report scope before paging
    const anchorBefore = findActiveContextAnchor(authBefore);
    assert.equal(anchorBefore.anchorIndex, 49); // 0-based index of msg_00050
    const reportCandidatesBefore = authBefore
      .slice(anchorBefore.anchorIndex + 1)
      .filter((m) => m.kind !== "context_divider" && !m.excludeFromContext);

    // Fork at msg_00501 BEFORE paging must clone all 501 messages (not 500!)
    const forkedBefore = await store.forkTopicFromMessage(chatId, "msg_00501");
    assert.ok(forkedBefore);
    const forkedBeforeComplete = await nativeBridge.readCompleteChatMessages(forkedBefore.chatId);
    assert.equal(forkedBeforeComplete.messages.length, 501);

    // Switch back to original 501-message topic (re-opens partial 500-message window #2..#501)
    await store.selectRequirement("req_r23");
    assert.equal(store.activeMessages.length, 500);

    // Adopt solution `msg_00003` while only passing `[]` peerReplyIds (proving store resolves turn peers across persisted storage!)
    await store.adoptCompareReply(chatId, "msg_00003", []);
    const afterAdoptBeforePage = await nativeBridge.readCompleteChatMessages(chatId);
    const msg2Persisted = afterAdoptBeforePage.messages.find((m) => m.id === "msg_00002");
    const msg3Persisted = afterAdoptBeforePage.messages.find((m) => m.id === "msg_00003");
    assert.equal(msg2Persisted?.excludeFromContext, true);
    assert.equal(Boolean(msg3Persisted?.excludeFromContext), false);
    // Restore msg_00002 so pre/post paging context comparison uses identical state
    await store.toggleMessageExcludeFromContext(chatId, "msg_00002");

    // 4. Page backward to earliest message #1
    const added = await store.loadOlderChatMessages(chatId);
    assert.equal(added, 1);
    assert.equal(store.activeMessages.length, 501);
    assert.equal(store.activeMessages[0].id, "msg_00001");
    assert.equal(store.activeChatWindowState?.hasMoreBefore, false);

    // 5. Repeat business queries AFTER paging -> results must be 100% identical to BEFORE paging
    const planAfter = await store.computeAuthoritativeContextPlan({
      chatId,
      targetBotIds: ["bot_alpha"],
      draftMessage: { text: "Next follow-up question" },
    });
    assert.deepEqual(planAfter?.breakdown, planBefore?.breakdown);
    assert.deepEqual(planAfter?.turns, planBefore?.turns);

    const authAfter = await store.getAuthoritativeChatMessages(chatId);
    const triggerAfter = findRegenerateTriggerUserMessage(authAfter, "msg_00002", {});
    assert.equal(triggerAfter?.id, triggerBefore?.id);

    const anchorAfter = findActiveContextAnchor(authAfter);
    const reportCandidatesAfter = authAfter
      .slice(anchorAfter.anchorIndex + 1)
      .filter((m) => m.kind !== "context_divider" && !m.excludeFromContext);
    assert.deepEqual(
      reportCandidatesAfter.map((m) => m.id),
      reportCandidatesBefore.map((m) => m.id),
    );

    // 6. Re-select requirement (re-loads partial 500-item window and runs saveState) & toggle setting -> zero historical loss
    await store.selectRequirement("req_r23");
    assert.equal(store.activeMessages.length, 500);
    await store.toggleChatProjectBackground(chatId);
    const finalStored = await nativeBridge.readCompleteChatMessages(chatId);
    assert.equal(finalStored.messages.length, 501);
    assert.equal(finalStored.messages[0].id, "msg_00001");
    assert.equal(finalStored.messages[500].id, "msg_00501");

    // 7. Locate missing/deleted ID returns "not_found" without corrupting current window
    const notFoundStatus = await store.locateMessageInChat(chatId, "msg_nonexistent_99999");
    assert.equal(notFoundStatus, "not_found");
    assert.equal(store.activeMessages.length, 500);
  } finally {
    await vite.close();
    if (!hadWindow) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});
