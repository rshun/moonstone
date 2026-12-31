import { msgText } from "../i18n/messages.ts";
import { isSupportedImageFile, dedupeAttachmentBlocksInTurns, type ApiTurnPayload } from "./apiChat.ts";
import type {
  ApiImageInput,
  ChatMessage,
  ContextBudgetPreset,
  PeerReplyContextPolicy,
  ReplyQuote,
} from "@/types/workbench";

export const SAFE_REQUEST_BODY_BYTES = 480 * 1024;
export const HARD_REQUEST_BODY_BYTES = 512 * 1024;
export const MAX_QUOTED_MESSAGE_CHARS = 24_000;
const PEER_COMPACT_CODE_LINE_LIMIT = 12;
const PEER_COMPACT_CHAR_LIMIT = 1_600;
const PEER_COMPACT_HEAD_CHARS = 1_000;
const PEER_COMPACT_TAIL_CHARS = 600;

export interface BudgetPresetSpec {
  id: ContextBudgetPreset;
  label: string;
  shortLabel: string;
  maxTokens: number;
  maxMessages: number;
}

export const CONTEXT_BUDGET_PRESETS: Record<ContextBudgetPreset, BudgetPresetSpec> = {
  compact: { id: "compact", get label() { return msgText("compact16K"); }, shortLabel: "16K", maxTokens: 16_000, maxMessages: 40 },
  standard: { id: "standard", get label() { return msgText("standard32K"); }, shortLabel: "32K", maxTokens: 32_000, maxMessages: 60 },
  large: { id: "large", get label() { return msgText("longChat64K"); }, shortLabel: "64K", maxTokens: 64_000, maxMessages: 80 },
  max: {
    id: "max",
    get label() { return msgText("maximum512KB"); },
    shortLabel: "Max",
    maxTokens: Number.POSITIVE_INFINITY,
    maxMessages: 100,
  },
};

export interface DraftComposerContextInput {
  text: string;
  replyTo?: ReplyQuote;
  images?: ApiImageInput[];
  apiRecipients?: string[];
}

export interface ContextBreakdown {
  systemTokens: number;
  projectBgTokens: number;
  projectMemoryTokens: number;
  anchorSummaryTokens: number;
  historyTokens: number;
  currentInputTokens: number;
  totalTokens: number;
  budgetTokens: number;
  usageRatio: number;
  historyMessageCount: number;
  totalCandidateCount: number;
  trimmedCount: number;
  excludedCount: number;
  compactedPeerCount: number;
  estimatedBytes: number;
  overHardLimit: boolean;
  suggestReportForNewBot: boolean;
  hasActiveAnchor: boolean;
  quoteOnlyActive: boolean;
}

export type AnchorResolutionStatus =
  | "none"
  | "included"
  | "excluded_manual"
  | "excluded_tainted_source"
  | "blocked_unverified_report"
  | "blocked_superseded_conflict"
  | "retained_unverified_report";

export type CandidateInclusionStatus =
  | "included_full"
  | "included_compacted"
  | "current_turn"
  | "trimmed_max_messages"
  | "trimmed_budget_tokens"
  | "trimmed_safe_bytes"
  | "trimmed_quote_only"
  | "excluded_persistent"
  | "excluded_temp_turn"
  | "excluded_peer_policy"
  | "excluded_share_scope";

export interface ContextCandidateTrace {
  messageId: string;
  senderType: ChatMessage["senderType"];
  senderName: string;
  botId?: string;
  createdAt: string;
  snippet: string;
  estimatedTokens: number;
  estimatedBytes: number;
  status: CandidateInclusionStatus;
}

export interface ContextPlanResult {
  turns: ApiTurnPayload[];
  breakdown: ContextBreakdown;
  anchorMessageId?: string;
  anchorStatus?: AnchorResolutionStatus;
  unverifiedReportMessage?: ChatMessage;
  candidateTraces?: ContextCandidateTrace[];
  cutoffMissing?: boolean;
  cutoffTargetMismatch?: boolean;
  targetUserMessageId?: string;
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let asciiOrOther = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount += 1;
    } else {
      asciiOrOther += 1;
    }
  }
  return Math.ceil(cjkCount / 1.5 + asciiOrOther / 4.0);
}

export function compactPeerReplyText(text: string): { text: string; compacted: boolean } {
  if (!text) return { text: "", compacted: false };
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const outLines: string[] = [];
  let compacted = false;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (!fenceMatch) {
      outLines.push(line);
      i += 1;
      continue;
    }
    const fenceChar = fenceMatch[1][0];
    const fenceLen = fenceMatch[1].length;
    const lang = (fenceMatch[2] || "").trim().split(/\s+/)[0] || "code";

    let closeIdx = -1;
    for (let j = i + 1; j < lines.length; j += 1) {
      const m = lines[j].match(/^\s*(`{3,}|~{3,})\s*$/);
      if (m && m[1][0] === fenceChar && m[1].length >= fenceLen) {
        closeIdx = j;
        break;
      }
    }

    if (closeIdx < 0) {
      outLines.push(line);
      i += 1;
      continue;
    }

    const bodyLineCount = Math.max(0, closeIdx - i - 1);
    if (bodyLineCount > PEER_COMPACT_CODE_LINE_LIMIT) {
      outLines.push(msgText("codeCollapsedLines", lang, bodyLineCount));
      compacted = true;
    } else {
      for (let k = i; k <= closeIdx; k += 1) {
        outLines.push(lines[k]);
      }
    }
    i = closeIdx + 1;
  }

  let result = outLines.join("\n");
  if (result.length > PEER_COMPACT_CHAR_LIMIT) {
    const omitted = result.length - PEER_COMPACT_HEAD_CHARS - PEER_COMPACT_TAIL_CHARS;
    result = msgText("charactersOmitted", result.slice(0, PEER_COMPACT_HEAD_CHARS), omitted, result.slice(-PEER_COMPACT_TAIL_CHARS));
    compacted = true;
  }

  return { text: result, compacted };
}

export function findActiveContextAnchor(scoped: readonly ChatMessage[]): {
  anchorIndex: number;
  anchorSummary: string;
  anchorMessage?: ChatMessage;
} {
  for (let i = scoped.length - 1; i >= 0; i -= 1) {
    const msg = scoped[i];
    if (msg.kind !== "context_divider") continue;
    const summary = (msg.summary || "").trim();
    if (!summary) {
      return { anchorIndex: i, anchorSummary: "", anchorMessage: msg };
    }
    if (msg.useAsContextAnchor === true) {
      return { anchorIndex: i, anchorSummary: summary, anchorMessage: msg };
    }
  }
  return { anchorIndex: -1, anchorSummary: "" };
}

function mergeConsecutiveTurnsLocal(turns: ApiTurnPayload[]): ApiTurnPayload[] {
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

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

function singleLineExcerpt(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen)}…`;
}

function resolveQuoteText(opts: {
  msg: ChatMessage;
  isCurrentTurn: boolean;
  msgById: Map<string, ChatMessage>;
  keptFullIds: Set<string>;
  triggerPromptByBotMsgId: Map<string, string>;
  tempExcludedIds?: ReadonlySet<string>;
  excludedIdsAll?: ReadonlySet<string>;
  confirmedRetainReportIds?: ReadonlySet<string>;
  excludeReplyQuote?: boolean;
  onUnverifiedQuotedReport?: (report: ChatMessage) => void;
}): string {
  const {
    msg,
    isCurrentTurn,
    msgById,
    keptFullIds,
    triggerPromptByBotMsgId,
    tempExcludedIds,
    excludedIdsAll,
    confirmedRetainReportIds,
    excludeReplyQuote,
    onUnverifiedQuotedReport,
  } = opts;
  if (isCurrentTurn && excludeReplyQuote) return "";
  const rq = msg.replyTo;
  if (!rq) return "";

  if (rq.messageId && tempExcludedIds?.has(rq.messageId)) {
    return "";
  }

  const quoted = rq.messageId ? msgById.get(rq.messageId) : undefined;
  if (!isCurrentTurn && quoted && (quoted.excludeFromContext || tempExcludedIds?.has(quoted.id))) {
    return "";
  }
  if (quoted?.kind === "context_divider") {
    const hasSourceMap = Array.isArray(quoted.summarySourceIds);
    const taintedLinked =
      hasSourceMap &&
      !quoted.summaryEdited &&
      quoted.summarySourceIds!.some((id) => excludedIdsAll?.has(id));
    if (taintedLinked) {
      return "";
    }
    const unverifiedLegacyOrEdited =
      (!hasSourceMap || Boolean(quoted.summaryEdited)) &&
      Boolean(excludedIdsAll && excludedIdsAll.size > 0);
    if (unverifiedLegacyOrEdited && !confirmedRetainReportIds?.has(quoted.id)) {
      onUnverifiedQuotedReport?.(quoted);
      return "";
    }
  }
  const sender = rq.senderName || quoted?.senderName || msgText("message");
  const selectedText = rq.selectedText?.trim() || "";

  if (selectedText) {
    if (!isCurrentTurn) {
      const shortSel = singleLineExcerpt(selectedText, 200);
      return shortSel ? msgText("inlineQuote", sender, shortSel) : "";
    }
    const body =
      selectedText.length > MAX_QUOTED_MESSAGE_CHARS
        ? msgText("quoteTruncated", selectedText.slice(0, MAX_QUOTED_MESSAGE_CHARS))
        : selectedText;
    return msgText("quoteExcerpt", sender, body);
  }

  if (quoted && keptFullIds.has(quoted.id)) {
    const anchorSnippet = singleLineExcerpt(quoted.text || rq.excerpt || "", 80);
    return anchorSnippet
      ? msgText("followUpWithExcerpt", sender, anchorSnippet)
      : msgText("followUp", sender);
  }

  if (!isCurrentTurn) {
    const shortBody = singleLineExcerpt(quoted?.text || rq.excerpt || "", 200);
    return shortBody ? msgText("inlineQuote", sender, shortBody) : "";
  }

  if (quoted && quoted.text) {
    const body =
      quoted.text.length > MAX_QUOTED_MESSAGE_CHARS
        ? msgText("quoteTruncated", quoted.text.slice(0, MAX_QUOTED_MESSAGE_CHARS))
        : quoted.text;
    const trigger = quoted.senderType === "bot" ? triggerPromptByBotMsgId.get(quoted.id) : undefined;
    const triggerNote = trigger ? msgText("originalQuestion", trigger) : "";
    return msgText("quoteWithTrigger", sender, body, triggerNote);
  }

  return rq.excerpt ? msgText("quoteExcerpt", sender, rq.excerpt) : "";
}

export function restorePromptImages(msg: ChatMessage): ApiImageInput[] | null {
  const images: ApiImageInput[] = [];
  for (const att of msg.attachments ?? []) {
    if (!att.is_image) continue;
    const cleanMime = (att.mime || "").trim().toLowerCase();
    if (!isSupportedImageFile(cleanMime) || images.length >= 3) return null;
    const rawUrl = (att.url || "").trim();
    const match = rawUrl.match(/^data:([^;,]+);base64,([\s\S]+)$/i);
    if (!match || match[1].trim().toLowerCase() !== cleanMime) return null;
    const dataBase64 = match[2].replace(/\s+/g, "");
    if (!dataBase64 || dataBase64.length > 5592408 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
      return null;
    }
    images.push({ mime: cleanMime, dataBase64, name: att.name });
  }
  return images;
}

export function buildContextPlan(
  history: readonly ChatMessage[],
  botId: string,
  chatId: string,
  opts?: {
    systemPrompt?: string;
    projectBackground?: string;
    projectMemorySection?: string;
    anchorHasSupersededMemoryConflict?: boolean;
    latestImages?: ApiImageInput[];
    shareGroupContext?: boolean;
    isPrivate?: boolean;
    peerPolicy?: PeerReplyContextPolicy;
    budgetPreset?: ContextBudgetPreset;
    draftMessage?: DraftComposerContextInput;
    cutoffMessageId?: string;
    allowCutoffTargetWithoutRecipient?: boolean;
    tempExcludedMessageIds?: ReadonlySet<string> | readonly string[];
    excludeAnchorReport?: boolean;
    confirmedRetainReportIds?: ReadonlySet<string> | readonly string[];
    excludeReplyQuote?: boolean;
    trackSourceTrace?: boolean;
  },
): ContextPlanResult {
  const tempExcludedSet: ReadonlySet<string> =
    opts?.tempExcludedMessageIds instanceof Set
      ? opts.tempExcludedMessageIds
      : new Set(opts?.tempExcludedMessageIds ?? []);
  const confirmedRetainSet: ReadonlySet<string> =
    opts?.confirmedRetainReportIds instanceof Set
      ? opts.confirmedRetainReportIds
      : new Set(opts?.confirmedRetainReportIds ?? []);
  const isMessageExcluded = (m: ChatMessage): boolean =>
    Boolean(m.excludeFromContext) || Boolean(m.id && tempExcludedSet.has(m.id));

  const scopedBase = history.filter((msg) => msg.chatId === chatId && !msg.deletedAt);
  let scoped = [...scopedBase];
  const hasExplicitCutoff = opts?.cutoffMessageId !== undefined;
  const cleanCutoffId = hasExplicitCutoff ? opts!.cutoffMessageId!.trim() : "";
  let cutoffMissing = false;
  if (hasExplicitCutoff) {
    const cutoffIdx = cleanCutoffId
      ? scopedBase.findIndex((m) => m.id === cleanCutoffId)
      : -1;
    if (cutoffIdx >= 0) {
      scoped = scopedBase.slice(0, cutoffIdx + 1);
    } else {
      cutoffMissing = true;
      scoped = [];
    }
  }

  if (opts?.draftMessage) {
    scoped.push({
      id: "__draft__",
      chatId,
      senderType: "user",
      senderName: msgText("me"),
      text: opts.draftMessage.text || "",
      replyTo: opts.draftMessage.replyTo,
      apiRecipients: opts.draftMessage.apiRecipients ?? [botId],
      createdAt: new Date().toISOString(),
    });
  }

  const isBareDmChat = Boolean(opts?.isPrivate) && chatId.startsWith("dm:") && !chatId.includes(":req:");
  const shareGroup = Boolean(opts?.shareGroupContext) && !isBareDmChat;
  const { anchorIndex, anchorSummary: rawAnchorSummary, anchorMessage } = findActiveContextAnchor(scoped);
  const sliceAfterAnchor = scoped.slice(anchorIndex + 1);

  // P-03 / R-16: Prevent excluded messages from re-entering via linked auto-summaries or unverified/edited legacy reports
  const excludedIdsAll = new Set<string>();
  for (const m of scoped) {
    if (m.kind !== "context_divider" && m.id && isMessageExcluded(m)) {
      excludedIdsAll.add(m.id);
    }
  }
  const excludedIdsUpToAnchor = new Set<string>();
  if (anchorIndex >= 0) {
    for (let i = 0; i <= anchorIndex; i += 1) {
      const m = scoped[i];
      if (m && m.kind !== "context_divider" && m.id && isMessageExcluded(m)) {
        excludedIdsUpToAnchor.add(m.id);
      }
    }
  }

  let anchorStatus: AnchorResolutionStatus = "none";
  let anchorSummary = rawAnchorSummary;
  let unverifiedReportMessage: ChatMessage | undefined;
  if (rawAnchorSummary && anchorMessage) {
    if (opts?.excludeAnchorReport) {
      anchorStatus = "excluded_manual";
      anchorSummary = "";
    } else if (Array.isArray(anchorMessage.summarySourceIds) && !anchorMessage.summaryEdited) {
      const tainted = anchorMessage.summarySourceIds.some((id) => excludedIdsAll.has(id));
      if (tainted) {
        anchorStatus = "excluded_tainted_source";
        anchorSummary = "";
      } else if (opts?.anchorHasSupersededMemoryConflict) {
        unverifiedReportMessage = anchorMessage;
        if (confirmedRetainSet.has(anchorMessage.id)) {
          anchorStatus = "retained_unverified_report";
        } else {
          anchorStatus = "blocked_superseded_conflict";
          anchorSummary = "";
        }
      } else {
        anchorStatus = "included";
      }
    } else if (excludedIdsUpToAnchor.size > 0 || opts?.anchorHasSupersededMemoryConflict) {
      unverifiedReportMessage = anchorMessage;
      if (confirmedRetainSet.has(anchorMessage.id)) {
        anchorStatus = "retained_unverified_report";
      } else {
        anchorStatus = opts?.anchorHasSupersededMemoryConflict
          ? "blocked_superseded_conflict"
          : "blocked_unverified_report";
        anchorSummary = "";
      }
    } else {
      anchorStatus = "included";
    }
  }

  const msgById = new Map<string, ChatMessage>();
  for (const m of scoped) {
    if (m.id) {
      msgById.set(m.id, m);
    }
  }

  // Only associate trigger prompts within the active post-anchor window so
  // quoting a pre-divider reply never drags pre-divider prompts into a new context,
  // while non-anchor report cards (useAsContextAnchor=false) preserve continuity.
  const triggerPromptByBotMsgId = new Map<string, string>();
  const promptsInContext = new Map<string, ChatMessage>();
  let latestUserPrompt: ChatMessage | undefined;
  for (const m of sliceAfterAnchor) {
    if (m.kind === "context_divider") continue;
    if (m.senderType === "user") {
      promptsInContext.set(m.id, m);
      latestUserPrompt = m;
    } else if (m.senderType === "bot" && m.id) {
      // Quoting a reply does not grant access to the question behind it.
      const prompt = m.triggerMessageId ? promptsInContext.get(m.triggerMessageId) : latestUserPrompt;
      if (
        prompt?.senderType === "user" &&
        !isMessageExcluded(prompt) &&
        (shareGroup ||
          prompt.apiRecipients?.includes(botId) ||
          (m.botId === botId && m.regenerateRecipientId === botId))
      ) {
        triggerPromptByBotMsgId.set(m.id, singleLineExcerpt(prompt.text, 400));
      }
    }
  }

  const peerPolicy: PeerReplyContextPolicy = opts?.peerPolicy || "compact";
  const presetSpec = CONTEXT_BUDGET_PRESETS[opts?.budgetPreset || "standard"];

  const trackTrace = Boolean(opts?.trackSourceTrace);
  const traceMap = new Map<string, ContextCandidateTrace>();
  const recordTrace = (msg: ChatMessage, status: CandidateInclusionStatus, textForEst?: string) => {
    if (!trackTrace || !msg.id || msg.id === "__draft__") return;
    const sample = textForEst ?? msg.text ?? "";
    traceMap.set(msg.id, {
      messageId: msg.id,
      senderType: msg.senderType,
      senderName: msg.senderName,
      botId: msg.botId,
      createdAt: msg.createdAt,
      snippet: singleLineExcerpt(msg.text || "", 120),
      estimatedTokens: estimateTextTokens(sample) + 6,
      estimatedBytes: utf8ByteLength(sample) + 48,
      status,
    });
  };

  let excludedCount = 0;
  const candidates: ChatMessage[] = [];
  for (const msg of sliceAfterAnchor) {
    if (msg.kind === "context_divider") continue;
    if (msg.senderType !== "user" && msg.senderType !== "bot") continue;
    if (msg.excludeFromContext === true) {
      excludedCount += 1;
      recordTrace(msg, "excluded_persistent");
      continue;
    }
    if (msg.id && tempExcludedSet.has(msg.id)) {
      excludedCount += 1;
      recordTrace(msg, "excluded_temp_turn");
      continue;
    }
    if (shareGroup) {
      candidates.push(msg);
    } else if (
      (msg.senderType === "user" &&
        (msg.id === "__draft__" ||
          msg.apiRecipients?.includes(botId) ||
          (Boolean(opts?.allowCutoffTargetWithoutRecipient) &&
            Boolean(cleanCutoffId) &&
            msg.id === cleanCutoffId))) ||
      (msg.senderType === "bot" && msg.botId === botId)
    ) {
      candidates.push(msg);
    } else {
      recordTrace(msg, "excluded_share_scope");
    }
  }

  // Locate target user prompt (last user message in candidates)
  let targetUserIdx = -1;
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    if (candidates[i].senderType === "user") {
      targetUserIdx = i;
      break;
    }
  }
  const targetUserMsg = targetUserIdx >= 0 ? candidates[targetUserIdx] : undefined;
  const cutoffTargetMismatch =
    hasExplicitCutoff &&
    !opts?.draftMessage &&
    !cutoffMissing &&
    (!targetUserMsg || targetUserMsg.id !== cleanCutoffId);

  const cleanSysPrompt = opts?.systemPrompt?.trim() || "";
  const cleanProjectBg = opts?.projectBackground?.trim() || "";
  const cleanProjectMem = opts?.projectMemorySection?.trim() || "";
  const combinedSystemContent = [
    cleanSysPrompt,
    cleanProjectBg ? msgText("projectBackground", cleanProjectBg) : "",
    cleanProjectMem,
  ]
    .filter(Boolean)
    .join("\n\n");

  const systemTokens = estimateTextTokens(cleanSysPrompt);
  const projectBgTokens = cleanProjectBg
    ? estimateTextTokens(msgText("projectBackground", cleanProjectBg))
    : 0;
  const projectMemoryTokens = cleanProjectMem ? estimateTextTokens(cleanProjectMem) : 0;

  if (cutoffMissing || cutoffTargetMismatch) {
    const budgetTokens = presetSpec.maxTokens;
    return {
      turns: [],
      anchorMessageId: anchorMessage?.id,
      cutoffMissing,
      cutoffTargetMismatch,
      targetUserMessageId: undefined,
      breakdown: {
        systemTokens,
        projectBgTokens,
        projectMemoryTokens,
        anchorSummaryTokens: 0,
        historyTokens: 0,
        currentInputTokens: 0,
        totalTokens: 0,
        budgetTokens,
        usageRatio: 0,
        historyMessageCount: 0,
        totalCandidateCount: 0,
        trimmedCount: 0,
        excludedCount,
        compactedPeerCount: 0,
        estimatedBytes: 0,
        overHardLimit: false,
        suggestReportForNewBot: false,
        hasActiveAnchor: false,
        quoteOnlyActive: false,
      },
    };
  }

  const effectiveImages =
    opts?.draftMessage?.images && opts.draftMessage.images.length > 0
      ? opts.draftMessage.images
      : opts?.latestImages;
  const hasImages = Boolean(effectiveImages && effectiveImages.length > 0);

  // FR-CTX-05: quoteOnly mode (only System + optional Project Bg + Quoted Target + Current User Ask)
  if (targetUserMsg?.replyTo?.quoteOnly) {
    if (trackTrace) {
      for (const c of candidates) {
        if (c === targetUserMsg) {
          recordTrace(c, "current_turn");
        } else {
          recordTrace(c, "trimmed_quote_only");
        }
      }
    }
    const emptySet = new Set<string>();
    const quoteText = resolveQuoteText({
      msg: targetUserMsg,
      isCurrentTurn: true,
      msgById,
      keptFullIds: emptySet,
      triggerPromptByBotMsgId,
      tempExcludedIds: tempExcludedSet,
      excludedIdsAll,
      confirmedRetainReportIds: confirmedRetainSet,
      excludeReplyQuote: opts?.excludeReplyQuote,
      onUnverifiedQuotedReport: (rep) => {
        if (!unverifiedReportMessage) unverifiedReportMessage = rep;
      },
    });
    const userContent = [quoteText, targetUserMsg.text].filter(Boolean).join("\n\n");
    const turns: ApiTurnPayload[] = [];
    if (combinedSystemContent) {
      turns.push({ role: "system", content: combinedSystemContent });
    }
    const finalUserTurn: ApiTurnPayload = {
      role: "user",
      content: userContent,
      ...(hasImages && effectiveImages ? { images: effectiveImages } : {}),
    };
    turns.push(finalUserTurn);
    const bytes = hasImages ? 0 : utf8ByteLength(JSON.stringify(turns));
    const currentInputTokens = estimateTextTokens(userContent) + 4;
    const totalTokens = systemTokens + projectBgTokens + projectMemoryTokens + currentInputTokens;
    const budgetTokens = presetSpec.maxTokens;
    const overHardLimit = !hasImages && bytes > HARD_REQUEST_BODY_BYTES;
    return {
      turns,
      anchorMessageId: anchorMessage?.id,
      anchorStatus,
      unverifiedReportMessage,
      ...(trackTrace
        ? {
            candidateTraces: sliceAfterAnchor
              .filter((m) => m.id && traceMap.has(m.id))
              .map((m) => traceMap.get(m.id)!),
          }
        : {}),
      cutoffMissing,
      cutoffTargetMismatch,
      targetUserMessageId: targetUserMsg?.id,
      breakdown: {
        systemTokens,
        projectBgTokens,
        projectMemoryTokens,
        anchorSummaryTokens: 0,
        historyTokens: 0,
        currentInputTokens,
        totalTokens,
        budgetTokens,
        usageRatio: Number.isFinite(budgetTokens)
          ? totalTokens / budgetTokens
          : bytes / HARD_REQUEST_BODY_BYTES,
        historyMessageCount: 0,
        totalCandidateCount: candidates.length,
        trimmedCount: Math.max(0, candidates.length - 1),
        excludedCount,
        compactedPeerCount: 0,
        estimatedBytes: bytes,
        overHardLimit,
        suggestReportForNewBot: false,
        hasActiveAnchor: Boolean(anchorSummary),
        quoteOnlyActive: true,
      },
    };
  }

  // Locate round boundaries for 4A strategy and latest_only
  let lastOwnReplyIdx = -1;
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    if (candidates[i].senderType === "bot" && candidates[i].botId === botId) {
      lastOwnReplyIdx = i;
      break;
    }
  }

  // Latest round starts at the most recent user message strictly before targetUserIdx (or targetUserIdx itself if none)
  let lastRoundStartIdx = targetUserIdx >= 0 ? targetUserIdx : 0;
  for (let i = targetUserIdx - 1; i >= 0; i -= 1) {
    if (candidates[i].senderType === "user") {
      lastRoundStartIdx = i;
      break;
    }
  }

  const activeQuotedId = targetUserMsg?.replyTo?.messageId;
  let compactedPeerCount = 0;
  let suggestReportForNewBot = false;

  interface ProcessedEntry {
    rawMsg: ChatMessage;
    role: "user" | "assistant";
    textBody: string;
    isPeerReply: boolean;
    wasCompacted: boolean;
    isCurrentTurn: boolean;
  }

  const entries: ProcessedEntry[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const msg = candidates[i];
    const isCurrentTurn = Boolean(targetUserMsg && i === targetUserIdx);

    if (msg.senderType === "bot" && msg.botId === botId) {
      entries.push({
        rawMsg: msg,
        role: "assistant",
        textBody: msg.text,
        isPeerReply: false,
        wasCompacted: false,
        isCurrentTurn: false,
      });
      continue;
    }

    if (msg.senderType === "bot") {
      const isActivelyQuoted = Boolean(activeQuotedId && msg.id === activeQuotedId);
      let shouldSkip = false;
      let shouldCompact = false;

      if (peerPolicy === "latest_only") {
        if (i < lastRoundStartIdx) {
          shouldSkip = true;
        }
      } else if (peerPolicy === "compact") {
        if (lastOwnReplyIdx >= 0) {
          if (i < lastOwnReplyIdx && !isActivelyQuoted) {
            shouldCompact = true;
          }
        } else if (!anchorSummary) {
          // New-joiner Bot without an existing Meeting Report anchor: keep latest 1 round full, compact earlier
          if (i < lastRoundStartIdx) {
            if (!isActivelyQuoted) {
              shouldCompact = true;
            }
            suggestReportForNewBot = true;
          }
        }
      }

      if (shouldSkip) {
        recordTrace(msg, "excluded_peer_policy");
        continue;
      }

      if (shouldCompact) {
        const compacted = compactPeerReplyText(msg.text);
        if (compacted.compacted) compactedPeerCount += 1;
        entries.push({
          rawMsg: msg,
          role: "user",
          textBody: msgText("groupChatReplyFrom", msg.senderName || msgText("anotherBot"), compacted.text),
          isPeerReply: true,
          wasCompacted: compacted.compacted,
          isCurrentTurn: false,
        });
      } else {
        entries.push({
          rawMsg: msg,
          role: "user",
          textBody: msgText("groupChatReplyFrom", msg.senderName || msgText("anotherBot"), msg.text),
          isPeerReply: true,
          wasCompacted: false,
          isCurrentTurn: false,
        });
      }
      continue;
    }

    // User turn
    entries.push({
      rawMsg: msg,
      role: "user",
      textBody: msg.text,
      isPeerReply: false,
      wasCompacted: false,
      isCurrentTurn,
    });
  }

  // Protected fixed sections
  const anchorTurnText = anchorSummary
    ? msgText("previousMeetingReportOrSummary", anchorSummary)
    : "";
  const anchorSummaryTokens = anchorTurnText ? estimateTextTokens(anchorTurnText) + 4 : 0;

  const fixedTokensBase = systemTokens + projectBgTokens + projectMemoryTokens + anchorSummaryTokens;
  const fixedJsonOverhead = utf8ByteLength(
    JSON.stringify([
      ...(combinedSystemContent ? [{ role: "system", content: combinedSystemContent }] : []),
      ...(anchorTurnText ? [{ role: "user", content: anchorTurnText }] : []),
    ]),
  );

  // Layer 4: Dynamic newest-to-oldest budget selection
  // Always keep the final entry (current target user turn, or final turn if draft)
  const keptIndices: number[] = [];
  let runningTokens = fixedTokensBase;
  let runningBytes = fixedJsonOverhead;
  let trimmedCount = 0;

  for (let idx = entries.length - 1; idx >= 0; idx -= 1) {
    const entry = entries[idx];
    const isProtectedCurrent = idx === entries.length - 1;
    const estTokens = estimateTextTokens(entry.textBody) + 6;
    const estBytes = utf8ByteLength(entry.textBody) + 48;

    if (!isProtectedCurrent) {
      if (keptIndices.length >= presetSpec.maxMessages) {
        trimmedCount += 1;
        recordTrace(entry.rawMsg, "trimmed_max_messages", entry.textBody);
        continue;
      }
      if (
        Number.isFinite(presetSpec.maxTokens) &&
        runningTokens + estTokens > presetSpec.maxTokens
      ) {
        trimmedCount += 1;
        recordTrace(entry.rawMsg, "trimmed_budget_tokens", entry.textBody);
        continue;
      }
      if (!hasImages && runningBytes + estBytes > SAFE_REQUEST_BODY_BYTES) {
        trimmedCount += 1;
        recordTrace(entry.rawMsg, "trimmed_safe_bytes", entry.textBody);
        continue;
      }
    }

    keptIndices.push(idx);
    recordTrace(
      entry.rawMsg,
      entry.isCurrentTurn
        ? "current_turn"
        : entry.wasCompacted
          ? "included_compacted"
          : "included_full",
      entry.textBody,
    );
    runningTokens += estTokens;
    runningBytes += estBytes;
  }

  keptIndices.reverse();
  const keptEntries = keptIndices.map((idx) => entries[idx]);

  // Build exact set of message IDs present in full (uncompacted) in the surviving window
  const keptFullIds = new Set<string>();
  for (const entry of keptEntries) {
    if (!entry.wasCompacted && entry.rawMsg.id && entry.rawMsg.id !== "__draft__") {
      keptFullIds.add(entry.rawMsg.id);
    }
  }

  // Render quote prefixes cleanly now that keptFullIds is known
  const rawTurns: ApiTurnPayload[] = [];
  let historyTokens = 0;
  let currentInputTokens = 0;
  let historyMessageCount = 0;

  for (let idx = 0; idx < keptEntries.length; idx += 1) {
    const entry = keptEntries[idx];
    let finalContent = entry.textBody;
    if (entry.rawMsg.senderType === "user") {
      const quote = resolveQuoteText({
        msg: entry.rawMsg,
        isCurrentTurn: entry.isCurrentTurn,
        msgById,
        keptFullIds,
        triggerPromptByBotMsgId,
        tempExcludedIds: tempExcludedSet,
        excludedIdsAll,
        confirmedRetainReportIds: confirmedRetainSet,
        excludeReplyQuote: opts?.excludeReplyQuote,
        onUnverifiedQuotedReport: (rep) => {
          if (!unverifiedReportMessage) unverifiedReportMessage = rep;
        },
      });
      const body = quote ? `${quote}\n\n${entry.rawMsg.text}` : entry.rawMsg.text;
      const isDirectCutoffTarget =
        Boolean(opts?.allowCutoffTargetWithoutRecipient) &&
        Boolean(cleanCutoffId) &&
        entry.rawMsg.id === cleanCutoffId;
      if (
        shareGroup &&
        !entry.rawMsg.apiRecipients?.includes(botId) &&
        !isDirectCutoffTarget &&
        entry.rawMsg.id !== "__draft__"
      ) {
        finalContent = msgText("groupChatUser", body);
      } else {
        finalContent = body;
      }
    }

    const tok = estimateTextTokens(finalContent) + 4;
    if (entry.isCurrentTurn || (opts?.draftMessage && entry.rawMsg.id === "__draft__")) {
      currentInputTokens += tok;
    } else {
      historyTokens += tok;
      historyMessageCount += 1;
    }
    rawTurns.push({ role: entry.role, content: finalContent });
  }

  const dedupedAndMerged = mergeConsecutiveTurnsLocal(dedupeAttachmentBlocksInTurns(rawTurns));
  if (dedupedAndMerged[0]?.role === "assistant") {
    dedupedAndMerged.shift();
  }

  if (hasImages && effectiveImages && dedupedAndMerged.length > 0) {
    const last = dedupedAndMerged[dedupedAndMerged.length - 1];
    if (last.role === "user") {
      last.images = effectiveImages;
    }
  }

  const finalTurns: ApiTurnPayload[] = [];
  if (combinedSystemContent && (dedupedAndMerged.length > 0 || anchorTurnText || opts?.draftMessage)) {
    finalTurns.push({ role: "system", content: combinedSystemContent });
  }
  if (anchorTurnText) {
    finalTurns.push({ role: "user", content: anchorTurnText });
  }
  finalTurns.push(...dedupedAndMerged);

  // Re-merge once in case anchorTurnText ("user") precedes a "user" turn
  const systemHead = finalTurns[0]?.role === "system" ? [finalTurns[0]] : [];
  const chatBody = finalTurns[0]?.role === "system" ? finalTurns.slice(1) : finalTurns;
  const mergedTurns = [...systemHead, ...mergeConsecutiveTurnsLocal(chatBody)];

  const estimatedBytes = hasImages ? 0 : utf8ByteLength(JSON.stringify(mergedTurns));
  const totalTokens =
    systemTokens +
    projectBgTokens +
    projectMemoryTokens +
    anchorSummaryTokens +
    historyTokens +
    currentInputTokens;
  const budgetTokens = presetSpec.maxTokens;
  const usageRatio = Number.isFinite(budgetTokens)
    ? totalTokens / budgetTokens
    : estimatedBytes / HARD_REQUEST_BODY_BYTES;
  const overHardLimit = !hasImages && estimatedBytes > HARD_REQUEST_BODY_BYTES;

  return {
    turns: mergedTurns,
    anchorMessageId: anchorMessage?.id,
    anchorStatus,
    unverifiedReportMessage,
    ...(trackTrace
      ? {
          candidateTraces: sliceAfterAnchor
            .filter((m) => m.id && traceMap.has(m.id))
            .map((m) => traceMap.get(m.id)!),
        }
      : {}),
    cutoffMissing,
    cutoffTargetMismatch,
    targetUserMessageId: targetUserMsg?.id,
    breakdown: {
      systemTokens,
      projectBgTokens,
      projectMemoryTokens,
      anchorSummaryTokens,
      historyTokens,
      currentInputTokens,
      totalTokens,
      budgetTokens,
      usageRatio,
      historyMessageCount,
      totalCandidateCount: candidates.length,
      trimmedCount,
      excludedCount,
      compactedPeerCount,
      estimatedBytes,
      overHardLimit,
      suggestReportForNewBot,
      hasActiveAnchor: Boolean(anchorSummary),
      quoteOnlyActive: false,
    },
  };
}

export function buildMeetingReportPrompt(opts: {
  mode: "meeting_report" | "compact";
  topicTitle?: string;
  previousAnchorSummary?: string;
  messages: readonly ChatMessage[];
}): string {
  const { mode, topicTitle, previousAnchorSummary, messages } = opts;
  const validMsgs = messages.filter(
    (m) => m.kind !== "context_divider" && !m.excludeFromContext && !m.deletedAt && m.text.trim(),
  );
  const participantSet = new Set<string>();
  const transcriptLines: string[] = [];

  for (const m of validMsgs) {
    const label = m.senderType === "user" ? msgText("user") : `[${m.senderName || "Bot"}]`;
    if (m.senderType === "bot" && m.senderName) {
      participantSet.add(m.senderName);
    }
    const cleanText = m.text.trim();
    const clipped =
      cleanText.length > 4_000
        ? msgText("charactersOmittedHere", cleanText.slice(0, 2_800), cleanText.length - 3_600, cleanText.slice(-800))
        : cleanText;
    transcriptLines.push(`### ${label}\n${clipped}`);
  }

  const participants = Array.from(participantSet).join(", ") || msgText("singleBotChat");
  const prevSection = previousAnchorSummary?.trim()
    ? msgText("previousContextAnchorIntegrateIntoTheNew", previousAnchorSummary.trim())
    : "";

  const header =
    mode === "compact"
      ? msgText("compactSummaryPrompt")
      : msgText("meetingReportPrompt", participants, validMsgs.length);

  return msgText("reportTranscript", header, topicTitle?.trim() || msgText("untitledTopic"), prevSection, validMsgs.length, transcriptLines.join("\n\n"));
}
