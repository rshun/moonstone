<script setup lang="ts">
import { diagnostic } from "@/i18n/messages";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import type { PresetModalTarget } from "@/components/PromptPresetModal.vue";
import { useWorkbenchStore } from "@/stores/workbench";
import type {
  BotConfig,
  DefaultGroupConfig,
  EngineTabCategory,
  PeerReplyContextPolicy,
  ProjectItem,
  RequirementItem,
  RequirementStatus,
} from "@/types/workbench";
import { dmChatId } from "@/utils/id";
import { projectIcon } from "@/utils/icons";
import { displayBotModeLabel } from "@/services/apiChat";
import IconPickerPopover from "@/components/IconPickerPopover.vue";
import { useI18n } from "@/i18n";

const emit = defineEmits<{
  (e: "open-model-picker"): void;
  (e: "open-group-modal", group?: DefaultGroupConfig | null): void;
  (e: "open-project-modal", project?: ProjectItem): void;
  (e: "open-import-projects", tab?: "scan" | "bundle"): void;
  (e: "open-settings", tab?: EngineTabCategory | string): void;
  (e: "open-preset-modal", target: PresetModalTarget): void;
}>();

const store = useWorkbenchStore();
const { t, locale, displayGroupName } = useI18n();
const showArchivedProjects = ref<Record<string, boolean>>({});
const foldedBots = ref<Record<string, boolean>>({});
const collapsedProjects = ref<Record<string, boolean>>({});
const openProjectMenuId = ref<string | null>(null);
const confirmingDeleteProjId = ref<string | null>(null);
const confirmingDeleteReqId = ref<string | null>(null);

const iconPickerTarget = ref<
  | { kind: "bot"; id: string }
  | { kind: "project"; id: string }
  | { kind: "topic"; id: string }
  | { kind: "new-topic"; projectId: string }
  | null
>(null);

const creatingReqForProject = ref<string | null>(null);
const newReqTitle = ref("");
const newReqIcon = ref("💬");
const renamingReqId = ref<string | null>(null);
const renameReqTitle = ref("");
const renamingBotId = ref<string | null>(null);
const renameBotTitle = ref("");

type SidebarContextMenuState =
  | { kind: "topic"; x: number; y: number; req: RequirementItem; isPrivate: boolean }
  | { kind: "group"; x: number; y: number; group: DefaultGroupConfig }
  | { kind: "private-bots"; x: number; y: number }
  | { kind: "private-bot-item"; x: number; y: number; bot: BotConfig; scope: string };

const contextMenu = ref<SidebarContextMenuState | null>(null);
const contextMenuRef = ref<HTMLElement | null>(null);
const confirmingDeleteGroupId = ref<string | null>(null);

function clampMenuCoords(x: number, y: number): { x: number; y: number } {
  if (typeof window === "undefined") return { x, y };
  return {
    x: Math.max(8, Math.min(x, window.innerWidth - 230)),
    y: Math.max(8, Math.min(y, window.innerHeight - 280)),
  };
}

function openTopicContextMenu(ev: MouseEvent, req: RequirementItem, isPrivate: boolean): void {
  const pos = clampMenuCoords(ev.clientX, ev.clientY);
  confirmingDeleteGroupId.value = null;
  contextMenu.value = { kind: "topic", x: pos.x, y: pos.y, req, isPrivate };
}

function openGroupContextMenu(ev: MouseEvent, grp: DefaultGroupConfig): void {
  const pos = clampMenuCoords(ev.clientX, ev.clientY);
  confirmingDeleteGroupId.value = null;
  contextMenu.value = { kind: "group", x: pos.x, y: pos.y, group: grp };
}

function openPrivateBotsContextMenu(ev: MouseEvent): void {
  const pos = clampMenuCoords(ev.clientX, ev.clientY);
  confirmingDeleteGroupId.value = null;
  contextMenu.value = { kind: "private-bots", x: pos.x, y: pos.y };
}

function openPrivateBotItemContextMenu(ev: MouseEvent, bot: BotConfig, scope: string): void {
  const pos = clampMenuCoords(ev.clientX, ev.clientY);
  confirmingDeleteGroupId.value = null;
  contextMenu.value = { kind: "private-bot-item", x: pos.x, y: pos.y, bot, scope };
}

function closeContextMenu(): void {
  contextMenu.value = null;
  confirmingDeleteGroupId.value = null;
}

function groupForRequirement(req: RequirementItem): DefaultGroupConfig {
  return store.groups.find((g) => g.id === req.groupId) ?? store.group;
}

function validGroupBotCount(grp: DefaultGroupConfig): number {
  const existing = new Set(store.bots.map((b) => b.id));
  return grp.botIds.filter((id) => existing.has(id)).length;
}

async function handleContextDeleteGroup(grp: DefaultGroupConfig): Promise<void> {
  if (confirmingDeleteGroupId.value !== grp.id) {
    confirmingDeleteGroupId.value = grp.id;
    return;
  }
  closeContextMenu();
  await store.deleteGroup(grp.id);
}

function handleGlobalMouseDown(ev: MouseEvent): void {
  if (!contextMenu.value) return;
  const el = contextMenuRef.value;
  if (el && ev.target instanceof Node && el.contains(ev.target)) return;
  closeContextMenu();
}

function handleGlobalKeydown(ev: KeyboardEvent): void {
  if (ev.key === "Escape" && contextMenu.value) {
    closeContextMenu();
  }
}

onMounted(() => {
  document.addEventListener("mousedown", handleGlobalMouseDown);
  document.addEventListener("keydown", handleGlobalKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("mousedown", handleGlobalMouseDown);
  document.removeEventListener("keydown", handleGlobalKeydown);
});

const botSections = computed(() =>
  store.sidebarBots.map((bot) => {
    const scope = dmChatId(bot.id);
    const allProjects = store.projects.filter((p) => p.groupId === scope);
    return {
      bot,
      scope,
      projects: allProjects.filter((p) => !p.archived || showArchivedProjects.value[scope]),
      hasArchived: allProjects.some((p) => p.archived),
    };
  }),
);

const groupSections = computed(() =>
  store.groups.map((grp) => {
    const scope = grp.id;
    const allProjects = store.projects.filter((p) => p.groupId === scope);
    return {
      bot: null as BotConfig | null,
      grp,
      scope,
      projects: allProjects.filter((p) => !p.archived || showArchivedProjects.value[scope]),
      hasArchived: allProjects.some((p) => p.archived),
    };
  }),
);

const visibleSections = computed(() =>
  store.dmGroupFolded
    ? groupSections.value
    : [
        ...botSections.value.map((sec) => ({ ...sec, grp: null as DefaultGroupConfig | null })),
        ...groupSections.value,
      ],
);

const totalPrivateUnread = computed(() =>
  store.sidebarBots.reduce((sum, bot) => sum + privateUnread(bot.id), 0),
);

function groupUnreadCount(groupId: string): number {
  return store.requirements.reduce(
    (sum, r) => sum + (r.groupId === groupId ? store.unreadByChat[r.chatId] || 0 : 0),
    store.unreadByChat[groupId] || 0,
  );
}

async function openInScope(
  scope: string,
  action: "new" | "import",
  project?: ProjectItem,
  importTab: "scan" | "bundle" = "scan",
) {
  if (store.projectScope !== scope) {
    if (scope.startsWith("dm:")) await store.selectDM(scope.slice(3));
    else await store.selectProjectHome(scope);
  }
  if (store.projectScope !== scope) return;
  if (action === "import") emit("open-import-projects", importTab);
  else emit("open-project-modal", project);
}

function resolvePreferredPrivateBot(): BotConfig | null {
  if (store.activeBot && store.sidebarBots.some((b) => b.id === store.activeBot!.id)) {
    return store.activeBot;
  }
  return store.sidebarBots[0] ?? store.enabledModels[0] ?? null;
}

async function handleTopPrivateAction(
  action: "new" | "import",
  importTab: "scan" | "bundle" = "scan",
): Promise<void> {
  const targetBot = resolvePreferredPrivateBot();
  if (!targetBot) {
    store.showToast(t("sidebar.needModelBeforePrivateProj"));
    emit("open-settings", "models");
    return;
  }
  if (targetBot.inSidebar === false) {
    await store.setModelSidebarVisible(targetBot.id, true);
  }
  await openInScope(dmChatId(targetBot.id), action, undefined, importTab);
}

function reqsForProject(projectId: string): RequirementItem[] {
  return store.requirements.filter((r) => r.projectId === projectId);
}

function privateUnread(botId: string): number {
  const scope = dmChatId(botId);
  return store.requirements.reduce(
    (sum, r) => sum + (r.groupId === scope ? store.unreadByChat[r.chatId] || 0 : 0),
    store.unreadByChat[scope] || 0,
  );
}

function handleProjectHeaderClick(projectId: string, scope: string): void {
  toggleProjectCollapse(projectId);
  openProjectMenuId.value = null;
  confirmingDeleteProjId.value = null;
  iconPickerTarget.value = null;
  void store.clearActiveTarget(scope);
}

function toggleProjectCollapse(projectId: string): void {
  collapsedProjects.value[projectId] = !collapsedProjects.value[projectId];
}

function toggleProjectMenu(projectId: string): void {
  if (openProjectMenuId.value === projectId) {
    openProjectMenuId.value = null;
    confirmingDeleteProjId.value = null;
  } else {
    openProjectMenuId.value = projectId;
    confirmingDeleteProjId.value = null;
  }
  iconPickerTarget.value = null;
}

function toggleProjectIconPicker(projectId: string): void {
  if (iconPickerTarget.value?.kind === "project" && iconPickerTarget.value.id === projectId) {
    iconPickerTarget.value = null;
  } else {
    iconPickerTarget.value = { kind: "project", id: projectId };
  }
}

function toggleBotIconPicker(botId: string): void {
  closeContextMenu();
  openProjectMenuId.value = null;
  if (iconPickerTarget.value?.kind === "bot" && iconPickerTarget.value.id === botId) {
    iconPickerTarget.value = null;
  } else {
    iconPickerTarget.value = { kind: "bot", id: botId };
  }
}

async function selectBotIcon(botId: string, icon: string): Promise<void> {
  const clean = icon.trim();
  if (!clean) return;
  const prev = store.bots.find((b) => b.id === botId)?.avatar || "";
  const ok = await store.updateBotAvatar(botId, clean);
  iconPickerTarget.value = null;
  if (ok) {
    const updated = store.bots.find((b) => b.id === botId);
    if (updated && updated.avatar !== prev) {
      store.showToast(
        t("sidebar.toastBotIconUpdated", { name: updated.name, icon: updated.avatar }),
      );
    }
  }
}

async function handleResetBotIcon(botId: string): Promise<void> {
  closeContextMenu();
  const prev = store.bots.find((b) => b.id === botId)?.avatar || "";
  const ok = await store.resetBotDefaultAvatar(botId);
  if (ok) {
    const updated = store.bots.find((b) => b.id === botId);
    if (updated && updated.avatar !== prev) {
      store.showToast(
        t("sidebar.toastBotIconReset", { name: updated.name, icon: updated.avatar }),
      );
    }
  }
}

function toggleTopicIconPicker(reqId: string): void {
  if (iconPickerTarget.value?.kind === "topic" && iconPickerTarget.value.id === reqId) {
    iconPickerTarget.value = null;
  } else {
    iconPickerTarget.value = { kind: "topic", id: reqId };
  }
}

async function selectProjectIcon(projectId: string, icon: string): Promise<void> {
  if (projectIcon(icon) !== icon) {
    store.showToast(t("projectModal.msg.iconSingleChar"));
    return;
  }
  await store.updateProjectIcon(projectId, icon);
  iconPickerTarget.value = null;
}

async function selectTopicIcon(reqId: string, icon: string): Promise<void> {
  await store.updateRequirement(reqId, { icon });
  iconPickerTarget.value = null;
}

async function openTopicMeetingReport(reqId: string, chatId: string): Promise<void> {
  closeContextMenu();
  await store.selectRequirement(reqId);
  store.openMeetingReportModal({ chatId });
}

async function handleArchiveProject(proj: ProjectItem): Promise<void> {
  openProjectMenuId.value = null;
  confirmingDeleteProjId.value = null;
  await store.toggleProjectArchive(proj.id);
}

async function handleExportProject(proj: ProjectItem): Promise<void> {
  openProjectMenuId.value = null;
  confirmingDeleteProjId.value = null;
  await store.exportProjectToJson(proj.id);
}

async function handleImportTopicToProject(proj: ProjectItem): Promise<void> {
  openProjectMenuId.value = null;
  confirmingDeleteProjId.value = null;
  await store.importTopicFromJson(proj.id);
}

async function handleBindProjectDir(proj: ProjectItem): Promise<void> {
  openProjectMenuId.value = null;
  confirmingDeleteProjId.value = null;
  await store.bindProjectWorkDir(proj.id);
}

function peerPolicyShortLabel(pol: PeerReplyContextPolicy): string {
  if (pol === "full") return t("sidebar.policy.full");
  if (pol === "latest_only") return t("sidebar.policy.latest");
  return t("sidebar.policy.compact");
}

function nextPeerPolicy(cur: PeerReplyContextPolicy): PeerReplyContextPolicy {
  if (cur === "compact") return "full";
  if (cur === "full") return "latest_only";
  return "compact";
}

async function confirmDeleteProject(projectId: string): Promise<void> {
  openProjectMenuId.value = null;
  confirmingDeleteProjId.value = null;
  await store.deleteProject(projectId);
}

async function confirmDeleteRequirement(reqId: string): Promise<void> {
  confirmingDeleteReqId.value = null;
  await store.deleteRequirement(reqId);
}

function botStatusDotClass(botId: string): string {
  const st = store.botRuntime[botId]?.status || "offline";
  return `status-dot status-${st}`;
}

function botStatusLabel(botId: string): string {
  const bot = store.bots.find((b) => b.id === botId);
  const rt = store.botRuntime[botId];
  if (bot?.remoteMissing) {
    return t("engines.remoteMissingBadge");
  }
  if (bot?.api) {
    if (!bot.enabled) return t("common.paused");
    if (rt?.status === "error") return diagnostic(rt.lastError || "") || t("sidebar.botCheckConfig");
    const modelLabel = bot.api.model || t("header.cliDefaultModel");
    return `@${bot.api.handle} · ${rt?.status === "online" ? modelLabel : t("sidebar.botChecking")}`;
  }
  return t("sidebar.botOffline");
}

function startCreateRequirement(projectId: string): void {
  collapsedProjects.value[projectId] = false;
  openProjectMenuId.value = null;
  confirmingDeleteProjId.value = null;
  creatingReqForProject.value = projectId;
  newReqTitle.value = "";
  newReqIcon.value = "💬";
}

async function confirmCreateRequirement(projectId: string): Promise<void> {
  const title = newReqTitle.value.trim();
  if (!title) {
    creatingReqForProject.value = null;
    return;
  }
  const req = await store.createRequirement(projectId, title, newReqIcon.value);
  creatingReqForProject.value = null;
  newReqTitle.value = "";
  iconPickerTarget.value = null;
  await store.selectRequirement(req.id);
}

function startRenameBot(bot: BotConfig): void {
  closeContextMenu();
  renamingBotId.value = bot.id;
  renameBotTitle.value = bot.name;
}

async function confirmRenameBot(botId: string): Promise<void> {
  if (renamingBotId.value !== botId) return;
  const draft = renameBotTitle.value;
  renamingBotId.value = null;
  const prev = store.bots.find((b) => b.id === botId)?.name || "";
  const ok = await store.renameBot(botId, draft);
  if (ok) {
    const next = store.bots.find((b) => b.id === botId)?.name || "";
    if (next && next !== prev) {
      store.showToast(t("sidebar.toastBotRenamed", { name: next }));
    }
  }
}

async function handleResetBotName(botId: string): Promise<void> {
  closeContextMenu();
  const prev = store.bots.find((b) => b.id === botId)?.name || "";
  const ok = await store.resetBotDefaultName(botId);
  if (ok) {
    const next = store.bots.find((b) => b.id === botId)?.name || "";
    if (next && next !== prev) {
      store.showToast(t("sidebar.toastBotNameReset", { name: next }));
    }
  }
}

function startRenameReq(req: RequirementItem): void {
  confirmingDeleteReqId.value = null;
  renamingReqId.value = req.id;
  renameReqTitle.value = req.title;
}

async function confirmRenameReq(reqId: string): Promise<void> {
  if (renameReqTitle.value.trim()) {
    await store.updateRequirement(reqId, { title: renameReqTitle.value.trim() });
  }
  renamingReqId.value = null;
}

function cycleRequirementStatus(req: RequirementItem): void {
  const order: RequirementStatus[] = ["active", "done", "archived"];
  const next = order[(order.indexOf(req.status) + 1) % order.length];
  void store.updateRequirement(req.id, { status: next });
}

function statusBadgeLabel(status: RequirementStatus): string {
  if (status === "done") return t("sidebar.statusDone");
  if (status === "archived") return t("sidebar.statusArchived");
  return t("sidebar.statusActive");
}
</script>

<template>
  <aside class="mf-sidebar">
    <div class="mf-brand">
      <div class="mf-brand-title">
        <span class="mf-brand-emblem" :title="t('sidebar.brandTitle')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M14.2 4.6a7.6 7.6 0 1 0 3.7 13.5 6.4 6.4 0 1 1-3.7-13.5Z"
              fill="currentColor"
              fill-opacity="0.28"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linejoin="round"
            />
            <circle
              cx="13.2"
              cy="12.2"
              r="3.2"
              fill="currentColor"
              fill-opacity="0.92"
            />
            <path
              d="M18.4 5.2l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55.55-1.45Z"
              fill="currentColor"
            />
          </svg>
        </span>
        <span>Moonstone</span>
      </div>
      <div class="mf-brand-actions">
        <button
          type="button"
          class="mf-sidebar-task-btn"
          :class="{
            active: store.taskDrawerOpen,
            urgent:
              store.taskBadgeSummary.unverifiedWriteCount > 0 ||
              store.taskBadgeSummary.pendingApprovalCount > 0,
          }"
          :title="t('tasks.sidebarBtnTitle')"
          data-testid="sidebar-tasks-btn"
          @click="store.toggleTaskDrawer()"
        >
          <span>📋</span>
          <span
            v-if="store.taskBadgeSummary.totalCount > 0"
            class="mf-sidebar-task-count"
            data-testid="sidebar-tasks-badge"
          >
            {{ store.taskBadgeSummary.totalCount }}
          </span>
        </button>
        <button
          type="button"
          class="mf-icon-btn"
          :title="t('sidebar.reconnectAll')"
          @click="store.syncAllConnections()"
        >
          ↻
        </button>
      </div>
    </div>

    <!-- Section 1: Direct Bot Instances (1-on-1 isolated DM & Auto-Discovery) -->
    <div class="mf-section mf-section-grow">
      <div
        class="mf-section-header"
        :title="t('sidebar.foldPrivateTitle')"
        @contextmenu.prevent="openPrivateBotsContextMenu($event)"
      >
        <button
          type="button"
          class="mf-section-collapse-toggle"
          :aria-expanded="!store.dmGroupFolded"
          :title="t('sidebar.foldPrivateTitle')"
          @click="store.toggleDmGroupFolded()"
        >
          <span class="mf-section-chevron">{{ store.dmGroupFolded ? "▸" : "▾" }}</span>
          <span>{{ t("sidebar.privateChats") }}</span>
          <span class="mf-section-count">({{ store.sidebarBots.length }})</span>
          <span v-if="store.dmGroupFolded && totalPrivateUnread > 0" class="mf-unread-pill">
            {{ totalPrivateUnread }}
          </span>
        </button>
        <div class="mf-header-actions">
          <button
            type="button"
            class="mf-mini-btn"
            data-testid="sidebar-private-new-proj-btn"
            :title="t('sidebar.privateNewProjTitle')"
            @click="void handleTopPrivateAction('new')"
          >
            {{ t("sidebar.newProjMini") }}
          </button>
          <button
            type="button"
            class="mf-mini-btn"
            data-testid="sidebar-private-add-btn"
            :title="t('sidebar.addModelBtnTitle')"
            @click="emit('open-settings', 'models')"
          >
            {{ t("sidebar.addBtn") }}
          </button>
        </div>
      </div>
      <div class="mf-conversations">
      <section
        v-for="{ bot, grp, scope, projects, hasArchived } in visibleSections"
        :key="scope"
        :class="{ 'mf-group-section': !bot, 'is-top': !bot && store.dmGroupFolded }"
      >
        <div v-if="bot"
          class="mf-bot-row"
          :class="{
            active: store.activeBot?.id === bot.id,
          }"
          @click="store.selectDM(bot.id)"
          @contextmenu.prevent="openPrivateBotItemContextMenu($event, bot, scope)"
        >
          <button
            v-if="projects.length > 0 || hasArchived"
            class="mf-collapse-btn"
            type="button"
            :aria-expanded="!foldedBots[scope]"
            :aria-label="`${bot.name} ${t('sidebar.privateProjects')}`"
            @click.stop="foldedBots[scope] = !foldedBots[scope]"
          >
            {{ foldedBots[scope] ? "▸" : "▾" }}
          </button>
          <span v-else class="mf-collapse-spacer" aria-hidden="true" />
          <button
            type="button"
            class="mf-bot-avatar-btn"
            data-testid="sidebar-bot-avatar-btn"
            :title="t('sidebar.changeBotIcon')"
            @click.stop="toggleBotIconPicker(bot.id)"
          >
            <BotAvatar class="mf-avatar" :bot-id="bot.id">
              <span :class="botStatusDotClass(bot.id)" />
            </BotAvatar>
          </button>
          <div class="mf-bot-info">
            <div class="mf-bot-name-row">
              <input
                v-if="renamingBotId === bot.id"
                v-model="renameBotTitle"
                type="text"
                class="mf-inline-input mf-bot-rename-input"
                data-testid="sidebar-bot-rename-input"
                autofocus
                @click.stop
                @dblclick.stop
                @keydown.enter.prevent="void confirmRenameBot(bot.id)"
                @keydown.esc.stop="renamingBotId = null"
                @blur="void confirmRenameBot(bot.id)"
              />
              <template v-else>
                <span
                  class="mf-bot-name"
                  :title="t('sidebar.renameBotTitle')"
                  @dblclick.stop="startRenameBot(bot)"
                >
                  {{ bot.name }}
                </span>
                <span class="mf-bot-port">{{ bot.api ? displayBotModeLabel(bot.api, locale) : "" }}</span>
              </template>
            </div>
            <div class="mf-bot-sub" :title="botStatusLabel(bot.id)">{{ botStatusLabel(bot.id) }}</div>
          </div>
          <span v-if="privateUnread(bot.id)" class="mf-unread-pill">
            {{ privateUnread(bot.id) }}
          </span>
          <div class="mf-bot-row-actions" @click.stop>
            <button
              type="button"
              class="mf-row-action"
              data-testid="sidebar-bot-row-new-proj-btn"
              :title="t('sidebar.botRowNewProjTitle')"
              @click="void openInScope(scope, 'new')"
            >
              +
            </button>
            <button
              type="button"
              class="mf-row-action"
              :title="t('sidebar.hideFromSidebarTitle')"
              @click="store.setModelSidebarVisible(bot.id, false)"
            >
              ✕
            </button>
          </div>
        </div>
        <IconPickerPopover
          v-if="bot && iconPickerTarget?.kind === 'bot' && iconPickerTarget.id === bot.id"
          :title="t('sidebar.selectBotIcon')"
          :selected="bot.avatar || '🤖'"
          default-category="ai"
          @select="(ic) => void selectBotIcon(bot.id, ic)"
          @close="iconPickerTarget = null"
        />
      <div
        v-if="!bot || ((projects.length > 0 || hasArchived) && !foldedBots[scope])"
        :class="{ 'mf-private-projects': Boolean(bot) }"
      >
      <div
        v-if="!bot && grp"
        class="mf-section-header clickable"
        :title="t('sidebar.groupHeaderTitle')"
        @click="store.toggleGroupFolded(grp.id)"
        @contextmenu.prevent="openGroupContextMenu($event, grp)"
      >
        <span class="mf-group-title">
          <span class="mf-section-chevron">{{ store.isGroupFolded(grp.id) ? "▸" : "▾" }}</span>
          <span class="mf-group-name" :title="displayGroupName(grp)">👥 {{ displayGroupName(grp) }}</span>
          <span v-if="store.isGroupFolded(grp.id) && groupUnreadCount(grp.id) > 0" class="mf-unread-pill">
            {{ groupUnreadCount(grp.id) }}
          </span>
        </span>
        <div class="mf-header-actions mf-group-header-actions" @click.stop>
          <button
            type="button"
            class="mf-mini-btn"
            data-testid="sidebar-group-members-btn"
            :title="t('sidebar.groupMembersMiniTitle')"
            @click.stop="emit('open-group-modal', grp)"
          >
            {{ t("sidebar.groupMembersMini") }}
          </button>
          <button
            type="button"
            class="mf-mini-btn"
            :title="t('sidebar.newProjectTitle')"
            @click.stop="openInScope(scope, 'new')"
          >
            {{ t("sidebar.newProjMini") }}
          </button>
        </div>
      </div>

      <div v-if="bot || (grp && !store.isGroupFolded(grp.id))" class="mf-tree">
        <div v-for="proj in projects" :key="proj.id" class="mf-project-node">
          <div
            class="mf-project-header"
            :class="{ 'menu-open': openProjectMenuId === proj.id }"
            :title="t('sidebar.projectHeaderTitle')"
            @click="handleProjectHeaderClick(proj.id, scope)"
            @contextmenu.prevent="toggleProjectMenu(proj.id)"
          >
            <span
              class="mf-chevron"
              :title="t('sidebar.collapseTopics')"
            >
              {{ collapsedProjects[proj.id] ? "▸" : "▾" }}
            </span>
            <button
              type="button"
              class="mf-item-icon-btn"
              :title="t('sidebar.changeProjIcon')"
              @click.stop="toggleProjectIconPicker(proj.id)"
            >
              {{ projectIcon(proj.icon) }}
            </button>
            <span class="mf-project-name" :class="{ archived: proj.archived }">
              {{ proj.name }}
            </span>
            <span v-if="reqsForProject(proj.id).length > 0" class="mf-project-count">
              {{ reqsForProject(proj.id).length }}
            </span>
            <button
              v-if="!proj.workDir && proj.repoHint"
              type="button"
              class="mf-row-action mf-bind-dir-btn"
              :title="t('sidebar.bindLocalDirTitle', { hint: proj.repoHint })"
              @click.stop="handleBindProjectDir(proj)"
            >
              📍
            </button>
            <span
              v-if="store.projectLocks[proj.id]"
              class="mf-lock-dot"
              :title="t('sidebar.lockHeldTitle', { title: store.projectLocks[proj.id].requirement_title })"
            >
              🔒
            </span>
            <div class="mf-project-actions" @click.stop>
              <button
                type="button"
                class="mf-row-action"
                :title="t('sidebar.newTopicTitle')"
                @click="startCreateRequirement(proj.id)"
              >
                +
              </button>
              <button
                type="button"
                class="mf-row-action"
                :title="t('sidebar.projMenuTitle')"
                @click="toggleProjectMenu(proj.id)"
              >
                ⋯
              </button>
            </div>
          </div>

          <!-- Project icon picker -->
          <IconPickerPopover
            v-if="iconPickerTarget?.kind === 'project' && iconPickerTarget.id === proj.id"
            :title="t('sidebar.selectProjIcon')"
            :selected="projectIcon(proj.icon)"
            single-icon
            default-category="dev"
            @select="(ic) => selectProjectIcon(proj.id, ic)"
            @close="iconPickerTarget = null"
          />

          <!-- Project Click Action Popover (Archive, Export JSON, Delete, New Topic, Settings) -->
          <div v-if="openProjectMenuId === proj.id" class="mf-project-menu-popover" @click.stop>
            <button
              type="button"
              class="mf-proj-menu-item"
              @click="startCreateRequirement(proj.id)"
            >
              <span>➕</span>
              <span>{{ t("sidebar.projActionNewTopic") }}</span>
            </button>
            <button
              type="button"
              class="mf-proj-menu-item"
              @click="handleImportTopicToProject(proj)"
            >
              <span>📥</span>
              <span>{{ t("sidebar.projActionImportTopic") }}</span>
            </button>
            <button
              type="button"
              class="mf-proj-menu-item"
              @click="handleExportProject(proj)"
            >
              <span>📤</span>
              <span>{{ t("sidebar.projActionExportJson") }}</span>
            </button>
            <button
              v-if="!proj.workDir"
              type="button"
              class="mf-proj-menu-item"
              @click="handleBindProjectDir(proj)"
            >
              <span>📍</span>
              <span>{{ t("sidebar.projActionBindDir") }}</span>
            </button>
            <button
              type="button"
              class="mf-proj-menu-item warn"
              @click="handleArchiveProject(proj)"
            >
              <span>{{ proj.archived ? "↩" : "📦" }}</span>
              <span>{{ proj.archived ? t("sidebar.projActionUnarchive") : t("sidebar.projActionArchive") }}</span>
            </button>
            <button
              type="button"
              class="mf-proj-menu-item"
              @click="
                openProjectMenuId = null;
                confirmingDeleteProjId = null;
                store.openProjectMemoryModal(proj.id);
              "
            >
              <span>🧠</span>
              <span>{{ t("sidebar.projActionMemory") }}</span>
            </button>
            <button
              type="button"
              class="mf-proj-menu-item"
              data-testid="sidebar-proj-move-btn"
              @click="
                openProjectMenuId = null;
                confirmingDeleteProjId = null;
                store.openMoveProjectModal(proj);
              "
            >
              <span>⇄</span>
              <span>{{ t("sidebar.projActionMove") }}</span>
            </button>
            <button
              type="button"
              class="mf-proj-menu-item"
              @click="
                openProjectMenuId = null;
                confirmingDeleteProjId = null;
                openInScope(scope, 'new', proj);
              "
            >
              <span>⚙️</span>
              <span>{{ t("sidebar.projActionSettings") }}</span>
            </button>

            <div v-if="confirmingDeleteProjId === proj.id" class="mf-confirm-strip">
              <span>{{ t("sidebar.projDeleteConfirm") }}</span>
              <div class="mf-confirm-actions">
                <button
                  type="button"
                  class="mf-mini-btn"
                  @click="confirmingDeleteProjId = null"
                >
                  {{ t("common.cancel") }}
                </button>
                <button
                  type="button"
                  class="mf-mini-btn danger"
                  @click="confirmDeleteProject(proj.id)"
                >
                  {{ t("common.confirmDelete") }}
                </button>
              </div>
            </div>
            <button
              v-else
              type="button"
              class="mf-proj-menu-item danger"
              style="grid-column: 1 / -1"
              @click="confirmingDeleteProjId = proj.id"
            >
              <span>🗑️</span>
              <span>{{ t("sidebar.projActionDelete") }}</span>
            </button>
          </div>

          <div v-if="!collapsedProjects[proj.id]" class="mf-req-list">
            <div v-if="creatingReqForProject === proj.id" class="mf-inline-input-row">
              <button
                type="button"
                class="mf-item-icon-btn topic"
                :title="t('sidebar.selectNewTopicIcon')"
                @mousedown.prevent
                @click.stop="
                  iconPickerTarget =
                    iconPickerTarget?.kind === 'new-topic'
                      ? null
                      : { kind: 'new-topic', projectId: proj.id }
                "
              >
                {{ newReqIcon }}
              </button>
              <input
                v-model="newReqTitle"
                type="text"
                class="mf-inline-input"
                :placeholder="t('sidebar.newTopicInputPlaceholder')"
                autofocus
                @keydown.enter.prevent="confirmCreateRequirement(proj.id)"
                @keydown.esc="creatingReqForProject = null"
              />
              <button
                type="button"
                class="mf-mini-btn"
                @mousedown.prevent="confirmCreateRequirement(proj.id)"
              >
                {{ t("common.confirm") }}
              </button>
            </div>

            <IconPickerPopover
              v-if="
                creatingReqForProject === proj.id &&
                iconPickerTarget?.kind === 'new-topic' &&
                iconPickerTarget.projectId === proj.id
              "
              :title="t('sidebar.selectNewTopicIcon')"
              :selected="newReqIcon"
              default-category="topic"
              @select="
                (ic) => {
                  newReqIcon = ic;
                  iconPickerTarget = null;
                }
              "
              @close="iconPickerTarget = null"
            />

            <template v-for="req in reqsForProject(proj.id)" :key="req.id">
              <div
                class="mf-req-row"
                :class="{
                  active:
                    store.activeTarget?.kind === 'requirement' &&
                    store.activeTarget.requirementId === req.id,
                }"
                :title="t('sidebar.reqRowTitle')"
                @click="store.selectRequirement(req.id)"
                @contextmenu.prevent="openTopicContextMenu($event, req, Boolean(bot))"
              >
                <template v-if="renamingReqId === req.id">
                  <input
                    v-model="renameReqTitle"
                    type="text"
                    class="mf-inline-input"
                    autofocus
                    @click.stop
                    @keydown.enter.prevent="confirmRenameReq(req.id)"
                    @keydown.esc="renamingReqId = null"
                    @blur="confirmRenameReq(req.id)"
                  />
                </template>
                <template v-else-if="confirmingDeleteReqId === req.id">
                  <span class="mf-req-title" style="color: var(--danger-text); font-weight: 600">
                    {{ t("sidebar.reqDeleteConfirm", { title: req.title }) }}
                  </span>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    style="padding: 1px 6px; font-size: 11px"
                    @click.stop="confirmingDeleteReqId = null"
                  >
                    {{ t("common.cancel") }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn danger"
                    style="padding: 1px 6px; font-size: 11px"
                    @click.stop="confirmDeleteRequirement(req.id)"
                  >
                    {{ t("common.delete") }}
                  </button>
                </template>
                <template v-else>
                  <button
                    type="button"
                    class="mf-item-icon-btn topic"
                    :title="t('sidebar.changeTopicIcon')"
                    @click.stop="toggleTopicIconPicker(req.id)"
                  >
                    {{ req.icon || "💬" }}
                  </button>
                  <span
                    class="mf-req-title"
                    :title="t('sidebar.renameTopicTitle')"
                    @dblclick.stop="startRenameReq(req)"
                  >
                    {{ req.title }}
                  </span>
                  <button
                    type="button"
                    class="mf-req-status"
                    :class="`req-${req.status}`"
                    :title="t('sidebar.cycleStatusTitle')"
                    @click.stop="cycleRequirementStatus(req)"
                  >
                    {{ statusBadgeLabel(req.status) }}
                  </button>
                  <span v-if="store.unreadByChat[req.chatId]" class="mf-unread-pill">
                    {{ store.unreadByChat[req.chatId] }}
                  </span>
                  <button
                    type="button"
                    class="mf-row-action mf-req-export-btn"
                    :title="t('sidebar.exportTopicJsonTitle')"
                    @click.stop="store.exportTopicToJson(req.id)"
                  >
                    📤
                  </button>
                  <button
                    type="button"
                    class="mf-row-action mf-req-del-btn"
                    :title="t('sidebar.deleteTopicTitle')"
                    @click.stop="confirmingDeleteReqId = req.id"
                  >
                    🗑
                  </button>
                </template>
              </div>

              <!-- Topic icon picker -->
              <IconPickerPopover
                v-if="iconPickerTarget?.kind === 'topic' && iconPickerTarget.id === req.id"
                :title="t('sidebar.changeTopicIcon')"
                :selected="req.icon || '💬'"
                default-category="topic"
                @select="(ic) => selectTopicIcon(req.id, ic)"
                @close="iconPickerTarget = null"
              />
            </template>
          </div>
        </div>

        <label v-if="hasArchived" class="mf-archive-toggle">
          <input v-model="showArchivedProjects[scope]" type="checkbox" />
          <span>{{ t("sidebar.showArchived") }}</span>
        </label>
      </div>
      </div>
      </section>
      </div>
    </div>

    <div class="mf-sidebar-footer">
      <div class="mf-sidebar-footer-left">
        <button
          type="button"
          class="mf-settings-trigger-btn"
          :title="t('sidebar.settingsTooltip')"
          @click="emit('open-settings')"
        >
          <span>⚙️ {{ t("sidebar.settings") }}</span>
        </button>
        <button
          v-if="store.appUpdateInfo?.update_available"
          type="button"
          class="mf-settings-update-btn"
          :class="{ updating: store.installingAppUpdate }"
          data-testid="sidebar-settings-update-btn"
          :aria-label="t('sidebar.autoUpdateIconTooltip', { ver: store.appUpdateInfo.latest_version })"
          :title="t('sidebar.autoUpdateIconTooltip', { ver: store.appUpdateInfo.latest_version })"
          @click="void store.triggerOneClickAppUpdate()"
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M12 16V4" />
            <path d="m7 9 5-5 5 5" />
            <path d="M5 20h14" />
          </svg>
          <span class="mf-settings-update-dot" aria-hidden="true" />
        </button>
      </div>
      <button
        v-if="store.syncConfig.enabled"
        type="button"
        class="mf-sync-pill"
        :class="`sync-${store.syncStatus}`"
        :title="diagnostic(store.syncStatusMessage || '') || store.syncConfig.lastSyncedAt || t('sync.syncNowBtn')"
        @click="store.syncNow('manual')"
      >
        {{
          store.syncStatus === "syncing"
            ? t("sidebar.syncSyncing")
            : store.syncStatus === "warning"
              ? t("sidebar.syncWarning")
              : store.syncStatus === "error"
                ? t("sidebar.syncError")
                : t("sidebar.syncSynced")
        }}
      </button>
    </div>

    <!-- Topic & Group Right-Click Context Menu -->
    <Teleport to="body">
      <div
        v-if="contextMenu"
        ref="contextMenuRef"
        class="mf-context-menu"
        :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
        @click.stop
      >
        <template v-if="contextMenu.kind === 'topic'">
          <div class="mf-context-menu-head">
            {{ contextMenu.req.icon || "💬" }} {{ contextMenu.req.title }}
          </div>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void store.insertContextDivider(contextMenu.req.chatId);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.newCtx") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              emit('open-preset-modal', {
                scope: 'topic',
                chatId: contextMenu.req.chatId,
                title: contextMenu.req.title,
              });
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.preset") }}</span>
            <span class="mf-context-menu-state">
              {{ store.chatSystemPrompts[contextMenu.req.chatId]?.trim() ? t("sidebar.menu.presetSet") : t("common.default") }}
            </span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void store.toggleChatProjectBackground(contextMenu.req.chatId);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.topicBg") }}</span>
            <span class="mf-context-menu-state">
              {{ store.isChatProjectBackgroundEnabled(contextMenu.req.chatId) ? t("common.on") : t("common.off") }}
            </span>
          </button>
          <button
            v-if="!contextMenu.isPrivate || store.isGroupContextShared(contextMenu.req.chatId)"
            type="button"
            class="mf-context-menu-item"
            @click="
              void store.toggleChatGroupContext(contextMenu.req.chatId);
              closeContextMenu();
            "
          >
            <span>{{ contextMenu.isPrivate ? t("sidebar.menu.privateTopicShare") : t("sidebar.menu.topicShare") }}</span>
            <span class="mf-context-menu-state">
              {{ store.isGroupContextShared(contextMenu.req.chatId) ? t("common.on") : t("common.off") }}
            </span>
          </button>
          <button
            v-if="!contextMenu.isPrivate && store.isGroupContextShared(contextMenu.req.chatId)"
            type="button"
            class="mf-context-menu-item"
            :title="t('sidebar.menu.topicPeerPolicyTitle')"
            @click="
              void store.setPeerReplyPolicy(
                contextMenu.req.chatId,
                nextPeerPolicy(store.getEffectivePeerReplyPolicy(contextMenu.req.chatId)),
              );
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.topicPeerPolicy") }}</span>
            <span class="mf-context-menu-state">
              {{ peerPolicyShortLabel(store.getEffectivePeerReplyPolicy(contextMenu.req.chatId)) }}
            </span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              store.openProjectMemoryModal(contextMenu.req.projectId);
              closeContextMenu();
            "
          >
            <span>🧠 {{ t("sidebar.projActionMemory") }}</span>
            <span class="mf-context-menu-state">
              {{ store.getMemoriesForProject(contextMenu.req.projectId).filter((m) => m.status === "active").length }}
            </span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="void openTopicMeetingReport(contextMenu.req.id, contextMenu.req.chatId)"
          >
            <span>{{ t("sidebar.menu.topicReport") }}</span>
          </button>
          <div class="mf-context-menu-sep" />
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void store.exportTopicToMarkdown(contextMenu.req.id);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.topicExportMd") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void store.exportTopicToJson(contextMenu.req.id);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.topicExportJson") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void store.importTopicFromJson(contextMenu.req.projectId);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.topicImportJson") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void store.exportProjectToJson(contextMenu.req.projectId);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.topicExportProjJson") }}</span>
          </button>
          <button
            v-if="!contextMenu.isPrivate"
            type="button"
            class="mf-context-menu-item"
            @click="
              emit('open-group-modal', groupForRequirement(contextMenu.req));
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.groupManageBots") }}</span>
            <span class="mf-context-menu-state">{{ validGroupBotCount(groupForRequirement(contextMenu.req)) }}</span>
          </button>
        </template>

        <template v-else-if="contextMenu.kind === 'private-bots'">
          <div class="mf-context-menu-head">{{ t("sidebar.privateChats") }}</div>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void handleTopPrivateAction('new');
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.privateNewProject") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void handleTopPrivateAction('import', 'scan');
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.privateScanProjects") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void handleTopPrivateAction('import', 'bundle');
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.privateImportBundle") }}</span>
          </button>
          <div class="mf-context-menu-sep" />
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              emit('open-settings', 'models');
              closeContextMenu();
            "
          >
            <span>⚙️ {{ t("picker.footerSettingsLink") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            :title="t('onboard.sidebarBtnTitle')"
            @click="
              store.openOnboardingWizard();
              closeContextMenu();
            "
          >
            <span>{{ t("onboard.sidebarBtn") }}</span>
          </button>
        </template>

        <template v-else-if="contextMenu.kind === 'private-bot-item'">
          <div class="mf-context-menu-head">
            {{ contextMenu.bot.avatar || "🤖" }} {{ contextMenu.bot.name }}
          </div>
          <button
            type="button"
            class="mf-context-menu-item"
            data-testid="sidebar-menu-rename-bot-btn"
            @click="startRenameBot(contextMenu.bot)"
          >
            <span>{{ t("sidebar.menu.privateRenameBot") }}</span>
          </button>
          <button
            v-if="store.isBotNameCustomized(contextMenu.bot.id)"
            type="button"
            class="mf-context-menu-item"
            data-testid="sidebar-menu-reset-bot-name-btn"
            @click="void handleResetBotName(contextMenu.bot.id)"
          >
            <span>{{ t("sidebar.menu.privateResetBotName") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            data-testid="sidebar-menu-change-bot-icon-btn"
            @click="toggleBotIconPicker(contextMenu.bot.id)"
          >
            <span>{{ t("sidebar.menu.privateChangeBotIcon") }}</span>
          </button>
          <button
            v-if="store.isBotAvatarCustomized(contextMenu.bot.id)"
            type="button"
            class="mf-context-menu-item"
            data-testid="sidebar-menu-reset-bot-icon-btn"
            @click="void handleResetBotIcon(contextMenu.bot.id)"
          >
            <span>{{ t("sidebar.menu.privateResetBotIcon") }}</span>
          </button>
          <div class="mf-context-menu-sep" />
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void openInScope(contextMenu.scope, 'new');
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.privateNewProject") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void openInScope(contextMenu.scope, 'import', undefined, 'scan');
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.privateScanProjects") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void openInScope(contextMenu.scope, 'import', undefined, 'bundle');
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.privateImportBundle") }}</span>
          </button>
          <div class="mf-context-menu-sep" />
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void store.setModelSidebarVisible(contextMenu.bot.id, false);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.privateHideBot") }}</span>
          </button>
        </template>

        <template v-else-if="contextMenu.kind === 'group'">
          <div class="mf-context-menu-head">👥 {{ displayGroupName(contextMenu.group) }}</div>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              emit('open-preset-modal', {
                scope: 'group',
                groupId: contextMenu.group.id,
                title: displayGroupName(contextMenu.group),
              });
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.preset") }}</span>
            <span class="mf-context-menu-state">
              {{ store.chatSystemPrompts[contextMenu.group.id]?.trim() ? t("sidebar.menu.presetSet") : t("common.default") }}
            </span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void store.toggleGroupProjectBackground(contextMenu.group.id);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.topicBg") }}</span>
            <span class="mf-context-menu-state">
              {{ store.includeProjectBgByChat[contextMenu.group.id] ? t("common.on") : t("common.off") }}
            </span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void store.toggleGroupShareContext(contextMenu.group.id);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.groupShare") }}</span>
            <span class="mf-context-menu-state">
              {{ store.shareGroupContextByChat[contextMenu.group.id] === true ? t("common.on") : t("common.off") }}
            </span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            :title="t('sidebar.menu.groupPeerPolicyTitle')"
            @click="
              void store.setPeerReplyPolicy(
                contextMenu.group.id,
                nextPeerPolicy(store.peerReplyPolicyByChat[contextMenu.group.id] || store.peerReplyContextPolicy),
              );
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.groupPeerPolicy") }}</span>
            <span class="mf-context-menu-state">
              {{ peerPolicyShortLabel(store.peerReplyPolicyByChat[contextMenu.group.id] || store.peerReplyContextPolicy) }}
            </span>
          </button>
          <div class="mf-context-menu-sep" />
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void openInScope(contextMenu.group.id, 'import', undefined, 'bundle');
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.groupImportBundle") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void openInScope(contextMenu.group.id, 'import', undefined, 'scan');
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.groupScanProjects") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              void store.exportGroupProjectsToJson(contextMenu.group.id);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.groupExport") }}</span>
          </button>
          <div class="mf-context-menu-sep" />
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              emit('open-group-modal', null);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.groupNewCustom") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="
              emit('open-group-modal', contextMenu.group);
              closeContextMenu();
            "
          >
            <span>{{ t("sidebar.menu.groupEditSettings") }}</span>
            <span class="mf-context-menu-state">{{ validGroupBotCount(contextMenu.group) }}</span>
          </button>
          <button
            v-if="store.groups.length > 1"
            type="button"
            class="mf-context-menu-item danger"
            @click="void handleContextDeleteGroup(contextMenu.group)"
          >
            <span>
              {{
                confirmingDeleteGroupId === contextMenu.group.id
                  ? t("sidebar.menu.groupDeleteConfirm", { name: displayGroupName(contextMenu.group) })
                  : t("sidebar.menu.groupDelete")
              }}
            </span>
          </button>
        </template>
      </div>
    </Teleport>
  </aside>
</template>
