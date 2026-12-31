<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type { DefaultGroupConfig, EngineTabCategory, ProjectItem } from "@/types/workbench";
import Sidebar from "@/components/Sidebar.vue";
import ChatHeader from "@/components/ChatHeader.vue";
import MessageList from "@/components/MessageList.vue";
import Composer from "@/components/Composer.vue";
import SearchDrawer from "@/components/SearchDrawer.vue";
import TaskDrawer from "@/components/TaskDrawer.vue";
import GroupSettingsModal from "@/components/GroupSettingsModal.vue";
import ProjectModal from "@/components/ProjectModal.vue";
import MoveProjectModal from "@/components/MoveProjectModal.vue";
import ImportProjectsModal from "@/components/ImportProjectsModal.vue";
import LightboxModal from "@/components/LightboxModal.vue";
import AppUpdateModal from "@/components/AppUpdateModal.vue";
import ExternalSendConfirmModal from "@/components/ExternalSendConfirmModal.vue";
import SafetyGateModal from "@/components/SafetyGateModal.vue";
import QuickSwitchModal from "@/components/QuickSwitchModal.vue";
import SettingsModal from "@/components/SettingsModal.vue";
import PromptPresetModal, { type PresetModalTarget } from "@/components/PromptPresetModal.vue";
import AppContextMenu from "@/components/AppContextMenu.vue";
import MeetingReportModal from "@/components/MeetingReportModal.vue";
import ProjectMemoryModal from "@/components/ProjectMemoryModal.vue";
import JudgeModal from "@/components/JudgeModal.vue";
import PeerReviewModal from "@/components/PeerReviewModal.vue";
import PeerReviewFixDraftModal from "@/components/PeerReviewFixDraftModal.vue";
import DocExtractModal from "@/components/DocExtractModal.vue";
import AiOnboardingModal from "@/components/AiOnboardingModal.vue";

const store = useWorkbenchStore();
const { t } = useI18n();

const SIDEBAR_WIDTH_STORAGE_KEY = "moonstone_sidebar_width";
const LEGACY_SIDEBAR_WIDTH_STORAGE_KEY = "mayflower_sidebar_width";
const SIDEBAR_COLLAPSED_STORAGE_KEY = "moonstone_sidebar_collapsed";
const LEGACY_SIDEBAR_COLLAPSED_STORAGE_KEY = "mayflower_sidebar_collapsed";
const SIDEBAR_DEFAULT_WIDTH = 272;
const SIDEBAR_MIN_WIDTH = 200;
const SIDEBAR_MAX_WIDTH = 480;

function readInitialSidebarWidth(): number {
  if (typeof window === "undefined") return SIDEBAR_DEFAULT_WIDTH;
  const stored =
    window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY) ??
    window.localStorage.getItem(LEGACY_SIDEBAR_WIDTH_STORAGE_KEY);
  const raw = Number(stored);
  if (!Number.isFinite(raw) || raw < SIDEBAR_MIN_WIDTH) return SIDEBAR_DEFAULT_WIDTH;
  return Math.min(SIDEBAR_MAX_WIDTH, Math.round(raw));
}

function readInitialSidebarCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  const stored =
    window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) ??
    window.localStorage.getItem(LEGACY_SIDEBAR_COLLAPSED_STORAGE_KEY);
  return stored === "1";
}

const sidebarWidth = ref(readInitialSidebarWidth());
const sidebarCollapsed = ref(readInitialSidebarCollapsed());
const isResizingSidebar = ref(false);
let resizeStartX = 0;
let resizeStartWidth = SIDEBAR_DEFAULT_WIDTH;

function toggleSidebar(): void {
  sidebarCollapsed.value = !sidebarCollapsed.value;
  if (typeof window !== "undefined") {
    window.localStorage.setItem(
      SIDEBAR_COLLAPSED_STORAGE_KEY,
      sidebarCollapsed.value ? "1" : "0",
    );
  }
}

function resetSidebarWidth(): void {
  sidebarWidth.value = SIDEBAR_DEFAULT_WIDTH;
  if (typeof window !== "undefined") {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(SIDEBAR_DEFAULT_WIDTH));
  }
}

function handleSidebarResizeMove(ev: MouseEvent): void {
  if (!isResizingSidebar.value) return;
  const next = Math.max(
    SIDEBAR_MIN_WIDTH,
    Math.min(SIDEBAR_MAX_WIDTH, Math.round(resizeStartWidth + (ev.clientX - resizeStartX))),
  );
  sidebarWidth.value = next;
}

function stopSidebarResize(): void {
  if (!isResizingSidebar.value) return;
  isResizingSidebar.value = false;
  document.removeEventListener("mousemove", handleSidebarResizeMove);
  document.removeEventListener("mouseup", stopSidebarResize);
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
  if (typeof window !== "undefined") {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth.value));
  }
}

function startSidebarResize(ev: MouseEvent): void {
  if (ev.button !== 0 || sidebarCollapsed.value) return;
  ev.preventDefault();
  resizeStartX = ev.clientX;
  resizeStartWidth = sidebarWidth.value;
  isResizingSidebar.value = true;
  document.body.style.userSelect = "none";
  document.body.style.cursor = "col-resize";
  document.addEventListener("mousemove", handleSidebarResizeMove);
  document.addEventListener("mouseup", stopSidebarResize);
}

const searchOpen = ref(false);

function handleToggleSearchDrawer(): void {
  const next = !searchOpen.value;
  searchOpen.value = next;
  if (next && store.taskDrawerOpen) {
    store.closeTaskDrawer();
  }
}

function handleToggleTaskDrawer(): void {
  if (!store.taskDrawerOpen && searchOpen.value) {
    searchOpen.value = false;
  }
  store.toggleTaskDrawer();
}

watch(
  () => store.taskDrawerOpen,
  (isOpen) => {
    if (isOpen && searchOpen.value) {
      searchOpen.value = false;
    }
  },
);
const groupModalOpen = ref(false);
const editingGroup = ref<DefaultGroupConfig | null>(null);

function openGroupModal(targetGroup?: DefaultGroupConfig | null): void {
  editingGroup.value = targetGroup ?? null;
  groupModalOpen.value = true;
}
const projectModalOpen = ref(false);
const editingProject = ref<ProjectItem | null>(null);
const importModalOpen = ref(false);
const importModalTab = ref<"scan" | "bundle">("scan");
const quickSwitchOpen = ref(false);

function openImportProjects(tab?: "scan" | "bundle"): void {
  importModalTab.value = tab || "scan";
  importModalOpen.value = true;
}
const settingsModalOpen = ref(false);
const settingsInitialTab = ref<string | null>(null);
const presetModalTarget = ref<PresetModalTarget | null>(null);

watch(
  () => store.settingsOpenRequest?.seq,
  (seq) => {
    if (!seq) return;
    settingsInitialTab.value = store.settingsOpenRequest?.tab || "models";
    settingsModalOpen.value = true;
  },
);

function openSettingsAtTab(tab?: EngineTabCategory | string): void {
  if (tab) {
    settingsInitialTab.value = tab;
    store.requestOpenSettings(tab);
  } else {
    settingsInitialTab.value = null;
  }
  settingsModalOpen.value = true;
}

function openProjectModal(project?: ProjectItem): void {
  editingProject.value = project || null;
  projectModalOpen.value = true;
}

function matchesShortcutBinding(ev: KeyboardEvent, binding: string): boolean {
  const parts = binding
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return false;
  const needCtrl = parts.includes("ctrl") || parts.includes("cmd") || parts.includes("meta") || parts.includes("commandorcontrol");
  const needShift = parts.includes("shift");
  const needAlt = parts.includes("alt") || parts.includes("option");
  const keyPart = parts.find(
    (p) => !["ctrl", "cmd", "meta", "commandorcontrol", "shift", "alt", "option"].includes(p),
  );
  if (!keyPart) return false;
  if (needCtrl !== Boolean(ev.ctrlKey || ev.metaKey)) return false;
  if (needShift !== Boolean(ev.shiftKey)) return false;
  if (needAlt !== Boolean(ev.altKey)) return false;
  const evKey = ev.key.toLowerCase();
  if (keyPart === "=" || keyPart === "+") {
    return evKey === "=" || evKey === "+" || ev.code === "NumpadAdd";
  }
  if (keyPart === "-") {
    return evKey === "-" || ev.code === "NumpadSubtract";
  }
  if (keyPart === "0") {
    return evKey === "0" || ev.code === "Numpad0";
  }
  if (keyPart === "\\") {
    return evKey === "\\" || evKey === "、" || ev.code === "Backslash";
  }
  if (keyPart === ",") {
    return evKey === "," || evKey === "，" || ev.code === "Comma";
  }
  if (keyPart === "space") {
    return evKey === " " || ev.code === "Space";
  }
  return evKey === keyPart;
}

function handleGlobalKeydown(ev: KeyboardEvent): void {
  const target = ev.target as HTMLElement | null;
  if (target?.dataset?.shortcutCapture === "1") return;
  const getBinding = (id: string) =>
    store.customShortcuts[id] || store.DEFAULT_APP_SHORTCUTS[id] || "";
  if (matchesShortcutBinding(ev, getBinding("openSettings"))) {
    ev.preventDefault();
    if (settingsModalOpen.value) {
      settingsModalOpen.value = false;
    } else {
      openSettingsAtTab();
    }
    return;
  }
  if (matchesShortcutBinding(ev, getBinding("quickSwitch"))) {
    ev.preventDefault();
    quickSwitchOpen.value = !quickSwitchOpen.value;
    return;
  }
  if (matchesShortcutBinding(ev, getBinding("zoomIn"))) {
    ev.preventDefault();
    void store.adjustUiZoom(0.05);
    return;
  }
  if (matchesShortcutBinding(ev, getBinding("zoomOut"))) {
    ev.preventDefault();
    void store.adjustUiZoom(-0.05);
    return;
  }
  if (matchesShortcutBinding(ev, getBinding("zoomReset"))) {
    ev.preventDefault();
    void store.resetUiZoomAuto();
    return;
  }
  if (matchesShortcutBinding(ev, getBinding("toggleSidebar"))) {
    ev.preventDefault();
    toggleSidebar();
  }
}

onMounted(() => {
  void store.bootstrap();
  document.addEventListener("keydown", handleGlobalKeydown);
});

onBeforeUnmount(() => {
  stopSidebarResize();
  document.removeEventListener("keydown", handleGlobalKeydown);
});
</script>

<template>
  <div class="mf-shell">
    <Sidebar
      :class="{ 'is-collapsed': sidebarCollapsed }"
      :style="sidebarCollapsed ? undefined : { width: `${sidebarWidth}px` }"
      @open-model-picker="openSettingsAtTab('models')"
      @open-group-modal="openGroupModal"
      @open-project-modal="openProjectModal"
      @open-import-projects="openImportProjects"
      @open-settings="(tab) => openSettingsAtTab(tab)"
      @open-preset-modal="(t) => (presetModalTarget = t)"
    />
    <div
      v-if="!sidebarCollapsed"
      class="mf-sidebar-resizer"
      :class="{ dragging: isResizingSidebar }"
      :title="t('sidebar.resizeTitle')"
      @mousedown="startSidebarResize"
      @dblclick="resetSidebarWidth"
    />

    <main class="mf-main">
      <div
        v-if="store.activeWorkspaceCopy"
        class="mf-isolated-copy-banner"
        role="status"
        data-testid="isolated-copy-banner"
      >
        <div class="mf-isolated-copy-banner-main">
          <span class="mf-isolated-copy-badge">{{ t("backup.isolatedStatusBadge") }}</span>
          <div class="mf-isolated-copy-text">
            <strong>{{ t("backup.workspaceBannerTitle", { label: store.activeWorkspaceCopy.label }) }}</strong>
            <span>{{ t("backup.workspaceBannerDesc") }}</span>
          </div>
        </div>
        <div class="mf-isolated-copy-actions">
          <button
            type="button"
            class="mf-mini-btn"
            @click="openSettingsAtTab('backup')"
          >
            {{ t("backup.openBackupSettingsBtn") }}
          </button>
          <button
            type="button"
            class="mf-mini-btn primary"
            @click="store.switchWorkspaceCopy(null)"
          >
            {{ t("backup.returnToPrimaryBtn") }}
          </button>
        </div>
      </div>

      <div
        v-if="store.unverifiedWriteRecords.length > 0"
        class="mf-unverified-write-banner"
        role="alert"
        data-testid="unverified-write-alert-banner"
      >
        <div class="mf-unverified-write-banner-main">
          <span class="mf-unverified-write-badge">{{ t("tasks.bannerBadge") }}</span>
          <span>
            {{
              t("tasks.bannerDesc", {
                count: store.unverifiedWriteRecords.length,
              })
            }}
          </span>
        </div>
        <button
          type="button"
          class="mf-mini-btn primary"
          data-testid="unverified-write-banner-btn"
          @click="store.openTaskDrawer()"
        >
          {{ t("tasks.bannerReviewBtn") }}
        </button>
      </div>

      <ChatHeader
        :sidebar-collapsed="sidebarCollapsed"
        @toggle-sidebar="toggleSidebar"
        @toggle-search="handleToggleSearchDrawer"
        @toggle-tasks="handleToggleTaskDrawer"
        @open-project-modal="openProjectModal"
        @open-quick-switch="quickSwitchOpen = true"
      />

      <div class="mf-workspace-body">
        <div class="mf-chat-column">
          <MessageList
            @open-project-modal="openProjectModal()"
            @open-import-projects="openImportProjects()"
          />
          <Composer @open-group-modal="openGroupModal(store.group)" />
        </div>
        <SearchDrawer :open="searchOpen" @close="searchOpen = false" />
        <TaskDrawer :open="store.taskDrawerOpen" @close="store.closeTaskDrawer()" />
      </div>
    </main>

    <GroupSettingsModal
      :open="groupModalOpen"
      :editing-group="editingGroup"
      @close="groupModalOpen = false"
    />
    <ProjectModal
      :open="projectModalOpen"
      :editing-project="editingProject"
      @close="projectModalOpen = false"
      @switch-to-import="
        projectModalOpen = false;
        openImportProjects('scan');
      "
    />
    <MoveProjectModal />
    <ImportProjectsModal
      :open="importModalOpen"
      :initial-tab="importModalTab"
      @close="importModalOpen = false"
      @switch-to-new="
        importModalOpen = false;
        openProjectModal();
      "
    />
    <LightboxModal />
    <QuickSwitchModal :open="quickSwitchOpen" @close="quickSwitchOpen = false" />
    <SettingsModal
      :open="settingsModalOpen"
      :initial-tab="settingsInitialTab"
      @close="settingsModalOpen = false"
    />
    <PromptPresetModal
      :open="Boolean(presetModalTarget)"
      :target="presetModalTarget"
      @close="presetModalTarget = null"
    />
    <MeetingReportModal />
    <ProjectMemoryModal />
    <JudgeModal />
    <PeerReviewModal />
    <PeerReviewFixDraftModal />
    <DocExtractModal />
    <AiOnboardingModal />
    <ExternalSendConfirmModal />
    <SafetyGateModal />
    <AppUpdateModal />

    <div v-if="store.toastMessage" class="mf-toast">{{ store.toastMessage }}</div>
    <AppContextMenu />
  </div>
</template>
