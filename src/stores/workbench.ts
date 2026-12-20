import { defineStore } from "pinia";
import { computed, reactive, ref } from "vue";
import {
  buildAttachmentTextBlock,
  buildSkillSystemSection,
  clampMessageFontSize,
  clampUiZoom,
  clampUiZoomPercent,
  computeAutoZoom,
  displayBotModelLabel,
  extractAtFileMentions,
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
  remapModelOverridesToLocalBots,
  serializeTransferBundle,
  type ParsedProjectImport,
} from "@/services/transfer";
import {
  buildContextPlan,
  restorePromptImages,
  buildMeetingReportPrompt,
  findActiveContextAnchor,
  type ContextPlanResult,
  type DraftComposerContextInput,
} from "@/services/contextPipeline";
import { buildJudgeVerdictPrompt } from "@/services/compare";
import {
  acknowledgeSyncOutbox,
  applySyncPatch,
  buildSyncOpsFileName,
  buildSyncStateSnapshot,
  computeSyncSpaceKey,
  detectRemoteEncryptionRequirement,
  syncOutboxForSpace,
  decodeRemoteOpsWithWatermarks,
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
  resolveSyncConfigUpdate,
  sanitizeMessageForSync,
  shouldPausePlaintextUpload,
  SyncEpochAbortedError,
} from "@/services/syncEngine";
import {
  buildForkedTopicMessages,
  buildPinnedSummaryMarkdown,
  computeRemovedGroupBotIds,
  createWriteLockCoordinator,
  describeDispatchRecipient,
  evaluateTargetContextSync,
  findRegenerateTriggerUserMessage,
  isBotBusyInChat,
  isChatTargetStillAlive,
  migrateActiveTargetOnGroupDelete,
  normalizeGroupsState,
  pruneGroupBotIds,
  reconcileSnapshotHistory,
  releaseSequentialQueueIfMatch,
  reorderById,
  resolveChatGroupId,
  resolveLiveDispatchableBot,
  selectContextSyncBots,
  takeLocalTrigger,
  waitForLocalTurn,
  tryReserveSequentialQueue,
  validateChatDispatchTarget,
  validateOpenCodeBuildContext,
  type SequentialQueueEntry,
} from "@/services/workspace";
import {
  isLocalInstanceAlreadyAdded,
  shouldAutoOpenOnboarding,
} from "@/services/onboarding";
import { currentLocale, setLocale, t } from "@/i18n";
import {
  cancelApiChat,
  checkApiProfile,
  deleteApiSecret,
  loadLocalBotToken,
  requestApiChat,
  saveApiSecret,
} from "@/utils/nativeBridge";
import type {
  ActiveChatTarget,
  ActiveProgress,
  ApiImageInput,
  ApiProfile,
  AppUpdateCheckInfo,
  AppUpdateProgressPayload,
  AttachmentMeta,
  BotConfig,
  BotMetaResponse,
  BotRuntimeState,
  BotUpgradeCheckInfo,
  BotUpgradeRunInfo,
  BotUpgradeTarget,
  ChatMessage,
  ColorPalette,
  ConnectionStatus,
  ContextBudgetPreset,
  CustomPromptPreset,
  DefaultGroupConfig,
  DesktopEventEnvelope,
  DetectedExtensionPaths,
  DiscoveredAiProject,
  DiscoveredLocalBot,
  ExtensionsConfig,
  InlineButton,
  LedgerChannel,
  LocalProjectPathBinding,
  McpProbeResult,
  McpServerSummary,
  McpSourceEntry,
  MultiBotDispatchMode,
  PeerReplyContextPolicy,
  PersistedWorkbenchState,
  ProjectFileEntry,
  ProjectItem,
  ProjectWriteLock,
  QuickSnippet,
  ReasoningEffort,
  ReplyQuote,
  RequirementItem,
  RequirementStatus,
  SkillSummary,
  SyncConfig,
  SyncDeviceState,
  SyncOpRecord,
  ThemeMode,
  UiLocale,
  UiZoomMode,
  UsageUnitPrice,
} from "@/types/workbench";
import {
  createId,
  createIdempotencyKey,
  dmChatId,
  requirementChatId,
} from "@/utils/id";
import {
  acquireProjectWriteLock,
  checkAppUpdateNative,
  defaultExtensionsConfig,
  deletePersistedMessagesByIds,
  deletePersistedMessagesForChat,
  deleteSyncPassphraseNative,
  detectCommonExtensionPathsNative,
  discoverLocalAiProjects,
  discoverLocalBots,
  downloadAndInstallAppUpdateNative,
  ensureNativeNotificationPermission,
  exportJsonDocument,
  exportMarkdownDocument,
  getAppVersionNative,
  getBotCursor,
  getExtensionsConfigNative,
  getLocalDeviceInfoNative,
  getProjectWriteLocks,
  getWindowZoomMetrics,
  hasSyncPassphraseNative,
  isTauriRuntime,
  listMcpServersNative,
  listSkillsNative,
  listenWindowMetricsChanged,
  loadMessagesForChat,
  loadSyncMessages,
  loadSyncPassphraseNative,
  loadWorkbenchState,
  loadSyncJournal,
  ackSyncJournal,
  openAttachmentNative,
  openExtensionPathNative,
  openExternalUrlNative,
  openProjectFileNative,
  persistMessage,
  pickAndReadJsonDocument,
  pickLocalDirectory,
  probeMcpServerNative,
  readLocalBotLog,
  readProjectFileNative,
  readSkillNative,
  recordBotUsageNative,
  releaseProjectWriteLock,
  saveExtensionsConfigNative,
  saveSyncPassphraseNative,
  saveWorkbenchState,
  sendNativeNotification,
  setBotCursor,
  setCloseToTrayNative,
  setGlobalShortcutNative,
  setLocalBotAutostart,
  setWebviewZoomNative,
  setWindowTitleNative,
  startLocalBot,
  syncAppendDeviceOpsNative,
  syncMatchLocalReposNative,
  syncPullRemoteChangesNative,
  syncWriteDeviceStateNative,
} from "@/utils/nativeBridge";
import {
  BotConnection,
  checkBotUpgrade,
  restartBot,
  runBotUpgrade,
  shutdownBot,
} from "@/services/botClient";

function isPlaceholderToken(token: string): boolean {
  const t = (token || "").trim();
  return !t || /^your_[a-z0-9_]+_here$/i.test(t);
}

function normalizeLedgerBotEngine(raw?: string): "opencode" | "grok" | "antigravity" | null {
  const norm = (raw || "").trim().toLowerCase();
  if (norm === "opencode") return "opencode";
  if (norm === "grok") return "grok";
  if (norm === "antigravity" || norm === "agy") return "antigravity";
  return null;
}

function resolveLedgerChannel(raw: unknown): LedgerChannel {
  if (
    raw === "direct_api" ||
    raw === "subscription" ||
    raw === "litellm" ||
    raw === "unknown"
  ) {
    return raw;
  }
  return "subscription";
}

function maybeRecordBotUsage(
  botId: string,
  bot: BotConfig | undefined,
  rt: BotRuntimeState,
  ev: DesktopEventEnvelope,
  msg: ChatMessage,
): void {
  if (msg.senderType !== "bot" || !(ev.seq_id > 0)) return;
  const provider = normalizeLedgerBotEngine(bot?.engine || rt.engine);
  if (!provider) return;
  const p = ev.payload || {};
  const rawModel = typeof p.model === "string" ? p.model.trim() : "";
  const model = rawModel && rawModel !== "CLI 默认模型" ? rawModel : "unknown";
  const rawUsage = p.usage;
  const usage =
    rawUsage && typeof rawUsage === "object" && !Array.isArray(rawUsage)
      ? (rawUsage as Record<string, unknown>)
      : null;
  void recordBotUsageNative({
    eventId: `bot:${botId}:seq:${ev.seq_id}`,
    endedAt: ev.created_at || new Date().toISOString(),
    channel: resolveLedgerChannel(p.channel),
    provider,
    model,
    usage,
    requests: 1,
  }).catch(() => {});
}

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
    { label: "🔄 重置失效会话 (/new)", command: "/new", style: "primary" },
  ];
  msg.buttons = msg.buttons && msg.buttons.length > 0 ? [...msg.buttons, resetRow] : [resetRow];
}

function defaultAppearanceForEngine(
  engine: string,
  fallbackIndex = 0,
): { avatar: string; color: string } {
  const norm = (engine || "").trim().toLowerCase();
  switch (norm) {
    case "codex":
      return { avatar: "⚡", color: "#10a37f" };
    case "antigravity":
    case "agy":
      return { avatar: "🚀", color: "#3b82f6" };
    case "opencode":
      return { avatar: "🧩", color: "#8b5cf6" };
    case "grok":
      return { avatar: "🌌", color: "#f59e0b" };
    case "claude":
      return { avatar: "✴️", color: "#d97757" };
    default: {
      const palette = [
        { avatar: "🤖", color: "#4f8cff" },
        { avatar: "🛠️", color: "#0ea5e9" },
        { avatar: "🧠", color: "#6366f1" },
        { avatar: "🛰️", color: "#14b8a6" },
      ];
      return palette[fallbackIndex % palette.length];
    }
  }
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
    bots: [],
    group: {
      id: "default",
      name: "群聊",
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
}

export interface PendingExternalSend {
  dispatch?: ConfirmedDispatch;
  chatId: string;
  isGroup: boolean;
  rawText: string;
  stagedFiles: File[];
  stagedProjectFiles?: ProjectFileEntry[];
  activeSkillNames?: string[];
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
  const uiZoomMode = ref<UiZoomMode>("auto");
  const uiZoomScale = ref<number>(1.0);
  const effectiveUiZoom = ref<number>(1.0);
  const desktopNotifications = ref<boolean>(false);
  const systemPrefersDark = ref<boolean>(
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false,
  );
  const bots = ref<BotConfig[]>([]);
  const botRuntime = reactive<Record<string, BotRuntimeState>>({});
  const groups = ref<DefaultGroupConfig[]>([
    {
      id: "default",
      name: "群聊",
      botIds: [],
      mode: "mention",
      maxTurns: 4,
    },
  ]);
  const activeGroupScope = ref<string>("default");
  const groupFoldedById = reactive<Record<string, boolean>>({ default: true });
  const projects = ref<ProjectItem[]>([]);
  const requirements = ref<RequirementItem[]>([]);
  const unreadByChat = reactive<Record<string, number>>({});
  const activeTarget = ref<ActiveChatTarget | null>(null);

  const messagesByChat = reactive<Record<string, ChatMessage[]>>({});
  const progressByKey = reactive<Record<string, ActiveProgress>>({});
  const cancelPhaseByChat = reactive<Record<string, "idle" | "cancelling" | "cancelled">>({});
  const projectLocks = reactive<Record<string, ProjectWriteLock>>({});
  const lockConflictNotice = ref<{ projectId: string; holder: ProjectWriteLock } | null>(null);

  const replyDraft = ref<ReplyQuote | null>(null);
  const highlightedMessageId = ref<string | null>(null);
  const lightboxImageUrl = ref<string | null>(null);
  const toastMessage = ref<string | null>(null);
  const isSelectingMessages = ref<boolean>(false);
  const selectedMessageIds = ref<string[]>([]);
  const aiFilterBotIds = ref<string[]>([]);
  const aiFilterIncludeUser = ref<boolean>(false);
  const aiFilterOnlyReports = ref<boolean>(false);

  const appVersion = ref<string>("1.0.5");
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
  const runningJudge = ref<boolean>(false);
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
  const syncStatus = ref<"idle" | "syncing" | "synced" | "warning" | "error">("idle");
  const syncStatusMessage = ref<string>("");
  const syncHasPassphrase = ref<boolean>(false);
  const syncOutboxes = new Map<string, SyncOpRecord[]>();
  // Only pre-journal operations depend on the workbench snapshot for recovery.
  const legacyOutboxes = new Map<string, SyncOpRecord[]>();
  const deferredSyncPatches = new Map<string, SyncOpRecord[]>();
  let unassignedOps: SyncOpRecord[] = [];
  let syncPushTimer: number | null = null;
  let syncInFlight = false;
  let syncQueuedAfterFlight = false;
  let syncConfigEpoch = 0;
  let lastSyncPullAt = 0;
  const multiBotDispatchMode = ref<MultiBotDispatchMode>("sequential");
  const dmGroupFolded = ref<boolean>(false);
  const closeToTray = ref<boolean>(false);
  const globalShortcut = ref<string>("");
  const globalShortcutError = ref<string>("");
  const onboardingCompleted = ref<boolean>(false);
  const onboardingModalOpen = ref<boolean>(false);
  const customPromptPresets = ref<CustomPromptPreset[]>([]);
  const quickSnippets = ref<QuickSnippet[]>([]);
  const messageFontSize = ref<number>(14);
  const projectModelOverrides = reactive<Record<string, Record<string, string>>>({});
  const topicModelOverrides = reactive<Record<string, Record<string, string>>>({});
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
          showToast("已中断会议报告生成", 3500);
        }
      })
      .catch(() => {
        if (!silent) {
          showToast("已停止等待会议报告生成，远端请求可能仍在运行", 4500);
        }
      });
  }
  const gitContextTriggerSeq = ref<number>(0);
  const modelPickerTriggerSeq = ref<number>(0);
  const composerPrefillText = ref<{ text: string; seq: number } | null>(null);
  const extensionsConfig = ref<ExtensionsConfig>(defaultExtensionsConfig());
  const detectedExtensionPaths = ref<DetectedExtensionPaths>({
    configPath: "~/.moonstone/extensions.json",
    configExists: false,
    items: [],
  });
  const skills = ref<SkillSummary[]>([]);
  const mcpServers = ref<McpServerSummary[]>([]);
  const mcpProbeResults = reactive<Record<string, McpProbeResult>>({});
  const loadingExtensions = ref<boolean>(false);

  const pendingButtonKeys = reactive<Record<string, boolean>>({});
  const seenBotSeqs = new Set<string>();
  const pendingLocalTriggerIds = new Map<string, string[]>();
  const writeLockCoordinator = createWriteLockCoordinator({
    acquireBackendLock: (projectId, requirementId, requirementTitle, force) =>
      acquireProjectWriteLock(projectId, requirementId, requirementTitle, force),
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

  function enqueueLocalTriggerId(botId: string, chatId: string, triggerMsgId: string): void {
    const key = `${botId}:${chatId}`;
    const arr = pendingLocalTriggerIds.get(key);
    if (arr) arr.push(triggerMsgId);
    else pendingLocalTriggerIds.set(key, [triggerMsgId]);
  }

  function consumeLocalTriggerId(
    botId: string,
    chatId: string,
    explicitId?: string,
  ): string | undefined {
    const key = `${botId}:${chatId}`;
    const arr = pendingLocalTriggerIds.get(key);
    if (!arr) return explicitId;
    const head = takeLocalTrigger(arr, explicitId);
    if (arr.length === 0) pendingLocalTriggerIds.delete(key);
    return head;
  }

  async function completeLocalTurn(botId: string, chatId: string, triggerId?: string): Promise<void> {
    const turn = sequentialQueues.get(chatId)?.localTurn;
    if (turn?.botId === botId && triggerId && turn.triggerId !== triggerId) return;
    if (!pendingLocalTriggerIds.get(`${botId}:${chatId}`)?.length) {
      writeLockCoordinator.clearLocalBotPending(chatId, botId);
    }
    if (turn?.botId === botId) turn.finish();
    await maybeReleaseProjectLock(chatId);
  }

  function removeQueuedLocalTriggerId(botId: string, chatId: string, triggerMsgId: string): void {
    const key = `${botId}:${chatId}`;
    const arr = pendingLocalTriggerIds.get(key);
    if (!arr) return;
    const idx = arr.lastIndexOf(triggerMsgId);
    if (idx >= 0) arr.splice(idx, 1);
    if (arr.length === 0) pendingLocalTriggerIds.delete(key);
  }

  const connections = new Map<string, BotConnection>();
  let initialized = false;
  let toastTimer: number | null = null;
  let lastDesktopNotifyAt = 0;
  let lastAppliedZoom = 1.0;
  let zoomResizeTimer: number | null = null;
  let zoomSettleTimer: number | null = null;
  let zoomSyncSeq = 0;

  function showToast(msg: string, durationMs = 3200): void {
    toastMessage.value = msg;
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
    showToast(`🔍 界面缩放：${Math.round(effectiveUiZoom.value * 100)}%（Ctrl+0 恢复自动）`, 1800);
  }

  async function resetUiZoomAuto(): Promise<void> {
    uiZoomMode.value = "auto";
    await syncUiZoom();
    await saveState();
    showToast(`🔍 界面缩放已恢复自动适配（当前 ${Math.round(effectiveUiZoom.value * 100)}%）`, 2000);
  }

  function applyMessageFontSizeToDom(): void {
    if (typeof document === "undefined") return;
    document.documentElement.style.setProperty("--mf-msg-font-size", `${messageFontSize.value}px`);
  }

  async function setManualUiZoomPercent(percent: number): Promise<void> {
    const clampedPct = clampUiZoomPercent(percent);
    uiZoomMode.value = "manual";
    uiZoomScale.value = clampedPct / 100;
    await syncUiZoom();
    await saveState();
    showToast(`🔍 界面缩放：${Math.round(effectiveUiZoom.value * 100)}%（Ctrl+0 恢复自动）`, 1800);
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
    showToast(`🔤 正文字号已设为 ${next}px`, 1600);
  }

  async function setDesktopNotifications(enabled: boolean): Promise<void> {
    if (enabled) {
      const granted = await ensureNativeNotificationPermission();
      if (!granted) {
        desktopNotifications.value = false;
        await saveState();
        showToast("系统通知权限未开启，请在系统设置中允许 Moonstone 发送通知");
        return;
      }
      desktopNotifications.value = true;
      await saveState();
      showToast("🔔 已开启系统消息推送");
      void sendNativeNotification(
        "Moonstone 消息推送已开启",
        "当窗口处于后台或收到其他会话回复时，将通过系统通知提醒你。",
      );
      return;
    }
    desktopNotifications.value = false;
    await saveState();
    showToast("🔕 已关闭系统消息推送");
  }

  async function toggleDesktopNotifications(): Promise<void> {
    await setDesktopNotifications(!desktopNotifications.value);
  }

  const activeChatId = computed(() => activeTarget.value?.chatId || "");

  const projectScope = computed(() => {
    const target = activeTarget.value;
    if (target?.kind === "dm") return dmChatId(target.botId);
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
      name: "群聊",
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

  const syncedLocalTokenMap = new Map<string, string>();

  function buildLocalTokenSecretId(botId: string): string {
    const clean = botId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) || createId("bot");
    return `local_tok_${clean}`;
  }

  async function syncLocalBotSecrets(): Promise<void> {
    if (!isTauriRuntime()) return;
    for (const bot of bots.value) {
      if (bot.api) continue;
      if (bot.token && !isPlaceholderToken(bot.token)) {
        if (!bot.tokenSecretId || !bot.tokenSecretId.startsWith("local_tok_")) {
          bot.tokenSecretId = buildLocalTokenSecretId(bot.id);
        }
        if (syncedLocalTokenMap.get(bot.tokenSecretId) !== bot.token) {
          try {
            await saveApiSecret(bot.tokenSecretId, bot.token);
            syncedLocalTokenMap.set(bot.tokenSecretId, bot.token);
          } catch {
            // Fall back cleanly if platform storage is unavailable
          }
        }
      }
    }
  }

  async function saveState(): Promise<void> {
    await syncLocalBotSecrets();
    const tauri = isTauriRuntime();
    const snapshotBots = bots.value.map((b) =>
      tauri && !b.api && b.tokenSecretId && syncedLocalTokenMap.has(b.tokenSecretId)
        ? { ...b, token: "" }
        : b,
    );
    const snapshot: PersistedWorkbenchState = {
      locale: uiLocale.value,
      themeMode: themeMode.value,
      colorPalette: colorPalette.value,
      uiZoomMode: uiZoomMode.value,
      uiZoomScale: uiZoomScale.value,
      desktopNotifications: desktopNotifications.value,
      autoCheckUpdates: autoCheckUpdates.value,
      externalSendAckBotIds: externalSendAckBotIds.value,
      chatSystemPrompts: { ...chatSystemPrompts },
      includeProjectBgByChat: { ...includeProjectBgByChat },
      shareGroupContextByChat: { ...shareGroupContextByChat },
      compareViewByChat: { ...compareViewByChat },
      multiBotDispatchMode: multiBotDispatchMode.value,
      dmGroupFolded: dmGroupFolded.value,
      groupFolded: Boolean(groupFoldedById[groups.value[0]?.id ?? "default"]),
      groupFoldedById: { ...groupFoldedById },
      messageFontSize: messageFontSize.value,
      closeToTray: closeToTray.value,
      globalShortcut: globalShortcut.value || undefined,
      onboardingCompleted: onboardingCompleted.value,
      customPromptPresets: JSON.parse(JSON.stringify(customPromptPresets.value)),
      quickSnippets: JSON.parse(JSON.stringify(quickSnippets.value)),
      projectModelOverrides: JSON.parse(JSON.stringify(projectModelOverrides)),
      topicModelOverrides: JSON.parse(JSON.stringify(topicModelOverrides)),
      topicReasoningOverrides: JSON.parse(JSON.stringify(topicReasoningOverrides)),
      peerReplyContextPolicy: peerReplyContextPolicy.value,
      peerReplyPolicyByChat: { ...peerReplyPolicyByChat },
      contextBudgetPreset: contextBudgetPreset.value,
      usageUnitPrices: JSON.parse(JSON.stringify(usageUnitPrices)),
      syncConfig: JSON.parse(JSON.stringify(syncConfig.value)),
      pendingSyncOps: unassignedOps,
      syncOutboxes: Object.fromEntries(legacyOutboxes),
      deferredSyncPatches: Object.fromEntries(deferredSyncPatches),
      localProjectPaths: JSON.parse(JSON.stringify(localProjectPaths)),
      deletedProjectTombstones: { ...deletedProjectTombstones },
      deletedRequirementTombstones: { ...deletedRequirementTombstones },
      deletedMessageTombstones: { ...deletedMessageTombstones },
      bots: snapshotBots,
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
    void setWindowTitleNative(t("app.title"));
    if (loaded.themeMode === "light" || loaded.themeMode === "dark" || loaded.themeMode === "system") {
      themeMode.value = loaded.themeMode;
    } else {
      themeMode.value = "system";
    }
    const validPalettes: ColorPalette[] = ["ocean", "emerald", "amber", "rose", "violet", "graphite"];
    if (loaded.colorPalette && validPalettes.includes(loaded.colorPalette)) {
      colorPalette.value = loaded.colorPalette;
    } else {
      colorPalette.value = "ocean";
    }
    uiZoomMode.value = loaded.uiZoomMode === "manual" ? "manual" : "auto";
    uiZoomScale.value = typeof loaded.uiZoomScale === "number" ? clampUiZoom(loaded.uiZoomScale) : 1.0;
    desktopNotifications.value = loaded.desktopNotifications === true;
    autoCheckUpdates.value = loaded.autoCheckUpdates !== false;
    externalSendAckBotIds.value = Array.isArray(loaded.externalSendAckBotIds)
      ? loaded.externalSendAckBotIds.filter((id): id is string => typeof id === "string")
      : [];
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
    if (loaded.deletedMessageTombstones) {
      Object.assign(deletedMessageTombstones, loaded.deletedMessageTombstones);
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
    globalShortcut.value = typeof loaded.globalShortcut === "string" ? loaded.globalShortcut.trim() : "";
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
    applyMessageFontSizeToDom();
    void setCloseToTrayNative(closeToTray.value);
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

    bots.value = loaded.bots;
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
    if (isTauriRuntime()) {
      let migratedPlainToken = false;
      for (const bot of bots.value) {
        if (bot.api) continue;
        if (bot.tokenSecretId && bot.tokenSecretId.startsWith("local_tok_")) {
          try {
            const loadedToken = await loadLocalBotToken(bot.tokenSecretId);
            if (loadedToken) {
              bot.token = loadedToken;
              syncedLocalTokenMap.set(bot.tokenSecretId, loadedToken);
            }
          } catch {
            // Keep existing fallback token if secret missing
          }
        } else if (bot.token && !isPlaceholderToken(bot.token)) {
          migratedPlainToken = true;
        }
      }
      if (migratedPlainToken) {
        await saveState();
      }
    }
    const normProjects = loaded.projects.map((p) => ({
      ...p,
      icon: p.icon || "📁",
    }));
    const legacyGroup = {
      ...loaded.group,
      name: !loaded.group.name || loaded.group.name === "默认群组" ? "群聊" : loaded.group.name,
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
    if (cleanedStaleTombstones) {
      await saveState();
    }
    Object.assign(unreadByChat, loaded.unreadByChat || {});
    activeTarget.value = loaded.activeTarget;

    // Load persisted seq_id watermarks before opening WebSocket connections
    for (const bot of bots.value) {
      const rt = ensureRuntime(bot.id);
      rt.lastSeqId = await getBotCursor(bot.id);
    }

    // Load persisted messages for current chat
    if (activeTarget.value) {
      await loadChatHistory(activeTarget.value.chatId);
    }

    // Load any active project write locks
    const locks = await getProjectWriteLocks();
    for (const l of locks) {
      projectLocks[l.project_id] = l;
    }

    // Start connections for all configured bots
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

    // Resolve runtime app version & schedule silent startup + periodic update checks (if enabled)
    void refreshExtensions(activeProject.value?.workDir);
    if (syncConfig.value.enabled) {
      void refreshSyncPassphraseStatus();
      window.setTimeout(() => void syncNow("boot"), 1500);
    } else {
      void refreshSyncPassphraseStatus();
    }
    void getAppVersionNative("1.0.5").then((ver) => {
      if (ver) appVersion.value = ver;
    });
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

  function ensureBotConnection(bot: BotConfig): BotConnection | undefined {
    if (bot.api) {
      void checkApiBot(bot);
      return;
    }
    const existing = connections.get(bot.id);
    if (existing) {
      existing.updateConfig(bot);
      return existing;
    }
    ensureRuntime(bot.id);
    const conn = new BotConnection(bot, {
      onStatusChange: (botId: string, status: ConnectionStatus, error?: string) => {
        const rt = ensureRuntime(botId);
        rt.status = status;
        rt.lastError = error;
        if (status === "online") {
          if (typeof activeTarget !== "undefined" && activeTarget.value?.kind === "requirement") {
            void syncRequirementContext(activeTarget.value.requirementId, [botId]);
          }
          if (requirements.value.some((r) => writeLockCoordinator.hasRunningLocalTask(r.chatId, botId))) {
            void connections.get(botId)?.catchUpHttp(rt.lastSeqId ?? 0)?.catch?.(() => {});
          }
        } else if (status === "offline" || status === "error") {
          // A dropped event stream says nothing about the remote write outcome.
          for (const prog of Object.values(progressByKey)) {
            if (prog.botId === botId && prog.source === "local") {
              prog.text = "连接中断，等待确认任务状态";
            }
          }
          if (requirements.value.some((r) => writeLockCoordinator.hasRunningLocalTask(r.chatId, botId))) {
            showToast("连接中断，保留项目写锁。请等待完成事件，强制接管前请确认远端已停止写入。", 6000);
          }
        }
      },
      onMeta: (botId: string, meta: BotMetaResponse, latencyMs: number) => {
        const rt = ensureRuntime(botId);
        rt.agentId = meta.agent_id;
        rt.displayName = meta.display_name;
        rt.botHandle = meta.bot_handle;
        rt.engine = meta.engine;
        rt.version = meta.version;
        rt.groupBusEnabled = meta.group_bus_enabled;
        if (latencyMs > 0) rt.latencyMs = latencyMs;
      },
      onEvent: (botId: string, ev: DesktopEventEnvelope) => {
        void handleBotEvent(botId, ev);
      },
      getLastSeq: (botId: string) => ensureRuntime(botId).lastSeqId,
    });
    connections.set(bot.id, conn);
    if (bot.enabled) {
      conn.connect();
    }
    return conn;
  }

  async function syncAllConnections(): Promise<void> {
    await Promise.all(bots.value.filter((bot) => bot.api).map(checkApiBot));
    for (const conn of connections.values()) {
      await conn.syncNow();
    }
  }

  async function loadChatHistory(chatId: string): Promise<void> {
    if (!chatId) return;
    const rows = await loadMessagesForChat(chatId, 500);
    for (const m of rows) {
      attachStaleSessionRecoveryButton(m);
      if (m.botId && m.seqId) {
        seenBotSeqs.add(`${m.botId}:${m.seqId}`);
      }
    }
    messagesByChat[chatId] = rows;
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
    const curList = messagesByChat[chatId] || [];
    for (let i = 0; i < curList.length; i += 1) {
      const candidate = curList[i];
      if (candidate.senderType !== "user" || !idSet.has(candidate.id)) continue;
      for (let j = i + 1; j < curList.length; j += 1) {
        const follower = curList[j];
        if (follower.kind === "context_divider" || follower.senderType === "user") break;
        if (follower.senderType === "bot" && !follower.triggerMessageId && !idSet.has(follower.id)) {
          follower.triggerMessageId = candidate.id;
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

    if (replyDraft.value && idSet.has(replyDraft.value.messageId)) {
      replyDraft.value = null;
    }
    if (highlightedMessageId.value && idSet.has(highlightedMessageId.value)) {
      highlightedMessageId.value = null;
    }
    cancelQueuedBotsIfTriggerDeleted(chatId, idSet);

    for (const id of cleanIds) deletedMessageTombstones[id] = deletedAt;
    for (const op of ops) enqueueSyncOp(spaceKey, op);
    selectedMessageIds.value = selectedMessageIds.value.filter((id) => !idSet.has(id));
    if (selectedMessageIds.value.length === 0 || (messagesByChat[chatId]?.length || 0) === 0) {
      exitMessageSelectMode();
    }

    const count = Math.max(removedInMem, persistedRemoved);
    showToast(`🗑 已删除 ${count} 条消息`);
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
    messagesByChat[cid] = [];
    if (replyDraft.value) {
      replyDraft.value = null;
    }
    highlightedMessageId.value = null;
    cancelQueuedBotsIfTriggerDeleted(cid, null);
    await deletePersistedMessagesForChat(cid);
    exitMessageSelectMode();
    showToast("🧹 已清空当前会话的全部本地消息");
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
    if (req) {
      await selectRequirement(req.id);
    } else if (chatId.startsWith("dm:")) {
      const botId = chatId.slice(3);
      if (bots.value.some((b) => b.id === botId)) {
        await selectDM(botId);
      }
    }
    if (highlightMsgId) {
      highlightedMessageId.value = highlightMsgId;
      window.setTimeout(() => {
        if (highlightedMessageId.value === highlightMsgId) {
          highlightedMessageId.value = null;
        }
      }, 2800);
    }
  }

  async function appendAndPersistMessage(msg: ChatMessage): Promise<void> {
    const spaceKey = captureSyncSpace();
    if (!messagesByChat[msg.chatId]) {
      messagesByChat[msg.chatId] = await loadMessagesForChat(msg.chatId, 500);
    }
    const list = messagesByChat[msg.chatId];
    if (msg.botId && msg.seqId && list.some((m) => m.botId === msg.botId && m.seqId === msg.seqId)) {
      return;
    }
    const existingIdx = list.findIndex((m) => m.id === msg.id);
    if (existingIdx >= 0) {
      list[existingIdx] = msg;
    } else {
      list.push(msg);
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
  }

  async function resetActiveDmSession(): Promise<void> {
    const target = activeTarget.value;
    if (!target || !isPrivate.value) return;
    await sendChatMessage("/new");
  }

  async function handleBotEvent(botId: string, ev: DesktopEventEnvelope): Promise<void> {
    const rt = ensureRuntime(botId);
    const dedupKey = `${botId}:${ev.seq_id}`;
    if (ev.seq_id > 0 && seenBotSeqs.has(dedupKey)) {
      return;
    }
    if (ev.seq_id > 0) {
      seenBotSeqs.add(dedupKey);
      if (ev.seq_id > rt.lastSeqId) {
        rt.lastSeqId = ev.seq_id;
        void setBotCursor(botId, ev.seq_id);
      }
    }

    const bot = bots.value.find((b) => b.id === botId);
    const p = ev.payload || {};
    const chatId = ev.chat_id || String(p.chat_id || "");
    if (!chatId) return;
    if (!isChatTargetStillAlive({ chatId, requirements: requirements.value, bots: bots.value })) {
      return;
    }

    const senderName = String(p.display_name || bot?.name || botId);
    const explicitTrigger = String(p.trigger_message_id || p.reply_to || "").trim() || undefined;

    switch (ev.type) {
      case "progress_start": {
        const progressId = String(p.progress_id || createId("prog"));
        cancelPhaseByChat[chatId] = "idle";
        progressByKey[`${botId}:${progressId}`] = {
          source: "local",
          progressId,
          chatId,
          botId,
          displayName: senderName,
          text: String(p.text || "处理中…"),
          startedAt: Date.now(),
          updatedAt: Date.now(),
          cancelPhase: "idle",
        };
        break;
      }
      case "progress_update": {
        const progressId = String(p.progress_id || "");
        const key = `${botId}:${progressId}`;
        const cur = progressByKey[key];
        if (cur) {
          cur.text = String(p.text || cur.text);
          cur.updatedAt = Date.now();
        } else {
          progressByKey[key] = {
            source: "local",
            progressId,
            chatId,
            botId,
            displayName: senderName,
            text: String(p.text || "正在处理…"),
            startedAt: Date.now(),
            updatedAt: Date.now(),
            cancelPhase: "idle",
          };
        }
        break;
      }
      case "progress_finish": {
        const progressId = String(p.progress_id || "");
        delete progressByKey[`${botId}:${progressId}`];
        cancelPhaseByChat[chatId] = "idle";
        const triggerId = consumeLocalTriggerId(botId, chatId, explicitTrigger);
        const msg: ChatMessage = {
          id: String(p.message_id || `${botId}_seq_${ev.seq_id}`),
          chatId,
          botId,
          seqId: ev.seq_id,
          senderType: "bot",
          senderName,
          senderAvatar: bot?.avatar || "🤖",
          senderColor: bot?.color || "#4f8cff",
          text: String(p.text || ""),
          ...(triggerId ? { triggerMessageId: triggerId } : {}),
          createdAt: ev.created_at || new Date().toISOString(),
        };
        attachStaleSessionRecoveryButton(msg);
        await appendAndPersistMessage(msg);
        maybeRecordBotUsage(botId, bot, rt, ev, msg);
        await completeLocalTurn(botId, chatId, triggerId);
        notifyIfInactive(chatId, senderName, msg.text);
        if (isMissingRemoteSessionReply(msg.text)) {
          showToast("会话已失效，请使用回复中的重置按钮，确认后再手动发送原问题。");
        }
        break;
      }
      case "progress_delete": {
        const progressId = String(p.progress_id || "");
        delete progressByKey[`${botId}:${progressId}`];
        const triggerId = consumeLocalTriggerId(botId, chatId, explicitTrigger);
        await completeLocalTurn(botId, chatId, triggerId);
        break;
      }
      case "cancel_status": {
        const status = String(p.status || "cancelled");
        if (status === "cancelling") {
          cancelPhaseByChat[chatId] = "cancelling";
          for (const prog of Object.values(progressByKey)) {
            if (prog.chatId === chatId && prog.botId === botId) {
              prog.cancelPhase = "cancelling";
            }
          }
        } else if (status === "cancelled") {
          cancelPhaseByChat[chatId] = "cancelled";
          for (const [k, prog] of Object.entries(progressByKey)) {
            if (prog.chatId === chatId && prog.botId === botId) {
              delete progressByKey[k];
            }
          }
          pendingLocalTriggerIds.delete(`${botId}:${chatId}`);
          await completeLocalTurn(botId, chatId);
          window.setTimeout(() => {
            if (cancelPhaseByChat[chatId] === "cancelled") {
              cancelPhaseByChat[chatId] = "idle";
            }
          }, 3000);
        }
        break;
      }
      case "message": {
        const rawButtons = Array.isArray(p.buttons) ? (p.buttons as InlineButton[][]) : undefined;
        // A side message during streaming is not the progress completion event.
        const hasProgress = Object.values(progressByKey).some(
          (p) => p.source === "local" && p.chatId === chatId && p.botId === botId,
        );
        const triggerId = hasProgress ? explicitTrigger : consumeLocalTriggerId(botId, chatId, explicitTrigger);
        const msg: ChatMessage = {
          id: String(p.message_id || `${botId}_seq_${ev.seq_id}`),
          chatId,
          botId,
          seqId: ev.seq_id,
          senderType: "bot",
          senderName,
          senderAvatar: bot?.avatar || "🤖",
          senderColor: bot?.color || "#4f8cff",
          text: String(p.text || ""),
          ...(triggerId ? { triggerMessageId: triggerId } : {}),
          buttons: rawButtons,
          createdAt: ev.created_at || new Date().toISOString(),
        };
        attachStaleSessionRecoveryButton(msg);
        await appendAndPersistMessage(msg);
        maybeRecordBotUsage(botId, bot, rt, ev, msg);
        if (!hasProgress) await completeLocalTurn(botId, chatId, triggerId);
        notifyIfInactive(chatId, senderName, msg.text);
        if (isMissingRemoteSessionReply(msg.text)) {
          showToast("会话已失效，请使用回复中的重置按钮，确认后再手动发送原问题。");
        }
        break;
      }
      case "file": {
        const att = p.attachment as AttachmentMeta | undefined;
        if (att) {
          att.botId = botId;
        }
        const msg: ChatMessage = {
          id: String(p.message_id || `${botId}_file_${ev.seq_id}`),
          chatId,
          botId,
          seqId: ev.seq_id,
          senderType: "bot",
          senderName,
          senderAvatar: bot?.avatar || "🤖",
          senderColor: bot?.color || "#4f8cff",
          text: String(p.caption || ""),
          attachments: att ? [att] : undefined,
          createdAt: ev.created_at || new Date().toISOString(),
        };
        await appendAndPersistMessage(msg);
        notifyIfInactive(chatId, senderName, att ? `[文件] ${att.name}` : "发送了一个文件");
        break;
      }
      case "reaction": {
        const targetMsgId = String(p.message_id || "");
        const emoji = String(p.emoji || "");
        const list = messagesByChat[chatId] || [];
        const found = list.find((m) => m.id === targetMsgId);
        if (found && emoji) {
          if (!found.reactions) found.reactions = [];
          if (!found.reactions.some((r) => r.botId === botId && r.emoji === emoji)) {
            found.reactions.push({ emoji, botId });
            await persistMessage(found);
          }
        }
        break;
      }
      default:
        break;
    }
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
      scopeLabel = `${proj?.name || "工作项目"} / ${req.title} · ${senderName}`;
    }
    const preview = (body || "").replace(/\s+/g, " ").trim().slice(0, 120) || "收到一条新回复";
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
          reject(new Error("读取图片文件失败"));
          return;
        }
        resolve({ dataUrl: result, base64: result.slice(comma + 1) });
      };
      reader.onerror = () => reject(new Error("读取图片文件失败"));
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

  function abortChatExecution(chatId: string, groupIdForCancel?: string): void {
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
    const isPrivateScope = groupIdForCancel
      ? groupIdForCancel.startsWith("dm:")
      : (chatId.startsWith("dm:") && !chatId.startsWith("grp:"));
    const scopeGroupId = groupIdForCancel ?? resolveGroupIdForChat(chatId);
    const cancelTargets = isPrivateScope
      ? bots.value.filter((b) => !b.api && chatId.startsWith(dmChatId(b.id)))
      : bots.value.filter((b) => {
          if (b.api) return false;
          const grp = groups.value.find((g) => g.id === scopeGroupId);
          return grp ? grp.botIds.includes(b.id) : false;
        });
    for (const b of cancelTargets) {
      if (ensureRuntime(b.id).status === "online") {
        void connections.get(b.id)?.cancelChat(chatId, !isPrivateScope).catch(() => {});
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
    const labelMap: Record<PeerReplyContextPolicy, string> = {
      compact: t("sidebar.policy.compact"),
      full: t("sidebar.policy.full"),
      latest_only: t("sidebar.policy.latest"),
    };
    showToast(t("composer.peerPolicySwitched", { label: labelMap[policy] }));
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
    const projectBackground =
      isChatProjectBackgroundEnabled(cid) && proj?.background?.trim() ? proj.background.trim() : "";

    const enabledSkills = skills.value.filter((s) => s.enabled);
    const skillSystemSection = buildSkillSystemSection({
      autoIndexSkills: extensionsConfig.value.autoInjectSkillIndex ? enabledSkills : [],
      activeSkills: [],
    });
    const combinedSystemPrompt = [chatPrompt, skillSystemSection].filter(Boolean).join("\n\n");

    return buildContextPlan(messagesByChat[cid] || [], pickedBot.id, cid, {
      systemPrompt: combinedSystemPrompt || undefined,
      projectBackground: projectBackground || undefined,
      shareGroupContext: isGroupContextShared(cid),
      isPrivate: cid.startsWith("dm:"),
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
  ): Promise<{ ok: true; release: () => Promise<void> } | { ok: false }> {
    const res = await writeLockCoordinator.acquire(proj, req, force);
    if (!res.ok) {
      if (res.holder) {
        if (showComposerTakeoverBar) {
          lockConflictNotice.value = { projectId: proj.id, holder: res.holder };
          showToast(
            `项目「${proj.name}」正被「${res.holder.requirement_title}」占用写锁，请等待或手动强制接管。`,
            4500,
          );
        } else {
          showToast(
            `项目「${proj.name}」正被「${res.holder.requirement_title}」占用写锁，请等待当前写入完成后再试。`,
            4500,
          );
        }
      } else {
        showToast(`项目「${proj.name}」当前无法取得写锁，请稍后重试。`, 4500);
      }
      return { ok: false };
    }
    if (lockConflictNotice.value?.projectId === proj.id) {
      lockConflictNotice.value = null;
    }
    return {
      ok: true,
      release: res.release,
    };
  }

  type ApiTurnOptions = {
    latestImages?: ApiImageInput[];
    activeSkillNames?: string[];
    overridePeerPolicy?: PeerReplyContextPolicy;
    cutoffMessageId?: string;
    allowCutoffTargetWithoutRecipient?: boolean;
  };

  async function prepareApiTurn(
    bot: BotConfig,
    chatId: string,
    opts: ApiTurnOptions | undefined,
    history: readonly ChatMessage[],
  ) {
    if (!bot.api) throw new Error("目标模型不可用");
    const chatGid = resolveGroupIdForChat(chatId);
    const chatPrompt =
      chatSystemPrompts[chatId]?.trim() ||
      (chatGid ? chatSystemPrompts[chatGid]?.trim() : "") ||
      bot.api.systemPrompt?.trim() ||
      "";
    const req = requirements.value.find((r) => r.chatId === chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : null;
    const projectWorkDir = proj?.workDir?.trim() || undefined;
    const projectBackground =
      isChatProjectBackgroundEnabled(chatId) && proj?.background?.trim() ? proj.background.trim() : "";

    const enabledSkills = extensionsConfig.value.autoInjectSkillIndex
      ? skills.value.filter((s) => s.enabled).map((item) => ({ ...item })) : [];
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
    const skillSystemSection = buildSkillSystemSection({
      autoIndexSkills: enabledSkills,
      activeSkills: activeSkillsLoaded,
    });
    const combinedSystemPrompt = [chatPrompt, skillSystemSection].filter(Boolean).join("\n\n");

    const planOpts = {
      systemPrompt: combinedSystemPrompt || undefined,
      projectBackground: projectBackground || undefined,
      latestImages: opts?.latestImages,
      shareGroupContext,
      isPrivate: chatId.startsWith("dm:"),
      peerPolicy,
      budgetPreset,
      cutoffMessageId: opts?.cutoffMessageId,
      allowCutoffTargetWithoutRecipient: opts?.allowCutoffTargetWithoutRecipient,
    };
    const plan = buildContextPlan(history, bot.id, chatId, planOpts);
    const rebuildPlan = (
      liveHistory?: readonly ChatMessage[],
      deletedIds?: Record<string, string>,
    ) => buildContextPlan(reconcileSnapshotHistory(history, liveHistory, deletedIds), bot.id, chatId, planOpts);
    return { plan, rebuildPlan, projectWorkDir, effectiveProfile, resolvedModel, shouldEnableMcp };
  }

  async function runApiTurn(
    bot: BotConfig,
    chatId: string,
    opts?: ApiTurnOptions & {
      prepared?: Promise<Awaited<ReturnType<typeof prepareApiTurn>>>;
      queue?: SequentialQueueEntry;
      onFailure?: (reason: string) => void;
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
    if (!dispatchCheck.ok) return opts?.onFailure?.("目标不可用");

    const key = `${bot.id}:${chatId}`;
    if (apiPending.has(key)) return opts?.onFailure?.("已有请求");

    const buildCheck = validateOpenCodeBuildContext({
      bot,
      chatId,
      requirements: requirements.value,
      projects: projects.value,
    });
    if (!buildCheck.ok) {
      opts?.onFailure?.("项目不可写");
      showToast(
        `${bot.name} 可写模式（build）要求在已绑定项目目录的话题中使用，请先绑定目录或切回只读 plan 模式`,
        4500,
      );
      return;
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
      text: "正在等待模型回复…",
      streamingText: "",
      streamingReasoning: "",
      startedAt: Date.now(),
      updatedAt: Date.now(),
      cancelPhase: "idle",
    };
    let flushTimer: number | null = null;
    try {
      if (buildCheck.needsLock) {
        const lockGuard = await acquireManagedWriteLock(
          buildCheck.project,
          buildCheck.requirement,
          false,
        );
        if (!lockGuard.ok) {
          opts?.onFailure?.("无法取得写锁");
          return;
        }
        releaseTurnWriteLock = lockGuard.release;
        if (
          apiPending.get(key) !== requestId || opts?.queue?.cancelled ||
          !isChatTargetStillAlive({ chatId, requirements: requirements.value, bots: bots.value })
        ) {
          return;
        }
      }
      const isCurrent = () => apiPending.get(key) === requestId && !opts?.queue?.cancelled;
      const liveChatMessages =
        typeof messagesByChat !== "undefined" ? (messagesByChat[chatId] ?? []) : [];
      const preparedTurn = await (opts?.prepared ?? prepareApiTurn(bot, chatId, opts, liveChatMessages));
      if (!isCurrent()) return;
      const { projectWorkDir, effectiveProfile, resolvedModel, shouldEnableMcp } = preparedTurn;
      const plan =
        opts?.prepared && typeof preparedTurn.rebuildPlan === "function"
          ? preparedTurn.rebuildPlan(
              typeof messagesByChat !== "undefined" ? messagesByChat[chatId] : undefined,
              typeof deletedMessageTombstones !== "undefined" ? deletedMessageTombstones : undefined,
            )
          : preparedTurn.plan;
      if (
        plan.cutoffMissing ||
        plan.cutoffTargetMismatch ||
        !plan.turns.some((turn) => turn.role === "user")
      ) {
        opts?.onFailure?.("原始问题已不可用");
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
          if (!prog.streamingText) prog.text = "正在深度思考…";
        }
        if (pendingDelta) {
          prog.streamingText = `${prog.streamingText || ""}${pendingDelta}`;
          pendingDelta = "";
          prog.text = "正在流式输出…";
        }
        prog.updatedAt = Date.now();
        flushedOnce = true;
      };
      const result = await requestApiChat(
        effectiveProfile,
        turns,
        requestId,
        (chunk) => {
          if (apiPending.get(key) !== requestId) return;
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
              prog.text = chunk.statusText || "正在纯只读模式重新生成…";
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
      const resolvedTriggerId = opts?.cutoffMessageId?.trim() || plan.targetUserMessageId;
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
        modelName: resolvedModel ? resolvedModel.displayLabel : displayBotModelLabel(bot.api, uiLocale.value),
        ...(resolvedTriggerId ? { triggerMessageId: resolvedTriggerId } : {}),
        ...(opts?.allowCutoffTargetWithoutRecipient ? { regenerateRecipientId: bot.id } : {}),
        createdAt: new Date().toISOString(),
      });
      notifyIfInactive(chatId, bot.name, result.content);
    } catch (err) {
      if (apiPending.get(key) === requestId) {
        const detail =
          typeof err === "string" && err.trim()
            ? err.trim()
            : err instanceof Error && err.message.trim()
              ? err.message.trim()
              : "模型请求失败";
        if (opts?.onFailure) {
          opts.onFailure(detail);
        } else {
          showToast(`${bot.name} 请求失败：${detail}`, 6000);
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
      if (releaseTurnWriteLock) {
        await releaseTurnWriteLock();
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
          showToast("已中断本地等待，远端服务可能仍在生成并产生费用", 4500);
        }
      })
      .catch(() => {
        if (!silent) {
          showToast("已停止接收回复，远端请求可能仍在运行并产生费用", 4500);
        }
      });
  }

  async function sendChatMessage(
    rawText: string,
    stagedFiles: File[] = [],
    forceLockOverride = false,
    opts?: {
      confirmedDispatch?: ConfirmedDispatch;
      onConfirmed?: () => void;
      explicitTargetBotIds?: string[];
      stagedProjectFiles?: ProjectFileEntry[];
      activeSkillNames?: string[];
      dispatchMode?: MultiBotDispatchMode;
      overridePeerPolicy?: PeerReplyContextPolicy;
    },
  ): Promise<boolean> {
    const target = activeTarget.value;
    if (!target) return false;
    const text = rawText.trim();
    const incomingProjectFiles = opts?.stagedProjectFiles ?? [];
    if (!text && stagedFiles.length === 0 && incomingProjectFiles.length === 0) return false;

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

    const mentions = extractMentions(text);
    const apiBots = explicitOrderIds
      ? resolveOrderedTargetBots(
          targetBots.filter((b): b is BotConfig & { api: ApiProfile } => Boolean(b.api)),
          explicitOrderIds,
        )
      : targetBots.filter(
          (b) => b.api && (privateChat || mentionsApi(text, b.api.handle)),
        );
    const localBots = explicitOrderIds
      ? resolveOrderedTargetBots(
          targetBots.filter((b) => !b.api && ensureRuntime(b.id).status === "online"),
          explicitOrderIds,
        )
      : targetBots.filter(
          (b) =>
            !b.api &&
            ensureRuntime(b.id).status === "online" &&
            (!apiBots.length || mentions.includes((ensureRuntime(b.id).botHandle || b.name).toLowerCase())),
        );
    const onlineBots = explicitOrderIds
      ? resolveOrderedTargetBots([...localBots, ...apiBots], explicitOrderIds)
      : [...localBots, ...apiBots];

    if (explicitOrderIds?.some((id) => !onlineBots.some((bot) => bot.id === id))) {
      const missing = targetBots.filter((bot) => explicitSet?.has(bot.id) && !onlineBots.includes(bot));
      showToast(`${missing.map((b) => b.name).join("、") || "所选 Bot"} 已离线或不可用，本次未发送`);
      return false;
    }
    const recipients = onlineBots.map(describeDispatchRecipient);
    if (confirmed && (
      confirmed.workDir !== workDirAtSend ||
      JSON.stringify(confirmed.target) !== JSON.stringify(target) ||
      JSON.stringify(confirmed.recipients) !== JSON.stringify(recipients)
    )) {
      showToast("会话或收件人已变更，请重新确认发送");
      return false;
    }
    const activeQueue = sequentialQueues.get(target.chatId);
    for (const b of apiBots) {
      const rt = ensureRuntime(b.id);
      if (rt.status !== "online") {
        showToast(rt.lastError || `请先启用并配置 ${b.name}`);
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
        showToast(`${b.name} 仍在回复或排队中，请稍候或先停止请求`);
        return false;
      }
      if (text.startsWith("/")) {
        showToast("直连和 API Bot 不支持本机 /斜杠 指令（请使用顶部「新上下文」或「预设」按钮）");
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
          `${b.name} 可写模式（build）要求在已绑定项目目录的话题中使用，请先绑定目录或切回只读 plan 模式`,
          4500,
        );
        return false;
      }
    }

    if (onlineBots.length === 0) {
      showToast(
        !privateChat && targetBots.some((b) => b.api)
          ? "请使用 @点名或在输入框上方勾选要回复的 Bot"
          : "当前会话没有在线的 Bot，请检查连接。",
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
      showToast("本地 Bot 尚有任务未结束，请等待后再顺序发送");
      return false;
    }
    if (activeQueue) {
      if (effectiveDispatchMode === "sequential") {
        showToast("当前话题已有串行任务正在执行，请等待完成或先停止当前队列");
        return false;
      }
      const busyBot = onlineBots.find((b) => activeQueue.botIds.has(b.id) || activeQueue.localTurn?.botId === b.id);
      if (busyBot) {
        showToast(`${busyBot.name} 仍在排队中，请等待当前队列完成或先停止`);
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
        showToast("当前话题已有串行任务正在执行，请等待完成或先停止当前队列");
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
              showToast(`图片 ${f.name} 超过 4MB 上限`);
              return false;
            }
            const nonCodexDirect = apiBots.find(
              (b) => b.api && isDirect(b.api.provider) && b.api.provider !== "codex",
            );
            if (nonCodexDirect) {
              showToast(
                `目前直连 CLI 仅 Codex 支持原生图片附件，请取消勾选 ${nonCodexDirect.name} 或改用视觉 API`,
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
              showToast("单次最多附带 3 张图片");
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
          } else if (isSupportedTextFile(f.name, f.type)) {
            if (f.size > 128 * 1024) {
              showToast(`文本/代码附件 ${f.name} 超过 128KB 上限`);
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
            showToast(`直连和 API Bot 暂不支持二进制文件 ${f.name}（仅支持图片或文本/代码/日志）`);
            return false;
          }
        }

        const projectWorkDir =
          target.kind === "requirement" ? workDirAtSend : "";
        if (incomingProjectFiles.length > 0 && !projectWorkDir) {
          showToast("当前项目未绑定工作目录，无法读取项目文件");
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
                    `目前直连 CLI 仅 Codex 支持原生图片附件，请取消勾选 ${nonCodexDirect.name} 或改用视觉 API`,
                  );
                  return false;
                }
                const imgKey = `${file.dataBase64.length}:${file.dataBase64.slice(0, 64)}:${file.dataBase64.slice(-64)}`;
                if (seenImageKeys.has(imgKey)) {
                  skippedDuplicateCount += 1;
                  continue;
                }
                if (apiImages.length >= 3) {
                  showToast("单次最多附带 3 张图片");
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
                    : "读取项目文件失败";
              if (!cand.explicit && msg.includes("在项目目录中未找到文件")) {
                continue;
              }
              showToast(msg, 4500);
              return false;
            }
          }
        }

        if (skippedDuplicateCount > 0) {
          showToast(`已自动去重 ${skippedDuplicateCount} 份重复文档/图片`, 2200);
        }
      }

      if (apiBots.length > 0 && !confirmed) {
        const acked = new Set(externalSendAckBotIds.value);
        const firstTimeBots = apiBots.filter((b) => !acked.has(b.id));
        let crossBotQuote: PendingExternalSend["crossBotQuote"];
        if (!privateChat && replyQuote) {
          const quotedMsg = (messagesByChat[target.chatId] || []).find(
            (m) => m.id === replyQuote.messageId,
          );
          const targetIdSet = new Set(apiBots.map((b) => b.id));
          if (quotedMsg?.senderType === "bot" && quotedMsg.botId && !targetIdSet.has(quotedMsg.botId)) {
            crossBotQuote = {
              senderName: replyQuote.senderName || quotedMsg.senderName,
              excerpt: replyQuote.excerpt,
            };
          }
        }
        if (firstTimeBots.length > 0 || crossBotQuote) {
          pendingExternalSend.value = {
            chatId: target.chatId,
            isGroup: !privateChat,
            rawText,
            dispatch: {
              target: { ...target }, recipients, quote: replyQuote, workDir: workDirAtSend,
              images: apiImages, cards: apiImageCards, textBlocks: apiTextBlocks,
            },
            stagedFiles: [...stagedFiles],
            stagedProjectFiles: incomingProjectFiles.map((file) => ({ ...file })),
            activeSkillNames: opts?.activeSkillNames?.slice(),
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
      let localNeedsLock = false;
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
          showToast("话题与项目不匹配，请重新选择话题");
          return false;
        }
        if (localBots.length) {
          const busyBot = localBots.find((bot) =>
            writeLockCoordinator.hasRunningLocalTask(target.chatId, bot.id),
          );
          if (proj.writeDirs.length && busyBot) {
            showToast(`${busyBot.name} 仍在执行任务，请等待完成后再发送`);
            return false;
          }
          const syncRes = await syncRequirementContextDetailed(
            target.requirementId,
            localBots.map((b) => b.id),
          );
          if (!syncRes.ok) {
            const failedHint =
              syncRes.failedBotNames.length > 0 ? `（${syncRes.failedBotNames.join("、")}）` : "";
            showToast(
              `项目上下文同步失败${failedHint}，请检查 Bot 连接与目录设置。消息未发送。`,
              4500,
            );
            return false;
          }
        }
        localNeedsLock = localBots.length > 0 && proj.writeDirs.length > 0;
        const openCodeNeedsLock = openCodeBuildBots.length > 0;
        if (localNeedsLock || openCodeNeedsLock) {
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

      // Upload staged files per local agent-bot & persist user message; roll back acquired write lock on failure
      const attachmentsByBot = new Map<string, string[]>();
      let displayAttachments: AttachmentMeta[] | undefined =
        apiImageCards.length > 0 ? [...apiImageCards] : undefined;
      const effectiveMentions = explicitSet
        ? Array.from(
            new Set([
              ...mentions,
              ...localBots.map((b) => (ensureRuntime(b.id).botHandle || b.name).toLowerCase()),
            ]),
          )
        : mentions;
      let localMsg: ChatMessage;

      try {
        if (stagedFiles.length > 0 && localBots.length > 0) {
          for (const bot of localBots) {
            const conn = connections.get(bot.id);
            if (!conn) continue;
            const ids: string[] = [];
            const metas: AttachmentMeta[] = [];
            for (const f of stagedFiles) {
              const meta = await conn.uploadAttachment(f);
              ids.push(meta.attachment_id);
              metas.push(meta);
            }
            attachmentsByBot.set(bot.id, ids);
            if (!displayAttachments) {
              displayAttachments = metas;
            }
          }
        }

        const combinedText = [text, ...apiTextBlocks].filter(Boolean).join("\n\n");
        localMsg = {
          id: messageId,
          apiRecipients: apiBots.length ? apiBots.map((b) => b.id) : undefined,
          chatId: target.chatId,
          senderType: "user",
          senderName: "你",
          text: combinedText,
          replyTo: replyQuote,
          attachments: displayAttachments,
          createdAt: new Date().toISOString(),
        };
        await appendAndPersistMessage(localMsg);
      } catch (err) {
        if (sendLockGuard) {
          await sendLockGuard.release();
        }
        showToast(
          err instanceof Error ? err.message : "附件上传或消息保存失败，消息未发送。",
          4500,
        );
        return false;
      }

      const failures = new Map<string, string>();
      const reportFailures = () => {
        if (!failures.size) return;
        const details = onlineBots.filter((b) => failures.has(b.id))
          .map((b) => `${b.name}（${failures.get(b.id)}）`);
        showToast(`未完成：${details.join("、")}。请仅重试失败的 Bot。`, 6000);
      };

      if (effectiveDispatchMode === "sequential") {
        const queueState = reservedQueue!;
        if (queueState.cancelled || sequentialQueues.get(target.chatId) !== queueState) {
          if (sendLockGuard) {
            await sendLockGuard.release();
          }
          return false;
        }
        queueState.triggerMessageId = localMsg.id;
        queueState.phase = "running";
        queueHandedOff = true;

        // Capture policy, model, prompt, skill reads and history for all recipients
        // before the first bot runs. Live dispatch checks still apply at each turn.
        const history = (messagesByChat[target.chatId] ?? []).map((m) => ({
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
          const prepared = prepareApiTurn(bot, target.chatId, turnOptions, history);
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
            text: `排队中（第 ${idx + 1} / ${totalCount} 位，等待前序 AI 回复）`,
            streamingText: "",
            streamingReasoning: "",
            startedAt: queueBaseNow + idx,
            updatedAt: queueBaseNow + idx,
            cancelPhase: "idle",
          };
        }

        const dispatchBot = async (bot: BotConfig) => {
          if (bot.api) {
            const prepared = snapshots.get(bot.id);
            if (!prepared) throw new Error("目标类型已变更");
            const queuedBot = queuedBots.get(bot.id);
            if (!queuedBot?.api || queuedBot.api.provider !== bot.api.provider ||
                queuedBot.api.directMode !== bot.api.directMode || queuedBot.api.baseUrl !== bot.api.baseUrl) {
              throw new Error("模型连接或写入模式已变更，请重新发送");
            }
            await runApiTurn(queuedBot, target.chatId, {
              ...turnOptions, prepared, queue: queueState,
              onFailure: (reason) => {
                failures.set(bot.id, reason);
                reportFailures();
              },
            });
            return;
          }
          const conn = connections.get(bot.id);
          if (!conn) throw new Error("Bot 已断开连接");
          const rollback = localNeedsLock
            ? writeLockCoordinator.markLocalBotPending(target.chatId, bot.id)
            : undefined;
          if (rollback === null) throw new Error("Bot 仍在执行任务，请稍后再试");
          const done = waitForLocalTurn(queueState, bot.id, messageId);
          enqueueLocalTriggerId(bot.id, target.chatId, messageId);
          try {
            const receipt = await conn.sendMessage({
              chat_id: target.chatId,
              message_id: messageId,
              idempotency_key: `send:${target.chatId}:${messageId}:${bot.id}`,
              sender_name: "你",
              is_group: !privateChat,
              text,
              reply_to_text: replyQuote?.excerpt,
              mentions: effectiveMentions,
              attachment_ids: attachmentsByBot.get(bot.id),
            });
            if (!receipt.accepted && !receipt.duplicate) throw new Error("Bot 未接收消息");
          } catch (err) {
            removeQueuedLocalTriggerId(bot.id, target.chatId, messageId);
            rollback?.();
            queueState.localTurn?.finish();
            throw err;
          }
          const timer = window.setTimeout(() => {
            queueState.cancelled = true;
            queueState.localTurn?.finish();
            showToast(`${bot.name} 未返回完成事件，已停止队列，请确认远端任务状态`, 6000);
          }, 10 * 60_000);
          try {
            await done;
          } finally {
            window.clearTimeout(timer);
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
              const triggerStillUsable = (messagesByChat[target.chatId] || []).some(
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
                failures.set(bot.id, "已移出队列或忙碌");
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
                failures.set(bot.id, "目标已变更或离线");
                reportFailures();
                continue;
              }
              try {
                await dispatchBot(liveBot);
              } catch {
                failures.set(bot.id, "发送失败，请检查连接和配置");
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
            }
            releaseSequentialQueueIfMatch(sequentialQueues, target.chatId, queueState);
            if (sendLockGuard) {
              await sendLockGuard.release();
            }
          }
        })();
        return true;
      }

      const trackedApiPromises: Array<Promise<void>> = [];
      const results = await Promise.allSettled(
        onlineBots.map(async (bot) => {
          if (bot.api) {
            const runPromise = runApiTurn(bot, target.chatId, {
              latestImages: apiImages.length > 0 ? apiImages : undefined,
              activeSkillNames: opts?.activeSkillNames,
              overridePeerPolicy: opts?.overridePeerPolicy,
              cutoffMessageId: localMsg.id,
              onFailure: (reason) => failures.set(bot.id, reason),
            }).catch(() => { failures.set(bot.id, "请求异常"); });
            trackedApiPromises.push(runPromise);
            return;
          }
          const conn = connections.get(bot.id);
          if (!conn) throw new Error("Bot 已断开连接");
          const rollback = localNeedsLock
            ? writeLockCoordinator.markLocalBotPending(target.chatId, bot.id)
            : undefined;
          if (rollback === null) throw new Error("Bot 仍在执行任务，请稍后再试");
          enqueueLocalTriggerId(bot.id, target.chatId, messageId);
          try {
            const receipt = await conn.sendMessage({
              chat_id: target.chatId,
              message_id: messageId,
              idempotency_key: `send:${target.chatId}:${messageId}:${bot.id}`,
              sender_name: "你",
              is_group: !privateChat,
              text,
              reply_to_text: replyQuote?.excerpt,
              mentions: effectiveMentions,
              attachment_ids: attachmentsByBot.get(bot.id),
            });
            if (!receipt.accepted && !receipt.duplicate) throw new Error("Bot 未接收消息");
          } catch (err) {
            removeQueuedLocalTriggerId(bot.id, target.chatId, messageId);
            rollback?.();
            throw err;
          }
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
          failures.set(bot.id, connections.has(bot.id) ? "本地发送失败或忙碌" : "连接已断开");
        }
      });
      reportFailures();
      const reportedCount = failures.size;
      if (trackedApiPromises.length) {
        void Promise.allSettled(trackedApiPromises).then(() => {
          if (failures.size > reportedCount) reportFailures();
        });
      }
      if (failures.size === onlineBots.length) return false;
      return true;
    } finally {
      if (!queueHandedOff) {
        releaseSequentialQueueIfMatch(sequentialQueues, target.chatId, reservedQueue);
      }
    }
  }

  async function clickInlineButton(msg: ChatMessage, btn: InlineButton): Promise<void> {
    if (!msg.botId) return;
    const guardKey = `${msg.id}:${btn.command}`;
    if (pendingButtonKeys[guardKey]) return;

    const dispatchCheck = validateChatDispatchTarget({
      botId: msg.botId,
      chatId: msg.chatId,
      bots: bots.value,
      groups: groups.value,
      requirements: requirements.value,
      projects: projects.value,
      isOnline: (id) => Boolean(connections.get(id)) && ensureRuntime(id).status === "online",
      requireLocalBot: true,
    });
    if (!dispatchCheck.ok) {
      if (dispatchCheck.reason === "not_member") {
        showToast("该 Bot 已不在当前群组中，无法执行历史按钮操作。");
      } else if (
        dispatchCheck.reason === "chat_dead" ||
        dispatchCheck.reason === "invalid_topic_context"
      ) {
        showToast("关联的项目或话题已失效，无法执行该按钮操作。");
      } else if (dispatchCheck.reason === "offline") {
        showToast("该按钮对应的 Bot 当前离线，无法执行。");
      } else {
        showToast("该按钮对应的 Bot 当前不可用，无法执行。");
      }
      return;
    }

    const conn = connections.get(msg.botId);
    if (!conn) {
      showToast("该按钮对应的 Bot 当前离线，无法执行。");
      return;
    }

    const queue = sequentialQueues.get(msg.chatId);
    if (queue?.localTurn?.botId === msg.botId || queue?.botIds.has(msg.botId)) {
      showToast("该 Bot 正在执行顺序任务，请稍后再试");
      return;
    }
    pendingButtonKeys[guardKey] = true;
    let buttonLockRelease: (() => Promise<void>) | null = null;
    try {
      let needsWriteLock = false;
      if (dispatchCheck.requirement && dispatchCheck.project) {
        const proj = dispatchCheck.project;
        const req = dispatchCheck.requirement;
        needsWriteLock = proj.writeDirs.length > 0;
        if (needsWriteLock) {
          if (writeLockCoordinator.hasRunningLocalTask(msg.chatId, msg.botId)) {
            showToast("Bot 仍在执行任务，请稍后再试");
            return;
          }
          const acquiredGuard = await acquireManagedWriteLock(proj, req, false, false);
          if (!acquiredGuard.ok) {
            return;
          }
          buttonLockRelease = acquiredGuard.release;
        }
        const syncRes = await syncRequirementContextDetailed(req.id, [msg.botId]);
        if (!syncRes.ok) {
          const failedHint =
            syncRes.failedBotNames.length > 0 ? `（${syncRes.failedBotNames.join("、")}）` : "";
          showToast(
            `项目上下文同步失败${failedHint}，请检查 Bot 连接与目录设置。按钮操作未执行。`,
            4500,
          );
          return;
        }
      }

      const idemKey = createIdempotencyKey("btn");
      const isGroup = !dispatchCheck.isPrivate;
      const rollback = needsWriteLock
        ? writeLockCoordinator.markLocalBotPending(msg.chatId, msg.botId)
        : undefined;
      if (rollback === null) {
        showToast("Bot 仍在执行任务，请稍后再试");
        return;
      }
      try {
        const receipt = await conn.sendMessage({
          chat_id: msg.chatId,
          message_id: createId("cb"),
          idempotency_key: idemKey,
          sender_name: "你",
          is_group: isGroup,
          text: btn.command,
          direct_bot_callback: true,
        });
        if (!receipt.accepted && !receipt.duplicate) throw new Error("Bot 未接收按钮操作");
      } catch (err) {
        rollback?.();
        throw err;
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "按钮回调失败");
    } finally {
      if (buttonLockRelease) {
        await buttonLockRelease();
      }
      window.setTimeout(() => {
        delete pendingButtonKeys[guardKey];
      }, 650);
    }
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
    const privateChat = isPrivate.value;
    const targetBots = chatBots.value;

    if (typeof stopMeetingReport === "function") {
      stopMeetingReport(target.chatId);
    }
    for (const b of targetBots) {
      if (b.api) stopApiTurn(b.id, target.chatId);
    }
    let forceClearedOfflineLocal = false;
    for (const b of targetBots) {
      if (b.api || ensureRuntime(b.id).status === "online") continue;
      const hadPendingLock = writeLockCoordinator.hasRunningLocalTask(target.chatId, b.id);
      let hadLocalProgress = false;
      for (const [pKey, prog] of Object.entries(progressByKey)) {
        if (prog.chatId === target.chatId && prog.botId === b.id && prog.source === "local") {
          delete progressByKey[pKey];
          hadLocalProgress = true;
        }
      }
      pendingLocalTriggerIds.delete(`${b.id}:${target.chatId}`);
      if (hadPendingLock || hadLocalProgress) {
        writeLockCoordinator.clearLocalBotPending(target.chatId, b.id);
        forceClearedOfflineLocal = true;
      }
    }
    await Promise.allSettled(
      targetBots
        .filter((b) => !b.api && ensureRuntime(b.id).status === "online")
        .map((b) => connections.get(b.id)?.cancelChat(target.chatId, !privateChat)),
    );
    if (forceClearedOfflineLocal) {
      await maybeReleaseProjectLock(target.chatId);
      showToast("已强制解除离线 Bot 的本地写锁等待，继续操作前请确认远端进程已停止写入。", 5500);
    }
  }

  async function syncRequirementContextDetailed(
    requirementId: string,
    onlyBotIds?: string[],
  ): Promise<{ ok: boolean; failedBotNames: string[] }> {
    const req = requirements.value.find((r) => r.id === requirementId);
    if (!req) return { ok: false, failedBotNames: [] };
    const proj = projects.value.find((p) => p.id === req.projectId);
    if (!proj || proj.groupId !== req.groupId) return { ok: false, failedBotNames: [] };

    const privateChat = proj.groupId.startsWith("dm:");
    const { targetGroup, eligibleBots } = selectContextSyncBots({
      bots: bots.value,
      groups: groups.value,
      projectGroupId: proj.groupId,
      onlyBotIds,
    });
    if (!privateChat && !targetGroup) {
      return { ok: false, failedBotNames: [] };
    }

    const onlineBots = eligibleBots.filter((b) => ensureRuntime(b.id).status === "online");
    const results = await Promise.allSettled(
      onlineBots.map((b) => {
        const conn = connections.get(b.id);
        if (!conn) return Promise.reject(new Error("Bot 已断开连接"));
        return conn.syncContext(req.chatId, {
          project_id: proj.id,
          project_name: proj.name,
          work_dir: proj.workDir,
          background: proj.background,
          write_dirs: proj.writeDirs,
          is_group: !privateChat,
          group_member: privateChat ? undefined : true,
          group_enabled: privateChat ? undefined : true,
          group_mode: privateChat ? undefined : (targetGroup?.mode ?? "mention"),
        });
      }),
    );

    const failedIds: string[] = [];
    results.forEach((res, idx) => {
      if (res.status === "rejected") {
        failedIds.push(onlineBots[idx].id);
      }
    });

    if (onlyBotIds && onlyBotIds.length > 0) {
      return evaluateTargetContextSync({
        requiredBotIds: onlyBotIds,
        syncedOnlineBotIds: onlineBots.map((b) => b.id),
        failedBotIds: failedIds,
        bots: bots.value,
      });
    }

    const failedNames = failedIds.map((id) => bots.value.find((b) => b.id === id)?.name || id);
    if (privateChat) {
      return {
        ok: onlineBots.length === 1 && failedIds.length === 0,
        failedBotNames: failedNames,
      };
    }
    return {
      ok: failedIds.length === 0,
      failedBotNames: failedNames,
    };
  }

  async function syncRequirementContext(requirementId: string, onlyBotIds?: string[]): Promise<boolean> {
    const res = await syncRequirementContextDetailed(requirementId, onlyBotIds);
    return res.ok;
  }

  // --- Bot CRUD & Local Auto-Discovery / Lifecycle Management ---
  async function syncDiscoveredLocalBots(options?: {
    silent?: boolean;
    isInitialBoot?: boolean;
    deferConnect?: boolean;
  }): Promise<{ added: number; updated: number; total: number }> {
    const silent = options?.silent ?? false;
    let discovered: DiscoveredLocalBot[] = [];
    try {
      discovered = await discoverLocalBots();
    } catch (err) {
      if (!silent) {
        showToast(`❌ 扫描本机实例失败：${err instanceof Error ? err.message : "读取清单异常"}`);
      }
      return { added: 0, updated: 0, total: 0 };
    }

    if (discovered.length === 0) {
      if (!silent) {
        showToast(
          isTauriRuntime()
            ? "未在本地发现已部署的 agent-bot 实例（instances.json 暂不存在或为空）"
            : "浏览器预览模式无法读取本机 instances.json，请在 Tauri 桌面端中使用。",
        );
      }
      return { added: 0, updated: 0, total: 0 };
    }

    let added = 0;
    let updated = 0;

    for (const item of discovered) {
      const existing =
        bots.value.find((b) => b.managedId && b.managedId === item.id) ||
        bots.value.find((b) => (b.host || "127.0.0.1") === item.host && b.port === item.port) ||
        bots.value.find(
          (b) =>
            isPlaceholderToken(b.token) &&
            ((item.engine === "codex" && b.id === "bot_codex") ||
              ((item.engine === "antigravity" || item.engine === "agy") &&
                b.id === "bot_antigravity")),
        );

      if (existing) {
        const wasPlaceholder = isPlaceholderToken(existing.token);
        const changed =
          wasPlaceholder ||
          existing.host !== "127.0.0.1" ||
          existing.port !== item.port ||
          existing.token !== item.token ||
          existing.managedId !== item.id ||
          existing.engine !== item.engine ||
          existing.dir !== item.dir ||
          existing.exePath !== item.exe_path ||
          existing.logPath !== item.log_path ||
          existing.autoStart !== item.auto_start;

        if (changed) {
          existing.host = "127.0.0.1";
          existing.port = item.port;
          existing.token = item.token;
          existing.managedId = item.id;
          existing.engine = item.engine;
          existing.dir = item.dir;
          existing.exePath = item.exe_path;
          existing.logPath = item.log_path;
          existing.autoStart = item.auto_start;
          if (wasPlaceholder) {
            existing.enabled = true;
            if (item.display_name) {
              existing.name = item.display_name;
            }
          }
          updated += 1;
          if (!options?.deferConnect) {
            ensureBotConnection(existing);
          }
        }
      } else {
        const appearance = defaultAppearanceForEngine(item.engine, bots.value.length);
        const candidateId = `bot_${item.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
        const id = bots.value.some((b) => b.id === candidateId) ? createId("bot") : candidateId;
        const created: BotConfig = {
          id,
          name: item.display_name || item.id,
          avatar: appearance.avatar,
          color: appearance.color,
          host: "127.0.0.1",
          port: item.port,
          token: item.token,
          enabled: true,
          managedId: item.id,
          engine: item.engine,
          dir: item.dir,
          exePath: item.exe_path,
          logPath: item.log_path,
          autoStart: item.auto_start,
        };
        bots.value.push(created);
        added += 1;
        const rt = ensureRuntime(created.id);
        rt.lastSeqId = await getBotCursor(created.id);
        if (!options?.deferConnect) {
          ensureBotConnection(created);
        }
      }
    }

    if (added > 0 || updated > 0) {
      await saveState();
    }

    if (!silent) {
      if (added > 0 || updated > 0) {
        showToast(
          `✅ 已同步本机 Bot：新增 ${added} 个，更新 ${updated} 个（共发现 ${discovered.length} 个实例）`,
          3800,
        );
      } else {
        showToast(`✅ 本机 ${discovered.length} 个托管实例配置均已是最新状态`);
      }
    } else if (added > 0) {
      showToast(`✨ 已自动发现并接入 ${added} 个本机 agent-bot 实例`, 3600);
    }

    return { added, updated, total: discovered.length };
  }

  function scheduleReconnectProbes(botId: string, delaysMs: number[]): void {
    for (const delay of delaysMs) {
      window.setTimeout(() => {
        const target = bots.value.find((b) => b.id === botId);
        if (!target || !target.enabled) return;
        const rt = ensureRuntime(botId);
        if (rt.status !== "online") {
          ensureBotConnection(target)?.connect();
        }
      }, delay);
    }
  }

  async function startManagedBot(botId: string): Promise<boolean> {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot) return false;
    if (!bot.exePath || !bot.dir) {
      showToast("该实例未关联本机可执行文件路径，请先点击“扫描本机”同步清单。");
      return false;
    }
    try {
      await startLocalBot(bot.exePath, bot.dir);
      if (!bot.enabled) {
        bot.enabled = true;
        await saveState();
      }
      const rt = ensureRuntime(bot.id);
      rt.status = "connecting";
      rt.lastError = undefined;
      scheduleReconnectProbes(bot.id, [450, 1200, 2400, 4200]);
      showToast(`▶ 已在后台无窗口启动「${bot.name}」，正在建立连接…`);
      return true;
    } catch (err) {
      showToast(`❌ 启动失败：${err instanceof Error ? err.message : "拉起进程异常"}`, 4200);
      return false;
    }
  }

  async function stopManagedBot(botId: string): Promise<boolean> {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot) return false;
    try {
      await shutdownBot(bot);
      connections.get(bot.id)?.disconnect(true);
      showToast(`⏹ 已通知「${bot.name}」安全刷盘并停止运行`);
      return true;
    } catch (err) {
      showToast(`❌ 停止失败：${err instanceof Error ? err.message : "请求异常"}`, 4200);
      return false;
    }
  }

  async function restartManagedBot(botId: string): Promise<boolean> {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot) return false;
    try {
      await restartBot(bot);
      connections.get(bot.id)?.disconnect(false);
      const rt = ensureRuntime(bot.id);
      rt.status = "connecting";
      scheduleReconnectProbes(bot.id, [650, 1600, 3200]);
      showToast(`🔄 正在平滑重启「${bot.name}」…`);
      return true;
    } catch (err) {
      showToast(`❌ 重启失败：${err instanceof Error ? err.message : "请求异常"}`, 4200);
      return false;
    }
  }

  async function setManagedBotAutostart(botId: string, enable: boolean): Promise<boolean> {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot || !bot.exePath || !bot.dir) {
      showToast("该实例未关联本机可执行文件路径，无法设置开机自启动。");
      return false;
    }
    try {
      const actual = await setLocalBotAutostart(bot.exePath, bot.dir, enable);
      bot.autoStart = actual;
      await saveState();
      showToast(actual ? `✅ 已开启「${bot.name}」开机无窗口自启动` : `已关闭「${bot.name}」开机自启动`);
      return true;
    } catch (err) {
      showToast(`❌ 设置开机自启动失败：${err instanceof Error ? err.message : "执行异常"}`, 4500);
      return false;
    }
  }

  async function checkManagedBotUpgrade(botId: string): Promise<BotUpgradeCheckInfo> {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot) throw new Error("未找到对应 Bot 实例");
    return checkBotUpgrade(bot);
  }

  async function triggerManagedBotUpgrade(
    botId: string,
    target: BotUpgradeTarget = "all",
    expectedTag = "",
  ): Promise<BotUpgradeRunInfo> {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot) throw new Error("未找到对应 Bot 实例");
    const res = await runBotUpgrade(bot, target, expectedTag);
    if (res.restarting) {
      showToast("Bot 正在重启，重新连接后请核对版本", 4500);
      connections.get(bot.id)?.disconnect(false);
      ensureRuntime(bot.id).status = "connecting";
      scheduleReconnectProbes(bot.id, [900, 2200, 4200, 6500]);
    }
    return res;
  }

  async function fetchManagedBotLog(botId: string, tailBytes = 32768): Promise<string> {
    const bot = bots.value.find((b) => b.id === botId);
    if (!bot || !bot.logPath) {
      throw new Error("该实例未登记本地日志路径（log_path）");
    }
    return readLocalBotLog(bot.logPath, tailBytes);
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

  async function importSelectedLocalBots(
    items: DiscoveredLocalBot[],
    addToDefaultGroup = false,
  ): Promise<BotConfig[]> {
    const createdBots: BotConfig[] = [];
    const defaultGrp = groups.value[0];
    for (const item of items) {
      if (isLocalInstanceAlreadyAdded(item, bots.value)) continue;
      const appearance = defaultAppearanceForEngine(item.engine, bots.value.length);
      const candidateId = `bot_${item.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      const id = bots.value.some((b) => b.id === candidateId) ? createId("bot") : candidateId;
      const created: BotConfig = {
        id,
        name: item.display_name || item.id,
        avatar: appearance.avatar,
        color: appearance.color,
        host: "127.0.0.1",
        port: item.port,
        token: item.token,
        enabled: true,
        managedId: item.id,
        engine: item.engine,
        dir: item.dir,
        exePath: item.exe_path,
        logPath: item.log_path,
        autoStart: item.auto_start,
      };
      bots.value.push(created);
      if (addToDefaultGroup && defaultGrp && !defaultGrp.botIds.includes(created.id)) {
        defaultGrp.botIds.push(created.id);
      }
      const rt = ensureRuntime(created.id);
      rt.lastSeqId = await getBotCursor(created.id);
      ensureBotConnection(created);
      createdBots.push(created);
    }
    if (createdBots.length > 0) {
      await saveState();
    }
    return createdBots;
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
      const shouldAddGroup = options?.addToDefaultGroup === true;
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

  async function confirmPendingExternalSend(rememberBots: boolean): Promise<void> {
    const pending = pendingExternalSend.value;
    if (!pending) return;
    pendingExternalSend.value = null;
    if (pending.chatId && pending.chatId !== activeChatId.value) {
      showToast("当前会话已切换，已取消发送");
      return;
    }
    if (rememberBots && pending.firstTimeBots.length > 0) {
      const ackSet = new Set(externalSendAckBotIds.value);
      for (const b of pending.firstTimeBots) ackSet.add(b.id);
      externalSendAckBotIds.value = Array.from(ackSet);
      await saveState();
    }
    if (pending.chatId && pending.chatId !== activeChatId.value) {
      showToast("当前会话已切换，已取消发送");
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
        confirmedDispatch: pending.dispatch,
        explicitTargetBotIds: pending.explicitTargetBotIds,
        stagedProjectFiles: pending.stagedProjectFiles,
        activeSkillNames: pending.activeSkillNames,
        dispatchMode: pending.dispatchMode,
        overridePeerPolicy: pending.overridePeerPolicy,
      },
    );
    if (ok) {
      pending.onConfirmed?.();
    }
  }

  function cancelPendingExternalSend(): void {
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
      senderName: "系统",
      text: "已开启新上下文（以上历史不再发送给模型）",
      createdAt: new Date().toISOString(),
    });
    showToast("🧹 已开启新上下文，之后提问不会再携带上方历史");
  }

  async function toggleMessagePin(chatId: string, msgId: string): Promise<void> {
    const list = messagesByChat[chatId];
    if (!list) return;
    const msg = list.find((m) => m.id === msgId);
    if (!msg || msg.kind === "context_divider") return;
    msg.pinned = !msg.pinned;
    msg.updatedAt = new Date().toISOString();
    await persistPatch(captureSyncSpace(), msg, { pinned: msg.pinned, updatedAt: msg.updatedAt });
    showToast(msg.pinned ? "📌 已置顶该消息" : "↩ 已取消置顶");
  }

  function openConsolidatePinnedToBg(chatId: string, singleMsgId?: string): void {
    const list = (messagesByChat[chatId] || []).filter((m) => !m.deletedAt);
    const pinned = singleMsgId
      ? list.filter((m) => m.id === singleMsgId)
      : list.filter((m) => Boolean(m.pinned));
    if (pinned.length === 0) {
      showToast("当前话题暂无可沉淀的置顶消息");
      return;
    }
    const req = requirements.value.find((r) => r.chatId === chatId);
    const md = buildPinnedSummaryMarkdown(req?.title || "当前话题", pinned);
    if (!md) return;
    openAppendToProjectBg(chatId, md);
  }

  async function forkTopicFromMessage(chatId: string, msgId: string): Promise<RequirementItem | null> {
    const srcReq = requirements.value.find((r) => r.chatId === chatId);
    if (!srcReq) {
      showToast("仅项目话题内支持从历史消息创建分支");
      return null;
    }
    const history = messagesByChat[chatId] || (await loadMessagesForChat(chatId, 500));
    const now = new Date().toISOString();
    const newReqId = createId("req");
    const newChatId = requirementChatId(srcReq.groupId, srcReq.projectId, newReqId);
    const cloned = buildForkedTopicMessages(history, msgId, newChatId, (p) => createId(p || "msg"));
    if (!cloned || cloned.length === 0) {
      showToast("未找到分支起点消息");
      return null;
    }

    const siblings = requirements.value
      .filter((r) => r.projectId === srcReq.projectId)
      .map((r) => r.title);
    const title = dedupeTitle(`${srcReq.title} (分支)`, siblings);
    const forkedReq: RequirementItem = {
      id: newReqId,
      projectId: srcReq.projectId,
      groupId: srcReq.groupId,
      title,
      icon: "🌿",
      status: "active",
      chatId: newChatId,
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

    requirements.value.push(forkedReq);
    delete deletedRequirementTombstones[forkedReq.id];
    await saveState();
    scheduleSyncPush();
    await selectRequirement(forkedReq.id);
    showToast(`🌿 已创建分支话题「${title}」（继承 ${cloned.length} 条对话）`, 3200);
    return forkedReq;
  }

  async function toggleMessageExcludeFromContext(chatId: string, msgId: string): Promise<void> {
    const list = messagesByChat[chatId];
    if (!list) return;
    const msg = list.find((m) => m.id === msgId);
    if (!msg || msg.kind === "context_divider") return;
    msg.excludeFromContext = !msg.excludeFromContext;
    msg.updatedAt = new Date().toISOString();
    await persistPatch(captureSyncSpace(), msg, { excludeFromContext: msg.excludeFromContext, updatedAt: msg.updatedAt });
    if (msg.excludeFromContext) {
      cancelQueuedBotsIfTriggerDeleted(chatId, new Set([msg.id]));
    }
    showToast(msg.excludeFromContext ? "🚫 该消息已排除出上下文" : "↩ 该消息已恢复带入上下文");
  }

  async function setMessagesExcludeFromContext(
    chatId: string,
    msgIds: string[],
    exclude: boolean,
  ): Promise<void> {
    const list = messagesByChat[chatId];
    if (!list || msgIds.length === 0) return;
    const spaceKey = captureSyncSpace();
    const idSet = new Set(msgIds);
    const now = new Date().toISOString();
    let changed = 0;
    for (const msg of list) {
      if (msg.kind === "context_divider" || !idSet.has(msg.id)) continue;
      if (Boolean(msg.excludeFromContext) !== exclude) {
        msg.excludeFromContext = exclude;
        msg.updatedAt = now;
        await persistPatch(spaceKey, msg, { excludeFromContext: exclude, updatedAt: now });
        changed += 1;
      }
    }
    if (changed > 0) {
      if (exclude) {
        cancelQueuedBotsIfTriggerDeleted(chatId, idSet);
      }
      showToast(
        exclude ? `🚫 已批量排除 ${changed} 条消息出上下文` : `↩ 已批量恢复 ${changed} 条消息到上下文`,
      );
    }
  }

  function openMeetingReportModal(opts?: { chatId?: string; messageIds?: string[] }): void {
    const cid = opts?.chatId || activeChatId.value;
    if (!cid) return;
    if (meetingReportPending[cid]) {
      showToast("当前话题正在生成会议报告，请在对话区查看进度或点击中断");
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
      showToast("当前话题正在生成会议报告，请稍候或先中断当前任务");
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
        showToast("请选择一个直连 CLI 或 API Bot 作为执笔 AI");
      } else if (dispatchCheck.reason === "not_member") {
        showToast("所选执笔 Bot 已不在当前群组中");
      } else if (
        dispatchCheck.reason === "chat_dead" ||
        dispatchCheck.reason === "invalid_topic_context"
      ) {
        showToast("当前话题或关联项目已失效，无法生成会议报告");
      } else if (dispatchCheck.reason === "offline" && dispatchCheck.bot) {
        const rt = ensureRuntime(dispatchCheck.bot.id);
        showToast(rt.lastError || `请先启用并检查 ${dispatchCheck.bot.name} 状态`);
      } else {
        showToast("所选执笔 Bot 不可用或已停用");
      }
      return { ok: false };
    }
    const writerBot = dispatchCheck.bot;
    const writerApi = writerBot.api;
    if (!writerApi) {
      showToast("请选择一个直连 CLI 或 API Bot 作为执笔 AI");
      return { ok: false };
    }

    const fullList = (messagesByChat[params.chatId] || []).filter((m) => !m.deletedAt);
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
      showToast("当前阶段暂无可汇总的有效对话记录");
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
      const modeLabel = params.mode === "compact" ? "极简压缩摘要" : "6 段式会议报告";
      const peerNote =
        otherBotNames.length > 0
          ? `包含来自 ${otherBotNames.join("、")} 的回复，将发送给 ${writerBot.name} 生成${modeLabel}。`
          : `将本话题 ${targetMsgs.length} 条记录发送给 ${writerBot.name} 生成${modeLabel}。`;
      pendingExternalSend.value = {
        chatId: params.chatId,
        isGroup: !params.chatId.startsWith("dm:"),
        rawText: "",
        stagedFiles: [],
        forceLockOverride: false,
        bots: [writerBot],
        firstTimeBots: firstTime ? [writerBot] : [],
        customAction: {
          title: "📋 生成会议报告 / 阶段汇总外发确认",
          summaryText: `${peerNote} 请确认内容不含敏感凭据或私有密钥。`,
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
      topicTitle: req?.title || "当前话题",
      previousAnchorSummary: idFilter ? undefined : anchorSummary,
      messages: targetMsgs,
    });

    const requestId = createId("report");
    const reportKey = `report:${params.chatId}`;
    const isCompact = params.mode === "compact";
    const taskTitle = isCompact ? "🗜 压缩摘要" : "📋 会议报告";
    const initialStatus = `正在提炼 ${targetMsgs.length} 条消息，生成${isCompact ? "压缩摘要" : "会议报告"}…`;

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
          prog.text = `正在整理${isCompact ? "压缩摘要" : "会议报告"}（深度思考中…）`;
        }
      }
      if (pendingDelta) {
        prog.streamingText = `${prog.streamingText || ""}${pendingDelta}`;
        pendingDelta = "";
        prog.text = `正在流式生成${isCompact ? "压缩摘要" : "会议报告"}…`;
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
              prog.text = chunk.statusText || "正在纯只读模式重新生成报告…";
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
        showToast("生成结果为空，请重试或更换模型");
        return { ok: false };
      }

      const list = messagesByChat[params.chatId] || (messagesByChat[params.chatId] = []);
      const keepN =
        params.useAsAnchor && !idFilter ? Math.max(0, Math.min(2, params.keepRecentCount)) : 0;
      const insertIdx = keepN > 0 && list.length > keepN ? list.length - keepN : list.length;

      let createdAt = new Date().toISOString();
      if (insertIdx < list.length) {
        const nextTs = Date.parse(list[insertIdx].createdAt);
        if (Number.isFinite(nextTs)) {
          createdAt = new Date(nextTs - 1).toISOString();
        }
      }

      const reportCard: ChatMessage = {
        id: createId("rep"),
        kind: "context_divider",
        chatId: params.chatId,
        senderType: "system",
        senderName: "系统",
        text: `${isCompact ? "压缩摘要" : "会议报告"}（涵盖 ${targetMsgs.length} 条消息）`,
        summary,
        summaryMode: params.mode,
        useAsContextAnchor: params.useAsAnchor,
        compactedCount: targetMsgs.length,
        compactedByBotId: writerBot.id,
        compactedAt: new Date().toISOString(),
        usage: result.usage || undefined,
        durationMs: result.durationMs,
        modelName: resolvedModel ? resolvedModel.displayLabel : displayBotModelLabel(writerApi, uiLocale.value),
        createdAt,
      };

      list.splice(insertIdx, 0, reportCard);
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
      showToast(
        params.useAsAnchor
          ? `✅ 已生成${isCompact ? "压缩摘要" : "会议报告"}并设为新上下文锚点`
          : "✅ 已生成会议报告卡片（未影响原上下文连续窗口）",
        4200,
      );
      return { ok: true };
    } catch (err) {
      if (isCurrent()) {
        showToast(
          `❌ 生成会议报告失败：${err instanceof Error ? err.message : typeof err === "string" ? err : "请求异常"}`,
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
    const list = messagesByChat[chatId];
    if (!list) return;
    const msg = list.find((m) => m.id === msgId);
    if (!msg || msg.kind !== "context_divider") return;
    msg.useAsContextAnchor = !msg.useAsContextAnchor;
    msg.updatedAt = new Date().toISOString();
    await persistPatch(captureSyncSpace(), msg, { useAsContextAnchor: msg.useAsContextAnchor, updatedAt: msg.updatedAt });
    showToast(
      msg.useAsContextAnchor
        ? "⚓ 已设为新上下文锚点（后续对话从此处起算并携带报告）"
        : "↩ 已取消上下文锚点（恢复历史对话连续带入）",
    );
  }

  async function updateReportSummary(
    chatId: string,
    msgId: string,
    nextSummary: string,
  ): Promise<void> {
    const clean = nextSummary.trim();
    if (!clean) {
      showToast("报告正文不能为空");
      return;
    }
    const list = messagesByChat[chatId];
    if (!list) return;
    const msg = list.find((m) => m.id === msgId);
    if (!msg || msg.kind !== "context_divider") return;
    msg.summary = clean;
    msg.updatedAt = new Date().toISOString();
    await persistPatch(captureSyncSpace(), msg, { summary: clean, updatedAt: msg.updatedAt });
    showToast("✅ 已更新会议报告内容，后续对话将按修订版执行");
  }

  function openAppendToProjectBg(chatId: string, content: string): void {
    const clean = content.trim();
    if (!clean) return;
    const req = requirements.value.find((r) => r.chatId === chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : activeProject.value;
    if (!proj) {
      showToast("当前会话未关联工作项目，无法沉淀到项目背景");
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
      showToast("待追加的背景内容不能为空");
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
    showToast(`📌 已将会议报告沉淀至项目「${proj.name}」背景`);
  }

  async function exportTopicToMarkdown(
    requirementId: string,
    opts?: { includeReasoning?: boolean; foldLongAttachments?: boolean },
  ): Promise<void> {
    const req = requirements.value.find((r) => r.id === requirementId);
    if (!req) return;
    const proj = projects.value.find((p) => p.id === req.projectId);
    try {
      const msgs = await loadSanitizedTopicMessages(req.chatId);
      const md = buildMarkdownMinutes({
        title: req.title,
        projectName: proj?.name,
        messages: msgs,
        includeReasoning: opts?.includeReasoning ?? false,
        foldLongAttachments: opts?.foldLongAttachments ?? true,
      });
      const defaultName = makeExportFileName("moonstone-minutes", req.title).replace(/\.json$/, ".md");
      const savedPath = await exportMarkdownDocument(defaultName, md, "导出话题为 Markdown 纪要");
      if (savedPath) {
        showToast(`✅ 已导出 Markdown 纪要：${savedPath}`, 4200);
      }
    } catch (err) {
      showToast(`❌ 导出 Markdown 失败：${err instanceof Error ? err.message : "写入失败"}`);
    }
  }

  async function exportSelectedMessagesToMarkdown(chatId: string, msgIds: string[]): Promise<void> {
    const idSet = new Set(msgIds);
    const all = messagesByChat[chatId] || [];
    const chosen = all.filter((m) => idSet.has(m.id));
    if (chosen.length === 0) return;
    const req = requirements.value.find((r) => r.chatId === chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : activeProject.value;
    try {
      const md = buildMarkdownMinutes({
        title: `${req?.title || "对话片段"}（精选 ${chosen.length} 条）`,
        projectName: proj?.name,
        messages: chosen,
        includeReasoning: false,
        foldLongAttachments: true,
      });
      const defaultName = makeExportFileName("moonstone-selection", req?.title || "notes").replace(
        /\.json$/,
        ".md",
      );
      const savedPath = await exportMarkdownDocument(defaultName, md, "导出所选消息为 Markdown");
      if (savedPath) {
        showToast(`✅ 已导出精选纪要：${savedPath}`, 4200);
      }
    } catch (err) {
      showToast(`❌ 导出 Markdown 失败：${err instanceof Error ? err.message : "写入失败"}`);
    }
  }

  async function exportReportToMarkdown(msg: ChatMessage): Promise<void> {
    if (!msg.summary?.trim()) return;
    const req = requirements.value.find((r) => r.chatId === msg.chatId);
    try {
      const header = `# ${req?.title || "话题"} · 会议报告\n\n- 生成时间：${msg.compactedAt || msg.createdAt}\n- 涵盖消息：${msg.compactedCount ?? "-"} 条\n\n`;
      const content = `${header}${msg.summary.trim()}\n`;
      const defaultName = makeExportFileName("moonstone-report", req?.title || "report").replace(
        /\.json$/,
        ".md",
      );
      const savedPath = await exportMarkdownDocument(defaultName, content, "导出会议报告 (.md)");
      if (savedPath) {
        showToast(`✅ 已导出会议报告：${savedPath}`, 4200);
      }
    } catch (err) {
      showToast(`❌ 导出会议报告失败：${err instanceof Error ? err.message : "写入失败"}`);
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
    showToast(next ? "📎 已开启：提问时自动带入项目背景" : "已关闭：不再自动带入项目背景");
  }

  function isGroupContextShared(chatId: string): boolean {
    if (!chatId || chatId.startsWith("dm:")) return false;
    if (typeof shareGroupContextByChat[chatId] === "boolean") {
      return shareGroupContextByChat[chatId];
    }
    const gid = resolveGroupIdForChat(chatId);
    return Boolean(gid && shareGroupContextByChat[gid] === true);
  }

  async function toggleChatGroupContext(chatId: string): Promise<void> {
    if (!chatId || chatId.startsWith("dm:")) return;
    const next = !isGroupContextShared(chatId);
    shareGroupContextByChat[chatId] = next;
    await saveState();
    showToast(
      next
        ? "🔗 已开启：群聊中所有 @Bot 可共享本话题近期讨论与文档"
        : "🔒 已关闭：各 Bot 仅接收自己被 @ 的对话与显式引用",
    );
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
    showToast(next ? "📎 群聊已开启：所有群组话题自动带入项目背景" : "群聊已关闭：不再自动带入项目背景");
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
    showToast(
      next
        ? "🔗 群聊已开启：群聊话题共享各 Bot 讨论与文档"
        : "🔒 群聊已关闭：群聊话题严格隔离各 Bot 历史",
    );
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
      showToast("该群组下暂无可导出的工作项目");
      return;
    }
    await exportProjectToJson(targetProj.id);
  }

  async function toggleAutoCheckUpdates(): Promise<void> {
    autoCheckUpdates.value = !autoCheckUpdates.value;
    await saveState();
    showToast(autoCheckUpdates.value ? "已开启启动自动检查更新" : "已关闭启动自动检查更新（仍可手动点击检查）");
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
    showToast(enabled ? "🖥 已开启：关闭窗口时最小化到系统托盘" : "已关闭：点击关闭按钮将直接退出应用");
  }

  async function setGlobalShortcut(shortcut: string): Promise<boolean> {
    const clean = shortcut.trim();
    globalShortcutError.value = "";
    try {
      const applied = await setGlobalShortcutNative(clean || null);
      globalShortcut.value = applied || "";
      await saveState();
      showToast(
        globalShortcut.value
          ? `⌨️ 全局快捷键已生效：${globalShortcut.value}`
          : "已清除全局唤起快捷键",
      );
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      globalShortcutError.value = msg;
      showToast(msg, 4500);
      return false;
    }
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
    const list = messagesByChat[cid] || [];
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
        showToast("仅直连或 API Bot 支持一键重答 / 换模型重答");
      } else if (dispatchCheck.reason === "not_member") {
        showToast("该 Bot 已不在当前群组中，无法重答");
      } else if (
        dispatchCheck.reason === "chat_dead" ||
        dispatchCheck.reason === "invalid_topic_context"
      ) {
        showToast("当前话题或关联项目已失效，无法重答");
      } else if (dispatchCheck.reason === "offline" && dispatchCheck.bot) {
        const rt = ensureRuntime(dispatchCheck.bot.id);
        showToast(rt.lastError || `请先启用并配置 ${dispatchCheck.bot.name}`);
      } else {
        showToast("目标 Bot 不可用或已停用，无法重答");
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
      showToast(`${bot.name} 仍在回复或排队中，请稍候或先停止请求`);
      return;
    }

    const triggerUserMsg = findRegenerateTriggerUserMessage(
      list,
      msgId,
      deletedMessageTombstones,
      overrideBotId,
    );
    if (!triggerUserMsg) {
      showToast("无法确认原始提问或收件人，请重新发送问题");
      return;
    }
    if (triggerUserMsg.excludeFromContext) {
      showToast("对应的原始提问已被排除出上下文，请先恢复纳入上下文后再重答");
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
        `${bot.name} 可写模式（build）要求在已绑定项目目录的话题中使用，请先绑定目录或切回只读 plan 模式`,
        4500,
      );
      return;
    }

    const images = restorePromptImages(triggerUserMsg);
    if (!images || (images.length && isDirect(bot.api.provider) && bot.api.provider !== "codex")) {
      showToast("原图片不可用或当前直连模型不支持图片，请重新上传或选择支持图片的模型");
      return;
    }

    if (!confirmedExternal && !externalSendAckBotIds.value.includes(bot.id)) {
      const cleanUserText = stripAttachmentTextBlocks(triggerUserMsg.text) || triggerUserMsg.text;
      if (images.length === 0 && cleanUserText) {
        prefillComposer(
          dispatchCheck.isPrivate ? cleanUserText : `@${bot.api.handle} ${cleanUserText}`,
        );
        showToast("该 Bot 尚未完成首次外发确认，已填入输入框供确认后发送", 4000);
        return;
      }
      pendingExternalSend.value = {
        chatId: cid,
        isGroup: !dispatchCheck.isPrivate,
        rawText: cleanUserText,
        stagedFiles: [],
        forceLockOverride: false,
        bots: [bot],
        firstTimeBots: [bot],
        customAction: {
          title: "🔄 换模型重答外发确认",
          summaryText: `将原提问${images.length ? `及 ${images.length} 张图片` : ""}发送给「${bot.name}」重新生成回复，请确认不含敏感凭据。`,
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
    if (model === null) {
      if (projectModelOverrides[projectId]) {
        delete projectModelOverrides[projectId][botId];
        if (Object.keys(projectModelOverrides[projectId]).length === 0) {
          delete projectModelOverrides[projectId];
        }
      }
    } else {
      const clean = isDirect(bot.api.provider) && isDirectModelDefault(model) ? "" : model.trim();
      if (!isDirect(bot.api.provider) && !clean) return;
      if (!projectModelOverrides[projectId]) {
        projectModelOverrides[projectId] = {};
      }
      projectModelOverrides[projectId][botId] = clean;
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
    if (model === null) {
      if (topicModelOverrides[chatId]) {
        delete topicModelOverrides[chatId][botId];
        if (Object.keys(topicModelOverrides[chatId]).length === 0) {
          delete topicModelOverrides[chatId];
        }
      }
    } else {
      const clean = isDirect(bot.api.provider) && isDirectModelDefault(model) ? "" : model.trim();
      if (!isDirect(bot.api.provider) && !clean) return;
      if (!topicModelOverrides[chatId]) {
        topicModelOverrides[chatId] = {};
      }
      topicModelOverrides[chatId][botId] = clean;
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
    const modeLabel =
      nextMode === "build" ? t("composer.opencodeBuildShort") : t("composer.opencodePlanShort");
    showToast(t("composer.opencodeModeSwitched", { name: bots.value[idx].name, mode: modeLabel }), 2000);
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
    if (targetBot?.api?.secretId) {
      void deleteApiSecret(targetBot.api.secretId).catch(() => {});
    }
    if (targetBot?.tokenSecretId) {
      syncedLocalTokenMap.delete(targetBot.tokenSecretId);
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
    const conn = connections.get(botId);
    if (conn) {
      conn.disconnect(true);
      connections.delete(botId);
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

  async function revokeRemovedLocalBotsFromRequirements(
    removedBotIds: ReadonlyArray<string>,
    targetReqs: ReadonlyArray<Pick<RequirementItem, "chatId">>,
    groupMode: DefaultGroupConfig["mode"],
  ): Promise<void> {
    if (removedBotIds.length === 0 || targetReqs.length === 0) return;
    const revokeTasks: Array<Promise<unknown>> = [];
    for (const removedId of removedBotIds) {
      const removedBot = bots.value.find((b) => b.id === removedId);
      if (!removedBot || removedBot.api || ensureRuntime(removedId).status !== "online") {
        continue;
      }
      const conn = connections.get(removedId);
      if (!conn) continue;
      for (const r of targetReqs) {
        revokeTasks.push(
          conn.syncContext(r.chatId, {
            project_id: "",
            project_name: "",
            work_dir: "",
            background: "",
            write_dirs: [],
            is_group: true,
            group_member: false,
            group_enabled: true,
            group_mode: groupMode,
          }),
        );
      }
    }
    if (revokeTasks.length > 0) {
      await Promise.allSettled(revokeTasks);
    }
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

    // Notify removed online local agent-bots with a minimal sanitized revocation payload (no project data)
    if (removedBotIds.length > 0) {
      const groupReqs = requirements.value.filter((r) => r.groupId === gid);
      await revokeRemovedLocalBotsFromRequirements(removedBotIds, groupReqs, current.mode);
    }

    if (activeRequirement.value && activeRequirement.value.groupId === gid) {
      await syncRequirementContext(activeRequirement.value.id);
    }
  }

  async function deleteGroup(groupId: string): Promise<boolean> {
    if (groups.value.length <= 1) {
      showToast("至少需要保留一个工作群组");
      return false;
    }
    const target = groups.value.find((g) => g.id === groupId);
    if (!target) return false;
    const remaining = groups.value.filter((g) => g.id !== groupId);
    const fallbackGroup = remaining[0];
    const fallbackGroupId = fallbackGroup?.id ?? "default";
    const fallbackGroupName = fallbackGroup?.name ?? "默认群组";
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

    await revokeRemovedLocalBotsFromRequirements(removedBotIds, migratedReqsBefore, target.mode);
    const migratedReqIdSet = new Set(migratedReqsBefore.map((r) => r.id));
    for (const r of requirements.value) {
      if (migratedReqIdSet.has(r.id)) {
        void syncRequirementContext(r.id);
      }
    }

    showToast(`🗑 已删除群组「${target.name}」（原有项目已保留至「${fallbackGroupName}」）`);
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
      const initialReq = await createRequirement(saved.id, "默认话题", "💬");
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
    showToast(
      proj.archived
        ? `📦 已归档工作项目「${proj.name}」（可在左下角开启“显示已归档项目”查看或恢复）`
        : `↩ 已取消归档工作项目「${proj.name}」`,
    );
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

  async function loadSanitizedTopicMessages(chatId: string): Promise<ChatMessage[]> {
    const persisted = await loadMessagesForChat(chatId, 2000);
    return persisted.length > 0 ? persisted : messagesByChat[chatId] || [];
  }

  async function exportProjectToJson(projectId: string): Promise<void> {
    const proj = projects.value.find((p) => p.id === projectId);
    if (!proj) return;
    try {
      const projReqs = requirements.value.filter((r) => r.projectId === projectId);
      const loadedMessages: Record<string, ChatMessage[]> = {};
      for (const req of projReqs) {
        loadedMessages[req.chatId] = await loadSanitizedTopicMessages(req.chatId);
      }
      const { handleByBotId } = buildBotHandleLookup(bots.value, botRuntime);
      const bundle = buildProjectExportV2({
        project: proj,
        topics: projReqs,
        messagesByChat: loadedMessages,
        handleByBotId,
        projectModelOverrides: projectModelOverrides[proj.id],
        topicModelOverridesByChat: topicModelOverrides,
        chatSystemPrompts,
        includeProjectBgByChat,
        shareGroupContextByChat,
      });

      const defaultName = makeExportFileName("moonstone-project", proj.name);
      const savedPath = await exportJsonDocument(
        defaultName,
        serializeTransferBundle(bundle),
        "导出工作项目为 JSON (v2)",
      );
      if (savedPath) {
        showToast(`✅ 已导出项目「${proj.name}」JSON：${savedPath}`, 4200);
      }
    } catch (err) {
      showToast(`❌ 导出失败：${err instanceof Error ? err.message : "写入 JSON 失败"}`);
    }
  }

  async function exportTopicToJson(requirementId: string): Promise<void> {
    const req = requirements.value.find((r) => r.id === requirementId);
    if (!req) return;
    try {
      const rawMessages = await loadSanitizedTopicMessages(req.chatId);
      const { handleByBotId } = buildBotHandleLookup(bots.value, botRuntime);
      const bundle = buildTopicExportV1({
        topic: req,
        messages: rawMessages,
        handleByBotId,
      });
      const defaultName = makeExportFileName("moonstone-topic", req.title);
      const savedPath = await exportJsonDocument(
        defaultName,
        serializeTransferBundle(bundle),
        "导出话题为 JSON",
      );
      if (savedPath) {
        showToast(`✅ 已导出话题「${req.title}」JSON：${savedPath}`, 4200);
      }
    } catch (err) {
      showToast(`❌ 导出话题失败：${err instanceof Error ? err.message : "写入 JSON 失败"}`);
    }
  }

  async function importTopicFromJson(targetProjectId: string, rawJson?: string): Promise<void> {
    const proj = projects.value.find((p) => p.id === targetProjectId);
    if (!proj) {
      showToast("未找到目标工作项目");
      return;
    }
    try {
      let jsonText = rawJson;
      if (jsonText === undefined) {
        const picked = await pickAndReadJsonDocument("导入话题包 (.json)");
        if (!picked) return;
        jsonText = picked.content;
      }
      const parsed = parseTransferBundle(jsonText);
      if (parsed.kind !== "topic") {
        showToast("所选文件是项目导出包，请在侧边栏「📦 导入项目包」中导入", 4200);
        return;
      }

      const now = new Date().toISOString();
      const existingTitles = requirements.value
        .filter((r) => r.projectId === proj.id)
        .map((r) => r.title);
      const reqId = createId("req");
      const chatId = requirementChatId(proj.groupId, proj.id, reqId);
      const newReq: RequirementItem = {
        id: reqId,
        projectId: proj.id,
        groupId: proj.groupId,
        title: dedupeTitle(parsed.topic.title, existingTitles),
        icon: parsed.topic.icon || "💬",
        status: parsed.topic.status || "active",
        chatId,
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
        matchedHandles.length > 0 ? `，已对齐 ${matchedHandles.length} 个 Bot 归属` : "";
      showToast(
        `✅ 已导入话题「${newReq.title}」（${materialized.length} 条消息${handleNote}）`,
        4500,
      );
    } catch (err) {
      showToast(`❌ 导入话题失败：${err instanceof Error ? err.message : "格式无效"}`, 4800);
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
    const seenTopicTitles: string[] = [];
    let totalImportedMessages = 0;

    for (const entry of parsed.topics) {
      const reqId = createId("req");
      const chatId = requirementChatId(targetScope, projId, reqId);
      const title = dedupeTitle(entry.topic.title, seenTopicTitles);
      seenTopicTitles.push(title);

      const newReq: RequirementItem = {
        id: reqId,
        projectId: projId,
        groupId: targetScope,
        title,
        icon: entry.topic.icon || "💬",
        status: entry.topic.status || "active",
        chatId,
        createdAt: entry.topic.createdAt || now,
        updatedAt: entry.topic.updatedAt || now,
      };
      requirements.value.push(newReq);
      createdReqIds.push(reqId);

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
      for (const h of matchedHandles) matchedHandleSet.add(h);
      for (const msg of materialized) {
        await persistMessage(msg);
      }
      messagesByChat[chatId] = materialized;
      totalImportedMessages += materialized.length;
    }

    if (!targetScope.startsWith("dm:")) {
      groupFoldedById[targetScope] = false;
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
        ? `；可在侧边栏点击 📍 绑定本机目录（原仓库：${repoHint}）`
        : "；可在侧边栏或项目设置中绑定本机目录";
    const handleTip =
      matchedHandleSet.size > 0 ? `，对齐 ${matchedHandleSet.size} 个 Bot` : "";
    showToast(
      `✅ 已导入项目「${newProj.name}」（${createdReqIds.length} 个话题 · ${totalImportedMessages} 条消息${handleTip}${dirTip}）`,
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
    showToast(`📍 已为「${proj.name}」绑定本机目录：${picked}`, 4200);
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
      title: title.trim() || "新话题",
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
    void setWindowTitleNative(t("app.title"));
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
      showToast("需要至少 2 条 Bot 回复才能发起单轮对比裁决");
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

  async function runQuickJudge(params: {
    chatId: string;
    judgeBotId: string;
    triggerUserText?: string;
    replies: ChatMessage[];
    confirmedExternal?: boolean;
  }): Promise<{ ok: boolean; pendingConfirm?: boolean }> {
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
        showToast("请选择一个 API 或直连 CLI Bot 作为裁判");
      } else if (dispatchCheck.reason === "not_member") {
        showToast("所选裁判 Bot 已不在当前群组中");
      } else if (
        dispatchCheck.reason === "chat_dead" ||
        dispatchCheck.reason === "invalid_topic_context"
      ) {
        showToast("当前话题或关联项目已失效，无法执行裁决");
      } else if (dispatchCheck.reason === "offline" && dispatchCheck.bot) {
        const rt = ensureRuntime(dispatchCheck.bot.id);
        showToast(rt.lastError || `请先启用并检查 ${dispatchCheck.bot.name} 状态`);
      } else {
        showToast("所选裁判 Bot 不可用或已停用");
      }
      return { ok: false };
    }
    const judgeBot = dispatchCheck.bot;
    const judgeApi = judgeBot.api;
    if (!judgeApi) {
      showToast("请选择一个 API 或直连 CLI Bot 作为裁判");
      return { ok: false };
    }

    const peerNames = Array.from(
      new Set(
        params.replies
          .filter((r) => r.senderType === "bot")
          .map((r) => r.senderName),
      ),
    );
    const firstTime = !externalSendAckBotIds.value.includes(judgeBot.id);
    if (!params.confirmedExternal) {
      pendingExternalSend.value = {
        chatId: params.chatId,
        isGroup: !params.chatId.startsWith("dm:"),
        rawText: "",
        stagedFiles: [],
        forceLockOverride: false,
        bots: [judgeBot],
        firstTimeBots: firstTime ? [judgeBot] : [],
        customAction: {
          title: "⚖️ 单轮快速裁决外发确认",
          summaryText: `将本轮来自 ${peerNames.join("、")} 的 ${params.replies.length} 条模型回复转发给裁判「${judgeBot.name}」进行对比裁决，请确认不含私有凭据。`,
          run: async () => {
            await runQuickJudge({ ...params, confirmedExternal: true });
          },
        },
      };
      return { ok: false, pendingConfirm: true };
    }

    const req = requirements.value.find((r) => r.chatId === params.chatId);
    const proj = req ? projects.value.find((p) => p.id === req.projectId) : null;
    const resolvedModel = resolveBotModelForChat(judgeBot, params.chatId, proj?.id);
    const resolvedEffort = resolveBotReasoningForChat(judgeBot, params.chatId);
    const effectiveProfile: ApiProfile = resolvedModel
      ? { ...judgeApi, model: resolvedModel.model, reasoningEffort: resolvedEffort.effort }
      : { ...judgeApi, reasoningEffort: resolvedEffort.effort };

    const prompt = buildJudgeVerdictPrompt(
      params.triggerUserText,
      params.replies,
      uiLocale.value,
    );
    runningJudge.value = true;
    const requestId = createId("judge");
    try {
      const result = await requestApiChat(
        effectiveProfile,
        [{ role: "user", content: prompt }],
        requestId,
        undefined,
        proj?.workDir?.trim() || undefined,
        false,
      );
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
        text: result.content.trim(),
        reasoning: result.reasoning ?? undefined,
        usage: result.usage ?? undefined,
        durationMs: result.durationMs,
        modelName: effectiveProfile.model || undefined,
        createdAt: new Date().toISOString(),
      };
      await appendAndPersistMessage(verdictMsg);
      judgeModalState.value = null;
      showToast(`⚖️ ${judgeBot.name} 已完成本轮对比裁决`);
      return { ok: true };
    } catch (err) {
      showToast(
        `❌ 裁决请求失败：${err instanceof Error ? err.message : typeof err === "string" ? err : "请求异常"}`,
        5000,
      );
      return { ok: false };
    } finally {
      runningJudge.value = false;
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
      showToast("消息或同步队列保存失败，请检查磁盘空间后重试", 5000);
      throw err;
    }
  }

  function enqueueSyncOp(spaceKey: string, op: SyncOpRecord): void {
    syncOutboxForSpace(syncOutboxes, spaceKey).push(op);
    if (spaceKey === captureSyncSpace()) scheduleSyncPush();
  }

  function scheduleSyncPush(): void {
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

  async function configureSync(patch: Partial<SyncConfig>): Promise<void> {
    const { next, spaceChanged, securityChanged } = resolveSyncConfigUpdate(syncConfig.value, patch);
    const enabledTurnedOff = patch.enabled === false && syncConfig.value.enabled;
    if (spaceChanged || securityChanged || enabledTurnedOff || patch.watermarks !== undefined) {
      syncConfigEpoch += 1;
    }
    syncConfig.value = next;
    if (syncConfig.value.enabled && !syncConfig.value.deviceId.trim()) {
      await ensureLocalDeviceId();
    }
    await saveState();
    if (syncConfig.value.enabled && syncConfig.value.syncDir.trim()) {
      void syncNow("config");
    } else {
      syncStatus.value = "idle";
      syncStatusMessage.value = "";
    }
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
      showToast("已切换至新的加密日志分段，请确保其他同步设备已升级至最新版本");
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
    }
    const nextMap = { ...(syncConfig.value.watermarksByDir || {}) };
    if (spaceKey) {
      nextMap[spaceKey] = {};
    }
    syncConfig.value = {
      ...syncConfig.value,
      watermarks: {},
      watermarksByDir: nextMap,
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
          syncStatusMessage.value = "已开启 E2EE 加密，但本机未找到同步口令，请在设置中重新输入";
          return;
        }
        if (!passphrase) {
          syncStatus.value = "error";
          syncStatusMessage.value = "已开启 E2EE 加密，但同步口令为空，已禁止写入明文";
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
        syncStatusMessage.value = pull.warning || "等待网盘同步目录就绪";
        return;
      }

      const decodedPeerStates: SyncDeviceState[] = [];
      const pullWarnings: string[] = pull.warning ? [pull.warning] : [];
      for (const ps of pull.peerStates) {
        try {
          let raw = ps.payload;
          if (isEncryptedSyncEnvelope(raw)) {
            if (!passphrase) {
              pullWarnings.push(`设备 ${ps.deviceId} 使用了 E2EE 加密，请先在本机设置同一口令`);
              continue;
            }
            raw = await decryptSyncEnvelope(raw, passphrase);
          }
          const parsed = JSON.parse(raw) as SyncDeviceState;
          if (parsed && Array.isArray(parsed.projects) && Array.isArray(parsed.requirements)) {
            decodedPeerStates.push(parsed);
          }
        } catch {
          pullWarnings.push(`解密或解析设备 ${ps.deviceId} 状态失败`);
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
        localProjectPaths,
        deletedProjects: deletedProjectTombstones,
        deletedRequirements: deletedRequirementTombstones,
        chatSystemPrompts,
        includeProjectBgByChat,
        shareGroupContextByChat,
        peerReplyPolicyByChat,
        remoteStates: decodedPeerStates,
        matchedRepos,
      });

      if (mergedState.changed) {
        projects.value = mergedState.projects;
        requirements.value = mergedState.requirements;
        Object.assign(localProjectPaths, mergedState.localProjectPaths);
        Object.assign(deletedProjectTombstones, mergedState.deletedProjects);
        Object.assign(deletedRequirementTombstones, mergedState.deletedRequirements);
        Object.assign(chatSystemPrompts, mergedState.chatSystemPrompts);
        Object.assign(includeProjectBgByChat, mergedState.includeProjectBgByChat);
        Object.assign(shareGroupContextByChat, mergedState.shareGroupContextByChat);
        Object.assign(peerReplyPolicyByChat, mergedState.peerReplyPolicyByChat);
      }

      // Decode & merge remote incremental message ops WITHOUT advancing watermarks past undecryptable lines
      const {
        decodedOps,
        confirmedWatermarks,
        warnings: opWarnings,
      } = await decodeRemoteOpsWithWatermarks({
        initialWatermarks: snapshotWatermarks,
        pull,
        passphrase,
      });
      for (const w of opWarnings) {
        if (!pullWarnings.includes(w)) pullWarnings.push(w);
      }
      if (!isRunStillValid()) {
        syncQueuedAfterFlight = true;
        return;
      }

      if (unassignedOps.length) pullWarnings.push("旧版待发送记录无法确认原目录，已保留在本机并暂停发送");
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
          messagesByChat: input, remoteOps, deletedMessageTombstones, bots: bots.value,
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
              Boolean(stored.pinned) === Boolean(candidate.pinned) &&
              (stored.summary || "") === (candidate.summary || "");
            if (!matchesStored) {
              throw new Error("同步消息未能持久化，已保留同步水位");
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
          const rows = (current || [])
            .filter((m) => !removed.has(m.id) && !isSuppressedByDeletionTombstone(m, deletedMessageTombstones))
            .map((m) => {
              const update = changed.get(m.id);
              changed.delete(m.id);
              if (!update || isSuppressedByDeletionTombstone(update, deletedMessageTombstones)) return m;
              const reconciled = reconcileConcurrentMessageUpdate(m, update);
              if (reconciled !== update) rePersistNeeded.push(reconciled);
              return reconciled;
            });
          for (const m of merged.messagesByChat[cid]) {
            const nextRow = changed.get(m.id) || m;
            if (
              changed.has(m.id) &&
              !hidden.has(m.id) &&
              !isSuppressedByDeletionTombstone(nextRow, deletedMessageTombstones)
            ) {
              rows.push(nextRow);
            }
          }
          if (current || rows.length) {
            messagesByChat[cid] = rows.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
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
        if (merged.deferredPatches.length) pullWarnings.push("部分消息修改等待原消息到达");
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
        if (snapshotSpaceKey) {
          nextWatermarksByDir[snapshotSpaceKey] = { ...confirmedWatermarks };
        }
        syncConfig.value.watermarks = { ...confirmedWatermarks };
        syncConfig.value.watermarksByDir = nextWatermarksByDir;
        await saveState();
        syncStatus.value = "warning";
        syncStatusMessage.value = pullWarnings.join("；");
        return;
      }

      // 2. Push local ops outbox (acknowledge & remove ONLY after successful write!) & local device state snapshot
      if (pendingSyncOps.length > 0) {
        const batchSnapshot = pendingSyncOps.slice(0, 500);
        const ym = new Date().toISOString().slice(0, 7);
        const opsFile = buildSyncOpsFileName(
          ym,
          snapshotE2ee ? syncConfig.value.e2eeKeyEpoch : undefined,
        );
        const { sentOpIds, outLines } = await prepareSyncOutboxBatch(batchSnapshot, {
          deviceId,
          snapshotE2ee,
          isStillValid: isRunStillValid,
          passphrase,
        });
        if (!isRunStillValid()) {
          syncQueuedAfterFlight = true;
          return;
        }
        if (outLines.length > 0) {
          await syncAppendDeviceOpsNative(snapshotSyncDir, deviceId, opsFile, outLines);
        }
        // Persist deletion tombstones before discarding their recovery records.
        const legacy = legacyOutboxes.get(snapshotSpaceKey);
        if (legacy?.length) acknowledgeSyncOutbox(legacy, sentOpIds);
        if (legacy || batchSnapshot.some((op) => op.op === "delete_message")) {
          await saveState();
          if (!legacy?.length) legacyOutboxes.delete(snapshotSpaceKey);
        }
        await ackSyncJournal(sentOpIds);
        acknowledgeSyncOutbox(pendingSyncOps, sentOpIds);
        if (pendingSyncOps.length) syncQueuedAfterFlight = true;
      }

      if (!isRunStillValid()) {
        syncQueuedAfterFlight = true;
        return;
      }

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
        peerReplyPolicyByChat,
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
      if (snapshotSpaceKey) {
        nextWatermarksByDir[snapshotSpaceKey] = { ...confirmedWatermarks };
      }
      syncConfig.value.watermarks = { ...confirmedWatermarks };
      syncConfig.value.watermarksByDir = nextWatermarksByDir;
      syncConfig.value.lastSyncedAt = new Date().toISOString();
      await saveState();

      if (pullWarnings.length > 0) {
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
    delete unreadByChat[req.chatId];
    delete cancelPhaseByChat[req.chatId];
    delete chatSystemPrompts[req.chatId];
    delete includeProjectBgByChat[req.chatId];
    delete shareGroupContextByChat[req.chatId];
    delete peerReplyPolicyByChat[req.chatId];
    delete topicModelOverrides[req.chatId];
    delete topicReasoningOverrides[req.chatId];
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
    showToast(`🗑 已删除话题「${req.title}」`);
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
      delete unreadByChat[req.chatId];
      delete cancelPhaseByChat[req.chatId];
      delete chatSystemPrompts[req.chatId];
      delete includeProjectBgByChat[req.chatId];
      delete shareGroupContextByChat[req.chatId];
      delete peerReplyPolicyByChat[req.chatId];
      delete topicModelOverrides[req.chatId];
      delete topicReasoningOverrides[req.chatId];
      await deletePersistedMessagesForChat(req.chatId);
      deletedRequirementTombstones[req.id] = now;
    }
    delete projectModelOverrides[projectId];

    if (
      activeTarget.value?.kind === "requirement" &&
      activeTarget.value.projectId === projectId
    ) {
      await selectProjectHome(proj.groupId);
    }

    await saveState();
    scheduleSyncPush();
    showToast(`🗑 已删除工作项目「${proj.name}」（本机磁盘代码目录未受影响）`);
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
        name: item.name.trim() || "导入项目",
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
        title: "默认话题",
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
      showToast(`✅ 已成功导入 ${importedCount} 个本机 AI 项目`);
    } else {
      showToast("所选项目均已在工作台中，无需重复导入");
    }
    return importedCount;
  }

  // --- Attachment / File helpers ---
  function getAttachmentPreviewUrl(att: AttachmentMeta): string {
    if (att.url && att.url.startsWith("data:image/")) {
      return att.url;
    }
    if (!att.botId) return "";
    const conn = connections.get(att.botId);
    return conn ? conn.attachmentPreviewUrl(att.attachment_id) : "";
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
      if (att.botId) {
        const conn = connections.get(att.botId);
        if (conn) {
          const blob = await conn.fetchAttachmentBlob(att.attachment_id);
          await openAttachmentNative(att.attachment_id, att.name, blob);
          return;
        }
      }
      showToast("无法打开该文件：对应 Bot 未连接。");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "打开文件失败");
    }
  }

  async function refreshExtensions(workDir?: string): Promise<void> {
    loadingExtensions.value = true;
    try {
      const targetWorkDir = workDir ?? activeProject.value?.workDir;
      const [cfg, detected, skillList, mcpList] = await Promise.all([
        getExtensionsConfigNative(),
        detectCommonExtensionPathsNative(),
        listSkillsNative(targetWorkDir),
        listMcpServersNative().catch(() => [] as McpServerSummary[]),
      ]);
      extensionsConfig.value = {
        ...cfg,
        disabledMcpServers: (cfg.disabledMcpServers || []).map((k) =>
          k.startsWith("mayflower::") ? `moonstone::${k.slice("mayflower::".length)}` : k,
        ),
      };
      detectedExtensionPaths.value = detected;
      skills.value = skillList;
      mcpServers.value = mcpList;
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
    showToast(`已仅保留来自「${target.sourceLabel}」的 ${target.name}`);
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
    targetKind: "extensions_config" | "mcp_config" | "skills_dir",
    pathOverride?: string,
  ): Promise<void> {
    try {
      await openExtensionPathNative(targetKind, pathOverride);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 4500);
    }
  }

  async function checkAppUpdate(opts?: { silent?: boolean }): Promise<AppUpdateCheckInfo | null> {
    if (checkingAppUpdate.value || installingAppUpdate.value) {
      return appUpdateInfo.value;
    }
    const silent = opts?.silent ?? false;
    checkingAppUpdate.value = true;
    if (!silent) {
      appUpdateError.value = null;
    }
    try {
      const info = await checkAppUpdateNative(appVersion.value);
      if (info.current_version) {
        appVersion.value = info.current_version;
      }
      const previouslyNotifiedVer = appUpdateInfo.value?.update_available
        ? appUpdateInfo.value.latest_version
        : null;
      appUpdateInfo.value = info;
      appUpdateLastStatus.value = info.update_available ? "available" : "latest";

      if (info.update_available) {
        if (!silent) {
          appUpdateModalOpen.value = true;
        } else if (previouslyNotifiedVer !== info.latest_version) {
          showToast(
            `✨ 发现新版本 Moonstone v${info.latest_version}，点击左下角「检查更新」即可自动升级`,
            4800,
          );
        }
      } else if (!silent) {
        showToast(`当前已是最新版本 v${appVersion.value}`);
      }
      return info;
    } catch (err) {
      appUpdateLastStatus.value = "error";
      if (!silent) {
        showToast(err instanceof Error ? `检查更新失败：${err.message}` : "检查更新失败");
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
      showToast(err instanceof Error ? err.message : "打开 GitHub 发布页面失败");
    }
  }

  async function startAppAutoUpdate(): Promise<void> {
    const info = appUpdateInfo.value;
    if (!info || !info.update_available || installingAppUpdate.value) return;

    if (!info.can_auto_install || !info.download_url || !info.asset_name) {
      await openAppReleasePage();
      return;
    }

    installingAppUpdate.value = true;
    appUpdateError.value = null;
    appUpdateProgress.value = {
      phase: "downloading",
      downloaded_bytes: 0,
      total_bytes: info.asset_size || 0,
      percent: 1,
      message: "正在连接 GitHub 下载新版本安装包…",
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
      appUpdateError.value = err instanceof Error ? err.message : "自动下载或安装更新失败";
      installingAppUpdate.value = false;
    }
  }

  return {
    themeMode,
    colorPalette,
    uiZoomMode,
    uiZoomScale,
    effectiveUiZoom,
    messageFontSize,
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
    globalShortcut,
    globalShortcutError,
    projects,
    requirements,
    unreadByChat,
    activeTarget,
    activeChatId,
    activeBot,
    activeRequirement,
    activeProject,
    activeMessages,
    messagesByChat,
    activeProgressList,
    activeCancelPhase,
    groupBots,
    chatBots,
    projectScope,
    scopedProjects,
    isPrivate,
    selectProjectHome,
    projectLocks,
    activeProjectForeignLock,
    lockConflictNotice,
    replyDraft,
    highlightedMessageId,
    lightboxImageUrl,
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
    openJudgeModal,
    closeJudgeModal,
    runQuickJudge,
    syncConfig,
    localProjectPaths,
    syncStatus,
    syncStatusMessage,
    syncHasPassphrase,
    configureSync,
    setSyncPassphrase,
    clearSyncPassphrase,
    resetSyncWatermarks,
    syncNow,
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
    skills,
    mcpServers,
    mcpProbeResults,
    loadingExtensions,
    pendingExternalSend,
    pendingButtonKeys,
    bootstrap,
    setThemeMode,
    setColorPalette,
    syncUiZoom,
    adjustUiZoom,
    resetUiZoomAuto,
    setManualUiZoomPercent,
    setMessageFontSize,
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
    toggleMessagePin,
    openConsolidatePinnedToBg,
    forkTopicFromMessage,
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
    syncDiscoveredLocalBots,
    startManagedBot,
    stopManagedBot,
    restartManagedBot,
    setManagedBotAutostart,
    checkManagedBotUpgrade,
    triggerManagedBotUpgrade,
    fetchManagedBotLog,
    updateGroupSettings,
    createGroup,
    deleteGroup,
    saveCustomPromptPreset,
    deleteCustomPromptPreset,
    moveCustomPromptPreset,
    saveQuickSnippet,
    deleteQuickSnippet,
    setCloseToTray,
    setGlobalShortcut,
    onboardingCompleted,
    onboardingModalOpen,
    openOnboardingWizard,
    dismissOnboardingWizard,
    importSelectedLocalBots,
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
    closeAppUpdateModal,
    openAppReleasePage,
    startAppAutoUpdate,
    showToast,
  };
});
