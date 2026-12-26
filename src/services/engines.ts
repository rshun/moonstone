import { createId, dmChatId } from "../utils/id.ts";
import { effectiveAuthMode, isDirect, isDirectModelDefault, isLocalModelProvider } from "./apiChat.ts";
import {
  dedupeBotHandle,
  findCompatibleVendorPresetByUrl,
} from "./onboarding.ts";
import type {
  ApiProfile,
  BotConfig,
  EngineProviderConfig,
  EngineTabCategory,
  ProjectItem,
  ReasoningEffort,
} from "../types/workbench.ts";

/** Special sentinel representing a Direct CLI's native default model (`api.model === ""`). */
export const CLI_DEFAULT_MODEL_KEY = "__cli_default__";

export interface BuiltinEnginePreset {
  id: string;
  tab: EngineTabCategory;
  provider: ApiProfile["provider"];
  name: string;
  avatar: string;
  color: string;
  handlePrefix: string;
  authMode?: "stored" | "env" | "none";
  keyEnv?: string;
  baseUrl?: string;
  altBaseUrls?: { label: string; url: string }[];
  directMode?: "plan" | "build";
  suggestedModels: string[];
}

export const BUILTIN_ENGINE_PRESETS: readonly BuiltinEnginePreset[] = [
  // --- Tab 1: 模型 (Local Direct CLIs & Local Keyless Model Services) ---
  {
    id: "antigravity",
    tab: "models",
    provider: "antigravity",
    name: "Antigravity",
    avatar: "🚀",
    color: "#3b82f6",
    handlePrefix: "agy",
    directMode: "plan",
    suggestedModels: [],
  },
  {
    id: "codex",
    tab: "models",
    provider: "codex",
    name: "Codex",
    avatar: "⚡",
    color: "#10a37f",
    handlePrefix: "codex",
    directMode: "plan",
    suggestedModels: [],
  },
  {
    id: "opencode",
    tab: "models",
    provider: "opencode",
    name: "OpenCode",
    avatar: "🧩",
    color: "#8b5cf6",
    handlePrefix: "opencode",
    directMode: "plan",
    suggestedModels: [],
  },
  {
    id: "grok",
    tab: "models",
    provider: "grok",
    name: "Grok CLI",
    avatar: "🌌",
    color: "#f59e0b",
    handlePrefix: "grok",
    directMode: "plan",
    suggestedModels: [],
  },
  {
    id: "ollama",
    tab: "models",
    provider: "ollama",
    name: "Ollama",
    avatar: "🦙",
    color: "#0d9488",
    handlePrefix: "ollama",
    authMode: "none",
    baseUrl: "http://127.0.0.1:11434/v1",
    suggestedModels: [],
  },
  {
    id: "lmstudio",
    tab: "models",
    provider: "lmstudio",
    name: "LM Studio",
    avatar: "🧪",
    color: "#6366f1",
    handlePrefix: "lmstudio",
    authMode: "none",
    baseUrl: "http://127.0.0.1:1234/v1",
    suggestedModels: [],
  },

  // --- Tab 2: API (Cloud Official & Compatible Providers) ---
  {
    id: "deepseek",
    tab: "api",
    provider: "deepseek",
    name: "DeepSeek",
    avatar: "🐋",
    color: "#0ea5e9",
    handlePrefix: "deepseek",
    authMode: "stored",
    keyEnv: "DEEPSEEK_API_KEY",
    baseUrl: "https://api.deepseek.com",
    suggestedModels: ["deepseek-chat", "deepseek-reasoner"],
  },
  {
    id: "anthropic",
    tab: "api",
    provider: "anthropic",
    name: "Claude",
    avatar: "🧠",
    color: "#d97706",
    handlePrefix: "claude",
    authMode: "stored",
    keyEnv: "ANTHROPIC_API_KEY",
    baseUrl: "https://api.anthropic.com",
    suggestedModels: ["claude-sonnet-4-5", "claude-opus-4-5", "claude-haiku-3-5"],
  },
  {
    id: "openai",
    tab: "api",
    provider: "compatible",
    name: "OpenAI",
    avatar: "🤖",
    color: "#10a37f",
    handlePrefix: "openai",
    authMode: "stored",
    keyEnv: "OPENAI_API_KEY",
    baseUrl: "https://api.openai.com/v1",
    suggestedModels: ["gpt-5", "gpt-4o", "gpt-4o-mini"],
  },
  {
    id: "google",
    tab: "api",
    provider: "compatible",
    name: "Google Gemini",
    avatar: "♊",
    color: "#4285f4",
    handlePrefix: "gemini",
    authMode: "stored",
    keyEnv: "GEMINI_API_KEY",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    suggestedModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
  },
  {
    id: "kimi",
    tab: "api",
    provider: "compatible",
    name: "Kimi",
    avatar: "🌙",
    color: "#2563eb",
    handlePrefix: "kimi",
    authMode: "stored",
    keyEnv: "MOONSHOT_API_KEY",
    baseUrl: "https://api.moonshot.cn/v1",
    altBaseUrls: [
      { label: "CN (.cn)", url: "https://api.moonshot.cn/v1" },
      { label: "Global (.ai)", url: "https://api.moonshot.ai/v1" },
    ],
    suggestedModels: ["moonshot-v1-auto", "kimi-k2-0711-preview"],
  },
  {
    id: "qwen",
    tab: "api",
    provider: "compatible",
    name: "Qwen",
    avatar: "☁️",
    color: "#6366f1",
    handlePrefix: "qwen",
    authMode: "stored",
    keyEnv: "DASHSCOPE_API_KEY",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    altBaseUrls: [
      { label: "CN", url: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
      { label: "Intl", url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
    ],
    suggestedModels: ["qwen-max", "qwen-plus", "qwen-coder-plus"],
  },
  {
    id: "glm",
    tab: "api",
    provider: "compatible",
    name: "GLM",
    avatar: "🔮",
    color: "#3b82f6",
    handlePrefix: "glm",
    authMode: "stored",
    keyEnv: "ZHIPU_API_KEY",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    suggestedModels: ["glm-4.5", "glm-4-plus"],
  },
  {
    id: "minimax",
    tab: "api",
    provider: "compatible",
    name: "MiniMax",
    avatar: "🐚",
    color: "#ec4899",
    handlePrefix: "minimax",
    authMode: "stored",
    keyEnv: "MINIMAX_API_KEY",
    baseUrl: "https://api.minimaxi.com/v1",
    altBaseUrls: [
      { label: "CN (minimaxi.com)", url: "https://api.minimaxi.com/v1" },
      { label: "Global (minimax.io)", url: "https://api.minimax.io/v1" },
    ],
    suggestedModels: ["MiniMax-M2"],
  },
];

export function findBuiltinEnginePreset(id: string): BuiltinEnginePreset | undefined {
  return BUILTIN_ENGINE_PRESETS.find((p) => p.id === id);
}

export function normalizeModelKeyForEngine(provider: ApiProfile["provider"], rawModel?: string | null): string {
  const trimmed = (rawModel || "").trim();
  if (isDirect(provider) && (!trimmed || isDirectModelDefault(trimmed) || trimmed === CLI_DEFAULT_MODEL_KEY)) {
    return CLI_DEFAULT_MODEL_KEY;
  }
  return trimmed;
}

export function rawModelFromKey(provider: ApiProfile["provider"], modelKey: string): string {
  if (isDirect(provider) && (modelKey === CLI_DEFAULT_MODEL_KEY || isDirectModelDefault(modelKey))) {
    return "";
  }
  return modelKey.trim();
}

export function createBuiltinEngineConfig(preset: BuiltinEnginePreset): EngineProviderConfig {
  const isDirectCli = isDirect(preset.provider);
  const isLocal = isLocalModelProvider(preset.provider);
  return {
    id: preset.id,
    tab: preset.tab,
    builtin: true,
    provider: preset.provider,
    name: preset.name,
    avatar: preset.avatar,
    color: preset.color,
    enabled: false,
    authMode: isDirectCli ? undefined : (preset.authMode ?? (isLocal ? "none" : "stored")),
    secretId: isDirectCli || isLocal ? undefined : createId("sec"),
    keyEnv: preset.keyEnv ?? "",
    baseUrl: preset.baseUrl ?? "",
    directMode: isDirectCli ? (preset.directMode ?? "plan") : undefined,
    cachedModels: [],
    customModels: [],
    remoteMissingModels: [],
  };
}

export function createCustomCompatibleEngine(input?: {
  name?: string;
  avatar?: string;
  color?: string;
  baseUrl?: string;
  authMode?: "stored" | "env";
  secretId?: string;
  keyEnv?: string;
}): EngineProviderConfig {
  return {
    id: createId("compat"),
    tab: "api",
    builtin: false,
    provider: "compatible",
    name: (input?.name || "").trim() || "Custom API",
    avatar: (input?.avatar || "").trim() || "🌐",
    color: (input?.color || "").trim() || "#4f8cff",
    enabled: true,
    authMode: input?.authMode ?? "stored",
    secretId: input?.secretId || createId("sec"),
    keyEnv: (input?.keyEnv || "").trim() || "CUSTOM_API_KEY",
    baseUrl: (input?.baseUrl || "").trim(),
    cachedModels: [],
    customModels: [],
    remoteMissingModels: [],
  };
}

function inferBuiltinEngineIdForApi(api: ApiProfile): string | null {
  if (
    api.provider === "antigravity" ||
    api.provider === "codex" ||
    api.provider === "opencode" ||
    api.provider === "grok" ||
    api.provider === "ollama" ||
    api.provider === "lmstudio" ||
    api.provider === "deepseek" ||
    api.provider === "anthropic"
  ) {
    return api.provider;
  }
  if (api.provider === "compatible") {
    const vendor = findCompatibleVendorPresetByUrl(api.baseUrl);
    if (vendor) return vendor.id;
  }
  return null;
}

export function formatEngineModelDisplayName(
  engine: Pick<EngineProviderConfig, "name" | "provider">,
  modelKey: string,
): string {
  const rawModel = rawModelFromKey(engine.provider, modelKey);
  if (!rawModel) {
    return engine.name;
  }
  return `${engine.name} · ${rawModel}`;
}

export function buildDesiredModelHandle(
  engine: Pick<EngineProviderConfig, "id" | "name" | "provider">,
  modelKey: string,
): string {
  const preset = findBuiltinEnginePreset(engine.id);
  const prefix =
    preset?.handlePrefix ||
    engine.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") ||
    "model";
  const rawModel = rawModelFromKey(engine.provider, modelKey);
  if (!rawModel) {
    return isDirect(engine.provider) ? `${prefix}-cli` : prefix;
  }
  const slug = rawModel
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) return prefix;
  if (slug.startsWith(`${prefix}-`) || slug === prefix) {
    return slug.slice(0, 40);
  }
  return `${prefix}-${slug}`.slice(0, 44).replace(/-+$/g, "");
}

export function buildApiProfileForEngineModel(
  engine: EngineProviderConfig,
  modelKey: string,
  existing?: Partial<ApiProfile>,
): ApiProfile {
  const rawModel = rawModelFromKey(engine.provider, modelKey);
  const handle = (existing?.handle || "").trim().toLowerCase() || buildDesiredModelHandle(engine, modelKey);
  const effort = existing?.reasoningEffort ?? engine.reasoningEffort;
  const sysPrompt = (existing?.systemPrompt ?? engine.systemPrompt ?? "").trim() || undefined;
  const cached =
    engine.cachedModels && engine.cachedModels.length > 0 ? [...engine.cachedModels] : undefined;

  if (isDirect(engine.provider)) {
    return {
      provider: engine.provider,
      keyEnv: "",
      model: rawModel,
      handle,
      cachedModels: cached,
      systemPrompt: sysPrompt,
      directMode: existing?.directMode ?? engine.directMode ?? "plan",
      reasoningEffort: effort,
      timeoutMinutes: existing?.timeoutMinutes,
    };
  }

  const resolvedAuth = engine.authMode ?? (isLocalModelProvider(engine.provider) ? "none" : "stored");
  const cleanBaseUrl = (engine.baseUrl || "").trim() || undefined;
  const cleanBudget =
    engine.provider === "anthropic" &&
    typeof (existing?.thinkingBudget ?? engine.thinkingBudget) === "number" &&
    (existing?.thinkingBudget ?? engine.thinkingBudget)! >= 1024
      ? Math.round((existing?.thinkingBudget ?? engine.thinkingBudget)!)
      : undefined;

  return {
    provider: engine.provider,
    authMode: resolvedAuth,
    secretId: resolvedAuth === "stored" ? engine.secretId : undefined,
    keyEnv: resolvedAuth === "env" ? (engine.keyEnv || "").trim() : "",
    baseUrl: cleanBaseUrl,
    model: rawModel,
    handle,
    cachedModels: cached,
    systemPrompt: sysPrompt,
    thinkingBudget: cleanBudget,
    reasoningEffort: effort,
    timeoutMinutes: existing?.timeoutMinutes,
  };
}

/**
 * Ensures all built-in engines exist, strips retired local `agent-bot` entries (those without `api`),
 * and losslessly migrates legacy 1:1 `BotConfig` records into shared `EngineProviderConfig` + single-model entries.
 *
 * Preserves existing `bot.id`, `bot.api.handle`, `bot.api.secretId`, and defaults migrated entries to `inSidebar: true`
 * so existing DM projects (`dm:<bot.id>`) and group memberships remain 100% intact.
 */
export function ensureAndMigrateEngines(
  persistedEngines: readonly EngineProviderConfig[] | undefined,
  rawBots: readonly BotConfig[] | undefined,
): {
  engines: EngineProviderConfig[];
  bots: BotConfig[];
  droppedLegacyAgentBotIds: string[];
  migrated: boolean;
} {
  let migrated = false;
  const engineMap = new Map<string, EngineProviderConfig>();

  for (const preset of BUILTIN_ENGINE_PRESETS) {
    engineMap.set(preset.id, createBuiltinEngineConfig(preset));
  }

  for (const saved of persistedEngines ?? []) {
    if (!saved || !saved.id || !saved.provider) continue;
    const preset = findBuiltinEnginePreset(saved.id);
    if (preset) {
      const def = engineMap.get(preset.id)!;
      engineMap.set(preset.id, {
        ...def,
        ...saved,
        id: preset.id,
        tab: preset.tab,
        builtin: true,
        provider: preset.provider,
        secretId:
          isDirect(preset.provider) || isLocalModelProvider(preset.provider)
            ? saved.secretId
            : saved.secretId || def.secretId,
        baseUrl: saved.baseUrl?.trim() ? saved.baseUrl.trim() : def.baseUrl,
        cachedModels: Array.isArray(saved.cachedModels) ? [...saved.cachedModels] : [],
        customModels: Array.isArray(saved.customModels) ? [...saved.customModels] : [],
        remoteMissingModels: Array.isArray(saved.remoteMissingModels)
          ? [...saved.remoteMissingModels]
          : [],
      });
    } else {
      engineMap.set(saved.id, {
        ...saved,
        tab: "api",
        builtin: false,
        secretId: saved.secretId || createId("sec"),
        cachedModels: Array.isArray(saved.cachedModels) ? [...saved.cachedModels] : [],
        customModels: Array.isArray(saved.customModels) ? [...saved.customModels] : [],
        remoteMissingModels: Array.isArray(saved.remoteMissingModels)
          ? [...saved.remoteMissingModels]
          : [],
      });
    }
  }

  if (!persistedEngines || persistedEngines.length === 0) {
    migrated = true;
  }

  const droppedLegacyAgentBotIds: string[] = [];
  const nextBots: BotConfig[] = [];
  // Track custom compatible engines grouped by normalized baseUrl + credentials during legacy migration
  const customUrlToEngineId = new Map<string, string>();
  for (const eng of engineMap.values()) {
    if (!eng.builtin && eng.baseUrl?.trim()) {
      const key = `${eng.baseUrl.trim().replace(/\/+$/, "").toLowerCase()}|${eng.secretId || eng.keyEnv || ""}`;
      customUrlToEngineId.set(key, eng.id);
    }
  }

  for (const bot of rawBots ?? []) {
    if (!bot || !bot.api) {
      if (bot?.id) {
        droppedLegacyAgentBotIds.push(bot.id);
        migrated = true;
      }
      continue;
    }

    const api = bot.api;
    let targetEngine: EngineProviderConfig | undefined =
      bot.providerId && engineMap.has(bot.providerId) ? engineMap.get(bot.providerId) : undefined;

    if (!targetEngine) {
      migrated = true;
      const builtinId = inferBuiltinEngineIdForApi(api);
      if (builtinId && engineMap.has(builtinId)) {
        const cand = engineMap.get(builtinId)!;
        // If this builtin engine was already claimed by another legacy bot with a DIFFERENT stored secretId,
        // keep credentials safe by spinning a separate custom compatible entry if it's compatible; otherwise merge if unconfigured.
        const candHasRealConfig =
          cand.enabled &&
          ((cand.authMode === "stored" && cand.secretId && api.secretId && cand.secretId !== api.secretId) ||
            (cand.authMode === "env" && cand.keyEnv && api.keyEnv && cand.keyEnv !== api.keyEnv));
        if (candHasRealConfig && api.provider === "compatible") {
          const custom = createCustomCompatibleEngine({
            name: bot.name || cand.name,
            avatar: bot.avatar || cand.avatar,
            color: bot.color || cand.color,
            baseUrl: api.baseUrl,
            authMode: effectiveAuthMode(api) === "env" ? "env" : "stored",
            secretId: api.secretId,
            keyEnv: api.keyEnv,
          });
          engineMap.set(custom.id, custom);
          targetEngine = custom;
        } else {
          targetEngine = cand;
        }
      } else {
        const cleanUrl = (api.baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
        const groupKey = `${cleanUrl}|${api.secretId || api.keyEnv || ""}`;
        const existingCustomId = customUrlToEngineId.get(groupKey);
        if (existingCustomId && engineMap.has(existingCustomId)) {
          targetEngine = engineMap.get(existingCustomId)!;
        } else {
          const custom = createCustomCompatibleEngine({
            name: bot.name || "Custom API",
            avatar: bot.avatar || "🌐",
            color: bot.color || "#4f8cff",
            baseUrl: api.baseUrl,
            authMode: effectiveAuthMode(api) === "env" ? "env" : "stored",
            secretId: api.secretId,
            keyEnv: api.keyEnv,
          });
          engineMap.set(custom.id, custom);
          customUrlToEngineId.set(groupKey, custom.id);
          targetEngine = custom;
        }
      }
    }

    // Hydrate engine credentials / cached models from legacy bot when engine is not yet populated
    if (!targetEngine.enabled && bot.enabled) {
      targetEngine.enabled = true;
    }
    if (!isDirect(targetEngine.provider)) {
      const botAuth = effectiveAuthMode(api);
      if (!persistedEngines || !persistedEngines.some((e) => e.id === targetEngine!.id)) {
        targetEngine.authMode = botAuth;
        if (api.secretId) targetEngine.secretId = api.secretId;
        if (api.keyEnv) targetEngine.keyEnv = api.keyEnv;
        if (api.baseUrl?.trim()) targetEngine.baseUrl = api.baseUrl.trim();
        if (api.thinkingBudget) targetEngine.thinkingBudget = api.thinkingBudget;
      }
    } else if (!persistedEngines || !persistedEngines.some((e) => e.id === targetEngine!.id)) {
      if (api.directMode === "build") targetEngine.directMode = "build";
    }

    if (api.cachedModels && api.cachedModels.length > 0) {
      const mergedCache = new Set([...(targetEngine.cachedModels || []), ...api.cachedModels]);
      targetEngine.cachedModels = Array.from(mergedCache);
    }
    const modelKey = normalizeModelKeyForEngine(targetEngine.provider, api.model);
    if (modelKey !== CLI_DEFAULT_MODEL_KEY && modelKey) {
      const preset = findBuiltinEnginePreset(targetEngine.id);
      const known = new Set([
        ...(preset?.suggestedModels ?? []),
        ...(targetEngine.cachedModels ?? []),
        ...(targetEngine.customModels ?? []),
      ]);
      if (!known.has(modelKey)) {
        targetEngine.customModels = [...(targetEngine.customModels ?? []), modelKey];
      }
    }

    const syncedApi = buildApiProfileForEngineModel(targetEngine, modelKey, api);
    nextBots.push({
      ...bot,
      providerId: targetEngine.id,
      inSidebar: bot.inSidebar ?? true,
      remoteMissing: Boolean(bot.remoteMissing),
      host: "127.0.0.1",
      port: 0,
      token: "",
      api: syncedApi,
    });
  }

  // Order engines: built-in presets in canonical order, followed by custom compatible engines
  const orderedEngines: EngineProviderConfig[] = [];
  for (const preset of BUILTIN_ENGINE_PRESETS) {
    const item = engineMap.get(preset.id);
    if (item) orderedEngines.push(item);
  }
  for (const [id, item] of engineMap.entries()) {
    if (!BUILTIN_ENGINE_PRESETS.some((p) => p.id === id)) {
      orderedEngines.push(item);
    }
  }

  return {
    engines: orderedEngines,
    bots: nextBots,
    droppedLegacyAgentBotIds,
    migrated,
  };
}

/**
 * Propagates updated shared credentials / endpoint / default directMode from an `EngineProviderConfig`
 * to all child single-model `BotConfig` entries without altering their identity, model, or sidebar visibility.
 */
export function syncBotsWithEngine(
  engine: EngineProviderConfig,
  bots: readonly BotConfig[],
): BotConfig[] {
  return bots.map((bot) => {
    if (bot.providerId !== engine.id || !bot.api) return bot;
    const modelKey = normalizeModelKeyForEngine(engine.provider, bot.api.model);
    return {
      ...bot,
      avatar: bot.avatar || engine.avatar,
      color: bot.color || engine.color,
      enabled: engine.enabled ? bot.enabled : false,
      api: buildApiProfileForEngineModel(engine, modelKey, {
        ...bot.api,
        directMode: isDirect(engine.provider) ? engine.directMode ?? bot.api.directMode : undefined,
      }),
    };
  });
}

/**
 * Lists all candidate model keys for an engine in Settings (CLI default option if CLI, suggested, cached, custom, and any currently bound models).
 */
export function listCandidateModelKeysForEngine(
  engine: EngineProviderConfig,
  bots: readonly BotConfig[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (key: string) => {
    const norm = normalizeModelKeyForEngine(engine.provider, key);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    out.push(norm);
  };

  if (isDirect(engine.provider)) {
    push(CLI_DEFAULT_MODEL_KEY);
  }

  const preset = findBuiltinEnginePreset(engine.id);
  for (const m of engine.cachedModels ?? []) push(m);
  for (const m of preset?.suggestedModels ?? []) push(m);
  for (const m of engine.customModels ?? []) push(m);
  for (const b of bots) {
    if (b.providerId === engine.id && b.api) {
      push(normalizeModelKeyForEngine(engine.provider, b.api.model));
    }
  }
  return out;
}

export function findBotForEngineModel(
  engineId: string,
  provider: ApiProfile["provider"],
  modelKey: string,
  bots: readonly BotConfig[],
): BotConfig | undefined {
  const targetNorm = normalizeModelKeyForEngine(provider, modelKey);
  return bots.find(
    (b) =>
      b.providerId === engineId &&
      Boolean(b.api) &&
      normalizeModelKeyForEngine(provider, b.api!.model) === targetNorm,
  );
}

/**
 * Enables (checks) a single model under an engine, either re-enabling an existing entry (preserving its ID & projects)
 * or creating a fresh single-model `BotConfig` entry.
 */
export function enableEngineSubModel(
  engine: EngineProviderConfig,
  rawModelKey: string,
  bots: readonly BotConfig[],
  options?: {
    inSidebar?: boolean;
    customName?: string;
    reasoningEffort?: ReasoningEffort;
  },
): { engine: EngineProviderConfig; bots: BotConfig[]; entry: BotConfig } {
  const modelKey = normalizeModelKeyForEngine(engine.provider, rawModelKey);
  if (!isDirect(engine.provider) && (!modelKey || modelKey === CLI_DEFAULT_MODEL_KEY)) {
    throw new Error("Model ID is required");
  }

  const nextEngine: EngineProviderConfig = {
    ...engine,
    enabled: true,
  };
  if (modelKey !== CLI_DEFAULT_MODEL_KEY) {
    const preset = findBuiltinEnginePreset(engine.id);
    const known = new Set([
      ...(preset?.suggestedModels ?? []),
      ...(engine.cachedModels ?? []),
      ...(engine.customModels ?? []),
    ]);
    if (!known.has(modelKey)) {
      nextEngine.customModels = [...(engine.customModels ?? []), modelKey];
    }
  }

  const existing = findBotForEngineModel(engine.id, engine.provider, modelKey, bots);
  if (existing && existing.api) {
    const revived: BotConfig = {
      ...existing,
      enabled: true,
      inSidebar: options?.inSidebar !== undefined ? options.inSidebar : (existing.inSidebar ?? false),
      api: buildApiProfileForEngineModel(nextEngine, modelKey, {
        ...existing.api,
        reasoningEffort: options?.reasoningEffort ?? existing.api.reasoningEffort,
      }),
    };
    const nextBots = syncBotsWithEngine(
      nextEngine,
      bots.map((b) => (b.id === existing.id ? revived : b)),
    );
    return {
      engine: nextEngine,
      bots: nextBots,
      entry: nextBots.find((b) => b.id === existing.id)!,
    };
  }

  const existingHandles = bots.map((b) => b.api?.handle || "").filter(Boolean);
  const handle = dedupeBotHandle(buildDesiredModelHandle(nextEngine, modelKey), existingHandles);
  const profile = buildApiProfileForEngineModel(nextEngine, modelKey, {
    handle,
    reasoningEffort: options?.reasoningEffort,
  });
  const entry: BotConfig = {
    id: createId("mdl"),
    providerId: nextEngine.id,
    inSidebar: options?.inSidebar ?? false,
    remoteMissing: false,
    name: (options?.customName || "").trim() || formatEngineModelDisplayName(nextEngine, modelKey),
    avatar: nextEngine.avatar,
    color: nextEngine.color,
    host: "127.0.0.1",
    port: 0,
    token: "",
    enabled: true,
    engine: isDirect(nextEngine.provider) ? nextEngine.provider : undefined,
    api: profile,
  };

  const nextBots = syncBotsWithEngine(nextEngine, [...bots, entry]);
  return {
    engine: nextEngine,
    bots: nextBots,
    entry: nextBots.find((b) => b.id === entry.id)!,
  };
}

/**
 * Checks whether a single-model entry owns any live private DM projects (`groupId === "dm:<botId>"`).
 * If non-empty, callers must protect against orphan DM projects by offering replacement or soft-disable!
 */
export function listOwnedPrivateProjects(
  botId: string,
  projects: readonly ProjectItem[],
): ProjectItem[] {
  const scope = dmChatId(botId);
  return projects.filter((p) => !p.deletedAt && p.groupId === scope);
}

/**
 * Refreshes an engine's remote model list WITHOUT deleting enabled/in-use models that disappeared upstream.
 * Instead, disappeared models are flagged with `remoteMissing: true` so the user can one-click replace them.
 */
export function applyRemoteModelsRefresh(
  engine: EngineProviderConfig,
  fetchedModels: readonly string[],
  bots: readonly BotConfig[],
): {
  engine: EngineProviderConfig;
  bots: BotConfig[];
  missingModelIds: string[];
} {
  const cleanFetched = Array.from(
    new Set(fetchedModels.map((m) => m.trim()).filter(Boolean)),
  );
  const fetchedSet = new Set(cleanFetched);
  const missingSet = new Set<string>();

  const nextBots = bots.map((bot) => {
    if (bot.providerId !== engine.id || !bot.api) return bot;
    const modelKey = normalizeModelKeyForEngine(engine.provider, bot.api.model);
    if (modelKey === CLI_DEFAULT_MODEL_KEY) {
      return {
        ...bot,
        remoteMissing: false,
        api: { ...bot.api, cachedModels: cleanFetched },
      };
    }
    const isMissing = cleanFetched.length > 0 && !fetchedSet.has(modelKey);
    if (isMissing) missingSet.add(modelKey);
    return {
      ...bot,
      remoteMissing: isMissing,
      api: { ...bot.api, cachedModels: cleanFetched },
    };
  });

  const nextEngine: EngineProviderConfig = {
    ...engine,
    cachedModels: cleanFetched,
    remoteMissingModels: Array.from(missingSet),
  };

  return {
    engine: nextEngine,
    bots: nextBots,
    missingModelIds: Array.from(missingSet),
  };
}

/**
 * Replaces a deprecated / removed model on an existing entry IN PLACE:
 * preserves `bot.id`, `bot.api.handle`, `inSidebar`, all `dm:<bot.id>` private projects,
 * group memberships (`group.botIds`), and multi-turn `assistant` context continuity!
 */
export function replaceEngineSubModel(
  engine: EngineProviderConfig,
  targetBotId: string,
  newRawModelKey: string,
  bots: readonly BotConfig[],
  customDisplayName?: string,
): BotConfig[] {
  const newKey = normalizeModelKeyForEngine(engine.provider, newRawModelKey);
  if (!isDirect(engine.provider) && (!newKey || newKey === CLI_DEFAULT_MODEL_KEY)) {
    throw new Error("Replacement model ID is required");
  }
  const duplicate = bots.find(
    (b) =>
      b.id !== targetBotId &&
      b.providerId === engine.id &&
      Boolean(b.api) &&
      normalizeModelKeyForEngine(engine.provider, b.api!.model) === newKey,
  );
  if (duplicate) {
    throw new Error(`Model ${newKey} is already enabled under ${engine.name}`);
  }

  return bots.map((bot) => {
    if (bot.id !== targetBotId || !bot.api) return bot;
    const rawModel = rawModelFromKey(engine.provider, newKey);
    const nextName =
      (customDisplayName || "").trim() || formatEngineModelDisplayName(engine, newKey);
    return {
      ...bot,
      name: nextName,
      enabled: true,
      remoteMissing: false,
      api: {
        ...bot.api,
        model: rawModel,
      },
    };
  });
}

/**
 * Guard ensuring a shared `secretId` is never deleted from OS keychain while any engine or remaining bot still references it.
 */
export function isSharedSecretReferenced(
  secretId: string | undefined,
  engines: readonly EngineProviderConfig[],
  bots: readonly BotConfig[],
  ignore?: { engineId?: string; botId?: string },
): boolean {
  const clean = (secretId || "").trim();
  if (!clean) return false;
  for (const eng of engines) {
    if (ignore?.engineId && eng.id === ignore.engineId) continue;
    if (eng.secretId === clean) return true;
  }
  for (const bot of bots) {
    if (ignore?.botId && bot.id === ignore.botId) continue;
    if (bot.api?.secretId === clean) return true;
  }
  return false;
}
