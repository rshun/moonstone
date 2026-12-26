import type {
  PeerReplyContextPolicy,
  PersistedChatDraft,
  ProjectFileEntry,
  ReplyQuote,
} from "@/types/workbench";

export const EMERGENCY_DRAFTS_LS_KEY = "moonstone:composer_drafts:v1";

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage !== null;
  } catch {
    return false;
  }
}

export function isDraftMeaningful(draft: Partial<PersistedChatDraft> | null | undefined): boolean {
  if (!draft) return false;
  if ((draft.text || "").length > 0) return true;
  if ((draft.projectFiles?.length || 0) > 0) return true;
  if ((draft.skillNames?.length || 0) > 0) return true;
  if ((draft.selectedMemoryIds?.length || 0) > 0) return true;
  if ((draft.transientLocalFileNames?.length || 0) > 0) return true;
  if (draft.replyTo && draft.replyTo.messageId) return true;
  return false;
}

export function sanitizePersistedChatDraft(
  raw: Partial<PersistedChatDraft> | null | undefined,
  fallbackChatId?: string,
): PersistedChatDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const chatId = (typeof raw.chatId === "string" ? raw.chatId : fallbackChatId || "").trim();
  if (!chatId) return null;

  const text = typeof raw.text === "string" ? raw.text : "";
  const projectFiles: ProjectFileEntry[] = Array.isArray(raw.projectFiles)
    ? raw.projectFiles
        .filter(
          (pf): pf is ProjectFileEntry =>
            Boolean(pf && typeof pf.relPath === "string" && pf.relPath.trim()),
        )
        .map((pf) => ({
          relPath: pf.relPath.trim(),
          size: Number(pf.size) || 0,
          isImage: Boolean(pf.isImage),
          isText: pf.isText !== false,
        }))
    : [];
  const skillNames = Array.isArray(raw.skillNames)
    ? Array.from(new Set(raw.skillNames.filter((s): s is string => typeof s === "string" && Boolean(s.trim()))))
    : [];
  const selectedMemoryIds = Array.isArray(raw.selectedMemoryIds)
    ? Array.from(
        new Set(
          raw.selectedMemoryIds.filter((s): s is string => typeof s === "string" && Boolean(s.trim())),
        ),
      )
    : [];
  const transientLocalFileNames = Array.isArray(raw.transientLocalFileNames)
    ? Array.from(
        new Set(
          raw.transientLocalFileNames.filter(
            (n): n is string => typeof n === "string" && Boolean(n.trim()),
          ),
        ),
      )
    : [];
  const replyTo: ReplyQuote | null =
    raw.replyTo &&
    typeof raw.replyTo === "object" &&
    typeof raw.replyTo.messageId === "string" &&
    raw.replyTo.messageId.trim()
      ? {
          messageId: raw.replyTo.messageId,
          senderName: typeof raw.replyTo.senderName === "string" ? raw.replyTo.senderName : "",
          excerpt: typeof raw.replyTo.excerpt === "string" ? raw.replyTo.excerpt : "",
          ...(raw.replyTo.quoteOnly ? { quoteOnly: true } : {}),
          ...(typeof raw.replyTo.selectedText === "string"
            ? { selectedText: raw.replyTo.selectedText }
            : {}),
        }
      : null;
  const overridePeerPolicy: PeerReplyContextPolicy | null =
    raw.overridePeerPolicy === "compact" ||
    raw.overridePeerPolicy === "full" ||
    raw.overridePeerPolicy === "latest_only"
      ? raw.overridePeerPolicy
      : null;
  const selectedGroupBotIds = Array.isArray(raw.selectedGroupBotIds)
    ? raw.selectedGroupBotIds.filter((id): id is string => typeof id === "string" && Boolean(id))
    : undefined;
  const updatedAt =
    typeof raw.updatedAt === "string" && raw.updatedAt.trim()
      ? raw.updatedAt
      : new Date().toISOString();

  const normalized: PersistedChatDraft = {
    chatId,
    text,
    projectFiles,
    skillNames,
    ...(selectedMemoryIds.length > 0 ? { selectedMemoryIds } : {}),
    transientLocalFileNames,
    replyTo,
    overridePeerPolicy,
    ...(selectedGroupBotIds ? { selectedGroupBotIds } : {}),
    updatedAt,
  };
  return isDraftMeaningful(normalized) ? normalized : null;
}

export function writeEmergencyDraftsMirror(
  draftsByChat: Readonly<Record<string, PersistedChatDraft>>,
): void {
  if (!hasLocalStorage()) return;
  try {
    const clean: Record<string, PersistedChatDraft> = {};
    for (const [cid, draft] of Object.entries(draftsByChat)) {
      const norm = sanitizePersistedChatDraft(draft, cid);
      if (norm) clean[cid] = norm;
    }
    if (Object.keys(clean).length === 0) {
      localStorage.removeItem(EMERGENCY_DRAFTS_LS_KEY);
    } else {
      localStorage.setItem(EMERGENCY_DRAFTS_LS_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore quota errors on emergency mirror
  }
}

export function readEmergencyDraftsMirror(): Record<string, PersistedChatDraft> {
  if (!hasLocalStorage()) return {};
  try {
    const raw = localStorage.getItem(EMERGENCY_DRAFTS_LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<PersistedChatDraft>>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, PersistedChatDraft> = {};
    for (const [cid, item] of Object.entries(parsed)) {
      const norm = sanitizePersistedChatDraft(item, cid);
      if (norm) out[cid] = norm;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Merges SQLite-persisted drafts with the synchronous crash-recovery mirror (`localStorage`),
 * keeping whichever record per `chatId` has the newer `updatedAt` timestamp, and pruning dead chats.
 */
export function mergePersistedAndEmergencyDrafts(params: {
  persisted?: Readonly<Record<string, Partial<PersistedChatDraft>>> | null;
  emergency?: Readonly<Record<string, Partial<PersistedChatDraft>>> | null;
  isAliveChatId?: (chatId: string) => boolean;
}): Record<string, PersistedChatDraft> {
  const out: Record<string, PersistedChatDraft> = {};
  const consider = (cid: string, raw: Partial<PersistedChatDraft> | undefined) => {
    if (params.isAliveChatId && !params.isAliveChatId(cid)) return;
    const norm = sanitizePersistedChatDraft(raw, cid);
    if (!norm) return;
    const prev = out[cid];
    if (!prev || Date.parse(norm.updatedAt) >= Date.parse(prev.updatedAt)) {
      out[cid] = norm;
    }
  };
  for (const [cid, d] of Object.entries(params.persisted ?? {})) {
    consider(cid, d);
  }
  for (const [cid, d] of Object.entries(params.emergency ?? {})) {
    consider(cid, d);
  }
  return out;
}

export interface ValidatedRestoredDraft {
  text: string;
  validProjectFiles: ProjectFileEntry[];
  skillNames: string[];
  selectedMemoryIds: string[];
  replyTo: ReplyQuote | null;
  overridePeerPolicy: PeerReplyContextPolicy | null;
  selectedGroupBotIds: string[];
  missingAttachmentNames: string[];
}

/**
 * UX-11: Restores a chat-isolated draft and validates every attachment before mounting into Composer.
 * - Transient local OS `File` objects from a previous window/crash session cannot be silently re-opened
 *   and are surfaced in `missingAttachmentNames` so the user is prompted to re-select them.
 * - `@project` file references are verified against the active project `workDir` and `verifyProjectFile`;
 *   missing or moved files are stripped and reported in `missingAttachmentNames`.
 * - Never auto-dispatches or mutates send state.
 */
export async function validateRestoredChatDraft(params: {
  draft: PersistedChatDraft | null | undefined;
  projectWorkDir: string;
  enabledSkillNames?: ReadonlySet<string>;
  verifyProjectFile?: (workDir: string, relPath: string) => Promise<boolean>;
}): Promise<ValidatedRestoredDraft> {
  const norm = sanitizePersistedChatDraft(params.draft);
  if (!norm) {
    return {
      text: "",
      validProjectFiles: [],
      skillNames: [],
      selectedMemoryIds: [],
      replyTo: null,
      overridePeerPolicy: null,
      selectedGroupBotIds: [],
      missingAttachmentNames: [],
    };
  }

  const missing: string[] = [...norm.transientLocalFileNames];
  const validProjectFiles: ProjectFileEntry[] = [];
  const cleanDir = (params.projectWorkDir || "").trim();

  for (const pf of norm.projectFiles) {
    if (!cleanDir) {
      missing.push(pf.relPath);
      continue;
    }
    if (params.verifyProjectFile) {
      let exists = false;
      try {
        exists = await params.verifyProjectFile(cleanDir, pf.relPath);
      } catch {
        exists = false;
      }
      if (!exists) {
        missing.push(pf.relPath);
        continue;
      }
    }
    validProjectFiles.push({ ...pf });
  }

  const validSkills = params.enabledSkillNames
    ? norm.skillNames.filter((s) => params.enabledSkillNames!.has(s))
    : [...norm.skillNames];

  return {
    text: norm.text,
    validProjectFiles,
    skillNames: validSkills,
    selectedMemoryIds: norm.selectedMemoryIds ? [...norm.selectedMemoryIds] : [],
    replyTo: norm.replyTo ? { ...norm.replyTo } : null,
    overridePeerPolicy: norm.overridePeerPolicy ?? null,
    selectedGroupBotIds: norm.selectedGroupBotIds ? [...norm.selectedGroupBotIds] : [],
    missingAttachmentNames: Array.from(new Set(missing)),
  };
}
