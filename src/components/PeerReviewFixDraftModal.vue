<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import { useI18n } from "@/i18n";
import { displayBotModeLabel, displayBotModelLabel, isDirect } from "@/services/apiChat";
import {
  buildPeerReviewFixDraft,
  extractPeerReviewFixItems,
  formatPlanTitle,
  pickDefaultBaseSolutionLabel,
  pickDefaultFixTargetBotId,
  resolvePeerReviewSolutionLink,
  type PeerReviewFixSelectableItem,
} from "@/services/peerReview";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig } from "@/types/workbench";

const store = useWorkbenchStore();
const { t, locale } = useI18n();

const activeSession = computed(() => {
  const msgId = store.peerReviewFixDraftModalMsgId;
  if (!msgId) return null;
  return store.peerReviewsByMessageId[msgId] || null;
});

const availableModels = computed<BotConfig[]>(() => {
  const session = activeSession.value;
  if (!session) return [];
  return store.getAvailableModelsForChat(session.chatId);
});

const allSelectableItems = computed<PeerReviewFixSelectableItem[]>(() => {
  const session = activeSession.value;
  if (!session) return [];
  return extractPeerReviewFixItems(session, locale.value);
});

const verdictItems = computed(() =>
  allSelectableItems.value.filter((item) => item.kind === "verdict_issue"),
);

const critiqueGroups = computed(() => {
  const session = activeSession.value;
  if (!session) return [];
  const itemsBySlot = new Map<string, PeerReviewFixSelectableItem[]>();
  for (const item of allSelectableItems.value) {
    if (item.kind === "verdict_issue" || !item.slotLabel) continue;
    const list = itemsBySlot.get(item.slotLabel) || [];
    list.push(item);
    itemsBySlot.set(item.slotLabel, list);
  }
  return session.critiques
    .filter((c) => c.status === "completed" && itemsBySlot.has(c.slotLabel))
    .map((crit) => ({
      crit,
      items: itemsBySlot.get(crit.slotLabel) || [],
    }));
});

const selectedTargetModelId = ref("");
const selectedBasePlanLabel = ref<string>("");
const selectedItemIds = ref<string[]>([]);
const includeOriginalQuestion = ref(true);
const userExtraNote = ref("");
const submitting = ref(false);

watch(
  () => store.peerReviewFixDraftModalMsgId,
  (msgId) => {
    if (!msgId) return;
    const session = store.peerReviewsByMessageId[msgId];
    if (!session) return;
    let adoptedMsgId: string | null = null;
    for (const sol of session.solutions) {
      const adoption = store.getTurnAdoptionForMessage(session.chatId, sol.messageId);
      if (adoption.status === "adopted" && adoption.adoptedMessageId === sol.messageId) {
        adoptedMsgId = sol.messageId;
        break;
      }
    }
    const defaultBase = pickDefaultBaseSolutionLabel(session, adoptedMsgId);
    selectedBasePlanLabel.value = defaultBase || "";
    selectedTargetModelId.value = pickDefaultFixTargetBotId({
      session,
      availableBots: availableModels.value,
      baseSolutionLabel: defaultBase,
    });
    const extracted = extractPeerReviewFixItems(session, locale.value);
    selectedItemIds.value = extracted.filter((i) => i.defaultSelected).map((i) => i.id);
    includeOriginalQuestion.value = Boolean(session.triggerQuestionExcerpt?.trim());
    userExtraNote.value = "";
  },
  { immediate: true },
);

const selectedTargetModel = computed<BotConfig | null>(
  () => availableModels.value.find((m) => m.id === selectedTargetModelId.value) || null,
);

const targetIsWritableBuild = computed(() =>
  Boolean(
    selectedTargetModel.value?.api &&
      isDirect(selectedTargetModel.value.api.provider) &&
      selectedTargetModel.value.api.directMode === "build",
  ),
);

const existingComposerText = computed(() => {
  const session = activeSession.value;
  if (!session) return "";
  return store.getChatDraftText(session.chatId);
});

const selectedVerdictCount = computed(
  () => verdictItems.value.filter((i) => selectedItemIds.value.includes(i.id)).length,
);

const totalCritiqueItemCount = computed(() =>
  critiqueGroups.value.reduce((acc, g) => acc + g.items.length, 0),
);

const selectedCritiqueCount = computed(() =>
  critiqueGroups.value.reduce(
    (acc, g) => acc + g.items.filter((i) => selectedItemIds.value.includes(i.id)).length,
    0,
  ),
);

const liveDraftPreview = computed(() => {
  const session = activeSession.value;
  const target = selectedTargetModel.value;
  if (!session || !target) return "";
  const idSet = new Set(selectedItemIds.value);
  const chosen = allSelectableItems.value.filter((i) => idSet.has(i.id));
  if (chosen.length === 0) return "";
  return buildPeerReviewFixDraft({
    session,
    targetBot: target,
    selectedItems: chosen,
    baseSolutionLabel: selectedBasePlanLabel.value || null,
    chatMessages: store.activeMessages,
    includeOriginalQuestion: includeOriginalQuestion.value,
    userExtraNote: userExtraNote.value,
    isGroupChat: !store.isChatPrivate(session.chatId),
    existingComposerText: existingComposerText.value,
    locale: locale.value,
  });
});

function isItemChecked(id: string): boolean {
  return selectedItemIds.value.includes(id);
}

function toggleItem(id: string): void {
  const idx = selectedItemIds.value.indexOf(id);
  if (idx >= 0) {
    selectedItemIds.value.splice(idx, 1);
  } else {
    selectedItemIds.value.push(id);
  }
}

function isReviewerGroupAllSelected(items: PeerReviewFixSelectableItem[]): boolean {
  return items.length > 0 && items.every((i) => selectedItemIds.value.includes(i.id));
}

function toggleReviewerGroup(items: PeerReviewFixSelectableItem[]): void {
  const allSelected = isReviewerGroupAllSelected(items);
  const groupIds = new Set(items.map((i) => i.id));
  if (allSelected) {
    selectedItemIds.value = selectedItemIds.value.filter((id) => !groupIds.has(id));
  } else {
    const merged = new Set(selectedItemIds.value);
    for (const id of groupIds) merged.add(id);
    selectedItemIds.value = Array.from(merged);
  }
}

function selectAllActionable(): void {
  const actionable = allSelectableItems.value
    .filter((i) => i.defaultSelected)
    .map((i) => i.id);
  selectedItemIds.value =
    actionable.length > 0 ? actionable : allSelectableItems.value.map((i) => i.id);
}

function clearSelection(): void {
  selectedItemIds.value = [];
}

function isPlanBroken(label: string): boolean {
  const session = activeSession.value;
  if (!session) return false;
  const sol = session.solutions.find((s) => s.label === label);
  if (!sol) return false;
  return resolvePeerReviewSolutionLink(sol, store.activeMessages).status !== "ok";
}

async function handleInsertDraft(): Promise<void> {
  const session = activeSession.value;
  if (!session || submitting.value) return;
  submitting.value = true;
  try {
    await store.applyPeerReviewFixDraft({
      reviewMessageId: session.reviewMessageId,
      targetBotId: selectedTargetModelId.value,
      selectedItemIds: [...selectedItemIds.value],
      baseSolutionLabel: selectedBasePlanLabel.value || null,
      includeOriginalQuestion: includeOriginalQuestion.value,
      userExtraNote: userExtraNote.value,
    });
  } finally {
    submitting.value = false;
  }
}

function handleKeydown(ev: KeyboardEvent): void {
  if (ev.key === "Escape" && activeSession.value) {
    store.closePeerReviewFixDraftModal();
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
  <div
    v-if="activeSession"
    class="mf-modal-backdrop"
    role="dialog"
    aria-modal="true"
    data-testid="peer-review-fix-draft-modal"
    @click.self="store.closePeerReviewFixDraftModal()"
  >
    <div class="mf-modal mf-modal-wide mf-fix-draft-modal">
      <div class="mf-modal-header">
        <div>
          <h3>🛠️ {{ t("peerReview.fixDraft.title") }}</h3>
          <div class="mf-muted" style="font-size: 12px; margin-top: 2px">
            {{ t("peerReview.fixDraft.subtitle") }}
          </div>
        </div>
        <button
          type="button"
          class="mf-icon-btn"
          :title="t('common.close')"
          @click="store.closePeerReviewFixDraftModal()"
        >
          ✕
        </button>
      </div>

      <div class="mf-modal-body mf-fix-draft-body">
        <!-- Existing Composer Input Preservation Notice -->
        <div
          v-if="existingComposerText.trim().length > 0"
          class="mf-fix-draft-preserve-banner"
          data-testid="fix-draft-preserve-banner"
        >
          {{
            t("peerReview.fixDraft.preserveExistingBanner", {
              chars: existingComposerText.trim().length,
            })
          }}
        </div>

        <!-- Target Model & Baseline Plan Row -->
        <div class="mf-fix-draft-top-grid">
          <div class="mf-field">
            <label class="mf-label">{{ t("peerReview.fixDraft.targetModelLabel") }}</label>
            <div class="mf-fix-draft-model-chips">
              <button
                v-for="mdl in availableModels"
                :key="mdl.id"
                type="button"
                class="mf-fix-draft-model-chip"
                :class="{ active: selectedTargetModelId === mdl.id }"
                :data-testid="`fix-draft-target-${mdl.id}`"
                @click="selectedTargetModelId = mdl.id"
              >
                <BotAvatar :bot-id="mdl.id" />
                <span>{{ mdl.name }}</span>
                <span v-if="mdl.api" class="mf-pill-subtle">
                  {{ displayBotModeLabel(mdl.api, locale) }} ·
                  {{ displayBotModelLabel(mdl.api, locale) }}
                </span>
              </button>
            </div>
            <div class="mf-muted" style="font-size: 11.5px; margin-top: 4px">
              {{
                targetIsWritableBuild
                  ? t("peerReview.fixDraft.targetIsBuildHint")
                  : t("peerReview.fixDraft.noWritableAutoGrant")
              }}
            </div>
          </div>

          <div class="mf-field">
            <label class="mf-label">{{ t("peerReview.fixDraft.basePlanLabel") }}</label>
            <select
              v-model="selectedBasePlanLabel"
              class="mf-input"
              data-testid="fix-draft-base-plan-select"
            >
              <option value="">{{ t("peerReview.fixDraft.basePlanNone") }}</option>
              <option
                v-for="sol in activeSession.solutions"
                :key="sol.label"
                :value="sol.label"
              >
                {{ formatPlanTitle(sol.label, locale) }} → {{ sol.authorName }} (v{{ sol.versionIndex }}){{
                  isPlanBroken(sol.label) ? ` · ${t("peerReview.sourceDeletedTag")}` : ""
                }}
              </option>
            </select>

            <label
              v-if="activeSession.triggerQuestionExcerpt?.trim()"
              class="mf-fix-draft-inline-check"
            >
              <input v-model="includeOriginalQuestion" type="checkbox" />
              <span>{{ t("peerReview.fixDraft.includeQuestionToggle") }}</span>
            </label>
          </div>
        </div>

        <!-- Quick Selection Toolbar -->
        <div class="mf-fix-draft-toolbar">
          <button type="button" class="mf-mini-btn" @click="selectAllActionable">
            {{ t("peerReview.fixDraft.selectAllBtn") }}
          </button>
          <button type="button" class="mf-mini-btn" @click="clearSelection">
            {{ t("peerReview.fixDraft.clearAllBtn") }}
          </button>
        </div>

        <!-- Verdict Issues Checklist -->
        <div v-if="verdictItems.length > 0" class="mf-fix-draft-section">
          <div class="mf-fix-draft-section-head">
            {{
              t("peerReview.fixDraft.verdictSectionTitle", {
                selected: selectedVerdictCount,
                total: verdictItems.length,
              })
            }}
          </div>
          <div class="mf-fix-draft-items-list">
            <label
              v-for="item in verdictItems"
              :key="item.id"
              class="mf-fix-draft-item-row"
              :class="{ checked: isItemChecked(item.id) }"
            >
              <input
                type="checkbox"
                :checked="isItemChecked(item.id)"
                @change="toggleItem(item.id)"
              />
              <div class="mf-fix-draft-item-body">
                <span class="mf-fix-draft-source-tag">{{ item.sourceBadge }}</span>
                <span class="mf-fix-draft-item-text">{{ item.text }}</span>
              </div>
            </label>
          </div>
        </div>

        <!-- Per-Reviewer Critiques Checklist -->
        <div v-if="critiqueGroups.length > 0" class="mf-fix-draft-section">
          <div class="mf-fix-draft-section-head">
            {{
              t("peerReview.fixDraft.critiquesSectionTitle", {
                selected: selectedCritiqueCount,
                total: totalCritiqueItemCount,
              })
            }}
          </div>
          <div class="mf-fix-draft-reviewer-groups">
            <div
              v-for="grp in critiqueGroups"
              :key="grp.crit.slotLabel"
              class="mf-fix-draft-reviewer-card"
            >
              <label class="mf-fix-draft-reviewer-head">
                <input
                  type="checkbox"
                  :checked="isReviewerGroupAllSelected(grp.items)"
                  @change="toggleReviewerGroup(grp.items)"
                />
                <strong>
                  {{ t("peerReview.reviewerSlotBadge", { slot: grp.crit.slotLabel }) }} ·
                  {{ grp.crit.reviewerName }}
                </strong>
                <span class="mf-muted" style="font-size: 11.5px">
                  {{
                    t("peerReview.critiqueReviewedScope", {
                      plans: grp.crit.assignedLabels
                        .map((l) => formatPlanTitle(l, locale))
                        .join(", "),
                    })
                  }}
                </span>
              </label>
              <div class="mf-fix-draft-items-list">
                <label
                  v-for="item in grp.items"
                  :key="item.id"
                  class="mf-fix-draft-item-row"
                  :class="{ checked: isItemChecked(item.id) }"
                >
                  <input
                    type="checkbox"
                    :checked="isItemChecked(item.id)"
                    @change="toggleItem(item.id)"
                  />
                  <div class="mf-fix-draft-item-body">
                    <span v-if="item.sectionHeading" class="mf-fix-draft-source-tag">
                      {{ item.sectionHeading }}
                    </span>
                    <span class="mf-fix-draft-item-text">{{ item.text }}</span>
                  </div>
                </label>
              </div>
            </div>
          </div>
        </div>

        <!-- Optional Extra User Constraints -->
        <div class="mf-field">
          <label class="mf-label">{{ t("peerReview.fixDraft.extraNoteLabel") }}</label>
          <input
            v-model="userExtraNote"
            type="text"
            class="mf-input"
            :placeholder="t('peerReview.fixDraft.extraNotePlaceholder')"
          />
        </div>

        <!-- Live Generated Draft Preview -->
        <div class="mf-field">
          <label class="mf-label">{{ t("peerReview.fixDraft.previewLabel") }}</label>
          <pre
            v-if="liveDraftPreview"
            class="mf-fix-draft-preview-box"
            data-testid="fix-draft-preview-box"
          >{{ liveDraftPreview }}</pre>
          <div v-else class="mf-muted" style="font-size: 12px">
            {{ t("peerReview.fixDraft.emptySelectionHint") }}
          </div>
        </div>
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button
          type="button"
          class="mf-btn"
          @click="store.closePeerReviewFixDraftModal()"
        >
          {{ t("common.cancel") }}
        </button>
        <button
          type="button"
          class="mf-btn primary"
          data-testid="apply-peer-review-fix-draft-btn"
          :disabled="submitting || selectedItemIds.length === 0 || !selectedTargetModelId"
          @click="void handleInsertDraft()"
        >
          {{ t("peerReview.fixDraft.insertBtn") }}
        </button>
      </div>
    </div>
  </div>
</template>
