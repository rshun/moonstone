<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { msgText, diagnostic, botReplyText, inlineLabel, quoteSender } from "@/i18n/messages";
import BotAvatar from "@/components/BotAvatar.vue";
import { useI18n } from "@/i18n";
import { groupMessagesForDisplay, type CompareDisplayItem } from "@/services/compare";
import {
  canOpenPeerReviewFixDraft,
  formatPlanTitle,
  resolvePeerReviewSolutionLink,
} from "@/services/peerReview";
import { buildReviewPayloadFromSummary } from "@/services/gitSnapshot";
import { getMessageVersions, getViewingVersion } from "@/services/replyVersions";
import { useWorkbenchStore } from "@/stores/workbench";
import {
  filterChatMessagesByBots,
  formatUsageSummary,
  isDirect,
  resolveGroupBotColors,
  resolveMessageBotColor,
  splitAttachmentTextBlocks,
  stripAttachmentTextBlocks,
} from "@/services/apiChat";
import type {
  BotConfig,
  BuildDiffFileEntry,
  BuildDiffSummary,
  ChatMessage,
  GitUncertainReason,
} from "@/types/workbench";
import {
  copyCodeFromButton,
  downloadSvgMarkup,
  extractMermaidSvgFromElement,
  hydrateRichMarkdown,
  renderMarkdown,
  renderStreamingMarkdown,
  toggleCodeBlockFold,
  toggleMermaidSource,
} from "@/utils/markdown";
import { formatBytes, formatTime } from "@/utils/id";

const emit = defineEmits<{
  (e: "open-project-modal"): void;
  (e: "open-import-projects"): void;
}>();

const store = useWorkbenchStore();
const { t, locale } = useI18n();

function senderLabel(msg: ChatMessage): string {
  if (msg.senderType === "user" && ["你", "You"].includes(msg.senderName)) return msgText("you");
  if (msg.senderType === "system" && ["系统", "System"].includes(msg.senderName)) return msgText("system");
  const pr = store.peerReviewsByMessageId[msg.id];
  if (pr) {
    const lead = pr.verdict?.judgeName || pr.critiques[0]?.reviewerName || "";
    return lead ? `${t("peerReview.cardSenderBadge")} · ${lead}` : t("peerReview.cardSenderBadge");
  }
  return msg.senderName;
}
const containerRef = ref<HTMLElement | null>(null);
const stickToBottom = ref(true);
const nowTick = ref(Date.now());
let tickTimer: number | null = null;
let resizeObserver: ResizeObserver | null = null;
let scrollRafId: number | null = null;
let hydrateRafId: number | null = null;

// Virtualized window slicing for long chats with anti-jitter bottom anchoring
const WINDOW_SIZE = 120;
const visibleStart = ref(0);
const lastSelectedAnchorId = ref<string | null>(null);
const batchConfirmKind = ref<"selected" | "all" | null>(null);
const singleDeleteConfirmId = ref<string | null>(null);
const expandedDocKeys = ref<Record<string, boolean>>({});
const expandedQuoteIds = ref<Record<string, boolean>>({});
const copiedDocKey = ref<string | null>(null);
let copiedDocTimer: number | null = null;
const canScrollTop = ref(false);
const canScrollPrevAi = ref(false);
const canScrollNextAi = ref(false);
const collapsedReports = ref<Record<string, boolean>>({});
const editingReportId = ref<string | null>(null);
const editingReportDraft = ref("");
const pinnedBarExpanded = ref(false);
const reportContextMenu = ref<{ x: number; y: number; msg: ChatMessage } | null>(null);
const reportContextMenuRef = ref<HTMLElement | null>(null);
const openReportExportId = ref<string | null>(null);
const expandedBuildDiffIds = ref<Record<string, boolean>>({});
const buildDiffSelectedByMsgId = ref<Record<string, Record<string, boolean>>>({});
const selectionPopover = ref<{
  x: number;
  y: number;
  messageId: string;
  senderName: string;
  selectedText: string;
} | null>(null);
const selectionPopoverRef = ref<HTMLElement | null>(null);

function clampReportMenuCoords(x: number, y: number): { x: number; y: number } {
  if (typeof window === "undefined") return { x, y };
  return {
    x: Math.max(8, Math.min(x, window.innerWidth - 220)),
    y: Math.max(8, Math.min(y, window.innerHeight - 280)),
  };
}

function openReportContextMenu(ev: MouseEvent, msg: ChatMessage): void {
  const target = ev.target as HTMLElement | null;
  if (editingReportId.value === msg.id && target?.closest("textarea, input")) {
    return;
  }
  ev.preventDefault();
  ev.stopPropagation();
  const pos = clampReportMenuCoords(ev.clientX, ev.clientY);
  reportContextMenu.value = { x: pos.x, y: pos.y, msg };
}

function closeReportContextMenu(): void {
  reportContextMenu.value = null;
}

function toggleReportExportMenu(msgId: string): void {
  openReportExportId.value = openReportExportId.value === msgId ? null : msgId;
}

function getRenderedReportHtml(msgId: string): string | undefined {
  const row = containerRef.value?.querySelector(`[data-msg-id="${msgId}"]`);
  const md = row?.querySelector<HTMLElement>(".mf-report-card-body .mf-markdown");
  return md?.innerHTML?.trim() || undefined;
}

async function handleExportReportPdf(msg: ChatMessage): Promise<void> {
  openReportExportId.value = null;
  closeReportContextMenu();
  await store.exportReportToPdf(msg, getRenderedReportHtml(msg.id));
}

async function handleExportReportMarkdown(msg: ChatMessage): Promise<void> {
  openReportExportId.value = null;
  closeReportContextMenu();
  await store.exportReportToMarkdown(msg);
}

function activeBuildDiff(msg: ChatMessage): BuildDiffSummary | undefined {
  const verSummary =
    msg.senderType === "bot" ? viewingMeta(msg).version.buildDiffSummary : undefined;
  const summary = verSummary ?? msg.buildDiffSummary;
  if (!summary) return undefined;
  if (summary.kind === "snapshot_v2") return summary;
  return summary.files.length > 0 ? summary : undefined;
}

function buildDiffStateKey(msg: ChatMessage): string {
  if (msg.senderType === "bot") {
    return `${msg.id}:${viewingMeta(msg).version.versionId}`;
  }
  return msg.id;
}

function isBuildDiffExpanded(msgId: string): boolean {
  return Boolean(expandedBuildDiffIds.value[msgId]);
}

function toggleBuildDiffExpanded(msgId: string): void {
  expandedBuildDiffIds.value = {
    ...expandedBuildDiffIds.value,
    [msgId]: !expandedBuildDiffIds.value[msgId],
  };
}

function defaultBuildDiffFileSelected(f: BuildDiffFileEntry): boolean {
  if (f.defaultSelectedForReview !== undefined) return f.defaultSelectedForReview;
  return f.category !== "preexisting_unchanged" && f.category !== "uncertain";
}

function isBuildDiffFileSelected(msg: ChatMessage, f: BuildDiffFileEntry): boolean {
  const key = buildDiffStateKey(msg);
  const map = buildDiffSelectedByMsgId.value[key];
  if (map && Object.prototype.hasOwnProperty.call(map, f.relPath)) {
    return Boolean(map[f.relPath]);
  }
  return defaultBuildDiffFileSelected(f);
}

function toggleBuildDiffFileSelected(msg: ChatMessage, f: BuildDiffFileEntry): void {
  const key = buildDiffStateKey(msg);
  const prev = buildDiffSelectedByMsgId.value[key] || {};
  const nextVal = !isBuildDiffFileSelected(msg, f);
  buildDiffSelectedByMsgId.value = {
    ...buildDiffSelectedByMsgId.value,
    [key]: {
      ...prev,
      [f.relPath]: nextVal,
    },
  };
}

function buildDiffChangedCount(summary: BuildDiffSummary): number {
  if (summary.kind !== "snapshot_v2") return summary.files.length;
  return summary.files.filter((f) => f.category !== "preexisting_unchanged").length;
}

function buildDiffCardTitleText(summary: BuildDiffSummary): string {
  const branch = summary.branch || "git";
  const count = buildDiffChangedCount(summary);
  if (summary.turnInterrupted) {
    return t("msg.buildDiffCardTitleInterrupt", {
      branch,
      count: count || summary.files.length,
    });
  }
  if (summary.outcome === "head_or_branch_changed" && count === 0) {
    return t("msg.buildDiffCardTitleHeadChanged", { branch });
  }
  if (summary.outcome === "no_net_change") {
    return t("msg.buildDiffCardTitleNoNet", { branch });
  }
  return t("msg.buildDiffCardTitle", { branch, count });
}

function formatShortOid(oid: string | null | undefined): string {
  return oid ? oid.slice(0, 7) : "HEAD (unborn)";
}

function formatUncertainReasons(reasons: readonly GitUncertainReason[] | undefined): string {
  if (!reasons || reasons.length === 0) return "";
  return reasons
    .map((r) => {
      switch (r) {
        case "snapshot_failed":
          return t("msg.buildDiffReasonSnapshotFailed");
        case "snapshot_truncated":
          return t("msg.buildDiffReasonTruncated");
        case "head_changed":
          return t("msg.buildDiffReasonHeadChanged");
        case "branch_changed":
          return t("msg.buildDiffReasonBranchChanged");
        case "digest_incomplete":
          return t("msg.buildDiffReasonDigestIncomplete");
        case "external_edit":
          return t("msg.buildDiffReasonExternalEdit");
      }
    })
    .join(" / ");
}

function buildDiffCategoryLabel(f: BuildDiffFileEntry): string {
  switch (f.category) {
    case "added_in_turn":
      return t("msg.buildDiffCatAdded");
    case "preexisting_changed":
      return t("msg.buildDiffCatPreChanged");
    case "preexisting_unchanged":
      return t("msg.buildDiffCatPreUnchanged");
    case "uncertain":
      return t("msg.buildDiffCatUncertain");
    default:
      return "";
  }
}

function buildDiffCategoryClass(f: BuildDiffFileEntry): string {
  if (f.category === "added_in_turn") return "added";
  if (f.category === "preexisting_changed" || f.category === "uncertain") return "changed";
  return "";
}

function buildDiffScopeLabel(f: BuildDiffFileEntry, includeWorktree = false): string {
  if (f.changeScope === "staged") return t("msg.buildDiffScopeStaged");
  if (f.changeScope === "both") return t("msg.buildDiffScopeBoth");
  if (includeWorktree && f.changeScope === "worktree") return t("msg.buildDiffScopeWorktree");
  return "";
}

function sendBuildDiffForReview(msg: ChatMessage): void {
  const summary = activeBuildDiff(msg);
  if (!summary) return;
  const selectedPaths = summary.files
    .filter((f) => isBuildDiffFileSelected(msg, f))
    .map((f) => f.relPath);
  const payload = buildReviewPayloadFromSummary(summary, {
    selectedPaths,
    locale: locale.value === "en" ? "en" : "zh-CN",
  });
  if (payload.includedFiles.length === 0 && payload.attributionNotes.length === 0) {
    store.showToast(t("msg.buildDiffSelectNoneToast"));
    return;
  }
  const fenceLang = summary.kind === "status" ? "text" : "diff";
  const prompt = t("msg.buildDiffReviewPrompt", {
    bot: msg.senderName,
    branch: summary.branch || "HEAD",
    files: payload.fileListMarkdown || "- (HEAD / branch baseline change)",
  });
  const sections: string[] = [prompt];
  if (payload.attributionNotes.length > 0) {
    sections.push(payload.attributionNotes.map((n) => `> ${n}`).join("\n"));
  }
  if (payload.diffBody.trim()) {
    sections.push(`\`\`\`${fenceLang}\n${payload.diffBody}\n\`\`\``);
  }
  store.prefillComposer(sections.join("\n\n"));
}

const undoConfirmMsgId = ref<string | null>(null);

function viewingMeta(msg: ChatMessage) {
  return getViewingVersion(msg, store.viewingVersionByMsgId[msg.id]);
}

function stepReplyVersion(msg: ChatMessage, delta: -1 | 1): void {
  const versions = getMessageVersions(msg);
  if (versions.length <= 1) return;
  const cur = viewingMeta(msg);
  const nextIdx = Math.max(0, Math.min(versions.length - 1, cur.index + delta));
  const nextVer = versions[nextIdx];
  if (nextVer) {
    store.setViewingReplyVersion(msg.id, nextVer.versionId);
  }
}

function isReplyAdopted(msg: ChatMessage, _peerReplies?: ChatMessage[]): boolean {
  return store.getTurnAdoptionForMessage(msg.chatId, msg.id).status === "adopted";
}

function isReplyWaitingSync(msg: ChatMessage): boolean {
  return store.getTurnAdoptionForMessage(msg.chatId, msg.id).status === "waiting_sync";
}

function undoPreviewNames(msg: ChatMessage): string[] {
  return store
    .getUndoAdoptionPreviewForMessage(msg.chatId, msg.id)
    .filter((item) => item.willRestore)
    .map((item) => item.senderName);
}

function handleAdoptOrUndoClick(msg: ChatMessage, peers: ChatMessage[]): void {
  if (isReplyAdopted(msg, peers)) {
    undoConfirmMsgId.value = undoConfirmMsgId.value === msg.id ? null : msg.id;
    return;
  }
  undoConfirmMsgId.value = null;
  void store.adoptCompareReply(
    msg.chatId,
    msg.id,
    peers.map((r) => r.id),
  );
}

async function confirmUndoAdoption(msg: ChatMessage): Promise<void> {
  undoConfirmMsgId.value = null;
  await store.undoAdoptCompareReply(msg.chatId, msg.id);
}

function closeSelectionPopover(): void {
  selectionPopover.value = null;
}

function updateSelectionPopoverFromMouseUp(ev: MouseEvent): void {
  if (store.isSelectingMessages || typeof window === "undefined") {
    closeSelectionPopover();
    return;
  }
  const target = ev.target as HTMLElement | null;
  if (
    target?.closest(
      "button, input, textarea, select, .mf-selection-popover, .mf-context-menu, .mf-report-export-menu",
    )
  ) {
    return;
  }
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    closeSelectionPopover();
    return;
  }
  const text = sel.toString().trim();
  if (text.length < 2) {
    closeSelectionPopover();
    return;
  }
  const range = sel.getRangeAt(0);
  const ancestor =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as HTMLElement)
      : range.commonAncestorContainer.parentElement;
  if (!ancestor || !containerRef.value?.contains(ancestor)) {
    closeSelectionPopover();
    return;
  }
  const msgNode = ancestor.closest<HTMLElement>("[data-msg-id]");
  const msgId = msgNode?.getAttribute("data-msg-id");
  if (!msgId) {
    closeSelectionPopover();
    return;
  }
  const msg = store.activeMessages.find((m) => m.id === msgId);
  if (!msg || msg.kind === "context_divider") {
    closeSelectionPopover();
    return;
  }
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    closeSelectionPopover();
    return;
  }
  const x = Math.max(12, Math.min(rect.left + rect.width / 2, window.innerWidth - 140));
  const y = Math.max(52, rect.top - 10);
  selectionPopover.value = {
    x,
    y,
    messageId: msg.id,
    senderName: senderLabel(msg),
    selectedText: text.slice(0, 6000),
  };
}

function applySelectionQuote(quoteOnly: boolean): void {
  const pop = selectionPopover.value;
  if (!pop) return;
  store.replyDraft = {
    messageId: pop.messageId,
    senderName: pop.senderName,
    excerpt: pop.selectedText.replace(/\s+/g, " ").slice(0, 140),
    selectedText: pop.selectedText,
    quoteOnly,
  };
  closeSelectionPopover();
  try {
    window.getSelection()?.removeAllRanges();
  } catch {
    // Ignore selection clear errors
  }
}

function handleGlobalReportMenuMouseDown(ev: MouseEvent): void {
  const target = ev.target instanceof Node ? ev.target : null;
  if (reportContextMenu.value) {
    const el = reportContextMenuRef.value;
    if (!el || !target || !el.contains(target)) {
      closeReportContextMenu();
    }
  }
  if (openReportExportId.value) {
    const el = target instanceof HTMLElement ? target.closest(".mf-report-export-wrap") : null;
    if (!el) {
      openReportExportId.value = null;
    }
  }
  if (selectionPopover.value) {
    const el = selectionPopoverRef.value;
    if (!el || !target || !el.contains(target)) {
      closeSelectionPopover();
    }
  }
}

function handleGlobalReportMenuKeydown(ev: KeyboardEvent): void {
  if (ev.key === "Escape") {
    if (reportContextMenu.value) closeReportContextMenu();
    if (openReportExportId.value) openReportExportId.value = null;
    if (selectionPopover.value) closeSelectionPopover();
  }
}

const pinnedMessages = computed(() => {
  const inWindowById = new Map(store.activeMessages.map((m) => [m.id, m]));
  const outlinePinned = store.activeChatOutline.filter(
    (n) => Boolean(n.pinned) && n.kind !== "context_divider",
  );
  if (outlinePinned.length > 0) {
    return outlinePinned.map((n) => {
      const live = inWindowById.get(n.id);
      if (live) return live;
      return {
        id: n.id,
        chatId: n.chatId,
        botId: n.botId || undefined,
        senderType: n.senderType,
        senderName: n.senderName,
        text: n.snippet,
        pinned: true,
        createdAt: n.createdAt,
      } satisfies ChatMessage;
    });
  }
  return store.activeMessages.filter((m) => Boolean(m.pinned) && m.kind !== "context_divider");
});
const canConsolidatePinned = computed(
  () => store.activeTarget?.kind === "requirement" && Boolean(store.activeProject),
);
const canForkTopic = computed(() => store.activeTarget?.kind === "requirement");

function captureCurrentReturnAnchor(): {
  anchorMessageId: string | null;
  anchorOffsetPx?: number;
  anchorCreatedAt?: string;
  fallbackMessageIds?: string[];
  scrollTop: number;
} {
  const el = containerRef.value;
  if (!el) return { anchorMessageId: null, scrollTop: 0 };
  const elRect = el.getBoundingClientRect();
  let anchorId: string | null = null;
  let anchorOffsetPx = 0;
  const fallbackIds: string[] = [];
  const rows = Array.from(el.querySelectorAll<HTMLElement>("[data-msg-id]"));
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const rRect = row.getBoundingClientRect();
    if (rRect.bottom >= elRect.top + 8) {
      anchorId = row.getAttribute("data-msg-id");
      anchorOffsetPx = Math.round(rRect.top - elRect.top);
      const from = Math.max(0, i - 2);
      const to = Math.min(rows.length, i + 5);
      for (let j = from; j < to; j += 1) {
        const fid = rows[j].getAttribute("data-msg-id");
        if (fid && fid !== anchorId && !fallbackIds.includes(fid)) {
          fallbackIds.push(fid);
        }
      }
      break;
    }
  }
  const anchorMsg = anchorId ? store.activeMessages.find((m) => m.id === anchorId) : undefined;
  return {
    anchorMessageId: anchorId,
    anchorOffsetPx,
    anchorCreatedAt: anchorMsg?.createdAt,
    fallbackMessageIds: fallbackIds,
    scrollTop: el.scrollTop,
  };
}

let autoCenterTargetId: string | null = null;
let autoCenterUntil = 0;

function stopAutoCenterOnUserScroll(): void {
  autoCenterTargetId = null;
  autoCenterUntil = 0;
}

function handleScrollKeyIntent(ev: KeyboardEvent): void {
  if (
    ev.key === "ArrowUp" ||
    ev.key === "ArrowDown" ||
    ev.key === "PageUp" ||
    ev.key === "PageDown" ||
    ev.key === "Home" ||
    ev.key === "End" ||
    ev.key === " "
  ) {
    stopAutoCenterOnUserScroll();
  }
}

function centerMessageNodeInContainer(msgId: string, smooth = false): boolean {
  const el = containerRef.value;
  if (!el) return false;
  const node = el.querySelector<HTMLElement>(`[data-msg-id="${msgId}"]`);
  if (!node) return false;
  const elRect = el.getBoundingClientRect();
  const nodeRect = node.getBoundingClientRect();
  const nodeTopInScroll = nodeRect.top - elRect.top + el.scrollTop;
  const targetScrollTop = Math.max(
    0,
    Math.round(nodeTopInScroll - Math.max(24, (el.clientHeight - Math.min(nodeRect.height, el.clientHeight * 0.7)) / 2)),
  );
  stickToBottom.value = false;
  if (smooth && typeof el.scrollTo === "function") {
    el.scrollTo({ top: targetScrollTop, behavior: "smooth" });
  } else {
    el.scrollTop = targetScrollTop;
  }
  const compareGrid = node.closest<HTMLElement>(".mf-compare-grid");
  if (compareGrid) {
    const gridRect = compareGrid.getBoundingClientRect();
    const targetLeft = Math.max(
      0,
      Math.round(
        nodeRect.left -
          gridRect.left +
          compareGrid.scrollLeft -
          Math.max(12, (compareGrid.clientWidth - nodeRect.width) / 2),
      ),
    );
    if (smooth && typeof compareGrid.scrollTo === "function") {
      compareGrid.scrollTo({ left: targetLeft, behavior: "smooth" });
    } else {
      compareGrid.scrollLeft = targetLeft;
    }
  }
  updateScrollIndicators();
  return true;
}

function maybeRecenterAfterDeferredLayout(): void {
  if (!autoCenterTargetId || Date.now() > autoCenterUntil) {
    autoCenterTargetId = null;
    return;
  }
  centerMessageNodeInContainer(autoCenterTargetId, false);
}

function handleDeferredMediaLoad(ev: Event): void {
  const target = ev.target as HTMLElement | null;
  if (target && target.tagName === "IMG") {
    maybeRecenterAfterDeferredLayout();
  }
}

const hasActiveReadingReturn = computed(() =>
  Boolean(store.activeChatId && store.readingReturnByChat[store.activeChatId]),
);

async function handleRestoreReadingReturn(): Promise<void> {
  if (!store.activeChatId) return;
  stopAutoCenterOnUserScroll();
  const res = await store.restoreReadingReturnPosition(store.activeChatId);
  if (res.status === "none") return;
  await nextTick();
  if (res.anchorMessageId) {
    const idx = filteredMessages.value.findIndex((m) => m.id === res.anchorMessageId);
    if (idx >= 0 && (idx < visibleStart.value || idx >= visibleStart.value + WINDOW_SIZE)) {
      visibleStart.value = Math.max(0, idx - Math.floor(WINDOW_SIZE / 3));
      await nextTick();
    }
    const el = containerRef.value;
    const node = el?.querySelector<HTMLElement>(`[data-msg-id="${res.anchorMessageId}"]`);
    if (el && node) {
      const elRect = el.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      const nodeTopInScroll = nodeRect.top - elRect.top + el.scrollTop;
      stickToBottom.value = false;
      el.scrollTop = Math.max(0, nodeTopInScroll - res.anchorOffsetPx);
      updateScrollIndicators();
      return;
    }
  }
  if (containerRef.value) {
    stickToBottom.value = false;
    containerRef.value.scrollTop = Math.max(0, res.scrollTop);
    updateScrollIndicators();
  }
}

async function jumpToPinnedMessage(msgId: string): Promise<void> {
  if (!store.activeChatId) return;
  stickToBottom.value = false;
  await store.locateMessageInChat(store.activeChatId, msgId, captureCurrentReturnAnchor());
}

function isReportCollapsed(id: string): boolean {
  return Boolean(collapsedReports.value[id]);
}

function toggleReportCollapsed(id: string): void {
  collapsedReports.value = {
    ...collapsedReports.value,
    [id]: !collapsedReports.value[id],
  };
}

function startEditReport(msg: ChatMessage): void {
  editingReportId.value = msg.id;
  editingReportDraft.value = msg.summary || "";
}

async function saveEditReport(msg: ChatMessage): Promise<void> {
  await store.updateReportSummary(msg.chatId, msg.id, editingReportDraft.value);
  editingReportId.value = null;
}

async function copyReportSummary(summary: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(summary);
    store.showToast(t("msg.copiedReport"));
  } catch {
    store.showToast(t("msg.copyManualFallback"));
  }
}

async function batchSetExclude(exclude: boolean): Promise<void> {
  if (!store.activeChatId || store.selectedMessageIds.length === 0) return;
  await store.setMessagesExcludeFromContext(store.activeChatId, store.selectedMessageIds, exclude);
  store.exitMessageSelectMode();
}

function openReportFromSelection(): void {
  if (!store.activeChatId || store.selectedMessageIds.length === 0) return;
  const ids = [...store.selectedMessageIds];
  store.exitMessageSelectMode();
  store.openMeetingReportModal({ chatId: store.activeChatId, messageIds: ids });
}

async function exportSelectionMarkdown(): Promise<void> {
  if (!store.activeChatId || store.selectedMessageIds.length === 0) return;
  await store.exportSelectedMessagesToMarkdown(store.activeChatId, store.selectedMessageIds);
}

function isDocExpanded(key: string): boolean {
  return Boolean(expandedDocKeys.value[key]);
}

function toggleDocExpanded(key: string): void {
  expandedDocKeys.value = {
    ...expandedDocKeys.value,
    [key]: !expandedDocKeys.value[key],
  };
}

async function copyDocContent(key: string, content: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(content);
    copiedDocKey.value = key;
    if (copiedDocTimer !== null) window.clearTimeout(copiedDocTimer);
    copiedDocTimer = window.setTimeout(() => {
      if (copiedDocKey.value === key) copiedDocKey.value = null;
      copiedDocTimer = null;
    }, 1500);
  } catch {
    store.showToast(t("msg.copyDocFailed"));
  }
}

const isFilterActive = computed(
  () => store.aiFilterOnlyReports || store.aiFilterBotIds.length > 0,
);
const isGroupView = computed(
  () => !store.isPrivate && store.activeTarget?.kind === "requirement",
);
const isCompareGridMode = computed(
  () =>
    isGroupView.value &&
    store.isCompareViewActive(store.activeChatId) &&
    !store.isSelectingMessages &&
    !store.aiFilterOnlyReports,
);
const groupBotColorMap = computed(() => resolveGroupBotColors(store.bots));

function groupTintStyle(
  botId?: string,
  senderColor?: string,
): Record<string, string> | undefined {
  if (!isGroupView.value) return undefined;
  const tint = resolveMessageBotColor(botId, groupBotColorMap.value, senderColor);
  return {
    "--bot-rgb": tint.rgb,
    "--bot-hex": tint.hex,
  };
}

const activeMessageById = computed(() => {
  const map = new Map<string, ChatMessage>();
  for (const m of store.activeMessages) {
    map.set(m.id, m);
  }
  return map;
});

interface QuoteDisplayInfo {
  sender: string;
  versionTag: string;
  isSelection: boolean;
  isQuoteOnly: boolean;
  isSourceDeleted: boolean;
  canJump: boolean;
  previewText: string;
  fullText: string;
  canExpand: boolean;
}

function resolveQuoteDisplay(msg: ChatMessage): QuoteDisplayInfo | null {
  const q = msg.replyTo;
  if (!q) return null;
  const sourceMsg = q.messageId ? activeMessageById.value.get(q.messageId) : undefined;
  let fullText = "";
  const hasSelection = Boolean(q.selectedText?.trim());
  if (hasSelection) {
    fullText = q.selectedText!.trim();
  } else if (sourceMsg) {
    let rawSource = sourceMsg.text || "";
    if (q.versionId) {
      const matchedVer = getMessageVersions(sourceMsg).find((v) => v.versionId === q.versionId);
      if (matchedVer) rawSource = matchedVer.text;
    } else if (sourceMsg.senderType === "bot") {
      rawSource = getViewingVersion(sourceMsg, store.viewingVersionByMsgId[sourceMsg.id]).version.text;
    }
    const stripped = stripAttachmentTextBlocks(rawSource).trim() || rawSource.trim();
    fullText = sourceMsg.senderType === "bot" ? botReplyText(stripped) : stripped;
  } else {
    fullText = (q.excerpt || "").trim();
  }
  const previewBase = (hasSelection ? q.selectedText! : fullText || q.excerpt || "")
    .replace(/\s+/g, " ")
    .trim();
  const previewText = previewBase || (q.excerpt || "").trim() || t("msg.attachmentPlaceholder");
  const canExpand = Boolean(
    fullText &&
      (fullText.length > 100 ||
        fullText.includes("\n") ||
        fullText.includes("```") ||
        fullText !== previewText),
  );
  const isSourceDeleted = Boolean(q.sourceDeleted);
  return {
    sender: quoteSender(q.senderName || sourceMsg?.senderName || ""),
    versionTag: typeof q.versionIndex === "number" ? `v${q.versionIndex + 1}` : "",
    isSelection: hasSelection,
    isQuoteOnly: Boolean(q.quoteOnly),
    isSourceDeleted,
    canJump: Boolean(q.messageId && !isSourceDeleted),
    previewText,
    fullText: fullText || previewText,
    canExpand,
  };
}

function isQuoteExpanded(msgId: string): boolean {
  return Boolean(expandedQuoteIds.value[msgId]);
}

function toggleQuoteExpanded(msgId: string): void {
  expandedQuoteIds.value = {
    ...expandedQuoteIds.value,
    [msgId]: !expandedQuoteIds.value[msgId],
  };
  void nextTick(() => scheduleRichHydrate());
}

async function jumpToQuotedMessage(msg: ChatMessage): Promise<void> {
  const targetId = msg.replyTo?.messageId;
  if (!targetId || !store.activeChatId) return;
  stickToBottom.value = false;
  await store.locateMessageInChat(
    store.activeChatId,
    targetId,
    captureCurrentReturnAnchor(),
    { bypassViewCheck: !isFilterActive.value },
  );
}

const filteredMessages = computed(() =>
  filterChatMessagesByBots(store.activeMessages, store.aiFilterBotIds, {
    includeUser: store.aiFilterIncludeUser,
    onlyReports: store.aiFilterOnlyReports,
  }),
);
const totalMessages = computed(() => filteredMessages.value.length);
const selectedSet = computed(() => new Set(store.selectedMessageIds));
const visibleSelectedCount = computed(() =>
  filteredMessages.value.reduce((n, m) => n + (selectedSet.value.has(m.id) ? 1 : 0), 0),
);
const isAllSelected = computed(
  () => totalMessages.value > 0 && visibleSelectedCount.value >= totalMessages.value,
);
const renderedMessages = computed(() => {
  const list = filteredMessages.value;
  if (list.length <= WINDOW_SIZE) return list;
  let start = Math.max(0, Math.min(visibleStart.value, list.length - WINDOW_SIZE));
  // Snap backward up to 8 items so multi-bot turns are not sliced apart from their user prompt
  let guard = 0;
  while (start > 0 && guard < 8 && list[start]?.senderType === "bot" && list[start]?.kind !== "context_divider") {
    start -= 1;
    guard += 1;
  }
  return list.slice(start);
});
const hasOlderHidden = computed(
  () =>
    totalMessages.value > renderedMessages.value.length ||
    Boolean(store.activeChatWindowState?.hasMoreBefore),
);
const hasNewerHidden = computed(() => Boolean(store.activeChatWindowState?.hasMoreAfter));

const compareDisplayItems = computed<CompareDisplayItem[]>(() =>
  groupMessagesForDisplay(
    renderedMessages.value,
    isCompareGridMode.value,
    (m) => Boolean(store.peerReviewsByMessageId[m.id]),
  ),
);

const timelineMultiBotTurns = computed(() => {
  const map = new Map<
    string,
    { triggerMessageId?: string; triggerUserText?: string; replies: ChatMessage[] }
  >();
  if (!isGroupView.value || isCompareGridMode.value) return map;
  const groups = groupMessagesForDisplay(
    renderedMessages.value,
    true,
    (m) => Boolean(store.peerReviewsByMessageId[m.id]),
  );
  for (const item of groups) {
    if (item.kind === "compare_group" && item.replies.length >= 2) {
      const last = item.replies[item.replies.length - 1];
      map.set(last.id, {
        triggerMessageId: item.triggerUserMessage?.id,
        triggerUserText: item.triggerUserMessage?.text,
        replies: item.replies,
      });
    }
  }
  return map;
});

const expandedCritiquesByReviewMsgId = ref<Record<string, boolean>>({});

function peerReviewSessionFor(msg: ChatMessage) {
  return store.peerReviewsByMessageId[msg.id] || null;
}

function isPeerReviewCritiquesOpen(msg: ChatMessage): boolean {
  const session = peerReviewSessionFor(msg);
  if (!session) return false;
  const explicit = expandedCritiquesByReviewMsgId.value[msg.id];
  if (explicit !== undefined) return explicit;
  // Default open whenever verdict has not completed so critiques are immediately readable!
  return session.verdict?.status !== "completed";
}

function togglePeerReviewCritiques(msgId: string, currentOpen: boolean): void {
  expandedCritiquesByReviewMsgId.value = {
    ...expandedCritiquesByReviewMsgId.value,
    [msgId]: !currentOpen,
  };
}

function isPeerReviewPlanAdopted(
  chatId: string,
  solRef: { messageId: string; versionId: string },
): boolean {
  const adoption = store.getTurnAdoptionForMessage(chatId, solRef.messageId);
  return (
    adoption.status === "adopted" &&
    adoption.adoptedMessageId === solRef.messageId &&
    (!adoption.adoptedVersionId || adoption.adoptedVersionId === solRef.versionId)
  );
}

const timelinePeerRepliesByMsgId = computed(() => {
  const map = new Map<string, ChatMessage[]>();
  if (!isGroupView.value || isCompareGridMode.value) return map;
  for (const turn of timelineMultiBotTurns.value.values()) {
    for (const r of turn.replies) {
      map.set(r.id, turn.replies);
    }
  }
  return map;
});

function pruneHiddenSelection(): void {
  if (!store.isSelectingMessages || !isFilterActive.value) return;
  const visibleIds = new Set(filteredMessages.value.map((m) => m.id));
  const hiddenSelected = store.selectedMessageIds.filter((id) => !visibleIds.has(id));
  if (hiddenSelected.length > 0) {
    store.setMessagesSelected(hiddenSelected, false);
  }
}

function resetAiFilter(): void {
  store.resetAiFilter();
  pruneHiddenSelection();
}

function syncWindowToBottom(): void {
  visibleStart.value = Math.max(0, filteredMessages.value.length - WINDOW_SIZE);
}

let pagingInFlight = false;

async function loadOlderWindow(): Promise<void> {
  if (pagingInFlight) return;
  const el = containerRef.value;
  const prevHeight = el?.scrollHeight || 0;
  const prevScrollTop = el?.scrollTop || 0;

  if (visibleStart.value > 0) {
    visibleStart.value = Math.max(0, visibleStart.value - 80);
    await nextTick();
    if (el) {
      el.scrollTop = prevScrollTop + (el.scrollHeight - prevHeight);
    }
    return;
  }

  if (store.activeChatWindowState?.hasMoreBefore) {
    pagingInFlight = true;
    try {
      const added = await store.loadOlderChatMessages();
      if (added > 0) {
        visibleStart.value = 0;
        await nextTick();
        if (el) {
          el.scrollTop = prevScrollTop + (el.scrollHeight - prevHeight);
        }
      }
    } finally {
      pagingInFlight = false;
    }
  }
}

async function loadNewerWindow(): Promise<void> {
  if (pagingInFlight || !store.activeChatWindowState?.hasMoreAfter) return;
  pagingInFlight = true;
  try {
    await store.loadNewerChatMessages();
    await nextTick();
    updateScrollIndicators();
  } finally {
    pagingInFlight = false;
  }
}

async function jumpToLatestWindow(): Promise<void> {
  if (pagingInFlight) return;
  pagingInFlight = true;
  try {
    await store.reloadLatestChatWindow();
    stickToBottom.value = true;
    syncWindowToBottom();
    await nextTick();
    scrollToBottom(true);
  } finally {
    pagingInFlight = false;
  }
}

async function handleJumpToBottom(): Promise<void> {
  stopAutoCenterOnUserScroll();
  if (hasNewerHidden.value) {
    await jumpToLatestWindow();
    return;
  }
  stickToBottom.value = true;
  syncWindowToBottom();
  await nextTick();
  scrollToBottom(true);
}

const AI_REPLY_SELECTOR =
  ".mf-msg-row.mf-msg-bot:not(.mf-msg-divider-row), .mf-compare-group, .mf-progress-card";

function updateScrollIndicators(): void {
  const el = containerRef.value;
  if (!el) {
    canScrollTop.value = false;
    canScrollPrevAi.value = false;
    canScrollNextAi.value = false;
    return;
  }
  const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
  const distFromBottom = maxScrollTop - el.scrollTop;
  stickToBottom.value = distFromBottom < 72;
  canScrollTop.value = el.scrollTop > 40 || hasOlderHidden.value;
  const elRect = el.getBoundingClientRect();
  const aiNodes = el.querySelectorAll<HTMLElement>(AI_REPLY_SELECTOR);
  let hasPrevAi = false;
  let hasNextAi = false;
  for (const node of aiNodes) {
    const top = node.getBoundingClientRect().top - elRect.top + el.scrollTop;
    if (top < el.scrollTop - 10) {
      hasPrevAi = true;
    }
    if (el.scrollTop < maxScrollTop - 4 && top > el.scrollTop + 16) {
      hasNextAi = true;
    }
    if (hasPrevAi && hasNextAi) {
      break;
    }
  }
  canScrollPrevAi.value = hasPrevAi || hasOlderHidden.value;
  canScrollNextAi.value = hasNextAi;
}

function scrollToNextAiStart(): void {
  const el = containerRef.value;
  if (!el) return;
  const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
  if (el.scrollTop >= maxScrollTop - 4) return;
  const elRect = el.getBoundingClientRect();
  const nodes = el.querySelectorAll<HTMLElement>(AI_REPLY_SELECTOR);
  let targetTop: number | null = null;
  for (const node of nodes) {
    const top = node.getBoundingClientRect().top - elRect.top + el.scrollTop;
    if (top > el.scrollTop + 16) {
      targetTop = top;
      break;
    }
  }
  if (targetTop !== null) {
    const nextTop = Math.min(maxScrollTop, Math.max(0, targetTop - 8));
    stickToBottom.value = maxScrollTop - nextTop < 72;
    el.scrollTo({ top: nextTop, behavior: "smooth" });
  }
}

async function scrollToPrevAiStart(): Promise<void> {
  const el = containerRef.value;
  if (!el) return;
  const findPrevTarget = (): number | null => {
    const elRect = el.getBoundingClientRect();
    const nodes = el.querySelectorAll<HTMLElement>(AI_REPLY_SELECTOR);
    let targetTop: number | null = null;
    for (const node of nodes) {
      const top = node.getBoundingClientRect().top - elRect.top + el.scrollTop;
      if (top < el.scrollTop - 10) {
        targetTop = top;
      } else {
        break;
      }
    }
    return targetTop;
  };

  let targetTop = findPrevTarget();
  if (targetTop === null && hasOlderHidden.value) {
    await loadOlderWindow();
    await nextTick();
    targetTop = findPrevTarget();
  }
  if (targetTop !== null) {
    stickToBottom.value = false;
    el.scrollTo({ top: Math.max(0, targetTop - 8), behavior: "smooth" });
  } else {
    await scrollToTop();
  }
}

function scrollToBottom(force = false): void {
  const el = containerRef.value;
  if (!el) return;
  if (force || stickToBottom.value) {
    el.scrollTop = el.scrollHeight;
  }
  updateScrollIndicators();
}

async function scrollToTop(): Promise<void> {
  stickToBottom.value = false;
  if (visibleStart.value > 0) {
    visibleStart.value = 0;
    await nextTick();
  }
  const el = containerRef.value;
  if (!el) return;
  el.scrollTo({ top: 0, behavior: "smooth" });
}

function scheduleScrollToBottom(): void {
  if (scrollRafId !== null || typeof window === "undefined") return;
  scrollRafId = window.requestAnimationFrame(() => {
    scrollRafId = null;
    scrollToBottom(true);
  });
}

function scheduleRichHydrate(): void {
  if (typeof window === "undefined") return;
  if (hydrateRafId !== null) window.cancelAnimationFrame(hydrateRafId);
  hydrateRafId = window.requestAnimationFrame(() => {
    hydrateRafId = null;
    void hydrateRichMarkdown(containerRef.value).then(() => {
      maybeRecenterAfterDeferredLayout();
    });
  });
}

function handleScroll(): void {
  if (reportContextMenu.value) {
    closeReportContextMenu();
  }
  if (openReportExportId.value) {
    openReportExportId.value = null;
  }
  if (selectionPopover.value) {
    closeSelectionPopover();
  }
  const el = containerRef.value;
  if (!el) return;
  updateScrollIndicators();
  if (el.scrollTop < 120 && hasOlderHidden.value) {
    void loadOlderWindow();
  } else if (
    hasNewerHidden.value &&
    el.scrollHeight - el.clientHeight - el.scrollTop < 120
  ) {
    void loadNewerWindow();
  }
}

function handleContentClick(ev: MouseEvent): void {
  const target = ev.target as HTMLElement | null;
  if (!target) return;
  const mermaidZoomBtn = target.closest(".mf-mermaid-zoom-btn") as HTMLElement | null;
  if (mermaidZoomBtn) {
    const svg = extractMermaidSvgFromElement(mermaidZoomBtn);
    if (svg) {
      store.openSvgLightbox(svg);
    } else {
      store.showToast(t("msg.mermaidNotReady"));
    }
    return;
  }
  const mermaidExportBtn = target.closest(".mf-mermaid-export-btn") as HTMLElement | null;
  if (mermaidExportBtn) {
    const svg = extractMermaidSvgFromElement(mermaidExportBtn);
    if (svg) {
      const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      downloadSvgMarkup(svg, `moonstone-diagram-${ts}.svg`);
      store.showToast(t("lightbox.exportedSvg"));
    } else {
      store.showToast(t("msg.mermaidNotReady"));
    }
    return;
  }
  const mermaidToggleBtn = target.closest(".mf-mermaid-toggle-btn") as HTMLElement | null;
  if (mermaidToggleBtn) {
    toggleMermaidSource(mermaidToggleBtn);
    return;
  }
  const codeFoldBtn = target.closest(".mf-code-fold-btn, .mf-code-fold-fade") as HTMLElement | null;
  if (codeFoldBtn) {
    toggleCodeBlockFold(codeFoldBtn);
    return;
  }
  const copyBtn = target.closest(".mf-copy-btn") as HTMLElement | null;
  if (copyBtn) {
    void copyCodeFromButton(copyBtn);
  }
}

function startReply(msg: ChatMessage): void {
  const vm = viewingMeta(msg);
  store.replyDraft = {
    messageId: msg.id,
    senderName: vm.version.senderName || msg.senderName,
    excerpt: vm.version.text.replace(/\s+/g, " ").slice(0, 140) || t("msg.attachmentPlaceholder"),
    ...(vm.total > 1 ? { versionId: vm.version.versionId, versionIndex: vm.index } : {}),
  };
}

function startMultiSelectFrom(msg: ChatMessage): void {
  singleDeleteConfirmId.value = null;
  batchConfirmKind.value = null;
  lastSelectedAnchorId.value = msg.id;
  store.enterMessageSelectMode(msg.id);
}

function handleMessageRowClick(ev: MouseEvent, msg: ChatMessage): void {
  if (!store.isSelectingMessages) return;
  const target = ev.target as HTMLElement | null;
  if (target?.closest("a, .mf-copy-btn, .mf-mermaid-toggle-btn")) return;
  ev.preventDefault();
  ev.stopPropagation();
  batchConfirmKind.value = null;

  const all = filteredMessages.value;
  if (ev.shiftKey && lastSelectedAnchorId.value) {
    const anchorIdx = all.findIndex((m) => m.id === lastSelectedAnchorId.value);
    const curIdx = all.findIndex((m) => m.id === msg.id);
    if (anchorIdx >= 0 && curIdx >= 0) {
      const [from, to] = anchorIdx <= curIdx ? [anchorIdx, curIdx] : [curIdx, anchorIdx];
      const rangeIds = all.slice(from, to + 1).map((m) => m.id);
      store.setMessagesSelected(rangeIds, true);
      lastSelectedAnchorId.value = msg.id;
      return;
    }
  }

  store.toggleMessageSelected(msg.id);
  lastSelectedAnchorId.value = msg.id;
}

function toggleSelectAll(): void {
  batchConfirmKind.value = null;
  const visibleIds = filteredMessages.value.map((m) => m.id);
  if (isAllSelected.value) {
    store.setMessagesSelected(visibleIds, false);
  } else {
    store.setMessagesSelected(visibleIds, true);
  }
}

async function confirmBatchDelete(): Promise<void> {
  const mode = batchConfirmKind.value;
  batchConfirmKind.value = null;
  if (mode === "all") {
    await store.clearActiveChatMessages();
  } else if (mode === "selected") {
    await store.deleteSelectedMessages();
  }
}

async function confirmSingleDelete(msgId: string): Promise<void> {
  singleDeleteConfirmId.value = null;
  if (!store.activeChatId) return;
  await store.deleteMessagesByIds(store.activeChatId, [msgId]);
}

function formatElapsed(startedAt: number): string {
  const secs = Math.max(1, Math.floor((nowTick.value - startedAt) / 1000));
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m${secs % 60}s`;
}

function isButtonPending(msg: ChatMessage, command: string): boolean {
  return Boolean(store.pendingButtonKeys[`${msg.id}:${command}`]);
}

function canRegenerateSameBot(msg: ChatMessage): boolean {
  return (
    msg.senderType === "bot" &&
    Boolean(
      msg.botId && store.chatBots.some((b) => b.id === msg.botId && b.api && b.enabled !== false),
    )
  );
}

function canSwitchBotRegenerate(msg: ChatMessage): boolean {
  if (msg.senderType !== "bot") return false;
  if (canRegenerateSameBot(msg)) return true;
  return Boolean(msg.botId && store.bots.some((b) => b.id === msg.botId && b.api));
}

function otherApiBotsForMsg(msg: ChatMessage): BotConfig[] {
  return store.chatBots.filter((b) => b.api && b.enabled !== false && b.id !== msg.botId);
}

function handleSwitchBotRegenerate(msgId: string, ev: Event): void {
  const select = ev.target as HTMLSelectElement;
  const targetBotId = select.value;
  select.value = "";
  if (targetBotId) {
    void store.regenerateBotMessage(msgId, targetBotId);
  }
}

watch(
  () => store.activeChatId,
  async () => {
    closeReportContextMenu();
    openReportExportId.value = null;
    closeSelectionPopover();
    expandedBuildDiffIds.value = {};
    buildDiffSelectedByMsgId.value = {};
    batchConfirmKind.value = null;
    singleDeleteConfirmId.value = null;
    lastSelectedAnchorId.value = null;
    expandedDocKeys.value = {};
    canScrollTop.value = false;
    stickToBottom.value = true;
    syncWindowToBottom();
    await nextTick();
    scrollToBottom(true);
  },
);

watch(
  () =>
    [store.aiFilterBotIds.join(","), store.aiFilterIncludeUser, store.aiFilterOnlyReports] as const,
  async () => {
    pruneHiddenSelection();
    syncWindowToBottom();
    await nextTick();
    if (stickToBottom.value) {
      scrollToBottom(true);
    } else {
      updateScrollIndicators();
    }
  },
);

watch(
  () => store.isSelectingMessages,
  (selecting) => {
    if (!selecting) {
      batchConfirmKind.value = null;
      lastSelectedAnchorId.value = null;
    } else {
      singleDeleteConfirmId.value = null;
    }
  },
);

watch(
  () => store.chatScrollToBottomSeq,
  async () => {
    stopAutoCenterOnUserScroll();
    stickToBottom.value = true;
    syncWindowToBottom();
    await nextTick();
    scrollToBottom(true);
    scheduleScrollToBottom();
  },
);

watch(
  () => [
    filteredMessages.value.length,
    store.activeProgressList.length,
    store.activeProgressList
      .map((p) => `${p.streamingText?.length || 0}:${p.streamingReasoning?.length || 0}`)
      .join(","),
  ],
  async () => {
    if (stickToBottom.value) {
      syncWindowToBottom();
      await nextTick();
      scheduleScrollToBottom();
    }
  },
);

watch(
  () => store.highlightedMessageId,
  async (msgId) => {
    if (!msgId) return;
    const idx = filteredMessages.value.findIndex((m) => m.id === msgId);
    if (idx >= 0) {
      if (idx < visibleStart.value || idx >= visibleStart.value + WINDOW_SIZE) {
        visibleStart.value = Math.max(0, idx - Math.floor(WINDOW_SIZE / 3));
      }
    }
    await nextTick();
    if (centerMessageNodeInContainer(msgId, true)) {
      autoCenterTargetId = msgId;
      autoCenterUntil = Date.now() + 2600;
    }
  },
);

watch(
  () => [
    store.activeChatId,
    renderedMessages.value.length,
    renderedMessages.value
      .map((m) => `${m.id}:${m.text.length}:${m.summary?.length || 0}`)
      .join("|"),
    Object.keys(collapsedReports.value)
      .map((k) => `${k}:${collapsedReports.value[k] ? 1 : 0}`)
      .join(","),
    editingReportId.value,
    store.themeMode,
    isCompareGridMode.value,
  ],
  async () => {
    await nextTick();
    scheduleRichHydrate();
    updateScrollIndicators();
  },
);

onMounted(() => {
  store.registerScrollAnchorReader(captureCurrentReturnAnchor);
  document.addEventListener("mousedown", handleGlobalReportMenuMouseDown);
  document.addEventListener("keydown", handleGlobalReportMenuKeydown);
  containerRef.value?.addEventListener("load", handleDeferredMediaLoad, true);
  containerRef.value?.addEventListener("wheel", stopAutoCenterOnUserScroll, { passive: true });
  containerRef.value?.addEventListener("touchmove", stopAutoCenterOnUserScroll, { passive: true });
  containerRef.value?.addEventListener("keydown", handleScrollKeyIntent);
  syncWindowToBottom();
  void nextTick(() => {
    scrollToBottom(true);
    scheduleRichHydrate();
  });
  tickTimer = window.setInterval(() => {
    if (store.activeProgressList.length > 0) {
      nowTick.value = Date.now();
    }
  }, 1000);
  if (containerRef.value && typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      if (autoCenterTargetId && Date.now() <= autoCenterUntil) {
        maybeRecenterAfterDeferredLayout();
      } else if (stickToBottom.value) {
        scrollToBottom(true);
      } else {
        updateScrollIndicators();
      }
    });
    resizeObserver.observe(containerRef.value);
  }
});

onBeforeUnmount(() => {
  store.registerScrollAnchorReader(null);
  document.removeEventListener("mousedown", handleGlobalReportMenuMouseDown);
  document.removeEventListener("keydown", handleGlobalReportMenuKeydown);
  containerRef.value?.removeEventListener("load", handleDeferredMediaLoad, true);
  containerRef.value?.removeEventListener("wheel", stopAutoCenterOnUserScroll);
  containerRef.value?.removeEventListener("touchmove", stopAutoCenterOnUserScroll);
  containerRef.value?.removeEventListener("keydown", handleScrollKeyIntent);
  if (tickTimer !== null) window.clearInterval(tickTimer);
  if (scrollRafId !== null) window.cancelAnimationFrame(scrollRafId);
  if (hydrateRafId !== null) window.cancelAnimationFrame(hydrateRafId);
  if (copiedDocTimer !== null) window.clearTimeout(copiedDocTimer);
  resizeObserver?.disconnect();
});
</script>

<template>
  <div class="mf-message-stage">
  <div ref="containerRef" class="mf-message-list" @scroll="handleScroll" @click="handleContentClick" @mouseup="updateSelectionPopoverFromMouseUp">
    <!-- Sticky Multi-Select Batch Deletion Bar -->
    <div v-if="store.isSelectingMessages" class="mf-multiselect-bar" @click.stop>
      <div class="mf-multiselect-info">
        <span class="mf-multiselect-badge">
          {{ t("msg.selectedCount", { count: store.selectedMessageIds.length, total: totalMessages }) }}
        </span>
      </div>

      <div v-if="batchConfirmKind" class="mf-multiselect-actions">
        <span class="mf-multiselect-confirm-text">
          {{
            batchConfirmKind === "all"
              ? t("msg.confirmClearAll", { count: totalMessages })
              : t("msg.confirmDeleteSelected", { count: store.selectedMessageIds.length })
          }}
        </span>
        <button type="button" class="mf-mini-btn" @click="batchConfirmKind = null">{{ t("common.cancel") }}</button>
        <button type="button" class="mf-mini-btn danger" @click="confirmBatchDelete">
          {{ t("common.confirmDelete") }}
        </button>
      </div>

      <div v-else class="mf-multiselect-actions">
        <button type="button" class="mf-mini-btn" @click="toggleSelectAll">
          {{ isAllSelected ? t("common.deselectAll") : t("common.selectAll") }}
        </button>
        <button
          type="button"
          class="mf-mini-btn"
          :disabled="store.selectedMessageIds.length === 0"
          @click="batchSetExclude(true)"
        >
          {{ t("msg.batchExclude") }}
        </button>
        <button
          type="button"
          class="mf-mini-btn"
          :disabled="store.selectedMessageIds.length === 0"
          @click="batchSetExclude(false)"
        >
          {{ t("msg.batchRestore") }}
        </button>
        <button
          type="button"
          class="mf-mini-btn"
          :disabled="store.selectedMessageIds.length === 0"
          @click="openReportFromSelection"
        >
          📋 {{ t("msg.batchReport") }}
        </button>
        <button
          type="button"
          class="mf-mini-btn"
          :disabled="store.selectedMessageIds.length === 0"
          @click="exportSelectionMarkdown"
        >
          {{ t("msg.batchExportMd") }}
        </button>
        <button
          type="button"
          class="mf-mini-btn"
          :disabled="totalMessages === 0 || isFilterActive"
          @click="batchConfirmKind = 'all'"
        >
          {{ t("msg.batchClearAll") }}
        </button>
        <button
          type="button"
          class="mf-mini-btn danger"
          :disabled="store.selectedMessageIds.length === 0"
          @click="batchConfirmKind = 'selected'"
        >
          {{ t("msg.batchDelete", { count: store.selectedMessageIds.length }) }}
        </button>
        <button type="button" class="mf-mini-btn" @click="store.exitMessageSelectMode()">
          {{ t("common.done") }}
        </button>
      </div>
    </div>

    <div v-if="hasActiveReadingReturn" class="mf-pinned-bar" style="display: flex; align-items: center; justify-content: space-between; padding: 6px 12px">
      <button
        type="button"
        class="mf-mini-btn primary"
        @click="void handleRestoreReadingReturn()"
      >
        {{ t("outline.returnBanner") }}
      </button>
      <button
        type="button"
        class="mf-icon-btn"
        :title="t('outline.returnDismissTitle')"
        @click="store.dismissReadingReturnPosition()"
      >
        ✕
      </button>
    </div>

    <div v-if="pinnedMessages.length > 0" class="mf-pinned-bar">
      <div class="mf-pinned-bar-head">
        <button
          type="button"
          class="mf-pinned-toggle"
          @click="pinnedBarExpanded = !pinnedBarExpanded"
        >
          <span>{{ pinnedBarExpanded ? "▾" : "▸" }}</span>
          <span>{{ t("msg.pinnedBarTitle", { count: pinnedMessages.length }) }}</span>
        </button>
        <div class="mf-pinned-head-actions">
          <button
            v-if="canConsolidatePinned"
            type="button"
            class="mf-mini-btn primary"
            :title="t('msg.pinnedConsolidateAllTitle')"
            @click="store.openConsolidatePinnedToBg(store.activeChatId)"
          >
            {{ t("msg.pinnedConsolidateAll") }}
          </button>
        </div>
      </div>
      <div v-if="pinnedBarExpanded" class="mf-pinned-list">
        <div v-for="pm in pinnedMessages" :key="pm.id" class="mf-pinned-item">
          <button
            type="button"
            class="mf-pinned-jump"
            :title="t('msg.pinnedJumpTitle')"
            @click="jumpToPinnedMessage(pm.id)"
          >
            <span class="mf-pinned-sender">{{ senderLabel(pm) }}</span>
            <span class="mf-pinned-snippet">{{
              pm.summary?.trim() || pm.text.replace(/\s+/g, " ").slice(0, 96)
            }}</span>
          </button>
          <div class="mf-pinned-item-actions">
            <button
              v-if="canConsolidatePinned"
              type="button"
              class="mf-msg-action-btn"
              :title="t('msg.pinnedConsolidateOneTitle')"
              @click="store.openConsolidatePinnedToBg(store.activeChatId, pm.id)"
            >
              📥
            </button>
            <button
              type="button"
              class="mf-msg-action-btn"
              :title="t('msg.unpin')"
              @click="store.toggleMessagePin(pm.chatId, pm.id)"
            >
              ✕
            </button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="hasOlderHidden" class="mf-load-older">
      <button type="button" class="mf-mini-btn" @click="loadOlderWindow">{{ t("msg.loadOlder") }}</button>
    </div>

    <div v-if="!store.activeTarget && store.activeProgressList.length === 0" class="mf-empty-chat">
      <div class="mf-empty-emblem">
        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M14.2 4.6a7.6 7.6 0 1 0 3.7 13.5 6.4 6.4 0 1 1-3.7-13.5Z"
            fill="currentColor"
            fill-opacity="0.28"
            stroke="currentColor"
            stroke-width="1.45"
            stroke-linejoin="round"
          />
          <circle
            cx="13.2"
            cy="12.2"
            r="3.2"
            fill="currentColor"
            fill-opacity="0.94"
          />
          <path
            d="M18.4 5.2l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55.55-1.45Z"
            fill="currentColor"
          />
        </svg>
      </div>
      <div class="mf-empty-title">{{ t("app.emptyTitle") }}</div>
      <div class="mf-empty-sub">
        {{ t("app.emptySubtitle") }}
      </div>
      <div class="mf-empty-actions">
        <button type="button" class="mf-btn primary" @click="store.openOnboardingWizard()">
          {{ t("onboard.openBtn") }}
        </button>
        <button type="button" class="mf-btn" @click="emit('open-project-modal')">
          {{ t("app.newProject") }}
        </button>
        <button type="button" class="mf-btn" @click="emit('open-import-projects')">
          {{ t("app.importProject") }}
        </button>
      </div>
    </div>

    <div v-else-if="renderedMessages.length === 0 && store.activeProgressList.length === 0 && isFilterActive" class="mf-empty-chat">
      <div class="mf-empty-title">
        {{ store.aiFilterOnlyReports ? t("msg.filterReportsEmptyTitle") : t("msg.filterEmptyTitle") }}
      </div>
      <div class="mf-empty-sub">
        {{ store.aiFilterOnlyReports ? t("msg.filterReportsEmptySub") : t("msg.filterEmptySub") }}
      </div>
      <button type="button" class="mf-btn primary" @click="resetAiFilter">{{ t("msg.showAllMessages") }}</button>
    </div>

    <div v-else-if="renderedMessages.length === 0 && store.activeProgressList.length === 0" class="mf-empty-chat">
      <div class="mf-empty-emblem">
        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M14.2 4.6a7.6 7.6 0 1 0 3.7 13.5 6.4 6.4 0 1 1-3.7-13.5Z"
            fill="currentColor"
            fill-opacity="0.28"
            stroke="currentColor"
            stroke-width="1.45"
            stroke-linejoin="round"
          />
          <circle
            cx="13.2"
            cy="12.2"
            r="3.2"
            fill="currentColor"
            fill-opacity="0.94"
          />
          <path
            d="M18.4 5.2l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55.55-1.45Z"
            fill="currentColor"
          />
        </svg>
      </div>
      <div class="mf-empty-title">{{ t("msg.readyTitle") }}</div>
      <div v-if="store.activeBot?.api" class="mf-empty-sub">
        {{
          isDirect(store.activeBot.api.provider)
            ? t("msg.readyDirect", { name: store.activeBot.name })
            : t("msg.readyApi", { name: store.activeBot.name })
        }}
      </div>
      <div v-else class="mf-empty-sub">
        {{ t("msg.readyDefault") }}
      </div>
    </div>

    <template v-for="item in compareDisplayItems" :key="item.kind === 'compare_group' ? item.key : item.message.id">
      <div v-if="item.kind === 'compare_group'" class="mf-compare-group">
          <div class="mf-compare-bar">
            <div style="display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0">
              <span>{{ t("msg.compareBanner", { count: item.replies.length }) }}</span>
              <button
                v-if="item.triggerUserMessage && resolveQuoteDisplay(item.triggerUserMessage)"
                type="button"
                class="mf-quote-btn"
                data-testid="compare-bar-quote-pill"
                :title="resolveQuoteDisplay(item.triggerUserMessage)!.previewText"
                @click.stop="
                  resolveQuoteDisplay(item.triggerUserMessage)!.canJump
                    ? void jumpToQuotedMessage(item.triggerUserMessage!)
                    : toggleQuoteExpanded(item.triggerUserMessage!.id)
                "
              >
                {{
                  t("msg.compareQuoteBadge", {
                    sender: resolveQuoteDisplay(item.triggerUserMessage)!.sender,
                  })
                }}
              </button>
            </div>
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
              <button
                type="button"
                class="mf-mini-btn"
                data-testid="open-peer-review-btn"
                @click="
                  store.openPeerReviewModal({
                    chatId: store.activeChatId || '',
                    triggerMessageId: item.triggerUserMessage?.id,
                    triggerUserText: item.triggerUserMessage?.text,
                    replies: item.replies,
                  })
                "
              >
                {{ t("msg.peerReviewBtn") }}
              </button>
              <button
                type="button"
                class="mf-mini-btn primary"
                @click="
                  store.openJudgeModal({
                    chatId: store.activeChatId || '',
                    triggerUserText: item.triggerUserMessage?.text,
                    replies: item.replies,
                  })
                "
              >
                {{ t("msg.quickJudgeBtn") }}
              </button>
            </div>
          </div>
          <div class="mf-compare-grid">
            <div
              v-for="msg in item.replies"
              :key="msg.id"
              :data-msg-id="msg.id"
              class="mf-compare-col mf-group-bot-tint"
              :class="{ 'mf-msg-excluded': Boolean(msg.excludeFromContext), highlighted: store.highlightedMessageId === msg.id }"
              :style="groupTintStyle(msg.botId, msg.senderColor)"
            >
              <div class="mf-compare-col-head">
                <div class="mf-compare-col-title">
                  <BotAvatar :bot-id="msg.botId" :fallback="msg.senderAvatar" :color="msg.senderColor" />
                  <span class="mf-sender-name" :title="senderLabel(msg)">{{ senderLabel(msg) }}</span>
                  <span class="mf-msg-time">{{ formatTime(msg.createdAt) }}</span>
                </div>
                <div class="mf-compare-col-actions">
                  <button
                    v-if="item.replies.length >= 2"
                    type="button"
                    class="mf-msg-action-btn"
                    :class="{ 'is-adopted': isReplyAdopted(msg, item.replies) }"
                    :title="isReplyAdopted(msg, item.replies) ? t('msg.undoAdoptTitle') : t('msg.adoptSolutionTitle')"
                    @click.stop="handleAdoptOrUndoClick(msg, item.replies)"
                  >
                    {{
                      isReplyWaitingSync(msg)
                        ? t("msg.adoptWaitingSync")
                        : isReplyAdopted(msg, item.replies)
                          ? t("msg.adoptedBtn")
                          : t("msg.adoptBtn")
                    }}
                  </button>
                  <button
                    type="button"
                    class="mf-msg-action-btn"
                    @click.stop="startReply(msg)"
                  >
                    {{ t("msg.replyBtn") }}
                  </button>
                  <button
                    type="button"
                    class="mf-msg-action-btn"
                    :title="msg.pinned ? t('msg.unpin') : t('msg.pin')"
                    @click.stop="store.toggleMessagePin(msg.chatId, msg.id)"
                  >
                    {{ msg.pinned ? t("msg.pinnedBtn") : t("msg.pinBtn") }}
                  </button>
                  <button
                    v-if="canForkTopic"
                    type="button"
                    class="mf-msg-action-btn"
                    :title="t('msg.forkTopicTitle')"
                    @click.stop="store.forkTopicFromMessage(msg.chatId, msg.id)"
                  >
                    {{ t("msg.forkBtn") }}
                  </button>
                  <button
                    type="button"
                    class="mf-msg-action-btn"
                    @click.stop="store.toggleMessageExcludeFromContext(msg.chatId, msg.id)"
                  >
                    {{ msg.excludeFromContext ? t("msg.includeBtn") : t("msg.excludeBtn") }}
                  </button>
                </div>
              </div>
              <div
                v-if="resolveQuoteDisplay(msg)"
                class="mf-quote-box"
                :class="{ 'is-expandable': resolveQuoteDisplay(msg)!.canExpand, 'is-expanded': isQuoteExpanded(msg.id) }"
                data-testid="message-quote-card"
                @click.stop
              >
                <div class="mf-quote-head">
                  <div class="mf-quote-meta">
                    <span class="mf-quote-sender">↩ {{ resolveQuoteDisplay(msg)!.sender }}</span>
                    <span v-if="resolveQuoteDisplay(msg)!.versionTag" class="mf-quote-tag">
                      {{ resolveQuoteDisplay(msg)!.versionTag }}
                    </span>
                    <span v-if="resolveQuoteDisplay(msg)!.isSelection" class="mf-quote-tag">
                      {{ t("msg.quoteSelectionTag") }}
                    </span>
                    <span v-if="resolveQuoteDisplay(msg)!.isQuoteOnly" class="mf-quote-tag">
                      {{ t("msg.quoteOnlyTag") }}
                    </span>
                    <span v-if="resolveQuoteDisplay(msg)!.isSourceDeleted" class="mf-quote-tag">
                      {{ t("msg.quoteDeletedTag") }}
                    </span>
                  </div>
                  <div class="mf-quote-actions">
                    <button
                      v-if="resolveQuoteDisplay(msg)!.canExpand"
                      type="button"
                      class="mf-quote-btn"
                      data-testid="quote-expand-toggle-btn"
                      @click.stop="toggleQuoteExpanded(msg.id)"
                    >
                      {{ isQuoteExpanded(msg.id) ? t("msg.quoteCollapseBtn") : t("msg.quoteExpandBtn") }}
                    </button>
                    <button
                      v-if="resolveQuoteDisplay(msg)!.canJump"
                      type="button"
                      class="mf-quote-btn"
                      data-testid="quote-jump-source-btn"
                      :title="t('msg.quoteJumpTitle')"
                      @click.stop="void jumpToQuotedMessage(msg)"
                    >
                      {{ t("msg.quoteJumpBtn") }}
                    </button>
                  </div>
                </div>
                <div
                  v-if="isQuoteExpanded(msg.id)"
                  class="mf-quote-expanded-body"
                  data-testid="quote-expanded-body"
                >
                  <!-- eslint-disable-next-line vue/no-v-html -->
                  <div class="mf-markdown" v-html="renderMarkdown(resolveQuoteDisplay(msg)!.fullText)" />
                </div>
                <div
                  v-else
                  class="mf-quote-text"
                  @click.stop="resolveQuoteDisplay(msg)!.canExpand && toggleQuoteExpanded(msg.id)"
                >
                  {{ resolveQuoteDisplay(msg)!.previewText }}
                </div>
              </div>

              <div v-if="undoConfirmMsgId === msg.id" class="mf-undo-adopt-bar" @click.stop>
                <span>
                  {{
                    undoPreviewNames(msg).length > 0
                      ? t("msg.undoAdoptConfirmHint", { names: undoPreviewNames(msg).join("、") })
                      : t("msg.undoAdoptConfirmNone")
                  }}
                </span>
                <div class="mf-settings-actions-inline">
                  <button type="button" class="mf-mini-btn" @click="undoConfirmMsgId = null">
                    {{ t("common.cancel") }}
                  </button>
                  <button type="button" class="mf-mini-btn primary" @click="void confirmUndoAdoption(msg)">
                    {{ t("msg.undoAdoptConfirmBtn") }}
                  </button>
                </div>
              </div>

              <div v-if="viewingMeta(msg).total > 1" class="mf-version-bar" @click.stop>
                <button
                  type="button"
                  class="mf-version-nav-btn"
                  :disabled="viewingMeta(msg).index <= 0"
                  :title="t('msg.versionPrevTitle')"
                  @click="stepReplyVersion(msg, -1)"
                >
                  ‹
                </button>
                <strong>{{ viewingMeta(msg).index + 1 }} / {{ viewingMeta(msg).total }}</strong>
                <button
                  type="button"
                  class="mf-version-nav-btn"
                  :disabled="viewingMeta(msg).index >= viewingMeta(msg).total - 1"
                  :title="t('msg.versionNextTitle')"
                  @click="stepReplyVersion(msg, 1)"
                >
                  ›
                </button>
                <span>{{ viewingMeta(msg).version.senderName }}</span>
                <span v-if="viewingMeta(msg).version.modelName">· {{ viewingMeta(msg).version.modelName }}</span>
                <span>· {{ formatTime(viewingMeta(msg).version.createdAt) }}</span>
                <span
                  class="mf-version-pill"
                  :class="viewingMeta(msg).isActive ? 'active' : 'history'"
                >
                  {{ viewingMeta(msg).isActive ? t("msg.versionActiveBadge") : t("msg.versionHistoryBadge") }}
                </span>
                <button
                  v-if="!viewingMeta(msg).isActive"
                  type="button"
                  class="mf-mini-btn primary"
                  @click="void store.setActiveReplyVersionInChat(msg.chatId, msg.id, viewingMeta(msg).version.versionId)"
                >
                  {{ t("msg.versionSetActiveBtn") }}
                </button>
              </div>

              <details v-if="viewingMeta(msg).version.reasoning" class="mf-reasoning-box">
                <summary>💭 {{ viewingMeta(msg).version.reasoning!.length }} chars</summary>
                <!-- eslint-disable-next-line vue/no-v-html -->
                <div class="mf-markdown mf-reasoning-body" v-html="renderMarkdown(viewingMeta(msg).version.reasoning!)" />
              </details>
              <!-- eslint-disable-next-line vue/no-v-html -->
              <div v-if="viewingMeta(msg).version.text" class="mf-markdown" v-html="renderMarkdown(botReplyText(viewingMeta(msg).version.text))" />
              <!-- Auto Readonly Git Diff Summary Card after Build-Mode Turn -->
        <div
          v-if="activeBuildDiff(msg)"
          class="mf-build-diff-card"
          @click.stop
        >
          <div class="mf-build-diff-head">
            <span class="mf-build-diff-title">
              📝 {{ buildDiffCardTitleText(activeBuildDiff(msg)!) }}
            </span>
            <div class="mf-build-diff-actions">
              <button
                v-if="activeBuildDiff(msg)!.files.length > 0"
                type="button"
                class="mf-mini-btn"
                @click="toggleBuildDiffExpanded(buildDiffStateKey(msg))"
              >
                {{
                  isBuildDiffExpanded(buildDiffStateKey(msg))
                    ? t("msg.collapse")
                    : t("msg.buildDiffViewBtn")
                }}
              </button>
              <button
                v-if="
                  activeBuildDiff(msg)!.files.length > 0 ||
                  activeBuildDiff(msg)!.outcome === 'head_or_branch_changed'
                "
                type="button"
                class="mf-mini-btn primary"
                :title="t('msg.buildDiffReviewTitle')"
                @click="sendBuildDiffForReview(msg)"
              >
                🔍 {{ t("msg.buildDiffReviewBtn") }}
              </button>
            </div>
          </div>

          <div
            v-if="(activeBuildDiff(msg)!.outOfScopeCount ?? 0) > 0"
            class="mf-build-diff-alert danger"
          >
            {{
              t("msg.buildDiffOutOfScopeAlert", {
                count: activeBuildDiff(msg)!.outOfScopeCount ?? 0,
              })
            }}
          </div>

          <div
            v-if="
              activeBuildDiff(msg)!.beforeBranch &&
              activeBuildDiff(msg)!.branch &&
              activeBuildDiff(msg)!.beforeBranch !== activeBuildDiff(msg)!.branch
            "
            class="mf-build-diff-alert warn"
          >
            {{
              t("msg.buildDiffBranchChangeBanner", {
                before: activeBuildDiff(msg)!.beforeBranch || "",
                after: activeBuildDiff(msg)!.branch,
              })
            }}
          </div>

          <div
            v-if="
              activeBuildDiff(msg)!.beforeHeadOid !== undefined &&
              activeBuildDiff(msg)!.afterHeadOid !== undefined &&
              activeBuildDiff(msg)!.beforeHeadOid !== activeBuildDiff(msg)!.afterHeadOid
            "
            class="mf-build-diff-alert warn"
          >
            {{
              t("msg.buildDiffHeadChangeBanner", {
                before: formatShortOid(activeBuildDiff(msg)!.beforeHeadOid),
                after: formatShortOid(activeBuildDiff(msg)!.afterHeadOid),
              })
            }}
          </div>

          <div
            v-if="
              activeBuildDiff(msg)!.uncertainReasons &&
              activeBuildDiff(msg)!.uncertainReasons!.length > 0
            "
            class="mf-build-diff-alert warn"
          >
            {{
              t("msg.buildDiffUncertainBanner", {
                reasons: formatUncertainReasons(activeBuildDiff(msg)!.uncertainReasons),
              })
            }}
          </div>

          <div
            v-if="
              activeBuildDiff(msg)!.outcome === 'no_net_change' &&
              activeBuildDiff(msg)!.files.length === 0
            "
            class="mf-build-diff-audit-note"
          >
            {{ t("msg.buildDiffNoNetBody") }}
          </div>

          <div v-if="activeBuildDiff(msg)!.files.length > 0" class="mf-build-diff-files">
            <label
              v-for="f in activeBuildDiff(msg)!.files"
              :key="f.relPath"
              class="mf-build-diff-file-chip"
              :class="{
                'is-unchanged': f.category === 'preexisting_unchanged',
                'is-out-of-scope': Boolean(f.outOfScope),
              }"
              :title="f.relPath"
            >
              <input
                type="checkbox"
                :checked="isBuildDiffFileSelected(msg, f)"
                @change="toggleBuildDiffFileSelected(msg, f)"
              />
              <span class="mf-build-diff-chip-path">{{ f.relPath }}</span>
              <span
                v-if="buildDiffCategoryLabel(f)"
                class="mf-build-diff-badge"
                :class="buildDiffCategoryClass(f)"
              >
                {{ buildDiffCategoryLabel(f) }}
              </span>
              <span
                v-if="buildDiffScopeLabel(f)"
                class="mf-build-diff-badge"
              >
                {{ buildDiffScopeLabel(f) }}
              </span>
              <span
                v-if="f.outOfScope"
                class="mf-build-diff-badge danger"
              >
                {{ t("msg.buildDiffOutOfScopeTag") }}
              </span>
              <span
                v-if="f.mixedChange"
                class="mf-build-diff-badge changed"
              >
                {{ t("msg.buildDiffMixedTag") }}
              </span>
            </label>
          </div>

          <div
            v-if="
              isBuildDiffExpanded(buildDiffStateKey(msg)) &&
              activeBuildDiff(msg)!.files.length > 0
            "
            class="mf-build-diff-body"
          >
            <div
              v-for="f in activeBuildDiff(msg)!.files"
              :key="`diff_${f.relPath}`"
              class="mf-build-diff-file-block"
            >
              <div class="mf-build-diff-file-name">
                <span>{{ f.relPath }}</span>
                <span class="mf-build-diff-actions">
                  <span
                    v-if="buildDiffCategoryLabel(f)"
                    class="mf-build-diff-badge"
                    :class="buildDiffCategoryClass(f)"
                  >
                    {{ buildDiffCategoryLabel(f) }}
                  </span>
                  <span
                    v-if="buildDiffScopeLabel(f, true)"
                    class="mf-build-diff-badge"
                  >
                    {{ buildDiffScopeLabel(f, true) }}
                  </span>
                  <span
                    v-if="f.outOfScope"
                    class="mf-build-diff-badge danger"
                  >
                    {{ t("msg.buildDiffOutOfScopeTag") }}
                  </span>
                  <span
                    v-if="f.mixedChange"
                    class="mf-build-diff-badge changed"
                  >
                    {{ t("msg.buildDiffMixedTag") }}
                  </span>
                </span>
              </div>
              <pre class="mf-build-diff-pre"><code>{{ f.content }}</code></pre>
            </div>
          </div>

          <div
            v-if="activeBuildDiff(msg)!.filteredSensitiveCount > 0"
            class="mf-build-diff-audit-note"
          >
            🛡
            {{
              t("msg.buildDiffFilteredSensitive", {
                count: activeBuildDiff(msg)!.filteredSensitiveCount,
              })
            }}
          </div>
          <div
            v-if="activeBuildDiff(msg)!.kind === 'snapshot_v2'"
            class="mf-build-diff-audit-note"
          >
            {{ t("msg.buildDiffAuditNote") }}
          </div>
        </div>

        <div v-if="msg.usage || msg.durationMs || msg.modelName" class="mf-usage-meta">
                {{ formatUsageSummary(msg.usage, msg.durationMs, msg.modelName) }}
              </div>
            </div>
          </div>
      </div>

      <template v-else>
    <div
      v-for="msg in [item.message]"
      :key="msg.id"
      :data-msg-id="msg.id"
      class="mf-msg-row"
      :class="[
        `mf-msg-${msg.senderType}`,
        {
          'mf-msg-divider-row': msg.kind === 'context_divider',
          'mf-group-bot-tint': isGroupView && msg.senderType === 'bot' && msg.kind !== 'context_divider',
          'mf-msg-excluded': Boolean(msg.excludeFromContext),
          highlighted: store.highlightedMessageId === msg.id,
          'select-mode': store.isSelectingMessages,
          selected: store.isSelectingMessages && selectedSet.has(msg.id),
        },
      ]"
      :style="
        isGroupView && msg.senderType === 'bot' && msg.kind !== 'context_divider'
          ? groupTintStyle(msg.botId, msg.senderColor)
          : undefined
      "
      @click="handleMessageRowClick($event, msg)"
    >
      <template v-if="msg.kind === 'context_divider'">
        <div
          v-if="msg.summary?.trim()"
          class="mf-report-card"
          @click.stop
          @contextmenu="openReportContextMenu($event, msg)"
        >
          <div class="mf-report-card-head">
            <div class="mf-report-card-title">
              <span>{{ msg.summaryMode === "compact" ? "🗜" : "📋" }}</span>
              <strong>{{ msg.compactedCount != null ? msgText("messages", msg.summaryMode === "compact" ? msgText("summary") : msgText("reportLabel"), msg.compactedCount) : t("composer.meetingReport") }}</strong>
              <span v-if="msg.useAsContextAnchor" class="mf-report-anchor-badge">
                {{ t("msg.anchorBadge") }}
              </span>
              <span v-else class="mf-ext-scope-badge">{{ t("msg.docOnlyBadge") }}</span>
            </div>
            <div class="mf-report-card-actions">
              <button
                type="button"
                class="mf-mini-btn"
                @click="toggleReportCollapsed(msg.id)"
              >
                {{ isReportCollapsed(msg.id) ? t("msg.expand") : t("msg.collapse") }}
              </button>
              <button
                type="button"
                class="mf-mini-btn"
                :class="{ primary: msg.useAsContextAnchor }"
                :title="t('msg.toggleAnchorTitle')"
                @click="store.toggleReportAnchor(msg.chatId, msg.id)"
              >
                {{ msg.useAsContextAnchor ? t("msg.unsetAnchor") : t("msg.setAnchor") }}
              </button>
              <button
                type="button"
                class="mf-mini-btn"
                @click="copyReportSummary(msg.summary || '')"
              >
                {{ t("msg.copyBtn") }}
              </button>
              <div class="mf-report-export-wrap">
                <button
                  type="button"
                  class="mf-mini-btn"
                  @click.stop="toggleReportExportMenu(msg.id)"
                >
                  📤 {{ t("msg.exportContentBtn") }} ▾
                </button>
                <div
                  v-if="openReportExportId === msg.id"
                  class="mf-report-export-menu"
                  @click.stop
                >
                  <button
                    type="button"
                    class="mf-context-menu-item"
                    @click="void handleExportReportMarkdown(msg)"
                  >
                    <span>📝 {{ t("msg.exportFormatMd") }}</span>
                  </button>
                  <button
                    type="button"
                    class="mf-context-menu-item"
                    @click="void handleExportReportPdf(msg)"
                  >
                    <span>📄 {{ t("msg.exportFormatPdf") }}</span>
                  </button>
                </div>
              </div>
              <button
                type="button"
                class="mf-mini-btn"
                :title="t('msg.appendToBgTitle')"
                @click="store.openAppendToProjectBg(msg.chatId, msg.summary || '')"
              >
                {{ t("msg.appendToBg") }}
              </button>
              <button
                type="button"
                class="mf-mini-btn"
                :title="t('msg.editReportTitle')"
                @click="startEditReport(msg)"
              >
                ✏️ {{ t("common.edit") }}
              </button>
              <button
                type="button"
                class="mf-mini-btn danger"
                :title="t('msg.deleteReportTitle')"
                @click="confirmSingleDelete(msg.id)"
              >
                🗑
              </button>
            </div>
          </div>

          <div v-if="!isReportCollapsed(msg.id)" class="mf-report-card-body">
            <template v-if="editingReportId === msg.id">
              <textarea
                v-model="editingReportDraft"
                rows="10"
                class="mf-textarea-field"
              />
              <div class="mf-report-edit-actions">
                <button type="button" class="mf-mini-btn" @click="editingReportId = null">
                  {{ t("common.cancel") }}
                </button>
                <button type="button" class="mf-mini-btn primary" @click="saveEditReport(msg)">
                  {{ t("msg.saveRevision") }}
                </button>
              </div>
            </template>
            <!-- eslint-disable-next-line vue/no-v-html -->
            <div v-else class="mf-markdown" v-html="renderMarkdown(msg.summary)" />
          </div>
        </div>

        <div v-else class="mf-context-divider">
          <span class="mf-context-divider-line" />
          <span class="mf-context-divider-label">🧹 {{ msgText("contextDivider") }}</span>
          <button
            v-if="!store.isSelectingMessages"
            type="button"
            class="mf-msg-action-btn"
            :title="t('msg.removeDivider')"
            @click.stop="confirmSingleDelete(msg.id)"
          >
            ✕
          </button>
          <span class="mf-context-divider-line" />
        </div>
      </template>

      <template v-else>
      <button
        v-if="store.isSelectingMessages"
        type="button"
        class="mf-msg-checkbox"
        :class="{ checked: selectedSet.has(msg.id) }"
        :aria-checked="selectedSet.has(msg.id)"
        role="checkbox"
        @click.stop="handleMessageRowClick($event, msg)"
      >
        <span v-if="selectedSet.has(msg.id)">✓</span>
      </button>

      <BotAvatar
        v-if="msg.senderType === 'bot'"
        class="mf-msg-avatar"
        :bot-id="msg.botId"
        :fallback="msg.senderAvatar"
        :color="msg.senderColor"
      />

      <div class="mf-bubble">
        <div class="mf-bubble-meta">
          <span class="mf-sender-name">{{ senderLabel(msg) }}</span>
          <span class="mf-msg-time">{{ formatTime(msg.createdAt) }}</span>
          <span v-if="msg.pinned" class="mf-pinned-badge">{{ t("msg.pinnedBadge") }}</span>
          <button
            v-if="msg.excludeFromContext"
            type="button"
            class="mf-excluded-badge"
            :title="t('msg.excludedTitle')"
            @click.stop="store.toggleMessageExcludeFromContext(msg.chatId, msg.id)"
          >
            {{ t("msg.excludedBadge") }}
          </button>

          <template v-if="!store.isSelectingMessages">
            <template v-if="singleDeleteConfirmId === msg.id">
              <span class="mf-bubble-actions" @click.stop>
                <span class="mf-msg-del-prompt">{{ t("msg.deletePrompt") }}</span>
                <button
                  type="button"
                  class="mf-msg-action-btn"
                  @click.stop="singleDeleteConfirmId = null"
                >
                  {{ t("common.cancel") }}
                </button>
                <button
                  type="button"
                  class="mf-msg-action-btn danger"
                  @click.stop="confirmSingleDelete(msg.id)"
                >
                  {{ t("common.confirm") }}
                </button>
              </span>
            </template>
            <span v-else class="mf-bubble-actions">
              <button
                type="button"
                class="mf-msg-action-btn"
                :title="t('msg.replyTitle')"
                @click.stop="startReply(msg)"
              >
                {{ t("msg.replyShort") }}
              </button>
              <button
                v-if="msg.senderType === 'user' && msg.text"
                type="button"
                class="mf-msg-action-btn"
                :title="t('msg.resendTitle')"
                @click.stop="store.prefillComposer(stripAttachmentTextBlocks(msg.text))"
              >
                {{ t("msg.resendBtn") }}
              </button>
              <button
                v-if="canRegenerateSameBot(msg)"
                type="button"
                class="mf-msg-action-btn"
                :title="t('msg.regenTitle')"
                @click.stop="store.regenerateBotMessage(msg.id)"
              >
                {{ t("msg.regenBtn") }}
              </button>
              <select
                v-if="canSwitchBotRegenerate(msg) && otherApiBotsForMsg(msg).length > 0"
                class="mf-msg-action-select"
                :title="t('msg.switchBotTitle')"
                @click.stop
                @change="handleSwitchBotRegenerate(msg.id, $event)"
              >
                <option value="">{{ t("msg.switchBot") }}</option>
                <option v-for="ob in otherApiBotsForMsg(msg)" :key="ob.id" :value="ob.id">
                  {{ ob.name }}
                </option>
              </select>
              <button
                v-if="timelinePeerRepliesByMsgId.has(msg.id)"
                type="button"
                class="mf-msg-action-btn"
                :class="{ 'is-adopted': isReplyAdopted(msg, timelinePeerRepliesByMsgId.get(msg.id) || []) }"
                :title="
                  isReplyAdopted(msg, timelinePeerRepliesByMsgId.get(msg.id) || [])
                    ? t('msg.undoAdoptTitle')
                    : t('msg.adoptSolutionTitle')
                "
                @click.stop="handleAdoptOrUndoClick(msg, timelinePeerRepliesByMsgId.get(msg.id) || [])"
              >
                {{
                  isReplyWaitingSync(msg)
                    ? t("msg.adoptWaitingSync")
                    : isReplyAdopted(msg, timelinePeerRepliesByMsgId.get(msg.id) || [])
                      ? t("msg.adoptedBtn")
                      : t("msg.adoptBtn")
                }}
              </button>
              <button
                type="button"
                class="mf-msg-action-btn"
                :title="msg.excludeFromContext ? t('msg.includeTitle') : t('msg.excludeTitle')"
                @click.stop="store.toggleMessageExcludeFromContext(msg.chatId, msg.id)"
              >
                {{ msg.excludeFromContext ? t("msg.includeBtn") : t("msg.excludeBtn") }}
              </button>
              <button
                type="button"
                class="mf-msg-action-btn"
                :title="msg.pinned ? t('msg.unpin') : t('msg.pin')"
                @click.stop="store.toggleMessagePin(msg.chatId, msg.id)"
              >
                {{ msg.pinned ? t("msg.pinnedBtn") : t("msg.pinBtn") }}
              </button>
              <button
                v-if="canForkTopic"
                type="button"
                class="mf-msg-action-btn"
                :title="t('msg.forkTopicTitle')"
                @click.stop="store.forkTopicFromMessage(msg.chatId, msg.id)"
              >
                {{ t("msg.forkBtn") }}
              </button>
              <button
                type="button"
                class="mf-msg-action-btn"
                :title="t('msg.selectTitle')"
                @click.stop="startMultiSelectFrom(msg)"
              >
                {{ t("msg.selectBtn") }}
              </button>
              <button
                type="button"
                class="mf-msg-action-btn"
                :title="t('common.delete')"
                @click.stop="singleDeleteConfirmId = msg.id"
              >
                🗑
              </button>
            </span>
          </template>
        </div>

        <div
          v-if="resolveQuoteDisplay(msg)"
          class="mf-quote-box"
          :class="{ 'is-expandable': resolveQuoteDisplay(msg)!.canExpand, 'is-expanded': isQuoteExpanded(msg.id) }"
          data-testid="message-quote-card"
          @click.stop
        >
          <div class="mf-quote-head">
            <div class="mf-quote-meta">
              <span class="mf-quote-sender">↩ {{ resolveQuoteDisplay(msg)!.sender }}</span>
              <span v-if="resolveQuoteDisplay(msg)!.versionTag" class="mf-quote-tag">
                {{ resolveQuoteDisplay(msg)!.versionTag }}
              </span>
              <span v-if="resolveQuoteDisplay(msg)!.isSelection" class="mf-quote-tag">
                {{ t("msg.quoteSelectionTag") }}
              </span>
              <span v-if="resolveQuoteDisplay(msg)!.isQuoteOnly" class="mf-quote-tag">
                {{ t("msg.quoteOnlyTag") }}
              </span>
              <span v-if="resolveQuoteDisplay(msg)!.isSourceDeleted" class="mf-quote-tag">
                {{ t("msg.quoteDeletedTag") }}
              </span>
            </div>
            <div class="mf-quote-actions">
              <button
                v-if="resolveQuoteDisplay(msg)!.canExpand"
                type="button"
                class="mf-quote-btn"
                data-testid="quote-expand-toggle-btn"
                @click.stop="toggleQuoteExpanded(msg.id)"
              >
                {{ isQuoteExpanded(msg.id) ? t("msg.quoteCollapseBtn") : t("msg.quoteExpandBtn") }}
              </button>
              <button
                v-if="resolveQuoteDisplay(msg)!.canJump"
                type="button"
                class="mf-quote-btn"
                data-testid="quote-jump-source-btn"
                :title="t('msg.quoteJumpTitle')"
                @click.stop="void jumpToQuotedMessage(msg)"
              >
                {{ t("msg.quoteJumpBtn") }}
              </button>
            </div>
          </div>
          <div
            v-if="isQuoteExpanded(msg.id)"
            class="mf-quote-expanded-body"
            data-testid="quote-expanded-body"
          >
            <!-- eslint-disable-next-line vue/no-v-html -->
            <div class="mf-markdown" v-html="renderMarkdown(resolveQuoteDisplay(msg)!.fullText)" />
          </div>
          <div
            v-else
            class="mf-quote-text"
            @click.stop="resolveQuoteDisplay(msg)!.canExpand && toggleQuoteExpanded(msg.id)"
          >
            {{ resolveQuoteDisplay(msg)!.previewText }}
          </div>
        </div>

        <div v-if="undoConfirmMsgId === msg.id" class="mf-undo-adopt-bar" @click.stop>
          <span>
            {{
              undoPreviewNames(msg).length > 0
                ? t("msg.undoAdoptConfirmHint", { names: undoPreviewNames(msg).join("、") })
                : t("msg.undoAdoptConfirmNone")
            }}
          </span>
          <div class="mf-settings-actions-inline">
            <button type="button" class="mf-mini-btn" @click="undoConfirmMsgId = null">
              {{ t("common.cancel") }}
            </button>
            <button type="button" class="mf-mini-btn primary" @click="void confirmUndoAdoption(msg)">
              {{ t("msg.undoAdoptConfirmBtn") }}
            </button>
          </div>
        </div>

        <div v-if="msg.senderType === 'bot' && viewingMeta(msg).total > 1" class="mf-version-bar" @click.stop>
          <button
            type="button"
            class="mf-version-nav-btn"
            :disabled="viewingMeta(msg).index <= 0"
            :title="t('msg.versionPrevTitle')"
            @click="stepReplyVersion(msg, -1)"
          >
            ‹
          </button>
          <strong>{{ viewingMeta(msg).index + 1 }} / {{ viewingMeta(msg).total }}</strong>
          <button
            type="button"
            class="mf-version-nav-btn"
            :disabled="viewingMeta(msg).index >= viewingMeta(msg).total - 1"
            :title="t('msg.versionNextTitle')"
            @click="stepReplyVersion(msg, 1)"
          >
            ›
          </button>
          <span>{{ viewingMeta(msg).version.senderName }}</span>
          <span v-if="viewingMeta(msg).version.modelName">· {{ viewingMeta(msg).version.modelName }}</span>
          <span>· {{ formatTime(viewingMeta(msg).version.createdAt) }}</span>
          <span
            class="mf-version-pill"
            :class="viewingMeta(msg).isActive ? 'active' : 'history'"
          >
            {{ viewingMeta(msg).isActive ? t("msg.versionActiveBadge") : t("msg.versionHistoryBadge") }}
          </span>
          <button
            v-if="!viewingMeta(msg).isActive"
            type="button"
            class="mf-mini-btn primary"
            @click="void store.setActiveReplyVersionInChat(msg.chatId, msg.id, viewingMeta(msg).version.versionId)"
          >
            {{ t("msg.versionSetActiveBtn") }}
          </button>
        </div>

        <details v-if="viewingMeta(msg).version.reasoning" class="mf-reasoning-box">
          <summary>{{ t("msg.reasoningChars", { count: viewingMeta(msg).version.reasoning!.length }) }}</summary>
          <!-- eslint-disable-next-line vue/no-v-html -->
          <div class="mf-markdown mf-reasoning-body" v-html="renderMarkdown(viewingMeta(msg).version.reasoning!)" />
        </details>

        <!-- Interactive Anonymous Cross-Review & Verdict Card (REV-01 & REV-02) -->
        <div
          v-if="peerReviewSessionFor(msg)"
          class="mf-peer-review-card"
          data-testid="peer-review-card"
          @click.stop
        >
          <div class="mf-peer-review-card-head">
            <strong>🎭 {{ t("peerReview.cardTitle") }}</strong>
            <div style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap">
              <span
                v-if="
                  peerReviewSessionFor(msg)!.shareGroupContextWasOff ||
                  peerReviewSessionFor(msg)!.hadScopedExcludedInput
                "
                class="mf-pill-subtle"
              >
                {{ t("peerReview.cardExcludedContextBadge") }}
              </span>
              <button
                v-if="canOpenPeerReviewFixDraft(peerReviewSessionFor(msg))"
                type="button"
                class="mf-mini-btn"
                data-testid="open-peer-review-fix-draft-btn"
                @click.stop="store.openPeerReviewFixDraftModal(msg.id)"
              >
                {{ t("peerReview.openFixDraftBtn") }}
              </button>
            </div>
          </div>

          <!-- Frozen Solution Mapping & 1-Click Adoption -->
          <div class="mf-peer-review-mapping-box">
            <div class="mf-muted" style="font-size: 11.5px; margin-bottom: 6px">
              {{ t("peerReview.mappingHeading") }}
            </div>
            <div class="mf-peer-review-mapping-grid">
              <div
                v-for="sol in peerReviewSessionFor(msg)!.solutions"
                :key="`pr_sol_${msg.id}_${sol.label}`"
                class="mf-peer-review-plan-pill"
                :class="{
                  recommended:
                    peerReviewSessionFor(msg)!.verdict?.recommendedLabel === sol.label,
                }"
              >
                <div class="mf-peer-review-plan-info">
                  <strong>{{ formatPlanTitle(sol.label, locale) }}</strong>
                  <span class="mf-muted">→ {{ sol.authorName }} (v{{ sol.versionIndex }})</span>
                  <span
                    v-if="
                      peerReviewSessionFor(msg)!.verdict?.recommendedLabel === sol.label
                    "
                    class="mf-pill-subtle mf-pill-recommend"
                  >
                    {{ t("peerReview.recommendedTag") }}
                  </span>
                </div>
                <div class="mf-peer-review-plan-actions">
                  <span
                    v-if="
                      resolvePeerReviewSolutionLink(sol, store.activeMessages).status !==
                      'ok'
                    "
                    class="mf-pill-subtle mf-pill-warn"
                  >
                    {{ t("peerReview.sourceDeletedTag") }}
                  </span>
                  <span
                    v-else-if="isPeerReviewPlanAdopted(msg.chatId, sol)"
                    class="mf-pill-subtle mf-pill-adopted"
                  >
                    {{ t("peerReview.adoptedPlanTag") }}
                  </span>
                  <button
                    v-else
                    type="button"
                    class="mf-mini-btn primary"
                    :data-testid="`adopt-peer-plan-${sol.label}`"
                    @click="void store.adoptPeerReviewPlan(msg.chatId, msg.id, sol.label)"
                  >
                    {{
                      t("peerReview.adoptPlanBtn", {
                        plan: formatPlanTitle(sol.label, locale),
                      })
                    }}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- Absent Reviewers Notice -->
          <div
            v-if="(peerReviewSessionFor(msg)!.verdict?.absentSlots?.length ?? 0) > 0"
            class="mf-peer-review-absent-banner"
          >
            {{
              t("peerReview.absentSummaryWarn", {
                slots: peerReviewSessionFor(msg)!.verdict!.absentSlots.join(", "),
              })
            }}
          </div>

          <!-- Stage 2 Synthesis Verdict -->
          <div v-if="peerReviewSessionFor(msg)!.verdict" class="mf-peer-review-verdict-box">
            <template v-if="peerReviewSessionFor(msg)!.verdict!.status === 'completed'">
              <div class="mf-peer-review-subhead">
                {{
                  t("peerReview.verdictHeading", {
                    judge: peerReviewSessionFor(msg)!.verdict!.judgeName,
                  })
                }}
              </div>
              <!-- eslint-disable-next-line vue/no-v-html -->
              <div
                class="mf-markdown"
                v-html="renderMarkdown(peerReviewSessionFor(msg)!.verdict!.text)"
              />
            </template>

            <div
              v-else-if="peerReviewSessionFor(msg)!.verdict!.status === 'pending_confirm'"
              class="mf-peer-review-status-bar"
            >
              <span>{{ t("peerReview.verdictPendingBanner") }}</span>
              <button
                type="button"
                class="mf-mini-btn primary"
                @click="store.preparePeerReviewStage2Judge(msg.id)"
              >
                {{ t("peerReview.runJudgeNowBtn") }}
              </button>
            </div>

            <div
              v-else-if="peerReviewSessionFor(msg)!.verdict!.status === 'failed'"
              class="mf-peer-review-status-bar is-error"
            >
              <span>
                {{
                  t("peerReview.verdictFailedBanner", {
                    err: peerReviewSessionFor(msg)!.verdict!.error || "-",
                  })
                }}
              </span>
              <button
                type="button"
                class="mf-mini-btn primary"
                @click="store.preparePeerReviewStage2Judge(msg.id)"
              >
                {{ t("peerReview.retryJudgeBtn") }}
              </button>
            </div>

            <div
              v-else-if="peerReviewSessionFor(msg)!.verdict!.status === 'cancelled'"
              class="mf-peer-review-status-bar"
            >
              <span>{{ t("peerReview.verdictCancelledBanner") }}</span>
              <button
                v-if="
                  peerReviewSessionFor(msg)!.critiques.some((c) => c.status === 'completed')
                "
                type="button"
                class="mf-mini-btn"
                @click="store.preparePeerReviewStage2Judge(msg.id)"
              >
                {{ t("peerReview.runJudgeNowBtn") }}
              </button>
            </div>
          </div>

          <!-- Anonymous Peer Critiques Section -->
          <div class="mf-peer-review-critiques-box">
            <button
              type="button"
              class="mf-peer-review-critiques-toggle"
              @click="
                togglePeerReviewCritiques(msg.id, isPeerReviewCritiquesOpen(msg))
              "
            >
              <span>
                {{
                  t("peerReview.critiquesHeading", {
                    completed: peerReviewSessionFor(msg)!.critiques.filter(
                      (c) => c.status === "completed",
                    ).length,
                    total: peerReviewSessionFor(msg)!.critiques.length,
                  })
                }}
              </span>
              <span>{{ isPeerReviewCritiquesOpen(msg) ? "▾" : "▸" }}</span>
            </button>

            <div
              v-if="isPeerReviewCritiquesOpen(msg)"
              class="mf-peer-review-critiques-list"
            >
              <div
                v-for="crit in peerReviewSessionFor(msg)!.critiques"
                :key="`pr_crit_${msg.id}_${crit.slotLabel}`"
                class="mf-peer-review-critique-item"
                :class="{ 'is-absent': crit.status !== 'completed' }"
              >
                <div class="mf-peer-review-critique-head">
                  <strong>
                    {{ t("peerReview.reviewerSlotBadge", { slot: crit.slotLabel }) }} ·
                    {{ crit.reviewerName }}
                  </strong>
                  <span class="mf-muted" style="font-size: 11.5px">
                    {{
                      t("peerReview.critiqueReviewedScope", {
                        plans: crit.assignedLabels
                          .map((l) => formatPlanTitle(l, locale))
                          .join(", "),
                      })
                    }}
                    <template v-if="crit.excludedOwnLabels.length > 0">
                      ·
                      {{
                        t("peerReview.critiqueSelfExcluded", {
                          plans: crit.excludedOwnLabels
                            .map((l) => formatPlanTitle(l, locale))
                            .join(", "),
                        })
                      }}
                    </template>
                  </span>
                </div>
                <template v-if="crit.status === 'completed'">
                  <!-- eslint-disable-next-line vue/no-v-html -->
                  <div class="mf-markdown" v-html="renderMarkdown(crit.text)" />
                </template>
                <div v-else class="mf-muted" style="font-size: 12px">
                  {{
                    t("peerReview.absentCardNote", {
                      reason:
                        crit.status === "timeout"
                          ? t("peerReview.absentTimeout")
                          : t("peerReview.absentFailed"),
                      err: crit.error || "-",
                    })
                  }}
                </div>
              </div>
            </div>
          </div>
        </div>

        <template v-else-if="viewingMeta(msg).version.text">
          <template v-for="(seg, segIdx) in splitAttachmentTextBlocks(msg.senderType === 'bot' ? botReplyText(viewingMeta(msg).version.text) : viewingMeta(msg).version.text)" :key="`${msg.id}_seg_${segIdx}`">
            <!-- eslint-disable-next-line vue/no-v-html -->
            <div v-if="seg.kind === 'text'" class="mf-markdown" v-html="renderMarkdown(seg.content)" />
            <div v-else class="mf-doc-preview-card" @click.stop>
              <div class="mf-doc-preview-head">
                <span class="mf-doc-preview-title" :title="seg.name">📄 {{ seg.name }}</span>
                <div class="mf-doc-preview-actions">
                  <span class="mf-doc-preview-meta">{{ t("msg.docLines", { count: seg.totalLines }) }}</span>
                  <button
                    type="button"
                    class="mf-doc-preview-btn"
                    @click.stop="copyDocContent(`${msg.id}:${segIdx}`, seg.content)"
                  >
                    {{ copiedDocKey === `${msg.id}:${segIdx}` ? t("common.copied") : t("common.copy") }}
                  </button>
                  <button
                    v-if="seg.truncated"
                    type="button"
                    class="mf-doc-preview-btn"
                    @click.stop="toggleDocExpanded(`${msg.id}:${segIdx}`)"
                  >
                    {{ isDocExpanded(`${msg.id}:${segIdx}`) ? t("msg.collapse") : t("msg.docExpandAll", { count: seg.hiddenLines }) }}
                  </button>
                </div>
              </div>
              <pre
                class="mf-doc-preview-body"
                :class="{ expanded: isDocExpanded(`${msg.id}:${segIdx}`) }"
              ><code>{{ isDocExpanded(`${msg.id}:${segIdx}`) ? seg.content : seg.preview }}</code></pre>
              <button
                v-if="seg.truncated && !isDocExpanded(`${msg.id}:${segIdx}`)"
                type="button"
                class="mf-doc-preview-more"
                @click.stop="toggleDocExpanded(`${msg.id}:${segIdx}`)"
              >
                {{ t("msg.docCollapseNotice", { count: seg.hiddenLines }) }}
              </button>
            </div>
          </template>
        </template>

        <!-- Attachments / Images -->
        <div v-if="msg.attachments && msg.attachments.length > 0" class="mf-attachments">
          <div v-for="att in msg.attachments" :key="att.attachment_id" class="mf-attachment-item">
            <template v-if="att.is_image && store.getAttachmentPreviewUrl(att)">
              <img
                :src="store.getAttachmentPreviewUrl(att)"
                :alt="att.name"
                class="mf-img-thumb"
                loading="lazy"
                @click="store.lightboxImageUrl = store.getAttachmentPreviewUrl(att)"
              />
            </template>
            <div class="mf-file-card">
              <div class="mf-file-info">
                <div class="mf-file-name">{{ att.is_image ? "🖼" : "📎" }} {{ att.name }}</div>
                <div class="mf-file-meta">
                  <span>{{ formatBytes(att.size) }}</span>
                  <span v-if="att.project_ref" class="mf-ref-tag">
                    {{ t("msg.projectFileRef", { path: att.project_ref.rel_path }) }}
                  </span>
                  <span v-else class="mf-ref-tag">{{ t("msg.attachmentId", { id: att.attachment_id }) }}</span>
                </div>
              </div>
              <button
                type="button"
                class="mf-mini-btn"
                @click="store.openAttachmentOrProjectFile(att)"
              >
                {{ t("common.open") }}
              </button>
            </div>
          </div>
        </div>

        <!-- Inline Buttons (DirectBotCallback + Idempotency Key) -->
        <div v-if="msg.buttons && msg.buttons.length > 0" class="mf-inline-buttons">
          <div v-for="(row, rIdx) in msg.buttons" :key="rIdx" class="mf-btn-row">
            <button
              v-for="(btn, bIdx) in row"
              :key="`${rIdx}_${bIdx}`"
              type="button"
              class="mf-inline-btn"
              :class="`btn-${btn.style || 'secondary'}`"
              :disabled="isButtonPending(msg, btn.command)"
              @click="store.clickInlineButton(msg, btn)"
            >
              {{ isButtonPending(msg, btn.command) ? t("msg.running") : inlineLabel(btn.command, btn.label) }}
            </button>
          </div>
        </div>

        <!-- Emoji Reactions -->
        <div v-if="msg.reactions && msg.reactions.length > 0" class="mf-reactions">
          <span v-for="(r, idx) in msg.reactions" :key="idx" class="mf-reaction-chip">
            {{ r.emoji }}
          </span>
        </div>

        <!-- Auto Readonly Git Diff Summary Card after Build-Mode Turn -->
        <div
          v-if="activeBuildDiff(msg)"
          class="mf-build-diff-card"
          @click.stop
        >
          <div class="mf-build-diff-head">
            <span class="mf-build-diff-title">
              📝 {{ buildDiffCardTitleText(activeBuildDiff(msg)!) }}
            </span>
            <div class="mf-build-diff-actions">
              <button
                v-if="activeBuildDiff(msg)!.files.length > 0"
                type="button"
                class="mf-mini-btn"
                @click="toggleBuildDiffExpanded(buildDiffStateKey(msg))"
              >
                {{
                  isBuildDiffExpanded(buildDiffStateKey(msg))
                    ? t("msg.collapse")
                    : t("msg.buildDiffViewBtn")
                }}
              </button>
              <button
                v-if="
                  activeBuildDiff(msg)!.files.length > 0 ||
                  activeBuildDiff(msg)!.outcome === 'head_or_branch_changed'
                "
                type="button"
                class="mf-mini-btn primary"
                :title="t('msg.buildDiffReviewTitle')"
                @click="sendBuildDiffForReview(msg)"
              >
                🔍 {{ t("msg.buildDiffReviewBtn") }}
              </button>
            </div>
          </div>

          <div
            v-if="(activeBuildDiff(msg)!.outOfScopeCount ?? 0) > 0"
            class="mf-build-diff-alert danger"
          >
            {{
              t("msg.buildDiffOutOfScopeAlert", {
                count: activeBuildDiff(msg)!.outOfScopeCount ?? 0,
              })
            }}
          </div>

          <div
            v-if="
              activeBuildDiff(msg)!.beforeBranch &&
              activeBuildDiff(msg)!.branch &&
              activeBuildDiff(msg)!.beforeBranch !== activeBuildDiff(msg)!.branch
            "
            class="mf-build-diff-alert warn"
          >
            {{
              t("msg.buildDiffBranchChangeBanner", {
                before: activeBuildDiff(msg)!.beforeBranch || "",
                after: activeBuildDiff(msg)!.branch,
              })
            }}
          </div>

          <div
            v-if="
              activeBuildDiff(msg)!.beforeHeadOid !== undefined &&
              activeBuildDiff(msg)!.afterHeadOid !== undefined &&
              activeBuildDiff(msg)!.beforeHeadOid !== activeBuildDiff(msg)!.afterHeadOid
            "
            class="mf-build-diff-alert warn"
          >
            {{
              t("msg.buildDiffHeadChangeBanner", {
                before: formatShortOid(activeBuildDiff(msg)!.beforeHeadOid),
                after: formatShortOid(activeBuildDiff(msg)!.afterHeadOid),
              })
            }}
          </div>

          <div
            v-if="
              activeBuildDiff(msg)!.uncertainReasons &&
              activeBuildDiff(msg)!.uncertainReasons!.length > 0
            "
            class="mf-build-diff-alert warn"
          >
            {{
              t("msg.buildDiffUncertainBanner", {
                reasons: formatUncertainReasons(activeBuildDiff(msg)!.uncertainReasons),
              })
            }}
          </div>

          <div
            v-if="
              activeBuildDiff(msg)!.outcome === 'no_net_change' &&
              activeBuildDiff(msg)!.files.length === 0
            "
            class="mf-build-diff-audit-note"
          >
            {{ t("msg.buildDiffNoNetBody") }}
          </div>

          <div v-if="activeBuildDiff(msg)!.files.length > 0" class="mf-build-diff-files">
            <label
              v-for="f in activeBuildDiff(msg)!.files"
              :key="f.relPath"
              class="mf-build-diff-file-chip"
              :class="{
                'is-unchanged': f.category === 'preexisting_unchanged',
                'is-out-of-scope': Boolean(f.outOfScope),
              }"
              :title="f.relPath"
            >
              <input
                type="checkbox"
                :checked="isBuildDiffFileSelected(msg, f)"
                @change="toggleBuildDiffFileSelected(msg, f)"
              />
              <span class="mf-build-diff-chip-path">{{ f.relPath }}</span>
              <span
                v-if="buildDiffCategoryLabel(f)"
                class="mf-build-diff-badge"
                :class="buildDiffCategoryClass(f)"
              >
                {{ buildDiffCategoryLabel(f) }}
              </span>
              <span
                v-if="buildDiffScopeLabel(f)"
                class="mf-build-diff-badge"
              >
                {{ buildDiffScopeLabel(f) }}
              </span>
              <span
                v-if="f.outOfScope"
                class="mf-build-diff-badge danger"
              >
                {{ t("msg.buildDiffOutOfScopeTag") }}
              </span>
              <span
                v-if="f.mixedChange"
                class="mf-build-diff-badge changed"
              >
                {{ t("msg.buildDiffMixedTag") }}
              </span>
            </label>
          </div>

          <div
            v-if="
              isBuildDiffExpanded(buildDiffStateKey(msg)) &&
              activeBuildDiff(msg)!.files.length > 0
            "
            class="mf-build-diff-body"
          >
            <div
              v-for="f in activeBuildDiff(msg)!.files"
              :key="`diff_${f.relPath}`"
              class="mf-build-diff-file-block"
            >
              <div class="mf-build-diff-file-name">
                <span>{{ f.relPath }}</span>
                <span class="mf-build-diff-actions">
                  <span
                    v-if="buildDiffCategoryLabel(f)"
                    class="mf-build-diff-badge"
                    :class="buildDiffCategoryClass(f)"
                  >
                    {{ buildDiffCategoryLabel(f) }}
                  </span>
                  <span
                    v-if="buildDiffScopeLabel(f, true)"
                    class="mf-build-diff-badge"
                  >
                    {{ buildDiffScopeLabel(f, true) }}
                  </span>
                  <span
                    v-if="f.outOfScope"
                    class="mf-build-diff-badge danger"
                  >
                    {{ t("msg.buildDiffOutOfScopeTag") }}
                  </span>
                  <span
                    v-if="f.mixedChange"
                    class="mf-build-diff-badge changed"
                  >
                    {{ t("msg.buildDiffMixedTag") }}
                  </span>
                </span>
              </div>
              <pre class="mf-build-diff-pre"><code>{{ f.content }}</code></pre>
            </div>
          </div>

          <div
            v-if="activeBuildDiff(msg)!.filteredSensitiveCount > 0"
            class="mf-build-diff-audit-note"
          >
            🛡
            {{
              t("msg.buildDiffFilteredSensitive", {
                count: activeBuildDiff(msg)!.filteredSensitiveCount,
              })
            }}
          </div>
          <div
            v-if="activeBuildDiff(msg)!.kind === 'snapshot_v2'"
            class="mf-build-diff-audit-note"
          >
            {{ t("msg.buildDiffAuditNote") }}
          </div>
        </div>

        <div v-if="msg.usage || msg.durationMs || msg.modelName" class="mf-usage-meta">
          {{ formatUsageSummary(msg.usage, msg.durationMs, msg.modelName) }}
        </div>
        <div v-if="timelineMultiBotTurns.has(msg.id)" class="mf-turn-compare-strip" @click.stop>
          <button
            type="button"
            class="mf-mini-btn"
            @click="store.toggleCompareView(msg.chatId)"
          >
            {{ t("header.compareOff") }}
          </button>
          <button
            type="button"
            class="mf-mini-btn"
            @click="
              store.openPeerReviewModal({
                chatId: msg.chatId,
                triggerMessageId: timelineMultiBotTurns.get(msg.id)?.triggerMessageId,
                triggerUserText: timelineMultiBotTurns.get(msg.id)?.triggerUserText,
                replies: timelineMultiBotTurns.get(msg.id)?.replies || [],
              })
            "
          >
            {{ t("msg.peerReviewBtn") }}
          </button>
          <button
            type="button"
            class="mf-mini-btn primary"
            @click="
              store.openJudgeModal({
                chatId: msg.chatId,
                triggerUserText: timelineMultiBotTurns.get(msg.id)?.triggerUserText,
                replies: timelineMultiBotTurns.get(msg.id)?.replies || [],
              })
            "
          >
            {{ t("msg.quickJudgeBtn") }}
          </button>
        </div>
      </div>
      </template>
    </div>
      </template>
    </template>

    <!-- Real-time Progress & Streaming Cards -->
    <div
      v-for="prog in store.activeProgressList"
      :key="prog.progressId"
      class="mf-progress-card"
      :class="{ 'mf-group-bot-tint': isGroupView }"
      :style="isGroupView ? groupTintStyle(prog.botId) : undefined"
    >
      <div class="mf-progress-top">
        <div class="mf-progress-left">
          <span class="mf-spinner" />
          <div>
            <div class="mf-progress-title">
              {{ prog.displayName }} ·
              <span v-if="prog.cancelPhase === 'cancelling'" class="mf-cancel-badge cancelling">
                {{ t("msg.cancelling") }}
              </span>
              <span v-else>{{ diagnostic(prog.text, msgText("processing")) }}</span>
            </div>
            <div class="mf-progress-sub">{{ t("msg.elapsed", { sec: formatElapsed(prog.startedAt) }) }}</div>
          </div>
        </div>
        <button
          type="button"
          class="mf-stop-btn"
          :disabled="prog.cancelPhase === 'cancelling'"
          @click="store.cancelActiveExecution()"
        >
          {{ prog.cancelPhase === "cancelling" ? t("msg.cancelling") : t("msg.interruptBtn") }}
        </button>
      </div>

      <details v-if="prog.streamingReasoning" class="mf-reasoning-box" open>
        <summary>{{ t("msg.streamingReasoningChars", { count: prog.streamingReasoning.length }) }}</summary>
        <!-- eslint-disable-next-line vue/no-v-html -->
        <div class="mf-markdown mf-reasoning-body" v-html="renderStreamingMarkdown(prog.streamingReasoning)" />
      </details>

      <div v-if="prog.streamingText" class="mf-stream-preview">
        <!-- eslint-disable-next-line vue/no-v-html -->
        <div class="mf-markdown" v-html="renderStreamingMarkdown(prog.streamingText)" />
        <span class="mf-stream-cursor">▍</span>
      </div>
    </div>

    <!-- Explicit Cancelled State Banner -->
    <div v-if="store.activeCancelPhase === 'cancelled'" class="mf-cancelled-pill">
      {{ t("msg.cancelledBanner") }}
    </div>

    <div v-if="hasNewerHidden" class="mf-load-older">
      <button type="button" class="mf-mini-btn" @click="void loadNewerWindow()">
        {{ t("msg.loadNewer") }}
      </button>
      <button type="button" class="mf-mini-btn primary" @click="void jumpToLatestWindow()">
        {{ t("msg.jumpToLatest") }}
      </button>
    </div>
  </div>

  <!-- Right-side Scroll Rail (outside message content viewport) -->
  <div class="mf-scroll-rail">
    <button
      type="button"
      class="mf-rail-btn"
      :disabled="!canScrollTop || renderedMessages.length === 0"
      :title="t('msg.scrollTop')"
      @click="scrollToTop"
    >
      ⤒
    </button>
    <button
      type="button"
      class="mf-rail-btn"
      :disabled="!canScrollPrevAi || renderedMessages.length === 0"
      :title="t('msg.scrollPrevAi')"
      @click="scrollToPrevAiStart"
    >
      ↑
    </button>
    <button
      type="button"
      class="mf-rail-btn"
      :disabled="!canScrollNextAi || renderedMessages.length === 0"
      :title="t('msg.scrollNextAi')"
      @click="scrollToNextAiStart"
    >
      ↓
    </button>
    <button
      type="button"
      class="mf-rail-btn"
      :disabled="(stickToBottom && !hasNewerHidden) || renderedMessages.length === 0"
      :title="t('msg.scrollBottom')"
      @click="void handleJumpToBottom()"
    >
      ⤓
    </button>
  </div>
  </div>

  <Teleport to="body">
    <div
      v-if="reportContextMenu"
      ref="reportContextMenuRef"
      class="mf-context-menu"
      :style="{ left: `${reportContextMenu.x}px`, top: `${reportContextMenu.y}px` }"
      @click.stop
      @contextmenu.prevent
    >
      <div class="mf-context-menu-head">
        {{ reportContextMenu.msg.summaryMode === "compact" ? "🗜" : "📋" }}
        {{ reportContextMenu.msg.text || t("composer.meetingReport") }}
      </div>
      <button
        type="button"
        class="mf-context-menu-item"
        @click="
          toggleReportCollapsed(reportContextMenu.msg.id);
          closeReportContextMenu();
        "
      >
        <span>{{ isReportCollapsed(reportContextMenu.msg.id) ? t("msg.expand") : t("msg.collapse") }}</span>
      </button>
      <button
        type="button"
        class="mf-context-menu-item"
        :title="t('msg.toggleAnchorTitle')"
        @click="
          void store.toggleReportAnchor(reportContextMenu.msg.chatId, reportContextMenu.msg.id);
          closeReportContextMenu();
        "
      >
        <span>
          {{ reportContextMenu.msg.useAsContextAnchor ? t("msg.unsetAnchor") : t("msg.setAnchor") }}
        </span>
      </button>
      <div class="mf-context-menu-sep" />
      <button
        type="button"
        class="mf-context-menu-item"
        @click="
          void copyReportSummary(reportContextMenu.msg.summary || '');
          closeReportContextMenu();
        "
      >
        <span>{{ t("msg.copyBtn") }}</span>
      </button>
      <button
        type="button"
        class="mf-context-menu-item"
        @click="void handleExportReportMarkdown(reportContextMenu.msg)"
      >
        <span>📤 {{ t("msg.exportContentMd") }}</span>
      </button>
      <button
        type="button"
        class="mf-context-menu-item"
        @click="void handleExportReportPdf(reportContextMenu.msg)"
      >
        <span>📄 {{ t("msg.exportContentPdf") }}</span>
      </button>
      <button
        type="button"
        class="mf-context-menu-item"
        :title="t('msg.appendToBgTitle')"
        @click="
          store.openAppendToProjectBg(reportContextMenu.msg.chatId, reportContextMenu.msg.summary || '');
          closeReportContextMenu();
        "
      >
        <span>{{ t("msg.appendToBg") }}</span>
      </button>
      <div class="mf-context-menu-sep" />
      <button
        type="button"
        class="mf-context-menu-item"
        :title="t('msg.editReportTitle')"
        @click="
          if (isReportCollapsed(reportContextMenu.msg.id)) {
            toggleReportCollapsed(reportContextMenu.msg.id);
          }
          startEditReport(reportContextMenu.msg);
          closeReportContextMenu();
        "
      >
        <span>✏️ {{ t("common.edit") }}</span>
      </button>
      <button
        type="button"
        class="mf-context-menu-item danger"
        :title="t('msg.deleteReportTitle')"
        @click="
          void confirmSingleDelete(reportContextMenu.msg.id);
          closeReportContextMenu();
        "
      >
        <span>🗑 {{ t("common.delete") }}</span>
      </button>
    </div>
  </Teleport>

  <Teleport to="body">
    <div
      v-if="selectionPopover"
      ref="selectionPopoverRef"
      class="mf-selection-popover"
      :style="{ left: `${selectionPopover.x}px`, top: `${selectionPopover.y}px` }"
      @mousedown.prevent
      @click.stop
    >
      <button
        type="button"
        class="mf-mini-btn primary"
        @click="applySelectionQuote(false)"
      >
        💬 {{ t("msg.selectionAskBtn") }}
      </button>
      <button
        type="button"
        class="mf-mini-btn"
        :title="t('msg.selectionQuoteOnlyTitle')"
        @click="applySelectionQuote(true)"
      >
        🎯 {{ t("msg.selectionQuoteOnlyBtn") }}
      </button>
    </div>
  </Teleport>
</template>
