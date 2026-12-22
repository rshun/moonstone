import DOMPurify from "dompurify";
import { escapeHtmlText } from "@/services/markdownRich";

export interface ExportHtmlToPdfOptions {
  title: string;
  metaLine?: string;
  bodyHtml: string;
  documentFileName?: string;
}

function collectPrintSafeStyles(): string {
  if (typeof document === "undefined") return "";
  const extra: string[] = [];
  try {
    for (const sheet of Array.from(document.styleSheets)) {
      const href = sheet.href || "";
      let cssText = "";
      try {
        const rules = sheet.cssRules;
        if (!rules) continue;
        for (const rule of Array.from(rules)) {
          const text = rule.cssText || "";
          if (
            href.includes("katex") ||
            text.includes(".katex") ||
            text.includes(".hljs")
          ) {
            cssText += `${text}\n`;
          }
        }
      } catch {
        // Cross-origin or inaccessible stylesheet; skip safely
      }
      if (cssText) extra.push(cssText);
    }
  } catch {
    // Ignore stylesheet inspection errors
  }
  return extra.join("\n");
}

function buildPrintableHtml(opts: ExportHtmlToPdfOptions): string {
  const cleanTitle = escapeHtmlText(opts.title || "Moonstone Report");
  const cleanMeta = opts.metaLine ? escapeHtmlText(opts.metaLine) : "";
  const cleanBody = DOMPurify.sanitize(opts.bodyHtml || "", {
    USE_PROFILES: { html: true, svg: true, svgFilters: true, mathMl: true },
    ADD_TAGS: ["foreignObject"],
    FORBID_TAGS: ["script", "iframe", "object", "embed", "button", "input", "textarea", "select"],
  });
  const extraStyles = collectPrintSafeStyles();

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${cleanTitle}</title>
<style>
@page {
  size: auto;
  margin: 16mm 14mm;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: #ffffff;
  color: #18181b;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", sans-serif;
  font-size: 13.5px;
  line-height: 1.65;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.ms-print-header {
  border-bottom: 1.5px solid #e4e4e7;
  padding-bottom: 10px;
  margin-bottom: 16px;
}
.ms-print-title {
  margin: 0 0 4px 0;
  font-size: 20px;
  font-weight: 700;
  color: #09090b;
}
.ms-print-meta {
  font-size: 12px;
  color: #52525b;
}
.ms-print-body h1, .ms-print-body h2, .ms-print-body h3, .ms-print-body h4 {
  color: #09090b;
  margin-top: 1.2em;
  margin-bottom: 0.45em;
  page-break-after: avoid;
}
.ms-print-body h1 { font-size: 17px; border-bottom: 1px solid #e4e4e7; padding-bottom: 4px; }
.ms-print-body h2 { font-size: 15.5px; }
.ms-print-body h3 { font-size: 14px; }
.ms-print-body p { margin: 0.55em 0; }
.ms-print-body ul, .ms-print-body ol { margin: 0.5em 0; padding-left: 1.6em; }
.ms-print-body li { margin: 0.25em 0; }
.ms-print-body blockquote {
  margin: 0.7em 0;
  padding: 6px 12px;
  border-left: 3px solid #3b82f6;
  background: #f4f4f5;
  color: #3f3f46;
}
.ms-print-body code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  font-size: 12px;
  background: #f4f4f5;
  padding: 1px 4px;
  border-radius: 4px;
}
.ms-print-body pre {
  margin: 0.7em 0;
  padding: 10px 12px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-word;
  page-break-inside: avoid;
}
.ms-print-body pre code {
  background: transparent;
  padding: 0;
}
.ms-print-body .mf-code-header,
.ms-print-body .mf-mermaid-source,
.ms-print-body .mf-code-fold-fade {
  display: none !important;
}
.ms-print-body .mf-code-block {
  border: none;
  background: transparent;
  margin: 0.7em 0;
}
.ms-print-body .mf-mermaid-canvas svg {
  max-width: 100%;
  height: auto;
  display: block;
  margin: 8px auto;
}
.ms-print-body table {
  width: 100%;
  border-collapse: collapse;
  margin: 0.8em 0;
  font-size: 12.5px;
  page-break-inside: avoid;
}
.ms-print-body th, .ms-print-body td {
  border: 1px solid #d4d4d8;
  padding: 6px 8px;
  text-align: left;
  vertical-align: top;
}
.ms-print-body th {
  background: #f4f4f5;
  font-weight: 600;
}
.ms-print-body hr {
  border: 0;
  border-top: 1px solid #e4e4e7;
  margin: 14px 0;
}
.ms-print-body a {
  color: #2563eb;
  text-decoration: underline;
}
${extraStyles}
</style>
</head>
<body>
  <header class="ms-print-header">
    <h1 class="ms-print-title">${cleanTitle}</h1>
    ${cleanMeta ? `<div class="ms-print-meta">${cleanMeta}</div>` : ""}
  </header>
  <main class="ms-print-body">${cleanBody}</main>
</body>
</html>`;
}

/**
 * Triggers the native OS Print / Save as PDF dialog via an isolated hidden iframe.
 * Zero external dependencies; preserves CJK fonts, tables, KaTeX, and Mermaid SVGs.
 */
export async function exportHtmlToPdf(opts: ExportHtmlToPdfOptions): Promise<void> {
  if (typeof document === "undefined" || typeof window === "undefined") {
    throw new Error("PDF export requires a browser/webview environment");
  }

  const html = buildPrintableHtml(opts);
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";

  const prevTitle = document.title;
  const printTitle = (opts.documentFileName || opts.title || "moonstone-report")
    .replace(/\.pdf$/i, "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .trim();

  let cleaned = false;
  let fallbackTimer: number | null = null;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    document.title = prevTitle;
    iframe.remove();
  };

  await new Promise<void>((resolve, reject) => {
    iframe.onload = () => {
      const win = iframe.contentWindow;
      if (!win) {
        cleanup();
        reject(new Error("Print frame unavailable"));
        return;
      }
      if (printTitle) {
        document.title = printTitle;
      }
      win.addEventListener("afterprint", cleanup, { once: true });
      fallbackTimer = window.setTimeout(cleanup, 60_000);
      window.setTimeout(() => {
        try {
          win.focus();
          win.print();
          resolve();
        } catch (err) {
          cleanup();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }, 120);
    };
    iframe.onerror = () => {
      cleanup();
      reject(new Error("Failed to initialize print frame"));
    };
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument;
    if (!doc) {
      cleanup();
      reject(new Error("Print document unavailable"));
      return;
    }
    doc.open();
    doc.write(html);
    doc.close();
  });
}
