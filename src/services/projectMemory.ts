import { msgText } from "../i18n/messages.ts";
import { estimateTextTokens } from "./contextPipeline.ts";
import { getActiveVersion } from "./replyVersions.ts";
import type {
  ChatMessage,
  ProjectMemoryCandidate,
  ProjectMemoryCategory,
  ProjectMemoryInjectionMode,
  ProjectMemoryItem,
  ProjectMemorySourceRef,
  ProjectMemoryStatus,
} from "@/types/workbench";

export type MemoryAuthRejectionReason =
  | "ok"
  | "private_chat"
  | "wrong_project"
  | "deleted"
  | "superseded"
  | "archived"
  | "archive_only"
  | "bot_not_allowed"
  | "share_scope_restricted";

export interface MemorySourceLinkStatus {
  hasSource: boolean;
  broken: boolean;
  reason: "topic_missing" | "message_missing" | "version_missing" | null;
}

export type ResolvedMemoryTraceStatus =
  | "included_explicit"
  | "included_always"
  | "deduped_with_project_bg"
  | "trimmed_budget_tokens"
  | "excluded_temp_turn";

export interface ResolvedMemoryEntry {
  readonly item: ProjectMemoryItem;
  readonly isExplicit: boolean;
  readonly status: ResolvedMemoryTraceStatus;
  readonly formattedLine: string;
  readonly estimatedTokens: number;
  readonly dualSourceWithProjectBg: boolean;
}

export interface DualSourceRemainingWarning {
  readonly memoryId: string;
  readonly memoryTitle: string;
  readonly remainingActiveSource: "project_bg" | "project_memory";
}

export interface ProjectMemorySelectionResult {
  readonly entries: ResolvedMemoryEntry[];
  readonly includedEntries: ResolvedMemoryEntry[];
  readonly dedupedWithProjectBgEntries: ResolvedMemoryEntry[];
  readonly omittedAlwaysEntries: ResolvedMemoryEntry[];
  readonly excludedTempEntries: ResolvedMemoryEntry[];
  readonly dualSourceRemainingWarnings: DualSourceRemainingWarning[];
  readonly requiredConstraintOverflow: boolean;
  readonly formattedSection: string;
  readonly memoryTokens: number;
}

export interface SupersededReportConflict {
  readonly superseded: ProjectMemoryItem;
  readonly replacement?: ProjectMemoryItem;
}

export function normalizeMemoryCategory(raw?: string | null): ProjectMemoryCategory {
  if (raw === "convention" || raw === "pitfall") return raw;
  return "decision";
}

export function normalizeMemoryStatus(raw?: string | null): ProjectMemoryStatus {
  if (raw === "superseded" || raw === "archived") return raw;
  return "active";
}

export function normalizeMemoryInjectionMode(raw?: string | null): ProjectMemoryInjectionMode {
  if (raw === "always" || raw === "archive_only") return raw;
  return "on_demand";
}

export function formatMemoryCategoryLabel(category: ProjectMemoryCategory): string {
  if (category === "convention") return msgText("memoryCategoryConvention");
  if (category === "pitfall") return msgText("memoryCategoryPitfall");
  return msgText("memoryCategoryDecision");
}

export function formatSingleMemoryEntry(item: ProjectMemoryItem): string {
  const cat = formatMemoryCategoryLabel(item.category);
  const title = item.title.trim();
  const body = item.content.trim();
  return title ? `- [${cat}] **${title}**: ${body}` : `- [${cat}] ${body}`;
}

export function normalizeMemoryTextForExactMatch(raw: string): string {
  return (raw || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

/**
 * R-03 & Section 4.1.2: Detects ONLY exact text duplication between a Project Memory item
 * and `project.background` (never fuzzy-merges merely similar rules).
 */
export function isExactDuplicateOfProjectBackground(
  item: Pick<ProjectMemoryItem, "title" | "content">,
  projectBackground: string,
): boolean {
  const normBg = normalizeMemoryTextForExactMatch(projectBackground);
  const normContent = normalizeMemoryTextForExactMatch(item.content);
  if (!normBg || !normContent) return false;
  if (normBg === normContent) return true;

  const cleanTitle = (item.title || "").trim();
  const titledColon = cleanTitle ? normalizeMemoryTextForExactMatch(`${cleanTitle}: ${item.content}`) : "";
  const titledFullColon = cleanTitle ? normalizeMemoryTextForExactMatch(`${cleanTitle}：${item.content}`) : "";
  const bulleted = normalizeMemoryTextForExactMatch(`- ${item.content}`);
  const starBulleted = normalizeMemoryTextForExactMatch(`* ${item.content}`);

  const bgLines = new Set(normBg.split("\n"));
  if (!normContent.includes("\n")) {
    if (
      bgLines.has(normContent) ||
      bgLines.has(bulleted) ||
      bgLines.has(starBulleted) ||
      (titledColon && (bgLines.has(titledColon) || bgLines.has(`- ${titledColon}`))) ||
      (titledFullColon && (bgLines.has(titledFullColon) || bgLines.has(`- ${titledFullColon}`)))
    ) {
      return true;
    }
  }

  // Multi-line exact paragraph match
  const bgParagraphs = projectBackground
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map(normalizeMemoryTextForExactMatch)
    .filter(Boolean);
  return bgParagraphs.some(
    (p) =>
      p === normContent ||
      (Boolean(titledColon) && p === titledColon) ||
      (Boolean(titledFullColon) && p === titledFullColon),
  );
}

/**
 * MEM-01 / MEM-03 / Section 4.1 / Section 7.2:
 * Enforces project isolation, private-DM exclusion, deletion tombstones, lifecycle status,
 * allowed recipient model list, and group context share-scope boundaries.
 */
export function evaluateMemoryAuthorizationForBot(
  item: ProjectMemoryItem,
  params: {
    projectId: string;
    botId: string;
    isPrivate?: boolean;
    isTopicChat?: boolean;
    shareGroupContext?: boolean;
    deletedTombstones?: Readonly<Record<string, string>>;
  },
): { allowed: boolean; reason: MemoryAuthRejectionReason } {
  if (params.isPrivate || params.isTopicChat === false || !params.projectId) {
    return { allowed: false, reason: "private_chat" };
  }
  if (!item || item.projectId !== params.projectId) {
    return { allowed: false, reason: "wrong_project" };
  }
  if (item.deletedAt || (params.deletedTombstones && params.deletedTombstones[item.id])) {
    return { allowed: false, reason: "deleted" };
  }
  if (item.status === "superseded" || item.supersededById) {
    return { allowed: false, reason: "superseded" };
  }
  if (item.status === "archived") {
    return { allowed: false, reason: "archived" };
  }
  if (item.injectionMode === "archive_only") {
    return { allowed: false, reason: "archive_only" };
  }
  if (Array.isArray(item.allowedBotIds) && item.allowedBotIds.length > 0) {
    if (!params.botId || !item.allowedBotIds.includes(params.botId)) {
      return { allowed: false, reason: "bot_not_allowed" };
    }
  }
  if (
    params.shareGroupContext === false &&
    Array.isArray(item.source?.originBotIds) &&
    item.source!.originBotIds!.length > 0 &&
    params.botId &&
    !item.source!.originBotIds!.includes(params.botId)
  ) {
    return { allowed: false, reason: "share_scope_restricted" };
  }
  return { allowed: true, reason: "ok" };
}

/**
 * MEM-01: Verifies whether a memory item's linked topic/message/version still exists.
 */
export function inspectMemorySourceLink(
  item: ProjectMemoryItem,
  ctx: {
    existingChatIds: ReadonlySet<string>;
    messagesById?: ReadonlyMap<string, ChatMessage>;
  },
): MemorySourceLinkStatus {
  const src = item.source;
  if (!src || (!src.chatId && !src.messageId)) {
    return { hasSource: false, broken: false, reason: null };
  }
  if (src.chatId && !ctx.existingChatIds.has(src.chatId)) {
    return { hasSource: true, broken: true, reason: "topic_missing" };
  }
  if (src.messageId && ctx.messagesById) {
    const msg = ctx.messagesById.get(src.messageId);
    if (!msg || msg.deletedAt) {
      return { hasSource: true, broken: true, reason: "message_missing" };
    }
    if (src.versionId) {
      const legacyId = `v1:${msg.id}`;
      const vers = msg.replyVersions || [];
      const versionFound =
        vers.length === 0
          ? src.versionId === legacyId || src.versionId === msg.id
          : vers.some((v) => v.versionId === src.versionId);
      if (!versionFound) {
        return { hasSource: true, broken: true, reason: "version_missing" };
      }
    }
  }
  return { hasSource: true, broken: false, reason: null };
}

/**
 * MEM-03 & PERF-06: Fast O(N) permission-filtered keyword search for `@记忆` (`p95 <= 200ms` on 1,000 items).
 * Never uses vector embeddings; filters strictly by project, active status, and recipient authorization first.
 */
export function searchProjectMemoriesForTargets(
  items: readonly ProjectMemoryItem[],
  params: {
    projectId: string;
    targetBotIds: readonly string[];
    query?: string;
    isPrivate?: boolean;
    isTopicChat?: boolean;
    shareGroupContext?: boolean;
    deletedTombstones?: Readonly<Record<string, string>>;
    limit?: number;
  },
): ProjectMemoryItem[] {
  if (params.isPrivate || params.isTopicChat === false || !params.projectId) {
    return [];
  }
  const cleanQuery = (params.query || "").trim().toLowerCase();
  const tokens = cleanQuery ? cleanQuery.split(/\s+/).filter(Boolean) : [];
  const botIds = params.targetBotIds.length > 0 ? params.targetBotIds : [""];
  const maxItems = params.limit && params.limit > 0 ? params.limit : 50;

  const scored: Array<{ item: ProjectMemoryItem; score: number }> = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item.projectId !== params.projectId) continue;
    // Must be authorized for at least one target model in the composer (per-model assembly enforces exact per-model authorization)
    let authorizedForAny = false;
    for (let b = 0; b < botIds.length; b += 1) {
      const bid = botIds[b];
      if (!bid) {
        // When no specific model is selected yet, check project/status/lifecycle eligibility
        if (
          !item.deletedAt &&
          !(params.deletedTombstones && params.deletedTombstones[item.id]) &&
          item.status === "active" &&
          !item.supersededById &&
          item.injectionMode !== "archive_only"
        ) {
          authorizedForAny = true;
          break;
        }
      } else if (
        evaluateMemoryAuthorizationForBot(item, {
          projectId: params.projectId,
          botId: bid,
          isPrivate: params.isPrivate,
          isTopicChat: params.isTopicChat,
          shareGroupContext: params.shareGroupContext,
          deletedTombstones: params.deletedTombstones,
        }).allowed
      ) {
        authorizedForAny = true;
        break;
      }
    }
    if (!authorizedForAny) continue;

    if (tokens.length === 0) {
      scored.push({
        item,
        score: item.injectionMode === "always" ? 10 : 5,
      });
      continue;
    }

    const titleLower = item.title.toLowerCase();
    const contentLower = item.content.toLowerCase();
    const catLower = item.category.toLowerCase();
    let matchedAll = true;
    let score = 0;
    for (let t = 0; t < tokens.length; t += 1) {
      const tok = tokens[t];
      const inTitle = titleLower.includes(tok);
      const inContent = contentLower.includes(tok);
      const inCat = catLower.includes(tok);
      if (!inTitle && !inContent && !inCat) {
        matchedAll = false;
        break;
      }
      if (titleLower === tok) score += 30;
      else if (inTitle) score += 15;
      if (inContent) score += 6;
      if (inCat) score += 4;
    }
    if (matchedAll) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.item.updatedAt || "").localeCompare(a.item.updatedAt || "");
  });
  return scored.slice(0, maxItems).map((s) => s.item);
}

/**
 * Section 4.1 & R-03: Resolves exact per-model memory injection plan, budget priority
 * (explicit `@记忆` > resident `always`), and exact duplicate deduplication against `project.background`.
 */
export function resolveProjectMemorySelection(params: {
  items: readonly ProjectMemoryItem[];
  projectId: string;
  botId: string;
  isPrivate?: boolean;
  isTopicChat?: boolean;
  shareGroupContext?: boolean;
  explicitMemoryIds?: readonly string[];
  tempExcludedMemoryIds?: ReadonlySet<string> | readonly string[];
  includeProjectBg?: boolean;
  projectBackground?: string;
  availableBudgetTokens?: number;
  deletedTombstones?: Readonly<Record<string, string>>;
}): ProjectMemorySelectionResult {
  const emptyResult: ProjectMemorySelectionResult = {
    entries: [],
    includedEntries: [],
    dedupedWithProjectBgEntries: [],
    omittedAlwaysEntries: [],
    excludedTempEntries: [],
    dualSourceRemainingWarnings: [],
    requiredConstraintOverflow: false,
    formattedSection: "",
    memoryTokens: 0,
  };
  if (params.isPrivate || params.isTopicChat === false || !params.projectId) {
    return emptyResult;
  }

  const explicitOrder = new Map<string, number>();
  (params.explicitMemoryIds ?? []).forEach((id, idx) => {
    if (id && !explicitOrder.has(id)) explicitOrder.set(id, idx);
  });
  const tempExcludedSet: ReadonlySet<string> =
    params.tempExcludedMemoryIds instanceof Set
      ? params.tempExcludedMemoryIds
      : new Set(params.tempExcludedMemoryIds ?? []);

  const rawProjectBg = (params.projectBackground || "").trim();
  const projectBgActive = Boolean(params.includeProjectBg && rawProjectBg);

  const explicitAuthorized: ProjectMemoryItem[] = [];
  const alwaysAuthorized: ProjectMemoryItem[] = [];

  for (const item of params.items) {
    const auth = evaluateMemoryAuthorizationForBot(item, {
      projectId: params.projectId,
      botId: params.botId,
      isPrivate: params.isPrivate,
      isTopicChat: params.isTopicChat,
      shareGroupContext: params.shareGroupContext,
      deletedTombstones: params.deletedTombstones,
    });
    if (!auth.allowed) continue;

    if (explicitOrder.has(item.id)) {
      explicitAuthorized.push(item);
    } else if (item.injectionMode === "always") {
      alwaysAuthorized.push(item);
    }
  }

  explicitAuthorized.sort((a, b) => (explicitOrder.get(a.id) ?? 0) - (explicitOrder.get(b.id) ?? 0));
  alwaysAuthorized.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));

  const budgetLimit =
    typeof params.availableBudgetTokens === "number" && Number.isFinite(params.availableBudgetTokens)
      ? Math.max(0, params.availableBudgetTokens)
      : Number.POSITIVE_INFINITY;

  const headerOverheadTokens = estimateTextTokens(msgText("projectMemoryHeader", ""));
  let usedTokens = 0;
  let hasAnyEmittedLine = false;
  let requiredConstraintOverflow = false;

  const entries: ResolvedMemoryEntry[] = [];
  const includedEntries: ResolvedMemoryEntry[] = [];
  const dedupedWithProjectBgEntries: ResolvedMemoryEntry[] = [];
  const omittedAlwaysEntries: ResolvedMemoryEntry[] = [];
  const excludedTempEntries: ResolvedMemoryEntry[] = [];
  const dualSourceRemainingWarnings: DualSourceRemainingWarning[] = [];

  const processCandidate = (item: ProjectMemoryItem, isExplicit: boolean) => {
    const formattedLine = formatSingleMemoryEntry(item);
    const lineTokens = estimateTextTokens(formattedLine) + 2;
    const exactDupOfBg = rawProjectBg ? isExactDuplicateOfProjectBackground(item, rawProjectBg) : false;

    if (tempExcludedSet.has(item.id)) {
      const entry: ResolvedMemoryEntry = {
        item,
        isExplicit,
        status: "excluded_temp_turn",
        formattedLine,
        estimatedTokens: lineTokens,
        dualSourceWithProjectBg: exactDupOfBg,
      };
      entries.push(entry);
      excludedTempEntries.push(entry);
      if (exactDupOfBg && projectBgActive) {
        dualSourceRemainingWarnings.push({
          memoryId: item.id,
          memoryTitle: item.title,
          remainingActiveSource: "project_bg",
        });
      }
      return;
    }

    // R-03: If Project Background is currently included AND contains an exact duplicate,
    // emit only ONCE (via Project Background) while preserving dual-source lineage.
    if (exactDupOfBg && projectBgActive) {
      const entry: ResolvedMemoryEntry = {
        item,
        isExplicit,
        status: "deduped_with_project_bg",
        formattedLine,
        estimatedTokens: 0,
        dualSourceWithProjectBg: true,
      };
      entries.push(entry);
      dedupedWithProjectBgEntries.push(entry);
      return;
    }

    if (exactDupOfBg && !projectBgActive) {
      // User excluded Project Background, so this exact rule now enters via Project Memory;
      // surface R-03 warning that Project Memory still carries it (allowing one-click Exclude Both).
      dualSourceRemainingWarnings.push({
        memoryId: item.id,
        memoryTitle: item.title,
        remainingActiveSource: "project_memory",
      });
    }

    const projectedCost = (hasAnyEmittedLine ? usedTokens : headerOverheadTokens) + lineTokens;
    if (isExplicit) {
      if (projectedCost > budgetLimit) {
        requiredConstraintOverflow = true;
      }
      hasAnyEmittedLine = true;
      usedTokens = projectedCost;
      const entry: ResolvedMemoryEntry = {
        item,
        isExplicit: true,
        status: "included_explicit",
        formattedLine,
        estimatedTokens: lineTokens,
        dualSourceWithProjectBg: exactDupOfBg,
      };
      entries.push(entry);
      includedEntries.push(entry);
      return;
    }

    // Resident `always` memory: omit cleanly if budget exceeded (Section 4.1.3)
    if (projectedCost > budgetLimit) {
      const entry: ResolvedMemoryEntry = {
        item,
        isExplicit: false,
        status: "trimmed_budget_tokens",
        formattedLine,
        estimatedTokens: lineTokens,
        dualSourceWithProjectBg: exactDupOfBg,
      };
      entries.push(entry);
      omittedAlwaysEntries.push(entry);
      return;
    }

    hasAnyEmittedLine = true;
    usedTokens = projectedCost;
    const entry: ResolvedMemoryEntry = {
      item,
      isExplicit: false,
      status: "included_always",
      formattedLine,
      estimatedTokens: lineTokens,
      dualSourceWithProjectBg: exactDupOfBg,
    };
    entries.push(entry);
    includedEntries.push(entry);
  };

  for (const item of explicitAuthorized) {
    processCandidate(item, true);
  }
  for (const item of alwaysAuthorized) {
    processCandidate(item, false);
  }

  const lines = includedEntries.map((e) => e.formattedLine);
  const formattedSection =
    lines.length > 0 ? msgText("projectMemoryHeader", lines.join("\n")) : "";
  const memoryTokens = formattedSection ? estimateTextTokens(formattedSection) : 0;

  return {
    entries,
    includedEntries,
    dedupedWithProjectBgEntries,
    omittedAlwaysEntries,
    excludedTempEntries,
    dualSourceRemainingWarnings,
    requiredConstraintOverflow,
    formattedSection,
    memoryTokens,
  };
}

/**
 * R-12: Detects when an older Meeting Report (anchor or explicitly quoted) still contains
 * a superseded project memory decision, without modifying the historical report text.
 */
export function detectSupersededMemoriesInReport(
  reportMsg: ChatMessage | undefined,
  projectMemories: readonly ProjectMemoryItem[],
  projectId: string,
): SupersededReportConflict[] {
  if (!reportMsg || reportMsg.kind !== "context_divider" || !projectId) return [];
  const summary = (reportMsg.summary || "").trim();
  if (!summary) return [];
  const summaryLower = summary.toLowerCase();

  const byId = new Map<string, ProjectMemoryItem>();
  for (const m of projectMemories) {
    if (m.projectId === projectId && !m.deletedAt) {
      byId.set(m.id, m);
    }
  }

  const conflicts: SupersededReportConflict[] = [];
  for (const mem of byId.values()) {
    if (mem.status !== "superseded" && !mem.supersededById) continue;
    const linkedDirectly = mem.source?.messageId === reportMsg.id;
    const contentProbe = mem.content.trim().toLowerCase();
    const titleProbe = mem.title.trim().toLowerCase();
    const textMatched =
      (contentProbe.length >= 6 && summaryLower.includes(contentProbe)) ||
      (titleProbe.length >= 6 && summaryLower.includes(titleProbe));
    if (linkedDirectly || textMatched) {
      let replacement = mem.supersededById ? byId.get(mem.supersededById) : undefined;
      const seen = new Set<string>([mem.id]);
      while (replacement?.supersededById && !seen.has(replacement.supersededById)) {
        seen.add(replacement.supersededById);
        const next = byId.get(replacement.supersededById);
        if (!next) break;
        replacement = next;
      }
      conflicts.push({ superseded: mem, replacement });
    }
  }
  return conflicts;
}

/**
 * MEM-01: Applies an atomic supersede update so `oldId` becomes `superseded` and
 * links bidirectionally (`supersedesId` <-> `supersededById`) with the new active decision.
 */
export function supersedeProjectMemory(
  existingItems: readonly ProjectMemoryItem[],
  targetOldId: string,
  newDraft: {
    id: string;
    projectId: string;
    category: ProjectMemoryCategory;
    title: string;
    content: string;
    injectionMode?: ProjectMemoryInjectionMode;
    allowedBotIds?: string[];
    source?: ProjectMemorySourceRef | null;
  },
  nowIso = new Date().toISOString(),
): ProjectMemoryItem[] {
  const oldItem = existingItems.find((m) => m.id === targetOldId && !m.deletedAt);
  const inheritedMode =
    newDraft.injectionMode ?? (oldItem?.injectionMode === "always" ? "always" : "on_demand");

  const created: ProjectMemoryItem = {
    id: newDraft.id,
    projectId: newDraft.projectId,
    category: normalizeMemoryCategory(newDraft.category),
    title: newDraft.title.trim(),
    content: newDraft.content.trim(),
    status: "active",
    injectionMode: normalizeMemoryInjectionMode(inheritedMode),
    allowedBotIds: newDraft.allowedBotIds?.length ? [...newDraft.allowedBotIds] : undefined,
    supersedesId: oldItem ? oldItem.id : null,
    supersededById: null,
    source: newDraft.source ?? null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const updated = existingItems.map((item) => {
    if (item.id === targetOldId) {
      return {
        ...item,
        status: "superseded" as const,
        supersededById: created.id,
        updatedAt: nowIso,
      };
    }
    return { ...item };
  });
  return [created, ...updated];
}

export function findConflictingActiveMemory(
  candidate: Pick<ProjectMemoryCandidate, "title" | "content" | "category">,
  activeMemories: readonly ProjectMemoryItem[],
): ProjectMemoryItem | null {
  const candTitle = candidate.title.trim().toLowerCase();
  const candContent = normalizeMemoryTextForExactMatch(candidate.content).toLowerCase();
  if (!candTitle && !candContent) return null;

  for (const existing of activeMemories) {
    if (existing.deletedAt || existing.status !== "active" || existing.supersededById) continue;
    const exTitle = existing.title.trim().toLowerCase();
    const exContent = normalizeMemoryTextForExactMatch(existing.content).toLowerCase();
    if (candTitle && exTitle && (candTitle === exTitle || (candTitle.length >= 6 && exTitle.includes(candTitle)) || (exTitle.length >= 6 && candTitle.includes(exTitle)))) {
      return existing;
    }
    if (candContent && exContent && candContent === exContent) {
      return existing;
    }
  }
  return null;
}

export interface PreparedMemoryExtractionSource {
  readonly messageId: string;
  readonly chatId: string;
  readonly topicTitle: string;
  readonly versionId?: string;
  readonly sourceKind: "meeting_report" | "pinned_message";
  readonly label: string;
  readonly text: string;
  readonly estimatedTokens: number;
  readonly originBotIds: string[];
}

export interface MemoryExtractionPlan {
  readonly eligibleSources: PreparedMemoryExtractionSource[];
  readonly skippedExcludedCount: number;
  readonly skippedTaintedReportCount: number;
  readonly requiresCrossBotForwardConfirm: boolean;
  readonly combinedMaterialsText: string;
  readonly promptForExtractorModel: string;
  readonly totalEstimatedTokens: number;
}

/**
 * MEM-02, P-14 & R-29: Prepares verified source materials from Meeting Reports or Pinned Messages,
 * strictly stripping excluded messages, tainted auto-reports, and non-active reply versions.
 */
export function prepareMemoryExtractionPlan(params: {
  projectId: string;
  extractorBotId: string;
  selectedMessages: readonly ChatMessage[];
  allProjectMessagesById?: ReadonlyMap<string, ChatMessage>;
  topicTitlesByChatId?: Readonly<Record<string, string>>;
  shareGroupContextByChat?: Readonly<Record<string, boolean>>;
}): MemoryExtractionPlan {
  const eligibleSources: PreparedMemoryExtractionSource[] = [];
  let skippedExcludedCount = 0;
  let skippedTaintedReportCount = 0;
  let requiresCrossBotForwardConfirm = false;

  for (const msg of params.selectedMessages) {
    if (!msg || msg.deletedAt) continue;
    if (msg.excludeFromContext || msg.manualExcludeFromContext) {
      skippedExcludedCount += 1;
      continue;
    }

    const topicTitle = params.topicTitlesByChatId?.[msg.chatId] || msg.chatId;
    const chatSharesGroup = Boolean(params.shareGroupContextByChat?.[msg.chatId]);

    if (msg.kind === "context_divider") {
      const summary = (msg.summary || "").trim();
      if (!summary) continue;
      // R-29: If report has summarySourceIds and any referenced source message was excluded, skip tainted report!
      if (Array.isArray(msg.summarySourceIds) && params.allProjectMessagesById) {
        const tainted = msg.summarySourceIds.some((sid) => {
          const srcMsg = params.allProjectMessagesById!.get(sid);
          return Boolean(srcMsg?.excludeFromContext || srcMsg?.manualExcludeFromContext);
        });
        if (tainted) {
          skippedTaintedReportCount += 1;
          continue;
        }
      }
      const originBots: string[] = [];
      if (msg.compactedByBotId) originBots.push(msg.compactedByBotId);
      if (!chatSharesGroup) {
        requiresCrossBotForwardConfirm = true;
      }
      eligibleSources.push({
        messageId: msg.id,
        chatId: msg.chatId,
        topicTitle,
        sourceKind: "meeting_report",
        label: `${topicTitle} · ${msg.senderName || "Report"}`,
        text: summary,
        estimatedTokens: estimateTextTokens(summary),
        originBotIds: originBots,
      });
      continue;
    }

    // P-14: Always read ONLY the active version of a pinned reply — never an inactive historical version!
    const activeVer = getActiveVersion(msg);
    const bodyText = (activeVer?.text ?? msg.text ?? "").trim();
    if (!bodyText) continue;
    const authorBotId = activeVer?.botId || msg.botId || "";
    if (msg.senderType === "bot" && authorBotId && authorBotId !== params.extractorBotId && !chatSharesGroup) {
      requiresCrossBotForwardConfirm = true;
    }
    eligibleSources.push({
      messageId: msg.id,
      chatId: msg.chatId,
      topicTitle,
      versionId: activeVer?.versionId,
      sourceKind: "pinned_message",
      label: `${topicTitle} · ${activeVer?.senderName || msg.senderName}`,
      text: bodyText,
      estimatedTokens: estimateTextTokens(bodyText),
      originBotIds: authorBotId ? [authorBotId] : [],
    });
  }

  const combinedMaterialsText = eligibleSources
    .map((s, idx) => `### Source ${idx + 1}: ${s.label}\n${s.text}`)
    .join("\n\n");
  const promptForExtractorModel = combinedMaterialsText
    ? msgText("memoryExtractPrompt", combinedMaterialsText)
    : "";
  const totalEstimatedTokens = promptForExtractorModel
    ? estimateTextTokens(promptForExtractorModel)
    : 0;

  return {
    eligibleSources,
    skippedExcludedCount,
    skippedTaintedReportCount,
    requiresCrossBotForwardConfirm,
    combinedMaterialsText,
    promptForExtractorModel,
    totalEstimatedTokens,
  };
}

/**
 * Parses AI JSON extraction output (or falls back to clean bullet points) into UNCONFIRMED
 * `ProjectMemoryCandidate[]` with automatic conflict linkage against existing active memories.
 */
export function parseExtractedMemoryCandidates(params: {
  projectId: string;
  rawOutput: string;
  primarySource: ProjectMemorySourceRef;
  existingActiveMemories: readonly ProjectMemoryItem[];
  idFactory: () => string;
}): ProjectMemoryCandidate[] {
  const trimmed = (params.rawOutput || "").trim();
  if (!trimmed) return [];

  // Strip optional markdown ```json fences
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const candidates: ProjectMemoryCandidate[] = [];
  const pushCandidate = (catRaw: string | undefined, titleRaw: string, contentRaw: string) => {
    const cleanContent = contentRaw.trim();
    if (!cleanContent) return;
    const cleanTitle =
      titleRaw.trim() ||
      (cleanContent.length > 44 ? `${cleanContent.slice(0, 44)}…` : cleanContent);
    const category = normalizeMemoryCategory(catRaw);
    const conflict = findConflictingActiveMemory(
      { category, title: cleanTitle, content: cleanContent },
      params.existingActiveMemories,
    );
    candidates.push({
      candidateId: params.idFactory(),
      projectId: params.projectId,
      category,
      title: cleanTitle,
      content: cleanContent,
      injectionMode: "on_demand", // Section 4.1.1: newly confirmed memories default to on_demand!
      allowedBotIds: [],
      source: { ...params.primarySource },
      conflictWithId: conflict?.id ?? null,
    });
  };

  let parsedJson = false;
  const jsonStart = unfenced.indexOf("[");
  const jsonEnd = unfenced.lastIndexOf("]");
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const arr = JSON.parse(unfenced.slice(jsonStart, jsonEnd + 1)) as unknown;
      if (Array.isArray(arr)) {
        parsedJson = true;
        for (const entry of arr) {
          if (entry && typeof entry === "object") {
            const obj = entry as Record<string, unknown>;
            pushCandidate(
              typeof obj.category === "string" ? obj.category : undefined,
              typeof obj.title === "string" ? obj.title : "",
              typeof obj.content === "string" ? obj.content : "",
            );
          }
        }
      }
    } catch {
      parsedJson = false;
    }
  }

  if (!parsedJson) {
    const lines = unfenced.split(/\r?\n/);
    for (const line of lines) {
      const bulletMatch = line.match(/^\s*[-*•]\s+(.+)$/);
      if (!bulletMatch) continue;
      const body = bulletMatch[1].trim();
      if (body.length < 6) continue;
      const colonIdx = body.search(/[:：]/);
      if (colonIdx > 1 && colonIdx <= 40) {
        pushCandidate(undefined, body.slice(0, colonIdx), body.slice(colonIdx + 1));
      } else {
        pushCandidate(undefined, "", body);
      }
    }
  }

  return candidates;
}

/**
 * SYNC-01, P-02, P-07 & R-38: Merges project memories across devices with delete-wins tombstones
 * so deleted memories (or memories under deleted projects) NEVER resurrect from long-offline peers,
 * while older peers lacking `projectMemories` never wipe local project memories.
 */
export function mergeProjectMemoriesForSync(params: {
  localMemories: readonly ProjectMemoryItem[];
  localDeletedMemories: Readonly<Record<string, string>>;
  remoteStates: ReadonlyArray<{
    projectMemories?: ProjectMemoryItem[];
    deletedProjectMemories?: Record<string, string>;
  }>;
  deletedProjects?: Readonly<Record<string, string>>;
}): {
  memories: ProjectMemoryItem[];
  deletedMemories: Record<string, string>;
  changed: boolean;
} {
  const nextDeleted: Record<string, string> = { ...params.localDeletedMemories };
  const deletedProjs: Readonly<Record<string, string>> = params.deletedProjects ?? {};
  let changed = false;

  const isNewerOrEq = (a?: string | null, b?: string | null): boolean => {
    const ta = a ? Date.parse(a) : 0;
    const tb = b ? Date.parse(b) : 0;
    return (Number.isFinite(ta) ? ta : 0) >= (Number.isFinite(tb) ? tb : 0);
  };

  // 1. Collect all deletion tombstones first (P-02 / R-38 delete-wins)
  for (const remote of params.remoteStates) {
    for (const [id, ts] of Object.entries(remote.deletedProjectMemories || {})) {
      if (!nextDeleted[id] || isNewerOrEq(ts, nextDeleted[id])) {
        if (nextDeleted[id] !== ts) changed = true;
        nextDeleted[id] = ts;
      }
    }
    for (const rm of remote.projectMemories || []) {
      if (rm.deletedAt) {
        if (!nextDeleted[rm.id] || isNewerOrEq(rm.deletedAt, nextDeleted[rm.id])) {
          if (nextDeleted[rm.id] !== rm.deletedAt) changed = true;
          nextDeleted[rm.id] = rm.deletedAt;
        }
      }
    }
  }

  const memMap = new Map<string, ProjectMemoryItem>();
  for (const lm of params.localMemories) {
    if (lm.deletedAt) {
      if (!nextDeleted[lm.id] || isNewerOrEq(lm.deletedAt, nextDeleted[lm.id])) {
        nextDeleted[lm.id] = lm.deletedAt;
      }
      changed = true;
      continue;
    }
    if (nextDeleted[lm.id] || deletedProjs[lm.projectId]) {
      changed = true;
      continue;
    }
    memMap.set(lm.id, { ...lm });
  }

  // 2. Merge surviving remote memories (newer updatedAt wins; superseded status is monotonic if supersededById exists)
  for (const remote of params.remoteStates) {
    if (!Array.isArray(remote.projectMemories)) {
      // P-07: Older v1.1/v1.2 peer without `projectMemories` field — preserve local memories untouched!
      continue;
    }
    for (const rm of remote.projectMemories) {
      if (!rm?.id || !rm.projectId || rm.deletedAt) continue;
      // R-38: Never resurrect a deleted memory ID or a memory belonging to a deleted project
      if (nextDeleted[rm.id] || deletedProjs[rm.projectId]) {
        continue;
      }
      const existing = memMap.get(rm.id);
      if (!existing || isNewerOrEq(rm.updatedAt, existing.updatedAt)) {
        if (
          !existing ||
          existing.updatedAt !== rm.updatedAt ||
          existing.status !== rm.status ||
          existing.title !== rm.title ||
          existing.content !== rm.content ||
          existing.injectionMode !== rm.injectionMode
        ) {
          changed = true;
        }
        memMap.set(rm.id, {
          ...rm,
          category: normalizeMemoryCategory(rm.category),
          status: normalizeMemoryStatus(rm.status),
          injectionMode: normalizeMemoryInjectionMode(rm.injectionMode),
        });
      }
    }
  }

  const ordered = Array.from(memMap.values()).sort((a, b) =>
    (b.updatedAt || "").localeCompare(a.updatedAt || ""),
  );

  return {
    memories: ordered,
    deletedMemories: nextDeleted,
    changed,
  };
}
