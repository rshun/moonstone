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

    setLocale("zh-CN");
  } finally {
    await vite.close();
  }
});
