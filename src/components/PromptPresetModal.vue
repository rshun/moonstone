<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "@/i18n";
import { SYSTEM_PROMPT_PRESETS } from "@/services/apiChat";
import {
  BUILTIN_PROMPT_VARIABLES,
  formatPromptVarToken,
  hasPromptVariables,
  resolvePromptTemplate,
  type PromptVariableContext,
} from "@/services/promptVariables";
import { useWorkbenchStore } from "@/stores/workbench";
import type { ProjectFileEntry } from "@/types/workbench";
import { getGitBranchNative, listProjectFilesNative } from "@/utils/nativeBridge";

export type PresetModalTarget =
  | { scope: "topic"; chatId: string; title: string }
  | { scope: "group"; groupId?: string; title: string };

const props = defineProps<{ open: boolean; target: PresetModalTarget | null }>();
const emit = defineEmits<{ (e: "close"): void }>();

const store = useWorkbenchStore();
const { t } = useI18n();
const draft = ref("");
const newPresetName = ref("");
const draftTextareaRef = ref<HTMLTextAreaElement | null>(null);
const manualVarOverrides = reactive<Record<string, string>>({});
const capturedSelection = ref("");
const resolvedBranch = ref("");
const candidateProjectFiles = ref<ProjectFileEntry[]>([]);

const currentPrompt = computed(() => {
  if (!props.target) return "";
  if (props.target.scope === "group") {
    return store.chatSystemPrompts[props.target.groupId || store.group.id] || "";
  }
  return store.chatSystemPrompts[props.target.chatId] || "";
});

const targetRequirement = computed(() => {
  if (!props.target || props.target.scope !== "topic") return store.activeRequirement;
  const chatId = props.target.chatId;
  return store.requirements.find((r) => r.chatId === chatId) ?? store.activeRequirement;
});

const targetProject = computed(() => {
  const req = targetRequirement.value;
  if (!req) return store.activeProject;
  return store.projects.find((p) => p.id === req.projectId) ?? store.activeProject;
});

const targetWorkDir = computed(() => targetProject.value?.workDir?.trim() || "");

async function refreshVariableEnvironment(): Promise<void> {
  const sel =
    (typeof window !== "undefined" ? window.getSelection()?.toString().trim() : "") ||
    store.replyDraft?.selectedText?.trim() ||
    store.replyDraft?.excerpt?.trim() ||
    "";
  capturedSelection.value = sel;

  const dir = targetWorkDir.value;
  if (!dir) {
    resolvedBranch.value = "";
    candidateProjectFiles.value = [];
    return;
  }
  const [branch, files] = await Promise.all([
    getGitBranchNative(dir).catch(() => null),
    listProjectFilesNative(dir, "", 16).catch(() => [] as ProjectFileEntry[]),
  ]);
  resolvedBranch.value = branch || "";
  candidateProjectFiles.value = files.filter((f) => f.isText);
}

watch(
  () => [props.open, props.target] as const,
  ([isOpen]) => {
    if (isOpen) {
      draft.value = currentPrompt.value;
      newPresetName.value = "";
      for (const k of Object.keys(manualVarOverrides)) {
        delete manualVarOverrides[k];
      }
      void refreshVariableEnvironment();
    }
  },
  { immediate: true },
);

const varContext = computed<PromptVariableContext>(() => ({
  project: targetProject.value?.name || "",
  topic: targetRequirement.value?.title || (props.target?.scope === "topic" ? props.target.title : ""),
  branch: resolvedBranch.value,
  selection: capturedSelection.value,
  files: [],
  workDir: targetWorkDir.value,
}));

const resolvedDraft = computed(() =>
  resolvePromptTemplate(draft.value, varContext.value, manualVarOverrides),
);

const draftHasVariables = computed(() => resolvedDraft.value.variables.length > 0);

function insertVariableToken(varName: string): void {
  const token = `{{${varName}}}`;
  const el = draftTextareaRef.value;
  if (!el) {
    draft.value = draft.value ? `${draft.value} ${token}` : token;
    return;
  }
  const start = el.selectionStart ?? draft.value.length;
  const end = el.selectionEnd ?? start;
  draft.value = `${draft.value.slice(0, start)}${token}${draft.value.slice(end)}`;
}

function toggleQuickPickFile(relPath: string): void {
  const cur = (manualVarOverrides.files || "")
    .split(/[\r\n,;]+/)
    .map((s) => s.replace(/^@+/, "").trim())
    .filter(Boolean);
  const idx = cur.indexOf(relPath);
  if (idx >= 0) {
    cur.splice(idx, 1);
  } else {
    cur.push(relPath);
  }
  manualVarOverrides.files = cur.join(", ");
}

function isFilePickedInOverride(relPath: string): boolean {
  const cur = (manualVarOverrides.files || "")
    .split(/[\r\n,;]+/)
    .map((s) => s.replace(/^@+/, "").trim())
    .filter(Boolean);
  return cur.includes(relPath);
}

async function saveDraftAsCustomPreset(): Promise<void> {
  const cleanName = newPresetName.value.trim();
  const cleanPrompt = draft.value.trim();
  if (!cleanName || !cleanPrompt) return;
  await store.saveCustomPromptPreset({ label: cleanName, prompt: cleanPrompt });
  newPresetName.value = "";
}

async function copyBuiltinToMine(name: string, prompt: string): Promise<void> {
  await store.saveCustomPromptPreset({ label: name, prompt });
  draft.value = prompt;
}

function handlePresetChipClick(prompt: string): void {
  if (hasPromptVariables(prompt)) {
    draft.value = prompt;
    return;
  }
  void commitPromptValue(prompt);
}

async function commitPromptValue(finalPrompt: string): Promise<void> {
  if (!props.target) return;
  if (props.target.scope === "group") {
    await store.setGroupSystemPrompt(finalPrompt, props.target.groupId);
    store.showToast(
      finalPrompt.trim()
        ? t("presetModal.msg.groupApplied", { title: props.target.title })
        : t("presetModal.msg.groupCleared", { title: props.target.title }),
    );
  } else {
    await store.setChatSystemPrompt(props.target.chatId, finalPrompt);
    store.showToast(
      finalPrompt.trim() ? t("presetModal.msg.topicUpdated") : t("presetModal.msg.topicCleared"),
    );
  }
  emit("close");
}

async function handleSaveEffective(): Promise<void> {
  if (!draft.value.trim()) {
    await commitPromptValue("");
    return;
  }
  if (draftHasVariables.value) {
    if (resolvedDraft.value.unboundNames.length > 0) {
      store.showToast(
        t("presetModal.varsUnboundWarn", {
          names: resolvedDraft.value.unboundNames.map((n) => `{{${n}}}`).join(", "),
        }),
        4000,
      );
      return;
    }
    await commitPromptValue(resolvedDraft.value.expandedText);
    return;
  }
  await commitPromptValue(draft.value);
}
</script>

<template>
  <div v-if="open && target" class="mf-modal-backdrop" @click.self="emit('close')">
    <div class="mf-modal">
      <div class="mf-modal-header">
        <h3>
          {{
            target.scope === "group"
              ? t("presetModal.groupTitle", { title: target.title })
              : t("presetModal.topicTitle", { title: target.title })
          }}
        </h3>
        <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
      </div>

      <div class="mf-modal-body">
        <div v-if="target.scope === 'group'" class="mf-ops-hint-box">
          {{ t("presetModal.groupHint") }}
        </div>

        <div class="mf-field">
          <label>{{ t("presetModal.quickLabel") }}</label>
          <div class="mf-preset-grid">
            <div v-for="preset in SYSTEM_PROMPT_PRESETS" :key="preset.id" class="mf-preset-chip-wrap">
              <button
                type="button"
                class="mf-model-option"
                :class="{ active: currentPrompt === preset.prompt }"
                @click="handlePresetChipClick(preset.prompt)"
              >
                {{ preset.label }}
              </button>
              <button
                type="button"
                class="mf-mini-btn"
                :title="t('presetModal.copyToMine')"
                @click="void copyBuiltinToMine(preset.label, preset.prompt)"
              >
                ＋
              </button>
            </div>
          </div>
        </div>

        <div class="mf-field">
          <label>{{ t("presetModal.myPresetsLabel", { count: store.customPromptPresets.length }) }}</label>
          <div v-if="store.customPromptPresets.length === 0" class="mf-muted">
            {{ t("presetModal.myPresetsEmpty") }}
          </div>
          <div v-else class="mf-preset-custom-list">
            <div
              v-for="(cp, idx) in store.customPromptPresets"
              :key="cp.id"
              class="mf-preset-custom-row"
            >
              <button
                type="button"
                class="mf-model-option"
                :class="{ active: currentPrompt === cp.prompt }"
                @click="handlePresetChipClick(cp.prompt)"
              >
                {{ cp.label }}
              </button>
              <div class="mf-preset-row-actions">
                <button
                  type="button"
                  class="mf-mini-btn"
                  :disabled="idx === 0"
                  :title="t('presetModal.moveUpTitle')"
                  @click="void store.moveCustomPromptPreset(cp.id, 'up')"
                >
                  ↑
                </button>
                <button
                  type="button"
                  class="mf-mini-btn"
                  :disabled="idx === store.customPromptPresets.length - 1"
                  :title="t('presetModal.moveDownTitle')"
                  @click="void store.moveCustomPromptPreset(cp.id, 'down')"
                >
                  ↓
                </button>
                <button
                  type="button"
                  class="mf-mini-btn danger"
                  :title="t('presetModal.deletePresetTitle')"
                  @click="void store.deleteCustomPromptPreset(cp.id)"
                >
                  🗑
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="mf-field">
          <label for="preset-custom-input">{{ t("presetModal.customLabel") }}</label>
          <div class="mf-ext-presets" style="margin-bottom: 6px">
            <span class="mf-muted">{{ t("presetModal.varsInsertLabel") }}</span>
            <button
              v-for="vName in BUILTIN_PROMPT_VARIABLES"
              :key="vName"
              type="button"
              class="mf-mini-btn"
              @click="insertVariableToken(vName)"
            >
              + {{ formatPromptVarToken(vName) }}
            </button>
          </div>
          <textarea
            id="preset-custom-input"
            ref="draftTextareaRef"
            v-model="draft"
            rows="5"
            class="mf-textarea-field"
            :placeholder="t('presetModal.customPlaceholder')"
          />

          <!-- UX-07 Variable Binding & Live Preview Panel -->
          <div v-if="draftHasVariables" class="mf-prompt-vars-box">
            <div class="mf-settings-section-title">{{ t("presetModal.varsPreviewTitle") }}</div>

            <div
              v-for="v in resolvedDraft.variables"
              :key="v.name"
              class="mf-prompt-var-row"
            >
              <div class="mf-prompt-var-head">
                <code>{{ formatPromptVarToken(v.name) }}</code>
                <span
                  class="mf-ext-scope-badge"
                  :class="{ warn: !v.isBound }"
                >
                  {{ v.isBound ? t("presetModal.varsBoundTag") : t("presetModal.varsUnboundTag") }}
                </span>
              </div>
              <input
                v-model="manualVarOverrides[v.name]"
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
                v-if="v.name === 'files' && candidateProjectFiles.length > 0"
                class="mf-ext-presets"
              >
                <span class="mf-muted">{{ t("presetModal.varsPickFilesLabel") }}</span>
                <button
                  v-for="pf in candidateProjectFiles.slice(0, 10)"
                  :key="pf.relPath"
                  type="button"
                  class="mf-mini-btn"
                  :class="{ primary: isFilePickedInOverride(pf.relPath) }"
                  @click="toggleQuickPickFile(pf.relPath)"
                >
                  {{ isFilePickedInOverride(pf.relPath) ? "✓ " : "+ " }}{{ pf.relPath }}
                </button>
              </div>
            </div>

            <div
              v-if="resolvedDraft.blockedSensitiveFiles.length > 0"
              class="mf-model-popover-err"
              style="font-size: 11.5px"
            >
              {{ t("presetModal.varsBlockedSensitive", { files: resolvedDraft.blockedSensitiveFiles.join(", ") }) }}
            </div>
            <div
              v-if="resolvedDraft.blockedOutOfDirFiles.length > 0"
              class="mf-model-popover-err"
              style="font-size: 11.5px"
            >
              {{ t("presetModal.varsBlockedOutOfDir", { files: resolvedDraft.blockedOutOfDirFiles.join(", ") }) }}
            </div>
            <div
              v-if="resolvedDraft.unboundNames.length > 0"
              class="mf-muted"
              style="font-size: 11.5px; color: var(--warning-text)"
            >
              {{ t("presetModal.varsUnboundWarn", { names: resolvedDraft.unboundNames.map(formatPromptVarToken).join(", ") }) }}
            </div>

            <div class="mf-muted" style="font-size: 11.5px">{{ t("presetModal.varsPreviewLabel") }}</div>
            <pre class="mf-prompt-vars-preview">{{ resolvedDraft.previewText }}</pre>
          </div>

          <div class="mf-preset-save-row">
            <input
              v-model="newPresetName"
              type="text"
              class="mf-input"
              :placeholder="t('presetModal.saveAsPlaceholder')"
              @keydown.enter.prevent="void saveDraftAsCustomPreset()"
            />
            <button
              type="button"
              class="mf-btn"
              :disabled="!newPresetName.trim() || !draft.trim()"
              @click="void saveDraftAsCustomPreset()"
            >
              {{ t("presetModal.saveAsBtn") }}
            </button>
          </div>
        </div>
      </div>

      <div class="mf-modal-footer">
        <button type="button" class="mf-btn" @click="void commitPromptValue('')">{{ t("common.clearAll") }}</button>
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="emit('close')">{{ t("common.cancel") }}</button>
        <button type="button" class="mf-btn primary" @click="void handleSaveEffective()">
          {{ draftHasVariables ? t("presetModal.varsApplyExpandedBtn") : t("common.saveEffective") }}
        </button>
      </div>
    </div>
  </div>
</template>
