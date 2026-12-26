<script setup lang="ts">
// Retired component: local agent-bot ops modal was removed in v1.2.4.
defineProps<{ open?: boolean; botId?: string | null }>();
defineEmits<{ (e: "close"): void }>();
</script>

<template>
  <span v-if="false" />
</template>
