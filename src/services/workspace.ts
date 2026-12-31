import { msgText } from "../i18n/messages.ts";
export {
  describeChannelPermission,
  detectHostPlatform,
  detectPhysicalWritePathsOverlap,
  evaluateChannelWriteScope,
  isSameOrAncestorPath,
  normalizePathSegments,
  type ChannelEnforcementKind,
  type ChannelKind,
  type ChannelPermissionDescriptor,
  type ChannelWriteGranularity,
  type HostPlatform,
  type WriteScopeBlockReason,
  type WriteScopeEvaluationResult,
} from "./channelPermissions.ts";
import type {
  ActiveChatTarget,
  ActiveProgress,
  ApiProfile,
  BotConfig,
  ChatMessage,
  DefaultGroupConfig,
  ProjectItem,
  ProjectWriteLock,
  RequirementItem,
  TopicForkOrigin,
  TurnAdoptionRecord,
} from "../types/workbench.ts";
import {
  getActiveVersion,
  legacyVersionIdForMessage,
  remapForkedMessagesWithVersions,
} from "./replyVersions.ts";

export interface BuiltInQuickSnippet {
  id: string;
  titleZh: string;
  titleEn: string;
  content: string;
}

export const BUILT_IN_QUICK_SNIPPETS: BuiltInQuickSnippet[] = [
  {
    id: "snip-review",
    titleZh: "🔍 代码严谨评审",
    titleEn: "🔍 Rigorous Code Review",
    get content() { return msgText("reviewTheseChangesForCorrectnessEdgeCases"); },
  },
  {
    id: "snip-root-cause",
    titleZh: "🩺 根因定位与最小修复",
    titleEn: "🩺 Root Cause & Minimal Fix",
    get content() { return msgText("identifyTheRootCauseAndTriggerThen"); },
  },
  {
    id: "snip-concise-plan",
    titleZh: "🧭 结构化对比结论",
    titleEn: "🧭 Structured Comparison",
    get content() { return msgText("useThreeConciseSectionsConclusionComparisonTable"); },
  },
  {
    id: "snip-unit-tests",
    titleZh: "🧪 补充边界单元测试",
    titleEn: "🧪 Add Edge-Case Tests",
    get content() { return msgText("addMinimalRunnableUnitTestsForCore"); },
  },
];

export function normalizeGroupsState(
  loadedGroup: DefaultGroupConfig | undefined,
  loadedGroups: DefaultGroupConfig[] | undefined,
  projects: ProjectItem[],
): DefaultGroupConfig[] {
  const seen = new Set<string>();
  const out: DefaultGroupConfig[] = [];

  const pushClean = (raw: DefaultGroupConfig | undefined, fallbackId?: string) => {
    if (!raw || typeof raw !== "object") return;
    const id = (raw.id || fallbackId || "").trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      name: (raw.name || "").trim() || msgText("groupChats"),
      botIds: Array.isArray(raw.botIds)
        ? raw.botIds.filter((b): b is string => typeof b === "string" && b.trim().length > 0)
        : [],
      mode: "mention",
      maxTurns: typeof raw.maxTurns === "number" && raw.maxTurns > 0 ? Math.round(raw.maxTurns) : 4,
      createdAt: raw.createdAt,
    });
  };

  if (Array.isArray(loadedGroups) && loadedGroups.length > 0) {
    for (const g of loadedGroups) {
      pushClean(g);
    }
  }
  if (loadedGroup) {
    pushClean(loadedGroup, "default");
  }
  if (out.length === 0) {
    out.push({
      id: "default",
      name: msgText("groupChats"),
      botIds: [],
      mode: "mention",
      maxTurns: 4,
    });
    seen.add("default");
  }

  for (const proj of projects) {
    const gid = (proj.groupId || "").trim();
    if (!gid || gid.startsWith("dm:") || seen.has(gid)) continue;
    seen.add(gid);
    out.push({
      id: gid,
      name: gid === "default" ? msgText("groupChats") : msgText("groupWithId", gid.slice(0, 6)),
      botIds: [...(out[0]?.botIds || [])],
      mode: "mention",
      maxTurns: 4,
    });
  }

  return out;
}

export function remapSingleAdoptionRecordForFork(
  rec: TurnAdoptionRecord | undefined,
  idMap: ReadonlyMap<string, string>,
): TurnAdoptionRecord | undefined {
  if (!rec) return undefined;
  const nextTurnKey = idMap.get(rec.turnKey);
  const nextAdoptedMsgId = idMap.get(rec.adoptedMessageId);
  if (!nextTurnKey || !nextAdoptedMsgId) return undefined;
  const nextAdoptedVersionId =
    rec.adoptedVersionId === legacyVersionIdForMessage(rec.adoptedMessageId)
      ? legacyVersionIdForMessage(nextAdoptedMsgId)
      : rec.adoptedVersionId;
  const nextExcluded = (rec.autoExcludedIds || [])
    .map((id) => idMap.get(id))
    .filter((id): id is string => Boolean(id));
  return {
    ...rec,
    turnKey: nextTurnKey,
    adoptedMessageId: nextAdoptedMsgId,
    adoptedVersionId: nextAdoptedVersionId,
    autoExcludedIds: nextExcluded,
  };
}

export function remapForkedTurnAdoptions(
  sourceAdoptions: Record<string, TurnAdoptionRecord> | undefined,
  idMap: ReadonlyMap<string, string>,
): Record<string, TurnAdoptionRecord> {
  const out: Record<string, TurnAdoptionRecord> = {};
  if (!sourceAdoptions) return out;
  for (const rec of Object.values(sourceAdoptions)) {
    const mapped = remapSingleAdoptionRecordForFork(rec, idMap);
    if (mapped) {
      out[mapped.turnKey] = mapped;
    }
  }
  return out;
}

export interface ForkedTopicSliceResult {
  messages: ChatMessage[];
  idMap: Map<string, string>;
  forkPointMessage: ChatMessage;
}

export function buildForkedTopicSlice(
  sourceMessages: ChatMessage[],
  forkUpToMessageId: string,
  newChatId: string,
  nextId: (prefix?: string) => string,
): ForkedTopicSliceResult | null {
  const active = sourceMessages.filter((m) => !m.deletedAt);
  const cutoffIdx = active.findIndex((m) => m.id === forkUpToMessageId);
  if (cutoffIdx < 0) return null;

  const forkPointMessage = active[cutoffIdx];
  const slice = active.slice(0, cutoffIdx + 1);
  const idMap = new Map<string, string>();
  for (const m of slice) {
    idMap.set(m.id, nextId("msg"));
  }

  const versionRemapped = remapForkedMessagesWithVersions(slice, idMap);
  const messages = slice.map((m, idx) => {
    const remapped = versionRemapped[idx];
    // Preserve unmapped deleted prompt ID so BUG-14 blocks regeneration when prompt was deleted
    const mappedTriggerId = m.triggerMessageId
      ? idMap.get(m.triggerMessageId) || m.triggerMessageId
      : undefined;
    const mappedAdoption = remapSingleAdoptionRecordForFork(m.adoptionRecord, idMap);
    return {
      ...remapped,
      chatId: newChatId,
      seqId: 0,
      ...(mappedTriggerId !== undefined ? { triggerMessageId: mappedTriggerId } : { triggerMessageId: undefined }),
      ...(m.adoptionRecord !== undefined
        ? mappedAdoption
          ? { adoptionRecord: mappedAdoption }
          : { adoptionRecord: undefined }
        : {}),
      replyVersions: remapped.replyVersions
        ? remapped.replyVersions.map((v) => ({ ...v }))
        : undefined,
      apiRecipients: m.apiRecipients ? [...m.apiRecipients] : undefined,
      apiRecipientHandles: m.apiRecipientHandles ? [...m.apiRecipientHandles] : undefined,
      attachments: m.attachments ? m.attachments.map((a) => ({ ...a })) : undefined,
      buttons: m.buttons ? m.buttons.map((row) => row.map((b) => ({ ...b }))) : undefined,
      reactions: m.reactions ? m.reactions.map((r) => ({ ...r })) : undefined,
    };
  });

  return {
    messages,
    idMap,
    forkPointMessage,
  };
}

export function buildForkedTopicMessages(
  sourceMessages: ChatMessage[],
  forkUpToMessageId: string,
  newChatId: string,
  nextId: (prefix?: string) => string,
): ChatMessage[] | null {
  return buildForkedTopicSlice(sourceMessages, forkUpToMessageId, newChatId, nextId)?.messages ?? null;
}

export function summarizeForkPointExcerpt(msg: ChatMessage, maxLen = 72): string {
  const raw =
    msg.kind === "context_divider"
      ? (msg.summary || msg.text || "").trim()
      : msg.senderType === "bot"
        ? (getActiveVersion(msg).text || msg.text || "").trim()
        : (msg.text || "").trim();
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (!singleLine) return "";
  return singleLine.length > maxLen ? `${singleLine.slice(0, maxLen)}…` : singleLine;
}

export function sanitizeTopicForkOrigin(raw: unknown): TopicForkOrigin | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const parentRequirementId =
    typeof obj.parentRequirementId === "string" ? obj.parentRequirementId.trim() : "";
  const parentChatId = typeof obj.parentChatId === "string" ? obj.parentChatId.trim() : "";
  const forkPointMessageId =
    typeof obj.forkPointMessageId === "string" ? obj.forkPointMessageId.trim() : "";
  if ((!parentRequirementId && !parentChatId) || !forkPointMessageId) {
    return undefined;
  }
  const parentTopicTitle =
    typeof obj.parentTopicTitle === "string" ? obj.parentTopicTitle.trim() : "";
  const forkPointSenderName =
    typeof obj.forkPointSenderName === "string" && obj.forkPointSenderName.trim()
      ? obj.forkPointSenderName.trim()
      : undefined;
  const forkPointExcerpt =
    typeof obj.forkPointExcerpt === "string" && obj.forkPointExcerpt.trim()
      ? obj.forkPointExcerpt.trim().slice(0, 160)
      : undefined;
  const forkedMessageCount =
    typeof obj.forkedMessageCount === "number" &&
    Number.isFinite(obj.forkedMessageCount) &&
    obj.forkedMessageCount >= 0
      ? Math.round(obj.forkedMessageCount)
      : undefined;
  const forkedAt =
    typeof obj.forkedAt === "string" && obj.forkedAt.trim()
      ? obj.forkedAt.trim()
      : "";
  return {
    parentRequirementId,
    parentChatId,
    parentTopicTitle,
    forkPointMessageId,
    ...(forkPointSenderName ? { forkPointSenderName } : {}),
    ...(forkPointExcerpt ? { forkPointExcerpt } : {}),
    ...(forkedMessageCount !== undefined ? { forkedMessageCount } : {}),
    forkedAt,
  };
}

export type TopicForkOriginLinkStatus =
  | "ok"
  | "parent_topic_missing"
  | "fork_message_deleted";

export interface ResolvedTopicForkOriginLink {
  status: TopicForkOriginLinkStatus;
  origin: TopicForkOrigin;
  parentTopic: RequirementItem | null;
  displayParentTitle: string;
  canJumpToParentTopic: boolean;
  canJumpToForkMessage: boolean;
}

/**
 * Resolves a branched topic's parent origin strictly by stable IDs (`parentRequirementId` / `parentChatId`),
 * NEVER falling back to same-named topics (NAV-01 & R-06).
 */
export function resolveTopicForkOriginLink(params: {
  topic: RequirementItem | null | undefined;
  requirements: readonly RequirementItem[];
  deletedRequirementTombstones?: Record<string, string>;
  knownParentMessages?: readonly ChatMessage[];
  deletedMessageTombstones?: Record<string, string>;
  verifiedMissingForkMessages?: Record<string, boolean>;
}): ResolvedTopicForkOriginLink | null {
  const { topic, requirements } = params;
  const origin = sanitizeTopicForkOrigin(topic?.forkOrigin);
  if (!topic || !origin) return null;

  const parentTopic =
    requirements.find((r) => {
      if (!r || r.deletedAt) return false;
      if (params.deletedRequirementTombstones?.[r.id]) return false;
      if (r.projectId !== topic.projectId) return false;
      if (origin.parentRequirementId && r.id === origin.parentRequirementId) return true;
      if (origin.parentChatId && r.chatId === origin.parentChatId) return true;
      return false;
    }) ?? null;

  if (!parentTopic) {
    return {
      status: "parent_topic_missing",
      origin,
      parentTopic: null,
      displayParentTitle: origin.parentTopicTitle || origin.parentRequirementId || "-",
      canJumpToParentTopic: false,
      canJumpToForkMessage: false,
    };
  }

  const displayParentTitle = parentTopic.title || origin.parentTopicTitle || parentTopic.id;
  const missingKey = `${parentTopic.chatId}:${origin.forkPointMessageId}`;
  const isTombstoned = Boolean(params.deletedMessageTombstones?.[origin.forkPointMessageId]);
  const isVerifiedMissing = Boolean(params.verifiedMissingForkMessages?.[missingKey]);
  const inMemoryMsg = params.knownParentMessages?.find(
    (m) => m.id === origin.forkPointMessageId,
  );
  const isDeletedInMemory = Boolean(inMemoryMsg?.deletedAt);

  if (isTombstoned || isVerifiedMissing || isDeletedInMemory) {
    return {
      status: "fork_message_deleted",
      origin,
      parentTopic,
      displayParentTitle,
      canJumpToParentTopic: true,
      canJumpToForkMessage: false,
    };
  }

  return {
    status: "ok",
    origin,
    parentTopic,
    displayParentTitle,
    canJumpToParentTopic: true,
    canJumpToForkMessage: true,
  };
}

export function buildPinnedSummaryMarkdown(
  topicTitle: string,
  pinnedMessages: ChatMessage[],
): string {
  const valid = pinnedMessages.filter((m) => !m.deletedAt && (m.summary?.trim() || m.text.trim()));
  if (valid.length === 0) return "";
  const header = msgText("pinnedMessagesFrom", topicTitle || msgText("currentTopic"), valid.length);
  const lines = valid.map((m, idx) => {
    const body = (m.summary?.trim() || m.text.trim()).replace(/\r\n/g, "\n");
    const clipped = body.length > 1200 ? msgText("truncated", body.slice(0, 1200)) : body;
    return `${idx + 1}. **${m.senderName}**（${m.createdAt.slice(0, 16).replace("T", " ")}）：\n${clipped}`;
  });
  return `${header}\n\n${lines.join("\n\n")}`;
}

export function reorderById<T extends { id: string }>(
  items: T[],
  id: string,
  direction: "up" | "down",
): T[] {
  const idx = items.findIndex((item) => item.id === id);
  if (idx < 0) return [...items];
  const target = direction === "up" ? idx - 1 : idx + 1;
  if (target < 0 || target >= items.length) return [...items];
  const next = [...items];
  const [moved] = next.splice(idx, 1);
  next.splice(target, 0, moved);
  return next;
}

export interface ResolvedChatScopeInfo {
  isPrivate: boolean;
  isTopicChat: boolean;
  scope: string;
  ownerBotId: string | null;
  groupId: string | null;
  requirement?: Pick<RequirementItem, "chatId" | "groupId"> & Partial<RequirementItem>;
}

export function resolveChatScopeInfo<
  T extends Pick<RequirementItem, "chatId" | "groupId">,
>(chatId: string, requirements: ReadonlyArray<T>): ResolvedChatScopeInfo {
  if (!chatId) {
    return {
      isPrivate: false,
      isTopicChat: false,
      scope: "",
      ownerBotId: null,
      groupId: null,
    };
  }
  const req = requirements.find((r) => r.chatId === chatId);
  if (req) {
    const scope = req.groupId;
    const isPrivate = scope.startsWith("dm:");
    return {
      isPrivate,
      isTopicChat: true,
      scope,
      ownerBotId: isPrivate ? scope.slice("dm:".length) : null,
      groupId: isPrivate ? null : scope,
      requirement: req,
    };
  }
  if (chatId.startsWith("grp:") || chatId.includes(":req:")) {
    if (chatId.startsWith("dm:")) {
      const dmRest = chatId.slice("dm:".length);
      const ownerBotId = dmRest.split(":proj:")[0] || dmRest;
      return {
        isPrivate: true,
        isTopicChat: true,
        scope: `dm:${ownerBotId}`,
        ownerBotId,
        groupId: null,
      };
    }
    const parts = chatId.split(":");
    const gid = chatId.startsWith("grp:") && parts.length >= 4 ? parts[1] : null;
    return {
      isPrivate: false,
      isTopicChat: true,
      scope: gid || "",
      ownerBotId: null,
      groupId: gid,
    };
  }
  if (chatId.startsWith("dm:")) {
    const ownerBotId = chatId.slice("dm:".length);
    return {
      isPrivate: true,
      isTopicChat: false,
      scope: chatId,
      ownerBotId,
      groupId: null,
    };
  }
  return {
    isPrivate: false,
    isTopicChat: false,
    scope: chatId,
    ownerBotId: null,
    groupId: null,
  };
}

export function hasProjectNameConflict(
  candidateName: string,
  existingNames: ReadonlyArray<string>,
): boolean {
  const clean = candidateName.trim().toLowerCase();
  if (!clean) return false;
  return existingNames.some((n) => n.trim().toLowerCase() === clean);
}

export function suggestMovedProjectName(
  baseName: string,
  existingNames: ReadonlyArray<string>,
  fallback = "Project",
): { conflict: boolean; suggestedName: string } {
  const clean = baseName.trim() || fallback;
  const used = new Set(existingNames.map((s) => s.trim().toLowerCase()).filter(Boolean));
  if (!used.has(clean.toLowerCase())) {
    return { conflict: false, suggestedName: clean };
  }
  const stemMatch = clean.match(/^(.*?)\s*\((\d+)\)$/);
  const stem = stemMatch && stemMatch[1].trim() ? stemMatch[1].trim() : clean;
  let idx = 2;
  while (used.has(`${stem} (${idx})`.toLowerCase())) {
    idx += 1;
  }
  return { conflict: true, suggestedName: `${stem} (${idx})` };
}

export function resolveChatGroupId(
  chatId: string,
  requirements: ReadonlyArray<Pick<RequirementItem, "chatId" | "groupId">>,
  groups: ReadonlyArray<Pick<DefaultGroupConfig, "id">>,
  fallbackGroupId?: string,
): string | null {
  if (!chatId) return null;
  const req = requirements.find((r) => r.chatId === chatId);
  if (req) {
    return req.groupId.startsWith("dm:") ? null : req.groupId;
  }
  if (chatId.startsWith("dm:")) return null;
  if (chatId.startsWith("grp:")) {
    const parts = chatId.split(":");
    if (parts.length >= 4 && groups.some((g) => g.id === parts[1])) {
      return parts[1];
    }
  }
  return fallbackGroupId ?? groups[0]?.id ?? null;
}

export function selectContextSyncBots(params: {
  bots: ReadonlyArray<BotConfig>;
  groups: ReadonlyArray<DefaultGroupConfig>;
  projectGroupId: string;
  onlyBotIds?: ReadonlyArray<string>;
}): { targetGroup: DefaultGroupConfig | null; eligibleBots: BotConfig[] } {
  const isPrivate = params.projectGroupId.startsWith("dm:");
  const targetGroup = isPrivate
    ? null
    : (params.groups.find((g) => g.id === params.projectGroupId) ?? null);
  const memberSet = new Set(targetGroup?.botIds ?? []);
  const onlySet = params.onlyBotIds ? new Set(params.onlyBotIds) : null;
  const eligibleBots = params.bots.filter(
    (b) =>
      !b.api &&
      (!onlySet || onlySet.has(b.id)) &&
      (isPrivate ? `dm:${b.id}` === params.projectGroupId : memberSet.has(b.id)),
  );
  return { targetGroup, eligibleBots };
}

export function evaluateTargetContextSync(params: {
  requiredBotIds: ReadonlyArray<string>;
  syncedOnlineBotIds: ReadonlyArray<string>;
  failedBotIds: ReadonlyArray<string>;
  bots: ReadonlyArray<Pick<BotConfig, "id" | "name">>;
}): { ok: boolean; failedBotNames: string[] } {
  if (params.requiredBotIds.length === 0) {
    return { ok: true, failedBotNames: [] };
  }
  const onlineSet = new Set(params.syncedOnlineBotIds);
  const failedSet = new Set(params.failedBotIds);
  const nameById = new Map(params.bots.map((b) => [b.id, b.name]));
  const failedBotNames: string[] = [];
  for (const id of params.requiredBotIds) {
    if (!onlineSet.has(id) || failedSet.has(id)) {
      failedBotNames.push(nameById.get(id) || id);
    }
  }
  return {
    ok: failedBotNames.length === 0,
    failedBotNames,
  };
}

export function migrateActiveTargetOnGroupDelete(
  activeTarget: ActiveChatTarget | null,
  deletedGroupId: string,
  fallbackGroupId: string,
): ActiveChatTarget | null {
  if (!activeTarget || activeTarget.kind !== "requirement") {
    return activeTarget;
  }
  if (activeTarget.groupId !== deletedGroupId) {
    return activeTarget;
  }
  return {
    ...activeTarget,
    groupId: fallbackGroupId,
  };
}

export function pruneGroupBotIds(
  groups: ReadonlyArray<DefaultGroupConfig>,
  validBotIds: ReadonlySet<string>,
  removedBotId?: string,
): DefaultGroupConfig[] {
  return groups.map((g) => ({
    ...g,
    botIds: g.botIds.filter((id) => id !== removedBotId && validBotIds.has(id)),
  }));
}

export function computeRemovedGroupBotIds(
  previousBotIds: ReadonlyArray<string>,
  nextBotIds: ReadonlyArray<string>,
): string[] {
  const nextSet = new Set(nextBotIds);
  const seen = new Set<string>();
  const removed: string[] = [];
  for (const id of previousBotIds) {
    if (!nextSet.has(id) && !seen.has(id)) {
      seen.add(id);
      removed.push(id);
    }
  }
  return removed;
}

export function isChatTargetStillAlive(params: {
  chatId: string;
  requirements: ReadonlyArray<Pick<RequirementItem, "chatId">>;
  bots: ReadonlyArray<Pick<BotConfig, "id">>;
}): boolean {
  const { chatId, requirements, bots } = params;
  if (!chatId) return false;
  if (chatId.startsWith("grp:") || chatId.includes(":req:")) {
    return requirements.some((r) => r.chatId === chatId);
  }
  if (chatId.startsWith("dm:")) {
    const botId = chatId.slice("dm:".length);
    return bots.some((b) => b.id === botId);
  }
  return false;
}

export function resolveLiveDispatchableBot(params: {
  botId: string;
  isPrivate: boolean;
  targetGroupId?: string | null;
  chatId?: string;
  requirements?: ReadonlyArray<Pick<RequirementItem, "chatId">>;
  bots: ReadonlyArray<BotConfig>;
  groups: ReadonlyArray<DefaultGroupConfig>;
  isOnline: (botId: string) => boolean;
}): BotConfig | null {
  if (
    params.chatId &&
    params.requirements &&
    !isChatTargetStillAlive({
      chatId: params.chatId,
      requirements: params.requirements,
      bots: params.bots,
    })
  ) {
    return null;
  }
  const liveBot = params.bots.find((b) => b.id === params.botId);
  if (!liveBot || liveBot.enabled === false) return null;
  if (!params.isOnline(liveBot.id)) return null;
  if (!params.isPrivate) {
    const grp = params.groups.find((g) => g.id === params.targetGroupId);
    if (!grp || !grp.botIds.includes(liveBot.id)) return null;
  }
  return liveBot;
}

export function findRegenerateTriggerUserMessage(
  messages: ReadonlyArray<ChatMessage>,
  botMessageId: string,
  deletedMessageIds?: { has(id: string): boolean } | Record<string, string>,
  overrideBotId?: string,
): ChatMessage | null {
  if (!botMessageId) return null;
  const isDeletedId = (id?: string): boolean => {
    if (!id || !deletedMessageIds) return false;
    if ("has" in deletedMessageIds && typeof deletedMessageIds.has === "function") {
      return deletedMessageIds.has(id);
    }
    return Boolean((deletedMessageIds as Record<string, string>)[id]);
  };

  const idx = messages.findIndex(
    (m) => m.id === botMessageId && !m.deletedAt && !isDeletedId(m.id) && m.senderType === "bot",
  );
  if (idx < 0) return null;
  const targetBotMsg = messages[idx];

  const originalBotId = targetBotMsg.botId;
  const switchingBot = Boolean(overrideBotId && overrideBotId !== originalBotId);
  const explicitTriggerId = targetBotMsg.triggerMessageId?.trim();
  if (explicitTriggerId) {
    if (isDeletedId(explicitTriggerId)) return null;
    for (let i = idx - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.id !== explicitTriggerId) continue;
      if (m.chatId !== targetBotMsg.chatId || m.deletedAt || m.senderType !== "user") return null;
      const approved = originalBotId && targetBotMsg.regenerateRecipientId === originalBotId;
      if (!switchingBot && !approved && (!originalBotId || !m.apiRecipients?.includes(originalBotId))) {
        return null;
      }
      return m;
    }
    return null;
  }

  // A peer's trigger cannot establish which prompt this legacy reply answered.
  if (!originalBotId) return null;
  let candidate: ChatMessage | null = null;
  for (let i = idx - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.chatId !== targetBotMsg.chatId) continue;
    if (m.kind === "context_divider" || (m.senderType === "bot" && m.botId === originalBotId)) break;
    if (m.senderType !== "user") continue;
    if (candidate || m.deletedAt || isDeletedId(m.id) || !m.apiRecipients?.includes(originalBotId)) {
      return null;
    }
    candidate = m;
  }
  return candidate;
}

export function takeLocalTrigger(queue: string[], explicitId?: string): string | undefined {
  if (!explicitId) return queue.shift();
  const index = queue.indexOf(explicitId);
  if (index >= 0) queue.splice(index, 1);
  return explicitId;
}

export function waitForLocalTurn(queue: SequentialQueueEntry, botId: string, triggerId: string) {
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const turn = { botId, triggerId, finish };
  queue.localTurn = turn;
  return done.finally(() => {
    if (queue.localTurn === turn) delete queue.localTurn;
  });
}

export interface SequentialQueueEntry {
  localTurn?: { botId: string; triggerId: string; finish: () => void };
  cancelled: boolean;
  botIds: Set<string>;
  triggerMessageId?: string;
  phase: "preparing" | "running";
}

export function tryReserveSequentialQueue(
  registry: Map<string, SequentialQueueEntry>,
  chatId: string,
  botIds: ReadonlyArray<string>,
): SequentialQueueEntry | null {
  if (!chatId || registry.has(chatId)) {
    return null;
  }
  const entry: SequentialQueueEntry = {
    cancelled: false,
    botIds: new Set(botIds),
    phase: "preparing",
  };
  registry.set(chatId, entry);
  return entry;
}

export function releaseSequentialQueueIfMatch(
  registry: Map<string, SequentialQueueEntry>,
  chatId: string,
  entry: SequentialQueueEntry | null | undefined,
): void {
  if (!entry) return;
  if (registry.get(chatId) === entry) {
    registry.delete(chatId);
  }
}

export interface WriteLockCoordinatorDeps {
  acquireBackendLock: (
    projectId: string,
    requirementId: string,
    requirementTitle: string,
    force: boolean,
    opts?: { projectName?: string; writePaths?: string[] },
  ) => Promise<{ acquired: boolean; holder?: ProjectWriteLock }>;
  releaseBackendLock: (projectId: string, requirementId: string, leaseId?: string) => Promise<void>;
  getProgress: () => readonly ActiveProgress[];
  resolveRequirementByChatId: (
    chatId: string,
  ) => Pick<RequirementItem, "id" | "projectId" | "chatId"> | undefined;
  resolveChatIdByRequirementId: (requirementId: string) => string | undefined;
  onHolderObserved?: (projectId: string, holder: ProjectWriteLock) => void;
  onRequirementUnlocked?: (projectId: string, requirementId: string) => void;
}

export interface WriteLockCoordinator {
  acquire: (
    proj: Pick<ProjectItem, "id"> & Partial<Pick<ProjectItem, "name" | "workDir" | "writeDirs">>,
    req: Pick<RequirementItem, "id" | "title" | "chatId">,
    force?: boolean,
  ) => Promise<
    | { ok: true; holder?: ProjectWriteLock; release: () => Promise<void> }
    | { ok: false; holder?: ProjectWriteLock }
  >;
  markLocalBotPending: (chatId: string, botId: string) => (() => void) | null;
  clearLocalBotPending: (chatId: string, botId?: string) => void;
  clearBotAcrossAllChats: (botId: string) => string[];
  hasRunningLocalTask: (chatId: string, botId?: string) => boolean;
  tryReleaseRequirement: (
    projectId: string,
    requirementId: string,
    chatId?: string,
  ) => Promise<boolean>;
  maybeReleaseForChat: (chatId: string) => Promise<boolean>;
  discardRequirementState: (projectId: string, requirementId: string, chatId?: string) => void;
}

export function createWriteLockCoordinator(deps: WriteLockCoordinatorDeps): WriteLockCoordinator {
  const managedRefCounts = new Map<string, number>();
  const activeLeases = new Map<string, Set<string>>();
  const pendingLocalBotsByChat = new Map<string, Map<string, symbol>>();

  const hasRunningLocalTask = (chatId: string, botId?: string): boolean => {
    if (!chatId) return false;
    const pending = pendingLocalBotsByChat.get(chatId);
    if (botId ? pending?.has(botId) : pending?.size) return true;
    return deps.getProgress().some(
      (p) => p.source === "local" && p.chatId === chatId && (!botId || p.botId === botId),
    );
  };

  // Serialize lock IPC globally so cross-project physical scope checks never race in flight.
  let lockChain: Promise<void> = Promise.resolve();
  function serialize<T>(_id: string, action: () => Promise<T>): Promise<T> {
    const result = lockChain.then(action);
    lockChain = result.then(() => {}, () => {});
    return result;
  }

  const releaseIfIdle = async (
    projectId: string,
    requirementId: string,
    chatId?: string,
  ): Promise<boolean> => {
    const lockKey = `${projectId}:${requirementId}`;
    if ((managedRefCounts.get(lockKey) ?? 0) > 0) {
      return false;
    }
    const cid = chatId ?? deps.resolveChatIdByRequirementId(requirementId);
    if (cid && hasRunningLocalTask(cid)) {
      return false;
    }
    const leases = activeLeases.get(lockKey);
    activeLeases.delete(lockKey);
    deps.onRequirementUnlocked?.(projectId, requirementId);
    try {
      if (leases && leases.size > 0) {
        for (const lid of leases) {
          await deps.releaseBackendLock(projectId, requirementId, lid);
        }
      } else {
        await deps.releaseBackendLock(projectId, requirementId);
      }
    } catch {
      // Ignore release errors when app closes or lock already moved
    }
    return true;
  };

  const tryReleaseRequirement: WriteLockCoordinator["tryReleaseRequirement"] = (pid, rid, cid) =>
    serialize(pid, () => releaseIfIdle(pid, rid, cid));

  const maybeReleaseForChat = async (chatId: string): Promise<boolean> => {
    const req = deps.resolveRequirementByChatId(chatId);
    if (!req) return false;
    return tryReleaseRequirement(req.projectId, req.id, req.chatId);
  };

  // Some terminal events carry only the chat and bot. Allow one outstanding
  // write per pair and scope send-error rollback to this reservation.
  const markLocalBotPending = (chatId: string, botId: string) => {
    if (!chatId || !botId || hasRunningLocalTask(chatId, botId)) return null;
    const pending = pendingLocalBotsByChat.get(chatId) ?? new Map<string, symbol>();
    const reservation = Symbol();
    pending.set(botId, reservation);
    pendingLocalBotsByChat.set(chatId, pending);
    return () => {
      if (pendingLocalBotsByChat.get(chatId)?.get(botId) === reservation) {
        clearLocalBotPending(chatId, botId);
      }
    };
  };

  const clearLocalBotPending = (chatId: string, botId?: string): void => {
    if (!chatId) return;
    if (!botId) {
      pendingLocalBotsByChat.delete(chatId);
      return;
    }
    const set = pendingLocalBotsByChat.get(chatId);
    if (!set) return;
    set.delete(botId);
    if (set.size === 0) {
      pendingLocalBotsByChat.delete(chatId);
    }
  };

  const clearBotAcrossAllChats = (botId: string): string[] => {
    if (!botId) return [];
    const affected: string[] = [];
    for (const [cid, set] of Array.from(pendingLocalBotsByChat.entries())) {
      if (set.delete(botId)) {
        affected.push(cid);
        if (set.size === 0) {
          pendingLocalBotsByChat.delete(cid);
        }
      }
    }
    return affected;
  };

  const discardRequirementState = (
    projectId: string,
    requirementId: string,
    chatId?: string,
  ): void => {
    const lockKey = `${projectId}:${requirementId}`;
    managedRefCounts.delete(lockKey);
    activeLeases.delete(lockKey);
    if (chatId) {
      pendingLocalBotsByChat.delete(chatId);
    }
  };

  const acquireBackend: WriteLockCoordinator["acquire"] = async (proj, req, force = false) => {
    const rawWritePaths: string[] = [];
    if (proj.workDir?.trim()) rawWritePaths.push(proj.workDir.trim());
    for (const d of proj.writeDirs || []) {
      if (d?.trim() && !rawWritePaths.includes(d.trim())) {
        rawWritePaths.push(d.trim());
      }
    }
    const lockOpts =
      proj.name || rawWritePaths.length > 0
        ? { projectName: proj.name, writePaths: rawWritePaths }
        : undefined;
    const res = await deps.acquireBackendLock(proj.id, req.id, req.title, force, lockOpts);
    if (!res.acquired) {
      if (res.holder) {
        deps.onHolderObserved?.(proj.id, res.holder);
      }
      return { ok: false, holder: res.holder };
    }
    if (res.holder) {
      deps.onHolderObserved?.(proj.id, res.holder);
    }
    const lockKey = `${proj.id}:${req.id}`;
    if (force) {
      const prefix = `${proj.id}:`;
      for (const existingKey of Array.from(managedRefCounts.keys())) {
        if (existingKey.startsWith(prefix) && existingKey !== lockKey) {
          managedRefCounts.delete(existingKey);
        }
      }
      for (const existingKey of Array.from(activeLeases.keys())) {
        if (existingKey.startsWith(prefix) && existingKey !== lockKey) {
          activeLeases.delete(existingKey);
        }
      }
    }
    if (res.holder?.lease_id) {
      const set = activeLeases.get(lockKey) ?? new Set<string>();
      set.add(res.holder.lease_id);
      activeLeases.set(lockKey, set);
    }
    managedRefCounts.set(lockKey, (managedRefCounts.get(lockKey) ?? 0) + 1);
    let released = false;
    return {
      ok: true,
      holder: res.holder,
      release: async () => {
        if (released) return;
        released = true;
        const next = (managedRefCounts.get(lockKey) ?? 1) - 1;
        if (next > 0) {
          managedRefCounts.set(lockKey, next);
          return;
        }
        managedRefCounts.delete(lockKey);
        await tryReleaseRequirement(proj.id, req.id, req.chatId);
      },
    };
  };

  return {
    acquire: (proj, req, force) => serialize(proj.id, () => acquireBackend(proj, req, force)),
    markLocalBotPending,
    clearLocalBotPending,
    clearBotAcrossAllChats,
    hasRunningLocalTask,
    tryReleaseRequirement,
    maybeReleaseForChat,
    discardRequirementState,
  };
}

export function describeDispatchRecipient(bot: BotConfig): string {
  if (!bot.api) {
    return `local:${bot.id}`;
  }
  return `api:${bot.id}:${bot.api.provider}:${(bot.api.baseUrl || "").trim()}:${bot.api.directMode || "plan"}`;
}

export function reconcileSnapshotHistory(
  snapshotHistory: readonly ChatMessage[],
  liveHistory: readonly ChatMessage[] | undefined,
  deletedIds?: Record<string, string>,
): ChatMessage[] {
  if (!liveHistory) {
    return snapshotHistory.filter((m) => !m.deletedAt && !(deletedIds && deletedIds[m.id]));
  }
  const liveById = new Map<string, ChatMessage>();
  for (const m of liveHistory) {
    if (!m.deletedAt && !(deletedIds && deletedIds[m.id])) {
      liveById.set(m.id, m);
    }
  }
  const out: ChatMessage[] = [];
  for (const snap of snapshotHistory) {
    if (snap.deletedAt || (deletedIds && deletedIds[snap.id])) continue;
    const live = liveById.get(snap.id);
    if (!live) continue;
    out.push(
      live.excludeFromContext && !snap.excludeFromContext
        ? { ...snap, excludeFromContext: true }
        : snap,
    );
  }
  return out;
}

export function isBotBusyInChat(params: {
  botId: string;
  chatId: string;
  apiPendingKeys: { has(key: string): boolean };
  queuedBotIds?: { has(botId: string): boolean } | null;
}): boolean {
  if (!params.botId || !params.chatId) return false;
  if (params.apiPendingKeys.has(`${params.botId}:${params.chatId}`)) return true;
  if (params.queuedBotIds?.has(params.botId)) return true;
  return false;
}

export type OpenCodeBuildValidationResult =
  | { needsLock: false; ok: true }
  | { needsLock: true; ok: false; reason: "missing_workdir" }
  | { needsLock: true; ok: true; project: ProjectItem; requirement: RequirementItem };

export function isDirectCliProvider(provider?: ApiProfile["provider"]): boolean {
  return (
    provider === "codex" ||
    provider === "antigravity" ||
    provider === "grok" ||
    provider === "opencode"
  );
}

export function validateOpenCodeBuildContext(params: {
  bot: Pick<BotConfig, "id" | "api">;
  chatId: string;
  requirements: ReadonlyArray<RequirementItem>;
  projects: ReadonlyArray<ProjectItem>;
}): OpenCodeBuildValidationResult {
  if (!isDirectCliProvider(params.bot.api?.provider) || params.bot.api?.directMode !== "build") {
    return { needsLock: false, ok: true };
  }
  const req = params.requirements.find((r) => r.chatId === params.chatId);
  const proj = req ? params.projects.find((p) => p.id === req.projectId) : undefined;
  if (!req || !proj || proj.groupId !== req.groupId || !proj.workDir?.trim()) {
    return { needsLock: true, ok: false, reason: "missing_workdir" };
  }
  return { needsLock: true, ok: true, project: proj, requirement: req };
}

export const validateDirectBuildContext = validateOpenCodeBuildContext;

export type ChatDispatchValidationFailureReason =
  | "chat_dead"
  | "bot_unavailable"
  | "wrong_bot_kind"
  | "not_member"
  | "invalid_topic_context"
  | "offline";

export type ChatDispatchValidationResult =
  | {
      ok: true;
      bot: BotConfig;
      isPrivate: boolean;
      groupId: string | null;
      requirement?: RequirementItem;
      project?: ProjectItem;
    }
  | {
      ok: false;
      reason: ChatDispatchValidationFailureReason;
      bot?: BotConfig;
    };

export function validateChatDispatchTarget(params: {
  botId: string;
  chatId: string;
  bots: ReadonlyArray<BotConfig>;
  groups: ReadonlyArray<DefaultGroupConfig>;
  requirements: ReadonlyArray<RequirementItem>;
  projects: ReadonlyArray<ProjectItem>;
  isOnline: (botId: string) => boolean;
  requireApiBot?: boolean;
  requireLocalBot?: boolean;
}): ChatDispatchValidationResult {
  const { chatId, botId, bots, groups, requirements, projects } = params;
  if (!isChatTargetStillAlive({ chatId, requirements, bots })) {
    return { ok: false, reason: "chat_dead" };
  }
  const bot = bots.find((b) => b.id === botId);
  if (!bot || bot.enabled === false) {
    return { ok: false, reason: "bot_unavailable" };
  }
  if (params.requireApiBot && !bot.api) {
    return { ok: false, reason: "wrong_bot_kind", bot };
  }
  if (params.requireLocalBot && Boolean(bot.api)) {
    return { ok: false, reason: "wrong_bot_kind", bot };
  }

  const isTopicChat =
    requirements.some((r) => r.chatId === chatId) ||
    chatId.startsWith("grp:") ||
    chatId.includes(":req:");
  let isPrivate = chatId.startsWith("dm:");
  let groupId: string | null = null;
  let req: RequirementItem | undefined;
  let proj: ProjectItem | undefined;

  if (isTopicChat) {
    req = requirements.find((r) => r.chatId === chatId);
    proj = req ? projects.find((p) => p.id === req?.projectId) : undefined;
    if (!req || !proj || req.projectId !== proj.id || proj.groupId !== req.groupId) {
      return { ok: false, reason: "invalid_topic_context", bot };
    }
    isPrivate = req.groupId.startsWith("dm:");
    if (isPrivate) {
      const ownerBotId = req.groupId.slice("dm:".length);
      if (ownerBotId !== bot.id) {
        return { ok: false, reason: "not_member", bot };
      }
    } else {
      groupId = req.groupId;
      const grp = groups.find((g) => g.id === groupId);
      if (!grp || !grp.botIds.includes(bot.id)) {
        return { ok: false, reason: "not_member", bot };
      }
    }
  } else if (isPrivate) {
    if (chatId !== `dm:${bot.id}`) {
      return { ok: false, reason: "not_member", bot };
    }
  } else {
    return { ok: false, reason: "chat_dead", bot };
  }

  if (!params.isOnline(bot.id)) {
    return { ok: false, reason: "offline", bot };
  }

  return {
    ok: true,
    bot,
    isPrivate,
    groupId,
    requirement: req,
    project: proj,
  };
}
