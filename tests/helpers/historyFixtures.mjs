/**
 * M1 Desensitized Test Fixtures for Moonstone v1.2.0+
 *
 * Covers:
 * - Legacy v1.1.1 / v1.1.2 desensitized message records (multi-bot group turns, anchors, pins, quotes)
 * - Boundary counts: 499, 500, 501, 1999, 2000, 2001, and 10,000 messages
 * - Identical-timestamp cross-page records with shuffled insertion order (R-25)
 * - Multi-device sync batches & corrupted JSON payload rows for degradation testing (BASE-01 / BASE-02)
 *
 * Strictly uses synthetic placeholder identifiers only (zero real credentials or paths).
 */

/**
 * @param {number} index 1-based message index
 * @param {number} [baseEpochMs]
 */
export function deterministicIsoAt(index, baseEpochMs = Date.UTC(2026, 11, 1, 0, 0, 0, 0)) {
  return new Date(baseEpochMs + index * 1000).toISOString();
}

/**
 * Builds a desensitized v1.1.2-compatible topic conversation of exact `totalCount` messages.
 *
 * Layout guarantees for R-23 / P-11 boundary testing (e.g. `totalCount = 501`):
 * - Index 1 (`msg_00001`): User question targeting `bot_alpha` & `bot_beta` (just outside latest-500 window!)
 * - Index 2 (`msg_00002`): `bot_alpha` reply to `msg_00001` (pinned by default so pin-outside/edge is testable)
 * - Index 3 (`msg_00003`): `bot_beta` peer reply to `msg_00001` (same multi-bot turn as `msg_00002`)
 * - Optional active `context_divider` anchor at `anchorAtIndex`
 * - Remaining indices alternate user questions and bot replies deterministically.
 *
 * @param {object} opts
 * @param {string} [opts.chatId]
 * @param {number} opts.totalCount
 * @param {number} [opts.anchorAtIndex] 1-based index to place an active meeting-report anchor
 * @param {number[]} [opts.pinnedIndices] 1-based indices to mark `pinned: true`
 * @param {string[]} [opts.recipientBotIds]
 */
export function buildSyntheticTopicHistory(opts) {
  const chatId = opts.chatId || "req:grp_default:proj_demo:req_m1";
  const totalCount = opts.totalCount;
  const bots = opts.recipientBotIds || ["bot_alpha", "bot_beta"];
  const pinnedSet = new Set(opts.pinnedIndices || [1]);
  const anchorAtIndex = opts.anchorAtIndex ?? 0;

  const out = [];
  let currentPromptId = "";

  for (let i = 1; i <= totalCount; i += 1) {
    const pad = String(i).padStart(5, "0");
    const id = `msg_${pad}`;
    const createdAt = deterministicIsoAt(i);

    if (anchorAtIndex > 0 && i === anchorAtIndex) {
      out.push({
        id,
        kind: "context_divider",
        chatId,
        senderType: "system",
        senderName: "System",
        text: `Report (${i - 1} messages)`,
        summary: `## Synthetic Anchor Summary at #${i}\n- Key baseline decision preserved for #1..#${i - 1}.`,
        summaryMode: "meeting_report",
        useAsContextAnchor: true,
        compactedCount: i - 1,
        compactedByBotId: bots[0],
        compactedAt: createdAt,
        createdAt,
      });
      currentPromptId = "";
      continue;
    }

    // First 3 messages always form a 2-bot comparison turn (User #1 -> Bot A #2 -> Bot B #3)
    if (i === 1) {
      currentPromptId = id;
      out.push({
        id,
        chatId,
        senderType: "user",
        senderName: "You",
        text: `Question #1 [SYNTHETIC_Q1_MARKER]: Compare cursor pagination strategies.`,
        apiRecipients: [...bots],
        pinned: pinnedSet.has(i) || undefined,
        createdAt,
      });
      continue;
    }
    if (i === 2 && totalCount >= 3) {
      out.push({
        id,
        chatId,
        botId: bots[0],
        senderType: "bot",
        senderName: "AlphaBot",
        text: `Alpha reply #2 [SYNTHETIC_ALPHA_R1]: Use composite (created_at, id) keyset pagination.`,
        triggerMessageId: currentPromptId,
        pinned: pinnedSet.has(i) || undefined,
        createdAt,
      });
      continue;
    }
    if (i === 3 && totalCount >= 3) {
      out.push({
        id,
        chatId,
        botId: bots[1 % bots.length],
        senderType: "bot",
        senderName: "BetaBot",
        text: `Beta reply #3 [SYNTHETIC_BETA_R1]: Avoid OFFSET on large SQLite tables.`,
        triggerMessageId: currentPromptId,
        pinned: pinnedSet.has(i) || undefined,
        createdAt,
      });
      continue;
    }

    const isUserTurn = i % 2 === 0;
    if (isUserTurn) {
      currentPromptId = id;
      out.push({
        id,
        chatId,
        senderType: "user",
        senderName: "You",
        text: `Synthetic user prompt #${i} for topic ${chatId}`,
        apiRecipients: [...bots],
        pinned: pinnedSet.has(i) || undefined,
        createdAt,
      });
    } else {
      const botIdx = Math.floor(i / 2) % bots.length;
      const botId = bots[botIdx];
      out.push({
        id,
        chatId,
        botId,
        senderType: "bot",
        senderName: botId === "bot_alpha" ? "AlphaBot" : "BetaBot",
        text: `Synthetic bot answer #${i} from ${botId}`,
        triggerMessageId: currentPromptId || undefined,
        pinned: pinnedSet.has(i) || undefined,
        createdAt,
      });
    }
  }

  return out;
}

/**
 * Builds StoredMessageDTO rows, optionally injecting deterministic JSON corruption on specified 1-based indices
 * to simulate degraded legacy/disk payloads (BASE-01 / BASE-02 R-24).
 *
 * @param {Array<any>} messages
 * @param {number[]} [corruptIndices] 1-based indices whose `payload_json` is malformed
 */
export function toStoredMessageDtos(messages, corruptIndices = []) {
  const corruptSet = new Set(corruptIndices);
  return messages.map((m, idx) => ({
    id: m.id,
    chat_id: m.chatId,
    bot_id: m.botId || "",
    seq_id: m.seqId || 0,
    sender_type: m.senderType,
    sender_name: m.senderName,
    text: m.text,
    payload_json: corruptSet.has(idx + 1)
      ? `{"id":"${m.id}","corrupted_unterminated":`
      : JSON.stringify(m),
    created_at: m.createdAt,
  }));
}

/**
 * Builds an identical-timestamp cross-page sample (R-25) with deterministic out-of-order insertion
 * (simulating multi-device sync arrival order).
 *
 * @param {object} [opts]
 * @param {string} [opts.chatId]
 * @param {number} [opts.sameTimestampCount]
 * @param {string} [opts.sharedTimestamp]
 */
export function buildSameTimestampCrossPageSample(opts = {}) {
  const chatId = opts.chatId || "req:grp_default:proj_demo:req_r25";
  const count = opts.sameTimestampCount ?? 25;
  const sharedTimestamp = opts.sharedTimestamp || "2026-12-20T08:00:00.000Z";

  const canonical = [];
  for (let i = 1; i <= count; i += 1) {
    const id = `same_ts_${String(i).padStart(3, "0")}`;
    canonical.push({
      id,
      chatId,
      botId: i % 2 === 0 ? "bot_alpha" : "",
      senderType: i % 2 === 0 ? "bot" : "user",
      senderName: i % 2 === 0 ? "AlphaBot" : "You",
      text: `Same-timestamp message ${i} of ${count}`,
      apiRecipients: i % 2 !== 0 ? ["bot_alpha"] : undefined,
      createdAt: sharedTimestamp,
    });
  }

  // Deterministic permutation (stride 7 mod count) to verify insertion/rowid independence
  const shuffledForInsertion = [];
  const step = 7;
  let pos = 0;
  const used = new Set();
  while (shuffledForInsertion.length < canonical.length) {
    while (used.has(pos)) {
      pos = (pos + 1) % canonical.length;
    }
    used.add(pos);
    shuffledForInsertion.push(canonical[pos]);
    pos = (pos + step) % canonical.length;
  }

  return { canonical, shuffledForInsertion, sharedTimestamp, chatId };
}
