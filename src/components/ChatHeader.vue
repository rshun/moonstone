<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import TopicOutlinePopover from "@/components/TopicOutlinePopover.vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig, ProjectItem, ReasoningEffort } from "@/types/workbench";
import {
  displayBotModeLabel,
  displayBotModelLabel,
  isDirect,
  isDirectModelDefault,
  isMeetingReportMessage,
  isValidReasoningEffort,
  validateDirectModel,
  type ModelOverrideSource,
} from "@/services/apiChat";
import { listApiModels } from "@/utils/nativeBridge";

const props = defineProps<{ sidebarCollapsed?: boolean }>();

const emit = defineEmits<{
  (e: "toggle-search"): void;
  (e: "open-project-modal", project: ProjectItem): void;
  (e: "open-quick-switch"): void;
  (e: "toggle-sidebar"): void;
}>();

const store = useWorkbenchStore();
const { t, locale, displayGroupName } = useI18n();
const modelPickerOpen = ref(false);
const modelPickerWrapRef = ref<HTMLElement | null>(null);
const groupModelPickerOpen = ref(false);
const groupModelPickerWrapRef = ref<HTMLElement | null>(null);
const aiFilterOpen = ref(false);
const aiFilterWrapRef = ref<HTMLElement | null>(null);
const outlineOpen = ref(false);
const outlineWrapRef = ref<HTMLElement | null>(null);
const customModelInput = ref("");
const refreshingModels = ref(false);
const modelPickerError = ref<string | null>(null);
const groupCustomInputs = reactive<Record<string, string>>({});
const groupRefreshing = reactive<Record<string, boolean>>({});
const groupPickerErrors = reactive<Record<string, string>>({});

const activeApiBot = computed(() => (store.activeBot?.api ? store.activeBot : null));
const activeBotIsOpenCodeBuild = computed(
  () =>
    Boolean(
      activeApiBot.value?.api &&
        isDirect(activeApiBot.value.api.provider) &&
        activeApiBot.value.api.directMode === "build",
    ),
);
const groupOpenCodeBuildBots = computed(() =>
  groupApiBots.value.filter(
    (b) => isDirect(b.api.provider) && b.api.directMode === "build",
  ),
);
const hasLocalWritableProject = computed(
  () =>
    store.activeTarget?.kind === "requirement" &&
    store.chatBots.some((b) => !b.api) &&
    (store.activeProject?.writeDirs?.length ?? 0) > 0,
);
const activeBotModels = computed(() => activeApiBot.value?.api?.cachedModels ?? []);
const isTopicView = computed(() => store.activeTarget?.kind === "requirement");
const activeResolvedModel = computed(() => {
  const bot = activeApiBot.value;
  if (!bot?.api) return null;
  if (store.activeTarget?.kind === "requirement") {
    return store.resolveBotModelForChat(bot, store.activeChatId, store.activeProject?.id);
  }
  return {
    model: isDirect(bot.api.provider) && isDirectModelDefault(bot.api.model) ? "" : bot.api.model.trim(),
    displayLabel: displayBotModelLabel(bot.api, locale.value),
    source: "bot" as ModelOverrideSource,
  };
});
const groupApiBots = computed(() =>
  !store.isPrivate && store.activeTarget?.kind === "requirement"
    ? store.groupBots.filter((b): b is BotConfig & { api: NonNullable<BotConfig["api"]> } => Boolean(b.api))
    : [],
);
const hasApiOrDirectBot = computed(
  () => Boolean(store.activeBot?.api) || groupApiBots.value.length > 0,
);
const groupTopicOverrideCount = computed(() => {
  const cid = store.activeChatId;
  const map = cid ? store.topicModelOverrides[cid] : undefined;
  if (!map) return 0;
  return groupApiBots.value.filter((b) => Object.prototype.hasOwnProperty.call(map, b.id)).length;
});

function sourceLabel(src: ModelOverrideSource): string {
  if (src === "topic") return t("header.sourceTopic");
  if (src === "project") return t("header.sourceProject");
  return t("header.sourceBot");
}

function effortLabel(effort: ReasoningEffort | undefined): string {
  if (effort === "none") return t("effort.none");
  if (effort === "low") return t("effort.low");
  if (effort === "medium") return t("effort.medium");
  if (effort === "high") return t("effort.high");
  if (effort === "xhigh") return t("effort.xhigh");
  return t("effort.default");
}

function activeEffortFor(bot: BotConfig): { effort: ReasoningEffort | undefined; source: "topic" | "bot" } {
  return store.resolveBotReasoningForChat(bot, isTopicView.value ? store.activeChatId : undefined);
}

async function applyEffortChoice(bot: BotConfig, rawVal: string): Promise<void> {
  if (!bot.api) return;
  const nextEffort: ReasoningEffort | undefined = isValidReasoningEffort(rawVal) ? rawVal : undefined;
  if (isTopicView.value && store.activeChatId) {
    if (nextEffort) {
      await store.setTopicBotReasoning(store.activeChatId, bot.id, nextEffort);
      store.showToast(
        t("header.effortToastTopic", { name: bot.name, label: effortLabel(nextEffort) }),
      );
    } else {
      await store.setTopicBotReasoning(store.activeChatId, bot.id, null);
      store.showToast(t("header.effortToastTopicReset", { name: bot.name }));
    }
    return;
  }
  await store.updateBotReasoningEffort(bot.id, nextEffort);
  store.showToast(
    t("header.effortToastGlobal", { name: bot.name, label: effortLabel(nextEffort) }),
  );
}

const filterableBots = computed(() => {
  const counts = new Map<string, number>();
  const metaMap = new Map<string, { id: string; name: string; avatar?: string; color?: string }>();
  for (const m of store.activeMessages) {
    if (m.senderType === "bot" && m.botId) {
      counts.set(m.botId, (counts.get(m.botId) || 0) + 1);
      if (!metaMap.has(m.botId)) {
        metaMap.set(m.botId, {
          id: m.botId,
          name: m.senderName || "Bot",
          avatar: m.senderAvatar,
          color: m.senderColor,
        });
      }
    }
  }
  const ordered: Array<{ id: string; name: string; avatar?: string; color?: string; count: number }> = [];
  const seen = new Set<string>();
  for (const b of store.chatBots) {
    if (!store.isPrivate || (counts.get(b.id) || 0) > 0) {
      seen.add(b.id);
      ordered.push({
        id: b.id,
        name: b.name,
        avatar: b.avatar,
        color: b.color,
        count: counts.get(b.id) || 0,
      });
    }
  }
  for (const [id, meta] of metaMap.entries()) {
    if (!seen.has(id)) {
      ordered.push({ ...meta, count: counts.get(id) || 0 });
    }
  }
  return ordered;
});

const meetingReportCount = computed(
  () => store.activeMessages.filter((m) => isMeetingReportMessage(m)).length,
);

const showAiFilter = computed(
  () =>
    Boolean(store.activeTarget) &&
    (meetingReportCount.value > 0 ||
      store.aiFilterOnlyReports ||
      (filterableBots.value.length > 0 &&
        (!store.isPrivate || filterableBots.value.some((b) => b.count > 0)))),
);

const isAiFilterActive = computed(
  () => store.aiFilterOnlyReports || store.aiFilterBotIds.length > 0,
);

const aiFilterButtonLabel = computed(() => {
  if (store.aiFilterOnlyReports) return t("header.aiFilterReportsOnly");
  if (!isAiFilterActive.value) return t("header.aiFilterAll");
  const firstId = store.aiFilterBotIds[0];
  const firstName = filterableBots.value.find((b) => b.id === firstId)?.name || "AI";
  return store.aiFilterBotIds.length === 1
    ? t("header.aiFilterOne", { name: firstName })
    : t("header.aiFilterMulti", { name: firstName, more: store.aiFilterBotIds.length - 1 });
});

watch(
  () => store.activeChatId,
  () => {
    modelPickerOpen.value = false;
    groupModelPickerOpen.value = false;
    aiFilterOpen.value = false;
    outlineOpen.value = false;
  },
);

watch(
  () => store.modelPickerTriggerSeq,
  () => {
    if (!store.activeTarget || store.activeTarget.kind !== "requirement") return;
    if (store.isPrivate && activeApiBot.value?.api) {
      modelPickerOpen.value = true;
      groupModelPickerOpen.value = false;
      aiFilterOpen.value = false;
      modelPickerError.value = null;
      const resolved = activeResolvedModel.value;
      customModelInput.value = resolved?.model ?? "";
    } else if (!store.isPrivate && groupApiBots.value.length > 0) {
      openGroupModelPicker(true);
    }
  },
);

function syncGroupCustomInputs(): void {
  for (const bot of groupApiBots.value) {
    const resolved = store.resolveBotModelForChat(bot, store.activeChatId, store.activeProject?.id);
    groupCustomInputs[bot.id] = resolved?.model ?? "";
    delete groupPickerErrors[bot.id];
  }
}

function openGroupModelPicker(forceOpen = false): void {
  const next = forceOpen ? true : !groupModelPickerOpen.value;
  groupModelPickerOpen.value = next;
  modelPickerOpen.value = false;
  aiFilterOpen.value = false;
  if (next) {
    syncGroupCustomInputs();
  }
}

function toggleModelPicker(): void {
  modelPickerOpen.value = !modelPickerOpen.value;
  groupModelPickerOpen.value = false;
  aiFilterOpen.value = false;
  modelPickerError.value = null;
  if (modelPickerOpen.value && activeApiBot.value?.api) {
    const api = activeApiBot.value.api;
    if (isTopicView.value && activeResolvedModel.value) {
      customModelInput.value = activeResolvedModel.value.model;
    } else {
      customModelInput.value = isDirect(api.provider) && isDirectModelDefault(api.model) ? "" : api.model;
    }
  }
}

function toggleAiFilterMenu(): void {
  aiFilterOpen.value = !aiFilterOpen.value;
  modelPickerOpen.value = false;
  groupModelPickerOpen.value = false;
  outlineOpen.value = false;
}

function toggleOutlineMenu(): void {
  outlineOpen.value = !outlineOpen.value;
  modelPickerOpen.value = false;
  groupModelPickerOpen.value = false;
  aiFilterOpen.value = false;
}

async function applyModelChoice(nextModel: string, asBotGlobal = false): Promise<void> {
  const bot = activeApiBot.value;
  if (!bot?.api) return;
  if (isDirect(bot.api.provider)) {
    const err = validateDirectModel(nextModel);
    if (err) {
      modelPickerError.value = err;
      return;
    }
  } else if (!nextModel.trim()) {
    modelPickerError.value = t("header.msg.modelIdRequired");
    return;
  }
  if (isTopicView.value && store.activeChatId && !asBotGlobal) {
    await store.setTopicBotModel(store.activeChatId, bot.id, nextModel);
    store.showToast(
      t("header.msg.topicModelSet", {
        name: bot.name,
        model: isDirect(bot.api.provider) && isDirectModelDefault(nextModel) ? t("header.cliDefaultModel") : nextModel.trim(),
      }),
    );
  } else {
    await store.updateBotModel(bot.id, nextModel);
    store.showToast(
      t("header.msg.globalModelSet", {
        name: bot.name,
        model: isDirect(bot.api.provider) && isDirectModelDefault(nextModel) ? t("header.cliDefaultModel") : nextModel.trim(),
      }),
    );
  }
  modelPickerOpen.value = false;
  modelPickerError.value = null;
}

async function clearActiveTopicModelOverride(): Promise<void> {
  const bot = activeApiBot.value;
  if (!bot || !store.activeChatId) return;
  await store.setTopicBotModel(store.activeChatId, bot.id, null);
  modelPickerOpen.value = false;
  modelPickerError.value = null;
  store.showToast(t("header.msg.followDefault", { name: bot.name }));
}

async function refreshActiveBotModels(): Promise<void> {
  const bot = activeApiBot.value;
  if (!bot?.api || refreshingModels.value) return;
  refreshingModels.value = true;
  modelPickerError.value = null;
  try {
    const models = await listApiModels(bot.api);
    await store.updateBotCachedModels(bot.id, models);
    if (models.length === 0) {
      modelPickerError.value =
        bot.api.provider === "codex"
          ? t("header.modelFetchEmptyCodex")
          : isDirect(bot.api.provider)
            ? t("header.modelFetchEmptyDirect")
            : t("header.modelFetchEmptyApi");
    }
  } catch (err) {
    modelPickerError.value = err instanceof Error ? err.message : String(err);
  } finally {
    refreshingModels.value = false;
  }
}

async function applyGroupTopicBotModel(bot: BotConfig, nextModel: string | null): Promise<void> {
  if (!bot.api || !store.activeChatId) return;
  if (nextModel === null) {
    await store.setTopicBotModel(store.activeChatId, bot.id, null);
    const resolved = store.resolveBotModelForChat(bot, store.activeChatId, store.activeProject?.id);
    groupCustomInputs[bot.id] = resolved?.model ?? "";
    delete groupPickerErrors[bot.id];
    store.showToast(t("header.msg.followDefault", { name: bot.name }));
    return;
  }
  if (isDirect(bot.api.provider)) {
    const err = validateDirectModel(nextModel);
    if (err) {
      groupPickerErrors[bot.id] = err;
      return;
    }
  } else if (!nextModel.trim()) {
    groupPickerErrors[bot.id] = t("header.msg.modelIdRequired");
    return;
  }
  await store.setTopicBotModel(store.activeChatId, bot.id, nextModel);
  groupCustomInputs[bot.id] =
    isDirect(bot.api.provider) && isDirectModelDefault(nextModel) ? "" : nextModel.trim();
  delete groupPickerErrors[bot.id];
  store.showToast(
    t("header.msg.topicModelSet", {
      name: bot.name,
      model: isDirect(bot.api.provider) && isDirectModelDefault(nextModel) ? t("header.cliDefaultModel") : nextModel.trim(),
    }),
  );
}

async function refreshGroupBotModels(bot: BotConfig): Promise<void> {
  if (!bot.api || groupRefreshing[bot.id]) return;
  groupRefreshing[bot.id] = true;
  delete groupPickerErrors[bot.id];
  try {
    const models = await listApiModels(bot.api);
    await store.updateBotCachedModels(bot.id, models);
    if (models.length === 0) {
      groupPickerErrors[bot.id] =
        bot.api.provider === "codex"
          ? t("header.modelFetchEmptyCodex")
          : isDirect(bot.api.provider)
            ? t("header.modelFetchEmptyDirect")
            : t("header.modelFetchEmptyApi");
    }
  } catch (err) {
    groupPickerErrors[bot.id] = err instanceof Error ? err.message : String(err);
  } finally {
    groupRefreshing[bot.id] = false;
  }
}

function handleOutsideClick(ev: MouseEvent): void {
  if (modelPickerOpen.value) {
    const el = modelPickerWrapRef.value;
    if (el && ev.target instanceof Node && !el.contains(ev.target)) {
      modelPickerOpen.value = false;
    }
  }
  if (groupModelPickerOpen.value) {
    const el = groupModelPickerWrapRef.value;
    if (el && ev.target instanceof Node && !el.contains(ev.target)) {
      groupModelPickerOpen.value = false;
    }
  }
  if (aiFilterOpen.value) {
    const el = aiFilterWrapRef.value;
    if (el && ev.target instanceof Node && !el.contains(ev.target)) {
      aiFilterOpen.value = false;
    }
  }
  if (outlineOpen.value) {
    const el = outlineWrapRef.value;
    if (el && ev.target instanceof Node && !el.contains(ev.target)) {
      outlineOpen.value = false;
    }
  }
}

onMounted(() => {
  document.addEventListener("mousedown", handleOutsideClick);
});

onBeforeUnmount(() => {
  document.removeEventListener("mousedown", handleOutsideClick);
});
</script>

<template>
  <header class="mf-chat-header">
    <button
      type="button"
      class="mf-header-btn mf-sidebar-toggle-btn"
      :class="{ active: props.sidebarCollapsed }"
      :title="props.sidebarCollapsed ? t('header.showSidebar') : t('header.hideSidebar')"
      @click="emit('toggle-sidebar')"
    >
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="1.5" y="2.2" width="13" height="11.6" rx="2.2" stroke="currentColor" stroke-width="1.4" />
        <line x1="5.8" y1="2.4" x2="5.8" y2="13.6" stroke="currentColor" stroke-width="1.4" />
      </svg>
    </button>
    <div class="mf-header-left">
      <template v-if="store.activeTarget?.kind === 'dm' && store.activeBot">
        <div class="mf-breadcrumb">
          <span class="mf-crumb-muted">{{ t("header.privateBadge") }}</span>
          <span class="mf-crumb-sep">/</span>
          <span class="mf-crumb-main"><BotAvatar :bot-id="store.activeBot.id" /> {{ store.activeBot.name }}</span>
          <div v-if="store.activeBot.api" ref="modelPickerWrapRef" class="mf-model-picker-wrap">
            <button
              type="button"
              class="mf-pill-subtle clickable"
              :title="t('header.dmModelTitle')"
              @click="toggleModelPicker"
            >
              {{ displayBotModeLabel(store.activeBot.api, locale) }} · {{ displayBotModelLabel(store.activeBot.api, locale) }}<template v-if="activeEffortFor(store.activeBot).effort"> · 🧠 {{ activeEffortFor(store.activeBot).effort }}</template> ▾
            </button>
            <div v-if="modelPickerOpen" class="mf-model-popover">
              <div class="mf-model-popover-head">
                <span>{{ t("header.switchModel") }}</span>
                <button
                  type="button"
                  class="mf-mini-btn"
                  :disabled="refreshingModels"
                  @click="refreshActiveBotModels"
                >
                  {{ refreshingModels ? t("header.refreshing") : t("header.refreshList") }}
                </button>
              </div>
              <div class="mf-model-effort-row">
                <label>{{ t("header.reasoningEffortLabel") }}</label>
                <select
                  class="mf-input"
                  :value="activeEffortFor(store.activeBot).effort ?? ''"
                  @change="applyEffortChoice(store.activeBot, ($event.target as HTMLSelectElement).value)"
                >
                  <option value="">{{ t("effort.default") }}</option>
                  <option value="none">{{ t("effort.none") }}</option>
                  <option value="low">{{ t("effort.low") }}</option>
                  <option value="medium">{{ t("effort.medium") }}</option>
                  <option value="high">{{ t("effort.high") }}</option>
                  <option value="xhigh">{{ t("effort.xhigh") }}</option>
                </select>
              </div>
              <div class="mf-model-popover-custom">
                <input
                  v-model="customModelInput"
                  class="mf-input"
                  :placeholder="isDirect(store.activeBot.api.provider) ? t('header.cliDefaultPlaceholder') : t('header.modelIdPlaceholder')"
                  @keydown.enter.prevent="applyModelChoice(customModelInput)"
                />
                <button type="button" class="mf-mini-btn" @click="applyModelChoice(customModelInput)">
                  {{ t("common.apply") }}
                </button>
              </div>
              <div v-if="modelPickerError" class="mf-model-popover-err">{{ modelPickerError }}</div>
              <div class="mf-model-popover-list">
                <button
                  v-if="isDirect(store.activeBot.api.provider)"
                  type="button"
                  class="mf-model-option"
                  :class="{ active: isDirectModelDefault(store.activeBot.api.model) }"
                  @click="applyModelChoice('')"
                >
                  {{ t("header.cliDefaultModel") }}
                </button>
                <button
                  v-for="m in activeBotModels"
                  :key="m"
                  type="button"
                  class="mf-model-option"
                  :class="{ active: store.activeBot.api.model === m }"
                  @click="applyModelChoice(m)"
                >
                  {{ m }}
                </button>
              </div>
            </div>
          </div>
          <span v-else class="mf-pill-subtle">127.0.0.1:{{ store.activeBot.port }}</span>
        </div>
        <div v-if="store.activeBot.api" class="mf-header-sub">
          <span v-if="activeBotIsOpenCodeBuild" class="mf-writable-badge">{{ t("header.writableBuildBadge") }}</span>
          {{
            activeBotIsOpenCodeBuild
              ? t("header.dmSubBuild")
              : isDirect(store.activeBot.api.provider)
                ? t("header.dmSubDirect")
                : t("header.dmSubApi")
          }}
        </div>
        <div v-else class="mf-header-sub">{{ t("header.dmSubLocal") }}</div>
      </template>

      <template
        v-else-if="
          store.activeTarget?.kind === 'requirement' && store.activeProject && store.activeRequirement
        "
      >
        <div class="mf-breadcrumb">
          <span class="mf-crumb-muted">
            {{ store.isPrivate ? `${store.activeBot?.name || "Bot"} · ${t("header.privateBadge")}` : displayGroupName(store.group) }}
          </span>
          <span class="mf-crumb-sep">/</span>
          <button
            type="button"
            class="mf-crumb-link"
            :title="t('header.projectBtnTitle')"
            @click="emit('open-project-modal', store.activeProject)"
          >
            {{ store.activeProject.icon || "📁" }} {{ store.activeProject.name }}
          </button>
          <span class="mf-crumb-sep">/</span>
          <span class="mf-crumb-main">
            {{ store.activeRequirement.icon || "💬" }} {{ store.activeRequirement.title }}
          </span>
          <div v-if="store.activeBot?.api" ref="modelPickerWrapRef" class="mf-model-picker-wrap">
            <button
              type="button"
              class="mf-pill-subtle clickable"
              :title="t('header.dmTopicModelTitle')"
              @click="toggleModelPicker"
            >
              {{ displayBotModeLabel(store.activeBot.api, locale) }} ·
              {{ activeResolvedModel?.displayLabel ?? displayBotModelLabel(store.activeBot.api, locale) }}
              <template v-if="activeEffortFor(store.activeBot).effort"> · 🧠 {{ activeEffortFor(store.activeBot).effort }}</template>
              <span
                v-if="activeResolvedModel && activeResolvedModel.source !== 'bot'"
                class="mf-model-source-badge"
              >
                {{ sourceLabel(activeResolvedModel.source) }}
              </span>
              ▾
            </button>
            <div v-if="modelPickerOpen" class="mf-model-popover">
              <div class="mf-model-popover-head">
                <span>{{ t("header.topicModel") }} ({{ sourceLabel(activeResolvedModel?.source ?? "bot") }})</span>
                <div style="display: flex; gap: 4px">
                  <button
                    v-if="activeResolvedModel?.source === 'topic'"
                    type="button"
                    class="mf-mini-btn"
                    @click="clearActiveTopicModelOverride"
                  >
                    {{ t("header.restoreInherit") }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :disabled="refreshingModels"
                    @click="refreshActiveBotModels"
                  >
                    {{ refreshingModels ? t("header.refreshing") : `↻ ${t("common.refresh")}` }}
                  </button>
                </div>
              </div>
              <div class="mf-model-effort-row">
                <label>{{ t("header.reasoningEffortLabel") }}</label>
                <select
                  class="mf-input"
                  :value="activeEffortFor(store.activeBot).source === 'topic' ? (activeEffortFor(store.activeBot).effort ?? '') : ''"
                  @change="applyEffortChoice(store.activeBot, ($event.target as HTMLSelectElement).value)"
                >
                  <option value="">
                    {{
                      store.activeBot.api.reasoningEffort
                        ? `${t("header.inheritShort")} (${effortLabel(store.activeBot.api.reasoningEffort)})`
                        : t("effort.default")
                    }}
                  </option>
                  <option value="none">{{ t("effort.none") }}</option>
                  <option value="low">{{ t("effort.low") }}</option>
                  <option value="medium">{{ t("effort.medium") }}</option>
                  <option value="high">{{ t("effort.high") }}</option>
                  <option value="xhigh">{{ t("effort.xhigh") }}</option>
                </select>
              </div>
              <div class="mf-model-popover-custom">
                <input
                  v-model="customModelInput"
                  class="mf-input"
                  :placeholder="isDirect(store.activeBot.api.provider) ? t('header.cliDefaultPlaceholder') : t('header.modelIdPlaceholder')"
                  @keydown.enter.prevent="applyModelChoice(customModelInput)"
                />
                <button type="button" class="mf-mini-btn" @click="applyModelChoice(customModelInput)">
                  {{ t("header.applyTopic") }}
                </button>
                <button
                  type="button"
                  class="mf-mini-btn"
                  @click="applyModelChoice(customModelInput, true)"
                >
                  {{ t("header.setDefault") }}
                </button>
              </div>
              <div v-if="modelPickerError" class="mf-model-popover-err">{{ modelPickerError }}</div>
              <div class="mf-model-popover-list">
                <button
                  v-if="isDirect(store.activeBot.api.provider)"
                  type="button"
                  class="mf-model-option"
                  :class="{ active: activeResolvedModel?.model === '' }"
                  @click="applyModelChoice('')"
                >
                  {{ t("header.cliDefaultModel") }}
                </button>
                <button
                  v-for="m in activeBotModels"
                  :key="m"
                  type="button"
                  class="mf-model-option"
                  :class="{ active: activeResolvedModel?.model === m }"
                  @click="applyModelChoice(m)"
                >
                  {{ m }}
                </button>
              </div>
            </div>
          </div>

          <div v-else-if="!store.isPrivate && groupApiBots.length > 0" ref="groupModelPickerWrapRef" class="mf-model-picker-wrap">
            <button
              type="button"
              class="mf-pill-subtle clickable"
              :class="{ active: groupTopicOverrideCount > 0 }"
              :title="t('header.topicModelTitle')"
              @click="openGroupModelPicker()"
            >
              {{ t("header.topicModelBtn") }}{{ groupTopicOverrideCount > 0 ? t("header.topicModelOverride", { count: groupTopicOverrideCount }) : "" }} ▾
            </button>
            <div v-if="groupModelPickerOpen" class="mf-model-popover mf-group-model-popover">
              <div class="mf-model-popover-head">
                <span>{{ t("header.topicModelHeader") }}</span>
              </div>
              <div class="mf-group-model-list">
                <div v-for="gb in groupApiBots" :key="gb.id" class="mf-group-model-item">
                  <div class="mf-group-model-item-head">
                    <span class="mf-group-model-bot-name">
                      <BotAvatar :bot-id="gb.id" />
                      <span>{{ gb.name }}</span>
                      <span class="mf-model-source-badge">
                        {{ sourceLabel(store.resolveBotModelForChat(gb, store.activeChatId, store.activeProject?.id)?.source ?? "bot") }}
                      </span>
                    </span>
                    <div class="mf-group-model-item-actions">
                      <button
                        v-if="store.resolveBotModelForChat(gb, store.activeChatId, store.activeProject?.id)?.source === 'topic'"
                        type="button"
                        class="mf-mini-btn"
                        @click="applyGroupTopicBotModel(gb, null)"
                      >
                        {{ t("header.inheritShort") }}
                      </button>
                      <button
                        type="button"
                        class="mf-mini-btn"
                        :disabled="groupRefreshing[gb.id]"
                        @click="refreshGroupBotModels(gb)"
                      >
                        {{ groupRefreshing[gb.id] ? "…" : "↻" }}
                      </button>
                    </div>
                  </div>
                  <div class="mf-group-model-item-controls">
                    <select
                      :value="
                        isDirect(gb.api.provider) &&
                        isDirectModelDefault(
                          store.resolveBotModelForChat(gb, store.activeChatId, store.activeProject?.id)?.model,
                        )
                          ? ''
                          : (gb.api.cachedModels ?? []).includes(
                                store.resolveBotModelForChat(gb, store.activeChatId, store.activeProject?.id)?.model || '',
                              )
                            ? store.resolveBotModelForChat(gb, store.activeChatId, store.activeProject?.id)?.model
                            : '__custom__'
                      "
                      class="mf-input"
                      @change="
                        (ev) => {
                          const v = (ev.target as HTMLSelectElement).value;
                          if (v !== '__custom__') void applyGroupTopicBotModel(gb, v);
                        }
                      "
                    >
                      <option v-if="isDirect(gb.api.provider)" value="">{{ t("header.cliDefaultModel") }}</option>
                      <option v-for="m in gb.api.cachedModels ?? []" :key="m" :value="m">{{ m }}</option>
                      <option value="__custom__">
                        {{
                          t("header.customModelOption", {
                            label: store.resolveBotModelForChat(gb, store.activeChatId, store.activeProject?.id)?.displayLabel || "",
                          })
                        }}
                      </option>
                    </select>
                    <input
                      v-model="groupCustomInputs[gb.id]"
                      type="text"
                      class="mf-input"
                      :placeholder="isDirect(gb.api.provider) ? t('header.cliDefaultShortPlaceholder') : t('header.modelIdPlaceholder')"
                      @keydown.enter.prevent="applyGroupTopicBotModel(gb, groupCustomInputs[gb.id] ?? '')"
                    />
                    <button
                      type="button"
                      class="mf-mini-btn"
                      @click="applyGroupTopicBotModel(gb, groupCustomInputs[gb.id] ?? '')"
                    >
                      {{ t("common.apply") }}
                    </button>
                  </div>
                  <div class="mf-model-effort-row compact">
                    <label>{{ t("header.reasoningEffortLabel") }}</label>
                    <select
                      class="mf-input"
                      :value="activeEffortFor(gb).source === 'topic' ? (activeEffortFor(gb).effort ?? '') : ''"
                      @change="applyEffortChoice(gb, ($event.target as HTMLSelectElement).value)"
                    >
                      <option value="">
                        {{
                          gb.api.reasoningEffort
                            ? `${t("header.inheritShort")} (${effortLabel(gb.api.reasoningEffort)})`
                            : t("effort.default")
                        }}
                      </option>
                      <option value="none">{{ t("effort.none") }}</option>
                      <option value="low">{{ t("effort.low") }}</option>
                      <option value="medium">{{ t("effort.medium") }}</option>
                      <option value="high">{{ t("effort.high") }}</option>
                      <option value="xhigh">{{ t("effort.xhigh") }}</option>
                    </select>
                  </div>
                  <div v-if="groupPickerErrors[gb.id]" class="mf-model-popover-err">
                    {{ groupPickerErrors[gb.id] }}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div v-if="store.activeBot?.api" class="mf-header-sub">
          <span v-if="activeBotIsOpenCodeBuild" class="mf-writable-badge">{{ t("header.writableBuildBadge") }}</span>
          <span>
            {{ displayBotModeLabel(store.activeBot.api, locale) }} ·
            {{ activeResolvedModel?.displayLabel ?? displayBotModelLabel(store.activeBot.api, locale) }} ·
            {{ t("header.topicSubRecent") }}
          </span>
        </div>
        <div v-else-if="groupOpenCodeBuildBots.length > 0 || hasLocalWritableProject" class="mf-header-sub">
          <span v-if="groupOpenCodeBuildBots.length > 0" class="mf-writable-badge">
            {{ t("header.writableBuildBadge") }}: {{ groupOpenCodeBuildBots.map((b) => b.name).join(", ") }}
          </span>
          <span v-if="hasLocalWritableProject" class="mf-writable-badge">
            {{ t("header.localWritableBadge") }}
          </span>
        </div>
      </template>

      <template v-else>
        <div class="mf-breadcrumb">
          <span class="mf-crumb-main">{{ t("header.selectTopicPrompt") }}</span>
        </div>
      </template>
    </div>

    <div class="mf-header-right">
      <button
        v-if="!store.isPrivate && store.activeChatId && groupApiBots.length >= 2"
        type="button"
        class="mf-header-btn"
        :class="{ active: store.isCompareViewActive(store.activeChatId) }"
        :title="t('header.compareTitle')"
        @click="store.toggleCompareView()"
      >
        {{ store.isCompareViewActive(store.activeChatId) ? t("header.compareOn") : t("header.compareOff") }}
      </button>
      <button
        v-if="store.activeChatId && hasApiOrDirectBot"
        type="button"
        class="mf-header-btn"
        :class="{ active: store.isGeneratingMeetingReport(store.activeChatId) }"
        :disabled="store.isGeneratingMeetingReport(store.activeChatId)"
        :title="
          store.isGeneratingMeetingReport(store.activeChatId)
            ? t('header.reportGeneratingBtnTitle')
            : t('header.reportBtnTitle')
        "
        @click="store.openMeetingReportModal()"
      >
        {{
          store.isGeneratingMeetingReport(store.activeChatId)
            ? t("header.reportGeneratingBtn")
            : t("header.reportBtn")
        }}
      </button>
      <template v-if="store.isPrivate && store.activeBot && !store.activeBot.api">
        <button
          type="button"
          class="mf-header-btn"
          :title="t('header.newSessionTitle')"
          @click="store.resetActiveDmSession()"
        >
          {{ t("header.newSession") }}
        </button>
      </template>

      <!-- Non-floating AI Filter Dropdown (Item 4) -->
      <div v-if="showAiFilter" ref="aiFilterWrapRef" class="mf-ai-filter-header-wrap">
        <button
          type="button"
          class="mf-header-btn"
          :class="{ active: isAiFilterActive }"
          :title="t('header.aiFilterTitle')"
          @click="toggleAiFilterMenu"
        >
          {{ aiFilterButtonLabel }} ▾
        </button>
        <button
          v-if="isAiFilterActive"
          type="button"
          class="mf-header-btn mf-filter-clear-btn"
          :title="t('header.aiFilterClearTitle')"
          @click="store.resetAiFilter()"
        >
          ✕
        </button>

        <div v-if="aiFilterOpen" class="mf-model-popover mf-ai-filter-popover">
          <div class="mf-model-popover-head">
            <span>{{ t("header.aiFilterHeader") }}</span>
            <button
              v-if="isAiFilterActive"
              type="button"
              class="mf-mini-btn"
              @click="store.resetAiFilter()"
            >
              {{ t("common.all") }}
            </button>
          </div>
          <div class="mf-model-popover-list">
            <button
              type="button"
              class="mf-model-option mf-ai-filter-option"
              :class="{ active: !isAiFilterActive }"
              @click="
                store.resetAiFilter();
                aiFilterOpen = false;
              "
            >
              <span>{{ !isAiFilterActive ? "✓" : "" }}</span>
              <span class="mf-ai-filter-opt-name">{{ t("header.aiFilterAllMsgs") }}</span>
              <span class="mf-ai-filter-count">{{ store.activeMessages.length }}</span>
            </button>
            <button
              type="button"
              class="mf-model-option mf-ai-filter-option"
              :class="{ active: store.aiFilterOnlyReports }"
              @click="
                store.toggleAiFilterOnlyReports();
                aiFilterOpen = false;
              "
            >
              <span class="mf-ai-filter-check">{{ store.aiFilterOnlyReports ? "✓" : "" }}</span>
              <span>📋</span>
              <span class="mf-ai-filter-opt-name">{{ t("header.aiFilterReportsOption") }}</span>
              <span class="mf-ai-filter-count">{{ meetingReportCount }}</span>
            </button>
            <button
              v-for="fb in filterableBots"
              :key="fb.id"
              type="button"
              class="mf-model-option mf-ai-filter-option"
              :class="{ active: store.aiFilterBotIds.includes(fb.id) }"
              @click="store.toggleAiFilterBot(fb.id)"
            >
              <span class="mf-ai-filter-check">
                {{ store.aiFilterBotIds.includes(fb.id) ? "✓" : "" }}
              </span>
              <BotAvatar :bot-id="fb.id" :fallback="fb.avatar" :color="fb.color" />
              <span class="mf-ai-filter-opt-name">{{ fb.name }}</span>
              <span class="mf-ai-filter-count">{{ fb.count }}</span>
            </button>
          </div>
          <div v-if="isAiFilterActive" class="mf-ai-filter-popover-foot">
            <button
              v-if="store.aiFilterBotIds.length > 0"
              type="button"
              class="mf-mini-btn"
              :class="{ active: store.aiFilterIncludeUser }"
              @click="store.toggleAiFilterIncludeUser()"
            >
              {{ store.aiFilterIncludeUser ? `✓ ${t("header.aiFilterIncludeUser")}` : t("header.aiFilterIncludeUser") }}
            </button>
            <button type="button" class="mf-mini-btn" @click="store.resetAiFilter()">
              {{ t("header.aiFilterReset") }}
            </button>
          </div>
        </div>
      </div>

      <div v-if="store.activeTarget" ref="outlineWrapRef" class="mf-ai-filter-header-wrap" style="position: relative">
        <button
          type="button"
          class="mf-header-btn"
          :class="{ active: outlineOpen }"
          :title="t('outline.btnTitle')"
          @click="toggleOutlineMenu"
        >
          {{
            store.activeChatOutline.length > 0
              ? t("outline.btnCount", { count: store.activeChatOutline.length })
              : t("outline.btn")
          }}
        </button>
        <TopicOutlinePopover :open="outlineOpen" @close="outlineOpen = false" />
      </div>

      <button
        type="button"
        class="mf-header-btn"
        :title="t('header.quickSwitchTitle')"
        @click="emit('open-quick-switch')"
      >
        {{ t("header.quickSwitch") }}
      </button>

      <button type="button" class="mf-header-btn" :title="t('header.searchTitle')" @click="emit('toggle-search')">
        {{ t("header.search") }}
      </button>
    </div>
  </header>

  <!-- Project Write Mutex Warning Banner -->
  <div v-if="store.activeProjectForeignLock" class="mf-lock-banner">
    <span>
      {{
        t("header.lockBanner", {
          project: store.activeProject?.name || "",
          topic: store.activeProjectForeignLock.requirement_title,
        })
      }}
    </span>
    <button
      type="button"
      class="mf-mini-btn"
      @click="store.selectRequirement(store.activeProjectForeignLock.requirement_id)"
    >
      {{ t("header.viewLockTopic") }}
    </button>
  </div>
</template>
