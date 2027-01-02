import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BUILTIN_ENGINE_PRESETS,
  CLI_DEFAULT_MODEL_KEY,
  applyRemoteModelsRefresh,
  createCustomCompatibleEngine,
  enableEngineSubModel,
  ensureAndMigrateEngines,
  findBotForEngineModel,
  isSharedSecretReferenced,
  listCandidateModelKeysForEngine,
  listOwnedPrivateProjects,
  replaceEngineSubModel,
} from "../src/services/engines.ts";
import {
  buildBotSendSnapshot,
  buildDirectHostPromptPreview,
  createSharedPreviewMaterials,
} from "../src/services/contextPreview.ts";
import { I18N_DICTIONARIES } from "../src/i18n/core.ts";
import { messages } from "../src/i18n/messages.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("v1.2.4 ensureAndMigrateEngines: losslessly migrates legacy CLI & API bots, preserves stable bot.id/handle/secretId, and strips retired local agent-bots", () => {
  const legacyBots = [
    {
      id: "bot_agy_legacy",
      name: "Antigravity",
      avatar: "🚀",
      color: "#3b82f6",
      host: "127.0.0.1",
      port: 18791,
      token: "",
      enabled: true,
      api: {
        provider: "antigravity",
        keyEnv: "",
        model: "gemini-2.5-pro",
        handle: "agy-pro",
        directMode: "plan",
      },
    },
    {
      id: "bot_ds_legacy",
      name: "DeepSeek Reasoner",
      avatar: "🐋",
      color: "#0ea5e9",
      host: "127.0.0.1",
      port: 18791,
      token: "",
      enabled: true,
      api: {
        provider: "deepseek",
        authMode: "stored",
        secretId: "sec_ds_existing",
        keyEnv: "DEEPSEEK_API_KEY",
        baseUrl: "https://api.deepseek.com",
        model: "deepseek-reasoner",
        handle: "ds-r1",
      },
    },
    {
      id: "bot_custom_compat",
      name: "SiliconFlow Qwen",
      avatar: "🌐",
      color: "#14b8a6",
      host: "127.0.0.1",
      port: 18791,
      token: "",
      enabled: true,
      api: {
        provider: "compatible",
        authMode: "stored",
        secretId: "sec_sf_1",
        keyEnv: "",
        baseUrl: "https://api.siliconflow.cn/v1",
        model: "Qwen/Qwen3-235B",
        handle: "sf-qwen",
      },
    },
    {
      id: "bot_retired_agent",
      name: "Old Local AgentBot",
      avatar: "🤖",
      color: "#64748b",
      host: "127.0.0.1",
      port: 18801,
      token: "your_token_here",
      enabled: true,
      managedId: "inst_1",
    },
  ];

  const migrated = ensureAndMigrateEngines(undefined, legacyBots);

  assert.equal(migrated.migrated, true);
  assert.deepEqual(migrated.droppedLegacyAgentBotIds, ["bot_retired_agent"]);
  // 14 built-in presets + 1 custom compatible endpoint (SiliconFlow)
  assert.equal(migrated.engines.length, BUILTIN_ENGINE_PRESETS.length + 1);
  // Retired local agent-bot without `api` is stripped cleanly
  assert.equal(migrated.bots.some((b) => b.id === "bot_retired_agent"), false);
  assert.equal(migrated.bots.length, 3);

  const agyBot = migrated.bots.find((b) => b.id === "bot_agy_legacy");
  assert.ok(agyBot);
  assert.equal(agyBot.providerId, "antigravity");
  assert.equal(agyBot.inSidebar, true);
  assert.equal(agyBot.api?.handle, "agy-pro");

  const dsEngine = migrated.engines.find((e) => e.id === "deepseek");
  const dsBot = migrated.bots.find((b) => b.id === "bot_ds_legacy");
  assert.ok(dsEngine && dsBot);
  assert.equal(dsEngine.secretId, "sec_ds_existing", "existing stored secretId must be preserved on engine");
  assert.equal(dsBot.providerId, "deepseek");
  assert.equal(dsBot.api?.secretId, "sec_ds_existing");

  const customEngine = migrated.engines.find((e) => !e.builtin);
  const customBot = migrated.bots.find((b) => b.id === "bot_custom_compat");
  assert.ok(customEngine && customBot);
  assert.equal(customEngine.tab, "api");
  assert.equal(customBot.providerId, customEngine.id);
});

test("v1.2.4 multi-submodel granularity: Antigravity (Carbon + Neon) and DeepSeek (chat + reasoner) enable independently, share provider secretId safely, and join groups concurrently", () => {
  const base = ensureAndMigrateEngines(undefined, []);
  const agyEngine = base.engines.find((e) => e.id === "antigravity");
  const dsEngine = base.engines.find((e) => e.id === "deepseek");
  assert.ok(agyEngine && dsEngine);

  let bots = [...base.bots];

  // Enable two distinct models under Antigravity CLI
  const rCarbon = enableEngineSubModel(agyEngine, "carbon", bots, { inSidebar: true });
  bots = rCarbon.bots;
  const rNeon = enableEngineSubModel(rCarbon.engine, "neon", bots, { inSidebar: true });
  bots = rNeon.bots;

  assert.notEqual(rCarbon.entry.id, rNeon.entry.id);
  assert.notEqual(rCarbon.entry.api?.handle, rNeon.entry.api?.handle);
  assert.equal(rCarbon.entry.api?.model, "carbon");
  assert.equal(rNeon.entry.api?.model, "neon");
  assert.equal(rCarbon.entry.inSidebar, true);
  assert.equal(rNeon.entry.inSidebar, true);

  // Enable two distinct models under DeepSeek API sharing one API key secretId
  const rDsChat = enableEngineSubModel(dsEngine, "deepseek-chat", bots);
  bots = rDsChat.bots;
  const rDsReasoner = enableEngineSubModel(rDsChat.engine, "deepseek-reasoner", bots);
  bots = rDsReasoner.bots;

  assert.equal(rDsChat.entry.api?.secretId, dsEngine.secretId);
  assert.equal(rDsReasoner.entry.api?.secretId, dsEngine.secretId);

  // Shared credential guard: deleting `rDsChat` must NOT allow deleting `dsEngine.secretId`
  const remainingAfterDeletingChat = bots.filter((b) => b.id !== rDsChat.entry.id);
  assert.equal(
    isSharedSecretReferenced(dsEngine.secretId, base.engines, remainingAfterDeletingChat),
    true,
    "shared provider secretId must remain protected while referenced by sibling models or EngineProviderConfig",
  );

  // Only when neither any bot nor any EngineProviderConfig references a secretId can it be deleted
  const customEng = createCustomCompatibleEngine();
  assert.equal(
    isSharedSecretReferenced(customEng.secretId, base.engines, remainingAfterDeletingChat),
    false,
  );
});

test("v1.2.4 model deprecation lifecycle: remoteMissing non-destructive flagging, private project orphan guard, and in-place replaceEngineSubModel preserving dm:<bot.id> & group slots", () => {
  const base = ensureAndMigrateEngines(undefined, []);
  const claudeEngine = base.engines.find((e) => e.id === "anthropic");
  assert.ok(claudeEngine);

  const enabledOld = enableEngineSubModel(claudeEngine, "claude-3-5-sonnet-20241022", [], { inSidebar: true });
  const stableBotId = enabledOld.entry.id;
  const stableHandle = enabledOld.entry.api?.handle;
  let bots = enabledOld.bots;

  // Bind a private DM project (`dm:<bot.id>`) and a group membership to this model
  const projects = [
    {
      id: "proj_dm_1",
      groupId: `dm:${stableBotId}`,
      name: "Core Architecture Notes",
      icon: "📐",
      workDir: "",
      background: "",
      writeDirs: [],
      archived: false,
      createdAt: "2026-12-26T00:00:00Z",
    },
  ];
  const groupBotIds = [stableBotId];

  // 1. Provider removes `claude-3-5-sonnet-20241022` from `/v1/models` response
  const refreshed = applyRemoteModelsRefresh(
    enabledOld.engine,
    ["claude-sonnet-4-6", "claude-opus-4-6"],
    bots,
  );
  bots = refreshed.bots;
  assert.deepEqual(refreshed.missingModelIds, ["claude-3-5-sonnet-20241022"]);
  const flaggedBot = bots.find((b) => b.id === stableBotId);
  assert.ok(flaggedBot, "deprecated enabled model must never be auto-deleted on refresh");
  assert.equal(flaggedBot.remoteMissing, true);
  assert.ok(
    listCandidateModelKeysForEngine(refreshed.engine, bots).includes("claude-3-5-sonnet-20241022"),
    "enabled missing model remains visible in checklist for replacement",
  );

  // 2. Private project ownership check prevents accidental deletion/orphanage
  const owned = listOwnedPrivateProjects(stableBotId, projects);
  assert.equal(owned.length, 1);
  assert.equal(owned[0].id, "proj_dm_1");

  // 3. In-place replacement (`replaceEngineSubModel`) switches to `claude-sonnet-4-6` while keeping `bot.id` & `handle`
  const replacedBots = replaceEngineSubModel(
    refreshed.engine,
    stableBotId,
    "claude-sonnet-4-6",
    bots,
  );
  const replacedBot = replacedBots.find((b) => b.id === stableBotId);
  assert.ok(replacedBot);
  assert.equal(replacedBot.id, stableBotId, "bot.id must stay identical so dm:<bot.id> projects stay intact");
  assert.equal(replacedBot.api?.handle, stableHandle, "handle stays stable for @mentions");
  assert.equal(replacedBot.api?.model, "claude-sonnet-4-6");
  assert.equal(replacedBot.remoteMissing, false, "remoteMissing badge clears after replacement");
  assert.equal(projects[0].groupId, `dm:${replacedBot.id}`);
  assert.deepEqual(groupBotIds, [replacedBot.id]);
  assert.equal(
    findBotForEngineModel(refreshed.engine.id, refreshed.engine.provider, CLI_DEFAULT_MODEL_KEY, replacedBots),
    undefined,
  );
});

test("v1.2.4 Direct CLI headless MCP bug fix: excludes autoIndexSkills (e.g. rag-check-first) for Direct CLIs while keeping manual activeSkills and HTTP API skill index", () => {
  const shared = createSharedPreviewMaterials({
    chatId: "req:default:proj_1:req_1",
    isPrivate: false,
    isTopicChat: true,
    rawUserText: "Explain the state persistence layer",
    projectBgEnabled: false,
    shareGroupContext: false,
    peerPolicy: "compact",
    budgetPreset: "standard",
    dispatchMode: "parallel",
    autoIndexSkills: [
      {
        name: "auto-indexed-rag-probe",
        description: "AUTO_INDEX_SKILL_ONLY_MARKER_99: call search_knowledge before answering",
      },
    ],
    activeSkills: [
      {
        name: "manual-review-guide",
        scope: "global",
        content: "EXPLICIT_ACTIVE_SKILL_CONTENT_MARKER",
      },
    ],
    history: [],
  });

  // 1. Direct CLI target (Antigravity / Codex / OpenCode / Grok): must NOT receive `autoIndexSkills`, MUST keep `activeSkills`
  const agySnap = buildBotSendSnapshot(shared, {
    bot: {
      id: "b_agy_carbon",
      name: "Antigravity · Carbon",
      avatar: "🚀",
      color: "#3b82f6",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: { provider: "antigravity", keyEnv: "", model: "carbon", handle: "agy-carbon", directMode: "plan" },
    },
    chatSystemPrompt: "",
    resolvedModelId: "carbon",
    resolvedModelLabel: "carbon",
    shouldEnableMcp: false,
    sequentialOrderIndex: 0,
    precedingSequentialBots: [],
  });
  const agyStdin = agySnap.directHostPreview.getStdinPayload();
  assert.equal(
    agyStdin.includes("AUTO_INDEX_SKILL_ONLY_MARKER_99"),
    false,
    "Direct CLI must not receive autoInjectSkillIndex that triggers unapprovable headless MCP tool calls",
  );
  assert.equal(
    agyStdin.includes("EXPLICIT_ACTIVE_SKILL_CONTENT_MARKER"),
    true,
    "Explicitly mounted activeSkills must still be delivered to Direct CLIs",
  );

  // 2. HTTP API target (DeepSeek): MUST continue receiving `autoIndexSkills` + `activeSkills`
  const dsSnap = buildBotSendSnapshot(shared, {
    bot: {
      id: "b_ds_chat",
      name: "DeepSeek · deepseek-chat",
      avatar: "🐋",
      color: "#0ea5e9",
      host: "127.0.0.1",
      port: 0,
      token: "",
      enabled: true,
      api: { provider: "deepseek", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat", handle: "ds-chat" },
    },
    chatSystemPrompt: "",
    resolvedModelId: "deepseek-chat",
    resolvedModelLabel: "deepseek-chat",
    shouldEnableMcp: false,
    sequentialOrderIndex: 0,
    precedingSequentialBots: [],
  });
  const dsSystem = dsSnap.turns.find((t) => t.role === "system")?.content || "";
  assert.equal(dsSystem.includes("AUTO_INDEX_SKILL_ONLY_MARKER_99"), true);
  assert.equal(dsSystem.includes("EXPLICIT_ACTIVE_SKILL_CONTENT_MARKER"), true);

  // 3. Direct CLI read-only Plan & accept-edits Build host guard parity between TS preview and Rust `direct.rs`
  const planPreview = buildDirectHostPromptPreview({
    provider: "codex",
    directMode: "plan",
    turns: [{ role: "user", content: "Check architecture" }],
    boundWorkDir: "C:\\Dev\\mayflower",
  });
  assert.ok(planPreview.stdinPayload.includes("rag-mcp__*"));
  assert.ok(planPreview.stdinPayload.includes("SKILL.md"));
  assert.ok(planPreview.stdinPayload.includes("Bash"));

  const agyBuildPreview = buildDirectHostPromptPreview({
    provider: "antigravity",
    directMode: "build",
    turns: [{ role: "user", content: "Apply minimal fix" }],
    boundWorkDir: "C:\\Dev\\mayflower",
    readonlyGitHeadSummary: "[Host Git Summary: branch = dev/v1.3.0]\n",
  });
  assert.ok(agyBuildPreview.stdinPayload.includes("Bash"));
  assert.ok(agyBuildPreview.stdinPayload.includes("accept-edits"));
  assert.ok(agyBuildPreview.stdinPayload.includes("dev/v1.3.0"));
  assert.ok(agyBuildPreview.stdinPayload.includes(".git/HEAD"));
  assert.ok(agyBuildPreview.stdinPayload.includes("AGENTS.md"));
  assert.ok(agyBuildPreview.stdinPayload.includes("~/.gemini"));

  const codexBuildPreview = buildDirectHostPromptPreview({
    provider: "codex",
    directMode: "build",
    turns: [{ role: "user", content: "Apply minimal fix" }],
    boundWorkDir: "C:\\Dev\\mayflower",
    readonlyGitHeadSummary: "[Host Git Summary: not a Git repo]\n",
  });
  assert.ok(codexBuildPreview.stdinPayload.includes(".git/HEAD"));
  assert.ok(codexBuildPreview.stdinPayload.includes("AGENTS.md"));

  const directRustSrc = fs.readFileSync(
    path.join(__dirname, "../src-tauri/src/direct.rs"),
    "utf8",
  );
  assert.ok(directRustSrc.includes("rag-mcp__*"));
  assert.ok(directRustSrc.includes("SKILL.md"));
  assert.ok(directRustSrc.includes("Bash"));
  assert.ok(directRustSrc.includes("accept-edits"));
  assert.ok(directRustSrc.includes("if bound_work_dir.is_some()"));
});

test("Composer stop and send buttons use flat styles without 3D gradients, bevel shadows, or vertical bounce", () => {
  const cssSrc = fs.readFileSync(path.join(__dirname, "../src/styles/main.css"), "utf8");
  const sendBlock = cssSrc.match(/\.mf-send-btn\s*\{[\s\S]*?\}/)?.[0] || "";
  const stopBlock = cssSrc.match(/\.mf-send-btn\.stop\s*\{[\s\S]*?\}/)?.[0] || "";
  const hoverBlock = cssSrc.match(/\.mf-send-btn:hover:not\(:disabled\)\s*\{[\s\S]*?\}/)?.[0] || "";

  assert.ok(sendBlock.includes("background: var(--accent)"), "send button must use flat accent color");
  assert.ok(sendBlock.includes("box-shadow: none"), "send button must have no 3D box-shadow");
  assert.equal(sendBlock.includes("--accent-grad"), false, "send button must not use vertical gradient");
  assert.equal(sendBlock.includes("--shadow-btn-primary"), false);
  assert.equal(hoverBlock.includes("translateY"), false, "flat send button must not translateY on hover");

  assert.ok(stopBlock.includes("box-shadow: none"), "stop button must have no 3D bevel/shadow");
  assert.equal(stopBlock.includes("linear-gradient"), false, "stop button must not use 3D gradient");
  assert.equal(stopBlock.includes("#a82529"), false, "stop button must not render a 3D bottom lip");
});

test("v1.2.5 UI cleanup guards: API Base URL two-column grid, welcome card removes Add Bot, and Composer slash palette keeps only local workbench commands", () => {
  const cssSrc = fs.readFileSync(path.join(__dirname, "../src/styles/main.css"), "utf8");
  const gridBlock = cssSrc.match(/\.mf-field-grid\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.ok(gridBlock.includes("minmax(0, 1fr)"));
  assert.equal(gridBlock.includes("90px"), false);

  const msgListSrc = fs.readFileSync(
    path.join(__dirname, "../src/components/MessageList.vue"),
    "utf8",
  );
  assert.equal(msgListSrc.includes('t("app.addBot")'), false);

  const composerSrc = fs.readFileSync(
    path.join(__dirname, "../src/components/Composer.vue"),
    "utf8",
  );
  const slashBlock = composerSrc.match(/const SLASH_COMMANDS[\s\S]*?\];/)?.[0] || "";
  for (const supported of ['"new"', '"report"', '"compact"', '"git"', '"stop"']) {
    assert.ok(slashBlock.includes(supported), `expected ${supported} in SLASH_COMMANDS`);
  }
  for (const retired of ['"status"', '"bg"', '"task"', '"shell"', '"memory"', '"sessions"', '"audit"']) {
    assert.equal(slashBlock.includes(retired), false, `retired agent-bot command ${retired} must be removed`);
  }

  // Zero user-facing "Bot" / "Bots" / "agent-bot" labels in UI dictionaries & window titles
  assert.equal(I18N_DICTIONARIES["zh-CN"]["sidebar.privateChats"], "私聊");
  assert.equal(I18N_DICTIONARIES["zh-CN"]["app.title"], "Moonstone — 多 AI 桌面工作台");
  assert.equal(I18N_DICTIONARIES.en["app.title"], "Moonstone — Multi-AI Desktop Workbench");

  for (const [key, val] of Object.entries(I18N_DICTIONARIES["zh-CN"])) {
    const stripped = val.replace(/\{bot\}/g, "");
    assert.equal(/Bot|agent-bot/i.test(stripped.replace(/bot\.log/g, "")), false, `zh-CN ${key}: ${val}`);
  }
  for (const [key, val] of Object.entries(I18N_DICTIONARIES.en)) {
    const stripped = val.replace(/\{bot\}/g, "").replace(/bot\.log/g, "");
    assert.equal(/\bbots?\b|agent-bot/i.test(stripped), false, `en ${key}: ${val}`);
  }
  for (const [key, [enVal, zhVal]] of Object.entries(messages)) {
    assert.equal(/\bbots?\b|agent-bot/i.test(enVal), false, `messages.en ${key}: ${enVal}`);
    assert.equal(/Bot|agent-bot/i.test(zhVal), false, `messages.zh ${key}: ${zhVal}`);
  }

  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const tauriConf = fs.readFileSync(path.join(__dirname, "../src-tauri/tauri.conf.json"), "utf8");
  assert.equal(/Bot/.test(indexHtml), false);
  assert.equal(/Bot/.test(tauriConf), false);
});
