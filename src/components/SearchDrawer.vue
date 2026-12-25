<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "@/i18n";
import { findMatchingReplyVersion } from "@/services/replyVersions";
import { useWorkbenchStore } from "@/stores/workbench";
import type { SearchHit } from "@/types/workbench";
import { searchPersistedMessages } from "@/utils/nativeBridge";
import {
  buildSearchSnippetSegments,
  filterSearchHits,
  type SearchKindFilter,
} from "@/utils/search";
import { formatTime } from "@/utils/id";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: "close"): void }>();

const store = useWorkbenchStore();
const { t } = useI18n();
const query = ref("");
const scopeCurrentOnly = ref(true);
const filterProjectId = ref("");
const filterBotId = ref("");
const filterKind = ref<SearchKindFilter>("all");
const rawHits = ref<SearchHit[]>([]);
const searching = ref(false);
let searchTimer: number | null = null;
let searchSeq = 0;

const projectChatIdSet = computed<Set<string> | null>(() => {
  if (scopeCurrentOnly.value || !filterProjectId.value) return null;
  const set = new Set<string>();
  for (const r of store.requirements) {
    if (r.projectId === filterProjectId.value) {
      set.add(r.chatId);
    }
  }
  return set;
});

const filteredHits = computed(() =>
  filterSearchHits(rawHits.value, {
    projectChatIds: projectChatIdSet.value,
    botId: filterBotId.value || undefined,
    kind: filterKind.value,
  }),
);

async function runSearchNow(): Promise<void> {
  const q = query.value.trim();
  const seq = ++searchSeq;
  if (!q) {
    rawHits.value = [];
    searching.value = false;
    return;
  }
  searching.value = true;
  try {
    const res = await searchPersistedMessages(
      q,
      scopeCurrentOnly.value ? store.activeChatId : undefined,
      160,
    );
    if (seq === searchSeq) {
      rawHits.value = res;
    }
  } finally {
    if (seq === searchSeq) {
      searching.value = false;
    }
  }
}

function scheduleSearch(immediate = false): void {
  if (searchTimer !== null) {
    window.clearTimeout(searchTimer);
    searchTimer = null;
  }
  if (!query.value.trim()) {
    searchSeq += 1;
    rawHits.value = [];
    searching.value = false;
    return;
  }
  if (immediate) {
    void runSearchNow();
    return;
  }
  searching.value = true;
  searchTimer = window.setTimeout(() => {
    searchTimer = null;
    void runSearchNow();
  }, 200);
}

watch(query, () => {
  scheduleSearch(false);
});

watch(scopeCurrentOnly, (curOnly) => {
  if (curOnly) {
    filterProjectId.value = "";
  }
  scheduleSearch(true);
});

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen && query.value.trim()) {
      scheduleSearch(true);
    }
  },
);

onBeforeUnmount(() => {
  if (searchTimer !== null) {
    window.clearTimeout(searchTimer);
    searchTimer = null;
  }
});

async function jumpToHit(hit: SearchHit): Promise<void> {
  await store.navigateToChatId(hit.chat_id, hit.id);
  const q = query.value.trim();
  if (!q) return;
  const target = (store.messagesByChat[hit.chat_id] || []).find((m) => m.id === hit.id);
  if (target && target.senderType === "bot") {
    const matched = findMatchingReplyVersion(target, q);
    if (matched) {
      store.setViewingReplyVersion(target.id, matched.versionId);
    }
  }
}

function chatLabel(chatId: string): string {
  const req = store.requirements.find((r) => r.chatId === chatId);
  if (req) {
    const proj = store.projects.find((p) => p.id === req.projectId);
    const owner = store.bots.find((b) => `dm:${b.id}` === req.groupId);
    const prefix = owner ? `${owner.name} / ` : "";
    return `${prefix}${proj?.name || t("common.project")} / ${req.title}`;
  }
  if (chatId.startsWith("dm:")) {
    const bot = store.bots.find((b) => b.id === chatId.slice(3));
    return `${t("header.privateBadge")} · ${bot?.name || chatId}`;
  }
  return chatId;
}
</script>

<template>
  <aside v-if="open" class="mf-search-drawer">
    <div class="mf-drawer-header">
      <span>{{ t("searchDrawer.title") }}</span>
      <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
    </div>

    <div class="mf-drawer-controls">
      <input
        v-model="query"
        type="text"
        class="mf-input"
        :placeholder="t('searchDrawer.placeholder')"
        autofocus
      />
      <label class="mf-checkbox-line">
        <input v-model="scopeCurrentOnly" type="checkbox" />
        <span>{{ t("searchDrawer.currentOnly") }}</span>
      </label>

      <div class="mf-search-filter-pills">
        <button
          type="button"
          class="mf-mini-btn"
          :class="{ primary: filterKind === 'all' }"
          @click="filterKind = 'all'"
        >
          {{ t("searchDrawer.kindAll") }}
        </button>
        <button
          type="button"
          class="mf-mini-btn"
          :class="{ primary: filterKind === 'reports' }"
          @click="filterKind = 'reports'"
        >
          📋 {{ t("searchDrawer.kindReports") }}
        </button>
        <button
          type="button"
          class="mf-mini-btn"
          :class="{ primary: filterKind === 'pinned' }"
          @click="filterKind = 'pinned'"
        >
          📌 {{ t("searchDrawer.kindPinned") }}
        </button>
      </div>

      <div class="mf-search-filter-selects">
        <select
          v-if="!scopeCurrentOnly && store.projects.length > 0"
          v-model="filterProjectId"
          class="mf-select mf-search-select"
        >
          <option value="">{{ t("searchDrawer.allProjects") }}</option>
          <option v-for="p in store.projects" :key="p.id" :value="p.id">
            {{ p.name }}
          </option>
        </select>
        <select
          v-if="store.bots.length > 0"
          v-model="filterBotId"
          class="mf-select mf-search-select"
        >
          <option value="">{{ t("searchDrawer.allBots") }}</option>
          <option v-for="b in store.bots" :key="b.id" :value="b.id">
            {{ b.name }}
          </option>
        </select>
      </div>

      <div v-if="query.trim() && !searching" class="mf-search-count-hint">
        {{ t("searchDrawer.hitCount", { count: filteredHits.length }) }}
      </div>
    </div>

    <div class="mf-search-results">
      <div v-if="searching" class="mf-muted-center">{{ t("searchDrawer.searching") }}</div>
      <div v-else-if="query.trim() && filteredHits.length === 0" class="mf-muted-center">
        {{ t("searchDrawer.empty") }}
      </div>
      <button
        v-for="hit in filteredHits"
        :key="hit.id"
        type="button"
        class="mf-search-hit"
        @click="jumpToHit(hit)"
      >
        <div class="mf-hit-meta">
          <span class="mf-hit-sender">
            <span v-if="hit.is_report">📋 </span>
            <span v-if="hit.pinned">📌 </span>
            {{ hit.sender_name }}
          </span>
          <span class="mf-hit-chat">{{ chatLabel(hit.chat_id) }}</span>
          <span class="mf-hit-time">{{ formatTime(hit.created_at) }}</span>
        </div>
        <div class="mf-hit-text">
          <template
            v-for="(seg, sIdx) in buildSearchSnippetSegments(hit.text, query, 180)"
            :key="`${hit.id}_s_${sIdx}`"
          >
            <mark v-if="seg.hit" class="mf-search-mark">{{ seg.text }}</mark>
            <template v-else>{{ seg.text }}</template>
          </template>
        </div>
      </button>
    </div>
  </aside>
</template>
