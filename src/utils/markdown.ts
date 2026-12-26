import { currentLocale, msgText } from "../i18n/messages.ts";
import { Marked } from "marked";
import hljs from "highlight.js";
import DOMPurify from "dompurify";
import {
  extractMathPlaceholders,
  restoreMathPlaceholders,
} from "@/services/markdownRich";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const markdownCache = new Map<string, string>();
const MAX_MARKDOWN_CACHE = 400;

const CODE_FOLD_LINE_THRESHOLD = 40;

function createMarked(autoHighlight: boolean): Marked {
  return new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      code({ text, lang }: { text: string; lang?: string }) {
        const normalizedLang = (lang || "").trim().toLowerCase();
        const encoded = encodeURIComponent(text);
        if (autoHighlight && normalizedLang === "mermaid") {
          return `<div class="mf-code-block mf-mermaid-block" data-mermaid="${encoded}"><div class="mf-code-header"><span class="mf-code-lang">mermaid</span><div class="mf-mermaid-header-actions"><button type="button" class="mf-copy-btn mf-mermaid-zoom-btn" data-mermaid-zoom="1">${msgText("zoomDiagram")}</button><button type="button" class="mf-copy-btn mf-mermaid-export-btn" data-mermaid-export="1">SVG</button><button type="button" class="mf-copy-btn mf-mermaid-toggle-btn" data-mermaid-toggle="1">${msgText("sourceCode")}</button><button type="button" class="mf-copy-btn" data-code="${encoded}">${msgText("copyCode")}</button></div></div><div class="mf-mermaid-canvas"><div class="mf-mermaid-loading">${msgText("drawing")}</div></div><pre class="mf-mermaid-source" hidden><code class="hljs language-mermaid">${escapeHtml(text)}</code></pre></div>`;
        }
        let highlighted = "";
        let displayLang = normalizedLang || "text";
        if (normalizedLang && hljs.getLanguage(normalizedLang)) {
          highlighted = hljs.highlight(text, { language: normalizedLang }).value;
        } else if (autoHighlight) {
          const auto = hljs.highlightAuto(text);
          highlighted = auto.value;
          if (auto.language && !normalizedLang) {
            displayLang = auto.language;
          }
        } else {
          highlighted = escapeHtml(text);
        }
        const lineCount = text ? text.split("\n").length : 0;
        const collapsible = autoHighlight && lineCount > CODE_FOLD_LINE_THRESHOLD;
        const foldBtn = collapsible
          ? `<button type="button" class="mf-copy-btn mf-code-fold-btn" data-code-lines="${lineCount}">${msgText("expandCodeLines", lineCount)}</button>`
          : "";
        const foldFade = collapsible
          ? `<button type="button" class="mf-code-fold-fade" data-code-lines="${lineCount}">${msgText("expandCodeLines", lineCount)}</button>`
          : "";
        return `<div class="mf-code-block${collapsible ? " mf-code-collapsible mf-code-collapsed" : ""}"><div class="mf-code-header"><span class="mf-code-lang">${escapeHtml(displayLang)}</span><div class="mf-code-header-actions">${foldBtn}<button type="button" class="mf-copy-btn" data-code="${encoded}">${msgText("copyCode")}</button></div></div><pre><code class="hljs language-${escapeHtml(displayLang)}">${highlighted}</code></pre>${foldFade}</div>`;
      },
      link({ href, title, text }: { href: string; title?: string | null; text: string }) {
        const safeHref = escapeHtml(href || "");
        const safeTitle = title ? ` title="${escapeHtml(title)}"` : "";
        return `<a href="${safeHref}"${safeTitle} target="_blank" rel="noopener noreferrer">${text}</a>`;
      },
    },
  });
}

const markedInstance = createMarked(true);
const markedStreamingInstance = createMarked(false);

function sanitizeHtml(
  html: string,
  config: { ADD_ATTR?: string[] },
): string {
  if (typeof DOMPurify?.sanitize === "function") {
    return DOMPurify.sanitize(html, config);
  }
  // Headless Node SSR fallback (no browser window for DOMPurify factory)
  return html
    .replace(/<(script|iframe|object|embed|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
}

export function renderMarkdown(source: string): string {
  const input = source || "";
  const cacheKey = currentLocale.value + ":" + input;
  const cached = markdownCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const { text: tokenized, tokens, markerPrefix } = extractMathPlaceholders(input);
  const parsedHtml = markedInstance.parse(tokenized, { async: false }) as string;
  const restoredHtml =
    tokens.length > 0 ? restoreMathPlaceholders(parsedHtml, tokens, markerPrefix) : parsedHtml;
  const clean = sanitizeHtml(restoredHtml, {
    ADD_ATTR: [
      "target",
      "rel",
      "data-code",
      "data-code-lines",
      "data-mermaid",
      "data-mermaid-toggle",
      "data-mermaid-zoom",
      "data-mermaid-export",
      "data-math",
      "data-display",
      "hidden",
    ],
  });
  if (markdownCache.size >= MAX_MARKDOWN_CACHE) {
    const oldestKey = markdownCache.keys().next().value;
    if (oldestKey !== undefined) markdownCache.delete(oldestKey);
  }
  markdownCache.set(cacheKey, clean);
  return clean;
}

export function renderStreamingMarkdown(source: string): string {
  const html = markedStreamingInstance.parse(source || "", { async: false }) as string;
  return sanitizeHtml(html, {
    ADD_ATTR: ["target", "rel", "data-code"],
  });
}

type KatexApi = {
  renderToString: (
    expression: string,
    options?: {
      displayMode?: boolean;
      throwOnError?: boolean;
      strict?: boolean | "ignore" | "warn" | "error";
      trust?: boolean;
      maxExpand?: number;
    },
  ) => string;
};

type MermaidApi = {
  initialize: (config: {
    startOnLoad?: boolean;
    securityLevel?: "strict" | "loose" | "antiscript" | "sandbox";
    theme?: "default" | "base" | "dark" | "forest" | "neutral" | "null";
    suppressErrorRendering?: boolean;
  }) => void;
  render: (id: string, text: string) => Promise<{ svg: string }>;
};

let katexLoader: Promise<KatexApi> | null = null;
let mermaidLoader: Promise<MermaidApi> | null = null;
let mermaidQueue: Promise<void> = Promise.resolve();
let mermaidRenderSeq = 0;

function loadKatex(): Promise<KatexApi> {
  if (!katexLoader) {
    katexLoader = Promise.all([
      import("katex"),
      import("katex/dist/katex.min.css"),
    ])
      .then(([mod]) => {
        const candidate = (mod as unknown as { default?: KatexApi }).default ?? (mod as unknown as KatexApi);
        return candidate;
      })
      .catch((err) => {
        katexLoader = null;
        throw err;
      });
  }
  return katexLoader;
}

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidLoader) {
    mermaidLoader = import("mermaid")
      .then((mod) => {
        const candidate = (mod as unknown as { default?: MermaidApi }).default ?? (mod as unknown as MermaidApi);
        return candidate;
      })
      .catch((err) => {
        mermaidLoader = null;
        throw err;
      });
  }
  return mermaidLoader;
}

function resolveActiveMermaidTheme(): "dark" | "default" {
  if (typeof document === "undefined") return "default";
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "default";
}

/**
 * Lazily loads KaTeX / Mermaid on demand and hydrates finalized message nodes
 * inside the provided container. Streaming containers use renderStreamingMarkdown()
 * and never contain [data-math] or [data-mermaid] placeholders.
 */
export async function hydrateRichMarkdown(container: HTMLElement | null): Promise<void> {
  if (!container || typeof document === "undefined") return;

  const mathNodes = Array.from(
    container.querySelectorAll<HTMLElement>("[data-math]:not([data-math-rendered='1'])"),
  );
  if (mathNodes.length > 0) {
    try {
      const katex = await loadKatex();
      for (const node of mathNodes) {
        if (!node.isConnected || node.getAttribute("data-math-rendered") === "1") continue;
        const encoded = node.getAttribute("data-math") || "";
        const displayMode = node.getAttribute("data-display") === "1";
        let expr = "";
        try {
          expr = decodeURIComponent(encoded);
        } catch {
          expr = encoded;
        }
        try {
          const rendered = katex.renderToString(expr, {
            displayMode,
            throwOnError: false,
            strict: "ignore",
            trust: false,
            maxExpand: 1000,
          });
          const clean = DOMPurify.sanitize(rendered, {
            USE_PROFILES: { html: true, mathMl: true },
            FORBID_TAGS: ["script", "iframe", "object", "embed"],
          });
          node.innerHTML = clean;
          node.setAttribute("data-math-rendered", "1");
        } catch {
          node.setAttribute("data-math-rendered", "err");
        }
      }
    } catch {
      // Keep readable source fallback if KaTeX fails to load
    }
  }

  const theme = resolveActiveMermaidTheme();
  const mermaidBlocks = Array.from(
    container.querySelectorAll<HTMLElement>(".mf-mermaid-block[data-mermaid]"),
  ).filter((block) => block.getAttribute("data-mermaid-theme") !== theme);

  if (mermaidBlocks.length === 0) return;

  let mermaid: MermaidApi;
  try {
    mermaid = await loadMermaid();
  } catch {
    return;
  }

  for (const block of mermaidBlocks) {
    mermaidQueue = mermaidQueue.then(async () => {
      if (!block.isConnected) return;
      const latestTheme = resolveActiveMermaidTheme();
      if (block.getAttribute("data-mermaid-theme") === latestTheme) return;

      const canvas = block.querySelector<HTMLElement>(".mf-mermaid-canvas");
      const sourcePre = block.querySelector<HTMLElement>(".mf-mermaid-source");
      const toggleBtn = block.querySelector<HTMLElement>(".mf-mermaid-toggle-btn");
      if (!canvas) return;

      const encoded = block.getAttribute("data-mermaid") || "";
      let code = "";
      try {
        code = decodeURIComponent(encoded);
      } catch {
        code = encoded;
      }

      const renderId = `mf-mmd-${++mermaidRenderSeq}`;
      try {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: latestTheme,
          suppressErrorRendering: true,
        });
        const { svg } = await mermaid.render(renderId, code);
        const cleanSvg = DOMPurify.sanitize(svg, {
          USE_PROFILES: { svg: true, svgFilters: true, html: true },
          ADD_TAGS: ["foreignObject"],
          FORBID_TAGS: ["script", "iframe", "object", "embed"],
        });
        if (!block.isConnected) return;
        canvas.innerHTML = cleanSvg;
        block.setAttribute("data-mermaid-theme", latestTheme);
        block.removeAttribute("data-mermaid-error");
      } catch (err) {
        document.getElementById(renderId)?.remove();
        document.getElementById(`d${renderId}`)?.remove();
        if (!block.isConnected) return;
        const msg = err instanceof Error ? err.message : String(err || msgText("parseError"));
        canvas.innerHTML = `<div class="mf-mermaid-error">⚠ ${msgText("diagramError")}${escapeHtml(msg.slice(0, 220))}</div>`;
        block.setAttribute("data-mermaid-theme", latestTheme);
        block.setAttribute("data-mermaid-error", "1");
        if (sourcePre) {
          sourcePre.hidden = false;
          canvas.hidden = true;
        }
        if (toggleBtn) {
          toggleBtn.textContent = msgText("diagram");
        }
      }
    });
  }
  await mermaidQueue;
}

export function toggleMermaidSource(btn: HTMLElement): void {
  const block = btn.closest(".mf-mermaid-block");
  if (!block) return;
  const canvas = block.querySelector<HTMLElement>(".mf-mermaid-canvas");
  const sourcePre = block.querySelector<HTMLElement>(".mf-mermaid-source");
  if (!canvas || !sourcePre) return;
  const showingSource = !sourcePre.hidden;
  sourcePre.hidden = showingSource;
  canvas.hidden = !showingSource;
  btn.textContent = showingSource ? msgText("sourceCode") : msgText("diagram");
}

export function toggleCodeBlockFold(trigger: HTMLElement): void {
  const block = trigger.closest(".mf-code-collapsible");
  if (!block) return;
  const collapsed = block.classList.toggle("mf-code-collapsed");
  const lines = Number(trigger.getAttribute("data-code-lines") || "0");
  const headerBtn = block.querySelector<HTMLElement>(".mf-code-fold-btn");
  if (headerBtn) {
    headerBtn.textContent = collapsed ? msgText("expandCodeLines", lines) : msgText("collapseCode");
  }
}

export function extractMermaidSvgFromElement(el: HTMLElement): string | null {
  const block = el.closest(".mf-mermaid-block");
  if (!block) return null;
  const svg = block.querySelector<SVGSVGElement>(".mf-mermaid-canvas svg");
  if (!svg) return null;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  if (!clone.getAttribute("xmlns")) {
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  }
  return clone.outerHTML;
}

export function downloadSvgMarkup(svgMarkup: string, fileName = "moonstone-diagram.svg"): void {
  if (typeof document === "undefined" || !svgMarkup.trim()) return;
  const blob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName.endsWith(".svg") ? fileName : `${fileName}.svg`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyCodeFromButton(btn: HTMLElement): Promise<void> {
  const raw = btn.getAttribute("data-code");
  if (raw == null) return;
  const decoded = decodeURIComponent(raw);
  try {
    await navigator.clipboard.writeText(decoded);
    const original = btn.textContent;
    btn.textContent = msgText("copiedCode");
    btn.classList.add("copied");
    window.setTimeout(() => {
      btn.textContent = original || msgText("copyCode");
      btn.classList.remove("copied");
    }, 1500);
  } catch {
    btn.textContent = msgText("copyError");
  }
}
