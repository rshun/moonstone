import type { SearchHit } from "@/types/workbench";

export interface SearchSnippetSegment {
  text: string;
  hit: boolean;
}

export type SearchKindFilter = "all" | "reports" | "pinned";

export interface SearchFilterOptions {
  projectChatIds?: Set<string> | null;
  botId?: string;
  kind?: SearchKindFilter;
}

/**
 * Extracts a centered snippet around the first case-insensitive match of `query`
 * and splits it into plain / highlighted segments (XSS-safe, no v-html needed).
 */
export function buildSearchSnippetSegments(
  rawText: string,
  query: string,
  maxLen = 180,
): SearchSnippetSegment[] {
  const clean = (rawText || "").replace(/\s+/g, " ").trim();
  const q = (query || "").trim();
  if (!clean) return [];
  if (!q) {
    return [{ text: clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean, hit: false }];
  }

  const lower = clean.toLowerCase();
  const lowerQ = q.toLowerCase();
  const firstIdx = lower.indexOf(lowerQ);

  let windowText = clean;
  if (clean.length > maxLen) {
    if (firstIdx < 0) {
      windowText = `${clean.slice(0, maxLen)}…`;
    } else {
      const lead = Math.max(24, Math.floor((maxLen - q.length) / 3));
      const start = Math.max(0, firstIdx - lead);
      const end = Math.min(clean.length, start + maxLen);
      const prefix = start > 0 ? "…" : "";
      const suffix = end < clean.length ? "…" : "";
      windowText = `${prefix}${clean.slice(start, end)}${suffix}`;
    }
  }

  const lowerWin = windowText.toLowerCase();
  const segments: SearchSnippetSegment[] = [];
  let cursor = 0;
  while (cursor < windowText.length) {
    const idx = lowerWin.indexOf(lowerQ, cursor);
    if (idx < 0) {
      segments.push({ text: windowText.slice(cursor), hit: false });
      break;
    }
    if (idx > cursor) {
      segments.push({ text: windowText.slice(cursor, idx), hit: false });
    }
    segments.push({ text: windowText.slice(idx, idx + q.length), hit: true });
    cursor = idx + q.length;
  }
  return segments;
}

export function filterSearchHits(
  hits: SearchHit[],
  opts: SearchFilterOptions,
): SearchHit[] {
  const { projectChatIds, botId, kind = "all" } = opts;
  return hits.filter((hit) => {
    if (projectChatIds && !projectChatIds.has(hit.chat_id)) {
      return false;
    }
    if (botId && hit.bot_id !== botId) {
      return false;
    }
    if (kind === "reports" && !hit.is_report) {
      return false;
    }
    if (kind === "pinned" && !hit.pinned) {
      return false;
    }
    return true;
  });
}
