<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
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
import { projectIcon } from "@/utils/icons";
import { createId } from "@/utils/id";
import {
  checkApiProfile,
  isTauriRuntime,
  pickLocalDirectory,
  probeLocalModelServicesNative,
  saveApiSecret,
} from "@/utils/nativeBridge";

const store = useWorkbenchStore();
const { t } = useI18n();

const QUICK_PROJECT_ICONS = ["🚀", "📁", "💻", "🧭", "🛠", "📦", "🌐", "📝", "🧪", "📊"] as const;

const wizardStep = ref<1 | 2>(1);
const selectedItemKey = ref<string>("cli:codex");
const scanning = ref(false);
const saving = ref(false);
const errorMsg = ref("");
const alsoAddToDirect = ref(false);
const sessionAddedBotIds = ref<string[]>([]);

const cliInstalled = reactive<Record<string, boolean>>({});
const cliChecked = reactive<Record<string, boolean>>({});
const cliCustomModel = reactive<Record<string, string>>({});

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
  customName: string;
  baseUrl: string;
  model: string;
}

const cloudDrafts = reactive<Record<string, CloudDraftState>>({});

// Step 2: New Group Project state
const projIcon = ref("🚀");
const projName = ref("");
const projNameInputRef = ref<HTMLInputElement | null>(null);
const projWorkDir = ref("");
const projAllowCliWrite = ref(false);
const projBackground = ref("");
const creatingProject = ref(false);

function initDrafts(): void {
  for (const cli of ONBOARDING_CLI_PRESETS) {
    cliCustomModel[cli.provider] = "";
  }
  for (const preset of ONBOARDING_CLOUD_PRESETS) {
    cloudDrafts[preset.id] = {
      checked: false,
      envAvailable: false,
      authMode: "stored",
      apiKey: "",
      customName: "",
      baseUrl: preset.baseUrl || "",
      model: preset.defaultModel,
    };
  }
}

initDrafts();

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

function pickInitialSelectedKey(): void {
  for (const cli of ONBOARDING_CLI_PRESETS) {
    if (cliInstalled[cli.provider] && !isCliAdded(cli)) {
      selectedItemKey.value = `cli:${cli.provider}`;
      return;
    }
  }
  for (const svc of localServices.value) {
    if (svc.reachable && svc.models.length > 0 && !isLocalSvcAdded(svc.provider)) {
      selectedItemKey.value = `local:${svc.provider}`;
      return;
    }
  }
  for (const cloud of ONBOARDING_CLOUD_PRESETS) {
    if (cloudDrafts[cloud.id]?.envAvailable && !isCloudAdded(cloud)) {
      selectedItemKey.value = `cloud:${cloud.id}`;
      return;
    }
  }
  const firstUnaddedCloud = ONBOARDING_CLOUD_PRESETS.find((p) => !isCloudAdded(p));
  if (firstUnaddedCloud) {
    selectedItemKey.value = `cloud:${firstUnaddedCloud.id}`;
    return;
  }
  selectedItemKey.value = "cli:codex";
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
    pickInitialSelectedKey();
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
    wizardStep.value = 1;
    alsoAddToDirect.value = false;
    sessionAddedBotIds.value = [];
    projIcon.value = "🚀";
    projName.value = "";
    projWorkDir.value = "";
    projAllowCliWrite.value = false;
    projBackground.value = "";
    errorMsg.value = "";
    initDrafts();
    selectedItemKey.value = "cli:codex";
    void runEnvironmentScan();
  },
  { immediate: true },
);

watch(alsoAddToDirect, (visible) => {
  for (const botId of sessionAddedBotIds.value) {
    void store.setModelSidebarVisible(botId, visible);
  }
});

const activeCliPreset = computed<OnboardingCliPreset | null>(() => {
  if (!selectedItemKey.value.startsWith("cli:")) return null;
  const prov = selectedItemKey.value.slice(4);
  return ONBOARDING_CLI_PRESETS.find((p) => p.provider === prov) ?? null;
});

const activeLocalService = computed<LocalModelServiceInfo | null>(() => {
  if (!selectedItemKey.value.startsWith("local:")) return null;
  const prov = selectedItemKey.value.slice(6);
  return localServices.value.find((s) => s.provider === prov) ?? null;
});

const activeCloudPreset = computed<OnboardingCloudPreset | null>(() => {
  if (!selectedItemKey.value.startsWith("cloud:")) return null;
  const id = selectedItemKey.value.slice(6);
  return ONBOARDING_CLOUD_PRESETS.find((p) => p.id === id) ?? null;
});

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

const defaultGroupMembers = computed<BotConfig[]>(() => {
  const grp = store.groups[0] ?? store.group;
  const memberIds = new Set(grp?.botIds ?? []);
  return store.bots.filter((b) => b.enabled && memberIds.has(b.id));
});

async function persistSelectedModels(): Promise<boolean> {
  errorMsg.value = "";
  for (const preset of ONBOARDING_CLOUD_PRESETS) {
    const draft = cloudDrafts[preset.id];
    if (!draft?.checked || isCloudAdded(preset)) continue;
    const displayName = draft.customName.trim() || preset.name;
    if (!draft.model.trim() || (preset.provider === "compatible" && !draft.baseUrl.trim())) {
      selectedItemKey.value = `cloud:${preset.id}`;
      errorMsg.value = t("onboard.cloudNeedModelError", { name: displayName });
      return false;
    }
    if (draft.authMode === "stored" && !draft.apiKey.trim()) {
      selectedItemKey.value = `cloud:${preset.id}`;
      errorMsg.value = t("onboard.cloudNeedKeyError", { name: displayName });
      return false;
    }
  }

  if (selectedCount.value === 0) return true;

  saving.value = true;
  const createdBots: BotConfig[] = [];
  const showInDirect = alsoAddToDirect.value;

  try {
    // 1. Direct CLIs -> auto-join Group Chats; join Direct only if alsoAddToDirect is checked
    for (const preset of ONBOARDING_CLI_PRESETS) {
      if (!cliChecked[preset.provider] || !cliInstalled[preset.provider] || isCliAdded(preset)) {
        continue;
      }
      const customMdl = (cliCustomModel[preset.provider] || "").trim();
      const res = await store.toggleEngineModelEnabled(
        preset.provider,
        customMdl || CLI_DEFAULT_MODEL_KEY,
        true,
        {
          inSidebar: showInDirect,
          customName: customMdl ? undefined : preset.name,
          addToDefaultGroup: true,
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
        inSidebar: showInDirect,
        addToDefaultGroup: true,
      });
      if (res.ok && res.entry) {
        createdBots.push(res.entry);
      }
    }

    // 3. Cloud API providers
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
          name: draft.customName.trim() || eng.name,
          authMode: draft.authMode,
          secretId,
          keyEnv: draft.authMode === "env" ? preset.keyEnv : eng.keyEnv,
          baseUrl: draft.baseUrl.trim() || preset.baseUrl || eng.baseUrl,
        });
      }
      const modelId = draft.model.trim() || preset.defaultModel;
      const res = await store.toggleEngineModelEnabled(preset.id, modelId, true, {
        inSidebar: showInDirect,
        addToDefaultGroup: true,
      });
      draft.apiKey = "";
      draft.checked = false;
      if (res.ok && res.entry) {
        createdBots.push(res.entry);
      }
    }

    for (const bot of createdBots) {
      if (!sessionAddedBotIds.value.includes(bot.id)) {
        sessionAddedBotIds.value.push(bot.id);
      }
    }
    if (createdBots.length > 0) {
      store.showToast(t("onboard.addedToast", { count: createdBots.length }));
    }
    return true;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
    return false;
  } finally {
    saving.value = false;
  }
}

async function handleSkip(): Promise<void> {
  await store.dismissOnboardingWizard();
  if (!store.activeTarget && defaultGroupMembers.value.length > 0) {
    await store.selectProjectHome(store.groups[0]?.id || store.group.id);
  }
}

async function handleConfirmAddOnly(): Promise<void> {
  if (saving.value || selectedCount.value === 0) return;
  await persistSelectedModels();
}

async function handleNextStep(): Promise<void> {
  if (saving.value) return;
  if (selectedCount.value > 0) {
    const ok = await persistSelectedModels();
    if (!ok) return;
  } else {
    errorMsg.value = "";
  }
  wizardStep.value = 2;
  void nextTick(() => projNameInputRef.value?.focus());
}

function handleBackToStep1(): void {
  if (creatingProject.value) return;
  errorMsg.value = "";
  wizardStep.value = 1;
}

async function browseStep2WorkDir(): Promise<void> {
  const picked = await pickLocalDirectory();
  if (picked) {
    projWorkDir.value = picked;
    if (!projName.value.trim()) {
      const base = picked.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
      if (base) projName.value = base;
    }
  } else {
    store.showToast(t("projectModal.msg.dirPickerUnsupported"));
  }
}

async function handleCreateGroupProject(): Promise<void> {
  if (creatingProject.value) return;
  errorMsg.value = "";
  if (projIcon.value.trim() && projectIcon(projIcon.value) !== projIcon.value.trim()) {
    errorMsg.value = t("projectModal.msg.iconSingleChar");
    return;
  }
  if (!projName.value.trim()) {
    errorMsg.value = t("projectModal.msg.nameRequired");
    void nextTick(() => projNameInputRef.value?.focus());
    return;
  }
  creatingProject.value = true;
  try {
    const targetGroupId = store.groups[0]?.id || store.group.id;
    await store.selectProjectHome(targetGroupId);
    const cleanDir = projWorkDir.value.trim();
    await store.saveProject({
      name: projName.value.trim(),
      icon: projIcon.value.trim() || "🚀",
      workDir: cleanDir,
      background: projBackground.value.trim(),
      writeDirs: projAllowCliWrite.value && cleanDir ? [cleanDir] : [],
    });
    await store.dismissOnboardingWizard();
    store.showToast(t("projectModal.msg.created"));
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    creatingProject.value = false;
  }
}
</script>

<template>
  <div
    v-if="store.onboardingModalOpen"
    class="mf-modal-backdrop"
    data-testid="ai-onboarding-modal"
    @click.self="void handleSkip()"
  >
    <div class="mf-modal mf-onboard-modal">
      <div class="mf-modal-header">
        <div>
          <div class="mf-onboard-title-row">
            <h3>{{ t("onboard.title") }}</h3>
            <div class="mf-onboard-steps-bar" role="tablist">
              <button
                type="button"
                class="mf-onboard-step-pill"
                :class="{ active: wizardStep === 1, done: wizardStep === 2 }"
                data-testid="onboard-step-1-pill"
                @click="handleBackToStep1"
              >
                {{ t("onboard.step1Badge") }}
              </button>
              <span class="mf-onboard-step-arrow" aria-hidden="true">→</span>
              <button
                type="button"
                class="mf-onboard-step-pill"
                :class="{ active: wizardStep === 2 }"
                data-testid="onboard-step-2-pill"
                @click="void handleNextStep()"
              >
                {{ t("onboard.step2Badge") }}
              </button>
            </div>
          </div>
          <div class="mf-muted mf-onboard-sub">
            {{ wizardStep === 1 ? t("onboard.subtitle") : t("onboard.step2Subtitle") }}
          </div>
        </div>
        <div class="mf-onboard-head-actions">
          <button
            v-if="wizardStep === 1"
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

      <!-- STEP 1: Left Model List + Right Detail Config Pane -->
      <template v-if="wizardStep === 1">
        <div class="mf-modal-body mf-onboard-body mf-onboard-split-body">
          <div class="mf-onboard-master-detail">
            <!-- Left Sidebar: Model / Provider List -->
            <div class="mf-onboard-model-list" data-testid="onboard-left-model-list">
              <div class="mf-onboard-list-group-label">{{ t("onboard.catCli") }}</div>
              <div
                v-for="preset in ONBOARDING_CLI_PRESETS"
                :key="`cli:${preset.provider}`"
                class="mf-onboard-list-item"
                :class="{
                  active: selectedItemKey === `cli:${preset.provider}`,
                  checked: cliChecked[preset.provider] && cliInstalled[preset.provider] && !isCliAdded(preset),
                }"
                @click="selectedItemKey = `cli:${preset.provider}`"
              >
                <input
                  v-model="cliChecked[preset.provider]"
                  type="checkbox"
                  :disabled="!cliInstalled[preset.provider] || isCliAdded(preset)"
                  @click.stop
                />
                <span class="mf-onboard-avatar sm" :style="{ background: preset.color }">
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
              </div>

              <div class="mf-onboard-list-group-label">{{ t("onboard.catLocal") }}</div>
              <div
                v-for="svc in localServices"
                :key="`local:${svc.provider}`"
                class="mf-onboard-list-item"
                :class="{
                  active: selectedItemKey === `local:${svc.provider}`,
                  checked: localModelChecked[svc.provider] && svc.reachable && !isLocalSvcAdded(svc.provider),
                }"
                @click="selectedItemKey = `local:${svc.provider}`"
              >
                <input
                  v-model="localModelChecked[svc.provider]"
                  type="checkbox"
                  :disabled="!svc.reachable || svc.models.length === 0 || isLocalSvcAdded(svc.provider)"
                  @click.stop
                />
                <span
                  class="mf-onboard-avatar sm"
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
                    <template v-if="isLocalSvcAdded(svc.provider)">{{ t("onboard.alreadyAdded") }}</template>
                    <template v-else-if="svc.reachable && svc.models.length > 0">
                      {{ t("onboard.localRunning", { count: svc.models.length }) }}
                    </template>
                    <template v-else-if="svc.reachable">{{ t("onboard.localNoModels") }}</template>
                    <template v-else>{{ t("onboard.localOffline", { url: svc.baseUrl.replace("/v1", "") }) }}</template>
                  </div>
                </div>
              </div>

              <div class="mf-onboard-list-group-label">{{ t("onboard.catCloud") }}</div>
              <div
                v-for="preset in ONBOARDING_CLOUD_PRESETS"
                :key="`cloud:${preset.id}`"
                class="mf-onboard-list-item"
                :class="{
                  active: selectedItemKey === `cloud:${preset.id}`,
                  checked: cloudDrafts[preset.id]?.checked && !isCloudAdded(preset),
                }"
                @click="selectedItemKey = `cloud:${preset.id}`"
              >
                <input
                  v-model="cloudDrafts[preset.id].checked"
                  type="checkbox"
                  :disabled="isCloudAdded(preset)"
                  @click.stop
                />
                <span class="mf-onboard-avatar sm" :style="{ background: preset.color }">
                  {{ preset.avatar }}
                </span>
                <div class="mf-onboard-card-info">
                  <div class="mf-onboard-card-name">
                    {{ cloudDrafts[preset.id]?.customName.trim() || preset.name }}
                  </div>
                  <div
                    class="mf-onboard-status"
                    :class="{ ok: cloudDrafts[preset.id]?.envAvailable || isCloudAdded(preset) }"
                  >
                    <template v-if="isCloudAdded(preset)">{{ t("onboard.alreadyAdded") }}</template>
                    <template v-else-if="cloudDrafts[preset.id]?.envAvailable">
                      {{ t("onboard.envDetected", { env: preset.keyEnv }) }}
                    </template>
                    <template v-else>{{ cloudDrafts[preset.id]?.model || preset.defaultModel }}</template>
                  </div>
                </div>
              </div>
            </div>

            <!-- Right Detail Pane: Active Model Configuration -->
            <div class="mf-onboard-detail-pane" data-testid="onboard-right-detail-pane">
              <!-- A. Direct CLI Detail -->
              <template v-if="activeCliPreset">
                <div class="mf-onboard-detail-head">
                  <div class="mf-onboard-detail-title-wrap">
                    <span class="mf-onboard-avatar lg" :style="{ background: activeCliPreset.color }">
                      {{ activeCliPreset.avatar }}
                    </span>
                    <div>
                      <div class="mf-onboard-detail-title">
                        <span>{{ activeCliPreset.name }}</span>
                        <span class="mf-pill-subtle">{{ t("onboard.defaultGroupTag") }}</span>
                      </div>
                      <div
                        class="mf-onboard-status"
                        :class="{ ok: cliInstalled[activeCliPreset.provider] || isCliAdded(activeCliPreset) }"
                      >
                        <template v-if="isCliAdded(activeCliPreset)">{{ t("onboard.alreadyAdded") }}</template>
                        <template v-else-if="cliInstalled[activeCliPreset.provider]">{{ t("onboard.cliReady") }}</template>
                        <template v-else>{{ t("onboard.cliMissing") }}</template>
                      </div>
                    </div>
                  </div>
                  <button
                    v-if="!isCliAdded(activeCliPreset)"
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: cliChecked[activeCliPreset.provider] && cliInstalled[activeCliPreset.provider] }"
                    :disabled="!cliInstalled[activeCliPreset.provider]"
                    @click="cliChecked[activeCliPreset.provider] = !cliChecked[activeCliPreset.provider]"
                  >
                    {{
                      cliChecked[activeCliPreset.provider] && cliInstalled[activeCliPreset.provider]
                        ? t("onboard.includeToggleOn")
                        : t("onboard.includeToggleOff")
                    }}
                  </button>
                </div>

                <div class="mf-ops-hint-box">
                  {{
                    cliInstalled[activeCliPreset.provider] || isCliAdded(activeCliPreset)
                      ? t("onboard.cliReadyDetail")
                      : t("onboard.cliMissingDetail")
                  }}
                </div>

                <div v-if="!isCliAdded(activeCliPreset)" class="mf-field">
                  <label>{{ t("onboard.cliModelLabel") }}</label>
                  <input
                    v-model="cliCustomModel[activeCliPreset.provider]"
                    type="text"
                    class="mf-input"
                    :disabled="!cliInstalled[activeCliPreset.provider]"
                    :placeholder="t('onboard.cliModelPlaceholder')"
                  />
                </div>
              </template>

              <!-- B. Local Model Server Detail -->
              <template v-else-if="activeLocalService">
                <div class="mf-onboard-detail-head">
                  <div class="mf-onboard-detail-title-wrap">
                    <span
                      class="mf-onboard-avatar lg"
                      :style="{ background: activeLocalService.provider === 'ollama' ? '#0d9488' : '#6366f1' }"
                    >
                      {{ activeLocalService.provider === "ollama" ? "🦙" : "🧪" }}
                    </span>
                    <div>
                      <div class="mf-onboard-detail-title">
                        <span>{{ activeLocalService.provider === "ollama" ? "Ollama" : "LM Studio" }}</span>
                        <span class="mf-pill-subtle">{{ t("onboard.defaultGroupTag") }}</span>
                      </div>
                      <div
                        class="mf-onboard-status"
                        :class="{
                          ok:
                            (activeLocalService.reachable && activeLocalService.models.length > 0) ||
                            isLocalSvcAdded(activeLocalService.provider),
                        }"
                      >
                        <template v-if="isLocalSvcAdded(activeLocalService.provider)">
                          {{ t("onboard.alreadyAdded") }}
                        </template>
                        <template v-else-if="activeLocalService.reachable && activeLocalService.models.length > 0">
                          {{ t("onboard.localRunning", { count: activeLocalService.models.length }) }}
                        </template>
                        <template v-else-if="activeLocalService.reachable">
                          {{ t("onboard.localNoModels") }}
                        </template>
                        <template v-else>
                          {{ t("onboard.localOffline", { url: activeLocalService.baseUrl.replace("/v1", "") }) }}
                        </template>
                      </div>
                    </div>
                  </div>
                  <button
                    v-if="!isLocalSvcAdded(activeLocalService.provider)"
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: localModelChecked[activeLocalService.provider] && activeLocalService.reachable }"
                    :disabled="!activeLocalService.reachable || activeLocalService.models.length === 0"
                    @click="localModelChecked[activeLocalService.provider] = !localModelChecked[activeLocalService.provider]"
                  >
                    {{
                      localModelChecked[activeLocalService.provider] && activeLocalService.reachable
                        ? t("onboard.includeToggleOn")
                        : t("onboard.includeToggleOff")
                    }}
                  </button>
                </div>

                <div
                  v-if="activeLocalService.reachable && activeLocalService.models.length > 0 && !isLocalSvcAdded(activeLocalService.provider)"
                  class="mf-field"
                >
                  <label>{{ t("onboard.localSelectModelLabel") }}</label>
                  <select
                    v-model="localSelectedModel[activeLocalService.provider]"
                    class="mf-input"
                    @change="localModelChecked[activeLocalService.provider] = true"
                  >
                    <option v-for="m in activeLocalService.models" :key="m" :value="m">{{ m }}</option>
                  </select>
                </div>
                <div v-else-if="!isLocalSvcAdded(activeLocalService.provider)" class="mf-ops-hint-box">
                  {{ t("onboard.localOfflineDetail", { url: activeLocalService.baseUrl.replace("/v1", "") }) }}
                </div>
              </template>

              <!-- C. Cloud API Provider Detail -->
              <template v-else-if="activeCloudPreset && cloudDrafts[activeCloudPreset.id]">
                <div class="mf-onboard-detail-head">
                  <div class="mf-onboard-detail-title-wrap">
                    <span class="mf-onboard-avatar lg" :style="{ background: activeCloudPreset.color }">
                      {{ activeCloudPreset.avatar }}
                    </span>
                    <div>
                      <div class="mf-onboard-detail-title">
                        <span>{{ cloudDrafts[activeCloudPreset.id].customName.trim() || activeCloudPreset.name }}</span>
                        <span class="mf-pill-subtle">{{ t("onboard.defaultGroupTag") }}</span>
                      </div>
                      <div
                        class="mf-onboard-status"
                        :class="{ ok: cloudDrafts[activeCloudPreset.id].envAvailable || isCloudAdded(activeCloudPreset) }"
                      >
                        <template v-if="isCloudAdded(activeCloudPreset)">
                          {{ t("onboard.alreadyAdded") }}
                        </template>
                        <template v-else-if="cloudDrafts[activeCloudPreset.id].envAvailable">
                          {{ t("onboard.envDetected", { env: activeCloudPreset.keyEnv }) }}
                        </template>
                        <template v-else>
                          {{ cloudDrafts[activeCloudPreset.id].baseUrl || activeCloudPreset.defaultModel }}
                        </template>
                      </div>
                    </div>
                  </div>
                  <button
                    v-if="!isCloudAdded(activeCloudPreset)"
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: cloudDrafts[activeCloudPreset.id].checked }"
                    @click="cloudDrafts[activeCloudPreset.id].checked = !cloudDrafts[activeCloudPreset.id].checked"
                  >
                    {{
                      cloudDrafts[activeCloudPreset.id].checked
                        ? t("onboard.includeToggleOn")
                        : t("onboard.includeToggleOff")
                    }}
                  </button>
                </div>

                <template v-if="!isCloudAdded(activeCloudPreset)">
                  <div
                    v-if="activeCloudPreset.altBaseUrls || cloudDrafts[activeCloudPreset.id].envAvailable"
                    class="mf-onboard-auth-switch"
                  >
                    <template v-if="activeCloudPreset.altBaseUrls">
                      <button
                        v-for="alt in activeCloudPreset.altBaseUrls"
                        :key="alt.url"
                        type="button"
                        class="mf-mini-btn"
                        :class="{ primary: cloudDrafts[activeCloudPreset.id].baseUrl === alt.url }"
                        @click="cloudDrafts[activeCloudPreset.id].baseUrl = alt.url"
                      >
                        {{ alt.label }}
                      </button>
                    </template>
                    <template v-if="cloudDrafts[activeCloudPreset.id].envAvailable">
                      <button
                        type="button"
                        class="mf-mini-btn"
                        :class="{ primary: cloudDrafts[activeCloudPreset.id].authMode === 'env' }"
                        @click="
                          cloudDrafts[activeCloudPreset.id].authMode = 'env';
                          cloudDrafts[activeCloudPreset.id].checked = true;
                        "
                      >
                        {{ t("onboard.useEnvMode", { env: activeCloudPreset.keyEnv }) }}
                      </button>
                      <button
                        type="button"
                        class="mf-mini-btn"
                        :class="{ primary: cloudDrafts[activeCloudPreset.id].authMode === 'stored' }"
                        @click="cloudDrafts[activeCloudPreset.id].authMode = 'stored'"
                      >
                        {{ t("onboard.useStoredKey") }}
                      </button>
                    </template>
                  </div>

                  <div v-if="cloudDrafts[activeCloudPreset.id].authMode === 'stored'" class="mf-field">
                    <label>{{ t("onboard.cloudKeyLabel") }}</label>
                    <input
                      v-model="cloudDrafts[activeCloudPreset.id].apiKey"
                      type="password"
                      autocomplete="off"
                      class="mf-input"
                      :placeholder="t('onboard.apiKeyPlaceholder')"
                      @input="onCloudKeyInput(activeCloudPreset.id)"
                    />
                  </div>

                  <div class="mf-field">
                    <label>{{ t("onboard.cloudModelLabel") }}</label>
                    <input
                      v-model="cloudDrafts[activeCloudPreset.id].model"
                      type="text"
                      class="mf-input"
                      :placeholder="t('onboard.modelPlaceholder')"
                    />
                  </div>

                  <div v-if="activeCloudPreset.provider === 'compatible'" class="mf-field-grid">
                    <div class="mf-field">
                      <label>{{ t("onboard.cloudDisplayNameLabel") }}</label>
                      <input
                        :value="cloudDrafts[activeCloudPreset.id].customName || activeCloudPreset.name"
                        type="text"
                        class="mf-input"
                        :placeholder="t('onboard.customNamePlaceholder')"
                        @input="cloudDrafts[activeCloudPreset.id].customName = ($event.target as HTMLInputElement).value"
                      />
                    </div>
                    <div class="mf-field">
                      <label>{{ t("onboard.cloudEndpointLabel") }}</label>
                      <input
                        v-model="cloudDrafts[activeCloudPreset.id].baseUrl"
                        type="text"
                        class="mf-input"
                        :placeholder="t('onboard.baseUrlPlaceholder')"
                      />
                    </div>
                  </div>
                </template>
              </template>

              <div v-if="errorMsg" class="mf-error-text mf-onboard-error">{{ errorMsg }}</div>
            </div>
          </div>
        </div>

        <div class="mf-modal-footer mf-onboard-footer">
          <label class="mf-onboard-group-check" data-testid="onboard-also-direct-check">
            <input v-model="alsoAddToDirect" type="checkbox" />
            <span>{{ t("onboard.alsoAddDirect") }}</span>
          </label>
          <div class="mf-onboard-footer-btns">
            <button type="button" class="mf-btn" :disabled="saving" @click="void handleSkip()">
              {{ t("onboard.skipBtn") }}
            </button>
            <button
              v-if="selectedCount > 0"
              type="button"
              class="mf-btn"
              data-testid="onboard-add-selected-btn"
              :disabled="saving"
              @click="void handleConfirmAddOnly()"
            >
              {{ saving ? t("onboard.addingBtn") : t("onboard.confirmBtn", { count: selectedCount }) }}
            </button>
            <button
              type="button"
              class="mf-btn primary"
              data-testid="onboard-next-step-btn"
              :disabled="saving"
              @click="void handleNextStep()"
            >
              {{ saving ? t("onboard.addingBtn") : t("onboard.nextStepBtn") }}
            </button>
          </div>
        </div>
      </template>

      <!-- STEP 2: Prompt User to Create Group Chat Project -->
      <template v-else>
        <div class="mf-modal-body mf-onboard-body" data-testid="onboard-step-2-pane">
          <div class="mf-onboard-step2-lead">
            <div class="mf-onboard-step2-title">{{ t("onboard.step2LeadTitle") }}</div>
            <div class="mf-muted" style="font-size: 12.5px; line-height: 1.55">
              {{ t("onboard.step2LeadDesc") }}
            </div>
            <div v-if="defaultGroupMembers.length > 0" class="mf-onboard-member-strip">
              <span class="mf-muted" style="font-size: 12px">
                {{ t("onboard.step2ReadyMembers", { count: defaultGroupMembers.length }) }}
              </span>
              <span
                v-for="bot in defaultGroupMembers"
                :key="bot.id"
                class="mf-onboard-member-chip"
              >
                <span>{{ bot.avatar || "🤖" }}</span>
                <span>{{ bot.name }}</span>
              </span>
            </div>
            <div v-else class="mf-muted" style="font-size: 12px">
              {{ t("onboard.step2NoMembersHint") }}
            </div>
          </div>

          <div class="mf-field">
            <label for="onboard-proj-name">{{ t("onboard.step2ProjNameLabel") }}</label>
            <div class="mf-project-title-row">
              <input
                v-model="projIcon"
                type="text"
                class="mf-input mf-project-icon-input"
                :aria-label="t('onboard.step2ProjNameLabel')"
                @focus="($event.target as HTMLInputElement).select()"
              />
              <input
                id="onboard-proj-name"
                ref="projNameInputRef"
                v-model="projName"
                type="text"
                class="mf-input"
                data-testid="onboard-step2-project-name"
                :placeholder="t('onboard.step2ProjNamePlaceholder')"
                @keydown.enter.prevent="void handleCreateGroupProject()"
              />
            </div>
            <div class="mf-modal-icon-strip" style="margin-top: 6px">
              <button
                v-for="ic in QUICK_PROJECT_ICONS"
                :key="ic"
                type="button"
                class="mf-icon-choice"
                :class="{ selected: projIcon === ic }"
                style="width: 30px"
                @click="projIcon = ic"
              >
                {{ ic }}
              </button>
            </div>
          </div>

          <div class="mf-field">
            <label>{{ t("projectModal.workDirLabel") }}</label>
            <div class="mf-input-with-btn">
              <input
                v-model="projWorkDir"
                type="text"
                class="mf-input"
                :placeholder="t('projectModal.workDirPlaceholder')"
              />
              <button type="button" class="mf-btn" @click="void browseStep2WorkDir()">
                {{ t("common.browse") }}
              </button>
            </div>
            <label class="mf-checkbox-line" style="margin-top: 6px">
              <input
                v-model="projAllowCliWrite"
                type="checkbox"
                :disabled="!projWorkDir.trim()"
              />
              <span>{{ t("projectModal.allowCliWriteCheck") }}</span>
            </label>
          </div>

          <div class="mf-field">
            <label for="onboard-proj-bg">{{ t("projectModal.bgLabel") }}</label>
            <textarea
              id="onboard-proj-bg"
              v-model="projBackground"
              rows="3"
              class="mf-textarea-field"
              :placeholder="t('projectModal.bgPlaceholder')"
            />
          </div>

          <div v-if="errorMsg" class="mf-error-text mf-onboard-error">{{ errorMsg }}</div>
        </div>

        <div class="mf-modal-footer mf-onboard-footer">
          <button
            type="button"
            class="mf-btn"
            data-testid="onboard-prev-step-btn"
            :disabled="creatingProject"
            @click="handleBackToStep1"
          >
            {{ t("onboard.prevStepBtn") }}
          </button>
          <div class="mf-onboard-footer-btns">
            <button
              type="button"
              class="mf-btn"
              :disabled="creatingProject"
              @click="void handleSkip()"
            >
              {{ t("onboard.step2SkipBtn") }}
            </button>
            <button
              type="button"
              class="mf-btn primary"
              data-testid="onboard-create-group-project-btn"
              :disabled="creatingProject"
              @click="void handleCreateGroupProject()"
            >
              {{ creatingProject ? t("onboard.step2CreatingBtn") : t("onboard.step2CreateBtn") }}
            </button>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
