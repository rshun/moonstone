<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "@/i18n";
import { useWorkbenchStore } from "@/stores/workbench";

const store = useWorkbenchStore();
const { t } = useI18n();

const partialExport = computed(() => store.pendingPartialExport);
const permBlock = computed(() => store.pendingPermissionBlock);
const locateSwitch = computed(() => store.pendingLocateViewSwitch);

const locateSwitchLeadText = computed(() => {
  const ls = locateSwitch.value;
  if (!ls) return "";
  if (ls.hiddenByFilter && ls.hiddenByCompareView) {
    return t("safetyGate.locateSwitchBothLead");
  }
  if (ls.hiddenByCompareView) {
    return t("safetyGate.locateSwitchCompareLead");
  }
  return t("safetyGate.locateSwitchFilterLead");
});

const permReasonText = computed(() => {
  const b = permBlock.value;
  if (!b) return "";
  if (b.reason === "project_read_only") {
    return t("safetyGate.permReasonReadOnly", { bot: b.botName });
  }
  if (b.reason === "scope_too_broad") {
    return t("safetyGate.permReasonTooBroad", { bot: b.botName });
  }
  return t("safetyGate.permReasonUnknown", { bot: b.botName });
});
</script>

<template>
  <!-- 1. BASE-02 / R-24 Partial Export Confirmation Gate -->
  <div
    v-if="partialExport"
    class="mf-modal-backdrop mf-modal-backdrop-confirm"
    @click.self="store.cancelPendingPartialExport()"
  >
    <div class="mf-modal">
      <div class="mf-modal-header">
        <h3>{{ t("safetyGate.partialExportTitle") }}</h3>
        <button type="button" class="mf-icon-btn" @click="store.cancelPendingPartialExport()">
          ✕
        </button>
      </div>

      <div class="mf-modal-body">
        <div class="mf-danger-confirm-box">
          <div>{{ t("safetyGate.partialExportLead") }}</div>
          <div style="margin-top: 8px; font-weight: 600">
            {{
              t("safetyGate.partialCounts", {
                normal: partialExport.summary.normalCount,
                degraded: partialExport.summary.degradedCount,
                failed: partialExport.summary.failedCount,
                skipped: partialExport.summary.skippedCount,
              })
            }}
          </div>
          <div
            v-if="partialExport.summary.activelyExcludedCount > 0"
            class="mf-muted"
            style="margin-top: 4px"
          >
            {{
              t("safetyGate.partialActiveExcluded", {
                count: partialExport.summary.activelyExcludedCount,
              })
            }}
          </div>
        </div>

        <div v-if="partialExport.summary.degradedItems.length > 0" class="mf-field">
          <label>{{ t("safetyGate.partialDegradedListLabel") }}</label>
          <div class="mf-ext-bot-list">
            <div
              v-for="item in partialExport.summary.degradedItems.slice(0, 10)"
              :key="`${item.chatId}_${item.messageId}`"
              class="mf-ext-bot-item"
            >
              <div>
                <strong>{{ item.messageId }}</strong>
                <span v-if="item.topicTitle" class="mf-muted"> · {{ item.topicTitle }}</span>
              </div>
              <div class="mf-muted">{{ item.reason }}</div>
            </div>
          </div>
        </div>
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="store.cancelPendingPartialExport()">
          {{ t("common.cancel") }}
        </button>
        <button
          type="button"
          class="mf-btn primary"
          @click="void store.confirmPendingPartialExport()"
        >
          {{ t("safetyGate.partialConfirmBtn") }}
        </button>
      </div>
    </div>
  </div>

  <!-- 2. BASE-03 / R-32 Channel Execution Write Scope Discrepancy Gate -->
  <div
    v-else-if="permBlock"
    class="mf-modal-backdrop mf-modal-backdrop-confirm"
    @click.self="store.cancelPendingPermissionBlock()"
  >
    <div class="mf-modal">
      <div class="mf-modal-header">
        <h3>{{ t("safetyGate.permBlockTitle") }}</h3>
        <button type="button" class="mf-icon-btn" @click="store.cancelPendingPermissionBlock()">
          ✕
        </button>
      </div>

      <div class="mf-modal-body">
        <div class="mf-danger-confirm-box">
          <div>{{ permReasonText }}</div>
        </div>

        <div class="mf-field">
          <label>{{ t("safetyGate.permApprovedLabel") }}</label>
          <div class="mf-ops-hint-box">
            <template v-if="permBlock.approvedWriteDirs.length > 0">
              <div v-for="dir in permBlock.approvedWriteDirs" :key="`app_${dir}`">
                <code>{{ dir }}</code>
              </div>
            </template>
            <span v-else>{{ t("safetyGate.permNoneReadOnly") }}</span>
          </div>
        </div>

        <div class="mf-field">
          <label>{{ t("safetyGate.permActualLabel") }}</label>
          <div class="mf-ops-hint-box">
            <template v-if="permBlock.actualChannelWriteDirs.length > 0">
              <div v-for="dir in permBlock.actualChannelWriteDirs" :key="`act_${dir}`">
                <code>{{ dir }}</code>
              </div>
            </template>
            <span v-else>{{ t("safetyGate.permUnknownScope") }}</span>
          </div>
        </div>
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="store.cancelPendingPermissionBlock()">
          {{ t("common.cancel") }}
        </button>
        <button
          v-if="permBlock.canSwitchToReadOnly"
          type="button"
          class="mf-btn"
          @click="void store.switchBlockedBotToReadOnlyAndRetry()"
        >
          {{ t("safetyGate.permSwitchReadOnlyBtn") }}
        </button>
        <button
          v-if="permBlock.reauthorizableWriteDirs && permBlock.reauthorizableWriteDirs.length > 0"
          type="button"
          class="mf-btn primary"
          @click="void store.reauthorizeBlockedProjectScopeAndRetry()"
        >
          {{ t("safetyGate.permReauthorizeBtn") }}
        </button>
      </div>
    </div>
  </div>

  <!-- 3. UX-04 / P-09 / R-21 Temporary Filter / Compare-View Switch Gate -->
  <div
    v-else-if="locateSwitch"
    class="mf-modal-backdrop mf-modal-backdrop-confirm"
    @click.self="store.cancelPendingLocateViewSwitch()"
  >
    <div class="mf-modal">
      <div class="mf-modal-header">
        <h3>{{ t("safetyGate.locateSwitchTitle") }}</h3>
        <button type="button" class="mf-icon-btn" @click="store.cancelPendingLocateViewSwitch()">
          ✕
        </button>
      </div>

      <div class="mf-modal-body">
        <div class="mf-danger-confirm-box">
          <div>{{ locateSwitchLeadText }}</div>
        </div>
        <div class="mf-ops-hint-box">
          {{ t("safetyGate.locateSwitchHint") }}
        </div>
      </div>

      <div class="mf-modal-footer">
        <div class="mf-spacer" />
        <button type="button" class="mf-btn" @click="store.cancelPendingLocateViewSwitch()">
          {{ t("common.cancel") }}
        </button>
        <button
          type="button"
          class="mf-btn primary"
          @click="void store.confirmPendingLocateViewSwitch()"
        >
          {{ t("safetyGate.locateSwitchConfirmBtn") }}
        </button>
      </div>
    </div>
  </div>
</template>
