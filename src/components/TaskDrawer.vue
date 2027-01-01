<script setup lang="ts">
import { computed, reactive } from "vue";
import { useI18n } from "@/i18n";
import {
  formatPidInspectionText,
  formatTaskKindLabelText,
  formatTaskRwModeBadgeText,
  formatTaskStatusBadgeText,
  formatWriteEvidenceText,
} from "@/i18n/taskTexts";
import { useWorkbenchStore } from "@/stores/workbench";
import type {
  SharedApprovalItem,
  WorkbenchTaskItem,
  WriteTaskRecord,
} from "@/types/workbench";
import { formatTime } from "@/utils/id";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: "close"): void }>();

const store = useWorkbenchStore();
const { t, locale } = useI18n();

const confirmedUnlockByAttempt = reactive<Record<string, boolean>>({});
const rememberBasicByApproval = reactive<Record<string, boolean>>({});
const skipWriteByApproval = reactive<Record<string, boolean>>({});
const skipCrossQuoteByApproval = reactive<Record<string, boolean>>({});
const busyActionByKey = reactive<Record<string, boolean>>({});

const writeRecordByAttemptId = computed(() => {
  const map = new Map<string, WriteTaskRecord>();
  for (const rec of store.writeTaskRecords) {
    map.set(rec.attemptId, rec);
  }
  return map;
});

const approvalById = computed(() => {
  const map = new Map<string, SharedApprovalItem>();
  for (const app of store.sharedApprovalItems) {
    map.set(app.approvalId, app);
  }
  return map;
});

function lookupWriteRecord(item: WorkbenchTaskItem): WriteTaskRecord | undefined {
  return item.attemptId ? writeRecordByAttemptId.value.get(item.attemptId) : undefined;
}

function lookupApproval(item: WorkbenchTaskItem): SharedApprovalItem | undefined {
  return item.approvalId ? approvalById.value.get(item.approvalId) : undefined;
}

function statusPillClass(status: WorkbenchTaskItem["status"]): string {
  switch (status) {
    case "unknown":
      return "is-unknown";
    case "pending_approval":
      return "is-approval";
    case "running":
      return "is-running";
    case "queued":
      return "is-queued";
    case "partial_failed":
      return "is-partial";
    case "failed":
      return "is-failed";
  }
}

function canDismissTask(item: WorkbenchTaskItem): boolean {
  return item.status === "partial_failed" || item.status === "failed";
}

async function handleJumpToTopic(chatId: string): Promise<void> {
  if (!chatId) return;
  await store.jumpToTaskOriginTopic(chatId);
}

async function handleInspectAttempt(attemptId?: string): Promise<void> {
  if (!attemptId) return;
  const key = `inspect:${attemptId}`;
  if (busyActionByKey[key]) return;
  busyActionByKey[key] = true;
  try {
    await store.inspectUnverifiedWriteTask(attemptId);
  } finally {
    delete busyActionByKey[key];
  }
}

async function handleResolveUnknown(
  attemptId: string | undefined,
  resolution: "mark_failed_and_unlock" | "mark_cancelled_and_unlock",
): Promise<void> {
  if (!attemptId || !confirmedUnlockByAttempt[attemptId]) return;
  const key = `resolve:${attemptId}`;
  if (busyActionByKey[key]) return;
  busyActionByKey[key] = true;
  try {
    const ok = await store.resolveUnverifiedWriteTask(attemptId, resolution);
    if (ok) {
      delete confirmedUnlockByAttempt[attemptId];
    }
  } finally {
    delete busyActionByKey[key];
  }
}

async function handleApprove(app: SharedApprovalItem): Promise<void> {
  const key = `approve:${app.approvalId}`;
  if (busyActionByKey[key]) return;
  busyActionByKey[key] = true;
  try {
    const remember = Boolean(
      app.canRememberBasicSend && (rememberBasicByApproval[app.approvalId] ?? true),
    );
    const skipWrite = Boolean(
      app.canSkipWriteConfirm && (skipWriteByApproval[app.approvalId] ?? false),
    );
    const skipCrossQuote = Boolean(
      app.canSkipCrossQuoteConfirm && (skipCrossQuoteByApproval[app.approvalId] ?? false),
    );
    await store.approveSharedApproval(app.approvalId, {
      rememberBasicSend: remember,
      skipWriteConfirm: skipWrite,
      skipCrossQuoteConfirm: skipCrossQuote,
    });
    delete rememberBasicByApproval[app.approvalId];
    delete skipWriteByApproval[app.approvalId];
    delete skipCrossQuoteByApproval[app.approvalId];
  } finally {
    delete busyActionByKey[key];
  }
}

function handleReject(app: SharedApprovalItem): void {
  store.rejectSharedApproval(app.approvalId);
  delete rememberBasicByApproval[app.approvalId];
  delete skipWriteByApproval[app.approvalId];
  delete skipCrossQuoteByApproval[app.approvalId];
}
</script>

<template>
  <aside
    v-if="props.open"
    class="mf-search-drawer mf-task-drawer"
    data-testid="active-tasks-drawer"
  >
    <div class="mf-search-header">
      <div class="mf-task-drawer-title-row">
        <strong>{{ t("tasks.drawerTitle") }}</strong>
        <span
          v-if="store.taskBadgeSummary.totalCount > 0"
          class="mf-task-count-pill"
          :class="{ 'has-alert': store.taskBadgeSummary.attentionCount > 0 }"
        >
          {{ store.taskBadgeSummary.totalCount }}
        </span>
      </div>
      <div class="mf-task-drawer-head-actions">
        <button
          type="button"
          class="mf-icon-btn"
          :title="t('tasks.refreshBtnTitle')"
          @click="void store.refreshWriteTaskRecords()"
        >
          ↻
        </button>
        <button
          type="button"
          class="mf-icon-btn"
          :title="t('common.close')"
          @click="emit('close')"
        >
          ✕
        </button>
      </div>
    </div>

    <div class="mf-task-drawer-subnote">
      {{ t("tasks.drawerSubtitle") }}
    </div>

    <div class="mf-search-results mf-task-list">
      <div
        v-if="store.activeWorkbenchTasks.length === 0"
        class="mf-muted mf-search-empty"
        data-testid="task-drawer-empty"
      >
        {{ t("tasks.emptyState") }}
      </div>

      <article
        v-for="item in store.activeWorkbenchTasks"
        :key="item.taskId"
        class="mf-task-card"
        :class="statusPillClass(item.status)"
        :data-testid="`workbench-task-card-${item.status}`"
        :data-task-id="item.taskId"
      >
        <div class="mf-task-card-top">
          <div class="mf-task-badges">
            <span class="mf-task-status-pill" :class="statusPillClass(item.status)">
              {{ formatTaskStatusBadgeText(item.status, locale) }}
            </span>
            <span class="mf-task-kind-pill">
              {{ formatTaskKindLabelText(item.kind, locale) }}
            </span>
            <span
              class="mf-task-rw-pill"
              :class="item.rwMode === 'write' ? 'is-write' : 'is-read'"
            >
              {{ formatTaskRwModeBadgeText(item.rwMode, locale) }}
            </span>
          </div>
          <span class="mf-task-time">{{ formatTime(item.updatedAt) }}</span>
        </div>

        <div class="mf-task-context-row">
          <div class="mf-task-context-titles">
            <span v-if="item.projectName" class="mf-task-project-label">
              {{ item.projectName }} /
            </span>
            <strong class="mf-task-topic-label">
              {{ item.topicTitle || t("tasks.untitledTopic") }}
            </strong>
          </div>
          <button
            v-if="item.chatId"
            type="button"
            class="mf-mini-btn"
            data-testid="task-jump-topic-btn"
            @click="void handleJumpToTopic(item.chatId)"
          >
            {{ t("tasks.jumpToTopicBtn") }}
          </button>
        </div>

        <div class="mf-task-meta-grid">
          <div class="mf-task-meta-line">
            <span class="mf-muted">{{ t("tasks.stepField") }}</span>
            <span>{{ item.stepLabel }}</span>
          </div>
          <div class="mf-task-meta-line">
            <span class="mf-muted">{{ t("tasks.executorsField") }}</span>
            <span>
              {{
                item.executors.map((e) => e.name).join(", ") || t("tasks.noExecutor")
              }}
            </span>
          </div>
          <div v-if="item.status !== 'pending_approval'" class="mf-task-meta-line">
            <span class="mf-muted">{{ t("tasks.progressField") }}</span>
            <span>{{ item.progressText }}</span>
          </div>
        </div>

        <!-- Retained partial output notice -->
        <div v-if="item.preserveOutputHint" class="mf-task-partial-box">
          {{ item.preserveOutputHint }}
        </div>

        <!-- Substeps breakdown for multi-model or cross-review tasks -->
        <div v-if="item.substeps && item.substeps.length > 0" class="mf-task-substeps">
          <div
            v-for="sub in item.substeps"
            :key="sub.id"
            class="mf-task-substep-row"
          >
            <span class="mf-task-substep-name">{{ sub.executorName }}</span>
            <span class="mf-task-substep-state" :class="`st-${sub.status}`">
              {{
                sub.status === "completed"
                  ? t("tasks.subCompleted")
                  : sub.status === "running"
                    ? t("tasks.subRunning")
                    : sub.status === "queued"
                      ? t("tasks.subQueued")
                      : sub.status === "unknown"
                        ? t("tasks.subUnknown")
                        : t("tasks.subFailed")
              }}
            </span>
          </div>
        </div>

        <!-- Authorized write directories display -->
        <div v-if="item.writeDirs.length > 0" class="mf-task-dirs-box">
          <div class="mf-task-dirs-label">{{ t("tasks.authorizedWriteDirsLabel") }}</div>
          <div class="mf-task-dir-chips">
            <code v-for="dir in item.writeDirs" :key="dir" class="mf-task-dir-chip">{{ dir }}</code>
          </div>
        </div>

        <!-- TASK-02 / P-04: Shared Single-Use Pending Approval Block -->
        <div
          v-if="lookupApproval(item)"
          class="mf-task-approval-panel"
          data-testid="task-shared-approval-panel"
        >
          <div class="mf-task-approval-row">
            <span class="mf-muted">{{ t("tasks.approvalScopeField") }}</span>
            <span>{{ lookupApproval(item)!.inputScopeSummary }}</span>
          </div>
          <div v-if="lookupApproval(item)!.writeDirs.length === 0" class="mf-task-approval-row">
            <span class="mf-muted">{{ t("tasks.authorizedWriteDirsLabel") }}</span>
            <span class="mf-task-readonly-tag">{{ t("tasks.approvalReadOnlyNoWriteDirs") }}</span>
          </div>
          <div class="mf-task-approval-impact">
            {{ lookupApproval(item)!.impactNote }}
          </div>
          <label
            v-if="lookupApproval(item)!.canSkipWriteConfirm"
            class="mf-checkbox-line mf-task-checkbox"
          >
            <input
              type="checkbox"
              data-testid="task-drawer-skip-write-checkbox"
              :checked="skipWriteByApproval[lookupApproval(item)!.approvalId] ?? false"
              @change="
                skipWriteByApproval[lookupApproval(item)!.approvalId] =
                  ($event.target as HTMLInputElement).checked
              "
            />
            <span>{{ t("tasks.skipWriteConfirmFutureCheckbox") }}</span>
          </label>
          <label
            v-if="lookupApproval(item)!.canSkipCrossQuoteConfirm"
            class="mf-checkbox-line mf-task-checkbox"
          >
            <input
              type="checkbox"
              data-testid="task-drawer-skip-cross-quote-checkbox"
              :checked="skipCrossQuoteByApproval[lookupApproval(item)!.approvalId] ?? false"
              @change="
                skipCrossQuoteByApproval[lookupApproval(item)!.approvalId] =
                  ($event.target as HTMLInputElement).checked
              "
            />
            <span>{{ t("tasks.skipCrossQuoteConfirmFutureCheckbox") }}</span>
          </label>
          <label
            v-if="lookupApproval(item)!.canRememberBasicSend"
            class="mf-checkbox-line mf-task-checkbox"
          >
            <input
              type="checkbox"
              :checked="rememberBasicByApproval[lookupApproval(item)!.approvalId] ?? true"
              @change="
                rememberBasicByApproval[lookupApproval(item)!.approvalId] =
                  ($event.target as HTMLInputElement).checked
              "
            />
            <span>{{ t("tasks.rememberBasicOnlyCheckbox") }}</span>
          </label>
          <div class="mf-task-approval-actions">
            <button
              type="button"
              class="mf-mini-btn"
              data-testid="task-drawer-reject-btn"
              @click="handleReject(lookupApproval(item)!)"
            >
              {{ t("tasks.rejectOnceBtn") }}
            </button>
            <button
              type="button"
              class="mf-mini-btn primary"
              data-testid="task-drawer-approve-btn"
              :disabled="Boolean(busyActionByKey[`approve:${lookupApproval(item)!.approvalId}`])"
              @click="void handleApprove(lookupApproval(item)!)"
            >
              {{ t("tasks.allowOnceBtn") }}
            </button>
          </div>
        </div>

        <!-- TASK-03 / P-05 / R-33: Unverified Write (`UNKNOWN`) Recovery & Manual Verification Block -->
        <div
          v-if="item.status === 'unknown' && item.attemptId"
          class="mf-task-unknown-panel"
          data-testid="task-unknown-recovery-panel"
        >
          <div class="mf-task-unknown-alert">
            {{ t("tasks.unknownWarningNote") }}
          </div>
          <div class="mf-task-unknown-evidence">
            {{ formatWriteEvidenceText(item.lastEvidence, locale) }}
          </div>

          <div class="mf-task-unknown-inspect-row">
            <button
              type="button"
              class="mf-mini-btn"
              data-testid="task-inspect-unknown-btn"
              :disabled="Boolean(busyActionByKey[`inspect:${item.attemptId}`])"
              @click="void handleInspectAttempt(item.attemptId)"
            >
              {{ t("tasks.inspectLocalStateBtn") }}
            </button>
          </div>

          <div
            v-if="store.unverifiedInspectionsByAttemptId[item.attemptId]"
            class="mf-task-inspection-box"
          >
            <div>
              {{
                formatPidInspectionText(
                  store.unverifiedInspectionsByAttemptId[item.attemptId].pidStatus,
                  lookupWriteRecord(item)?.pid ?? null,
                  locale,
                )
              }}
            </div>
            <div v-if="store.unverifiedInspectionsByAttemptId[item.attemptId].gitBranch">
              {{
                t("tasks.inspectGitBranch", {
                  branch: store.unverifiedInspectionsByAttemptId[item.attemptId].gitBranch || "",
                })
              }}
            </div>
            <div
              v-if="
                store.unverifiedInspectionsByAttemptId[item.attemptId].gitChangedFiles.length > 0
              "
              class="mf-task-changed-files"
            >
              <div>
                {{
                  t("tasks.inspectChangedFilesCount", {
                    count:
                      store.unverifiedInspectionsByAttemptId[item.attemptId].gitChangedFiles
                        .length,
                  })
                }}
              </div>
              <code
                v-for="f in store.unverifiedInspectionsByAttemptId[
                  item.attemptId
                ].gitChangedFiles.slice(0, 8)"
                :key="f"
                class="mf-task-dir-chip"
              >
                {{ f }}
              </code>
            </div>
          </div>

          <label class="mf-checkbox-line mf-task-checkbox">
            <input
              v-model="confirmedUnlockByAttempt[item.attemptId]"
              type="checkbox"
              data-testid="task-confirm-unlock-checkbox"
            />
            <span>{{ t("tasks.confirmUnlockRiskCheckbox") }}</span>
          </label>

          <div class="mf-task-approval-actions">
            <button
              type="button"
              class="mf-mini-btn"
              data-testid="task-resolve-cancelled-btn"
              :disabled="
                !confirmedUnlockByAttempt[item.attemptId] ||
                Boolean(busyActionByKey[`resolve:${item.attemptId}`])
              "
              @click="void handleResolveUnknown(item.attemptId, 'mark_cancelled_and_unlock')"
            >
              {{ t("tasks.resolveMarkCancelledBtn") }}
            </button>
            <button
              type="button"
              class="mf-mini-btn danger"
              data-testid="task-resolve-failed-btn"
              :disabled="
                !confirmedUnlockByAttempt[item.attemptId] ||
                Boolean(busyActionByKey[`resolve:${item.attemptId}`])
              "
              @click="void handleResolveUnknown(item.attemptId, 'mark_failed_and_unlock')"
            >
              {{ t("tasks.resolveMarkFailedBtn") }}
            </button>
          </div>
        </div>

        <div v-if="canDismissTask(item)" class="mf-task-card-footer">
          <button
            type="button"
            class="mf-mini-btn"
            @click="store.dismissFinishedTaskCard(item.taskId)"
          >
            {{ t("tasks.dismissRecordBtn") }}
          </button>
        </div>
      </article>
    </div>
  </aside>
</template>
