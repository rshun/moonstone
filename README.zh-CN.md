# Moonstone — 本地优先的多 AI 桌面工作台

[English](./README.md) | **简体中文**

[![Latest Release](https://img.shields.io/github/v/release/rshun/moonstone?style=flat-square&label=下载最新版)](https://github.com/rshun/moonstone/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)
[![Built with Tauri 2](https://img.shields.io/badge/Tauri%202-Rust%20%2B%20Vue%203-24C8DB?style=flat-square)](https://v2.tauri.app/)

**Moonstone**（原名 *Mayflower*）是一款基于 **Tauri 2 + Vue 3 + Rust** 构建的轻量级、本地优先跨平台桌面工作台（支持 **Windows / macOS**）。它把你本机的**官方 AI CLI**（`Codex`、`OpenCode`、`Grok`、`Antigravity`）、**OpenAI 兼容 / DeepSeek API**，以及可选的本地 `agent-bot` 实例整合到同一个「群组 → 工作项目 → 话题」结构化研发空间里——支持多 AI 顺序接力讨论、交叉裁决、会议纪要与严格的本地安全边界。

> **[下载最新版本（Windows / macOS）](https://github.com/rshun/moonstone/releases/latest)** — 免注册账号、无第三方云端中转、无遥测上报。

<!--
### 界面预览与演示（补充截图/视频后取消注释即可）

![Moonstone 工作台总览](./docs/images/overview-zh.png)

演示视频（将 .mp4 直接拖入 GitHub 任意 Issue/PR 评论框上传后，把生成的链接贴在下方即可自动渲染播放器）：
https://github.com/user-attachments/assets/your-demo-video-id
-->

---

## 为什么做 Moonstone？

市面上大多数桌面 AI 客户端只围绕「单个 HTTP API 一对一聊天」设计。Moonstone 面向在真实代码仓库里同时协同**多个模型与本机 CLI** 的开发者：

- **多 AI 群聊、顺序接力讨论、裁决与会议纪要**：在同一个话题里勾选多个 AI，按**顺序模式**（`1 → 2 → 3`，通过「共享群上下文」开关严格控制后续 AI 是否可见前序回复）或**并发模式**输出对比；一键发起 **快速裁决（Quick Judge）** 交叉点评，或流式生成结构化 **会议报告（Meeting Report）**（支持随时中断与「只看会议报告」筛选）。
- **本机官方 CLI 直连（无需额外 API 费用）**：由 Rust 后端直接调用你本机已登录的官方 CLI（`Codex`、`OpenCode`、`Grok`、`Antigravity`），支持流式输出、思考过程折叠、耗时与 Token 统计、模型切换。默认运行在只读 `plan` 沙箱模式，并支持在绑定项目目录后显式切换为受原子写锁保护的 `build` 写入模式。
- **开箱即用的 OpenAI 兼容 & DeepSeek API**：内置主流厂商预设与自定义 Base URL，支持 SSE 流式输出、`/models` 拉取、推理思考折叠、图片附件（Vision），以及接入 MCP 服务的完整工具调用闭环。
- **系统原生密钥安全与本地优先**：轻量 Tauri 2 原生壳（非 Electron）；API 密钥与本地令牌统一通过 **Windows DPAPI** 或 **macOS Keychain** 加密存储，绝不以明文落入 `localStorage`、SQLite、日志或导出包；支持可选的**端到端加密（E2EE）跨设备云目录同步**。

---

## 30 秒快速上手

使用 Moonstone **不需要** 预先部署任何后端或 `agent-bot`。

### 1. 下载安装

前往 **[GitHub Releases](https://github.com/rshun/moonstone/releases/latest)** 下载对应平台安装包（Windows `.msi` / `.exe`，macOS Apple Silicon & Intel `.dmg`）。

> **macOS 提示**：当前版本安装包尚未做 Apple 签名/公证。拖入 `/Applications` 后若系统提示“已损坏”或“无法验证开发者”，在终端执行以下命令清除隔离属性即可打开：
>
> ```bash
> xattr -cr /Applications/Moonstone.app
> ```
>
> **Linux 提示**：CI 暂未发布 Linux 预编译包，但可直接按文末说明从源码本地构建。

### 2. 接入你的第一个 AI（任选其一）

- **方式 A — 本机官方 CLI 直连（免额外买 API Key）**
  1. 确认本机已安装并登录至少一个受支持的官方 CLI（`codex`、`opencode`、`grok` 或 `agy`）。
  2. 打开 Moonstone，通过引导向导或点击 **添加 Bot → 本机直连 CLI** 选择对应引擎保存即可。
  3. 默认以安全只读的 `plan` 模式运行。
- **方式 B — OpenAI 兼容 / DeepSeek API**
  1. 点击 **添加 Bot → API**，选择内置厂商预设（或填写自定义 Base URL）并填入 API Key（立即通过 Windows DPAPI 或 macOS Keychain 加密保存）。
  2. 点击拉取模型列表，选定默认模型即可开聊。

### 3. 在工程话题里协同多个 AI

1. 新建 **工作项目**（或一键批量导入 `~/.claude/projects`、`~/.codex` 及任意本地开发目录下的既有项目）并绑定本地代码目录。
2. 进入 **话题**，在输入框上方勾选 2 个以上 AI（或 `@点名`）发起提问。
3. 支持顺序/并发对比、按指定 AI 或「只看会议报告」筛选视图，以及随时触发 **快速裁决** 与 **会议报告**。

---

## 核心特性

- **「群组 → 工作项目 → 话题」三级工程化工作区**
  - **批量导入本机 AI 项目**：扫描并批量导入 **Claude Code**（`~/.claude/projects`）、**Codex**（`~/.codex`）及任意指定开发总目录下的既有项目，自动识别技术栈与 AI 规则文件。
  - **目录边界、Git 分支指示与并发写锁**：项目级绑定本机工作目录、共享背景说明及可写目录白名单，输入框上方实时展示当前绑定仓库的 Git 分支，并提供同项目多话题并发写文件的原子互斥锁与接管提醒。
  - **72+ 分类图标库、归档与脱敏 JSON 导出**：工作项目与话题均支持 4 大分类 72 个精选图标 + 任意 Emoji；归档与移除仅清理工作台记录，绝不触碰本机磁盘代码目录；支持将整项目及脱敏历史会话导出为 `.json`。
- **多 AI 协同、裁决与报告**
  - **顺序（`1 → 2 → 3`）与并发对比**：顺序模式下后续 AI 是否可见前序回复严格受顶部「共享群上下文」开关控制；点击中断立即取消排队队列并中止当前等待。
  - **快速裁决（Quick Judge）与会议报告（Meeting Report）**：支持指定评判模型对多 AI 回答做横向裁决，或将长对话流式汇总为结构化会议报告（支持中断与「只看会议报告」一键筛选）。
  - **三级模型覆盖与群聊气泡配色**：支持按「话题 > 项目 > Bot 默认」优先级独立覆盖模型；群聊中自动为不同 Bot 叠加自适应明/暗主题的柔和区分底色。
  - **隔离 1v1 Bot 私聊**：侧边栏可一键折叠/展开所有 Bot 私聊列表并汇总未读角标，与群组话题上下文完全隔离。
- **通用目录 Skill & MCP 扩展**
  - 通过 `~/.moonstone/extensions.json` 指针管理通用 `skills/` 目录列表（预设关联 `~/.gemini/config/skills`、`~/.agents/skills`、`~/.moonstone/skills` 及项目 `.agents/skills`）与标准 `mcp_config.json`。
  - 支持输入框按需挂载 Skill、Stdio / Streamable HTTP MCP 服务探测及 HTTP API Bot 自动工具调用闭环（敏感 `env`/`headers` 仅保留在 Rust 后端，前端与日志脱敏）。
- **现代轻 3D 视觉与高频效率体验**
  - 支持 **明亮 / 柔和暗色 / 跟随系统** 三态亮度与 **6 套精选配色主题**（月光石蓝、松林翡翠、琥珀暖砂、樱雾玫瑰、星云紫晶、极简石墨），支持代码高亮、KaTeX 公式与 Mermaid 图表渲染。
  - **交互与导航增强**：`Ctrl+K` / `Cmd+K` 全局快速跳转、右侧滚动轨（回顶 / 上一条 AI / 下一条 AI / 回底）、按 AI 或会议报告筛选、新上下文分隔线、System Prompt 预设、拖拽/粘贴文件与图片附件、一键重答/换 Bot 重答/编辑重发、本地 SQLite WAL 全文搜索与单实例唤醒。
  - **可选 E2EE 云目录同步**：基于任意本地云盘同步目录实现跨设备端到端加密同步。
- **旧版 Mayflower 无损自动迁移**
  - 首次启动 Moonstone 时，自动以**只复制、不删除旧文件**的方式迁移历史 SQLite 数据库（`dev.mayflower.workbench/mayflower.db` → `dev.moonstone.workbench/moonstone.db`，通过 `VACUUM INTO` 合并 WAL）、加密密钥、用量账本与 `~/.mayflower` 扩展目录至 `~/.moonstone`，并向下兼容历史 `mayflower.*` 导出包与同步数据。

---

## 隐私、安全与合规披露

1. **纯本机直连、无第三方中转**：API 模式由本机直接向你填写的 HTTPS 接口（或本机回环 `http://127.0.0.1` / `localhost`）发起请求；本机 CLI 直连模式由 Rust 后端直接以子进程方式调用你本机已安装的官方 CLI，绝不经过任何 Moonstone 中转服务器。
2. **API 密钥保护与最小隔离**：
   - 界面输入的 API 密钥与本地 `agent-bot` 的 `DESKTOP_TOKEN` 均通过操作系统原生凭据能力保护（Windows 使用 DPAPI `CryptProtectData` 加密后存放于应用数据目录 `secrets/`，外部密钥与本地令牌采用独立命名空间隔离；macOS 通过 `/usr/bin/security -i` 写入系统 Keychain），绝不以明文写入 `localStorage`、SQLite、JSON 导出或日志；删除 Bot 时同步清理对应密钥。
   - 兼容保留环境变量模式（`*_API_KEY` / `*_BASE_URL`）。发起请求时密钥仅通过系统 `curl` 标准输入传递，不出现在命令行参数中；启动本机直连 CLI 子进程时自动清理无关的 `*_API_KEY` / `*_BASE_URL` 环境变量，防止跨 Bot 密钥泄露。
   - 修改兼容接口 Base URL 时若已存在加密密钥，界面会强制二次确认，防止密钥误发至未受信任地址。
   - 侧边栏底部提供「自动查更新: 开/关」与手动「检查更新」按钮；关闭自动查更新后仅在手动点击时访问 GitHub Releases。
3. **外发内容、首次确认与计费风险**：
   - 外部 API 与直连 CLI 模式下，Moonstone 仅发送当前用户文字、显式引用以及本话题中与该 Bot 相关的近期对话，不会主动扫描无关项目文件，也不会将无关群聊历史外发给未被点名的 Bot。
   - 首次向外部 API / 直连 Bot 发送消息前会弹窗确认（可按 Bot 记住），群聊中引用其他 Bot 回复后再发给外部/直连模型时每次都会再次显式提醒。
   - 外部模型调用可能产生费用或被服务商留存日志；点击「中断」仅立即终止本机等待并杀死本地子进程，**无法保证远端服务立即停止生成或停费**。
4. **本机直连 CLI 权限边界**：
   - 直连 CLI 默认在项目绑定目录（未绑定时为 Moonstone 独立临时目录）中以只读 / `plan` 模式运行（`codex --sandbox read-only`、`agy --mode plan --sandbox`、`grok --permission-mode plan`、`opencode --agent plan`），不绕过权限审批。
   - 切换至 `build` 写入模式需显式开启、绑定项目目录并受项目级原子写锁保护。
   - 直连 CLI 允许按本机全局配置复用已安装的 Skill 与 MCP 工具；当无交互后台模式遇到未预授权审批拦截时，Moonstone 不绕过权限，而是自动以更收敛的纯只读参数重试一次并在回复末尾透明标注被跳过的工具名称。
5. **第三方品牌与条款声明**：`Codex`、`Antigravity`、`Grok`、`OpenCode`、`DeepSeek` 等名称与服务归各自权利人所有，Moonstone 与其无隶属或背书关系。请仅使用本人合法获授权的账号、密钥、模型与扩展，并遵守对应服务商的使用条款。

---

## 进阶：接入本地 `agent-bot` 实例（可选）

如果你在本机 `127.0.0.1` 运行了 `agent-bot` 常驻实例，Moonstone 同时提供按需发现与可视化运维控制台：

- **按需扫描本机实例**：启动时不自动扫描；点击侧边栏 `🔍 扫描本机` 后才读取 `%LOCALAPPDATA%\AgentBot\instances.json`（Windows）或 `~/.local/share/agent-bot-instances/instances.json`（macOS / Linux），并由 Rust 后端安全加载各实例 `.env` 中的端口与 `DESKTOP_TOKEN`。
- **界面一键运维与 `/` 斜杠菜单**：支持离线实例后台无黑框拉起（`CREATE_NO_WINDOW`）、在线优雅停机与平滑重启、免管理员权限切换开机自启、实时查看 `bot.log`、一键 `/mcp` 诊断，以及通过输入框 `/ 菜单` 与 `＋` 快捷动作菜单调用完整 `agent-bot` 指令。

### 1. 生成 64 位随机 `DESKTOP_TOKEN`（任选其一）

`DESKTOP_TOKEN` 由你在本机生成，用于保护本地 `127.0.0.1` 上的 `agent-bot` 桌面接口。

```powershell
# Windows PowerShell（系统密码学安全随机数）
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString("x2") }) -join ""
```

```bash
# Python（Windows / macOS / Linux 通用）
python -c "import secrets; print(secrets.token_hex(32))"

# Node.js
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# OpenSSL（macOS / Linux）
openssl rand -hex 32
```

### 2. 配套 `agent-bot` 启动示例（Codex + Antigravity 双实例联调）

> 以下配置仅使用占位符，请替换为本机生成的随机 Token 与实际路径，切勿将真实凭据提交到仓库。

**实例 1：Codex（端口 `18791`）**

```env
BOT_ENGINE=codex
DESKTOP_LISTEN=127.0.0.1:18791
DESKTOP_TOKEN=your_codex_desktop_token_here
DESKTOP_BOT_NAME=Codex
DESKTOP_BOT_HANDLE=codex
DATA_DIR=./data-codex
GROUP_BUS_DIR=./shared-group-bus
```

**实例 2：Antigravity（端口 `18792`）**

```env
BOT_ENGINE=antigravity
DESKTOP_LISTEN=127.0.0.1:18792
DESKTOP_TOKEN=your_antigravity_desktop_token_here
DESKTOP_BOT_NAME=Antigravity
DESKTOP_BOT_HANDLE=antigravity
DATA_DIR=./data-antigravity
GROUP_BUS_DIR=./shared-group-bus
```

启动 `agent-bot` 后，在 Moonstone 左侧添加或编辑对应 Bot 实例，填入相同端口与 `DESKTOP_TOKEN`，点击 **「测试连接」** 验证通过后保存即可。

---

## 本地开发与打包

```bash
# 1. 安装前端依赖
npm install

# 2. 启动桌面端开发模式（Tauri 2 + Vite）
npm run tauri:dev

# 3. 运行 TypeScript 类型检查与前端构建
npm run build

# 4. 运行前端单元测试
node --experimental-strip-types --test tests/*.test.mjs

# 5. 运行 Rust / SQLite 后端单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 6. 打包 Windows / macOS 原生安装包
npm run tauri:build
```

## 开源许可

本项目基于 [MIT License](./LICENSE) 开源。
