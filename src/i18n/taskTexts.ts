import type {
  SharedApprovalKind,
  UiLocale,
  WorkbenchTaskKind,
  WorkbenchTaskStatus,
} from "@/types/workbench";

export function formatTaskStatusBadgeText(
  status: WorkbenchTaskStatus,
  locale: UiLocale = "zh-CN",
): string {
  if (locale === "en") {
    switch (status) {
      case "unknown":
        return "Unverified (Not Completed)";
      case "pending_approval":
        return "Pending Approval";
      case "running":
        return "Running";
      case "queued":
        return "Queued";
      case "partial_failed":
        return "Partial Failure (Outputs Retained)";
      case "failed":
        return "Failed";
    }
  }
  switch (status) {
    case "unknown":
      return "待核实（未完成）";
    case "pending_approval":
      return "待单次确认";
    case "running":
      return "执行中";
    case "queued":
      return "排队中";
    case "partial_failed":
      return "部分失败（已保留完成结果）";
    case "failed":
      return "执行失败";
  }
}

export function formatTaskKindLabelText(
  kind: WorkbenchTaskKind,
  locale: UiLocale = "zh-CN",
): string {
  if (locale === "en") {
    switch (kind) {
      case "unverified_write":
        return "Unverified Local Write";
      case "pending_approval":
        return "Single-Use Approval";
      case "writable_execution":
        return "Controlled Write Execution";
      case "multi_model_turn":
        return "Multi-Model Queue";
      case "background_task":
        return "Multi-Step Task";
    }
  }
  switch (kind) {
    case "unverified_write":
      return "待核实写入保护";
    case "pending_approval":
      return "单次执行确认";
    case "writable_execution":
      return "受控写入任务";
    case "multi_model_turn":
      return "多模型协同队列";
    case "background_task":
      return "多步后台任务";
  }
}

export function formatApprovalKindLabelText(
  kind: SharedApprovalKind,
  locale: UiLocale = "zh-CN",
): string {
  if (locale === "en") {
    switch (kind) {
      case "writable_build":
        return "Single-Attempt Local Write Confirmation";
      case "cross_model_forward":
        return "Cross-Model Quote Forwarding Confirmation";
      case "external_send":
        return "First-Time External Model Send Confirmation";
      case "peer_review_stage1":
        return "Anonymous Cross-Review Dispatch Confirmation";
      case "peer_review_stage2":
        return "Cross-Review Judge Synthesis Confirmation";
      case "channel_permission_block":
        return "Write Scope Permission Gate";
    }
  }
  switch (kind) {
    case "writable_build":
      return "可写执行单次确认";
    case "cross_model_forward":
      return "跨模型引用转发确认";
    case "external_send":
      return "首次外部模型发送确认";
    case "peer_review_stage1":
      return "匿名交叉评审外发确认";
    case "peer_review_stage2":
      return "交叉评审综合裁决确认";
    case "channel_permission_block":
      return "可写目录边界门禁";
  }
}

export function formatTaskRwModeBadgeText(
  rwMode: "read" | "write",
  locale: UiLocale = "zh-CN",
): string {
  if (locale === "en") {
    return rwMode === "write" ? "Writable (Build)" : "Read-Only (Plan)";
  }
  return rwMode === "write" ? "可写（Build）" : "只读（Plan）";
}

export function formatPidInspectionText(
  pidStatus: string,
  pid: number | null,
  locale: UiLocale = "zh-CN",
): string {
  const pidLabel = typeof pid === "number" && pid > 0 ? ` (PID ${pid})` : "";
  if (locale === "en") {
    switch (pidStatus) {
      case "not_recorded":
        return "No child process PID was recorded before interruption.";
      case "pid_not_running":
        return `Original PID${pidLabel} is no longer running (files may still have partial changes).`;
      case "pid_present_identity_unverified":
        return `A process exists at${pidLabel}, but OS PID reuse cannot verify identity; check your terminal/worktree before unlocking.`;
      default:
        return `Process probe unavailable${pidLabel}; inspect local Git changes directly.`;
    }
  }
  switch (pidStatus) {
    case "not_recorded":
      return "中断前尚未记录到底层子进程 PID。";
    case "pid_not_running":
      return `原记录进程${pidLabel}当前已不在运行（工作区文件仍可能存在半途修改，请核对下方变更）。`;
    case "pid_present_identity_unverified":
      return `检测到${pidLabel}对应进程号存在，但操作系统可能复用 PID，请先确认无残留 CLI 正在改写目录后再解锁。`;
    default:
      return `无法探测本地进程状态${pidLabel}，请直接检查工作区 Git 变更。`;
  }
}

export function formatWriteEvidenceText(
  evidence: string | undefined,
  locale: UiLocale = "zh-CN",
): string {
  const raw = (evidence || "").trim();
  if (!raw) {
    return locale === "en"
      ? "Interrupted before verified terminal receipt"
      : "未收到可验证的结束回执";
  }
  if (raw.startsWith("unverified_after_restart_from_")) {
    const prev = raw.replace("unverified_after_restart_from_", "");
    return locale === "en"
      ? `App restarted while write phase was '${prev}'; write lock restored automatically`
      : `应用在「${prev}」写入阶段重启，已自动恢复物理目录写保护锁`;
  }
  if (raw === "lost_output_channel_during_write") {
    return locale === "en"
      ? "Output stream disconnected during writable execution; write lock kept active"
      : "可写执行中途输出通道中断，已保持目录写保护锁";
  }
  return raw;
}
