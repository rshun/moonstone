<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import { useI18n } from "@/i18n";
import { displayBotModeLabel, isDirect, isLocalModelProvider } from "@/services/apiChat";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig, EngineTabCategory } from "@/types/workbench";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  (e: "close"): void;
  (e: "open-settings", tab: EngineTabCategory): void;
}>();

const store = useWorkbenchStore();
const { t, locale } = useI18n();
const searchQuery = ref("");
const searchInputRef = ref<HTMLInputElement | null>(null);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      searchQuery.value = "";
      void nextTick(() => searchInputRef.value?.focus());
    }
  },
);

const filteredEnabledModels = computed<BotConfig[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return store.enabledModels.filter((bot) => {
    if (!q) return true;
    const hay = `${bot.name} ${bot.api?.model || ""} ${bot.api?.handle || ""} ${bot.api?.provider || ""}`.toLowerCase();
    return hay.includes(q);
  });
});

const localCliAndModelList = computed<BotConfig[]>(() =>
  filteredEnabledModels.value.filter(
    (b) => b.api && (isDirect(b.api.provider) || isLocalModelProvider(b.api.provider)),
  ),
);

const cloudApiModelList = computed<BotConfig[]>(() =>
  filteredEnabledModels.value.filter(
    (b) => b.api && !isDirect(b.api.provider) && !isLocalModelProvider(b.api.provider),
  ),
);

function isShownInSidebar(bot: BotConfig): boolean {
  return bot.inSidebar !== false;
}

async function toggleInSidebar(bot: BotConfig): Promise<void> {
  await store.setModelSidebarVisible(bot.id, !isShownInSidebar(bot));
}

function jumpToSettings(tab: EngineTabCategory): void {
  emit("close");
  emit("open-settings", tab);
  store.requestOpenSettings(tab);
}

function handleKeydown(ev: KeyboardEvent): void {
  if (props.open && ev.key === "Escape") {
    ev.preventDefault();
    emit("close");
  }
}

onMounted(() => {
  document.addEventListener("keydown", handleKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", handleKeydown);
});
</script>

<template>
  <div v-if="open" class="mf-modal-backdrop" @click.self="emit('close')">
    <div class="mf-modal mf-model-picker-modal">
      <div class="mf-modal-header">
        <div>
          <h3>{{ t("picker.title") }}</h3>
          <div class="mf-muted" style="font-size: 12px; margin-top: 2px">
            {{ t("picker.subtitle") }}
          </div>
        </div>
        <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
      </div>

      <div class="mf-modal-body mf-picker-body">
        <template v-if="store.enabledModels.length > 0">
          <div class="mf-field" style="margin-bottom: 4px">
            <input
              ref="searchInputRef"
              v-model="searchQuery"
              type="text"
              class="mf-input"
              :placeholder="t('picker.searchPlaceholder')"
            />
          </div>

          <div v-if="filteredEnabledModels.length === 0" class="mf-muted mf-picker-empty-search">
            {{ t("picker.noMatch") }}
          </div>

          <div v-else class="mf-picker-groups">
            <div v-if="localCliAndModelList.length > 0" class="mf-picker-group">
              <div class="mf-picker-group-head">
                <span>🧠 {{ t("picker.groupModels", { count: localCliAndModelList.length }) }}</span>
                <button
                  type="button"
                  class="mf-link-btn"
                  @click="jumpToSettings('models')"
                >
                  {{ t("picker.manageModelsLink") }}
                </button>
              </div>
              <label
                v-for="bot in localCliAndModelList"
                :key="bot.id"
                class="mf-picker-row"
                :class="{ active: isShownInSidebar(bot) }"
              >
                <div class="mf-picker-row-main">
                  <input
                    type="checkbox"
                    :checked="isShownInSidebar(bot)"
                    @change="toggleInSidebar(bot)"
                  />
                  <BotAvatar :bot-id="bot.id" />
                  <div class="mf-picker-row-text">
                    <div class="mf-picker-row-title">
                      <span>{{ bot.name }}</span>
                      <span v-if="bot.remoteMissing" class="mf-engine-warn-tag">
                        {{ t("engines.remoteMissingShort") }}
                      </span>
                    </div>
                    <div class="mf-muted mf-picker-row-sub">
                      @{{ bot.api?.handle }} · {{ bot.api?.model || t("header.cliDefaultModel") }}
                    </div>
                  </div>
                </div>
                <span class="mf-pill-subtle">
                  {{ bot.api ? displayBotModeLabel(bot.api, locale) : "" }}
                </span>
              </label>
            </div>

            <div v-if="cloudApiModelList.length > 0" class="mf-picker-group">
              <div class="mf-picker-group-head">
                <span>🔑 {{ t("picker.groupApi", { count: cloudApiModelList.length }) }}</span>
                <button
                  type="button"
                  class="mf-link-btn"
                  @click="jumpToSettings('api')"
                >
                  {{ t("picker.manageApiLink") }}
                </button>
              </div>
              <label
                v-for="bot in cloudApiModelList"
                :key="bot.id"
                class="mf-picker-row"
                :class="{ active: isShownInSidebar(bot) }"
              >
                <div class="mf-picker-row-main">
                  <input
                    type="checkbox"
                    :checked="isShownInSidebar(bot)"
                    @change="toggleInSidebar(bot)"
                  />
                  <BotAvatar :bot-id="bot.id" />
                  <div class="mf-picker-row-text">
                    <div class="mf-picker-row-title">
                      <span>{{ bot.name }}</span>
                      <span v-if="bot.remoteMissing" class="mf-engine-warn-tag">
                        {{ t("engines.remoteMissingShort") }}
                      </span>
                    </div>
                    <div class="mf-muted mf-picker-row-sub">
                      @{{ bot.api?.handle }} · {{ bot.api?.model }}
                    </div>
                  </div>
                </div>
                <span class="mf-pill-subtle">
                  {{ bot.api ? displayBotModeLabel(bot.api, locale) : "" }}
                </span>
              </label>
            </div>
          </div>
        </template>

        <div v-else class="mf-picker-empty-state">
          <div style="font-size: 26px">⚙️</div>
          <div style="font-weight: 600; font-size: 14px">{{ t("picker.emptyTitle") }}</div>
          <p class="mf-muted" style="margin: 0; max-width: 340px">
            {{ t("picker.emptyDesc") }}
          </p>
          <div style="display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 6px">
            <button type="button" class="mf-btn primary" @click="jumpToSettings('models')">
              {{ t("picker.goToSettingsBtn") }}
            </button>
            <button
              type="button"
              class="mf-btn"
              @click="
                emit('close');
                store.openOnboardingWizard();
              "
            >
              {{ t("onboard.sidebarBtn") }}
            </button>
          </div>
        </div>
      </div>

      <div class="mf-modal-footer">
        <button
          type="button"
          class="mf-link-btn"
          @click="jumpToSettings(cloudApiModelList.length > 0 && localCliAndModelList.length === 0 ? 'api' : 'models')"
        >
          ⚙️ {{ t("picker.footerSettingsLink") }}
        </button>
        <div class="mf-spacer" />
        <button type="button" class="mf-btn primary" @click="emit('close')">
          {{ t("common.done") }}
        </button>
      </div>
    </div>
  </div>
</template>
