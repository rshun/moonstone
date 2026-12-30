<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import { displayBotModeLabel } from "@/services/apiChat";
import {
  dedupeProjectName,
  extractRepoHint,
  parseTransferBundle,
  type ParsedProjectImport,
} from "@/services/transfer";
import type { BotConfig, DiscoveredAiProject } from "@/types/workbench";
import { isTauriRuntime, pickAndReadJsonDocument, pickLocalDirectory } from "@/utils/nativeBridge";

const props = defineProps<{ open: boolean; initialTab?: "scan" | "bundle" }>();
const emit = defineEmits<{
  (e: "close"): void;
  (e: "switch-to-new"): void;
}>();

const store = useWorkbenchStore();
const { t, locale, displayGroupName } = useI18n();

const privateCandidateBots = computed<BotConfig[]>(() => {
  const base = store.sidebarBots.length > 0 ? [...store.sidebarBots] : [...store.enabledModels];
  if (store.projectScope.startsWith("dm:")) {
    const curId = store.projectScope.slice(3);
    const curBot = store.bots.find((b) => b.id === curId);
    if (curBot && !base.some((b) => b.id === curBot.id)) {
      base.unshift(curBot);
    }
  }
  return base;
});

async function handlePrivateBotChange(botId: string): Promise<void> {
  if (!botId) return;
  const target = store.bots.find((b) => b.id === botId);
  if (target && target.inSidebar === false) {
    await store.setModelSidebarVisible(botId, true);
  }
  await store.selectDM(botId);
  selectedPaths.value = new Set(
    Array.from(selectedPaths.value).filter((k) => !existingDirSet.value.has(k)),
  );
  if (parsedBundle.value) {
    const conflict = store.scopedProjects.some(
      (p) => p.name.trim().toLowerCase() === parsedBundle.value!.project.name.trim().toLowerCase(),
    );
    nameMode.value = conflict ? "auto_rename" : "custom";
    customProjectName.value = conflict
      ? dedupeProjectName(parsedBundle.value.project.name, existingProjectNames.value)
      : parsedBundle.value.project.name;
  }
}

const modalTab = ref<"scan" | "bundle">("scan");
const loading = ref(false);
const importing = ref(false);
const filterQuery = ref("");
const extraScanDir = ref("");
const allowWrite = ref(true);
const discovered = ref<DiscoveredAiProject[]>([]);
const selectedPaths = ref<Set<string>>(new Set());

// Project JSON bundle import state
const bundleFilePath = ref("");
const bundleError = ref("");
const parsedBundle = ref<ParsedProjectImport | null>(null);
const nameMode = ref<"auto_rename" | "custom">("auto_rename");
const customProjectName = ref("");
const bundleWorkDir = ref("");
const bundleAllowWrite = ref(true);
const matchingRepoDir = ref(false);

function normalizeDir(dir: string): string {
  return dir.trim().replace(/[\\/]+$/, "").toLowerCase();
}

const existingDirSet = computed(() => {
  return new Set(
    store.scopedProjects
      .map((p) => normalizeDir(p.workDir))
      .filter((k) => k.length > 0),
  );
});

function isAlreadyImported(item: DiscoveredAiProject): boolean {
  return existingDirSet.value.has(normalizeDir(item.work_dir));
}

const filteredItems = computed(() => {
  const q = filterQuery.value.trim().toLowerCase();
  if (!q) return discovered.value;
  return discovered.value.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      item.work_dir.toLowerCase().includes(q) ||
      item.sources.some((s) => s.toLowerCase().includes(q)) ||
      item.stack_tags.some((t) => t.toLowerCase().includes(q)),
  );
});

const selectableFilteredItems = computed(() =>
  filteredItems.value.filter((item) => !isAlreadyImported(item)),
);

const selectedCount = computed(() => selectedPaths.value.size);

const existingProjectNames = computed(() => store.scopedProjects.map((p) => p.name));

const hasBundleNameConflict = computed(() => {
  if (!parsedBundle.value) return false;
  const target = parsedBundle.value.project.name.trim().toLowerCase();
  return existingProjectNames.value.some((n) => n.trim().toLowerCase() === target);
});

const autoRenamedProjectName = computed(() => {
  if (!parsedBundle.value) return "";
  return dedupeProjectName(parsedBundle.value.project.name, existingProjectNames.value);
});

const resolvedBundleProjectName = computed(() => {
  if (!parsedBundle.value) return "";
  if (hasBundleNameConflict.value && nameMode.value === "auto_rename") {
    return autoRenamedProjectName.value;
  }
  return customProjectName.value.trim() || autoRenamedProjectName.value;
});

const bundleTotalMessages = computed(() => {
  if (!parsedBundle.value) return 0;
  return parsedBundle.value.topics.reduce((sum, t) => sum + t.messages.length, 0);
});

async function runScan(customDir?: string): Promise<void> {
  loading.value = true;
  try {
    const list = await store.scanLocalAiProjects(customDir ?? (extraScanDir.value || undefined));
    discovered.value = list;
    // Keep only valid unimported selections
    const nextSel = new Set<string>();
    for (const item of list) {
      const key = normalizeDir(item.work_dir);
      if (selectedPaths.value.has(key) && !existingDirSet.value.has(key)) {
        nextSel.add(key);
      }
    }
    selectedPaths.value = nextSel;
  } catch (err) {
    store.showToast(t("importModal.msg.scanFailed", { error: err instanceof Error ? err.message : t("importModal.msg.readError") }));
  } finally {
    loading.value = false;
  }
}

async function pickWorkspaceParent(): Promise<void> {
  const dir = await pickLocalDirectory();
  if (!dir) return;
  extraScanDir.value = dir;
  await runScan(dir);
}

function toggleSelect(item: DiscoveredAiProject): void {
  if (isAlreadyImported(item)) return;
  const key = normalizeDir(item.work_dir);
  const next = new Set(selectedPaths.value);
  if (next.has(key)) {
    next.delete(key);
  } else {
    next.add(key);
  }
  selectedPaths.value = next;
}

function selectAllAvailable(): void {
  const next = new Set(selectedPaths.value);
  for (const item of selectableFilteredItems.value) {
    next.add(normalizeDir(item.work_dir));
  }
  selectedPaths.value = next;
}

function clearSelection(): void {
  selectedPaths.value = new Set();
}

async function pickBundleFile(): Promise<void> {
  bundleError.value = "";
  try {
    const picked = await pickAndReadJsonDocument(t("importModal.msg.pickBundleTitle"));
    if (!picked) return;
    bundleFilePath.value = picked.path;
    const parsed = parseTransferBundle(picked.content);
    if (parsed.kind !== "project") {
      parsedBundle.value = null;
      bundleError.value =
        t("importModal.msg.topicBundleHint");
      return;
    }
    parsedBundle.value = parsed;
    const conflict = store.scopedProjects.some(
      (p) => p.name.trim().toLowerCase() === parsed.project.name.trim().toLowerCase(),
    );
    nameMode.value = conflict ? "auto_rename" : "custom";
    customProjectName.value = conflict
      ? dedupeProjectName(parsed.project.name, existingProjectNames.value)
      : parsed.project.name;
    bundleWorkDir.value = "";
    bundleAllowWrite.value = true;
  } catch (err) {
    parsedBundle.value = null;
    bundleError.value = err instanceof Error ? err.message : t("importModal.msg.parseFailed");
  }
}

async function pickBundleWorkDir(): Promise<void> {
  const dir = await pickLocalDirectory();
  if (dir) {
    bundleWorkDir.value = dir;
  }
}

async function autoMatchRepoDir(): Promise<void> {
  const hint = parsedBundle.value?.project.repoHint?.trim().toLowerCase();
  if (!hint || matchingRepoDir.value) return;
  matchingRepoDir.value = true;
  try {
    const list =
      discovered.value.length > 0
        ? discovered.value
        : await store.scanLocalAiProjects(extraScanDir.value || undefined);
    if (discovered.value.length === 0) {
      discovered.value = list;
    }
    const matched = list.find((item) => extractRepoHint(item.work_dir).toLowerCase() === hint);
    if (matched) {
      bundleWorkDir.value = matched.work_dir;
      store.showToast(t("importModal.msg.autoMatchedDir", { dir: matched.work_dir }));
    } else {
      store.showToast(t("importModal.msg.autoMatchMiss", { repo: parsedBundle.value?.project.repoHint || "" }));
    }
  } finally {
    matchingRepoDir.value = false;
  }
}

async function handleImport(): Promise<void> {
  if (importing.value) return;
  if (modalTab.value === "bundle") {
    if (!parsedBundle.value) return;
    importing.value = true;
    try {
      await store.importProjectBundle(parsedBundle.value, {
        scope: store.projectScope,
        projectName: resolvedBundleProjectName.value,
        workDir: bundleWorkDir.value,
        allowWrite: bundleAllowWrite.value,
      });
      emit("close");
    } finally {
      importing.value = false;
    }
    return;
  }
  if (selectedPaths.value.size === 0) return;
  importing.value = true;
  try {
    const chosen = discovered.value.filter((item) =>
      selectedPaths.value.has(normalizeDir(item.work_dir)),
    );
    await store.importDiscoveredAiProjects(chosen, allowWrite.value);
    emit("close");
  } finally {
    importing.value = false;
  }
}

function switchTab(tab: "scan" | "bundle"): void {
  modalTab.value = tab;
  if (tab === "scan" && discovered.value.length === 0 && !loading.value) {
    void runScan();
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      modalTab.value = props.initialTab || "scan";
      filterQuery.value = "";
      selectedPaths.value = new Set();
      bundleFilePath.value = "";
      bundleError.value = "";
      parsedBundle.value = null;
      customProjectName.value = "";
      bundleWorkDir.value = "";
      bundleAllowWrite.value = true;
      if (modalTab.value === "scan") {
        void runScan();
      }
    }
  },
  { immediate: true },
);
</script>

<template>
  <div v-if="open" class="mf-modal-backdrop" @click.self="emit('close')">
    <div class="mf-modal mf-modal-ops">
      <div class="mf-modal-header">
        <div>
          <h3>{{ t("importModal.title", { scope: store.isPrivate ? (store.activeBot?.name || "AI") : displayGroupName(store.group) }) }}</h3>
          <div class="mf-ops-subtitle">{{ t("importModal.subtitle") }}</div>
        </div>
        <div style="display: inline-flex; align-items: center; gap: 8px">
          <button
            type="button"
            class="mf-mini-btn"
            data-testid="import-modal-switch-new-btn"
            @click="emit('switch-to-new')"
          >
            {{ t("importModal.switchToNewBtn") }}
          </button>
          <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
        </div>
      </div>

      <div
        v-if="store.isPrivate && privateCandidateBots.length > 0"
        class="mf-modal-private-bot-inline"
      >
        <label for="import-private-bot-select" style="font-size: 12px; font-weight: 650">
          {{ t("importModal.privateBotLabel") }}
        </label>
        <select
          id="import-private-bot-select"
          class="mf-input"
          data-testid="import-modal-bot-select"
          style="flex: 1; min-width: 200px; max-width: 340px"
          :value="store.projectScope.startsWith('dm:') ? store.projectScope.slice(3) : (privateCandidateBots[0]?.id || '')"
          @change="void handlePrivateBotChange(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="b in privateCandidateBots" :key="b.id" :value="b.id">
            {{ b.avatar || "🤖" }} {{ b.name }}{{ b.api ? ` (${displayBotModeLabel(b.api, locale)})` : "" }}
          </option>
        </select>
      </div>

      <div class="mf-settings-tabs" role="tablist">
        <button
          type="button"
          class="mf-settings-tab"
          :class="{ active: modalTab === 'scan' }"
          @click="switchTab('scan')"
        >
          {{ t("importModal.tabScan") }}
        </button>
        <button
          type="button"
          class="mf-settings-tab"
          :class="{ active: modalTab === 'bundle' }"
          @click="switchTab('bundle')"
        >
          {{ t("importModal.tabBundle") }}
        </button>
      </div>

      <div v-if="modalTab === 'scan'" class="mf-modal-body">
        <div class="mf-import-toolbar">
          <input
            v-model="filterQuery"
            type="text"
            class="mf-input"
            style="flex: 1; min-width: 190px"
            :placeholder="t('importModal.searchPlaceholder')"
          />
          <button type="button" class="mf-btn" :disabled="loading" @click="pickWorkspaceParent">
            {{ t("importModal.scanRootBtn") }}
          </button>
          <button type="button" class="mf-mini-btn" :disabled="loading" @click="runScan()">
            {{ loading ? t("sidebar.scanning") : t("settings.rescan") }}
          </button>
        </div>

        <div v-if="extraScanDir" class="mf-ops-meta-path">
          {{ t("importModal.extraDir") }} <code>{{ extraScanDir }}</code>
        </div>

        <div v-if="discovered.length > 0" class="mf-import-toolbar">
          <span class="mf-muted">
            {{ t("importModal.summary", { total: discovered.length, filtered: filteredItems.length, selected: selectedCount }) }}
          </span>
          <div style="display: flex; gap: 6px">
            <button
              type="button"
              class="mf-mini-btn"
              :disabled="selectableFilteredItems.length === 0"
              @click="selectAllAvailable"
            >
              {{ t("importModal.selectAll") }}
            </button>
            <button
              type="button"
              class="mf-mini-btn"
              :disabled="selectedCount === 0"
              @click="clearSelection"
            >
              {{ t("importModal.clearSel") }}
            </button>
          </div>
        </div>

        <div v-if="loading" class="mf-muted-center">{{ t("importModal.scanning") }}</div>
        <div v-else-if="!isTauriRuntime()" class="mf-ops-hint-box">
          {{ t("importModal.browserWarn") }}
        </div>
        <div v-else-if="filteredItems.length === 0" class="mf-muted-center">
          {{ t("importModal.empty") }}
        </div>

        <div v-else class="mf-import-list">
          <div
            v-for="item in filteredItems"
            :key="item.work_dir"
            class="mf-import-card"
            :class="{ exists: isAlreadyImported(item) }"
            @click="toggleSelect(item)"
          >
            <input
              type="checkbox"
              :checked="isAlreadyImported(item) || selectedPaths.has(normalizeDir(item.work_dir))"
              :disabled="isAlreadyImported(item)"
              style="margin-top: 6px"
              @click.stop="toggleSelect(item)"
            />
            <span class="mf-import-icon">{{ item.icon }}</span>
            <div class="mf-import-info">
              <div class="mf-import-title-row">
                <span class="mf-import-name">{{ item.name }}</span>
                <span v-for="src in item.sources" :key="src" class="mf-source-badge">
                  {{ src }}
                </span>
                <span v-for="tag in item.stack_tags" :key="tag" class="mf-stack-tag">
                  {{ tag }}
                </span>
                <span v-if="isAlreadyImported(item)" class="mf-ver-badge ok">{{ t("importModal.alreadyIn") }}</span>
              </div>
              <div class="mf-import-path" :title="item.work_dir">{{ item.work_dir }}</div>
            </div>
          </div>
        </div>

        <label class="mf-checkbox-line">
          <input v-model="allowWrite" type="checkbox" />
          <span>{{ t("importModal.allowWrite") }}</span>
        </label>
      </div>

      <div v-else class="mf-modal-body">
        <div class="mf-import-toolbar">
          <button type="button" class="mf-btn primary" @click="pickBundleFile">
            {{ t("importModal.pickBundleBtn") }}
          </button>
          <span v-if="bundleFilePath" class="mf-ops-meta-path" style="flex: 1">
            {{ t("importModal.selectedFile") }} <code>{{ bundleFilePath }}</code>
          </span>
        </div>

        <div v-if="bundleError" class="mf-model-popover-err">{{ bundleError }}</div>

        <div v-if="parsedBundle" class="mf-bundle-preview">
          <div class="mf-ext-card mf-mcp-card">
            <div class="mf-ext-card-title">
              <span>{{ parsedBundle.project.icon || "📁" }}</span>
              <strong>{{ parsedBundle.project.name }}</strong>
              <span class="mf-ext-scope-badge">
                {{ parsedBundle.schema === "moonstone.project_export.v2" || parsedBundle.schema === "mayflower.project_export.v2" ? t("importModal.bundleV2") : t("importModal.bundleV1") }}
              </span>
              <span v-if="parsedBundle.project.repoHint" class="mf-ext-scope-badge project">
                {{ t("importModal.bundleRepoHint", { hint: parsedBundle.project.repoHint }) }}
              </span>
            </div>
            <div class="mf-ext-card-sub">
              {{ t("importModal.bundleMeta", { topics: parsedBundle.topics.length, msgs: bundleTotalMessages }) }}
              <span v-if="parsedBundle.settings.projectModelOverrides">
                {{ t("importModal.bundleOverrides", { count: Object.keys(parsedBundle.settings.projectModelOverrides).length }) }}
              </span>
            </div>
          </div>

          <div v-if="hasBundleNameConflict" class="mf-field">
            <label>{{ t("importModal.conflictLabel", { name: parsedBundle.project.name }) }}</label>
            <div class="mf-import-toolbar">
              <label class="mf-checkbox-line">
                <input v-model="nameMode" type="radio" value="auto_rename" />
                <span>{{ t("importModal.keepBoth", { name: autoRenamedProjectName }) }}</span>
              </label>
              <label class="mf-checkbox-line">
                <input v-model="nameMode" type="radio" value="custom" />
                <span>{{ t("importModal.customNameOption") }}</span>
              </label>
            </div>
          </div>

          <div v-if="!hasBundleNameConflict || nameMode === 'custom'" class="mf-field">
            <label>{{ t("importModal.newNameLabel") }}</label>
            <input v-model="customProjectName" type="text" class="mf-input" :placeholder="t('importModal.newNamePlaceholder')" />
          </div>

          <div class="mf-field">
            <div class="mf-label-row">
              <label>{{ t("importModal.bindDirLabel") }}</label>
              <button
                v-if="parsedBundle.project.repoHint"
                type="button"
                class="mf-mini-btn"
                :disabled="matchingRepoDir"
                @click="autoMatchRepoDir"
              >
                {{ matchingRepoDir ? t("importModal.matching") : t("importModal.matchRepo", { hint: parsedBundle.project.repoHint }) }}
              </button>
            </div>
            <div class="mf-input-with-btn">
              <input
                v-model="bundleWorkDir"
                type="text"
                class="mf-input"
                :placeholder="t('importModal.bindDirPlaceholder')"
              />
              <button type="button" class="mf-btn" @click="pickBundleWorkDir">{{ t("common.browse") }}</button>
            </div>
          </div>

          <label v-if="bundleWorkDir.trim()" class="mf-checkbox-line">
            <input v-model="bundleAllowWrite" type="checkbox" />
            <span>{{ t("importModal.bundleAllowWrite") }}</span>
          </label>
        </div>

        <div v-else-if="!bundleError" class="mf-ops-hint-box">
          {{ t("importModal.bundleHint") }}
        </div>
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="emit('close')">{{ t("common.cancel") }}</button>
        <button
          v-if="modalTab === 'scan'"
          type="button"
          class="mf-btn primary"
          :disabled="importing || selectedCount === 0"
          @click="handleImport"
        >
          {{ importing ? t("importModal.importing") : t("importModal.importSelected", { count: selectedCount }) }}
        </button>
        <button
          v-else
          type="button"
          class="mf-btn primary"
          :disabled="importing || !parsedBundle"
          @click="handleImport"
        >
          {{ importing ? t("importModal.importing") : t("importModal.importBundle") }}
        </button>
      </div>
    </div>
  </div>
</template>
