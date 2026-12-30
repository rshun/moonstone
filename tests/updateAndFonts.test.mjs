import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia, setActivePinia } from "pinia";
import {
  BUILTIN_CHAT_FONT_PRESETS,
  DEFAULT_CHAT_FONT_STACK,
  filterSystemFonts,
  formatSystemFontDisplayLabel,
  normalizeChatFontSelection,
  resolveChatFontCssStack,
  sanitizeCssFontFamilyName,
} from "../src/services/chatFonts.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("chatFonts domain: curated presets, localized CJK system font stacks, search filtering, and CSS injection sanitization", () => {
  assert.equal(BUILTIN_CHAT_FONT_PRESETS.length, 5);
  assert.equal(normalizeChatFontSelection(""), "default");
  assert.equal(normalizeChatFontSelection("preset:wenkai"), "preset:wenkai");
  assert.equal(normalizeChatFontSelection("LXGW WenKai"), "system:LXGW WenKai");
  assert.equal(normalizeChatFontSelection(".SFNS-Private"), "default");
  assert.equal(normalizeChatFontSelection("@SimSun"), "default");

  // Strict CSS injection stripping
  assert.equal(
    sanitizeCssFontFamilyName('Evil"; } body { display: none; /*'),
    "Evil body display: none *",
  );
  const sanitizedStack = resolveChatFontCssStack('system:Inter"; } * { color: red }');
  assert.equal(sanitizedStack.includes(";"), false);
  assert.equal(sanitizedStack.includes("{"), false);
  assert.equal(sanitizedStack.includes("}"), false);

  const mockFonts = [
    { family: "Microsoft YaHei", localizedName: "微软雅黑" },
    { family: "LXGW WenKai", localizedName: "霞鹜文楷" },
    { family: "Inter" },
  ];

  // Resolves both primary & localized family names into quoted CSS stack + safe fallback tail
  const wenkaiSysStack = resolveChatFontCssStack("system:LXGW WenKai", mockFonts);
  assert.ok(wenkaiSysStack.startsWith('"LXGW WenKai", "霞鹜文楷", '));
  assert.equal(resolveChatFontCssStack("default", mockFonts), DEFAULT_CHAT_FONT_STACK);

  // Formatting & bilingual filtering
  assert.equal(
    formatSystemFontDisplayLabel(mockFonts[0]),
    "微软雅黑 (Microsoft YaHei)",
  );
  assert.equal(filterSystemFonts(mockFonts, "雅黑").length, 1);
  assert.equal(filterSystemFonts(mockFonts, "yahei").length, 1);
  assert.equal(filterSystemFonts(mockFonts, "wenkai").length, 1);
  assert.equal(filterSystemFonts(mockFonts, "inter").length, 1);
});

test("CSS & Update Modal invariants: AppUpdateModal floats above SettingsModal, About tab avoids inline two-click update button, and code blocks remain fixed monospace", () => {
  const appSrc = fs.readFileSync(path.join(__dirname, "../src/App.vue"), "utf8");
  const settingsIdx = appSrc.indexOf("<SettingsModal");
  const updateIdx = appSrc.indexOf("<AppUpdateModal");
  assert.ok(settingsIdx > 0 && updateIdx > settingsIdx, "AppUpdateModal must mount above SettingsModal in App.vue");

  const updateModalSrc = fs.readFileSync(
    path.join(__dirname, "../src/components/AppUpdateModal.vue"),
    "utf8",
  );
  assert.ok(
    updateModalSrc.includes("mf-modal-backdrop-confirm"),
    "AppUpdateModal must use top-tier confirm z-index backdrop",
  );

  const settingsSrc = fs.readFileSync(
    path.join(__dirname, "../src/components/SettingsModal.vue"),
    "utf8",
  );
  assert.equal(
    settingsSrc.includes('t("settings.updateNow"'),
    false,
    "SettingsModal About tab must not turn into an inline update confirmation button",
  );
  assert.ok(settingsSrc.includes('data-testid="settings-check-update-btn"'));

  const cssSrc = fs.readFileSync(path.join(__dirname, "../src/styles/main.css"), "utf8");
  assert.ok(cssSrc.includes("--mf-msg-font-family:"));
  assert.ok(cssSrc.includes("--mf-code-font-family:"));

  const mdRule = cssSrc.match(/\.mf-markdown\s*\{[\s\S]*?\}/)?.[0] || "";
  const taRule = cssSrc.match(/\.mf-textarea\s*\{[\s\S]*?\}/)?.[0] || "";
  const inlineCodeRule = cssSrc.match(/\.mf-markdown code:not\(\.hljs\)\s*\{[\s\S]*?\}/)?.[0] || "";
  const blockPreRule = cssSrc.match(/\.mf-code-block pre\s*\{[\s\S]*?\}/)?.[0] || "";

  assert.ok(mdRule.includes("var(--mf-msg-font-family"), ".mf-markdown must use --mf-msg-font-family");
  assert.ok(taRule.includes("var(--mf-msg-font-family"), ".mf-textarea must use --mf-msg-font-family");
  assert.ok(
    inlineCodeRule.includes("var(--mf-code-font-family)") &&
      !inlineCodeRule.includes("--mf-msg-font-family"),
    "inline code must remain fixed monospace",
  );
  assert.ok(
    blockPreRule.includes("var(--mf-code-font-family)") &&
      !blockPreRule.includes("--mf-msg-font-family"),
    "code block pre must remain fixed monospace",
  );
});

test("Store persistence & bilingual SSR: messageFontFamily round-trips and SettingsModal + AppUpdateModal render with zero Han in English", async () => {
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const bridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { default: SettingsModal } = await vite.ssrLoadModule("/src/components/SettingsModal.vue");
    const { default: AppUpdateModal } = await vite.ssrLoadModule("/src/components/AppUpdateModal.vue");

    bridge.resetFallbackMessageStoreForTests();
    bridge.setSystemFontsMockForTests(() => [
      { family: "Inter" },
      { family: "Georgia" },
    ]);

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    await store.bootstrap();

    const loadedFonts = await store.loadSystemFonts(true);
    assert.equal(loadedFonts.length, 2);
    await store.setMessageFontFamily("system:Georgia");
    assert.equal(store.messageFontFamily, "system:Georgia");

    // Verify openSettings shortcut default & custom persistence round-trip
    assert.equal(store.DEFAULT_APP_SHORTCUTS.openSettings, "Ctrl+,");
    await store.setCustomShortcut("openSettings", "Ctrl+Shift+,");
    assert.equal(store.customShortcuts.openSettings, "Ctrl+Shift+,");

    // Verify persistence round-trip in fresh store instance
    const pinia2 = createPinia();
    setActivePinia(pinia2);
    const store2 = useWorkbenchStore();
    await store2.bootstrap();
    assert.equal(store2.messageFontFamily, "system:Georgia");
    assert.equal(store2.customShortcuts.openSettings, "Ctrl+Shift+,");
    await store2.setCustomShortcut("openSettings", "");
    assert.equal(store2.customShortcuts.openSettings, undefined);

    store2.appUpdateInfo = {
      current_version: "1.3.0",
      latest_version: "1.3.1",
      tag_name: "v1.3.1",
      release_name: "Moonstone v1.3.1",
      release_notes: "Chat font selector and immediate update modal.",
      release_url: "https://github.com/rshun/moonstone/releases/tag/v1.3.1",
      published_at: "2026-12-26T10:00:00Z",
      update_available: true,
      asset_name: "Moonstone_1.3.1_x64-setup.exe",
      download_url: "https://github.com/rshun/moonstone/releases/download/v1.3.1/Moonstone_1.3.1_x64-setup.exe",
      asset_size: 6291456,
      sha256: null,
      can_auto_install: true,
    };
    store2.appUpdateModalOpen = true;

    for (const locale of ["en", "zh-CN"]) {
      setLocale(locale);
      const generalHtml = await renderToString(
        createSSRApp(SettingsModal, { open: true, initialTab: "general" }).use(pinia2),
      );
      assert.ok(generalHtml.includes("chat-font-select"));
      assert.equal(generalHtml.includes("chat-font-preview"), false);
      assert.equal(generalHtml.includes("mf-font-search-input"), false);

      const shortcutsHtml = await renderToString(
        createSSRApp(SettingsModal, { open: true, initialTab: "shortcuts" }).use(pinia2),
      );
      assert.ok(shortcutsHtml.includes("Ctrl+,"));
      assert.ok(
        shortcutsHtml.includes(locale === "en" ? "Open Settings" : "打开设置"),
      );

      const appearanceHtml = await renderToString(
        createSSRApp(SettingsModal, { open: true, initialTab: "appearance" }).use(pinia2),
      );

      const aboutHtml = await renderToString(
        createSSRApp(SettingsModal, { open: true, initialTab: "about" }).use(pinia2),
      );
      assert.ok(aboutHtml.includes("settings-check-update-btn"));

      const updateHtml = await renderToString(createSSRApp(AppUpdateModal).use(pinia2));
      assert.ok(updateHtml.includes("app-update-modal"));

      if (locale === "en") {
        assert.equal(
          /\p{Script=Han}/u.test(generalHtml),
          false,
          `English General settings must have zero Han: ${generalHtml.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
        assert.equal(
          /\p{Script=Han}/u.test(shortcutsHtml),
          false,
          `English Shortcuts settings must have zero Han: ${shortcutsHtml.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
        assert.equal(
          /\p{Script=Han}/u.test(appearanceHtml),
          false,
          `English Appearance settings must have zero Han: ${appearanceHtml.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
        assert.equal(
          /\p{Script=Han}/u.test(aboutHtml),
          false,
          `English About settings must have zero Han: ${aboutHtml.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
        assert.equal(
          /\p{Script=Han}/u.test(updateHtml),
          false,
          `English AppUpdateModal must have zero Han: ${updateHtml.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
      }
    }

    bridge.setSystemFontsMockForTests(null);
  } finally {
    await vite.close();
  }
});

test("v1.3.3: Sidebar private '+ Add' opens Settings -> Models directly and macOS DMG update auto-closes existing app", () => {
  const sidebarSrc = fs.readFileSync(new URL("../src/components/Sidebar.vue", import.meta.url), "utf8");
  const appSrc = fs.readFileSync(new URL("../src/App.vue", import.meta.url), "utf8");
  const updaterRust = fs.readFileSync(new URL("../src-tauri/src/updater.rs", import.meta.url), "utf8");
  const storeSrc = fs.readFileSync(new URL("../src/stores/workbench.ts", import.meta.url), "utf8");

  // 1. Private chat header '+ Add' button emits open-settings('models') directly, never popping up SidebarModelPickerModal
  assert.match(
    sidebarSrc,
    /data-testid="sidebar-private-add-btn"[\s\S]*?@click="emit\('open-settings',\s*'models'\)"/,
  );
  assert.ok(
    !sidebarSrc.includes("emit('open-model-picker')"),
    "Sidebar private Add button must not open SidebarModelPickerModal",
  );
  assert.ok(
    !appSrc.includes("<SidebarModelPickerModal"),
    "App.vue must not render SidebarModelPickerModal popup",
  );
  assert.ok(appSrc.includes('@open-settings="(tab) => openSettingsAtTab(tab)"'));

  // 2. macOS DMG installer waits for /usr/bin/open status success and schedules clean app exit
  assert.ok(updaterRust.includes("fn should_exit_app_after_installer_launch("));
  assert.match(
    updaterRust,
    /Command::new\("\/usr\/bin\/open"\)[\s\S]*?\.status\(\)[\s\S]*?if !open_status\.success\(\)[\s\S]*?should_exit_app_after_installer_launch\("macos",\s*&name_lower,\s*false\)[\s\S]*?schedule_app_exit\(app,\s*450\)/,
  );

  // 3. Store flushes pending draft/workbench state before invoking installer auto-exit
  assert.match(
    storeSrc,
    /async function startAppAutoUpdate\(\)[\s\S]*?await saveState\(\);[\s\S]*?downloadAndInstallAppUpdateNative\(/,
  );
});

test("v1.4.2 regressions: manual number inputs tolerate numeric v-model, silent update icon next to Settings auto-updates, models auto-join group until Direct toggled, DM header & noisy toasts suppressed", async () => {
  const settingsSrc = fs.readFileSync(new URL("../src/components/SettingsModal.vue", import.meta.url), "utf8");
  assert.equal(
    /zoomPercentDraft\.value\.trim\(\)|fontSizeDraft\.value\.trim\(\)|aiTimeoutDraft\.value\.trim\(\)|syncIntervalDraft\.value\.trim\(\)/.test(
      settingsSrc,
    ),
    false,
    "type=number v-model drafts in SettingsModal must never call .trim() directly on numeric values",
  );
  assert.ok(settingsSrc.includes("normalizeNumberInputDraft("));

  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const bridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { default: Sidebar } = await vite.ssrLoadModule("/src/components/Sidebar.vue");
    const { default: ChatHeader } = await vite.ssrLoadModule("/src/components/ChatHeader.vue");

    bridge.resetFallbackMessageStoreForTests();
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    await store.bootstrap();

    // 1. Zoom, font size, and AI timeout manual updates work, persist, and emit zero noisy toasts
    store.toastMessage = "";
    await store.setManualUiZoomPercent(125);
    assert.equal(store.uiZoomMode, "manual");
    assert.equal(Math.round(store.uiZoomScale * 100), 125);
    assert.equal(store.toastMessage, "", "manual zoom must not pop up toast");

    await store.adjustUiZoom(0.05);
    assert.equal(store.toastMessage, "", "adjustUiZoom must not pop up toast");

    await store.resetUiZoomAuto();
    assert.equal(store.uiZoomMode, "auto");
    assert.equal(store.toastMessage, "", "resetUiZoomAuto must not pop up toast");

    await store.setMessageFontSize(17);
    assert.equal(store.messageFontSize, 17);
    assert.equal(store.toastMessage, "", "setMessageFontSize must not pop up toast");

    await store.setAiTimeoutMinutes(25);
    assert.equal(store.aiTimeoutMinutes, 25);

    // Verify persistence round-trip for zoom, font size, and AI timeout
    const piniaReload = createPinia();
    setActivePinia(piniaReload);
    const storeReload = useWorkbenchStore();
    await storeReload.bootstrap();
    assert.equal(storeReload.messageFontSize, 17);
    assert.equal(storeReload.aiTimeoutMinutes, 25);
    await storeReload.setAiTimeoutMinutes(undefined);
    assert.equal(storeReload.aiTimeoutMinutes, undefined);

    // 2. Enabling a model auto-adds it to default group (Group Chats), keeps it hidden from Direct until toggled
    const enableRes = await store.toggleEngineModelEnabled("antigravity", "carbon", true);
    assert.equal(enableRes.ok, true);
    const addedBot = enableRes.entry;
    assert.ok(addedBot);
    assert.equal(
      store.groups[0].botIds.includes(addedBot.id),
      true,
      "newly enabled model must automatically join default group",
    );
    assert.equal(
      store.sidebarBots.some((b) => b.id === addedBot.id),
      false,
      "newly enabled model must not show in Direct list before clicking Show in Direct",
    );
    await store.setModelSidebarVisible(addedBot.id, true);
    assert.equal(
      store.sidebarBots.some((b) => b.id === addedBot.id),
      true,
      "clicking Show in Direct must immediately show model in Direct list",
    );

    // 3. Switching Plan/Build mode emits no toast
    setLocale("en");
    const proj = await store.saveProject({
      groupId: "default",
      name: "SilentModeProj",
      icon: "📁",
      workDir: "C:/Dev/mayflower",
      background: "",
      writeDirs: [],
    });
    const req = await store.createRequirement(proj.id, "Mode Topic");
    await store.selectRequirement(req.id);
    store.toastMessage = "";
    const switched = await store.setDirectBotMode(addedBot.id, "build");
    assert.equal(switched, true);
    assert.equal(store.toastMessage, "", "switching Plan/Build mode must not show a toast");
    await store.setDirectBotMode(addedBot.id, "plan");
    assert.equal(store.toastMessage, "", "switching back to Plan mode must not show a toast");

    // 4. Private DM header omits "本机 CLI 只读/Plan 模式..." boilerplate subtitle
    await store.selectDM(addedBot.id);
    for (const loc of ["zh-CN", "en"]) {
      setLocale(loc);
      const dmHeaderHtml = await renderToString(createSSRApp(ChatHeader).use(pinia));
      assert.equal(dmHeaderHtml.includes("只读/Plan 模式"), false);
      assert.equal(dmHeaderHtml.includes("read-only/Plan mode"), false);
      if (loc === "en") {
        assert.doesNotMatch(dmHeaderHtml, /\p{Script=Han}/u);
      }
    }

    // 5. Update indicator icon renders on the right side of Settings in Sidebar footer and one-click triggers auto-update
    store.appUpdateInfo = {
      current_version: "1.4.1",
      latest_version: "1.4.2",
      tag_name: "v1.4.2",
      release_name: "Moonstone v1.4.2",
      release_notes: "Bugfixes",
      release_url: "https://github.com/rshun/moonstone/releases/tag/v1.4.2",
      published_at: "2026-12-29T10:00:00Z",
      update_available: true,
      asset_name: "",
      download_url: "",
      asset_size: 0,
      sha256: null,
      can_auto_install: false,
    };
    store.appUpdateModalOpen = false;
    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const sidebarHtml = await renderToString(createSSRApp(Sidebar).use(pinia));
      assert.ok(
        sidebarHtml.includes('data-testid="sidebar-settings-update-btn"'),
        "Sidebar footer must render update icon button on the right side of Settings",
      );
      if (loc === "en") {
        assert.doesNotMatch(sidebarHtml, /\p{Script=Han}/u);
      }
    }
    await store.triggerOneClickAppUpdate();
    assert.equal(store.appUpdateModalOpen, true);

    // 6. Style B Private Sidebar: 0-project single-row models, unified '+ Project' & '+ Model' top buttons, and target-model selector + bidirectional switch in ProjectModal & ImportProjectsModal
    const secondRes = await store.toggleEngineModelEnabled("codex", "o3", true, { inSidebar: true });
    assert.equal(secondRes.ok, true);
    const secondBot = secondRes.entry;
    assert.ok(secondBot);

    const { default: ProjectModal } = await vite.ssrLoadModule("/src/components/ProjectModal.vue");
    const { default: ImportProjectsModal } = await vite.ssrLoadModule(
      "/src/components/ImportProjectsModal.vue",
    );

    setLocale("en");
    await store.selectDM(addedBot.id);
    await store.saveProject({
      name: "DirectEngineWork",
      icon: "🚀",
      workDir: "",
      background: "",
      writeDirs: [],
    });
    await store.selectDM(secondBot.id);

    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const sbHtml = await renderToString(createSSRApp(Sidebar).use(pinia));
      assert.ok(
        sbHtml.includes('data-testid="sidebar-private-new-proj-btn"') &&
          sbHtml.includes('data-testid="sidebar-private-add-btn"'),
        "Private header must display unified '+ Project' and '+ Model' buttons",
      );
      assert.equal(
        sbHtml.includes(loc === "en" ? ">Direct Projects<" : ">私聊项目<"),
        false,
        "Sidebar must never render repeated per-model 'Direct Projects' sub-header bars",
      );
      assert.ok(
        sbHtml.includes("mf-collapse-btn") && sbHtml.includes("mf-collapse-spacer"),
        "Only private models with projects show fold chevron; 0-project models render clean spacer",
      );
      assert.ok(sbHtml.includes('data-testid="sidebar-bot-row-new-proj-btn"'));

      const pmHtml = await renderToString(
        createSSRApp(ProjectModal, { open: true }).use(pinia),
      );
      assert.ok(
        pmHtml.includes('data-testid="project-modal-bot-select"') &&
          pmHtml.includes('data-testid="project-modal-switch-import-btn"'),
        "ProjectModal in Direct scope must render target-model selector and Switch-to-Import button",
      );

      const imHtml = await renderToString(
        createSSRApp(ImportProjectsModal, { open: true, initialTab: "bundle" }).use(pinia),
      );
      assert.ok(
        imHtml.includes('data-testid="import-modal-bot-select"') &&
          imHtml.includes('data-testid="import-modal-switch-new-btn"'),
        "ImportProjectsModal in Direct scope must render target-model selector and Switch-to-New button",
      );

      if (loc === "en") {
        assert.doesNotMatch(sbHtml, /\p{Script=Han}/u);
        assert.doesNotMatch(pmHtml, /\p{Script=Han}/u);
        assert.doesNotMatch(imHtml, /\p{Script=Han}/u);
      }
    }

    setLocale("zh-CN");
  } finally {
    await vite.close();
  }
});
