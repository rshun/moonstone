import type {
  PeerReviewCriteriaKind,
  PeerReviewCritiqueRecord,
  PeerReviewSessionRecord,
  UiLocale,
} from "@/types/workbench";

export interface PromptSolutionEntry {
  label: string;
  sanitizedBody: string;
}

export function formatPlanTitleText(label: string, locale: UiLocale = "zh-CN"): string {
  return locale === "en" ? `Plan ${label}` : `方案 ${label}`;
}

export function stripSystemGeneratedSignaturesText(rawText: string): string {
  if (!rawText) return "";
  return rawText
    .replace(
      /\n*>\s*\*(?:无交互只读模式说明|Non-interactive read-only note)[：:][^\n]*\*\s*$/giu,
      "",
    )
    .trim();
}

export function formatExcerptHeaderText(
  sliceLen: number,
  fullLen: number,
  locale: UiLocale = "zh-CN",
): string {
  return locale === "en"
    ? `[Excerpt: chars 1..${sliceLen} of ${fullLen}]`
    : `[片段摘录：第 1..${sliceLen} 字符 / 全文共 ${fullLen} 字符]`;
}

export function isPeerReviewTimeoutErrorText(errMsg: string): boolean {
  return /timeout|timed\s*out|超时|idle limit/i.test(errMsg);
}

export function matchRecommendedPlanToken(verdictText: string): string | null {
  const match = verdictText.match(
    /(?:RECOMMENDED_PLAN|推荐采纳方案)\s*[：:]\s*(?:Plan\s+|方案\s*)?([A-Z]{1,3}|NONE)\b/i,
  );
  return match ? match[1].trim().toUpperCase() : null;
}

export function criteriaInstructionText(
  criteria: PeerReviewCriteriaKind,
  customText: string | undefined,
  locale: UiLocale,
): string {
  const cleanCustom = (customText || "").trim();
  if (locale === "en") {
    switch (criteria) {
      case "correctness":
        return "Focus strictly on technical correctness, logic bugs, edge cases, failure modes, and factual accuracy.";
      case "security":
        return "Focus strictly on permission boundaries, data/secret leakage, injection risks, write scope safety, and rollback safety.";
      case "performance":
        return "Focus strictly on algorithmic complexity, latency, memory/IO footprint, concurrency bottlenecks, and scalability.";
      case "ux":
        return "Focus strictly on user workflow clarity, interaction friction, error recovery, accessibility, and cognitive load.";
      case "custom":
        return cleanCustom
          ? `Evaluate strictly against this user-specified criteria: ${cleanCustom}`
          : "Evaluate comprehensively across correctness, risks, maintainability, and practicality.";
      case "comprehensive":
      default:
        return "Evaluate comprehensively across correctness, boundary risks, security/permissions, performance, and engineering maintainability.";
    }
  }
  switch (criteria) {
    case "correctness":
      return "评审重点【正确性与边界】：聚焦逻辑漏洞、隐藏 Bug、异常分支、边界条件与事实准确性。";
    case "security":
      return "评审重点【权限与安全】：聚焦权限越界、敏感信息泄露、注入风险、可写范围隔离与回滚安全性。";
    case "performance":
      return "评审重点【性能与资源】：聚焦时间/空间复杂度、延迟、内存与磁盘 IO 峰值、并发瓶颈与可扩展性。";
    case "ux":
      return "评审重点【产品与交互体验】：聚焦操作路径清晰度、认知负担、错误提示可恢复性与界面简洁度。";
    case "custom":
      return cleanCustom
        ? `评审重点【用户自定义要求】：${cleanCustom}`
        : "评审重点【综合评审】：兼顾正确性、边界风险、安全性、性能与工程可维护性。";
    case "comprehensive":
    default:
      return "评审重点【综合评审】：兼顾正确性、边界风险、权限与安全性、性能开销与工程可维护性。";
  }
}

export function buildAnonymousReviewerPromptText(params: {
  triggerUserText?: string;
  includeTriggerPrompt?: boolean;
  assignedSolutions: ReadonlyArray<PromptSolutionEntry>;
  criteria: PeerReviewCriteriaKind;
  customCriteriaText?: string;
  locale?: UiLocale;
}): string {
  const locale = params.locale ?? "zh-CN";
  const includeQuestion = params.includeTriggerPrompt !== false;
  const questionText =
    includeQuestion && params.triggerUserText?.trim()
      ? params.triggerUserText.trim().slice(0, 4000)
      : locale === "en"
        ? "(Original prompt omitted or unavailable)"
        : "（未附带原始提问）";

  const plansBlock = params.assignedSolutions
    .map((sol) => {
      const title = formatPlanTitleText(sol.label, locale);
      return `### [${title}]\n${sol.sanitizedBody}`;
    })
    .join("\n\n---\n\n");

  const labelsText = params.assignedSolutions
    .map((s) => `[${formatPlanTitleText(s.label, locale)}]`)
    .join(", ");

  const critLine = criteriaInstructionText(
    params.criteria,
    params.customCriteriaText,
    locale,
  );

  if (locale === "en") {
    return [
      "You are participating in an isolated, read-only Anonymous Technical Peer Review.",
      "Do NOT invoke any external tools, shell commands, or file operations, and do NOT attempt to guess the authors.",
      critLine,
      "",
      `Original Question / Context:\n${questionText}`,
      "",
      `Candidate Plans Assigned to You (${labelsText}):`,
      plansBlock,
      "",
      "Review each assigned plan objectively and concisely:",
      "1. **Per-Plan Critique**: For each assigned `[Plan X]`, list concrete Strengths and Defects / Blind Spots / Risks.",
      "2. **Head-to-Head Comparison**: Key technical trade-offs or disagreements between the assigned plans.",
      "3. **Recommendation Among Assigned Plans**: Which `[Plan X]` is strongest (or how they should be combined) and what must be verified first.",
    ].join("\n");
  }

  return [
    "你正在参与一场完全隔离、纯只读的【匿名技术交叉评审】。",
    "严禁调用任何终端命令、文件读写或外部工具，也不要猜测方案作者身份，仅基于以下文本客观评审。",
    critLine,
    "",
    `原始问题 / 背景：\n${questionText}`,
    "",
    `分配给你评审的匿名候选方案（${labelsText}）：`,
    plansBlock,
    "",
    "请直奔重点、言之有物地按以下 3 小节输出评语：",
    "1. **逐方案优缺点与风险**：针对每份 `[方案 X]` 列出核心优点，以及具体漏洞、遗漏边界或风险点。",
    "2. **关键分歧与取舍对比**：对比各方案在架构或实现路径上的关键差异。",
    "3. **本组倾向与待验证项**：在你收到的方案中更推荐哪份 `[方案 X]`（或如何取长补短），以及落地前必须实测验证的前提。",
  ].join("\n");
}

export function buildAnonymousJudgePromptText(params: {
  triggerUserText?: string;
  includeTriggerPrompt?: boolean;
  frozenSolutions: ReadonlyArray<PromptSolutionEntry>;
  critiques: ReadonlyArray<PeerReviewCritiqueRecord>;
  criteria: PeerReviewCriteriaKind;
  customCriteriaText?: string;
  locale?: UiLocale;
}): string {
  const locale = params.locale ?? "zh-CN";
  const includeQuestion = params.includeTriggerPrompt !== false;
  const questionText =
    includeQuestion && params.triggerUserText?.trim()
      ? params.triggerUserText.trim().slice(0, 4000)
      : locale === "en"
        ? "(Original prompt omitted or unavailable)"
        : "（未附带原始提问）";

  const plansBlock = params.frozenSolutions
    .map((sol) => `### [${formatPlanTitleText(sol.label, locale)}]\n${sol.sanitizedBody}`)
    .join("\n\n---\n\n");

  const completed = params.critiques.filter((c) => c.status === "completed" && c.text.trim());
  const absent = params.critiques.filter((c) => c.status !== "completed" || !c.text.trim());

  const critiquesBlock = completed
    .map((c) => {
      const reviewedTitles = c.assignedLabels
        .map((l) => `[${formatPlanTitleText(l, locale)}]`)
        .join(", ");
      const header =
        locale === "en"
          ? `### [Reviewer ${c.slotLabel}] (Reviewed: ${reviewedTitles})`
          : `### [评审员 ${c.slotLabel}]（评审范围：${reviewedTitles}）`;
      return `${header}\n${c.text.trim()}`;
    })
    .join("\n\n---\n\n");

  const validLabelsList = params.frozenSolutions.map((s) => s.label).join(" | ");
  const critLine = criteriaInstructionText(
    params.criteria,
    params.customCriteriaText,
    locale,
  );

  if (locale === "en") {
    const absentBlock =
      absent.length > 0
        ? [
            "Absent / Failed Reviewers (IMPORTANT EVIDENCE GAP):",
            ...absent.map((a) => {
              const reviewedTitles = a.assignedLabels
                .map((l) => `[${formatPlanTitleText(l, locale)}]`)
                .join(", ");
              const reason = a.status === "timeout" ? "timed out" : "request failed";
              return `- [Reviewer ${a.slotLabel}] (Assigned: ${reviewedTitles}) — ABSENT (${reason}).`;
            }),
            "Rule: NEVER count an absent reviewer's silence as agreement or endorsement. Explicitly disclose any reduced cross-check coverage under Omitted Risks or Empirical Verification.",
            "",
          ].join("\n")
        : "";

    return [
      "You are the impartial Chief Judge synthesizing an Anonymous Cross-Review.",
      "Do NOT invoke any external tools or shell commands. Cite specific sources (`[Plan A]`, `[Reviewer #1]`, etc.) on every conclusion.",
      critLine,
      "",
      `Original Question / Context:\n${questionText}`,
      "",
      "Frozen Anonymous Plans:",
      plansBlock,
      "",
      "Completed Anonymous Peer Critiques:",
      critiquesBlock || "(None)",
      "",
      absentBlock,
      "Output strictly in the following 5 sections, followed by the final recommendation tag line:",
      "1. **Consensus**: Points verified and agreed upon across plans/reviewers (cite `[Plan X]` / `[Reviewer #k]`).",
      "2. **Divergences**: Core technical disagreements and trade-offs between plans or reviewers (cite sources).",
      "3. **Omitted Risks**: Blind spots, edge cases, permission/security hazards, or evidence gaps from absent reviewers (cite sources).",
      "4. **Decisions Needed from User**: Product, scope, or trade-off choices that require the user's explicit decision.",
      "5. **Requires Empirical Verification**: Assumptions or runtime behaviors that must be tested/benchmarked before trusting.",
      "",
      `On the very last line, output strictly \`RECOMMENDED_PLAN: <${validLabelsList} | NONE>\` (use NONE if evidence is insufficient or user decision is required first).`,
    ].join("\n");
  }

  const absentBlock =
    absent.length > 0
      ? [
          "缺席 / 失败的评审员清单（关键证据缺口）：",
          ...absent.map((a) => {
            const reviewedTitles = a.assignedLabels
              .map((l) => `[${formatPlanTitleText(l, locale)}]`)
              .join("、");
            const reason = a.status === "timeout" ? "响应超时" : "请求失败";
            return `- [评审员 ${a.slotLabel}]（原定评审：${reviewedTitles}）— **缺席（${reason}）**`;
          }),
          "铁律：**严禁将缺席评审员的沉默算作同意或无异议**；因缺席导致某方案交叉核验不足时，必须在「3. 遗漏风险」或「5. 需实测验证」中明确披露该证据缺口。",
          "",
        ].join("\n")
      : "";

  return [
    "你是本次【匿名交叉评审】的独立汇总裁判（Judge）。",
    "严禁调用任何终端命令或外部工具。每条结论必须明确标注来源方案与评语编号（如 `[方案 A]`、`[评审员 #1]`）。",
    critLine,
    "",
    `原始问题 / 背景：\n${questionText}`,
    "",
    "冻结匿名候选方案：",
    plansBlock,
    "",
    "已完成的匿名交叉评语：",
    critiquesBlock || "（无）",
    "",
    absentBlock,
    "请严格按以下 5 小节输出结构化裁决汇总，并在最后一行附上机器可读推荐标签：",
    "1. **共识**：多方方案与评审员一致认可的正确做法或结论（关联 `[方案 X]` / `[评审员 #k]`）。",
    "2. **分歧**：各方案或评审员之间的核心路线冲突与利弊取舍（关联来源）。",
    "3. **遗漏风险**：原方案未覆盖的边界漏洞、权限/安全隐患，以及因评审员缺席造成的证据缺口（关联来源）。",
    "4. **需用户拍板**：涉及产品取舍、业务边界或架构偏好、必须由用户决定的事项。",
    "5. **需实测验证**：不能仅靠静态推演、必须在真实环境中跑测试或基准验证的结论。",
    "",
    `最后一行请严格按固定格式输出：\`RECOMMENDED_PLAN: <${validLabelsList} | NONE>\`（若证据不足或需先由用户拍板，请填 NONE）。`,
  ].join("\n");
}

export function formatPeerReviewCardMarkdownText(
  session: PeerReviewSessionRecord,
  locale: UiLocale = "zh-CN",
): string {
  const lines: string[] = [];
  const mappingLine = session.solutions
    .map(
      (s) =>
        `**${formatPlanTitleText(s.label, locale)}** → ${s.authorName} (v${s.versionIndex})`,
    )
    .join(" · ");

  if (locale === "en") {
    lines.push(`## 🎭 Anonymous Cross-Review (${session.solutions.length} Plans)`);
    lines.push(`> Frozen Mapping: ${mappingLine}`);
    lines.push("");

    if (session.verdict?.status === "completed" && session.verdict.text.trim()) {
      lines.push(`### ⚖️ Synthesis Verdict (${session.verdict.judgeName})`);
      lines.push(session.verdict.text.trim());
      lines.push("");
    } else if (session.verdict?.status === "failed") {
      lines.push(
        `> ⚠️ **Judge synthesis failed** (${session.verdict.error || "request failed"}). All completed anonymous peer critiques are preserved below.`,
      );
      lines.push("");
    } else if (session.verdict?.status === "pending_confirm") {
      lines.push(
        "> ⏳ **Peer critiques completed.** Review the newly generated critiques below and confirm outbound scope to run Judge synthesis.",
      );
      lines.push("");
    } else if (session.verdict?.status === "cancelled") {
      lines.push(
        "> ℹ️ **Judge synthesis was skipped/cancelled.** All completed anonymous peer critiques remain available below.",
      );
      lines.push("");
    }

    lines.push("### 📝 Anonymous Peer Critiques");
    for (const c of session.critiques) {
      const assigned = c.assignedLabels.map((l) => `Plan ${l}`).join(", ");
      if (c.status === "completed" && c.text.trim()) {
        lines.push(`#### Reviewer ${c.slotLabel} · ${c.reviewerName} (Reviewed: ${assigned})`);
        lines.push(c.text.trim());
      } else {
        const why = c.status === "timeout" ? "Timed out" : c.error || "Failed";
        lines.push(
          `#### Reviewer ${c.slotLabel} · ${c.reviewerName} (Assigned: ${assigned}) — ⚠️ Absent (${why}; not counted as agreement)`,
        );
      }
      lines.push("");
    }
    return lines.join("\n").trim();
  }

  lines.push(`## 🎭 匿名交叉评审（共 ${session.solutions.length} 份冻结方案）`);
  lines.push(`> 方案映射：${mappingLine}`);
  lines.push("");

  if (session.verdict?.status === "completed" && session.verdict.text.trim()) {
    lines.push(`### ⚖️ 分歧与共识裁决汇总（${session.verdict.judgeName}）`);
    lines.push(session.verdict.text.trim());
    lines.push("");
  } else if (session.verdict?.status === "failed") {
    lines.push(
      `> ⚠️ **裁判汇总失败**（${session.verdict.error || "请求异常"}）。下方完整保留了全部已完成的匿名交叉评语。`,
    );
    lines.push("");
  } else if (session.verdict?.status === "pending_confirm") {
    lines.push(
      "> ⏳ **匿名交叉评语已生成**。可阅读下方全部评语，核对外发范围后点击发送至裁判模型生成五节汇总。",
    );
    lines.push("");
  } else if (session.verdict?.status === "cancelled") {
    lines.push("> ℹ️ **未执行裁判汇总**。下方完整保留了全部已完成的匿名交叉评语。");
    lines.push("");
  }

  lines.push("### 📝 匿名评审员评语明细");
  for (const c of session.critiques) {
    const assigned = c.assignedLabels.map((l) => `方案 ${l}`).join("、");
    if (c.status === "completed" && c.text.trim()) {
      lines.push(`#### 评审员 ${c.slotLabel} · ${c.reviewerName}（评审：${assigned}）`);
      lines.push(c.text.trim());
    } else {
      const why = c.status === "timeout" ? "响应超时" : c.error || "请求失败";
      lines.push(
        `#### 评审员 ${c.slotLabel} · ${c.reviewerName}（原定评审：${assigned}）— ⚠️ 缺席（${why}，不计入同意）`,
      );
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}

export function stripRecommendedPlanTokenLines(rawText: string): string {
  if (!rawText) return "";
  return rawText
    .split(/\r?\n/)
    .filter(
      (line) =>
        !/^\s*(?:`+)?(?:RECOMMENDED_PLAN|推荐采纳方案)\s*[：:]/i.test(line.trim()),
    )
    .join("\n")
    .trim();
}

export function classifyVerdictSectionHeadingText(heading: string): {
  isConsensus: boolean;
  isActionable: boolean;
} {
  const clean = (heading || "").trim();
  if (!clean) return { isConsensus: false, isActionable: true };
  if (/(?:^|\b)(?:consensus)(?:\b|$)|共识/i.test(clean) && !/分歧|divergen/i.test(clean)) {
    return { isConsensus: true, isActionable: false };
  }
  return { isConsensus: false, isActionable: true };
}

export function isStrengthOnlyHeadingText(heading: string): boolean {
  const clean = (heading || "").trim();
  if (!clean) return false;
  const hasStrength = /优点|优势|亮点|\bstrengths?\b|\bpros\b/i.test(clean);
  const hasIssue = /缺点|问题|风险|漏洞|不足|分歧|缺陷|盲区|\bdefects?\b|\brisks?\b|\bblind\s*spots?\b|\bissues?\b|\bcons\b|\btrade-?offs?\b/i.test(
    clean,
  );
  return hasStrength && !hasIssue;
}

export function formatFixItemSourceBadgeText(params: {
  kind: "verdict_issue" | "critique_point" | "critique_full";
  judgeName?: string;
  slotLabel?: string;
  reviewerName?: string;
  assignedPlanLabels?: readonly string[];
  sectionHeading?: string;
  locale?: UiLocale;
}): string {
  const locale = params.locale ?? "zh-CN";
  const sec = (params.sectionHeading || "").trim();
  if (params.kind === "verdict_issue") {
    const judge = (params.judgeName || "Judge").trim();
    if (locale === "en") {
      return sec ? `Verdict · ${judge} · ${sec}` : `Verdict · ${judge}`;
    }
    return sec ? `裁决汇总 · ${judge} · ${sec}` : `裁决汇总 · ${judge}`;
  }
  const slot = (params.slotLabel || "#1").trim();
  const rev = (params.reviewerName || "AI").trim();
  const plans = (params.assignedPlanLabels || [])
    .map((l) => formatPlanTitleText(l, locale))
    .join(locale === "en" ? ", " : "、");
  if (locale === "en") {
    const base = plans
      ? `Reviewer ${slot} (${rev} · Reviewed ${plans})`
      : `Reviewer ${slot} (${rev})`;
    return sec ? `${base} · ${sec}` : base;
  }
  const base = plans
    ? `评审员 ${slot}（${rev} · 评审 ${plans}）`
    : `评审员 ${slot}（${rev}）`;
  return sec ? `${base} · ${sec}` : base;
}

export interface FixDraftSelectedEntryText {
  kind: "verdict_issue" | "critique_point" | "critique_full";
  sourceBadge: string;
  text: string;
}

export function buildPeerReviewFixDraftText(params: {
  targetModelName: string;
  targetHandle?: string;
  prependHandleMention?: boolean;
  solutionCount: number;
  basePlanLabel?: string | null;
  basePlanAuthorName?: string;
  basePlanVersionIndex?: number;
  basePlanSourceBroken?: boolean;
  originalQuestionExcerpt?: string;
  selectedItems: ReadonlyArray<FixDraftSelectedEntryText>;
  userExtraNote?: string;
  locale?: UiLocale;
}): string {
  const locale = params.locale ?? "zh-CN";
  const lines: string[] = [];
  const handlePrefix =
    params.prependHandleMention && params.targetHandle?.trim()
      ? `@${params.targetHandle.trim().replace(/^@+/, "")} `
      : "";

  const verdictItems = params.selectedItems.filter((i) => i.kind === "verdict_issue");
  const critiqueItems = params.selectedItems.filter((i) => i.kind !== "verdict_issue");

  if (locale === "en") {
    lines.push(
      `${handlePrefix}Revise and address the following selected review findings (Target Model: ${params.targetModelName}):`,
    );
    lines.push("");
    lines.push("### Review Provenance");
    lines.push(`- Source Session: Anonymous Cross-Review (${params.solutionCount} frozen plans)`);
    if (params.basePlanLabel) {
      const planTitle = formatPlanTitleText(params.basePlanLabel, "en");
      const verSuffix =
        params.basePlanAuthorName && params.basePlanVersionIndex
          ? ` → ${params.basePlanAuthorName} (v${params.basePlanVersionIndex})`
          : "";
      const brokenSuffix = params.basePlanSourceBroken
        ? " [Note: original frozen message/version was deleted]"
        : "";
      lines.push(`- Baseline Plan: **${planTitle}**${verSuffix}${brokenSuffix}`);
    }
    if (params.originalQuestionExcerpt?.trim()) {
      lines.push(`- Original Prompt Context: ${params.originalQuestionExcerpt.trim()}`);
    }
    if (verdictItems.length > 0) {
      lines.push("");
      lines.push("### Selected Verdict Issues & Decisions");
      verdictItems.forEach((item, idx) => {
        lines.push(`${idx + 1}. **[Source: ${item.sourceBadge}]** ${item.text.trim()}`);
      });
    }
    if (critiqueItems.length > 0) {
      lines.push("");
      lines.push("### Selected Peer Critique Comments");
      critiqueItems.forEach((item, idx) => {
        lines.push(`${idx + 1}. **[Source: ${item.sourceBadge}]** ${item.text.trim()}`);
      });
    }
    if (params.userExtraNote?.trim()) {
      lines.push("");
      lines.push("### Additional Constraints");
      lines.push(params.userExtraNote.trim());
    }
    lines.push("");
    lines.push(
      "Provide a concrete, verifiable revision plan and code/design adjustments addressing every cited item above (propose changes for review first; do not assume implicit write authorization).",
    );
    return lines.join("\n").trim();
  }

  lines.push(
    `${handlePrefix}请针对以下勾选的匿名交叉评审意见与问题给出修订方案（指定处理模型：${params.targetModelName}）：`,
  );
  lines.push("");
  lines.push("### 评审来源追溯");
  lines.push(`- 来源会话：匿名交叉评审（共 ${params.solutionCount} 份冻结方案）`);
  if (params.basePlanLabel) {
    const planTitle = formatPlanTitleText(params.basePlanLabel, "zh-CN");
    const verSuffix =
      params.basePlanAuthorName && params.basePlanVersionIndex
        ? ` → ${params.basePlanAuthorName} (v${params.basePlanVersionIndex})`
        : "";
    const brokenSuffix = params.basePlanSourceBroken
      ? "【注：关联原始消息或冻结版本已删除】"
      : "";
    lines.push(`- 修订基准方案：**${planTitle}**${verSuffix}${brokenSuffix}`);
  }
  if (params.originalQuestionExcerpt?.trim()) {
    lines.push(`- 原始问题背景：${params.originalQuestionExcerpt.trim()}`);
  }
  if (verdictItems.length > 0) {
    lines.push("");
    lines.push("### 待解决的裁决分歧、风险与待拍板项");
    verdictItems.forEach((item, idx) => {
      lines.push(`${idx + 1}. **【来源：${item.sourceBadge}】** ${item.text.trim()}`);
    });
  }
  if (critiqueItems.length > 0) {
    lines.push("");
    lines.push("### 勾选的匿名评审员评语与具体问题");
    critiqueItems.forEach((item, idx) => {
      lines.push(`${idx + 1}. **【来源：${item.sourceBadge}】** ${item.text.trim()}`);
    });
  }
  if (params.userExtraNote?.trim()) {
    lines.push("");
    lines.push("### 补充约束说明");
    lines.push(params.userExtraNote.trim());
  }
  lines.push("");
  lines.push(
    "请逐项回应上述带来源标注的问题并输出可核对的修订方案与具体改动建议（先给出可供核对的修订内容，不默认授予直接写盘执行权限）。",
  );
  return lines.join("\n").trim();
}
