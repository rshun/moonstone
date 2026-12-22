import test from "node:test";
import assert from "node:assert/strict";
import { buildSearchSnippetSegments, filterSearchHits } from "../src/utils/search.ts";
import { buildContextPlan } from "../src/services/contextPipeline.ts";

test("buildSearchSnippetSegments centers long text around keyword and highlights case-insensitively", () => {
  const prefix = "a".repeat(220);
  const suffix = "b".repeat(220);
  const text = `${prefix} Moonstone PDF export and pdf preview ${suffix}`;
  const segs = buildSearchSnippetSegments(text, "pdf", 120);

  const joined = segs.map((s) => s.text).join("");
  assert.ok(joined.startsWith("…"));
  assert.ok(joined.endsWith("…"));
  const hits = segs.filter((s) => s.hit).map((s) => s.text);
  assert.deepEqual(hits, ["PDF", "pdf"]);
});

test("filterSearchHits filters by project chatIds, botId, reports, and pinned flags", () => {
  const hits = [
    { id: "1", chat_id: "c1", sender_name: "Codex", text: "alpha", created_at: "2026-12-22T01:00:00Z", bot_id: "b1", is_report: false, pinned: true },
    { id: "2", chat_id: "c1", sender_name: "System", text: "report alpha", created_at: "2026-12-22T02:00:00Z", bot_id: "", is_report: true, pinned: false },
    { id: "3", chat_id: "c2", sender_name: "Grok", text: "alpha", created_at: "2026-12-22T03:00:00Z", bot_id: "b2", is_report: false, pinned: false },
  ];

  assert.deepEqual(
    filterSearchHits(hits, { kind: "reports" }).map((h) => h.id),
    ["2"],
  );
  assert.deepEqual(
    filterSearchHits(hits, { kind: "pinned" }).map((h) => h.id),
    ["1"],
  );
  assert.deepEqual(
    filterSearchHits(hits, { projectChatIds: new Set(["c1"]), botId: "b1" }).map((h) => h.id),
    ["1"],
  );
});

test("contextPipeline uses replyTo.selectedText for inline selection follow-up without duplicating full message", () => {
  const longBody = `HEADER\n${"x".repeat(1200)}\nTARGET_FUNC_SNIPPET\n${"y".repeat(1200)}`;
  const messages = [
    {
      id: "m1",
      chatId: "c1",
      botId: "b1",
      senderType: "bot",
      senderName: "Codex",
      text: longBody,
      createdAt: "2026-12-22T00:00:00Z",
    },
    {
      id: "m2",
      chatId: "c1",
      senderType: "user",
      senderName: "你",
      text: "请解释这一段",
      replyTo: {
        messageId: "m1",
        senderName: "Codex",
        excerpt: "TARGET_FUNC_SNIPPET",
        selectedText: "TARGET_FUNC_SNIPPET",
        quoteOnly: true,
      },
      apiRecipients: ["b1"],
      createdAt: "2026-12-22T00:01:00Z",
    },
  ];

  const plan = buildContextPlan(messages, "b1", "c1", { isPrivate: true });
  const userTurn = plan.turns.find((t) => t.role === "user");
  assert.ok(userTurn);
  assert.ok(userTurn.content.includes("TARGET_FUNC_SNIPPET"));
  assert.ok(!userTurn.content.includes("HEADER"));
});
