import type { UiLocale } from "@/types/workbench";
import { zhCN } from "./zh-CN.ts";
import { en } from "./en.ts";

export type I18nKey = keyof typeof zhCN;

export const I18N_DICTIONARIES: Record<UiLocale, Record<I18nKey, string>> = {
  "zh-CN": zhCN,
  en,
};

export function translate(
  locale: UiLocale,
  key: I18nKey,
  params?: Record<string, string | number>,
): string {
  const dict = I18N_DICTIONARIES[locale] ?? zhCN;
  let text = dict[key] ?? zhCN[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

const DEFAULT_GROUP_BUILTIN_NAMES = new Set(["", "群聊", "默认群组", "Group Chats"]);

export function displayGroupName(
  group: { id?: string; name?: string } | null | undefined,
  locale: UiLocale = "zh-CN",
): string {
  const raw = (group?.name || "").trim();
  if (!group) return translate(locale, "sidebar.groupChats");
  if (group.id === "default" && DEFAULT_GROUP_BUILTIN_NAMES.has(raw)) {
    return translate(locale, "sidebar.groupChats");
  }
  return raw || translate(locale, "sidebar.groupChats");
}
