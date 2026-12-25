import { isSensitiveRelPath } from "./gitSnapshot.ts";

export const BUILTIN_PROMPT_VARIABLES = [
  "project",
  "branch",
  "selection",
  "files",
  "topic",
] as const;

export type BuiltinPromptVariable = (typeof BUILTIN_PROMPT_VARIABLES)[number];

export interface PromptVariableContext {
  project?: string;
  topic?: string;
  branch?: string;
  selection?: string;
  /** Candidate relative file paths inside the bound project workDir. */
  files?: readonly string[];
  workDir?: string;
}

export interface SanitizedFilesResult {
  validPaths: string[];
  blockedSensitivePaths: string[];
  blockedOutOfDirPaths: string[];
}

export interface PromptVariableBindingState {
  name: string;
  isBuiltin: boolean;
  autoValue: string;
  effectiveValue: string;
  isBound: boolean;
}

export interface ResolvedPromptTemplate {
  template: string;
  variables: PromptVariableBindingState[];
  unboundNames: string[];
  blockedSensitiveFiles: string[];
  blockedOutOfDirFiles: string[];
  previewText: string;
  expandedText: string;
  slashNeutralized: boolean;
}

const VARIABLE_TOKEN_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;

/** Extracts unique `{{varName}}` identifiers in order of first appearance. */
export function extractPromptVariables(template: string): string[] {
  if (!template || !template.includes("{{")) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(VARIABLE_TOKEN_RE.source, "g");
  while ((match = re.exec(template)) !== null) {
    const name = match[1].trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

export function hasPromptVariables(template: string): boolean {
  return extractPromptVariables(template).length > 0;
}

export function formatPromptVarToken(name: string): string {
  return `{{${name}}}`;
}

/**
 * Validates and filters file paths for `{{files}}` (UX-07):
 * - Rejects absolute paths, UNC paths, drive-letter paths outside `workDir`, and `..` parent traversals.
 * - If an absolute path inside `workDir` is supplied, converts it cleanly to a project-relative path.
 * - Rejects all sensitive credential/key files via `isSensitiveRelPath`.
 */
export function sanitizePromptFileVariables(
  rawInputs: readonly string[] | string,
  workDir?: string,
): SanitizedFilesResult {
  const list =
    typeof rawInputs === "string"
      ? rawInputs
          .split(/[\r\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : rawInputs.map((s) => s.trim()).filter(Boolean);

  const normWorkDir = (workDir || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const isWin = /^[a-zA-Z]:/.test(normWorkDir);
  const cmp = (s: string) => (isWin ? s.toLowerCase() : s);
  const workCmp = normWorkDir ? cmp(normWorkDir) : "";

  const validPaths: string[] = [];
  const blockedSensitivePaths: string[] = [];
  const blockedOutOfDirPaths: string[] = [];
  const seenValid = new Set<string>();

  for (const raw of list) {
    const cleaned = raw.replace(/^@+/, "").trim().replace(/\\/g, "/");
    if (!cleaned) continue;

    let relCandidate = cleaned;
    const looksAbsolute =
      cleaned.startsWith("/") || /^[a-zA-Z]:(\/|$)/.test(cleaned) || cleaned.startsWith("//");

    if (looksAbsolute) {
      if (normWorkDir && cmp(cleaned).startsWith(`${workCmp}/`)) {
        relCandidate = cleaned.slice(normWorkDir.length + 1);
      } else {
        blockedOutOfDirPaths.push(raw);
        continue;
      }
    }

    relCandidate = relCandidate.replace(/^\.\/+/, "").replace(/\/+$/, "");
    const segments = relCandidate.split("/").filter(Boolean);
    if (segments.length === 0 || segments.some((seg) => seg === ".." || seg === ".")) {
      blockedOutOfDirPaths.push(raw);
      continue;
    }

    const normalizedRel = segments.join("/");
    if (isSensitiveRelPath(normalizedRel)) {
      blockedSensitivePaths.push(normalizedRel);
      continue;
    }

    if (!seenValid.has(normalizedRel)) {
      seenValid.add(normalizedRel);
      validPaths.push(normalizedRel);
    }
  }

  return {
    validPaths,
    blockedSensitivePaths,
    blockedOutOfDirPaths,
  };
}

/**
 * Neutralizes leading `/` produced by variable expansion so variable values
 * (such as `{{selection}}` = `/reset` or `/report`) can NEVER trigger slash commands (UX-07).
 */
export function neutralizeLeadingSlashFromExpansion(
  template: string,
  expanded: string,
): { text: string; neutralized: boolean } {
  const trimmedExpanded = expanded.trimStart();
  if (!trimmedExpanded.startsWith("/")) {
    return { text: expanded, neutralized: false };
  }
  const trimmedTemplate = template.trimStart();
  // Neutralize whenever the template itself did not start with a literal `/` command
  // (i.e. the leading `/` came from a `{{variable}}`), or always when expanding preset variables.
  const templateStartedWithVariable = /^\{\{\s*[a-zA-Z_][a-zA-Z0-9_]*\s*\}\}/.test(trimmedTemplate);
  if (templateStartedWithVariable || !trimmedTemplate.startsWith("/")) {
    const leadingWsLen = expanded.length - trimmedExpanded.length;
    const prefix = expanded.slice(0, leadingWsLen);
    return {
      text: `${prefix}\u200B${trimmedExpanded}`,
      neutralized: true,
    };
  }
  // Even if template had `/...` mixed with variables, presets/snippets with variables are prompts, not slash commands:
  const leadingWsLen = expanded.length - trimmedExpanded.length;
  const prefix = expanded.slice(0, leadingWsLen);
  return {
    text: `${prefix}\u200B${trimmedExpanded}`,
    neutralized: true,
  };
}

/**
 * Resolves all variables in a prompt preset / quick snippet template with directory & secret filtering,
 * live preview generation, unbound detection, and slash-command neutralization.
 */
export function resolvePromptTemplate(
  template: string,
  context: PromptVariableContext,
  manualOverrides?: Record<string, string>,
): ResolvedPromptTemplate {
  const names = extractPromptVariables(template);
  if (names.length === 0) {
    return {
      template,
      variables: [],
      unboundNames: [],
      blockedSensitiveFiles: [],
      blockedOutOfDirFiles: [],
      previewText: template,
      expandedText: template,
      slashNeutralized: false,
    };
  }

  let blockedSensitiveFiles: string[] = [];
  let blockedOutOfDirFiles: string[] = [];

  const sanitizedContextFiles = sanitizePromptFileVariables(
    context.files || [],
    context.workDir,
  );
  blockedSensitiveFiles.push(...sanitizedContextFiles.blockedSensitivePaths);
  blockedOutOfDirFiles.push(...sanitizedContextFiles.blockedOutOfDirPaths);

  const autoMap: Record<string, string> = {
    project: (context.project || "").trim(),
    topic: (context.topic || "").trim(),
    branch: (context.branch || "").trim(),
    selection: (context.selection || "").trim(),
    files: sanitizedContextFiles.validPaths.map((p) => `@${p}`).join(", "),
  };

  const bindingMap = new Map<string, PromptVariableBindingState>();
  const variables: PromptVariableBindingState[] = [];
  const unboundNames: string[] = [];

  for (const name of names) {
    const isBuiltin = (BUILTIN_PROMPT_VARIABLES as readonly string[]).includes(name);
    const autoValue = autoMap[name] ?? "";
    const rawOverride = manualOverrides?.[name];
    let effectiveValue =
      rawOverride !== undefined && rawOverride.trim().length > 0
        ? rawOverride.trim()
        : autoValue;

    if (name === "files" && rawOverride !== undefined && rawOverride.trim().length > 0) {
      const sanitizedOverride = sanitizePromptFileVariables(rawOverride, context.workDir);
      blockedSensitiveFiles = Array.from(
        new Set([...blockedSensitiveFiles, ...sanitizedOverride.blockedSensitivePaths]),
      );
      blockedOutOfDirFiles = Array.from(
        new Set([...blockedOutOfDirFiles, ...sanitizedOverride.blockedOutOfDirPaths]),
      );
      effectiveValue = sanitizedOverride.validPaths.map((p) => `@${p}`).join(", ");
    }

    const isBound = effectiveValue.length > 0;
    if (!isBound) {
      unboundNames.push(name);
    }
    const state: PromptVariableBindingState = {
      name,
      isBuiltin,
      autoValue,
      effectiveValue,
      isBound,
    };
    bindingMap.set(name, state);
    variables.push(state);
  }

  const re = new RegExp(VARIABLE_TOKEN_RE.source, "g");
  const previewText = template.replace(re, (_full, varName: string) => {
    const st = bindingMap.get(varName.trim());
    if (st && st.isBound) return st.effectiveValue;
    return `{{${varName.trim()}}}`;
  });

  const rawExpanded = template.replace(re, (_full, varName: string) => {
    const st = bindingMap.get(varName.trim());
    return st && st.isBound ? st.effectiveValue : "";
  });

  const guarded = neutralizeLeadingSlashFromExpansion(template, rawExpanded);

  return {
    template,
    variables,
    unboundNames,
    blockedSensitiveFiles,
    blockedOutOfDirFiles,
    previewText,
    expandedText: guarded.text,
    slashNeutralized: guarded.neutralized,
  };
}
