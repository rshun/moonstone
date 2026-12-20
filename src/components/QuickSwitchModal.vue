<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import { displayBotModeLabel, displayBotModelLabel } from "@/services/apiChat";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: "close"): void }>();

interface QuickSwitchEntry {
  key: string;
  kind: "dm" | "requirement";
  targetId: string;
  icon: string;
  title: string;
  sub: string;
  searchText: string;
}

const store = useWorkbenchStore();
const { t, locale, displayGroupName } = useI18n();
const query = ref("");
const selectedIndex = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);

const entries = computed<QuickSwitchEntry[]>(() => {
  const list: QuickSwitchEntry[] = [];
  for (const bot of store.bots) {
    const sub = bot.api
      ? `${displayBotModeLabel(bot.api, locale.value)} · ${displayBotModelLabel(bot.api, locale.value)} · @${bot.api.handle}`
      : `${locale.value === "en" ? "Local agent-bot" : "本地 agent-bot"} · :${bot.port}`;
    list.push({
      key: `dm:${bot.id}`,
      kind: "dm",
      targetId: bot.id,
      icon: bot.avatar || "🤖",
      title: `${bot.name} (${t("header.privateBadge")})`,
      sub,
      searchText: `${bot.name} ${bot.api?.handle || ""} ${bot.api?.model || ""} dm`.toLowerCase(),
    });
  }
  for (const req of store.requirements) {
    const proj = store.projects.find((p) => p.id === req.projectId);
    const owner = req.groupId.startsWith("dm:")
      ? store.bots.find((b) => `dm:${b.id}` === req.groupId)?.name || t("header.privateBadge")
      : displayGroupName(store.group);
    list.push({
      key: `req:${req.id}`,
      kind: "requirement",
      targetId: req.id,
      icon: req.icon || "💬",
      title: req.title,
      sub: `${owner} / ${proj?.icon || "📁"} ${proj?.name || t("common.project")}`,
      searchText: `${req.title} ${proj?.name || ""} ${owner} ${proj?.workDir || ""}`.toLowerCase(),
    });
  }
  const q = query.value.trim().toLowerCase();
  if (!q) return list.slice(0, 40);
  return list.filter((item) => item.searchText.includes(q)).slice(0, 40);
});

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      query.value = "";
      selectedIndex.value = 0;
      void nextTick(() => inputRef.value?.focus());
    }
  },
);

watch(entries, () => {
  selectedIndex.value = 0;
});

async function jumpTo(entry: QuickSwitchEntry): Promise<void> {
  emit("close");
  if (entry.kind === "dm") {
    await store.selectDM(entry.targetId);
  } else {
    await store.selectRequirement(entry.targetId);
  }
}

function handleKeydown(ev: KeyboardEvent): void {
  const len = entries.value.length;
  if (ev.key === "Escape") {
    ev.preventDefault();
    emit("close");
    return;
  }
  if (len === 0) return;
  if (ev.key === "ArrowDown") {
    ev.preventDefault();
    selectedIndex.value = (selectedIndex.value + 1) % len;
  } else if (ev.key === "ArrowUp") {
    ev.preventDefault();
    selectedIndex.value = (selectedIndex.value - 1 + len) % len;
  } else if (ev.key === "Enter") {
    ev.preventDefault();
    const chosen = entries.value[selectedIndex.value];
    if (chosen) {
      void jumpTo(chosen);
    }
  }
}
</script>

<template>
  <div v-if="open" class="mf-modal-backdrop" @click.self="emit('close')">
    <div class="mf-modal mf-quick-switch-modal">
      <div class="mf-modal-header">
        <h3>{{ t("quickSwitch.title") }}</h3>
        <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
      </div>
      <div class="mf-modal-body">
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          class="mf-input"
          :placeholder="t('quickSwitch.placeholder')"
          @keydown="handleKeydown"
        />
        <div v-if="entries.length === 0" class="mf-muted">{{ t("quickSwitch.empty") }}</div>
        <div v-else class="mf-quick-switch-list">
          <button
            v-for="(item, idx) in entries"
            :key="item.key"
            type="button"
            class="mf-quick-switch-item"
            :class="{ active: idx === selectedIndex }"
            @mouseenter="selectedIndex = idx"
            @click="jumpTo(item)"
          >
            <span class="mf-quick-switch-icon">{{ item.icon }}</span>
            <div class="mf-quick-switch-meta">
              <div class="mf-quick-switch-title">{{ item.title }}</div>
              <div class="mf-quick-switch-sub">{{ item.sub }}</div>
            </div>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
