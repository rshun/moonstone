<script setup lang="ts">
import { diagnostic, sourceLabel } from "@/i18n/messages";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n, type I18nKey } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type {
  CloudSyncCandidate,
  ColorPalette,
  DetectedExtensionPathItem,
  McpServerSummary,
  McpSourceEntry,
  ThemeMode,
  UsageLedgerSummary,
  UsageTotals,
} from "@/types/workbench";
import { THEME_PALETTES } from "@/utils/icons";
import {
  detectCloudSyncDirsNative,
  getUsageLedgerSummaryNative,
  pickLocalDirectory,
  pickMcpConfigFileNative,
} from "@/utils/nativeBridge";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: "close"): void }>();

const store = useWorkbenchStore();
const { t } = useI18n();
const PALETTE_I18N: Record<ColorPalette, { nameKey: I18nKey; descKey: I18nKey }> = {
  ocean: { nameKey: "palette.ocean.name", descKey: "palette.ocean.desc" },
  emerald: { nameKey: "palette.emerald.name", descKey: "palette.emerald.desc" },
  amber: { nameKey: "palette.amber.name", descKey: "palette.amber.desc" },
  rose: { nameKey: "palette.rose.name", descKey: "palette.rose.desc" },
  violet: { nameKey: "palette.violet.name", descKey: "palette.violet.desc" },
  graphite: { nameKey: "palette.graphite.name", descKey: "palette.graphite.desc" },
};

const activeTab = ref<"general" | "skills" | "mcp" | "usage" | "sync">("general");
const newSkillsDirInput = ref("");
const skillSearch = ref("");
const customMcpPathInput = ref("");
const customMcpLabelInput = ref("");
const customMcpFormat = ref<"auto" | "json" | "toml">("auto");
const probingServer = reactive<Record<string, boolean>>({});
const expandedMcpTools = reactive<Record<string, boolean>>({});
const zoomPercentDraft = ref<string>("100");
const fontSizeDraft = ref<string>("14");
const shortcutDraft = ref<string>("");

watch(
  () => [props.open, store.globalShortcut] as const,
  ([isOpen, curShortcut]) => {
    if (isOpen) {
      shortcutDraft.value = curShortcut || "";
    }
  },
  { immediate: true },
);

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
const syncCandidates = ref<CloudSyncCandidate[]>([]);
const detectingCloudDirs = ref(false);
const syncPassphraseDraft = ref("");
const syncActionNotice = ref("");

watch(
  () => [props.open, activeTab.value] as const,
  ([isOpen, tab]) => {
    if (!isOpen || tab !== "sync") return;
    syncDirDraft.value = store.syncConfig.syncDir || "";
    syncDevRootsDraft.value = (store.syncConfig.devRoots || []).join("\n");
    syncActionNotice.value = "";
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

async function saveSyncFolderAndRoots(): Promise<void> {
  if (store.syncStatus === "syncing") return;
  const roots = syncDevRootsDraft.value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  await store.configureSync({ syncDir: syncDirDraft.value.trim(), devRoots: roots });
  syncDirDraft.value = store.syncConfig.syncDir;
  syncActionNotice.value = t("sync.noticeSavedConfig");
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
    usageError.value = err instanceof Error ? err.message : typeof err === "string" ? err : t("settings.msg.usageReadFailed");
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
      zoomPercentDraft.value = String(Math.round(store.effectiveUiZoom * 100));
      fontSizeDraft.value = String(store.messageFontSize);
      void store.refreshExtensions(store.activeProject?.workDir);
      if (activeTab.value === "usage") {
        void refreshUsageSummary();
      }
    }
  },
);

watch(activeTab, (tab) => {
  if (tab === "usage" && props.open) {
    void refreshUsageSummary();
  }
});

watch(
  () => store.effectiveUiZoom,
  (zoom) => {
    zoomPercentDraft.value = String(Math.round(zoom * 100));
  },
);

watch(
  () => store.messageFontSize,
  (px) => {
    fontSizeDraft.value = String(px);
  },
);

async function commitZoomInput(): Promise<void> {
  const parsed = Number(zoomPercentDraft.value.trim());
  if (!Number.isFinite(parsed)) {
    zoomPercentDraft.value = String(Math.round(store.effectiveUiZoom * 100));
    return;
  }
  await store.setManualUiZoomPercent(parsed);
  zoomPercentDraft.value = String(Math.round(store.effectiveUiZoom * 100));
}

async function commitFontSizeInput(): Promise<void> {
  const parsed = Number(fontSizeDraft.value.trim());
  if (!Number.isFinite(parsed)) {
    fontSizeDraft.value = String(store.messageFontSize);
    return;
  }
  await store.setMessageFontSize(parsed);
  fontSizeDraft.value = String(store.messageFontSize);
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
  field: "autoInjectSkillIndex" | "includeProjectSkills" | "enableApiMcpTools",
): Promise<void> {
  await store.saveExtensionsConfig({
    ...store.extensionsConfig,
    [field]: !store.extensionsConfig[field],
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
      existing.enabled ? t("settings.msg.mcpSourcePaused", { label: sourceLabel(existing.label) }) : t("settings.msg.mcpSourceEnabled", { label: sourceLabel(existing.label) }),
    );
    return;
  }
  const cleanLabel = item.label.replace(/\s*MCP$/, "").trim() || item.label;
  await store.upsertMcpSource({
    id: item.sourceId || "custom",
    label: cleanLabel,
    path: item.path,
    format: item.format || "auto",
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
      next.push({
        id: item.sourceId || "custom",
        label: item.label.replace(/\s*MCP$/, "").trim() || item.label,
        path: item.path,
        format: item.format || "auto",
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
  const label = customMcpLabelInput.value.trim() || t("settings.msg.mcpCustomLabel", { name: baseName });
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
      store.showToast(
        t("settings.msg.mcpProbeOk", { source: sourceLabel(srv.sourceLabel), name: srv.name, count: res.tools.length, latency: res.latencyMs }),
      );
    } else {
      store.showToast(t("settings.msg.mcpProbeFailed", { name: srv.name, error: res.error || t("settings.msg.connectionError") }), 4500);
    }
  } catch (err) {
    store.showToast(err instanceof Error ? err.message : String(err), 4500);
  } finally {
    probingServer[srv.key] = false;
  }
}

function handleKeydown(ev: KeyboardEvent): void {
  if (props.open && ev.key === "Escape") {
    emit("close");
  }
}

onMounted(() => {
  document.addEventListener("keydown", handleKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", handleKeydown);
});
</script>

<template>
  <div v-if="open" class="mf-modal-backdrop" @click.self="emit('close')">
    <div class="mf-modal mf-settings-modal">
      <div class="mf-modal-header">
        <h3>⚙️ {{ t("settings.title") }}</h3>
        <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
      </div>

      <div class="mf-settings-tabs" role="tablist" :aria-label="t('settings.title')">
        <button
          type="button"
          class="mf-settings-tab"
          :class="{ active: activeTab === 'general' }"
          @click="activeTab = 'general'"
        >
          {{ t("settings.tabGeneral") }}
        </button>
        <button
          type="button"
          class="mf-settings-tab"
          :class="{ active: activeTab === 'skills' }"
          @click="activeTab = 'skills'"
        >
          {{ t("settings.tabSkills", { count: store.skills.filter((s) => s.enabled).length }) }}
        </button>
        <button
          type="button"
          class="mf-settings-tab"
          :class="{ active: activeTab === 'mcp' }"
          @click="activeTab = 'mcp'"
        >
          {{ t("settings.tabMcp", { count: store.mcpServers.filter((s) => s.enabled && !s.configError).length }) }}
        </button>
        <button
          type="button"
          class="mf-settings-tab"
          :class="{ active: activeTab === 'usage' }"
          @click="activeTab = 'usage'"
        >
          {{ t("settings.tabUsage") }}
        </button>
        <button
          type="button"
          class="mf-settings-tab"
          :class="{ active: activeTab === 'sync' }"
          @click="activeTab = 'sync'"
        >
          {{ t("settings.tabSync") }}
        </button>
      </div>

      <div v-if="activeTab === 'general'" class="mf-modal-body mf-settings-body">
        <!-- 0. Language (FR-I18N-01) -->
        <section class="mf-settings-section">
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
        </section>

        <!-- 1. Light / Dark / System -->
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
        </section>

        <!-- 2. Theme Color Palette -->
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

        <!-- 3. Font Size & UI Zoom -->
        <section class="mf-settings-section">
          <div class="mf-settings-row">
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
                  step="5"
                  class="mf-zoom-number-input"
                  :aria-label="t('settings.zoom')"
                  @keydown.enter.prevent="commitZoomInput"
                  @blur="commitZoomInput"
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
                  :aria-label="t('settings.fontSize')"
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
        </section>

        <!-- 4. Desktop Push Notifications -->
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

        <!-- 5. App Updates -->
        <section class="mf-settings-section">
          <div class="mf-settings-row">
            <div>
              <div class="mf-settings-section-title">{{ t("settings.updatesTitle") }}</div>
              <div class="mf-muted">
                {{
                  store.autoCheckUpdates
                    ? t("settings.updatesAutoDesc", { ver: store.appVersion })
                    : t("settings.updatesManualDesc", { ver: store.appVersion })
                }}
              </div>
            </div>
            <div class="mf-settings-actions-inline">
              <button
                type="button"
                class="mf-btn"
                :class="{ primary: store.autoCheckUpdates }"
                @click="store.toggleAutoCheckUpdates()"
              >
                {{ store.autoCheckUpdates ? t("settings.autoUpdatesOn") : t("settings.autoUpdatesOff") }}
              </button>
              <button
                v-if="store.appUpdateInfo?.update_available"
                type="button"
                class="mf-btn primary"
                @click="
                  emit('close');
                  store.openAppUpdateModal();
                "
              >
                {{ t("settings.updateNow", { ver: store.appUpdateInfo.latest_version }) }}
              </button>
              <button
                v-else
                type="button"
                class="mf-btn"
                :disabled="store.checkingAppUpdate"
                @click="store.checkAppUpdate({ silent: false })"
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
        </section>

        <!-- 6. Desktop Tray & Global Shortcut (FR-DESK-01) -->
        <section class="mf-settings-section">
          <div class="mf-settings-section-title">{{ t("settings.trayTitle") }}</div>

          <div class="mf-settings-row">
            <div>
              <div>{{ t("settings.closeToTray") }}</div>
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

          <div class="mf-settings-row mf-shortcut-row">
            <div>
              <div>{{ t("settings.globalShortcut") }}</div>
              <div class="mf-muted">{{ t("settings.globalShortcutDesc") }}</div>
            </div>
            <div class="mf-shortcut-controls">
              <div class="mf-settings-actions-inline">
                <input
                  v-model="shortcutDraft"
                  type="text"
                  class="mf-input mf-shortcut-input"
                  :placeholder="t('settings.globalShortcutPlaceholder')"
                  @keydown.enter.prevent="void store.setGlobalShortcut(shortcutDraft)"
                />
                <button
                  type="button"
                  class="mf-btn primary"
                  @click="void store.setGlobalShortcut(shortcutDraft)"
                >
                  {{ t("settings.globalShortcutApply") }}
                </button>
                <button
                  v-if="store.globalShortcut || shortcutDraft"
                  type="button"
                  class="mf-btn"
                  @click="
                    shortcutDraft = '';
                    void store.setGlobalShortcut('');
                  "
                >
                  {{ t("settings.globalShortcutClear") }}
                </button>
              </div>
              <div class="mf-shortcut-presets">
                <button
                  v-for="preset in ['Ctrl+Shift+M', 'Alt+Space', 'Ctrl+Alt+M']"
                  :key="preset"
                  type="button"
                  class="mf-mini-btn"
                  :class="{ primary: store.globalShortcut === preset }"
                  @click="
                    shortcutDraft = preset;
                    void store.setGlobalShortcut(preset);
                  "
                >
                  {{ preset }}
                </button>
              </div>
              <div v-if="store.globalShortcutError" class="mf-error-text">
                {{ diagnostic(store.globalShortcutError) }}
              </div>
            </div>
          </div>
        </section>
      </div>

      <!-- Tab 2: Skills -->
      <div v-else-if="activeTab === 'skills'" class="mf-modal-body mf-settings-body">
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
      </div>

      <!-- Tab 3: MCP -->
      <div v-else-if="activeTab === 'mcp'" class="mf-modal-body mf-settings-body">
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
      </div>

      <!-- Tab 4: Usage Ledger Analytics (FR-OBS-01) -->
      <div v-else-if="activeTab === 'usage'" class="mf-modal-body mf-settings-body">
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
      </div>

      <!-- 5. Cloud Sync Tab (FR-SYNC-01) -->
      <div v-else-if="activeTab === 'sync'" class="mf-modal-body mf-settings-body">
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
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button type="button" class="mf-btn primary" @click="emit('close')">{{ t("common.close") }}</button>
      </div>
    </div>
  </div>
</template>
