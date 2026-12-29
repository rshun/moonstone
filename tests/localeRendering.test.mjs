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
    store.onboardingModalOpen = true;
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
    store.peerReviewsByMessageId.m_pr_review_demo = {
      reviewId: "pr_demo_1",
      reviewMessageId: "m_pr_review_demo",
      chatId: "grp:proj_demo:req_1",
      triggerQuestionExcerpt: "Compare design trade-offs",
      criteria: "comprehensive",
      shuffled: true,
      shareGroupContextWasOff: false,
      hadScopedExcludedInput: false,
      solutions: [
        {
          label: "A",
          messageId: "m_pr_1",
          versionId: "v1:m_pr_1",
          versionIndex: 1,
          authorBotId: "b1",
          authorName: "Model One",
          originalChars: 80,
          sentChars: 80,
        },
        {
          label: "B",
          messageId: "m_pr_2",
          versionId: "v1:m_pr_2",
          versionIndex: 1,
          authorBotId: "b2",
          authorName: "Model Two",
          originalChars: 90,
          sentChars: 90,
        },
      ],
      critiques: [
        {
          slotLabel: "#1",
          reviewerBotId: "b1",
          reviewerName: "Model One",
          assignedLabels: ["B"],
          excludedOwnLabels: ["A"],
          status: "completed",
          text: "- Guard null input before parsing",
        },
      ],
      verdict: {
        judgeBotId: "b2",
        judgeName: "Model Two",
        status: "completed",
        text: "1. **Divergences**\n- Handle retry backoff explicitly\nRECOMMENDED_PLAN: A",
        recommendedLabel: "A",
        absentSlots: [],
      },
      createdAt: "2026-12-27T00:00:00Z",
      updatedAt: "2026-12-27T00:01:00Z",
    };
    store.peerReviewFixDraftModalMsgId = "m_pr_review_demo";
    store.docExtractModalState = {
      open: true,
      chatId: "grp:default:proj:proj_demo:req:req_fork_demo",
      loading: false,
      editingDocId: null,
      result: {
        status: "ok",
        docKind: "pdf",
        fileName: "spec.pdf",
        fileSizeBytes: 24576,
        totalPages: 3,
        parsedPageCount: 3,
        catalogTruncated: false,
        pages: [
          { pageNumber: 1, text: "Introduction and Goals", charCount: 22, hasImages: false, isEmpty: false },
          { pageNumber: 2, text: "", charCount: 0, hasImages: true, isEmpty: true },
          { pageNumber: 3, text: "Security Boundaries", charCount: 19, hasImages: false, isEmpty: false },
        ],
        emptyPageNumbers: [2],
        sections: [],
        fullText: "Introduction and Goals\n\nSecurity Boundaries",
        totalChars: 41,
        parseDurationMs: 12,
        errorDetail: null,
      },
    };
    store.requirements.push({
      id: "req_fork_demo",
      projectId: "proj_demo",
      groupId: "default",
      title: "Branch Demo",
      icon: "🌿",
      status: "active",
      chatId: "grp:default:proj:proj_demo:req:req_fork_demo",
      forkOrigin: {
        parentRequirementId: "req_missing_parent",
        parentChatId: "grp:default:proj:proj_demo:req:req_missing_parent",
        parentTopicTitle: "Original Spec",
        forkPointMessageId: "m_pr_1",
        forkPointExcerpt: "Initial design baseline",
        forkedAt: "2026-12-27T00:02:00Z",
      },
      createdAt: "2026-12-27T00:02:00Z",
      updatedAt: "2026-12-27T00:02:00Z",
    });
    store.activeTarget = {
      kind: "requirement",
      projectId: "proj_demo",
      requirementId: "req_fork_demo",
    };
    store.writeTaskRecords = [
      {
        attemptId: "att_demo_unknown",
        taskId: "task_demo_unknown",
        attemptSeq: 1,
        projectId: "proj_demo",
        projectName: "Moonstone Demo",
        chatId: "grp:default:proj:proj_demo:req:req_fork_demo",
        requirementId: "req_fork_demo",
        requirementTitle: "Branch Demo",
        botId: "bot_a",
        botName: "Alpha",
        provider: "codex",
        stepId: "chat_write",
        stepLabel: "Alpha",
        rwMode: "write",
        phase: "unknown",
        leaseId: "recovery_lease_att_demo_unknown",
        workDir: "/workspace/demo",
        writeDirs: ["/workspace/demo"],
        requestId: "req_1",
        pid: 4242,
        processStartedAt: "2026-12-27T00:03:00Z",
        lastEvidence: "unverified_after_restart_from_running",
        terminalRecordedAt: null,
        startedAt: "2026-12-27T00:03:00Z",
        updatedAt: "2026-12-27T00:04:00Z",
      },
    ];
    const renderCases = [
      { name: "PromptPresetModal", props: { open: true, target: { scope: "topic", chatId: "test", title: "Demo" } } },
      { name: "ProjectMemoryModal", props: {} },
      { name: "PeerReviewModal", props: {} },
      { name: "PeerReviewFixDraftModal", props: {} },
      { name: "DocExtractModal", props: {} },
      { name: "TaskDrawer", props: { open: true } },
      { name: "ChatHeader", props: {} },
      { name: "AppUpdateModal", props: {} },
      { name: "AiOnboardingModal", props: {} },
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
