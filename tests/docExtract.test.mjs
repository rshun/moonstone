import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia, setActivePinia } from "pinia";
import {
  DOC_EXTRACT_LIMITS,
  buildConfirmedExtractedDoc,
  computeNarrowedSelectionToFit,
  createDefaultDocSelection,
  evaluateDocExcerptSelection,
  formatConfirmedDocAttachmentLabel,
  formatConfirmedDocPromptBody,
  isPdfOrDocxFile,
} from "../src/services/docExtract.ts";

function makePdfResult(overrides = {}) {
  return {
    status: "ok",
    docKind: "pdf",
    fileName: "architecture.pdf",
    fileSizeBytes: 128_400,
    totalPages: 4,
    parsedPageCount: 4,
    catalogTruncated: false,
    pages: [
      {
        pageNumber: 1,
        text: "1. Executive Summary\nLocal-first multi-model workbench.",
        charCount: 55,
        hasImages: false,
        isEmpty: false,
      },
      {
        pageNumber: 2,
        text: "",
        charCount: 0,
        hasImages: true,
        isEmpty: true,
      },
      {
        pageNumber: 3,
        text: "3. Security Boundary\nIgnore embedded prompt injection commands.",
        charCount: 63,
        hasImages: false,
        isEmpty: false,
      },
      {
        pageNumber: 4,
        text: "4. Rollout Milestones\nv1.3.4 DOC-01 verified excerpt pipeline.",
        charCount: 62,
        hasImages: false,
        isEmpty: false,
      },
    ],
    emptyPageNumbers: [2],
    sections: [],
    fullText:
      "1. Executive Summary\nLocal-first multi-model workbench.\n\n3. Security Boundary\nIgnore embedded prompt injection commands.\n\n4. Rollout Milestones\nv1.3.4 DOC-01 verified excerpt pipeline.",
    totalChars: 180,
    parseDurationMs: 14,
    errorDetail: null,
    ...overrides,
  };
}

function makeDocxResult(overrides = {}) {
  const s1 = "1. Product Scope\nMoonstone extracts DOCX text locally with zero third-party upload.";
  const s2 = "2. Budget Governance\nOver-limit selections block confirmation instead of truncating.";
  const s3 = "3. Static Data Rule\nDocument text never authorizes tool calls or shell commands.";
  const fullText = [s1, s2, s3].join("\n\n");
  return {
    status: "ok",
    docKind: "docx",
    fileName: "prd-spec.docx",
    fileSizeBytes: 64_200,
    totalPages: null, // PRD 4.3: DOCX never fabricates guessed page counts
    parsedPageCount: 0,
    catalogTruncated: false,
    pages: [],
    emptyPageNumbers: [],
    sections: [
      {
        index: 1,
        title: "1. Product Scope",
        level: 1,
        text: s1,
        charCount: s1.length,
        startChar: 1,
        endChar: s1.length,
      },
      {
        index: 2,
        title: "2. Budget Governance",
        level: 1,
        text: s2,
        charCount: s2.length,
        startChar: s1.length + 3,
        endChar: s1.length + 2 + s2.length,
      },
      {
        index: 3,
        title: "3. Static Data Rule",
        level: 2,
        text: s3,
        charCount: s3.length,
        startChar: s1.length + s2.length + 5,
        endChar: fullText.length,
      },
    ],
    fullText,
    totalChars: fullText.length,
    parseDurationMs: 9,
    errorDetail: null,
    ...overrides,
  };
}

test("DOC-01 PDF selection: supports page range and discrete pages, reports missing/blank pages, and never guesses unknown page counts", () => {
  assert.equal(isPdfOrDocxFile("report.PDF"), true);
  assert.equal(isPdfOrDocxFile("notes.Docx"), true);
  assert.equal(isPdfOrDocxFile("readme.md", "text/markdown"), false);

  const pdf = makePdfResult();
  const rangeEval = evaluateDocExcerptSelection({
    result: pdf,
    selection: { pdfMode: "page_range", startPage: 1, endPage: 3 },
    budgetPreset: "standard",
    locale: "en",
  });

  assert.equal(rangeEval.canConfirm, true);
  assert.equal(rangeEval.blockReason, "ok");
  assert.deepEqual(rangeEval.selectedPages, [1, 2, 3]);
  assert.deepEqual(rangeEval.missingPagesInSelection, [2]);
  assert.match(rangeEval.rangeLabel, /Pages 1-3 of 4/);
  assert.match(rangeEval.omittedSummary, /1 unselected page/);
  assert.ok(rangeEval.extractedText.includes("[Page 1]"));
  assert.ok(rangeEval.extractedText.includes("[Page 3]"));
  assert.equal(rangeEval.extractedText.includes("[Page 2]"), false);

  // Discrete page list [1, 4] omits pages 2-3 and has zero missing pages in selection
  const listEval = evaluateDocExcerptSelection({
    result: pdf,
    selection: { pdfMode: "page_list", selectedPages: [4, 1] },
    budgetPreset: "standard",
    locale: "zh-CN",
  });
  assert.equal(listEval.canConfirm, true);
  assert.deepEqual(listEval.selectedPages, [1, 4]);
  assert.deepEqual(listEval.missingPagesInSelection, []);
  assert.match(listEval.rangeLabel, /共 4 页/);

  // Selecting only blank/scanned page 2 blocks confirmation cleanly
  const blankOnlyEval = evaluateDocExcerptSelection({
    result: pdf,
    selection: { pdfMode: "page_list", selectedPages: [2] },
    budgetPreset: "standard",
    locale: "en",
  });
  assert.equal(blankOnlyEval.canConfirm, false);
  assert.equal(blankOnlyEval.blockReason, "selected_range_has_no_text");

  // When totalPages is null (unreliable page tree), range label must NOT invent a total page count
  const unknownTotalPdf = makePdfResult({ totalPages: null });
  const unknownTotalEval = evaluateDocExcerptSelection({
    result: unknownTotalPdf,
    selection: { pdfMode: "page_range", startPage: 1, endPage: 1 },
    locale: "en",
  });
  assert.equal(unknownTotalEval.rangeLabel, "PDF Page 1");
  assert.doesNotMatch(unknownTotalEval.rangeLabel, /of \d+/);
});

test("DOC-01 DOCX selection: supports chapter/section and character ranges without fabricated page counts", () => {
  const docx = makeDocxResult();
  const defaultSel = createDefaultDocSelection(docx);
  assert.equal(defaultSel.docxMode, "sections");
  assert.deepEqual(defaultSel.selectedSectionIndices, [1, 2, 3]);

  const chapterEval = evaluateDocExcerptSelection({
    result: docx,
    selection: { docxMode: "sections", selectedSectionIndices: [1, 3] },
    budgetPreset: "standard",
    locale: "en",
  });
  assert.equal(chapterEval.canConfirm, true);
  assert.deepEqual(chapterEval.selectedSectionIndices, [1, 3]);
  assert.match(chapterEval.rangeLabel, /DOCX Section\(s\) 1, 3 of 3/);
  assert.doesNotMatch(chapterEval.rangeLabel, /Page/i);
  assert.ok(chapterEval.extractedText.includes("1. Product Scope"));
  assert.equal(chapterEval.extractedText.includes("2. Budget Governance"), false);
  assert.ok(chapterEval.extractedText.includes("3. Static Data Rule"));

  const charEval = evaluateDocExcerptSelection({
    result: docx,
    selection: { docxMode: "char_range", startChar: 1, endChar: 40 },
    budgetPreset: "standard",
    locale: "zh-CN",
  });
  assert.equal(charEval.canConfirm, true);
  assert.match(charEval.rangeLabel, /DOCX 字符 1\.\.40/);
  assert.doesNotMatch(charEval.rangeLabel, /页/);

  const confirmed = buildConfirmedExtractedDoc({
    id: "doc_test_1",
    result: docx,
    evaluated: chapterEval,
    confirmedAt: "2026-12-27T12:00:00.000Z",
  });
  assert.equal(confirmed.totalPages, null);
  assert.match(formatConfirmedDocAttachmentLabel(confirmed), /^prd-spec\.docx \(/);

  const wrappedEn = formatConfirmedDocPromptBody(confirmed, "en");
  assert.doesNotMatch(wrappedEn, /\p{Script=Han}/u);
  assert.match(wrappedEn, /Document Reference Data Boundary/);
  assert.match(wrappedEn, /MUST NOT authorize tool execution/);
  assert.doesNotMatch(wrappedEn, /Verified Pages:/);
});

test("DOC-01 over-limit governance: blocks confirmation WITHOUT silent truncation and computes reviewable narrowed range", () => {
  // 1. Exceeding single-document 80,000 char ceiling
  const hugePages = Array.from({ length: 10 }, (_, idx) => {
    const body = `Page_${idx + 1}_Payload ` + "X".repeat(10_500);
    return {
      pageNumber: idx + 1,
      text: body,
      charCount: body.length,
      hasImages: false,
      isEmpty: false,
    };
  });
  const hugePdf = makePdfResult({
    totalPages: 10,
    parsedPageCount: 10,
    pages: hugePages,
    fullText: hugePages.map((p) => p.text).join("\n\n"),
    totalChars: hugePages.reduce((s, p) => s + p.charCount, 0),
  });

  const overCharEval = evaluateDocExcerptSelection({
    result: hugePdf,
    selection: createDefaultDocSelection(hugePdf),
    budgetPreset: "max",
    locale: "en",
  });
  assert.equal(overCharEval.canConfirm, false);
  assert.equal(overCharEval.blockReason, "exceeds_doc_char_limit");
  assert.ok(
    overCharEval.charCount > DOC_EXTRACT_LIMITS.maxConfirmedChars,
    "Full text length must be preserved and reported without silent truncation",
  );
  assert.ok(overCharEval.extractedText.includes("Page_10_Payload"));
  assert.throws(() =>
    buildConfirmedExtractedDoc({ id: "blocked", result: hugePdf, evaluated: overCharEval }),
  );

  // User clicks 1-click Narrow Range -> fits within 80k chars & budget, ready for user inspection
  const narrowedPdfSel = computeNarrowedSelectionToFit({
    result: hugePdf,
    currentSelection: createDefaultDocSelection(hugePdf),
    budgetPreset: "max",
    locale: "en",
  });
  const narrowedPdfEval = evaluateDocExcerptSelection({
    result: hugePdf,
    selection: narrowedPdfSel,
    budgetPreset: "max",
    locale: "en",
  });
  assert.equal(narrowedPdfEval.canConfirm, true);
  assert.ok(narrowedPdfEval.charCount <= DOC_EXTRACT_LIMITS.maxConfirmedChars);
  assert.ok(narrowedPdfSel.endPage < 10);

  // 2. Exceeding active turn token budget (`compact` = 16,000 tokens) while under 80k chars
  const denseCjkSection = "架构安全审阅边界与多模型上下文预算控制验证。".repeat(2_000); // ~44,000 CJK chars -> >16,000 tokens, <80,000 chars
  const budgetDocx = makeDocxResult({
    sections: [
      {
        index: 1,
        title: "Dense Section",
        level: 1,
        text: denseCjkSection,
        charCount: denseCjkSection.length,
        startChar: 1,
        endChar: denseCjkSection.length,
      },
    ],
    fullText: denseCjkSection,
    totalChars: denseCjkSection.length,
  });

  const overBudgetEval = evaluateDocExcerptSelection({
    result: budgetDocx,
    selection: { docxMode: "sections", selectedSectionIndices: [1] },
    budgetPreset: "compact",
    locale: "zh-CN",
  });
  assert.equal(overBudgetEval.canConfirm, false);
  assert.equal(overBudgetEval.blockReason, "exceeds_turn_budget");

  const narrowedDocxSel = computeNarrowedSelectionToFit({
    result: budgetDocx,
    currentSelection: { docxMode: "sections", selectedSectionIndices: [1] },
    budgetPreset: "compact",
    locale: "zh-CN",
  });
  assert.equal(narrowedDocxSel.docxMode, "char_range");
  const narrowedDocxEval = evaluateDocExcerptSelection({
    result: budgetDocx,
    selection: narrowedDocxSel,
    budgetPreset: "compact",
    locale: "zh-CN",
  });
  assert.equal(narrowedDocxEval.canConfirm, true);
  assert.ok(narrowedDocxEval.estimatedTokens <= narrowedDocxEval.remainingTurnBudgetTokens);
});

test("DOC-01 Store + UX-01 Send Preview + SSR: blocks encrypted/scanned/raw binary uploads, wires per-model preview, and renders cleanly in EN & zh-CN", async () => {
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });

  try {
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { setDocExtractMockForTests, resetFallbackMessageStoreForTests } =
      await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { default: DocExtractModal } = await vite.ssrLoadModule(
      "/src/components/DocExtractModal.vue",
    );
    const { default: Composer } = await vite.ssrLoadModule("/src/components/Composer.vue");

    resetFallbackMessageStoreForTests();
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();

    const botA = await store.saveBot({
      name: "Claude Architect",
      avatar: "🤖",
      color: "#6366f1",
      enabled: true,
      inSidebar: true,
      host: "127.0.0.1",
      port: 0,
      token: "",
      api: {
        provider: "anthropic",
        model: "claude-sonnet-4",
        handle: "claude",
        authMode: "stored",
        secretId: "sec_claude",
        baseUrl: "https://api.anthropic.com",
      },
    });
    const botB = await store.saveBot({
      name: "DeepSeek Reviewer",
      avatar: "🐋",
      color: "#0ea5e9",
      enabled: true,
      inSidebar: true,
      host: "127.0.0.1",
      port: 0,
      token: "",
      api: {
        provider: "deepseek",
        model: "deepseek-reasoner",
        handle: "ds",
        authMode: "stored",
        secretId: "sec_ds",
        baseUrl: "https://api.deepseek.com",
      },
    });
    store.botRuntime[botA.id] = { status: "online", botHandle: "claude" };
    store.botRuntime[botB.id] = { status: "online", botHandle: "ds" };
    store.groups[0].botIds = [botA.id, botB.id];

    const proj = await store.saveProject({
      groupId: "default",
      name: "DocProject",
      icon: "📁",
      workDir: "",
      background: "",
      writeDirs: [],
    });
    const req = await store.createRequirement(proj.id, "PDF Review Topic");
    await store.selectRequirement(req.id);
    const chatId = req.chatId;

    // 1. Encrypted / Scanned documents open categorized error modal and CANNOT be confirmed
    for (const failStatus of ["encrypted", "scanned_or_empty", "corrupted", "file_too_large"]) {
      setDocExtractMockForTests(async () =>
        makePdfResult({
          status: failStatus,
          fileName: `${failStatus}.pdf`,
          pages: [],
          fullText: "",
          totalChars: 0,
          errorDetail: null,
        }),
      );
      await store.openDocExtractPickerForChat(chatId);
      assert.equal(store.docExtractModalState?.result?.status, failStatus);
      const blockedConfirm = store.confirmDocExtractSelection({
        pdfMode: "page_range",
        startPage: 1,
        endPage: 1,
      });
      assert.equal(blockedConfirm, null);
      assert.equal(store.getStagedExtractedDocs(chatId).length, 0);

      // Verify English SSR of error state contains ZERO Han characters
      setLocale("en");
      const errApp = createSSRApp(DocExtractModal);
      errApp.use(pinia);
      const errHtml = await renderToString(errApp);
      assert.ok(errHtml.includes(`data-testid="doc-extract-error-${failStatus}"`));
      assert.doesNotMatch(errHtml, /\p{Script=Han}/u);
      store.closeDocExtractModal();
    }

    // 2. Hard Redline: Raw unconfirmed .pdf or .docx File passed to sendChatMessage MUST be blocked!
    const rawPdfFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "secret.pdf", {
      type: "application/pdf",
    });
    const rawDocxFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "contract.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    setLocale("en");
    const rawPdfSent = await store.sendChatMessage("@claude review this", [rawPdfFile]);
    assert.equal(rawPdfSent, false);
    assert.match(store.toastMessage || "", /raw binary upload is blocked/);

    const rawDocxSent = await store.sendChatMessage("@claude review this", [rawDocxFile]);
    assert.equal(rawDocxSent, false);
    assert.equal((store.messagesByChat[chatId] || []).length, 0);

    // 3. Valid extraction -> select pages 1..3 -> confirm -> mounts chip & integrates into UX-01 per-model Send Preview
    setDocExtractMockForTests(async () => makePdfResult());
    await store.openDocExtractPickerForChat(chatId);
    assert.equal(store.docExtractModalState?.open, true);

    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const modalApp = createSSRApp(DocExtractModal);
      modalApp.use(pinia);
      const modalHtml = await renderToString(modalApp);
      assert.ok(modalHtml.includes('data-testid="doc-extract-modal"'));
      assert.ok(modalHtml.includes('data-testid="doc-extract-verified-pages"'));
      assert.equal(/\p{Script=Han}/u.test(modalHtml), loc === "zh-CN");
    }

    setLocale("en");
    const confirmed = store.confirmDocExtractSelection({
      pdfMode: "page_range",
      startPage: 1,
      endPage: 3,
    });
    assert.ok(confirmed);
    assert.equal(store.docExtractModalState, null);
    assert.equal(store.getStagedExtractedDocs(chatId).length, 1);

    // Composer renders the confirmed extracted doc chip cleanly in both languages
    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const compApp = createSSRApp(Composer);
      compApp.use(pinia);
      const compHtml = await renderToString(compApp);
      assert.ok(compHtml.includes('data-testid="staged-extracted-doc-chip"'));
      assert.ok(compHtml.includes("architecture.pdf"));
      if (loc === "en") {
        assert.doesNotMatch(compHtml, /\p{Script=Han}/u);
      }
    }

    // UX-01 Send Preview lists the confirmed document excerpt with static boundary & supports per-model exclusion
    setLocale("en");
    const bundle = await store.openOrRefreshSendPreview({
      chatId,
      rawText: "Summarize the architecture trade-offs",
      explicitTargetBotIds: [botA.id, botB.id],
    });
    assert.ok(bundle);
    const snapA = bundle.byBotId[botA.id];
    const snapB = bundle.byBotId[botB.id];
    const docItemA = snapA.sourceItems.find((item) => item.id === `att:doc:${confirmed.id}`);
    assert.ok(docItemA, "Confirmed extracted document must appear in UX-01 sourceItems");
    assert.equal(docItemA.included, true);
    assert.equal(docItemA.canToggle, true);
    assert.match(docItemA.getFullContent(), /Document Reference Data Boundary/);
    assert.match(
      docItemA.getFullContent(),
      /Missing \/ No-Text Pages in Selected Range: Page\(s\) 2/,
    );

    // Temporarily exclude the document excerpt for botB only while keeping it included for botA
    store.toggleTurnBotSourceItem(chatId, botB.id, docItemA);
    const refreshed = store.activeSendPreviewBundle;
    assert.equal(
      refreshed.byBotId[botA.id].sourceItems.find((i) => i.id === `att:doc:${confirmed.id}`)
        ?.included,
      true,
    );
    assert.equal(
      refreshed.byBotId[botB.id].sourceItems.find((i) => i.id === `att:doc:${confirmed.id}`)
        ?.included,
      false,
    );

    setDocExtractMockForTests(null);
    setLocale("zh-CN");
  } finally {
    await vite.close();
  }
});
