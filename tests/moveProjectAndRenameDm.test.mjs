import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createServer } from "vite";

import {
  hasProjectNameConflict,
  resolveChatGroupId,
  resolveChatScopeInfo,
  suggestMovedProjectName,
  validateChatDispatchTarget,
} from "../src/services/workspace.ts";
import { buildContextPlan } from "../src/services/contextPipeline.ts";
import { mergeSyncStates } from "../src/services/syncEngine.ts";

test("suggestMovedProjectName & hasProjectNameConflict: case-insensitive detection and spaced 'Amazon (2)' numbering", () => {
  assert.equal(hasProjectNameConflict("Amazon", ["Shopify", "eBay"]), false);
  assert.equal(hasProjectNameConflict("amazon", ["Amazon"]), true);
  assert.equal(hasProjectNameConflict("  AMAZON  ", ["amazon"]), true);

  assert.deepEqual(suggestMovedProjectName("Amazon", ["Shopify"]), {
    conflict: false,
    suggestedName: "Amazon",
  });
  assert.deepEqual(suggestMovedProjectName("Amazon", ["Amazon"]), {
    conflict: true,
    suggestedName: "Amazon (2)",
  });
  assert.deepEqual(suggestMovedProjectName("Amazon", ["amazon", "Amazon (2)"]), {
    conflict: true,
    suggestedName: "Amazon (3)",
  });
  // Moving an already-numbered project into a scope that also has "Amazon (2)" avoids "Amazon (2) (2)"
  assert.deepEqual(suggestMovedProjectName("Amazon (2)", ["Amazon (2)"]), {
    conflict: true,
    suggestedName: "Amazon (3)",
  });
});

test("resolveChatScopeInfo, resolveChatGroupId & validateChatDispatchTarget: dynamic scope routing across DM <-> DM <-> Group moves", () => {
  const botA = {
    id: "mdl_a",
    name: "Model A",
    avatar: "🅰️",
    color: "#3b82f6",
    host: "127.0.0.1",
    port: 0,
    token: "",
    enabled: true,
    api: { provider: "deepseek", keyEnv: "", model: "deepseek-chat", handle: "model-a" },
  };
  const botB = {
    id: "mdl_b",
    name: "Model B",
    avatar: "🅱️",
    color: "#10a37f",
    host: "127.0.0.1",
    port: 0,
    token: "",
    enabled: true,
    api: { provider: "anthropic", keyEnv: "", model: "claude-sonnet-4-5", handle: "model-b" },
  };
  const botOutsider = {
    id: "mdl_c",
    name: "Model C",
    avatar: "🅲",
    color: "#f59e0b",
    host: "127.0.0.1",
    port: 0,
    token: "",
    enabled: true,
    api: { provider: "compatible", keyEnv: "", model: "gpt-5", handle: "model-c" },
  };
  const groups = [
    { id: "default", name: "Group", botIds: ["mdl_a", "mdl_b"], mode: "mention", maxTurns: 4 },
  ];

  // Topic originally created under botA's DM: chatId starts with "dm:mdl_a:..."
  const immutableChatId = "dm:mdl_a:proj:proj_amz:req:req_1";

  // 1) Moved from DM(botA) -> DM(botB)
  const projInB = {
    id: "proj_amz",
    groupId: "dm:mdl_b",
    name: "Amazon",
    workDir: "",
    background: "",
    writeDirs: [],
    archived: false,
    createdAt: "2026-12-31T00:00:00Z",
    updatedAt: "2026-12-31T01:00:00Z",
  };
  const reqInB = {
    id: "req_1",
    projectId: "proj_amz",
    groupId: "dm:mdl_b",
    title: "Topic 1",
    status: "active",
    chatId: immutableChatId,
    createdAt: "2026-12-31T00:00:00Z",
    updatedAt: "2026-12-31T01:00:00Z",
  };

  const scopeInB = resolveChatScopeInfo(immutableChatId, [reqInB]);
  assert.equal(scopeInB.isPrivate, true);
  assert.equal(scopeInB.isTopicChat, true);
  assert.equal(scopeInB.ownerBotId, "mdl_b");
  assert.equal(resolveChatGroupId(immutableChatId, [reqInB], groups), null);

  const checkOldOwner = validateChatDispatchTarget({
    botId: "mdl_a",
    chatId: immutableChatId,
    bots: [botA, botB, botOutsider],
    groups,
    requirements: [reqInB],
    projects: [projInB],
    isOnline: () => true,
  });
  assert.equal(checkOldOwner.ok, false);
  if (!checkOldOwner.ok) assert.equal(checkOldOwner.reason, "not_member");

  const checkNewOwner = validateChatDispatchTarget({
    botId: "mdl_b",
    chatId: immutableChatId,
    bots: [botA, botB, botOutsider],
    groups,
    requirements: [reqInB],
    projects: [projInB],
    isOnline: () => true,
  });
  assert.equal(checkNewOwner.ok, true);
  if (checkNewOwner.ok) assert.equal(checkNewOwner.isPrivate, true);

  // 2) Moved from DM(botB) -> Group("default") (chatId still starts with "dm:mdl_a:...")
  const projInGrp = { ...projInB, groupId: "default" };
  const reqInGrp = { ...reqInB, groupId: "default" };
  const scopeInGrp = resolveChatScopeInfo(immutableChatId, [reqInGrp]);
  assert.equal(scopeInGrp.isPrivate, false);
  assert.equal(scopeInGrp.isTopicChat, true);
  assert.equal(scopeInGrp.groupId, "default");
  assert.equal(resolveChatGroupId(immutableChatId, [reqInGrp], groups), "default");

  const checkGrpMember = validateChatDispatchTarget({
    botId: "mdl_b",
    chatId: immutableChatId,
    bots: [botA, botB, botOutsider],
    groups,
    requirements: [reqInGrp],
    projects: [projInGrp],
    isOnline: () => true,
  });
  assert.equal(checkGrpMember.ok, true);
  if (checkGrpMember.ok) {
    assert.equal(checkGrpMember.isPrivate, false);
    assert.equal(checkGrpMember.groupId, "default");
  }

  const checkGrpOutsider = validateChatDispatchTarget({
    botId: "mdl_c",
    chatId: immutableChatId,
    bots: [botA, botB, botOutsider],
    groups,
    requirements: [reqInGrp],
    projects: [projInGrp],
    isOnline: () => true,
  });
  assert.equal(checkGrpOutsider.ok, false);
  if (!checkGrpOutsider.ok) assert.equal(checkGrpOutsider.reason, "not_member");

  // 3) Reverse move: Group-born topic ("grp:default:...") moved into DM(botA)
  const grpBornChatId = "grp:default:proj:proj_rev:req:req_rev";
  const projRev = { ...projInB, id: "proj_rev", groupId: "dm:mdl_a" };
  const reqRev = { ...reqInB, id: "req_rev", projectId: "proj_rev", groupId: "dm:mdl_a", chatId: grpBornChatId };
  assert.equal(resolveChatGroupId(grpBornChatId, [reqRev], groups), null);

  const checkRevOwner = validateChatDispatchTarget({
    botId: "mdl_a",
    chatId: grpBornChatId,
    bots: [botA, botB],
    groups,
    requirements: [reqRev],
    projects: [projRev],
    isOnline: () => true,
  });
  assert.equal(checkRevOwner.ok, true);
  if (checkRevOwner.ok) assert.equal(checkRevOwner.isPrivate, true);

  const checkRevOther = validateChatDispatchTarget({
    botId: "mdl_b",
    chatId: grpBornChatId,
    bots: [botA, botB],
    groups,
    requirements: [reqRev],
    projects: [projRev],
    isOnline: () => true,
  });
  assert.equal(checkRevOther.ok, false);
  if (!checkRevOther.ok) assert.equal(checkRevOther.reason, "not_member");
});

test("buildContextPlan & mergeSyncStates: cross-model history relay on moved private topics and sync groupId propagation", () => {
  const topicChatId = "dm:bot_a:proj:p1:req:r1";
  const history = [
    {
      id: "u1",
      chatId: topicChatId,
      senderType: "user",
      senderName: "Me",
      text: "Analyze Amazon Q4 FBA storage fees",
      apiRecipients: ["bot_a"],
      createdAt: "2026-12-31T01:00:00Z",
    },
    {
      id: "b1",
      chatId: topicChatId,
      botId: "bot_a",
      senderType: "bot",
      senderName: "Model A",
      text: "Peak season FBA storage surcharge starts in October.",
      triggerMessageId: "u1",
      createdAt: "2026-12-31T01:00:05Z",
    },
  ];

  // Unshared private topic keeps strict recipient isolation
  const isolatedPlan = buildContextPlan(history, "bot_b", topicChatId, {
    isPrivate: true,
    shareGroupContext: false,
    draftMessage: { text: "What should our inventory cap be?" },
  });
  const isolatedJoined = isolatedPlan.turns.map((t) => t.content).join("\n");
  assert.equal(isolatedJoined.includes("Peak season FBA storage surcharge"), false);

  // Bare DM ("dm:bot_b") never shares even if shareGroupContext is mistakenly true
  const bareDmHistory = history.map((m) => ({ ...m, chatId: "dm:bot_b" }));
  const bareDmPlan = buildContextPlan(bareDmHistory, "bot_b", "dm:bot_b", {
    isPrivate: true,
    shareGroupContext: true,
    draftMessage: { text: "Hello" },
  });
  assert.equal(
    bareDmPlan.turns.map((t) => t.content).join("\n").includes("Peak season FBA storage surcharge"),
    false,
  );

  // Moved private topic with shareGroupContext=true relays prior Model A history to Model B
  const relayedPlan = buildContextPlan(history, "bot_b", topicChatId, {
    isPrivate: true,
    shareGroupContext: true,
    draftMessage: { text: "What should our inventory cap be?" },
  });
  const relayedJoined = relayedPlan.turns.map((t) => t.content).join("\n");
  assert.equal(relayedJoined.includes("Analyze Amazon Q4 FBA storage fees"), true);
  assert.equal(relayedJoined.includes("Peak season FBA storage surcharge"), true);

  // SyncEngine detects groupId move changes
  const merged = mergeSyncStates({
    localProjects: [
      {
        id: "p1",
        groupId: "dm:bot_a",
        name: "Amazon",
        workDir: "",
        background: "",
        writeDirs: [],
        archived: false,
        createdAt: "2026-12-31T00:00:00Z",
        updatedAt: "2026-12-31T01:00:00Z",
      },
    ],
    localRequirements: [
      {
        id: "r1",
        projectId: "p1",
        groupId: "dm:bot_a",
        title: "Topic 1",
        status: "active",
        chatId: topicChatId,
        createdAt: "2026-12-31T00:00:00Z",
        updatedAt: "2026-12-31T01:00:00Z",
      },
    ],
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
        deviceId: "dev_remote",
        updatedAt: "2026-12-31T02:00:00Z",
        projects: [
          {
            id: "p1",
            groupId: "default",
            name: "Amazon (2)",
            workDir: "",
            background: "",
            writeDirs: [],
            archived: false,
            createdAt: "2026-12-31T00:00:00Z",
            updatedAt: "2026-12-31T02:00:00Z",
          },
        ],
        requirements: [
          {
            id: "r1",
            projectId: "p1",
            groupId: "default",
            title: "Topic 1",
            status: "active",
            chatId: topicChatId,
            createdAt: "2026-12-31T00:00:00Z",
            updatedAt: "2026-12-31T02:00:00Z",
          },
        ],
      },
    ],
  });
  assert.equal(merged.changed, true);
  assert.equal(merged.projects[0].groupId, "default");
  assert.equal(merged.projects[0].name, "Amazon (2)");
  assert.equal(merged.requirements[0].groupId, "default");
});

test("workbench store & MoveProjectModal SSR: rename direct chat + bidirectional project move with conflict rename & busy guard", async () => {
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const bridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { dmChatId } = await vite.ssrLoadModule("/src/utils/id.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { default: MoveProjectModal } = await vite.ssrLoadModule(
      "/src/components/MoveProjectModal.vue",
    );
    const { default: Sidebar } = await vite.ssrLoadModule("/src/components/Sidebar.vue");

    bridge.resetFallbackMessageStoreForTests();
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    await store.bootstrap();

    // Enable two models (Model A in sidebar, Model B initially hidden from sidebar)
    const resA = await store.toggleEngineModelEnabled("deepseek", "deepseek-chat", true, {
      inSidebar: true,
      addToDefaultGroup: true,
    });
    const resB = await store.toggleEngineModelEnabled("anthropic", "claude-sonnet-4-5", true, {
      inSidebar: false,
      addToDefaultGroup: true,
    });
    assert.equal(resA.ok && Boolean(resA.entry), true);
    assert.equal(resB.ok && Boolean(resB.entry), true);
    const botA = resA.entry;
    const botB = resB.entry;
    const origHandleA = botA.api.handle;
    const origDefaultNameA = store.getDefaultBotDisplayName(botA.id);

    // --- Requirement 1: Rename Direct Chat ---
    assert.equal(store.isBotNameCustomized(botA.id), false);
    const renamedOk = await store.renameBot(botA.id, "Amazon Seller Advisor");
    assert.equal(renamedOk, true);
    assert.equal(store.bots.find((b) => b.id === botA.id)?.name, "Amazon Seller Advisor");
    assert.equal(store.bots.find((b) => b.id === botA.id)?.api?.handle, origHandleA);
    assert.equal(store.isBotNameCustomized(botA.id), true);

    // Engine provider update must NOT overwrite custom bot display name
    const dsEngine = store.engineProviders.find((e) => e.id === "deepseek");
    await store.saveEngineProvider({ ...dsEngine, baseUrl: "https://api.deepseek.com" });
    assert.equal(store.bots.find((b) => b.id === botA.id)?.name, "Amazon Seller Advisor");

    // Persistence round-trip check
    const piniaReload = createPinia();
    setActivePinia(piniaReload);
    const storeReload = useWorkbenchStore();
    await storeReload.bootstrap();
    assert.equal(storeReload.bots.find((b) => b.id === botA.id)?.name, "Amazon Seller Advisor");

    // Restore active pinia and verify resetBotDefaultName
    setActivePinia(pinia);
    await store.resetBotDefaultName(botA.id);
    assert.equal(store.bots.find((b) => b.id === botA.id)?.name, origDefaultNameA);
    assert.equal(store.isBotNameCustomized(botA.id), false);
    await store.renameBot(botA.id, "Model A Custom");

    // --- Requirement 2: Move Project across DM <-> DM <-> Group with duplicate handling ---
    // Create "Amazon" under Model B first so moving "Amazon" from Model A into Model B hits a duplicate
    await store.selectDM(botB.id);
    const existingAmzInB = await store.saveProject({
      name: "Amazon",
      icon: "📦",
      workDir: "",
      background: "Existing project in B",
      writeDirs: [],
    });
    assert.equal(existingAmzInB.groupId, dmChatId(botB.id));
    await store.setModelSidebarVisible(botB.id, false);

    // Create "Amazon" under Model A with a conversation turn, writable dir, and single-owner memory
    await store.selectDM(botA.id);
    const projAmz = await store.saveProject({
      name: "Amazon",
      icon: "🛒",
      workDir: "C:/repo/amazon-ops",
      background: "US FBA Operations",
      writeDirs: ["C:/repo/amazon-ops"],
    });
    const reqAmz = store.requirements.find((r) => r.projectId === projAmz.id);
    assert.ok(reqAmz);
    const originalChatId = reqAmz.chatId;

    // Seed a persisted conversation between user and botA in this topic
    const seededMessages = [
      {
        id: "msg_u1",
        chatId: originalChatId,
        senderType: "user",
        senderName: "Me",
        text: "Calculate landed cost for SKU-101",
        apiRecipients: [botA.id],
        createdAt: "2026-12-31T03:00:00Z",
      },
      {
        id: "msg_b1",
        chatId: originalChatId,
        botId: botA.id,
        senderType: "bot",
        senderName: "Model A Custom",
        text: "Landed cost for SKU-101 is 14.20 USD per unit.",
        triggerMessageId: "msg_u1",
        createdAt: "2026-12-31T03:00:04Z",
      },
    ];
    for (const m of seededMessages) {
      await bridge.persistMessage(m);
    }
    store.messagesByChat[originalChatId] = seededMessages;

    const memItem = await store.saveProjectMemoryItem({
      projectId: projAmz.id,
      category: "decision",
      title: "Target CM3 floor",
      content: "Keep CM3 margin >= 18%",
      injectionMode: "always",
      allowedBotIds: [botA.id],
    });
    assert.ok(memItem);

    // SSR render MoveProjectModal & Sidebar in both en and zh-CN (zero Han characters in English!)
    store.openMoveProjectModal(projAmz);
    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const modalHtml = await renderToString(createSSRApp(MoveProjectModal).use(pinia));
      assert.ok(modalHtml.includes("move-project-modal"));
      assert.ok(
        modalHtml.includes("Amazon (2)"),
        "MoveProjectModal must prefill suggested 'Amazon (2)' when destination already has 'Amazon'",
      );
      if (loc === "en") {
        assert.equal(
          /\p{Script=Han}/u.test(modalHtml),
          false,
          "English MoveProjectModal SSR must contain zero Chinese characters",
        );
      }
      const sidebarHtml = await renderToString(createSSRApp(Sidebar).use(pinia));
      assert.ok(sidebarHtml.includes("Model A Custom"));
    }

    // Busy guard blocks moving while a write lock is held
    store.projectLocks[projAmz.id] = {
      project_id: projAmz.id,
      requirement_id: reqAmz.id,
      requirement_title: reqAmz.title,
      acquired_at: "2026-12-31T03:05:00Z",
    };
    assert.equal(store.isProjectBusyForMove(projAmz.id), true);
    const blockedBusy = await store.moveProjectToScope({
      projectId: projAmz.id,
      targetScope: dmChatId(botB.id),
      newName: "Amazon (2)",
    });
    assert.equal(blockedBusy.ok, false);
    assert.equal(blockedBusy.reason, "project_busy");
    delete store.projectLocks[projAmz.id];

    // Unrenamed move into Model B returns conflict + suggestedName "Amazon (2)"
    const conflictRes = await store.moveProjectToScope({
      projectId: projAmz.id,
      targetScope: dmChatId(botB.id),
    });
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.reason, "name_conflict");
    assert.equal(conflictRes.suggestedName, "Amazon (2)");

    // 1) Move DM(botA) -> DM(botB) as "Amazon (2)"
    const moveToB = await store.moveProjectToScope({
      projectId: projAmz.id,
      targetScope: dmChatId(botB.id),
      newName: "Amazon (2)",
      shareHistory: true,
    });
    assert.equal(moveToB.ok, true);
    assert.equal(moveToB.project?.name, "Amazon (2)");
    assert.equal(moveToB.project?.groupId, dmChatId(botB.id));
    assert.equal(
      store.bots.find((b) => b.id === botB.id)?.inSidebar,
      true,
      "Moving into a hidden direct model must automatically make it visible in the sidebar",
    );
    const updatedReqInB = store.requirements.find((r) => r.id === reqAmz.id);
    assert.equal(updatedReqInB?.groupId, dmChatId(botB.id));
    assert.equal(updatedReqInB?.chatId, originalChatId, "Storage chatId must remain immutable");
    assert.equal(store.isPrivate, true);
    assert.equal(store.activeBot?.id, botB.id);

    // Memory single-owner visibility migrated from [botA.id] -> [botB.id]
    const memAfterB = store.projectMemories.find((m) => m.id === memItem.id);
    assert.deepEqual(memAfterB?.allowedBotIds, [botB.id]);

    // Model B seamlessly reads prior Model A conversation history in the moved topic
    await store.selectRequirement(reqAmz.id);
    const previewInB = store.getContextPlanPreview({
      chatId: originalChatId,
      draftMessage: { text: "Now compute break-even ROAS" },
    });
    assert.ok(previewInB);
    const turnsTextB = previewInB.turns.map((t) => t.content).join("\n");
    assert.equal(turnsTextB.includes("Landed cost for SKU-101 is 14.20 USD"), true);

    // 2) Move DM(botB) -> Group("default") with resetReadOnly=true
    const moveToGroup = await store.moveProjectToScope({
      projectId: projAmz.id,
      targetScope: "default",
      newName: "Amazon",
      shareHistory: true,
      resetReadOnly: true,
    });
    assert.equal(moveToGroup.ok, true);
    assert.equal(moveToGroup.project?.groupId, "default");
    assert.equal(moveToGroup.project?.name, "Amazon");
    assert.deepEqual(moveToGroup.project?.writeDirs, []);
    assert.equal(store.isPrivate, false);
    assert.equal(store.isChatPrivate(originalChatId), false);
    assert.equal(store.isGroupContextShared(originalChatId), true);
    const memAfterGrp = store.projectMemories.find((m) => m.id === memItem.id);
    assert.equal(
      memAfterGrp?.allowedBotIds,
      undefined,
      "Single-owner private memory restriction is lifted when moved to a group",
    );

    // 3) Reverse move: Group("default") -> DM(botA)
    const moveBackToA = await store.moveProjectToScope({
      projectId: projAmz.id,
      targetScope: dmChatId(botA.id),
      newName: "Amazon",
      shareHistory: true,
    });
    assert.equal(moveBackToA.ok, true);
    assert.equal(moveBackToA.project?.groupId, dmChatId(botA.id));
    assert.equal(store.isPrivate, true);
    assert.equal(store.isChatPrivate(originalChatId), true);
    assert.equal(store.activeBot?.id, botA.id);
  } finally {
    await vite.close();
  }
});
