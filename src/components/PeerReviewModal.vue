<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import { useI18n, type I18nKey } from "@/i18n";
import { isDirect, isLocalModelProvider } from "@/services/apiChat";
import {
  budgetLimitForPreset,
  buildPeerReviewDispatchPlan,
  checkReviewerChannelIsolation,
  extractPeerReviewCandidates,
  formatPlanTitle,
  freezeAnonymousSolutions,
  type ChannelIsolationRejectionReason,
} from "@/services/peerReview";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig, PeerReviewCriteriaKind } from "@/types/workbench";
import { formatBytes } from "@/utils/id";

const store = useWorkbenchStore();
const { t, locale } = useI18n();

const CRITERIA_OPTIONS: Array<{ id: PeerReviewCriteriaKind; labelKey: I18nKey }> = [
  { id: "comprehensive", labelKey: "peerReview.criteria.comprehensive" },
  { id: "correctness", labelKey: "peerReview.criteria.correctness" },
  { id: "security", labelKey: "peerReview.criteria.security" },
  { id: "performance", labelKey: "peerReview.criteria.performance" },
  { id: "ux", labelKey: "peerReview.criteria.ux" },
  { id: "custom", labelKey: "peerReview.criteria.custom" },
];

const selectedMessageIds = ref<string[]>([]);
const selectedVersionByMsgId = reactive<Record<string, string>>({});
const excerptLimitByMsgId = reactive<Record<string, number>>({});
const scopedExcludedByMsgId = reactive<Record<string, boolean>>({});
const selectedReviewerIds = ref<string[]>([]);
const selectedJudgeId = ref<string>("");
const selectedCriteria = ref<PeerReviewCriteriaKind>("comprehensive");
const customCriteriaText = ref<string>("");
const shuffleOrder = ref<boolean>(true);
const includeTriggerPrompt = ref<boolean>(true);

const activeModalVisible = computed<boolean>(
  () =>
    Boolean(store.peerReviewModalState?.open) ||
    Boolean(store.pendingPeerReviewStage1) ||
    Boolean(store.pendingPeerReviewStage2),
);

const botsById = computed<Map<string, BotConfig>>(
  () => new Map(store.bots.map((b) => [b.id, b])),
);

const candidates = computed(() => {
  const st = store.peerReviewModalState;
  if (!st) return [];
  return extractPeerReviewCandidates(st.replies, botsById.value);
});

function describeBlockedChannelReason(
  bot: BotConfig,
  reason: ChannelIsolationRejectionReason,
  rtStatus?: string,
  lastError?: string,
): { tag: string; detail: string } {
  if (reason === "ok") return { tag: "", detail: "" };
  if (reason === "remote_missing") {
    return {
      tag: t("peerReview.blocked.remoteMissing"),
      detail: t("peerReview.blocked.remoteMissingDetail"),
    };
  }
  if (reason === "disabled") {
    return {
      tag: t("peerReview.blocked.disabled"),
      detail: t("peerReview.blocked.disabledDetail"),
    };
  }
  if (reason === "offline") {
    if (rtStatus === "connecting") {
      return {
        tag: t("peerReview.blocked.connecting"),
        detail: t("peerReview.blocked.connectingDetail"),
      };
    }
    const direct = Boolean(bot.api && isDirect(bot.api.provider));
    const cleanErr = (lastError || "").trim();
    const errSuffix = cleanErr ? ` (${cleanErr.slice(0, 140)})` : "";
    return {
      tag: direct ? t("peerReview.blocked.offlineCli") : t("peerReview.blocked.offlineApi"),
      detail: t("peerReview.blocked.offlineDetail", { err: errSuffix }),
    };
  }
  return {
    tag: t("peerReview.blocked.cannotIsolate"),
    detail: t("peerReview.blocked.cannotIsolateDetail"),
  };
}

const availableModelsForChat = computed<
  Array<{
    bot: BotConfig;
    isolatedOk: boolean;
    reason: ChannelIsolationRejectionReason;
    blockedTag: string;
    blockedDetail: string;
  }>
>(() => {
  const chatId =
    store.peerReviewModalState?.chatId ||
    store.pendingPeerReviewStage1?.request.chatId ||
    store.activeChatId ||
    "";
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
    const check = checkReviewerChannelIsolation(bot, {
      isOnline: (id) => store.botRuntime[id]?.status === "online",
    });
    const { tag, detail } = describeBlockedChannelReason(
      bot,
      check.reason,
      rt?.status,
      rt?.lastError,
    );
    return {
      bot,
      isolatedOk: check.ok,
      reason: check.reason,
      blockedTag: tag,
      blockedDetail: detail,
    };
  });
});

const blockedModelsForChat = computed(() =>
  availableModelsForChat.value.filter((entry) => !entry.isolatedOk),
);

function openEngineSettingsForBlocked(): void {
  const first = blockedModelsForChat.value[0]?.bot;
  const provider = first?.api?.provider || "";
  const tab =
    provider && !isDirect(provider) && !isLocalModelProvider(provider) ? "api" : "models";
  store.closePeerReviewModal();
  store.requestOpenSettings(tab);
}

watch(
  () => store.peerReviewModalState,
  (st) => {
    if (!st?.open) return;
    const cands = extractPeerReviewCandidates(st.replies, botsById.value);
    const defaultSelectedMsgs: string[] = [];
    for (const k of Object.keys(selectedVersionByMsgId)) delete selectedVersionByMsgId[k];
    for (const k of Object.keys(excerptLimitByMsgId)) delete excerptLimitByMsgId[k];
    for (const k of Object.keys(scopedExcludedByMsgId)) delete scopedExcludedByMsgId[k];

    for (const c of cands) {
      selectedVersionByMsgId[c.messageId] = c.activeVersionId;
      excerptLimitByMsgId[c.messageId] = 0;
      scopedExcludedByMsgId[c.messageId] = false;
      if (!c.isExcludedFromContext) {
        defaultSelectedMsgs.push(c.messageId);
      }
    }
    selectedMessageIds.value = defaultSelectedMsgs;

    // Default 2-3 distinct online authors as reviewers
    const authorIds = Array.from(
      new Set(
        cands
          .filter((c) => !c.isExcludedFromContext && c.authorBotId)
          .map((c) => c.authorBotId),
      ),
    );
    const healthyMap = new Map(
      availableModelsForChat.value
        .filter((x) => x.isolatedOk)
        .map((x) => [x.bot.id, x.bot]),
    );
    const defaultRevs = authorIds.filter((id) => healthyMap.has(id)).slice(0, 4);
    if (defaultRevs.length >= 2) {
      selectedReviewerIds.value = defaultRevs;
    } else {
      selectedReviewerIds.value = Array.from(healthyMap.keys()).slice(0, 3);
    }

    const firstHealthy = Array.from(healthyMap.values())[0];
    selectedJudgeId.value = firstHealthy?.id || availableModelsForChat.value[0]?.bot.id || "";
    selectedCriteria.value = "comprehensive";
    customCriteriaText.value = "";
    shuffleOrder.value = true;
    includeTriggerPrompt.value = true;
  },
  { immediate: true },
);

function isCandidateChecked(messageId: string, isExcluded: boolean): boolean {
  if (isExcluded) {
    return (
      selectedMessageIds.value.includes(messageId) &&
      Boolean(scopedExcludedByMsgId[messageId])
    );
  }
  return selectedMessageIds.value.includes(messageId);
}

function toggleCandidate(messageId: string, isExcluded: boolean): void {
  const checked = isCandidateChecked(messageId, isExcluded);
  if (checked) {
    selectedMessageIds.value = selectedMessageIds.value.filter((id) => id !== messageId);
    if (isExcluded) scopedExcludedByMsgId[messageId] = false;
  } else {
    if (!selectedMessageIds.value.includes(messageId)) {
      selectedMessageIds.value = [...selectedMessageIds.value, messageId];
    }
    if (isExcluded) scopedExcludedByMsgId[messageId] = true;
  }
}

function toggleReviewer(botId: string): void {
  if (selectedReviewerIds.value.includes(botId)) {
    selectedReviewerIds.value = selectedReviewerIds.value.filter((id) => id !== botId);
  } else {
    selectedReviewerIds.value = [...selectedReviewerIds.value, botId];
  }
}

const previewPlan = computed(() => {
  const st = store.peerReviewModalState;
  if (!st) return null;
  const replyMap = new Map(st.replies.map((r) => [r.id, r]));
  const selInputs = selectedMessageIds.value
    .map((mid) => {
      const message = replyMap.get(mid);
      if (!message) return null;
      const limit = excerptLimitByMsgId[mid] || 0;
      const bot = message.botId ? botsById.value.get(message.botId) || null : null;
      return {
        message,
        selectedVersionId: selectedVersionByMsgId[mid] || undefined,
        excerptLimitChars: limit > 0 ? limit : null,
        allowExcludedForSingleReview: Boolean(scopedExcludedByMsgId[mid]),
        bot,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  // Use unshuffled order in live setup preview so typing/clicking doesn't flicker labels
  const frozen = freezeAnonymousSolutions(selInputs, {
    shuffle: false,
    locale: locale.value,
  });
  const revBots = selectedReviewerIds.value
    .map((id) => botsById.value.get(id))
    .filter((b): b is BotConfig => Boolean(b));
  const judgeBot = botsById.value.get(selectedJudgeId.value) || null;
  const healthyIds = new Set(
    availableModelsForChat.value.filter((x) => x.isolatedOk).map((x) => x.bot.id),
  );

  return buildPeerReviewDispatchPlan({
    chatId: st.chatId,
    triggerUserText: st.triggerUserText,
    includeTriggerPrompt: includeTriggerPrompt.value,
    frozenSolutions: frozen,
    reviewerBots: revBots,
    judgeBot,
    criteria: selectedCriteria.value,
    customCriteriaText: customCriteriaText.value,
    shareGroupContext: store.isGroupContextShared(st.chatId),
    budgetLimitTokens: budgetLimitForPreset(store.contextBudgetPreset),
    locale: locale.value,
    isOnline: (id) => healthyIds.has(id),
  });
});

function invalidPlanMessage(code?: string): string {
  switch (code) {
    case "too_few_solutions":
      return t("peerReview.invalid.too_few_solutions");
    case "no_reviewers":
      return t("peerReview.invalid.no_reviewers");
    case "single_author_no_cross_pair":
      return t("peerReview.invalid.single_author_no_cross_pair");
    case "reviewer_has_no_foreign_solutions":
      return t("peerReview.invalid.reviewer_has_no_foreign_solutions");
    case "channel_not_isolated":
      return t("peerReview.invalid.channel_not_isolated");
    case "missing_judge":
      return t("peerReview.invalid.missing_judge");
    default:
      return "";
  }
}

function formatDuplicateModelGroups(
  groups: Array<{ model: string; botNames: string[] }>,
): string {
  return groups
    .map((g) => `${g.botNames.join(" / ")} → ${g.model}`)
    .join("; ");
}

function formatPlanLabelList(labels: ReadonlyArray<string>): string {
  return labels.map((l) => formatPlanTitle(l, locale.value)).join(", ");
}

function handlePrepareStage1(): void {
  const st = store.peerReviewModalState;
  if (!st) return;
  const selections = selectedMessageIds.value.map((mid) => ({
    messageId: mid,
    selectedVersionId: selectedVersionByMsgId[mid] || undefined,
    excerptLimitChars: (excerptLimitByMsgId[mid] || 0) > 0 ? excerptLimitByMsgId[mid] : null,
    allowExcludedForSingleReview: Boolean(scopedExcludedByMsgId[mid]),
  }));
  store.preparePeerReviewStage1({
    chatId: st.chatId,
    triggerMessageId: st.triggerMessageId,
    triggerUserText: st.triggerUserText,
    includeTriggerPrompt: includeTriggerPrompt.value,
    selections,
    reviewerBotIds: [...selectedReviewerIds.value],
    judgeBotId: selectedJudgeId.value,
    criteria: selectedCriteria.value,
    customCriteriaText: customCriteriaText.value,
    shuffleOrder: shuffleOrder.value,
  });
}

function handleFallbackToQuickJudge(): void {
  const st = store.peerReviewModalState;
  if (!st) return;
  const payload = {
    chatId: st.chatId,
    triggerUserText: st.triggerUserText,
    replies: st.replies,
  };
  store.closePeerReviewModal();
  store.openJudgeModal(payload);
}

function handleBackdropClose(): void {
  if (store.runningPeerReview || store.runningPeerReviewJudgeMsgId) return;
  if (store.pendingPeerReviewStage2) {
    void store.skipPeerReviewStage2Judge();
    return;
  }
  store.closePeerReviewModal();
}
</script>

<template>
  <div
    v-if="activeModalVisible"
    class="mf-modal-backdrop mf-modal-backdrop-confirm"
    data-testid="peer-review-modal"
    @click.self="handleBackdropClose"
  >
    <div class="mf-modal mf-peer-review-modal">
      <!-- Stage 2: Verify Newly Generated Critiques Before Sending to Chief Judge -->
      <template v-if="store.pendingPeerReviewStage2">
        <div class="mf-modal-header">
          <strong>{{ t("peerReview.stage2ConfirmTitle") }}</strong>
          <button
            type="button"
            class="mf-icon-btn"
            :disabled="Boolean(store.runningPeerReviewJudgeMsgId)"
            @click="void store.skipPeerReviewStage2Judge()"
          >
            ✕
          </button>
        </div>

        <div class="mf-modal-body">
          <div
            v-if="store.pendingPeerReviewStage2.plan.shareGroupContextIsOff"
            class="mf-danger-confirm-box"
            data-testid="peer-review-unshared-warn"
          >
            {{ t("peerReview.unsharedSingleUseWarn") }}
          </div>

          <p class="mf-muted" style="margin: 0">
            {{
              t("peerReview.stage2Intro", {
                completed: store.pendingPeerReviewStage2.plan.completedCritiques.length,
                absent: store.pendingPeerReviewStage2.plan.absentCritiques.length,
                judge: store.pendingPeerReviewStage2.plan.judgeBot?.name || "",
              })
            }}
          </p>

          <div
            v-if="store.pendingPeerReviewStage2.plan.judgeBot"
            class="mf-ext-bot-item"
          >
            <div class="mf-ext-bot-head">
              <BotAvatar :bot-id="store.pendingPeerReviewStage2.plan.judgeBot.id" />
              <strong>{{ store.pendingPeerReviewStage2.plan.judgeBot.name }}</strong>
              <span class="mf-pill-subtle">
                {{ store.pendingPeerReviewStage2.plan.judgeEffectiveModelLabel }}
              </span>
              <span class="mf-pill-subtle">{{ t("peerReview.isolationBadge") }}</span>
            </div>
            <div class="mf-muted" style="font-size: 12px; margin-top: 4px">
              {{
                t("peerReview.targetTokenMetrics", {
                  tokens: store.pendingPeerReviewStage2.plan.estimatedInputTokens,
                  bytes: formatBytes(store.pendingPeerReviewStage2.plan.promptBytes),
                })
              }}
            </div>
          </div>

          <div class="mf-peer-review-confirm-list">
            <div
              v-for="crit in store.pendingPeerReviewStage2.plan.completedCritiques"
              :key="`s2_ok_${crit.slotLabel}`"
              class="mf-peer-review-confirm-row"
            >
              <span>
                ✅
                {{
                  t("peerReview.stage2CritiqueItem", {
                    slot: crit.slotLabel,
                    plans: formatPlanLabelList(crit.assignedLabels),
                    chars: crit.text.length,
                  })
                }}
              </span>
            </div>
            <div
              v-for="abs in store.pendingPeerReviewStage2.plan.absentCritiques"
              :key="`s2_abs_${abs.slotLabel}`"
              class="mf-peer-review-confirm-row is-absent"
            >
              <span>
                ⚠️
                {{
                  t("peerReview.stage2AbsentItem", {
                    slot: abs.slotLabel,
                    plans: formatPlanLabelList(abs.assignedLabels),
                    reason:
                      abs.status === "timeout"
                        ? t("peerReview.absentTimeout")
                        : t("peerReview.absentFailed"),
                  })
                }}
              </span>
            </div>
          </div>
        </div>

        <div class="mf-modal-footer">
          <button
            type="button"
            class="mf-btn"
            :disabled="Boolean(store.runningPeerReviewJudgeMsgId)"
            @click="void store.skipPeerReviewStage2Judge()"
          >
            {{ t("peerReview.skipStage2Btn") }}
          </button>
          <button
            type="button"
            class="mf-btn primary"
            data-testid="peer-review-confirm-stage2-btn"
            :disabled="Boolean(store.runningPeerReviewJudgeMsgId)"
            @click="void store.confirmPeerReviewStage2Judge()"
          >
            {{
              store.runningPeerReviewJudgeMsgId
                ? t("common.loading")
                : t("peerReview.confirmStage2Btn")
            }}
          </button>
        </div>
      </template>

      <!-- Stage 1: Per-Target Scoped Outbound Confirmation -->
      <template v-else-if="store.pendingPeerReviewStage1">
        <div class="mf-modal-header">
          <strong>{{ t("peerReview.stage1ConfirmTitle") }}</strong>
          <button
            type="button"
            class="mf-icon-btn"
            :disabled="store.runningPeerReview"
            @click="store.closePeerReviewModal()"
          >
            ✕
          </button>
        </div>

        <div class="mf-modal-body">
          <div
            v-if="store.pendingPeerReviewStage1.plan.shareGroupContextIsOff"
            class="mf-danger-confirm-box"
            data-testid="peer-review-unshared-warn"
          >
            {{ t("peerReview.unsharedSingleUseWarn") }}
          </div>

          <div
            v-if="store.pendingPeerReviewStage1.plan.hadScopedExcludedInput"
            class="mf-ops-hint-box"
          >
            {{ t("peerReview.scopedExcludedConfirmNote") }}
          </div>

          <div class="mf-ops-hint-box">
            <div>{{ t("peerReview.anonymityNotice") }}</div>
            <div style="margin-top: 6px; font-weight: 600">
              {{
                t("peerReview.diversitySummary", {
                  models: store.pendingPeerReviewStage1.plan.diversity.distinctModelCount,
                  providers: store.pendingPeerReviewStage1.plan.diversity.distinctProviderCount,
                  total: store.pendingPeerReviewStage1.plan.diversity.participantCount,
                })
              }}
            </div>
            <div
              v-if="store.pendingPeerReviewStage1.plan.diversity.hasSharedModel"
              style="margin-top: 4px; color: var(--warning-text)"
              data-testid="peer-review-shared-model-warn"
            >
              {{
                t("peerReview.sharedModelWarn", {
                  groups: formatDuplicateModelGroups(
                    store.pendingPeerReviewStage1.plan.diversity.duplicateGroups,
                  ),
                })
              }}
            </div>
          </div>

          <div class="mf-ext-bot-list">
            <div
              v-for="asg in store.pendingPeerReviewStage1.plan.assignments"
              :key="`pr_asg_${asg.slotLabel}_${asg.reviewer.id}`"
              class="mf-ext-bot-item"
            >
              <div class="mf-ext-bot-head">
                <span class="mf-target-order">{{ asg.slotLabel }}</span>
                <BotAvatar :bot-id="asg.reviewer.id" />
                <strong>{{ asg.reviewer.name }}</strong>
                <span class="mf-pill-subtle">{{ asg.effectiveModelLabel }}</span>
                <span class="mf-pill-subtle">{{ t("peerReview.isolationBadge") }}</span>
              </div>
              <div class="mf-muted" style="font-size: 12px; margin-top: 4px">
                {{
                  t("peerReview.targetReceivesPlans", {
                    plans: formatPlanLabelList(asg.assignedLabels),
                  })
                }}
                <template v-if="asg.excludedOwnLabels.length > 0">
                  ·
                  {{
                    t("peerReview.targetExcludesSelf", {
                      plans: formatPlanLabelList(asg.excludedOwnLabels),
                    })
                  }}
                </template>
              </div>
              <div class="mf-muted" style="font-size: 11px; margin-top: 2px">
                {{
                  t("peerReview.targetTokenMetrics", {
                    tokens: asg.estimatedInputTokens,
                    bytes: formatBytes(asg.promptBytes),
                  })
                }}
              </div>
            </div>
          </div>

          <div
            v-if="store.pendingPeerReviewStage1.plan.judgeBot"
            class="mf-muted"
            style="font-size: 12px"
          >
            {{
              t("peerReview.stage2DeferredNote", {
                judge: store.pendingPeerReviewStage1.plan.judgeBot.name,
              })
            }}
          </div>

          <div class="mf-peer-review-budget-box">
            <div>
              <strong>
                {{
                  t("peerReview.planSummaryCalls", {
                    reviewCalls: store.pendingPeerReviewStage1.plan.expectedReviewCalls,
                    judgeCalls: store.pendingPeerReviewStage1.plan.expectedJudgeCalls,
                    totalCalls: store.pendingPeerReviewStage1.plan.totalExpectedCalls,
                  })
                }}
              </strong>
            </div>
            <div class="mf-muted" style="font-size: 12px">
              {{
                t("peerReview.planSummaryTokens", {
                  solutionTokens: store.pendingPeerReviewStage1.plan.cumulativeSolutionInputTokens,
                  totalTokens: store.pendingPeerReviewStage1.plan.totalEstimatedInputTokens,
                  budgetTokens: store.pendingPeerReviewStage1.plan.budgetLimitTokens,
                })
              }}
            </div>
          </div>
        </div>

        <div class="mf-modal-footer">
          <button
            type="button"
            class="mf-btn"
            :disabled="store.runningPeerReview"
            @click="store.cancelPendingPeerReviewStage1()"
          >
            {{ t("peerReview.backToEditBtn") }}
          </button>
          <button
            type="button"
            class="mf-btn primary"
            data-testid="peer-review-confirm-stage1-btn"
            :disabled="store.runningPeerReview"
            @click="void store.confirmPeerReviewStage1()"
          >
            {{
              store.runningPeerReview
                ? t("common.loading")
                : t("peerReview.confirmStage1Btn")
            }}
          </button>
        </div>
      </template>

      <!-- Setup View -->
      <template v-else-if="store.peerReviewModalState?.open">
        <div class="mf-modal-header">
          <strong>{{ t("peerReview.modalTitle") }}</strong>
          <button type="button" class="mf-icon-btn" @click="store.closePeerReviewModal()">
            ✕
          </button>
        </div>

        <div class="mf-modal-body">
          <div class="mf-ops-hint-box">
            {{ t("peerReview.anonymityNotice") }}
          </div>

          <!-- 1. Candidate Plans -->
          <div class="mf-field">
            <label>{{ t("peerReview.sectionSolutions") }}</label>
            <div class="mf-peer-review-cand-list">
              <div
                v-for="cand in candidates"
                :key="cand.messageId"
                class="mf-peer-review-cand-row"
              >
                <div class="mf-peer-review-cand-top">
                  <label class="mf-checkbox-line" style="margin: 0; flex: 1">
                    <input
                      type="checkbox"
                      :checked="isCandidateChecked(cand.messageId, cand.isExcludedFromContext)"
                      @change="toggleCandidate(cand.messageId, cand.isExcludedFromContext)"
                    />
                    <strong>{{ cand.authorName }}</strong>
                    <span v-if="cand.modelLabel" class="mf-pill-subtle">
                      {{ cand.modelLabel }}
                    </span>
                    <span
                      v-if="cand.isExcludedFromContext"
                      class="mf-pill-subtle mf-pill-warn"
                    >
                      {{
                        isCandidateChecked(cand.messageId, true)
                          ? t("peerReview.scopedOverrideLabel")
                          : t("peerReview.excludedDefaultBadge")
                      }}
                    </span>
                  </label>

                  <div class="mf-peer-review-cand-controls">
                    <select
                      v-if="cand.versions.length > 1"
                      v-model="selectedVersionByMsgId[cand.messageId]"
                      class="mf-input mf-peer-review-mini-select"
                    >
                      <option
                        v-for="ver in cand.versions"
                        :key="ver.versionId"
                        :value="ver.versionId"
                      >
                        v{{ ver.versionIndex }}
                        {{
                          ver.versionId === cand.activeVersionId
                            ? `(${t("peerReview.versionActiveTag")})`
                            : ""
                        }}
                      </option>
                    </select>

                    <select
                      v-model.number="excerptLimitByMsgId[cand.messageId]"
                      class="mf-input mf-peer-review-mini-select"
                    >
                      <option :value="0">
                        {{
                          t("peerReview.excerptFull", {
                            chars:
                              cand.versions.find(
                                (v) => v.versionId === selectedVersionByMsgId[cand.messageId],
                              )?.charCount ?? cand.versions[0]?.charCount ?? 0,
                          })
                        }}
                      </option>
                      <option :value="4000">{{ t("peerReview.excerpt4000") }}</option>
                      <option :value="2000">{{ t("peerReview.excerpt2000") }}</option>
                      <option :value="1000">{{ t("peerReview.excerpt1000") }}</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>

            <div class="mf-peer-review-toggles">
              <label class="mf-checkbox-line">
                <input v-model="shuffleOrder" type="checkbox" />
                <span>{{ t("peerReview.shuffleLabel") }}</span>
              </label>
              <label class="mf-checkbox-line">
                <input v-model="includeTriggerPrompt" type="checkbox" />
                <span>{{ t("peerReview.includePromptLabel") }}</span>
              </label>
            </div>
          </div>

          <!-- 2. Review Criteria -->
          <div class="mf-field">
            <label>{{ t("peerReview.sectionCriteria") }}</label>
            <div class="mf-peer-review-criteria-pills">
              <button
                v-for="crit in CRITERIA_OPTIONS"
                :key="crit.id"
                type="button"
                class="mf-mini-btn"
                :class="{ primary: selectedCriteria === crit.id }"
                @click="selectedCriteria = crit.id"
              >
                {{ t(crit.labelKey) }}
              </button>
            </div>
            <input
              v-if="selectedCriteria === 'custom'"
              v-model="customCriteriaText"
              type="text"
              class="mf-input"
              style="margin-top: 6px"
              :placeholder="t('peerReview.customCriteriaPlaceholder')"
            />
          </div>

          <!-- 3. Reviewers & Chief Judge -->
          <div class="mf-field">
            <label>{{ t("peerReview.sectionParticipants") }}</label>
            <div class="mf-muted" style="font-size: 12px; margin-bottom: 4px">
              {{ t("peerReview.reviewersLabel") }}
            </div>
            <div class="mf-peer-review-reviewer-grid">
              <label
                v-for="entry in availableModelsForChat"
                :key="entry.bot.id"
                class="mf-peer-review-reviewer-chip"
                :class="{
                  selected: selectedReviewerIds.includes(entry.bot.id),
                  disabled: !entry.isolatedOk,
                }"
                :title="!entry.isolatedOk ? entry.blockedDetail : undefined"
              >
                <input
                  type="checkbox"
                  :checked="selectedReviewerIds.includes(entry.bot.id)"
                  :disabled="!entry.isolatedOk"
                  @change="toggleReviewer(entry.bot.id)"
                />
                <span>{{ entry.bot.avatar }} {{ entry.bot.name }}</span>
                <span
                  v-if="!entry.isolatedOk"
                  class="mf-pill-subtle mf-pill-warn"
                  :title="entry.blockedDetail"
                >
                  {{ entry.blockedTag }}
                </span>
              </label>
            </div>

            <div
              v-if="blockedModelsForChat.length > 0"
              class="mf-ops-hint-box"
              style="margin-top: 8px; font-size: 12px"
              data-testid="peer-review-blocked-guide"
            >
              <div style="font-weight: 600; margin-bottom: 4px">
                {{ t("peerReview.blockedGuideTitle") }}
              </div>
              <div
                v-for="bEntry in blockedModelsForChat"
                :key="`blk_guide_${bEntry.bot.id}`"
                class="mf-muted"
                style="margin-top: 2px"
              >
                • <strong>{{ bEntry.bot.name }}</strong>: {{ bEntry.blockedDetail }}
              </div>
              <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px">
                <button
                  v-if="blockedModelsForChat.some((x) => x.reason === 'offline')"
                  type="button"
                  class="mf-mini-btn"
                  data-testid="peer-review-recheck-btn"
                  @click="void store.syncAllConnections()"
                >
                  {{ t("peerReview.recheckConnectionsBtn") }}
                </button>
                <button
                  type="button"
                  class="mf-mini-btn"
                  data-testid="peer-review-open-settings-btn"
                  @click="openEngineSettingsForBlocked()"
                >
                  {{ t("peerReview.openEngineSettingsBtn") }}
                </button>
              </div>
            </div>

            <div style="margin-top: 10px">
              <div class="mf-muted" style="font-size: 12px; margin-bottom: 4px">
                {{ t("peerReview.judgeLabel") }}
              </div>
              <select v-model="selectedJudgeId" class="mf-select">
                <option
                  v-for="entry in availableModelsForChat"
                  :key="`judge_${entry.bot.id}`"
                  :value="entry.bot.id"
                  :disabled="!entry.isolatedOk"
                >
                  {{ entry.bot.avatar }} {{ entry.bot.name }} ({{
                    entry.bot.api?.model || entry.bot.api?.provider
                  }}){{ !entry.isolatedOk ? ` — ${entry.blockedTag}` : "" }}
                </option>
              </select>
            </div>
          </div>

          <!-- 4. Live Dispatch Summary & Validation -->
          <div v-if="previewPlan" class="mf-peer-review-budget-box">
            <div>
              <strong>
                {{
                  t("peerReview.planSummaryCalls", {
                    reviewCalls: previewPlan.expectedReviewCalls,
                    judgeCalls: previewPlan.expectedJudgeCalls,
                    totalCalls: previewPlan.totalExpectedCalls,
                  })
                }}
              </strong>
            </div>
            <div class="mf-muted" style="font-size: 12px; margin-top: 2px">
              {{
                t("peerReview.planSummaryTokens", {
                  solutionTokens: previewPlan.cumulativeSolutionInputTokens,
                  totalTokens: previewPlan.totalEstimatedInputTokens,
                  budgetTokens: previewPlan.budgetLimitTokens,
                })
              }}
            </div>
            <div
              v-if="
                previewPlan.frozenSolutions.some(
                  (s) => (s.ref.selfIdHints?.length ?? 0) > 0,
                )
              "
              class="mf-muted"
              style="font-size: 11.5px; margin-top: 4px; color: var(--warning-text)"
            >
              <span
                v-for="sol in previewPlan.frozenSolutions.filter(
                  (s) => (s.ref.selfIdHints?.length ?? 0) > 0,
                )"
                :key="`hint_${sol.ref.label}`"
                style="margin-right: 8px"
              >
                [{{ formatPlanTitle(sol.ref.label, locale) }}]
                {{
                  t("peerReview.selfIdHintBadge", {
                    hints: (sol.ref.selfIdHints || []).join(", "),
                  })
                }}
              </span>
            </div>
            <div
              v-if="previewPlan.overBudget"
              style="font-size: 12px; margin-top: 4px; color: var(--warning-text)"
            >
              {{ t("peerReview.overBudgetWarn") }}
            </div>
            <div
              v-if="!previewPlan.canRunCrossReview"
              style="font-size: 12px; margin-top: 6px; color: var(--danger-text, #dc2626)"
            >
              {{ invalidPlanMessage(previewPlan.invalidCode) }}
            </div>
          </div>
        </div>

        <div class="mf-modal-footer">
          <button
            v-if="previewPlan?.fallbackToQuickJudge"
            type="button"
            class="mf-btn"
            @click="handleFallbackToQuickJudge"
          >
            {{ t("peerReview.fallbackQuickJudgeBtn") }}
          </button>
          <div class="mf-spacer" />
          <button type="button" class="mf-btn" @click="store.closePeerReviewModal()">
            {{ t("common.cancel") }}
          </button>
          <button
            type="button"
            class="mf-btn primary"
            data-testid="peer-review-next-btn"
            :disabled="!previewPlan?.canRunCrossReview"
            @click="handlePrepareStage1"
          >
            {{ t("peerReview.nextConfirmBtn") }}
          </button>
        </div>
      </template>
    </div>
  </div>
</template>
