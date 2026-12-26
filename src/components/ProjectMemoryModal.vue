<script setup lang="ts">
import { computed, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import { useI18n } from "@/i18n";
import { displayBotModeLabel, displayBotModelLabel } from "@/services/apiChat";
import { getActiveVersion } from "@/services/replyVersions";
import type { MemoryExtractionPlan } from "@/services/projectMemory";
import { useWorkbenchStore } from "@/stores/workbench";
import type {
  BotConfig,
  ChatMessage,
  ProjectMemoryCandidate,
  ProjectMemoryCategory,
  ProjectMemoryInjectionMode,
  ProjectMemoryItem,
  ProjectMemoryStatus,
} from "@/types/workbench";

const store = useWorkbenchStore();
const { t, locale } = useI18n();

const activeProject = computed(() => {
  const pid = store.projectMemoryModalProjectId;
  if (!pid) return null;
  return store.projects.find((p) => p.id === pid) ?? null;
});

const isOpen = computed(() => Boolean(activeProject.value));
const activeTab = ref<"manage" | "extract">("manage");

// Manage Tab State
const searchQuery = ref("");
const categoryFilter = ref<"all" | ProjectMemoryCategory>("all");
const statusFilter = ref<"all" | ProjectMemoryStatus>("all");
const formMode = ref<"closed" | "new" | "edit" | "supersede">("closed");
const editingItemId = ref<string | null>(null);
const supersedingTargetItem = ref<ProjectMemoryItem | null>(null);

const draftCategory = ref<ProjectMemoryCategory>("decision");
const draftInjectionMode = ref<ProjectMemoryInjectionMode>("on_demand");
const draftStatus = ref<ProjectMemoryStatus>("active");
const draftTitle = ref("");
const draftContent = ref("");
const draftRestrictModels = ref(false);
const draftAllowedBotIds = ref<string[]>([]);
const confirmingDeleteId = ref<string | null>(null);

// Extract Tab State (MEM-02)
const extractableSources = ref<ChatMessage[]>([]);
const selectedSourceIds = ref<string[]>([]);
const extractorBotId = ref("");
const extractionPreview = ref<{
  plan: MemoryExtractionPlan;
  isFirstTimeExternalModel: boolean;
  extractorBot: BotConfig | null;
} | null>(null);
const firstTimeConfirmed = ref(true);
const extracting = ref(false);
const candidates = ref<ProjectMemoryCandidate[]>([]);

const projectScopedBots = computed<BotConfig[]>(() => {
  const proj = activeProject.value;
  if (!proj) return [];
  if (proj.groupId.startsWith("dm:")) {
    const bid = proj.groupId.slice(3);
    const found = store.bots.find((b) => b.id === bid && b.api);
    return found ? [found] : [];
  }
  const grp = store.groups.find((g) => g.id === proj.groupId);
  if (grp) {
    const set = new Set(grp.botIds);
    return store.bots.filter((b) => set.has(b.id) && b.enabled && Boolean(b.api));
  }
  return store.enabledModels;
});

const allProjectMemories = computed<ProjectMemoryItem[]>(() => {
  const proj = activeProject.value;
  if (!proj) return [];
  return store.getMemoriesForProject(proj.id);
});

const memoryTitleById = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const m of allProjectMemories.value) {
    map[m.id] = m.title;
  }
  return map;
});

const filteredMemories = computed<ProjectMemoryItem[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return allProjectMemories.value.filter((item) => {
    if (categoryFilter.value !== "all" && item.category !== categoryFilter.value) return false;
    if (statusFilter.value !== "all" && item.status !== statusFilter.value) return false;
    if (q) {
      const hay = `${item.title}\n${item.content}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

function categoryLabel(cat: ProjectMemoryCategory): string {
  if (cat === "convention") return t("memory.catConvention");
  if (cat === "pitfall") return t("memory.catPitfall");
  return t("memory.catDecision");
}

function statusLabel(st: ProjectMemoryStatus): string {
  if (st === "superseded") return t("memory.statusSuperseded");
  if (st === "archived") return t("memory.statusArchived");
  return t("memory.statusActive");
}

function injectionModeLabel(mode: ProjectMemoryInjectionMode): string {
  if (mode === "always") return t("memory.modeAlways");
  if (mode === "archive_only") return t("memory.modeArchiveOnly");
  return t("memory.modeOnDemand");
}

function formatShortTime(iso: string): string {
  if (!iso) return "";
  return iso.replace("T", " ").slice(0, 16);
}

function topicTitleForChatId(chatId: string): string {
  const req = store.requirements.find((r) => r.chatId === chatId && !r.deletedAt);
  return req?.title || chatId;
}

function sourceExcerptForMessage(msg: ChatMessage): string {
  const raw =
    msg.kind === "context_divider"
      ? msg.summary || msg.text || ""
      : getActiveVersion(msg).text || msg.text || "";
  const oneLine = raw.replace(/\s+/g, " ").trim();
  return oneLine.length > 140 ? `${oneLine.slice(0, 140)}…` : oneLine;
}

function openNewForm(): void {
  formMode.value = "new";
  editingItemId.value = null;
  supersedingTargetItem.value = null;
  draftCategory.value = "decision";
  draftInjectionMode.value = "on_demand";
  draftStatus.value = "active";
  draftTitle.value = "";
  draftContent.value = "";
  draftRestrictModels.value = false;
  draftAllowedBotIds.value = [];
}

function openEditForm(item: ProjectMemoryItem): void {
  formMode.value = "edit";
  editingItemId.value = item.id;
  supersedingTargetItem.value = null;
  draftCategory.value = item.category;
  draftInjectionMode.value = item.injectionMode;
  draftStatus.value = item.status;
  draftTitle.value = item.title;
  draftContent.value = item.content;
  const restricted = Array.isArray(item.allowedBotIds) && item.allowedBotIds.length > 0;
  draftRestrictModels.value = restricted;
  draftAllowedBotIds.value = restricted ? [...(item.allowedBotIds || [])] : [];
}

function openSupersedeForm(item: ProjectMemoryItem): void {
  formMode.value = "supersede";
  editingItemId.value = null;
  supersedingTargetItem.value = item;
  draftCategory.value = item.category;
  draftInjectionMode.value = item.injectionMode === "always" ? "always" : "on_demand";
  draftStatus.value = "active";
  draftTitle.value = item.title;
  draftContent.value = "";
  const restricted = Array.isArray(item.allowedBotIds) && item.allowedBotIds.length > 0;
  draftRestrictModels.value = restricted;
  draftAllowedBotIds.value = restricted ? [...(item.allowedBotIds || [])] : [];
}

function closeForm(): void {
  formMode.value = "closed";
  editingItemId.value = null;
  supersedingTargetItem.value = null;
}

function toggleDraftAllowedBot(botId: string): void {
  const idx = draftAllowedBotIds.value.indexOf(botId);
  if (idx >= 0) draftAllowedBotIds.value.splice(idx, 1);
  else draftAllowedBotIds.value.push(botId);
}

async function handleSaveForm(): Promise<void> {
  const proj = activeProject.value;
  if (!proj) return;
  if (!draftTitle.value.trim() || !draftContent.value.trim()) {
    store.showToast(t("memory.errRequired"));
    return;
  }
  const allowed =
    draftRestrictModels.value && draftAllowedBotIds.value.length > 0
      ? [...draftAllowedBotIds.value]
      : undefined;

  if (formMode.value === "supersede" && supersedingTargetItem.value) {
    await store.supersedeProjectMemoryItem(supersedingTargetItem.value.id, {
      projectId: proj.id,
      category: draftCategory.value,
      title: draftTitle.value.trim(),
      content: draftContent.value.trim(),
      injectionMode: draftInjectionMode.value,
      allowedBotIds: allowed,
      source: supersedingTargetItem.value.source ?? null,
    });
    store.showToast(t("memory.toastSuperseded"));
    closeForm();
    return;
  }

  await store.saveProjectMemoryItem({
    id: formMode.value === "edit" ? (editingItemId.value ?? undefined) : undefined,
    projectId: proj.id,
    category: draftCategory.value,
    title: draftTitle.value.trim(),
    content: draftContent.value.trim(),
    status: formMode.value === "edit" ? draftStatus.value : "active",
    injectionMode: draftInjectionMode.value,
    allowedBotIds: allowed,
  });
  store.showToast(t("memory.toastSaved"));
  closeForm();
}

async function handleToggleArchive(item: ProjectMemoryItem): Promise<void> {
  const nextStatus: ProjectMemoryStatus = item.status === "archived" ? "active" : "archived";
  await store.saveProjectMemoryItem({
    id: item.id,
    projectId: item.projectId,
    category: item.category,
    title: item.title,
    content: item.content,
    status: nextStatus,
    injectionMode: item.injectionMode,
    allowedBotIds: item.allowedBotIds,
    source: item.source,
  });
}

async function handleDelete(item: ProjectMemoryItem): Promise<void> {
  if (confirmingDeleteId.value !== item.id) {
    confirmingDeleteId.value = item.id;
    return;
  }
  confirmingDeleteId.value = null;
  await store.deleteProjectMemoryItem(item.id);
  store.showToast(t("memory.toastDeleted"));
}

async function loadExtractTabSources(): Promise<void> {
  const proj = activeProject.value;
  if (!proj) return;
  const list = await store.listExtractableProjectSources(proj.id);
  extractableSources.value = list;
  selectedSourceIds.value = list.slice(0, 3).map((m) => m.id);
  if (!extractorBotId.value || !projectScopedBots.value.some((b) => b.id === extractorBotId.value)) {
    extractorBotId.value = projectScopedBots.value[0]?.id || "";
  }
  await refreshExtractionPreview();
}

async function refreshExtractionPreview(): Promise<void> {
  const proj = activeProject.value;
  if (!proj || !extractorBotId.value) {
    extractionPreview.value = null;
    return;
  }
  const idSet = new Set(selectedSourceIds.value);
  const chosen = extractableSources.value.filter((m) => idSet.has(m.id));
  if (chosen.length === 0) {
    extractionPreview.value = null;
    return;
  }
  extractionPreview.value = await store.previewMemoryExtractionPlan({
    projectId: proj.id,
    extractorBotId: extractorBotId.value,
    selectedMessages: chosen,
  });
  firstTimeConfirmed.value = true;
}

function toggleSourceSelection(msgId: string): void {
  const idx = selectedSourceIds.value.indexOf(msgId);
  if (idx >= 0) selectedSourceIds.value.splice(idx, 1);
  else selectedSourceIds.value.push(msgId);
  void refreshExtractionPreview();
}

async function handleRunExtraction(): Promise<void> {
  const proj = activeProject.value;
  if (!proj || !extractorBotId.value || selectedSourceIds.value.length === 0) return;
  if (extractionPreview.value?.isFirstTimeExternalModel && !firstTimeConfirmed.value) {
    return;
  }
  extracting.value = true;
  try {
    const idSet = new Set(selectedSourceIds.value);
    const chosen = extractableSources.value.filter((m) => idSet.has(m.id));
    const extracted = await store.extractProjectMemoryCandidates({
      projectId: proj.id,
      extractorBotId: extractorBotId.value,
      selectedMessages: chosen,
      rememberExternalBot: firstTimeConfirmed.value,
    });
    candidates.value = extracted;
    if (extracted.length > 0) {
      store.showToast(t("memory.toastExtracted", { count: extracted.length }));
    } else {
      store.showToast(t("memory.toastExtractEmpty"));
    }
  } catch (err) {
    store.showToast(err instanceof Error ? err.message : String(err), 4500);
  } finally {
    extracting.value = false;
  }
}

function findConflictItem(cand: ProjectMemoryCandidate): ProjectMemoryItem | null {
  if (!cand.conflictWithId) return null;
  return allProjectMemories.value.find((m) => m.id === cand.conflictWithId) ?? null;
}

async function handleResolveCandidate(
  cand: ProjectMemoryCandidate,
  action: "create" | "supersede" | "merge" | "ignore",
): Promise<void> {
  if (action !== "ignore") {
    if (!cand.title.trim() || !cand.content.trim()) {
      store.showToast(t("memory.errRequired"));
      return;
    }
    await store.confirmMemoryCandidate(cand, action);
  }
  candidates.value = candidates.value.filter((c) => c.candidateId !== cand.candidateId);
}

watch(
  () => store.projectMemoryModalProjectId,
  (pid) => {
    confirmingDeleteId.value = null;
    closeForm();
    candidates.value = [];
    extractionPreview.value = null;
    activeTab.value = "manage";
    if (pid) {
      void store.preloadProjectMemorySourceChats(pid);
    }
  },
  { immediate: true },
);

watch(activeTab, (tab) => {
  if (tab === "extract" && activeProject.value) {
    void loadExtractTabSources();
  }
});

watch(extractorBotId, () => {
  if (activeTab.value === "extract") {
    void refreshExtractionPreview();
  }
});
</script>

<template>
  <div
    v-if="isOpen && activeProject"
    class="mf-modal-backdrop"
    data-testid="project-memory-modal"
    @click.self="store.closeProjectMemoryModal()"
  >
    <div class="mf-modal mf-modal-memory">
      <div class="mf-modal-header">
        <div>
          <h3>{{ t("memory.modalTitle", { project: activeProject.name }) }}</h3>
          <div class="mf-muted" style="font-size: 11.5px; margin-top: 2px">
            {{ t("memory.isolationNote") }}
          </div>
        </div>
        <button type="button" class="mf-icon-btn" @click="store.closeProjectMemoryModal()">
          ✕
        </button>
      </div>

      <div class="mf-memory-tabs-bar">
        <div class="mf-memory-tabs">
          <button
            type="button"
            class="mf-mini-btn"
            :class="{ primary: activeTab === 'manage' }"
            @click="activeTab = 'manage'"
          >
            {{ t("memory.tabManage", { count: allProjectMemories.length }) }}
          </button>
          <button
            type="button"
            class="mf-mini-btn"
            :class="{ primary: activeTab === 'extract' }"
            @click="activeTab = 'extract'"
          >
            {{ t("memory.tabExtract") }}
          </button>
        </div>
        <button
          v-if="activeTab === 'manage' && formMode === 'closed'"
          type="button"
          class="mf-mini-btn primary"
          @click="openNewForm"
        >
          {{ t("memory.newBtn") }}
        </button>
      </div>

      <div class="mf-modal-body mf-memory-modal-body">
        <!-- TAB 1: MANAGE STRUCTURED MEMORIES (MEM-01 / MEM-03) -->
        <template v-if="activeTab === 'manage'">
          <div v-if="formMode !== 'closed'" class="mf-memory-editor-card">
            <div class="mf-memory-editor-head">
              <strong>
                {{
                  formMode === "supersede" && supersedingTargetItem
                    ? t("memory.formTitleSupersede", { title: supersedingTargetItem.title })
                    : formMode === "edit"
                      ? t("memory.formTitleEdit")
                      : t("memory.formTitleNew")
                }}
              </strong>
              <button type="button" class="mf-icon-btn" @click="closeForm">✕</button>
            </div>

            <div class="mf-memory-form-grid">
              <div class="mf-field">
                <label>{{ t("memory.fieldCategory") }}</label>
                <select v-model="draftCategory" class="mf-input">
                  <option value="decision">{{ t("memory.catDecision") }}</option>
                  <option value="convention">{{ t("memory.catConvention") }}</option>
                  <option value="pitfall">{{ t("memory.catPitfall") }}</option>
                </select>
              </div>

              <div class="mf-field">
                <label>{{ t("memory.fieldInjectionMode") }}</label>
                <select v-model="draftInjectionMode" class="mf-input">
                  <option value="on_demand">{{ t("memory.modeOnDemand") }}</option>
                  <option value="always">{{ t("memory.modeAlways") }}</option>
                  <option value="archive_only">{{ t("memory.modeArchiveOnly") }}</option>
                </select>
              </div>

              <div v-if="formMode === 'edit'" class="mf-field">
                <label>{{ t("memory.fieldStatus") }}</label>
                <select v-model="draftStatus" class="mf-input">
                  <option value="active">{{ t("memory.statusActive") }}</option>
                  <option value="superseded">{{ t("memory.statusSuperseded") }}</option>
                  <option value="archived">{{ t("memory.statusArchived") }}</option>
                </select>
              </div>
            </div>

            <div class="mf-field">
              <label>{{ t("memory.fieldTitle") }}</label>
              <input
                v-model="draftTitle"
                type="text"
                class="mf-input"
                :placeholder="t('memory.fieldTitlePlaceholder')"
              />
            </div>

            <div class="mf-field">
              <label>{{ t("memory.fieldContent") }}</label>
              <textarea
                v-model="draftContent"
                rows="4"
                class="mf-textarea-field"
                :placeholder="t('memory.fieldContentPlaceholder')"
              />
            </div>

            <div class="mf-field">
              <label>{{ t("memory.fieldAllowedModels") }}</label>
              <label class="mf-checkbox-line">
                <input
                  type="checkbox"
                  :checked="!draftRestrictModels"
                  @change="draftRestrictModels = !draftRestrictModels"
                />
                <span>{{ t("memory.allowedAllModels") }}</span>
              </label>
              <div v-if="draftRestrictModels" class="mf-memory-allowed-bots">
                <div class="mf-muted" style="font-size: 11.5px; margin-bottom: 4px">
                  {{ t("memory.allowedSpecificHint") }}
                </div>
                <div class="mf-memory-bot-checks">
                  <label
                    v-for="b in projectScopedBots"
                    :key="b.id"
                    class="mf-target-chip"
                    :class="{ active: draftAllowedBotIds.includes(b.id) }"
                  >
                    <input
                      type="checkbox"
                      :checked="draftAllowedBotIds.includes(b.id)"
                      @change="toggleDraftAllowedBot(b.id)"
                    />
                    <BotAvatar :bot-id="b.id" />
                    <span>{{ b.name }}</span>
                  </label>
                </div>
              </div>
            </div>

            <div class="mf-inline-row" style="justify-content: flex-end; gap: 8px">
              <button type="button" class="mf-btn" @click="closeForm">
                {{ t("common.cancel") }}
              </button>
              <button type="button" class="mf-btn primary" @click="handleSaveForm">
                {{
                  formMode === "supersede"
                    ? t("memory.saveSupersedeBtn")
                    : formMode === "edit"
                      ? t("memory.saveEditBtn")
                      : t("memory.saveNewBtn")
                }}
              </button>
            </div>
          </div>

          <div class="mf-memory-filter-bar">
            <input
              v-model="searchQuery"
              type="text"
              class="mf-input"
              style="flex: 1; min-width: 180px"
              :placeholder="t('memory.searchPlaceholder')"
            />
            <select v-model="categoryFilter" class="mf-input" style="width: auto">
              <option value="all">{{ t("memory.filterCatAll") }}</option>
              <option value="decision">{{ t("memory.catDecision") }}</option>
              <option value="convention">{{ t("memory.catConvention") }}</option>
              <option value="pitfall">{{ t("memory.catPitfall") }}</option>
            </select>
            <select v-model="statusFilter" class="mf-input" style="width: auto">
              <option value="all">{{ t("memory.filterStatusAll") }}</option>
              <option value="active">{{ t("memory.statusActive") }}</option>
              <option value="superseded">{{ t("memory.statusSuperseded") }}</option>
              <option value="archived">{{ t("memory.statusArchived") }}</option>
            </select>
          </div>

          <div v-if="filteredMemories.length === 0" class="mf-ops-hint-box">
            {{ t("memory.emptyManage") }}
          </div>

          <div v-else class="mf-memory-list">
            <div
              v-for="item in filteredMemories"
              :key="item.id"
              class="mf-memory-card"
              :class="{ 'is-inactive': item.status !== 'active' }"
            >
              <div class="mf-memory-card-head">
                <span class="mf-memory-cat-badge" :class="`cat-${item.category}`">
                  {{ categoryLabel(item.category) }}
                </span>
                <strong>{{ item.title }}</strong>
                <span class="mf-pill-subtle">{{ statusLabel(item.status) }}</span>
                <span class="mf-pill-subtle">{{ injectionModeLabel(item.injectionMode) }}</span>
                <span
                  v-if="item.allowedBotIds && item.allowedBotIds.length > 0"
                  class="mf-pill-subtle"
                >
                  🔒 {{ item.allowedBotIds.length }}
                </span>
              </div>

              <div class="mf-memory-card-body">{{ item.content }}</div>

              <div class="mf-memory-card-meta">
                <span class="mf-muted">
                  {{ t("memory.metaUpdated", { time: formatShortTime(item.updatedAt) }) }}
                </span>

                <span v-if="item.supersedesId" class="mf-pill-subtle">
                  {{
                    t("memory.supersedesBadge", {
                      title: memoryTitleById[item.supersedesId] || item.supersedesId,
                    })
                  }}
                </span>
                <span v-if="item.supersededById" class="mf-engine-warn-tag">
                  {{
                    t("memory.supersededByBadge", {
                      title: memoryTitleById[item.supersededById] || item.supersededById,
                    })
                  }}
                </span>

                <template v-if="item.source && (item.source.chatId || item.source.messageId)">
                  <template v-for="linkState in [store.inspectProjectMemoryLink(item)]" :key="item.id">
                    <span v-if="linkState.broken" class="mf-engine-warn-tag">
                      {{
                        linkState.reason === "topic_missing"
                          ? t("memory.brokenTopic")
                          : linkState.reason === "version_missing"
                            ? t("memory.brokenVersion")
                            : t("memory.brokenMessage")
                      }}
                    </span>
                    <button
                      v-else
                      type="button"
                      class="mf-link-btn"
                      @click="void store.jumpToMemorySource(item)"
                    >
                      {{
                        t("memory.sourceJumpBtn", {
                          topic:
                            item.source.topicTitle ||
                            (item.source.chatId ? topicTitleForChatId(item.source.chatId) : "-"),
                        })
                      }}
                    </button>
                  </template>
                </template>

                <div class="mf-memory-card-actions">
                  <button type="button" class="mf-mini-btn" @click="openEditForm(item)">
                    {{ t("memory.actionEdit") }}
                  </button>
                  <button
                    v-if="item.status === 'active'"
                    type="button"
                    class="mf-mini-btn"
                    @click="openSupersedeForm(item)"
                  >
                    {{ t("memory.actionSupersede") }}
                  </button>
                  <button
                    v-if="item.status !== 'superseded'"
                    type="button"
                    class="mf-mini-btn"
                    @click="void handleToggleArchive(item)"
                  >
                    {{
                      item.status === "archived"
                        ? t("memory.actionReactivate")
                        : t("memory.actionArchive")
                    }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn danger"
                    @click="void handleDelete(item)"
                  >
                    {{
                      confirmingDeleteId === item.id
                        ? t("memory.actionDeleteConfirm")
                        : t("common.delete")
                    }}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </template>

        <!-- TAB 2: CANDIDATE EXTRACTION FROM REPORTS & PINS (MEM-02 / P-04 / P-14 / R-29) -->
        <template v-else>
          <div class="mf-ops-hint-box" style="margin-bottom: 10px">
            {{ t("memory.extractIntro") }}
          </div>

          <div class="mf-field">
            <label>{{ t("memory.extractModelLabel") }}</label>
            <select v-model="extractorBotId" class="mf-input">
              <option v-for="b in projectScopedBots" :key="b.id" :value="b.id">
                {{ b.name }}
                <template v-if="b.api">
                  ({{ displayBotModeLabel(b.api, locale) }} · {{ displayBotModelLabel(b.api, locale) }})
                </template>
              </option>
            </select>
          </div>

          <div class="mf-field">
            <label>
              {{ t("memory.extractSourcesLabel", { count: extractableSources.length }) }}
            </label>
            <div v-if="extractableSources.length === 0" class="mf-ops-hint-box">
              {{ t("memory.extractSourcesEmpty") }}
            </div>
            <div v-else class="mf-memory-source-checklist">
              <label
                v-for="srcMsg in extractableSources"
                :key="srcMsg.id"
                class="mf-memory-source-row"
              >
                <input
                  type="checkbox"
                  :checked="selectedSourceIds.includes(srcMsg.id)"
                  @change="toggleSourceSelection(srcMsg.id)"
                />
                <div class="mf-memory-source-main">
                  <div class="mf-memory-source-head">
                    <span class="mf-pill-subtle">
                      {{
                        srcMsg.kind === "context_divider"
                          ? t("memory.extractSourceReportTag")
                          : t("memory.extractSourcePinTag")
                      }}
                    </span>
                    <strong>{{ topicTitleForChatId(srcMsg.chatId) }}</strong>
                    <span class="mf-muted">{{ formatShortTime(srcMsg.createdAt) }}</span>
                  </div>
                  <div class="mf-muted" style="font-size: 11.5px">
                    {{ sourceExcerptForMessage(srcMsg) }}
                  </div>
                </div>
              </label>
            </div>
          </div>

          <!-- Pre-Send Outbound & Material Transparency Disclosure -->
          <div
            v-if="extractionPreview && extractionPreview.plan.eligibleSources.length > 0"
            class="mf-memory-disclosure-card"
          >
            <strong>{{ t("memory.disclosureTitle") }}</strong>
            <div style="margin-top: 4px">
              {{
                t("memory.disclosureSummary", {
                  model: extractionPreview.extractorBot?.name || extractorBotId,
                  count: extractionPreview.plan.eligibleSources.length,
                  tokens: extractionPreview.plan.totalEstimatedTokens,
                })
              }}
            </div>
            <div
              v-if="
                extractionPreview.plan.skippedExcludedCount > 0 ||
                extractionPreview.plan.skippedTaintedReportCount > 0
              "
              class="mf-muted"
              style="margin-top: 3px"
            >
              {{
                t("memory.disclosureSkipped", {
                  excluded: extractionPreview.plan.skippedExcludedCount,
                  tainted: extractionPreview.plan.skippedTaintedReportCount,
                })
              }}
            </div>
            <div
              v-if="extractionPreview.plan.requiresCrossBotForwardConfirm"
              class="mf-danger-confirm-box"
              style="margin-top: 6px; padding: 6px 8px"
            >
              {{
                t("memory.disclosureCrossModelWarn", {
                  model: extractionPreview.extractorBot?.name || extractorBotId,
                })
              }}
            </div>
            <label
              v-if="extractionPreview.isFirstTimeExternalModel"
              class="mf-checkbox-line"
              style="margin-top: 6px"
            >
              <input v-model="firstTimeConfirmed" type="checkbox" />
              <span>
                {{
                  t("memory.disclosureFirstTimeCheck", {
                    model: extractionPreview.extractorBot?.name || extractorBotId,
                  })
                }}
              </span>
            </label>

            <div style="margin-top: 8px; display: flex; justify-content: flex-end">
              <button
                type="button"
                class="mf-btn primary"
                :disabled="
                  extracting ||
                  !extractorBotId ||
                  (extractionPreview.isFirstTimeExternalModel && !firstTimeConfirmed)
                "
                @click="void handleRunExtraction()"
              >
                {{ extracting ? t("memory.extractingBtn") : t("memory.runExtractBtn") }}
              </button>
            </div>
          </div>

          <!-- Extracted Candidate Review List (Inactive until confirmed, side-by-side conflict diff) -->
          <div v-if="candidates.length > 0" class="mf-memory-candidates-section">
            <div class="mf-memory-candidates-head">
              <strong>{{ t("memory.candidatesTitle", { count: candidates.length }) }}</strong>
              <button type="button" class="mf-mini-btn" @click="candidates = []">
                {{ t("memory.discardAllCandidatesBtn") }}
              </button>
            </div>

            <div
              v-for="cand in candidates"
              :key="cand.candidateId"
              class="mf-memory-candidate-card"
            >
              <template v-for="conflictItem in [findConflictItem(cand)]" :key="cand.candidateId">
                <div v-if="conflictItem" class="mf-danger-confirm-box" style="margin-bottom: 8px">
                  {{ t("memory.conflictBanner") }}
                </div>

                <div
                  class="mf-memory-conflict-grid"
                  :class="{ 'has-conflict': Boolean(conflictItem) }"
                >
                  <div v-if="conflictItem" class="mf-memory-conflict-existing">
                    <div class="mf-muted" style="font-weight: 600; margin-bottom: 4px">
                      {{ t("memory.conflictExistingCol") }}
                    </div>
                    <div class="mf-memory-card-head">
                      <span class="mf-memory-cat-badge" :class="`cat-${conflictItem.category}`">
                        {{ categoryLabel(conflictItem.category) }}
                      </span>
                      <strong>{{ conflictItem.title }}</strong>
                    </div>
                    <div class="mf-memory-card-body" style="margin-top: 6px">
                      {{ conflictItem.content }}
                    </div>
                  </div>

                  <div class="mf-memory-conflict-draft">
                    <div
                      v-if="conflictItem"
                      class="mf-muted"
                      style="font-weight: 600; margin-bottom: 4px"
                    >
                      {{ t("memory.conflictCandidateCol") }}
                    </div>
                    <div class="mf-memory-form-grid">
                      <select v-model="cand.category" class="mf-input">
                        <option value="decision">{{ t("memory.catDecision") }}</option>
                        <option value="convention">{{ t("memory.catConvention") }}</option>
                        <option value="pitfall">{{ t("memory.catPitfall") }}</option>
                      </select>
                      <select v-model="cand.injectionMode" class="mf-input">
                        <option value="on_demand">{{ t("memory.modeOnDemand") }}</option>
                        <option value="always">{{ t("memory.modeAlways") }}</option>
                        <option value="archive_only">{{ t("memory.modeArchiveOnly") }}</option>
                      </select>
                    </div>
                    <input
                      v-model="cand.title"
                      type="text"
                      class="mf-input"
                      style="margin-top: 6px"
                    />
                    <textarea
                      v-model="cand.content"
                      rows="3"
                      class="mf-textarea-field"
                      style="margin-top: 6px"
                    />
                  </div>
                </div>

                <div class="mf-memory-cand-actions">
                  <button
                    type="button"
                    class="mf-mini-btn primary"
                    @click="void handleResolveCandidate(cand, 'create')"
                  >
                    {{ t("memory.candConfirmNewBtn") }}
                  </button>
                  <button
                    v-if="conflictItem"
                    type="button"
                    class="mf-mini-btn"
                    @click="void handleResolveCandidate(cand, 'supersede')"
                  >
                    {{ t("memory.candSupersedeBtn") }}
                  </button>
                  <button
                    v-if="conflictItem"
                    type="button"
                    class="mf-mini-btn"
                    @click="void handleResolveCandidate(cand, 'merge')"
                  >
                    {{ t("memory.candMergeBtn") }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    @click="void handleResolveCandidate(cand, 'ignore')"
                  >
                    {{ t("memory.candIgnoreBtn") }}
                  </button>
                </div>
              </template>
            </div>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
