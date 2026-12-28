# Moonstone — Local-First Multi-AI Desktop Workbench

**English** | [简体中文](./README.zh-CN.md)

[![Latest Release](https://img.shields.io/github/v/release/rshun/moonstone?style=flat-square&label=Download)](https://github.com/rshun/moonstone/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg?style=flat-square)](./LICENSE)
[![Built with Tauri 2](https://img.shields.io/badge/Tauri%202-Rust%20%2B%20Vue%203-24C8DB?style=flat-square)](https://v2.tauri.app/)

**Moonstone** (formerly *Mayflower*) is a lightweight, local-first cross-platform desktop workbench built with **Tauri 2 + Vue 3 + Rust** for **Windows (`x64` & `Arm64`)**, **macOS (`Apple Silicon`)**, and **Linux (`x86_64` `.deb` & `.rpm`)**. Instead of juggling separate terminals and browser tabs, Moonstone brings your **locally authenticated official AI CLIs** (`Codex`, `Antigravity`, `Grok`, `OpenCode`), **local model servers** (`Ollama`, `LM Studio`), and **OpenAI-compatible / DeepSeek cloud APIs** into one structured **"Group → Work Project → Topic"** workspace — featuring sequential multi-AI debate, cross-model judging, multi-version reply adoption, structured project memory, immutable pre-send payload previews, and strict local security boundaries.

> **[Download Latest Release (Windows, macOS & Linux)](https://github.com/rshun/moonstone/releases/latest)** — No account registration, no cloud relay, no telemetry.

### Preview

![Moonstone Workbench Overview](./docs/images/overview-en.png)

<!--
Demo video (drag-and-drop an .mp4 into a GitHub Issue/PR editor and paste the generated URL below):
https://github.com/user-attachments/assets/your-demo-video-id
-->

---

## Why Moonstone?

Most desktop AI clients are designed around single-model 1-on-1 HTTP chats. Moonstone is built for engineers who orchestrate **multiple AI models and local CLIs** together on real codebases:

- **Unified "Engine → Sub-Model" Architecture**: Configure all local CLIs, local model servers, and cloud API providers once under **Settings → Engines (`Models` / `API`)**. Save one API key per provider and enable multiple sub-models independently as first-class participants across Direct and Group chats — complete with remote deprecation detection and **1-click in-place model replacement** that preserves private projects, group memberships, and chat history.
- **Sequential Relay, Side-by-Side Compare, Adoption & Meeting Reports**: Pick 2+ models in one topic to respond in **Sequential** order (`1 → 2 → 3`, controlled by the *Share Group Context* toggle) or **Parallel** mode. Maintain multi-version reply chains on every card, **Adopt** the winning solution in one click (automatically excluding unchosen peer replies from downstream context, with full previewed **Undo Adoption**), invoke **Quick Judge**, or stream structured **Meeting Reports**.
- **Structured Project Memory**: Curate project-scoped **Decisions**, **Conventions**, and **Pitfalls** manually or extract reviewed candidates from Meeting Reports and Pinned Messages with side-by-side conflict diffs. Attach memories on demand via `@Memory` (or configure resident auto-injection) with strict per-project and per-model authorization — zero cross-project or direct-chat leakage.
- **Verifiable Pre-Send Transparency & Local Data Safety**: Inspect the **Immutable Send Payload Preview** per target model before dispatching (exact 3-layer byte counts, token budget breakdown, single-turn item exclusions, and redacted clipboard payload copy). Credentials stay encrypted in native OS vaults, backed by **single-file allowlisted portable backups (`.mbkp`) with isolated restored copies** and optional **end-to-end encrypted (E2EE) cloud folder sync**.

---

## Quick Start (30 Seconds)

Moonstone requires **no** background daemon or external relay server.

### 1. Install

Download the native bundle for your OS from **[GitHub Releases](https://github.com/rshun/moonstone/releases/latest)**:

- **Windows**: `x64` and `Arm64` installers (`-setup.exe` / `.msi`)
- **macOS**: Apple Silicon (`aarch64.dmg`)
- **Linux**: `x86_64` packages (`.deb` / `.rpm`)

> **macOS note**: Release builds are currently unsigned/unnotarized. If macOS reports `Moonstone.app` as damaged or from an unidentified developer after moving it into `/Applications`, clear the quarantine attribute in Terminal:
>
> ```bash
> xattr -cr /Applications/Moonstone.app
> ```

### 2. Enable Models in `Settings → Engines`

Use the **✨ AI Setup Wizard** on launch to auto-detect your local environment, or open **⚙️ Settings → Engines**:

- **Models (Local Direct CLIs & Local Servers)**
  1. Reuse locally signed-in official CLIs (`codex`, `agy`, `grok`, `opencode`) or auto-discovered loopback servers (`Ollama`, `LM Studio`) with zero API key setup.
  2. Check any sub-models you want to enable; Direct CLIs default to safe read-only `Plan` mode.
- **API (Official Cloud & OpenAI-Compatible Endpoints)**
  1. Pick a built-in provider preset (DeepSeek, OpenAI, OpenRouter, etc.) or add a custom compatible Base URL, and save your API key (encrypted immediately via your OS credential vault).
  2. Fetch available models (or add custom model IDs) and check one or more sub-models to enable them.

### 3. Collaborate Across Models in a Project Topic

1. Create a **Work Project** (or batch-import existing projects from `~/.claude/projects`, `~/.codex`, or any workspace folder) and optionally bind its local repository folder.
2. Open a **Topic**, select multiple models in the target bar (or `@mention` models, `@project-files`, and `@memories` inline), and send your prompt.
3. Click the context budget pill anytime to inspect or trim each model's exact send payload, adopt the best answer, generate a Meeting Report, or promote durable takeaways into **Structured Project Memory**.

---

## Key Features

### 1. Structured Project Memory (`MEM-01 ~ MEM-03`)
- **Decisions, Conventions, Pitfalls & Supersede Chains**: Manage project-isolated engineering rules with linked source topic/message/version tracking (automatically flagging broken links if source messages are deleted), timestamps, bidirectional supersede chains, and **authorized recipient model allowlists**.
- **Candidate Extraction from Reports & Pins**: Select project Meeting Reports or Pinned Messages for an extractor model to propose structured candidates — with pre-send recipient & material disclosure, automatic stripping of excluded messages and tainted reports, and **side-by-side conflict comparison** against existing active memories (edit, confirm as new, supersede, merge, or ignore; unconfirmed drafts never take effect).
- **On-Demand `@Memory` & Tiered Budget Injection**: Decouples lifecycle status (*Active* / *Superseded* / *Archived*) from injection mode (*On-Demand `@Memory`* by default, *Always Inject*, or *Archive Only*). Features sub-200ms local keyword filtering with zero vector database overhead, dedicated memory token accounting, exact-duplicate deduplication against Project Background, and superseded-decision conflict warnings on legacy reports.

### 2. Pre-Send Payload Preview, Reply Versions & Long-Thread Navigation
- **Per-Model Immutable Send Payload Preview**: Inspect raw text bytes, serialized JSON bytes, CLI host-wrapped bytes, and token budgets per recipient model before sending. Temporarily exclude individual history messages, attachments, Skills, Project Background, or Project Memories for a single turn (including *Current Question Only* and *Exclude Other AIs* presets), or copy the visible payload to the clipboard.
- **Reply Version Chains & Previewed Undo Adoption**: Regenerating or switching models appends a versioned reply chain inside the same message card. In Compare view, **Adopt** a reply to auto-exclude competing same-turn replies from future context, and **Undo Adoption** anytime with a preview of restored peer messages.
- **Topic Outline & Return-to-Reading-Position**: Jump across long threads via the **📑 Outline** popover (aggregating Questions, Meeting Reports, and Pinned items), with automatic temporary filter/view switching and a 1-click *Return to previous reading position* banner.
- **Crash-Safe Per-Chat Drafts**: Automatically persists composer text, quotes, `@project` file chips, active Skills, and `@Memory` selections per chat, validating file existence on restore without ever auto-sending.

### 3. Repository Awareness, Git Execution Snapshots & Open Extensions
- **Workspace Write Locks & Pre/Post-Build Git Baselines**: Projects are read-only by default. Opting into Direct CLI `Build` mode enforces atomic per-project write locks and captures read-only Git baseline snapshots before and after each build turn — cleanly separating newly modified files from pre-existing dirty worktree changes and flagging out-of-scope or mixed edits.
- **Prompt Preset & Quick-Snippet Variables**: Expand `{{project}}`, `{{topic}}`, `{{branch}}`, `{{selection}}`, and `{{files}}` with live binding previews, manual overrides, and sensitive-path protection.
- **`AGENTS.md`, Shared Skills & Multi-Source MCP**: Automatically loads global and project `AGENTS.md` instructions, mounts shared `SKILL.md` directories via `~/.moonstone/extensions.json`, and aggregates JSON + TOML MCP configurations across local coding agents with live server probing and HTTP API tool-calling loops.

### 4. Single-File Portable Backups, Isolated Restores & E2EE Cloud Sync
- **Read-Only Storage Inspection & Allowlisted `.mbkp` Backups**: Inspect physical disk file sizes separately from internal SQLite logical payload estimates under **Settings → Data → Backup** (no double-counting, no silent auto-deletion). Export self-contained `.mbkp` SQLite archives built from an explicit field allowlist — stripping all OS secret references, sync passphrases, local paths, writable `Build` modes, outbound approvals, and sync watermarks, verified by post-write `SHA-256` checksums and secret scans.
- **Pre-Restore Diff & Isolated Restored Copies**: Verify backup integrity, broken links, and a side-by-side workspace diff before restoring. Restores strictly create an **isolated local copy** without overwriting your primary `moonstone.db`, allowing 1-click switching between restored copies and your primary workspace with zero automatic network calls or sync collisions.
- **End-to-End Encrypted (E2EE) Cloud Folder Sync**: Sync projects, topics, versioned messages, and structured project memories across machines through Dropbox / OneDrive (automatically normalized to `<cloud-root>/moonstone`) or any synced folder — complete with deletion tombstones, forward-compatible quarantine for newer event schemas, and cross-workspace rebind guards.
- **Non-Destructive Migration from Mayflower**: Automatically copies legacy Mayflower SQLite data, encrypted secrets, usage ledgers, and extensions on first run without deleting original files.

---

## Privacy, Security & Compliance

1. **Direct Local Execution — Zero Third-Party Relay**: API requests go straight from your machine to your configured HTTPS endpoint (or local loopback `127.0.0.1` / `localhost`). Direct CLI turns spawn locally installed official CLI binaries directly from Rust with no Moonstone intermediary server.
2. **Native Credential Encryption & Subprocess Isolation**:
   - API keys and sync passphrases are encrypted via native OS facilities (Windows DPAPI `CryptProtectData`, macOS Keychain, or restricted local keystore on Linux) and never touch `localStorage`, SQLite, `.json` exports, `.mbkp` backups, or logs in plaintext.
   - Environment-variable auth (`*_API_KEY` / `*_BASE_URL`) is also supported. Secrets are piped via stdin rather than command-line flags, and unrelated `*_API_KEY` / `*_BASE_URL` variables are scrubbed before spawning Direct CLI subprocesses.
   - Editing the Base URL of a keyed provider requires explicit re-confirmation, and automatic update checks can be toggled off at any time.
3. **Outbound Transparency & Billing Notice**:
   - Moonstone transmits only the current prompt, explicit attachments/selections, and authorized topic context (verifiable in the Send Payload Preview) — never scanning unrelated folders or leaking memories across projects.
   - Explicit confirmation gates first-time sends to external models, cross-model reply quotes, and cross-model memory extractions.
   - External model calls may incur provider billing and logging under each provider's policies; clicking **Stop** terminates local waiting and kills local child processes, **which cannot guarantee that a remote provider halts generation or billing immediately**.
4. **Direct CLI Sandbox & Permission Boundaries**:
   - Direct CLIs run in read-only `Plan` mode by default (`codex --sandbox read-only`, `agy --mode plan --sandbox`, `grok --permission-mode plan`, `opencode --agent plan`) and never bypass interactive permission gates.
   - `Build` mode requires explicit project write authorization and atomic write-lock acquisition; if headless execution hits an unapproved interactive tool prompt, Moonstone automatically retries in stricter read-only context mode and discloses skipped tools.
5. **Third-Party Trademarks & Terms**: `Codex`, `Antigravity`, `Grok`, `OpenCode`, `DeepSeek`, `Ollama`, `LM Studio`, and related marks belong to their respective owners. Moonstone is an independent client with no affiliation or endorsement. Use only accounts, keys, models, and extensions you are authorized to use under each provider's terms.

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
