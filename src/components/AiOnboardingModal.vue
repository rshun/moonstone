<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "@/i18n";
import {
  ONBOARDING_CLI_PRESETS,
  ONBOARDING_CLOUD_PRESETS,
  isProviderAlreadyAdded,
  type OnboardingCliPreset,
  type OnboardingCloudPreset,
} from "@/services/onboarding";
import { CLI_DEFAULT_MODEL_KEY } from "@/services/engines";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig, LocalModelServiceInfo } from "@/types/workbench";
import { createId } from "@/utils/id";
import {
  checkApiProfile,
  isTauriRuntime,
  probeLocalModelServicesNative,
  saveApiSecret,
} from "@/utils/nativeBridge";

const store = useWorkbenchStore();
const { t } = useI18n();

const scanning = ref(false);
const saving = ref(false);
const errorMsg = ref("");
const addToDefaultGroup = ref(false);

const cliInstalled = reactive<Record<string, boolean>>({});
const cliChecked = reactive<Record<string, boolean>>({});

const localServices = ref<LocalModelServiceInfo[]>([
  { provider: "ollama", label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", reachable: false, models: [] },
  { provider: "lmstudio", label: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", reachable: false, models: [] },
]);
const localModelChecked = reactive<Record<string, boolean>>({});
const localSelectedModel = reactive<Record<string, string>>({});

interface CloudDraftState {
  checked: boolean;
  envAvailable: boolean;
  authMode: "stored" | "env";
  apiKey: string;
  name: string;
  baseUrl: string;
  model: string;
}

const cloudDrafts = reactive<Record<string, CloudDraftState>>({});

function initCloudDrafts(): void {
  for (const preset of ONBOARDING_CLOUD_PRESETS) {
    cloudDrafts[preset.id] = {
      checked: false,
      envAvailable: false,
      authMode: "stored",
      apiKey: "",
      name: preset.name,
      baseUrl: preset.baseUrl || "",
      model: preset.defaultModel,
    };
  }
}

initCloudDrafts();

function isCliAdded(preset: OnboardingCliPreset): boolean {
  return isProviderAlreadyAdded(preset.provider, store.bots);
}

function isLocalSvcAdded(provider: "ollama" | "lmstudio"): boolean {
  return isProviderAlreadyAdded(provider, store.bots);
}

function isCloudAdded(preset: OnboardingCloudPreset): boolean {
  const draft = cloudDrafts[preset.id];
  const altUrls = preset.altBaseUrls?.map((a) => a.url);
  return isProviderAlreadyAdded(
    preset.provider,
    store.bots,
    draft?.baseUrl || preset.baseUrl,
    altUrls,
  );
}

async function runEnvironmentScan(): Promise<void> {
  scanning.value = true;
  errorMsg.value = "";
  const tauri = isTauriRuntime();

  const cliTask = Promise.all(
    ONBOARDING_CLI_PRESETS.map(async (preset) => {
      if (!tauri) {
        cliInstalled[preset.provider] = false;
        cliChecked[preset.provider] = false;
        return;
      }
      try {
        await checkApiProfile({
          provider: preset.provider,
          keyEnv: "",
          model: "",
          handle: preset.handle,
          directMode: preset.directMode,
        });
        cliInstalled[preset.provider] = true;
        cliChecked[preset.provider] = !isCliAdded(preset);
      } catch {
        cliInstalled[preset.provider] = false;
        cliChecked[preset.provider] = false;
      }
    }),
  );

  const localSvcTask = (async () => {
    try {
      const probed = await probeLocalModelServicesNative();
      if (probed.length > 0) {
        localServices.value = probed;
      }
      for (const svc of localServices.value) {
        localSelectedModel[svc.provider] = svc.models[0] || "";
        localModelChecked[svc.provider] =
          svc.reachable && svc.models.length > 0 && !isLocalSvcAdded(svc.provider);
      }
    } catch {
      // Keep default offline entries
    }
  })();

  const cloudEnvTask = Promise.all(
    ONBOARDING_CLOUD_PRESETS.map(async (preset) => {
      const draft = cloudDrafts[preset.id];
      if (!draft || !tauri) return;
      try {
        await checkApiProfile({
          provider: preset.provider,
          authMode: "env",
          keyEnv: preset.keyEnv,
          baseUrl: preset.baseUrl,
          model: preset.defaultModel,
          handle: preset.handle,
        });
        draft.envAvailable = true;
        if (!isCloudAdded(preset) && !draft.apiKey.trim()) {
          draft.authMode = "env";
          draft.checked = true;
        }
      } catch {
        draft.envAvailable = false;
      }
    }),
  );

  try {
    await Promise.allSettled([cliTask, localSvcTask, cloudEnvTask]);
  } finally {
    scanning.value = false;
  }
}

watch(
  () => store.onboardingModalOpen,
  (isOpen) => {
    if (!isOpen) {
      for (const preset of ONBOARDING_CLOUD_PRESETS) {
        if (cloudDrafts[preset.id]) {
          cloudDrafts[preset.id].apiKey = "";
        }
      }
      errorMsg.value = "";
      return;
    }
    initCloudDrafts();
    addToDefaultGroup.value = false;
    void runEnvironmentScan();
  },
  { immediate: true },
);

function onCloudKeyInput(presetId: string): void {
  const draft = cloudDrafts[presetId];
  if (!draft) return;
  if (draft.apiKey.trim().length > 0) {
    draft.authMode = "stored";
    draft.checked = true;
  }
}

const selectedCount = computed(() => {
  let count = 0;
  for (const preset of ONBOARDING_CLI_PRESETS) {
    if (cliChecked[preset.provider] && cliInstalled[preset.provider] && !isCliAdded(preset)) {
      count += 1;
    }
  }
  for (const svc of localServices.value) {
    if (
      localModelChecked[svc.provider] &&
      svc.reachable &&
      Boolean(localSelectedModel[svc.provider]?.trim()) &&
      !isLocalSvcAdded(svc.provider)
    ) {
      count += 1;
    }
  }
  for (const preset of ONBOARDING_CLOUD_PRESETS) {
    const draft = cloudDrafts[preset.id];
    if (draft?.checked && !isCloudAdded(preset)) {
      count += 1;
    }
  }
  return count;
});

async function handleSkip(): Promise<void> {
  await store.dismissOnboardingWizard();
}

async function handleConfirm(): Promise<void> {
  if (saving.value || selectedCount.value === 0) return;
  errorMsg.value = "";

  for (const preset of ONBOARDING_CLOUD_PRESETS) {
    const draft = cloudDrafts[preset.id];
    if (!draft?.checked || isCloudAdded(preset)) continue;
    const displayName = draft.name.trim() || preset.name;
    if (!draft.model.trim() || (preset.provider === "compatible" && !draft.baseUrl.trim())) {
      errorMsg.value = t("onboard.cloudNeedModelError", { name: displayName });
      return;
    }
    if (draft.authMode === "stored" && !draft.apiKey.trim()) {
      errorMsg.value = t("onboard.cloudNeedKeyError", { name: displayName });
      return;
    }
  }

  saving.value = true;
  const createdBots: BotConfig[] = [];
  const joinGroup = addToDefaultGroup.value;

  try {
    // 1. Direct CLIs -> register into engineProviders & enable default CLI model in sidebar
    for (const preset of ONBOARDING_CLI_PRESETS) {
      if (!cliChecked[preset.provider] || !cliInstalled[preset.provider] || isCliAdded(preset)) {
        continue;
      }
      const res = await store.toggleEngineModelEnabled(
        preset.provider,
        CLI_DEFAULT_MODEL_KEY,
        true,
        {
          inSidebar: true,
          customName: preset.name,
          addToDefaultGroup: joinGroup,
        },
      );
      if (res.ok && res.entry) {
        createdBots.push(res.entry);
      }
    }

    // 2. Local Model Servers (Ollama / LM Studio)
    for (const svc of localServices.value) {
      const chosenModel = (localSelectedModel[svc.provider] || "").trim();
      if (
        !localModelChecked[svc.provider] ||
        !svc.reachable ||
        !chosenModel ||
        isLocalSvcAdded(svc.provider)
      ) {
        continue;
      }
      const eng = store.engineProviders.find((e) => e.id === svc.provider);
      if (eng) {
        await store.saveEngineProvider({
          ...eng,
          enabled: true,
          baseUrl: svc.baseUrl,
          cachedModels: [...svc.models],
        });
      }
      const res = await store.toggleEngineModelEnabled(svc.provider, chosenModel, true, {
        inSidebar: true,
        addToDefaultGroup: joinGroup,
      });
      if (res.ok && res.entry) {
        createdBots.push(res.entry);
      }
    }

    // 3. Cloud API cards -> save into matching built-in engine & enable selected sub-model
    for (const preset of ONBOARDING_CLOUD_PRESETS) {
      const draft = cloudDrafts[preset.id];
      if (!draft?.checked || isCloudAdded(preset)) continue;

      const eng = store.engineProviders.find((e) => e.id === preset.id);
      const secretId = eng?.secretId || createId("sec");
      if (draft.authMode === "stored") {
        await saveApiSecret(secretId, draft.apiKey.trim());
      }
      if (eng) {
        await store.saveEngineProvider({
          ...eng,
          enabled: true,
          authMode: draft.authMode,
          secretId,
          keyEnv: draft.authMode === "env" ? preset.keyEnv : eng.keyEnv,
          baseUrl: draft.baseUrl.trim() || preset.baseUrl || eng.baseUrl,
        });
      }
      const modelId = draft.model.trim() || preset.defaultModel;
      const res = await store.toggleEngineModelEnabled(preset.id, modelId, true, {
        inSidebar: true,
        addToDefaultGroup: joinGroup,
      });
      draft.apiKey = "";
      if (res.ok && res.entry) {
        createdBots.push(res.entry);
      }
    }

    await store.dismissOnboardingWizard();
    if (!store.activeTarget && createdBots.length > 0) {
      await store.selectDM(createdBots[0].id);
    }
    if (createdBots.length > 0) {
      store.showToast(t("onboard.addedToast", { count: createdBots.length }));
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div
    v-if="store.onboardingModalOpen"
    class="mf-modal-backdrop"
    @click.self="void handleSkip()"
  >
    <div class="mf-modal mf-onboard-modal">
      <div class="mf-modal-header">
        <div>
          <h3>{{ t("onboard.title") }}</h3>
          <div class="mf-muted mf-onboard-sub">{{ t("onboard.subtitle") }}</div>
        </div>
        <div class="mf-onboard-head-actions">
          <button
            type="button"
            class="mf-mini-btn"
            :disabled="scanning || saving"
            @click="void runEnvironmentScan()"
          >
            {{ scanning ? t("onboard.scanning") : t("onboard.rescan") }}
          </button>
          <button type="button" class="mf-icon-btn" @click="void handleSkip()">✕</button>
        </div>
      </div>

      <div class="mf-modal-body mf-onboard-body">
        <!-- 1. Local Direct CLIs -->
        <section class="mf-onboard-section">
          <div class="mf-onboard-sec-title">{{ t("onboard.secCli") }}</div>
          <div class="mf-onboard-grid">
            <label
              v-for="preset in ONBOARDING_CLI_PRESETS"
              :key="preset.provider"
              class="mf-onboard-card"
              :class="{
                selected: cliChecked[preset.provider] && cliInstalled[preset.provider] && !isCliAdded(preset),
                disabled: !cliInstalled[preset.provider] || isCliAdded(preset),
              }"
            >
              <input
                v-model="cliChecked[preset.provider]"
                type="checkbox"
                :disabled="!cliInstalled[preset.provider] || isCliAdded(preset)"
              />
              <span class="mf-onboard-avatar" :style="{ background: preset.color }">
                {{ preset.avatar }}
              </span>
              <div class="mf-onboard-card-info">
                <div class="mf-onboard-card-name">{{ preset.name }}</div>
                <div
                  class="mf-onboard-status"
                  :class="{ ok: cliInstalled[preset.provider] || isCliAdded(preset) }"
                >
                  <template v-if="isCliAdded(preset)">{{ t("onboard.alreadyAdded") }}</template>
                  <template v-else-if="cliInstalled[preset.provider]">{{ t("onboard.cliReady") }}</template>
                  <template v-else>{{ t("onboard.cliMissing") }}</template>
                </div>
              </div>
            </label>
          </div>
        </section>

        <!-- 2. Local Model Services (Ollama / LM Studio) -->
        <section class="mf-onboard-section">
          <div class="mf-onboard-sec-title">{{ t("onboard.secLocalModel") }}</div>
          <div class="mf-onboard-grid">
            <div
              v-for="svc in localServices"
              :key="svc.provider"
              class="mf-onboard-card mf-onboard-card-stack"
              :class="{
                selected:
                  localModelChecked[svc.provider] &&
                  svc.reachable &&
                  !isLocalSvcAdded(svc.provider),
                disabled: !svc.reachable || svc.models.length === 0 || isLocalSvcAdded(svc.provider),
              }"
            >
              <label class="mf-onboard-card-top">
                <input
                  v-model="localModelChecked[svc.provider]"
                  type="checkbox"
                  :disabled="!svc.reachable || svc.models.length === 0 || isLocalSvcAdded(svc.provider)"
                />
                <span
                  class="mf-onboard-avatar"
                  :style="{ background: svc.provider === 'ollama' ? '#0d9488' : '#6366f1' }"
                >
                  {{ svc.provider === "ollama" ? "🦙" : "🧪" }}
                </span>
                <div class="mf-onboard-card-info">
                  <div class="mf-onboard-card-name">
                    {{ svc.provider === "ollama" ? "Ollama" : "LM Studio" }}
                  </div>
                  <div
                    class="mf-onboard-status"
                    :class="{ ok: (svc.reachable && svc.models.length > 0) || isLocalSvcAdded(svc.provider) }"
                  >
                    <template v-if="isLocalSvcAdded(svc.provider)">
                      {{ t("onboard.alreadyAdded") }}
                    </template>
                    <template v-else-if="svc.reachable && svc.models.length > 0">
                      {{ t("onboard.localRunning", { count: svc.models.length }) }}
                    </template>
                    <template v-else-if="svc.reachable">
                      {{ t("onboard.localNoModels") }}
                    </template>
                    <template v-else>
                      {{ t("onboard.localOffline", { url: svc.baseUrl.replace("/v1", "") }) }}
                    </template>
                  </div>
                </div>
              </label>
              <select
                v-if="svc.reachable && svc.models.length > 0 && !isLocalSvcAdded(svc.provider)"
                v-model="localSelectedModel[svc.provider]"
                class="mf-input mf-onboard-inline-input"
              >
                <option v-for="m in localServices.find((x) => x.provider === svc.provider)?.models ?? []" :key="m" :value="m">{{ m }}</option>
              </select>
            </div>
          </div>
        </section>

        <!-- 3. Cloud API Quick Setup Cards -->
        <section class="mf-onboard-section">
          <div class="mf-onboard-sec-title">{{ t("onboard.secCloud") }}</div>
          <div class="mf-onboard-cloud-list">
            <div
              v-for="preset in ONBOARDING_CLOUD_PRESETS"
              :key="preset.id"
              class="mf-onboard-cloud-card"
              :class="{
                selected: cloudDrafts[preset.id]?.checked && !isCloudAdded(preset),
                disabled: isCloudAdded(preset),
              }"
            >
              <div class="mf-onboard-cloud-head">
                <label class="mf-onboard-card-top">
                  <input
                    v-model="cloudDrafts[preset.id].checked"
                    type="checkbox"
                    :disabled="isCloudAdded(preset)"
                  />
                  <span class="mf-onboard-avatar" :style="{ background: preset.color }">
                    {{ preset.avatar }}
                  </span>
                  <div class="mf-onboard-card-info">
                    <div class="mf-onboard-card-name">{{ preset.name }}</div>
                    <div
                      class="mf-onboard-status"
                      :class="{ ok: cloudDrafts[preset.id]?.envAvailable || isCloudAdded(preset) }"
                    >
                      <template v-if="isCloudAdded(preset)">
                        {{ t("onboard.alreadyAdded") }}
                      </template>
                      <template v-else-if="cloudDrafts[preset.id]?.envAvailable">
                        {{ t("onboard.envDetected", { env: preset.keyEnv }) }}
                      </template>
                      <template v-else>
                        {{ cloudDrafts[preset.id]?.baseUrl || preset.defaultModel }}
                      </template>
                    </div>
                  </div>
                </label>

                <div class="mf-onboard-auth-switch">
                  <template v-if="preset.altBaseUrls && !isCloudAdded(preset)">
                    <button
                      v-for="alt in preset.altBaseUrls"
                      :key="alt.url"
                      type="button"
                      class="mf-mini-btn"
                      :class="{ primary: cloudDrafts[preset.id].baseUrl === alt.url }"
                      @click="cloudDrafts[preset.id].baseUrl = alt.url"
                    >
                      {{ alt.label }}
                    </button>
                  </template>
                  <template v-if="cloudDrafts[preset.id]?.envAvailable && !isCloudAdded(preset)">
                    <button
                      type="button"
                      class="mf-mini-btn"
                      :class="{ primary: cloudDrafts[preset.id].authMode === 'env' }"
                      @click="
                        cloudDrafts[preset.id].authMode = 'env';
                        cloudDrafts[preset.id].checked = true;
                      "
                    >
                      {{ t("onboard.useEnvMode", { env: preset.keyEnv }) }}
                    </button>
                    <button
                      type="button"
                      class="mf-mini-btn"
                      :class="{ primary: cloudDrafts[preset.id].authMode === 'stored' }"
                      @click="cloudDrafts[preset.id].authMode = 'stored'"
                    >
                      {{ t("onboard.useStoredKey") }}
                    </button>
                  </template>
                </div>
              </div>

              <div v-if="!isCloudAdded(preset)" class="mf-onboard-cloud-fields">
                <input
                  v-if="cloudDrafts[preset.id].authMode === 'stored'"
                  v-model="cloudDrafts[preset.id].apiKey"
                  type="password"
                  autocomplete="off"
                  class="mf-input"
                  :placeholder="t('onboard.apiKeyPlaceholder')"
                  @input="onCloudKeyInput(preset.id)"
                />
                <div v-if="preset.provider === 'compatible'" class="mf-onboard-compat-row">
                  <input
                    v-model="cloudDrafts[preset.id].name"
                    type="text"
                    class="mf-input"
                    :placeholder="t('onboard.customNamePlaceholder')"
                  />
                  <input
                    v-model="cloudDrafts[preset.id].baseUrl"
                    type="text"
                    class="mf-input"
                    :placeholder="t('onboard.baseUrlPlaceholder')"
                  />
                  <input
                    v-model="cloudDrafts[preset.id].model"
                    type="text"
                    class="mf-input"
                    :placeholder="t('onboard.modelPlaceholder')"
                  />
                </div>
              </div>
            </div>
          </div>
        </section>

        <div v-if="errorMsg" class="mf-error-text mf-onboard-error">{{ errorMsg }}</div>
      </div>

      <div class="mf-modal-footer mf-onboard-footer">
        <label class="mf-onboard-group-check">
          <input v-model="addToDefaultGroup" type="checkbox" />
          <span>{{ t("onboard.joinDefaultGroup") }}</span>
        </label>
        <div class="mf-onboard-footer-btns">
          <button type="button" class="mf-btn" :disabled="saving" @click="void handleSkip()">
            {{ t("onboard.skipBtn") }}
          </button>
          <button
            type="button"
            class="mf-btn primary"
            :disabled="saving || selectedCount === 0"
            @click="void handleConfirm()"
          >
            {{ saving ? t("onboard.addingBtn") : t("onboard.confirmBtn", { count: selectedCount }) }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
