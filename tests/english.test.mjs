import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test, afterEach } from "node:test";
import { I18N_DICTIONARIES } from "../src/i18n/core.ts";
import {
  currentLocale, diagnostic, botReplyText, inlineLabel, messages, msgText, nativeError, ProjectFileMissing, sourceLabel,
} from "../src/i18n/messages.ts";
import {
  apiProfileError, buildAttachmentTextBlock, formatUsageSummary, splitAttachmentTextBlocks,
  SYSTEM_PROMPT_PRESETS,
} from "../src/services/apiChat.ts";
import { BUILT_IN_QUICK_SNIPPETS } from "../src/services/workspace.ts";
import { buildMeetingReportPrompt } from "../src/services/contextPipeline.ts";

const han = /\p{Script=Han}/u;
const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
afterEach(() => { currentLocale.value = "zh-CN"; });

test("English catalogs contain no Han characters and preserve template parameters", () => {
  const slots = (s) => (s.match(/\{\w+\}/g) ?? []).sort();
  const { en, "zh-CN": zh } = I18N_DICTIONARIES;
  for (const [key, text] of Object.entries(en)) {
    assert.doesNotMatch(text, han, key);
    assert.deepEqual(slots(text), slots(zh[key]), key);
  }
  for (const [key, [english, chinese]] of Object.entries(messages)) {
    assert.ok(english.trim() && chinese.trim(), key);
    assert.doesNotMatch(english, han, key);
    assert.deepEqual(slots(english), slots(chinese), key);
  }
});

test("switching locale updates validations, usage, prompts and snippets without a reload", () => {
  for (const language of ["zh-CN", "en", "zh-CN"]) {
    currentLocale.value = language;
    const samples = [
      apiProfileError({ handle: "!" }),
      apiProfileError({ handle: "demo", model: "", provider: "compatible" }),
      formatUsageSummary({ inputTokens: 12, outputTokens: 8 }),
      formatUsageSummary({ totalTokens: 20 }),
      msgText("waitingForAReply"), msgText("notificationsEnabled"),
      sourceLabel("Moonstone 默认"),
      ...SYSTEM_PROMPT_PRESETS.flatMap(p => [p.label, p.prompt]).filter(Boolean),
      ...BUILT_IN_QUICK_SNIPPETS.map(p => p.content),
      ...["compact", "meeting_report"].map(mode => buildMeetingReportPrompt({ mode, messages: [] })),
    ];
    for (const sample of samples) {
      assert.ok(sample.trim());
      assert.equal(han.test(sample), language === "zh-CN", sample);
    }
  }
});

test("attachment history is readable across languages and preserves literal input", () => {
  const content = "中文内容 {0} $&";
  const oldBlock = buildAttachmentTextBlock("文件.md", content);
  currentLocale.value = "en";
  const newBlock = buildAttachmentTextBlock("文件.md", content);
  assert.match(newBlock, /^Attachment /);
  for (const language of ["en", "zh-CN"]) {
    currentLocale.value = language;
    for (const block of [oldBlock, newBlock]) {
      const [file] = splitAttachmentTextBlocks(block);
      assert.equal(file.kind, "attachment");
      assert.equal(file.name, "文件.md");
      assert.equal(file.content, content);
    }
  }
});

test("native codes, OS diagnostics and externally supplied failures", () => {
  const codes = [...read("src-tauri/src/api_chat.rs").matchAll(/Err\("(moonstone:api\w+)"/g)];
  assert.equal(codes.length, 5);
  for (const [, code] of codes) {
    currentLocale.value = "zh-CN";
    assert.match(nativeError(code).message, han);
    currentLocale.value = "en";
    assert.doesNotMatch(nativeError(code).message, /moonstone:|\p{Script=Han}/u);
  }
  assert.equal(diagnostic("Cannot open file: 拒绝访问 (os error 5)"), "Cannot open file (os error 5)");
  assert.equal(diagnostic("连接失败", "Connection failed"), "Connection failed");
  assert.equal(botReplyText("处理失败：timeout"), "Processing failed: timeout");
  assert.equal(botReplyText("普通回复"), "普通回复");
  assert.doesNotMatch(inlineLabel("/new", messages.resetExpiredSessionNew[1]), han);
  assert.equal(diagnostic("HTTP 404"), "HTTP 404");
  const missing = nativeError("moonstone:projectFileMissing", { relPath: "文档.md" });
  assert.ok(missing instanceof ProjectFileMissing);
  assert.match(missing.message, /^File not found in project folder: 文档.md$/);
});

test("UI, store and service code do not introduce unlocalized Chinese strings", () => {
  const files = readdirSync(new URL("../src/", import.meta.url), { recursive: true });
  for (const path of files) {
    const file = path.replaceAll("\\", "/");
    if (!/\.(vue|ts)$/.test(file) || file.startsWith("i18n/")) continue;
    for (const [i, line] of read("src/" + file).split("\n").entries()) {
      if (!han.test(line) || /^\s*(?:\/\/|\/\*|\*|<!--)/.test(line)) continue;
      // Explicit locale branches, legacy identifiers and bilingual parser patterns.
      if (/isEn \?|locale.value === "en" \?|titleZh:|CLI 默认模型|默认群组|处理失败：|附件文件\|Attachment/.test(line)) continue;
      if (file === "components/MessageList.vue" && line.includes(".includes(msg.senderName)")) continue;
      if (file === "utils/icons.ts" && /^\s*(label|name|desc):/.test(line)) continue;
      if (file === "services/compare.ts" && (line.trim().startsWith('"') || line.includes("questionBlock"))) continue;
      if (
        file === "services/replyVersions.ts" &&
        /^\s*\/.*(?:匿名交叉评审\|Anonymous Review|Anonymous Cross-Review\\b\|匿名交叉评审).*\/[a-z]*;\s*$/.test(line)
      ) continue;
      assert.fail(`${file}:${i + 1} requires a locale-aware string`);
    }
  }
});

test("native UI literals have English variants before the Rust test modules", () => {
  for (const file of readdirSync(new URL("../src-tauri/src/", import.meta.url))) {
    if (!file.endsWith(".rs") || file === "migration.rs") continue;
    const code = read("src-tauri/src/" + file).split(/#\[cfg\(test\)\]\s*mod tests/)[0];
    const stripped = code.replace(/native_(?:text|format)!\(\s*"((?:[^"\\]|\\.)*)",\s*"(?:[^"\\]|\\.)*"/g,
      (_, english) => { assert.doesNotMatch(english, han, file); return ""; });
    for (const line of stripped.split("\n")) {
      if (/^\s*\/\//.test(line) || line.includes("CLI 默认模型")) continue;
      assert.doesNotMatch(line, han, file);
    }
  }
});
