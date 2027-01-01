import {
  buildAnonymousJudgePromptText,
  buildAnonymousReviewerPromptText,
  buildPeerReviewFixDraftText,
  classifyVerdictSectionHeadingText,
  formatExcerptHeaderText,
  formatFixItemSourceBadgeText,
  formatPeerReviewCardMarkdownText,
  formatPlanTitleText,
  isPeerReviewTimeoutErrorText,
  isStrengthOnlyHeadingText,
  matchRecommendedPlanToken,
  stripRecommendedPlanTokenLines,
  stripSystemGeneratedSignaturesText,
} from "../i18n/peerReviewTexts.ts";
import { isDirect } from "./apiChat.ts";
import { estimateTextTokens } from "./contextPipeline.ts";
import { getActiveVersion, getMessageVersions } from "./replyVersions.ts";
import type {
  ApiProfile,
  BotConfig,
  ChatMessage,
  ContextBudgetPreset,
  PeerReviewCriteriaKind,
  PeerReviewCritiqueRecord,
  PeerReviewSessionRecord,
  PeerReviewSolutionRef,
  ReplyVersion,
  UiLocale,
} from "@/types/workbench";

const KNOWN_STATELESS_OR_SANDBOX_PROVIDERS = new Set<string>([
  "openai",
  "deepseek",
  "anthropic",
  "gemini",
  "xai",
  "openrouter",
  "moonshot",
  "siliconflow",
  "compatible",
  "ollama",
  "lmstudio",
  "codex",
  "antigravity",
  "grok",
  "opencode",
]);

const SELF_ID_BRAND_KEYWORDS = [
  "Claude",
  "Anthropic",
  "ChatGPT",
  "OpenAI",
  "GPT-4",
  "GPT-5",
  "Codex",
  "DeepSeek",
  "Gemini",
  "Antigravity",
  "Grok",
  "xAI",
  "Moonshot",
  "Kimi",
  "Qwen",
];

export interface PeerReviewCandidateItem {
  messageId: string;
  authorBotId: string;
  authorName: string;
  authorAvatar?: string;
  authorColor?: string;
  provider?: string;
  modelLabel?: string;
  isExcludedFromContext: boolean;
  activeVersionId: string;
  activeVersionIndex: number;
  versions: Array<{
    versionId: string;
    versionIndex: number;
    botId?: string;
    senderName: string;
    modelName?: string;
    text: string;
    charCount: number;
    createdAt: string;
  }>;
}

export interface PeerReviewSolutionSelectionInput {
  message: ChatMessage;
  selectedVersionId?: string;
  excerptLimitChars?: number | null;
  allowExcludedForSingleReview?: boolean;
  bot?: BotConfig | null;
  effectiveModelLabel?: string;
}

export interface FrozenAnonymousSolution {
  ref: PeerReviewSolutionRef;
  sanitizedBody: string;
}

export type ChannelIsolationRejectionReason =
  | "ok"
  | "missing_bot"
  | "disabled"
  | "remote_missing"
  | "offline"
  | "missing_api"
  | "cannot_isolate_session";

export interface ChannelIsolationCheckResult {
  ok: boolean;
  reason: ChannelIsolationRejectionReason;
}

export interface ModelDiversityGroup {
  signature: string;
  provider: string;
  model: string;
  botIds: string[];
  botNames: string[];
}

export interface ModelDiversitySummary {
  participantCount: number;
  distinctModelCount: number;
  distinctProviderCount: number;
  duplicateGroups: ModelDiversityGroup[];
  hasSharedModel: boolean;
}

export interface ReviewerAssignmentPacket {
  slotLabel: string;
  reviewer: BotConfig;
  effectiveModelLabel: string;
  assignedSolutions: FrozenAnonymousSolution[];
  assignedLabels: string[];
  excludedOwnLabels: string[];
  prompt: string;
  promptBytes: number;
  estimatedInputTokens: number;
}

export interface BlockedParticipantItem {
  botId: string;
  botName: string;
  role: "reviewer" | "judge";
  reason: ChannelIsolationRejectionReason;
}

export interface PeerReviewDispatchPlan {
  canRunCrossReview: boolean;
  fallbackToQuickJudge: boolean;
  invalidCode?:
    | "too_few_solutions"
    | "no_reviewers"
    | "single_author_no_cross_pair"
    | "reviewer_has_no_foreign_solutions"
    | "channel_not_isolated"
    | "missing_judge";
  frozenSolutions: FrozenAnonymousSolution[];
  assignments: ReviewerAssignmentPacket[];
  judgeBot: BotConfig | null;
  judgeEffectiveModelLabel: string;
  blockedParticipants: BlockedParticipantItem[];
  diversity: ModelDiversitySummary;
  expectedReviewCalls: number;
  expectedJudgeCalls: number;
  totalExpectedCalls: number;
  cumulativeSolutionInputTokens: number;
  judgeEstimatedBaseInputTokens: number;
  totalEstimatedInputTokens: number;
  budgetLimitTokens: number;
  overBudget: boolean;
  shareGroupContextIsOff: boolean;
  hadScopedExcludedInput: boolean;
  fingerprint: string;
}

export interface Stage2JudgeDispatchPlan {
  canRunJudge: boolean;
  invalidCode?: "no_completed_critiques" | "channel_not_isolated" | "missing_judge";
  judgeBot: BotConfig | null;
  judgeEffectiveModelLabel: string;
  completedCritiques: PeerReviewCritiqueRecord[];
  absentCritiques: PeerReviewCritiqueRecord[];
  prompt: string;
  promptBytes: number;
  estimatedInputTokens: number;
  shareGroupContextIsOff: boolean;
  hadScopedExcludedInput: boolean;
  fingerprint: string;
}

export interface ScopedPeerReviewApproval {
  readonly tokenId: string;
  readonly stage: "review" | "judge";
  readonly chatId: string;
  readonly fingerprint: string;
  readonly createdAt: string;
  isConsumed(): boolean;
  isCancelled(): boolean;
  cancel(): void;
  consume(
    currentChatId: string,
    currentFingerprint: string,
  ):
    | { ok: true }
    | {
        ok: false;
        reason: "already_consumed" | "cancelled" | "chat_mismatch" | "fingerprint_drift";
      };
}

/** Converts 0-based index into anonymous plan label: 0 -> "A", 1 -> "B", ..., 25 -> "Z", 26 -> "AA". */
export function planLabelForIndex(index: number): string {
  let n = Math.max(0, Math.floor(index));
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

export function formatPlanTitle(label: string, locale: UiLocale = "zh-CN"): string {
  return formatPlanTitleText(label, locale);
}

export function stripSystemGeneratedSignatures(rawText: string): string {
  return stripSystemGeneratedSignaturesText(rawText);
}

export function isPeerReviewTimeoutError(errMsg: string): boolean {
  return isPeerReviewTimeoutErrorText(errMsg);
}

/**
 * Scans a solution body for potential self-identifying model/vendor names so the UI
 * can remind the user of the REV-01 anonymity boundary without modifying the body.
 */
export function detectSelfIdentificationHints(
  body: string,
  extraNames: ReadonlyArray<string | undefined> = [],
): string[] {
  const clean = body.trim();
  if (!clean) return [];
  const lower = clean.toLowerCase();
  const candidates = new Set<string>(SELF_ID_BRAND_KEYWORDS);
  for (const raw of extraNames) {
    const trimmed = (raw || "").trim();
    if (trimmed.length >= 3) candidates.add(trimmed);
  }
  const hits: string[] = [];
  for (const token of candidates) {
    const needle = token.toLowerCase();
    if (lower.includes(needle)) {
      if (needle === "codex" || needle === "grok" || needle.length >= 4) {
        hits.push(token);
      }
    }
  }
  return hits.slice(0, 4);
}

/**
 * Extracts candidate solutions from a multi-model turn.
 * Always defaults to each message's active version (`getActiveVersion`), never `viewingVersionId` (R-28).
 */
export function extractPeerReviewCandidates(
  replies: ReadonlyArray<ChatMessage>,
  botsById?: ReadonlyMap<string, BotConfig>,
  resolveModelLabel?: (bot: BotConfig | undefined, version: ReplyVersion) => string,
): PeerReviewCandidateItem[] {
  const items: PeerReviewCandidateItem[] = [];
  for (const msg of replies) {
    if (!msg || msg.deletedAt || msg.kind === "context_divider" || msg.senderType !== "bot") {
      continue;
    }
    const versions = getMessageVersions(msg);
    const active = getActiveVersion(msg);
    if (!active.text.trim() && versions.every((v) => !v.text.trim())) continue;
    const activeIdx = Math.max(
      0,
      versions.findIndex((v) => v.versionId === active.versionId),
    );
    const authorBotId = active.botId || msg.botId || "";
    const bot = authorBotId ? botsById?.get(authorBotId) : undefined;
    const modelLabel = resolveModelLabel
      ? resolveModelLabel(bot, active)
      : active.modelName || bot?.api?.model || bot?.api?.provider || "";

    items.push({
      messageId: msg.id,
      authorBotId,
      authorName: active.senderName || msg.senderName || bot?.name || "AI",
      authorAvatar: active.senderAvatar || msg.senderAvatar || bot?.avatar,
      authorColor: active.senderColor || msg.senderColor || bot?.color,
      provider: bot?.api?.provider,
      modelLabel,
      isExcludedFromContext: Boolean(msg.excludeFromContext),
      activeVersionId: active.versionId,
      activeVersionIndex: activeIdx + 1,
      versions: versions.map((v, idx) => ({
        versionId: v.versionId,
        versionIndex: idx + 1,
        botId: v.botId || msg.botId,
        senderName: v.senderName || msg.senderName,
        modelName: v.modelName || msg.modelName,
        text: v.text,
        charCount: v.text.length,
        createdAt: v.createdAt || msg.createdAt,
      })),
    });
  }
  return items;
}

/**
 * Validates that a reviewer or judge channel can run in a clean, stateless, project-isolated
 * read-only session without leaking existing session state, project files, or author metadata.
 */
export function checkReviewerChannelIsolation(
  bot: BotConfig | null | undefined,
  opts?: {
    isOnline?: (botId: string) => boolean;
  },
): ChannelIsolationCheckResult {
  if (!bot) return { ok: false, reason: "missing_bot" };
  if (bot.enabled === false) return { ok: false, reason: "disabled" };
  if (bot.remoteMissing) return { ok: false, reason: "remote_missing" };
  if (!bot.api) return { ok: false, reason: "missing_api" };
  const rawRecord = bot.api as unknown as Record<string, unknown>;
  if (
    rawRecord.sessionStateful === true ||
    rawRecord.cannotIsolateSession === true ||
    !KNOWN_STATELESS_OR_SANDBOX_PROVIDERS.has(bot.api.provider)
  ) {
    return { ok: false, reason: "cannot_isolate_session" };
  }
  if (opts?.isOnline && !opts.isOnline(bot.id)) {
    return { ok: false, reason: "offline" };
  }
  return { ok: true, reason: "ok" };
}

/**
 * Forces a strict read-only, project-disconnected profile for Peer Review / Judge execution:
 * - Direct CLIs are forced to `directMode: "plan"` (never `"build"`), executing in the empty
 *   `cli_work_dir` sandbox when `workDir` is `undefined`.
 * - HTTP APIs run statelessly with `workDir = undefined` and `enableMcp = false`.
 */
export function buildIsolatedReviewApiProfile(
  api: ApiProfile,
  effectiveModel?: string,
  reasoningEffort?: ApiProfile["reasoningEffort"],
): ApiProfile {
  return {
    ...api,
    ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    directMode: isDirect(api.provider) ? "plan" : undefined,
  };
}

/**
 * R-04: Computes underlying model & provider diversity across selected participants so
 * confirmation explicitly discloses when multiple instances share the same model/provider.
 */
export function analyzeReviewModelDiversity(
  participants: ReadonlyArray<BotConfig>,
  resolveModel?: (bot: BotConfig) => string,
): ModelDiversitySummary {
  const uniqueBots: BotConfig[] = [];
  const seenBotIds = new Set<string>();
  for (const b of participants) {
    if (!b || seenBotIds.has(b.id)) continue;
    seenBotIds.add(b.id);
    uniqueBots.push(b);
  }

  const providers = new Set<string>();
  const groupsBySig = new Map<string, ModelDiversityGroup>();

  for (const bot of uniqueBots) {
    const provider = (bot.api?.provider || "unknown").trim().toLowerCase();
    providers.add(provider);
    const rawModel = (
      (resolveModel ? resolveModel(bot) : bot.api?.model) ||
      `${provider}:default`
    ).trim();
    const normModel = rawModel.toLowerCase();
    const sig = `${provider}::${normModel}`;
    let grp = groupsBySig.get(sig);
    if (!grp) {
      grp = {
        signature: sig,
        provider,
        model: rawModel,
        botIds: [],
        botNames: [],
      };
      groupsBySig.set(sig, grp);
    }
    grp.botIds.push(bot.id);
    grp.botNames.push(bot.name);
  }

  const duplicateGroups = Array.from(groupsBySig.values()).filter(
    (g) => g.botIds.length > 1,
  );

  return {
    participantCount: uniqueBots.length,
    distinctModelCount: groupsBySig.size,
    distinctProviderCount: providers.size,
    duplicateGroups,
    hasSharedModel: duplicateGroups.length > 0,
  };
}

/**
 * Freezes selected candidate versions into anonymous solutions (`Plan A / B / C`),
 * optionally shuffling presentation order while preserving a stable mapping back to
 * exact `(messageId, versionId, authorBotId)` (REV-01, P-08, P-14, R-02, R-28).
 */
export function freezeAnonymousSolutions(
  selections: ReadonlyArray<PeerReviewSolutionSelectionInput>,
  opts?: {
    shuffle?: boolean;
    rng?: () => number;
    locale?: UiLocale;
  },
): FrozenAnonymousSolution[] {
  const prepared: Array<{
    version: ReplyVersion;
    versionIndex: number;
    input: PeerReviewSolutionSelectionInput;
    sanitizedFull: string;
  }> = [];

  for (const sel of selections) {
    const msg = sel.message;
    if (!msg || msg.deletedAt || msg.senderType !== "bot") continue;
    if (msg.excludeFromContext && !sel.allowExcludedForSingleReview) {
      continue;
    }
    const versions = getMessageVersions(msg);
    const active = getActiveVersion(msg);
    const targetVerId = sel.selectedVersionId || active.versionId;
    const verIdx = versions.findIndex((v) => v.versionId === targetVerId);
    const chosenVer = verIdx >= 0 ? versions[verIdx] : active;
    const finalIdx =
      verIdx >= 0
        ? verIdx
        : Math.max(0, versions.findIndex((v) => v.versionId === active.versionId));
    const clean = stripSystemGeneratedSignatures(chosenVer.text);
    if (!clean) continue;
    prepared.push({
      version: chosenVer,
      versionIndex: finalIdx + 1,
      input: sel,
      sanitizedFull: clean,
    });
  }

  const ordered = [...prepared];
  if (opts?.shuffle && ordered.length > 1) {
    const rand = opts.rng ?? Math.random;
    for (let i = ordered.length - 1; i > 0; i -= 1) {
      const j = Math.max(0, Math.min(i, Math.floor(rand() * (i + 1))));
      const tmp = ordered[i];
      ordered[i] = ordered[j];
      ordered[j] = tmp;
    }
  }

  const locale = opts?.locale ?? "zh-CN";
  return ordered.map((item, idx) => {
    const label = planLabelForIndex(idx);
    const fullLen = item.sanitizedFull.length;
    const limit =
      typeof item.input.excerptLimitChars === "number" &&
      Number.isFinite(item.input.excerptLimitChars) &&
      item.input.excerptLimitChars > 0
        ? Math.floor(item.input.excerptLimitChars)
        : null;

    let sanitizedBody = item.sanitizedFull;
    let excerptRange: { start: number; end: number } | undefined;
    if (limit !== null && limit < fullLen) {
      const slice = item.sanitizedFull.slice(0, limit);
      excerptRange = { start: 0, end: slice.length };
      const tag = formatExcerptHeaderText(slice.length, fullLen, locale);
      sanitizedBody = `${tag}\n${slice}`;
    }

    const authorBotId =
      item.version.botId || item.input.message.botId || item.input.bot?.id || "";
    const authorName =
      item.version.senderName ||
      item.input.message.senderName ||
      item.input.bot?.name ||
      "AI";
    const modelLabel =
      item.input.effectiveModelLabel ||
      item.version.modelName ||
      item.input.bot?.api?.model ||
      item.input.bot?.api?.provider ||
      undefined;

    const selfIdHints = detectSelfIdentificationHints(item.sanitizedFull, [
      authorName,
      modelLabel,
      item.input.bot?.name,
    ]);

    return {
      ref: {
        label,
        messageId: item.input.message.id,
        versionId: item.version.versionId,
        versionIndex: item.versionIndex,
        authorBotId,
        authorName,
        authorAvatar:
          item.version.senderAvatar ||
          item.input.message.senderAvatar ||
          item.input.bot?.avatar,
        authorColor:
          item.version.senderColor ||
          item.input.message.senderColor ||
          item.input.bot?.color,
        provider: item.input.bot?.api?.provider,
        modelLabel,
        originalChars: fullLen,
        sentChars: excerptRange ? excerptRange.end : fullLen,
        ...(excerptRange ? { excerptRange } : {}),
        ...(item.input.message.excludeFromContext
          ? { scopedExcludedOverride: true }
          : {}),
        ...(selfIdHints.length > 0 ? { selfIdHints } : {}),
      },
      sanitizedBody,
    };
  });
}

export function buildAnonymousReviewerPrompt(params: {
  triggerUserText?: string;
  includeTriggerPrompt?: boolean;
  assignedSolutions: ReadonlyArray<FrozenAnonymousSolution>;
  criteria: PeerReviewCriteriaKind;
  customCriteriaText?: string;
  locale?: UiLocale;
}): string {
  return buildAnonymousReviewerPromptText({
    triggerUserText: params.triggerUserText,
    includeTriggerPrompt: params.includeTriggerPrompt,
    assignedSolutions: params.assignedSolutions.map((s) => ({
      label: s.ref.label,
      sanitizedBody: s.sanitizedBody,
    })),
    criteria: params.criteria,
    customCriteriaText: params.customCriteriaText,
    locale: params.locale,
  });
}

export function buildAnonymousJudgePrompt(params: {
  triggerUserText?: string;
  includeTriggerPrompt?: boolean;
  frozenSolutions: ReadonlyArray<FrozenAnonymousSolution>;
  critiques: ReadonlyArray<PeerReviewCritiqueRecord>;
  criteria: PeerReviewCriteriaKind;
  customCriteriaText?: string;
  locale?: UiLocale;
}): string {
  return buildAnonymousJudgePromptText({
    triggerUserText: params.triggerUserText,
    includeTriggerPrompt: params.includeTriggerPrompt,
    frozenSolutions: params.frozenSolutions.map((s) => ({
      label: s.ref.label,
      sanitizedBody: s.sanitizedBody,
    })),
    critiques: params.critiques,
    criteria: params.criteria,
    customCriteriaText: params.customCriteriaText,
    locale: params.locale,
  });
}

export function parseRecommendedPlanLabel(
  verdictText: string,
  validLabels: ReadonlyArray<string>,
): string | null {
  if (!verdictText || validLabels.length === 0) return null;
  const validSet = new Set(validLabels.map((l) => l.trim().toUpperCase()));
  const candidate = matchRecommendedPlanToken(verdictText);
  if (!candidate || candidate === "NONE") return null;
  return validSet.has(candidate) ? candidate : null;
}

function simpleDeterministicHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function budgetLimitForPreset(preset?: ContextBudgetPreset): number {
  if (preset === "compact") return 16_000;
  if (preset === "large") return 96_000;
  if (preset === "max") return 180_000;
  return 40_000;
}

export function buildPeerReviewDispatchPlan(params: {
  chatId: string;
  triggerUserText?: string;
  includeTriggerPrompt?: boolean;
  frozenSolutions: ReadonlyArray<FrozenAnonymousSolution>;
  reviewerBots: ReadonlyArray<BotConfig>;
  judgeBot: BotConfig | null;
  criteria: PeerReviewCriteriaKind;
  customCriteriaText?: string;
  shareGroupContext: boolean;
  budgetLimitTokens?: number;
  locale?: UiLocale;
  resolveModel?: (bot: BotConfig) => string;
  isOnline?: (botId: string) => boolean;
}): PeerReviewDispatchPlan {
  const locale = params.locale ?? "zh-CN";
  const budgetLimitTokens = params.budgetLimitTokens ?? budgetLimitForPreset("standard");
  const hadScopedExcludedInput = params.frozenSolutions.some(
    (s) => Boolean(s.ref.scopedExcludedOverride),
  );
  const shareGroupContextIsOff = !params.shareGroupContext;

  const uniqueReviewers: BotConfig[] = [];
  const seenRev = new Set<string>();
  for (const r of params.reviewerBots) {
    if (!r || seenRev.has(r.id)) continue;
    seenRev.add(r.id);
    uniqueReviewers.push(r);
  }

  const allParticipants: BotConfig[] = [...uniqueReviewers];
  if (params.judgeBot && !seenRev.has(params.judgeBot.id)) {
    allParticipants.push(params.judgeBot);
  }
  const diversity = analyzeReviewModelDiversity(allParticipants, params.resolveModel);

  const blockedParticipants: BlockedParticipantItem[] = [];
  for (const rev of uniqueReviewers) {
    const check = checkReviewerChannelIsolation(rev, { isOnline: params.isOnline });
    if (!check.ok) {
      blockedParticipants.push({
        botId: rev.id,
        botName: rev.name,
        role: "reviewer",
        reason: check.reason,
      });
    }
  }
  if (params.judgeBot) {
    const jCheck = checkReviewerChannelIsolation(params.judgeBot, {
      isOnline: params.isOnline,
    });
    if (!jCheck.ok) {
      blockedParticipants.push({
        botId: params.judgeBot.id,
        botName: params.judgeBot.name,
        role: "judge",
        reason: jCheck.reason,
      });
    }
  }

  const judgeEffectiveModelLabel = params.judgeBot
    ? (params.resolveModel
        ? params.resolveModel(params.judgeBot)
        : params.judgeBot.api?.model) ||
      params.judgeBot.api?.provider ||
      ""
    : "";

  const assignments: ReviewerAssignmentPacket[] = [];
  let reviewerWithoutForeign = false;

  uniqueReviewers.forEach((reviewer, idx) => {
    const foreign: FrozenAnonymousSolution[] = [];
    const ownLabels: string[] = [];
    for (const sol of params.frozenSolutions) {
      if (sol.ref.authorBotId && sol.ref.authorBotId === reviewer.id) {
        ownLabels.push(sol.ref.label);
      } else {
        foreign.push(sol);
      }
    }
    if (foreign.length === 0) {
      reviewerWithoutForeign = true;
      return;
    }
    const prompt = buildAnonymousReviewerPrompt({
      triggerUserText: params.triggerUserText,
      includeTriggerPrompt: params.includeTriggerPrompt,
      assignedSolutions: foreign,
      criteria: params.criteria,
      customCriteriaText: params.customCriteriaText,
      locale,
    });
    const promptBytes = new TextEncoder().encode(prompt).byteLength;
    const estimatedInputTokens = estimateTextTokens(prompt);
    const effectiveModelLabel =
      (params.resolveModel ? params.resolveModel(reviewer) : reviewer.api?.model) ||
      reviewer.api?.provider ||
      "";

    assignments.push({
      slotLabel: `#${idx + 1}`,
      reviewer,
      effectiveModelLabel,
      assignedSolutions: foreign,
      assignedLabels: foreign.map((f) => f.ref.label),
      excludedOwnLabels: ownLabels,
      prompt,
      promptBytes,
      estimatedInputTokens,
    });
  });

  const distinctAuthors = new Set(
    params.frozenSolutions.map((s) => s.ref.authorBotId || `msg:${s.ref.messageId}`),
  );

  let canRunCrossReview = true;
  let invalidCode: PeerReviewDispatchPlan["invalidCode"];
  if (params.frozenSolutions.length < 2) {
    canRunCrossReview = false;
    invalidCode = "too_few_solutions";
  } else if (!params.judgeBot) {
    canRunCrossReview = false;
    invalidCode = "missing_judge";
  } else if (blockedParticipants.length > 0) {
    canRunCrossReview = false;
    invalidCode = "channel_not_isolated";
  } else if (uniqueReviewers.length === 0) {
    canRunCrossReview = false;
    invalidCode = "no_reviewers";
  } else if (distinctAuthors.size < 2 && reviewerWithoutForeign) {
    canRunCrossReview = false;
    invalidCode = "single_author_no_cross_pair";
  } else if (reviewerWithoutForeign || assignments.length === 0) {
    canRunCrossReview = false;
    invalidCode = "reviewer_has_no_foreign_solutions";
  }

  const cumulativeSolutionInputTokens = assignments.reduce(
    (sum, a) =>
      sum +
      a.assignedSolutions.reduce((acc, s) => acc + estimateTextTokens(s.sanitizedBody), 0),
    0,
  );
  const allSolutionsTokens = params.frozenSolutions.reduce(
    (acc, s) => acc + estimateTextTokens(s.sanitizedBody),
    0,
  );
  const questionTokens =
    params.includeTriggerPrompt !== false && params.triggerUserText
      ? estimateTextTokens(params.triggerUserText.slice(0, 4000))
      : 0;
  const judgeEstimatedBaseInputTokens = params.judgeBot
    ? allSolutionsTokens + questionTokens + assignments.length * 450
    : 0;
  const totalEstimatedInputTokens =
    assignments.reduce((s, a) => s + a.estimatedInputTokens, 0) +
    judgeEstimatedBaseInputTokens;

  const expectedReviewCalls = assignments.length;
  const expectedJudgeCalls = params.judgeBot ? 1 : 0;

  const fingerprintPayload = JSON.stringify({
    chatId: params.chatId,
    includeTriggerPrompt: params.includeTriggerPrompt !== false,
    questionHash: simpleDeterministicHash(params.triggerUserText || ""),
    criteria: params.criteria,
    customCriteriaText: (params.customCriteriaText || "").trim(),
    solutions: params.frozenSolutions.map((s) => ({
      label: s.ref.label,
      messageId: s.ref.messageId,
      versionId: s.ref.versionId,
      authorBotId: s.ref.authorBotId,
      bodyHash: simpleDeterministicHash(s.sanitizedBody),
    })),
    assignments: assignments.map((a) => ({
      slot: a.slotLabel,
      botId: a.reviewer.id,
      provider: a.reviewer.api?.provider,
      baseUrl: a.reviewer.api?.baseUrl,
      model: a.effectiveModelLabel,
      labels: a.assignedLabels,
    })),
    judge: params.judgeBot
      ? {
          botId: params.judgeBot.id,
          provider: params.judgeBot.api?.provider,
          baseUrl: params.judgeBot.api?.baseUrl,
          model: judgeEffectiveModelLabel,
        }
      : null,
  });

  return {
    canRunCrossReview,
    fallbackToQuickJudge: !canRunCrossReview && params.frozenSolutions.length >= 2,
    invalidCode,
    frozenSolutions: [...params.frozenSolutions],
    assignments,
    judgeBot: params.judgeBot,
    judgeEffectiveModelLabel,
    blockedParticipants,
    diversity,
    expectedReviewCalls,
    expectedJudgeCalls,
    totalExpectedCalls: expectedReviewCalls + expectedJudgeCalls,
    cumulativeSolutionInputTokens,
    judgeEstimatedBaseInputTokens,
    totalEstimatedInputTokens,
    budgetLimitTokens,
    overBudget: totalEstimatedInputTokens > budgetLimitTokens,
    shareGroupContextIsOff,
    hadScopedExcludedInput,
    fingerprint: `pr1_${simpleDeterministicHash(fingerprintPayload)}`,
  };
}

export function buildStage2JudgePlan(params: {
  chatId: string;
  triggerUserText?: string;
  includeTriggerPrompt?: boolean;
  frozenSolutions: ReadonlyArray<FrozenAnonymousSolution>;
  critiques: ReadonlyArray<PeerReviewCritiqueRecord>;
  judgeBot: BotConfig | null;
  criteria: PeerReviewCriteriaKind;
  customCriteriaText?: string;
  shareGroupContext: boolean;
  locale?: UiLocale;
  resolveModel?: (bot: BotConfig) => string;
  isOnline?: (botId: string) => boolean;
}): Stage2JudgeDispatchPlan {
  const locale = params.locale ?? "zh-CN";
  const completedCritiques = params.critiques.filter(
    (c) => c.status === "completed" && c.text.trim().length > 0,
  );
  const absentCritiques = params.critiques.filter(
    (c) => c.status !== "completed" || c.text.trim().length === 0,
  );

  const judgeEffectiveModelLabel = params.judgeBot
    ? (params.resolveModel
        ? params.resolveModel(params.judgeBot)
        : params.judgeBot.api?.model) ||
      params.judgeBot.api?.provider ||
      ""
    : "";

  let canRunJudge = true;
  let invalidCode: Stage2JudgeDispatchPlan["invalidCode"];
  if (!params.judgeBot) {
    canRunJudge = false;
    invalidCode = "missing_judge";
  } else if (
    !checkReviewerChannelIsolation(params.judgeBot, { isOnline: params.isOnline }).ok
  ) {
    canRunJudge = false;
    invalidCode = "channel_not_isolated";
  } else if (completedCritiques.length === 0) {
    canRunJudge = false;
    invalidCode = "no_completed_critiques";
  }

  const prompt = buildAnonymousJudgePrompt({
    triggerUserText: params.triggerUserText,
    includeTriggerPrompt: params.includeTriggerPrompt,
    frozenSolutions: params.frozenSolutions,
    critiques: params.critiques,
    criteria: params.criteria,
    customCriteriaText: params.customCriteriaText,
    locale,
  });
  const promptBytes = new TextEncoder().encode(prompt).byteLength;
  const estimatedInputTokens = estimateTextTokens(prompt);

  const fingerprintPayload = JSON.stringify({
    chatId: params.chatId,
    judgeBotId: params.judgeBot?.id || "",
    judgeProvider: params.judgeBot?.api?.provider || "",
    judgeBaseUrl: params.judgeBot?.api?.baseUrl || "",
    judgeModel: judgeEffectiveModelLabel,
    solutions: params.frozenSolutions.map((s) => ({
      label: s.ref.label,
      messageId: s.ref.messageId,
      versionId: s.ref.versionId,
      hash: simpleDeterministicHash(s.sanitizedBody),
    })),
    critiques: params.critiques.map((c) => ({
      slot: c.slotLabel,
      status: c.status,
      hash: simpleDeterministicHash(c.text || ""),
    })),
  });

  return {
    canRunJudge,
    invalidCode,
    judgeBot: params.judgeBot,
    judgeEffectiveModelLabel,
    completedCritiques,
    absentCritiques,
    prompt,
    promptBytes,
    estimatedInputTokens,
    shareGroupContextIsOff: !params.shareGroupContext,
    hadScopedExcludedInput: params.frozenSolutions.some(
      (s) => Boolean(s.ref.scopedExcludedOverride),
    ),
    fingerprint: `pr2_${simpleDeterministicHash(fingerprintPayload)}`,
  };
}

export function createScopedPeerReviewApproval(params: {
  stage: "review" | "judge";
  chatId: string;
  fingerprint: string;
  tokenId?: string;
}): ScopedPeerReviewApproval {
  let consumed = false;
  let cancelled = false;
  const tokenId =
    params.tokenId ||
    `pra_${params.stage}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const createdAt = new Date().toISOString();

  return {
    tokenId,
    stage: params.stage,
    chatId: params.chatId,
    fingerprint: params.fingerprint,
    createdAt,
    isConsumed: () => consumed,
    isCancelled: () => cancelled,
    cancel: () => {
      cancelled = true;
    },
    consume(currentChatId: string, currentFingerprint: string) {
      if (cancelled) return { ok: false, reason: "cancelled" };
      if (consumed) return { ok: false, reason: "already_consumed" };
      if (currentChatId !== params.chatId) {
        cancelled = true;
        return { ok: false, reason: "chat_mismatch" };
      }
      if (currentFingerprint !== params.fingerprint) {
        cancelled = true;
        return { ok: false, reason: "fingerprint_drift" };
      }
      consumed = true;
      return { ok: true };
    },
  };
}

export function resolvePeerReviewSolutionLink(
  solRef: PeerReviewSolutionRef,
  chatMessages: ReadonlyArray<ChatMessage>,
): {
  status: "ok" | "message_deleted" | "version_deleted";
  message: ChatMessage | null;
  version: ReplyVersion | null;
  isCurrentlyActiveVersion: boolean;
} {
  const msg = chatMessages.find((m) => m.id === solRef.messageId && !m.deletedAt);
  if (!msg) {
    return {
      status: "message_deleted",
      message: null,
      version: null,
      isCurrentlyActiveVersion: false,
    };
  }
  const versions = getMessageVersions(msg);
  const ver = versions.find((v) => v.versionId === solRef.versionId) || null;
  if (!ver) {
    return {
      status: "version_deleted",
      message: msg,
      version: null,
      isCurrentlyActiveVersion: false,
    };
  }
  const active = getActiveVersion(msg);
  return {
    status: "ok",
    message: msg,
    version: ver,
    isCurrentlyActiveVersion: active.versionId === ver.versionId,
  };
}

export function rehydrateFrozenSolutionsFromChat(
  solutionRefs: ReadonlyArray<PeerReviewSolutionRef>,
  chatMessages: ReadonlyArray<ChatMessage>,
  locale: UiLocale = "zh-CN",
): {
  solutions: FrozenAnonymousSolution[];
  missingLabels: string[];
} {
  const solutions: FrozenAnonymousSolution[] = [];
  const missingLabels: string[] = [];

  for (const ref of solutionRefs) {
    const link = resolvePeerReviewSolutionLink(ref, chatMessages);
    if (link.status !== "ok" || !link.version) {
      missingLabels.push(ref.label);
      continue;
    }
    let sanitizedBody = stripSystemGeneratedSignatures(link.version.text);
    if (ref.excerptRange) {
      const slice = sanitizedBody.slice(ref.excerptRange.start, ref.excerptRange.end);
      const tag = formatExcerptHeaderText(slice.length, ref.originalChars, locale);
      sanitizedBody = `${tag}\n${slice}`;
    }
    solutions.push({ ref, sanitizedBody });
  }

  return { solutions, missingLabels };
}

export function formatPeerReviewCardMarkdown(
  session: PeerReviewSessionRecord,
  locale: UiLocale = "zh-CN",
): string {
  return formatPeerReviewCardMarkdownText(session, locale);
}

export function mergePeerReviewsForSync(params: {
  localReviews?: Record<string, PeerReviewSessionRecord>;
  remoteReviews?: Record<string, PeerReviewSessionRecord>;
  deletedMessageTombstones?: Record<string, string>;
  deletedChatIds?: ReadonlySet<string>;
  isDeletedChat?: (chatId: string) => boolean;
}): Record<string, PeerReviewSessionRecord> {
  const out: Record<string, PeerReviewSessionRecord> = {};
  const tombstones = params.deletedMessageTombstones || {};
  const isDeadChat = (chatId?: string): boolean => {
    if (!chatId) return false;
    if (params.deletedChatIds?.has(chatId)) return true;
    if (params.isDeletedChat?.(chatId)) return true;
    return false;
  };

  const put = (msgId: string, rec: PeerReviewSessionRecord) => {
    if (!msgId || !rec || tombstones[msgId] || isDeadChat(rec.chatId)) return;
    const cur = out[msgId];
    if (!cur || (rec.updatedAt || "") >= (cur.updatedAt || "")) {
      out[msgId] = JSON.parse(JSON.stringify(rec));
    }
  };

  for (const [id, rec] of Object.entries(params.localReviews || {})) {
    put(id, rec);
  }
  for (const [id, rec] of Object.entries(params.remoteReviews || {})) {
    put(id, rec);
  }
  return out;
}

// ============================================================================
// REV-04: Select Critiques & Issues to Generate Scoped Editable Fix Draft
// ============================================================================

export type PeerReviewFixItemKind =
  | "verdict_issue"
  | "critique_point"
  | "critique_full";

export interface PeerReviewFixSelectableItem {
  id: string;
  kind: PeerReviewFixItemKind;
  sourceBadge: string;
  sectionHeading?: string;
  slotLabel?: string;
  reviewerName?: string;
  judgeName?: string;
  assignedPlanLabels?: string[];
  text: string;
  defaultSelected: boolean;
}

interface ParsedMarkdownPoint {
  sectionHeading: string;
  text: string;
}

function cleanHeadingTitle(raw: string): string {
  return raw
    .replace(/^#{1,6}\s*/, "")
    .replace(/^\d+\s*[.)、]\s*/, "")
    .replace(/\*\*/g, "")
    .replace(/[：:]\s*$/, "")
    .trim();
}

function parseStructuredMarkdownPoints(markdown: string): {
  points: ParsedMarkdownPoint[];
  fallbackParagraphs: ParsedMarkdownPoint[];
} {
  const clean = stripRecommendedPlanTokenLines(markdown);
  if (!clean) return { points: [], fallbackParagraphs: [] };

  const lines = clean.split(/\r?\n/);
  const points: ParsedMarkdownPoint[] = [];
  const fallbackParagraphs: ParsedMarkdownPoint[] = [];
  let currentHeading = "";
  let activePoint: ParsedMarkdownPoint | null = null;
  let currentParagraphLines: string[] = [];
  let inCodeFence = false;

  const flushPoint = () => {
    if (activePoint && activePoint.text.trim()) {
      points.push({
        sectionHeading: activePoint.sectionHeading,
        text: activePoint.text.trim(),
      });
    }
    activePoint = null;
  };

  const flushParagraph = () => {
    if (currentParagraphLines.length > 0) {
      const joined = currentParagraphLines.join(" ").trim();
      if (joined) {
        fallbackParagraphs.push({
          sectionHeading: currentHeading,
          text: joined,
        });
      }
      currentParagraphLines = [];
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^`{3,}/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      if (activePoint) {
        activePoint.text += `\n${rawLine}`;
      } else {
        currentParagraphLines.push(trimmed);
      }
      continue;
    }
    if (inCodeFence) {
      if (activePoint) {
        activePoint.text += `\n${rawLine}`;
      } else {
        currentParagraphLines.push(rawLine);
      }
      continue;
    }

    if (!trimmed) {
      flushPoint();
      flushParagraph();
      continue;
    }

    // Markdown heading `### Section`
    const mdHeadingMatch = trimmed.match(/^#{1,5}\s+(.+)$/);
    if (mdHeadingMatch) {
      flushPoint();
      flushParagraph();
      currentHeading = cleanHeadingTitle(mdHeadingMatch[1]);
      continue;
    }

    // Numbered bold section header: `1. **Divergences**: optional inline text` or `2. **遗漏风险**`
    const numberedSectionMatch = trimmed.match(
      /^\d+\s*[.)、]\s*\*\*([^*]+)\*\*\s*(?:[：:]\s*(.*))?$/,
    );
    if (numberedSectionMatch) {
      flushPoint();
      flushParagraph();
      currentHeading = cleanHeadingTitle(numberedSectionMatch[1]);
      const inlineRest = (numberedSectionMatch[2] || "").trim();
      if (inlineRest) {
        activePoint = {
          sectionHeading: currentHeading,
          text: inlineRest,
        };
      }
      continue;
    }

    // Bullet or numbered list item: `- ...`, `* ...`, `• ...`, `1) ...`, `1. ...`
    const bulletMatch = rawLine.match(/^\s*(?:[-*•]|\d+\s*[.)])\s+(.+)$/);
    if (bulletMatch) {
      flushPoint();
      flushParagraph();
      activePoint = {
        sectionHeading: currentHeading,
        text: bulletMatch[1].trim(),
      };
      continue;
    }

    if (activePoint) {
      activePoint.text += ` ${trimmed}`;
    } else {
      currentParagraphLines.push(trimmed);
    }
  }

  flushPoint();
  flushParagraph();
  return { points, fallbackParagraphs };
}

export function canOpenPeerReviewFixDraft(
  session: PeerReviewSessionRecord | null | undefined,
): boolean {
  if (!session) return false;
  if (session.verdict?.status === "completed" && session.verdict.text.trim()) {
    return true;
  }
  return session.critiques.some((c) => c.status === "completed" && Boolean(c.text.trim()));
}

export function extractPeerReviewFixItems(
  session: PeerReviewSessionRecord,
  locale: UiLocale = "zh-CN",
): PeerReviewFixSelectableItem[] {
  const items: PeerReviewFixSelectableItem[] = [];

  if (session.verdict?.status === "completed" && session.verdict.text.trim()) {
    const judgeName = session.verdict.judgeName || "Judge";
    const { points, fallbackParagraphs } = parseStructuredMarkdownPoints(
      session.verdict.text,
    );
    const sourceEntries = points.length > 0 ? points : fallbackParagraphs;
    sourceEntries.forEach((entry, idx) => {
      const cls = classifyVerdictSectionHeadingText(entry.sectionHeading);
      items.push({
        id: `verdict_${idx + 1}`,
        kind: "verdict_issue",
        sourceBadge: formatFixItemSourceBadgeText({
          kind: "verdict_issue",
          judgeName,
          sectionHeading: entry.sectionHeading,
          locale,
        }),
        ...(entry.sectionHeading ? { sectionHeading: entry.sectionHeading } : {}),
        judgeName,
        text: entry.text,
        defaultSelected: cls.isActionable,
      });
    });
  }

  const hasDefaultSelectedVerdictItems = items.some((i) => i.defaultSelected);

  for (const crit of session.critiques) {
    if (crit.status !== "completed" || !crit.text.trim()) continue;
    const { points, fallbackParagraphs } = parseStructuredMarkdownPoints(crit.text);
    const usePoints = points.length > 0;
    const entries = usePoints
      ? points
      : fallbackParagraphs.length > 0
        ? fallbackParagraphs
        : [{ sectionHeading: "", text: crit.text.trim() }];
    const kind: PeerReviewFixItemKind = usePoints ? "critique_point" : "critique_full";

    entries.forEach((entry, idx) => {
      const strengthOnly = isStrengthOnlyHeadingText(entry.sectionHeading);
      items.push({
        id: `crit_${crit.slotLabel}_${idx + 1}`,
        kind,
        sourceBadge: formatFixItemSourceBadgeText({
          kind,
          slotLabel: crit.slotLabel,
          reviewerName: crit.reviewerName,
          assignedPlanLabels: crit.assignedLabels,
          sectionHeading: entry.sectionHeading,
          locale,
        }),
        ...(entry.sectionHeading ? { sectionHeading: entry.sectionHeading } : {}),
        slotLabel: crit.slotLabel,
        reviewerName: crit.reviewerName,
        assignedPlanLabels: [...crit.assignedLabels],
        text: entry.text,
        defaultSelected: !hasDefaultSelectedVerdictItems && !strengthOnly,
      });
    });
  }

  // Ensure at least one item defaults to selected when items exist
  if (items.length > 0 && !items.some((i) => i.defaultSelected)) {
    items[0].defaultSelected = true;
  }

  return items;
}

export function pickDefaultBaseSolutionLabel(
  session: PeerReviewSessionRecord,
  adoptedMessageId?: string | null,
): string | null {
  if (adoptedMessageId) {
    const adoptedSol = session.solutions.find((s) => s.messageId === adoptedMessageId);
    if (adoptedSol) return adoptedSol.label;
  }
  const recLabel = session.verdict?.recommendedLabel;
  if (recLabel && recLabel !== "NONE") {
    const found = session.solutions.find((s) => s.label === recLabel);
    if (found) return found.label;
  }
  return session.solutions[0]?.label ?? null;
}

export function pickDefaultFixTargetBotId(params: {
  session: PeerReviewSessionRecord;
  availableBots: ReadonlyArray<Pick<BotConfig, "id" | "enabled" | "remoteMissing" | "api">>;
  baseSolutionLabel?: string | null;
}): string {
  const usable = params.availableBots.filter(
    (b) => b.enabled !== false && !b.remoteMissing && Boolean(b.api),
  );
  if (usable.length === 0) return "";
  if (params.baseSolutionLabel) {
    const sol = params.session.solutions.find((s) => s.label === params.baseSolutionLabel);
    if (sol) {
      const match = usable.find((b) => b.id === sol.authorBotId);
      if (match) return match.id;
    }
  }
  if (params.session.verdict?.recommendedLabel) {
    const recSol = params.session.solutions.find(
      (s) => s.label === params.session.verdict?.recommendedLabel,
    );
    if (recSol) {
      const match = usable.find((b) => b.id === recSol.authorBotId);
      if (match) return match.id;
    }
  }
  return usable[0].id;
}

/**
 * Merges a generated REV-04 fix draft onto existing Composer user input without
 * overwriting or discarding any pre-existing user text (PRD §4 REV-04: `保留原输入`).
 */
export function mergePreservingComposerInput(
  existingInput: string,
  generatedDraft: string,
): string {
  const cleanDraft = (generatedDraft || "").trim();
  if (!cleanDraft) return existingInput || "";
  const rawExisting = existingInput || "";
  if (!rawExisting.trim()) return cleanDraft;
  if (rawExisting.trimEnd().endsWith(cleanDraft)) {
    return rawExisting;
  }
  return `${rawExisting.replace(/[ \t]+$/g, "").replace(/\n{3,}$/g, "\n\n")}\n\n${cleanDraft}`;
}

export function buildPeerReviewFixDraft(params: {
  session: PeerReviewSessionRecord;
  targetBot: Pick<BotConfig, "id" | "name" | "api">;
  selectedItems: ReadonlyArray<PeerReviewFixSelectableItem>;
  baseSolutionLabel?: string | null;
  chatMessages?: ReadonlyArray<ChatMessage>;
  includeOriginalQuestion?: boolean;
  userExtraNote?: string;
  isGroupChat?: boolean;
  existingComposerText?: string;
  locale?: UiLocale;
}): string {
  const locale = params.locale ?? "zh-CN";
  const baseSol = params.baseSolutionLabel
    ? params.session.solutions.find((s) => s.label === params.baseSolutionLabel) || null
    : null;
  const baseBroken =
    Boolean(baseSol && params.chatMessages) &&
    resolvePeerReviewSolutionLink(baseSol!, params.chatMessages!).status !== "ok";

  const handle = (params.targetBot.api?.handle || "").trim().replace(/^@+/, "");
  const existingHasHandle =
    Boolean(handle) &&
    new RegExp(`@${handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(
      params.existingComposerText || "",
    );

  return buildPeerReviewFixDraftText({
    targetModelName: params.targetBot.name,
    targetHandle: handle || undefined,
    prependHandleMention: Boolean(params.isGroupChat && handle && !existingHasHandle),
    solutionCount: params.session.solutions.length,
    basePlanLabel: baseSol?.label ?? null,
    basePlanAuthorName: baseSol?.authorName,
    basePlanVersionIndex: baseSol?.versionIndex,
    basePlanSourceBroken: baseBroken,
    originalQuestionExcerpt:
      params.includeOriginalQuestion !== false
        ? params.session.triggerQuestionExcerpt
        : undefined,
    selectedItems: params.selectedItems,
    userExtraNote: params.userExtraNote,
    locale,
  });
}
