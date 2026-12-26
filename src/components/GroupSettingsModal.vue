<script setup lang="ts">
import { computed, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import { useI18n } from "@/i18n";
import { displayBotModeLabel } from "@/services/apiChat";
import { useWorkbenchStore } from "@/stores/workbench";
import type { DefaultGroupConfig } from "@/types/workbench";

const props = defineProps<{ open: boolean; editingGroup?: DefaultGroupConfig | null }>();
const emit = defineEmits<{ (e: "close"): void }>();

const store = useWorkbenchStore();
const { t, locale, displayGroupName } = useI18n();
const groupName = ref("");
const selectedBotIds = ref<string[]>([]);
const confirmingDelete = ref(false);

const isCreating = computed(() => !props.editingGroup);
const targetGroup = computed(() => props.editingGroup ?? store.group);

watch(
  () => [props.open, props.editingGroup?.id] as const,
  ([isOpen]) => {
    if (!isOpen) return;
    confirmingDelete.value = false;
    const validIds = new Set(store.enabledModels.map((b) => b.id));
    if (props.editingGroup) {
      groupName.value = displayGroupName(props.editingGroup);
      selectedBotIds.value = props.editingGroup.botIds.filter((id) => validIds.has(id));
    } else {
      groupName.value = "";
      selectedBotIds.value = store.group.botIds.filter((id) => validIds.has(id));
    }
  },
  { immediate: true },
);

function toggleBot(botId: string): void {
  const idx = selectedBotIds.value.indexOf(botId);
  if (idx >= 0) {
    selectedBotIds.value.splice(idx, 1);
  } else {
    selectedBotIds.value.push(botId);
  }
}

async function handleSave(): Promise<void> {
  const cleanName = groupName.value.trim();
  if (!cleanName) {
    store.showToast(t("groupModal.namePlaceholder"));
    return;
  }
  if (isCreating.value) {
    await store.createGroup(cleanName, selectedBotIds.value);
    store.showToast(`👥 ${cleanName}`);
  } else {
    await store.updateGroupSettings(
      {
        name: cleanName,
        botIds: selectedBotIds.value,
      },
      targetGroup.value.id,
    );
    store.showToast(`👥 ${cleanName}`);
  }
  emit("close");
}

async function handleDeleteGroup(): Promise<void> {
  if (!props.editingGroup) return;
  if (!confirmingDelete.value) {
    confirmingDelete.value = true;
    return;
  }
  const ok = await store.deleteGroup(props.editingGroup.id);
  if (ok) emit("close");
}
</script>

<template>
  <div v-if="open" class="mf-modal-backdrop" @click.self="emit('close')">
    <div class="mf-modal">
      <div class="mf-modal-header">
        <h3>
          {{
            isCreating
              ? t("groupModal.createTitle")
              : t("groupModal.title", { name: displayGroupName(targetGroup) })
          }}
        </h3>
        <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
      </div>

      <div class="mf-modal-body">
        <div class="mf-field">
          <label for="mf-group-name-input">{{ t("groupModal.nameLabel") }}</label>
          <input
            id="mf-group-name-input"
            v-model="groupName"
            type="text"
            class="mf-input"
            :placeholder="t('groupModal.namePlaceholder')"
            @keydown.enter.prevent="handleSave"
          />
        </div>

        <div class="mf-field">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px">
            <label style="margin: 0">{{ t("groupModal.label") }}</label>
            <button
              type="button"
              class="mf-link-btn"
              @click="
                emit('close');
                store.requestOpenSettings('models');
              "
            >
              ⚙️ {{ t("picker.footerSettingsLink") }}
            </button>
          </div>
          <div v-if="store.enabledModels.length > 0" class="mf-bot-check-list">
            <label v-for="bot in store.enabledModels" :key="bot.id" class="mf-bot-check-item">
              <input
                type="checkbox"
                :checked="selectedBotIds.includes(bot.id)"
                @change="toggleBot(bot.id)"
              />
              <span>
                <BotAvatar :bot-id="bot.id" /> {{ bot.name }}
                <span v-if="bot.remoteMissing" class="mf-engine-warn-tag" style="margin-left: 4px">
                  {{ t("engines.remoteMissingShort") }}
                </span>
              </span>
              <span v-if="bot.api" class="mf-muted">
                {{ displayBotModeLabel(bot.api, locale) }} · @{{ bot.api.handle }}
              </span>
            </label>
          </div>
          <div v-else class="mf-muted">
            {{ t("picker.emptyDesc") }}
          </div>
        </div>

        <p class="mf-muted">{{ t("groupModal.hint") }}</p>
      </div>

      <div class="mf-modal-footer">
        <button
          v-if="!isCreating && store.groups.length > 1"
          type="button"
          class="mf-btn danger"
          @click="handleDeleteGroup"
        >
          {{ confirmingDelete ? t("groupModal.deleteConfirm") : t("groupModal.deleteBtn") }}
        </button>
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="emit('close')">{{ t("common.cancel") }}</button>
        <button type="button" class="mf-btn primary" @click="handleSave">
          {{ isCreating ? t("groupModal.createSave") : t("groupModal.save") }}
        </button>
      </div>
    </div>
  </div>
</template>
