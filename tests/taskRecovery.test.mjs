import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createServer } from "vite";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia, setActivePinia } from "pinia";

import {
  aggregateWorkbenchTasks,
  createSingleUseApprovalGateRegistry,
  sanitizePrepareWriteTaskInput,
} from "../src/services/taskRecovery.ts";
import { formatTaskStatusBadgeText } from "../src/i18n/taskTexts.ts";

test("TASK-01 & TASK-03 pure unit: excludes ordinary single-turn read-only chat, deduplicates tasks, retains partial outputs, and never shows UNKNOWN as completed", () => {
  // 1. Minimal non-sensitive write record sanitizer rejects secrets and multi-line prompts
  assert.throws(
    () =>
      sanitizePrepareWriteTaskInput({
        attemptId: "att_1",
        taskId: "task_1",
        projectId: "p1",
        chatId: "c1",
        requirementId: "r1",
        botId: "b1",
        projectName: "Bearer secret_jwt_token",
        workDir: "/repo",
        writeDirs: ["/repo"],
      }),
    /sensitive token material/,
  );
  assert.throws(
    () =>
      sanitizePrepareWriteTaskInput({
        attemptId: "att_2",
        taskId: "task_2",
        projectId: "p1",
        chatId: "c1",
        requirementId: "r1",
        botId: "b1",
        stepLabel: "Line 1\nFull user prompt body",
        workDir: "/repo",
        writeDirs: ["/repo"],
      }),
    /multi-line prompt content/,
  );

  // 2. UNKNOWN status label is explicitly Not Completed in both locales
  const zhUnknown = formatTaskStatusBadgeText("unknown", "zh-CN");
  const enUnknown = formatTaskStatusBadgeText("unknown", "en");
  assert.match(zhUnknown, /待核实/);
  assert.match(zhUnknown, /未完成/);
  assert.match(enUnknown, /Unverified/i);
  assert.match(enUnknown, /Not Completed/i);

  // 3. Ordinary 1-model read-only chat is strictly excluded; duplicate taskIds merge into 1 entry; partial failure retains outputs
  const out = aggregateWorkbenchTasks({
    writeRecords: [
      {
        attemptId: "att_unknown_1",
        taskId: "task_write_crash",
        attemptSeq: 1,
        projectId: "proj_1",
        projectName: "RepoOne",
        chatId: "grp:default:proj:proj_1:req:req_1",
        requirementId: "req_1",
        requirementTitle: "Fix Auth",
        botId: "bot_codex",
        botName: "Codex",
        provider: "codex",
        stepId: "chat_write",
        stepLabel: "Codex",
        rwMode: "write",
        phase: "unknown",
        leaseId: "recovery_lease_att_unknown_1",
        workDir: "/repo/one",
        writeDirs: ["/repo/one"],
        requestId: "req_x",
        pid: null,
        processStartedAt: null,
        lastEvidence: "unverified_after_restart_from_dispatching",
        terminalRecordedAt: null,
        startedAt: "2026-12-27T10:00:00Z",
        updatedAt: "2026-12-27T10:01:00Z",
      },
    ],
    sharedApprovals: [
      {
        approvalId: "appr_pr_s2",
        kind: "peer_review_stage2",
        taskId: "peer_review:msg_99",
        chatId: "grp:default:proj:proj_1:req:req_1",
        projectId: "proj_1",
        projectName: "RepoOne",
        topicTitle: "Fix Auth",
        stepLabel: "Cross-Review Judge Synthesis Confirmation",
        targetModels: [{ botId: "bot_judge", name: "Claude", rwMode: "read" }],
        inputScopeSummary: "2 completed critiques",
        writeDirs: [],
        impactNote: "Read-only synthesis",
        createdAt: "2026-12-27T10:02:00Z",
      },
    ],
    backgroundTasks: [
      {
        taskId: "peer_review:msg_99",
        chatId: "grp:default:proj:proj_1:req:req_1",
        projectId: "proj_1",
        projectName: "RepoOne",
        requirementId: "req_1",
        topicTitle: "Fix Auth",
        stepLabel: "Anonymous Cross-Review",
        status: "partial_failed",
        executors: [
          { botId: "b1", name: "Alpha", rwMode: "read" },
          { botId: "b2", name: "Beta", rwMode: "read" },
          { botId: "b3", name: "Gamma", rwMode: "read" },
        ],
        progressCurrent: 2,
        progressTotal: 4,
        progressText: "2 / 4",
        preserveOutputHint: "2 critiques retained, 1 timed out",
        startedAt: "2026-12-27T10:01:30Z",
        updatedAt: "2026-12-27T10:02:00Z",
      },
    ],
    multiModelTurns: [
      // Ordinary 1-model read-only turn -> MUST BE EXCLUDED!
      {
        taskId: "ordinary_single_readonly",
        chatId: "dm:bot_claude",
        projectName: "Private",
        topicTitle: "Claude",
        stepLabel: "Single chat",
        dispatchMode: "parallel",
        rwMode: "read",
        totalRecipients: 1,
        executors: [{ botId: "bot_claude", name: "Claude", rwMode: "read", status: "running" }],
        startedAt: "2026-12-27T10:03:00Z",
        updatedAt: "2026-12-27T10:03:00Z",
      },
      // 3-model parallel turn with partial failure -> MUST BE INCLUDED with retained outputs!
      {
        taskId: "turn_parallel_3",
        chatId: "grp:default:proj:proj_1:req:req_1",
        projectId: "proj_1",
        projectName: "RepoOne",
        requirementId: "req_1",
        topicTitle: "Fix Auth",
        stepLabel: "Parallel Multi-Model Comparison",
        dispatchMode: "parallel",
        rwMode: "read",
        totalRecipients: 3,
        executors: [
          { botId: "b1", name: "Alpha", rwMode: "read", status: "completed" },
          { botId: "b2", name: "Beta", rwMode: "read", status: "completed" },
          { botId: "b3", name: "Gamma", rwMode: "read", status: "failed", detail: "HTTP 503" },
        ],
        preserveOutputHint: "2 completed outputs preserved",
        startedAt: "2026-12-27T10:02:30Z",
        updatedAt: "2026-12-27T10:02:45Z",
      },
    ],
  });

  assert.equal(
    out.items.some((i) => i.taskId === "ordinary_single_readonly"),
    false,
    "ordinary single-turn read-only chat must never enter task list",
  );
  // 3 distinct tasks: `task_write_crash` (unknown), `peer_review:msg_99` (merged once!), `turn_parallel_3` (partial_failed)
  assert.equal(out.items.length, 3);
  const uniqueIds = new Set(out.items.map((i) => i.taskId));
  assert.equal(uniqueIds.size, 3, "each logical task must appear only once");

  assert.equal(out.items[0].taskId, "task_write_crash");
  assert.equal(out.items[0].status, "unknown");

  const mergedReview = out.items.find((i) => i.taskId === "peer_review:msg_99");
  assert.ok(mergedReview);
  assert.equal(mergedReview.status, "pending_approval");
  assert.equal(mergedReview.approvalId, "appr_pr_s2");
  assert.equal(mergedReview.preserveOutputHint, "2 critiques retained, 1 timed out");

  const partialTurn = out.items.find((i) => i.taskId === "turn_parallel_3");
  assert.ok(partialTurn);
  assert.equal(partialTurn.status, "partial_failed");
  assert.equal(partialTurn.progressCurrent, 2);
  assert.equal(partialTurn.progressTotal, 3);
});

test("TASK-02 pure unit: SingleUseApprovalGateRegistry enforces atomic once-only consumption and rejection lock-out", () => {
  const gates = createSingleUseApprovalGateRegistry();
  gates.register("appr_1");
  assert.equal(gates.tryConsumeApprove("appr_1"), true);
  assert.equal(gates.tryConsumeApprove("appr_1"), false, "second concurrent approve must fail");
  assert.equal(gates.tryReject("appr_1"), false, "cannot reject while already consuming/approved");
  gates.finishApprove("appr_1");
  assert.equal(gates.tryConsumeApprove("appr_1"), false);

  gates.register("appr_2");
  assert.equal(gates.tryReject("appr_2"), true);
  assert.equal(gates.tryConsumeApprove("appr_2"), false, "rejected approval must never execute");
});

test("v1.4.0 TASK-01..03, P-04, P-05, P-16, R-10, R-20, R-33, R-34 & PERF-08 end-to-end store & SSR regression", async () => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, appType: "custom" });
  try {
    const pinia = createPinia();
    setActivePinia(pinia);

    const nativeBridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { default: TaskDrawer } = await vite.ssrLoadModule("/src/components/TaskDrawer.vue");

    nativeBridge.resetFallbackMessageStoreForTests(undefined, {
      pathAliases: {
        "C:\\Dev\\RepoAlpha-Junction": "C:\\Dev\\RepoAlpha",
      },
    });

    let dispatchCalls = 0;
    let activeFlightResolver = null;
    nativeBridge.setApiChatMockForTests(async ({ profile }) => {
      dispatchCalls += 1;
      if (activeFlightResolver) {
        await activeFlightResolver.promise;
      }
      return {
        content: `Reply from ${profile.provider}`,
        durationMs: 12,
      };
    });

    const store = useWorkbenchStore();
    setLocale("zh-CN");

    store.bots = [
      {
        id: "bot_codex",
        name: "Codex-CLI",
        avatar: "🛠️",
        color: "#2563eb",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: {
          provider: "codex",
          keyEnv: "",
          model: "gpt-5.4",
          handle: "codex",
          directMode: "plan",
        },
      },
      {
        id: "bot_claude",
        name: "Claude-API",
        avatar: "🤖",
        color: "#7c3aed",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: {
          provider: "anthropic",
          keyEnv: "ANTHROPIC_API_KEY",
          model: "claude-3-7-sonnet",
          handle: "claude",
        },
      },
    ];
    store.botRuntime.bot_codex = { status: "online", lastSeqId: 0 };
    store.botRuntime.bot_claude = { status: "online", lastSeqId: 0 };
    store.groups = [
      {
        id: "default",
        name: "Default",
        botIds: ["bot_codex", "bot_claude"],
        mode: "mention",
        maxTurns: 4,
      },
    ];
    store.projects = [
      {
        id: "proj_a",
        groupId: "default",
        name: "Project Alpha",
        icon: "📁",
        workDir: "C:\\Dev\\RepoAlpha",
        writeDirs: ["C:\\Dev\\RepoAlpha"],
        background: "",
        archived: false,
        createdAt: "2026-12-27T00:00:00Z",
        updatedAt: "2026-12-27T00:00:00Z",
      },
      {
        id: "proj_b",
        groupId: "default",
        name: "Project Beta (Overlapping Subdir)",
        icon: "📦",
        workDir: "C:\\Dev\\RepoAlpha-Junction\\packages\\web",
        writeDirs: ["C:\\Dev\\RepoAlpha-Junction\\packages\\web"],
        background: "",
        archived: false,
        createdAt: "2026-12-27T00:00:00Z",
        updatedAt: "2026-12-27T00:00:00Z",
      },
    ];
    store.requirements = [
      {
        id: "req_a",
        projectId: "proj_a",
        groupId: "default",
        title: "Topic Alpha",
        icon: "💬",
        status: "active",
        chatId: "grp:default:proj:proj_a:req:req_a",
        createdAt: "2026-12-27T00:00:00Z",
        updatedAt: "2026-12-27T00:00:00Z",
      },
      {
        id: "req_a2",
        projectId: "proj_a",
        groupId: "default",
        title: "Topic Alpha 2",
        icon: "💬",
        status: "active",
        chatId: "grp:default:proj:proj_a:req:req_a2",
        createdAt: "2026-12-27T00:00:00Z",
        updatedAt: "2026-12-27T00:00:00Z",
      },
      {
        id: "req_b",
        projectId: "proj_b",
        groupId: "default",
        title: "Topic Beta",
        icon: "💬",
        status: "active",
        chatId: "grp:default:proj:proj_b:req:req_b",
        createdAt: "2026-12-27T00:00:00Z",
        updatedAt: "2026-12-27T00:00:00Z",
      },
    ];

    const settleTurns = () => new Promise((r) => setTimeout(r, 12));
    await store.setMultiBotDispatchMode("parallel");
    await store.selectRequirement("req_a");

    // -------------------------------------------------------------------------
    // 1. TASK-01: Ordinary 1-model read-only turn with remembered external ack
    //    dispatches directly AND never enters activeWorkbenchTasks!
    // -------------------------------------------------------------------------
    // First-time external send acknowledges both models for basic read-only turns
    const firstReadSend = await store.sendChatMessage("@claude Quick read-only question", []);
    assert.equal(firstReadSend, false);
    assert.ok(store.pendingExternalSend);
    await store.confirmPendingExternalSend(true);
    await settleTurns();
    assert.equal(dispatchCalls, 1);

    // Second 1-model read-only send: remembered ack applies AND task list stays at 0!
    activeFlightResolver = Promise.withResolvers();
    const secondReadPromise = store.sendChatMessage("@claude Another single read-only turn", []);
    await settleTurns();
    assert.equal(
      store.activeWorkbenchTasks.length,
      0,
      "ordinary single-turn read-only chat must NOT enter activeWorkbenchTasks while running",
    );
    activeFlightResolver.resolve();
    assert.equal(await secondReadPromise, true);
    await settleTurns();
    activeFlightResolver = null;
    assert.equal(dispatchCalls, 2);

    // Acknowledge Codex basic external send in read-only mode too
    const codexReadFirst = await store.sendChatMessage("@codex Read-only plan check", []);
    assert.equal(codexReadFirst, false);
    await store.confirmPendingExternalSend(true);
    await settleTurns();
    assert.equal(dispatchCalls, 3);

    // -------------------------------------------------------------------------
    // 2. P-04 & TASK-02: Switching Codex to `build` MUST still require single-attempt
    //    write confirmation (never skipped by remembered externalSendAckBotIds!),
    //    and simultaneous Drawer + Modal approval clicks dispatch AT MOST ONCE!
    // -------------------------------------------------------------------------
    await store.setDirectBotMode("bot_codex", "build");
    const writableSendAttempt1 = await store.sendChatMessage("@codex Edit files", []);
    assert.equal(
      writableSendAttempt1,
      false,
      "writable build turn must always require single-attempt confirmation even when model was remembered",
    );
    assert.ok(store.pendingExternalSend);
    assert.equal(store.pendingExternalSend.requiresWriteConfirm, true);
    assert.deepEqual(store.pendingExternalSend.writeDirs, ["C:\\Dev\\RepoAlpha"]);
    assert.equal(store.sharedApprovalItems.length, 1);
    assert.equal(store.activeWorkbenchTasks.length, 1);
    assert.equal(store.activeWorkbenchTasks[0].status, "pending_approval");

    const sharedApprovalId1 = store.sharedApprovalItems[0].approvalId;
    // Simultaneous confirmation from TaskDrawer AND Topic Modal in the exact same tick!
    await Promise.all([
      store.approveSharedApproval(sharedApprovalId1),
      store.confirmPendingExternalSend(true),
    ]);
    await settleTurns();
    assert.equal(dispatchCalls, 4, "simultaneous drawer + modal confirmation must dispatch ONLY once");
    assert.equal(store.sharedApprovalItems.length, 0);

    // Rejection in TaskDrawer aborts execution and retains zero reusable authorization
    const writableSendAttempt2 = await store.sendChatMessage("@codex Second edit", []);
    assert.equal(writableSendAttempt2, false);
    const sharedApprovalId2 = store.sharedApprovalItems[0].approvalId;
    assert.equal(store.rejectSharedApproval(sharedApprovalId2), true);
    assert.equal(store.pendingExternalSend, null);
    assert.equal(await store.approveSharedApproval(sharedApprovalId2), false);
    assert.equal(dispatchCalls, 4, "rejected approval must never dispatch");

    // -------------------------------------------------------------------------
    // 3. TASK-03 / R-10 Fail-Closed Pre-Write Persistence:
    //    If persisting `dispatching` fails before write dispatch, abort with 0 requests!
    // -------------------------------------------------------------------------
    nativeBridge.setWriteTaskPersistFaultForTests("dispatch");
    await store.sendChatMessage("@codex Must fail closed before dispatch", []);
    assert.ok(store.pendingExternalSend);
    await store.approveSharedApproval(store.sharedApprovalItems[0].approvalId);
    await settleTurns();
    assert.equal(
      dispatchCalls,
      4,
      "persistence failure before dispatching must abort without calling requestApiChat",
    );
    const locksAfterFailClosed = await nativeBridge.getProjectWriteLocks();
    assert.equal(locksAfterFailClosed.length, 0, "fail-closed abort must release temporary write lock");
    assert.equal(store.activeWorkbenchTasks.length, 1);
    assert.equal(store.activeWorkbenchTasks[0].status, "failed");
    store.dismissFinishedTaskCard(store.activeWorkbenchTasks[0].taskId);
    assert.equal(store.activeWorkbenchTasks.length, 0);
    nativeBridge.setWriteTaskPersistFaultForTests(null);

    // -------------------------------------------------------------------------
    // 4. TASK-03 / P-05 / P-16 / R-10 / R-20 / R-33 / R-34:
    //    - `prepared` record before crash aborts on restart without auto-running or locking
    //    - `dispatching` record before crash transitions to `UNKNOWN` on restart and blocks
    //      same-topic, intra-project force takeover, AND cross-project overlapping directories!
    // -------------------------------------------------------------------------
    await nativeBridge.prepareWriteTaskAttemptNative({
      attemptId: "att_only_prepared",
      taskId: "task_only_prepared",
      projectId: "proj_clean",
      projectName: "Clean Project",
      chatId: "grp:default:proj:proj_clean:req:req_clean",
      requirementId: "req_clean",
      requirementTitle: "Clean Topic",
      botId: "bot_codex",
      botName: "Codex-CLI",
      provider: "codex",
      workDir: "C:\\Dev\\CleanRepo",
      writeDirs: ["C:\\Dev\\CleanRepo"],
    });

    // Launch an in-flight write turn so `beginWriteTaskDispatchNative` persists `dispatching`
    activeFlightResolver = Promise.withResolvers();
    await store.sendChatMessage("@codex Long running build before crash", []);
    const crashApprovalId = store.sharedApprovalItems[0].approvalId;
    const inFlightApprovePromise = store.approveSharedApproval(crashApprovalId);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(dispatchCalls, 5);

    const activeRecordsBeforeCrash = await nativeBridge.listWriteTaskRecordsNative(false);
    const dispatchedRec = activeRecordsBeforeCrash.find((r) => r.phase === "dispatching");
    assert.ok(dispatchedRec, "write attempt must be persisted in 'dispatching' phase while in-flight");

    // Simulate sudden app termination & startup recovery reconciliation!
    const protectedOnBoot = nativeBridge.simulateAppRestartForWriteTasksInTests();
    assert.equal(protectedOnBoot.length, 1);
    assert.equal(protectedOnBoot[0].attemptId, dispatchedRec.attemptId);
    assert.equal(protectedOnBoot[0].phase, "unknown");

    await store.refreshWriteTaskRecords();
    assert.equal(store.unverifiedWriteRecords.length, 1);
    assert.equal(store.unverifiedWriteRecords[0].attemptId, dispatchedRec.attemptId);
    assert.equal(store.activeWorkbenchTasks[0].status, "unknown");

    // Verify `att_only_prepared` aborted cleanly without holding any lock
    const allWithTerminal = await nativeBridge.listWriteTaskRecordsNative(true);
    const abortedPre = allWithTerminal.find((r) => r.attemptId === "att_only_prepared");
    assert.equal(abortedPre?.phase, "aborted_pre_dispatch");
    const cleanLock = await nativeBridge.acquireProjectWriteLock(
      "proj_clean",
      "req_clean",
      "Clean Topic",
      false,
      { writePaths: ["C:\\Dev\\CleanRepo"] },
    );
    assert.equal(cleanLock.acquired, true);
    await nativeBridge.releaseProjectWriteLock("proj_clean", "req_clean", cleanLock.holder?.lease_id);

    // While `dispatchedRec` is in `UNKNOWN`:
    // 4a. Same project, same topic write -> BLOCKED!
    const sameTopicBlocked = await nativeBridge.acquireProjectWriteLock(
      "proj_a",
      "req_a",
      "Topic Alpha",
      false,
      { writePaths: ["C:\\Dev\\RepoAlpha"] },
    );
    assert.equal(sameTopicBlocked.acquired, false);
    assert.equal(sameTopicBlocked.holder?.conflict_kind, "unverified_write_recovery");

    // 4b. Same project, Topic Alpha 2 with `force = true` -> BLOCKED!
    const forceTakeoverBlocked = await nativeBridge.acquireProjectWriteLock(
      "proj_a",
      "req_a2",
      "Topic Alpha 2",
      true,
      { writePaths: ["C:\\Dev\\RepoAlpha"] },
    );
    assert.equal(forceTakeoverBlocked.acquired, false);
    assert.equal(forceTakeoverBlocked.holder?.conflict_kind, "unverified_write_recovery");

    // 4c. Cross-project overlapping subdirectory via Windows Junction (`Project Beta`, P-16 / R-34) -> BLOCKED!
    const crossProjOverlapBlocked = await nativeBridge.acquireProjectWriteLock(
      "proj_b",
      "req_b",
      "Topic Beta",
      true,
      { writePaths: ["C:\\Dev\\RepoAlpha-Junction\\packages\\web"] },
    );
    assert.equal(crossProjOverlapBlocked.acquired, false);
    assert.equal(crossProjOverlapBlocked.holder?.conflict_kind, "unverified_write_recovery");

    // Let old mocked flight settle — late runtime receipt MUST NOT auto-clear `UNKNOWN`!
    activeFlightResolver.resolve();
    await inFlightApprovePromise;
    activeFlightResolver = null;
    await store.refreshWriteTaskRecords();
    assert.equal(
      store.unverifiedWriteRecords.length,
      1,
      "late runtime promise completion after restart recovery must never auto-mark UNKNOWN as completed",
    );

    // 5. Inspect + explicit user verification resolves `UNKNOWN` once and unlocks;
    //    duplicate / late receipts NEVER release a subsequent attempt's lock (`R-20`)!
    const inspection = await store.inspectUnverifiedWriteTask(dispatchedRec.attemptId);
    assert.ok(inspection);
    assert.equal(inspection.attemptId, dispatchedRec.attemptId);

    const resolvedOnce = await store.resolveUnverifiedWriteTask(
      dispatchedRec.attemptId,
      "mark_cancelled_and_unlock",
      "verified clean worktree",
    );
    assert.equal(resolvedOnce, true);
    assert.equal(store.unverifiedWriteRecords.length, 0);

    // Acquire a fresh lock for a new attempt on `proj_a`
    const nextAttemptLock = await nativeBridge.acquireProjectWriteLock(
      "proj_a",
      "req_a",
      "Topic Alpha",
      false,
      { writePaths: ["C:\\Dev\\RepoAlpha"] },
    );
    assert.equal(nextAttemptLock.acquired, true);

    // Duplicate manual resolution & late finalize receipt on old `dispatchedRec.attemptId`
    const dupResolve = await store.resolveUnverifiedWriteTask(
      dispatchedRec.attemptId,
      "mark_failed_and_unlock",
    );
    assert.equal(dupResolve, false);
    const lateFinalize = await nativeBridge.finalizeWriteTaskAttemptNative(
      dispatchedRec.attemptId,
      "completed",
      "late_duplicate_receipt",
    );
    assert.equal(lateFinalize.applied, false);

    // `nextAttemptLock` MUST still be held!
    const activeLocksNow = await nativeBridge.getProjectWriteLocks();
    assert.equal(activeLocksNow.some((l) => l.project_id === "proj_a"), true);
    await nativeBridge.releaseProjectWriteLock(
      "proj_a",
      "req_a",
      nextAttemptLock.holder?.lease_id,
    );

    // -------------------------------------------------------------------------
    // 6. PERF-08 Benchmark: 50 simulated active tasks aggregated + SSR-rendered < 300 ms
    // -------------------------------------------------------------------------
    const fiftyRecords = [];
    for (let i = 0; i < 50; i += 1) {
      fiftyRecords.push({
        attemptId: `perf_att_${i}`,
        taskId: `perf_task_${i}`,
        attemptSeq: 1,
        projectId: "proj_a",
        projectName: "Project Alpha",
        chatId: "grp:default:proj:proj_a:req:req_a",
        requirementId: "req_a",
        requirementTitle: `Benchmark Topic ${i}`,
        botId: "bot_codex",
        botName: "Codex-CLI",
        provider: "codex",
        stepId: "chat_write",
        stepLabel: `Step ${i}`,
        rwMode: "write",
        phase: i % 10 === 0 ? "unknown" : i % 3 === 0 ? "prepared" : "running",
        leaseId: `lease_perf_${i}`,
        workDir: "C:\\Dev\\RepoAlpha",
        writeDirs: ["C:\\Dev\\RepoAlpha"],
        requestId: `req_perf_${i}`,
        pid: 1000 + i,
        processStartedAt: "2026-12-27T12:00:00Z",
        lastEvidence: "running_stream_active",
        terminalRecordedAt: null,
        startedAt: "2026-12-27T12:00:00Z",
        updatedAt: `2026-12-27T12:00:${String(i % 60).padStart(2, "0")}Z`,
      });
    }
    // Warm up component render once so benchmark measures actual 50-task aggregation & render time
    store.writeTaskRecords = fiftyRecords.slice(0, 2);
    const warmApp = createSSRApp(TaskDrawer, { open: true });
    warmApp.use(pinia);
    await renderToString(warmApp);

    const t0 = performance.now();
    store.writeTaskRecords = fiftyRecords;
    assert.equal(store.activeWorkbenchTasks.length, 50);
    const benchApp = createSSRApp(TaskDrawer, { open: true });
    benchApp.use(pinia);
    const html = await renderToString(benchApp);
    const elapsedMs = performance.now() - t0;

    const renderedCards = (html.match(/data-task-id="perf_task_/g) || []).length;
    assert.equal(renderedCards, 50, "all 50 deduplicated tasks must render in TaskDrawer");
    assert.ok(
      elapsedMs < 300,
      `PERF-08: 50 active tasks aggregation + render took ${elapsedMs.toFixed(1)}ms (must be < 300ms)`,
    );
  } finally {
    await vite.close();
  }
});
