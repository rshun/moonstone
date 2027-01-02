import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia, setActivePinia } from "pinia";
import {
  analyzeReviewModelDiversity,
  buildIsolatedReviewApiProfile,
  buildPeerReviewDispatchPlan,
  buildPeerReviewFixDraft,
  buildStage2JudgePlan,
  canOpenPeerReviewFixDraft,
  checkReviewerChannelIsolation,
  createScopedPeerReviewApproval,
  extractPeerReviewCandidates,
  extractPeerReviewFixItems,
  freezeAnonymousSolutions,
  mergePeerReviewsForSync,
  mergePreservingComposerInput,
  parseRecommendedPlanLabel,
  pickDefaultBaseSolutionLabel,
  pickDefaultFixTargetBotId,
} from "../src/services/peerReview.ts";

function makeBot(id, name, provider, model, extraApi = {}) {
  return {
    id,
    name,
    avatar: "🤖",
    color: "#3b82f6",
    api: {
      provider,
      model,
      handle: id,
      authMode: provider === "codex" || provider === "antigravity" ? "none" : "stored",
      secretId: `sec_${id}`,
      ...(provider === "codex" || provider === "antigravity"
        ? { directMode: "build" }
        : { baseUrl: "https://api.example.com/v1" }),
      ...extraApi,
    },
  };
}

function makeReply(id, botId, senderName, text, overrides = {}) {
  return {
    id,
    chatId: "grp:proj_1:req_1",
    botId,
    senderType: "bot",
    senderName,
    senderAvatar: "🤖",
    text,
    createdAt: "2026-12-26T10:00:00.000Z",
    ...overrides,
  };
}

test("REV-01 pure domain: 3 marked solutions isolate self-review across shuffled order, tag excerpts, block stateful channels, and fall back on single author", () => {
  const botAlpha = makeBot("bot_alpha", "AlphaAuthorSecretName", "anthropic", "claude-opus-4");
  const botBeta = makeBot("bot_beta", "BetaAuthorSecretName", "codex", "gpt-5.4");
  const botGamma = makeBot("bot_gamma", "GammaAuthorSecretName", "deepseek", "deepseek-reasoner");

  const msgA = makeReply(
    "m_alpha",
    "bot_alpha",
    "AlphaAuthorSecretName",
    "Solution body with MARKER_ONLY_ALPHA.\n\n> *无交互只读模式说明：自动降级说明*",
    {
      activeVersionId: "ver_alpha_2",
      replyVersions: [
        {
          versionId: "ver_alpha_1",
          botId: "bot_alpha",
          senderName: "AlphaAuthorSecretName",
          text: "Old draft MARKER_OLD_ALPHA_V1",
          createdAt: "2026-12-26T09:50:00.000Z",
        },
        {
          versionId: "ver_alpha_2",
          botId: "bot_alpha",
          senderName: "AlphaAuthorSecretName",
          text: "Adopted v2 body with MARKER_ONLY_ALPHA.\n\n> *无交互只读模式说明：自动降级说明*",
          createdAt: "2026-12-26T10:00:00.000Z",
        },
      ],
    },
  );
  const msgB = makeReply(
    "m_beta",
    "bot_beta",
    "BetaAuthorSecretName",
    "Solution body with MARKER_ONLY_BETA and extra details ".repeat(30),
  );
  const msgC = makeReply(
    "m_gamma",
    "bot_gamma",
    "GammaAuthorSecretName",
    "Solution body with MARKER_ONLY_GAMMA mentioning DeepSeek style.",
  );

  // R-28: Candidate extraction always defaults to activeVersionId (`ver_alpha_2`), ignoring historical v1
  const cands = extractPeerReviewCandidates([msgA, msgB, msgC]);
  assert.equal(cands[0].activeVersionId, "ver_alpha_2");

  // Deterministic reverse shuffle (`rng = () => 0` rotates array deterministically)
  const frozen = freezeAnonymousSolutions(
    [
      { message: msgA, bot: botAlpha },
      { message: msgB, bot: botBeta, excerptLimitChars: 120 },
      { message: msgC, bot: botGamma },
    ],
    { shuffle: true, rng: () => 0, locale: "en" },
  );

  assert.equal(frozen.length, 3);
  // System-generated diagnostic footer was stripped without altering body prose
  for (const f of frozen) {
    assert.equal(f.sanitizedBody.includes("无交互只读模式说明"), false);
  }
  // Excerpt range is explicitly tagged in body
  const betaFrozen = frozen.find((f) => f.ref.authorBotId === "bot_beta");
  assert.ok(betaFrozen);
  assert.ok(betaFrozen.sanitizedBody.startsWith("[Excerpt: chars 1..120 of "));
  // Self-identification brand hint detected on msgC ("DeepSeek")
  const gammaFrozen = frozen.find((f) => f.ref.authorBotId === "bot_gamma");
  assert.ok(gammaFrozen?.ref.selfIdHints?.includes("DeepSeek"));

  const plan = buildPeerReviewDispatchPlan({
    chatId: "grp:proj_1:req_1",
    triggerUserText: "Design an atomic crash-safe queue.",
    frozenSolutions: frozen,
    reviewerBots: [botAlpha, botBeta, botGamma],
    judgeBot: botAlpha,
    criteria: "security",
    shareGroupContext: true,
    locale: "en",
  });

  assert.equal(plan.canRunCrossReview, true);
  assert.equal(plan.expectedReviewCalls, 3);
  assert.equal(plan.expectedJudgeCalls, 1);
  assert.equal(plan.totalExpectedCalls, 4);

  // CRITICAL REV-01 INVARIANT: Each of the 3 reviewers receives ONLY the other 2 markers and ZERO author names!
  const markerByAuthor = {
    bot_alpha: "MARKER_ONLY_ALPHA",
    bot_beta: "MARKER_ONLY_BETA",
    bot_gamma: "MARKER_ONLY_GAMMA",
  };
  for (const packet of plan.assignments) {
    assert.equal(packet.assignedSolutions.length, 2);
    assert.equal(packet.excludedOwnLabels.length, 1);
    const ownMarker = markerByAuthor[packet.reviewer.id];
    assert.equal(packet.prompt.includes(ownMarker), false, `${packet.reviewer.id} must NOT see own solution`);
    assert.equal(packet.prompt.includes("MARKER_OLD_ALPHA_V1"), false, "Inactive historical version must never leak");
    for (const [otherId, otherMarker] of Object.entries(markerByAuthor)) {
      if (otherId !== packet.reviewer.id) {
        assert.equal(packet.prompt.includes(otherMarker), true, `${packet.reviewer.id} must see ${otherId}'s solution`);
      }
    }
    // Author display names are completely absent from prompts
    assert.equal(packet.prompt.includes("AlphaAuthorSecretName"), false);
    assert.equal(packet.prompt.includes("BetaAuthorSecretName"), false);
    assert.equal(packet.prompt.includes("GammaAuthorSecretName"), false);
  }

  // Multi-version / multi-reply by single author cannot form cross-review -> offers fallbackToQuickJudge
  const sameAuthorMsg2 = makeReply("m_alpha_2", "bot_alpha", "AlphaAuthorSecretName", "Second reply by Alpha");
  const singleAuthorFrozen = freezeAnonymousSolutions([
    { message: msgA, bot: botAlpha },
    { message: sameAuthorMsg2, bot: botAlpha },
  ]);
  const singleAuthorPlan = buildPeerReviewDispatchPlan({
    chatId: "grp:proj_1:req_1",
    frozenSolutions: singleAuthorFrozen,
    reviewerBots: [botAlpha],
    judgeBot: botAlpha,
    criteria: "comprehensive",
    shareGroupContext: true,
  });
  assert.equal(singleAuthorPlan.canRunCrossReview, false);
  assert.equal(singleAuthorPlan.invalidCode, "single_author_no_cross_pair");
  assert.equal(singleAuthorPlan.fallbackToQuickJudge, true);

  // Channel isolation blocks stateful / unsupported channels and forces Direct CLI to read-only `plan`
  const statefulBot = makeBot("bot_legacy_ws", "StatefulLegacy", "legacy_ws_session", "v1");
  assert.equal(checkReviewerChannelIsolation(statefulBot).ok, false);
  assert.equal(checkReviewerChannelIsolation(statefulBot).reason, "cannot_isolate_session");
  const isolatedCli = buildIsolatedReviewApiProfile(botBeta.api, "gpt-5.4");
  assert.equal(isolatedCli.directMode, "plan");
});

test("R-04 & P-04 domain: model diversity flags duplicate underlying models and single-use scoped approval rejects replay or drift", () => {
  const bot1 = makeBot("b1", "Architect-A", "deepseek", "deepseek-chat");
  const bot2 = makeBot("b2", "Reviewer-B", "deepseek", "deepseek-chat");
  const bot3 = makeBot("b3", "Security-C", "anthropic", "claude-sonnet-4");

  const div = analyzeReviewModelDiversity([bot1, bot2, bot3]);
  assert.equal(div.participantCount, 3);
  assert.equal(div.distinctModelCount, 2);
  assert.equal(div.distinctProviderCount, 2);
  assert.equal(div.hasSharedModel, true);
  assert.equal(div.duplicateGroups.length, 1);
  assert.deepEqual(div.duplicateGroups[0].botIds, ["b1", "b2"]);

  const approval = createScopedPeerReviewApproval({
    stage: "review",
    chatId: "grp:p1:r1",
    fingerprint: "pr1_abc123",
  });
  assert.deepEqual(approval.consume("grp:p1:r1", "pr1_abc123"), { ok: true });
  assert.deepEqual(approval.consume("grp:p1:r1", "pr1_abc123"), {
    ok: false,
    reason: "already_consumed",
  });

  const driftApproval = createScopedPeerReviewApproval({
    stage: "review",
    chatId: "grp:p1:r1",
    fingerprint: "pr1_abc123",
  });
  assert.deepEqual(driftApproval.consume("grp:p1:r1", "pr1_mutated"), {
    ok: false,
    reason: "fingerprint_drift",
  });

  assert.equal(parseRecommendedPlanLabel("Summary...\nRECOMMENDED_PLAN: B", ["A", "B", "C"]), "B");
  assert.equal(parseRecommendedPlanLabel("Summary...\nRECOMMENDED_PLAN: NONE", ["A", "B", "C"]), null);
  assert.equal(parseRecommendedPlanLabel("Summary...\nRECOMMENDED_PLAN: Z", ["A", "B", "C"]), null);

  // Sync LWW merge prunes deleted messages
  const merged = mergePeerReviewsForSync({
    localReviews: {
      m_keep: { reviewId: "r1", reviewMessageId: "m_keep", chatId: "c1", updatedAt: "2026-12-26T01:00:00Z" },
      m_del: { reviewId: "r2", reviewMessageId: "m_del", chatId: "c1", updatedAt: "2026-12-26T02:00:00Z" },
    },
    remoteReviews: {
      m_keep: { reviewId: "r1", reviewMessageId: "m_keep", chatId: "c1", updatedAt: "2026-12-26T03:00:00Z" },
    },
    deletedMessageTombstones: { m_del: "2026-12-26T04:00:00Z" },
  });
  assert.equal(Boolean(merged.m_del), false);
  assert.equal(merged.m_keep.updatedAt, "2026-12-26T03:00:00Z");
});

test("End-to-end Store & Bilingual SSR: REV-01/02, R-02, R-04, R-17, absent reviewer + failed judge recovery + shuffled version adoption + zero Han in English", async () => {
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const bridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { default: PeerReviewModal } = await vite.ssrLoadModule("/src/components/PeerReviewModal.vue");
    const { default: MessageList } = await vite.ssrLoadModule("/src/components/MessageList.vue");

    bridge.resetFallbackMessageStoreForTests();
    const recordedCalls = [];
    let failJudgeOnce = true;

    bridge.setApiChatMockForTests(async (call) => {
      recordedCalls.push(call);
      // Enforce PRD §4.2 execution-layer isolation invariants on EVERY call!
      assert.equal(call.workDir, undefined, "Peer review / Judge must NEVER inherit project workDir");
      assert.equal(call.enableMcp, false, "Peer review / Judge must NEVER enable MCP tools");
      assert.equal(call.authorizedWriteDirs, undefined, "Peer review / Judge must NEVER receive write dirs");
      assert.equal(call.pinnedGitSummary, undefined, "Peer review / Judge must NEVER receive project Git summary");
      if (call.profile.provider === "codex" || call.profile.provider === "antigravity") {
        assert.equal(call.profile.directMode, "plan", "Direct CLI must be forced to read-only plan mode");
      }

      const prompt = call.messages[0]?.content || "";
      const isJudgeCall =
        prompt.includes("RECOMMENDED_PLAN:") || prompt.includes("Chief Judge") || prompt.includes("独立汇总裁判");

      if (!isJudgeCall) {
        // Simulate Reviewer 3 (`bot_c`) timing out (`REV-02` absentee test)
        if (call.profile.handle === "bot_c") {
          throw new Error("Request timed out after 300s idle limit");
        }
        return {
          content: `Critique from ${call.profile.handle}: solid analysis of assigned foreign plans.`,
          durationMs: 120,
        };
      }

      // Stage 2 Judge call: verify absentee warning is explicitly present!
      assert.ok(
        prompt.includes("ABSENT") || prompt.includes("缺席"),
        "Judge prompt must disclose absent reviewer and forbid treating silence as agreement",
      );
      if (failJudgeOnce) {
        failJudgeOnce = false;
        throw new Error("Upstream Judge 503 Unavailable");
      }
      // Recommend the plan that contains `UNIQUE_SOL_BETA_V1`!
      const matchPlan = prompt.match(/### \[(?:Plan|方案) ([A-C])\]\n[\s\S]*?UNIQUE_SOL_BETA_V1/);
      const winningLabel = matchPlan ? matchPlan[1] : "A";
      return {
        content: [
          "1. **Consensus**: Both completed reviewers verified atomic commit boundaries.",
          "2. **Divergences**: Plan approaches differ on journal checkpoint frequency.",
          "3. **Omitted Risks**: Reviewer #3 timed out, leaving an empirical coverage gap.",
          "4. **Decisions Needed from User**: Confirm retention window.",
          "5. **Requires Empirical Verification**: Benchmark crash recovery on Windows NTFS.",
          `RECOMMENDED_PLAN: ${winningLabel}`,
        ].join("\n\n"),
        durationMs: 180,
      };
    });

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    await store.bootstrap();

    const botA = makeBot("bot_a", "Claude-Reviewer", "anthropic", "claude-opus-4");
    const botB = makeBot("bot_b", "Codex-Builder", "codex", "gpt-5.4", { directMode: "build" });
    // R-04: botC shares the exact same underlying provider+model as botA ("anthropic" + "claude-opus-4")
    const botC = makeBot("bot_c", "Claude-SecondInstance", "anthropic", "claude-opus-4");
    store.bots = [botA, botB, botC];
    for (const b of store.bots) {
      store.botRuntime[b.id] = { status: "online", lastSeqId: 0 };
    }
    // R-17: Pre-populate externalSendAckBotIds for ALL models AND close group context sharing!
    store.externalSendAckBotIds = ["bot_a", "bot_b", "bot_c"];

    const groupId = store.groups[0].id;
    store.groups[0].botIds = ["bot_a", "bot_b", "bot_c"];
    store.projects.push({
      id: "proj_pr",
      groupId,
      name: "PeerReviewRepo",
      icon: "📁",
      workDir: "C:\\FictionalProjectDir",
      background: "Confidential project background",
      writeDirs: ["C:\\FictionalProjectDir"],
      archived: false,
      createdAt: "2026-12-26T00:00:00Z",
      updatedAt: "2026-12-26T00:00:00Z",
    });
    const chatId = `grp:${groupId}:proj:proj_pr:req:req_pr`;
    store.requirements.push({
      id: "req_pr",
      groupId,
      projectId: "proj_pr",
      title: "Architecture Cross-Review",
      chatId,
      status: "active",
      createdAt: "2026-12-26T00:00:00Z",
      updatedAt: "2026-12-26T00:00:00Z",
    });
    await store.selectRequirement("req_pr");

    // Turn OFF group context sharing (R-04 & R-17)
    store.shareGroupContextByChat[chatId] = false;
    assert.equal(store.isGroupContextShared(chatId), false);

    // Seed user prompt + 3 model replies (replyB has 2 versions where v1 was historical and v2 is active;
    // replyC is excluded from normal context to test R-02 scoped single-review inclusion!)
    const userMsg = {
      id: "m_u1",
      chatId,
      senderType: "user",
      senderName: "You",
      text: "Propose a crash-safe outbox design.",
      createdAt: "2026-12-26T10:00:00Z",
    };
    const replyA = makeReply("m_ra", "bot_a", "Claude-Reviewer", "UNIQUE_SOL_ALPHA", { chatId });
    const replyB = makeReply("m_rb", "bot_b", "Codex-Builder", "UNIQUE_SOL_BETA_V2_ACTIVE", {
      chatId,
      activeVersionId: "vb_2",
      replyVersions: [
        {
          versionId: "vb_1",
          botId: "bot_b",
          senderName: "Codex-Builder",
          text: "UNIQUE_SOL_BETA_V1_HISTORICAL_WINNER",
          createdAt: "2026-12-26T10:01:00Z",
        },
        {
          versionId: "vb_2",
          botId: "bot_b",
          senderName: "Codex-Builder",
          text: "UNIQUE_SOL_BETA_V2_ACTIVE",
          createdAt: "2026-12-26T10:02:00Z",
        },
      ],
    });
    const replyC = makeReply("m_rc", "bot_c", "Claude-SecondInstance", "UNIQUE_SOL_GAMMA_EXCLUDED", {
      chatId,
      excludeFromContext: true,
      manualExcludeFromContext: true,
    });
    store.messagesByChat[chatId] = [userMsg, replyA, replyB, replyC];

    store.openPeerReviewModal({
      chatId,
      triggerMessageId: userMsg.id,
      triggerUserText: userMsg.text,
      replies: [replyA, replyB, replyC],
    });

    // Render Setup View in EN & ZH (zero Han in EN!), plus verify precise blocked-model diagnostics & actions
    const agyBlockedBot = {
      id: "bot_agy_blocked",
      name: "Antigravity · claude-sonnet-5-5-medium",
      avatar: "🪐",
      color: "#4f46e5",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      remoteMissing: false,
      api: {
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        handle: "agy_sonnet55",
        keyEnv: "",
        directMode: "plan",
      },
    };
    store.bots.push(agyBlockedBot);
    store.groups[0].botIds.push(agyBlockedBot.id);
    store.botRuntime[agyBlockedBot.id] = {
      status: "error",
      lastSeqId: 0,
      lastError: "CLI probe timed out",
    };

    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const setupHtml = await renderToString(createSSRApp(PeerReviewModal).use(pinia));
      assert.ok(setupHtml.includes("peer-review-modal"));
      assert.ok(setupHtml.includes('data-testid="peer-review-blocked-guide"'));
      assert.ok(setupHtml.includes('data-testid="peer-review-recheck-btn"'));
      assert.ok(setupHtml.includes('data-testid="peer-review-open-settings-btn"'));
      assert.ok(setupHtml.includes("CLI probe timed out"));
      if (loc === "en") {
        assert.equal(
          /\p{Script=Han}/u.test(setupHtml),
          false,
          `English PeerReviewModal setup view has Han: ${setupHtml.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
      }
    }

    // Also verify remoteMissing precise diagnostics (zero Han in EN!)
    const idxBlocked = store.bots.findIndex((b) => b.id === agyBlockedBot.id);
    store.bots[idxBlocked] = { ...agyBlockedBot, remoteMissing: true };
    setLocale("en");
    const setupMissingEn = await renderToString(createSSRApp(PeerReviewModal).use(pinia));
    assert.ok(setupMissingEn.includes("Model missing upstream"));
    assert.equal(setupMissingEn.includes("(budget "), false, "Setup view must not show meaningless single-turn budget cap");
    assert.equal(/\p{Script=Han}/u.test(setupMissingEn), false);

    // Clean up temporary blocked bot before Stage 1 dispatch plan assertions
    store.groups[0].botIds = store.groups[0].botIds.filter((id) => id !== agyBlockedBot.id);
    store.bots = store.bots.filter((b) => b.id !== agyBlockedBot.id);
    delete store.botRuntime[agyBlockedBot.id];

    // R-17: Prepare Stage 1 -> MUST NOT auto-send despite externalSendAckBotIds!
    const prep1 = store.preparePeerReviewStage1({
      chatId,
      triggerMessageId: userMsg.id,
      triggerUserText: userMsg.text,
      selections: [
        { messageId: "m_ra" },
        { messageId: "m_rb", selectedVersionId: "vb_1" }, // Explicitly pin historical version vb_1!
        { messageId: "m_rc", allowExcludedForSingleReview: true }, // R-02 scoped single-review override!
      ],
      reviewerBotIds: ["bot_a", "bot_b", "bot_c"],
      judgeBotId: "bot_a",
      criteria: "correctness",
      shuffleOrder: true,
      rng: () => 0,
    });
    assert.equal(prep1.ok, true);
    assert.equal(recordedCalls.length, 0, "Preparing Stage 1 must dispatch 0 calls before user confirms");
    assert.equal(prep1.plan.shareGroupContextIsOff, true);
    assert.equal(prep1.plan.hadScopedExcludedInput, true);
    assert.equal(prep1.plan.diversity.hasSharedModel, true);

    // Render Stage 1 Confirmation View in EN & ZH (verifying unshared & shared-model warnings + zero Han in EN!)
    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const stage1Html = await renderToString(createSSRApp(PeerReviewModal).use(pinia));
      assert.ok(stage1Html.includes("peer-review-unshared-warn"));
      assert.ok(stage1Html.includes("peer-review-shared-model-warn"));
      assert.equal(stage1Html.includes("预算上限"), false);
      assert.equal(stage1Html.includes("(budget "), false);
      if (loc === "en") {
        assert.equal(
          /\p{Script=Han}/u.test(stage1Html),
          false,
          `English PeerReviewModal Stage 1 confirm view has Han: ${stage1Html.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
      }
    }

    // R-17: Reject / Cancel sends 0 calls and keeps shareGroupContext = false
    store.cancelPendingPeerReviewStage1();
    assert.equal(store.pendingPeerReviewStage1, null);
    const afterCancel = await store.confirmPeerReviewStage1();
    assert.equal(afterCancel.ok, false);
    assert.equal(recordedCalls.length, 0);
    assert.equal(store.isGroupContextShared(chatId), false);

    // R-05 / P-13: Drift invalidation if solution text changes after preparePeerReviewStage1
    store.preparePeerReviewStage1({
      chatId,
      triggerMessageId: userMsg.id,
      triggerUserText: userMsg.text,
      selections: [{ messageId: "m_ra" }, { messageId: "m_rb", selectedVersionId: "vb_1" }],
      reviewerBotIds: ["bot_a", "bot_b"],
      judgeBotId: "bot_a",
      criteria: "correctness",
      shuffleOrder: false,
    });
    replyA.text = "UNIQUE_SOL_ALPHA_MUTATED_AFTER_PREVIEW";
    const drifted = await store.confirmPeerReviewStage1();
    assert.equal(drifted.ok, false);
    assert.equal(drifted.reason, "fingerprint_drift");
    assert.equal(recordedCalls.length, 0);
    replyA.text = "UNIQUE_SOL_ALPHA";

    // Re-prepare full 3-reviewer run and test R-17 concurrent double-click (dispatches AT MOST ONCE!)
    store.preparePeerReviewStage1({
      chatId,
      triggerMessageId: userMsg.id,
      triggerUserText: userMsg.text,
      selections: [
        { messageId: "m_ra" },
        { messageId: "m_rb", selectedVersionId: "vb_1" },
        { messageId: "m_rc", allowExcludedForSingleReview: true },
      ],
      reviewerBotIds: ["bot_a", "bot_b", "bot_c"],
      judgeBotId: "bot_a",
      criteria: "correctness",
      shuffleOrder: true,
      rng: () => 0,
    });

    const scrollSeqBeforeStage1 = store.chatScrollToBottomSeq;
    const p1 = store.confirmPeerReviewStage1();
    // Immediately after clicking Confirm Stage 1 (while requests are in flight), the dialog MUST close
    // (never bounce back to the Setup screen) and scroll the right-hand chat pane to live progress!
    assert.equal(
      store.peerReviewModalState,
      null,
      "Confirming Stage 1 must close PeerReviewModal immediately instead of returning to setup page",
    );
    assert.equal(store.pendingPeerReviewStage1, null);
    assert.ok(
      store.chatScrollToBottomSeq > scrollSeqBeforeStage1,
      "Confirming Stage 1 must scroll the chat pane to bottom live progress",
    );
    const [run1, run2] = await Promise.all([p1, store.confirmPeerReviewStage1()]);
    assert.equal(run1.ok, true);
    assert.equal(run2.ok, false, "Concurrent second click must be rejected");
    assert.equal(recordedCalls.length, 3, "Stage 1 must dispatch exactly 3 reviewer calls (never 6)");

    // R-02 & R-04 invariants after Stage 1:
    // 1. Original excluded replyC STILL has excludeFromContext === true!
    assert.equal(replyC.excludeFromContext, true);
    // 2. Group sharing STILL remains false!
    assert.equal(store.isGroupContextShared(chatId), false);
    // 3. Review card message defaults to excludeFromContext === true so single-use / excluded content never auto-leaks!
    const reviewMsgId = run1.reviewMessageId;
    assert.ok(reviewMsgId);
    const reviewMsg = store.messagesByChat[chatId].find((m) => m.id === reviewMsgId);
    assert.ok(reviewMsg);
    assert.equal(reviewMsg.excludeFromContext, true);

    // Stage 2 Judge Confirmation is now pending (verifying newly generated critiques + 1 absent reviewer!)
    assert.ok(store.pendingPeerReviewStage2);
    assert.equal(store.pendingPeerReviewStage2.plan.completedCritiques.length, 2);
    assert.equal(store.pendingPeerReviewStage2.plan.absentCritiques.length, 1);

    // Render Stage 2 Confirmation View in EN & ZH (zero Han in EN!)
    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const stage2Html = await renderToString(createSSRApp(PeerReviewModal).use(pinia));
      assert.ok(stage2Html.includes("peer-review-confirm-stage2-btn"));
      if (loc === "en") {
        assert.equal(
          /\p{Script=Han}/u.test(stage2Html),
          false,
          `English PeerReviewModal Stage 2 confirm view has Han: ${stage2Html.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
      }
    }

    // First Stage 2 Judge attempt fails (`failJudgeOnce = true`) -> REV-02 requires preserving all Stage 1 critiques!
    const judgeFailRes = await store.confirmPeerReviewStage2Judge();
    assert.equal(judgeFailRes.ok, false);
    assert.equal(judgeFailRes.reason, "judge_failed");
    const sessionAfterFail = store.peerReviewsByMessageId[reviewMsgId];
    assert.equal(sessionAfterFail.verdict.status, "failed");
    assert.equal(
      sessionAfterFail.critiques.filter((c) => c.status === "completed").length,
      2,
      "All completed anonymous critiques must remain intact when Judge fails",
    );

    // Retry Stage 2 Judge -> succeeds, recommends the shuffled label for `vb_1`, and NEVER auto-adopts!
    const retryPrep = store.preparePeerReviewStage2Judge(reviewMsgId);
    assert.equal(retryPrep.ok, true);
    const judgeOkRes = await store.confirmPeerReviewStage2Judge();
    assert.equal(judgeOkRes.ok, true);
    const recLabel = judgeOkRes.recommendedLabel;
    assert.ok(recLabel, "Judge should parse recommended shuffled label");

    // Verify NO auto-adoption occurred before user clicks Adopt!
    assert.equal(store.getTurnAdoptionForMessage(chatId, "m_rb").status, "none");

    // Render MessageList containing the completed interactive PeerReviewCard in EN & ZH (zero Han in EN!)
    // Temporarily swap user/reply texts to English-safe strings already used above (all ASCII!)
    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const listHtml = await renderToString(createSSRApp(MessageList).use(pinia));
      assert.ok(listHtml.includes("peer-review-card"));
      if (loc === "zh-CN") {
        assert.ok(listHtml.includes("📍 置顶"), "Chinese MessageList must render unified pin label '📍 置顶'");
        assert.ok(listHtml.includes("🌿 分支"), "Chinese MessageList must render unified fork label '🌿 分支'");
      } else {
        assert.ok(listHtml.includes("📍 Pin"), "English MessageList must render unified pin label '📍 Pin'");
        assert.ok(listHtml.includes("🌿 Fork"), "English MessageList must render unified fork label '🌿 Fork'");
      }
      if (loc === "en") {
        assert.equal(
          /\p{Script=Han}/u.test(listHtml),
          false,
          `English MessageList with PeerReviewCard has Han: ${listHtml.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
      }
    }

    // One-click adoption on the shuffled recommended label maps back to `(m_rb, vb_1)`,
    // activates historical `vb_1`, and marks `m_rb` adopted!
    const adoptRes = await store.adoptPeerReviewPlan(chatId, reviewMsgId, recLabel);
    assert.deepEqual(adoptRes, {
      ok: true,
      adoptedMessageId: "m_rb",
      adoptedVersionId: "vb_1",
    });
    const liveReplyB = store.messagesByChat[chatId].find((m) => m.id === "m_rb");
    assert.equal(liveReplyB.activeVersionId, "vb_1");
    assert.equal(store.getTurnAdoptionForMessage(chatId, "m_rb").status, "adopted");
    assert.equal(store.isGroupContextShared(chatId), false, "Group context sharing must remain OFF");

    // --- REV-04: Turn selected critiques & verdict issues into an editable fix draft ---
    const { default: PeerReviewFixDraftModal } = await vite.ssrLoadModule(
      "/src/components/PeerReviewFixDraftModal.vue",
    );
    const { default: ChatHeader } = await vite.ssrLoadModule(
      "/src/components/ChatHeader.vue",
    );

    // Switch bot_b into read-only `plan` mode and clear writeDirs to verify REV-04 NEVER grants write permission
    const cliTargetBot = store.bots.find((b) => b.id === "bot_b");
    cliTargetBot.api.directMode = "plan";
    store.projects.find((p) => p.id === "proj_pr").writeDirs = [];

    // Seed pre-existing Composer user input and staged skills to verify `保留原输入` (REV-04)
    store.upsertChatDraft(
      chatId,
      {
        chatId,
        text: "Keep public function signatures unchanged:",
        projectFiles: [{ relPath: "src/cache.ts", size: 120, isImage: false, isText: true }],
        skillNames: ["rag-check-first"],
      },
      true,
    );
    let dispatchedTurnsDuringDraft = 0;
    bridge.setApiChatMockForTests(async () => {
      dispatchedTurnsDuringDraft += 1;
      return { content: "unexpected", reasoning: "", usage: null, durationMs: 1 };
    });

    assert.equal(store.openPeerReviewFixDraftModal(reviewMsgId), true);
    assert.equal(store.peerReviewFixDraftModalMsgId, reviewMsgId);

    // Bilingual SSR check for PeerReviewFixDraftModal (0 Han characters in English!)
    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const fixModalHtml = await renderToString(
        createSSRApp(PeerReviewFixDraftModal).use(pinia),
      );
      assert.ok(fixModalHtml.includes("peer-review-fix-draft-modal"));
      assert.ok(fixModalHtml.includes("fix-draft-preserve-banner"));
      assert.ok(fixModalHtml.includes("fix-draft-preview-box"));
      if (loc === "en") {
        assert.equal(
          /\p{Script=Han}/u.test(fixModalHtml),
          false,
          `English PeerReviewFixDraftModal has Han: ${fixModalHtml.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
      }
    }

    setLocale("en");
    const sessionForFix = store.peerReviewsByMessageId[reviewMsgId];
    const selectableFixItems = extractPeerReviewFixItems(sessionForFix, "en");
    assert.ok(selectableFixItems.length >= 2);
    const chosenVerdictItem = selectableFixItems.find((i) => i.kind === "verdict_issue");
    const chosenCritiqueItem = selectableFixItems.find((i) => i.kind !== "verdict_issue");
    assert.ok(chosenVerdictItem && chosenCritiqueItem);

    const draftRes = await store.applyPeerReviewFixDraft({
      reviewMessageId: reviewMsgId,
      targetBotId: "bot_b",
      selectedItemIds: [chosenVerdictItem.id, chosenCritiqueItem.id],
      baseSolutionLabel: recLabel,
      includeOriginalQuestion: true,
      userExtraNote: "Add unit test for lease rollback.",
    });
    assert.equal(draftRes.ok, true);
    assert.equal(
      dispatchedTurnsDuringDraft,
      0,
      "REV-04 must ONLY generate an editable draft and NEVER dispatch execution",
    );
    assert.equal(
      cliTargetBot.api.directMode,
      "plan",
      "REV-04 must NEVER automatically switch a model into writable build mode",
    );
    assert.deepEqual(
      store.projects.find((p) => p.id === "proj_pr").writeDirs,
      [],
      "REV-04 must NEVER grant writeDirs",
    );
    assert.equal(Object.keys(store.projectLocks).length, 0, "REV-04 must not acquire write locks");

    const mergedComposerText = store.getChatDraftText(chatId);
    assert.ok(
      mergedComposerText.startsWith("Keep public function signatures unchanged:\n\n"),
      "REV-04 must preserve pre-existing user input intact above the generated draft",
    );
    assert.ok(mergedComposerText.includes("@bot_b"));
    assert.ok(mergedComposerText.includes("[Source: Verdict"));
    assert.ok(mergedComposerText.includes("[Source: Reviewer"));
    assert.ok(mergedComposerText.includes("Add unit test for lease rollback."));
    const restoredDraft = await store.restoreValidatedChatDraft(chatId);
    assert.deepEqual(restoredDraft.selectedGroupBotIds, ["bot_b"]);
    assert.deepEqual(restoredDraft.skillNames, ["rag-check-first"]);

    // --- NAV-01: Fork topic, render origin bar in EN & ZH, jump back to parent message, and verify R-06 broken link ---
    const forkedTopic = await store.forkTopicFromMessage(chatId, "m_rb");
    assert.ok(forkedTopic);
    assert.equal(forkedTopic.forkOrigin?.parentRequirementId, "req_pr");
    assert.equal(forkedTopic.forkOrigin?.forkPointMessageId, "m_rb");
    assert.equal(store.activeTopicForkOriginLink?.status, "ok");

    for (const loc of ["en", "zh-CN"]) {
      setLocale(loc);
      const headerHtml = await renderToString(createSSRApp(ChatHeader).use(pinia));
      assert.ok(headerHtml.includes("topic-fork-origin-bar"));
      assert.ok(headerHtml.includes("fork-origin-jump-btn"));
      if (loc === "en") {
        assert.equal(
          /\p{Script=Han}/u.test(headerHtml),
          false,
          `English ChatHeader with NAV-01 fork origin bar has Han: ${headerHtml.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
      }
    }

    const jumped = await store.jumpToTopicForkOrigin(forkedTopic.id);
    assert.equal(jumped, true);
    assert.equal(store.activeRequirement?.id, "req_pr");

    // Create a same-named decoy topic, delete true parent topic `req_pr`, and verify R-06 broken-link notice
    await store.createRequirement("proj_pr", "Architecture Cross-Review", "💬");
    await store.deleteRequirement("req_pr");
    await store.selectRequirement(forkedTopic.id);
    assert.equal(
      store.activeTopicForkOriginLink?.status,
      "parent_topic_missing",
      "R-06: deleting true parent must show broken link even when a same-named topic exists",
    );
    setLocale("en");
    const brokenHeaderHtml = await renderToString(createSSRApp(ChatHeader).use(pinia));
    assert.ok(brokenHeaderHtml.includes("fork-origin-broken-badge"));
    assert.equal(/\p{Script=Han}/u.test(brokenHeaderHtml), false);

    bridge.setApiChatMockForTests(null);
  } finally {
    await vite.close();
  }
});

test("REV-04 pure helpers: judge-skipped critique fallback, idempotent composer merge, and broken base-plan provenance", () => {
  const skippedVerdictSession = {
    reviewId: "pr_skip",
    reviewMessageId: "m_pr_skip",
    chatId: "grp:g1:proj:p1:req:r1",
    triggerQuestionExcerpt: "Refactor connection pool",
    criteria: "security",
    shuffled: true,
    shareGroupContextWasOff: true,
    hadScopedExcludedInput: false,
    solutions: [
      {
        label: "A",
        messageId: "m_gone",
        versionId: "v1:m_gone",
        versionIndex: 1,
        authorBotId: "b_1",
        authorName: "Alpha",
        originalChars: 120,
        sentChars: 120,
      },
      {
        label: "B",
        messageId: "m_2",
        versionId: "v1:m_2",
        versionIndex: 1,
        authorBotId: "b_2",
        authorName: "Beta",
        originalChars: 140,
        sentChars: 140,
      },
    ],
    critiques: [
      {
        slotLabel: "#1",
        reviewerBotId: "b_2",
        reviewerName: "Beta",
        assignedLabels: ["A"],
        excludedOwnLabels: ["B"],
        status: "completed",
        text: "### Strengths\n- Small diff\n\n### Risks\n- Connection leak when handshake throws\n- Missing TLS hostname verification",
      },
    ],
    verdict: {
      judgeBotId: "b_1",
      judgeName: "Alpha",
      status: "cancelled",
      text: "",
      absentSlots: [],
    },
    createdAt: "2026-12-27T01:00:00Z",
    updatedAt: "2026-12-27T01:01:00Z",
  };

  assert.equal(canOpenPeerReviewFixDraft(skippedVerdictSession), true);
  const items = extractPeerReviewFixItems(skippedVerdictSession, "en");
  assert.equal(items.length, 3);
  assert.equal(items[0].defaultSelected, false);
  assert.equal(items[1].defaultSelected, true);
  assert.equal(items[2].defaultSelected, true);

  const defaultBase = pickDefaultBaseSolutionLabel(skippedVerdictSession, null);
  assert.equal(defaultBase, "A");
  const defaultTarget = pickDefaultFixTargetBotId({
    session: skippedVerdictSession,
    availableBots: [
      { id: "b_1", enabled: true, api: { provider: "deepseek", keyEnv: "", model: "ds", handle: "alpha" } },
      { id: "b_2", enabled: true, api: { provider: "codex", keyEnv: "", model: "", handle: "beta" } },
    ],
    baseSolutionLabel: defaultBase,
  });
  assert.equal(defaultTarget, "b_1");

  const draft = buildPeerReviewFixDraft({
    session: skippedVerdictSession,
    targetBot: {
      id: "b_1",
      name: "Alpha",
      api: { provider: "deepseek", keyEnv: "", model: "ds", handle: "alpha" },
    },
    selectedItems: items.filter((i) => i.defaultSelected),
    baseSolutionLabel: "A",
    chatMessages: [],
    isGroupChat: true,
    existingComposerText: "@alpha please keep retry count at 3:",
    locale: "en",
  });
  assert.ok(!draft.startsWith("@alpha "), "Should not duplicate @alpha when already in existing text");
  assert.ok(draft.includes("[Note: original frozen message/version was deleted]"));
  assert.ok(draft.includes("Connection leak when handshake throws"));

  const mergedOnce = mergePreservingComposerInput("@alpha please keep retry count at 3:", draft);
  const mergedTwice = mergePreservingComposerInput(mergedOnce, draft);
  assert.equal(mergedTwice, mergedOnce, "mergePreservingComposerInput must be idempotent");
});
