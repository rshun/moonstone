import { msgText } from "../i18n/messages.ts";
import type {
  BotConfig,
  BotRuntimeState,
  ChatExportTopicManifest,
  ChatMessage,
  ExportDegradedItem,
  ExportIntegritySummary,
  ProjectExportBundle,
  ProjectExportBundleV2,
  ProjectExportSettings,
  ProjectExportTopicEntry,
  ProjectExportTopicSettings,
  ProjectItem,
  ProjectMemoryItem,
  RequirementItem,
  TopicExportBundle,
} from "@/types/workbench";
import type { DegradedMessageRecord } from "./messageHistory.ts";
import {
  getMessageVersions,
  isPeerReviewCardMessage,
  legacyVersionIdForMessage,
} from "./replyVersions.ts";
import { remapSingleAdoptionRecordForFork, sanitizeTopicForkOrigin } from "./workspace.ts";

export interface BotHandleLookup {
  handleByBotId: Record<string, string>;
  botByHandle: Record<string, BotConfig>;
  botById: Record<string, BotConfig>;
}

export interface ParsedTopicImport {
  kind: "topic";
  schema: "moonstone.topic_export.v1" | "mayflower.topic_export.v1";
  exportedAt: string;
  topic: RequirementItem;
  messages: ChatMessage[];
}

export interface ParsedProjectImport {
  kind: "project";
  schema:
    | "moonstone.project_export.v2"
    | "mayflower.project_export.v1"
    | "mayflower.project_export.v2";
  exportedAt: string;
  project: ProjectItem;
  projectMemories?: ProjectMemoryItem[];
  settings: ProjectExportSettings;
  topics: ProjectExportTopicEntry[];
}

export type ParsedTransferImport = ParsedTopicImport | ParsedProjectImport;

export function normalizeHandle(raw?: string): string {
  return (raw || "").trim().replace(/^@+/, "").toLowerCase();
}

export function extractRepoHint(workDir?: string): string {
  const cleaned = (workDir || "").trim().replace(/[\\/]+$/, "");
  if (!cleaned) return "";
  const parts = cleaned.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1 && /^[a-zA-Z]:$/.test(parts[0])) {
    return "";
  }
  return parts[parts.length - 1] || "";
}

export function sanitizeAttachmentUrl(url?: string): string {
  if (!url) return "";
  return url.replace(/([?&])token=[^&]+(&?)/g, "$1").replace(/[?&]$/, "");
}

export function buildBotHandleLookup(
  bots: BotConfig[],
  runtime?: Record<string, BotRuntimeState>,
): BotHandleLookup {
  const handleByBotId: Record<string, string> = {};
  const botByHandle: Record<string, BotConfig> = {};
  const botById: Record<string, BotConfig> = {};

  for (const bot of bots) {
    botById[bot.id] = bot;
    const rawHandle = bot.api?.handle || runtime?.[bot.id]?.botHandle || bot.managedId || "";
    const handle = normalizeHandle(rawHandle);
    if (handle) {
      handleByBotId[bot.id] = handle;
      if (!botByHandle[handle] || (!botByHandle[handle].enabled && bot.enabled)) {
        botByHandle[handle] = bot;
      }
    }
  }

  return { handleByBotId, botByHandle, botById };
}

export function sanitizeMessageForExport(
  msg: ChatMessage,
  handleByBotId: Record<string, string>,
): ChatMessage {
  const { seqId: _dropSeqId, ...rest } = msg;
  const resolvedBotHandle =
    normalizeHandle(msg.botHandle) ||
    (msg.botId ? normalizeHandle(handleByBotId[msg.botId]) : "");

  const recipientHandles = Array.from(
    new Set(
      [
        ...(msg.apiRecipientHandles || []).map((h) => normalizeHandle(h)),
        ...(msg.apiRecipients || []).map((id) => normalizeHandle(handleByBotId[id])),
      ].filter(Boolean),
    ),
  );

  return {
    ...rest,
    ...(resolvedBotHandle ? { botHandle: resolvedBotHandle } : {}),
    ...(recipientHandles.length > 0 ? { apiRecipientHandles: recipientHandles } : {}),
    attachments: msg.attachments?.map((att) => ({
      ...att,
      url: sanitizeAttachmentUrl(att.url),
    })),
  };
}

function remapOverridesForExport(
  rawOverrides: Record<string, string> | undefined,
  handleByBotId: Record<string, string>,
): Record<string, string> | undefined {
  if (!rawOverrides) return undefined;
  const out: Record<string, string> = {};
  for (const [botId, model] of Object.entries(rawOverrides)) {
    const cleanModel = (model || "").trim();
    if (!cleanModel) continue;
    const key = normalizeHandle(handleByBotId[botId]) || botId;
    out[key] = cleanModel;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function buildTopicExportV1(params: {
  topic: RequirementItem;
  messages: ChatMessage[];
  handleByBotId: Record<string, string>;
  exportedAt?: string;
  integrity?: ExportIntegritySummary;
}): TopicExportBundle {
  const { topic, messages, handleByBotId, exportedAt, integrity } = params;
  const degradedMap = new Map<string, string>();
  if (integrity?.status === "partial") {
    for (const item of integrity.degradedItems) {
      if (item.chatId === topic.chatId) {
        degradedMap.set(item.messageId, item.reason);
      }
    }
  }
  const sanitized = messages.map((m) => {
    const base = sanitizeMessageForExport(m, handleByBotId);
    const reason = degradedMap.get(m.id);
    return reason
      ? { ...base, parseDegraded: true, parseDegradedReason: reason }
      : base;
  });
  return {
    schema: "moonstone.topic_export.v1",
    exportedAt: exportedAt || new Date().toISOString(),
    ...(integrity?.status === "partial"
      ? { exportStatus: "partial" as const, exportIntegrity: integrity }
      : {}),
    topic: {
      id: topic.id,
      projectId: topic.projectId,
      groupId: topic.groupId,
      title: topic.title,
      icon: topic.icon || "💬",
      status: topic.status,
      chatId: topic.chatId,
      ...(sanitizeTopicForkOrigin(topic.forkOrigin)
        ? { forkOrigin: sanitizeTopicForkOrigin(topic.forkOrigin) }
        : {}),
      createdAt: topic.createdAt,
      updatedAt: topic.updatedAt,
      ...(topic.deletedAt !== undefined ? { deletedAt: topic.deletedAt } : {}),
    },
    messageCount: sanitized.length,
    messages: sanitized,
  };
}

export function buildProjectExportV2(params: {
  project: ProjectItem;
  projectMemories?: ProjectMemoryItem[];
  topics: RequirementItem[];
  messagesByChat: Record<string, ChatMessage[]>;
  handleByBotId: Record<string, string>;
  projectModelOverrides?: Record<string, string>;
  topicModelOverridesByChat?: Record<string, Record<string, string>>;
  chatSystemPrompts?: Record<string, string>;
  includeProjectBgByChat?: Record<string, boolean>;
  shareGroupContextByChat?: Record<string, boolean>;
  exportedAt?: string;
  integrity?: ExportIntegritySummary;
}): ProjectExportBundleV2 {
  const {
    project,
    topics,
    messagesByChat,
    handleByBotId,
    projectModelOverrides,
    topicModelOverridesByChat,
    chatSystemPrompts,
    includeProjectBgByChat,
    shareGroupContextByChat,
    exportedAt,
    integrity,
  } = params;

  const degradedByChatAndId = new Map<string, string>();
  if (integrity?.status === "partial") {
    for (const item of integrity.degradedItems) {
      degradedByChatAndId.set(`${item.chatId}:${item.messageId}`, item.reason);
    }
  }

  const repoHint = (project.repoHint || "").trim() || extractRepoHint(project.workDir);
  const sanitizedProject: ProjectItem = {
    id: project.id,
    groupId: project.groupId,
    name: project.name,
    icon: project.icon || "📁",
    workDir: "",
    ...(repoHint ? { repoHint } : {}),
    background: project.background || "",
    writeDirs: [],
    archived: Boolean(project.archived),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    ...(project.deletedAt !== undefined ? { deletedAt: project.deletedAt } : {}),
  };

  let totalMessages = 0;
  const topicEntries: ProjectExportTopicEntry[] = topics.map((req) => {
    const rawList = messagesByChat[req.chatId] || [];
    const sanitized = rawList.map((m) => {
      const base = sanitizeMessageForExport(m, handleByBotId);
      const reason = degradedByChatAndId.get(`${req.chatId}:${m.id}`);
      return reason
        ? { ...base, parseDegraded: true, parseDegradedReason: reason }
        : base;
    });
    totalMessages += sanitized.length;

    const topicSettings: ProjectExportTopicSettings = {};
    const sysPrompt = chatSystemPrompts?.[req.chatId]?.trim();
    if (sysPrompt) topicSettings.systemPrompt = sysPrompt;
    if (typeof includeProjectBgByChat?.[req.chatId] === "boolean") {
      topicSettings.includeProjectBg = includeProjectBgByChat[req.chatId];
    }
    if (typeof shareGroupContextByChat?.[req.chatId] === "boolean") {
      topicSettings.shareGroupContext = shareGroupContextByChat[req.chatId];
    }
    const remappedTopicModels = remapOverridesForExport(
      topicModelOverridesByChat?.[req.chatId],
      handleByBotId,
    );
    if (remappedTopicModels) {
      topicSettings.modelOverrides = remappedTopicModels;
    }

    return {
      topic: {
        id: req.id,
        projectId: req.projectId,
        groupId: req.groupId,
        title: req.title,
        icon: req.icon || "💬",
        status: req.status,
        chatId: req.chatId,
        ...(sanitizeTopicForkOrigin(req.forkOrigin)
          ? { forkOrigin: sanitizeTopicForkOrigin(req.forkOrigin) }
          : {}),
        createdAt: req.createdAt,
        updatedAt: req.updatedAt,
        ...(req.deletedAt !== undefined ? { deletedAt: req.deletedAt } : {}),
      },
      messageCount: sanitized.length,
      messages: sanitized,
      ...(Object.keys(topicSettings).length > 0 ? { settings: topicSettings } : {}),
    };
  });

  const remappedProjectModels = remapOverridesForExport(projectModelOverrides, handleByBotId);
  const sanitizedMemories = (params.projectMemories ?? [])
    .filter((m) => m.projectId === project.id && !m.deletedAt)
    .map((m) => ({
      ...m,
      allowedBotIds: undefined,
    }));

  return {
    schema: "moonstone.project_export.v2",
    exportedAt: exportedAt || new Date().toISOString(),
    ...(integrity?.status === "partial"
      ? { exportStatus: "partial" as const, exportIntegrity: integrity }
      : {}),
    project: sanitizedProject,
    ...(sanitizedMemories.length > 0 ? { projectMemories: sanitizedMemories } : {}),
    settings: {
      ...(remappedProjectModels ? { projectModelOverrides: remappedProjectModels } : {}),
    },
    topicCount: topicEntries.length,
    totalMessages,
    topics: topicEntries,
  };
}

export function serializeTransferBundle(
  bundle: TopicExportBundle | ProjectExportBundle | ProjectExportBundleV2,
): string {
  return `${JSON.stringify(bundle, null, 2).replace(/\r\n/g, "\n")}\n`;
}

export function parseTransferBundle(rawJson: string): ParsedTransferImport {
  const clean = (rawJson || "").replace(/^\uFEFF/, "").trim();
  if (!clean) {
    throw new Error(msgText("importFileIsEmpty"));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(clean);
  } catch (err) {
    throw new Error(msgText("jsonParsingFailed", err instanceof Error ? err.message : msgText("invalidFormat")));
  }
  if (!raw || typeof raw !== "object") {
    throw new Error(msgText("importPackageMustBeAJSONObject"));
  }

  const obj = raw as Record<string, unknown>;
  const schema = typeof obj.schema === "string" ? obj.schema.trim() : "";

  if (schema === "moonstone.topic_export.v1" || schema === "mayflower.topic_export.v1") {
    const topicRaw = obj.topic as Partial<RequirementItem> | undefined;
    if (!topicRaw || typeof topicRaw !== "object" || typeof topicRaw.title !== "string") {
      throw new Error(msgText("missingOrInvalidTopicMetadata"));
    }
    if (!Array.isArray(obj.messages)) {
      throw new Error(msgText("missingMessagesArrayInTopicPackage"));
    }
    const now = new Date().toISOString();
    return {
      kind: "topic",
      schema,
      exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : now,
      topic: {
        id: typeof topicRaw.id === "string" ? topicRaw.id : "",
        projectId: typeof topicRaw.projectId === "string" ? topicRaw.projectId : "",
        groupId: typeof topicRaw.groupId === "string" ? topicRaw.groupId : "",
        title: topicRaw.title.trim() || msgText("importedTopic"),
        icon: typeof topicRaw.icon === "string" && topicRaw.icon.trim() ? topicRaw.icon : "💬",
        status:
          topicRaw.status === "done" || topicRaw.status === "archived"
            ? topicRaw.status
            : "active",
        chatId: typeof topicRaw.chatId === "string" ? topicRaw.chatId : "",
        ...(sanitizeTopicForkOrigin(topicRaw.forkOrigin)
          ? { forkOrigin: sanitizeTopicForkOrigin(topicRaw.forkOrigin) }
          : {}),
        createdAt: typeof topicRaw.createdAt === "string" ? topicRaw.createdAt : now,
        updatedAt: typeof topicRaw.updatedAt === "string" ? topicRaw.updatedAt : now,
        ...(topicRaw.deletedAt !== undefined ? { deletedAt: topicRaw.deletedAt } : {}),
      },
      messages: obj.messages as ChatMessage[],
    };
  }

  if (
    schema === "moonstone.project_export.v2" ||
    schema === "mayflower.project_export.v2" ||
    schema === "mayflower.project_export.v1"
  ) {
    const projRaw = obj.project as Partial<ProjectItem> | undefined;
    if (!projRaw || typeof projRaw !== "object" || typeof projRaw.name !== "string") {
      throw new Error(msgText("missingOrInvalidProjectMetadata"));
    }
    if (!Array.isArray(obj.topics)) {
      throw new Error(msgText("missingTopicsArrayInProjectPackage"));
    }
    const now = new Date().toISOString();
    const repoHint =
      (typeof projRaw.repoHint === "string" ? projRaw.repoHint.trim() : "") ||
      extractRepoHint(typeof projRaw.workDir === "string" ? projRaw.workDir : "");

    const settingsRaw =
      obj.settings && typeof obj.settings === "object"
        ? (obj.settings as ProjectExportSettings)
        : {};

    const topics: ProjectExportTopicEntry[] = [];
    for (const entry of obj.topics as Partial<ProjectExportTopicEntry>[]) {
      if (!entry || typeof entry !== "object" || !entry.topic || !Array.isArray(entry.messages)) {
        continue;
      }
      const t = entry.topic;
      topics.push({
        topic: {
          id: typeof t.id === "string" ? t.id : "",
          projectId: typeof t.projectId === "string" ? t.projectId : "",
          groupId: typeof t.groupId === "string" ? t.groupId : "",
          title: typeof t.title === "string" && t.title.trim() ? t.title.trim() : msgText("importedTopic"),
          icon: typeof t.icon === "string" && t.icon.trim() ? t.icon : "💬",
          status: t.status === "done" || t.status === "archived" ? t.status : "active",
          chatId: typeof t.chatId === "string" ? t.chatId : "",
          ...(sanitizeTopicForkOrigin(t.forkOrigin)
            ? { forkOrigin: sanitizeTopicForkOrigin(t.forkOrigin) }
            : {}),
          createdAt: typeof t.createdAt === "string" ? t.createdAt : now,
          updatedAt: typeof t.updatedAt === "string" ? t.updatedAt : now,
          ...(t.deletedAt !== undefined ? { deletedAt: t.deletedAt } : {}),
        },
        messageCount: entry.messages.length,
        messages: entry.messages,
        ...(entry.settings ? { settings: entry.settings } : {}),
      });
    }

    const importedMemories: ProjectMemoryItem[] = Array.isArray(obj.projectMemories)
      ? (obj.projectMemories as Array<Partial<ProjectMemoryItem>>)
          .filter((m) => Boolean(m && typeof m === "object" && typeof m.title === "string" && typeof m.content === "string" && !m.deletedAt))
          .map((m, idx) => ({
            id: typeof m.id === "string" && m.id ? m.id : `mem_imp_${idx}`,
            projectId: typeof projRaw.id === "string" ? projRaw.id : "",
            category:
              m.category === "convention" || m.category === "pitfall" ? m.category : "decision",
            title: (m.title || "").trim(),
            content: (m.content || "").trim(),
            status:
              m.status === "superseded" || m.status === "archived" ? m.status : "active",
            injectionMode:
              m.injectionMode === "always" || m.injectionMode === "archive_only"
                ? m.injectionMode
                : "on_demand",
            supersedesId: typeof m.supersedesId === "string" ? m.supersedesId : null,
            supersededById: typeof m.supersededById === "string" ? m.supersededById : null,
            source:
              m.source && typeof m.source === "object"
                ? {
                    ...(typeof m.source.chatId === "string" ? { chatId: m.source.chatId } : {}),
                    ...(typeof m.source.topicTitle === "string"
                      ? { topicTitle: m.source.topicTitle }
                      : {}),
                    ...(typeof m.source.messageId === "string"
                      ? { messageId: m.source.messageId }
                      : {}),
                    ...(typeof m.source.versionId === "string"
                      ? { versionId: m.source.versionId }
                      : {}),
                    ...(m.source.sourceKind === "meeting_report" ||
                    m.source.sourceKind === "pinned_message" ||
                    m.source.sourceKind === "manual"
                      ? { sourceKind: m.source.sourceKind }
                      : {}),
                  }
                : null,
            createdAt: typeof m.createdAt === "string" ? m.createdAt : now,
            updatedAt: typeof m.updatedAt === "string" ? m.updatedAt : now,
          }))
      : [];

    return {
      kind: "project",
      schema,
      exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : now,
      project: {
        id: typeof projRaw.id === "string" ? projRaw.id : "",
        groupId: typeof projRaw.groupId === "string" ? projRaw.groupId : "",
        name: projRaw.name.trim() || msgText("importedProject"),
        icon: typeof projRaw.icon === "string" && projRaw.icon.trim() ? projRaw.icon : "📁",
        // Never blindly carry raw source machine paths across OS boundaries on import.
        workDir: "",
        ...(repoHint ? { repoHint } : {}),
        background: typeof projRaw.background === "string" ? projRaw.background : "",
        writeDirs: [],
        archived: Boolean(projRaw.archived),
        createdAt: typeof projRaw.createdAt === "string" ? projRaw.createdAt : now,
        updatedAt: typeof projRaw.updatedAt === "string" ? projRaw.updatedAt : now,
        ...(projRaw.deletedAt !== undefined ? { deletedAt: projRaw.deletedAt } : {}),
      },
      ...(importedMemories.length > 0 ? { projectMemories: importedMemories } : {}),
      settings: {
        ...(settingsRaw.projectModelOverrides
          ? { projectModelOverrides: settingsRaw.projectModelOverrides }
          : {}),
      },
      topics,
    };
  }

  throw new Error(schema ? msgText("unsupportedExportVersion", schema) : msgText("missingMoonstoneExportSchema"));
}

function dedupeLabel(base: string, existing: string[], fallback: string): string {
  const clean = base.trim() || fallback;
  const used = new Set(existing.map((s) => s.trim().toLowerCase()));
  if (!used.has(clean.toLowerCase())) {
    return clean;
  }
  const firstCand = msgText("imported", clean);
  if (!used.has(firstCand.toLowerCase())) {
    return firstCand;
  }
  let idx = 2;
  while (used.has(msgText("numberedImport", clean, idx).toLowerCase())) {
    idx += 1;
  }
  return msgText("numberedImport", clean, idx);
}

export function dedupeTitle(baseTitle: string, existingTitles: string[]): string {
  return dedupeLabel(baseTitle, existingTitles, msgText("importedTopic"));
}

export function dedupeProjectName(baseName: string, existingNames: string[]): string {
  return dedupeLabel(baseName, existingNames, msgText("importedProject"));
}

export function materializeImportedMessages(params: {
  messages: ChatMessage[];
  newChatId: string;
  makeId: (prefix: string) => string;
  bots: BotConfig[];
  runtime?: Record<string, BotRuntimeState>;
}): { messages: ChatMessage[]; matchedHandles: string[] } {
  const { messages, newChatId, makeId, bots, runtime } = params;
  const { botByHandle, botById } = buildBotHandleLookup(bots, runtime);
  const oldToNewId = new Map<string, string>();
  const allocatedIds: string[] = [];

  for (const msg of messages) {
    const freshId = makeId("msg");
    allocatedIds.push(freshId);
    if (msg.id) {
      oldToNewId.set(msg.id, freshId);
    }
  }

  const matchedHandles = new Set<string>();
  const materialized: ChatMessage[] = messages.map((raw, index) => {
    const {
      seqId: _dropSeqId,
      regenerateRecipientId: _dropApproval,
      parseDegraded: _dropDegradedFlag,
      parseDegradedReason: _dropDegradedReason,
      ...rest
    } = raw;
    const handle = normalizeHandle(raw.botHandle);
    const matchedBot =
      (handle ? botByHandle[handle] : undefined) ||
      (raw.botId ? botById[raw.botId] : undefined);

    if (matchedBot && handle) {
      matchedHandles.add(handle);
    }

    const remappedRecipients = Array.from(
      new Set(
        [
          ...(raw.apiRecipientHandles || []).map((h) => botByHandle[normalizeHandle(h)]?.id || ""),
          ...(raw.apiRecipients || []).map((id) => botById[id]?.id || ""),
        ].filter(Boolean),
      ),
    );

    const freshMsgId = allocatedIds[index];
    const mappedReplyTarget = raw.replyTo ? oldToNewId.get(raw.replyTo.messageId) : undefined;
    const nextReplyTo = raw.replyTo
      ? mappedReplyTarget
        ? {
            ...raw.replyTo,
            messageId: mappedReplyTarget,
            versionId:
              raw.replyTo.versionId === legacyVersionIdForMessage(raw.replyTo.messageId)
                ? legacyVersionIdForMessage(mappedReplyTarget)
                : raw.replyTo.versionId,
          }
        : {
            ...raw.replyTo,
            sourceDeleted: true,
          }
      : undefined;

    const nextTriggerMessageId = raw.triggerMessageId
      ? oldToNewId.get(raw.triggerMessageId) || raw.triggerMessageId
      : undefined;

    const hasExplicitVersions = Array.isArray(raw.replyVersions) && raw.replyVersions.length > 0;
    const nextReplyVersions = hasExplicitVersions
      ? getMessageVersions(raw).map((v) => ({
          ...v,
          versionId:
            raw.id && v.versionId === legacyVersionIdForMessage(raw.id)
              ? legacyVersionIdForMessage(freshMsgId)
              : v.versionId,
        }))
      : undefined;
    const nextActiveVersionId = hasExplicitVersions
      ? raw.id && raw.activeVersionId === legacyVersionIdForMessage(raw.id)
        ? legacyVersionIdForMessage(freshMsgId)
        : raw.activeVersionId || nextReplyVersions?.[nextReplyVersions.length - 1]?.versionId
      : raw.activeVersionId;
    const nextAdoptionRecord = remapSingleAdoptionRecordForFork(raw.adoptionRecord, oldToNewId);

    return {
      ...rest,
      id: freshMsgId,
      chatId: newChatId,
      seqId: undefined,
      ...(handle ? { botHandle: handle } : {}),
      ...(matchedBot
        ? {
            botId: matchedBot.id,
            senderAvatar: isPeerReviewCardMessage(raw)
              ? raw.senderAvatar
              : matchedBot.avatar || raw.senderAvatar,
            senderColor: matchedBot.color || raw.senderColor,
          }
        : {}),
      ...(remappedRecipients.length > 0 ? { apiRecipients: remappedRecipients } : {}),
      ...(nextTriggerMessageId ? { triggerMessageId: nextTriggerMessageId } : {}),
      ...(nextReplyTo ? { replyTo: nextReplyTo } : {}),
      ...(hasExplicitVersions
        ? { replyVersions: nextReplyVersions, activeVersionId: nextActiveVersionId }
        : {}),
      ...(raw.adoptionRecord !== undefined
        ? nextAdoptionRecord
          ? { adoptionRecord: nextAdoptionRecord }
          : { adoptionRecord: undefined }
        : {}),
      attachments: raw.attachments?.map((att) => ({
        ...att,
        url: sanitizeAttachmentUrl(att.url),
        ...(matchedBot && att.botId ? { botId: matchedBot.id } : {}),
      })),
    };
  });

  return {
    messages: materialized,
    matchedHandles: Array.from(matchedHandles),
  };
}

export function remapModelOverridesToLocalBots(
  exportedOverrides: Record<string, string> | undefined,
  bots: BotConfig[],
  runtime?: Record<string, BotRuntimeState>,
): Record<string, string> {
  if (!exportedOverrides) return {};
  const { botByHandle, botById } = buildBotHandleLookup(bots, runtime);
  const out: Record<string, string> = {};
  for (const [key, model] of Object.entries(exportedOverrides)) {
    const cleanModel = (model || "").trim();
    if (!cleanModel) continue;
    const localBot = botByHandle[normalizeHandle(key)] || botById[key];
    if (localBot) {
      out[localBot.id] = cleanModel;
    }
  }
  return out;
}

export function buildMarkdownMinutes(params: {
  title: string;
  projectName?: string;
  messages: ChatMessage[];
  includeReasoning?: boolean;
  foldLongAttachments?: boolean;
  exportedAt?: string;
  integrity?: ExportIntegritySummary;
}): string {
  const {
    title,
    projectName,
    messages,
    includeReasoning = false,
    foldLongAttachments = true,
    exportedAt,
    integrity,
  } = params;

  const lines: string[] = [];
  lines.push(`# ${title.trim() || msgText("moonstoneChatNotes")}`);
  lines.push("");
  if (projectName?.trim()) {
    lines.push(msgText("exportProjectLabel", projectName.trim()));
  }
  lines.push(msgText("exported", exportedAt || new Date().toISOString()));
  lines.push(msgText("exportMessageCount", messages.filter((m) => !m.deletedAt).length));
  if (integrity?.status === "partial") {
    lines.push("");
    lines.push(`> ${msgText("partialExportBannerTitle")}`);
    lines.push(
      `> ${msgText(
        "partialExportBannerCounts",
        integrity.normalCount,
        integrity.degradedCount,
        integrity.failedCount,
        integrity.skippedCount,
        integrity.activelyExcludedCount,
      )}`,
    );
    for (const item of integrity.degradedItems.slice(0, 20)) {
      lines.push(
        `>${msgText("partialExportBannerDegradedItem", item.messageId, item.topicTitle || item.chatId, item.reason)}`,
      );
    }
  }
  lines.push("");
  lines.push("---");
  lines.push("");

  for (const msg of messages) {
    if (msg.deletedAt) continue;

    if (msg.kind === "context_divider") {
      if (msg.summary?.trim()) {
        lines.push(`## 📋 ${msg.text || msgText("stageReport")}${msg.useAsContextAnchor ? msgText("currentContextAnchor") : ""}`);
        lines.push("");
        lines.push(msg.summary.trim());
        lines.push("");
        lines.push("---");
        lines.push("");
      } else {
        lines.push(`> 🧹 ${msg.text || msgText("newContext")}`);
        lines.push("");
      }
      continue;
    }

    const roleTag = msg.senderType === "user" ? "👤" : "🤖";
    const exclTag = msg.excludeFromContext ? msgText("excludedFromContext") : "";
    const modelTag = msg.modelName ? ` · \`${msg.modelName}\`` : "";
    lines.push(`### ${roleTag} ${msg.senderName}${modelTag}${exclTag}`);
    lines.push(`<sub>${msg.createdAt}</sub>`);
    lines.push("");

    if (msg.replyTo?.excerpt) {
      const q = msg.replyTo.excerpt.replace(/\r?\n/g, " ");
      lines.push(msgText("quoting", msg.replyTo.senderName, q));
      lines.push("");
    }

    if (includeReasoning && msg.reasoning?.trim()) {
      lines.push("<details>");
      lines.push(msgText("summaryReasoningCharactersSummary", msg.reasoning.trim().length));
      lines.push("");
      lines.push(msg.reasoning.trim());
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }

    let body = (msg.text || "").replace(/\r\n/g, "\n").trim();
    if (foldLongAttachments && /(?:附件文件|Attachment) `/.test(body)) {
      body = body.replace(
        /(?:附件文件|Attachment) `([^`\n]+)`(?: 内容如下：|：|:)\n(`{3,})[^\n]*\n([\s\S]*?)\n\2/g,
        (_m, fname: string, fence: string, inner: string) => {
          const lineCount = inner.split("\n").length;
          if (lineCount <= 20) return _m;
          return msgText("detailsSummaryAttachmentLinesSummaryDetails", fname, lineCount, fence, inner, fence);
        },
      );
    }
    if (body) {
      lines.push(body);
      lines.push("");
    }

    if (msg.attachments && msg.attachments.length > 0) {
      const attList = msg.attachments
        .map((a) => `\`${a.name}\` (${a.size} B)`)
        .join("、");
      lines.push(msgText("attachments", attList));
      lines.push("");
    }
  }

  return `${lines.join("\n").replace(/\r\n/g, "\n").trimEnd()}\n`;
}

export interface TopicSnapshotAuditEntry {
  topic: Pick<RequirementItem, "id" | "title" | "chatId">;
  manifest: ChatExportTopicManifest;
  messages: ChatMessage[];
  degradedRecords: DegradedMessageRecord[];
  trustedLiveMessages?: readonly ChatMessage[];
}

export interface ExportReconciliationResult {
  status: "complete" | "partial_confirm_required" | "failed";
  failureReason?: string;
  summary: ExportIntegritySummary;
  messagesByChat: Record<string, ChatMessage[]>;
}

function isIntactTrustedMessage(candidate: ChatMessage | undefined, expected: ChatMessage): candidate is ChatMessage {
  if (!candidate || typeof candidate !== "object") return false;
  if (candidate.id !== expected.id || candidate.chatId !== expected.chatId) return false;
  if (candidate.createdAt !== expected.createdAt) return false;
  if (candidate.parseDegraded) return false;
  if (typeof candidate.text !== "string" || typeof candidate.senderName !== "string") return false;
  return true;
}

/**
 * Reconciles pinned export snapshots per topic against the independent snapshot manifest (BASE-02 / R-24).
 *
 * 1. Attempts to repair degraded JSON rows from trusted live memory first and re-validates.
 * 2. Verifies 1-to-1 topic set (including empty topics), exact message counts, unique ordered IDs,
 *    and message body/relation integrity.
 * 3. Separates active exclusions (`deletedAt`, opted-out reasoning) from degraded/failed records.
 * 4. Requires explicit user confirmation (`status: "partial_confirm_required"`) whenever any
 *    degraded record could not be repaired; fails closed (`status: "failed"`) on count/ID drift.
 */
export function reconcileExportSnapshots(
  entries: readonly TopicSnapshotAuditEntry[],
  opts?: {
    expectedTopicChatIds?: readonly string[];
    includeReasoning?: boolean;
  },
): ExportReconciliationResult {
  const expectedTopicIds = opts?.expectedTopicChatIds
    ? Array.from(new Set(opts.expectedTopicChatIds))
    : entries.map((e) => e.topic.chatId);

  const entryByChat = new Map(entries.map((e) => [e.topic.chatId, e]));
  let expectedMessages = 0;
  let normalCount = 0;
  let degradedCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let activelyExcludedCount = 0;
  let emptyTopics = 0;
  let exportedTopics = 0;
  const degradedItems: ExportDegradedItem[] = [];
  const messagesByChat: Record<string, ChatMessage[]> = {};
  const failureReasons: string[] = [];

  for (const chatId of expectedTopicIds) {
    const entry = entryByChat.get(chatId);
    if (!entry) {
      failedCount += 1;
      failureReasons.push(`missing_topic_snapshot:${chatId}`);
      continue;
    }
    exportedTopics += 1;
    const { manifest, topic } = entry;
    expectedMessages += manifest.expectedCount;
    if (manifest.expectedCount === 0) {
      emptyTopics += 1;
    }

    const trustedById = new Map<string, ChatMessage>();
    for (const live of entry.trustedLiveMessages || []) {
      if (live && live.id) {
        trustedById.set(live.id, live);
      }
    }

    const rawDegradedById = new Map<string, string>();
    for (const d of entry.degradedRecords) {
      rawDegradedById.set(d.id, d.reason);
    }

    const reconciledList: ChatMessage[] = [];
    const seenIds = new Set<string>();
    for (const msg of entry.messages) {
      if (!msg || typeof msg.id !== "string" || !msg.id) {
        failedCount += 1;
        failureReasons.push(`invalid_message_id:${chatId}`);
        continue;
      }
      if (seenIds.has(msg.id)) {
        failedCount += 1;
        failureReasons.push(`duplicate_message_id:${chatId}:${msg.id}`);
        continue;
      }
      seenIds.add(msg.id);

      let resolved = msg;
      let degradedReason = rawDegradedById.get(msg.id);
      if (degradedReason) {
        const candidate = trustedById.get(msg.id);
        if (isIntactTrustedMessage(candidate, msg)) {
          resolved = { ...candidate };
          degradedReason = undefined;
        }
      }

      if (typeof resolved.text !== "string") {
        failedCount += 1;
        failureReasons.push(`missing_message_text:${chatId}:${msg.id}`);
        continue;
      }

      if (resolved.deletedAt) {
        activelyExcludedCount += 1;
      } else if (opts?.includeReasoning === false && resolved.reasoning?.trim()) {
        activelyExcludedCount += 1;
      }

      if (degradedReason) {
        degradedCount += 1;
        degradedItems.push({
          chatId,
          topicTitle: topic.title,
          messageId: resolved.id,
          reason: degradedReason,
        });
      } else {
        normalCount += 1;
      }
      reconciledList.push(resolved);
    }

    // Verify exact 1-to-1 ordered ID match against independent snapshot manifest
    if (reconciledList.length !== manifest.expectedCount) {
      const diff = Math.abs(manifest.expectedCount - reconciledList.length);
      failedCount += Math.max(1, diff);
      failureReasons.push(
        `count_mismatch:${chatId}:expected=${manifest.expectedCount},actual=${reconciledList.length}`,
      );
    } else {
      for (let i = 0; i < manifest.expectedIds.length; i += 1) {
        if (reconciledList[i]?.id !== manifest.expectedIds[i]) {
          failedCount += 1;
          failureReasons.push(`order_or_id_mismatch:${chatId}:index=${i}`);
          break;
        }
      }
    }

    messagesByChat[chatId] = reconciledList;
  }

  const isFailed =
    failedCount > 0 ||
    failureReasons.length > 0 ||
    exportedTopics !== expectedTopicIds.length;
  const isPartial = !isFailed && (degradedCount > 0 || skippedCount > 0);

  const summary: ExportIntegritySummary = {
    status: isPartial ? "partial" : "complete",
    complete: !isFailed && !isPartial,
    expectedTopics: expectedTopicIds.length,
    exportedTopics,
    emptyTopics,
    expectedMessages,
    normalCount,
    degradedCount,
    failedCount,
    skippedCount,
    activelyExcludedCount,
    degradedItems,
  };

  if (isFailed) {
    return {
      status: "failed",
      failureReason: failureReasons.join("; ") || "export_integrity_mismatch",
      summary,
      messagesByChat,
    };
  }
  if (isPartial) {
    return {
      status: "partial_confirm_required",
      summary,
      messagesByChat,
    };
  }
  return {
    status: "complete",
    summary,
    messagesByChat,
  };
}

/**
 * Verifies generated Markdown minutes preserve chronological visible content without unexpected truncation (BASE-02).
 */
export function verifyMarkdownMinutesCompleteness(
  markdown: string,
  messages: readonly ChatMessage[],
): { ok: boolean; reason?: string } {
  if (!markdown || !markdown.endsWith("\n")) {
    return { ok: false, reason: "markdown_truncated_trailing_newline" };
  }
  let searchFrom = 0;
  for (const msg of messages) {
    if (msg.deletedAt) continue;
    if (msg.kind === "context_divider") {
      const summary = msg.summary?.trim();
      if (summary) {
        const probe = summary.split(/\r?\n/)[0]?.trim().slice(0, 40) || "";
        if (probe) {
          const pos = markdown.indexOf(probe, searchFrom);
          if (pos < 0) return { ok: false, reason: `missing_report_summary:${msg.id}` };
          searchFrom = pos + probe.length;
        }
      }
      continue;
    }
    const stampPos = markdown.indexOf(`<sub>${msg.createdAt}</sub>`, searchFrom);
    if (stampPos < 0) {
      return { ok: false, reason: `missing_or_reordered_message:${msg.id}` };
    }
    searchFrom = stampPos + msg.createdAt.length;
  }
  return { ok: true };
}
