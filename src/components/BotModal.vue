<script setup lang="ts">
// Retired component: legacy standalone BotModal was superseded by Settings -> Engines in v1.2.4.
import type { BotConfig } from "@/types/workbench";
defineProps<{ open?: boolean; editingBot?: BotConfig | null }>();
defineEmits<{ (e: "close"): void }>();
</script>

<template>
  <span v-if="false" />
</template>
