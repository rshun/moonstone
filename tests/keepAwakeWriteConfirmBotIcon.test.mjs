import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createServer } from "vite";

test("Prevent sleep & screen off, skip future local write confirmation, and direct model icon customization", async () => {
  const storageMap = new Map();
  const prevLocalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => {
      storageMap.set(k, String(v));
    },
    removeItem: (k) => {
      storageMap.delete(k);
    },
    clear: () => {
      storageMap.clear();
    },
  };

  const vite = await createServer({
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    appType: "custom",
    optimizeDeps: { noDiscovery: true },
  });

  try {
    const bridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { default: SettingsModal } = await vite.ssrLoadModule(
      "/src/components/SettingsModal.vue",
    );
    const { default: ExternalSendConfirmModal } = await vite.ssrLoadModule(
      "/src/components/ExternalSendConfirmModal.vue",
    );
    const { default: TaskDrawer } = await vite.ssrLoadModule(
      "/src/components/TaskDrawer.vue",
    );
    const { default: Sidebar } = await vite.ssrLoadModule("/src/components/Sidebar.vue");
    const { default: BotAvatar } = await vite.ssrLoadModule("/src/components/BotAvatar.vue");
    const { default: IconPickerPopover } = await vite.ssrLoadModule(
      "/src/components/IconPickerPopover.vue",
    );

    bridge.resetFallbackMessageStoreForTests();
    let apiCalls = 0;
    bridge.setApiChatMockForTests(async () => {
      apiCalls += 1;
      return {
        content: `Mock response #${apiCalls}`,
        durationMs: 12,
      };
    });

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    await store.bootstrap();

    // -------------------------------------------------------------------------
    // 1. Settings -> General: Prevent Sleep & Screen Off
    // -------------------------------------------------------------------------
    assert.equal(store.preventSleep, false);
    const sleepOnOk = await store.setPreventSleep(true);
    assert.equal(sleepOnOk, true);
    assert.equal(store.preventSleep, true);
    assert.equal(bridge.getLastMockPreventSleepForTests(), true);

    setLocale("zh-CN");
    const settingsHtmlZh = await renderToString(
      createSSRApp(SettingsModal, { open: true, initialTab: "general" }).use(pinia),
    );
    assert.ok(settingsHtmlZh.includes('data-testid="settings-prevent-sleep-btn"'));
    assert.ok(settingsHtmlZh.includes("防止睡眠和关闭屏幕"));
    assert.ok(settingsHtmlZh.includes('data-testid="settings-confirm-local-write-btn"'));

    setLocale("en");
    const settingsHtmlEn = await renderToString(
      createSSRApp(SettingsModal, { open: true, initialTab: "general" }).use(pinia),
    );
    assert.ok(settingsHtmlEn.includes("Prevent Sleep and Screen Off"));
    assert.ok(settingsHtmlEn.includes("Confirm before local writable (Build) execution"));
    // Strip the intentional "简体中文" language switch label before checking zero CJK leakage
    const settingsEnNoLangBtn = settingsHtmlEn.replace(/简体中文/g, "");
    assert.equal(/[\u4e00-\u9fff]/.test(settingsEnNoLangBtn), false);

    // -------------------------------------------------------------------------
    // 2. Direct Model Icon Customization & Reset
    // -------------------------------------------------------------------------
    setLocale("zh-CN");
    const dsRes = await store.toggleEngineModelEnabled("deepseek", "deepseek-chat", true, {
      inSidebar: true,
      addToDefaultGroup: true,
    });
    assert.equal(dsRes.ok && Boolean(dsRes.entry), true);
    const dsBot = dsRes.entry;
    const defaultAvatar = store.getDefaultBotAvatar(dsBot.id);
    assert.equal(defaultAvatar, "🐋");
    assert.equal(store.isBotAvatarCustomized(dsBot.id), false);
    const defaultColor = store.getDefaultBotColor(dsBot.id);
    assert.ok(/^#[0-9a-f]{6}$/i.test(defaultColor));
    assert.equal(store.isBotColorCustomized(dsBot.id), false);

    store.toastMessage = null;
    const avatarUpdated = await store.updateBotAvatar(dsBot.id, "🦊");
    assert.equal(avatarUpdated, true);
    assert.equal(store.bots.find((b) => b.id === dsBot.id)?.avatar, "🦊");
    assert.equal(store.isBotAvatarCustomized(dsBot.id), true);

    const colorUpdated = await store.updateBotColor(dsBot.id, "#E14D77");
    assert.equal(colorUpdated, true);
    assert.equal(store.bots.find((b) => b.id === dsBot.id)?.color, "#e14d77");
    assert.equal(store.isBotColorCustomized(dsBot.id), true);
    assert.equal(store.toastMessage, null, "updating direct model icon/color must not emit a toast");

    // Updating engine settings must NOT overwrite customized direct model icon or background color
    const dsEng = store.engineProviders.find((e) => e.id === "deepseek");
    await store.saveEngineProvider({ ...dsEng, baseUrl: "https://api.deepseek.com" });
    assert.equal(store.bots.find((b) => b.id === dsBot.id)?.avatar, "🦊");
    assert.equal(store.bots.find((b) => b.id === dsBot.id)?.color, "#e14d77");

    // Sidebar, BotAvatar, and IconPickerPopover SSR render customized icon & background color picker
    const sidebarHtml = await renderToString(createSSRApp(Sidebar).use(pinia));
    assert.ok(sidebarHtml.includes('data-testid="sidebar-bot-avatar-btn"'));
    assert.ok(sidebarHtml.includes("🦊"));
    const avatarHtml = await renderToString(
      createSSRApp(BotAvatar, { botId: dsBot.id }).use(pinia),
    );
    assert.ok(avatarHtml.includes("🦊"));
    assert.ok(avatarHtml.toLowerCase().includes("#e14d77"));

    for (const loc of ["zh-CN", "en"]) {
      setLocale(loc);
      const pickerHtml = await renderToString(
        createSSRApp(IconPickerPopover, {
          title: loc === "en" ? "Select Icon & Color" : "选择私聊图标与背景色",
          selected: "🦊",
          enableColorPicker: true,
          selectedColor: "#e14d77",
          colorCustomized: true,
        }).use(pinia),
      );
      assert.ok(pickerHtml.includes('data-testid="icon-picker-color-section"'));
      assert.ok(pickerHtml.includes('data-testid="icon-picker-color-swatch"'));
      assert.ok(pickerHtml.includes('data-testid="icon-picker-reset-color-btn"'));
      if (loc === "en") {
        assert.equal(/\p{Script=Han}/u.test(pickerHtml), false);
      }
    }
    setLocale("zh-CN");

    // Persistence round-trip for preventSleep + custom avatar + custom background color
    const piniaReload1 = createPinia();
    setActivePinia(piniaReload1);
    const storeReload1 = useWorkbenchStore();
    await storeReload1.bootstrap();
    assert.equal(storeReload1.preventSleep, true);
    assert.equal(storeReload1.bots.find((b) => b.id === dsBot.id)?.avatar, "🦊");
    assert.equal(storeReload1.isBotAvatarCustomized(dsBot.id), true);
    assert.equal(storeReload1.bots.find((b) => b.id === dsBot.id)?.color, "#e14d77");
    assert.equal(storeReload1.isBotColorCustomized(dsBot.id), true);

    // Reset back to default avatar and default background color
    setActivePinia(pinia);
    const resetOk = await store.resetBotDefaultAvatar(dsBot.id);
    assert.equal(resetOk, true);
    assert.equal(store.bots.find((b) => b.id === dsBot.id)?.avatar, "🐋");
    assert.equal(store.isBotAvatarCustomized(dsBot.id), false);
    const resetColorOk = await store.resetBotDefaultColor(dsBot.id);
    assert.equal(resetColorOk, true);
    assert.equal(store.bots.find((b) => b.id === dsBot.id)?.color, defaultColor.toLowerCase());
    assert.equal(store.isBotColorCustomized(dsBot.id), false);
    await store.setPreventSleep(false);
    assert.equal(store.preventSleep, false);
    assert.equal(bridge.getLastMockPreventSleepForTests(), false);

    // -------------------------------------------------------------------------
    // 3. Single-Attempt Local Writable Confirmation: "Always allow / don't show again"
    // -------------------------------------------------------------------------
    const codexRes = await store.toggleEngineModelEnabled("codex", "__cli_default__", true, {
      inSidebar: true,
      addToDefaultGroup: true,
    });
    assert.equal(codexRes.ok && Boolean(codexRes.entry), true);
    const codexBot = codexRes.entry;
    store.botRuntime[codexBot.id] = { status: "online", lastSeqId: 0 };

    await store.selectDM(codexBot.id);
    const writableProj = await store.saveProject({
      name: "WritableRepo",
      icon: "🛠️",
      workDir: "C:\\Dev\\WritableRepo",
      background: "",
      writeDirs: ["C:\\Dev\\WritableRepo"],
    });
    const writableReq = store.requirements.find((r) => r.projectId === writableProj.id);
    assert.ok(writableReq);
    await store.selectRequirement(writableReq.id);
    const switchedBuild = await store.setDirectBotMode(codexBot.id, "build");
    assert.equal(switchedBuild, true);

    // Attempt 1: pops up write confirmation modal with the new "don't ask again" checkbox
    const sent1 = await store.sendChatMessage("Update README line 1", []);
    assert.equal(sent1, false);
    assert.ok(store.pendingExternalSend);
    assert.equal(store.pendingExternalSend.requiresWriteConfirm, true);

    const modalHtmlZh = await renderToString(
      createSSRApp(ExternalSendConfirmModal).use(pinia),
    );
    assert.ok(modalHtmlZh.includes('data-testid="ext-confirm-skip-write-checkbox"'));

    const drawerHtmlZh = await renderToString(
      createSSRApp(TaskDrawer, { open: true }).use(pinia),
    );
    assert.ok(drawerHtmlZh.includes('data-testid="task-drawer-skip-write-checkbox"'));

    // Confirm Attempt 1 WITHOUT checking skipWriteConfirm -> executes once, still prompts next time
    await store.confirmPendingExternalSend(true, false);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(apiCalls, 1);
    assert.equal(store.skipLocalWriteConfirm, false);

    // Attempt 2: still prompts because skipWriteConfirm was false
    const sent2 = await store.sendChatMessage("Update README line 2", []);
    assert.equal(sent2, false);
    assert.ok(store.pendingExternalSend);
    assert.equal(store.pendingExternalSend.requiresWriteConfirm, true);

    // Confirm Attempt 2 WITH skipWriteConfirm = true -> executes AND saves future bypass
    await store.confirmPendingExternalSend(true, true);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(apiCalls, 2);
    assert.equal(store.skipLocalWriteConfirm, true);

    // Attempt 3: NO confirmation dialog pops up! Dispatches directly!
    const sent3 = await store.sendChatMessage("Update README line 3", []);
    assert.equal(sent3, true);
    assert.equal(store.pendingExternalSend, null);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(apiCalls, 3);

    // Persistence round-trip for skipLocalWriteConfirm
    const piniaReload2 = createPinia();
    setActivePinia(piniaReload2);
    const storeReload2 = useWorkbenchStore();
    await storeReload2.bootstrap();
    assert.equal(storeReload2.skipLocalWriteConfirm, true);

    // Re-enabling confirmation in Settings -> General restores the confirmation dialog
    setActivePinia(pinia);
    await store.setSkipLocalWriteConfirm(false);
    assert.equal(store.skipLocalWriteConfirm, false);
    const sent4 = await store.sendChatMessage("Update README line 4", []);
    assert.equal(sent4, false);
    assert.ok(store.pendingExternalSend);
    assert.equal(store.pendingExternalSend.requiresWriteConfirm, true);
    store.cancelPendingExternalSend();

    // -------------------------------------------------------------------------
    // 4. Silent Settings Toggles (zero noisy Toast popups on routine toggles)
    // -------------------------------------------------------------------------
    store.toastMessage = null;
    await store.setCloseToTray(true);
    assert.equal(store.toastMessage, null);
    await store.setCloseToTray(false);
    assert.equal(store.toastMessage, null);
    await store.setPreventSleep(true);
    assert.equal(store.toastMessage, null);
    await store.setPreventSleep(false);
    assert.equal(store.toastMessage, null);
    await store.setDesktopNotifications(false);
    assert.equal(store.toastMessage, null);
    await store.toggleAutoCheckUpdates();
    assert.equal(store.toastMessage, null);
    await store.renameBot(dsBot.id, "DeepSeek Custom");
    assert.equal(store.toastMessage, null);
    await store.resetBotDefaultName(dsBot.id);
    assert.equal(store.toastMessage, null);
    await store.toggleProjectArchive(writableProj.id);
    assert.equal(store.toastMessage, null);
    await store.toggleProjectArchive(writableProj.id);
    assert.equal(store.toastMessage, null);

    // -------------------------------------------------------------------------
    // 5. Group Cross-Model Quote Forwarding: "Always allow" in Settings & Modal
    // -------------------------------------------------------------------------
    const claudeRes = await store.toggleEngineModelEnabled("anthropic", "claude-sonnet-4-5", true, {
      inSidebar: false,
      addToDefaultGroup: true,
    });
    assert.equal(claudeRes.ok && Boolean(claudeRes.entry), true);
    const claudeBot = claudeRes.entry;
    store.botRuntime[dsBot.id] = { status: "online", lastSeqId: 0 };
    store.botRuntime[claudeBot.id] = { status: "online", lastSeqId: 0 };

    await store.selectProjectHome("default");
    const grpProj = await store.saveProject({
      name: "GroupDiscussProj",
      icon: "💬",
      workDir: "",
      background: "",
      writeDirs: [],
    });
    const grpReq = store.requirements.find((r) => r.projectId === grpProj.id);
    assert.ok(grpReq);
    await store.selectRequirement(grpReq.id);

    // Acknowledge dsBot once via normal first-time read-only send so subsequent prompt is purely crossBotQuote
    const ackSend = await store.sendChatMessage(`@${dsBot.api.handle} Hello`, []);
    if (!ackSend && store.pendingExternalSend) {
      await store.confirmPendingExternalSend(true, false, false);
      await new Promise((r) => setTimeout(r, 30));
    }

    const claudeMsg = {
      id: "msg_claude_1",
      chatId: grpReq.chatId,
      botId: claudeBot.id,
      senderType: "bot",
      senderName: claudeBot.name,
      text: "Claude architecture proposal v1",
      createdAt: "2027-01-01T06:00:00Z",
    };
    await bridge.persistMessage(claudeMsg);
    await store.selectRequirement(grpReq.id);

    // Quote Claude's reply and mention DeepSeek -> triggers crossBotQuote confirm by default
    store.replyDraft = {
      messageId: claudeMsg.id,
      senderName: claudeBot.name,
      excerpt: "Claude architecture proposal v1",
    };
    const crossSent1 = await store.sendChatMessage(`@${dsBot.api.handle} Review this quote`, []);
    assert.equal(crossSent1, false);
    assert.ok(store.pendingExternalSend);
    assert.ok(store.pendingExternalSend.crossBotQuote);

    setLocale("zh-CN");
    const crossModalZh = await renderToString(
      createSSRApp(ExternalSendConfirmModal).use(pinia),
    );
    assert.ok(crossModalZh.includes('data-testid="ext-confirm-skip-cross-quote-checkbox"'));
    const crossDrawerZh = await renderToString(
      createSSRApp(TaskDrawer, { open: true }).use(pinia),
    );
    assert.ok(crossDrawerZh.includes('data-testid="task-drawer-skip-cross-quote-checkbox"'));

    // Confirm with skipCrossQuoteConfirm = true -> dispatches AND skips future cross-quote prompts
    const callsBeforeCross = apiCalls;
    await store.confirmPendingExternalSend(true, false, true);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(apiCalls, callsBeforeCross + 1);
    assert.equal(store.skipCrossBotQuoteConfirm, true);

    // Next cross-model quote in group dispatches directly with zero popup
    store.replyDraft = {
      messageId: claudeMsg.id,
      senderName: claudeBot.name,
      excerpt: "Claude architecture proposal v1",
    };
    const crossSent2 = await store.sendChatMessage(`@${dsBot.api.handle} Second follow-up`, []);
    assert.equal(crossSent2, true);
    assert.equal(store.pendingExternalSend, null);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(apiCalls, callsBeforeCross + 2);

    // Re-enable cross-quote confirmation via Settings action -> prompts again
    await store.setSkipCrossBotQuoteConfirm(false);
    assert.equal(store.skipCrossBotQuoteConfirm, false);
    store.replyDraft = {
      messageId: claudeMsg.id,
      senderName: claudeBot.name,
      excerpt: "Claude architecture proposal v1",
    };
    const crossSent3 = await store.sendChatMessage(`@${dsBot.api.handle} Third follow-up`, []);
    assert.equal(crossSent3, false);
    assert.ok(store.pendingExternalSend?.crossBotQuote);
    store.cancelPendingExternalSend();

    // -------------------------------------------------------------------------
    // 6. 10 Curated Theme Palettes & Modern Flat / Tactile Button Style
    // -------------------------------------------------------------------------
    assert.equal(store.buttonStyle, "flat");
    for (const newPal of ["teal", "indigo", "terracotta", "sage"]) {
      await store.setColorPalette(newPal);
      assert.equal(store.colorPalette, newPal);
    }
    await store.setButtonStyle("tactile");
    assert.equal(store.buttonStyle, "tactile");

    setLocale("zh-CN");
    const appearanceZh = await renderToString(
      createSSRApp(SettingsModal, { open: true, initialTab: "appearance" }).use(pinia),
    );
    for (const zhName of ["冰川青碧", "深空靛蓝", "陶土赤霞", "竹影青苔", "现代扁平", "立体触感"]) {
      assert.ok(appearanceZh.includes(zhName), `missing ${zhName} in zh-CN Appearance tab`);
    }

    setLocale("en");
    const appearanceEn = await renderToString(
      createSSRApp(SettingsModal, { open: true, initialTab: "appearance" }).use(pinia),
    );
    for (const enName of [
      "Glacier Teal",
      "Deep Indigo",
      "Warm Terracotta",
      "Moss Sage",
      "Modern Flat",
      "Tactile 3D",
    ]) {
      assert.ok(appearanceEn.includes(enName), `missing ${enName} in en Appearance tab`);
    }
    assert.equal(/[\u4e00-\u9fff]/.test(appearanceEn), false);

    // Reload persistence check for new palette + buttonStyle + skipCrossBotQuoteConfirm
    await store.setSkipCrossBotQuoteConfirm(true);
    const piniaReload3 = createPinia();
    setActivePinia(piniaReload3);
    const storeReload3 = useWorkbenchStore();
    await storeReload3.bootstrap();
    assert.equal(storeReload3.colorPalette, "sage");
    assert.equal(storeReload3.buttonStyle, "tactile");
    assert.equal(storeReload3.skipCrossBotQuoteConfirm, true);
  } finally {
    try {
      const bridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
      bridge.setApiChatMockForTests(null);
    } catch {
      // ignore cleanup error
    }
    await vite.close();
    globalThis.localStorage = prevLocalStorage;
  }
});
