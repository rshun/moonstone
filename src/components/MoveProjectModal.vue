<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig, DefaultGroupConfig } from "@/types/workbench";
import { dmChatId } from "@/utils/id";
import { projectIcon } from "@/utils/icons";
import { displayBotModeLabel } from "@/services/apiChat";
import { hasProjectNameConflict, suggestMovedProjectName } from "@/services/workspace";

const store = useWorkbenchStore();
const { t, locale, displayGroupName } = useI18n();

const targetProject = computed(() => store.moveProjectModalTarget);
const open = computed(() => Boolean(targetProject.value));

const destType = ref<"private" | "group">("private");
const selectedBotId = ref("");
const selectedGroupId = ref("");
const draftName = ref("");
const userEditedName = ref(false);
const shareHistory = ref(true);
const resetReadOnly = ref(false);
const nameInputRef = ref<HTMLInputElement | null>(null);

const currentScope = computed(() => targetProject.value?.groupId || "");

const currentLocationLabel = computed(() => {
  const scope = currentScope.value;
  if (!scope) return "";
  if (scope.startsWith("dm:")) {
    const bid = scope.slice("dm:".length);
    const bot = store.bots.find((b) => b.id === bid);
    return t("moveProject.locPrivate", { name: bot?.name || bid });
  }
  const grp = store.groups.find((g) => g.id === scope);
  return t("moveProject.locGroup", { name: grp ? displayGroupName(grp) : scope });
});

const candidatePrivateBots = computed<BotConfig[]>(() => {
  const curBotId = currentScope.value.startsWith("dm:") ? currentScope.value.slice(3) : "";
  const seen = new Set<string>();
  const list: BotConfig[] = [];
  for (const b of [...store.sidebarBots, ...store.enabledModels]) {
    if (!b || b.enabled === false || b.id === curBotId || seen.has(b.id)) continue;
    seen.add(b.id);
    list.push(b);
  }
  return list;
});

const candidateGroups = computed<DefaultGroupConfig[]>(() => {
  const curScope = currentScope.value;
  return store.groups.filter((g) => g.id !== curScope);
});

const selectedScope = computed(() => {
  if (destType.value === "private") {
    return selectedBotId.value ? dmChatId(selectedBotId.value) : "";
  }
  return selectedGroupId.value || "";
});

const existingNamesInTarget = computed<string[]>(() => {
  const proj = targetProject.value;
  const scope = selectedScope.value;
  if (!proj || !scope) return [];
  return store.getScopeProjectNames(scope, proj.id);
});

const origConflictCheck = computed(() => {
  const proj = targetProject.value;
  if (!proj) return { conflict: false, suggestedName: "" };
  return suggestMovedProjectName(proj.name, existingNamesInTarget.value);
});

const draftNameConflict = computed(() => {
  const clean = draftName.value.trim();
  if (!clean) return false;
  return hasProjectNameConflict(clean, existingNamesInTarget.value);
});

const draftSuggestion = computed(() => {
  const base = draftName.value.trim() || targetProject.value?.name || "Project";
  return suggestMovedProjectName(base, existingNamesInTarget.value).suggestedName;
});

const isProjectBusy = computed(() => {
  const proj = targetProject.value;
  return proj ? store.isProjectBusyForMove(proj.id) : false;
});

const hasWriteDirs = computed(() => {
  const proj = targetProject.value;
  return Boolean(proj && proj.writeDirs && proj.writeDirs.length > 0);
});

function syncAutoSuggestedName(): void {
  const proj = targetProject.value;
  if (!proj || userEditedName.value) return;
  const check = origConflictCheck.value;
  draftName.value = check.conflict ? check.suggestedName : proj.name;
}

watch(
  targetProject,
  (proj) => {
    if (!proj) return;
    userEditedName.value = false;
    shareHistory.value = true;
    const isCurrentlyPrivate = proj.groupId.startsWith("dm:");
    if (isCurrentlyPrivate) {
      if (candidatePrivateBots.value.length > 0) {
        destType.value = "private";
      } else if (candidateGroups.value.length > 0) {
        destType.value = "group";
      } else {
        destType.value = "private";
      }
    } else {
      if (candidateGroups.value.length > 0) {
        destType.value = "group";
      } else {
        destType.value = "private";
      }
    }
    selectedBotId.value = candidatePrivateBots.value[0]?.id || "";
    selectedGroupId.value = candidateGroups.value[0]?.id || "";
    resetReadOnly.value = false;
    syncAutoSuggestedName();
    void nextTick(() => nameInputRef.value?.select());
  },
  { immediate: true },
);

watch(selectedScope, () => {
  syncAutoSuggestedName();
});

function switchDestType(next: "private" | "group"): void {
  destType.value = next;
  if (next === "private" && !selectedBotId.value) {
    selectedBotId.value = candidatePrivateBots.value[0]?.id || "";
  }
  if (next === "group" && !selectedGroupId.value) {
    selectedGroupId.value = candidateGroups.value[0]?.id || "";
  }
  syncAutoSuggestedName();
}

function handleNameInput(ev: Event): void {
  userEditedName.value = true;
  draftName.value = (ev.target as HTMLInputElement).value;
}

function applySuggestedName(): void {
  draftName.value = draftSuggestion.value;
  userEditedName.value = false;
}

const canSubmit = computed(() => {
  if (!targetProject.value || !selectedScope.value) return false;
  if (isProjectBusy.value) return false;
  const clean = draftName.value.trim();
  if (!clean || draftNameConflict.value) return false;
  return true;
});

function resolveDestinationDisplayLabel(scope: string): string {
  if (scope.startsWith("dm:")) {
    const bid = scope.slice(3);
    const bot = store.bots.find((b) => b.id === bid);
    return t("moveProject.locPrivate", { name: bot?.name || bid });
  }
  const grp = store.groups.find((g) => g.id === scope);
  return t("moveProject.locGroup", { name: grp ? displayGroupName(grp) : scope });
}

async function handleConfirmMove(): Promise<void> {
  const proj = targetProject.value;
  const scope = selectedScope.value;
  if (!proj || !scope) return;
  const res = await store.moveProjectToScope({
    projectId: proj.id,
    targetScope: scope,
    newName: draftName.value.trim(),
    shareHistory: shareHistory.value,
    resetReadOnly: hasWriteDirs.value ? resetReadOnly.value : false,
  });
  if (!res.ok) {
    if (res.reason === "project_busy") {
      store.showToast(t("moveProject.busyBanner"), 4200);
    } else if (res.reason === "name_conflict" && res.suggestedName) {
      draftName.value = res.suggestedName;
      userEditedName.value = false;
    }
    return;
  }
  const destLabel = resolveDestinationDisplayLabel(scope);
  store.closeMoveProjectModal();
  store.showToast(
    t("moveProject.toastMoved", {
      name: res.project?.name || draftName.value.trim(),
      dest: destLabel,
    }),
    3800,
  );
}
</script>

<template>
  <div v-if="open && targetProject" class="mf-modal-backdrop" @click.self="store.closeMoveProjectModal()">
    <div class="mf-modal mf-modal-move-project" data-testid="move-project-modal">
      <div class="mf-modal-header">
        <h3>{{ t("moveProject.title") }} · {{ projectIcon(targetProject.icon) }} {{ targetProject.name }}</h3>
        <button type="button" class="mf-icon-btn" @click="store.closeMoveProjectModal()">✕</button>
      </div>

      <div class="mf-modal-body mf-move-proj-body">
        <div class="mf-move-proj-current">
          <span>📍</span>
          <span>{{ t("moveProject.currentLocation", { current: currentLocationLabel }) }}</span>
        </div>

        <div v-if="isProjectBusy" class="mf-move-proj-banner danger" role="alert">
          <span>{{ t("moveProject.busyBanner") }}</span>
        </div>

        <div class="mf-field">
          <label>{{ t("moveProject.destTypeLabel") }}</label>
          <div class="mf-move-proj-type-tabs">
            <button
              type="button"
              class="mf-move-proj-type-tab"
              :class="{ active: destType === 'private' }"
              data-testid="move-project-tab-private"
              @click="switchDestType('private')"
            >
              <span>{{ t("moveProject.destTypePrivate") }}</span>
              <span class="mf-muted">({{ candidatePrivateBots.length }})</span>
            </button>
            <button
              type="button"
              class="mf-move-proj-type-tab"
              :class="{ active: destType === 'group' }"
              data-testid="move-project-tab-group"
              @click="switchDestType('group')"
            >
              <span>{{ t("moveProject.destTypeGroup") }}</span>
              <span class="mf-muted">({{ candidateGroups.length }})</span>
            </button>
          </div>
        </div>

        <div v-if="destType === 'private'" class="mf-field">
          <label for="move-proj-bot-select">{{ t("moveProject.destSelectPrivateLabel") }}</label>
          <select
            v-if="candidatePrivateBots.length > 0"
            id="move-proj-bot-select"
            v-model="selectedBotId"
            class="mf-input"
            data-testid="move-project-bot-select"
          >
            <option v-for="b in candidatePrivateBots" :key="b.id" :value="b.id">
              {{ b.avatar || "🤖" }} {{ b.name }}{{ b.api ? ` (${displayBotModeLabel(b.api, locale)})` : "" }}{{ b.inSidebar === false ? t("moveProject.hiddenSidebarTag") : "" }}
            </option>
          </select>
          <div v-else class="mf-muted" style="font-size: 12.5px">
            {{ t("moveProject.noOtherTargets") }}
          </div>
        </div>

        <div v-else class="mf-field">
          <label for="move-proj-group-select">{{ t("moveProject.destSelectGroupLabel") }}</label>
          <select
            v-if="candidateGroups.length > 0"
            id="move-proj-group-select"
            v-model="selectedGroupId"
            class="mf-input"
            data-testid="move-project-group-select"
          >
            <option v-for="g in candidateGroups" :key="g.id" :value="g.id">
              👥 {{ displayGroupName(g) }}
            </option>
          </select>
          <div v-else class="mf-muted" style="font-size: 12.5px">
            {{ t("moveProject.noOtherTargets") }}
          </div>
        </div>

        <div class="mf-field">
          <label for="move-proj-name-input">{{ t("moveProject.projectNameLabel") }}</label>
          <input
            id="move-proj-name-input"
            ref="nameInputRef"
            :value="draftName"
            type="text"
            class="mf-input"
            data-testid="move-project-name-input"
            :placeholder="t('projectModal.namePlaceholder')"
            @input="handleNameInput"
            @keydown.enter.prevent="canSubmit && void handleConfirmMove()"
          />

          <div
            v-if="draftNameConflict"
            class="mf-move-proj-banner danger"
            style="margin-top: 6px"
            data-testid="move-project-conflict-error"
          >
            <span>{{ t("moveProject.conflictBlockingError", { name: draftName.trim() }) }}</span>
            <div>
              <button
                type="button"
                class="mf-mini-btn"
                data-testid="move-project-apply-suggestion-btn"
                @click="applySuggestedName"
              >
                {{ t("moveProject.applySuggestedBtn", { suggested: draftSuggestion }) }}
              </button>
            </div>
          </div>
          <div
            v-else-if="origConflictCheck.conflict"
            class="mf-move-proj-banner warn"
            style="margin-top: 6px"
            data-testid="move-project-conflict-hint"
          >
            <span>
              {{
                t("moveProject.conflictAutoRenamedHint", {
                  orig: targetProject.name,
                  suggested: origConflictCheck.suggestedName,
                })
              }}
            </span>
          </div>
        </div>

        <div class="mf-field">
          <label class="mf-checkbox-line">
            <input
              v-model="shareHistory"
              type="checkbox"
              data-testid="move-project-share-history-check"
            />
            <span>{{ t("moveProject.shareHistoryCheck") }}</span>
          </label>
          <div class="mf-muted" style="font-size: 12px; margin-top: 4px">
            {{ t("moveProject.shareHistoryHint") }}
          </div>
        </div>

        <div v-if="hasWriteDirs" class="mf-move-proj-banner warn">
          <div style="font-weight: 600">{{ t("moveProject.writableWarnTitle") }}</div>
          <label class="mf-checkbox-line" style="margin-top: 2px">
            <input
              v-model="resetReadOnly"
              type="checkbox"
              data-testid="move-project-reset-readonly-check"
            />
            <span>{{ t("moveProject.writableResetCheck") }}</span>
          </label>
        </div>
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="store.closeMoveProjectModal()">
          {{ t("common.cancel") }}
        </button>
        <button
          type="button"
          class="mf-btn primary"
          data-testid="move-project-confirm-btn"
          :disabled="!canSubmit"
          @click="void handleConfirmMove()"
        >
          {{ t("moveProject.confirmBtn") }}
        </button>
      </div>
    </div>
  </div>
</template>
