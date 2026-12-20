import { msgText } from "../i18n/messages.ts";
import type {
  BotConfig,
  ChatMessage,
  LocalProjectPathBinding,
  PeerReplyContextPolicy,
  ProjectItem,
  RequirementItem,
  SyncConfig,
  SyncDeviceState,
  SyncOpRecord,
  SyncPullResult,
  SystemPromptPreset,
} from "@/types/workbench";

export const CLOUD_PINNED_SUBDIR = "moonstone";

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
  },
): Promise<{ sentOpIds: string[]; outLines: string[] }> {
  const sentOpIds: string[] = [];
  const outLines: string[] = [];
  const seenBatchIds = new Set<string>();
  for (const op of outbox) {
    if (!opts.isStillValid()) {
      throw new SyncEpochAbortedError();
    }
    if (op.opId && seenBatchIds.has(op.opId)) {
      sentOpIds.push(op.opId);
      continue;
    }
    if (op.opId) seenBatchIds.add(op.opId);
    const opWithDev: SyncOpRecord = { ...op, deviceId: opts.deviceId };
    const rawLine = JSON.stringify(opWithDev);
    const encoded = await encodeSyncPayloadForWrite(rawLine, opts);
    sentOpIds.push(op.opId);
    outLines.push(encoded);
  }
  return { sentOpIds, outLines };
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
  msg: Pick<ChatMessage, "id" | "createdAt" | "updatedAt">,
  deletedMessageTombstones: Record<string, string>,
): boolean {
  const tomb = deletedMessageTombstones[msg.id];
  if (!tomb) return false;
  return isoNewerOrEqual(tomb, msg.updatedAt || msg.createdAt);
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
  const confirmedWatermarks: Record<string, number> = { ...(input.initialWatermarks || {}) };
  const decodedOps: SyncOpRecord[] = [];
  const blockedSet = new Set<string>();
  const warningSet = new Set<string>();

  const entries = input.pull.remoteOpEntries;
  if (Array.isArray(entries) && entries.length > 0) {
    for (const entry of entries) {
      const wmKey = entry.watermarkKey;
      if (blockedSet.has(wmKey)) {
        continue;
      }
      let line = entry.rawLine;
      if (isEncryptedSyncEnvelope(line)) {
        if (!input.passphrase) {
          blockedSet.add(wmKey);
          warningSet.add(msgText("encryptedMessagesDetectedEnterTheSyncPassphrase"));
          continue;
        }
        try {
          line = await decryptSyncEnvelope(line, input.passphrase);
        } catch {
          blockedSet.add(wmKey);
          warningSet.add(msgText("incorrectPassphraseOrDecryptionFailedForLog", wmKey));
          continue;
        }
      }
      try {
        const op = JSON.parse(line) as SyncOpRecord;
        if (op?.schema === "moonstone.sync_op.v1" || op?.schema === "mayflower.sync_op.v1") {
          decodedOps.push(op);
        }
      } catch {
        // Malformed plaintext/decrypted JSON object: safe to advance past corrupt non-encrypted line
      }
      confirmedWatermarks[wmKey] = entry.nextOffset;
    }

    for (const [wmKey, endOffset] of Object.entries(input.pull.newWatermarks || {})) {
      if (!blockedSet.has(wmKey) && typeof endOffset === "number") {
        confirmedWatermarks[wmKey] = Math.max(confirmedWatermarks[wmKey] ?? 0, endOffset);
      }
    }
  } else {
    let hadUndecryptable = false;
    for (const rawOpLine of input.pull.remoteOps || []) {
      let line = rawOpLine;
      if (isEncryptedSyncEnvelope(line)) {
        if (!input.passphrase) {
          hadUndecryptable = true;
          warningSet.add(msgText("encryptedMessagesDetectedEnterTheSyncPassphrase"));
          break;
        }
        try {
          line = await decryptSyncEnvelope(line, input.passphrase);
        } catch {
          hadUndecryptable = true;
          warningSet.add(msgText("incorrectPassphraseOrRemoteDecryptionFailedSync"));
          break;
        }
      }
      try {
        const op = JSON.parse(line) as SyncOpRecord;
        if (op?.schema === "moonstone.sync_op.v1" || op?.schema === "mayflower.sync_op.v1") {
          decodedOps.push(op);
        }
      } catch {
        // Skip malformed non-encrypted JSON line
      }
    }
    if (!hadUndecryptable) {
      Object.assign(confirmedWatermarks, input.pull.newWatermarks || {});
    }
  }

  return {
    decodedOps,
    confirmedWatermarks,
    blockedFiles: Array.from(blockedSet),
    warnings: Array.from(warningSet),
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
  peerReplyPolicyByChat?: Record<string, PeerReplyContextPolicy>;
  promptPresets?: SystemPromptPreset[];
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
    projectModelOverrides: input.projectModelOverrides ? { ...input.projectModelOverrides } : {},
    topicModelOverrides: input.topicModelOverrides ? { ...input.topicModelOverrides } : {},
    peerReplyPolicyByChat: input.peerReplyPolicyByChat ? { ...input.peerReplyPolicyByChat } : {},
    promptPresets: input.promptPresets ? input.promptPresets.map((p) => ({ ...p })) : [],
  };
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
  localProjectPaths: Record<string, LocalProjectPathBinding>;
  deletedProjects: Record<string, string>;
  deletedRequirements: Record<string, string>;
  chatSystemPrompts: Record<string, string>;
  includeProjectBgByChat: Record<string, boolean>;
  shareGroupContextByChat: Record<string, boolean>;
  peerReplyPolicyByChat: Record<string, PeerReplyContextPolicy>;
  changed: boolean;
}

export function mergeSyncStates(input: {
  localProjects: ProjectItem[];
  localRequirements: RequirementItem[];
  localProjectPaths: Record<string, LocalProjectPathBinding>;
  deletedProjects: Record<string, string>;
  deletedRequirements: Record<string, string>;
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
        if (!existing || existing.updatedAt !== rp.updatedAt || existing.name !== rp.name || existing.background !== rp.background || existing.archived !== rp.archived) {
          changed = true;
        }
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
        projectMap.set(rp.id, {
          ...rp,
          workDir,
          writeDirs,
        });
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
        if (!existing || existing.updatedAt !== rr.updatedAt || existing.title !== rr.title || existing.status !== rr.status) {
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

  return {
    projects: Array.from(projectMap.values()),
    requirements: Array.from(reqMap.values()),
    localProjectPaths: nextLocalPaths,
    deletedProjects: nextDeletedProj,
    deletedRequirements: nextDeletedReq,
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

const patchFields = ["pinned", "excludeFromContext", "summary", "summaryMode", "useAsContextAnchor"] as const;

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

// A full row replay must not erase independent patches received earlier.
function mergeVersionedFields(base: ChatMessage, other: ChatMessage): ChatMessage {
  for (const key of patchFields) {
    const version = other.syncFieldVersions?.[key];
    if (version) {
      base = applySyncPatch(base, { [key]: other[key], updatedAt: version.at }, version.opId);
    }
  }
  return base;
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
        if (existing && isoNewerOrEqual(delTs, existing.updatedAt || existing.createdAt)) {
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
      const tombTs = rawMsg.deletedAt || nextTombstones[rawMsg.id];
      if (tombTs && isoNewerOrEqual(tombTs, msgTs)) {
        continue;
      }

      deletedByChatMap[rawMsg.chatId]?.delete(rawMsg.id);
      const handle = (rawMsg.botHandle || "").trim().toLowerCase();
      const matchedBot = handle ? botByHandle[handle] : undefined;
      const { regenerateRecipientId: _dropRemoteApproval, ...cleanRawMsg } = rawMsg;
      const aligned: ChatMessage = {
        ...cleanRawMsg,
        seqId: 0,
        ...(matchedBot
          ? {
              botId: matchedBot.id,
              senderName: matchedBot.name,
              senderAvatar: matchedBot.avatar,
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
      const loc = msgLoc.get(op.targetId);
      if (!loc) {
        const tomb = nextTombstones[op.targetId];
        if (!tomb || !isoNewerOrEqual(tomb, op.patch.updatedAt)) deferredPatches.push(op);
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
    const tomb = nextTombstones[op.targetId];
    if (tomb && isoNewerOrEqual(tomb, op.patch.updatedAt)) continue;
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
