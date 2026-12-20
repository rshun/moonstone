# Moonstone — Local-First Multi-AI Desktop Workbench

**English** | [简体中文](./README.zh-CN.md)

[![Latest Release](https://img.shields.io/github/v/release/rshun/moonstone?style=flat-square&label=Download)](https://github.com/rshun/moonstone/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)
[![Built with Tauri 2](https://img.shields.io/badge/Tauri%202-Rust%20%2B%20Vue%203-24C8DB?style=flat-square)](https://v2.tauri.app/)

**Moonstone** (formerly *Mayflower*) is a lightweight, local-first desktop workbench built with **Tauri 2 + Vue 3 + Rust** for **Windows** and **macOS**. Instead of juggling separate terminals and browser tabs, Moonstone brings your **local official AI CLIs** (`Codex`, `OpenCode`, `Grok`, `Antigravity`), **OpenAI-compatible / DeepSeek APIs**, and optional local `agent-bot` instances into one structured **"Group → Work Project → Topic"** workspace — with sequential multi-AI debate, cross-model judging, meeting reports, and strict local privacy.

> **[Download Latest Release (Windows & macOS)](https://github.com/rshun/moonstone/releases/latest)** — No account registration, no cloud relay, no telemetry.

<!--
### Preview & Demo (uncomment after adding media)

![Moonstone Workbench Overview](./docs/images/overview-en.png)

Demo video (drag-and-drop an .mp4 into a GitHub Issue/PR editor and paste the generated URL below):
https://github.com/user-attachments/assets/your-demo-video-id
-->

---

## Why Moonstone?

Most desktop AI clients focus on 1-on-1 chat over HTTP APIs. Moonstone is built for engineers who actively combine **multiple AI models and local CLIs** on real repositories:

- **Multi-AI Group Threads, Sequential Debate & Judging**: Select multiple bots in one topic to reply in **Sequential** order (`1 → 2 → 3`, optionally sharing earlier replies via the *Share Group Context* toggle) or **Parallel** mode, then run **Quick Judge** to cross-evaluate answers or generate a structured **Meeting Report** (with streaming progress, cancellation, and a *Reports-Only* filter).
- **Direct Local Official CLI Mode (No Extra API Billing)**: Invoke locally authenticated CLIs (`Codex`, `OpenCode`, `Grok`, `Antigravity`) directly from Rust with streaming output, collapsible reasoning, token/duration stats, and model switching. Runs in read-only `plan` mode by default (`--sandbox read-only` / `--mode plan`), with an explicit opt-in `build` mode protected by per-project atomic write locks.
- **OpenAI-Compatible & DeepSeek APIs Out of the Box**: Built-in provider presets and custom Base URL support, SSE streaming, `/models` discovery, reasoning blocks, Vision/image attachments, and full OpenAI tool-calling loops with MCP servers.
- **Native OS Security & Local-First Privacy**: Lightweight Tauri 2 binary (no Electron bloat). API keys and local tokens are encrypted via **Windows DPAPI** or **macOS Keychain** — never stored in plaintext in `localStorage`, SQLite, logs, or exports. Supports optional **E2EE cloud folder sync** across devices.

---

## Quick Start (30 Seconds)

You do **not** need any backend server or `agent-bot` setup to use Moonstone.

### 1. Install

Download the installer for your platform from **[GitHub Releases](https://github.com/rshun/moonstone/releases/latest)** (`.msi` / `.exe` for Windows, `.dmg` for macOS Apple Silicon & Intel).

> **macOS note**: Release builds are currently unsigned/unnotarized. If macOS reports the app as damaged or from an unidentified developer, clear the quarantine attribute after dragging `Moonstone.app` into `/Applications`:
>
> ```bash
> xattr -cr /Applications/Moonstone.app
> ```
>
> **Linux note**: Prebuilt Linux packages are not yet published in CI, though Tauri 2 can be built locally from source (see [Local Development & Packaging](#local-development--packaging)).

### 2. Add Your First AI (Pick Either)

- **Option A — Local Official CLI (zero extra API key)**
  1. Ensure at least one supported CLI (`codex`, `opencode`, `grok`, or `agy`) is installed and signed in locally.
  2. In Moonstone, open the onboarding wizard or click **Add Bot → Local CLI**, pick your CLI, and save.
  3. By default, direct CLIs run in safe read-only `plan` mode.
- **Option B — OpenAI-Compatible / DeepSeek API**
  1. Click **Add Bot → API**, choose a preset (or enter a custom Base URL), and paste your API key (encrypted immediately with Windows DPAPI or macOS Keychain).
  2. Click **Fetch Models**, pick a default model, and start chatting.

### 3. Run a Multi-AI Topic

1. Create a **Work Project** (or batch-import existing projects from `~/.claude/projects`, `~/.codex`, or any local workspace folder) and bind its local directory.
2. Open a **Topic**, select 2+ bots in the composer chips (or `@mention` them), and ask your question.
3. Compare answers side by side or sequentially, filter the thread by specific AI or **Reports Only**, or trigger **Quick Judge** / **Meeting Report**.

---

## Key Features

- **Structured "Group → Work Project → Topic" Engineering Workspace**
  - **Batch-Import Local AI Projects**: Scan and import projects from **Claude Code** (`~/.claude/projects`), **Codex** (`~/.codex`), or any workspace directory with automatic tech-stack and AI rule detection.
  - **Per-Project Directory Boundaries & Write Mutex**: Bind local working directories, shared project background notes, and writable directory boundaries per project, with automatic atomic write-lock conflict protection across concurrent topics and a live Git branch indicator in the composer.
  - **72+ Categorized Icons, Archive & Portable JSON Export**: Organize projects and topics with 72 preset icons + custom emojis, archive/delete safely (never touching files on disk), or export full projects with credential-scrubbed history to `.json`.
- **Multi-AI Orchestration & Comparison**
  - **Sequential (`1 → 2 → 3`) & Parallel Compare**: Control whether downstream bots see upstream replies via the *Share Group Context* toggle; cancelling immediately stops the active turn and clears queued bots.
  - **Quick Judge & Meeting Reports**: Ask a designated model to judge multi-bot responses or synthesize long threads into structured reports (with live streaming progress, cancel support, and a *Reports-Only* message filter).
  - **Model Override Hierarchy**: Configure models independently per topic, project, or bot (`Topic > Project > Bot Default`), with distinct adaptive per-bot bubble tints in group chats.
  - **Isolated 1-on-1 Bot DMs**: Collapsible *Bot DMs* section with aggregated unread badges, completely isolated from group topics.
- **Shared-Directory Skills & MCP Extensions**
  - Manage shared `skills/` directory pointers via `~/.moonstone/extensions.json` (preconfigured for `~/.gemini/config/skills`, `~/.agents/skills`, `~/.moonstone/skills`, and project `.agents/skills`) and standard `mcp_config.json`.
  - Attach Skills on demand in the composer, probe Stdio / Streamable HTTP MCP servers, and run OpenAI tool-calling loops for HTTP API bots (sensitive `env`/`headers` stay inside Rust and are redacted from UI and logs).
- **Tactile Interface & Power-User Productivity**
  - **Light / Soft Dark / System** modes combined with **6 curated color palettes** (*Moonstone Blue*, *Forest Emerald*, *Warm Amber*, *Sakura Rose*, *Nebula Violet*, and *Minimal Graphite*), plus theme-adaptive syntax highlighting, KaTeX math, and Mermaid diagrams.
  - **Navigation & Ergonomics**: `Ctrl+K` / `Cmd+K` global quick switcher, right-hand scroll rail (Top / Previous AI / Next AI / Bottom), AI & Reports-Only filters, context reset dividers, System Prompt presets, drag-and-drop text/code/log/image attachments, one-click regenerate / switch-bot reply / edit-resend, full-text SQLite WAL search, and single-instance wakeup.
  - **Optional E2EE Cloud Sync**: Sync workspace state across machines via any local cloud-synced folder with end-to-end encryption.
- **Seamless Migration from Mayflower**
  - On first launch, Moonstone performs a copy-only, non-destructive migration of legacy Mayflower SQLite databases (`dev.mayflower.workbench/mayflower.db` → `dev.moonstone.workbench/moonstone.db` via `VACUUM INTO`), encrypted secrets, usage ledger, and `~/.mayflower` extensions into `~/.moonstone`. Legacy files are never deleted.

---

## Privacy, Security & Compliance

1. **Direct Local Execution — No Third-Party Relay**: API mode connects directly from your machine to the configured HTTPS endpoint (or local loopback `http://127.0.0.1` / `localhost`). Direct CLI mode spawns locally installed official CLI binaries directly from Rust without any Moonstone relay server.
2. **API Key Protection & Isolation**:
   - API keys entered in the UI and local `agent-bot` `DESKTOP_TOKEN` values are protected by native OS security mechanisms (Windows DPAPI `CryptProtectData` in `app_data_dir/secrets/` with strict namespace isolation, or macOS Keychain via `/usr/bin/security -i`) and are never written in plaintext to `localStorage`, SQLite, JSON exports, or logs. Deleting a bot removes its stored secret.
   - Environment variable mode (`*_API_KEY` / `*_BASE_URL`) remains supported. HTTP credentials are passed via system `curl` stdin (never in process arguments), and unrelated `*_API_KEY` / `*_BASE_URL` variables are scrubbed from child environments when spawning local direct CLIs.
   - Changing the Base URL of an API bot that already has a stored key requires explicit confirmation to prevent accidental credential exfiltration.
   - The sidebar footer includes both a manual **Check Updates** button and an **Auto-Check Updates** toggle (when off, GitHub Releases is contacted only on manual click).
3. **Outbound Scope, Confirmation & Billing Risk**:
   - In API and direct CLI modes, Moonstone sends only the current message text, explicit reply quotes, and recent turns in the current topic scoped to that specific bot — never unrelated project files or unmentioned group chat history.
   - A confirmation dialog appears before the first message to an external API / direct CLI bot (rememberable per bot), and every time a group message quotes another bot's reply to an external / direct bot.
   - External model requests may incur usage charges and be retained under the provider's policies. Clicking **Stop/Cancel** terminates local waiting and kills the local subprocess, **which does not guarantee that the remote provider halts generation or billing**.
4. **Direct CLI Permission Boundaries**:
   - Direct CLIs default to read-only / `plan` mode (`codex --sandbox read-only`, `agy --mode plan --sandbox`, `grok --permission-mode plan`, `opencode --agent plan`) inside the project's bound directory (or an isolated temporary directory when unbound), without bypassing interactive approvals.
   - Switching a direct CLI to `build` mode is explicit, requires a bound project directory, and is gated by the project's atomic write lock.
   - Direct CLIs may reuse global Skills and MCP servers configured in your local CLI environment. If headless execution blocks an unapproved interactive tool prompt, Moonstone never bypasses permissions — it automatically retries once in stricter read-only mode and discloses the skipped tools.
5. **Third-Party Trademarks & Terms**: `Codex`, `Antigravity`, `Grok`, `OpenCode`, `DeepSeek`, and related marks belong to their respective owners. Moonstone is an independent client with no affiliation or endorsement. Use only accounts, keys, models, and extensions you are authorized to access under each provider's terms.

---

## Advanced: Connecting Local `agent-bot` Instances (Optional)

If you run local `agent-bot` daemons over `127.0.0.1`, Moonstone also provides an on-demand discovery & lifecycle console:

- **On-Demand Local Discovery**: Moonstone does not auto-scan on startup. Click **Scan Local** in the sidebar to read locally installed `agent-bot` instances from `%LOCALAPPDATA%\AgentBot\instances.json` (Windows) or `~/.local/share/agent-bot-instances/instances.json` (macOS / Linux) and securely load each instance's `DESKTOP_TOKEN` from its local `.env`.
- **1-Click Lifecycle & Slash Commands**: Start offline bots silently in the background (`CREATE_NO_WINDOW`), gracefully shut down or restart online bots, toggle user-level boot auto-start, inspect live `bot.log` output, run `/mcp` diagnostics, and browse `/` slash commands via the composer `/ Menu` palette or `+` quick-action menu.

### 1. Generate a 64-char `DESKTOP_TOKEN` (pick any command)

`DESKTOP_TOKEN` is a local shared Bearer secret you generate yourself to protect `127.0.0.1` `agent-bot` endpoints.

```bash
# Python (Windows / macOS / Linux)
python -c "import secrets; print(secrets.token_hex(32))"

# Node.js
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# OpenSSL (macOS / Linux)
openssl rand -hex 32
```

```powershell
# Windows PowerShell (CSPRNG)
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString("x2") }) -join ""
```

### 2. Configure `agent-bot` Instances (Dual-Engine Example)

> All tokens below are placeholders. Replace them with locally generated random tokens and never commit real credentials.

**Instance 1: Codex (`127.0.0.1:18791`)**

```env
BOT_ENGINE=codex
DESKTOP_LISTEN=127.0.0.1:18791
DESKTOP_TOKEN=your_codex_desktop_token_here
DESKTOP_BOT_NAME=Codex
DESKTOP_BOT_HANDLE=codex
DATA_DIR=./data-codex
GROUP_BUS_DIR=./shared-group-bus
```

**Instance 2: Antigravity (`127.0.0.1:18792`)**

```env
BOT_ENGINE=antigravity
DESKTOP_LISTEN=127.0.0.1:18792
DESKTOP_TOKEN=your_antigravity_desktop_token_here
DESKTOP_BOT_NAME=Antigravity
DESKTOP_BOT_HANDLE=antigravity
DATA_DIR=./data-antigravity
GROUP_BUS_DIR=./shared-group-bus
```

Start your `agent-bot` instance(s), open **Moonstone**, add or edit each bot with the matching port and `DESKTOP_TOKEN`, click **Test Connection**, and save.

---

## Local Development & Packaging

```bash
# 1. Install frontend dependencies
npm install

# 2. Launch Tauri 2 + Vite desktop development mode
npm run tauri:dev

# 3. Run TypeScript type-check and frontend production build
npm run build

# 4. Run frontend unit tests
node --experimental-strip-types --test tests/*.test.mjs

# 5. Run Rust / SQLite backend unit tests
cargo test --manifest-path src-tauri/Cargo.toml

# 6. Build native installer bundles
npm run tauri:build
```

## License

Released under the [MIT License](./LICENSE).
