<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig } from "@/types/workbench";

const store = useWorkbenchStore();
const { t } = useI18n();
const selectedJudgeId = ref<string>("");

const judgeCandidates = computed<BotConfig[]>(() => {
  const all = store.enabledModels;
  const healthy = all.filter((b) => !b.remoteMissing);
  return healthy.length > 0 ? healthy : all;
});

watch(
  () => store.judgeModalState?.open,
  (isOpen) => {
    if (!isOpen) return;
    const remembered = judgeCandidates.value.find(
      (b) => b.id === selectedJudgeId.value && !b.remoteMissing,
    );
    if (remembered) return;
    const onlineFirst =
      judgeCandidates.value.find(
        (b) => !b.remoteMissing && store.botRuntime[b.id]?.status === "online",
      ) ||
      judgeCandidates.value.find((b) => store.botRuntime[b.id]?.status === "online") ||
      judgeCandidates.value[0];
    selectedJudgeId.value = onlineFirst?.id || "";
  },
  { immediate: true },
);

async function submitJudge(): Promise<void> {
  const st = store.judgeModalState;
  if (!st || !selectedJudgeId.value) return;
  await store.runQuickJudge({
    chatId: st.chatId,
    judgeBotId: selectedJudgeId.value,
    triggerUserText: st.triggerUserText,
    replies: st.replies,
  });
}
</script>

<template>
  <div v-if="store.judgeModalState?.open" class="mf-modal-backdrop" @click.self="store.closeJudgeModal()">
    <div class="mf-modal">
      <div class="mf-modal-header">
        <strong>{{ t("judge.title") }}</strong>
        <button type="button" class="mf-icon-btn" @click="store.closeJudgeModal()">✕</button>
      </div>

      <div class="mf-modal-body">
        <p class="mf-muted">
          {{ t("judge.desc", { count: store.judgeModalState.replies.length }) }}
        </p>

        <div class="mf-judge-replies-preview">
          <div
            v-for="r in store.judgeModalState.replies"
            :key="r.id"
            class="mf-judge-reply-chip"
          >
            <strong>{{ r.senderName }}</strong>
            <span class="mf-muted">{{ r.text.replace(/\s+/g, " ").slice(0, 72) }}</span>
          </div>
        </div>

        <label class="mf-field">
          <span>{{ t("judge.selectJudge") }}</span>
          <select v-if="judgeCandidates.length > 0" v-model="selectedJudgeId" class="mf-select">
            <option v-for="bot in judgeCandidates" :key="bot.id" :value="bot.id">
              {{ bot.avatar }} {{ bot.name }} ({{ bot.api?.model || bot.api?.provider }})
            </option>
          </select>
          <span v-else class="mf-muted">{{ t("judge.noBot") }}</span>
        </label>

        <div class="mf-muted" style="font-size: 12px">
          {{ t("judge.safetyNote") }}
        </div>
      </div>

      <div class="mf-modal-footer">
        <button
          type="button"
          class="mf-btn"
          @click="
            () => {
              const st = store.judgeModalState;
              if (!st) return;
              const payload = {
                chatId: st.chatId,
                triggerUserText: st.triggerUserText,
                replies: st.replies,
              };
              store.closeJudgeModal();
              store.openPeerReviewModal(payload);
            }
          "
        >
          {{ t("judge.switchToPeerReviewBtn") }}
        </button>
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="store.closeJudgeModal()">
          {{ t("common.cancel") }}
        </button>
        <button
          type="button"
          class="mf-btn primary"
          :disabled="!selectedJudgeId || store.runningJudge"
          @click="submitJudge()"
        >
          {{ store.runningJudge ? t("common.loading") : t("judge.submit") }}
        </button>
      </div>
    </div>
  </div>
</template>
