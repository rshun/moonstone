<script setup lang="ts">
import { diagnostic } from "@/i18n/messages";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import BotAvatar from "@/components/BotAvatar.vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";
import type {
  BotConfig,
  BotUpgradeCheckInfo,
  BotUpgradeTarget,
} from "@/types/workbench";

const props = defineProps<{ open: boolean; botId: string | null }>();
const emit = defineEmits<{
  (e: "close"): void;
  (e: "open-edit", bot: BotConfig): void;
}>();

const store = useWorkbenchStore();
const { t } = useI18n();

const busyLifecycle = ref(false);
const togglingAutostart = ref(false);
const checkingUpgrade = ref(false);
const runningUpgrade = ref<BotUpgradeTarget | null>(null);
let panelGeneration = 0;
const upgradeInfo = ref<BotUpgradeCheckInfo | null>(null);
const upgradeError = ref<string | null>(null);
const upgradeSummary = ref<string | null>(null);

const logContent = ref("");
const loadingLog = ref(false);
const logError = ref<string | null>(null);
const autoRefreshLog = ref(false);
const logCopied = ref(false);
const logBoxRef = ref<HTMLPreElement | null>(null);
let logPollTimer: number | null = null;

const bot = computed<BotConfig | null>(() => {
  if (!props.botId) return null;
  return store.bots.find((b) => b.id === props.botId) || null;
});

const runtime = computed(() => {
  if (!props.botId) return undefined;
  return store.botRuntime[props.botId];
});

const isOnline = computed(() => runtime.value?.status === "online");
const isConnecting = computed(() => runtime.value?.status === "connecting");
const isManaged = computed(() => Boolean(bot.value?.exePath && bot.value?.dir));

// agent-bot v0.9.1 does not send DirectUpdateReady. agy checks for updates on invocation.
const directCLI = computed(() => {
  const info = upgradeInfo.value;
  return info?.cli_supported && !info.cli_latest && /^Antigravity( CLI)?$/i.test(info.cli_display);
});
const canUpdateCLI = computed(() => {
  const info = upgradeInfo.value;
  return info?.cli_supported && info.cli_writable && !info.cli_error &&
    info.cli_update_available;
});
const canUpdateBot = computed(() => upgradeInfo.value?.bot_update_available && upgradeInfo.value.bot_writable);
const hasAnyUpdate = computed(() => canUpdateBot.value || canUpdateCLI.value);
const upgradeBusy = computed(() => !isOnline.value || checkingUpgrade.value || !!runningUpgrade.value);

function stopLogTimer(): void {
  if (logPollTimer !== null) {
    window.clearInterval(logPollTimer);
    logPollTimer = null;
  }
}

function syncLogTimer(): void {
  stopLogTimer();
  if (props.open && autoRefreshLog.value && bot.value?.logPath) {
    logPollTimer = window.setInterval(() => {
      void loadLog(true);
    }, 2500);
  }
}

async function handleStart(): Promise<void> {
  if (!bot.value || busyLifecycle.value) return;
  busyLifecycle.value = true;
  try {
    await store.startManagedBot(bot.value.id);
    window.setTimeout(() => {
      if (props.open && bot.value?.logPath) {
        void loadLog(true);
      }
    }, 1200);
  } finally {
    busyLifecycle.value = false;
  }
}

async function handleStop(): Promise<void> {
  if (!bot.value || busyLifecycle.value) return;
  busyLifecycle.value = true;
  try {
    await store.stopManagedBot(bot.value.id);
  } finally {
    busyLifecycle.value = false;
  }
}

async function handleRestart(): Promise<void> {
  if (!bot.value || busyLifecycle.value) return;
  busyLifecycle.value = true;
  try {
    await store.restartManagedBot(bot.value.id);
    window.setTimeout(() => {
      if (props.open && bot.value?.logPath) {
        void loadLog(true);
      }
    }, 1500);
  } finally {
    busyLifecycle.value = false;
  }
}

async function handleToggleAutostart(): Promise<void> {
  if (!bot.value || togglingAutostart.value) return;
  togglingAutostart.value = true;
  try {
    await store.setManagedBotAutostart(bot.value.id, !bot.value.autoStart);
  } finally {
    togglingAutostart.value = false;
  }
}

async function handleCheckUpgrade(): Promise<void> {
  if (!bot.value || upgradeBusy.value) return;
  const generation = panelGeneration;
  checkingUpgrade.value = true;
  upgradeError.value = null;
  upgradeSummary.value = null;
  try {
    const info = await store.checkManagedBotUpgrade(bot.value.id);
    if (generation === panelGeneration) upgradeInfo.value = info;
  } catch (err) {
    if (generation !== panelGeneration) return;
    upgradeInfo.value = null;
    upgradeError.value = err instanceof Error ? err.message : t("botOps.msg.checkUpdateFailed");
  } finally {
    if (generation === panelGeneration) checkingUpgrade.value = false;
  }
}

async function handleRunUpgrade(target: BotUpgradeTarget): Promise<void> {
  if (!bot.value || upgradeBusy.value || !upgradeInfo.value) return;
  const generation = panelGeneration;
  const id = bot.value.id;
  const before = upgradeInfo.value;
  runningUpgrade.value = target;
  upgradeError.value = null;
  upgradeSummary.value = null;
  try {
    const expectedTag =
      target === "bot" || target === "all" ? upgradeInfo.value?.bot_latest || "" : "";
    const res = await store.triggerManagedBotUpgrade(id, target, expectedTag);
    if (generation !== panelGeneration) return;
    if (res.restarting) {
      upgradeSummary.value = diagnostic(res.summary || "", t("botOps.msg.updateExecuted")) || t("botOps.msg.restarting");
      return;
    }
    const after = await store.checkManagedBotUpgrade(id);
    if (generation !== panelGeneration) return;
    upgradeInfo.value = after;
    if (target !== "bot") {
      if (after.cli_error || !after.cli_current) {
        upgradeError.value = diagnostic(after.cli_error || "") || t("botOps.msg.cliVersionUnreadable");
        return;
      }
      if (after.cli_update_available ||
          (before.cli_update_available && after.cli_current === before.cli_current)) {
        const hint = /codex/i.test(before.cli_display)
          ? t("botOps.msg.codexBinHint")
          : t("botOps.msg.cliPathHint");
        upgradeError.value = t("botOps.msg.cliUnchanged", { version: after.cli_current || "", hint });
        return;
      }
      if (target === "cli" && directCLI.value && before.cli_current === after.cli_current) {
        upgradeSummary.value = t("botOps.msg.agyUnchanged", { version: after.cli_current || "" });
        return;
      }
    }
    upgradeSummary.value = diagnostic(res.summary || "", t("botOps.msg.updateExecuted")) || t("botOps.msg.updateExecuted");
  } catch (err) {
    if (generation !== panelGeneration) return;
    upgradeError.value = err instanceof Error ? err.message : t("botOps.msg.updateFailed");
  } finally {
    if (generation === panelGeneration) runningUpgrade.value = null;
  }
}

async function loadLog(silent = false): Promise<void> {
  if (!bot.value?.logPath) return;
  if (!silent) loadingLog.value = true;
  logError.value = null;
  try {
    logContent.value = await store.fetchManagedBotLog(bot.value.id, 32768);
    await nextTick();
    if (logBoxRef.value) {
      logBoxRef.value.scrollTop = logBoxRef.value.scrollHeight;
    }
  } catch (err) {
    logError.value = err instanceof Error ? err.message : t("botOps.msg.logReadFailed");
  } finally {
    if (!silent) loadingLog.value = false;
  }
}

async function copyLog(): Promise<void> {
  if (!logContent.value) return;
  try {
    await navigator.clipboard.writeText(logContent.value);
    logCopied.value = true;
    window.setTimeout(() => {
      logCopied.value = false;
    }, 1800);
  } catch {
    store.showToast(t("botOps.msg.logCopyFailed"));
  }
}

async function sendQuickCommandToDm(cmdText: string): Promise<void> {
  if (!bot.value) return;
  await store.selectDM(bot.value.id);
  emit("close");
  await store.sendChatMessage(cmdText);
}

watch(
  () => [props.open, props.botId],
  ([isOpen]) => {
    panelGeneration++;
    checkingUpgrade.value = false;
    runningUpgrade.value = null;
    upgradeInfo.value = null;
    upgradeError.value = null;
    upgradeSummary.value = null;
    logContent.value = "";
    logError.value = null;
    stopLogTimer();
    if (isOpen && bot.value) {
      if (bot.value.logPath) {
        void loadLog(false);
      }
      if (isOnline.value) {
        void handleCheckUpgrade();
      }
      syncLogTimer();
    }
  },
  { immediate: true },
);

watch(autoRefreshLog, () => {
  syncLogTimer();
});

watch(isOnline, (nowOnline, wasOnline) => {
  if (props.open && nowOnline && !wasOnline) {
    void handleCheckUpgrade();
    if (bot.value?.logPath) {
      void loadLog(true);
    }
  }
});

onBeforeUnmount(() => {
  stopLogTimer();
});
</script>

<template>
  <div v-if="open && bot" class="mf-modal-backdrop" @click.self="emit('close')">
    <div class="mf-modal mf-modal-ops">
      <div class="mf-modal-header">
        <div class="mf-ops-title-wrap">
          <BotAvatar class="mf-ops-avatar" :bot-id="bot.id" />
          <div>
            <h3>{{ t("botOps.title", { name: bot.name }) }}</h3>
            <div class="mf-ops-subtitle">
              <span>127.0.0.1:{{ bot.port }}</span>
              <span v-if="runtime?.engine || bot.engine">
                {{ t("botOps.enginePrefix", { engine: runtime?.engine || bot.engine || "" }) }}
              </span>
              <span v-if="runtime?.version">· {{ runtime.version }}</span>
              <span v-if="runtime?.latencyMs">· {{ runtime.latencyMs }}ms</span>
            </div>
          </div>
        </div>
        <div class="mf-ops-header-actions">
          <button type="button" class="mf-mini-btn" @click="emit('open-edit', bot)">
            {{ t("botOps.connConfig") }}
          </button>
          <button type="button" class="mf-icon-btn" @click="emit('close')">✕</button>
        </div>
      </div>

      <div class="mf-modal-body">
        <!-- Card 1: Lifecycle & Auto-Start -->
        <section class="mf-ops-card">
          <div class="mf-ops-card-head">
            <div class="mf-ops-status-line">
              <span class="mf-ops-section-title">{{ t("botOps.lifecycleTitle") }}</span>
              <span
                class="mf-ops-status-pill"
                :class="runtime?.status || 'offline'"
              >
                {{
                  isOnline
                    ? t("botOps.statusOnline")
                    : isConnecting
                      ? t("botOps.statusConnecting")
                      : t("botOps.statusOffline")
                }}
              </span>
            </div>

            <div class="mf-ops-btn-group">
              <button
                v-if="!isOnline && isManaged"
                type="button"
                class="mf-btn primary"
                :disabled="busyLifecycle || isConnecting"
                @click="handleStart"
              >
                {{ isConnecting ? t("botOps.starting") : t("botOps.startBtn") }}
              </button>
              <template v-if="isOnline">
                <button
                  type="button"
                  class="mf-btn"
                  :disabled="busyLifecycle"
                  @click="handleRestart"
                >
                  {{ t("botOps.restartBtn") }}
                </button>
                <button
                  type="button"
                  class="mf-btn danger"
                  :disabled="busyLifecycle"
                  @click="handleStop"
                >
                  {{ t("botOps.stopBtn") }}
                </button>
              </template>
            </div>
          </div>

          <div v-if="isManaged" class="mf-ops-meta-path" :title="bot.exePath">
            {{ t("botOps.managedExe") }} <code>{{ bot.exePath }}</code>
          </div>
          <div v-else class="mf-ops-hint-box">
            {{ t("botOps.unmanagedHint") }}
          </div>

          <div v-if="isManaged" class="mf-ops-autostart-row">
            <div>
              <div class="mf-ops-autostart-title">{{ t("botOps.autostartTitle") }}</div>
              <div class="mf-muted">{{ t("botOps.autostartDesc") }}</div>
            </div>
            <button
              type="button"
              class="mf-switch-btn"
              :class="{ on: Boolean(bot.autoStart) }"
              :disabled="togglingAutostart"
              @click="handleToggleAutostart"
            >
              <span class="mf-switch-knob" />
              <span class="mf-switch-label">{{ bot.autoStart ? t("settings.notificationsOn") : t("settings.notificationsOff") }}</span>
            </button>
          </div>
        </section>

        <!-- Card 2: Online Version Check & Atomic Upgrade -->
        <section class="mf-ops-card">
          <div class="mf-ops-card-head">
            <span class="mf-ops-section-title">{{ t("botOps.upgradeTitle") }}</span>
            <button
              type="button"
              class="mf-mini-btn"
              :disabled="upgradeBusy"
              @click="handleCheckUpgrade"
            >
              {{ checkingUpgrade ? t("sidebar.checkingUpdate") : t("settings.checkUpdateBtn") }}
            </button>
          </div>

          <div v-if="!isOnline" class="mf-muted">
            {{ t("botOps.upgradeNeedOnline") }}
          </div>

          <div v-else-if="upgradeError" class="mf-ops-alert error">
            ❌ {{ upgradeError }}
          </div>

          <template v-if="upgradeInfo">
            <div class="mf-upgrade-grid">
              <div class="mf-upgrade-item">
                <div class="mf-upgrade-name">
                  <span>{{ t("botOps.coreName") }}</span>
                  <span
                    v-if="upgradeInfo.bot_update_available"
                    class="mf-ver-badge update"
                  >
                    {{ t("botOps.updatable") }}
                  </span>
                  <span v-else-if="upgradeInfo.bot_is_dev" class="mf-ver-badge">{{ t("botOps.devBuild") }}</span>
                  <span v-else class="mf-ver-badge ok">{{ t("common.latest") }}</span>
                </div>
                <div class="mf-upgrade-ver">
                  <code>{{ upgradeInfo.bot_current || t("common.unknown") }}</code>
                  <span v-if="upgradeInfo.bot_latest">
                    → <code>{{ upgradeInfo.bot_latest }}</code>
                  </span>
                </div>
                <div v-if="upgradeInfo.bot_error" class="mf-upgrade-note warn">
                  {{ diagnostic(upgradeInfo.bot_error, t("botOps.msg.checkUpdateFailed")) }}
                </div>
                <div v-else-if="upgradeInfo.bot_write_hint" class="mf-upgrade-note">
                  {{ diagnostic(upgradeInfo.bot_write_hint, "Check installation permissions and the executable path.") }}
                </div>
              </div>

              <div v-if="upgradeInfo.cli_supported" class="mf-upgrade-item">
                <div class="mf-upgrade-name">
                  <span>{{ upgradeInfo.cli_display || t("botOps.cliFallbackName") }}</span>
                  <span v-if="upgradeInfo.cli_error" class="mf-ver-badge">{{ t("botOps.checkFailed") }}</span>
                  <span
                    v-else-if="upgradeInfo.cli_update_available"
                    class="mf-ver-badge update"
                  >
                    {{ t("botOps.updatable") }}
                  </span>
                  <span v-else-if="directCLI" class="mf-ver-badge">{{ t("botOps.onDemand") }}</span>
                  <span v-else-if="!upgradeInfo.cli_latest" class="mf-ver-badge">{{ t("common.unknown") }}</span>
                  <span v-else class="mf-ver-badge ok">{{ t("common.latest") }}</span>
                </div>
                <div class="mf-upgrade-ver">
                  <code>{{ upgradeInfo.cli_current || t("common.unknown") }}</code>
                  <span v-if="upgradeInfo.cli_latest">
                    → <code>{{ upgradeInfo.cli_latest }}</code>
                  </span>
                </div>
                <div v-if="upgradeInfo.cli_error" class="mf-upgrade-note warn">
                  {{ diagnostic(upgradeInfo.cli_error, t("botOps.msg.checkUpdateFailed")) }}
                </div>
                <div v-else-if="upgradeInfo.cli_write_hint" class="mf-upgrade-note">
                  {{ diagnostic(upgradeInfo.cli_write_hint, "Check installation permissions and the executable path.") }}
                </div>
              </div>
            </div>

            <div class="mf-upgrade-actions">
              <button
                type="button"
                class="mf-btn"
                :class="{ primary: hasAnyUpdate }"
                :disabled="upgradeBusy || !hasAnyUpdate"
                @click="handleRunUpgrade(canUpdateBot ? (canUpdateCLI ? 'all' : 'bot') : 'cli')"
              >
                {{ runningUpgrade === "all" ? t("botOps.upgrading") : t("botOps.upgradeAll") }}
              </button>
              <button
                type="button"
                class="mf-mini-btn"
                :disabled="
                  upgradeBusy || !canUpdateBot
                "
                @click="handleRunUpgrade('bot')"
              >
                {{ runningUpgrade === "bot" ? t("botOps.upgradingBot") : t("botOps.upgradeBotOnly") }}
              </button>
              <button
                v-if="upgradeInfo.cli_supported"
                type="button"
                class="mf-mini-btn"
                :disabled="upgradeBusy || !(canUpdateCLI || (directCLI && upgradeInfo.cli_writable && !upgradeInfo.cli_error))"
                @click="handleRunUpgrade('cli')"
              >
                {{ runningUpgrade === "cli" ? t("botOps.upgradingCli") : directCLI ? t("botOps.upgradeCliDemand") : t("botOps.upgradeCliOnly") }}
              </button>
              <span
                v-if="upgradeInfo.auto_upgrade"
                class="mf-muted"
                style="margin-left: auto"
              >
                {{
                  t("botOps.autoUpgradeDaily", {
                    clock: upgradeInfo.auto_clock || upgradeInfo.auto_upgrade_clock || t("common.enabled"),
                  })
                }}
              </span>
            </div>
          </template>

          <div v-if="upgradeSummary" class="mf-ops-alert ok">
            {{ upgradeSummary }}
          </div>
        </section>

        <!-- Card 2.5: Quick MCP & Skill Inspection / Management -->
        <section class="mf-ops-card">
          <div class="mf-ops-card-head">
            <span class="mf-ops-section-title">{{ t("botOps.extCardTitle") }}</span>
            <div class="mf-ops-btn-group">
              <button
                type="button"
                class="mf-mini-btn"
                :disabled="!isOnline"
                @click="sendQuickCommandToDm('/mcp list')"
              >
                {{ t("botOps.mcpListBtn") }}
              </button>
              <button
                type="button"
                class="mf-mini-btn"
                :disabled="!isOnline"
                @click="sendQuickCommandToDm('/mcp doctor')"
              >
                {{ t("botOps.mcpDoctorBtn") }}
              </button>
              <button
                type="button"
                class="mf-mini-btn"
                :disabled="!isOnline"
                @click="sendQuickCommandToDm('/status')"
              >
                {{ t("botOps.fullStatusBtn") }}
              </button>
            </div>
          </div>
          <div class="mf-ops-hint-box">
            {{ t("botOps.extCardHint") }}
          </div>
        </section>

        <!-- Card 3: Tail Log Viewer -->
        <section class="mf-ops-card">
          <div class="mf-ops-card-head">
            <span class="mf-ops-section-title">{{ t("botOps.logTitle") }}</span>
            <div class="mf-ops-log-tools">
              <label v-if="bot.logPath" class="mf-checkbox-line" style="font-size: 12px">
                <input v-model="autoRefreshLog" type="checkbox" />
                <span>{{ t("botOps.logAutoRefresh") }}</span>
              </label>
              <button
                type="button"
                class="mf-mini-btn"
                :disabled="!bot.logPath || loadingLog"
                @click="loadLog(false)"
              >
                {{ loadingLog ? t("botOps.logLoading") : `↻ ${t("common.refresh")}` }}
              </button>
              <button
                type="button"
                class="mf-mini-btn"
                :disabled="!logContent"
                @click="copyLog"
              >
                {{ logCopied ? `✅ ${t("common.copied")}` : `📋 ${t("common.copy")}` }}
              </button>
            </div>
          </div>

          <div v-if="bot.logPath" class="mf-ops-meta-path" :title="bot.logPath">
            {{ t("botOps.logPath") }} <code>{{ bot.logPath }}</code>
          </div>

          <div v-if="!bot.logPath" class="mf-muted">
            {{ t("botOps.logMissing") }}
          </div>
          <div v-else-if="logError" class="mf-ops-alert error">❌ {{ logError }}</div>
          <pre v-else ref="logBoxRef" class="mf-ops-log-box">{{
            logContent || t("botOps.logEmpty")
          }}</pre>
        </section>
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="emit('close')">{{ t("common.close") }}</button>
      </div>
    </div>
  </div>
</template>
