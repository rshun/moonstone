# Moonstone — Local-First Multi-AI & Multi-LLM Desktop Workbench

**English** | [简体中文](./README.zh-CN.md)

[![Latest Release](https://img.shields.io/github/v/release/rshun/moonstone?style=flat-square&label=Download)](https://github.com/rshun/moonstone/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/rshun/moonstone/total?style=flat-square&color=0d9488&label=Downloads)](https://github.com/rshun/moonstone/releases)
[![Platforms](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-475569?style=flat-square)](https://github.com/rshun/moonstone/releases/latest)
[![Built with Tauri 2](https://img.shields.io/badge/Tauri%202-Rust%20%2B%20Vue%203-24C8DB?style=flat-square)](https://v2.tauri.app/)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg?style=flat-square)](./LICENSE)

**Moonstone** (formerly *Mayflower*) is an open-source, lightweight, **local-first multi-AI desktop client and multi-agent coding workbench** built with **Tauri 2 + Vue 3 + Rust** for **Windows (`x64` & `Arm64`)**, **macOS (`Apple Silicon`)**, and **Linux (`x86_64` `.deb` & `.rpm`)**.

Instead of switching between separate terminal windows and single-model chat tabs, Moonstone unifies your **locally signed-in AI coding CLIs** (`OpenAI Codex CLI`, `Google Antigravity CLI`, `xAI Grok CLI`, `OpenCode`), **local LLM servers** (`Ollama`, `LM Studio`), **cloud LLM APIs** (`Claude`, `OpenAI`, `Gemini`, `DeepSeek`, `Kimi`, `Qwen`, `GLM`, `MiniMax`, `OpenRouter`), and **Model Context Protocol (`MCP`) tools** inside one structured **"Group → Work Project → Topic"** workspace — complete with side-by-side LLM comparison, sequential multi-model debate, anonymous peer review, structured project memory, pre-send payload inspection, and strict local security boundaries.

> **[Download Latest Release (Windows, macOS & Linux)](https://github.com/rshun/moonstone/releases/latest)** — Native Rust/Tauri binary, no account registration, no third-party cloud relay, no telemetry.

### Preview

![Moonstone Workbench Overview](./docs/images/overview-en.png)

<!--
Demo video (drag-and-drop an .mp4 into a GitHub Issue/PR editor and paste the generated URL below):
https://github.com/user-attachments/assets/your-demo-video-id
-->

### Contents

- [Why Moonstone?](#why-moonstone)
- [Supported AI CLIs, Local LLM Servers, Cloud APIs & Protocols](#supported-ai-clis-local-llm-servers-cloud-apis--protocols)
- [How Moonstone Compares](#how-moonstone-compares)
- [Quick Start (30 Seconds)](#quick-start-30-seconds)
- [Key Features](#key-features)
- [Architecture & Tech Stack](#architecture--tech-stack)
- [Privacy, Security & Compliance](#privacy-security--compliance)
- [FAQ](#faq)
- [Local Development & Packaging](#local-development--packaging)

---

## Why Moonstone?

Most AI desktop apps are wrappers around 1-on-1 HTTP chat. Meanwhile, terminal coding agents work well in isolation but make it tedious to ask multiple models to cross-check an architecture design, audit a patch, or preserve long-term project decisions.

Moonstone bridges both worlds for engineers working on real repositories:

- **Unified "Engine → Sub-Model" Hub**: Configure local CLIs, local LLM servers (`Ollama` / `LM Studio`), and cloud API providers once. Store one OS-encrypted API key per provider and enable multiple sub-models independently across Group Chats and Direct Chats — with deprecation alerts and **1-click in-place model replacement** that preserves projects, memberships, and history.
- **Side-by-Side Compare, Sequential Debate & Anonymous Peer Review**: Dispatch a prompt to 2+ models in **Sequential** order (`1 → 2 → 3`, optionally sharing prior peer replies) or **Parallel** mode. Compare responses in synchronized columns, quote specific snippets with collapsible rich-Markdown cards and 1-click source jumps, run **blind anonymized Peer Review** (`Model A/B/C`) with critique-to-fix drafts, **Adopt** the best answer, or stream **Meeting Reports**.
- **Repository-Bound Projects & Controlled Direct CLI Execution**: Bind topics to local Git repositories, attach `@project-files` or zero-dependency local `PDF` / `DOCX` sections, and run local coding CLIs in safe read-only `Plan` mode by default — escalating to `Build` writes only with explicit single-use or scoped write approvals, atomic project write locks, and pre/post-turn Git diff snapshots.
- **Structured Project Memory & Verifiable Pre-Send Payloads**: Capture project-scoped **Decisions**, **Conventions**, and **Pitfalls** without cross-project leakage, and inspect the **Immutable Send Payload Preview** (exact byte/token breakdown and per-turn exclusions) for every target model before a single packet leaves your machine.

---

## Supported AI CLIs, Local LLM Servers, Cloud APIs & Protocols

| Category | Built-in Integrations | Authentication & Connection |
| :--- | :--- | :--- |
| **Local AI Coding CLIs** | **OpenAI Codex CLI** (`codex`), **Google Antigravity CLI** (`agy`), **xAI Grok CLI** (`grok`), **OpenCode CLI** (`opencode`) | Reuses your existing local CLI login via native Rust subprocesses; defaults to read-only `Plan` sandbox |
| **Local LLM Servers** | **Ollama** (`127.0.0.1:11434`), **LM Studio** (`127.0.0.1:1234`) | Zero API key required; auto-discovers locally loaded open-weights models (`Llama`, `Qwen`, `DeepSeek-R1`, `Gemma`, `Mistral`, etc.) |
| **Built-in Cloud LLM APIs** | **Anthropic Claude**, **OpenAI** (`GPT`), **Google Gemini**, **DeepSeek**, **Kimi (Moonshot)**, **Qwen (Alibaba DashScope)**, **GLM (Zhipu AI)**, **MiniMax** | Direct HTTPS connection from your machine; keys encrypted in native OS vaults (Windows DPAPI / macOS Keychain / Linux keystore) or `*_API_KEY` env vars |
| **Custom & Aggregator APIs** | **OpenRouter**, **LiteLLM**, **vLLM**, **SiliconFlow**, **Azure/Enterprise Gateways**, or any OpenAI-compatible `/v1/chat/completions` endpoint | Custom Base URL + model fetching + manual model IDs |
| **Tools, Skills & Rules** | **Model Context Protocol (`MCP`)** (`stdio` & Streamable HTTP), **`AGENTS.md`** (global & repo rules), **`SKILL.md`** (`~/.moonstone/extensions.json`) | Multi-source JSON & TOML MCP discovery across local coding agents with live health probing and tool-calling loops |

---

## How Moonstone Compares

| Capability | Typical Single-Chat AI Desktop Clients | Terminal-Only AI Coding CLIs | **Moonstone Multi-AI Workbench** |
| :--- | :--- | :--- | :--- |
| **Local Official Coding CLIs + Cloud APIs + Ollama/LM Studio in One UI** | Cloud APIs & local HTTP servers only | Single vendor CLI per terminal | **All three unified in the same topic** |
| **Multi-Model Sequential Relay & Parallel Side-by-Side Compare** | Manual copy-paste across tabs | Manual copy-paste across terminals | **Native `1 → 2 → 3` relay, parallel compare grid & 1-click adoption** |
| **Blind Multi-Model Cross-Review & Critique-to-Fix Drafts** | No | No | **Built-in anonymized `Model A/B/C` peer review & targeted revision** |
| **Collapsible Quote Discussion & Branched Sub-Topics** | Basic linear reply | Linear terminal scrollback | **Expandable Markdown quote cards, 1-click source jump & traceable topic branches** |
| **Structured Project Memory (`Decisions` / `Conventions` / `Pitfalls`)** | Global memory or unindexed prompts | Static `AGENTS.md` / markdown files | **Project-isolated memory with model allowlists, `@Memory` & conflict diffs** |
| **Pre-Send Per-Model Payload & Token Inspector** | Opaque context window | Opaque CLI prompt assembly | **Immutable per-model byte/token preview with single-turn item exclusions** |
| **Write Locks, Single-Use Write Approvals & Git Diff Baselines** | N/A | Per-CLI terminal prompts | **Unified active task drawer, shared write approvals & crash-safe lock recovery** |
| **Footprint & Data Ownership** | Often Electron + cloud account sync | Local CLI state | **Lightweight Tauri 2 + Rust + local SQLite + `.mbkp` backups + optional E2EE sync** |

---

## Quick Start (30 Seconds)

Moonstone requires **no** background daemon, Docker container, or external relay server.

### 1. Install

Download the native installer for your platform from **[GitHub Releases](https://github.com/rshun/moonstone/releases/latest)**:

- **Windows**: `x64` and `Arm64` installers (`-setup.exe` / `.msi`)
- **macOS**: Apple Silicon (`aarch64.dmg`)
- **Linux**: `x86_64` packages (`.deb` / `.rpm`)

> **macOS note**: Release builds are currently unsigned/unnotarized. If macOS reports `Moonstone.app` as damaged or from an unidentified developer after moving it into `/Applications`, clear the quarantine attribute in Terminal:
>
> ```bash
> xattr -cr /Applications/Moonstone.app
> ```

### 2. Connect Your Models (2-Step AI Setup Wizard)

On first launch, the **✨ 2-Step AI Setup Wizard** scans your machine automatically (or open **⚙️ Settings → Engines** anytime):

- **Step 1 — Pick & Configure Models (Split Master-Detail View)**
  - **Local CLIs & Local Servers**: Reuse signed-in CLIs (`codex`, `agy`, `grok`, `opencode`) or running `Ollama` / `LM Studio` models immediately with zero API keys.
  - **Cloud APIs**: Select a built-in preset (`DeepSeek`, `Claude`, `OpenAI`, `Gemini`, `Kimi`, `Qwen`, `GLM`, `MiniMax`) or custom OpenAI-compatible endpoint, paste your API key once, and enable any sub-models. Newly added models join your Group Chat automatically (and can optionally be shown in Direct Chat).
- **Step 2 — Create Your First Group Project**
  - Name your workspace, optionally bind a local code directory (read-only by default), and jump straight into a multi-AI topic.

### 3. Collaborate Across Models in a Project Topic

1. Create a **Work Project** (or batch-import existing workspaces from `~/.claude/projects`, `~/.codex`, or `.json` project bundles).
2. Open a **Topic**, pick multiple target models (or `@mention` models, `@project-files`, and `@memories` inline), and send your question.
3. Compare responses side by side, quote any passage to drill down, run **Peer Review** or **Quick Judge**, **Adopt** the winning solution, or distill conclusions into **Meeting Reports** and **Structured Project Memory**.

---

## Key Features

### 1. Multi-Model Debate, Side-by-Side Compare & Anonymous Peer Review
- **Sequential Relay & Parallel Compare Grid**: Run models one after another (`Share Group Context` lets later models build on or critique earlier answers) or concurrently in synchronized side-by-side columns.
- **Anonymous Cross-Model Peer Review & Critique-to-Fix (`REV-01 ~ REV-04`)**: Strip model identities into blind `Candidate A / B / C` slots (redacting self-identifying vendor names) so reviewer models score and critique objectively — then generate a targeted revision draft from selected review feedback in one click.
- **Collapsible Rich-Markdown Quotes & Traceable Branched Topics (`NAV-01`)**: Quote full replies or selected text snippets across timeline and compare views; expand full syntax-highlighted Markdown inline, click **Locate original ↗** to jump to the exact source column/card (with a 1-click return banner), or spin off a **Branched Sub-Topic** with bidirectional origin traceability.
- **Reply Version Chains & Previewed Undo Adoption**: Regenerating or switching models stacks versioned replies on the same card. **Adopt** a reply to exclude competing same-turn candidates from downstream prompts, and **Undo Adoption** anytime with a full restoration preview.

### 2. Structured Project Memory (`MEM-01 ~ MEM-03`)
- **Decisions, Conventions, Pitfalls & Supersede Chains**: Store project-isolated engineering rules linked to exact source topics, messages, and reply versions (automatically flagging broken links if sources are deleted), complete with supersede history and **per-model recipient allowlists**.
- **Semi-Automatic Extraction from Reports & Pins**: Extract structured memory candidates from Meeting Reports or Pinned Messages with full pre-send disclosure and **side-by-side conflict diffs** against active memories (edit, save as new, supersede, merge, or ignore).
- **On-Demand `@Memory` & Zero-Vector-DB Local Retrieval**: Keep lifecycle status (*Active* / *Superseded* / *Archived*) independent from injection mode (*On-Demand `@Memory`*, *Always Inject*, or *Archive Only*) with sub-200ms local keyword filtering and dedicated memory token accounting.

### 3. Pre-Send Payload Transparency, Local `PDF`/`DOCX` Extraction & Long-Thread Navigation
- **Immutable Per-Model Send Payload Preview**: Verify raw text bytes, serialized JSON bytes, CLI host-wrapped bytes, and token budgets per model before sending. Exclude specific history messages, files, Skills, Project Background, or Memories for a single turn (*Current Question Only* / *Exclude Other AIs* presets), or copy a redacted plaintext preview.
- **Local Zero-Dependency `PDF` & `DOCX` Section Extraction (`DOC-01`)**: Parse local `.pdf` and `.docx` specs completely offline in Rust — preview extracted outlines/pages, pick only relevant sections to attach, and inspect exact token impact before any external send.
- **Topic Outline & Crash-Safe Drafts**: Navigate long engineering threads via the **📑 Outline** popover (Questions, Meeting Reports, Pinned items) and rely on automatic per-chat persistence for composer text, quotes, `@project` file chips, Skills, and `@Memory` chips.

### 4. Repository Safety, Active Task Approval Drawer & Open Ecosystem (`MCP` / `AGENTS.md` / `SKILL.md`)
- **Active Tasks, Shared Single-Use Write Approvals & Crash Recovery (`TASK-01 ~ TASK-03`)**: Monitor all running model turns, project write locks, and pending approvals in one **Active Tasks Drawer**. Grant **single-use** write authorization for a specific turn without permanently unlocking a project, and safely inspect or recover orphaned write locks paired with Git worktree diffs after an unexpected crash.
- **Pre/Post-Build Git Baselines & Prompt Variables**: Direct CLI `Build` turns capture read-only Git snapshots before and after execution to separate newly touched files from pre-existing dirty files and flag out-of-scope edits. System presets and `⚡ Snippets` support `{{project}}`, `{{topic}}`, `{{branch}}`, `{{selection}}`, and `{{files}}`.
- **Native `AGENTS.md`, Shared `SKILL.md` & Multi-Source `MCP` Client**: Automatically respects global and repository `AGENTS.md` instructions, mounts `SKILL.md` packs, and connects `stdio` and Streamable HTTP MCP servers across JSON/TOML configs for tool-augmented cloud and local models.

### 5. Allowlisted `.mbkp` Backups, Isolated Restores & E2EE Cloud Sync
- **Storage Inspector & Allowlisted `.mbkp` Archives**: Audit physical disk usage vs. logical SQLite distribution under **Settings → Data → Backup**. Export portable single-file `.mbkp` archives built from a strict allowlist (stripping all API key refs, sync passphrases, local paths, write permissions, and outbound approvals, verified via `SHA-256` and post-write secret scans).
- **Pre-Restore Workspace Diff & Isolated Restored Copies**: Preview workspace diffs and integrity checks before restoring into an **isolated local copy** that never overwrites your primary `moonstone.db` — switch back and forth in one click with zero background network or sync side effects.
- **End-to-End Encrypted (E2EE) Cloud Folder Sync**: Sync projects, topics, versioned replies, and project memories across devices via Dropbox, OneDrive, or any synced folder with key-epoch rotation, deletion tombstones, and cross-workspace rebind guards.

---

## Architecture & Tech Stack

- **Desktop Runtime & Backend (`src-tauri/`)**: **Rust** + **Tauri 2** + bundled **SQLite (`rusqlite`)** — handles OS credential encryption (DPAPI / Keychain / restricted keystore), Direct CLI subprocess orchestration & environment scrubbing, local `PDF`/`DOCX` parsing, Git snapshot baselines, MCP `stdio`/HTTP bridges, `.mbkp` allowlist archiving, E2EE sync logs, and single-instance window focus.
- **Frontend (`src/`)**: **Vue 3** (`<script setup>` + TypeScript) + **Pinia** + **Vite**, with `marked` + `DOMPurify` + `highlight.js` + `KaTeX` + `Mermaid` for sanitized technical rendering and full English / Simplified Chinese (`i18n`) parity.
- **Quality Gates (`tests/` & `src-tauri/src/`)**: 160+ Node unit & bilingual SSR regression tests + 100+ Rust unit tests running across Windows, macOS, and Linux CI.

---

## Privacy, Security & Compliance

1. **Direct Local Execution — Zero Third-Party Relay**: API calls go directly from your device to your configured HTTPS endpoint (or `127.0.0.1` / `localhost`). Direct CLI turns invoke locally installed official CLI binaries directly from Rust with no Moonstone server in between.
2. **Native Credential Encryption & Subprocess Scrubbing**:
   - API keys and sync passphrases are encrypted via native OS facilities and never written in plaintext to `localStorage`, SQLite, `.json` exports, `.mbkp` backups, or logs.
   - Secrets are passed via `stdin` rather than CLI arguments, and unrelated `*_API_KEY` / `*_BASE_URL` environment variables are scrubbed before spawning Direct CLI child processes.
   - Changing the Base URL of an existing keyed provider requires explicit re-confirmation; automatic GitHub release update checks can be disabled anytime (or triggered on demand via the 1-click update icon beside `⚙️ Settings`).
3. **Outbound Transparency & Billing Notice**:
   - Explicit confirmation gates first-time sends to external models, cross-model reply quotes, and cross-model memory extraction.
   - External calls are subject to each provider's billing and data policies; clicking **Stop** aborts local waiting and terminates local child processes immediately, **which cannot guarantee that a remote API provider halts server-side generation or billing**.
4. **Direct CLI Sandbox Boundaries**:
   - Direct CLIs default to read-only `Plan` flags (`codex --sandbox read-only`, `agy --mode plan --sandbox`, `grok --permission-mode plan`, `opencode --agent plan`) and never bypass permission gates.
5. **Trademarks**: `OpenAI`, `Codex`, `Anthropic`, `Claude`, `Google`, `Gemini`, `Antigravity`, `xAI`, `Grok`, `OpenCode`, `DeepSeek`, `Moonshot`, `Kimi`, `Qwen`, `GLM`, `MiniMax`, `Ollama`, `LM Studio`, and related marks belong to their respective owners. Moonstone is an independent open-source project with no affiliation or endorsement.

---

## FAQ

### Can I use Moonstone completely offline with local models?

Yes. Connect **Ollama** or **LM Studio** over `127.0.0.1` with zero API keys and disable automatic update checks in Settings. All conversations, project memories, `PDF`/`DOCX` extractions, and `.mbkp` backups run 100% locally in SQLite.

### Do I need separate API keys if I already subscribe to official AI coding CLIs?

No. If `codex`, `agy`, `grok`, or `opencode` is already installed and signed in on your machine, Moonstone detects it in the AI Setup Wizard and orchestrates it directly as a first-class participant alongside any cloud APIs or local Ollama models.

### Can exported `.json` project bundles be used with other tools?

Moonstone `.json` project exports use a clean, human-readable UTF-8 JSON schema containing project background, topics, and versioned Markdown messages (with secrets stripped) — ideal for archiving, sharing across Moonstone instances, or feeding as reference context to coding agents like Codex or Antigravity.

---

## Local Development & Packaging

```bash
# 1. Install frontend dependencies
npm install

# 2. Launch Tauri 2 + Vite desktop development mode
npm run tauri:dev

# 3. Run TypeScript type-check and frontend production build
npm run build

# 4. Run frontend unit & bilingual SSR test suites
node --no-enable-source-maps --experimental-strip-types --test tests/*.test.mjs

# 5. Run Rust / SQLite / backup & sync backend unit tests
cargo test --manifest-path src-tauri/Cargo.toml --lib

# 6. Build native installer bundles (Windows / macOS / Linux)
npm run tauri:build
```

## License

Released under the [Apache License 2.0](./LICENSE).
