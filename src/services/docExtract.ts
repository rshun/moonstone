import {
  formatConfirmedDocPromptBodyText,
  formatDocxCharRangeSummaryText,
  formatDocxSectionRangeSummaryText,
  formatPdfPageHeaderText,
  formatPdfRangeSummaryText,
} from "../i18n/docExtractTexts.ts";
import { CONTEXT_BUDGET_PRESETS, estimateTextTokens } from "./contextPipeline.ts";
import type {
  ConfirmedExtractedDoc,
  ContextBudgetPreset,
  DocSelectionInput,
  ExtractedDocumentResult,
  UiLocale,
} from "../types/workbench.ts";

export const DOC_EXTRACT_LIMITS = Object.freeze({
  maxFileBytes: 20 * 1024 * 1024, // 20 MB single file ceiling
  maxInflatedBytes: 32 * 1024 * 1024, // 32 MB decompression safety ceiling
  maxPdfPages: 500, // 500 pages single-pass catalog ceiling
  maxDocxSections: 300, // 300 sections single-pass catalog ceiling
  maxConfirmedChars: 80_000, // 80,000 chars per confirmed excerpt (never silently truncated!)
  parseTimeoutMs: 5_000, // 5,000 ms wall-clock parse limit
});

export function isPdfOrDocxFile(fileName: string, mimeType?: string): boolean {
  const lower = (fileName || "").trim().toLowerCase();
  if (lower.endsWith(".pdf") || lower.endsWith(".docx")) return true;
  const mime = (mimeType || "").trim().toLowerCase();
  return (
    mime === "application/pdf" ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
}

export function detectExtractedDocKind(fileName: string): "pdf" | "docx" | "unknown" {
  const lower = (fileName || "").trim().toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".docx")) return "docx";
  return "unknown";
}

export type DocSelectionBlockReason =
  | "ok"
  | "result_not_ok"
  | "empty_selection"
  | "selected_range_has_no_text"
  | "exceeds_doc_char_limit"
  | "exceeds_turn_budget";

export interface EvaluatedDocExcerpt {
  canConfirm: boolean;
  blockReason: DocSelectionBlockReason;
  extractedText: string;
  charCount: number;
  estimatedTokens: number;
  maxAllowedChars: number;
  turnBudgetMaxTokens: number;
  remainingTurnBudgetTokens: number;
  rangeLabel: string;
  omittedSummary: string;
  selectedPages: number[];
  missingPagesInSelection: number[];
  selectedSectionIndices: number[];
  normalizedSelection: DocSelectionInput;
}

export function createDefaultDocSelection(result: ExtractedDocumentResult): DocSelectionInput {
  if (result.docKind === "pdf") {
    const pageCount = result.pages.length;
    return {
      pdfMode: "page_range",
      startPage: 1,
      endPage: Math.max(1, pageCount),
      selectedPages: result.pages.map((p) => p.pageNumber),
    };
  }
  return {
    docxMode: "sections",
    selectedSectionIndices: result.sections.map((s) => s.index),
    startChar: 1,
    endChar: Math.max(1, result.totalChars),
  };
}

/**
 * Evaluates a user's PDF page or DOCX chapter/character selection WITHOUT ever
 * silently truncating text when limits are exceeded (PRD §2 & §4.3).
 */
export function evaluateDocExcerptSelection(params: {
  result: ExtractedDocumentResult;
  selection: DocSelectionInput;
  budgetPreset?: ContextBudgetPreset;
  existingUsedTurnTokens?: number;
  locale?: UiLocale;
}): EvaluatedDocExcerpt {
  const { result, selection } = params;
  const locale = params.locale ?? "zh-CN";
  const presetKey = params.budgetPreset ?? "standard";
  const turnBudgetMaxTokens = CONTEXT_BUDGET_PRESETS[presetKey]?.maxTokens ?? 32_000;
  const usedTokens = Math.max(0, Math.round(params.existingUsedTurnTokens ?? 0));
  const remainingTurnBudgetTokens = Number.isFinite(turnBudgetMaxTokens)
    ? Math.max(512, turnBudgetMaxTokens - usedTokens)
    : Number.POSITIVE_INFINITY;
  const maxAllowedChars = DOC_EXTRACT_LIMITS.maxConfirmedChars;

  if (result.status !== "ok") {
    return {
      canConfirm: false,
      blockReason: "result_not_ok",
      extractedText: "",
      charCount: 0,
      estimatedTokens: 0,
      maxAllowedChars,
      turnBudgetMaxTokens,
      remainingTurnBudgetTokens,
      rangeLabel: "",
      omittedSummary: "",
      selectedPages: [],
      missingPagesInSelection: [],
      selectedSectionIndices: [],
      normalizedSelection: { ...selection },
    };
  }

  if (result.docKind === "pdf") {
    const maxPage = result.pages.length;
    const pdfMode = selection.pdfMode === "page_list" ? "page_list" : "page_range";
    let selectedPageNums: number[] = [];

    if (pdfMode === "page_list") {
      const validSet = new Set(result.pages.map((p) => p.pageNumber));
      selectedPageNums = Array.from(
        new Set((selection.selectedPages ?? []).filter((n) => validSet.has(n))),
      ).sort((a, b) => a - b);
    } else {
      const rawStart = Math.max(1, Math.min(maxPage, Math.round(selection.startPage || 1)));
      const rawEnd = Math.max(
        rawStart,
        Math.min(maxPage, Math.round(selection.endPage || maxPage)),
      );
      for (let p = rawStart; p <= rawEnd; p += 1) {
        selectedPageNums.push(p);
      }
    }

    if (selectedPageNums.length === 0) {
      return {
        canConfirm: false,
        blockReason: "empty_selection",
        extractedText: "",
        charCount: 0,
        estimatedTokens: 0,
        maxAllowedChars,
        turnBudgetMaxTokens,
        remainingTurnBudgetTokens,
        rangeLabel: formatPdfRangeSummaryText({
          selectedPages: [],
          totalPages: result.totalPages,
          locale,
        }).rangeLabel,
        omittedSummary: "",
        selectedPages: [],
        missingPagesInSelection: [],
        selectedSectionIndices: [],
        normalizedSelection: { pdfMode, selectedPages: [] },
      };
    }

    const pageByNum = new Map(result.pages.map((p) => [p.pageNumber, p]));
    const missingPagesInSelection: number[] = [];
    const blocks: string[] = [];

    for (const pNum of selectedPageNums) {
      const page = pageByNum.get(pNum);
      if (!page || page.isEmpty || !page.text.trim()) {
        missingPagesInSelection.push(pNum);
      } else {
        blocks.push(`${formatPdfPageHeaderText(pNum, locale)}\n${page.text.trim()}`);
      }
    }

    const extractedText = blocks.join("\n\n");
    const charCount = Array.from(extractedText).length;
    const estimatedTokens = estimateTextTokens(extractedText);
    const { rangeLabel, omittedSummary } = formatPdfRangeSummaryText({
      selectedPages: selectedPageNums,
      totalPages: result.totalPages,
      locale,
    });

    const normalizedSelection: DocSelectionInput = {
      pdfMode,
      startPage: selectedPageNums[0],
      endPage: selectedPageNums[selectedPageNums.length - 1],
      selectedPages: selectedPageNums,
    };

    if (charCount === 0) {
      return {
        canConfirm: false,
        blockReason: "selected_range_has_no_text",
        extractedText: "",
        charCount: 0,
        estimatedTokens: 0,
        maxAllowedChars,
        turnBudgetMaxTokens,
        remainingTurnBudgetTokens,
        rangeLabel,
        omittedSummary,
        selectedPages: selectedPageNums,
        missingPagesInSelection,
        selectedSectionIndices: [],
        normalizedSelection,
      };
    }

    // Strict non-truncation rule: block confirmation when over limit instead of slicing!
    if (charCount > maxAllowedChars) {
      return {
        canConfirm: false,
        blockReason: "exceeds_doc_char_limit",
        extractedText,
        charCount,
        estimatedTokens,
        maxAllowedChars,
        turnBudgetMaxTokens,
        remainingTurnBudgetTokens,
        rangeLabel,
        omittedSummary,
        selectedPages: selectedPageNums,
        missingPagesInSelection,
        selectedSectionIndices: [],
        normalizedSelection,
      };
    }

    if (estimatedTokens > remainingTurnBudgetTokens) {
      return {
        canConfirm: false,
        blockReason: "exceeds_turn_budget",
        extractedText,
        charCount,
        estimatedTokens,
        maxAllowedChars,
        turnBudgetMaxTokens,
        remainingTurnBudgetTokens,
        rangeLabel,
        omittedSummary,
        selectedPages: selectedPageNums,
        missingPagesInSelection,
        selectedSectionIndices: [],
        normalizedSelection,
      };
    }

    return {
      canConfirm: true,
      blockReason: "ok",
      extractedText,
      charCount,
      estimatedTokens,
      maxAllowedChars,
      turnBudgetMaxTokens,
      remainingTurnBudgetTokens,
      rangeLabel,
      omittedSummary,
      selectedPages: selectedPageNums,
      missingPagesInSelection,
      selectedSectionIndices: [],
      normalizedSelection,
    };
  }

  // DOCX evaluation (`sections` or `char_range`, totalPages is ALWAYS null!)
  const docxMode = selection.docxMode === "char_range" ? "char_range" : "sections";
  const allCodePoints = Array.from(result.fullText);
  const totalChars = allCodePoints.length;

  if (docxMode === "char_range") {
    const startChar = Math.max(1, Math.min(Math.max(1, totalChars), Math.round(selection.startChar || 1)));
    const endChar = Math.max(
      startChar,
      Math.min(Math.max(1, totalChars), Math.round(selection.endChar || totalChars)),
    );
    const extractedText = allCodePoints.slice(startChar - 1, endChar).join("").trim();
    const charCount = Array.from(extractedText).length;
    const estimatedTokens = estimateTextTokens(extractedText);
    const { rangeLabel, omittedSummary } = formatDocxCharRangeSummaryText({
      startChar,
      endChar,
      totalChars,
      locale,
    });
    const normalizedSelection: DocSelectionInput = {
      docxMode: "char_range",
      startChar,
      endChar,
    };

    const blockReason: DocSelectionBlockReason =
      charCount === 0
        ? "selected_range_has_no_text"
        : charCount > maxAllowedChars
          ? "exceeds_doc_char_limit"
          : estimatedTokens > remainingTurnBudgetTokens
            ? "exceeds_turn_budget"
            : "ok";

    return {
      canConfirm: blockReason === "ok",
      blockReason,
      extractedText,
      charCount,
      estimatedTokens,
      maxAllowedChars,
      turnBudgetMaxTokens,
      remainingTurnBudgetTokens,
      rangeLabel,
      omittedSummary,
      selectedPages: [],
      missingPagesInSelection: [],
      selectedSectionIndices: [],
      normalizedSelection,
    };
  }

  const validIndices = new Set(result.sections.map((s) => s.index));
  const selectedSectionIndices = Array.from(
    new Set((selection.selectedSectionIndices ?? []).filter((idx) => validIndices.has(idx))),
  ).sort((a, b) => a - b);

  if (selectedSectionIndices.length === 0) {
    return {
      canConfirm: false,
      blockReason: "empty_selection",
      extractedText: "",
      charCount: 0,
      estimatedTokens: 0,
      maxAllowedChars,
      turnBudgetMaxTokens,
      remainingTurnBudgetTokens,
      rangeLabel: formatDocxSectionRangeSummaryText({
        selectedIndices: [],
        totalSections: result.sections.length,
        selectedChars: 0,
        totalChars,
        locale,
      }).rangeLabel,
      omittedSummary: "",
      selectedPages: [],
      missingPagesInSelection: [],
      selectedSectionIndices: [],
      normalizedSelection: { docxMode: "sections", selectedSectionIndices: [] },
    };
  }

  const secByIdx = new Map(result.sections.map((s) => [s.index, s]));
  const extractedText = selectedSectionIndices
    .map((idx) => secByIdx.get(idx)?.text || "")
    .filter((s) => Boolean(s.trim()))
    .join("\n\n");
  const charCount = Array.from(extractedText).length;
  const estimatedTokens = estimateTextTokens(extractedText);
  const { rangeLabel, omittedSummary } = formatDocxSectionRangeSummaryText({
    selectedIndices: selectedSectionIndices,
    totalSections: result.sections.length,
    selectedChars: charCount,
    totalChars,
    locale,
  });
  const normalizedSelection: DocSelectionInput = {
    docxMode: "sections",
    selectedSectionIndices,
  };

  const blockReason: DocSelectionBlockReason =
    charCount === 0
      ? "selected_range_has_no_text"
      : charCount > maxAllowedChars
        ? "exceeds_doc_char_limit"
        : estimatedTokens > remainingTurnBudgetTokens
          ? "exceeds_turn_budget"
          : "ok";

  return {
    canConfirm: blockReason === "ok",
    blockReason,
    extractedText,
    charCount,
    estimatedTokens,
    maxAllowedChars,
    turnBudgetMaxTokens,
    remainingTurnBudgetTokens,
    rangeLabel,
    omittedSummary,
    selectedPages: [],
    missingPagesInSelection: [],
    selectedSectionIndices,
    normalizedSelection,
  };
}

/**
 * Computes a narrowed user-reviewable selection that fits within `maxAllowedChars` and
 * `remainingTurnBudgetTokens` when the user explicitly clicks "Narrow Range to Fit Budget"
 * (still requires the user to inspect and click Confirm afterwards!).
 */
export function computeNarrowedSelectionToFit(params: {
  result: ExtractedDocumentResult;
  currentSelection: DocSelectionInput;
  budgetPreset?: ContextBudgetPreset;
  existingUsedTurnTokens?: number;
  locale?: UiLocale;
}): DocSelectionInput {
  const { result, currentSelection } = params;
  const evalWith = (sel: DocSelectionInput) =>
    evaluateDocExcerptSelection({
      result,
      selection: sel,
      budgetPreset: params.budgetPreset,
      existingUsedTurnTokens: params.existingUsedTurnTokens,
      locale: params.locale,
    });

  if (result.docKind === "pdf") {
    const startPage = Math.max(1, Math.min(result.pages.length, currentSelection.startPage || 1));
    let bestEnd = startPage;
    for (let end = startPage; end <= result.pages.length; end += 1) {
      const probe = evalWith({ pdfMode: "page_range", startPage, endPage: end });
      if (
        probe.blockReason === "exceeds_doc_char_limit" ||
        probe.blockReason === "exceeds_turn_budget"
      ) {
        break;
      }
      bestEnd = end;
    }
    const pages: number[] = [];
    for (let p = startPage; p <= bestEnd; p += 1) pages.push(p);
    return {
      pdfMode: "page_range",
      startPage,
      endPage: bestEnd,
      selectedPages: pages,
    };
  }

  // For DOCX: try keeping prefix of currently selected sections first; if even 1 section exceeds, switch to char_range
  const candidateSecs =
    currentSelection.selectedSectionIndices && currentSelection.selectedSectionIndices.length > 0
      ? [...currentSelection.selectedSectionIndices].sort((a, b) => a - b)
      : result.sections.map((s) => s.index);

  const fittingSecs: number[] = [];
  for (const idx of candidateSecs) {
    const probe = evalWith({
      docxMode: "sections",
      selectedSectionIndices: [...fittingSecs, idx],
    });
    if (
      probe.blockReason === "exceeds_doc_char_limit" ||
      probe.blockReason === "exceeds_turn_budget"
    ) {
      break;
    }
    fittingSecs.push(idx);
  }
  if (fittingSecs.length > 0) {
    return {
      docxMode: "sections",
      selectedSectionIndices: fittingSecs,
    };
  }

  // Fallback to explicit character range starting at current startChar
  const totalChars = Math.max(1, Array.from(result.fullText).length);
  const startChar = Math.max(1, Math.min(totalChars, currentSelection.startChar || 1));
  let lo = startChar;
  let hi = Math.min(totalChars, startChar + DOC_EXTRACT_LIMITS.maxConfirmedChars - 1);
  let bestCharEnd = startChar;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const probe = evalWith({ docxMode: "char_range", startChar, endChar: mid });
    if (probe.canConfirm) {
      bestCharEnd = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return {
    docxMode: "char_range",
    startChar,
    endChar: bestCharEnd,
  };
}

export function buildConfirmedExtractedDoc(params: {
  id: string;
  result: ExtractedDocumentResult;
  evaluated: EvaluatedDocExcerpt;
  confirmedAt?: string;
}): ConfirmedExtractedDoc {
  if (!params.evaluated.canConfirm || (params.result.docKind !== "pdf" && params.result.docKind !== "docx")) {
    throw new Error("Cannot confirm an invalid or over-limit document excerpt");
  }
  return {
    id: params.id,
    fileName: params.result.fileName,
    docKind: params.result.docKind,
    fileSizeBytes: params.result.fileSizeBytes,
    totalPages: params.result.docKind === "pdf" ? params.result.totalPages : null,
    rangeLabel: params.evaluated.rangeLabel,
    ...(params.evaluated.omittedSummary ? { omittedSummary: params.evaluated.omittedSummary } : {}),
    missingPagesInSelection: [...params.evaluated.missingPagesInSelection],
    catalogTruncated: params.result.catalogTruncated,
    extractedText: params.evaluated.extractedText,
    charCount: params.evaluated.charCount,
    estimatedTokens: params.evaluated.estimatedTokens,
    selection: { ...params.evaluated.normalizedSelection },
    sourceResult: params.result,
    confirmedAt: params.confirmedAt || new Date().toISOString(),
  };
}

export function formatConfirmedDocAttachmentLabel(doc: ConfirmedExtractedDoc): string {
  return `${doc.fileName} (${doc.rangeLabel})`;
}

export function formatConfirmedDocPromptBody(
  doc: ConfirmedExtractedDoc,
  locale: UiLocale = "zh-CN",
): string {
  return formatConfirmedDocPromptBodyText(doc, locale);
}
