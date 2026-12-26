import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildJudgeVerdictPrompt,
  groupMessagesForDisplay,
} from "../src/services/compare.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function msg(partial) {
  return {
    id: partial.id || "m1",
    chatId: "c1",
    senderType: partial.senderType || "bot",
    senderName: partial.senderName || "BotA",
    text: partial.text || "hi",
    createdAt: partial.createdAt || "2026-12-17T00:00:00.000Z",
    ...partial,
  };
}

test("groupMessagesForDisplay groups consecutive multi-bot replies only in compareMode and skips dividers", () => {
  const list = [
    msg({ id: "u1", senderType: "user", senderName: "You", text: "Compare A vs B" }),
    msg({ id: "b1", senderType: "bot", senderName: "Claude", text: "Answer 1" }),
    msg({ id: "b2", senderType: "bot", senderName: "Codex", text: "Answer 2" }),
    msg({ id: "div", kind: "context_divider", senderType: "system", text: "Divider" }),
    msg({ id: "u2", senderType: "user", senderName: "You", text: "Single question" }),
    msg({ id: "b3", senderType: "bot", senderName: "Claude", text: "Solo answer" }),
  ];

  const timeline = groupMessagesForDisplay(list, false);
  assert.equal(timeline.length, 6);
  assert.ok(timeline.every((item) => item.kind === "single"));

  const compared = groupMessagesForDisplay(list, true);
  assert.equal(compared.length, 5);
  assert.equal(compared[0].kind, "single");
  assert.equal(compared[0].message.id, "u1");
  assert.equal(compared[1].kind, "compare_group");
  assert.equal(compared[1].replies.length, 2);
  assert.equal(compared[1].triggerUserMessage?.id, "u1");
  assert.equal(compared[2].kind, "single");
  assert.equal(compared[2].message.id, "div");
  assert.equal(compared[3].kind, "single");
  assert.equal(compared[3].message.id, "u2");
  assert.equal(compared[4].kind, "single");
  assert.equal(compared[4].message.id, "b3");
});

test("groupMessagesForDisplay keeps single bot reply ungrouped and builds bilingual judge prompts", () => {
  const list = [
    msg({ id: "u1", senderType: "user", senderName: "You", text: "Hello?" }),
    msg({ id: "b1", senderType: "bot", senderName: "BotA", text: "Alpha approach" }),
    msg({ id: "b2", senderType: "bot", senderName: "BotB", text: "Beta approach" }),
    msg({ id: "u2", senderType: "user", senderName: "You", text: "Solo?" }),
    msg({ id: "b3", senderType: "bot", senderName: "BotA", text: "Only one reply" }),
  ];
  const items = groupMessagesForDisplay(list, true);
  assert.equal(items.length, 4);
  assert.equal(items[1].kind, "compare_group");
  assert.equal(items[2].kind, "single");
  assert.equal(items[3].kind, "single");

  const zhPrompt = buildJudgeVerdictPrompt("Hello?", items[1].replies, "zh-CN");
  assert.ok(zhPrompt.includes("横向对比矩阵"));
  assert.ok(zhPrompt.includes("[BotA]"));
  assert.ok(zhPrompt.includes("[BotB]"));

  const enPrompt = buildJudgeVerdictPrompt("Hello?", items[1].replies, "en");
  assert.ok(enPrompt.includes("Comparison Matrix"));
  assert.ok(enPrompt.includes("Alpha approach"));
});

test("Compare columns CSS invariants: Option 1 two-row card header prevents macOS timestamp/button overlap and keeps single-row horizontal scroll", () => {
  const cssSrc = fs.readFileSync(path.join(__dirname, "../src/styles/main.css"), "utf8");
  const gridRule = cssSrc.match(/\.mf-compare-grid\s*\{[\s\S]*?\}/)?.[0] || "";
  const headRule = cssSrc.match(/\.mf-compare-col-head\s*\{[\s\S]*?\}/)?.[0] || "";
  const nameRule =
    cssSrc.match(/\.mf-compare-col-title\s+\.mf-sender-name\s*\{[\s\S]*?\}/)?.[0] || "";
  const timeRule =
    cssSrc.match(/\.mf-compare-col-title\s+\.mf-msg-time\s*\{[\s\S]*?\}/)?.[0] || "";
  const actionsRule = cssSrc.match(/\.mf-compare-col-actions\s*\{[\s\S]*?\}/)?.[0] || "";

  assert.ok(gridRule.includes("grid-auto-flow: column"), "Compare grid must keep columns on a single aligned row");
  assert.ok(gridRule.includes("overflow-x: auto"), "Compare grid must scroll horizontally when 5+ columns exceed viewport");
  assert.ok(headRule.includes("flex-direction: column"), "Compare column header must stack title row above action buttons");
  assert.ok(nameRule.includes("text-overflow: ellipsis") && nameRule.includes("white-space: nowrap"));
  assert.ok(timeRule.includes("margin-left: auto") && timeRule.includes("flex-shrink: 0"));
  assert.ok(actionsRule.includes("flex-wrap: wrap"));
});
