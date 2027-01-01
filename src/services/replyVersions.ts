import type { ChatMessage, ReplyVersion, TurnAdoptionRecord } from "../types/workbench.ts";

export interface VersionMatchResult {
  matched: boolean;
  versionId: string;
  versionIndex: number;
  isHistorical: boolean;
}

export interface TurnAdoptionResolution {
  turnKey: string;
  status: "none" | "adopted" | "undone" | "waiting_sync" | "deleted";
  record: TurnAdoptionRecord | null;
  adoptedMessageId: string | null;
  adoptedVersionId: string | null;
  autoExcludedIds: string[];
}

export interface UndoAdoptionPreviewItem {
  messageId: string;
  senderName: string;
  willRestore: boolean;
  keptExcludedManually: boolean;
}

export type KnownPeerReviewIdLookup =
  | ReadonlySet<string>
  | Readonly<Record<string, unknown>>
  | null
  | undefined;

export interface ReconcileTurnAdoptionsOptions {
  knownPeerReviewIds?: KnownPeerReviewIdLookup;
  priorTurnAdoptions?: Record<string, TurnAdoptionRecord> | undefined;
}

const PEER_REVIEW_SENDER_PREFIX_RE =
  /^(?:🎭\s*)?(?:匿名交叉评审|Anonymous Review|Anonymous Cross-Review)(?:\s*·|$)/iu;
const PEER_REVIEW_CARD_HEADING_RE =
  /^##\s*🎭\s*(?:Anonymous Cross-Review\b|匿名交叉评审)/u;

/**
 * Identifies an Anonymous Cross-Review card deterministically via `peerReviewsByMessageId`
 * or intrinsic card markers (`🎭` avatar, review badge sender prefix, or card heading),
 * even if cross-device bot-handle alignment previously overwrote `senderAvatar` / `senderName`.
 */
export function isPeerReviewCardMessage(
  msg:
    | (Pick<ChatMessage, "id"> &
        Partial<Pick<ChatMessage, "senderType" | "senderAvatar" | "senderName" | "text">>)
    | null
    | undefined,
  knownPeerReviewIds?: KnownPeerReviewIdLookup,
): boolean {
  if (!msg) return false;
  if (knownPeerReviewIds && msg.id) {
    if (knownPeerReviewIds instanceof Set) {
      if ((knownPeerReviewIds as ReadonlySet<string>).has(msg.id)) return true;
    } else if (
      Object.prototype.hasOwnProperty.call(knownPeerReviewIds, msg.id) &&
      Boolean((knownPeerReviewIds as Readonly<Record<string, unknown>>)[msg.id])
    ) {
      return true;
    }
  }
  if (msg.senderAvatar === "🎭") return true;
  if (
    typeof msg.senderName === "string" &&
    PEER_REVIEW_SENDER_PREFIX_RE.test(msg.senderName.trim())
  ) {
    return true;
  }
  if (
    (!msg.senderType || msg.senderType === "bot") &&
    typeof msg.text === "string" &&
    PEER_REVIEW_CARD_HEADING_RE.test(msg.text.trimStart())
  ) {
    return true;
  }
  return false;
}

/** Stable initial version ID for legacy single-version messages (P-07). */
export function legacyVersionIdForMessage(msgId: string): string {
  return `v1:${msgId}`;
}

/** Compare two (updatedAt, opId) tuples deterministically for P-01 conflict resolution. */
export function compareOpOrder(
  a: { updatedAt?: string; opId?: string },
  b: { updatedAt?: string; opId?: string },
): number {
  const atA = a.updatedAt || "";
  const atB = b.updatedAt || "";
  if (atA !== atB) return atA < atB ? -1 : 1;
  const idA = a.opId || "";
  const idB = b.opId || "";
  if (idA !== idB) return idA < idB ? -1 : 1;
  return 0;
}

/**
 * Returns the normalized version chain for a bot message.
 * Legacy messages without `replyVersions` yield a single deterministic version (`v1:<msg.id>`),
 * ensuring repeated loads never synthesize duplicate versions (P-07 / P-08).
 */
export function getMessageVersions(msg: ChatMessage): ReplyVersion[] {
  if (Array.isArray(msg.replyVersions) && msg.replyVersions.length > 0) {
    const seen = new Set<string>();
    const out: ReplyVersion[] = [];
    for (const v of msg.replyVersions) {
      if (!v || !v.versionId || seen.has(v.versionId)) continue;
      seen.add(v.versionId);
      out.push(v);
    }
    if (out.length > 0) return out;
  }
  return [
    {
      versionId: msg.activeVersionId || legacyVersionIdForMessage(msg.id),
      botId: msg.botId,
      botHandle: msg.botHandle,
      senderName: msg.senderName,
      senderAvatar: msg.senderAvatar,
      senderColor: msg.senderColor,
      text: msg.text,
      reasoning: msg.reasoning,
      usage: msg.usage,
      durationMs: msg.durationMs,
      modelName: msg.modelName,
      buildDiffSummary: msg.buildDiffSummary,
      createdAt: msg.createdAt,
    },
  ];
}

export function getActiveVersion(msg: ChatMessage): ReplyVersion {
  const versions = getMessageVersions(msg);
  if (msg.activeVersionId) {
    const found = versions.find((v) => v.versionId === msg.activeVersionId);
    if (found) return found;
  }
  return versions[versions.length - 1];
}

export function getViewingVersion(
  msg: ChatMessage,
  viewingVersionId?: string | null,
): { version: ReplyVersion; index: number; total: number; isActive: boolean } {
  const versions = getMessageVersions(msg);
  const active = getActiveVersion(msg);
  const targetId = viewingVersionId || active.versionId;
  const foundIdx = versions.findIndex((v) => v.versionId === targetId);
  const index = foundIdx >= 0 ? foundIdx : Math.max(0, versions.findIndex((v) => v.versionId === active.versionId));
  const version = versions[index] || active;
  return {
    version,
    index,
    total: versions.length,
    isActive: version.versionId === active.versionId,
  };
}

/** Syncs top-level ChatMessage display/context fields to match the active version. */
export function projectActiveVersionToMessage(msg: ChatMessage): ChatMessage {
  const versions = getMessageVersions(msg);
  const active = getActiveVersion({ ...msg, replyVersions: versions });
  return {
    ...msg,
    replyVersions: versions,
    activeVersionId: active.versionId,
    botId: active.botId ?? msg.botId,
    botHandle: active.botHandle ?? msg.botHandle,
    senderName: active.senderName,
    senderAvatar: active.senderAvatar ?? msg.senderAvatar,
    senderColor: active.senderColor ?? msg.senderColor,
    text: active.text,
    reasoning: active.reasoning,
    usage: active.usage,
    durationMs: active.durationMs,
    modelName: active.modelName,
    buildDiffSummary: active.buildDiffSummary,
  };
}

/**
 * Appends a regenerated reply version to an existing bot message (UX-05).
 * When `preserveActiveBecauseAdopted` is true, the new version is appended to history
 * without replacing `activeVersionId` so the adopted answer stays active.
 */
export function appendReplyVersion(
  msg: ChatMessage,
  nextVersion: ReplyVersion,
  opts?: {
    preserveActiveBecauseAdopted?: boolean;
    updatedAt?: string;
    opId?: string;
  },
): { updated: ChatMessage; appendedVersion: ReplyVersion } {
  const existing = getMessageVersions(msg);
  const already = existing.find((v) => v.versionId === nextVersion.versionId);
  const merged = already ? existing : [...existing, nextVersion];
  const currentActive = getActiveVersion({ ...msg, replyVersions: existing });
  const keepCurrent = Boolean(opts?.preserveActiveBecauseAdopted);
  const nextActiveId = keepCurrent ? currentActive.versionId : nextVersion.versionId;
  const now = opts?.updatedAt || nextVersion.createdAt;
  const base: ChatMessage = {
    ...msg,
    replyVersions: merged,
    activeVersionId: nextActiveId,
    updatedAt: now,
    ...(keepCurrent
      ? {}
      : {
          activeVersionUpdatedAt: now,
          activeVersionOpId: opts?.opId || nextVersion.versionId,
        }),
  };
  return {
    updated: projectActiveVersionToMessage(base),
    appendedVersion: already || nextVersion,
  };
}

export function setActiveReplyVersion(
  msg: ChatMessage,
  versionId: string,
  meta?: { updatedAt?: string; opId?: string },
): ChatMessage | null {
  const versions = getMessageVersions(msg);
  if (!versions.some((v) => v.versionId === versionId)) return null;
  const now = meta?.updatedAt || new Date().toISOString();
  return projectActiveVersionToMessage({
    ...msg,
    replyVersions: versions,
    activeVersionId: versionId,
    activeVersionUpdatedAt: now,
    activeVersionOpId: meta?.opId || `ver:${versionId}`,
    updatedAt: now,
  });
}

/**
 * Computes a deterministic, deduplicated union of two version chains from concurrent offline edits (R-13 / P-08).
 * Preserves all unique versions from both sides without duplicating identical versionIds.
 */
export function mergeReplyVersionsUnion(
  localMsg: ChatMessage,
  remoteMsg: ChatMessage,
): ChatMessage {
  const localVersions = getMessageVersions(localMsg);
  const remoteVersions = getMessageVersions(remoteMsg);
  const byId = new Map<string, ReplyVersion>();

  for (const v of localVersions) {
    byId.set(v.versionId, v);
  }
  for (const v of remoteVersions) {
    if (!byId.has(v.versionId)) {
      byId.set(v.versionId, v);
    }
  }

  const unionVersions = Array.from(byId.values()).sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.versionId < b.versionId ? -1 : a.versionId > b.versionId ? 1 : 0;
  });

  // Determine winning activeVersionId by (activeVersionUpdatedAt, activeVersionOpId)
  const localOrder = {
    updatedAt: localMsg.activeVersionUpdatedAt || localMsg.updatedAt || localMsg.createdAt,
    opId: localMsg.activeVersionOpId || localMsg.activeVersionId || "",
  };
  const remoteOrder = {
    updatedAt: remoteMsg.activeVersionUpdatedAt || remoteMsg.updatedAt || remoteMsg.createdAt,
    opId: remoteMsg.activeVersionOpId || remoteMsg.activeVersionId || "",
  };
  const remoteWinsActive =
    Boolean(remoteMsg.activeVersionId) &&
    unionVersions.some((v) => v.versionId === remoteMsg.activeVersionId) &&
    compareOpOrder(remoteOrder, localOrder) > 0;

  const chosenActiveId = remoteWinsActive
    ? remoteMsg.activeVersionId!
    : localMsg.activeVersionId && unionVersions.some((v) => v.versionId === localMsg.activeVersionId)
      ? localMsg.activeVersionId
      : unionVersions[unionVersions.length - 1].versionId;

  const base: ChatMessage = {
    ...localMsg,
    replyVersions: unionVersions.length > 1 || localMsg.replyVersions || remoteMsg.replyVersions
      ? unionVersions
      : undefined,
    activeVersionId: chosenActiveId,
    activeVersionUpdatedAt: remoteWinsActive
      ? remoteMsg.activeVersionUpdatedAt
      : localMsg.activeVersionUpdatedAt,
    activeVersionOpId: remoteWinsActive
      ? remoteMsg.activeVersionOpId
      : localMsg.activeVersionOpId,
  };

  return unionVersions.length > 1 || localMsg.replyVersions || remoteMsg.replyVersions
    ? projectActiveVersionToMessage(base)
    : base;
}

/** Derive a stable turn key for grouping peer replies in a multi-bot round. */
export function resolveTurnKeyForReply(
  messages: readonly ChatMessage[],
  msgId: string,
): string {
  const idx = messages.findIndex((m) => m.id === msgId);
  if (idx < 0) return msgId;
  const target = messages[idx];
  if (target.triggerMessageId) return target.triggerMessageId;
  for (let i = idx - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind === "context_divider") break;
    if (m.senderType === "user") return m.id;
  }
  return target.id;
}

/**
 * Merges two competing TurnAdoptionRecords for the same turn (P-01).
 * Deterministic across arbitrary replay order: later `updatedAt` wins, tie-break by `opId`.
 */
export function mergeTurnAdoptionRecord(
  current: TurnAdoptionRecord | null | undefined,
  incoming: TurnAdoptionRecord | null | undefined,
): TurnAdoptionRecord | null {
  if (!current) return incoming ? { ...incoming, autoExcludedIds: [...incoming.autoExcludedIds] } : null;
  if (!incoming) return { ...current, autoExcludedIds: [...current.autoExcludedIds] };
  if (current.opId === incoming.opId) {
    return { ...current, autoExcludedIds: [...current.autoExcludedIds] };
  }
  return compareOpOrder(incoming, current) > 0
    ? { ...incoming, autoExcludedIds: [...incoming.autoExcludedIds] }
    : { ...current, autoExcludedIds: [...current.autoExcludedIds] };
}

/**
 * Evaluates a turn's adoption state against current messages and deletion tombstones (P-01 & P-02).
 * - If adopted message is deleted -> status "deleted", adoption cleared, manual exclusions preserved.
 * - If adopted version has not arrived yet -> status "waiting_sync", do not substitute another version.
 * - If action === "undo" -> status "undone".
 * - Otherwise -> status "adopted", active version follows `adoptedVersionId`.
 */
export function evaluateTurnAdoption(
  messages: readonly ChatMessage[],
  record: TurnAdoptionRecord | null | undefined,
  deletedTombstones?: Record<string, string>,
): TurnAdoptionResolution {
  if (!record) {
    return {
      turnKey: "",
      status: "none",
      record: null,
      adoptedMessageId: null,
      adoptedVersionId: null,
      autoExcludedIds: [],
    };
  }
  if (record.action === "undo") {
    return {
      turnKey: record.turnKey,
      status: "undone",
      record,
      adoptedMessageId: null,
      adoptedVersionId: null,
      autoExcludedIds: [],
    };
  }
  if (deletedTombstones && deletedTombstones[record.adoptedMessageId]) {
    return {
      turnKey: record.turnKey,
      status: "deleted",
      record,
      adoptedMessageId: null,
      adoptedVersionId: null,
      autoExcludedIds: [],
    };
  }
  const targetMsg = messages.find((m) => m.id === record.adoptedMessageId && !m.deletedAt);
  if (!targetMsg) {
    return {
      turnKey: record.turnKey,
      status: "waiting_sync",
      record,
      adoptedMessageId: record.adoptedMessageId,
      adoptedVersionId: record.adoptedVersionId,
      autoExcludedIds: [],
    };
  }
  const versions = getMessageVersions(targetMsg);
  const hasAdoptedVersion = versions.some((v) => v.versionId === record.adoptedVersionId);
  if (!hasAdoptedVersion) {
    return {
      turnKey: record.turnKey,
      status: "waiting_sync",
      record,
      adoptedMessageId: record.adoptedMessageId,
      adoptedVersionId: record.adoptedVersionId,
      autoExcludedIds: [],
    };
  }
  return {
    turnKey: record.turnKey,
    status: "adopted",
    record,
    adoptedMessageId: record.adoptedMessageId,
    adoptedVersionId: record.adoptedVersionId,
    autoExcludedIds: [...record.autoExcludedIds],
  };
}

/**
 * Reconciles messages in a chat against all turn adoption records (P-01 / P-02 / UX-03).
 * - Adopted reply's active version follows `adoptedVersionId` and is kept included unless manually excluded.
 * - Peer replies in `autoExcludedIds` are excluded; when undone or deleted, only adoption-induced
 *   exclusions are removed while `manualExcludeFromContext` is preserved intact.
 */
export function reconcileMessagesWithTurnAdoptions(
  messages: readonly ChatMessage[],
  turnAdoptions: Record<string, TurnAdoptionRecord> | undefined,
  deletedTombstones?: Record<string, string>,
  options?: ReconcileTurnAdoptionsOptions,
): {
  messages: ChatMessage[];
  resolutions: Record<string, TurnAdoptionResolution>;
} {
  const resolutions: Record<string, TurnAdoptionResolution> = {};
  const autoExcludedByAdoption = new Set<string>();
  const adoptedActiveVersionByMsgId = new Map<string, string>();
  const adoptedMsgIds = new Set<string>();
  const managedByAdoptionIds = new Set<string>();

  for (const [turnKey, rec] of Object.entries(turnAdoptions || {})) {
    const res = evaluateTurnAdoption(messages, rec, deletedTombstones);
    resolutions[turnKey] = res;
    if (res.status === "adopted" && res.adoptedMessageId && res.adoptedVersionId) {
      adoptedMsgIds.add(res.adoptedMessageId);
      managedByAdoptionIds.add(res.adoptedMessageId);
      adoptedActiveVersionByMsgId.set(res.adoptedMessageId, res.adoptedVersionId);
      for (const peerId of res.autoExcludedIds) {
        if (!peerId) continue;
        managedByAdoptionIds.add(peerId);
        if (peerId !== res.adoptedMessageId) {
          autoExcludedByAdoption.add(peerId);
        }
      }
    } else if (res.status === "undone" || res.status === "deleted") {
      if (rec.adoptedMessageId) managedByAdoptionIds.add(rec.adoptedMessageId);
      for (const peerId of rec.autoExcludedIds || []) {
        if (peerId) managedByAdoptionIds.add(peerId);
      }
    }
  }

  // BUG-13: Ensure peers previously excluded by a superseded adoption record are reconciled
  // identically across both in-window and out-of-window message sets (unless waiting_sync).
  for (const [turnKey, priorRec] of Object.entries(options?.priorTurnAdoptions || {})) {
    if (!priorRec) continue;
    if (resolutions[turnKey]?.status === "waiting_sync") continue;
    if (priorRec.adoptedMessageId) {
      managedByAdoptionIds.add(priorRec.adoptedMessageId);
    }
    for (const peerId of priorRec.autoExcludedIds || []) {
      if (peerId) managedByAdoptionIds.add(peerId);
    }
  }

  const nextMessages = messages.map((msg) => {
    // BUG-11 & BUG-13: Never alter peer review cards (including P-14 / R-02 / R-04 privacy-excluded
    // cards) during turn adoption or undo reconciliation, even if a legacy/synced record listed them.
    if (isPeerReviewCardMessage(msg, options?.knownPeerReviewIds)) {
      return msg;
    }

    let cur = msg;
    const forcedVer = adoptedActiveVersionByMsgId.get(cur.id);
    if (forcedVer && cur.activeVersionId !== forcedVer) {
      const switched = setActiveReplyVersion(cur, forcedVer, {
        updatedAt: cur.updatedAt || cur.createdAt,
        opId: `adopt:${forcedVer}`,
      });
      if (switched) cur = switched;
    }

    // BUG-11 & BUG-13: Only reconcile exclusion state for messages explicitly managed by
    // turn adoption records. Never alter unrelated messages.
    if (!managedByAdoptionIds.has(cur.id)) {
      return cur;
    }

    const manualExcl = Boolean(cur.manualExcludeFromContext);
    const adoptedOut = autoExcludedByAdoption.has(cur.id);
    const effectiveExcl = adoptedMsgIds.has(cur.id)
      ? manualExcl
      : manualExcl || adoptedOut;

    if (Boolean(cur.excludeFromContext) !== effectiveExcl) {
      cur = { ...cur, excludeFromContext: effectiveExcl };
    }
    return cur;
  });

  return { messages: nextMessages, resolutions };
}

/**
 * Computes the complete set of adoption-induced `autoExcludedIds` when adopting `chosenMsgId`
 * in a turn (BUG-05 & BUG-11). Preserves peers that were already auto-excluded by an earlier
 * adoption in the same turn (e.g. Adopt A -> switch to Adopt B -> Undo B must still restore C),
 * while never absorbing pre-excluded privacy cards or user manual exclusions.
 */
export function collectAutoExcludedPeerIdsForAdoption(params: {
  chosenMsgId: string;
  peerMessages: readonly ChatMessage[];
  priorAdoption?: TurnAdoptionRecord | null;
  knownPeerReviewIds?: KnownPeerReviewIdLookup;
}): {
  autoExcludedIds: string[];
  newlyExcludedMessages: ChatMessage[];
} {
  const priorAutoSet = new Set<string>(
    params.priorAdoption?.action === "adopt" ? params.priorAdoption.autoExcludedIds : [],
  );
  const autoExcludedSet = new Set<string>();
  const newlyExcludedMessages: ChatMessage[] = [];

  for (const msg of params.peerMessages) {
    if (
      !msg ||
      msg.deletedAt ||
      msg.kind === "context_divider" ||
      msg.id === params.chosenMsgId ||
      isPeerReviewCardMessage(msg, params.knownPeerReviewIds)
    ) {
      continue;
    }
    if (!msg.excludeFromContext) {
      autoExcludedSet.add(msg.id);
      newlyExcludedMessages.push(msg);
      continue;
    }
    if (!msg.manualExcludeFromContext && priorAutoSet.has(msg.id)) {
      autoExcludedSet.add(msg.id);
    }
  }

  return {
    autoExcludedIds: Array.from(autoExcludedSet),
    newlyExcludedMessages,
  };
}

/** Builds the preview list of replies that will be restored when undoing an adoption (UX-03). */
export function computeUndoAdoptionPreview(
  messages: readonly ChatMessage[],
  record: TurnAdoptionRecord | null | undefined,
  knownPeerReviewIds?: KnownPeerReviewIdLookup,
): UndoAdoptionPreviewItem[] {
  if (!record || record.action !== "adopt") return [];
  const byId = new Map(messages.map((m) => [m.id, m]));
  const items: UndoAdoptionPreviewItem[] = [];
  for (const peerId of record.autoExcludedIds) {
    if (peerId === record.adoptedMessageId) continue;
    const peer = byId.get(peerId);
    if (!peer || peer.deletedAt || isPeerReviewCardMessage(peer, knownPeerReviewIds)) continue;
    const keptExcludedManually = Boolean(peer.manualExcludeFromContext);
    items.push({
      messageId: peer.id,
      senderName: peer.senderName,
      willRestore: !keptExcludedManually,
      keptExcludedManually,
    });
  }
  return items;
}

/**
 * Searches all versions of a message for a keyword (R-39).
 * Prefers the active version if it matches; otherwise returns the newest matching historical version.
 */
export function findMatchingReplyVersion(
  msg: ChatMessage,
  rawQuery: string,
): VersionMatchResult | null {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return null;
  const versions = getMessageVersions(msg);
  const active = getActiveVersion(msg);
  const activeIdx = versions.findIndex((v) => v.versionId === active.versionId);

  if (active.text.toLowerCase().includes(q)) {
    return {
      matched: true,
      versionId: active.versionId,
      versionIndex: activeIdx >= 0 ? activeIdx : versions.length - 1,
      isHistorical: false,
    };
  }

  for (let i = versions.length - 1; i >= 0; i--) {
    const v = versions[i];
    if (v.versionId === active.versionId) continue;
    if (v.text.toLowerCase().includes(q)) {
      return {
        matched: true,
        versionId: v.versionId,
        versionIndex: i,
        isHistorical: true,
      };
    }
  }
  return null;
}

/**
 * Rebuilds version chains and reply quote links when forking or importing messages (R-06).
 * Missing quoted targets are explicitly marked `sourceDeleted: true` instead of pointing to a same-name object.
 */
export function remapForkedMessagesWithVersions(
  messages: readonly ChatMessage[],
  idMap: ReadonlyMap<string, string>,
): ChatMessage[] {
  return messages.map((msg) => {
    const mappedId = idMap.get(msg.id) || msg.id;
    const versions = getMessageVersions(msg).map((v) => ({
      ...v,
      versionId: v.versionId === legacyVersionIdForMessage(msg.id)
        ? legacyVersionIdForMessage(mappedId)
        : v.versionId,
    }));
    const mappedActiveId =
      msg.activeVersionId === legacyVersionIdForMessage(msg.id)
        ? legacyVersionIdForMessage(mappedId)
        : msg.activeVersionId || versions[versions.length - 1]?.versionId;

    let nextReplyTo = msg.replyTo ? { ...msg.replyTo } : undefined;
    if (nextReplyTo) {
      const mappedReplyTarget = idMap.get(nextReplyTo.messageId);
      if (mappedReplyTarget) {
        nextReplyTo = {
          ...nextReplyTo,
          messageId: mappedReplyTarget,
          versionId:
            nextReplyTo.versionId === legacyVersionIdForMessage(msg.replyTo!.messageId)
              ? legacyVersionIdForMessage(mappedReplyTarget)
              : nextReplyTo.versionId,
        };
      } else {
        // Missing source in forked/imported slice -> mark broken link explicitly (R-06)
        nextReplyTo = {
          ...nextReplyTo,
          sourceDeleted: true,
        };
      }
    }

    const mappedTriggerId = msg.triggerMessageId
      ? idMap.get(msg.triggerMessageId) || undefined
      : undefined;

    return {
      ...msg,
      id: mappedId,
      triggerMessageId: mappedTriggerId,
      replyTo: nextReplyTo,
      replyVersions: msg.replyVersions && msg.replyVersions.length > 0 ? versions : undefined,
      activeVersionId: msg.replyVersions && msg.replyVersions.length > 0 ? mappedActiveId : undefined,
    };
  });
}
