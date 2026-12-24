<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type { ChatOutlineNode } from "@/types/workbench";
import { formatTime } from "@/utils/id";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: "close"): void }>();

const store = useWorkbenchStore();
const { t } = useI18n();

type OutlineTab = "all" | "questions" | "reports" | "pinned";
const activeTab = ref<OutlineTab>("all");
const searchQuery = ref("");
const renderCap = ref(160);

watch(
  () => [props.open, store.activeChatId],
  ([isOpen]) => {
    if (isOpen) {
      renderCap.value = 160;
    }
  },
);

watch([activeTab, searchQuery], () => {
  renderCap.value = 160;
});

const allNodes = computed<ChatOutlineNode[]>(() => store.activeChatOutline);

const questionCount = computed(
  () => allNodes.value.filter((n) => n.kind !== "context_divider" && n.senderType === "user").length,
);
const reportCount = computed(
  () => allNodes.value.filter((n) => n.kind === "context_divider").length,
);
const pinnedCount = computed(() => allNodes.value.filter((n) => n.pinned).length);

const filteredNodes = computed<ChatOutlineNode[]>(() => {
  const tab = activeTab.value;
  const q = searchQuery.value.trim().toLowerCase();
  const out: ChatOutlineNode[] = [];
  for (const node of allNodes.value) {
    if (tab === "questions" && !(node.kind !== "context_divider" && node.senderType === "user")) {
      continue;
    }
    if (tab === "reports" && node.kind !== "context_divider") {
      continue;
    }
    if (tab === "pinned" && !node.pinned) {
      continue;
    }
    if (
      q &&
      !node.snippet.toLowerCase().includes(q) &&
      !node.senderName.toLowerCase().includes(q)
    ) {
      continue;
    }
    out.push(node);
  }
  return out;
});

const visibleNodes = computed(() => filteredNodes.value.slice(0, renderCap.value));

function handleListScroll(ev: Event): void {
  const el = ev.target as HTMLElement | null;
  if (!el) return;
  if (
    renderCap.value < filteredNodes.value.length &&
    el.scrollHeight - el.clientHeight - el.scrollTop < 120
  ) {
    renderCap.value = Math.min(filteredNodes.value.length, renderCap.value + 160);
  }
}

async function handleSelectNode(node: ChatOutlineNode): Promise<void> {
  if (!store.activeChatId) return;
  emit("close");
  await store.locateMessageInChat(store.activeChatId, node.id);
}
</script>

<template>
  <div v-if="open" class="mf-model-popover mf-outline-popover" style="width: 380px; max-width: 92vw">
    <div class="mf-model-popover-head">
      <span>{{ t("outline.title") }}</span>
      <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
    </div>

    <div style="padding: 6px 8px 4px">
      <input
        v-model="searchQuery"
        type="text"
        class="mf-input"
        :placeholder="t('outline.searchPlaceholder')"
        autofocus
      />
    </div>

    <div style="display: flex; gap: 4px; flex-wrap: wrap; padding: 4px 8px 6px">
      <button
        type="button"
        class="mf-mini-btn"
        :class="{ primary: activeTab === 'all' }"
        @click="activeTab = 'all'"
      >
        {{ t("outline.tabAll", { count: allNodes.length }) }}
      </button>
      <button
        type="button"
        class="mf-mini-btn"
        :class="{ primary: activeTab === 'questions' }"
        @click="activeTab = 'questions'"
      >
        {{ t("outline.tabQuestions", { count: questionCount }) }}
      </button>
      <button
        type="button"
        class="mf-mini-btn"
        :class="{ primary: activeTab === 'reports' }"
        @click="activeTab = 'reports'"
      >
        {{ t("outline.tabReports", { count: reportCount }) }}
      </button>
      <button
        type="button"
        class="mf-mini-btn"
        :class="{ primary: activeTab === 'pinned' }"
        @click="activeTab = 'pinned'"
      >
        {{ t("outline.tabPinned", { count: pinnedCount }) }}
      </button>
    </div>

    <div
      class="mf-model-popover-list"
      style="max-height: 360px; overflow-y: auto"
      @scroll="handleListScroll"
    >
      <button
        v-for="node in visibleNodes"
        :key="node.id"
        type="button"
        class="mf-model-option"
        style="display: flex; flex-direction: column; align-items: flex-start; gap: 3px; text-align: left"
        @click="void handleSelectNode(node)"
      >
        <div style="display: flex; align-items: center; gap: 6px; width: 100%; font-size: 11px">
          <span v-if="node.kind === 'context_divider'" class="mf-pill-subtle">
            📋 {{ node.useAsContextAnchor ? t("outline.tagAnchor") : t("outline.tagReport") }}
          </span>
          <span v-else-if="node.pinned" class="mf-pill-subtle">
            📌 {{ t("outline.tagPinned") }}
          </span>
          <span v-else class="mf-pill-subtle">
            💬 {{ t("outline.tagQuestion") }}
          </span>
          <span class="mf-muted" style="margin-left: auto">{{ formatTime(node.createdAt) }}</span>
        </div>
        <div
          style="
            font-size: 12px;
            line-height: 1.38;
            word-break: break-word;
            display: -webkit-box;
            -webkit-line-clamp: 2;
            -webkit-box-orient: vertical;
            overflow: hidden;
          "
        >
          {{ node.snippet }}
        </div>
      </button>

      <div v-if="filteredNodes.length === 0" class="mf-muted" style="padding: 14px; text-align: center">
        {{ t("outline.empty") }}
      </div>
    </div>
  </div>
</template>
