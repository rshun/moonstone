import { msgText } from "../i18n/messages.ts";
import type {
  ApiProfile,
  BotConfig,
  DiscoveredLocalBot,
} from "../types/workbench.ts";

export interface OnboardingCliPreset {
  provider: "codex" | "antigravity" | "opencode" | "grok";
  name: string;
  avatar: string;
  color: string;
  handle: string;
  directMode?: "plan" | "build";
}

export interface OnboardingCloudPreset {
  id: "deepseek" | "anthropic" | "kimi" | "google" | "qwen" | "glm" | "minimax" | "openai";
  provider: "deepseek" | "anthropic" | "compatible";
  name: string;
  avatar: string;
  color: string;
  handle: string;
  defaultModel: string;
  keyEnv: string;
  baseUrl?: string;
  altBaseUrls?: { label: string; url: string }[];
}

export const ONBOARDING_CLI_PRESETS: OnboardingCliPreset[] = [
  {
    provider: "codex",
    name: "Codex",
    avatar: "⚡",
    color: "#10a37f",
    handle: "codex-cli",
    directMode: "plan",
  },
  {
    provider: "antigravity",
    name: "Antigravity",
    avatar: "🚀",
    color: "#3b82f6",
    handle: "antigravity-cli",
    directMode: "plan",
  },
  {
    provider: "opencode",
    name: "OpenCode",
    avatar: "🧩",
    color: "#8b5cf6",
    handle: "opencode-cli",
    directMode: "plan",
  },
  {
    provider: "grok",
    name: "Grok",
    avatar: "🌌",
    color: "#f59e0b",
    handle: "grok-cli",
    directMode: "plan",
  },
];

export const ONBOARDING_CLOUD_PRESETS: OnboardingCloudPreset[] = [
  {
    id: "deepseek",
    provider: "deepseek",
    name: "DeepSeek",
    avatar: "🐋",
    color: "#0ea5e9",
    handle: "deepseek",
    defaultModel: "deepseek-chat",
    keyEnv: "DEEPSEEK_API_KEY",
  },
  {
    id: "anthropic",
    provider: "anthropic",
    name: "Claude",
    avatar: "🧠",
    color: "#d97706",
    handle: "claude",
    defaultModel: "claude-sonnet-4-5",
    keyEnv: "ANTHROPIC_API_KEY",
    baseUrl: "https://api.anthropic.com",
  },
  {
    id: "kimi",
    provider: "compatible",
    name: "Kimi",
    avatar: "🌙",
    color: "#2563eb",
    handle: "kimi",
    defaultModel: "moonshot-v1-auto",
    keyEnv: "MOONSHOT_API_KEY",
    baseUrl: "https://api.moonshot.cn/v1",
    altBaseUrls: [
      { label: "CN (.cn)", url: "https://api.moonshot.cn/v1" },
      { label: "Global (.ai)", url: "https://api.moonshot.ai/v1" },
    ],
  },
  {
    id: "google",
    provider: "compatible",
    name: "Google Gemini",
    avatar: "♊",
    color: "#4285f4",
    handle: "gemini",
    defaultModel: "gemini-2.5-flash",
    keyEnv: "GEMINI_API_KEY",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  {
    id: "qwen",
    provider: "compatible",
    get name() { return msgText("qwen"); },
    avatar: "☁️",
    color: "#6366f1",
    handle: "qwen",
    defaultModel: "qwen-plus",
    keyEnv: "DASHSCOPE_API_KEY",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    altBaseUrls: [
      { label: "CN", url: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
      { label: "Intl", url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
    ],
  },
  {
    id: "glm",
    provider: "compatible",
    name: "GLM",
    avatar: "🔮",
    color: "#3b82f6",
    handle: "glm",
    defaultModel: "glm-4-plus",
    keyEnv: "ZHIPU_API_KEY",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
  },
  {
    id: "minimax",
    provider: "compatible",
    name: "MiniMax",
    avatar: "🐚",
    color: "#ec4899",
    handle: "minimax",
    defaultModel: "MiniMax-M2",
    keyEnv: "MINIMAX_API_KEY",
    baseUrl: "https://api.minimaxi.com/v1",
    altBaseUrls: [
      { label: "CN (minimaxi.com)", url: "https://api.minimaxi.com/v1" },
      { label: "Global (minimax.io)", url: "https://api.minimax.io/v1" },
    ],
  },
  {
    id: "openai",
    provider: "compatible",
    name: "OpenAI",
    avatar: "🤖",
    color: "#4f8cff",
    handle: "openai",
    defaultModel: "gpt-4o-mini",
    keyEnv: "OPENAI_API_KEY",
    baseUrl: "https://api.openai.com/v1",
  },
];

export const COMPATIBLE_VENDOR_PRESETS: OnboardingCloudPreset[] = ONBOARDING_CLOUD_PRESETS.filter(
  (p) => p.provider === "compatible",
);

export function findCompatibleVendorPresetByUrl(
  baseUrl?: string | null,
): OnboardingCloudPreset | undefined {
  const clean = (baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
  if (!clean) return undefined;
  return COMPATIBLE_VENDOR_PRESETS.find((p) => {
    if ((p.baseUrl || "").trim().replace(/\/+$/, "").toLowerCase() === clean) return true;
    return Boolean(
      p.altBaseUrls?.some((alt) => alt.url.trim().replace(/\/+$/, "").toLowerCase() === clean),
    );
  });
}

export function shouldAutoOpenOnboarding(input: {
  botsCount: number;
  onboardingCompleted?: boolean;
}): boolean {
  return input.botsCount === 0 && input.onboardingCompleted !== true;
}

export function dedupeBotHandle(desired: string, existingHandles: Iterable<string>): string {
  const base =
    desired
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "ai-bot";
  const taken = new Set<string>();
  for (const h of existingHandles) {
    const clean = h.trim().toLowerCase();
    if (clean) taken.add(clean);
  }
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

export function isProviderAlreadyAdded(
  provider: ApiProfile["provider"],
  existingBots: BotConfig[],
  baseUrl?: string,
  altUrls?: string[],
): boolean {
  const candidates = new Set<string>();
  if (baseUrl?.trim()) {
    candidates.add(baseUrl.trim().replace(/\/+$/, "").toLowerCase());
  }
  for (const alt of altUrls || []) {
    if (alt.trim()) {
      candidates.add(alt.trim().replace(/\/+$/, "").toLowerCase());
    }
  }
  return existingBots.some((b) => {
    if (!b.api || b.api.provider !== provider) return false;
    if (provider === "compatible" && candidates.size > 0) {
      const existingUrl = (b.api.baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
      return candidates.has(existingUrl);
    }
    return true;
  });
}

export function isLocalInstanceAlreadyAdded(
  inst: DiscoveredLocalBot,
  existingBots: BotConfig[],
): boolean {
  return existingBots.some(
    (b) =>
      !b.api &&
      ((b.managedId && b.managedId === inst.id) ||
        ((b.host || "127.0.0.1") === (inst.host || "127.0.0.1") && b.port === inst.port)),
  );
}
