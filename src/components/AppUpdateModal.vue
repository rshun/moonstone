<script setup lang="ts">
import { diagnostic } from "@/i18n/messages";
import { computed } from "vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";

const store = useWorkbenchStore();
const { t, locale } = useI18n();

const info = computed(() => store.appUpdateInfo);
const progress = computed(() => store.appUpdateProgress);

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso?: string): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  return dt.toLocaleString(locale.value, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const progressPercentText = computed(() => {
  if (!progress.value) return "0%";
  return `${Math.round(Math.min(100, Math.max(0, progress.value.percent)))}%`;
});

const progressByteSummary = computed(() => {
  const p = progress.value;
  if (!p || p.downloaded_bytes <= 0) return "";
  if (p.total_bytes > 0) {
    return `${formatBytes(p.downloaded_bytes)} / ${formatBytes(p.total_bytes)}`;
  }
  return formatBytes(p.downloaded_bytes);
});

function handleBackdropClick(): void {
  if (!store.installingAppUpdate) {
    store.closeAppUpdateModal();
  }
}
</script>

<template>
  <div
    v-if="store.appUpdateModalOpen && info"
    class="mf-modal-backdrop mf-modal-backdrop-confirm"
    role="dialog"
    aria-modal="true"
    data-testid="app-update-modal"
    @click.self="handleBackdropClick"
  >
    <div class="mf-modal mf-modal-wide">
      <div class="mf-modal-header">
        <div class="mf-update-header-title">
          <span class="mf-update-icon-badge">⬆</span>
          <div>
            <h3>{{ t("appUpdate.title", { ver: info.latest_version }) }}</h3>
            <div class="mf-ops-subtitle">
              <span>{{ t("appUpdate.current", { ver: info.current_version }) }}</span>
              <span v-if="formatDate(info.published_at)">
                {{ t("appUpdate.published", { date: formatDate(info.published_at) }) }}
              </span>
            </div>
          </div>
        </div>
        <button
          type="button"
          class="mf-icon-btn"
          :disabled="store.installingAppUpdate"
          :title="t('common.close')"
          @click="store.closeAppUpdateModal()"
        >
          ✕
        </button>
      </div>

      <div class="mf-modal-body">
        <div class="mf-ops-hint-box" style="font-weight: 600; margin-bottom: 10px">
          {{ t("appUpdate.promptLead", { ver: info.latest_version }) }}
        </div>
        <div class="mf-update-summary-card">
          <div class="mf-update-ver-flow">
            <span class="mf-ver-badge">v{{ info.current_version }}</span>
            <span class="mf-update-arrow">→</span>
            <span class="mf-ver-badge update">{{ t("appUpdate.latestBadge", { ver: info.latest_version }) }}</span>
            <span v-if="info.sha256" class="mf-ver-badge ok" :title="`SHA-256: ${info.sha256}`">
              {{ t("appUpdate.shaProtected") }}
            </span>
          </div>
          <div v-if="info.asset_name" class="mf-update-asset-meta">
            <span>{{ t("appUpdate.assetPkg") }} <code>{{ info.asset_name }}</code></span>
            <span v-if="formatBytes(info.asset_size)">({{ formatBytes(info.asset_size) }})</span>
          </div>
          <div class="mf-muted" style="font-size: 11.5px">
            {{ t("appUpdate.preserveNote") }}
          </div>
        </div>

        <div class="mf-field">
          <div class="mf-update-notes-head">
            <span>{{ t("appUpdate.notesTitle") }}</span>
            <button
              type="button"
              class="mf-link-btn"
              @click="store.openAppReleasePage()"
            >
              {{ t("appUpdate.viewGithub") }}
            </button>
          </div>
          <pre class="mf-update-notes-box">{{
            info.release_notes?.trim() || `Moonstone v${info.latest_version}`
          }}</pre>
        </div>

        <div v-if="store.installingAppUpdate || progress" class="mf-update-progress-card">
          <div class="mf-update-progress-top">
            <span class="mf-update-phase-msg">
              {{ diagnostic(progress?.message || "", t("appUpdate.preparing")) || t("appUpdate.preparing") }}
            </span>
            <span class="mf-update-pct">
              <template v-if="progressByteSummary">{{ progressByteSummary }} · </template>
              {{ progressPercentText }}
            </span>
          </div>
          <div class="mf-update-bar-track">
            <div
              class="mf-update-bar-fill"
              :style="{ width: `${Math.min(100, Math.max(2, progress?.percent || 2))}%` }"
            />
          </div>
        </div>

        <div v-if="store.appUpdateError" class="mf-ops-alert error">
          <div>❌ {{ diagnostic(store.appUpdateError) }}</div>
          <div style="margin-top: 6px">
            <button type="button" class="mf-mini-btn" @click="store.openAppReleasePage()">
              {{ t("appUpdate.manualDownload") }}
            </button>
          </div>
        </div>
      </div>

      <div class="mf-modal-footer">
        <button
          type="button"
          class="mf-mini-btn"
          :disabled="store.installingAppUpdate"
          @click="store.openAppReleasePage()"
        >
          {{ t("appUpdate.githubPageBtn") }}
        </button>
        <div class="mf-spacer" />
        <button
          type="button"
          class="mf-btn"
          :disabled="store.installingAppUpdate"
          @click="store.closeAppUpdateModal()"
        >
          {{ t("appUpdate.later") }}
        </button>
        <button
          type="button"
          class="mf-btn primary"
          :disabled="store.installingAppUpdate"
          @click="store.startAppAutoUpdate()"
        >
          {{
            store.installingAppUpdate
              ? t("appUpdate.updating")
              : info.can_auto_install
                ? t("appUpdate.updateNow")
                : t("appUpdate.goDownload")
          }}
        </button>
      </div>
    </div>
  </div>
</template>
