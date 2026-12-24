import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { createServer } from "vite";
import { createPinia, setActivePinia } from "pinia";
import {
  buildSendSnapshotBundle,
  createSharedPreviewMaterials,
} from "../src/services/contextPreview.ts";
import { buildSyntheticTopicHistory, toStoredMessageDtos } from "./helpers/historyFixtures.mjs";

function computePercentiles(samplesMs) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const p50Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.5));
  const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return {
    medianMs: Number(sorted[p50Idx].toFixed(2)),
    p95Ms: Number(sorted[Math.max(0, p95Idx)].toFixed(2)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

test("R-21 (P-09): locating out-of-window message under Reports-Only filter or Compare view prompts switch, cancel preserves state, confirm highlights, and return restores filter/view/position (with deleted-anchor fallback)", async () => {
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

    const chatId = "req:default:proj_r21:req_r21";
    const fullHistory = buildSyntheticTopicHistory({
      chatId,
      totalCount: 620,
      anchorAtIndex: 550,
    });
    nativeBridge.resetFallbackMessageStoreForTests({
      [chatId]: toStoredMessageDtos(fullHistory),
    });

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    store.bots = [
      {
        id: "bot_a",
        name: "DeepSeek",
        avatar: "🐋",
        color: "#0ea5e9",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "ds" },
      },
      {
        id: "bot_b",
        name: "Claude",
        avatar: "✴️",
        color: "#d97757",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "anthropic", keyEnv: "ANTHROPIC_API_KEY", model: "claude-sonnet-4-5", handle: "claude" },
      },
    ];
    store.groups = [{ id: "default", name: "Group Chats", botIds: ["bot_a", "bot_b"] }];
    store.projects = [
      {
        id: "proj_r21",
        groupId: "default",
        name: "Project R21",
        icon: "📑",
        workDir: "",
        background: "",
        writeDirs: [],
        archived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    store.requirements = [
      {
        id: "req_r21",
        projectId: "proj_r21",
        groupId: "default",
        title: "Topic R21",
        icon: "💬",
        status: "active",
        chatId,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    await store.selectRequirement("req_r21");
    assert.equal(store.activeMessages.length, 500, "initial window loads latest 500 of 620 messages");

    // Out-of-window target message from the earliest 120 messages
    const outOfWindowTargetId = fullHistory[18].id;
    const savedAnchorMsg = store.activeMessages[store.activeMessages.length - 5];

    // Turn ON both Reports-Only filter AND Side-by-Side Compare view!
    store.toggleAiFilterOnlyReports();
    store.toggleCompareView(chatId);
    assert.equal(store.aiFilterOnlyReports, true);
    assert.equal(store.isCompareViewActive(chatId), true);

    // 1. Attempt to locate out-of-window ordinary message -> must prompt view switch, NOT mutate immediately!
    const outcomePrompt = await store.locateMessageInChat(chatId, outOfWindowTargetId, {
      anchorMessageId: savedAnchorMsg.id,
      anchorOffsetPx: 36,
      anchorCreatedAt: savedAnchorMsg.createdAt,
      fallbackMessageIds: [store.activeMessages[store.activeMessages.length - 4].id],
      scrollTop: 4200,
    });
    assert.equal(outcomePrompt, "prompt_view_switch");
    assert.ok(store.pendingLocateViewSwitch);
    assert.equal(store.pendingLocateViewSwitch.hiddenByFilter, true);
    assert.equal(store.pendingLocateViewSwitch.hiddenByCompareView, true);

    // 1a. Cancel -> preserves filter, compare view, window, and readingReturn (null)
    store.cancelPendingLocateViewSwitch();
    assert.equal(store.pendingLocateViewSwitch, null);
    assert.equal(store.aiFilterOnlyReports, true);
    assert.equal(store.isCompareViewActive(chatId), true);
    assert.equal(store.activeMessages.some((m) => m.id === outOfWindowTargetId), false);
    assert.equal(store.readingReturnByChat[chatId] ?? null, null);

    // 1b. Re-request and Confirm -> saves return state, clears conflicting filter & compare view, loads target window & highlights!
    await store.locateMessageInChat(chatId, outOfWindowTargetId, {
      anchorMessageId: savedAnchorMsg.id,
      anchorOffsetPx: 36,
      anchorCreatedAt: savedAnchorMsg.createdAt,
      fallbackMessageIds: [store.activeMessages[store.activeMessages.length - 4].id],
      scrollTop: 4200,
    });
    await store.confirmPendingLocateViewSwitch();
    assert.equal(store.aiFilterOnlyReports, false);
    assert.equal(store.isCompareViewActive(chatId), false);
    assert.equal(store.activeMessages.some((m) => m.id === outOfWindowTargetId), true);
    assert.equal(store.highlightedMessageId, outOfWindowTargetId);
    assert.ok(store.readingReturnByChat[chatId]);

    // 1c. Return -> restores original Reports-Only filter, Compare view, and exact anchor + pixel offset!
    const restored = await store.restoreReadingReturnPosition(chatId);
    assert.equal(restored.status, "restored");
    assert.equal(restored.anchorMessageId, savedAnchorMsg.id);
    assert.equal(restored.anchorOffsetPx, 36);
    assert.equal(store.aiFilterOnlyReports, true);
    assert.equal(store.isCompareViewActive(chatId), true);
    assert.equal(store.readingReturnByChat[chatId], null);

    // 2. Deleted target message -> reports `not_found`, never jumps to another message
    store.resetAiFilter();
    if (store.isCompareViewActive(chatId)) {
      store.toggleCompareView(chatId);
    }
    const missingRes = await store.locateMessageInChat(chatId, "msg_deleted_nonexistent");
    assert.equal(missingRes, "not_found");

    // 3. Deleted return anchor fallback (P-09): jump away, delete original anchor, then return -> locates nearest surviving message
    const doomedAnchor = store.activeMessages[store.activeMessages.length - 10];
    const survivingNeighbor = store.activeMessages[store.activeMessages.length - 9];
    await store.locateMessageInChat(chatId, outOfWindowTargetId, {
      anchorMessageId: doomedAnchor.id,
      anchorOffsetPx: 12,
      anchorCreatedAt: doomedAnchor.createdAt,
      fallbackMessageIds: [survivingNeighbor.id],
      scrollTop: 3800,
    });
    await store.deleteMessagesByIds(chatId, [doomedAnchor.id]);
    const fallbackRes = await store.restoreReadingReturnPosition(chatId);
    assert.equal(fallbackRes.status, "nearest_fallback");
    assert.equal(fallbackRes.anchorMessageId, survivingNeighbor.id);
    assert.equal(store.highlightedMessageId, survivingNeighbor.id);
  } finally {
    await vite.close();
    if (!hadWindow) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});

test("M6 Section 10 Performance Benchmarks: PERF-01, PERF-02, PERF-03, PERF-04, PERF-10, PERF-11, PERF-13", async () => {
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

    const chat500 = "req:default:proj_perf:req_500";
    const chat1000 = "req:default:proj_perf:req_1000";
    const chat10000 = "req:default:proj_perf:req_10000";

    const history500 = buildSyntheticTopicHistory({ chatId: chat500, totalCount: 500 });
    const history1000 = buildSyntheticTopicHistory({ chatId: chat1000, totalCount: 1000 });
    const history10000 = buildSyntheticTopicHistory({
      chatId: chat10000,
      totalCount: 10_000,
      anchorAtIndex: 2500,
    });

    const fiveBots = ["codex", "antigravity", "deepseek", "anthropic", "compatible"].map(
      (prov, idx) => ({
        bot: {
          id: `perf_bot_${idx}`,
          name: `PerfBot-${idx}`,
          avatar: "🤖",
          color: "#3b82f6",
          host: "127.0.0.1",
          port: 0,
          token: "",
          enabled: true,
          api: {
            provider: prov,
            keyEnv: "TEST_KEY",
            model: prov === "codex" ? "" : `model-${idx}`,
            handle: `pb${idx}`,
            directMode: "plan",
          },
        },
        chatSystemPrompt: "System benchmark prompt.",
        resolvedModelId: prov === "codex" ? "" : `model-${idx}`,
        resolvedModelLabel: `model-${idx}`,
        shouldEnableMcp: false,
        sequentialOrderIndex: idx,
        precedingSequentialBots: [],
      }),
    );

    // Warmup
    createSharedPreviewMaterials({
      chatId: chat500,
      isPrivate: false,
      isTopicChat: true,
      rawUserText: "Benchmark warmup",
      projectBgEnabled: false,
      shareGroupContext: true,
      peerPolicy: "compact",
      budgetPreset: "standard",
      dispatchMode: "parallel",
      history: history500,
    });

    // PERF-01: 1 Bot, 500 messages (30 warm runs, target p95 <= 200 ms)
    const perf01Samples = [];
    for (let i = 0; i < 30; i += 1) {
      const t0 = performance.now();
      const sh = createSharedPreviewMaterials({
        chatId: chat500,
        isPrivate: false,
        isTopicChat: true,
        rawUserText: `Question #${i}`,
        projectBgEnabled: true,
        project: {
          id: "proj_perf",
          groupId: "default",
          name: "PerfProj",
          workDir: "C:\\Dev\\PerfRepo",
          background: "Perf project background",
          writeDirs: [],
          archived: false,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        shareGroupContext: true,
        peerPolicy: "compact",
        budgetPreset: "standard",
        dispatchMode: "parallel",
        history: history500,
      });
      const b = buildSendSnapshotBundle({
        bundleId: `p01_${i}`,
        shared: sh,
        targets: [fiveBots[0]],
      });
      assert.ok(b.byBotId.perf_bot_0.sourceItems.length > 0);
      perf01Samples.push(performance.now() - t0);
    }
    const perf01 = computePercentiles(perf01Samples);
    assert.ok(perf01.p95Ms <= 200, `PERF-01 p95=${perf01.p95Ms}ms exceeded 200ms`);

    // PERF-02 & PERF-13: 5 Bots, 1,000 messages + Skill + 64KB attachment + Git summary (30 warm runs, target p95 <= 500 ms)
    const largeAttachment = "const BENCH_PAYLOAD = 'X';\n".repeat(2400);
    const perf02Samples = [];
    const heapBeforePerf13 = process.memoryUsage().heapUsed;
    let peakHeapDeltaBytes = 0;
    for (let i = 0; i < 30; i += 1) {
      const t0 = performance.now();
      const sh = createSharedPreviewMaterials({
        chatId: chat1000,
        isPrivate: false,
        isTopicChat: true,
        rawUserText: `Multi-bot question #${i}`,
        projectBgEnabled: true,
        project: {
          id: "proj_perf",
          groupId: "default",
          name: "PerfProj",
          workDir: "C:\\Dev\\PerfRepo",
          background: "Perf background",
          writeDirs: [],
          archived: false,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        shareGroupContext: true,
        peerPolicy: "compact",
        budgetPreset: "large",
        dispatchMode: "parallel",
        gitBranch: "dev/v1.2.0",
        readonlyGitHeadSummary: "Host-provided read-only Git summary. Current branch = dev/v1.2.0.\n",
        activeSkills: [{ name: "perf-skill", scope: "project", content: "Skill guidance ".repeat(200) }],
        attachments: [
          {
            id: "staged:0:bench.ts",
            source: "staged_file",
            label: "bench.ts",
            mime: "text/typescript",
            size: largeAttachment.length,
            isImage: false,
            textContent: largeAttachment,
          },
        ],
        history: history1000,
      });
      const bundle = buildSendSnapshotBundle({
        bundleId: `p02_${i}`,
        shared: sh,
        targets: fiveBots,
        exclusionsByBotId: {
          perf_bot_1: { excludedAttachmentIds: ["staged:0:bench.ts"] },
          perf_bot_2: { excludedSkillNames: ["perf-skill"] },
        },
      });
      assert.equal(Object.keys(bundle.byBotId).length, 5);
      // Verify zero cross-Bot material contamination
      assert.equal(bundle.byBotId.perf_bot_0.includedAttachmentIds.length, 1);
      assert.equal(bundle.byBotId.perf_bot_1.includedAttachmentIds.length, 0);
      perf02Samples.push(performance.now() - t0);
      const curDelta = Math.max(0, process.memoryUsage().heapUsed - heapBeforePerf13);
      if (curDelta > peakHeapDeltaBytes) peakHeapDeltaBytes = curDelta;
    }
    const perf02 = computePercentiles(perf02Samples);
    assert.ok(perf02.p95Ms <= 500, `PERF-02/13 p95=${perf02.p95Ms}ms exceeded 500ms`);

    // Seed 10,000-message topic for PERF-10, PERF-03, PERF-04, PERF-11
    nativeBridge.resetFallbackMessageStoreForTests({
      [chat10000]: toStoredMessageDtos(history10000),
    });
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    store.bots = [fiveBots[0].bot];
    store.groups = [{ id: "default", name: "Group Chats", botIds: ["perf_bot_0"] }];
    store.projects = [
      {
        id: "proj_perf",
        groupId: "default",
        name: "PerfProj10K",
        icon: "⚡",
        workDir: "",
        background: "",
        writeDirs: [],
        archived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    store.requirements = [
      {
        id: "req_10000",
        projectId: "proj_perf",
        groupId: "default",
        title: "Topic 10K",
        icon: "💬",
        status: "active",
        chatId: chat10000,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    // PERF-10: 10,000-message topic initial open (latest window + outline, without loading all 10,000 full bodies into activeMessages)
    const perf10Samples = [];
    for (let i = 0; i < 30; i += 1) {
      const t0 = performance.now();
      await store.loadChatHistory(chat10000);
      perf10Samples.push(performance.now() - t0);
    }
    const perf10 = computePercentiles(perf10Samples);
    assert.equal(store.activeMessages.length, 0); // activeTarget not selected yet
    await store.selectRequirement("req_10000");
    assert.equal(store.activeMessages.length, 500, "PERF-10 loads only latest 500 messages into active window");
    assert.ok(store.activeChatOutline.length >= 5000, "full 10k outline nodes indexed");

    // PERF-03: 10,000-message outline query & filter (30 warm runs, target p95 <= 500 ms)
    const perf03Samples = [];
    for (let i = 0; i < 30; i += 1) {
      const t0 = performance.now();
      const nodes = await nativeBridge.loadChatOutline(chat10000);
      const hits = nodes.filter((n) => n.snippet.toLowerCase().includes("user prompt #12"));
      assert.ok(hits.length > 0);
      perf03Samples.push(performance.now() - t0);
    }
    const perf03 = computePercentiles(perf03Samples);
    assert.ok(perf03.p95Ms <= 500, `PERF-03 p95=${perf03.p95Ms}ms exceeded 500ms`);

    // PERF-04: Locate out-of-window historical message in 10,000-message topic (30 warm runs, target p95 <= 1,000 ms)
    const perf04Samples = [];
    for (let i = 0; i < 30; i += 1) {
      await store.reloadLatestChatWindow(chat10000);
      const targetId = history10000[20 + i * 5].id;
      const t0 = performance.now();
      const res = await store.locateMessageInChat(chat10000, targetId);
      perf04Samples.push(performance.now() - t0);
      assert.equal(res, "loaded_around");
    }
    const perf04 = computePercentiles(perf04Samples);
    assert.ok(perf04.p95Ms <= 1000, `PERF-04 p95=${perf04.p95Ms}ms exceeded 1000ms`);

    // PERF-11: 10,000-message full export + integrity reconciliation (3 runs)
    const perf11Samples = [];
    for (let i = 0; i < 3; i += 1) {
      const t0 = performance.now();
      const fileName = await store.exportTopicToJson("req_10000");
      perf11Samples.push(performance.now() - t0);
      assert.ok(fileName);
    }
    const perf11 = computePercentiles(perf11Samples);
    store.disposeSendPreviewSession();

    console.info(
      "[M6 PERF BASELINE]",
      JSON.stringify({
        PERF_01_1bot_500msgs: perf01,
        PERF_02_13_5bots_1000msgs_64kb: {
          ...perf02,
          peakHeapDeltaMB: Number((peakHeapDeltaBytes / (1024 * 1024)).toFixed(2)),
        },
        PERF_03_10000msgs_outline: perf03,
        PERF_04_10000msgs_locate: perf04,
        PERF_10_10000msgs_open: perf10,
        PERF_11_10000msgs_export: perf11,
      }),
    );
  } finally {
    await vite.close();
    if (!hadWindow) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});
