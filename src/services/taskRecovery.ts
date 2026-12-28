import type {
  PrepareWriteTaskInput,
  SharedApprovalItem,
  WorkbenchTaskBadgeSummary,
  WorkbenchTaskItem,
  WorkbenchTaskStatus,
  WorkbenchTaskSubstep,
  WriteTaskRecord,
} from "@/types/workbench";

export type SingleUseApprovalState =
  | "pending"
  | "consuming"
  | "approved"
  | "rejected"
  | "cancelled";

export interface SingleUseApprovalGateRegistry {
  register(approvalId: string): SingleUseApprovalState;
  getState(approvalId: string): SingleUseApprovalState | "missing";
  /**
   * Synchronous atomic transition `pending -> consuming`.
   * Simultaneous clicks from TaskDrawer and Topic Modal in the same tick
   * guarantee exactly ONE caller receives `true`; all other callers receive `false`.
   */
  tryConsumeApprove(approvalId: string): boolean;
  finishApprove(approvalId: string): void;
  /**
   * Synchronous atomic transition `pending -> rejected`.
   * Once rejected, no subsequent approve attempt can ever succeed.
   */
  tryReject(approvalId: string): boolean;
  clear(approvalId: string): void;
  clearAll(): void;
}

export function createSingleUseApprovalGateRegistry(): SingleUseApprovalGateRegistry {
  const states = new Map<string, SingleUseApprovalState>();

  return {
    register(approvalId: string): SingleUseApprovalState {
      const id = (approvalId || "").trim();
      if (!id) throw new Error("approvalId is required");
      states.set(id, "pending");
      return "pending";
    },
    getState(approvalId: string): SingleUseApprovalState | "missing" {
      const id = (approvalId || "").trim();
      return states.get(id) ?? "missing";
    },
    tryConsumeApprove(approvalId: string): boolean {
      const id = (approvalId || "").trim();
      if (!id) return false;
      const cur = states.get(id);
      if (cur !== "pending") {
        return false;
      }
      states.set(id, "consuming");
      return true;
    },
    finishApprove(approvalId: string): void {
      const id = (approvalId || "").trim();
      if (!id) return;
      if (states.get(id) === "consuming") {
        states.set(id, "approved");
      }
    },
    tryReject(approvalId: string): boolean {
      const id = (approvalId || "").trim();
      if (!id) return false;
      const cur = states.get(id);
      if (cur !== "pending") {
        return false;
      }
      states.set(id, "rejected");
      return true;
    },
    clear(approvalId: string): void {
      const id = (approvalId || "").trim();
      if (id) states.delete(id);
    },
    clearAll(): void {
      states.clear();
    },
  };
}

function containsSecretLikeMaterial(raw: string): boolean {
  const lower = raw.toLowerCase();
  return (
    lower.includes("-----begin ") ||
    lower.includes("bearer ") ||
    raw.includes("sk-") ||
    raw.includes("ghp_") ||
    raw.includes("AKIA")
  );
}

function sanitizeShortRecordField(
  raw: string | undefined,
  maxChars: number,
  fieldName: string,
): string {
  const trimmed = (raw || "").trim();
  if (containsSecretLikeMaterial(trimmed)) {
    throw new Error(
      `Refusing to persist sensitive token material in write execution record field '${fieldName}'`,
    );
  }
  if (trimmed.includes("\n") || trimmed.includes("\r")) {
    throw new Error(
      `Refusing to persist multi-line prompt content in minimal write record field '${fieldName}'`,
    );
  }
  return trimmed.slice(0, maxChars);
}

/**
 * TASK-03 / PRD §5.1:
 * Enforces minimal non-sensitive execution record metadata before IPC or local persistence.
 * Never persists full prompts, credentials, or reusable authorization tokens.
 */
export function sanitizePrepareWriteTaskInput(
  input: PrepareWriteTaskInput,
): PrepareWriteTaskInput {
  const attemptId = sanitizeShortRecordField(input.attemptId, 96, "attemptId");
  const taskId = sanitizeShortRecordField(input.taskId, 96, "taskId");
  const projectId = sanitizeShortRecordField(input.projectId, 96, "projectId");
  const chatId = sanitizeShortRecordField(input.chatId, 160, "chatId");
  const requirementId = sanitizeShortRecordField(input.requirementId, 96, "requirementId");
  const botId = sanitizeShortRecordField(input.botId, 96, "botId");

  if (!attemptId || !taskId || !projectId || !chatId || !requirementId || !botId) {
    throw new Error("Missing required identifier in write execution record");
  }

  const workDir = sanitizeShortRecordField(input.workDir, 512, "workDir");
  const cleanDirs: string[] = [];
  for (const rawDir of input.writeDirs || []) {
    const clean = sanitizeShortRecordField(rawDir, 512, "writeDirs");
    if (clean && !cleanDirs.includes(clean)) {
      cleanDirs.push(clean);
    }
  }
  if (cleanDirs.length === 0 && workDir) {
    cleanDirs.push(workDir);
  }
  if (cleanDirs.length === 0) {
    throw new Error("Writable execution record requires at least one bound write directory");
  }

  return {
    attemptId,
    taskId,
    attemptSeq: Math.max(1, Math.trunc(input.attemptSeq ?? 1)),
    projectId,
    projectName: sanitizeShortRecordField(input.projectName, 120, "projectName"),
    chatId,
    requirementId,
    requirementTitle: sanitizeShortRecordField(input.requirementTitle, 160, "requirementTitle"),
    botId,
    botName: sanitizeShortRecordField(input.botName, 120, "botName"),
    provider: sanitizeShortRecordField(input.provider, 48, "provider"),
    stepId: sanitizeShortRecordField(input.stepId || "chat_write", 64, "stepId") || "chat_write",
    stepLabel: sanitizeShortRecordField(input.stepLabel, 120, "stepLabel"),
    workDir,
    writeDirs: cleanDirs,
  };
}

export interface MultiModelTurnRuntimeSnapshot {
  taskId: string;
  chatId: string;
  projectId?: string;
  projectName: string;
  requirementId?: string;
  topicTitle: string;
  stepLabel: string;
  dispatchMode: "parallel" | "sequential";
  rwMode: "read" | "write";
  writeDirs?: string[];
  workDir?: string;
  totalRecipients: number;
  executors: Array<{
    botId: string;
    name: string;
    rwMode: "read" | "write";
    status: "running" | "queued" | "completed" | "failed" | "cancelled" | "unknown";
    detail?: string;
  }>;
  preserveOutputHint?: string;
  startedAt: string;
  updatedAt: string;
}

export interface BackgroundTaskRuntimeSnapshot {
  taskId: string;
  chatId: string;
  projectId?: string;
  projectName: string;
  requirementId?: string;
  topicTitle: string;
  stepLabel: string;
  status: "running" | "queued" | "partial_failed" | "failed";
  executors: Array<{
    botId?: string;
    name: string;
    rwMode: "read" | "write";
  }>;
  progressCurrent: number;
  progressTotal: number;
  progressText: string;
  preserveOutputHint?: string;
  substeps?: WorkbenchTaskSubstep[];
  startedAt: string;
  updatedAt: string;
}

export interface AggregateWorkbenchTasksInput {
  writeRecords?: readonly WriteTaskRecord[];
  sharedApprovals?: readonly SharedApprovalItem[];
  multiModelTurns?: readonly MultiModelTurnRuntimeSnapshot[];
  backgroundTasks?: readonly BackgroundTaskRuntimeSnapshot[];
}

export interface AggregateWorkbenchTasksOutput {
  items: WorkbenchTaskItem[];
  summary: WorkbenchTaskBadgeSummary;
}

function statusSortRank(status: WorkbenchTaskStatus): number {
  switch (status) {
    case "unknown":
      return 0;
    case "pending_approval":
      return 1;
    case "running":
      return 2;
    case "queued":
      return 3;
    case "partial_failed":
      return 4;
    case "failed":
      return 5;
  }
}

/**
 * TASK-01 / PERF-08:
 * O(N) deduplicating task aggregator:
 * - Includes unverified writes (`UNKNOWN`, NEVER marked completed), pending single-use approvals,
 *   active writable executions, multi-model (>= 2 recipients) turns, and multi-step background tasks.
 * - Strictly EXCLUDES ordinary single-turn read-only chats (1 read-only model, no write record, no background workflow).
 * - Guarantees each logical `taskId` appears at most once.
 * - Retains completed outputs on partial failure (`partial_failed`).
 */
export function aggregateWorkbenchTasks(
  input: AggregateWorkbenchTasksInput,
): AggregateWorkbenchTasksOutput {
  const byTaskId = new Map<string, WorkbenchTaskItem>();

  // 1. Write task records (`unknown` and active `prepared` / `dispatching` / `running`)
  for (const rec of input.writeRecords || []) {
    if (
      rec.phase !== "unknown" &&
      rec.phase !== "prepared" &&
      rec.phase !== "dispatching" &&
      rec.phase !== "running"
    ) {
      continue;
    }
    const key = rec.taskId || `write:${rec.attemptId}`;
    const isUnknown = rec.phase === "unknown";
    const status: WorkbenchTaskStatus = isUnknown
      ? "unknown"
      : rec.phase === "prepared"
        ? "queued"
        : "running";
    const executorName = rec.botName || rec.botId;
    const existing = byTaskId.get(key);
    if (existing) {
      if (statusSortRank(status) < statusSortRank(existing.status)) {
        existing.status = status;
        if (isUnknown) existing.kind = "unverified_write";
      }
      if (!existing.attemptId || isUnknown) {
        existing.attemptId = rec.attemptId;
        existing.lastEvidence = rec.lastEvidence;
      }
      if (!existing.executors.some((e) => e.botId === rec.botId && e.name === executorName)) {
        existing.executors.push({ botId: rec.botId, name: executorName, rwMode: "write" });
      }
      existing.rwMode = "write";
      for (const d of rec.writeDirs || []) {
        if (d && !existing.writeDirs.includes(d)) existing.writeDirs.push(d);
      }
      if (rec.updatedAt > existing.updatedAt) existing.updatedAt = rec.updatedAt;
      continue;
    }

    byTaskId.set(key, {
      taskId: key,
      kind: isUnknown ? "unverified_write" : "writable_execution",
      status,
      chatId: rec.chatId,
      projectId: rec.projectId || undefined,
      projectName: rec.projectName || "",
      requirementId: rec.requirementId || undefined,
      topicTitle: rec.requirementTitle || "",
      stepLabel: rec.stepLabel || rec.stepId || "chat_write",
      executors: [{ botId: rec.botId, name: executorName, rwMode: "write" }],
      rwMode: "write",
      progressCurrent: 0,
      progressTotal: 1,
      progressText: isUnknown ? "0 / 1 (UNKNOWN)" : "0 / 1",
      startedAt: rec.startedAt,
      updatedAt: rec.updatedAt,
      attemptId: rec.attemptId,
      writeDirs: [...(rec.writeDirs || [])],
      workDir: rec.workDir || undefined,
      lastEvidence: rec.lastEvidence || undefined,
    });
  }

  // 2. Shared pending single-use approvals (`TASK-02` / `P-04`)
  for (const app of input.sharedApprovals || []) {
    const key = app.taskId || `approval:${app.approvalId}`;
    const hasWrite =
      app.writeDirs.length > 0 || app.targetModels.some((m) => m.rwMode === "write");
    const existing = byTaskId.get(key);
    if (existing) {
      // Never downgrade an `unknown` write alert, otherwise promote to `pending_approval`
      if (existing.status !== "unknown") {
        existing.kind = "pending_approval";
        existing.status = "pending_approval";
      }
      existing.approvalId = app.approvalId;
      existing.stepLabel = app.stepLabel || existing.stepLabel;
      if (hasWrite) existing.rwMode = "write";
      for (const d of app.writeDirs) {
        if (d && !existing.writeDirs.includes(d)) existing.writeDirs.push(d);
      }
      continue;
    }

    byTaskId.set(key, {
      taskId: key,
      kind: "pending_approval",
      status: "pending_approval",
      chatId: app.chatId,
      projectId: app.projectId,
      projectName: app.projectName || "",
      topicTitle: app.topicTitle,
      stepLabel: app.stepLabel,
      executors: app.targetModels.map((m) => ({
        botId: m.botId,
        name: m.name,
        rwMode: m.rwMode,
      })),
      rwMode: hasWrite ? "write" : "read",
      progressCurrent: 0,
      progressTotal: Math.max(1, app.targetModels.length),
      progressText: `0 / ${Math.max(1, app.targetModels.length)}`,
      startedAt: app.createdAt,
      updatedAt: app.createdAt,
      approvalId: app.approvalId,
      writeDirs: [...app.writeDirs],
    });
  }

  // 3. Multi-step background tasks (Meeting Report, Anonymous Cross-Review, Quick Judge)
  for (const bg of input.backgroundTasks || []) {
    const key = bg.taskId;
    if (!key) continue;
    const existing = byTaskId.get(key);
    if (existing) {
      // Merge progress/substeps into existing approval or write record so task appears ONCE
      existing.progressCurrent = bg.progressCurrent;
      existing.progressTotal = bg.progressTotal;
      existing.progressText = bg.progressText;
      if (bg.substeps && bg.substeps.length > 0) existing.substeps = [...bg.substeps];
      if (bg.preserveOutputHint) existing.preserveOutputHint = bg.preserveOutputHint;
      continue;
    }

    const hasWrite = bg.executors.some((e) => e.rwMode === "write");
    byTaskId.set(key, {
      taskId: key,
      kind: "background_task",
      status: bg.status,
      chatId: bg.chatId,
      projectId: bg.projectId,
      projectName: bg.projectName,
      requirementId: bg.requirementId,
      topicTitle: bg.topicTitle,
      stepLabel: bg.stepLabel,
      executors: bg.executors.map((e) => ({ ...e })),
      rwMode: hasWrite ? "write" : "read",
      progressCurrent: bg.progressCurrent,
      progressTotal: Math.max(1, bg.progressTotal),
      progressText: bg.progressText,
      preserveOutputHint: bg.preserveOutputHint,
      startedAt: bg.startedAt,
      updatedAt: bg.updatedAt,
      writeDirs: [],
      substeps: bg.substeps ? [...bg.substeps] : undefined,
    });
  }

  // 4. Multi-model concurrent/sequential turns & writable turns
  for (const turn of input.multiModelTurns || []) {
    // PRD §5 Hard Rule: Ordinary single-turn read-only chat MUST NOT enter the general task list!
    const hasWritable =
      turn.rwMode === "write" || turn.executors.some((e) => e.rwMode === "write");
    if (turn.totalRecipients <= 1 && !hasWritable) {
      continue;
    }

    const total = Math.max(1, turn.totalRecipients, turn.executors.length);
    let completed = 0;
    let running = 0;
    let queued = 0;
    let failed = 0;
    let unknown = 0;
    const substeps: WorkbenchTaskSubstep[] = [];

    for (const ex of turn.executors) {
      if (ex.status === "completed") completed += 1;
      else if (ex.status === "running") running += 1;
      else if (ex.status === "queued") queued += 1;
      else if (ex.status === "unknown") unknown += 1;
      else if (ex.status === "failed" || ex.status === "cancelled") failed += 1;

      substeps.push({
        id: ex.botId,
        label: ex.name,
        executorName: ex.name,
        rwMode: ex.rwMode,
        status: ex.status,
        detail: ex.detail,
      });
    }

    // Completed turns with zero failures, zero unknown, and zero running/queued exit active tasks
    if (running === 0 && queued === 0 && unknown === 0 && failed === 0) {
      continue;
    }

    let status: WorkbenchTaskStatus;
    if (unknown > 0) {
      status = "unknown";
    } else if (running > 0) {
      status = "running";
    } else if (queued > 0) {
      status = "queued";
    } else if (failed > 0 && completed > 0) {
      status = "partial_failed";
    } else {
      status = "failed";
    }

    const key = turn.taskId;
    const existing = byTaskId.get(key);
    if (existing) {
      if (statusSortRank(status) < statusSortRank(existing.status)) {
        existing.status = status;
      }
      existing.progressCurrent = completed;
      existing.progressTotal = total;
      existing.progressText = `${completed} / ${total}`;
      existing.substeps = substeps;
      if (turn.preserveOutputHint) {
        existing.preserveOutputHint = turn.preserveOutputHint;
      }
      for (const ex of turn.executors) {
        if (!existing.executors.some((e) => e.botId === ex.botId)) {
          existing.executors.push({ botId: ex.botId, name: ex.name, rwMode: ex.rwMode });
        }
      }
      continue;
    }

    byTaskId.set(key, {
      taskId: key,
      kind: hasWritable ? "writable_execution" : "multi_model_turn",
      status,
      chatId: turn.chatId,
      projectId: turn.projectId,
      projectName: turn.projectName,
      requirementId: turn.requirementId,
      topicTitle: turn.topicTitle,
      stepLabel: turn.stepLabel,
      executors: turn.executors.map((e) => ({
        botId: e.botId,
        name: e.name,
        rwMode: e.rwMode,
      })),
      rwMode: hasWritable ? "write" : "read",
      progressCurrent: completed,
      progressTotal: total,
      progressText: `${completed} / ${total}`,
      preserveOutputHint: turn.preserveOutputHint,
      startedAt: turn.startedAt,
      updatedAt: turn.updatedAt,
      writeDirs: [...(turn.writeDirs || [])],
      workDir: turn.workDir,
      substeps,
    });
  }

  const items = Array.from(byTaskId.values()).sort((a, b) => {
    const rankDiff = statusSortRank(a.status) - statusSortRank(b.status);
    if (rankDiff !== 0) return rankDiff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  let unverifiedWriteCount = 0;
  let pendingApprovalCount = 0;
  let runningCount = 0;
  let attentionCount = 0;

  for (const item of items) {
    if (item.status === "unknown") {
      unverifiedWriteCount += 1;
      attentionCount += 1;
    } else if (item.status === "pending_approval") {
      pendingApprovalCount += 1;
      attentionCount += 1;
    } else if (item.status === "running" || item.status === "queued") {
      runningCount += 1;
    } else if (item.status === "partial_failed" || item.status === "failed") {
      attentionCount += 1;
    }
  }

  return {
    items,
    summary: {
      totalCount: items.length,
      attentionCount,
      unverifiedWriteCount,
      pendingApprovalCount,
      runningCount,
    },
  };
}
