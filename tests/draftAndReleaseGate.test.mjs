import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { createPinia, setActivePinia } from "pinia";
import {
  mergePersistedAndEmergencyDrafts,
  validateRestoredChatDraft,
} from "../src/services/composerDrafts.ts";
import {
  buildBotSendSnapshot,
  createSharedPreviewMaterials,
  formatBotSnapshotForClipboard,
} from "../src/services/contextPreview.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("UX-11: chat-isolated draft persistence survives chat switch, window close, abrupt crash mirror, and upgrade while pruning missing attachments and never auto-sending", async () => {
  // 1. Pure draft merge & attachment validity check
  const merged = mergePersistedAndEmergencyDrafts({
    persisted: {
      "req:default:p1:r1": {
        chatId: "req:default:p1:r1",
        text: "Older SQLite text",
        projectFiles: [{ relPath: "src/alive.ts", size: 120, isImage: false, isText: true }],
        skillNames: ["audit"],
        transientLocalFileNames: [],
        updatedAt: "2026-12-24T01:00:00.000Z",
      },
      "req:default:p1:deleted_topic": {
        chatId: "req:default:p1:deleted_topic",
        text: "Dead chat draft",
        projectFiles: [],
        skillNames: [],
        transientLocalFileNames: [],
        updatedAt: "2026-12-24T01:05:00.000Z",
      },
    },
    emergency: {
      "req:default:p1:r1": {
        chatId: "req:default:p1:r1",
        text: "Newer pre-crash typed text",
        projectFiles: [
          { relPath: "src/alive.ts", size: 120, isImage: false, isText: true },
          { relPath: "src/deleted.ts", size: 80, isImage: false, isText: true },
        ],
        skillNames: ["audit", "disabled-skill"],
        transientLocalFileNames: ["local-screenshot.png"],
        updatedAt: "2026-12-24T01:02:00.000Z",
      },
    },
    isAliveChatId: (cid) => cid === "req:default:p1:r1",
  });

  assert.equal("req:default:p1:deleted_topic" in merged, false, "dead chat drafts are pruned");
  assert.equal(merged["req:default:p1:r1"].text, "Newer pre-crash typed text");

  const validated = await validateRestoredChatDraft({
    draft: merged["req:default:p1:r1"],
    projectWorkDir: "C:\\Dev\\DemoRepo",
    enabledSkillNames: new Set(["audit"]),
    verifyProjectFile: async (_dir, relPath) => relPath === "src/alive.ts",
  });
  assert.equal(validated.text, "Newer pre-crash typed text");
  assert.deepEqual(
    validated.validProjectFiles.map((f) => f.relPath),
    ["src/alive.ts"],
  );
  assert.deepEqual(validated.skillNames, ["audit"]);
  assert.deepEqual(validated.missingAttachmentNames, [
    "local-screenshot.png",
    "src/deleted.ts",
  ]);

  // 2. End-to-end store persistence across restart + missing attachment toast + zero auto-send
  const storageBacking = new Map();
  const mockLocalStorage = {
    get length() {
      return storageBacking.size;
    },
    key: (i) => Array.from(storageBacking.keys())[i] ?? null,
    getItem: (k) => (storageBacking.has(k) ? storageBacking.get(k) : null),
    setItem: (k, v) => {
      storageBacking.set(String(k), String(v));
    },
    removeItem: (k) => {
      storageBacking.delete(String(k));
    },
    clear: () => {
      storageBacking.clear();
    },
  };
  const hadWindow = "window" in globalThis;
  const prevWindow = globalThis.window;
  const hadLocalStorage = "localStorage" in globalThis;
  const prevLocalStorage = globalThis.localStorage;
  globalThis.localStorage = mockLocalStorage;
  globalThis.window = {
    ...(hadWindow && prevWindow ? prevWindow : {}),
    localStorage: mockLocalStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref?.();
      return timer;
    },
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (fn, ms) => {
      const timer = setInterval(fn, ms);
      timer.unref?.();
      return timer;
    },
    clearInterval: (id) => clearInterval(id),
  };

  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });

  try {
    const nativeBridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts");
    const { ProjectFileMissing } = await vite.ssrLoadModule("/src/i18n/messages.ts");
    const { useWorkbenchStore } = await vite.ssrLoadModule("/src/stores/workbench.ts");

    nativeBridge.resetFallbackMessageStoreForTests({});
    nativeBridge.setNativePreviewMocksForTests({
      projectFiles: {
        "C:\\Dev\\DraftRepo::src/keep.ts": {
          relPath: "src/keep.ts",
          name: "keep.ts",
          size: 42,
          mime: "text/typescript",
          isImage: false,
          textContent: "export const KEEP = true;",
        },
      },
    });

    const chatA = "req:default:proj_d:req_a";
    const chatB = "req:default:proj_d:req_b";

    // Session 1: Save isolated drafts in Chat A and Chat B, then close/restart
    const pinia1 = createPinia();
    setActivePinia(pinia1);
    const store1 = useWorkbenchStore();
    store1.bots = [
      {
        id: "bot_ds",
        name: "DeepSeek",
        avatar: "🐋",
        color: "#0ea5e9",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "ds" },
      },
    ];
    store1.groups = [{ id: "default", name: "Group Chats", botIds: ["bot_ds"] }];
    store1.projects = [
      {
        id: "proj_d",
        groupId: "default",
        name: "DraftRepo",
        icon: "📝",
        workDir: "C:\\Dev\\DraftRepo",
        background: "",
        writeDirs: [],
        archived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    store1.requirements = [
      {
        id: "req_a",
        projectId: "proj_d",
        groupId: "default",
        title: "Topic A",
        icon: "💬",
        status: "active",
        chatId: chatA,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "req_b",
        projectId: "proj_d",
        groupId: "default",
        title: "Topic B",
        icon: "💬",
        status: "active",
        chatId: chatB,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    await store1.selectRequirement("req_a");
    store1.upsertChatDraft(
      chatA,
      {
        chatId: chatA,
        text: "Draft for Topic A only",
        projectFiles: [
          { relPath: "src/keep.ts", size: 42, isImage: false, isText: true },
          { relPath: "src/gone.ts", size: 19, isImage: false, isText: true },
        ],
        skillNames: [],
        transientLocalFileNames: ["temp-upload.log"],
      },
      true,
    );
    store1.upsertChatDraft(
      chatB,
      {
        chatId: chatB,
        text: "Isolated draft for Topic B",
        projectFiles: [],
        skillNames: [],
        transientLocalFileNames: [],
      },
      true,
    );
    // Allow async saveState to complete
    await new Promise((r) => setTimeout(r, 40));

    // Simulate missing project file error for `src/gone.ts` on Session 2 after restart
    const origReadProj = nativeBridge.readProjectFileNative;
    assert.equal(typeof origReadProj, "function");
    nativeBridge.setNativePreviewMocksForTests({
      projectFiles: {
        "C:\\Dev\\DraftRepo::src/keep.ts": {
          relPath: "src/keep.ts",
          name: "keep.ts",
          size: 42,
          mime: "text/typescript",
          isImage: false,
          textContent: "export const KEEP = true;",
        },
        get "C:\\Dev\\DraftRepo::src/gone.ts"() {
          throw new ProjectFileMissing("missing");
        },
      },
    });

    // Session 2: Fresh store bootstrap simulates restart / upgrade
    const pinia2 = createPinia();
    setActivePinia(pinia2);
    const store2 = useWorkbenchStore();
    await store2.bootstrap();

    const restoredA = await store2.restoreValidatedChatDraft(chatA);
    assert.equal(restoredA.text, "Draft for Topic A only");
    assert.deepEqual(
      restoredA.validProjectFiles.map((f) => f.relPath),
      ["src/keep.ts"],
    );
    assert.deepEqual(restoredA.missingAttachmentNames, ["temp-upload.log", "src/gone.ts"]);
    assert.match(store2.toastMessage || "", /temp-upload\.log/);
    assert.equal(store2.activeMessages.length, 0, "restoring a draft must NEVER auto-send");

    const restoredB = await store2.restoreValidatedChatDraft(chatB);
    assert.equal(restoredB.text, "Isolated draft for Topic B");
    assert.deepEqual(restoredB.missingAttachmentNames, []);
  } finally {
    const nativeBridge = await vite.ssrLoadModule("/src/utils/nativeBridge.ts").catch(() => null);
    nativeBridge?.setNativePreviewMocksForTests(null);
    await vite.close();
    if (!hadWindow) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
    if (!hadLocalStorage) {
      delete globalThis.localStorage;
    } else {
      globalThis.localStorage = prevLocalStorage;
    }
  }
});

test("UX-12 & M8 Release Gate: clipboard export strips excluded items, credentials, raw binary Base64, and unknown items without sending; Direct CLI 300s idle timeout baseline remains intact", () => {
  const fakeApiKey = ["sk", "SyntheticTestKeyForRedactionCheck12345"].join("-");
  const fakeBearer = ["Authorization: Bearer ", "SyntheticBearerToken998877"].join("");
  const rawImageBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

  const shared = createSharedPreviewMaterials({
    chatId: "req:default:p_ux12:r_ux12",
    isPrivate: false,
    isTopicChat: true,
    rawUserText: `Check config header ${fakeBearer} and key ${fakeApiKey}`,
    projectBgEnabled: true,
    project: {
      id: "p_ux12",
      groupId: "default",
      name: "UX12Proj",
      workDir: "C:\\Dev\\UX12",
      background: "EXCLUDED_PROJECT_BG_UX12",
      writeDirs: [],
      archived: false,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    shareGroupContext: true,
    peerPolicy: "compact",
    budgetPreset: "standard",
    dispatchMode: "parallel",
    attachments: [
      {
        id: "staged:0:diagram.png",
        source: "staged_file",
        label: "diagram.png",
        mime: "image/png",
        size: 68,
        isImage: true,
        imageInput: { mime: "image/png", dataBase64: rawImageBase64, name: "diagram.png" },
      },
      {
        id: "staged:1:excluded.txt",
        source: "staged_file",
        label: "excluded.txt",
        mime: "text/plain",
        size: 24,
        isImage: false,
        textContent: "EXCLUDED_ATTACHMENT_BODY_UX12",
      },
    ],
    history: [
      {
        id: "m_excl",
        chatId: "req:default:p_ux12:r_ux12",
        senderType: "user",
        senderName: "You",
        text: "EXCLUDED_HISTORY_MSG_UX12",
        excludeFromContext: true,
        createdAt: "2026-12-24T00:00:00.000Z",
      },
    ],
  });

  const snap = buildBotSendSnapshot(
    shared,
    {
      bot: {
        id: "bot_codex",
        name: "Codex",
        avatar: "⚡",
        color: "#10a37f",
        host: "127.0.0.1",
        port: 0,
        token: "",
        enabled: true,
        api: { provider: "codex", keyEnv: "", model: "", handle: "codex", directMode: "plan" },
      },
      chatSystemPrompt: "Review carefully.",
      resolvedModelId: "",
      resolvedModelLabel: "CLI Default",
      shouldEnableMcp: false,
      sequentialOrderIndex: 0,
      precedingSequentialBots: [],
    },
    {
      excludeProjectBg: true,
      excludedAttachmentIds: ["staged:1:excluded.txt"],
    },
  );

  const clip = formatBotSnapshotForClipboard(snap);
  assert.equal(clip.includes("EXCLUDED_PROJECT_BG_UX12"), false, "excluded project bg omitted");
  assert.equal(clip.includes("EXCLUDED_ATTACHMENT_BODY_UX12"), false, "excluded attachment omitted");
  assert.equal(clip.includes("EXCLUDED_HISTORY_MSG_UX12"), false, "excluded history omitted");
  assert.equal(clip.includes(fakeApiKey), false, "API key pattern redacted");
  assert.equal(clip.includes("SyntheticBearerToken998877"), false, "Bearer token redacted");
  assert.equal(clip.includes(rawImageBase64), false, "raw binary/image Base64 omitted");
  assert.equal(clip.includes(snap.unknownItems[0]), false, "unknown external loads omitted");
  assert.equal(clip.includes("[Attachment Meta] diagram.png"), true, "visible image metadata noted");

  // M8 Direct CLI 300s idle timeout baseline guard (PRD Section 1.1 / 5.2 / 11.1 M8):
  // Ordinary Direct CLI `plan` and `build` must retain 300s idle timeout with NO fixed total_timeout cap!
  const apiChatRs = fs.readFileSync(
    path.join(__dirname, "../src-tauri/src/api_chat.rs"),
    "utf8",
  );
  const forDirectIdx = apiChatRs.indexOf("fn for_direct_cli");
  assert.ok(forDirectIdx > 0);
  const forDirectBlock = apiChatRs.slice(forDirectIdx, forDirectIdx + 280);
  assert.match(forDirectBlock, /idle_timeout:\s*std::time::Duration::from_secs\(300\)/);
  assert.match(forDirectBlock, /total_timeout:\s*None/);
});
