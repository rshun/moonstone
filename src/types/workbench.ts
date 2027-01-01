export type GroupMode = "mention";
export type RequirementStatus = "active" | "done" | "archived";
export type ConnectionStatus = "offline" | "connecting" | "online" | "error";
export type CancelPhase = "idle" | "cancelling" | "cancelled";
export type ButtonStyle = "secondary" | "primary" | "success" | "danger";
export type ThemeMode = "light" | "dark" | "system";
export type ColorPalette =
  | "ocean"
  | "emerald"
  | "amber"
  | "rose"
  | "violet"
  | "graphite"
  | "teal"
  | "indigo"
  | "terracotta"
  | "sage";
export type UiButtonStyle = "flat" | "tactile";
export type UiZoomMode = "auto" | "manual";
export type MultiBotDispatchMode = "sequential" | "parallel";
export type PeerReplyContextPolicy = "full" | "compact" | "latest_only";
export type ContextBudgetPreset = "compact" | "standard" | "large" | "max";
export type UiLocale = "zh-CN" | "en";

export interface LocalModelServiceInfo {
  provider: "ollama" | "lmstudio";
  label: string;
  baseUrl: string;
  reachable: boolean;
  models: string[];
}

export interface CloudSyncCandidate {
  provider: string;
  path: string;
}

export interface SyncStreamPosition {
  /** Highest byte offset read and framed (`已读取`). */
  readOffset: number;
  /** Highest contiguous offset either applied or durably quarantined (`已安全保存`). */
  safelySavedOffset: number;
  /** Highest contiguous offset business-applied and persisted (`已应用`). */
  appliedOffset: number;
  paused?: boolean;
  pauseReason?: string;
  backlogCount?: number;
  firstGapOffset?: number;
  minRequiredVersion?: string;
}

export interface QuarantinedSyncEvent {
  streamKey: string;
  spaceKey: string;
  sourceOrder: number;
  startOffset: number;
  nextOffset: number;
  rawLine: string;
  reason: "unknown_schema" | "unknown_op" | "unknown_fields" | "blocked_behind_gap";
  detectedDetails: string;
  minRequiredVersion?: string;
  quarantinedAt: string;
}

export interface SyncConfig {
  enabled: boolean;
  syncDir: string;
  deviceId: string;
  e2eeEnabled: boolean;
  e2eeKeyEpoch?: number;
  e2eeRequiredByDir?: Record<string, boolean>;
  devRoots: string[];
  watermarks: Record<string, number>;
  watermarksByDir?: Record<string, Record<string, number>>;
  streamPositionsByDir?: Record<string, Record<string, SyncStreamPosition>>;
  syncIntervalMinutes?: number;
  lastSyncedAt?: string;
}

export interface LocalProjectPathBinding {
  workDir: string;
  writeDirs: string[];
}

export interface SyncOpRecord {
  schema: "moonstone.sync_op.v1" | "mayflower.sync_op.v1";
  opId: string;
  deviceId: string;
  createdAt: string;
  op: "upsert_message" | "patch_message" | "delete_message" | "delete_project" | "delete_requirement";
  targetId: string;
  chatId?: string;
  message?: ChatMessage;
  patch?: {
    excludeFromContext?: boolean;
    manualExcludeFromContext?: boolean;
    summary?: string;
    summaryMode?: "meeting_report" | "compact";
    useAsContextAnchor?: boolean;
    pinned?: boolean;
    updatedAt: string;
  };
  deletedAt?: string;
}

export interface ModelOverrideSyncMeta {
  updatedAt: string;
  deleted?: boolean;
}

export interface SyncDeviceState {
  schema: "moonstone.sync_state.v1" | "mayflower.sync_state.v1";
  deviceId: string;
  updatedAt: string;
  projects: ProjectItem[];
  requirements: RequirementItem[];
  deletedProjects?: Record<string, string>;
  deletedRequirements?: Record<string, string>;
  chatSystemPrompts?: Record<string, string>;
  includeProjectBgByChat?: Record<string, boolean>;
  shareGroupContextByChat?: Record<string, boolean>;
  projectModelOverrides?: Record<string, Record<string, string>>;
  topicModelOverrides?: Record<string, Record<string, string>>;
  projectModelOverrideMeta?: Record<string, Record<string, ModelOverrideSyncMeta>>;
  topicModelOverrideMeta?: Record<string, Record<string, ModelOverrideSyncMeta>>;
  topicReasoningOverrides?: Record<string, Record<string, ReasoningEffort>>;
  peerReplyPolicyByChat?: Record<string, PeerReplyContextPolicy>;
  promptPresets?: SystemPromptPreset[];
  turnAdoptionsByChat?: Record<string, Record<string, TurnAdoptionRecord>>;
  projectMemories?: ProjectMemoryItem[];
  deletedProjectMemories?: Record<string, string>;
  peerReviewsByMessageId?: Record<string, PeerReviewSessionRecord>;
}

export interface SyncRemoteOpEntry {
  watermarkKey: string;
  nextOffset: number;
  rawLine: string;
}

export interface SyncPullResult {
  ready: boolean;
  warning?: string | null;
  peerStates: Array<{ deviceId: string; payload: string }>;
  remoteOps: string[];
  remoteOpEntries?: SyncRemoteOpEntry[];
  newWatermarks: Record<string, number>;
  skippedCorruptLines: number;
  e2eeRequired?: boolean;
  hasUnreadableRemote?: boolean;
}

export interface UsageUnitPrice {
  inputPer1M: number;
  cachedInputPer1M: number;
  outputPer1M: number;
}

export interface UsageTotals {
  requests: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface UsageDailyBucket {
  date: string;
  totals: UsageTotals;
}

export interface UsageModelBucket {
  provider: string;
  model: string;
  channel: string;
  totals: UsageTotals;
}

export interface UsageChannelBucket {
  channel: string;
  totals: UsageTotals;
}

export interface UsageLedgerSummary {
  totals: UsageTotals;
  byDay: UsageDailyBucket[];
  byModel: UsageModelBucket[];
  byChannel: UsageChannelBucket[];
  recordCount: number;
  skippedLines: number;
  earliestEndedAt?: string | null;
  latestEndedAt?: string | null;
}

export interface GitContextFileItem {
  relPath: string;
  content: string;
  charCount: number;
}

export interface GitContextSnapshot {
  kind: "status" | "diff" | "diff_staged" | "log";
  branch: string;
  files: GitContextFileItem[];
  rawSummary: string;
  totalChars: number;
  filteredSensitiveCount: number;
}

export interface WindowZoomMetrics {
  maximized: boolean;
  logicalWidth: number;
}

export interface ProjectFileEntry {
  relPath: string;
  size: number;
  isImage: boolean;
  isText: boolean;
}

export interface ProjectFileContent {
  relPath: string;
  name: string;
  size: number;
  mime: string;
  isImage: boolean;
  textContent?: string | null;
  dataBase64?: string | null;
}

export interface ApiImageInput {
  mime: string;
  dataBase64: string;
  name: string;
}

export interface ApiChatUsage {
  inputTokens?: number | null;
  cachedInputTokens?: number | null;
  cacheWriteTokens?: number | null;
  outputTokens?: number | null;
  reasoningTokens?: number | null;
  totalTokens?: number | null;
}

export type LedgerChannel = "direct_api" | "subscription" | "litellm" | "unknown";

export interface BotUsageRecordInput {
  eventId: string;
  endedAt?: string;
  channel?: LedgerChannel;
  provider: string;
  model?: string;
  usage?: Record<string, unknown> | null;
  requests?: number;
}

export interface ApiChatResult {
  content: string;
  reasoning?: string | null;
  usage?: ApiChatUsage | null;
  durationMs: number;
}

export interface ApiChatChunkEvent {
  requestId: string;
  delta?: string | null;
  reasoningDelta?: string | null;
  reset?: boolean | null;
  statusText?: string | null;
}

export interface SystemPromptPreset {
  id: string;
  label: string;
  prompt: string;
}

export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh";

export interface ApiProfile {
  provider:
    | "deepseek"
    | "anthropic"
    | "compatible"
    | "ollama"
    | "lmstudio"
    | "codex"
    | "antigravity"
    | "grok"
    | "opencode";
  keyEnv: string;
  model: string;
  handle: string;
  authMode?: "stored" | "env" | "none";
  secretId?: string;
  baseUrl?: string;
  cachedModels?: string[];
  systemPrompt?: string;
  timeoutMinutes?: number;
  directMode?: "plan" | "build";
  thinkingBudget?: number;
  reasoningEffort?: ReasoningEffort;
}

export type EngineTabCategory = "models" | "api";

export interface EngineProviderConfig {
  id: string;
  tab: EngineTabCategory;
  builtin: boolean;
  provider: ApiProfile["provider"];
  name: string;
  avatar: string;
  color: string;
  enabled: boolean;
  authMode?: "stored" | "env" | "none";
  secretId?: string;
  keyEnv?: string;
  baseUrl?: string;
  directMode?: "plan" | "build";
  systemPrompt?: string;
  thinkingBudget?: number;
  reasoningEffort?: ReasoningEffort;
  cachedModels?: string[];
  customModels?: string[];
  remoteMissingModels?: string[];
}

export interface BotConfig {
  api?: ApiProfile;
  id: string;
  providerId?: string;
  inSidebar?: boolean;
  remoteMissing?: boolean;
  name: string;
  avatar: string;
  color: string;
  host: string; // V1 fixed to "127.0.0.1"; kept as field for V2 remote extensibility
  port: number;
  token: string;
  tokenSecretId?: string;
  enabled: boolean;
  // Optional local managed bot metadata discovered from instances.json
  managedId?: string;
  engine?: string;
  dir?: string;
  exePath?: string;
  logPath?: string;
  autoStart?: boolean;
}

export interface DiscoveredLocalBot {
  id: string;
  engine: string;
  display_name: string;
  bot_handle: string;
  dir: string;
  exe_path: string;
  env_path: string;
  data_dir: string;
  log_path: string;
  host: string;
  port: number;
  token: string;
  auto_start: boolean;
  updated_at: string;
}

export type BotUpgradeTarget = "all" | "bot" | "cli";

export interface AppUpdateCheckInfo {
  current_version: string;
  latest_version: string;
  tag_name: string;
  release_name: string;
  release_notes: string;
  release_url: string;
  published_at: string;
  update_available: boolean;
  asset_name?: string | null;
  download_url?: string | null;
  asset_size?: number | null;
  sha256?: string | null;
  can_auto_install: boolean;
}

export interface AppUpdateProgressPayload {
  phase: string;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
  message: string;
}

export interface LifecycleActionResponse {
  ok: boolean;
  status: string;
}

export interface BotUpgradeCheckInfo {
  bot_current: string;
  bot_latest?: string;
  bot_update_available: boolean;
  bot_writable: boolean;
  bot_is_dev: boolean;
  bot_target_path?: string;
  bot_release_url?: string;
  bot_write_hint?: string;
  bot_error?: string;
  cli_display: string;
  cli_supported: boolean;
  cli_current?: string;
  cli_latest?: string;
  cli_update_available: boolean;
  cli_writable: boolean;
  cli_path?: string;
  cli_write_hint?: string;
  cli_error?: string;
  auto_upgrade: boolean;
  auto_clock?: string;
  auto_upgrade_clock?: string;
}

export interface BotUpgradeRunInfo {
  target: string;
  bot_changed: boolean;
  bot_old_version?: string;
  bot_new_version?: string;
  cli_changed: boolean;
  cli_old_version?: string;
  cli_new_version?: string;
  restarting: boolean;
  summary: string;
}

export interface BotRuntimeState {
  status: ConnectionStatus;
  lastError?: string;
  agentId?: string;
  displayName?: string;
  botHandle?: string;
  engine?: string;
  version?: string;
  groupBusEnabled?: boolean;
  lastSeqId: number;
  latencyMs?: number;
}

export interface DefaultGroupConfig {
  id: string;
  name: string;
  botIds: string[];
  mode: GroupMode;
  maxTurns: number;
  createdAt?: string;
}

export type GroupConfig = DefaultGroupConfig;

export interface CustomPromptPreset {
  id: string;
  label: string;
  prompt: string;
  updatedAt: string;
}

export interface QuickSnippet {
  id: string;
  title: string;
  content: string;
  updatedAt: string;
}

export interface ProjectItem {
  id: string;
  groupId: string;
  name: string;
  icon?: string;
  workDir: string;
  repoHint?: string;
  background: string;
  writeDirs: string[];
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface TopicForkOrigin {
  parentRequirementId: string;
  parentChatId: string;
  parentTopicTitle: string;
  forkPointMessageId: string;
  forkPointSenderName?: string;
  forkPointExcerpt?: string;
  forkedMessageCount?: number;
  forkedAt: string;
}

export interface RequirementItem {
  id: string;
  projectId: string;
  groupId: string;
  title: string;
  icon?: string;
  status: RequirementStatus;
  chatId: string; // Unique isolated ChatID: grp:<groupId>:proj:<projectId>:req:<reqId>
  forkOrigin?: TopicForkOrigin | null;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export type ProjectMemoryCategory = "decision" | "convention" | "pitfall";
export type ProjectMemoryStatus = "active" | "superseded" | "archived";
export type ProjectMemoryInjectionMode = "on_demand" | "always" | "archive_only";

export interface ProjectMemorySourceRef {
  chatId?: string;
  topicTitle?: string;
  messageId?: string;
  versionId?: string;
  sourceKind?: "manual" | "meeting_report" | "pinned_message" | "reply_version";
  originBotIds?: string[];
}

export interface ProjectMemoryItem {
  id: string;
  projectId: string;
  category: ProjectMemoryCategory;
  title: string;
  content: string;
  status: ProjectMemoryStatus;
  injectionMode: ProjectMemoryInjectionMode;
  allowedBotIds?: string[];
  supersedesId?: string | null;
  supersededById?: string | null;
  source?: ProjectMemorySourceRef | null;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface ProjectMemoryCandidate {
  candidateId: string;
  projectId: string;
  category: ProjectMemoryCategory;
  title: string;
  content: string;
  injectionMode: ProjectMemoryInjectionMode;
  allowedBotIds: string[];
  source: ProjectMemorySourceRef;
  conflictWithId?: string | null;
}

export interface ProjectFileRef {
  project_id: string;
  rel_path: string;
}

export interface AttachmentMeta {
  attachment_id: string;
  name: string;
  mime: string;
  size: number;
  sha256?: string;
  is_image: boolean;
  url: string;
  project_ref?: ProjectFileRef;
  created_at?: string;
  botId?: string; // Owning bot instance for resolving authenticated download URL
}

export interface InlineButton {
  label: string;
  command: string;
  style: ButtonStyle;
}

export interface ReplyQuote {
  messageId: string;
  senderName: string;
  excerpt: string;
  quoteOnly?: boolean;
  selectedText?: string;
  versionId?: string;
  versionIndex?: number;
  sourceDeleted?: boolean;
}

export type GitDigestStatus = "ok" | "missing" | "too_large" | "unreadable";

export interface GitExecutionFileEntry {
  relPath: string;
  origRelPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  indexOid?: string;
  existsInWorktree: boolean;
  worktreeSize?: number;
  worktreeSha256?: string;
  isBinary?: boolean;
  digestStatus: GitDigestStatus;
  unstagedDiff?: string;
  stagedDiff?: string;
  untrackedPreview?: string;
}

export interface GitExecutionSnapshot {
  isGitRepo: boolean;
  repoRoot: string;
  workDir: string;
  workDirRelPrefix: string;
  branch: string;
  headOid: string | null;
  entries: GitExecutionFileEntry[];
  filteredSensitiveCount: number;
  truncated: boolean;
  error?: string;
  capturedAt: string;
}

export type GitChangeCategory =
  | "added_in_turn"
  | "preexisting_changed"
  | "preexisting_unchanged"
  | "uncertain";

export type GitChangeScope = "worktree" | "staged" | "both" | "none";

export type GitUncertainReason =
  | "branch_changed"
  | "head_changed"
  | "snapshot_failed"
  | "snapshot_truncated"
  | "digest_incomplete"
  | "external_edit";

export interface BuildDiffFileEntry {
  relPath: string;
  origRelPath?: string;
  content: string;
  charCount: number;
  category?: GitChangeCategory;
  changeScope?: GitChangeScope;
  mixedChange?: boolean;
  outOfScope?: boolean;
  uncertainReason?: GitUncertainReason;
  defaultSelectedForReview?: boolean;
  statusCode?: string;
}

export interface BuildDiffSummary {
  branch: string;
  beforeBranch?: string;
  beforeHeadOid?: string | null;
  afterHeadOid?: string | null;
  repoRoot?: string;
  workDir: string;
  kind: "diff" | "status" | "snapshot_v2";
  outcome?: "changes_detected" | "no_net_change" | "head_or_branch_changed" | "uncertain";
  uncertainReasons?: GitUncertainReason[];
  outOfScopeCount?: number;
  turnInterrupted?: boolean;
  files: BuildDiffFileEntry[];
  totalChars: number;
  filteredSensitiveCount: number;
  capturedAt: string;
}

export type SyncField = Exclude<keyof NonNullable<SyncOpRecord["patch"]>, "updatedAt">;

export interface ReplyVersion {
  versionId: string;
  botId?: string;
  botHandle?: string;
  senderName: string;
  senderAvatar?: string;
  senderColor?: string;
  text: string;
  reasoning?: string;
  usage?: ApiChatUsage;
  durationMs?: number;
  modelName?: string;
  buildDiffSummary?: BuildDiffSummary;
  createdAt: string;
}

export interface TurnAdoptionRecord {
  turnKey: string;
  action: "adopt" | "undo";
  adoptedMessageId: string;
  adoptedVersionId: string;
  autoExcludedIds: string[];
  updatedAt: string;
  opId: string;
}

export interface ChatMessage {
  syncFieldVersions?: Partial<Record<SyncField, { at: string; opId: string }>>;
  apiRecipients?: string[];
  apiRecipientHandles?: string[];
  kind?: "message" | "context_divider";
  id: string;
  chatId: string;
  botId?: string;
  botHandle?: string;
  seqId?: number;
  senderType: "user" | "bot" | "system";
  senderName: string;
  senderAvatar?: string;
  senderColor?: string;
  text: string;
  reasoning?: string;
  usage?: ApiChatUsage;
  durationMs?: number;
  modelName?: string;
  triggerMessageId?: string;
  /** Explicit switch-bot approval, scoped to this reply and its trigger. */
  regenerateRecipientId?: string;
  replyTo?: ReplyQuote;
  buttons?: InlineButton[][];
  attachments?: AttachmentMeta[];
  reactions?: Array<{ emoji: string; botId: string }>;
  excludeFromContext?: boolean;
  manualExcludeFromContext?: boolean;
  replyVersions?: ReplyVersion[];
  activeVersionId?: string;
  activeVersionUpdatedAt?: string;
  activeVersionOpId?: string;
  adoptionRecord?: TurnAdoptionRecord;
  summary?: string;
  summaryMode?: "meeting_report" | "compact";
  summarySourceIds?: string[];
  summaryEdited?: boolean;
  useAsContextAnchor?: boolean;
  compactedCount?: number;
  compactedByBotId?: string;
  compactedAt?: string;
  pinned?: boolean;
  buildDiffSummary?: BuildDiffSummary;
  parseDegraded?: boolean;
  parseDegradedReason?: string;
  createdAt: string;
  updatedAt?: string;
  deletedAt?: string | null;
}

export interface ActiveProgress {
  source: "local" | "api" | "queue";
  progressId: string;
  chatId: string;
  botId: string;
  displayName: string;
  text: string;
  streamingText?: string;
  streamingReasoning?: string;
  startedAt: number;
  updatedAt: number;
  cancelPhase: CancelPhase;
}

export interface ProjectWriteLock {
  project_id: string;
  project_name?: string;
  requirement_id: string;
  requirement_title: string;
  acquired_at: string;
  lease_id?: string;
  write_paths?: string[];
  conflict_kind?: "same_project" | "overlapping_physical_scope" | "unverifiable_physical_scope" | string;
  conflict_path?: string;
}

export interface SearchHit {
  id: string;
  chat_id: string;
  sender_name: string;
  text: string;
  created_at: string;
  bot_id?: string;
  is_report?: boolean;
  pinned?: boolean;
}

export interface MessageCursor {
  createdAt: string;
  id: string;
}

export type MessagePageMode = "latest" | "before" | "after" | "earliest";

export interface ChatOutlineNode {
  id: string;
  chatId: string;
  senderType: ChatMessage["senderType"];
  senderName: string;
  botId: string;
  kind: "message" | "context_divider";
  pinned: boolean;
  useAsContextAnchor: boolean;
  excludeFromContext: boolean;
  snippet: string;
  createdAt: string;
}

export interface ReadingReturnPosition {
  chatId: string;
  anchorMessageId: string | null;
  anchorOffsetPx?: number;
  anchorCreatedAt?: string;
  fallbackMessageIds?: string[];
  scrollTop: number;
  aiFilterBotIds: string[];
  aiFilterIncludeUser: boolean;
  aiFilterOnlyReports: boolean;
  compareViewActive?: boolean;
}

export interface PendingLocateViewSwitch {
  chatId: string;
  messageId: string;
  hiddenByFilter: boolean;
  hiddenByCompareView: boolean;
  onConfirm: () => Promise<void>;
  onCancel?: () => void;
}

export interface TurnBotExclusionState {
  excludeProjectBg?: boolean;
  excludeAnchorReport?: boolean;
  /** P-03 / R-16: Scoped to THIS turn and THIS recipient Bot only when retaining an unverified/edited report. */
  confirmedRetainReportIds?: string[];
  excludeReplyQuote?: boolean;
  excludedMessageIds?: string[];
  excludedAttachmentIds?: string[];
  excludedSkillNames?: string[];
  excludedMemoryIds?: string[];
  presetMode?: "default" | "only_current" | "exclude_peers";
}

export interface ChatExportTopicManifest {
  chatId: string;
  expectedCount: number;
  expectedIds: string[];
  oldestCursor: MessageCursor | null;
  newestCursor: MessageCursor | null;
}

export interface ExportSnapshotManifest {
  snapshotId: string;
  createdAt: string;
  topics: ChatExportTopicManifest[];
}

export interface ExportDegradedItem {
  chatId: string;
  topicTitle?: string;
  messageId: string;
  reason: string;
}

export interface ExportIntegritySummary {
  status: "complete" | "partial";
  complete: boolean;
  expectedTopics: number;
  exportedTopics: number;
  emptyTopics: number;
  expectedMessages: number;
  normalCount: number;
  degradedCount: number;
  failedCount: number;
  skippedCount: number;
  activelyExcludedCount: number;
  degradedItems: ExportDegradedItem[];
}

export type ActiveChatTarget =
  | { kind: "dm"; botId: string; chatId: string }
  | { kind: "requirement"; groupId: string; projectId: string; requirementId: string; chatId: string };

export interface DiscoveredAiProject {
  name: string;
  work_dir: string;
  icon: string;
  sources: string[];
  stack_tags: string[];
  suggested_background: string;
}

export interface PersistedChatDraft {
  chatId: string;
  text: string;
  projectFiles: ProjectFileEntry[];
  skillNames: string[];
  selectedMemoryIds?: string[];
  transientLocalFileNames: string[];
  replyTo?: ReplyQuote | null;
  overridePeerPolicy?: PeerReplyContextPolicy | null;
  selectedGroupBotIds?: string[];
  updatedAt: string;
}

export interface SystemFontInfo {
  family: string;
  localizedName?: string;
}

export interface PersistedWorkbenchState {
  locale?: UiLocale;
  themeMode?: ThemeMode;
  colorPalette?: ColorPalette;
  buttonStyle?: UiButtonStyle;
  uiZoomMode?: UiZoomMode;
  uiZoomScale?: number;
  desktopNotifications?: boolean;
  autoCheckUpdates?: boolean;
  externalSendAckBotIds?: string[];
  skipLocalWriteConfirm?: boolean;
  skipCrossBotQuoteConfirm?: boolean;
  chatSystemPrompts?: Record<string, string>;
  includeProjectBgByChat?: Record<string, boolean>;
  shareGroupContextByChat?: Record<string, boolean>;
  compareViewByChat?: Record<string, boolean>;
  multiBotDispatchMode?: MultiBotDispatchMode;
  dmGroupFolded?: boolean;
  groupFolded?: boolean;
  groupFoldedById?: Record<string, boolean>;
  messageFontSize?: number;
  messageFontFamily?: string;
  closeToTray?: boolean;
  preventSleep?: boolean;
  globalShortcut?: string;
  customShortcuts?: Record<string, string>;
  aiTimeoutMinutes?: number;
  onboardingCompleted?: boolean;
  customPromptPresets?: CustomPromptPreset[];
  quickSnippets?: QuickSnippet[];
  projectModelOverrides?: Record<string, Record<string, string>>;
  topicModelOverrides?: Record<string, Record<string, string>>;
  projectModelOverrideMeta?: Record<string, Record<string, ModelOverrideSyncMeta>>;
  topicModelOverrideMeta?: Record<string, Record<string, ModelOverrideSyncMeta>>;
  topicReasoningOverrides?: Record<string, Record<string, ReasoningEffort>>;
  peerReplyContextPolicy?: PeerReplyContextPolicy;
  peerReplyPolicyByChat?: Record<string, PeerReplyContextPolicy>;
  contextBudgetPreset?: ContextBudgetPreset;
  usageUnitPrices?: Record<string, UsageUnitPrice>;
  syncConfig?: SyncConfig;
  pendingSyncOps?: SyncOpRecord[]; // Legacy, ownership unknown
  syncOutboxes?: Record<string, SyncOpRecord[]>;
  deferredSyncPatches?: Record<string, SyncOpRecord[]>;
  quarantinedSyncEventsBySpace?: Record<string, QuarantinedSyncEvent[]>;
  chatDraftsByChat?: Record<string, PersistedChatDraft>;
  localProjectPaths?: Record<string, LocalProjectPathBinding>;
  deletedProjectTombstones?: Record<string, string>;
  deletedRequirementTombstones?: Record<string, string>;
  deletedMessageTombstones?: Record<string, string>;
  deletedMemoryTombstones?: Record<string, string>;
  turnAdoptionsByChat?: Record<string, Record<string, TurnAdoptionRecord>>;
  projectMemories?: ProjectMemoryItem[];
  peerReviewsByMessageId?: Record<string, PeerReviewSessionRecord>;
  engineProviders?: EngineProviderConfig[];
  bots: BotConfig[];
  group: DefaultGroupConfig;
  groups?: DefaultGroupConfig[];
  projects: ProjectItem[];
  requirements: RequirementItem[];
  unreadByChat: Record<string, number>;
  activeTarget: ActiveChatTarget | null;
}

export interface ProjectExportTopicSettings {
  systemPrompt?: string;
  includeProjectBg?: boolean;
  shareGroupContext?: boolean;
  modelOverrides?: Record<string, string>;
}

export interface ProjectExportTopicEntry {
  topic: RequirementItem;
  messageCount: number;
  messages: ChatMessage[];
  settings?: ProjectExportTopicSettings;
}

export interface ProjectExportBundle {
  schema: "moonstone.project_export.v1" | "mayflower.project_export.v1";
  exportedAt: string;
  project: ProjectItem;
  topicCount: number;
  totalMessages: number;
  topics: ProjectExportTopicEntry[];
}

export interface ProjectExportSettings {
  projectModelOverrides?: Record<string, string>;
}

export interface ProjectExportBundleV2 {
  schema: "moonstone.project_export.v2" | "mayflower.project_export.v2";
  exportedAt: string;
  exportStatus?: "complete" | "partial";
  exportIntegrity?: ExportIntegritySummary;
  project: ProjectItem;
  projectMemories?: ProjectMemoryItem[];
  peerReviewsByMessageId?: Record<string, PeerReviewSessionRecord>;
  settings: ProjectExportSettings;
  topicCount: number;
  totalMessages: number;
  topics: ProjectExportTopicEntry[];
}

export interface TopicExportBundle {
  schema: "moonstone.topic_export.v1" | "mayflower.topic_export.v1";
  exportedAt: string;
  exportStatus?: "complete" | "partial";
  exportIntegrity?: ExportIntegritySummary;
  topic: RequirementItem;
  messageCount: number;
  messages: ChatMessage[];
  peerReviewsByMessageId?: Record<string, PeerReviewSessionRecord>;
}

export interface DesktopEventEnvelope {
  seq_id: number;
  chat_id?: string;
  type: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface BotMetaResponse {
  protocol: string;
  agent_id: string;
  display_name: string;
  bot_handle: string;
  engine: string;
  version: string;
  group_bus_enabled: boolean;
  latest_seq: number;
}

export interface McpSourceEntry {
  id: string;
  label: string;
  path: string;
  format: "auto" | "json" | "toml";
  enabled: boolean;
}

export interface ExtensionsConfig {
  skillsDirs: string[];
  mcpConfigPath: string;
  mcpSources?: McpSourceEntry[];
  disabledSkills: string[];
  disabledMcpServers: string[];
  autoInjectSkillIndex: boolean;
  enableApiMcpTools: boolean;
  includeProjectSkills: boolean;
  agentsMdEnabled?: boolean;
  agentsMdPath?: string;
  includeProjectAgentsMd?: boolean;
}

export interface AgentsMdEntry {
  scope: "global" | "project";
  path: string;
  resolvedPath: string;
  exists: boolean;
  charCount: number;
  truncated: boolean;
  content: string;
}

export interface AgentsMdBundle {
  enabled: boolean;
  global: AgentsMdEntry | null;
  project: AgentsMdEntry | null;
  combinedContent: string;
}

export interface DetectedExtensionPathItem {
  label: string;
  path: string;
  resolvedPath: string;
  exists: boolean;
  kind: "skills_dir" | "mcp_file" | "agents_md_file";
  sourceId?: string | null;
  format?: "auto" | "json" | "toml" | "md" | null;
}

export interface DetectedExtensionPaths {
  configPath: string;
  configExists: boolean;
  items: DetectedExtensionPathItem[];
}

export interface SkillSummary {
  name: string;
  description: string;
  scope: "project" | "global";
  sourceDir: string;
  skillDir: string;
  enabled: boolean;
}

export interface SkillContent {
  name: string;
  description: string;
  scope: "project" | "global";
  content: string;
  truncated: boolean;
}

export interface McpServerSummary {
  key: string;
  sourceId: string;
  sourceLabel: string;
  sourcePath: string;
  name: string;
  transport: "stdio" | "http";
  commandPreview?: string | null;
  urlPreview?: string | null;
  envKeyNames: string[];
  headerKeyNames: string[];
  enabled: boolean;
  configDisabled: boolean;
  configError?: string | null;
  conflict: boolean;
  effectiveToolPrefix: string;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpProbeResult {
  ok: boolean;
  serverKey?: string;
  serverName: string;
  transport: string;
  tools: McpToolInfo[];
  latencyMs: number;
  error?: string | null;
}

// SAFE-01: Manual Backup, Storage Capacity Footprint & Isolated Restored Copies
export interface PhysicalStorageFiles {
  dbMainBytes: number | null;
  dbWalBytes: number | null;
  dbShmBytes: number | null;
  dbTotalBytes: number | null;
  usageLedgerBytes: number | null;
  restoredCopiesBytes: number | null;
  restoredCopiesCount: number;
  totalPhysicalBytes: number | null;
}

export interface LogicalStorageBreakdown {
  workbenchConfigBytes: number;
  chatMessagesBytes: number;
  replyVersionsBytes: number;
  attachmentsBytes: number;
  gitSummariesBytes: number;
  syncJournalBytes: number;
  totalLogicalBytes: number;
  projectCount: number;
  topicCount: number;
  messageCount: number;
  versionCount: number;
  attachmentCount: number;
  inlineAttachmentCount: number;
  metadataOnlyAttachmentCount: number;
  reportCount: number;
  pinnedCount: number;
  syncPendingOpCount: number;
}

export interface StorageFootprintSummary {
  isIsolatedCopy: boolean;
  activeCopyId: string | null;
  physical: PhysicalStorageFiles;
  logical: LogicalStorageBreakdown;
  inspectedAt: string;
}

export interface BackupScopeManifest {
  included: string[];
  notApplicable: string[];
  excluded: string[];
}

export interface BackupAttachmentStats {
  totalCount: number;
  inlineDataCount: number;
  metadataOnlyCount: number;
  strippedExternalUrlCount: number;
}

export interface BackupManifestV1 {
  formatVersion: string;
  minReaderVersion: string;
  appVersion: string;
  createdAt: string;
  backupStatus: "complete" | "partial" | string;
  contentSha256: string;
  includesUsageLedger: boolean;
  projectCount: number;
  groupCount: number;
  topicCount: number;
  messageCount: number;
  replyVersionCount: number;
  reportCount: number;
  pinnedCount: number;
  modelCount: number;
  degradedMessageCount: number;
  usageLedgerRecordCount: number;
  attachments: BackupAttachmentStats;
  scope: BackupScopeManifest;
}

export interface BackupCreateResult {
  filePath: string;
  fileSizeBytes: number;
  manifest: BackupManifestV1;
}

export interface BackupDiffMetric {
  current: number;
  backup: number;
  delta: number;
  commonCount?: number;
  onlyInBackupCount?: number;
  onlyInCurrentCount?: number;
}

export interface BackupWorkspaceDiff {
  projects: BackupDiffMetric;
  topics: BackupDiffMetric;
  messages: BackupDiffMetric;
  replyVersions: BackupDiffMetric;
  reports: BackupDiffMetric;
  pinnedMessages: BackupDiffMetric;
  models: BackupDiffMetric;
}

export interface BackupInspectionResult {
  filePath: string;
  fileName: string;
  fileSizeBytes: number;
  canRestore: boolean;
  errorCode?: string | null;
  errorMessage?: string | null;
  sqliteQuickCheckOk: boolean;
  formatCompatible: boolean;
  checksumVerified: boolean;
  brokenLinkCount: number;
  brokenLinks: string[];
  manifest: BackupManifestV1 | null;
  diff: BackupWorkspaceDiff | null;
}

export interface RestoredCopySummary {
  copyId: string;
  label: string;
  sourceBackupFileName: string;
  sourceBackupCreatedAt: string;
  restoredAt: string;
  backupStatus: "complete" | "partial" | string;
  projectCount: number;
  topicCount: number;
  messageCount: number;
  includesUsageLedger: boolean;
  contentSha256: string;
  diskBytes: number;
}

export interface ActiveWorkspaceCopyInfo {
  isIsolatedCopy: boolean;
  copy: RestoredCopySummary | null;
}

export interface SyncRebindConflictSummary {
  targetSyncDir: string;
  pendingPatch: Partial<SyncConfig>;
  isIsolatedCopy: boolean;
  localProjectCount: number;
  localTopicCount: number;
  remoteDeviceCount: number;
  remoteProjectCount: number;
  remoteTopicCount: number;
  remoteOpCount: number;
  e2eeRequired?: boolean;
  hasUnreadableRemote?: boolean;
}

export type PeerReviewCriteriaKind =
  | "comprehensive"
  | "correctness"
  | "security"
  | "performance"
  | "ux"
  | "custom";

export interface PeerReviewSolutionRef {
  label: string;
  messageId: string;
  versionId: string;
  versionIndex: number;
  authorBotId: string;
  authorName: string;
  authorAvatar?: string;
  authorColor?: string;
  provider?: string;
  modelLabel?: string;
  originalChars: number;
  sentChars: number;
  excerptRange?: { start: number; end: number };
  scopedExcludedOverride?: boolean;
  selfIdHints?: string[];
}

export type PeerReviewCritiqueStatus = "pending" | "completed" | "failed" | "timeout";

export interface PeerReviewCritiqueRecord {
  slotLabel: string;
  reviewerBotId: string;
  reviewerName: string;
  reviewerAvatar?: string;
  modelLabel?: string;
  assignedLabels: string[];
  excludedOwnLabels: string[];
  status: PeerReviewCritiqueStatus;
  text: string;
  reasoning?: string;
  error?: string;
  durationMs?: number;
  usage?: ApiChatUsage;
  completedAt?: string;
}

export type PeerReviewVerdictStatus =
  | "pending_confirm"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";

export interface PeerReviewVerdictRecord {
  judgeBotId: string;
  judgeName: string;
  judgeAvatar?: string;
  modelLabel?: string;
  status: PeerReviewVerdictStatus;
  text: string;
  reasoning?: string;
  recommendedLabel?: string | null;
  absentSlots: string[];
  error?: string;
  durationMs?: number;
  usage?: ApiChatUsage;
  completedAt?: string;
}

export interface PeerReviewSessionRecord {
  reviewId: string;
  reviewMessageId: string;
  chatId: string;
  triggerMessageId?: string;
  triggerQuestionExcerpt?: string;
  criteria: PeerReviewCriteriaKind;
  customCriteriaText?: string;
  shuffled: boolean;
  shareGroupContextWasOff: boolean;
  hadScopedExcludedInput: boolean;
  solutions: PeerReviewSolutionRef[];
  critiques: PeerReviewCritiqueRecord[];
  verdict: PeerReviewVerdictRecord | null;
  createdAt: string;
  updatedAt: string;
}

// DOC-01: Local PDF / DOCX Text Extraction, Verified Excerpt Staging & Non-Truncating Budget Guards
export type DocExtractStatus =
  | "ok"
  | "encrypted"
  | "corrupted"
  | "scanned_or_empty"
  | "file_too_large"
  | "parse_timeout"
  | "unsupported_format";

export type ExtractedDocKind = "pdf" | "docx" | "unknown";

export interface DocExtractedPage {
  pageNumber: number;
  text: string;
  charCount: number;
  hasImages: boolean;
  isEmpty: boolean;
}

export interface DocExtractedSection {
  index: number;
  title: string;
  level: number;
  text: string;
  charCount: number;
  startChar: number;
  endChar: number;
}

export interface ExtractedDocumentResult {
  status: DocExtractStatus;
  docKind: ExtractedDocKind;
  fileName: string;
  fileSizeBytes: number;
  /** Reliable page count ONLY when deterministically known (null for DOCX or broken PDF; never guessed). */
  totalPages: number | null;
  parsedPageCount: number;
  catalogTruncated: boolean;
  pages: DocExtractedPage[];
  emptyPageNumbers: number[];
  sections: DocExtractedSection[];
  fullText: string;
  totalChars: number;
  parseDurationMs: number;
  errorDetail?: string | null;
}

export interface DocSelectionInput {
  pdfMode?: "page_range" | "page_list";
  startPage?: number;
  endPage?: number;
  selectedPages?: number[];
  docxMode?: "sections" | "char_range";
  selectedSectionIndices?: number[];
  startChar?: number;
  endChar?: number;
}

export interface ConfirmedExtractedDoc {
  id: string;
  fileName: string;
  docKind: "pdf" | "docx";
  fileSizeBytes: number;
  totalPages: number | null;
  rangeLabel: string;
  omittedSummary?: string;
  missingPagesInSelection: number[];
  catalogTruncated: boolean;
  extractedText: string;
  charCount: number;
  estimatedTokens: number;
  selection: DocSelectionInput;
  sourceResult?: ExtractedDocumentResult;
  confirmedAt: string;
}

// TASK-01 ~ TASK-03: Active Tasks Drawer, Shared Single-Use Approvals & Write Execution Recovery
export type WriteTaskPhase =
  | "prepared"
  | "dispatching"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "unknown"
  | "aborted_pre_dispatch";

export interface WriteTaskRecord {
  attemptId: string;
  taskId: string;
  attemptSeq: number;
  projectId: string;
  projectName: string;
  chatId: string;
  requirementId: string;
  requirementTitle: string;
  botId: string;
  botName: string;
  provider: string;
  stepId: string;
  stepLabel: string;
  rwMode: "write" | "read" | string;
  phase: WriteTaskPhase;
  leaseId: string;
  workDir: string;
  writeDirs: string[];
  requestId: string;
  pid: number | null;
  processStartedAt: string | null;
  lastEvidence: string;
  terminalRecordedAt: string | null;
  startedAt: string;
  updatedAt: string;
}

export interface PrepareWriteTaskInput {
  attemptId: string;
  taskId: string;
  attemptSeq?: number;
  projectId: string;
  projectName?: string;
  chatId: string;
  requirementId: string;
  requirementTitle?: string;
  botId: string;
  botName?: string;
  provider?: string;
  stepId?: string;
  stepLabel?: string;
  workDir: string;
  writeDirs: string[];
}

export interface FinalizeWriteAttemptOutcome {
  applied: boolean;
  record: WriteTaskRecord;
}

export interface UnverifiedWriteInspection {
  attemptId: string;
  phase: WriteTaskPhase | string;
  pidStatus:
    | "not_recorded"
    | "pid_present_identity_unverified"
    | "pid_not_running"
    | "probe_unavailable"
    | string;
  workDirExists: boolean;
  gitBranch: string | null;
  gitChangedFiles: string[];
  gitFilteredSensitiveCount: number;
  inspectedAt: string;
}

export type UnverifiedWriteResolution =
  | "mark_failed_and_unlock"
  | "mark_cancelled_and_unlock";

export type SharedApprovalKind =
  | "external_send"
  | "writable_build"
  | "cross_model_forward"
  | "peer_review_stage1"
  | "peer_review_stage2"
  | "channel_permission_block";

export interface SharedApprovalTargetModel {
  botId: string;
  name: string;
  avatar?: string;
  provider?: string;
  rwMode: "read" | "write";
}

export interface SharedApprovalItem {
  approvalId: string;
  kind: SharedApprovalKind;
  taskId: string;
  chatId: string;
  projectId?: string;
  projectName?: string;
  topicTitle: string;
  stepLabel: string;
  targetModels: SharedApprovalTargetModel[];
  inputScopeSummary: string;
  writeDirs: string[];
  impactNote: string;
  canRememberBasicSend?: boolean;
  canSkipWriteConfirm?: boolean;
  canSkipCrossQuoteConfirm?: boolean;
  createdAt: string;
}

export type WorkbenchTaskKind =
  | "unverified_write"
  | "pending_approval"
  | "writable_execution"
  | "multi_model_turn"
  | "background_task";

export type WorkbenchTaskStatus =
  | "unknown"
  | "pending_approval"
  | "running"
  | "queued"
  | "partial_failed"
  | "failed";

export interface WorkbenchTaskSubstep {
  id: string;
  label: string;
  executorName: string;
  rwMode: "read" | "write";
  status: "running" | "queued" | "completed" | "failed" | "cancelled" | "unknown";
  detail?: string;
}

export interface WorkbenchTaskItem {
  taskId: string;
  kind: WorkbenchTaskKind;
  status: WorkbenchTaskStatus;
  chatId: string;
  projectId?: string;
  projectName: string;
  requirementId?: string;
  topicTitle: string;
  stepLabel: string;
  executors: Array<{
    botId?: string;
    name: string;
    rwMode: "read" | "write";
  }>;
  rwMode: "read" | "write";
  progressCurrent: number;
  progressTotal: number;
  progressText: string;
  preserveOutputHint?: string;
  startedAt: string;
  updatedAt: string;
  attemptId?: string;
  approvalId?: string;
  writeDirs: string[];
  workDir?: string;
  lastEvidence?: string;
  substeps?: WorkbenchTaskSubstep[];
}

export interface WorkbenchTaskBadgeSummary {
  totalCount: number;
  attentionCount: number;
  unverifiedWriteCount: number;
  pendingApprovalCount: number;
  runningCount: number;
}
