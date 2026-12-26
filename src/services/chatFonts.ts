import type { SystemFontInfo } from "@/types/workbench";

export const DEFAULT_CHAT_FONT_STACK =
  '"Plus Jakarta Sans", "Segoe UI Variable Text", "Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", sans-serif';

export const FIXED_CODE_MONO_FONT_STACK =
  '"JetBrains Mono", "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

const SAFE_FALLBACK_TAIL =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", sans-serif';

export interface BuiltinChatFontPreset {
  readonly id: "default" | "modern-sans" | "serif" | "wenkai" | "mono";
  readonly selectionValue: string;
  readonly cssStack: string;
}

export const BUILTIN_CHAT_FONT_PRESETS: readonly BuiltinChatFontPreset[] = Object.freeze([
  {
    id: "default",
    selectionValue: "default",
    cssStack: DEFAULT_CHAT_FONT_STACK,
  },
  {
    id: "modern-sans",
    selectionValue: "preset:modern-sans",
    cssStack:
      '"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Source Han Sans SC", "Noto Sans CJK SC", "Microsoft YaHei UI", "Segoe UI", sans-serif',
  },
  {
    id: "serif",
    selectionValue: "preset:serif",
    cssStack:
      '"Georgia", "Charter", "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "STSong", "SimSun", serif',
  },
  {
    id: "wenkai",
    selectionValue: "preset:wenkai",
    cssStack:
      '"LXGW WenKai", "LXGW WenKai Screen", "Kaiti SC", "STKaiti", "KaiTi", serif',
  },
  {
    id: "mono",
    selectionValue: "preset:mono",
    cssStack:
      '"JetBrains Mono", "Cascadia Code", "Sarasa Mono SC", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Consolas, "Microsoft YaHei UI", monospace',
  },
]);

/**
 * Strips quotes, semicolons, braces, slashes, angle brackets, and control characters
 * so arbitrary OS or user-typed font names can never inject unexpected CSS rules.
 */
export function sanitizeCssFontFamilyName(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F"'`;{}<>\\/]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length > 96) return "";
  if (cleaned.startsWith(".") || cleaned.startsWith("@") || cleaned.startsWith("#")) {
    return "";
  }
  return cleaned;
}

export function normalizeChatFontSelection(raw: string | null | undefined): string {
  const trimmed = (raw || "").trim();
  if (!trimmed || trimmed === "default" || trimmed === "preset:default") {
    return "default";
  }
  const matchedPreset = BUILTIN_CHAT_FONT_PRESETS.find((p) => p.selectionValue === trimmed);
  if (matchedPreset) {
    return matchedPreset.selectionValue;
  }
  const rawSys = trimmed.startsWith("system:") ? trimmed.slice("system:".length) : trimmed;
  const cleanFamily = sanitizeCssFontFamilyName(rawSys);
  return cleanFamily ? `system:${cleanFamily}` : "default";
}

export function extractSystemFontFamily(selection: string | null | undefined): string | null {
  const norm = normalizeChatFontSelection(selection);
  if (!norm.startsWith("system:")) return null;
  const clean = sanitizeCssFontFamilyName(norm.slice("system:".length));
  return clean || null;
}

export function resolveChatFontCssStack(
  selection: string | null | undefined,
  systemFonts?: readonly SystemFontInfo[],
): string {
  const norm = normalizeChatFontSelection(selection);
  const preset = BUILTIN_CHAT_FONT_PRESETS.find((p) => p.selectionValue === norm);
  if (preset) {
    return preset.cssStack;
  }
  const family = extractSystemFontFamily(norm);
  if (!family) {
    return DEFAULT_CHAT_FONT_STACK;
  }
  const lower = family.toLowerCase();
  const matched = (systemFonts ?? []).find(
    (f) =>
      f.family.toLowerCase() === lower ||
      (f.localizedName && f.localizedName.toLowerCase() === lower),
  );
  const parts: string[] = [];
  const primaryClean = sanitizeCssFontFamilyName(matched?.family || family);
  if (primaryClean) {
    parts.push(`"${primaryClean}"`);
  }
  const localizedClean = sanitizeCssFontFamilyName(matched?.localizedName);
  if (localizedClean && localizedClean.toLowerCase() !== primaryClean.toLowerCase()) {
    parts.push(`"${localizedClean}"`);
  }
  if (parts.length === 0) {
    return DEFAULT_CHAT_FONT_STACK;
  }
  return `${parts.join(", ")}, ${SAFE_FALLBACK_TAIL}`;
}

export function formatSystemFontDisplayLabel(font: SystemFontInfo): string {
  const fam = sanitizeCssFontFamilyName(font.family);
  const loc = sanitizeCssFontFamilyName(font.localizedName);
  if (loc && fam && loc.toLowerCase() !== fam.toLowerCase()) {
    return `${loc} (${fam})`;
  }
  return fam || loc || "";
}

export function filterSystemFonts(
  fonts: readonly SystemFontInfo[],
  query: string,
): SystemFontInfo[] {
  const q = (query || "").trim().toLowerCase();
  if (!q) return [...fonts];
  return fonts.filter((f) => {
    const fam = (f.family || "").toLowerCase();
    const loc = (f.localizedName || "").toLowerCase();
    return fam.includes(q) || loc.includes(q);
  });
}
