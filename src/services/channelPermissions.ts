import type { ApiProfile, BotConfig, ProjectItem } from "../types/workbench.ts";

export type HostPlatform = "windows" | "macos" | "linux";

export type ChannelKind = "http_api" | "direct_cli" | "agent_bot" | "unknown";

export type ChannelWriteGranularity =
  | "none"
  | "project_root"
  | "explicit_write_dirs"
  | "unknown";

export type ChannelEnforcementKind =
  | "no_local_fs"
  | "os_sandbox"
  | "cli_sandbox"
  | "cli_permission_mode"
  | "cli_agent_mode"
  | "agent_bot_write_dirs"
  | "unknown";

export interface ChannelPermissionDescriptor {
  botId: string;
  botName: string;
  channelKind: ChannelKind;
  provider: string;
  platform: HostPlatform;
  requestedMode: "read_only" | "writable";
  granularity: ChannelWriteGranularity;
  enforcement: ChannelEnforcementKind;
  executionFlags: string[];
  mcpExternalBoundaryNote: boolean;
  writablePaths: string[];
  ignoredOutsideWriteDirs: string[];
}

export type WriteScopeBlockReason =
  | "missing_workdir"
  | "project_read_only"
  | "scope_too_broad"
  | "capability_unknown";

export type WriteScopeEvaluationResult =
  | {
      ok: true;
      needsWriteLock: boolean;
      descriptor: ChannelPermissionDescriptor;
      effectiveWritePaths: string[];
      ignoredOutsideWriteDirs: string[];
    }
  | {
      ok: false;
      reason: WriteScopeBlockReason;
      botId: string;
      botName: string;
      descriptor: ChannelPermissionDescriptor;
      approvedWriteDirs: string[];
      actualChannelWriteDirs: string[];
      /** Non-null only when the channel's actual writable scope is verifiable and bounded (R-32). */
      reauthorizableWriteDirs: string[] | null;
    };

const HTTP_API_PROVIDERS = new Set<string>([
  "deepseek",
  "anthropic",
  "compatible",
  "ollama",
  "lmstudio",
]);

const DIRECT_CLI_PROVIDERS = new Set<string>([
  "codex",
  "antigravity",
  "grok",
  "opencode",
]);

export function detectHostPlatform(): HostPlatform {
  const proc = (globalThis as { process?: { platform?: string } }).process;
  if (proc?.platform) {
    if (proc.platform === "win32") return "windows";
    if (proc.platform === "darwin") return "macos";
    return "linux";
  }
  if (typeof navigator !== "undefined" && navigator.userAgent) {
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes("win")) return "windows";
    if (ua.includes("mac")) return "macos";
  }
  return "linux";
}

export function isAbsoluteFilesystemPath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return true;
  if (/^\\\\[^\\]+\\[^\\]+/.test(trimmed)) return true;
  if (trimmed.startsWith("/")) return true;
  return false;
}

/**
 * Lexically normalizes an absolute path into comparable segments.
 * Case-folds on Windows and macOS (default case-insensitive APFS/HFS+), preserves case on Linux.
 * Returns `null` if the path is empty, relative, or escapes root via `..`.
 */
export function normalizePathSegments(
  raw: string,
  platform: HostPlatform = detectHostPlatform(),
  aliasMap?: Readonly<Record<string, string>>,
): string[] | null {
  let target = raw.trim();
  if (!target || !isAbsoluteFilesystemPath(target)) return null;

  if (aliasMap) {
    const cleanKey = target.replace(/[\\/]+$/, "");
    for (const [alias, realTarget] of Object.entries(aliasMap)) {
      const normAlias = alias.trim().replace(/[\\/]+$/, "");
      const match =
        platform === "linux"
          ? cleanKey === normAlias || cleanKey.startsWith(`${normAlias}/`) || cleanKey.startsWith(`${normAlias}\\`)
          : cleanKey.toLowerCase() === normAlias.toLowerCase() ||
            cleanKey.toLowerCase().startsWith(`${normAlias.toLowerCase()}/`) ||
            cleanKey.toLowerCase().startsWith(`${normAlias.toLowerCase()}\\`);
      if (match) {
        const suffix = cleanKey.slice(normAlias.length);
        target = `${realTarget.trim().replace(/[\\/]+$/, "")}${suffix}`;
        if (!isAbsoluteFilesystemPath(target)) return null;
        break;
      }
    }
  }

  const caseInsensitive = platform === "windows" || platform === "macos";
  const slashNormalized = target.replace(/\\/g, "/");

  let rootToken = "/";
  let rest = slashNormalized;
  if (/^[a-zA-Z]:\//.test(slashNormalized)) {
    rootToken = slashNormalized.slice(0, 2).toLowerCase();
    rest = slashNormalized.slice(3);
  } else if (slashNormalized.startsWith("//")) {
    const parts = slashNormalized.slice(2).split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const hostShare = `//${parts[0]}/${parts[1]}`;
    rootToken = caseInsensitive ? hostShare.toLowerCase() : hostShare;
    rest = parts.slice(2).join("/");
  } else if (slashNormalized.startsWith("/")) {
    rootToken = "/";
    rest = slashNormalized.slice(1);
  } else {
    return null;
  }

  const stack: string[] = [];
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(caseInsensitive ? part.toLowerCase() : part);
  }

  return [rootToken, ...stack];
}

export function isSameOrAncestorPath(
  candidateAncestor: string,
  targetPath: string,
  platform: HostPlatform = detectHostPlatform(),
  aliasMap?: Readonly<Record<string, string>>,
): boolean {
  const anc = normalizePathSegments(candidateAncestor, platform, aliasMap);
  const tgt = normalizePathSegments(targetPath, platform, aliasMap);
  if (!anc || !tgt || anc.length > tgt.length) return false;
  for (let i = 0; i < anc.length; i += 1) {
    if (anc[i] !== tgt[i]) return false;
  }
  return true;
}

export function detectPhysicalWritePathsOverlap(
  pathsA: readonly string[],
  pathsB: readonly string[],
  opts?: {
    platform?: HostPlatform;
    aliasMap?: Readonly<Record<string, string>>;
  },
): { overlaps: boolean; kind?: "overlapping_physical_scope" | "unverifiable_physical_scope"; path?: string } {
  const cleanA = pathsA.map((p) => p.trim()).filter(Boolean);
  const cleanB = pathsB.map((p) => p.trim()).filter(Boolean);
  if (cleanA.length === 0 || cleanB.length === 0) {
    return { overlaps: false };
  }
  const platform = opts?.platform ?? detectHostPlatform();
  const aliasMap = opts?.aliasMap;

  const parsedA = cleanA.map((raw) => ({
    raw,
    segs: normalizePathSegments(raw, platform, aliasMap),
  }));
  const parsedB = cleanB.map((raw) => ({
    raw,
    segs: normalizePathSegments(raw, platform, aliasMap),
  }));

  for (const a of parsedA) {
    if (!a.segs) {
      return { overlaps: true, kind: "unverifiable_physical_scope", path: a.raw };
    }
  }
  for (const b of parsedB) {
    if (!b.segs) {
      return { overlaps: true, kind: "unverifiable_physical_scope", path: b.raw };
    }
  }

  for (const a of parsedA) {
    for (const b of parsedB) {
      const sa = a.segs!;
      const sb = b.segs!;
      const minLen = Math.min(sa.length, sb.length);
      let prefixMatch = true;
      for (let i = 0; i < minLen; i += 1) {
        if (sa[i] !== sb[i]) {
          prefixMatch = false;
          break;
        }
      }
      if (prefixMatch) {
        return {
          overlaps: true,
          kind: "overlapping_physical_scope",
          path: sa.length >= sb.length ? a.raw : b.raw,
        };
      }
    }
  }

  return { overlaps: false };
}

function buildDirectCliExecutionFlags(
  provider: string,
  mode: "plan" | "build",
  platform: HostPlatform,
  workDir: string,
): { enforcement: ChannelEnforcementKind; flags: string[] } {
  switch (provider) {
    case "codex":
      return {
        enforcement: "os_sandbox",
        flags:
          mode === "build"
            ? ["exec", "--ephemeral", "--sandbox", "workspace-write"]
            : ["exec", "--ephemeral", "--sandbox", "read-only"],
      };
    case "antigravity":
      return {
        enforcement: "cli_sandbox",
        flags:
          mode === "build"
            ? ["--mode", "accept-edits", "--sandbox", ...(workDir ? ["--add-dir", workDir] : [])]
            : ["--mode", "plan", "--sandbox", ...(workDir ? ["--add-dir", workDir] : [])],
      };
    case "grok":
      return {
        enforcement: platform === "windows" ? "cli_permission_mode" : "os_sandbox",
        flags:
          mode === "build"
            ? [
                "--permission-mode",
                "acceptEdits",
                ...(platform !== "windows" ? ["--sandbox", "enabled"] : []),
              ]
            : [
                "--permission-mode",
                "plan",
                ...(platform !== "windows" ? ["--sandbox", "enabled"] : []),
              ],
      };
    case "opencode":
      return {
        enforcement: "cli_agent_mode",
        flags: ["run", "--format", "json", "--agent", mode],
      };
    default:
      return {
        enforcement: "unknown",
        flags: [],
      };
  }
}

export function describeChannelPermission(
  bot: Pick<BotConfig, "id" | "name" | "api">,
  project?: Pick<ProjectItem, "workDir" | "writeDirs"> | null,
  opts?: {
    platform?: HostPlatform;
    mcpEnabled?: boolean;
  },
): ChannelPermissionDescriptor {
  const platform = opts?.platform ?? detectHostPlatform();
  const workDir = (project?.workDir || "").trim();
  const writeDirs = (project?.writeDirs || []).map((d) => d.trim()).filter(Boolean);

  if (!bot.api) {
    const writable = writeDirs.length > 0;
    return {
      botId: bot.id,
      botName: bot.name,
      channelKind: "agent_bot",
      provider: "agent-bot",
      platform,
      requestedMode: writable ? "writable" : "read_only",
      granularity: writable ? "explicit_write_dirs" : "none",
      enforcement: "agent_bot_write_dirs",
      executionFlags: writable ? ["write_dirs"] : ["write_dirs=[]"],
      mcpExternalBoundaryNote: false,
      writablePaths: writable ? [...writeDirs] : [],
      ignoredOutsideWriteDirs: [],
    };
  }

  const provider = (bot.api.provider || "").trim();
  if (HTTP_API_PROVIDERS.has(provider)) {
    const requestedWritable = (bot.api.directMode as string | undefined) === "build";
    return {
      botId: bot.id,
      botName: bot.name,
      channelKind: "http_api",
      provider,
      platform,
      requestedMode: requestedWritable ? "writable" : "read_only",
      granularity: requestedWritable ? "unknown" : "none",
      enforcement: requestedWritable ? "unknown" : "no_local_fs",
      executionFlags: [],
      mcpExternalBoundaryNote: Boolean(opts?.mcpEnabled),
      writablePaths: [],
      ignoredOutsideWriteDirs: [],
    };
  }

  if (DIRECT_CLI_PROVIDERS.has(provider)) {
    const rawMode = (bot.api.directMode || "plan").trim();
    if (rawMode !== "plan" && rawMode !== "build") {
      return {
        botId: bot.id,
        botName: bot.name,
        channelKind: "direct_cli",
        provider,
        platform,
        requestedMode: "writable",
        granularity: "unknown",
        enforcement: "unknown",
        executionFlags: [],
        mcpExternalBoundaryNote: false,
        writablePaths: [],
        ignoredOutsideWriteDirs: [],
      };
    }
    const isBuild = rawMode === "build";
    const { enforcement, flags } = buildDirectCliExecutionFlags(provider, rawMode, platform, workDir);
    const outsideWriteDirs =
      isBuild && workDir
        ? writeDirs.filter(
            (d) =>
              !isSameOrAncestorPath(workDir, d, platform) &&
              !isSameOrAncestorPath(d, workDir, platform),
          )
        : [];
    return {
      botId: bot.id,
      botName: bot.name,
      channelKind: "direct_cli",
      provider,
      platform,
      requestedMode: isBuild ? "writable" : "read_only",
      granularity: isBuild ? "project_root" : "none",
      enforcement,
      executionFlags: flags,
      mcpExternalBoundaryNote: false,
      writablePaths: isBuild && workDir ? [workDir] : [],
      ignoredOutsideWriteDirs: outsideWriteDirs,
    };
  }

  return {
    botId: bot.id,
    botName: bot.name,
    channelKind: "unknown",
    provider: provider || "unknown",
    platform,
    requestedMode: (bot.api as Partial<ApiProfile>).directMode === "build" ? "writable" : "read_only",
    granularity: "unknown",
    enforcement: "unknown",
    executionFlags: [],
    mcpExternalBoundaryNote: false,
    writablePaths: [],
    ignoredOutsideWriteDirs: [],
  };
}

/**
 * Evaluates whether a channel's actual enforceable execution scope satisfies the project's
 * user-approved `writeDirs` (BASE-03 / Section 3.6 / P-12 / R-32).
 *
 * Never relies on prompt instructions for directory isolation:
 * - If capability is unknown -> blocks with `capability_unknown` and `reauthorizableWriteDirs = null`.
 * - If project `writeDirs` is empty (`[]`) while bot requests `build` -> blocks with `project_read_only`.
 * - If project `writeDirs` only approves a subdirectory (`workDir/docs`) while Direct CLI can only
 *   open the entire `workDir` -> blocks with `scope_too_broad`, listing the exact discrepancy and
 *   offering verifiable re-authorization (`[workDir]`), switch to read-only, or cancel.
 */
export function evaluateChannelWriteScope(params: {
  bot: Pick<BotConfig, "id" | "name" | "api">;
  project?: Pick<ProjectItem, "workDir" | "writeDirs"> | null;
  isTopicChat: boolean;
  platform?: HostPlatform;
  mcpEnabled?: boolean;
  aliasMap?: Readonly<Record<string, string>>;
}): WriteScopeEvaluationResult {
  const platform = params.platform ?? detectHostPlatform();
  const descriptor = describeChannelPermission(params.bot, params.project, {
    platform,
    mcpEnabled: params.mcpEnabled,
  });
  const workDir = (params.project?.workDir || "").trim();
  const approvedWriteDirs = (params.project?.writeDirs || []).map((d) => d.trim()).filter(Boolean);

  // 1. Unknown channel or unknown write mode -> strictly forbid controlled writing (R-32)
  if (
    descriptor.channelKind === "unknown" ||
    (descriptor.requestedMode === "writable" && descriptor.granularity === "unknown")
  ) {
    if (descriptor.requestedMode === "writable") {
      return {
        ok: false,
        reason: "capability_unknown",
        botId: params.bot.id,
        botName: params.bot.name,
        descriptor,
        approvedWriteDirs,
        actualChannelWriteDirs: [],
        reauthorizableWriteDirs: null,
      };
    }
    return {
      ok: true,
      needsWriteLock: false,
      descriptor,
      effectiveWritePaths: [],
      ignoredOutsideWriteDirs: [],
    };
  }

  // 2. Read-only requests (`HTTP API`, Direct CLI `plan`, or `agent-bot` with `writeDirs = []`)
  if (descriptor.requestedMode === "read_only") {
    return {
      ok: true,
      needsWriteLock: false,
      descriptor,
      effectiveWritePaths: [],
      ignoredOutsideWriteDirs: [],
    };
  }

  // 3. Local `agent-bot` with non-empty `writeDirs`
  if (descriptor.channelKind === "agent_bot") {
    if (!params.isTopicChat || !params.project) {
      return {
        ok: true,
        needsWriteLock: false,
        descriptor,
        effectiveWritePaths: [],
        ignoredOutsideWriteDirs: [],
      };
    }
    const hasInvalidPath = approvedWriteDirs.some(
      (p) => !normalizePathSegments(p, platform, params.aliasMap),
    );
    if (hasInvalidPath) {
      return {
        ok: false,
        reason: "capability_unknown",
        botId: params.bot.id,
        botName: params.bot.name,
        descriptor,
        approvedWriteDirs,
        actualChannelWriteDirs: [],
        reauthorizableWriteDirs: null,
      };
    }
    return {
      ok: true,
      needsWriteLock: approvedWriteDirs.length > 0,
      descriptor,
      effectiveWritePaths: [...approvedWriteDirs],
      ignoredOutsideWriteDirs: [],
    };
  }

  // 4. Direct CLI in `build` (writable) mode
  if (!params.isTopicChat || !params.project || !workDir) {
    return {
      ok: false,
      reason: "missing_workdir",
      botId: params.bot.id,
      botName: params.bot.name,
      descriptor,
      approvedWriteDirs,
      actualChannelWriteDirs: workDir ? [workDir] : [],
      reauthorizableWriteDirs: null,
    };
  }

  const normWorkDir = normalizePathSegments(workDir, platform, params.aliasMap);
  if (!normWorkDir) {
    return {
      ok: false,
      reason: "capability_unknown",
      botId: params.bot.id,
      botName: params.bot.name,
      descriptor,
      approvedWriteDirs,
      actualChannelWriteDirs: [workDir],
      reauthorizableWriteDirs: null,
    };
  }

  if (
    approvedWriteDirs.some((p) => !normalizePathSegments(p, platform, params.aliasMap))
  ) {
    return {
      ok: false,
      reason: "capability_unknown",
      botId: params.bot.id,
      botName: params.bot.name,
      descriptor,
      approvedWriteDirs,
      actualChannelWriteDirs: [workDir],
      reauthorizableWriteDirs: null,
    };
  }

  if (approvedWriteDirs.length === 0) {
    return {
      ok: false,
      reason: "project_read_only",
      botId: params.bot.id,
      botName: params.bot.name,
      descriptor,
      approvedWriteDirs: [],
      actualChannelWriteDirs: [workDir],
      reauthorizableWriteDirs: [workDir],
    };
  }

  // Verify whether at least one approved writeDir covers the entire `workDir`
  const coversEntireWorkDir = approvedWriteDirs.some((dir) =>
    isSameOrAncestorPath(dir, workDir, platform, params.aliasMap),
  );
  if (!coversEntireWorkDir) {
    // Subdirectory-only (e.g. `workDir/docs`) or disjoint directory: Direct CLI would open all of `workDir`!
    const mergedReauth = Array.from(new Set([workDir, ...approvedWriteDirs]));
    return {
      ok: false,
      reason: "scope_too_broad",
      botId: params.bot.id,
      botName: params.bot.name,
      descriptor,
      approvedWriteDirs,
      actualChannelWriteDirs: [workDir],
      reauthorizableWriteDirs: mergedReauth,
    };
  }

  return {
    ok: true,
    needsWriteLock: true,
    descriptor,
    effectiveWritePaths: [workDir],
    ignoredOutsideWriteDirs: descriptor.ignoredOutsideWriteDirs,
  };
}
