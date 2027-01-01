import { groupMessagesForDisplay } from "./compare.ts";
import { isPeerReviewCardMessage } from "./replyVersions.ts";
import type {
  ChatExportTopicManifest,
  ChatMessage,
  ChatOutlineNode,
  ExportSnapshotManifest,
  MessageCursor,
  MessagePageMode,
} from "../types/workbench.ts";

export const INITIAL_CHAT_WINDOW_LIMIT = 500;
export const CHAT_PAGE_STEP_LIMIT = 200;
export const LOCATE_WINDOW_RADIUS = 100;
export const COMPLETE_READ_BATCH_LIMIT = 500;

export interface StoredMessageDTO {
  id: string;
  chat_id: string;
  bot_id: string;
  seq_id: number;
  sender_type: string;
  sender_name: string;
  text: string;
  payload_json: string;
  created_at: string;
}

export interface RawStoredMessagePage {
  messages: StoredMessageDTO[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  oldestCursor: MessageCursor | null;
  newestCursor: MessageCursor | null;
}

export interface RawStoredLocateWindow {
  found: boolean;
  page: RawStoredMessagePage;
}

export interface DegradedMessageRecord {
  id: string;
  reason: string;
}

export interface ParsedMessagePage {
  messages: ChatMessage[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  oldestCursor: MessageCursor | null;
  newestCursor: MessageCursor | null;
  degradedRecords: DegradedMessageRecord[];
}

export interface ChatWindowState {
  loaded: boolean;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  oldestCursor: MessageCursor | null;
  newestCursor: MessageCursor | null;
  loadingBefore: boolean;
  loadingAfter: boolean;
  degradedCount: number;
}

export type LocateMessageOutcome =
  | { status: "in_window" }
  | { status: "loaded_around"; page: ParsedMessagePage }
  | { status: "not_found" }
  | { status: "error"; error: string };

export interface CompleteChatReadResult {
  messages: ChatMessage[];
  degradedRecords: DegradedMessageRecord[];
  upperBound: MessageCursor | null;
  batchCount: number;
}

export interface QueryMessagesPageParams {
  mode?: MessagePageMode;
  limit?: number;
  cursor?: MessageCursor | null;
  upperBound?: MessageCursor | null;
}

export type MessagePageReader = (
  chatId: string,
  params?: QueryMessagesPageParams,
) => Promise<ParsedMessagePage>;

export function makeMessageCursor(msg: Pick<ChatMessage, "id" | "createdAt">): MessageCursor {
  return {
    createdAt: msg.createdAt,
    id: msg.id,
  };
}

/**
 * Deterministic total ordering over `(createdAt, id)` matching SQLite `ORDER BY created_at ASC, id ASC`.
 * Never relies on SQLite internal `rowid` so multi-device sync order is 100% invariant (R-25).
 */
export function compareMessageCursor(a: MessageCursor, b: MessageCursor): number {
  if (a.createdAt < b.createdAt) return -1;
  if (a.createdAt > b.createdAt) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

export function compareMessagesByOrder(
  a: Pick<ChatMessage, "id" | "createdAt">,
  b: Pick<ChatMessage, "id" | "createdAt">,
): number {
  if (a.createdAt < b.createdAt) return -1;
  if (a.createdAt > b.createdAt) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

export function sortAndDedupeMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const m of messages) {
    if (!m || !m.id) continue;
    byId.set(m.id, m);
  }
  return Array.from(byId.values()).sort(compareMessagesByOrder);
}

export function parseStoredMessageDto(row: StoredMessageDTO): {
  message: ChatMessage;
  degraded?: DegradedMessageRecord;
} {
  try {
    const parsed = JSON.parse(row.payload_json) as ChatMessage;
    if (parsed && typeof parsed === "object" && typeof parsed.id === "string") {
      return {
        message: {
          ...parsed,
          id: parsed.id || row.id,
          chatId: parsed.chatId || row.chat_id,
          createdAt: parsed.createdAt || row.created_at,
        },
      };
    }
    return {
      message: {
        id: row.id,
        chatId: row.chat_id,
        botId: row.bot_id || undefined,
        seqId: row.seq_id || undefined,
        senderType: (row.sender_type as ChatMessage["senderType"]) || "bot",
        senderName: row.sender_name,
        text: row.text,
        createdAt: row.created_at,
      },
      degraded: {
        id: row.id,
        reason: "invalid_payload_shape",
      },
    };
  } catch (err) {
    return {
      message: {
        id: row.id,
        chatId: row.chat_id,
        botId: row.bot_id || undefined,
        seqId: row.seq_id || undefined,
        senderType: (row.sender_type as ChatMessage["senderType"]) || "bot",
        senderName: row.sender_name,
        text: row.text,
        createdAt: row.created_at,
      },
      degraded: {
        id: row.id,
        reason: err instanceof Error ? err.message : "json_parse_failed",
      },
    };
  }
}

export function parseStoredMessagePage(raw: RawStoredMessagePage): ParsedMessagePage {
  const messages: ChatMessage[] = [];
  const degradedRecords: DegradedMessageRecord[] = [];
  for (const row of raw.messages) {
    const res = parseStoredMessageDto(row);
    messages.push(res.message);
    if (res.degraded) {
      degradedRecords.push(res.degraded);
    }
  }
  const oldestCursor =
    raw.oldestCursor ?? (messages.length > 0 ? makeMessageCursor(messages[0]) : null);
  const newestCursor =
    raw.newestCursor ??
    (messages.length > 0 ? makeMessageCursor(messages[messages.length - 1]) : null);
  return {
    messages,
    hasMoreBefore: Boolean(raw.hasMoreBefore),
    hasMoreAfter: Boolean(raw.hasMoreAfter),
    oldestCursor,
    newestCursor,
    degradedRecords,
  };
}

export function createEmptyChatWindowState(): ChatWindowState {
  return {
    loaded: false,
    hasMoreBefore: false,
    hasMoreAfter: false,
    oldestCursor: null,
    newestCursor: null,
    loadingBefore: false,
    loadingAfter: false,
    degradedCount: 0,
  };
}

export function buildWindowStateFromPage(page: ParsedMessagePage): ChatWindowState {
  const sorted = sortAndDedupeMessages(page.messages);
  return {
    loaded: true,
    hasMoreBefore: page.hasMoreBefore,
    hasMoreAfter: page.hasMoreAfter,
    oldestCursor: sorted.length > 0 ? makeMessageCursor(sorted[0]) : null,
    newestCursor: sorted.length > 0 ? makeMessageCursor(sorted[sorted.length - 1]) : null,
    loadingBefore: false,
    loadingAfter: false,
    degradedCount: page.degradedRecords.length,
  };
}

export function mergeOlderPageIntoWindow(
  currentMessages: readonly ChatMessage[],
  currentState: ChatWindowState,
  olderPage: ParsedMessagePage,
): { messages: ChatMessage[]; state: ChatWindowState; addedCount: number } {
  const prevIds = new Set(currentMessages.map((m) => m.id));
  let addedCount = 0;
  for (const m of olderPage.messages) {
    if (!prevIds.has(m.id)) addedCount += 1;
  }
  const merged = sortAndDedupeMessages([...olderPage.messages, ...currentMessages]);
  return {
    messages: merged,
    addedCount,
    state: {
      loaded: true,
      hasMoreBefore: olderPage.hasMoreBefore,
      hasMoreAfter: currentState.hasMoreAfter,
      oldestCursor: merged.length > 0 ? makeMessageCursor(merged[0]) : null,
      newestCursor: merged.length > 0 ? makeMessageCursor(merged[merged.length - 1]) : null,
      loadingBefore: false,
      loadingAfter: currentState.loadingAfter,
      degradedCount: currentState.degradedCount + olderPage.degradedRecords.length,
    },
  };
}

export function mergeNewerPageIntoWindow(
  currentMessages: readonly ChatMessage[],
  currentState: ChatWindowState,
  newerPage: ParsedMessagePage,
): { messages: ChatMessage[]; state: ChatWindowState; addedCount: number } {
  const prevIds = new Set(currentMessages.map((m) => m.id));
  let addedCount = 0;
  for (const m of newerPage.messages) {
    if (!prevIds.has(m.id)) addedCount += 1;
  }
  const merged = sortAndDedupeMessages([...currentMessages, ...newerPage.messages]);
  return {
    messages: merged,
    addedCount,
    state: {
      loaded: true,
      hasMoreBefore: currentState.hasMoreBefore,
      hasMoreAfter: newerPage.hasMoreAfter,
      oldestCursor: merged.length > 0 ? makeMessageCursor(merged[0]) : null,
      newestCursor: merged.length > 0 ? makeMessageCursor(merged[merged.length - 1]) : null,
      loadingBefore: currentState.loadingBefore,
      loadingAfter: false,
      degradedCount: currentState.degradedCount + newerPage.degradedRecords.length,
    },
  };
}

export function mergeLocatedPageIntoWindow(
  currentMessages: readonly ChatMessage[],
  currentState: ChatWindowState,
  locatedPage: ParsedMessagePage,
): { messages: ChatMessage[]; state: ChatWindowState; detached: boolean } {
  if (!currentState.loaded || currentMessages.length === 0 || locatedPage.messages.length === 0) {
    const state = buildWindowStateFromPage(locatedPage);
    return {
      messages: sortAndDedupeMessages(locatedPage.messages),
      state,
      detached: state.hasMoreAfter,
    };
  }

  const curOldest = makeMessageCursor(currentMessages[0]);
  const curNewest = makeMessageCursor(currentMessages[currentMessages.length - 1]);
  const locOldest = makeMessageCursor(locatedPage.messages[0]);
  const locNewest = makeMessageCursor(locatedPage.messages[locatedPage.messages.length - 1]);

  // Overlaps or touches with no unbridged gap between the two ranges
  const overlaps =
    compareMessageCursor(locNewest, curOldest) >= 0 &&
    compareMessageCursor(locOldest, curNewest) <= 0;
  const bothReachTail = !locatedPage.hasMoreAfter && !currentState.hasMoreAfter;

  if (overlaps || bothReachTail) {
    const merged = sortAndDedupeMessages([...locatedPage.messages, ...currentMessages]);
    const hasMoreBefore =
      compareMessageCursor(locOldest, curOldest) <= 0
        ? locatedPage.hasMoreBefore
        : currentState.hasMoreBefore;
    const hasMoreAfter =
      compareMessageCursor(locNewest, curNewest) >= 0
        ? locatedPage.hasMoreAfter
        : currentState.hasMoreAfter;
    return {
      messages: merged,
      detached: hasMoreAfter,
      state: {
        loaded: true,
        hasMoreBefore,
        hasMoreAfter,
        oldestCursor: merged.length > 0 ? makeMessageCursor(merged[0]) : null,
        newestCursor: merged.length > 0 ? makeMessageCursor(merged[merged.length - 1]) : null,
        loadingBefore: false,
        loadingAfter: false,
        degradedCount: currentState.degradedCount + locatedPage.degradedRecords.length,
      },
    };
  }

  // Detached jump (e.g. jumping to #50 in a 10,000-message topic while tail was #9501..#10000)
  const sorted = sortAndDedupeMessages(locatedPage.messages);
  return {
    messages: sorted,
    detached: locatedPage.hasMoreAfter,
    state: buildWindowStateFromPage(locatedPage),
  };
}

/**
 * Safely applies a live incoming or synced message to the in-memory display window without
 * creating gaps across unloaded boundaries (`hasMoreBefore` / `hasMoreAfter`).
 */
export function applyLiveUpsertToWindow(
  currentMessages: readonly ChatMessage[],
  currentState: ChatWindowState,
  incoming: ChatMessage,
): { messages: ChatMessage[]; state: ChatWindowState; insertedOrUpdated: boolean } {
  const existingIdx = currentMessages.findIndex((m) => m.id === incoming.id);
  if (existingIdx >= 0) {
    const next = [...currentMessages];
    next[existingIdx] = incoming;
    const sorted = sortAndDedupeMessages(next);
    return {
      messages: sorted,
      insertedOrUpdated: true,
      state: {
        ...currentState,
        loaded: true,
        oldestCursor: sorted.length > 0 ? makeMessageCursor(sorted[0]) : null,
        newestCursor: sorted.length > 0 ? makeMessageCursor(sorted[sorted.length - 1]) : null,
      },
    };
  }

  if (currentMessages.length === 0) {
    if (currentState.hasMoreBefore || currentState.hasMoreAfter) {
      return { messages: [], state: currentState, insertedOrUpdated: false };
    }
    const cursor = makeMessageCursor(incoming);
    return {
      messages: [incoming],
      insertedOrUpdated: true,
      state: {
        ...currentState,
        loaded: true,
        oldestCursor: cursor,
        newestCursor: cursor,
      },
    };
  }

  const oldest = makeMessageCursor(currentMessages[0]);
  const newest = makeMessageCursor(currentMessages[currentMessages.length - 1]);
  const target = makeMessageCursor(incoming);

  // Older than the loaded window while an unloaded gap exists before `oldest`: keep in DB only
  if (currentState.hasMoreBefore && compareMessageCursor(target, oldest) < 0) {
    return {
      messages: [...currentMessages],
      state: { ...currentState, hasMoreBefore: true },
      insertedOrUpdated: false,
    };
  }

  // Newer than a detached historical window: keep `hasMoreAfter = true` without bridging the gap
  if (currentState.hasMoreAfter && compareMessageCursor(target, newest) > 0) {
    return {
      messages: [...currentMessages],
      state: { ...currentState, hasMoreAfter: true },
      insertedOrUpdated: false,
    };
  }

  const merged = sortAndDedupeMessages([...currentMessages, incoming]);
  return {
    messages: merged,
    insertedOrUpdated: true,
    state: {
      ...currentState,
      loaded: true,
      oldestCursor: makeMessageCursor(merged[0]),
      newestCursor: makeMessageCursor(merged[merged.length - 1]),
    },
  };
}

/**
 * Fixed-boundary complete read across paginated storage batches (BASE-01 / BASE-02).
 * Captures `upperBound` from the latest snapshot record first so concurrent writes cannot
 * shift or duplicate batch boundaries during export, fork, or business verification.
 */
export async function readCompleteChatHistoryWithPager(
  chatId: string,
  queryPage: MessagePageReader,
  batchLimit = COMPLETE_READ_BATCH_LIMIT,
): Promise<CompleteChatReadResult> {
  const cleanChatId = chatId.trim();
  if (!cleanChatId) {
    return { messages: [], degradedRecords: [], upperBound: null, batchCount: 0 };
  }
  const safeBatch = Math.max(1, Math.min(2000, Math.floor(batchLimit)));
  const head = await queryPage(cleanChatId, { mode: "latest", limit: 1 });
  if (head.messages.length === 0 || !head.newestCursor) {
    return { messages: [], degradedRecords: [], upperBound: null, batchCount: 1 };
  }

  const upperBound = head.newestCursor;
  const collected: ChatMessage[] = [];
  const degradedRecords: DegradedMessageRecord[] = [];
  const seenIds = new Set<string>();

  let batchCount = 0;
  let page = await queryPage(cleanChatId, {
    mode: "earliest",
    limit: safeBatch,
    upperBound,
  });
  batchCount += 1;

  while (true) {
    for (const m of page.messages) {
      if (!seenIds.has(m.id)) {
        seenIds.add(m.id);
        collected.push(m);
      }
    }
    for (const d of page.degradedRecords) {
      degradedRecords.push(d);
    }

    if (!page.hasMoreAfter || !page.newestCursor || page.messages.length === 0) {
      break;
    }
    const prevCursor = page.newestCursor;
    page = await queryPage(cleanChatId, {
      mode: "after",
      limit: safeBatch,
      cursor: prevCursor,
      upperBound,
    });
    batchCount += 1;

    // Guard against defective custom pagers that fail to advance cursor
    if (page.newestCursor && compareMessageCursor(page.newestCursor, prevCursor) <= 0) {
      break;
    }
  }

  return {
    messages: collected,
    degradedRecords,
    upperBound,
    batchCount,
  };
}

/**
 * Resolves all sibling bot reply IDs belonging to the same multi-bot turn as `chosenMsgId`
 * across authoritative topic history, independent of UI scroll or virtual slicing (R-23).
 */
export function resolveSameTurnPeerReplyIds(
  authoritativeMessages: readonly ChatMessage[],
  chosenMsgId: string,
  isStandaloneCard?: (msg: ChatMessage) => boolean,
): string[] {
  const active = authoritativeMessages.filter((m) => !m.deletedAt);
  const isStandalone = (m: ChatMessage): boolean =>
    isPeerReviewCardMessage(m) || Boolean(isStandaloneCard?.(m));
  const chosen = active.find((m) => m.id === chosenMsgId);
  if (!chosen || chosen.senderType !== "bot" || isStandalone(chosen)) return [];

  const groups = groupMessagesForDisplay(active, true, isStandalone);
  for (const item of groups) {
    if (item.kind === "compare_group" && item.replies.some((r) => r.id === chosenMsgId)) {
      return item.replies
        .filter((r) => r.id !== chosenMsgId && !isStandalone(r))
        .map((r) => r.id);
    }
  }

  if (chosen.triggerMessageId) {
    return active
      .filter(
        (m) =>
          m.senderType === "bot" &&
          m.kind !== "context_divider" &&
          m.summaryMode !== "meeting_report" &&
          !isStandalone(m) &&
          m.id !== chosenMsgId &&
          m.triggerMessageId === chosen.triggerMessageId,
      )
      .map((m) => m.id);
  }

  return [];
}

function collapseOutlineSnippet(raw: string, maxChars = 120): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, maxChars);
}

export function buildOutlineFromStoredDtos(rows: readonly StoredMessageDTO[]): ChatOutlineNode[] {
  const sorted = [...rows].sort((a, b) =>
    compareMessageCursor(
      { createdAt: a.created_at, id: a.id },
      { createdAt: b.created_at, id: b.id },
    ),
  );
  const out: ChatOutlineNode[] = [];
  for (const row of sorted) {
    const { message } = parseStoredMessageDto(row);
    if (message.deletedAt) continue;
    const kind = message.kind === "context_divider" ? "context_divider" : "message";
    const pinned = Boolean(message.pinned);
    const isOutlineNode = row.sender_type === "user" || kind === "context_divider" || pinned;
    if (!isOutlineNode) continue;
    const rawSnippet =
      kind === "context_divider" && message.summary?.trim()
        ? message.summary
        : message.text || row.text;
    out.push({
      id: row.id,
      chatId: row.chat_id,
      senderType: (row.sender_type as ChatMessage["senderType"]) || "user",
      senderName: row.sender_name,
      botId: row.bot_id || "",
      kind,
      pinned,
      useAsContextAnchor:
        kind === "context_divider" ? message.useAsContextAnchor !== false : false,
      excludeFromContext: Boolean(message.excludeFromContext),
      snippet: collapseOutlineSnippet(rawSnippet, 120),
      createdAt: row.created_at,
    });
  }
  return out;
}

/**
 * In-memory reference implementation of `storage.rs::query_messages_page` for non-Tauri runtimes & Node tests.
 */
export function queryInMemoryStoredPage(
  rows: readonly StoredMessageDTO[],
  params?: QueryMessagesPageParams,
): RawStoredMessagePage {
  const mode: MessagePageMode = params?.mode || "latest";
  const rawLimit = params?.limit ?? INITIAL_CHAT_WINDOW_LIMIT;
  const pageSize = rawLimit <= 0 ? INITIAL_CHAT_WINDOW_LIMIT : Math.max(1, Math.min(2000, rawLimit));
  const cursor = params?.cursor ?? null;
  const upperBound = params?.upperBound ?? null;

  const sortedAll = [...rows].sort((a, b) =>
    compareMessageCursor(
      { createdAt: a.created_at, id: a.id },
      { createdAt: b.created_at, id: b.id },
    ),
  );
  const bounded = upperBound
    ? sortedAll.filter(
        (r) => compareMessageCursor({ createdAt: r.created_at, id: r.id }, upperBound) <= 0,
      )
    : sortedAll;

  let slice: StoredMessageDTO[] = [];
  let hasMoreBefore = false;
  let hasMoreAfter = false;

  if (mode === "latest") {
    hasMoreBefore = bounded.length > pageSize;
    slice = hasMoreBefore ? bounded.slice(bounded.length - pageSize) : [...bounded];
    if (slice.length > 0) {
      const last = slice[slice.length - 1];
      const lastCur = { createdAt: last.created_at, id: last.id };
      hasMoreAfter = bounded.some(
        (r) => compareMessageCursor({ createdAt: r.created_at, id: r.id }, lastCur) > 0,
      );
    }
  } else if (mode === "before") {
    if (!cursor) throw new Error("missing cursor for 'before' mode");
    const older = bounded.filter(
      (r) => compareMessageCursor({ createdAt: r.created_at, id: r.id }, cursor) < 0,
    );
    hasMoreBefore = older.length > pageSize;
    slice = hasMoreBefore ? older.slice(older.length - pageSize) : older;
    if (slice.length > 0) {
      const last = slice[slice.length - 1];
      const lastCur = { createdAt: last.created_at, id: last.id };
      hasMoreAfter = bounded.some(
        (r) => compareMessageCursor({ createdAt: r.created_at, id: r.id }, lastCur) > 0,
      );
    } else {
      hasMoreAfter = sortedAll.some(
        (r) => compareMessageCursor({ createdAt: r.created_at, id: r.id }, cursor) >= 0,
      );
    }
  } else if (mode === "earliest") {
    hasMoreAfter = bounded.length > pageSize;
    slice = hasMoreAfter ? bounded.slice(0, pageSize) : [...bounded];
    hasMoreBefore = false;
  } else if (mode === "after") {
    if (!cursor) throw new Error("missing cursor for 'after' mode");
    const newer = bounded.filter(
      (r) => compareMessageCursor({ createdAt: r.created_at, id: r.id }, cursor) > 0,
    );
    hasMoreAfter = newer.length > pageSize;
    slice = hasMoreAfter ? newer.slice(0, pageSize) : newer;
    if (slice.length > 0) {
      const first = slice[0];
      const firstCur = { createdAt: first.created_at, id: first.id };
      hasMoreBefore = sortedAll.some(
        (r) => compareMessageCursor({ createdAt: r.created_at, id: r.id }, firstCur) < 0,
      );
    } else {
      hasMoreBefore = sortedAll.some(
        (r) => compareMessageCursor({ createdAt: r.created_at, id: r.id }, cursor) <= 0,
      );
    }
  } else {
    throw new Error(`unsupported message page mode: ${String(mode)}`);
  }

  return {
    messages: slice,
    hasMoreBefore,
    hasMoreAfter,
    oldestCursor:
      slice.length > 0 ? { createdAt: slice[0].created_at, id: slice[0].id } : null,
    newestCursor:
      slice.length > 0
        ? { createdAt: slice[slice.length - 1].created_at, id: slice[slice.length - 1].id }
        : null,
  };
}

export function locateInMemoryStoredWindow(
  rows: readonly StoredMessageDTO[],
  messageId: string,
  beforeCount = LOCATE_WINDOW_RADIUS,
  afterCount = LOCATE_WINDOW_RADIUS,
): RawStoredLocateWindow {
  const cleanId = messageId.trim();
  if (!cleanId) {
    return {
      found: false,
      page: {
        messages: [],
        hasMoreBefore: false,
        hasMoreAfter: false,
        oldestCursor: null,
        newestCursor: null,
      },
    };
  }
  const sorted = [...rows].sort((a, b) =>
    compareMessageCursor(
      { createdAt: a.created_at, id: a.id },
      { createdAt: b.created_at, id: b.id },
    ),
  );
  const idx = sorted.findIndex((r) => r.id === cleanId);
  if (idx < 0) {
    return {
      found: false,
      page: {
        messages: [],
        hasMoreBefore: false,
        hasMoreAfter: false,
        oldestCursor: null,
        newestCursor: null,
      },
    };
  }
  const bCap = Math.max(0, Math.min(1000, beforeCount));
  const aCap = Math.max(0, Math.min(1000, afterCount));
  const start = Math.max(0, idx - bCap);
  const end = Math.min(sorted.length, idx + 1 + aCap);
  const slice = sorted.slice(start, end);
  return {
    found: true,
    page: {
      messages: slice,
      hasMoreBefore: start > 0,
      hasMoreAfter: end < sorted.length,
      oldestCursor:
        slice.length > 0 ? { createdAt: slice[0].created_at, id: slice[0].id } : null,
      newestCursor:
        slice.length > 0
          ? { createdAt: slice[slice.length - 1].created_at, id: slice[slice.length - 1].id }
          : null,
    },
  };
}

export interface InMemoryExportSnapshotHandle {
  manifest: ExportSnapshotManifest;
  frozenRowsByChat: Map<string, StoredMessageDTO[]>;
}

let nextInMemSnapshotSeq = 1;

export function createInMemoryExportSnapshot(
  chatIds: readonly string[],
  getRowsForChat: (chatId: string) => readonly StoredMessageDTO[],
): InMemoryExportSnapshotHandle {
  const uniqueChats: string[] = [];
  const seen = new Set<string>();
  for (const raw of chatIds) {
    const cid = raw.trim();
    if (cid && !seen.has(cid)) {
      seen.add(cid);
      uniqueChats.push(cid);
    }
  }

  const frozenRowsByChat = new Map<string, StoredMessageDTO[]>();
  const topics: ChatExportTopicManifest[] = [];
  for (const cid of uniqueChats) {
    const sorted = [...getRowsForChat(cid)]
      .map((r) => ({ ...r }))
      .sort((a, b) =>
        compareMessageCursor(
          { createdAt: a.created_at, id: a.id },
          { createdAt: b.created_at, id: b.id },
        ),
      );
    frozenRowsByChat.set(cid, sorted);
    topics.push({
      chatId: cid,
      expectedCount: sorted.length,
      expectedIds: sorted.map((r) => r.id),
      oldestCursor:
        sorted.length > 0 ? { createdAt: sorted[0].created_at, id: sorted[0].id } : null,
      newestCursor:
        sorted.length > 0
          ? {
              createdAt: sorted[sorted.length - 1].created_at,
              id: sorted[sorted.length - 1].id,
            }
          : null,
    });
  }

  return {
    manifest: {
      snapshotId: `mem_snap_${Date.now()}_${nextInMemSnapshotSeq++}`,
      createdAt: new Date().toISOString(),
      topics,
    },
    frozenRowsByChat,
  };
}

export function readInMemoryExportSnapshotPage(
  handle: InMemoryExportSnapshotHandle,
  chatId: string,
  afterCursor?: MessageCursor | null,
  limit = COMPLETE_READ_BATCH_LIMIT,
): RawStoredMessagePage {
  const all = handle.frozenRowsByChat.get(chatId.trim()) || [];
  const pageSize = limit <= 0 ? COMPLETE_READ_BATCH_LIMIT : Math.max(1, Math.min(2000, limit));
  let startIdx = 0;
  if (afterCursor) {
    const foundIdx = all.findIndex(
      (r) => compareMessageCursor({ createdAt: r.created_at, id: r.id }, afterCursor) > 0,
    );
    startIdx = foundIdx >= 0 ? foundIdx : all.length;
  }
  const rem = all.slice(startIdx);
  const hasMoreAfter = rem.length > pageSize;
  const slice = hasMoreAfter ? rem.slice(0, pageSize) : rem;
  return {
    messages: slice,
    hasMoreBefore: startIdx > 0,
    hasMoreAfter,
    oldestCursor:
      slice.length > 0 ? { createdAt: slice[0].created_at, id: slice[0].id } : null,
    newestCursor:
      slice.length > 0
        ? { createdAt: slice[slice.length - 1].created_at, id: slice[slice.length - 1].id }
        : null,
  };
}
