<script setup lang="ts">
import { computed, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import { useI18n } from "@/i18n";
import { isDirect } from "@/services/apiChat";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig } from "@/types/workbench";

const store = useWorkbenchStore();
const { t } = useI18n();
const selectedJudgeId = ref<string>("");

interface JudgeCandidateEntry {
  bot: BotConfig;
  online: boolean;
  statusTag: string;
}

const judgeCandidateEntries = computed<JudgeCandidateEntry[]>(() => {
  const chatId = store.judgeModalState?.chatId || store.activeChatId || "";
  let pool: BotConfig[] = store.enabledModels;
  if (chatId && !store.isChatPrivate(chatId)) {
    const grp =
      store.groups.find((g) => `grp:${g.id}` === chatId) ||
      (() => {
        const req = store.requirements.find((r) => r.chatId === chatId);
        const proj = req ? store.projects.find((p) => p.id === req.projectId) : null;
        return proj ? store.groups.find((g) => g.id === proj.groupId) : null;
      })();
    if (grp && grp.botIds.length > 0) {
      const memberSet = new Set(grp.botIds);
      const memberModels = pool.filter((b) => memberSet.has(b.id));
      if (memberModels.length > 0) pool = memberModels;
    }
  }
  return pool.map((bot) => {
    const rt = store.botRuntime[bot.id];
    if (bot.remoteMissing) {
      return {
        bot,
        online: false,
        statusTag: t("peerReview.blocked.remoteMissing"),
      };
    }
    if (rt?.status === "connecting") {
      return {
        bot,
        online: false,
        statusTag: t("peerReview.blocked.connecting"),
      };
    }
    if (rt?.status !== "online") {
      const direct = Boolean(bot.api && isDirect(bot.api.provider));
      return {
        bot,
        online: false,
        statusTag: direct
          ? t("peerReview.blocked.offlineCli")
          : t("peerReview.blocked.offlineApi"),
      };
    }
    return {
      bot,
      online: true,
      statusTag: "",
    };
  });
});

const hasOfflineCandidates = computed<boolean>(() =>
  judgeCandidateEntries.value.some((entry) => !entry.online && !entry.bot.remoteMissing),
);

const selectedJudgeEntry = computed<JudgeCandidateEntry | null>(
  () => judgeCandidateEntries.value.find((e) => e.bot.id === selectedJudgeId.value) || null,
);

const canSubmitJudge = computed<boolean>(() => Boolean(selectedJudgeEntry.value?.online));

watch(
  () => [
    store.judgeModalState?.open,
    judgeCandidateEntries.value.map((e) => `${e.bot.id}:${e.online ? 1 : 0}`).join(","),
  ],
  ([isOpen]) => {
    if (!isOpen) return;
    const rememberedOnline = judgeCandidateEntries.value.find(
      (e) => e.bot.id === selectedJudgeId.value && e.online,
    );
    if (rememberedOnline) return;
    const firstOnline =
      judgeCandidateEntries.value.find((e) => e.online) || judgeCandidateEntries.value[0];
    selectedJudgeId.value = firstOnline?.bot.id || "";
  },
  { immediate: true },
);

function formatReplyPreview(raw: string): string {
  const cleaned = (raw || "")
    .replace(/```[\s\S]*?```/g, " [code] ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s+/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "—";
  return cleaned.length > 84 ? `${cleaned.slice(0, 84)}…` : cleaned;
}

function switchToPeerReview(): void {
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

function submitJudge(): void {
  const st = store.judgeModalState;
  if (!st || !selectedJudgeEntry.value?.online) return;
  void store.runQuickJudge({
    chatId: st.chatId,
    judgeBotId: selectedJudgeEntry.value.bot.id,
    triggerUserText: st.triggerUserText,
    replies: st.replies,
    confirmedExternal: true,
  });
}
</script>

<template>
  <div
    v-if="store.judgeModalState?.open"
    class="mf-modal-backdrop"
    data-testid="quick-judge-modal"
    @click.self="store.closeJudgeModal()"
  >
    <div class="mf-modal mf-judge-modal">
      <div class="mf-modal-header">
        <strong>{{ t("judge.title") }}</strong>
        <button type="button" class="mf-icon-btn" @click="store.closeJudgeModal()">✕</button>
      </div>

      <div class="mf-modal-body">
        <div class="mf-judge-mode-switch" role="tablist">
          <button
            type="button"
            class="mf-judge-mode-tab active"
            role="tab"
            aria-selected="true"
          >
            {{ t("judge.modeQuickTab") }}
          </button>
          <button
            type="button"
            class="mf-judge-mode-tab"
            role="tab"
            aria-selected="false"
            data-testid="judge-switch-peer-review-btn"
            @click="switchToPeerReview()"
          >
            {{ t("judge.modePeerReviewTab") }}
          </button>
        </div>

        <p class="mf-muted mf-judge-desc">
          {{ t("judge.desc", { count: store.judgeModalState.replies.length }) }}
        </p>

        <div class="mf-judge-replies-preview" data-testid="judge-replies-preview">
          <div
            v-for="r in store.judgeModalState.replies"
            :key="r.id"
            class="mf-judge-reply-chip"
          >
            <BotAvatar
              :bot-id="r.botId"
              :fallback="r.senderAvatar"
              :color="r.senderColor"
              class="mf-judge-reply-avatar"
            />
            <strong class="mf-judge-reply-name" :title="r.senderName">{{ r.senderName }}</strong>
            <span class="mf-judge-reply-excerpt mf-muted">{{ formatReplyPreview(r.text) }}</span>
          </div>
        </div>

        <div class="mf-field">
          <div class="mf-judge-field-head">
            <label for="mf-quick-judge-select">{{ t("judge.selectJudge") }}</label>
            <button
              v-if="hasOfflineCandidates"
              type="button"
              class="mf-mini-btn"
              data-testid="quick-judge-recheck-btn"
              @click="void store.syncAllConnections()"
            >
              {{ t("judge.recheckBtn") }}
            </button>
          </div>
          <select
            v-if="judgeCandidateEntries.length > 0"
            id="mf-quick-judge-select"
            v-model="selectedJudgeId"
            class="mf-select mf-judge-select"
          >
            <option
              v-for="entry in judgeCandidateEntries"
              :key="entry.bot.id"
              :value="entry.bot.id"
              :disabled="!entry.online"
            >
              {{ entry.bot.avatar }} {{ entry.bot.name }} ({{
                entry.bot.api?.model || entry.bot.api?.provider
              }}){{ !entry.online && entry.statusTag ? ` — ${entry.statusTag}` : "" }}
            </option>
          </select>
          <span v-else class="mf-muted">{{ t("judge.noBot") }}</span>
        </div>

        <div class="mf-ops-hint-box mf-judge-scope-box" data-testid="quick-judge-scope-note">
          <div>
            {{
              t("judge.outboundConfirmNote", {
                count: store.judgeModalState.replies.length,
                judge: selectedJudgeEntry?.bot.name || "—",
              })
            }}
            <span
              v-if="!store.isGroupContextShared(store.judgeModalState.chatId)"
              class="mf-muted"
            >
              {{ t("judge.unsharedSingleUseHint") }}
            </span>
          </div>
          <div class="mf-muted" style="margin-top: 3px">
            {{ t("judge.safetyNote") }}
          </div>
        </div>
      </div>

      <div class="mf-modal-footer mf-judge-footer">
        <button type="button" class="mf-btn" @click="store.closeJudgeModal()">
          {{ t("common.cancel") }}
        </button>
        <button
          type="button"
          class="mf-btn primary"
          data-testid="quick-judge-confirm-btn"
          :disabled="!canSubmitJudge"
          @click="submitJudge()"
        >
          {{ t("judge.submit") }}
        </button>
      </div>
    </div>
  </div>
</template>
