import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia, setActivePinia } from "pinia";

test("workbench components render in both languages with the same store", async () => {
  // Load the real Vue components without opening a port or touching the desktop database.
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    store.appUpdateModalOpen = true;
    store.appUpdateInfo = {
      current_version: store.appVersion, latest_version: "2.0.0", published_at: "2026-12-01",
    };
    store.pendingPartialExport = {
      format: "topic_json",
      title: "Demo",
      summary: {
        status: "partial",
        complete: false,
        expectedTopics: 1,
        exportedTopics: 1,
        emptyTopics: 0,
        expectedMessages: 1000,
        normalCount: 998,
        degradedCount: 2,
        failedCount: 0,
        skippedCount: 0,
        activelyExcludedCount: 1,
        degradedItems: [{ chatId: "c1", topicTitle: "Demo", messageId: "msg_00012", reason: "json_parse_failed" }],
      },
      onConfirm: async () => null,
    };
    for (const name of [
      "PromptPresetModal", "AppUpdateModal", "SafetyGateModal", "TopicOutlinePopover", "BotModal", "SettingsModal", "QuickSwitchModal",
      "ProjectModal", "Sidebar", "Composer", "MessageList",
    ]) {
      const { default: component } = await vite.ssrLoadModule(`/src/components/${name}.vue`);
      for (const locale of ["en", "zh-CN"]) {
        setLocale(locale);
        const props =
          (name.endsWith("Modal") && name !== "AppUpdateModal" && name !== "SafetyGateModal") ||
          name === "TopicOutlinePopover"
            ? { open: true }
            : {};
        if (name === "PromptPresetModal") props.target = { scope: "topic", chatId: "test", title: "Demo" };
        const app = createSSRApp(component, props);
        app.use(pinia);
        const html = await renderToString(app);
        assert.ok(html.length > 100, name);
        assert.equal(/\p{Script=Han}/u.test(html), locale === "zh-CN", name);
      }
    }
  } finally {
    await vite.close();
  }
});
