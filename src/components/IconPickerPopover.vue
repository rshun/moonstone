<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n, type I18nKey } from "@/i18n";
import { BOT_AVATAR_COLOR_SWATCHES, ICON_CATEGORIES, normalizeBotHexColor } from "@/utils/icons";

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
const { t } = useI18n();

const props = withDefaults(
  defineProps<{
    title: string;
    selected: string;
    defaultCategory?: string;
    singleIcon?: boolean;
    enableColorPicker?: boolean;
    selectedColor?: string;
    colorCustomized?: boolean;
  }>(),
  {
    defaultCategory: "dev",
    enableColorPicker: false,
    selectedColor: "#4f8cff",
    colorCustomized: false,
  },
);

const emit = defineEmits<{
  (e: "select", icon: string): void;
  (e: "select-color", color: string): void;
  (e: "reset-color"): void;
  (e: "close"): void;
}>();

const activeCatId = ref(
  ICON_CATEGORIES.find((cat) => cat.icons.includes(props.selected))?.id ?? props.defaultCategory,
);
const customIcon = ref("");

const currentIcons = computed(() => {
  const found = ICON_CATEGORIES.find((c) => c.id === activeCatId.value);
  return found ? found.icons : ICON_CATEGORIES[0].icons;
});

const normalizedSelectedColor = computed<string>(
  () => normalizeBotHexColor(props.selectedColor) || "#4f8cff",
);

function applyCustom(): void {
  const val = customIcon.value.trim();
  if (!val) return;
  emit("select", val);
  customIcon.value = "";
}

function handleSwatchClick(color: string): void {
  const clean = normalizeBotHexColor(color);
  if (clean) emit("select-color", clean);
}

function handleCustomColorInput(ev: Event): void {
  const raw = (ev.target as HTMLInputElement | null)?.value || "";
  const clean = normalizeBotHexColor(raw);
  if (clean) emit("select-color", clean);
}
</script>

<template>
  <div class="mf-icon-picker-popover" @click.stop @mousedown.stop>
    <div class="mf-icon-picker-title">
      <span>{{ title }}</span>
      <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
    </div>

    <div class="mf-icon-cat-tabs">
      <button
        v-for="cat in ICON_CATEGORIES"
        :key="cat.id"
        type="button"
        class="mf-icon-cat-tab"
        :class="{ active: activeCatId === cat.id }"
        @click="activeCatId = cat.id"
      >
        {{ ICON_CAT_KEY[cat.id] ? t(ICON_CAT_KEY[cat.id]) : cat.label }}
      </button>
    </div>

    <div class="mf-icon-grid">
      <button
        v-for="ic in currentIcons"
        :key="ic"
        type="button"
        class="mf-icon-choice"
        :class="{ selected: selected === ic }"
        @click="emit('select', ic)"
      >
        {{ ic }}
      </button>
    </div>

    <div class="mf-icon-custom-row">
      <input
        v-model="customIcon"
        type="text"
        :maxlength="singleIcon ? undefined : 4"
        class="mf-icon-custom-input"
        :placeholder="t('iconPicker.customPlaceholder')"
        @keydown.enter.prevent="applyCustom"
      />
      <button type="button" class="mf-mini-btn" @click="applyCustom">{{ t("common.apply") }}</button>
    </div>

    <div
      v-if="enableColorPicker"
      class="mf-icon-color-section"
      data-testid="icon-picker-color-section"
    >
      <div class="mf-icon-color-head">
        <span class="mf-icon-color-head-left">
          <span
            class="mf-bot-avatar mf-icon-color-preview"
            :style="{ backgroundColor: normalizedSelectedColor }"
          >
            {{ selected || "🤖" }}
          </span>
          <span>{{ t("iconPicker.bgColorLabel") }}</span>
        </span>
        <button
          v-if="colorCustomized"
          type="button"
          class="mf-mini-btn"
          data-testid="icon-picker-reset-color-btn"
          :title="t('iconPicker.resetBgColor')"
          @click="emit('reset-color')"
        >
          ↺ {{ t("iconPicker.resetBgColorShort") }}
        </button>
      </div>
      <div class="mf-icon-color-grid">
        <button
          v-for="swatch in BOT_AVATAR_COLOR_SWATCHES"
          :key="swatch"
          type="button"
          class="mf-icon-color-swatch"
          data-testid="icon-picker-color-swatch"
          :class="{ selected: normalizedSelectedColor === swatch.toLowerCase() }"
          :style="{ backgroundColor: swatch }"
          :title="swatch"
          @click="handleSwatchClick(swatch)"
        />
        <label
          class="mf-icon-color-custom-wrap"
          :title="t('iconPicker.customBgColorTitle')"
        >
          <input
            type="color"
            class="mf-icon-color-native-input"
            data-testid="icon-picker-custom-color-input"
            :value="normalizedSelectedColor"
            @input="handleCustomColorInput"
          />
          <span class="mf-icon-color-custom-glyph">🎨</span>
        </label>
      </div>
    </div>
  </div>
</template>
