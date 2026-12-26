<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import { findActiveContextAnchor } from "@/services/contextPipeline";
import { displayBotModeLabel } from "@/services/apiChat";

const store = useWorkbenchStore();
const { t, locale } = useI18n();

const writerBotId = ref("");
const mode = ref<"meeting_report" | "compact">("meeting_report");
const useAsAnchor = ref(true);
const keepRecentCount = ref<number>(0);
const bgDraft = ref("");

const reportModal = computed(() => store.meetingReportModalState);
const bgModal = computed(() => store.bgAppendModalState);
const isGeneratingCurrentChat = computed(() =>
  Boolean(reportModal.value?.chatId && store.isGeneratingMeetingReport(reportModal.value.chatId)),
);

const availableWriterBots = computed(() => {
  const activePool = store.chatBots.filter((b) => Boolean(b.api) && b.enabled);
  const healthyActive = activePool.filter((b) => !b.remoteMissing);
  if (healthyActive.length > 0) return healthyActive;
  if (activePool.length > 0) return activePool;
  const globalPool = store.enabledModels;
  const healthyGlobal = globalPool.filter((b) => !b.remoteMissing);
  return healthyGlobal.length > 0 ? healthyGlobal : globalPool;
});

const targetMessageCount = computed(() => {
  const st = reportModal.value;
  if (!st) return 0;
  const list = store.getContextSourceMessagesSync(st.chatId).filter((m) => !m.deletedAt);
  if (st.messageIds && st.messageIds.length > 0) {
    const idSet = new Set(st.messageIds);
    return list.filter(
      (m) => m.kind !== "context_divider" && !m.excludeFromContext && idSet.has(m.id),
    ).length;
  }
  const { anchorIndex } = findActiveContextAnchor(list);
  return list
    .slice(anchorIndex + 1)
    .filter((m) => m.kind !== "context_divider" && !m.excludeFromContext && m.text.trim()).length;
});

watch(reportModal, (st) => {
  if (!st?.open) return;
  const pool = availableWriterBots.value;
  const remembered = pool.find((b) => b.id === writerBotId.value && !b.remoteMissing);
  if (!remembered) {
    const online =
      pool.find((b) => !b.remoteMissing && store.botRuntime[b.id]?.status === "online") ||
      pool.find((b) => store.botRuntime[b.id]?.status === "online") ||
      pool[0];
    writerBotId.value = online?.id || "";
  }
  mode.value = "meeting_report";
  useAsAnchor.value = true;
  keepRecentCount.value = 0;
});

watch(bgModal, (val) => {
  if (val) {
    bgDraft.value = val.content;
  }
});

async function handleGenerate(): Promise<void> {
  const st = reportModal.value;
  if (!st || !writerBotId.value || isGeneratingCurrentChat.value) return;
  await store.generateMeetingReport({
    chatId: st.chatId,
    writerBotId: writerBotId.value,
    mode: mode.value,
    useAsAnchor: useAsAnchor.value,
    keepRecentCount: keepRecentCount.value,
    messageIds: st.messageIds,
  });
}

async function handleConfirmBgAppend(): Promise<void> {
  await store.confirmAppendToProjectBg(bgDraft.value);
}

function handleKeydown(ev: KeyboardEvent): void {
  if (ev.key !== "Escape") return;
  if (store.pendingExternalSend) return;
  if (bgModal.value) {
    store.closeAppendToProjectBg();
  } else if (reportModal.value?.open && !isGeneratingCurrentChat.value) {
    store.closeMeetingReportModal();
  }
}

onMounted(() => {
  document.addEventListener("keydown", handleKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", handleKeydown);
});
</script>

<template>
  <!-- 1. Meeting Report / Compact Configuration Modal -->
  <div
    v-if="reportModal?.open"
    class="mf-modal-backdrop"
    @click.self="!isGeneratingCurrentChat && store.closeMeetingReportModal()"
  >
    <div class="mf-modal">
      <div class="mf-modal-header">
        <div>
          <h3>{{ t("report.title") }}</h3>
          <div class="mf-ops-subtitle">
            {{
              reportModal.messageIds?.length
                ? t("report.scopeSelected", { count: targetMessageCount })
                : t("report.scopeStage", { count: targetMessageCount })
            }}
          </div>
        </div>
        <button
          type="button"
          class="mf-icon-btn"
          :disabled="isGeneratingCurrentChat"
          @click="store.closeMeetingReportModal()"
        >
          ✕
        </button>
      </div>

      <div class="mf-modal-body">
        <div class="mf-field">
          <label for="report-writer-bot">{{ t("report.botLabel") }}</label>
          <select
            id="report-writer-bot"
            v-model="writerBotId"
            class="mf-input"
            :disabled="availableWriterBots.length === 0 || isGeneratingCurrentChat"
          >
            <option v-if="availableWriterBots.length === 0" value="">{{ t("report.noBot") }}</option>
            <option v-for="b in availableWriterBots" :key="b.id" :value="b.id">
              {{ b.avatar || "🤖" }} {{ b.name }} ({{ b.api ? displayBotModeLabel(b.api, locale) : "" }} ·
              {{ store.botRuntime[b.id]?.status === "online" ? t("sidebar.botOnline") : t("sidebar.botOffline") }})
            </option>
          </select>
        </div>

        <div class="mf-field">
          <label>{{ t("report.modeLabel") }}</label>
          <div class="mf-ext-toggles">
            <label class="mf-checkbox-line">
              <input v-model="mode" type="radio" value="meeting_report" :disabled="isGeneratingCurrentChat" />
              <span>
                <strong>{{ t("report.modeMeeting") }}</strong> — {{ t("report.modeMeetingDesc") }}
              </span>
            </label>
            <label class="mf-checkbox-line">
              <input v-model="mode" type="radio" value="compact" :disabled="isGeneratingCurrentChat" />
              <span>
                <strong>{{ t("report.modeCompact") }}</strong> — {{ t("report.modeCompactDesc") }}
              </span>
            </label>
          </div>
        </div>

        <div class="mf-field">
          <label class="mf-checkbox-line">
            <input v-model="useAsAnchor" type="checkbox" :disabled="isGeneratingCurrentChat" />
            <span>
              <strong>{{ t("report.anchorLabel") }}</strong>（{{ t("report.anchorDesc") }}）
            </span>
          </label>
        </div>

        <div v-if="useAsAnchor && !reportModal.messageIds?.length" class="mf-field">
          <label for="report-keep-recent">{{ t("report.keepRecent") }}</label>
          <select id="report-keep-recent" v-model.number="keepRecentCount" class="mf-input" :disabled="isGeneratingCurrentChat">
            <option :value="0">{{ t("report.keep0") }}</option>
            <option :value="1">{{ t("report.keep1") }}</option>
            <option :value="2">{{ t("report.keep2") }}</option>
          </select>
        </div>

        <div class="mf-ops-hint-box">
          {{ t("report.hint") }}
        </div>
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button
          type="button"
          class="mf-btn"
          :disabled="isGeneratingCurrentChat"
          @click="store.closeMeetingReportModal()"
        >
          {{ t("common.cancel") }}
        </button>
        <button
          type="button"
          class="mf-btn primary"
          :disabled="
            isGeneratingCurrentChat || !writerBotId || targetMessageCount === 0
          "
          @click="handleGenerate"
        >
          {{ isGeneratingCurrentChat ? t("report.generating") : t("report.submit") }}
        </button>
      </div>
    </div>
  </div>

  <!-- 2. Editable Preview Modal for Appending Report to Project Background -->
  <div
    v-if="bgModal"
    class="mf-modal-backdrop"
    @click.self="store.closeAppendToProjectBg()"
  >
    <div class="mf-modal mf-modal-wide">
      <div class="mf-modal-header">
        <div>
          <h3>{{ t("report.bgTitle", { name: bgModal.projectName }) }}</h3>
          <div class="mf-ops-subtitle">
            {{ t("report.bgSubtitle") }}
          </div>
        </div>
        <button type="button" class="mf-icon-btn" @click="store.closeAppendToProjectBg()">✕</button>
      </div>

      <div class="mf-modal-body">
        <textarea
          v-model="bgDraft"
          rows="14"
          class="mf-textarea-field"
          :placeholder="t('report.bgPlaceholder')"
        />
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="store.closeAppendToProjectBg()">{{ t("common.cancel") }}</button>
        <button
          type="button"
          class="mf-btn primary"
          :disabled="!bgDraft.trim()"
          @click="handleConfirmBgAppend"
        >
          {{ t("report.bgConfirm") }}
        </button>
      </div>
    </div>
  </div>
</template>
