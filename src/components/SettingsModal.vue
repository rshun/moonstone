<script setup lang="ts">
import { diagnostic, sourceLabel } from "@/i18n/messages";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n, type I18nKey } from "@/i18n";
import {
  BUILTIN_CHAT_FONT_PRESETS,
  formatSystemFontDisplayLabel,
} from "@/services/chatFonts";
import { BUILT_IN_QUICK_SNIPPETS } from "@/services/workspace";
import { useWorkbenchStore } from "@/stores/workbench";
import type {
  BackupCreateResult,
  BackupInspectionResult,
  BotConfig,
  CloudSyncCandidate,
  ColorPalette,
  DetectedExtensionPathItem,
  EngineProviderConfig,
  McpServerSummary,
  McpSourceEntry,
  QuickSnippet,
  ReasoningEffort,
  ThemeMode,
  UsageLedgerSummary,
  UsageTotals,
} from "@/types/workbench";
import { THEME_PALETTES } from "@/utils/icons";
import {
  isDirect,
  isLocalModelProvider,
  isValidReasoningEffort,
} from "@/services/apiChat";
import {
  buildApiProfileForEngineModel,
  CLI_DEFAULT_MODEL_KEY,
  findBotForEngineModel,
  findBuiltinEnginePreset,
  listCandidateModelKeysForEngine,
  rawModelFromKey,
} from "@/services/engines";
import {
  checkApiProfile,
  deleteApiSecret,
  detectCloudSyncDirsNative,
  getUsageLedgerSummaryNative,
  hasApiSecret,
  pickAgentsMdFileNative,
  pickLocalDirectory,
  pickMcpConfigFileNative,
  probeLocalModelServicesNative,
  saveApiSecret,
} from "@/utils/nativeBridge";

const props = defineProps<{ open: boolean; initialTab?: string | null }>();
const emit = defineEmits<{ (e: "close"): void }>();

const store = useWorkbenchStore();
const { t, locale } = useI18n();
const PALETTE_I18N: Record<ColorPalette, { nameKey: I18nKey; descKey: I18nKey }> = {
  ocean: { nameKey: "palette.ocean.name", descKey: "palette.ocean.desc" },
  emerald: { nameKey: "palette.emerald.name", descKey: "palette.emerald.desc" },
  amber: { nameKey: "palette.amber.name", descKey: "palette.amber.desc" },
  rose: { nameKey: "palette.rose.name", descKey: "palette.rose.desc" },
  violet: { nameKey: "palette.violet.name", descKey: "palette.violet.desc" },
  graphite: { nameKey: "palette.graphite.name", descKey: "palette.graphite.desc" },
  teal: { nameKey: "palette.teal.name", descKey: "palette.teal.desc" },
  indigo: { nameKey: "palette.indigo.name", descKey: "palette.indigo.desc" },
  terracotta: { nameKey: "palette.terracotta.name", descKey: "palette.terracotta.desc" },
  sage: { nameKey: "palette.sage.name", descKey: "palette.sage.desc" },
};

type SettingsTab =
  | "general"
  | "appearance"
  | "shortcuts"
  | "models"
  | "api"
  | "skills"
  | "mcp"
  | "snippets"
  | "agentsMd"
  | "sync"
  | "backup"
  | "usage"
  | "about";

const activeTab = ref<SettingsTab>("general");

// --- Engines (Models & API) Tab State ---
const selectedModelEngineId = ref<string>("antigravity");
const selectedApiEngineId = ref<string>("deepseek");
const engineSecretDraft = ref<string>("");
const engineHasSavedSecret = reactive<Record<string, boolean>>({});
const engineStatusMsg = reactive<Record<string, string>>({});
const engineBusy = reactive<Record<string, boolean>>({});
const engineFetchingModels = reactive<Record<string, boolean>>({});
const engineNewModelInput = reactive<Record<string, string>>({});
const engineBaseUrlConfirm = reactive<Record<string, boolean>>({});
const engineInitialBaseUrl = reactive<Record<string, string>>({});
const engineBuildConfirm = reactive<Record<string, boolean>>({});
const scanningLocalEnvironment = ref<boolean>(false);
const localEnvReadyMap = reactive<Record<string, boolean>>({});
const replacingBotId = ref<string | null>(null);
const replacementModelDraft = ref<string>("");
const blockedRemovalNotice = ref<{
  engineId: string;
  botId: string;
  botName: string;
  projectCount: number;
} | null>(null);

const modelTabEngines = computed<EngineProviderConfig[]>(() =>
  store.engineProviders.filter((e) => e.tab === "models"),
);
const apiTabEngines = computed<EngineProviderConfig[]>(() =>
  store.engineProviders.filter((e) => e.tab === "api"),
);

const enabledLocalModelsCount = computed<number>(() =>
  store.enabledModels.filter(
    (b) => b.api && (isDirect(b.api.provider) || isLocalModelProvider(b.api.provider)),
  ).length,
);
const enabledApiModelsCount = computed<number>(() =>
  store.enabledModels.filter(
    (b) => b.api && !isDirect(b.api.provider) && !isLocalModelProvider(b.api.provider),
  ).length,
);

const activeModelEngine = computed<EngineProviderConfig | null>(() => {
  const list = modelTabEngines.value;
  return list.find((e) => e.id === selectedModelEngineId.value) ?? list[0] ?? null;
});
const activeApiEngine = computed<EngineProviderConfig | null>(() => {
  const list = apiTabEngines.value;
  return list.find((e) => e.id === selectedApiEngineId.value) ?? list[0] ?? null;
});

function countEnabledModelsForEngine(engineId: string): number {
  return store.bots.filter((b) => b.providerId === engineId && b.enabled).length;
}

async function refreshEngineSecretPresence(eng: EngineProviderConfig | null): Promise<void> {
  if (!eng || isDirect(eng.provider) || isLocalModelProvider(eng.provider) || !eng.secretId) {
    return;
  }
  engineInitialBaseUrl[eng.id] = (eng.baseUrl || "").trim();
  try {
    engineHasSavedSecret[eng.id] = await hasApiSecret(eng.secretId);
  } catch {
    engineHasSavedSecret[eng.id] = false;
  }
}

watch(activeApiEngine, (eng) => {
  engineSecretDraft.value = "";
  replacingBotId.value = null;
  blockedRemovalNotice.value = null;
  void refreshEngineSecretPresence(eng);
});

watch(activeModelEngine, () => {
  replacingBotId.value = null;
  blockedRemovalNotice.value = null;
});

watch(
  () => props.initialTab,
  (tab) => {
    if (tab && ["general", "appearance", "shortcuts", "models", "api", "skills", "mcp", "snippets", "agentsMd", "sync", "backup", "usage", "about"].includes(tab)) {
      activeTab.value = tab as SettingsTab;
    }
  },
  { immediate: true },
);

watch(
  () => store.settingsOpenRequest?.seq,
  () => {
    const reqTab = store.settingsOpenRequest?.tab;
    if (reqTab && ["models", "api", "general", "appearance", "shortcuts", "skills", "mcp", "snippets", "agentsMd", "sync", "backup", "usage", "about"].includes(reqTab)) {
      activeTab.value = reqTab as SettingsTab;
    }
  },
);

async function scanAllLocalEngines(): Promise<void> {
  if (scanningLocalEnvironment.value) return;
  scanningLocalEnvironment.value = true;
  try {
    const cliEngines = modelTabEngines.value.filter((e) => isDirect(e.provider));
    await Promise.allSettled(
      cliEngines.map(async (eng) => {
        try {
          const probe = buildApiProfileForEngineModel(eng, CLI_DEFAULT_MODEL_KEY);
          await checkApiProfile(probe);
          localEnvReadyMap[eng.id] = true;
        } catch {
          localEnvReadyMap[eng.id] = false;
        }
      }),
    );
    try {
      const localSvcs = await probeLocalModelServicesNative();
      for (const svc of localSvcs) {
        localEnvReadyMap[svc.provider] = svc.reachable;
        if (svc.reachable && svc.models.length > 0) {
          const eng = modelTabEngines.value.find((e) => e.id === svc.provider);
          if (eng) {
            await store.saveEngineProvider({
              ...eng,
              baseUrl: eng.baseUrl?.trim() || svc.baseUrl,
              cachedModels: Array.from(new Set([...(eng.cachedModels || []), ...svc.models])),
            });
          }
        }
      }
    } catch {
      // Ignore local service probe error in non-desktop environments
    }
  } finally {
    scanningLocalEnvironment.value = false;
  }
}

async function handlePatchEngine(
  eng: EngineProviderConfig,
  patch: Partial<EngineProviderConfig>,
): Promise<void> {
  if (patch.directMode === "build" && eng.directMode !== "build" && !engineBuildConfirm[eng.id]) {
    engineStatusMsg[eng.id] = t("bot.msg.buildModeConfirmRequired");
    return;
  }
  const initialUrl = engineInitialBaseUrl[eng.id] ?? (eng.baseUrl || "").trim();
  const nextUrl = (patch.baseUrl ?? eng.baseUrl ?? "").trim();
  if (
    eng.tab === "api" &&
    eng.authMode === "stored" &&
    engineHasSavedSecret[eng.id] &&
    nextUrl !== initialUrl &&
    !engineBaseUrlConfirm[eng.id]
  ) {
    engineStatusMsg[eng.id] = t("bot.msg.baseUrlConfirmSave");
    return;
  }
  await store.saveEngineProvider({ ...eng, ...patch });
  engineInitialBaseUrl[eng.id] = nextUrl;
  engineStatusMsg[eng.id] = "";
}

async function handleSaveEngineSecret(eng: EngineProviderConfig): Promise<void> {
  const raw = engineSecretDraft.value.trim();
  if (!raw || !eng.secretId) return;
  engineBusy[eng.id] = true;
  engineStatusMsg[eng.id] = "";
  try {
    await saveApiSecret(eng.secretId, raw);
    engineHasSavedSecret[eng.id] = true;
    engineSecretDraft.value = "";
    await store.saveEngineProvider({ ...eng, authMode: "stored", enabled: true });
    engineStatusMsg[eng.id] = t("engines.msgSecretSaved");
  } catch (err) {
    engineStatusMsg[eng.id] = err instanceof Error ? err.message : String(err);
  } finally {
    engineBusy[eng.id] = false;
  }
}

async function handleClearEngineSecret(eng: EngineProviderConfig): Promise<void> {
  if (!eng.secretId) return;
  try {
    await deleteApiSecret(eng.secretId);
    engineHasSavedSecret[eng.id] = false;
    engineSecretDraft.value = "";
    engineStatusMsg[eng.id] = t("bot.msg.secretCleared");
  } catch (err) {
    engineStatusMsg[eng.id] = err instanceof Error ? err.message : String(err);
  }
}

async function handleTestEngineConnection(eng: EngineProviderConfig): Promise<void> {
  engineBusy[eng.id] = true;
  engineStatusMsg[eng.id] = "";
  try {
    if (engineSecretDraft.value.trim() && eng.secretId && !isDirect(eng.provider)) {
      await saveApiSecret(eng.secretId, engineSecretDraft.value.trim());
      engineHasSavedSecret[eng.id] = true;
      engineSecretDraft.value = "";
    }
    const candidates = listCandidateModelKeysForEngine(eng, store.bots);
    const sampleModel = isDirect(eng.provider)
      ? CLI_DEFAULT_MODEL_KEY
      : (candidates[0] || "test-model");
    const profile = buildApiProfileForEngineModel(eng, sampleModel);
    await checkApiProfile(profile);
    if (isDirect(eng.provider)) {
      localEnvReadyMap[eng.id] = true;
      engineStatusMsg[eng.id] = t("bot.msg.directCliFound");
    } else {
      engineStatusMsg[eng.id] = t("bot.msg.apiConfigValid");
    }
  } catch (err) {
    engineStatusMsg[eng.id] = err instanceof Error ? err.message : String(err);
  } finally {
    engineBusy[eng.id] = false;
  }
}

async function handleRefreshEngineModelList(eng: EngineProviderConfig): Promise<void> {
  engineFetchingModels[eng.id] = true;
  engineStatusMsg[eng.id] = "";
  try {
    if (engineSecretDraft.value.trim() && eng.secretId && !isDirect(eng.provider)) {
      await saveApiSecret(eng.secretId, engineSecretDraft.value.trim());
      engineHasSavedSecret[eng.id] = true;
      engineSecretDraft.value = "";
    }
    const { models, missingModelIds } = await store.refreshEngineModels(eng.id);
    if (models.length === 0) {
      engineStatusMsg[eng.id] =
        eng.provider === "codex"
          ? t("bot.msg.codexCacheMissing")
          : isDirect(eng.provider)
            ? t("bot.msg.cliModelsUnsupported")
            : t("bot.msg.apiModelsEmpty");
    } else if (missingModelIds.length > 0) {
      engineStatusMsg[eng.id] = t("engines.msgFetchedWithMissing", {
        count: models.length,
        missing: missingModelIds.length,
      });
    } else {
      engineStatusMsg[eng.id] = t("bot.msg.modelsFetched", { count: models.length });
    }
  } catch (err) {
    engineStatusMsg[eng.id] = err instanceof Error ? err.message : String(err);
  } finally {
    engineFetchingModels[eng.id] = false;
  }
}

function getEnabledEntryForModel(eng: EngineProviderConfig, modelKey: string): BotConfig | undefined {
  const found = findBotForEngineModel(eng.id, eng.provider, modelKey, store.bots);
  return found?.enabled ? found : undefined;
}

async function handleToggleSubModel(
  eng: EngineProviderConfig,
  modelKey: string,
  enable: boolean,
): Promise<void> {
  blockedRemovalNotice.value = null;
  engineStatusMsg[eng.id] = "";
  if (enable && engineSecretDraft.value.trim() && eng.secretId && !isDirect(eng.provider)) {
    try {
      await saveApiSecret(eng.secretId, engineSecretDraft.value.trim());
      engineHasSavedSecret[eng.id] = true;
      engineSecretDraft.value = "";
    } catch (err) {
      engineStatusMsg[eng.id] = err instanceof Error ? err.message : String(err);
      return;
    }
  }
  const res = await store.toggleEngineModelEnabled(eng.id, modelKey, enable);
  if (!res.ok && res.reason === "has_private_projects" && res.botId) {
    const bot = store.bots.find((b) => b.id === res.botId);
    blockedRemovalNotice.value = {
      engineId: eng.id,
      botId: res.botId,
      botName: bot?.name || modelKey,
      projectCount: res.projectCount || 1,
    };
    startReplaceFlow(eng, res.botId);
  }
}

async function handleAddCustomModelToEngine(eng: EngineProviderConfig): Promise<void> {
  const raw = (engineNewModelInput[eng.id] || "").trim();
  if (!raw) return;
  await handleToggleSubModel(eng, raw, true);
  engineNewModelInput[eng.id] = "";
}

function startReplaceFlow(eng: EngineProviderConfig, targetBotId: string): void {
  replacingBotId.value = targetBotId;
  const targetBot = store.bots.find((b) => b.id === targetBotId);
  const candidates = listCandidateModelKeysForEngine(eng, store.bots).filter((k) => {
    const existing = findBotForEngineModel(eng.id, eng.provider, k, store.bots);
    return !existing || existing.id === targetBotId;
  });
  const currentRaw = targetBot?.api?.model || "";
  const firstAlt = candidates.find((k) => rawModelFromKey(eng.provider, k) !== currentRaw);
  replacementModelDraft.value = firstAlt ? rawModelFromKey(eng.provider, firstAlt) : "";
}

async function confirmReplaceModel(eng: EngineProviderConfig, targetBotId: string): Promise<void> {
  const nextRaw = replacementModelDraft.value.trim();
  if (!isDirect(eng.provider) && !nextRaw) {
    engineStatusMsg[eng.id] = t("engines.msgReplacementRequired");
    return;
  }
  try {
    await store.replaceDeprecatedModel(
      eng.id,
      targetBotId,
      nextRaw || CLI_DEFAULT_MODEL_KEY,
    );
    replacingBotId.value = null;
    replacementModelDraft.value = "";
    blockedRemovalNotice.value = null;
    store.showToast(t("engines.msgReplacedSuccess"));
  } catch (err) {
    engineStatusMsg[eng.id] = err instanceof Error ? err.message : String(err);
  }
}

async function handleCreateCustomApi(): Promise<void> {
  const created = await store.addCustomCompatibleEngine();
  selectedApiEngineId.value = created.id;
}

async function handleDeleteCustomApi(eng: EngineProviderConfig): Promise<void> {
  const res = await store.deleteCustomCompatibleEngine(eng.id);
  if (!res.ok && res.reason === "has_private_projects") {
    engineStatusMsg[eng.id] = t("engines.msgCannotDeleteProviderWithProjects", {
      count: res.projectCount || 1,
    });
    return;
  }
  if (res.ok) {
    selectedApiEngineId.value = apiTabEngines.value[0]?.id || "deepseek";
  }
}

async function handleChangeSubModelEffort(bot: BotConfig, rawVal: string): Promise<void> {
  const nextEff: ReasoningEffort | undefined = isValidReasoningEffort(rawVal) ? rawVal : undefined;
  await store.updateBotReasoningEffort(bot.id, nextEff);
}
const settingsModalRef = ref<HTMLElement | null>(null);
const SETTINGS_MODAL_SIZE_KEY = "moonstone_settings_modal_size";

function readStoredSettingsSize(): { width: number; height: number } | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SETTINGS_MODAL_SIZE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { width?: unknown; height?: unknown };
    if (
      typeof parsed?.width === "number" &&
      typeof parsed?.height === "number" &&
      Number.isFinite(parsed.width) &&
      Number.isFinite(parsed.height) &&
      parsed.width >= 720 &&
      parsed.height >= 500
    ) {
      return { width: Math.round(parsed.width), height: Math.round(parsed.height) };
    }
  } catch {
    // ignore malformed localStorage
  }
  return null;
}

const modalCustomSize = ref<{ width: number; height: number } | null>(readStoredSettingsSize());
const modalAnchorPos = ref<{ left: number; top: number } | null>(null);
const modalResizeStyle = computed(() => {
  const style: Record<string, string> = {};
  if (modalCustomSize.value) {
    style.width = `${modalCustomSize.value.width}px`;
    style.height = `${modalCustomSize.value.height}px`;
  }
  if (modalAnchorPos.value) {
    style.position = "fixed";
    style.left = `${modalAnchorPos.value.left}px`;
    style.top = `${modalAnchorPos.value.top}px`;
    style.margin = "0";
  }
  return Object.keys(style).length > 0 ? style : undefined;
});

let resizeEdge: "right" | "bottom" | "corner" | null = null;
let resizeStartX = 0;
let resizeStartY = 0;
let resizeStartW = 0;
let resizeStartH = 0;

function onModalResizeMove(ev: MouseEvent): void {
  if (!resizeEdge || typeof window === "undefined") return;
  const anchorLeft = modalAnchorPos.value?.left ?? 12;
  const anchorTop = modalAnchorPos.value?.top ?? 12;
  const maxW = Math.max(640, window.innerWidth - anchorLeft - 12);
  const maxH = Math.max(460, window.innerHeight - anchorTop - 12);
  const minW = Math.min(720, maxW);
  const minH = Math.min(500, maxH);
  let nextW = resizeStartW;
  let nextH = resizeStartH;
  if (resizeEdge === "right" || resizeEdge === "corner") {
    nextW = Math.max(minW, Math.min(maxW, Math.round(resizeStartW + (ev.clientX - resizeStartX))));
  }
  if (resizeEdge === "bottom" || resizeEdge === "corner") {
    nextH = Math.max(minH, Math.min(maxH, Math.round(resizeStartH + (ev.clientY - resizeStartY))));
  }
  modalCustomSize.value = { width: nextW, height: nextH };
}

function stopModalResize(): void {
  if (!resizeEdge) return;
  resizeEdge = null;
  document.removeEventListener("mousemove", onModalResizeMove);
  document.removeEventListener("mouseup", stopModalResize);
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
  if (modalCustomSize.value && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SETTINGS_MODAL_SIZE_KEY, JSON.stringify(modalCustomSize.value));
    } catch {
      // ignore storage quota errors
    }
  }
}

function startModalResize(edge: "right" | "bottom" | "corner", ev: MouseEvent): void {
  if (ev.button !== 0) return;
  const el = settingsModalRef.value;
  if (!el) return;
  ev.preventDefault();
  const rect = el.getBoundingClientRect();
  // Lock top-left corner while resizing so only the dragged edge moves 1:1 with the cursor.
  modalAnchorPos.value = { left: Math.round(rect.left), top: Math.round(rect.top) };
  resizeEdge = edge;
  resizeStartX = ev.clientX;
  resizeStartY = ev.clientY;
  resizeStartW = Math.round(rect.width);
  resizeStartH = Math.round(rect.height);
  document.body.style.userSelect = "none";
  document.body.style.cursor =
    edge === "right" ? "ew-resize" : edge === "bottom" ? "ns-resize" : "nwse-resize";
  document.addEventListener("mousemove", onModalResizeMove);
  document.addEventListener("mouseup", stopModalResize);
}

function resetModalSize(): void {
  modalCustomSize.value = null;
  modalAnchorPos.value = null;
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(SETTINGS_MODAL_SIZE_KEY);
  }
}

const agentsMdPathDraft = ref("");
const detectedAgentsMdFiles = computed(() =>
  store.detectedExtensionPaths.items.filter((i) => i.kind === "agents_md_file"),
);

async function saveAgentsMdPath(rawPath?: string): Promise<void> {
  const nextPath = (rawPath ?? agentsMdPathDraft.value).trim();
  agentsMdPathDraft.value = nextPath;
  await store.saveExtensionsConfig({
    ...store.extensionsConfig,
    agentsMdPath: nextPath,
  });
}

async function browseAgentsMdFile(): Promise<void> {
  const picked = await pickAgentsMdFileNative();
  if (picked) {
    await saveAgentsMdPath(picked);
  } else {
    store.showToast(t("settings.msg.filePickerUnsupported"));
  }
}

async function openAgentsMdForEdit(pathOverride?: string): Promise<void> {
  const target = (pathOverride ?? agentsMdPathDraft.value).trim() || "~/.moonstone/AGENTS.md";
  if (!store.extensionsConfig.agentsMdPath?.trim() && target === "~/.moonstone/AGENTS.md") {
    await saveAgentsMdPath(target);
  }
  await store.openExtensionPath("agents_md", target);
}
const newSkillsDirInput = ref("");
const skillSearch = ref("");
const customMcpPathInput = ref("");
const customMcpLabelInput = ref("");
const customMcpFormat = ref<"auto" | "json" | "toml">("auto");
const probingServer = reactive<Record<string, boolean>>({});
const expandedMcpTools = reactive<Record<string, boolean>>({});
const zoomPercentDraft = ref<string | number>("100");
const fontSizeDraft = ref<string | number>("14");
const aiTimeoutDraft = ref<string | number>("");
let zoomInputTimer: ReturnType<typeof setTimeout> | null = null;
let fontSizeInputTimer: ReturnType<typeof setTimeout> | null = null;
let aiTimeoutInputTimer: ReturnType<typeof setTimeout> | null = null;

function clearSettingsDraftTimers(): void {
  if (zoomInputTimer !== null) {
    clearTimeout(zoomInputTimer);
    zoomInputTimer = null;
  }
  if (fontSizeInputTimer !== null) {
    clearTimeout(fontSizeInputTimer);
    fontSizeInputTimer = null;
  }
  if (aiTimeoutInputTimer !== null) {
    clearTimeout(aiTimeoutInputTimer);
    aiTimeoutInputTimer = null;
  }
}

function normalizeNumberInputDraft(raw: string | number | null | undefined): string {
  return raw === null || raw === undefined ? "" : String(raw).trim();
}

// Shortcuts tab state
const editingShortcutId = ref<string | null>(null);
const editingShortcutDraft = ref<string>("");

interface ShortcutRow {
  id: string;
  labelKey: I18nKey;
  current: string;
  defaultBinding: string;
  isGlobal?: boolean;
}

const shortcutRows = computed<ShortcutRow[]>(() => [
  {
    id: "globalWake",
    labelKey: "settings.shortcutCmdGlobalWake",
    current: store.globalShortcut || "",
    defaultBinding: "",
    isGlobal: true,
  },
  {
    id: "openSettings",
    labelKey: "settings.shortcutCmdOpenSettings",
    current: store.customShortcuts.openSettings || store.DEFAULT_APP_SHORTCUTS.openSettings,
    defaultBinding: store.DEFAULT_APP_SHORTCUTS.openSettings,
  },
  {
    id: "quickSwitch",
    labelKey: "settings.shortcutCmdQuickSwitch",
    current: store.customShortcuts.quickSwitch || store.DEFAULT_APP_SHORTCUTS.quickSwitch,
    defaultBinding: store.DEFAULT_APP_SHORTCUTS.quickSwitch,
  },
  {
    id: "toggleSidebar",
    labelKey: "settings.shortcutCmdToggleSidebar",
    current: store.customShortcuts.toggleSidebar || store.DEFAULT_APP_SHORTCUTS.toggleSidebar,
    defaultBinding: store.DEFAULT_APP_SHORTCUTS.toggleSidebar,
  },
  {
    id: "zoomIn",
    labelKey: "settings.shortcutCmdZoomIn",
    current: store.customShortcuts.zoomIn || store.DEFAULT_APP_SHORTCUTS.zoomIn,
    defaultBinding: store.DEFAULT_APP_SHORTCUTS.zoomIn,
  },
  {
    id: "zoomOut",
    labelKey: "settings.shortcutCmdZoomOut",
    current: store.customShortcuts.zoomOut || store.DEFAULT_APP_SHORTCUTS.zoomOut,
    defaultBinding: store.DEFAULT_APP_SHORTCUTS.zoomOut,
  },
  {
    id: "zoomReset",
    labelKey: "settings.shortcutCmdZoomReset",
    current: store.customShortcuts.zoomReset || store.DEFAULT_APP_SHORTCUTS.zoomReset,
    defaultBinding: store.DEFAULT_APP_SHORTCUTS.zoomReset,
  },
]);

function startEditShortcut(row: ShortcutRow): void {
  editingShortcutId.value = row.id;
  editingShortcutDraft.value = row.current;
}

function cancelEditShortcut(): void {
  editingShortcutId.value = null;
  editingShortcutDraft.value = "";
}

function formatCapturedShortcut(ev: KeyboardEvent): string | null {
  if (ev.key === "Escape") {
    cancelEditShortcut();
    return null;
  }
  if (["Control", "Shift", "Alt", "Meta"].includes(ev.key)) return null;
  const parts: string[] = [];
  if (ev.ctrlKey || ev.metaKey) parts.push("Ctrl");
  if (ev.altKey) parts.push("Alt");
  if (ev.shiftKey) parts.push("Shift");
  if (parts.length === 0) return null;
  let keyLabel = ev.key;
  if (keyLabel === " ") keyLabel = "Space";
  else if (keyLabel === "，" || (ev.code === "Comma" && !ev.shiftKey)) keyLabel = ",";
  else if (keyLabel === "、" || (ev.code === "Backslash" && !ev.shiftKey)) keyLabel = "\\";
  else if (keyLabel.length === 1) keyLabel = keyLabel.toUpperCase();
  parts.push(keyLabel);
  return parts.join("+");
}

function handleShortcutCaptureKeydown(ev: KeyboardEvent, row: ShortcutRow): void {
  if (ev.key === "Enter") {
    ev.preventDefault();
    void saveEditingShortcut(row);
    return;
  }
  if (ev.key === "Escape") {
    ev.preventDefault();
    cancelEditShortcut();
    return;
  }
  if (ev.key === "Backspace" && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
    return;
  }
  const captured = formatCapturedShortcut(ev);
  if (captured) {
    ev.preventDefault();
    editingShortcutDraft.value = captured;
  }
}

async function saveEditingShortcut(row: ShortcutRow): Promise<void> {
  const val = editingShortcutDraft.value.trim();
  if (row.isGlobal) {
    const ok = await store.setGlobalShortcut(val);
    if (ok) cancelEditShortcut();
    return;
  }
  await store.setCustomShortcut(row.id, val);
  cancelEditShortcut();
}

async function resetSingleShortcut(row: ShortcutRow): Promise<void> {
  if (row.isGlobal) {
    await store.setGlobalShortcut("");
    if (editingShortcutId.value === row.id) cancelEditShortcut();
    return;
  }
  await store.setCustomShortcut(row.id, "");
  if (editingShortcutId.value === row.id) cancelEditShortcut();
}

async function handleResetAllShortcuts(): Promise<void> {
  cancelEditShortcut();
  await store.resetAllShortcuts();
}

// Snippets CRUD state
const snippetSearch = ref("");
const editingSnippetId = ref<string | null>(null);
const snippetTitleDraft = ref("");
const snippetContentDraft = ref("");

const filteredCustomSnippets = computed<QuickSnippet[]>(() => {
  const q = snippetSearch.value.trim().toLowerCase();
  if (!q) return store.quickSnippets;
  return store.quickSnippets.filter(
    (s) => s.title.toLowerCase().includes(q) || s.content.toLowerCase().includes(q),
  );
});

const filteredBuiltinSnippets = computed(() => {
  const q = snippetSearch.value.trim().toLowerCase();
  return BUILT_IN_QUICK_SNIPPETS.map((s) => ({
    id: s.id,
    title: locale.value === "en" ? s.titleEn : s.titleZh,
    content: s.content,
  })).filter(
    (s) => !q || s.title.toLowerCase().includes(q) || s.content.toLowerCase().includes(q),
  );
});

function startEditSnippet(sn: QuickSnippet): void {
  editingSnippetId.value = sn.id;
  snippetTitleDraft.value = sn.title;
  snippetContentDraft.value = sn.content;
}

function cancelEditSnippet(): void {
  editingSnippetId.value = null;
  snippetTitleDraft.value = "";
  snippetContentDraft.value = "";
}

async function handleSaveSnippet(): Promise<void> {
  const title = snippetTitleDraft.value.trim();
  const content = snippetContentDraft.value.trim();
  if (!title || !content) return;
  await store.saveQuickSnippet({
    id: editingSnippetId.value || undefined,
    title,
    content,
  });
  cancelEditSnippet();
}

async function handleDeleteSnippet(id: string): Promise<void> {
  if (editingSnippetId.value === id) {
    cancelEditSnippet();
  }
  await store.deleteQuickSnippet(id);
}

async function copyBuiltinSnippetToMine(title: string, content: string): Promise<void> {
  await store.saveQuickSnippet({ title, content });
}

// Usage stats tab state (FR-OBS-01)
const usageRangeDays = ref<number | undefined>(30);
const loadingUsage = ref(false);
const usageError = ref("");
const usageSummary = ref<UsageLedgerSummary | null>(null);
const priceDraftModel = ref("");
const priceDraftInput = ref("0");
const priceDraftCached = ref("0");
const priceDraftOutput = ref("0");

// Cloud Sync tab state (FR-SYNC-01)
const syncDirDraft = ref("");
const syncDevRootsDraft = ref("");
const syncIntervalDraft = ref<string | number>("");
const syncCandidates = ref<CloudSyncCandidate[]>([]);
const detectingCloudDirs = ref(false);
const syncPassphraseDraft = ref("");
const syncActionNotice = ref("");

// SAFE-01 Backup & Restore tab state
const backupIncludeLedger = ref(false);
const creatingBackup = ref(false);
const backupRequiresPartialConfirm = ref(false);
const backupActionError = ref("");
const lastCreatedBackup = ref<BackupCreateResult | null>(null);
const inspectingBackup = ref(false);
const inspectedBackup = ref<BackupInspectionResult | null>(null);
const customRestoreLabel = ref("");
const restoringBackupCopy = ref(false);
const switchingCopyBusy = ref(false);

function formatByteSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return t("backup.sizeUnknown");
  }
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDiffDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : String(delta);
}

async function refreshBackupTabState(): Promise<void> {
  await Promise.all([
    store.refreshStorageFootprint().catch(() => {}),
    store.refreshRestoredCopies().catch(() => {}),
  ]);
}

async function handleCreateBackup(allowPartial = false): Promise<void> {
  if (creatingBackup.value) return;
  creatingBackup.value = true;
  backupActionError.value = "";
  try {
    const res = await store.createWorkbenchBackup({
      includeUsageLedger: backupIncludeLedger.value,
      allowPartial,
    });
    backupRequiresPartialConfirm.value = false;
    if (res) {
      lastCreatedBackup.value = res;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("BACKUP_PARTIAL_CONFIRM_REQUIRED")) {
      backupRequiresPartialConfirm.value = true;
    } else {
      backupActionError.value = msg;
    }
  } finally {
    creatingBackup.value = false;
  }
}

async function handlePickAndInspectBackup(): Promise<void> {
  if (inspectingBackup.value) return;
  inspectingBackup.value = true;
  backupActionError.value = "";
  try {
    const res = await store.inspectWorkbenchBackup();
    if (res) {
      inspectedBackup.value = res;
      customRestoreLabel.value = "";
    }
  } catch (err) {
    backupActionError.value = err instanceof Error ? err.message : String(err);
  } finally {
    inspectingBackup.value = false;
  }
}

async function handleRestoreInspectedBackup(): Promise<void> {
  if (!inspectedBackup.value?.canRestore || restoringBackupCopy.value) return;
  restoringBackupCopy.value = true;
  backupActionError.value = "";
  try {
    await store.restoreBackupToIsolatedCopy(
      inspectedBackup.value.filePath,
      customRestoreLabel.value.trim() || undefined,
    );
    customRestoreLabel.value = "";
  } catch (err) {
    backupActionError.value = err instanceof Error ? err.message : String(err);
  } finally {
    restoringBackupCopy.value = false;
  }
}

async function handleSwitchWorkspaceCopy(copyId: string | null): Promise<void> {
  if (switchingCopyBusy.value) return;
  switchingCopyBusy.value = true;
  backupActionError.value = "";
  try {
    await store.switchWorkspaceCopy(copyId);
    if (inspectedBackup.value) {
      const refreshed = await store.inspectWorkbenchBackup(inspectedBackup.value.filePath);
      if (refreshed) inspectedBackup.value = refreshed;
    }
  } catch (err) {
    backupActionError.value = err instanceof Error ? err.message : String(err);
  } finally {
    switchingCopyBusy.value = false;
  }
}

watch(
  () => [props.open, activeTab.value] as const,
  ([isOpen, tab]) => {
    if (!isOpen) return;
    if (tab === "sync") {
      syncDirDraft.value = store.syncConfig.syncDir || "";
      syncDevRootsDraft.value = (store.syncConfig.devRoots || []).join("\n");
      syncIntervalDraft.value = store.syncConfig.syncIntervalMinutes
        ? String(store.syncConfig.syncIntervalMinutes)
        : "";
      syncActionNotice.value = "";
    } else if (tab === "backup") {
      void refreshBackupTabState();
    } else if (tab === "usage") {
      void refreshUsageSummary();
    } else if (tab === "models") {
      void scanAllLocalEngines();
    } else if (tab === "api") {
      void refreshEngineSecretPresence(activeApiEngine.value);
    }
  },
  { immediate: true },
);

async function handleDetectCloudDirs(): Promise<void> {
  detectingCloudDirs.value = true;
  syncActionNotice.value = "";
  try {
    syncCandidates.value = await detectCloudSyncDirsNative();
    if (syncCandidates.value.length === 0) {
      syncActionNotice.value = t("sync.noticeNoDir");
    }
  } finally {
    detectingCloudDirs.value = false;
  }
}

async function handlePickSyncDir(): Promise<void> {
  if (store.syncStatus === "syncing") return;
  const dir = await pickLocalDirectory();
  if (!dir) return;
  await store.configureSync({ syncDir: dir });
  syncDirDraft.value = store.syncConfig.syncDir;
  syncActionNotice.value = t("sync.noticeSavedConfig");
}

function parseOptionalPositiveMinutes(raw: string | number | null | undefined): number | undefined {
  const trimmed = normalizeNumberInputDraft(raw);
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return Math.round(num);
}

async function saveSyncFolderAndRoots(): Promise<void> {
  if (store.syncStatus === "syncing") return;
  const roots = syncDevRootsDraft.value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const mins = parseOptionalPositiveMinutes(syncIntervalDraft.value);
  await store.configureSync({
    syncDir: syncDirDraft.value.trim(),
    devRoots: roots,
    syncIntervalMinutes: mins,
  });
  syncDirDraft.value = store.syncConfig.syncDir;
  syncIntervalDraft.value = store.syncConfig.syncIntervalMinutes
    ? String(store.syncConfig.syncIntervalMinutes)
    : "";
  syncActionNotice.value = t("sync.noticeSavedConfig");
}

async function commitSyncInterval(): Promise<void> {
  if (store.syncStatus === "syncing") return;
  const mins = parseOptionalPositiveMinutes(syncIntervalDraft.value);
  await store.configureSync({ syncIntervalMinutes: mins });
  syncIntervalDraft.value = store.syncConfig.syncIntervalMinutes
    ? String(store.syncConfig.syncIntervalMinutes)
    : "";
}

async function resetSyncIntervalDefault(): Promise<void> {
  if (store.syncStatus === "syncing") return;
  syncIntervalDraft.value = "";
  await store.configureSync({ syncIntervalMinutes: undefined });
}

function handleAiTimeoutDraftInput(): void {
  if (aiTimeoutInputTimer !== null) clearTimeout(aiTimeoutInputTimer);
  aiTimeoutInputTimer = setTimeout(() => {
    aiTimeoutInputTimer = null;
    const trimmed = normalizeNumberInputDraft(aiTimeoutDraft.value);
    if (!trimmed) {
      if (store.aiTimeoutMinutes !== undefined) {
        void store.setAiTimeoutMinutes(undefined);
      }
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 120) return;
    const rounded = Math.round(parsed);
    if (store.aiTimeoutMinutes !== rounded) {
      void store.setAiTimeoutMinutes(rounded);
    }
  }, 300);
}

async function commitAiTimeout(): Promise<void> {
  if (aiTimeoutInputTimer !== null) {
    clearTimeout(aiTimeoutInputTimer);
    aiTimeoutInputTimer = null;
  }
  const mins = parseOptionalPositiveMinutes(aiTimeoutDraft.value);
  await store.setAiTimeoutMinutes(mins);
  aiTimeoutDraft.value = store.aiTimeoutMinutes ? String(store.aiTimeoutMinutes) : "";
}

async function resetAiTimeoutDefault(): Promise<void> {
  if (aiTimeoutInputTimer !== null) {
    clearTimeout(aiTimeoutInputTimer);
    aiTimeoutInputTimer = null;
  }
  aiTimeoutDraft.value = "";
  await store.setAiTimeoutMinutes(undefined);
}

async function handleSavePassphrase(): Promise<void> {
  if (store.syncStatus === "syncing") return;
  const raw = syncPassphraseDraft.value;
  if (raw.length < 8) {
    syncActionNotice.value = t("sync.noticePassShort");
    return;
  }
  try {
    await store.setSyncPassphrase(raw);
    syncPassphraseDraft.value = "";
    syncActionNotice.value = t("sync.noticePassSaved");
  } catch (err) {
    syncActionNotice.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleClearPassphrase(): Promise<void> {
  if (store.syncStatus === "syncing") return;
  try {
    await store.clearSyncPassphrase();
    syncActionNotice.value = t("sync.noticePassCleared");
  } catch (err) {
    syncActionNotice.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleResyncAll(): Promise<void> {
  if (store.syncStatus === "syncing") return;
  await store.resetSyncWatermarks();
  syncActionNotice.value = t("sync.noticeResyncStarted");
}

const filteredSkills = computed(() => {
  const q = skillSearch.value.trim().toLowerCase();
  if (!q) return store.skills;
  return store.skills.filter(
    (s) =>
      s.name.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      s.sourceDir.toLowerCase().includes(q),
  );
});

const detectedSkillDirs = computed(() =>
  store.detectedExtensionPaths.items.filter((i) => i.kind === "skills_dir"),
);

const detectedMcpFiles = computed(() =>
  store.detectedExtensionPaths.items.filter((i) => i.kind === "mcp_file"),
);

const configuredMcpSources = computed<McpSourceEntry[]>(() => {
  const list = store.extensionsConfig.mcpSources;
  if (list && list.length > 0) return list;
  if (store.extensionsConfig.mcpConfigPath.trim()) {
    return [
      {
        id: "moonstone",
        label: t("settings.msg.moonstoneDefault"),
        path: store.extensionsConfig.mcpConfigPath,
        format: "auto",
        enabled: true,
      },
    ];
  }
  return [];
});

const groupedMcpServers = computed(() => {
  const groups = new Map<
    string,
    { sourceId: string; sourceLabel: string; sourcePath: string; servers: McpServerSummary[] }
  >();
  for (const srv of store.mcpServers) {
    let g = groups.get(srv.sourceId);
    if (!g) {
      g = {
        sourceId: srv.sourceId,
        sourceLabel: srv.sourceLabel || srv.sourceId,
        sourcePath: srv.sourcePath,
        servers: [],
      };
      groups.set(srv.sourceId, g);
    }
    g.servers.push(srv);
  }
  return Array.from(groups.values());
});

const hasMcpConflicts = computed(() => store.mcpServers.some((s) => s.conflict));

async function refreshUsageSummary(days = usageRangeDays.value): Promise<void> {
  usageRangeDays.value = days;
  loadingUsage.value = true;
  usageError.value = "";
  try {
    usageSummary.value = await getUsageLedgerSummaryNative(days);
  } catch (err) {
    usageError.value =
      err instanceof Error
        ? err.message
        : typeof err === "string"
          ? err
          : t("settings.msg.usageReadFailed");
  } finally {
    loadingUsage.value = false;
  }
}

function estimateBucketCost(model: string, totals: UsageTotals): number {
  const price = store.usageUnitPrices[model];
  if (!price) return 0;
  return (
    (totals.inputTokens / 1_000_000) * (price.inputPer1M || 0) +
    (totals.cachedInputTokens / 1_000_000) * (price.cachedInputPer1M || 0) +
    (totals.outputTokens / 1_000_000) * (price.outputPer1M || 0)
  );
}

const totalEstimatedCost = computed(() => {
  if (!usageSummary.value) return 0;
  return usageSummary.value.byModel.reduce(
    (sum, b) => sum + estimateBucketCost(b.model, b.totals),
    0,
  );
});

const usageCacheHitRate = computed(() => {
  const t = usageSummary.value?.totals;
  if (!t) return 0;
  const totalIn = t.inputTokens + t.cachedInputTokens;
  return totalIn > 0 ? Math.round((t.cachedInputTokens / totalIn) * 100) : 0;
});

const maxDailyTokens = computed(() => {
  if (!usageSummary.value || usageSummary.value.byDay.length === 0) return 1;
  return Math.max(1, ...usageSummary.value.byDay.map((d) => d.totals.totalTokens));
});

function formatCompactNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function channelDisplayName(ch: string): string {
  if (ch === "direct_api") return t("settings.channelDirectApi");
  if (ch === "subscription") return t("settings.channelSubscription");
  if (ch === "litellm") return t("settings.channelLitellm");
  return t("settings.channelOther");
}

function startEditModelPrice(model: string): void {
  priceDraftModel.value = model;
  const cur = store.usageUnitPrices[model];
  priceDraftInput.value = String(cur?.inputPer1M ?? 0);
  priceDraftCached.value = String(cur?.cachedInputPer1M ?? 0);
  priceDraftOutput.value = String(cur?.outputPer1M ?? 0);
}

async function saveModelPrice(): Promise<void> {
  if (!priceDraftModel.value.trim()) return;
  await store.setUsageUnitPrice(priceDraftModel.value, {
    inputPer1M: Number(priceDraftInput.value) || 0,
    cachedInputPer1M: Number(priceDraftCached.value) || 0,
    outputPer1M: Number(priceDraftOutput.value) || 0,
  });
  store.showToast(t("settings.msg.priceSaved", { model: priceDraftModel.value }));
  priceDraftModel.value = "";
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      modalAnchorPos.value = null;
      zoomPercentDraft.value = String(Math.round(store.effectiveUiZoom * 100));
      fontSizeDraft.value = String(store.messageFontSize);
      aiTimeoutDraft.value = store.aiTimeoutMinutes ? String(store.aiTimeoutMinutes) : "";
      agentsMdPathDraft.value = store.extensionsConfig.agentsMdPath || "";
      cancelEditShortcut();
      void store.loadSystemFonts(false);
      void store.refreshExtensions(store.activeProject?.workDir);
      if (activeTab.value === "usage") {
        void refreshUsageSummary();
      }
    }
  },
);

watch(
  () => store.extensionsConfig.agentsMdPath,
  (val) => {
    agentsMdPathDraft.value = val || "";
  },
);

watch(
  () => store.effectiveUiZoom,
  (zoom) => {
    const targetPct = Math.round(zoom * 100);
    const curTrimmed = normalizeNumberInputDraft(zoomPercentDraft.value);
    if (!curTrimmed || Number(curTrimmed) !== targetPct) {
      zoomPercentDraft.value = String(targetPct);
    }
  },
);

watch(
  () => store.messageFontSize,
  (px) => {
    const curTrimmed = normalizeNumberInputDraft(fontSizeDraft.value);
    if (!curTrimmed || Number(curTrimmed) !== px) {
      fontSizeDraft.value = String(px);
    }
  },
);

watch(
  () => store.aiTimeoutMinutes,
  (mins) => {
    const curTrimmed = normalizeNumberInputDraft(aiTimeoutDraft.value);
    if (!mins) {
      if (curTrimmed !== "") aiTimeoutDraft.value = "";
      return;
    }
    if (!curTrimmed || Number(curTrimmed) !== mins) {
      aiTimeoutDraft.value = String(mins);
    }
  },
);

watch(activeTab, (_nextTab, prevTab) => {
  if (prevTab === "general") {
    void commitZoomInput(false);
    void commitFontSizeInput();
    void commitAiTimeout();
  } else if (prevTab === "sync") {
    void commitSyncInterval();
  }
});

function handleZoomDraftInput(): void {
  if (zoomInputTimer !== null) clearTimeout(zoomInputTimer);
  zoomInputTimer = setTimeout(() => {
    zoomInputTimer = null;
    const trimmed = normalizeNumberInputDraft(zoomPercentDraft.value);
    if (!trimmed) return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 85 || parsed > 150) return;
    const rounded = Math.round(parsed);
    if (store.uiZoomMode === "manual" && Math.round(store.uiZoomScale * 100) === rounded) return;
    if (store.uiZoomMode === "auto" && Math.round(store.effectiveUiZoom * 100) === rounded) return;
    void store.setManualUiZoomPercent(rounded);
  }, 360);
}

async function commitZoomInput(forceManual = false): Promise<void> {
  if (zoomInputTimer !== null) {
    clearTimeout(zoomInputTimer);
    zoomInputTimer = null;
  }
  const currentPct = Math.round(store.effectiveUiZoom * 100);
  const trimmed = normalizeNumberInputDraft(zoomPercentDraft.value);
  if (!trimmed) {
    zoomPercentDraft.value = String(currentPct);
    return;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    zoomPercentDraft.value = String(currentPct);
    return;
  }
  if (!forceManual && store.uiZoomMode === "auto" && Math.round(parsed) === currentPct) {
    zoomPercentDraft.value = String(currentPct);
    return;
  }
  await store.setManualUiZoomPercent(parsed);
  zoomPercentDraft.value = String(Math.round(store.effectiveUiZoom * 100));
}

function handleFontSizeDraftInput(): void {
  if (fontSizeInputTimer !== null) clearTimeout(fontSizeInputTimer);
  fontSizeInputTimer = setTimeout(() => {
    fontSizeInputTimer = null;
    const trimmed = normalizeNumberInputDraft(fontSizeDraft.value);
    if (!trimmed) return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 12 || parsed > 24) return;
    void store.setMessageFontSize(Math.round(parsed));
  }, 300);
}

async function commitFontSizeInput(): Promise<void> {
  if (fontSizeInputTimer !== null) {
    clearTimeout(fontSizeInputTimer);
    fontSizeInputTimer = null;
  }
  const trimmed = normalizeNumberInputDraft(fontSizeDraft.value);
  if (!trimmed) {
    fontSizeDraft.value = String(store.messageFontSize);
    return;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    fontSizeDraft.value = String(store.messageFontSize);
    return;
  }
  await store.setMessageFontSize(parsed);
  fontSizeDraft.value = String(store.messageFontSize);
}

function presetLabelKey(presetId: string): I18nKey {
  if (presetId === "modern-sans") return "settings.fontPresetModernSans";
  if (presetId === "serif") return "settings.fontPresetSerif";
  if (presetId === "wenkai") return "settings.fontPresetWenkai";
  if (presetId === "mono") return "settings.fontPresetMono";
  return "settings.fontPresetDefault";
}

async function handleManualUpdateCheck(): Promise<void> {
  await store.checkAppUpdate({ silent: false });
}

async function switchTheme(mode: ThemeMode): Promise<void> {
  if (store.themeMode === mode) return;
  await store.setThemeMode(mode);
}

async function selectPalette(id: ColorPalette): Promise<void> {
  if (store.colorPalette === id) return;
  await store.setColorPalette(id);
}

async function addSkillsDir(rawDir?: string): Promise<void> {
  const dir = (rawDir ?? newSkillsDirInput.value).trim();
  if (!dir) return;
  const existing = store.extensionsConfig.skillsDirs;
  if (existing.some((d) => d.trim().toLowerCase() === dir.toLowerCase())) {
    store.showToast(t("settings.msg.skillsDirExists"));
    return;
  }
  await store.saveExtensionsConfig({
    ...store.extensionsConfig,
    skillsDirs: [...existing, dir],
  });
  if (!rawDir) newSkillsDirInput.value = "";
  store.showToast(t("settings.msg.skillsDirAdded", { dir }));
}

async function browseAndAddSkillsDir(): Promise<void> {
  const picked = await pickLocalDirectory();
  if (picked) {
    await addSkillsDir(picked);
  } else {
    store.showToast(t("settings.msg.dirPickerUnsupported"));
  }
}

async function removeSkillsDir(dir: string): Promise<void> {
  await store.saveExtensionsConfig({
    ...store.extensionsConfig,
    skillsDirs: store.extensionsConfig.skillsDirs.filter((d) => d !== dir),
  });
}

async function toggleExtFlag(
  field:
    | "autoInjectSkillIndex"
    | "includeProjectSkills"
    | "enableApiMcpTools"
    | "agentsMdEnabled"
    | "includeProjectAgentsMd",
): Promise<void> {
  const current =
    field === "agentsMdEnabled" || field === "includeProjectAgentsMd"
      ? store.extensionsConfig[field] !== false
      : Boolean(store.extensionsConfig[field]);
  await store.saveExtensionsConfig({
    ...store.extensionsConfig,
    [field]: !current,
  });
}

function findConfiguredSource(item: DetectedExtensionPathItem): McpSourceEntry | undefined {
  return configuredMcpSources.value.find(
    (s) =>
      s.path.trim().toLowerCase() === item.path.trim().toLowerCase() ||
      (item.sourceId && s.id === item.sourceId),
  );
}

async function togglePresetMcpSource(item: DetectedExtensionPathItem): Promise<void> {
  const existing = findConfiguredSource(item);
  if (existing) {
    await store.toggleMcpSourceEnabled(existing.id);
    store.showToast(
      existing.enabled
        ? t("settings.msg.mcpSourcePaused", { label: sourceLabel(existing.label) })
        : t("settings.msg.mcpSourceEnabled", { label: sourceLabel(existing.label) }),
    );
    return;
  }
  const cleanLabel = item.label.replace(/\s*MCP$/, "").trim() || item.label;
  const mcpFormat = item.format === "json" || item.format === "toml" ? item.format : "auto";
  await store.upsertMcpSource({
    id: item.sourceId || "custom",
    label: cleanLabel,
    path: item.path,
    format: mcpFormat,
    enabled: true,
  });
  store.showToast(t("settings.msg.mcpSourceLinked", { label: cleanLabel }));
}

async function enableAllDetectedMcpSources(): Promise<void> {
  const existingPaths = new Set(
    configuredMcpSources.value.filter((s) => s.enabled).map((s) => s.path.trim().toLowerCase()),
  );
  const next = [...configuredMcpSources.value];
  let addedCount = 0;
  for (const item of detectedMcpFiles.value) {
    if (!item.exists) continue;
    const pathLower = item.path.trim().toLowerCase();
    const matchIdx = next.findIndex(
      (s) => s.path.trim().toLowerCase() === pathLower || (item.sourceId && s.id === item.sourceId),
    );
    if (matchIdx >= 0) {
      if (!next[matchIdx].enabled) {
        next[matchIdx] = { ...next[matchIdx], enabled: true };
        addedCount += 1;
      }
    } else if (!existingPaths.has(pathLower)) {
      const mcpFormat = item.format === "json" || item.format === "toml" ? item.format : "auto";
      next.push({
        id: item.sourceId || "custom",
        label: item.label.replace(/\s*MCP$/, "").trim() || item.label,
        path: item.path,
        format: mcpFormat,
        enabled: true,
      });
      existingPaths.add(pathLower);
      addedCount += 1;
    }
  }
  if (addedCount === 0) {
    store.showToast(t("settings.msg.mcpAllEnabled"));
    return;
  }
  await store.saveExtensionsConfig({
    ...store.extensionsConfig,
    mcpSources: next,
  });
  store.showToast(t("settings.msg.mcpBatchEnabled", { count: addedCount }));
}

async function addCustomMcpSource(): Promise<void> {
  const nextPath = customMcpPathInput.value.trim();
  if (!nextPath) {
    store.showToast(t("settings.msg.mcpPathRequired"));
    return;
  }
  const baseName = nextPath.split(/[\\/]/).filter(Boolean).pop() || "custom";
  const label =
    customMcpLabelInput.value.trim() || t("settings.msg.mcpCustomLabel", { name: baseName });
  const inferredId = `custom-${baseName.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase() || "src"}`;
  await store.upsertMcpSource({
    id: inferredId,
    label,
    path: nextPath,
    format: customMcpFormat.value,
    enabled: true,
  });
  customMcpPathInput.value = "";
  customMcpLabelInput.value = "";
  store.showToast(t("settings.msg.mcpSourceAdded", { label }));
}

async function browseMcpConfigFile(): Promise<void> {
  const picked = await pickMcpConfigFileNative();
  if (picked) {
    customMcpPathInput.value = picked;
    if (picked.toLowerCase().endsWith(".toml")) {
      customMcpFormat.value = "toml";
    } else if (picked.toLowerCase().endsWith(".json")) {
      customMcpFormat.value = "json";
    }
  } else {
    store.showToast(t("settings.msg.filePickerUnsupported"));
  }
}

async function handleProbeMcp(srv: McpServerSummary): Promise<void> {
  if (probingServer[srv.key]) return;
  probingServer[srv.key] = true;
  try {
    const res = await store.probeMcpServer(srv.key);
    if (res.ok) {
      expandedMcpTools[srv.key] = true;
    }
  } catch (err) {
    store.mcpProbeResults[srv.key] = {
      ok: false,
      serverKey: srv.key,
      serverName: srv.name,
      transport: srv.transport,
      tools: [],
      latencyMs: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    probingServer[srv.key] = false;
  }
}

function flushPendingSettingsDrafts(): void {
  if (activeTab.value === "general") {
    void commitZoomInput(false);
    void commitFontSizeInput();
    void commitAiTimeout();
  } else if (activeTab.value === "sync") {
    void commitSyncInterval();
  }
}

function closeSettingsModal(): void {
  flushPendingSettingsDrafts();
  emit("close");
}

function handleKeydown(ev: KeyboardEvent): void {
  if (props.open && ev.key === "Escape" && !editingShortcutId.value) {
    closeSettingsModal();
  }
}

onMounted(() => {
  document.addEventListener("keydown", handleKeydown);
});

onBeforeUnmount(() => {
  clearSettingsDraftTimers();
  stopModalResize();
  document.removeEventListener("keydown", handleKeydown);
});
</script>

<template>
  <div v-if="open" class="mf-modal-backdrop" @click.self="closeSettingsModal">
    <div ref="settingsModalRef" class="mf-modal mf-settings-modal" :style="modalResizeStyle">
      <div class="mf-modal-header">
        <h3>⚙️ {{ t("settings.title") }}</h3>
        <button type="button" class="mf-icon-btn" @click="closeSettingsModal">✕</button>
      </div>

      <div class="mf-settings-layout">
        <!-- Left Navigation Sidebar -->
        <nav class="mf-settings-nav" role="tablist" :aria-label="t('settings.title')">
          <!-- Group 1: Settings -->
          <div class="mf-settings-nav-group">
            <div class="mf-settings-nav-group-label">{{ t("settings.groupSettings") }}</div>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'general' }"
              :aria-selected="activeTab === 'general'"
              @click="activeTab = 'general'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="4" y1="6" x2="20" y2="6" />
                  <circle cx="9" cy="6" r="2" />
                  <line x1="4" y1="12" x2="20" y2="12" />
                  <circle cx="15" cy="12" r="2" />
                  <line x1="4" y1="18" x2="20" y2="18" />
                  <circle cx="11" cy="18" r="2" />
                </svg>
              </span>
              <span>{{ t("settings.tabGeneral") }}</span>
            </button>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'appearance' }"
              :aria-selected="activeTab === 'appearance'"
              @click="activeTab = 'appearance'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="9" />
                  <circle cx="9.5" cy="9.5" r="1.2" fill="currentColor" stroke="none" />
                  <circle cx="14.5" cy="9.5" r="1.2" fill="currentColor" stroke="none" />
                  <circle cx="8.5" cy="13.5" r="1.2" fill="currentColor" stroke="none" />
                  <path d="M14.5 14a2.5 2.5 0 0 0 2.5 2.5h1.5" />
                </svg>
              </span>
              <span>{{ t("settings.tabAppearance") }}</span>
            </button>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'shortcuts' }"
              :aria-selected="activeTab === 'shortcuts'"
              @click="activeTab = 'shortcuts'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="2" y="5" width="20" height="14" rx="2.5" />
                  <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M9 15h6" />
                </svg>
              </span>
              <span>{{ t("settings.tabShortcuts") }}</span>
            </button>
          </div>

          <!-- Group 2: Engines (Placed between Settings and Features) -->
          <div class="mf-settings-nav-group">
            <div class="mf-settings-nav-group-label">{{ t("settings.groupEngines") }}</div>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'models' }"
              :aria-selected="activeTab === 'models'"
              @click="activeTab = 'models'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="4" y="4" width="16" height="16" rx="3" />
                  <rect x="9" y="9" width="6" height="6" rx="1" />
                  <path d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2" />
                </svg>
              </span>
              <span>{{ t("settings.tabEngineModels") }}</span>
              <span class="mf-settings-nav-badge">{{ enabledLocalModelsCount }}</span>
            </button>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'api' }"
              :aria-selected="activeTab === 'api'"
              @click="activeTab = 'api'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="8" cy="15" r="4" />
                  <path d="M10.85 12.15L19 4M18 5l2 2M15 8l2 2" />
                </svg>
              </span>
              <span>{{ t("settings.tabEngineApi") }}</span>
              <span class="mf-settings-nav-badge">{{ enabledApiModelsCount }}</span>
            </button>
          </div>

          <!-- Group 3: Features -->
          <div class="mf-settings-nav-group">
            <div class="mf-settings-nav-group-label">{{ t("settings.groupFeatures") }}</div>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'skills' }"
              :aria-selected="activeTab === 'skills'"
              @click="activeTab = 'skills'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
                  <path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z" />
                </svg>
              </span>
              <span>{{ t("settings.tabSkills") }}</span>
              <span class="mf-settings-nav-badge">{{ store.skills.filter((s) => s.enabled).length }}</span>
            </button>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'mcp' }"
              :aria-selected="activeTab === 'mcp'"
              @click="activeTab = 'mcp'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0V8zM12 17v4" />
                </svg>
              </span>
              <span>{{ t("settings.tabMcp") }}</span>
              <span class="mf-settings-nav-badge">
                {{ store.mcpServers.filter((s) => s.enabled && !s.configError).length }}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'snippets' }"
              :aria-selected="activeTab === 'snippets'"
              @click="activeTab = 'snippets'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <polygon points="13 2 4 14 12 14 11 22 20 10 12 10 13 2" />
                </svg>
              </span>
              <span>{{ t("settings.tabSnippets") }}</span>
              <span class="mf-settings-nav-badge">{{ store.quickSnippets.length }}</span>
            </button>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'agentsMd' }"
              :aria-selected="activeTab === 'agentsMd'"
              @click="activeTab = 'agentsMd'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="8" y1="13" x2="16" y2="13" />
                  <line x1="8" y1="17" x2="13" y2="17" />
                </svg>
              </span>
              <span>{{ t("settings.tabAgentsMd") }}</span>
            </button>
          </div>

          <!-- Group 3: Data -->
          <div class="mf-settings-nav-group">
            <div class="mf-settings-nav-group-label">{{ t("settings.groupData") }}</div>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'sync' }"
              :aria-selected="activeTab === 'sync'"
              @click="activeTab = 'sync'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M20 16.2A4.5 4.5 0 0 0 17.5 8h-1.8A7 7 0 1 0 4 14.9" />
                  <path d="M8 16l4-4 4 4M12 12v9" />
                </svg>
              </span>
              <span>{{ t("settings.tabSync") }}</span>
            </button>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'backup' }"
              :aria-selected="activeTab === 'backup'"
              @click="activeTab = 'backup'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z" />
                  <path d="M9 12l2 2 4-4" />
                </svg>
              </span>
              <span>{{ t("settings.tabBackup") }}</span>
              <span v-if="store.restoredCopies.length > 0" class="mf-settings-nav-badge">
                {{ store.restoredCopies.length }}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'usage' }"
              :aria-selected="activeTab === 'usage'"
              @click="activeTab = 'usage'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" y1="20" x2="18" y2="10" />
                  <line x1="12" y1="20" x2="12" y2="4" />
                  <line x1="6" y1="20" x2="6" y2="14" />
                </svg>
              </span>
              <span>{{ t("settings.tabUsage") }}</span>
            </button>
          </div>

          <!-- Group 4: About -->
          <div class="mf-settings-nav-group">
            <div class="mf-settings-nav-group-label">{{ t("settings.groupAbout") }}</div>
            <button
              type="button"
              role="tab"
              class="mf-settings-nav-item"
              :class="{ active: activeTab === 'about' }"
              :aria-selected="activeTab === 'about'"
              @click="activeTab = 'about'"
            >
              <span class="mf-settings-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="9" />
                  <line x1="12" y1="16" x2="12" y2="12" />
                  <line x1="12" y1="8" x2="12.01" y2="8" />
                </svg>
              </span>
              <span>{{ t("settings.tabAbout") }}</span>
            </button>
          </div>
        </nav>

        <!-- Right Detail Content -->
        <div class="mf-settings-content">
          <!-- 1. General (Regular + Notifications) -->
          <template v-if="activeTab === 'general'">
            <h4 class="mf-settings-group-heading">{{ t("settings.generalRegularTitle") }}</h4>
            <section class="mf-settings-section">
              <!-- Language -->
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.languageLabel") }}</div>
                  <div class="mf-muted">{{ t("settings.languageHint") }}</div>
                </div>
                <div class="mf-theme-switch mf-lang-switch" role="group" aria-label="Interface Language">
                  <button
                    type="button"
                    :class="{ active: store.uiLocale === 'zh-CN' }"
                    @click="store.setUiLocale('zh-CN')"
                  >
                    {{ t("settings.languageZh") }}
                  </button>
                  <button
                    type="button"
                    :class="{ active: store.uiLocale === 'en' }"
                    @click="store.setUiLocale('en')"
                  >
                    {{ t("settings.languageEn") }}
                  </button>
                </div>
              </div>

              <!-- UI Zoom -->
              <div class="mf-settings-row mf-settings-row-sub">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.zoom") }}</div>
                  <div class="mf-muted">{{ t("settings.zoomDesc") }}</div>
                </div>
                <div class="mf-theme-switch mf-zoom-control" role="group" :aria-label="t('settings.zoom')">
                  <button type="button" title="Ctrl+-" @click="store.adjustUiZoom(-0.05)">
                    A-
                  </button>
                  <label class="mf-zoom-input-wrap">
                    <input
                      v-model="zoomPercentDraft"
                      type="number"
                      min="85"
                      max="150"
                      step="1"
                      class="mf-zoom-number-input"
                      data-testid="settings-zoom-input"
                      :aria-label="t('settings.zoom')"
                      @input="handleZoomDraftInput"
                      @change="commitZoomInput(true)"
                      @keydown.enter.prevent="commitZoomInput(true)"
                      @blur="commitZoomInput(false)"
                    />
                    <span class="mf-zoom-unit">%</span>
                  </label>
                  <button type="button" title="Ctrl++" @click="store.adjustUiZoom(0.05)">
                    A+
                  </button>
                  <button
                    type="button"
                    :class="{ active: store.uiZoomMode === 'auto' }"
                    @click="store.resetUiZoomAuto()"
                  >
                    {{ t("settings.zoomAuto") }}
                  </button>
                </div>
              </div>

              <!-- Message Font Size -->
              <div class="mf-settings-row mf-settings-row-sub">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.fontSize") }}</div>
                  <div class="mf-muted">{{ t("settings.fontSizeDesc") }}</div>
                </div>
                <div class="mf-theme-switch mf-zoom-control" role="group" :aria-label="t('settings.fontSize')">
                  <button
                    type="button"
                    @click="store.setMessageFontSize(store.messageFontSize - 1)"
                  >
                    -
                  </button>
                  <label class="mf-zoom-input-wrap">
                    <input
                      v-model="fontSizeDraft"
                      type="number"
                      min="12"
                      max="24"
                      step="1"
                      class="mf-zoom-number-input"
                      data-testid="settings-fontsize-input"
                      :aria-label="t('settings.fontSize')"
                      @input="handleFontSizeDraftInput"
                      @change="commitFontSizeInput"
                      @keydown.enter.prevent="commitFontSizeInput"
                      @blur="commitFontSizeInput"
                    />
                    <span class="mf-zoom-unit">px</span>
                  </label>
                  <button
                    type="button"
                    @click="store.setMessageFontSize(store.messageFontSize + 1)"
                  >
                    +
                  </button>
                  <button
                    type="button"
                    :class="{ active: store.messageFontSize === 14 }"
                    @click="store.setMessageFontSize(14)"
                  >
                    {{ t("settings.fontSizeDefault") }}
                  </button>
                </div>
              </div>

              <!-- Message Font Family (Curated Presets + Installed System Fonts, Code Blocks Fixed Monospace) -->
              <div class="mf-settings-row mf-settings-row-sub">
                <div style="flex: 1; min-width: 200px">
                  <div class="mf-settings-section-title">{{ t("settings.fontFamily") }}</div>
                  <div class="mf-muted">{{ t("settings.fontFamilyDesc") }}</div>
                </div>
                <div class="mf-font-family-controls">
                  <select
                    class="mf-input mf-font-select"
                    data-testid="chat-font-select"
                    :aria-label="t('settings.fontFamily')"
                    :value="store.messageFontFamily"
                    @change="store.setMessageFontFamily(($event.target as HTMLSelectElement).value)"
                  >
                    <optgroup :label="t('settings.fontPresetGroup')">
                      <option
                        v-for="preset in BUILTIN_CHAT_FONT_PRESETS"
                        :key="preset.selectionValue"
                        :value="preset.selectionValue"
                      >
                        {{ t(presetLabelKey(preset.id)) }}
                      </option>
                    </optgroup>
                    <optgroup
                      v-if="store.systemFonts.length > 0 || store.messageFontFamily.startsWith('system:')"
                      :label="t('settings.fontSystemGroup', { count: store.systemFonts.length })"
                    >
                      <option
                        v-if="
                          store.messageFontFamily.startsWith('system:') &&
                          !store.systemFonts.some(
                            (f) => `system:${f.family}` === store.messageFontFamily,
                          )
                        "
                        :value="store.messageFontFamily"
                      >
                        {{ store.messageFontFamily.slice(7) }}
                      </option>
                      <option
                        v-for="sysFont in store.systemFonts"
                        :key="sysFont.family"
                        :value="`system:${sysFont.family}`"
                      >
                        {{ formatSystemFontDisplayLabel(sysFont) }}
                      </option>
                    </optgroup>
                  </select>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :disabled="store.loadingSystemFonts"
                    :title="t('settings.fontRescanTitle')"
                    @click="void store.loadSystemFonts(true)"
                  >
                    {{ store.loadingSystemFonts ? "…" : "↻" }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: store.messageFontFamily === 'default' }"
                    @click="void store.setMessageFontFamily('default')"
                  >
                    {{ t("settings.fontResetDefault") }}
                  </button>
                </div>
              </div>

              <!-- AI Timeout (minutes) -->
              <div class="mf-settings-row mf-settings-row-sub">
                <div style="flex: 1; min-width: 200px">
                  <div class="mf-settings-section-title">{{ t("settings.aiTimeoutLabel") }}</div>
                  <div class="mf-muted">{{ t("settings.aiTimeoutDesc") }}</div>
                </div>
                <div class="mf-settings-actions-inline">
                  <label class="mf-zoom-input-wrap" style="border: 1px solid var(--border); border-radius: 8px; padding: 2px 8px">
                    <input
                      v-model="aiTimeoutDraft"
                      type="number"
                      min="1"
                      max="120"
                      step="1"
                      class="mf-zoom-number-input"
                      data-testid="settings-ai-timeout-input"
                      style="width: 64px"
                      :placeholder="t('settings.aiTimeoutPlaceholder')"
                      :aria-label="t('settings.aiTimeoutLabel')"
                      @input="handleAiTimeoutDraftInput"
                      @change="commitAiTimeout"
                      @keydown.enter.prevent="commitAiTimeout"
                      @blur="commitAiTimeout"
                    />
                    <span class="mf-zoom-unit">{{ t("settings.aiTimeoutUnit") }}</span>
                  </label>
                  <button
                    v-if="store.aiTimeoutMinutes"
                    type="button"
                    class="mf-mini-btn"
                    @click="resetAiTimeoutDefault"
                  >
                    {{ t("settings.aiTimeoutDefaultBtn") }}
                  </button>
                </div>
              </div>

              <!-- Close to Tray -->
              <div class="mf-settings-row mf-settings-row-sub">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.closeToTray") }}</div>
                  <div class="mf-muted">{{ t("settings.closeToTrayDesc") }}</div>
                </div>
                <button
                  type="button"
                  class="mf-btn"
                  :class="{ primary: store.closeToTray }"
                  @click="void store.setCloseToTray(!store.closeToTray)"
                >
                  {{ store.closeToTray ? t("settings.closeToTrayOn") : t("settings.closeToTrayOff") }}
                </button>
              </div>

              <!-- Prevent Sleep & Screen Off -->
              <div class="mf-settings-row mf-settings-row-sub">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.preventSleep") }}</div>
                  <div class="mf-muted">{{ t("settings.preventSleepDesc") }}</div>
                </div>
                <button
                  type="button"
                  class="mf-btn"
                  data-testid="settings-prevent-sleep-btn"
                  :class="{ primary: store.preventSleep }"
                  @click="void store.setPreventSleep(!store.preventSleep)"
                >
                  {{ store.preventSleep ? t("settings.preventSleepOn") : t("settings.preventSleepOff") }}
                </button>
              </div>

              <!-- Confirm Before Local Writable Execution -->
              <div class="mf-settings-row mf-settings-row-sub">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.confirmBeforeLocalWrite") }}</div>
                  <div class="mf-muted">{{ t("settings.confirmBeforeLocalWriteDesc") }}</div>
                </div>
                <button
                  type="button"
                  class="mf-btn"
                  data-testid="settings-confirm-local-write-btn"
                  :class="{ primary: !store.skipLocalWriteConfirm }"
                  @click="void store.setSkipLocalWriteConfirm(!store.skipLocalWriteConfirm)"
                >
                  {{
                    !store.skipLocalWriteConfirm
                      ? t("settings.confirmBeforeLocalWriteOn")
                      : t("settings.confirmBeforeLocalWriteOff")
                  }}
                </button>
              </div>

              <!-- Confirm Before Cross-Model Quote Forwarding in Groups -->
              <div class="mf-settings-row mf-settings-row-sub">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.confirmBeforeCrossQuote") }}</div>
                  <div class="mf-muted">{{ t("settings.confirmBeforeCrossQuoteDesc") }}</div>
                </div>
                <button
                  type="button"
                  class="mf-btn"
                  data-testid="settings-confirm-cross-quote-btn"
                  :class="{ primary: !store.skipCrossBotQuoteConfirm }"
                  @click="void store.setSkipCrossBotQuoteConfirm(!store.skipCrossBotQuoteConfirm)"
                >
                  {{
                    !store.skipCrossBotQuoteConfirm
                      ? t("settings.confirmBeforeCrossQuoteOn")
                      : t("settings.confirmBeforeCrossQuoteOff")
                  }}
                </button>
              </div>
            </section>

            <h4 class="mf-settings-group-heading">{{ t("settings.generalNotificationsTitle") }}</h4>
            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.notifications") }}</div>
                  <div class="mf-muted">{{ t("settings.notificationsDesc") }}</div>
                </div>
                <button
                  type="button"
                  class="mf-btn"
                  :class="{ primary: store.desktopNotifications }"
                  @click="store.toggleDesktopNotifications()"
                >
                  {{ store.desktopNotifications ? t("settings.notificationsOn") : t("settings.notificationsOff") }}
                </button>
              </div>
            </section>
          </template>

          <!-- 2. Appearance (Theme + Palette) -->
          <template v-else-if="activeTab === 'appearance'">
            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.themeMode") }}</div>
                  <div class="mf-muted">{{ t("settings.themeModeDesc") }}</div>
                </div>
                <div class="mf-theme-switch" role="group" :aria-label="t('settings.themeMode')">
                  <button
                    type="button"
                    :class="{ active: store.themeMode === 'light' }"
                    @click="switchTheme('light')"
                  >
                    {{ t("settings.themeLight") }}
                  </button>
                  <button
                    type="button"
                    :class="{ active: store.themeMode === 'dark' }"
                    @click="switchTheme('dark')"
                  >
                    {{ t("settings.themeDark") }}
                  </button>
                  <button
                    type="button"
                    :class="{ active: store.themeMode === 'system' }"
                    @click="switchTheme('system')"
                  >
                    {{ t("settings.themeSystem") }}
                  </button>
                </div>
              </div>

              <div class="mf-settings-row mf-settings-row-sub">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.buttonStyle") }}</div>
                  <div class="mf-muted">{{ t("settings.buttonStyleDesc") }}</div>
                </div>
                <div class="mf-theme-switch" role="group" :aria-label="t('settings.buttonStyle')">
                  <button
                    type="button"
                    data-testid="settings-btn-style-flat"
                    :class="{ active: store.buttonStyle === 'flat' }"
                    @click="void store.setButtonStyle('flat')"
                  >
                    {{ t("settings.buttonStyleFlat") }}
                  </button>
                  <button
                    type="button"
                    data-testid="settings-btn-style-tactile"
                    :class="{ active: store.buttonStyle === 'tactile' }"
                    @click="void store.setButtonStyle('tactile')"
                  >
                    {{ t("settings.buttonStyleTactile") }}
                  </button>
                </div>
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-settings-section-title">{{ t("settings.palette") }}</div>
              <div class="mf-settings-palette-grid">
                <button
                  v-for="pal in THEME_PALETTES"
                  :key="pal.id"
                  type="button"
                  class="mf-settings-palette-card"
                  :class="{ active: store.colorPalette === pal.id }"
                  @click="selectPalette(pal.id)"
                >
                  <span class="mf-palette-swatch" :style="{ backgroundColor: pal.swatch }" />
                  <div class="mf-settings-palette-info">
                    <div class="mf-palette-name">{{ t(PALETTE_I18N[pal.id].nameKey) }}</div>
                    <div class="mf-palette-desc">{{ t(PALETTE_I18N[pal.id].descKey) }}</div>
                  </div>
                </button>
              </div>
            </section>
          </template>

          <!-- 3. Shortcuts (Reset Default + Command / Key / Action list) -->
          <template v-else-if="activeTab === 'shortcuts'">
            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.shortcutsTitle") }}</div>
                  <div class="mf-muted">{{ t("settings.shortcutsDesc") }}</div>
                </div>
                <button type="button" class="mf-btn" @click="handleResetAllShortcuts">
                  {{ t("settings.shortcutsResetAll") }}
                </button>
              </div>

              <div v-if="store.globalShortcutError" class="mf-error-text">
                {{ diagnostic(store.globalShortcutError) }}
              </div>

              <div class="mf-shortcuts-table-wrap">
                <table class="mf-shortcuts-table">
                  <thead>
                    <tr>
                      <th>{{ t("settings.shortcutsColCommand") }}</th>
                      <th>{{ t("settings.shortcutsColKey") }}</th>
                      <th style="width: 170px">{{ t("settings.shortcutsColAction") }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in shortcutRows" :key="row.id">
                      <td>{{ t(row.labelKey) }}</td>
                      <td>
                        <template v-if="editingShortcutId === row.id">
                          <input
                            v-model="editingShortcutDraft"
                            type="text"
                            class="mf-input"
                            data-shortcut-capture="1"
                            style="max-width: 190px; padding: 4px 8px"
                            :placeholder="t('settings.shortcutsPressHint')"
                            @keydown="handleShortcutCaptureKeydown($event, row)"
                          />
                        </template>
                        <template v-else>
                          <kbd v-if="row.current" class="mf-shortcut-kbd">{{ row.current }}</kbd>
                          <span v-else class="mf-muted">{{ t("settings.shortcutsNotSet") }}</span>
                        </template>
                      </td>
                      <td>
                        <div class="mf-settings-actions-inline">
                          <template v-if="editingShortcutId === row.id">
                            <button
                              type="button"
                              class="mf-mini-btn primary"
                              @click="void saveEditingShortcut(row)"
                            >
                              {{ t("settings.shortcutsSave") }}
                            </button>
                            <button
                              type="button"
                              class="mf-mini-btn"
                              @click="cancelEditShortcut"
                            >
                              {{ t("common.cancel") }}
                            </button>
                          </template>
                          <template v-else>
                            <button
                              type="button"
                              class="mf-mini-btn"
                              @click="startEditShortcut(row)"
                            >
                              {{ t("settings.shortcutsEdit") }}
                            </button>
                            <button
                              v-if="row.current !== row.defaultBinding"
                              type="button"
                              class="mf-mini-btn"
                              @click="void resetSingleShortcut(row)"
                            >
                              {{ t("settings.shortcutsReset") }}
                            </button>
                          </template>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          </template>

          <!-- 4. Skills -->
          <template v-else-if="activeTab === 'skills'">
            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.skillsConfigTitle") }}</div>
                  <div class="mf-muted">
                    {{ t("settings.skillsConfigFile") }} <code>{{ store.detectedExtensionPaths.configPath }}</code>
                  </div>
                </div>
                <div class="mf-settings-actions-inline">
                  <button
                    type="button"
                    class="mf-mini-btn"
                    @click="store.openExtensionPath('extensions_config')"
                  >
                    {{ t("settings.openConfig") }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :disabled="store.loadingExtensions"
                    @click="store.refreshExtensions(store.activeProject?.workDir)"
                  >
                    {{ store.loadingExtensions ? t("sidebar.scanning") : t("settings.rescan") }}
                  </button>
                </div>
              </div>

              <div class="mf-ext-toggles">
                <label class="mf-checkbox-line">
                  <input
                    type="checkbox"
                    :checked="store.extensionsConfig.autoInjectSkillIndex"
                    @change="toggleExtFlag('autoInjectSkillIndex')"
                  />
                  <span>{{ t("settings.autoInjectSkillIndex") }}</span>
                </label>
                <label class="mf-checkbox-line">
                  <input
                    type="checkbox"
                    :checked="store.extensionsConfig.includeProjectSkills"
                    @change="toggleExtFlag('includeProjectSkills')"
                  />
                  <span>{{ t("settings.includeProjectSkills") }}</span>
                </label>
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-settings-section-title">{{ t("settings.skillsDirsTitle") }}</div>
              <div class="mf-ext-dir-list">
                <div v-for="dir in store.extensionsConfig.skillsDirs" :key="dir" class="mf-ext-dir-row">
                  <code class="mf-ext-dir-path">{{ dir }}</code>
                  <div class="mf-settings-actions-inline">
                    <button
                      type="button"
                      class="mf-mini-btn"
                      @click="store.openExtensionPath('skills_dir', dir)"
                    >
                      {{ t("common.open") }}
                    </button>
                    <button type="button" class="mf-mini-btn danger" @click="removeSkillsDir(dir)">
                      {{ t("common.remove") }}
                    </button>
                  </div>
                </div>
              </div>

              <div class="mf-inline-row" style="margin-top: 8px">
                <input
                  v-model="newSkillsDirInput"
                  type="text"
                  class="mf-input"
                  :placeholder="t('settings.skillsDirPlaceholder')"
                  @keydown.enter.prevent="addSkillsDir()"
                />
                <button type="button" class="mf-mini-btn" @click="browseAndAddSkillsDir">{{ t("common.browse") }}</button>
                <button type="button" class="mf-mini-btn primary" @click="addSkillsDir()">{{ t("common.add") }}</button>
              </div>

              <div v-if="detectedSkillDirs.length > 0" class="mf-ext-presets">
                <span class="mf-muted">{{ t("settings.commonDirs") }}</span>
                <button
                  v-for="item in detectedSkillDirs"
                  :key="item.path"
                  type="button"
                  class="mf-mini-btn"
                  :title="item.resolvedPath"
                  @click="addSkillsDir(item.path)"
                >
                  + {{ item.label }} ({{ item.exists ? t("settings.existsYes") : t("settings.existsNo") }})
                </button>
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-label-row">
                <div class="mf-settings-section-title">{{ t("settings.discoveredSkills", { count: store.skills.length }) }}</div>
                <input
                  v-model="skillSearch"
                  type="text"
                  class="mf-input mf-ext-search-input"
                  :placeholder="t('settings.filterSkillPlaceholder')"
                />
              </div>
              <div v-if="filteredSkills.length > 0" class="mf-ext-cards-list">
                <div v-for="sk in filteredSkills" :key="`${sk.scope}:${sk.name}`" class="mf-ext-card">
                  <div class="mf-ext-card-main">
                    <div class="mf-ext-card-title">
                      <strong>{{ sk.name }}</strong>
                      <span class="mf-ext-scope-badge" :class="sk.scope">
                        {{ sk.scope === "project" ? t("common.project") : t("common.global") }}
                      </span>
                    </div>
                    <div class="mf-muted">{{ sk.description }}</div>
                    <div class="mf-ext-card-sub">{{ t("settings.sourceLabel") }}<code>{{ sk.sourceDir }}</code></div>
                  </div>
                  <button
                    type="button"
                    class="mf-btn"
                    :class="{ primary: sk.enabled }"
                    @click="store.toggleSkillEnabled(sk.name)"
                  >
                    {{ sk.enabled ? t("common.enabled") : t("common.paused") }}
                  </button>
                </div>
              </div>
              <div v-else class="mf-muted">
                {{ t("settings.emptySkills") }}
              </div>
            </section>
          </template>

          <!-- 5. MCP -->
          <template v-else-if="activeTab === 'mcp'">
            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.mcpTitle") }}</div>
                  <div class="mf-muted">{{ t("settings.mcpDesc") }}</div>
                </div>
                <div class="mf-settings-actions-inline">
                  <button
                    type="button"
                    class="mf-mini-btn primary"
                    :disabled="store.loadingExtensions || detectedMcpFiles.every((i) => !i.exists)"
                    @click="enableAllDetectedMcpSources"
                  >
                    {{ t("settings.mcpLinkAll") }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :disabled="store.loadingExtensions"
                    @click="store.refreshExtensions(store.activeProject?.workDir)"
                  >
                    {{ store.loadingExtensions ? t("header.refreshing") : `↻ ${t("common.refresh")}` }}
                  </button>
                </div>
              </div>

              <div v-if="detectedMcpFiles.length > 0" class="mf-ext-presets">
                <span class="mf-muted">{{ t("settings.mcpQuickLink") }}</span>
                <button
                  v-for="item in detectedMcpFiles"
                  :key="item.path"
                  type="button"
                  class="mf-mini-btn"
                  :class="{ primary: Boolean(findConfiguredSource(item)?.enabled) }"
                  :title="item.resolvedPath"
                  @click="togglePresetMcpSource(item)"
                >
                  {{ findConfiguredSource(item)?.enabled ? "✓ " : "+ " }}{{ item.label }}
                  ({{ item.exists ? t("settings.existsYes") : t("settings.existsNo") }})
                </button>
              </div>

              <div v-if="configuredMcpSources.length > 0" class="mf-ext-dir-list" style="margin-top: 8px">
                <div v-for="src in configuredMcpSources" :key="src.id" class="mf-ext-dir-row">
                  <label class="mf-checkbox-line" style="min-width: 0; flex: 1">
                    <input
                      type="checkbox"
                      :checked="src.enabled"
                      @change="store.toggleMcpSourceEnabled(src.id)"
                    />
                    <strong style="white-space: nowrap">{{ sourceLabel(src.label) }}</strong>
                    <span class="mf-ext-scope-badge">{{ src.format.toUpperCase() }}</span>
                    <code class="mf-ext-dir-path" :title="src.path">{{ src.path }}</code>
                  </label>
                  <div class="mf-settings-actions-inline">
                    <button
                      type="button"
                      class="mf-mini-btn"
                      @click="store.openExtensionPath('mcp_config', src.path)"
                    >
                      {{ t("settings.mcpOpen") }}
                    </button>
                    <button
                      type="button"
                      class="mf-mini-btn danger"
                      :disabled="configuredMcpSources.length <= 1"
                      @click="store.removeMcpSource(src.id)"
                    >
                      {{ t("common.remove") }}
                    </button>
                  </div>
                </div>
              </div>

              <div class="mf-inline-row" style="margin-top: 8px">
                <input
                  v-model="customMcpLabelInput"
                  type="text"
                  class="mf-input"
                  style="max-width: 140px"
                  :placeholder="t('settings.mcpAliasPlaceholder')"
                />
                <input
                  v-model="customMcpPathInput"
                  type="text"
                  class="mf-input"
                  :placeholder="t('settings.mcpPathPlaceholder')"
                  @keydown.enter.prevent="addCustomMcpSource"
                />
                <select v-model="customMcpFormat" class="mf-input" style="max-width: 92px">
                  <option value="auto">{{ t("common.auto") }}</option>
                  <option value="json">JSON</option>
                  <option value="toml">TOML</option>
                </select>
                <button type="button" class="mf-mini-btn" @click="browseMcpConfigFile">{{ t("common.browseFile") }}</button>
                <button type="button" class="mf-mini-btn primary" @click="addCustomMcpSource">{{ t("common.add") }}</button>
              </div>

              <div class="mf-ext-toggles" style="margin-top: 8px">
                <label class="mf-checkbox-line">
                  <input
                    type="checkbox"
                    :checked="store.extensionsConfig.enableApiMcpTools"
                    @change="toggleExtFlag('enableApiMcpTools')"
                  />
                  <span>{{ t("settings.mcpEnableApiTools") }}</span>
                </label>
              </div>
              <div class="mf-muted" style="margin-top: 4px">{{ t("settings.mcpSecurityNote") }}</div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-label-row">
                <div class="mf-settings-section-title">
                  {{
                    t("settings.mcpBySourceTitle", {
                      enabled: store.mcpServers.filter((s) => s.enabled && !s.configError).length,
                      total: store.mcpServers.length,
                    })
                  }}
                </div>
                <span v-if="hasMcpConflicts" class="mf-ext-scope-badge warn">
                  {{ t("settings.mcpConflictBanner") }}
                </span>
              </div>

              <div v-if="groupedMcpServers.length > 0" class="mf-mcp-source-groups">
                <div v-for="grp in groupedMcpServers" :key="grp.sourceId" class="mf-mcp-source-group">
                  <div class="mf-mcp-source-head">
                    <div class="mf-mcp-source-title">
                      <strong>{{ sourceLabel(grp.sourceLabel) }}</strong>
                      <code class="mf-ext-dir-path">{{ grp.sourcePath }}</code>
                      <span class="mf-ext-scope-badge">
                        {{ grp.servers.filter((s) => s.enabled && !s.configError).length }} / {{ grp.servers.length }}
                      </span>
                    </div>
                    <div class="mf-settings-actions-inline">
                      <button
                        type="button"
                        class="mf-mini-btn"
                        @click="store.setMcpSourceAllEnabled(grp.sourceId, true)"
                      >
                        {{ t("common.selectAll") }}
                      </button>
                      <button
                        type="button"
                        class="mf-mini-btn"
                        @click="store.setMcpSourceAllEnabled(grp.sourceId, false)"
                      >
                        {{ t("common.unselectAll") }}
                      </button>
                    </div>
                  </div>

                  <div class="mf-ext-cards-list mf-mcp-group-list">
                    <div v-for="srv in grp.servers" :key="srv.key" class="mf-ext-card mf-mcp-card">
                      <div class="mf-mcp-card-top">
                        <div class="mf-ext-card-main">
                          <div class="mf-ext-card-title">
                            <strong>{{ srv.name }}</strong>
                            <span class="mf-ext-scope-badge">
                              {{ srv.transport === "http" ? "Streamable HTTP" : "Stdio" }}
                            </span>
                            <span v-if="srv.configDisabled" class="mf-ext-scope-badge warn">{{ t("common.disabled") }}</span>
                            <span
                              v-if="srv.conflict"
                              class="mf-ext-scope-badge conflict"
                              :title="`mcp__${srv.effectiveToolPrefix}__...`"
                            >
                              ⚠️ {{ srv.effectiveToolPrefix }}
                            </span>
                          </div>
                          <div v-if="srv.commandPreview" class="mf-ext-card-sub">
                            {{ t("settings.mcpCmdPrefix") }} <code>{{ srv.commandPreview }}</code>
                          </div>
                          <div v-if="srv.urlPreview" class="mf-ext-card-sub">
                            {{ t("settings.mcpUrlPrefix") }} <code>{{ srv.urlPreview }}</code>
                          </div>
                          <div v-if="srv.envKeyNames.length > 0" class="mf-ext-card-sub">
                            {{ t("settings.mcpEnvKeys") }} <code>{{ srv.envKeyNames.join(", ") }}</code>
                          </div>
                          <div v-if="srv.headerKeyNames.length > 0" class="mf-ext-card-sub">
                            {{ t("settings.mcpHeaderKeys") }} <code>{{ srv.headerKeyNames.join(", ") }}</code>
                          </div>
                          <div v-if="srv.configError" class="mf-model-popover-err">{{ diagnostic(srv.configError) }}</div>
                        </div>
                        <div class="mf-settings-actions-inline">
                          <button
                            v-if="srv.conflict"
                            type="button"
                            class="mf-mini-btn"
                            @click="store.keepOnlyMcpServer(srv.key)"
                          >
                            {{ t("settings.mcpKeepOnly") }}
                          </button>
                          <button
                            type="button"
                            class="mf-mini-btn"
                            :disabled="probingServer[srv.key] || Boolean(srv.configError)"
                            @click="handleProbeMcp(srv)"
                          >
                            {{ probingServer[srv.key] ? t("settings.mcpProbing") : t("settings.mcpProbe") }}
                          </button>
                          <button
                            type="button"
                            class="mf-btn"
                            :class="{ primary: srv.enabled }"
                            :disabled="srv.configDisabled || Boolean(srv.configError)"
                            @click="store.toggleMcpServerEnabled(srv.key)"
                          >
                            {{ srv.enabled ? t("common.enabled") : t("common.paused") }}
                          </button>
                        </div>
                      </div>

                      <div v-if="store.mcpProbeResults[srv.key]" class="mf-mcp-probe-box">
                        <div class="mf-mcp-probe-head">
                          <span v-if="store.mcpProbeResults[srv.key].ok" class="mf-mcp-probe-ok">
                            {{
                              t("settings.mcpProbeOk", {
                                count: store.mcpProbeResults[srv.key].tools.length,
                                ms: store.mcpProbeResults[srv.key].latencyMs,
                              })
                            }}
                          </span>
                          <span v-else class="mf-model-popover-err">
                            {{ t("settings.mcpProbeFail", { error: store.mcpProbeResults[srv.key].error || "" }) }}
                          </span>
                          <button
                            v-if="store.mcpProbeResults[srv.key].tools.length > 0"
                            type="button"
                            class="mf-mini-btn"
                            @click="expandedMcpTools[srv.key] = !expandedMcpTools[srv.key]"
                          >
                            {{ expandedMcpTools[srv.key] ? t("settings.mcpHideTools") : t("settings.mcpViewTools") }}
                          </button>
                        </div>
                        <div
                          v-if="expandedMcpTools[srv.key] && store.mcpProbeResults[srv.key].tools.length > 0"
                          class="mf-mcp-tools-list"
                        >
                          <div
                            v-for="tool in store.mcpProbeResults[srv.key].tools"
                            :key="tool.name"
                            class="mf-mcp-tool-item"
                          >
                            <code>{{ tool.name }}</code>
                            <span v-if="tool.description" class="mf-muted"> — {{ tool.description }}</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              <div v-else class="mf-muted">
                {{ t("settings.mcpEmpty") }}
              </div>
            </section>
          </template>

          <!-- 6. Quick Snippets (CRUD) -->
          <template v-else-if="activeTab === 'snippets'">
            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.snippetsTitle") }}</div>
                  <div class="mf-muted">{{ t("settings.snippetsDesc") }}</div>
                </div>
              </div>

              <div class="mf-settings-section-title" style="margin-top: 4px">
                {{ editingSnippetId ? t("settings.snippetsEditTitle") : t("settings.snippetsAddTitle") }}
              </div>
              <input
                v-model="snippetTitleDraft"
                type="text"
                class="mf-input"
                :placeholder="t('settings.snippetsTitlePlaceholder')"
              />
              <textarea
                v-model="snippetContentDraft"
                rows="3"
                class="mf-input"
                :placeholder="t('settings.snippetsContentPlaceholder')"
              />
              <div class="mf-inline-row" style="justify-content: flex-end">
                <button
                  v-if="editingSnippetId"
                  type="button"
                  class="mf-mini-btn"
                  @click="cancelEditSnippet"
                >
                  {{ t("settings.snippetsCancelEdit") }}
                </button>
                <button
                  type="button"
                  class="mf-mini-btn primary"
                  :disabled="!snippetTitleDraft.trim() || !snippetContentDraft.trim()"
                  @click="void handleSaveSnippet()"
                >
                  {{ editingSnippetId ? t("settings.snippetsSaveEdit") : t("settings.snippetsSaveAdd") }}
                </button>
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-label-row">
                <div class="mf-settings-section-title">
                  {{ t("settings.snippetsMineTitle", { count: filteredCustomSnippets.length }) }}
                </div>
                <input
                  v-model="snippetSearch"
                  type="text"
                  class="mf-input mf-ext-search-input"
                  :placeholder="t('settings.snippetsSearchPlaceholder')"
                />
              </div>
              <div v-if="filteredCustomSnippets.length > 0" class="mf-ext-cards-list">
                <div v-for="sn in filteredCustomSnippets" :key="sn.id" class="mf-snippet-card">
                  <div class="mf-snippet-card-main">
                    <strong>{{ sn.title }}</strong>
                    <div class="mf-snippet-card-preview">{{ sn.content }}</div>
                  </div>
                  <div class="mf-settings-actions-inline">
                    <button type="button" class="mf-mini-btn" @click="startEditSnippet(sn)">
                      {{ t("settings.snippetsEditBtn") }}
                    </button>
                    <button
                      type="button"
                      class="mf-mini-btn danger"
                      @click="void handleDeleteSnippet(sn.id)"
                    >
                      {{ t("settings.snippetsDeleteBtn") }}
                    </button>
                  </div>
                </div>
              </div>
              <div v-else class="mf-muted">
                {{ t("settings.snippetsMineEmpty") }}
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-settings-section-title">
                {{ t("settings.snippetsBuiltinTitle", { count: filteredBuiltinSnippets.length }) }}
              </div>
              <div class="mf-ext-cards-list">
                <div v-for="sn in filteredBuiltinSnippets" :key="sn.id" class="mf-snippet-card">
                  <div class="mf-snippet-card-main">
                    <strong>{{ sn.title }}</strong>
                    <div class="mf-snippet-card-preview">{{ sn.content }}</div>
                  </div>
                  <div class="mf-settings-actions-inline">
                    <button
                      type="button"
                      class="mf-mini-btn"
                      @click="void copyBuiltinSnippetToMine(sn.title, sn.content)"
                    >
                      {{ t("settings.snippetsCopyToMine") }}
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </template>

          <!-- 6b. AGENTS.md Configuration -->
          <template v-else-if="activeTab === 'agentsMd'">
            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.agentsMdTitle") }}</div>
                  <div class="mf-muted">{{ t("settings.agentsMdDesc") }}</div>
                </div>
                <button
                  type="button"
                  class="mf-mini-btn"
                  :disabled="store.loadingExtensions"
                  @click="store.refreshExtensions(store.activeProject?.workDir)"
                >
                  {{ store.loadingExtensions ? t("header.refreshing") : `↻ ${t("common.refresh")}` }}
                </button>
              </div>

              <div class="mf-ext-toggles">
                <label class="mf-checkbox-line">
                  <input
                    type="checkbox"
                    :checked="store.extensionsConfig.agentsMdEnabled !== false"
                    @change="toggleExtFlag('agentsMdEnabled')"
                  />
                  <span>{{ t("settings.agentsMdEnableLabel") }}</span>
                </label>
                <label class="mf-checkbox-line">
                  <input
                    type="checkbox"
                    :checked="store.extensionsConfig.includeProjectAgentsMd !== false"
                    @change="toggleExtFlag('includeProjectAgentsMd')"
                  />
                  <span>{{ t("settings.agentsMdIncludeProject") }}</span>
                </label>
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-settings-section-title">{{ t("settings.agentsMdGlobalPathTitle") }}</div>
              <div class="mf-inline-row" style="margin-top: 6px">
                <input
                  v-model="agentsMdPathDraft"
                  type="text"
                  class="mf-input"
                  :placeholder="t('settings.agentsMdPathPlaceholder')"
                  @keydown.enter.prevent="void saveAgentsMdPath()"
                />
                <button type="button" class="mf-mini-btn" @click="void browseAgentsMdFile()">
                  {{ t("common.browseFile") }}
                </button>
                <button type="button" class="mf-mini-btn primary" @click="void saveAgentsMdPath()">
                  {{ t("common.save") }}
                </button>
                <button type="button" class="mf-mini-btn" @click="void openAgentsMdForEdit()">
                  {{ t("settings.agentsMdOpenEdit") }}
                </button>
                <button
                  v-if="agentsMdPathDraft.trim()"
                  type="button"
                  class="mf-mini-btn danger"
                  @click="void saveAgentsMdPath('')"
                >
                  {{ t("common.remove") }}
                </button>
              </div>

              <div v-if="detectedAgentsMdFiles.length > 0" class="mf-ext-presets" style="margin-top: 8px">
                <span class="mf-muted">{{ t("settings.agentsMdCommonPaths") }}</span>
                <button
                  v-for="item in detectedAgentsMdFiles"
                  :key="item.path"
                  type="button"
                  class="mf-mini-btn"
                  :class="{ primary: agentsMdPathDraft.trim().toLowerCase() === item.path.toLowerCase() }"
                  :title="item.resolvedPath"
                  @click="void saveAgentsMdPath(item.path)"
                >
                  {{ item.label }} ({{ item.exists ? t("settings.existsYes") : t("settings.existsNo") }})
                </button>
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-settings-section-title">{{ t("settings.agentsMdStatusTitle") }}</div>
              <div
                v-if="store.agentsMdBundle.global || store.agentsMdBundle.project"
                class="mf-ext-cards-list"
              >
                <div v-if="store.agentsMdBundle.global" class="mf-ext-card" style="flex-direction: column; align-items: stretch">
                  <div class="mf-ext-card-title">
                    <span class="mf-ext-scope-badge">{{ t("settings.agentsMdGlobalScope") }}</span>
                    <code>{{ store.agentsMdBundle.global.resolvedPath }}</code>
                    <span v-if="store.agentsMdBundle.global.exists" class="mf-muted">
                      {{ t("settings.agentsMdChars", { count: store.agentsMdBundle.global.charCount }) }}
                    </span>
                    <span v-else class="mf-model-popover-err">{{ t("settings.agentsMdNotFound") }}</span>
                    <span v-if="store.agentsMdBundle.global.truncated" class="mf-ext-scope-badge warn">
                      {{ t("settings.agentsMdTruncated") }}
                    </span>
                  </div>
                  <pre v-if="store.agentsMdBundle.global.content" class="mf-agents-md-preview">{{ store.agentsMdBundle.global.content.slice(0, 1200) }}</pre>
                </div>

                <div v-if="store.agentsMdBundle.project" class="mf-ext-card" style="flex-direction: column; align-items: stretch">
                  <div class="mf-ext-card-title">
                    <span class="mf-ext-scope-badge project">{{ t("settings.agentsMdProjectScope") }}</span>
                    <code>{{ store.agentsMdBundle.project.resolvedPath }}</code>
                    <span class="mf-muted">
                      {{ t("settings.agentsMdChars", { count: store.agentsMdBundle.project.charCount }) }}
                    </span>
                    <span v-if="store.agentsMdBundle.project.truncated" class="mf-ext-scope-badge warn">
                      {{ t("settings.agentsMdTruncated") }}
                    </span>
                  </div>
                  <pre v-if="store.agentsMdBundle.project.content" class="mf-agents-md-preview">{{ store.agentsMdBundle.project.content.slice(0, 1200) }}</pre>
                </div>
              </div>
              <div v-else class="mf-muted">{{ t("settings.agentsMdEmpty") }}</div>
            </section>
          </template>

          <!-- 7. Cloud Sync -->
          <template v-else-if="activeTab === 'sync'">
            <section
              v-if="store.pendingSyncRebindConflict"
              class="mf-settings-section mf-danger-confirm-box"
              data-testid="sync-rebind-conflict-box"
            >
              <div class="mf-settings-section-title">
                {{ t("sync.rebindConflictTitle") }}
              </div>
              <div style="font-size: 12.5px; line-height: 1.55; margin-top: 6px">
                {{
                  t("sync.rebindConflictDesc", {
                    dir: store.pendingSyncRebindConflict.targetSyncDir,
                    devices: store.pendingSyncRebindConflict.remoteDeviceCount,
                    remoteProjects: store.pendingSyncRebindConflict.remoteProjectCount,
                    remoteTopics: store.pendingSyncRebindConflict.remoteTopicCount,
                    remoteOps: store.pendingSyncRebindConflict.remoteOpCount,
                    copyNote: store.pendingSyncRebindConflict.isIsolatedCopy
                      ? t("sync.rebindConflictCopyNote")
                      : "",
                    localProjects: store.pendingSyncRebindConflict.localProjectCount,
                    localTopics: store.pendingSyncRebindConflict.localTopicCount,
                  })
                }}
              </div>
              <div class="mf-inline-row" style="margin-top: 10px; justify-content: flex-end">
                <button
                  type="button"
                  class="mf-mini-btn"
                  @click="
                    store.cancelSyncRebindConflict();
                    syncDirDraft = store.syncConfig.syncDir || '';
                  "
                >
                  {{ t("sync.rebindCancelBtn") }}
                </button>
                <button
                  type="button"
                  class="mf-mini-btn primary"
                  @click="
                    store.confirmSyncRebindConflict().then(() => {
                      syncDirDraft = store.syncConfig.syncDir || '';
                    })
                  "
                >
                  {{ t("sync.rebindConfirmBtn") }}
                </button>
              </div>
            </section>

            <section class="mf-settings-section mf-sync-card">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("sync.title") }}</div>
                  <div class="mf-muted">{{ t("sync.subtitle") }}</div>
                </div>
                <button
                  type="button"
                  class="mf-btn"
                  :class="{ primary: store.syncConfig.enabled }"
                  @click="store.configureSync({ enabled: !store.syncConfig.enabled })"
                >
                  {{ store.syncConfig.enabled ? t("common.enabled") : t("common.disabled") }}
                </button>
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div style="flex: 1; min-width: 200px">
                  <div class="mf-settings-section-title">{{ t("sync.intervalLabel") }}</div>
                  <div class="mf-muted">{{ t("sync.intervalDesc") }}</div>
                </div>
                <div class="mf-settings-actions-inline">
                  <label class="mf-zoom-input-wrap" style="border: 1px solid var(--border); border-radius: 8px; padding: 2px 8px">
                    <input
                      v-model="syncIntervalDraft"
                      type="number"
                      min="1"
                      max="1440"
                      step="1"
                      class="mf-zoom-number-input"
                      style="width: 68px"
                      :disabled="store.syncStatus === 'syncing'"
                      :placeholder="t('sync.intervalPlaceholder')"
                      :aria-label="t('sync.intervalLabel')"
                      @change="commitSyncInterval"
                      @keydown.enter.prevent="commitSyncInterval"
                      @blur="commitSyncInterval"
                    />
                    <span class="mf-zoom-unit">{{ t("sync.intervalUnit") }}</span>
                  </label>
                  <button
                    v-if="store.syncConfig.syncIntervalMinutes"
                    type="button"
                    class="mf-mini-btn"
                    :disabled="store.syncStatus === 'syncing'"
                    @click="resetSyncIntervalDefault"
                  >
                    {{ t("sync.intervalDefaultBtn") }}
                  </button>
                </div>
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-settings-section-title">{{ t("sync.dirLabel") }}</div>
              <div class="mf-inline-row" style="margin-top: 6px">
                <input
                  v-model="syncDirDraft"
                  type="text"
                  class="mf-input"
                  :disabled="store.syncStatus === 'syncing'"
                  placeholder="C:\\Users\\...\\Dropbox\\moonstone | /Users/.../OneDrive/moonstone"
                />
                <button
                  type="button"
                  class="mf-mini-btn"
                  :disabled="detectingCloudDirs || store.syncStatus === 'syncing'"
                  @click="handleDetectCloudDirs"
                >
                  {{ detectingCloudDirs ? t("common.loading") : t("sync.detectBtn") }}
                </button>
                <button
                  type="button"
                  class="mf-mini-btn"
                  :disabled="store.syncStatus === 'syncing'"
                  @click="handlePickSyncDir"
                >
                  {{ t("sync.pickDirBtn") }}
                </button>
              </div>

              <div v-if="syncCandidates.length > 0" class="mf-sync-candidates">
                <button
                  v-for="cand in syncCandidates"
                  :key="cand.path"
                  type="button"
                  class="mf-mini-btn"
                  :disabled="store.syncStatus === 'syncing'"
                  @click="syncDirDraft = cand.path; void saveSyncFolderAndRoots()"
                >
                  {{ cand.provider }}: {{ cand.path }}
                </button>
              </div>

              <div v-if="store.syncConfig.deviceId" class="mf-muted" style="margin-top: 6px; font-size: 12px">
                {{ t("sync.deviceIdLabel") }}：<code>{{ store.syncConfig.deviceId }}</code>
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-settings-section-title">{{ t("sync.devRootsLabel") }}</div>
              <textarea
                v-model="syncDevRootsDraft"
                rows="3"
                class="mf-input"
                style="margin-top: 6px"
                placeholder="C:\\Dev&#10;/Users/yourname/workspace"
              />
              <div class="mf-inline-row" style="margin-top: 8px; justify-content: flex-end">
                <button
                  type="button"
                  class="mf-mini-btn primary"
                  :disabled="store.syncStatus === 'syncing'"
                  @click="saveSyncFolderAndRoots"
                >
                  {{ t("common.save") }}
                </button>
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-settings-section-title">{{ t("sync.e2eeTitle") }}</div>
              <div class="mf-muted" style="margin: 4px 0 8px">{{ t("sync.e2eeDesc") }}</div>
              <div class="mf-muted" style="margin-bottom: 6px; font-size: 12px">
                {{ store.syncHasPassphrase ? t("sync.e2eeSaved") : t("sync.e2eeNotSet") }}
              </div>
              <div class="mf-inline-row">
                <input
                  v-model="syncPassphraseDraft"
                  type="password"
                  class="mf-input"
                  autocomplete="new-password"
                  :disabled="store.syncStatus === 'syncing'"
                  :placeholder="t('sync.e2eePlaceholder')"
                />
                <button
                  type="button"
                  class="mf-mini-btn primary"
                  :disabled="store.syncStatus === 'syncing'"
                  @click="handleSavePassphrase"
                >
                  {{ t("sync.e2eeSaveBtn") }}
                </button>
                <button
                  v-if="store.syncHasPassphrase"
                  type="button"
                  class="mf-mini-btn danger"
                  :disabled="store.syncStatus === 'syncing'"
                  @click="handleClearPassphrase"
                >
                  {{ t("sync.e2eeClearBtn") }}
                </button>
              </div>
            </section>

            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">
                    {{ t("sync.statusLabel") }} <code>{{ store.syncStatus }}</code>
                  </div>
                  <div v-if="store.syncConfig.lastSyncedAt" class="mf-muted" style="font-size: 12px">
                    {{ t("sync.lastSynced") }} {{ store.syncConfig.lastSyncedAt }}
                  </div>
                  <div v-if="store.syncStatusMessage" class="mf-muted" style="font-size: 12px; color: var(--warning-text)">
                    {{ diagnostic(store.syncStatusMessage) }}
                  </div>
                  <div
                    v-if="store.activeSyncPausedStreams.length > 0"
                    class="mf-danger-confirm-box"
                    style="margin-top: 8px; font-size: 11.5px"
                  >
                    <div><strong>{{ t("sync.pausedStreamsTitle") }}</strong></div>
                    <div
                      v-for="ps in store.activeSyncPausedStreams"
                      :key="ps.streamKey"
                      style="margin-top: 3px"
                    >
                      {{
                        t("sync.pausedStreamLine", {
                          stream: ps.streamKey,
                          applied: ps.position.appliedOffset,
                          saved: ps.position.safelySavedOffset,
                          read: ps.position.readOffset,
                          backlog: ps.position.backlogCount ?? 1,
                          reason: ps.position.pauseReason || "unknown_event",
                        })
                      }}
                    </div>
                    <div class="mf-muted" style="margin-top: 4px">
                      {{ t("sync.pausedUpgradeHint") }}
                    </div>
                  </div>
                  <div v-if="syncActionNotice" class="mf-muted" style="font-size: 12px; margin-top: 4px">
                    {{ syncActionNotice }}
                  </div>
                </div>
                <div class="mf-settings-actions-inline">
                  <button
                    type="button"
                    class="mf-btn"
                    :disabled="!store.syncConfig.enabled || !store.syncConfig.syncDir.trim() || store.syncStatus === 'syncing'"
                    @click="handleResyncAll"
                  >
                    {{ t("sync.resyncBtn") }}
                  </button>
                  <button
                    type="button"
                    class="mf-btn primary"
                    :disabled="!store.syncConfig.enabled || store.syncStatus === 'syncing'"
                    @click="store.syncNow('manual')"
                  >
                    {{ t("sync.syncNowBtn") }}
                  </button>
                </div>
              </div>
            </section>
          </template>

          <!-- 7b. Manual Backup, Capacity Inspection & Isolated Restored Copies (SAFE-01) -->
          <template v-else-if="activeTab === 'backup'">
            <!-- Active Workspace Status Card -->
            <section class="mf-settings-section mf-backup-status-card">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">
                    {{
                      store.activeWorkspaceCopy
                        ? t("backup.isolatedStatusBadge")
                        : t("backup.primaryStatusBadge")
                    }}
                  </div>
                  <div v-if="store.activeWorkspaceCopy" class="mf-muted" style="margin-top: 4px">
                    {{ t("backup.workspaceBannerTitle", { label: store.activeWorkspaceCopy.label }) }} —
                    {{ t("backup.workspaceBannerDesc") }}
                  </div>
                </div>
                <button
                  v-if="store.activeWorkspaceCopy"
                  type="button"
                  class="mf-btn primary"
                  :disabled="switchingCopyBusy"
                  @click="handleSwitchWorkspaceCopy(null)"
                >
                  {{ t("backup.returnToPrimaryBtn") }}
                </button>
              </div>
            </section>

            <!-- P-08 Read-Only Storage Capacity & Logical Breakdown -->
            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("backup.footprintTitle") }}</div>
                  <div class="mf-muted">{{ t("backup.footprintSubtitle") }}</div>
                </div>
                <button
                  type="button"
                  class="mf-mini-btn"
                  :disabled="store.loadingStorageFootprint"
                  @click="refreshBackupTabState"
                >
                  {{ t("backup.refreshFootprintBtn") }}
                </button>
              </div>

              <div v-if="store.storageFootprint" class="mf-backup-footprint-grid">
                <div class="mf-backup-footprint-box">
                  <div class="mf-backup-footprint-head">
                    <span>{{ t("backup.physicalCardTitle") }}</span>
                    <strong>{{ formatByteSize(store.storageFootprint.physical.totalPhysicalBytes) }}</strong>
                  </div>
                  <div class="mf-backup-kv-row">
                    <span>{{ t("backup.physicalDbLabel") }}</span>
                    <code>{{ formatByteSize(store.storageFootprint.physical.dbTotalBytes) }}</code>
                  </div>
                  <div class="mf-backup-kv-row">
                    <span>{{ t("backup.physicalLedgerLabel") }}</span>
                    <code>{{ formatByteSize(store.storageFootprint.physical.usageLedgerBytes) }}</code>
                  </div>
                  <div v-if="!store.storageFootprint.isIsolatedCopy" class="mf-backup-kv-row">
                    <span>
                      {{
                        t("backup.physicalCopiesLabel", {
                          count: store.storageFootprint.physical.restoredCopiesCount,
                        })
                      }}
                    </span>
                    <code>{{ formatByteSize(store.storageFootprint.physical.restoredCopiesBytes) }}</code>
                  </div>
                  <div v-else class="mf-muted" style="font-size: 11.5px; margin-top: 4px">
                    {{
                      t("backup.physicalCopiesNoteInCopy", {
                        size: formatByteSize(store.storageFootprint.physical.restoredCopiesBytes),
                      })
                    }}
                  </div>
                </div>

                <div class="mf-backup-footprint-box">
                  <div class="mf-backup-footprint-head">
                    <span>{{ t("backup.logicalCardTitle") }}</span>
                    <strong>{{ formatByteSize(store.storageFootprint.logical.totalLogicalBytes) }}</strong>
                  </div>
                  <div class="mf-backup-kv-row">
                    <span>
                      {{
                        t("backup.logicalMessagesLabel", {
                          count: store.storageFootprint.logical.messageCount,
                          reports: store.storageFootprint.logical.reportCount,
                          pins: store.storageFootprint.logical.pinnedCount,
                        })
                      }}
                    </span>
                    <code>{{ formatByteSize(store.storageFootprint.logical.chatMessagesBytes) }}</code>
                  </div>
                  <div class="mf-backup-kv-row">
                    <span>
                      {{
                        t("backup.logicalVersionsLabel", {
                          count: store.storageFootprint.logical.versionCount,
                        })
                      }}
                    </span>
                    <code>{{ formatByteSize(store.storageFootprint.logical.replyVersionsBytes) }}</code>
                  </div>
                  <div class="mf-backup-kv-row">
                    <span>
                      {{
                        t("backup.logicalAttachmentsLabel", {
                          inline: store.storageFootprint.logical.inlineAttachmentCount,
                          meta: store.storageFootprint.logical.metadataOnlyAttachmentCount,
                        })
                      }}
                    </span>
                    <code>{{ formatByteSize(store.storageFootprint.logical.attachmentsBytes) }}</code>
                  </div>
                  <div class="mf-backup-kv-row">
                    <span>{{ t("backup.logicalGitLabel") }}</span>
                    <code>{{ formatByteSize(store.storageFootprint.logical.gitSummariesBytes) }}</code>
                  </div>
                  <div class="mf-backup-kv-row">
                    <span>
                      {{
                        t("backup.logicalConfigLabel", {
                          projects: store.storageFootprint.logical.projectCount,
                          topics: store.storageFootprint.logical.topicCount,
                        })
                      }}
                    </span>
                    <code>{{ formatByteSize(store.storageFootprint.logical.workbenchConfigBytes) }}</code>
                  </div>
                  <div class="mf-backup-kv-row">
                    <span>
                      {{
                        t("backup.logicalSyncLabel", {
                          ops: store.storageFootprint.logical.syncPendingOpCount,
                        })
                      }}
                    </span>
                    <code>{{ formatByteSize(store.storageFootprint.logical.syncJournalBytes) }}</code>
                  </div>
                </div>
              </div>
            </section>

            <!-- Create Portable Single-File Backup -->
            <section class="mf-settings-section">
              <div class="mf-settings-section-title">{{ t("backup.createTitle") }}</div>
              <div class="mf-muted" style="margin-top: 3px">{{ t("backup.createSubtitle") }}</div>

              <div class="mf-ops-hint-box" style="margin-top: 10px">
                {{ t("backup.privacyNotice") }}
              </div>

              <div class="mf-backup-scope-grid">
                <div class="mf-backup-scope-item">
                  <strong>{{ t("backup.scopeIncludedTitle") }}</strong>
                  <span>{{ t("backup.scopeIncludedDesc") }}</span>
                </div>
                <div class="mf-backup-scope-item">
                  <strong>{{ t("backup.scopeNaTitle") }}</strong>
                  <span>{{ t("backup.scopeNaDesc") }}</span>
                </div>
                <div class="mf-backup-scope-item">
                  <strong>{{ t("backup.scopeExcludedTitle") }}</strong>
                  <span>{{ t("backup.scopeExcludedDesc") }}</span>
                </div>
              </div>

              <div class="mf-settings-row" style="margin-top: 10px">
                <label class="mf-checkbox-line" style="font-size: 12.5px">
                  <input v-model="backupIncludeLedger" type="checkbox" />
                  <span>{{ t("backup.includeLedgerCheck") }}</span>
                </label>
                <button
                  type="button"
                  class="mf-btn primary"
                  :disabled="creatingBackup"
                  @click="handleCreateBackup(false)"
                >
                  {{ creatingBackup ? t("backup.creatingBtn") : t("backup.createBtn") }}
                </button>
              </div>

              <div
                v-if="backupRequiresPartialConfirm"
                class="mf-danger-confirm-box"
                style="margin-top: 10px"
              >
                <div style="font-weight: 600; font-size: 12.5px">
                  {{ t("backup.partialConfirmTitle") }}
                </div>
                <div style="font-size: 12px; margin-top: 4px">
                  {{ t("backup.partialConfirmDesc") }}
                </div>
                <div class="mf-inline-row" style="margin-top: 8px; justify-content: flex-end">
                  <button
                    type="button"
                    class="mf-mini-btn"
                    @click="backupRequiresPartialConfirm = false"
                  >
                    {{ t("common.cancel") }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn primary"
                    :disabled="creatingBackup"
                    @click="handleCreateBackup(true)"
                  >
                    {{ t("backup.partialConfirmBtn") }}
                  </button>
                </div>
              </div>

              <div v-if="lastCreatedBackup" class="mf-ops-hint-box" style="margin-top: 10px">
                {{
                  t("backup.lastCreatedBanner", {
                    path: lastCreatedBackup.filePath,
                    size: formatByteSize(lastCreatedBackup.fileSizeBytes),
                    status: lastCreatedBackup.manifest.backupStatus,
                    hash: lastCreatedBackup.manifest.contentSha256.slice(0, 16) + "…",
                  })
                }}
              </div>
            </section>

            <!-- Pre-Restore Verification, Workspace Diff & Restore to Isolated Copy -->
            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("backup.restoreTitle") }}</div>
                  <div class="mf-muted">{{ t("backup.restoreSubtitle") }}</div>
                </div>
                <button
                  type="button"
                  class="mf-btn"
                  :disabled="inspectingBackup"
                  @click="handlePickAndInspectBackup"
                >
                  {{ inspectingBackup ? t("backup.inspectingBtn") : t("backup.pickInspectBtn") }}
                </button>
              </div>

              <div v-if="backupActionError" class="mf-model-popover-err" style="margin-top: 8px">
                {{ diagnostic(backupActionError) }}
              </div>

              <div v-if="inspectedBackup" class="mf-backup-inspect-card">
                <div class="mf-settings-row">
                  <strong>{{ inspectedBackup.fileName }}</strong>
                  <span
                    class="mf-ext-scope-badge"
                    :class="inspectedBackup.canRestore ? 'project' : 'warn'"
                  >
                    {{
                      inspectedBackup.canRestore
                        ? t("backup.inspectValidBadge")
                        : t("backup.inspectInvalidBadge")
                    }}
                  </span>
                </div>

                <div
                  v-if="inspectedBackup.errorMessage"
                  class="mf-model-popover-err"
                  style="margin-top: 6px"
                >
                  {{ diagnostic(inspectedBackup.errorMessage) }}
                </div>

                <div v-if="inspectedBackup.manifest" class="mf-muted" style="font-size: 12px; margin-top: 6px">
                  <div>
                    {{
                      t("backup.inspectMetaLine", {
                        format: inspectedBackup.manifest.formatVersion,
                        status: inspectedBackup.manifest.backupStatus,
                        createdAt: inspectedBackup.manifest.createdAt,
                        size: formatByteSize(inspectedBackup.fileSizeBytes),
                      })
                    }}
                  </div>
                  <div style="margin-top: 2px">
                    {{
                      t("backup.inspectChecksLine", {
                        sqlite: inspectedBackup.sqliteQuickCheckOk ? "OK" : "FAIL",
                        compat: inspectedBackup.formatCompatible ? "OK" : "FAIL",
                        hash: inspectedBackup.checksumVerified ? "OK" : "FAIL",
                        broken: inspectedBackup.brokenLinkCount,
                      })
                    }}
                  </div>
                  <div style="margin-top: 2px">
                    {{
                      t("backup.inspectAttLine", {
                        inline: inspectedBackup.manifest.attachments.inlineDataCount,
                        meta: inspectedBackup.manifest.attachments.metadataOnlyCount,
                        stripped: inspectedBackup.manifest.attachments.strippedExternalUrlCount,
                        ledger: inspectedBackup.manifest.includesUsageLedger
                          ? `${inspectedBackup.manifest.usageLedgerRecordCount}`
                          : t("common.disabled"),
                      })
                    }}
                  </div>
                </div>

                <div v-if="inspectedBackup.diff" style="margin-top: 10px">
                  <div style="font-size: 12px; font-weight: 600; margin-bottom: 6px">
                    {{ t("backup.diffTableTitle") }}
                  </div>
                  <div class="mf-usage-table-wrap">
                    <table class="mf-usage-table">
                      <thead>
                        <tr>
                          <th>{{ t("backup.diffColMetric") }}</th>
                          <th>{{ t("backup.diffColCurrent") }}</th>
                          <th>{{ t("backup.diffColBackup") }}</th>
                          <th>{{ t("backup.diffColDelta") }}</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>
                            {{
                              t("backup.diffRowProjects", {
                                common: inspectedBackup.diff.projects.commonCount ?? 0,
                                onlyBackup: inspectedBackup.diff.projects.onlyInBackupCount ?? 0,
                                onlyCurrent: inspectedBackup.diff.projects.onlyInCurrentCount ?? 0,
                              })
                            }}
                          </td>
                          <td>{{ inspectedBackup.diff.projects.current }}</td>
                          <td>{{ inspectedBackup.diff.projects.backup }}</td>
                          <td>{{ formatDiffDelta(inspectedBackup.diff.projects.delta) }}</td>
                        </tr>
                        <tr>
                          <td>
                            {{
                              t("backup.diffRowTopics", {
                                common: inspectedBackup.diff.topics.commonCount ?? 0,
                                onlyBackup: inspectedBackup.diff.topics.onlyInBackupCount ?? 0,
                                onlyCurrent: inspectedBackup.diff.topics.onlyInCurrentCount ?? 0,
                              })
                            }}
                          </td>
                          <td>{{ inspectedBackup.diff.topics.current }}</td>
                          <td>{{ inspectedBackup.diff.topics.backup }}</td>
                          <td>{{ formatDiffDelta(inspectedBackup.diff.topics.delta) }}</td>
                        </tr>
                        <tr>
                          <td>{{ t("backup.diffRowMessages") }}</td>
                          <td>{{ inspectedBackup.diff.messages.current }}</td>
                          <td>{{ inspectedBackup.diff.messages.backup }}</td>
                          <td>{{ formatDiffDelta(inspectedBackup.diff.messages.delta) }}</td>
                        </tr>
                        <tr>
                          <td>{{ t("backup.diffRowVersions") }}</td>
                          <td>{{ inspectedBackup.diff.replyVersions.current }}</td>
                          <td>{{ inspectedBackup.diff.replyVersions.backup }}</td>
                          <td>{{ formatDiffDelta(inspectedBackup.diff.replyVersions.delta) }}</td>
                        </tr>
                        <tr>
                          <td>{{ t("backup.diffRowReports") }}</td>
                          <td>{{ inspectedBackup.diff.reports.current }}</td>
                          <td>{{ inspectedBackup.diff.reports.backup }}</td>
                          <td>{{ formatDiffDelta(inspectedBackup.diff.reports.delta) }}</td>
                        </tr>
                        <tr>
                          <td>{{ t("backup.diffRowPins") }}</td>
                          <td>{{ inspectedBackup.diff.pinnedMessages.current }}</td>
                          <td>{{ inspectedBackup.diff.pinnedMessages.backup }}</td>
                          <td>{{ formatDiffDelta(inspectedBackup.diff.pinnedMessages.delta) }}</td>
                        </tr>
                        <tr>
                          <td>{{ t("backup.diffRowModels") }}</td>
                          <td>{{ inspectedBackup.diff.models.current }}</td>
                          <td>{{ inspectedBackup.diff.models.backup }}</td>
                          <td>{{ formatDiffDelta(inspectedBackup.diff.models.delta) }}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                <div v-if="inspectedBackup.canRestore" class="mf-inline-row" style="margin-top: 10px">
                  <input
                    v-model="customRestoreLabel"
                    type="text"
                    class="mf-input"
                    :placeholder="t('backup.copyLabelPlaceholder')"
                    @keydown.enter.prevent="handleRestoreInspectedBackup"
                  />
                  <button
                    type="button"
                    class="mf-btn primary"
                    :disabled="restoringBackupCopy"
                    @click="handleRestoreInspectedBackup"
                  >
                    {{ restoringBackupCopy ? t("backup.restoringBtn") : t("backup.restoreToCopyBtn") }}
                  </button>
                </div>
              </div>

              <!-- Restored Isolated Copies List -->
              <div style="margin-top: 14px">
                <div style="font-size: 12.5px; font-weight: 600; margin-bottom: 8px">
                  {{ t("backup.copiesListTitle", { count: store.restoredCopies.length }) }}
                </div>
                <div v-if="store.restoredCopies.length === 0" class="mf-muted" style="font-size: 12px">
                  {{ t("backup.copiesEmpty") }}
                </div>
                <div v-else class="mf-backup-copies-list">
                  <div
                    v-for="cp in store.restoredCopies"
                    :key="cp.copyId"
                    class="mf-backup-copy-row"
                    :class="{ active: store.activeWorkspaceCopy?.copyId === cp.copyId }"
                  >
                    <div class="mf-backup-copy-info">
                      <div style="font-weight: 600; font-size: 12.5px">
                        {{ cp.label }}
                        <span
                          v-if="store.activeWorkspaceCopy?.copyId === cp.copyId"
                          class="mf-ext-scope-badge project"
                          style="margin-left: 6px"
                        >
                          {{ t("backup.currentCopyTag") }}
                        </span>
                      </div>
                      <div class="mf-muted" style="font-size: 11.5px; margin-top: 2px">
                        {{
                          t("backup.copyItemMeta", {
                            source: cp.sourceBackupFileName,
                            restoredAt: cp.restoredAt.slice(0, 19).replace("T", " "),
                            projects: cp.projectCount,
                            topics: cp.topicCount,
                            messages: cp.messageCount,
                            size: formatByteSize(cp.diskBytes),
                          })
                        }}
                      </div>
                    </div>
                    <div class="mf-settings-actions-inline">
                      <button
                        v-if="store.activeWorkspaceCopy?.copyId === cp.copyId"
                        type="button"
                        class="mf-mini-btn primary"
                        :disabled="switchingCopyBusy"
                        @click="handleSwitchWorkspaceCopy(null)"
                      >
                        {{ t("backup.returnToPrimaryBtn") }}
                      </button>
                      <button
                        v-else
                        type="button"
                        class="mf-mini-btn"
                        :disabled="switchingCopyBusy"
                        @click="handleSwitchWorkspaceCopy(cp.copyId)"
                      >
                        {{ t("backup.openCopyBtn") }}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </template>

          <!-- 8. Usage Statistics -->
          <template v-else-if="activeTab === 'usage'">
            <section class="mf-settings-section">
              <div class="mf-settings-row">
                <div>
                  <div class="mf-settings-section-title">{{ t("settings.usageTitle") }}</div>
                  <div class="mf-muted">{{ t("settings.usageSubtitle") }}</div>
                </div>
                <div class="mf-settings-actions-inline">
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: usageRangeDays === 1 }"
                    @click="refreshUsageSummary(1)"
                  >
                    {{ t("settings.usageRange1") }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: usageRangeDays === 7 }"
                    @click="refreshUsageSummary(7)"
                  >
                    {{ t("settings.usageRange7") }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: usageRangeDays === 30 }"
                    @click="refreshUsageSummary(30)"
                  >
                    {{ t("settings.usageRange30") }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: usageRangeDays === undefined }"
                    @click="refreshUsageSummary(undefined)"
                  >
                    {{ t("settings.usageRangeAll") }}
                  </button>
                </div>
              </div>

              <div v-if="loadingUsage" class="mf-muted" style="margin-top: 8px">{{ t("settings.usageLoading") }}</div>
              <div v-else-if="usageError" class="mf-model-popover-err" style="margin-top: 8px">
                {{ usageError }}
              </div>
              <template v-else-if="usageSummary">
                <div class="mf-usage-kpi-grid">
                  <div class="mf-usage-kpi-card">
                    <div class="mf-usage-kpi-label">{{ t("settings.usageKpiRequests") }}</div>
                    <div class="mf-usage-kpi-val">{{ usageSummary.totals.requests }}</div>
                    <div class="mf-muted">{{ t("settings.usageKpiValidRecords", { count: usageSummary.recordCount }) }}</div>
                  </div>
                  <div class="mf-usage-kpi-card">
                    <div class="mf-usage-kpi-label">{{ t("settings.usageKpiInput") }}</div>
                    <div class="mf-usage-kpi-val">{{ formatCompactNum(usageSummary.totals.inputTokens) }}</div>
                    <div class="mf-muted">
                      {{
                        t("settings.usageKpiCached", {
                          cached: formatCompactNum(usageSummary.totals.cachedInputTokens),
                          rate: usageCacheHitRate,
                        })
                      }}
                    </div>
                  </div>
                  <div class="mf-usage-kpi-card">
                    <div class="mf-usage-kpi-label">{{ t("settings.usageKpiOutput") }}</div>
                    <div class="mf-usage-kpi-val">{{ formatCompactNum(usageSummary.totals.outputTokens) }}</div>
                    <div class="mf-muted">
                      {{ t("settings.usageKpiReasoning", { tok: formatCompactNum(usageSummary.totals.reasoningTokens) }) }}
                    </div>
                  </div>
                  <div class="mf-usage-kpi-card">
                    <div class="mf-usage-kpi-label">{{ t("settings.usageKpiCost") }}</div>
                    <div class="mf-usage-kpi-val">${{ totalEstimatedCost.toFixed(4) }}</div>
                    <div class="mf-muted">
                      {{ t("settings.usageKpiTotal", { tok: formatCompactNum(usageSummary.totals.totalTokens) }) }}
                    </div>
                  </div>
                </div>

                <div v-if="usageSummary.byChannel.length > 0" class="mf-ext-presets" style="margin-top: 8px">
                  <span class="mf-muted">{{ t("settings.usageChannels") }}</span>
                  <span
                    v-for="ch in usageSummary.byChannel"
                    :key="ch.channel"
                    class="mf-ext-scope-badge"
                  >
                    {{
                      t("settings.usageChannelCount", {
                        name: channelDisplayName(ch.channel),
                        reqs: ch.totals.requests,
                        tok: formatCompactNum(ch.totals.totalTokens),
                      })
                    }}
                  </span>
                </div>
              </template>
            </section>

            <section v-if="usageSummary && usageSummary.byDay.length > 0" class="mf-settings-section">
              <div class="mf-settings-section-title">{{ t("settings.usageTrendTitle") }}</div>
              <div class="mf-usage-day-list">
                <div v-for="d in usageSummary.byDay.slice(-14)" :key="d.date" class="mf-usage-day-row">
                  <code class="mf-usage-day-label">{{ d.date }}</code>
                  <div class="mf-usage-bar-track">
                    <div
                      class="mf-usage-bar-fill"
                      :style="{ width: `${Math.max(4, Math.round((d.totals.totalTokens / maxDailyTokens) * 100))}%` }"
                    />
                  </div>
                  <span class="mf-muted" style="min-width: 96px; text-align: right">
                    {{ formatCompactNum(d.totals.totalTokens) }} tok ({{ d.totals.requests }})
                  </span>
                </div>
              </div>
            </section>

            <section v-if="usageSummary" class="mf-settings-section">
              <div class="mf-label-row">
                <div class="mf-settings-section-title">{{ t("settings.usageDetailTitle") }}</div>
                <span v-if="usageSummary.skippedLines > 0" class="mf-muted">
                  {{ t("settings.usageSkippedLines", { count: usageSummary.skippedLines }) }}
                </span>
              </div>

              <div v-if="priceDraftModel" class="mf-usage-price-editor">
                <div class="mf-settings-section-title">{{ t("settings.usageSetPriceTitle") }}<code>{{ priceDraftModel }}</code></div>
                <div class="mf-inline-row" style="margin-top: 6px">
                  <label class="mf-muted">{{ t("settings.usagePriceInput") }} <input v-model="priceDraftInput" type="number" step="0.01" class="mf-input mf-usage-price-input" /></label>
                  <label class="mf-muted">{{ t("settings.usagePriceCached") }} <input v-model="priceDraftCached" type="number" step="0.01" class="mf-input mf-usage-price-input" /></label>
                  <label class="mf-muted">{{ t("settings.usagePriceOutput") }} <input v-model="priceDraftOutput" type="number" step="0.01" class="mf-input mf-usage-price-input" /></label>
                  <button type="button" class="mf-mini-btn primary" @click="saveModelPrice">{{ t("settings.usageSavePrice") }}</button>
                  <button type="button" class="mf-mini-btn" @click="priceDraftModel = ''">{{ t("common.cancel") }}</button>
                </div>
              </div>

              <div v-if="usageSummary.byModel.length > 0" class="mf-usage-table-wrap">
                <table class="mf-usage-table">
                  <thead>
                    <tr>
                      <th>{{ t("settings.usageColModel") }}</th>
                      <th>{{ t("settings.usageColChannel") }}</th>
                      <th>{{ t("settings.usageColReq") }}</th>
                      <th>{{ t("settings.usageColInput") }}</th>
                      <th>{{ t("settings.usageColOutput") }}</th>
                      <th>{{ t("settings.usageColCost") }}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in usageSummary.byModel" :key="`${row.provider}:${row.model}:${row.channel}`">
                      <td>
                        <strong>{{ row.provider }}</strong>
                        <div class="mf-muted"><code>{{ row.model }}</code></div>
                      </td>
                      <td>{{ channelDisplayName(row.channel) }}</td>
                      <td>{{ row.totals.requests }}</td>
                      <td>{{ formatCompactNum(row.totals.inputTokens) }} / {{ formatCompactNum(row.totals.cachedInputTokens) }}</td>
                      <td>{{ formatCompactNum(row.totals.outputTokens) }} / {{ formatCompactNum(row.totals.reasoningTokens) }}</td>
                      <td>${{ estimateBucketCost(row.model, row.totals).toFixed(4) }}</td>
                      <td>
                        <button type="button" class="mf-mini-btn" @click="startEditModelPrice(row.model)">
                          {{ t("settings.usageSetPriceBtn") }}
                        </button>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div v-else class="mf-muted">
                {{ t("settings.usageEmpty") }}
              </div>
            </section>
          </template>

          <!-- Engines Tab 1: Models (Direct CLIs & Local Open-Source Models) -->
          <template v-else-if="activeTab === 'models'">
            <div class="mf-settings-row">
              <div>
                <h4 class="mf-settings-group-heading">{{ t("engines.modelsHeading") }}</h4>
                <div class="mf-muted" style="font-size: 12px; margin-top: 2px">
                  {{ t("engines.modelsSubtitle") }}
                </div>
              </div>
              <button
                type="button"
                class="mf-mini-btn"
                :disabled="scanningLocalEnvironment"
                @click="scanAllLocalEngines"
              >
                {{ scanningLocalEnvironment ? t("sidebar.scanning") : `🔍 ${t("engines.scanLocalEnvBtn")}` }}
              </button>
            </div>

            <div class="mf-engine-master-detail">
              <div class="mf-engine-provider-list">
                <button
                  v-for="eng in modelTabEngines"
                  :key="eng.id"
                  type="button"
                  class="mf-engine-provider-item"
                  :class="{ active: activeModelEngine?.id === eng.id }"
                  @click="selectedModelEngineId = eng.id"
                >
                  <span class="mf-engine-provider-avatar">{{ eng.avatar }}</span>
                  <div class="mf-engine-provider-meta">
                    <div class="mf-engine-provider-name">{{ eng.name }}</div>
                    <div class="mf-muted mf-engine-provider-sub">
                      {{
                        countEnabledModelsForEngine(eng.id) > 0
                          ? t("engines.enabledCountSub", { count: countEnabledModelsForEngine(eng.id) })
                          : localEnvReadyMap[eng.id]
                            ? t("onboard.cliReady")
                            : t("engines.noneEnabledSub")
                      }}
                    </div>
                  </div>
                  <span
                    class="mf-engine-dot"
                    :class="{ on: countEnabledModelsForEngine(eng.id) > 0 }"
                  />
                </button>
              </div>

              <div v-if="activeModelEngine" class="mf-engine-detail-pane">
                <div class="mf-settings-row" style="padding-bottom: 10px; border-bottom: 1px solid var(--border)">
                  <div style="display: flex; align-items: center; gap: 10px">
                    <span class="mf-engine-hero-avatar">{{ activeModelEngine.avatar }}</span>
                    <div>
                      <div class="mf-settings-section-title" style="display: flex; align-items: center; gap: 8px">
                        <span>{{ activeModelEngine.name }}</span>
                        <span
                          v-if="localEnvReadyMap[activeModelEngine.id] !== undefined"
                          class="mf-pill-subtle"
                        >
                          {{ localEnvReadyMap[activeModelEngine.id] ? t("onboard.cliReady") : t("onboard.cliMissing") }}
                        </span>
                      </div>
                      <div class="mf-muted" style="font-size: 12px">
                        {{
                          isDirect(activeModelEngine.provider)
                            ? t("engines.directCliDesc")
                            : activeModelEngine.baseUrl
                        }}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :disabled="engineBusy[activeModelEngine.id]"
                    @click="handleTestEngineConnection(activeModelEngine)"
                  >
                    {{ isDirect(activeModelEngine.provider) ? t("bot.checkEnvBtn") : t("bot.testConnBtn") }}
                  </button>
                </div>

                <!-- CLI Default Execution Boundary -->
                <div v-if="isDirect(activeModelEngine.provider)" class="mf-field">
                  <label>{{ t("bot.opencodeModeLabel") }}</label>
                  <div class="mf-segmented-row">
                    <button
                      type="button"
                      class="mf-seg-btn"
                      :class="{ active: (activeModelEngine.directMode || 'plan') === 'plan' }"
                      @click="handlePatchEngine(activeModelEngine, { directMode: 'plan' })"
                    >
                      {{ t("bot.opencodePlan") }}
                    </button>
                    <button
                      type="button"
                      class="mf-seg-btn"
                      :class="{ active: activeModelEngine.directMode === 'build' }"
                      @click="handlePatchEngine(activeModelEngine, { directMode: 'build' })"
                    >
                      {{ t("bot.opencodeBuild") }}
                    </button>
                  </div>
                  <label
                    v-if="activeModelEngine.directMode !== 'build'"
                    class="mf-checkbox-line"
                    style="margin-top: 6px; font-size: 12px"
                  >
                    <input v-model="engineBuildConfirm[activeModelEngine.id]" type="checkbox" />
                    <span>{{ t("bot.opencodeBuildConfirm") }}</span>
                  </label>
                </div>

                <!-- Local HTTP Base URL (Ollama / LM Studio) -->
                <div v-else class="mf-field">
                  <label>{{ t("bot.baseUrlLabel") }}</label>
                  <input
                    :value="activeModelEngine.baseUrl"
                    type="url"
                    class="mf-input"
                    @change="handlePatchEngine(activeModelEngine, { baseUrl: ($event.target as HTMLInputElement).value })"
                  />
                  <div class="mf-muted" style="font-size: 11.5px">{{ t("bot.localKeylessHint") }}</div>
                </div>

                <!-- Sub-Model Checklist -->
                <div class="mf-field">
                  <div class="mf-settings-row">
                    <label style="margin: 0; font-weight: 600">{{ t("engines.modelChecklistTitle") }}</label>
                    <button
                      type="button"
                      class="mf-mini-btn"
                      :disabled="engineFetchingModels[activeModelEngine.id]"
                      @click="handleRefreshEngineModelList(activeModelEngine)"
                    >
                      {{ engineFetchingModels[activeModelEngine.id] ? t("header.refreshing") : `↻ ${t("bot.fetchModels")}` }}
                    </button>
                  </div>

                  <div
                    v-if="blockedRemovalNotice && blockedRemovalNotice.engineId === activeModelEngine.id"
                    class="mf-danger-confirm-box"
                  >
                    <div style="font-size: 12px; margin-bottom: 6px">
                      {{
                        t("engines.privateProjectsGuardMsg", {
                          name: blockedRemovalNotice.botName,
                          count: blockedRemovalNotice.projectCount,
                        })
                      }}
                    </div>
                    <div style="display: flex; gap: 8px; flex-wrap: wrap">
                      <button
                        type="button"
                        class="mf-mini-btn"
                        @click="
                          store.softDisableModelEntry(blockedRemovalNotice.botId);
                          blockedRemovalNotice = null;
                        "
                      >
                        {{ t("engines.softDisableBtn") }}
                      </button>
                      <button type="button" class="mf-mini-btn" @click="blockedRemovalNotice = null">
                        {{ t("common.cancel") }}
                      </button>
                    </div>
                  </div>

                  <div class="mf-engine-model-checklist">
                    <div
                      v-for="mKey in listCandidateModelKeysForEngine(activeModelEngine, store.bots)"
                      :key="mKey"
                      class="mf-engine-model-row-wrap"
                    >
                      <div class="mf-engine-model-row">
                        <label class="mf-engine-model-check">
                          <input
                            type="checkbox"
                            :checked="Boolean(getEnabledEntryForModel(activeModelEngine, mKey))"
                            @change="
                              handleToggleSubModel(
                                activeModelEngine,
                                mKey,
                                ($event.target as HTMLInputElement).checked,
                              )
                            "
                          />
                          <div class="mf-engine-model-text">
                            <span class="mf-engine-model-id">
                              {{ mKey === CLI_DEFAULT_MODEL_KEY ? t("header.cliDefaultModel") : mKey }}
                            </span>
                            <span
                              v-if="getEnabledEntryForModel(activeModelEngine, mKey)?.api?.handle"
                              class="mf-muted"
                              style="font-size: 11.5px"
                            >
                              · @{{ getEnabledEntryForModel(activeModelEngine, mKey)?.api?.handle }}
                            </span>
                            <span
                              v-if="getEnabledEntryForModel(activeModelEngine, mKey)?.remoteMissing"
                              class="mf-engine-warn-tag"
                            >
                              {{ t("engines.remoteMissingBadge") }}
                            </span>
                          </div>
                        </label>

                        <div
                          v-if="getEnabledEntryForModel(activeModelEngine, mKey)"
                          class="mf-engine-model-actions"
                        >
                          <select
                            class="mf-input mf-engine-effort-select"
                            :title="t('bot.reasoningEffortLabel')"
                            :value="getEnabledEntryForModel(activeModelEngine, mKey)?.api?.reasoningEffort ?? ''"
                            @change="
                              handleChangeSubModelEffort(
                                getEnabledEntryForModel(activeModelEngine, mKey)!,
                                ($event.target as HTMLSelectElement).value,
                              )
                            "
                          >
                            <option value="">{{ t("effort.default") }}</option>
                            <option value="none">{{ t("effort.none") }}</option>
                            <option value="low">{{ t("effort.low") }}</option>
                            <option value="medium">{{ t("effort.medium") }}</option>
                            <option value="high">{{ t("effort.high") }}</option>
                            <option value="xhigh">{{ t("effort.xhigh") }}</option>
                          </select>
                          <button
                            type="button"
                            class="mf-mini-btn"
                            data-testid="engine-model-direct-toggle"
                            :class="{ primary: getEnabledEntryForModel(activeModelEngine, mKey)?.inSidebar !== false }"
                            :title="
                              getEnabledEntryForModel(activeModelEngine, mKey)?.inSidebar !== false
                                ? t('engines.inSidebarOnTitle')
                                : t('engines.inSidebarOffTitle')
                            "
                            @click="
                              store.setModelSidebarVisible(
                                getEnabledEntryForModel(activeModelEngine, mKey)!.id,
                                getEnabledEntryForModel(activeModelEngine, mKey)?.inSidebar === false,
                              )
                            "
                          >
                            {{
                              getEnabledEntryForModel(activeModelEngine, mKey)?.inSidebar !== false
                                ? t("engines.inSidebarOn")
                                : t("engines.inSidebarOff")
                            }}
                          </button>
                          <button
                            type="button"
                            class="mf-mini-btn"
                            :title="t('engines.replaceBtnTitle')"
                            @click="startReplaceFlow(activeModelEngine, getEnabledEntryForModel(activeModelEngine, mKey)!.id)"
                          >
                            🔄 {{ t("engines.replaceBtn") }}
                          </button>
                        </div>
                      </div>

                      <!-- Inline Replace Model Panel -->
                      <div
                        v-if="
                          getEnabledEntryForModel(activeModelEngine, mKey) &&
                          replacingBotId === getEnabledEntryForModel(activeModelEngine, mKey)?.id
                        "
                        class="mf-engine-replace-bar"
                      >
                        <span style="font-size: 12px; font-weight: 600">{{ t("engines.replaceWithLabel") }}</span>
                        <input
                          v-model="replacementModelDraft"
                          type="text"
                          class="mf-input"
                          style="flex: 1; min-width: 160px"
                          :placeholder="t('engines.replacePlaceholder')"
                          @keydown.enter.prevent="
                            confirmReplaceModel(activeModelEngine, getEnabledEntryForModel(activeModelEngine, mKey)!.id)
                          "
                        />
                        <button
                          type="button"
                          class="mf-mini-btn primary"
                          @click="
                            confirmReplaceModel(activeModelEngine, getEnabledEntryForModel(activeModelEngine, mKey)!.id)
                          "
                        >
                          {{ t("engines.confirmReplaceBtn") }}
                        </button>
                        <button type="button" class="mf-mini-btn" @click="replacingBotId = null">
                          {{ t("common.cancel") }}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div class="mf-inline-row" style="margin-top: 8px">
                    <input
                      v-model="engineNewModelInput[activeModelEngine.id]"
                      type="text"
                      class="mf-input"
                      :placeholder="t('engines.addCustomModelPlaceholder')"
                      @keydown.enter.prevent="handleAddCustomModelToEngine(activeModelEngine)"
                    />
                    <button
                      type="button"
                      class="mf-mini-btn"
                      @click="handleAddCustomModelToEngine(activeModelEngine)"
                    >
                      + {{ t("common.add") }}
                    </button>
                  </div>
                </div>

                <div v-if="engineStatusMsg[activeModelEngine.id]" class="mf-ops-hint-box">
                  {{ engineStatusMsg[activeModelEngine.id] }}
                </div>
              </div>
            </div>
          </template>

          <!-- Engines Tab 2: API Providers & Multi-Model Checklist -->
          <template v-else-if="activeTab === 'api'">
            <div class="mf-settings-row">
              <div>
                <h4 class="mf-settings-group-heading">{{ t("engines.apiHeading") }}</h4>
                <div class="mf-muted" style="font-size: 12px; margin-top: 2px">
                  {{ t("engines.apiSubtitle") }}
                </div>
              </div>
              <button type="button" class="mf-mini-btn primary" @click="handleCreateCustomApi">
                + {{ t("engines.addCustomApiBtn") }}
              </button>
            </div>

            <div class="mf-engine-master-detail">
              <div class="mf-engine-provider-list">
                <button
                  v-for="eng in apiTabEngines"
                  :key="eng.id"
                  type="button"
                  class="mf-engine-provider-item"
                  :class="{ active: activeApiEngine?.id === eng.id }"
                  @click="selectedApiEngineId = eng.id"
                >
                  <span class="mf-engine-provider-avatar">{{ eng.avatar }}</span>
                  <div class="mf-engine-provider-meta">
                    <div class="mf-engine-provider-name">{{ eng.name }}</div>
                    <div class="mf-muted mf-engine-provider-sub">
                      {{
                        countEnabledModelsForEngine(eng.id) > 0
                          ? t("engines.enabledCountSub", { count: countEnabledModelsForEngine(eng.id) })
                          : engineHasSavedSecret[eng.id]
                            ? t("engines.keyConfiguredSub")
                            : t("engines.noneEnabledSub")
                      }}
                    </div>
                  </div>
                  <span
                    class="mf-engine-dot"
                    :class="{ on: countEnabledModelsForEngine(eng.id) > 0 }"
                  />
                </button>
              </div>

              <div v-if="activeApiEngine" class="mf-engine-detail-pane">
                <div class="mf-settings-row" style="padding-bottom: 10px; border-bottom: 1px solid var(--border)">
                  <div style="display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0">
                    <span class="mf-engine-hero-avatar">{{ activeApiEngine.avatar }}</span>
                    <div style="flex: 1; min-width: 0">
                      <input
                        v-if="!activeApiEngine.builtin"
                        :value="activeApiEngine.name"
                        type="text"
                        class="mf-input"
                        style="font-weight: 600"
                        @change="handlePatchEngine(activeApiEngine, { name: ($event.target as HTMLInputElement).value })"
                      />
                      <div v-else class="mf-settings-section-title">{{ activeApiEngine.name }}</div>
                      <div class="mf-muted" style="font-size: 12px; overflow: hidden; text-overflow: ellipsis">
                        {{ activeApiEngine.baseUrl }}
                      </div>
                    </div>
                  </div>
                  <div style="display: flex; gap: 6px; align-items: center">
                    <button
                      type="button"
                      class="mf-mini-btn"
                      :disabled="engineBusy[activeApiEngine.id]"
                      @click="handleTestEngineConnection(activeApiEngine)"
                    >
                      {{ t("bot.testConnBtn") }}
                    </button>
                    <button
                      v-if="!activeApiEngine.builtin"
                      type="button"
                      class="mf-mini-btn danger"
                      @click="handleDeleteCustomApi(activeApiEngine)"
                    >
                      {{ t("common.delete") }}
                    </button>
                  </div>
                </div>

                <!-- Credentials & Endpoint -->
                <div class="mf-field-grid">
                  <div class="mf-field">
                    <label>{{ t("bot.authMode") }}</label>
                    <select
                      :value="activeApiEngine.authMode || 'stored'"
                      class="mf-input"
                      @change="
                        handlePatchEngine(activeApiEngine, {
                          authMode: ($event.target as HTMLSelectElement).value as 'stored' | 'env',
                        })
                      "
                    >
                      <option value="stored">{{ t("bot.authStored") }}</option>
                      <option value="env">{{ t("bot.authEnv") }}</option>
                    </select>
                  </div>
                  <div class="mf-field">
                    <label>{{ t("bot.baseUrlLabel") }}</label>
                    <input
                      :value="activeApiEngine.baseUrl"
                      type="url"
                      class="mf-input"
                      placeholder="https://api.example.com/v1"
                      @change="handlePatchEngine(activeApiEngine, { baseUrl: ($event.target as HTMLInputElement).value })"
                    />
                  </div>
                </div>

                <div
                  v-if="findBuiltinEnginePreset(activeApiEngine.id)?.altBaseUrls"
                  class="mf-quick-url-pills"
                >
                  <span class="mf-muted">{{ t("bot.quickEndpointLabel") }}</span>
                  <button
                    v-for="alt in findBuiltinEnginePreset(activeApiEngine.id)?.altBaseUrls"
                    :key="alt.url"
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: (activeApiEngine.baseUrl || '').trim() === alt.url }"
                    @click="handlePatchEngine(activeApiEngine, { baseUrl: alt.url })"
                  >
                    {{ alt.label }}
                  </button>
                </div>

                <label
                  v-if="
                    activeApiEngine.authMode !== 'env' &&
                    engineHasSavedSecret[activeApiEngine.id] &&
                    (activeApiEngine.baseUrl || '').trim() !== (engineInitialBaseUrl[activeApiEngine.id] ?? '')
                  "
                  class="mf-checkbox-line"
                  style="font-size: 12px"
                >
                  <input v-model="engineBaseUrlConfirm[activeApiEngine.id]" type="checkbox" />
                  <span>{{ t("bot.baseUrlChanged") }}</span>
                </label>

                <div v-if="(activeApiEngine.authMode || 'stored') === 'stored'" class="mf-field">
                  <div class="mf-settings-row">
                    <label style="margin: 0">
                      {{ t("bot.apiKeyLabel") }}
                      <span
                        v-if="engineHasSavedSecret[activeApiEngine.id]"
                        style="color: var(--success, #10b981); font-weight: 600; margin-left: 6px"
                      >
                        {{ t("bot.secretSaved") }}
                      </span>
                    </label>
                    <button
                      v-if="engineHasSavedSecret[activeApiEngine.id]"
                      type="button"
                      class="mf-mini-btn"
                      @click="handleClearEngineSecret(activeApiEngine)"
                    >
                      {{ t("bot.clearSecret") }}
                    </button>
                  </div>
                  <div class="mf-inline-row">
                    <input
                      v-model="engineSecretDraft"
                      type="password"
                      autocomplete="off"
                      class="mf-input"
                      :placeholder="
                        engineHasSavedSecret[activeApiEngine.id]
                          ? t('bot.secretPlaceholderEdit')
                          : t('bot.secretPlaceholderNew')
                      "
                      @keydown.enter.prevent="handleSaveEngineSecret(activeApiEngine)"
                    />
                    <button
                      type="button"
                      class="mf-mini-btn primary"
                      :disabled="!engineSecretDraft.trim() || engineBusy[activeApiEngine.id]"
                      @click="handleSaveEngineSecret(activeApiEngine)"
                    >
                      {{ t("common.save") }}
                    </button>
                  </div>
                  <div class="mf-muted" style="font-size: 11.5px">{{ t("bot.apiStorageHint") }}</div>
                </div>

                <div v-else class="mf-field">
                  <label>{{ t("bot.keyEnvLabel") }}</label>
                  <input
                    :value="activeApiEngine.keyEnv"
                    type="text"
                    class="mf-input"
                    placeholder="OPENAI_API_KEY"
                    @change="handlePatchEngine(activeApiEngine, { keyEnv: ($event.target as HTMLInputElement).value })"
                  />
                </div>

                <!-- API Sub-Model Checklist -->
                <div class="mf-field">
                  <div class="mf-settings-row">
                    <label style="margin: 0; font-weight: 600">{{ t("engines.modelChecklistTitle") }}</label>
                    <button
                      type="button"
                      class="mf-mini-btn"
                      :disabled="engineFetchingModels[activeApiEngine.id]"
                      @click="handleRefreshEngineModelList(activeApiEngine)"
                    >
                      {{ engineFetchingModels[activeApiEngine.id] ? t("header.refreshing") : `↻ ${t("bot.fetchModels")}` }}
                    </button>
                  </div>

                  <div
                    v-if="blockedRemovalNotice && blockedRemovalNotice.engineId === activeApiEngine.id"
                    class="mf-danger-confirm-box"
                  >
                    <div style="font-size: 12px; margin-bottom: 6px">
                      {{
                        t("engines.privateProjectsGuardMsg", {
                          name: blockedRemovalNotice.botName,
                          count: blockedRemovalNotice.projectCount,
                        })
                      }}
                    </div>
                    <div style="display: flex; gap: 8px; flex-wrap: wrap">
                      <button
                        type="button"
                        class="mf-mini-btn"
                        @click="
                          store.softDisableModelEntry(blockedRemovalNotice.botId);
                          blockedRemovalNotice = null;
                        "
                      >
                        {{ t("engines.softDisableBtn") }}
                      </button>
                      <button type="button" class="mf-mini-btn" @click="blockedRemovalNotice = null">
                        {{ t("common.cancel") }}
                      </button>
                    </div>
                  </div>

                  <div class="mf-engine-model-checklist">
                    <div
                      v-for="mKey in listCandidateModelKeysForEngine(activeApiEngine, store.bots)"
                      :key="mKey"
                      class="mf-engine-model-row-wrap"
                    >
                      <div class="mf-engine-model-row">
                        <label class="mf-engine-model-check">
                          <input
                            type="checkbox"
                            :checked="Boolean(getEnabledEntryForModel(activeApiEngine, mKey))"
                            @change="
                              handleToggleSubModel(
                                activeApiEngine,
                                mKey,
                                ($event.target as HTMLInputElement).checked,
                              )
                            "
                          />
                          <div class="mf-engine-model-text">
                            <span class="mf-engine-model-id">{{ mKey }}</span>
                            <span
                              v-if="getEnabledEntryForModel(activeApiEngine, mKey)?.api?.handle"
                              class="mf-muted"
                              style="font-size: 11.5px"
                            >
                              · @{{ getEnabledEntryForModel(activeApiEngine, mKey)?.api?.handle }}
                            </span>
                            <span
                              v-if="getEnabledEntryForModel(activeApiEngine, mKey)?.remoteMissing"
                              class="mf-engine-warn-tag"
                            >
                              {{ t("engines.remoteMissingBadge") }}
                            </span>
                          </div>
                        </label>

                        <div
                          v-if="getEnabledEntryForModel(activeApiEngine, mKey)"
                          class="mf-engine-model-actions"
                        >
                          <select
                            class="mf-input mf-engine-effort-select"
                            :title="t('bot.reasoningEffortLabel')"
                            :value="getEnabledEntryForModel(activeApiEngine, mKey)?.api?.reasoningEffort ?? ''"
                            @change="
                              handleChangeSubModelEffort(
                                getEnabledEntryForModel(activeApiEngine, mKey)!,
                                ($event.target as HTMLSelectElement).value,
                              )
                            "
                          >
                            <option value="">{{ t("effort.default") }}</option>
                            <option value="none">{{ t("effort.none") }}</option>
                            <option value="low">{{ t("effort.low") }}</option>
                            <option value="medium">{{ t("effort.medium") }}</option>
                            <option value="high">{{ t("effort.high") }}</option>
                            <option value="xhigh">{{ t("effort.xhigh") }}</option>
                          </select>
                          <button
                            type="button"
                            class="mf-mini-btn"
                            data-testid="engine-api-direct-toggle"
                            :class="{ primary: getEnabledEntryForModel(activeApiEngine, mKey)?.inSidebar !== false }"
                            :title="
                              getEnabledEntryForModel(activeApiEngine, mKey)?.inSidebar !== false
                                ? t('engines.inSidebarOnTitle')
                                : t('engines.inSidebarOffTitle')
                            "
                            @click="
                              store.setModelSidebarVisible(
                                getEnabledEntryForModel(activeApiEngine, mKey)!.id,
                                getEnabledEntryForModel(activeApiEngine, mKey)?.inSidebar === false,
                              )
                            "
                          >
                            {{
                              getEnabledEntryForModel(activeApiEngine, mKey)?.inSidebar !== false
                                ? t("engines.inSidebarOn")
                                : t("engines.inSidebarOff")
                            }}
                          </button>
                          <button
                            type="button"
                            class="mf-mini-btn"
                            :title="t('engines.replaceBtnTitle')"
                            @click="startReplaceFlow(activeApiEngine, getEnabledEntryForModel(activeApiEngine, mKey)!.id)"
                          >
                            🔄 {{ t("engines.replaceBtn") }}
                          </button>
                        </div>
                      </div>

                      <div
                        v-if="
                          getEnabledEntryForModel(activeApiEngine, mKey) &&
                          replacingBotId === getEnabledEntryForModel(activeApiEngine, mKey)?.id
                        "
                        class="mf-engine-replace-bar"
                      >
                        <span style="font-size: 12px; font-weight: 600">{{ t("engines.replaceWithLabel") }}</span>
                        <input
                          v-model="replacementModelDraft"
                          type="text"
                          class="mf-input"
                          style="flex: 1; min-width: 160px"
                          :placeholder="t('engines.replacePlaceholder')"
                          @keydown.enter.prevent="
                            confirmReplaceModel(activeApiEngine, getEnabledEntryForModel(activeApiEngine, mKey)!.id)
                          "
                        />
                        <button
                          type="button"
                          class="mf-mini-btn primary"
                          @click="
                            confirmReplaceModel(activeApiEngine, getEnabledEntryForModel(activeApiEngine, mKey)!.id)
                          "
                        >
                          {{ t("engines.confirmReplaceBtn") }}
                        </button>
                        <button type="button" class="mf-mini-btn" @click="replacingBotId = null">
                          {{ t("common.cancel") }}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div class="mf-inline-row" style="margin-top: 8px">
                    <input
                      v-model="engineNewModelInput[activeApiEngine.id]"
                      type="text"
                      class="mf-input"
                      :placeholder="t('engines.addCustomModelPlaceholder')"
                      @keydown.enter.prevent="handleAddCustomModelToEngine(activeApiEngine)"
                    />
                    <button
                      type="button"
                      class="mf-mini-btn"
                      @click="handleAddCustomModelToEngine(activeApiEngine)"
                    >
                      + {{ t("common.add") }}
                    </button>
                  </div>
                </div>

                <div v-if="engineStatusMsg[activeApiEngine.id]" class="mf-ops-hint-box">
                  {{ engineStatusMsg[activeApiEngine.id] }}
                </div>
              </div>
            </div>
          </template>

          <!-- 9. About / Version -->
          <template v-else-if="activeTab === 'about'">
            <section class="mf-settings-section">
              <div class="mf-about-version-row">
                <div>
                  <div class="mf-settings-section-title">
                    {{ t("settings.aboutVersionLabel") }}
                    <span class="mf-about-version-pill">v{{ store.appVersion }}</span>
                  </div>
                  <div class="mf-muted" style="margin-top: 4px">
                    {{ t("settings.aboutVersionDesc") }}
                  </div>
                </div>
                <div class="mf-settings-actions-inline">
                  <button
                    type="button"
                    class="mf-btn primary"
                    data-testid="settings-check-update-btn"
                    :disabled="store.checkingAppUpdate"
                    @click="void handleManualUpdateCheck()"
                  >
                    {{
                      store.checkingAppUpdate
                        ? t("sidebar.checkingUpdate")
                        : store.appUpdateLastStatus === "latest"
                          ? t("settings.updateLatest")
                          : t("settings.checkUpdateBtn")
                    }}
                  </button>
                </div>
              </div>

              <div class="mf-settings-row mf-settings-row-sub">
                <div>
                  <div>{{ t("settings.aboutAutoCheckLabel") }}</div>
                  <div class="mf-muted">
                    {{
                      store.autoCheckUpdates
                        ? t("settings.updatesAutoDesc", { ver: store.appVersion })
                        : t("settings.updatesManualDesc", { ver: store.appVersion })
                    }}
                  </div>
                </div>
                <button
                  type="button"
                  class="mf-btn"
                  :class="{ primary: store.autoCheckUpdates }"
                  @click="store.toggleAutoCheckUpdates()"
                >
                  {{ store.autoCheckUpdates ? t("settings.autoUpdatesOn") : t("settings.autoUpdatesOff") }}
                </button>
              </div>
            </section>
          </template>
        </div>
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button type="button" class="mf-btn primary" @click="closeSettingsModal">{{ t("common.close") }}</button>
      </div>

      <div
        class="mf-modal-resize-right"
        :title="t('settings.resizeHint')"
        @mousedown="startModalResize('right', $event)"
        @dblclick="resetModalSize"
      />
      <div
        class="mf-modal-resize-bottom"
        :title="t('settings.resizeHint')"
        @mousedown="startModalResize('bottom', $event)"
        @dblclick="resetModalSize"
      />
      <div
        class="mf-modal-resize-corner"
        :title="t('settings.resizeHint')"
        @mousedown="startModalResize('corner', $event)"
        @dblclick="resetModalSize"
      />
    </div>
  </div>
</template>
