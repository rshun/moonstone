import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "vite";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia, setActivePinia } from "pinia";
import {
  COMPATIBLE_VENDOR_PRESETS,
  ONBOARDING_CLI_PRESETS,
  ONBOARDING_CLOUD_PRESETS,
  dedupeBotHandle,
  findCompatibleVendorPresetByUrl,
  isProviderAlreadyAdded,
  shouldAutoOpenOnboarding,
} from "../src/services/onboarding.ts";

test("shouldAutoOpenOnboarding opens only on empty workbench before completion", () => {
  assert.equal(shouldAutoOpenOnboarding({ botsCount: 0, onboardingCompleted: false }), true);
  assert.equal(shouldAutoOpenOnboarding({ botsCount: 0 }), true);
  assert.equal(shouldAutoOpenOnboarding({ botsCount: 0, onboardingCompleted: true }), false);
  assert.equal(shouldAutoOpenOnboarding({ botsCount: 2, onboardingCompleted: false }), false);
});

test("dedupeBotHandle sanitizes and avoids handle collisions across batch additions", () => {
  const used = new Set(["codex-cli", "deepseek"]);
  assert.equal(dedupeBotHandle("Codex-CLI", used), "codex-cli-2");
  used.add("codex-cli-2");
  assert.equal(dedupeBotHandle("codex-cli", used), "codex-cli-3");
  assert.equal(dedupeBotHandle("Antigravity CLI!", used), "antigravity-cli");
});

test("cloud presets include Kimi, Google, Qwen, GLM, MiniMax with HTTPS endpoints and _API_KEY envs", () => {
  const ids = ONBOARDING_CLOUD_PRESETS.map((p) => p.id);
  for (const requiredId of ["deepseek", "anthropic", "kimi", "google", "qwen", "glm", "minimax", "openai"]) {
    assert.ok(ids.includes(requiredId), `missing preset ${requiredId}`);
  }
  for (const vp of COMPATIBLE_VENDOR_PRESETS) {
    assert.ok(vp.baseUrl?.startsWith("https://"), `${vp.id} baseUrl must be https`);
    assert.ok(vp.keyEnv.endsWith("_API_KEY"), `${vp.id} keyEnv must end with _API_KEY`);
    assert.equal(findCompatibleVendorPresetByUrl(vp.baseUrl)?.id, vp.id);
  }
  assert.equal(
    findCompatibleVendorPresetByUrl("https://api.minimax.io/v1/")?.id,
    "minimax",
  );
  assert.equal(
    findCompatibleVendorPresetByUrl("https://api.moonshot.ai/v1")?.id,
    "kimi",
  );
});

test("isProviderAlreadyAdded prevents duplicate imports across CLI and compatible vendor endpoints", () => {
  const bots = [
    {
      id: "b1",
      name: "Codex",
      avatar: "⚡",
      color: "#10a37f",
      host: "127.0.0.1",
      port: 18791,
      token: "",
      enabled: true,
      api: { provider: "codex", keyEnv: "", model: "", handle: "codex-cli" },
    },
    {
      id: "b2",
      name: "MiniMax",
      avatar: "🐚",
      color: "#ec4899",
      host: "127.0.0.1",
      port: 18791,
      token: "",
      enabled: true,
      api: {
        provider: "compatible",
        authMode: "stored",
        secretId: "sec_1",
        keyEnv: "",
        baseUrl: "https://api.minimax.io/v1/",
        model: "MiniMax-M2",
        handle: "minimax",
      },
    },
  ];

  assert.equal(isProviderAlreadyAdded("codex", bots), true);
  assert.equal(isProviderAlreadyAdded("antigravity", bots), false);
  assert.equal(
    isProviderAlreadyAdded("compatible", bots, "https://api.minimaxi.com/v1", [
      "https://api.minimax.io/v1",
    ]),
    true,
  );
  assert.equal(isProviderAlreadyAdded("compatible", bots, "https://api.moonshot.cn/v1"), false);

  assert.equal(ONBOARDING_CLI_PRESETS.length, 4);
  assert.equal(ONBOARDING_CLOUD_PRESETS.length, 8);
});

test("two-step AI setup wizard: Step 1 left-right split defaults to Group Chat with opt-in Direct checkbox and Next button; Step 2 guides Group Project creation", async () => {
  const storeSrc = fs.readFileSync(new URL("../src/stores/workbench.ts", import.meta.url), "utf8");
  const onboardSrc = fs.readFileSync(
    new URL("../src/components/AiOnboardingModal.vue", import.meta.url),
    "utf8",
  );
  assert.ok(
    !storeSrc.includes("shareGroupContextByChat[group.value.id] !== false") &&
      !storeSrc.includes("shareGroupContextByChat[gid] !== false"),
    "shareGroupContext must default to false (opt-in)",
  );
  assert.ok(
    onboardSrc.includes("const wizardStep = ref<1 | 2>(1);") &&
      onboardSrc.includes("const alsoAddToDirect = ref(false);") &&
      onboardSrc.includes("addToDefaultGroup: true"),
    "Wizard must be 2-step, auto-add to Group Chats by default, and default alsoAddToDirect to false",
  );
  assert.ok(
    onboardSrc.includes('data-testid="onboard-left-model-list"') &&
      onboardSrc.includes('data-testid="onboard-right-detail-pane"') &&
      onboardSrc.includes('data-testid="onboard-also-direct-check"') &&
      onboardSrc.includes('data-testid="onboard-next-step-btn"') &&
      onboardSrc.includes('data-testid="onboard-step-2-pane"') &&
      onboardSrc.includes('data-testid="onboard-create-group-project-btn"'),
    "Wizard template must render left model list, right detail pane, bottom-left Direct checkbox, bottom-right Next button, and Step 2 group project creation pane",
  );

  const cssSrc = fs.readFileSync(new URL("../src/styles/main.css", import.meta.url), "utf8");
  const masterDetailRule = cssSrc.match(/\.mf-onboard-master-detail\s*\{[\s\S]*?\}/)?.[0] || "";
  const modelListRule = cssSrc.match(/\.mf-onboard-model-list\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.ok(
    masterDetailRule.includes("grid-template-rows: minmax(0, 1fr)") &&
      masterDetailRule.includes("min-height: 0"),
    ".mf-onboard-master-detail must clamp grid row height with minmax(0, 1fr) and min-height: 0",
  );
  assert.ok(
    modelListRule.includes("min-height: 0") && modelListRule.includes("overflow-y: auto"),
    ".mf-onboard-model-list must set min-height: 0 and overflow-y: auto so lower Cloud APIs scroll into view",
  );

  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const bridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { default: AiOnboardingModal } = await vite.ssrLoadModule(
      "/src/components/AiOnboardingModal.vue",
    );

    bridge.resetFallbackMessageStoreForTests();
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    await store.bootstrap();
    store.openOnboardingWizard();

    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const html = await renderToString(createSSRApp(AiOnboardingModal).use(pinia));
      assert.ok(html.includes('data-testid="onboard-left-model-list"'));
      assert.ok(html.includes('data-testid="onboard-right-detail-pane"'));
      assert.ok(html.includes('data-testid="onboard-also-direct-check"'));
      assert.ok(html.includes('data-testid="onboard-next-step-btn"'));
      assert.ok(
        html.includes(
          loc === "en" ? "Also add these AIs to Direct chats" : "同时将本次添加的 AI 加入私聊",
        ),
      );
      if (loc === "en") {
        assert.doesNotMatch(html, /\p{Script=Han}/u);
      }
    }
    setLocale("zh-CN");
  } finally {
    await vite.close();
  }
});
