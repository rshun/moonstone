import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildJudgeVerdictPrompt,
  groupMessagesForDisplay,
} from "../src/services/compare.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function msg(partial) {
  return {
    id: partial.id || "m1",
    chatId: "c1",
    senderType: partial.senderType || "bot",
    senderName: partial.senderName || "BotA",
    text: partial.text || "hi",
    createdAt: partial.createdAt || "2026-12-17T00:00:00.000Z",
    ...partial,
  };
}

test("groupMessagesForDisplay groups consecutive multi-bot replies only in compareMode and skips dividers", () => {
  const list = [
    msg({ id: "u1", senderType: "user", senderName: "You", text: "Compare A vs B" }),
    msg({ id: "b1", senderType: "bot", senderName: "Claude", text: "Answer 1" }),
    msg({ id: "b2", senderType: "bot", senderName: "Codex", text: "Answer 2" }),
    msg({ id: "div", kind: "context_divider", senderType: "system", text: "Divider" }),
    msg({ id: "u2", senderType: "user", senderName: "You", text: "Single question" }),
    msg({ id: "b3", senderType: "bot", senderName: "Claude", text: "Solo answer" }),
  ];

  const timeline = groupMessagesForDisplay(list, false);
  assert.equal(timeline.length, 6);
  assert.ok(timeline.every((item) => item.kind === "single"));

  const compared = groupMessagesForDisplay(list, true);
  assert.equal(compared.length, 5);
  assert.equal(compared[0].kind, "single");
  assert.equal(compared[0].message.id, "u1");
  assert.equal(compared[1].kind, "compare_group");
  assert.equal(compared[1].replies.length, 2);
  assert.equal(compared[1].triggerUserMessage?.id, "u1");
  assert.equal(compared[2].kind, "single");
  assert.equal(compared[2].message.id, "div");
  assert.equal(compared[3].kind, "single");
  assert.equal(compared[3].message.id, "u2");
  assert.equal(compared[4].kind, "single");
  assert.equal(compared[4].message.id, "b3");
});

test("groupMessagesForDisplay keeps single bot reply ungrouped and builds bilingual judge prompts", () => {
  const list = [
    msg({ id: "u1", senderType: "user", senderName: "You", text: "Hello?" }),
    msg({ id: "b1", senderType: "bot", senderName: "BotA", text: "Alpha approach" }),
    msg({ id: "b2", senderType: "bot", senderName: "BotB", text: "Beta approach" }),
    msg({ id: "u2", senderType: "user", senderName: "You", text: "Solo?" }),
    msg({ id: "b3", senderType: "bot", senderName: "BotA", text: "Only one reply" }),
  ];
  const items = groupMessagesForDisplay(list, true);
  assert.equal(items.length, 4);
  assert.equal(items[1].kind, "compare_group");
  assert.equal(items[2].kind, "single");
  assert.equal(items[3].kind, "single");

  const zhPrompt = buildJudgeVerdictPrompt("Hello?", items[1].replies, "zh-CN");
  assert.ok(zhPrompt.includes("横向对比矩阵"));
  assert.ok(zhPrompt.includes("[BotA]"));
  assert.ok(zhPrompt.includes("[BotB]"));

  const enPrompt = buildJudgeVerdictPrompt("Hello?", items[1].replies, "en");
  assert.ok(enPrompt.includes("Comparison Matrix"));
  assert.ok(enPrompt.includes("Alpha approach"));
});

test("Compare columns CSS invariants: WebKit ancestor min-width clamping, non-wrapping flex horizontal scroll, trailing spacer, and two-row card header prevent macOS right-column clipping and overlap", () => {
  const cssSrc = fs.readFileSync(path.join(__dirname, "../src/styles/main.css"), "utf8");
  const workspaceBodyRule = cssSrc.match(/\.mf-workspace-body\s*\{[\s\S]*?\}/)?.[0] || "";
  const messageStageRule = cssSrc.match(/\.mf-message-stage\s*\{[\s\S]*?\}/)?.[0] || "";
  const messageListRule = cssSrc.match(/\.mf-message-list\s*\{[\s\S]*?\}/)?.[0] || "";
  const groupRule = cssSrc.match(/\.mf-compare-group\s*\{[\s\S]*?\}/)?.[0] || "";
  const gridRule = cssSrc.match(/\.mf-compare-grid\s*\{[\s\S]*?\}/)?.[0] || "";
  const gridAfterRule = cssSrc.match(/\.mf-compare-grid::after\s*\{[\s\S]*?\}/)?.[0] || "";
  const colRule = cssSrc.match(/\.mf-compare-col\s*\{[\s\S]*?\}/)?.[0] || "";
  const headRule = cssSrc.match(/\.mf-compare-col-head\s*\{[\s\S]*?\}/)?.[0] || "";
  const nameRule =
    cssSrc.match(/\.mf-compare-col-title\s+\.mf-sender-name\s*\{[\s\S]*?\}/)?.[0] || "";
  const timeRule =
    cssSrc.match(/\.mf-compare-col-title\s+\.mf-msg-time\s*\{[\s\S]*?\}/)?.[0] || "";
  const actionsRule = cssSrc.match(/\.mf-compare-col-actions\s*\{[\s\S]*?\}/)?.[0] || "";

  // Ancestor width containment prevents macOS WKWebView horizontal flex/grid blowout past .mf-main
  assert.ok(workspaceBodyRule.includes("min-width: 0") && workspaceBodyRule.includes("max-width: 100%"));
  assert.ok(messageStageRule.includes("min-width: 0") && messageStageRule.includes("max-width: 100%"));
  assert.ok(messageListRule.includes("min-width: 0") && messageListRule.includes("max-width: 100%"));
  assert.ok(
    groupRule.includes("width: 100%") &&
      groupRule.includes("max-width: 100%") &&
      groupRule.includes("flex-shrink: 0"),
    "Compare group must set flex-shrink: 0 so Chromium/WebView2 never collapses it vertically inside column flex message list",
  );

  // Single-row non-wrapping flex scroll + explicit in-flow ::after spacer prevents WebKit trailing-edge clipping
  assert.ok(
    gridRule.includes("display: flex") && gridRule.includes("flex-wrap: nowrap"),
    "Compare grid must keep columns on a single non-wrapping horizontal flex row",
  );
  assert.ok(
    gridRule.includes("overflow-x: auto") && gridRule.includes("width: 100%"),
    "Compare grid must scroll horizontally within 100% container width when 4+ columns exceed viewport",
  );
  assert.ok(
    gridAfterRule.includes("flex: 0 0 4px"),
    "Compare grid must include an in-flow ::after spacer so WebKit never clips the rightmost column border",
  );
  assert.ok(
    colRule.includes("flex: 1 0 280px") && colRule.includes("overflow-wrap: anywhere"),
    "Compare columns must grow evenly when fitting, hold 280px minimum when scrolling, and wrap long tokens",
  );

  assert.ok(headRule.includes("flex-direction: column"), "Compare column header must stack title row above action buttons");
  assert.ok(nameRule.includes("text-overflow: ellipsis") && nameRule.includes("white-space: nowrap"));
  assert.ok(timeRule.includes("margin-left: auto") && timeRule.includes("flex-shrink: 0"));
  assert.ok(actionsRule.includes("flex-wrap: wrap"));
});

test("Multi-AI compare chips display clickable Build/Plan icons for Direct CLI models only and remove top writable header banner", async () => {
  const { createServer } = await import("vite");
  const { createSSRApp } = await import("vue");
  const { renderToString } = await import("vue/server-renderer");
  const { createPinia, setActivePinia } = await import("pinia");

  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });

  try {
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { resetFallbackMessageStoreForTests } = await vite.ssrLoadModule(
      "/src/utils/nativeBridge.ts",
    );
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { default: ChatHeader } = await vite.ssrLoadModule("/src/components/ChatHeader.vue");
    const { default: Composer } = await vite.ssrLoadModule("/src/components/Composer.vue");

    resetFallbackMessageStoreForTests();
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();

    const codexBuild = await store.saveBot({
      name: "Codex Build",
      avatar: "⚡",
      color: "#8b5cf6",
      enabled: true,
      inSidebar: true,
      host: "127.0.0.1",
      port: 0,
      token: "",
      api: {
        provider: "codex",
        model: "",
        handle: "codex",
        authMode: "none",
        directMode: "build",
      },
    });
    const agyPlan = await store.saveBot({
      name: "Agy Plan",
      avatar: "🚀",
      color: "#10b981",
      enabled: true,
      inSidebar: true,
      host: "127.0.0.1",
      port: 0,
      token: "",
      api: {
        provider: "antigravity",
        model: "gemini-4-neon",
        handle: "neon",
        authMode: "none",
        directMode: "plan",
      },
    });
    const dsApi = await store.saveBot({
      name: "DeepSeek API",
      avatar: "🐋",
      color: "#0ea5e9",
      enabled: true,
      inSidebar: true,
      host: "127.0.0.1",
      port: 0,
      token: "",
      api: {
        provider: "deepseek",
        model: "deepseek-chat",
        handle: "ds",
        authMode: "stored",
        secretId: "sec_ds",
        baseUrl: "https://api.deepseek.com",
      },
    });
    store.botRuntime[codexBuild.id] = { status: "online", botHandle: "codex" };
    store.botRuntime[agyPlan.id] = { status: "online", botHandle: "neon" };
    store.botRuntime[dsApi.id] = { status: "online", botHandle: "ds" };
    store.groups[0].botIds = [codexBuild.id, agyPlan.id, dsApi.id];

    const proj = await store.saveProject({
      groupId: "default",
      name: "ChipModeProj",
      icon: "📁",
      workDir: "",
      background: "",
      writeDirs: [],
    });
    const req = await store.createRequirement(proj.id, "Group Topic");
    await store.selectRequirement(req.id);

    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const headerHtml = await renderToString(createSSRApp(ChatHeader).use(pinia));
      assert.equal(
        headerHtml.includes("mf-writable-badge"),
        false,
        "Group ChatHeader must not show the top writable warning badge row",
      );

      const compHtml = await renderToString(createSSRApp(Composer).use(pinia));
      assert.ok(
        compHtml.includes(`data-testid="chip-mode-toggle-${codexBuild.id}"`) &&
          compHtml.includes("is-build"),
        "Writable Direct CLI model chip must display clickable is-build badge",
      );
      assert.ok(
        compHtml.includes(`data-testid="chip-mode-toggle-${agyPlan.id}"`) &&
          compHtml.includes("is-plan"),
        "Plan Direct CLI model chip must display clickable is-plan badge",
      );
      assert.equal(
        compHtml.includes(`data-testid="chip-mode-toggle-${dsApi.id}"`),
        false,
        "Pure API model chip must not display a CLI Build/Plan mode badge",
      );
      assert.equal(
        compHtml.includes("mf-opencode-mode-btn"),
        false,
        "Group composer footer must not duplicate per-model Plan/Build buttons",
      );
      if (loc === "en") {
        assert.doesNotMatch(headerHtml, /\p{Script=Han}/u);
        assert.doesNotMatch(compHtml, /\p{Script=Han}/u);
      }
    }

    // In 1-on-1 private DM with a Direct CLI model: top header has no redundant mf-writable-badge, while footer keeps single Plan/Build toggle
    await store.selectDM(codexBuild.id);
    setLocale("en");
    const dmHeaderHtml = await renderToString(createSSRApp(ChatHeader).use(pinia));
    assert.equal(dmHeaderHtml.includes("mf-writable-badge"), false);
    const dmCompHtml = await renderToString(createSSRApp(Composer).use(pinia));
    assert.equal(dmCompHtml.includes("mf-opencode-mode-btn"), true);
    assert.doesNotMatch(dmCompHtml, /\p{Script=Han}/u);

    // In 1-on-1 private Topic: top header omits redundant "Direct · model · Recent messages in this topic only" subtitle
    const privProj = await store.saveProject({
      name: "PrivateTopicProj",
      icon: "📁",
      workDir: "",
      background: "",
      writeDirs: [],
    });
    const privReq = await store.createRequirement(privProj.id, "Private Topic");
    await store.selectRequirement(privReq.id);
    for (const loc of ["zh-CN", "en"]) {
      setLocale(loc);
      const privHeaderHtml = await renderToString(createSSRApp(ChatHeader).use(pinia));
      assert.equal(privHeaderHtml.includes("仅发送本话题近期对话"), false);
      assert.equal(privHeaderHtml.includes("Recent messages in this topic only"), false);
      if (loc === "en") {
        assert.doesNotMatch(privHeaderHtml, /\p{Script=Han}/u);
      }
    }

    // In Group Chat (both Timeline Mode and Compare Grid Mode ON): quoting an AI reply renders collapsible + jump-to-source quote card in MessageList and expandable quote bar in Composer
    const { default: MessageList } = await vite.ssrLoadModule("/src/components/MessageList.vue");
    await store.selectRequirement(req.id);
    await store.toggleCompareView();
    assert.equal(store.isCompareViewActive(store.activeChatId), true);
    const gChatId = store.activeChatId;
    store.messagesByChat[gChatId] = [
      {
        id: "m_u_1",
        chatId: gChatId,
        senderType: "user",
        senderName: "You",
        text: "Propose cache architecture",
        createdAt: "2026-12-30T10:00:00Z",
      },
      {
        id: "m_b_1",
        chatId: gChatId,
        botId: codexBuild.id,
        senderType: "bot",
        senderName: "Codex",
        text: "### Plan A\n1. Use write-through cache\n2. Add bounded TTL eviction\n```ts\nconst ttlMs = 60_000;\n```",
        createdAt: "2026-12-30T10:00:05Z",
      },
      {
        id: "m_b_2",
        chatId: gChatId,
        botId: dsApi.id,
        senderType: "bot",
        senderName: "DeepSeek",
        text: "### Plan B\nUse read-through cache with singleflight",
        createdAt: "2026-12-30T10:00:06Z",
      },
      {
        id: "m_u_followup",
        chatId: gChatId,
        senderType: "user",
        senderName: "You",
        text: "Let us evaluate TTL eviction under burst writes",
        replyTo: {
          messageId: "m_b_1",
          senderName: "Codex",
          excerpt: "Plan A 1. Use write-through cache 2. Add bounded TTL eviction",
          selectedText: "2. Add bounded TTL eviction\n```ts\nconst ttlMs = 60_000;\n```",
          quoteOnly: true,
        },
        createdAt: "2026-12-30T10:01:00Z",
      },
      {
        id: "m_b_3",
        chatId: gChatId,
        botId: codexBuild.id,
        senderType: "bot",
        senderName: "Codex",
        text: "Use striped locks for TTL buckets",
        createdAt: "2026-12-30T10:01:05Z",
      },
      {
        id: "m_b_4",
        chatId: gChatId,
        botId: dsApi.id,
        senderType: "bot",
        senderName: "DeepSeek",
        text: "Combine probabilistic early expiration with bounded queues",
        createdAt: "2026-12-30T10:01:06Z",
      },
    ];
    store.replyDraft = {
      messageId: "m_b_1",
      senderName: "Codex",
      excerpt: "Plan A 1. Use write-through cache",
    };

    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const listHtml = await renderToString(createSSRApp(MessageList).use(pinia));
      assert.ok(
        listHtml.includes('data-testid="message-quote-card"'),
        "Group compare view must render quoted content card on follow-up user message",
      );
      assert.ok(
        listHtml.includes('data-testid="quote-expand-toggle-btn"'),
        "Multi-line / long quote in group chat must render expand/collapse toggle button",
      );
      assert.ok(
        listHtml.includes('data-testid="quote-jump-source-btn"'),
        "Quote card in group chat must render jump-to-source button",
      );
      assert.ok(
        listHtml.includes('data-testid="compare-bar-quote-pill"'),
        "Compare group header bar must also show clickable Re: sender pill when replying to a quote",
      );

      const compQuoteHtml = await renderToString(createSSRApp(Composer).use(pinia));
      assert.ok(
        compQuoteHtml.includes('data-testid="composer-quote-expand-btn"'),
        "Composer reply bar must offer expand preview button for multi-line quoted messages",
      );
      if (loc === "en") {
        assert.doesNotMatch(listHtml, /\p{Script=Han}/u);
        assert.doesNotMatch(compQuoteHtml, /\p{Script=Han}/u);
      }
    }

    setLocale("zh-CN");
  } finally {
    await vite.close();
  }
});

test("Quick Judge modal layout & streaming UX: top mode tabs, markdown-cleaned excerpts, immediate modal close, live progress streaming, read-only CLI safety, and mid-stream stop", async () => {
  const { createServer } = await import("vite");
  const { createSSRApp } = await import("vue");
  const { renderToString } = await import("vue/server-renderer");
  const { createPinia, setActivePinia } = await import("pinia");

  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const bridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { default: JudgeModal } = await vite.ssrLoadModule("/src/components/JudgeModal.vue");

    bridge.resetFallbackMessageStoreForTests();
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();

    const judgeCli = await store.saveBot({
      name: "Codex-Astra",
      avatar: "⚡",
      color: "#4f46e5",
      enabled: true,
      inSidebar: true,
      host: "127.0.0.1",
      port: 0,
      token: "",
      api: {
        provider: "codex",
        model: "gpt-5.2-codex",
        handle: "codex_astra",
        authMode: "none",
        directMode: "build", // Must be forced to read-only `plan` during Quick Judge!
      },
    });
    const offlineCli = await store.saveBot({
      name: "Agy-Offline",
      avatar: "🪐",
      color: "#0d9488",
      enabled: true,
      inSidebar: false,
      host: "127.0.0.1",
      port: 0,
      token: "",
      api: {
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        handle: "agy_off",
        authMode: "none",
        directMode: "plan",
      },
    });
    store.botRuntime[judgeCli.id] = { status: "online", botHandle: "codex_astra", lastSeqId: 0 };
    store.botRuntime[offlineCli.id] = {
      status: "error",
      botHandle: "agy_off",
      lastSeqId: 0,
      lastError: "CLI probe failed",
    };
    store.groups[0].botIds = [judgeCli.id, offlineCli.id];

    const proj = await store.saveProject({
      groupId: "default",
      name: "JudgeUxProj",
      icon: "⚖️",
      workDir: "",
      background: "",
      writeDirs: [],
    });
    const req = store.requirements.find((r) => r.projectId === proj.id);
    assert.ok(req);
    await store.selectRequirement(req.id);
    const chatId = req.chatId;

    const turnReplies = [
      {
        id: "jr_1",
        chatId,
        botId: judgeCli.id,
        senderType: "bot",
        senderName: "Agy-Carbon",
        text: "**Core premise:** $10k budget fits 1 focused SKU.",
        createdAt: "2027-01-02T03:00:01Z",
      },
      {
        id: "jr_2",
        chatId,
        botId: offlineCli.id,
        senderType: "bot",
        senderName: "Codex-Astra",
        text: "### Recommendation\nValidate US marketplace samples before ordering.",
        createdAt: "2027-01-02T03:00:02Z",
      },
    ];
    store.messagesByChat[chatId] = [...turnReplies];

    store.openJudgeModal({
      chatId,
      triggerUserText: "How should we allocate $10k?",
      replies: turnReplies,
    });
    assert.equal(store.judgeModalState?.open, true);

    // 1. Bilingual SSR check: top mode tabs, cleaned markdown excerpt, recheck button, single-row footer, 0 Han in EN
    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const modalHtml = await renderToString(createSSRApp(JudgeModal).use(pinia));
      assert.ok(modalHtml.includes('data-testid="quick-judge-modal"'));
      assert.ok(modalHtml.includes('data-testid="judge-switch-peer-review-btn"'));
      assert.ok(modalHtml.includes('data-testid="quick-judge-recheck-btn"'));
      assert.ok(modalHtml.includes('data-testid="quick-judge-scope-note"'));
      assert.ok(modalHtml.includes('data-testid="quick-judge-confirm-btn"'));
      assert.equal(
        modalHtml.includes("**Core premise:**"),
        false,
        "Raw markdown bold asterisks must be stripped from single-line preview chips",
      );
      assert.ok(modalHtml.includes("Core premise:"));
      if (loc === "en") {
        assert.doesNotMatch(modalHtml, /\p{Script=Han}/u);
      }
    }

    // 2. Confirming Quick Judge closes modal IMMEDIATELY (no nested 2nd confirm modal, no Loading trap),
    //    scrolls right chat pane to bottom, forces read-only `plan` profile, and streams chunks live!
    let resolveInFlight;
    let capturedProfile = null;
    let capturedOnChunk = null;
    bridge.setApiChatMockForTests(async ({ profile, onChunk }) => {
      capturedProfile = profile;
      capturedOnChunk = onChunk;
      return await new Promise((resolve) => {
        resolveInFlight = resolve;
      });
    });

    store.toastMessage = null;
    const scrollSeqBefore = store.chatScrollToBottomSeq;
    const judgePromise = store.runQuickJudge({
      chatId,
      judgeBotId: judgeCli.id,
      triggerUserText: "How should we allocate $10k?",
      replies: turnReplies,
      confirmedExternal: true,
    });

    // Synchronously / immediately while in flight:
    assert.equal(store.judgeModalState, null, "JudgeModal must close immediately upon confirmation");
    assert.equal(
      store.pendingExternalSend,
      null,
      "One-step JudgeModal confirmation must not stack a redundant ExternalSendConfirmModal",
    );
    assert.equal(store.runningJudge, true);
    assert.ok(store.chatScrollToBottomSeq > scrollSeqBefore, "Must scroll chat pane to bottom");
    assert.equal(
      capturedProfile?.directMode,
      "plan",
      "Quick Judge must always run Direct CLIs in read-only plan mode",
    );

    // Emit live streaming reasoning & content deltas and verify activeProgressList updates in real time
    assert.equal(typeof capturedOnChunk, "function");
    capturedOnChunk({ reasoningDelta: "Comparing SKU risk..." });
    const liveProg1 = store.activeProgressList.find((p) => p.botId === judgeCli.id);
    assert.ok(liveProg1);
    assert.equal(liveProg1.streamingReasoning, "Comparing SKU risk...");

    capturedOnChunk({ delta: "## Matrix\n| Model | Verdict |" });
    assert.equal(liveProg1.streamingText, "## Matrix\n| Model | Verdict |");

    // Finish stream -> verdict message appended, progress cleared, zero noisy completion toast
    resolveInFlight({
      content: "## Matrix\n| Model | Verdict |\nAdopt Plan 1.",
      reasoning: "Comparing SKU risk...",
      usage: { inputTokens: 120, outputTokens: 45, totalTokens: 165 },
      durationMs: 420,
    });
    const outcome = await judgePromise;
    assert.equal(outcome.ok, true);
    assert.equal(store.runningJudge, false);
    assert.equal(store.activeProgressList.length, 0);
    assert.equal(store.toastMessage, null, "Completed Quick Judge must not pop up a noisy toast");
    const lastMsg = store.messagesByChat[chatId].at(-1);
    assert.ok(lastMsg);
    assert.ok(lastMsg.senderName.includes("⚖️"));
    assert.ok(lastMsg.text.includes("Adopt Plan 1."));

    // 3. Mid-stream cancellation via stopQuickJudge cleans up immediately without appending partial text
    let releaseCancelled;
    bridge.setApiChatMockForTests(
      async () =>
        await new Promise((resolve) => {
          releaseCancelled = resolve;
        }),
    );
    const msgCountBeforeCancel = store.messagesByChat[chatId].length;
    const cancelRunPromise = store.runQuickJudge({
      chatId,
      judgeBotId: judgeCli.id,
      replies: turnReplies,
      confirmedExternal: true,
    });
    assert.equal(store.runningJudge, true);
    store.stopQuickJudge(chatId, true);
    assert.equal(store.runningJudge, false);
    releaseCancelled({ content: "Late output after stop", durationMs: 10 });
    const cancelledOutcome = await cancelRunPromise;
    assert.equal(cancelledOutcome.ok, false);
    assert.equal(store.messagesByChat[chatId].length, msgCountBeforeCancel);

    // 4. Sending a new user question or inserting a `/new` divider while scrolled away from bottom
    // must increment `chatScrollToBottomSeq` so MessageList auto-jumps to the newly submitted prompt
    await store.setDirectBotMode(judgeCli.id, "plan");
    bridge.setApiChatMockForTests(async () => ({
      content: "Scrolled reply",
      durationMs: 20,
    }));
    const seqBeforeUserSend = store.chatScrollToBottomSeq;
    let sentOk = await store.sendChatMessage("Check scroll behavior", [], false, {
      explicitTargetBotIds: [judgeCli.id],
    });
    if (!sentOk && store.pendingExternalSend) {
      await store.confirmPendingExternalSend();
      sentOk = true;
    }
    assert.equal(sentOk, true);
    assert.ok(
      store.chatScrollToBottomSeq > seqBeforeUserSend,
      "sendChatMessage must trigger requestScrollChatToBottom() for active chat",
    );

    const seqBeforeDivider = store.chatScrollToBottomSeq;
    await store.insertContextDivider(chatId);
    assert.ok(
      store.chatScrollToBottomSeq > seqBeforeDivider,
      "insertContextDivider must trigger requestScrollChatToBottom() for active chat",
    );

    bridge.setApiChatMockForTests(null);
  } finally {
    await vite.close();
  }
});
