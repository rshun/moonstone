import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia, setActivePinia } from "pinia";

test("SAFE-01 end-to-end store & UI flow: R-35 sanitization, P-08 footprint, R-37 failure safety, P-15/R-36 isolated copy switching, and R-11 sync re-bind guard", async () => {
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });

  try {
    const bridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { setLocale } = await vite.ssrLoadModule("/src/i18n/index.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");
    const { default: App } = await vite.ssrLoadModule("/src/App.vue");
    const { default: SettingsModal } = await vite.ssrLoadModule("/src/components/SettingsModal.vue");

    bridge.resetFallbackMessageStoreForTests();
    bridge.seedMemoryUsageLedgerForTests([
      JSON.stringify({
        schema_version: 1,
        event_id: "evt_fictional_ledger_01",
        ended_at: "2026-12-26T00:00:00Z",
        channel: "subscription",
        provider: "opencode",
        model: "opencode-v1",
        requests: 1,
      }),
    ]);

    const chatId = "grp:g_main:proj:proj_alpha:req:req_design";
    const seededWorkbench = {
      locale: "zh-CN",
      themeMode: "dark",
      externalSendAckBotIds: ["bot_ds_approved_marker_801"],
      localProjectPaths: {
        proj_alpha: {
          workDir: "C:\\Users\\Alice\\SECRET_LOCAL_WORKDIR_802",
          writeDirs: ["C:\\Users\\Alice\\SECRET_LOCAL_WRITEDIR_803"],
        },
      },
      syncConfig: {
        enabled: true,
        syncDir: "C:\\Users\\Alice\\Dropbox\\moonstone",
        deviceId: "dev_primary_secret_804",
        e2eeEnabled: false,
        devRoots: ["C:\\Users\\Alice\\SECRET_DEVROOT_805"],
        watermarks: { "peer_remote.ops.jsonl": 2048 },
      },
      pendingSyncOps: [
        {
          schema: "moonstone.sync_op.v1",
          opId: "op_queued_sync_806",
          deviceId: "dev_primary_secret_804",
          createdAt: "2026-12-26T00:00:00Z",
          op: "delete_message",
          targetId: "m_deleted",
        },
      ],
      chatDraftsByChat: {
        [chatId]: {
          chatId,
          text: "PENDING_UNSENT_DRAFT_807",
          projectFiles: [],
          skillNames: [],
          transientLocalFileNames: ["C:\\Users\\Alice\\SECRET_DRAFT_ATTACHMENT_808.txt"],
          updatedAt: "2026-12-26T00:00:00Z",
        },
      },
      engineProviders: [
        {
          id: "deepseek",
          tab: "api",
          builtin: true,
          provider: "deepseek",
          name: "DeepSeek",
          avatar: "🐋",
          color: "#0ea5e9",
          enabled: true,
          authMode: "stored",
          secretId: "sec_ds_vault_ref_809",
          keyEnv: "DEEPSEEK_ENV_SECRET_810",
          baseUrl: "https://cred_user:cred_pass_811@api.deepseek.com/v1?api_key=sk_query_812",
          directMode: "build",
          cachedModels: ["deepseek-chat"],
        },
      ],
      bots: [
        {
          id: "bot_ds",
          providerId: "deepseek",
          inSidebar: true,
          name: "DeepSeek Chat",
          avatar: "🐋",
          color: "#0ea5e9",
          host: "127.0.0.1",
          port: 18900,
          token: "tok_raw_bot_secret_813",
          enabled: true,
          api: {
            provider: "deepseek",
            keyEnv: "DEEPSEEK_ENV_SECRET_810",
            secretId: "sec_ds_vault_ref_809",
            model: "deepseek-chat",
            handle: "deepseek-chat",
            authMode: "stored",
            baseUrl: "https://cred_user:cred_pass_811@api.deepseek.com/v1?token=sk_query_812",
            directMode: "build",
          },
        },
        {
          id: "bot_codex",
          providerId: "codex",
          inSidebar: true,
          name: "Codex CLI",
          avatar: "💻",
          color: "#10b981",
          host: "127.0.0.1",
          port: 0,
          token: "",
          enabled: true,
          api: {
            provider: "codex",
            keyEnv: "",
            model: "gpt-5.3-codex",
            handle: "codex",
            authMode: "none",
            directMode: "build",
          },
        },
      ],
      group: {
        id: "g_main",
        name: "Architecture Group",
        botIds: ["bot_ds"],
        mode: "mention",
        maxTurns: 4,
      },
      projects: [
        {
          id: "proj_alpha",
          groupId: "g_main",
          name: "Moonstone Core",
          workDir: "C:\\Users\\Alice\\SECRET_LOCAL_WORKDIR_802",
          repoHint: "moonstone",
          background: "Local-first workbench",
          writeDirs: ["C:\\Users\\Alice\\SECRET_LOCAL_WRITEDIR_803"],
          archived: false,
          createdAt: "2026-12-20T00:00:00Z",
          updatedAt: "2026-12-26T00:00:00Z",
        },
      ],
      requirements: [
        {
          id: "req_design",
          projectId: "proj_alpha",
          groupId: "g_main",
          title: "Backup & Restore Spec",
          status: "active",
          chatId,
          createdAt: "2026-12-20T00:00:00Z",
          updatedAt: "2026-12-26T00:00:00Z",
        },
      ],
      projectMemories: [
        {
          id: "mem_allowlist_rule",
          projectId: "proj_alpha",
          category: "decision",
          title: "Explicit backup allowlist",
          content: "Never export raw secretId or local workDir into .mbkp archives.",
          status: "active",
          injectionMode: "on_demand",
          createdAt: "2026-12-25T00:00:00Z",
          updatedAt: "2026-12-26T00:00:00Z",
        },
      ],
      turnAdoptionsByChat: {
        [chatId]: {
          m_u1: {
            turnKey: "m_u1",
            action: "adopt",
            adoptedMessageId: "m_b1",
            adoptedVersionId: "v_final",
            autoExcludedIds: [],
            updatedAt: "2026-12-26T00:05:00Z",
            opId: "adopt_1",
          },
        },
      },
      unreadByChat: {},
      activeTarget: {
        kind: "requirement",
        groupId: "g_main",
        projectId: "proj_alpha",
        requirementId: "req_design",
        chatId,
      },
    };

    await bridge.saveWorkbenchState(seededWorkbench);
    await bridge.persistMessage({
      id: "m_u1",
      chatId,
      senderType: "user",
      senderName: "You",
      text: "Verify backup allowlist",
      attachments: [
        {
          attachment_id: "att_1",
          name: "pixel.png",
          mime: "image/png",
          size: 68,
          is_image: true,
          url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        },
        {
          attachment_id: "att_2",
          name: "secret_ref.txt",
          mime: "text/plain",
          size: 32,
          is_image: false,
          url: "file:///C:/Users/Alice/SECRET_FILE_URL_814.txt",
        },
      ],
      createdAt: "2026-12-26T00:01:00Z",
    });
    await bridge.persistMessage({
      id: "m_b1",
      chatId,
      botId: "bot_ds",
      senderType: "bot",
      senderName: "DeepSeek Chat",
      text: "Adopted reply v2",
      pinned: true,
      triggerMessageId: "m_u1",
      regenerateRecipientId: "SECRET_REGEN_APPROVAL_815",
      activeVersionId: "v_final",
      buildDiffSummary: {
        branch: "dev/v1.2.5",
        repoRoot: "C:\\Users\\Alice\\SECRET_REPOROOT_816",
        workDir: "C:\\Users\\Alice\\SECRET_LOCAL_WORKDIR_802",
        kind: "snapshot_v2",
        files: [],
        totalChars: 0,
        filteredSensitiveCount: 0,
        capturedAt: "2026-12-26T00:02:00Z",
      },
      replyVersions: [
        {
          versionId: "v_draft",
          botId: "bot_ds",
          senderName: "DeepSeek Chat",
          text: "Draft v1",
          createdAt: "2026-12-26T00:01:30Z",
        },
        {
          versionId: "v_final",
          botId: "bot_ds",
          senderName: "DeepSeek Chat",
          text: "Adopted reply v2",
          createdAt: "2026-12-26T00:02:00Z",
        },
      ],
      createdAt: "2026-12-26T00:02:00Z",
    });
    await bridge.persistMessage({
      id: "m_rep",
      chatId,
      kind: "context_divider",
      senderType: "system",
      senderName: "Meeting Report",
      text: "---",
      summary: "### Decisions\n- Isolated restore copies only",
      summaryMode: "meeting_report",
      useAsContextAnchor: true,
      createdAt: "2026-12-26T00:03:00Z",
    });

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useWorkbenchStore();
    await store.bootstrap();

    // 1. P-08: Storage footprint separates physical vs logical without double-counting
    const fp1 = await store.refreshStorageFootprint();
    const fp2 = await store.refreshStorageFootprint();
    assert.deepEqual(fp1.logical, fp2.logical);
    assert.equal(
      fp1.logical.totalLogicalBytes,
      fp1.logical.workbenchConfigBytes +
        fp1.logical.chatMessagesBytes +
        fp1.logical.replyVersionsBytes +
        fp1.logical.attachmentsBytes +
        fp1.logical.gitSummariesBytes +
        fp1.logical.syncJournalBytes,
    );
    assert.equal(
      fp1.physical.totalPhysicalBytes,
      fp1.physical.dbTotalBytes + fp1.physical.usageLedgerBytes + fp1.physical.restoredCopiesBytes,
    );

    // 2. R-37: Disk space exhaustion & mid-write failure leave zero corrupt backups and current data intact
    bridge.setMemoryBackupFaultsForTests({ availableBytes: 512 });
    await assert.rejects(
      () => store.createWorkbenchBackup({ filePath: "low_disk.mbkp" }),
      /Insufficient free disk space/i,
    );
    assert.equal(bridge.getRawMemoryBackupArchiveForTests("low_disk.mbkp"), null);

    bridge.setMemoryBackupFaultsForTests({ failAfterMessages: 1 });
    await assert.rejects(
      () => store.createWorkbenchBackup({ filePath: "mid_fail.mbkp" }),
      /SIMULATED_MID_WRITE_FAILURE/,
    );
    assert.equal(bridge.getRawMemoryBackupArchiveForTests("mid_fail.mbkp"), null);
    bridge.setMemoryBackupFaultsForTests(null);

    // 3. R-35: Clean backup creation & raw archive scan for forbidden markers + non-overwrite guard
    const created = await store.createWorkbenchBackup({
      filePath: "clean_v125.mbkp",
      includeUsageLedger: false,
    });
    assert.ok(created);
    assert.equal(created.manifest.formatVersion, "moonstone.backup.v1");
    assert.equal(created.manifest.backupStatus, "complete");
    assert.equal(created.manifest.includesUsageLedger, false);
    assert.equal(created.manifest.usageLedgerRecordCount, 0);
    assert.ok(created.manifest.scope.included.includes("project_memory"));
    assert.ok(created.manifest.scope.notApplicable.includes("workflows_v1_4"));

    const rawBackupStr = bridge.getRawMemoryBackupArchiveForTests("clean_v125.mbkp");
    assert.ok(rawBackupStr);
    for (const marker of [
      "bot_ds_approved_marker_801",
      "SECRET_LOCAL_WORKDIR_802",
      "SECRET_LOCAL_WRITEDIR_803",
      "dev_primary_secret_804",
      "SECRET_DEVROOT_805",
      "op_queued_sync_806",
      "PENDING_UNSENT_DRAFT_807",
      "SECRET_DRAFT_ATTACHMENT_808",
      "sec_ds_vault_ref_809",
      "DEEPSEEK_ENV_SECRET_810",
      "cred_user:cred_pass_811",
      "sk_query_812",
      "tok_raw_bot_secret_813",
      "SECRET_FILE_URL_814",
      "SECRET_REGEN_APPROVAL_815",
      "SECRET_REPOROOT_816",
      "evt_fictional_ledger_01",
    ]) {
      assert.equal(
        rawBackupStr.includes(marker),
        false,
        `R-35 violation: marker ${marker} leaked into backup archive`,
      );
    }

    // Refuses overwriting existing backup file
    await assert.rejects(
      () => store.createWorkbenchBackup({ filePath: "clean_v125.mbkp" }),
      /already exists/i,
    );

    // Optional usage ledger backup includes records when checked
    const withLedger = await store.createWorkbenchBackup({
      filePath: "with_ledger_v125.mbkp",
      includeUsageLedger: true,
    });
    assert.equal(withLedger.manifest.includesUsageLedger, true);
    assert.equal(withLedger.manifest.usageLedgerRecordCount, 1);

    // 4. R-37: Corrupt checksum & unsupported formatVersion are rejected before restore
    await store.createWorkbenchBackup({ filePath: "tampered_v125.mbkp" });
    bridge.tamperMemoryBackupForTests("tampered_v125.mbkp", (arc) => {
      arc.messages[0].text = "corrupted payload";
      arc.messages[0].payload_json = JSON.stringify({ id: "m_u1", chatId, text: "corrupted" });
    });
    const badInsp = await store.inspectWorkbenchBackup("tampered_v125.mbkp");
    assert.equal(badInsp.canRestore, false);
    assert.equal(badInsp.errorCode, "CHECKSUM_MISMATCH");
    await assert.rejects(() => store.restoreBackupToIsolatedCopy("tampered_v125.mbkp"));

    // 5. Modify primary workspace AFTER backup, inspect diff, and restore to isolated copy
    await bridge.persistMessage({
      id: "m_primary_newer",
      chatId,
      senderType: "user",
      senderName: "You",
      text: "Newer primary message after backup",
      createdAt: "2026-12-26T02:00:00Z",
    });
    await store.loadChatHistory(chatId);
    assert.equal(store.messagesByChat[chatId].length, 4);

    const goodInsp = await store.inspectWorkbenchBackup("clean_v125.mbkp");
    assert.equal(goodInsp.canRestore, true);
    assert.equal(goodInsp.diff.messages.current, 4);
    assert.equal(goodInsp.diff.messages.backup, 3);
    assert.equal(goodInsp.diff.messages.delta, -1);

    const copySummary = await store.restoreBackupToIsolatedCopy("clean_v125.mbkp", "Dec 26 Snapshot");
    assert.equal(store.restoredCopies.length, 1);
    // Primary workspace remains untouched (still 4 messages and bound workDir intact)
    assert.equal(store.messagesByChat[chatId].length, 4);
    assert.equal(store.projects[0].workDir, "C:\\Users\\Alice\\SECRET_LOCAL_WORKDIR_802");

    // 6. P-15 & R-36: Switch into isolated restored copy -> zero approvals, zero writeDirs, sync off, zero active tasks
    const switched = await store.switchWorkspaceCopy(copySummary.copyId);
    assert.equal(switched.isIsolatedCopy, true);
    assert.equal(store.activeWorkspaceCopy?.copyId, copySummary.copyId);
    assert.equal(store.messagesByChat[chatId].length, 3);
    assert.equal(store.projects[0].workDir, "");
    assert.deepEqual(store.projects[0].writeDirs, []);
    const restoredDs = store.bots.find((b) => b.id === "bot_ds");
    const restoredCodex = store.bots.find((b) => b.id === "bot_codex");
    assert.notEqual(restoredDs.api.directMode, "build");
    assert.equal(restoredCodex.api.directMode, "plan");
    assert.notEqual(restoredDs.api.secretId, "sec_ds_vault_ref_809");
    assert.equal(restoredDs.api.baseUrl, "https://api.deepseek.com/v1");
    assert.equal(store.syncConfig.enabled, false);
    assert.equal(store.syncConfig.syncDir, "");
    assert.equal(Object.keys(store.projectLocks).length, 0);
    assert.equal(store.activeProgressList.length, 0);
    assert.equal(Object.keys(store.chatDraftsByChat).length, 0);
    assert.equal(store.turnAdoptionsByChat[chatId].m_u1.adoptedVersionId, "v_final");
    assert.equal(store.projectMemories.length, 1);
    assert.equal(store.projectMemories[0].id, "mem_allowlist_rule");

    // P-08 inside isolated copy: totalPhysicalBytes does NOT double-count restoredCopiesBytes
    const fpInCopy = await store.refreshStorageFootprint();
    assert.equal(fpInCopy.isIsolatedCopy, true);
    assert.equal(
      fpInCopy.physical.totalPhysicalBytes,
      fpInCopy.physical.dbTotalBytes + fpInCopy.physical.usageLedgerBytes,
    );

    // 7. R-11: Re-selecting an existing Cloud Sync folder inside the restored copy blocks silent upload/overwrite
    bridge.setSyncRemoteMockForTests(async () => ({
      ready: true,
      warning: null,
      peerStates: [
        {
          deviceId: "dev_newer_mac",
          payload: JSON.stringify({
            schema: "moonstone.sync_state.v1",
            deviceId: "dev_newer_mac",
            updatedAt: "2026-12-26T05:00:00Z",
            projects: [
              { id: "proj_alpha", name: "Moonstone Core" },
              { id: "proj_newer_remote", name: "Remote Newer Project" },
            ],
            requirements: [
              { id: "req_design", projectId: "proj_alpha", chatId },
              { id: "req_remote_2", projectId: "proj_newer_remote", chatId: "grp:g:proj:p2:req:r2" },
            ],
          }),
        },
      ],
      remoteOps: [],
      remoteOpEntries: [{ watermarkKey: "dev_newer_mac.ops.jsonl", nextOffset: 512, rawLine: "{}" }],
      newWatermarks: {},
      skippedCorruptLines: 0,
    }));

    const appliedBeforeConfirm = await store.configureSync({
      enabled: true,
      syncDir: "C:\\Users\\Alice\\Dropbox\\moonstone",
    });
    assert.equal(appliedBeforeConfirm, false, "R-11 must block silent sync enable on existing sync dir");
    assert.ok(store.pendingSyncRebindConflict);
    assert.equal(store.pendingSyncRebindConflict.isIsolatedCopy, true);
    assert.equal(store.pendingSyncRebindConflict.remoteDeviceCount, 1);
    assert.equal(store.pendingSyncRebindConflict.remoteProjectCount, 2);
    assert.equal(store.pendingSyncRebindConflict.localProjectCount, 1);
    assert.equal(store.syncConfig.enabled, false);
    assert.equal(store.syncConfig.syncDir, "");
    assert.equal(bridge.getSyncMockWritesForTests().length, 0, "zero sync writes allowed before user confirms");

    // SSR render both App banner and SettingsModal sync conflict + backup tab in English (0 Han!) and Chinese
    store.clearActiveTarget();
    for (const locale of ["en", "zh-CN"]) {
      setLocale(locale);
      const appHtml = await renderToString(createSSRApp(App).use(pinia));
      assert.ok(appHtml.includes("isolated-copy-banner"));
      if (locale === "en") {
        const bannerIdx = appHtml.indexOf("isolated-copy-banner");
        const headerIdx = appHtml.indexOf("mf-chat-header", bannerIdx);
        const bannerSlice = appHtml.slice(bannerIdx, headerIdx > bannerIdx ? headerIdx : bannerIdx + 600);
        assert.equal(
          /\p{Script=Han}/u.test(bannerSlice),
          false,
          `English App banner UI must have zero Han, got: ${bannerSlice}`,
        );
        const syncModalHtml = await renderToString(
          createSSRApp(SettingsModal, { open: true, initialTab: "sync" }).use(pinia),
        );
        assert.ok(syncModalHtml.includes("sync-rebind-conflict-box"));
        assert.equal(
          /\p{Script=Han}/u.test(syncModalHtml),
          false,
          `English sync conflict UI must have zero Han: ${syncModalHtml.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );

        const backupModalHtml = await renderToString(
          createSSRApp(SettingsModal, { open: true, initialTab: "backup" }).use(pinia),
        );
        assert.equal(
          /\p{Script=Han}/u.test(backupModalHtml),
          false,
          `English backup UI must have zero Han: ${backupModalHtml.match(/.{0,20}\p{Script=Han}+.{0,20}/gu)}`,
        );
      }
    }

    // Cancel conflict resolution -> restored copy remains 100% unchanged and sync stays off
    store.cancelSyncRebindConflict();
    assert.equal(store.pendingSyncRebindConflict, null);
    assert.equal(store.syncConfig.enabled, false);
    assert.equal(store.syncConfig.syncDir, "");
    assert.equal(store.projects.length, 1);
    assert.equal(bridge.getSyncMockWritesForTests().length, 0);

    // Re-trigger and explicitly confirm -> merges newer remote projects without silent overwrite
    assert.equal(
      await store.configureSync({ enabled: true, syncDir: "C:\\Users\\Alice\\Dropbox\\moonstone" }),
      false,
    );
    assert.equal(await store.confirmSyncRebindConflict(), true);
    assert.equal(store.syncConfig.enabled, true);

    // Switch back to primary workspace -> primary 4 messages and original bound workDir are completely intact!
    const backToPrimary = await store.switchWorkspaceCopy(null);
    assert.equal(backToPrimary.isIsolatedCopy, false);
    assert.equal(store.activeWorkspaceCopy, null);
    assert.equal(store.messagesByChat[chatId].length, 4);
    assert.equal(store.projects[0].workDir, "C:\\Users\\Alice\\SECRET_LOCAL_WORKDIR_802");
  } finally {
    await vite.close();
  }
});
