import { isPeerReviewCardMessage } from "./replyVersions.ts";
import type { ChatMessage, UiLocale } from "@/types/workbench";

export type CompareDisplayItem =
  | {
      kind: "single";
      message: ChatMessage;
    }
  | {
      kind: "compare_group";
      key: string;
      triggerUserMessage: ChatMessage | null;
      replies: ChatMessage[];
    };

/**
 * Groups consecutive non-divider Bot replies following a user prompt into side-by-side
 * compare columns when `compareMode` is enabled and at least 2 Bot replies exist.
 */
export function groupMessagesForDisplay(
  messages: ChatMessage[],
  compareMode: boolean,
  isStandaloneCard?: (msg: ChatMessage) => boolean,
): CompareDisplayItem[] {
  if (!compareMode) {
    return messages.map((message) => ({ kind: "single", message }));
  }

  const isStandalone = (m: ChatMessage): boolean =>
    m.kind === "context_divider" ||
    m.senderType !== "bot" ||
    m.summaryMode === "meeting_report" ||
    isPeerReviewCardMessage(m) ||
    Boolean(isStandaloneCard?.(m));

  const out: CompareDisplayItem[] = [];
  let i = 0;
  while (i < messages.length) {
    const cur = messages[i];
    if (isStandalone(cur)) {
      out.push({ kind: "single", message: cur });
      i += 1;
      continue;
    }

    const triggerUserMessage =
      i > 0 &&
      messages[i - 1].kind !== "context_divider" &&
      messages[i - 1].senderType === "user"
        ? messages[i - 1]
        : null;

    const replies: ChatMessage[] = [];
    while (i < messages.length && !isStandalone(messages[i])) {
      replies.push(messages[i]);
      i += 1;
    }

    if (replies.length >= 2) {
      out.push({
        kind: "compare_group",
        key: `cmp_${replies.map((r) => r.id).join("_")}`,
        triggerUserMessage,
        replies,
      });
    } else {
      for (const r of replies) {
        out.push({ kind: "single", message: r });
      }
    }
  }

  return out;
}

export function buildJudgeVerdictPrompt(
  triggerUserText: string | undefined,
  replies: ChatMessage[],
  locale: UiLocale = "zh-CN",
): string {
  const cleanReplies = replies
    .filter((r) => r.senderType === "bot" && r.text.trim())
    .map((r, idx) => {
      const label = r.senderName || `AI #${idx + 1}`;
      const body = r.text.trim();
      const clipped =
        body.length > 6000 ? `${body.slice(0, 6000)}\n...(truncated ${body.length - 6000} chars)` : body;
      return `### [${label}]\n${clipped}`;
    })
    .join("\n\n---\n\n");

  const questionBlock = triggerUserText?.trim()
    ? triggerUserText.trim().slice(0, 2000)
    : "(No explicit preceding user message)";

  if (locale === "en") {
    return [
      "Please act as an objective technical Judge and compare this single round of multi-AI answers concisely:",
      "",
      `Original User Prompt:\n${questionBlock}`,
      "",
      "AI Responses:",
      cleanReplies,
      "",
      "Output strictly in 4 concise sections (no fluff):",
      "1. **Comparison Matrix**: Markdown table comparing Correctness, Completeness, Trade-offs/Risks across each `[AIName]`.",
      "2. **Winner / Best Pick**: Which `[AIName]` answer to adopt directly and why (1-2 sentences).",
      "3. **Gaps & Fixes**: Key bugs, blind spots, or missing edge cases in the weaker/winning answers.",
      "4. **Synthesized Answer**: Brief actionable final recommendation or merged snippet ready to execute.",
    ].join("\n");
  }

  return [
    "请你作为客观严谨的技术裁判（Judge），对本轮多 AI 的同题回复做单轮对比裁决（直奔重点，禁止废话）：",
    "",
    `原始提问：\n${questionBlock}`,
    "",
    "各 AI 回复：",
    cleanReplies,
    "",
    "请严格按以下 4 小节输出：",
    "1. **横向对比矩阵**：用 Markdown 表格按「正确性 / 完整性 / 风险与边界」对比各个 `[AI名称]`。",
    "2. **首选推荐**：明确建议优先采纳哪位 `[AI名称]` 的方案及核心理由（1–2 句话）。",
    "3. **漏洞与补全**：指出各回复中潜在的错误、遗漏前提或边界风险。",
    "4. **综合执行建议**：给出可直接落地的融合方案或下一步代码/操作要点。",
  ].join("\n");
}
