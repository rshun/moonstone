import { msgText, nativeError, diagnostic } from "../i18n/messages.ts";
import type {
  ActiveWorkspaceCopyInfo,
  AgentsMdBundle,
  ApiChatChunkEvent,
  ApiChatResult,
  ApiImageInput,
  ApiProfile,
  AppUpdateCheckInfo,
  AppUpdateProgressPayload,
  BackupAttachmentStats,
  BackupCreateResult,
  BackupDiffMetric,
  BackupInspectionResult,
  BackupManifestV1,
  BackupScopeManifest,
  BotUsageRecordInput,
  ChatExportTopicManifest,
  ChatMessage,
  ChatOutlineNode,
  ExportSnapshotManifest,
  ExtractedDocumentResult,
  FinalizeWriteAttemptOutcome,
  LogicalStorageBreakdown,
  MessageCursor,
  PrepareWriteTaskInput,
  RestoredCopySummary,
  StorageFootprintSummary,
  SyncOpRecord,
  CloudSyncCandidate,
  DetectedExtensionPaths,
  DiscoveredAiProject,
  ExtensionsConfig,
  GitContextSnapshot,
  GitExecutionSnapshot,
  LocalModelServiceInfo,
  McpProbeResult,
  McpServerSummary,
  PersistedWorkbenchState,
  ProjectFileContent,
  ProjectFileEntry,
  ProjectWriteLock,
  SearchHit,
  SkillContent,
  SkillSummary,
  SystemFontInfo,
  SyncPullResult,
  UnverifiedWriteInspection,
  UnverifiedWriteResolution,
  UsageLedgerSummary,
  WindowZoomMetrics,
  WriteTaskPhase,
  WriteTaskRecord,
} from "@/types/workbench";
import {
  buildOutlineFromStoredDtos,
  COMPLETE_READ_BATCH_LIMIT,
  createInMemoryExportSnapshot,
  INITIAL_CHAT_WINDOW_LIMIT,
  LOCATE_WINDOW_RADIUS,
  locateInMemoryStoredWindow,
  parseStoredMessageDto,
  parseStoredMessagePage,
  queryInMemoryStoredPage,
  readCompleteChatHistoryWithPager,
  readInMemoryExportSnapshotPage,
  type CompleteChatReadResult,
  type DegradedMessageRecord,
  type InMemoryExportSnapshotHandle,
  type LocateMessageOutcome,
  type ParsedMessagePage,
  type QueryMessagesPageParams,
  type RawStoredLocateWindow,
  type RawStoredMessagePage,
  type StoredMessageDTO,
} from "../services/messageHistory.ts";
import { detectPhysicalWritePathsOverlap } from "../services/channelPermissions.ts";
import { sanitizePrepareWriteTaskInput } from "../services/taskRecovery.ts";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>, isCurrent?: () => boolean): Promise<T> {
  if (isCurrent && !isCurrent()) throw new Error(msgText("requestCanceled"));
  const { invoke } = await import("@tauri-apps/api/core");
  if (isCurrent && !isCurrent()) throw new Error(msgText("requestCanceled"));
  try {
    return await invoke<T>(cmd, args);
  } catch (error) {
    throw nativeError(error, args);
  }
}

const LS_STATE_KEY = "moonstone:workbench_v1";
const LEGACY_LS_STATE_KEY = "mayflower:workbench_v1";

export async function checkApiProfile(profile: ApiProfile): Promise<void> {
  if (!isTauriRuntime()) throw new Error(msgText("directAndAPIBotsRequireMoonstoneDesktop"));
  return tauriInvoke("check_api_profile", { profile });
}

export async function listApiModels(profile: ApiProfile): Promise<string[]> {
  if (!isTauriRuntime()) throw new Error(msgText("fetchingModelsRequiresMoonstoneDesktop"));
  return tauriInvoke<string[]>("list_api_models", { profile });
}

export async function saveApiSecret(secretId: string, secret: string): Promise<void> {
  if (!isTauriRuntime()) throw new Error(msgText("encryptedKeyStorageRequiresMoonstoneDesktop"));
  return tauriInvoke("save_api_secret", { secretId, secret });
}

export async function hasApiSecret(secretId: string): Promise<boolean> {
  if (!isTauriRuntime() || !secretId) return false;
  return tauriInvoke<boolean>("has_api_secret", { secretId });
}

export async function deleteApiSecret(secretId: string): Promise<void> {
  if (!isTauriRuntime() || !secretId) return;
  return tauriInvoke("delete_api_secret", { secretId });
}

type ApiChatTestMockFn = (params: {
  profile: ApiProfile;
  messages: { role: "system" | "user" | "assistant"; content: string; images?: ApiImageInput[] }[];
  requestId: string;
  onChunk?: (chunk: ApiChatChunkEvent) => void;
  workDir?: string;
  enableMcp?: boolean;
  authorizedWriteDirs?: string[];
  pinnedGitSummary?: string | null;
  timeoutMinutes?: number | null;
}) => Promise<ApiChatResult> | ApiChatResult;

let mockApiChatForTests: ApiChatTestMockFn | null = null;

export function setApiChatMockForTests(fn: ApiChatTestMockFn | null): void {
  mockApiChatForTests = fn;
}

export async function requestApiChat(
  profile: ApiProfile,
  messages: { role: "system" | "user" | "assistant"; content: string; images?: ApiImageInput[] }[],
  requestId: string,
  onChunk?: (chunk: ApiChatChunkEvent) => void,
  workDir?: string,
  enableMcp?: boolean,
  isCurrent?: () => boolean,
  authorizedWriteDirs?: string[],
  pinnedGitSummary?: string | null,
  timeoutMinutes?: number,
): Promise<ApiChatResult> {
  const effectiveTimeoutMinutes =
    typeof timeoutMinutes === "number" && Number.isFinite(timeoutMinutes) && timeoutMinutes > 0
      ? Math.round(timeoutMinutes)
      : typeof profile.timeoutMinutes === "number" &&
          Number.isFinite(profile.timeoutMinutes) &&
          profile.timeoutMinutes > 0
        ? Math.round(profile.timeoutMinutes)
        : null;
  if (mockApiChatForTests) {
    if (isCurrent && !isCurrent()) throw new Error(msgText("requestCanceled"));
    return await mockApiChatForTests({
      profile,
      messages,
      requestId,
      onChunk,
      workDir,
      enableMcp,
      authorizedWriteDirs,
      pinnedGitSummary,
      timeoutMinutes: effectiveTimeoutMinutes,
    });
  }
  if (!isTauriRuntime() || !onChunk) {
    return tauriInvoke<ApiChatResult>("api_chat", {
      profile,
      messages,
      requestId,
      workDir: workDir || null,
      authorizedWriteDirs: authorizedWriteDirs ?? null,
      pinnedGitSummary: pinnedGitSummary ?? null,
      enableMcp: Boolean(enableMcp),
      timeoutMinutes: effectiveTimeoutMinutes,
    }, isCurrent);
  }
  const { listen } = await import("@tauri-apps/api/event");
  if (isCurrent && !isCurrent()) throw new Error(msgText("requestCanceled"));
  const unlisten = await listen<ApiChatChunkEvent>("api-chat-chunk", (ev) => {
    if (ev.payload?.requestId === requestId) {
      if (isCurrent && !isCurrent()) return;
      onChunk(ev.payload);
    }
  });
  try {
    if (isCurrent && !isCurrent()) throw new Error(msgText("requestCanceled"));
    return await tauriInvoke<ApiChatResult>("api_chat", {
      profile,
      messages,
      requestId,
      workDir: workDir || null,
      authorizedWriteDirs: authorizedWriteDirs ?? null,
      pinnedGitSummary: pinnedGitSummary ?? null,
      enableMcp: Boolean(enableMcp),
      timeoutMinutes: effectiveTimeoutMinutes,
    }, isCurrent);
  } finally {
    unlisten();
  }
}

export function defaultExtensionsConfig(): ExtensionsConfig {
  return {
    skillsDirs: ["~/.gemini/config/skills", "~/.agents/skills", "~/.moonstone/skills"],
    mcpConfigPath: "~/.moonstone/mcp_config.json",
    mcpSources: [
      {
        id: "moonstone",
        label: msgText("moonstoneDefault"),
        path: "~/.moonstone/mcp_config.json",
        format: "json",
        enabled: true,
      },
    ],
    disabledSkills: [],
    disabledMcpServers: [],
    autoInjectSkillIndex: true,
    enableApiMcpTools: true,
    includeProjectSkills: true,
    agentsMdEnabled: true,
    agentsMdPath: "",
    includeProjectAgentsMd: true,
  };
}

export async function getExtensionsConfigNative(): Promise<ExtensionsConfig> {
  if (!isTauriRuntime()) return defaultExtensionsConfig();
  return tauriInvoke<ExtensionsConfig>("get_extensions_config");
}

export async function saveExtensionsConfigNative(
  config: ExtensionsConfig,
): Promise<ExtensionsConfig> {
  if (!isTauriRuntime()) return config;
  return tauriInvoke<ExtensionsConfig>("save_extensions_config", { config });
}

export async function detectCommonExtensionPathsNative(): Promise<DetectedExtensionPaths> {
  if (!isTauriRuntime()) {
    return { configPath: "~/.moonstone/extensions.json", configExists: false, items: [] };
  }
  return tauriInvoke<DetectedExtensionPaths>("detect_common_extension_paths");
}

export async function listSkillsNative(workDir?: string): Promise<SkillSummary[]> {
  if (!isTauriRuntime()) return [];
  return tauriInvoke<SkillSummary[]>("list_skills", { workDir: workDir?.trim() || null });
}

export async function readSkillNative(name: string, workDir?: string): Promise<SkillContent> {
  if (mockSkillsForTests && name in mockSkillsForTests) {
    return { ...mockSkillsForTests[name] };
  }
  if (!isTauriRuntime()) {
    throw new Error(msgText("readingSkillsRequiresMoonstoneDesktop"));
  }
  return tauriInvoke<SkillContent>("read_skill", {
    name,
    workDir: workDir?.trim() || null,
  });
}

export async function listMcpServersNative(): Promise<McpServerSummary[]> {
  if (!isTauriRuntime()) return [];
  return tauriInvoke<McpServerSummary[]>("list_mcp_servers");
}

export async function probeMcpServerNative(serverName: string): Promise<McpProbeResult> {
  if (!isTauriRuntime()) {
    throw new Error(msgText("mcpDesktopRequired"));
  }
  const result = await tauriInvoke<McpProbeResult>("probe_mcp_server", { serverName });
  if (result.error) result.error = diagnostic(result.error);
  return result;
}

export async function openExtensionPathNative(
  targetKind: "extensions_config" | "mcp_config" | "skills_dir" | "agents_md",
  pathOverride?: string,
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error(msgText("theBrowserPreviewCannotOpenLocalFolders"));
  }
  return tauriInvoke<string>("open_extension_path", {
    targetKind,
    pathOverride: pathOverride?.trim() || null,
  });
}

export async function readAgentsMdNative(workDir?: string): Promise<AgentsMdBundle> {
  if (!isTauriRuntime()) {
    return {
      enabled: false,
      global: null,
      project: null,
      combinedContent: "",
    };
  }
  return tauriInvoke<AgentsMdBundle>("read_agents_md", {
    workDir: workDir?.trim() || null,
  });
}

export async function pickAgentsMdFileNative(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    directory: false,
    multiple: false,
    title: "Select AGENTS.md",
    filters: [{ name: "Markdown", extensions: ["md", "txt"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickMcpConfigFileNative(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    directory: false,
    multiple: false,
    title: msgText("selectMCPConfigurationJSONTOML"),
    filters: [{ name: msgText("mcpConfigFilter"), extensions: ["json", "toml"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickJsonFileNative(): Promise<string | null> {
  return pickMcpConfigFileNative();
}

export async function listProjectFilesNative(
  workDir: string,
  query = "",
  limit = 40,
): Promise<ProjectFileEntry[]> {
  if (!isTauriRuntime() || !workDir.trim()) return [];
  return tauriInvoke<ProjectFileEntry[]>("list_project_files", {
    workDir,
    query: query.trim() || null,
    limit,
  });
}

export async function readProjectFileNative(
  workDir: string,
  relPath: string,
): Promise<ProjectFileContent> {
  const mockKey = `${workDir.trim()}::${relPath.trim()}`;
  if (mockProjectFilesForTests) {
    if (mockKey in mockProjectFilesForTests) {
      return { ...mockProjectFilesForTests[mockKey] };
    }
    if (relPath.trim() in mockProjectFilesForTests) {
      return { ...mockProjectFilesForTests[relPath.trim()] };
    }
  }
  if (!isTauriRuntime()) {
    throw new Error(msgText("readingProjectFilesRequiresMoonstoneDesktop"));
  }
  return tauriInvoke<ProjectFileContent>("read_project_file", { workDir, relPath });
}

export async function getGitBranchNative(workDir: string): Promise<string | null> {
  if (!isTauriRuntime() || !workDir.trim()) {
    return null;
  }
  try {
    const branch = await tauriInvoke<string | null>("get_git_branch", { workDir: workDir.trim() });
    return typeof branch === "string" && branch.trim() ? branch.trim() : null;
  } catch {
    return null;
  }
}

export async function captureGitExecutionSnapshotNative(
  workDir: string,
  includeDiffs = false,
): Promise<GitExecutionSnapshot | null> {
  if (!isTauriRuntime() || !workDir.trim()) {
    return null;
  }
  try {
    return await tauriInvoke<GitExecutionSnapshot>("capture_git_execution_snapshot", {
      workDir: workDir.trim(),
      includeDiffs,
    });
  } catch (err) {
    return {
      isGitRepo: true,
      repoRoot: workDir.trim(),
      workDir: workDir.trim(),
      workDirRelPrefix: "",
      branch: "HEAD",
      headOid: null,
      entries: [],
      filteredSensitiveCount: 0,
      truncated: false,
      error: err instanceof Error ? err.message : String(err),
      capturedAt: new Date().toISOString(),
    };
  }
}

let mockReadonlyGitSummaryForTests: Record<string, string | null> | null = null;
let mockSkillsForTests: Record<string, SkillContent> | null = null;
let mockProjectFilesForTests: Record<string, ProjectFileContent> | null = null;

export function setNativePreviewMocksForTests(mocks: {
  gitHeadSummaries?: Record<string, string | null> | null;
  skills?: Record<string, SkillContent> | null;
  projectFiles?: Record<string, ProjectFileContent> | null;
} | null): void {
  if (!mocks) {
    mockReadonlyGitSummaryForTests = null;
    mockSkillsForTests = null;
    mockProjectFilesForTests = null;
    return;
  }
  mockReadonlyGitSummaryForTests = mocks.gitHeadSummaries ?? null;
  mockSkillsForTests = mocks.skills ?? null;
  mockProjectFilesForTests = mocks.projectFiles ?? null;
}

export async function getReadonlyGitHeadSummaryNative(workDir: string): Promise<string | null> {
  const clean = (workDir || "").trim();
  if (!clean) return null;
  if (mockReadonlyGitSummaryForTests && clean in mockReadonlyGitSummaryForTests) {
    return mockReadonlyGitSummaryForTests[clean] ?? null;
  }
  if (!isTauriRuntime()) return null;
  try {
    const res = await tauriInvoke<string | null>("get_readonly_git_head_summary", {
      workDir: clean,
    });
    return typeof res === "string" && res.length > 0 ? res : null;
  } catch {
    return null;
  }
}

export async function getGitContextNative(
  workDir: string,
  kind: "status" | "diff" | "diff_staged" | "log",
  logLimit = 10,
): Promise<GitContextSnapshot> {
  if (!isTauriRuntime()) {
    throw new Error(msgText("gitContextRequiresMoonstoneDesktop"));
  }
  return tauriInvoke<GitContextSnapshot>("get_git_context", {
    workDir,
    kind,
    logLimit,
  });
}

export async function getUsageLedgerSummaryNative(rangeDays?: number): Promise<UsageLedgerSummary> {
  if (!isTauriRuntime()) {
    return {
      totals: {
        requests: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      },
      byDay: [],
      byModel: [],
      byChannel: [],
      recordCount: 0,
      skippedLines: 0,
      earliestEndedAt: null,
      latestEndedAt: null,
    };
  }
  return tauriInvoke<UsageLedgerSummary>("get_usage_ledger_summary", {
    rangeDays: rangeDays ?? null,
  });
}

export async function cancelApiChat(requestId: string): Promise<void> {
  return tauriInvoke("cancel_api_chat", { requestId });
}

export async function getWindowZoomMetrics(): Promise<WindowZoomMetrics> {
  if (isTauriRuntime()) {
    return tauriInvoke<WindowZoomMetrics>("get_window_zoom_metrics");
  }
  const availW = typeof window !== "undefined" ? window.screen?.availWidth || 0 : 0;
  const outerW = typeof window !== "undefined" ? window.outerWidth || window.innerWidth || 1280 : 1280;
  return {
    maximized: availW > 0 && outerW >= availW - 16,
    logicalWidth: outerW,
  };
}

export async function setWebviewZoomNative(scale: number): Promise<number> {
  const clamped = Math.min(1.5, Math.max(0.85, Number.isFinite(scale) ? scale : 1.0));
  if (isTauriRuntime()) {
    return tauriInvoke<number>("set_webview_zoom", { scale: clamped });
  }
  if (typeof document !== "undefined") {
    (document.documentElement.style as CSSStyleDeclaration & { zoom?: string }).zoom = String(clamped);
  }
  return clamped;
}

export async function setWindowTitleNative(title: string): Promise<void> {
  const clean = (title || "").trim();
  if (!clean) return;
  if (typeof document !== "undefined") {
    document.title = clean;
  }
  if (isTauriRuntime()) {
    try {
      await tauriInvoke<void>("set_window_title", { title: clean });
    } catch {
      // Ignore window title errors on unsupported shells
    }
  }
}

export async function listenWindowMetricsChanged(onChange: () => void): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen("window-metrics-changed", () => {
    onChange();
  });
}
const LS_MSGS_PREFIX = "moonstone:msgs:";
const LEGACY_LS_MSGS_PREFIX = "mayflower:msgs:";
const LS_CURSOR_PREFIX = "moonstone:cursor:";
const LEGACY_LS_CURSOR_PREFIX = "mayflower:cursor:";
interface BrowserLockEntry {
  lock: ProjectWriteLock;
  leases: Set<string>;
}
let nextBrowserLeaseSeq = 1;
const browserLocks = new Map<string, BrowserLockEntry>();

let memoryStateJson: string | null = null;
const memoryJournal = new Map<string, string>();
const memoryMessageRowsByChat = new Map<string, StoredMessageDTO[]>();
const memoryExportSnapshots = new Map<string, InMemoryExportSnapshotHandle>();
const memoryExportedArtifacts: Array<{
  kind: "json" | "markdown";
  fileName: string;
  content: string;
}> = [];
let browserPathAliasMapForTests: Record<string, string> | undefined;

function hasBrowserLocalStorage(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage !== null;
  } catch {
    return false;
  }
}

export async function loadWorkbenchState(): Promise<PersistedWorkbenchState | null> {
  if (isTauriRuntime()) {
    const raw = await tauriInvoke<string | null>("load_workbench_state");
    return raw ? (JSON.parse(raw) as PersistedWorkbenchState) : null;
  }
  if (!hasBrowserLocalStorage()) {
    return memoryStateJson ? (JSON.parse(memoryStateJson) as PersistedWorkbenchState) : null;
  }
  let raw = localStorage.getItem(LS_STATE_KEY);
  if (!raw) {
    raw = localStorage.getItem(LEGACY_LS_STATE_KEY);
    if (raw) localStorage.setItem(LS_STATE_KEY, raw);
  }
  return raw ? (JSON.parse(raw) as PersistedWorkbenchState) : null;
}

export async function saveWorkbenchState(state: PersistedWorkbenchState): Promise<void> {
  const json = JSON.stringify(state);
  if (isTauriRuntime()) {
    await tauriInvoke<void>("save_workbench_state", { payloadJson: json });
    return;
  }
  memoryStateJson = json;
  if (hasBrowserLocalStorage()) {
    localStorage.setItem(LS_STATE_KEY, json);
  }
}

type JournalEntry = { spaceKey: string; op: SyncOpRecord };
const journalPrefix = LS_STATE_KEY + ":outbox:";

export async function loadSyncJournal(): Promise<JournalEntry[]> {
  if (isTauriRuntime()) {
    const rows = await tauriInvoke<string[]>("pending_sync_ops");
    return rows.map((row) => JSON.parse(row));
  }
  if (!hasBrowserLocalStorage()) {
    return Array.from(memoryJournal.values()).map((raw) => JSON.parse(raw));
  }
  return Object.keys(localStorage)
    .filter((key) => key.startsWith(journalPrefix))
    .map((key) => JSON.parse(localStorage.getItem(key)!));
}

export async function ackSyncJournal(ids: string[]): Promise<void> {
  if (isTauriRuntime()) return tauriInvoke<void>("ack_sync_ops", { ids });
  for (const id of ids) {
    memoryJournal.delete(id);
    if (hasBrowserLocalStorage()) {
      localStorage.removeItem(journalPrefix + id);
    }
  }
}

function chatMessageToStoredDto(msg: ChatMessage): StoredMessageDTO {
  return {
    id: msg.id,
    chat_id: msg.chatId,
    bot_id: msg.botId || "",
    seq_id: msg.seqId || 0,
    sender_type: msg.senderType,
    sender_name: msg.senderName,
    text: msg.text,
    payload_json: JSON.stringify(msg),
    created_at: msg.createdAt,
  };
}

function getFallbackStoredRows(chatId: string): StoredMessageDTO[] {
  const existing = memoryMessageRowsByChat.get(chatId);
  if (existing) return existing;
  if (hasBrowserLocalStorage()) {
    const key = LS_MSGS_PREFIX + chatId;
    let raw = localStorage.getItem(key);
    if (!raw) {
      raw = localStorage.getItem(LEGACY_LS_MSGS_PREFIX + chatId);
      if (raw) {
        try {
          localStorage.setItem(key, raw);
        } catch {
          // Ignore quota limits on migration copy
        }
      }
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as ChatMessage[];
        if (Array.isArray(parsed)) {
          const dtos = parsed.map(chatMessageToStoredDto);
          memoryMessageRowsByChat.set(chatId, dtos);
          return dtos;
        }
      } catch {
        // Ignore malformed localStorage cache
      }
    }
  }
  const empty: StoredMessageDTO[] = [];
  memoryMessageRowsByChat.set(chatId, empty);
  return empty;
}

function saveFallbackStoredRows(chatId: string, rows: StoredMessageDTO[]): void {
  memoryMessageRowsByChat.set(chatId, rows);
  if (hasBrowserLocalStorage()) {
    const key = LS_MSGS_PREFIX + chatId;
    const msgs = rows.map((r) => parseStoredMessageDto(r).message);
    try {
      localStorage.setItem(key, JSON.stringify(msgs));
    } catch {
      // Keep full rows in memory even when browser localStorage quota is exceeded
      try {
        localStorage.setItem(key, JSON.stringify(msgs.slice(-1000)));
      } catch {
        // Ignore browser storage quota exhaustion
      }
    }
  }
}

export function resetFallbackMessageStoreForTests(
  seedRowsByChat?: Record<string, StoredMessageDTO[]>,
  opts?: { pathAliases?: Record<string, string> },
): void {
  memoryStateJson = null;
  memoryJournal.clear();
  memoryMessageRowsByChat.clear();
  memoryExportSnapshots.clear();
  memoryExportedArtifacts.length = 0;
  browserLocks.clear();
  resetMemoryBackupStoreForTests();
  browserPathAliasMapForTests = opts?.pathAliases ? { ...opts.pathAliases } : undefined;
  if (hasBrowserLocalStorage()) {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(LS_MSGS_PREFIX) || k.startsWith(LEGACY_LS_MSGS_PREFIX))) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) localStorage.removeItem(k);
  }
  if (seedRowsByChat) {
    for (const [cid, rows] of Object.entries(seedRowsByChat)) {
      memoryMessageRowsByChat.set(
        cid,
        rows.map((r) => ({ ...r })),
      );
    }
  }
}

function saveBrowserJournal(ops: JournalEntry[]): void {
  for (const entry of ops) {
    const serialized = JSON.stringify(entry);
    memoryJournal.set(entry.op.opId, serialized);
    if (hasBrowserLocalStorage()) {
      try {
        localStorage.setItem(journalPrefix + entry.op.opId, serialized);
      } catch {
        // Ignore browser storage quota exhaustion
      }
    }
  }
}

export async function persistMessage(msg: ChatMessage, ops: JournalEntry[] = []): Promise<boolean> {
  const dto = chatMessageToStoredDto(msg);
  if (isTauriRuntime()) {
    return tauriInvoke<boolean>("upsert_message", { message: dto, ops });
  }
  const rows = [...getFallbackStoredRows(msg.chatId)];
  if (
    dto.bot_id &&
    dto.seq_id > 0 &&
    rows.some(
      (r) =>
        r.bot_id === dto.bot_id &&
        r.seq_id === dto.seq_id &&
        (r.id !== dto.id || r.payload_json === dto.payload_json),
    )
  ) {
    return false;
  }
  const idx = rows.findIndex((r) => r.id === dto.id);
  if (idx >= 0) {
    rows[idx] = dto;
  } else {
    rows.push(dto);
  }
  saveFallbackStoredRows(msg.chatId, rows);
  saveBrowserJournal(ops);
  return true;
}

export async function loadSyncMessages(ids: string[], chatIds: string[]): Promise<ChatMessage[]> {
  if (!ids.length) return [];
  if (isTauriRuntime()) {
    const rows = await tauriInvoke<string[]>("sync_message_payloads", { ids });
    const parsed: ChatMessage[] = [];
    for (const raw of rows) {
      try {
        const item = JSON.parse(raw) as ChatMessage;
        if (item && typeof item.id === "string" && typeof item.chatId === "string") {
          parsed.push(item);
        }
      } catch {
        // Ignore corrupt individual row payload so sync loop remains resilient
      }
    }
    return parsed;
  }
  const wanted = new Set(ids);
  const out: ChatMessage[] = [];
  const targetChats =
    chatIds.length > 0 ? chatIds : Array.from(memoryMessageRowsByChat.keys());
  for (const cid of targetChats) {
    for (const row of getFallbackStoredRows(cid)) {
      if (wanted.has(row.id)) {
        out.push(parseStoredMessageDto(row).message);
      }
    }
  }
  return out;
}

export async function queryChatMessagesPage(
  chatId: string,
  params?: QueryMessagesPageParams,
): Promise<ParsedMessagePage> {
  if (!chatId) {
    return {
      messages: [],
      hasMoreBefore: false,
      hasMoreAfter: false,
      oldestCursor: null,
      newestCursor: null,
      degradedRecords: [],
    };
  }
  if (isTauriRuntime()) {
    const raw = await tauriInvoke<RawStoredMessagePage>("query_messages_page", {
      chatId,
      mode: params?.mode ?? "latest",
      limit: params?.limit ?? INITIAL_CHAT_WINDOW_LIMIT,
      cursor: (params?.cursor as MessageCursor | null) ?? null,
      upperBound: (params?.upperBound as MessageCursor | null) ?? null,
    });
    return parseStoredMessagePage(raw);
  }
  const rows = getFallbackStoredRows(chatId);
  return parseStoredMessagePage(queryInMemoryStoredPage(rows, params));
}

export async function locateChatMessageWindow(
  chatId: string,
  messageId: string,
  beforeCount = LOCATE_WINDOW_RADIUS,
  afterCount = LOCATE_WINDOW_RADIUS,
): Promise<LocateMessageOutcome> {
  if (!chatId || !messageId) {
    return { status: "not_found" };
  }
  try {
    if (isTauriRuntime()) {
      const raw = await tauriInvoke<RawStoredLocateWindow>("locate_message_window", {
        chatId,
        messageId,
        beforeCount,
        afterCount,
      });
      if (!raw.found) return { status: "not_found" };
      return { status: "loaded_around", page: parseStoredMessagePage(raw.page) };
    }
    const rows = getFallbackStoredRows(chatId);
    const raw = locateInMemoryStoredWindow(rows, messageId, beforeCount, afterCount);
    if (!raw.found) return { status: "not_found" };
    return { status: "loaded_around", page: parseStoredMessagePage(raw.page) };
  } catch (err) {
    return {
      status: "error",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function loadChatOutline(chatId: string): Promise<ChatOutlineNode[]> {
  if (!chatId) return [];
  if (isTauriRuntime()) {
    return tauriInvoke<ChatOutlineNode[]>("list_chat_outline", { chatId });
  }
  return buildOutlineFromStoredDtos(getFallbackStoredRows(chatId));
}

export async function readCompleteChatMessages(
  chatId: string,
  batchLimit = COMPLETE_READ_BATCH_LIMIT,
): Promise<CompleteChatReadResult> {
  return readCompleteChatHistoryWithPager(chatId, queryChatMessagesPage, batchLimit);
}

export interface PinnedTopicExportSnapshot {
  manifest: ChatExportTopicManifest;
  messages: ChatMessage[];
  degradedRecords: DegradedMessageRecord[];
}

export async function beginChatExportSnapshot(
  chatIds: string[],
): Promise<ExportSnapshotManifest> {
  if (isTauriRuntime()) {
    return tauriInvoke<ExportSnapshotManifest>("begin_export_snapshot", { chatIds });
  }
  const handle = createInMemoryExportSnapshot(chatIds, (cid) => getFallbackStoredRows(cid));
  memoryExportSnapshots.set(handle.manifest.snapshotId, handle);
  return handle.manifest;
}

export async function readChatExportSnapshotPage(
  snapshotId: string,
  chatId: string,
  afterCursor?: MessageCursor | null,
  limit = COMPLETE_READ_BATCH_LIMIT,
): Promise<ParsedMessagePage> {
  if (isTauriRuntime()) {
    const raw = await tauriInvoke<RawStoredMessagePage>("read_export_snapshot_page", {
      snapshotId,
      chatId,
      afterCursor: afterCursor ?? null,
      limit,
    });
    return parseStoredMessagePage(raw);
  }
  const handle = memoryExportSnapshots.get(snapshotId);
  if (!handle) {
    throw new Error(`export snapshot not found or expired: ${snapshotId}`);
  }
  return parseStoredMessagePage(
    readInMemoryExportSnapshotPage(handle, chatId, afterCursor, limit),
  );
}

export async function closeChatExportSnapshot(snapshotId: string): Promise<boolean> {
  if (!snapshotId) return false;
  if (isTauriRuntime()) {
    return tauriInvoke<boolean>("close_export_snapshot", { snapshotId });
  }
  return memoryExportSnapshots.delete(snapshotId);
}

export async function captureConsistentExportTopics(
  chatIds: string[],
  opts?: {
    batchLimit?: number;
    onAfterFirstBatchForTests?: () => Promise<void> | void;
  },
): Promise<{
  snapshotCreatedAt: string;
  topicsByChat: Record<string, PinnedTopicExportSnapshot>;
}> {
  const batchLimit = opts?.batchLimit ?? COMPLETE_READ_BATCH_LIMIT;
  const manifest = await beginChatExportSnapshot(chatIds);
  let firedHook = false;
  try {
    const topicsByChat: Record<string, PinnedTopicExportSnapshot> = {};
    for (const topicManifest of manifest.topics) {
      const messages: ChatMessage[] = [];
      const degradedRecords: DegradedMessageRecord[] = [];
      let cursor: MessageCursor | null = null;
      if (topicManifest.expectedCount > 0) {
        while (true) {
          const page = await readChatExportSnapshotPage(
            manifest.snapshotId,
            topicManifest.chatId,
            cursor,
            batchLimit,
          );
          messages.push(...page.messages);
          degradedRecords.push(...page.degradedRecords);
          if (!firedHook && opts?.onAfterFirstBatchForTests) {
            firedHook = true;
            await opts.onAfterFirstBatchForTests();
          }
          if (!page.hasMoreAfter || !page.newestCursor || page.messages.length === 0) {
            break;
          }
          cursor = page.newestCursor;
        }
      } else if (!firedHook && opts?.onAfterFirstBatchForTests) {
        firedHook = true;
        await opts.onAfterFirstBatchForTests();
      }
      topicsByChat[topicManifest.chatId] = {
        manifest: topicManifest,
        messages,
        degradedRecords,
      };
    }
    return {
      snapshotCreatedAt: manifest.createdAt,
      topicsByChat,
    };
  } finally {
    await closeChatExportSnapshot(manifest.snapshotId).catch(() => false);
  }
}

export async function loadMessagesForChat(
  chatId: string,
  limit = INITIAL_CHAT_WINDOW_LIMIT,
): Promise<ChatMessage[]> {
  const page = await queryChatMessagesPage(chatId, { mode: "latest", limit });
  return page.messages;
}

export async function searchPersistedMessages(
  query: string,
  chatId?: string,
  limit = 50,
): Promise<SearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  if (isTauriRuntime()) {
    return tauriInvoke<SearchHit[]>("search_messages", {
      query: q,
      chatId: chatId || null,
      limit,
    });
  }
  const lower = q.toLowerCase();
  const hits: SearchHit[] = [];
  const chatIds = new Set<string>(memoryMessageRowsByChat.keys());
  if (hasBrowserLocalStorage()) {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(LS_MSGS_PREFIX)) {
        chatIds.add(key.slice(LS_MSGS_PREFIX.length));
      }
    }
  }
  for (const cid of chatIds) {
    if (chatId && cid !== chatId) continue;
    for (const row of getFallbackStoredRows(cid)) {
      const m = parseStoredMessageDto(row).message;
      if (m.deletedAt) continue;
      const isReport = m.kind === "context_divider" && Boolean(m.summary?.trim());
      const searchableText = isReport ? m.summary!.trim() : m.text;
      if (searchableText.toLowerCase().includes(lower)) {
        hits.push({
          id: m.id,
          chat_id: m.chatId,
          sender_name: m.senderName,
          text: searchableText,
          created_at: m.createdAt,
          bot_id: m.botId || "",
          is_report: isReport,
          pinned: Boolean(m.pinned),
        });
      }
    }
  }
  return hits
    .sort((a, b) =>
      b.created_at === a.created_at
        ? b.id.localeCompare(a.id)
        : b.created_at.localeCompare(a.created_at),
    )
    .slice(0, limit);
}

export async function getBotCursor(botId: string): Promise<number> {
  if (isTauriRuntime()) {
    return tauriInvoke<number>("get_bot_cursor", { botId });
  }
  const raw = localStorage.getItem(LS_CURSOR_PREFIX + botId) ?? localStorage.getItem(LEGACY_LS_CURSOR_PREFIX + botId);
  return Number(raw || "0") || 0;
}

export async function setBotCursor(botId: string, lastSeqId: number): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke<void>("set_bot_cursor", { botId, lastSeqId });
    return;
  }
  const cur = Number(localStorage.getItem(LS_CURSOR_PREFIX + botId) || "0") || 0;
  if (lastSeqId > cur) {
    localStorage.setItem(LS_CURSOR_PREFIX + botId, String(lastSeqId));
  }
}

const RECOVERY_LEASE_PREFIX = "recovery_lease_";

function browserEntryHasRecoveryLease(entry: BrowserLockEntry | undefined): boolean {
  if (!entry) return false;
  for (const lease of entry.leases) {
    if (lease.startsWith(RECOVERY_LEASE_PREFIX)) return true;
  }
  return false;
}

export async function acquireProjectWriteLock(
  projectId: string,
  requirementId: string,
  requirementTitle: string,
  force = false,
  opts?: {
    projectName?: string;
    writePaths?: string[];
  },
): Promise<{ acquired: boolean; holder?: ProjectWriteLock }> {
  const cleanPaths = (opts?.writePaths || []).map((p) => p.trim()).filter(Boolean);
  if (isTauriRuntime()) {
    const res = await tauriInvoke<{ acquired: boolean; holder: ProjectWriteLock | null }>(
      "acquire_project_write_lock",
      {
        projectId,
        projectName: opts?.projectName || null,
        requirementId,
        requirementTitle,
        writePaths: cleanPaths,
        force,
      },
    );
    return { acquired: res.acquired, holder: res.holder ?? undefined };
  }

  // P-16 / R-34: Check physical directory overlap across all other locked projects first
  if (cleanPaths.length > 0) {
    for (const [otherPid, otherEntry] of browserLocks.entries()) {
      if (otherPid === projectId) continue;
      const otherPaths = otherEntry.lock.write_paths || [];
      const overlap = detectPhysicalWritePathsOverlap(cleanPaths, otherPaths, {
        aliasMap: browserPathAliasMapForTests,
      });
      if (overlap.overlaps) {
        const isRecovery = browserEntryHasRecoveryLease(otherEntry);
        return {
          acquired: false,
          holder: {
            ...otherEntry.lock,
            conflict_kind: isRecovery
              ? "unverified_write_recovery"
              : overlap.kind || "overlapping_physical_scope",
            conflict_path: overlap.path,
          },
        };
      }
    }
  }

  const existing = browserLocks.get(projectId);
  // P-05 / R-10 / R-33: Unverified recovery lock blocks ALL writes (including same-topic and force takeover)
  if (browserEntryHasRecoveryLease(existing) && existing) {
    return {
      acquired: false,
      holder: {
        ...existing.lock,
        conflict_kind: "unverified_write_recovery",
      },
    };
  }
  if (existing && existing.lock.requirement_id !== requirementId && !force) {
    return {
      acquired: false,
      holder: { ...existing.lock, conflict_kind: "same_project" },
    };
  }
  const leaseId = `lease_b_${nextBrowserLeaseSeq++}`;
  if (existing && existing.lock.requirement_id === requirementId) {
    existing.leases.add(leaseId);
    const mergedPaths = Array.from(
      new Set([...(existing.lock.write_paths || []), ...cleanPaths]),
    );
    existing.lock = {
      ...existing.lock,
      ...(opts?.projectName ? { project_name: opts.projectName } : {}),
      requirement_title: requirementTitle,
      lease_id: leaseId,
      ...(mergedPaths.length > 0 ? { write_paths: mergedPaths } : {}),
    };
    return { acquired: true, holder: { ...existing.lock } };
  }
  const lock: ProjectWriteLock = {
    project_id: projectId,
    ...(opts?.projectName ? { project_name: opts.projectName } : {}),
    requirement_id: requirementId,
    requirement_title: requirementTitle,
    acquired_at: new Date().toISOString(),
    lease_id: leaseId,
    ...(cleanPaths.length > 0 ? { write_paths: cleanPaths } : {}),
  };
  browserLocks.set(projectId, { lock, leases: new Set([leaseId]) });
  return { acquired: true, holder: { ...lock } };
}

export async function releaseProjectWriteLock(
  projectId: string,
  requirementId: string,
  leaseId?: string,
): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke<void>("release_project_write_lock", {
      projectId,
      requirementId,
      leaseId: leaseId || null,
    });
    return;
  }
  const existing = browserLocks.get(projectId);
  if (!existing) return;
  if (requirementId === "*") {
    // Preserve any unverified recovery protection leases across wildcard topic/project release
    for (const l of Array.from(existing.leases)) {
      if (!l.startsWith(RECOVERY_LEASE_PREFIX)) {
        existing.leases.delete(l);
      }
    }
    if (existing.leases.size === 0) {
      browserLocks.delete(projectId);
    } else {
      const remaining = Array.from(existing.leases);
      existing.lock = { ...existing.lock, lease_id: remaining[remaining.length - 1] };
    }
    return;
  }
  if (existing.lock.requirement_id !== requirementId) {
    return;
  }
  const cleanLease = leaseId?.trim();
  if (cleanLease) {
    if (cleanLease.startsWith(RECOVERY_LEASE_PREFIX)) {
      return;
    }
    existing.leases.delete(cleanLease);
    if (existing.leases.size === 0) {
      browserLocks.delete(projectId);
    } else if (existing.lock.lease_id === cleanLease) {
      const remaining = Array.from(existing.leases);
      existing.lock = { ...existing.lock, lease_id: remaining[remaining.length - 1] };
    }
  } else {
    for (const l of Array.from(existing.leases)) {
      if (!l.startsWith(RECOVERY_LEASE_PREFIX)) {
        existing.leases.delete(l);
      }
    }
    if (existing.leases.size === 0) {
      browserLocks.delete(projectId);
    }
  }
}

export async function getProjectWriteLocks(): Promise<ProjectWriteLock[]> {
  if (isTauriRuntime()) {
    return tauriInvoke<ProjectWriteLock[]>("get_project_write_locks");
  }
  return Array.from(browserLocks.values(), (entry) => ({ ...entry.lock }));
}

export async function pickLocalDirectory(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({ directory: true, multiple: false, title: msgText("selectProjectFolder") });
  return typeof selected === "string" ? selected : null;
}

export function getExportedArtifactsForTests(): Array<{
  kind: "json" | "markdown";
  fileName: string;
  content: string;
}> {
  return memoryExportedArtifacts.map((item) => ({ ...item }));
}

export async function exportJsonDocument(
  defaultFileName: string,
  jsonContent: string,
  title = msgText("exportProjectAsJSON"),
): Promise<string | null> {
  if (isTauriRuntime()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const selected = await save({
      title,
      defaultPath: defaultFileName,
      filters: [{ name: msgText("jsonFiles"), extensions: ["json"] }],
    });
    if (!selected || typeof selected !== "string") {
      return null;
    }
    return tauriInvoke<string>("export_json_file", {
      filePath: selected,
      jsonContent,
    });
  }

  if (typeof document === "undefined") {
    memoryExportedArtifacts.push({
      kind: "json",
      fileName: defaultFileName,
      content: jsonContent,
    });
    return defaultFileName;
  }

  const blob = new Blob([jsonContent], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = defaultFileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return defaultFileName;
}

export async function exportMarkdownDocument(
  defaultFileName: string,
  markdownContent: string,
  title = msgText("exportMarkdownNotes"),
): Promise<string | null> {
  if (isTauriRuntime()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const selected = await save({
      title,
      defaultPath: defaultFileName,
      filters: [{ name: msgText("markdownFiles"), extensions: ["md", "markdown"] }],
    });
    if (!selected || typeof selected !== "string") {
      return null;
    }
    return tauriInvoke<string>("export_markdown_file", {
      filePath: selected,
      markdownContent,
    });
  }

  if (typeof document === "undefined") {
    memoryExportedArtifacts.push({
      kind: "markdown",
      fileName: defaultFileName,
      content: markdownContent,
    });
    return defaultFileName;
  }

  const blob = new Blob([markdownContent], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = defaultFileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return defaultFileName;
}

export async function pickAndReadJsonDocument(
  title = msgText("selectAMoonstoneJSONPackage"),
): Promise<{ path: string; content: string } | null> {
  if (isTauriRuntime()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      directory: false,
      multiple: false,
      title,
      filters: [{ name: msgText("moonstoneJSONPackage"), extensions: ["json"] }],
    });
    if (!selected || typeof selected !== "string") {
      return null;
    }
    const content = await tauriInvoke<string>("read_json_file", { filePath: selected });
    return { path: selected, content };
  }

  if (typeof document === "undefined") return null;
  return new Promise<{ path: string; content: string } | null>((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.style.display = "none";
    let settled = false;
    const cleanup = () => {
      input.remove();
    };
    input.addEventListener("change", () => {
      if (settled) return;
      settled = true;
      const file = input.files?.[0];
      cleanup();
      if (!file) {
        resolve(null);
        return;
      }
      file
        .text()
        .then((content) => resolve({ path: file.name, content: content.replace(/^\uFEFF/, "") }))
        .catch((err) => reject(err));
    });
    input.addEventListener("cancel", () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(null);
    });
    document.body.appendChild(input);
    input.click();
  });
}

export async function openProjectFileNative(workDir: string, relPath: string): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error(msgText("useTheDesktopAppToOpenLocal"));
  }
  await tauriInvoke<void>("open_project_file", { workDir, relPath });
}

export async function openAttachmentNative(
  attachmentId: string,
  fileName: string,
  blob: Blob,
): Promise<void> {
  if (isTauriRuntime()) {
    const buf = await blob.arrayBuffer();
    const bytes = Array.from(new Uint8Array(buf));
    await tauriInvoke<string>("save_and_open_attachment", { attachmentId, fileName, bytes });
    return;
  }
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function recordBotUsageNative(input: BotUsageRecordInput): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return tauriInvoke<boolean>("record_bot_usage", { input });
}

export async function deletePersistedMessagesForChat(chatId: string): Promise<void> {
  if (!chatId) return;
  if (isTauriRuntime()) {
    await tauriInvoke<number>("delete_chat_messages", { chatId });
    return;
  }
  memoryMessageRowsByChat.delete(chatId);
  if (hasBrowserLocalStorage()) {
    localStorage.removeItem(LS_MSGS_PREFIX + chatId);
  }
}

export async function deletePersistedMessagesByIds(
  chatId: string,
  messageIds: string[],
  ops: JournalEntry[] = [],
): Promise<number> {
  const cleanIds = Array.from(new Set(messageIds.map((id) => id.trim()).filter(Boolean)));
  if (!chatId || cleanIds.length === 0) return 0;
  if (isTauriRuntime()) {
    return tauriInvoke<number>("delete_messages_by_ids", {
      chatId,
      messageIds: cleanIds,
      ops,
    });
  }
  const rows = getFallbackStoredRows(chatId);
  const idSet = new Set(cleanIds);
  const remaining = rows.filter((m) => !idSet.has(m.id));
  saveFallbackStoredRows(chatId, remaining);
  saveBrowserJournal(ops);
  return rows.length - remaining.length;
}

export async function discoverLocalAiProjects(
  extraScanDir?: string,
): Promise<DiscoveredAiProject[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return tauriInvoke<DiscoveredAiProject[]>("discover_local_ai_projects", {
    extraScanDir: extraScanDir || null,
  });
}

function compareSemverBrowserFallback(current: string, latest: string): boolean {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^[vV]/, "")
      .split("+")[0]
      .split("-")[0]
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const c = parse(current);
  const l = parse(latest);
  const len = Math.max(c.length, l.length);
  for (let i = 0; i < len; i += 1) {
    const cv = c[i] || 0;
    const lv = l[i] || 0;
    if (lv > cv) return true;
    if (lv < cv) return false;
  }
  return false;
}

let systemFontsMockForTests: ((refresh: boolean) => Promise<SystemFontInfo[]> | SystemFontInfo[]) | null = null;

export function setSystemFontsMockForTests(
  fn: ((refresh: boolean) => Promise<SystemFontInfo[]> | SystemFontInfo[]) | null,
): void {
  systemFontsMockForTests = fn;
}

export async function listSystemFontsNative(refresh = false): Promise<SystemFontInfo[]> {
  if (systemFontsMockForTests) {
    const mocked = await systemFontsMockForTests(refresh);
    return Array.isArray(mocked) ? mocked.map((f) => ({ ...f })) : [];
  }
  if (isTauriRuntime()) {
    try {
      const rows = await tauriInvoke<SystemFontInfo[]>("list_system_fonts", { refresh });
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function getAppVersionNative(fallback = "1.4.10"): Promise<string> {
  if (isTauriRuntime()) {
    try {
      const ver = await tauriInvoke<string>("get_app_version");
      if (ver && ver.trim()) return ver.trim();
    } catch {
      // Fall back to static version string
    }
  }
  return fallback;
}

export async function checkAppUpdateNative(currentFallback = "1.4.10"): Promise<AppUpdateCheckInfo> {
  if (isTauriRuntime()) {
    return tauriInvoke<AppUpdateCheckInfo>("check_app_update");
  }
  const resp = await fetch("https://api.github.com/repos/rshun/moonstone/releases/latest", {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!resp.ok) {
    throw new Error(msgText("gitHubReleasesRequestFailedHTTP", resp.status));
  }
  const data = (await resp.json()) as {
    tag_name?: string;
    name?: string;
    body?: string;
    html_url?: string;
    published_at?: string;
    draft?: boolean;
    prerelease?: boolean;
  };
  const latest = (data.tag_name || "").trim().replace(/^[vV]/, "") || currentFallback;
  const hasUpdate =
    !data.draft && !data.prerelease && compareSemverBrowserFallback(currentFallback, latest);
  return {
    current_version: currentFallback,
    latest_version: latest,
    tag_name: data.tag_name || `v${latest}`,
    release_name: data.name || `Moonstone v${latest}`,
    release_notes: data.body || "",
    release_url: data.html_url || "https://github.com/rshun/moonstone/releases/latest",
    published_at: data.published_at || "",
    update_available: hasUpdate,
    asset_name: null,
    download_url: null,
    asset_size: null,
    sha256: null,
    can_auto_install: false,
  };
}

export async function downloadAndInstallAppUpdateNative(
  params: {
    downloadUrl: string;
    assetName: string;
    expectedSize?: number | null;
    expectedSha256?: string | null;
  },
  onProgress?: (payload: AppUpdateProgressPayload) => void,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error(msgText("useTheDesktopAppForAutomaticInstallation"));
  }
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<AppUpdateProgressPayload>("app-update-progress", (ev) => {
    onProgress?.(ev.payload);
  });
  try {
    await tauriInvoke<void>("download_and_install_app_update", {
      downloadUrl: params.downloadUrl,
      assetName: params.assetName,
      expectedSize: params.expectedSize ?? null,
      expectedSha256: params.expectedSha256 ?? null,
    });
  } finally {
    unlisten();
  }
}

export async function setNativeLanguage(english: boolean): Promise<void> {
  if (isTauriRuntime()) await tauriInvoke<void>("set_ui_language", { english });
}

let lastMockPreventSleep = false;

export function getLastMockPreventSleepForTests(): boolean {
  return lastMockPreventSleep;
}

export async function setCloseToTrayNative(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("set_close_to_tray", { enabled });
}

export async function setPreventSleepNative(enabled: boolean): Promise<boolean> {
  if (!isTauriRuntime()) {
    lastMockPreventSleep = Boolean(enabled);
    return lastMockPreventSleep;
  }
  return tauriInvoke<boolean>("set_prevent_sleep", { enabled });
}

export async function setGlobalShortcutNative(shortcut: string | null): Promise<string | null> {
  if (!isTauriRuntime()) return shortcut?.trim() || null;
  return tauriInvoke<string | null>("set_global_shortcut", { shortcut });
}

export async function openExternalUrlNative(url: string): Promise<void> {
  const clean = (url || "").trim();
  if (!clean) return;
  if (isTauriRuntime()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(clean);
    return;
  }
  window.open(clean, "_blank", "noopener,noreferrer");
}

export async function ensureNativeNotificationPermission(): Promise<boolean> {
  if (isTauriRuntime()) {
    try {
      const mod = await import("@tauri-apps/plugin-notification");
      let granted = await mod.isPermissionGranted();
      if (!granted) {
        const perm = await mod.requestPermission();
        granted = perm === "granted";
      }
      return granted;
    } catch {
      // Fall through to Web Notification API when plugin is unavailable
    }
  }
  if (typeof Notification !== "undefined") {
    if (Notification.permission === "default") {
      await Notification.requestPermission();
    }
    return Notification.permission === "granted";
  }
  return false;
}

export async function sendNativeNotification(
  title: string,
  body: string,
  onClick?: () => void,
): Promise<boolean> {
  if (isTauriRuntime()) {
    try {
      const mod = await import("@tauri-apps/plugin-notification");
      let granted = await mod.isPermissionGranted();
      if (!granted) {
        const perm = await mod.requestPermission();
        granted = perm === "granted";
      }
      if (granted) {
        mod.sendNotification({ title, body });
        return true;
      }
      return false;
    } catch {
      // Fall through to Web Notification API when plugin is unavailable
    }
  }
  if (typeof Notification !== "undefined") {
    if (Notification.permission === "default") {
      await Notification.requestPermission();
    }
    if (Notification.permission === "granted") {
      const n = new Notification(title, { body });
      n.onclick = () => {
        window.focus();
        onClick?.();
      };
      return true;
    }
  }
  return false;
}

export async function probeLocalModelServicesNative(): Promise<LocalModelServiceInfo[]> {
  if (!isTauriRuntime()) {
    return [
      {
        provider: "ollama",
        label: "Ollama (127.0.0.1:11434)",
        baseUrl: "http://127.0.0.1:11434/v1",
        reachable: false,
        models: [],
      },
      {
        provider: "lmstudio",
        label: "LM Studio (127.0.0.1:1234)",
        baseUrl: "http://127.0.0.1:1234/v1",
        reachable: false,
        models: [],
      },
    ];
  }
  return tauriInvoke<LocalModelServiceInfo[]>("probe_local_model_services");
}

export async function detectCloudSyncDirsNative(): Promise<CloudSyncCandidate[]> {
  if (!isTauriRuntime()) return [];
  return tauriInvoke<CloudSyncCandidate[]>("detect_cloud_sync_dirs");
}

export async function getLocalDeviceInfoNative(): Promise<{
  osPrefix: string;
  hostnameHint: string;
}> {
  if (!isTauriRuntime()) {
    return { osPrefix: "win", hostnameHint: "browser" };
  }
  return tauriInvoke<{ osPrefix: string; hostnameHint: string }>("get_local_device_info");
}

export async function syncWriteDeviceStateNative(
  syncDir: string,
  deviceId: string,
  statePayload: string,
): Promise<void> {
  if (mockSyncWritesForTests) {
    mockSyncWritesForTests.push({ kind: "state", syncDir, deviceId, payload: statePayload });
  }
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("sync_write_device_state", { syncDir, deviceId, statePayload });
}

export async function syncAppendDeviceOpsNative(
  syncDir: string,
  deviceId: string,
  opsFile: string,
  lines: string[],
): Promise<number> {
  if (mockSyncWritesForTests && lines.length > 0) {
    mockSyncWritesForTests.push({ kind: "ops", syncDir, deviceId, payload: lines.join("\n") });
  }
  if (!isTauriRuntime() || lines.length === 0) return 0;
  return tauriInvoke<number>("sync_append_device_ops", { syncDir, deviceId, opsFile, lines });
}

export async function syncPullRemoteChangesNative(
  syncDir: string,
  localDeviceId: string,
  watermarks: Record<string, number>,
): Promise<SyncPullResult> {
  if (mockSyncPullHandlerForTests) {
    return mockSyncPullHandlerForTests(syncDir, localDeviceId, watermarks);
  }
  if (!isTauriRuntime()) {
    return {
      ready: false,
      warning: msgText("cloudFolderSyncRequiresTheDesktopApp"),
      peerStates: [],
      remoteOps: [],
      remoteOpEntries: [],
      newWatermarks: { ...watermarks },
      skippedCorruptLines: 0,
    };
  }
  return tauriInvoke<SyncPullResult>("sync_pull_remote_changes", {
    syncDir,
    localDeviceId,
    watermarks,
  });
}

export async function syncMatchLocalReposNative(
  devRoots: string[],
  repoHints: string[],
): Promise<Record<string, string>> {
  if (!isTauriRuntime() || devRoots.length === 0 || repoHints.length === 0) return {};
  return tauriInvoke<Record<string, string>>("sync_match_local_repos", { devRoots, repoHints });
}

export async function saveSyncPassphraseNative(passphrase: string): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error(msgText("systemCredentialStorageForSyncRequiresThe"));
  }
  await tauriInvoke<void>("sync_save_passphrase", { passphrase });
}

export async function hasSyncPassphraseNative(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return tauriInvoke<boolean>("sync_has_passphrase");
}

export async function loadSyncPassphraseNative(): Promise<string> {
  if (!isTauriRuntime()) return "";
  return tauriInvoke<string>("sync_load_passphrase");
}

export async function deleteSyncPassphraseNative(): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("sync_delete_passphrase");
}

// ============================================================================
// SAFE-01: Manual Backup, Storage Footprint & Isolated Restored Copies Bridge
// ============================================================================

let mockSyncPullHandlerForTests:
  | ((
      syncDir: string,
      localDeviceId: string,
      watermarks: Record<string, number>,
    ) => Promise<SyncPullResult> | SyncPullResult)
  | null = null;
let mockSyncWritesForTests: Array<{
  kind: "state" | "ops";
  syncDir: string;
  deviceId: string;
  payload: string;
}> | null = null;

export function setSyncRemoteMockForTests(
  handler:
    | ((
        syncDir: string,
        localDeviceId: string,
        watermarks: Record<string, number>,
      ) => Promise<SyncPullResult> | SyncPullResult)
    | null,
): void {
  mockSyncPullHandlerForTests = handler;
  mockSyncWritesForTests = handler ? [] : null;
}

export function getSyncMockWritesForTests(): Array<{
  kind: "state" | "ops";
  syncDir: string;
  deviceId: string;
  payload: string;
}> {
  return mockSyncWritesForTests ? [...mockSyncWritesForTests] : [];
}

interface InMemoryWorkspaceImage {
  stateJson: string | null;
  journal: Map<string, string>;
  rowsByChat: Map<string, StoredMessageDTO[]>;
  ledgerLines: string[];
}

interface InMemoryBackupArchive {
  manifest: BackupManifestV1;
  workbenchJson: string;
  messages: StoredMessageDTO[];
  ledgerLines: string[];
  rawBytesEstimate: number;
}

const memoryBackupsByPath = new Map<string, InMemoryBackupArchive>();
const memoryRestoredCopies = new Map<
  string,
  { summary: RestoredCopySummary; workspace: InMemoryWorkspaceImage }
>();
let memoryPrimarySnapshotWhenInCopy: InMemoryWorkspaceImage | null = null;
let memoryActiveCopyId: string | null = null;
let memoryUsageLedgerLines: string[] = [];
let memoryBackupFaultsForTests: {
  availableBytes?: number;
  failAfterMessages?: number;
} | null = null;
let nextMemoryCopySeq = 1;

function resetMemoryBackupStoreForTests(): void {
  memoryBackupsByPath.clear();
  memoryRestoredCopies.clear();
  memoryPrimarySnapshotWhenInCopy = null;
  memoryActiveCopyId = null;
  memoryUsageLedgerLines = [];
  memoryBackupFaultsForTests = null;
  mockSyncPullHandlerForTests = null;
  mockSyncWritesForTests = null;
  memoryWriteTaskRecords.clear();
  writeTaskPersistFaultForTests = null;
}

export function setMemoryBackupFaultsForTests(
  faults: { availableBytes?: number; failAfterMessages?: number } | null,
): void {
  memoryBackupFaultsForTests = faults;
}

export function seedMemoryUsageLedgerForTests(lines: string[]): void {
  memoryUsageLedgerLines = [...lines];
}

export function getRawMemoryBackupArchiveForTests(filePath: string): string | null {
  const rec = memoryBackupsByPath.get(filePath);
  if (!rec) return null;
  return JSON.stringify(rec);
}

export function tamperMemoryBackupForTests(
  filePath: string,
  mutator: (archive: {
    manifest: BackupManifestV1;
    workbenchJson: string;
    messages: StoredMessageDTO[];
  }) => void,
): void {
  const rec = memoryBackupsByPath.get(filePath);
  if (!rec) throw new Error(`Backup not found: ${filePath}`);
  mutator(rec);
}

function simpleDeterministicHexHash(input: string): string {
  // Deterministic 64-hex hash for non-Tauri fallback unit tests
  const seeds = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    const lane = i & 7;
    seeds[lane] = (Math.imul(seeds[lane] ^ ch, 0x01000193) + ((i + 1) * 0x9e3779b9)) >>> 0;
    const nextLane = (lane + 3) & 7;
    seeds[nextLane] = (seeds[nextLane] ^ ((seeds[lane] << 7) | (seeds[lane] >>> 25))) >>> 0;
  }
  return seeds.map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

function computeFallbackArchiveHash(
  workbenchJson: string,
  messages: StoredMessageDTO[],
  ledgerLines: string[],
): string {
  const sortedMsgs = [...messages].sort((a, b) => a.id.localeCompare(b.id));
  const canonical = [
    "moonstone.backup.v1",
    `workbench_v1:${workbenchJson}`,
    ...sortedMsgs.map((m) => `msg:${m.id}\t${m.chat_id}\t${m.created_at}\t${m.payload_json}`),
    ...ledgerLines.map((l) => `ledger:${l}`),
  ].join("\n");
  return simpleDeterministicHexHash(canonical);
}

function sanitizeBaseUrlFallback(raw?: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  const noHash = trimmed.split("#")[0] || "";
  const noQuery = noHash.split("?")[0] || "";
  const schemeIdx = noQuery.indexOf("://");
  if (schemeIdx < 0) return noQuery;
  const scheme = noQuery.slice(0, schemeIdx + 3);
  const rest = noQuery.slice(schemeIdx + 3);
  const slashIdx = rest.indexOf("/");
  const auth = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
  const path = slashIdx >= 0 ? rest.slice(slashIdx) : "";
  const atIdx = auth.lastIndexOf("@");
  return `${scheme}${atIdx >= 0 ? auth.slice(atIdx + 1) : auth}${path}`;
}

function buildScopeManifestFallback(includeUsageLedger: boolean): BackupScopeManifest {
  const included = [
    "projects_and_topics",
    "project_memory",
    "groups_and_portable_models",
    "messages_reports_and_pins",
    "reply_versions_and_turn_adoptions",
    "prompt_presets_and_quick_snippets",
    "inline_attachments_and_attachment_metadata",
  ];
  if (includeUsageLedger) included.push("usage_ledger");
  const excluded = [
    "os_credentials_and_api_keys",
    "local_work_dirs_and_write_scopes",
    "outbound_approvals_and_active_locks",
    "sync_identity_watermarks_and_outboxes",
  ];
  if (!includeUsageLedger) excluded.push("usage_ledger_optional");
  return {
    included,
    notApplicable: ["workflows_v1_4"],
    excluded,
  };
}

function projectPortableWorkbenchFallback(rawJson: string | null): {
  sanitized: Record<string, unknown>;
  validChatIds: Set<string>;
} {
  const parsed: Record<string, unknown> = rawJson ? JSON.parse(rawJson) : {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Workbench state root must be a JSON object");
  }
  const dst: Record<string, unknown> = {};
  for (const key of [
    "locale",
    "themeMode",
    "colorPalette",
    "buttonStyle",
    "uiZoomMode",
    "uiZoomScale",
    "desktopNotifications",
    "autoCheckUpdates",
    "chatSystemPrompts",
    "includeProjectBgByChat",
    "shareGroupContextByChat",
    "compareViewByChat",
    "multiBotDispatchMode",
    "dmGroupFolded",
    "groupFolded",
    "groupFoldedById",
    "messageFontSize",
    "messageFontFamily",
    "closeToTray",
    "preventSleep",
    "globalShortcut",
    "customShortcuts",
    "aiTimeoutMinutes",
    "onboardingCompleted",
    "customPromptPresets",
    "quickSnippets",
    "projectModelOverrides",
    "topicModelOverrides",
    "topicReasoningOverrides",
    "peerReplyContextPolicy",
    "peerReplyPolicyByChat",
    "contextBudgetPreset",
    "usageUnitPrices",
    "turnAdoptionsByChat",
    "peerReviewsByMessageId",
    "unreadByChat",
    "activeTarget",
  ]) {
    if (parsed[key] !== undefined && parsed[key] !== null) {
      dst[key] = JSON.parse(JSON.stringify(parsed[key]));
    }
  }

  const isLocalOrCli = (p: string) =>
    ["codex", "antigravity", "grok", "opencode", "ollama", "lmstudio"].includes(p);

  if (Array.isArray(parsed.engineProviders)) {
    dst.engineProviders = parsed.engineProviders.map((rawEng) => {
      const e = (rawEng || {}) as Record<string, unknown>;
      const provider = String(e.provider || "compatible");
      const clean: Record<string, unknown> = {
        id: e.id,
        tab: e.tab,
        builtin: e.builtin,
        provider,
        name: e.name,
        avatar: e.avatar,
        color: e.color,
        enabled: Boolean(e.enabled),
        authMode: isLocalOrCli(provider) ? "none" : "stored",
        directMode: "plan",
      };
      const cleanUrl = sanitizeBaseUrlFallback(typeof e.baseUrl === "string" ? e.baseUrl : "");
      if (cleanUrl) clean.baseUrl = cleanUrl;
      for (const k of [
        "systemPrompt",
        "thinkingBudget",
        "reasoningEffort",
        "cachedModels",
        "customModels",
        "remoteMissingModels",
      ]) {
        if (e[k] !== undefined) clean[k] = JSON.parse(JSON.stringify(e[k]));
      }
      return clean;
    });
  }

  const validChatIds = new Set<string>();
  const botsArr = Array.isArray(parsed.bots) ? parsed.bots : [];
  dst.bots = botsArr
    .filter((b) => b && typeof b === "object" && typeof (b as Record<string, unknown>).id === "string")
    .map((rawBot) => {
      const b = rawBot as Record<string, unknown>;
      const id = String(b.id);
      validChatIds.add(`dm:${id}`);
      const clean: Record<string, unknown> = {
        id,
        name: b.name,
        avatar: b.avatar,
        color: b.color,
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: Boolean(b.enabled),
      };
      for (const k of ["providerId", "inSidebar", "remoteMissing"]) {
        if (b[k] !== undefined) clean[k] = b[k];
      }
      if (b.api && typeof b.api === "object") {
        const api = b.api as Record<string, unknown>;
        const provider = String(api.provider || "compatible");
        const cleanApi: Record<string, unknown> = {
          provider,
          keyEnv: "",
          model: api.model || "",
          handle: api.handle || "",
          authMode: isLocalOrCli(provider) ? "none" : "stored",
          directMode: "plan",
        };
        const cleanUrl = sanitizeBaseUrlFallback(typeof api.baseUrl === "string" ? api.baseUrl : "");
        if (cleanUrl) cleanApi.baseUrl = cleanUrl;
        for (const ak of ["cachedModels", "systemPrompt", "timeoutMinutes", "thinkingBudget", "reasoningEffort"]) {
          if (api[ak] !== undefined) cleanApi[ak] = JSON.parse(JSON.stringify(api[ak]));
        }
        clean.api = cleanApi;
      }
      return clean;
    });

  dst.group = parsed.group
    ? JSON.parse(JSON.stringify(parsed.group))
    : { id: "default", name: "Group", botIds: [], mode: "mention", maxTurns: 4 };
  if (Array.isArray(parsed.groups)) {
    dst.groups = JSON.parse(JSON.stringify(parsed.groups));
  }

  const projectIds = new Set<string>();
  const projectsArr = Array.isArray(parsed.projects) ? parsed.projects : [];
  dst.projects = projectsArr
    .filter((p) => p && typeof p === "object" && !(p as Record<string, unknown>).deletedAt)
    .map((rawProj) => {
      const p = rawProj as Record<string, unknown>;
      const pid = String(p.id || "");
      projectIds.add(pid);
      const hint = typeof p.repoHint === "string" && !/[/\\:]/.test(p.repoHint) ? p.repoHint.trim() : "";
      const clean: Record<string, unknown> = {
        id: pid,
        groupId: p.groupId,
        name: p.name,
        icon: p.icon,
        workDir: "",
        writeDirs: [],
        background: p.background || "",
        archived: Boolean(p.archived),
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      };
      if (hint) clean.repoHint = hint;
      return clean;
    });

  const reqsArr = Array.isArray(parsed.requirements) ? parsed.requirements : [];
  dst.requirements = reqsArr
    .filter((r) => {
      if (!r || typeof r !== "object") return false;
      const ro = r as Record<string, unknown>;
      return !ro.deletedAt && projectIds.has(String(ro.projectId || ""));
    })
    .map((rawReq) => {
      const r = rawReq as Record<string, unknown>;
      const cid = String(r.chatId || "");
      if (cid) validChatIds.add(cid);
      let cleanForkOrigin: Record<string, unknown> | undefined;
      if (r.forkOrigin && typeof r.forkOrigin === "object") {
        const fo = r.forkOrigin as Record<string, unknown>;
        const parentReqId = typeof fo.parentRequirementId === "string" ? fo.parentRequirementId.trim() : "";
        const parentCid = typeof fo.parentChatId === "string" ? fo.parentChatId.trim() : "";
        const forkMsgId = typeof fo.forkPointMessageId === "string" ? fo.forkPointMessageId.trim() : "";
        if ((parentReqId || parentCid) && forkMsgId) {
          cleanForkOrigin = {
            parentRequirementId: parentReqId,
            parentChatId: parentCid,
            parentTopicTitle: typeof fo.parentTopicTitle === "string" ? fo.parentTopicTitle.trim() : "",
            forkPointMessageId: forkMsgId,
            ...(typeof fo.forkPointSenderName === "string" && fo.forkPointSenderName.trim()
              ? { forkPointSenderName: fo.forkPointSenderName.trim() }
              : {}),
            ...(typeof fo.forkPointExcerpt === "string" && fo.forkPointExcerpt.trim()
              ? { forkPointExcerpt: fo.forkPointExcerpt.trim().slice(0, 160) }
              : {}),
            ...(typeof fo.forkedMessageCount === "number" && Number.isFinite(fo.forkedMessageCount)
              ? { forkedMessageCount: Math.max(0, Math.round(fo.forkedMessageCount)) }
              : {}),
            forkedAt: typeof fo.forkedAt === "string" ? fo.forkedAt.trim() : "",
          };
        }
      }
      return {
        id: r.id,
        projectId: r.projectId,
        groupId: r.groupId,
        title: r.title,
        icon: r.icon,
        status: r.status,
        chatId: cid,
        ...(cleanForkOrigin ? { forkOrigin: cleanForkOrigin } : {}),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    });

  if (Array.isArray(parsed.projectMemories)) {
    dst.projectMemories = parsed.projectMemories
      .filter((m) => {
        if (!m || typeof m !== "object") return false;
        const mo = m as Record<string, unknown>;
        return !mo.deletedAt && projectIds.has(String(mo.projectId || ""));
      })
      .map((rawMem) => {
        const m = rawMem as Record<string, unknown>;
        return {
          id: m.id,
          projectId: m.projectId,
          category: m.category,
          title: m.title,
          content: m.content,
          status: m.status,
          injectionMode: m.injectionMode,
          ...(Array.isArray(m.allowedBotIds) ? { allowedBotIds: [...m.allowedBotIds] } : {}),
          supersedesId: m.supersedesId ?? null,
          supersededById: m.supersededById ?? null,
          source: m.source ? JSON.parse(JSON.stringify(m.source)) : null,
          createdAt: m.createdAt,
          updatedAt: m.updatedAt,
        };
      });
  }

  return { sanitized: dst, validChatIds };
}

function captureCurrentMemoryWorkspaceImage(): InMemoryWorkspaceImage {
  const clonedRows = new Map<string, StoredMessageDTO[]>();
  for (const [cid, rows] of memoryMessageRowsByChat.entries()) {
    clonedRows.set(
      cid,
      rows.map((r) => ({ ...r })),
    );
  }
  return {
    stateJson: memoryStateJson,
    journal: new Map(memoryJournal),
    rowsByChat: clonedRows,
    ledgerLines: [...memoryUsageLedgerLines],
  };
}

function applyMemoryWorkspaceImage(img: InMemoryWorkspaceImage): void {
  memoryStateJson = img.stateJson;
  memoryJournal.clear();
  for (const [k, v] of img.journal.entries()) memoryJournal.set(k, v);
  memoryMessageRowsByChat.clear();
  for (const [cid, rows] of img.rowsByChat.entries()) {
    memoryMessageRowsByChat.set(
      cid,
      rows.map((r) => ({ ...r })),
    );
  }
  memoryUsageLedgerLines = [...img.ledgerLines];
  if (hasBrowserLocalStorage()) {
    if (memoryStateJson) {
      localStorage.setItem(LS_STATE_KEY, memoryStateJson);
    } else {
      localStorage.removeItem(LS_STATE_KEY);
    }
  }
}

export async function pickBackupSavePathNative(defaultFileName: string): Promise<string | null> {
  if (isTauriRuntime()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const selected = await save({
      title: msgText("selectBackupSavePath"),
      defaultPath: defaultFileName,
      filters: [{ name: msgText("moonstoneBackupFilter"), extensions: ["mbkp", "db"] }],
    });
    return typeof selected === "string" && selected.trim() ? selected.trim() : null;
  }
  return defaultFileName;
}

export async function pickBackupOpenPathNative(): Promise<string | null> {
  if (isTauriRuntime()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      directory: false,
      multiple: false,
      title: msgText("selectBackupOpenPath"),
      filters: [{ name: msgText("moonstoneBackupFilter"), extensions: ["mbkp", "db", "sqlite"] }],
    });
    return typeof selected === "string" && selected.trim() ? selected.trim() : null;
  }
  return null;
}

export async function inspectStorageFootprintNative(): Promise<StorageFootprintSummary> {
  if (isTauriRuntime()) {
    return tauriInvoke<StorageFootprintSummary>("inspect_storage_footprint");
  }
  const logical: LogicalStorageBreakdown = {
    workbenchConfigBytes: 0,
    chatMessagesBytes: 0,
    replyVersionsBytes: 0,
    attachmentsBytes: 0,
    gitSummariesBytes: 0,
    syncJournalBytes: 0,
    totalLogicalBytes: 0,
    projectCount: 0,
    topicCount: 0,
    messageCount: 0,
    versionCount: 0,
    attachmentCount: 0,
    inlineAttachmentCount: 0,
    metadataOnlyAttachmentCount: 0,
    reportCount: 0,
    pinnedCount: 0,
    syncPendingOpCount: memoryJournal.size,
  };

  if (memoryStateJson) {
    try {
      const wb = JSON.parse(memoryStateJson) as Record<string, unknown>;
      logical.projectCount = Array.isArray(wb.projects)
        ? wb.projects.filter((p) => !(p as Record<string, unknown>).deletedAt).length
        : 0;
      logical.topicCount = Array.isArray(wb.requirements)
        ? wb.requirements.filter((r) => !(r as Record<string, unknown>).deletedAt).length
        : 0;
      let syncSub = 0;
      for (const sk of [
        "syncConfig",
        "pendingSyncOps",
        "syncOutboxes",
        "deferredSyncPatches",
        "quarantinedSyncEventsBySpace",
      ]) {
        if (wb[sk] !== undefined) syncSub += JSON.stringify(wb[sk]).length;
      }
      logical.syncJournalBytes += syncSub;
      logical.workbenchConfigBytes = Math.max(0, memoryStateJson.length - syncSub);
    } catch {
      logical.workbenchConfigBytes = memoryStateJson.length;
    }
  }
  for (const jv of memoryJournal.values()) {
    logical.syncJournalBytes += jv.length;
  }
  for (const rows of memoryMessageRowsByChat.values()) {
    for (const row of rows) {
      const rowLen = row.payload_json.length;
      try {
        const m = JSON.parse(row.payload_json) as ChatMessage;
        if (m.deletedAt) continue;
        logical.messageCount += 1;
        if (m.pinned) logical.pinnedCount += 1;
        if (m.kind === "context_divider" && (m.summary || "").trim()) logical.reportCount += 1;
        let gitLen = m.buildDiffSummary ? JSON.stringify(m.buildDiffSummary).length : 0;
        let verLen = 0;
        if (Array.isArray(m.replyVersions)) {
          logical.versionCount += m.replyVersions.length;
          let verGit = 0;
          for (const v of m.replyVersions) {
            if (v.buildDiffSummary) verGit += JSON.stringify(v.buildDiffSummary).length;
          }
          gitLen += verGit;
          verLen = Math.max(0, JSON.stringify(m.replyVersions).length - verGit);
        }
        let attLen = 0;
        if (Array.isArray(m.attachments)) {
          logical.attachmentCount += m.attachments.length;
          for (const a of m.attachments) {
            if ((a.url || "").startsWith("data:")) logical.inlineAttachmentCount += 1;
            else logical.metadataOnlyAttachmentCount += 1;
          }
          attLen = JSON.stringify(m.attachments).length;
        }
        logical.replyVersionsBytes += verLen;
        logical.gitSummariesBytes += gitLen;
        logical.attachmentsBytes += attLen;
        logical.chatMessagesBytes += Math.max(0, rowLen - verLen - gitLen - attLen);
      } catch {
        logical.messageCount += 1;
        logical.chatMessagesBytes += rowLen;
      }
    }
  }
  logical.totalLogicalBytes =
    logical.workbenchConfigBytes +
    logical.chatMessagesBytes +
    logical.replyVersionsBytes +
    logical.attachmentsBytes +
    logical.gitSummariesBytes +
    logical.syncJournalBytes;

  const dbMainBytes = logical.totalLogicalBytes + 4096;
  const usageLedgerBytes = memoryUsageLedgerLines.reduce((s, l) => s + l.length + 1, 0);
  let restoredCopiesBytes = 0;
  for (const entry of memoryRestoredCopies.values()) {
    restoredCopiesBytes += entry.summary.diskBytes;
  }
  const isIsolatedCopy = memoryActiveCopyId !== null;
  const totalPhysicalBytes = isIsolatedCopy
    ? dbMainBytes + usageLedgerBytes
    : dbMainBytes + usageLedgerBytes + restoredCopiesBytes;

  return {
    isIsolatedCopy,
    activeCopyId: memoryActiveCopyId,
    physical: {
      dbMainBytes,
      dbWalBytes: 0,
      dbShmBytes: 0,
      dbTotalBytes: dbMainBytes,
      usageLedgerBytes,
      restoredCopiesBytes,
      restoredCopiesCount: memoryRestoredCopies.size,
      totalPhysicalBytes,
    },
    logical,
    inspectedAt: new Date().toISOString(),
  };
}

export async function createWorkbenchBackupNative(
  filePath: string,
  includeUsageLedger = false,
  allowPartial = false,
): Promise<BackupCreateResult> {
  if (isTauriRuntime()) {
    return tauriInvoke<BackupCreateResult>("create_workbench_backup", {
      filePath,
      includeUsageLedger,
      allowPartial,
    });
  }
  const cleanPath = filePath.trim();
  if (!cleanPath) throw new Error("Backup path must not be empty");
  if (memoryBackupsByPath.has(cleanPath)) {
    throw new Error("Target backup file already exists. Refusing to overwrite an existing backup.");
  }

  const { sanitized, validChatIds } = projectPortableWorkbenchFallback(memoryStateJson);
  const workbenchJson = JSON.stringify(sanitized);

  const outMessages: StoredMessageDTO[] = [];
  let replyVersionCount = 0;
  let reportCount = 0;
  let pinnedCount = 0;
  let degradedMessageCount = 0;
  const attStats: BackupAttachmentStats = {
    totalCount: 0,
    inlineDataCount: 0,
    metadataOnlyCount: 0,
    strippedExternalUrlCount: 0,
  };

  for (const [cid, rows] of memoryMessageRowsByChat.entries()) {
    if (cid.startsWith("grp:") && !validChatIds.has(cid)) continue;
    for (const row of rows) {
      if (
        memoryBackupFaultsForTests?.failAfterMessages !== undefined &&
        outMessages.length >= memoryBackupFaultsForTests.failAfterMessages
      ) {
        throw new Error("SIMULATED_MID_WRITE_FAILURE: disk write interrupted");
      }
      let parsedMsg: Record<string, unknown>;
      try {
        parsedMsg = JSON.parse(row.payload_json) as Record<string, unknown>;
      } catch (err) {
        if (!allowPartial) {
          throw new Error(`BACKUP_PARTIAL_CONFIRM_REQUIRED: degraded message ${row.id}`);
        }
        degradedMessageCount += 1;
        const fallbackPayload = JSON.stringify({
          id: row.id,
          chatId: row.chat_id,
          senderType: row.sender_type,
          senderName: row.sender_name,
          text: row.text,
          parseDegraded: true,
          parseDegradedReason: String(err),
          createdAt: row.created_at,
        });
        outMessages.push({ ...row, payload_json: fallbackPayload });
        continue;
      }
      if (parsedMsg.deletedAt) continue;

      const cleanMsg: Record<string, unknown> = {};
      for (const k of [
        "id",
        "chatId",
        "kind",
        "botId",
        "botHandle",
        "seqId",
        "senderType",
        "senderName",
        "senderAvatar",
        "senderColor",
        "text",
        "reasoning",
        "usage",
        "durationMs",
        "modelName",
        "triggerMessageId",
        "apiRecipients",
        "apiRecipientHandles",
        "replyTo",
        "reactions",
        "excludeFromContext",
        "manualExcludeFromContext",
        "activeVersionId",
        "activeVersionUpdatedAt",
        "activeVersionOpId",
        "adoptionRecord",
        "summary",
        "summaryMode",
        "summarySourceIds",
        "summaryEdited",
        "useAsContextAnchor",
        "compactedCount",
        "compactedByBotId",
        "compactedAt",
        "pinned",
        "parseDegraded",
        "parseDegradedReason",
        "createdAt",
        "updatedAt",
      ]) {
        if (parsedMsg[k] !== undefined && parsedMsg[k] !== null) {
          cleanMsg[k] = JSON.parse(JSON.stringify(parsedMsg[k]));
        }
      }
      if (parsedMsg.buildDiffSummary && typeof parsedMsg.buildDiffSummary === "object") {
        const bds: Record<string, unknown> = {
          ...(parsedMsg.buildDiffSummary as Record<string, unknown>),
          workDir: "",
        };
        delete bds.repoRoot;
        cleanMsg.buildDiffSummary = bds;
      }
      if (Array.isArray(parsedMsg.attachments)) {
        cleanMsg.attachments = parsedMsg.attachments.map((rawAtt) => {
          const a = (rawAtt || {}) as Record<string, unknown>;
          attStats.totalCount += 1;
          const url = typeof a.url === "string" ? a.url.trim() : "";
          const isInline = url.startsWith("data:");
          if (isInline) attStats.inlineDataCount += 1;
          else {
            attStats.metadataOnlyCount += 1;
            if (url) attStats.strippedExternalUrlCount += 1;
          }
          return {
            attachment_id: a.attachment_id,
            name: a.name,
            mime: a.mime,
            size: a.size,
            sha256: a.sha256,
            is_image: Boolean(a.is_image),
            created_at: a.created_at,
            url: isInline ? url : "",
          };
        });
      }
      if (Array.isArray(parsedMsg.replyVersions)) {
        const cleanVers = parsedMsg.replyVersions.map((rv) => {
          const v = { ...(rv as Record<string, unknown>) };
          if (v.buildDiffSummary && typeof v.buildDiffSummary === "object") {
            const vbds: Record<string, unknown> = {
              ...(v.buildDiffSummary as Record<string, unknown>),
              workDir: "",
            };
            delete vbds.repoRoot;
            v.buildDiffSummary = vbds;
          }
          return v;
        });
        replyVersionCount += cleanVers.length;
        cleanMsg.replyVersions = cleanVers;
      }
      if (cleanMsg.pinned) pinnedCount += 1;
      if (cleanMsg.kind === "context_divider" && typeof cleanMsg.summary === "string" && cleanMsg.summary.trim()) {
        reportCount += 1;
      }
      if (cleanMsg.parseDegraded) degradedMessageCount += 1;
      outMessages.push({
        ...row,
        payload_json: JSON.stringify(cleanMsg),
      });
    }
  }

  const ledgerLines = includeUsageLedger ? [...memoryUsageLedgerLines] : [];
  const rawBytesEstimate =
    workbenchJson.length +
    outMessages.reduce((s, m) => s + m.payload_json.length, 0) +
    ledgerLines.reduce((s, l) => s + l.length, 0) +
    4096;

  if (
    memoryBackupFaultsForTests?.availableBytes !== undefined &&
    memoryBackupFaultsForTests.availableBytes < rawBytesEstimate + 65536
  ) {
    throw new Error(
      `Insufficient free disk space on destination volume (available ${memoryBackupFaultsForTests.availableBytes} B).`,
    );
  }

  const contentSha256 = computeFallbackArchiveHash(workbenchJson, outMessages, ledgerLines);
  const projectsList = (sanitized.projects as unknown[]) || [];
  const reqsList = (sanitized.requirements as unknown[]) || [];
  const groupsList = (sanitized.groups as unknown[]) || [sanitized.group];
  const botsList = (sanitized.bots as unknown[]) || [];

  const manifest: BackupManifestV1 = {
    formatVersion: "moonstone.backup.v1",
    minReaderVersion: "1.2.5",
    appVersion: "1.3.4",
    createdAt: new Date().toISOString(),
    backupStatus: degradedMessageCount > 0 ? "partial" : "complete",
    contentSha256,
    includesUsageLedger: includeUsageLedger,
    projectCount: projectsList.length,
    groupCount: groupsList.length,
    topicCount: reqsList.length,
    messageCount: outMessages.length,
    replyVersionCount,
    reportCount,
    pinnedCount,
    modelCount: botsList.length,
    degradedMessageCount,
    usageLedgerRecordCount: ledgerLines.length,
    attachments: attStats,
    scope: buildScopeManifestFallback(includeUsageLedger),
  };

  memoryBackupsByPath.set(cleanPath, {
    manifest,
    workbenchJson,
    messages: outMessages,
    ledgerLines,
    rawBytesEstimate,
  });

  return {
    filePath: cleanPath,
    fileSizeBytes: rawBytesEstimate,
    manifest,
  };
}

function makeFallbackDiffMetric(current: number, backup: number): BackupDiffMetric {
  return { current, backup, delta: backup - current };
}

export async function inspectWorkbenchBackupNative(filePath: string): Promise<BackupInspectionResult> {
  if (isTauriRuntime()) {
    return tauriInvoke<BackupInspectionResult>("inspect_workbench_backup", { filePath });
  }
  const cleanPath = filePath.trim();
  const fileName = cleanPath.split(/[/\\]/).pop() || "backup.mbkp";
  const rec = memoryBackupsByPath.get(cleanPath);
  if (!rec) {
    return {
      filePath: cleanPath,
      fileName,
      fileSizeBytes: 0,
      canRestore: false,
      errorCode: "FILE_NOT_FOUND",
      errorMessage: `Backup file not found: ${cleanPath}`,
      sqliteQuickCheckOk: false,
      formatCompatible: false,
      checksumVerified: false,
      brokenLinkCount: 0,
      brokenLinks: [],
      manifest: null,
      diff: null,
    };
  }

  if (rec.manifest.formatVersion !== "moonstone.backup.v1") {
    return {
      filePath: cleanPath,
      fileName,
      fileSizeBytes: rec.rawBytesEstimate,
      canRestore: false,
      errorCode: "UNSUPPORTED_FORMAT_VERSION",
      errorMessage: `Unsupported formatVersion: ${rec.manifest.formatVersion}`,
      sqliteQuickCheckOk: true,
      formatCompatible: false,
      checksumVerified: false,
      brokenLinkCount: 0,
      brokenLinks: [],
      manifest: rec.manifest,
      diff: null,
    };
  }

  const verParts = rec.manifest.minReaderVersion.split(".").map((n) => Number(n) || 0);
  const capParts = [1, 2, 5];
  const requiresNewer =
    (verParts[0] || 0) > capParts[0] ||
    ((verParts[0] || 0) === capParts[0] && (verParts[1] || 0) > capParts[1]) ||
    ((verParts[0] || 0) === capParts[0] &&
      (verParts[1] || 0) === capParts[1] &&
      (verParts[2] || 0) > capParts[2]);
  if (requiresNewer) {
    return {
      filePath: cleanPath,
      fileName,
      fileSizeBytes: rec.rawBytesEstimate,
      canRestore: false,
      errorCode: "NEWER_APP_REQUIRED",
      errorMessage: `Backup requires Moonstone v${rec.manifest.minReaderVersion} or newer.`,
      sqliteQuickCheckOk: true,
      formatCompatible: false,
      checksumVerified: false,
      brokenLinkCount: 0,
      brokenLinks: [],
      manifest: rec.manifest,
      diff: null,
    };
  }

  const actualHash = computeFallbackArchiveHash(rec.workbenchJson, rec.messages, rec.ledgerLines);
  if (actualHash !== rec.manifest.contentSha256) {
    return {
      filePath: cleanPath,
      fileName,
      fileSizeBytes: rec.rawBytesEstimate,
      canRestore: false,
      errorCode: "CHECKSUM_MISMATCH",
      errorMessage: "Backup content SHA-256 checksum mismatch.",
      sqliteQuickCheckOk: true,
      formatCompatible: true,
      checksumVerified: false,
      brokenLinkCount: 0,
      brokenLinks: [],
      manifest: rec.manifest,
      diff: null,
    };
  }

  let wb: Record<string, unknown>;
  try {
    wb = JSON.parse(rec.workbenchJson) as Record<string, unknown>;
  } catch {
    return {
      filePath: cleanPath,
      fileName,
      fileSizeBytes: rec.rawBytesEstimate,
      canRestore: false,
      errorCode: "CORRUPT_WORKBENCH_JSON",
      errorMessage: "Corrupted workbench_v1 JSON.",
      sqliteQuickCheckOk: true,
      formatCompatible: true,
      checksumVerified: true,
      brokenLinkCount: 0,
      brokenLinks: [],
      manifest: rec.manifest,
      diff: null,
    };
  }

  const brokenLinks: string[] = [];
  const backupProjIds = new Set<string>();
  const backupTopicIds = new Set<string>();
  const backupReqChatIds = new Set<string>();
  for (const p of (wb.projects as Array<Record<string, unknown>>) || []) {
    if (typeof p.id === "string" && p.id) backupProjIds.add(p.id);
    else brokenLinks.push("project missing id");
  }
  for (const r of (wb.requirements as Array<Record<string, unknown>>) || []) {
    const rid = String(r.id || "");
    const pid = String(r.projectId || "");
    const cid = String(r.chatId || "");
    if (!backupProjIds.has(pid)) brokenLinks.push(`topic ${rid} missing project ${pid}`);
    backupTopicIds.add(rid);
    backupReqChatIds.add(cid);
  }
  for (const m of rec.messages) {
    if (m.chat_id.startsWith("grp:") && !backupReqChatIds.has(m.chat_id)) {
      brokenLinks.push(`message ${m.id} references missing chatId ${m.chat_id}`);
    }
    try {
      const mp = JSON.parse(m.payload_json) as ChatMessage;
      if (mp.activeVersionId) {
        const vids = new Set((mp.replyVersions || []).map((v) => v.versionId));
        if (!vids.has(mp.activeVersionId)) {
          brokenLinks.push(`message ${m.id} references missing activeVersionId ${mp.activeVersionId}`);
        }
      }
    } catch {
      brokenLinks.push(`message ${m.id} has invalid JSON`);
    }
  }
  if (brokenLinks.length > 0) {
    return {
      filePath: cleanPath,
      fileName,
      fileSizeBytes: rec.rawBytesEstimate,
      canRestore: false,
      errorCode: "BROKEN_REFERENCES",
      errorMessage: `Detected ${brokenLinks.length} broken reference(s).`,
      sqliteQuickCheckOk: true,
      formatCompatible: true,
      checksumVerified: true,
      brokenLinkCount: brokenLinks.length,
      brokenLinks,
      manifest: rec.manifest,
      diff: null,
    };
  }

  const curFp = await inspectStorageFootprintNative();
  const curWb = memoryStateJson ? (JSON.parse(memoryStateJson) as Record<string, unknown>) : {};
  const curProjIds = new Set<string>(
    ((curWb.projects as Array<Record<string, unknown>>) || [])
      .filter((p) => !p.deletedAt)
      .map((p) => String(p.id)),
  );
  const curTopicIds = new Set<string>(
    ((curWb.requirements as Array<Record<string, unknown>>) || [])
      .filter((r) => !r.deletedAt)
      .map((r) => String(r.id)),
  );
  const curModelsCount = Array.isArray(curWb.bots) ? curWb.bots.length : 0;

  const idDiff = (cur: Set<string>, bak: Set<string>): BackupDiffMetric => {
    let common = 0;
    for (const id of bak) if (cur.has(id)) common += 1;
    return {
      current: cur.size,
      backup: bak.size,
      delta: bak.size - cur.size,
      commonCount: common,
      onlyInBackupCount: bak.size - common,
      onlyInCurrentCount: cur.size - common,
    };
  };

  return {
    filePath: cleanPath,
    fileName,
    fileSizeBytes: rec.rawBytesEstimate,
    canRestore: true,
    errorCode: null,
    errorMessage: null,
    sqliteQuickCheckOk: true,
    formatCompatible: true,
    checksumVerified: true,
    brokenLinkCount: 0,
    brokenLinks: [],
    manifest: rec.manifest,
    diff: {
      projects: idDiff(curProjIds, backupProjIds),
      topics: idDiff(curTopicIds, backupTopicIds),
      messages: makeFallbackDiffMetric(curFp.logical.messageCount, rec.manifest.messageCount),
      replyVersions: makeFallbackDiffMetric(curFp.logical.versionCount, rec.manifest.replyVersionCount),
      reports: makeFallbackDiffMetric(curFp.logical.reportCount, rec.manifest.reportCount),
      pinnedMessages: makeFallbackDiffMetric(curFp.logical.pinnedCount, rec.manifest.pinnedCount),
      models: makeFallbackDiffMetric(curModelsCount, rec.manifest.modelCount),
    },
  };
}

export async function restoreWorkbenchBackupToCopyNative(
  filePath: string,
  label?: string,
): Promise<RestoredCopySummary> {
  if (isTauriRuntime()) {
    return tauriInvoke<RestoredCopySummary>("restore_workbench_backup_to_copy", {
      filePath,
      label: label?.trim() || null,
    });
  }
  const insp = await inspectWorkbenchBackupNative(filePath);
  if (!insp.canRestore || !insp.manifest) {
    throw new Error(insp.errorMessage || "Backup verification failed.");
  }
  const rec = memoryBackupsByPath.get(filePath.trim())!;
  if (
    memoryBackupFaultsForTests?.availableBytes !== undefined &&
    memoryBackupFaultsForTests.availableBytes < rec.rawBytesEstimate + 65536
  ) {
    throw new Error("Insufficient free disk space to create isolated restored copy.");
  }
  if (
    memoryBackupFaultsForTests?.failAfterMessages !== undefined &&
    rec.messages.length > memoryBackupFaultsForTests.failAfterMessages
  ) {
    throw new Error("SIMULATED_RESTORE_INTERRUPT: staging aborted");
  }

  const copyId = `copy_${Date.now()}_${nextMemoryCopySeq++}`;
  const { sanitized } = projectPortableWorkbenchFallback(rec.workbenchJson);
  sanitized.externalSendAckBotIds = [];
  sanitized.localProjectPaths = {};
  sanitized.pendingSyncOps = [];
  sanitized.syncOutboxes = {};
  sanitized.deferredSyncPatches = {};
  sanitized.quarantinedSyncEventsBySpace = {};
  sanitized.chatDraftsByChat = {};
  sanitized.syncConfig = {
    enabled: false,
    syncDir: "",
    deviceId: `restored_${copyId}`,
    e2eeEnabled: false,
    devRoots: [],
    watermarks: {},
  };

  const rowsByChat = new Map<string, StoredMessageDTO[]>();
  for (const m of rec.messages) {
    const arr = rowsByChat.get(m.chat_id) || [];
    arr.push({ ...m });
    rowsByChat.set(m.chat_id, arr);
  }

  const nowIso = new Date().toISOString();
  const summary: RestoredCopySummary = {
    copyId,
    label: label?.trim() || `${insp.fileName} (${nowIso.slice(0, 19).replace("T", " ")})`,
    sourceBackupFileName: insp.fileName,
    sourceBackupCreatedAt: insp.manifest.createdAt,
    restoredAt: nowIso,
    backupStatus: insp.manifest.backupStatus,
    projectCount: insp.manifest.projectCount,
    topicCount: insp.manifest.topicCount,
    messageCount: insp.manifest.messageCount,
    includesUsageLedger: insp.manifest.includesUsageLedger,
    contentSha256: insp.manifest.contentSha256,
    diskBytes: rec.rawBytesEstimate,
  };

  memoryRestoredCopies.set(copyId, {
    summary,
    workspace: {
      stateJson: JSON.stringify(sanitized),
      journal: new Map(),
      rowsByChat,
      ledgerLines: [...rec.ledgerLines],
    },
  });
  return { ...summary };
}

export async function listRestoredCopiesNative(): Promise<RestoredCopySummary[]> {
  if (isTauriRuntime()) {
    return tauriInvoke<RestoredCopySummary[]>("list_restored_copies");
  }
  return Array.from(memoryRestoredCopies.values())
    .map((v) => ({ ...v.summary }))
    .sort((a, b) => b.restoredAt.localeCompare(a.restoredAt));
}

export async function getActiveWorkspaceCopyNative(): Promise<ActiveWorkspaceCopyInfo> {
  if (isTauriRuntime()) {
    return tauriInvoke<ActiveWorkspaceCopyInfo>("get_active_workspace_copy");
  }
  const active = memoryActiveCopyId ? memoryRestoredCopies.get(memoryActiveCopyId) : undefined;
  return {
    isIsolatedCopy: Boolean(active),
    copy: active ? { ...active.summary } : null,
  };
}

export async function switchActiveWorkspaceCopyNative(
  copyId: string | null,
): Promise<ActiveWorkspaceCopyInfo> {
  if (isTauriRuntime()) {
    return tauriInvoke<ActiveWorkspaceCopyInfo>("switch_active_workspace_copy", {
      copyId: copyId?.trim() || null,
    });
  }
  if (browserLocks.size > 0) {
    throw new Error("Active project write lock held; finish or stop writable task before switching copies.");
  }
  const targetId = copyId?.trim() || null;

  // Save edits made in currently active workspace slot before switching
  if (memoryActiveCopyId) {
    const curCopy = memoryRestoredCopies.get(memoryActiveCopyId);
    if (curCopy) {
      curCopy.workspace = captureCurrentMemoryWorkspaceImage();
    }
  } else if (targetId) {
    memoryPrimarySnapshotWhenInCopy = captureCurrentMemoryWorkspaceImage();
  }

  if (!targetId) {
    if (memoryPrimarySnapshotWhenInCopy) {
      applyMemoryWorkspaceImage(memoryPrimarySnapshotWhenInCopy);
      memoryPrimarySnapshotWhenInCopy = null;
    }
    memoryActiveCopyId = null;
    return { isIsolatedCopy: false, copy: null };
  }

  const target = memoryRestoredCopies.get(targetId);
  if (!target) {
    throw new Error(`Restored copy not found: ${targetId}`);
  }
  memoryActiveCopyId = targetId;
  applyMemoryWorkspaceImage(target.workspace);
  return { isIsolatedCopy: true, copy: { ...target.summary } };
}

// ============================================================================
// DOC-01 Native Local PDF / DOCX Text Extraction Bridge
// ============================================================================

const MAX_DOC_EXTRACT_BYTES = 20 * 1024 * 1024;

let docExtractMockForTests:
  | ((input: { filePath?: string; fileName: string; sizeBytes?: number }) => Promise<ExtractedDocumentResult> | ExtractedDocumentResult)
  | null = null;

export function setDocExtractMockForTests(
  fn:
    | ((input: { filePath?: string; fileName: string; sizeBytes?: number }) => Promise<ExtractedDocumentResult> | ExtractedDocumentResult)
    | null,
): void {
  docExtractMockForTests = fn;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function pickAndExtractDocumentNative(
  dialogTitle = "Select PDF or DOCX Document",
): Promise<ExtractedDocumentResult | null> {
  if (docExtractMockForTests) {
    return docExtractMockForTests({ fileName: "mock.pdf" });
  }
  if (isTauriRuntime()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      directory: false,
      multiple: false,
      title: dialogTitle,
      filters: [{ name: "PDF / DOCX", extensions: ["pdf", "docx"] }],
    });
    if (!selected || typeof selected !== "string") {
      return null;
    }
    return tauriInvoke<ExtractedDocumentResult>("extract_local_document", {
      filePath: selected,
    });
  }

  if (typeof document === "undefined") return null;
  return new Promise<ExtractedDocumentResult | null>((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept =
      ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    input.style.display = "none";
    let settled = false;
    const cleanup = () => {
      window.removeEventListener("focus", onWindowFocus);
      input.remove();
    };
    const onWindowFocus = () => {
      window.setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          settled = true;
          cleanup();
          resolve(null);
        }
      }, 400);
    };
    input.addEventListener("change", () => {
      if (settled) return;
      settled = true;
      const file = input.files?.[0];
      cleanup();
      if (!file) {
        resolve(null);
        return;
      }
      extractDocumentFromFileNative(file).then(resolve, reject);
    });
    document.body.appendChild(input);
    window.addEventListener("focus", onWindowFocus);
    input.click();
  });
}

export async function extractDocumentFromFileNative(
  file: File,
): Promise<ExtractedDocumentResult> {
  if (docExtractMockForTests) {
    return docExtractMockForTests({ fileName: file.name, sizeBytes: file.size });
  }
  const lower = (file.name || "").trim().toLowerCase();
  const docKind = lower.endsWith(".pdf") ? "pdf" : lower.endsWith(".docx") ? "docx" : "unknown";
  if (docKind === "unknown") {
    return {
      status: "unsupported_format",
      docKind: "unknown",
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
      errorDetail: "Only .pdf and .docx documents are supported",
    };
  }
  if (file.size > MAX_DOC_EXTRACT_BYTES) {
    return {
      status: "file_too_large",
      docKind,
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
      errorDetail: "Document exceeds 20 MB local extraction limit",
    };
  }
  if (file.size === 0) {
    return {
      status: "corrupted",
      docKind,
      fileName: file.name,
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
      errorDetail: "Document file is empty",
    };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isTauriRuntime()) {
    return tauriInvoke<ExtractedDocumentResult>("extract_document_bytes", {
      fileName: file.name,
      dataBase64: uint8ToBase64(bytes),
    });
  }
  // Browser / headless fallback: inspect basic encryption/header markers when Tauri native backend is unavailable
  if (
    docKind === "docx" &&
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  ) {
    return {
      status: "encrypted",
      docKind: "docx",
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
      errorDetail: "Encrypted Office document",
    };
  }
  return {
    status: "corrupted",
    docKind,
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
    errorDetail: "Native desktop runtime required for PDF/DOCX extraction",
  };
}

// ============================================================================
// TASK-03: Pre-Write Minimal Execution Record Persistence & Restart Recovery
// ============================================================================

const memoryWriteTaskRecords = new Map<string, WriteTaskRecord>();
let writeTaskPersistFaultForTests: "prepare" | "dispatch" | null = null;

export function setWriteTaskPersistFaultForTests(
  fault: "prepare" | "dispatch" | null,
): void {
  writeTaskPersistFaultForTests = fault;
}

function insertBrowserRecoveryLock(rec: WriteTaskRecord): void {
  const recoveryLease = `${RECOVERY_LEASE_PREFIX}${rec.attemptId}`;
  const effectivePaths =
    rec.writeDirs.length > 0 ? [...rec.writeDirs] : rec.workDir ? [rec.workDir] : [];
  const existing = browserLocks.get(rec.projectId);
  if (existing) {
    existing.leases.add(recoveryLease);
    const mergedPaths = Array.from(
      new Set([...(existing.lock.write_paths || []), ...effectivePaths]),
    );
    existing.lock = {
      ...existing.lock,
      lease_id: recoveryLease,
      write_paths: mergedPaths,
      conflict_kind: "unverified_write_recovery",
    };
    return;
  }
  browserLocks.set(rec.projectId, {
    lock: {
      project_id: rec.projectId,
      ...(rec.projectName ? { project_name: rec.projectName } : {}),
      requirement_id: rec.requirementId,
      requirement_title: rec.requirementTitle,
      acquired_at: rec.startedAt,
      lease_id: recoveryLease,
      write_paths: effectivePaths,
      conflict_kind: "unverified_write_recovery",
    },
    leases: new Set([recoveryLease]),
  });
}

function releaseSpecificBrowserLease(projectId: string, leaseId: string): void {
  if (!projectId || !leaseId) return;
  const existing = browserLocks.get(projectId);
  if (!existing) return;
  existing.leases.delete(leaseId);
  if (existing.leases.size === 0) {
    browserLocks.delete(projectId);
    return;
  }
  if (existing.lock.lease_id === leaseId) {
    const remaining = Array.from(existing.leases);
    existing.lock = {
      ...existing.lock,
      lease_id: remaining[remaining.length - 1],
      conflict_kind: browserEntryHasRecoveryLease(existing)
        ? "unverified_write_recovery"
        : undefined,
    };
  }
}

/**
 * Simulates process termination + fresh startup recovery in Node unit tests
 * (mirrors `task_records::reconcile_unfinished_writes_on_startup` in Rust).
 */
export function simulateAppRestartForWriteTasksInTests(): WriteTaskRecord[] {
  browserLocks.clear();
  const now = new Date().toISOString();
  const protectedRecords: WriteTaskRecord[] = [];

  for (const [attemptId, rec] of memoryWriteTaskRecords.entries()) {
    if (
      rec.phase === "completed" ||
      rec.phase === "failed" ||
      rec.phase === "cancelled" ||
      rec.phase === "aborted_pre_dispatch"
    ) {
      continue;
    }
    if (rec.phase === "prepared") {
      memoryWriteTaskRecords.set(attemptId, {
        ...rec,
        phase: "aborted_pre_dispatch",
        leaseId: "",
        lastEvidence: "aborted_before_dispatch_on_restart",
        terminalRecordedAt: now,
        updatedAt: now,
      });
      continue;
    }
    const recoveryLease = `${RECOVERY_LEASE_PREFIX}${rec.attemptId}`;
    const evidence =
      rec.phase === "unknown" && rec.lastEvidence
        ? rec.lastEvidence
        : `unverified_after_restart_from_${rec.phase}`;
    const updated: WriteTaskRecord = {
      ...rec,
      phase: "unknown",
      leaseId: recoveryLease,
      lastEvidence: evidence,
      updatedAt: now,
    };
    memoryWriteTaskRecords.set(attemptId, updated);
    insertBrowserRecoveryLock(updated);
    protectedRecords.push({ ...updated, writeDirs: [...updated.writeDirs] });
  }

  return protectedRecords;
}

export async function prepareWriteTaskAttemptNative(
  rawInput: PrepareWriteTaskInput,
): Promise<WriteTaskRecord> {
  const input = sanitizePrepareWriteTaskInput(rawInput);
  if (isTauriRuntime()) {
    return tauriInvoke<WriteTaskRecord>("prepare_write_task_attempt", { input });
  }
  if (memoryActiveCopyId !== null) {
    throw new Error("Write execution is disabled while viewing an isolated backup copy");
  }
  if (writeTaskPersistFaultForTests === "prepare") {
    throw new Error("Simulated write task SQLite persistence failure during prepare");
  }
  if (memoryWriteTaskRecords.has(input.attemptId)) {
    throw new Error(`Duplicate write task attemptId '${input.attemptId}'`);
  }
  const now = new Date().toISOString();
  const record: WriteTaskRecord = {
    attemptId: input.attemptId,
    taskId: input.taskId,
    attemptSeq: input.attemptSeq ?? 1,
    projectId: input.projectId,
    projectName: input.projectName || "",
    chatId: input.chatId,
    requirementId: input.requirementId,
    requirementTitle: input.requirementTitle || "",
    botId: input.botId,
    botName: input.botName || "",
    provider: input.provider || "",
    stepId: input.stepId || "chat_write",
    stepLabel: input.stepLabel || "",
    rwMode: "write",
    phase: "prepared",
    leaseId: "",
    workDir: input.workDir,
    writeDirs: [...input.writeDirs],
    requestId: "",
    pid: null,
    processStartedAt: null,
    lastEvidence: "prepared_awaiting_dispatch",
    terminalRecordedAt: null,
    startedAt: now,
    updatedAt: now,
  };
  memoryWriteTaskRecords.set(record.attemptId, record);
  return { ...record, writeDirs: [...record.writeDirs] };
}

export async function beginWriteTaskDispatchNative(
  attemptId: string,
  leaseId: string,
  requestId: string,
): Promise<WriteTaskRecord> {
  if (isTauriRuntime()) {
    return tauriInvoke<WriteTaskRecord>("begin_write_task_dispatch", {
      attemptId,
      leaseId,
      requestId,
    });
  }
  if (memoryActiveCopyId !== null) {
    throw new Error("Write execution is disabled while viewing an isolated backup copy");
  }
  if (writeTaskPersistFaultForTests === "dispatch") {
    throw new Error("Simulated write task SQLite persistence failure before dispatch");
  }
  const existing = memoryWriteTaskRecords.get(attemptId.trim());
  if (!existing) {
    throw new Error(`Write task attempt '${attemptId}' not found`);
  }
  if (existing.phase !== "prepared" || existing.terminalRecordedAt !== null) {
    throw new Error(
      `Write task attempt '${attemptId}' cannot transition to dispatching from '${existing.phase}'`,
    );
  }
  const updated: WriteTaskRecord = {
    ...existing,
    phase: "dispatching",
    leaseId: leaseId.trim(),
    requestId: requestId.trim(),
    lastEvidence: "dispatch_persisted_before_send",
    updatedAt: new Date().toISOString(),
  };
  memoryWriteTaskRecords.set(updated.attemptId, updated);
  return { ...updated, writeDirs: [...updated.writeDirs] };
}

export async function markWriteTaskRunningNative(
  attemptId: string,
  pid?: number | null,
  processStartedAt?: string | null,
): Promise<WriteTaskRecord | null> {
  if (isTauriRuntime()) {
    return tauriInvoke<WriteTaskRecord | null>("mark_write_task_running", {
      attemptId,
      pid: typeof pid === "number" && pid > 0 ? pid : null,
      processStartedAt: processStartedAt || null,
    });
  }
  if (memoryActiveCopyId !== null) return null;
  const existing = memoryWriteTaskRecords.get(attemptId.trim());
  if (!existing) return null;
  if (existing.phase !== "dispatching" && existing.phase !== "running") {
    return null;
  }
  const updated: WriteTaskRecord = {
    ...existing,
    phase: "running",
    pid: typeof pid === "number" && pid > 0 ? pid : existing.pid,
    processStartedAt: processStartedAt || existing.processStartedAt,
    lastEvidence: "running_stream_active",
    updatedAt: new Date().toISOString(),
  };
  memoryWriteTaskRecords.set(updated.attemptId, updated);
  return { ...updated, writeDirs: [...updated.writeDirs] };
}

export async function finalizeWriteTaskAttemptNative(
  attemptId: string,
  outcomePhase: Extract<WriteTaskPhase, "completed" | "failed" | "cancelled" | "unknown">,
  evidence = "",
): Promise<FinalizeWriteAttemptOutcome> {
  if (isTauriRuntime()) {
    return tauriInvoke<FinalizeWriteAttemptOutcome>("finalize_write_task_attempt", {
      attemptId,
      outcomePhase,
      evidence: evidence || null,
    });
  }
  if (memoryActiveCopyId !== null) {
    throw new Error("Write execution is disabled while viewing an isolated backup copy");
  }
  const existing = memoryWriteTaskRecords.get(attemptId.trim());
  if (!existing) {
    throw new Error(`Write task attempt '${attemptId}' not found`);
  }
  if (
    existing.terminalRecordedAt !== null ||
    existing.phase === "completed" ||
    existing.phase === "failed" ||
    existing.phase === "cancelled" ||
    existing.phase === "aborted_pre_dispatch" ||
    (existing.phase === "unknown" && outcomePhase !== "unknown")
  ) {
    return {
      applied: false,
      record: { ...existing, writeDirs: [...existing.writeDirs] },
    };
  }
  const now = new Date().toISOString();
  if (outcomePhase === "unknown") {
    const recLease = `${RECOVERY_LEASE_PREFIX}${existing.attemptId}`;
    if (existing.leaseId && existing.leaseId !== recLease) {
      releaseSpecificBrowserLease(existing.projectId, existing.leaseId);
    }
    const updated: WriteTaskRecord = {
      ...existing,
      phase: "unknown",
      leaseId: recLease,
      lastEvidence: evidence || existing.lastEvidence || "unknown_write_outcome",
      updatedAt: now,
    };
    memoryWriteTaskRecords.set(updated.attemptId, updated);
    insertBrowserRecoveryLock(updated);
    return {
      applied: true,
      record: { ...updated, writeDirs: [...updated.writeDirs] },
    };
  }

  const updated: WriteTaskRecord = {
    ...existing,
    phase: outcomePhase,
    lastEvidence: evidence || outcomePhase,
    terminalRecordedAt: now,
    updatedAt: now,
  };
  memoryWriteTaskRecords.set(updated.attemptId, updated);
  if (existing.leaseId) {
    releaseSpecificBrowserLease(existing.projectId, existing.leaseId);
  }
  releaseSpecificBrowserLease(existing.projectId, `${RECOVERY_LEASE_PREFIX}${existing.attemptId}`);
  return {
    applied: true,
    record: { ...updated, writeDirs: [...updated.writeDirs] },
  };
}

export async function inspectUnverifiedWriteAttemptNative(
  attemptId: string,
): Promise<UnverifiedWriteInspection> {
  if (isTauriRuntime()) {
    return tauriInvoke<UnverifiedWriteInspection>("inspect_unverified_write_attempt", {
      attemptId,
    });
  }
  const existing = memoryWriteTaskRecords.get(attemptId.trim());
  if (!existing) {
    throw new Error(`Write task attempt '${attemptId}' not found`);
  }
  return {
    attemptId: existing.attemptId,
    phase: existing.phase,
    pidStatus: existing.pid ? "pid_not_running" : "not_recorded",
    workDirExists: Boolean(existing.workDir),
    gitBranch: null,
    gitChangedFiles: [],
    gitFilteredSensitiveCount: 0,
    inspectedAt: new Date().toISOString(),
  };
}

export async function resolveUnverifiedWriteAttemptNative(
  attemptId: string,
  resolution: UnverifiedWriteResolution,
  note = "",
): Promise<FinalizeWriteAttemptOutcome> {
  if (isTauriRuntime()) {
    return tauriInvoke<FinalizeWriteAttemptOutcome>("resolve_unverified_write_attempt", {
      attemptId,
      resolution,
      note: note || null,
    });
  }
  if (memoryActiveCopyId !== null) {
    throw new Error("Write execution is disabled while viewing an isolated backup copy");
  }
  const existing = memoryWriteTaskRecords.get(attemptId.trim());
  if (!existing) {
    throw new Error(`Write task attempt '${attemptId}' not found`);
  }
  if (existing.terminalRecordedAt !== null || existing.phase !== "unknown") {
    return {
      applied: false,
      record: { ...existing, writeDirs: [...existing.writeDirs] },
    };
  }
  const targetPhase: WriteTaskPhase =
    resolution === "mark_failed_and_unlock" ? "failed" : "cancelled";
  const now = new Date().toISOString();
  const cleanNote = note.trim();
  const updated: WriteTaskRecord = {
    ...existing,
    phase: targetPhase,
    lastEvidence: cleanNote
      ? `manually_verified_${targetPhase}:${cleanNote}`
      : `manually_verified_${targetPhase}`,
    terminalRecordedAt: now,
    updatedAt: now,
  };
  memoryWriteTaskRecords.set(updated.attemptId, updated);
  if (existing.leaseId) {
    releaseSpecificBrowserLease(existing.projectId, existing.leaseId);
  }
  releaseSpecificBrowserLease(existing.projectId, `${RECOVERY_LEASE_PREFIX}${existing.attemptId}`);
  return {
    applied: true,
    record: { ...updated, writeDirs: [...updated.writeDirs] },
  };
}

export async function listWriteTaskRecordsNative(
  includeRecentTerminal = false,
): Promise<WriteTaskRecord[]> {
  if (isTauriRuntime()) {
    return tauriInvoke<WriteTaskRecord[]>("list_write_task_records", {
      includeRecentTerminal,
    });
  }
  if (memoryActiveCopyId !== null) {
    return [];
  }
  const out: WriteTaskRecord[] = [];
  for (const rec of memoryWriteTaskRecords.values()) {
    const unfinished =
      rec.phase === "prepared" ||
      rec.phase === "dispatching" ||
      rec.phase === "running" ||
      rec.phase === "unknown";
    if (includeRecentTerminal || unfinished) {
      out.push({ ...rec, writeDirs: [...rec.writeDirs] });
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
