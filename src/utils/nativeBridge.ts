import { msgText, nativeError, diagnostic } from "../i18n/messages.ts";
import type {
  ApiChatChunkEvent,
  ApiChatResult,
  ApiImageInput,
  ApiProfile,
  AppUpdateCheckInfo,
  AppUpdateProgressPayload,
  BotUsageRecordInput,
  ChatMessage,
  SyncOpRecord,
  CloudSyncCandidate,
  DetectedExtensionPaths,
  DiscoveredAiProject,
  DiscoveredLocalBot,
  ExtensionsConfig,
  GitContextSnapshot,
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
  SyncPullResult,
  UsageLedgerSummary,
  WindowZoomMetrics,
} from "@/types/workbench";

interface StoredMessageDTO {
  id: string;
  chat_id: string;
  bot_id: string;
  seq_id: number;
  sender_type: string;
  sender_name: string;
  text: string;
  payload_json: string;
  created_at: string;
}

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

export async function loadLocalBotToken(secretId: string): Promise<string> {
  if (!isTauriRuntime() || !secretId) return "";
  return tauriInvoke<string>("load_local_bot_token", { secretId });
}

export async function requestApiChat(
  profile: ApiProfile,
  messages: { role: "system" | "user" | "assistant"; content: string; images?: ApiImageInput[] }[],
  requestId: string,
  onChunk?: (chunk: ApiChatChunkEvent) => void,
  workDir?: string,
  enableMcp?: boolean,
  isCurrent?: () => boolean,
): Promise<ApiChatResult> {
  if (!isTauriRuntime() || !onChunk) {
    return tauriInvoke<ApiChatResult>("api_chat", {
      profile,
      messages,
      requestId,
      workDir: workDir || null,
      enableMcp: Boolean(enableMcp),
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
      enableMcp: Boolean(enableMcp),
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
  targetKind: "extensions_config" | "mcp_config" | "skills_dir",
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

export async function loadWorkbenchState(): Promise<PersistedWorkbenchState | null> {
  if (isTauriRuntime()) {
    const raw = await tauriInvoke<string | null>("load_workbench_state");
    return raw ? (JSON.parse(raw) as PersistedWorkbenchState) : null;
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
  localStorage.setItem(LS_STATE_KEY, json);
}

type JournalEntry = { spaceKey: string; op: SyncOpRecord };
const journalPrefix = LS_STATE_KEY + ":outbox:";

export async function loadSyncJournal(): Promise<JournalEntry[]> {
  if (isTauriRuntime()) {
    const rows = await tauriInvoke<string[]>("pending_sync_ops");
    return rows.map((row) => JSON.parse(row));
  }
  return Object.keys(localStorage)
    .filter((key) => key.startsWith(journalPrefix))
    .map((key) => JSON.parse(localStorage.getItem(key)!));
}

export async function ackSyncJournal(ids: string[]): Promise<void> {
  if (isTauriRuntime()) return tauriInvoke<void>("ack_sync_ops", { ids });
  for (const id of ids) localStorage.removeItem(journalPrefix + id);
}

function saveBrowserJournal(ops: JournalEntry[]): void {
  for (const entry of ops) {
    localStorage.setItem(journalPrefix + entry.op.opId, JSON.stringify(entry));
  }
}

export async function persistMessage(msg: ChatMessage, ops: JournalEntry[] = []): Promise<boolean> {
  const dto: StoredMessageDTO = {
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
  if (isTauriRuntime()) {
    return tauriInvoke<boolean>("upsert_message", { message: dto, ops });
  }
  const key = LS_MSGS_PREFIX + msg.chatId;
  const list: ChatMessage[] = JSON.parse(localStorage.getItem(key) || "[]");
  if (msg.botId && msg.seqId && list.some((m) => m.id !== msg.id && m.botId === msg.botId && m.seqId === msg.seqId)) {
    return false;
  }
  const idx = list.findIndex((m) => m.id === msg.id);
  if (idx >= 0) {
    list[idx] = msg;
  } else {
    list.push(msg);
  }
  localStorage.setItem(key, JSON.stringify(list.slice(-1000)));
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
  const lists = await Promise.all(chatIds.map((id) => loadMessagesForChat(id)));
  return lists.flat().filter((m) => wanted.has(m.id));
}

export async function loadMessagesForChat(chatId: string, limit = 500): Promise<ChatMessage[]> {
  if (isTauriRuntime()) {
    const rows = await tauriInvoke<StoredMessageDTO[]>("list_messages", { chatId, limit });
    return rows.map((r) => {
      try {
        return JSON.parse(r.payload_json) as ChatMessage;
      } catch {
        return {
          id: r.id,
          chatId: r.chat_id,
          botId: r.bot_id || undefined,
          seqId: r.seq_id || undefined,
          senderType: (r.sender_type as ChatMessage["senderType"]) || "bot",
          senderName: r.sender_name,
          text: r.text,
          createdAt: r.created_at,
        };
      }
    });
  }
  const key = LS_MSGS_PREFIX + chatId;
  let raw = localStorage.getItem(key);
  if (!raw) {
    raw = localStorage.getItem(LEGACY_LS_MSGS_PREFIX + chatId);
    if (raw) localStorage.setItem(key, raw);
  }
  return JSON.parse(raw || "[]") as ChatMessage[];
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
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(LS_MSGS_PREFIX)) continue;
    const cid = key.slice(LS_MSGS_PREFIX.length);
    if (chatId && cid !== chatId) continue;
    const msgs: ChatMessage[] = JSON.parse(localStorage.getItem(key) || "[]");
    for (const m of msgs) {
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
  return hits.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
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

export async function acquireProjectWriteLock(
  projectId: string,
  requirementId: string,
  requirementTitle: string,
  force = false,
): Promise<{ acquired: boolean; holder?: ProjectWriteLock }> {
  if (isTauriRuntime()) {
    const res = await tauriInvoke<{ acquired: boolean; holder: ProjectWriteLock | null }>(
      "acquire_project_write_lock",
      { projectId, requirementId, requirementTitle, force },
    );
    return { acquired: res.acquired, holder: res.holder ?? undefined };
  }
  const existing = browserLocks.get(projectId);
  if (existing && existing.lock.requirement_id !== requirementId && !force) {
    return { acquired: false, holder: { ...existing.lock } };
  }
  const leaseId = `lease_b_${nextBrowserLeaseSeq++}`;
  if (existing && existing.lock.requirement_id === requirementId) {
    existing.leases.add(leaseId);
    existing.lock = {
      ...existing.lock,
      requirement_title: requirementTitle,
      lease_id: leaseId,
    };
    return { acquired: true, holder: { ...existing.lock } };
  }
  const lock: ProjectWriteLock = {
    project_id: projectId,
    requirement_id: requirementId,
    requirement_title: requirementTitle,
    acquired_at: new Date().toISOString(),
    lease_id: leaseId,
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
  if (requirementId === "*") {
    browserLocks.delete(projectId);
    return;
  }
  const existing = browserLocks.get(projectId);
  if (!existing || existing.lock.requirement_id !== requirementId) {
    return;
  }
  const cleanLease = leaseId?.trim();
  if (cleanLease) {
    existing.leases.delete(cleanLease);
    if (existing.leases.size === 0) {
      browserLocks.delete(projectId);
    } else if (existing.lock.lease_id === cleanLease) {
      const remaining = Array.from(existing.leases);
      existing.lock = { ...existing.lock, lease_id: remaining[remaining.length - 1] };
    }
  } else {
    browserLocks.delete(projectId);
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

export async function discoverLocalBots(): Promise<DiscoveredLocalBot[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return tauriInvoke<DiscoveredLocalBot[]>("discover_local_bots");
}

export async function startLocalBot(exePath: string, workDir: string): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error(msgText("useTheDesktopAppToStartLocal"));
  }
  await tauriInvoke<void>("start_local_bot", { exePath, workDir });
}

export async function setLocalBotAutostart(
  exePath: string,
  workDir: string,
  enable: boolean,
): Promise<boolean> {
  if (!isTauriRuntime()) {
    throw new Error(msgText("useTheDesktopAppToConfigureStartup"));
  }
  return tauriInvoke<boolean>("set_local_bot_autostart", { exePath, workDir, enable });
}

export async function readLocalBotLog(logPath: string, tailBytes = 32768): Promise<string> {
  if (!isTauriRuntime()) {
    return msgText("logsDesktopRequired");
  }
  return tauriInvoke<string>("read_local_bot_log", { logPath, tailBytes });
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
  localStorage.removeItem(LS_MSGS_PREFIX + chatId);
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
  const key = LS_MSGS_PREFIX + chatId;
  const list: ChatMessage[] = JSON.parse(localStorage.getItem(key) || "[]");
  const idSet = new Set(cleanIds);
  const remaining = list.filter((m) => !idSet.has(m.id));
  localStorage.setItem(key, JSON.stringify(remaining));
  saveBrowserJournal(ops);
  return list.length - remaining.length;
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

export async function getAppVersionNative(fallback = "1.1.1"): Promise<string> {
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

export async function checkAppUpdateNative(currentFallback = "1.1.1"): Promise<AppUpdateCheckInfo> {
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

export async function setCloseToTrayNative(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("set_close_to_tray", { enabled });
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
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("sync_write_device_state", { syncDir, deviceId, statePayload });
}

export async function syncAppendDeviceOpsNative(
  syncDir: string,
  deviceId: string,
  opsFile: string,
  lines: string[],
): Promise<number> {
  if (!isTauriRuntime() || lines.length === 0) return 0;
  return tauriInvoke<number>("sync_append_device_ops", { syncDir, deviceId, opsFile, lines });
}

export async function syncPullRemoteChangesNative(
  syncDir: string,
  localDeviceId: string,
  watermarks: Record<string, number>,
): Promise<SyncPullResult> {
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
