import { computed } from "vue";
import type { UiLocale } from "@/types/workbench";
import { displayGroupName as formatGroupName, translate, type I18nKey } from "./core";

export type { I18nKey };

import { currentLocale } from "./messages";
export { currentLocale };

export function setLocale(locale: UiLocale): void {
  currentLocale.value = locale === "en" ? "en" : "zh-CN";
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("lang", currentLocale.value);
  }
}

export function t(key: I18nKey, params?: Record<string, string | number>): string {
  return translate(currentLocale.value, key, params);
}

export function displayGroupName(group: { id?: string; name?: string } | null | undefined): string {
  return formatGroupName(group, currentLocale.value);
}

export function useI18n() {
  return {
    locale: computed(() => currentLocale.value),
    t,
    displayGroupName,
    setLocale,
  };
}
