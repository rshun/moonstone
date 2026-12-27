<script setup lang="ts">
import { diagnostic } from "@/i18n/messages";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n, type I18nKey } from "@/i18n";
import { CONTEXT_BUDGET_PRESETS } from "@/services/contextPipeline";
import {
  computeNarrowedSelectionToFit,
  createDefaultDocSelection,
  evaluateDocExcerptSelection,
} from "@/services/docExtract";
import { useWorkbenchStore } from "@/stores/workbench";
import type { ContextBudgetPreset, DocSelectionInput } from "@/types/workbench";
import { formatBytes } from "@/utils/id";

const store = useWorkbenchStore();
const { t, locale } = useI18n();

const BUDGET_LABEL_KEYS: Record<ContextBudgetPreset, I18nKey> = {
  compact: "composer.budgetCompact",
  standard: "composer.budgetStandard",
  large: "composer.budgetLarge",
  max: "composer.budgetMax",
};

const modalState = computed(() => store.docExtractModalState);
const result = computed(() => modalState.value?.result ?? null);

const pdfMode = ref<"page_range" | "page_list">("page_range");
const startPage = ref(1);
const endPage = ref(1);
const selectedPages = ref<number[]>([]);

const docxMode = ref<"sections" | "char_range">("sections");
const selectedSectionIndices = ref<number[]>([]);
const startChar = ref(1);
const endChar = ref(1);

function applySelectionToDraftRefs(sel: DocSelectionInput): void {
  if (sel.pdfMode) pdfMode.value = sel.pdfMode;
  if (typeof sel.startPage === "number") startPage.value = sel.startPage;
  if (typeof sel.endPage === "number") endPage.value = sel.endPage;
  if (Array.isArray(sel.selectedPages)) selectedPages.value = [...sel.selectedPages];
  if (sel.docxMode) docxMode.value = sel.docxMode;
  if (Array.isArray(sel.selectedSectionIndices)) {
    selectedSectionIndices.value = [...sel.selectedSectionIndices];
  }
  if (typeof sel.startChar === "number") startChar.value = sel.startChar;
  if (typeof sel.endChar === "number") endChar.value = sel.endChar;
}

watch(
  () => [modalState.value?.open, modalState.value?.result, modalState.value?.editingDocId] as const,
  ([isOpen, res, editingId]) => {
    if (!isOpen || !res || res.status !== "ok") return;
    if (editingId && modalState.value?.chatId) {
      const existing = store
        .getStagedExtractedDocs(modalState.value.chatId)
        .find((d) => d.id === editingId);
      if (existing) {
        applySelectionToDraftRefs({
          ...createDefaultDocSelection(res),
          ...existing.selection,
        });
        return;
      }
    }
    applySelectionToDraftRefs(createDefaultDocSelection(res));
  },
  { immediate: true },
);

const currentSelectionInput = computed<DocSelectionInput>(() => ({
  pdfMode: pdfMode.value,
  startPage: startPage.value,
  endPage: endPage.value,
  selectedPages: selectedPages.value,
  docxMode: docxMode.value,
  selectedSectionIndices: selectedSectionIndices.value,
  startChar: startChar.value,
  endChar: endChar.value,
}));

const existingUsedTurnTokens = computed(() => {
  const cid = modalState.value?.chatId;
  if (!cid) return 0;
  const editId = modalState.value?.editingDocId;
  return store
    .getStagedExtractedDocs(cid)
    .filter((d) => d.id !== editId)
    .reduce((sum, d) => sum + d.estimatedTokens, 0);
});

const evaluated = computed(() => {
  const res = result.value;
  if (!res) return null;
  return evaluateDocExcerptSelection({
    result: res,
    selection: currentSelectionInput.value,
    budgetPreset: store.contextBudgetPreset,
    existingUsedTurnTokens: existingUsedTurnTokens.value,
    locale: locale.value,
  });
});

function togglePdfPage(pageNum: number): void {
  const idx = selectedPages.value.indexOf(pageNum);
  if (idx >= 0) {
    selectedPages.value.splice(idx, 1);
  } else {
    selectedPages.value.push(pageNum);
    selectedPages.value.sort((a, b) => a - b);
  }
}

function selectAllPdfPages(): void {
  if (!result.value) return;
  selectedPages.value = result.value.pages.map((p) => p.pageNumber);
  startPage.value = 1;
  endPage.value = Math.max(1, result.value.pages.length);
}

function clearAllPdfPages(): void {
  selectedPages.value = [];
}

function toggleDocxSection(secIdx: number): void {
  const idx = selectedSectionIndices.value.indexOf(secIdx);
  if (idx >= 0) {
    selectedSectionIndices.value.splice(idx, 1);
  } else {
    selectedSectionIndices.value.push(secIdx);
    selectedSectionIndices.value.sort((a, b) => a - b);
  }
}

function selectAllDocxSections(): void {
  if (!result.value) return;
  selectedSectionIndices.value = result.value.sections.map((s) => s.index);
  startChar.value = 1;
  endChar.value = Math.max(1, result.value.totalChars);
}

function clearAllDocxSections(): void {
  selectedSectionIndices.value = [];
}

function handleNarrowToFit(): void {
  const res = result.value;
  if (!res || res.status !== "ok") return;
  const narrowed = computeNarrowedSelectionToFit({
    result: res,
    currentSelection: currentSelectionInput.value,
    budgetPreset: store.contextBudgetPreset,
    existingUsedTurnTokens: existingUsedTurnTokens.value,
    locale: locale.value,
  });
  applySelectionToDraftRefs(narrowed);
}

function handleConfirm(): void {
  if (!evaluated.value?.canConfirm) return;
  store.confirmDocExtractSelection(currentSelectionInput.value);
}

function errorTitleAndDesc(status: string): { title: string; desc: string } {
  switch (status) {
    case "encrypted":
      return {
        title: t("docExtract.err.encryptedTitle"),
        desc: t("docExtract.err.encryptedDesc"),
      };
    case "scanned_or_empty":
      return {
        title: t("docExtract.err.scannedTitle"),
        desc: t("docExtract.err.scannedDesc"),
      };
    case "file_too_large":
      return {
        title: t("docExtract.err.tooLargeTitle"),
        desc: t("docExtract.err.tooLargeDesc"),
      };
    case "parse_timeout":
      return {
        title: t("docExtract.err.timeoutTitle"),
        desc: t("docExtract.err.timeoutDesc"),
      };
    case "unsupported_format":
      return {
        title: t("docExtract.err.unsupportedTitle"),
        desc: t("docExtract.err.unsupportedDesc"),
      };
    case "corrupted":
    default:
      return {
        title: t("docExtract.err.corruptedTitle"),
        desc: t("docExtract.err.corruptedDesc"),
      };
  }
}

function handleKeydown(ev: KeyboardEvent): void {
  if (ev.key === "Escape" && modalState.value?.open && !modalState.value.loading) {
    store.closeDocExtractModal();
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
    v-if="modalState?.open"
    class="mf-modal-backdrop"
    role="dialog"
    aria-modal="true"
    data-testid="doc-extract-modal"
    @click.self="!modalState.loading && store.closeDocExtractModal()"
  >
    <div class="mf-modal mf-modal-wide mf-doc-extract-modal">
      <div class="mf-modal-header">
        <div>
          <h3>📄 {{ t("docExtract.modalTitle") }}</h3>
          <div class="mf-muted" style="font-size: 12px; margin-top: 2px">
            {{ t("docExtract.modalSubtitle") }}
          </div>
        </div>
        <button
          type="button"
          class="mf-icon-btn"
          :disabled="modalState.loading"
          :title="t('common.close')"
          @click="store.closeDocExtractModal()"
        >
          ✕
        </button>
      </div>

      <div class="mf-modal-body mf-doc-extract-body">
        <!-- Loading State -->
        <div v-if="modalState.loading" class="mf-doc-extract-loading">
          {{ t("docExtract.loading") }}
        </div>

        <template v-else-if="result">
          <!-- File Metadata Pills (Never displays guessed page count when totalPages is null!) -->
          <div class="mf-doc-extract-meta-bar">
            <strong class="mf-doc-extract-filename">📄 {{ result.fileName }}</strong>
            <span class="mf-pill-subtle">
              {{ t("docExtract.metaFormat", { kind: result.docKind.toUpperCase() }) }}
            </span>
            <span v-if="result.fileSizeBytes > 0" class="mf-pill-subtle">
              {{ t("docExtract.metaSize", { size: formatBytes(result.fileSizeBytes) }) }}
            </span>
            <span
              v-if="result.docKind === 'pdf' && typeof result.totalPages === 'number'"
              class="mf-pill-subtle"
              data-testid="doc-extract-verified-pages"
            >
              {{ t("docExtract.metaPages", { pages: result.totalPages }) }}
            </span>
            <span
              v-if="result.docKind === 'docx' && result.sections.length > 0"
              class="mf-pill-subtle"
            >
              {{ t("docExtract.metaSections", { count: result.sections.length }) }}
            </span>
            <span v-if="result.status === 'ok'" class="mf-pill-subtle">
              {{ t("docExtract.metaTotalChars", { chars: result.totalChars }) }}
            </span>
          </div>

          <!-- Error / Blocked Document State (Encrypted / Corrupted / Scanned / Oversized / Timeout) -->
          <div
            v-if="result.status !== 'ok'"
            class="mf-doc-extract-error-card"
            :data-testid="`doc-extract-error-${result.status}`"
          >
            <div class="mf-doc-extract-error-title">
              {{ errorTitleAndDesc(result.status).title }}
            </div>
            <div class="mf-doc-extract-error-desc">
              {{ errorTitleAndDesc(result.status).desc }}
            </div>
            <div
              v-if="result.errorDetail && diagnostic(result.errorDetail)"
              class="mf-muted"
              style="font-size: 11.5px; margin-top: 6px"
            >
              {{ diagnostic(result.errorDetail) }}
            </div>
          </div>

          <!-- Valid Extraction Interactive Range & Preview Controls -->
          <template v-else-if="evaluated">
            <div
              v-if="result.catalogTruncated"
              class="mf-doc-extract-warn-banner"
              data-testid="doc-extract-catalog-truncated"
            >
              {{ t("docExtract.catalogTruncatedWarn") }}
            </div>

            <!-- PDF Page Selection Controls -->
            <div v-if="result.docKind === 'pdf'" class="mf-doc-extract-controls-card">
              <div class="mf-doc-extract-mode-bar">
                <div class="mf-doc-extract-mode-tabs">
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: pdfMode === 'page_range' }"
                    @click="pdfMode = 'page_range'"
                  >
                    {{ t("docExtract.pdfModeRange") }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: pdfMode === 'page_list' }"
                    @click="pdfMode = 'page_list'"
                  >
                    {{ t("docExtract.pdfModePages") }}
                  </button>
                </div>
                <div v-if="pdfMode === 'page_list'" class="mf-doc-extract-quick-btns">
                  <button type="button" class="mf-mini-btn" @click="selectAllPdfPages">
                    {{ t("docExtract.selectAllBtn") }}
                  </button>
                  <button type="button" class="mf-mini-btn" @click="clearAllPdfPages">
                    {{ t("docExtract.clearAllBtn") }}
                  </button>
                </div>
              </div>

              <div v-if="pdfMode === 'page_range'" class="mf-doc-extract-range-inputs">
                <label>
                  <span>{{ t("docExtract.pdfFromPage") }}</span>
                  <input
                    v-model.number="startPage"
                    type="number"
                    class="mf-input"
                    min="1"
                    :max="result.pages.length"
                  />
                </label>
                <span>—</span>
                <label>
                  <span>{{ t("docExtract.pdfToPage") }}</span>
                  <input
                    v-model.number="endPage"
                    type="number"
                    class="mf-input"
                    :min="startPage"
                    :max="result.pages.length"
                  />
                </label>
              </div>

              <div v-else class="mf-doc-extract-page-chips">
                <label
                  v-for="p in result.pages"
                  :key="p.pageNumber"
                  class="mf-doc-extract-page-chip"
                  :class="{
                    active: selectedPages.includes(p.pageNumber),
                    empty: p.isEmpty,
                  }"
                >
                  <input
                    type="checkbox"
                    :checked="selectedPages.includes(p.pageNumber)"
                    @change="togglePdfPage(p.pageNumber)"
                  />
                  <span>P{{ p.pageNumber }}</span>
                  <span class="mf-muted" style="font-size: 11px">
                    {{ p.isEmpty ? t("docExtract.pdfPageChipEmpty") : `${p.charCount}` }}
                  </span>
                </label>
              </div>
            </div>

            <!-- DOCX Section / Character Range Selection Controls -->
            <div v-else-if="result.docKind === 'docx'" class="mf-doc-extract-controls-card">
              <div class="mf-doc-extract-mode-bar">
                <div class="mf-doc-extract-mode-tabs">
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: docxMode === 'sections' }"
                    @click="docxMode = 'sections'"
                  >
                    {{ t("docExtract.docxModeSections") }}
                  </button>
                  <button
                    type="button"
                    class="mf-mini-btn"
                    :class="{ primary: docxMode === 'char_range' }"
                    @click="docxMode = 'char_range'"
                  >
                    {{ t("docExtract.docxModeChars") }}
                  </button>
                </div>
                <div v-if="docxMode === 'sections'" class="mf-doc-extract-quick-btns">
                  <button type="button" class="mf-mini-btn" @click="selectAllDocxSections">
                    {{ t("docExtract.selectAllBtn") }}
                  </button>
                  <button type="button" class="mf-mini-btn" @click="clearAllDocxSections">
                    {{ t("docExtract.clearAllBtn") }}
                  </button>
                </div>
              </div>

              <div v-if="docxMode === 'sections'" class="mf-doc-extract-section-list">
                <label
                  v-for="sec in result.sections"
                  :key="sec.index"
                  class="mf-doc-extract-section-row"
                  :class="{ active: selectedSectionIndices.includes(sec.index) }"
                  :style="{ paddingLeft: `${8 + Math.max(0, sec.level - 1) * 14}px` }"
                >
                  <input
                    type="checkbox"
                    :checked="selectedSectionIndices.includes(sec.index)"
                    @change="toggleDocxSection(sec.index)"
                  />
                  <span class="mf-doc-extract-sec-title">
                    #{{ sec.index }} · {{ sec.title }}
                  </span>
                  <span class="mf-muted" style="font-size: 11.5px; flex-shrink: 0">
                    {{ sec.charCount }}
                  </span>
                </label>
              </div>

              <div v-else class="mf-doc-extract-range-inputs">
                <label>
                  <span>{{ t("docExtract.docxFromChar") }}</span>
                  <input
                    v-model.number="startChar"
                    type="number"
                    class="mf-input"
                    min="1"
                    :max="Math.max(1, result.totalChars)"
                  />
                </label>
                <span>—</span>
                <label>
                  <span>{{ t("docExtract.docxToChar") }}</span>
                  <input
                    v-model.number="endChar"
                    type="number"
                    class="mf-input"
                    :min="startChar"
                    :max="Math.max(1, result.totalChars)"
                  />
                </label>
              </div>
            </div>

            <!-- Excerpt Scope & Token Budget Estimate Summary -->
            <div class="mf-doc-extract-scope-card">
              <div class="mf-doc-extract-scope-head">
                <strong>{{ t("docExtract.scopeSummaryTitle") }}</strong>
                <span>
                  {{
                    t("docExtract.scopeEstimate", {
                      chars: evaluated.charCount,
                      maxChars: evaluated.maxAllowedChars,
                      tokens: evaluated.estimatedTokens,
                      budget: Number.isFinite(evaluated.remainingTurnBudgetTokens)
                        ? evaluated.remainingTurnBudgetTokens
                        : "512KB",
                    })
                  }}
                </span>
              </div>
              <div style="font-size: 12px">
                {{ t("docExtract.scopeActualLabel", { range: evaluated.rangeLabel }) }}
                <span v-if="evaluated.omittedSummary" class="mf-muted">
                  · {{ evaluated.omittedSummary }}
                </span>
              </div>

              <!-- Missing / Scanned Pages in Selected Range Disclosure -->
              <div
                v-if="evaluated.missingPagesInSelection.length > 0"
                class="mf-doc-extract-warn-banner"
                data-testid="doc-extract-missing-pages-warn"
              >
                {{
                  t("docExtract.missingPagesWarn", {
                    pages: evaluated.missingPagesInSelection.join(", "),
                  })
                }}
              </div>

              <!-- Non-Truncating Over-Limit Block Banner -->
              <div
                v-if="!evaluated.canConfirm"
                class="mf-doc-extract-block-banner"
                :data-testid="`doc-extract-block-${evaluated.blockReason}`"
              >
                <div>
                  <template v-if="evaluated.blockReason === 'exceeds_doc_char_limit'">
                    {{
                      t("docExtract.block.exceedsCharLimit", {
                        chars: evaluated.charCount,
                        maxChars: evaluated.maxAllowedChars,
                      })
                    }}
                  </template>
                  <template v-else-if="evaluated.blockReason === 'exceeds_turn_budget'">
                    {{
                      t("docExtract.block.exceedsTurnBudget", {
                        tokens: evaluated.estimatedTokens,
                        budget: Number.isFinite(evaluated.remainingTurnBudgetTokens)
                        ? evaluated.remainingTurnBudgetTokens
                        : "512KB",
                      })
                    }}
                  </template>
                  <template v-else-if="evaluated.blockReason === 'selected_range_has_no_text'">
                    {{ t("docExtract.block.noTextInRange") }}
                  </template>
                  <template v-else>
                    {{ t("docExtract.block.emptySelection") }}
                  </template>
                </div>

                <div
                  v-if="
                    evaluated.blockReason === 'exceeds_doc_char_limit' ||
                    evaluated.blockReason === 'exceeds_turn_budget'
                  "
                  class="mf-doc-extract-block-actions"
                >
                  <button
                    type="button"
                    class="mf-mini-btn primary"
                    data-testid="doc-extract-narrow-btn"
                    @click="handleNarrowToFit"
                  >
                    {{ t("docExtract.narrowToFitBtn") }}
                  </button>
                  <template v-if="evaluated.blockReason === 'exceeds_turn_budget'">
                    <button
                      v-for="preset in Object.values(CONTEXT_BUDGET_PRESETS)"
                      :key="preset.id"
                      type="button"
                      class="mf-mini-btn"
                      :class="{ primary: store.contextBudgetPreset === preset.id }"
                      @click="void store.setContextBudgetPreset(preset.id)"
                    >
                      {{ t(BUDGET_LABEL_KEYS[preset.id]) }}
                    </button>
                  </template>
                </div>
              </div>
            </div>

            <!-- Static Data-Only Security Boundary Notice -->
            <div class="mf-muted" style="font-size: 11.5px">
              {{ t("docExtract.dataOnlyNotice") }}
            </div>

            <!-- Verified Text Preview -->
            <div class="mf-field">
              <label class="mf-label">{{ t("docExtract.previewHeading") }}</label>
              <pre
                class="mf-doc-extract-preview-box"
                data-testid="doc-extract-preview-text"
              >{{ evaluated.extractedText || "—" }}</pre>
            </div>
          </template>
        </template>
      </div>

      <div class="mf-modal-footer">
        <button
          type="button"
          class="mf-mini-btn"
          :disabled="modalState.loading"
          @click="void store.openDocExtractPickerForChat(modalState.chatId)"
        >
          {{ t("docExtract.reselectBtn") }}
        </button>
        <div class="mf-spacer" />
        <button
          type="button"
          class="mf-btn"
          :disabled="modalState.loading"
          @click="store.closeDocExtractModal()"
        >
          {{ t("common.cancel") }}
        </button>
        <button
          v-if="result?.status === 'ok'"
          type="button"
          class="mf-btn primary"
          data-testid="doc-extract-confirm-btn"
          :disabled="modalState.loading || !evaluated?.canConfirm"
          @click="handleConfirm"
        >
          {{
            modalState.editingDocId
              ? t("docExtract.updateMountBtn")
              : t("docExtract.confirmMountBtn")
          }}
        </button>
      </div>
    </div>
  </div>
</template>
