<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "@/i18n";
import { SYSTEM_PROMPT_PRESETS } from "@/services/apiChat";
import { useWorkbenchStore } from "@/stores/workbench";

export type PresetModalTarget =
  | { scope: "topic"; chatId: string; title: string }
  | { scope: "group"; groupId?: string; title: string };

const props = defineProps<{ open: boolean; target: PresetModalTarget | null }>();
const emit = defineEmits<{ (e: "close"): void }>();

const store = useWorkbenchStore();
const { t } = useI18n();
const draft = ref("");
const newPresetName = ref("");

const currentPrompt = computed(() => {
  if (!props.target) return "";
  if (props.target.scope === "group") {
    return store.chatSystemPrompts[props.target.groupId || store.group.id] || "";
  }
  return store.chatSystemPrompts[props.target.chatId] || "";
});

watch(
  () => [props.open, props.target] as const,
  ([isOpen]) => {
    if (isOpen) {
      draft.value = currentPrompt.value;
      newPresetName.value = "";
    }
  },
  { immediate: true },
);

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

async function applyPrompt(prompt: string): Promise<void> {
  if (!props.target) return;
  if (props.target.scope === "group") {
    await store.setGroupSystemPrompt(prompt, props.target.groupId);
    store.showToast(
      prompt.trim()
        ? t("presetModal.msg.groupApplied", { title: props.target.title })
        : t("presetModal.msg.groupCleared", { title: props.target.title }),
    );
  } else {
    await store.setChatSystemPrompt(props.target.chatId, prompt);
    store.showToast(
      prompt.trim() ? t("presetModal.msg.topicUpdated") : t("presetModal.msg.topicCleared"),
    );
  }
  emit("close");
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
                @click="applyPrompt(preset.prompt)"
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
                @click="applyPrompt(cp.prompt)"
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
          <textarea
            id="preset-custom-input"
            v-model="draft"
            rows="5"
            class="mf-textarea-field"
            :placeholder="t('presetModal.customPlaceholder')"
          />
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
        <button type="button" class="mf-btn" @click="applyPrompt('')">{{ t("common.clearAll") }}</button>
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="emit('close')">{{ t("common.cancel") }}</button>
        <button type="button" class="mf-btn primary" @click="applyPrompt(draft)">{{ t("common.saveEffective") }}</button>
      </div>
    </div>
  </div>
</template>
