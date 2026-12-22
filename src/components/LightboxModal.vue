<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import DOMPurify from "dompurify";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import { downloadSvgMarkup } from "@/utils/markdown";

const store = useWorkbenchStore();
const { t } = useI18n();
const zoomScale = ref(1);

const isOpen = computed(() => Boolean(store.lightboxImageUrl || store.lightboxSvgMarkup));
const sanitizedSvg = computed(() => {
  if (!store.lightboxSvgMarkup) return "";
  return DOMPurify.sanitize(store.lightboxSvgMarkup, {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
    ADD_TAGS: ["foreignObject"],
    FORBID_TAGS: ["script", "iframe", "object", "embed"],
  });
});

watch(isOpen, (open) => {
  if (open) zoomScale.value = 1;
});

function adjustZoom(delta: number): void {
  zoomScale.value = Math.max(0.5, Math.min(2.5, Number((zoomScale.value + delta).toFixed(2))));
}

function resetZoom(): void {
  zoomScale.value = 1;
}

function handleExportSvg(): void {
  if (!store.lightboxSvgMarkup) return;
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  downloadSvgMarkup(store.lightboxSvgMarkup, `moonstone-diagram-${ts}.svg`);
  store.showToast(t("lightbox.exportedSvg"));
}

function handleKeydown(ev: KeyboardEvent): void {
  if (!isOpen.value) return;
  if (ev.key === "Escape") {
    store.closeLightbox();
  } else if (store.lightboxSvgMarkup && (ev.key === "+" || ev.key === "=")) {
    adjustZoom(0.2);
  } else if (store.lightboxSvgMarkup && ev.key === "-") {
    adjustZoom(-0.2);
  } else if (store.lightboxSvgMarkup && ev.key === "0") {
    resetZoom();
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
  <div
    v-if="isOpen"
    class="mf-lightbox"
    @click.self="store.closeLightbox()"
  >
    <div v-if="store.lightboxSvgMarkup" class="mf-lightbox-toolbar" @click.stop>
      <button type="button" class="mf-mini-btn" @click="adjustZoom(-0.2)">−</button>
      <span class="mf-lightbox-zoom-label">{{ Math.round(zoomScale * 100) }}%</span>
      <button type="button" class="mf-mini-btn" @click="adjustZoom(0.2)">+</button>
      <button type="button" class="mf-mini-btn" @click="resetZoom">{{ t("lightbox.resetZoom") }}</button>
      <button type="button" class="mf-mini-btn primary" @click="handleExportSvg">
        ⬇ {{ t("lightbox.exportSvg") }}
      </button>
    </div>
    <button
      type="button"
      class="mf-lightbox-close"
      :title="t('lightbox.closeTitle')"
      @click="store.closeLightbox()"
    >
      ✕
    </button>
    <img
      v-if="store.lightboxImageUrl"
      :src="store.lightboxImageUrl"
      :alt="t('lightbox.alt')"
      class="mf-lightbox-img"
    />
    <div v-else-if="sanitizedSvg" class="mf-lightbox-svg-stage" @click.stop>
      <!-- eslint-disable-next-line vue/no-v-html -->
      <div
        class="mf-lightbox-svg-inner"
        :style="{ transform: `scale(${zoomScale})` }"
        v-html="sanitizedSvg"
      />
    </div>
  </div>
</template>
