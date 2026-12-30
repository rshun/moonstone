<script setup lang="ts">
import { quoteSender } from "@/i18n/messages";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import { useI18n, type I18nKey } from "@/i18n";
import { isDirect, stripAttachmentTextBlocks } from "@/services/apiChat";
import { getMessageVersions, getViewingVersion } from "@/services/replyVersions";
import {
  formatConfirmedDocPromptBody,
  isPdfOrDocxFile,
} from "@/services/docExtract";
import { mergePreservingComposerInput } from "@/services/peerReview";
import {
  BUILTIN_PROMPT_VARIABLES,
  formatPromptVarToken,
  hasPromptVariables,
  resolvePromptTemplate,
} from "@/services/promptVariables";
import { CONTEXT_BUDGET_PRESETS, type ContextPlanResult } from "@/services/contextPipeline";
import {
  createSingleUseSnapshotApproval,
  type BotSendSnapshot,
  type PreviewSourceItem,
} from "@/services/contextPreview";
import { BUILT_IN_QUICK_SNIPPETS } from "@/services/workspace";
import { useWorkbenchStore } from "@/stores/workbench";
import type {
  BotConfig,
  ContextBudgetPreset,
  GitContextSnapshot,
  PeerReplyContextPolicy,
  ProjectFileEntry,
  ProjectMemoryItem,
} from "@/types/workbench";
import { formatBytes } from "@/utils/id";
import { getGitBranchNative, getGitContextNative, listProjectFilesNative } from "@/utils/nativeBridge";

interface SlashCommandItem {
  name: string;
  args?: string;
  icon: string;
  descKey: I18nKey;
  groupOnly?: boolean;
  needsArg?: boolean;
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  { name: "new", icon: "✨", descKey: "cmd.new.desc" },
  { name: "report", icon: "📋", descKey: "cmd.report.desc" },
  { name: "compact", icon: "🗜", descKey: "cmd.compact.desc" },
  { name: "git", icon: "🔀", descKey: "cmd.git.desc" },
  { name: "stop", icon: "⏹️", descKey: "cmd.stop.desc" },
];

const BUDGET_LABEL_KEYS: Record<ContextBudgetPreset, I18nKey> = {
  compact: "composer.budgetCompact",
  standard: "composer.budgetStandard",
  large: "composer.budgetLarge",
  max: "composer.budgetMax",
};

const emit = defineEmits<{
  (e: "open-group-modal"): void;
}>();

const store = useWorkbenchStore();
const { t, locale } = useI18n();
const composerWrapRef = ref<HTMLElement | null>(null);
const textareaRef = ref<HTMLTextAreaElement | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);

const inputText = ref("");
const cursorPos = ref(0);
const stagedFiles = ref<File[]>([]);
const stagedProjectFiles = ref<ProjectFileEntry[]>([]);
const projectFileResults = ref<ProjectFileEntry[]>([]);
const loadingProjectFiles = ref(false);
const isDragging = ref(false);
const isSending = ref(false);
let fileSearchTimer: number | null = null;
let fileSearchSeq = 0;

const plusMenuOpen = ref(false);
const manualCmdMenuOpen = ref(false);
const skillMenuOpen = ref(false);
const memoryMenuOpen = ref(false);
const snippetsMenuOpen = ref(false);
const newSnippetTitle = ref("");
const newSnippetContent = ref("");
const pendingVarSnippet = ref<{ title: string; content: string } | null>(null);
const snippetVarOverrides = reactive<Record<string, string>>({});
const capturedSelectionForSnippet = ref("");
const snippetCandidateFiles = ref<ProjectFileEntry[]>([]);
const skillSearchQuery = ref("");
const memorySearchQuery = ref("");
const slashDismissed = ref(false);
const selectedCmdIndex = ref(0);
const selectedMentionIndex = ref(0);

// v0.7.0 Context Meter, Peer Policy Override & Git Readonly Context state
const overridePeerPolicy = ref<PeerReplyContextPolicy | null>(null);
const contextPlanPreview = ref<ContextPlanResult | null>(null);
const contextPopoverOpen = ref(false);
const contextPopoverRef = ref<HTMLElement | null>(null);
const contextTriggerRef = ref<HTMLElement | null>(null);
const previewSelectedBotId = ref("");
const previewLoading = ref(false);
const previewRefreshedOnDrift = ref(false);
const expandedPreviewItemIds = ref<Record<string, boolean>>({});
const expandedUnverifiedReportId = ref<string | null>(null);
let contextMeterTimer: number | null = null;
let previewRefreshSeq = 0;

const gitPopoverOpen = ref(false);
const gitLoading = ref(false);
const gitError = ref("");
const gitKind = ref<"status" | "diff" | "diff_staged" | "log">("diff");
const gitSnapshot = ref<GitContextSnapshot | null>(null);
const selectedGitPaths = ref<string[]>([]);
const activeGitBranch = ref("");
let gitBranchReqSeq = 0;

async function refreshActiveGitBranch(): Promise<void> {
  const dir = activeWorkDir.value;
  const seq = ++gitBranchReqSeq;
  if (!dir) {
    activeGitBranch.value = "";
    return;
  }
  const branch = await getGitBranchNative(dir);
  if (seq === gitBranchReqSeq) {
    activeGitBranch.value = branch || "";
  }
}

// Strict IME composition tracking for stable Chinese input focus & Enter handling
const isComposing = ref(false);
let lastCompositionEndAt = 0;

const isTopicChat = computed(
  () => store.activeTarget?.kind === "requirement" && Boolean(store.activeProject),
);
const isGroupChat = computed(() => store.activeTarget?.kind === "requirement" && !store.isPrivate);
const activeWorkDir = computed(() =>
  store.activeTarget?.kind === "requirement" ? store.activeProject?.workDir?.trim() || "" : "",
);
const drafts = new Map<
  string,
  {
    text: string;
    files: File[];
    projectFiles: ProjectFileEntry[];
    skillNames: string[];
    memoryIds: string[];
  }
>();
const selectedGroupBotIds = ref<string[]>([]);
const selectedSkillNames = ref<string[]>([]);
const selectedMemoryIds = ref<string[]>([]);

const memoryTargetBotIds = computed<string[] | undefined>(() =>
  isGroupChat.value && selectedGroupBotIds.value.length > 0
    ? [...selectedGroupBotIds.value]
    : undefined,
);

const availableProjectMemories = computed<ProjectMemoryItem[]>(() => {
  if (!isTopicChat.value) return [];
  return store.searchActiveProjectMemories({
    query: memorySearchQuery.value,
    targetBotIds: memoryTargetBotIds.value,
    limit: 50,
  });
});

const stagedProjectMemories = computed<ProjectMemoryItem[]>(() => {
  if (!isTopicChat.value || !store.activeProject || selectedMemoryIds.value.length === 0) {
    return [];
  }
  const byId = new Map(
    store.getMemoriesForProject(store.activeProject.id).map((m) => [m.id, m]),
  );
  return selectedMemoryIds.value
    .map((id) => byId.get(id))
    .filter((m): m is ProjectMemoryItem => Boolean(m && m.status === "active"));
});

const activeStagedExtractedDocs = computed(() =>
  store.activeChatId ? store.getStagedExtractedDocs(store.activeChatId) : [],
);

const stagedExtractedDocsSignature = computed(() =>
  activeStagedExtractedDocs.value
    .map((d) => `${d.id}:${d.charCount}:${d.confirmedAt}`)
    .join("|"),
);

const projectMemoriesSignature = computed(() => {
  if (!isTopicChat.value || !store.activeProject) return "";
  return store
    .getMemoriesForProject(store.activeProject.id)
    .map((m) => `${m.id}:${m.status}:${m.injectionMode}:${m.updatedAt}`)
    .join("|");
});

const enabledSkills = computed(() => store.skills.filter((s) => s.enabled));
const filteredSkills = computed(() => {
  const q = skillSearchQuery.value.trim().toLowerCase();
  if (!q) return enabledSkills.value;
  return enabledSkills.value.filter(
    (s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q),
  );
});

const allQuickSnippets = computed(() => [
  ...store.quickSnippets.map((s) => ({
    id: s.id,
    title: s.title,
    content: s.content,
    builtin: false,
  })),
  ...BUILT_IN_QUICK_SNIPPETS.map((s) => ({
    id: s.id,
    title: locale.value === "en" ? s.titleEn : s.titleZh,
    content: s.content,
    builtin: true,
  })),
]);

type ComposerPopoverKind = "plus" | "slash" | "skill" | "memory" | "snippets" | "context" | "git";

function closeAllComposerPopovers(except?: ComposerPopoverKind): void {
  if (except !== "plus") plusMenuOpen.value = false;
  if (except !== "slash") manualCmdMenuOpen.value = false;
  if (except !== "skill") skillMenuOpen.value = false;
  if (except !== "memory") memoryMenuOpen.value = false;
  if (except !== "snippets") snippetsMenuOpen.value = false;
  if (except !== "context") contextPopoverOpen.value = false;
  if (except !== "git") gitPopoverOpen.value = false;
}

function captureSelectionBeforeSnippetMenu(): void {
  const winSel = typeof window !== "undefined" ? window.getSelection()?.toString().trim() || "" : "";
  const ta = textareaRef.value;
  const taSel =
    ta && ta.selectionEnd > ta.selectionStart
      ? inputText.value.slice(ta.selectionStart, ta.selectionEnd).trim()
      : "";
  capturedSelectionForSnippet.value =
    winSel ||
    taSel ||
    store.replyDraft?.selectedText?.trim() ||
    store.replyDraft?.excerpt?.trim() ||
    "";
}

function toggleSnippetsMenu(): void {
  const next = !snippetsMenuOpen.value;
  closeAllComposerPopovers(next ? "snippets" : undefined);
  snippetsMenuOpen.value = next;
  pendingVarSnippet.value = null;
  for (const k of Object.keys(snippetVarOverrides)) {
    delete snippetVarOverrides[k];
  }
}

const resolvedPendingSnippet = computed(() => {
  if (!pendingVarSnippet.value) return null;
  return resolvePromptTemplate(
    pendingVarSnippet.value.content,
    {
      project: store.activeProject?.name || "",
      topic: store.activeRequirement?.title || "",
      branch: activeGitBranch.value,
      selection: capturedSelectionForSnippet.value,
      files: stagedProjectFiles.value.map((pf) => pf.relPath),
      workDir: activeWorkDir.value,
    },
    snippetVarOverrides,
  );
});

async function handleSelectSnippet(sn: { title: string; content: string }): Promise<void> {
  if (!hasPromptVariables(sn.content)) {
    insertSnippet(sn.content);
    return;
  }
  for (const k of Object.keys(snippetVarOverrides)) {
    delete snippetVarOverrides[k];
  }
  pendingVarSnippet.value = { title: sn.title, content: sn.content };
  if (activeWorkDir.value) {
    await refreshActiveGitBranch();
    snippetCandidateFiles.value = await listProjectFilesNative(activeWorkDir.value, "", 12)
      .then((list) => list.filter((f) => f.isText))
      .catch(() => []);
  } else {
    snippetCandidateFiles.value = [];
  }
}

function toggleSnippetQuickFile(relPath: string): void {
  const cur = (snippetVarOverrides.files || "")
    .split(/[\r\n,;]+/)
    .map((s) => s.replace(/^@+/, "").trim())
    .filter(Boolean);
  const idx = cur.indexOf(relPath);
  if (idx >= 0) cur.splice(idx, 1);
  else cur.push(relPath);
  snippetVarOverrides.files = cur.join(", ");
}

function isSnippetFilePicked(relPath: string): boolean {
  const cur = (snippetVarOverrides.files || "")
    .split(/[\r\n,;]+/)
    .map((s) => s.replace(/^@+/, "").trim())
    .filter(Boolean);
  return cur.includes(relPath);
}

function confirmInsertVariableSnippet(): void {
  const res = resolvedPendingSnippet.value;
  if (!res) return;
  if (res.unboundNames.length > 0) {
    store.showToast(
      t("presetModal.varsUnboundWarn", {
        names: res.unboundNames.map((n) => `{{${n}}}`).join(", "),
      }),
      3800,
    );
    return;
  }
  slashDismissed.value = true;
  pendingVarSnippet.value = null;
  insertSnippet(res.expandedText);
}

function insertVarTokenToNewSnippet(varName: string): void {
  const token = `{{${varName}}}`;
  newSnippetContent.value = newSnippetContent.value
    ? `${newSnippetContent.value} ${token}`
    : token;
}

function toggleContextPopover(): void {
  const next = !contextPopoverOpen.value;
  closeAllComposerPopovers(next ? "context" : undefined);
  contextPopoverOpen.value = next;
  if (next) {
    previewRefreshedOnDrift.value = false;
    expandedPreviewItemIds.value = {};
    expandedUnverifiedReportId.value = null;
    void refreshImmutableSendPreview(false);
  } else {
    store.disposeSendPreviewSession();
  }
}

const activePreviewBundle = computed(() => store.activeSendPreviewBundle);

const previewTargetBots = computed<BotSendSnapshot[]>(() => {
  const b = activePreviewBundle.value;
  if (!b) return [];
  return b.targetBotIds.map((id) => b.byBotId[id]).filter(Boolean);
});

const activeBotSnapshot = computed<BotSendSnapshot | null>(() => {
  const list = previewTargetBots.value;
  if (list.length === 0) return null;
  const matched = list.find((s) => s.botId === previewSelectedBotId.value);
  return matched ?? list[0];
});

async function refreshImmutableSendPreview(fromDrift: boolean): Promise<void> {
  if (!contextPopoverOpen.value || !store.activeChatId) return;
  const seq = ++previewRefreshSeq;
  previewLoading.value = true;
  try {
    const bundle = await store.openOrRefreshSendPreview({
      chatId: store.activeChatId,
      rawText: inputText.value,
      stagedFiles: [...stagedFiles.value],
      stagedProjectFiles: [...stagedProjectFiles.value],
      activeSkillNames:
        selectedSkillNames.value.length > 0 ? [...selectedSkillNames.value] : undefined,
      selectedMemoryIds:
        isTopicChat.value && selectedMemoryIds.value.length > 0
          ? [...selectedMemoryIds.value]
          : undefined,
      explicitTargetBotIds:
        isGroupChat.value && selectedGroupBotIds.value.length > 0
          ? [...selectedGroupBotIds.value]
          : undefined,
      dispatchMode: store.multiBotDispatchMode,
      overridePeerPolicy: overridePeerPolicy.value ?? undefined,
    });
    if (seq !== previewRefreshSeq) return;
    if (bundle && bundle.targetBotIds.length > 0) {
      if (!bundle.targetBotIds.includes(previewSelectedBotId.value)) {
        previewSelectedBotId.value = bundle.targetBotIds[0];
      }
      if (fromDrift) {
        previewRefreshedOnDrift.value = true;
      }
    }
  } finally {
    if (seq === previewRefreshSeq) {
      previewLoading.value = false;
    }
  }
}

function togglePreviewItemExpand(itemId: string): void {
  expandedPreviewItemIds.value = {
    ...expandedPreviewItemIds.value,
    [itemId]: !expandedPreviewItemIds.value[itemId],
  };
}

function previewStatusLabel(item: PreviewSourceItem): string {
  if (item.required) return t("sendPreview.statusRequired");
  switch (item.statusTag) {
    case "included":
    case "included_full":
    case "current_turn":
      return t("sendPreview.statusIncluded");
    case "included_compacted":
      return t("sendPreview.statusCompacted");
    case "excluded_temp_turn":
    case "excluded_manual":
      return t("sendPreview.statusExcludedTemp");
    case "excluded_persistent":
      return t("sendPreview.statusExcludedPersist");
    case "excluded_share_scope":
      return t("sendPreview.statusExcludedScope");
    case "excluded_peer_policy":
      return t("sendPreview.statusExcludedPolicy");
    case "trimmed_budget_tokens":
      return t("sendPreview.statusTrimmedBudget");
    case "trimmed_max_messages":
      return t("sendPreview.statusTrimmedCount");
    case "trimmed_safe_bytes":
      return t("sendPreview.statusTrimmedBytes");
    case "trimmed_quote_only":
      return t("sendPreview.statusTrimmedQuoteOnly");
    case "included_explicit":
      return t("sendPreview.statusMemoryExplicit");
    case "included_always":
      return t("sendPreview.statusMemoryAlways");
    case "deduped_with_project_bg":
      return t("sendPreview.statusMemoryDedupedBg");
    case "blocked_superseded_conflict":
      return t("sendPreview.statusBlockedSuperseded");
    case "blocked_unverified_report":
    case "excluded_tainted_source":
      return t("sendPreview.statusBlockedReport");
    case "retained_unverified_report":
      return t("sendPreview.statusRetainedReport");
    case "pending_generation":
      return t("sendPreview.pendingSeqBadge", { name: item.label });
    default:
      return item.statusTag;
  }
}

function insertSnippet(content: string): void {
  const el = textareaRef.value;
  const start = el?.selectionStart ?? cursorPos.value ?? inputText.value.length;
  const end = el?.selectionEnd ?? start;
  const before = inputText.value.slice(0, start);
  const after = inputText.value.slice(end);
  const sep = before.length > 0 && !before.endsWith("\n") && !before.endsWith(" ") ? "\n" : "";
  const nextVal = `${before}${sep}${content}${after}`;
  inputText.value = nextVal;
  const nextCursor = before.length + sep.length + content.length;
  cursorPos.value = nextCursor;
  snippetsMenuOpen.value = false;
  void nextTick(() => {
    const ta = textareaRef.value;
    if (ta) {
      ta.focus();
      ta.setSelectionRange(nextCursor, nextCursor);
    }
  });
}

async function handleAddSnippet(): Promise<void> {
  const cleanTitle = newSnippetTitle.value.trim();
  const cleanContent = newSnippetContent.value.trim();
  if (!cleanTitle || !cleanContent) return;
  await store.saveQuickSnippet({ title: cleanTitle, content: cleanContent });
  newSnippetTitle.value = "";
  newSnippetContent.value = "";
}

function toggleSkillMenu(): void {
  const next = !skillMenuOpen.value;
  closeAllComposerPopovers(next ? "skill" : undefined);
  skillMenuOpen.value = next;
  if (skillMenuOpen.value) {
    skillSearchQuery.value = "";
  }
}

function toggleSkillSelection(name: string): void {
  const idx = selectedSkillNames.value.indexOf(name);
  if (idx >= 0) {
    selectedSkillNames.value.splice(idx, 1);
  } else {
    selectedSkillNames.value.push(name);
  }
}

function removeSelectedSkill(index: number): void {
  selectedSkillNames.value.splice(index, 1);
}

function toggleMemoryMenu(): void {
  const next = !memoryMenuOpen.value;
  closeAllComposerPopovers(next ? "memory" : undefined);
  memoryMenuOpen.value = next;
  if (memoryMenuOpen.value) {
    memorySearchQuery.value = "";
  }
}

function toggleMemorySelection(memoryId: string): void {
  const idx = selectedMemoryIds.value.indexOf(memoryId);
  if (idx >= 0) {
    selectedMemoryIds.value.splice(idx, 1);
  } else {
    selectedMemoryIds.value.push(memoryId);
  }
}

function removeSelectedMemory(memoryId: string): void {
  const idx = selectedMemoryIds.value.indexOf(memoryId);
  if (idx >= 0) {
    selectedMemoryIds.value.splice(idx, 1);
  }
}

function toggleGroupTargetBot(botId: string): void {
  const idx = selectedGroupBotIds.value.indexOf(botId);
  if (idx >= 0) {
    selectedGroupBotIds.value.splice(idx, 1);
  } else {
    selectedGroupBotIds.value.push(botId);
  }
}

function selectAllGroupTargets(): void {
  if (selectedGroupBotIds.value.length === store.groupBots.length) {
    selectedGroupBotIds.value = [];
  } else {
    selectedGroupBotIds.value = store.groupBots.map((b) => b.id);
  }
}

function selectedGroupOrder(botId: string): number {
  return selectedGroupBotIds.value.indexOf(botId);
}

watch(
  () => store.groupBots.map((b) => b.id).join(","),
  () => {
    const valid = new Set(store.groupBots.map((b) => b.id));
    selectedGroupBotIds.value = selectedGroupBotIds.value.filter((id) => valid.has(id));
  },
);

watch(
  () => store.composerPrefillText,
  (payload) => {
    if (!payload) return;
    if (payload.mode === "append_preserve") {
      inputText.value = mergePreservingComposerInput(inputText.value, payload.text);
    } else {
      inputText.value = payload.text;
    }
    if (Array.isArray(payload.targetBotIds) && isGroupChat.value) {
      const validIds = new Set(store.groupBots.map((b) => b.id));
      const filtered = payload.targetBotIds.filter((id) => validIds.has(id));
      if (filtered.length > 0) {
        selectedGroupBotIds.value = filtered;
      }
    }
    void nextTick(() => {
      const el = textareaRef.value;
      if (el) {
        el.focus();
        el.setSelectionRange(inputText.value.length, inputText.value.length);
      }
    });
  },
);

let restoringChatDraft = false;
let restoreDraftSeq = 0;

function syncCurrentDraftToStore(chatId: string, immediateFlush = false): void {
  if (!chatId || restoringChatDraft) return;
  const chatAlive =
    chatId.startsWith("dm:") || store.requirements.some((r) => r.chatId === chatId);
  if (!chatAlive) return;
  store.upsertChatDraft(
    chatId,
    {
      chatId,
      text: inputText.value,
      projectFiles: stagedProjectFiles.value.map((pf) => ({ ...pf })),
      skillNames: [...selectedSkillNames.value],
      selectedMemoryIds: isTopicChat.value ? [...selectedMemoryIds.value] : undefined,
      transientLocalFileNames: stagedFiles.value.map((f) => f.name),
      replyTo: store.replyDraft ? { ...store.replyDraft } : null,
      overridePeerPolicy: overridePeerPolicy.value,
      selectedGroupBotIds: isGroupChat.value ? [...selectedGroupBotIds.value] : undefined,
    },
    immediateFlush,
  );
}

async function restoreDraftForChat(chatId: string): Promise<void> {
  const seq = ++restoreDraftSeq;
  if (!chatId) {
    restoringChatDraft = true;
    inputText.value = "";
    cursorPos.value = 0;
    stagedFiles.value = [];
    stagedProjectFiles.value = [];
    selectedSkillNames.value = [];
    selectedMemoryIds.value = [];
    overridePeerPolicy.value = null;
    restoringChatDraft = false;
    return;
  }

  // Fast within-session in-memory check (preserves live `File` handles during normal tab switch)
  const memDraft = drafts.get(chatId);
  if (memDraft) {
    drafts.delete(chatId);
    restoringChatDraft = true;
    inputText.value = memDraft.text;
    cursorPos.value = inputText.value.length;
    stagedFiles.value = memDraft.files;
    stagedProjectFiles.value = memDraft.projectFiles;
    selectedSkillNames.value = memDraft.skillNames;
    selectedMemoryIds.value = memDraft.memoryIds;
    restoringChatDraft = false;
    return;
  }

  const restored = await store.restoreValidatedChatDraft(chatId);
  if (seq !== restoreDraftSeq || store.activeChatId !== chatId) return;
  restoringChatDraft = true;
  inputText.value = restored.text;
  cursorPos.value = inputText.value.length;
  stagedFiles.value = [];
  stagedProjectFiles.value = restored.validProjectFiles;
  selectedSkillNames.value = restored.skillNames;
  selectedMemoryIds.value = isTopicChat.value ? [...(restored.selectedMemoryIds || [])] : [];
  overridePeerPolicy.value = restored.overridePeerPolicy;
  if (restored.replyTo) {
    store.replyDraft = restored.replyTo;
  }
  if (isGroupChat.value && restored.selectedGroupBotIds.length > 0) {
    const validBotIds = new Set(store.groupBots.map((b) => b.id));
    selectedGroupBotIds.value = restored.selectedGroupBotIds.filter((id) => validBotIds.has(id));
  }
  restoringChatDraft = false;
}

const replyBarExpanded = ref(false);

const draftQuoteFullText = computed(() => {
  const draft = store.replyDraft;
  if (!draft) return "";
  if (draft.selectedText?.trim()) return draft.selectedText.trim();
  const sourceMsg = draft.messageId
    ? store.activeMessages.find((m) => m.id === draft.messageId)
    : undefined;
  if (sourceMsg) {
    let raw = sourceMsg.text || "";
    if (draft.versionId) {
      const matched = getMessageVersions(sourceMsg).find((v) => v.versionId === draft.versionId);
      if (matched) raw = matched.text;
    } else if (sourceMsg.senderType === "bot") {
      raw = getViewingVersion(sourceMsg, store.viewingVersionByMsgId[sourceMsg.id]).version.text;
    }
    return stripAttachmentTextBlocks(raw).trim() || raw.trim();
  }
  return (draft.excerpt || "").trim();
});

const canExpandDraftQuote = computed(() => {
  const text = draftQuoteFullText.value;
  return Boolean(text && (text.length > 90 || text.includes("\n")));
});

watch(
  () => `${store.replyDraft?.messageId ?? ""}:${store.replyDraft?.selectedText ?? ""}`,
  () => {
    replyBarExpanded.value = false;
  },
);

watch(
  [
    inputText,
    () => stagedFiles.value.map((f) => f.name).join("|"),
    () => stagedProjectFiles.value.map((pf) => pf.relPath).join("|"),
    () => selectedSkillNames.value.join("|"),
    () => selectedMemoryIds.value.join("|"),
    () => store.replyDraft?.messageId ?? "",
    () => Boolean(store.replyDraft?.quoteOnly),
    overridePeerPolicy,
    () => selectedGroupBotIds.value.join("|"),
  ],
  () => {
    if (restoringChatDraft || !store.activeChatId) return;
    syncCurrentDraftToStore(store.activeChatId, false);
  },
);

watch(() => store.activeChatId, (id, previous) => {
  const prevExists =
    typeof previous === "string" &&
    previous.length > 0 &&
    (previous.startsWith("dm:") || store.requirements.some((r) => r.chatId === previous));
  if (
    previous &&
    prevExists &&
    (inputText.value ||
      stagedFiles.value.length ||
      stagedProjectFiles.value.length ||
      selectedSkillNames.value.length ||
      selectedMemoryIds.value.length)
  ) {
    drafts.set(previous, {
      text: inputText.value,
      files: stagedFiles.value,
      projectFiles: stagedProjectFiles.value,
      skillNames: selectedSkillNames.value,
      memoryIds: selectedMemoryIds.value,
    });
    syncCurrentDraftToStore(previous, true);
  } else if (previous) {
    drafts.delete(previous);
    store.clearChatDraft(previous, true);
  }
  projectFileResults.value = [];
  manualCmdMenuOpen.value = false;
  plusMenuOpen.value = false;
  skillMenuOpen.value = false;
  memoryMenuOpen.value = false;
  snippetsMenuOpen.value = false;
  contextPopoverOpen.value = false;
  gitPopoverOpen.value = false;
  void restoreDraftForChat(id);
}, { immediate: true });

const hasApiOrDirectBot = computed(() => store.chatBots.some((b) => Boolean(b.api)));
const hasLocalAgentBot = computed(() => store.chatBots.some((b) => !b.api));
function isDirectCliBot(bot: BotConfig): boolean {
  return Boolean(bot.api && isDirect(bot.api.provider));
}

const activeDirectCliBots = computed<BotConfig[]>(() => {
  // In group chat, Direct CLI Plan/Build mode badges & toggles live directly on the Multi-AI Compare chips above the composer.
  if (isGroupChat.value) {
    return [];
  }
  return store.activeBot && isDirectCliBot(store.activeBot) ? [store.activeBot] : [];
});

function isDirectBotBuild(bot: BotConfig): boolean {
  return bot.api?.directMode === "build";
}

function directModeToggleLabel(bot: BotConfig): string {
  const short = isDirectBotBuild(bot)
    ? t("composer.opencodeBuildShort")
    : t("composer.opencodePlanShort");
  if (activeDirectCliBots.value.length > 1 || isGroupChat.value) {
    return `${short} · ${bot.name}`;
  }
  return short;
}

async function toggleDirectBotMode(bot: BotConfig): Promise<void> {
  const next = isDirectBotBuild(bot) ? "plan" : "build";
  await store.setDirectBotMode(bot.id, next);
}

const activeMsgSignature = computed(() => {
  const list = store.activeMessages;
  return `${list.length}:${list
    .map(
      (m) =>
        `${m.id}:${m.excludeFromContext ? 1 : 0}:${m.useAsContextAnchor ? 1 : 0}:${m.summary?.length ?? 0}`,
    )
    .join(",")}`;
});

function refreshContextMeterNow(): void {
  if (!hasApiOrDirectBot.value || !store.activeChatId) {
    contextPlanPreview.value = null;
    return;
  }
  const draftFilesNote = stagedFiles.value
    .filter((f) => !f.type.startsWith("image/"))
    .map((f) => t("composer.msg.attachedFile", { name: f.name, size: f.size }))
    .join("\n");
  const draftProjNote = stagedProjectFiles.value
    .map((pf) => t("composer.msg.projectFile", { path: pf.relPath, size: pf.size }))
    .join("\n");
  const draftExtractedDocsNote = activeStagedExtractedDocs.value
    .map((doc) => formatConfirmedDocPromptBody(doc, locale.value))
    .join("\n\n");
  const combinedDraftText = [inputText.value, draftFilesNote, draftProjNote, draftExtractedDocsNote]
    .filter(Boolean)
    .join("\n\n");

  contextPlanPreview.value = store.getContextPlanPreview({
    targetBotIds: isGroupChat.value ? selectedGroupBotIds.value : undefined,
    selectedMemoryIds:
      isTopicChat.value && selectedMemoryIds.value.length > 0
        ? [...selectedMemoryIds.value]
        : undefined,
    overridePeerPolicy: overridePeerPolicy.value ?? undefined,
    draftMessage: {
      text: combinedDraftText,
      replyTo: store.replyDraft ?? undefined,
    },
  });
}

watch(
  [
    () => store.activeChatId,
    hasApiOrDirectBot,
    activeMsgSignature,
    projectMemoriesSignature,
    inputText,
    () => stagedFiles.value.length,
    () => stagedProjectFiles.value.length,
    stagedExtractedDocsSignature,
    () => selectedMemoryIds.value.join(","),
    () => store.replyDraft?.messageId,
    () => store.replyDraft?.quoteOnly,
    () => store.contextBudgetPreset,
    () => store.peerReplyContextPolicy,
    () => (store.activeChatId ? store.peerReplyPolicyByChat[store.activeChatId] : ""),
    () => (store.activeChatId ? store.includeProjectBgByChat[store.activeChatId] : ""),
    () => (store.activeChatId ? store.shareGroupContextByChat[store.activeChatId] : ""),
    () => selectedGroupBotIds.value.join(","),
    overridePeerPolicy,
  ],
  () => {
    if (contextMeterTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(contextMeterTimer);
      contextMeterTimer = null;
    }
    if (!hasApiOrDirectBot.value || !store.activeChatId) {
      contextPlanPreview.value = null;
      return;
    }
    if (typeof window === "undefined") {
      refreshContextMeterNow();
      return;
    }
    contextMeterTimer = window.setTimeout(() => {
      contextMeterTimer = null;
      refreshContextMeterNow();
      if (contextPopoverOpen.value) {
        void refreshImmutableSendPreview(true);
      }
    }, 150);
  },
  { immediate: true },
);

watch(
  () => store.gitContextTriggerSeq,
  (seq) => {
    if (seq > 0) {
      void openGitContextPopover();
    }
  },
);

function formatTokenCount(n: number): string {
  if (!Number.isFinite(n)) return "512KB";
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

const effectiveTurnPolicy = computed<PeerReplyContextPolicy>(() => {
  if (overridePeerPolicy.value !== null) return overridePeerPolicy.value;
  return store.getEffectivePeerReplyPolicy(store.activeChatId);
});

const turnPeerOverrideLabel = computed(() => {
  const pol = effectiveTurnPolicy.value;
  if (pol === "latest_only") return t("composer.ctxPolicyLatest");
  if (pol === "full") return t("composer.ctxPolicyFull");
  return t("composer.ctxPolicySmart");
});

const turnPeerOverrideTitle = computed(() => {
  const pol = effectiveTurnPolicy.value;
  const label =
    pol === "latest_only"
      ? t("sidebar.policy.latest")
      : pol === "full"
        ? t("sidebar.policy.full")
        : t("sidebar.policy.compact");
  return t("composer.ctxPolicyTitle", { label });
});

const showReportAlertInFooter = computed(() => {
  const bd = contextPlanPreview.value?.breakdown;
  if (!bd) return false;
  return bd.usageRatio >= 0.85 || bd.suggestReportForNewBot;
});

const meterTierClass = computed(() => {
  const bd = contextPlanPreview.value?.breakdown;
  if (!bd) return "";
  if (bd.overHardLimit || bd.usageRatio >= 0.9) return "danger";
  if (bd.usageRatio >= 0.75) return "warn";
  return "ok";
});

const composerPlaceholderText = computed(() => {
  if (store.activeBot?.api) {
    return activeWorkDir.value ? t("composer.placeholderApiDir") : t("composer.placeholderApi");
  }
  if (isGroupChat.value) {
    return activeWorkDir.value ? t("composer.placeholderGroup") : t("composer.placeholder");
  }
  return activeWorkDir.value ? t("composer.placeholderDmDir") : t("composer.placeholder");
});

const budgetPresetsList = Object.values(CONTEXT_BUDGET_PRESETS);

function selectBudgetPreset(id: ContextBudgetPreset): void {
  void store.setContextBudgetPreset(id);
}

function cycleTurnPeerPolicyOverride(): void {
  const cur = overridePeerPolicy.value;
  if (cur === null) overridePeerPolicy.value = "latest_only";
  else if (cur === "latest_only") overridePeerPolicy.value = "full";
  else overridePeerPolicy.value = null;
}

const turnPeerOverrideNote = computed(() => {
  return turnPeerOverrideTitle.value;
});

async function loadGitSnapshot(kind: "status" | "diff" | "diff_staged" | "log"): Promise<void> {
  gitKind.value = kind;
  if (!activeWorkDir.value) {
    gitError.value = t("composer.msg.noWorkDir");
    gitSnapshot.value = null;
    selectedGitPaths.value = [];
    return;
  }
  gitLoading.value = true;
  gitError.value = "";
  try {
    const snap = await getGitContextNative(activeWorkDir.value, kind, 10);
    gitSnapshot.value = snap;
    if (snap.branch) {
      activeGitBranch.value = snap.branch;
    }
    selectedGitPaths.value = snap.files.map((f) => f.relPath);
  } catch (err) {
    gitError.value = err instanceof Error ? err.message : typeof err === "string" ? err : t("composer.msg.gitReadFailed");
    gitSnapshot.value = null;
    selectedGitPaths.value = [];
  } finally {
    gitLoading.value = false;
  }
}

async function openGitContextPopover(): Promise<void> {
  const next = !gitPopoverOpen.value;
  closeAllComposerPopovers(next ? "git" : undefined);
  gitPopoverOpen.value = next;
  if (gitPopoverOpen.value) {
    await loadGitSnapshot(gitKind.value);
  }
}

function toggleGitFile(relPath: string): void {
  const idx = selectedGitPaths.value.indexOf(relPath);
  if (idx >= 0) selectedGitPaths.value.splice(idx, 1);
  else selectedGitPaths.value.push(relPath);
}

const selectedGitChars = computed(() => {
  if (!gitSnapshot.value) return 0;
  const sel = new Set(selectedGitPaths.value);
  return gitSnapshot.value.files
    .filter((f) => sel.has(f.relPath))
    .reduce((sum, f) => sum + f.charCount, 0);
});

function mountSelectedGitContext(): void {
  const snap = gitSnapshot.value;
  if (!snap) return;
  const sel = new Set(selectedGitPaths.value);
  const chosen = snap.files.filter((f) => sel.has(f.relPath));
  if (chosen.length === 0) return;

  const titleMap: Record<typeof snap.kind, string> = {
    status: "Git Status",
    diff: t("composer.msg.gitDiffWorktree"),
    diff_staged: t("composer.msg.gitDiffStaged"),
    log: "Git Log",
  };
  const body = chosen.map((f) => f.content).join("\n\n");
  const fenceLang = snap.kind === "diff" || snap.kind === "diff_staged" ? "diff" : "text";
  const block = `${t("composer.msg.gitBlockHeader", { title: titleMap[snap.kind], branch: snap.branch })}\n\`\`\`${fenceLang}\n${body}\n\`\`\``;
  inputText.value = inputText.value.trim() ? `${inputText.value.trim()}\n\n${block}\n` : `${block}\n`;
  gitPopoverOpen.value = false;
  void nextTick(() => textareaRef.value?.focus());
}

// Detect typing `/...` at start of input (single token without spaces yet)
const typedSlashMatch = computed(() => inputText.value.match(/^\/([a-zA-Z0-9_-]*)$/));

const slashQuery = computed(() => {
  if (typedSlashMatch.value) {
    return (typedSlashMatch.value[1] || "").toLowerCase();
  }
  return "";
});

const filteredCommands = computed<SlashCommandItem[]>(() => {
  const q = slashQuery.value;
  return SLASH_COMMANDS.filter((cmd) => {
    if (cmd.groupOnly && !isGroupChat.value) return false;
    if (!q) return true;
    return cmd.name.toLowerCase().includes(q) || t(cmd.descKey).toLowerCase().includes(q);
  });
});

const showCommandPalette = computed(() => {
  if (manualCmdMenuOpen.value) {
    return filteredCommands.value.length > 0;
  }
  if (typedSlashMatch.value && !slashDismissed.value) {
    return filteredCommands.value.length > 0;
  }
  return false;
});

type MentionItem =
  | { kind: "bot"; key: string; bot: BotConfig }
  | { kind: "memory"; key: string; memory: ProjectMemoryItem }
  | { kind: "file"; key: string; file: ProjectFileEntry };

function syncCursor(): void {
  const el = textareaRef.value;
  cursorPos.value = el ? (el.selectionStart ?? inputText.value.length) : inputText.value.length;
}

const mentionMatch = computed(() => {
  const pos = Math.min(cursorPos.value, inputText.value.length);
  const head = inputText.value.slice(0, pos);
  return head.match(/(^|[\s，。！？、：(\[「【])@([^\s@"'`<>()[\]{}，。！？、：；]*)$/);
});

const showMentionMenu = computed(() => {
  if (showCommandPalette.value) return false;
  if (!isGroupChat.value && !activeWorkDir.value && !isTopicChat.value) return false;
  return Boolean(mentionMatch.value);
});

const mentionQuery = computed(() => (mentionMatch.value?.[2] || "").toLowerCase());

const mentionBotCandidates = computed(() => {
  if (!showMentionMenu.value || !isGroupChat.value) return [];
  const q = mentionQuery.value;
  return store.groupBots.filter((b) => {
    const handle = (store.botRuntime[b.id]?.botHandle || b.name).toLowerCase();
    return !q || handle.includes(q) || b.name.toLowerCase().includes(q);
  });
});

const mentionMemoryCandidates = computed<ProjectMemoryItem[]>(() => {
  if (!showMentionMenu.value || !isTopicChat.value) return [];
  return store.searchActiveProjectMemories({
    query: mentionQuery.value,
    targetBotIds: memoryTargetBotIds.value,
    limit: 8,
  });
});

const mentionItems = computed<MentionItem[]>(() => {
  if (!showMentionMenu.value) return [];
  const items: MentionItem[] = [];
  for (const bot of mentionBotCandidates.value) {
    items.push({ kind: "bot", key: `bot:${bot.id}`, bot });
  }
  for (const mem of mentionMemoryCandidates.value) {
    items.push({ kind: "memory", key: `mem:${mem.id}`, memory: mem });
  }
  if (activeWorkDir.value) {
    for (const file of projectFileResults.value) {
      items.push({ kind: "file", key: `file:${file.relPath}`, file });
    }
  }
  return items;
});

watch(
  [showMentionMenu, mentionQuery, activeWorkDir],
  ([open, query, workDir]) => {
    if (fileSearchTimer !== null) {
      window.clearTimeout(fileSearchTimer);
      fileSearchTimer = null;
    }
    if (!open || !workDir) {
      loadingProjectFiles.value = false;
      projectFileResults.value = [];
      return;
    }
    const seq = ++fileSearchSeq;
    loadingProjectFiles.value = true;
    fileSearchTimer = window.setTimeout(() => {
      fileSearchTimer = null;
      void listProjectFilesNative(workDir, query, 30)
        .then((rows) => {
          if (seq === fileSearchSeq) {
            projectFileResults.value = rows;
          }
        })
        .catch(() => {
          if (seq === fileSearchSeq) {
            projectFileResults.value = [];
          }
        })
        .finally(() => {
          if (seq === fileSearchSeq) {
            loadingProjectFiles.value = false;
          }
        });
    }, 90);
  },
  { immediate: true },
);

watch(inputText, (val) => {
  slashDismissed.value = false;
  selectedCmdIndex.value = 0;
  selectedMentionIndex.value = 0;
  if (val.length > 0 && !val.startsWith("/")) {
    manualCmdMenuOpen.value = false;
  }
  void nextTick(syncCursor);
});

function togglePlusMenu(): void {
  const next = !plusMenuOpen.value;
  closeAllComposerPopovers(next ? "plus" : undefined);
  plusMenuOpen.value = next;
}

function toggleSlashMenu(): void {
  const next = !manualCmdMenuOpen.value;
  closeAllComposerPopovers(next ? "slash" : undefined);
  manualCmdMenuOpen.value = next;
  slashDismissed.value = false;
  selectedCmdIndex.value = 0;
  if (manualCmdMenuOpen.value) {
    textareaRef.value?.focus();
  }
}

function applyCommandToInput(cmd: SlashCommandItem): void {
  const suffix = cmd.args ? " " : "";
  inputText.value = `/${cmd.name}${suffix}`;
  manualCmdMenuOpen.value = false;
  slashDismissed.value = true;
  plusMenuOpen.value = false;
  void nextTick(() => {
    const el = textareaRef.value;
    if (el) {
      el.focus();
      el.setSelectionRange(inputText.value.length, inputText.value.length);
    }
  });
}

async function quickSendCommand(cmd: SlashCommandItem): Promise<void> {
  if (cmd.needsArg) {
    applyCommandToInput(cmd);
    return;
  }
  inputText.value = `/${cmd.name}`;
  manualCmdMenuOpen.value = false;
  slashDismissed.value = true;
  plusMenuOpen.value = false;
  await submit(false);
}

function insertCodeFence(): void {
  plusMenuOpen.value = false;
  const el = textareaRef.value;
  const fence = "```\n\n```";
  if (!el) {
    inputText.value = inputText.value ? `${inputText.value}\n${fence}` : fence;
    return;
  }
  const start = el.selectionStart ?? inputText.value.length;
  const end = el.selectionEnd ?? inputText.value.length;
  const before = inputText.value.slice(0, start);
  const selected = inputText.value.slice(start, end);
  const after = inputText.value.slice(end);
  const block = `\`\`\`\n${selected}\n\`\`\``;
  inputText.value = `${before}${block}${after}`;
  const cursorPos = before.length + 4 + selected.length;
  void nextTick(() => {
    el.focus();
    el.setSelectionRange(cursorPos, cursorPos);
  });
}

function startAtMentionFromMenu(): void {
  plusMenuOpen.value = false;
  const needsSpace = inputText.value.length > 0 && !/\s$/.test(inputText.value);
  inputText.value = `${inputText.value}${needsSpace ? " " : ""}@`;
  cursorPos.value = inputText.value.length;
  void nextTick(() => {
    const el = textareaRef.value;
    if (el) {
      el.focus();
      el.setSelectionRange(inputText.value.length, inputText.value.length);
      syncCursor();
    }
  });
}

function clearDraft(): void {
  plusMenuOpen.value = false;
  skillMenuOpen.value = false;
  memoryMenuOpen.value = false;
  restoringChatDraft = true;
  inputText.value = "";
  cursorPos.value = 0;
  stagedFiles.value = [];
  stagedProjectFiles.value = [];
  selectedSkillNames.value = [];
  selectedMemoryIds.value = [];
  store.replyDraft = null;
  restoringChatDraft = false;
  if (store.activeChatId) {
    drafts.delete(store.activeChatId);
    store.clearChatDraft(store.activeChatId, true);
    store.clearStagedExtractedDocs(store.activeChatId);
  }
  textareaRef.value?.focus();
}

function replaceMentionAtCursor(replacement: string): void {
  const pos = Math.min(cursorPos.value, inputText.value.length);
  const head = inputText.value.slice(0, pos);
  const tail = inputText.value.slice(pos);
  const m = head.match(/(^|[\s，。！？、：(\[「【])@([^\s@"'`<>()[\]{}，。！？、：；]*)$/);
  if (!m) {
    const needsSpace = inputText.value.length > 0 && !/\s$/.test(inputText.value);
    inputText.value = `${inputText.value}${needsSpace ? " " : ""}${replacement} `;
    cursorPos.value = inputText.value.length;
  } else {
    const prefixEnd = head.length - m[2].length - 1;
    const nextHead = `${head.slice(0, prefixEnd)}${replacement} `;
    inputText.value = `${nextHead}${tail}`;
    cursorPos.value = nextHead.length;
  }
  const nextCaret = cursorPos.value;
  void nextTick(() => {
    const el = textareaRef.value;
    if (el) {
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    }
  });
}

function insertMention(botId: string): void {
  const bot = store.bots.find((b) => b.id === botId);
  if (!bot) return;
  const handle = store.botRuntime[bot.id]?.botHandle || bot.name.toLowerCase();
  replaceMentionAtCursor(`@${handle}`);
}

function insertProjectFileMention(file: ProjectFileEntry): void {
  replaceMentionAtCursor(`@${file.relPath}`);
  const exists = stagedProjectFiles.value.some(
    (f) => f.relPath.toLowerCase() === file.relPath.toLowerCase(),
  );
  if (exists) {
    store.showToast(t("composer.msg.fileReferenced", { path: file.relPath }), 1600);
    return;
  }
  stagedProjectFiles.value.push(file);
}

function insertMemoryMention(mem: ProjectMemoryItem): void {
  replaceMentionAtCursor("");
  if (!selectedMemoryIds.value.includes(mem.id)) {
    selectedMemoryIds.value.push(mem.id);
  }
}

function selectMentionItem(item: MentionItem): void {
  if (item.kind === "bot") {
    insertMention(item.bot.id);
  } else if (item.kind === "memory") {
    insertMemoryMention(item.memory);
  } else {
    insertProjectFileMention(item.file);
  }
}

function handleCompositionStart(): void {
  isComposing.value = true;
}

function handleCompositionEnd(): void {
  isComposing.value = false;
  lastCompositionEndAt = Date.now();
}

function handleKeydown(ev: KeyboardEvent): void {
  // Never intercept keys while CJK IME is composing (handles Safari/WebView2 keyCode 229)
  if (
    ev.isComposing ||
    isComposing.value ||
    ev.keyCode === 229 ||
    Date.now() - lastCompositionEndAt < 40
  ) {
    return;
  }

  if (ev.key === "Escape") {
    if (
      showCommandPalette.value ||
      plusMenuOpen.value ||
      skillMenuOpen.value ||
      memoryMenuOpen.value ||
      snippetsMenuOpen.value ||
      contextPopoverOpen.value ||
      gitPopoverOpen.value ||
      mentionItems.value.length > 0
    ) {
      ev.preventDefault();
      manualCmdMenuOpen.value = false;
      plusMenuOpen.value = false;
      skillMenuOpen.value = false;
      memoryMenuOpen.value = false;
      snippetsMenuOpen.value = false;
      contextPopoverOpen.value = false;
      gitPopoverOpen.value = false;
      slashDismissed.value = true;
      return;
    }
  }

  // Slash Command Palette keyboard navigation (TG / Discord style)
  if (showCommandPalette.value && filteredCommands.value.length > 0) {
    const len = filteredCommands.value.length;
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      selectedCmdIndex.value = (selectedCmdIndex.value + 1) % len;
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      selectedCmdIndex.value = (selectedCmdIndex.value - 1 + len) % len;
      return;
    }
    if (ev.key === "Tab") {
      ev.preventDefault();
      applyCommandToInput(filteredCommands.value[selectedCmdIndex.value]);
      return;
    }
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      const chosen = filteredCommands.value[selectedCmdIndex.value];
      const exactTyped = inputText.value.trim().toLowerCase() === `/${chosen.name}`;
      if (chosen.needsArg || !exactTyped) {
        applyCommandToInput(chosen);
      } else {
        void quickSendCommand(chosen);
      }
      return;
    }
  }

  // @Mention & Project File Popup keyboard navigation
  if (mentionItems.value.length > 0) {
    const len = mentionItems.value.length;
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      selectedMentionIndex.value = (selectedMentionIndex.value + 1) % len;
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      selectedMentionIndex.value = (selectedMentionIndex.value - 1 + len) % len;
      return;
    }
    if (ev.key === "Tab" || (ev.key === "Enter" && !ev.shiftKey)) {
      ev.preventDefault();
      selectMentionItem(mentionItems.value[selectedMentionIndex.value]);
      return;
    }
  }

  if (ev.key === "Enter" && !ev.shiftKey) {
    ev.preventDefault();
    void submit(false);
  }
}

function handleFileSelect(ev: Event): void {
  plusMenuOpen.value = false;
  const input = ev.target as HTMLInputElement;
  if (!input.files) return;
  appendFiles(Array.from(input.files));
  input.value = "";
}

function handleDrop(ev: DragEvent): void {
  isDragging.value = false;
  const files = ev.dataTransfer?.files;
  if (files && files.length > 0) {
    appendFiles(Array.from(files));
  }
}

function handlePaste(ev: ClipboardEvent): void {
  const items = ev.clipboardData?.files;
  if (items && items.length > 0) {
    appendFiles(Array.from(items));
  }
}

function appendFiles(incoming: File[]): void {
  const skipped: string[] = [];
  let openedDocExtract = false;
  for (const f of incoming) {
    if (isPdfOrDocxFile(f.name, f.type)) {
      // DOC-01: Intercept .pdf / .docx before staging raw binary files; open verified local extractor instead!
      if (!openedDocExtract) {
        openedDocExtract = true;
        void store.openDocExtractForDroppedFile(f, store.activeChatId);
      }
      continue;
    }
    if (stagedFiles.value.length >= 10) break;
    const dup = stagedFiles.value.some(
      (ex) => ex.name === f.name && ex.size === f.size && ex.lastModified === f.lastModified,
    );
    if (dup) {
      skipped.push(f.name);
      continue;
    }
    stagedFiles.value.push(f);
  }
  if (skipped.length > 0) {
    store.showToast(t("composer.msg.skippedDuplicates", { files: skipped.join(locale.value === "en" ? ", " : "、") }), 2000);
  }
}

function removeStagedFile(index: number): void {
  stagedFiles.value.splice(index, 1);
}

function removeStagedProjectFile(index: number): void {
  stagedProjectFiles.value.splice(index, 1);
}

async function submit(forceLockOverride = false): Promise<void> {
  if (isSending.value) return;
  const chatId = store.activeChatId;
  const text = inputText.value.trim();

  if (text === "/new" || text.startsWith("/new ")) {
    inputText.value = "";
    manualCmdMenuOpen.value = false;
    slashDismissed.value = true;
    if (chatId) {
      await store.insertContextDivider(chatId);
    }
    return;
  }
  if (text === "/stop") {
    inputText.value = "";
    manualCmdMenuOpen.value = false;
    slashDismissed.value = true;
    await store.cancelActiveExecution();
    return;
  }
  if (text === "/report" || text === "/compact") {
    inputText.value = "";
    manualCmdMenuOpen.value = false;
    slashDismissed.value = true;
    if (chatId) {
      store.openMeetingReportModal({ chatId });
    }
    return;
  }
  if (text === "/git") {
    inputText.value = "";
    manualCmdMenuOpen.value = false;
    slashDismissed.value = true;
    await openGitContextPopover();
    return;
  }

  if (
    !text &&
    stagedFiles.value.length === 0 &&
    stagedProjectFiles.value.length === 0 &&
    activeStagedExtractedDocs.value.length === 0
  ) {
    return;
  }
  const approvedFromPreview =
    contextPopoverOpen.value &&
    store.activeSendPreviewBundle &&
    store.activeSendPreviewBundle.shared.chatId === chatId
      ? createSingleUseSnapshotApproval(store.activeSendPreviewBundle)
      : undefined;
  isSending.value = true;
  manualCmdMenuOpen.value = false;
  plusMenuOpen.value = false;
  skillMenuOpen.value = false;
  memoryMenuOpen.value = false;
  snippetsMenuOpen.value = false;
  contextPopoverOpen.value = false;
  gitPopoverOpen.value = false;
  try {
    const clearComposer = () => {
      drafts.delete(chatId);
      store.clearChatDraft(chatId, true);
      store.clearStagedExtractedDocs(chatId);
      if (chatId === store.activeChatId) {
        restoringChatDraft = true;
        inputText.value = "";
        cursorPos.value = 0;
        stagedFiles.value = [];
        stagedProjectFiles.value = [];
        selectedSkillNames.value = [];
        selectedMemoryIds.value = [];
        overridePeerPolicy.value = null;
        restoringChatDraft = false;
        textareaRef.value?.focus();
      }
    };
    const ok = await store.sendChatMessage(text, [...stagedFiles.value], forceLockOverride, {
      approvedSnapshot: approvedFromPreview,
      onConfirmed: clearComposer,
      stagedProjectFiles: [...stagedProjectFiles.value],
      activeSkillNames:
        selectedSkillNames.value.length > 0 ? [...selectedSkillNames.value] : undefined,
      selectedMemoryIds:
        isTopicChat.value && selectedMemoryIds.value.length > 0
          ? [...selectedMemoryIds.value]
          : undefined,
      explicitTargetBotIds:
        isGroupChat.value && selectedGroupBotIds.value.length > 0
          ? [...selectedGroupBotIds.value]
          : undefined,
      dispatchMode: store.multiBotDispatchMode,
      overridePeerPolicy: overridePeerPolicy.value ?? undefined,
    });
    if (ok) {
      clearComposer();
    }
  } finally {
    isSending.value = false;
  }
}

function isInsidePopoverOrTrigger(target: EventTarget | null, kind: string): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(`[data-composer-popover="${kind}"], [data-composer-trigger="${kind}"]`),
  );
}

function handleOutsideMouseDown(ev: MouseEvent): void {
  if (ev.target instanceof Node && contextPopoverOpen.value) {
    const insidePopover = Boolean(contextPopoverRef.value?.contains(ev.target));
    const insideTrigger = Boolean(contextTriggerRef.value?.contains(ev.target));
    if (!insidePopover && !insideTrigger) {
      contextPopoverOpen.value = false;
    }
  }
  if (plusMenuOpen.value && !isInsidePopoverOrTrigger(ev.target, "plus")) {
    plusMenuOpen.value = false;
  }
  if (
    (manualCmdMenuOpen.value || showCommandPalette.value) &&
    !isInsidePopoverOrTrigger(ev.target, "slash")
  ) {
    manualCmdMenuOpen.value = false;
    if (typedSlashMatch.value) {
      slashDismissed.value = true;
    }
  }
  if (skillMenuOpen.value && !isInsidePopoverOrTrigger(ev.target, "skill")) {
    skillMenuOpen.value = false;
  }
  if (memoryMenuOpen.value && !isInsidePopoverOrTrigger(ev.target, "memory")) {
    memoryMenuOpen.value = false;
  }
  if (snippetsMenuOpen.value && !isInsidePopoverOrTrigger(ev.target, "snippets")) {
    snippetsMenuOpen.value = false;
  }
  if (gitPopoverOpen.value && !isInsidePopoverOrTrigger(ev.target, "git")) {
    gitPopoverOpen.value = false;
  }
}

const COMPOSER_HEIGHT_STORAGE_KEY = "moonstone_composer_height";
const LEGACY_COMPOSER_HEIGHT_STORAGE_KEY = "mayflower_composer_height";
const COMPOSER_MIN_HEIGHT = 48;
const COMPOSER_MAX_HEIGHT = 540;

function readInitialComposerHeight(): number | null {
  if (typeof window === "undefined") return null;
  const stored =
    window.localStorage.getItem(COMPOSER_HEIGHT_STORAGE_KEY) ??
    window.localStorage.getItem(LEGACY_COMPOSER_HEIGHT_STORAGE_KEY);
  const raw = Number(stored);
  if (!Number.isFinite(raw) || raw < COMPOSER_MIN_HEIGHT) return null;
  return Math.min(COMPOSER_MAX_HEIGHT, Math.round(raw));
}

const composerHeight = ref<number | null>(readInitialComposerHeight());
const isResizingComposer = ref(false);
let composerResizeStartY = 0;
let composerResizeStartHeight = 76;

function onComposerResizeMove(ev: MouseEvent): void {
  if (!isResizingComposer.value) return;
  const deltaY = composerResizeStartY - ev.clientY;
  const viewportCap =
    typeof window !== "undefined"
      ? Math.max(160, Math.min(COMPOSER_MAX_HEIGHT, Math.round(window.innerHeight * 0.62)))
      : COMPOSER_MAX_HEIGHT;
  const next = Math.max(
    COMPOSER_MIN_HEIGHT,
    Math.min(viewportCap, Math.round(composerResizeStartHeight + deltaY)),
  );
  composerHeight.value = next;
}

function stopComposerResize(): void {
  if (!isResizingComposer.value) return;
  isResizingComposer.value = false;
  if (typeof document !== "undefined") {
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
  }
  if (typeof window !== "undefined") {
    window.removeEventListener("mousemove", onComposerResizeMove);
    window.removeEventListener("mouseup", stopComposerResize);
    if (composerHeight.value !== null) {
      window.localStorage.setItem(COMPOSER_HEIGHT_STORAGE_KEY, String(composerHeight.value));
    }
  }
}

function startComposerResize(ev: MouseEvent): void {
  ev.preventDefault();
  isResizingComposer.value = true;
  composerResizeStartY = ev.clientY;
  composerResizeStartHeight =
    composerHeight.value ?? textareaRef.value?.getBoundingClientRect().height ?? 72;
  if (typeof document !== "undefined") {
    document.body.style.userSelect = "none";
    document.body.style.cursor = "ns-resize";
  }
  if (typeof window !== "undefined") {
    window.addEventListener("mousemove", onComposerResizeMove);
    window.addEventListener("mouseup", stopComposerResize);
  }
}

function resetComposerHeight(): void {
  composerHeight.value = null;
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(COMPOSER_HEIGHT_STORAGE_KEY);
  }
}

function handleWindowFocusGitRefresh(): void {
  if (activeWorkDir.value) {
    void refreshActiveGitBranch();
  }
}

watch(
  [activeWorkDir, () => store.activeChatId],
  () => {
    void refreshActiveGitBranch();
  },
  { immediate: true },
);

watch(
  () => store.activeProgressList.length,
  (nextLen, prevLen) => {
    if ((prevLen ?? 0) > 0 && nextLen === 0 && activeWorkDir.value) {
      void refreshActiveGitBranch();
    }
  },
);

function handleWindowBeforeUnload(): void {
  if (store.activeChatId) {
    syncCurrentDraftToStore(store.activeChatId, true);
  }
}

onMounted(() => {
  document.addEventListener("mousedown", handleOutsideMouseDown, true);
  window.addEventListener("focus", handleWindowFocusGitRefresh);
  window.addEventListener("beforeunload", handleWindowBeforeUnload);
});

onBeforeUnmount(() => {
  handleWindowBeforeUnload();
  stopComposerResize();
  document.removeEventListener("mousedown", handleOutsideMouseDown, true);
  window.removeEventListener("focus", handleWindowFocusGitRefresh);
  window.removeEventListener("beforeunload", handleWindowBeforeUnload);
  if (fileSearchTimer !== null) {
    window.clearTimeout(fileSearchTimer);
    fileSearchTimer = null;
  }
  if (contextMeterTimer !== null) {
    window.clearTimeout(contextMeterTimer);
    contextMeterTimer = null;
  }
});
</script>

<template>
  <div
    ref="composerWrapRef"
    class="mf-composer-wrap"
    :class="{ dragging: isDragging }"
    @dragover.prevent="isDragging = true"
    @dragleave.self="isDragging = false"
    @drop.prevent="handleDrop"
  >
    <div
      class="mf-composer-resizer"
      :class="{ dragging: isResizingComposer }"
      :title="t('composer.resizeTitle')"
      @mousedown="startComposerResize"
      @dblclick="resetComposerHeight"
    >
      <span class="mf-composer-resizer-grip" />
    </div>
    <!-- Lock conflict override prompt -->
    <div v-if="store.lockConflictNotice" class="mf-lock-conflict-bar">
      <span>
        {{ t("composer.lockConflict", { title: store.lockConflictNotice.holder.requirement_title }) }}
      </span>
      <div class="mf-lock-conflict-actions">
        <button type="button" class="mf-mini-btn" @click="store.lockConflictNotice = null">
          {{ t("common.cancel") }}
        </button>
        <button type="button" class="mf-mini-btn danger" @click="submit(true)">
          {{ t("composer.forceTakeover") }}
        </button>
      </div>
    </div>

    <!-- Group multi-bot compare selector -->
    <div v-if="isGroupChat" class="mf-multi-target-bar">
      <div class="mf-multi-target-left">
        <span class="mf-multi-target-label">{{ t("composer.multiCompareLabel") }}</span>
        <div
          v-for="b in store.groupBots"
          :key="b.id"
          class="mf-target-chip mf-compare-target-pill"
          :class="{
            active: selectedGroupOrder(b.id) >= 0,
            'has-mode-toggle': isDirectCliBot(b),
            'is-build-chip': isDirectCliBot(b) && isDirectBotBuild(b),
          }"
        >
          <button
            type="button"
            class="mf-target-chip-main"
            :title="t('composer.toggleBotTitle', { name: b.name })"
            @click="toggleGroupTargetBot(b.id)"
          >
            <span v-if="selectedGroupOrder(b.id) >= 0" class="mf-target-order">
              {{ selectedGroupOrder(b.id) + 1 }}
            </span>
            <BotAvatar :bot-id="b.id" />
            <span class="mf-target-chip-name">{{ b.name }}</span>
          </button>
          <button
            v-if="isDirectCliBot(b)"
            type="button"
            class="mf-target-mode-badge"
            :class="isDirectBotBuild(b) ? 'is-build' : 'is-plan'"
            :data-testid="`chip-mode-toggle-${b.id}`"
            :aria-label="
              isDirectBotBuild(b)
                ? `${b.name} · ${t('composer.chipModeBuildTitle')}`
                : `${b.name} · ${t('composer.chipModePlanTitle')}`
            "
            :title="
              isDirectBotBuild(b)
                ? `${b.name} · ${t('composer.chipModeBuildTitle')}`
                : `${b.name} · ${t('composer.chipModePlanTitle')}`
            "
            @click.stop="toggleDirectBotMode(b)"
          >
            <span aria-hidden="true">{{ isDirectBotBuild(b) ? "✏️" : "📋" }}</span>
          </button>
        </div>
        <button
          v-if="store.groupBots.length > 0"
          type="button"
          class="mf-ghost-mini-btn"
          @click="selectAllGroupTargets"
        >
          {{ selectedGroupBotIds.length === store.groupBots.length ? t("composer.clearTargets") : t("composer.selectAll") }}
        </button>
        <button
          type="button"
          class="mf-ghost-mini-btn"
          data-testid="composer-group-members-btn"
          :title="t('composer.manageGroupMembersTitle')"
          @click="emit('open-group-modal')"
        >
          {{ t("composer.manageGroupMembersBtn") }}
        </button>
      </div>

      <div
        v-if="selectedGroupBotIds.length >= 2"
        class="mf-dispatch-switch"
        role="group"
        :aria-label="t('composer.multiCompareLabel')"
      >
        <button
          type="button"
          :class="{ active: store.multiBotDispatchMode === 'parallel' }"
          :title="t('composer.dispatchParallelTitle')"
          @click="store.setMultiBotDispatchMode('parallel')"
        >
          ⚡ {{ t("composer.dispatchParallel") }}
        </button>
        <button
          type="button"
          :class="{ active: store.multiBotDispatchMode === 'sequential' }"
          :title="t('composer.dispatchSeqTitle')"
          @click="store.setMultiBotDispatchMode('sequential')"
        >
          🔢 {{ t("composer.dispatchSeq") }}
        </button>
      </div>
    </div>

    <!-- Reply Quote Bar -->
    <div v-if="store.replyDraft" class="mf-reply-bar" :class="{ 'is-expanded': replyBarExpanded && canExpandDraftQuote }">
      <div class="mf-reply-bar-top">
        <div class="mf-reply-bar-body">
          <span class="mf-reply-bar-label">{{ t("composer.quotePrefix", { name: quoteSender(store.replyDraft.senderName) }) }}</span>
          <span v-if="store.replyDraft.selectedText?.trim()" class="mf-quote-tag">{{ t("msg.quoteSelectionTag") }}</span>
          <span v-if="!replyBarExpanded || !canExpandDraftQuote" class="mf-reply-bar-text">{{ store.replyDraft.excerpt }}</span>
        </div>
        <button
          v-if="canExpandDraftQuote"
          type="button"
          class="mf-quote-btn"
          data-testid="composer-quote-expand-btn"
          @click="replyBarExpanded = !replyBarExpanded"
        >
          {{ replyBarExpanded ? t("msg.quoteCollapseBtn") : t("msg.quoteExpandBtn") }}
        </button>
        <label
          v-if="hasApiOrDirectBot"
          class="mf-quote-only-toggle"
          :title="t('composer.quoteOnlyTitle')"
        >
          <input v-model="store.replyDraft.quoteOnly" type="checkbox" />
          <span>{{ t("composer.quoteOnly") }}</span>
        </label>
        <button type="button" class="mf-icon-btn" @click="store.replyDraft = null">✕</button>
      </div>
      <pre v-if="replyBarExpanded && canExpandDraftQuote" class="mf-reply-bar-expanded-body">{{ draftQuoteFullText }}</pre>
    </div>

    <div
      v-if="contextPlanPreview?.breakdown.overHardLimit"
      class="mf-ctx-hard-err"
    >
      {{ t("composer.overLimit", { kb: Math.round(contextPlanPreview.breakdown.estimatedBytes / 1024) }) }}
    </div>

    <!-- UX-01 Per-Bot Immutable Send Snapshot Preview Popover -->
    <div
      v-if="contextPopoverOpen"
      ref="contextPopoverRef"
      class="mf-floating-menu mf-ctx-popover"
      style="width: min(640px, 94vw); max-height: min(560px, 76vh); display: flex; flex-direction: column"
    >
      <div class="mf-cmd-palette-header">
        <span>{{ t("sendPreview.title") }}</span>
        <button
          v-if="activeBotSnapshot"
          type="button"
          class="mf-mini-btn"
          :title="t('sendPreview.copyVisibleTitle')"
          @click="void store.copyBotPreviewToClipboard(activeBotSnapshot.botId)"
        >
          {{ t("sendPreview.copyVisibleBtn") }}
        </button>
      </div>

      <div
        v-if="previewRefreshedOnDrift"
        class="mf-ops-hint-box"
        style="margin: 6px 10px 2px; font-size: 11px"
      >
        {{ t("sendPreview.driftBanner") }}
      </div>

      <div v-if="previewLoading && !activeBotSnapshot" class="mf-muted" style="padding: 12px">
        {{ t("sendPreview.loading") }}
      </div>
      <div v-else-if="!activeBotSnapshot" class="mf-muted" style="padding: 12px">
        {{ t("sendPreview.emptyTargets") }}
      </div>
      <template v-else>
        <!-- Per-Bot Target Switcher -->
        <div
          v-if="previewTargetBots.length > 1"
          style="display: flex; gap: 6px; flex-wrap: wrap; padding: 6px 10px 4px; border-bottom: 1px solid var(--mf-border)"
        >
          <button
            v-for="bSnap in previewTargetBots"
            :key="bSnap.botId"
            type="button"
            class="mf-target-chip"
            :class="{ active: bSnap.botId === activeBotSnapshot.botId }"
            @click="previewSelectedBotId = bSnap.botId"
          >
            <BotAvatar :bot-id="bSnap.botId" />
            <span>{{ bSnap.botName }}</span>
            <span class="mf-muted" style="font-size: 10px">
              ~{{ formatTokenCount(bSnap.byteMetrics.estimatedTokens) }}
            </span>
          </button>
        </div>

        <!-- 3-Layer Bytes & Token Summary + Quick Turn Exclusion Presets -->
        <div style="padding: 6px 10px; border-bottom: 1px solid var(--mf-border); font-size: 11.5px">
          <div style="display: flex; justify-content: space-between; flex-wrap: wrap; gap: 6px">
            <span>
              {{
                t("sendPreview.bytesLine", {
                  raw: formatBytes(activeBotSnapshot.byteMetrics.rawTextBytes),
                  json: formatBytes(activeBotSnapshot.byteMetrics.serializedRequestBytes),
                  host: formatBytes(activeBotSnapshot.byteMetrics.hostWrappedInputBytes),
                  limit: formatBytes(activeBotSnapshot.byteMetrics.hardLimitBytes),
                })
              }}
            </span>
            <code>
              {{
                t("sendPreview.tokensLine", {
                  tokens: formatTokenCount(activeBotSnapshot.byteMetrics.estimatedTokens),
                  budget: formatTokenCount(activeBotSnapshot.byteMetrics.budgetTokens),
                })
              }}
            </code>
            <span
              v-if="(activeBotSnapshot.breakdown.projectMemoryTokens ?? 0) > 0"
              class="mf-pill-subtle"
            >
              {{
                t("sendPreview.memoryTokensPill", {
                  tokens: formatTokenCount(activeBotSnapshot.breakdown.projectMemoryTokens),
                })
              }}
            </span>
          </div>
          <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px">
            <button
              type="button"
              class="mf-mini-btn"
              :class="{ primary: activeBotSnapshot.exclusions.presetMode === 'only_current' }"
              @click="store.applyTurnBotExclusionPreset(store.activeChatId, activeBotSnapshot.botId, 'only_current')"
            >
              {{ t("sendPreview.presetOnlyCurrent") }}
            </button>
            <button
              v-if="isGroupChat"
              type="button"
              class="mf-mini-btn"
              :class="{ primary: activeBotSnapshot.exclusions.presetMode === 'exclude_peers' }"
              @click="store.applyTurnBotExclusionPreset(store.activeChatId, activeBotSnapshot.botId, 'exclude_peers')"
            >
              {{ t("sendPreview.presetExcludePeers") }}
            </button>
            <button
              type="button"
              class="mf-mini-btn"
              @click="store.applyTurnBotExclusionPreset(store.activeChatId, activeBotSnapshot.botId, 'default')"
            >
              {{ t("sendPreview.presetReset") }}
            </button>
          </div>
          <div
            v-if="activeBotSnapshot.exclusions.presetMode === 'only_current'"
            class="mf-muted"
            style="margin-top: 6px; font-size: 11px"
          >
            {{
              t("sendPreview.onlyCurrentNotice", {
                items: activeBotSnapshot.requiredRetainedLabels.join(", "),
              })
            }}
          </div>
        </div>

        <!-- MEM-03 / R-03 / R-12 Memory Budget, Dual-Source & Superseded Report Disclosures -->
        <div
          v-if="activeBotSnapshot.memorySelection?.requiredConstraintOverflow"
          class="mf-danger-confirm-box"
          style="margin: 6px 10px 0; font-size: 11.5px"
        >
          {{ t("sendPreview.requiredOverflowWarn") }}
        </div>
        <div
          v-if="(activeBotSnapshot.memorySelection?.omittedAlwaysEntries.length ?? 0) > 0"
          class="mf-ops-hint-box"
          style="margin: 6px 10px 0; font-size: 11.5px"
        >
          {{
            t("sendPreview.omittedAlwaysWarn", {
              count: activeBotSnapshot.memorySelection!.omittedAlwaysEntries.length,
              titles: activeBotSnapshot
                .memorySelection!.omittedAlwaysEntries.map((e) => e.item.title)
                .join(", "),
            })
          }}
        </div>
        <div
          v-for="dualWarn in activeBotSnapshot.memorySelection?.dualSourceRemainingWarnings ?? []"
          :key="`dual_${dualWarn.memoryId}_${dualWarn.remainingActiveSource}`"
          class="mf-ops-hint-box"
          style="margin: 6px 10px 0; font-size: 11.5px; display: flex; flex-direction: column; gap: 4px"
        >
          <span>
            {{
              dualWarn.remainingActiveSource === "project_bg"
                ? t("sendPreview.dualSourceBgRemains", { title: dualWarn.memoryTitle })
                : t("sendPreview.dualSourceMemRemains", { title: dualWarn.memoryTitle })
            }}
          </span>
          <div>
            <button
              type="button"
              class="mf-mini-btn"
              @click="
                store.excludeBothBgAndMemoryForBot(
                  store.activeChatId,
                  activeBotSnapshot.botId,
                  dualWarn.memoryId,
                )
              "
            >
              {{ t("sendPreview.excludeBothSourcesBtn") }}
            </button>
          </div>
        </div>
        <div
          v-for="supConf in activeBotSnapshot.supersededReportConflicts ?? []"
          :key="`sup_${supConf.superseded.id}`"
          class="mf-danger-confirm-box"
          style="margin: 6px 10px 0; font-size: 11.5px"
        >
          {{
            t("sendPreview.supersededReportWarn", {
              oldTitle: supConf.superseded.title,
              newTitle:
                supConf.replacement?.title || t("sendPreview.supersededReportNoReplacement"),
            })
          }}
        </div>

        <!-- P-03 / R-16 Tainted or Unverified Legacy/Edited Report Disclosure -->
        <div
          v-if="activeBotSnapshot.anchorStatus === 'excluded_tainted_source'"
          class="mf-ops-hint-box"
          style="margin: 6px 10px 0; font-size: 11.5px"
        >
          {{ t("sendPreview.taintedReportBlocked") }}
        </div>
        <div
          v-if="activeBotSnapshot.unverifiedReport"
          class="mf-danger-confirm-box"
          style="margin: 6px 10px 0; font-size: 11.5px"
        >
          <div>
            {{
              t("sendPreview.unverifiedReportWarn", {
                title: activeBotSnapshot.unverifiedReport.title,
              })
            }}
          </div>
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 6px">
            <label class="mf-checkbox-line" style="margin: 0">
              <input
                type="checkbox"
                :checked="activeBotSnapshot.unverifiedReport.retainedForThisBot"
                @change="
                  store.setTurnBotRetainUnverifiedReport(
                    store.activeChatId,
                    activeBotSnapshot.botId,
                    activeBotSnapshot.unverifiedReport.reportId,
                    !activeBotSnapshot.unverifiedReport.retainedForThisBot,
                  )
                "
              />
              <span>{{ t("sendPreview.retainReportCheckbox") }}</span>
            </label>
            <button
              type="button"
              class="mf-mini-btn"
              @click="
                expandedUnverifiedReportId =
                  expandedUnverifiedReportId === activeBotSnapshot.unverifiedReport.reportId
                    ? null
                    : activeBotSnapshot.unverifiedReport.reportId
              "
            >
              {{
                expandedUnverifiedReportId === activeBotSnapshot.unverifiedReport.reportId
                  ? t("sendPreview.hideReportText")
                  : t("sendPreview.viewReportText")
              }}
            </button>
          </div>
          <pre
            v-if="expandedUnverifiedReportId === activeBotSnapshot.unverifiedReport.reportId"
            style="
              margin-top: 6px;
              max-height: 120px;
              overflow: auto;
              white-space: pre-wrap;
              font-size: 11px;
              padding: 6px;
              border-radius: 6px;
              background: rgba(0, 0, 0, 0.06);
            "
          >{{ activeBotSnapshot.unverifiedReport.getFullSummary() }}</pre>
        </div>

        <!-- Source Items List (Lazy On-Demand Full Content Expansion, R-30) -->
        <div style="overflow-y: auto; flex: 1; padding: 6px 10px; display: flex; flex-direction: column; gap: 5px">
          <div
            v-for="item in activeBotSnapshot.sourceItems"
            :key="item.id"
            style="border: 1px solid var(--mf-border); border-radius: 7px; padding: 5px 8px; font-size: 11.5px"
            :style="{ opacity: item.included || item.kind === 'pending_sequential' ? 1 : 0.62 }"
          >
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
              <input
                v-if="item.canToggle"
                type="checkbox"
                :checked="item.included"
                @change="store.toggleTurnBotSourceItem(store.activeChatId, activeBotSnapshot.botId, item)"
              />
              <strong>{{ item.label }}</strong>
              <span class="mf-pill-subtle">{{ previewStatusLabel(item) }}</span>
              <code v-if="item.kind !== 'pending_sequential'" style="margin-left: auto; font-size: 10.5px">
                ~{{ item.estimatedTokens }} tok · {{ formatBytes(item.rawBytes) }}
              </code>
              <button
                v-if="item.kind !== 'pending_sequential'"
                type="button"
                class="mf-ghost-mini-btn"
                @click="togglePreviewItemExpand(item.id)"
              >
                {{
                  expandedPreviewItemIds[item.id]
                    ? t("sendPreview.collapseItem")
                    : t("sendPreview.expandItem")
                }}
              </button>
            </div>
            <div v-if="!expandedPreviewItemIds[item.id]" class="mf-muted" style="margin-top: 2px">
              {{ item.snippet }}
            </div>
            <pre
              v-else
              style="
                margin: 5px 0 2px;
                max-height: 150px;
                overflow: auto;
                white-space: pre-wrap;
                word-break: break-word;
                font-size: 11px;
                padding: 6px;
                border-radius: 6px;
                background: rgba(0, 0, 0, 0.05);
              "
            >{{ item.getFullContent() }}</pre>
          </div>

          <!-- Unknown External Channel Loads (Explicitly Disclosed, Never Zero) -->
          <div class="mf-ops-hint-box" style="margin-top: 4px; font-size: 11px">
            <strong>{{ t("sendPreview.unknownSectionTitle") }}</strong>
            <div
              v-for="(unk, uIdx) in activeBotSnapshot.unknownItems"
              :key="`unk_${uIdx}`"
              style="margin-top: 2px"
            >
              • {{ unk }}
            </div>
          </div>
        </div>
      </template>

      <div class="mf-ctx-preset-row" style="border-top: 1px solid var(--mf-border); padding-top: 6px">
        <span class="mf-muted">{{ t("composer.ctxBudgetLabel") }}</span>
        <button
          v-for="preset in budgetPresetsList"
          :key="preset.id"
          type="button"
          class="mf-mini-btn"
          :class="{ primary: store.contextBudgetPreset === preset.id }"
          @click="selectBudgetPreset(preset.id)"
        >
          {{ t(BUDGET_LABEL_KEYS[preset.id]) }}
        </button>
      </div>
    </div>

    <!-- Read-only Git Context Popover (FR-GIT-01) -->
    <div v-if="gitPopoverOpen" data-composer-popover="git" class="mf-floating-menu mf-git-popover">
      <div class="mf-cmd-palette-header">
        <span>
          {{ t("composer.gitContext") }}
          <code v-if="gitSnapshot">{{ gitSnapshot.branch }}</code>
        </span>
        <button type="button" class="mf-icon-btn" @click="gitPopoverOpen = false">✕</button>
      </div>
      <div class="mf-git-kind-tabs">
        <button
          type="button"
          class="mf-mini-btn"
          :class="{ primary: gitKind === 'status' }"
          @click="loadGitSnapshot('status')"
        >
          status
        </button>
        <button
          type="button"
          class="mf-mini-btn"
          :class="{ primary: gitKind === 'diff' }"
          @click="loadGitSnapshot('diff')"
        >
          {{ t("composer.gitDiffWork") }}
        </button>
        <button
          type="button"
          class="mf-mini-btn"
          :class="{ primary: gitKind === 'diff_staged' }"
          @click="loadGitSnapshot('diff_staged')"
        >
          diff --staged
        </button>
        <button
          type="button"
          class="mf-mini-btn"
          :class="{ primary: gitKind === 'log' }"
          @click="loadGitSnapshot('log')"
        >
          log -n 10
        </button>
      </div>
      <div v-if="gitLoading" class="mf-muted" style="padding: 10px">{{ t("composer.gitLoading") }}</div>
      <div v-else-if="gitError" class="mf-model-popover-err" style="padding: 8px">{{ gitError }}</div>
      <template v-else-if="gitSnapshot">
        <div
          v-if="gitSnapshot.filteredSensitiveCount > 0"
          class="mf-muted"
          style="padding: 4px 8px; font-size: 11px"
        >
          {{ t("composer.gitFiltered", { count: gitSnapshot.filteredSensitiveCount }) }}
        </div>
        <div v-if="gitSnapshot.files.length > 0" class="mf-git-file-list">
          <label v-for="f in gitSnapshot.files" :key="f.relPath" class="mf-git-file-row">
            <input
              type="checkbox"
              :checked="selectedGitPaths.includes(f.relPath)"
              @change="toggleGitFile(f.relPath)"
            />
            <span class="mf-ext-dir-path">{{ f.relPath }}</span>
            <span class="mf-muted">{{ t("composer.gitCharCount", { count: f.charCount }) }}</span>
          </label>
        </div>
        <div v-else class="mf-muted" style="padding: 10px">{{ t("composer.gitEmpty") }}</div>
        <div class="mf-git-footer">
          <span class="mf-muted">{{ t("composer.gitSelectedSummary", { count: selectedGitPaths.length, chars: selectedGitChars }) }}</span>
          <button
            type="button"
            class="mf-mini-btn primary"
            :disabled="selectedGitPaths.length === 0"
            @click="mountSelectedGitContext"
          >
            {{ t("composer.gitMount") }}
          </button>
        </div>
      </template>
    </div>

    <!-- Staged Files / Images / Project Files / Confirmed Extracted Docs / Active Skills / Explicit Project Memories -->
    <div
      v-if="
        stagedFiles.length > 0 ||
        stagedProjectFiles.length > 0 ||
        activeStagedExtractedDocs.length > 0 ||
        selectedSkillNames.length > 0 ||
        stagedProjectMemories.length > 0
      "
      class="mf-staged-strip"
    >
      <div
        v-for="doc in activeStagedExtractedDocs"
        :key="`doc_${doc.id}`"
        class="mf-staged-chip extracted-doc-chip"
        data-testid="staged-extracted-doc-chip"
        :title="t('composer.stagedDocChipTitle')"
        @click="store.openEditStagedExtractedDoc(store.activeChatId, doc.id)"
      >
        <span>📄 {{ doc.fileName }}</span>
        <span class="mf-staged-size">{{ doc.rangeLabel }} · ~{{ formatTokenCount(doc.estimatedTokens) }} tok</span>
        <button
          type="button"
          class="mf-staged-del"
          @click.stop="store.removeStagedExtractedDoc(store.activeChatId, doc.id)"
        >
          ✕
        </button>
      </div>
      <div
        v-for="mem in stagedProjectMemories"
        :key="`mem_${mem.id}`"
        class="mf-staged-chip memory-chip"
        :title="t('composer.stagedMemoryTitle')"
      >
        <span>🧠 {{ mem.title }}</span>
        <button type="button" class="mf-staged-del" @click="removeSelectedMemory(mem.id)">✕</button>
      </div>
      <div
        v-for="(skillName, idx) in selectedSkillNames"
        :key="`skill_${skillName}`"
        class="mf-staged-chip skill-chip"
        :title="t('composer.stagedSkillTitle')"
      >
        <span>🧩 {{ skillName }}</span>
        <button type="button" class="mf-staged-del" @click="removeSelectedSkill(idx)">✕</button>
      </div>
      <div v-for="(file, idx) in stagedFiles" :key="`${file.name}_${idx}`" class="mf-staged-chip">
        <span>{{ file.type.startsWith("image/") ? "🖼" : "📎" }} {{ file.name }}</span>
        <span class="mf-staged-size">{{ formatBytes(file.size) }}</span>
        <button type="button" class="mf-staged-del" @click="removeStagedFile(idx)">✕</button>
      </div>
      <div
        v-for="(pfile, idx) in stagedProjectFiles"
        :key="`pf_${pfile.relPath}`"
        class="mf-staged-chip project-file"
        :title="t('composer.stagedFileFromProj', { path: pfile.relPath })"
      >
        <span>{{ pfile.isImage ? "🖼" : "📄" }} {{ pfile.relPath }}</span>
        <span class="mf-staged-size">{{ formatBytes(pfile.size) }}</span>
        <button type="button" class="mf-staged-del" @click="removeStagedProjectFile(idx)">✕</button>
      </div>
    </div>

    <!-- Quick `+` Action Menu -->
    <div v-if="plusMenuOpen" data-composer-popover="plus" class="mf-floating-menu mf-plus-menu">
      <button type="button" class="mf-plus-item" @click="fileInputRef?.click()">
        <span class="mf-plus-icon">🖼️</span>
        <div>
          <div class="mf-plus-label">{{ t("composer.plusUpload") }}</div>
          <div class="mf-plus-hint">{{ t("composer.plusUploadHint") }}</div>
        </div>
      </button>

      <button
        type="button"
        class="mf-plus-item"
        data-testid="composer-plus-doc-extract"
        @click="
          plusMenuOpen = false;
          void store.openDocExtractPickerForChat(store.activeChatId);
        "
      >
        <span class="mf-plus-icon">📄</span>
        <div>
          <div class="mf-plus-label">{{ t("composer.plusDocExtract") }}</div>
          <div class="mf-plus-hint">{{ t("composer.plusDocExtractHint") }}</div>
        </div>
      </button>

      <button type="button" class="mf-plus-item" @click="insertCodeFence">
        <span class="mf-plus-icon">💻</span>
        <div>
          <div class="mf-plus-label">{{ t("composer.plusCode") }}</div>
          <div class="mf-plus-hint">{{ t("composer.plusCodeHint") }}</div>
        </div>
      </button>

      <button v-if="activeWorkDir" type="button" class="mf-plus-item" @click="openGitContextPopover">
        <span class="mf-plus-icon">🔀</span>
        <div>
          <div class="mf-plus-label">{{ t("composer.plusGit") }}</div>
          <div class="mf-plus-hint">{{ t("composer.plusGitHint") }}</div>
        </div>
      </button>

      <button v-if="isGroupChat || activeWorkDir" type="button" class="mf-plus-item" @click="startAtMentionFromMenu">
        <span class="mf-plus-icon">@</span>
        <div>
          <div class="mf-plus-label">{{ activeWorkDir ? t("composer.plusAtBoth") : t("composer.plusAtBot") }}</div>
          <div class="mf-plus-hint">{{ activeWorkDir ? t("composer.plusAtBothHint") : t("composer.plusAtBotHint") }}</div>
        </div>
      </button>

      <button
        v-if="
          inputText ||
          stagedFiles.length > 0 ||
          stagedProjectFiles.length > 0 ||
          activeStagedExtractedDocs.length > 0 ||
          store.replyDraft
        "
        type="button"
        class="mf-plus-item"
        @click="clearDraft"
      >
        <span class="mf-plus-icon">🧹</span>
        <div>
          <div class="mf-plus-label">{{ t("composer.plusClear") }}</div>
          <div class="mf-plus-hint">{{ t("composer.plusClearHint") }}</div>
        </div>
      </button>
    </div>

    <!-- `/` Slash Command Palette -->
    <div v-if="showCommandPalette" data-composer-popover="slash" class="mf-floating-menu mf-cmd-palette">
      <div class="mf-cmd-palette-header">
        <span>{{ t("composer.cmdHeader", { count: filteredCommands.length }) }}</span>
        <span class="mf-cmd-kbd-hint">{{ t("composer.cmdKbd") }}</span>
      </div>
      <div class="mf-cmd-list">
        <div
          v-for="(cmd, idx) in filteredCommands"
          :key="cmd.name"
          class="mf-cmd-item"
          :class="{ selected: idx === selectedCmdIndex }"
          @mouseenter="selectedCmdIndex = idx"
          @mousedown.prevent="applyCommandToInput(cmd)"
        >
          <div class="mf-cmd-main">
            <span class="mf-cmd-icon">{{ cmd.icon }}</span>
            <div class="mf-cmd-text">
              <div class="mf-cmd-title-line">
                <span class="mf-cmd-name">/{{ cmd.name }}</span>
                <span v-if="cmd.args" class="mf-cmd-args">{{ cmd.args }}</span>
              </div>
              <div class="mf-cmd-desc">{{ t(cmd.descKey) }}</div>
            </div>
          </div>
          <button
            v-if="!cmd.needsArg"
            type="button"
            class="mf-cmd-quick-send"
            :title="t('composer.cmdQuickSendTitle')"
            @mousedown.stop.prevent="quickSendCommand(cmd)"
          >
            {{ t("composer.cmdQuickSend") }}
          </button>
        </div>
      </div>
    </div>

    <!-- @Mention & Project File Autocomplete -->
    <div
      v-if="showMentionMenu && (mentionItems.length > 0 || loadingProjectFiles || activeWorkDir)"
      class="mf-floating-menu mf-mention-popup"
    >
      <div v-if="activeWorkDir" class="mf-mention-head">
        <span>{{ t("composer.mentionTitle") }}{{ isGroupChat ? t("composer.mentionWithBot") : "" }}</span>
        <span class="mf-cmd-kbd-hint">{{ loadingProjectFiles ? t("composer.mentionSearching") : t("composer.mentionKbd") }}</span>
      </div>
      <div class="mf-mention-list">
        <button
          v-for="(item, idx) in mentionItems"
          :key="item.key"
          type="button"
          class="mf-mention-item"
          :class="{ selected: idx === selectedMentionIndex }"
          @mouseenter="selectedMentionIndex = idx"
          @mousedown.prevent="selectMentionItem(item)"
        >
          <template v-if="item.kind === 'bot'">
            <span><BotAvatar :bot-id="item.bot.id" /> {{ item.bot.name }}</span>
            <span class="mf-mention-handle">
              @{{ store.botRuntime[item.bot.id]?.botHandle || item.bot.name.toLowerCase() }}
            </span>
          </template>
          <template v-else-if="item.kind === 'memory'">
            <span class="mf-mention-file-path">🧠 {{ item.memory.title }}</span>
            <span class="mf-mention-handle">{{ t("composer.mentionMemoryTag") }}</span>
          </template>
          <template v-else>
            <span class="mf-mention-file-path">
              {{ item.file.isImage ? "🖼" : "📄" }} {{ item.file.relPath }}
            </span>
            <span class="mf-mention-handle">{{ formatBytes(item.file.size) }}</span>
          </template>
        </button>
        <div v-if="mentionItems.length === 0 && !loadingProjectFiles" class="mf-mention-empty">
          {{ t("composer.mentionEmpty") }}
        </div>
      </div>
    </div>

    <!-- Skill Picker Popover -->
    <div v-if="skillMenuOpen" data-composer-popover="skill" class="mf-floating-menu mf-skill-picker-menu">
      <div class="mf-cmd-palette-header">
        <span>{{ t("composer.skillHeader", { count: enabledSkills.length }) }}</span>
        <span class="mf-cmd-kbd-hint">{{ t("composer.skillKbd") }}</span>
      </div>
      <div class="mf-skill-picker-search">
        <input
          v-model="skillSearchQuery"
          type="text"
          class="mf-input"
          :placeholder="t('composer.skillSearchPlaceholder')"
          autofocus
        />
      </div>
      <div class="mf-skill-picker-list">
        <button
          v-for="sk in filteredSkills"
          :key="sk.name"
          type="button"
          class="mf-skill-picker-item"
          :class="{ active: selectedSkillNames.includes(sk.name) }"
          @click="toggleSkillSelection(sk.name)"
        >
          <span class="mf-ai-filter-check">
            {{ selectedSkillNames.includes(sk.name) ? "✓" : "" }}
          </span>
          <div class="mf-skill-picker-info">
            <div class="mf-skill-picker-name">
              <span>{{ sk.name }}</span>
              <span class="mf-ext-scope-badge" :class="sk.scope">
                {{ sk.scope === "project" ? t("common.project") : t("common.global") }}
              </span>
            </div>
            <div class="mf-skill-picker-desc">{{ sk.description }}</div>
          </div>
        </button>
        <div v-if="filteredSkills.length === 0" class="mf-mention-empty">
          {{ t("composer.skillEmpty") }}
        </div>
      </div>
    </div>

    <!-- Project Memory (@Memory) Picker Popover (MEM-03) -->
    <div
      v-if="memoryMenuOpen && isTopicChat"
      data-composer-popover="memory"
      class="mf-floating-menu mf-skill-picker-menu"
    >
      <div class="mf-cmd-palette-header">
        <span>{{ t("composer.memoryHeader", { count: availableProjectMemories.length }) }}</span>
        <button
          v-if="store.activeProject"
          type="button"
          class="mf-link-btn"
          @click="
            memoryMenuOpen = false;
            store.openProjectMemoryModal(store.activeProject.id);
          "
        >
          {{ t("composer.memoryManageLink") }}
        </button>
      </div>
      <div class="mf-skill-picker-search">
        <input
          v-model="memorySearchQuery"
          type="text"
          class="mf-input"
          :placeholder="t('composer.memorySearchPlaceholder')"
          autofocus
        />
      </div>
      <div class="mf-skill-picker-list">
        <button
          v-for="mem in availableProjectMemories"
          :key="mem.id"
          type="button"
          class="mf-skill-picker-item"
          :class="{ active: selectedMemoryIds.includes(mem.id) }"
          @click="toggleMemorySelection(mem.id)"
        >
          <span class="mf-ai-filter-check">
            {{ selectedMemoryIds.includes(mem.id) ? "✓" : "" }}
          </span>
          <div class="mf-skill-picker-info">
            <div class="mf-skill-picker-name">
              <span>{{ mem.title }}</span>
              <span class="mf-ext-scope-badge">
                {{
                  mem.category === "convention"
                    ? t("memory.catConvention")
                    : mem.category === "pitfall"
                      ? t("memory.catPitfall")
                      : t("memory.catDecision")
                }}
              </span>
            </div>
            <div class="mf-skill-picker-desc">{{ mem.content }}</div>
          </div>
        </button>
        <div v-if="availableProjectMemories.length === 0" class="mf-mention-empty">
          {{ t("composer.memoryEmpty") }}
        </div>
      </div>
    </div>

    <!-- Quick Snippets Popover (FR-PROMPT-01 + UX-07 Variables) -->
    <div v-if="snippetsMenuOpen" data-composer-popover="snippets" class="mf-floating-menu mf-snippets-popover">
      <template v-if="pendingVarSnippet && resolvedPendingSnippet">
        <div class="mf-cmd-palette-header" style="display: flex; align-items: center; justify-content: space-between; gap: 8px">
          <span>{{ pendingVarSnippet.title }} · {{ t("presetModal.varsPreviewTitle") }}</span>
          <button type="button" class="mf-mini-btn" @click="pendingVarSnippet = null">
            {{ t("presetModal.varsBackBtn") }}
          </button>
        </div>
        <div class="mf-prompt-vars-box" style="margin: 8px">
          <div
            v-for="v in resolvedPendingSnippet.variables"
            :key="v.name"
            class="mf-prompt-var-row"
          >
            <div class="mf-prompt-var-head">
              <code>{{ formatPromptVarToken(v.name) }}</code>
              <span class="mf-ext-scope-badge" :class="{ warn: !v.isBound }">
                {{ v.isBound ? t("presetModal.varsBoundTag") : t("presetModal.varsUnboundTag") }}
              </span>
            </div>
            <input
              v-model="snippetVarOverrides[v.name]"
              type="text"
              class="mf-input"
              :placeholder="
                v.name === 'files'
                  ? t('presetModal.varsFilesPlaceholder')
                  : v.autoValue
                    ? v.autoValue
                    : t('presetModal.varsInputPlaceholder', { name: v.name })
              "
            />
            <div
              v-if="v.name === 'files' && snippetCandidateFiles.length > 0"
              class="mf-ext-presets"
            >
              <span class="mf-muted">{{ t("presetModal.varsPickFilesLabel") }}</span>
              <button
                v-for="pf in snippetCandidateFiles.slice(0, 8)"
                :key="pf.relPath"
                type="button"
                class="mf-mini-btn"
                :class="{ primary: isSnippetFilePicked(pf.relPath) }"
                @click="toggleSnippetQuickFile(pf.relPath)"
              >
                {{ isSnippetFilePicked(pf.relPath) ? "✓ " : "+ " }}{{ pf.relPath }}
              </button>
            </div>
          </div>

          <div
            v-if="resolvedPendingSnippet.blockedSensitiveFiles.length > 0"
            class="mf-model-popover-err"
            style="font-size: 11.5px"
          >
            {{ t("presetModal.varsBlockedSensitive", { files: resolvedPendingSnippet.blockedSensitiveFiles.join(", ") }) }}
          </div>
          <div
            v-if="resolvedPendingSnippet.blockedOutOfDirFiles.length > 0"
            class="mf-model-popover-err"
            style="font-size: 11.5px"
          >
            {{ t("presetModal.varsBlockedOutOfDir", { files: resolvedPendingSnippet.blockedOutOfDirFiles.join(", ") }) }}
          </div>
          <div
            v-if="resolvedPendingSnippet.unboundNames.length > 0"
            class="mf-muted"
            style="font-size: 11.5px; color: var(--warning-text)"
          >
            {{ t("presetModal.varsUnboundWarn", { names: resolvedPendingSnippet.unboundNames.map(formatPromptVarToken).join(", ") }) }}
          </div>

          <div class="mf-muted" style="font-size: 11.5px">{{ t("presetModal.varsPreviewLabel") }}</div>
          <pre class="mf-prompt-vars-preview">{{ resolvedPendingSnippet.previewText }}</pre>

          <div class="mf-inline-row" style="justify-content: flex-end">
            <button type="button" class="mf-mini-btn" @click="pendingVarSnippet = null">
              {{ t("common.cancel") }}
            </button>
            <button type="button" class="mf-mini-btn primary" @click="confirmInsertVariableSnippet">
              {{ t("presetModal.varsInsertExpandedBtn") }}
            </button>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="mf-cmd-palette-header">
          <span>{{ t("composer.snippetsHeader", { count: allQuickSnippets.length }) }}</span>
        </div>
        <div class="mf-snippets-list">
          <div v-for="sn in allQuickSnippets" :key="sn.id" class="mf-snippet-row">
            <button
              type="button"
              class="mf-snippet-insert-btn"
              @click="void handleSelectSnippet(sn)"
            >
              <span class="mf-snippet-title">
                {{ sn.title }}
                <span v-if="sn.builtin" class="mf-ext-scope-badge">{{ t("composer.snippetsBuiltinTag") }}</span>
              </span>
              <span class="mf-snippet-preview">{{ sn.content }}</span>
            </button>
            <button
              v-if="!sn.builtin"
              type="button"
              class="mf-mini-btn danger"
              :title="t('composer.snippetsDeleteTitle')"
              @click="void store.deleteQuickSnippet(sn.id)"
            >
              🗑
            </button>
          </div>
        </div>
        <div class="mf-snippets-add-form">
          <input
            v-model="newSnippetTitle"
            type="text"
            class="mf-input"
            :placeholder="t('composer.snippetsTitlePlaceholder')"
          />
          <div class="mf-ext-presets">
            <span class="mf-muted">{{ t("presetModal.varsInsertLabel") }}</span>
            <button
              v-for="vName in BUILTIN_PROMPT_VARIABLES"
              :key="vName"
              type="button"
              class="mf-mini-btn"
              @click="insertVarTokenToNewSnippet(vName)"
            >
              + {{ formatPromptVarToken(vName) }}
            </button>
          </div>
          <textarea
            v-model="newSnippetContent"
            rows="2"
            class="mf-textarea-field"
            :placeholder="t('composer.snippetsContentPlaceholder')"
          />
          <button
            type="button"
            class="mf-mini-btn primary"
            :disabled="!newSnippetTitle.trim() || !newSnippetContent.trim()"
            @click="void handleAddSnippet()"
          >
            {{ t("composer.snippetsAddBtn") }}
          </button>
        </div>
      </template>
    </div>

    <!-- Git Branch Indicator Bar above Input Box (renders empty when non-Git or unbound) -->
    <div v-if="activeGitBranch" class="mf-composer-git-bar">
      <button
        type="button"
        data-composer-trigger="git"
        class="mf-git-branch-pill"
        :title="t('composer.gitBranchTitle', { branch: activeGitBranch })"
        @click="openGitContextPopover"
      >
        <svg
          class="mf-git-branch-icon"
          viewBox="0 0 16 16"
          width="13"
          height="13"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            d="M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.493 2.493 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Zm-6 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm8.25-.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM4.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z"
          />
        </svg>
        <span class="mf-git-branch-name">{{ activeGitBranch }}</span>
      </button>
    </div>

    <!-- Unified Composer Card (v0.8.1) -->
    <div class="mf-composer-card">
      <input
        ref="fileInputRef"
        type="file"
        multiple
        class="mf-hidden-input"
        @change="handleFileSelect"
      />

      <textarea
        ref="textareaRef"
        v-model="inputText"
        class="mf-textarea"
        :style="
          composerHeight !== null
            ? { height: `${composerHeight}px`, maxHeight: `${composerHeight}px` }
            : undefined
        "
        rows="2"
        :placeholder="composerPlaceholderText"
        @compositionstart="handleCompositionStart"
        @compositionend="handleCompositionEnd"
        @input="syncCursor"
        @click="syncCursor"
        @keyup="syncCursor"
        @keydown="handleKeydown"
        @paste="handlePaste"
      />

      <div class="mf-composer-footer">
        <div class="mf-composer-footer-left">
          <button
            type="button"
            data-composer-trigger="plus"
            class="mf-ghost-tool-btn icon-only"
            :class="{ active: plusMenuOpen }"
            :title="t('composer.plusBtnTitle')"
            @click="togglePlusMenu"
          >
            ＋
          </button>

          <button
            v-if="enabledSkills.length > 0"
            type="button"
            data-composer-trigger="skill"
            class="mf-ghost-tool-btn"
            :class="{ active: skillMenuOpen || selectedSkillNames.length > 0 }"
            :title="t('composer.skillBtnTitle')"
            @click="toggleSkillMenu"
          >
            <span>🧩</span>
            <span>{{ selectedSkillNames.length > 0 ? `Skill (${selectedSkillNames.length})` : "Skill" }}</span>
          </button>

          <button
            v-if="isTopicChat"
            type="button"
            data-composer-trigger="memory"
            class="mf-ghost-tool-btn"
            :class="{ active: memoryMenuOpen || stagedProjectMemories.length > 0 }"
            :title="t('composer.memoryBtnTitle')"
            @click="toggleMemoryMenu"
          >
            <span>🧠</span>
            <span>
              {{
                stagedProjectMemories.length > 0
                  ? t("composer.memoryBtnCount", { count: stagedProjectMemories.length })
                  : t("composer.memoryBtn")
              }}
            </span>
          </button>

          <button
            type="button"
            data-composer-trigger="slash"
            class="mf-ghost-tool-btn"
            :class="{ active: showCommandPalette }"
            :title="t('composer.slashBtnTitle')"
            @click="toggleSlashMenu"
          >
            <span class="mf-slash-glyph">/</span>
            <span>{{ t("composer.menuBtn") }}</span>
          </button>

          <button
            type="button"
            data-composer-trigger="snippets"
            class="mf-ghost-tool-btn"
            :class="{ active: snippetsMenuOpen }"
            :title="t('composer.snippetsBtnTitle')"
            @mousedown="captureSelectionBeforeSnippetMenu"
            @click="toggleSnippetsMenu"
          >
            <span>⚡</span>
            <span>{{ t("composer.snippetsBtn") }}</span>
          </button>

          <button
            v-for="dbot in activeDirectCliBots"
            :key="`dmode_${dbot.id}`"
            type="button"
            class="mf-ghost-tool-btn mf-opencode-mode-btn"
            :class="{ 'is-build': isDirectBotBuild(dbot) }"
            :title="
              isDirectBotBuild(dbot)
                ? `${dbot.name} · ${t('composer.opencodeSwitchToPlanTitle')}`
                : `${dbot.name} · ${t('composer.opencodeSwitchToBuildTitle')}`
            "
            @click="toggleDirectBotMode(dbot)"
          >
            {{ directModeToggleLabel(dbot) }}
          </button>
        </div>

        <div class="mf-composer-footer-right">
          <template v-if="store.activeChatId && hasApiOrDirectBot && contextPlanPreview">
            <button
              ref="contextTriggerRef"
              type="button"
              class="mf-ctx-pill-compact"
              :class="meterTierClass"
              :title="
                t('composer.ctxPillTitle', {
                  count: contextPlanPreview.breakdown.historyMessageCount,
                  used: formatTokenCount(contextPlanPreview.breakdown.totalTokens),
                  budget: formatTokenCount(contextPlanPreview.breakdown.budgetTokens),
                })
              "
              @click="toggleContextPopover"
            >
              <span class="mf-ctx-dot" :class="meterTierClass" />
              <span>
                {{
                  Number.isFinite(contextPlanPreview.breakdown.budgetTokens)
                    ? t("composer.ctxCompactLabel", {
                        pct: Math.min(999, Math.round(contextPlanPreview.breakdown.usageRatio * 100)),
                        used: formatTokenCount(contextPlanPreview.breakdown.totalTokens),
                        budget: formatTokenCount(contextPlanPreview.breakdown.budgetTokens),
                      })
                    : t("composer.ctxCompactMax", {
                        count: contextPlanPreview.breakdown.historyMessageCount,
                        used: formatTokenCount(contextPlanPreview.breakdown.totalTokens),
                      })
                }}
              </span>
              <span v-if="contextPlanPreview.breakdown.trimmedCount > 0" class="mf-ctx-micro-tag">
                {{ t("composer.ctxTrimmed", { count: contextPlanPreview.breakdown.trimmedCount }) }}
              </span>
              <span v-if="contextPlanPreview.breakdown.excludedCount > 0" class="mf-ctx-micro-tag">
                {{ t("composer.ctxExcluded", { count: contextPlanPreview.breakdown.excludedCount }) }}
              </span>
            </button>

            <button
              v-if="isGroupChat && store.isGroupContextShared(store.activeChatId)"
              type="button"
              class="mf-ctx-policy-btn"
              :class="{ active: overridePeerPolicy !== null }"
              :title="turnPeerOverrideNote"
              @click="cycleTurnPeerPolicyOverride"
            >
              {{ turnPeerOverrideLabel }}
            </button>

            <button
              v-if="showReportAlertInFooter"
              type="button"
              class="mf-ctx-report-alert-btn"
              :disabled="store.isGeneratingMeetingReport(store.activeChatId)"
              :title="
                store.isGeneratingMeetingReport(store.activeChatId)
                  ? t('header.reportGeneratingBtnTitle')
                  : t('composer.reportAlertTitle')
              "
              @click="store.openMeetingReportModal()"
            >
              {{
                store.isGeneratingMeetingReport(store.activeChatId)
                  ? t("header.reportGeneratingBtn")
                  : t("composer.reportAlertBtn")
              }}
            </button>
          </template>
          <span
            v-else-if="store.activeChatId && hasLocalAgentBot"
            class="mf-muted"
            style="font-size: 11px"
          >
            {{ t("composer.agentLocalCtxHint") }}
          </span>

          <button
            v-if="store.activeProgressList.length > 0"
            type="button"
            class="mf-send-btn stop compact"
            :disabled="store.activeCancelPhase === 'cancelling'"
            @click="store.cancelActiveExecution()"
          >
            {{ store.activeCancelPhase === "cancelling" ? t("composer.cancelling") : t("composer.stop") }}
          </button>
          <button
            type="button"
            class="mf-send-btn compact"
            :disabled="
              isSending ||
              Boolean(contextPlanPreview?.breakdown.overHardLimit) ||
              (!inputText.trim() &&
                stagedFiles.length === 0 &&
                stagedProjectFiles.length === 0 &&
                activeStagedExtractedDocs.length === 0)
            "
            @click="submit(false)"
          >
            {{ t("composer.send") }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="isDragging" class="mf-drop-overlay">{{ t("composer.dropOverlay") }}</div>
  </div>
</template>
