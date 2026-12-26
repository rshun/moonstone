import { msgText } from "../i18n/messages.ts";
import {
  buildAttachmentTextBlock,
  buildSkillSystemSection,
  isDirect,
  type ApiTurnPayload,
} from "./apiChat.ts";
import {
  buildContextPlan,
  CONTEXT_BUDGET_PRESETS,
  estimateTextTokens,
  findActiveContextAnchor,
  HARD_REQUEST_BODY_BYTES,
  type AnchorResolutionStatus,
  type ContextBreakdown,
  type ContextCandidateTrace,
} from "./contextPipeline.ts";
import {
  detectSupersededMemoriesInReport,
  resolveProjectMemorySelection,
  type ProjectMemorySelectionResult,
  type SupersededReportConflict,
} from "./projectMemory.ts";
import { describeChannelPermission } from "./channelPermissions.ts";
import type {
  ApiImageInput,
  ApiProfile,
  BotConfig,
  ChatMessage,
  ContextBudgetPreset,
  MultiBotDispatchMode,
  PeerReplyContextPolicy,
  ProjectItem,
  ProjectMemoryItem,
  ReasoningEffort,
  ReplyQuote,
  SkillSummary,
  TurnBotExclusionState,
} from "@/types/workbench";

export function utf8Bytes(text: string): number {
  if (!text) return 0;
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

/**
 * Deterministic dual-seed 64-bit FNV-1a digest + byte length.
 * Fast synchronous O(n) fingerprint for snapshot drift detection (P-13 / R-05 / R-31).
 */
export function computeContentDigest(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const hex2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${text.length}:${hex1}${hex2}`;
}

export interface SharedAttachmentMaterial {
  readonly id: string;
  readonly source: "staged_file" | "project_file";
  readonly label: string;
  readonly relPath?: string;
  readonly mime: string;
  readonly size: number;
  readonly isImage: boolean;
  readonly textContent?: string;
  readonly formattedBlock?: string;
  readonly imageInput?: ApiImageInput;
  readonly digest: string;
}

export interface SharedSkillMaterial {
  readonly name: string;
  readonly scope: "project" | "global";
  readonly content: string;
  readonly digest: string;
}

export interface SharedPreviewMaterials {
  readonly chatId: string;
  readonly isPrivate: boolean;
  readonly isTopicChat: boolean;
  readonly projectId: string;
  readonly rawUserText: string;
  readonly rawUserDigest: string;
  readonly replyQuote?: Readonly<ReplyQuote>;
  readonly replyQuoteDigest: string;
  readonly projectWorkDir: string;
  readonly projectWriteDirs: readonly string[];
  readonly projectBackground: string;
  readonly projectBgEnabled: boolean;
  readonly projectBgDigest: string;
  readonly projectMemories: readonly ProjectMemoryItem[];
  readonly selectedMemoryIds: readonly string[];
  readonly deletedMemoryTombstones: Readonly<Record<string, string>>;
  readonly projectMemoriesDigest: string;
  readonly shareGroupContext: boolean;
  readonly peerPolicy: PeerReplyContextPolicy;
  readonly budgetPreset: ContextBudgetPreset;
  readonly dispatchMode: MultiBotDispatchMode;
  readonly gitBranch: string;
  readonly readonlyGitHeadSummary: string;
  readonly readonlyGitHeadDigest: string;
  readonly autoIndexSkills: readonly SkillSummary[];
  readonly activeSkills: readonly SharedSkillMaterial[];
  readonly attachments: readonly SharedAttachmentMaterial[];
  readonly history: readonly ChatMessage[];
  readonly historyDigest: string;
}

export function computeHistoryStateDigest(history: readonly ChatMessage[], chatId: string): string {
  const parts: string[] = [];
  for (const m of history) {
    if (m.chatId !== chatId || m.deletedAt) continue;
    parts.push(
      [
        m.id,
        m.kind || "m",
        m.senderType,
        m.botId || "",
        m.excludeFromContext ? "1" : "0",
        m.useAsContextAnchor ? "1" : "0",
        m.summaryEdited ? "1" : "0",
        m.updatedAt || m.createdAt || "",
        computeContentDigest(m.text || ""),
        m.summary ? computeContentDigest(m.summary) : "",
      ].join("|"),
    );
  }
  return computeContentDigest(parts.join("\n"));
}

export function createSharedPreviewMaterials(input: {
  chatId: string;
  isPrivate: boolean;
  isTopicChat: boolean;
  rawUserText: string;
  replyQuote?: ReplyQuote;
  project?: ProjectItem | null;
  projectMemories?: readonly ProjectMemoryItem[];
  selectedMemoryIds?: readonly string[];
  deletedMemoryTombstones?: Readonly<Record<string, string>>;
  projectBgEnabled: boolean;
  shareGroupContext: boolean;
  peerPolicy: PeerReplyContextPolicy;
  budgetPreset: ContextBudgetPreset;
  dispatchMode: MultiBotDispatchMode;
  gitBranch?: string | null;
  readonlyGitHeadSummary?: string | null;
  autoIndexSkills?: readonly SkillSummary[];
  activeSkills?: ReadonlyArray<{ name: string; scope?: "project" | "global"; content: string }>;
  attachments?: ReadonlyArray<{
    id: string;
    source: "staged_file" | "project_file";
    label: string;
    relPath?: string;
    mime: string;
    size: number;
    isImage: boolean;
    textContent?: string;
    imageInput?: ApiImageInput;
  }>;
  history: readonly ChatMessage[];
}): SharedPreviewMaterials {
  const cleanText = (input.rawUserText || "").trim();
  const workDir = input.project?.workDir?.trim() || "";
  const writeDirs = Object.freeze([...(input.project?.writeDirs ?? [])]);
  const bg = input.project?.background?.trim() || "";
  const gitHead = input.readonlyGitHeadSummary ?? "";
  const quoteClone = input.replyQuote ? Object.freeze({ ...input.replyQuote }) : undefined;
  const quoteRaw = quoteClone
    ? `${quoteClone.messageId}|${quoteClone.senderName}|${quoteClone.quoteOnly ? "1" : "0"}|${quoteClone.selectedText || ""}|${quoteClone.excerpt || ""}`
    : "";

  const frozenSkills: SharedSkillMaterial[] = (input.activeSkills ?? []).map((sk) => {
    const content = sk.content || "";
    return Object.freeze({
      name: sk.name,
      scope: sk.scope ?? "global",
      content,
      digest: computeContentDigest(`${sk.name}\n${content}`),
    });
  });

  const frozenAttachments: SharedAttachmentMaterial[] = (input.attachments ?? []).map((att) => {
    const formattedBlock =
      !att.isImage && att.textContent != null
        ? buildAttachmentTextBlock(att.label, att.textContent)
        : undefined;
    const rawForDigest = att.isImage
      ? `${att.label}|${att.mime}|${att.imageInput?.dataBase64 || ""}`
      : `${att.label}|${att.textContent ?? ""}`;
    return Object.freeze({
      id: att.id,
      source: att.source,
      label: att.label,
      relPath: att.relPath,
      mime: att.mime,
      size: att.size,
      isImage: att.isImage,
      textContent: att.textContent,
      formattedBlock,
      imageInput: att.imageInput ? Object.freeze({ ...att.imageInput }) : undefined,
      digest: computeContentDigest(rawForDigest),
    });
  });

  const autoSkills = Object.freeze((input.autoIndexSkills ?? []).map((s) => Object.freeze({ ...s })));
  const frozenHistory = Object.freeze([...input.history]);
  const projectId = input.project?.id?.trim() || "";
  const frozenMemories = Object.freeze(
    (input.projectMemories ?? [])
      .filter((m) => m.projectId === projectId && !m.deletedAt)
      .map((m) => Object.freeze({ ...m })),
  );
  const frozenSelectedMemoryIds = Object.freeze(
    Array.from(new Set((input.selectedMemoryIds ?? []).filter(Boolean))),
  );
  const frozenDeletedMemTombstones = Object.freeze({ ...(input.deletedMemoryTombstones ?? {}) });
  const projectMemoriesDigest = computeContentDigest(
    [
      frozenSelectedMemoryIds.join(","),
      ...frozenMemories.map((m) =>
        [
          m.id,
          m.status,
          m.injectionMode,
          m.updatedAt,
          (m.allowedBotIds ?? []).join(","),
          computeContentDigest(`${m.title}\n${m.content}`),
        ].join("|"),
      ),
    ].join("\n"),
  );

  return Object.freeze({
    chatId: input.chatId,
    isPrivate: input.isPrivate,
    isTopicChat: input.isTopicChat,
    projectId,
    rawUserText: cleanText,
    rawUserDigest: computeContentDigest(cleanText),
    replyQuote: quoteClone,
    replyQuoteDigest: computeContentDigest(quoteRaw),
    projectWorkDir: workDir,
    projectWriteDirs: writeDirs,
    projectBackground: bg,
    projectBgEnabled: input.projectBgEnabled,
    projectBgDigest: computeContentDigest(input.projectBgEnabled ? bg : ""),
    projectMemories: frozenMemories,
    selectedMemoryIds: frozenSelectedMemoryIds,
    deletedMemoryTombstones: frozenDeletedMemTombstones,
    projectMemoriesDigest,
    shareGroupContext: input.shareGroupContext,
    peerPolicy: input.peerPolicy,
    budgetPreset: input.budgetPreset,
    dispatchMode: input.dispatchMode,
    gitBranch: (input.gitBranch || "").trim(),
    readonlyGitHeadSummary: gitHead,
    readonlyGitHeadDigest: computeContentDigest(gitHead),
    autoIndexSkills: autoSkills,
    activeSkills: Object.freeze(frozenSkills),
    attachments: Object.freeze(frozenAttachments),
    history: frozenHistory,
    historyDigest: computeHistoryStateDigest(frozenHistory, input.chatId),
  });
}

function directProviderLabel(provider: string): string {
  if (provider === "codex") return "Codex";
  if (provider === "antigravity") return "Antigravity";
  if (provider === "grok") return "Grok";
  if (provider === "opencode") return "OpenCode";
  return provider;
}

/**
 * Mirrors `src-tauri/src/direct.rs::build_direct_prompt` + `execute_direct_attempt`
 * verbatim so Direct CLI preview, byte metrics, and simulated receiver checks match execution.
 */
export function buildDirectHostPromptPreview(params: {
  provider: string;
  directMode: "plan" | "build";
  turns: readonly ApiTurnPayload[];
  boundWorkDir?: string;
  readonlyGitHeadSummary?: string;
}): {
  baseGuard: string;
  dirNotice: string;
  promptText: string;
  stdinPayload: string;
} {
  const { provider, directMode, turns, boundWorkDir, readonlyGitHeadSummary } = params;
  const hasSystem = turns.length > 0 && turns[0].role === "system";
  const systemPrompt = hasSystem ? turns[0].content.trim() : "";
  const history = hasSystem ? turns.slice(1) : turns;
  const historyJson = JSON.stringify(
    history.map((t) => ({ role: t.role, content: t.content })),
  );
  const cleanDir = (boundWorkDir || "").trim();
  const isWritableBuild = isDirect(provider) && directMode === "build" && Boolean(cleanDir);
  const isAcceptEditsOnly = provider === "antigravity" || provider === "grok";
  const providerLabel = directProviderLabel(provider);

  const dirNotice = cleanDir
    ? isWritableBuild
      ? msgText("directHostDirBuild", cleanDir, providerLabel, readonlyGitHeadSummary || "")
      : msgText("directHostDirPlan", cleanDir, readonlyGitHeadSummary || "")
    : msgText("directHostDirUnlinked");

  const baseGuard = isWritableBuild
    ? isAcceptEditsOnly
      ? msgText("directHostGuardBuildAcceptEdits", providerLabel)
      : msgText("directHostGuardBuild", providerLabel)
    : msgText("directHostGuardPlan");

  const promptText = systemPrompt
    ? msgText("directHostWithSystem", baseGuard, dirNotice, systemPrompt, historyJson)
    : msgText("directHostWithoutSystem", baseGuard, dirNotice, historyJson);

  const stdinPayload =
    provider === "antigravity"
      ? `${JSON.stringify({ event: "user", message: { content: promptText } })}\n`
      : promptText;

  return {
    baseGuard,
    dirNotice,
    promptText,
    stdinPayload,
  };
}

export type PreviewSectionKind =
  | "cli_host_prompt"
  | "system_prompt"
  | "skill_index"
  | "active_skill"
  | "project_bg"
  | "project_memory"
  | "anchor_report"
  | "history_turn"
  | "pending_sequential"
  | "selection_quote"
  | "current_input"
  | "attachment";

export interface PreviewSourceItem {
  readonly id: string;
  readonly kind: PreviewSectionKind;
  readonly label: string;
  readonly required: boolean;
  readonly canToggle: boolean;
  readonly included: boolean;
  readonly statusTag: string;
  readonly estimatedTokens: number;
  readonly rawBytes: number;
  readonly snippet: string;
  readonly dualSourceWithProjectBg?: boolean;
  /** On-demand lazy reader referencing SharedPreviewMaterials without duplicating large strings per Bot. */
  readonly getFullContent: () => string;
  readonly toggleTarget?:
    | { type: "project_bg" }
    | { type: "memory"; memoryId: string }
    | { type: "anchor_report" }
    | { type: "reply_quote" }
    | { type: "message"; messageId: string }
    | { type: "attachment"; attachmentId: string }
    | { type: "skill"; skillName: string };
}

export interface UnverifiedReportDisclosure {
  readonly reportId: string;
  readonly title: string;
  readonly edited: boolean;
  readonly hasSourceMap: boolean;
  readonly retainedForThisBot: boolean;
  readonly getFullSummary: () => string;
}

export interface BotByteMetrics {
  readonly rawTextBytes: number;
  readonly serializedRequestBytes: number;
  readonly hostWrappedInputBytes: number;
  readonly hardLimitBytes: number;
  readonly overHardLimit: boolean;
  readonly estimatedTokens: number;
  readonly budgetTokens: number;
  readonly usageRatio: number;
}

export interface BotPreviewTargetSpec {
  readonly bot: BotConfig;
  readonly chatSystemPrompt: string;
  readonly resolvedModelId: string;
  readonly resolvedModelLabel: string;
  readonly resolvedReasoningEffort?: ReasoningEffort;
  readonly shouldEnableMcp: boolean;
  readonly sequentialOrderIndex: number;
  readonly precedingSequentialBots: ReadonlyArray<{ id: string; name: string }>;
}

export interface BotSendSnapshot {
  readonly botId: string;
  readonly botName: string;
  readonly channelFamily: "http_api" | "direct_cli" | "local_agent_bot";
  readonly provider: string;
  readonly mode: "plan" | "build";
  readonly resolvedModelId: string;
  readonly resolvedModelLabel: string;
  readonly resolvedReasoningEffort?: ReasoningEffort;
  readonly shouldEnableMcp: boolean;
  readonly projectWorkDir: string;
  readonly projectWriteDirs: readonly string[];
  readonly pinnedGitHeadSummary: string | null;
  readonly effectiveProfile?: Readonly<ApiProfile>;
  readonly exclusions: Readonly<TurnBotExclusionState>;
  readonly turns: readonly ApiTurnPayload[];
  readonly includedImages: readonly ApiImageInput[];
  readonly includedAttachmentIds: readonly string[];
  readonly combinedUserTextForLocalBot: string;
  readonly breakdown: Readonly<ContextBreakdown>;
  readonly byteMetrics: Readonly<BotByteMetrics>;
  readonly anchorStatus: AnchorResolutionStatus;
  readonly unverifiedReport?: Readonly<UnverifiedReportDisclosure>;
  readonly memorySelection?: Readonly<ProjectMemorySelectionResult>;
  readonly supersededReportConflicts?: ReadonlyArray<SupersededReportConflict>;
  readonly candidateTraces: readonly ContextCandidateTrace[];
  readonly sourceItems: readonly PreviewSourceItem[];
  readonly requiredRetainedLabels: readonly string[];
  readonly unknownItems: readonly string[];
  readonly pendingSequentialBotNames: readonly string[];
  readonly directHostPreview?: Readonly<{
    baseGuard: string;
    dirNotice: string;
    getStdinPayload: () => string;
  }>;
  readonly approvalFingerprint: string;
}

export interface SendSnapshotBundle {
  readonly bundleId: string;
  readonly createdAt: string;
  readonly shared: SharedPreviewMaterials;
  readonly targetBotIds: readonly string[];
  readonly byBotId: Readonly<Record<string, BotSendSnapshot>>;
}

export function normalizeBotExclusions(raw?: TurnBotExclusionState): TurnBotExclusionState {
  return {
    excludeProjectBg: Boolean(raw?.excludeProjectBg),
    excludeAnchorReport: Boolean(raw?.excludeAnchorReport),
    confirmedRetainReportIds: raw?.confirmedRetainReportIds
      ? Array.from(new Set(raw.confirmedRetainReportIds))
      : [],
    excludeReplyQuote: Boolean(raw?.excludeReplyQuote),
    excludedMessageIds: raw?.excludedMessageIds ? Array.from(new Set(raw.excludedMessageIds)) : [],
    excludedAttachmentIds: raw?.excludedAttachmentIds
      ? Array.from(new Set(raw.excludedAttachmentIds))
      : [],
    excludedSkillNames: raw?.excludedSkillNames ? Array.from(new Set(raw.excludedSkillNames)) : [],
    excludedMemoryIds: raw?.excludedMemoryIds ? Array.from(new Set(raw.excludedMemoryIds)) : [],
    presetMode: raw?.presetMode ?? "default",
  };
}

export function applyTurnExclusionPreset(
  preset: "default" | "only_current" | "exclude_peers",
  shared: SharedPreviewMaterials,
  botId: string,
  current?: TurnBotExclusionState,
): TurnBotExclusionState {
  if (preset === "default") {
    return normalizeBotExclusions({ presetMode: "default" });
  }
  const { anchorIndex } = findActiveContextAnchor(
    shared.history.filter((m) => m.chatId === shared.chatId && !m.deletedAt),
  );
  const scoped = shared.history
    .filter((m) => m.chatId === shared.chatId && !m.deletedAt)
    .slice(anchorIndex + 1);

  if (preset === "only_current") {
    const allHistoryIds = scoped
      .filter((m) => m.kind !== "context_divider" && m.id)
      .map((m) => m.id);
    const explicitSelectedMemSet = new Set(shared.selectedMemoryIds);
    const autoAlwaysMemoryIds = shared.projectMemories
      .filter((m) => m.injectionMode === "always" && !explicitSelectedMemSet.has(m.id))
      .map((m) => m.id);
    return normalizeBotExclusions({
      ...current,
      excludeProjectBg: true,
      excludeAnchorReport: true,
      confirmedRetainReportIds: [],
      excludedMessageIds: allHistoryIds,
      excludedMemoryIds: autoAlwaysMemoryIds,
      presetMode: "only_current",
    });
  }

  // "exclude_peers": exclude all peer AI replies for this target Bot in this turn
  const peerMsgIds = scoped
    .filter((m) => m.kind !== "context_divider" && m.senderType === "bot" && m.botId !== botId && m.id)
    .map((m) => m.id);
  const existingNonPeer = (current?.excludedMessageIds ?? []).filter((id) => !peerMsgIds.includes(id));
  return normalizeBotExclusions({
    ...current,
    excludedMessageIds: [...existingNonPeer, ...peerMsgIds],
    presetMode: "exclude_peers",
  });
}

function makeSnippet(text: string, max = 120): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}

export function buildBotSendSnapshot(
  shared: SharedPreviewMaterials,
  spec: BotPreviewTargetSpec,
  rawExclusions?: TurnBotExclusionState,
): BotSendSnapshot {
  const exclusions = normalizeBotExclusions(rawExclusions);
  const bot = spec.bot;
  const perm = describeChannelPermission(bot);
  const excludedAttSet = new Set(exclusions.excludedAttachmentIds ?? []);
  const excludedSkillSet = new Set(exclusions.excludedSkillNames ?? []);
  const excludedMsgSet = new Set(exclusions.excludedMessageIds ?? []);
  const confirmedReportSet = new Set(exclusions.confirmedRetainReportIds ?? []);

  const includedAttachments = shared.attachments.filter((a) => !excludedAttSet.has(a.id));
  const includedTextBlocks = includedAttachments
    .filter((a) => !a.isImage && a.formattedBlock)
    .map((a) => a.formattedBlock!);
  const includedImages = includedAttachments
    .filter((a) => a.isImage && a.imageInput)
    .map((a) => a.imageInput!);

  const includedActiveSkills = shared.activeSkills.filter((sk) => !excludedSkillSet.has(sk.name));
  const autoSkillsForBot =
    bot.api && !isDirect(bot.api.provider) ? [...shared.autoIndexSkills] : [];
  const skillSection = bot.api
    ? buildSkillSystemSection({
        autoIndexSkills: autoSkillsForBot,
        activeSkills: includedActiveSkills.map((sk) => ({ name: sk.name, content: sk.content })),
      })
    : "";

  const cleanChatPrompt = (spec.chatSystemPrompt || "").trim();
  const combinedSystemPrompt = [cleanChatPrompt, skillSection].filter(Boolean).join("\n\n");

  const includeProjBg =
    shared.projectBgEnabled &&
    Boolean(shared.projectBackground) &&
    !exclusions.excludeProjectBg;
  const effectiveProjectBg = includeProjBg ? shared.projectBackground : "";

  const combinedDraftUserText = [shared.rawUserText, ...includedTextBlocks]
    .filter(Boolean)
    .join("\n\n");

  const effectiveQuote =
    !exclusions.excludeReplyQuote && shared.replyQuote ? shared.replyQuote : undefined;

  const pendingSequentialBotNames =
    shared.dispatchMode === "sequential" &&
    shared.shareGroupContext &&
    !shared.isPrivate &&
    spec.precedingSequentialBots.length > 0
      ? spec.precedingSequentialBots.map((b) => b.name)
      : [];

  // Local agent-bot channel snapshot
  if (!bot.api) {
    const rawBytes =
      utf8Bytes(combinedDraftUserText) +
      utf8Bytes(effectiveQuote?.excerpt || "") +
      includedAttachments.reduce((acc, a) => acc + a.size, 0);
    const wsEnvelope = JSON.stringify({
      chat_id: shared.chatId,
      is_group: !shared.isPrivate,
      text: shared.rawUserText,
      reply_to_text: effectiveQuote?.excerpt,
      attachment_ids: includedAttachments.map((a) => a.id),
    });
    const serializedBytes = utf8Bytes(wsEnvelope);
    const estTokens = estimateTextTokens(combinedDraftUserText);
    const sourceItems: PreviewSourceItem[] = [];
    if (shared.rawUserText) {
      sourceItems.push({
        id: "current_input",
        kind: "current_input",
        label: "current_input",
        required: true,
        canToggle: false,
        included: true,
        statusTag: "included",
        estimatedTokens: estimateTextTokens(shared.rawUserText),
        rawBytes: utf8Bytes(shared.rawUserText),
        snippet: makeSnippet(shared.rawUserText),
        getFullContent: () => shared.rawUserText,
      });
    }
    for (const att of shared.attachments) {
      const inc = !excludedAttSet.has(att.id);
      sourceItems.push({
        id: `att:${att.id}`,
        kind: "attachment",
        label: att.label,
        required: false,
        canToggle: true,
        included: inc,
        statusTag: inc ? "included" : "excluded_temp_turn",
        estimatedTokens: att.textContent ? estimateTextTokens(att.textContent) : 0,
        rawBytes: att.size,
        snippet: att.isImage ? `[Image · ${att.mime}]` : makeSnippet(att.textContent || att.label),
        getFullContent: () => att.textContent ?? `[Binary/Image: ${att.label} (${att.mime}, ${att.size} bytes)]`,
        toggleTarget: { type: "attachment", attachmentId: att.id },
      });
    }
    const fingerprint = computeContentDigest(
      [
        bot.id,
        "local_agent_bot",
        shared.projectWorkDir,
        shared.projectWriteDirs.join(","),
        shared.rawUserDigest,
        effectiveQuote ? shared.replyQuoteDigest : "no_quote",
        includedAttachments.map((a) => a.digest).join(","),
      ].join("\n"),
    );
    const emptyBreakdown: ContextBreakdown = {
      systemTokens: 0,
      projectBgTokens: 0,
      projectMemoryTokens: 0,
      anchorSummaryTokens: 0,
      historyTokens: 0,
      currentInputTokens: estTokens,
      totalTokens: estTokens,
      budgetTokens: Number.POSITIVE_INFINITY,
      usageRatio: serializedBytes / HARD_REQUEST_BODY_BYTES,
      historyMessageCount: 0,
      totalCandidateCount: 0,
      trimmedCount: 0,
      excludedCount: shared.attachments.length - includedAttachments.length,
      compactedPeerCount: 0,
      estimatedBytes: serializedBytes,
      overHardLimit: false,
      suggestReportForNewBot: false,
      hasActiveAnchor: false,
      quoteOnlyActive: false,
    };
    return Object.freeze({
      botId: bot.id,
      botName: bot.name,
      channelFamily: "local_agent_bot",
      provider: bot.engine || "agent-bot",
      mode: shared.projectWriteDirs.length > 0 ? "build" : "plan",
      resolvedModelId: bot.engine || "agent-bot",
      resolvedModelLabel: bot.engine || "agent-bot",
      shouldEnableMcp: false,
      projectWorkDir: shared.projectWorkDir,
      projectWriteDirs: shared.projectWriteDirs,
      pinnedGitHeadSummary: null,
      exclusions: Object.freeze(exclusions),
      turns: Object.freeze([]),
      includedImages: Object.freeze([]),
      includedAttachmentIds: Object.freeze(includedAttachments.map((a) => a.id)),
      combinedUserTextForLocalBot: shared.rawUserText,
      breakdown: Object.freeze(emptyBreakdown),
      byteMetrics: Object.freeze({
        rawTextBytes: rawBytes,
        serializedRequestBytes: serializedBytes,
        hostWrappedInputBytes: serializedBytes,
        hardLimitBytes: HARD_REQUEST_BODY_BYTES,
        overHardLimit: false,
        estimatedTokens: estTokens,
        budgetTokens: Number.POSITIVE_INFINITY,
        usageRatio: serializedBytes / HARD_REQUEST_BODY_BYTES,
      }),
      anchorStatus: "none",
      candidateTraces: Object.freeze([]),
      sourceItems: Object.freeze(sourceItems),
      requiredRetainedLabels: Object.freeze(["current_input"]),
      unknownItems: Object.freeze([msgText("unknownChannelLocalBot")]),
      pendingSequentialBotNames: Object.freeze(pendingSequentialBotNames),
      approvalFingerprint: fingerprint,
    });
  }

  // Resolve MEM-01..03 Project Memory injection, R-03 exact-duplicate dedup, and R-12 superseded report conflicts
  const excludedMemSet = new Set(exclusions.excludedMemoryIds ?? []);
  const presetBudgetMax = CONTEXT_BUDGET_PRESETS[shared.budgetPreset || "standard"].maxTokens;
  const reservedBaseTokens =
    estimateTextTokens(combinedSystemPrompt) +
    (effectiveProjectBg ? estimateTextTokens(msgText("projectBackground", effectiveProjectBg)) : 0) +
    estimateTextTokens(combinedDraftUserText) +
    12;
  const availableMemoryBudgetTokens = Number.isFinite(presetBudgetMax)
    ? Math.max(0, presetBudgetMax - reservedBaseTokens)
    : Number.POSITIVE_INFINITY;

  const memorySelection = resolveProjectMemorySelection({
    items: shared.projectMemories,
    projectId: shared.projectId,
    botId: bot.id,
    isPrivate: shared.isPrivate,
    isTopicChat: shared.isTopicChat,
    shareGroupContext: shared.shareGroupContext,
    explicitMemoryIds: shared.selectedMemoryIds,
    tempExcludedMemoryIds: excludedMemSet,
    includeProjectBg: includeProjBg,
    projectBackground: shared.projectBackground,
    availableBudgetTokens: availableMemoryBudgetTokens,
    deletedTombstones: shared.deletedMemoryTombstones,
  });

  const scopedForAnchorPre = shared.history.filter(
    (m) => m.chatId === shared.chatId && !m.deletedAt,
  );
  const { anchorMessage: preAnchorMsg } = findActiveContextAnchor(scopedForAnchorPre);
  const anchorSupersededConflicts = detectSupersededMemoriesInReport(
    preAnchorMsg,
    shared.projectMemories,
    shared.projectId,
  );
  const quotedTargetMsg = effectiveQuote?.messageId
    ? scopedForAnchorPre.find((m) => m.id === effectiveQuote.messageId)
    : undefined;
  const quotedSupersededConflicts = detectSupersededMemoriesInReport(
    quotedTargetMsg,
    shared.projectMemories,
    shared.projectId,
  );
  const allSupersededConflicts = [
    ...anchorSupersededConflicts,
    ...quotedSupersededConflicts.filter(
      (qc) => !anchorSupersededConflicts.some((ac) => ac.superseded.id === qc.superseded.id),
    ),
  ];

  // HTTP API or Direct CLI channel snapshot
  const plan = buildContextPlan(shared.history, bot.id, shared.chatId, {
    systemPrompt: combinedSystemPrompt || undefined,
    projectBackground: effectiveProjectBg || undefined,
    projectMemorySection: memorySelection.formattedSection || undefined,
    anchorHasSupersededMemoryConflict: anchorSupersededConflicts.length > 0,
    latestImages: includedImages.length > 0 ? includedImages : undefined,
    shareGroupContext: shared.shareGroupContext,
    isPrivate: shared.isPrivate,
    peerPolicy: shared.peerPolicy,
    budgetPreset: shared.budgetPreset,
    draftMessage: {
      text: combinedDraftUserText,
      replyTo: effectiveQuote,
      images: includedImages.length > 0 ? includedImages : undefined,
      apiRecipients: [bot.id],
    },
    tempExcludedMessageIds: excludedMsgSet,
    excludeAnchorReport: exclusions.excludeAnchorReport,
    confirmedRetainReportIds: confirmedReportSet,
    excludeReplyQuote: exclusions.excludeReplyQuote,
    trackSourceTrace: true,
  });

  const isDirectCli = isDirect(bot.api.provider);
  const directMode: "plan" | "build" = bot.api.directMode === "build" ? "build" : "plan";
  const pinnedGitSummary =
    isDirectCli && shared.projectWorkDir
      ? shared.readonlyGitHeadSummary
      : null;

  const directHost = isDirectCli
    ? buildDirectHostPromptPreview({
        provider: bot.api.provider,
        directMode,
        turns: plan.turns,
        boundWorkDir: shared.projectWorkDir || undefined,
        readonlyGitHeadSummary: pinnedGitSummary ?? "",
      })
    : undefined;

  const rawTextBytes = plan.turns.reduce((sum, t) => sum + utf8Bytes(t.content), 0);
  const serializedTurnsJson = JSON.stringify(
    plan.turns.map((t) => ({
      role: t.role,
      content: t.content,
      ...(t.images && t.images.length > 0 ? { images: t.images.map((im) => ({ mime: im.mime, name: im.name })) } : {}),
    })),
  );
  const serializedRequestBytes =
    includedImages.length > 0
      ? utf8Bytes(serializedTurnsJson)
      : utf8Bytes(JSON.stringify(plan.turns));
  const hostWrappedInputBytes = directHost
    ? utf8Bytes(directHost.stdinPayload)
    : serializedRequestBytes;
  const overHardLimit =
    includedImages.length === 0 && serializedRequestBytes > HARD_REQUEST_BODY_BYTES;

  // Build structured source items referencing shared immutable buffers lazily
  const sourceItems: PreviewSourceItem[] = [];
  const requiredRetainedLabels: string[] = [];

  if (directHost) {
    const hostHeader = `${directHost.baseGuard}${directHost.dirNotice}`;
    sourceItems.push({
      id: "cli_host_prompt",
      kind: "cli_host_prompt",
      label: `${directProviderLabel(bot.api.provider)} CLI (${directMode})`,
      required: true,
      canToggle: false,
      included: true,
      statusTag: "required_host",
      estimatedTokens: estimateTextTokens(hostHeader),
      rawBytes: utf8Bytes(hostHeader),
      snippet: makeSnippet(hostHeader, 140),
      getFullContent: () => hostHeader,
    });
    requiredRetainedLabels.push(`${directProviderLabel(bot.api.provider)} CLI (${directMode})`);
  }

  if (cleanChatPrompt) {
    sourceItems.push({
      id: "system_prompt",
      kind: "system_prompt",
      label: "System Prompt",
      required: true,
      canToggle: false,
      included: true,
      statusTag: "required_system",
      estimatedTokens: estimateTextTokens(cleanChatPrompt),
      rawBytes: utf8Bytes(cleanChatPrompt),
      snippet: makeSnippet(cleanChatPrompt),
      getFullContent: () => cleanChatPrompt,
    });
    requiredRetainedLabels.push("System Prompt");
  }

  if (autoSkillsForBot.length > 0) {
    const idxSection = buildSkillSystemSection({
      autoIndexSkills: autoSkillsForBot,
      activeSkills: [],
    });
    if (idxSection) {
      sourceItems.push({
        id: "skill_index",
        kind: "skill_index",
        label: `Skill Index (${autoSkillsForBot.length})`,
        required: true,
        canToggle: false,
        included: true,
        statusTag: "included",
        estimatedTokens: estimateTextTokens(idxSection),
        rawBytes: utf8Bytes(idxSection),
        snippet: autoSkillsForBot.map((s) => s.name).join(", "),
        getFullContent: () => idxSection,
      });
      requiredRetainedLabels.push(`Skill Index (${autoSkillsForBot.length})`);
    }
  }

  for (const sk of shared.activeSkills) {
    const inc = !excludedSkillSet.has(sk.name);
    if (inc) requiredRetainedLabels.push(`Skill: ${sk.name}`);
    sourceItems.push({
      id: `skill:${sk.name}`,
      kind: "active_skill",
      label: `Skill: ${sk.name}`,
      required: false,
      canToggle: true,
      included: inc,
      statusTag: inc ? "included" : "excluded_temp_turn",
      estimatedTokens: estimateTextTokens(sk.content),
      rawBytes: utf8Bytes(sk.content),
      snippet: makeSnippet(sk.content),
      getFullContent: () => sk.content,
      toggleTarget: { type: "skill", skillName: sk.name },
    });
  }

  if (shared.projectBgEnabled && shared.projectBackground) {
    const hasExactMemDup = memorySelection.entries.some((e) => e.dualSourceWithProjectBg);
    sourceItems.push({
      id: "project_bg",
      kind: "project_bg",
      label: "Project Background",
      required: false,
      canToggle: true,
      included: includeProjBg,
      statusTag: includeProjBg ? "included" : "excluded_temp_turn",
      estimatedTokens: estimateTextTokens(shared.projectBackground),
      rawBytes: utf8Bytes(shared.projectBackground),
      snippet: makeSnippet(shared.projectBackground),
      dualSourceWithProjectBg: hasExactMemDup,
      getFullContent: () => shared.projectBackground,
      toggleTarget: { type: "project_bg" },
    });
  }

  for (const memEntry of memorySelection.entries) {
    const memInc =
      memEntry.status === "included_explicit" || memEntry.status === "included_always";
    if (memEntry.isExplicit && memInc) {
      requiredRetainedLabels.push(`Memory: ${memEntry.item.title}`);
    }
    sourceItems.push({
      id: `mem:${memEntry.item.id}`,
      kind: "project_memory",
      label: memEntry.item.title,
      required: false,
      canToggle: memEntry.status !== "trimmed_budget_tokens",
      included: memInc,
      statusTag: memEntry.status,
      estimatedTokens: memEntry.estimatedTokens,
      rawBytes: utf8Bytes(memEntry.formattedLine),
      snippet: makeSnippet(memEntry.item.content),
      dualSourceWithProjectBg: memEntry.dualSourceWithProjectBg,
      getFullContent: () => memEntry.formattedLine,
      toggleTarget: { type: "memory", memoryId: memEntry.item.id },
    });
  }

  const scopedForAnchor = shared.history.filter((m) => m.chatId === shared.chatId && !m.deletedAt);
  const { anchorMessage, anchorSummary: rawAnchorText } = findActiveContextAnchor(scopedForAnchor);
  if (anchorMessage && rawAnchorText) {
    const st = plan.anchorStatus || "none";
    const inc = st === "included" || st === "retained_unverified_report";
    sourceItems.push({
      id: `anchor:${anchorMessage.id}`,
      kind: "anchor_report",
      label: anchorMessage.text || "Context Anchor Report",
      required: false,
      canToggle: st !== "excluded_tainted_source" && st !== "blocked_unverified_report",
      included: inc,
      statusTag: st,
      estimatedTokens: estimateTextTokens(rawAnchorText),
      rawBytes: utf8Bytes(rawAnchorText),
      snippet: makeSnippet(rawAnchorText),
      getFullContent: () => rawAnchorText,
      toggleTarget: { type: "anchor_report" },
    });
  }

  const msgLookup = new Map<string, ChatMessage>();
  for (const m of scopedForAnchor) {
    if (m.id) msgLookup.set(m.id, m);
  }
  for (const trace of plan.candidateTraces ?? []) {
    const rawMsg = msgLookup.get(trace.messageId);
    const inc =
      trace.status === "included_full" ||
      trace.status === "included_compacted" ||
      trace.status === "current_turn";
    sourceItems.push({
      id: `msg:${trace.messageId}`,
      kind: "history_turn",
      label: trace.senderName || trace.senderType,
      required: false,
      canToggle: trace.status !== "excluded_persistent" && trace.status !== "excluded_share_scope",
      included: inc,
      statusTag: trace.status,
      estimatedTokens: trace.estimatedTokens,
      rawBytes: trace.estimatedBytes,
      snippet: trace.snippet,
      getFullContent: () => rawMsg?.text || trace.snippet,
      toggleTarget: { type: "message", messageId: trace.messageId },
    });
  }

  for (const pName of pendingSequentialBotNames) {
    sourceItems.push({
      id: `pending_seq:${pName}`,
      kind: "pending_sequential",
      label: pName,
      required: false,
      canToggle: false,
      included: false,
      statusTag: "pending_generation",
      estimatedTokens: 0,
      rawBytes: 0,
      snippet: pName,
      getFullContent: () => pName,
    });
  }

  if (shared.replyQuote) {
    const quoteInc =
      !exclusions.excludeReplyQuote &&
      !(shared.replyQuote.messageId && excludedMsgSet.has(shared.replyQuote.messageId));
    const quoteText = shared.replyQuote.selectedText || shared.replyQuote.excerpt || "";
    if (quoteInc) requiredRetainedLabels.push(`Quote: ${shared.replyQuote.senderName}`);
    sourceItems.push({
      id: "selection_quote",
      kind: "selection_quote",
      label: shared.replyQuote.senderName,
      required: false,
      canToggle: true,
      included: quoteInc,
      statusTag: quoteInc ? "included" : "excluded_temp_turn",
      estimatedTokens: estimateTextTokens(quoteText),
      rawBytes: utf8Bytes(quoteText),
      snippet: makeSnippet(quoteText),
      getFullContent: () => quoteText,
      toggleTarget: { type: "reply_quote" },
    });
  }

  if (shared.rawUserText) {
    requiredRetainedLabels.push("Current Input");
    sourceItems.push({
      id: "current_input",
      kind: "current_input",
      label: "Current Input",
      required: true,
      canToggle: false,
      included: true,
      statusTag: "included",
      estimatedTokens: estimateTextTokens(shared.rawUserText),
      rawBytes: utf8Bytes(shared.rawUserText),
      snippet: makeSnippet(shared.rawUserText),
      getFullContent: () => shared.rawUserText,
    });
  }

  for (const att of shared.attachments) {
    const inc = !excludedAttSet.has(att.id);
    if (inc) requiredRetainedLabels.push(att.label);
    sourceItems.push({
      id: `att:${att.id}`,
      kind: "attachment",
      label: att.label,
      required: false,
      canToggle: true,
      included: inc,
      statusTag: inc ? "included" : "excluded_temp_turn",
      estimatedTokens: att.formattedBlock ? estimateTextTokens(att.formattedBlock) : 0,
      rawBytes: att.formattedBlock ? utf8Bytes(att.formattedBlock) : att.size,
      snippet: att.isImage ? `[Image · ${att.mime}]` : makeSnippet(att.textContent || att.label),
      getFullContent: () =>
        att.formattedBlock ??
        att.textContent ??
        `[Image: ${att.label} (${att.mime}, ${att.size} bytes)]`,
      toggleTarget: { type: "attachment", attachmentId: att.id },
    });
  }

  const unverifiedMsg = plan.unverifiedReportMessage;
  const unverifiedDisclosure: UnverifiedReportDisclosure | undefined = unverifiedMsg
    ? Object.freeze({
        reportId: unverifiedMsg.id,
        title: unverifiedMsg.text || "Report",
        edited: Boolean(unverifiedMsg.summaryEdited),
        hasSourceMap: Array.isArray(unverifiedMsg.summarySourceIds),
        retainedForThisBot: confirmedReportSet.has(unverifiedMsg.id),
        getFullSummary: () => unverifiedMsg.summary || "",
      })
    : undefined;

  const effectiveProfile: ApiProfile = Object.freeze({
    ...bot.api,
    model: spec.resolvedModelId,
    reasoningEffort: spec.resolvedReasoningEffort,
  });

  const unknownItems = isDirectCli
    ? [msgText("unknownChannelDirectCli")]
    : [msgText("unknownChannelHttpApi")];

  const channelFamily: "http_api" | "direct_cli" = isDirectCli ? "direct_cli" : "http_api";
  const resolvedMode: "plan" | "build" =
    perm.requestedMode === "writable" && directMode === "build" ? "build" : "plan";

  const fingerprint = computeContentDigest(
    [
      bot.id,
      channelFamily,
      bot.api.provider,
      directMode,
      spec.resolvedModelId,
      spec.resolvedReasoningEffort || "",
      spec.shouldEnableMcp ? "mcp:1" : "mcp:0",
      shared.projectWorkDir,
      shared.projectWriteDirs.join(","),
      pinnedGitSummary != null ? computeContentDigest(pinnedGitSummary) : "no_git_head",
      computeContentDigest(serializedTurnsJson),
      includedImages.map((im) => computeContentDigest(`${im.mime}|${im.dataBase64}`)).join(","),
      includedActiveSkills.map((sk) => sk.digest).join(","),
      includedAttachments.map((a) => a.digest).join(","),
    ].join("\n"),
  );

  return Object.freeze({
    botId: bot.id,
    botName: bot.name,
    channelFamily,
    provider: bot.api.provider,
    mode: resolvedMode,
    resolvedModelId: spec.resolvedModelId,
    resolvedModelLabel: spec.resolvedModelLabel,
    resolvedReasoningEffort: spec.resolvedReasoningEffort,
    shouldEnableMcp: spec.shouldEnableMcp,
    projectWorkDir: shared.projectWorkDir,
    projectWriteDirs: shared.projectWriteDirs,
    pinnedGitHeadSummary: pinnedGitSummary,
    effectiveProfile,
    exclusions: Object.freeze(exclusions),
    turns: Object.freeze(plan.turns.map((t) => Object.freeze({ ...t }))),
    includedImages: Object.freeze(includedImages),
    includedAttachmentIds: Object.freeze(includedAttachments.map((a) => a.id)),
    combinedUserTextForLocalBot: combinedDraftUserText,
    breakdown: Object.freeze({ ...plan.breakdown, overHardLimit }),
    byteMetrics: Object.freeze({
      rawTextBytes,
      serializedRequestBytes,
      hostWrappedInputBytes,
      hardLimitBytes: HARD_REQUEST_BODY_BYTES,
      overHardLimit,
      estimatedTokens: plan.breakdown.totalTokens,
      budgetTokens: plan.breakdown.budgetTokens,
      usageRatio: plan.breakdown.usageRatio,
    }),
    anchorStatus: plan.anchorStatus || "none",
    unverifiedReport: unverifiedDisclosure,
    memorySelection: Object.freeze(memorySelection),
    supersededReportConflicts: Object.freeze(allSupersededConflicts),
    candidateTraces: Object.freeze([...(plan.candidateTraces ?? [])]),
    sourceItems: Object.freeze(sourceItems),
    requiredRetainedLabels: Object.freeze(requiredRetainedLabels),
    unknownItems: Object.freeze(unknownItems),
    pendingSequentialBotNames: Object.freeze(pendingSequentialBotNames),
    directHostPreview: directHost
      ? Object.freeze({
          baseGuard: directHost.baseGuard,
          dirNotice: directHost.dirNotice,
          getStdinPayload: () => directHost.stdinPayload,
        })
      : undefined,
    approvalFingerprint: fingerprint,
  });
}

export function buildSendSnapshotBundle(params: {
  bundleId: string;
  shared: SharedPreviewMaterials;
  targets: readonly BotPreviewTargetSpec[];
  exclusionsByBotId?: Readonly<Record<string, TurnBotExclusionState>>;
}): SendSnapshotBundle {
  const byBotId: Record<string, BotSendSnapshot> = {};
  const targetBotIds: string[] = [];
  for (const spec of params.targets) {
    targetBotIds.push(spec.bot.id);
    byBotId[spec.bot.id] = buildBotSendSnapshot(
      params.shared,
      spec,
      params.exclusionsByBotId?.[spec.bot.id],
    );
  }
  return Object.freeze({
    bundleId: params.bundleId,
    createdAt: new Date().toISOString(),
    shared: params.shared,
    targetBotIds: Object.freeze(targetBotIds),
    byBotId: Object.freeze(byBotId),
  });
}

export type SnapshotDriftReason =
  | "history_changed"
  | "attachment_changed"
  | "project_file_changed"
  | "skill_changed"
  | "memory_changed"
  | "git_summary_changed"
  | "target_or_config_changed"
  | "payload_changed";

export interface StaleBotDriftDetail {
  botId: string;
  botName: string;
  reasons: SnapshotDriftReason[];
}

export interface SnapshotFreshnessResult {
  fresh: boolean;
  staleBots: StaleBotDriftDetail[];
}

/**
 * P-13 / R-05 / R-31: Compares an approved immutable SendSnapshotBundle against a live probe
 * right before dispatch. Any drift in history, same-name attachments, @project files, active Skills,
 * Git summary, or Bot/channel/permission configuration invalidates affected target approvals.
 */
export function verifySnapshotBundleFreshness(
  approved: SendSnapshotBundle,
  live: SendSnapshotBundle,
): SnapshotFreshnessResult {
  const staleBots: StaleBotDriftDetail[] = [];

  const historyChanged = approved.shared.historyDigest !== live.shared.historyDigest;
  const memoryChanged =
    approved.shared.projectMemoriesDigest !== live.shared.projectMemoriesDigest;
  const gitSummaryChanged =
    approved.shared.readonlyGitHeadDigest !== live.shared.readonlyGitHeadDigest;

  const approvedAttById = new Map(approved.shared.attachments.map((a) => [a.id, a]));
  const liveAttById = new Map(live.shared.attachments.map((a) => [a.id, a]));
  const approvedSkillByName = new Map(approved.shared.activeSkills.map((s) => [s.name, s]));
  const liveSkillByName = new Map(live.shared.activeSkills.map((s) => [s.name, s]));

  const allBotIds = Array.from(new Set([...approved.targetBotIds, ...live.targetBotIds]));
  for (const botId of allBotIds) {
    const prevSnap = approved.byBotId[botId];
    const nextSnap = live.byBotId[botId];
    if (!prevSnap || !nextSnap) {
      staleBots.push({
        botId,
        botName: prevSnap?.botName || nextSnap?.botName || botId,
        reasons: ["target_or_config_changed"],
      });
      continue;
    }
    if (prevSnap.approvalFingerprint === nextSnap.approvalFingerprint && !historyChanged) {
      continue;
    }

    const reasons: SnapshotDriftReason[] = [];
    if (historyChanged) {
      reasons.push("history_changed");
    }
    if (memoryChanged && prevSnap.approvalFingerprint !== nextSnap.approvalFingerprint) {
      reasons.push("memory_changed");
    }

    // Check included attachments & project files for this Bot
    const relevantAttIds = new Set([
      ...prevSnap.includedAttachmentIds,
      ...nextSnap.includedAttachmentIds,
    ]);
    for (const attId of relevantAttIds) {
      const aPrev = approvedAttById.get(attId);
      const aNext = liveAttById.get(attId);
      if (!aPrev || !aNext || aPrev.digest !== aNext.digest) {
        const src = aPrev?.source || aNext?.source;
        const r: SnapshotDriftReason =
          src === "project_file" ? "project_file_changed" : "attachment_changed";
        if (!reasons.includes(r)) reasons.push(r);
      }
    }

    // Check included skills for this Bot
    const prevExclSkills = new Set(prevSnap.exclusions.excludedSkillNames ?? []);
    const nextExclSkills = new Set(nextSnap.exclusions.excludedSkillNames ?? []);
    const skillNames = new Set([
      ...approved.shared.activeSkills.filter((s) => !prevExclSkills.has(s.name)).map((s) => s.name),
      ...live.shared.activeSkills.filter((s) => !nextExclSkills.has(s.name)).map((s) => s.name),
    ]);
    for (const sName of skillNames) {
      const sPrev = approvedSkillByName.get(sName);
      const sNext = liveSkillByName.get(sName);
      if (!sPrev || !sNext || sPrev.digest !== sNext.digest) {
        if (!reasons.includes("skill_changed")) reasons.push("skill_changed");
      }
    }

    if (
      gitSummaryChanged &&
      (prevSnap.pinnedGitHeadSummary !== null || nextSnap.pinnedGitHeadSummary !== null)
    ) {
      reasons.push("git_summary_changed");
    }

    if (
      prevSnap.provider !== nextSnap.provider ||
      prevSnap.mode !== nextSnap.mode ||
      prevSnap.resolvedModelId !== nextSnap.resolvedModelId ||
      prevSnap.resolvedReasoningEffort !== nextSnap.resolvedReasoningEffort ||
      prevSnap.shouldEnableMcp !== nextSnap.shouldEnableMcp ||
      prevSnap.projectWorkDir !== nextSnap.projectWorkDir ||
      prevSnap.projectWriteDirs.join(",") !== nextSnap.projectWriteDirs.join(",")
    ) {
      reasons.push("target_or_config_changed");
    }

    if (reasons.length === 0 && prevSnap.approvalFingerprint !== nextSnap.approvalFingerprint) {
      reasons.push("payload_changed");
    }

    if (reasons.length > 0) {
      staleBots.push({
        botId,
        botName: nextSnap.botName,
        reasons,
      });
    }
  }

  return {
    fresh: staleBots.length === 0,
    staleBots,
  };
}

export interface SingleUseSnapshotApproval {
  readonly approvalId: string;
  readonly isConsumed: () => boolean;
  readonly isDisposed: () => boolean;
  readonly peekBundle: () => SendSnapshotBundle | null;
  /** Atomically consumes the approval once after verifying live freshness (P-13 / R-31). */
  readonly verifyAndConsume: (
    liveBundle: SendSnapshotBundle,
  ) =>
    | { ok: true; bundle: SendSnapshotBundle }
    | { ok: false; reason: "already_consumed" | "disposed" | "stale"; staleBots?: StaleBotDriftDetail[] };
  /** Releases temporary references to large shared materials (R-30). */
  readonly dispose: () => void;
}

export function createSingleUseSnapshotApproval(
  initialBundle: SendSnapshotBundle,
): SingleUseSnapshotApproval {
  let heldBundle: SendSnapshotBundle | null = initialBundle;
  let consumed = false;
  let disposed = false;

  return {
    approvalId: initialBundle.bundleId,
    isConsumed: () => consumed,
    isDisposed: () => disposed,
    peekBundle: () => (disposed ? null : heldBundle),
    verifyAndConsume(liveBundle: SendSnapshotBundle) {
      if (disposed || !heldBundle) {
        return { ok: false, reason: "disposed" };
      }
      if (consumed) {
        return { ok: false, reason: "already_consumed" };
      }
      const check = verifySnapshotBundleFreshness(heldBundle, liveBundle);
      if (!check.fresh) {
        disposed = true;
        heldBundle = null;
        return { ok: false, reason: "stale", staleBots: check.staleBots };
      }
      consumed = true;
      const out = heldBundle;
      heldBundle = null;
      return { ok: true, bundle: out };
    },
    dispose() {
      disposed = true;
      heldBundle = null;
    },
  };
}

function scrubClipboardSecrets(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/(Authorization\s*:\s*Bearer\s+)[^\s"'`]+/gi, "$1[REDACTED]")
    .replace(/\b(sk-[A-Za-z0-9]{16,})\b/g, "sk-****[REDACTED]")
    .replace(/\b(ghp_[A-Za-z0-9]{20,})\b/g, "ghp_****[REDACTED]")
    .replace(/\b(AIza[A-Za-z0-9_-]{20,})\b/g, "AIza****[REDACTED]")
    .replace(/\b(DESKTOP_TOKEN\s*=\s*)[^\s"'`]+/gi, "$1[REDACTED]")
    .replace(
      /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]",
    );
}

/**
 * UX-12: Formats ONLY the visible, included, verifiable text payload for a single Bot
 * for explicit clipboard copy (never copies excluded items, secrets, binary/image bytes, or unknown external items).
 */
export function formatBotSnapshotForClipboard(snapshot: BotSendSnapshot): string {
  const sections: string[] = [
    `# Moonstone Send Payload · ${snapshot.botName} (${snapshot.provider} / ${snapshot.mode} / ${snapshot.resolvedModelLabel})`,
  ];
  for (const item of snapshot.sourceItems) {
    if (!item.included) continue;
    if (item.kind === "attachment" && item.snippet.startsWith("[Image ·")) {
      sections.push(`## [Attachment Meta] ${item.label}\n${item.snippet} (binary omitted)`);
      continue;
    }
    sections.push(`## [${item.kind}] ${item.label}\n${scrubClipboardSecrets(item.getFullContent())}`);
  }
  return sections.join("\n\n");
}
