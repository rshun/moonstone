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
