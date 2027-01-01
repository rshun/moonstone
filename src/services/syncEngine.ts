import { msgText } from "../i18n/messages.ts";
import { isDirect, isDirectModelDefault, validateDirectModel } from "./apiChat.ts";
import { mergePeerReviewsForSync } from "./peerReview.ts";
import { mergeProjectMemoriesForSync } from "./projectMemory.ts";
import {
  isPeerReviewCardMessage,
  mergeReplyVersionsUnion,
  mergeTurnAdoptionRecord,
  type KnownPeerReviewIdLookup,
} from "./replyVersions.ts";
import type {
  BotConfig,
  ChatMessage,
  LocalProjectPathBinding,
  ModelOverrideSyncMeta,
  PeerReplyContextPolicy,
  PeerReviewSessionRecord,
  ProjectItem,
  ProjectMemoryItem,
  QuarantinedSyncEvent,
  RequirementItem,
  SyncConfig,
  SyncDeviceState,
  SyncOpRecord,
  SyncPullResult,
  SyncStreamPosition,
  SystemPromptPreset,
  TurnAdoptionRecord,
} from "@/types/workbench";

export const CLOUD_PINNED_SUBDIR = "moonstone";
export const SYNC_V2_ISOLATED_SUBDIR = "v2_isolated";

export interface SyncCapabilitySpec {
  supportedSchemas?: ReadonlySet<string>;
  supportedOps?: ReadonlySet<string>;
  extraKnownPatchKeys?: ReadonlySet<string>;
  extraKnownMessageKeys?: ReadonlySet<string>;
}

const KNOWN_V1_OP_SCHEMAS = new Set<string>([
  "moonstone.sync_op.v1",
  "mayflower.sync_op.v1",
]);

const KNOWN_V1_OP_TYPES = new Set<string>([
  "upsert_message",
  "patch_message",
  "delete_message",
  "delete_project",
  "delete_requirement",
]);

const KNOWN_V1_OP_TOP_KEYS = new Set<string>([
  "schema",
  "opId",
  "deviceId",
  "createdAt",
  "op",
  "targetId",
  "chatId",
  "message",
  "patch",
  "deletedAt",
]);

const KNOWN_V1_PATCH_KEYS = new Set<string>([
  "excludeFromContext",
  "manualExcludeFromContext",
  "summary",
  "summaryMode",
  "useAsContextAnchor",
  "pinned",
  "updatedAt",
]);

const KNOWN_V1_MESSAGE_KEYS = new Set<string>([
  "syncFieldVersions",
  "apiRecipients",
  "apiRecipientHandles",
  "kind",
  "id",
  "chatId",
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
  "regenerateRecipientId",
  "replyTo",
  "buttons",
  "attachments",
  "reactions",
  "excludeFromContext",
  "manualExcludeFromContext",
  "replyVersions",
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
  "buildDiffSummary",
  "parseDegraded",
  "parseDegradedReason",
  "createdAt",
  "updatedAt",
  "deletedAt",
]);

export type SyncOpCompatibilityResult =
  | { compatible: true; op: SyncOpRecord }
  | {
      compatible: false;
      reason: "unknown_schema" | "unknown_op" | "unknown_fields";
      details: string;
      minRequiredVersion?: string;
    };

/**
 * SYNC-01 / P-07: Strictly classifies whether a parsed JSON operation object is 100% understood
 * by the active protocol spec, detecting unknown schemas, unknown operations, and unknown fields
 * on top-level ops, patches, or message records so unrecognized data is never silently dropped.
 */
export function classifySyncOpCompatibility(
  rawObj: unknown,
  spec?: SyncCapabilitySpec,
): SyncOpCompatibilityResult {
  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
    return { compatible: false, reason: "unknown_schema", details: "non_object_event" };
  }
  const rec = rawObj as Record<string, unknown>;
  const minReq =
    typeof rec.minReaderVersion === "string" ? rec.minReaderVersion : undefined;
  const schema = typeof rec.schema === "string" ? rec.schema : "";
  const schemas = spec?.supportedSchemas ?? KNOWN_V1_OP_SCHEMAS;
  if (!schemas.has(schema)) {
    return {
      compatible: false,
      reason: "unknown_schema",
      details: schema || "missing_schema",
      minRequiredVersion: minReq,
    };
  }

  const opName = typeof rec.op === "string" ? rec.op : "";
  const ops = spec?.supportedOps ?? KNOWN_V1_OP_TYPES;
  if (!ops.has(opName)) {
    return {
      compatible: false,
      reason: "unknown_op",
      details: opName || "missing_op",
      minRequiredVersion: minReq,
    };
  }

  const unknownTop = Object.keys(rec).filter((k) => !KNOWN_V1_OP_TOP_KEYS.has(k));
  if (unknownTop.length > 0) {
    return {
      compatible: false,
      reason: "unknown_fields",
      details: `op.${unknownTop.join(",")}`,
      minRequiredVersion: minReq,
    };
  }

  if (rec.patch !== undefined) {
    if (!rec.patch || typeof rec.patch !== "object" || Array.isArray(rec.patch)) {
      return {
        compatible: false,
        reason: "unknown_fields",
        details: "patch.invalid_object",
        minRequiredVersion: minReq,
      };
    }
    const unknownPatch = Object.keys(rec.patch as Record<string, unknown>).filter(
      (k) => !KNOWN_V1_PATCH_KEYS.has(k) && !spec?.extraKnownPatchKeys?.has(k),
    );
    if (unknownPatch.length > 0) {
      return {
        compatible: false,
        reason: "unknown_fields",
        details: `patch.${unknownPatch.join(",")}`,
        minRequiredVersion: minReq,
      };
    }
  }

  if (rec.message !== undefined) {
    if (!rec.message || typeof rec.message !== "object" || Array.isArray(rec.message)) {
      return {
        compatible: false,
        reason: "unknown_fields",
        details: "message.invalid_object",
        minRequiredVersion: minReq,
      };
    }
    const unknownMsg = Object.keys(rec.message as Record<string, unknown>).filter(
      (k) => !KNOWN_V1_MESSAGE_KEYS.has(k) && !spec?.extraKnownMessageKeys?.has(k),
    );
    if (unknownMsg.length > 0) {
      return {
        compatible: false,
        reason: "unknown_fields",
        details: `message.${unknownMsg.join(",")}`,
        minRequiredVersion: minReq,
      };
    }
  }

  return { compatible: true, op: rec as unknown as SyncOpRecord };
}

/**
 * Returns an isolated child sync directory (`<syncRoot>/v2_isolated`) that v1.1.1 / v1.1.2
 * clients never scan (because `sync_pull_remote_changes` only reads `<root>/devices/*` and `<root>/ops/*`).
 */
export function resolveIsolatedSyncV2Dir(rawSyncDir: string): string {
  const norm = normalizeCloudSyncDir(rawSyncDir);
  if (!norm) return "";
  const sep = norm.includes("\\") && !norm.includes("/") ? "\\" : "/";
  const trimmed = norm.replace(/[\\/]+$/, "");
  return `${trimmed}${sep}${SYNC_V2_ISOLATED_SUBDIR}`;
}

export function evaluateSyncSpaceFormatIsolation(params: {
  peerStates: ReadonlyArray<SyncDeviceState | Record<string, unknown>>;
  requiredMinProtocol?: number;
}): {
  canWriteIncompatibleToLegacyRoot: boolean;
  isolatedSubspaceRequired: boolean;
  legacyPeerDeviceIds: string[];
} {
  const requiredProto = params.requiredMinProtocol ?? 2;
  const legacyPeers: string[] = [];
  for (const ps of params.peerStates) {
    const rec = ps as Record<string, unknown>;
    const devId = typeof rec.deviceId === "string" ? rec.deviceId : "unknown-peer";
    const peerProto =
      typeof rec.protocolVersion === "number" ? rec.protocolVersion : 1;
    if (peerProto < requiredProto) {
      legacyPeers.push(devId);
    }
  }
  // P-07: Even with zero visible peers right now, long-offline v1.1.1/v1.1.2 peers cannot be assumed
  // to obey new declarations in the root v1 space, so incompatible v2 structures always require
  // an isolated subspace and must never be written into the legacy v1 root!
  return {
    canWriteIncompatibleToLegacyRoot: false,
    isolatedSubspaceRequired: true,
    legacyPeerDeviceIds: legacyPeers,
  };
}

function isDropboxOrOneDriveSegment(seg: string): boolean {
  const lower = seg.trim().toLowerCase();
  return (
    lower === "dropbox" ||
    lower.startsWith("dropbox (") ||
    lower.startsWith("dropbox-") ||
    lower === "onedrive" ||
    lower.startsWith("onedrive - ") ||
    lower.startsWith("onedrive-")
  );
}

/**
 * When syncing via Dropbox or OneDrive (either selecting the cloud root or any path beneath it),
 * pins the sync root directory to `<cloud_root>/moonstone`.
 */
export function normalizeCloudSyncDir(rawPath: string): string {
  const trimmed = (rawPath || "").trim();
  if (!trimmed) return "";

  const useBackslash = trimmed.includes("\\") && !trimmed.includes("/");
  const sep = useBackslash ? "\\" : "/";
  const leadingUnc = trimmed.startsWith("\\\\");
  const leadingSlash = !leadingUnc && trimmed.startsWith("/");

  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return trimmed;

  let cloudRootIdx = -1;
  for (let i = 2; i < parts.length; i += 1) {
    if (
      parts[i - 2].toLowerCase() === "library" &&
      parts[i - 1].toLowerCase() === "cloudstorage" &&
      isDropboxOrOneDriveSegment(parts[i])
    ) {
      cloudRootIdx = i;
      break;
    }
  }
  if (cloudRootIdx < 0) {
    for (let i = 0; i < parts.length; i += 1) {
      if (isDropboxOrOneDriveSegment(parts[i])) {
        cloudRootIdx = i;
        break;
      }
    }
  }

  const buildJoined = (slice: string[], appendMoonstone: boolean): string => {
    const prefix = leadingUnc ? "\\\\" : leadingSlash ? "/" : "";
    const core = slice.join(sep);
    if (appendMoonstone) {
      return `${prefix}${core}${sep}${CLOUD_PINNED_SUBDIR}`;
    }
    if (slice.length === 1 && /^[A-Za-z]:$/.test(slice[0])) {
      return `${slice[0]}${sep}`;
    }
    return `${prefix}${core}`;
  };

  if (cloudRootIdx >= 0) {
    return buildJoined(parts.slice(0, cloudRootIdx + 1), true);
  }
  return buildJoined(parts, false);
}

export function computeSyncSpaceKey(rawPath: string): string {
  const normalized = normalizeCloudSyncDir(rawPath);
  if (!normalized) return "";
  const slashPath = normalized.replace(/\\/g, "/").replace(/\/+$/g, "") || "/";
  // Windows drive (`C:/...`) and UNC (`//server/...`) paths are case-insensitive;
  // POSIX paths (`/data/A` vs `/data/a`) remain case-sensitive.
  if (/^[A-Za-z]:(\/|$)/.test(slashPath) || slashPath.startsWith("//")) {
    return slashPath.toLowerCase();
  }
  return slashPath;
}

export function resolveSyncConfigUpdate(
  current: SyncConfig,
  patch: Partial<SyncConfig>,
): {
  next: SyncConfig;
  spaceChanged: boolean;
  securityChanged: boolean;
} {
  const prevDirNormalized = normalizeCloudSyncDir(current.syncDir);
  const nextDirNormalized =
    patch.syncDir !== undefined ? normalizeCloudSyncDir(patch.syncDir) : prevDirNormalized;
  const prevKey = computeSyncSpaceKey(prevDirNormalized);
  const nextKey = computeSyncSpaceKey(nextDirNormalized);
  const spaceChanged = prevKey !== nextKey;
  const securityChanged =
    patch.e2eeEnabled !== undefined && Boolean(patch.e2eeEnabled) !== Boolean(current.e2eeEnabled);

  const nextWatermarksByDir: Record<string, Record<string, number>> = {};
  for (const [k, wm] of Object.entries(current.watermarksByDir || {})) {
    if (wm && typeof wm === "object") {
      nextWatermarksByDir[k] = { ...wm };
    }
  }
  if (prevKey) {
    nextWatermarksByDir[prevKey] = { ...(current.watermarks || {}) };
  }

  let nextWatermarks: Record<string, number>;
  if (patch.watermarks !== undefined) {
    nextWatermarks = { ...patch.watermarks };
  } else if (spaceChanged) {
    nextWatermarks = nextKey && nextWatermarksByDir[nextKey] ? { ...nextWatermarksByDir[nextKey] } : {};
  } else {
    nextWatermarks = { ...(current.watermarks || {}) };
  }
  if (nextKey) {
    nextWatermarksByDir[nextKey] = { ...nextWatermarks };
  }

  const next: SyncConfig = {
    ...current,
    ...patch,
    syncDir: nextDirNormalized,
    devRoots: patch.devRoots ? [...patch.devRoots] : [...(current.devRoots || [])],
    watermarks: nextWatermarks,
    watermarksByDir: nextWatermarksByDir,
    ...(spaceChanged && patch.lastSyncedAt === undefined ? { lastSyncedAt: undefined } : {}),
  };

  return { next, spaceChanged, securityChanged };
}

export class SyncEpochAbortedError extends Error {
  constructor(message = msgText("syncConfigurationChangedPreviousSyncWritesStopped")) {
    super(message);
    this.name = "SyncEpochAbortedError";
  }
}

export async function encodeSyncPayloadForWrite(
  plaintext: string,
  opts: {
    snapshotE2ee: boolean;
    isStillValid: () => boolean;
    passphrase: string;
  },
): Promise<string> {
  if (!opts.isStillValid()) {
    throw new SyncEpochAbortedError();
  }
  if (opts.snapshotE2ee) {
    if (!opts.passphrase) {
      throw new Error(msgText("e2EEEnabledWithoutAValidPassphrasePlaintext"));
    }
    const encrypted = await encryptSyncEnvelope(plaintext, opts.passphrase);
    if (!opts.isStillValid()) {
      throw new SyncEpochAbortedError();
    }
    return encrypted;
  }
  return plaintext;
}

export async function prepareSyncOutboxBatch(
  outbox: readonly SyncOpRecord[],
  opts: {
    deviceId: string;
    snapshotE2ee: boolean;
    isStillValid: () => boolean;
    passphrase: string;
    allowIncompatibleInIsolatedSpace?: boolean;
    capabilitySpec?: SyncCapabilitySpec;
    maxBatchSize?: number;
  },
): Promise<{
  sentOpIds: string[];
  outLines: string[];
  heldLocalOnlyOpIds: string[];
  hasMoreSendable: boolean;
}> {
  const sentOpIds: string[] = [];
  const outLines: string[] = [];
  const heldLocalOnlyOpIds: string[] = [];
  const seenBatchIds = new Set<string>();
  const batchCap =
    typeof opts.maxBatchSize === "number" && Number.isFinite(opts.maxBatchSize) && opts.maxBatchSize > 0
      ? Math.floor(opts.maxBatchSize)
      : 0;
  let hasMoreSendable = false;

  for (const op of outbox) {
    if (!opts.isStillValid()) {
      throw new SyncEpochAbortedError();
    }
    if (op.opId && seenBatchIds.has(op.opId)) {
      if (!hasMoreSendable) {
        sentOpIds.push(op.opId);
      }
      continue;
    }
    // SYNC-01: Block writing incompatible v2/unknown structures into the legacy v1 sync folder
    // so v1.1.1 / v1.1.2 peers never see or corrupt incompatible records ("仅本机，尚未同步").
    if (!opts.allowIncompatibleInIsolatedSpace) {
      const compat = classifySyncOpCompatibility(op, opts.capabilitySpec);
      if (!compat.compatible) {
        if (op.opId) heldLocalOnlyOpIds.push(op.opId);
        continue;
      }
    }
    if (batchCap > 0 && outLines.length >= batchCap) {
      hasMoreSendable = true;
      continue;
    }
    if (op.opId) seenBatchIds.add(op.opId);
    const opWithDev: SyncOpRecord = { ...op, deviceId: opts.deviceId };
    const rawLine = JSON.stringify(opWithDev);
    const encoded = await encodeSyncPayloadForWrite(rawLine, opts);
    sentOpIds.push(op.opId);
    outLines.push(encoded);
  }
  return { sentOpIds, outLines, heldLocalOnlyOpIds, hasMoreSendable };
}

export function syncOutboxForSpace(queues: Map<string, SyncOpRecord[]>, key: string): SyncOpRecord[] {
  if (!key) throw new Error(msgText("syncFolderCannotBeEmpty"));
  let queue = queues.get(key);
  if (!queue) {
    queue = [];
    queues.set(key, queue);
  }
  return queue;
}

export function acknowledgeSyncOutbox(
  outbox: SyncOpRecord[],
  acknowledgedOpIds: Iterable<string>,
): void {
  const ackSet = new Set(acknowledgedOpIds);
  if (ackSet.size === 0) return;
  let writeIdx = 0;
  for (let i = 0; i < outbox.length; i += 1) {
    if (!ackSet.has(outbox[i].opId)) {
      outbox[writeIdx] = outbox[i];
      writeIdx += 1;
    }
  }
  outbox.length = writeIdx;
}

export function normalizeE2eeKeyEpoch(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.floor(raw);
}

export function nextE2eeKeyEpochOnPassphraseSave(
  currentEpoch: number | undefined,
  hadExistingPassphrase: boolean,
): number {
  const normalized = normalizeE2eeKeyEpoch(currentEpoch);
  // First-time E2EE setup keeps epoch 0 (`ops-YYYY-MM.jsonl`) for full compatibility with v0.9.9.
  // Only rotating an existing passphrase bumps the epoch into a separate segment (`ops-YYYY-MM-k<n>.jsonl`).
  return hadExistingPassphrase ? normalized + 1 : normalized;
}

export function buildSyncOpsFileName(ym: string, keyEpoch?: number): string {
  const epoch = normalizeE2eeKeyEpoch(keyEpoch);
  return epoch > 0 ? `ops-${ym}-k${epoch}.jsonl` : `ops-${ym}.jsonl`;
}

export function detectRemoteEncryptionRequirement(
  pull: Pick<SyncPullResult, "peerStates" | "remoteOps" | "remoteOpEntries" | "e2eeRequired">,
): boolean {
  if (pull.e2eeRequired) {
    return true;
  }
  if (Array.isArray(pull.peerStates) && pull.peerStates.some((ps) => isEncryptedSyncEnvelope(ps.payload))) {
    return true;
  }
  if (
    Array.isArray(pull.remoteOpEntries) &&
    pull.remoteOpEntries.some((entry) => isEncryptedSyncEnvelope(entry.rawLine))
  ) {
    return true;
  }
  if (Array.isArray(pull.remoteOps) && pull.remoteOps.some((line) => isEncryptedSyncEnvelope(line))) {
    return true;
  }
  return false;
}

export function shouldPausePlaintextUpload(input: {
  pull: Pick<
    SyncPullResult,
    "peerStates" | "remoteOps" | "remoteOpEntries" | "e2eeRequired" | "hasUnreadableRemote"
  >;
  snapshotE2ee: boolean;
  passphrase: string;
  spaceE2eeRequired: boolean;
}): { blocked: boolean; reason: string } {
  if (input.snapshotE2ee && input.passphrase) {
    return { blocked: false, reason: "" };
  }
  if (input.spaceE2eeRequired || detectRemoteEncryptionRequirement(input.pull)) {
    return {
      blocked: true,
      reason:
        msgText("thisFolderUsesE2EEPlaintextUploadsPaused"),
    };
  }
  if (input.pull.hasUnreadableRemote) {
    return {
      blocked: true,
      reason:
        msgText("remoteEncryptionPolicyUnavailablePlaintextUploadsPaused"),
    };
  }
  return { blocked: false, reason: "" };
}

export function isSuppressedByDeletionTombstone(
  msg: Pick<ChatMessage, "id" | "createdAt" | "updatedAt" | "deletedAt">,
  deletedMessageTombstones: Record<string, string>,
): boolean {
  return Boolean(msg.deletedAt || deletedMessageTombstones[msg.id]);
}

export function assertStreamPositionInvariants(pos: SyncStreamPosition): void {
  if (
    !(pos.appliedOffset <= pos.safelySavedOffset && pos.safelySavedOffset <= pos.readOffset)
  ) {
    throw new Error(
      `SYNC-01 invariant violated: applied(${pos.appliedOffset}) <= safelySaved(${pos.safelySavedOffset}) <= read(${pos.readOffset})`,
    );
  }
}

export async function decodeRemoteOpsWithStreamPositions(input: {
  spaceKey: string;
  initialWatermarks: Record<string, number>;
  initialPositions?: Record<string, SyncStreamPosition>;
  existingQuarantine?: readonly QuarantinedSyncEvent[];
  pull: Pick<SyncPullResult, "remoteOps" | "remoteOpEntries" | "newWatermarks">;
  passphrase: string;
  capabilitySpec?: SyncCapabilitySpec;
  persistQuarantine?: (events: QuarantinedSyncEvent[]) => Promise<boolean> | boolean;
}): Promise<{
  decodedOps: SyncOpRecord[];
  confirmedWatermarks: Record<string, number>;
  streamPositions: Record<string, SyncStreamPosition>;
  quarantinedEvents: QuarantinedSyncEvent[];
  blockedFiles: string[];
  hasPausedStreams: boolean;
  warnings: string[];
}> {
  const confirmedWatermarks: Record<string, number> = { ...(input.initialWatermarks || {}) };
  const streamPositions: Record<string, SyncStreamPosition> = {};
  for (const [k, p] of Object.entries(input.initialPositions || {})) {
    streamPositions[k] = { ...p };
  }
  const decodedOps: SyncOpRecord[] = [];
  const blockedSet = new Set<string>();
  const warningSet = new Set<string>();

  const quarantineList: QuarantinedSyncEvent[] = [...(input.existingQuarantine || [])];
  const existingQuarantineKeys = new Set(
    quarantineList.map((q) => `${q.streamKey}@${q.startOffset}:${q.nextOffset}`),
  );
  let nextSourceOrder =
    quarantineList.reduce((max, q) => Math.max(max, q.sourceOrder), 0) + 1;

  const ensurePos = (wmKey: string): SyncStreamPosition => {
    const baseWm = confirmedWatermarks[wmKey] ?? 0;
    if (!streamPositions[wmKey]) {
      streamPositions[wmKey] = {
        readOffset: baseWm,
        safelySavedOffset: baseWm,
        appliedOffset: baseWm,
      };
    }
    return streamPositions[wmKey];
  };

  // Pre-mark any stream that already has unresolved quarantined events from an earlier run
  const preQuarantinedByStream = new Map<string, QuarantinedSyncEvent[]>();
  for (const q of quarantineList) {
    const arr = preQuarantinedByStream.get(q.streamKey) || [];
    arr.push(q);
    preQuarantinedByStream.set(q.streamKey, arr);
  }
  for (const [wmKey, qEvents] of preQuarantinedByStream.entries()) {
    const pos = ensurePos(wmKey);
    const sortedQ = [...qEvents].sort((a, b) => a.startOffset - b.startOffset);
    pos.paused = true;
    pos.backlogCount = sortedQ.length;
    pos.firstGapOffset = sortedQ[0].startOffset;
    pos.appliedOffset = Math.min(pos.appliedOffset, sortedQ[0].startOffset);
    pos.safelySavedOffset = Math.max(
      pos.safelySavedOffset,
      sortedQ[sortedQ.length - 1].nextOffset,
    );
    pos.readOffset = Math.max(pos.readOffset, pos.safelySavedOffset);
    pos.pauseReason =
      pos.pauseReason ||
      `${sortedQ[0].reason}(${sortedQ[0].detectedDetails})`;
    assertStreamPositionInvariants(pos);
  }

  const entries = input.pull.remoteOpEntries;
  if (Array.isArray(entries) && entries.length > 0) {
    const pendingQuarantineByStream = new Map<string, QuarantinedSyncEvent[]>();
    const lastOffsetByStream = new Map<string, number>();

    for (const entry of entries) {
      const wmKey = entry.watermarkKey;
      const pos = ensurePos(wmKey);
      const startOffset = lastOffsetByStream.get(wmKey) ?? pos.safelySavedOffset;
      lastOffsetByStream.set(wmKey, entry.nextOffset);

      if (blockedSet.has(wmKey)) {
        continue;
      }

      pos.readOffset = Math.max(pos.readOffset, entry.nextOffset);

      let line = entry.rawLine;
      if (isEncryptedSyncEnvelope(line)) {
        if (!input.passphrase) {
          pos.readOffset = pos.safelySavedOffset;
          blockedSet.add(wmKey);
          warningSet.add(msgText("encryptedMessagesDetectedEnterTheSyncPassphrase"));
          continue;
        }
        try {
          line = await decryptSyncEnvelope(line, input.passphrase);
        } catch {
          pos.readOffset = pos.safelySavedOffset;
          blockedSet.add(wmKey);
          warningSet.add(msgText("incorrectPassphraseOrDecryptionFailedForLog", wmKey));
          continue;
        }
      }

      let parsedRaw: unknown;
      let jsonValid = true;
      try {
        parsedRaw = JSON.parse(line);
      } catch {
        jsonValid = false;
      }

      if (!jsonValid) {
        if (!pos.paused) {
          pos.safelySavedOffset = entry.nextOffset;
          pos.appliedOffset = entry.nextOffset;
          confirmedWatermarks[wmKey] = entry.nextOffset;
        }
        assertStreamPositionInvariants(pos);
        continue;
      }

      const compat = classifySyncOpCompatibility(parsedRaw, input.capabilitySpec);
      if (pos.paused || !compat.compatible) {
        const qReason: QuarantinedSyncEvent["reason"] = !compat.compatible
          ? compat.reason
          : "blocked_behind_gap";
        const qDetails = !compat.compatible ? compat.details : "dependent_after_gap";
        const qKey = `${wmKey}@${startOffset}:${entry.nextOffset}`;
        if (!existingQuarantineKeys.has(qKey)) {
          const qItem: QuarantinedSyncEvent = {
            streamKey: wmKey,
            spaceKey: input.spaceKey,
            sourceOrder: nextSourceOrder++,
            startOffset,
            nextOffset: entry.nextOffset,
            rawLine: line,
            reason: qReason,
            detectedDetails: qDetails,
            ...(!compat.compatible && compat.minRequiredVersion
              ? { minRequiredVersion: compat.minRequiredVersion }
              : {}),
            quarantinedAt: new Date().toISOString(),
          };
          const listForStream = pendingQuarantineByStream.get(wmKey) || [];
          listForStream.push(qItem);
          pendingQuarantineByStream.set(wmKey, listForStream);
        }
        if (!pos.paused) {
          pos.paused = true;
          pos.firstGapOffset = pos.appliedOffset;
          pos.pauseReason = `${qReason}(${qDetails})`;
          if (!compat.compatible && compat.minRequiredVersion) {
            pos.minRequiredVersion = compat.minRequiredVersion;
          }
        }
        continue;
      }

      // Normal compatible event on an unpaused stream
      decodedOps.push(compat.op);
      pos.safelySavedOffset = entry.nextOffset;
      pos.appliedOffset = entry.nextOffset;
      confirmedWatermarks[wmKey] = entry.nextOffset;
      assertStreamPositionInvariants(pos);
    }

    // Persist any newly quarantined events BEFORE advancing safelySavedOffset!
    for (const [wmKey, newQItems] of pendingQuarantineByStream.entries()) {
      const pos = ensurePos(wmKey);
      const proposedList = [...quarantineList, ...newQItems];
      let savedOk = true;
      if (input.persistQuarantine) {
        try {
          savedOk = Boolean(await input.persistQuarantine(proposedList));
        } catch {
          savedOk = false;
        }
      }
      if (!savedOk) {
        // R-26: Quarantine save failed -> safelySavedOffset and pull watermark MUST NOT advance past last safe offset!
        blockedSet.add(wmKey);
        confirmedWatermarks[wmKey] = pos.safelySavedOffset;
        pos.backlogCount =
          (preQuarantinedByStream.get(wmKey)?.length || 0) + newQItems.length;
        warningSet.add(
          msgText(
            "syncQuarantineSaveFailed",
            wmKey,
            pos.firstGapOffset ?? pos.appliedOffset,
            pos.safelySavedOffset,
          ),
        );
        assertStreamPositionInvariants(pos);
        continue;
      }

      for (const item of newQItems) {
        const qKey = `${item.streamKey}@${item.startOffset}:${item.nextOffset}`;
        if (!existingQuarantineKeys.has(qKey)) {
          existingQuarantineKeys.add(qKey);
          quarantineList.push(item);
        }
      }
      const maxSaved = newQItems[newQItems.length - 1].nextOffset;
      pos.safelySavedOffset = Math.max(pos.safelySavedOffset, maxSaved);
      pos.readOffset = Math.max(pos.readOffset, pos.safelySavedOffset);
      // appliedOffset stays strictly at firstGapOffset (e.g. event 100 in R-26)!
      confirmedWatermarks[wmKey] = pos.safelySavedOffset;
      const totalBacklogForStream = quarantineList.filter((q) => q.streamKey === wmKey).length;
      pos.backlogCount = totalBacklogForStream;
      assertStreamPositionInvariants(pos);
    }

    for (const [wmKey, pos] of Object.entries(streamPositions)) {
      if (pos.paused && !blockedSet.has(wmKey)) {
        warningSet.add(
          msgText(
            "syncStreamPausedUnknownEvent",
            wmKey,
            pos.firstGapOffset ?? pos.appliedOffset,
            pos.pauseReason || "unknown_event",
            pos.backlogCount ?? 1,
          ),
        );
      }
    }

    for (const [wmKey, endOffset] of Object.entries(input.pull.newWatermarks || {})) {
      const pos = streamPositions[wmKey];
      if (!blockedSet.has(wmKey) && (!pos || !pos.paused) && typeof endOffset === "number") {
        confirmedWatermarks[wmKey] = Math.max(confirmedWatermarks[wmKey] ?? 0, endOffset);
        if (pos) {
          pos.appliedOffset = Math.max(pos.appliedOffset, confirmedWatermarks[wmKey]);
          pos.safelySavedOffset = Math.max(pos.safelySavedOffset, pos.appliedOffset);
          pos.readOffset = Math.max(pos.readOffset, pos.safelySavedOffset);
          assertStreamPositionInvariants(pos);
        }
      }
    }
  } else {
    let hadBlocked = false;
    for (const rawOpLine of input.pull.remoteOps || []) {
      let line = rawOpLine;
      if (isEncryptedSyncEnvelope(line)) {
        if (!input.passphrase) {
          hadBlocked = true;
          warningSet.add(msgText("encryptedMessagesDetectedEnterTheSyncPassphrase"));
          break;
        }
        try {
          line = await decryptSyncEnvelope(line, input.passphrase);
        } catch {
          hadBlocked = true;
          warningSet.add(msgText("incorrectPassphraseOrRemoteDecryptionFailedSync"));
          break;
        }
      }
      try {
        const parsed = JSON.parse(line);
        const compat = classifySyncOpCompatibility(parsed, input.capabilitySpec);
        if (!compat.compatible) {
          hadBlocked = true;
          warningSet.add(
            msgText("syncStreamPausedUnknownEvent", "remoteOps", 0, `${compat.reason}(${compat.details})`, 1),
          );
          break;
        }
        decodedOps.push(compat.op);
      } catch {
        // Skip malformed non-encrypted JSON line
      }
    }
    if (!hadBlocked) {
      Object.assign(confirmedWatermarks, input.pull.newWatermarks || {});
    }
  }

  const hasPausedStreams = Object.values(streamPositions).some((p) => Boolean(p.paused));

  return {
    decodedOps,
    confirmedWatermarks,
    streamPositions,
    quarantinedEvents: quarantineList,
    blockedFiles: Array.from(blockedSet),
    hasPausedStreams,
    warnings: Array.from(warningSet),
  };
}

export async function decodeRemoteOpsWithWatermarks(input: {
  initialWatermarks: Record<string, number>;
  pull: Pick<SyncPullResult, "remoteOps" | "remoteOpEntries" | "newWatermarks">;
  passphrase: string;
}): Promise<{
  decodedOps: SyncOpRecord[];
  confirmedWatermarks: Record<string, number>;
  blockedFiles: string[];
  warnings: string[];
}> {
  const res = await decodeRemoteOpsWithStreamPositions({
    spaceKey: "default",
    initialWatermarks: input.initialWatermarks,
    pull: input.pull,
    passphrase: input.passphrase,
  });
  return {
    decodedOps: res.decodedOps,
    confirmedWatermarks: res.confirmedWatermarks,
    blockedFiles: res.blockedFiles,
    warnings: res.warnings,
  };
}

/**
 * SYNC-01 Upgrade Replay: Replays durably quarantined events in exact `(streamKey, sourceOrder)` order
 * once the upgraded client supports their schema/op/fields, advancing `appliedOffset` contiguously.
 */
export function replayQuarantinedSyncEvents(params: {
  quarantinedEvents: readonly QuarantinedSyncEvent[];
  streamPositions: Readonly<Record<string, SyncStreamPosition>>;
  capabilitySpec?: SyncCapabilitySpec;
}): {
  readyOps: SyncOpRecord[];
  remainingQuarantine: QuarantinedSyncEvent[];
  updatedPositions: Record<string, SyncStreamPosition>;
} {
  const updatedPositions: Record<string, SyncStreamPosition> = {};
  for (const [k, p] of Object.entries(params.streamPositions)) {
    updatedPositions[k] = { ...p };
  }

  const byStream = new Map<string, QuarantinedSyncEvent[]>();
  for (const q of params.quarantinedEvents) {
    const arr = byStream.get(q.streamKey) || [];
    arr.push(q);
    byStream.set(q.streamKey, arr);
  }

  const readyOps: SyncOpRecord[] = [];
  const remainingQuarantine: QuarantinedSyncEvent[] = [];

  for (const [streamKey, items] of byStream.entries()) {
    const ordered = [...items].sort((a, b) => a.sourceOrder - b.sourceOrder);
    const pos = updatedPositions[streamKey] || {
      readOffset: ordered[ordered.length - 1]?.nextOffset ?? 0,
      safelySavedOffset: ordered[ordered.length - 1]?.nextOffset ?? 0,
      appliedOffset: ordered[0]?.startOffset ?? 0,
    };

    let hitNewGap = false;
    const stillHeld: QuarantinedSyncEvent[] = [];
    for (const item of ordered) {
      if (hitNewGap) {
        stillHeld.push({ ...item, reason: "blocked_behind_gap" });
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(item.rawLine);
      } catch {
        pos.appliedOffset = Math.max(pos.appliedOffset, item.nextOffset);
        continue;
      }
      const compat = classifySyncOpCompatibility(parsed, params.capabilitySpec);
      if (!compat.compatible) {
        hitNewGap = true;
        pos.paused = true;
        pos.firstGapOffset = item.startOffset;
        pos.pauseReason = `${compat.reason}(${compat.details})`;
        pos.minRequiredVersion = compat.minRequiredVersion;
        stillHeld.push({
          ...item,
          reason: compat.reason,
          detectedDetails: compat.details,
        });
        continue;
      }
      readyOps.push(compat.op);
      pos.appliedOffset = Math.max(pos.appliedOffset, item.nextOffset);
    }

    if (!hitNewGap) {
      pos.paused = false;
      pos.pauseReason = undefined;
      pos.backlogCount = 0;
      pos.firstGapOffset = undefined;
      pos.minRequiredVersion = undefined;
      pos.safelySavedOffset = Math.max(pos.safelySavedOffset, pos.appliedOffset);
      pos.readOffset = Math.max(pos.readOffset, pos.safelySavedOffset);
    } else {
      pos.backlogCount = stillHeld.length;
      remainingQuarantine.push(...stillHeld);
    }
    assertStreamPositionInvariants(pos);
    updatedPositions[streamKey] = pos;
  }

  return {
    readyOps,
    remainingQuarantine,
    updatedPositions,
  };
}

export interface E2eeEnvelope {
  schema: "moonstone.e2ee.v1" | "mayflower.e2ee.v1";
  kdf: "PBKDF2-SHA256";
  iterations: number;
  alg: "AES-256-GCM";
  salt: string;
  iv: string;
  ciphertext: string;
}

const E2EE_ITERATIONS = 200_000;

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    bin += String.fromCharCode(...slice);
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(view: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}

function getCryptoSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto Subtle API is unavailable in this environment");
  }
  return subtle;
}

async function deriveAesGcmKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usage: KeyUsage[],
): Promise<CryptoKey> {
  const subtle = getCryptoSubtle();
  const enc = new TextEncoder();
  const baseKey = await subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    usage,
  );
}

export function isEncryptedSyncEnvelope(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as Partial<E2eeEnvelope>;
    return (
      (parsed?.schema === "moonstone.e2ee.v1" || parsed?.schema === "mayflower.e2ee.v1") &&
      typeof parsed.salt === "string" &&
      typeof parsed.iv === "string" &&
      typeof parsed.ciphertext === "string"
    );
  } catch {
    return false;
  }
}

export async function encryptSyncEnvelope(plaintext: string, passphrase: string): Promise<string> {
  const subtle = getCryptoSubtle();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesGcmKey(passphrase, salt, E2EE_ITERATIONS, ["encrypt"]);
  const cipherBuf = await subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    key,
    new TextEncoder().encode(plaintext),
  );
  const envelope: E2eeEnvelope = {
    schema: "moonstone.e2ee.v1",
    kdf: "PBKDF2-SHA256",
    iterations: E2EE_ITERATIONS,
    alg: "AES-256-GCM",
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
  };
  return JSON.stringify(envelope);
}

export async function decryptSyncEnvelope(raw: string, passphrase: string): Promise<string> {
  if (!isEncryptedSyncEnvelope(raw)) return raw;
  const env = JSON.parse(raw) as E2eeEnvelope;
  const subtle = getCryptoSubtle();
  const salt = base64ToBytes(env.salt);
  const iv = base64ToBytes(env.iv);
  const ciphertext = base64ToBytes(env.ciphertext);
  const iterations =
    typeof env.iterations === "number" && env.iterations >= 100_000 ? env.iterations : E2EE_ITERATIONS;
  const key = await deriveAesGcmKey(passphrase, salt, iterations, ["decrypt"]);
  const plainBuf = await subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(ciphertext),
  );
  return new TextDecoder().decode(plainBuf);
}

function inferRepoHintFromWorkDir(workDir: string, existingHint?: string): string | undefined {
  if (existingHint?.trim()) return existingHint.trim();
  const clean = (workDir || "").trim().replace(/[\\/]+$/, "");
  if (!clean) return undefined;
  const seg = clean.split(/[\\/]/).pop()?.trim();
  if (!seg || /^[A-Za-z]:$/.test(seg)) return undefined;
  return seg;
}

export function stripTokenFromUrl(url: string): string {
  if (!url || !url.includes("token=")) return url;
  return url
    .replace(/([?&])token=[^&]*/gi, "$1")
    .replace(/[?&]+$/g, "")
    .replace(/\?&/g, "?");
}

export function sanitizeMessageForSync(
  msg: ChatMessage,
  botHandleLookup: Record<string, string>,
): ChatMessage {
  const { regenerateRecipientId: _dropLocalApproval, ...rest } = msg;
  const cleanAttachments = msg.attachments?.map((att) => ({
    ...att,
    url: stripTokenFromUrl(att.url),
  }));
  const botHandle = msg.botHandle || (msg.botId ? botHandleLookup[msg.botId] : undefined);
  return {
    ...rest,
    seqId: 0,
    ...(botHandle ? { botHandle } : {}),
    ...(cleanAttachments ? { attachments: cleanAttachments } : {}),
  };
}

function normalizeSyncBotHandle(raw?: string): string {
  return (raw || "").trim().replace(/^@+/, "").toLowerCase();
}

function remapOverridesToHandlesForSync(
  source: Record<string, Record<string, string>> | undefined,
  handleByBotId: Record<string, string>,
): Record<string, Record<string, string>> {
  if (!source) return {};
  const out: Record<string, Record<string, string>> = {};
  for (const [scopeId, botMap] of Object.entries(source)) {
    if (!scopeId || !botMap || typeof botMap !== "object") continue;
    const mapped: Record<string, string> = {};
    for (const [botId, rawModel] of Object.entries(botMap)) {
      if (typeof rawModel !== "string") continue;
      const key = normalizeSyncBotHandle(handleByBotId[botId]) || botId;
      if (key) {
        mapped[key] = rawModel;
      }
    }
    if (Object.keys(mapped).length > 0) {
      out[scopeId] = mapped;
    }
  }
  return out;
}

function remapOverrideMetaToHandlesForSync(
  source: Record<string, Record<string, ModelOverrideSyncMeta>> | undefined,
  handleByBotId: Record<string, string>,
): Record<string, Record<string, ModelOverrideSyncMeta>> {
  if (!source) return {};
  const out: Record<string, Record<string, ModelOverrideSyncMeta>> = {};
  for (const [scopeId, botMap] of Object.entries(source)) {
    if (!scopeId || !botMap || typeof botMap !== "object") continue;
    const mapped: Record<string, ModelOverrideSyncMeta> = {};
    for (const [botId, meta] of Object.entries(botMap)) {
      if (!meta || typeof meta !== "object" || typeof meta.updatedAt !== "string") continue;
      const key = normalizeSyncBotHandle(handleByBotId[botId]) || botId;
      if (key) {
        mapped[key] = meta.deleted
          ? { updatedAt: meta.updatedAt, deleted: true }
          : { updatedAt: meta.updatedAt };
      }
    }
    if (Object.keys(mapped).length > 0) {
      out[scopeId] = mapped;
    }
  }
  return out;
}

function validateSyncedModelOverrideForBot(bot: BotConfig, rawModel: unknown): string | null {
  if (!bot.api || bot.remoteMissing || typeof rawModel !== "string") return null;
  const trimmed = rawModel.trim();
  if (isDirect(bot.api.provider)) {
    const normalized =
      trimmed === "__cli_default__" || isDirectModelDefault(trimmed) ? "" : trimmed;
    if (validateDirectModel(normalized)) return null;
    const knownList = bot.api.cachedModels;
    if (
      normalized !== "" &&
      Array.isArray(knownList) &&
      knownList.length > 0 &&
      !knownList.includes(normalized) &&
      bot.api.model !== normalized
    ) {
      return null;
    }
    return normalized;
  }
  if (!trimmed || trimmed.length > 200 || trimmed.startsWith("-") || !/^[\x21-\x7e]+$/.test(trimmed)) {
    return null;
  }
  const knownList = bot.api.cachedModels;
  if (
    Array.isArray(knownList) &&
    knownList.length > 0 &&
    !knownList.includes(trimmed) &&
    bot.api.model !== trimmed
  ) {
    return null;
  }
  return trimmed;
}

function extractTopicIdsFromChatId(chatId: string): { projectId?: string; requirementId?: string } {
  const m1 = /:proj:([^:]+):req:([^:]+)$/.exec(chatId);
  if (m1) {
    return { projectId: m1[1], requirementId: m1[2] };
  }
  const m2 = /^req:[^:]+:([^:]+):([^:]+)$/.exec(chatId);
  if (m2) {
    return { projectId: m2[1], requirementId: m2[2] };
  }
  return {};
}

export function buildSyncStateSnapshot(input: {
  deviceId: string;
  updatedAt?: string;
  projects: ProjectItem[];
  requirements: RequirementItem[];
  deletedProjects?: Record<string, string>;
  deletedRequirements?: Record<string, string>;
  chatSystemPrompts?: Record<string, string>;
  includeProjectBgByChat?: Record<string, boolean>;
  shareGroupContextByChat?: Record<string, boolean>;
  projectModelOverrides?: Record<string, Record<string, string>>;
  topicModelOverrides?: Record<string, Record<string, string>>;
  projectModelOverrideMeta?: Record<string, Record<string, ModelOverrideSyncMeta>>;
  topicModelOverrideMeta?: Record<string, Record<string, ModelOverrideSyncMeta>>;
  peerReplyPolicyByChat?: Record<string, PeerReplyContextPolicy>;
  promptPresets?: SystemPromptPreset[];
  turnAdoptionsByChat?: Record<string, Record<string, TurnAdoptionRecord>>;
  projectMemories?: ProjectMemoryItem[];
  deletedProjectMemories?: Record<string, string>;
  peerReviewsByMessageId?: Record<string, PeerReviewSessionRecord>;
  bots?: BotConfig[];
  botHandleLookup?: Record<string, string>;
}): SyncDeviceState {
  const sanitizedProjects: ProjectItem[] = input.projects.map((p) => {
    const repoHint = inferRepoHintFromWorkDir(p.workDir, p.repoHint);
    return {
      ...p,
      workDir: "",
      writeDirs: [],
      ...(repoHint ? { repoHint } : {}),
    };
  });

  const handleByBotId: Record<string, string> = { ...(input.botHandleLookup || {}) };
  for (const b of input.bots || []) {
    const h = normalizeSyncBotHandle(b.api?.handle);
    if (h && !handleByBotId[b.id]) {
      handleByBotId[b.id] = h;
    }
  }

  // BUG-03: Independently filter out peer reviews belonging to deleted/non-existent topics or projects
  // so deleted topic reviews are never written into sync state snapshots.
  const activeProjIds = new Set(input.projects.map((p) => p.id));
  const activeReqIds = new Set(input.requirements.map((r) => r.id));
  const activeReqChatIds = new Set(input.requirements.map((r) => r.chatId));
  const isDeletedSnapshotChat = (chatId: string): boolean => {
    if (!chatId) return true;
    const { projectId, requirementId } = extractTopicIdsFromChatId(chatId);
    if (projectId && input.deletedProjects?.[projectId] && !activeProjIds.has(projectId)) {
      return true;
    }
    if (requirementId && input.deletedRequirements?.[requirementId] && !activeReqIds.has(requirementId)) {
      return true;
    }
    if (!chatId.startsWith("dm:") && !activeReqChatIds.has(chatId)) {
      return true;
    }
    return false;
  };
  const filteredPeerReviews: Record<string, PeerReviewSessionRecord> = {};
  for (const [mid, rec] of Object.entries(input.peerReviewsByMessageId || {})) {
    if (!rec || typeof rec !== "object") continue;
    if (isDeletedSnapshotChat(rec.chatId)) continue;
    filteredPeerReviews[mid] = JSON.parse(JSON.stringify(rec));
  }

  const mappedProjectOverrideMeta = remapOverrideMetaToHandlesForSync(
    input.projectModelOverrideMeta,
    handleByBotId,
  );
  const mappedTopicOverrideMeta = remapOverrideMetaToHandlesForSync(
    input.topicModelOverrideMeta,
    handleByBotId,
  );

  return {
    schema: "moonstone.sync_state.v1",
    deviceId: input.deviceId,
    updatedAt: input.updatedAt || new Date().toISOString(),
    projects: sanitizedProjects,
    requirements: input.requirements.map((r) => ({ ...r })),
    deletedProjects: input.deletedProjects ? { ...input.deletedProjects } : {},
    deletedRequirements: input.deletedRequirements ? { ...input.deletedRequirements } : {},
    chatSystemPrompts: input.chatSystemPrompts ? { ...input.chatSystemPrompts } : {},
    includeProjectBgByChat: input.includeProjectBgByChat ? { ...input.includeProjectBgByChat } : {},
    shareGroupContextByChat: input.shareGroupContextByChat ? { ...input.shareGroupContextByChat } : {},
    projectModelOverrides: remapOverridesToHandlesForSync(input.projectModelOverrides, handleByBotId),
    topicModelOverrides: remapOverridesToHandlesForSync(input.topicModelOverrides, handleByBotId),
    ...(Object.keys(mappedProjectOverrideMeta).length > 0
      ? { projectModelOverrideMeta: mappedProjectOverrideMeta }
      : {}),
    ...(Object.keys(mappedTopicOverrideMeta).length > 0
      ? { topicModelOverrideMeta: mappedTopicOverrideMeta }
      : {}),
    peerReplyPolicyByChat: input.peerReplyPolicyByChat ? { ...input.peerReplyPolicyByChat } : {},
    promptPresets: input.promptPresets ? input.promptPresets.map((p) => ({ ...p })) : [],
    ...(input.turnAdoptionsByChat
      ? { turnAdoptionsByChat: JSON.parse(JSON.stringify(input.turnAdoptionsByChat)) }
      : {}),
    ...(input.projectMemories
      ? { projectMemories: input.projectMemories.map((m) => ({ ...m })) }
      : {}),
    ...(input.deletedProjectMemories
      ? { deletedProjectMemories: { ...input.deletedProjectMemories } }
      : {}),
    ...(Object.keys(filteredPeerReviews).length > 0
      ? { peerReviewsByMessageId: filteredPeerReviews }
      : {}),
  };
}

/** Deterministic P-01 merge of turn adoption maps across devices (order-independent). */
export function mergeTurnAdoptionsMaps(
  localMap: Record<string, Record<string, TurnAdoptionRecord>> | undefined,
  remoteMap: Record<string, Record<string, TurnAdoptionRecord>> | undefined,
): Record<string, Record<string, TurnAdoptionRecord>> {
  const out: Record<string, Record<string, TurnAdoptionRecord>> = {};
  const chatIds = new Set([
    ...Object.keys(localMap || {}),
    ...Object.keys(remoteMap || {}),
  ]);
  for (const cid of chatIds) {
    const lTurns = localMap?.[cid] || {};
    const rTurns = remoteMap?.[cid] || {};
    const turnKeys = new Set([...Object.keys(lTurns), ...Object.keys(rTurns)]);
    const mergedChat: Record<string, TurnAdoptionRecord> = {};
    for (const tk of turnKeys) {
      const winner = mergeTurnAdoptionRecord(lTurns[tk], rTurns[tk]);
      if (winner) mergedChat[tk] = winner;
    }
    if (Object.keys(mergedChat).length > 0) {
      out[cid] = mergedChat;
    }
  }
  return out;
}

function isoNewerOrEqual(a?: string | null, b?: string | null): boolean {
  const ta = a ? Date.parse(a) : 0;
  const tb = b ? Date.parse(b) : 0;
  const va = Number.isFinite(ta) ? ta : 0;
  const vb = Number.isFinite(tb) ? tb : 0;
  return va >= vb;
}

export interface MergedSyncStateResult {
  projects: ProjectItem[];
  requirements: RequirementItem[];
  projectMemories: ProjectMemoryItem[];
  peerReviewsByMessageId: Record<string, PeerReviewSessionRecord>;
  turnAdoptionsByChat: Record<string, Record<string, TurnAdoptionRecord>>;
  projectModelOverrides: Record<string, Record<string, string>>;
  topicModelOverrides: Record<string, Record<string, string>>;
  projectModelOverrideMeta: Record<string, Record<string, ModelOverrideSyncMeta>>;
  topicModelOverrideMeta: Record<string, Record<string, ModelOverrideSyncMeta>>;
  localProjectPaths: Record<string, LocalProjectPathBinding>;
  deletedProjects: Record<string, string>;
  deletedRequirements: Record<string, string>;
  deletedProjectMemories: Record<string, string>;
  chatSystemPrompts: Record<string, string>;
  includeProjectBgByChat: Record<string, boolean>;
  shareGroupContextByChat: Record<string, boolean>;
  peerReplyPolicyByChat: Record<string, PeerReplyContextPolicy>;
  changed: boolean;
}

export function mergeSyncStates(input: {
  localProjects: ProjectItem[];
  localRequirements: RequirementItem[];
  localProjectMemories?: ProjectMemoryItem[];
  localPeerReviewsByMessageId?: Record<string, PeerReviewSessionRecord>;
  localTurnAdoptionsByChat?: Record<string, Record<string, TurnAdoptionRecord>>;
  localProjectModelOverrides?: Record<string, Record<string, string>>;
  localTopicModelOverrides?: Record<string, Record<string, string>>;
  localProjectModelOverrideMeta?: Record<string, Record<string, ModelOverrideSyncMeta>>;
  localTopicModelOverrideMeta?: Record<string, Record<string, ModelOverrideSyncMeta>>;
  bots?: BotConfig[];
  deletedMessages?: Record<string, string>;
  localProjectPaths: Record<string, LocalProjectPathBinding>;
  deletedProjects: Record<string, string>;
  deletedRequirements: Record<string, string>;
  deletedProjectMemories?: Record<string, string>;
  chatSystemPrompts: Record<string, string>;
  includeProjectBgByChat: Record<string, boolean>;
  shareGroupContextByChat: Record<string, boolean>;
  peerReplyPolicyByChat: Record<string, PeerReplyContextPolicy>;
  remoteStates: SyncDeviceState[];
  matchedRepos?: Record<string, string>;
}): MergedSyncStateResult {
  const nextDeletedProj = { ...input.deletedProjects };
  const nextDeletedReq = { ...input.deletedRequirements };
  const nextLocalPaths: Record<string, LocalProjectPathBinding> = { ...input.localProjectPaths };

  const projectMap = new Map<string, ProjectItem>();
  for (const p of input.localProjects) {
    projectMap.set(p.id, { ...p });
    if (p.workDir.trim() && !nextLocalPaths[p.id]?.workDir) {
      nextLocalPaths[p.id] = {
        workDir: p.workDir,
        writeDirs: [...(p.writeDirs || [])],
      };
    }
  }

  const reqMap = new Map<string, RequirementItem>();
  for (const r of input.localRequirements) {
    reqMap.set(r.id, { ...r });
  }

  const nextPrompts = { ...input.chatSystemPrompts };
  const nextIncludeBg = { ...input.includeProjectBgByChat };
  const nextShareCtx = { ...input.shareGroupContextByChat };
  const nextPeerPolicy = { ...input.peerReplyPolicyByChat };

  let changed = false;

  for (const remote of input.remoteStates) {
    for (const [id, ts] of Object.entries(remote.deletedProjects || {})) {
      if (!nextDeletedProj[id] || isoNewerOrEqual(ts, nextDeletedProj[id])) {
        if (nextDeletedProj[id] !== ts) changed = true;
        nextDeletedProj[id] = ts;
      }
    }
    for (const [id, ts] of Object.entries(remote.deletedRequirements || {})) {
      if (!nextDeletedReq[id] || isoNewerOrEqual(ts, nextDeletedReq[id])) {
        if (nextDeletedReq[id] !== ts) changed = true;
        nextDeletedReq[id] = ts;
      }
    }

    for (const rp of remote.projects || []) {
      const delTs = rp.deletedAt || nextDeletedProj[rp.id];
      if (delTs && isoNewerOrEqual(delTs, rp.updatedAt)) {
        if (!nextDeletedProj[rp.id] || isoNewerOrEqual(delTs, nextDeletedProj[rp.id])) {
          nextDeletedProj[rp.id] = delTs;
        }
        continue;
      }
      const existing = projectMap.get(rp.id);
      if (!existing || isoNewerOrEqual(rp.updatedAt, existing.updatedAt)) {
        const bound = nextLocalPaths[rp.id];
        let workDir = bound?.workDir ?? existing?.workDir ?? "";
        const writeDirs = bound?.writeDirs ?? existing?.writeDirs ?? [];
        if (!workDir && rp.repoHint && input.matchedRepos) {
          const autoDir = input.matchedRepos[rp.repoHint.trim().toLowerCase()];
          if (autoDir) {
            workDir = autoDir;
            nextLocalPaths[rp.id] = { workDir: autoDir, writeDirs: [] };
          }
        }
        if (
          !existing ||
          existing.updatedAt !== rp.updatedAt ||
          existing.groupId !== rp.groupId ||
          existing.name !== rp.name ||
          existing.icon !== rp.icon ||
          existing.background !== rp.background ||
          existing.archived !== rp.archived ||
          existing.workDir !== workDir ||
          (existing.repoHint || "") !== (rp.repoHint || "")
        ) {
          changed = true;
        }
        projectMap.set(rp.id, {
          ...rp,
          workDir,
          writeDirs,
        });
      } else if (!existing.workDir && input.matchedRepos) {
        const effectiveHint = (existing.repoHint || rp.repoHint || "").trim().toLowerCase();
        const autoDir = effectiveHint ? input.matchedRepos[effectiveHint] : undefined;
        if (autoDir) {
          nextLocalPaths[rp.id] = { workDir: autoDir, writeDirs: [...(existing.writeDirs || [])] };
          projectMap.set(rp.id, {
            ...existing,
            workDir: autoDir,
            ...(existing.repoHint || !rp.repoHint ? {} : { repoHint: rp.repoHint }),
          });
          changed = true;
        }
      }
    }

    for (const rr of remote.requirements || []) {
      const delTs = rr.deletedAt || nextDeletedReq[rr.id];
      if (delTs && isoNewerOrEqual(delTs, rr.updatedAt)) {
        if (!nextDeletedReq[rr.id] || isoNewerOrEqual(delTs, nextDeletedReq[rr.id])) {
          nextDeletedReq[rr.id] = delTs;
        }
        continue;
      }
      const existing = reqMap.get(rr.id);
      if (!existing || isoNewerOrEqual(rr.updatedAt, existing.updatedAt)) {
        if (
          !existing ||
          existing.updatedAt !== rr.updatedAt ||
          existing.groupId !== rr.groupId ||
          existing.title !== rr.title ||
          existing.status !== rr.status
        ) {
          changed = true;
        }
        reqMap.set(rr.id, { ...rr });
      }
    }

    for (const [k, v] of Object.entries(remote.chatSystemPrompts || {})) {
      if (!(k in nextPrompts) && v) {
        nextPrompts[k] = v;
        changed = true;
      }
    }
    for (const [k, v] of Object.entries(remote.includeProjectBgByChat || {})) {
      if (!(k in nextIncludeBg)) {
        nextIncludeBg[k] = v;
        changed = true;
      }
    }
    for (const [k, v] of Object.entries(remote.shareGroupContextByChat || {})) {
      if (!(k in nextShareCtx)) {
        nextShareCtx[k] = v;
        changed = true;
      }
    }
    for (const [k, v] of Object.entries(remote.peerReplyPolicyByChat || {})) {
      if (!(k in nextPeerPolicy)) {
        nextPeerPolicy[k] = v;
        changed = true;
      }
    }
  }

  // Apply project & requirement tombstones against any surviving local records
  for (const [projId, delTs] of Object.entries(nextDeletedProj)) {
    const p = projectMap.get(projId);
    if (p && isoNewerOrEqual(delTs, p.updatedAt)) {
      projectMap.delete(projId);
      changed = true;
    }
  }
  for (const [reqId, delTs] of Object.entries(nextDeletedReq)) {
    const r = reqMap.get(reqId);
    if (r && isoNewerOrEqual(delTs, r.updatedAt)) {
      reqMap.delete(reqId);
      changed = true;
    }
  }
  for (const [reqId, r] of Array.from(reqMap.entries())) {
    if (!projectMap.has(r.projectId) && nextDeletedProj[r.projectId]) {
      reqMap.delete(reqId);
      changed = true;
    }
  }

  // Collect deleted topic chatIds across local and remote states (BUG-03)
  const deadChatIds = new Set<string>();
  for (const r of input.localRequirements) {
    if (!reqMap.has(r.id) && (nextDeletedReq[r.id] || nextDeletedProj[r.projectId])) {
      deadChatIds.add(r.chatId);
    }
  }
  for (const rs of input.remoteStates) {
    for (const rr of rs.requirements || []) {
      if (!reqMap.has(rr.id) && (nextDeletedReq[rr.id] || nextDeletedProj[rr.projectId])) {
        deadChatIds.add(rr.chatId);
      }
    }
  }
  const isDeletedChat = (chatId: string): boolean => {
    if (!chatId) return false;
    if (deadChatIds.has(chatId)) return true;
    const { projectId, requirementId } = extractTopicIdsFromChatId(chatId);
    if (projectId && nextDeletedProj[projectId] && !projectMap.has(projectId)) return true;
    if (requirementId && nextDeletedReq[requirementId] && !reqMap.has(requirementId)) return true;
    return false;
  };

  const mergedMemories = mergeProjectMemoriesForSync({
    localMemories: input.localProjectMemories ?? [],
    localDeletedMemories: input.deletedProjectMemories ?? {},
    remoteStates: input.remoteStates,
    deletedProjects: nextDeletedProj,
  });
  if (mergedMemories.changed) {
    changed = true;
  }

  let mergedPeerReviews: Record<string, PeerReviewSessionRecord> = mergePeerReviewsForSync({
    localReviews: input.localPeerReviewsByMessageId,
    deletedMessageTombstones: input.deletedMessages,
    deletedChatIds: deadChatIds,
    isDeletedChat,
  });
  for (const rs of input.remoteStates) {
    if (rs.peerReviewsByMessageId && Object.keys(rs.peerReviewsByMessageId).length > 0) {
      mergedPeerReviews = mergePeerReviewsForSync({
        localReviews: mergedPeerReviews,
        remoteReviews: rs.peerReviewsByMessageId,
        deletedMessageTombstones: input.deletedMessages,
        deletedChatIds: deadChatIds,
        isDeletedChat,
      });
    }
  }
  if (
    JSON.stringify(mergedPeerReviews) !==
    JSON.stringify(input.localPeerReviewsByMessageId || {})
  ) {
    changed = true;
  }

  // BUG-06: Merge cross-device turnAdoptionsByChat & prune deleted topics/projects
  let mergedTurnAdoptions: Record<string, Record<string, TurnAdoptionRecord>> =
    mergeTurnAdoptionsMaps(input.localTurnAdoptionsByChat, undefined);
  for (const rs of input.remoteStates) {
    if (rs.turnAdoptionsByChat && Object.keys(rs.turnAdoptionsByChat).length > 0) {
      mergedTurnAdoptions = mergeTurnAdoptionsMaps(mergedTurnAdoptions, rs.turnAdoptionsByChat);
    }
  }
  for (const cid of Object.keys(mergedTurnAdoptions)) {
    if (isDeletedChat(cid)) {
      delete mergedTurnAdoptions[cid];
    }
  }
  if (
    JSON.stringify(mergedTurnAdoptions) !==
    JSON.stringify(input.localTurnAdoptionsByChat || {})
  ) {
    changed = true;
  }

  // BUG-07: Merge projectModelOverrides & topicModelOverrides with botHandle -> localBotId mapping,
  // model validation, and per-entry LWW timestamps + deletion tombstones so subsequent edits and clears sync.
  const parseOverrideMetaMs = (ts?: string | null): number => {
    if (!ts) return 0;
    const ms = Date.parse(ts);
    return Number.isFinite(ms) ? ms : 0;
  };
  const nextProjectOverrides: Record<string, Record<string, string>> = {};
  for (const [projId, map] of Object.entries(input.localProjectModelOverrides || {})) {
    if (nextDeletedProj[projId] && !projectMap.has(projId)) continue;
    if (map && typeof map === "object" && Object.keys(map).length > 0) {
      nextProjectOverrides[projId] = { ...map };
    }
  }
  const nextProjectOverrideMeta: Record<string, Record<string, ModelOverrideSyncMeta>> = {};
  for (const [projId, map] of Object.entries(input.localProjectModelOverrideMeta || {})) {
    if (nextDeletedProj[projId] && !projectMap.has(projId)) continue;
    if (map && typeof map === "object" && Object.keys(map).length > 0) {
      const copy: Record<string, ModelOverrideSyncMeta> = {};
      for (const [bid, meta] of Object.entries(map)) {
        if (meta && typeof meta.updatedAt === "string") {
          copy[bid] = meta.deleted ? { updatedAt: meta.updatedAt, deleted: true } : { updatedAt: meta.updatedAt };
        }
      }
      if (Object.keys(copy).length > 0) nextProjectOverrideMeta[projId] = copy;
    }
  }
  const nextTopicOverrides: Record<string, Record<string, string>> = {};
  for (const [cid, map] of Object.entries(input.localTopicModelOverrides || {})) {
    if (isDeletedChat(cid)) continue;
    if (map && typeof map === "object" && Object.keys(map).length > 0) {
      nextTopicOverrides[cid] = { ...map };
    }
  }
  const nextTopicOverrideMeta: Record<string, Record<string, ModelOverrideSyncMeta>> = {};
  for (const [cid, map] of Object.entries(input.localTopicModelOverrideMeta || {})) {
    if (isDeletedChat(cid)) continue;
    if (map && typeof map === "object" && Object.keys(map).length > 0) {
      const copy: Record<string, ModelOverrideSyncMeta> = {};
      for (const [bid, meta] of Object.entries(map)) {
        if (meta && typeof meta.updatedAt === "string") {
          copy[bid] = meta.deleted ? { updatedAt: meta.updatedAt, deleted: true } : { updatedAt: meta.updatedAt };
        }
      }
      if (Object.keys(copy).length > 0) nextTopicOverrideMeta[cid] = copy;
    }
  }
  if (input.bots && input.bots.length > 0) {
    const botByHandle = buildBotLookupByHandle(input.bots);
    const botById = new Map(input.bots.map((b) => [b.id, b]));
    const resolveLocalBot = (rawKey: string): BotConfig | undefined =>
      botByHandle[normalizeSyncBotHandle(rawKey)] || botById.get(rawKey);

    const applyRemoteScopedOverrides = (
      targetOverrides: Record<string, Record<string, string>>,
      targetMeta: Record<string, Record<string, ModelOverrideSyncMeta>>,
      scopeId: string,
      remoteMap: Record<string, string> | undefined,
      remoteMetaMap: Record<string, ModelOverrideSyncMeta> | undefined,
    ) => {
      const rawBotKeys = new Set<string>([
        ...Object.keys(remoteMap || {}),
        ...Object.keys(remoteMetaMap || {}),
      ]);
      for (const rawBotKey of rawBotKeys) {
        const localBot = resolveLocalBot(rawBotKey);
        if (!localBot) continue;
        const rMeta = remoteMetaMap?.[rawBotKey];
        const hasRemoteVal = Boolean(
          remoteMap && Object.prototype.hasOwnProperty.call(remoteMap, rawBotKey),
        );
        let candidateDeleted = false;
        let candidateVal: string | null = null;
        let candidateTs = "";
        if (rMeta?.deleted) {
          candidateDeleted = true;
          candidateTs = typeof rMeta.updatedAt === "string" ? rMeta.updatedAt : "";
        } else if (hasRemoteVal) {
          const validModel = validateSyncedModelOverrideForBot(localBot, remoteMap![rawBotKey]);
          if (validModel === null) continue;
          candidateVal = validModel;
          candidateTs = typeof rMeta?.updatedAt === "string" ? rMeta.updatedAt : "";
        } else {
          continue;
        }

        const hasCurVal = Boolean(
          targetOverrides[scopeId] &&
            Object.prototype.hasOwnProperty.call(targetOverrides[scopeId], localBot.id),
        );
        const curMeta = targetMeta[scopeId]?.[localBot.id];
        const hasCur = hasCurVal || Boolean(curMeta);
        const curMs = parseOverrideMetaMs(curMeta?.updatedAt);
        const remMs = parseOverrideMetaMs(candidateTs);

        let remoteWins = false;
        if (!hasCur) {
          remoteWins = true;
        } else if (remMs > curMs) {
          remoteWins = true;
        } else if (remMs === curMs && remMs > 0) {
          const curDeleted = Boolean(curMeta?.deleted && !hasCurVal);
          if (candidateDeleted && !curDeleted) {
            remoteWins = true;
          } else if (!candidateDeleted && !curDeleted) {
            const curVal = targetOverrides[scopeId]?.[localBot.id] ?? "";
            if ((candidateVal ?? "") > curVal) {
              remoteWins = true;
            }
          }
        }

        if (!remoteWins) continue;

        if (candidateDeleted) {
          if (targetOverrides[scopeId]) {
            delete targetOverrides[scopeId][localBot.id];
            if (Object.keys(targetOverrides[scopeId]).length === 0) {
              delete targetOverrides[scopeId];
            }
          }
          if (!targetMeta[scopeId]) targetMeta[scopeId] = {};
          targetMeta[scopeId][localBot.id] = { updatedAt: candidateTs, deleted: true };
        } else {
          if (!targetOverrides[scopeId]) targetOverrides[scopeId] = {};
          targetOverrides[scopeId][localBot.id] = candidateVal!;
          if (candidateTs) {
            if (!targetMeta[scopeId]) targetMeta[scopeId] = {};
            targetMeta[scopeId][localBot.id] = { updatedAt: candidateTs };
          } else if (targetMeta[scopeId]?.[localBot.id]?.deleted) {
            delete targetMeta[scopeId][localBot.id];
            if (Object.keys(targetMeta[scopeId]).length === 0) {
              delete targetMeta[scopeId];
            }
          }
        }
      }
      if (targetOverrides[scopeId] && Object.keys(targetOverrides[scopeId]).length === 0) {
        delete targetOverrides[scopeId];
      }
    };

    for (const rs of input.remoteStates) {
      const projIds = new Set<string>([
        ...Object.keys(rs.projectModelOverrides || {}),
        ...Object.keys(rs.projectModelOverrideMeta || {}),
      ]);
      for (const projId of projIds) {
        if (!projId) continue;
        if (nextDeletedProj[projId] && !projectMap.has(projId)) continue;
        if (!projectMap.has(projId)) continue;
        applyRemoteScopedOverrides(
          nextProjectOverrides,
          nextProjectOverrideMeta,
          projId,
          rs.projectModelOverrides?.[projId],
          rs.projectModelOverrideMeta?.[projId],
        );
      }

      const topicIds = new Set<string>([
        ...Object.keys(rs.topicModelOverrides || {}),
        ...Object.keys(rs.topicModelOverrideMeta || {}),
      ]);
      for (const cid of topicIds) {
        if (!cid) continue;
        if (isDeletedChat(cid)) continue;
        const { requirementId } = extractTopicIdsFromChatId(cid);
        if (requirementId && !reqMap.has(requirementId)) continue;
        applyRemoteScopedOverrides(
          nextTopicOverrides,
          nextTopicOverrideMeta,
          cid,
          rs.topicModelOverrides?.[cid],
          rs.topicModelOverrideMeta?.[cid],
        );
      }
    }
  }
  if (
    JSON.stringify(nextProjectOverrides) !==
      JSON.stringify(input.localProjectModelOverrides || {}) ||
    JSON.stringify(nextTopicOverrides) !==
      JSON.stringify(input.localTopicModelOverrides || {}) ||
    JSON.stringify(nextProjectOverrideMeta) !==
      JSON.stringify(input.localProjectModelOverrideMeta || {}) ||
    JSON.stringify(nextTopicOverrideMeta) !==
      JSON.stringify(input.localTopicModelOverrideMeta || {})
  ) {
    changed = true;
  }

  return {
    projects: Array.from(projectMap.values()),
    requirements: Array.from(reqMap.values()),
    projectMemories: mergedMemories.memories,
    peerReviewsByMessageId: mergedPeerReviews,
    turnAdoptionsByChat: mergedTurnAdoptions,
    projectModelOverrides: nextProjectOverrides,
    topicModelOverrides: nextTopicOverrides,
    projectModelOverrideMeta: nextProjectOverrideMeta,
    topicModelOverrideMeta: nextTopicOverrideMeta,
    localProjectPaths: nextLocalPaths,
    deletedProjects: nextDeletedProj,
    deletedRequirements: nextDeletedReq,
    deletedProjectMemories: mergedMemories.deletedMemories,
    chatSystemPrompts: nextPrompts,
    includeProjectBgByChat: nextIncludeBg,
    shareGroupContextByChat: nextShareCtx,
    peerReplyPolicyByChat: nextPeerPolicy,
    changed,
  };
}

export function buildBotLookupByHandle(bots: BotConfig[]): Record<string, BotConfig> {
  const map: Record<string, BotConfig> = {};
  for (const b of bots) {
    const handle = (b.api?.handle || b.name || "").trim().toLowerCase();
    if (handle && !map[handle]) {
      map[handle] = b;
    }
  }
  return map;
}

const patchFields = [
  "pinned",
  "excludeFromContext",
  "manualExcludeFromContext",
  "summary",
  "summaryMode",
  "useAsContextAnchor",
] as const;

export function applySyncPatch(
  message: ChatMessage,
  patch: NonNullable<SyncOpRecord["patch"]>,
  opId: string,
): ChatMessage {
  const versions = { ...message.syncFieldVersions };
  const result = { ...message, syncFieldVersions: versions };
  let changed = false;
  for (const key of patchFields) {
    if (patch[key] === undefined) continue;
    const prior = versions[key];
    // When no patch has touched this field before, accept the patch even if cross-device
    // clock skew makes patch.updatedAt earlier than message.createdAt.
    if (prior) {
      if (!isoNewerOrEqual(patch.updatedAt, prior.at)) continue;
      if (isoNewerOrEqual(prior.at, patch.updatedAt) && prior.opId >= opId) continue;
    }
    versions[key] = { at: patch.updatedAt, opId };
    Object.assign(result, { [key]: patch[key] });
    changed = true;
  }
  if (!changed) return message;
  if (isoNewerOrEqual(patch.updatedAt, message.updatedAt || message.createdAt)) {
    result.updatedAt = patch.updatedAt;
  }
  return result;
}

// A full row replay must not erase independent patches or unknown/newer extension fields received earlier (P-07).
function preserveMissingExtensionFields(winner: ChatMessage, older: ChatMessage): ChatMessage {
  const wRec = winner as unknown as Record<string, unknown>;
  const oRec = older as unknown as Record<string, unknown>;
  let cloned: Record<string, unknown> | null = null;
  for (const [key, val] of Object.entries(oRec)) {
    if (key === "regenerateRecipientId" || key === "deletedAt" || key === "syncFieldVersions") {
      continue;
    }
    if (val !== undefined && wRec[key] === undefined) {
      if (!cloned) cloned = { ...wRec };
      cloned[key] = val;
    }
  }
  return cloned ? (cloned as unknown as ChatMessage) : winner;
}

function mergeVersionedFields(base: ChatMessage, other: ChatMessage): ChatMessage {
  let merged = preserveMissingExtensionFields(base, other);
  if (
    merged.replyVersions ||
    other.replyVersions ||
    merged.activeVersionId ||
    other.activeVersionId
  ) {
    merged = mergeReplyVersionsUnion(merged, other);
  }
  for (const key of patchFields) {
    const version = other.syncFieldVersions?.[key];
    if (version) {
      merged = applySyncPatch(merged, { [key]: other[key], updatedAt: version.at }, version.opId);
    }
  }
  return merged;
}

// Reconcile a remote-merged row against a live in-memory row that may have received
// concurrent local edits while async SQLite persistence was in flight.
export function reconcileConcurrentMessageUpdate(
  liveMsg: ChatMessage,
  mergedMsg: ChatMessage,
): ChatMessage {
  const liveTs = liveMsg.updatedAt || liveMsg.createdAt;
  const mergedTs = mergedMsg.updatedAt || mergedMsg.createdAt;
  const base = isoNewerOrEqual(mergedTs, liveTs) ? mergedMsg : liveMsg;
  const other = base === mergedMsg ? liveMsg : mergedMsg;
  return mergeVersionedFields(base, other);
}

export function mergeSyncMessages(input: {
  messagesByChat: Record<string, ChatMessage[]>;
  remoteOps: SyncOpRecord[];
  deletedMessageTombstones: Record<string, string>;
  bots: BotConfig[];
  knownPeerReviewIds?: KnownPeerReviewIdLookup;
}): {
  messagesByChat: Record<string, ChatMessage[]>;
  deletedMessageTombstones: Record<string, string>;
  touchedChatIds: string[];
  deferredPatches: SyncOpRecord[];
  upsertedMessages: ChatMessage[];
  deletedIdsByChat: Record<string, string[]>;
} {
  const byChat: Record<string, ChatMessage[]> = {};
  const msgLoc = new Map<string, { chatId: string; index: number }>();
  for (const [chatId, list] of Object.entries(input.messagesByChat)) {
    byChat[chatId] = list.map((m) => ({ ...m }));
    list.forEach((m, index) => msgLoc.set(m.id, { chatId, index }));
  }

  const nextTombstones = { ...input.deletedMessageTombstones };
  const botByHandle = buildBotLookupByHandle(input.bots);
  const touched = new Set<string>();
  const upsertedMap = new Map<string, ChatMessage>();
  const deletedByChatMap: Record<string, Set<string>> = Object.create(null);
  const seenOpIds = new Set<string>();

  const deferredPatches: SyncOpRecord[] = [];
  // Different device files can arrive out of order. Replay base rows first at equal times.
  const time = (op: SyncOpRecord) => Date.parse(
    op.patch?.updatedAt || op.deletedAt || op.message?.updatedAt || op.message?.createdAt || op.createdAt,
  );
  const ordered = [...input.remoteOps].sort((a, b) =>
    time(a) - time(b) || Number(b.op === "upsert_message") - Number(a.op === "upsert_message"),
  );
  for (const op of ordered) {
    if (op.opId) {
      if (seenOpIds.has(op.opId)) continue;
      seenOpIds.add(op.opId);
    }
    if (op.op === "delete_message" && op.targetId) {
      const loc = msgLoc.get(op.targetId);
      if (loc && op.chatId && op.chatId !== loc.chatId) continue;
      const delTs = op.deletedAt || op.createdAt;
      if (!nextTombstones[op.targetId] || isoNewerOrEqual(delTs, nextTombstones[op.targetId])) {
        nextTombstones[op.targetId] = delTs;
      }
      if (!loc && op.chatId) {
        (deletedByChatMap[op.chatId] ??= new Set()).add(op.targetId);
      }
      if (loc) {
        const list = byChat[loc.chatId] || [];
        const existing = list.find((m) => m.id === op.targetId);
        // P-02 / BUG-04: Deletion tombstones unconditionally take precedence over offline edits & regenerations.
        if (existing) {
          byChat[loc.chatId] = list.filter((m) => m.id !== op.targetId);
          msgLoc.delete(op.targetId);
          touched.add(loc.chatId);
          upsertedMap.delete(op.targetId);
          if (!deletedByChatMap[loc.chatId]) deletedByChatMap[loc.chatId] = new Set();
          deletedByChatMap[loc.chatId].add(op.targetId);
        }
      }
      continue;
    }

    if (op.op === "upsert_message" && op.message) {
      const rawMsg = op.message;
      const msgTs = rawMsg.updatedAt || rawMsg.createdAt;
      // P-02: Never resurrect a message that already has a deletion tombstone.
      if (rawMsg.deletedAt || nextTombstones[rawMsg.id]) {
        continue;
      }

      deletedByChatMap[rawMsg.chatId]?.delete(rawMsg.id);
      const handle = (rawMsg.botHandle || "").trim().toLowerCase();
      const matchedBot = handle ? botByHandle[handle] : undefined;
      const { regenerateRecipientId: _dropRemoteApproval, ...cleanRawMsg } = rawMsg;
      // BUG-11: Preserve peer review card identity (`🎭` avatar & review badge sender name)
      // when aligning `botId` / `senderColor` against a local Bot by handle.
      const preserveReviewCardIdentity = isPeerReviewCardMessage(
        cleanRawMsg,
        input.knownPeerReviewIds,
      );
      const aligned: ChatMessage = {
        ...cleanRawMsg,
        seqId: 0,
        ...(matchedBot
          ? {
              botId: matchedBot.id,
              ...(preserveReviewCardIdentity
                ? {}
                : {
                    senderName: matchedBot.name,
                    senderAvatar: matchedBot.avatar,
                  }),
              senderColor: matchedBot.color,
            }
          : {}),
      };

      const loc = msgLoc.get(aligned.id);
      if (!loc) {
        if (!byChat[aligned.chatId]) byChat[aligned.chatId] = [];
        byChat[aligned.chatId].push(aligned);
        msgLoc.set(aligned.id, { chatId: aligned.chatId, index: byChat[aligned.chatId].length - 1 });
        touched.add(aligned.chatId);
        upsertedMap.set(aligned.id, aligned);
      } else {
        const list = byChat[loc.chatId];
        const existing = list.find((m) => m.id === aligned.id);
        if (existing) {
          const next = isoNewerOrEqual(msgTs, existing.updatedAt || existing.createdAt)
            ? mergeVersionedFields(aligned, existing)
            : mergeVersionedFields(existing, aligned);
          if (next !== existing) {
            list[list.indexOf(existing)] = next;
            touched.add(loc.chatId);
            upsertedMap.set(next.id, next);
          }
        }
      }
      continue;
    }

    if (op.op === "patch_message" && op.targetId && op.patch) {
      // P-02 / BUG-10: Drop patches targeting any deleted message immediately instead of deferring forever.
      if (nextTombstones[op.targetId]) {
        continue;
      }
      const loc = msgLoc.get(op.targetId);
      if (!loc) {
        deferredPatches.push(op);
        continue;
      }
      if (op.chatId && op.chatId !== loc.chatId) continue;
      const list = byChat[loc.chatId] || [];
      const idx = list.findIndex((m) => m.id === op.targetId);
      if (idx < 0) continue;
      const existing = list[idx];
      const patched = applySyncPatch(existing, op.patch, op.opId);
      if (patched === existing) continue;
      list[idx] = patched;
      touched.add(loc.chatId);
      upsertedMap.set(patched.id, patched);
    }
  }

  // Second pass: replay any deferred patches whose target message arrived later in the same batch
  // (for example, when cross-device clock skew sorted the patch before the base upsert_message).
  const remainingDeferred: SyncOpRecord[] = [];
  for (const op of deferredPatches) {
    if (!op.targetId || !op.patch) continue;
    if (nextTombstones[op.targetId]) continue;
    const loc = msgLoc.get(op.targetId);
    if (!loc) {
      remainingDeferred.push(op);
      continue;
    }
    if (op.chatId && op.chatId !== loc.chatId) continue;
    const list = byChat[loc.chatId] || [];
    const idx = list.findIndex((m) => m.id === op.targetId);
    if (idx < 0) {
      remainingDeferred.push(op);
      continue;
    }
    const existing = list[idx];
    const patched = applySyncPatch(existing, op.patch, op.opId);
    if (patched !== existing) {
      list[idx] = patched;
      touched.add(loc.chatId);
      upsertedMap.set(patched.id, patched);
    }
  }

  for (const chatId of touched) {
    byChat[chatId].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }

  const deletedIdsByChat: Record<string, string[]> = {};
  for (const [cid, set] of Object.entries(deletedByChatMap)) {
    deletedIdsByChat[cid] = Array.from(set);
  }

  return {
    messagesByChat: byChat,
    deletedMessageTombstones: nextTombstones,
    touchedChatIds: Array.from(touched),
    deferredPatches: remainingDeferred,
    upsertedMessages: Array.from(upsertedMap.values()),
    deletedIdsByChat,
  };
}

/**
 * R-27 (P-07): Reconciles a sync space after client upgrade when legacy watermarks may have
 * already crossed an unknown-event gap or when a long-offline legacy peer returns with stale snapshots.
 * - Branch 1: `availableOpLogs` provided -> full log rescan from offset 0 (idempotent, deletion-priority).
 * - Branch 2: logs unavailable, `trustedFullState` provided -> full state reconciliation (idempotent, deletion-priority).
 * - Branch 3: neither available -> preserves existing local data and retains `anomalyRetained: true`, never claiming success.
 */
export function recoverSyncSpaceAfterUpgrade(params: {
  localMessagesByChat: Record<string, ChatMessage[]>;
  localProjects: ProjectItem[];
  localRequirements: RequirementItem[];
  localProjectPaths: Record<string, LocalProjectPathBinding>;
  deletedMessageTombstones: Record<string, string>;
  deletedProjects: Record<string, string>;
  deletedRequirements: Record<string, string>;
  bots: BotConfig[];
  availableOpLogs?: readonly SyncOpRecord[] | null;
  trustedFullState?: {
    deviceState: SyncDeviceState;
    messagesByChat: Record<string, ChatMessage[]>;
    deletedMessageTombstones?: Record<string, string>;
  } | null;
}): {
  status: "converged_from_logs" | "converged_from_full_state" | "blocked_missing_source";
  anomalyRetained: boolean;
  warning?: string;
  projects: ProjectItem[];
  requirements: RequirementItem[];
  messagesByChat: Record<string, ChatMessage[]>;
  deletedMessageTombstones: Record<string, string>;
  deletedProjects: Record<string, string>;
  deletedRequirements: Record<string, string>;
} {
  const cloneMsgs = (src: Record<string, ChatMessage[]>): Record<string, ChatMessage[]> => {
    const out: Record<string, ChatMessage[]> = {};
    for (const [cid, list] of Object.entries(src)) {
      out[cid] = list
        .filter((m) => !isSuppressedByDeletionTombstone(m, params.deletedMessageTombstones))
        .map((m) => ({ ...m }));
    }
    return out;
  };

  const hasLogs = Array.isArray(params.availableOpLogs) && params.availableOpLogs.length > 0;
  const hasFullState = Boolean(params.trustedFullState && params.trustedFullState.deviceState);

  if (!hasLogs && !hasFullState) {
    return {
      status: "blocked_missing_source",
      anomalyRetained: true,
      warning: msgText("syncRecoveryMissingSource"),
      projects: params.localProjects.map((p) => ({ ...p })),
      requirements: params.localRequirements.map((r) => ({ ...r })),
      messagesByChat: cloneMsgs(params.localMessagesByChat),
      deletedMessageTombstones: { ...params.deletedMessageTombstones },
      deletedProjects: { ...params.deletedProjects },
      deletedRequirements: { ...params.deletedRequirements },
    };
  }

  let nextProjects = params.localProjects.map((p) => ({ ...p }));
  let nextReqs = params.localRequirements.map((r) => ({ ...r }));
  let nextDelProj = { ...params.deletedProjects };
  let nextDelReq = { ...params.deletedRequirements };
  let nextMsgTombstones = { ...params.deletedMessageTombstones };

  if (params.trustedFullState?.deviceState) {
    for (const [id, ts] of Object.entries(params.trustedFullState.deletedMessageTombstones || {})) {
      if (!nextMsgTombstones[id] || isoNewerOrEqual(ts, nextMsgTombstones[id])) {
        nextMsgTombstones[id] = ts;
      }
    }
    const stateMerged = mergeSyncStates({
      localProjects: nextProjects,
      localRequirements: nextReqs,
      localProjectPaths: params.localProjectPaths,
      deletedProjects: nextDelProj,
      deletedRequirements: nextDelReq,
      chatSystemPrompts: {},
      includeProjectBgByChat: {},
      shareGroupContextByChat: {},
      peerReplyPolicyByChat: {},
      remoteStates: [params.trustedFullState.deviceState],
    });
    nextProjects = stateMerged.projects;
    nextReqs = stateMerged.requirements;
    nextDelProj = stateMerged.deletedProjects;
    nextDelReq = stateMerged.deletedRequirements;
  }

  const deadChatIds = new Set<string>();
  const validProjectIds = new Set(nextProjects.map((p) => p.id));
  nextReqs = nextReqs.filter((r) => {
    const reqDel = nextDelReq[r.id] && isoNewerOrEqual(nextDelReq[r.id], r.updatedAt);
    const projDel =
      !validProjectIds.has(r.projectId) && Boolean(nextDelProj[r.projectId]);
    if (reqDel || projDel) {
      deadChatIds.add(r.chatId);
      return false;
    }
    return true;
  });

  // Collect any topic chatIds explicitly tombstoned even if absent from local requirements
  for (const r of params.localRequirements) {
    if (nextDelReq[r.id] || nextDelProj[r.projectId]) {
      deadChatIds.add(r.chatId);
    }
  }
  for (const r of params.trustedFullState?.deviceState.requirements ?? []) {
    if (nextDelReq[r.id] || nextDelProj[r.projectId]) {
      deadChatIds.add(r.chatId);
    }
  }

  let workingMessages = cloneMsgs(params.localMessagesByChat);
  for (const deadCid of deadChatIds) {
    delete workingMessages[deadCid];
  }

  if (hasLogs) {
    const filteredOps = params.availableOpLogs!.filter((op) => {
      const cid = op.chatId || op.message?.chatId || "";
      return !cid || !deadChatIds.has(cid);
    });
    const merged = mergeSyncMessages({
      messagesByChat: workingMessages,
      remoteOps: filteredOps,
      deletedMessageTombstones: nextMsgTombstones,
      bots: params.bots,
    });
    workingMessages = merged.messagesByChat;
    nextMsgTombstones = merged.deletedMessageTombstones;
  } else if (params.trustedFullState) {
    const syntheticOps: SyncOpRecord[] = [];
    for (const [cid, rows] of Object.entries(params.trustedFullState.messagesByChat)) {
      if (deadChatIds.has(cid)) continue;
      for (const m of rows) {
        if (isSuppressedByDeletionTombstone(m, nextMsgTombstones)) continue;
        syntheticOps.push({
          schema: "moonstone.sync_op.v1",
          opId: `reconcile:${cid}:${m.id}:${m.updatedAt || m.createdAt}`,
          deviceId: params.trustedFullState.deviceState.deviceId || "peer",
          createdAt: m.updatedAt || m.createdAt,
          op: "upsert_message",
          targetId: m.id,
          chatId: cid,
          message: m,
        });
      }
    }
    const merged = mergeSyncMessages({
      messagesByChat: workingMessages,
      remoteOps: syntheticOps,
      deletedMessageTombstones: nextMsgTombstones,
      bots: params.bots,
    });
    workingMessages = merged.messagesByChat;
    nextMsgTombstones = merged.deletedMessageTombstones;
  }

  // Final tombstone sweep so deleted records never resurrect across repeated runs
  for (const [cid, list] of Object.entries(workingMessages)) {
    if (deadChatIds.has(cid)) {
      delete workingMessages[cid];
      continue;
    }
    workingMessages[cid] = list.filter(
      (m) => !isSuppressedByDeletionTombstone(m, nextMsgTombstones),
    );
  }

  return {
    status: hasLogs ? "converged_from_logs" : "converged_from_full_state",
    anomalyRetained: false,
    projects: nextProjects,
    requirements: nextReqs,
    messagesByChat: workingMessages,
    deletedMessageTombstones: nextMsgTombstones,
    deletedProjects: nextDelProj,
    deletedRequirements: nextDelReq,
  };
}
