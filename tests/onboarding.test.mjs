import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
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

test("group context sharing and join-default-group both default to off/unchecked", () => {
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
    onboardSrc.includes("const addToDefaultGroup = ref(false);") &&
      !onboardSrc.includes("addToDefaultGroup.value = true"),
    "AiOnboardingModal must default addToDefaultGroup to false",
  );
});
