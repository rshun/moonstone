use super::{
    emit_chunk, emit_status_reset, normalized_to_api_usage, ApiChatResult, ApiProfile, Turn,
};
use crate::usage_ledger::{self, LedgerRecord, NormalizedUsage};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Command,
    time::Instant,
};
use tauri::AppHandle;

pub(super) fn supported(provider: &str) -> bool {
    matches!(provider, "codex" | "antigravity" | "grok" | "opencode")
}

pub(super) fn sanitize_model(raw: &str) -> Result<Option<String>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "CLI 默认模型" {
        return Ok(None);
    }
    if trimmed.len() > 200
        || trimmed.starts_with('-')
        || !trimmed.bytes().all(|c| c.is_ascii_graphic())
    {
        return Err(native_text!("Invalid direct model name. Use visible ASCII and no leading hyphen.", "直连模型名称格式无效（仅允许可见 ASCII 字符且不能以 - 开头）").into());
    }
    Ok(Some(trimmed.to_owned()))
}

pub(super) fn sanitize_direct_mode(
    provider: &str,
    raw: Option<&str>,
) -> Result<&'static str, String> {
    let trimmed = raw.map(str::trim).unwrap_or("");
    match trimmed {
        "" | "plan" => Ok("plan"),
        "build" => {
            if supported(provider) {
                Ok("build")
            } else {
                Err(native_text!("Only direct CLI models support build mode", "仅直连 CLI 模型支持 build 可写模式").into())
            }
        }
        _ => Err(native_text!("Direct mode must be plan or build", "直连执行模式无效（仅允许 plan 或 build）").into()),
    }
}

fn validate_direct_mode_work_dir(
    provider: &str,
    direct_mode: &str,
    bound_work_dir: Option<&Path>,
    authorized_write_dirs: Option<&[String]>,
) -> Result<(), String> {
    if !supported(provider) || direct_mode != "build" {
        return Ok(());
    }
    let Some(work_dir) = bound_work_dir else {
        return Err(native_format!(
            "{} requires a valid linked project folder in build mode", "{} 可写模式（build）要求当前话题所属项目已绑定有效工作目录",
            direct_provider_label(provider)
        ));
    };
    if let Some(write_dirs) = authorized_write_dirs {
        let work_norm = normalize_canonical_dir_components(work_dir);
        let covered = !work_norm.is_empty()
            && write_dirs.iter().any(|raw| {
                let Some(canon) = resolve_exec_work_dir(Some(raw.as_str())) else {
                    return false;
                };
                let auth_norm = normalize_canonical_dir_components(&canon);
                // Direct CLIs execute at `work_dir` root; authorized dir must cover the whole `work_dir`
                !auth_norm.is_empty() && work_norm.starts_with(&auth_norm)
            });
        if !covered {
            return Err(native_format!(
                "{} build mode requires writable authorization for the entire project folder ({}). Narrower subdirectory or read-only scopes are blocked.",
                "{} 可写模式（build）要求对整个项目工作目录（{}）明确授予可写权限；只读或仅子目录授权范围已被执行层阻断。",
                direct_provider_label(provider),
                work_dir.to_string_lossy()
            ));
        }
    }
    Ok(())
}

fn normalize_canonical_dir_components(path: &Path) -> Vec<String> {
    path.components()
        .filter_map(|comp| {
            use std::path::Component;
            match comp {
                Component::Prefix(p) => Some(if cfg!(windows) {
                    p.as_os_str().to_string_lossy().to_lowercase()
                } else {
                    p.as_os_str().to_string_lossy().into_owned()
                }),
                Component::RootDir => Some("/".to_owned()),
                Component::Normal(seg) => Some(if cfg!(windows) {
                    seg.to_string_lossy().to_lowercase()
                } else {
                    seg.to_string_lossy().into_owned()
                }),
                Component::CurDir | Component::ParentDir => None,
            }
        })
        .collect()
}

fn direct_provider_label(provider: &str) -> &'static str {
    match provider {
        "codex" => "Codex",
        "antigravity" => "Antigravity",
        "grok" => "Grok",
        "opencode" => "OpenCode",
        _ => native_text!("Direct CLI", "直连 CLI"),
    }
}

fn is_allowed_env_for_provider(provider: &str, upper_name: &str) -> bool {
    let prefixes: &[&str] = match provider {
        "codex" => &["OPENAI_", "CODEX_"],
        "antigravity" => &["ANTIGRAVITY_", "AGY_", "GOOGLE_", "GEMINI_"],
        "grok" => &["XAI_", "GROK_"],
        "opencode" => &["OPENCODE_"],
        _ => &[],
    };
    prefixes.iter().any(|p| upper_name.starts_with(p))
}

fn is_sensitive_env_name(upper_name: &str) -> bool {
    upper_name == "SSLKEYLOGFILE"
        || upper_name.ends_with("_API_KEY")
        || upper_name.ends_with("_BASE_URL")
        || upper_name.ends_with("_API_BASE")
        || upper_name.ends_with("_SECRET_KEY")
}

fn foreign_env_keys<I>(provider: &str, keys: I) -> Vec<OsString>
where
    I: IntoIterator<Item = OsString>,
{
    keys.into_iter()
        .filter(|key| {
            let upper = key.to_string_lossy().to_ascii_uppercase();
            is_sensitive_env_name(&upper) && !is_allowed_env_for_provider(provider, &upper)
        })
        .collect()
}

fn scrub_foreign_env(cmd: &mut Command, provider: &str) {
    for key in foreign_env_keys(provider, env::vars_os().map(|(k, _)| k)) {
        cmd.env_remove(key);
    }
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if clean.is_empty() || clean.len() % 4 != 0 {
        return Err(native_text!("Invalid Base64 image length", "图片 Base64 数据长度无效").into());
    }
    let val = |b: u8| -> Result<u8, String> {
        match b {
            b'A'..=b'Z' => Ok(b - b'A'),
            b'a'..=b'z' => Ok(b - b'a' + 26),
            b'0'..=b'9' => Ok(b - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err(native_text!("Invalid Base64 image character", "图片 Base64 数据包含非法字符").into()),
        }
    };
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for (i, chunk) in clean.chunks_exact(4).enumerate() {
        let is_last = (i + 1) * 4 == clean.len();
        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        if chunk[2] == b'=' {
            if !is_last || chunk[3] != b'=' {
                return Err(native_text!("Invalid Base64 image padding", "图片 Base64 填充无效").into());
            }
            out.push((a << 2) | (b >> 4));
        } else if chunk[3] == b'=' {
            if !is_last {
                return Err(native_text!("Invalid Base64 image padding", "图片 Base64 填充无效").into());
            }
            let c = val(chunk[2])?;
            out.push((a << 2) | (b >> 4));
            out.push((b << 4) | (c >> 2));
        } else {
            let c = val(chunk[2])?;
            let d = val(chunk[3])?;
            out.push((a << 2) | (b >> 4));
            out.push((b << 4) | (c >> 2));
            out.push((c << 6) | d);
        }
    }
    Ok(out)
}

fn image_ext_for_mime(mime: &str) -> Result<&'static str, String> {
    match mime.trim().to_ascii_lowercase().as_str() {
        "image/png" => Ok("png"),
        "image/jpeg" | "image/jpg" => Ok("jpg"),
        "image/webp" => Ok("webp"),
        "image/gif" => Ok("gif"),
        _ => Err(native_text!("Unsupported image format. Use PNG, JPEG, WEBP or GIF.", "不支持的图片格式（仅支持 PNG/JPEG/WEBP/GIF）").into()),
    }
}

struct TempFiles(Vec<PathBuf>);

impl Drop for TempFiles {
    fn drop(&mut self) {
        for p in &self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

fn prepare_direct_images(
    provider: &str,
    messages: &[Turn],
    cwd: &Path,
    id: &str,
) -> Result<TempFiles, String> {
    let mut paths = Vec::new();
    for (idx, turn) in messages.iter().enumerate() {
        if turn.images.is_empty() {
            continue;
        }
        if idx + 1 != messages.len() || turn.role != "user" {
            return Err(native_text!("Only the current user message may contain images", "仅当前发送的用户消息支持附带图片").into());
        }
        if provider != "codex" {
            return Err(
                native_text!("Only Codex supports images in direct CLI mode", "目前直连 CLI 仅 Codex 支持原生图片附件，其他直连模式请改用文本文件或视觉 API")
                    .into(),
            );
        }
        if turn.images.len() > 3 {
            return Err(native_text!("Up to three images per message", "单次最多支持 3 张图片").into());
        }
        let safe_id: String = id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .take(32)
            .collect();
        let prefix = if safe_id.is_empty() {
            "img".to_owned()
        } else {
            safe_id
        };
        for (img_idx, img) in turn.images.iter().enumerate() {
            let ext = image_ext_for_mime(&img.mime)?;
            let bytes = decode_base64(&img.data_base64)?;
            if bytes.is_empty() || bytes.len() > 5 * 1024 * 1024 {
                return Err(native_text!("Each image must be 5 MB or smaller", "单张图片大小须在 5MB 以内").into());
            }
            let path = cwd.join(format!("tmp_img_{prefix}_{img_idx}.{ext}"));
            std::fs::write(&path, bytes).map_err(|_| native_text!("Could not write temporary image attachment", "写入临时图片附件失败"))?;
            paths.push(path);
        }
    }
    Ok(TempFiles(paths))
}

fn validate_direct_turns(messages: &[Turn]) -> Result<(), String> {
    if messages.is_empty() || messages.len() > 101 {
        return Err(native_text!("Invalid or oversized direct conversation. Shorten it or start a new context.", "直连对话过长或格式无效，请缩短消息或新建上下文").into());
    }
    let mut chat_count = 0usize;
    for (idx, m) in messages.iter().enumerate() {
        match m.role.as_str() {
            "system" => {
                if idx != 0 || !m.images.is_empty() {
                    return Err(native_text!("Invalid system prompt position or format", "系统提示词位置或格式无效").into());
                }
            }
            "user" | "assistant" => {
                chat_count += 1;
            }
            _ => return Err(native_text!("Invalid direct conversation format", "直连对话格式无效").into()),
        }
    }
    // Image payloads are written to temporary files (`prepare_direct_images`, up to 3 × 5 MB)
    // and never embedded into `build_direct_prompt`'s conversation JSON, so the 512 KB text
    // guard must measure text turns (`role` + `content`) only rather than Base64 image data.
    let text_payload_bytes = json!(messages
        .iter()
        .map(|t| json!({ "role": &t.role, "content": &t.content }))
        .collect::<Vec<_>>())
    .to_string()
    .len();
    if chat_count == 0
        || chat_count > 100
        || messages.last().is_none_or(|m| m.role != "user")
        || text_payload_bytes > 512 * 1024
    {
        return Err(native_text!("Invalid or oversized direct conversation. Shorten it or start a new context.", "直连对话过长或格式无效，请缩短消息或新建上下文").into());
    }
    Ok(())
}

struct DirectRunOptions<'a> {
    v2: bool,
    model: Option<&'a str>,
    images: &'a [PathBuf],
    strict_readonly_fallback: bool,
    direct_mode: &'a str,
    reasoning_effort: Option<&'a str>,
    bound_work_dir: Option<&'a Path>,
}

fn is_file_read_tool_blocked(blocked_retry_tools: Option<&[String]>) -> bool {
    let Some(tools) = blocked_retry_tools else {
        return false;
    };
    tools.iter().any(|t| {
        let lower = t.to_ascii_lowercase();
        lower.contains("readfile")
            || lower.contains("read_file")
            || lower.contains("view_file")
            || lower.contains("list_dir")
            || lower.contains("grep")
            || lower.contains("find_by_name")
    })
}

fn build_direct_prompt(
    messages: &[Turn],
    bound_work_dir: Option<&Path>,
    blocked_retry_tools: Option<&[String]>,
    strict_readonly_fallback: bool,
    provider: &str,
    direct_mode: &str,
    pinned_git_summary: Option<&str>,
) -> String {
    let (system_prompt, history) = if messages.first().is_some_and(|m| m.role == "system") {
        (Some(messages[0].content.trim()), &messages[1..])
    } else {
        (None, messages)
    };
    let history_json = json!(history
        .iter()
        .map(|t| json!({ "role": t.role, "content": t.content }))
        .collect::<Vec<_>>());
    let is_writable_build = !strict_readonly_fallback
        && supported(provider)
        && direct_mode == "build"
        && bound_work_dir.is_some();
    let is_accept_edits_only = matches!(provider, "antigravity" | "grok");
    let provider_label = direct_provider_label(provider);
    let read_blocked = is_file_read_tool_blocked(blocked_retry_tools);
    let dir_notice = if strict_readonly_fallback {
        String::new()
    } else if let Some(dir) = bound_work_dir {
        let git_summary = match pinned_git_summary.filter(|s| !s.trim().is_empty()) {
            Some(pinned) => pinned.to_owned(),
            None => crate::project_files::summarize_readonly_git_head(dir).unwrap_or_default(),
        };
        if is_writable_build {
            native_format!(
                "Writable project folder: {}. In {} build mode, you may read, create and modify ordinary workspace files inside this folder only. Never read or modify .git/ (including .git/HEAD and .git/index), .env*, protected hidden files, or any path outside this folder (including ~/.gemini, SKILL.md or global rules), and never run destructive system commands.\n{}",
                "当前已绑定项目可写工作目录：{}。你处于 {} build（可写）模式，可以直接读取、创建和修改该目录内的普通工作区文件；严禁读取或修改 .git/ 目录（如 .git/HEAD、.git/index）、.env* 等受保护隐藏文件，严禁读取或修改该工作目录以外的任何路径（例如用户主目录 ~/.gemini 下的 SKILL.md 或全局规则文件），且禁止执行破坏性系统命令。\n{}",
                dir.to_string_lossy(),
                provider_label,
                git_summary
            )
        } else {
            native_format!(
                "Read-only project folder: {}. In Plan mode use only built-in read-only file and search tools (read_file / view_file / list_dir / grep_search / find_by_name) on ordinary source and documentation here. Never read .git/ (including HEAD and index), .env*, protected hidden files or paths outside this folder including ~/.gemini, SKILL.md or global rules. Never run terminal commands (such as Bash or run_command) or invoke external MCP tools requiring approval (such as rag-mcp__* or other *__* MCP tools), or modify files.\n{}", "当前已绑定项目只读工作目录：{}。你可以在只读/Plan 边界内仅使用内置只读文件与检索工具（read_file / view_file / list_dir / grep_search / find_by_name）直接读取该目录下的普通源码与文档文件，但严禁读取 .git/ 目录（如 .git/HEAD、.git/index）、.env* 等受保护隐藏文件，也请勿读取该工作目录以外的路径（例如用户主目录 ~/.gemini 下的 SKILL.md 或全局规则文件），同时严禁调用任何终端命令（如 Bash、run_command）、严禁调用需弹窗审批的外部 MCP 工具（如 rag-mcp__* 等）或修改工作区文件。\n{}",
                dir.to_string_lossy(),
                git_summary
            )
        }
    } else {
        native_text!("No project folder linked. Do not use local file or directory tools, terminal commands (such as Bash or run_command), external MCP tools requiring approval (such as rag-mcp__*), or access disk, including SKILL.md or global rules. Answer from the conversation alone.\n", "当前话题尚未绑定本机项目工作目录，请勿调用本地文件读取、目录检索工具、终端命令（如 Bash、run_command）或需弹窗审批的外部 MCP 工具（如 rag-mcp__* 等），也不要读取任何 SKILL.md 或全局规则文件，直接基于下方对话上下文作答。\n").to_owned()
    };
    let retry_notice = blocked_retry_tools
        .filter(|tools| !tools.is_empty())
        .map(|tools| {
            if strict_readonly_fallback || bound_work_dir.is_none() {
                native_format!(
                    "Noninteractive mode blocked tools requiring approval ({}). Do not retry any local file reads, directory searches, terminal commands (including Bash and run_command), external skills or MCP tools, including .git/*, SKILL.md or global rules. Answer solely from the supplied conversation.\n", "注意：无交互模式已拦截以下需要弹窗审批的工具（{}）。本轮重试严禁调用任何本地文件读取、目录检索、终端命令（含 Bash、run_command）或外部技能/MCP 工具（包括不要读取任何 .git/*、SKILL.md 或全局规则文件），请仅依据下方已提供的对话记录直接完成分析并给出最终结论。\n",
                    tools.join("、")
                )
            } else if is_writable_build {
                if read_blocked {
                    native_format!(
                        "Noninteractive mode blocked protected or out-of-workspace file access ({}, typically caused by reading .git/HEAD, .env* or paths outside the workspace such as ~/.gemini global rules/SKILL.md). Read, search and edit permissions on ordinary files inside the bound workspace folder remain active: never access .git/*, .env* or any path outside the workspace folder, never run terminal commands (including Bash and run_command) or external MCP tools requiring approval, and complete the requested workspace edits directly on ordinary workspace files.\n",
                        "注意：无交互模式已拦截受保护或越界路径的文件访问（{}，通常因读取了 .git/HEAD、.env* 或工作目录以外的 ~/.gemini 全局规则/SKILL.md 所致）。当前可写工作目录内的普通业务文件读写与编辑权限仍然有效：请严禁再次访问 .git/*、.env* 或工作目录以外的任何路径，严禁调用任何终端命令（含 Bash、run_command）或外部审批型 MCP 工具，仅针对当前工作目录内的普通文件直接完成修改并给出最终结论。\n",
                        tools.join("、")
                    )
                } else {
                    native_format!(
                        "Noninteractive mode blocked tools requiring approval ({}). Never retry these tools, read .git/* or outside paths, run terminal commands (including Bash and run_command), or call external MCP tools requiring approval. Use only workspace file read, search and edit tools on ordinary files inside the working folder to complete the requested edits and give a final result.\n",
                        "注意：无交互模式已拦截以下需要弹窗审批的工具（{}）。请勿再次调用这些工具，严禁读取 .git/* 或工作区外路径，严禁调用任何终端命令（如 Bash、run_command）或外部审批型 MCP 工具；请仅使用工作区文件读写与检索工具在当前目录普通文件上直接完成修改并给出最终结论。\n",
                        tools.join("、")
                    )
                }
            } else if read_blocked {
                native_format!(
                    "Noninteractive mode blocked protected or out-of-workspace file access ({}, typically caused by reading .git/HEAD, .env* or paths outside the workspace such as ~/.gemini global rules/SKILL.md). Read-only access to ordinary source files inside the bound workspace folder remains active: never access .git/*, .env* or any path outside the workspace folder, never run terminal commands (including Bash and run_command) or external MCP tools requiring approval, and complete your analysis using ordinary workspace files.\n",
                    "注意：无交互模式已拦截受保护或越界路径的文件访问（{}，通常因读取了 .git/HEAD、.env* 或工作目录以外的 ~/.gemini 全局规则/SKILL.md 所致）。当前工作目录内的普通源码只读权限仍然有效：请严禁再次访问 .git/*、.env* 或工作目录以外的任何路径，严禁调用任何终端命令（含 Bash、run_command）或外部审批型 MCP 工具，仅读取工作目录内的普通源码文件完成分析并给出最终结论。\n",
                    tools.join("、")
                )
            } else {
                native_format!(
                    "Noninteractive mode blocked tools requiring approval ({}). Never retry these tools, run terminal commands (including Bash and run_command), or read .git/, .env*, external SKILL.md or global rules. Use only read-only search tools on ordinary source inside the working folder and give a complete analysis.\n", "注意：无交互模式已拦截以下需要弹窗审批的工具（{}）。请勿再次调用这些工具，严禁调用任何终端命令（如 Bash、run_command），也严禁读取 .git/ 目录（如 .git/HEAD）、.env* 或工作区外的 SKILL.md / 全局规则文件；请仅使用只读文件检索工具读取工作目录内的普通源码文件，直接完成分析并给出独立结论。\n",
                    tools.join("、")
                )
            }
        })
        .unwrap_or_default();
    let base_guard = if is_writable_build && is_accept_edits_only {
        native_format!(
            "Noninteractive {} build (accept-edits) mode. These sandbox restrictions take precedence over terminal checks and external file reads in global AGENTS.md or global SKILL.md files (such as rag-check-first). File read, create and edit tools on ordinary files inside the workspace are pre-approved, whereas reading .git/ (such as .git/HEAD), .env* or paths outside the workspace, running terminal commands (Bash, bash, run_command, shell, powershell, cmd, git), and calling external MCP tools requiring approval (such as rag-mcp__*) cannot prompt for approval and will immediately abort the turn. Rely on the host-supplied Git status summary instead of running git commands or reading .git/HEAD, complete workspace file edits directly with file tools, and provide the final result in one turn without progress-only replies.\n",
            "当前处于无交互 {} build（accept-edits 可写）模式（此无交互沙箱约束优先级高于全局 AGENTS.md 中的终端/外部交接文件检查步骤以及全局 SKILL.md 中的外部 MCP 规则如 rag-check-first：工作区普通文件的读取、新建与编辑工具已获授权，但读取 .git/ 目录如 .git/HEAD、.env* 或工作区外路径、调用 Bash / bash / run_command / shell / powershell / cmd / git 等任何终端命令及 rag-mcp__* 等需审批外部 MCP 工具均无法在后台弹窗审批，调用它们会立即中断本轮修改；请直接使用宿主已预检的 Git 状态摘要代替终端 Git 检查或读取 .git/HEAD，仅通过文件读写工具直接完成代码修改并在单轮内给出最终结论，不要停留在过渡句）。\n",
            provider_label
        )
    } else if is_writable_build {
        native_format!(
            "Noninteractive {} build mode. These sandbox restrictions take precedence over interactive or external checks in global AGENTS.md and global SKILL.md files (such as rag-check-first). No approval dialogs are available: never read .git/ (such as .git/HEAD) or paths outside the workspace, and never call external MCP tools requiring approval. Rely on the host-supplied Git status summary, complete workspace edits and verification, and provide the final result in one turn without progress-only replies.\n",
            "当前处于无交互 {} build（可写）模式（此无交互沙箱约束优先级高于全局 AGENTS.md 与全局 SKILL.md 中的交互式或外部检查规则如 rag-check-first：后台无法弹窗审批交互式确认，请勿读取 .git/ 目录如 .git/HEAD 或工作区外路径，也请勿调用需弹窗审批的外部 MCP 工具；请结合宿主预检的 Git 状态摘要直接完成工作区文件修改与验证，并在单轮内一次性给出完整结果与最终结论，不要停留在“我先去核对/修改……”之类的过渡句）。\n",
            provider_label
        )
    } else {
        native_text!("Noninteractive read-only Plan mode. These sandbox restrictions take precedence over terminal checks in global AGENTS.md and any mandatory external MCP rules in global SKILL.md files (such as rag-check-first). No approvals for commands or external MCP tools are possible. Never invoke Bash, bash, run_command, shell, powershell, cmd, git, any terminal command, or external MCP tools requiring approval (such as rag-mcp__* or other *__* MCP tools), even read-only. Doing so interrupts the session. Never read .git/ or modify any file.\nUse conversation materials and ordinary read-only workspace source to give a complete analysis and conclusion in one turn without progress-only replies.\n", "当前处于无交互只读/Plan 对话模式（此无交互沙箱约束优先级高于全局 AGENTS.md 中的终端检查步骤以及任何全局 SKILL.md 中要求前置调用外部 MCP 的规则，如 rag-check-first 等：后台无法弹窗审批任何终端命令或外部 MCP 工具，严禁调用 Bash / bash / run_command / shell / powershell / cmd / git 等任何终端命令，也严禁调用需弹窗审批的外部 MCP 工具如 rag-mcp__* 等——即便是只读调用也会被立即拒绝并中断会话；严禁读取 .git/ 目录或修改任何文件）。\n请优先基于对话材料与工作区普通只读源码文件在单轮内一次性给出完整分析与最终结论，不要停留在“我先去核对/查询……”之类的过渡句。\n").to_owned()
    };
    match system_prompt.filter(|s| !s.is_empty()) {
        Some(sys) => native_format!(
            "{base_guard}{dir_notice}{retry_notice}System prompt and context constraints:\n{sys}\n\nRespond only to the last user message. Topic history (JSON):\n{history_json}", "{base_guard}{dir_notice}{retry_notice}系统提示词/上下文约束：\n{sys}\n\n请仅回复最后一条用户消息。以下是本话题的对话记录（JSON）：\n{history_json}"
        ),
        None => native_format!(
            "{base_guard}{dir_notice}{retry_notice}Respond only to the last user message. Topic history (JSON):\n{history_json}", "{base_guard}{dir_notice}{retry_notice}请仅回复最后一条用户消息。以下是本话题的对话记录（JSON）：\n{history_json}"
        ),
    }
}

#[cfg(any(windows, test))]
fn find_opencode_windows_npm(modules: &Path, arch: &str) -> Option<PathBuf> {
    for direct_rel in [
        "@opencode/cli/bin/opencode.exe",
        "opencode-ai/bin/opencode.exe",
    ] {
        let path = modules.join(direct_rel);
        if path.is_file() {
            return Some(path);
        }
    }
    let arches: &[&str] = if arch == "arm64" {
        &["arm64", "x64"]
    } else {
        &[arch]
    };
    for root in ["@opencode/cli/node_modules", "opencode-ai/node_modules", ""] {
        let base = if root.is_empty() {
            modules.to_path_buf()
        } else {
            modules.join(root)
        };
        for target_arch in arches {
            for pkg in [
                format!("@opencode/cli-windows-{target_arch}"),
                format!("@opencode/cli-windows-{target_arch}-baseline"),
                format!("opencode-windows-{target_arch}"),
                format!("@opencode/opencode-windows-{target_arch}"),
                format!("opencode-windows-{target_arch}-baseline"),
                format!("@opencode/opencode-windows-{target_arch}-baseline"),
            ] {
                let path = base.join(pkg).join("bin/opencode.exe");
                if path.is_file() {
                    return Some(path);
                }
            }
        }
    }
    None
}

// Never run a shell, npm .cmd wrapper or a path supplied by a conversation.
pub(super) fn executable(provider: &str) -> Result<PathBuf, String> {
    let name = match provider {
        "antigravity" => "agy",
        "codex" | "grok" | "opencode" => provider,
        _ => return Err(native_text!("Unknown CLI", "未知 CLI").into()),
    };
    let mut dirs = Vec::new();
    if let Some(home) = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        let home = PathBuf::from(home);
        dirs.push(home.join(format!(".{name}/bin")));
        dirs.push(home.join(".local/bin"));
    }
    #[cfg(windows)]
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(local).join(format!("{name}/bin")));
    }
    if let Some(path) = env::var_os("PATH") {
        dirs.extend(env::split_paths(&path));
    }
    #[cfg(not(windows))]
    dirs.extend([
        "/opt/homebrew/bin".into(),
        "/usr/local/bin".into(),
        "/usr/bin".into(),
    ]);
    for dir in dirs.into_iter().filter(|d| d.is_absolute()) {
        let bin = dir.join(format!("{name}{}", env::consts::EXE_SUFFIX));
        if bin.is_file() {
            return Ok(bin);
        }
        #[cfg(windows)]
        {
            let modules = dir.join("node_modules");
            if !modules.is_dir() {
                continue;
            }
            let arch = if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "x64"
            };
            if name == "codex" {
                let triple = format!("{}-pc-windows-msvc", env::consts::ARCH);
                for root in [modules.join("@openai/codex/node_modules"), modules.clone()] {
                    for sub in ["bin", "codex"] {
                        let path = root.join(format!(
                            "@openai/codex-win32-{arch}/vendor/{triple}/{sub}/codex.exe"
                        ));
                        if path.is_file() {
                            return Ok(path);
                        }
                    }
                }
            }
            if name == "opencode" {
                if let Some(path) = find_opencode_windows_npm(&modules, arch) {
                    return Ok(path);
                }
            }
        }
    }
    Err(native_format!(
        "{name} not found. Install the official CLI, check PATH and restart Moonstone.", "未找到 {name}，请确认官方 CLI 已安装并在 PATH 中，然后重启 Moonstone"
    ))
}

fn cli_work_dir(provider: &str) -> Result<PathBuf, String> {
    let home = env::var_os(if cfg!(windows) {
        "LOCALAPPDATA"
    } else {
        "HOME"
    })
    .ok_or(native_text!("Home directory not found", "找不到本机用户目录"))?;
    let cwd = PathBuf::from(home).join(".moonstone/cli").join(provider);
    std::fs::create_dir_all(&cwd).map_err(|_| native_text!("Could not create CLI working folder", "无法创建 CLI 工作目录"))?;
    Ok(cwd)
}

fn opencode_major(bin: &std::path::Path, cwd: &std::path::Path, id: &str) -> Result<u8, String> {
    let mut probe = Command::new(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        probe.creation_flags(0x08000000);
    }
    probe
        .current_dir(cwd)
        .env("OPENCODE_DISABLE_AUTOUPDATE", "true")
        .arg("--version");
    scrub_foreign_env(&mut probe, "opencode");
    let raw = super::exchange(
        probe,
        id.to_owned(),
        String::new(),
        native_text!("Could not start OpenCode", "无法启动 OpenCode"),
        native_text!("Cannot determine OpenCode version", "无法确认 OpenCode 版本"),
    )?;
    String::from_utf8_lossy(&raw)
        .split_whitespace()
        .find_map(|s| {
            s.trim_start_matches('v')
                .split_once('.')?
                .0
                .parse::<u8>()
                .ok()
        })
        .filter(|n| matches!(n, 1 | 2))
        .ok_or_else(|| native_text!("Only OpenCode 1.x and 2.x are supported", "仅支持 OpenCode 1.x 和 2.x").into())
}

fn agy_supports_explicit_effort(model: Option<&str>) -> bool {
    let Some(raw) = model.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let lower = raw.to_ascii_lowercase();
    if lower.contains("orchestrator") {
        return false;
    }
    const BAKED_EFFORT_SUFFIXES: [&str; 7] = [
        "-none", "-minimal", "-low", "-medium", "-high", "-xhigh", "-max",
    ];
    !BAKED_EFFORT_SUFFIXES.iter().any(|suf| lower.ends_with(suf))
}

fn is_effort_rejection_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("--effort")
        || lower.contains("--reasoning-effort")
        || lower.contains("model_reasoning_effort")
        || lower.contains("invalid model selection")
        || (lower.contains("effort")
            && (lower.contains("not supported")
                || lower.contains("conflicts with")
                || lower.contains("has no")
                || lower.contains("invalid")
                || lower.contains("unknown")))
}

fn configure(cmd: &mut Command, provider: &str, opts: &DirectRunOptions<'_>) -> Result<(), String> {
    match provider {
        "codex" => {
            // `codex exec --ephemeral` does not write rollout JSONL files under `~/.codex/sessions`,
            // so AetherMeter's CodexAdapter does not collect these direct runs. We enable `--json`
            // and record usage into Moonstone's usage_ledger.jsonl without double-counting.
            let mode = sanitize_direct_mode("codex", Some(opts.direct_mode))?;
            let sandbox_policy = if !opts.strict_readonly_fallback && mode == "build" {
                "workspace-write"
            } else {
                "read-only"
            };
            cmd.args([
                "exec",
                "--ephemeral",
                "--json",
                "--skip-git-repo-check",
                "--sandbox",
                sandbox_policy,
                "--color",
                "never",
            ]);
            if let Some(m) = opts.model {
                cmd.args(["-m", m]);
            }
            if let Some(eff) = opts.reasoning_effort {
                let codex_eff = if eff == "none" { "minimal" } else { eff };
                cmd.args(["-c", &format!("model_reasoning_effort={codex_eff}")]);
            }
            for img in opts.images {
                cmd.arg("-i").arg(img);
            }
            cmd.arg("-");
        }
        "antigravity" => {
            let mode = sanitize_direct_mode("antigravity", Some(opts.direct_mode))?;
            let agy_mode = if !opts.strict_readonly_fallback && mode == "build" {
                "accept-edits"
            } else {
                "plan"
            };
            // Pass `--print-timeout 0s` so Antigravity keeps running while actively streaming;
            // outer `StreamLimits::for_direct_cli` enforces the 5-minute idle timeout.
            cmd.args([
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--mode",
                agy_mode,
                "--sandbox",
                "--disable-slash-commands",
                "--print-timeout",
                "0s",
            ]);
            if !opts.strict_readonly_fallback {
                if let Some(dir) = opts.bound_work_dir {
                    cmd.arg("--add-dir").arg(dir);
                }
            }
            if agy_supports_explicit_effort(opts.model) {
                if let Some(eff) = opts.reasoning_effort {
                    cmd.args(["--effort", eff]);
                }
            }
            if let Some(m) = opts.model {
                cmd.args(["--model", m]);
            }
        }
        "grok" => {
            let mode = sanitize_direct_mode("grok", Some(opts.direct_mode))?;
            let perm_mode = if !opts.strict_readonly_fallback && mode == "build" {
                "acceptEdits"
            } else {
                "plan"
            };
            cmd.args([
                "--no-memory",
                "--permission-mode",
                perm_mode,
                "--no-subagents",
                "--output-format",
                "streaming-json",
            ]);
            #[cfg(not(windows))]
            cmd.args(["--sandbox", "enabled"]);
            if perm_mode == "plan" {
                cmd.args(["--tools", "read_file,list_dir,grep"]);
            }
            if let Some(eff) = opts.reasoning_effort.filter(|&e| e != "none") {
                let grok_eff = if eff == "xhigh" { "high" } else { eff };
                cmd.args(["--reasoning-effort", grok_eff]);
            }
            if let Some(m) = opts.model {
                cmd.args(["-m", m]);
            }
            cmd.arg("-p");
        }
        "opencode" => {
            let agent_mode = sanitize_direct_mode("opencode", Some(opts.direct_mode))?;
            cmd.args(["run", "--format", "json", "--agent", agent_mode])
                .env("OPENCODE_DISABLE_AUTOUPDATE", "true");
            if opts.v2 {
                cmd.arg("--standalone");
            }
            if let Some(m) = opts.model {
                if !m.contains('#') {
                    if let Some(eff) = opts.reasoning_effort.filter(|&e| e != "none") {
                        cmd.args(["-m", &format!("{m}#{eff}")]);
                    } else {
                        cmd.args(["-m", m]);
                    }
                } else {
                    cmd.args(["-m", m]);
                }
            }
        }
        _ => return Err(native_text!("Unknown CLI", "未知 CLI").into()),
    }
    scrub_foreign_env(cmd, provider);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    Ok(())
}

fn parse_usage_obj(data: &Value) -> Option<NormalizedUsage> {
    let u = data.get("usage").filter(|u| u.is_object())?;
    let has_anthropic_cache =
        u.get("cache_read_input_tokens").is_some() || u.get("cache_creation_input_tokens").is_some();
    let inclusive_total = matches!(
        (
            u.get("input_tokens").and_then(|v| v.as_u64()),
            u.get("output_tokens").and_then(|v| v.as_u64()),
            u.get("total_tokens").and_then(|v| v.as_u64()),
            u.get("cache_read_input_tokens").and_then(|v| v.as_u64()),
        ),
        (Some(i), Some(o), Some(t), Some(c)) if c > 0 && i >= c && i.saturating_add(o) == t
    );
    if u.get("prompt_tokens").is_none() && has_anthropic_cache && !inclusive_total {
        usage_ledger::normalize_anthropic_usage(u)
    } else {
        usage_ledger::normalize_openai_usage(u)
    }
}

fn extract_model_field(val: &Value) -> Option<String> {
    if !val.is_object() {
        return None;
    }
    for key in ["model", "modelID", "model_id", "modelId"] {
        if let Some(raw) = val.get(key).and_then(|v| v.as_str()) {
            let trimmed = raw.trim();
            if !trimmed.is_empty()
                && trimmed != "CLI 默认模型"
                && !trimmed.chars().any(|c| c.is_control())
            {
                return Some(trimmed.to_owned());
            }
        }
    }
    None
}

fn resolve_direct_ledger_model(observed: Option<&str>, configured: Option<&str>) -> String {
    if let Some(m) = observed.map(str::trim).filter(|s| !s.is_empty()) {
        return usage_ledger::sanitize_model_name(Some(m));
    }
    if let Some(m) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        return usage_ledger::sanitize_model_name(Some(m));
    }
    "unknown".to_owned()
}

fn stream_line_delta(provider: &str, line: &str) -> (Option<String>, Option<String>) {
    if provider == "codex" {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return (None, None);
        }
        if let Ok(event) = serde_json::from_str::<Value>(trimmed) {
            if event.is_object() {
                if event["type"].as_str() == Some("item.completed") {
                    let item = &event["item"];
                    let item_type = item["type"].as_str().unwrap_or("");
                    let text = item["text"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned);
                    if item_type == "agent_message" {
                        return (text, None);
                    }
                    if item_type == "reasoning" {
                        return (None, text);
                    }
                }
                return (None, None);
            }
        }
        return (Some(line.to_owned()), None);
    }
    let Ok(event) = serde_json::from_str::<Value>(line.trim()) else {
        return (None, None);
    };
    if provider == "antigravity" && event["event"] == "step_update" {
        let step = &event["step_update"];
        let delta = step["text_delta"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let step_type = step["step_type"].as_str().unwrap_or("");
        if step_type == "agent_response" {
            return (delta, None);
        }
        if step_type.contains("think") || step_type.contains("reason") {
            return (None, delta);
        }
    }
    if provider == "grok" {
        let kind = event["type"].as_str().unwrap_or("");
        let data = event["data"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if kind == "text" {
            return (data, None);
        }
        if kind == "thought" {
            return (None, data);
        }
    }
    if provider == "opencode" {
        let kind = event["type"].as_str().unwrap_or("");
        let text = event["part"]["text"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if kind == "text" {
            return (text, None);
        }
        if kind == "reasoning" {
            return (None, text);
        }
    }
    (None, None)
}

#[derive(Debug)]
struct DirectCompletion {
    result: ApiChatResult,
    ledger_usage: Option<NormalizedUsage>,
    observed_model: Option<String>,
}

#[derive(Debug)]
enum DirectParseOutcome {
    Completed(DirectCompletion),
    HeadlessBlocked { blocked_tools: Vec<String> },
}

fn sanitize_tool_label(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(80)
        .collect();
    if cleaned.is_empty() {
        native_text!("Unauthorized tool", "未授权工具").into()
    } else {
        cleaned
    }
}

fn push_unique_label(out: &mut Vec<String>, seen: &mut HashSet<String>, label: &str) {
    let clean = sanitize_tool_label(label);
    if seen.insert(clean.clone()) {
        out.push(clean);
    }
}

fn extract_grok_stderr_blocked_tools(stderr_text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for line in stderr_text.lines() {
        let lower = line.to_ascii_lowercase();
        if let Some(pos) = lower.find("permission required:") {
            let after = line[pos + "permission required:".len()..].trim();
            if let Some(tool) = after.split_whitespace().next() {
                push_unique_label(&mut out, &mut seen, tool);
            }
        }
    }
    out
}

pub(super) fn sanitize_stderr_hint(stderr: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(stderr);
    let compact: String = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" | ");
    if compact.is_empty() {
        return None;
    }
    let cleaned: String = compact
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let lower = cleaned.to_ascii_lowercase();
    if [
        "sk-",
        "bearer ",
        "api_key=",
        "token=",
        "password=",
        "secret=",
    ]
    .iter()
    .any(|pat| lower.contains(pat))
    {
        return None;
    }
    let truncated: String = cleaned.trim().chars().take(180).collect();
    if truncated.is_empty() {
        None
    } else {
        Some(truncated)
    }
}

fn parse_direct_outcome(
    provider: &str,
    stdout: &[u8],
    stderr: &[u8],
    duration_ms: u64,
) -> Result<DirectParseOutcome, String> {
    let raw = std::str::from_utf8(stdout).map_err(|_| native_text!("Invalid CLI output encoding", "CLI 输出编码异常"))?;
    let stderr_text = String::from_utf8_lossy(stderr);
    let mut result = String::new();
    let mut streamed_text = String::new();
    let mut reasoning = String::new();
    let mut ledger_usage: Option<NormalizedUsage> = None;
    let mut observed_model: Option<String> = None;

    if provider == "codex" {
        let mut saw_json = false;
        let mut codex_turn_failed = false;
        let mut codex_error_msg: Option<String> = None;
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(event) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            if !event.is_object() {
                continue;
            }
            saw_json = true;
            observed_model = extract_model_field(&event)
                .or_else(|| event.get("thread").and_then(extract_model_field))
                .or(observed_model);
            match event["type"].as_str().unwrap_or("") {
                "turn.failed" => {
                    codex_turn_failed = true;
                    codex_error_msg = event["error"]["message"]
                        .as_str()
                        .or_else(|| event["message"].as_str())
                        .map(|s| s.trim().to_owned())
                        .filter(|s| !s.is_empty())
                        .or(codex_error_msg);
                }
                "error" => {
                    // Codex 在网络波动重连时会输出瞬时 {"type":"error","message":"Reconnecting..."}，
                    // 若后续恢复并产出有效 agent_message 且未触发 turn.failed，不应误判为失败。
                    codex_error_msg = event["message"]
                        .as_str()
                        .or_else(|| event["error"]["message"].as_str())
                        .map(|s| s.trim().to_owned())
                        .filter(|s| !s.is_empty())
                        .or(codex_error_msg);
                }
                "item.completed" => {
                    let item = &event["item"];
                    match item["type"].as_str().unwrap_or("") {
                        "agent_message" => {
                            if let Some(t) = item["text"].as_str().filter(|s| !s.trim().is_empty())
                            {
                                if !result.is_empty() {
                                    result.push_str("\n\n");
                                }
                                result.push_str(t);
                            }
                        }
                        "reasoning" => {
                            if let Some(t) = item["text"].as_str().filter(|s| !s.trim().is_empty())
                            {
                                if !reasoning.is_empty() {
                                    reasoning.push_str("\n\n");
                                }
                                reasoning.push_str(t);
                            }
                        }
                        _ => {}
                    }
                }
                "turn.completed" => {
                    ledger_usage =
                        usage_ledger::merge_normalized_usage(ledger_usage, parse_usage_obj(&event));
                }
                _ => {}
            }
        }
        if codex_turn_failed || (result.trim().is_empty() && codex_error_msg.is_some()) {
            if let Some(detail) = codex_error_msg
                .as_deref()
                .and_then(|msg| sanitize_stderr_hint(msg.as_bytes()))
            {
                return Err(native_format!("Codex CLI error: {detail}", "Codex CLI 返回错误：{detail}"));
            }
            return Err(native_text!("Codex CLI error. Check login and model access.", "Codex CLI 返回错误，请检查本机登录和模型权限").into());
        }
        if !saw_json {
            result = raw.trim().to_owned();
        }
    } else if provider == "grok" {
        let mut saw_json = false;
        let mut stop_reason: Option<String> = None;
        let mut call_names: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();
        let mut failed_tools: Vec<String> = Vec::new();
        let mut seen_failed: HashSet<String> = HashSet::new();

        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(event) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            saw_json = true;
            observed_model = extract_model_field(&event).or(observed_model);
            match event["type"].as_str().unwrap_or("") {
                "error" => return Err(native_text!("Grok CLI error. Check login and model access.", "Grok CLI 返回错误，请检查本机登录和模型权限").into()),
                "text" => {
                    if let Some(t) = event["data"].as_str() {
                        result.push_str(t);
                    }
                }
                "thought" => {
                    if let Some(t) = event["data"].as_str() {
                        reasoning.push_str(t);
                    }
                }
                "tool_call" => {
                    if let Some(call_id) = event["toolCallId"].as_str() {
                        let tool_name = if event["toolName"] == "use_tool" {
                            event["rawInput"]["tool_name"]
                                .as_str()
                                .or_else(|| event["toolName"].as_str())
                        } else {
                            event["toolName"]
                                .as_str()
                                .or_else(|| event["title"].as_str())
                        };
                        if let Some(name) = tool_name {
                            call_names.insert(call_id.to_owned(), sanitize_tool_label(name));
                        }
                    }
                }
                "tool_call_update" => {
                    if event["status"].as_str() == Some("failed") {
                        if let Some(call_id) = event["toolCallId"].as_str() {
                            if let Some(name) = call_names.get(call_id) {
                                push_unique_label(&mut failed_tools, &mut seen_failed, name);
                            }
                        }
                    }
                }
                "usage" => {
                    ledger_usage = parse_usage_obj(&event).or(ledger_usage);
                }
                "end" => {
                    stop_reason = event["stopReason"].as_str().map(str::to_owned);
                    ledger_usage = parse_usage_obj(&event).or(ledger_usage);
                }
                _ => {}
            }
        }

        if !saw_json {
            result = raw.trim().to_owned();
        } else if stop_reason.as_deref() == Some("cancelled") {
            let mut blocked = extract_grok_stderr_blocked_tools(&stderr_text);
            if blocked.is_empty() {
                blocked = failed_tools;
            }
            if blocked.is_empty() {
                blocked.push(native_text!("Tool requiring interactive approval", "需要交互审批的工具").into());
            }
            return Ok(DirectParseOutcome::HeadlessBlocked {
                blocked_tools: blocked,
            });
        }
    } else {
        let mut denied_actions: Vec<String> = Vec::new();
        let mut seen_denied: HashSet<String> = HashSet::new();
        let mut agy_timed_out = false;

        for line in raw.lines() {
            let Ok(event) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if event["type"] == "error" || event["event"] == "error" {
                return Err(native_text!("CLI error. Check login and model access.", "CLI 返回错误，请检查本机登录和模型权限").into());
            }
            if provider == "antigravity" {
                observed_model = extract_model_field(&event)
                    .or_else(|| event.get("init").and_then(extract_model_field))
                    .or_else(|| event.get("step_update").and_then(extract_model_field))
                    .or(observed_model);
                if event["event"] == "step_update" {
                    let step = &event["step_update"];
                    let step_type = step["step_type"].as_str().unwrap_or("");
                    if step_type == "agent_response" {
                        if let Some(delta) = step["text_delta"].as_str() {
                            streamed_text.push_str(delta);
                        }
                    } else if (step_type.contains("think") || step_type.contains("reason"))
                        && step["text_delta"].as_str().is_some()
                    {
                        reasoning.push_str(step["text_delta"].as_str().unwrap_or_default());
                    }
                }
                if event["event"] == "result" {
                    let data = event
                        .get("result")
                        .filter(|r| r.is_object())
                        .unwrap_or(&event);
                    if data["finished_reason"]
                        .as_str()
                        .is_some_and(|r| r.eq_ignore_ascii_case("print_timeout"))
                    {
                        agy_timed_out = true;
                    }
                    if data["status"]
                        .as_str()
                        .is_some_and(|s| !s.is_empty() && !s.eq_ignore_ascii_case("success"))
                    {
                        return Err(native_text!("Antigravity request incomplete. Check login and permissions.", "Antigravity 请求未完成，请检查登录和权限").into());
                    }
                    observed_model = extract_model_field(data).or(observed_model);
                    result = data["response"].as_str().unwrap_or_default().trim().into();
                    if result.is_empty() && !streamed_text.trim().is_empty() {
                        result = streamed_text.trim().into();
                    }
                    ledger_usage = parse_usage_obj(data).or(ledger_usage);
                    if let Some(items) = data
                        .get("denied_actions")
                        .or_else(|| event.get("denied_actions"))
                        .and_then(|v| v.as_array())
                    {
                        for item in items {
                            if let Some(label) = item
                                .get("display_name")
                                .or_else(|| item.get("action"))
                                .and_then(|v| v.as_str())
                            {
                                push_unique_label(&mut denied_actions, &mut seen_denied, label);
                            }
                        }
                    }
                }
            }
            if provider == "opencode" {
                observed_model = event
                    .get("part")
                    .and_then(extract_model_field)
                    .or_else(|| extract_model_field(&event))
                    .or(observed_model);
                let ev_type = event["type"].as_str().unwrap_or("");
                let part_type = event["part"]["type"].as_str().unwrap_or("");
                if ev_type == "text" {
                    if let Some(t) = event["part"]["text"].as_str() {
                        result.push_str(t);
                    }
                } else if ev_type == "reasoning" {
                    if let Some(t) = event["part"]["text"].as_str() {
                        reasoning.push_str(t);
                    }
                } else if ev_type == "step_finish"
                    || ev_type == "step-finish"
                    || part_type == "step_finish"
                    || part_type == "step-finish"
                {
                    if let Some(tokens_val) = event
                        .get("part")
                        .and_then(|p| p.get("tokens"))
                        .or_else(|| event.get("tokens"))
                    {
                        ledger_usage = usage_ledger::merge_normalized_usage(
                            ledger_usage,
                            usage_ledger::normalize_opencode_tokens(tokens_val),
                        );
                    } else if event.get("usage").is_some() {
                        ledger_usage = usage_ledger::merge_normalized_usage(
                            ledger_usage,
                            parse_usage_obj(&event),
                        );
                    }
                } else if event.get("usage").is_some() {
                    ledger_usage =
                        usage_ledger::merge_normalized_usage(ledger_usage, parse_usage_obj(&event));
                }
            }
        }

        if provider == "antigravity"
            && (agy_timed_out || stderr_text.to_ascii_lowercase().contains("print timeout"))
        {
            if !result.trim().is_empty() {
                result.push_str(
                    native_text!("\n\n> ⚠️ Antigravity reached the time limit. Results above are partial.", "\n\n> ⚠️ 提示：Antigravity 单轮执行达到时限，以上为已生成的阶段性结论。"),
                );
            } else {
                return Err(
                    native_text!("Antigravity timed out. Narrow the review or split the question.", "Antigravity 单轮执行超时（扫描文件较多，已超过单轮时限），请缩小审查范围或分步提问")
                        .into(),
                );
            }
        }

        if provider == "antigravity" && result.trim().is_empty() && !denied_actions.is_empty() {
            return Ok(DirectParseOutcome::HeadlessBlocked {
                blocked_tools: denied_actions,
            });
        }
    }

    if result.trim().is_empty() {
        if let Some(hint) = sanitize_stderr_hint(stderr) {
            return Err(native_format!(
                "No CLI output. Check login, default model and permissions ({hint}).", "CLI 未返回文字，请检查登录、默认模型和权限（{hint}）"
            ));
        }
        return Err(native_text!("No CLI output. Check login, default model and permissions.", "CLI 未返回文字，请检查登录、默认模型和权限").into());
    }
    let usage = ledger_usage.as_ref().map(normalized_to_api_usage);
    Ok(DirectParseOutcome::Completed(DirectCompletion {
        result: ApiChatResult {
            content: result.trim().to_owned(),
            reasoning: if reasoning.trim().is_empty() {
                None
            } else {
                Some(reasoning)
            },
            usage,
            duration_ms,
        },
        ledger_usage,
        observed_model,
    }))
}

#[allow(dead_code)]
fn parse_direct_result(
    provider: &str,
    bytes: &[u8],
    duration_ms: u64,
) -> Result<ApiChatResult, String> {
    match parse_direct_outcome(provider, bytes, &[], duration_ms)? {
        DirectParseOutcome::Completed(comp) => Ok(comp.result),
        DirectParseOutcome::HeadlessBlocked { blocked_tools } => Err(native_format!(
            "Noninteractive permissions blocked the CLI request ({})", "CLI 请求被无交互权限策略拦截（{}）",
            blocked_tools.join("、")
        )),
    }
}

fn push_unique(out: &mut Vec<String>, seen: &mut HashSet<String>, candidate: &str) {
    let trimmed = candidate.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || !trimmed.bytes().all(|c| c.is_ascii_graphic())
    {
        return;
    }
    if seen.insert(trimmed.to_owned()) {
        out.push(trimmed.to_owned());
    }
}

fn parse_agy_models(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let id = if let Some((left, _)) = trimmed.split_once('\t') {
            left.trim()
        } else if !trimmed.contains(' ') {
            trimmed
        } else {
            continue;
        };
        push_unique(&mut out, &mut seen, id);
    }
    out
}

fn parse_grok_models(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed
            .strip_prefix("* ")
            .or_else(|| trimmed.strip_prefix("- "))
        else {
            continue;
        };
        if let Some(id) = rest.split_whitespace().next() {
            push_unique(&mut out, &mut seen, id);
        }
    }
    out
}

fn parse_opencode_models(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.contains(' ') {
            continue;
        }
        push_unique(&mut out, &mut seen, trimmed);
    }
    out
}

const MAX_CODEX_MODELS_CACHE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_CODEX_MODELS_COUNT: usize = 200;

fn codex_models_cache_path() -> Option<PathBuf> {
    if let Some(codex_home) = env::var_os("CODEX_HOME") {
        let p = PathBuf::from(codex_home);
        if p.is_absolute() {
            return Some(p.join("models_cache.json"));
        }
    }
    let home = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
    let p = PathBuf::from(home);
    if p.as_os_str().is_empty() {
        return None;
    }
    Some(p.join(".codex").join("models_cache.json"))
}

fn parse_codex_models_cache(raw: &str) -> Result<Vec<String>, String> {
    let clean = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let root: Value =
        serde_json::from_str(clean).map_err(|_| native_text!("Invalid Codex model cache JSON", "Codex 本地模型缓存 JSON 解析失败").to_string())?;
    let Some(items) = root.get("models").and_then(Value::as_array) else {
        return Ok(Vec::new());
    };
    let mut ranked: Vec<(i64, usize, String)> = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let visible = match item.get("visibility").and_then(Value::as_str) {
            Some(v) => v.trim().eq_ignore_ascii_case("list"),
            None => true,
        };
        if !visible {
            continue;
        }
        let raw_slug = item.get("slug").and_then(Value::as_str).unwrap_or_default();
        let Ok(Some(slug)) = sanitize_model(raw_slug) else {
            continue;
        };
        let priority = item
            .get("priority")
            .and_then(Value::as_i64)
            .unwrap_or(i64::MAX);
        ranked.push((priority, idx, slug));
    }
    ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for (_, _, slug) in ranked {
        push_unique(&mut out, &mut seen, &slug);
        if out.len() >= MAX_CODEX_MODELS_COUNT {
            break;
        }
    }
    Ok(out)
}

fn list_codex_models_from_cache() -> Result<Vec<String>, String> {
    let Some(path) = codex_models_cache_path() else {
        return Ok(Vec::new());
    };
    let Ok(meta) = std::fs::metadata(&path) else {
        return Ok(Vec::new());
    };
    if !meta.is_file() {
        return Ok(Vec::new());
    }
    if meta.len() > MAX_CODEX_MODELS_CACHE_BYTES {
        return Err(native_text!("Codex model cache too large", "Codex 本地模型缓存体积过大，已跳过读取").into());
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|_| native_text!("Could not read Codex model cache", "读取 Codex 本地模型缓存失败，请检查文件权限").to_string())?;
    parse_codex_models_cache(&raw)
}

pub(super) fn list_models(provider: &str) -> Result<Vec<String>, String> {
    let bin = executable(provider)?;
    if provider == "codex" {
        return list_codex_models_from_cache();
    }
    let cwd = cli_work_dir(provider)?;
    let mut cmd = Command::new(bin);
    cmd.current_dir(&cwd);
    match provider {
        "antigravity" | "grok" | "opencode" => {
            cmd.arg("models");
            if provider == "opencode" {
                cmd.env("OPENCODE_DISABLE_AUTOUPDATE", "true");
            }
        }
        _ => return Err(native_text!("Unknown CLI", "未知 CLI").into()),
    }
    scrub_foreign_env(&mut cmd, provider);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let id = format!(
        "cli_models_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let raw = super::exchange(
        cmd,
        id,
        String::new(),
        native_text!("Could not start local CLI", "无法启动本机 CLI"),
        native_text!("CLI model listing failed or timed out. Check installation and login.", "获取 CLI 模型列表失败或超时，请检查本机登录状态"),
    )?;
    let text = String::from_utf8_lossy(&raw);
    Ok(match provider {
        "antigravity" => parse_agy_models(&text),
        "grok" => parse_grok_models(&text),
        "opencode" => parse_opencode_models(&text),
        _ => Vec::new(),
    })
}

fn strip_windows_verbatim_prefix(path: PathBuf) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(unc_tail) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{unc_tail}"));
    }
    if let Some(drive_tail) = raw.strip_prefix(r"\\?\") {
        if drive_tail.as_bytes().get(1) == Some(&b':') {
            return PathBuf::from(drive_tail);
        }
    }
    path
}

fn resolve_exec_work_dir(raw: Option<&str>) -> Option<PathBuf> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let canon = PathBuf::from(trimmed).canonicalize().ok()?;
    if canon.is_dir() {
        Some(strip_windows_verbatim_prefix(canon))
    } else {
        None
    }
}

fn execute_direct_attempt(
    bin: &Path,
    exec_cwd: &Path,
    provider: &str,
    opts: &DirectRunOptions<'_>,
    messages: &[Turn],
    bound_work_dir: Option<&Path>,
    blocked_retry_tools: Option<&[String]>,
    pinned_git_summary: Option<&str>,
    req_id: &str,
    app: Option<&AppHandle>,
    duration_started: Instant,
    timeout_minutes: Option<u32>,
) -> Result<DirectParseOutcome, String> {
    let mut cmd = Command::new(bin);
    configure(&mut cmd, provider, opts)?;
    cmd.current_dir(exec_cwd);
    let prompt = build_direct_prompt(
        messages,
        bound_work_dir,
        blocked_retry_tools,
        opts.strict_readonly_fallback,
        provider,
        opts.direct_mode,
        pinned_git_summary,
    );
    let input = if provider == "antigravity" {
        format!("{}\n", json!({"event":"user","message":{"content":prompt}}))
    } else {
        prompt
    };
    let req_id_emit = req_id.to_owned();
    let output = super::exchange_streaming_with_limits(
        cmd,
        req_id.to_owned(),
        input,
        native_text!("Could not start local CLI", "无法启动本机 CLI"),
        native_text!("CLI failed or timed out. Check installation, login and permissions.", "CLI 执行失败或超时，请检查 CLI 版本、登录状态和模型权限"),
        super::StreamLimits::for_direct_cli_with_timeout(opts.direct_mode, timeout_minutes),
        |line_bytes| {
            if let Ok(line_str) = std::str::from_utf8(line_bytes) {
                let (delta, reasoning_delta) = stream_line_delta(provider, line_str);
                emit_chunk(app, &req_id_emit, delta, reasoning_delta);
            }
        },
    )?;
    parse_direct_outcome(
        provider,
        &output.stdout,
        &output.stderr,
        duration_started.elapsed().as_millis() as u64,
    )
}

fn record_direct_completion(
    data_dir: Option<&Path>,
    provider: &str,
    id: &str,
    configured_model: Option<&str>,
    completion: &DirectCompletion,
) {
    let Some(dir) = data_dir else {
        return;
    };
    let model = resolve_direct_ledger_model(completion.observed_model.as_deref(), configured_model);
    let record = LedgerRecord::new(
        format!("direct:{provider}:{id}"),
        usage_ledger::now_utc_rfc3339(),
        "subscription".to_owned(),
        usage_ledger::sanitize_single_line(provider, "unknown"),
        model,
        completion.ledger_usage.as_ref(),
        1,
    );
    let _ = usage_ledger::append_record(dir, &record);
}

pub(super) fn run(
    profile: &ApiProfile,
    messages: &[Turn],
    id: String,
    data_dir: Option<&Path>,
    work_dir: Option<&str>,
    authorized_write_dirs: Option<&[String]>,
    pinned_git_summary: Option<&str>,
    app: Option<&AppHandle>,
) -> Result<ApiChatResult, String> {
    let started = Instant::now();
    validate_direct_turns(messages)?;
    let provider = profile.provider.as_str();
    let model = sanitize_model(&profile.model)?;
    let direct_mode = sanitize_direct_mode(provider, profile.direct_mode.as_deref())?;
    let reasoning_effort = super::sanitize_reasoning_effort(profile.reasoning_effort.as_deref())?;
    let bin = executable(provider)?;
    let temp_dir = cli_work_dir(provider)?;
    let bound_work_dir = resolve_exec_work_dir(work_dir);
    validate_direct_mode_work_dir(
        provider,
        direct_mode,
        bound_work_dir.as_deref(),
        authorized_write_dirs,
    )?;
    let exec_cwd = bound_work_dir.as_deref().unwrap_or(&temp_dir);
    let temp_images = prepare_direct_images(provider, messages, &temp_dir, &id)?;
    let v2 = provider == "opencode" && opencode_major(&bin, exec_cwd, &id)? == 2;
    let mut effective_effort = reasoning_effort;
    let first_opts = DirectRunOptions {
        v2,
        model: model.as_deref(),
        images: &temp_images.0,
        strict_readonly_fallback: false,
        direct_mode,
        reasoning_effort: effective_effort,
        bound_work_dir: bound_work_dir.as_deref(),
    };
    let outcome = match execute_direct_attempt(
        &bin,
        exec_cwd,
        provider,
        &first_opts,
        messages,
        bound_work_dir.as_deref(),
        None,
        pinned_git_summary,
        &id,
        app,
        started,
        profile.timeout_minutes,
    ) {
        Ok(out) => out,
        Err(err) if effective_effort.is_some() && is_effort_rejection_error(&err) => {
            effective_effort = None;
            let fallback_opts = DirectRunOptions {
                v2,
                model: model.as_deref(),
                images: &temp_images.0,
                strict_readonly_fallback: false,
                direct_mode,
                reasoning_effort: None,
                bound_work_dir: bound_work_dir.as_deref(),
            };
            execute_direct_attempt(
                &bin,
                exec_cwd,
                provider,
                &fallback_opts,
                messages,
                bound_work_dir.as_deref(),
                None,
                pinned_git_summary,
                &id,
                app,
                started,
                profile.timeout_minutes,
            )?
        }
        Err(err) => return Err(err),
    };
    match outcome {
        DirectParseOutcome::Completed(completion) => {
            record_direct_completion(data_dir, provider, &id, model.as_deref(), &completion);
            Ok(completion.result)
        }
        DirectParseOutcome::HeadlessBlocked { mut blocked_tools } => {
            // Whenever a project folder is bound (`--add-dir` / working root), retry ONCE while keeping
            // workspace read/build permissions first — even if `ReadFile` was blocked (most commonly due
            // to touching `.git/HEAD`, `.env*` or an out-of-workspace path like `~/.gemini`), before
            // stripping `--add-dir` and falling back to conversation-context-only read-only mode.
            if bound_work_dir.is_some() {
                let first_label = blocked_tools.join("、");
                let first_was_read_block = is_file_read_tool_blocked(Some(&blocked_tools));
                let keep_build = direct_mode == "build";
                emit_status_reset(
                    app,
                    &id,
                    &if keep_build {
                        native_format!(
                            "Blocked {first_label}. Retrying with workspace file tools only…",
                            "无交互模式拦截了 {first_label}，正在保留工作区文件编辑权限重新生成…"
                        )
                    } else {
                        native_format!(
                            "Blocked {first_label}. Retrying with read-only source access…",
                            "无交互模式拦截了 {first_label}，正在保留源码只读权限重新生成…"
                        )
                    },
                );
                let keep_dir_retry_opts = DirectRunOptions {
                    v2,
                    model: model.as_deref(),
                    images: &temp_images.0,
                    strict_readonly_fallback: false,
                    direct_mode: if keep_build { "build" } else { "plan" },
                    reasoning_effort: effective_effort,
                    bound_work_dir: bound_work_dir.as_deref(),
                };
                match execute_direct_attempt(
                    &bin,
                    exec_cwd,
                    provider,
                    &keep_dir_retry_opts,
                    messages,
                    bound_work_dir.as_deref(),
                    Some(&blocked_tools),
                    pinned_git_summary,
                    &id,
                    app,
                    started,
                    profile.timeout_minutes,
                )? {
                    DirectParseOutcome::Completed(mut completion) => {
                        completion.result.duration_ms = started.elapsed().as_millis() as u64;
                        if keep_build {
                            let note = if first_was_read_block {
                                native_format!(
                                    "\n\n> ℹ️ The CLI blocked protected or out-of-workspace file access ({first_label}). Completed using ordinary workspace file tools.",
                                    "\n\n> ℹ️ 无交互可写模式说明：本机 CLI 拦截了受保护或工作区外路径访问（{first_label}），已保留工作区普通文件读写与编辑权限完成操作。"
                                )
                            } else {
                                native_format!(
                                    "\n\n> ℹ️ The CLI cannot request interactive approval for {first_label}. Completed using workspace file tools without terminal commands.",
                                    "\n\n> ℹ️ 无交互可写模式说明：本机 CLI 无法在后台弹窗审批终端工具（{first_label}），已跳过终端命令并通过工作区文件工具完成操作。"
                                )
                            };
                            completion.result.content.push_str(&note);
                        } else {
                            let note = if first_was_read_block {
                                native_format!(
                                    "\n\n> ℹ️ The CLI blocked protected or out-of-workspace file access ({first_label}). Analysis used read-only access to ordinary workspace files.",
                                    "\n\n> ℹ️ 无交互只读模式说明：本机 CLI 拦截了受保护或工作区外路径访问（{first_label}），已仅基于工作区普通只读源码完成分析。"
                                )
                            } else {
                                native_format!(
                                    "\n\n> ℹ️ The CLI cannot request interactive approval for {first_label}. Analysis used read-only source access without terminal commands.",
                                    "\n\n> ℹ️ 无交互只读模式说明：本机 CLI 无法在后台弹窗审批工具（{first_label}），已自动切换无终端只读源码分析模式完成结论。"
                                )
                            };
                            completion.result.content.push_str(&note);
                        }
                        record_direct_completion(
                            data_dir,
                            provider,
                            &id,
                            model.as_deref(),
                            &completion,
                        );
                        return Ok(completion.result);
                    }
                    DirectParseOutcome::HeadlessBlocked {
                        blocked_tools: second_blocked,
                    } => {
                        for item in second_blocked {
                            if !blocked_tools.contains(&item) {
                                blocked_tools.push(item);
                            }
                        }
                    }
                }
            }

            let blocked_label = blocked_tools.join("、");
            emit_status_reset(
                app,
                &id,
                &native_format!("Blocked {blocked_label}. Retrying with conversation context only…", "无交互模式拦截了 {blocked_label}，正在纯上下文只读模式重新生成结论…"),
            );
            let retry_opts = DirectRunOptions {
                v2,
                model: model.as_deref(),
                images: &temp_images.0,
                strict_readonly_fallback: true,
                direct_mode: "plan",
                reasoning_effort: effective_effort,
                bound_work_dir: bound_work_dir.as_deref(),
            };
            match execute_direct_attempt(
                &bin,
                exec_cwd,
                provider,
                &retry_opts,
                messages,
                bound_work_dir.as_deref(),
                Some(&blocked_tools),
                pinned_git_summary,
                &id,
                app,
                started,
                profile.timeout_minutes,
            )? {
                DirectParseOutcome::Completed(mut completion) => {
                    completion.result.duration_ms = started.elapsed().as_millis() as u64;
                    completion.result.content.push_str(&native_format!(
                        "\n\n> ℹ️ The CLI cannot request interactive approval for {blocked_label}. Analysis used conversation context only.", "\n\n> ℹ️ 无交互只读模式说明：本机 CLI 无法在后台弹窗审批工具（{blocked_label}），已自动切换纯只读分析模式完成结论。"
                    ));
                    record_direct_completion(
                        data_dir,
                        provider,
                        &id,
                        model.as_deref(),
                        &completion,
                    );
                    Ok(completion.result)
                }
                DirectParseOutcome::HeadlessBlocked {
                    blocked_tools: retry_blocked,
                } => {
                    let dir_hint = if bound_work_dir.is_none() {
                        native_text!("Link a local folder in project settings to read source or ask using conversation context only.", "当前项目尚未绑定本机工作目录，请先在项目设置中绑定目录后再读取源码，或仅基于对话上下文提问。")
                    } else {
                        native_text!("Check CLI read permissions, strict toolPermission settings and access outside the workspace, or use conversation context only.", "请检查本机 CLI 只读权限（如 settings.json 中 toolPermission 是否设为 strict，或模型是否持续读取工作区外文件）或仅基于上下文提问。")
                    };
                    Err(native_format!(
                        "Noninteractive read-only mode blocked tool approval ({}). {dir_hint}", "无交互只读模式拦截了工具审批（{}），无法继续生成。{dir_hint}",
                        retry_blocked.join("、")
                    ))
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api_chat::ApiImageInput;

    #[test]
    fn commands_are_fixed_do_not_skip_permissions_and_pass_model_safely() {
        for name in ["codex", "antigravity", "opencode", "grok"] {
            for fallback in [false, true] {
                let mut cmd = Command::new("unused");
                let opts = DirectRunOptions {
                    v2: false,
                    model: Some("demo-model"),
                    images: &[],
                    strict_readonly_fallback: fallback,
                    direct_mode: "plan",
                    reasoning_effort: None,
                    bound_work_dir: Some(Path::new("/tmp/moonstone-demo")),
                };
                configure(&mut cmd, name, &opts).unwrap();
                let args = cmd
                    .get_args()
                    .map(|a| a.to_str().unwrap())
                    .collect::<Vec<_>>();
                assert!(!args.iter().any(|a| {
                    a.contains("dangerously")
                        || a.contains("bypass")
                        || a.contains("always-approve")
                }));
                assert!(args.contains(&"read-only") || args.contains(&"plan"));
                assert!(args.contains(&"demo-model"));
                if name == "codex" {
                    assert!(args.contains(&"--json"));
                    assert!(args.contains(&"--ephemeral"));
                }
                if name == "antigravity" {
                    assert!(args.contains(&"--disable-slash-commands"));
                    assert_eq!(args.contains(&"--add-dir"), !fallback);
                    assert!(args.windows(2).any(|w| w == ["--print-timeout", "0s"]));
                }
                if name == "grok" {
                    assert!(args.contains(&"streaming-json"));
                    assert!(args.contains(&"--no-subagents"));
                    assert!(args.windows(2).any(|w| w == ["--tools", "read_file,list_dir,grep"]));
                }
            }
        }
        let mut codex_img = Command::new("unused");
        let img_list = [PathBuf::from("shot.png")];
        configure(
            &mut codex_img,
            "codex",
            &DirectRunOptions {
                v2: false,
                model: None,
                images: &img_list,
                strict_readonly_fallback: false,
                direct_mode: "plan",
                reasoning_effort: None,
                bound_work_dir: None,
            },
        )
        .unwrap();
        let codex_args = codex_img
            .get_args()
            .map(|a| a.to_str().unwrap())
            .collect::<Vec<_>>();
        assert!(codex_args.windows(2).any(|w| w == ["-i", "shot.png"]));

        let mut v2 = Command::new("unused");
        configure(
            &mut v2,
            "opencode",
            &DirectRunOptions {
                v2: true,
                model: None,
                images: &[],
                strict_readonly_fallback: false,
                direct_mode: "plan",
                reasoning_effort: None,
                bound_work_dir: None,
            },
        )
        .unwrap();
        let v2_args = v2
            .get_args()
            .map(|a| a.to_str().unwrap())
            .collect::<Vec<_>>();
        assert!(v2_args.contains(&"--standalone"));
        assert!(!v2_args.contains(&"-m"));
        assert!(executable("cmd").is_err());

        for p in ["codex", "antigravity", "grok", "opencode"] {
            assert_eq!(sanitize_direct_mode(p, None).unwrap(), "plan");
            assert_eq!(sanitize_direct_mode(p, Some("build")).unwrap(), "build");
            assert!(sanitize_direct_mode(p, Some("admin")).is_err());
            assert!(validate_direct_mode_work_dir(p, "build", None, None).is_err());
            assert!(validate_direct_mode_work_dir(p, "build", Some(Path::new(".")), None).is_ok());

            let tmp_base = std::env::temp_dir()
                .join("moonstone_r32_cli_tests")
                .join(format!("{p}_{}", std::process::id()));
            let tmp_sub = tmp_base.join("docs");
            let tmp_outside = std::env::temp_dir()
                .join("moonstone_r32_cli_tests")
                .join(format!("{p}_outside_{}", std::process::id()));
            std::fs::create_dir_all(&tmp_sub).unwrap();
            std::fs::create_dir_all(&tmp_outside).unwrap();
            let canon_root = resolve_exec_work_dir(Some(&tmp_base.to_string_lossy())).unwrap();

            // Read-only writeDirs ([]) blocks build mode at execution layer
            assert!(validate_direct_mode_work_dir(p, "build", Some(&canon_root), Some(&[])).is_err());
            // Subdirectory-only writeDirs ([workDir/docs]) blocks build mode (scope too broad!)
            assert!(validate_direct_mode_work_dir(
                p,
                "build",
                Some(&canon_root),
                Some(&[tmp_sub.to_string_lossy().into_owned()])
            )
            .is_err());
            // Unrelated outside dir blocks build mode
            assert!(validate_direct_mode_work_dir(
                p,
                "build",
                Some(&canon_root),
                Some(&[tmp_outside.to_string_lossy().into_owned()])
            )
            .is_err());
            // Project root authorization succeeds
            assert!(validate_direct_mode_work_dir(
                p,
                "build",
                Some(&canon_root),
                Some(&[tmp_base.to_string_lossy().into_owned()])
            )
            .is_ok());

            let _ = std::fs::remove_dir_all(&tmp_base);
            let _ = std::fs::remove_dir_all(&tmp_outside);
        }
        assert!(sanitize_direct_mode("deepseek", Some("build")).is_err());

        for (p, expected_pair) in [
            ("codex", ["--sandbox", "workspace-write"]),
            ("antigravity", ["--mode", "accept-edits"]),
            ("grok", ["--permission-mode", "acceptEdits"]),
            ("opencode", ["--agent", "build"]),
        ] {
            let mut build_cmd = Command::new("unused");
            configure(
                &mut build_cmd,
                p,
                &DirectRunOptions {
                    v2: true,
                    model: None,
                    images: &[],
                    strict_readonly_fallback: false,
                    direct_mode: "build",
                    reasoning_effort: None,
                    bound_work_dir: Some(Path::new("/tmp/moonstone-demo")),
                },
            )
            .unwrap();
            let build_args = build_cmd
                .get_args()
                .map(|a| a.to_str().unwrap())
                .collect::<Vec<_>>();
            assert!(
                !build_args.iter().any(|a| {
                    a.contains("dangerously")
                        || a.contains("bypass")
                        || a.contains("always-approve")
                        || a.contains("danger-full-access")
                }),
                "must never use unsafe bypass flags for {p}: {build_args:?}"
            );
            assert!(
                build_args.windows(2).any(|w| w == expected_pair),
                "expected {expected_pair:?} for {p}, got {build_args:?}"
            );
            if p == "grok" {
                assert!(
                    !build_args.contains(&"--tools"),
                    "grok build mode must preserve file write/edit tools"
                );
            }
        }

        // Verify reasoning_effort mapping across direct CLIs
        let mut codex_eff = Command::new("unused");
        configure(
            &mut codex_eff,
            "codex",
            &DirectRunOptions {
                v2: false,
                model: Some("gpt-5.3-codex"),
                images: &[],
                strict_readonly_fallback: false,
                direct_mode: "plan",
                reasoning_effort: Some("none"),
                bound_work_dir: None,
            },
        )
        .unwrap();
        let codex_eff_args = codex_eff
            .get_args()
            .map(|a| a.to_str().unwrap())
            .collect::<Vec<_>>();
        assert!(codex_eff_args
            .windows(2)
            .any(|w| w == ["-c", "model_reasoning_effort=minimal"]));

        let mut agy_eff = Command::new("unused");
        configure(
            &mut agy_eff,
            "antigravity",
            &DirectRunOptions {
                v2: false,
                model: None,
                images: &[],
                strict_readonly_fallback: false,
                direct_mode: "plan",
                reasoning_effort: Some("xhigh"),
                bound_work_dir: None,
            },
        )
        .unwrap();
        let agy_eff_args = agy_eff
            .get_args()
            .map(|a| a.to_str().unwrap())
            .collect::<Vec<_>>();
        assert!(agy_eff_args.windows(2).any(|w| w == ["--effort", "xhigh"]));

        // Antigravity models that disallow or already bake an effort suffix must NOT get --effort
        for baked_or_orchestrator in [
            "gemini-pro-orchestrator",
            "gemini-pro-orchestrator-neon",
            "gemini-4-neon-high",
            "gemini-4-carbon-medium",
            "claude-sonnet-5-5-low",
        ] {
            let mut agy_baked = Command::new("unused");
            configure(
                &mut agy_baked,
                "antigravity",
                &DirectRunOptions {
                    v2: false,
                    model: Some(baked_or_orchestrator),
                    images: &[],
                    strict_readonly_fallback: false,
                    direct_mode: "plan",
                    reasoning_effort: Some("medium"),
                    bound_work_dir: None,
                },
            )
            .unwrap();
            let args = agy_baked
                .get_args()
                .map(|a| a.to_str().unwrap())
                .collect::<Vec<_>>();
            assert!(
                !args.contains(&"--effort"),
                "expected no --effort for {baked_or_orchestrator}, got {args:?}"
            );
            assert!(args.windows(2).any(|w| w == ["--model", baked_or_orchestrator]));
        }

        // Base Antigravity model family without baked suffix still receives --effort
        let mut agy_base = Command::new("unused");
        configure(
            &mut agy_base,
            "antigravity",
            &DirectRunOptions {
                v2: false,
                model: Some("gemini-4-neon"),
                images: &[],
                strict_readonly_fallback: false,
                direct_mode: "plan",
                reasoning_effort: Some("low"),
                bound_work_dir: None,
            },
        )
        .unwrap();
        let agy_base_args = agy_base
            .get_args()
            .map(|a| a.to_str().unwrap())
            .collect::<Vec<_>>();
        assert!(agy_base_args.windows(2).any(|w| w == ["--effort", "low"]));
        assert!(agy_base_args.windows(2).any(|w| w == ["--model", "gemini-4-neon"]));

        assert!(is_effort_rejection_error(
            "CLI 执行失败（error: invalid model selection: --effort is not supported for model \"gemini-pro-orchestrator\"）"
        ));
        assert!(is_effort_rejection_error(
            "error: --model gemini-4-neon-high conflicts with --effort=low"
        ));
        assert!(is_effort_rejection_error(
            "gemini-4-carbon has no \"xhigh\" effort (available: low, medium, high)"
        ));
        assert!(!is_effort_rejection_error("You are not logged into Antigravity."));

        let mut oc_eff = Command::new("unused");
        configure(
            &mut oc_eff,
            "opencode",
            &DirectRunOptions {
                v2: true,
                model: Some("openai/gpt-5"),
                images: &[],
                strict_readonly_fallback: false,
                direct_mode: "build",
                reasoning_effort: Some("high"),
                bound_work_dir: None,
            },
        )
        .unwrap();
        let oc_eff_args = oc_eff
            .get_args()
            .map(|a| a.to_str().unwrap())
            .collect::<Vec<_>>();
        assert!(oc_eff_args
            .windows(2)
            .any(|w| w == ["-m", "openai/gpt-5#high"]));
    }

    #[test]
    fn base64_decoder_and_image_guard() {
        assert_eq!(decode_base64("SGVsbG8=").unwrap(), b"Hello");
        assert_eq!(decode_base64("T0s=").unwrap(), b"OK");
        assert_eq!(decode_base64("YWJj").unwrap(), b"abc");
        assert!(decode_base64("").is_err());
        assert!(decode_base64("bad*char").is_err());

        let cwd = std::env::temp_dir().join(format!("moonstone_img_test_{}", std::process::id()));
        std::fs::create_dir_all(&cwd).unwrap();
        let turns = vec![Turn {
            role: "user".into(),
            content: "看图".into(),
            images: vec![ApiImageInput {
                mime: "image/png".into(),
                data_base64: "T0s=".into(),
                name: "ok.png".into(),
            }],
        }];
        assert!(prepare_direct_images("grok", &turns, &cwd, "r1").is_err());
        {
            let guard = prepare_direct_images("codex", &turns, &cwd, "r2").unwrap();
            assert_eq!(guard.0.len(), 1);
            assert!(guard.0[0].is_file());
        }
        assert!(!cwd.join("tmp_img_r2_0.png").exists());
        let _ = std::fs::remove_dir_all(&cwd);
    }

    #[test]
    fn builds_system_prompt_and_validates_turns() {
        let turns = vec![
            Turn {
                role: "system".into(),
                content: "请简短回答".into(),
                images: vec![],
            },
            Turn {
                role: "user".into(),
                content: "你好".into(),
                images: vec![],
            },
        ];
        assert!(validate_direct_turns(&turns).is_ok());
        let prompt = build_direct_prompt(&turns, None, None, false, "codex", "plan", None);
        assert!(prompt.contains("请简短回答"));
        assert!(prompt.contains("\"你好\""));
        assert!(prompt.contains("无交互只读/Plan"));
        assert!(prompt.contains("SKILL.md"));
        assert!(prompt.contains("rag-mcp__*"));
        assert!(!prompt.contains("当前已绑定项目只读工作目录"));

        let bound_dir = PathBuf::from(if cfg!(windows) {
            r"C:\Dev\demo"
        } else {
            "/tmp/demo"
        });
        let blocked = vec!["rag-mcp__search_knowledge".to_owned()];
        let prompt_with_dir = build_direct_prompt(
            &turns,
            Some(&bound_dir),
            Some(&blocked),
            false,
            "opencode",
            "plan",
            None,
        );
        assert!(prompt_with_dir.contains("当前已绑定项目只读工作目录："));
        assert!(prompt_with_dir.contains("demo"));
        assert!(prompt_with_dir.contains("rag-mcp__search_knowledge"));
        assert!(prompt_with_dir.contains("严禁读取 .git/ 目录"));
        assert!(prompt_with_dir.contains("Bash"));
        assert!(prompt_with_dir.contains("run_command"));

        // Pinned snapshot Git summary is preserved verbatim without re-reading disk
        let pinned_prompt = build_direct_prompt(
            &turns,
            Some(&bound_dir),
            None,
            false,
            "codex",
            "plan",
            Some("PINNED_GIT_SUMMARY_MARKER\n"),
        );
        assert!(pinned_prompt.contains("PINNED_GIT_SUMMARY_MARKER"));

        // When bound_work_dir is an actual Git repository, both Plan and Build prompts pre-inject branch summary
        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let agy_repo_prompt =
            build_direct_prompt(&turns, Some(&repo_root), None, false, "antigravity", "plan", None);
        let agy_build_prompt =
            build_direct_prompt(&turns, Some(&repo_root), None, false, "antigravity", "build", None);
        assert!(agy_build_prompt.contains("accept-edits 可写"));
        assert!(agy_build_prompt.contains("Bash"));
        assert!(agy_build_prompt.contains(".git/HEAD"));
        assert!(agy_build_prompt.contains("AGENTS.md"));
        if repo_root.join(".git").exists() {
            assert!(agy_repo_prompt.contains("宿主已预采集只读 Git 摘要"));
            assert!(agy_repo_prompt.contains("当前分支 ="));
            assert!(agy_build_prompt.contains("宿主已预采集只读 Git 摘要"));
        }

        // Non-Git workspace folder (including empty `.git` dir) explicitly injects non-Git status summary
        // even when frontend passes an empty `Some("")` pinned_git_summary.
        let non_git_dir = std::env::temp_dir().join(format!(
            "moonstone_non_git_prompt_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&non_git_dir);
        std::fs::create_dir_all(non_git_dir.join(".git")).unwrap();
        let non_git_build_prompt = build_direct_prompt(
            &turns,
            Some(&non_git_dir),
            None,
            false,
            "antigravity",
            "build",
            Some(""),
        );
        assert!(non_git_build_prompt.contains("不是有效的 Git 仓库"));
        assert!(non_git_build_prompt.contains("无需检查 Git 分支"));
        let _ = std::fs::remove_dir_all(&non_git_dir);

        // First retry on ReadFile block with bound workspace (`strict_readonly_fallback: false`) keeps build/read workspace permissions;
        // final fallback (`strict_readonly_fallback: true`) suppresses `dir_notice` for conversation-context-only answer.
        let blocked_read = vec!["ReadFile".to_owned()];
        let retry_keep_build_prompt = build_direct_prompt(
            &turns,
            Some(&bound_dir),
            Some(&blocked_read),
            false,
            "antigravity",
            "build",
            None,
        );
        assert!(retry_keep_build_prompt.contains("当前已绑定项目可写工作目录："));
        assert!(retry_keep_build_prompt.contains("普通业务文件读写与编辑权限仍然有效"));
        assert!(!retry_keep_build_prompt.contains("严禁调用任何本地文件读取"));

        let retry_no_read_prompt = build_direct_prompt(
            &turns,
            Some(&bound_dir),
            Some(&blocked_read),
            true,
            "antigravity",
            "plan",
            None,
        );
        assert!(!retry_no_read_prompt.contains("当前已绑定项目只读工作目录："));
        assert!(retry_no_read_prompt.contains("严禁调用任何本地文件读取"));

        assert_eq!(
            strip_windows_verbatim_prefix(PathBuf::from(r"\\?\C:\Dev\moonstone")),
            PathBuf::from(r"C:\Dev\moonstone")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(PathBuf::from(r"\\?\UNC\srv\share\repo")),
            PathBuf::from(r"\\srv\share\repo")
        );

        let writable_prompt =
            build_direct_prompt(&turns, Some(&bound_dir), None, false, "opencode", "build", None);
        assert!(writable_prompt.contains("OpenCode build（可写）"));
        assert!(writable_prompt.contains("当前已绑定项目可写工作目录："));
        assert!(writable_prompt.contains(".git/HEAD"));
        assert!(!writable_prompt.contains("只读/Plan"));
        assert!(!writable_prompt.contains("禁止修改工作区文件"));

        let codex_writable_prompt =
            build_direct_prompt(&turns, Some(&bound_dir), None, false, "codex", "build", None);
        assert!(codex_writable_prompt.contains("Codex build（可写）"));
        assert!(!codex_writable_prompt.contains("只读/Plan"));

        // Verify relaxed turn count (40 chat turns + 1 system ok; 101 chat turns rejected)
        let mut turns_40 = vec![Turn {
            role: "system".into(),
            content: "sys".into(),
            images: vec![],
        }];
        for i in 0..40 {
            turns_40.push(Turn {
                role: if i % 2 == 0 { "user" } else { "assistant" }.into(),
                content: format!("msg {i}"),
                images: vec![],
            });
        }
        if turns_40.last().unwrap().role != "user" {
            turns_40.push(Turn {
                role: "user".into(),
                content: "final".into(),
                images: vec![],
            });
        }
        assert!(validate_direct_turns(&turns_40).is_ok());

        let mut turns_101 = Vec::new();
        for i in 0..101 {
            turns_101.push(Turn {
                role: if i % 2 == 0 { "user" } else { "assistant" }.into(),
                content: format!("m{i}"),
                images: vec![],
            });
        }
        assert!(validate_direct_turns(&turns_101).is_err());

        // Regression: attaching 2+ large Base64 images (> 512 KB combined Base64) must NOT trip
        // the 512 KB conversation text limit, while > 512 KB pure text still gets rejected.
        let large_b64 = "A".repeat(400 * 1024);
        let turns_with_two_images = vec![Turn {
            role: "user".into(),
            content: "Please compare these two screenshots".into(),
            images: vec![
                ApiImageInput {
                    mime: "image/png".into(),
                    data_base64: large_b64.clone(),
                    name: "shot1.png".into(),
                },
                ApiImageInput {
                    mime: "image/jpeg".into(),
                    data_base64: large_b64,
                    name: "shot2.jpg".into(),
                },
            ],
        }];
        assert!(validate_direct_turns(&turns_with_two_images).is_ok());

        let turns_oversized_text = vec![Turn {
            role: "user".into(),
            content: "x".repeat(520 * 1024),
            images: vec![],
        }];
        assert!(validate_direct_turns(&turns_oversized_text).is_err());
    }

    #[test]
    fn sanitizes_direct_models_and_treats_placeholder_as_default() {
        assert_eq!(sanitize_model("").unwrap(), None);
        assert_eq!(sanitize_model("   ").unwrap(), None);
        assert_eq!(sanitize_model("CLI 默认模型").unwrap(), None);
        assert_eq!(
            sanitize_model("  gemini-4-neon-high ").unwrap().as_deref(),
            Some("gemini-4-neon-high")
        );
        for bad in ["--evil", "bad model", "bad\nline"] {
            assert!(sanitize_model(bad).is_err(), "should reject {bad}");
        }
    }

    #[test]
    fn scrubs_foreign_api_env_vars_per_provider() {
        let keys = [
            "DEEPSEEK_API_KEY",
            "MY_AI_BASE_URL",
            "OPENAI_API_KEY",
            "XAI_API_KEY",
            "GEMINI_API_KEY",
            "OPENCODE_API_KEY",
            "SSLKEYLOGFILE",
            "PATH",
        ]
        .into_iter()
        .map(OsString::from)
        .collect::<Vec<_>>();

        let removed_codex: Vec<String> = foreign_env_keys("codex", keys.clone())
            .into_iter()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        assert!(removed_codex.contains(&"DEEPSEEK_API_KEY".into()));
        assert!(removed_codex.contains(&"MY_AI_BASE_URL".into()));
        assert!(removed_codex.contains(&"XAI_API_KEY".into()));
        assert!(removed_codex.contains(&"SSLKEYLOGFILE".into()));
        assert!(!removed_codex.contains(&"OPENAI_API_KEY".into()));
        assert!(!removed_codex.contains(&"PATH".into()));

        let removed_grok: Vec<String> = foreign_env_keys("grok", keys)
            .into_iter()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        assert!(removed_grok.contains(&"OPENAI_API_KEY".into()));
        assert!(!removed_grok.contains(&"XAI_API_KEY".into()));
    }

    #[test]
    fn parses_cli_model_lists() {
        let agy_raw = "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)\n";
        assert_eq!(
            parse_agy_models(agy_raw),
            vec!["gemini-4-neon-high", "claude-sonnet-5-5-high"]
        );

        let grok_raw = "You are logged in with grok.com.\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.7-build-fast\n  - grok-4.6\n";
        assert_eq!(
            parse_grok_models(grok_raw),
            vec!["grok-4.7", "grok-4.7-build-fast", "grok-4.6"]
        );

        let oc_raw = "openai/gpt-5\nanthropic/claude-sonnet-4\n";
        assert_eq!(
            parse_opencode_models(oc_raw),
            vec!["openai/gpt-5", "anthropic/claude-sonnet-4"]
        );
    }

    #[test]
    fn parses_codex_models_cache_by_visibility_and_priority() {
        let bom_raw = "\u{feff}{\"models\":[
            {\"slug\":\"gpt-5-low\",\"visibility\":\"list\",\"priority\":10},
            {\"slug\":\"internal-hidden\",\"visibility\":\"hide\",\"priority\":0},
            {\"slug\":\"gpt-5-top\",\"visibility\":\"LIST\",\"priority\":1},
            {\"slug\":\"--bad-flag\",\"visibility\":\"list\",\"priority\":0},
            {\"slug\":\"gpt-5-top\",\"visibility\":\"list\",\"priority\":2},
            {\"slug\":\"gpt-5-default\"}
        ]}";
        assert_eq!(
            parse_codex_models_cache(bom_raw).unwrap(),
            vec!["gpt-5-top", "gpt-5-low", "gpt-5-default"]
        );
        assert!(parse_codex_models_cache("{\"models\":[]}")
            .unwrap()
            .is_empty());
        assert!(parse_codex_models_cache("{invalid").is_err());
    }

    #[test]
    fn cli_pipe_round_trip() {
        const MARK: &str = "MOONSTONE_PIPE_TEST";
        if std::env::var_os(MARK).is_some() {
            let body = std::io::read_to_string(std::io::stdin()).unwrap();
            assert_eq!(body, "中文 & | $(example)");
            println!("pipe-ok");
            return;
        }
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.env(MARK, "1")
            .args(["cli_pipe_round_trip", "--nocapture"]);
        let raw = super::super::exchange(
            cmd,
            "pipe-test".into(),
            "中文 & | $(example)".into(),
            "spawn",
            "run",
        )
        .unwrap();
        assert!(String::from_utf8_lossy(&raw).contains("pipe-ok"));
    }

    #[test]
    fn streams_and_returns_only_model_text_with_usage_and_reasoning() {
        assert_eq!(
            parse_direct_result("codex", b" ok\n", 15).unwrap().content,
            "ok"
        );
        assert_eq!(
            parse_direct_result("grok", b" ok\n", 20).unwrap().content,
            "ok"
        );
        assert_eq!(
            stream_line_delta(
                "antigravity",
                r#"{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"hi"}}"#
            ),
            (Some("hi".into()), None)
        );
        let agy_res = parse_direct_result(
            "antigravity",
            br#"{"event":"result","result":{"status":"SUCCESS","response":"ok","usage":{"input_tokens":12,"output_tokens":3,"total_tokens":15}}}"#,
            30,
        )
        .unwrap();
        assert_eq!(agy_res.content, "ok");
        assert_eq!(
            agy_res.usage.as_ref().and_then(|u| u.total_tokens),
            Some(15)
        );

        let oc_res = parse_direct_result(
            "opencode",
            br#"{"type":"tool_use","part":{"text":"ignore"}}
{"type":"reasoning","part":{"text":"step1"}}
{"type":"text","part":{"text":"ok"}}"#,
            40,
        )
        .unwrap();
        assert_eq!(oc_res.content, "ok");
        assert_eq!(oc_res.reasoning.as_deref(), Some("step1"));
        assert!(parse_direct_result(
            "antigravity",
            br#"{"event":"result","status":"ERROR","response":"ignore"}"#,
            10
        )
        .is_err());
    }

    #[test]
    fn detects_agy_denied_actions_and_grok_streaming_json_outcomes() {
        // 1) agy denied_actions with empty response triggers HeadlessBlocked
        let agy_blocked = br#"{"event":"init","init":{"cwd":"C:\\Dev\\demo"}}
{"event":"result","result":{"status":"SUCCESS","response":"","denied_actions":[{"action":"command","display_name":"Bash"}]}}"#;
        match parse_direct_outcome("antigravity", agy_blocked, b"", 25).unwrap() {
            DirectParseOutcome::HeadlessBlocked { blocked_tools } => {
                assert_eq!(blocked_tools, vec!["Bash"]);
            }
            DirectParseOutcome::Completed(_) => panic!("expected HeadlessBlocked"),
        }

        // 2) agy fallback to streamed agent_response text when result.response is empty
        let agy_stream_fallback = r#"{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"最终结论"}}
{"event":"result","result":{"status":"SUCCESS","response":""}}"#
            .as_bytes();
        match parse_direct_outcome("antigravity", agy_stream_fallback, b"", 25).unwrap() {
            DirectParseOutcome::Completed(comp) => assert_eq!(comp.result.content, "最终结论"),
            DirectParseOutcome::HeadlessBlocked { .. } => panic!("expected Completed"),
        }

        // 2b) agy print_timeout with empty response + soft-denied ReadFile must NOT misclassify as HeadlessBlocked
        let agy_timeout_with_denied = br#"{"event":"init","init":{"cwd":"C:\\Dev\\demo"}}
{"event":"result","result":{"status":"SUCCESS","response":"","finished_reason":"print_timeout","denied_actions":[{"action":"read_file","display_name":"ReadFile"}]}}"#;
        let timeout_err =
            parse_direct_outcome("antigravity", agy_timeout_with_denied, b"", 390_000)
                .expect_err("print_timeout with empty response must return timeout Err");
        assert!(timeout_err.contains("执行超时"));

        // 2c) agy print_timeout with partial streamed response keeps the partial text + timeout note
        let agy_timeout_partial = r#"{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"已完成前两项审查"}}
{"event":"result","result":{"status":"SUCCESS","response":"","finished_reason":"print_timeout","denied_actions":[{"action":"read_file","display_name":"ReadFile"}]}}"#
            .as_bytes();
        match parse_direct_outcome("antigravity", agy_timeout_partial, b"", 390_000).unwrap() {
            DirectParseOutcome::Completed(comp) => {
                assert!(comp.result.content.contains("已完成前两项审查"));
                assert!(comp.result.content.contains("达到时限"));
            }
            DirectParseOutcome::HeadlessBlocked { .. } => {
                panic!("partial response on print_timeout should complete")
            }
        }

        // 3) grok streaming-json normal completion with thought + text + usage
        assert_eq!(
            stream_line_delta("grok", r#"{"type":"thought","data":"先思考"}"#),
            (None, Some("先思考".into()))
        );
        assert_eq!(
            stream_line_delta("grok", r#"{"type":"text","data":"结论"}"#),
            (Some("结论".into()), None)
        );
        let grok_ok = r#"{"type":"thought","data":"核对中"}
{"type":"text","data":"独立判断："}
{"type":"text","data":"可行。"}
{"type":"end","stopReason":"end_turn","usage":{"input_tokens":100,"output_tokens":20,"total_tokens":120}}"#
            .as_bytes();
        match parse_direct_outcome("grok", grok_ok, b"", 40).unwrap() {
            DirectParseOutcome::Completed(comp) => {
                assert_eq!(comp.result.content, "独立判断：可行。");
                assert_eq!(comp.result.reasoning.as_deref(), Some("核对中"));
                assert_eq!(
                    comp.result.usage.as_ref().and_then(|u| u.total_tokens),
                    Some(120)
                );
            }
            DirectParseOutcome::HeadlessBlocked { .. } => panic!("expected Completed"),
        }

        // 4) grok cancelled on headless permission required does NOT return aborted preamble
        let grok_cancelled = r#"{"type":"text","data":"我先核对本地知识库，再给独立判断。"}
{"type":"tool_call","toolCallId":"c1","toolName":"use_tool","rawInput":{"tool_name":"rag-mcp__get_index_stats"}}
{"type":"tool_call_update","toolCallId":"c1","status":"failed"}
{"type":"end","stopReason":"cancelled"}"#
            .as_bytes();
        let grok_stderr =
            b"permission required: rag-mcp__get_index_stats was not run, as a headless run cannot ask for approval\n";
        match parse_direct_outcome("grok", grok_cancelled, grok_stderr, 50).unwrap() {
            DirectParseOutcome::HeadlessBlocked { blocked_tools } => {
                assert_eq!(blocked_tools, vec!["rag-mcp__get_index_stats"]);
            }
            DirectParseOutcome::Completed(_) => panic!("expected HeadlessBlocked"),
        }
    }

    #[test]
    fn finds_opencode_windows_npm_layouts() {
        let root = std::env::temp_dir().join(format!(
            "moonstone_opencode_npm_test_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);

        let touch = |sub: &str, rel: &str| {
            let p = root.join(sub).join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, b"").unwrap();
            p
        };

        // 0. Missing or empty node_modules returns None.
        assert_eq!(
            find_opencode_windows_npm(&root.join("missing"), "x64"),
            None
        );
        let empty = root.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        assert_eq!(find_opencode_windows_npm(&empty, "x64"), None);

        // 1. @opencode/cli/bin/opencode.exe is preferred over nested platform package when both exist.
        let c1 = root.join("case1");
        let _nested1 = touch(
            "case1",
            "@opencode/cli/node_modules/@opencode/cli-windows-x64/bin/opencode.exe",
        );
        let cli_bin = touch("case1", "@opencode/cli/bin/opencode.exe");
        assert_eq!(find_opencode_windows_npm(&c1, "x64"), Some(cli_bin));

        // 2. Nested @opencode/cli/node_modules/@opencode/cli-windows-x64/bin/opencode.exe is found when bin/opencode.exe is absent.
        let c2 = root.join("case2");
        let nested_x64 = touch(
            "case2",
            "@opencode/cli/node_modules/@opencode/cli-windows-x64/bin/opencode.exe",
        );
        assert_eq!(find_opencode_windows_npm(&c2, "x64"), Some(nested_x64));

        // 3. Hoisted @opencode/cli-windows-x64-baseline/bin/opencode.exe is found.
        let c3 = root.join("case3");
        let baseline_exe = touch(
            "case3",
            "@opencode/cli-windows-x64-baseline/bin/opencode.exe",
        );
        assert_eq!(find_opencode_windows_npm(&c3, "x64"), Some(baseline_exe));

        // 4. Legacy v1 opencode-ai/node_modules/opencode-windows-x64/bin/opencode.exe is still found.
        let c4 = root.join("case4");
        let v1_exe = touch(
            "case4",
            "opencode-ai/node_modules/opencode-windows-x64/bin/opencode.exe",
        );
        assert_eq!(find_opencode_windows_npm(&c4, "x64"), Some(v1_exe));

        // 5. arm64 falls back to @opencode/cli-windows-x64/bin/opencode.exe when no arm64 package is present.
        let c5 = root.join("case5");
        let hoisted_x64 = touch("case5", "@opencode/cli-windows-x64/bin/opencode.exe");
        assert_eq!(find_opencode_windows_npm(&c5, "arm64"), Some(hoisted_x64));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_codex_json_and_opencode_step_finish_and_writes_ledger() {
        // 1) codex --json stream & turn.completed with cached_input_tokens and reasoning_output_tokens
        assert_eq!(
            stream_line_delta(
                "codex",
                r#"{"type":"item.completed","item":{"id":"i1","type":"reasoning","text":"思考中"}}"#
            ),
            (None, Some("思考中".into()))
        );
        assert_eq!(
            stream_line_delta(
                "codex",
                r#"{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"最终答案"}}"#
            ),
            (Some("最终答案".into()), None)
        );
        let codex_jsonl = r#"{"type":"thread.started","thread_id":"t1","model":"gpt-5-codex"}
{"type":"item.completed","item":{"id":"i1","type":"reasoning","text":"思考过程"}}
{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"已完成分析"}}
{"type":"turn.completed","usage":{"input_tokens":2000,"cached_input_tokens":1400,"output_tokens":300,"reasoning_output_tokens":120}}"#
            .as_bytes();
        let codex_comp = match parse_direct_outcome("codex", codex_jsonl, b"", 100).unwrap() {
            DirectParseOutcome::Completed(c) => c,
            _ => panic!("expected Completed"),
        };
        assert_eq!(codex_comp.result.content, "已完成分析");
        assert_eq!(codex_comp.result.reasoning.as_deref(), Some("思考过程"));
        assert_eq!(codex_comp.observed_model.as_deref(), Some("gpt-5-codex"));
        assert_eq!(
            codex_comp.ledger_usage,
            Some(NormalizedUsage {
                input_tokens: Some(600),
                cached_input_tokens: Some(1400),
                cache_write_tokens: None,
                output_tokens: Some(300),
                reasoning_tokens: Some(120),
                total_tokens_provider: None,
            })
        );

        // codex --json without usage still writes requests: 1 with null tokens
        let codex_no_usage = br#"{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"ok"}}
{"type":"turn.completed"}"#;
        let codex_no_usage_comp =
            match parse_direct_outcome("codex", codex_no_usage, b"", 50).unwrap() {
                DirectParseOutcome::Completed(c) => c,
                _ => panic!("expected Completed"),
            };
        assert_eq!(codex_no_usage_comp.ledger_usage, None);

        let ledger_dir = std::env::temp_dir().join(format!(
            "moonstone_direct_ledger_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&ledger_dir);
        record_direct_completion(
            Some(&ledger_dir),
            "codex",
            "req_codex_1",
            None,
            &codex_no_usage_comp,
        );

        // 2) opencode step_finish tokens + modelID
        let oc_jsonl = r#"{"type":"step_start","part":{"type":"step-start","modelID":"anthropic/claude-sonnet-4"}}
{"type":"text","part":{"text":"第一段"}}
{"type":"step_finish","part":{"type":"step-finish","modelID":"anthropic/claude-sonnet-4","tokens":{"input":1000,"output":200,"reasoning":50,"cache":{"read":800,"write":100},"total":2150}}}"#
            .as_bytes();
        let oc_comp = match parse_direct_outcome("opencode", oc_jsonl, b"", 80).unwrap() {
            DirectParseOutcome::Completed(c) => c,
            _ => panic!("expected Completed"),
        };
        assert_eq!(oc_comp.result.content, "第一段");
        assert_eq!(
            oc_comp.observed_model.as_deref(),
            Some("anthropic/claude-sonnet-4")
        );
        assert_eq!(
            oc_comp.ledger_usage,
            Some(NormalizedUsage {
                input_tokens: Some(1000),
                cached_input_tokens: Some(800),
                cache_write_tokens: Some(100),
                output_tokens: Some(250),
                reasoning_tokens: Some(50),
                total_tokens_provider: Some(2150),
            })
        );
        record_direct_completion(Some(&ledger_dir), "opencode", "req_oc_1", None, &oc_comp);

        // 3) antigravity / grok extended usage + "CLI 默认模型" -> "unknown"
        let agy_jsonl = br#"{"event":"init","init":{"model":"gemini-4-neon-high"}}
{"event":"result","result":{"status":"SUCCESS","response":"done","usage":{"prompt_tokens":900,"completion_tokens":150,"total_tokens":1050,"prompt_tokens_details":{"cached_tokens":400},"completion_tokens_details":{"reasoning_tokens":60}}}}"#;
        let agy_comp = match parse_direct_outcome("antigravity", agy_jsonl, b"", 35).unwrap() {
            DirectParseOutcome::Completed(c) => c,
            _ => panic!("expected Completed"),
        };
        assert_eq!(
            agy_comp.observed_model.as_deref(),
            Some("gemini-4-neon-high")
        );
        assert_eq!(
            agy_comp.ledger_usage.as_ref().and_then(|u| u.input_tokens),
            Some(500)
        );
        assert_eq!(
            agy_comp
                .ledger_usage
                .as_ref()
                .and_then(|u| u.cached_input_tokens),
            Some(400)
        );
        assert_eq!(
            agy_comp
                .ledger_usage
                .as_ref()
                .and_then(|u| u.reasoning_tokens),
            Some(60)
        );
        assert_eq!(
            resolve_direct_ledger_model(None, Some("CLI 默认模型")),
            "unknown"
        );

        let ledger_raw =
            std::fs::read_to_string(ledger_dir.join(usage_ledger::LEDGER_FILE_NAME)).unwrap();
        let records: Vec<LedgerRecord> = ledger_raw
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].event_id, "direct:codex:req_codex_1");
        assert_eq!(records[0].channel, "subscription");
        assert_eq!(records[0].model, "unknown");
        assert_eq!(records[0].requests, 1);
        assert_eq!(records[0].input_tokens, None);
        assert_eq!(records[1].event_id, "direct:opencode:req_oc_1");
        assert_eq!(records[1].model, "anthropic/claude-sonnet-4");
        assert_eq!(records[1].cached_input_tokens, Some(800));
        assert_eq!(records[1].cache_write_tokens, Some(100));
        let _ = std::fs::remove_dir_all(&ledger_dir);
    }

    #[test]
    fn codex_transient_error_recovers_and_fatal_turn_failed_rejects() {
        // 1) Transient reconnect error followed by valid agent_message + turn.completed should succeed
        let recovered_jsonl = r#"{"type":"error","message":"Reconnecting... 1/5"}
{"type":"item.completed","item":{"type":"agent_message","text":"修复已完成并验证通过"}}
{"type":"turn.completed","usage":{"input_tokens":120,"output_tokens":45}}"#
            .as_bytes();
        let comp = match parse_direct_outcome("codex", recovered_jsonl, b"", 50).unwrap() {
            DirectParseOutcome::Completed(c) => c,
            _ => panic!("expected Completed after transient Codex reconnect error"),
        };
        assert_eq!(comp.result.content, "修复已完成并验证通过");
        assert_eq!(
            comp.ledger_usage.as_ref().and_then(|u| u.output_tokens),
            Some(45)
        );

        // 2) Fatal turn.failed must still fail even if partial agent_message existed
        let failed_jsonl = r#"{"type":"item.completed","item":{"type":"agent_message","text":"部分输出"}}
{"type":"turn.failed","error":{"message":"rate limit exceeded"}}"#
            .as_bytes();
        let err = parse_direct_outcome("codex", failed_jsonl, b"", 50)
            .err()
            .expect("turn.failed should return Err");
        assert!(err.contains("rate limit exceeded"), "got: {err}");

        // 3) Error with no agent_message still fails and redacts secrets
        let secret_err_jsonl = br#"{"type":"error","message":"invalid key sk-testsecret123456"}"#;
        let err = parse_direct_outcome("codex", secret_err_jsonl, b"", 50)
            .err()
            .expect("error without agent_message should fail");
        assert!(!err.contains("sk-testsecret123456"), "secret leaked: {err}");
        assert!(err.contains("Codex CLI 返回错误"), "got: {err}");
    }
}
