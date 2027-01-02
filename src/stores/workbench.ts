import { msgText, ProjectFileMissing } from "../i18n/messages.ts";
import { defineStore } from "pinia";
import { computed, reactive, ref, shallowRef } from "vue";
import {
  buildAttachmentTextBlock,
  buildSkillSystemSection,
  clampMessageFontSize,
  clampUiZoom,
  clampUiZoomPercent,
  computeAutoZoom,
  displayBotModelLabel,
  extractAtFileMentions,
  filterChatMessagesByBots,
  isDirect,
  isDirectModelDefault,
  isSupportedImageFile,
  isSupportedTextFile,
  isValidReasoningEffort,
  mentionsApi,
  resolveEffectiveBotModel,
  resolveEffectiveReasoningEffort,
  resolveOrderedTargetBots,
  stripAttachmentTextBlocks,
  type ResolvedBotModel,
} from "@/services/apiChat";
import {
  buildBotHandleLookup,
  buildMarkdownMinutes,
  buildProjectExportV2,
  buildTopicExportV1,
  dedupeProjectName,
  dedupeTitle,
  extractRepoHint,
  materializeImportedMessages,
  parseTransferBundle,
  reconcileExportSnapshots,
  remapModelOverridesToLocalBots,
  serializeTransferBundle,
  verifyMarkdownMinutesCompleteness,
  type ParsedProjectImport,
  type TopicSnapshotAuditEntry,
} from "@/services/transfer";
import {
  compareGitExecutionSnapshots,
} from "@/services/gitSnapshot";
import {
  appendReplyVersion,
  collectAutoExcludedPeerIdsForAdoption,
  computeUndoAdoptionPreview,
  evaluateTurnAdoption,
  getActiveVersion,
  getMessageVersions,
  isPeerReviewCardMessage,
  reconcileMessagesWithTurnAdoptions,
  resolveTurnKeyForReply,
  setActiveReplyVersion,
  type TurnAdoptionResolution,
  type UndoAdoptionPreviewItem,
} from "@/services/replyVersions";
import {
  buildContextPlan,
  restorePromptImages,
  buildMeetingReportPrompt,
  findActiveContextAnchor,
  type ContextPlanResult,
  type DraftComposerContextInput,
} from "@/services/contextPipeline";
import {
  applyTurnExclusionPreset,
  buildBotSendSnapshot,
  buildSendSnapshotBundle,
  createSharedPreviewMaterials,
  createSingleUseSnapshotApproval,
  formatBotSnapshotForClipboard,
  normalizeBotExclusions,
  type BotPreviewTargetSpec,
  type BotSendSnapshot,
  type PreviewSourceItem,
  type SendSnapshotBundle,
  type SingleUseSnapshotApproval,
  type SnapshotDriftReason,
} from "@/services/contextPreview";
import {
  detectSupersededMemoriesInReport,
  inspectMemorySourceLink,
  normalizeMemoryCategory,
  normalizeMemoryInjectionMode,
  normalizeMemoryStatus,
  parseExtractedMemoryCandidates,
  prepareMemoryExtractionPlan,
  resolveProjectMemorySelection,
  searchProjectMemoriesForTargets,
  supersedeProjectMemory,
  type MemoryExtractionPlan,
  type MemorySourceLinkStatus,
} from "@/services/projectMemory";
import {
  normalizeChatFontSelection,
  resolveChatFontCssStack,
} from "@/services/chatFonts";
import {
  buildConfirmedExtractedDoc,
  evaluateDocExcerptSelection,
  formatConfirmedDocAttachmentLabel,
  formatConfirmedDocPromptBody,
  isPdfOrDocxFile,
} from "@/services/docExtract";
import {
  aggregateWorkbenchTasks,
  createSingleUseApprovalGateRegistry,
  type BackgroundTaskRuntimeSnapshot,
  type MultiModelTurnRuntimeSnapshot,
} from "@/services/taskRecovery";
import {
  formatApprovalKindLabelText,
} from "@/i18n/taskTexts";
import { buildJudgeVerdictPrompt } from "@/services/compare";
import {
  budgetLimitForPreset,
  buildIsolatedReviewApiProfile,
  buildPeerReviewDispatchPlan,
  buildPeerReviewFixDraft,
  buildStage2JudgePlan,
  canOpenPeerReviewFixDraft,
  checkReviewerChannelIsolation,
  createScopedPeerReviewApproval,
  extractPeerReviewCandidates,
  extractPeerReviewFixItems,
  formatPeerReviewCardMarkdown,
  formatPlanTitle,
  freezeAnonymousSolutions,
  isPeerReviewTimeoutError,
  mergePreservingComposerInput,
  parseRecommendedPlanLabel,
  pickDefaultBaseSolutionLabel,
  pickDefaultFixTargetBotId,
  rehydrateFrozenSolutionsFromChat,
  resolvePeerReviewSolutionLink,
  type FrozenAnonymousSolution,
  type PeerReviewDispatchPlan,
  type ScopedPeerReviewApproval,
  type Stage2JudgeDispatchPlan,
} from "@/services/peerReview";
import {
  acknowledgeSyncOutbox,
  applySyncPatch,
  buildSyncOpsFileName,
  buildSyncStateSnapshot,
  computeSyncSpaceKey,
  detectRemoteEncryptionRequirement,
  syncOutboxForSpace,
  decodeRemoteOpsWithStreamPositions,
  decryptSyncEnvelope,
  encodeSyncPayloadForWrite,
  isEncryptedSyncEnvelope,
  isSuppressedByDeletionTombstone,
  mergeSyncMessages,
  mergeSyncStates,
  nextE2eeKeyEpochOnPassphraseSave,
  normalizeCloudSyncDir,
  normalizeE2eeKeyEpoch,
  prepareSyncOutboxBatch,
  reconcileConcurrentMessageUpdate,
  replayQuarantinedSyncEvents,
  resolveSyncConfigUpdate,
  sanitizeMessageForSync,
  shouldPausePlaintextUpload,
  SyncEpochAbortedError,
} from "@/services/syncEngine";
import {
  mergePersistedAndEmergencyDrafts,
  readEmergencyDraftsMirror,
  sanitizePersistedChatDraft,
  validateRestoredChatDraft,
  writeEmergencyDraftsMirror,
  type ValidatedRestoredDraft,
} from "@/services/composerDrafts";
import {
  buildForkedTopicSlice,
  buildPinnedSummaryMarkdown,
  computeRemovedGroupBotIds,
  createWriteLockCoordinator,
  describeDispatchRecipient,
  evaluateChannelWriteScope,
  findRegenerateTriggerUserMessage,
  hasProjectNameConflict,
  isBotBusyInChat,
  isChatTargetStillAlive,
  migrateActiveTargetOnGroupDelete,
  normalizeGroupsState,
  pruneGroupBotIds,
  reconcileSnapshotHistory,
  releaseSequentialQueueIfMatch,
  remapForkedTurnAdoptions,
  reorderById,
  resolveChatGroupId,
  resolveChatScopeInfo,
  resolveLiveDispatchableBot,
  resolveTopicForkOriginLink,
  sanitizeTopicForkOrigin,
  suggestMovedProjectName,
  summarizeForkPointExcerpt,
  tryReserveSequentialQueue,
  validateChatDispatchTarget,
  validateOpenCodeBuildContext,
  type ResolvedTopicForkOriginLink,
  type SequentialQueueEntry,
} from "@/services/workspace";
import {
  shouldAutoOpenOnboarding,
} from "@/services/onboarding";
import {
  applyRemoteModelsRefresh,
  buildApiProfileForEngineModel,
  CLI_DEFAULT_MODEL_KEY,
  createCustomCompatibleEngine,
  enableEngineSubModel,
  ensureAndMigrateEngines,
  findBotForEngineModel,
  formatEngineModelDisplayName,
  isSharedSecretReferenced,
  listOwnedPrivateProjects,
  normalizeModelKeyForEngine,
  replaceEngineSubModel,
  syncBotsWithEngine,
} from "@/services/engines";
import { currentLocale, setLocale, t } from "@/i18n";
import {
  cancelApiChat,
  checkApiProfile,
  deleteApiSecret,
  listApiModels,
  requestApiChat,
} from "@/utils/nativeBridge";
import type {
  ActiveChatTarget,
  ActiveWorkspaceCopyInfo,
  AgentsMdBundle,
  ActiveProgress,
  ApiImageInput,
  ApiProfile,
  AppUpdateCheckInfo,
  AppUpdateProgressPayload,
  AttachmentMeta,
  BackupCreateResult,
  BackupInspectionResult,
  BotConfig,
  BuildDiffSummary,
  BotRuntimeState,
  ChatMessage,
  ChatOutlineNode,
  ColorPalette,
  ConfirmedExtractedDoc,
  ContextBudgetPreset,
  CustomPromptPreset,
  DefaultGroupConfig,
  DetectedExtensionPaths,
  DiscoveredAiProject,
  DocSelectionInput,
  EngineProviderConfig,
  EngineTabCategory,
  ExportIntegritySummary,
  ExtensionsConfig,
  ExtractedDocumentResult,
  GitExecutionSnapshot,
  InlineButton,
  LocalProjectPathBinding,
  McpProbeResult,
  McpServerSummary,
  McpSourceEntry,
  MultiBotDispatchMode,
  PeerReplyContextPolicy,
  PendingLocateViewSwitch,
  PersistedChatDraft,
  PersistedWorkbenchState,
  ProjectFileEntry,
  ProjectItem,
  ProjectMemoryCandidate,
  ProjectMemoryCategory,
  ProjectMemoryInjectionMode,
  ProjectMemoryItem,
  ProjectMemorySourceRef,
  ProjectMemoryStatus,
  ProjectWriteLock,
  QuarantinedSyncEvent,
  QuickSnippet,
  ReadingReturnPosition,
  ReasoningEffort,
  ReplyQuote,
  ReplyVersion,
  RequirementItem,
  RequirementStatus,
  RestoredCopySummary,
  SkillSummary,
  StorageFootprintSummary,
  SyncConfig,
  SyncDeviceState,
  SyncOpRecord,
  SyncRebindConflictSummary,
  SyncStreamPosition,
  SystemFontInfo,
  ThemeMode,
  TurnAdoptionRecord,
  TurnBotExclusionState,
  UiButtonStyle,
  UiLocale,
  UiZoomMode,
  UsageUnitPrice,
  PeerReviewCriteriaKind,
  PeerReviewCritiqueRecord,
  PeerReviewSessionRecord,
  ModelOverrideSyncMeta,
  SharedApprovalItem,
  SharedApprovalKind,
  UnverifiedWriteInspection,
  UnverifiedWriteResolution,
  WorkbenchTaskBadgeSummary,
  WorkbenchTaskItem,
  WriteTaskRecord,
} from "@/types/workbench";
import {
  createId,
  dmChatId,
  requirementChatId,
} from "@/utils/id";
import {
  acquireProjectWriteLock,
  beginWriteTaskDispatchNative,
  captureConsistentExportTopics,
  captureGitExecutionSnapshotNative,
  checkAppUpdateNative,
  createWorkbenchBackupNative,
  defaultExtensionsConfig,
  deletePersistedMessagesByIds,
  deletePersistedMessagesForChat,
  deleteSyncPassphraseNative,
  detectCommonExtensionPathsNative,
  discoverLocalAiProjects,
  downloadAndInstallAppUpdateNative,
  ensureNativeNotificationPermission,
  exportJsonDocument,
  exportMarkdownDocument,
  extractDocumentFromFileNative,
  finalizeWriteTaskAttemptNative,
  getActiveWorkspaceCopyNative,
  getAppVersionNative,
  getExtensionsConfigNative,
  getGitBranchNative,
  getGitContextNative,
  getLocalDeviceInfoNative,
  getProjectWriteLocks,
  getReadonlyGitHeadSummaryNative,
  getWindowZoomMetrics,
  hasSyncPassphraseNative,
  inspectStorageFootprintNative,
  inspectUnverifiedWriteAttemptNative,
  inspectWorkbenchBackupNative,
  isTauriRuntime,
  listMcpServersNative,
  listRestoredCopiesNative,
  listSkillsNative,
  listSystemFontsNative,
  listWriteTaskRecordsNative,
  listenWindowMetricsChanged,
  loadChatOutline,
  loadMessagesForChat,
  loadSyncMessages,
  loadSyncPassphraseNative,
  loadWorkbenchState,
  loadSyncJournal,
  locateChatMessageWindow,
  markWriteTaskRunningNative,
  ackSyncJournal,
  openExtensionPathNative,
  prepareWriteTaskAttemptNative,
  readAgentsMdNative,
  openExternalUrlNative,
  openProjectFileNative,
  persistMessage,
  pickAndExtractDocumentNative,
  pickAndReadJsonDocument,
  pickBackupOpenPathNative,
  pickBackupSavePathNative,
  pickLocalDirectory,
  probeMcpServerNative,
  queryChatMessagesPage,
  readCompleteChatMessages,
  readProjectFileNative,
  readSkillNative,
  releaseProjectWriteLock,
  resolveUnverifiedWriteAttemptNative,
  restoreWorkbenchBackupToCopyNative,
  saveExtensionsConfigNative,
  saveSyncPassphraseNative,
  saveWorkbenchState,
  sendNativeNotification,
  setNativeLanguage,
  setCloseToTrayNative,
  setPreventSleepNative,
  setGlobalShortcutNative,
  setWebviewZoomNative,
  setWindowTitleNative,
  switchActiveWorkspaceCopyNative,
  syncAppendDeviceOpsNative,
  syncMatchLocalReposNative,
  syncPullRemoteChangesNative,
  syncWriteDeviceStateNative,
} from "@/utils/nativeBridge";
import { exportHtmlToPdf } from "@/utils/exportPdf";
import { normalizeBotHexColor } from "@/utils/icons";
import { renderMarkdown } from "@/utils/markdown";
import {
  applyLiveUpsertToWindow,
  buildWindowStateFromPage,
  CHAT_PAGE_STEP_LIMIT,
  createEmptyChatWindowState,
  INITIAL_CHAT_WINDOW_LIMIT,
  LOCATE_WINDOW_RADIUS,
  makeMessageCursor,
  mergeLocatedPageIntoWindow,
  mergeNewerPageIntoWindow,
  mergeOlderPageIntoWindow,
  resolveSameTurnPeerReplyIds,
  sortAndDedupeMessages,
  type ChatWindowState,
} from "@/services/messageHistory";

/**
 * Detects backend CLI replies indicating a cached session UUID does not exist remotely/locally
 * (e.g. Grok CLI after `grok login` trying to `-r <uuid>` a pre-login unpersisted session).
 */
export function isMissingRemoteSessionReply(text: string): boolean {
  const trimmed = (text || "").trim();
  if (!trimmed) return false;
  if (/no saved copy of session\s+\S+\s+was found/i.test(trimmed)) return true;
  if (/run\s+grok\s+--resume\s+to\s+pick\s+a\s+session/i.test(trimmed)) return true;
  return /^处理失败：.*\b(session|conversation|thread)\b.*(not found|was found remotely|does not exist|no such)/i.test(
    trimmed,
  );
}

function attachStaleSessionRecoveryButton(msg: ChatMessage): void {
  if (msg.senderType !== "bot" || !isMissingRemoteSessionReply(msg.text)) return;
  const hasNewBtn = msg.buttons?.some((row) => row.some((b) => b.command.trim() === "/new"));
  if (hasNewBtn) return;
  const resetRow: InlineButton[] = [
    { label: msgText("resetExpiredSessionNew"), command: "/new", style: "primary" },
  ];
  msg.buttons = msg.buttons && msg.buttons.length > 0 ? [...msg.buttons, resetRow] : [resetRow];
}

function createInitialState(): PersistedWorkbenchState {
  return {
    themeMode: "system",
    colorPalette: "ocean",
    uiZoomMode: "auto",
    uiZoomScale: 1.0,
    desktopNotifications: false,
    groupFolded: true,
    messageFontSize: 14,
    messageFontFamily: "default",
    bots: [],
    group: {
      id: "default",
      name: msgText("groupChats"),
      botIds: [],
      mode: "mention",
      maxTurns: 4,
    },
    projects: [],
    requirements: [],
    unreadByChat: {},
    activeTarget: null,
  };
}

interface ConfirmedDispatch {
  target: ActiveChatTarget;
  recipients: string[];
  workDir: string;
  quote?: ReplyQuote;
  images: ApiImageInput[];
  cards: AttachmentMeta[];
  textBlocks: string[];
  snapshotApproval?: SingleUseSnapshotApproval;
}

export interface PendingExternalSend {
  approvalId?: string;
  taskId?: string;
  requiresWriteConfirm?: boolean;
  writeDirs?: string[];
  dispatch?: ConfirmedDispatch;
  snapshotBundle?: SendSnapshotBundle;
  chatId: string;
  isGroup: boolean;
  rawText: string;
  stagedFiles: File[];
  stagedProjectFiles?: ProjectFileEntry[];
  activeSkillNames?: string[];
  selectedMemoryIds?: string[];
  turnExclusionsByBotId?: Record<string, TurnBotExclusionState>;
  forceLockOverride: boolean;
  explicitTargetBotIds?: string[];
  dispatchMode?: MultiBotDispatchMode;
  overridePeerPolicy?: PeerReplyContextPolicy;
  bots: BotConfig[];
  firstTimeBots: BotConfig[];
  crossBotQuote?: {
    senderName: string;
    excerpt: string;
  };
  customAction?: {
    title: string;
    summaryText: string;
    run: () => Promise<void>;
  };
  onConfirmed?: () => void;
}

export const useWorkbenchStore = defineStore("workbench", () => {
  const themeMode = ref<ThemeMode>("system");
  const colorPalette = ref<ColorPalette>("ocean");
  const buttonStyle = ref<UiButtonStyle>("flat");
  const uiZoomMode = ref<UiZoomMode>("auto");
  const uiZoomScale = ref<number>(1.0);
  const effectiveUiZoom = ref<number>(1.0);
  const desktopNotifications = ref<boolean>(false);
  const systemPrefersDark = ref<boolean>(
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false,
  );
  const engineProviders = ref<EngineProviderConfig[]>([]);
  const settingsOpenRequest = ref<{ tab: string; seq: number } | null>(null);
  const bots = ref<BotConfig[]>([]);
  const sidebarBots = computed<BotConfig[]>(() =>
    bots.value.filter((b) => Boolean(b.api) && b.enabled && b.inSidebar !== false),
  );
  const enabledModels = computed<BotConfig[]>(() =>
    bots.value.filter((b) => Boolean(b.api) && b.enabled),
  );
  const botRuntime = reactive<Record<string, BotRuntimeState>>({});
  const groups = ref<DefaultGroupConfig[]>([
    {
      id: "default",
      name: msgText("groupChats"),
      botIds: [],
      mode: "mention",
      maxTurns: 4,
    },
  ]);
  const activeGroupScope = ref<string>("default");
  const groupFoldedById = reactive<Record<string, boolean>>({ default: true });
  const projects = ref<ProjectItem[]>([]);
  const requirements = ref<RequirementItem[]>([]);
  const projectMemories = ref<ProjectMemoryItem[]>([]);
  const projectMemoryModalProjectId = ref<string | null>(null);
  const unreadByChat = reactive<Record<string, number>>({});
  const activeTarget = ref<ActiveChatTarget | null>(null);

  const messagesByChat = reactive<Record<string, ChatMessage[]>>({});
  const chatWindowStates = reactive<Record<string, ChatWindowState>>({});
  const chatOutlineByChat = reactive<Record<string, ChatOutlineNode[]>>({});
  const readingReturnByChat = reactive<Record<string, ReadingReturnPosition | null>>({});
  const authoritativeContextCache = reactive<Record<string, ChatMessage[]>>({});
  const warmingAuthoritativeChats = new Set<string>();
  const progressByKey = reactive<Record<string, ActiveProgress>>({});
  const cancelPhaseByChat = reactive<Record<string, "idle" | "cancelling" | "cancelled">>({});
  const projectLocks = reactive<Record<string, ProjectWriteLock>>({});
  const lockConflictNotice = ref<{ projectId: string; holder: ProjectWriteLock } | null>(null);
  const taskDrawerOpen = ref<boolean>(false);
  const writeTaskRecords = ref<WriteTaskRecord[]>([]);
  const unverifiedInspectionsByAttemptId = reactive<Record<string, UnverifiedWriteInspection>>({});
  const sharedApprovalGates = createSingleUseApprovalGateRegistry();
  const multiModelTurnTrackers = reactive<Record<string, MultiModelTurnRuntimeSnapshot>>({});
  let nextWriteAttemptSeq = 1;

  function openTaskDrawer(): void {
    taskDrawerOpen.value = true;
  }

  function closeTaskDrawer(): void {
    taskDrawerOpen.value = false;
  }

  function toggleTaskDrawer(): void {
    taskDrawerOpen.value = !taskDrawerOpen.value;
  }

  function upsertLocalWriteTaskRecord(rec: WriteTaskRecord | null | undefined): void {
    if (!rec) return;
    const list = [...writeTaskRecords.value];
    const idx = list.findIndex((r) => r.attemptId === rec.attemptId);
    const unfinished =
      rec.phase === "prepared" ||
      rec.phase === "dispatching" ||
      rec.phase === "running" ||
      rec.phase === "unknown";
    if (!unfinished) {
      if (idx >= 0) {
        list.splice(idx, 1);
        writeTaskRecords.value = list;
      }
      delete unverifiedInspectionsByAttemptId[rec.attemptId];
      return;
    }
    if (idx >= 0) {
      list[idx] = { ...rec, writeDirs: [...rec.writeDirs] };
    } else {
      list.unshift({ ...rec, writeDirs: [...rec.writeDirs] });
    }
    writeTaskRecords.value = list;
  }

  async function syncProjectLocksFromBackend(): Promise<void> {
    const locks = await getProjectWriteLocks();
    const seen = new Set<string>();
    for (const l of locks) {
      seen.add(l.project_id);
      projectLocks[l.project_id] = l;
    }
    for (const pid of Object.keys(projectLocks)) {
      if (!seen.has(pid)) {
        delete projectLocks[pid];
      }
    }
  }

  async function refreshWriteTaskRecords(): Promise<void> {
    const [records] = await Promise.all([
      listWriteTaskRecordsNative(false).catch(() => [] as WriteTaskRecord[]),
      syncProjectLocksFromBackend().catch(() => {}),
    ]);
    writeTaskRecords.value = records;
  }

  const replyDraft = ref<ReplyQuote | null>(null);
  const stagedExtractedDocsByChat = reactive<Record<string, ConfirmedExtractedDoc[]>>({});
  const docExtractModalState = ref<{
    open: boolean;
    chatId: string;
    loading: boolean;
    editingDocId: string | null;
    result: ExtractedDocumentResult | null;
  } | null>(null);
  let docExtractReqSeq = 0;

  function getStagedExtractedDocs(chatId?: string): ConfirmedExtractedDoc[] {
    const cid = chatId ?? activeChatId.value;
    if (!cid) return [];
    return stagedExtractedDocsByChat[cid] ?? [];
  }

  function closeDocExtractModal(): void {
    docExtractReqSeq += 1;
    docExtractModalState.value = null;
  }

  async function openDocExtractPickerForChat(chatId?: string): Promise<void> {
    const cid = chatId || activeChatId.value;
    if (!cid) return;
    const seq = ++docExtractReqSeq;
    docExtractModalState.value = {
      open: true,
      chatId: cid,
      loading: true,
      editingDocId: null,
      result: null,
    };
    try {
      const res = await pickAndExtractDocumentNative(t("docExtract.modalTitle"));
      if (seq !== docExtractReqSeq) return;
      if (!res) {
        docExtractModalState.value = null;
        return;
      }
      docExtractModalState.value = {
        open: true,
        chatId: cid,
        loading: false,
        editingDocId: null,
        result: res,
      };
    } catch (err) {
      if (seq !== docExtractReqSeq) return;
      docExtractModalState.value = {
        open: true,
        chatId: cid,
        loading: false,
        editingDocId: null,
        result: {
          status: "corrupted",
          docKind: "unknown",
          fileName: "document",
          fileSizeBytes: 0,
          totalPages: null,
          parsedPageCount: 0,
          catalogTruncated: false,
          pages: [],
          emptyPageNumbers: [],
          sections: [],
          fullText: "",
          totalChars: 0,
          parseDurationMs: 0,
          errorDetail: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  async function openDocExtractForDroppedFile(file: File, chatId?: string): Promise<void> {
    const cid = chatId || activeChatId.value;
    if (!cid) return;
    const seq = ++docExtractReqSeq;
    docExtractModalState.value = {
      open: true,
      chatId: cid,
      loading: true,
      editingDocId: null,
      result: null,
    };
    try {
      const res = await extractDocumentFromFileNative(file);
      if (seq !== docExtractReqSeq) return;
      docExtractModalState.value = {
        open: true,
        chatId: cid,
        loading: false,
        editingDocId: null,
        result: res,
      };
    } catch (err) {
      if (seq !== docExtractReqSeq) return;
      docExtractModalState.value = {
        open: true,
        chatId: cid,
        loading: false,
        editingDocId: null,
        result: {
          status: "corrupted",
          docKind: file.name.toLowerCase().endsWith(".pdf") ? "pdf" : "docx",
          fileName: file.name,
          fileSizeBytes: file.size,
          totalPages: null,
          parsedPageCount: 0,
          catalogTruncated: false,
          pages: [],
          emptyPageNumbers: [],
          sections: [],
          fullText: "",
          totalChars: 0,
          parseDurationMs: 0,
          errorDetail: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  function openEditStagedExtractedDoc(chatId: string, docId: string): void {
    const list = stagedExtractedDocsByChat[chatId] ?? [];
    const existing = list.find((d) => d.id === docId);
    if (!existing || !existing.sourceResult) return;
    docExtractReqSeq += 1;
    docExtractModalState.value = {
      open: true,
      chatId,
      loading: false,
      editingDocId: existing.id,
      result: existing.sourceResult,
    };
  }

  function confirmDocExtractSelection(selection: DocSelectionInput): ConfirmedExtractedDoc | null {
    const state = docExtractModalState.value;
    if (!state || state.loading || !state.result) return null;
    const existingList = stagedExtractedDocsByChat[state.chatId] ?? [];
    const existingUsedTurnTokens = existingList
      .filter((d) => d.id !== state.editingDocId)
      .reduce((sum, d) => sum + d.estimatedTokens, 0);
    const evaluated = evaluateDocExcerptSelection({
      result: state.result,
      selection,
      budgetPreset: contextBudgetPreset.value,
      existingUsedTurnTokens,
      locale: uiLocale.value,
    });
    if (!evaluated.canConfirm) {
      return null;
    }
    const confirmed = buildConfirmedExtractedDoc({
      id: state.editingDocId || createId("doc"),
      result: state.result,
      evaluated,
    });
    if (!stagedExtractedDocsByChat[state.chatId]) {
      stagedExtractedDocsByChat[state.chatId] = [];
    }
    const arr = stagedExtractedDocsByChat[state.chatId];
    const editIdx = state.editingDocId ? arr.findIndex((d) => d.id === state.editingDocId) : -1;
    if (editIdx >= 0) {
      arr.splice(editIdx, 1, confirmed);
    } else {
      arr.push(confirmed);
    }
    docExtractModalState.value = null;
    showToast(
      t("docExtract.toastMounted", {
        name: confirmed.fileName,
        range: confirmed.rangeLabel,
        tokens: confirmed.estimatedTokens,
      }),
      2800,
    );
    return confirmed;
  }

  function removeStagedExtractedDoc(chatId: string, docId: string): void {
    const arr = stagedExtractedDocsByChat[chatId];
    if (!arr) return;
    const next = arr.filter((d) => d.id !== docId);
    if (next.length === 0) {
      delete stagedExtractedDocsByChat[chatId];
    } else {
      stagedExtractedDocsByChat[chatId] = next;
    }
  }

  function clearStagedExtractedDocs(chatId: string): void {
    if (!chatId) return;
    delete stagedExtractedDocsByChat[chatId];
  }
  const highlightedMessageId = ref<string | null>(null);
  const lightboxImageUrl = ref<string | null>(null);
  const lightboxSvgMarkup = ref<string | null>(null);

  function openSvgLightbox(svgMarkup: string): void {
    lightboxImageUrl.value = null;
    lightboxSvgMarkup.value = svgMarkup;
  }

  function closeLightbox(): void {
    lightboxImageUrl.value = null;
    lightboxSvgMarkup.value = null;
  }
  const toastMessage = ref<string | null>(null);
  const isSelectingMessages = ref<boolean>(false);
  const selectedMessageIds = ref<string[]>([]);
  const aiFilterBotIds = ref<string[]>([]);
  const aiFilterIncludeUser = ref<boolean>(false);
  const aiFilterOnlyReports = ref<boolean>(false);

  const appVersion = ref<string>("1.4.10");
  const appUpdateInfo = ref<AppUpdateCheckInfo | null>(null);
  const appUpdateLastStatus = ref<"idle" | "latest" | "available" | "error">("idle");
  const checkingAppUpdate = ref<boolean>(false);
  const appUpdateModalOpen = ref<boolean>(false);
  const installingAppUpdate = ref<boolean>(false);
  const appUpdateProgress = ref<AppUpdateProgressPayload | null>(null);
  const appUpdateError = ref<string | null>(null);
  const autoCheckUpdates = ref<boolean>(true);
  const externalSendAckBotIds = ref<string[]>([]);
  const pendingExternalSend = ref<PendingExternalSend | null>(null);
  const pendingPartialExport = ref<{
    format: "project_json" | "topic_json" | "topic_markdown";
    title: string;
    summary: ExportIntegritySummary;
    onConfirm: () => Promise<string | null>;
  } | null>(null);
  const pendingPermissionBlock = ref<{
    chatId: string;
    projectId?: string;
    botId: string;
    botName: string;
    reason: "project_read_only" | "scope_too_broad" | "capability_unknown";
    approvedWriteDirs: string[];
    actualChannelWriteDirs: string[];
    reauthorizableWriteDirs: string[] | null;
    canSwitchToReadOnly: boolean;
    onSwitchReadOnly?: () => Promise<void>;
    onReauthorize?: (nextWriteDirs: string[]) => Promise<void>;
  } | null>(null);
  const pendingLocateViewSwitch = ref<PendingLocateViewSwitch | null>(null);
  const turnBotExclusionsByChat = reactive<Record<string, Record<string, TurnBotExclusionState>>>({});
  const activeSendPreviewBundle = shallowRef<SendSnapshotBundle | null>(null);
  let activeSendPreviewSpecs: BotPreviewTargetSpec[] = [];
  let activeScrollAnchorReader:
    | (() => {
        anchorMessageId: string | null;
        anchorOffsetPx?: number;
        anchorCreatedAt?: string;
        fallbackMessageIds?: string[];
        scrollTop: number;
      })
    | null = null;

  function registerScrollAnchorReader(reader: typeof activeScrollAnchorReader): void {
    activeScrollAnchorReader = reader;
  }
  const chatSystemPrompts = reactive<Record<string, string>>({});
  const includeProjectBgByChat = reactive<Record<string, boolean>>({});
  const shareGroupContextByChat = reactive<Record<string, boolean>>({});
  const compareViewByChat = reactive<Record<string, boolean>>({});
  const uiLocale = currentLocale;
  const judgeModalState = ref<{
    open: boolean;
    chatId: string;
    triggerUserText?: string;
    replies: ChatMessage[];
  } | null>(null);
  const quickJudgePending = reactive<Record<string, string>>({});
  const runningJudge = computed<boolean>(() => Object.keys(quickJudgePending).length > 0);
  function stopQuickJudge(chatId: string, silent = false): void {
    const requestId = quickJudgePending[chatId];
    if (!requestId) return;
    const judgeKey = `judge:${chatId}`;
    delete quickJudgePending[chatId];
    delete progressByKey[judgeKey];
    if (!Object.values(progressByKey).some((p) => p.chatId === chatId)) {
      cancelPhaseByChat[chatId] = "idle";
    }
    void cancelApiChat(requestId)
      .then(() => {
        if (!silent) {
          showToast(t("judge.interruptedToast"), 3200);
        }
      })
      .catch(() => {});
  }
  const syncConfig = ref<SyncConfig>({
    enabled: false,
    syncDir: "",
    deviceId: "",
    e2eeEnabled: false,
    devRoots: [],
    watermarks: {},
  });
  const localProjectPaths = reactive<Record<string, LocalProjectPathBinding>>({});
  const deletedProjectTombstones = reactive<Record<string, string>>({});
  const deletedRequirementTombstones = reactive<Record<string, string>>({});
  const deletedMessageTombstones = reactive<Record<string, string>>({});
  const deletedMemoryTombstones = reactive<Record<string, string>>({});
  const turnAdoptionsByChat = reactive<Record<string, Record<string, TurnAdoptionRecord>>>({});
  const peerReviewsByMessageId = reactive<Record<string, PeerReviewSessionRecord>>({});
  const verifiedMissingForkMessages = reactive<Record<string, boolean>>({});
  const viewingVersionByMsgId = reactive<Record<string, string>>({});
  const syncStatus = ref<"idle" | "syncing" | "synced" | "warning" | "error">("idle");
  const syncStatusMessage = ref<string>("");
  const syncHasPassphrase = ref<boolean>(false);
  const pendingSyncRebindConflict = ref<SyncRebindConflictSummary | null>(null);
  const activeWorkspaceCopy = ref<RestoredCopySummary | null>(null);
  const restoredCopies = ref<RestoredCopySummary[]>([]);
  const storageFootprint = ref<StorageFootprintSummary | null>(null);
  const loadingStorageFootprint = ref<boolean>(false);
  const syncOutboxes = new Map<string, SyncOpRecord[]>();
  // Only pre-journal operations depend on the workbench snapshot for recovery.
  const legacyOutboxes = new Map<string, SyncOpRecord[]>();
  const deferredSyncPatches = new Map<string, SyncOpRecord[]>();
  const quarantinedSyncEvents = new Map<string, QuarantinedSyncEvent[]>();
  const chatDraftsByChat = reactive<Record<string, PersistedChatDraft>>({});
  const activeSyncPausedStreams = computed<Array<{ streamKey: string; position: SyncStreamPosition }>>(() => {
    const spaceKey = computeSyncSpaceKey(syncConfig.value.syncDir);
    if (!spaceKey) return [];
    const byStream = syncConfig.value.streamPositionsByDir?.[spaceKey] || {};
    return Object.entries(byStream)
      .filter(([, pos]) => Boolean(pos?.paused))
      .map(([streamKey, position]) => ({ streamKey, position }));
  });
  let unassignedOps: SyncOpRecord[] = [];
  let syncPushTimer: number | null = null;
  let syncPollTimer: number | null = null;
  const DEFAULT_SYNC_INTERVAL_MINUTES = 5;
  const DEFAULT_APP_SHORTCUTS: Record<string, string> = {
    openSettings: "Ctrl+,",
    quickSwitch: "Ctrl+K",
    toggleSidebar: "Ctrl+\\",
    zoomIn: "Ctrl+=",
    zoomOut: "Ctrl+-",
    zoomReset: "Ctrl+0",
  };
  let syncInFlight = false;
  let syncQueuedAfterFlight = false;
  let syncConfigEpoch = 0;
  let lastSyncPullAt = 0;
  const multiBotDispatchMode = ref<MultiBotDispatchMode>("sequential");
  const dmGroupFolded = ref<boolean>(false);
  const closeToTray = ref<boolean>(false);
  const preventSleep = ref<boolean>(false);
  const skipLocalWriteConfirm = ref<boolean>(false);
  const skipCrossBotQuoteConfirm = ref<boolean>(false);
  const globalShortcut = ref<string>("");
  const globalShortcutError = ref<string>("");
  const customShortcuts = ref<Record<string, string>>({});
  const aiTimeoutMinutes = ref<number | undefined>(undefined);
  const onboardingCompleted = ref<boolean>(false);
  const onboardingModalOpen = ref<boolean>(false);
  const customPromptPresets = ref<CustomPromptPreset[]>([]);
  const quickSnippets = ref<QuickSnippet[]>([]);
  const messageFontSize = ref<number>(14);
  const messageFontFamily = ref<string>("default");
  const systemFonts = ref<SystemFontInfo[]>([]);
  const loadingSystemFonts = ref<boolean>(false);
  const projectModelOverrides = reactive<Record<string, Record<string, string>>>({});
  const topicModelOverrides = reactive<Record<string, Record<string, string>>>({});
  const projectModelOverrideMeta = reactive<Record<string, Record<string, ModelOverrideSyncMeta>>>({});
  const topicModelOverrideMeta = reactive<Record<string, Record<string, ModelOverrideSyncMeta>>>({});
  const topicReasoningOverrides = reactive<Record<string, Record<string, ReasoningEffort>>>({});
  const peerReplyContextPolicy = ref<PeerReplyContextPolicy>("compact");
  const peerReplyPolicyByChat = reactive<Record<string, PeerReplyContextPolicy>>({});
  const contextBudgetPreset = ref<ContextBudgetPreset>("standard");
  const usageUnitPrices = reactive<Record<string, UsageUnitPrice>>({});
  const meetingReportModalState = ref<{ open: boolean; chatId: string; messageIds?: string[] } | null>(null);
  const bgAppendModalState = ref<{ projectId: string; projectName: string; content: string } | null>(null);
  const meetingReportPending = reactive<Record<string, string>>({});
  const generatingMeetingReport = computed<boolean>(() => Object.keys(meetingReportPending).length > 0);
  function isGeneratingMeetingReport(chatId?: string): boolean {
    const cid = chatId || activeChatId.value;
    return Boolean(cid && meetingReportPending[cid]);
  }
  function stopMeetingReport(chatId: string, silent = false): void {
    const requestId = meetingReportPending[chatId];
    if (!requestId) return;
    const reportKey = `report:${chatId}`;
    delete meetingReportPending[chatId];
    delete progressByKey[reportKey];
    if (!Object.values(progressByKey).some((p) => p.chatId === chatId)) {
      cancelPhaseByChat[chatId] = "idle";
    }
    void cancelApiChat(requestId)
      .then(() => {
        if (!silent) {
          showToast(msgText("reportGenerationInterrupted"), 3500);
        }
      })
      .catch(() => {
        if (!silent) {
          showToast(msgText("stoppedWaitingForTheReportTheRemote"), 4500);
        }
      });
  }
  const gitContextTriggerSeq = ref<number>(0);
  const modelPickerTriggerSeq = ref<number>(0);
  const composerPrefillText = ref<{
    text: string;
    mode?: "replace" | "append_preserve";
    targetBotIds?: string[];
    seq: number;
  } | null>(null);
  const extensionsConfig = ref<ExtensionsConfig>(defaultExtensionsConfig());
  const detectedExtensionPaths = ref<DetectedExtensionPaths>({
    configPath: "~/.moonstone/extensions.json",
    configExists: false,
    items: [],
  });
  const skills = ref<SkillSummary[]>([]);
  const mcpServers = ref<McpServerSummary[]>([]);
  const mcpProbeResults = reactive<Record<string, McpProbeResult>>({});
  const agentsMdBundle = ref<AgentsMdBundle>({
    enabled: true,
    global: null,
    project: null,
    combinedContent: "",
  });
  const loadingExtensions = ref<boolean>(false);

  const pendingButtonKeys = reactive<Record<string, boolean>>({});
  const pendingLocalTriggerIds = new Map<string, string[]>();
  const writeLockCoordinator = createWriteLockCoordinator({
    acquireBackendLock: (projectId, requirementId, requirementTitle, force, opts) =>
      acquireProjectWriteLock(projectId, requirementId, requirementTitle, force, opts),
    releaseBackendLock: (projectId, requirementId, leaseId) =>
      releaseProjectWriteLock(projectId, requirementId, leaseId),
    getProgress: () => Object.values(progressByKey),
    resolveRequirementByChatId: (chatId) => requirements.value.find((r) => r.chatId === chatId),
    resolveChatIdByRequirementId: (requirementId) =>
      requirements.value.find((r) => r.id === requirementId)?.chatId,
    onHolderObserved: (projectId, holder) => {
      projectLocks[projectId] = holder;
    },
    onRequirementUnlocked: (projectId, requirementId) => {
      if (projectLocks[projectId]?.requirement_id === requirementId) {
        delete projectLocks[projectId];
      }
    },
  });

  let initialized = false;
  let toastTimer: number | null = null;
  let lastDesktopNotifyAt = 0;
  let lastAppliedZoom = 1.0;
  let zoomResizeTimer: number | null = null;
  let zoomSettleTimer: number | null = null;
  let zoomSyncSeq = 0;

  const chatScrollToBottomSeq = ref<number>(0);

  function requestScrollChatToBottom(): void {
    chatScrollToBottomSeq.value += 1;
  }

  function showToast(msg: string, durationMs = 3200): void {
    toastMessage.value = msg;
    if (typeof window === "undefined") return;
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastMessage.value = null;
      toastTimer = null;
    }, durationMs);
  }

  const resolvedTheme = computed<"light" | "dark">(() => {
    if (themeMode.value === "system") {
      return systemPrefersDark.value ? "dark" : "light";
    }
    return themeMode.value;
  });

  function applyThemeToDom(): void {
    if (typeof document === "undefined") return;
    const resolved = resolvedTheme.value;
    document.documentElement.setAttribute("data-theme", resolved);
    document.documentElement.setAttribute("data-palette", colorPalette.value);
    document.documentElement.setAttribute("data-btn-style", buttonStyle.value);
    document.documentElement.style.colorScheme = resolved;
  }

  async function setThemeMode(mode: ThemeMode): Promise<void> {
    themeMode.value = mode;
    applyThemeToDom();
    await saveState();
  }

  async function setColorPalette(palette: ColorPalette): Promise<void> {
    colorPalette.value = palette;
    applyThemeToDom();
    await saveState();
  }

  async function setButtonStyle(style: UiButtonStyle): Promise<void> {
    const next: UiButtonStyle = style === "tactile" ? "tactile" : "flat";
    if (buttonStyle.value === next) return;
    buttonStyle.value = next;
    applyThemeToDom();
    await saveState();
  }

  function resetViewportLayoutDrift(): void {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const clearDrift = () => {
      window.scrollTo(0, 0);
      document.documentElement.scrollLeft = 0;
      document.documentElement.scrollTop = 0;
      if (document.body) {
        document.body.scrollLeft = 0;
        document.body.scrollTop = 0;
      }
      for (const sel of [
        ".mf-shell",
        ".mf-main",
        ".mf-chat-header",
        ".mf-workspace-body",
        ".mf-chat-column",
      ]) {
        const el = document.querySelector(sel) as HTMLElement | null;
        if (el) {
          el.scrollLeft = 0;
        }
      }
    };
    clearDrift();
    window.requestAnimationFrame(() => {
      clearDrift();
      void document.documentElement.offsetHeight;
      window.requestAnimationFrame(clearDrift);
    });
  }

  async function syncUiZoom(opts?: { settle?: boolean }): Promise<void> {
    const seq = ++zoomSyncSeq;
    try {
      const target =
        uiZoomMode.value === "auto"
          ? computeAutoZoom(await getWindowZoomMetrics())
          : clampUiZoom(uiZoomScale.value);
      if (seq !== zoomSyncSeq) return;
      effectiveUiZoom.value = target;
      if (Math.abs(target - lastAppliedZoom) > 0.005) {
        const applied = await setWebviewZoomNative(target);
        if (seq !== zoomSyncSeq) return;
        lastAppliedZoom = applied;
        effectiveUiZoom.value = applied;
      }
      resetViewportLayoutDrift();
      if (opts?.settle && uiZoomMode.value === "auto" && typeof window !== "undefined") {
        if (zoomSettleTimer !== null) window.clearTimeout(zoomSettleTimer);
        zoomSettleTimer = window.setTimeout(() => {
          zoomSettleTimer = null;
          if (uiZoomMode.value === "auto") {
            void syncUiZoom();
          }
        }, 260);
      }
    } catch {
      // Ignore zoom failures in unsupported environments
    }
  }

  async function adjustUiZoom(delta: number): Promise<void> {
    const next = clampUiZoom(effectiveUiZoom.value + delta);
    uiZoomMode.value = "manual";
    uiZoomScale.value = next;
    await syncUiZoom();
    await saveState();
  }

  async function resetUiZoomAuto(): Promise<void> {
    uiZoomMode.value = "auto";
    await syncUiZoom();
    await saveState();
  }

  function applyMessageFontSizeToDom(): void {
    if (typeof document === "undefined") return;
    document.documentElement.style.setProperty("--mf-msg-font-size", `${messageFontSize.value}px`);
    document.documentElement.style.setProperty(
      "--mf-msg-font-family",
      resolveChatFontCssStack(messageFontFamily.value, systemFonts.value),
    );
  }

  async function setManualUiZoomPercent(percent: number): Promise<void> {
    const clampedPct = clampUiZoomPercent(percent);
    uiZoomMode.value = "manual";
    uiZoomScale.value = clampedPct / 100;
    await syncUiZoom();
    await saveState();
  }

  async function setMessageFontSize(px: number): Promise<void> {
    const next = clampMessageFontSize(px);
    if (messageFontSize.value === next) {
      applyMessageFontSizeToDom();
      return;
    }
    messageFontSize.value = next;
    applyMessageFontSizeToDom();
    await saveState();
  }

  async function setMessageFontFamily(selection: string): Promise<void> {
    const next = normalizeChatFontSelection(selection);
    if (messageFontFamily.value === next) {
      applyMessageFontSizeToDom();
      return;
    }
    messageFontFamily.value = next;
    applyMessageFontSizeToDom();
    await saveState();
  }

  async function loadSystemFonts(refresh = false): Promise<SystemFontInfo[]> {
    if (loadingSystemFonts.value) return systemFonts.value;
    if (!refresh && systemFonts.value.length > 0) return systemFonts.value;
    loadingSystemFonts.value = true;
    try {
      const fonts = await listSystemFontsNative(refresh);
      systemFonts.value = fonts;
      applyMessageFontSizeToDom();
      return fonts;
    } finally {
      loadingSystemFonts.value = false;
    }
  }

  async function setDesktopNotifications(enabled: boolean): Promise<void> {
    if (enabled) {
      const granted = await ensureNativeNotificationPermission();
      if (!granted) {
        desktopNotifications.value = false;
        await saveState();
        showToast(msgText("allowMoonstoneNotificationsInSystemSettingsFirst"));
        return;
      }
      desktopNotifications.value = true;
      await saveState();
      return;
    }
    desktopNotifications.value = false;
    await saveState();
  }

  async function toggleDesktopNotifications(): Promise<void> {
    await setDesktopNotifications(!desktopNotifications.value);
  }

  const activeChatId = computed(() => activeTarget.value?.chatId || "");

  function getChatScopeInfo(chatId: string) {
    return resolveChatScopeInfo(chatId, requirements.value);
  }

  function isChatPrivate(chatId: string): boolean {
    return resolveChatScopeInfo(chatId, requirements.value).isPrivate;
  }

  const projectScope = computed(() => {
    const target = activeTarget.value;
    if (target?.kind === "dm") return dmChatId(target.botId);
    if (target?.kind === "requirement") {
      const liveReq = requirements.value.find((r) => r.id === target.requirementId);
      if (liveReq?.groupId) return liveReq.groupId;
    }
    if (target?.groupId) return target.groupId;
    return groups.value.some((g) => g.id === activeGroupScope.value)
      ? activeGroupScope.value
      : (groups.value[0]?.id ?? "default");
  });
  const isPrivate = computed(() => projectScope.value.startsWith("dm:"));
  const group = computed<DefaultGroupConfig>(() => {
    if (!isPrivate.value) {
      const matched = groups.value.find((g) => g.id === projectScope.value);
      if (matched) return matched;
    }
    return groups.value[0] || {
      id: "default",
      name: msgText("groupChats"),
      botIds: [],
      mode: "mention",
      maxTurns: 4,
    };
  });
  const groupFolded = computed(() => isGroupFolded(group.value.id));
  const activeBot = computed(() =>
    bots.value.find((b) => dmChatId(b.id) === projectScope.value) || null,
  );
  const scopedProjects = computed(() =>
    projects.value.filter((p) => p.groupId === projectScope.value),
  );

  const activeRequirement = computed(() => {
    const target = activeTarget.value;
    if (!target || target.kind !== "requirement") return null;
    return requirements.value.find((r) => r.id === target.requirementId) || null;
  });

  const activeProject = computed(() => {
    const target = activeTarget.value;
    if (!target || target.kind !== "requirement") return null;
    return projects.value.find((p) => p.id === target.projectId) || null;
  });

  const activeMessages = computed<ChatMessage[]>(() => {
    const cid = activeChatId.value;
    if (!cid) return [];
    return messagesByChat[cid] || [];
  });

  const activeChatWindowState = computed<ChatWindowState | null>(() => {
    const cid = activeChatId.value;
    if (!cid) return null;
    return chatWindowStates[cid] || null;
  });

  const activeChatOutline = computed<ChatOutlineNode[]>(() => {
    const cid = activeChatId.value;
    if (!cid) return [];
    return chatOutlineByChat[cid] || [];
  });

  const activeProgressList = computed<ActiveProgress[]>(() => {
    const cid = activeChatId.value;
    if (!cid) return [];
    return Object.values(progressByKey)
      .filter((p) => p.chatId === cid)
      .sort((a, b) => a.startedAt - b.startedAt);
  });

  const activeCancelPhase = computed(() => {
    const cid = activeChatId.value;
    if (!cid) return "idle";
    return cancelPhaseByChat[cid] || "idle";
  });

  const groupBots = computed(() => {
    const allowed = new Set(group.value.botIds);
    return bots.value.filter((b) => allowed.has(b.id));
  });

  const chatBots = computed(() => {
    if (!isPrivate.value) return groupBots.value;
    return activeBot.value ? [activeBot.value] : [];
  });

  const activeProjectForeignLock = computed<ProjectWriteLock | null>(() => {
    const proj = activeProject.value;
    const req = activeRequirement.value;
    if (!proj || !req) return null;
    const lock = projectLocks[proj.id];
    if (lock && lock.requirement_id !== req.id) {
      return lock;
    }
    return null;
  });

  async function saveState(): Promise<void> {
    const snapshot: PersistedWorkbenchState = {
      locale: uiLocale.value,
      themeMode: themeMode.value,
      colorPalette: colorPalette.value,
      buttonStyle: buttonStyle.value,
      uiZoomMode: uiZoomMode.value,
      uiZoomScale: uiZoomScale.value,
      desktopNotifications: desktopNotifications.value,
      autoCheckUpdates: autoCheckUpdates.value,
      externalSendAckBotIds: externalSendAckBotIds.value,
      skipLocalWriteConfirm: skipLocalWriteConfirm.value,
      skipCrossBotQuoteConfirm: skipCrossBotQuoteConfirm.value,
      chatSystemPrompts: { ...chatSystemPrompts },
      includeProjectBgByChat: { ...includeProjectBgByChat },
      shareGroupContextByChat: { ...shareGroupContextByChat },
      compareViewByChat: { ...compareViewByChat },
      multiBotDispatchMode: multiBotDispatchMode.value,
      dmGroupFolded: dmGroupFolded.value,
      groupFolded: Boolean(groupFoldedById[groups.value[0]?.id ?? "default"]),
      groupFoldedById: { ...groupFoldedById },
      messageFontSize: messageFontSize.value,
      messageFontFamily: messageFontFamily.value,
      closeToTray: closeToTray.value,
      preventSleep: preventSleep.value,
      globalShortcut: globalShortcut.value || undefined,
      customShortcuts:
        Object.keys(customShortcuts.value).length > 0 ? { ...customShortcuts.value } : undefined,
      aiTimeoutMinutes: aiTimeoutMinutes.value,
      onboardingCompleted: onboardingCompleted.value,
      customPromptPresets: JSON.parse(JSON.stringify(customPromptPresets.value)),
      quickSnippets: JSON.parse(JSON.stringify(quickSnippets.value)),
      projectModelOverrides: JSON.parse(JSON.stringify(projectModelOverrides)),
      topicModelOverrides: JSON.parse(JSON.stringify(topicModelOverrides)),
      projectModelOverrideMeta: JSON.parse(JSON.stringify(projectModelOverrideMeta)),
      topicModelOverrideMeta: JSON.parse(JSON.stringify(topicModelOverrideMeta)),
      topicReasoningOverrides: JSON.parse(JSON.stringify(topicReasoningOverrides)),
      peerReplyContextPolicy: peerReplyContextPolicy.value,
      peerReplyPolicyByChat: { ...peerReplyPolicyByChat },
      contextBudgetPreset: contextBudgetPreset.value,
      usageUnitPrices: JSON.parse(JSON.stringify(usageUnitPrices)),
      syncConfig: JSON.parse(JSON.stringify(syncConfig.value)),
      pendingSyncOps: unassignedOps,
      syncOutboxes: Object.fromEntries(legacyOutboxes),
      deferredSyncPatches: Object.fromEntries(deferredSyncPatches),
      quarantinedSyncEventsBySpace: Object.fromEntries(quarantinedSyncEvents),
      chatDraftsByChat: JSON.parse(JSON.stringify(chatDraftsByChat)),
      localProjectPaths: JSON.parse(JSON.stringify(localProjectPaths)),
      deletedProjectTombstones: { ...deletedProjectTombstones },
      deletedRequirementTombstones: { ...deletedRequirementTombstones },
      deletedMessageTombstones: { ...deletedMessageTombstones },
      deletedMemoryTombstones: { ...deletedMemoryTombstones },
      turnAdoptionsByChat: JSON.parse(JSON.stringify(turnAdoptionsByChat)),
      projectMemories: projectMemories.value.map((m) => ({ ...m })),
      peerReviewsByMessageId: JSON.parse(JSON.stringify(peerReviewsByMessageId)),
      engineProviders: JSON.parse(JSON.stringify(engineProviders.value)),
      bots: JSON.parse(JSON.stringify(bots.value)),
      group: groups.value[0] || group.value,
      groups: JSON.parse(JSON.stringify(groups.value)),
      projects: projects.value,
      requirements: requirements.value,
      unreadByChat: { ...unreadByChat },
      activeTarget: activeTarget.value,
    };
    await saveWorkbenchState(snapshot);
  }

  function ensureRuntime(botId: string): BotRuntimeState {
    if (!botRuntime[botId]) {
      botRuntime[botId] = { status: "offline", lastSeqId: 0 };
    }
    return botRuntime[botId];
  }

  async function bootstrap(): Promise<void> {
    if (initialized) return;
    initialized = true;

    applyThemeToDom();
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      const mql = window.matchMedia("(prefers-color-scheme: dark)");
      systemPrefersDark.value = mql.matches;
      const onSchemeChange = (ev: MediaQueryListEvent) => {
        systemPrefersDark.value = ev.matches;
        applyThemeToDom();
      };
      mql.addEventListener("change", onSchemeChange);
    }

    const persisted = await loadWorkbenchState();
    const loaded = persisted || createInitialState();
    setLocale(loaded.locale === "en" ? "en" : "zh-CN");
    await setNativeLanguage(uiLocale.value === "en").catch((err) => showToast(String(err)));
    void setWindowTitleNative(t("app.title"));
    if (loaded.themeMode === "light" || loaded.themeMode === "dark" || loaded.themeMode === "system") {
      themeMode.value = loaded.themeMode;
    } else {
      themeMode.value = "system";
    }
    const validPalettes: ColorPalette[] = [
      "ocean",
      "emerald",
      "amber",
      "rose",
      "violet",
      "graphite",
      "teal",
      "indigo",
      "terracotta",
      "sage",
    ];
    if (loaded.colorPalette && validPalettes.includes(loaded.colorPalette)) {
      colorPalette.value = loaded.colorPalette;
    } else {
      colorPalette.value = "ocean";
    }
    buttonStyle.value = loaded.buttonStyle === "tactile" ? "tactile" : "flat";
    applyThemeToDom();
    uiZoomMode.value = loaded.uiZoomMode === "manual" ? "manual" : "auto";
    uiZoomScale.value = typeof loaded.uiZoomScale === "number" ? clampUiZoom(loaded.uiZoomScale) : 1.0;
    desktopNotifications.value = loaded.desktopNotifications === true;
    autoCheckUpdates.value = loaded.autoCheckUpdates !== false;
    externalSendAckBotIds.value = Array.isArray(loaded.externalSendAckBotIds)
      ? loaded.externalSendAckBotIds.filter((id): id is string => typeof id === "string")
      : [];
    skipLocalWriteConfirm.value = loaded.skipLocalWriteConfirm === true;
    skipCrossBotQuoteConfirm.value = loaded.skipCrossBotQuoteConfirm === true;
    if (loaded.chatSystemPrompts) {
      Object.assign(chatSystemPrompts, loaded.chatSystemPrompts);
    }
    if (loaded.includeProjectBgByChat) {
      Object.assign(includeProjectBgByChat, loaded.includeProjectBgByChat);
    }
    if (loaded.shareGroupContextByChat) {
      Object.assign(shareGroupContextByChat, loaded.shareGroupContextByChat);
    }
    if (loaded.compareViewByChat) {
      Object.assign(compareViewByChat, loaded.compareViewByChat);
    }
    if (loaded.syncConfig) {
      const rawLoadedDir = (loaded.syncConfig.syncDir || "").trim();
      const normalizedLoadedDir = normalizeCloudSyncDir(rawLoadedDir);
      const sameActualFolder =
        rawLoadedDir.replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase() ===
        normalizedLoadedDir.replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
      const loadedWatermarksByDir: Record<string, Record<string, number>> = {};
      for (const [k, wm] of Object.entries(loaded.syncConfig.watermarksByDir || {})) {
        if (wm && typeof wm === "object") {
          loadedWatermarksByDir[k] = { ...wm };
        }
      }
      const nextSpaceKey = computeSyncSpaceKey(normalizedLoadedDir);
      const effectiveWatermarks = sameActualFolder
        ? { ...(loaded.syncConfig.watermarks || {}) }
        : { ...(loadedWatermarksByDir[nextSpaceKey] || {}) };
      if (nextSpaceKey) {
        loadedWatermarksByDir[nextSpaceKey] = { ...effectiveWatermarks };
      }
      const loadedPositionsByDir: Record<string, Record<string, SyncStreamPosition>> = {};
      for (const [k, posMap] of Object.entries(loaded.syncConfig.streamPositionsByDir || {})) {
        if (posMap && typeof posMap === "object") {
          const cleanPosMap: Record<string, SyncStreamPosition> = {};
          for (const [sk, pos] of Object.entries(posMap)) {
            if (pos && typeof pos === "object") {
              cleanPosMap[sk] = { ...pos };
            }
          }
          loadedPositionsByDir[k] = cleanPosMap;
        }
      }
      syncConfig.value = {
        enabled: Boolean(loaded.syncConfig.enabled),
        syncDir: normalizedLoadedDir,
        deviceId: loaded.syncConfig.deviceId || "",
        e2eeEnabled: Boolean(loaded.syncConfig.e2eeEnabled),
        e2eeKeyEpoch: normalizeE2eeKeyEpoch(loaded.syncConfig.e2eeKeyEpoch),
        e2eeRequiredByDir:
          loaded.syncConfig.e2eeRequiredByDir && typeof loaded.syncConfig.e2eeRequiredByDir === "object"
            ? { ...loaded.syncConfig.e2eeRequiredByDir }
            : {},
        devRoots: Array.isArray(loaded.syncConfig.devRoots) ? [...loaded.syncConfig.devRoots] : [],
        watermarks: effectiveWatermarks,
        watermarksByDir: loadedWatermarksByDir,
        streamPositionsByDir: loadedPositionsByDir,
        syncIntervalMinutes:
          typeof loaded.syncConfig.syncIntervalMinutes === "number" &&
          Number.isFinite(loaded.syncConfig.syncIntervalMinutes) &&
          loaded.syncConfig.syncIntervalMinutes > 0
            ? Math.min(1440, Math.max(1, Math.round(loaded.syncConfig.syncIntervalMinutes)))
            : undefined,
        lastSyncedAt: sameActualFolder ? loaded.syncConfig.lastSyncedAt : undefined,
      };
    }
    // A legacy queue has no reliable source directory, even with only one known space.
    const rawLegacyPending = Array.isArray(loaded.pendingSyncOps)
      ? loaded.pendingSyncOps.filter(
          (op): op is SyncOpRecord =>
            Boolean(
              op &&
                (op.schema === "moonstone.sync_op.v1" || op.schema === "mayflower.sync_op.v1") &&
                typeof op.opId === "string" &&
                typeof op.targetId === "string",
            ),
        )
      : [];
    deferredSyncPatches.clear();
    for (const [key, ops] of Object.entries(loaded.deferredSyncPatches || {})) {
      if (Array.isArray(ops)) deferredSyncPatches.set(computeSyncSpaceKey(key) || key, ops);
    }
    quarantinedSyncEvents.clear();
    for (const [key, qEvents] of Object.entries(loaded.quarantinedSyncEventsBySpace || {})) {
      if (Array.isArray(qEvents)) {
        quarantinedSyncEvents.set(computeSyncSpaceKey(key) || key, qEvents.map((q) => ({ ...q })));
      }
    }
    if (loaded.deletedMessageTombstones) {
      Object.assign(deletedMessageTombstones, loaded.deletedMessageTombstones);
    }
    if (loaded.deletedMemoryTombstones) {
      Object.assign(deletedMemoryTombstones, loaded.deletedMemoryTombstones);
    }
    if (Array.isArray(loaded.projectMemories)) {
      projectMemories.value = loaded.projectMemories
        .filter((m): m is ProjectMemoryItem => Boolean(m && m.id && m.projectId && !m.deletedAt && !deletedMemoryTombstones[m.id]))
        .map((m) => ({
          ...m,
          category: normalizeMemoryCategory(m.category),
          status: normalizeMemoryStatus(m.status),
          injectionMode: normalizeMemoryInjectionMode(m.injectionMode),
        }));
    }
    if (loaded.turnAdoptionsByChat) {
      for (const [cid, byTurn] of Object.entries(loaded.turnAdoptionsByChat)) {
        if (byTurn && typeof byTurn === "object") {
          turnAdoptionsByChat[cid] = JSON.parse(JSON.stringify(byTurn));
        }
      }
    }
    if (loaded.peerReviewsByMessageId) {
      for (const [mid, rec] of Object.entries(loaded.peerReviewsByMessageId)) {
        if (rec && typeof rec === "object" && !deletedMessageTombstones[mid]) {
          peerReviewsByMessageId[mid] = JSON.parse(JSON.stringify(rec));
        }
      }
    }
    unassignedOps = rawLegacyPending;
    await restoreSyncOutboxes(loaded.syncOutboxes);
    if (loaded.localProjectPaths) {
      Object.assign(localProjectPaths, loaded.localProjectPaths);
    }
    if (loaded.deletedProjectTombstones) {
      Object.assign(deletedProjectTombstones, loaded.deletedProjectTombstones);
    }
    if (loaded.deletedRequirementTombstones) {
      Object.assign(deletedRequirementTombstones, loaded.deletedRequirementTombstones);
    }
    multiBotDispatchMode.value = loaded.multiBotDispatchMode === "parallel" ? "parallel" : "sequential";
    dmGroupFolded.value = loaded.dmGroupFolded === true;
    closeToTray.value = loaded.closeToTray === true;
    preventSleep.value = loaded.preventSleep === true;
    globalShortcut.value = typeof loaded.globalShortcut === "string" ? loaded.globalShortcut.trim() : "";
    customShortcuts.value =
      loaded.customShortcuts && typeof loaded.customShortcuts === "object"
        ? Object.fromEntries(
            Object.entries(loaded.customShortcuts).filter(
              ([k, v]) => typeof k === "string" && typeof v === "string" && v.trim().length > 0,
            ),
          )
        : {};
    aiTimeoutMinutes.value =
      typeof loaded.aiTimeoutMinutes === "number" &&
      Number.isFinite(loaded.aiTimeoutMinutes) &&
      loaded.aiTimeoutMinutes > 0
        ? Math.min(120, Math.max(1, Math.round(loaded.aiTimeoutMinutes)))
        : undefined;
    customPromptPresets.value = Array.isArray(loaded.customPromptPresets)
      ? loaded.customPromptPresets
          .filter((p): p is CustomPromptPreset => Boolean(p && typeof p.id === "string" && typeof p.label === "string" && typeof p.prompt === "string"))
          .map((p) => ({ ...p }))
      : [];
    quickSnippets.value = Array.isArray(loaded.quickSnippets)
      ? loaded.quickSnippets
          .filter((s): s is QuickSnippet => Boolean(s && typeof s.id === "string" && typeof s.title === "string" && typeof s.content === "string"))
          .map((s) => ({ ...s }))
      : [];
    messageFontSize.value = clampMessageFontSize(loaded.messageFontSize ?? 14);
    messageFontFamily.value = normalizeChatFontSelection(loaded.messageFontFamily);
    applyMessageFontSizeToDom();
    if (messageFontFamily.value.startsWith("system:")) {
      void loadSystemFonts(false);
    }
    void setCloseToTrayNative(closeToTray.value);
    void setPreventSleepNative(preventSleep.value).catch(() => {});
    if (globalShortcut.value) {
      void setGlobalShortcutNative(globalShortcut.value)
        .then((applied) => {
          globalShortcutError.value = "";
          if (applied) globalShortcut.value = applied;
        })
        .catch((err) => {
          globalShortcutError.value = err instanceof Error ? err.message : String(err);
        });
    }
    if (loaded.projectModelOverrides) {
      for (const [projId, map] of Object.entries(loaded.projectModelOverrides)) {
        if (map && typeof map === "object") {
          projectModelOverrides[projId] = { ...map };
        }
      }
    }
    if (loaded.topicModelOverrides) {
      for (const [cid, map] of Object.entries(loaded.topicModelOverrides)) {
        if (map && typeof map === "object") {
          topicModelOverrides[cid] = { ...map };
        }
      }
    }
    if (loaded.projectModelOverrideMeta) {
      for (const [projId, map] of Object.entries(loaded.projectModelOverrideMeta)) {
        if (map && typeof map === "object") {
          projectModelOverrideMeta[projId] = JSON.parse(JSON.stringify(map));
        }
      }
    }
    if (loaded.topicModelOverrideMeta) {
      for (const [cid, map] of Object.entries(loaded.topicModelOverrideMeta)) {
        if (map && typeof map === "object") {
          topicModelOverrideMeta[cid] = JSON.parse(JSON.stringify(map));
        }
      }
    }
    if (loaded.topicReasoningOverrides) {
      for (const [cid, map] of Object.entries(loaded.topicReasoningOverrides)) {
        if (map && typeof map === "object") {
          const cleanMap: Record<string, ReasoningEffort> = {};
          for (const [bid, eff] of Object.entries(map)) {
            if (isValidReasoningEffort(eff)) {
              cleanMap[bid] = eff;
            }
          }
          if (Object.keys(cleanMap).length > 0) {
            topicReasoningOverrides[cid] = cleanMap;
          }
        }
      }
    }
    if (
      loaded.peerReplyContextPolicy === "full" ||
      loaded.peerReplyContextPolicy === "compact" ||
      loaded.peerReplyContextPolicy === "latest_only"
    ) {
      peerReplyContextPolicy.value = loaded.peerReplyContextPolicy;
    }
    if (loaded.peerReplyPolicyByChat) {
      for (const [cid, pol] of Object.entries(loaded.peerReplyPolicyByChat)) {
        if (pol === "full" || pol === "compact" || pol === "latest_only") {
          peerReplyPolicyByChat[cid] = pol;
        }
      }
    }
    if (
      loaded.contextBudgetPreset === "compact" ||
      loaded.contextBudgetPreset === "standard" ||
      loaded.contextBudgetPreset === "large" ||
      loaded.contextBudgetPreset === "max"
    ) {
      contextBudgetPreset.value = loaded.contextBudgetPreset;
    }
    if (loaded.usageUnitPrices) {
      for (const [k, price] of Object.entries(loaded.usageUnitPrices)) {
        if (price && typeof price === "object") {
          usageUnitPrices[k] = {
            inputPer1M: Number(price.inputPer1M) || 0,
            cachedInputPer1M: Number(price.cachedInputPer1M) || 0,
            outputPer1M: Number(price.outputPer1M) || 0,
          };
        }
      }
    }
    applyThemeToDom();
    void syncUiZoom();
    if (typeof window !== "undefined") {
      const scheduleWindowMetricsSync = () => {
        resetViewportLayoutDrift();
        if (uiZoomMode.value !== "auto") return;
        if (zoomResizeTimer !== null) window.clearTimeout(zoomResizeTimer);
        zoomResizeTimer = window.setTimeout(() => {
          zoomResizeTimer = null;
          void syncUiZoom({ settle: true });
        }, 140);
      };
      window.addEventListener("resize", scheduleWindowMetricsSync);
      void listenWindowMetricsChanged(scheduleWindowMetricsSync);
    }

    const engineMigration = ensureAndMigrateEngines(loaded.engineProviders, loaded.bots);
    engineProviders.value = engineMigration.engines;
    bots.value = engineMigration.bots;
    onboardingCompleted.value =
      loaded.onboardingCompleted === true || bots.value.length > 0;
    if (
      shouldAutoOpenOnboarding({
        botsCount: bots.value.length,
        onboardingCompleted: onboardingCompleted.value,
      })
    ) {
      onboardingModalOpen.value = true;
    }
    const normProjects = loaded.projects.map((p) => ({
      ...p,
      icon: p.icon || "📁",
    }));
    const legacyGroup = {
      ...loaded.group,
      name: !loaded.group.name || loaded.group.name === "默认群组" ? msgText("groupChats") : loaded.group.name,
      mode: "mention" as const,
    };
    groups.value = pruneGroupBotIds(
      normalizeGroupsState(legacyGroup, loaded.groups, normProjects),
      new Set(bots.value.map((b) => b.id)),
    );
    for (const key of Object.keys(groupFoldedById)) {
      delete groupFoldedById[key];
    }
    const primaryGroupId = groups.value[0]?.id ?? "default";
    groupFoldedById[primaryGroupId] = loaded.groupFolded !== false;
    if (loaded.groupFoldedById) {
      for (const [gid, folded] of Object.entries(loaded.groupFoldedById)) {
        if (typeof folded === "boolean") {
          groupFoldedById[gid] = folded;
        }
      }
    }
    for (const g of groups.value) {
      if (!(g.id in groupFoldedById)) {
        groupFoldedById[g.id] = false;
      }
    }
    if (loaded.activeTarget?.kind === "requirement" && loaded.activeTarget.groupId) {
      activeGroupScope.value = loaded.activeTarget.groupId;
    } else {
      activeGroupScope.value = primaryGroupId;
    }
    projects.value = normProjects;
    requirements.value = loaded.requirements.map((r) => ({
      ...r,
      icon: r.icon || "💬",
    }));
    // Self-heal poisoned tombstones left behind by the v0.8.0-v0.9.0 regression
    let cleanedStaleTombstones = false;
    for (const proj of projects.value) {
      if (proj.id in deletedProjectTombstones) {
        delete deletedProjectTombstones[proj.id];
        cleanedStaleTombstones = true;
      }
    }
    for (const req of requirements.value) {
      if (req.id in deletedRequirementTombstones) {
        delete deletedRequirementTombstones[req.id];
        cleanedStaleTombstones = true;
      }
    }
    const bootAliveReqIds = new Set(requirements.value.map((r) => r.id));
    const bootAliveProjIds = new Set(projects.value.map((p) => p.id));
    const isBootTombstonedChat = (cid?: string): boolean => {
      if (!cid) return false;
      const m = /:proj:([^:]+):req:([^:]+)$/.exec(cid) || /^req:[^:]+:([^:]+):([^:]+)$/.exec(cid);
      if (!m) return false;
      const [, pid, rid] = m;
      return (
        Boolean(pid && pid in deletedProjectTombstones && !bootAliveProjIds.has(pid)) ||
        Boolean(rid && rid in deletedRequirementTombstones && !bootAliveReqIds.has(rid))
      );
    };
    for (const cid of Object.keys(turnAdoptionsByChat)) {
      if (isBootTombstonedChat(cid)) {
        delete turnAdoptionsByChat[cid];
        cleanedStaleTombstones = true;
      }
    }
    for (const [mid, rec] of Object.entries(peerReviewsByMessageId)) {
      if (isBootTombstonedChat(rec?.chatId)) {
        delete peerReviewsByMessageId[mid];
        cleanedStaleTombstones = true;
      }
    }
    if (cleanedStaleTombstones || engineMigration.migrated) {
      await saveState();
    }
    Object.assign(unreadByChat, loaded.unreadByChat || {});
    const loadedTarget = loaded.activeTarget;
    if (
      loadedTarget?.kind === "dm" &&
      !bots.value.some((b) => b.id === loadedTarget.botId)
    ) {
      activeTarget.value = null;
    } else {
      activeTarget.value = loadedTarget;
    }

    // UX-11: Restore chat-isolated drafts, merging SQLite state with emergency crash-recovery mirror
    for (const k of Object.keys(chatDraftsByChat)) {
      delete chatDraftsByChat[k];
    }
    const validReqChats = new Set(requirements.value.map((r) => r.chatId));
    const validBotDms = new Set(bots.value.map((b) => dmChatId(b.id)));
    const mergedDrafts = mergePersistedAndEmergencyDrafts({
      persisted: loaded.chatDraftsByChat,
      emergency: readEmergencyDraftsMirror(),
      isAliveChatId: (cid) => validReqChats.has(cid) || validBotDms.has(cid),
    });
    Object.assign(chatDraftsByChat, mergedDrafts);
    writeEmergencyDraftsMirror(chatDraftsByChat);

    for (const bot of bots.value) {
      ensureRuntime(bot.id);
    }

    // Load persisted messages for current chat
    if (activeTarget.value) {
      await loadChatHistory(activeTarget.value.chatId);
    }

    // Load active project write locks & reconciled TASK-03 write execution records
    await refreshWriteTaskRecords();

    // Check status for all configured models
    for (const bot of bots.value) {
      ensureBotConnection(bot);
    }

    // Wake-from-sleep & network recovery catch-up hooks
    const clearActiveUnreadIfVisible = () => {
      const cid = activeChatId.value;
      if (cid && unreadByChat[cid]) {
        unreadByChat[cid] = 0;
        void saveState();
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          clearActiveUnreadIfVisible();
          void syncAllConnections();
          if (syncConfig.value.enabled && Date.now() - lastSyncPullAt > 10_000) {
            void syncNow("auto");
          }
        }
      });
      window.addEventListener("focus", () => {
        clearActiveUnreadIfVisible();
        if (syncConfig.value.enabled && Date.now() - lastSyncPullAt > 10_000) {
          void syncNow("auto");
        }
      });
      window.addEventListener("online", () => {
        void syncAllConnections();
      });
    }

    void getActiveWorkspaceCopyNative()
      .then((info) => {
        activeWorkspaceCopy.value = info.isIsolatedCopy ? info.copy : null;
      })
      .catch(() => {});
    void listRestoredCopiesNative()
      .then((list) => {
        restoredCopies.value = list;
      })
      .catch(() => {});

    // Resolve runtime app version & schedule silent startup + periodic update checks (if enabled)
    void refreshExtensions(activeProject.value?.workDir);
    if (syncConfig.value.enabled) {
      void refreshSyncPassphraseStatus();
      if (typeof window !== "undefined") {
        window.setTimeout(() => void syncNow("boot"), 1500);
      }
    } else {
      void refreshSyncPassphraseStatus();
    }
    rescheduleSyncPollTimer();
    void getAppVersionNative("1.4.10").then((ver) => {
      if (ver) appVersion.value = ver;
    });
    if (typeof window !== "undefined") {
      window.setTimeout(() => {
        if (autoCheckUpdates.value) {
          void checkAppUpdate({ silent: true });
        }
      }, 2500);
      window.setInterval(
        () => {
          if (autoCheckUpdates.value) {
            void checkAppUpdate({ silent: true });
          }
        },
        6 * 60 * 60 * 1000,
      );
    }
  }

  async function checkApiBot(bot: BotConfig): Promise<void> {
    if (!bot.api) return;
    const rt = ensureRuntime(bot.id);
    rt.botHandle = bot.api.handle;
    rt.lastError = undefined;
    rt.status = bot.enabled ? "connecting" : "offline";
    if (!bot.enabled) return;
    const profile = bot.api;
    try {
      await checkApiProfile(profile);
      if (bots.value.find((b) => b.id === bot.id)?.api === profile) rt.status = "online";
    } catch (err) {
      if (bots.value.find((b) => b.id === bot.id)?.api !== profile) return;
      rt.status = "error";
      rt.lastError = String(err);
    }
  }

  function ensureBotConnection(bot: BotConfig): void {
    if (bot.api) {
      void checkApiBot(bot);
      return;
    }
    const rt = ensureRuntime(bot.id);
    rt.status = "offline";
  }

  async function syncAllConnections(): Promise<void> {
    await Promise.all(bots.value.filter((bot) => bot.api).map(checkApiBot));
  }

  function decorateLoadedMessages(rows: ChatMessage[]): void {
    for (const m of rows) {
      attachStaleSessionRecoveryButton(m);
    }
  }

  const chatHistoryEpochByChat = new Map<string, number>();

  function getChatHistoryEpoch(chatId: string): number {
    return chatHistoryEpochByChat.get(chatId) ?? 0;
  }

  function bumpChatHistoryEpoch(chatId: string): number {
    if (!chatId) return 0;
    const next = getChatHistoryEpoch(chatId) + 1;
    chatHistoryEpochByChat.set(chatId, next);
    return next;
  }

  function purgeChatScopedReviewsAndAdoptions(chatId: string): void {
    if (!chatId) return;
    delete turnAdoptionsByChat[chatId];
    for (const [mid, rec] of Object.entries(peerReviewsByMessageId)) {
      if (rec?.chatId === chatId) {
        delete peerReviewsByMessageId[mid];
      }
    }
  }

  function clearChatHistoryCaches(chatId: string): void {
    bumpChatHistoryEpoch(chatId);
    delete chatWindowStates[chatId];
    delete chatOutlineByChat[chatId];
    delete readingReturnByChat[chatId];
    delete authoritativeContextCache[chatId];
    warmingAuthoritativeChats.delete(chatId);
  }

  function isChatWindowComplete(chatId: string): boolean {
    const ws = chatWindowStates[chatId];
    if (!ws) return Array.isArray(messagesByChat[chatId]);
    return ws.loaded && !ws.hasMoreBefore && !ws.hasMoreAfter;
  }

  async function refreshChatOutline(chatId: string): Promise<void> {
    if (!chatId) return;
    const reqEpoch = getChatHistoryEpoch(chatId);
    try {
      const outline = await loadChatOutline(chatId);
      if (
        getChatHistoryEpoch(chatId) !== reqEpoch ||
        !isChatTargetStillAlive({ chatId, requirements: requirements.value, bots: bots.value })
      ) {
        return;
      }
      chatOutlineByChat[chatId] = outline;
    } catch {
      // Keep existing outline if background refresh fails
    }
  }

  async function getAuthoritativeChatMessages(chatId: string): Promise<ChatMessage[]> {
    if (!chatId) return [];
    if (isChatWindowComplete(chatId) && messagesByChat[chatId]) {
      return [...messagesByChat[chatId]];
    }
    const reqEpoch = getChatHistoryEpoch(chatId);
    const complete = await readCompleteChatMessages(chatId);
    if (
      getChatHistoryEpoch(chatId) !== reqEpoch ||
      !isChatTargetStillAlive({ chatId, requirements: requirements.value, bots: bots.value })
    ) {
      return messagesByChat[chatId] ? [...messagesByChat[chatId]] : [];
    }
    if (complete.messages.length === 0 && (messagesByChat[chatId]?.length || 0) > 0) {
      return [...messagesByChat[chatId]];
    }
    const liveById = new Map((messagesByChat[chatId] || []).map((m) => [m.id, m]));
    const merged = complete.messages.map((m) => {
      const live = liveById.get(m.id);
      if (live) return live;
      attachStaleSessionRecoveryButton(m);
      return m;
    });
    authoritativeContextCache[chatId] = merged;
    return [...merged];
  }

  function getContextSourceMessagesSync(chatId: string): ChatMessage[] {
    if (!chatId) return [];
    if (isChatWindowComplete(chatId)) {
      return messagesByChat[chatId] || [];
    }
    if (authoritativeContextCache[chatId]) {
      return authoritativeContextCache[chatId];
    }
    if (!warmingAuthoritativeChats.has(chatId)) {
      warmingAuthoritativeChats.add(chatId);
      void getAuthoritativeChatMessages(chatId).finally(() => {
        warmingAuthoritativeChats.delete(chatId);
      });
    }
    return messagesByChat[chatId] || [];
  }

  async function loadChatHistory(chatId: string): Promise<void> {
    if (!chatId) return;
    const reqEpoch = bumpChatHistoryEpoch(chatId);
    const [page, outline] = await Promise.all([
      queryChatMessagesPage(chatId, { mode: "latest", limit: INITIAL_CHAT_WINDOW_LIMIT }),
      loadChatOutline(chatId),
    ]);
    if (
      getChatHistoryEpoch(chatId) !== reqEpoch ||
      !isChatTargetStillAlive({ chatId, requirements: requirements.value, bots: bots.value })
    ) {
      return;
    }
    decorateLoadedMessages(page.messages);
    messagesByChat[chatId] = page.messages;
    chatWindowStates[chatId] = buildWindowStateFromPage(page);
    chatOutlineByChat[chatId] = outline;
    delete authoritativeContextCache[chatId];
  }

  async function loadOlderChatMessages(chatId?: string): Promise<number> {
    const cid = chatId || activeChatId.value;
    if (!cid) return 0;
    const ws = chatWindowStates[cid];
    if (!ws || !ws.hasMoreBefore || ws.loadingBefore || !ws.oldestCursor) return 0;
    const reqEpoch = getChatHistoryEpoch(cid);
    ws.loadingBefore = true;
    try {
      const page = await queryChatMessagesPage(cid, {
        mode: "before",
        limit: CHAT_PAGE_STEP_LIMIT,
        cursor: ws.oldestCursor,
      });
      const latestWs = chatWindowStates[cid];
      if (
        getChatHistoryEpoch(cid) !== reqEpoch ||
        !latestWs ||
        !isChatTargetStillAlive({ chatId: cid, requirements: requirements.value, bots: bots.value })
      ) {
        ws.loadingBefore = false;
        if (latestWs && latestWs !== ws) latestWs.loadingBefore = false;
        return 0;
      }
      decorateLoadedMessages(page.messages);
      const merged = mergeOlderPageIntoWindow(messagesByChat[cid] || [], latestWs, page);
      messagesByChat[cid] = merged.messages;
      chatWindowStates[cid] = merged.state;
      return merged.addedCount;
    } catch (err) {
      ws.loadingBefore = false;
      if (chatWindowStates[cid]) chatWindowStates[cid].loadingBefore = false;
      throw err;
    }
  }

  async function loadNewerChatMessages(chatId?: string): Promise<number> {
    const cid = chatId || activeChatId.value;
    if (!cid) return 0;
    const ws = chatWindowStates[cid];
    if (!ws || !ws.hasMoreAfter || ws.loadingAfter || !ws.newestCursor) return 0;
    const reqEpoch = getChatHistoryEpoch(cid);
    ws.loadingAfter = true;
    try {
      const page = await queryChatMessagesPage(cid, {
        mode: "after",
        limit: CHAT_PAGE_STEP_LIMIT,
        cursor: ws.newestCursor,
      });
      const latestWs = chatWindowStates[cid];
      if (
        getChatHistoryEpoch(cid) !== reqEpoch ||
        !latestWs ||
        !isChatTargetStillAlive({ chatId: cid, requirements: requirements.value, bots: bots.value })
      ) {
        ws.loadingAfter = false;
        if (latestWs && latestWs !== ws) latestWs.loadingAfter = false;
        return 0;
      }
      decorateLoadedMessages(page.messages);
      const merged = mergeNewerPageIntoWindow(messagesByChat[cid] || [], latestWs, page);
      messagesByChat[cid] = merged.messages;
      chatWindowStates[cid] = merged.state;
      return merged.addedCount;
    } catch (err) {
      ws.loadingAfter = false;
      if (chatWindowStates[cid]) chatWindowStates[cid].loadingAfter = false;
      throw err;
    }
  }

  async function reloadLatestChatWindow(chatId?: string): Promise<void> {
    const cid = chatId || activeChatId.value;
    if (!cid) return;
    await loadChatHistory(cid);
    readingReturnByChat[cid] = null;
  }

  function triggerMessageHighlight(msgId: string): void {
    if (highlightedMessageId.value === msgId) {
      highlightedMessageId.value = null;
    }
    highlightedMessageId.value = msgId;
    if (typeof window !== "undefined") {
      window.setTimeout(() => {
        if (highlightedMessageId.value === msgId) {
          highlightedMessageId.value = null;
        }
      }, 2800);
    }
  }

  async function locateMessageInChat(
    chatId: string,
    messageId: string,
    returnAnchor?: {
      anchorMessageId: string | null;
      anchorOffsetPx?: number;
      anchorCreatedAt?: string;
      fallbackMessageIds?: string[];
      scrollTop: number;
    },
    opts?: { bypassViewCheck?: boolean },
  ): Promise<"in_window" | "loaded_around" | "not_found" | "error" | "prompt_view_switch"> {
    const cleanId = messageId.trim();
    if (!chatId || !cleanId) return "not_found";
    const reqEpoch = getChatHistoryEpoch(chatId);
    const isAliveAndSameEpoch = () =>
      getChatHistoryEpoch(chatId) === reqEpoch &&
      isChatTargetStillAlive({ chatId, requirements: requirements.value, bots: bots.value });
    if (!isAliveAndSameEpoch()) return "not_found";
    const effectiveReturnAnchor =
      returnAnchor ??
      (chatId === activeChatId.value && activeScrollAnchorReader
        ? activeScrollAnchorReader()
        : undefined);

    const existingInWindow = (messagesByChat[chatId] || []).find(
      (m) => m.id === cleanId && !m.deletedAt,
    );
    let locatedOutcome: Awaited<ReturnType<typeof locateChatMessageWindow>> | null = null;
    let targetMsg: ChatMessage | undefined = existingInWindow;

    if (!targetMsg) {
      locatedOutcome = await locateChatMessageWindow(
        chatId,
        cleanId,
        LOCATE_WINDOW_RADIUS,
        LOCATE_WINDOW_RADIUS,
      );
      if (!isAliveAndSameEpoch()) {
        return "not_found";
      }
      if (locatedOutcome.status === "not_found") {
        showToast(msgText("targetMessageNotFoundOrDeleted"));
        return "not_found";
      }
      if (locatedOutcome.status === "error") {
        showToast(locatedOutcome.error);
        return "error";
      }
      if (locatedOutcome.status === "loaded_around") {
        targetMsg = locatedOutcome.page.messages.find((m) => m.id === cleanId && !m.deletedAt);
      }
      if (!targetMsg) {
        showToast(msgText("targetMessageNotFoundOrDeleted"));
        return "not_found";
      }
    }

    const buildSavedReturnPosition = (): ReadingReturnPosition => ({
      chatId,
      anchorMessageId: effectiveReturnAnchor?.anchorMessageId ?? null,
      anchorOffsetPx: effectiveReturnAnchor?.anchorOffsetPx ?? 0,
      anchorCreatedAt: effectiveReturnAnchor?.anchorCreatedAt,
      fallbackMessageIds: effectiveReturnAnchor?.fallbackMessageIds
        ? [...effectiveReturnAnchor.fallbackMessageIds]
        : undefined,
      scrollTop: effectiveReturnAnchor?.scrollTop ?? 0,
      aiFilterBotIds: [...aiFilterBotIds.value],
      aiFilterIncludeUser: aiFilterIncludeUser.value,
      aiFilterOnlyReports: aiFilterOnlyReports.value,
      compareViewActive: isCompareViewActive(chatId),
    });

    if (!opts?.bypassViewCheck && chatId === activeChatId.value) {
      const hasActiveFilter = aiFilterOnlyReports.value || aiFilterBotIds.value.length > 0;
      const hiddenByFilter =
        hasActiveFilter &&
        filterChatMessagesByBots([targetMsg], aiFilterBotIds.value, {
          includeUser: aiFilterIncludeUser.value,
          onlyReports: aiFilterOnlyReports.value,
        }).length === 0;
      const hiddenByCompareView =
        isCompareViewActive(chatId) && targetMsg.kind !== "context_divider";

      if (hiddenByFilter || hiddenByCompareView) {
        const savedReturn = effectiveReturnAnchor
          ? buildSavedReturnPosition()
          : readingReturnByChat[chatId] ?? buildSavedReturnPosition();
        pendingLocateViewSwitch.value = {
          chatId,
          messageId: cleanId,
          hiddenByFilter,
          hiddenByCompareView,
          onConfirm: async () => {
            pendingLocateViewSwitch.value = null;
            if (!isAliveAndSameEpoch()) return;
            readingReturnByChat[chatId] = savedReturn;
            if (hiddenByFilter) {
              aiFilterBotIds.value = [];
              aiFilterIncludeUser.value = false;
              aiFilterOnlyReports.value = false;
            }
            if (hiddenByCompareView) {
              compareViewByChat[chatId] = false;
            }
            if (locatedOutcome && locatedOutcome.status === "loaded_around") {
              decorateLoadedMessages(locatedOutcome.page.messages);
              const curState = chatWindowStates[chatId] || createEmptyChatWindowState();
              const merged = mergeLocatedPageIntoWindow(
                messagesByChat[chatId] || [],
                curState,
                locatedOutcome.page,
              );
              messagesByChat[chatId] = merged.messages;
              chatWindowStates[chatId] = merged.state;
            }
            triggerMessageHighlight(cleanId);
          },
          onCancel: () => {
            pendingLocateViewSwitch.value = null;
          },
        };
        return "prompt_view_switch";
      }
    }

    if (effectiveReturnAnchor) {
      readingReturnByChat[chatId] = buildSavedReturnPosition();
    }

    if (existingInWindow) {
      triggerMessageHighlight(cleanId);
      return "in_window";
    }

    if (locatedOutcome && locatedOutcome.status === "loaded_around") {
      if (!isAliveAndSameEpoch()) return "not_found";
      decorateLoadedMessages(locatedOutcome.page.messages);
      const curState = chatWindowStates[chatId] || createEmptyChatWindowState();
      const merged = mergeLocatedPageIntoWindow(
        messagesByChat[chatId] || [],
        curState,
        locatedOutcome.page,
      );
      messagesByChat[chatId] = merged.messages;
      chatWindowStates[chatId] = merged.state;
      triggerMessageHighlight(cleanId);
      return "loaded_around";
    }
    return "in_window";
  }

  async function confirmPendingLocateViewSwitch(): Promise<void> {
    const pending = pendingLocateViewSwitch.value;
    if (!pending) return;
    await pending.onConfirm();
  }

  function cancelPendingLocateViewSwitch(): void {
    const pending = pendingLocateViewSwitch.value;
    if (!pending) return;
    if (pending.onCancel) {
      pending.onCancel();
    } else {
      pendingLocateViewSwitch.value = null;
    }
  }

  function dismissReadingReturnPosition(chatId?: string): void {
    const cid = chatId || activeChatId.value;
    if (!cid) return;
    readingReturnByChat[cid] = null;
  }

  async function restoreReadingReturnPosition(chatId?: string): Promise<{
    status: "restored" | "nearest_fallback" | "none";
    anchorMessageId: string | null;
    anchorOffsetPx: number;
    scrollTop: number;
  }> {
    const cid = chatId || activeChatId.value;
    if (!cid) {
      return { status: "none", anchorMessageId: null, anchorOffsetPx: 0, scrollTop: 0 };
    }
    const reqEpoch = getChatHistoryEpoch(cid);
    const isAliveAndSameEpoch = () =>
      getChatHistoryEpoch(cid) === reqEpoch &&
      isChatTargetStillAlive({ chatId: cid, requirements: requirements.value, bots: bots.value });
    if (!isAliveAndSameEpoch()) {
      return { status: "none", anchorMessageId: null, anchorOffsetPx: 0, scrollTop: 0 };
    }
    const saved = readingReturnByChat[cid];
    if (!saved) {
      return { status: "none", anchorMessageId: null, anchorOffsetPx: 0, scrollTop: 0 };
    }
    readingReturnByChat[cid] = null;

    aiFilterBotIds.value = [...saved.aiFilterBotIds];
    aiFilterIncludeUser.value = saved.aiFilterIncludeUser;
    aiFilterOnlyReports.value = saved.aiFilterOnlyReports;
    if (typeof saved.compareViewActive === "boolean") {
      compareViewByChat[cid] = saved.compareViewActive;
    }

    if (!saved.anchorMessageId) {
      return {
        status: "restored",
        anchorMessageId: null,
        anchorOffsetPx: saved.anchorOffsetPx ?? 0,
        scrollTop: saved.scrollTop,
      };
    }

    const ensureLoadedById = async (targetId: string): Promise<boolean> => {
      if (!isAliveAndSameEpoch()) return false;
      if ((messagesByChat[cid] || []).some((m) => m.id === targetId && !m.deletedAt)) {
        return true;
      }
      const loc = await locateChatMessageWindow(
        cid,
        targetId,
        LOCATE_WINDOW_RADIUS,
        LOCATE_WINDOW_RADIUS,
      );
      if (!isAliveAndSameEpoch()) return false;
      if (loc.status === "loaded_around") {
        decorateLoadedMessages(loc.page.messages);
        const curState = chatWindowStates[cid] || createEmptyChatWindowState();
        const merged = mergeLocatedPageIntoWindow(messagesByChat[cid] || [], curState, loc.page);
        messagesByChat[cid] = merged.messages;
        chatWindowStates[cid] = merged.state;
        return true;
      }
      return false;
    };

    if (await ensureLoadedById(saved.anchorMessageId)) {
      return {
        status: "restored",
        anchorMessageId: saved.anchorMessageId,
        anchorOffsetPx: saved.anchorOffsetPx ?? 0,
        scrollTop: saved.scrollTop,
      };
    }
    if (!isAliveAndSameEpoch()) {
      return { status: "none", anchorMessageId: null, anchorOffsetPx: 0, scrollTop: 0 };
    }

    // P-09: Original anchor was deleted; locate nearest surviving message and notify user
    let nearestId: string | null = null;
    for (const candidateId of saved.fallbackMessageIds ?? []) {
      if (candidateId && candidateId !== saved.anchorMessageId && (await ensureLoadedById(candidateId))) {
        nearestId = candidateId;
        break;
      }
      if (!isAliveAndSameEpoch()) {
        return { status: "none", anchorMessageId: null, anchorOffsetPx: 0, scrollTop: 0 };
      }
    }
    if (!nearestId && saved.anchorCreatedAt) {
      const beforePage = await queryChatMessagesPage(cid, {
        mode: "before",
        limit: 1,
        cursor: { createdAt: saved.anchorCreatedAt, id: saved.anchorMessageId },
      });
      if (!isAliveAndSameEpoch()) {
        return { status: "none", anchorMessageId: null, anchorOffsetPx: 0, scrollTop: 0 };
      }
      if (beforePage.messages.length > 0 && (await ensureLoadedById(beforePage.messages[0].id))) {
        nearestId = beforePage.messages[0].id;
      } else {
        if (!isAliveAndSameEpoch()) {
          return { status: "none", anchorMessageId: null, anchorOffsetPx: 0, scrollTop: 0 };
        }
        const afterPage = await queryChatMessagesPage(cid, {
          mode: "after",
          limit: 1,
          cursor: { createdAt: saved.anchorCreatedAt, id: saved.anchorMessageId },
        });
        if (!isAliveAndSameEpoch()) {
          return { status: "none", anchorMessageId: null, anchorOffsetPx: 0, scrollTop: 0 };
        }
        if (afterPage.messages.length > 0 && (await ensureLoadedById(afterPage.messages[0].id))) {
          nearestId = afterPage.messages[0].id;
        }
      }
    }
    if (!isAliveAndSameEpoch()) {
      return { status: "none", anchorMessageId: null, anchorOffsetPx: 0, scrollTop: 0 };
    }
    if (!nearestId) {
      const curVisible = (messagesByChat[cid] || []).filter((m) => !m.deletedAt);
      if (curVisible.length > 0) {
        nearestId = curVisible[curVisible.length - 1].id;
      }
    }
    showToast(msgText("returnAnchorDeletedNearestLocated"));
    if (nearestId) {
      triggerMessageHighlight(nearestId);
    }
    return {
      status: "nearest_fallback",
      anchorMessageId: nearestId,
      anchorOffsetPx: 0,
      scrollTop: saved.scrollTop,
    };
  }

  function enterMessageSelectMode(initialMsgId?: string): void {
    isSelectingMessages.value = true;
    selectedMessageIds.value = initialMsgId ? [initialMsgId] : [];
  }

  function exitMessageSelectMode(): void {
    isSelectingMessages.value = false;
    selectedMessageIds.value = [];
  }

  function toggleMessageSelectMode(): void {
    if (isSelectingMessages.value) {
      exitMessageSelectMode();
    } else {
      enterMessageSelectMode();
    }
  }

  function toggleMessageSelected(msgId: string): void {
    if (!msgId) return;
    const idx = selectedMessageIds.value.indexOf(msgId);
    if (idx >= 0) {
      selectedMessageIds.value.splice(idx, 1);
    } else {
      selectedMessageIds.value.push(msgId);
    }
  }

  function setMessagesSelected(msgIds: string[], selected: boolean): void {
    if (msgIds.length === 0) return;
    const set = new Set(selectedMessageIds.value);
    for (const id of msgIds) {
      if (!id) continue;
      if (selected) {
        set.add(id);
      } else {
        set.delete(id);
      }
    }
    selectedMessageIds.value = Array.from(set);
  }

  function selectAllActiveMessages(): void {
    selectedMessageIds.value = activeMessages.value.map((m) => m.id);
  }

  async function deleteMessagesByIds(chatId: string, messageIds: string[]): Promise<number> {
    const spaceKey = captureSyncSpace();
    const cleanIds = Array.from(new Set(messageIds.map((id) => id.trim()).filter(Boolean)));
    if (!chatId || cleanIds.length === 0) return 0;

    const idSet = new Set(cleanIds);
    const curList = await getAuthoritativeChatMessages(chatId);
    for (let i = 0; i < curList.length; i += 1) {
      const candidate = curList[i];
      if (candidate.senderType !== "user" || !idSet.has(candidate.id)) continue;
      for (let j = i + 1; j < curList.length; j += 1) {
        const follower = curList[j];
        if (follower.kind === "context_divider" || follower.senderType === "user") break;
        if (follower.senderType === "bot" && !follower.triggerMessageId && !idSet.has(follower.id)) {
          follower.triggerMessageId = candidate.id;
          const memRow = (messagesByChat[chatId] || []).find((m) => m.id === follower.id);
          if (memRow) memRow.triggerMessageId = candidate.id;
          await persistMessage(follower);
        }
      }
    }
    const deletedAt = new Date().toISOString();
    const ops = spaceKey ? cleanIds.map((id): SyncOpRecord => ({
      schema: "moonstone.sync_op.v1",
      opId: createId("sop"),
      deviceId: syncConfig.value.deviceId || "local",
      createdAt: deletedAt,
      op: "delete_message",
      targetId: id,
      chatId,
      deletedAt,
    })) : [];
    const persistedRemoved = await deletePersistedMessagesByIds(
      chatId, cleanIds, ops.map((op) => ({ spaceKey, op })),
    );
    const latest = messagesByChat[chatId] || [];
    const beforeCount = latest.length;
    messagesByChat[chatId] = latest.filter((m) => !idSet.has(m.id));
    const removedInMem = beforeCount - messagesByChat[chatId].length;
    const ws = chatWindowStates[chatId];
    if (ws) {
      const rest = messagesByChat[chatId];
      ws.oldestCursor = rest.length > 0 ? makeMessageCursor(rest[0]) : null;
      ws.newestCursor = rest.length > 0 ? makeMessageCursor(rest[rest.length - 1]) : null;
    }
    delete authoritativeContextCache[chatId];
    if (chatOutlineByChat[chatId]) {
      chatOutlineByChat[chatId] = chatOutlineByChat[chatId].filter((n) => !idSet.has(n.id));
    }

    if (replyDraft.value && idSet.has(replyDraft.value.messageId)) {
      replyDraft.value = null;
    }
    if (highlightedMessageId.value && idSet.has(highlightedMessageId.value)) {
      highlightedMessageId.value = null;
    }
    cancelQueuedBotsIfTriggerDeleted(chatId, idSet);

    for (const id of cleanIds) {
      deletedMessageTombstones[id] = deletedAt;
      if (peerReviewsByMessageId[id]) {
        delete peerReviewsByMessageId[id];
      }
    }
    for (const op of ops) enqueueSyncOp(spaceKey, op);
    // P-02: If any deleted message was an adopted reply, clear adoption and restore non-manual peer exclusions.
    const chatAdoptions = turnAdoptionsByChat[chatId];
    if (chatAdoptions) {
      let adoptionChanged = false;
      const memById = new Map((messagesByChat[chatId] || []).map((m) => [m.id, m]));
      for (const [turnKey, rec] of Object.entries(chatAdoptions)) {
        if (rec.action === "adopt" && idSet.has(rec.adoptedMessageId)) {
          chatAdoptions[turnKey] = {
            ...rec,
            action: "undo",
            updatedAt: deletedAt,
            opId: createId("adopt"),
          };
          adoptionChanged = true;
          for (const peerId of rec.autoExcludedIds) {
            if (idSet.has(peerId)) continue;
            const peer = curList.find((m) => m.id === peerId && !m.deletedAt);
            if (
              peer &&
              !peer.manualExcludeFromContext &&
              !isPeerReviewCardMessage(peer, peerReviewsByMessageId) &&
              peer.excludeFromContext
            ) {
              peer.excludeFromContext = false;
              peer.updatedAt = deletedAt;
              const memPeer = memById.get(peer.id);
              if (memPeer && memPeer !== peer) {
                memPeer.excludeFromContext = false;
                memPeer.updatedAt = deletedAt;
              }
              await persistPatch(spaceKey, peer, {
                excludeFromContext: false,
                manualExcludeFromContext: false,
                updatedAt: deletedAt,
              });
            }
          }
        }
      }
      if (adoptionChanged) {
        await saveState();
      }
    }
    selectedMessageIds.value = selectedMessageIds.value.filter((id) => !idSet.has(id));
    if (selectedMessageIds.value.length === 0 || (messagesByChat[chatId]?.length || 0) === 0) {
      exitMessageSelectMode();
    }

    const count = Math.max(removedInMem, persistedRemoved);
    return count;
  }

  async function deleteSelectedMessages(): Promise<number> {
    const cid = activeChatId.value;
    if (!cid || selectedMessageIds.value.length === 0) return 0;
    const ids = [...selectedMessageIds.value];
    const count = await deleteMessagesByIds(cid, ids);
    exitMessageSelectMode();
    return count;
  }

  async function clearActiveChatMessages(): Promise<void> {
    const cid = activeChatId.value;
    if (!cid) return;
    bumpChatHistoryEpoch(cid);
    messagesByChat[cid] = [];
    chatWindowStates[cid] = {
      ...createEmptyChatWindowState(),
      loaded: true,
    };
    chatOutlineByChat[cid] = [];
    delete authoritativeContextCache[cid];
    warmingAuthoritativeChats.delete(cid);
    const hadReviewsOrAdoptions =
      Boolean(turnAdoptionsByChat[cid]) ||
      Object.values(peerReviewsByMessageId).some((rec) => rec?.chatId === cid);
    purgeChatScopedReviewsAndAdoptions(cid);
    if (replyDraft.value) {
      replyDraft.value = null;
    }
    highlightedMessageId.value = null;
    cancelQueuedBotsIfTriggerDeleted(cid, null);
    await deletePersistedMessagesForChat(cid);
    bumpChatHistoryEpoch(cid);
    if (hadReviewsOrAdoptions) {
      await saveState();
    }
    exitMessageSelectMode();
  }

  function resetAiFilter(): void {
    aiFilterBotIds.value = [];
    aiFilterIncludeUser.value = false;
    aiFilterOnlyReports.value = false;
  }

  function toggleAiFilterBot(botId: string): void {
    aiFilterOnlyReports.value = false;
    const idx = aiFilterBotIds.value.indexOf(botId);
    if (idx >= 0) {
      aiFilterBotIds.value = aiFilterBotIds.value.filter((id) => id !== botId);
    } else {
      aiFilterBotIds.value = [...aiFilterBotIds.value, botId];
    }
  }

  function toggleAiFilterIncludeUser(): void {
    aiFilterIncludeUser.value = !aiFilterIncludeUser.value;
  }

  function toggleAiFilterOnlyReports(): void {
    const next = !aiFilterOnlyReports.value;
    aiFilterOnlyReports.value = next;
    if (next) {
      aiFilterBotIds.value = [];
      aiFilterIncludeUser.value = false;
    }
  }

  async function selectDM(botId: string): Promise<void> {
    const cid = dmChatId(botId);
    if (activeChatId.value !== cid) resetAiFilter();
    exitMessageSelectMode();
    activeTarget.value = { kind: "dm", botId, chatId: cid };
    unreadByChat[cid] = 0;
    replyDraft.value = null;
    lockConflictNotice.value = null;
    await loadChatHistory(cid);
    await saveState();
  }

  async function selectRequirement(requirementId: string): Promise<void> {
    const req = requirements.value.find((r) => r.id === requirementId);
    if (!req) return;
    if (activeChatId.value !== req.chatId) resetAiFilter();
    exitMessageSelectMode();
    activeTarget.value = {
      kind: "requirement",
      groupId: req.groupId,
      projectId: req.projectId,
      requirementId: req.id,
      chatId: req.chatId,
    };
    unreadByChat[req.chatId] = 0;
    replyDraft.value = null;
    lockConflictNotice.value = null;
    await loadChatHistory(req.chatId);
    await saveState();
    void syncRequirementContext(req.id);
    const proj = projects.value.find((p) => p.id === req.projectId);
    void refreshExtensions(proj?.workDir);
  }

  async function clearActiveTarget(scope?: string): Promise<void> {
    if (scope && !scope.startsWith("dm:") && groups.value.some((g) => g.id === scope)) {
      activeGroupScope.value = scope;
    }
    if (!activeTarget.value) return;
    resetAiFilter();
    exitMessageSelectMode();
    activeTarget.value = null;
    replyDraft.value = null;
    lockConflictNotice.value = null;
    highlightedMessageId.value = null;
    await saveState();
  }

  async function selectProjectHome(scope: string): Promise<void> {
    if (!scope.startsWith("dm:") && groups.value.some((g) => g.id === scope)) {
      activeGroupScope.value = scope;
    }
    const available = new Set(projects.value.filter((p) => p.groupId === scope && !p.archived).map((p) => p.id));
    const req = requirements.value.find((r) => available.has(r.projectId));
    if (req) return selectRequirement(req.id);
    const owner = bots.value.find((b) => dmChatId(b.id) === scope);
    if (owner) return selectDM(owner.id);
    resetAiFilter();
    exitMessageSelectMode();
    activeTarget.value = null;
    replyDraft.value = null;
    lockConflictNotice.value = null;
    await saveState();
  }

  async function navigateToChatId(chatId: string, highlightMsgId?: string): Promise<void> {
    const req = requirements.value.find((r) => r.chatId === chatId);
    const sameChat = activeChatId.value === chatId;
    const preJumpAnchor =
      sameChat && highlightMsgId && activeScrollAnchorReader
        ? activeScrollAnchorReader()
        : undefined;
    if (!sameChat) {
      if (req) {
        await selectRequirement(req.id);
      } else if (chatId.startsWith("dm:")) {
        const botId = chatId.slice(3);
        if (bots.value.some((b) => b.id === botId)) {
          await selectDM(botId);
        }
      }
    }
    if (highlightMsgId) {
      await locateMessageInChat(chatId, highlightMsgId, preJumpAnchor);
    }
  }

  async function appendAndPersistMessage(msg: ChatMessage): Promise<void> {
    const spaceKey = captureSyncSpace();
    if (!messagesByChat[msg.chatId]) {
      if (typeof loadChatHistory === "function") {
        await loadChatHistory(msg.chatId);
      } else {
        messagesByChat[msg.chatId] = await loadMessagesForChat(msg.chatId, 500);
      }
    }
    const list = messagesByChat[msg.chatId] || (messagesByChat[msg.chatId] = []);
    if (msg.botId && msg.seqId && list.some((m) => m.botId === msg.botId && m.seqId === msg.seqId)) {
      return;
    }
    const { handleByBotId } = buildBotHandleLookup(bots.value, botRuntime);
    const sanitized = sanitizeMessageForSync(msg, handleByBotId);
    await persistLocalOp(spaceKey, msg, {
      schema: "moonstone.sync_op.v1",
      opId: createId("sop"),
      deviceId: syncConfig.value.deviceId || "local",
      createdAt: msg.updatedAt || msg.createdAt || new Date().toISOString(),
      op: "upsert_message",
      targetId: msg.id,
      chatId: msg.chatId,
      message: sanitized,
    });
    if (typeof chatWindowStates !== "undefined") {
      const curWindow = chatWindowStates[msg.chatId] || {
        ...createEmptyChatWindowState(),
        loaded: true,
        oldestCursor: list.length > 0 ? makeMessageCursor(list[0]) : null,
        newestCursor: list.length > 0 ? makeMessageCursor(list[list.length - 1]) : null,
      };
      const updatedWindow = applyLiveUpsertToWindow(list, curWindow, msg);
      messagesByChat[msg.chatId] = updatedWindow.messages;
      chatWindowStates[msg.chatId] = updatedWindow.state;
    } else {
      const existingIdx = list.findIndex((m) => m.id === msg.id);
      if (existingIdx >= 0) {
        list[existingIdx] = msg;
      } else {
        list.push(msg);
      }
    }
    if (typeof authoritativeContextCache !== "undefined") {
      delete authoritativeContextCache[msg.chatId];
    }
    if (
      typeof refreshChatOutline === "function" &&
      (msg.senderType === "user" || msg.kind === "context_divider" || msg.pinned)
    ) {
      void refreshChatOutline(msg.chatId);
    }
  }

  async function resetActiveDmSession(): Promise<void> {
    const target = activeTarget.value;
    if (!target || !isPrivate.value) return;
    await insertContextDivider(target.chatId);
  }

  function notifyIfInactive(chatId: string, senderName: string, body: string): void {
    const isDocumentVisible =
      typeof document !== "undefined" && document.visibilityState === "visible";
    const isCurrentVisible = activeChatId.value === chatId && isDocumentVisible;
    if (!isCurrentVisible) {
      unreadByChat[chatId] = (unreadByChat[chatId] || 0) + 1;
      void saveState();
    }

    if (!desktopNotifications.value) {
      return;
    }

    const isWindowFocused =
      isDocumentVisible && (typeof document.hasFocus !== "function" || document.hasFocus());
    if (isCurrentVisible && isWindowFocused) {
      return;
    }

    const now = Date.now();
    if (now - lastDesktopNotifyAt < 1200) {
      return;
    }
    lastDesktopNotifyAt = now;

    let scopeLabel = `💬 ${senderName}`;
    const req = requirements.value.find((r) => r.chatId === chatId);
    if (req) {
      const proj = projects.value.find((p) => p.id === req.projectId);
      scopeLabel = `${proj?.name || msgText("project")} / ${req.title} · ${senderName}`;
    }
    const preview = (body || "").replace(/\s+/g, " ").trim().slice(0, 120) || msgText("newReply");
    void sendNativeNotification(scopeLabel, preview, () => {
      void navigateToChatId(chatId);
    });
  }

  async function maybeReleaseProjectLock(chatId: string): Promise<void> {
    await writeLockCoordinator.maybeReleaseForChat(chatId);
  }

  function extractMentions(text: string): string[] {
    const found = new Set<string>();
    const re = /@([a-zA-Z0-9_.-]{2,64})/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      found.add(match[1].toLowerCase());
    }
    return Array.from(found);
  }

  const apiPending = new Map<string, string>();
  const sequentialQueues = new Map<string, SequentialQueueEntry>();

  function cancelQueuedBotsIfTriggerDeleted(
    chatId: string,
    deletedIds: ReadonlySet<string> | null,
  ): void {
    const queue = sequentialQueues.get(chatId);
    if (!queue) return;
    if (deletedIds !== null && (!queue.triggerMessageId || !deletedIds.has(queue.triggerMessageId))) {
      return;
    }
    queue.cancelled = true;
    queue.localTurn?.finish();
    for (const queuedBotId of queue.botIds) {
      const qKey = `${queuedBotId}:${chatId}`;
      if (!apiPending.has(qKey)) {
        delete progressByKey[qKey];
      }
    }
    queue.botIds.clear();
    sequentialQueues.delete(chatId);
  }

  async function readFileAsDataUrl(file: File): Promise<{ dataUrl: string; base64: string }> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const comma = result.indexOf(",");
        if (!result || comma < 0) {
          reject(new Error(msgText("couldNotReadTheImage")));
          return;
        }
        resolve({ dataUrl: result, base64: result.slice(comma + 1) });
      };
      reader.onerror = () => reject(new Error(msgText("couldNotReadTheImage")));
      reader.readAsDataURL(file);
    });
  }

  function resolveGroupIdForChat(chatId?: string): string | null {
    if (!chatId) return null;
    return resolveChatGroupId(chatId, requirements.value, groups.value, group.value.id);
  }

  function evictBotFromChatQueue(botId: string, chatId: string): void {
    const queue = sequentialQueues.get(chatId);
    if (queue?.localTurn?.botId === botId) {
      queue.cancelled = true;
      queue.localTurn.finish();
    }
    if (queue && queue.botIds.delete(botId)) {
      const qKey = `${botId}:${chatId}`;
      if (!apiPending.has(qKey)) {
        delete progressByKey[qKey];
      }
    }
  }

  function evictBotFromSequentialQueues(botId: string, onlyGroupId?: string): void {
    for (const cid of sequentialQueues.keys()) {
      if (onlyGroupId && resolveGroupIdForChat(cid) !== onlyGroupId) {
        continue;
      }
      evictBotFromChatQueue(botId, cid);
    }
  }

  function abortChatExecution(chatId: string, _groupIdForCancel?: string): void {
    if (!chatId) return;
    const queue = sequentialQueues.get(chatId);
    if (queue) {
      queue.cancelled = true;
      queue.localTurn?.finish();
      queue.botIds.clear();
      sequentialQueues.delete(chatId);
    }
    const suffix = `:${chatId}`;
    for (const key of Array.from(apiPending.keys())) {
      if (key.endsWith(suffix)) {
        const bid = key.slice(0, key.length - suffix.length);
        stopApiTurn(bid, chatId, true);
      }
    }
    if (typeof stopQuickJudge === "function") {
      stopQuickJudge(chatId, true);
    }
    for (const [k, prog] of Object.entries(progressByKey)) {
      if (prog.chatId === chatId) {
        delete progressByKey[k];
      }
    }
    writeLockCoordinator.clearLocalBotPending(chatId);
    for (const key of Array.from(pendingLocalTriggerIds.keys())) {
      if (key.endsWith(suffix)) {
        pendingLocalTriggerIds.delete(key);
      }
    }
  }

  function getEffectivePeerReplyPolicy(chatId?: string): PeerReplyContextPolicy {
    if (chatId && peerReplyPolicyByChat[chatId]) {
      return peerReplyPolicyByChat[chatId];
    }
    const gid = resolveGroupIdForChat(chatId);
    if (gid && peerReplyPolicyByChat[gid]) {
      return peerReplyPolicyByChat[gid];
    }
    return peerReplyContextPolicy.value;
  }

  async function setPeerReplyPolicy(
    targetChatId: string | "global",
    policy: PeerReplyContextPolicy,
  ): Promise<void> {
    if (targetChatId === "global") {
      peerReplyContextPolicy.value = policy;
    } else {
      peerReplyPolicyByChat[targetChatId] = policy;
    }
    await saveState();
  }

  async function setContextBudgetPreset(preset: ContextBudgetPreset): Promise<void> {
    if (contextBudgetPreset.value === preset) return;
    contextBudgetPreset.value = preset;
    await saveState();
  }

  async function setUsageUnitPrice(modelKey: string, price: UsageUnitPrice): Promise<void> {
    const cleanKey = modelKey.trim();
    if (!cleanKey) return;
    usageUnitPrices[cleanKey] = {
      inputPer1M: Math.max(0, Number(price.inputPer1M) || 0),
      cachedInputPer1M: Math.max(0, Number(price.cachedInputPer1M) || 0),
      outputPer1M: Math.max(0, Number(price.outputPer1M) || 0),
    };
    await saveState();
  }

  function getContextPlanPreview(opts?: {
    draftMessage?: DraftComposerContextInput;
    targetBotIds?: string[];
    selectedMemoryIds?: string[];
    overridePeerPolicy?: PeerReplyContextPolicy;
  }): ContextPlanResult | null {
    const cid = activeChatId.value;
    if (!cid) return null;
    const pool = chatBots.value.filter((b) => b.api);
    if (pool.length === 0) return null;

    const pickedBot =
      (opts?.targetBotIds?.length
        ? pool.find((b) => opts.targetBotIds!.includes(b.id))
        : undefined) || pool[0];
    if (!pickedBot?.api) return null;

    const chatGid = resolveGroupIdForChat(cid);
    const chatPrompt =
      chatSystemPrompts[cid]?.trim() ||
      (chatGid ? chatSystemPrompts[chatGid]?.trim() : "") ||
      pickedBot.api.systemPrompt?.trim() ||
      "";
    const req = requirements.value.find((r) => r.chatId === cid);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : null;
    const includeBg = isChatProjectBackgroundEnabled(cid);
    const projectBackground =
      includeBg && proj?.background?.trim() ? proj.background.trim() : "";

    const enabledSkills = skills.value.filter((s) => s.enabled);
    const skillSystemSection = buildSkillSystemSection({
      autoIndexSkills:
        extensionsConfig.value.autoInjectSkillIndex && !isDirect(pickedBot.api.provider)
          ? enabledSkills
          : [],
      activeSkills: [],
    });
    const combinedSystemPrompt = [chatPrompt, skillSystemSection].filter(Boolean).join("\n\n");
    const memSel = proj
      ? resolveProjectMemorySelection({
          items: projectMemories.value,
          projectId: proj.id,
          botId: pickedBot.id,
          isPrivate: isChatPrivate(cid),
          isTopicChat: Boolean(req),
          shareGroupContext: isGroupContextShared(cid),
          explicitMemoryIds: opts?.selectedMemoryIds,
          includeProjectBg: includeBg,
          projectBackground: proj.background || "",
          deletedTombstones: deletedMemoryTombstones,
        })
      : null;

    return buildContextPlan(getContextSourceMessagesSync(cid), pickedBot.id, cid, {
      systemPrompt: combinedSystemPrompt || undefined,
      projectBackground: projectBackground || undefined,
      projectMemorySection: memSel?.formattedSection || undefined,
      shareGroupContext: isGroupContextShared(cid),
      isPrivate: isChatPrivate(cid),
      peerPolicy: opts?.overridePeerPolicy ?? getEffectivePeerReplyPolicy(cid),
      budgetPreset: contextBudgetPreset.value,
      draftMessage: opts?.draftMessage,
    });
  }

  async function computeAuthoritativeContextPlan(opts?: {
    chatId?: string;
    draftMessage?: DraftComposerContextInput;
    targetBotIds?: string[];
    overridePeerPolicy?: PeerReplyContextPolicy;
  }): Promise<ContextPlanResult | null> {
    const cid = opts?.chatId || activeChatId.value;
    if (!cid) return null;
    await getAuthoritativeChatMessages(cid);
    const prevActive = activeChatId.value;
    if (cid === prevActive) {
      return getContextPlanPreview(opts);
    }
    const pool = bots.value.filter((b) => b.api);
    const pickedBot =
      (opts?.targetBotIds?.length
        ? pool.find((b) => opts.targetBotIds!.includes(b.id))
        : undefined) || pool[0];
    if (!pickedBot?.api) return null;
    const chatGid = resolveGroupIdForChat(cid);
    const chatPrompt =
      chatSystemPrompts[cid]?.trim() ||
      (chatGid ? chatSystemPrompts[chatGid]?.trim() : "") ||
      pickedBot.api.systemPrompt?.trim() ||
      "";
    const req = requirements.value.find((r) => r.chatId === cid);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : null;
    const includeBg = isChatProjectBackgroundEnabled(cid);
    const projectBackground =
      includeBg && proj?.background?.trim() ? proj.background.trim() : "";
    const enabledSkills = skills.value.filter((s) => s.enabled);
    const skillSystemSection = buildSkillSystemSection({
      autoIndexSkills:
        extensionsConfig.value.autoInjectSkillIndex && !isDirect(pickedBot.api.provider)
          ? enabledSkills
          : [],
      activeSkills: [],
    });
    const combinedSystemPrompt = [chatPrompt, skillSystemSection].filter(Boolean).join("\n\n");
    const memSel = proj
      ? resolveProjectMemorySelection({
          items: projectMemories.value,
          projectId: proj.id,
          botId: pickedBot.id,
          isPrivate: isChatPrivate(cid),
          isTopicChat: Boolean(req),
          shareGroupContext: isGroupContextShared(cid),
          includeProjectBg: includeBg,
          projectBackground: proj.background || "",
          deletedTombstones: deletedMemoryTombstones,
        })
      : null;
    return buildContextPlan(authoritativeContextCache[cid] || messagesByChat[cid] || [], pickedBot.id, cid, {
      systemPrompt: combinedSystemPrompt || undefined,
      projectBackground: projectBackground || undefined,
      projectMemorySection: memSel?.formattedSection || undefined,
      shareGroupContext: isGroupContextShared(cid),
      isPrivate: isChatPrivate(cid),
      peerPolicy: opts?.overridePeerPolicy ?? getEffectivePeerReplyPolicy(cid),
      budgetPreset: contextBudgetPreset.value,
      draftMessage: opts?.draftMessage,
    });
  }

  async function acquireManagedWriteLock(
    proj: ProjectItem,
    req: RequirementItem,
    force = false,
    showComposerTakeoverBar = false,
  ): Promise<{ ok: true; leaseId?: string; release: () => Promise<void> } | { ok: false }> {
    const res = await writeLockCoordinator.acquire(proj, req, force);
    if (!res.ok) {
      if (res.holder) {
        if (res.holder.conflict_kind === "unverified_write_recovery") {
          taskDrawerOpen.value = true;
          showToast(
            t("tasks.toastBlockedByUnverifiedWrite", {
              project: res.holder.project_name || proj.name,
              topic: res.holder.requirement_title || req.title,
            }),
            6000,
          );
        } else if (res.holder.conflict_kind === "overlapping_physical_scope") {
          showToast(
            msgText(
              "overlappingWriteScopeBlocked",
              res.holder.conflict_path || proj.workDir,
              res.holder.requirement_title,
              res.holder.project_name || res.holder.project_id,
            ),
            5500,
          );
        } else if (res.holder.conflict_kind === "unverifiable_physical_scope") {
          showToast(
            msgText(
              "unverifiableWriteScopeBlocked",
              res.holder.conflict_path || proj.workDir,
            ),
            5500,
          );
        } else if (showComposerTakeoverBar) {
          lockConflictNotice.value = { projectId: proj.id, holder: res.holder };
          showToast(
            msgText("projectIsLockedByWaitOrTake", proj.name, res.holder.requirement_title),
            4500,
          );
        } else {
          showToast(
            msgText("projectIsLockedByWaitForWrites", proj.name, res.holder.requirement_title),
            4500,
          );
        }
      } else {
        showToast(msgText("couldNotLockProjectTryAgainLater", proj.name), 4500);
      }
      return { ok: false };
    }
    if (lockConflictNotice.value?.projectId === proj.id) {
      lockConflictNotice.value = null;
    }
    return {
      ok: true,
      leaseId: res.holder?.lease_id,
      release: res.release,
    };
  }

  function cancelPendingPartialExport(): void {
    if (!pendingPartialExport.value) return;
    pendingPartialExport.value = null;
    showToast(msgText("partialExportCanceled"));
  }

  async function confirmPendingPartialExport(): Promise<string | null> {
    const pending = pendingPartialExport.value;
    if (!pending) return null;
    pendingPartialExport.value = null;
    return pending.onConfirm();
  }

  function cancelPendingPermissionBlock(): void {
    pendingPermissionBlock.value = null;
  }

  async function switchBlockedBotToReadOnlyAndRetry(): Promise<void> {
    const pending = pendingPermissionBlock.value;
    if (!pending || !pending.canSwitchToReadOnly) return;
    pendingPermissionBlock.value = null;
    await setDirectBotMode(pending.botId, "plan");
    if (pending.onSwitchReadOnly) {
      await pending.onSwitchReadOnly();
    }
  }

  async function reauthorizeBlockedProjectScopeAndRetry(): Promise<void> {
    const pending = pendingPermissionBlock.value;
    if (!pending || !pending.projectId || !pending.reauthorizableWriteDirs) return;
    const proj = projects.value.find((p) => p.id === pending.projectId);
    if (!proj) {
      pendingPermissionBlock.value = null;
      return;
    }
    const nextWriteDirs = [...pending.reauthorizableWriteDirs];
    pendingPermissionBlock.value = null;
    proj.writeDirs = nextWriteDirs;
    proj.updatedAt = new Date().toISOString();
    localProjectPaths[proj.id] = {
      workDir: proj.workDir,
      writeDirs: [...nextWriteDirs],
    };
    await saveState();
    scheduleSyncPush();
    for (const r of requirements.value) {
      if (r.projectId === proj.id) {
        void syncRequirementContext(r.id);
      }
    }
    if (pending.onReauthorize) {
      await pending.onReauthorize(nextWriteDirs);
    }
  }

  function formatDriftReasonsLabel(reasons: readonly SnapshotDriftReason[]): string {
    const map: Record<SnapshotDriftReason, string> = {
      history_changed: msgText("driftReasonHistory"),
      attachment_changed: msgText("driftReasonAttachment"),
      project_file_changed: msgText("driftReasonProjectFile"),
      skill_changed: msgText("driftReasonSkill"),
      memory_changed: msgText("driftReasonMemory"),
      git_summary_changed: msgText("driftReasonGitSummary"),
      target_or_config_changed: msgText("driftReasonTargetConfig"),
      payload_changed: msgText("driftReasonPayload"),
    };
    return reasons.map((r) => map[r] || r).join(", ");
  }

  function getTurnBotExclusions(chatId: string, botId: string): TurnBotExclusionState {
    if (!chatId || !botId) return normalizeBotExclusions();
    const byBot = turnBotExclusionsByChat[chatId];
    return normalizeBotExclusions(byBot?.[botId]);
  }

  function rebuildSingleBotInActivePreview(chatId: string, botId: string): void {
    const cur = activeSendPreviewBundle.value;
    if (!cur || cur.shared.chatId !== chatId) return;
    const spec = activeSendPreviewSpecs.find((s) => s.bot.id === botId);
    if (!spec) return;
    const nextSnap = buildBotSendSnapshot(
      cur.shared,
      spec,
      turnBotExclusionsByChat[chatId]?.[botId],
    );
    activeSendPreviewBundle.value = Object.freeze({
      ...cur,
      byBotId: Object.freeze({
        ...cur.byBotId,
        [botId]: nextSnap,
      }),
    });
  }

  function updateTurnBotExclusions(
    chatId: string,
    botId: string,
    next: TurnBotExclusionState,
  ): void {
    if (!chatId || !botId) return;
    if (!turnBotExclusionsByChat[chatId]) {
      turnBotExclusionsByChat[chatId] = {};
    }
    turnBotExclusionsByChat[chatId][botId] = normalizeBotExclusions(next);
    rebuildSingleBotInActivePreview(chatId, botId);
  }

  function applyTurnBotExclusionPreset(
    chatId: string,
    botId: string,
    preset: "default" | "only_current" | "exclude_peers",
  ): void {
    if (!chatId || !botId) return;
    const curBundle = activeSendPreviewBundle.value;
    if (curBundle && curBundle.shared.chatId === chatId) {
      const next = applyTurnExclusionPreset(
        preset,
        curBundle.shared,
        botId,
        turnBotExclusionsByChat[chatId]?.[botId],
      );
      updateTurnBotExclusions(chatId, botId, next);
      return;
    }
    const history = getContextSourceMessagesSync(chatId);
    const scopeInfo = getChatScopeInfo(chatId);
    const tempShared = createSharedPreviewMaterials({
      chatId,
      isPrivate: scopeInfo.isPrivate,
      isTopicChat: scopeInfo.isTopicChat,
      rawUserText: "",
      projectBgEnabled: isChatProjectBackgroundEnabled(chatId),
      shareGroupContext: isGroupContextShared(chatId),
      peerPolicy: getEffectivePeerReplyPolicy(chatId),
      budgetPreset: contextBudgetPreset.value,
      dispatchMode: multiBotDispatchMode.value,
      history,
    });
    const next = applyTurnExclusionPreset(
      preset,
      tempShared,
      botId,
      turnBotExclusionsByChat[chatId]?.[botId],
    );
    updateTurnBotExclusions(chatId, botId, next);
  }

  function toggleTurnBotSourceItem(
    chatId: string,
    botId: string,
    item: PreviewSourceItem,
  ): void {
    if (!chatId || !botId || !item.canToggle || !item.toggleTarget) return;
    const cur = getTurnBotExclusions(chatId, botId);
    const t = item.toggleTarget;
    if (t.type === "project_bg") {
      cur.excludeProjectBg = !cur.excludeProjectBg;
    } else if (t.type === "anchor_report") {
      cur.excludeAnchorReport = !cur.excludeAnchorReport;
    } else if (t.type === "reply_quote") {
      cur.excludeReplyQuote = !cur.excludeReplyQuote;
    } else if (t.type === "message") {
      const set = new Set(cur.excludedMessageIds ?? []);
      if (set.has(t.messageId)) set.delete(t.messageId);
      else set.add(t.messageId);
      cur.excludedMessageIds = Array.from(set);
    } else if (t.type === "attachment") {
      const set = new Set(cur.excludedAttachmentIds ?? []);
      if (set.has(t.attachmentId)) set.delete(t.attachmentId);
      else set.add(t.attachmentId);
      cur.excludedAttachmentIds = Array.from(set);
    } else if (t.type === "skill") {
      const set = new Set(cur.excludedSkillNames ?? []);
      if (set.has(t.skillName)) set.delete(t.skillName);
      else set.add(t.skillName);
      cur.excludedSkillNames = Array.from(set);
    } else if (t.type === "memory") {
      const set = new Set(cur.excludedMemoryIds ?? []);
      if (set.has(t.memoryId)) set.delete(t.memoryId);
      else set.add(t.memoryId);
      cur.excludedMemoryIds = Array.from(set);
    }
    updateTurnBotExclusions(chatId, botId, cur);
  }

  function excludeBothBgAndMemoryForBot(chatId: string, botId: string, memoryId: string): void {
    if (!chatId || !botId || !memoryId) return;
    const cur = getTurnBotExclusions(chatId, botId);
    cur.excludeProjectBg = true;
    const set = new Set(cur.excludedMemoryIds ?? []);
    set.add(memoryId);
    cur.excludedMemoryIds = Array.from(set);
    updateTurnBotExclusions(chatId, botId, cur);
  }

  function setTurnBotRetainUnverifiedReport(
    chatId: string,
    botId: string,
    reportId: string,
    retain: boolean,
  ): void {
    if (!chatId || !botId || !reportId) return;
    const cur = getTurnBotExclusions(chatId, botId);
    const set = new Set(cur.confirmedRetainReportIds ?? []);
    if (retain) {
      set.add(reportId);
      cur.excludeAnchorReport = false;
    } else {
      set.delete(reportId);
    }
    cur.confirmedRetainReportIds = Array.from(set);
    updateTurnBotExclusions(chatId, botId, cur);
  }

  function clearTurnBotExclusionsForChat(chatId: string): void {
    if (!chatId) return;
    delete turnBotExclusionsByChat[chatId];
  }

  function disposeSendPreviewSession(): void {
    activeSendPreviewBundle.value = null;
    activeSendPreviewSpecs = [];
  }

  async function buildSendSnapshotForDispatch(params: {
    chatId?: string;
    rawText: string;
    stagedFiles?: File[];
    stagedProjectFiles?: ProjectFileEntry[];
    activeSkillNames?: string[];
    selectedMemoryIds?: string[];
    explicitTargetBotIds?: string[];
    targetBotsOverride?: BotConfig[];
    dispatchMode?: MultiBotDispatchMode;
    overridePeerPolicy?: PeerReplyContextPolicy;
    replyQuoteOverride?: ReplyQuote;
    exclusionsByBotId?: Readonly<Record<string, TurnBotExclusionState>>;
    forPreview?: boolean;
  }): Promise<SendSnapshotBundle | null> {
    const cid = params.chatId || activeChatId.value;
    if (!cid) return null;
    const scopeInfo = getChatScopeInfo(cid);
    const privateChat = scopeInfo.isPrivate;
    const req = requirements.value.find((r) => r.chatId === cid);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) ?? null : null;
    const workDir = proj?.workDir?.trim() || "";
    const text = (params.rawText || "").trim();

    let resolvedTargets: BotConfig[] = [];
    if (params.targetBotsOverride && params.targetBotsOverride.length > 0) {
      resolvedTargets = [...params.targetBotsOverride];
    } else {
      const candidates = cid === activeChatId.value
        ? chatBots.value
        : privateChat
          ? bots.value.filter((b) => b.id === scopeInfo.ownerBotId)
          : (() => {
              const gid = resolveGroupIdForChat(cid);
              const grp = groups.value.find((g) => g.id === gid);
              return grp ? bots.value.filter((b) => grp.botIds.includes(b.id)) : [];
            })();
      const explicitIds =
        !privateChat && params.explicitTargetBotIds && params.explicitTargetBotIds.length > 0
          ? params.explicitTargetBotIds
          : undefined;
      if (explicitIds) {
        resolvedTargets = resolveOrderedTargetBots(candidates, explicitIds);
      } else {
        const mentions = extractMentions(text);
        const mentionedApi = candidates.filter(
          (b) => b.api && (privateChat || mentionsApi(text, b.api.handle)),
        );
        const mentionedLocal = candidates.filter(
          (b) =>
            !b.api &&
            ensureRuntime(b.id).status === "online" &&
            (!mentionedApi.length ||
              mentions.includes((ensureRuntime(b.id).botHandle || b.name).toLowerCase())),
        );
        const matched = [...mentionedLocal, ...mentionedApi];
        resolvedTargets =
          matched.length > 0 ? matched : params.forPreview ? [...candidates] : [];
      }
    }
    if (resolvedTargets.length === 0) return null;

    const history = await getAuthoritativeChatMessages(cid);

    // Collect shared attachments once across all target Bots (R-30)
    const attachments: Array<{
      id: string;
      source: "staged_file" | "project_file";
      label: string;
      relPath?: string;
      mime: string;
      size: number;
      isImage: boolean;
      textContent?: string;
      imageInput?: ApiImageInput;
    }> = [];
    const seenLabels = new Set<string>();
    const seenContents = new Set<string>();
    const seenImageKeys = new Set<string>();

    const incomingFiles = params.stagedFiles ?? [];
    for (let idx = 0; idx < incomingFiles.length; idx += 1) {
      const f = incomingFiles[idx];
      if (isSupportedImageFile(f.type)) {
        if (f.size > 4 * 1024 * 1024) continue;
        const { base64 } = await readFileAsDataUrl(f);
        const imgKey = `${base64.length}:${base64.slice(0, 64)}:${base64.slice(-64)}`;
        if (seenImageKeys.has(imgKey)) continue;
        seenImageKeys.add(imgKey);
        attachments.push({
          id: `staged:${idx}:${f.name}`,
          source: "staged_file",
          label: f.name,
          mime: f.type,
          size: f.size,
          isImage: true,
          imageInput: { mime: f.type, dataBase64: base64, name: f.name },
        });
      } else if (isSupportedTextFile(f.name, f.type)) {
        if (f.size > 128 * 1024) continue;
        const content = await f.text();
        const lKey = f.name.trim().toLowerCase();
        if (seenLabels.has(lKey) || seenContents.has(content)) continue;
        seenLabels.add(lKey);
        seenContents.add(content);
        attachments.push({
          id: `staged:${idx}:${f.name}`,
          source: "staged_file",
          label: f.name,
          mime: f.type || "text/plain",
          size: f.size,
          isImage: false,
          textContent: content,
        });
      }
    }

    const confirmedDocsForPreview = stagedExtractedDocsByChat[cid] ?? [];
    for (const doc of confirmedDocsForPreview) {
      const label = formatConfirmedDocAttachmentLabel(doc);
      const promptBody = formatConfirmedDocPromptBody(doc, uiLocale.value);
      const lKey = `doc:${doc.id}:${label.toLowerCase()}`;
      if (seenLabels.has(lKey) || seenContents.has(promptBody)) continue;
      seenLabels.add(lKey);
      seenContents.add(promptBody);
      attachments.push({
        id: `doc:${doc.id}`,
        source: "staged_file",
        label,
        mime: "text/plain",
        size: new TextEncoder().encode(promptBody).byteLength,
        isImage: false,
        textContent: promptBody,
      });
    }

    if (workDir) {
      const knownHandles = resolvedTargets.map((b) =>
        (b.api?.handle || ensureRuntime(b.id).botHandle || b.name).toLowerCase(),
      );
      const projCandidates: Array<{ relPath: string; explicit: boolean }> = [];
      const seenCandKeys = new Set<string>();
      for (const pf of params.stagedProjectFiles ?? []) {
        const k = pf.relPath.trim().toLowerCase();
        if (k && !seenCandKeys.has(k)) {
          seenCandKeys.add(k);
          projCandidates.push({ relPath: pf.relPath, explicit: true });
        }
      }
      for (const rel of extractAtFileMentions(text, knownHandles)) {
        const k = rel.trim().toLowerCase();
        if (k && !seenCandKeys.has(k)) {
          seenCandKeys.add(k);
          projCandidates.push({ relPath: rel, explicit: false });
        }
      }
      for (const cand of projCandidates) {
        try {
          const file = await readProjectFileNative(workDir, cand.relPath);
          if (file.isImage && file.dataBase64) {
            const imgKey = `${file.dataBase64.length}:${file.dataBase64.slice(0, 64)}:${file.dataBase64.slice(-64)}`;
            if (seenImageKeys.has(imgKey)) continue;
            seenImageKeys.add(imgKey);
            attachments.push({
              id: `proj:${file.relPath}`,
              source: "project_file",
              label: file.relPath,
              relPath: file.relPath,
              mime: file.mime,
              size: file.size,
              isImage: true,
              imageInput: { mime: file.mime, dataBase64: file.dataBase64, name: file.relPath },
            });
          } else if (file.textContent != null) {
            const relKey = file.relPath.trim().toLowerCase();
            const nameKey = file.name.trim().toLowerCase();
            if (
              seenLabels.has(relKey) ||
              seenLabels.has(nameKey) ||
              seenContents.has(file.textContent)
            ) {
              continue;
            }
            seenLabels.add(relKey);
            seenContents.add(file.textContent);
            attachments.push({
              id: `proj:${file.relPath}`,
              source: "project_file",
              label: file.relPath,
              relPath: file.relPath,
              mime: file.mime || "text/plain",
              size: file.size,
              isImage: false,
              textContent: file.textContent,
            });
          }
        } catch {
          // Validation errors are surfaced during sendChatMessage preflight
        }
      }
    }

    // Load active Skills once across all target Bots
    const activeSkillNames = Array.from(new Set(params.activeSkillNames ?? []));
    const activeSkills: Array<{ name: string; scope: "project" | "global"; content: string }> = [];
    for (const sName of activeSkillNames) {
      try {
        const loaded = await readSkillNative(sName, workDir || undefined);
        if (loaded.content.trim()) {
          activeSkills.push({
            name: loaded.name,
            scope: loaded.scope,
            content: loaded.content,
          });
        }
      } catch {
        // Ignore unavailable skills in snapshot assembly
      }
    }

    const needsReadonlyGitHead =
      Boolean(workDir) &&
      resolvedTargets.some((b) => Boolean(b.api && isDirect(b.api.provider)));
    const [readonlyGitHeadSummary, gitBranch, agentsMdForPreview] = await Promise.all([
      workDir && needsReadonlyGitHead
        ? getReadonlyGitHeadSummaryNative(workDir)
        : Promise.resolve(null),
      workDir ? getGitBranchNative(workDir) : Promise.resolve(null),
      extensionsConfig.value.agentsMdEnabled !== false
        ? readAgentsMdNative(workDir).catch(() => null)
        : Promise.resolve(null),
    ]);

    const autoIndexSkills = extensionsConfig.value.autoInjectSkillIndex
      ? skills.value.filter((s) => s.enabled)
      : [];

    const effectiveMode: MultiBotDispatchMode =
      !privateChat && resolvedTargets.length > 1
        ? (params.dispatchMode ?? multiBotDispatchMode.value)
        : "parallel";

    const quote =
      params.replyQuoteOverride !== undefined
        ? params.replyQuoteOverride
        : replyDraft.value
          ? { ...replyDraft.value }
          : undefined;

    const shared = createSharedPreviewMaterials({
      chatId: cid,
      isPrivate: privateChat,
      isTopicChat: Boolean(req),
      rawUserText: text,
      replyQuote: quote,
      project: proj,
      projectMemories: proj ? projectMemories.value : [],
      selectedMemoryIds: params.selectedMemoryIds,
      deletedMemoryTombstones,
      projectBgEnabled: isChatProjectBackgroundEnabled(cid),
      shareGroupContext: isGroupContextShared(cid),
      peerPolicy: params.overridePeerPolicy ?? getEffectivePeerReplyPolicy(cid),
      budgetPreset: contextBudgetPreset.value,
      dispatchMode: effectiveMode,
      gitBranch,
      readonlyGitHeadSummary,
      autoIndexSkills,
      activeSkills,
      attachments,
      history,
    });

    const chatGid = resolveGroupIdForChat(cid);
    const specs: BotPreviewTargetSpec[] = resolvedTargets.map((bot, index) => {
      const baseChatPrompt =
        chatSystemPrompts[cid]?.trim() ||
        (chatGid ? chatSystemPrompts[chatGid]?.trim() : "") ||
        bot.api?.systemPrompt?.trim() ||
        "";
      const agentsSection =
        bot.api && !isDirect(bot.api.provider) && agentsMdForPreview?.combinedContent?.trim()
          ? agentsMdForPreview.combinedContent.trim()
          : "";
      const chatPrompt = [baseChatPrompt, agentsSection].filter(Boolean).join("\n\n");
      const resolvedModel = bot.api ? resolveBotModelForChat(bot, cid, proj?.id) : null;
      const resolvedEffort = bot.api ? resolveBotReasoningForChat(bot, cid) : { effort: undefined };
      const resolvedModelId = bot.api
        ? resolvedModel
          ? resolvedModel.model
          : isDirect(bot.api.provider) && isDirectModelDefault(bot.api.model)
            ? ""
            : bot.api.model.trim()
        : bot.engine || "agent-bot";
      const resolvedModelLabel = bot.api
        ? resolvedModel
          ? resolvedModel.displayLabel
          : displayBotModelLabel(bot.api, uiLocale.value)
        : bot.engine || "agent-bot";
      const shouldEnableMcp = Boolean(
        bot.api &&
          !isDirect(bot.api.provider) &&
          extensionsConfig.value.enableApiMcpTools &&
          mcpServers.value.some((s) => s.enabled && !s.configError),
      );
      return {
        bot,
        chatSystemPrompt: chatPrompt,
        resolvedModelId,
        resolvedModelLabel,
        resolvedReasoningEffort: resolvedEffort.effort,
        shouldEnableMcp,
        sequentialOrderIndex: index,
        precedingSequentialBots: resolvedTargets
          .slice(0, index)
          .map((prev) => ({ id: prev.id, name: prev.name })),
      };
    });

    const exclusionsMap =
      params.exclusionsByBotId ?? turnBotExclusionsByChat[cid] ?? undefined;

    if (params.forPreview) {
      activeSendPreviewSpecs = specs;
    }

    return buildSendSnapshotBundle({
      bundleId: createId("snap"),
      shared,
      targets: specs,
      exclusionsByBotId: exclusionsMap,
    });
  }

  async function openOrRefreshSendPreview(params: {
    chatId?: string;
    rawText: string;
    stagedFiles?: File[];
    stagedProjectFiles?: ProjectFileEntry[];
    activeSkillNames?: string[];
    selectedMemoryIds?: string[];
    explicitTargetBotIds?: string[];
    dispatchMode?: MultiBotDispatchMode;
    overridePeerPolicy?: PeerReplyContextPolicy;
  }): Promise<SendSnapshotBundle | null> {
    const bundle = await buildSendSnapshotForDispatch({
      ...params,
      forPreview: true,
    });
    activeSendPreviewBundle.value = bundle;
    return bundle;
  }

  async function copyBotPreviewToClipboard(botId: string): Promise<boolean> {
    const bundle = activeSendPreviewBundle.value;
    const snap = bundle?.byBotId[botId];
    if (!snap) return false;
    const formatted = formatBotSnapshotForClipboard(snap);
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(formatted);
    }
    showToast(msgText("copiedBotPreviewToClipboard", snap.botName), 3800);
    return true;
  }

  type ApiTurnOptions = {
    latestImages?: ApiImageInput[];
    activeSkillNames?: string[];
    overridePeerPolicy?: PeerReplyContextPolicy;
    cutoffMessageId?: string;
    allowCutoffTargetWithoutRecipient?: boolean;
    frozenSnapshot?: BotSendSnapshot;
  };

  async function prepareApiTurn(
    bot: BotConfig,
    chatId: string,
    opts: ApiTurnOptions | undefined,
    history: readonly ChatMessage[],
  ) {
    if (!bot.api) throw new Error(msgText("modelUnavailable"));
    const chatGid = resolveGroupIdForChat(chatId);
    const chatPrompt =
      chatSystemPrompts[chatId]?.trim() ||
      (chatGid ? chatSystemPrompts[chatGid]?.trim() : "") ||
      bot.api.systemPrompt?.trim() ||
      "";
    const req = requirements.value.find((r) => r.chatId === chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : null;
    const projectWorkDir = proj?.workDir?.trim() || undefined;
    const projectWriteDirs = proj?.writeDirs ? [...proj.writeDirs] : undefined;
    const projectBackground =
      isChatProjectBackgroundEnabled(chatId) && proj?.background?.trim() ? proj.background.trim() : "";

    const enabledSkills =
      extensionsConfig.value.autoInjectSkillIndex && !isDirect(bot.api.provider)
        ? skills.value.filter((s) => s.enabled).map((item) => ({ ...item }))
        : [];
    const shareGroupContext = isGroupContextShared(chatId);
    const peerPolicy = opts?.overridePeerPolicy ?? getEffectivePeerReplyPolicy(chatId);
    const budgetPreset = contextBudgetPreset.value;
    const resolvedModel = resolveBotModelForChat(bot, chatId, proj?.id);
    const resolvedEffort = resolveBotReasoningForChat(bot, chatId);
    const effectiveProfile: ApiProfile = resolvedModel
      ? { ...bot.api, model: resolvedModel.model, reasoningEffort: resolvedEffort.effort }
      : { ...bot.api, reasoningEffort: resolvedEffort.effort };
    const shouldEnableMcp =
      !isDirect(bot.api.provider) &&
      extensionsConfig.value.enableApiMcpTools &&
      mcpServers.value.some((s) => s.enabled && !s.configError);

    const activeSkillNames = Array.from(new Set(opts?.activeSkillNames ?? []));
    const activeSkillsLoaded: Array<{ name: string; content: string }> = [];
    if (!opts?.frozenSnapshot) {
      for (const sName of activeSkillNames) {
        try {
          const loaded = await readSkillNative(sName, projectWorkDir);
          if (loaded.content.trim()) {
            activeSkillsLoaded.push({ name: loaded.name, content: loaded.content });
          }
        } catch {
          // Skip unavailable skill cleanly without blocking chat
        }
      }
    }
    const frozenSnap = opts?.frozenSnapshot;
    const frozenExclusions = frozenSnap?.exclusions;
    const effectiveSysPromptFromSnap = frozenSnap
      ? frozenSnap.turns[0]?.role === "system"
        ? frozenSnap.turns[0].content
        : undefined
      : undefined;
    const skillSystemSection = frozenSnap
      ? ""
      : buildSkillSystemSection({
          autoIndexSkills: enabledSkills,
          activeSkills: activeSkillsLoaded,
        });
    const agentsMdSection =
      !frozenSnap &&
      !isDirect(bot.api.provider) &&
      extensionsConfig.value.agentsMdEnabled !== false &&
      typeof readAgentsMdNative === "function"
        ? await readAgentsMdNative(projectWorkDir)
            .then((b) => b.combinedContent.trim())
            .catch(() => "")
        : "";
    const combinedSystemPrompt = frozenSnap
      ? (effectiveSysPromptFromSnap ?? "")
      : [chatPrompt, agentsMdSection, skillSystemSection].filter(Boolean).join("\n\n");
    const effectiveProjBg = frozenExclusions?.excludeProjectBg ? "" : projectBackground;
    const effectiveImages = frozenSnap
      ? (frozenSnap.includedImages.length > 0 ? [...frozenSnap.includedImages] : undefined)
      : opts?.latestImages;

    const applyPerBotUserPromptOverride = (rows: readonly ChatMessage[]): ChatMessage[] => {
      if (!frozenSnap || !opts?.cutoffMessageId) return [...rows];
      return rows.map((m) =>
        m.id === opts.cutoffMessageId
          ? {
              ...m,
              text: frozenSnap.combinedUserTextForLocalBot,
              ...(frozenExclusions?.excludeReplyQuote ? { replyTo: undefined } : {}),
            }
          : m,
      );
    };

    const chatIsPrivate = resolveChatScopeInfo(chatId, requirements?.value ?? []).isPrivate;
    const nonFrozenMemSel =
      !frozenSnap && proj
        ? resolveProjectMemorySelection({
            items: projectMemories.value,
            projectId: proj.id,
            botId: bot.id,
            isPrivate: chatIsPrivate,
            isTopicChat: Boolean(req),
            shareGroupContext,
            includeProjectBg: Boolean(effectiveProjBg),
            projectBackground: proj.background || "",
            deletedTombstones: deletedMemoryTombstones,
          })
        : null;
    const nonFrozenAnchorConflicts =
      !frozenSnap && proj
        ? detectSupersededMemoriesInReport(
            findActiveContextAnchor(history.filter((m) => m.chatId === chatId && !m.deletedAt))
              .anchorMessage,
            projectMemories.value,
            proj.id,
          )
        : [];

    const planOpts = {
      systemPrompt: frozenSnap ? undefined : (combinedSystemPrompt || undefined),
      projectBackground: frozenSnap ? undefined : (effectiveProjBg || undefined),
      projectMemorySection: frozenSnap ? undefined : (nonFrozenMemSel?.formattedSection || undefined),
      anchorHasSupersededMemoryConflict: frozenSnap
        ? undefined
        : nonFrozenAnchorConflicts.length > 0,
      latestImages: effectiveImages,
      shareGroupContext,
      isPrivate: chatIsPrivate,
      peerPolicy,
      budgetPreset,
      cutoffMessageId: opts?.cutoffMessageId,
      allowCutoffTargetWithoutRecipient: opts?.allowCutoffTargetWithoutRecipient,
      tempExcludedMessageIds: frozenExclusions?.excludedMessageIds,
      excludeAnchorReport: frozenExclusions?.excludeAnchorReport,
      confirmedRetainReportIds: frozenExclusions?.confirmedRetainReportIds,
      excludeReplyQuote: frozenExclusions?.excludeReplyQuote,
    };
    const attachFrozenSystemHead = (computedPlan: ContextPlanResult): ContextPlanResult => {
      if (!frozenSnap || !effectiveSysPromptFromSnap) return computedPlan;
      const withoutSys =
        computedPlan.turns[0]?.role === "system"
          ? computedPlan.turns.slice(1)
          : computedPlan.turns;
      return {
        ...computedPlan,
        turns: [{ role: "system", content: effectiveSysPromptFromSnap }, ...withoutSys],
      };
    };
    const plan = frozenSnap
      ? attachFrozenSystemHead(
          buildContextPlan(applyPerBotUserPromptOverride(history), bot.id, chatId, planOpts),
        )
      : buildContextPlan(history, bot.id, chatId, planOpts);
    const rebuildPlan = (
      liveHistory?: readonly ChatMessage[],
      deletedIds?: Record<string, string>,
    ) => {
      const reconciled = reconcileSnapshotHistory(history, liveHistory, deletedIds);
      return frozenSnap
        ? attachFrozenSystemHead(
            buildContextPlan(applyPerBotUserPromptOverride(reconciled), bot.id, chatId, planOpts),
          )
        : buildContextPlan(reconciled, bot.id, chatId, planOpts);
    };
    return {
      plan,
      rebuildPlan,
      projectWorkDir: frozenSnap ? (frozenSnap.projectWorkDir || undefined) : projectWorkDir,
      projectWriteDirs: frozenSnap ? [...frozenSnap.projectWriteDirs] : projectWriteDirs,
      pinnedGitSummary: frozenSnap ? frozenSnap.pinnedGitHeadSummary : null,
      effectiveProfile: frozenSnap?.effectiveProfile
        ? { ...frozenSnap.effectiveProfile }
        : effectiveProfile,
      resolvedModel,
      shouldEnableMcp: frozenSnap ? frozenSnap.shouldEnableMcp : shouldEnableMcp,
    };
  }

  async function runApiTurn(
    bot: BotConfig,
    chatId: string,
    opts?: ApiTurnOptions & {
      prepared?: Promise<Awaited<ReturnType<typeof prepareApiTurn>>>;
      queue?: SequentialQueueEntry;
      onFailure?: (reason: string) => void;
      regenerateTargetMessageId?: string;
      taskId?: string;
    },
  ): Promise<void> {
    if (!bot.api) return;
    const dispatchCheck = validateChatDispatchTarget({
      botId: bot.id,
      chatId,
      bots: bots.value,
      groups: groups.value,
      requirements: requirements.value,
      projects: projects.value,
      isOnline: (id) => ensureRuntime(id).status !== "offline" && ensureRuntime(id).status === "online",
      requireApiBot: true,
    });
    if (!dispatchCheck.ok) return opts?.onFailure?.(msgText("targetUnavailable"));

    const key = `${bot.id}:${chatId}`;
    if (apiPending.has(key)) return opts?.onFailure?.(msgText("requestAlreadyPending"));

    const buildCheck = validateOpenCodeBuildContext({
      bot,
      chatId,
      requirements: requirements.value,
      projects: projects.value,
    });
    if (!buildCheck.ok) {
      opts?.onFailure?.(msgText("projectIsReadOnly"));
      showToast(
        msgText("requiresALinkedProjectFolderInBuild", bot.name),
        4500,
      );
      return;
    }
    if (typeof evaluateChannelWriteScope === "function" && buildCheck.needsLock) {
      const scopeEval = evaluateChannelWriteScope({
        bot,
        project: buildCheck.project,
        isTopicChat: Boolean(dispatchCheck.requirement),
      });
      if (!scopeEval.ok) {
        opts?.onFailure?.(msgText("projectIsReadOnly"));
        if (scopeEval.reason === "capability_unknown") {
          showToast(msgText("unknownWriteCapabilityBlocked", bot.name), 5000);
        } else {
          showToast(msgText("projectIsReadOnly"), 4500);
        }
        return;
      }
    }
    let releaseTurnWriteLock: (() => Promise<void>) | null = null;
    const requestId = createId("api");
    apiPending.set(key, requestId);
    progressByKey[key] = {
      source: "api",
      botId: bot.id,
      chatId,
      progressId: requestId,
      displayName: bot.name,
      text: msgText("waitingForAReply"),
      streamingText: "",
      streamingReasoning: "",
      startedAt: Date.now(),
      updatedAt: Date.now(),
      cancelPhase: "idle",
    };
    let flushTimer: number | null = null;
    let preBuildGitSnapshot: GitExecutionSnapshot | null = null;
    let buildDiffFinalized = false;
    let baselineWorkDir = "";
    let baselineWriteDirs: string[] | undefined;
    let writeAttemptId = "";
    let writeLeaseId = "";
    let writeAttemptDispatched = false;
    let writeAttemptMarkedRunning = false;
    let writeAttemptFinalized = false;
    let writeAttemptOutcome: "completed" | "failed" | "cancelled" | "unknown" | null = null;
    try {
      if (buildCheck.needsLock) {
        const boundWorkDir = (buildCheck.project.workDir || "").trim();
        const boundWriteDirs =
          buildCheck.project.writeDirs && buildCheck.project.writeDirs.length > 0
            ? [...buildCheck.project.writeDirs]
            : boundWorkDir
              ? [boundWorkDir]
              : [];
        if (typeof prepareWriteTaskAttemptNative === "function" && boundWriteDirs.length > 0) {
          const attemptId = createId("watt");
          const logicalTaskId = opts?.taskId || createId("wtask");
          const seq = typeof nextWriteAttemptSeq === "number" ? nextWriteAttemptSeq++ : 1;
          try {
            const preparedRec = await prepareWriteTaskAttemptNative({
              attemptId,
              taskId: logicalTaskId,
              attemptSeq: seq,
              projectId: buildCheck.project.id,
              projectName: buildCheck.project.name,
              chatId,
              requirementId: buildCheck.requirement.id,
              requirementTitle: buildCheck.requirement.title,
              botId: bot.id,
              botName: bot.name,
              provider: bot.api.provider,
              stepId: opts?.regenerateTargetMessageId ? "regenerate_write" : "chat_write",
              stepLabel: bot.name,
              workDir: boundWorkDir,
              writeDirs: boundWriteDirs,
            });
            writeAttemptId = preparedRec.attemptId;
            if (typeof upsertLocalWriteTaskRecord === "function") {
              upsertLocalWriteTaskRecord(preparedRec);
            }
          } catch (prepErr) {
            const prepMsg = prepErr instanceof Error ? prepErr.message : String(prepErr);
            opts?.onFailure?.(prepMsg);
            showToast(prepMsg, 5500);
            return;
          }
        }
        const lockGuard = await acquireManagedWriteLock(
          buildCheck.project,
          buildCheck.requirement,
          false,
        );
        if (!lockGuard.ok) {
          if (writeAttemptId && typeof finalizeWriteTaskAttemptNative === "function") {
            const fin = await finalizeWriteTaskAttemptNative(
              writeAttemptId,
              "cancelled",
              "write_lock_blocked",
            ).catch(() => null);
            writeAttemptFinalized = true;
            writeAttemptOutcome = "cancelled";
            if (fin && typeof upsertLocalWriteTaskRecord === "function") {
              upsertLocalWriteTaskRecord(fin.record);
            }
          }
          opts?.onFailure?.(msgText("couldNotAcquireTheWriteLock"));
          return;
        }
        releaseTurnWriteLock = lockGuard.release;
        writeLeaseId = lockGuard.leaseId || "";
        if (
          apiPending.get(key) !== requestId || opts?.queue?.cancelled ||
          !isChatTargetStillAlive({ chatId, requirements: requirements.value, bots: bots.value })
        ) {
          return;
        }
        // GIT-01: Capture baseline snapshot AFTER acquiring write lock and BEFORE executing write turn.
        if (
          bot.api &&
          isDirect(bot.api.provider) &&
          bot.api.directMode === "build" &&
          buildCheck.project?.workDir?.trim() &&
          isTauriRuntime() &&
          typeof captureGitExecutionSnapshotNative === "function"
        ) {
          baselineWorkDir = buildCheck.project.workDir.trim();
          baselineWriteDirs =
            buildCheck.project.writeDirs && buildCheck.project.writeDirs.length > 0
              ? [...buildCheck.project.writeDirs]
              : [baselineWorkDir];
          preBuildGitSnapshot = await captureGitExecutionSnapshotNative(baselineWorkDir, false);
        }
      }
      const isCurrent = () => apiPending.get(key) === requestId && !opts?.queue?.cancelled;
      const liveChatMessages = opts?.prepared
        ? typeof messagesByChat !== "undefined"
          ? (messagesByChat[chatId] ?? [])
          : []
        : typeof getAuthoritativeChatMessages === "function"
          ? await getAuthoritativeChatMessages(chatId)
          : typeof messagesByChat !== "undefined"
            ? (messagesByChat[chatId] ?? [])
            : [];
      const preparedTurn = await (opts?.prepared ?? prepareApiTurn(bot, chatId, opts, liveChatMessages));
      if (!isCurrent()) return;
      const {
        projectWorkDir,
        projectWriteDirs,
        pinnedGitSummary,
        effectiveProfile,
        resolvedModel,
        shouldEnableMcp,
      } = preparedTurn;
      const plan =
        opts?.frozenSnapshot && !opts?.queue
          ? {
              turns: [...opts.frozenSnapshot.turns],
              breakdown: opts.frozenSnapshot.breakdown,
              targetUserMessageId: opts.cutoffMessageId,
              cutoffMissing: false,
              cutoffTargetMismatch: false,
            }
          : opts?.prepared && typeof preparedTurn.rebuildPlan === "function"
            ? preparedTurn.rebuildPlan(
                typeof getAuthoritativeChatMessages === "function"
                  ? await getAuthoritativeChatMessages(chatId)
                  : typeof messagesByChat !== "undefined"
                    ? messagesByChat[chatId]
                    : undefined,
                typeof deletedMessageTombstones !== "undefined" ? deletedMessageTombstones : undefined,
              )
            : preparedTurn.plan;
      if (
        plan.cutoffMissing ||
        plan.cutoffTargetMismatch ||
        !plan.turns.some((turn) => turn.role === "user")
      ) {
        opts?.onFailure?.(msgText("originalQuestionUnavailable"));
        return;
      }
      const turns = plan.turns;
      let pendingDelta = "";
      let pendingReasoning = "";
      let flushedOnce = false;
      const flushStream = () => {
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (apiPending.get(key) !== requestId) return;
        const prog = progressByKey[key];
        if (!prog || (!pendingDelta && !pendingReasoning)) return;
        if (pendingReasoning) {
          prog.streamingReasoning = `${prog.streamingReasoning || ""}${pendingReasoning}`;
          pendingReasoning = "";
          if (!prog.streamingText) prog.text = msgText("thinking");
        }
        if (pendingDelta) {
          prog.streamingText = `${prog.streamingText || ""}${pendingDelta}`;
          pendingDelta = "";
          prog.text = msgText("streamingReply");
        }
        prog.updatedAt = Date.now();
        flushedOnce = true;
      };
      // TASK-03 / PRD §5.1 Hard Fail-Closed Gate:
      // Persist `dispatching` BEFORE sending any write request; abort immediately if persistence fails!
      if (writeAttemptId && typeof beginWriteTaskDispatchNative === "function") {
        try {
          const dispatchedRec = await beginWriteTaskDispatchNative(
            writeAttemptId,
            writeLeaseId || requestId,
            requestId,
          );
          writeAttemptDispatched = true;
          if (typeof upsertLocalWriteTaskRecord === "function") {
            upsertLocalWriteTaskRecord(dispatchedRec);
          }
        } catch (dispErr) {
          const dispMsg = dispErr instanceof Error ? dispErr.message : String(dispErr);
          if (typeof finalizeWriteTaskAttemptNative === "function") {
            const fin = await finalizeWriteTaskAttemptNative(
              writeAttemptId,
              "cancelled",
              "dispatch_record_persist_failed",
            ).catch(() => null);
            if (fin && typeof upsertLocalWriteTaskRecord === "function") {
              upsertLocalWriteTaskRecord(fin.record);
            }
          }
          writeAttemptFinalized = true;
          writeAttemptOutcome = "cancelled";
          opts?.onFailure?.(dispMsg);
          showToast(dispMsg, 5500);
          return;
        }
      }
      const result = await requestApiChat(
        effectiveProfile,
        turns,
        requestId,
        (chunk) => {
          if (apiPending.get(key) !== requestId) return;
          if (
            writeAttemptId &&
            !writeAttemptMarkedRunning &&
            !chunk.reset &&
            typeof markWriteTaskRunningNative === "function"
          ) {
            writeAttemptMarkedRunning = true;
            void markWriteTaskRunningNative(writeAttemptId)
              .then((rec) => {
                if (rec && typeof upsertLocalWriteTaskRecord === "function") {
                  upsertLocalWriteTaskRecord(rec);
                }
              })
              .catch(() => {});
          }
          if (chunk.reset) {
            if (flushTimer !== null) {
              window.clearTimeout(flushTimer);
              flushTimer = null;
            }
            pendingDelta = "";
            pendingReasoning = "";
            flushedOnce = false;
            const prog = progressByKey[key];
            if (prog) {
              prog.streamingText = "";
              prog.streamingReasoning = "";
              prog.text = chunk.statusText || msgText("regeneratingInReadOnlyMode");
              prog.updatedAt = Date.now();
            }
            return;
          }
          if (chunk.statusText) {
            const prog = progressByKey[key];
            if (prog) {
              prog.text = chunk.statusText;
              prog.updatedAt = Date.now();
            }
          }
          if (chunk.reasoningDelta) pendingReasoning += chunk.reasoningDelta;
          if (chunk.delta) pendingDelta += chunk.delta;
          if (!flushedOnce) {
            flushStream();
          } else if (flushTimer === null) {
            flushTimer = window.setTimeout(flushStream, 60);
          }
        },
        projectWorkDir,
        shouldEnableMcp,
        isCurrent,
        projectWriteDirs,
        pinnedGitSummary,
        aiTimeoutMinutes.value,
      );
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (
        apiPending.get(key) !== requestId ||
        !messagesByChat[chatId] ||
        !isChatTargetStillAlive({ chatId, requirements: requirements.value, bots: bots.value })
      ) {
        return;
      }
      let buildDiffSummary: BuildDiffSummary | undefined;
      if (
        bot.api &&
        isDirect(bot.api.provider) &&
        bot.api.directMode === "build" &&
        projectWorkDir &&
        isTauriRuntime()
      ) {
        buildDiffFinalized = true;
        baselineWorkDir = projectWorkDir;
        baselineWriteDirs =
          projectWriteDirs && projectWriteDirs.length > 0 ? [...projectWriteDirs] : [projectWorkDir];
        try {
          if (
            typeof captureGitExecutionSnapshotNative === "function" &&
            typeof compareGitExecutionSnapshots === "function"
          ) {
            const postSnap = await captureGitExecutionSnapshotNative(projectWorkDir, true);
            buildDiffSummary = compareGitExecutionSnapshots(preBuildGitSnapshot, postSnap, {
              authorizedWriteDirs: baselineWriteDirs,
            });
          } else {
            let snap = await getGitContextNative(projectWorkDir, "diff", 10);
            let snapKind: "diff" | "status" = "diff";
            if (!snap.files || snap.files.length === 0) {
              const statusSnap = await getGitContextNative(projectWorkDir, "status", 10);
              if (statusSnap.files && statusSnap.files.length > 0) {
                snap = statusSnap;
                snapKind = "status";
              }
            }
            if (snap.files && snap.files.length > 0) {
              const MAX_BUILD_DIFF_TOTAL_CHARS = 48_000;
              const MAX_BUILD_DIFF_FILE_CHARS = 12_000;
              let usedChars = 0;
              const trimmedFiles: BuildDiffSummary["files"] = [];
              for (const f of snap.files.slice(0, 24)) {
                const remaining = MAX_BUILD_DIFF_TOTAL_CHARS - usedChars;
                if (remaining <= 0) break;
                const cap = Math.min(MAX_BUILD_DIFF_FILE_CHARS, remaining);
                const content =
                  f.content.length > cap
                    ? `${f.content.slice(0, cap)}\n… (truncated)`
                    : f.content;
                trimmedFiles.push({
                  relPath: f.relPath,
                  content,
                  charCount: f.charCount,
                });
                usedChars += content.length;
              }
              if (trimmedFiles.length > 0) {
                buildDiffSummary = {
                  branch: snap.branch || "",
                  workDir: projectWorkDir,
                  kind: snapKind,
                  files: trimmedFiles,
                  totalChars: snap.totalChars,
                  filteredSensitiveCount: snap.filteredSensitiveCount,
                  capturedAt: new Date().toISOString(),
                };
              }
            }
          }
        } catch {
          // Best-effort readonly git summary after build turn; never fail the reply
        }
      }
      const resolvedTriggerId = opts?.cutoffMessageId?.trim() || plan.targetUserMessageId;
      const nowIso = new Date().toISOString();
      const resolvedModelLabel = resolvedModel
        ? resolvedModel.displayLabel
        : displayBotModelLabel(bot.api, uiLocale.value);
      const regenTargetId = opts?.regenerateTargetMessageId?.trim();
      const existingTarget = regenTargetId
        ? (messagesByChat[chatId] || []).find((m) => m.id === regenTargetId && !m.deletedAt)
        : undefined;

      if (existingTarget) {
        const newVersion: ReplyVersion = {
          versionId: createId("ver"),
          botId: bot.id,
          botHandle: bot.api.handle,
          senderName: bot.name,
          senderAvatar: bot.avatar,
          senderColor: bot.color,
          text: result.content,
          reasoning: result.reasoning || undefined,
          usage: result.usage || undefined,
          durationMs: result.durationMs,
          modelName: resolvedModelLabel,
          ...(buildDiffSummary ? { buildDiffSummary } : {}),
          createdAt: nowIso,
        };
        const isAdopted = getTurnAdoptionForMessage(chatId, existingTarget.id).status === "adopted";
        const { updated } = appendReplyVersion(existingTarget, newVersion, {
          preserveActiveBecauseAdopted: isAdopted,
          updatedAt: nowIso,
          opId: newVersion.versionId,
        });
        if (opts?.allowCutoffTargetWithoutRecipient) {
          updated.regenerateRecipientId = bot.id;
        }
        const list = messagesByChat[chatId] || [];
        const idx = list.findIndex((m) => m.id === existingTarget.id);
        if (idx >= 0) {
          list[idx] = updated;
        }
        viewingVersionByMsgId[existingTarget.id] = newVersion.versionId;
        delete authoritativeContextCache[chatId];
        const spaceKey = captureSyncSpace();
        const { handleByBotId } = buildBotHandleLookup(bots.value, botRuntime);
        const sanitizedUpdated = sanitizeMessageForSync(updated, handleByBotId);
        const op: SyncOpRecord = {
          schema: "moonstone.sync_op.v1",
          opId: createId("sop"),
          deviceId: syncConfig.value.deviceId || "local",
          createdAt: nowIso,
          op: "upsert_message",
          targetId: updated.id,
          chatId,
          message: sanitizedUpdated,
        };
        await persistMessage(updated, spaceKey ? [{ spaceKey, op }] : undefined);
        if (spaceKey) enqueueSyncOp(spaceKey, op);
        void refreshChatOutline(chatId);
      } else {
        await appendAndPersistMessage({
          id: createId("amsg"),
          chatId,
          botId: bot.id,
          senderType: "bot",
          senderName: bot.name,
          senderAvatar: bot.avatar,
          senderColor: bot.color,
          text: result.content,
          reasoning: result.reasoning || undefined,
          usage: result.usage || undefined,
          durationMs: result.durationMs,
          modelName: resolvedModelLabel,
          ...(resolvedTriggerId ? { triggerMessageId: resolvedTriggerId } : {}),
          ...(opts?.allowCutoffTargetWithoutRecipient ? { regenerateRecipientId: bot.id } : {}),
          ...(buildDiffSummary ? { buildDiffSummary } : {}),
          createdAt: nowIso,
        });
      }
      notifyIfInactive(chatId, bot.name, result.content);
      if (writeAttemptId && !writeAttemptFinalized && typeof finalizeWriteTaskAttemptNative === "function") {
        const fin = await finalizeWriteTaskAttemptNative(
          writeAttemptId,
          "completed",
          "verified_turn_completed",
        ).catch(() => null);
        writeAttemptFinalized = true;
        writeAttemptOutcome = "completed";
        if (fin && typeof upsertLocalWriteTaskRecord === "function") {
          upsertLocalWriteTaskRecord(fin.record);
        }
      }
    } catch (err) {
      let rawDetail =
        typeof err === "string" && err.trim()
          ? err.trim()
          : err instanceof Error && err.message.trim()
            ? err.message.trim()
            : msgText("modelRequestFailed");
      const lowerRaw = rawDetail.toLowerCase();
      const lostWriteChannel =
        writeAttemptDispatched &&
        (lowerRaw.includes("moonstone:unverified_write_channel_lost") ||
          lowerRaw.includes("unverified_write_channel_lost") ||
          lowerRaw.includes("output channel disconnected"));
      if (writeAttemptId && !writeAttemptFinalized && typeof finalizeWriteTaskAttemptNative === "function") {
        const targetOutcome: "unknown" | "cancelled" | "failed" = lostWriteChannel
          ? "unknown"
          : apiPending.get(key) !== requestId || rawDetail === msgText("requestCanceled")
            ? "cancelled"
            : "failed";
        const evidence = lostWriteChannel
          ? "lost_output_channel_during_write"
          : targetOutcome === "cancelled"
            ? "verified_turn_cancelled"
            : rawDetail.replace(/[\r\n]+/g, " ").slice(0, 180);
        const fin = await finalizeWriteTaskAttemptNative(
          writeAttemptId,
          targetOutcome,
          evidence,
        ).catch(() => null);
        writeAttemptFinalized = true;
        writeAttemptOutcome = targetOutcome;
        if (fin && typeof upsertLocalWriteTaskRecord === "function") {
          upsertLocalWriteTaskRecord(fin.record);
        }
        if (lostWriteChannel && typeof syncProjectLocksFromBackend === "function") {
          await syncProjectLocksFromBackend().catch(() => {});
        }
      }
      if (apiPending.get(key) === requestId) {
        let detail = rawDetail;
        const lowerErr = detail.toLowerCase();
        if (
          lowerErr.includes("model_not_found") ||
          lowerErr.includes("model not found") ||
          (lowerErr.includes("model") &&
            (lowerErr.includes("does not exist") ||
              lowerErr.includes("invalid model") ||
              lowerErr.includes("404")))
        ) {
          const bIdx = bots.value.findIndex((b) => b.id === bot.id);
          if (bIdx >= 0 && !bots.value[bIdx].remoteMissing) {
            bots.value[bIdx] = { ...bots.value[bIdx], remoteMissing: true };
            void saveState();
          }
          detail = `${detail} (${t("engines.errModelDeprecatedHint")})`;
        }
        if (opts?.onFailure) {
          opts.onFailure(detail);
        } else {
          showToast(msgText("requestFailed", bot.name, detail), 6000);
        }
      }
    } finally {
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (apiPending.get(key) === requestId) {
        apiPending.delete(key);
        delete progressByKey[key];
        cancelPhaseByChat[chatId] = "idle";
      }
      if (writeAttemptId && !writeAttemptFinalized && typeof finalizeWriteTaskAttemptNative === "function") {
        const fallbackEvidence = writeAttemptDispatched
          ? "stopped_by_user"
          : "cancelled_before_dispatch";
        const fin = await finalizeWriteTaskAttemptNative(
          writeAttemptId,
          "cancelled",
          fallbackEvidence,
        ).catch(() => null);
        writeAttemptFinalized = true;
        writeAttemptOutcome = "cancelled";
        if (fin && typeof upsertLocalWriteTaskRecord === "function") {
          upsertLocalWriteTaskRecord(fin.record);
        }
      }
      // GIT-01 Section 3.3: Check residual workspace changes after a failed or stopped writable turn
      // once the execution process has terminated and while still holding the project write lock.
      if (
        !buildDiffFinalized &&
        preBuildGitSnapshot?.isGitRepo &&
        baselineWorkDir &&
        typeof captureGitExecutionSnapshotNative === "function" &&
        typeof compareGitExecutionSnapshots === "function" &&
        typeof appendAndPersistMessage === "function" &&
        typeof messagesByChat !== "undefined" &&
        Boolean(messagesByChat[chatId]) &&
        isChatTargetStillAlive({ chatId, requirements: requirements.value, bots: bots.value })
      ) {
        try {
          const postInterrupted = await captureGitExecutionSnapshotNative(baselineWorkDir, true);
          const residualSummary = compareGitExecutionSnapshots(preBuildGitSnapshot, postInterrupted, {
            authorizedWriteDirs: baselineWriteDirs,
            turnInterrupted: true,
          });
          if (residualSummary && residualSummary.outcome !== "no_net_change") {
            await appendAndPersistMessage({
              id: createId("sys"),
              chatId,
              botId: bot.id,
              senderType: "system",
              senderName: bot.name,
              text: t("msg.buildDiffResidualSystemNotice"),
              buildDiffSummary: residualSummary,
              createdAt: new Date().toISOString(),
            });
          }
        } catch {
          // Best-effort residual snapshot check
        }
      }
      if (releaseTurnWriteLock && writeAttemptOutcome !== "unknown") {
        await releaseTurnWriteLock();
      }
      if (writeAttemptId && typeof syncProjectLocksFromBackend === "function") {
        void syncProjectLocksFromBackend().catch(() => {});
      }
    }
  }

  function stopApiTurn(botId: string, chatId: string, silent = false): void {
    const key = `${botId}:${chatId}`;
    const requestId = apiPending.get(key);
    if (!requestId) return;
    apiPending.delete(key);
    delete progressByKey[key];
    cancelPhaseByChat[chatId] = "idle";
    void cancelApiChat(requestId)
      .then(() => {
        if (!silent) {
          showToast(msgText("stoppedWaitingLocallyRemoteGenerationMayContinue"), 4500);
        }
      })
      .catch(() => {
        if (!silent) {
          showToast(msgText("stoppedReceivingRepliesTheRemoteRequestMay"), 4500);
        }
      });
  }

  async function sendChatMessage(
    rawText: string,
    stagedFiles: File[] = [],
    forceLockOverride = false,
    opts?: {
      confirmedDispatch?: ConfirmedDispatch;
      approvedSnapshot?: SingleUseSnapshotApproval;
      turnExclusionsByBotId?: Record<string, TurnBotExclusionState>;
      onConfirmed?: () => void;
      explicitTargetBotIds?: string[];
      stagedProjectFiles?: ProjectFileEntry[];
      activeSkillNames?: string[];
      selectedMemoryIds?: string[];
      dispatchMode?: MultiBotDispatchMode;
      overridePeerPolicy?: PeerReplyContextPolicy;
      taskId?: string;
    },
  ): Promise<boolean> {
    const target = activeTarget.value;
    if (!target) return false;
    const text = rawText.trim();
    const incomingProjectFiles = opts?.stagedProjectFiles ?? [];
    const confirmedDocs =
      typeof stagedExtractedDocsByChat !== "undefined"
        ? (stagedExtractedDocsByChat[target.chatId] ?? [])
        : [];
    if (
      !text &&
      stagedFiles.length === 0 &&
      incomingProjectFiles.length === 0 &&
      confirmedDocs.length === 0
    ) {
      return false;
    }

    const privateChat = isPrivate.value;
    const targetBots = chatBots.value;
    const confirmed = opts?.confirmedDispatch;
    const replyQuote = confirmed ? confirmed.quote : replyDraft.value ? { ...replyDraft.value } : undefined;
    const workDirAtSend = activeProject.value?.workDir?.trim() || "";
    const explicitOrderIds =
      !privateChat && opts?.explicitTargetBotIds && opts.explicitTargetBotIds.length > 0
        ? opts.explicitTargetBotIds
        : undefined;
    const explicitSet = explicitOrderIds ? new Set(explicitOrderIds) : null;

    const apiBots = explicitOrderIds
      ? resolveOrderedTargetBots(
          targetBots.filter((b): b is BotConfig & { api: ApiProfile } => Boolean(b.api)),
          explicitOrderIds,
        )
      : targetBots.filter(
          (b) => b.api && (privateChat || mentionsApi(text, b.api.handle)),
        );
    const localBots: BotConfig[] = [];
    const onlineBots = explicitOrderIds
      ? resolveOrderedTargetBots([...apiBots], explicitOrderIds)
      : [...apiBots];

    if (explicitOrderIds?.some((id) => !onlineBots.some((bot) => bot.id === id))) {
      const missing = targetBots.filter((bot) => explicitSet?.has(bot.id) && !onlineBots.includes(bot));
      showToast(msgText("messageUnsentOfflineOrUnavailable", missing.map((b) => b.name).join(", ") || msgText("selectedBot")));
      return false;
    }
    const recipients = onlineBots.map(describeDispatchRecipient);
    if (confirmed && (
      confirmed.workDir !== workDirAtSend ||
      JSON.stringify(confirmed.target) !== JSON.stringify(target) ||
      JSON.stringify(confirmed.recipients) !== JSON.stringify(recipients)
    )) {
      showToast(msgText("chatOrRecipientsChangedConfirmBeforeSending"));
      return false;
    }
    const activeQueue = sequentialQueues.get(target.chatId);
    for (const b of apiBots) {
      const rt = ensureRuntime(b.id);
      if (rt.status !== "online") {
        showToast(rt.lastError || msgText("enableAndConfigureFirst", b.name));
        return false;
      }
      if (
        isBotBusyInChat({
          botId: b.id,
          chatId: target.chatId,
          apiPendingKeys: apiPending,
          queuedBotIds: activeQueue?.botIds,
        })
      ) {
        showToast(msgText("isRespondingOrQueuedWaitOrStop", b.name));
        return false;
      }
      if (text.startsWith("/")) {
        showToast(msgText("directAndAPIBotsDoNotSupport"));
        return false;
      }
    }

    const openCodeBuildBots = apiBots.filter(
      (b) => Boolean(b.api && isDirect(b.api.provider) && b.api.directMode === "build"),
    );
    for (const b of openCodeBuildBots) {
      const buildCheck = validateOpenCodeBuildContext({
        bot: b,
        chatId: target.chatId,
        requirements: requirements.value,
        projects: projects.value,
      });
      if (!buildCheck.ok) {
        showToast(
          msgText("requiresALinkedProjectFolderInBuild", b.name),
          4500,
        );
        return false;
      }
    }

    if (typeof evaluateChannelWriteScope === "function") {
      const targetProj = target.kind === "requirement" ? activeProject.value : null;
      for (const b of onlineBots) {
        const scopeEval = evaluateChannelWriteScope({
          bot: b,
          project: targetProj,
          isTopicChat: target.kind === "requirement",
        });
        if (!scopeEval.ok) {
          if (scopeEval.reason === "missing_workdir") {
            showToast(msgText("requiresALinkedProjectFolderInBuild", b.name), 4500);
            return false;
          }
          if (typeof pendingPermissionBlock !== "undefined") {
            const canSwitchReadOnly = Boolean(b.api && isDirect(b.api.provider));
            pendingPermissionBlock.value = {
              chatId: target.chatId,
              projectId: targetProj?.id,
              botId: b.id,
              botName: b.name,
              reason: scopeEval.reason,
              approvedWriteDirs: scopeEval.approvedWriteDirs,
              actualChannelWriteDirs: scopeEval.actualChannelWriteDirs,
              reauthorizableWriteDirs: scopeEval.reauthorizableWriteDirs,
              canSwitchToReadOnly: canSwitchReadOnly,
              onSwitchReadOnly: canSwitchReadOnly
                ? () =>
                    sendChatMessage(rawText, stagedFiles, forceLockOverride, opts).then(
                      () => undefined,
                    )
                : undefined,
              onReauthorize:
                scopeEval.reauthorizableWriteDirs && targetProj
                  ? () =>
                      sendChatMessage(rawText, stagedFiles, forceLockOverride, opts).then(
                        () => undefined,
                      )
                  : undefined,
            };
          } else {
            showToast(msgText("unknownWriteCapabilityBlocked", b.name), 4500);
          }
          return false;
        }
      }
    }

    if (onlineBots.length === 0) {
      showToast(
        !privateChat && targetBots.some((b) => b.api)
          ? msgText("mentionABotWithOrSelectOne")
          : msgText("noBotsOnlineInThisChatCheck"),
      );
      return false;
    }

    const effectiveDispatchMode: MultiBotDispatchMode =
      !privateChat && onlineBots.length > 1
        ? (opts?.dispatchMode ?? multiBotDispatchMode.value)
        : "parallel";

    if (effectiveDispatchMode === "sequential" && localBots.some((b) =>
      pendingLocalTriggerIds.has(`${b.id}:${target.chatId}`) ||
      writeLockCoordinator.hasRunningLocalTask(target.chatId, b.id))) {
      showToast(msgText("waitForLocalBotTasksToFinish"));
      return false;
    }
    if (activeQueue) {
      if (effectiveDispatchMode === "sequential") {
        showToast(msgText("aSequenceIsRunningInThisTopic"));
        return false;
      }
      const busyBot = onlineBots.find((b) => activeQueue.botIds.has(b.id) || activeQueue.localTurn?.botId === b.id);
      if (busyBot) {
        showToast(msgText("isQueuedWaitOrStopTheQueue", busyBot.name));
        return false;
      }
    }

    // BUG-16: Synchronously reserve the per-topic sequential queue slot BEFORE any `await`
    let reservedQueue: SequentialQueueEntry | null = null;
    let queueHandedOff = false;
    if (effectiveDispatchMode === "sequential") {
      reservedQueue = tryReserveSequentialQueue(
        sequentialQueues,
        target.chatId,
        onlineBots.map((b) => b.id),
      );
      if (!reservedQueue) {
        showToast(msgText("aSequenceIsRunningInThisTopic"));
        return false;
      }
    }

    try {
      // Parse staged files & @-referenced project files for API / Direct CLI bots before confirmation prompt
      const apiImages = confirmed?.images ?? [];
      const apiImageCards = confirmed?.cards ?? [];
      const apiTextBlocks = confirmed?.textBlocks ?? [];
      if (apiBots.length > 0 && !confirmed) {
        const seenTextLabels = new Set<string>();
        const seenTextContents = new Set<string>();
        const seenImageKeys = new Set<string>();
        let skippedDuplicateCount = 0;

        for (const f of stagedFiles) {
          if (isSupportedImageFile(f.type)) {
            if (f.size > 4 * 1024 * 1024) {
              showToast(msgText("imageExceeds4MB", f.name));
              return false;
            }
            const nonCodexDirect = apiBots.find(
              (b) => b.api && isDirect(b.api.provider) && b.api.provider !== "codex",
            );
            if (nonCodexDirect) {
              showToast(
                msgText("onlyCodexSupportsNativeImagesInDirect", nonCodexDirect.name),
              );
              return false;
            }
            const { dataUrl, base64 } = await readFileAsDataUrl(f);
            const imgKey = `${base64.length}:${base64.slice(0, 64)}:${base64.slice(-64)}`;
            if (seenImageKeys.has(imgKey)) {
              skippedDuplicateCount += 1;
              continue;
            }
            if (apiImages.length >= 3) {
              showToast(msgText("attachUpTo3ImagesPerMessage"));
              return false;
            }
            seenImageKeys.add(imgKey);
            apiImages.push({ mime: f.type, dataBase64: base64, name: f.name });
            apiImageCards.push({
              attachment_id: createId("img"),
              name: f.name,
              mime: f.type,
              size: f.size,
              is_image: true,
              url: dataUrl,
            });
          } else if (typeof isPdfOrDocxFile === "function" && isPdfOrDocxFile(f.name, f.type)) {
            // DOC-01 Hard Redline: NEVER silently upload raw .pdf / .docx binaries without verified excerpt confirmation!
            showToast(t("docExtract.rawUploadBlockedToast", { name: f.name }), 4500);
            return false;
          } else if (isSupportedTextFile(f.name, f.type)) {
            if (f.size > 128 * 1024) {
              showToast(msgText("textOrCodeAttachmentExceeds128KB", f.name));
              return false;
            }
            const content = await f.text();
            const labelKey = f.name.trim().toLowerCase();
            if (seenTextLabels.has(labelKey) || seenTextContents.has(content)) {
              skippedDuplicateCount += 1;
              continue;
            }
            seenTextLabels.add(labelKey);
            seenTextContents.add(content);
            apiTextBlocks.push(buildAttachmentTextBlock(f.name, content));
          } else {
            showToast(msgText("binaryFileIsUnsupportedDirectAndAPI", f.name));
            return false;
          }
        }

        for (const doc of confirmedDocs) {
          const label = formatConfirmedDocAttachmentLabel(doc);
          const promptBody = formatConfirmedDocPromptBody(doc, uiLocale.value);
          const labelKey = `doc:${doc.id}:${label.toLowerCase()}`;
          if (seenTextLabels.has(labelKey) || seenTextContents.has(promptBody)) {
            skippedDuplicateCount += 1;
            continue;
          }
          seenTextLabels.add(labelKey);
          seenTextContents.add(promptBody);
          apiTextBlocks.push(buildAttachmentTextBlock(label, promptBody));
        }

        const projectWorkDir =
          target.kind === "requirement" ? workDirAtSend : "";
        if (incomingProjectFiles.length > 0 && !projectWorkDir) {
          showToast(msgText("linkAProjectFolderBeforeReadingFiles"));
          return false;
        }
        if (projectWorkDir) {
          const knownHandles = targetBots.map((b) =>
            (b.api?.handle || ensureRuntime(b.id).botHandle || b.name).toLowerCase(),
          );
          const candidates: Array<{ relPath: string; explicit: boolean }> = [];
          const candidateKeys = new Set<string>();
          for (const pf of incomingProjectFiles) {
            const key = pf.relPath.trim().toLowerCase();
            if (key && !candidateKeys.has(key)) {
              candidateKeys.add(key);
              candidates.push({ relPath: pf.relPath, explicit: true });
            } else if (key) {
              skippedDuplicateCount += 1;
            }
          }
          for (const rel of extractAtFileMentions(text, knownHandles)) {
            const key = rel.trim().toLowerCase();
            if (key && !candidateKeys.has(key)) {
              candidateKeys.add(key);
              candidates.push({ relPath: rel, explicit: false });
            }
          }

          for (const cand of candidates) {
            try {
              const file = await readProjectFileNative(projectWorkDir, cand.relPath);
              if (file.isImage && file.dataBase64) {
                const nonCodexDirect = apiBots.find(
                  (b) => b.api && isDirect(b.api.provider) && b.api.provider !== "codex",
                );
                if (nonCodexDirect) {
                  showToast(
                    msgText("onlyCodexSupportsNativeImagesInDirect", nonCodexDirect.name),
                  );
                  return false;
                }
                const imgKey = `${file.dataBase64.length}:${file.dataBase64.slice(0, 64)}:${file.dataBase64.slice(-64)}`;
                if (seenImageKeys.has(imgKey)) {
                  skippedDuplicateCount += 1;
                  continue;
                }
                if (apiImages.length >= 3) {
                  showToast(msgText("attachUpTo3ImagesPerMessage"));
                  return false;
                }
                seenImageKeys.add(imgKey);
                apiImages.push({ mime: file.mime, dataBase64: file.dataBase64, name: file.relPath });
                apiImageCards.push({
                  attachment_id: createId("img"),
                  name: file.relPath,
                  mime: file.mime,
                  size: file.size,
                  is_image: true,
                  url: `data:${file.mime};base64,${file.dataBase64}`,
                  project_ref:
                    target.kind === "requirement"
                      ? { project_id: target.projectId, rel_path: file.relPath }
                      : undefined,
                });
              } else if (file.textContent != null) {
                const relKey = file.relPath.trim().toLowerCase();
                const nameKey = file.name.trim().toLowerCase();
                if (
                  seenTextLabels.has(relKey) ||
                  seenTextLabels.has(nameKey) ||
                  seenTextContents.has(file.textContent)
                ) {
                  skippedDuplicateCount += 1;
                  continue;
                }
                seenTextLabels.add(relKey);
                seenTextContents.add(file.textContent);
                apiTextBlocks.push(buildAttachmentTextBlock(file.relPath, file.textContent));
              }
            } catch (err) {
              const msg =
                typeof err === "string"
                  ? err
                  : err instanceof Error
                    ? err.message
                    : msgText("couldNotReadTheProjectFile");
              if (!cand.explicit && err instanceof ProjectFileMissing) {
                continue;
              }
              showToast(msg, 4500);
              return false;
            }
          }
        }

        if (skippedDuplicateCount > 0) {
          showToast(msgText("skippedDuplicateDocumentsOrImages", skippedDuplicateCount), 2200);
        }
      }

      const incomingExclusionsMap =
        opts?.turnExclusionsByBotId ??
        (typeof turnBotExclusionsByChat !== "undefined"
          ? turnBotExclusionsByChat[target.chatId]
          : undefined);
      let activeDispatchBundle: SendSnapshotBundle | null = null;
      const incomingApproval = opts?.approvedSnapshot ?? confirmed?.snapshotApproval;

      if (typeof buildSendSnapshotForDispatch === "function") {
        const liveBundle = await buildSendSnapshotForDispatch({
          chatId: target.chatId,
          rawText,
          stagedFiles,
          stagedProjectFiles: incomingProjectFiles,
          activeSkillNames: opts?.activeSkillNames,
          selectedMemoryIds: opts?.selectedMemoryIds,
          targetBotsOverride: onlineBots,
          dispatchMode: effectiveDispatchMode,
          overridePeerPolicy: opts?.overridePeerPolicy,
          replyQuoteOverride: replyQuote,
          exclusionsByBotId: incomingExclusionsMap,
        });
        if (incomingApproval) {
          if (!liveBundle) {
            incomingApproval.dispose();
            showToast(msgText("chatOrRecipientsChangedConfirmBeforeSending"));
            return false;
          }
          const consumed = incomingApproval.verifyAndConsume(liveBundle);
          if (!consumed.ok) {
            if (consumed.reason === "already_consumed" || consumed.reason === "disposed") {
              showToast(msgText("snapshotAlreadyConsumed"), 4500);
              return false;
            }
            const staleNames =
              consumed.staleBots?.map((s) => s.botName).join(", ") || msgText("selectedBot");
            const allReasons = Array.from(
              new Set((consumed.staleBots ?? []).flatMap((s) => s.reasons)),
            );
            const reasonLabel =
              typeof formatDriftReasonsLabel === "function"
                ? formatDriftReasonsLabel(allReasons)
                : allReasons.join(", ");
            showToast(msgText("snapshotInvalidatedByDrift", staleNames, reasonLabel), 5500);
            return false;
          }
          activeDispatchBundle = consumed.bundle;
        } else {
          activeDispatchBundle = liveBundle;
        }
      }

      if (apiBots.length > 0 && !confirmed) {
        const acked = new Set(externalSendAckBotIds.value);
        const firstTimeBots = apiBots.filter((b) => !acked.has(b.id));
        let crossBotQuote: PendingExternalSend["crossBotQuote"];
        if (!privateChat && replyQuote && !skipCrossBotQuoteConfirm.value) {
          let quotedMsg = (messagesByChat[target.chatId] || []).find(
            (m) => m.id === replyQuote.messageId,
          );
          if (!quotedMsg && typeof loadSyncMessages === "function") {
            const fetched = await loadSyncMessages([replyQuote.messageId], [target.chatId]);
            quotedMsg = fetched[0];
          }
          const targetIdSet = new Set(apiBots.map((b) => b.id));
          if (quotedMsg?.senderType === "bot" && quotedMsg.botId && !targetIdSet.has(quotedMsg.botId)) {
            crossBotQuote = {
              senderName: replyQuote.senderName || quotedMsg.senderName,
              excerpt: replyQuote.excerpt,
            };
          }
        }
        const requiresWriteConfirm = openCodeBuildBots.length > 0 && !skipLocalWriteConfirm.value;
        if (firstTimeBots.length > 0 || crossBotQuote || requiresWriteConfirm) {
          const snapshotApproval =
            activeDispatchBundle && typeof createSingleUseSnapshotApproval === "function"
              ? createSingleUseSnapshotApproval(activeDispatchBundle)
              : undefined;
          const clonedExclusions = incomingExclusionsMap
            ? JSON.parse(JSON.stringify(incomingExclusionsMap))
            : undefined;
          const resolvedWriteDirs =
            requiresWriteConfirm && target.kind === "requirement" && activeProject.value
              ? activeProject.value.writeDirs && activeProject.value.writeDirs.length > 0
                ? [...activeProject.value.writeDirs]
                : activeProject.value.workDir?.trim()
                  ? [activeProject.value.workDir.trim()]
                  : []
              : [];
          const approvalId =
            typeof sharedApprovalGates !== "undefined" ? createId("appr") : undefined;
          const pendingTaskId =
            typeof sharedApprovalGates !== "undefined"
              ? opts?.taskId || createId("task")
              : undefined;
          if (approvalId && typeof sharedApprovalGates !== "undefined") {
            sharedApprovalGates.register(approvalId);
          }
          pendingExternalSend.value = {
            ...(approvalId ? { approvalId } : {}),
            ...(pendingTaskId ? { taskId: pendingTaskId } : {}),
            ...(requiresWriteConfirm
              ? { requiresWriteConfirm: true, writeDirs: resolvedWriteDirs }
              : {}),
            chatId: target.chatId,
            isGroup: !privateChat,
            rawText,
            snapshotBundle: activeDispatchBundle ?? undefined,
            dispatch: {
              target: { ...target }, recipients, quote: replyQuote, workDir: workDirAtSend,
              images: apiImages, cards: apiImageCards, textBlocks: apiTextBlocks,
              snapshotApproval,
            },
            stagedFiles: [...stagedFiles],
            stagedProjectFiles: incomingProjectFiles.map((file) => ({ ...file })),
            activeSkillNames: opts?.activeSkillNames?.slice(),
            selectedMemoryIds: opts?.selectedMemoryIds?.slice(),
            turnExclusionsByBotId: clonedExclusions,
            forceLockOverride,
            explicitTargetBotIds: opts?.explicitTargetBotIds?.slice(),
            dispatchMode: opts?.dispatchMode ?? multiBotDispatchMode.value,
            overridePeerPolicy: opts?.overridePeerPolicy,
            bots: apiBots,
            firstTimeBots,
            crossBotQuote,
            onConfirmed: opts?.onConfirmed,
          };
          return false;
        }
      }

      // Project-level write lock check for concurrent requirements in the same project
      let sendLockGuard: { release: () => Promise<void> } | null = null;
      if (target.kind === "requirement") {
        const proj = activeProject.value;
        const req = activeRequirement.value;
        if (
          !proj ||
          !req ||
          proj.groupId !== target.groupId ||
          proj.id !== target.projectId ||
          req.id !== target.requirementId ||
          req.projectId !== proj.id ||
          req.chatId !== target.chatId ||
          req.groupId !== target.groupId
        ) {
          showToast(msgText("topicAndProjectDoNotMatchSelect"));
          return false;
        }
        const openCodeNeedsLock = openCodeBuildBots.length > 0;
        if (openCodeNeedsLock) {
          const acquiredGuard = await acquireManagedWriteLock(proj, req, forceLockOverride, true);
          if (!acquiredGuard.ok) {
            return false;
          }
          sendLockGuard = { release: acquiredGuard.release };
        }
      }

      // Re-verify sequential reservation was not cancelled while awaiting async preflight
      if (
        effectiveDispatchMode === "sequential" &&
        (!reservedQueue ||
          reservedQueue.cancelled ||
          sequentialQueues.get(target.chatId) !== reservedQueue)
      ) {
        if (sendLockGuard) {
          await sendLockGuard.release();
        }
        return false;
      }

      const messageId = createId("umsg");
      if (activeChatId.value === target.chatId && replyDraft.value?.messageId === replyQuote?.messageId) {
        replyDraft.value = null;
      }

      const displayAttachments: AttachmentMeta[] | undefined =
        apiImageCards.length > 0 ? [...apiImageCards] : undefined;
      let localMsg: ChatMessage;

      try {
        const combinedText = [text, ...apiTextBlocks].filter(Boolean).join("\n\n");
        localMsg = {
          id: messageId,
          apiRecipients: apiBots.length ? apiBots.map((b) => b.id) : undefined,
          chatId: target.chatId,
          senderType: "user",
          senderName: msgText("you"),
          text: combinedText,
          replyTo: replyQuote,
          attachments: displayAttachments,
          createdAt: new Date().toISOString(),
        };
        await appendAndPersistMessage(localMsg);
        if (typeof clearStagedExtractedDocs === "function") {
          clearStagedExtractedDocs(target.chatId);
        }
        if (
          typeof chatWindowStates !== "undefined" &&
          chatWindowStates[target.chatId]?.hasMoreAfter &&
          typeof reloadLatestChatWindow === "function"
        ) {
          await reloadLatestChatWindow(target.chatId);
        }
        if (activeChatId.value === target.chatId && typeof requestScrollChatToBottom === "function") {
          requestScrollChatToBottom();
        }
      } catch (err) {
        if (sendLockGuard) {
          await sendLockGuard.release();
        }
        showToast(
          err instanceof Error ? err.message : msgText("attachmentUploadOrMessageStorageFailedMessage"),
          4500,
        );
        return false;
      }

      const failures = new Map<string, string>();
      const reportFailures = () => {
        if (!failures.size) return;
        const details = onlineBots.filter((b) => failures.has(b.id))
          .map((b) => `${b.name}（${failures.get(b.id)}）`);
        showToast(msgText("incompleteRetryOnlyTheFailedBots", details.join(", ")), 6000);
      };
      // TASK-01: Track multi-model (>= 2 recipients) and writable turns; ordinary 1-model read-only chat NEVER enters tasks
      const shouldTrackTurnInTasks =
        (onlineBots.length >= 2 || openCodeBuildBots.length > 0) &&
        typeof registerMultiModelTurnTracker === "function";
      const trackedTurnTaskId = shouldTrackTurnInTasks
        ? opts?.taskId || createId("turn")
        : undefined;
      if (trackedTurnTaskId && typeof registerMultiModelTurnTracker === "function") {
        registerMultiModelTurnTracker({
          taskId: trackedTurnTaskId,
          chatId: target.chatId,
          dispatchMode: effectiveDispatchMode,
          bots: onlineBots,
          workDir: workDirAtSend,
        });
      }

      if (effectiveDispatchMode === "sequential") {
        const queueState = reservedQueue!;
        if (queueState.cancelled || sequentialQueues.get(target.chatId) !== queueState) {
          if (trackedTurnTaskId && typeof dismissFinishedTaskCard === "function") {
            dismissFinishedTaskCard(trackedTurnTaskId);
          }
          if (sendLockGuard) {
            await sendLockGuard.release();
          }
          return false;
        }
        queueState.triggerMessageId = localMsg.id;
        queueState.phase = "running";
        queueHandedOff = true;

        // Capture policy, model, prompt, skill reads and authoritative history for all recipients
        // before the first bot runs. Live dispatch checks still apply at each turn.
        const fullSeqHistory =
          typeof getAuthoritativeChatMessages === "function"
            ? await getAuthoritativeChatMessages(target.chatId)
            : (messagesByChat[target.chatId] ?? []);
        const history = fullSeqHistory.map((m) => ({
          ...m, apiRecipients: m.apiRecipients?.slice(), replyTo: m.replyTo && { ...m.replyTo },
        }));
        const turnOptions = {
          latestImages: apiImages.length ? apiImages : undefined,
          activeSkillNames: opts?.activeSkillNames,
          overridePeerPolicy: opts?.overridePeerPolicy,
          cutoffMessageId: localMsg.id,
        };
        const snapshots = new Map<string, ReturnType<typeof prepareApiTurn>>();
        const queuedBots = new Map<string, BotConfig>();
        for (const bot of apiBots) {
          queuedBots.set(bot.id, { ...bot, api: bot.api && { ...bot.api } });
          const botFrozenSnap = activeDispatchBundle?.byBotId[bot.id];
          const prepared = prepareApiTurn(
            bot,
            target.chatId,
            { ...turnOptions, frozenSnapshot: botFrozenSnap },
            history,
          );
          // A cancelled or evicted turn may never await its snapshot.
          void prepared.catch(() => {});
          snapshots.set(bot.id, prepared);
        }
        const totalCount = onlineBots.length;
        const queueBaseNow = Date.now();
        for (let idx = 1; idx < totalCount; idx += 1) {
          const qBot = onlineBots[idx];
          const qKey = `${qBot.id}:${target.chatId}`;
          progressByKey[qKey] = {
            source: "queue",
            botId: qBot.id,
            chatId: target.chatId,
            progressId: createId("queue"),
            displayName: qBot.name,
            text: msgText("queuedOfWaitingForEarlierReplies", idx + 1, totalCount),
            streamingText: "",
            streamingReasoning: "",
            startedAt: queueBaseNow + idx,
            updatedAt: queueBaseNow + idx,
            cancelPhase: "idle",
          };
        }

        const dispatchBot = async (bot: BotConfig) => {
          if (!bot.api) throw new Error(msgText("targetTypeChanged"));
          const prepared = snapshots.get(bot.id);
          if (!prepared) throw new Error(msgText("targetTypeChanged"));
          const queuedBot = queuedBots.get(bot.id);
          if (!queuedBot?.api || queuedBot.api.provider !== bot.api.provider ||
              queuedBot.api.directMode !== bot.api.directMode || queuedBot.api.baseUrl !== bot.api.baseUrl) {
            throw new Error(msgText("modelConnectionOrWriteModeChangedSend"));
          }
          if (trackedTurnTaskId && typeof updateMultiModelTurnExecutor === "function") {
            updateMultiModelTurnExecutor(trackedTurnTaskId, bot.id, "running");
          }
          let turnFailed = false;
          await runApiTurn(queuedBot, target.chatId, {
            ...turnOptions,
            taskId: trackedTurnTaskId,
            frozenSnapshot: activeDispatchBundle?.byBotId[bot.id],
            prepared,
            queue: queueState,
            onFailure: (reason) => {
              turnFailed = true;
              failures.set(bot.id, reason);
              if (trackedTurnTaskId && typeof updateMultiModelTurnExecutor === "function") {
                updateMultiModelTurnExecutor(trackedTurnTaskId, bot.id, "failed", reason);
              }
              reportFailures();
            },
          });
          if (!turnFailed && trackedTurnTaskId && typeof updateMultiModelTurnExecutor === "function") {
            updateMultiModelTurnExecutor(
              trackedTurnTaskId,
              bot.id,
              queueState.cancelled ? "cancelled" : "completed",
            );
          }
        };

        const fixedTargetGroupId = privateChat
          ? null
          : (resolveGroupIdForChat(target.chatId) ??
            (target.kind === "requirement" ? target.groupId : null));

        void (async () => {
          try {
            for (const bot of onlineBots) {
              if (queueState.cancelled) break;
              const authSeqList =
                typeof getAuthoritativeChatMessages === "function" &&
                (typeof isChatWindowComplete !== "function" || !isChatWindowComplete(target.chatId))
                  ? await getAuthoritativeChatMessages(target.chatId)
                  : (messagesByChat[target.chatId] || []);
              const triggerStillUsable = authSeqList.some(
                (m) => m.id === localMsg.id && !m.deletedAt && !m.excludeFromContext,
              );
              if (!triggerStillUsable) {
                queueState.cancelled = true;
                break;
              }
              const bKey = `${bot.id}:${target.chatId}`;
              const wasStillQueued = queueState.botIds.delete(bot.id);
              if (!apiPending.has(bKey)) {
                delete progressByKey[bKey];
              }
              if (!wasStillQueued || apiPending.has(bKey)) {
                const reason = msgText("removedFromQueueOrBusy");
                failures.set(bot.id, reason);
                if (trackedTurnTaskId && typeof updateMultiModelTurnExecutor === "function") {
                  updateMultiModelTurnExecutor(trackedTurnTaskId, bot.id, "failed", reason);
                }
                continue;
              }
              const liveBot = resolveLiveDispatchableBot({
                botId: bot.id,
                isPrivate: privateChat,
                targetGroupId: privateChat
                  ? null
                  : (resolveGroupIdForChat(target.chatId) ?? fixedTargetGroupId),
                chatId: target.chatId,
                requirements: requirements.value,
                bots: bots.value,
                groups: groups.value,
                isOnline: (id) => ensureRuntime(id).status === "online",
              });
              if (!liveBot || Boolean(liveBot.api) !== snapshots.has(bot.id)) {
                const reason = msgText("targetChangedOrOffline");
                failures.set(bot.id, reason);
                if (trackedTurnTaskId && typeof updateMultiModelTurnExecutor === "function") {
                  updateMultiModelTurnExecutor(trackedTurnTaskId, bot.id, "failed", reason);
                }
                reportFailures();
                continue;
              }
              try {
                await dispatchBot(liveBot);
              } catch {
                const reason = msgText("sendFailedCheckConnectionAndSettings");
                failures.set(bot.id, reason);
                if (trackedTurnTaskId && typeof updateMultiModelTurnExecutor === "function") {
                  updateMultiModelTurnExecutor(trackedTurnTaskId, bot.id, "failed", reason);
                }
                reportFailures();
              }
            }
          } finally {
            if (!queueState.cancelled) reportFailures();
            for (const leftoverId of queueState.botIds) {
              const bKey = `${leftoverId}:${target.chatId}`;
              if (!apiPending.has(bKey)) {
                delete progressByKey[bKey];
              }
              if (trackedTurnTaskId && typeof updateMultiModelTurnExecutor === "function") {
                updateMultiModelTurnExecutor(trackedTurnTaskId, leftoverId, "cancelled");
              }
            }
            if (trackedTurnTaskId && typeof finalizeMultiModelTurnTracker === "function") {
              finalizeMultiModelTurnTracker(trackedTurnTaskId);
            }
            releaseSequentialQueueIfMatch(sequentialQueues, target.chatId, queueState);
            if (sendLockGuard) {
              await sendLockGuard.release();
            }
          }
        })();
        if (typeof clearTurnBotExclusionsForChat === "function") {
          clearTurnBotExclusionsForChat(target.chatId);
        }
        if (typeof disposeSendPreviewSession === "function") {
          disposeSendPreviewSession();
        }
        return true;
      }

      const trackedApiPromises: Array<Promise<void>> = [];
      const results = await Promise.allSettled(
        onlineBots.map(async (bot) => {
          if (!bot.api) throw new Error(msgText("botDisconnected"));
          const botFrozenSnap = activeDispatchBundle?.byBotId[bot.id];
          let botFailed = false;
          const runPromise = runApiTurn(bot, target.chatId, {
            taskId: trackedTurnTaskId,
            latestImages: apiImages.length > 0 ? apiImages : undefined,
            activeSkillNames: opts?.activeSkillNames,
            overridePeerPolicy: opts?.overridePeerPolicy,
            cutoffMessageId: localMsg.id,
            frozenSnapshot: botFrozenSnap,
            onFailure: (reason) => {
              botFailed = true;
              failures.set(bot.id, reason);
              if (trackedTurnTaskId && typeof updateMultiModelTurnExecutor === "function") {
                updateMultiModelTurnExecutor(trackedTurnTaskId, bot.id, "failed", reason);
              }
            },
          })
            .then(() => {
              if (!botFailed && trackedTurnTaskId && typeof updateMultiModelTurnExecutor === "function") {
                updateMultiModelTurnExecutor(trackedTurnTaskId, bot.id, "completed");
              }
            })
            .catch(() => {
              botFailed = true;
              const reason = msgText("requestError");
              failures.set(bot.id, reason);
              if (trackedTurnTaskId && typeof updateMultiModelTurnExecutor === "function") {
                updateMultiModelTurnExecutor(trackedTurnTaskId, bot.id, "failed", reason);
              }
            });
          trackedApiPromises.push(runPromise);
        }),
      );

      if (sendLockGuard) {
        const guard = sendLockGuard;
        if (trackedApiPromises.length > 0) {
          void Promise.allSettled(trackedApiPromises).finally(() => {
            void guard.release();
          });
        } else {
          await guard.release();
        }
      }

      results.forEach((result, index) => {
        if (result.status === "rejected") {
          const bot = onlineBots[index];
          const reason = msgText("disconnected");
          failures.set(bot.id, reason);
          if (trackedTurnTaskId && typeof updateMultiModelTurnExecutor === "function") {
            updateMultiModelTurnExecutor(trackedTurnTaskId, bot.id, "failed", reason);
          }
        }
      });
      if (trackedTurnTaskId && typeof finalizeMultiModelTurnTracker === "function") {
        if (trackedApiPromises.length > 0) {
          void Promise.allSettled(trackedApiPromises).finally(() => {
            finalizeMultiModelTurnTracker(trackedTurnTaskId);
          });
        } else {
          finalizeMultiModelTurnTracker(trackedTurnTaskId);
        }
      }
      reportFailures();
      const reportedCount = failures.size;
      if (trackedApiPromises.length) {
        void Promise.allSettled(trackedApiPromises).then(() => {
          if (failures.size > reportedCount) reportFailures();
        });
      }
      if (failures.size === onlineBots.length) return false;
      if (typeof clearTurnBotExclusionsForChat === "function") {
        clearTurnBotExclusionsForChat(target.chatId);
      }
      if (typeof disposeSendPreviewSession === "function") {
        disposeSendPreviewSession();
      }
      return true;
    } finally {
      if (!queueHandedOff) {
        releaseSequentialQueueIfMatch(sequentialQueues, target.chatId, reservedQueue);
      }
    }
  }

  async function clickInlineButton(msg: ChatMessage, btn: InlineButton): Promise<void> {
    if (!msg.botId) return;
    if (btn.command.trim() === "/new") {
      await insertContextDivider(msg.chatId);
      return;
    }
    const guardKey = `${msg.id}:${btn.command}`;
    if (pendingButtonKeys[guardKey]) return;
    validateChatDispatchTarget({
      botId: msg.botId,
      chatId: msg.chatId,
      bots: bots.value,
      groups: groups.value,
      requirements: requirements.value,
      projects: projects.value,
      isOnline: () => false,
      requireLocalBot: true,
    });
    showToast(msgText("theBotForThisButtonIsUnavailable"));
  }

  async function cancelActiveExecution(): Promise<void> {
    const target = activeTarget.value;
    if (!target) return;
    const queue = sequentialQueues.get(target.chatId);
    if (queue) {
      queue.cancelled = true;
      queue.localTurn?.finish();
      for (const queuedBotId of queue.botIds) {
        const qKey = `${queuedBotId}:${target.chatId}`;
        if (!apiPending.has(qKey)) {
          delete progressByKey[qKey];
        }
      }
      queue.botIds.clear();
      sequentialQueues.delete(target.chatId);
    }
    cancelPhaseByChat[target.chatId] = "cancelling";
    for (const prog of Object.values(progressByKey)) {
      if (prog.chatId === target.chatId) {
        prog.cancelPhase = "cancelling";
      }
    }
    const targetBots = chatBots.value;

    if (typeof stopMeetingReport === "function") {
      stopMeetingReport(target.chatId);
    }
    if (typeof stopQuickJudge === "function") {
      stopQuickJudge(target.chatId);
    }
    for (const b of targetBots) {
      if (b.api) stopApiTurn(b.id, target.chatId);
    }
  }

  async function syncRequirementContext(_requirementId: string, _onlyBotIds?: string[]): Promise<boolean> {
    return true;
  }

  function requestOpenSettings(tab: EngineTabCategory | string = "models"): void {
    settingsOpenRequest.value = { tab, seq: (settingsOpenRequest.value?.seq ?? 0) + 1 };
  }

  async function saveEngineProvider(updated: EngineProviderConfig): Promise<EngineProviderConfig> {
    const idx = engineProviders.value.findIndex((e) => e.id === updated.id);
    const clean: EngineProviderConfig = {
      ...updated,
      name: updated.name.trim() || updated.id,
      baseUrl: updated.baseUrl?.trim() ?? "",
      keyEnv: updated.keyEnv?.trim() ?? "",
      cachedModels: Array.isArray(updated.cachedModels) ? [...updated.cachedModels] : [],
      customModels: Array.isArray(updated.customModels) ? [...updated.customModels] : [],
      remoteMissingModels: Array.isArray(updated.remoteMissingModels)
        ? [...updated.remoteMissingModels]
        : [],
    };
    if (idx >= 0) {
      engineProviders.value[idx] = clean;
    } else {
      engineProviders.value.push(clean);
    }
    bots.value = syncBotsWithEngine(clean, bots.value);
    for (const bot of bots.value) {
      if (bot.providerId === clean.id) {
        if (!bot.enabled) {
          evictBotFromSequentialQueues(bot.id);
          for (const [pKey, p] of Object.entries(progressByKey)) {
            if (p.botId === bot.id) {
              stopApiTurn(bot.id, p.chatId, true);
              delete progressByKey[pKey];
            }
          }
          for (const cid of writeLockCoordinator.clearBotAcrossAllChats(bot.id)) {
            void maybeReleaseProjectLock(cid);
          }
        }
        ensureBotConnection(bot);
      }
    }
    await saveState();
    return clean;
  }

  async function addCustomCompatibleEngine(input?: {
    name?: string;
    avatar?: string;
    color?: string;
    baseUrl?: string;
    authMode?: "stored" | "env";
    secretId?: string;
    keyEnv?: string;
  }): Promise<EngineProviderConfig> {
    const created = createCustomCompatibleEngine(input);
    engineProviders.value.push(created);
    await saveState();
    return created;
  }

  async function deleteCustomCompatibleEngine(
    engineId: string,
  ): Promise<{ ok: true } | { ok: false; reason: "builtin" | "has_private_projects"; projectCount?: number }> {
    const target = engineProviders.value.find((e) => e.id === engineId);
    if (!target || target.builtin) {
      return { ok: false, reason: "builtin" };
    }
    const childBots = bots.value.filter((b) => b.providerId === engineId);
    const ownedProjects = childBots.flatMap((b) => listOwnedPrivateProjects(b.id, projects.value));
    if (ownedProjects.length > 0) {
      return {
        ok: false,
        reason: "has_private_projects",
        projectCount: ownedProjects.length,
      };
    }
    for (const b of childBots) {
      await deleteBot(b.id);
    }
    engineProviders.value = engineProviders.value.filter((e) => e.id !== engineId);
    if (
      target.secretId &&
      !isSharedSecretReferenced(target.secretId, engineProviders.value, bots.value)
    ) {
      void deleteApiSecret(target.secretId).catch(() => {});
    }
    await saveState();
    return { ok: true };
  }

  async function toggleEngineModelEnabled(
    engineId: string,
    modelKey: string,
    enable: boolean,
    options?: {
      inSidebar?: boolean;
      customName?: string;
      reasoningEffort?: ReasoningEffort;
      addToDefaultGroup?: boolean;
    },
  ): Promise<
    | { ok: true; entry?: BotConfig }
    | { ok: false; reason: "engine_not_found" | "has_private_projects"; botId?: string; projectCount?: number }
  > {
    const eIdx = engineProviders.value.findIndex((e) => e.id === engineId);
    if (eIdx < 0) {
      return { ok: false, reason: "engine_not_found" };
    }
    const engine = engineProviders.value[eIdx];
    if (enable) {
      const res = enableEngineSubModel(engine, modelKey, bots.value, options);
      engineProviders.value[eIdx] = res.engine;
      bots.value = res.bots;
      if (options?.addToDefaultGroup !== false) {
        const defaultGrp = groups.value[0];
        if (defaultGrp && !defaultGrp.botIds.includes(res.entry.id)) {
          defaultGrp.botIds.push(res.entry.id);
        }
      }
      ensureBotConnection(res.entry);
      await saveState();
      return { ok: true, entry: res.entry };
    }

    const existing = findBotForEngineModel(engine.id, engine.provider, modelKey, bots.value);
    if (!existing) {
      return { ok: true };
    }
    const ownedProjects = listOwnedPrivateProjects(existing.id, projects.value);
    if (ownedProjects.length > 0) {
      return {
        ok: false,
        reason: "has_private_projects",
        botId: existing.id,
        projectCount: ownedProjects.length,
      };
    }
    await deleteBot(existing.id);
    return { ok: true };
  }

  async function softDisableModelEntry(botId: string): Promise<void> {
    const idx = bots.value.findIndex((b) => b.id === botId);
    if (idx < 0) return;
    bots.value[idx] = {
      ...bots.value[idx],
      enabled: false,
      inSidebar: false,
    };
    evictBotFromSequentialQueues(botId);
    for (const [pKey, p] of Object.entries(progressByKey)) {
      if (p.botId === botId) {
        stopApiTurn(botId, p.chatId, true);
        delete progressByKey[pKey];
      }
    }
    for (const cid of writeLockCoordinator.clearBotAcrossAllChats(botId)) {
      void maybeReleaseProjectLock(cid);
    }
    ensureBotConnection(bots.value[idx]);
    if (projectScope.value === dmChatId(botId)) {
      activeTarget.value = null;
    }
    await saveState();
  }

  function getDefaultBotDisplayName(botId: string): string {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot) return "";
    if (!bot.api) return bot.name;
    const engine = engineProviders.value.find((e) => e.id === bot.providerId);
    if (engine) {
      const modelKey = normalizeModelKeyForEngine(engine.provider, bot.api.model);
      return formatEngineModelDisplayName(engine, modelKey);
    }
    return bot.api.model ? `${bot.api.provider} · ${bot.api.model}` : bot.name;
  }

  function isBotNameCustomized(botId: string): boolean {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot) return false;
    const defName = getDefaultBotDisplayName(botId);
    return Boolean(defName && bot.name.trim() !== defName.trim());
  }

  async function renameBot(botId: string, newName: string): Promise<boolean> {
    const idx = bots.value.findIndex((b) => b.id === botId);
    if (idx < 0) return false;
    const clean = newName.trim() || getDefaultBotDisplayName(botId).trim();
    if (!clean) return false;
    if (bots.value[idx].name === clean) return true;
    bots.value[idx] = {
      ...bots.value[idx],
      name: clean,
    };
    await saveState();
    return true;
  }

  async function resetBotDefaultName(botId: string): Promise<boolean> {
    const defName = getDefaultBotDisplayName(botId).trim();
    if (!defName) return false;
    return renameBot(botId, defName);
  }

  function getDefaultBotAvatar(botId: string): string {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot) return "🤖";
    const engine = engineProviders.value.find((e) => e.id === bot.providerId);
    if (engine?.avatar?.trim()) {
      return engine.avatar.trim();
    }
    return "🤖";
  }

  function isBotAvatarCustomized(botId: string): boolean {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot) return false;
    const defAvatar = getDefaultBotAvatar(botId).trim();
    const curAvatar = (bot.avatar || "").trim() || defAvatar;
    return Boolean(defAvatar && curAvatar !== defAvatar);
  }

  async function updateBotAvatar(botId: string, newAvatar: string): Promise<boolean> {
    const idx = bots.value.findIndex((b) => b.id === botId);
    if (idx < 0) return false;
    const clean = (newAvatar || "").trim().slice(0, 16) || getDefaultBotAvatar(botId).trim() || "🤖";
    if (bots.value[idx].avatar === clean) return true;
    bots.value[idx] = {
      ...bots.value[idx],
      avatar: clean,
    };
    await saveState();
    return true;
  }

  async function resetBotDefaultAvatar(botId: string): Promise<boolean> {
    const defAvatar = getDefaultBotAvatar(botId).trim();
    if (!defAvatar) return false;
    return updateBotAvatar(botId, defAvatar);
  }

  function getDefaultBotColor(botId: string): string {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot) return "#4f8cff";
    const engine = engineProviders.value.find((e) => e.id === bot.providerId);
    if (engine?.color?.trim()) {
      return normalizeBotHexColor(engine.color) || engine.color.trim();
    }
    return "#4f8cff";
  }

  function isBotColorCustomized(botId: string): boolean {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot) return false;
    const defColor = (normalizeBotHexColor(getDefaultBotColor(botId)) || "#4f8cff").toLowerCase();
    const curColor = (normalizeBotHexColor(bot.color) || defColor).toLowerCase();
    return Boolean(defColor && curColor !== defColor);
  }

  async function updateBotColor(botId: string, newColor: string): Promise<boolean> {
    const idx = bots.value.findIndex((b) => b.id === botId);
    if (idx < 0) return false;
    const clean =
      normalizeBotHexColor(newColor) ||
      normalizeBotHexColor(getDefaultBotColor(botId)) ||
      "#4f8cff";
    if ((normalizeBotHexColor(bots.value[idx].color) || "") === clean) return true;
    bots.value[idx] = {
      ...bots.value[idx],
      color: clean,
    };
    await saveState();
    return true;
  }

  async function resetBotDefaultColor(botId: string): Promise<boolean> {
    const defColor = getDefaultBotColor(botId).trim();
    if (!defColor) return false;
    return updateBotColor(botId, defColor);
  }

  async function setModelSidebarVisible(botId: string, visible: boolean): Promise<void> {
    const idx = bots.value.findIndex((b) => b.id === botId);
    if (idx < 0) return;
    bots.value[idx] = {
      ...bots.value[idx],
      inSidebar: visible,
    };
    if (!visible && activeTarget.value?.kind === "dm" && activeTarget.value.botId === botId) {
      activeTarget.value = null;
    }
    await saveState();
  }

  async function refreshEngineModels(
    engineId: string,
  ): Promise<{ models: string[]; missingModelIds: string[] }> {
    const idx = engineProviders.value.findIndex((e) => e.id === engineId);
    if (idx < 0) throw new Error("Engine not found");
    const engine = engineProviders.value[idx];
    const probeProfile = buildApiProfileForEngineModel(
      engine,
      isDirect(engine.provider) ? CLI_DEFAULT_MODEL_KEY : "__fetch_models__",
    );
    const models = await listApiModels(probeProfile);
    const refreshed = applyRemoteModelsRefresh(engine, models, bots.value);
    engineProviders.value[idx] = refreshed.engine;
    bots.value = refreshed.bots;
    await saveState();
    return {
      models: refreshed.engine.cachedModels ?? [],
      missingModelIds: refreshed.missingModelIds,
    };
  }

  async function replaceDeprecatedModel(
    engineId: string,
    targetBotId: string,
    newModelKey: string,
    customDisplayName?: string,
  ): Promise<BotConfig | null> {
    const engine = engineProviders.value.find((e) => e.id === engineId);
    if (!engine) return null;
    bots.value = replaceEngineSubModel(
      engine,
      targetBotId,
      newModelKey,
      bots.value,
      customDisplayName,
    );
    const updated = bots.value.find((b) => b.id === targetBotId) || null;
    if (updated) {
      ensureBotConnection(updated);
    }
    await saveState();
    return updated;
  }

  function openOnboardingWizard(): void {
    onboardingModalOpen.value = true;
  }

  async function dismissOnboardingWizard(): Promise<void> {
    onboardingModalOpen.value = false;
    if (!onboardingCompleted.value) {
      onboardingCompleted.value = true;
      await saveState();
    }
  }

  async function saveBot(
    input: Omit<BotConfig, "id"> & { id?: string },
    options?: { addToDefaultGroup?: boolean },
  ): Promise<BotConfig> {
    let savedBot: BotConfig;
    if (input.id) {
      const idx = bots.value.findIndex((b) => b.id === input.id);
      if (idx >= 0) {
        bots.value[idx] = { ...bots.value[idx], ...input, id: input.id, host: "127.0.0.1" };
        ensureBotConnection(bots.value[idx]);
        savedBot = bots.value[idx];
      } else {
        savedBot = { ...input, id: input.id, host: "127.0.0.1" };
        bots.value.push(savedBot);
        ensureBotConnection(savedBot);
      }
    } else {
      const created: BotConfig = {
        ...input,
        id: createId("bot"),
        host: "127.0.0.1",
      };
      bots.value.push(created);
      const shouldAddGroup = options?.addToDefaultGroup !== false;
      const targetGrp = groups.value[0] || group.value;
      if (shouldAddGroup && !targetGrp.botIds.includes(created.id)) {
        targetGrp.botIds.push(created.id);
      }
      savedBot = bots.value[bots.value.length - 1];
      ensureBotConnection(savedBot);
    }
    if (!savedBot.enabled) {
      evictBotFromSequentialQueues(savedBot.id);
      for (const key of Array.from(pendingLocalTriggerIds.keys())) {
        if (key.startsWith(`${savedBot.id}:`)) {
          pendingLocalTriggerIds.delete(key);
        }
      }
      for (const [pKey, p] of Object.entries(progressByKey)) {
        if (p.botId === savedBot.id) {
          stopApiTurn(savedBot.id, p.chatId, true);
          delete progressByKey[pKey];
        }
      }
      for (const cid of writeLockCoordinator.clearBotAcrossAllChats(savedBot.id)) {
        void maybeReleaseProjectLock(cid);
      }
    }
    await saveState();
    return savedBot;
  }

  async function confirmPendingExternalSend(
    rememberBots = false,
    skipWriteConfirm = false,
    skipCrossQuoteConfirm = false,
  ): Promise<void> {
    const pending = pendingExternalSend.value;
    if (!pending) return;
    if (
      pending.approvalId &&
      typeof sharedApprovalGates !== "undefined" &&
      sharedApprovalGates.getState(pending.approvalId) !== "missing"
    ) {
      if (!sharedApprovalGates.tryConsumeApprove(pending.approvalId)) {
        return;
      }
    }
    pendingExternalSend.value = null;
    try {
      if (pending.chatId && pending.chatId !== activeChatId.value) {
        showToast(msgText("chatChangedSendingCanceled"));
        return;
      }
      let stateDirty = false;
      if (
        (rememberBots || skipWriteConfirm || skipCrossQuoteConfirm) &&
        pending.firstTimeBots.length > 0
      ) {
        const ackSet = new Set(externalSendAckBotIds.value);
        for (const b of pending.firstTimeBots) ackSet.add(b.id);
        externalSendAckBotIds.value = Array.from(ackSet);
        stateDirty = true;
      }
      if (skipWriteConfirm && pending.requiresWriteConfirm && !skipLocalWriteConfirm.value) {
        skipLocalWriteConfirm.value = true;
        stateDirty = true;
      }
      if (skipCrossQuoteConfirm && pending.crossBotQuote && !skipCrossBotQuoteConfirm.value) {
        skipCrossBotQuoteConfirm.value = true;
        stateDirty = true;
      }
      if (stateDirty) {
        await saveState();
      }
      if (pending.chatId && pending.chatId !== activeChatId.value) {
        showToast(msgText("chatChangedSendingCanceled"));
        return;
      }
      if (pending.customAction) {
        await pending.customAction.run();
        pending.onConfirmed?.();
        return;
      }
      const ok = await sendChatMessage(
        pending.rawText,
        pending.stagedFiles,
        pending.forceLockOverride,
        {
          taskId: pending.taskId,
          confirmedDispatch: pending.dispatch,
          turnExclusionsByBotId: pending.turnExclusionsByBotId,
          explicitTargetBotIds: pending.explicitTargetBotIds,
          stagedProjectFiles: pending.stagedProjectFiles,
          activeSkillNames: pending.activeSkillNames,
          selectedMemoryIds: pending.selectedMemoryIds,
          dispatchMode: pending.dispatchMode,
          overridePeerPolicy: pending.overridePeerPolicy,
        },
      );
      if (ok) {
        pending.onConfirmed?.();
      }
    } finally {
      if (pending.approvalId && typeof sharedApprovalGates !== "undefined") {
        sharedApprovalGates.finishApprove(pending.approvalId);
        sharedApprovalGates.clear(pending.approvalId);
      }
    }
  }

  function cancelPendingExternalSend(): void {
    const pending = pendingExternalSend.value;
    if (pending?.approvalId && typeof sharedApprovalGates !== "undefined") {
      sharedApprovalGates.tryReject(pending.approvalId);
      sharedApprovalGates.clear(pending.approvalId);
    }
    pending?.dispatch?.snapshotApproval?.dispose();
    pendingExternalSend.value = null;
  }

  async function insertContextDivider(targetChatId?: string): Promise<void> {
    const cid = targetChatId || activeChatId.value;
    if (!cid) return;
    await appendAndPersistMessage({
      id: createId("div"),
      kind: "context_divider",
      chatId: cid,
      senderType: "system",
      senderName: msgText("system"),
      text: msgText("contextDivider"),
      createdAt: new Date().toISOString(),
    });
    if (
      typeof chatWindowStates !== "undefined" &&
      chatWindowStates[cid]?.hasMoreAfter &&
      typeof reloadLatestChatWindow === "function"
    ) {
      await reloadLatestChatWindow(cid);
    }
    if (activeChatId.value === cid && typeof requestScrollChatToBottom === "function") {
      requestScrollChatToBottom();
    }
  }

  async function toggleMessagePin(chatId: string, msgId: string): Promise<void> {
    const list = messagesByChat[chatId] || [];
    let msg = list.find((m) => m.id === msgId);
    if (!msg) {
      const fetched = await loadSyncMessages([msgId], [chatId]);
      msg = fetched[0];
    }
    if (!msg || msg.kind === "context_divider") return;
    msg.pinned = !msg.pinned;
    msg.updatedAt = new Date().toISOString();
    const inMem = list.find((m) => m.id === msgId);
    if (inMem && inMem !== msg) {
      inMem.pinned = msg.pinned;
      inMem.updatedAt = msg.updatedAt;
    }
    delete authoritativeContextCache[chatId];
    await persistPatch(captureSyncSpace(), msg, { pinned: msg.pinned, updatedAt: msg.updatedAt });
    await refreshChatOutline(chatId);
  }

  async function openConsolidatePinnedToBg(chatId: string, singleMsgId?: string): Promise<void> {
    const list = (await getAuthoritativeChatMessages(chatId)).filter((m) => !m.deletedAt);
    const pinned = singleMsgId
      ? list.filter((m) => m.id === singleMsgId)
      : list.filter((m) => Boolean(m.pinned));
    if (pinned.length === 0) {
      showToast(msgText("noPinnedMessagesInThisTopic"));
      return;
    }
    const req = requirements.value.find((r) => r.chatId === chatId);
    const md = buildPinnedSummaryMarkdown(req?.title || msgText("currentTopic"), pinned);
    if (!md) return;
    openAppendToProjectBg(chatId, md);
  }

  async function forkTopicFromMessage(chatId: string, msgId: string): Promise<RequirementItem | null> {
    const srcReq = requirements.value.find((r) => r.chatId === chatId && !r.deletedAt);
    if (!srcReq) {
      showToast(msgText("onlyProjectTopicsSupportBranchingFromHistory"));
      return null;
    }
    const history = await getAuthoritativeChatMessages(chatId);
    const now = new Date().toISOString();
    const newReqId = createId("req");
    const newChatId = requirementChatId(srcReq.groupId, srcReq.projectId, newReqId);
    const sliceRes = buildForkedTopicSlice(history, msgId, newChatId, (p) => createId(p || "msg"));
    if (!sliceRes || sliceRes.messages.length === 0) {
      showToast(msgText("branchStartingMessageNotFound"));
      return null;
    }
    const { messages: cloned, idMap, forkPointMessage } = sliceRes;

    const siblings = requirements.value
      .filter((r) => r.projectId === srcReq.projectId && !r.deletedAt)
      .map((r) => r.title);
    const title = dedupeTitle(msgText("branch", srcReq.title), siblings);
    const excerpt = summarizeForkPointExcerpt(forkPointMessage);
    const forkedReq: RequirementItem = {
      id: newReqId,
      projectId: srcReq.projectId,
      groupId: srcReq.groupId,
      title,
      icon: "🌿",
      status: "active",
      chatId: newChatId,
      forkOrigin: {
        parentRequirementId: srcReq.id,
        parentChatId: srcReq.chatId,
        parentTopicTitle: srcReq.title,
        forkPointMessageId: msgId,
        ...(forkPointMessage.senderName ? { forkPointSenderName: forkPointMessage.senderName } : {}),
        ...(excerpt ? { forkPointExcerpt: excerpt } : {}),
        forkedMessageCount: cloned.length,
        forkedAt: now,
      },
      createdAt: now,
      updatedAt: now,
    };

    for (const m of cloned) {
      await persistMessage(m);
    }
    messagesByChat[newChatId] = cloned;
    if (chatSystemPrompts[chatId]) {
      chatSystemPrompts[newChatId] = chatSystemPrompts[chatId];
    }
    if (chatId in includeProjectBgByChat) {
      includeProjectBgByChat[newChatId] = includeProjectBgByChat[chatId];
    }
    if (chatId in shareGroupContextByChat) {
      shareGroupContextByChat[newChatId] = shareGroupContextByChat[chatId];
    }
    if (topicModelOverrides[chatId]) {
      topicModelOverrides[newChatId] = { ...topicModelOverrides[chatId] };
    }
    if (topicReasoningOverrides[chatId]) {
      topicReasoningOverrides[newChatId] = { ...topicReasoningOverrides[chatId] };
    }
    if (peerReplyPolicyByChat[chatId]) {
      peerReplyPolicyByChat[newChatId] = peerReplyPolicyByChat[chatId];
    }
    const remappedAdoptions = remapForkedTurnAdoptions(turnAdoptionsByChat[chatId], idMap);
    if (Object.keys(remappedAdoptions).length > 0) {
      turnAdoptionsByChat[newChatId] = remappedAdoptions;
    }

    requirements.value.push(forkedReq);
    delete deletedRequirementTombstones[forkedReq.id];
    await saveState();
    scheduleSyncPush();
    await selectRequirement(forkedReq.id);
    showToast(msgText("createdBranchWithMessages", title, cloned.length), 3200);
    return forkedReq;
  }

  function getTopicForkOriginLink(reqId?: string | null): ResolvedTopicForkOriginLink | null {
    const targetReq = reqId
      ? requirements.value.find((r) => r.id === reqId && !r.deletedAt) ?? null
      : activeRequirement.value;
    if (!targetReq?.forkOrigin) return null;
    const parentPreview = requirements.value.find(
      (r) =>
        !r.deletedAt &&
        r.projectId === targetReq.projectId &&
        (r.id === targetReq.forkOrigin!.parentRequirementId ||
          (targetReq.forkOrigin!.parentChatId && r.chatId === targetReq.forkOrigin!.parentChatId)),
    );
    return resolveTopicForkOriginLink({
      topic: targetReq,
      requirements: requirements.value,
      deletedRequirementTombstones,
      knownParentMessages: parentPreview ? messagesByChat[parentPreview.chatId] : undefined,
      deletedMessageTombstones,
      verifiedMissingForkMessages,
    });
  }

  const activeTopicForkOriginLink = computed<ResolvedTopicForkOriginLink | null>(() => {
    if (activeTarget.value?.kind !== "requirement" || !activeRequirement.value) return null;
    return getTopicForkOriginLink(activeRequirement.value.id);
  });

  async function jumpToTopicForkOrigin(reqId?: string): Promise<boolean> {
    const link = getTopicForkOriginLink(reqId);
    if (!link) return false;
    if (link.status === "parent_topic_missing" || !link.parentTopic) {
      showToast(t("forkOrigin.toastParentMissing", { topic: link.displayParentTitle }), 3800);
      return false;
    }
    await selectRequirement(link.parentTopic.id);
    if (!link.canJumpToForkMessage) {
      showToast(t("forkOrigin.toastMessageMissing"), 3800);
      return false;
    }
    const loc = await locateMessageInChat(
      link.parentTopic.chatId,
      link.origin.forkPointMessageId,
    );
    if (loc === "not_found") {
      verifiedMissingForkMessages[
        `${link.parentTopic.chatId}:${link.origin.forkPointMessageId}`
      ] = true;
      return false;
    }
    return loc === "in_window" || loc === "loaded_around" || loc === "prompt_view_switch";
  }

  async function toggleMessageExcludeFromContext(chatId: string, msgId: string): Promise<void> {
    const list = messagesByChat[chatId] || [];
    let msg = list.find((m) => m.id === msgId);
    if (!msg) {
      const fetched = await loadSyncMessages([msgId], [chatId]);
      msg = fetched[0];
    }
    if (!msg || msg.kind === "context_divider") return;
    msg.excludeFromContext = !msg.excludeFromContext;
    msg.manualExcludeFromContext = msg.excludeFromContext;
    msg.updatedAt = new Date().toISOString();
    const inMem = list.find((m) => m.id === msgId);
    if (inMem && inMem !== msg) {
      inMem.excludeFromContext = msg.excludeFromContext;
      inMem.manualExcludeFromContext = msg.manualExcludeFromContext;
      inMem.updatedAt = msg.updatedAt;
    }
    delete authoritativeContextCache[chatId];
    await persistPatch(captureSyncSpace(), msg, {
      excludeFromContext: msg.excludeFromContext,
      manualExcludeFromContext: msg.manualExcludeFromContext,
      updatedAt: msg.updatedAt,
    });
    void refreshChatOutline(chatId);
    if (msg.excludeFromContext) {
      cancelQueuedBotsIfTriggerDeleted(chatId, new Set([msg.id]));
    }
  }

  async function setMessagesExcludeFromContext(
    chatId: string,
    msgIds: string[],
    exclude: boolean,
  ): Promise<void> {
    if (!chatId || msgIds.length === 0) return;
    const authList = await getAuthoritativeChatMessages(chatId);
    const memById = new Map((messagesByChat[chatId] || []).map((m) => [m.id, m]));
    const spaceKey = captureSyncSpace();
    const idSet = new Set(msgIds);
    const now = new Date().toISOString();
    let changed = 0;
    for (const msg of authList) {
      if (msg.kind === "context_divider" || !idSet.has(msg.id)) continue;
      if (Boolean(msg.excludeFromContext) !== exclude || Boolean(msg.manualExcludeFromContext) !== exclude) {
        msg.excludeFromContext = exclude;
        msg.manualExcludeFromContext = exclude;
        msg.updatedAt = now;
        const memRow = memById.get(msg.id);
        if (memRow && memRow !== msg) {
          memRow.excludeFromContext = exclude;
          memRow.manualExcludeFromContext = exclude;
          memRow.updatedAt = now;
        }
        await persistPatch(spaceKey, msg, {
          excludeFromContext: exclude,
          manualExcludeFromContext: exclude,
          updatedAt: now,
        });
        changed += 1;
      }
    }
    if (changed > 0) {
      delete authoritativeContextCache[chatId];
      void refreshChatOutline(chatId);
      if (exclude) {
        cancelQueuedBotsIfTriggerDeleted(chatId, idSet);
      }
    }
  }

  function hasTurnAdoptionRecordForMessage(chatId: string, msgId: string): boolean {
    const byTurn = turnAdoptionsByChat[chatId];
    if (!byTurn) return false;
    const list = getContextSourceMessagesSync(chatId);
    const turnKey = resolveTurnKeyForReply(list, msgId);
    if (turnKey && byTurn[turnKey]) return true;
    return Object.values(byTurn).some(
      (rec) => rec.adoptedMessageId === msgId || rec.autoExcludedIds.includes(msgId),
    );
  }

  function getTurnAdoptionForMessage(
    chatId: string,
    msgId: string,
  ): TurnAdoptionResolution {
    const list = getContextSourceMessagesSync(chatId);
    const byTurn = turnAdoptionsByChat[chatId];
    if (!byTurn) {
      return {
        turnKey: "",
        status: "none",
        record: null,
        adoptedMessageId: null,
        adoptedVersionId: null,
        autoExcludedIds: [],
      };
    }
    for (const rec of Object.values(byTurn)) {
      if (rec.adoptedMessageId === msgId) {
        return evaluateTurnAdoption(list, rec, deletedMessageTombstones);
      }
    }
    return {
      turnKey: "",
      status: "none",
      record: null,
      adoptedMessageId: null,
      adoptedVersionId: null,
      autoExcludedIds: [],
    };
  }

  function getUndoAdoptionPreviewForMessage(
    chatId: string,
    msgId: string,
  ): UndoAdoptionPreviewItem[] {
    const res = getTurnAdoptionForMessage(chatId, msgId);
    if (res.status !== "adopted" || !res.record) return [];
    return computeUndoAdoptionPreview(
      getContextSourceMessagesSync(chatId),
      res.record,
      peerReviewsByMessageId,
    );
  }

  function setViewingReplyVersion(msgId: string, versionId: string): void {
    if (!msgId || !versionId) return;
    viewingVersionByMsgId[msgId] = versionId;
  }

  async function setActiveReplyVersionInChat(
    chatId: string,
    msgId: string,
    versionId: string,
  ): Promise<void> {
    if (!chatId || !msgId || !versionId) return;
    const list = messagesByChat[chatId] || [];
    const idx = list.findIndex((m) => m.id === msgId && !m.deletedAt);
    if (idx < 0) return;
    const now = new Date().toISOString();
    const opId = createId("verop");
    const updated = setActiveReplyVersion(list[idx], versionId, { updatedAt: now, opId });
    if (!updated) return;
    list[idx] = updated;
    viewingVersionByMsgId[msgId] = versionId;
    delete authoritativeContextCache[chatId];
    const byTurn = turnAdoptionsByChat[chatId];
    if (byTurn) {
      for (const [tk, rec] of Object.entries(byTurn)) {
        if (rec.action === "adopt" && rec.adoptedMessageId === msgId) {
          byTurn[tk] = { ...rec, adoptedVersionId: versionId, updatedAt: now, opId };
          await saveState();
        }
      }
    }
    const spaceKey = captureSyncSpace();
    const { handleByBotId } = buildBotHandleLookup(bots.value, botRuntime);
    const sanitizedUpdated = sanitizeMessageForSync(updated, handleByBotId);
    const op: SyncOpRecord = {
      schema: "moonstone.sync_op.v1",
      opId: createId("sop"),
      deviceId: syncConfig.value.deviceId || "local",
      createdAt: now,
      op: "upsert_message",
      targetId: updated.id,
      chatId,
      message: sanitizedUpdated,
    };
    await persistMessage(updated, spaceKey ? [{ spaceKey, op }] : undefined);
    if (spaceKey) enqueueSyncOp(spaceKey, op);
    void refreshChatOutline(chatId);
  }

  async function adoptCompareReply(
    chatId: string,
    chosenMsgId: string,
    peerReplyIds: string[],
  ): Promise<void> {
    if (!chatId || !chosenMsgId) return;
    const authList = await getAuthoritativeChatMessages(chatId);
    const chosen = authList.find((m) => m.id === chosenMsgId && !m.deletedAt);
    const isStandaloneReviewCard = (m: ChatMessage): boolean =>
      isPeerReviewCardMessage(m, peerReviewsByMessageId);
    if (!chosen || isStandaloneReviewCard(chosen)) return;
    const authoritativePeers = resolveSameTurnPeerReplyIds(
      authList,
      chosenMsgId,
      isStandaloneReviewCard,
    );
    const authById = new Map(authList.map((m) => [m.id, m]));
    const otherIds = Array.from(
      new Set([
        ...authoritativePeers,
        ...peerReplyIds.filter((id) => {
          if (!id || id === chosenMsgId) return false;
          const target = authById.get(id);
          return target ? !isStandaloneReviewCard(target) : !peerReviewsByMessageId[id];
        }),
      ]),
    );
    if (otherIds.length === 0) return;

    const memById = new Map((messagesByChat[chatId] || []).map((m) => [m.id, m]));
    const spaceKey = captureSyncSpace();
    const now = new Date().toISOString();
    const excludedIds = new Set<string>();
    const turnKey = resolveTurnKeyForReply(authList, chosenMsgId);
    const priorAdoption = turnAdoptionsByChat[chatId]?.[turnKey] ?? null;

    if (chosen.excludeFromContext || chosen.manualExcludeFromContext) {
      chosen.excludeFromContext = false;
      chosen.manualExcludeFromContext = false;
      chosen.updatedAt = now;
      const memChosen = memById.get(chosen.id);
      if (memChosen && memChosen !== chosen) {
        memChosen.excludeFromContext = false;
        memChosen.manualExcludeFromContext = false;
        memChosen.updatedAt = now;
      }
      await persistPatch(spaceKey, chosen, {
        excludeFromContext: false,
        manualExcludeFromContext: false,
        updatedAt: now,
      });
    }

    const otherSet = new Set(otherIds);
    const peerMessages = authList.filter((msg) => otherSet.has(msg.id));
    const { autoExcludedIds, newlyExcludedMessages } = collectAutoExcludedPeerIdsForAdoption({
      chosenMsgId,
      peerMessages,
      priorAdoption,
      knownPeerReviewIds: peerReviewsByMessageId,
    });

    for (const msg of newlyExcludedMessages) {
      msg.manualExcludeFromContext = false;
      msg.excludeFromContext = true;
      msg.updatedAt = now;
      const memPeer = memById.get(msg.id);
      if (memPeer && memPeer !== msg) {
        memPeer.manualExcludeFromContext = false;
        memPeer.excludeFromContext = true;
        memPeer.updatedAt = now;
      }
      await persistPatch(spaceKey, msg, {
        excludeFromContext: true,
        manualExcludeFromContext: false,
        updatedAt: now,
      });
      excludedIds.add(msg.id);
    }

    const activeVer = getActiveVersion(chosen);
    if (!turnAdoptionsByChat[chatId]) turnAdoptionsByChat[chatId] = {};
    turnAdoptionsByChat[chatId][turnKey] = {
      turnKey,
      action: "adopt",
      adoptedMessageId: chosen.id,
      adoptedVersionId: activeVer.versionId,
      autoExcludedIds,
      updatedAt: now,
      opId: createId("adopt"),
    };
    await saveState();
    delete authoritativeContextCache[chatId];
    void refreshChatOutline(chatId);
    if (excludedIds.size > 0) {
      cancelQueuedBotsIfTriggerDeleted(chatId, excludedIds);
    }
  }

  async function undoAdoptCompareReply(
    chatId: string,
    chosenMsgId: string,
  ): Promise<{ restoredCount: number; restoredNames: string[] }> {
    if (!chatId || !chosenMsgId) return { restoredCount: 0, restoredNames: [] };
    const authList = await getAuthoritativeChatMessages(chatId);
    const byTurn = turnAdoptionsByChat[chatId];
    const matchEntry = byTurn
      ? Object.entries(byTurn).find(
          ([, rec]) => rec.action === "adopt" && rec.adoptedMessageId === chosenMsgId,
        )
      : undefined;
    // BUG-01: Only undo when an explicit active adoption record exists for chosenMsgId.
    // Never fallback-scan same-turn peers without an explicit adoption record.
    if (!matchEntry || !byTurn) {
      return { restoredCount: 0, restoredNames: [] };
    }
    const memById = new Map((messagesByChat[chatId] || []).map((m) => [m.id, m]));
    const spaceKey = captureSyncSpace();
    const now = new Date().toISOString();
    const restoredNames: string[] = [];

    const [matchedTurnKey, rec] = matchEntry;
    const targetPeerIds = rec.autoExcludedIds;

    for (const peerId of targetPeerIds) {
      if (peerId === chosenMsgId) continue;
      const peer = authList.find((m) => m.id === peerId && !m.deletedAt);
      if (!peer) continue;
      if (peer.manualExcludeFromContext) continue;
      // BUG-11: Protect peer review cards even if an older/synced adoption record erroneously listed them.
      if (isPeerReviewCardMessage(peer, peerReviewsByMessageId)) continue;
      if (peer.excludeFromContext) {
        peer.excludeFromContext = false;
        peer.updatedAt = now;
        const memPeer = memById.get(peer.id);
        if (memPeer && memPeer !== peer) {
          memPeer.excludeFromContext = false;
          memPeer.updatedAt = now;
        }
        await persistPatch(spaceKey, peer, {
          excludeFromContext: false,
          manualExcludeFromContext: false,
          updatedAt: now,
        });
        restoredNames.push(peer.senderName);
      }
    }

    const authById = new Map(authList.map((m) => [m.id, m]));
    const cleanAutoExcludedIds = rec.autoExcludedIds.filter((id) => {
      const m = authById.get(id);
      return m ? !isPeerReviewCardMessage(m, peerReviewsByMessageId) : !peerReviewsByMessageId[id];
    });
    byTurn[matchedTurnKey] = {
      ...rec,
      autoExcludedIds: cleanAutoExcludedIds,
      action: "undo",
      updatedAt: now,
      opId: createId("adopt"),
    };
    await saveState();
    delete authoritativeContextCache[chatId];
    void refreshChatOutline(chatId);
    return { restoredCount: restoredNames.length, restoredNames };
  }

  function openMeetingReportModal(opts?: { chatId?: string; messageIds?: string[] }): void {
    const cid = opts?.chatId || activeChatId.value;
    if (!cid) return;
    if (meetingReportPending[cid]) {
      showToast(msgText("reportInProgressCheckProgressOrStop"));
      return;
    }
    meetingReportModalState.value = {
      open: true,
      chatId: cid,
      messageIds: opts?.messageIds && opts.messageIds.length > 0 ? [...opts.messageIds] : undefined,
    };
  }

  function closeMeetingReportModal(): void {
    meetingReportModalState.value = null;
  }

  function requestOpenGitContext(): void {
    gitContextTriggerSeq.value += 1;
  }

  async function generateMeetingReport(params: {
    chatId: string;
    writerBotId: string;
    mode: "meeting_report" | "compact";
    useAsAnchor: boolean;
    keepRecentCount: number;
    messageIds?: string[];
    confirmedExternal?: boolean;
  }): Promise<{ ok: boolean; pendingConfirm?: boolean }> {
    const spaceKey = captureSyncSpace();
    if (meetingReportPending[params.chatId]) {
      showToast(msgText("reportInProgressWaitOrInterruptThe"));
      return { ok: false };
    }
    const dispatchCheck = validateChatDispatchTarget({
      botId: params.writerBotId,
      chatId: params.chatId,
      bots: bots.value,
      groups: groups.value,
      requirements: requirements.value,
      projects: projects.value,
      isOnline: (id) => ensureRuntime(id).status === "online",
      requireApiBot: true,
    });
    if (!dispatchCheck.ok) {
      if (dispatchCheck.reason === "wrong_bot_kind") {
        showToast(msgText("chooseADirectCLIOrAPIBot"));
      } else if (dispatchCheck.reason === "not_member") {
        showToast(msgText("theSelectedWriterLeftTheGroup"));
      } else if (
        dispatchCheck.reason === "chat_dead" ||
        dispatchCheck.reason === "invalid_topic_context"
      ) {
        showToast(msgText("cannotGenerateTheReportTopicOrProject"));
      } else if (dispatchCheck.reason === "offline" && dispatchCheck.bot) {
        const rt = ensureRuntime(dispatchCheck.bot.id);
        showToast(rt.lastError || msgText("enableAndCheckItsStatusFirst", dispatchCheck.bot.name));
      } else {
        showToast(msgText("selectedWriterUnavailableOrDisabled"));
      }
      return { ok: false };
    }
    const writerBot = dispatchCheck.bot;
    const writerApi = writerBot.api;
    if (!writerApi) {
      showToast(msgText("chooseADirectCLIOrAPIBot"));
      return { ok: false };
    }

    const fullList = (await getAuthoritativeChatMessages(params.chatId)).filter((m) => !m.deletedAt);
    const { anchorIndex, anchorSummary } = findActiveContextAnchor(fullList);
    const idFilter =
      params.messageIds && params.messageIds.length > 0 ? new Set(params.messageIds) : null;
    const rawRange = idFilter ? fullList : fullList.slice(anchorIndex + 1);
    const targetMsgs = rawRange.filter(
      (m) =>
        m.kind !== "context_divider" &&
        !m.excludeFromContext &&
        m.text.trim().length > 0 &&
        (!idFilter || idFilter.has(m.id)),
    );

    if (targetMsgs.length === 0 && !anchorSummary) {
      showToast(msgText("noEligibleMessagesToSummarize"));
      return { ok: false };
    }

    const otherBotNames = Array.from(
      new Set(
        targetMsgs
          .filter((m) => m.senderType === "bot" && m.botId && m.botId !== writerBot.id)
          .map((m) => m.senderName),
      ),
    );
    const firstTime = !externalSendAckBotIds.value.includes(writerBot.id);
    if (!params.confirmedExternal && (otherBotNames.length > 0 || firstTime)) {
      const modeLabel = params.mode === "compact" ? msgText("compactSummary") : msgText("sixSectionReport");
      const peerNote =
        otherBotNames.length > 0
          ? msgText("repliesFromWillBeSentToFor", otherBotNames.join(", "), writerBot.name, modeLabel)
          : msgText("sendMessagesFromThisTopicToFor", targetMsgs.length, writerBot.name, modeLabel);
      pendingExternalSend.value = {
        chatId: params.chatId,
        isGroup: !resolveChatScopeInfo(params.chatId, requirements?.value ?? []).isPrivate,
        rawText: "",
        stagedFiles: [],
        forceLockOverride: false,
        bots: [writerBot],
        firstTimeBots: firstTime ? [writerBot] : [],
        customAction: {
          title: msgText("confirmSendingDataForAReportOr"),
          summaryText: msgText("verifyThatTheContentContainsNoCredentials", peerNote),
          run: async () => {
            await generateMeetingReport({ ...params, confirmedExternal: true });
          },
        },
      };
      return { ok: false, pendingConfirm: true };
    }

    const req = requirements.value.find((r) => r.chatId === params.chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : null;
    const resolvedModel = resolveBotModelForChat(writerBot, params.chatId, proj?.id);
    const resolvedEffort = resolveBotReasoningForChat(writerBot, params.chatId);
    const effectiveProfile: ApiProfile = resolvedModel
      ? { ...writerApi, model: resolvedModel.model, reasoningEffort: resolvedEffort.effort }
      : { ...writerApi, reasoningEffort: resolvedEffort.effort };

    const prompt = buildMeetingReportPrompt({
      mode: params.mode,
      topicTitle: req?.title || msgText("currentTopic"),
      previousAnchorSummary: idFilter ? undefined : anchorSummary,
      messages: targetMsgs,
    });

    const requestId = createId("report");
    const reportKey = `report:${params.chatId}`;
    const isCompact = params.mode === "compact";
    const taskTitle = isCompact ? msgText("summaryTitle") : msgText("meetingReport");
    const initialStatus = msgText("summarizingMessagesForA", targetMsgs.length, isCompact ? msgText("summary") : msgText("reportLabel"));

    if (meetingReportModalState.value?.chatId === params.chatId) {
      meetingReportModalState.value = null;
    }
    meetingReportPending[params.chatId] = requestId;
    progressByKey[reportKey] = {
      source: "api",
      botId: writerBot.id,
      chatId: params.chatId,
      progressId: requestId,
      displayName: `${taskTitle} · ${writerBot.name}`,
      text: initialStatus,
      streamingText: "",
      streamingReasoning: "",
      startedAt: Date.now(),
      updatedAt: Date.now(),
      cancelPhase: "idle",
    };

    const isCurrent = () => meetingReportPending[params.chatId] === requestId;
    let flushTimer: number | null = null;
    let pendingDelta = "";
    let pendingReasoning = "";
    let flushedOnce = false;
    const flushStream = () => {
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (!isCurrent()) return;
      const prog = progressByKey[reportKey];
      if (!prog || (!pendingDelta && !pendingReasoning)) return;
      if (pendingReasoning) {
        prog.streamingReasoning = `${prog.streamingReasoning || ""}${pendingReasoning}`;
        pendingReasoning = "";
        if (!prog.streamingText) {
          prog.text = msgText("preparingThinking", isCompact ? msgText("summary") : msgText("reportLabel"));
        }
      }
      if (pendingDelta) {
        prog.streamingText = `${prog.streamingText || ""}${pendingDelta}`;
        pendingDelta = "";
        prog.text = msgText("streaming", isCompact ? msgText("summary") : msgText("reportLabel"));
      }
      prog.updatedAt = Date.now();
      flushedOnce = true;
    };

    try {
      const result = await requestApiChat(
        effectiveProfile,
        [{ role: "user", content: prompt }],
        requestId,
        (chunk) => {
          if (!isCurrent()) return;
          if (chunk.reset) {
            if (flushTimer !== null) {
              window.clearTimeout(flushTimer);
              flushTimer = null;
            }
            pendingDelta = "";
            pendingReasoning = "";
            flushedOnce = false;
            const prog = progressByKey[reportKey];
            if (prog) {
              prog.streamingText = "";
              prog.streamingReasoning = "";
              prog.text = chunk.statusText || msgText("regeneratingTheReportInReadOnlyMode");
              prog.updatedAt = Date.now();
            }
            return;
          }
          if (chunk.statusText) {
            const prog = progressByKey[reportKey];
            if (prog) {
              prog.text = chunk.statusText;
              prog.updatedAt = Date.now();
            }
          }
          if (chunk.reasoningDelta) pendingReasoning += chunk.reasoningDelta;
          if (chunk.delta) pendingDelta += chunk.delta;
          if (!flushedOnce) {
            flushStream();
          } else if (flushTimer === null) {
            flushTimer = window.setTimeout(flushStream, 60);
          }
        },
        proj?.workDir?.trim() || undefined,
        false,
        isCurrent,
        undefined,
        undefined,
        aiTimeoutMinutes.value,
      );
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (
        !isCurrent() ||
        !isChatTargetStillAlive({ chatId: params.chatId, requirements: requirements.value, bots: bots.value })
      ) {
        return { ok: false };
      }
      const summary = result.content.trim();
      if (!summary) {
        showToast(msgText("emptyResultRetryOrChooseAnotherModel"));
        return { ok: false };
      }

      const authoritativeTail = (await getAuthoritativeChatMessages(params.chatId)).filter(
        (m) => !m.deletedAt,
      );
      const keepN =
        params.useAsAnchor && !idFilter ? Math.max(0, Math.min(2, params.keepRecentCount)) : 0;
      const insertIdx =
        keepN > 0 && authoritativeTail.length > keepN
          ? authoritativeTail.length - keepN
          : authoritativeTail.length;

      let createdAt = new Date().toISOString();
      if (insertIdx < authoritativeTail.length) {
        const nextTs = Date.parse(authoritativeTail[insertIdx].createdAt);
        if (Number.isFinite(nextTs)) {
          createdAt = new Date(nextTs - 1).toISOString();
        }
      }

      const reportCard: ChatMessage = {
        id: createId("rep"),
        kind: "context_divider",
        chatId: params.chatId,
        senderType: "system",
        senderName: msgText("system"),
        text: msgText("messages", isCompact ? msgText("summary") : msgText("reportLabel"), targetMsgs.length),
        summary,
        summaryMode: params.mode,
        summarySourceIds: targetMsgs.map((m) => m.id),
        summaryEdited: false,
        useAsContextAnchor: params.useAsAnchor,
        compactedCount: targetMsgs.length,
        compactedByBotId: writerBot.id,
        compactedAt: new Date().toISOString(),
        usage: result.usage || undefined,
        durationMs: result.durationMs,
        modelName: resolvedModel ? resolvedModel.displayLabel : displayBotModelLabel(writerApi, uiLocale.value),
        createdAt,
      };

      await persistLocalOp(spaceKey, reportCard, {
        schema: "moonstone.sync_op.v1",
        opId: createId("sop"),
        deviceId: syncConfig.value.deviceId || "local",
        createdAt: reportCard.createdAt,
        op: "upsert_message",
        targetId: reportCard.id,
        chatId: reportCard.chatId,
        message: sanitizeMessageForSync(
          reportCard,
          buildBotHandleLookup(bots.value, botRuntime).handleByBotId,
        ),
      });
      delete authoritativeContextCache[params.chatId];
      if (chatWindowStates[params.chatId]?.hasMoreAfter) {
        await reloadLatestChatWindow(params.chatId);
      } else {
        const curList = messagesByChat[params.chatId] || [];
        const curWin = chatWindowStates[params.chatId] || createEmptyChatWindowState();
        const applied = applyLiveUpsertToWindow(curList, curWin, reportCard);
        messagesByChat[params.chatId] = applied.messages;
        chatWindowStates[params.chatId] = applied.state;
        void refreshChatOutline(params.chatId);
      }
      showToast(
        params.useAsAnchor
          ? msgText("generatedAndSetItAsTheNew", isCompact ? msgText("summary") : msgText("reportLabel"))
          : msgText("reportCreatedExistingContextUnchanged"),
        4200,
      );
      return { ok: true };
    } catch (err) {
      if (isCurrent()) {
        showToast(
          msgText("reportGenerationFailed", err instanceof Error ? err.message : typeof err === "string" ? err : msgText("requestError")),
          5000,
        );
      }
      return { ok: false };
    } finally {
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (meetingReportPending[params.chatId] === requestId) {
        delete meetingReportPending[params.chatId];
        delete progressByKey[reportKey];
        if (!Object.values(progressByKey).some((p) => p.chatId === params.chatId)) {
          cancelPhaseByChat[params.chatId] = "idle";
        }
      }
    }
  }

  async function toggleReportAnchor(chatId: string, msgId: string): Promise<void> {
    const list = messagesByChat[chatId] || [];
    let msg = list.find((m) => m.id === msgId);
    if (!msg) {
      const fetched = await loadSyncMessages([msgId], [chatId]);
      msg = fetched[0];
    }
    if (!msg || msg.kind !== "context_divider") return;
    msg.useAsContextAnchor = !msg.useAsContextAnchor;
    msg.updatedAt = new Date().toISOString();
    const inMem = list.find((m) => m.id === msgId);
    if (inMem && inMem !== msg) {
      inMem.useAsContextAnchor = msg.useAsContextAnchor;
      inMem.updatedAt = msg.updatedAt;
    }
    delete authoritativeContextCache[chatId];
    await persistPatch(captureSyncSpace(), msg, { useAsContextAnchor: msg.useAsContextAnchor, updatedAt: msg.updatedAt });
    void refreshChatOutline(chatId);
  }

  async function updateReportSummary(
    chatId: string,
    msgId: string,
    nextSummary: string,
  ): Promise<void> {
    const clean = nextSummary.trim();
    if (!clean) {
      showToast(msgText("reportContentCannotBeEmpty"));
      return;
    }
    const list = messagesByChat[chatId] || [];
    let msg = list.find((m) => m.id === msgId);
    if (!msg) {
      const fetched = await loadSyncMessages([msgId], [chatId]);
      msg = fetched[0];
    }
    if (!msg || msg.kind !== "context_divider") return;
    msg.summary = clean;
    msg.summaryEdited = true;
    msg.updatedAt = new Date().toISOString();
    const inMem = list.find((m) => m.id === msgId);
    if (inMem && inMem !== msg) {
      inMem.summary = clean;
      inMem.summaryEdited = true;
      inMem.updatedAt = msg.updatedAt;
    }
    delete authoritativeContextCache[chatId];
    await persistPatch(captureSyncSpace(), msg, { summary: clean, updatedAt: msg.updatedAt });
    await persistMessage(msg);
    void refreshChatOutline(chatId);
  }

  function openAppendToProjectBg(chatId: string, content: string): void {
    const clean = content.trim();
    if (!clean) return;
    const req = requirements.value.find((r) => r.chatId === chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : activeProject.value;
    if (!proj) {
      showToast(msgText("linkThisChatToAProjectBefore"));
      return;
    }
    bgAppendModalState.value = {
      projectId: proj.id,
      projectName: proj.name,
      content: clean,
    };
  }

  function closeAppendToProjectBg(): void {
    bgAppendModalState.value = null;
  }

  async function confirmAppendToProjectBg(editedContent: string): Promise<void> {
    const modal = bgAppendModalState.value;
    if (!modal) return;
    const clean = editedContent.trim();
    if (!clean) {
      showToast(msgText("backgroundContentCannotBeEmpty"));
      return;
    }
    const proj = projects.value.find((p) => p.id === modal.projectId);
    bgAppendModalState.value = null;
    if (!proj) return;
    proj.background = proj.background.trim() ? `${proj.background.trim()}\n\n${clean}` : clean;
    proj.updatedAt = new Date().toISOString();
    localProjectPaths[proj.id] = {
      workDir: proj.workDir,
      writeDirs: [...(proj.writeDirs || [])],
    };
    await saveState();
    scheduleSyncPush();
    for (const r of requirements.value) {
      if (r.projectId === proj.id) {
        void syncRequirementContext(r.id);
      }
    }
  }

  async function exportTopicToMarkdown(
    requirementId: string,
    opts?: {
      includeReasoning?: boolean;
      foldLongAttachments?: boolean;
      confirmedPartial?: boolean;
      onAfterFirstBatchForTests?: () => Promise<void> | void;
    },
  ): Promise<string | null> {
    const req = requirements.value.find((r) => r.id === requirementId);
    if (!req) return null;
    const proj = projects.value.find((p) => p.id === req.projectId);
    const includeReasoning = opts?.includeReasoning ?? false;
    const foldLongAttachments = opts?.foldLongAttachments ?? true;
    try {
      const snap = await captureConsistentExportTopics([req.chatId], {
        onAfterFirstBatchForTests: opts?.onAfterFirstBatchForTests,
      });
      const topicSnap = snap.topicsByChat[req.chatId];
      if (!topicSnap) {
        showToast(msgText("exportSnapshotVerificationFailed", "missing_topic_snapshot"));
        return null;
      }
      const recon = reconcileExportSnapshots(
        [
          {
            topic: req,
            manifest: topicSnap.manifest,
            messages: topicSnap.messages,
            degradedRecords: topicSnap.degradedRecords,
            trustedLiveMessages: isChatWindowComplete(req.chatId)
              ? messagesByChat[req.chatId]
              : undefined,
          },
        ],
        {
          expectedTopicChatIds: [req.chatId],
          includeReasoning,
        },
      );
      if (recon.status === "failed") {
        showToast(
          msgText("exportSnapshotVerificationFailed", recon.failureReason || "integrity_mismatch"),
          5000,
        );
        return null;
      }
      const writeMarkdown = async (isPartial: boolean): Promise<string | null> => {
        const msgs = recon.messagesByChat[req.chatId] || [];
        const md = buildMarkdownMinutes({
          title: req.title,
          projectName: proj?.name,
          messages: msgs,
          includeReasoning,
          foldLongAttachments,
          exportedAt: snap.snapshotCreatedAt,
          integrity: isPartial ? recon.summary : undefined,
        });
        const check = verifyMarkdownMinutesCompleteness(md, msgs);
        if (!check.ok) {
          showToast(
            msgText("exportSnapshotVerificationFailed", check.reason || "markdown_truncated"),
            5000,
          );
          return null;
        }
        const defaultName = makeExportFileName(
          isPartial ? "moonstone-minutes-partial" : "moonstone-minutes",
          req.title,
        ).replace(/\.json$/, ".md");
        const savedPath = await exportMarkdownDocument(
          defaultName,
          md,
          msgText("exportTopicAsMarkdown"),
        );
        if (savedPath) {
          if (isPartial) {
            showToast(
              msgText(
                "partialExportSavedSummary",
                savedPath,
                recon.summary.normalCount,
                recon.summary.degradedCount,
              ),
              4800,
            );
          } else {
            showToast(msgText("exportedMarkdown", savedPath), 4200);
          }
        }
        return savedPath;
      };

      if (recon.status === "partial_confirm_required" && !opts?.confirmedPartial) {
        pendingPartialExport.value = {
          format: "topic_markdown",
          title: req.title,
          summary: recon.summary,
          onConfirm: () => writeMarkdown(true),
        };
        return null;
      }
      return await writeMarkdown(recon.status === "partial_confirm_required");
    } catch (err) {
      showToast(msgText("markdownExportFailed", err instanceof Error ? err.message : msgText("writeFailed")));
      return null;
    }
  }

  async function exportSelectedMessagesToMarkdown(chatId: string, msgIds: string[]): Promise<void> {
    const idSet = new Set(msgIds);
    const all = await getAuthoritativeChatMessages(chatId);
    const chosen = all.filter((m) => idSet.has(m.id));
    if (chosen.length === 0) return;
    const req = requirements.value.find((r) => r.chatId === chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : activeProject.value;
    try {
      const md = buildMarkdownMinutes({
        title: msgText("selected", req?.title || msgText("chatExcerpt"), chosen.length),
        projectName: proj?.name,
        messages: chosen,
        includeReasoning: false,
        foldLongAttachments: true,
      });
      const defaultName = makeExportFileName("moonstone-selection", req?.title || "notes").replace(
        /\.json$/,
        ".md",
      );
      const savedPath = await exportMarkdownDocument(defaultName, md, msgText("exportSelectedMessagesAsMarkdown"));
      if (savedPath) {
        showToast(msgText("exportedSelection", savedPath), 4200);
      }
    } catch (err) {
      showToast(msgText("markdownExportFailed", err instanceof Error ? err.message : msgText("writeFailed")));
    }
  }

  async function exportReportToMarkdown(msg: ChatMessage): Promise<void> {
    if (!msg.summary?.trim()) return;
    const req = requirements.value.find((r) => r.chatId === msg.chatId);
    try {
      const header = msgText("meetingReportGeneratedMessages", req?.title || msgText("topic"), msg.compactedAt || msg.createdAt, msg.compactedCount ?? "-");
      const content = `${header}${msg.summary.trim()}\n`;
      const defaultName = makeExportFileName("moonstone-report", req?.title || "report").replace(
        /\.json$/,
        ".md",
      );
      const savedPath = await exportMarkdownDocument(defaultName, content, msgText("exportMeetingReportMd"));
      if (savedPath) {
        showToast(msgText("exportedReport", savedPath), 4200);
      }
    } catch (err) {
      showToast(msgText("reportExportFailed", err instanceof Error ? err.message : msgText("writeFailed")));
    }
  }

  async function exportReportToPdf(msg: ChatMessage, renderedHtml?: string): Promise<void> {
    if (!msg.summary?.trim()) return;
    const req = requirements.value.find((r) => r.chatId === msg.chatId);
    const topicTitle = req?.title || msgText("topic");
    const reportTitle =
      msg.summaryMode === "compact"
        ? `${topicTitle} · ${msgText("summary")}`
        : `${topicTitle} · ${t("composer.meetingReport")}`;
    const metaLine = `${msg.compactedAt || msg.createdAt} · ${msgText("messages", msg.summaryMode === "compact" ? msgText("summary") : msgText("reportLabel"), msg.compactedCount ?? 0)}`;
    const bodyHtml = renderedHtml?.trim() ? renderedHtml : renderMarkdown(msg.summary.trim());
    const docName = makeExportFileName("moonstone-report", req?.title || "report").replace(
      /\.json$/,
      ".pdf",
    );
    try {
      await exportHtmlToPdf({
        title: reportTitle,
        metaLine,
        bodyHtml,
        documentFileName: docName,
      });
      showToast(msgText("openedSystemPrintDialogForPdf"), 4200);
    } catch (err) {
      showToast(
        msgText("reportExportFailed", err instanceof Error ? err.message : msgText("writeFailed")),
      );
    }
  }

  async function setChatSystemPrompt(chatId: string, prompt: string): Promise<void> {
    if (!chatId) return;
    const clean = prompt.trim();
    if (clean) {
      chatSystemPrompts[chatId] = clean;
    } else {
      delete chatSystemPrompts[chatId];
    }
    await saveState();
  }

  function isChatProjectBackgroundEnabled(chatId: string): boolean {
    if (!chatId) return false;
    if (typeof includeProjectBgByChat[chatId] === "boolean") {
      return includeProjectBgByChat[chatId];
    }
    const gid = resolveGroupIdForChat(chatId);
    return Boolean(gid && includeProjectBgByChat[gid]);
  }

  async function toggleChatProjectBackground(chatId: string): Promise<void> {
    if (!chatId) return;
    const next = !isChatProjectBackgroundEnabled(chatId);
    includeProjectBgByChat[chatId] = next;
    await saveState();
  }

  function isGroupContextShared(chatId: string): boolean {
    if (!chatId) return false;
    const scopeInfo = getChatScopeInfo(chatId);
    if (scopeInfo.isPrivate) {
      return Boolean(scopeInfo.isTopicChat && shareGroupContextByChat[chatId] === true);
    }
    if (typeof shareGroupContextByChat[chatId] === "boolean") {
      return shareGroupContextByChat[chatId];
    }
    const gid = resolveGroupIdForChat(chatId);
    return Boolean(gid && shareGroupContextByChat[gid] === true);
  }

  async function toggleChatGroupContext(chatId: string): Promise<void> {
    if (!chatId) return;
    const scopeInfo = getChatScopeInfo(chatId);
    if (scopeInfo.isPrivate && !scopeInfo.isTopicChat) return;
    const next = !isGroupContextShared(chatId);
    shareGroupContextByChat[chatId] = next;
    await saveState();
  }

  async function setGroupSystemPrompt(prompt: string, targetGroupId?: string): Promise<void> {
    const clean = prompt.trim();
    const gid = targetGroupId || group.value.id;
    if (clean) {
      chatSystemPrompts[gid] = clean;
    } else {
      delete chatSystemPrompts[gid];
    }
    for (const r of requirements.value) {
      if (r.groupId !== gid) continue;
      if (clean) {
        chatSystemPrompts[r.chatId] = clean;
      } else {
        delete chatSystemPrompts[r.chatId];
      }
    }
    await saveState();
  }

  async function toggleGroupProjectBackground(targetGroupId?: string): Promise<void> {
    const gid = targetGroupId || group.value.id;
    const next = !Boolean(includeProjectBgByChat[gid]);
    includeProjectBgByChat[gid] = next;
    for (const r of requirements.value) {
      if (r.groupId === gid) {
        includeProjectBgByChat[r.chatId] = next;
      }
    }
    await saveState();
  }

  async function toggleGroupShareContext(targetGroupId?: string): Promise<void> {
    const gid = targetGroupId || group.value.id;
    const next = shareGroupContextByChat[gid] !== true;
    shareGroupContextByChat[gid] = next;
    for (const r of requirements.value) {
      if (r.groupId === gid) {
        shareGroupContextByChat[r.chatId] = next;
      }
    }
    await saveState();
  }

  async function exportGroupProjectsToJson(targetGroupId?: string): Promise<void> {
    const gid = targetGroupId || group.value.id;
    if (activeProject.value && activeProject.value.groupId === gid) {
      await exportProjectToJson(activeProject.value.id);
      return;
    }
    const targetProj =
      projects.value.find((p) => p.groupId === gid && !p.archived) ||
      projects.value.find((p) => p.groupId === gid);
    if (!targetProj) {
      showToast(msgText("noProjectsToExportInThisGroup"));
      return;
    }
    await exportProjectToJson(targetProj.id);
  }

  async function toggleAutoCheckUpdates(): Promise<void> {
    autoCheckUpdates.value = !autoCheckUpdates.value;
    await saveState();
  }

  async function setMultiBotDispatchMode(mode: MultiBotDispatchMode): Promise<void> {
    if (multiBotDispatchMode.value === mode) return;
    multiBotDispatchMode.value = mode;
    await saveState();
  }

  async function toggleDmGroupFolded(): Promise<void> {
    dmGroupFolded.value = !dmGroupFolded.value;
    await saveState();
  }

  function isGroupFolded(groupId?: string): boolean {
    const gid = groupId || group.value.id;
    return Boolean(groupFoldedById[gid]);
  }

  async function toggleGroupFolded(groupId?: string): Promise<void> {
    const gid = groupId || group.value.id;
    groupFoldedById[gid] = !Boolean(groupFoldedById[gid]);
    await saveState();
  }

  async function setGroupFolded(folded: boolean, groupId?: string): Promise<void> {
    const gid = groupId || group.value.id;
    if (Boolean(groupFoldedById[gid]) === folded) return;
    groupFoldedById[gid] = folded;
    await saveState();
  }

  async function saveCustomPromptPreset(input: {
    id?: string;
    label: string;
    prompt: string;
  }): Promise<CustomPromptPreset | null> {
    const label = input.label.trim();
    const prompt = input.prompt.trim();
    if (!label || !prompt) return null;
    const now = new Date().toISOString();
    if (input.id) {
      const idx = customPromptPresets.value.findIndex((p) => p.id === input.id);
      if (idx >= 0) {
        const updated: CustomPromptPreset = { ...customPromptPresets.value[idx], label, prompt, updatedAt: now };
        customPromptPresets.value[idx] = updated;
        await saveState();
        return updated;
      }
    }
    const created: CustomPromptPreset = { id: createId("preset"), label, prompt, updatedAt: now };
    customPromptPresets.value.push(created);
    await saveState();
    return created;
  }

  async function deleteCustomPromptPreset(id: string): Promise<void> {
    customPromptPresets.value = customPromptPresets.value.filter((p) => p.id !== id);
    await saveState();
  }

  async function moveCustomPromptPreset(id: string, direction: "up" | "down"): Promise<void> {
    customPromptPresets.value = reorderById(customPromptPresets.value, id, direction);
    await saveState();
  }

  async function saveQuickSnippet(input: {
    id?: string;
    title: string;
    content: string;
  }): Promise<QuickSnippet | null> {
    const title = input.title.trim();
    const content = input.content.trim();
    if (!title || !content) return null;
    const now = new Date().toISOString();
    if (input.id) {
      const idx = quickSnippets.value.findIndex((s) => s.id === input.id);
      if (idx >= 0) {
        const updated: QuickSnippet = { ...quickSnippets.value[idx], title, content, updatedAt: now };
        quickSnippets.value[idx] = updated;
        await saveState();
        return updated;
      }
    }
    const created: QuickSnippet = { id: createId("snip"), title, content, updatedAt: now };
    quickSnippets.value.push(created);
    await saveState();
    return created;
  }

  async function deleteQuickSnippet(id: string): Promise<void> {
    quickSnippets.value = quickSnippets.value.filter((s) => s.id !== id);
    await saveState();
  }

  async function setCloseToTray(enabled: boolean): Promise<void> {
    closeToTray.value = enabled;
    await setCloseToTrayNative(enabled);
    await saveState();
  }

  async function setPreventSleep(enabled: boolean): Promise<boolean> {
    const target = Boolean(enabled);
    const prev = preventSleep.value;
    try {
      const applied = await setPreventSleepNative(target);
      preventSleep.value = Boolean(applied);
      await saveState();
      return true;
    } catch (err) {
      preventSleep.value = prev;
      showToast(err instanceof Error ? err.message : String(err), 4500);
      return false;
    }
  }

  async function setSkipLocalWriteConfirm(skip: boolean): Promise<void> {
    const next = Boolean(skip);
    if (skipLocalWriteConfirm.value === next) return;
    skipLocalWriteConfirm.value = next;
    await saveState();
  }

  async function setSkipCrossBotQuoteConfirm(skip: boolean): Promise<void> {
    const next = Boolean(skip);
    if (skipCrossBotQuoteConfirm.value === next) return;
    skipCrossBotQuoteConfirm.value = next;
    await saveState();
  }

  async function setGlobalShortcut(shortcut: string): Promise<boolean> {
    const clean = shortcut.trim();
    globalShortcutError.value = "";
    try {
      const applied = await setGlobalShortcutNative(clean || null);
      globalShortcut.value = applied || "";
      await saveState();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      globalShortcutError.value = msg;
      showToast(msg, 4500);
      return false;
    }
  }

  async function setCustomShortcut(id: string, shortcut: string): Promise<void> {
    const clean = shortcut.trim();
    const next = { ...customShortcuts.value };
    if (!clean || clean === DEFAULT_APP_SHORTCUTS[id]) {
      delete next[id];
    } else {
      next[id] = clean;
    }
    customShortcuts.value = next;
    await saveState();
  }

  async function resetAllShortcuts(): Promise<void> {
    customShortcuts.value = {};
    globalShortcutError.value = "";
    try {
      await setGlobalShortcutNative(null);
      globalShortcut.value = "";
    } catch {
      globalShortcut.value = "";
    }
    await saveState();
  }

  async function setAiTimeoutMinutes(minutes: number | null | undefined): Promise<void> {
    const next =
      minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes <= 0
        ? undefined
        : Math.min(120, Math.max(1, Math.round(minutes)));
    if (aiTimeoutMinutes.value === next) return;
    aiTimeoutMinutes.value = next;
    await saveState();
  }

  function prefillComposer(text: string): void {
    composerPrefillText.value = { text, seq: (composerPrefillText.value?.seq ?? 0) + 1 };
  }

  async function regenerateBotMessage(
    msgId: string,
    overrideBotId?: string,
    confirmedExternal = false,
  ): Promise<void> {
    const cid = activeChatId.value;
    if (!cid) return;
    const list = await getAuthoritativeChatMessages(cid);
    const idx = list.findIndex((m) => m.id === msgId && !m.deletedAt);
    if (idx < 0) return;
    const targetMsg = list[idx];
    if (targetMsg.senderType !== "bot") return;
    const botId = overrideBotId || targetMsg.botId;
    if (!botId) return;

    const dispatchCheck = validateChatDispatchTarget({
      botId,
      chatId: cid,
      bots: bots.value,
      groups: groups.value,
      requirements: requirements.value,
      projects: projects.value,
      isOnline: (id) => ensureRuntime(id).status === "online",
      requireApiBot: true,
    });
    if (!dispatchCheck.ok) {
      if (dispatchCheck.reason === "wrong_bot_kind") {
        showToast(msgText("onlyDirectOrAPIBotsSupportRegenerating"));
      } else if (dispatchCheck.reason === "not_member") {
        showToast(msgText("cannotRegenerateBecauseTheBotLeftThe"));
      } else if (
        dispatchCheck.reason === "chat_dead" ||
        dispatchCheck.reason === "invalid_topic_context"
      ) {
        showToast(msgText("cannotRegenerateBecauseTheTopicOrProject"));
      } else if (dispatchCheck.reason === "offline" && dispatchCheck.bot) {
        const rt = ensureRuntime(dispatchCheck.bot.id);
        showToast(rt.lastError || msgText("enableAndConfigureFirst", dispatchCheck.bot.name));
      } else {
        showToast(msgText("cannotRegenerateBecauseTheBotIsDisabled"));
      }
      return;
    }

    const bot = dispatchCheck.bot;
    if (!bot.api) return;

    const activeQueue = sequentialQueues.get(cid);
    if (
      isBotBusyInChat({
        botId: bot.id,
        chatId: cid,
        apiPendingKeys: apiPending,
        queuedBotIds: activeQueue?.botIds,
      })
    ) {
      showToast(msgText("isRespondingOrQueuedWaitOrStop", bot.name));
      return;
    }

    const triggerUserMsg = findRegenerateTriggerUserMessage(
      list,
      msgId,
      deletedMessageTombstones,
      overrideBotId,
    );
    if (!triggerUserMsg) {
      showToast(msgText("originalQuestionOrRecipientsUnknownSendThe"));
      return;
    }
    if (triggerUserMsg.excludeFromContext) {
      showToast(msgText("restoreTheOriginalQuestionToContextBefore"));
      return;
    }

    const buildCheck = validateOpenCodeBuildContext({
      bot,
      chatId: cid,
      requirements: requirements.value,
      projects: projects.value,
    });
    if (!buildCheck.ok) {
      showToast(
        msgText("requiresALinkedProjectFolderInBuild", bot.name),
        4500,
      );
      return;
    }
    if (buildCheck.needsLock) {
      const scopeEval = evaluateChannelWriteScope({
        bot,
        project: buildCheck.project,
        isTopicChat: true,
      });
      if (!scopeEval.ok && scopeEval.reason !== "missing_workdir") {
        const canSwitchReadOnly = Boolean(bot.api && isDirect(bot.api.provider));
        pendingPermissionBlock.value = {
          chatId: cid,
          projectId: buildCheck.project.id,
          botId: bot.id,
          botName: bot.name,
          reason: scopeEval.reason,
          approvedWriteDirs: scopeEval.approvedWriteDirs,
          actualChannelWriteDirs: scopeEval.actualChannelWriteDirs,
          reauthorizableWriteDirs: scopeEval.reauthorizableWriteDirs,
          canSwitchToReadOnly: canSwitchReadOnly,
          onSwitchReadOnly: canSwitchReadOnly
            ? async () => {
                await regenerateBotMessage(msgId, overrideBotId, confirmedExternal);
              }
            : undefined,
          onReauthorize: scopeEval.reauthorizableWriteDirs
            ? async () => {
                await regenerateBotMessage(msgId, overrideBotId, confirmedExternal);
              }
            : undefined,
        };
        return;
      }
    }

    const images = restorePromptImages(triggerUserMsg);
    if (!images || (images.length && isDirect(bot.api.provider) && bot.api.provider !== "codex")) {
      showToast(msgText("imageUnavailableOrUnsupportedUploadItAgain"));
      return;
    }

    const firstTimeRegen = !externalSendAckBotIds.value.includes(bot.id);
    const regenRequiresWriteConfirm = buildCheck.needsLock && !skipLocalWriteConfirm.value;
    if (!confirmedExternal && (regenRequiresWriteConfirm || firstTimeRegen)) {
      const cleanUserText = stripAttachmentTextBlocks(triggerUserMsg.text) || triggerUserMsg.text;
      if (!regenRequiresWriteConfirm && images.length === 0 && cleanUserText) {
        prefillComposer(
          dispatchCheck.isPrivate ? cleanUserText : `@${bot.api.handle} ${cleanUserText}`,
        );
        showToast(msgText("reviewTheQuestionInTheInputBox"), 4000);
        return;
      }
      const regenWriteDirs = regenRequiresWriteConfirm
        ? buildCheck.project.writeDirs && buildCheck.project.writeDirs.length > 0
          ? [...buildCheck.project.writeDirs]
          : buildCheck.project.workDir?.trim()
            ? [buildCheck.project.workDir.trim()]
            : []
        : [];
      const approvalId = createId("appr");
      const regenTaskId = createId("task");
      sharedApprovalGates.register(approvalId);
      pendingExternalSend.value = {
        approvalId,
        taskId: regenTaskId,
        ...(regenRequiresWriteConfirm
          ? { requiresWriteConfirm: true, writeDirs: regenWriteDirs }
          : {}),
        chatId: cid,
        isGroup: !dispatchCheck.isPrivate,
        rawText: cleanUserText,
        stagedFiles: [],
        forceLockOverride: false,
        bots: [bot],
        firstTimeBots: firstTimeRegen ? [bot] : [],
        customAction: {
          title: msgText("confirmRegenerationWithAnotherModel"),
          summaryText: msgText("sendTheOriginalQuestionToAgainVerify", images.length ? msgText("andImages", images.length) : "", bot.name),
          run: async () => {
            await regenerateBotMessage(msgId, overrideBotId, true);
          },
        },
      };
      return;
    }

    const switchingBot = Boolean(overrideBotId && overrideBotId !== targetMsg.botId);
    void runApiTurn(bot, cid, {
      cutoffMessageId: triggerUserMsg.id,
      allowCutoffTargetWithoutRecipient: switchingBot || targetMsg.regenerateRecipientId === bot.id,
      latestImages: images.length ? images : undefined,
      regenerateTargetMessageId: targetMsg.id,
    });
  }

  function resolveBotModelForChat(
    bot: BotConfig,
    chatId?: string,
    projectId?: string,
  ): ResolvedBotModel | null {
    if (!bot.api) return null;
    const req = chatId ? requirements.value.find((r) => r.chatId === chatId) : undefined;
    const resolvedProjectId = projectId ?? req?.projectId;
    return resolveEffectiveBotModel(
      { id: bot.id, api: bot.api },
      {
        chatId,
        projectId: resolvedProjectId,
        topicOverrides: topicModelOverrides,
        projectOverrides: projectModelOverrides,
        locale: uiLocale.value,
      },
    );
  }

  async function setProjectBotModel(
    projectId: string,
    botId: string,
    model: string | null,
  ): Promise<void> {
    if (!projectId || !botId) return;
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot?.api) return;
    const now = new Date().toISOString();
    if (model === null) {
      if (projectModelOverrides[projectId]) {
        delete projectModelOverrides[projectId][botId];
        if (Object.keys(projectModelOverrides[projectId]).length === 0) {
          delete projectModelOverrides[projectId];
        }
      }
      if (!projectModelOverrideMeta[projectId]) {
        projectModelOverrideMeta[projectId] = {};
      }
      projectModelOverrideMeta[projectId][botId] = { updatedAt: now, deleted: true };
    } else {
      const clean = isDirect(bot.api.provider) && isDirectModelDefault(model) ? "" : model.trim();
      if (!isDirect(bot.api.provider) && !clean) return;
      if (!projectModelOverrides[projectId]) {
        projectModelOverrides[projectId] = {};
      }
      projectModelOverrides[projectId][botId] = clean;
      if (!projectModelOverrideMeta[projectId]) {
        projectModelOverrideMeta[projectId] = {};
      }
      projectModelOverrideMeta[projectId][botId] = { updatedAt: now };
    }
    await saveState();
  }

  async function setTopicBotModel(
    chatId: string,
    botId: string,
    model: string | null,
  ): Promise<void> {
    if (!chatId || !botId) return;
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot?.api) return;
    const now = new Date().toISOString();
    if (model === null) {
      if (topicModelOverrides[chatId]) {
        delete topicModelOverrides[chatId][botId];
        if (Object.keys(topicModelOverrides[chatId]).length === 0) {
          delete topicModelOverrides[chatId];
        }
      }
      if (!topicModelOverrideMeta[chatId]) {
        topicModelOverrideMeta[chatId] = {};
      }
      topicModelOverrideMeta[chatId][botId] = { updatedAt: now, deleted: true };
    } else {
      const clean = isDirect(bot.api.provider) && isDirectModelDefault(model) ? "" : model.trim();
      if (!isDirect(bot.api.provider) && !clean) return;
      if (!topicModelOverrides[chatId]) {
        topicModelOverrides[chatId] = {};
      }
      topicModelOverrides[chatId][botId] = clean;
      if (!topicModelOverrideMeta[chatId]) {
        topicModelOverrideMeta[chatId] = {};
      }
      topicModelOverrideMeta[chatId][botId] = { updatedAt: now };
    }
    await saveState();
  }

  function resolveBotReasoningForChat(
    bot: BotConfig,
    chatId?: string,
  ): { effort: ReasoningEffort | undefined; source: "topic" | "bot" } {
    if (!bot.api) return { effort: undefined, source: "bot" };
    return resolveEffectiveReasoningEffort(
      { id: bot.id, api: bot.api },
      {
        chatId,
        topicEffortOverrides: topicReasoningOverrides,
      },
    );
  }

  async function setTopicBotReasoning(
    chatId: string,
    botId: string,
    effort: ReasoningEffort | null,
  ): Promise<void> {
    if (!chatId || !botId) return;
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot?.api) return;
    if (effort === null) {
      if (topicReasoningOverrides[chatId]) {
        delete topicReasoningOverrides[chatId][botId];
        if (Object.keys(topicReasoningOverrides[chatId]).length === 0) {
          delete topicReasoningOverrides[chatId];
        }
      }
    } else {
      if (!isValidReasoningEffort(effort)) return;
      if (!topicReasoningOverrides[chatId]) {
        topicReasoningOverrides[chatId] = {};
      }
      topicReasoningOverrides[chatId][botId] = effort;
    }
    await saveState();
  }

  async function updateBotReasoningEffort(
    botId: string,
    effort: ReasoningEffort | undefined,
  ): Promise<void> {
    const idx = bots.value.findIndex((b) => b.id === botId);
    if (idx < 0 || !bots.value[idx].api) return;
    const prev = bots.value[idx].api!;
    bots.value[idx] = {
      ...bots.value[idx],
      api: { ...prev, reasoningEffort: effort },
    };
    await saveState();
  }

  async function setDirectBotMode(
    botId: string,
    nextMode: "plan" | "build",
  ): Promise<boolean> {
    const idx = bots.value.findIndex((b) => b.id === botId);
    const currentApi = idx >= 0 ? bots.value[idx].api : undefined;
    if (!currentApi || !isDirect(currentApi.provider)) return false;
    if (nextMode === "build") {
      const hasBoundDir =
        activeTarget.value?.kind === "requirement" && Boolean(activeProject.value?.workDir?.trim());
      if (!hasBoundDir) {
        showToast(t("composer.opencodeBuildNeedWorkDir"), 3200);
        return false;
      }
    }
    bots.value[idx] = {
      ...bots.value[idx],
      api: { ...currentApi, directMode: nextMode },
    };
    await saveState();
    return true;
  }

  const setOpenCodeDirectMode = setDirectBotMode;

  async function updateBotCachedModels(botId: string, cachedModels: string[]): Promise<void> {
    const idx = bots.value.findIndex((b) => b.id === botId);
    if (idx < 0 || !bots.value[idx].api) return;
    const prev = bots.value[idx].api!;
    bots.value[idx] = {
      ...bots.value[idx],
      api: { ...prev, cachedModels: [...cachedModels] },
    };
    await saveState();
  }

  function requestOpenTopicModelPicker(): void {
    modelPickerTriggerSeq.value += 1;
  }

  async function updateBotModel(botId: string, model: string, cachedModels?: string[]): Promise<void> {
    const idx = bots.value.findIndex((b) => b.id === botId);
    if (idx < 0 || !bots.value[idx].api) return;
    const prev = bots.value[idx].api!;
    const cleanModel = isDirect(prev.provider) && isDirectModelDefault(model) ? "" : model.trim();
    if (!isDirect(prev.provider) && !cleanModel) return;
    const nextApi: ApiProfile = {
      ...prev,
      model: cleanModel,
      ...(cachedModels ? { cachedModels } : {}),
    };
    bots.value[idx] = { ...bots.value[idx], api: nextApi };
    await saveState();
    void checkApiBot(bots.value[idx]);
  }

  async function deleteBot(botId: string): Promise<void> {
    const targetBot = bots.value.find((b) => b.id === botId);
    evictBotFromSequentialQueues(botId);
    for (const key of Array.from(pendingLocalTriggerIds.keys())) {
      if (key.startsWith(`${botId}:`)) {
        pendingLocalTriggerIds.delete(key);
      }
    }
    for (const [pKey, p] of Object.entries(progressByKey)) {
      if (p.botId === botId) {
        stopApiTurn(botId, p.chatId, true);
        delete progressByKey[pKey];
      }
    }
    for (const cid of writeLockCoordinator.clearBotAcrossAllChats(botId)) {
      void maybeReleaseProjectLock(cid);
    }
    if (
      targetBot?.api?.secretId &&
      !isSharedSecretReferenced(targetBot.api.secretId, engineProviders.value, bots.value, { botId })
    ) {
      void deleteApiSecret(targetBot.api.secretId).catch(() => {});
    }
    if (targetBot?.tokenSecretId) {
      void deleteApiSecret(targetBot.tokenSecretId).catch(() => {});
    }
    externalSendAckBotIds.value = externalSendAckBotIds.value.filter((id) => id !== botId);
    for (const map of Object.values(projectModelOverrides)) {
      delete map[botId];
    }
    for (const map of Object.values(topicModelOverrides)) {
      delete map[botId];
    }
    for (const map of Object.values(topicReasoningOverrides)) {
      delete map[botId];
    }
    delete botRuntime[botId];
    bots.value = bots.value.filter((b) => b.id !== botId);
    const remainingIds = new Set<string>(bots.value.map((b) => b.id));
    groups.value = pruneGroupBotIds(groups.value, remainingIds, botId);
    if (projectScope.value === dmChatId(botId)) {
      activeTarget.value = null;
    }
    await saveState();
  }

  // --- Multi-Group settings ---
  async function createGroup(name: string, botIds: string[]): Promise<DefaultGroupConfig | null> {
    const cleanName = name.trim();
    if (!cleanName) return null;
    const newGrp: DefaultGroupConfig = {
      id: createId("grp"),
      name: cleanName,
      botIds: [...botIds],
      mode: "mention",
      maxTurns: 4,
      createdAt: new Date().toISOString(),
    };
    groups.value.push(newGrp);
    groupFoldedById[newGrp.id] = false;
    activeGroupScope.value = newGrp.id;
    await saveState();
    return newGrp;
  }

  async function updateGroupSettings(
    patch: { name?: string; botIds: string[] },
    groupId?: string,
  ): Promise<void> {
    const gid = groupId || group.value.id;
    const idx = groups.value.findIndex((g) => g.id === gid);
    if (idx < 0) return;
    const current = groups.value[idx];
    const validIds = new Set(bots.value.map((b) => b.id));
    const nextBotIds = patch.botIds.filter((id) => validIds.has(id));
    const removedBotIds = computeRemovedGroupBotIds(current.botIds, nextBotIds);
    const cleanName = patch.name?.trim();
    groups.value[idx] = {
      ...current,
      ...(cleanName ? { name: cleanName } : {}),
      botIds: nextBotIds,
    };
    for (const removedId of removedBotIds) {
      evictBotFromSequentialQueues(removedId, gid);
    }
    await saveState();
  }

  async function deleteGroup(groupId: string): Promise<boolean> {
    if (groups.value.length <= 1) {
      showToast(msgText("keepAtLeastOneGroup"));
      return false;
    }
    const target = groups.value.find((g) => g.id === groupId);
    if (!target) return false;
    const remaining = groups.value.filter((g) => g.id !== groupId);
    const fallbackGroup = remaining[0];
    const fallbackGroupId = fallbackGroup?.id ?? "default";
    const migratedReqsBefore = requirements.value.filter((r) => r.groupId === groupId);
    const removedBotIds = computeRemovedGroupBotIds(target.botIds, fallbackGroup?.botIds ?? []);

    for (const removedId of removedBotIds) {
      for (const r of migratedReqsBefore) {
        evictBotFromChatQueue(removedId, r.chatId);
        stopApiTurn(removedId, r.chatId, true);
      }
    }

    projects.value = projects.value.map((p) =>
      p.groupId === groupId ? { ...p, groupId: fallbackGroupId } : p,
    );
    requirements.value = requirements.value.map((r) =>
      r.groupId === groupId ? { ...r, groupId: fallbackGroupId } : r,
    );
    activeTarget.value = migrateActiveTargetOnGroupDelete(
      activeTarget.value,
      groupId,
      fallbackGroupId,
    );
    groups.value = remaining;
    delete groupFoldedById[groupId];
    delete chatSystemPrompts[groupId];
    delete includeProjectBgByChat[groupId];
    delete shareGroupContextByChat[groupId];
    delete peerReplyPolicyByChat[groupId];
    if (activeGroupScope.value === groupId) {
      activeGroupScope.value = fallbackGroupId;
    }
    await saveState();
    return true;
  }

  // --- Project CRUD ---
  async function saveProject(input: {
    id?: string;
    name: string;
    icon?: string;
    workDir: string;
    background: string;
    writeDirs: string[];
    archived?: boolean;
  }): Promise<ProjectItem> {
    const now = new Date().toISOString();
    let saved: ProjectItem;
    if (input.id) {
      const idx = projects.value.findIndex((p) => p.id === input.id);
      if (idx < 0) throw new Error("Project not found");
      const nextWorkDir = input.workDir.trim();
      const nextHint = extractRepoHint(nextWorkDir) || projects.value[idx].repoHint;
      saved = {
        ...projects.value[idx],
        name: input.name.trim(),
        icon: (input.icon ?? projects.value[idx].icon ?? "📁").trim() || "📁",
        workDir: nextWorkDir,
        ...(nextHint ? { repoHint: nextHint } : {}),
        background: input.background.trim(),
        writeDirs: input.writeDirs.map((d) => d.trim()).filter(Boolean),
        archived: input.archived ?? projects.value[idx].archived,
        updatedAt: now,
      };
      projects.value[idx] = saved;
    } else {
      const nextWorkDir = input.workDir.trim();
      const nextHint = extractRepoHint(nextWorkDir);
      saved = {
        id: createId("proj"),
        groupId: projectScope.value,
        name: input.name.trim(),
        icon: (input.icon || "📁").trim() || "📁",
        workDir: nextWorkDir,
        ...(nextHint ? { repoHint: nextHint } : {}),
        background: input.background.trim(),
        writeDirs: input.writeDirs.map((d) => d.trim()).filter(Boolean),
        archived: false,
        createdAt: now,
        updatedAt: now,
      };
      projects.value.push(saved);
      if (!saved.groupId.startsWith("dm:")) {
        groupFoldedById[saved.groupId] = false;
      }
      // Create an initial topic automatically for convenience
      const initialReq = await createRequirement(saved.id, msgText("defaultTopic"), "💬");
      await selectRequirement(initialReq.id);
    }
    localProjectPaths[saved.id] = {
      workDir: saved.workDir,
      writeDirs: [...(saved.writeDirs || [])],
    };
    delete deletedProjectTombstones[saved.id];
    await saveState();
    scheduleSyncPush();

    // Sync updated project context to all requirements of this project
    const reqs = requirements.value.filter((r) => r.projectId === saved.id);
    for (const r of reqs) {
      void syncRequirementContext(r.id);
    }
    return saved;
  }

  const moveProjectModalTarget = ref<ProjectItem | null>(null);

  function openMoveProjectModal(project: ProjectItem): void {
    moveProjectModalTarget.value = project;
  }

  function closeMoveProjectModal(): void {
    moveProjectModalTarget.value = null;
  }

  function getScopeProjectNames(scope: string, excludeProjectId?: string): string[] {
    return projects.value
      .filter((p) => !p.deletedAt && p.groupId === scope && p.id !== excludeProjectId)
      .map((p) => p.name);
  }

  function isProjectBusyForMove(projectId: string): boolean {
    if (!projectId) return false;
    if (projectLocks[projectId]) return true;
    const projReqs = requirements.value.filter((r) => r.projectId === projectId && !r.deletedAt);
    const chatIdSet = new Set(projReqs.map((r) => r.chatId));
    if (chatIdSet.size === 0) return false;
    for (const cid of chatIdSet) {
      if (sequentialQueues.has(cid) || meetingReportPending[cid] || quickJudgePending[cid]) {
        return true;
      }
    }
    if (Object.values(progressByKey).some((p) => chatIdSet.has(p.chatId))) return true;
    if (
      Array.from(apiPending.keys()).some((k) => {
        const sepIdx = k.indexOf(":");
        return sepIdx >= 0 && chatIdSet.has(k.slice(sepIdx + 1));
      })
    ) {
      return true;
    }
    if (pendingExternalSend.value && chatIdSet.has(pendingExternalSend.value.chatId)) {
      return true;
    }
    if (
      pendingPeerReviewStage1.value &&
      chatIdSet.has(pendingPeerReviewStage1.value.request.chatId)
    ) {
      return true;
    }
    return false;
  }

  async function moveProjectToScope(params: {
    projectId: string;
    targetScope: string;
    newName?: string;
    shareHistory?: boolean;
    resetReadOnly?: boolean;
  }): Promise<{
    ok: boolean;
    reason?:
      | "project_not_found"
      | "same_scope"
      | "target_invalid"
      | "project_busy"
      | "name_conflict"
      | "empty_name";
    project?: ProjectItem;
    suggestedName?: string;
  }> {
    const idx = projects.value.findIndex((p) => p.id === params.projectId && !p.deletedAt);
    if (idx < 0) {
      return { ok: false, reason: "project_not_found" };
    }
    const proj = projects.value[idx];
    const prevScope = proj.groupId;
    const targetScope = (params.targetScope || "").trim();
    if (!targetScope) {
      return { ok: false, reason: "target_invalid" };
    }
    if (targetScope === prevScope) {
      return { ok: false, reason: "same_scope" };
    }

    const targetIsPrivate = targetScope.startsWith("dm:");
    let targetBotIdx = -1;
    let targetGroup: DefaultGroupConfig | undefined;
    if (targetIsPrivate) {
      const targetBotId = targetScope.slice("dm:".length);
      targetBotIdx = bots.value.findIndex((b) => b.id === targetBotId && b.enabled !== false);
      if (targetBotIdx < 0) {
        return { ok: false, reason: "target_invalid" };
      }
    } else {
      targetGroup = groups.value.find((g) => g.id === targetScope);
      if (!targetGroup) {
        return { ok: false, reason: "target_invalid" };
      }
    }

    if (isProjectBusyForMove(proj.id)) {
      return { ok: false, reason: "project_busy" };
    }

    const desiredName = (params.newName !== undefined ? params.newName : proj.name).trim();
    if (!desiredName) {
      return { ok: false, reason: "empty_name" };
    }
    const existingNames = getScopeProjectNames(targetScope, proj.id);
    if (hasProjectNameConflict(desiredName, existingNames)) {
      const { suggestedName } = suggestMovedProjectName(desiredName, existingNames);
      return { ok: false, reason: "name_conflict", suggestedName };
    }

    const now = new Date().toISOString();
    if (targetIsPrivate && targetBotIdx >= 0) {
      if (bots.value[targetBotIdx].inSidebar === false) {
        bots.value[targetBotIdx] = {
          ...bots.value[targetBotIdx],
          inSidebar: true,
        };
      }
      if (dmGroupFolded.value) {
        dmGroupFolded.value = false;
      }
    } else if (!targetIsPrivate) {
      groupFoldedById[targetScope] = false;
      activeGroupScope.value = targetScope;
    }

    const nextWriteDirs = params.resetReadOnly ? [] : [...(proj.writeDirs || [])];
    const updatedProj: ProjectItem = {
      ...proj,
      groupId: targetScope,
      name: desiredName,
      writeDirs: nextWriteDirs,
      updatedAt: now,
    };
    projects.value[idx] = updatedProj;
    if (localProjectPaths[proj.id] || updatedProj.workDir) {
      localProjectPaths[proj.id] = {
        workDir: updatedProj.workDir,
        writeDirs: [...nextWriteDirs],
      };
    }

    const movedReqs: RequirementItem[] = [];
    requirements.value = requirements.value.map((r) => {
      if (r.projectId !== proj.id) return r;
      const nextReq: RequirementItem = {
        ...r,
        groupId: targetScope,
        updatedAt: now,
      };
      movedReqs.push(nextReq);
      return nextReq;
    });

    const enableHistoryRelay = params.shareHistory !== false;
    for (const r of movedReqs) {
      if (enableHistoryRelay) {
        shareGroupContextByChat[r.chatId] = true;
      } else if (targetIsPrivate) {
        delete shareGroupContextByChat[r.chatId];
      } else {
        shareGroupContextByChat[r.chatId] = false;
      }
    }

    const allowedTargetBotIds = targetIsPrivate
      ? new Set([targetScope.slice("dm:".length)])
      : new Set(targetGroup?.botIds ?? []);
    if (projectModelOverrides[proj.id]) {
      for (const bid of Object.keys(projectModelOverrides[proj.id])) {
        if (!allowedTargetBotIds.has(bid)) {
          delete projectModelOverrides[proj.id][bid];
        }
      }
      if (Object.keys(projectModelOverrides[proj.id]).length === 0) {
        delete projectModelOverrides[proj.id];
      }
    }
    for (const r of movedReqs) {
      if (topicModelOverrides[r.chatId]) {
        for (const bid of Object.keys(topicModelOverrides[r.chatId])) {
          if (!allowedTargetBotIds.has(bid)) {
            delete topicModelOverrides[r.chatId][bid];
          }
        }
        if (Object.keys(topicModelOverrides[r.chatId]).length === 0) {
          delete topicModelOverrides[r.chatId];
        }
      }
      if (topicReasoningOverrides[r.chatId]) {
        for (const bid of Object.keys(topicReasoningOverrides[r.chatId])) {
          if (!allowedTargetBotIds.has(bid)) {
            delete topicReasoningOverrides[r.chatId][bid];
          }
        }
        if (Object.keys(topicReasoningOverrides[r.chatId]).length === 0) {
          delete topicReasoningOverrides[r.chatId];
        }
      }
    }

    const prevOwnerBotId = prevScope.startsWith("dm:") ? prevScope.slice("dm:".length) : null;
    const nextOwnerBotId = targetIsPrivate ? targetScope.slice("dm:".length) : null;
    if (prevOwnerBotId) {
      projectMemories.value = projectMemories.value.map((mem) => {
        if (
          mem.projectId !== proj.id ||
          mem.deletedAt ||
          !Array.isArray(mem.allowedBotIds) ||
          mem.allowedBotIds.length !== 1 ||
          mem.allowedBotIds[0] !== prevOwnerBotId
        ) {
          return mem;
        }
        return {
          ...mem,
          allowedBotIds: nextOwnerBotId ? [nextOwnerBotId] : undefined,
          updatedAt: now,
        };
      });
    }

    const firstAliveReq = movedReqs.find((r) => !r.deletedAt);
    if (
      activeTarget.value?.kind === "requirement" &&
      activeTarget.value.projectId === proj.id
    ) {
      activeTarget.value = {
        ...activeTarget.value,
        groupId: targetScope,
      };
    } else if (firstAliveReq) {
      await selectRequirement(firstAliveReq.id);
    } else {
      await selectProjectHome(targetScope);
    }

    await saveState();
    scheduleSyncPush();

    for (const r of movedReqs) {
      void syncRequirementContext(r.id);
    }

    return { ok: true, project: updatedProj };
  }

  async function updateProjectIcon(projectId: string, icon: string): Promise<void> {
    const proj = projects.value.find((p) => p.id === projectId);
    if (!proj) return;
    proj.icon = icon.trim() || "📁";
    proj.updatedAt = new Date().toISOString();
    await saveState();
    scheduleSyncPush();
  }

  async function toggleProjectArchive(projectId: string): Promise<void> {
    const proj = projects.value.find((p) => p.id === projectId);
    if (!proj) return;
    proj.archived = !proj.archived;
    proj.updatedAt = new Date().toISOString();
    if (
      proj.archived &&
      activeTarget.value?.kind === "requirement" &&
      activeTarget.value.projectId === projectId
    ) {
      await selectProjectHome(proj.groupId);
    }
    await saveState();
    scheduleSyncPush();
  }

  function makeExportFileName(prefix: string, label: string): string {
    const safeSlug =
      label
        .trim()
        .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "-")
        .replace(/\s+/g, "-")
        .slice(0, 48) || "item";
    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    return `${prefix}-${safeSlug}-${dateTag}.json`;
  }

  async function exportProjectToJson(
    projectId: string,
    opts?: {
      confirmedPartial?: boolean;
      onAfterFirstBatchForTests?: () => Promise<void> | void;
    },
  ): Promise<string | null> {
    const proj = projects.value.find((p) => p.id === projectId);
    if (!proj) return null;
    try {
      const projReqs = requirements.value
        .filter((r) => r.projectId === projectId)
        .map((r) => ({ ...r }));
      const expectedChatIds = projReqs.map((r) => r.chatId);
      const snap = await captureConsistentExportTopics(expectedChatIds, {
        onAfterFirstBatchForTests: opts?.onAfterFirstBatchForTests,
      });
      const auditEntries: TopicSnapshotAuditEntry[] = [];
      for (const req of projReqs) {
        const ts = snap.topicsByChat[req.chatId];
        if (!ts) continue;
        auditEntries.push({
          topic: req,
          manifest: ts.manifest,
          messages: ts.messages,
          degradedRecords: ts.degradedRecords,
          trustedLiveMessages: isChatWindowComplete(req.chatId)
            ? messagesByChat[req.chatId]
            : undefined,
        });
      }
      const recon = reconcileExportSnapshots(auditEntries, {
        expectedTopicChatIds: expectedChatIds,
      });
      if (recon.status === "failed") {
        showToast(
          msgText("exportSnapshotVerificationFailed", recon.failureReason || "integrity_mismatch"),
          5000,
        );
        return null;
      }

      const projectSnapshot: ProjectItem = { ...proj };
      const projModelOverridesSnap = projectModelOverrides[proj.id]
        ? { ...projectModelOverrides[proj.id] }
        : undefined;
      const topicModelOverridesSnap: Record<string, Record<string, string>> = {};
      for (const [k, v] of Object.entries(topicModelOverrides)) {
        if (v) topicModelOverridesSnap[k] = { ...v };
      }
      const sysPromptsSnap = { ...chatSystemPrompts };
      const bgSnap = { ...includeProjectBgByChat };
      const shareSnap = { ...shareGroupContextByChat };

      const writeProjectJson = async (isPartial: boolean): Promise<string | null> => {
        const { handleByBotId } = buildBotHandleLookup(bots.value, botRuntime);
        const bundle = buildProjectExportV2({
          project: projectSnapshot,
          projectMemories: projectMemories.value.filter(
            (m) => m.projectId === projectSnapshot.id && !m.deletedAt,
          ),
          topics: projReqs,
          messagesByChat: recon.messagesByChat,
          handleByBotId,
          projectModelOverrides: projModelOverridesSnap,
          topicModelOverridesByChat: topicModelOverridesSnap,
          chatSystemPrompts: sysPromptsSnap,
          includeProjectBgByChat: bgSnap,
          shareGroupContextByChat: shareSnap,
          exportedAt: snap.snapshotCreatedAt,
          integrity: isPartial ? recon.summary : undefined,
        });

        const defaultName = makeExportFileName(
          isPartial ? "moonstone-project-partial" : "moonstone-project",
          projectSnapshot.name,
        );
        const savedPath = await exportJsonDocument(
          defaultName,
          serializeTransferBundle(bundle),
          msgText("exportProjectAsJSONV2"),
        );
        if (savedPath) {
          if (isPartial) {
            showToast(
              msgText(
                "partialExportSavedSummary",
                savedPath,
                recon.summary.normalCount,
                recon.summary.degradedCount,
              ),
              4800,
            );
          } else {
            showToast(msgText("exportedAsJSON", projectSnapshot.name, savedPath), 4200);
          }
        }
        return savedPath;
      };

      if (recon.status === "partial_confirm_required" && !opts?.confirmedPartial) {
        pendingPartialExport.value = {
          format: "project_json",
          title: projectSnapshot.name,
          summary: recon.summary,
          onConfirm: () => writeProjectJson(true),
        };
        return null;
      }
      return await writeProjectJson(recon.status === "partial_confirm_required");
    } catch (err) {
      showToast(msgText("exportFailed", err instanceof Error ? err.message : msgText("couldNotWriteJSON")));
      return null;
    }
  }

  async function exportTopicToJson(
    requirementId: string,
    opts?: {
      confirmedPartial?: boolean;
      onAfterFirstBatchForTests?: () => Promise<void> | void;
    },
  ): Promise<string | null> {
    const req = requirements.value.find((r) => r.id === requirementId);
    if (!req) return null;
    const topicSnapshot: RequirementItem = { ...req };
    try {
      const snap = await captureConsistentExportTopics([topicSnapshot.chatId], {
        onAfterFirstBatchForTests: opts?.onAfterFirstBatchForTests,
      });
      const ts = snap.topicsByChat[topicSnapshot.chatId];
      if (!ts) {
        showToast(msgText("exportSnapshotVerificationFailed", "missing_topic_snapshot"));
        return null;
      }
      const recon = reconcileExportSnapshots(
        [
          {
            topic: topicSnapshot,
            manifest: ts.manifest,
            messages: ts.messages,
            degradedRecords: ts.degradedRecords,
            trustedLiveMessages: isChatWindowComplete(topicSnapshot.chatId)
              ? messagesByChat[topicSnapshot.chatId]
              : undefined,
          },
        ],
        {
          expectedTopicChatIds: [topicSnapshot.chatId],
        },
      );
      if (recon.status === "failed") {
        showToast(
          msgText("exportSnapshotVerificationFailed", recon.failureReason || "integrity_mismatch"),
          5000,
        );
        return null;
      }

      const writeTopicJson = async (isPartial: boolean): Promise<string | null> => {
        const { handleByBotId } = buildBotHandleLookup(bots.value, botRuntime);
        const bundle = buildTopicExportV1({
          topic: topicSnapshot,
          messages: recon.messagesByChat[topicSnapshot.chatId] || [],
          handleByBotId,
          exportedAt: snap.snapshotCreatedAt,
          integrity: isPartial ? recon.summary : undefined,
        });
        const defaultName = makeExportFileName(
          isPartial ? "moonstone-topic-partial" : "moonstone-topic",
          topicSnapshot.title,
        );
        const savedPath = await exportJsonDocument(
          defaultName,
          serializeTransferBundle(bundle),
          msgText("exportTopicAsJSON"),
        );
        if (savedPath) {
          if (isPartial) {
            showToast(
              msgText(
                "partialExportSavedSummary",
                savedPath,
                recon.summary.normalCount,
                recon.summary.degradedCount,
              ),
              4800,
            );
          } else {
            showToast(msgText("exportedTopicAsJSON", topicSnapshot.title, savedPath), 4200);
          }
        }
        return savedPath;
      };

      if (recon.status === "partial_confirm_required" && !opts?.confirmedPartial) {
        pendingPartialExport.value = {
          format: "topic_json",
          title: topicSnapshot.title,
          summary: recon.summary,
          onConfirm: () => writeTopicJson(true),
        };
        return null;
      }
      return await writeTopicJson(recon.status === "partial_confirm_required");
    } catch (err) {
      showToast(msgText("topicExportFailed", err instanceof Error ? err.message : msgText("couldNotWriteJSON")));
      return null;
    }
  }

  async function importTopicFromJson(targetProjectId: string, rawJson?: string): Promise<void> {
    const proj = projects.value.find((p) => p.id === targetProjectId);
    if (!proj) {
      showToast(msgText("projectNotFound"));
      return;
    }
    try {
      let jsonText = rawJson;
      if (jsonText === undefined) {
        const picked = await pickAndReadJsonDocument(msgText("importTopicJson"));
        if (!picked) return;
        jsonText = picked.content;
      }
      const parsed = parseTransferBundle(jsonText);
      if (parsed.kind !== "topic") {
        showToast(msgText("thisFileContainsAProjectUseImport"), 4200);
        return;
      }

      const now = new Date().toISOString();
      const existingTitles = requirements.value
        .filter((r) => r.projectId === proj.id)
        .map((r) => r.title);
      const reqId = createId("req");
      const chatId = requirementChatId(proj.groupId, proj.id, reqId);
      const cleanForkOrigin = sanitizeTopicForkOrigin(parsed.topic.forkOrigin);
      const newReq: RequirementItem = {
        id: reqId,
        projectId: proj.id,
        groupId: proj.groupId,
        title: dedupeTitle(parsed.topic.title, existingTitles),
        icon: parsed.topic.icon || "💬",
        status: parsed.topic.status || "active",
        chatId,
        ...(cleanForkOrigin ? { forkOrigin: cleanForkOrigin } : {}),
        createdAt: parsed.topic.createdAt || now,
        updatedAt: now,
      };

      const { messages: materialized, matchedHandles } = materializeImportedMessages({
        messages: parsed.messages,
        newChatId: chatId,
        makeId: createId,
        bots: bots.value,
        runtime: botRuntime,
      });

      for (const msg of materialized) {
        await persistMessage(msg);
      }
      messagesByChat[chatId] = materialized;
      requirements.value.push(newReq);

      if (!proj.groupId.startsWith("dm:")) {
        groupFoldedById[proj.groupId] = false;
      }
      await saveState();
      await selectRequirement(newReq.id);

      const handleNote =
        matchedHandles.length > 0 ? msgText("matchedBots", matchedHandles.length) : "";
      showToast(
        msgText("importedTopicMessages", newReq.title, materialized.length, handleNote),
        4500,
      );
    } catch (err) {
      showToast(msgText("topicImportFailed", err instanceof Error ? err.message : msgText("invalidFormat")), 4800);
    }
  }

  async function importProjectBundle(
    parsed: ParsedProjectImport,
    opts?: {
      scope?: string;
      projectName?: string;
      workDir?: string;
      allowWrite?: boolean;
    },
  ): Promise<ProjectItem> {
    const now = new Date().toISOString();
    const targetScope = opts?.scope || projectScope.value;
    const existingNames = projects.value
      .filter((p) => p.groupId === targetScope)
      .map((p) => p.name);
    const chosenName = opts?.projectName?.trim()
      ? opts.projectName.trim()
      : dedupeProjectName(parsed.project.name, existingNames);

    const cleanWorkDir = (opts?.workDir || "").trim();
    const repoHint =
      (parsed.project.repoHint || "").trim() || (cleanWorkDir ? extractRepoHint(cleanWorkDir) : "");

    const projId = createId("proj");
    const newProj: ProjectItem = {
      id: projId,
      groupId: targetScope,
      name: chosenName,
      icon: parsed.project.icon || "📁",
      workDir: cleanWorkDir,
      ...(repoHint ? { repoHint } : {}),
      background: parsed.project.background || "",
      writeDirs: cleanWorkDir && opts?.allowWrite ? [cleanWorkDir] : [],
      archived: Boolean(parsed.project.archived),
      createdAt: parsed.project.createdAt || now,
      updatedAt: now,
    };
    projects.value.push(newProj);

    const mappedProjModels = remapModelOverridesToLocalBots(
      parsed.settings.projectModelOverrides,
      bots.value,
      botRuntime,
    );
    if (Object.keys(mappedProjModels).length > 0) {
      projectModelOverrides[projId] = mappedProjModels;
    }

    const matchedHandleSet = new Set<string>();
    const createdReqIds: string[] = [];
    const createdReqsWithRawOrigin: Array<{
      req: RequirementItem;
      rawOrigin: ReturnType<typeof sanitizeTopicForkOrigin>;
    }> = [];
    const seenTopicTitles: string[] = [];
    const importedReqIdRemap = new Map<string, string>();
    const importedChatIdRemap = new Map<string, string>();
    const importedMsgIdRemap = new Map<string, string>();
    let totalImportedMessages = 0;

    for (const entry of parsed.topics) {
      const reqId = createId("req");
      const chatId = requirementChatId(targetScope, projId, reqId);
      if (entry.topic.id) {
        importedReqIdRemap.set(entry.topic.id, reqId);
      }
      if (entry.topic.chatId) {
        importedChatIdRemap.set(entry.topic.chatId, chatId);
      }
      const title = dedupeTitle(entry.topic.title, seenTopicTitles);
      seenTopicTitles.push(title);

      const rawOrigin = sanitizeTopicForkOrigin(entry.topic.forkOrigin);
      const newReq: RequirementItem = {
        id: reqId,
        projectId: projId,
        groupId: targetScope,
        title,
        icon: entry.topic.icon || "💬",
        status: entry.topic.status || "active",
        chatId,
        ...(rawOrigin ? { forkOrigin: rawOrigin } : {}),
        createdAt: entry.topic.createdAt || now,
        updatedAt: entry.topic.updatedAt || now,
      };
      requirements.value.push(newReq);
      createdReqIds.push(reqId);
      if (rawOrigin) {
        createdReqsWithRawOrigin.push({ req: newReq, rawOrigin });
      }

      if (entry.settings?.systemPrompt?.trim()) {
        chatSystemPrompts[chatId] = entry.settings.systemPrompt.trim();
      }
      if (typeof entry.settings?.includeProjectBg === "boolean") {
        includeProjectBgByChat[chatId] = entry.settings.includeProjectBg;
      }
      if (typeof entry.settings?.shareGroupContext === "boolean") {
        shareGroupContextByChat[chatId] = entry.settings.shareGroupContext;
      }
      const mappedTopicModels = remapModelOverridesToLocalBots(
        entry.settings?.modelOverrides,
        bots.value,
        botRuntime,
      );
      if (Object.keys(mappedTopicModels).length > 0) {
        topicModelOverrides[chatId] = mappedTopicModels;
      }

      const { messages: materialized, matchedHandles } = materializeImportedMessages({
        messages: entry.messages,
        newChatId: chatId,
        makeId: createId,
        bots: bots.value,
        runtime: botRuntime,
      });
      for (let i = 0; i < entry.messages.length && i < materialized.length; i += 1) {
        const oldMid = entry.messages[i]?.id;
        if (oldMid) importedMsgIdRemap.set(oldMid, materialized[i].id);
      }
      for (const h of matchedHandles) matchedHandleSet.add(h);
      for (const msg of materialized) {
        await persistMessage(msg);
      }
      messagesByChat[chatId] = materialized;
      totalImportedMessages += materialized.length;
    }

    for (const { req, rawOrigin } of createdReqsWithRawOrigin) {
      if (!rawOrigin) continue;
      const mappedParentReqId = rawOrigin.parentRequirementId
        ? importedReqIdRemap.get(rawOrigin.parentRequirementId)
        : undefined;
      const mappedParentChatId = rawOrigin.parentChatId
        ? importedChatIdRemap.get(rawOrigin.parentChatId)
        : undefined;
      if (mappedParentReqId || mappedParentChatId) {
        const parentReq = requirements.value.find(
          (r) =>
            r.projectId === projId &&
            (r.id === mappedParentReqId || (mappedParentChatId && r.chatId === mappedParentChatId)),
        );
        req.forkOrigin = {
          ...rawOrigin,
          parentRequirementId: parentReq?.id || mappedParentReqId || rawOrigin.parentRequirementId,
          parentChatId: parentReq?.chatId || mappedParentChatId || rawOrigin.parentChatId,
          parentTopicTitle: parentReq?.title || rawOrigin.parentTopicTitle,
          forkPointMessageId:
            importedMsgIdRemap.get(rawOrigin.forkPointMessageId) || rawOrigin.forkPointMessageId,
        };
      }
      // If parent topic was absent from bundle, preserve original IDs unmapped so R-06 flags broken link (never title-matching).
    }

    if (!targetScope.startsWith("dm:")) {
      groupFoldedById[targetScope] = false;
    }
    if (Array.isArray(parsed.projectMemories) && parsed.projectMemories.length > 0) {
      const memIdRemap = new Map<string, string>();
      for (const m of parsed.projectMemories) {
        memIdRemap.set(m.id, createId("mem"));
      }
      for (const m of parsed.projectMemories) {
        const newId = memIdRemap.get(m.id)!;
        const remappedSource: ProjectMemorySourceRef | null = m.source
          ? {
              ...m.source,
              ...(m.source.chatId
                ? { chatId: importedChatIdRemap.get(m.source.chatId) ?? m.source.chatId }
                : {}),
              ...(m.source.messageId
                ? { messageId: importedMsgIdRemap.get(m.source.messageId) ?? m.source.messageId }
                : {}),
              originBotIds: undefined,
            }
          : null;
        projectMemories.value.push({
          ...m,
          id: newId,
          projectId: projId,
          supersedesId: m.supersedesId ? (memIdRemap.get(m.supersedesId) ?? null) : null,
          supersededById: m.supersededById ? (memIdRemap.get(m.supersededById) ?? null) : null,
          source: remappedSource,
        });
      }
    }
    await saveState();

    if (createdReqIds.length > 0) {
      await selectRequirement(createdReqIds[0]);
    } else {
      await selectProjectHome(targetScope);
    }
    if (cleanWorkDir) {
      void refreshExtensions(cleanWorkDir);
    }

    const dirTip = cleanWorkDir
      ? ""
      : repoHint
        ? msgText("linkAFolderInTheSidebarOriginal", repoHint)
        : msgText("linkAFolderInTheSidebarOr");
    const handleTip =
      matchedHandleSet.size > 0 ? msgText("botsMatched", matchedHandleSet.size) : "";
    showToast(
      msgText("importedProjectTopicsMessages", newProj.name, createdReqIds.length, totalImportedMessages, handleTip, dirTip),
      5200,
    );
    return newProj;
  }

  async function bindProjectWorkDir(
    projectId: string,
    explicitDir?: string,
    addWritable = true,
  ): Promise<string | null> {
    const proj = projects.value.find((p) => p.id === projectId);
    if (!proj) return null;
    const picked = explicitDir?.trim() || (await pickLocalDirectory());
    if (!picked) return null;

    proj.workDir = picked;
    const nextHint = extractRepoHint(picked);
    if (nextHint) {
      proj.repoHint = nextHint;
    }
    if (addWritable && !proj.writeDirs.some((d) => d.trim() === picked)) {
      proj.writeDirs = [...proj.writeDirs, picked];
    }
    proj.updatedAt = new Date().toISOString();
    localProjectPaths[proj.id] = {
      workDir: proj.workDir,
      writeDirs: [...(proj.writeDirs || [])],
    };
    await saveState();
    scheduleSyncPush();

    const reqs = requirements.value.filter((r) => r.projectId === proj.id);
    for (const r of reqs) {
      void syncRequirementContext(r.id);
    }
    void refreshExtensions(picked);
    return picked;
  }

  // --- Requirement / Topic CRUD ---
  async function createRequirement(
    projectId: string,
    title: string,
    icon = "💬",
  ): Promise<RequirementItem> {
    const proj = projects.value.find((p) => p.id === projectId);
    if (!proj) throw new Error("Project not found");
    const now = new Date().toISOString();
    const id = createId("req");
    const req: RequirementItem = {
      id,
      projectId,
      groupId: proj.groupId,
      title: title.trim() || msgText("newTopic"),
      icon: icon.trim() || "💬",
      status: "active",
      chatId: requirementChatId(proj.groupId, projectId, id),
      createdAt: now,
      updatedAt: now,
    };
    requirements.value.push(req);
    if (!proj.groupId.startsWith("dm:") && groups.value.some((g) => g.id === proj.groupId)) {
      const gid = proj.groupId;
      if (chatSystemPrompts[gid]?.trim()) {
        chatSystemPrompts[req.chatId] = chatSystemPrompts[gid].trim();
      }
      if (typeof includeProjectBgByChat[gid] === "boolean") {
        includeProjectBgByChat[req.chatId] = includeProjectBgByChat[gid];
      }
      if (typeof shareGroupContextByChat[gid] === "boolean") {
        shareGroupContextByChat[req.chatId] = shareGroupContextByChat[gid];
      }
    }
    delete deletedRequirementTombstones[req.id];
    await saveState();
    scheduleSyncPush();
    return req;
  }

  async function updateRequirement(
    requirementId: string,
    patch: { title?: string; status?: RequirementStatus; icon?: string },
  ): Promise<void> {
    const req = requirements.value.find((r) => r.id === requirementId);
    if (!req) return;
    if (patch.title !== undefined && patch.title.trim()) {
      req.title = patch.title.trim();
    }
    if (patch.status) {
      req.status = patch.status;
    }
    if (patch.icon !== undefined && patch.icon.trim()) {
      req.icon = patch.icon.trim();
    }
    req.updatedAt = new Date().toISOString();
    await saveState();
    scheduleSyncPush();
  }

  async function setUiLocale(next: UiLocale): Promise<void> {
    setLocale(next);
    toastMessage.value = null;
    await setNativeLanguage(next === "en").catch((err) => showToast(String(err)));
    void setWindowTitleNative(t("app.title"));
    void refreshExtensions(activeProject.value?.workDir);
    await saveState();
  }

  function isCompareViewActive(chatId?: string | null): boolean {
    return Boolean(chatId && compareViewByChat[chatId]);
  }

  async function toggleCompareView(chatId?: string | null): Promise<void> {
    const cid = chatId || activeChatId.value;
    if (!cid) return;
    compareViewByChat[cid] = !compareViewByChat[cid];
    await saveState();
  }

  function openJudgeModal(payload: {
    chatId: string;
    triggerUserText?: string;
    replies: ChatMessage[];
  }): void {
    if (!payload.replies || payload.replies.length < 2) {
      showToast(msgText("atLeastTwoBotRepliesAreRequired"));
      return;
    }
    if (quickJudgePending[payload.chatId]) {
      focusChatForLiveOutput(payload.chatId);
      showToast(t("judge.alreadyRunningToast"));
      return;
    }
    judgeModalState.value = {
      open: true,
      chatId: payload.chatId,
      triggerUserText: payload.triggerUserText,
      replies: payload.replies,
    };
  }

  function closeJudgeModal(): void {
    judgeModalState.value = null;
  }

  // --- REV-01 & REV-02: Anonymous Cross-Review & Synthesis Verdict ---
  const peerReviewModalState = ref<{
    open: boolean;
    chatId: string;
    triggerMessageId?: string;
    triggerUserText?: string;
    replies: ChatMessage[];
  } | null>(null);
  const peerReviewFixDraftModalMsgId = ref<string | null>(null);
  const runningPeerReview = ref<boolean>(false);
  const runningPeerReviewJudgeMsgId = ref<string | null>(null);

  interface PeerReviewSelectionInputDTO {
    messageId: string;
    selectedVersionId?: string;
    excerptLimitChars?: number | null;
    allowExcludedForSingleReview?: boolean;
  }

  interface PeerReviewStage1RequestDTO {
    chatId: string;
    triggerMessageId?: string;
    triggerUserText?: string;
    includeTriggerPrompt?: boolean;
    selections: PeerReviewSelectionInputDTO[];
    reviewerBotIds: string[];
    judgeBotId: string;
    criteria: PeerReviewCriteriaKind;
    customCriteriaText?: string;
    shuffleOrder?: boolean;
    rng?: () => number;
  }

  const pendingPeerReviewStage1 = shallowRef<{
    request: PeerReviewStage1RequestDTO;
    plan: PeerReviewDispatchPlan;
    approval: ScopedPeerReviewApproval;
  } | null>(null);

  const pendingPeerReviewStage2 = shallowRef<{
    reviewMessageId: string;
    frozenSolutions: FrozenAnonymousSolution[];
    plan: Stage2JudgeDispatchPlan;
    approval: ScopedPeerReviewApproval;
  } | null>(null);

  function openPeerReviewModal(payload: {
    chatId: string;
    triggerMessageId?: string;
    triggerUserText?: string;
    replies: ChatMessage[];
  }): void {
    const validReplies = (payload.replies || []).filter(
      (r) => r && !r.deletedAt && r.kind !== "context_divider" && r.senderType === "bot",
    );
    if (validReplies.length < 2) {
      showToast(msgText("atLeastTwoBotRepliesAreRequired"));
      return;
    }
    pendingPeerReviewStage1.value?.approval.cancel();
    pendingPeerReviewStage1.value = null;
    peerReviewModalState.value = {
      open: true,
      chatId: payload.chatId,
      triggerMessageId: payload.triggerMessageId,
      triggerUserText: payload.triggerUserText,
      replies: validReplies,
    };
  }

  function closePeerReviewModal(): void {
    pendingPeerReviewStage1.value?.approval.cancel();
    pendingPeerReviewStage1.value = null;
    pendingPeerReviewStage2.value?.approval.cancel();
    pendingPeerReviewStage2.value = null;
    peerReviewModalState.value = null;
    peerReviewFixDraftModalMsgId.value = null;
  }

  function cancelPendingPeerReviewStage1(): void {
    pendingPeerReviewStage1.value?.approval.cancel();
    pendingPeerReviewStage1.value = null;
  }

  function cancelPendingPeerReviewStage2(): void {
    pendingPeerReviewStage2.value?.approval.cancel();
    pendingPeerReviewStage2.value = null;
  }

  function resolveEffectiveReviewModelLabel(bot: BotConfig, chatId: string): string {
    const req = requirements.value.find((r) => r.chatId === chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : null;
    const resolved = resolveBotModelForChat(bot, chatId, proj?.id);
    return (resolved?.model || bot.api?.model || bot.api?.provider || "").trim();
  }

  function isReviewTargetAllowedInChat(bot: BotConfig, chatId: string): boolean {
    const isolation = checkReviewerChannelIsolation(bot, {
      isOnline: (id) => ensureRuntime(id).status === "online",
    });
    if (!isolation.ok) return false;
    const check = validateChatDispatchTarget({
      botId: bot.id,
      chatId,
      bots: bots.value,
      groups: groups.value,
      requirements: requirements.value,
      projects: projects.value,
      isOnline: (id) => ensureRuntime(id).status === "online",
      requireApiBot: true,
    });
    return check.ok;
  }

  function computeLivePeerReviewStage1Plan(
    request: PeerReviewStage1RequestDTO,
    lockedOrderByMessageId?: ReadonlyMap<string, number>,
  ): PeerReviewDispatchPlan {
    const chatList = messagesByChat[request.chatId] || [];
    const fallbackList = peerReviewModalState.value?.replies || [];
    const msgById = new Map<string, ChatMessage>();
    for (const m of fallbackList) {
      if (m && !m.deletedAt) msgById.set(m.id, m);
    }
    for (const m of chatList) {
      if (m && !m.deletedAt) msgById.set(m.id, m);
      else if (m?.deletedAt) msgById.delete(m.id);
    }
    const botsById = new Map(bots.value.map((b) => [b.id, b]));

    const rawSelectionInputs = request.selections
      .map((sel) => {
        const message = msgById.get(sel.messageId);
        if (!message) return null;
        const verList = getMessageVersions(message);
        const activeVer = getActiveVersion(message);
        const chosenVer =
          (sel.selectedVersionId && verList.find((v) => v.versionId === sel.selectedVersionId)) ||
          activeVer;
        const authorId = chosenVer.botId || message.botId || "";
        const bot = authorId ? botsById.get(authorId) || null : null;
        const effectiveModelLabel = bot
          ? resolveEffectiveReviewModelLabel(bot, request.chatId)
          : chosenVer.modelName || message.modelName || "";
        return {
          message,
          selectedVersionId: sel.selectedVersionId,
          excerptLimitChars: sel.excerptLimitChars ?? null,
          allowExcludedForSingleReview: Boolean(sel.allowExcludedForSingleReview),
          bot,
          effectiveModelLabel,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    let orderedInputs = rawSelectionInputs;
    let shouldShuffle = Boolean(request.shuffleOrder);
    if (lockedOrderByMessageId && lockedOrderByMessageId.size > 0) {
      orderedInputs = [...rawSelectionInputs].sort(
        (a, b) =>
          (lockedOrderByMessageId.get(a.message.id) ?? 9999) -
          (lockedOrderByMessageId.get(b.message.id) ?? 9999),
      );
      shouldShuffle = false;
    }

    const frozenSolutions = freezeAnonymousSolutions(orderedInputs, {
      shuffle: shouldShuffle,
      rng: request.rng,
      locale: uiLocale.value,
    });

    const reviewerBots = request.reviewerBotIds
      .map((id) => botsById.get(id))
      .filter((b): b is BotConfig => Boolean(b));
    const judgeBot = botsById.get(request.judgeBotId) || null;

    return buildPeerReviewDispatchPlan({
      chatId: request.chatId,
      triggerUserText: request.triggerUserText,
      includeTriggerPrompt: request.includeTriggerPrompt !== false,
      frozenSolutions,
      reviewerBots,
      judgeBot,
      criteria: request.criteria,
      customCriteriaText: request.customCriteriaText,
      shareGroupContext: isGroupContextShared(request.chatId),
      budgetLimitTokens: budgetLimitForPreset(contextBudgetPreset.value),
      locale: uiLocale.value,
      resolveModel: (bot) => resolveEffectiveReviewModelLabel(bot, request.chatId),
      isOnline: (botId) => {
        const b = botsById.get(botId);
        return Boolean(b && isReviewTargetAllowedInChat(b, request.chatId));
      },
    });
  }

  function preparePeerReviewStage1(request: PeerReviewStage1RequestDTO): {
    ok: boolean;
    plan: PeerReviewDispatchPlan;
    approvalTokenId?: string;
    reason?: string;
  } {
    pendingPeerReviewStage1.value?.approval.cancel();
    pendingPeerReviewStage1.value = null;

    const plan = computeLivePeerReviewStage1Plan(request);
    if (!plan.canRunCrossReview) {
      return {
        ok: false,
        plan,
        reason: plan.invalidCode || "cannot_run_cross_review",
      };
    }

    // P-04 / R-04 / R-17: Always issue a fresh single-use cross-model review approval token;
    // remembered normal first-time acknowledgements (`externalSendAckBotIds`) NEVER skip this step.
    const approval = createScopedPeerReviewApproval({
      stage: "review",
      chatId: request.chatId,
      fingerprint: plan.fingerprint,
    });
    pendingPeerReviewStage1.value = {
      request: {
        ...request,
        selections: request.selections.map((s) => ({ ...s })),
        reviewerBotIds: [...request.reviewerBotIds],
      },
      plan,
      approval,
    };
    return {
      ok: true,
      plan,
      approvalTokenId: approval.tokenId,
    };
  }

  function preparePeerReviewStage2Judge(
    reviewMessageId: string,
    overrideJudgeBotId?: string,
  ): {
    ok: boolean;
    plan: Stage2JudgeDispatchPlan | null;
    approvalTokenId?: string;
    reason?: string;
  } {
    pendingPeerReviewStage2.value?.approval.cancel();
    pendingPeerReviewStage2.value = null;

    const session = peerReviewsByMessageId[reviewMessageId];
    if (!session) {
      return { ok: false, plan: null, reason: "review_not_found" };
    }
    const chatList = messagesByChat[session.chatId] || [];
    const { solutions: frozenSolutions } = rehydrateFrozenSolutionsFromChat(
      session.solutions,
      chatList,
      uiLocale.value,
    );
    const targetJudgeId = overrideJudgeBotId || session.verdict?.judgeBotId || "";
    const botsById = new Map(bots.value.map((b) => [b.id, b]));
    const judgeBot = botsById.get(targetJudgeId) || null;

    const plan = buildStage2JudgePlan({
      chatId: session.chatId,
      triggerUserText: session.triggerQuestionExcerpt,
      includeTriggerPrompt: Boolean(session.triggerQuestionExcerpt),
      frozenSolutions,
      critiques: session.critiques,
      judgeBot,
      criteria: session.criteria,
      customCriteriaText: session.customCriteriaText,
      shareGroupContext: isGroupContextShared(session.chatId),
      locale: uiLocale.value,
      resolveModel: (bot) => resolveEffectiveReviewModelLabel(bot, session.chatId),
      isOnline: (botId) => {
        const b = botsById.get(botId);
        return Boolean(b && isReviewTargetAllowedInChat(b, session.chatId));
      },
    });

    if (!plan.canRunJudge) {
      return {
        ok: false,
        plan,
        reason: plan.invalidCode || "cannot_run_judge",
      };
    }

    const approval = createScopedPeerReviewApproval({
      stage: "judge",
      chatId: session.chatId,
      fingerprint: plan.fingerprint,
    });
    pendingPeerReviewStage2.value = {
      reviewMessageId,
      frozenSolutions,
      plan,
      approval,
    };
    return {
      ok: true,
      plan,
      approvalTokenId: approval.tokenId,
    };
  }

  function focusChatForLiveOutput(chatId: string): void {
    if (!chatId) return;
    if (activeChatId.value !== chatId) {
      const targetReq = requirements.value.find((r) => r.chatId === chatId && !r.deletedAt);
      if (targetReq) {
        void selectRequirement(targetReq.id);
      } else if (chatId.startsWith("dm:")) {
        const dmBotId = chatId.slice("dm:".length);
        if (dmBotId) {
          void selectDM(dmBotId);
        }
      }
    } else if (chatWindowStates[chatId]?.hasMoreAfter) {
      void reloadLatestChatWindow(chatId);
    }
    requestScrollChatToBottom();
  }

  async function confirmPeerReviewStage1(): Promise<{
    ok: boolean;
    reason?: string;
    reviewMessageId?: string;
    stage2Ready?: boolean;
  }> {
    const pending = pendingPeerReviewStage1.value;
    if (!pending) {
      return { ok: false, reason: "no_pending_approval" };
    }

    // Lock frozen presentation order by messageId so re-computing live plan checks content/model drift
    // deterministically without re-randomizing the shuffled labels.
    const lockedOrder = new Map<string, number>();
    pending.plan.frozenSolutions.forEach((sol, idx) => {
      lockedOrder.set(sol.ref.messageId, idx);
    });
    const livePlan = computeLivePeerReviewStage1Plan(pending.request, lockedOrder);
    const activeCid = activeChatId.value || pending.request.chatId;

    // Atomic synchronous consumption BEFORE any `await` so concurrent double-clicks dispatch at most once (R-17).
    const consumed = pending.approval.consume(activeCid, livePlan.fingerprint);
    pendingPeerReviewStage1.value = null;
    if (!consumed.ok) {
      if (consumed.reason === "chat_mismatch") {
        showToast(msgText("chatChangedSendingCanceled"));
      } else if (consumed.reason === "fingerprint_drift") {
        showToast(t("peerReview.toastConfirmDrift"), 4200);
      }
      return { ok: false, reason: consumed.reason };
    }
    if (!livePlan.canRunCrossReview) {
      return { ok: false, reason: livePlan.invalidCode || "invalid_plan" };
    }

    // Close the Peer Review dialog immediately after Stage 1 confirmation and jump to the live chat stream
    peerReviewModalState.value = null;
    peerReviewFixDraftModalMsgId.value = null;
    focusChatForLiveOutput(pending.request.chatId);

    const req = requirements.value.find((r) => r.chatId === pending.request.chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : null;

    runningPeerReview.value = true;
    try {
      const critiqueResults = await Promise.all(
        livePlan.assignments.map(async (assignment): Promise<PeerReviewCritiqueRecord> => {
          const revBot = assignment.reviewer;
          const revApi = revBot.api;
          if (!revApi) {
            return {
              slotLabel: assignment.slotLabel,
              reviewerBotId: revBot.id,
              reviewerName: revBot.name,
              reviewerAvatar: revBot.avatar,
              modelLabel: assignment.effectiveModelLabel,
              assignedLabels: [...assignment.assignedLabels],
              excludedOwnLabels: [...assignment.excludedOwnLabels],
              status: "failed",
              text: "",
              error: "Missing API profile",
            };
          }
          const resolvedModel = resolveBotModelForChat(revBot, pending.request.chatId, proj?.id);
          const resolvedEffort = resolveBotReasoningForChat(revBot, pending.request.chatId);
          // PRD §4.2: Strictly force read-only `plan`, disconnected from project `workDir` and MCP tools!
          const isolatedProfile = buildIsolatedReviewApiProfile(
            revApi,
            resolvedModel?.model,
            resolvedEffort.effort,
          );
          const reqId = createId("prv");
          const progKey = `peer_rev:${pending.request.chatId}:${assignment.slotLabel}`;
          progressByKey[progKey] = {
            progressId: reqId,
            chatId: pending.request.chatId,
            botId: revBot.id,
            displayName: `${revBot.name} (${t("peerReview.reviewerSlotBadge", { slot: assignment.slotLabel })})`,
            text: t("peerReview.progressReviewing"),
            streamingText: "",
            streamingReasoning: "",
            startedAt: Date.now(),
            updatedAt: Date.now(),
            cancelPhase: "idle",
            source: "api",
          };
          requestScrollChatToBottom();
          try {
            const res = await requestApiChat(
              isolatedProfile,
              [{ role: "user", content: assignment.prompt }],
              reqId,
              (chunk) => {
                const cur = progressByKey[progKey];
                if (!cur) return;
                if (chunk.delta) {
                  cur.streamingText = (cur.streamingText || "") + chunk.delta;
                  cur.updatedAt = Date.now();
                }
              },
              undefined, // workDir MUST be undefined so Direct CLIs execute in empty isolated sandbox
              false, // enableMcp MUST be false
              undefined,
              undefined, // authorizedWriteDirs MUST be undefined
              undefined, // pinnedGitSummary MUST be undefined
              aiTimeoutMinutes.value,
            );
            const cleanText = res.content.trim();
            if (!cleanText) {
              return {
                slotLabel: assignment.slotLabel,
                reviewerBotId: revBot.id,
                reviewerName: revBot.name,
                reviewerAvatar: revBot.avatar,
                modelLabel: isolatedProfile.model || assignment.effectiveModelLabel,
                assignedLabels: [...assignment.assignedLabels],
                excludedOwnLabels: [...assignment.excludedOwnLabels],
                status: "failed",
                text: "",
                error: "Empty critique response",
                durationMs: res.durationMs,
                usage: res.usage ?? undefined,
              };
            }
            return {
              slotLabel: assignment.slotLabel,
              reviewerBotId: revBot.id,
              reviewerName: revBot.name,
              reviewerAvatar: revBot.avatar,
              modelLabel: isolatedProfile.model || assignment.effectiveModelLabel,
              assignedLabels: [...assignment.assignedLabels],
              excludedOwnLabels: [...assignment.excludedOwnLabels],
              status: "completed",
              text: cleanText,
              reasoning: res.reasoning ?? undefined,
              durationMs: res.durationMs,
              usage: res.usage ?? undefined,
              completedAt: new Date().toISOString(),
            };
          } catch (err) {
            const errMsg =
              err instanceof Error
                ? err.message
                : typeof err === "string"
                  ? err
                  : msgText("requestError");
            const isTimeout = isPeerReviewTimeoutError(errMsg);
            return {
              slotLabel: assignment.slotLabel,
              reviewerBotId: revBot.id,
              reviewerName: revBot.name,
              reviewerAvatar: revBot.avatar,
              modelLabel: isolatedProfile.model || assignment.effectiveModelLabel,
              assignedLabels: [...assignment.assignedLabels],
              excludedOwnLabels: [...assignment.excludedOwnLabels],
              status: isTimeout ? "timeout" : "failed",
              text: "",
              error: errMsg,
            };
          } finally {
            delete progressByKey[progKey];
          }
        }),
      );

      const now = new Date().toISOString();
      const reviewMessageId = createId("msg");
      const completedCount = critiqueResults.filter((c) => c.status === "completed").length;
      const absentSlots = critiqueResults
        .filter((c) => c.status !== "completed")
        .map((c) => c.slotLabel);

      const session: PeerReviewSessionRecord = {
        reviewId: createId("prev"),
        reviewMessageId,
        chatId: pending.request.chatId,
        triggerMessageId: pending.request.triggerMessageId,
        triggerQuestionExcerpt:
          pending.request.includeTriggerPrompt !== false && pending.request.triggerUserText?.trim()
            ? pending.request.triggerUserText.trim().slice(0, 4000)
            : undefined,
        criteria: pending.request.criteria,
        customCriteriaText: pending.request.customCriteriaText?.trim() || undefined,
        shuffled: Boolean(pending.request.shuffleOrder),
        shareGroupContextWasOff: livePlan.shareGroupContextIsOff,
        hadScopedExcludedInput: livePlan.hadScopedExcludedInput,
        solutions: livePlan.frozenSolutions.map((s) => ({ ...s.ref })),
        critiques: critiqueResults,
        verdict: livePlan.judgeBot
          ? {
              judgeBotId: livePlan.judgeBot.id,
              judgeName: livePlan.judgeBot.name,
              judgeAvatar: livePlan.judgeBot.avatar,
              modelLabel: livePlan.judgeEffectiveModelLabel,
              status: completedCount > 0 ? "pending_confirm" : "skipped",
              text: "",
              recommendedLabel: null,
              absentSlots,
            }
          : null,
        createdAt: now,
        updatedAt: now,
      };

      // BUG-03: Abort write-back if the topic or project was deleted while Stage 1 peer review was in flight.
      if (
        !isChatTargetStillAlive({
          chatId: pending.request.chatId,
          requirements: requirements.value,
          bots: bots.value,
        })
      ) {
        peerReviewModalState.value = null;
        peerReviewFixDraftModalMsgId.value = null;
        return { ok: false, reason: "chat_deleted" };
      }

      peerReviewsByMessageId[reviewMessageId] = session;
      const judgeOrLead = livePlan.judgeBot || livePlan.assignments[0].reviewer;
      // P-14 / R-02 / R-04: When group sharing was OFF or an excluded reply was scoped-included
      // solely for this review, mark the review card excluded from automatic future context by default.
      const autoExcludeReviewCard =
        livePlan.shareGroupContextIsOff || livePlan.hadScopedExcludedInput;

      const reviewMsg: ChatMessage = {
        id: reviewMessageId,
        chatId: pending.request.chatId,
        botId: judgeOrLead.id,
        botHandle: judgeOrLead.api?.handle,
        seqId: 0,
        senderType: "bot",
        senderName: `${t("peerReview.cardSenderBadge")} · ${judgeOrLead.name}`,
        senderAvatar: "🎭",
        senderColor: judgeOrLead.color,
        text: formatPeerReviewCardMarkdown(session, uiLocale.value),
        ...(autoExcludeReviewCard
          ? { excludeFromContext: true, manualExcludeFromContext: false }
          : {}),
        createdAt: now,
        updatedAt: now,
      };

      await appendAndPersistMessage(reviewMsg);
      await saveState();

      if (completedCount === 0) {
        peerReviewModalState.value = null;
    peerReviewFixDraftModalMsgId.value = null;
        showToast(t("peerReview.toastAllReviewersFailed"), 4800);
        return { ok: false, reason: "all_reviewers_failed", reviewMessageId };
      }

      if (livePlan.judgeBot) {
        const s2 = preparePeerReviewStage2Judge(reviewMessageId, livePlan.judgeBot.id);
        return {
          ok: true,
          reviewMessageId,
          stage2Ready: s2.ok,
        };
      }

      peerReviewModalState.value = null;
    peerReviewFixDraftModalMsgId.value = null;
      return { ok: true, reviewMessageId, stage2Ready: false };
    } finally {
      runningPeerReview.value = false;
    }
  }

  async function confirmPeerReviewStage2Judge(): Promise<{
    ok: boolean;
    reason?: string;
    reviewMessageId?: string;
    recommendedLabel?: string | null;
  }> {
    const pending2 = pendingPeerReviewStage2.value;
    if (!pending2) {
      return { ok: false, reason: "no_pending_judge_approval" };
    }
    const session = peerReviewsByMessageId[pending2.reviewMessageId];
    if (!session) {
      pendingPeerReviewStage2.value = null;
      return { ok: false, reason: "review_not_found" };
    }

    const chatList = messagesByChat[session.chatId] || [];
    const { solutions: liveFrozen } = rehydrateFrozenSolutionsFromChat(
      session.solutions,
      chatList,
      uiLocale.value,
    );
    const botsById = new Map(bots.value.map((b) => [b.id, b]));
    const judgeBot = pending2.plan.judgeBot
      ? botsById.get(pending2.plan.judgeBot.id) || null
      : null;

    const liveStage2 = buildStage2JudgePlan({
      chatId: session.chatId,
      triggerUserText: session.triggerQuestionExcerpt,
      includeTriggerPrompt: Boolean(session.triggerQuestionExcerpt),
      frozenSolutions: liveFrozen,
      critiques: session.critiques,
      judgeBot,
      criteria: session.criteria,
      customCriteriaText: session.customCriteriaText,
      shareGroupContext: isGroupContextShared(session.chatId),
      locale: uiLocale.value,
      resolveModel: (bot) => resolveEffectiveReviewModelLabel(bot, session.chatId),
      isOnline: (botId) => {
        const b = botsById.get(botId);
        return Boolean(b && isReviewTargetAllowedInChat(b, session.chatId));
      },
    });

    const activeCid = activeChatId.value || session.chatId;
    const consumed = pending2.approval.consume(activeCid, liveStage2.fingerprint);
    pendingPeerReviewStage2.value = null;
    if (!consumed.ok) {
      if (consumed.reason === "chat_mismatch") {
        showToast(msgText("chatChangedSendingCanceled"));
      } else if (consumed.reason === "fingerprint_drift") {
        showToast(t("peerReview.toastConfirmDrift"), 4200);
      }
      return { ok: false, reason: consumed.reason };
    }
    if (!liveStage2.canRunJudge || !judgeBot || !judgeBot.api) {
      return { ok: false, reason: liveStage2.invalidCode || "judge_unavailable" };
    }

    // Close the Stage 2 dialog immediately and focus the right-hand chat stream for live synthesis output
    peerReviewModalState.value = null;
    peerReviewFixDraftModalMsgId.value = null;
    focusChatForLiveOutput(session.chatId);

    const req = requirements.value.find((r) => r.chatId === session.chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : null;
    const resolvedModel = resolveBotModelForChat(judgeBot, session.chatId, proj?.id);
    const resolvedEffort = resolveBotReasoningForChat(judgeBot, session.chatId);
    const isolatedJudgeProfile = buildIsolatedReviewApiProfile(
      judgeBot.api,
      resolvedModel?.model,
      resolvedEffort.effort,
    );

    const absentSlots = session.critiques
      .filter((c) => c.status !== "completed")
      .map((c) => c.slotLabel);

    runningPeerReviewJudgeMsgId.value = session.reviewMessageId;
    const reqId = createId("prjudge");
    const progKey = `peer_judge:${session.chatId}:${session.reviewMessageId}`;
    progressByKey[progKey] = {
      progressId: reqId,
      chatId: session.chatId,
      botId: judgeBot.id,
      displayName: `${judgeBot.name} ⚖️`,
      text: t("peerReview.progressJudging"),
      streamingText: "",
      streamingReasoning: "",
      startedAt: Date.now(),
      updatedAt: Date.now(),
      cancelPhase: "idle",
      source: "api",
    };
    requestScrollChatToBottom();

    const persistUpdatedSessionAndCard = async (
      updatedSession: PeerReviewSessionRecord,
    ): Promise<boolean> => {
      // BUG-03: Abort write-back if the topic was deleted or the review card was removed while Stage 2 judge was in flight.
      if (
        !isChatTargetStillAlive({
          chatId: updatedSession.chatId,
          requirements: requirements.value,
          bots: bots.value,
        }) ||
        !peerReviewsByMessageId[updatedSession.reviewMessageId] ||
        Boolean(deletedMessageTombstones[updatedSession.reviewMessageId])
      ) {
        return false;
      }
      peerReviewsByMessageId[updatedSession.reviewMessageId] = updatedSession;
      const list = messagesByChat[updatedSession.chatId] || [];
      const cardMsg = list.find((m) => m.id === updatedSession.reviewMessageId);
      const nextText = formatPeerReviewCardMarkdown(updatedSession, uiLocale.value);
      if (cardMsg) {
        cardMsg.text = nextText;
        cardMsg.updatedAt = updatedSession.updatedAt;
        cardMsg.botId = judgeBot.id;
        cardMsg.botHandle = judgeBot.api?.handle;
        cardMsg.senderName = `${t("peerReview.cardSenderBadge")} · ${judgeBot.name}`;
        if (updatedSession.verdict?.usage) {
          cardMsg.usage = updatedSession.verdict.usage;
        }
        if (updatedSession.verdict?.durationMs) {
          cardMsg.durationMs = updatedSession.verdict.durationMs;
        }
        cardMsg.modelName = isolatedJudgeProfile.model || undefined;
        await persistMessage(cardMsg);
      }
      await saveState();
      return true;
    };

    try {
      const result = await requestApiChat(
        isolatedJudgeProfile,
        [{ role: "user", content: liveStage2.prompt }],
        reqId,
        (chunk) => {
          const cur = progressByKey[progKey];
          if (!cur) return;
          if (chunk.delta) {
            cur.streamingText = (cur.streamingText || "") + chunk.delta;
            cur.updatedAt = Date.now();
          }
        },
        undefined, // workDir = undefined (isolated empty sandbox)
        false, // enableMcp = false
        undefined,
        undefined, // authorizedWriteDirs = undefined
        undefined, // pinnedGitSummary = undefined
        aiTimeoutMinutes.value,
      );
      const verdictText = result.content.trim();
      const validLabels = session.solutions.map((s) => s.label);
      const recommendedLabel = parseRecommendedPlanLabel(verdictText, validLabels);
      const now = new Date().toISOString();

      const updated: PeerReviewSessionRecord = {
        ...session,
        verdict: {
          judgeBotId: judgeBot.id,
          judgeName: judgeBot.name,
          judgeAvatar: judgeBot.avatar,
          modelLabel: isolatedJudgeProfile.model || liveStage2.judgeEffectiveModelLabel,
          status: "completed",
          text: verdictText,
          reasoning: result.reasoning ?? undefined,
          recommendedLabel,
          absentSlots,
          durationMs: result.durationMs,
          usage: result.usage ?? undefined,
          completedAt: now,
        },
        updatedAt: now,
      };
      const persisted = await persistUpdatedSessionAndCard(updated);
      peerReviewModalState.value = null;
      peerReviewFixDraftModalMsgId.value = null;
      if (!persisted) {
        return { ok: false, reason: "chat_deleted" };
      }
      requestScrollChatToBottom();
      return {
        ok: true,
        reviewMessageId: session.reviewMessageId,
        recommendedLabel,
      };
    } catch (err) {
      const errMsg =
        err instanceof Error
          ? err.message
          : typeof err === "string"
            ? err
            : msgText("requestError");
      const now = new Date().toISOString();
      // REV-02: Judge failure MUST preserve all Stage 1 anonymous critiques in full!
      const failedSession: PeerReviewSessionRecord = {
        ...session,
        verdict: {
          judgeBotId: judgeBot.id,
          judgeName: judgeBot.name,
          judgeAvatar: judgeBot.avatar,
          modelLabel: isolatedJudgeProfile.model || liveStage2.judgeEffectiveModelLabel,
          status: "failed",
          text: "",
          recommendedLabel: null,
          absentSlots,
          error: errMsg,
          completedAt: now,
        },
        updatedAt: now,
      };
      const persisted = await persistUpdatedSessionAndCard(failedSession);
      peerReviewModalState.value = null;
      peerReviewFixDraftModalMsgId.value = null;
      if (!persisted) {
        return { ok: false, reason: "chat_deleted" };
      }
      showToast(t("peerReview.toastJudgeFailedCritiquesKept", { err: errMsg }), 5000);
      return {
        ok: false,
        reason: "judge_failed",
        reviewMessageId: session.reviewMessageId,
      };
    } finally {
      delete progressByKey[progKey];
      runningPeerReviewJudgeMsgId.value = null;
    }
  }

  async function skipPeerReviewStage2Judge(reviewMessageId?: string): Promise<void> {
    const targetMsgId =
      reviewMessageId || pendingPeerReviewStage2.value?.reviewMessageId || "";
    pendingPeerReviewStage2.value?.approval.cancel();
    pendingPeerReviewStage2.value = null;
    peerReviewModalState.value = null;
    peerReviewFixDraftModalMsgId.value = null;
    if (!targetMsgId) return;
    const session = peerReviewsByMessageId[targetMsgId];
    if (!session || !session.verdict || session.verdict.status === "completed") return;
    const now = new Date().toISOString();
    const nextSession: PeerReviewSessionRecord = {
      ...session,
      verdict: {
        ...session.verdict,
        status: "cancelled",
      },
      updatedAt: now,
    };
    peerReviewsByMessageId[targetMsgId] = nextSession;
    const list = messagesByChat[session.chatId] || [];
    const cardMsg = list.find((m) => m.id === targetMsgId);
    if (cardMsg) {
      cardMsg.text = formatPeerReviewCardMarkdown(nextSession, uiLocale.value);
      cardMsg.updatedAt = now;
      await persistMessage(cardMsg);
    }
    await saveState();
  }

  async function adoptPeerReviewPlan(
    chatId: string,
    reviewMessageId: string,
    label: string,
  ): Promise<{
    ok: boolean;
    reason?: string;
    adoptedMessageId?: string;
    adoptedVersionId?: string;
  }> {
    const session = peerReviewsByMessageId[reviewMessageId];
    if (!session || session.chatId !== chatId) {
      return { ok: false, reason: "review_not_found" };
    }
    const solRef = session.solutions.find((s) => s.label === label);
    if (!solRef) {
      return { ok: false, reason: "label_not_found" };
    }
    const authList = await getAuthoritativeChatMessages(chatId);
    const link = resolvePeerReviewSolutionLink(solRef, authList);
    if (link.status !== "ok" || !link.message || !link.version) {
      showToast(
        t("peerReview.toastAdoptSourceMissing", {
          plan: formatPlanTitle(solRef.label, uiLocale.value),
        }),
        4200,
      );
      return { ok: false, reason: link.status };
    }

    // Activate the exact frozen version first so shuffled/historical versions adopt deterministically (PRD §4.2).
    if (!link.isCurrentlyActiveVersion) {
      await setActiveReplyVersionInChat(chatId, solRef.messageId, solRef.versionId);
    }
    const peerMsgIds = session.solutions
      .map((s) => s.messageId)
      .filter((id) => id && id !== solRef.messageId);
    await adoptCompareReply(chatId, solRef.messageId, peerMsgIds);
    return {
      ok: true,
      adoptedMessageId: solRef.messageId,
      adoptedVersionId: solRef.versionId,
    };
  }

  function openPeerReviewFixDraftModal(reviewMessageId: string): boolean {
    const session = peerReviewsByMessageId[reviewMessageId];
    if (!canOpenPeerReviewFixDraft(session)) return false;
    peerReviewFixDraftModalMsgId.value = reviewMessageId;
    return true;
  }

  function closePeerReviewFixDraftModal(): void {
    peerReviewFixDraftModalMsgId.value = null;
  }

  function getChatDraftText(chatId: string): string {
    const cid = (chatId || "").trim();
    if (!cid) return "";
    return chatDraftsByChat[cid]?.text || "";
  }

  function getAvailableModelsForChat(chatId: string): BotConfig[] {
    if (!chatId) return [];
    const scopeInfo = getChatScopeInfo(chatId);
    if (scopeInfo.isPrivate) {
      const botId = scopeInfo.ownerBotId;
      const found = botId
        ? bots.value.find(
            (b) => b.id === botId && b.enabled !== false && !b.remoteMissing && Boolean(b.api),
          )
        : undefined;
      return found ? [found] : [];
    }
    const grpId = resolveChatGroupId(chatId, requirements.value, groups.value, group.value.id);
    const grp = groups.value.find((g) => g.id === grpId) ?? group.value;
    const idSet = new Set(grp.botIds);
    return bots.value.filter(
      (b) => idSet.has(b.id) && b.enabled !== false && !b.remoteMissing && Boolean(b.api),
    );
  }

  async function applyPeerReviewFixDraft(params: {
    reviewMessageId: string;
    targetBotId: string;
    selectedItemIds: string[];
    baseSolutionLabel?: string | null;
    includeOriginalQuestion?: boolean;
    userExtraNote?: string;
    liveComposerText?: string;
  }): Promise<{
    ok: boolean;
    reason?: string;
    generatedDraft?: string;
    mergedText?: string;
    targetBotId?: string;
  }> {
    const session = peerReviewsByMessageId[params.reviewMessageId];
    if (!session) {
      return { ok: false, reason: "review_not_found" };
    }
    const candidates = getAvailableModelsForChat(session.chatId);
    const targetBot = candidates.find((b) => b.id === params.targetBotId) || null;
    if (!targetBot || !targetBot.api) {
      showToast(t("peerReview.fixDraft.toastTargetInvalid"), 3600);
      return { ok: false, reason: "invalid_target" };
    }

    const allItems = extractPeerReviewFixItems(session, uiLocale.value);
    const selectedSet = new Set(params.selectedItemIds);
    const selectedItems = allItems.filter((item) => selectedSet.has(item.id));
    if (selectedItems.length === 0) {
      showToast(t("peerReview.fixDraft.toastNoItems"), 3600);
      return { ok: false, reason: "empty_selection" };
    }

    const isGroup = !isChatPrivate(session.chatId);
    const existingStoredDraft = chatDraftsByChat[session.chatId];
    const effectiveExistingText =
      params.liveComposerText !== undefined
        ? params.liveComposerText
        : existingStoredDraft?.text || "";
    const authMessages = await getAuthoritativeChatMessages(session.chatId);

    const generatedDraft = buildPeerReviewFixDraft({
      session,
      targetBot,
      selectedItems,
      baseSolutionLabel: params.baseSolutionLabel ?? null,
      chatMessages: authMessages,
      includeOriginalQuestion: params.includeOriginalQuestion !== false,
      userExtraNote: params.userExtraNote,
      isGroupChat: isGroup,
      existingComposerText: effectiveExistingText,
      locale: uiLocale.value,
    });

    const mergedText = mergePreservingComposerInput(
      effectiveExistingText,
      generatedDraft,
    );

    // Persist draft while preserving ALL existing attachments, skills, memories, and reply quotes;
    // NEVER mutate targetBot.api.directMode, project.writeDirs, write locks, or auto-dispatch (REV-04).
    upsertChatDraft(
      session.chatId,
      {
        ...(existingStoredDraft || {}),
        chatId: session.chatId,
        text: mergedText,
        ...(isGroup ? { selectedGroupBotIds: [targetBot.id] } : {}),
      },
      true,
    );

    if (activeChatId.value !== session.chatId) {
      const req = requirements.value.find((r) => r.chatId === session.chatId && !r.deletedAt);
      if (req) {
        await selectRequirement(req.id);
      }
    }

    composerPrefillText.value = {
      text: generatedDraft,
      mode: "append_preserve",
      ...(isGroup ? { targetBotIds: [targetBot.id] } : {}),
      seq: (composerPrefillText.value?.seq ?? 0) + 1,
    };

    peerReviewFixDraftModalMsgId.value = null;
    showToast(t("peerReview.fixDraft.toastInserted", { model: targetBot.name }), 3800);
    return {
      ok: true,
      generatedDraft,
      mergedText,
      targetBotId: targetBot.id,
    };
  }

  async function runQuickJudge(params: {
    chatId: string;
    judgeBotId: string;
    triggerUserText?: string;
    replies: ChatMessage[];
    confirmedExternal?: boolean;
  }): Promise<{ ok: boolean; pendingConfirm?: boolean }> {
    if (quickJudgePending[params.chatId]) {
      if (judgeModalState.value?.chatId === params.chatId) {
        judgeModalState.value = null;
      }
      focusChatForLiveOutput(params.chatId);
      showToast(t("judge.alreadyRunningToast"));
      return { ok: false };
    }
    const dispatchCheck = validateChatDispatchTarget({
      botId: params.judgeBotId,
      chatId: params.chatId,
      bots: bots.value,
      groups: groups.value,
      requirements: requirements.value,
      projects: projects.value,
      isOnline: (id) => ensureRuntime(id).status === "online",
      requireApiBot: true,
    });
    if (!dispatchCheck.ok) {
      if (dispatchCheck.reason === "wrong_bot_kind") {
        showToast(msgText("chooseAnAPIOrDirectCLIBot"));
      } else if (dispatchCheck.reason === "not_member") {
        showToast(msgText("theSelectedJudgeLeftTheGroup"));
      } else if (
        dispatchCheck.reason === "chat_dead" ||
        dispatchCheck.reason === "invalid_topic_context"
      ) {
        showToast(msgText("cannotCompareBecauseTheTopicOrProject"));
      } else if (dispatchCheck.reason === "offline" && dispatchCheck.bot) {
        const rt = ensureRuntime(dispatchCheck.bot.id);
        showToast(rt.lastError || msgText("enableAndCheckItsStatusFirst", dispatchCheck.bot.name));
      } else {
        showToast(msgText("selectedJudgeUnavailableOrDisabled"));
      }
      return { ok: false };
    }
    const judgeBot = dispatchCheck.bot;
    const judgeApi = judgeBot.api;
    if (!judgeApi) {
      showToast(msgText("chooseAnAPIOrDirectCLIBot"));
      return { ok: false };
    }

    if (params.confirmedExternal === false) {
      const peerNames = Array.from(
        new Set(
          params.replies
            .filter((r) => r.senderType === "bot")
            .map((r) => r.senderName),
        ),
      );
      const firstTime = !externalSendAckBotIds.value.includes(judgeBot.id);
      judgeModalState.value = null;
      pendingExternalSend.value = {
        chatId: params.chatId,
        isGroup: !resolveChatScopeInfo(params.chatId, requirements?.value ?? []).isPrivate,
        rawText: "",
        stagedFiles: [],
        forceLockOverride: false,
        bots: [judgeBot],
        firstTimeBots: firstTime ? [judgeBot] : [],
        customAction: {
          title: msgText("confirmSendingRepliesForComparison"),
          summaryText: msgText("forwardRepliesFromToForComparisonVerify", peerNames.join(", "), params.replies.length, judgeBot.name),
          run: async () => {
            await runQuickJudge({ ...params, confirmedExternal: true });
          },
        },
      };
      return { ok: false, pendingConfirm: true };
    }

    // Close the dialog immediately and focus the right-hand chat pane so live streaming output is visible
    judgeModalState.value = null;
    focusChatForLiveOutput(params.chatId);

    const req = requirements.value.find((r) => r.chatId === params.chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : null;
    const resolvedModel = resolveBotModelForChat(judgeBot, params.chatId, proj?.id);
    const resolvedEffort = resolveBotReasoningForChat(judgeBot, params.chatId);
    const effectiveProfile: ApiProfile = {
      ...judgeApi,
      ...(resolvedModel ? { model: resolvedModel.model } : {}),
      reasoningEffort: resolvedEffort.effort,
      ...(isDirect(judgeApi.provider) ? { directMode: "plan" } : {}),
    };

    const prompt = buildJudgeVerdictPrompt(
      params.triggerUserText,
      params.replies,
      uiLocale.value,
    );
    const requestId = createId("judge");
    const judgeKey = `judge:${params.chatId}`;
    quickJudgePending[params.chatId] = requestId;
    progressByKey[judgeKey] = {
      source: "api",
      botId: judgeBot.id,
      chatId: params.chatId,
      progressId: requestId,
      displayName: `${judgeBot.name} ⚖️`,
      text: t("judge.progressJudging", { count: params.replies.length }),
      streamingText: "",
      streamingReasoning: "",
      startedAt: Date.now(),
      updatedAt: Date.now(),
      cancelPhase: "idle",
    };
    requestScrollChatToBottom();

    const isCurrent = () => quickJudgePending[params.chatId] === requestId;
    let flushTimer: number | null = null;
    let pendingDelta = "";
    let pendingReasoning = "";
    let flushedOnce = false;
    const flushStream = () => {
      if (flushTimer !== null) {
        if (typeof window !== "undefined") window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (!isCurrent()) return;
      const prog = progressByKey[judgeKey];
      if (!prog || (!pendingDelta && !pendingReasoning)) return;
      if (pendingReasoning) {
        prog.streamingReasoning = `${prog.streamingReasoning || ""}${pendingReasoning}`;
        pendingReasoning = "";
        if (!prog.streamingText) {
          prog.text = t("judge.progressThinking");
        }
      }
      if (pendingDelta) {
        prog.streamingText = `${prog.streamingText || ""}${pendingDelta}`;
        pendingDelta = "";
        prog.text = t("judge.progressStreaming");
      }
      prog.updatedAt = Date.now();
      flushedOnce = true;
    };

    try {
      const result = await requestApiChat(
        effectiveProfile,
        [{ role: "user", content: prompt }],
        requestId,
        (chunk) => {
          if (!isCurrent()) return;
          if (chunk.reset) {
            if (flushTimer !== null) {
              if (typeof window !== "undefined") window.clearTimeout(flushTimer);
              flushTimer = null;
            }
            pendingDelta = "";
            pendingReasoning = "";
            flushedOnce = false;
            const prog = progressByKey[judgeKey];
            if (prog) {
              prog.streamingText = "";
              prog.streamingReasoning = "";
              prog.text =
                chunk.statusText ||
                t("judge.progressJudging", { count: params.replies.length });
              prog.updatedAt = Date.now();
            }
            return;
          }
          if (chunk.statusText) {
            const prog = progressByKey[judgeKey];
            if (prog) {
              prog.text = chunk.statusText;
              prog.updatedAt = Date.now();
            }
          }
          if (chunk.reasoningDelta) pendingReasoning += chunk.reasoningDelta;
          if (chunk.delta) pendingDelta += chunk.delta;
          if (!flushedOnce || typeof window === "undefined") {
            flushStream();
          } else if (flushTimer === null) {
            flushTimer = window.setTimeout(flushStream, 60);
          }
        },
        undefined, // isolated read-only comparison of the packaged turn replies
        false,
        isCurrent,
        undefined,
        undefined,
        aiTimeoutMinutes.value,
      );
      if (flushTimer !== null) {
        if (typeof window !== "undefined") window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (
        !isCurrent() ||
        !isChatTargetStillAlive({
          chatId: params.chatId,
          requirements: requirements.value,
          bots: bots.value,
        })
      ) {
        return { ok: false };
      }
      const cleanVerdict = result.content.trim();
      if (!cleanVerdict) {
        showToast(msgText("emptyResultRetryOrChooseAnotherModel"));
        return { ok: false };
      }
      const verdictMsg: ChatMessage = {
        id: createId("msg"),
        chatId: params.chatId,
        botId: judgeBot.id,
        botHandle: judgeApi.handle,
        seqId: 0,
        senderType: "bot",
        senderName: `${judgeBot.name} ⚖️`,
        senderAvatar: judgeBot.avatar,
        senderColor: judgeBot.color,
        text: cleanVerdict,
        reasoning: result.reasoning ?? undefined,
        usage: result.usage ?? undefined,
        durationMs: result.durationMs,
        modelName: effectiveProfile.model || undefined,
        createdAt: new Date().toISOString(),
      };
      await appendAndPersistMessage(verdictMsg);
      requestScrollChatToBottom();
      return { ok: true };
    } catch (err) {
      if (isCurrent()) {
        showToast(
          msgText("comparisonFailed", err instanceof Error ? err.message : typeof err === "string" ? err : msgText("requestError")),
          5000,
        );
      }
      return { ok: false };
    } finally {
      if (flushTimer !== null) {
        if (typeof window !== "undefined") window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (quickJudgePending[params.chatId] === requestId) {
        delete quickJudgePending[params.chatId];
        delete progressByKey[judgeKey];
        if (!Object.values(progressByKey).some((p) => p.chatId === params.chatId)) {
          cancelPhaseByChat[params.chatId] = "idle";
        }
      }
    }
  }

  async function restoreSyncOutboxes(snapshot: PersistedWorkbenchState["syncOutboxes"]) {
    const journal = await loadSyncJournal();
    const seen = new Set(journal.map(({ op }) => op.opId));
    syncOutboxes.clear();
    legacyOutboxes.clear();
    for (const [key, ops] of Object.entries(snapshot || {})) {
      if (!Array.isArray(ops)) continue;
      const space = computeSyncSpaceKey(key) || key;
      for (const op of ops) {
        if (seen.has(op.opId)) continue;
        seen.add(op.opId);
        syncOutboxForSpace(legacyOutboxes, space).push(op);
        syncOutboxForSpace(syncOutboxes, space).push(op);
      }
    }
    for (const { spaceKey, op } of journal) {
      syncOutboxForSpace(syncOutboxes, spaceKey).push(op);
      if (op.op === "delete_message" && op.deletedAt) {
        const prior = deletedMessageTombstones[op.targetId];
        if (!prior || prior < op.deletedAt) deletedMessageTombstones[op.targetId] = op.deletedAt;
      }
    }
  }

  function captureSyncSpace(): string {
    return syncConfig.value.enabled ? computeSyncSpaceKey(syncConfig.value.syncDir) : "";
  }

  async function persistPatch(
    spaceKey: string,
    msg: ChatMessage,
    patch: NonNullable<SyncOpRecord["patch"]>,
  ): Promise<void> {
    const opId = createId("sop");
    // A second local edit can fall in the same millisecond or follow a faster device.
    for (const key of Object.keys(msg.syncFieldVersions || {}) as Array<keyof NonNullable<ChatMessage["syncFieldVersions"]>>) {
      const prior = msg.syncFieldVersions?.[key];
      if (patch[key] !== undefined && prior && Date.parse(prior.at) >= Date.parse(patch.updatedAt)) {
        patch.updatedAt = new Date(Date.parse(prior.at) + 1).toISOString();
      }
    }
    msg.updatedAt = patch.updatedAt;
    msg.syncFieldVersions = applySyncPatch(msg, patch, opId).syncFieldVersions;
    await persistLocalOp(spaceKey, msg, {
      schema: "moonstone.sync_op.v1",
      opId,
      deviceId: syncConfig.value.deviceId || "local",
      createdAt: patch.updatedAt,
      op: "patch_message",
      targetId: msg.id,
      chatId: msg.chatId,
      patch,
    });
  }

  async function persistLocalOp(spaceKey: string, msg: ChatMessage, op: SyncOpRecord): Promise<void> {
    try {
      const saved = await persistMessage(msg, spaceKey ? [{ spaceKey, op }] : []);
      if (saved && spaceKey) enqueueSyncOp(spaceKey, op);
    } catch (err) {
      showToast(msgText("couldNotSaveMessagesOrTheSync"), 5000);
      throw err;
    }
  }

  function enqueueSyncOp(spaceKey: string, op: SyncOpRecord): void {
    syncOutboxForSpace(syncOutboxes, spaceKey).push(op);
    if (spaceKey === captureSyncSpace()) scheduleSyncPush();
  }

  function scheduleSyncPush(): void {
    if (typeof window === "undefined") return;
    if (!syncConfig.value.enabled || !syncConfig.value.syncDir.trim()) return;
    if (syncPushTimer !== null) window.clearTimeout(syncPushTimer);
    syncPushTimer = window.setTimeout(() => {
      syncPushTimer = null;
      void syncNow("debounce");
    }, 3000);
  }

  async function ensureLocalDeviceId(): Promise<string> {
    if (syncConfig.value.deviceId.trim()) return syncConfig.value.deviceId.trim();
    const info = await getLocalDeviceInfoNative();
    const suffix = createId("d")
      .replace(/[^a-z0-9]/gi, "")
      .toLowerCase()
      .slice(0, 12);
    const id = `${info.osPrefix}-${suffix || "0001"}`;
    syncConfig.value.deviceId = id;
    await saveState();
    return id;
  }

  async function refreshSyncPassphraseStatus(): Promise<void> {
    try {
      syncHasPassphrase.value = await hasSyncPassphraseNative();
    } catch {
      syncHasPassphrase.value = false;
    }
  }

  function rescheduleSyncPollTimer(): void {
    if (typeof window === "undefined") return;
    if (syncPollTimer !== null) {
      window.clearInterval(syncPollTimer);
      syncPollTimer = null;
    }
    if (activeWorkspaceCopy.value && !syncConfig.value.enabled) return;
    if (!syncConfig.value.enabled || !syncConfig.value.syncDir.trim()) return;
    const rawMins = syncConfig.value.syncIntervalMinutes;
    const mins =
      typeof rawMins === "number" && Number.isFinite(rawMins) && rawMins > 0
        ? Math.min(1440, Math.max(1, Math.round(rawMins)))
        : DEFAULT_SYNC_INTERVAL_MINUTES;
    syncPollTimer = window.setInterval(() => {
      if (syncConfig.value.enabled && syncConfig.value.syncDir.trim()) {
        void syncNow("auto");
      }
    }, mins * 60 * 1000);
  }

  async function configureSync(
    patch: Partial<SyncConfig>,
    opts?: { confirmRebindConflict?: boolean },
  ): Promise<boolean> {
    const cleanPatch: Partial<SyncConfig> = { ...patch };
    if ("syncIntervalMinutes" in cleanPatch) {
      const raw = cleanPatch.syncIntervalMinutes;
      cleanPatch.syncIntervalMinutes =
        typeof raw === "number" && Number.isFinite(raw) && raw > 0
          ? Math.min(1440, Math.max(1, Math.round(raw)))
          : undefined;
    }
    const { next, spaceChanged, securityChanged } = resolveSyncConfigUpdate(syncConfig.value, cleanPatch);
    const targetDir = normalizeCloudSyncDir(next.syncDir || "");
    const isBindingOrEnabling =
      Boolean(targetDir) &&
      (Boolean(activeWorkspaceCopy.value) ||
        spaceChanged ||
        (!syncConfig.value.enabled && next.enabled));
    const hasLocalEntities =
      Boolean(activeWorkspaceCopy.value) ||
      projects.value.some((p) => !p.deletedAt) ||
      requirements.value.some((r) => !r.deletedAt);

    // R-11: Before binding/enabling Cloud Sync onto a folder that already holds remote sync history,
    // require explicit user conflict confirmation so a restored copy or local workspace never silently overwrites newer remote data.
    if (!opts?.confirmRebindConflict && isBindingOrEnabling && hasLocalEntities) {
      try {
        const probe = await syncPullRemoteChangesNative(
          targetDir,
          next.deviceId || "rebind_conflict_probe",
          {},
        );
        const remoteOpCount = probe.remoteOpEntries?.length ?? probe.remoteOps.length;
        const hasRemoteData =
          probe.ready &&
          (probe.peerStates.length > 0 ||
            remoteOpCount > 0 ||
            Boolean(probe.e2eeRequired) ||
            Boolean(probe.hasUnreadableRemote));
        if (hasRemoteData) {
          const remoteProjIds = new Set<string>();
          const remoteTopicIds = new Set<string>();
          for (const peer of probe.peerStates) {
            try {
              const parsed = JSON.parse(peer.payload) as Partial<SyncDeviceState>;
              for (const p of parsed.projects || []) {
                if (p?.id && !p.deletedAt) remoteProjIds.add(p.id);
              }
              for (const r of parsed.requirements || []) {
                if (r?.id && !r.deletedAt) remoteTopicIds.add(r.id);
              }
            } catch {
              // Encrypted or unreadable peer state
            }
          }
          pendingSyncRebindConflict.value = {
            targetSyncDir: targetDir,
            pendingPatch: cleanPatch,
            isIsolatedCopy: Boolean(activeWorkspaceCopy.value),
            localProjectCount: projects.value.filter((p) => !p.deletedAt).length,
            localTopicCount: requirements.value.filter((r) => !r.deletedAt).length,
            remoteDeviceCount: Math.max(probe.peerStates.length, probe.e2eeRequired ? 1 : 0),
            remoteProjectCount: remoteProjIds.size,
            remoteTopicCount: remoteTopicIds.size,
            remoteOpCount,
            e2eeRequired: probe.e2eeRequired,
            hasUnreadableRemote: probe.hasUnreadableRemote,
          };
          showToast(msgText("syncRebindConflictBlockedToast"));
          return false;
        }
      } catch {
        // Proceed when sync folder does not exist yet
      }
    }

    pendingSyncRebindConflict.value = null;
    const enabledTurnedOff = cleanPatch.enabled === false && syncConfig.value.enabled;
    if (spaceChanged || securityChanged || enabledTurnedOff || cleanPatch.watermarks !== undefined) {
      syncConfigEpoch += 1;
    }
    syncConfig.value = next;
    if (syncConfig.value.enabled && !syncConfig.value.deviceId.trim()) {
      await ensureLocalDeviceId();
    }
    await saveState();
    rescheduleSyncPollTimer();
    if (syncConfig.value.enabled && syncConfig.value.syncDir.trim()) {
      void syncNow("config");
    } else {
      syncStatus.value = "idle";
      syncStatusMessage.value = "";
    }
    return true;
  }

  async function confirmSyncRebindConflict(): Promise<boolean> {
    const pending = pendingSyncRebindConflict.value;
    if (!pending) return false;
    pendingSyncRebindConflict.value = null;
    return configureSync(pending.pendingPatch, { confirmRebindConflict: true });
  }

  function cancelSyncRebindConflict(): void {
    pendingSyncRebindConflict.value = null;
  }

  async function setSyncPassphrase(passphrase: string): Promise<void> {
    syncConfigEpoch += 1;
    const hadExistingPassphrase = Boolean(syncHasPassphrase.value || syncConfig.value.e2eeEnabled);
    await saveSyncPassphraseNative(passphrase);
    syncHasPassphrase.value = true;
    syncConfig.value.e2eeEnabled = true;
    const nextEpoch = nextE2eeKeyEpochOnPassphraseSave(
      syncConfig.value.e2eeKeyEpoch,
      hadExistingPassphrase,
    );
    const rotated = nextEpoch > normalizeE2eeKeyEpoch(syncConfig.value.e2eeKeyEpoch);
    syncConfig.value.e2eeKeyEpoch = nextEpoch;
    const spaceKey = computeSyncSpaceKey(syncConfig.value.syncDir);
    if (spaceKey) {
      syncConfig.value.e2eeRequiredByDir = {
        ...(syncConfig.value.e2eeRequiredByDir || {}),
        [spaceKey]: true,
      };
    }
    syncConfigEpoch += 1;
    await saveState();
    if (rotated) {
      showToast(msgText("switchedToANewEncryptedLogSegment"));
    }
    if (syncConfig.value.enabled && syncConfig.value.syncDir.trim()) {
      void syncNow("e2ee");
    }
  }

  async function clearSyncPassphrase(): Promise<void> {
    syncConfigEpoch += 1;
    await deleteSyncPassphraseNative();
    syncHasPassphrase.value = false;
    syncConfig.value.e2eeEnabled = false;
    syncConfigEpoch += 1;
    await saveState();
  }

  async function resetSyncWatermarks(): Promise<void> {
    syncConfigEpoch += 1;
    const spaceKey = computeSyncSpaceKey(syncConfig.value.syncDir);
    if (spaceKey) {
      deferredSyncPatches.delete(spaceKey);
      quarantinedSyncEvents.delete(spaceKey);
    }
    const nextMap = { ...(syncConfig.value.watermarksByDir || {}) };
    const nextPosMap = { ...(syncConfig.value.streamPositionsByDir || {}) };
    if (spaceKey) {
      nextMap[spaceKey] = {};
      nextPosMap[spaceKey] = {};
    }
    syncConfig.value = {
      ...syncConfig.value,
      watermarks: {},
      watermarksByDir: nextMap,
      streamPositionsByDir: nextPosMap,
      lastSyncedAt: undefined,
    };
    await saveState();
    if (syncConfig.value.enabled && syncConfig.value.syncDir.trim()) {
      void syncNow("manual");
    }
  }

  async function syncNow(_reason: "manual" | "auto" | "boot" | "debounce" | "config" | "e2ee" = "manual"): Promise<void> {
    const normalizedBootDir = normalizeCloudSyncDir(syncConfig.value.syncDir);
    if (!syncConfig.value.enabled || !normalizedBootDir) return;
    if (normalizedBootDir !== syncConfig.value.syncDir) {
      syncConfig.value.syncDir = normalizedBootDir;
    }
    if (syncInFlight) {
      syncQueuedAfterFlight = true;
      return;
    }
    syncInFlight = true;
    syncStatus.value = "syncing";
    lastSyncPullAt = Date.now();

    const runEpoch = syncConfigEpoch;
    const snapshotSyncDir = normalizedBootDir;
    const snapshotSpaceKey = computeSyncSpaceKey(snapshotSyncDir);
    const pendingSyncOps = syncOutboxForSpace(syncOutboxes, snapshotSpaceKey);
    const snapshotE2ee = Boolean(syncConfig.value.e2eeEnabled);
    const snapshotWatermarks: Record<string, number> = { ...(syncConfig.value.watermarks || {}) };
    const isRunStillValid = (): boolean =>
      runEpoch === syncConfigEpoch &&
      Boolean(syncConfig.value.enabled) &&
      computeSyncSpaceKey(syncConfig.value.syncDir) === snapshotSpaceKey &&
      Boolean(syncConfig.value.e2eeEnabled) === snapshotE2ee;

    try {
      const deviceId = await ensureLocalDeviceId();
      if (!isRunStillValid()) {
        syncQueuedAfterFlight = true;
        return;
      }

      let passphrase = "";
      if (snapshotE2ee) {
        try {
          passphrase = await loadSyncPassphraseNative();
        } catch {
          syncStatus.value = "error";
          syncStatusMessage.value = msgText("e2EEEnabledLocalPassphraseMissingPlaintextUploads");
          return;
        }
        if (!passphrase) {
          syncStatus.value = "error";
          syncStatusMessage.value = msgText("e2EEEnabledEmptyPassphrasePlaintextUploadsBlocked");
          return;
        }
      }
      if (!isRunStillValid()) {
        syncQueuedAfterFlight = true;
        return;
      }

      // 1. Pull remote states & incremental ops
      const pull = await syncPullRemoteChangesNative(
        snapshotSyncDir,
        deviceId,
        snapshotWatermarks,
      );
      if (!isRunStillValid()) {
        syncQueuedAfterFlight = true;
        return;
      }
      if (!pull.ready) {
        syncStatus.value = "warning";
        syncStatusMessage.value = pull.warning || msgText("waitingForTheCloudSyncFolder");
        return;
      }

      const decodedPeerStates: SyncDeviceState[] = [];
      const pullWarnings: string[] = pull.warning ? [pull.warning] : [];
      for (const ps of pull.peerStates) {
        try {
          let raw = ps.payload;
          if (isEncryptedSyncEnvelope(raw)) {
            if (!passphrase) {
              pullWarnings.push(msgText("deviceUsesE2EEEnterTheSyncPassphrase", ps.deviceId));
              continue;
            }
            raw = await decryptSyncEnvelope(raw, passphrase);
          }
          const parsed = JSON.parse(raw) as SyncDeviceState;
          if (parsed && Array.isArray(parsed.projects) && Array.isArray(parsed.requirements)) {
            decodedPeerStates.push(parsed);
          }
        } catch {
          pullWarnings.push(msgText("couldNotDecryptOrParseStateFor", ps.deviceId));
        }
      }

      // Match local repos for unbound projects before merge
      const unboundHints = Array.from(
        new Set(
          decodedPeerStates
            .flatMap((s) => s.projects || [])
            .map((p) => p.repoHint?.trim())
            .filter((h): h is string => Boolean(h)),
        ),
      );
      const matchedRepos =
        unboundHints.length > 0 && syncConfig.value.devRoots.length > 0
          ? await syncMatchLocalReposNative(syncConfig.value.devRoots, unboundHints)
          : {};
      if (!isRunStillValid()) {
        syncQueuedAfterFlight = true;
        return;
      }

      const mergedState = mergeSyncStates({
        localProjects: projects.value,
        localRequirements: requirements.value,
        localProjectMemories: projectMemories.value,
        localPeerReviewsByMessageId: peerReviewsByMessageId,
        localTurnAdoptionsByChat: turnAdoptionsByChat,
        localProjectModelOverrides: projectModelOverrides,
        localTopicModelOverrides: topicModelOverrides,
        localProjectModelOverrideMeta: projectModelOverrideMeta,
        localTopicModelOverrideMeta: topicModelOverrideMeta,
        bots: bots.value,
        deletedMessages: deletedMessageTombstones,
        localProjectPaths,
        deletedProjects: deletedProjectTombstones,
        deletedRequirements: deletedRequirementTombstones,
        deletedProjectMemories: deletedMemoryTombstones,
        chatSystemPrompts,
        includeProjectBgByChat,
        shareGroupContextByChat,
        peerReplyPolicyByChat,
        remoteStates: decodedPeerStates,
        matchedRepos,
      });

      const priorTurnAdoptionsByChat: Record<string, Record<string, TurnAdoptionRecord>> =
        JSON.parse(JSON.stringify(turnAdoptionsByChat));
      const adoptionChangedChatIds = new Set<string>();
      for (const cid of new Set([
        ...Object.keys(priorTurnAdoptionsByChat),
        ...Object.keys(mergedState.turnAdoptionsByChat),
      ])) {
        if (
          JSON.stringify(priorTurnAdoptionsByChat[cid] || null) !==
          JSON.stringify(mergedState.turnAdoptionsByChat[cid] || null)
        ) {
          adoptionChangedChatIds.add(cid);
        }
      }
      for (const [revMsgId, revRec] of Object.entries(mergedState.peerReviewsByMessageId)) {
        if (!peerReviewsByMessageId[revMsgId] && revRec?.chatId && mergedState.turnAdoptionsByChat[revRec.chatId]) {
          adoptionChangedChatIds.add(revRec.chatId);
        }
      }

      if (mergedState.changed) {
        projects.value = mergedState.projects;
        requirements.value = mergedState.requirements;
        projectMemories.value = mergedState.projectMemories;
        clearReactiveRecord(peerReviewsByMessageId);
        Object.assign(peerReviewsByMessageId, mergedState.peerReviewsByMessageId);
        clearReactiveRecord(turnAdoptionsByChat);
        Object.assign(turnAdoptionsByChat, mergedState.turnAdoptionsByChat);
        clearReactiveRecord(projectModelOverrides);
        Object.assign(projectModelOverrides, mergedState.projectModelOverrides);
        clearReactiveRecord(topicModelOverrides);
        Object.assign(topicModelOverrides, mergedState.topicModelOverrides);
        clearReactiveRecord(projectModelOverrideMeta);
        Object.assign(projectModelOverrideMeta, mergedState.projectModelOverrideMeta);
        clearReactiveRecord(topicModelOverrideMeta);
        Object.assign(topicModelOverrideMeta, mergedState.topicModelOverrideMeta);
        Object.assign(localProjectPaths, mergedState.localProjectPaths);
        Object.assign(deletedProjectTombstones, mergedState.deletedProjects);
        Object.assign(deletedRequirementTombstones, mergedState.deletedRequirements);
        Object.assign(deletedMemoryTombstones, mergedState.deletedProjectMemories);
        Object.assign(chatSystemPrompts, mergedState.chatSystemPrompts);
        Object.assign(includeProjectBgByChat, mergedState.includeProjectBgByChat);
        Object.assign(shareGroupContextByChat, mergedState.shareGroupContextByChat);
        Object.assign(peerReplyPolicyByChat, mergedState.peerReplyPolicyByChat);
      }

      // SYNC-01: First replay any previously quarantined events that this version now understands,
      // then decode new remote incremental ops with 3-position tracking (applied <= safelySaved <= read).
      const priorQuarantine = quarantinedSyncEvents.get(snapshotSpaceKey) || [];
      const priorStreamPositions =
        syncConfig.value.streamPositionsByDir?.[snapshotSpaceKey] || {};
      const replayed = replayQuarantinedSyncEvents({
        quarantinedEvents: priorQuarantine,
        streamPositions: priorStreamPositions,
      });

      const {
        decodedOps: newlyDecodedOps,
        confirmedWatermarks,
        streamPositions,
        quarantinedEvents: nextQuarantineForSpace,
        hasPausedStreams,
        warnings: opWarnings,
      } = await decodeRemoteOpsWithStreamPositions({
        spaceKey: snapshotSpaceKey,
        initialWatermarks: snapshotWatermarks,
        initialPositions: replayed.updatedPositions,
        existingQuarantine: replayed.remainingQuarantine,
        pull,
        passphrase,
        persistQuarantine: async (events) => {
          quarantinedSyncEvents.set(
            snapshotSpaceKey,
            events.map((ev) => ({ ...ev })),
          );
          await saveState();
          return true;
        },
      });
      quarantinedSyncEvents.set(snapshotSpaceKey, nextQuarantineForSpace);
      const decodedOps = [...replayed.readyOps, ...newlyDecodedOps];
      for (const w of opWarnings) {
        if (!pullWarnings.includes(w)) pullWarnings.push(w);
      }
      if (!isRunStillValid()) {
        syncQueuedAfterFlight = true;
        return;
      }

      if (unassignedOps.length) pullWarnings.push(msgText("originalFolderUnknownOlderPendingRecordsRemain"));
      const remoteOps = [...(deferredSyncPatches.get(snapshotSpaceKey) || []), ...decodedOps];
      if (remoteOps.length) {
        const ids = new Set(remoteOps.map((op) => op.message?.id || op.targetId));
        const chats = new Set(remoteOps.map((op) => op.chatId || op.message?.chatId || "").filter(Boolean));
        for (const list of Object.values(messagesByChat)) {
          for (const m of list) ids.delete(m.id);
        }
        const history = await loadSyncMessages([...ids], [...chats]);
        if (!isRunStillValid()) throw new SyncEpochAbortedError();
        const input = { ...messagesByChat };
        const hidden = new Set<string>();
        const visible = new Set(Object.values(messagesByChat).flat().map((m) => m.id));
        for (const m of history) {
          if (visible.has(m.id)) continue;
          if (input[m.chatId] === messagesByChat[m.chatId]) {
            input[m.chatId] = [...(messagesByChat[m.chatId] || [])];
          }
          input[m.chatId].push(m);
          hidden.add(m.id);
        }
        const merged = mergeSyncMessages({
          messagesByChat: input,
          remoteOps,
          deletedMessageTombstones,
          bots: bots.value,
          knownPeerReviewIds: peerReviewsByMessageId,
        });
        const persistedById = new Map<string, ChatMessage>();
        for (const m of merged.upsertedMessages) {
          if (!isRunStillValid()) throw new SyncEpochAbortedError();
          if (isSuppressedByDeletionTombstone(m, deletedMessageTombstones)) continue;
          const liveRow = (messagesByChat[m.chatId] || []).find((x) => x.id === m.id);
          const candidate = liveRow ? reconcileConcurrentMessageUpdate(liveRow, m) : m;
          if (isSuppressedByDeletionTombstone(candidate, deletedMessageTombstones)) continue;
          if (!(await persistMessage(candidate))) {
            const [stored] = await loadSyncMessages([candidate.id], [candidate.chatId]);
            const matchesStored =
              Boolean(stored) &&
              stored.id === candidate.id &&
              stored.text === candidate.text &&
              (stored.updatedAt || stored.createdAt) === (candidate.updatedAt || candidate.createdAt) &&
              Boolean(stored.excludeFromContext) === Boolean(candidate.excludeFromContext) &&
              Boolean(stored.manualExcludeFromContext) === Boolean(candidate.manualExcludeFromContext) &&
              Boolean(stored.pinned) === Boolean(candidate.pinned) &&
              (stored.summary || "") === (candidate.summary || "");
            if (!matchesStored) {
              throw new Error(msgText("couldNotSaveSyncedMessagesSyncPosition"));
            }
          }
          // P1-02: If the user deleted this message locally while `persistMessage` was awaiting,
          // remove it from SQLite again and do not re-insert into memory.
          if (isSuppressedByDeletionTombstone(candidate, deletedMessageTombstones)) {
            await deletePersistedMessagesByIds(candidate.chatId, [candidate.id]);
            continue;
          }
          persistedById.set(candidate.id, candidate);
        }
        for (const [cid, delIds] of Object.entries(merged.deletedIdsByChat)) {
          if (!isRunStillValid()) throw new SyncEpochAbortedError();
          if (delIds.length) await deletePersistedMessagesByIds(cid, delIds);
        }
        // Apply only the changed rows and re-reconcile against any local edits or deletions
        // that arrived during async SQLite writes.
        const changed = new Map(persistedById);
        const rePersistNeeded: ChatMessage[] = [];
        for (const cid of merged.touchedChatIds) {
          const removed = new Set(merged.deletedIdsByChat[cid]);
          const current = messagesByChat[cid];
          delete authoritativeContextCache[cid];
          let winState = chatWindowStates[cid] || {
            ...createEmptyChatWindowState(),
            loaded: Boolean(current),
            oldestCursor:
              current && current.length > 0 ? makeMessageCursor(current[0]) : null,
            newestCursor:
              current && current.length > 0
                ? makeMessageCursor(current[current.length - 1])
                : null,
          };
          let rows = (current || [])
            .filter((m) => !removed.has(m.id) && !isSuppressedByDeletionTombstone(m, deletedMessageTombstones))
            .map((m) => {
              const update = changed.get(m.id);
              changed.delete(m.id);
              if (!update || isSuppressedByDeletionTombstone(update, deletedMessageTombstones)) return m;
              const reconciled = reconcileConcurrentMessageUpdate(m, update);
              if (reconciled !== update) rePersistNeeded.push(reconciled);
              return reconciled;
            });
          rows = sortAndDedupeMessages(rows);
          winState = {
            ...winState,
            oldestCursor: rows.length > 0 ? makeMessageCursor(rows[0]) : null,
            newestCursor: rows.length > 0 ? makeMessageCursor(rows[rows.length - 1]) : null,
          };
          for (const m of merged.messagesByChat[cid]) {
            const nextRow = changed.get(m.id) || m;
            if (
              changed.has(m.id) &&
              !hidden.has(m.id) &&
              !isSuppressedByDeletionTombstone(nextRow, deletedMessageTombstones)
            ) {
              if (current) {
                const applied = applyLiveUpsertToWindow(rows, winState, nextRow);
                rows = applied.messages;
                winState = applied.state;
              } else {
                rows.push(nextRow);
              }
            }
          }
          if (current || rows.length) {
            messagesByChat[cid] = sortAndDedupeMessages(rows);
            if (current) {
              chatWindowStates[cid] = winState;
            }
          }
          if (chatOutlineByChat[cid] || activeChatId.value === cid) {
            void refreshChatOutline(cid);
          }
        }
        for (const reconciled of rePersistNeeded) {
          if (!isRunStillValid()) throw new SyncEpochAbortedError();
          if (isSuppressedByDeletionTombstone(reconciled, deletedMessageTombstones)) continue;
          await persistMessage(reconciled);
        }
        for (const [id, ts] of Object.entries(merged.deletedMessageTombstones)) {
          if (!deletedMessageTombstones[id] || Date.parse(ts) > Date.parse(deletedMessageTombstones[id])) {
            deletedMessageTombstones[id] = ts;
          }
        }
        // Deferred patches and their read offsets share one persisted state record.
        deferredSyncPatches.set(snapshotSpaceKey, merged.deferredPatches);
        if (merged.deferredPatches.length) pullWarnings.push(msgText("someEditsAreWaitingForTheOriginal"));
        for (const cid of merged.touchedChatIds) {
          if (turnAdoptionsByChat[cid]) {
            adoptionChangedChatIds.add(cid);
          }
        }
      }

      // BUG-06, BUG-11 & BUG-13: Reconcile messages against merged turnAdoptionsByChat across
      // open/persisted chats and both in-window & out-of-window message ranges identically.
      for (const cid of adoptionChangedChatIds) {
        if (!isRunStillValid()) throw new SyncEpochAbortedError();
        const chatAdoptions = turnAdoptionsByChat[cid];
        const priorChatAdoptions = priorTurnAdoptionsByChat[cid];
        const currentMem = messagesByChat[cid];
        const referencedIds = new Set<string>();
        for (const rec of Object.values(chatAdoptions || {})) {
          if (rec.adoptedMessageId) referencedIds.add(rec.adoptedMessageId);
          for (const pid of rec.autoExcludedIds || []) {
            if (pid) referencedIds.add(pid);
          }
        }
        for (const priorRec of Object.values(priorChatAdoptions || {})) {
          if (priorRec.adoptedMessageId) referencedIds.add(priorRec.adoptedMessageId);
          for (const pid of priorRec.autoExcludedIds || []) {
            if (pid) referencedIds.add(pid);
          }
        }
        const memIds = new Set((currentMem || []).map((m) => m.id));
        const missingIds = [...referencedIds].filter((id) => !memIds.has(id));
        const loadedMissing = missingIds.length > 0 ? await loadSyncMessages(missingIds, [cid]) : [];
        if (!isRunStillValid()) throw new SyncEpochAbortedError();
        const sourceRows = [...(currentMem || []), ...loadedMissing.filter((m) => !memIds.has(m.id))];
        delete authoritativeContextCache[cid];
        if (sourceRows.length === 0) continue;
        const { messages: reconciledRows } = reconcileMessagesWithTurnAdoptions(
          sourceRows,
          chatAdoptions,
          deletedMessageTombstones,
          {
            knownPeerReviewIds: peerReviewsByMessageId,
            priorTurnAdoptions: priorChatAdoptions,
          },
        );
        const origById = new Map(sourceRows.map((m) => [m.id, m]));
        let chatRowsChanged = false;
        const reconciledById = new Map<string, ChatMessage>();
        for (const row of reconciledRows) {
          const orig = origById.get(row.id);
          if (orig && row !== orig && !isSuppressedByDeletionTombstone(row, deletedMessageTombstones)) {
            await persistMessage(row);
            reconciledById.set(row.id, row);
            chatRowsChanged = true;
          }
        }
        if (chatRowsChanged) {
          delete authoritativeContextCache[cid];
          if (messagesByChat[cid]) {
            messagesByChat[cid] = messagesByChat[cid].map((m) => reconciledById.get(m.id) || m);
          }
          if (chatOutlineByChat[cid] || activeChatId.value === cid) {
            void refreshChatOutline(cid);
          }
        }
      }

      if (!isRunStillValid()) {
        syncQueuedAfterFlight = true;
        return;
      }

      // P1-03: Persist space-level E2EE requirement once observed, and fail-closed whenever
      // remote encryption is required or remote state/logs are temporarily unreadable.
      const remoteRequiresE2ee = detectRemoteEncryptionRequirement(pull);
      const knownSpaceE2ee = Boolean(
        snapshotSpaceKey && syncConfig.value.e2eeRequiredByDir?.[snapshotSpaceKey],
      );
      if (snapshotSpaceKey && (remoteRequiresE2ee || snapshotE2ee) && !knownSpaceE2ee) {
        syncConfig.value.e2eeRequiredByDir = {
          ...(syncConfig.value.e2eeRequiredByDir || {}),
          [snapshotSpaceKey]: true,
        };
      }
      const uploadGuard = shouldPausePlaintextUpload({
        pull,
        snapshotE2ee,
        passphrase,
        spaceE2eeRequired: knownSpaceE2ee || remoteRequiresE2ee,
      });
      if (uploadGuard.blocked) {
        if (!pullWarnings.includes(uploadGuard.reason)) pullWarnings.push(uploadGuard.reason);
        const nextWatermarksByDir = { ...(syncConfig.value.watermarksByDir || {}) };
        const nextPositionsByDir = { ...(syncConfig.value.streamPositionsByDir || {}) };
        if (snapshotSpaceKey) {
          nextWatermarksByDir[snapshotSpaceKey] = { ...confirmedWatermarks };
          nextPositionsByDir[snapshotSpaceKey] = { ...streamPositions };
        }
        syncConfig.value.watermarks = { ...confirmedWatermarks };
        syncConfig.value.watermarksByDir = nextWatermarksByDir;
        syncConfig.value.streamPositionsByDir = nextPositionsByDir;
        await saveState();
        syncStatus.value = "warning";
        syncStatusMessage.value = pullWarnings.join("；");
        return;
      }

      // 2. Push local ops outbox (acknowledge & remove ONLY after successful write!) & local device state snapshot
      if (pendingSyncOps.length > 0) {
        const ym = new Date().toISOString().slice(0, 7);
        const opsFile = buildSyncOpsFileName(
          ym,
          snapshotE2ee ? syncConfig.value.e2eeKeyEpoch : undefined,
        );
        const {
          sentOpIds,
          outLines,
          heldLocalOnlyOpIds,
          hasMoreSendable,
        } = await prepareSyncOutboxBatch(pendingSyncOps, {
          deviceId,
          snapshotE2ee,
          isStillValid: isRunStillValid,
          passphrase,
          maxBatchSize: 500,
        });
        if (heldLocalOnlyOpIds.length > 0) {
          const heldWarn = msgText("syncLocalOnlyIncompatibleHeld", heldLocalOnlyOpIds.length);
          if (!pullWarnings.includes(heldWarn)) pullWarnings.push(heldWarn);
        }
        if (!isRunStillValid()) {
          syncQueuedAfterFlight = true;
          return;
        }
        if (outLines.length > 0) {
          await syncAppendDeviceOpsNative(snapshotSyncDir, deviceId, opsFile, outLines);
        }
        // Persist deletion tombstones before discarding their recovery records.
        const sentSet = new Set(sentOpIds);
        const sentHadDelete = pendingSyncOps.some(
          (op) => sentSet.has(op.opId) && op.op === "delete_message",
        );
        const legacy = legacyOutboxes.get(snapshotSpaceKey);
        if (legacy?.length) acknowledgeSyncOutbox(legacy, sentOpIds);
        if (legacy || sentHadDelete) {
          await saveState();
          if (!legacy?.length) legacyOutboxes.delete(snapshotSpaceKey);
        }
        if (sentOpIds.length > 0) {
          await ackSyncJournal(sentOpIds);
          acknowledgeSyncOutbox(pendingSyncOps, sentOpIds);
        }
        // BUG-02: Only schedule an immediate follow-up sync when sendable items remain (or new ops arrived
        // during write); held local-only incompatible ops must NOT trigger an infinite 3s retry loop!
        const heldSet = new Set(heldLocalOnlyOpIds);
        if (hasMoreSendable || pendingSyncOps.some((op) => !heldSet.has(op.opId))) {
          syncQueuedAfterFlight = true;
        }
      }

      if (!isRunStillValid()) {
        syncQueuedAfterFlight = true;
        return;
      }

      const { handleByBotId: syncHandleByBotId } = buildBotHandleLookup(bots.value, botRuntime);
      const localSnapshot = buildSyncStateSnapshot({
        deviceId,
        projects: projects.value,
        requirements: requirements.value,
        deletedProjects: deletedProjectTombstones,
        deletedRequirements: deletedRequirementTombstones,
        chatSystemPrompts,
        includeProjectBgByChat,
        shareGroupContextByChat,
        projectModelOverrides,
        topicModelOverrides,
        projectModelOverrideMeta,
        topicModelOverrideMeta,
        peerReplyPolicyByChat,
        turnAdoptionsByChat,
        projectMemories: projectMemories.value,
        deletedProjectMemories: deletedMemoryTombstones,
        peerReviewsByMessageId,
        bots: bots.value,
        botHandleLookup: syncHandleByBotId,
      });
      const stateJson = JSON.stringify(localSnapshot);
      const statePayload = await encodeSyncPayloadForWrite(stateJson, {
        snapshotE2ee,
        isStillValid: isRunStillValid,
        passphrase,
      });
      if (!isRunStillValid()) {
        syncQueuedAfterFlight = true;
        return;
      }
      await syncWriteDeviceStateNative(snapshotSyncDir, deviceId, statePayload);

      if (!isRunStillValid()) {
        syncQueuedAfterFlight = true;
        return;
      }

      const nextWatermarksByDir = { ...(syncConfig.value.watermarksByDir || {}) };
      const nextPositionsByDir = { ...(syncConfig.value.streamPositionsByDir || {}) };
      if (snapshotSpaceKey) {
        nextWatermarksByDir[snapshotSpaceKey] = { ...confirmedWatermarks };
        nextPositionsByDir[snapshotSpaceKey] = { ...streamPositions };
      }
      syncConfig.value.watermarks = { ...confirmedWatermarks };
      syncConfig.value.watermarksByDir = nextWatermarksByDir;
      syncConfig.value.streamPositionsByDir = nextPositionsByDir;
      syncConfig.value.lastSyncedAt = new Date().toISOString();
      await saveState();

      if (pullWarnings.length > 0 || hasPausedStreams) {
        syncStatus.value = "warning";
        syncStatusMessage.value = pullWarnings.join("；");
      } else {
        syncStatus.value = "synced";
        syncStatusMessage.value = "";
      }
    } catch (err) {
      if (err instanceof SyncEpochAbortedError) {
        syncQueuedAfterFlight = true;
      } else {
        syncStatus.value = "error";
        syncStatusMessage.value = err instanceof Error ? err.message : String(err);
      }
    } finally {
      syncInFlight = false;
      if (syncQueuedAfterFlight) {
        syncQueuedAfterFlight = false;
        if (syncConfig.value.enabled && syncConfig.value.syncDir.trim()) {
          scheduleSyncPush();
        }
      }
    }
  }

  async function deleteRequirement(requirementId: string): Promise<void> {
    const req = requirements.value.find((r) => r.id === requirementId);
    if (!req) return;
    const now = new Date().toISOString();
    deletedRequirementTombstones[requirementId] = now;

    abortChatExecution(req.chatId, req.groupId);
    requirements.value = requirements.value.filter((r) => r.id !== requirementId);
    delete messagesByChat[req.chatId];
    clearChatHistoryCaches(req.chatId);
    purgeChatScopedReviewsAndAdoptions(req.chatId);
    delete unreadByChat[req.chatId];
    delete cancelPhaseByChat[req.chatId];
    delete chatSystemPrompts[req.chatId];
    delete includeProjectBgByChat[req.chatId];
    delete shareGroupContextByChat[req.chatId];
    delete peerReplyPolicyByChat[req.chatId];
    delete topicModelOverrides[req.chatId];
    delete topicReasoningOverrides[req.chatId];
    delete stagedExtractedDocsByChat[req.chatId];
    if (docExtractModalState.value?.chatId === req.chatId) {
      closeDocExtractModal();
    }
    delete chatDraftsByChat[req.chatId];
    if (!activeWorkspaceCopy.value) writeEmergencyDraftsMirror(chatDraftsByChat);
    writeLockCoordinator.discardRequirementState(req.projectId, req.id, req.chatId);
    if (projectLocks[req.projectId]?.requirement_id === req.id) {
      await releaseProjectWriteLock(req.projectId, req.id);
      delete projectLocks[req.projectId];
    }
    await deletePersistedMessagesForChat(req.chatId);

    if (pendingExternalSend.value?.chatId === req.chatId) {
      pendingExternalSend.value = null;
    }
    stopMeetingReport(req.chatId, true);
    stopQuickJudge(req.chatId, true);
    if (meetingReportModalState.value?.chatId === req.chatId) {
      meetingReportModalState.value = null;
    }
    if (judgeModalState.value?.chatId === req.chatId) {
      judgeModalState.value = null;
    }

    if (
      activeTarget.value?.kind === "requirement" &&
      activeTarget.value.requirementId === requirementId
    ) {
      if (!req.groupId.startsWith("dm:") && groups.value.some((g) => g.id === req.groupId)) {
        activeGroupScope.value = req.groupId;
      }
      resetAiFilter();
      exitMessageSelectMode();
      activeTarget.value = null;
      replyDraft.value = null;
      lockConflictNotice.value = null;
      highlightedMessageId.value = null;
    }

    await saveState();
    scheduleSyncPush();
  }

  async function deleteProject(projectId: string): Promise<void> {
    const proj = projects.value.find((p) => p.id === projectId);
    if (!proj) return;
    const now = new Date().toISOString();
    deletedProjectTombstones[projectId] = now;
    delete localProjectPaths[projectId];

    const projReqs = requirements.value.filter((r) => r.projectId === projectId);
    for (const req of projReqs) {
      abortChatExecution(req.chatId, req.groupId);
    }
    projects.value = projects.value.filter((p) => p.id !== projectId);
    requirements.value = requirements.value.filter((r) => r.projectId !== projectId);

    for (const req of projReqs) {
      writeLockCoordinator.discardRequirementState(projectId, req.id, req.chatId);
    }
    if (projectLocks[projectId]) {
      await releaseProjectWriteLock(projectId, "*");
      delete projectLocks[projectId];
    }
    if (lockConflictNotice.value?.projectId === projectId) {
      lockConflictNotice.value = null;
    }

    for (const req of projReqs) {
      delete messagesByChat[req.chatId];
      clearChatHistoryCaches(req.chatId);
      purgeChatScopedReviewsAndAdoptions(req.chatId);
      delete unreadByChat[req.chatId];
      delete cancelPhaseByChat[req.chatId];
      delete chatSystemPrompts[req.chatId];
      delete includeProjectBgByChat[req.chatId];
      delete shareGroupContextByChat[req.chatId];
      delete peerReplyPolicyByChat[req.chatId];
      delete topicModelOverrides[req.chatId];
      delete topicReasoningOverrides[req.chatId];
      delete stagedExtractedDocsByChat[req.chatId];
      if (docExtractModalState.value?.chatId === req.chatId) {
        closeDocExtractModal();
      }
      await deletePersistedMessagesForChat(req.chatId);
      deletedRequirementTombstones[req.id] = now;
    }
    delete projectModelOverrides[projectId];
    for (const mem of projectMemories.value) {
      if (mem.projectId === projectId) {
        deletedMemoryTombstones[mem.id] = now;
      }
    }
    projectMemories.value = projectMemories.value.filter((m) => m.projectId !== projectId);
    if (projectMemoryModalProjectId.value === projectId) {
      projectMemoryModalProjectId.value = null;
    }

    if (
      activeTarget.value?.kind === "requirement" &&
      activeTarget.value.projectId === projectId
    ) {
      await selectProjectHome(proj.groupId);
    }

    await saveState();
    scheduleSyncPush();
  }

  function normalizeDirKey(dir: string): string {
    return dir.trim().replace(/[\\/]+$/, "").toLowerCase();
  }

  async function scanLocalAiProjects(extraScanDir?: string): Promise<DiscoveredAiProject[]> {
    return discoverLocalAiProjects(extraScanDir);
  }

  async function importDiscoveredAiProjects(
    items: DiscoveredAiProject[],
    allowWrite: boolean,
  ): Promise<number> {
    if (items.length === 0) return 0;
    const existingDirs = new Set(
      scopedProjects.value
        .map((p) => normalizeDirKey(p.workDir))
        .filter((k) => k.length > 0),
    );

    const now = new Date().toISOString();
    let importedCount = 0;
    let lastCreatedReqId: string | null = null;

    for (const item of items) {
      const dirKey = normalizeDirKey(item.work_dir);
      if (!dirKey || existingDirs.has(dirKey)) {
        continue;
      }
      existingDirs.add(dirKey);

      const projId = createId("proj");
      const proj: ProjectItem = {
        id: projId,
        groupId: projectScope.value,
        name: item.name.trim() || msgText("importedProject"),
        icon: item.icon || "📁",
        workDir: item.work_dir.trim(),
        background: item.suggested_background,
        writeDirs: allowWrite ? [item.work_dir.trim()] : [],
        archived: false,
        createdAt: now,
        updatedAt: now,
      };
      projects.value.push(proj);

      const reqId = createId("req");
      const req: RequirementItem = {
        id: reqId,
        projectId: projId,
        groupId: proj.groupId,
        title: msgText("defaultTopic"),
        icon: "💬",
        status: "active",
        chatId: requirementChatId(proj.groupId, projId, reqId),
        createdAt: now,
        updatedAt: now,
      };
      requirements.value.push(req);
      lastCreatedReqId = reqId;
      importedCount += 1;
    }

    if (importedCount > 0) {
      if (!projectScope.value.startsWith("dm:")) {
        groupFoldedById[projectScope.value] = false;
      }
      await saveState();
      if (lastCreatedReqId) {
        await selectRequirement(lastCreatedReqId);
      }
      showToast(msgText("importedLocalAIProjects", importedCount));
    } else {
      showToast(msgText("allSelectedProjectsAreAlreadyInThe"));
    }
    return importedCount;
  }

  // --- Attachment / File helpers ---
  function getAttachmentPreviewUrl(att: AttachmentMeta): string {
    if (att.url && att.url.startsWith("data:image/")) {
      return att.url;
    }
    return "";
  }

  async function openAttachmentOrProjectFile(att: AttachmentMeta): Promise<void> {
    try {
      if (att.project_ref) {
        const proj = projects.value.find((p) => p.id === att.project_ref?.project_id);
        if (proj?.workDir) {
          await openProjectFileNative(proj.workDir, att.project_ref.rel_path);
          return;
        }
      }
      showToast(msgText("cannotOpenFileBotDisconnected"));
    } catch (err) {
      showToast(err instanceof Error ? err.message : msgText("couldNotOpenFile"));
    }
  }

  async function refreshExtensions(workDir?: string): Promise<void> {
    loadingExtensions.value = true;
    try {
      const targetWorkDir = workDir ?? activeProject.value?.workDir;
      const [cfg, detected, skillList, mcpList, agentsMd] = await Promise.all([
        getExtensionsConfigNative(),
        detectCommonExtensionPathsNative(),
        listSkillsNative(targetWorkDir),
        listMcpServersNative().catch(() => [] as McpServerSummary[]),
        readAgentsMdNative(targetWorkDir).catch(
          () =>
            ({
              enabled: true,
              global: null,
              project: null,
              combinedContent: "",
            }) as AgentsMdBundle,
        ),
      ]);
      extensionsConfig.value = {
        ...cfg,
        agentsMdEnabled: cfg.agentsMdEnabled !== false,
        agentsMdPath: cfg.agentsMdPath || "",
        includeProjectAgentsMd: cfg.includeProjectAgentsMd !== false,
        disabledMcpServers: (cfg.disabledMcpServers || []).map((k) =>
          k.startsWith("mayflower::") ? `moonstone::${k.slice("mayflower::".length)}` : k,
        ),
      };
      detectedExtensionPaths.value = detected;
      skills.value = skillList;
      mcpServers.value = mcpList;
      agentsMdBundle.value = agentsMd;
    } catch {
      // Keep previous extension snapshot on transient errors
    } finally {
      loadingExtensions.value = false;
    }
  }

  async function saveExtensionsConfig(next: ExtensionsConfig): Promise<void> {
    const saved = await saveExtensionsConfigNative(next);
    extensionsConfig.value = saved;
    await refreshExtensions(activeProject.value?.workDir);
  }

  async function toggleSkillEnabled(name: string): Promise<void> {
    const key = name.trim().toLowerCase();
    if (!key) return;
    const disabled = new Set(extensionsConfig.value.disabledSkills.map((s) => s.toLowerCase()));
    if (disabled.has(key)) {
      disabled.delete(key);
    } else {
      disabled.add(key);
    }
    await saveExtensionsConfig({
      ...extensionsConfig.value,
      disabledSkills: Array.from(disabled),
    });
  }

  async function toggleMcpServerEnabled(serverKeyOrName: string): Promise<void> {
    const clean = serverKeyOrName.trim();
    if (!clean) return;
    const srv =
      mcpServers.value.find((s) => s.key === clean) ||
      mcpServers.value.find((s) => s.name === clean);
    const key = srv?.key || clean;
    const disabled = new Set(extensionsConfig.value.disabledMcpServers);
    if (srv && disabled.has(srv.name)) {
      disabled.delete(srv.name);
      for (const other of mcpServers.value) {
        if (other.name === srv.name && other.key !== key) {
          disabled.add(other.key);
        }
      }
    } else if (disabled.has(key)) {
      disabled.delete(key);
    } else {
      disabled.add(key);
    }
    await saveExtensionsConfig({
      ...extensionsConfig.value,
      disabledMcpServers: Array.from(disabled),
    });
  }

  async function keepOnlyMcpServer(serverKey: string): Promise<void> {
    const target = mcpServers.value.find((s) => s.key === serverKey);
    if (!target) return;
    const lowerName = target.name.toLowerCase();
    const disabled = new Set(extensionsConfig.value.disabledMcpServers);
    disabled.delete(target.key);
    disabled.delete(target.name);
    for (const srv of mcpServers.value) {
      if (srv.key !== target.key && srv.name.toLowerCase() === lowerName) {
        disabled.add(srv.key);
      }
    }
    await saveExtensionsConfig({
      ...extensionsConfig.value,
      disabledMcpServers: Array.from(disabled),
    });
  }

  async function setMcpSourceAllEnabled(sourceId: string, enable: boolean): Promise<void> {
    const items = mcpServers.value.filter(
      (s) => s.sourceId === sourceId && !s.configDisabled && !s.configError,
    );
    if (items.length === 0) return;
    const disabled = new Set(extensionsConfig.value.disabledMcpServers);
    for (const item of items) {
      if (disabled.has(item.name)) {
        disabled.delete(item.name);
        for (const other of mcpServers.value) {
          if (other.name === item.name && other.sourceId !== sourceId) {
            disabled.add(other.key);
          }
        }
      }
      if (enable) {
        disabled.delete(item.key);
      } else {
        disabled.add(item.key);
      }
    }
    await saveExtensionsConfig({
      ...extensionsConfig.value,
      disabledMcpServers: Array.from(disabled),
    });
  }

  async function upsertMcpSource(entry: McpSourceEntry): Promise<void> {
    const cleanPath = entry.path.trim();
    if (!cleanPath) return;
    const existing = extensionsConfig.value.mcpSources || [];
    const idx = existing.findIndex(
      (s) => s.path.trim().toLowerCase() === cleanPath.toLowerCase() || s.id === entry.id,
    );
    const nextSources =
      idx >= 0
        ? existing.map((s, i) => (i === idx ? { ...s, ...entry, path: cleanPath } : s))
        : [...existing, { ...entry, path: cleanPath }];
    await saveExtensionsConfig({
      ...extensionsConfig.value,
      mcpSources: nextSources,
    });
  }

  async function toggleMcpSourceEnabled(sourceId: string): Promise<void> {
    const existing = extensionsConfig.value.mcpSources || [];
    const nextSources = existing.map((s) =>
      s.id === sourceId ? { ...s, enabled: !s.enabled } : s,
    );
    await saveExtensionsConfig({
      ...extensionsConfig.value,
      mcpSources: nextSources,
    });
  }

  async function removeMcpSource(sourceId: string): Promise<void> {
    const existing = extensionsConfig.value.mcpSources || [];
    const nextSources = existing.filter((s) => s.id !== sourceId);
    const nextDisabled = extensionsConfig.value.disabledMcpServers.filter(
      (k) => !k.startsWith(`${sourceId}::`),
    );
    await saveExtensionsConfig({
      ...extensionsConfig.value,
      mcpSources: nextSources,
      disabledMcpServers: nextDisabled,
    });
  }

  async function probeMcpServer(serverKeyOrName: string): Promise<McpProbeResult> {
    const res = await probeMcpServerNative(serverKeyOrName);
    mcpProbeResults[serverKeyOrName] = res;
    if (res.serverKey) {
      mcpProbeResults[res.serverKey] = res;
    }
    return res;
  }

  async function openExtensionPath(
    targetKind: "extensions_config" | "mcp_config" | "skills_dir" | "agents_md",
    pathOverride?: string,
  ): Promise<void> {
    try {
      await openExtensionPathNative(targetKind, pathOverride);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 4500);
    }
  }

  async function checkAppUpdate(opts?: { silent?: boolean }): Promise<AppUpdateCheckInfo | null> {
    const silent = opts?.silent ?? false;
    if (checkingAppUpdate.value || installingAppUpdate.value) {
      if (!silent && appUpdateInfo.value?.update_available) {
        appUpdateModalOpen.value = true;
      }
      return appUpdateInfo.value;
    }
    checkingAppUpdate.value = true;
    if (!silent) {
      appUpdateError.value = null;
    }
    try {
      const info = await checkAppUpdateNative(appVersion.value);
      if (info.current_version) {
        appVersion.value = info.current_version;
      }
      appUpdateInfo.value = info;
      appUpdateLastStatus.value = info.update_available ? "available" : "latest";

      if (info.update_available) {
        if (!silent) {
          appUpdateModalOpen.value = true;
        }
      } else if (!silent) {
        showToast(msgText("youHaveTheLatestVersionV", appVersion.value));
      }
      return info;
    } catch (err) {
      if (!silent && appUpdateInfo.value?.update_available) {
        appUpdateLastStatus.value = "available";
        appUpdateModalOpen.value = true;
        return appUpdateInfo.value;
      }
      appUpdateLastStatus.value = "error";
      if (!silent) {
        showToast(err instanceof Error ? msgText("updateCheckFailed", err.message) : msgText("updateCheckError"));
      }
      return null;
    } finally {
      checkingAppUpdate.value = false;
    }
  }

  function openAppUpdateModal(): void {
    appUpdateError.value = null;
    appUpdateModalOpen.value = true;
  }

  async function triggerOneClickAppUpdate(): Promise<void> {
    const info = appUpdateInfo.value;
    if (!info || !info.update_available) return;
    appUpdateError.value = null;
    appUpdateModalOpen.value = true;
    if (!installingAppUpdate.value) {
      await startAppAutoUpdate();
    }
  }

  function closeAppUpdateModal(): void {
    if (installingAppUpdate.value) return;
    appUpdateModalOpen.value = false;
  }

  async function openAppReleasePage(): Promise<void> {
    const url =
      appUpdateInfo.value?.release_url || "https://github.com/rshun/moonstone/releases/latest";
    try {
      await openExternalUrlNative(url);
    } catch (err) {
      showToast(err instanceof Error ? err.message : msgText("couldNotOpenGitHubReleases"));
    }
  }

  async function startAppAutoUpdate(): Promise<void> {
    const info = appUpdateInfo.value;
    if (!info || !info.update_available || installingAppUpdate.value) return;

    if (!info.can_auto_install || !info.download_url || !info.asset_name) {
      await openAppReleasePage();
      return;
    }

    if (draftSaveTimer !== null) {
      clearTimeout(draftSaveTimer);
      draftSaveTimer = null;
    }
    try {
      await saveState();
    } catch {
      // Best-effort state flush prior to auto-exit installer handoff
    }

    installingAppUpdate.value = true;
    appUpdateError.value = null;
    appUpdateProgress.value = {
      phase: "downloading",
      downloaded_bytes: 0,
      total_bytes: info.asset_size || 0,
      percent: 1,
      message: msgText("connectingToGitHubToDownloadTheInstaller"),
    };

    try {
      await downloadAndInstallAppUpdateNative(
        {
          downloadUrl: info.download_url,
          assetName: info.asset_name,
          expectedSize: info.asset_size ?? null,
          expectedSha256: info.sha256 ?? null,
        },
        (progress) => {
          appUpdateProgress.value = progress;
        },
      );
    } catch (err) {
      appUpdateError.value = err instanceof Error ? err.message : msgText("automaticDownloadOrInstallationFailed");
      installingAppUpdate.value = false;
    }
  }

  let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;

  function scheduleDraftStateFlush(): void {
    if (draftSaveTimer !== null) {
      clearTimeout(draftSaveTimer);
    }
    draftSaveTimer = setTimeout(() => {
      draftSaveTimer = null;
      void saveState();
    }, 350);
  }

  function upsertChatDraft(
    chatId: string,
    draftInput: Partial<PersistedChatDraft>,
    immediateFlush = false,
  ): void {
    const cid = (chatId || "").trim();
    if (!cid) return;
    const normalized = sanitizePersistedChatDraft(
      {
        ...draftInput,
        chatId: cid,
        updatedAt: new Date().toISOString(),
      },
      cid,
    );
    if (!normalized) {
      if (cid in chatDraftsByChat) {
        delete chatDraftsByChat[cid];
        if (!activeWorkspaceCopy.value) writeEmergencyDraftsMirror(chatDraftsByChat);
        if (immediateFlush) {
          void saveState();
        } else {
          scheduleDraftStateFlush();
        }
      }
      return;
    }
    chatDraftsByChat[cid] = normalized;
    if (!activeWorkspaceCopy.value) writeEmergencyDraftsMirror(chatDraftsByChat);
    if (immediateFlush) {
      if (draftSaveTimer !== null) {
        clearTimeout(draftSaveTimer);
        draftSaveTimer = null;
      }
      void saveState();
    } else {
      scheduleDraftStateFlush();
    }
  }

  function clearChatDraft(chatId: string, immediateFlush = false): void {
    const cid = (chatId || "").trim();
    if (!cid || !(cid in chatDraftsByChat)) return;
    delete chatDraftsByChat[cid];
    if (!activeWorkspaceCopy.value) writeEmergencyDraftsMirror(chatDraftsByChat);
    if (immediateFlush) {
      if (draftSaveTimer !== null) {
        clearTimeout(draftSaveTimer);
        draftSaveTimer = null;
      }
      void saveState();
    } else {
      scheduleDraftStateFlush();
    }
  }

  async function restoreValidatedChatDraft(chatId: string): Promise<ValidatedRestoredDraft> {
    const cid = (chatId || "").trim();
    const rawDraft = cid ? chatDraftsByChat[cid] : undefined;
    const req = requirements.value.find((r) => r.chatId === cid);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : null;
    const workDir = proj?.workDir?.trim() || "";
    const enabledSet = new Set(skills.value.filter((s) => s.enabled).map((s) => s.name));

    const validated = await validateRestoredChatDraft({
      draft: rawDraft,
      projectWorkDir: workDir,
      enabledSkillNames: skills.value.length > 0 ? enabledSet : undefined,
      verifyProjectFile: async (dir, relPath) => {
        if (!isTauriRuntime()) {
          try {
            await readProjectFileNative(dir, relPath);
            return true;
          } catch (err) {
            if (err instanceof ProjectFileMissing) return false;
            // In pure browser preview without mocks, keep the reference unless workDir was unlinked
            return Boolean(dir);
          }
        }
        try {
          await readProjectFileNative(dir, relPath);
          return true;
        } catch {
          return false;
        }
      },
    });

    if (validated.missingAttachmentNames.length > 0 && cid) {
      // Prune stale transient/missing attachments from the stored record so we only alert once
      upsertChatDraft(
        cid,
        {
          chatId: cid,
          text: validated.text,
          projectFiles: validated.validProjectFiles,
          skillNames: validated.skillNames,
          transientLocalFileNames: [],
          replyTo: validated.replyTo,
          overridePeerPolicy: validated.overridePeerPolicy,
          selectedGroupBotIds: validated.selectedGroupBotIds,
        },
        true,
      );
      showToast(
        msgText("draftMissingAttachmentsToast", validated.missingAttachmentNames.join(", ")),
        5000,
      );
    }

    return validated;
  }

  // ============================================================================
  // SAFE-01: Manual Backup, Storage Footprint & Isolated Restored Copy Switching
  // ============================================================================

  async function refreshStorageFootprint(): Promise<StorageFootprintSummary> {
    loadingStorageFootprint.value = true;
    try {
      const fp = await inspectStorageFootprintNative();
      storageFootprint.value = fp;
      return fp;
    } finally {
      loadingStorageFootprint.value = false;
    }
  }

  async function refreshRestoredCopies(): Promise<RestoredCopySummary[]> {
    const list = await listRestoredCopiesNative();
    restoredCopies.value = list;
    return list;
  }

  function buildDefaultBackupFileName(): string {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `moonstone-backup-${stamp}.mbkp`;
  }

  async function createWorkbenchBackup(opts?: {
    filePath?: string;
    includeUsageLedger?: boolean;
    allowPartial?: boolean;
  }): Promise<BackupCreateResult | null> {
    const targetPath = opts?.filePath?.trim() || (await pickBackupSavePathNative(buildDefaultBackupFileName()));
    if (!targetPath) return null;
    const created = await createWorkbenchBackupNative(
      targetPath,
      Boolean(opts?.includeUsageLedger),
      Boolean(opts?.allowPartial),
    );
    await refreshStorageFootprint().catch(() => {});
    showToast(msgText("backupCreatedToast", created.filePath));
    return created;
  }

  async function inspectWorkbenchBackup(filePath?: string): Promise<BackupInspectionResult | null> {
    const targetPath = filePath?.trim() || (await pickBackupOpenPathNative());
    if (!targetPath) return null;
    return inspectWorkbenchBackupNative(targetPath);
  }

  async function restoreBackupToIsolatedCopy(
    filePath: string,
    label?: string,
  ): Promise<RestoredCopySummary> {
    const summary = await restoreWorkbenchBackupToCopyNative(filePath, label);
    await Promise.all([
      refreshRestoredCopies().catch(() => {}),
      refreshStorageFootprint().catch(() => {}),
    ]);
    showToast(msgText("backupRestoredCopyToast", summary.label));
    return summary;
  }

  function clearReactiveRecord(rec: Record<string, unknown>): void {
    for (const k of Object.keys(rec)) {
      delete rec[k];
    }
  }

  async function reloadWorkspaceFromCurrentStore(isIsolatedCopy: boolean): Promise<void> {
    clearReactiveRecord(messagesByChat);
    clearReactiveRecord(chatWindowStates);
    clearReactiveRecord(chatOutlineByChat);
    clearReactiveRecord(readingReturnByChat);
    clearReactiveRecord(authoritativeContextCache);
    warmingAuthoritativeChats.clear();
    clearReactiveRecord(progressByKey);
    clearReactiveRecord(cancelPhaseByChat);
    clearReactiveRecord(chatSystemPrompts);
    clearReactiveRecord(includeProjectBgByChat);
    clearReactiveRecord(shareGroupContextByChat);
    clearReactiveRecord(compareViewByChat);
    clearReactiveRecord(projectModelOverrides);
    clearReactiveRecord(topicModelOverrides);
    clearReactiveRecord(topicReasoningOverrides);
    clearReactiveRecord(peerReplyPolicyByChat);
    pendingPeerReviewStage1.value?.approval.cancel();
    pendingPeerReviewStage1.value = null;
    pendingPeerReviewStage2.value?.approval.cancel();
    pendingPeerReviewStage2.value = null;
    peerReviewModalState.value = null;
    peerReviewFixDraftModalMsgId.value = null;
    clearReactiveRecord(turnAdoptionsByChat);
    clearReactiveRecord(peerReviewsByMessageId);
    clearReactiveRecord(viewingVersionByMsgId);
    clearReactiveRecord(localProjectPaths);
    clearReactiveRecord(deletedProjectTombstones);
    clearReactiveRecord(deletedRequirementTombstones);
    clearReactiveRecord(deletedMessageTombstones);
    clearReactiveRecord(deletedMemoryTombstones);
    projectMemories.value = [];
    clearReactiveRecord(chatDraftsByChat);
    clearReactiveRecord(stagedExtractedDocsByChat);
    closeDocExtractModal();
    writeTaskRecords.value = [];
    clearReactiveRecord(unverifiedInspectionsByAttemptId);
    clearReactiveRecord(multiModelTurnTrackers);
    sharedApprovalGates.clearAll();
    clearReactiveRecord(projectLocks);
    clearReactiveRecord(unreadByChat);
    clearReactiveRecord(botRuntime);
    clearReactiveRecord(turnBotExclusionsByChat);
    syncOutboxes.clear();
    legacyOutboxes.clear();
    deferredSyncPatches.clear();
    quarantinedSyncEvents.clear();
    unassignedOps = [];

    const persisted = await loadWorkbenchState();
    const loaded = persisted || createInitialState();

    externalSendAckBotIds.value = isIsolatedCopy
      ? []
      : Array.isArray(loaded.externalSendAckBotIds)
        ? loaded.externalSendAckBotIds.filter((id): id is string => typeof id === "string")
        : [];
    skipLocalWriteConfirm.value = isIsolatedCopy ? false : loaded.skipLocalWriteConfirm === true;
    skipCrossBotQuoteConfirm.value = isIsolatedCopy
      ? false
      : loaded.skipCrossBotQuoteConfirm === true;
    buttonStyle.value = loaded.buttonStyle === "tactile" ? "tactile" : "flat";
    applyThemeToDom();
    preventSleep.value = loaded.preventSleep === true;
    if (!isIsolatedCopy) {
      void setPreventSleepNative(preventSleep.value).catch(() => {});
    }
    if (loaded.chatSystemPrompts) Object.assign(chatSystemPrompts, loaded.chatSystemPrompts);
    if (loaded.includeProjectBgByChat) Object.assign(includeProjectBgByChat, loaded.includeProjectBgByChat);
    if (loaded.shareGroupContextByChat) Object.assign(shareGroupContextByChat, loaded.shareGroupContextByChat);
    if (loaded.compareViewByChat) Object.assign(compareViewByChat, loaded.compareViewByChat);
    if (loaded.projectModelOverrides) {
      for (const [pid, map] of Object.entries(loaded.projectModelOverrides)) {
        if (map && typeof map === "object") projectModelOverrides[pid] = { ...map };
      }
    }
    if (loaded.topicModelOverrides) {
      for (const [cid, map] of Object.entries(loaded.topicModelOverrides)) {
        if (map && typeof map === "object") topicModelOverrides[cid] = { ...map };
      }
    }
    if (loaded.topicReasoningOverrides) {
      for (const [cid, map] of Object.entries(loaded.topicReasoningOverrides)) {
        if (map && typeof map === "object") topicReasoningOverrides[cid] = { ...map };
      }
    }
    if (loaded.peerReplyPolicyByChat) {
      Object.assign(peerReplyPolicyByChat, loaded.peerReplyPolicyByChat);
    }
    if (loaded.turnAdoptionsByChat) {
      for (const [cid, byTurn] of Object.entries(loaded.turnAdoptionsByChat)) {
        if (byTurn && typeof byTurn === "object") {
          turnAdoptionsByChat[cid] = JSON.parse(JSON.stringify(byTurn));
        }
      }
    }
    if (loaded.peerReviewsByMessageId) {
      for (const [mid, rec] of Object.entries(loaded.peerReviewsByMessageId)) {
        if (rec && typeof rec === "object" && !deletedMessageTombstones[mid]) {
          peerReviewsByMessageId[mid] = JSON.parse(JSON.stringify(rec));
        }
      }
    }
    customPromptPresets.value = Array.isArray(loaded.customPromptPresets)
      ? loaded.customPromptPresets.map((p) => ({ ...p }))
      : [];
    quickSnippets.value = Array.isArray(loaded.quickSnippets)
      ? loaded.quickSnippets.map((s) => ({ ...s }))
      : [];

    if (isIsolatedCopy) {
      syncConfig.value = {
        enabled: false,
        syncDir: "",
        deviceId: loaded.syncConfig?.deviceId || "restored_copy",
        e2eeEnabled: false,
        devRoots: [],
        watermarks: {},
      };
    } else if (loaded.syncConfig) {
      syncConfig.value = {
        ...loaded.syncConfig,
        enabled: Boolean(loaded.syncConfig.enabled),
        syncDir: normalizeCloudSyncDir(loaded.syncConfig.syncDir || ""),
        devRoots: Array.isArray(loaded.syncConfig.devRoots) ? [...loaded.syncConfig.devRoots] : [],
        watermarks: { ...(loaded.syncConfig.watermarks || {}) },
      };
      if (loaded.localProjectPaths) Object.assign(localProjectPaths, loaded.localProjectPaths);
      if (loaded.deletedProjectTombstones) Object.assign(deletedProjectTombstones, loaded.deletedProjectTombstones);
      if (loaded.deletedRequirementTombstones) {
        Object.assign(deletedRequirementTombstones, loaded.deletedRequirementTombstones);
      }
      if (loaded.deletedMessageTombstones) Object.assign(deletedMessageTombstones, loaded.deletedMessageTombstones);
      if (loaded.deletedMemoryTombstones) Object.assign(deletedMemoryTombstones, loaded.deletedMemoryTombstones);
      await restoreSyncOutboxes(loaded.syncOutboxes);
    } else {
      syncConfig.value = {
        enabled: false,
        syncDir: "",
        deviceId: "",
        e2eeEnabled: false,
        devRoots: [],
        watermarks: {},
      };
    }

    const engineMigration = ensureAndMigrateEngines(loaded.engineProviders, loaded.bots);
    engineProviders.value = engineMigration.engines;
    bots.value = engineMigration.bots;
    const normProjects = (loaded.projects || []).map((p) => ({
      ...p,
      icon: p.icon || "📁",
      workDir: isIsolatedCopy ? "" : p.workDir,
      writeDirs: isIsolatedCopy ? [] : p.writeDirs || [],
    }));
    const legacyGroup = {
      ...loaded.group,
      name:
        !loaded.group?.name || loaded.group.name === "默认群组"
          ? msgText("groupChats")
          : loaded.group.name,
      mode: "mention" as const,
    };
    groups.value = pruneGroupBotIds(
      normalizeGroupsState(legacyGroup, loaded.groups, normProjects),
      new Set(bots.value.map((b) => b.id)),
    );
    clearReactiveRecord(groupFoldedById);
    const primaryGroupId = groups.value[0]?.id ?? "default";
    groupFoldedById[primaryGroupId] = loaded.groupFolded !== false;
    if (loaded.groupFoldedById) {
      for (const [gid, folded] of Object.entries(loaded.groupFoldedById)) {
        if (typeof folded === "boolean") groupFoldedById[gid] = folded;
      }
    }
    for (const g of groups.value) {
      if (!(g.id in groupFoldedById)) groupFoldedById[g.id] = false;
    }
    projects.value = normProjects;
    requirements.value = (loaded.requirements || []).map((r) => ({
      ...r,
      icon: r.icon || "💬",
    }));
    if (Array.isArray(loaded.projectMemories)) {
      projectMemories.value = loaded.projectMemories
        .filter((m): m is ProjectMemoryItem => Boolean(m && m.id && m.projectId && !m.deletedAt && !deletedMemoryTombstones[m.id]))
        .map((m) => ({
          ...m,
          category: normalizeMemoryCategory(m.category),
          status: normalizeMemoryStatus(m.status),
          injectionMode: normalizeMemoryInjectionMode(m.injectionMode),
        }));
    }
    Object.assign(unreadByChat, loaded.unreadByChat || {});
    const loadedTarget = loaded.activeTarget;
    if (loadedTarget?.kind === "dm" && !bots.value.some((b) => b.id === loadedTarget.botId)) {
      activeTarget.value = null;
    } else {
      activeTarget.value = loadedTarget;
    }
    if (activeTarget.value?.kind === "requirement" && activeTarget.value.groupId) {
      activeGroupScope.value = activeTarget.value.groupId;
    } else {
      activeGroupScope.value = primaryGroupId;
    }

    if (!isIsolatedCopy) {
      const validReqChats = new Set(requirements.value.map((r) => r.chatId));
      const validBotDms = new Set(bots.value.map((b) => dmChatId(b.id)));
      const mergedDrafts = mergePersistedAndEmergencyDrafts({
        persisted: loaded.chatDraftsByChat,
        emergency: readEmergencyDraftsMirror(),
        isAliveChatId: (cid) => validReqChats.has(cid) || validBotDms.has(cid),
      });
      Object.assign(chatDraftsByChat, mergedDrafts);
    }

    for (const bot of bots.value) {
      ensureRuntime(bot.id);
    }
    if (activeTarget.value) {
      await loadChatHistory(activeTarget.value.chatId);
    }

    // P-15 & R-36: Opening an isolated restored copy must NEVER auto-dispatch network requests or enable sync polling
    if (!isIsolatedCopy) {
      await refreshWriteTaskRecords();
      for (const bot of bots.value) {
        ensureBotConnection(bot);
      }
      rescheduleSyncPollTimer();
    } else {
      syncStatus.value = "idle";
      syncStatusMessage.value = "";
    }
  }

  async function switchWorkspaceCopy(copyId: string | null): Promise<ActiveWorkspaceCopyInfo> {
    if (Object.keys(projectLocks).length > 0) {
      throw new Error("Active project write lock held; stop or finish writable task before switching copies.");
    }
    if (Object.keys(progressByKey).length > 0) {
      await cancelActiveExecution();
    }
    const timerHost = typeof window !== "undefined" ? window : globalThis;
    syncConfigEpoch += 1;
    if (syncPollTimer !== null) {
      timerHost.clearInterval(syncPollTimer);
      syncPollTimer = null;
    }
    if (syncPushTimer !== null) {
      timerHost.clearTimeout(syncPushTimer);
      syncPushTimer = null;
    }
    pendingExternalSend.value = null;
    pendingPermissionBlock.value = null;
    pendingSyncRebindConflict.value = null;
    pendingLocateViewSwitch.value = null;
    pendingPartialExport.value = null;
    disposeSendPreviewSession();

    const info = await switchActiveWorkspaceCopyNative(copyId);
    activeWorkspaceCopy.value = info.isIsolatedCopy ? info.copy : null;
    await reloadWorkspaceFromCurrentStore(info.isIsolatedCopy);
    await Promise.all([
      refreshRestoredCopies().catch(() => {}),
      refreshStorageFootprint().catch(() => {}),
    ]);
    if (info.isIsolatedCopy && info.copy) {
      showToast(msgText("switchedToIsolatedRestoredCopy", info.copy.label));
    } else {
      showToast(msgText("switchedBackToPrimaryWorkspace"));
    }
    return info;
  }

  // ============================================================================
  // MEM-01..03: Structured Project Memory Management, Extraction & Search
  // ============================================================================

  function openProjectMemoryModal(projectId?: string): void {
    const pid = projectId || activeProject.value?.id || null;
    if (!pid) return;
    projectMemoryModalProjectId.value = pid;
  }

  function closeProjectMemoryModal(): void {
    projectMemoryModalProjectId.value = null;
  }

  function getMemoriesForProject(projectId: string): ProjectMemoryItem[] {
    if (!projectId) return [];
    return projectMemories.value
      .filter((m) => m.projectId === projectId && !m.deletedAt && !deletedMemoryTombstones[m.id])
      .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  }

  async function saveProjectMemoryItem(input: {
    id?: string;
    projectId: string;
    category: ProjectMemoryCategory;
    title: string;
    content: string;
    status?: ProjectMemoryStatus;
    injectionMode?: ProjectMemoryInjectionMode;
    allowedBotIds?: string[];
    source?: ProjectMemorySourceRef | null;
  }): Promise<ProjectMemoryItem> {
    const now = new Date().toISOString();
    const cleanTitle = input.title.trim();
    const cleanContent = input.content.trim();
    if (!input.projectId || !cleanTitle || !cleanContent) {
      throw new Error("Project ID, title, and content are required.");
    }
    const cleanAllowed =
      input.allowedBotIds && input.allowedBotIds.length > 0
        ? Array.from(new Set(input.allowedBotIds.filter(Boolean)))
        : undefined;

    if (input.id) {
      const idx = projectMemories.value.findIndex((m) => m.id === input.id && !m.deletedAt);
      if (idx >= 0) {
        const prev = projectMemories.value[idx];
        const updated: ProjectMemoryItem = {
          ...prev,
          category: normalizeMemoryCategory(input.category),
          title: cleanTitle,
          content: cleanContent,
          status: input.status ? normalizeMemoryStatus(input.status) : prev.status,
          injectionMode: input.injectionMode
            ? normalizeMemoryInjectionMode(input.injectionMode)
            : prev.injectionMode,
          allowedBotIds: cleanAllowed,
          source: input.source !== undefined ? input.source : prev.source,
          updatedAt: now,
        };
        projectMemories.value.splice(idx, 1, updated);
        await saveState();
        scheduleSyncPush();
        return updated;
      }
    }

    const created: ProjectMemoryItem = {
      id: createId("mem"),
      projectId: input.projectId,
      category: normalizeMemoryCategory(input.category),
      title: cleanTitle,
      content: cleanContent,
      status: input.status ? normalizeMemoryStatus(input.status) : "active",
      injectionMode: input.injectionMode
        ? normalizeMemoryInjectionMode(input.injectionMode)
        : "on_demand",
      allowedBotIds: cleanAllowed,
      supersedesId: null,
      supersededById: null,
      source: input.source ?? null,
      createdAt: now,
      updatedAt: now,
    };
    projectMemories.value = [created, ...projectMemories.value];
    await saveState();
    scheduleSyncPush();
    return created;
  }

  async function supersedeProjectMemoryItem(
    targetOldId: string,
    newDraft: {
      projectId: string;
      category: ProjectMemoryCategory;
      title: string;
      content: string;
      injectionMode?: ProjectMemoryInjectionMode;
      allowedBotIds?: string[];
      source?: ProjectMemorySourceRef | null;
    },
  ): Promise<ProjectMemoryItem> {
    const newId = createId("mem");
    const nextList = supersedeProjectMemory(
      projectMemories.value,
      targetOldId,
      {
        id: newId,
        ...newDraft,
      },
      new Date().toISOString(),
    );
    projectMemories.value = nextList;
    await saveState();
    scheduleSyncPush();
    return nextList.find((m) => m.id === newId)!;
  }

  async function deleteProjectMemoryItem(memoryId: string): Promise<void> {
    if (!memoryId) return;
    const now = new Date().toISOString();
    deletedMemoryTombstones[memoryId] = now;
    projectMemories.value = projectMemories.value.filter((m) => m.id !== memoryId);
    await saveState();
    scheduleSyncPush();
  }

  function searchActiveProjectMemories(params: {
    query?: string;
    targetBotIds?: string[];
    limit?: number;
  }): ProjectMemoryItem[] {
    const target = activeTarget.value;
    if (!target || target.kind !== "requirement") return [];
    const botIds =
      params.targetBotIds && params.targetBotIds.length > 0
        ? params.targetBotIds
        : chatBots.value.map((b) => b.id);
    return searchProjectMemoriesForTargets(projectMemories.value, {
      projectId: target.projectId,
      targetBotIds: botIds,
      query: params.query,
      isPrivate: isChatPrivate(target.chatId),
      isTopicChat: true,
      shareGroupContext: isGroupContextShared(target.chatId),
      deletedTombstones: deletedMemoryTombstones,
      limit: params.limit,
    });
  }

  async function listExtractableProjectSources(projectId: string): Promise<ChatMessage[]> {
    const projReqs = requirements.value.filter((r) => r.projectId === projectId && !r.deletedAt);
    const out: ChatMessage[] = [];
    for (const req of projReqs) {
      const msgs = await getAuthoritativeChatMessages(req.chatId);
      for (const m of msgs) {
        if (m.deletedAt || m.excludeFromContext || m.manualExcludeFromContext) continue;
        const isReport = m.kind === "context_divider" && Boolean((m.summary || "").trim());
        const isPinned = Boolean(m.pinned);
        if (isReport || isPinned) {
          out.push(m);
        }
      }
    }
    return out.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  }

  async function preloadProjectMemorySourceChats(projectId: string): Promise<void> {
    if (!projectId) return;
    const mems = getMemoriesForProject(projectId);
    const liveChatIds = new Set(
      requirements.value.filter((r) => r.projectId === projectId && !r.deletedAt).map((r) => r.chatId),
    );
    const neededChatIds = Array.from(
      new Set(
        mems
          .map((m) => m.source?.chatId || "")
          .filter((cid) => Boolean(cid) && liveChatIds.has(cid)),
      ),
    );
    for (const cid of neededChatIds) {
      if (!messagesByChat[cid] || messagesByChat[cid].length === 0) {
        await getAuthoritativeChatMessages(cid);
      }
    }
  }

  function inspectProjectMemoryLink(item: ProjectMemoryItem): MemorySourceLinkStatus {
    const existingChatIds = new Set(
      requirements.value.filter((r) => !r.deletedAt).map((r) => r.chatId),
    );
    const srcChatId = item.source?.chatId;
    let messagesById: Map<string, ChatMessage> | undefined;
    if (srcChatId && existingChatIds.has(srcChatId)) {
      const cached = authoritativeContextCache[srcChatId] || messagesByChat[srcChatId];
      if (cached) {
        messagesById = new Map();
        for (const m of cached) {
          if (!deletedMessageTombstones[m.id]) {
            messagesById.set(m.id, m);
          }
        }
      }
    }
    return inspectMemorySourceLink(item, {
      existingChatIds,
      messagesById,
    });
  }

  async function jumpToMemorySource(item: ProjectMemoryItem): Promise<boolean> {
    const src = item.source;
    if (!src?.chatId) return false;
    const req = requirements.value.find((r) => r.chatId === src.chatId && !r.deletedAt);
    if (!req) return false;
    closeProjectMemoryModal();
    await selectRequirement(req.id);
    if (src.messageId) {
      if (src.versionId) {
        viewingVersionByMsgId[src.messageId] = src.versionId;
      }
      await locateMessageInChat(src.chatId, src.messageId);
    }
    return true;
  }

  async function previewMemoryExtractionPlan(params: {
    projectId: string;
    extractorBotId: string;
    selectedMessages: ChatMessage[];
  }): Promise<{
    plan: MemoryExtractionPlan;
    isFirstTimeExternalModel: boolean;
    extractorBot: BotConfig | null;
  }> {
    const bot = bots.value.find((b) => b.id === params.extractorBotId && b.api) || null;
    const projReqs = requirements.value.filter((r) => r.projectId === params.projectId && !r.deletedAt);
    const topicTitlesByChatId: Record<string, string> = {};
    const allMsgsMap = new Map<string, ChatMessage>();
    for (const req of projReqs) {
      topicTitlesByChatId[req.chatId] = req.title;
      const msgs = await getAuthoritativeChatMessages(req.chatId);
      for (const m of msgs) allMsgsMap.set(m.id, m);
    }
    const plan = prepareMemoryExtractionPlan({
      projectId: params.projectId,
      extractorBotId: params.extractorBotId,
      selectedMessages: params.selectedMessages,
      allProjectMessagesById: allMsgsMap,
      topicTitlesByChatId,
      shareGroupContextByChat,
    });
    return {
      plan,
      isFirstTimeExternalModel: Boolean(bot && !externalSendAckBotIds.value.includes(bot.id)),
      extractorBot: bot,
    };
  }

  async function extractProjectMemoryCandidates(params: {
    projectId: string;
    extractorBotId: string;
    selectedMessages: ChatMessage[];
    rememberExternalBot?: boolean;
  }): Promise<ProjectMemoryCandidate[]> {
    const bot = bots.value.find((b) => b.id === params.extractorBotId && b.api);
    if (!bot?.api) throw new Error(msgText("modelUnavailable"));

    if (params.rememberExternalBot && !externalSendAckBotIds.value.includes(bot.id)) {
      externalSendAckBotIds.value = [...externalSendAckBotIds.value, bot.id];
      await saveState();
    }

    const projReqs = requirements.value.filter((r) => r.projectId === params.projectId && !r.deletedAt);
    const topicTitlesByChatId: Record<string, string> = {};
    const allMsgsMap = new Map<string, ChatMessage>();
    for (const req of projReqs) {
      topicTitlesByChatId[req.chatId] = req.title;
      const msgs = await getAuthoritativeChatMessages(req.chatId);
      for (const m of msgs) allMsgsMap.set(m.id, m);
    }

    const plan = prepareMemoryExtractionPlan({
      projectId: params.projectId,
      extractorBotId: bot.id,
      selectedMessages: params.selectedMessages,
      allProjectMessagesById: allMsgsMap,
      topicTitlesByChatId,
      shareGroupContextByChat,
    });
    if (plan.eligibleSources.length === 0 || !plan.promptForExtractorModel) {
      return [];
    }

    const resolvedModel = resolveBotModelForChat(bot, undefined, params.projectId);
    const profile: ApiProfile = resolvedModel
      ? { ...bot.api, model: resolvedModel.model, directMode: "plan" }
      : { ...bot.api, directMode: "plan" };
    const reqId = createId("mem_ext");
    const response = await requestApiChat(
      profile,
      [{ role: "user", content: plan.promptForExtractorModel }],
      reqId,
    );

    const firstSrc = plan.eligibleSources[0];
    const primarySource: ProjectMemorySourceRef = {
      chatId: firstSrc.chatId,
      topicTitle: firstSrc.topicTitle,
      messageId: firstSrc.messageId,
      versionId: firstSrc.versionId,
      sourceKind: firstSrc.sourceKind,
      originBotIds: Array.from(new Set(plan.eligibleSources.flatMap((s) => s.originBotIds))),
    };

    const existingActive = getMemoriesForProject(params.projectId).filter(
      (m) => m.status === "active" && !m.supersededById,
    );

    return parseExtractedMemoryCandidates({
      projectId: params.projectId,
      rawOutput: response.content,
      primarySource,
      existingActiveMemories: existingActive,
      idFactory: () => createId("cand"),
    });
  }

  async function confirmMemoryCandidate(
    candidate: ProjectMemoryCandidate,
    action: "create" | "supersede" | "merge",
  ): Promise<ProjectMemoryItem | null> {
    if (action === "supersede" && candidate.conflictWithId) {
      return supersedeProjectMemoryItem(candidate.conflictWithId, {
        projectId: candidate.projectId,
        category: candidate.category,
        title: candidate.title,
        content: candidate.content,
        injectionMode: candidate.injectionMode,
        allowedBotIds: candidate.allowedBotIds,
        source: candidate.source,
      });
    }
    if (action === "merge" && candidate.conflictWithId) {
      const existing = projectMemories.value.find(
        (m) => m.id === candidate.conflictWithId && !m.deletedAt,
      );
      if (existing) {
        return saveProjectMemoryItem({
          id: existing.id,
          projectId: existing.projectId,
          category: candidate.category,
          title: candidate.title,
          content: candidate.content,
          status: existing.status,
          injectionMode: candidate.injectionMode || existing.injectionMode,
          allowedBotIds:
            candidate.allowedBotIds.length > 0 ? candidate.allowedBotIds : existing.allowedBotIds,
          source: candidate.source,
        });
      }
    }
    return saveProjectMemoryItem({
      projectId: candidate.projectId,
      category: candidate.category,
      title: candidate.title,
      content: candidate.content,
      injectionMode: candidate.injectionMode || "on_demand",
      allowedBotIds: candidate.allowedBotIds,
      source: candidate.source,
    });
  }

  // ============================================================================
  // TASK-01 ~ TASK-03: Active Tasks Aggregation, Shared Single-Use Approvals & Write Recovery
  // ============================================================================

  function resolveChatContextLabel(chatId: string): {
    projectId?: string;
    projectName: string;
    requirementId?: string;
    topicTitle: string;
  } {
    if (!chatId) {
      return { projectName: "", topicTitle: "" };
    }
    const req = requirements.value.find((r) => r.chatId === chatId);
    if (req) {
      const proj = projects.value.find((p) => p.id === req.projectId);
      return {
        projectId: req.projectId,
        projectName: proj?.name || "",
        requirementId: req.id,
        topicTitle: req.title,
      };
    }
    if (chatId.startsWith("dm:")) {
      const bid = chatId.slice(3);
      const dmBot = bots.value.find((b) => b.id === bid);
      return {
        projectName: t("sidebar.privateChats"),
        topicTitle: dmBot?.name || bid,
      };
    }
    return { projectName: "", topicTitle: chatId };
  }

  function registerMultiModelTurnTracker(params: {
    taskId: string;
    chatId: string;
    dispatchMode: "parallel" | "sequential";
    bots: BotConfig[];
    workDir?: string;
  }): void {
    const ctx = resolveChatContextLabel(params.chatId);
    const hasWrite = params.bots.some(
      (b) => Boolean(b.api && isDirect(b.api.provider) && b.api.directMode === "build"),
    );
    const proj = ctx.projectId
      ? projects.value.find((p) => p.id === ctx.projectId)
      : undefined;
    const writeDirs =
      hasWrite && proj
        ? proj.writeDirs && proj.writeDirs.length > 0
          ? [...proj.writeDirs]
          : proj.workDir?.trim()
            ? [proj.workDir.trim()]
            : []
        : [];
    const now = new Date().toISOString();
    multiModelTurnTrackers[params.taskId] = {
      taskId: params.taskId,
      chatId: params.chatId,
      projectId: ctx.projectId,
      projectName: ctx.projectName,
      requirementId: ctx.requirementId,
      topicTitle: ctx.topicTitle,
      stepLabel:
        params.dispatchMode === "sequential"
          ? t("tasks.stepSequentialTurn")
          : hasWrite
            ? t("tasks.stepWritableTurn")
            : t("tasks.stepParallelTurn"),
      dispatchMode: params.dispatchMode,
      rwMode: hasWrite ? "write" : "read",
      writeDirs,
      workDir: params.workDir || proj?.workDir || undefined,
      totalRecipients: params.bots.length,
      executors: params.bots.map((b, idx) => ({
        botId: b.id,
        name: b.name,
        rwMode:
          b.api && isDirect(b.api.provider) && b.api.directMode === "build"
            ? "write"
            : "read",
        status: params.dispatchMode === "sequential" && idx > 0 ? "queued" : "running",
      })),
      startedAt: now,
      updatedAt: now,
    };
  }

  function updateMultiModelTurnExecutor(
    taskId: string,
    botId: string,
    status: "running" | "queued" | "completed" | "failed" | "cancelled" | "unknown",
    detail?: string,
  ): void {
    const tracker = multiModelTurnTrackers[taskId];
    if (!tracker) return;
    const ex = tracker.executors.find((item) => item.botId === botId);
    if (ex) {
      ex.status = status;
      if (detail !== undefined) ex.detail = detail;
    }
    tracker.updatedAt = new Date().toISOString();
  }

  function finalizeMultiModelTurnTracker(taskId: string): void {
    const tracker = multiModelTurnTrackers[taskId];
    if (!tracker) return;
    let completed = 0;
    let failed = 0;
    let runningOrQueued = 0;
    let unknown = 0;
    for (const ex of tracker.executors) {
      if (ex.status === "completed") completed += 1;
      else if (ex.status === "failed" || ex.status === "cancelled") failed += 1;
      else if (ex.status === "unknown") unknown += 1;
      else runningOrQueued += 1;
    }
    if (runningOrQueued > 0) return;
    if (failed === 0 && unknown === 0) {
      delete multiModelTurnTrackers[taskId];
      return;
    }
    if (completed > 0 && failed > 0) {
      tracker.preserveOutputHint = t("tasks.partialFailureRetainedHint", {
        completed,
        failed,
      });
    }
    tracker.updatedAt = new Date().toISOString();
  }

  function dismissFinishedTaskCard(taskId: string): void {
    const tracker = multiModelTurnTrackers[taskId];
    if (!tracker) return;
    const hasActive = tracker.executors.some(
      (e) => e.status === "running" || e.status === "queued" || e.status === "unknown",
    );
    if (!hasActive) {
      delete multiModelTurnTrackers[taskId];
    }
  }

  const unverifiedWriteRecords = computed<WriteTaskRecord[]>(() =>
    writeTaskRecords.value.filter((r) => r.phase === "unknown"),
  );

  const sharedApprovalItems = computed<SharedApprovalItem[]>(() => {
    const list: SharedApprovalItem[] = [];
    const ext = pendingExternalSend.value;
    if (ext) {
      const ctx = resolveChatContextLabel(ext.chatId);
      const kind: SharedApprovalKind = ext.requiresWriteConfirm
        ? "writable_build"
        : ext.crossBotQuote
          ? "cross_model_forward"
          : "external_send";
      const scopeParts: string[] = [];
      if (ext.customAction?.title) {
        scopeParts.push(ext.customAction.title);
      } else if (ext.rawText.trim()) {
        scopeParts.push(ext.rawText.trim().replace(/\s+/g, " ").slice(0, 96));
      }
      if (ext.stagedFiles.length > 0) {
        scopeParts.push(t("tasks.scopeFilesCount", { count: ext.stagedFiles.length }));
      }
      if (ext.stagedProjectFiles && ext.stagedProjectFiles.length > 0) {
        scopeParts.push(
          t("tasks.scopeProjectFilesCount", { count: ext.stagedProjectFiles.length }),
        );
      }
      if (ext.crossBotQuote) {
        scopeParts.push(
          t("tasks.scopeCrossQuoteFrom", { sender: ext.crossBotQuote.senderName }),
        );
      }
      const writeDirs =
        ext.writeDirs && ext.writeDirs.length > 0 ? [...ext.writeDirs] : [];
      list.push({
        approvalId: ext.approvalId || "pending_ext_send",
        kind,
        taskId: ext.taskId || "task_ext_send",
        chatId: ext.chatId,
        projectId: ctx.projectId,
        projectName: ctx.projectName,
        topicTitle: ctx.topicTitle,
        stepLabel: formatApprovalKindLabelText(kind, uiLocale.value),
        targetModels: ext.bots.map((b) => ({
          botId: b.id,
          name: b.name,
          avatar: b.avatar,
          provider: b.api?.provider,
          rwMode:
            b.api && isDirect(b.api.provider) && b.api.directMode === "build"
              ? "write"
              : "read",
        })),
        inputScopeSummary:
          scopeParts.join(" · ") || t("tasks.scopeCurrentTopicInput"),
        writeDirs,
        impactNote: ext.requiresWriteConfirm
          ? t("tasks.impactWritableSingleUse")
          : ext.crossBotQuote
            ? t("tasks.impactCrossModelQuote")
            : t("tasks.impactExternalSend"),
        canRememberBasicSend:
          ext.firstTimeBots.length > 0 &&
          !ext.requiresWriteConfirm &&
          !ext.crossBotQuote,
        canSkipWriteConfirm: Boolean(ext.requiresWriteConfirm),
        canSkipCrossQuoteConfirm: Boolean(ext.crossBotQuote),
        createdAt: new Date().toISOString(),
      });
    }

    const pr1 = pendingPeerReviewStage1.value;
    if (pr1) {
      const ctx = resolveChatContextLabel(pr1.request.chatId);
      list.push({
        approvalId: pr1.approval.tokenId,
        kind: "peer_review_stage1",
        taskId: `peer_review_s1:${pr1.request.chatId}`,
        chatId: pr1.request.chatId,
        projectId: ctx.projectId,
        projectName: ctx.projectName,
        topicTitle: ctx.topicTitle,
        stepLabel: formatApprovalKindLabelText("peer_review_stage1", uiLocale.value),
        targetModels: pr1.plan.assignments.map((slot) => ({
          botId: slot.reviewer.id,
          name: slot.reviewer.name,
          avatar: slot.reviewer.avatar,
          provider: slot.reviewer.api?.provider,
          rwMode: "read",
        })),
        inputScopeSummary: t("tasks.scopePeerReviewSolutions", {
          count: pr1.plan.frozenSolutions.length,
        }),
        writeDirs: [],
        impactNote: t("tasks.impactPeerReviewReadOnly"),
        canRememberBasicSend: false,
        createdAt: new Date().toISOString(),
      });
    }

    const pr2 = pendingPeerReviewStage2.value;
    if (pr2) {
      const session = peerReviewsByMessageId[pr2.reviewMessageId];
      const cid = session?.chatId || activeChatId.value || "";
      const ctx = resolveChatContextLabel(cid);
      list.push({
        approvalId: pr2.approval.tokenId,
        kind: "peer_review_stage2",
        taskId: `peer_review:${pr2.reviewMessageId}`,
        chatId: cid,
        projectId: ctx.projectId,
        projectName: ctx.projectName,
        topicTitle: ctx.topicTitle,
        stepLabel: formatApprovalKindLabelText("peer_review_stage2", uiLocale.value),
        targetModels: pr2.plan.judgeBot
          ? [
              {
                botId: pr2.plan.judgeBot.id,
                name: pr2.plan.judgeBot.name,
                avatar: pr2.plan.judgeBot.avatar,
                provider: pr2.plan.judgeBot.api?.provider,
                rwMode: "read",
              },
            ]
          : [],
        inputScopeSummary: t("tasks.scopePeerReviewJudge", {
          count: session?.critiques.filter((c) => c.status === "completed").length ?? 0,
        }),
        writeDirs: [],
        impactNote: t("tasks.impactPeerReviewReadOnly"),
        canRememberBasicSend: false,
        createdAt: session?.updatedAt || new Date().toISOString(),
      });
    }

    const pb = pendingPermissionBlock.value;
    if (pb && (pb.reauthorizableWriteDirs || pb.canSwitchToReadOnly)) {
      const ctx = resolveChatContextLabel(pb.chatId);
      list.push({
        approvalId: `perm_block:${pb.chatId}:${pb.botId}`,
        kind: "channel_permission_block",
        taskId: `perm_block:${pb.chatId}:${pb.botId}`,
        chatId: pb.chatId,
        projectId: pb.projectId || ctx.projectId,
        projectName: ctx.projectName,
        topicTitle: ctx.topicTitle,
        stepLabel: formatApprovalKindLabelText("channel_permission_block", uiLocale.value),
        targetModels: [
          {
            botId: pb.botId,
            name: pb.botName,
            rwMode: pb.reauthorizableWriteDirs ? "write" : "read",
          },
        ],
        inputScopeSummary: t("tasks.scopePermissionGateReason", { reason: pb.reason }),
        writeDirs: pb.reauthorizableWriteDirs || pb.actualChannelWriteDirs || [],
        impactNote: pb.reauthorizableWriteDirs
          ? t("tasks.impactPermissionReauthorize")
          : t("tasks.impactPermissionSwitchReadOnly"),
        canRememberBasicSend: false,
        createdAt: new Date().toISOString(),
      });
    }

    return list;
  });

  const computedBackgroundTasks = computed<BackgroundTaskRuntimeSnapshot[]>(() => {
    const out: BackgroundTaskRuntimeSnapshot[] = [];
    for (const [key, prog] of Object.entries(progressByKey)) {
      if (key.startsWith("report:") || key.startsWith("judge:")) {
        const ctx = resolveChatContextLabel(prog.chatId);
        const isReport = key.startsWith("report:");
        out.push({
          taskId: key,
          chatId: prog.chatId,
          projectId: ctx.projectId,
          projectName: ctx.projectName,
          requirementId: ctx.requirementId,
          topicTitle: ctx.topicTitle,
          stepLabel: isReport ? t("tasks.stepMeetingReport") : t("tasks.stepQuickJudge"),
          status: "running",
          executors: [
            {
              botId: prog.botId,
              name: prog.displayName,
              rwMode: "read",
            },
          ],
          progressCurrent: 0,
          progressTotal: 1,
          progressText: prog.text || "0 / 1",
          startedAt: new Date(prog.startedAt).toISOString(),
          updatedAt: new Date(prog.updatedAt).toISOString(),
        });
      }
    }

    for (const session of Object.values(peerReviewsByMessageId)) {
      if (!session || !session.critiques || session.critiques.length === 0) continue;
      const totalCritiques = session.critiques.length;
      const pendingCritiques = session.critiques.filter((c) => c.status === "pending").length;
      const completedCritiques = session.critiques.filter((c) => c.status === "completed").length;
      const failedCritiques = session.critiques.filter(
        (c) => c.status === "failed" || c.status === "timeout",
      ).length;
      const judgeStatus = session.verdict?.status;
      const stage1Running = pendingCritiques > 0;
      const stage2Running =
        judgeStatus === "running" ||
        runningPeerReviewJudgeMsgId.value === session.reviewMessageId;
      const awaitingStage2WithPartial =
        !stage1Running &&
        judgeStatus === "pending_confirm" &&
        failedCritiques > 0 &&
        completedCritiques > 0;

      if (!stage1Running && !stage2Running && !awaitingStage2WithPartial) {
        continue;
      }
      const ctx = resolveChatContextLabel(session.chatId);
      const totalSteps = totalCritiques + (session.verdict ? 1 : 0);
      const currentDone = completedCritiques + (judgeStatus === "completed" ? 1 : 0);
      out.push({
        taskId: `peer_review:${session.reviewMessageId}`,
        chatId: session.chatId,
        projectId: ctx.projectId,
        projectName: ctx.projectName,
        requirementId: ctx.requirementId,
        topicTitle: ctx.topicTitle,
        stepLabel: stage2Running
          ? t("tasks.stepPeerReviewStage2")
          : t("tasks.stepPeerReviewStage1"),
        status:
          stage1Running || stage2Running
            ? "running"
            : completedCritiques > 0
              ? "partial_failed"
              : "failed",
        executors: session.critiques.map((c) => ({
          botId: c.reviewerBotId,
          name: c.reviewerName || c.slotLabel,
          rwMode: "read" as const,
        })),
        progressCurrent: currentDone,
        progressTotal: Math.max(1, totalSteps),
        progressText: `${currentDone} / ${Math.max(1, totalSteps)}`,
        preserveOutputHint:
          failedCritiques > 0 && completedCritiques > 0
            ? t("tasks.partialFailureRetainedHint", {
                completed: completedCritiques,
                failed: failedCritiques,
              })
            : undefined,
        substeps: session.critiques.map((c) => ({
          id: c.slotLabel,
          label: c.slotLabel,
          executorName: c.reviewerName || c.slotLabel,
          rwMode: "read" as const,
          status:
            c.status === "pending"
              ? "running"
              : c.status === "completed"
                ? "completed"
                : "failed",
          detail: c.error,
        })),
        startedAt: session.createdAt,
        updatedAt: session.updatedAt,
      });
    }

    return out;
  });

  const activeTaskAggregation = computed(() =>
    aggregateWorkbenchTasks({
      writeRecords: writeTaskRecords.value,
      sharedApprovals: sharedApprovalItems.value,
      multiModelTurns: Object.values(multiModelTurnTrackers),
      backgroundTasks: computedBackgroundTasks.value,
    }),
  );

  const activeWorkbenchTasks = computed<WorkbenchTaskItem[]>(
    () => activeTaskAggregation.value.items,
  );

  const taskBadgeSummary = computed<WorkbenchTaskBadgeSummary>(
    () => activeTaskAggregation.value.summary,
  );

  async function inspectUnverifiedWriteTask(
    attemptId: string,
  ): Promise<UnverifiedWriteInspection | null> {
    const clean = (attemptId || "").trim();
    if (!clean) return null;
    try {
      const info = await inspectUnverifiedWriteAttemptNative(clean);
      unverifiedInspectionsByAttemptId[clean] = info;
      return info;
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 4500);
      return null;
    }
  }

  async function resolveUnverifiedWriteTask(
    attemptId: string,
    resolution: UnverifiedWriteResolution,
    note = "",
  ): Promise<boolean> {
    const clean = (attemptId || "").trim();
    if (!clean) return false;
    try {
      const outcome = await resolveUnverifiedWriteAttemptNative(clean, resolution, note);
      upsertLocalWriteTaskRecord(outcome.record);
      await syncProjectLocksFromBackend();
      return outcome.applied;
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 5000);
      return false;
    }
  }

  async function approveSharedApproval(
    approvalId: string,
    opts?: {
      rememberBasicSend?: boolean;
      skipWriteConfirm?: boolean;
      skipCrossQuoteConfirm?: boolean;
    },
  ): Promise<boolean> {
    const clean = (approvalId || "").trim();
    if (!clean) return false;

    const ext = pendingExternalSend.value;
    if (ext && (ext.approvalId || "pending_ext_send") === clean) {
      if (ext.chatId && ext.chatId !== activeChatId.value) {
        await navigateToChatId(ext.chatId);
      }
      await confirmPendingExternalSend(
        Boolean(opts?.rememberBasicSend),
        Boolean(opts?.skipWriteConfirm),
        Boolean(opts?.skipCrossQuoteConfirm),
      );
      return true;
    }

    const pr1 = pendingPeerReviewStage1.value;
    if (pr1 && pr1.approval.tokenId === clean) {
      if (pr1.request.chatId && pr1.request.chatId !== activeChatId.value) {
        await navigateToChatId(pr1.request.chatId);
      }
      const res = await confirmPeerReviewStage1();
      if (res.ok) {
        peerReviewModalState.value = null;
      }
      return res.ok;
    }

    const pr2 = pendingPeerReviewStage2.value;
    if (pr2 && pr2.approval.tokenId === clean) {
      const session = peerReviewsByMessageId[pr2.reviewMessageId];
      if (session?.chatId && session.chatId !== activeChatId.value) {
        await navigateToChatId(session.chatId);
      }
      const res = await confirmPeerReviewStage2Judge();
      if (res.ok) {
        peerReviewModalState.value = null;
      }
      return res.ok;
    }

    const pb = pendingPermissionBlock.value;
    if (pb && `perm_block:${pb.chatId}:${pb.botId}` === clean) {
      if (pb.chatId && pb.chatId !== activeChatId.value) {
        await navigateToChatId(pb.chatId);
      }
      if (pb.reauthorizableWriteDirs) {
        await reauthorizeBlockedProjectScopeAndRetry();
        return true;
      }
      if (pb.canSwitchToReadOnly) {
        await switchBlockedBotToReadOnlyAndRetry();
        return true;
      }
    }

    return false;
  }

  function rejectSharedApproval(approvalId: string): boolean {
    const clean = (approvalId || "").trim();
    if (!clean) return false;

    const ext = pendingExternalSend.value;
    if (ext && (ext.approvalId || "pending_ext_send") === clean) {
      cancelPendingExternalSend();
      return true;
    }
    const pr1 = pendingPeerReviewStage1.value;
    if (pr1 && pr1.approval.tokenId === clean) {
      cancelPendingPeerReviewStage1();
      peerReviewModalState.value = null;
      return true;
    }
    const pr2 = pendingPeerReviewStage2.value;
    if (pr2 && pr2.approval.tokenId === clean) {
      cancelPendingPeerReviewStage2();
      peerReviewModalState.value = null;
      return true;
    }
    const pb = pendingPermissionBlock.value;
    if (pb && `perm_block:${pb.chatId}:${pb.botId}` === clean) {
      cancelPendingPermissionBlock();
      return true;
    }
    return false;
  }

  async function jumpToTaskOriginTopic(chatId: string): Promise<void> {
    if (!chatId) return;
    await navigateToChatId(chatId);
  }

  return {
    themeMode,
    colorPalette,
    buttonStyle,
    uiZoomMode,
    uiZoomScale,
    effectiveUiZoom,
    messageFontSize,
    messageFontFamily,
    systemFonts,
    loadingSystemFonts,
    desktopNotifications,
    resolvedTheme,
    bots,
    botRuntime,
    group,
    groups,
    groupFoldedById,
    isGroupFolded,
    customPromptPresets,
    quickSnippets,
    closeToTray,
    preventSleep,
    skipLocalWriteConfirm,
    skipCrossBotQuoteConfirm,
    globalShortcut,
    globalShortcutError,
    customShortcuts,
    DEFAULT_APP_SHORTCUTS,
    DEFAULT_SYNC_INTERVAL_MINUTES,
    aiTimeoutMinutes,
    projects,
    requirements,
    projectMemories,
    deletedMemoryTombstones,
    projectMemoryModalProjectId,
    openProjectMemoryModal,
    closeProjectMemoryModal,
    getMemoriesForProject,
    saveProjectMemoryItem,
    supersedeProjectMemoryItem,
    deleteProjectMemoryItem,
    searchActiveProjectMemories,
    preloadProjectMemorySourceChats,
    inspectProjectMemoryLink,
    jumpToMemorySource,
    listExtractableProjectSources,
    previewMemoryExtractionPlan,
    extractProjectMemoryCandidates,
    confirmMemoryCandidate,
    excludeBothBgAndMemoryForBot,
    unreadByChat,
    activeTarget,
    activeChatId,
    activeBot,
    activeRequirement,
    activeProject,
    activeMessages,
    activeChatWindowState,
    activeChatOutline,
    messagesByChat,
    chatWindowStates,
    chatOutlineByChat,
    readingReturnByChat,
    getContextSourceMessagesSync,
    getAuthoritativeChatMessages,
    computeAuthoritativeContextPlan,
    loadChatHistory,
    loadOlderChatMessages,
    loadNewerChatMessages,
    reloadLatestChatWindow,
    locateMessageInChat,
    pendingLocateViewSwitch,
    confirmPendingLocateViewSwitch,
    cancelPendingLocateViewSwitch,
    restoreReadingReturnPosition,
    dismissReadingReturnPosition,
    registerScrollAnchorReader,
    turnBotExclusionsByChat,
    activeSendPreviewBundle,
    getTurnBotExclusions,
    updateTurnBotExclusions,
    applyTurnBotExclusionPreset,
    toggleTurnBotSourceItem,
    setTurnBotRetainUnverifiedReport,
    clearTurnBotExclusionsForChat,
    disposeSendPreviewSession,
    buildSendSnapshotForDispatch,
    openOrRefreshSendPreview,
    copyBotPreviewToClipboard,
    activeProgressList,
    activeCancelPhase,
    groupBots,
    chatBots,
    projectScope,
    scopedProjects,
    isPrivate,
    clearActiveTarget,
    selectProjectHome,
    projectLocks,
    activeProjectForeignLock,
    lockConflictNotice,
    replyDraft,
    highlightedMessageId,
    lightboxImageUrl,
    lightboxSvgMarkup,
    openSvgLightbox,
    closeLightbox,
    toastMessage,
    isSelectingMessages,
    selectedMessageIds,
    aiFilterBotIds,
    aiFilterIncludeUser,
    aiFilterOnlyReports,
    toggleAiFilterBot,
    toggleAiFilterIncludeUser,
    toggleAiFilterOnlyReports,
    resetAiFilter,
    appVersion,
    appUpdateInfo,
    appUpdateLastStatus,
    checkingAppUpdate,
    appUpdateModalOpen,
    installingAppUpdate,
    appUpdateProgress,
    appUpdateError,
    autoCheckUpdates,
    chatSystemPrompts,
    includeProjectBgByChat,
    shareGroupContextByChat,
    compareViewByChat,
    uiLocale,
    setUiLocale,
    isCompareViewActive,
    toggleCompareView,
    judgeModalState,
    runningJudge,
    stopQuickJudge,
    openJudgeModal,
    closeJudgeModal,
    runQuickJudge,
    peerReviewsByMessageId,
    peerReviewModalState,
    runningPeerReview,
    runningPeerReviewJudgeMsgId,
    pendingPeerReviewStage1,
    pendingPeerReviewStage2,
    openPeerReviewModal,
    closePeerReviewModal,
    cancelPendingPeerReviewStage1,
    cancelPendingPeerReviewStage2,
    preparePeerReviewStage1,
    confirmPeerReviewStage1,
    preparePeerReviewStage2Judge,
    confirmPeerReviewStage2Judge,
    skipPeerReviewStage2Judge,
    adoptPeerReviewPlan,
    extractPeerReviewCandidates,
    peerReviewFixDraftModalMsgId,
    openPeerReviewFixDraftModal,
    closePeerReviewFixDraftModal,
    getChatDraftText,
    getAvailableModelsForChat,
    applyPeerReviewFixDraft,
    pickDefaultBaseSolutionLabel,
    pickDefaultFixTargetBotId,
    syncConfig,
    localProjectPaths,
    syncStatus,
    syncStatusMessage,
    syncHasPassphrase,
    pendingSyncRebindConflict,
    confirmSyncRebindConflict,
    cancelSyncRebindConflict,
    activeWorkspaceCopy,
    restoredCopies,
    storageFootprint,
    loadingStorageFootprint,
    refreshStorageFootprint,
    refreshRestoredCopies,
    createWorkbenchBackup,
    inspectWorkbenchBackup,
    restoreBackupToIsolatedCopy,
    switchWorkspaceCopy,
    activeSyncPausedStreams,
    configureSync,
    setSyncPassphrase,
    clearSyncPassphrase,
    resetSyncWatermarks,
    syncNow,
    chatDraftsByChat,
    stagedExtractedDocsByChat,
    docExtractModalState,
    getStagedExtractedDocs,
    openDocExtractPickerForChat,
    openDocExtractForDroppedFile,
    openEditStagedExtractedDoc,
    closeDocExtractModal,
    confirmDocExtractSelection,
    removeStagedExtractedDoc,
    clearStagedExtractedDocs,
    upsertChatDraft,
    clearChatDraft,
    restoreValidatedChatDraft,
    multiBotDispatchMode,
    dmGroupFolded,
    groupFolded,
    projectModelOverrides,
    topicModelOverrides,
    topicReasoningOverrides,
    peerReplyContextPolicy,
    peerReplyPolicyByChat,
    contextBudgetPreset,
    usageUnitPrices,
    meetingReportModalState,
    bgAppendModalState,
    generatingMeetingReport,
    isGeneratingMeetingReport,
    stopMeetingReport,
    gitContextTriggerSeq,
    modelPickerTriggerSeq,
    composerPrefillText,
    extensionsConfig,
    detectedExtensionPaths,
    agentsMdBundle,
    skills,
    mcpServers,
    mcpProbeResults,
    loadingExtensions,
    pendingExternalSend,
    pendingPartialExport,
    pendingPermissionBlock,
    confirmPendingPartialExport,
    cancelPendingPartialExport,
    cancelPendingPermissionBlock,
    switchBlockedBotToReadOnlyAndRetry,
    reauthorizeBlockedProjectScopeAndRetry,
    pendingButtonKeys,
    bootstrap,
    setThemeMode,
    setColorPalette,
    setButtonStyle,
    syncUiZoom,
    adjustUiZoom,
    resetUiZoomAuto,
    setManualUiZoomPercent,
    setMessageFontSize,
    setMessageFontFamily,
    loadSystemFonts,
    setDesktopNotifications,
    toggleDesktopNotifications,
    toggleAutoCheckUpdates,
    setMultiBotDispatchMode,
    toggleDmGroupFolded,
    toggleGroupFolded,
    setGroupFolded,
    syncAllConnections,
    selectDM,
    selectRequirement,
    navigateToChatId,
    enterMessageSelectMode,
    exitMessageSelectMode,
    toggleMessageSelectMode,
    toggleMessageSelected,
    setMessagesSelected,
    selectAllActiveMessages,
    deleteMessagesByIds,
    deleteSelectedMessages,
    clearActiveChatMessages,
    resetActiveDmSession,
    sendChatMessage,
    confirmPendingExternalSend,
    cancelPendingExternalSend,
    insertContextDivider,
    toggleMessageExcludeFromContext,
    setMessagesExcludeFromContext,
    adoptCompareReply,
    undoAdoptCompareReply,
    hasTurnAdoptionRecordForMessage,
    getTurnAdoptionForMessage,
    getUndoAdoptionPreviewForMessage,
    turnAdoptionsByChat,
    viewingVersionByMsgId,
    setViewingReplyVersion,
    setActiveReplyVersionInChat,
    toggleMessagePin,
    openConsolidatePinnedToBg,
    forkTopicFromMessage,
    activeTopicForkOriginLink,
    getTopicForkOriginLink,
    jumpToTopicForkOrigin,
    getEffectivePeerReplyPolicy,
    setPeerReplyPolicy,
    setContextBudgetPreset,
    setUsageUnitPrice,
    getContextPlanPreview,
    openMeetingReportModal,
    closeMeetingReportModal,
    requestOpenGitContext,
    generateMeetingReport,
    toggleReportAnchor,
    updateReportSummary,
    openAppendToProjectBg,
    closeAppendToProjectBg,
    confirmAppendToProjectBg,
    exportTopicToMarkdown,
    exportSelectedMessagesToMarkdown,
    exportReportToMarkdown,
    exportReportToPdf,
    setChatSystemPrompt,
    isChatProjectBackgroundEnabled,
    toggleChatProjectBackground,
    isGroupContextShared,
    toggleChatGroupContext,
    setGroupSystemPrompt,
    toggleGroupProjectBackground,
    toggleGroupShareContext,
    exportGroupProjectsToJson,
    prefillComposer,
    regenerateBotMessage,
    clickInlineButton,
    cancelActiveExecution,
    engineProviders,
    sidebarBots,
    enabledModels,
    settingsOpenRequest,
    requestOpenSettings,
    saveEngineProvider,
    addCustomCompatibleEngine,
    deleteCustomCompatibleEngine,
    toggleEngineModelEnabled,
    softDisableModelEntry,
    getChatScopeInfo,
    isChatPrivate,
    getDefaultBotDisplayName,
    isBotNameCustomized,
    renameBot,
    resetBotDefaultName,
    getDefaultBotAvatar,
    isBotAvatarCustomized,
    updateBotAvatar,
    resetBotDefaultAvatar,
    getDefaultBotColor,
    isBotColorCustomized,
    updateBotColor,
    resetBotDefaultColor,
    chatScrollToBottomSeq,
    requestScrollChatToBottom,
    setModelSidebarVisible,
    refreshEngineModels,
    replaceDeprecatedModel,
    syncRequirementContext,
    saveBot,
    resolveBotModelForChat,
    setProjectBotModel,
    setTopicBotModel,
    resolveBotReasoningForChat,
    setTopicBotReasoning,
    updateBotReasoningEffort,
    setDirectBotMode,
    setOpenCodeDirectMode,
    updateBotCachedModels,
    requestOpenTopicModelPicker,
    updateBotModel,
    deleteBot,
    updateGroupSettings,
    createGroup,
    deleteGroup,
    saveCustomPromptPreset,
    deleteCustomPromptPreset,
    moveCustomPromptPreset,
    saveQuickSnippet,
    deleteQuickSnippet,
    setCloseToTray,
    setPreventSleep,
    setSkipLocalWriteConfirm,
    setSkipCrossBotQuoteConfirm,
    setGlobalShortcut,
    setCustomShortcut,
    resetAllShortcuts,
    setAiTimeoutMinutes,
    onboardingCompleted,
    onboardingModalOpen,
    openOnboardingWizard,
    dismissOnboardingWizard,
    moveProjectModalTarget,
    openMoveProjectModal,
    closeMoveProjectModal,
    getScopeProjectNames,
    isProjectBusyForMove,
    moveProjectToScope,
    saveProject,
    updateProjectIcon,
    toggleProjectArchive,
    exportProjectToJson,
    exportTopicToJson,
    importTopicFromJson,
    importProjectBundle,
    bindProjectWorkDir,
    deleteProject,
    scanLocalAiProjects,
    importDiscoveredAiProjects,
    createRequirement,
    updateRequirement,
    deleteRequirement,
    getAttachmentPreviewUrl,
    openAttachmentOrProjectFile,
    refreshExtensions,
    saveExtensionsConfig,
    toggleSkillEnabled,
    toggleMcpServerEnabled,
    keepOnlyMcpServer,
    setMcpSourceAllEnabled,
    upsertMcpSource,
    toggleMcpSourceEnabled,
    removeMcpSource,
    probeMcpServer,
    openExtensionPath,
    checkAppUpdate,
    openAppUpdateModal,
    triggerOneClickAppUpdate,
    closeAppUpdateModal,
    openAppReleasePage,
    startAppAutoUpdate,
    showToast,
    taskDrawerOpen,
    openTaskDrawer,
    closeTaskDrawer,
    toggleTaskDrawer,
    writeTaskRecords,
    unverifiedWriteRecords,
    unverifiedInspectionsByAttemptId,
    sharedApprovalItems,
    activeWorkbenchTasks,
    taskBadgeSummary,
    refreshWriteTaskRecords,
    inspectUnverifiedWriteTask,
    resolveUnverifiedWriteTask,
    approveSharedApproval,
    rejectSharedApproval,
    dismissFinishedTaskCard,
    jumpToTaskOriginTopic,
  };
});
