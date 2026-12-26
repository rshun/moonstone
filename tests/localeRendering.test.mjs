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
    store.projects.push({
      id: "proj_demo",
      groupId: "default",
      name: "Demo Workspace",
      icon: "📁",
      workDir: "",
      background: "Core rules",
      writeDirs: [],
      archived: false,
      createdAt: "2026-12-26T00:00:00Z",
      updatedAt: "2026-12-26T00:00:00Z",
    });
    store.projectMemories.push(
      {
        id: "mem_demo_old",
        projectId: "proj_demo",
        category: "decision",
        title: "Legacy SQLite Dump",
        content: "Use raw file copy",
        status: "superseded",
        injectionMode: "on_demand",
        supersededById: "mem_demo_new",
        source: { chatId: "missing_topic_id", messageId: "m_gone", sourceKind: "meeting_report" },
        createdAt: "2026-12-20T00:00:00Z",
        updatedAt: "2026-12-25T00:00:00Z",
      },
      {
        id: "mem_demo_new",
        projectId: "proj_demo",
        category: "decision",
        title: "Allowlisted Portable Archive",
        content: "Project explicit allowlisted fields into backup SQLite",
        status: "active",
        injectionMode: "always",
        supersedesId: "mem_demo_old",
        createdAt: "2026-12-26T00:00:00Z",
        updatedAt: "2026-12-26T00:00:00Z",
      },
    );
    store.projectMemoryModalProjectId = "proj_demo";
    store.peerReviewModalState = {
      open: true,
      chatId: "grp:proj_demo:req_1",
      triggerUserText: "Compare plans",
      replies: [
        {
          id: "m_pr_1",
          chatId: "grp:proj_demo:req_1",
          botId: "b1",
          senderType: "bot",
          senderName: "Model One",
          text: "Plan one approach",
          createdAt: "2026-12-26T00:00:00Z",
        },
        {
          id: "m_pr_2",
          chatId: "grp:proj_demo:req_1",
          botId: "b2",
          senderType: "bot",
          senderName: "Model Two",
          text: "Plan two approach",
          createdAt: "2026-12-26T00:01:00Z",
        },
      ],
    };
    const renderCases = [
      { name: "PromptPresetModal", props: { open: true, target: { scope: "topic", chatId: "test", title: "Demo" } } },
      { name: "ProjectMemoryModal", props: {} },
      { name: "PeerReviewModal", props: {} },
      { name: "AppUpdateModal", props: {} },
      { name: "SafetyGateModal", props: {} },
      { name: "TopicOutlinePopover", props: { open: true } },
      { name: "SidebarModelPickerModal", props: { open: true } },
      { name: "SettingsModal", props: { open: true } },
      { name: "SettingsModal", props: { open: true, initialTab: "models" } },
      { name: "SettingsModal", props: { open: true, initialTab: "api" } },
      { name: "SettingsModal", props: { open: true, initialTab: "backup" } },
      { name: "SettingsModal", props: { open: true, initialTab: "sync" } },
      { name: "QuickSwitchModal", props: { open: true } },
      { name: "ProjectModal", props: { open: true } },
      { name: "Sidebar", props: {} },
      { name: "Composer", props: {} },
      { name: "MessageList", props: {} },
    ];
    for (const { name, props } of renderCases) {
      const { default: component } = await vite.ssrLoadModule(`/src/components/${name}.vue`);
      for (const locale of ["en", "zh-CN"]) {
        setLocale(locale);
        const app = createSSRApp(component, props);
        app.use(pinia);
        const html = await renderToString(app);
        assert.ok(html.length > 100, name);
        assert.equal(/\p{Script=Han}/u.test(html), locale === "zh-CN", `${name} (${JSON.stringify(props)})`);
      }
    }
  } finally {
    await vite.close();
  }
});
