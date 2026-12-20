<script setup lang="ts">
import { computed, ref, watch } from "vue";
import IconPickerPopover from "@/components/IconPickerPopover.vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type { ApiProfile, BotConfig, LocalModelServiceInfo, ReasoningEffort } from "@/types/workbench";
import {
  apiProfileError,
  directEngines,
  effectiveAuthMode,
  isDirect,
  isDirectModelDefault,
  isLocalModelProvider,
  isValidReasoningEffort,
} from "@/services/apiChat";
import {
  COMPATIBLE_VENDOR_PRESETS,
  findCompatibleVendorPresetByUrl,
  type OnboardingCloudPreset,
} from "@/services/onboarding";
import {
  checkApiProfile,
  deleteApiSecret,
  hasApiSecret,
  listApiModels,
  probeLocalModelServicesNative,
  saveApiSecret,
} from "@/utils/nativeBridge";
import { probeBotMeta } from "@/services/botClient";
import { createId } from "@/utils/id";

const props = defineProps<{ open: boolean; editingBot?: BotConfig | null }>();
const emit = defineEmits<{
  (e: "close"): void;
  (e: "open-ops", botId: string): void;
}>();

const store = useWorkbenchStore();
const { t } = useI18n();

const name = ref("");
const avatar = ref("🤖");
const color = ref("#4f8cff");
const port = ref(18791);
const token = ref("");
const enabled = ref(true);
const testResult = ref<string | null>(null);
const testing = ref(false);
const fetchingModels = ref(false);
const avatarPickerOpen = ref(false);

type UiProviderChoice =
  | "local"
  | ApiProfile["provider"]
  | "kimi"
  | "google"
  | "qwen"
  | "glm"
  | "minimax"
  | "openai";

const mode = ref<"local" | ApiProfile["provider"]>("local");
const providerChoice = ref<UiProviderChoice>("local");
const joinDefaultGroup = ref(false);
const direct = computed(() => isDirect(mode.value));
const isLocalModel = computed(() => isLocalModelProvider(mode.value));
const authMode = ref<"stored" | "env" | "none">("stored");
const thinkingBudget = ref<number | "">("");
const reasoningEffort = ref<ReasoningEffort | "">("");
const probingLocal = ref(false);
const localProbeServices = ref<LocalModelServiceInfo[]>([]);
const secretId = ref("");
const secretInput = ref("");
const hasSavedSecret = ref(false);
const tempSecretWritten = ref(false);
const baseUrl = ref("");
const initialBaseUrl = ref("");
const urlChangeConfirmed = ref(false);
const keyEnv = ref("");
const model = ref("");
const handle = ref("");
const candidateModels = ref<string[]>([]);
const systemPrompt = ref("");
const directMode = ref<"plan" | "build">("plan");
const initialDirectMode = ref<"plan" | "build">("plan");
const buildModeConfirmed = ref(false);

const baseUrlChangedWithSavedSecret = computed(
  () =>
    !!props.editingBot &&
    (mode.value === "compatible" || mode.value === "anthropic") &&
    authMode.value === "stored" &&
    hasSavedSecret.value &&
    baseUrl.value.trim() !== initialBaseUrl.value,
);

const profile = computed<ApiProfile | undefined>(() => {
  if (mode.value === "local") return undefined;
  if (isDirect(mode.value)) {
    return {
      provider: mode.value,
      keyEnv: "",
      model: isDirectModelDefault(model.value) ? "" : model.value.trim(),
      handle: handle.value.trim().toLowerCase(),
      cachedModels: candidateModels.value.length > 0 ? [...candidateModels.value] : undefined,
      systemPrompt: systemPrompt.value.trim() || undefined,
      directMode: direct.value ? directMode.value : undefined,
      reasoningEffort: isValidReasoningEffort(reasoningEffort.value) ? reasoningEffort.value : undefined,
    };
  }
  const cleanBudget =
    mode.value === "anthropic" && typeof thinkingBudget.value === "number" && thinkingBudget.value >= 1024
      ? Math.round(thinkingBudget.value)
      : undefined;
  const resolvedBaseUrl =
    (mode.value === "compatible" ||
      mode.value === "anthropic" ||
      mode.value === "ollama" ||
      mode.value === "lmstudio") &&
    baseUrl.value.trim()
      ? baseUrl.value.trim()
      : undefined;
  return {
    provider: mode.value,
    authMode: authMode.value,
    secretId: authMode.value === "stored" ? secretId.value : undefined,
    keyEnv: authMode.value === "env" ? keyEnv.value.trim() : "",
    baseUrl: resolvedBaseUrl,
    model: model.value.trim(),
    handle: handle.value.trim().toLowerCase(),
    cachedModels: candidateModels.value.length > 0 ? [...candidateModels.value] : undefined,
    systemPrompt: systemPrompt.value.trim() || undefined,
    thinkingBudget: cleanBudget,
    reasoningEffort: isValidReasoningEffort(reasoningEffort.value) ? reasoningEffort.value : undefined,
  };
});

async function handleProbeLocalServices(): Promise<void> {
  probingLocal.value = true;
  testResult.value = null;
  try {
    localProbeServices.value = await probeLocalModelServicesNative();
    const hit = localProbeServices.value.filter((s) => s.reachable);
    testResult.value =
      hit.length > 0
        ? t("bot.msg.localProbeFound", { count: hit.length })
        : t("bot.msg.localProbeNone");
  } catch (err) {
    testResult.value = err instanceof Error ? err.message : String(err);
  } finally {
    probingLocal.value = false;
  }
}

function applyLocalProbeSelection(svc: LocalModelServiceInfo, selectedModel?: string): void {
  mode.value = svc.provider;
  providerChoice.value = svc.provider;
  authMode.value = "none";
  baseUrl.value = svc.baseUrl;
  name.value = svc.provider === "ollama" ? "Ollama" : "LM Studio";
  avatar.value = svc.provider === "ollama" ? "🦙" : "🧪";
  color.value = svc.provider === "ollama" ? "#0d9488" : "#6366f1";
  handle.value = svc.provider;
  candidateModels.value = [...svc.models];
  model.value = selectedModel || svc.models[0] || "";
}

function applyCompatibleVendorPreset(preset: OnboardingCloudPreset): void {
  mode.value = "compatible";
  providerChoice.value = preset.id as UiProviderChoice;
  name.value = preset.name;
  avatar.value = preset.avatar;
  color.value = preset.color;
  baseUrl.value = preset.baseUrl || "";
  keyEnv.value = preset.keyEnv;
  model.value = preset.defaultModel;
  handle.value = preset.handle;
  authMode.value = "stored";
}

function syncCompatibleProviderChoiceByUrl(url: string): void {
  if (mode.value !== "compatible") return;
  const matched = findCompatibleVendorPresetByUrl(url);
  providerChoice.value = matched ? (matched.id as UiProviderChoice) : "compatible";
}

function handleQuickVendorPillClick(vp: OnboardingCloudPreset): void {
  baseUrl.value = vp.baseUrl || "";
  if (!props.editingBot) {
    applyCompatibleVendorPreset(vp);
  } else {
    providerChoice.value = vp.id as UiProviderChoice;
  }
}

function handleProviderChoiceChange(): void {
  const vendor = COMPATIBLE_VENDOR_PRESETS.find((p) => p.id === providerChoice.value);
  if (vendor) {
    testResult.value = null;
    avatarPickerOpen.value = false;
    candidateModels.value = [];
    secretInput.value = "";
    urlChangeConfirmed.value = false;
    systemPrompt.value = "";
    thinkingBudget.value = "";
    reasoningEffort.value = "";
    applyCompatibleVendorPreset(vendor);
    return;
  }
  mode.value = providerChoice.value as "local" | ApiProfile["provider"];
  applyPreset();
}

function applyPreset(): void {
  testResult.value = null;
  avatarPickerOpen.value = false;
  candidateModels.value = [];
  secretInput.value = "";
  urlChangeConfirmed.value = false;
  systemPrompt.value = "";
  thinkingBudget.value = "";
  reasoningEffort.value = "";
  directMode.value = "plan";
  initialDirectMode.value = "plan";
  buildModeConfirmed.value = false;
  if (isDirect(mode.value)) {
    const directAppearances: Record<string, { avatar: string; color: string }> = {
      codex: { avatar: "⚡", color: "#10a37f" },
      antigravity: { avatar: "🚀", color: "#3b82f6" },
      grok: { avatar: "🌌", color: "#f59e0b" },
      opencode: { avatar: "🧩", color: "#8b5cf6" },
    };
    const appearance = directAppearances[mode.value] ?? { avatar: "🤖", color: "#4f8cff" };
    name.value = directEngines[mode.value];
    avatar.value = appearance.avatar;
    color.value = appearance.color;
    model.value = "";
    keyEnv.value = "";
    baseUrl.value = "";
    handle.value = mode.value + "-cli";
    return;
  }
  if (mode.value === "anthropic") {
    name.value = "Claude";
    avatar.value = "🧠";
    color.value = "#d97706";
    model.value = "claude-sonnet-4-5";
    authMode.value = "stored";
    keyEnv.value = "ANTHROPIC_API_KEY";
    baseUrl.value = "https://api.anthropic.com";
    handle.value = "claude";
    return;
  }
  if (mode.value === "ollama" || mode.value === "lmstudio") {
    const isOllama = mode.value === "ollama";
    name.value = isOllama ? "Ollama" : "LM Studio";
    avatar.value = isOllama ? "🦙" : "🧪";
    color.value = isOllama ? "#0d9488" : "#6366f1";
    model.value = "";
    authMode.value = "none";
    keyEnv.value = "";
    baseUrl.value = isOllama ? "http://127.0.0.1:11434/v1" : "http://127.0.0.1:1234/v1";
    handle.value = mode.value;
    return;
  }
  const deepseek = mode.value === "deepseek";
  name.value = deepseek ? "DeepSeek" : "";
  avatar.value = deepseek ? "🐋" : "🤖";
  color.value = deepseek ? "#0ea5e9" : "#4f8cff";
  model.value = deepseek ? "deepseek-chat" : "";
  authMode.value = "stored";
  keyEnv.value = deepseek ? "DEEPSEEK_API_KEY" : "MY_AI_API_KEY";
  baseUrl.value = "";
  handle.value = deepseek ? "deepseek" : "";
}

function validateApi(api: ApiProfile, allowEmptyModel = false): string {
  const toCheck = allowEmptyModel && !direct.value && !api.model.trim()
    ? { ...api, model: "__fetch_models__" }
    : api;
  const error = apiProfileError(toCheck, {
    hasSavedSecret: hasSavedSecret.value,
    pendingSecret: secretInput.value,
  });
  if (error) return error;
  const duplicate = store.bots.some(
    (b) =>
      b.id !== props.editingBot?.id &&
      (b.api?.handle || store.botRuntime[b.id]?.botHandle || b.name).toLowerCase() === api.handle,
  );
  return duplicate ? t("bot.msg.duplicateHandle") : "";
}

watch(
  () => [props.open, props.editingBot] as const,
  ([isOpen]) => {
    if (!isOpen) {
      if (tempSecretWritten.value && secretId.value) {
        void deleteApiSecret(secretId.value).catch(() => {});
      }
      tempSecretWritten.value = false;
      secretInput.value = "";
      avatarPickerOpen.value = false;
      return;
    }
    avatarPickerOpen.value = false;
    testResult.value = null;
    secretInput.value = "";
    tempSecretWritten.value = false;
    urlChangeConfirmed.value = false;
    hasSavedSecret.value = false;

    const api = props.editingBot?.api;
    mode.value = api?.provider ?? "local";
    if (api?.provider === "compatible") {
      const matchedVendor = findCompatibleVendorPresetByUrl(api.baseUrl);
      providerChoice.value = matchedVendor ? matchedVendor.id : "compatible";
    } else {
      providerChoice.value = api?.provider ?? "local";
    }
    joinDefaultGroup.value = false;
    authMode.value = api ? effectiveAuthMode(api) : "stored";
    secretId.value = api?.secretId || createId("sec");
    baseUrl.value = api?.baseUrl ?? "";
    initialBaseUrl.value = baseUrl.value.trim();
    keyEnv.value =
      api?.keyEnv ??
      (mode.value === "deepseek"
        ? "DEEPSEEK_API_KEY"
        : mode.value === "anthropic"
          ? "ANTHROPIC_API_KEY"
          : "");
    model.value =
      api && isDirect(api.provider) && isDirectModelDefault(api.model) ? "" : (api?.model ?? "");
    handle.value = api?.handle ?? "";
    candidateModels.value = api?.cachedModels ? [...api.cachedModels] : [];
    systemPrompt.value = api?.systemPrompt ?? "";
    thinkingBudget.value = api?.thinkingBudget ?? "";
    reasoningEffort.value = isValidReasoningEffort(api?.reasoningEffort) ? api.reasoningEffort : "";
    localProbeServices.value = [];
    const loadedMode: "plan" | "build" =
      api && isDirect(api.provider) && api.directMode === "build" ? "build" : "plan";
    directMode.value = loadedMode;
    initialDirectMode.value = loadedMode;
    buildModeConfirmed.value = loadedMode === "build";

    if (props.editingBot) {
      name.value = props.editingBot.name;
      avatar.value = props.editingBot.avatar;
      color.value = props.editingBot.color;
      port.value = props.editingBot.port;
      token.value = props.editingBot.token;
      enabled.value = props.editingBot.enabled;
      if (api && !isDirect(api.provider) && effectiveAuthMode(api) === "stored" && api.secretId) {
        void hasApiSecret(api.secretId)
          .then((exists) => {
            hasSavedSecret.value = exists;
          })
          .catch(() => {
            hasSavedSecret.value = false;
          });
      }
    } else {
      name.value = "";
      avatar.value = "🤖";
      color.value = "#4f8cff";
      port.value = 18791 + store.bots.length;
      token.value = "";
      enabled.value = true;
    }
  },
  { immediate: true },
);

async function persistPendingSecretIfAny(): Promise<void> {
  if (direct.value || authMode.value !== "stored") return;
  const raw = secretInput.value.trim();
  if (!raw) return;
  await saveApiSecret(secretId.value, raw);
  hasSavedSecret.value = true;
  if (!props.editingBot) {
    tempSecretWritten.value = true;
  }
  secretInput.value = "";
}

async function handleClearSecret(): Promise<void> {
  if (!secretId.value) return;
  try {
    await deleteApiSecret(secretId.value);
    hasSavedSecret.value = false;
    secretInput.value = "";
    tempSecretWritten.value = false;
    urlChangeConfirmed.value = false;
    testResult.value = t("bot.msg.secretCleared");
  } catch (err) {
    testResult.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleFetchModels(): Promise<void> {
  if (!profile.value) return;
  if (baseUrlChangedWithSavedSecret.value && !urlChangeConfirmed.value) {
    testResult.value = t("bot.msg.baseUrlConfirmFetch");
    return;
  }
  const error = validateApi(profile.value, true);
  if (error) {
    testResult.value = error;
    return;
  }
  fetchingModels.value = true;
  testResult.value = null;
  try {
    await persistPendingSecretIfAny();
    const models = await listApiModels(profile.value);
    candidateModels.value = models;
    if (models.length === 0) {
      if (mode.value === "codex") {
        testResult.value = t("bot.msg.codexCacheMissing");
      } else {
        testResult.value = direct.value
          ? t("bot.msg.cliModelsUnsupported")
          : t("bot.msg.apiModelsEmpty");
      }
    } else {
      if (!direct.value && !model.value.trim()) {
        model.value = models[0];
      }
      testResult.value = t("bot.msg.modelsFetched", { count: models.length });
    }
  } catch (err) {
    testResult.value = err instanceof Error ? err.message : String(err);
  } finally {
    fetchingModels.value = false;
  }
}

async function testConnection(): Promise<void> {
  testing.value = true;
  testResult.value = null;
  try {
    if (profile.value) {
      if (baseUrlChangedWithSavedSecret.value && !urlChangeConfirmed.value) {
        throw new Error(t("bot.msg.baseUrlConfirmTest"));
      }
      const error = validateApi(profile.value);
      if (error) throw new Error(error);
      await persistPendingSecretIfAny();
      await checkApiProfile(profile.value);
      testResult.value = direct.value
        ? t("bot.msg.directCliFound")
        : t("bot.msg.apiConfigValid");
      return;
    }
    const { meta, latencyMs } = await probeBotMeta({
      host: "127.0.0.1",
      port: Number(port.value),
      token: token.value.trim(),
    });
    testResult.value = t("bot.msg.localBotConnected", {
      name: meta.display_name,
      engine: meta.engine,
      version: meta.version,
      latency: latencyMs,
    });
  } catch (err) {
    testResult.value = err instanceof Error ? err.message : String(err);
  } finally {
    testing.value = false;
  }
}

async function handleSubmit(): Promise<void> {
  if (!name.value.trim() || (!profile.value && !token.value.trim())) {
    testResult.value = profile.value ? t("bot.msg.nameRequired") : t("bot.msg.nameTokenRequired");
    return;
  }
  if (profile.value) {
    if (
      isDirect(profile.value.provider) &&
      profile.value.directMode === "build" &&
      initialDirectMode.value !== "build" &&
      !buildModeConfirmed.value
    ) {
      testResult.value = t("bot.msg.buildModeConfirmRequired");
      return;
    }
    if (baseUrlChangedWithSavedSecret.value && !urlChangeConfirmed.value) {
      testResult.value = t("bot.msg.baseUrlConfirmSave");
      return;
    }
    const err = validateApi(profile.value);
    if (err) {
      testResult.value = err;
      return;
    }
    try {
      await persistPendingSecretIfAny();
    } catch (saveErr) {
      testResult.value = saveErr instanceof Error ? saveErr.message : String(saveErr);
      return;
    }
    tempSecretWritten.value = false;
  }
  await store.saveBot(
    {
      id: props.editingBot?.id,
      name: name.value.trim(),
      avatar: avatar.value.trim() || "🤖",
      color: color.value || "#4f8cff",
      host: "127.0.0.1",
      port: profile.value ? 0 : Number(port.value),
      token: profile.value ? "" : token.value.trim(),
      api: profile.value,
      engine: direct.value ? mode.value : props.editingBot?.engine,
      enabled: enabled.value,
    },
    { addToDefaultGroup: joinDefaultGroup.value },
  );
  emit("close");
}

async function handleDelete(): Promise<void> {
  if (!props.editingBot) return;
  await store.deleteBot(props.editingBot.id);
  emit("close");
}
</script>

<template>
  <div v-if="open" class="mf-modal-backdrop" @click.self="emit('close')">
    <div class="mf-modal">
      <div class="mf-modal-header">
        <h3>{{ editingBot ? t("bot.titleEdit") : t("bot.titleAdd") }}</h3>
        <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
      </div>

      <div class="mf-modal-body">
        <div class="mf-field">
          <label for="bot-provider">{{ t("bot.provider") }}</label>
          <select
            id="bot-provider"
            v-model="providerChoice"
            class="mf-input"
            :disabled="!!editingBot"
            @change="handleProviderChoiceChange"
          >
            <option value="local">{{ t("bot.modeLocalAgent") }}</option>
            <option v-for="(label, id) in directEngines" :key="id" :value="id">CLI · {{ label }}</option>
            <option value="anthropic">{{ t("bot.providerAnthropic") }}</option>
            <option value="deepseek">{{ t("bot.providerDeepseek") }}</option>
            <option value="kimi">{{ t("bot.providerKimi") }}</option>
            <option value="google">{{ t("bot.providerGoogle") }}</option>
            <option value="qwen">{{ t("bot.providerQwen") }}</option>
            <option value="glm">{{ t("bot.providerGlm") }}</option>
            <option value="minimax">{{ t("bot.providerMinimax") }}</option>
            <option value="openai">{{ t("bot.providerOpenai") }}</option>
            <option value="compatible">{{ t("bot.providerCompatible") }}</option>
            <option value="ollama">{{ t("bot.providerOllama") }}</option>
            <option value="lmstudio">{{ t("bot.providerLmstudio") }}</option>
          </select>
        </div>

        <div v-if="!editingBot && (isLocalModel || mode === 'local')" class="mf-field">
          <button
            type="button"
            class="mf-mini-btn"
            :disabled="probingLocal"
            @click="handleProbeLocalServices"
          >
            {{ probingLocal ? t("bot.probingLocal") : t("bot.probeLocalBtn") }}
          </button>
          <div v-if="localProbeServices.length > 0" class="mf-local-probe-list">
            <div v-for="svc in localProbeServices" :key="svc.provider" class="mf-local-probe-row">
              <strong>{{ svc.label }}</strong>
              <span v-if="!svc.reachable" class="mf-muted">{{ t("bot.notRunning") }}</span>
              <template v-else-if="svc.models.length > 0">
                <button
                  v-for="m in svc.models.slice(0, 6)"
                  :key="m"
                  type="button"
                  class="mf-mini-btn primary"
                  @click="applyLocalProbeSelection(svc, m)"
                >
                  {{ m }}
                </button>
              </template>
              <button
                v-else
                type="button"
                class="mf-mini-btn"
                @click="applyLocalProbeSelection(svc)"
              >
                {{ t("bot.useService") }}
              </button>
            </div>
          </div>
        </div>

        <div class="mf-field">
          <label>{{ t("bot.nameLabel") }}</label>
          <input v-model="name" type="text" class="mf-input" :placeholder="t('bot.namePlaceholder')" />
        </div>

        <div class="mf-field-grid">
          <div class="mf-field">
            <label>{{ t("bot.avatarLabel") }}</label>
            <div class="mf-avatar-field-row">
              <button
                type="button"
                class="mf-avatar-pick-btn"
                :title="t('bot.avatarPickTitle')"
                :aria-expanded="avatarPickerOpen"
                @click="avatarPickerOpen = !avatarPickerOpen"
              >
                <span>{{ avatar.trim() || "🤖" }}</span>
                <span class="mf-avatar-pick-caret">▾</span>
              </button>
              <input
                v-model="avatar"
                type="text"
                class="mf-input mf-avatar-input"
                maxlength="4"
                placeholder="🤖"
              />
            </div>
          </div>
          <div class="mf-field">
            <label>{{ t("bot.colorLabel") }}</label>
            <input v-model="color" type="color" class="mf-input-color" />
          </div>
          <div v-if="profile" class="mf-field">
            <label>{{ t("bot.handleLabel") }}</label>
            <input v-model="handle" class="mf-input" :placeholder="t('bot.handlePlaceholder')" />
          </div>
          <div v-else class="mf-field">
            <label>{{ t("bot.portLabel") }}</label>
            <input v-model.number="port" type="number" min="1024" max="65535" class="mf-input" />
          </div>
        </div>

        <IconPickerPopover
          v-if="avatarPickerOpen"
          :title="t('bot.avatarPickerTitle')"
          :selected="avatar"
          default-category="dev"
          @select="
            (ic) => {
              avatar = ic;
              avatarPickerOpen = false;
            }
          "
          @close="avatarPickerOpen = false"
        />

        <!-- Direct CLI Mode -->
        <template v-if="direct">
          <div class="mf-field">
            <label>{{ t("bot.directModelLabel") }}</label>
            <div class="mf-inline-row">
              <input
                v-model="model"
                class="mf-input"
                autocomplete="off"
                :placeholder="t('bot.directModelPlaceholder')"
              />
              <button
                type="button"
                class="mf-mini-btn"
                :disabled="fetchingModels"
                @click="handleFetchModels"
              >
                {{ fetchingModels ? t("bot.directFetching") : t("bot.directFetchBtn") }}
              </button>
            </div>
            <select
              v-if="candidateModels.length > 0"
              :value="model"
              class="mf-input mf-model-select"
              @change="model = ($event.target as HTMLSelectElement).value"
            >
              <option value="">{{ t("bot.directDefaultOpt") }}</option>
              <option v-for="m in candidateModels" :key="m" :value="m">{{ m }}</option>
            </select>
          </div>

          <div class="mf-field">
            <label>{{ t("bot.reasoningEffortLabel") }}</label>
            <select v-model="reasoningEffort" class="mf-input">
              <option value="">{{ t("effort.default") }}</option>
              <option value="none">{{ t("effort.none") }}</option>
              <option value="low">{{ t("effort.low") }}</option>
              <option value="medium">{{ t("effort.medium") }}</option>
              <option value="high">{{ t("effort.high") }}</option>
              <option value="xhigh">{{ t("effort.xhigh") }}</option>
            </select>
          </div>

          <div class="mf-field">
            <label>{{ t("bot.opencodeModeLabel") }}</label>
            <div class="mf-segmented-row">
              <button
                type="button"
                class="mf-seg-btn"
                :class="{ active: directMode === 'plan' }"
                @click="directMode = 'plan'"
              >
                {{ t("bot.opencodePlan") }}
              </button>
              <button
                type="button"
                class="mf-seg-btn"
                :class="{ active: directMode === 'build' }"
                @click="directMode = 'build'"
              >
                {{ t("bot.opencodeBuild") }}
              </button>
            </div>
            <div
              v-if="directMode === 'build' && initialDirectMode !== 'build'"
              class="mf-danger-confirm-box"
              style="margin-top: 6px"
            >
              <label class="mf-checkbox-line">
                <input v-model="buildModeConfirmed" type="checkbox" />
                <span>{{ t("bot.opencodeBuildConfirm") }}</span>
              </label>
            </div>
          </div>

          <div class="mf-ops-hint-box">
            {{ t("bot.directHintPrefix") }}
            <template v-if="directMode === 'build'">
              {{ t("bot.directHintBuild") }}
            </template>
            <template v-else>
              {{ t("bot.directHintPlan") }}
            </template>
            {{ t("bot.directHintRisk") }}
          </div>
        </template>

        <!-- HTTP API / Local Model Mode -->
        <template v-else-if="profile">
          <div
            v-if="mode === 'compatible' || mode === 'anthropic' || isLocalModel"
            class="mf-field"
          >
            <label>{{ t("bot.baseUrlLabel") }}</label>
            <input
              v-model="baseUrl"
              type="url"
              class="mf-input"
              autocomplete="off"
              :placeholder="
                mode === 'anthropic'
                  ? 'https://api.anthropic.com'
                  : mode === 'ollama'
                    ? 'http://127.0.0.1:11434/v1'
                    : mode === 'lmstudio'
                      ? 'http://127.0.0.1:1234/v1'
                      : 'https://api.example.com/v1'
              "
              @input="syncCompatibleProviderChoiceByUrl(baseUrl)"
            />
            <div v-if="mode === 'compatible'" class="mf-quick-url-pills">
              <span class="mf-muted">{{ t("bot.quickEndpointLabel") }}</span>
              <button
                v-for="vp in COMPATIBLE_VENDOR_PRESETS"
                :key="vp.id"
                type="button"
                class="mf-mini-btn"
                :class="{ primary: findCompatibleVendorPresetByUrl(baseUrl)?.id === vp.id }"
                @click="handleQuickVendorPillClick(vp)"
              >
                {{ vp.avatar }} {{ vp.name }}
              </button>
              <template
                v-for="vp in COMPATIBLE_VENDOR_PRESETS.filter(
                  (p) => p.altBaseUrls && findCompatibleVendorPresetByUrl(baseUrl)?.id === p.id,
                )"
                :key="`${vp.id}-alts`"
              >
                <button
                  v-for="alt in vp.altBaseUrls"
                  :key="alt.url"
                  type="button"
                  class="mf-mini-btn"
                  :class="{ primary: baseUrl.trim() === alt.url }"
                  @click="
                    baseUrl = alt.url;
                    syncCompatibleProviderChoiceByUrl(alt.url);
                  "
                >
                  {{ alt.label }}
                </button>
              </template>
            </div>
          </div>

          <div v-if="baseUrlChangedWithSavedSecret" class="mf-danger-confirm-box">
            <label class="mf-checkbox-line">
              <input v-model="urlChangeConfirmed" type="checkbox" />
              <span>{{ t("bot.baseUrlChanged") }}</span>
            </label>
          </div>

          <div class="mf-field">
            <label>{{ t("bot.authMode") }}</label>
            <div class="mf-segmented-row">
              <button
                v-if="isLocalModel"
                type="button"
                class="mf-seg-btn"
                :class="{ active: authMode === 'none' }"
                @click="authMode = 'none'"
              >
                {{ t("bot.authNone") }}
              </button>
              <button
                type="button"
                class="mf-seg-btn"
                :class="{ active: authMode === 'stored' }"
                @click="authMode = 'stored'"
              >
                {{ t("bot.authStored") }}
              </button>
              <button
                type="button"
                class="mf-seg-btn"
                :class="{ active: authMode === 'env' }"
                @click="authMode = 'env'"
              >
                {{ t("bot.authEnv") }}
              </button>
            </div>
          </div>

          <div v-if="authMode === 'none'" class="mf-ops-hint-box">
            {{ t("bot.localKeylessHint") }}
          </div>

          <div v-else-if="authMode === 'stored'" class="mf-field">
            <div class="mf-label-row">
              <label>{{ t("bot.apiKeyLabel") }}</label>
              <span v-if="hasSavedSecret" class="mf-secret-badge">{{ t("bot.secretSaved") }}</span>
            </div>
            <div class="mf-inline-row">
              <input
                v-model="secretInput"
                type="password"
                class="mf-input"
                autocomplete="new-password"
                :placeholder="hasSavedSecret ? t('bot.secretPlaceholderEdit') : t('bot.secretPlaceholderNew')"
              />
              <button
                v-if="hasSavedSecret"
                type="button"
                class="mf-mini-btn danger"
                @click="handleClearSecret"
              >
                {{ t("bot.clearSecret") }}
              </button>
            </div>
          </div>

          <div v-else class="mf-field">
            <label>{{ t("bot.keyEnvLabel") }}</label>
            <input
              v-model="keyEnv"
              class="mf-input"
              :disabled="mode === 'deepseek'"
              autocomplete="off"
              placeholder="MY_AI_API_KEY"
            />
          </div>

          <div class="mf-field">
            <label>{{ t("bot.modelIdLabel") }}</label>
            <div class="mf-inline-row">
              <input
                v-model="model"
                class="mf-input"
                autocomplete="off"
                :placeholder="t('bot.modelIdInputPlaceholder')"
              />
              <button
                type="button"
                class="mf-mini-btn"
                :disabled="fetchingModels"
                @click="handleFetchModels"
              >
                {{ fetchingModels ? t("common.loading") : t("bot.fetchModels") }}
              </button>
            </div>
            <select
              v-if="candidateModels.length > 0"
              :value="model"
              class="mf-input mf-model-select"
              @change="model = ($event.target as HTMLSelectElement).value"
            >
              <option value="" disabled>{{ t("bot.selectCandidateModel") }}</option>
              <option v-for="m in candidateModels" :key="m" :value="m">{{ m }}</option>
            </select>
          </div>

          <div class="mf-field">
            <label>{{ t("bot.reasoningEffortLabel") }}</label>
            <select v-model="reasoningEffort" class="mf-input">
              <option value="">{{ t("effort.default") }}</option>
              <option value="none">{{ t("effort.none") }}</option>
              <option value="low">{{ t("effort.low") }}</option>
              <option value="medium">{{ t("effort.medium") }}</option>
              <option value="high">{{ t("effort.high") }}</option>
              <option value="xhigh">{{ t("effort.xhigh") }}</option>
            </select>
          </div>

          <div v-if="mode === 'anthropic'" class="mf-field">
            <label>{{ t("bot.thinkingBudget") }}</label>
            <input
              v-model.number="thinkingBudget"
              type="number"
              min="0"
              max="32768"
              step="512"
              class="mf-input"
              :placeholder="t('bot.thinkingBudgetPlaceholder')"
            />
          </div>

          <div class="mf-ops-hint-box">
            <template v-if="mode === 'anthropic'">
              {{ t("bot.anthropicComplianceNote") }}
            </template>
            <template v-else-if="isLocalModel">
              {{ t("bot.localKeylessHint") }}
            </template>
            <template v-else-if="mode === 'compatible'">
              {{ t("bot.compatibleUrlHint") }}
            </template>
            <template v-else>{{ t("bot.deepseekUrlHint") }}</template>
            {{ t("bot.apiStorageHint") }}
          </div>
        </template>

        <div v-else class="mf-field">
          <label>{{ t("bot.desktopTokenLabel") }}</label>
          <input
            v-model="token"
            type="password"
            class="mf-input"
            :placeholder="t('bot.desktopTokenPlaceholder')"
          />
        </div>

        <label class="mf-checkbox-line">
          <input v-model="enabled" type="checkbox" />
          <span>{{ profile ? t("bot.enableBot") : t("bot.enableAutoConnect") }}</span>
        </label>

        <label v-if="!editingBot" class="mf-checkbox-line">
          <input v-model="joinDefaultGroup" type="checkbox" />
          <span>{{ t("bot.joinDefaultGroup") }}</span>
        </label>

        <div v-if="editingBot?.exePath" class="mf-ops-hint-box">
          {{ t("bot.boundManaged") }} <code>{{ editingBot.exePath }}</code>
        </div>

        <div v-if="profile" class="mf-field">
          <label>{{ t("bot.defaultSysPrompt") }}</label>
          <textarea
            v-model="systemPrompt"
            rows="2"
            class="mf-input"
            :placeholder="t('bot.defaultSysPromptPlaceholder')"
          />
        </div>

        <div v-if="testResult" class="mf-test-result">{{ testResult }}</div>
      </div>

      <div class="mf-modal-footer">
        <button v-if="editingBot" type="button" class="mf-btn danger" @click="handleDelete">
          {{ t("common.delete") }}
        </button>
        <button
          v-if="editingBot && !profile"
          type="button"
          class="mf-btn"
          @click="emit('open-ops', editingBot.id)"
        >
          {{ t("bot.opsBtn") }}
        </button>
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" :disabled="testing" @click="testConnection">
          {{ testing ? t("common.loading") : profile ? t("bot.checkEnvBtn") : t("bot.testConnBtn") }}
        </button>
        <button type="button" class="mf-btn primary" @click="handleSubmit">{{ t("common.save") }}</button>
      </div>
    </div>
  </div>
</template>
