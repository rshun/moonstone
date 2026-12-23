import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";
import { createPinia, setActivePinia } from "pinia";
import {
  describeChannelPermission,
  detectPhysicalWritePathsOverlap,
  evaluateChannelWriteScope,
} from "../src/services/channelPermissions.ts";

test("R-32 BASE-03: platform × channel × mode permission matrix enforces read-only, project-root, subdirectory-only block, and unknown capability block", () => {
  for (const platform of ["windows", "macos"]) {
    const root = platform === "windows" ? "C:\\Dev\\repo" : "/Users/dev/repo";
    const subDocs = platform === "windows" ? "C:\\Dev\\repo\\docs" : "/Users/dev/repo/docs";
    const extraDir = platform === "windows" ? "C:\\Dev\\shared" : "/Users/dev/shared";

    // 1. HTTP API bots are strictly read-only; build mode is rejected as capability_unknown without re-authorization
    const httpRead = evaluateChannelWriteScope({
      bot: {
        id: "b_http",
        name: "DeepSeek",
        api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "ds" },
      },
      project: { workDir: root, writeDirs: [] },
      isTopicChat: true,
      platform,
      mcpEnabled: true,
    });
    assert.equal(httpRead.ok, true);
    assert.equal(httpRead.needsWriteLock, false);
    assert.equal(httpRead.descriptor.mcpExternalBoundaryNote, true);

    const httpInvalidBuild = evaluateChannelWriteScope({
      bot: {
        id: "b_http_bad",
        name: "BadHttp",
        api: {
          provider: "deepseek",
          keyEnv: "DEEPSEEK_API_KEY",
          model: "deepseek-chat",
          handle: "ds",
          directMode: "build",
        },
      },
      project: { workDir: root, writeDirs: [root] },
      isTopicChat: true,
      platform,
    });
    assert.equal(httpInvalidBuild.ok, false);
    assert.equal(httpInvalidBuild.reason, "capability_unknown");
    assert.equal(httpInvalidBuild.reauthorizableWriteDirs, null);

    // 2. All 4 Direct CLIs (`codex`, `antigravity`, `grok`, `opencode`) across `plan` and `build`
    for (const provider of ["codex", "antigravity", "grok", "opencode"]) {
      const planBot = {
        id: `b_${provider}_plan`,
        name: provider,
        api: { provider, keyEnv: "", model: "", handle: provider, directMode: "plan" },
      };
      const buildBot = {
        id: `b_${provider}_build`,
        name: provider,
        api: { provider, keyEnv: "", model: "", handle: provider, directMode: "build" },
      };

      // Plan mode is always read-only and allowed even when writeDirs is empty
      const planEval = evaluateChannelWriteScope({
        bot: planBot,
        project: { workDir: root, writeDirs: [] },
        isTopicChat: true,
        platform,
      });
      assert.equal(planEval.ok, true);
      assert.equal(planEval.needsWriteLock, false);
      assert.equal(planEval.descriptor.requestedMode, "read_only");

      // Build mode on read-only project (`writeDirs = []`) -> blocked with `project_read_only`
      const roBlock = evaluateChannelWriteScope({
        bot: buildBot,
        project: { workDir: root, writeDirs: [] },
        isTopicChat: true,
        platform,
      });
      assert.equal(roBlock.ok, false);
      assert.equal(roBlock.reason, "project_read_only");
      assert.deepEqual(roBlock.approvedWriteDirs, []);
      assert.deepEqual(roBlock.actualChannelWriteDirs, [root]);
      assert.deepEqual(roBlock.reauthorizableWriteDirs, [root]);

      // Build mode when ONLY subdirectory (`docs`) is authorized -> blocked with `scope_too_broad`!
      const subBlock = evaluateChannelWriteScope({
        bot: buildBot,
        project: { workDir: root, writeDirs: [subDocs] },
        isTopicChat: true,
        platform,
      });
      assert.equal(subBlock.ok, false);
      assert.equal(subBlock.reason, "scope_too_broad");
      assert.deepEqual(subBlock.approvedWriteDirs, [subDocs]);
      assert.deepEqual(subBlock.actualChannelWriteDirs, [root]);
      assert.deepEqual(subBlock.reauthorizableWriteDirs, [root, subDocs]);

      // Build mode when full project root + extra outside dir are authorized:
      // Direct CLI succeeds on `root` and NEVER implicitly expands `writablePaths` to `extraDir`
      const rootOk = evaluateChannelWriteScope({
        bot: buildBot,
        project: { workDir: root, writeDirs: [root, extraDir] },
        isTopicChat: true,
        platform,
      });
      assert.equal(rootOk.ok, true);
      assert.equal(rootOk.needsWriteLock, true);
      assert.deepEqual(rootOk.effectiveWritePaths, [root]);
      assert.deepEqual(rootOk.ignoredOutsideWriteDirs, [extraDir]);
      const desc = describeChannelPermission(buildBot, { workDir: root, writeDirs: [root, extraDir] }, { platform });
      assert.ok(!desc.executionFlags.includes(extraDir), "outside folder must never be passed to CLI flags");
    }

    // 3. Local `agent-bot` supports subdirectory-only writeDirs (`explicit_write_dirs`), but rejects relative/unverifiable paths
    const localSubOk = evaluateChannelWriteScope({
      bot: { id: "local_1", name: "LocalAgent" },
      project: { workDir: root, writeDirs: [subDocs] },
      isTopicChat: true,
      platform,
    });
    assert.equal(localSubOk.ok, true);
    assert.equal(localSubOk.needsWriteLock, true);
    assert.deepEqual(localSubOk.effectiveWritePaths, [subDocs]);

    const localBadPath = evaluateChannelWriteScope({
      bot: { id: "local_1", name: "LocalAgent" },
      project: { workDir: root, writeDirs: ["relative/not-verifiable"] },
      isTopicChat: true,
      platform,
    });
    assert.equal(localBadPath.ok, false);
    assert.equal(localBadPath.reason, "capability_unknown");
    assert.equal(localBadPath.reauthorizableWriteDirs, null);

    // 4. Unknown provider in build mode -> capability_unknown, reauthorizableWriteDirs = null
    const unknownEval = evaluateChannelWriteScope({
      bot: {
        id: "b_unknown",
        name: "MysteryCli",
        api: { provider: "mystery_cli", keyEnv: "", model: "", handle: "m", directMode: "build" },
      },
      project: { workDir: root, writeDirs: [root] },
      isTopicChat: true,
      platform,
    });
    assert.equal(unknownEval.ok, false);
    assert.equal(unknownEval.reason, "capability_unknown");
    assert.equal(unknownEval.reauthorizableWriteDirs, null);
  }
});

test("R-34 BASE-03: detectPhysicalWritePathsOverlap catches same folder, parent/child, case alias, symlink/junction alias, and unverifiable paths", () => {
  const aliases = {
    "C:\\Dev\\repo-junction": "C:\\Dev\\RepoAlpha",
    "/Users/dev/repo-symlink": "/Users/dev/RepoAlpha",
  };

  assert.equal(
    detectPhysicalWritePathsOverlap(["C:\\Dev\\RepoAlpha"], ["c:\\dev\\repoalpha\\"], {
      platform: "windows",
      aliasMap: aliases,
    }).overlaps,
    true,
  );
  assert.equal(
    detectPhysicalWritePathsOverlap(["C:\\Dev\\RepoAlpha"], ["C:\\Dev\\RepoAlpha\\packages\\ui"], {
      platform: "windows",
      aliasMap: aliases,
    }).overlaps,
    true,
  );
  assert.equal(
    detectPhysicalWritePathsOverlap(["C:\\Dev\\repo-junction\\sub"], ["C:\\Dev\\RepoAlpha"], {
      platform: "windows",
      aliasMap: aliases,
    }).overlaps,
    true,
  );
  assert.equal(
    detectPhysicalWritePathsOverlap(["/Users/dev/repo-symlink"], ["/Users/dev/repoalpha/src"], {
      platform: "macos",
      aliasMap: aliases,
    }).overlaps,
    true,
  );
  const unverifiable = detectPhysicalWritePathsOverlap(["C:\\Dev\\RepoAlpha"], ["relative/dir"], {
    platform: "windows",
  });
  assert.equal(unverifiable.overlaps, true);
  assert.equal(unverifiable.kind, "unverifiable_physical_scope");

  assert.equal(
    detectPhysicalWritePathsOverlap(["C:\\Dev\\RepoAlpha"], ["C:\\Dev\\RepoBeta"], {
      platform: "windows",
      aliasMap: aliases,
    }).overlaps,
    false,
  );
});

test("R-32 & R-34 end-to-end store regression: subdirectory scope gate (cancel / switch-readonly / reauthorize) and cross-project overlapping folder mutex", async () => {
  const hadWindow = "window" in globalThis;
  const prevWindow = globalThis.window;
  if (!hadWindow) {
    globalThis.window = {
      setTimeout: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        timer.unref?.();
        return timer;
      },
      clearTimeout: (id) => clearTimeout(id),
    };
  }

  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const nativeBridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");

    nativeBridge.resetFallbackMessageStoreForTests(
      {},
      {
        pathAliases: {
          "C:\\Dev\\RepoAlpha-Junction": "C:\\Dev\\RepoAlpha",
        },
      },
    );

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();

    store.bots = [
      {
        id: "bot_codex",
        name: "Codex",
        avatar: "⚙️",
        color: "#3b82f6",
        url: "",
        token: "",
        enabled: true,
        api: { provider: "codex", keyEnv: "", model: "", handle: "codex", directMode: "build" },
      },
    ];
    store.botRuntime["bot_codex"] = { status: "online", lastSeqId: 0 };
    store.groups = [{ id: "default", name: "Group Chats", botIds: ["bot_codex"] }];

    store.projects = [
      {
        id: "proj_a",
        groupId: "default",
        name: "Project Alpha",
        icon: "🅰️",
        workDir: "C:\\Dev\\RepoAlpha",
        background: "",
        // Only subdirectory `docs` is authorized initially!
        writeDirs: ["C:\\Dev\\RepoAlpha\\docs"],
        archived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "proj_b_overlap",
        groupId: "default",
        name: "Project Beta Overlap",
        icon: "🅱️",
        // Bound via junction alias to a subdirectory of RepoAlpha!
        workDir: "C:\\Dev\\RepoAlpha-Junction\\packages\\app",
        background: "",
        writeDirs: ["C:\\Dev\\RepoAlpha-Junction\\packages\\app"],
        archived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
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
        chatId: "req:default:proj_a:req_a",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "req_b",
        projectId: "proj_b_overlap",
        groupId: "default",
        title: "Topic Beta",
        icon: "💬",
        status: "active",
        chatId: "req:default:proj_b_overlap:req_b",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    await store.selectRequirement("req_a");

    // 1. R-32: Dispatching Codex `build` when project only authorized `C:\Dev\RepoAlpha\docs` is BLOCKED!
    const sentWhenTooBroad = await store.sendChatMessage("@codex Update docs", []);
    assert.equal(sentWhenTooBroad, false);
    assert.ok(store.pendingPermissionBlock);
    assert.equal(store.pendingPermissionBlock.reason, "scope_too_broad");
    assert.deepEqual(store.pendingPermissionBlock.approvedWriteDirs, ["C:\\Dev\\RepoAlpha\\docs"]);
    assert.deepEqual(store.pendingPermissionBlock.actualChannelWriteDirs, ["C:\\Dev\\RepoAlpha"]);
    assert.equal(store.activeMessages.length, 0, "no message or write may occur when blocked");

    // 1a. Cancel leaves zero writes and zero messages
    store.cancelPendingPermissionBlock();
    assert.equal(store.pendingPermissionBlock, null);
    assert.equal(store.projects[0].writeDirs.length, 1);

    // 1b. Switch to read-only (`plan`) unblocks scope gate and reaches external send confirmation
    await store.sendChatMessage("@codex Update docs", []);
    assert.ok(store.pendingPermissionBlock);
    await store.switchBlockedBotToReadOnlyAndRetry();
    assert.equal(store.bots[0].api.directMode, "plan");
    assert.equal(store.pendingPermissionBlock, null);
    assert.ok(store.pendingExternalSend, "switched read-only turn reaches external send confirmation");
    store.cancelPendingExternalSend();

    // 1c. Re-authorize verifiable project root adds "C:\\Dev\\RepoAlpha" while preserving existing entries
    await store.setDirectBotMode("bot_codex", "build");
    await store.sendChatMessage("@codex Update docs", []);
    assert.equal(store.pendingPermissionBlock?.reason, "scope_too_broad");
    await store.reauthorizeBlockedProjectScopeAndRetry();
    assert.deepEqual(store.projects[0].writeDirs, ["C:\\Dev\\RepoAlpha", "C:\\Dev\\RepoAlpha\\docs"]);
    assert.ok(store.pendingExternalSend, "re-authorized turn reaches external send confirmation");
    store.cancelPendingExternalSend();

    // 2. R-34: Acquire physical lock on Project Alpha (`C:\Dev\RepoAlpha`), then try to write from Project Beta (`C:\Dev\RepoAlpha-Junction\packages\app`)
    const lockAlpha = await nativeBridge.acquireProjectWriteLock(
      "proj_a",
      "req_a",
      "Topic Alpha",
      false,
      {
        projectName: "Project Alpha",
        writePaths: ["C:\\Dev\\RepoAlpha"],
      },
    );
    assert.equal(lockAlpha.acquired, true);

    await store.selectRequirement("req_b");
    // First send triggers one-time external send confirmation; confirming executes with forceLockOverride = true
    const preConfirm = await store.sendChatMessage("@codex Edit app", [], true);
    assert.equal(preConfirm, false);
    assert.ok(store.pendingExternalSend);
    await store.confirmPendingExternalSend();
    // Even with forceLockOverride = true, cross-project overlapping physical directory MUST be blocked!
    assert.equal(
      store.activeMessages.length,
      0,
      "overlapping physical write lock must block before appending or dispatching user message",
    );
    assert.equal(
      store.lockConflictNotice,
      null,
      "cross-project physical overlap must never expose single-project force-takeover bar",
    );
    assert.match(store.toastMessage || "", /Project Alpha/);

    await nativeBridge.releaseProjectWriteLock("proj_a", "req_a", lockAlpha.holder?.lease_id);
  } finally {
    await vite.close();
    if (!hadWindow) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});
