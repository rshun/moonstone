<script setup lang="ts">
import { computed, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type { BotConfig } from "@/types/workbench";
import {
  displayBotModeLabel,
  displayBotModelLabel,
  effectiveAuthMode,
  isDirect,
} from "@/services/apiChat";
import { describeChannelPermission } from "@/services/channelPermissions";
import { formatBytes } from "@/utils/id";

const store = useWorkbenchStore();
const { t, locale } = useI18n();
const pending = computed(() => store.pendingExternalSend);
const rememberBots = ref(true);
const skipWriteConfirmFuture = ref(false);
const skipCrossQuoteConfirmFuture = ref(false);

watch(pending, (val) => {
  if (val) {
    rememberBots.value = true;
    skipWriteConfirmFuture.value = false;
    skipCrossQuoteConfirmFuture.value = false;
  }
});

function destinationSummary(bot: BotConfig): string {
  const api = bot.api;
  if (!api) return "";
  if (isDirect(api.provider)) {
    return `${displayBotModeLabel(api, locale.value)} · ${displayBotModelLabel(api, locale.value)}`;
  }
  const host =
    api.provider === "deepseek"
      ? "https://api.deepseek.com"
      : api.baseUrl?.trim() ||
        (effectiveAuthMode(api) === "env" && api.keyEnv
          ? `${api.keyEnv.replace(/_API_KEY$/, "")}_BASE_URL`
          : t("bot.providerCompatible"));
  return `${host} · ${displayBotModelLabel(api, locale.value)}`;
}

function botExecutionPermLabel(bot: BotConfig): string {
  const desc = describeChannelPermission(bot, store.activeProject, {
    mcpEnabled:
      store.extensionsConfig.enableApiMcpTools &&
      store.mcpServers.some((s) => s.enabled && !s.configError),
  });
  if (desc.requestedMode === "writable" && desc.writablePaths.length > 0) {
    return t("extConfirm.permWritableBadge", { dir: desc.writablePaths.join(", ") });
  }
  return t("extConfirm.permReadOnlyBadge");
}

async function handleConfirm(): Promise<void> {
  await store.confirmPendingExternalSend(
    rememberBots.value,
    skipWriteConfirmFuture.value,
    skipCrossQuoteConfirmFuture.value,
  );
}
</script>

<template>
  <div
    v-if="pending"
    class="mf-modal-backdrop mf-modal-backdrop-confirm"
    @click.self="store.cancelPendingExternalSend()"
  >
    <div class="mf-modal">
      <div class="mf-modal-header">
        <h3>
          {{
            pending.requiresWriteConfirm
              ? t("extConfirm.writeConfirmTitle")
              : pending.crossBotQuote && pending.firstTimeBots.length === 0
                ? t("extConfirm.quoteTitle")
                : t("extConfirm.defaultTitle")
          }}
        </h3>
        <button type="button" class="mf-icon-btn" @click="store.cancelPendingExternalSend()">
          ✕
        </button>
      </div>

      <div class="mf-modal-body">
        <div
          v-if="pending.requiresWriteConfirm"
          class="mf-danger-confirm-box"
          data-testid="ext-confirm-write-scope-box"
        >
          <strong>{{ t("extConfirm.writeConfirmAlertTitle") }}</strong>
          <div style="margin-top: 4px">{{ t("extConfirm.writeConfirmAlertDesc") }}</div>
          <div
            v-if="pending.writeDirs && pending.writeDirs.length > 0"
            class="mf-task-dir-chips"
            style="margin-top: 6px"
          >
            <code v-for="dir in pending.writeDirs" :key="dir" class="mf-task-dir-chip">{{ dir }}</code>
          </div>
        </div>

        <div v-if="pending.customAction" class="mf-danger-confirm-box">
          <strong>{{ pending.customAction.title }}:</strong>
          <div style="margin-top: 4px">{{ pending.customAction.summaryText }}</div>
        </div>

        <div v-if="pending.crossBotQuote" class="mf-danger-confirm-box">
          <div>{{ t("extConfirm.crossQuoteAlert", { name: pending.crossBotQuote.senderName }) }}</div>
          <div class="mf-quote-preview">{{ pending.crossBotQuote.excerpt }}</div>
        </div>

        <div class="mf-field">
          <label>
            {{
              pending.bots.length > 1 && pending.dispatchMode === "sequential"
                ? t("extConfirm.listSeq")
                : t("extConfirm.listDefault")
            }}
          </label>
          <div class="mf-ext-bot-list">
            <div v-for="(bot, idx) in pending.bots" :key="bot.id" class="mf-ext-bot-item">
              <div class="mf-ext-bot-head">
                <span
                  v-if="pending.bots.length > 1 && pending.dispatchMode === 'sequential'"
                  class="mf-target-order"
                >
                  {{ idx + 1 }}
                </span>
                <BotAvatar :bot-id="bot.id" />
                <strong>{{ bot.name }}</strong>
                <span class="mf-pill-subtle">{{ bot.api ? displayBotModeLabel(bot.api, locale) : "" }}</span>
                <span class="mf-pill-subtle">{{ botExecutionPermLabel(bot) }}</span>
              </div>
              <div class="mf-muted">{{ destinationSummary(bot) }}</div>
              <div
                v-if="pending.snapshotBundle?.byBotId[bot.id]"
                class="mf-muted"
                style="font-size: 11px; margin-top: 2px"
              >
                {{
                  t("extConfirm.snapshotMetrics", {
                    raw: formatBytes(pending.snapshotBundle.byBotId[bot.id].byteMetrics.rawTextBytes),
                    json: formatBytes(pending.snapshotBundle.byBotId[bot.id].byteMetrics.serializedRequestBytes),
                    host: formatBytes(pending.snapshotBundle.byBotId[bot.id].byteMetrics.hostWrappedInputBytes),
                    tokens: pending.snapshotBundle.byBotId[bot.id].byteMetrics.estimatedTokens,
                  })
                }}
                <template
                  v-if="(pending.snapshotBundle.byBotId[bot.id].breakdown.projectMemoryTokens ?? 0) > 0"
                >
                  ·
                  {{
                    t("sendPreview.memoryTokensPill", {
                      tokens: pending.snapshotBundle.byBotId[bot.id].breakdown.projectMemoryTokens,
                    })
                  }}
                </template>
              </div>
              <div
                v-for="conf in pending.snapshotBundle?.byBotId[bot.id]?.supersededReportConflicts ?? []"
                :key="`ext_sup_${bot.id}_${conf.superseded.id}`"
                class="mf-muted"
                style="font-size: 11px; margin-top: 2px; color: var(--warning-text)"
              >
                {{
                  t("sendPreview.supersededReportWarn", {
                    oldTitle: conf.superseded.title,
                    newTitle: conf.replacement?.title || t("sendPreview.supersededReportNoReplacement"),
                  })
                }}
              </div>
              <div
                v-if="pending.snapshotBundle?.byBotId[bot.id]?.unknownItems.length"
                class="mf-muted"
                style="font-size: 11px; margin-top: 2px"
              >
                {{ pending.snapshotBundle.byBotId[bot.id].unknownItems[0] }}
              </div>
            </div>
          </div>
        </div>

        <div class="mf-ops-hint-box">
          {{ t("extConfirm.safetyNote") }}
        </div>

        <label
          v-if="pending.requiresWriteConfirm"
          class="mf-checkbox-line"
          data-testid="ext-confirm-skip-write-line"
        >
          <input
            v-model="skipWriteConfirmFuture"
            type="checkbox"
            data-testid="ext-confirm-skip-write-checkbox"
          />
          <span>{{ t("extConfirm.skipWriteConfirmFuture") }}</span>
        </label>

        <label
          v-if="pending.crossBotQuote"
          class="mf-checkbox-line"
          data-testid="ext-confirm-skip-cross-quote-line"
        >
          <input
            v-model="skipCrossQuoteConfirmFuture"
            type="checkbox"
            data-testid="ext-confirm-skip-cross-quote-checkbox"
          />
          <span>{{ t("extConfirm.skipCrossQuoteConfirmFuture") }}</span>
        </label>

        <label v-if="pending.firstTimeBots.length > 0" class="mf-checkbox-line">
          <input v-model="rememberBots" type="checkbox" />
          <span>
            {{
              pending.requiresWriteConfirm || pending.crossBotQuote
                ? t("extConfirm.rememberBasicOnlyNote")
                : t("extConfirm.rememberBots")
            }}
          </span>
        </label>
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="store.cancelPendingExternalSend()">
          {{ t("common.cancel") }}
        </button>
        <button type="button" class="mf-btn primary" @click="handleConfirm">
          {{ t("extConfirm.confirmSend") }}
        </button>
      </div>
    </div>
  </div>
</template>
