<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import TopicOutlinePopover from "@/components/TopicOutlinePopover.vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig, ProjectItem, ReasoningEffort } from "@/types/workbench";
import {
  displayBotModeLabel,
  displayBotModelLabel,
  isDirect,
  isMeetingReportMessage,
  isValidReasoningEffort,
} from "@/services/apiChat";

const props = defineProps<{ sidebarCollapsed?: boolean }>();

const emit = defineEmits<{
  (e: "toggle-search"): void;
  (e: "toggle-tasks"): void;
  (e: "open-project-modal", project: ProjectItem): void;
  (e: "open-quick-switch"): void;
  (e: "toggle-sidebar"): void;
}>();

const store = useWorkbenchStore();
const { t, locale, displayGroupName } = useI18n();
const effortPickerOpen = ref(false);
const effortPickerWrapRef = ref<HTMLElement | null>(null);
const groupEffortPickerOpen = ref(false);
const groupEffortPickerWrapRef = ref<HTMLElement | null>(null);
const aiFilterOpen = ref(false);
const aiFilterWrapRef = ref<HTMLElement | null>(null);
const outlineOpen = ref(false);
const outlineWrapRef = ref<HTMLElement | null>(null);

const activeApiBot = computed(() => (store.activeBot?.api ? store.activeBot : null));
const activeBotIsOpenCodeBuild = computed(
  () =>
    Boolean(
      activeApiBot.value?.api &&
        isDirect(activeApiBot.value.api.provider) &&
        activeApiBot.value.api.directMode === "build",
    ),
);
const isTopicView = computed(() => store.activeTarget?.kind === "requirement");
const groupApiBots = computed(() =>
  !store.isPrivate && store.activeTarget?.kind === "requirement"
    ? store.groupBots.filter((b): b is BotConfig & { api: NonNullable<BotConfig["api"]> } => Boolean(b.api))
    : [],
);
const hasApiOrDirectBot = computed(
  () => Boolean(store.activeBot?.api) || groupApiBots.value.length > 0,
);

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
          name: m.senderName || "AI",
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

const activeProjectMemoryCount = computed(() => {
  if (!isTopicView.value || !store.activeProject) return 0;
  return store
    .getMemoriesForProject(store.activeProject.id)
    .filter((m) => m.status === "active" && !m.supersededById).length;
});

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
    effortPickerOpen.value = false;
    groupEffortPickerOpen.value = false;
    aiFilterOpen.value = false;
    outlineOpen.value = false;
  },
);

function toggleEffortPicker(): void {
  effortPickerOpen.value = !effortPickerOpen.value;
  groupEffortPickerOpen.value = false;
  aiFilterOpen.value = false;
  outlineOpen.value = false;
}

function toggleGroupEffortPicker(): void {
  groupEffortPickerOpen.value = !groupEffortPickerOpen.value;
  effortPickerOpen.value = false;
  aiFilterOpen.value = false;
  outlineOpen.value = false;
}

function toggleAiFilterMenu(): void {
  aiFilterOpen.value = !aiFilterOpen.value;
  effortPickerOpen.value = false;
  groupEffortPickerOpen.value = false;
  outlineOpen.value = false;
}

function toggleOutlineMenu(): void {
  outlineOpen.value = !outlineOpen.value;
  effortPickerOpen.value = false;
  groupEffortPickerOpen.value = false;
  aiFilterOpen.value = false;
}

function handleOutsideClick(ev: MouseEvent): void {
  if (effortPickerOpen.value) {
    const el = effortPickerWrapRef.value;
    if (el && ev.target instanceof Node && !el.contains(ev.target)) {
      effortPickerOpen.value = false;
    }
  }
  if (groupEffortPickerOpen.value) {
    const el = groupEffortPickerWrapRef.value;
    if (el && ev.target instanceof Node && !el.contains(ev.target)) {
      groupEffortPickerOpen.value = false;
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
          <div v-if="store.activeBot.api" ref="effortPickerWrapRef" class="mf-model-picker-wrap">
            <button
              type="button"
              class="mf-pill-subtle clickable"
              :title="t('header.reasoningEffortLabel')"
              @click="toggleEffortPicker"
            >
              {{ displayBotModeLabel(store.activeBot.api, locale) }} · {{ displayBotModelLabel(store.activeBot.api, locale) }}<template v-if="activeEffortFor(store.activeBot).effort"> · 🧠 {{ activeEffortFor(store.activeBot).effort }}</template> ▾
            </button>
            <div v-if="effortPickerOpen" class="mf-model-popover">
              <div class="mf-model-popover-head">
                <span>{{ t("header.reasoningEffortLabel") }}</span>
                <button
                  type="button"
                  class="mf-link-btn"
                  @click="
                    effortPickerOpen = false;
                    store.requestOpenSettings(isDirect(store.activeBot.api.provider) ? 'models' : 'api');
                  "
                >
                  ⚙️ {{ t("sidebar.settings") }}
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
            </div>
          </div>
        </div>
        <div v-if="store.activeBot.api" class="mf-header-sub">
          <span v-if="store.activeBot.remoteMissing" class="mf-engine-warn-tag" style="margin-right: 6px">
            {{ t("engines.remoteMissingBadge") }}
          </span>
          {{
            activeBotIsOpenCodeBuild
              ? t("header.dmSubBuild")
              : isDirect(store.activeBot.api.provider)
                ? t("header.dmSubDirect")
                : t("header.dmSubApi")
          }}
        </div>
      </template>

      <template
        v-else-if="
          store.activeTarget?.kind === 'requirement' && store.activeProject && store.activeRequirement
        "
      >
        <div class="mf-breadcrumb">
          <span class="mf-crumb-muted">
            {{ store.isPrivate ? `${store.activeBot?.name || "AI"} · ${t("header.privateBadge")}` : displayGroupName(store.group) }}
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

          <div v-if="store.activeBot?.api" ref="effortPickerWrapRef" class="mf-model-picker-wrap">
            <button
              type="button"
              class="mf-pill-subtle clickable"
              :title="t('header.reasoningEffortLabel')"
              @click="toggleEffortPicker"
            >
              {{ displayBotModeLabel(store.activeBot.api, locale) }} ·
              {{ displayBotModelLabel(store.activeBot.api, locale) }}
              <template v-if="activeEffortFor(store.activeBot).effort"> · 🧠 {{ activeEffortFor(store.activeBot).effort }}</template>
              ▾
            </button>
            <div v-if="effortPickerOpen" class="mf-model-popover">
              <div class="mf-model-popover-head">
                <span>{{ t("header.reasoningEffortLabel") }}</span>
                <button
                  type="button"
                  class="mf-link-btn"
                  @click="
                    effortPickerOpen = false;
                    store.requestOpenSettings(isDirect(store.activeBot.api.provider) ? 'models' : 'api');
                  "
                >
                  ⚙️ {{ t("sidebar.settings") }}
                </button>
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
            </div>
          </div>

          <div v-else-if="!store.isPrivate && groupApiBots.length > 0" ref="groupEffortPickerWrapRef" class="mf-model-picker-wrap">
            <button
              type="button"
              class="mf-pill-subtle clickable"
              :title="t('header.reasoningEffortLabel')"
              @click="toggleGroupEffortPicker"
            >
              🧠 {{ t("header.reasoningEffortLabel") }} ▾
            </button>
            <div v-if="groupEffortPickerOpen" class="mf-model-popover mf-group-model-popover">
              <div class="mf-model-popover-head">
                <span>{{ t("header.reasoningEffortLabel") }}</span>
              </div>
              <div class="mf-group-model-list">
                <div v-for="gb in groupApiBots" :key="gb.id" class="mf-group-model-item">
                  <div class="mf-group-model-item-head">
                    <span class="mf-group-model-bot-name">
                      <BotAvatar :bot-id="gb.id" />
                      <span>{{ gb.name }}</span>
                    </span>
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
                </div>
              </div>
            </div>
          </div>
        </div>
        <div v-if="store.activeBot?.api" class="mf-header-sub">
          <span v-if="store.activeBot.remoteMissing" class="mf-engine-warn-tag" style="margin-right: 6px">
            {{ t("engines.remoteMissingBadge") }}
          </span>
          <span>
            {{ displayBotModeLabel(store.activeBot.api, locale) }} ·
            {{ displayBotModelLabel(store.activeBot.api, locale) }} ·
            {{ t("header.topicSubRecent") }}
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
        v-if="isTopicView && store.activeProject"
        type="button"
        class="mf-header-btn"
        :class="{ active: store.projectMemoryModalProjectId === store.activeProject.id }"
        :title="t('header.memoryBtnTitle')"
        @click="store.openProjectMemoryModal(store.activeProject.id)"
      >
        {{
          activeProjectMemoryCount > 0
            ? t("header.memoryBtnCount", { count: activeProjectMemoryCount })
            : t("header.memoryBtn")
        }}
      </button>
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

      <!-- Non-floating AI Filter Dropdown -->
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
        class="mf-header-btn mf-header-tasks-btn"
        :class="{
          active: store.taskDrawerOpen,
          'has-urgent':
            store.taskBadgeSummary.unverifiedWriteCount > 0 ||
            store.taskBadgeSummary.pendingApprovalCount > 0,
        }"
        :title="t('tasks.headerBtnTitle')"
        data-testid="header-tasks-btn"
        @click="emit('toggle-tasks')"
      >
        <span>{{ t("tasks.headerBtn") }}</span>
        <span
          v-if="store.taskBadgeSummary.totalCount > 0"
          class="mf-header-task-badge"
          :class="{
            urgent:
              store.taskBadgeSummary.unverifiedWriteCount > 0 ||
              store.taskBadgeSummary.pendingApprovalCount > 0,
          }"
          data-testid="header-tasks-badge"
        >
          {{ store.taskBadgeSummary.totalCount }}
        </span>
      </button>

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

  <!-- NAV-01: Lightweight Branched Topic Origin Traceability Bar -->
  <div
    v-if="store.activeTopicForkOriginLink"
    class="mf-fork-origin-bar"
    :class="{ 'is-broken': store.activeTopicForkOriginLink.status !== 'ok' }"
    data-testid="topic-fork-origin-bar"
  >
    <div class="mf-fork-origin-info">
      <span class="mf-fork-origin-icon">🌿</span>
      <span>
        {{
          t("forkOrigin.fromTopicLabel", {
            topic: store.activeTopicForkOriginLink.displayParentTitle,
          })
        }}
      </span>
      <span
        v-if="store.activeTopicForkOriginLink.origin.forkPointExcerpt"
        class="mf-fork-origin-excerpt"
        :title="store.activeTopicForkOriginLink.origin.forkPointExcerpt"
      >
        · “{{ store.activeTopicForkOriginLink.origin.forkPointExcerpt }}”
      </span>
    </div>
    <div class="mf-fork-origin-actions">
      <button
        v-if="store.activeTopicForkOriginLink.status === 'ok'"
        type="button"
        class="mf-mini-btn"
        data-testid="fork-origin-jump-btn"
        @click="void store.jumpToTopicForkOrigin()"
      >
        {{ t("forkOrigin.jumpToParentMsgBtn") }}
      </button>
      <template v-else-if="store.activeTopicForkOriginLink.status === 'fork_message_deleted'">
        <span class="mf-fork-origin-broken-tag" data-testid="fork-origin-broken-badge">
          {{ t("forkOrigin.msgDeletedBadge") }}
        </span>
        <button
          v-if="store.activeTopicForkOriginLink.parentTopic"
          type="button"
          class="mf-mini-btn"
          data-testid="fork-origin-open-parent-btn"
          @click="void store.selectRequirement(store.activeTopicForkOriginLink.parentTopic!.id)"
        >
          {{ t("forkOrigin.openParentTopicBtn") }}
        </button>
      </template>
      <span
        v-else
        class="mf-fork-origin-broken-tag"
        data-testid="fork-origin-broken-badge"
      >
        {{ t("forkOrigin.topicMissingBadge") }}
      </span>
    </div>
  </div>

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
