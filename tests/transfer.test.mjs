import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBotHandleLookup,
  buildMarkdownMinutes,
  buildProjectExportV2,
  buildTopicExportV1,
  dedupeProjectName,
  dedupeTitle,
  extractRepoHint,
  materializeImportedMessages,
  parseTransferBundle,
  remapModelOverridesToLocalBots,
  sanitizeAttachmentUrl,
  serializeTransferBundle,
} from "../src/services/transfer.ts";

const sourceBots = [
  {
    id: "bot_win_codex",
    name: "Codex",
    avatar: "⚙️",
    color: "#3b82f6",
    host: "127.0.0.1",
    port: 0,
    token: "",
    enabled: true,
    api: { provider: "codex", keyEnv: "", model: "gpt-5", handle: "codex" },
  },
  {
    id: "bot_win_ds",
    name: "DeepSeek",
    avatar: "🐋",
    color: "#10b981",
    host: "127.0.0.1",
    port: 0,
    token: "",
    enabled: true,
    api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "ds" },
  },
];

const targetMacBots = [
  {
    id: "bot_mac_codex_99",
    name: "Codex Mac",
    avatar: "🧩",
    color: "#6366f1",
    host: "127.0.0.1",
    port: 0,
    token: "",
    enabled: true,
    api: { provider: "codex", keyEnv: "", model: "gpt-5", handle: "Codex" },
  },
];

test("extractRepoHint safely strips OS paths and preserves repo folder name only", () => {
  assert.equal(extractRepoHint("C:\\Dev\\mayflower\\"), "mayflower");
  assert.equal(extractRepoHint("/Users/alice/workspace/mayflower/"), "mayflower");
  assert.equal(extractRepoHint("C:\\"), "");
  assert.equal(extractRepoHint("/"), "");
  assert.equal(extractRepoHint(""), "");
  assert.equal(
    sanitizeAttachmentUrl("http://127.0.0.1:9001/files/a.png?token=secret123&dl=1"),
    "http://127.0.0.1:9001/files/a.png?dl=1",
  );
});

test("buildTopicExportV1 exports isolated topic messages with LF newlines and zero project leak", () => {
  const { handleByBotId } = buildBotHandleLookup(sourceBots);
  const topic = {
    id: "req_1",
    projectId: "proj_1",
    groupId: "grp_default",
    title: "排查 WebSocket 断连",
    icon: "🔌",
    status: "active",
    chatId: "grp:grp_default:proj:proj_1:req:req_1",
    createdAt: "2026-12-17T01:00:00Z",
    updatedAt: "2026-12-17T02:00:00Z",
  };
  const messages = [
    {
      id: "m1",
      chatId: topic.chatId,
      senderType: "user",
      senderName: "我",
      text: "@codex 看一下连接日志",
      apiRecipients: ["bot_win_codex"],
      createdAt: "2026-12-17T01:01:00Z",
    },
    {
      id: "m2",
      chatId: topic.chatId,
      botId: "bot_win_codex",
      seqId: 42,
      senderType: "bot",
      senderName: "Codex",
      text: "建议检查 keepalive",
      reasoning: "Analyzing ping interval",
      excludeFromContext: true,
      attachments: [
        {
          attachment_id: "att_1",
          name: "log.txt",
          mime: "text/plain",
          size: 120,
          is_image: false,
          url: "http://127.0.0.1:8765/att/att_1?token=TOP_SECRET_TOK",
          botId: "bot_win_codex",
        },
      ],
      createdAt: "2026-12-17T01:02:00Z",
    },
    {
      id: "m3",
      chatId: topic.chatId,
      senderType: "system",
      kind: "context_divider",
      senderName: "系统",
      text: "阶段会议报告",
      summary: "1. 结论\n已定位 ping 超时",
      summaryMode: "meeting_report",
      useAsContextAnchor: true,
      createdAt: "2026-12-17T01:03:00Z",
    },
  ];

  const bundle = buildTopicExportV1({ topic, messages, handleByBotId });
  assert.equal(bundle.schema, "moonstone.topic_export.v1");
  assert.equal(bundle.messageCount, 3);

  const json = serializeTransferBundle(bundle);
  assert.equal(json.includes("\r\n"), false);
  assert.equal(json.includes("TOP_SECRET_TOK"), false);
  assert.equal(json.includes('"seqId"'), false);

  const parsed = parseTransferBundle(json);
  assert.equal(parsed.kind, "topic");
  assert.equal(parsed.schema, "moonstone.topic_export.v1");
  assert.equal(parsed.messages[0].apiRecipientHandles?.[0], "codex");
  assert.equal(parsed.messages[1].botHandle, "codex");
  assert.equal(parsed.messages[1].excludeFromContext, true);
  assert.equal(parsed.messages[2].useAsContextAnchor, true);

  // Verify legacy mayflower.topic_export.v1 remains importable.
  const legacyTopicJson = json.replace(
    '"moonstone.topic_export.v1"',
    '"mayflower.topic_export.v1"',
  );
  const parsedLegacyTopic = parseTransferBundle(legacyTopicJson);
  assert.equal(parsedLegacyTopic.kind, "topic");
  assert.equal(parsedLegacyTopic.schema, "mayflower.topic_export.v1");
});

test("buildProjectExportV2 preserves settings, strips OS paths, and supports v1 backward import", () => {
  const { handleByBotId } = buildBotHandleLookup(sourceBots);
  const project = {
    id: "proj_win",
    groupId: "grp_default",
    name: "Mayflower",
    icon: "🚢",
    workDir: "C:\\Dev\\mayflower",
    background: "Tauri 2 + Vue 3 workspace",
    writeDirs: ["C:\\Dev\\mayflower"],
    archived: false,
    createdAt: "2026-12-17T01:00:00Z",
    updatedAt: "2026-12-17T02:00:00Z",
  };
  const req = {
    id: "req_a",
    projectId: "proj_win",
    groupId: "grp_default",
    title: "v0.6.1 需求评审",
    icon: "📌",
    status: "active",
    chatId: "grp:grp_default:proj:proj_win:req:req_a",
    createdAt: "2026-12-17T01:00:00Z",
    updatedAt: "2026-12-17T01:30:00Z",
  };

  const v2 = buildProjectExportV2({
    project,
    topics: [req],
    messagesByChat: {
      [req.chatId]: [
        {
          id: "orig_1",
          chatId: req.chatId,
          botId: "bot_win_codex",
          seqId: 77,
          senderType: "bot",
          senderName: "Codex",
          text: "Init design",
          createdAt: "2026-12-17T01:01:00Z",
        },
        {
          id: "orig_2",
          chatId: req.chatId,
          senderType: "user",
          senderName: "我",
          text: "追问细节",
          replyTo: { messageId: "orig_1", senderName: "Codex", excerpt: "Init design" },
          createdAt: "2026-12-17T01:02:00Z",
        },
      ],
    },
    handleByBotId,
    projectModelOverrides: { bot_win_codex: "gpt-5.2" },
    topicModelOverridesByChat: { [req.chatId]: { bot_win_ds: "deepseek-reasoner" } },
    chatSystemPrompts: { [req.chatId]: "严格输出结论" },
    includeProjectBgByChat: { [req.chatId]: true },
    shareGroupContextByChat: { [req.chatId]: false },
  });

  const serialized = serializeTransferBundle(v2);
  assert.equal(serialized.includes("C:\\\\Dev\\\\mayflower"), false);
  const parsed = parseTransferBundle(serialized);
  assert.equal(parsed.kind, "project");
  assert.equal(parsed.schema, "moonstone.project_export.v2");

  // Verify legacy mayflower.project_export.v2 remains importable.
  const legacyV2 = parseTransferBundle(
    serialized.replace('"moonstone.project_export.v2"', '"mayflower.project_export.v2"'),
  );
  assert.equal(legacyV2.kind, "project");
  assert.equal(legacyV2.schema, "mayflower.project_export.v2");
  assert.equal(parsed.project.workDir, "");
  assert.deepEqual(parsed.project.writeDirs, []);
  assert.equal(parsed.project.repoHint, "mayflower");
  assert.equal(parsed.settings.projectModelOverrides?.codex, "gpt-5.2");
  assert.equal(parsed.topics[0].settings?.systemPrompt, "严格输出结论");
  assert.equal(parsed.topics[0].settings?.includeProjectBg, true);
  assert.equal(parsed.topics[0].settings?.shareGroupContext, false);
  assert.equal(parsed.topics[0].settings?.modelOverrides?.ds, "deepseek-reasoner");

  // Materialize onto macOS target with different bot UUIDs
  let seq = 0;
  const { messages: importedMsgs, matchedHandles } = materializeImportedMessages({
    messages: parsed.topics[0].messages,
    newChatId: "grp:grp_default:proj:proj_mac:req:req_mac",
    makeId: (prefix) => `${prefix}_new_${++seq}`,
    bots: targetMacBots,
  });
  assert.deepEqual(matchedHandles, ["codex"]);
  assert.equal(importedMsgs[0].seqId, undefined);
  assert.equal(importedMsgs[0].botId, "bot_mac_codex_99");
  assert.equal(importedMsgs[0].senderAvatar, "🧩");
  assert.equal(importedMsgs[1].replyTo?.messageId, importedMsgs[0].id);

  const remappedProjectModels = remapModelOverridesToLocalBots(
    parsed.settings.projectModelOverrides,
    targetMacBots,
  );
  assert.deepEqual(remappedProjectModels, { bot_mac_codex_99: "gpt-5.2" });

  // Verify legacy v1 import compatibility strips workDir and extracts repoHint
  const legacyV1 = JSON.stringify({
    schema: "mayflower.project_export.v1",
    exportedAt: "2026-12-10T00:00:00Z",
    project: {
      id: "old_proj",
      groupId: "grp_default",
      name: "LegacyRepo",
      workDir: "D:\\Work\\legacy-app",
      background: "old bg",
      writeDirs: ["D:\\Work\\legacy-app"],
      archived: false,
      createdAt: "2026-12-10T00:00:00Z",
      updatedAt: "2026-12-10T00:00:00Z",
    },
    topicCount: 1,
    totalMessages: 0,
    topics: [],
  });
  const parsedV1 = parseTransferBundle(legacyV1);
  assert.equal(parsedV1.kind, "project");
  assert.equal(parsedV1.schema, "mayflower.project_export.v1");
  assert.equal(parsedV1.project.workDir, "");
  assert.deepEqual(parsedV1.project.writeDirs, []);
  assert.equal(parsedV1.project.repoHint, "legacy-app");
});

test("dedupe helpers and invalid JSON rejection work as expected", () => {
  assert.equal(dedupeTitle("需求讨论", ["其它"]), "需求讨论");
  assert.equal(dedupeTitle("需求讨论", ["需求讨论"]), "需求讨论 (导入)");
  assert.equal(dedupeTitle("需求讨论", ["需求讨论", "需求讨论 (导入)"]), "需求讨论 (导入 2)");
  assert.equal(dedupeProjectName("Mayflower", ["mayflower"]), "Mayflower (导入)");

  assert.throws(() => parseTransferBundle(""), /为空/);
  assert.throws(() => parseTransferBundle("{bad"), /解析失败/);
  assert.throws(() => parseTransferBundle('{"schema":"unknown.v9"}'), /不支持的导出包版本/);
});

test("buildMarkdownMinutes exports readable Markdown with reasoning toggle and long attachment folding", () => {
  const longBody = Array.from({ length: 26 }, (_, i) => `line ${i + 1}`).join("\n");
  const md = buildMarkdownMinutes({
    title: "发布评审纪要",
    projectName: "Mayflower",
    includeReasoning: false,
    foldLongAttachments: true,
    messages: [
      {
        id: "m1",
        chatId: "c1",
        senderType: "user",
        senderName: "我",
        text: `请审阅：\n附件文件 \`src/app.ts\` 内容如下：\n\`\`\`ts\n${longBody}\n\`\`\``,
        createdAt: "2026-12-17T01:00:00Z",
      },
      {
        id: "m2",
        chatId: "c1",
        senderType: "bot",
        senderName: "Codex",
        modelName: "gpt-5",
        reasoning: "SECRET_HIDDEN_REASONING",
        text: "审查通过",
        createdAt: "2026-12-17T01:01:00Z",
      },
    ],
  });
  assert.ok(md.startsWith("# 发布评审纪要"));
  assert.ok(md.includes("<summary>📄 附件 `src/app.ts`（共 26 行）</summary>"));
  assert.equal(md.includes("SECRET_HIDDEN_REASONING"), false);
  assert.ok(md.includes("审查通过"));
});

test("R-24 BASE-02: 2,001 & 10,000-message concurrent-modification snapshot exports + 1,000-message (998 normal / 2 degraded) partial export gating", async () => {
  const { createServer } = await import("vite");
  const { createPinia, setActivePinia } = await import("pinia");
  const { buildSyntheticTopicHistory, toStoredMessageDtos } = await import(
    "./helpers/historyFixtures.mjs"
  );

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
    const { parseTransferBundle } = await vite.ssrLoadModule("/src/services/transfer.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");

    // 1. Test 2,001 and 10,000 message exports under concurrent mid-export mutations across Project JSON (with empty topic), Topic JSON, and Topic Markdown
    for (const sampleSize of [2001, 10_000]) {
      const chatMain = `req:default:proj_exp:req_${sampleSize}`;
      const chatEmpty = `req:default:proj_exp:req_empty_${sampleSize}`;
      const baseHistory = buildSyntheticTopicHistory({
        chatId: chatMain,
        totalCount: sampleSize,
        anchorAtIndex: 40,
      });
      nativeBridge.resetFallbackMessageStoreForTests({
        [chatMain]: toStoredMessageDtos(baseHistory),
        [chatEmpty]: [],
      });

      const pinia = createPinia();
      setActivePinia(pinia);
      const store = useWorkbenchStore();
      store.bots = sourceBots;
      store.groups = [{ id: "default", name: "Group Chats", botIds: ["bot_win_codex", "bot_win_ds"] }];
      store.projects = [
        {
          id: "proj_exp",
          groupId: "default",
          name: `ScaleProject_${sampleSize}`,
          icon: "📦",
          workDir: "C:\\Dev\\synthetic-repo",
          background: "Desensitized background",
          writeDirs: [],
          archived: false,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ];
      store.requirements = [
        {
          id: `req_${sampleSize}`,
          projectId: "proj_exp",
          groupId: "default",
          title: `MainTopic_${sampleSize}`,
          icon: "💬",
          status: "active",
          chatId: chatMain,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        {
          id: `req_empty_${sampleSize}`,
          projectId: "proj_exp",
          groupId: "default",
          title: "EmptyCompanionTopic",
          icon: "💬",
          status: "active",
          chatId: chatEmpty,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ];

      const concurrentMutator = async () => {
        // Mid-export concurrent append, edit, and delete on underlying persistence
        await nativeBridge.persistMessage({
          id: "msg_concurrent_after",
          chatId: chatMain,
          senderType: "user",
          senderName: "You",
          text: "POST_SNAPSHOT_INSERT",
          createdAt: "2099-12-31T00:00:00.000Z",
        });
        await nativeBridge.persistMessage({
          ...baseHistory[700],
          text: "MUTATED_MID_EXPORT_701",
        });
        await nativeBridge.deletePersistedMessagesByIds(chatMain, [baseHistory[1500].id]);
        await nativeBridge.persistMessage({
          id: "msg_empty_late",
          chatId: chatEmpty,
          senderType: "user",
          senderName: "You",
          text: "LATE_EMPTY_INSERT",
          createdAt: "2099-12-31T00:00:00.000Z",
        });
      };

      const savedProj = await store.exportProjectToJson("proj_exp", {
        onAfterFirstBatchForTests: concurrentMutator,
      });
      assert.ok(savedProj);
      assert.equal(store.pendingPartialExport, null);

      const artifacts = nativeBridge.getExportedArtifactsForTests();
      assert.equal(artifacts.length, 1);
      const parsedProj = parseTransferBundle(artifacts[0].content);
      assert.equal(parsedProj.kind, "project");
      assert.equal(parsedProj.topics.length, 2, "empty topic must also be included in Project JSON");
      assert.equal(parsedProj.topics[0].messages.length, sampleSize);
      assert.equal(parsedProj.topics[1].messages.length, 0);
      assert.equal(parsedProj.topics[0].messages[700].text, baseHistory[700].text);
      assert.equal(parsedProj.topics[0].messages[1500].id, baseHistory[1500].id);

      // Re-seed clean sample and verify Topic JSON & Topic Markdown under concurrent mutations
      nativeBridge.resetFallbackMessageStoreForTests({
        [chatMain]: toStoredMessageDtos(baseHistory),
      });
      const savedTopicJson = await store.exportTopicToJson(`req_${sampleSize}`, {
        onAfterFirstBatchForTests: concurrentMutator,
      });
      assert.ok(savedTopicJson);

      nativeBridge.resetFallbackMessageStoreForTests({
        [chatMain]: toStoredMessageDtos(baseHistory),
      });
      const savedTopicMd = await store.exportTopicToMarkdown(`req_${sampleSize}`, {
        onAfterFirstBatchForTests: concurrentMutator,
      });
      assert.ok(savedTopicMd);
      const topicArtifacts = nativeBridge.getExportedArtifactsForTests();
      assert.equal(topicArtifacts.length, 1);
      assert.ok(topicArtifacts[0].content.includes(`MainTopic_${sampleSize}`));
      assert.ok(!topicArtifacts[0].content.includes("POST_SNAPSHOT_INSERT"));
      assert.ok(!topicArtifacts[0].content.includes("MUTATED_MID_EXPORT_701"));
    }

    // 2. Test 1,000 messages with 2 degraded JSON records (998 normal / 2 degraded):
    //    - Must NOT report full success or create file without user confirmation
    //    - Cancel leaves zero finished artifacts
    //    - Confirm marks both artifact and toast as Partial Export with exact missing/degraded details
    const chatDeg = "req:default:proj_deg:req_1000";
    const history1000 = buildSyntheticTopicHistory({
      chatId: chatDeg,
      totalCount: 1000,
    });
    nativeBridge.resetFallbackMessageStoreForTests({
      [chatDeg]: toStoredMessageDtos(history1000, [12, 744]),
    });

    const pinia2 = createPinia();
    setActivePinia(pinia2);
    const store2 = useWorkbenchStore();
    store2.bots = sourceBots;
    store2.groups = [{ id: "default", name: "Group Chats", botIds: ["bot_win_codex"] }];
    store2.projects = [
      {
        id: "proj_deg",
        groupId: "default",
        name: "DegradedSampleProj",
        icon: "🧪",
        workDir: "",
        background: "",
        writeDirs: [],
        archived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    store2.requirements = [
      {
        id: "req_1000",
        projectId: "proj_deg",
        groupId: "default",
        title: "DegradedTopic1000",
        icon: "💬",
        status: "active",
        chatId: chatDeg,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    // Attempt Topic JSON export -> blocked awaiting user confirmation (998 normal, 2 degraded)
    const firstAttempt = await store2.exportTopicToJson("req_1000");
    assert.equal(firstAttempt, null);
    assert.ok(store2.pendingPartialExport);
    assert.equal(store2.pendingPartialExport.summary.normalCount, 998);
    assert.equal(store2.pendingPartialExport.summary.degradedCount, 2);
    assert.equal(store2.pendingPartialExport.summary.failedCount, 0);
    assert.deepEqual(
      store2.pendingPartialExport.summary.degradedItems.map((d) => d.messageId),
      ["msg_00012", "msg_00744"],
    );
    assert.equal(nativeBridge.getExportedArtifactsForTests().length, 0);

    // User cancels partial export -> zero artifacts created!
    store2.cancelPendingPartialExport();
    assert.equal(store2.pendingPartialExport, null);
    assert.equal(nativeBridge.getExportedArtifactsForTests().length, 0);

    // User triggers again and explicitly confirms partial export (Topic JSON + Topic Markdown)
    await store2.exportTopicToJson("req_1000");
    const confirmedJsonPath = await store2.confirmPendingPartialExport();
    assert.ok(confirmedJsonPath);
    assert.match(confirmedJsonPath, /partial/);
    assert.match(store2.toastMessage || "", /998/);
    assert.match(store2.toastMessage || "", /2/);

    await store2.exportTopicToMarkdown("req_1000");
    assert.ok(store2.pendingPartialExport);
    const confirmedMdPath = await store2.confirmPendingPartialExport();
    assert.ok(confirmedMdPath);

    const partialArtifacts = nativeBridge.getExportedArtifactsForTests();
    assert.equal(partialArtifacts.length, 2);
    const rawTopicBundle = JSON.parse(partialArtifacts[0].content);
    assert.equal(rawTopicBundle.exportStatus, "partial");
    assert.equal(rawTopicBundle.exportIntegrity.normalCount, 998);
    assert.equal(rawTopicBundle.exportIntegrity.degradedCount, 2);
    const degradedRow12 = rawTopicBundle.messages.find((m) => m.id === "msg_00012");
    assert.equal(degradedRow12.parseDegraded, true);
    assert.ok(partialArtifacts[1].content.includes("998"));
    assert.ok(partialArtifacts[1].content.includes("msg_00012"));
    assert.ok(partialArtifacts[1].content.includes("msg_00744"));
  } finally {
    await vite.close();
    if (!hadWindow) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});
