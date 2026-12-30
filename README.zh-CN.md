# Moonstone — 本地优先的多 AI / 多大模型协同桌面工作台

[English](./README.md) | **简体中文**

[![Latest Release](https://img.shields.io/github/v/release/rshun/moonstone?style=flat-square&label=下载最新版)](https://github.com/rshun/moonstone/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/rshun/moonstone/total?style=flat-square&color=0d9488&label=累计下载)](https://github.com/rshun/moonstone/releases)
[![Platforms](https://img.shields.io/badge/平台-Windows%20%7C%20macOS%20%7C%20Linux-475569?style=flat-square)](https://github.com/rshun/moonstone/releases/latest)
[![Built with Tauri 2](https://img.shields.io/badge/Tauri%202-Rust%20%2B%20Vue%203-24C8DB?style=flat-square)](https://v2.tauri.app/)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg?style=flat-square)](./LICENSE)

**Moonstone**（原名 *Mayflower*）是一款基于 **Tauri 2 + Vue 3 + Rust** 构建的开源、轻量级、**本地优先多 AI 桌面客户端与多 Agent 研发协同工作台**（原生支持 **Windows `x64` / `Arm64`**、**macOS `Apple Silicon`** 与 **Linux `x86_64` `.deb` / `.rpm`**）。

告别在多个终端窗口与单一模型聊天网页之间来回复制粘贴：Moonstone 将你本机已登录的**官方 AI 编程 CLI**（`OpenAI Codex CLI`、`Google Antigravity CLI`、`xAI Grok CLI`、`OpenCode`）、**本地开源模型服务**（`Ollama`、`LM Studio`）、**主流云端大模型 API**（`Claude`、`OpenAI`、`Gemini`、`DeepSeek`、`Kimi`、`Qwen 通义千问`、`GLM 智谱`、`MiniMax`、`OpenRouter`）以及 **MCP（Model Context Protocol）工具生态**统一纳入「群组 → 工作项目 → 话题」三级工程空间——支持多模型并排对比、顺序接力辩论、匿名交叉评审、结构化项目记忆、发送前上下文快照核查与严格的本地安全边界。

> **[下载最新版本（Windows / macOS / Linux）](https://github.com/rshun/moonstone/releases/latest)** — 原生 Rust/Tauri 轻量体积、免注册账号、无第三方云端中转、无遥测上报。

### 界面预览

![Moonstone 工作台总览](./docs/images/overview-zh.png)

<!--
演示视频（将 .mp4 直接拖入 GitHub 任意 Issue/PR 评论框上传后，把生成的链接贴在下方即可自动渲染播放器）：
https://github.com/user-attachments/assets/your-demo-video-id
-->

### 目录导航

- [为什么选择 Moonstone？](#为什么选择-moonstone)
- [支持的 AI CLI、本地模型服务、云端 API 与扩展协议](#支持的-ai-cli本地模型服务云端-api-与扩展协议)
- [与其他工具的定位对比](#与其他工具的定位对比)
- [30 秒快速上手](#30-秒快速上手)
- [核心特性](#核心特性)
- [技术架构与工程质量](#技术架构与工程质量)
- [隐私、安全与合规披露](#隐私安全与合规披露)
- [常见问题（FAQ）](#常见问题faq)
- [本地开发与打包](#本地开发与打包)

---

## 为什么选择 Moonstone？

传统 AI 桌面客户端大多只围绕「单模型一对一 HTTP 问答」设计；而纯终端 AI 编程 CLI 虽然贴近代码库，却很难让多个模型针对同一架构方案做交叉质询、盲评打分或沉淀长期工程决策。

Moonstone 专为在真实代码仓库上**同时调度多个模型与本机 CLI** 的开发者打造：

- **统一「引擎 → 子模型」中枢**：一次配置本机 CLI、本地模型服务（`Ollama` / `LM Studio`）与云端 API 服务商。同一服务商只需加密保存一次 API Key，即可勾选启用多个子模型分别加入群聊或私聊；远端模型下线时支持**一键原位替换接替**，完整保留项目、群席位与历史对话。
- **并排对比、顺序接力讨论与匿名交叉评审**：在同一话题点选 2 个以上模型，支持**顺序接力**（`1 → 2 → 3`，可精确控制后续模型是否可见前序回复）与**并发并排对比**；支持带完整 Markdown 展开与一键溯源定位的引用讨论、**盲评匿名交叉评审（`Candidate A/B/C`）+ 一键按评审意见生成修订稿**、方案采纳与流式阶段会议报告。
- **绑定本地代码库与受控 CLI 执行边界**：项目可绑定本地 Git 仓库，支持 `@项目文件` 与本地零依赖 `PDF` / `DOCX` 章节按需摘取；直连 CLI 默认运行在只读 `Plan` 沙箱，仅在显式授予**单次写授权**或项目可写权限时才获取原子写锁执行 `Build` 修改，并自动采集执行前后 Git 变更基线。
- **结构化项目记忆与 100% 透明的发送前快照**：按项目严格隔离沉淀**架构决策**、**开发规范**与**踩坑记录**（绝不跨项目或跨私聊串味）；发送前可逐个目标模型核查**不可变发送快照预览**（精确到三层字节数、Token 预算与单轮临时排除项）。

---

## 支持的 AI CLI、本地模型服务、云端 API 与扩展协议

| 接入类别 | 内置支持范围 | 认证与连接方式 |
| :--- | :--- | :--- |
| **本机官方 AI 编程 CLI** | **OpenAI Codex CLI** (`codex`)、**Google Antigravity CLI** (`agy`)、**xAI Grok CLI** (`grok`)、**OpenCode CLI** (`opencode`) | Rust 子进程直接复用本机已登录 CLI 会话，免填 API Key；默认只读 `Plan` 沙箱模式 |
| **本地开源大模型服务** | **Ollama** (`127.0.0.1:11434`)、**LM Studio** (`127.0.0.1:1234`) | 免 API Key；自动探测本地已加载开源模型（`Llama`、`Qwen`、`DeepSeek-R1`、`Gemma`、`Mistral` 等） |
| **内置云端大模型 API** | **Anthropic Claude**、**OpenAI** (`GPT`)、**Google Gemini**、**DeepSeek**、**Kimi (月之暗面 Moonshot)**、**Qwen (阿里云百炼 / 通义千问)**、**GLM (智谱清言)**、**MiniMax** | 本机直连官方 HTTPS 接口；密钥经系统原生凭据库加密存储（Windows DPAPI / macOS Keychain / Linux 受限密钥库）或读取 `*_API_KEY` 环境变量 |
| **聚合网关与自定义兼容接口** | **OpenRouter**、**LiteLLM**、**vLLM**、**SiliconFlow (硅基流动)**、企业自建网关及任意 OpenAI 兼容 `/v1/chat/completions` 接口 | 支持自定义 Base URL、自动拉取远端模型列表与手动添加模型 ID |
| **工具协议与研发规范生态** | **MCP (`Model Context Protocol`)**（`stdio` 与 Streamable HTTP）、**`AGENTS.md`**（全局与项目级规范）、**`SKILL.md`**（`~/.moonstone/extensions.json`） | 自动聚合多客户端 JSON / TOML MCP 配置，支持服务健康探测与 HTTP API 工具调用闭环 |

---

## 与其他工具的定位对比

| 能力维度 | 常规单对话 AI 桌面客户端 | 纯终端 AI 编程 CLI | **Moonstone 多 AI 桌面工作台** |
| :--- | :--- | :--- | :--- |
| **本机官方 CLI + 云端 API + Ollama/LM Studio 同屏混用** | 仅支持 HTTP API / 本地接口 | 单终端仅限单一厂商 CLI | **三类引擎在同一工程话题内无缝混编协同** |
| **多模型顺序接力辩论与并排分栏对比** | 需手动跨标签页复制粘贴 | 需手动跨终端复制粘贴 | **原生 `1 → 2 → 3` 接力、并排对比网格与一键采纳** |
| **匿名多模型盲评（Peer Review）与定向修订** | 无 | 无 | **自动抹除厂商身份盲评打分，勾选意见一键生成修订稿** |
| **可折叠引用深聊与分支子话题溯源** | 基础单层回复 | 纯文本滚动历史 | **紧凑摘要 + 展开完整 Markdown 引用卡 + 一键定位原文与分支话题溯源** |
| **结构化项目记忆（决策 / 规范 / 踩坑）** | 全局混杂记忆或纯系统提示词 | 静态 Markdown 文件 | **项目级物理隔离、模型白名单、`@记忆` 按需挂载与冲突对比** |
| **逐模型发送前报文与 Token 预算核查** | 黑盒上下文截断 | 黑盒提示词拼接 | **逐模型不可变字节/Token 快照预览，支持单轮勾选剔除任意条目** |
| **项目写锁、单次写审批抽屉与 Git 变更基线** | 不涉及本地工程写保护 | 各 CLI 独立终端确认 | **统一活跃任务与共享单次写审批抽屉 + 崩溃残留写锁安全恢复** |
| **安装包体积与数据主权** | 多为重型 Electron + 强制账号云同步 | 仅本地终端状态 | **轻量 Tauri 2 + Rust + 本地 SQLite + `.mbkp` 白名单备份 + 可选 E2EE 同步** |

---

## 30 秒快速上手

使用 Moonstone **无需**部署任何本地守护进程、Docker 容器或第三方中转后端。

### 1. 下载安装

前往 **[GitHub Releases](https://github.com/rshun/moonstone/releases/latest)** 下载对应平台原生安装包：

- **Windows**：`x64` 与 `Arm64` 安装包（`-setup.exe` / `.msi`）
- **macOS**：Apple Silicon（`aarch64.dmg`）
- **Linux**：`x86_64` 软件包（`.deb` / `.rpm`）

> **macOS 提示**：当前安装包尚未进行 Apple 公证。拖入 `/Applications` 后若系统提示“已损坏”或“无法验证开发者”，在终端执行以下命令清除隔离属性即可正常打开：
>
> ```bash
> xattr -cr /Applications/Moonstone.app
> ```

### 2. 两步式 AI 接入向导启用模型

首次启动可通过 **✨ 两步式 AI 接入向导** 一键扫描本机环境（也可随时点击左下角 **⚙️ 设置 → 引擎**）：

- **第一步：左右分栏选择并配置模型**
  - **本机直连 CLI 与本地模型**：直接复用本机已登录的 `codex`、`agy`、`grok`、`opencode`，或自动连接本地运行中的 `Ollama` / `LM Studio`（零 API Key）。
  - **云端 API**：选择内置预设（`DeepSeek`、`Claude`、`OpenAI`、`Gemini`、`Kimi`、`Qwen`、`GLM`、`MiniMax`）或自定义兼容接口，保存一次 API Key 即可按需勾选子模型；新添加的模型默认自动加入群聊（亦可一键勾选同步加入私聊）。
- **第二步：新建首个群聊工程项目**
  - 输入项目名称并可选绑定本地代码仓库目录（默认安全只读），创建后自动进入多 AI 协同话题。

### 3. 在工程话题中多模型协同

1. 新建 **工作项目**（或一键扫描导入 `~/.claude/projects`、`~/.codex` 本地项目及 `.json` 项目包）。
2. 进入 **话题**，在目标栏点选多个模型（或在输入框内 `@点名`、`@项目文件`、`@记忆`）发起讨论。
3. 并排对比各模型方案、对关键段落发起引用追问、执行匿名交叉评审或快速裁决，一键采纳最佳方案并沉淀为**阶段会议报告**或**结构化项目记忆**。

---

## 核心特性

### 1. 多模型接力讨论、并排对比与匿名交叉评审
- **顺序接力与并排分栏对比**：支持 `1 → 2 → 3` 顺序接力（通过「共享群上下文」开关控制后续模型是否参考前序回答）与并发并排对比网格。
- **匿名交叉评审与一键修订稿（`REV-01 ~ REV-04`）**：自动隐去候选模型真实名称与厂商自称，以盲评编号（`候选方案 A / B / C`）交由评审模型独立打分质询；支持勾选认可的评审意见，一键指令原模型或指定模型输出定向修订稿。
- **可折叠富文本引用卡片与分支子话题溯源（`NAV-01`）**：在时间线与并排对比视图中引用全文或选中片段时，自动渲染「2 行紧凑摘要 + 一键展开完整代码高亮 Markdown + 『定位原文 ↗』（自动横向/纵向滚动聚焦源列卡片并提供原阅读位置一键返回）」；亦可从任意消息派生**分支子话题**并双向追溯来源。
- **多版本回答链与可预览撤销采纳**：重新生成或切换模型重答自动归入同一消息卡片的多版本链；一键「采纳此方案」自动排除同轮其余候选，随时可带恢复预览地「撤销采纳」。

### 2. 结构化项目记忆（`MEM-01 ~ MEM-03`）
- **三类工程记忆与新旧替代链**：按项目隔离管理**架构决策（Decision）**、**开发规范（Convention）**与**踩坑记录（Pitfall）**，完整追溯源话题/消息/版本（源消息删除自动标记断链）、替代链（`Supersede`）及**允许接收的模型白名单**。
- **从阶段报告与置顶消息半自动提炼**：透明披露接收模型与源材料 Token 估算，提取草稿确认前绝不生效，遇到相似或冲突记忆时提供**并排差异对比**（支持编辑、新增、替代旧记忆、合并或忽略）。
- **按需 `@记忆` 与零向量库毫秒级检索**：生命周期状态与注入模式（默认按需 `@记忆` / 常驻自动注入 / 仅归档）解耦，发送快照单独核算记忆 Token 占用并自动去重。

### 3. 发送前不可变快照、本地 `PDF`/`DOCX` 章节摘取与长对话导航
- **逐模型不可变发送快照预览**：发送前精确查看每个目标模型的原文/序列化/宿主三层字节数与 Token 拆分，支持单轮临时排除任意历史消息、附件、Skill、项目背景或项目记忆（含「仅当前问题」「排除其他 AI」预设）及脱敏明文复制。
- **本地零依赖 `PDF` 与 `DOCX` 离线解析摘取（`DOC-01`）**：由 Rust 后端在本地离线解析 `.pdf` 与 `.docx` 技术文档，支持预览章节/页码结构并仅勾选所需段落挂载发送，杜绝整份大文档盲目塞爆上下文。
- **长对话目录大纲与草稿防丢**：顶栏 **📑 目录** 聚合全部提问、阶段报告与置顶收藏；每个会话独立持久化草稿、引用、`@项目文件`、已选 Skill 与 `@记忆`，重启自动校验恢复且绝不自动误发。

### 4. 代码仓库写保护、活跃任务审批抽屉与开放生态（`MCP` / `AGENTS.md` / `SKILL.md`）
- **活跃任务抽屉、共享单次写审批与崩溃写锁恢复（`TASK-01 ~ TASK-03`）**：在顶栏**活跃任务抽屉**集中管控所有运行中模型、项目写锁与待处理写请求；支持授予**仅本轮有效的单次写授权**（无需永久放开项目只读开关），并在异常中断重启后结合 Git 工作区变更摘要安全核查与清理残留写锁。
- **执行前后 Git 基线快照与动态提示词变量**：直连 CLI `Build` 执行前后自动采集只读 Git 快照，精准区分本轮新增改动与既有未提交修改并对越界改动告警；预设与 `⚡ 短语` 支持 `{{project}}`、`{{topic}}`、`{{branch}}`、`{{selection}}`、`{{files}}`。
- **原生兼容 `AGENTS.md`、共享 `SKILL.md` 与多源 `MCP`**：自动加载全局与仓库级 `AGENTS.md`，挂载多目录 `SKILL.md`，聚合跨客户端 JSON/TOML `MCP` 服务并驱动工具调用闭环。

### 5. 白名单便携备份（`.mbkp`）、独立副本恢复与 E2EE 云同步
- **存储核查与 `.mbkp` 白名单备份**：在 **设置 → 数据 → 备份** 只读核查磁盘文件体积与 SQLite 逻辑分布；通过严格字段白名单导出单文件 `.mbkp` 备份包（彻底剥离密钥引用、同步口令、本机路径、可写授权与同步队列，写后执行 `SHA-256` 校验与敏感词扫描）。
- **恢复前差异对比与独立副本隔离浏览**：恢复前预览项目/话题/消息差异并写入**独立本地恢复副本**（绝不覆盖主库 `moonstone.db`），支持一键无缝切换主工作区与历史副本（浏览副本期间零自动发网、零云同步干扰）。
- **端到端加密（E2EE）跨设备网盘同步**：支持 Dropbox、OneDrive（自动规范化至 `<网盘根目录>/moonstone`）或任意同步目录，内置口令轮换代次分段、删除墓碑与防串库重绑保护。

---

## 技术架构与工程质量

- **桌面宿主与后端（`src-tauri/`）**：**Rust** + **Tauri 2** + 内置 **SQLite (`rusqlite`)** —— 负责系统原生凭据加密（DPAPI / Keychain / 受限密钥库）、直连 CLI 子进程调度与环境变量净化、本地 `PDF`/`DOCX` 解析、Git 快照对比、MCP `stdio`/HTTP 桥接、`.mbkp` 白名单归档、E2EE 同步日志与跨平台单实例唤醒。
- **前端界面（`src/`）**：**Vue 3** (`<script setup>` + TypeScript) + **Pinia** + **Vite**，集成 `marked` + `DOMPurify` + `highlight.js` + `KaTeX` + `Mermaid` 安全渲染及完整中英双语（`zh-CN` / `en`）无残留切换。
- **自动化测试门禁（`tests/` & `src-tauri/src/`）**：160+ 项前端逻辑与双语 SSR 回归测试 + 100+ 项 Rust 后端单元测试，覆盖 Windows、macOS、Linux 全平台 CI。

---

## 隐私、安全与合规披露

1. **纯本机直连、零第三方中转**：API 请求由你的设备直接发往所配置的 HTTPS 接口（或本机 `127.0.0.1` / `localhost`）；直连 CLI 由 Rust 直接调用本机已安装的官方 CLI 二进制，不经过任何 Moonstone 服务器。
2. **原生凭据加密与子进程隔离**：
   - API 密钥与云同步口令统一经操作系统原生凭据能力加密，绝不以明文写入 `localStorage`、SQLite、`.json` 导出包、`.mbkp` 备份包或日志。
   - 密钥仅经标准输入传递，启动直连 CLI 子进程前自动剥离无关 `*_API_KEY` / `*_BASE_URL` 环境变量。
   - 修改已有密钥服务商的 Base URL 强制二次确认；自动更新检查可随时关闭（有新版本时仅在左下角 `⚙️ 设置` 右侧展示静默更新图标，点击即可一键自动下载更新）。
3. **外发透明确认与计费提示**：
   - 首次向外部模型外发数据、跨模型引用回复或跨模型提取记忆均会显式提示确认。
   - 外部模型调用遵循对应服务商计费与隐私条款；点击「停止」会立即终止本机等待并结束本地子进程，**但无法保证远端 API 服务端立即停止生成或计费**。
4. **直连 CLI 沙箱边界**：
   - 直连 CLI 默认携带只读 `Plan` 参数运行（`codex --sandbox read-only`、`agy --mode plan --sandbox`、`grok --permission-mode plan`、`opencode --agent plan`），绝不绕过安全权限门禁。
5. **第三方商标声明**：`OpenAI`、`Codex`、`Anthropic`、`Claude`、`Google`、`Gemini`、`Antigravity`、`xAI`、`Grok`、`OpenCode`、`DeepSeek`、`Moonshot`、`Kimi`、`Qwen`、`GLM`、`MiniMax`、`Ollama`、`LM Studio` 等名称归各自权利人所有，Moonstone 与其无隶属或背书关系。

---

## 常见问题（FAQ）

### 可以完全离线搭配本地开源模型使用吗？

可以。只需启动本机 **Ollama** 或 **LM Studio**（免 API Key）并在设置中关闭自动检查更新，所有对话、项目记忆、本地 `PDF`/`DOCX` 解析与 `.mbkp` 备份均 100% 在本机 SQLite 离线运行。

### 已经订阅并登录了官方 AI 编程 CLI，还需要额外购买 API Key 吗？

不需要。只要本机已安装并登录 `codex`、`agy`、`grok` 或 `opencode`，Moonstone 的 AI 接入向导即可直接识别并复用现有 CLI 会话，还能让它们与云端 API 或本地 Ollama 模型在同一个工程话题内协同讨论。

### 导出的 `.json` 项目包可以在 Codex 或 Antigravity 等其他工具里使用吗？

Moonstone 导出的 `.json` 项目包采用结构清晰、已剥离敏感凭据的 UTF-8 明文 JSON（包含项目背景、话题结构与多版本 Markdown 消息），既可跨设备导入任意 Moonstone 实例，也可直接作为上下文参考文件投喂给 Codex、Antigravity 等本地编程 Agent 读取分析。

---

## 本地开发与打包

```bash
# 1. 安装前端依赖
npm install

# 2. 启动桌面端开发模式（Tauri 2 + Vite）
npm run tauri:dev

# 3. 运行 TypeScript 类型检查与前端生产构建
npm run build

# 4. 运行前端与双语 SSR 单元测试套件
node --no-enable-source-maps --experimental-strip-types --test tests/*.test.mjs

# 5. 运行 Rust / SQLite / 备份与同步后端单元测试
cargo test --manifest-path src-tauri/Cargo.toml --lib

# 6. 打包当前平台原生安装包（Windows / macOS / Linux）
npm run tauri:build
```

## 开源许可

本项目基于 [Apache License 2.0](./LICENSE) 开源。
