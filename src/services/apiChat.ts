import { msgText, currentLocale } from "../i18n/messages.ts";
import type {
  ApiChatUsage,
  ApiImageInput,
  ApiProfile,
  ChatMessage,
  SystemPromptPreset,
  UiLocale,
  WindowZoomMetrics,
} from "@/types/workbench";

export const directEngines = {
  codex: "Codex", antigravity: "Antigravity", grok: "Grok", opencode: "OpenCode",
} as const;

export const SYSTEM_PROMPT_PRESETS: SystemPromptPreset[] = [
  { id: "none", get label() { return msgText("defaultNoPreset"); }, prompt: "" },
  {
    id: "reviewer",
    get label() { return msgText("codeReviewer"); },
    get prompt() { return msgText("reviewerPrompt"); },
  },
  {
    id: "architect",
    get label() { return msgText("systemArchitect"); },
    get prompt() { return msgText("architectPrompt"); },
  },
  {
    id: "concise",
    get label() { return msgText("conciseAnswers"); },
    get prompt() { return msgText("concisePrompt"); },
  },
  {
    id: "translator",
    get label() { return msgText("bilingualTranslator"); },
    get prompt() { return msgText("translationPrompt"); },
  },
];

const SUPPORTED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const SUPPORTED_TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".log", ".json", ".jsonl", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf",
  ".csv", ".tsv", ".xml", ".html", ".htm", ".css", ".scss", ".less", ".svg",
  ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".vue", ".svelte",
  ".rs", ".py", ".go", ".java", ".kt", ".swift", ".c", ".h", ".cpp", ".hpp", ".cc", ".cs",
  ".rb", ".php", ".sh", ".bash", ".zsh", ".ps1", ".bat", ".cmd", ".sql", ".graphql",
]);

export function isSupportedImageFile(mime?: string): boolean {
  return SUPPORTED_IMAGE_MIMES.has((mime ?? "").trim().toLowerCase());
}

export function isSupportedTextFile(fileName: string, mime?: string): boolean {
  const m = (mime ?? "").trim().toLowerCase();
  if (
    m.startsWith("text/") ||
    m === "application/json" ||
    m === "application/xml" ||
    m === "application/javascript" ||
    m === "application/typescript" ||
    m === "application/x-yaml"
  ) {
    return true;
  }
  const lower = fileName.trim().toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot >= 0 && SUPPORTED_TEXT_EXTENSIONS.has(lower.slice(dot))) {
    return true;
  }
  return lower === "dockerfile" || lower === "makefile" || lower.endsWith(".gitignore");
}

export function buildAttachmentTextBlock(name: string, content: string): string {
  const cleanName = name.replace(/[\r\n`]/g, "_");
  let maxRun = 2;
  for (const m of content.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  const fence = "`".repeat(maxRun + 1);
  return msgText("attachment", cleanName, fence, content, fence);
}

export function extractAtFileMentions(text: string, knownBotHandles: Iterable<string>): string[] {
  const botSet = new Set(Array.from(knownBotHandles, (h) => h.trim().toLowerCase()).filter(Boolean));
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /(?:^|[\s，。！？、：(\[「【])@([^\s@"'`<>()[\]{}，。！？、：；]+)/gu;
  for (const match of text.matchAll(re)) {
    const token = match[1].trim();
    if (!token) continue;
    const lower = token.toLowerCase();
    if (botSet.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    out.push(token);
  }
  return out;
}

function createAttachmentBlockRegex(): RegExp {
  return /(?:附件文件|Attachment) `([^`\n]+)`[：:]\n(`{3,})\n([\s\S]*?)\n\2(?=\n|$)/g;
}

export type MessageTextSegment =
  | { kind: "text"; content: string }
  | {
      kind: "attachment";
      name: string;
      content: string;
      preview: string;
      totalLines: number;
      hiddenLines: number;
      truncated: boolean;
    };

export function splitAttachmentTextBlocks(text: string, previewLineLimit = 6): MessageTextSegment[] {
  if (!text) return [];
  if (!/(?:附件文件|Attachment) `/.test(text)) {
    return [{ kind: "text", content: text }];
  }

  const limit = Math.max(1, previewLineLimit);
  const blockRe = createAttachmentBlockRegex();
  const segments: MessageTextSegment[] = [];
  let cursor = 0;

  for (const match of text.matchAll(blockRe)) {
    const start = match.index ?? -1;
    if (start < 0) continue;
    if (start > cursor) {
      const chunk = text.slice(cursor, start);
      if (chunk.trim()) {
        segments.push({ kind: "text", content: chunk });
      }
    }
    const name = match[1].trim();
    const content = match[3] ?? "";
    const lines = content.split(/\r?\n/);
    const totalLines = lines.length;
    const truncated = totalLines > limit;
    const hiddenLines = Math.max(0, totalLines - limit);
    const preview = truncated ? lines.slice(0, limit).join("\n") : content;
    segments.push({
      kind: "attachment",
      name,
      content,
      preview,
      totalLines,
      hiddenLines,
      truncated,
    });
    cursor = start + match[0].length;
  }

  if (segments.length === 0) {
    return [{ kind: "text", content: text }];
  }
  if (cursor < text.length) {
    const tail = text.slice(cursor);
    if (tail.trim()) {
      segments.push({ kind: "text", content: tail });
    }
  }
  return segments;
}

export function stripAttachmentTextBlocks(text: string): string {
  if (!text || !/(?:附件文件|Attachment) `/.test(text)) return text;
  const stripped = text.replace(createAttachmentBlockRegex(), "").replace(/\n{3,}/g, "\n\n").trim();
  return stripped || text;
}

export function dedupeAttachmentBlocksInTurns(turns: ApiTurnPayload[]): ApiTurnPayload[] {
  const seenFiles = new Set<string>();
  const cloned = turns.map((t) => ({ ...t }));
  const blockRe = createAttachmentBlockRegex();

  for (let i = cloned.length - 1; i >= 0; i -= 1) {
    const turn = cloned[i];
    if (turn.role !== "user" || !/(?:附件文件|Attachment) `/.test(turn.content)) continue;
    const matches = Array.from(turn.content.matchAll(blockRe));
    if (matches.length === 0) continue;

    let updated = turn.content;
    for (let j = matches.length - 1; j >= 0; j -= 1) {
      const m = matches[j];
      const name = m[1].trim();
      const key = name.toLowerCase();
      const start = m.index ?? -1;
      if (start < 0) continue;
      if (seenFiles.has(key)) {
        const placeholder = msgText("duplicateDocumentOmittedUseTheLatestFull", name);
        updated = `${updated.slice(0, start)}${placeholder}${updated.slice(start + m[0].length)}`;
      } else {
        seenFiles.add(key);
      }
    }
    turn.content = updated;
  }

  return cloned;
}

export function isDirect(provider: string): provider is keyof typeof directEngines {
  return Object.hasOwn(directEngines, provider);
}

export function isLocalModelProvider(provider: string): provider is "ollama" | "lmstudio" {
  return provider === "ollama" || provider === "lmstudio";
}

export function effectiveAuthMode(profile: ApiProfile): "stored" | "env" | "none" {
  if (isLocalModelProvider(profile.provider)) {
    if (profile.authMode === "stored" && profile.secretId?.trim()) return "stored";
    if (profile.authMode === "env" && profile.keyEnv?.trim()) return "env";
    return "none";
  }
  if (profile.authMode === "stored" || profile.authMode === "env") return profile.authMode;
  return profile.secretId?.trim() ? "stored" : "env";
}

export function isDirectModelDefault(model?: string): boolean {
  const trimmed = (model ?? "").trim();
  return !trimmed || trimmed === "CLI 默认模型";
}

export function validateDirectModel(model?: string): string {
  if (isDirectModelDefault(model)) return "";
  const trimmed = (model ?? "").trim();
  if (trimmed.length > 200 || trimmed.startsWith("-") || !/^[\x21-\x7e]+$/.test(trimmed)) {
    return msgText("useVisibleASCIICharactersForTheDirect");
  }
  return "";
}

export function validateBaseUrl(raw?: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return msgText("enterTheCompatibleAPIBaseURL");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return msgText("invalidAPIURL");
  }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (
    !(url.protocol === "https:" || (local && url.protocol === "http:")) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return msgText("useHTTPSHTTPAllowedLocallyWithoutCredentials");
  }
  return "";
}

export function displayBotModeLabel(profile: ApiProfile, locale: UiLocale = "zh-CN"): string {
  const isEn = locale === "en";
  if (isDirect(profile.provider) && profile.directMode === "build") {
    return isEn ? "Direct · Build" : "直连 · 可写(build)";
  }
  if (isLocalModelProvider(profile.provider)) return isEn ? "Local" : "本机模型";
  if (profile.provider === "anthropic") return "Anthropic";
  return isDirect(profile.provider) ? (isEn ? "Direct" : "直连") : "API";
}

export function displayBotModelLabel(profile: ApiProfile, locale: UiLocale = "zh-CN"): string {
  const isEn = locale === "en";
  if (isDirect(profile.provider)) {
    return isDirectModelDefault(profile.model)
      ? (isEn ? "CLI Default" : "CLI 默认模型")
      : profile.model.trim();
  }
  return profile.model.trim() || (isEn ? "Unspecified" : "未指定模型");
}

export type ModelOverrideSource = "topic" | "project" | "bot";

export interface ResolvedBotModel {
  model: string;
  displayLabel: string;
  source: ModelOverrideSource;
}

export function resolveEffectiveBotModel(
  bot: { id: string; api: ApiProfile },
  ctx?: {
    chatId?: string;
    projectId?: string;
    topicOverrides?: Record<string, Record<string, string>>;
    projectOverrides?: Record<string, Record<string, string>>;
    locale?: UiLocale;
  },
): ResolvedBotModel {
  const locale = ctx?.locale ?? "zh-CN";
  const chatMap = ctx?.chatId ? ctx.topicOverrides?.[ctx.chatId] : undefined;
  if (chatMap && Object.prototype.hasOwnProperty.call(chatMap, bot.id)) {
    const raw = chatMap[bot.id] ?? "";
    const model = isDirect(bot.api.provider) && isDirectModelDefault(raw) ? "" : raw.trim();
    return {
      model,
      displayLabel: displayBotModelLabel({ ...bot.api, model }, locale),
      source: "topic",
    };
  }

  const projMap = ctx?.projectId ? ctx.projectOverrides?.[ctx.projectId] : undefined;
  if (projMap && Object.prototype.hasOwnProperty.call(projMap, bot.id)) {
    const raw = projMap[bot.id] ?? "";
    const model = isDirect(bot.api.provider) && isDirectModelDefault(raw) ? "" : raw.trim();
    return {
      model,
      displayLabel: displayBotModelLabel({ ...bot.api, model }, locale),
      source: "project",
    };
  }

  const fallbackModel =
    isDirect(bot.api.provider) && isDirectModelDefault(bot.api.model) ? "" : bot.api.model.trim();
  return {
    model: fallbackModel,
    displayLabel: displayBotModelLabel({ ...bot.api, model: fallbackModel }, locale),
    source: "bot",
  };
}

export const REASONING_EFFORT_VALUES = ["none", "low", "medium", "high", "xhigh"] as const;

export function isValidReasoningEffort(raw: unknown): raw is NonNullable<ApiProfile["reasoningEffort"]> {
  return (
    raw === "none" ||
    raw === "low" ||
    raw === "medium" ||
    raw === "high" ||
    raw === "xhigh"
  );
}

export function resolveEffectiveReasoningEffort(
  bot: { id: string; api: ApiProfile },
  ctx?: {
    chatId?: string;
    topicEffortOverrides?: Record<string, Record<string, ApiProfile["reasoningEffort"] | undefined>>;
  },
): { effort: ApiProfile["reasoningEffort"]; source: "topic" | "bot" } {
  const chatMap = ctx?.chatId ? ctx.topicEffortOverrides?.[ctx.chatId] : undefined;
  if (chatMap && Object.prototype.hasOwnProperty.call(chatMap, bot.id)) {
    const val = chatMap[bot.id];
    if (isValidReasoningEffort(val)) {
      return { effort: val, source: "topic" };
    }
  }
  return {
    effort: isValidReasoningEffort(bot.api.reasoningEffort) ? bot.api.reasoningEffort : undefined,
    source: "bot",
  };
}

export function apiProfileError(
  profile: ApiProfile,
  opts?: { hasSavedSecret?: boolean; pendingSecret?: string },
): string {
  if (!/^[a-z][a-z0-9_-]{1,31}$/.test(profile.handle)) {
    return msgText("invalidBotHandle");
  }
  if (profile.directMode !== undefined && profile.directMode !== "plan" && profile.directMode !== "build") {
    return msgText("directModeMustBePlanOrBuild");
  }
  if (profile.directMode === "build" && !isDirect(profile.provider)) {
    return msgText("onlyDirectCLIBotsSupportBuildMode");
  }
  if (profile.reasoningEffort !== undefined && !isValidReasoningEffort(profile.reasoningEffort)) {
    return msgText("invalidReasoningEffort");
  }
  if (isDirect(profile.provider)) {
    return validateDirectModel(profile.model);
  }
  if (!profile.model.trim() || profile.model.length > 200) return msgText("enterAModelName");
  const authMode = effectiveAuthMode(profile);
  if (authMode === "none") {
    if (!isLocalModelProvider(profile.provider)) {
      return msgText("onlyLocalOllamaAndLMStudioModels");
    }
    const base =
      profile.baseUrl?.trim() ||
      (profile.provider === "ollama" ? "http://127.0.0.1:11434/v1" : "http://127.0.0.1:1234/v1");
    const err = validateBaseUrl(base);
    if (err) return err;
    const host = new URL(base).hostname;
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
      return msgText("keylessLocalModelsMayConnectOnlyTo");
    }
    return "";
  }
  if (authMode === "stored") {
    if (!profile.secretId?.trim()) return msgText("missingEncryptedKeyIdentifier");
    const pending = (opts?.pendingSecret ?? "").trim();
    if (opts && !opts.hasSavedSecret && !pending) {
      return msgText("enterAndSaveTheAPIKey");
    }
    if (
      pending &&
      (pending.length > 8192 || !/^[\x21-\x7e]+$/.test(pending) || pending.includes('"') || pending.includes("\\"))
    ) {
      return msgText("invalidAPIKeySpacesQuotesAndBackslashes");
    }
    if (profile.provider === "compatible") {
      return validateBaseUrl(profile.baseUrl);
    }
    if (profile.baseUrl?.trim()) {
      return validateBaseUrl(profile.baseUrl);
    }
    return "";
  }
  if (!/^[A-Z][A-Z0-9_]*_API_KEY$/.test(profile.keyEnv) || profile.keyEnv.length > 100) {
    return msgText("enterAnUppercaseEnvironmentVariableEndingIn");
  }
  if (profile.provider === "compatible" && profile.keyEnv === "DEEPSEEK_API_KEY") {
    return msgText("deepSeekVariableReserved");
  }
  if ((profile.provider === "compatible" || profile.provider === "anthropic") && profile.baseUrl?.trim()) {
    return validateBaseUrl(profile.baseUrl);
  }
  return "";
}

export function mentionsApi(text: string, handle: string): boolean {
  return Array.from(text.matchAll(/(?:^|[\s，。！？、：])@([a-z0-9_-]+)(?![a-z0-9_-]|\.[a-z0-9])/gi))
    .some((match) => match[1].toLowerCase() === handle);
}

export function formatDurationMs(ms?: number): string {
  if (!ms || ms <= 0) return "";
  if (ms < 1000) return `${ms}ms`;
  const secs = ms / 1000;
  return secs < 60 ? `${secs.toFixed(1)}s` : `${Math.floor(secs / 60)}m${Math.round(secs % 60)}s`;
}

export function formatUsageSummary(
  usage?: ApiChatUsage,
  durationMs?: number,
  modelName?: string,
): string {
  const parts: string[] = [];
  if (modelName?.trim()) {
    const name = modelName.trim();
    parts.push(currentLocale.value === "en" && name === "CLI 默认模型" ? "CLI Default" : name);
  }
  const dur = formatDurationMs(durationMs);
  if (dur) parts.push(dur);
  if (usage) {
    if (usage.inputTokens != null && usage.outputTokens != null) {
      parts.push(msgText("inputOutputTokens", usage.inputTokens, usage.outputTokens));
    } else if (usage.totalTokens != null) {
      parts.push(msgText("totalTokens", usage.totalTokens));
    }
  }
  return parts.join(" · ");
}

export function buildSkillSystemSection(opts: {
  autoIndexSkills?: ReadonlyArray<{ name: string; description: string }>;
  activeSkills?: ReadonlyArray<{ name: string; content: string }>;
}): string {
  const sections: string[] = [];
  const active = (opts.activeSkills ?? []).filter((s) => s.name.trim() && s.content.trim());
  const activeSet = new Set(active.map((s) => s.name.trim().toLowerCase()));

  if (active.length > 0) {
    const blocks = active.map(
      (s) => `### Skill: ${s.name.trim()}\n${s.content.trim()}`,
    );
    sections.push(msgText("prioritizeTheseExplicitlyActivatedSkillInstructions", blocks.join("\n\n")));
  }

  const indexRows = (opts.autoIndexSkills ?? []).filter(
    (s) => s.name.trim() && !activeSet.has(s.name.trim().toLowerCase()),
  );
  if (indexRows.length > 0) {
    const lines = indexRows.slice(0, 60).map((s) => {
      const desc = s.description.trim().replace(/\s+/g, " ").slice(0, 140);
      return `- \`${s.name.trim()}\`: ${desc || msgText("customSkill")}`;
    });
    sections.push(
      msgText("availableSkillsActivateFullInstructionsWithThe", lines.join("\n")),
    );
  }

  return sections.join("\n\n");
}

export interface ApiTurnPayload {
  role: "system" | "assistant" | "user";
  content: string;
  images?: ApiImageInput[];
}

export function clampUiZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1.0;
  return Math.round(Math.min(1.5, Math.max(0.85, scale)) * 100) / 100;
}

export function clampUiZoomPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 100;
  return Math.round(Math.min(150, Math.max(85, percent)));
}

export function clampMessageFontSize(px: number): number {
  if (!Number.isFinite(px)) return 14;
  return Math.round(Math.min(24, Math.max(12, px)));
}

export function computeAutoZoom(metrics: WindowZoomMetrics): number {
  const width = Number.isFinite(metrics.logicalWidth) ? metrics.logicalWidth : 1280;
  if (!metrics.maximized && width < 1500) return 1.0;
  if (width >= 2200) return 1.25;
  if (width >= 1650) return 1.18;
  return 1.1;
}

const MAX_QUOTED_MESSAGE_CHARS = 24_000;

function resolveReplyQuote(
  msg: ChatMessage,
  msgById: Map<string, ChatMessage>,
  includedIds: Set<string>,
): string {
  if (!msg.replyTo) return "";
  if (msg.replyTo.messageId) {
    const quoted = msgById.get(msg.replyTo.messageId);
    if (quoted && !includedIds.has(quoted.id) && quoted.text) {
      const body =
        quoted.text.length > MAX_QUOTED_MESSAGE_CHARS
          ? msgText("quoteTruncated", quoted.text.slice(0, MAX_QUOTED_MESSAGE_CHARS))
          : quoted.text;
      const sender = msg.replyTo.senderName || quoted.senderName || msgText("message");
      return msgText("quotedMessage", sender, body);
    }
  }
  return msg.replyTo.excerpt ? msgText("quote", msg.replyTo.excerpt) : "";
}

function mergeConsecutiveTurns(turns: ApiTurnPayload[]): ApiTurnPayload[] {
  const merged: ApiTurnPayload[] = [];
  for (const turn of turns) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === turn.role && (turn.role === "user" || turn.role === "assistant")) {
      const sep = turn.role === "user" ? "\n\n---\n\n" : "\n\n";
      prev.content = [prev.content, turn.content].filter(Boolean).join(sep);
      if (turn.images && turn.images.length > 0) {
        prev.images = prev.images ? [...prev.images, ...turn.images] : [...turn.images];
      }
    } else {
      merged.push({ ...turn });
    }
  }
  return merged;
}

// Build context turns after the latest context divider, optionally sharing group messages & peer Bot replies.
export function apiTurns(
  history: ChatMessage[],
  botId: string,
  chatId: string,
  opts?: {
    systemPrompt?: string;
    projectBackground?: string;
    latestImages?: ApiImageInput[];
    shareGroupContext?: boolean;
  },
): ApiTurnPayload[] {
  const scoped = history.filter((msg) => msg.chatId === chatId);
  const msgById = new Map<string, ChatMessage>();
  for (const m of scoped) {
    if (m.id) msgById.set(m.id, m);
  }

  let startIdx = 0;
  for (let i = scoped.length - 1; i >= 0; i -= 1) {
    if (scoped[i].kind === "context_divider") {
      startIdx = i + 1;
      break;
    }
  }

  const turns: ApiTurnPayload[] = [];
  const includedIds = new Set<string>();
  const sliceAfterDivider = scoped.slice(startIdx);

  if (opts?.shareGroupContext) {
    const candidates = sliceAfterDivider
      .filter((msg) => msg.kind !== "context_divider" && (msg.senderType === "user" || msg.senderType === "bot"))
      .slice(-21);
    for (const msg of candidates) {
      if (msg.senderType === "bot" && msg.botId === botId) {
        turns.push({ role: "assistant", content: msg.text });
      } else if (msg.senderType === "bot") {
        turns.push({
          role: "user",
          content: msgText("groupChatReplyFrom", msg.senderName || msgText("anotherBot"), msg.text),
        });
      } else {
        const quote = resolveReplyQuote(msg, msgById, includedIds);
        const body = quote ? `${quote}\n\n${msg.text}` : msg.text;
        const content = msg.apiRecipients?.includes(botId) ? body : msgText("groupChatUser", body);
        turns.push({ role: "user", content });
      }
      if (msg.id) includedIds.add(msg.id);
    }
  } else {
    const candidates = sliceAfterDivider
      .filter(
        (msg) =>
          (msg.senderType === "user" && msg.apiRecipients?.includes(botId)) ||
          (msg.senderType === "bot" && msg.botId === botId),
      )
      .slice(-21);
    for (const msg of candidates) {
      if (msg.senderType === "user") {
        const quote = resolveReplyQuote(msg, msgById, includedIds);
        turns.push({ role: "user", content: quote ? `${quote}\n\n${msg.text}` : msg.text });
      } else {
        turns.push({ role: "assistant", content: msg.text });
      }
      if (msg.id) includedIds.add(msg.id);
    }
  }

  const recent = mergeConsecutiveTurns(dedupeAttachmentBlocksInTurns(turns));
  if (recent[0]?.role === "assistant") recent.shift();

  if (opts?.latestImages && opts.latestImages.length > 0 && recent.length > 0) {
    const last = recent[recent.length - 1];
    if (last.role === "user") {
      last.images = opts.latestImages;
    }
  }

  const sysParts: string[] = [];
  if (opts?.systemPrompt?.trim()) {
    sysParts.push(opts.systemPrompt.trim());
  }
  if (opts?.projectBackground?.trim()) {
    sysParts.push(msgText("projectBackground", opts.projectBackground.trim()));
  }
  if (sysParts.length > 0 && recent.length > 0) {
    recent.unshift({ role: "system", content: sysParts.join("\n\n") });
  }
  return recent;
}

export function resolveOrderedTargetBots<T extends { id: string }>(
  availableBots: readonly T[],
  explicitOrderIds?: readonly string[],
): T[] {
  if (!explicitOrderIds || explicitOrderIds.length === 0) {
    return [...availableBots];
  }
  const byId = new Map<string, T>();
  for (const bot of availableBots) {
    byId.set(bot.id, bot);
  }
  const ordered: T[] = [];
  const seen = new Set<string>();
  for (const id of explicitOrderIds) {
    if (seen.has(id)) continue;
    const bot = byId.get(id);
    if (bot) {
      seen.add(id);
      ordered.push(bot);
    }
  }
  return ordered;
}

export function isMeetingReportMessage(msg: ChatMessage): boolean {
  return msg.kind === "context_divider" && Boolean(msg.summary?.trim());
}

export function filterChatMessagesByBots(
  messages: readonly ChatMessage[],
  selectedBotIds: readonly string[],
  opts?: { includeUser?: boolean; onlyReports?: boolean },
): ChatMessage[] {
  if (opts?.onlyReports) {
    return messages.filter((msg) => isMeetingReportMessage(msg));
  }
  if (selectedBotIds.length === 0) {
    return [...messages];
  }
  const allowed = new Set(selectedBotIds);
  const includeUser = Boolean(opts?.includeUser);
  return messages.filter((msg) => {
    if (msg.senderType === "bot") {
      return Boolean(msg.botId && allowed.has(msg.botId));
    }
    if (includeUser && msg.senderType === "user") {
      return true;
    }
    return false;
  });
}

export const GROUP_BOT_FALLBACK_COLORS = [
  "#3b82f6",
  "#10a37f",
  "#8b5cf6",
  "#f59e0b",
  "#ec4899",
  "#06b6d4",
  "#ef4444",
  "#84cc16",
] as const;

export interface ResolvedBotTintColor {
  hex: string;
  rgb: string;
}

export function parseHexRgb(hex?: string): string | null {
  const raw = (hex ?? "").trim();
  const short = raw.match(/^#([0-9a-f]{3})$/i);
  if (short) {
    const [r, g, b] = short[1].split("").map((ch) => Number.parseInt(ch + ch, 16));
    return `${r}, ${g}, ${b}`;
  }
  const full = raw.match(/^#([0-9a-f]{6})$/i);
  if (!full) return null;
  const r = Number.parseInt(full[1].slice(0, 2), 16);
  const g = Number.parseInt(full[1].slice(2, 4), 16);
  const b = Number.parseInt(full[1].slice(4, 6), 16);
  return `${r}, ${g}, ${b}`;
}

const PROVIDER_FALLBACK_TINT_COLORS: Record<string, string> = {
  codex: "#10a37f",
  openai: "#10a37f",
  antigravity: "#3b82f6",
  gemini: "#4285f4",
  opencode: "#8b5cf6",
  grok: "#f59e0b",
  xai: "#f59e0b",
  anthropic: "#d97706",
  deepseek: "#2563eb",
  moonshot: "#0d9488",
  siliconflow: "#6366f1",
  openrouter: "#6366f1",
  ollama: "#0ea5e9",
  lmstudio: "#ec4899",
};

/**
 * Rejects white / ultra-pale custom avatar backgrounds (e.g. `#ffffff`) as card border tints
 * so compare-column top borders and timeline left borders stay visible on light card surfaces
 * while preserving the user's custom avatar background color on `<BotAvatar />`.
 */
export function isUsableCardTintHex(hex?: string): boolean {
  const rgbStr = parseHexRgb(hex);
  if (!rgbStr) return false;
  const parts = rgbStr.split(",").map((s) => Number.parseInt(s.trim(), 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return false;
  const [r, g, b] = parts;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance <= 0.85;
}

export function resolveGroupBotColors(
  bots: ReadonlyArray<{ id: string; color?: string; api?: { provider?: string } }>,
): Record<string, ResolvedBotTintColor> {
  const result: Record<string, ResolvedBotTintColor> = {};
  const usedHex = new Set<string>();
  let fallbackIdx = 0;

  for (const bot of bots) {
    if (!bot?.id) continue;
    const rawHex = (bot.color ?? "").trim().toLowerCase();
    const parsedRgb = parseHexRgb(rawHex);
    if (parsedRgb && isUsableCardTintHex(rawHex) && !usedHex.has(rawHex)) {
      usedHex.add(rawHex);
      result[bot.id] = { hex: rawHex, rgb: parsedRgb };
      continue;
    }

    const providerKey = (bot.api?.provider ?? "").trim().toLowerCase();
    const providerDefault = providerKey ? PROVIDER_FALLBACK_TINT_COLORS[providerKey] : undefined;
    let pickedHex = "";
    if (providerDefault && !usedHex.has(providerDefault)) {
      pickedHex = providerDefault;
    }
    if (!pickedHex) {
      for (let step = 0; step < GROUP_BOT_FALLBACK_COLORS.length; step += 1) {
        const cand =
          GROUP_BOT_FALLBACK_COLORS[(fallbackIdx + step) % GROUP_BOT_FALLBACK_COLORS.length];
        if (!usedHex.has(cand)) {
          pickedHex = cand;
          fallbackIdx = (fallbackIdx + step + 1) % GROUP_BOT_FALLBACK_COLORS.length;
          break;
        }
      }
    }
    if (!pickedHex) {
      pickedHex = GROUP_BOT_FALLBACK_COLORS[fallbackIdx % GROUP_BOT_FALLBACK_COLORS.length];
      fallbackIdx += 1;
    }
    usedHex.add(pickedHex);
    result[bot.id] = {
      hex: pickedHex,
      rgb: parseHexRgb(pickedHex) ?? "59, 130, 246",
    };
  }
  return result;
}

export function resolveMessageBotColor(
  botId: string | undefined,
  colorMap: Record<string, ResolvedBotTintColor>,
  senderColor?: string,
): ResolvedBotTintColor {
  if (botId && colorMap[botId]) {
    return colorMap[botId];
  }
  const cleanSender = (senderColor ?? "").trim().toLowerCase();
  const senderRgb = parseHexRgb(cleanSender);
  if (senderRgb && isUsableCardTintHex(cleanSender)) {
    return { hex: cleanSender, rgb: senderRgb };
  }
  let hash = 0;
  const key = botId || "bot";
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  const fallbackHex = GROUP_BOT_FALLBACK_COLORS[hash % GROUP_BOT_FALLBACK_COLORS.length];
  return {
    hex: fallbackHex,
    rgb: parseHexRgb(fallbackHex) ?? "59, 130, 246",
  };
}
