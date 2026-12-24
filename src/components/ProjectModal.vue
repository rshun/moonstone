<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import { useI18n, type I18nKey } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig, ProjectItem } from "@/types/workbench";
import { listApiModels, pickLocalDirectory } from "@/utils/nativeBridge";
import { ICON_CATEGORIES, projectIcon } from "@/utils/icons";
import { displayBotModelLabel, isDirect, isDirectModelDefault, validateDirectModel } from "@/services/apiChat";
import { evaluateChannelWriteScope } from "@/services/channelPermissions";

const props = defineProps<{ open: boolean; editingProject?: ProjectItem | null }>();
const emit = defineEmits<{ (e: "close"): void }>();

const ICON_CAT_KEY: Record<string, I18nKey> = {
  dev: "iconCat.dev",
  ai: "iconCat.ai",
  topic: "iconCat.topic",
  ops: "iconCat.ops",
  mood: "iconCat.mood",
  hands: "iconCat.hands",
  business: "iconCat.business",
  finance: "iconCat.finance",
  shopping: "iconCat.shopping",
  animals: "iconCat.animals",
  nature: "iconCat.nature",
  food: "iconCat.food",
  travel: "iconCat.travel",
  fun: "iconCat.fun",
};

const store = useWorkbenchStore();
const { t, locale, displayGroupName } = useI18n();

const name = ref("");
const nameInput = ref<HTMLInputElement | null>(null);
const icon = ref("📁");
const activeIconCat = ref("dev");
const workDir = ref("");
const background = ref("");
const writeDirsText = ref("");
const archived = ref(false);
const confirmingDelete = ref(false);
const projectModelDrafts = reactive<Record<string, string>>({});
const refreshingBotModels = reactive<Record<string, boolean>>({});
const MODEL_INHERIT = "__inherit__";

const targetScope = computed(() => props.editingProject?.groupId ?? store.projectScope);
const scopedApiBots = computed<BotConfig[]>(() => {
  if (targetScope.value.startsWith("dm:")) {
    const botId = targetScope.value.slice(3);
    const bot = store.bots.find((b) => b.id === botId);
    return bot?.api ? [bot] : [];
  }
  const grp = store.groups.find((g) => g.id === targetScope.value);
  if (grp) {
    const allowed = new Set(grp.botIds);
    return store.bots.filter((b) => allowed.has(b.id) && Boolean(b.api));
  }
  return store.groupBots.filter((b) => Boolean(b.api));
});

const scopedAllBots = computed<BotConfig[]>(() => {
  if (targetScope.value.startsWith("dm:")) {
    const botId = targetScope.value.slice(3);
    const bot = store.bots.find((b) => b.id === botId);
    return bot ? [bot] : [];
  }
  const grp = store.groups.find((g) => g.id === targetScope.value);
  if (grp) {
    const allowed = new Set(grp.botIds);
    return store.bots.filter((b) => allowed.has(b.id));
  }
  return store.groupBots;
});

const draftWriteDirsList = computed<string[]>(() =>
  writeDirsText.value
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean),
);

const mcpEnabledForHttp = computed<boolean>(
  () =>
    store.extensionsConfig.enableApiMcpTools &&
    store.mcpServers.some((s) => s.enabled && !s.configError),
);

function formatDraftChannelPerm(bot: BotConfig): string {
  const evalRes = evaluateChannelWriteScope({
    bot,
    project: {
      workDir: workDir.value.trim(),
      writeDirs: draftWriteDirsList.value,
    },
    isTopicChat: true,
    mcpEnabled: mcpEnabledForHttp.value,
  });
  if (!evalRes.ok) {
    if (evalRes.reason === "missing_workdir") {
      return t("projectModal.permBlockedNoWorkDir");
    }
    if (evalRes.reason === "project_read_only") {
      return t("projectModal.permReadOnly");
    }
    return t("projectModal.permBlockedSubdir");
  }
  const desc = evalRes.descriptor;
  if (desc.requestedMode === "read_only") {
    const mcpSuffix = desc.mcpExternalBoundaryNote ? ` ${t("projectModal.permMcpNote")}` : "";
    return `${t("projectModal.permReadOnly")}${mcpSuffix}`;
  }
  if (desc.granularity === "project_root" && desc.writablePaths[0]) {
    return t("projectModal.permProjectRoot", { dir: desc.writablePaths[0] });
  }
  return t("projectModal.permExplicitDirs", { count: desc.writablePaths.length });
}

const categoryIcons = computed(() => {
  const found = ICON_CATEGORIES.find((c) => c.id === activeIconCat.value);
  return found ? found.icons : ICON_CATEGORIES[0].icons;
});

const bgCharCount = computed(() => background.value.length);
const bgLineCount = computed(() => (background.value ? background.value.split(/\r?\n/).length : 0));

watch(
  () => [props.open, props.editingProject],
  () => {
    confirmingDelete.value = false;
    if (props.editingProject) {
      name.value = props.editingProject.name;
      icon.value = projectIcon(props.editingProject.icon);
      workDir.value = props.editingProject.workDir;
      background.value = props.editingProject.background;
      writeDirsText.value = props.editingProject.writeDirs.join("\n");
      archived.value = props.editingProject.archived;
    } else {
      name.value = "";
      icon.value = "🧭";
      workDir.value = "";
      background.value = "";
      writeDirsText.value = "";
      archived.value = false;
    }
    activeIconCat.value = ICON_CATEGORIES.find((cat) => cat.icons.includes(icon.value))?.id ?? "dev";
    for (const k of Object.keys(projectModelDrafts)) {
      delete projectModelDrafts[k];
    }
    const existingOverrides = props.editingProject
      ? store.projectModelOverrides[props.editingProject.id] || {}
      : {};
    for (const bot of scopedApiBots.value) {
      if (Object.prototype.hasOwnProperty.call(existingOverrides, bot.id)) {
        projectModelDrafts[bot.id] = existingOverrides[bot.id] ?? "";
      } else {
        projectModelDrafts[bot.id] = MODEL_INHERIT;
      }
    }
    if (props.open) nextTick(() => nameInput.value?.focus());
  },
  { immediate: true },
);

async function browseWorkDir(): Promise<void> {
  const picked = await pickLocalDirectory();
  if (picked) {
    workDir.value = picked;
  } else {
    store.showToast(t("projectModal.msg.dirPickerUnsupported"));
  }
}

function addWorkDirToWritable(): void {
  const dir = workDir.value.trim();
  if (!dir) return;
  const lines = writeDirsText.value
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.includes(dir)) {
    lines.push(dir);
    writeDirsText.value = lines.join("\n");
  }
}

async function handleExport(): Promise<void> {
  if (!props.editingProject) return;
  await store.exportProjectToJson(props.editingProject.id);
}

async function handleQuickArchiveToggle(): Promise<void> {
  if (!props.editingProject) return;
  await store.toggleProjectArchive(props.editingProject.id);
  emit("close");
}

async function handleDeleteProject(): Promise<void> {
  if (!props.editingProject) return;
  if (!confirmingDelete.value) {
    confirmingDelete.value = true;
    return;
  }
  await store.deleteProject(props.editingProject.id);
  emit("close");
}

async function refreshProjectBotModels(bot: BotConfig): Promise<void> {
  if (!bot.api || refreshingBotModels[bot.id]) return;
  refreshingBotModels[bot.id] = true;
  try {
    const models = await listApiModels(bot.api);
    await store.updateBotCachedModels(bot.id, models);
    if (models.length === 0) {
      store.showToast(
        bot.api.provider === "codex"
          ? t("projectModal.msg.codexCacheMissing")
          : t("projectModal.msg.noModels"),
      );
    }
  } catch (err) {
    store.showToast(err instanceof Error ? err.message : String(err));
  } finally {
    refreshingBotModels[bot.id] = false;
  }
}

async function handleSave(): Promise<void> {
  if (icon.value.trim() && projectIcon(icon.value) !== icon.value.trim()) {
    store.showToast(t("projectModal.msg.iconSingleChar"));
    return;
  }
  if (!name.value.trim()) {
    store.showToast(t("projectModal.msg.nameRequired"));
    return;
  }
  for (const bot of scopedApiBots.value) {
    if (!bot.api) continue;
    const draft = projectModelDrafts[bot.id] ?? MODEL_INHERIT;
    if (draft !== MODEL_INHERIT && isDirect(bot.api.provider)) {
      const err = validateDirectModel(draft);
      if (err) {
        store.showToast(`${bot.name}：${err}`);
        return;
      }
    }
  }
  const writeDirs = writeDirsText.value
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const saved = await store.saveProject({
    id: props.editingProject?.id,
    name: name.value.trim(),
    icon: icon.value.trim() || "📁",
    workDir: workDir.value.trim(),
    background: background.value.trim(),
    writeDirs,
    archived: archived.value,
  });
  for (const bot of scopedApiBots.value) {
    if (!bot.api) continue;
    const draft = projectModelDrafts[bot.id] ?? MODEL_INHERIT;
    if (draft === MODEL_INHERIT) {
      await store.setProjectBotModel(saved.id, bot.id, null);
    } else if (isDirect(bot.api.provider) || draft.trim()) {
      await store.setProjectBotModel(saved.id, bot.id, draft);
    }
  }
  store.showToast(props.editingProject ? t("projectModal.msg.updated") : t("projectModal.msg.created"));
  emit("close");
}
</script>

<template>
  <div v-if="open" class="mf-modal-backdrop" @click.self="emit('close')">
    <div class="mf-modal mf-modal-project">
      <div class="mf-modal-header">
        <h3>
          {{ editingProject ? t("projectModal.titleEdit") : t("projectModal.titleNew") }} ·
          {{ store.isPrivate ? (store.activeBot?.name || "Bot") : displayGroupName(store.group) }}
        </h3>
        <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
      </div>

      <div class="mf-modal-body mf-project-modal-body">
        <div class="mf-project-modal-grid">
          <div class="mf-project-col-left">
            <div class="mf-field">
              <label for="project-name">{{ t("projectModal.iconAndName") }}</label>
              <div class="mf-project-title-row">
                <input
                  v-model="icon"
                  type="text"
                  :aria-label="t('projectModal.iconAndName')"
                  @focus="($event.target as HTMLInputElement).select()"
                  class="mf-input mf-project-icon-input"
                />
                <input
                  id="project-name"
                  v-model="name"
                  type="text"
                  class="mf-input"
                  :placeholder="t('projectModal.namePlaceholder')"
                  ref="nameInput"
                />
              </div>

              <div class="mf-icon-cat-tabs" style="margin-top: 4px; margin-bottom: 2px">
                <button
                  v-for="cat in ICON_CATEGORIES"
                  :key="cat.id"
                  type="button"
                  class="mf-icon-cat-tab"
                  :class="{ active: activeIconCat === cat.id }"
                  @click="activeIconCat = cat.id"
                >
                  {{ ICON_CAT_KEY[cat.id] ? t(ICON_CAT_KEY[cat.id]) : cat.label }}
                </button>
              </div>
              <div class="mf-modal-icon-strip">
                <button
                  v-for="ic in categoryIcons"
                  :key="ic"
                  type="button"
                  class="mf-icon-choice"
                  :class="{ selected: icon === ic }"
                  style="width: 30px"
                  @click="icon = ic"
                >
                  {{ ic }}
                </button>
              </div>
            </div>

            <div class="mf-field">
              <label>{{ t("projectModal.workDirLabel") }}</label>
              <div class="mf-input-with-btn">
                <input
                  v-model="workDir"
                  type="text"
                  class="mf-input"
                  :placeholder="t('projectModal.workDirPlaceholder')"
                />
                <button type="button" class="mf-btn" @click="browseWorkDir">{{ t("common.browse") }}</button>
              </div>
              <div v-if="!workDir.trim() && editingProject?.repoHint" class="mf-muted">
                {{ t("projectModal.repoHintNote", { hint: editingProject.repoHint }) }}
              </div>
            </div>

            <div class="mf-field">
              <div class="mf-label-row">
                <label>{{ t("projectModal.writeDirsLabel") }}</label>
                <button type="button" class="mf-mini-btn" @click="addWorkDirToWritable">
                  {{ t("projectModal.addWriteDir") }}
                </button>
              </div>
              <textarea
                v-model="writeDirsText"
                rows="3"
                class="mf-textarea-field"
                :placeholder="t('projectModal.writeDirsPlaceholder')"
              />
              <div v-if="scopedAllBots.length > 0" class="mf-ops-hint-box" style="margin-top: 6px">
                <div style="font-weight: 600; margin-bottom: 4px">
                  {{ t("projectModal.channelPermTitle") }}
                </div>
                <div
                  v-for="bot in scopedAllBots"
                  :key="`perm_${bot.id}`"
                  class="mf-muted"
                  style="display: flex; justify-content: space-between; gap: 8px; padding: 2px 0"
                >
                  <span>{{ bot.name }}</span>
                  <span>{{ formatDraftChannelPerm(bot) }}</span>
                </div>
              </div>
            </div>

            <div class="mf-field">
              <div class="mf-label-row">
                <label>{{ t("projectModal.modelsTitle") }}</label>
              </div>
              <div v-if="scopedApiBots.length > 0" class="mf-project-models-list">
                <div v-for="bot in scopedApiBots" :key="bot.id" class="mf-project-model-row">
                  <div class="mf-project-model-bot">
                    <BotAvatar :bot-id="bot.id" />
                    <span>{{ bot.name }}</span>
                  </div>
                  <div class="mf-project-model-controls">
                    <select
                      :value="
                        projectModelDrafts[bot.id] === MODEL_INHERIT
                          ? MODEL_INHERIT
                          : isDirect(bot.api!.provider) && isDirectModelDefault(projectModelDrafts[bot.id])
                            ? ''
                            : (bot.api?.cachedModels ?? []).includes(projectModelDrafts[bot.id] || '')
                              ? projectModelDrafts[bot.id]
                              : '__custom__'
                      "
                      class="mf-input mf-project-model-select"
                      @change="
                        (ev) => {
                          const v = (ev.target as HTMLSelectElement).value;
                          if (v !== '__custom__') {
                            projectModelDrafts[bot.id] = v;
                          } else if (projectModelDrafts[bot.id] === MODEL_INHERIT) {
                            projectModelDrafts[bot.id] = bot.api?.model || '';
                          }
                        }
                      "
                    >
                      <option :value="MODEL_INHERIT">
                        {{ t("projectModal.followBotDefault", { label: displayBotModelLabel(bot.api!, locale) }) }}
                      </option>
                      <option v-if="isDirect(bot.api!.provider)" value="">{{ t("header.cliDefaultModel") }}</option>
                      <option
                        v-for="m in bot.api?.cachedModels ?? []"
                        :key="m"
                        :value="m"
                      >
                        {{ m }}
                      </option>
                      <option value="__custom__">{{ t("projectModal.customModel") }}</option>
                    </select>
                    <input
                      v-if="projectModelDrafts[bot.id] !== MODEL_INHERIT"
                      v-model="projectModelDrafts[bot.id]"
                      type="text"
                      class="mf-input mf-project-model-input"
                      :placeholder="isDirect(bot.api!.provider) ? t('header.cliDefaultPlaceholder') : t('header.modelIdPlaceholder')"
                    />
                    <button
                      type="button"
                      class="mf-mini-btn"
                      :disabled="refreshingBotModels[bot.id]"
                      :title="t('common.refresh')"
                      @click="refreshProjectBotModels(bot)"
                    >
                      {{ refreshingBotModels[bot.id] ? "…" : "↻" }}
                    </button>
                  </div>
                </div>
              </div>
              <div v-else class="mf-muted">
                {{ t("projectModal.noDirectApiBots") }}
              </div>
            </div>

            <label v-if="editingProject" class="mf-checkbox-line">
              <input v-model="archived" type="checkbox" />
              <span>{{ t("projectModal.archiveCheck") }}</span>
            </label>
          </div>

          <div class="mf-project-col-right">
            <div class="mf-field mf-project-bg-field">
              <div class="mf-label-row">
                <label for="project-bg-input">{{ t("projectModal.bgLabel") }}</label>
                <span class="mf-muted">{{ t("projectModal.bgMeta", { lines: bgLineCount, chars: bgCharCount }) }}</span>
              </div>
              <textarea
                id="project-bg-input"
                v-model="background"
                class="mf-textarea-field mf-project-bg-textarea"
                :placeholder="t('projectModal.bgPlaceholder')"
              />
              <div class="mf-muted">
                {{ t("projectModal.bgHint") }}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="mf-modal-footer">
        <template v-if="editingProject">
          <button type="button" class="mf-btn" @click="handleExport">{{ t("projectModal.exportJson") }}</button>
          <button type="button" class="mf-btn" @click="handleQuickArchiveToggle">
            {{ editingProject.archived ? `↩ ${t("sidebar.projActionUnarchive")}` : `📦 ${t("sidebar.projActionArchive")}` }}
          </button>
          <button type="button" class="mf-btn danger" @click="handleDeleteProject">
            {{ confirmingDelete ? t("projectModal.confirmDeleteBtn") : `🗑 ${t("common.delete")}` }}
          </button>
        </template>
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="emit('close')">{{ t("common.cancel") }}</button>
        <button type="button" class="mf-btn primary" @click="handleSave">{{ t("common.save") }}</button>
      </div>
    </div>
  </div>
</template>
