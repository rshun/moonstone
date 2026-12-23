import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPrintableHtml } from "../src/utils/exportPdf.ts";

test("buildPrintableHtml suppresses WebView browser headers/footers via @page margin 0 while keeping repeating multi-page margin spacers", () => {
  const html = buildPrintableHtml({
    title: "Analysis · Meeting Report",
    metaLine: "2026-12-23T12:00:00.000Z · Report (12 messages)",
    bodyHtml: "<h2>1. Consensus</h2><p>Validated pagination cursor.</p><script>alert(1)</script>",
    documentFileName: "moonstone-report-Analysis-20261223.pdf",
  });

  // Zero @page margin disables Chromium/WebView2 built-in header (date + title) & footer (tauri.localhost)
  assert.match(html, /@page\s*\{\s*size:\s*auto;\s*margin:\s*0\s*!important;\s*\}/);
  // Iframe document <title> must remain empty so WebKit/system print drivers never render a title header
  assert.match(html, /<title><\/title>/);
  assert.ok(!html.includes("moonstone-report-Analysis-20261223"));
  assert.ok(!html.includes("tauri.localhost"));

  // Repeating thead/tfoot 16mm spacers and 14mm horizontal cell padding preserve multi-page print margins
  assert.match(html, /class="ms-print-page-shell"/);
  assert.match(html, /<thead>[\s\S]*?class="ms-print-page-spacer"[\s\S]*?<\/thead>/);
  assert.match(html, /<tfoot>[\s\S]*?class="ms-print-page-spacer"[\s\S]*?<\/tfoot>/);
  assert.match(html, /\.ms-print-page-spacer\s*\{[\s\S]*?height:\s*16mm;/);
  assert.match(html, /\.ms-print-page-cell\s*\{[\s\S]*?padding:\s*0 14mm\s*!important;/);

  // Visible report header and sanitized body remain intact
  assert.ok(html.includes('<h1 class="ms-print-title">Analysis · Meeting Report</h1>'));
  assert.ok(html.includes("Validated pagination cursor."));
  assert.ok(!html.includes("<script>"));
});

test("R-24 PDF multi-page integrity: expands folded long code blocks, avoids table clipping, and preserves unhydrated/hydrated Mermaid diagrams", () => {
  const longCodeLines = Array.from({ length: 85 }, (_, i) => `const line_${i + 1} = ${i + 1};`).join("\n");
  const bodyHtml = [
    "<p>FIRST_PARAGRAPH_ANCHOR</p>",
    `<div class="mf-code-block mf-code-collapsible mf-code-collapsed"><div class="mf-code-header"><span>ts</span></div><pre><code class="hljs language-ts">${longCodeLines}</code></pre></div>`,
    "<table><thead><tr><th>Step</th><th>Status</th></tr></thead><tbody><tr><td>M3</td><td>OK</td></tr></tbody></table>",
    '<div class="mf-code-block mf-mermaid-block"><div class="mf-code-header"><span>mermaid</span></div><div class="mf-mermaid-canvas"><div class="mf-mermaid-loading">Drawing...</div></div><pre class="mf-mermaid-source" hidden><code>flowchart TD\n  A --&gt; B</code></pre></div>',
    '<div class="mf-code-block mf-mermaid-block"><div class="mf-code-header"><span>mermaid</span></div><div class="mf-mermaid-canvas" hidden><svg viewBox="0 0 100 50"><rect width="100" height="50"/></svg></div><pre class="mf-mermaid-source"><code>flowchart LR\n  X --&gt; Y</code></pre></div>',
    "<p>LAST_PARAGRAPH_ANCHOR</p>",
  ].join("\n");

  const html = buildPrintableHtml({
    title: "Cross-Page Report",
    bodyHtml,
  });

  // First to last paragraph preserved in order
  assert.ok(html.indexOf("FIRST_PARAGRAPH_ANCHOR") < html.indexOf("const line_85 = 85;"));
  assert.ok(html.indexOf("const line_85 = 85;") < html.indexOf("LAST_PARAGRAPH_ANCHOR"));

  // Long code blocks and tables allow cross-page flow instead of single-page overflow clipping
  assert.match(html, /\.ms-print-body pre\s*\{[\s\S]*?max-height:\s*none\s*!important;[\s\S]*?page-break-inside:\s*auto;/);
  assert.match(html, /\.ms-print-body \.mf-code-collapsible\.mf-code-collapsed pre\s*\{[\s\S]*?max-height:\s*none\s*!important;/);
  assert.match(html, /\.ms-print-body table\s*\{[\s\S]*?page-break-inside:\s*auto;/);
  assert.match(html, /\.ms-print-body tr\s*\{[\s\S]*?page-break-inside:\s*avoid;/);

  // Unhydrated Mermaid block reveals source fallback & drops "Drawing..." placeholder
  assert.ok(!html.includes("Drawing..."));
  assert.ok(html.includes('class="mf-mermaid-source ms-print-mermaid-fallback"'));
  assert.ok(html.includes("A --&gt; B"));

  // Hydrated Mermaid block unhides its SVG canvas even if UI was viewing source mode
  assert.ok(html.includes('<div class="mf-mermaid-canvas"><svg'));
  assert.match(html, /\.ms-print-body \.mf-mermaid-canvas svg\s*\{[\s\S]*?max-height:\s*230mm;/);
});
