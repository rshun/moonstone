import test from "node:test";
import assert from "node:assert/strict";
import { displayGroupName } from "../src/i18n/core.ts";
import {
  apiProfileError,
  apiTurns,
  buildAttachmentTextBlock,
  buildSkillSystemSection,
  clampMessageFontSize,
  clampUiZoom,
  clampUiZoomPercent,
  computeAutoZoom,
  dedupeAttachmentBlocksInTurns,
  directEngines,
  displayBotModeLabel,
  displayBotModelLabel,
  effectiveAuthMode,
  extractAtFileMentions,
  filterChatMessagesByBots,
  formatDurationMs,
  formatUsageSummary,
  isDirect,
  isDirectModelDefault,
  isMeetingReportMessage,
  isSupportedImageFile,
  isSupportedTextFile,
  isUsableCardTintHex,
  mentionsApi,
  parseHexRgb,
  resolveEffectiveBotModel,
  resolveEffectiveReasoningEffort,
  resolveGroupBotColors,
  resolveMessageBotColor,
  resolveOrderedTargetBots,
  splitAttachmentTextBlocks,
  stripAttachmentTextBlocks,
  SYSTEM_PROMPT_PRESETS,
  validateBaseUrl,
  validateDirectModel,
} from "../src/services/apiChat.ts";

test("four local CLIs use native login, distinct group handles and safe optional models", () => {
  assert.deepEqual(Object.keys(directEngines).sort(), ["antigravity", "codex", "grok", "opencode"]);
  for (const provider of Object.keys(directEngines)) {
    const handle = provider + "-cli";
    assert.equal(isDirect(provider), true);
    assert.equal(displayBotModeLabel({ provider, keyEnv: "", model: "", handle }), "直连");
    assert.equal(isDirectModelDefault(""), true);
    assert.equal(isDirectModelDefault("CLI 默认模型"), true);
    assert.equal(displayBotModelLabel({ provider, keyEnv: "", model: "", handle }), "CLI 默认模型");
    assert.equal(apiProfileError({ provider, keyEnv: "", model: "", handle }), "");
    assert.equal(apiProfileError({ provider, keyEnv: "", model: "CLI 默认模型", handle }), "");
    assert.equal(apiProfileError({ provider, keyEnv: "", model: "gpt-5", handle }), "");
    assert.ok(validateDirectModel("--dangerous"));
    assert.ok(validateDirectModel("bad model"));
    assert.equal(mentionsApi("@" + handle + " hello", handle), true);
    assert.equal(mentionsApi("@" + provider + " hello", handle), false);
    assert.equal(mentionsApi("@" + handle + " hello", provider), false);
  }
  assert.equal(isDirect("constructor"), false);
  assert.equal(isDirect("compatible"), false);
});

test("only explicit handles trigger an API Bot", () => {
  for (const text of ["@Alpha 你好", "邀请 @alpha，@beta", "@beta @alpha"]) {
    assert.equal(mentionsApi(text, "alpha"), true);
  }
  for (const text of ["user@alpha.com", "@alpha.team", "@alpha2", "@alpha-test", "没有点名"]) {
    assert.equal(mentionsApi(text, "alpha"), false);
  }
});

test("scope history to the recipient, divider, system prompt, project background, and images", () => {
  const messages = [
    { chatId: "g", senderType: "user", text: "before divider", apiRecipients: ["a"] },
    { chatId: "g", senderType: "system", kind: "context_divider", text: "reset" },
    { chatId: "g", senderType: "user", text: "ordinary" },
    { chatId: "dm", senderType: "user", text: "private", apiRecipients: ["a"] },
    { chatId: "g", senderType: "user", text: "first", apiRecipients: ["a", "b"] },
    { chatId: "g", senderType: "bot", botId: "b", text: "other" },
    { chatId: "g", senderType: "bot", botId: "a", text: "answer" },
    { chatId: "g", senderType: "user", text: "next", apiRecipients: ["a"], replyTo: { excerpt: "quote" } },
  ];
  const img = { mime: "image/png", dataBase64: "T0s=", name: "shot.png" };
  assert.deepEqual(
    apiTurns(messages, "a", "g", {
      systemPrompt: "请简短回答",
      projectBackground: "Tauri + Vue 项目",
      latestImages: [img],
    }),
    [
      { role: "system", content: "请简短回答\n\n当前项目背景说明：\nTauri + Vue 项目" },
      { role: "user", content: "first" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "引用：\nquote\n\nnext", images: [img] },
    ],
  );
});

test("custom endpoints require a named variable in env mode and cannot reuse DeepSeek preset", () => {
  const profile = { provider: "compatible", authMode: "env", keyEnv: "MY_AI_API_KEY", handle: "bot", model: "example" };
  assert.equal(apiProfileError(profile), "");
  assert.equal(displayBotModeLabel(profile), "API");
  for (const keyEnv of ["not-a-variable", "DEEPSEEK_API_KEY", ""]) {
    assert.ok(apiProfileError({ ...profile, keyEnv }));
  }
});

test("stored secret mode validates secret state, Base URL, and distinguishes API from direct", () => {
  const storedCompat = {
    provider: "compatible",
    authMode: "stored",
    secretId: "sec_demo_1",
    keyEnv: "",
    baseUrl: "https://api.example.com/v1",
    handle: "custom",
    model: "demo-1",
  };
  assert.equal(effectiveAuthMode(storedCompat), "stored");
  assert.equal(displayBotModeLabel(storedCompat), "API");
  assert.equal(apiProfileError(storedCompat, { hasSavedSecret: true, pendingSecret: "" }), "");
  assert.equal(apiProfileError(storedCompat, { hasSavedSecret: false, pendingSecret: "sk-test-123" }), "");
  assert.ok(apiProfileError(storedCompat, { hasSavedSecret: false, pendingSecret: "" }));
  assert.ok(apiProfileError(storedCompat, { hasSavedSecret: false, pendingSecret: 'bad"key' }));

  assert.equal(validateBaseUrl("http://127.0.0.1:8080/v1"), "");
  assert.equal(validateBaseUrl("https://api.example.com/v1"), "");
  for (const badUrl of [
    "",
    "http://api.example.com/v1",
    "https://user@api.example.com/v1",
    "https://api.example.com/v1?a=1",
    "https://api.example.com/v1#frag",
  ]) {
    assert.ok(validateBaseUrl(badUrl), `should reject ${badUrl}`);
  }
});

test("attachment filters, presets, and usage/duration formatting work cleanly", () => {
  assert.ok(SYSTEM_PROMPT_PRESETS.length >= 4);
  assert.equal(isSupportedImageFile("image/png"), true);
  assert.equal(isSupportedImageFile("application/pdf"), false);
  assert.equal(isSupportedTextFile("app.log", ""), true);
  assert.equal(isSupportedTextFile("main.rs", ""), true);
  assert.equal(isSupportedTextFile("archive.zip", "application/zip"), false);
  assert.ok(buildAttachmentTextBlock("err`1.log", "boom").includes("err_1.log"));
  assert.equal(formatDurationMs(350), "350ms");
  assert.equal(formatDurationMs(2450), "2.5s");
  assert.equal(
    formatUsageSummary({ inputTokens: 100, outputTokens: 50, totalTokens: 150 }, 2450, "deepseek-chat"),
    "deepseek-chat · 2.5s · 输入 100 / 输出 50 tokens",
  );
});

test("ui zoom helper scales up on maximized or wide screens and clamps manual bounds", () => {
  assert.equal(computeAutoZoom({ maximized: false, logicalWidth: 1280 }), 1.0);
  assert.equal(computeAutoZoom({ maximized: true, logicalWidth: 1440 }), 1.1);
  assert.equal(computeAutoZoom({ maximized: true, logicalWidth: 1920 }), 1.18);
  assert.equal(computeAutoZoom({ maximized: true, logicalWidth: 2560 }), 1.25);
  assert.equal(clampUiZoom(0.5), 0.85);
  assert.equal(clampUiZoom(2.0), 1.5);
  assert.equal(clampUiZoom(1.1500001), 1.15);
});

test("extractAtFileMentions ignores bot handles and emails while keeping nested/CJK file paths", () => {
  const mentions = extractAtFileMentions(
    "请看 @deepseek 和 @src/App.vue 以及 @docs/说明文档.md，忽略 user@example.com，再看一次 @src/App.vue",
    ["deepseek", "codex-cli"],
  );
  assert.deepEqual(mentions, ["src/App.vue", "docs/说明文档.md"]);
});

test("dynamic backtick fencing and cross-turn/same-turn document deduplication", () => {
  const mdBlock = buildAttachmentTextBlock("docs/spec.md", "正文\n```ts\nconst x = 1;\n```\n结尾");
  assert.ok(mdBlock.includes("````\n正文"));

  const blockA1 = buildAttachmentTextBlock("README.md", "old content");
  const blockB1 = buildAttachmentTextBlock("src/main.ts", "console.log(1)");
  const blockA2 = buildAttachmentTextBlock("README.md", "new content");
  const blockOldBeforeDivider = buildAttachmentTextBlock("CHANGELOG.md", "v0.1");

  const messages = [
    { chatId: "c1", senderType: "user", text: `旧阶段\n\n${blockOldBeforeDivider}`, apiRecipients: ["bot1"] },
    { chatId: "c1", senderType: "system", kind: "context_divider", text: "reset" },
    { chatId: "c1", senderType: "user", text: `第一轮\n\n${blockA1}\n\n${blockB1}`, apiRecipients: ["bot1"] },
    { chatId: "c1", senderType: "bot", botId: "bot1", text: "收到第一轮" },
    { chatId: "c1", senderType: "user", text: `第二轮\n\n${blockA2}\n\n${blockA2}`, apiRecipients: ["bot1"] },
  ];

  const turns = apiTurns(messages, "bot1", "c1");
  assert.equal(turns.length, 3);
  assert.ok(!turns[0].content.includes("old content"));
  assert.ok(turns[0].content.includes("重复文档 `README.md` 已去重"));
  assert.ok(turns[0].content.includes("console.log(1)"));
  assert.equal((turns[2].content.match(/new content/g) || []).length, 1);
  assert.equal((turns[2].content.match(/重复文档 `README\.md` 已去重/g) || []).length, 1);

  const rawDeduped = dedupeAttachmentBlocksInTurns([
    { role: "user", content: `${mdBlock}\n\n${mdBlock}` },
  ]);
  assert.equal((rawDeduped[0].content.match(/const x = 1;/g) || []).length, 1);
  assert.ok(rawDeduped[0].content.includes("重复文档 `docs/spec.md` 已去重"));
});

test("splitAttachmentTextBlocks collapses long embedded docs to preview lines and stripAttachmentTextBlocks cleans composer prefill", () => {
  const tenLines = Array.from({ length: 10 }, (_, idx) => `line-${idx + 1}`).join("\n");
  const docLong = buildAttachmentTextBlock("report.md", tenLines);
  const docShort = buildAttachmentTextBlock("short.txt", "a\nb\nc");
  const full = `请分析：\n\n${docLong}\n\n顺便看下：\n\n${docShort}`;

  const segments = splitAttachmentTextBlocks(full, 6);
  assert.equal(segments.length, 4);
  assert.equal(segments[0].kind, "text");
  assert.equal(segments[0].content.trim(), "请分析：");

  assert.equal(segments[1].kind, "attachment");
  if (segments[1].kind === "attachment") {
    assert.equal(segments[1].name, "report.md");
    assert.equal(segments[1].totalLines, 10);
    assert.equal(segments[1].hiddenLines, 4);
    assert.equal(segments[1].truncated, true);
    assert.equal(segments[1].preview, "line-1\nline-2\nline-3\nline-4\nline-5\nline-6");
    assert.equal(segments[1].content, tenLines);
  }

  assert.equal(segments[3].kind, "attachment");
  if (segments[3].kind === "attachment") {
    assert.equal(segments[3].name, "short.txt");
    assert.equal(segments[3].truncated, false);
    assert.equal(segments[3].hiddenLines, 0);
  }

  assert.equal(stripAttachmentTextBlocks(full), "请分析：\n\n顺便看下：");

  const nestedFence = buildAttachmentTextBlock("docs/code.md", "head\n```ts\nconst a = 1;\n```\ntail\n6\n7\n8");
  const nestedSegs = splitAttachmentTextBlocks(nestedFence, 3);
  assert.equal(nestedSegs.length, 1);
  assert.equal(nestedSegs[0].kind, "attachment");
  if (nestedSegs[0].kind === "attachment") {
    assert.equal(nestedSegs[0].truncated, true);
    assert.equal(nestedSegs[0].totalLines, 8);
    assert.equal(nestedSegs[0].hiddenLines, 5);
  }
});

test("shareGroupContext shares docs and peer Bot replies without consecutive user turns, and resolves full reply quotes", () => {
  const reportBlock = buildAttachmentTextBlock("美国站FBM选品方向报告_20261211.md", "FBM 报告全文：毛利率 35%，大件物流注意。");
  const history = [
    {
      id: "m1",
      chatId: "grp1",
      senderType: "user",
      text: `@opencode-cli @美国站FBM选品方向报告_20261211.md 请进行可行性分析\n\n${reportBlock}`,
      apiRecipients: ["opencode"],
    },
    {
      id: "m2",
      chatId: "grp1",
      senderType: "bot",
      botId: "opencode",
      senderName: "OpenCode",
      text: "OpenCode 分析结果：优点是垂直类目清晰，缺点是退货率估算偏低。",
    },
    {
      id: "m3",
      chatId: "grp1",
      senderType: "user",
      text: "@deepseek 请阅读这个文档及OpenCode的回复，看看是否有问题？",
      apiRecipients: ["deepseek"],
    },
  ];

  // 1) Shared context ON without re-referencing doc: DeepSeek sees both doc & OpenCode reply, merged into 1 user turn
  const sharedWithoutReref = apiTurns(history, "deepseek", "grp1", { shareGroupContext: true });
  assert.equal(sharedWithoutReref.length, 1);
  assert.equal(sharedWithoutReref[0].role, "user");
  assert.ok(sharedWithoutReref[0].content.includes("FBM 报告全文：毛利率 35%"));
  assert.ok(sharedWithoutReref[0].content.includes("[群聊记录 · OpenCode 的回复]"));
  assert.ok(sharedWithoutReref[0].content.includes("缺点是退货率估算偏低"));
  assert.ok(sharedWithoutReref[0].content.includes("@deepseek 请阅读这个文档及OpenCode的回复"));

  // 2) Shared context ON with re-referencing doc: deduplicated to latest copy, OpenCode reply still included
  const historyWithReref = [
    ...history.slice(0, 2),
    {
      id: "m3b",
      chatId: "grp1",
      senderType: "user",
      text: `@deepseek @美国站FBM选品方向报告_20261211.md 请对比分析\n\n${reportBlock}`,
      apiRecipients: ["deepseek"],
    },
  ];
  const sharedWithReref = apiTurns(historyWithReref, "deepseek", "grp1", { shareGroupContext: true });
  assert.equal(sharedWithReref.length, 1);
  assert.equal((sharedWithReref[0].content.match(/FBM 报告全文：毛利率 35%/g) || []).length, 1);
  assert.ok(sharedWithReref[0].content.includes("重复文档 `美国站FBM选品方向报告_20261211.md` 已去重"));
  assert.ok(sharedWithReref[0].content.includes("OpenCode 分析结果"));

  // 3) Multi-turn with DeepSeek's own reply stays strictly alternating user / assistant / user
  const multiTurn = [
    ...history,
    {
      id: "m4",
      chatId: "grp1",
      senderType: "bot",
      botId: "deepseek",
      senderName: "DeepSeek",
      text: "DeepSeek 初评：同意 OpenCode 对退货率的担忧。",
    },
    {
      id: "m5",
      chatId: "grp1",
      senderType: "user",
      text: "@deepseek 再补充物流建议",
      apiRecipients: ["deepseek"],
    },
  ];
  const alternating = apiTurns(multiTurn, "deepseek", "grp1", { shareGroupContext: true });
  assert.deepEqual(
    alternating.map((t) => t.role),
    ["user", "assistant", "user"],
  );

  // 4) Isolated mode (shareGroupContext: false) with replyTo.messageId resolves full quoted OpenCode message
  const isolatedHistory = [
    ...history.slice(0, 2),
    {
      id: "m3_isolated",
      chatId: "grp1",
      senderType: "user",
      text: "@deepseek 看看这段回复",
      apiRecipients: ["deepseek"],
      replyTo: {
        messageId: "m2",
        senderName: "OpenCode",
        excerpt: "OpenCode 分析结果：优点是垂直类目...",
      },
    },
  ];
  const isolatedTurns = apiTurns(isolatedHistory, "deepseek", "grp1", { shareGroupContext: false });
  assert.equal(isolatedTurns.length, 1);
  assert.ok(isolatedTurns[0].content.includes("引用 OpenCode 的消息："));
  assert.ok(isolatedTurns[0].content.includes("缺点是退货率估算偏低"));
});

test("resolveOrderedTargetBots preserves explicit user click order and filterChatMessagesByBots filters selected AI replies", () => {
  const bots = [
    { id: "b1", name: "DeepSeek" },
    { id: "b2", name: "OpenCode" },
    { id: "b3", name: "Grok" },
  ];
  assert.deepEqual(
    resolveOrderedTargetBots(bots, ["b2", "b1", "b2", "missing"]).map((b) => b.id),
    ["b2", "b1"],
  );
  assert.deepEqual(
    resolveOrderedTargetBots(bots, undefined).map((b) => b.id),
    ["b1", "b2", "b3"],
  );

  const msgs = [
    { id: "u1", senderType: "user", text: "hi" },
    { id: "m1", senderType: "bot", botId: "b1", text: "ds" },
    { id: "m2", senderType: "bot", botId: "b2", text: "oc" },
    { id: "s1", senderType: "system", kind: "context_divider", text: "reset" },
    { id: "r1", senderType: "system", kind: "context_divider", text: "会议报告", summary: "## 结论\n通过" },
    { id: "r2", senderType: "system", kind: "context_divider", text: "空白报告", summary: "   " },
    { id: "m3", senderType: "bot", botId: "b3", text: "grok" },
  ];

  assert.equal(filterChatMessagesByBots(msgs, []).length, 7);
  assert.deepEqual(
    filterChatMessagesByBots(msgs, ["b2", "b1"]).map((m) => m.id),
    ["m1", "m2"],
  );
  assert.deepEqual(
    filterChatMessagesByBots(msgs, ["b3"], { includeUser: true }).map((m) => m.id),
    ["u1", "m3"],
  );
  assert.equal(isMeetingReportMessage(msgs[3]), false);
  assert.equal(isMeetingReportMessage(msgs[4]), true);
  assert.equal(isMeetingReportMessage(msgs[5]), false);
  assert.deepEqual(
    filterChatMessagesByBots(msgs, [], { onlyReports: true }).map((m) => m.id),
    ["r1"],
  );
  assert.deepEqual(
    filterChatMessagesByBots(msgs, ["b1"], { includeUser: true, onlyReports: true }).map((m) => m.id),
    ["r1"],
  );
});

test("group bot tint colors distinguish duplicate colors and parse hex RGB", () => {
  assert.equal(parseHexRgb("#abc"), "170, 187, 204");
  assert.equal(parseHexRgb("#10a37f"), "16, 163, 127");
  assert.equal(parseHexRgb("invalid"), null);

  const map = resolveGroupBotColors([
    { id: "b1", color: "#4f8cff" },
    { id: "b2", color: "#4f8cff" },
    { id: "b3", color: "#10a37f" },
    { id: "b4" },
  ]);
  assert.equal(map.b1.hex, "#4f8cff");
  assert.equal(map.b3.hex, "#10a37f");
  const distinctHexes = new Set(Object.values(map).map((v) => v.hex));
  assert.equal(distinctHexes.size, 4);

  assert.equal(resolveMessageBotColor("b2", map).hex, map.b2.hex);
  assert.equal(resolveMessageBotColor("unknown", map, "#ef4444").rgb, "239, 68, 68");

  // White / ultra-pale custom avatar backgrounds (e.g. `#ffffff` on Codex--Astra) must NOT turn
  // compare-column top borders or timeline left borders invisible white-on-white
  assert.equal(isUsableCardTintHex("#ffffff"), false);
  assert.equal(isUsableCardTintHex("#fcfaf7"), false);
  assert.equal(isUsableCardTintHex("#f1f5f9"), false);
  assert.equal(isUsableCardTintHex("#10a37f"), true);
  assert.equal(isUsableCardTintHex("#84cc16"), true);
  assert.equal(isUsableCardTintHex("#1e293b"), true);

  const whiteAvatarMap = resolveGroupBotColors([
    { id: "ds", color: "#2563eb", api: { provider: "deepseek" } },
    { id: "grok", color: "#f59e0b", api: { provider: "grok" } },
    { id: "codex_astra", color: "#ffffff", api: { provider: "codex" } },
  ]);
  assert.equal(whiteAvatarMap.codex_astra.hex, "#10a37f");
  assert.notEqual(resolveMessageBotColor("orphan_white", whiteAvatarMap, "#ffffff").hex, "#ffffff");
});

test("resolveEffectiveBotModel follows topic > project > bot precedence including explicit CLI default", () => {
  const apiBot = {
    id: "b_api",
    api: { provider: "deepseek", keyEnv: "", model: "deepseek-chat", handle: "ds" },
  };
  const directBot = {
    id: "b_cli",
    api: { provider: "codex", keyEnv: "", model: "gpt-5", handle: "codex-cli" },
  };
  const projectOverrides = {
    p1: { b_api: "deepseek-reasoner", b_cli: "o3" },
  };
  const topicOverrides = {
    c1: { b_api: "deepseek-v3", b_cli: "" },
  };

  assert.deepEqual(resolveEffectiveBotModel(apiBot, { chatId: "c1", projectId: "p1", topicOverrides, projectOverrides }), {
    model: "deepseek-v3",
    displayLabel: "deepseek-v3",
    source: "topic",
  });
  assert.deepEqual(resolveEffectiveBotModel(directBot, { chatId: "c1", projectId: "p1", topicOverrides, projectOverrides }), {
    model: "",
    displayLabel: "CLI 默认模型",
    source: "topic",
  });
  assert.deepEqual(resolveEffectiveBotModel(apiBot, { chatId: "c2", projectId: "p1", topicOverrides, projectOverrides }), {
    model: "deepseek-reasoner",
    displayLabel: "deepseek-reasoner",
    source: "project",
  });
  assert.deepEqual(resolveEffectiveBotModel(apiBot, { chatId: "c2", projectId: "p2", topicOverrides, projectOverrides }), {
    model: "deepseek-chat",
    displayLabel: "deepseek-chat",
    source: "bot",
  });
});

test("buildSkillSystemSection injects active skill content and deduplicates index", () => {
  const text = buildSkillSystemSection({
    autoIndexSkills: [
      { name: "code-review", description: "Review code" },
      { name: "deploy-check", description: "Verify release" },
    ],
    activeSkills: [{ name: "code-review", content: "1. Check bugs\n2. Check tests" }],
  });
  assert.ok(text.includes("### Skill: code-review"));
  assert.ok(text.includes("1. Check bugs"));
  assert.ok(text.includes("- `deploy-check`: Verify release"));
  assert.ok(!text.includes("- `code-review`:"));
  assert.equal(buildSkillSystemSection({ autoIndexSkills: [], activeSkills: [] }), "");
});

test("Direct CLI directMode label/validation across all 4 CLIs and zoom/font clamps work cleanly", () => {
  for (const provider of ["codex", "antigravity", "grok", "opencode"]) {
    assert.equal(
      displayBotModeLabel({ provider, keyEnv: "", model: "", handle: `${provider}-cli`, directMode: "plan" }),
      "直连",
    );
    assert.equal(
      displayBotModeLabel({ provider, keyEnv: "", model: "", handle: `${provider}-cli`, directMode: "build" }),
      "直连 · 可写(build)",
    );
    assert.equal(
      apiProfileError({ provider, keyEnv: "", model: "", handle: `${provider}-cli`, directMode: "build" }),
      "",
    );
  }
  assert.notEqual(
    apiProfileError({
      provider: "deepseek",
      authMode: "env",
      keyEnv: "DEEPSEEK_API_KEY",
      model: "deepseek-chat",
      handle: "deepseek",
      directMode: "build",
    }),
    "",
  );
  assert.notEqual(
    apiProfileError({ provider: "opencode", keyEnv: "", model: "", handle: "oc-cli", directMode: "invalid" }),
    "",
  );

  assert.equal(clampUiZoomPercent(50), 85);
  assert.equal(clampUiZoomPercent(123.6), 124);
  assert.equal(clampUiZoomPercent(200), 150);
  assert.equal(clampUiZoomPercent(Number.NaN), 100);

  assert.equal(clampMessageFontSize(8), 12);
  assert.equal(clampMessageFontSize(16.4), 16);
  assert.equal(clampMessageFontSize(30), 24);
  assert.equal(clampMessageFontSize(Number.NaN), 14);
});

test("Anthropic official API and keyless loopback Ollama/LM Studio validate cleanly", () => {
  assert.equal(
    apiProfileError(
      {
        provider: "anthropic",
        authMode: "stored",
        secretId: "sec_claude",
        keyEnv: "",
        model: "claude-sonnet-4-5",
        handle: "claude",
      },
      { hasSavedSecret: true },
    ),
    "",
  );
  assert.equal(
    apiProfileError({
      provider: "ollama",
      authMode: "none",
      keyEnv: "",
      model: "qwen2.5-coder:14b",
      baseUrl: "http://127.0.0.1:11434/v1",
      handle: "ollama",
    }),
    "",
  );
  assert.notEqual(
    apiProfileError({
      provider: "lmstudio",
      authMode: "none",
      keyEnv: "",
      model: "local-model",
      baseUrl: "https://remote.example.com/v1",
      handle: "lms",
    }),
    "",
  );
  assert.equal(
    apiProfileError({
      provider: "codex",
      keyEnv: "",
      model: "",
      handle: "codex",
      reasoningEffort: "xhigh",
    }),
    "",
  );
  assert.notEqual(
    apiProfileError({
      provider: "codex",
      keyEnv: "",
      model: "",
      handle: "codex",
      reasoningEffort: "extreme",
    }),
    "",
  );

  const effortBot = {
    id: "b1",
    api: {
      provider: "deepseek",
      keyEnv: "DEEPSEEK_API_KEY",
      model: "deepseek-reasoner",
      handle: "ds",
      reasoningEffort: "medium",
    },
  };
  assert.deepEqual(
    resolveEffectiveReasoningEffort(effortBot, {
      chatId: "c1",
      topicEffortOverrides: { c1: { b1: "high" } },
    }),
    { effort: "high", source: "topic" },
  );
  assert.deepEqual(resolveEffectiveReasoningEffort(effortBot, { chatId: "c2" }), {
    effort: "medium",
    source: "bot",
  });
});

test("displayBotModeLabel, displayBotModelLabel and displayGroupName localize cleanly in English", () => {
  assert.equal(
    displayBotModeLabel({ provider: "codex", keyEnv: "", model: "", handle: "codex" }, "en"),
    "Direct",
  );
  assert.equal(
    displayBotModeLabel(
      { provider: "codex", keyEnv: "", model: "", handle: "codex", directMode: "build" },
      "en",
    ),
    "Direct · Build",
  );
  assert.equal(
    displayBotModeLabel({ provider: "ollama", keyEnv: "", model: "qwen", handle: "ol" }, "en"),
    "Local",
  );
  assert.equal(
    displayBotModelLabel({ provider: "codex", keyEnv: "", model: "", handle: "codex" }, "en"),
    "CLI Default",
  );
  assert.equal(
    displayBotModelLabel({ provider: "openai_compat", keyEnv: "", model: "", handle: "api" }, "en"),
    "Unspecified",
  );
  assert.equal(displayGroupName({ id: "default", name: "群聊" }, "en"), "Group Chats");
  assert.equal(displayGroupName({ id: "default", name: "默认群组" }, "en"), "Group Chats");
  assert.equal(displayGroupName({ id: "default", name: "Group Chats" }, "zh-CN"), "群聊");
  assert.equal(displayGroupName({ id: "default", name: "Backend Team" }, "en"), "Backend Team");
  assert.equal(displayGroupName({ id: "grp-2", name: "My Group" }, "en"), "My Group");
});
