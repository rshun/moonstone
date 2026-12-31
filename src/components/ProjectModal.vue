<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n, type I18nKey } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig, ProjectItem } from "@/types/workbench";
import { pickLocalDirectory } from "@/utils/nativeBridge";
import { ICON_CATEGORIES, projectIcon } from "@/utils/icons";
import { displayBotModeLabel } from "@/services/apiChat";
import { evaluateChannelWriteScope, isSameOrAncestorPath } from "@/services/channelPermissions";

const props = defineProps<{ open: boolean; editingProject?: ProjectItem | null }>();
const emit = defineEmits<{
  (e: "close"): void;
  (e: "switch-to-import"): void;
}>();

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
const allowCliWrite = ref(false);
const archived = ref(false);
const confirmingDelete = ref(false);

const targetScope = computed(() => props.editingProject?.groupId ?? store.projectScope);
const modalScopeLabel = computed(() => {
  const scope = targetScope.value;
  if (scope.startsWith("dm:")) {
    const bot = store.bots.find((b) => b.id === scope.slice(3));
    return bot?.name || store.activeBot?.name || "AI";
  }
  const grp = store.groups.find((g) => g.id === scope) ?? store.group;
  return displayGroupName(grp);
});
const isCreatingPrivateProject = computed(
  () => !props.editingProject && targetScope.value.startsWith("dm:"),
);
const privateCandidateBots = computed<BotConfig[]>(() => {
  const base = store.sidebarBots.length > 0 ? [...store.sidebarBots] : [...store.enabledModels];
  if (targetScope.value.startsWith("dm:")) {
    const curId = targetScope.value.slice(3);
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
}
const scopedAllBots = computed<BotConfig[]>(() => {
  if (targetScope.value.startsWith("dm:")) {
    const botId = targetScope.value.slice(3);
    const bot = store.bots.find((b) => b.id === botId);
    return bot ? [bot] : [];
  }
  const grp = store.groups.find((g) => g.id === targetScope.value);
  if (grp) {
    const allowed = new Set(grp.botIds);
    return store.bots.filter((b) => allowed.has(b.id) && b.enabled);
  }
  return store.groupBots;
});

const draftWriteDirsList = computed<string[]>(() => {
  const cleanDir = workDir.value.trim();
  return allowCliWrite.value && cleanDir ? [cleanDir] : [];
});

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
      const cleanRoot = props.editingProject.workDir.trim();
      allowCliWrite.value = Boolean(
        cleanRoot &&
          props.editingProject.writeDirs.some(
            (d) => d.trim() === cleanRoot || isSameOrAncestorPath(d.trim(), cleanRoot),
          ),
      );
      archived.value = props.editingProject.archived;
    } else {
      name.value = "";
      icon.value = "🧭";
      workDir.value = "";
      background.value = "";
      allowCliWrite.value = false;
      archived.value = false;
    }
    activeIconCat.value = ICON_CATEGORIES.find((cat) => cat.icons.includes(icon.value))?.id ?? "dev";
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

async function handleSave(): Promise<void> {
  if (icon.value.trim() && projectIcon(icon.value) !== icon.value.trim()) {
    store.showToast(t("projectModal.msg.iconSingleChar"));
    return;
  }
  if (!name.value.trim()) {
    store.showToast(t("projectModal.msg.nameRequired"));
    return;
  }
  await store.saveProject({
    id: props.editingProject?.id,
    name: name.value.trim(),
    icon: icon.value.trim() || "📁",
    workDir: workDir.value.trim(),
    background: background.value.trim(),
    writeDirs: draftWriteDirsList.value,
    archived: archived.value,
  });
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
          {{ modalScopeLabel }}
        </h3>
        <div style="display: inline-flex; align-items: center; gap: 8px">
          <button
            v-if="!editingProject"
            type="button"
            class="mf-mini-btn"
            data-testid="project-modal-switch-import-btn"
            @click="emit('switch-to-import')"
          >
            {{ t("projectModal.switchToImportBtn") }}
          </button>
          <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
        </div>
      </div>

      <div class="mf-modal-body mf-project-modal-body">
        <div class="mf-project-modal-grid">
          <div class="mf-project-col-left">
            <div
              v-if="isCreatingPrivateProject && privateCandidateBots.length > 0"
              class="mf-modal-private-bot-bar"
            >
              <label for="project-private-bot-select" style="font-size: 12px; font-weight: 650">
                {{ t("projectModal.privateBotLabel") }}
              </label>
              <select
                id="project-private-bot-select"
                class="mf-input"
                data-testid="project-modal-bot-select"
                :value="targetScope.slice(3)"
                @change="void handlePrivateBotChange(($event.target as HTMLSelectElement).value)"
              >
                <option v-for="b in privateCandidateBots" :key="b.id" :value="b.id">
                  {{ b.avatar || "🤖" }} {{ b.name }}{{ b.api ? ` (${displayBotModeLabel(b.api, locale)})` : "" }}
                </option>
              </select>
              <div class="mf-muted" style="font-size: 11.5px">
                {{ t("projectModal.privateBotHint") }}
              </div>
            </div>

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
              <label class="mf-checkbox-line">
                <input
                  v-model="allowCliWrite"
                  type="checkbox"
                  :disabled="!workDir.trim()"
                />
                <span>{{ t("projectModal.allowCliWriteCheck") }}</span>
              </label>
              <div class="mf-muted" style="font-size: 12px; margin-top: 4px">
                {{ t("projectModal.allowCliWriteHint") }}
              </div>
              <div v-if="scopedAllBots.length > 0" class="mf-ops-hint-box" style="margin-top: 8px">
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
          <button
            type="button"
            class="mf-btn"
            data-testid="project-modal-move-btn"
            @click="
              store.openMoveProjectModal(editingProject);
              emit('close');
            "
          >
            {{ t("projectModal.moveBtn") }}
          </button>
          <button
            type="button"
            class="mf-btn"
            @click="
              store.openProjectMemoryModal(editingProject.id);
              emit('close');
            "
          >
            {{
              t("projectModal.openMemoryBtn", {
                count: store.getMemoriesForProject(editingProject.id).filter((m) => m.status === "active").length,
              })
            }}
          </button>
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
