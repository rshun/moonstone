use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};

const MAX_SCAN_DEPTH: usize = 6;
const MAX_SCANNED_ENTRIES: usize = 4000;
const MAX_TEXT_BYTES: u64 = 128 * 1024;
const MAX_IMAGE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_GIT_CONTEXT_CHARS: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitContextFileItem {
    pub rel_path: String,
    pub content: String,
    pub char_count: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitContextSnapshot {
    pub kind: String,
    pub branch: String,
    pub files: Vec<GitContextFileItem>,
    pub raw_summary: String,
    pub total_chars: usize,
    pub filtered_sensitive_count: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileEntry {
    pub rel_path: String,
    pub size: u64,
    pub is_image: bool,
    pub is_text: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileContent {
    pub rel_path: String,
    pub name: String,
    pub size: u64,
    pub mime: String,
    pub is_image: bool,
    pub text_content: Option<String>,
    pub data_base64: Option<String>,
}

fn is_ignored_dir(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | ".next"
            | ".nuxt"
            | ".vite"
            | ".venv"
            | "venv"
            | "__pycache__"
            | ".idea"
            | ".vscode"
            | ".cargo"
            | "vendor"
            | "out"
            | ".cache"
    )
}

pub(crate) fn is_sensitive_rel_path(rel: &Path) -> bool {
    for comp in rel.components() {
        let s = comp.as_os_str().to_string_lossy().to_ascii_lowercase();
        if s == ".git" {
            return true;
        }
    }
    let Some(file_name) = rel
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
    else {
        return true;
    };
    if matches!(
        file_name.as_str(),
        ".env.example" | ".env.sample" | ".env.template"
    ) {
        return false;
    }
    if file_name == ".env"
        || file_name.starts_with(".env.")
        || file_name.ends_with(".env")
        || matches!(
            file_name.as_str(),
            "id_rsa"
                | "id_ed25519"
                | "id_dsa"
                | "id_ecdsa"
                | ".npmrc"
                | ".pypirc"
                | ".netrc"
                | ".htpasswd"
                | "secrets.json"
                | "secrets.yaml"
                | "secrets.yml"
                | "credentials.json"
        )
    {
        return true;
    }
    if let Some(ext) = rel
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
    {
        if matches!(
            ext.as_str(),
            "pem" | "key" | "p12" | "pfx" | "jks" | "keystore" | "kdbx"
        ) {
            return true;
        }
    }
    false
}

fn image_mime_for_path(path: &Path) -> Option<&'static str> {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())?;
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn is_supported_text_path(path: &Path) -> bool {
    let Some(file_name) = path
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
    else {
        return false;
    };
    if matches!(
        file_name.as_str(),
        "dockerfile" | "makefile" | ".gitignore" | ".editorconfig"
    ) || file_name.starts_with(".env.")
    {
        return true;
    }
    let Some(ext) = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
    else {
        return false;
    };
    matches!(
        ext.as_str(),
        "txt"
            | "md"
            | "markdown"
            | "log"
            | "json"
            | "jsonl"
            | "yaml"
            | "yml"
            | "toml"
            | "ini"
            | "cfg"
            | "conf"
            | "csv"
            | "tsv"
            | "xml"
            | "html"
            | "htm"
            | "css"
            | "scss"
            | "less"
            | "svg"
            | "js"
            | "jsx"
            | "mjs"
            | "cjs"
            | "ts"
            | "tsx"
            | "mts"
            | "cts"
            | "vue"
            | "svelte"
            | "rs"
            | "py"
            | "go"
            | "java"
            | "kt"
            | "swift"
            | "c"
            | "h"
            | "cpp"
            | "hpp"
            | "cc"
            | "cs"
            | "rb"
            | "php"
            | "sh"
            | "bash"
            | "zsh"
            | "ps1"
            | "bat"
            | "cmd"
            | "sql"
            | "graphql"
    )
}

fn normalize_rel_path(rel: &Path) -> String {
    rel.components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn match_rank(rel_path: &str, query_lower: &str) -> Option<u8> {
    if query_lower.is_empty() {
        return Some(3);
    }
    let rel_lower = rel_path.to_ascii_lowercase();
    let file_lower = rel_lower.rsplit('/').next().unwrap_or(&rel_lower);
    if file_lower == query_lower {
        Some(0)
    } else if file_lower.starts_with(query_lower) {
        Some(1)
    } else if file_lower.contains(query_lower) {
        Some(2)
    } else if rel_lower.contains(query_lower) {
        Some(3)
    } else {
        None
    }
}

#[tauri::command]
pub fn list_project_files(
    work_dir: String,
    query: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<ProjectFileEntry>, String> {
    let trimmed_dir = work_dir.trim();
    if trimmed_dir.is_empty() {
        return Err(native_text!("No linked project folder", "项目未绑定工作目录").into());
    }
    let root = PathBuf::from(trimmed_dir)
        .canonicalize()
        .map_err(|e| native_format!("Invalid project folder: {e}", "项目工作目录无效: {e}"))?;
    if !root.is_dir() {
        return Err(native_text!("Project path is not a directory", "项目工作目录不是有效文件夹").into());
    }

    let query_lower = query.unwrap_or_default().trim().to_ascii_lowercase();
    let cap = limit.unwrap_or(40).clamp(1, 200);

    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
    let mut visited_dirs: HashSet<PathBuf> = HashSet::new();
    queue.push_back((root.clone(), 0));
    visited_dirs.insert(root.clone());

    let mut scanned = 0usize;
    let mut matches: Vec<(u8, ProjectFileEntry)> = Vec::new();

    while let Some((dir, depth)) = queue.pop_front() {
        if scanned >= MAX_SCANNED_ENTRIES {
            break;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            if scanned >= MAX_SCANNED_ENTRIES {
                break;
            }
            scanned += 1;

            let file_name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            let Ok(canon) = path.canonicalize() else {
                continue;
            };
            if !canon.starts_with(&root) {
                continue;
            }
            let Ok(meta) = std::fs::metadata(&canon) else {
                continue;
            };

            if meta.is_dir() {
                if depth < MAX_SCAN_DEPTH
                    && !is_ignored_dir(&file_name)
                    && visited_dirs.insert(canon.clone())
                {
                    queue.push_back((canon, depth + 1));
                }
                continue;
            }
            if !meta.is_file() {
                continue;
            }

            let Ok(rel) = canon.strip_prefix(&root) else {
                continue;
            };
            if is_sensitive_rel_path(rel) {
                continue;
            }

            let is_image = image_mime_for_path(rel).is_some();
            let is_text = !is_image && is_supported_text_path(rel);
            if !is_image && !is_text {
                continue;
            }

            let rel_str = normalize_rel_path(rel);
            let Some(rank) = match_rank(&rel_str, &query_lower) else {
                continue;
            };
            matches.push((
                rank,
                ProjectFileEntry {
                    rel_path: rel_str,
                    size: meta.len(),
                    is_image,
                    is_text,
                },
            ));
        }
    }

    matches.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.rel_path.len().cmp(&b.1.rel_path.len()))
            .then_with(|| a.1.rel_path.cmp(&b.1.rel_path))
    });
    Ok(matches.into_iter().take(cap).map(|(_, e)| e).collect())
}

#[tauri::command]
pub fn read_project_file(work_dir: String, rel_path: String) -> Result<ProjectFileContent, String> {
    let trimmed_dir = work_dir.trim();
    if trimmed_dir.is_empty() {
        return Err(native_text!("No linked project folder", "项目未绑定工作目录").into());
    }
    let rel_trimmed = rel_path.trim();
    if rel_trimmed.is_empty() {
        return Err(native_text!("File path cannot be empty", "文件路径不能为空").into());
    }
    let rel_input = Path::new(rel_trimmed);
    if rel_input.is_absolute() {
        return Err(native_text!("Use a relative path inside the project folder", "仅支持读取项目工作目录内的相对路径").into());
    }

    let root = PathBuf::from(trimmed_dir)
        .canonicalize()
        .map_err(|e| native_format!("Invalid project folder: {e}", "项目工作目录无效: {e}"))?;
    let target = root
        .join(rel_input)
        .canonicalize()
        .map_err(|_| "moonstone:projectFileMissing".to_owned())?;
    if !target.starts_with(&root) {
        return Err(native_text!("Path outside the project folder", "目标路径超出当前项目工作目录范围").into());
    }
    let meta = std::fs::metadata(&target).map_err(|_| native_text!("Could not read file metadata", "无法读取文件信息"))?;
    if !meta.is_file() {
        return Err(native_text!("Not a regular file", "目标不是普通文件").into());
    }

    let rel = target
        .strip_prefix(&root)
        .map_err(|_| native_text!("Path outside the project folder", "目标路径超出当前项目工作目录范围"))?;
    if is_sensitive_rel_path(rel) {
        return Err(native_text!("Access to credentials and protected files is blocked", "出于安全保护，默认禁止读取敏感凭据文件").into());
    }

    let rel_norm = normalize_rel_path(rel);
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| rel_norm.clone());
    let size = meta.len();

    if let Some(mime) = image_mime_for_path(rel) {
        if size > MAX_IMAGE_BYTES {
            return Err(native_format!("Image {rel_norm} exceeds 4 MB", "图片 {rel_norm} 超过 4MB 上限"));
        }
        let bytes = std::fs::read(&target).map_err(|e| native_format!("Cannot read image: {e}", "读取图片失败: {e}"))?;
        return Ok(ProjectFileContent {
            rel_path: rel_norm,
            name,
            size,
            mime: mime.to_owned(),
            is_image: true,
            text_content: None,
            data_base64: Some(encode_base64(&bytes)),
        });
    }

    if !is_supported_text_path(rel) {
        return Err(native_format!("Unsupported binary file: {rel_norm}", "暂不支持直接读取该二进制文件类型：{rel_norm}"));
    }
    if size > MAX_TEXT_BYTES {
        return Err(native_format!("File {rel_norm} exceeds 128 KB", "文件 {rel_norm} 超过 128KB 读取上限"));
    }
    let bytes = std::fs::read(&target).map_err(|e| native_format!("Cannot read file: {e}", "读取文件失败: {e}"))?;
    if bytes.contains(&0) {
        return Err(native_format!(
            "File {rel_norm} contains binary null bytes and cannot be read as text", "文件 {rel_norm} 包含二进制空字节，暂不支持作为文本读取"
        ));
    }
    let text = match String::from_utf8(bytes) {
        Ok(s) => s,
        Err(e) => String::from_utf8_lossy(&e.into_bytes()).into_owned(),
    };

    Ok(ProjectFileContent {
        rel_path: rel_norm,
        name,
        size,
        mime: "text/plain".to_owned(),
        is_image: false,
        text_content: Some(text),
        data_base64: None,
    })
}

fn unquote_git_path(raw: &str) -> String {
    let t = raw.trim();
    if t.len() >= 2 && t.starts_with('"') && t.ends_with('"') {
        t[1..t.len() - 1].replace("\\\"", "\"").replace("\\\\", "\\")
    } else {
        t.to_owned()
    }
}

fn parse_diff_git_header_path(header_line: &str) -> Option<String> {
    let rest = header_line.strip_prefix("diff --git ")?;
    if let Some(idx) = rest.rfind(" b/") {
        return Some(unquote_git_path(&rest[idx + 3..]));
    }
    rest.split_whitespace()
        .last()
        .map(|s| s.trim_start_matches("b/"))
        .map(unquote_git_path)
}

fn truncate_git_text(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    let truncated: String = text.chars().take(max_chars).collect();
    native_format!("{truncated}\n… (content truncated)", "{truncated}\n…（内容过长已截断）")
}

pub(crate) fn parse_git_diff_sections(raw_diff: &str) -> (Vec<GitContextFileItem>, usize) {
    let normalized = raw_diff.replace("\r\n", "\n");
    let mut sections: Vec<(String, String)> = Vec::new();
    let mut current_path: Option<String> = None;
    let mut current_buf = String::new();

    for line in normalized.lines() {
        if line.starts_with("diff --git ") {
            if let Some(path) = current_path.take() {
                sections.push((path, std::mem::take(&mut current_buf)));
            }
            current_path = parse_diff_git_header_path(line);
        }
        if current_path.is_some() {
            current_buf.push_str(line);
            current_buf.push('\n');
        }
    }
    if let Some(path) = current_path {
        sections.push((path, current_buf));
    }

    let mut files = Vec::new();
    let mut filtered_sensitive = 0usize;
    let mut budget = MAX_GIT_CONTEXT_CHARS;

    for (rel, body) in sections {
        let clean_rel = rel.trim().replace('\\', "/");
        if clean_rel.is_empty() || is_sensitive_rel_path(Path::new(&clean_rel)) {
            filtered_sensitive += 1;
            continue;
        }
        if budget == 0 {
            break;
        }
        let clipped = truncate_git_text(body.trim_end(), budget);
        let chars = clipped.chars().count();
        budget = budget.saturating_sub(chars);
        files.push(GitContextFileItem {
            rel_path: clean_rel,
            content: clipped,
            char_count: chars,
        });
    }

    (files, filtered_sensitive)
}

pub(crate) fn parse_git_status_lines(raw_status: &str) -> (Vec<GitContextFileItem>, usize) {
    let normalized = raw_status.replace("\r\n", "\n");
    let mut files = Vec::new();
    let mut filtered_sensitive = 0usize;

    for line in normalized.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let path_part = if line.len() > 3 { &line[3..] } else { line.trim() };
        let rel_raw = path_part
            .split(" -> ")
            .last()
            .unwrap_or(path_part)
            .trim();
        let clean_rel = unquote_git_path(rel_raw).replace('\\', "/");
        if clean_rel.is_empty() || is_sensitive_rel_path(Path::new(&clean_rel)) {
            filtered_sensitive += 1;
            continue;
        }
        let line_clean = line.trim_end().to_owned();
        let char_count = line_clean.chars().count();
        files.push(GitContextFileItem {
            rel_path: clean_rel,
            content: line_clean,
            char_count,
        });
    }

    (files, filtered_sensitive)
}

fn run_readonly_git(root: &Path, args: &[&str]) -> Result<String, String> {
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("git");
        c.creation_flags(0x08000000);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = std::process::Command::new("git");

    let output = cmd
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .output()
        .map_err(|e| native_format!("Cannot run git. Check Git installation: {e}", "无法执行 git 命令（请确认已安装 Git）: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(if stderr.is_empty() {
            native_text!("Invalid Git repository or branch unavailable", "当前目录不是有效 Git 仓库或无法读取 Git 状态").to_owned()
        } else {
            native_format!("Read-only Git command failed: {stderr}", "Git 只读命令执行失败: {stderr}")
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[tauri::command]
pub fn get_git_branch(work_dir: String) -> Result<Option<String>, String> {
    let trimmed_dir = work_dir.trim();
    if trimmed_dir.is_empty() {
        return Ok(None);
    }
    let Ok(root) = PathBuf::from(trimmed_dir).canonicalize() else {
        return Ok(None);
    };
    if !root.is_dir() {
        return Ok(None);
    }
    let Ok(inside) = run_readonly_git(&root, &["rev-parse", "--is-inside-work-tree"]) else {
        return Ok(None);
    };
    if !inside.trim().eq_ignore_ascii_case("true") {
        return Ok(None);
    }
    if let Ok(sym) = run_readonly_git(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"]) {
        let clean = sym.trim();
        if !clean.is_empty() {
            return Ok(Some(clean.to_owned()));
        }
    }
    if let Ok(sha) = run_readonly_git(&root, &["rev-parse", "--short", "HEAD"]) {
        let clean = sha.trim();
        if !clean.is_empty() {
            return Ok(Some(format!("HEAD@{clean}")));
        }
    }
    Ok(None)
}

pub(crate) fn summarize_readonly_git_head(work_dir: &Path) -> Option<String> {
    if !work_dir.is_dir() {
        return None;
    }
    let inside = run_readonly_git(work_dir, &["rev-parse", "--is-inside-work-tree"]).ok()?;
    if !inside.trim().eq_ignore_ascii_case("true") {
        return None;
    }
    let branch = run_readonly_git(work_dir, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            run_readonly_git(work_dir, &["rev-parse", "--short", "HEAD"])
                .ok()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .map(|sha| format!("HEAD@{sha}"))
        })?;
    let status_summary = match run_readonly_git(work_dir, &["status", "--porcelain=v1", "-uall"]) {
        Ok(raw) => {
            let (items, _) = parse_git_status_lines(&raw);
            if items.is_empty() {
                native_text!("Clean working tree", "工作区干净（无未提交改动）").to_owned()
            } else {
                let preview: Vec<&str> = items.iter().take(40).map(|i| i.content.as_str()).collect();
                if items.len() > 40 {
                    native_format!(
                        "{} changes (first 40: {} …)", "共 {} 项变更（前 40 项：{} …）",
                        items.len(),
                        preview.join("; ")
                    )
                } else {
                    native_format!("{} changes ({})", "共 {} 项变更（{}）", items.len(), preview.join("; "))
                }
            }
        }
        Err(_) => native_text!("Status unavailable", "状态未采集").to_owned(),
    };
    Some(native_format!(
        "Host-provided read-only Git summary. Never run git or read .git/. Current branch = {branch}. {status_summary}.\n", "宿主已预采集只读 Git 摘要（请勿再调用终端 git 命令或读取 .git 目录）：当前分支 = {branch}；{status_summary}。\n"
    ))
}

#[tauri::command]
pub fn get_readonly_git_head_summary(work_dir: String) -> Option<String> {
    let trimmed = work_dir.trim();
    if trimmed.is_empty() {
        return None;
    }
    let root = PathBuf::from(trimmed).canonicalize().ok()?;
    if !root.is_dir() {
        return None;
    }
    summarize_readonly_git_head(&root)
}

#[tauri::command]
pub fn get_git_context(
    work_dir: String,
    kind: String,
    log_limit: Option<usize>,
) -> Result<GitContextSnapshot, String> {
    let trimmed_dir = work_dir.trim();
    if trimmed_dir.is_empty() {
        return Err(native_text!("Link a project folder to read Git context", "项目未绑定工作目录，无法读取 Git 上下文").into());
    }
    let root = PathBuf::from(trimmed_dir)
        .canonicalize()
        .map_err(|e| native_format!("Invalid project folder: {e}", "项目工作目录无效: {e}"))?;
    if !root.is_dir() {
        return Err(native_text!("Project path is not a directory", "项目工作目录不是有效文件夹").into());
    }

    let kind_clean = kind.trim();
    if !matches!(kind_clean, "status" | "diff" | "diff_staged" | "log") {
        return Err(native_text!("Unsupported read-only Git context type", "不支持的 Git 只读上下文类型").into());
    }

    let branch = run_readonly_git(&root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_owned())
        .unwrap_or_else(|_| "HEAD".to_owned());

    match kind_clean {
        "status" => {
            let raw = run_readonly_git(&root, &["status", "--short", "--untracked-files=all"])?;
            let (files, filtered_sensitive_count) = parse_git_status_lines(&raw);
            let raw_summary = truncate_git_text(
                &files
                    .iter()
                    .map(|f| f.content.as_str())
                    .collect::<Vec<_>>()
                    .join("\n"),
                MAX_GIT_CONTEXT_CHARS,
            );
            let total_chars = raw_summary.chars().count();
            Ok(GitContextSnapshot {
                kind: kind_clean.to_owned(),
                branch,
                files,
                raw_summary,
                total_chars,
                filtered_sensitive_count,
            })
        }
        "diff" | "diff_staged" => {
            let args: &[&str] = if kind_clean == "diff_staged" {
                &["diff", "--cached", "--no-color"]
            } else {
                &["diff", "--no-color"]
            };
            let raw = run_readonly_git(&root, args)?;
            let (files, filtered_sensitive_count) = parse_git_diff_sections(&raw);
            let raw_summary = files
                .iter()
                .map(|f| format!("- {} ({} chars)", f.rel_path, f.char_count))
                .collect::<Vec<_>>()
                .join("\n");
            let total_chars = files.iter().map(|f| f.char_count).sum();
            Ok(GitContextSnapshot {
                kind: kind_clean.to_owned(),
                branch,
                files,
                raw_summary,
                total_chars,
                filtered_sensitive_count,
            })
        }
        "log" => {
            let cap = log_limit.unwrap_or(10).clamp(1, 30);
            let n_arg = format!("-n{cap}");
            let raw = run_readonly_git(&root, &["log", &n_arg, "--stat", "--no-color"])?;
            let clipped = truncate_git_text(raw.trim(), MAX_GIT_CONTEXT_CHARS);
            let char_count = clipped.chars().count();
            let files = if clipped.is_empty() {
                Vec::new()
            } else {
                vec![GitContextFileItem {
                    rel_path: native_format!("git-log (last {cap} commits)", "git-log (最近 {cap} 条提交)"),
                    content: clipped.clone(),
                    char_count,
                }]
            };
            Ok(GitContextSnapshot {
                kind: kind_clean.to_owned(),
                branch,
                files,
                raw_summary: clipped,
                total_chars: char_count,
                filtered_sensitive_count: 0,
            })
        }
        _ => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_project(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "moonstone_proj_files_{tag}_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn lists_ranks_and_filters_sensitive_files() {
        let root = make_temp_project("list");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        std::fs::write(root.join("README.md"), b"# Hello").unwrap();
        std::fs::write(root.join("src/secrets.rs"), b"pub fn ok() {}").unwrap();
        std::fs::write(root.join("src/readme_notes.md"), b"notes").unwrap();
        std::fs::write(root.join(".env"), b"SECRET=123").unwrap();
        std::fs::write(root.join(".env.example"), b"SECRET=placeholder").unwrap();
        std::fs::write(root.join("private.key"), b"key").unwrap();
        std::fs::write(root.join("node_modules/pkg/index.js"), b"x").unwrap();

        let all = list_project_files(root.to_string_lossy().into_owned(), None, Some(50)).unwrap();
        let paths: Vec<&str> = all.iter().map(|e| e.rel_path.as_str()).collect();
        assert!(paths.contains(&"README.md"));
        assert!(paths.contains(&"src/secrets.rs"));
        assert!(paths.contains(&".env.example"));
        assert!(!paths.contains(&".env"));
        assert!(!paths.contains(&"private.key"));
        assert!(!paths.iter().any(|p| p.contains("node_modules")));

        let ranked = list_project_files(
            root.to_string_lossy().into_owned(),
            Some("readme".into()),
            Some(10),
        )
        .unwrap();
        assert_eq!(ranked[0].rel_path, "README.md");
        assert_eq!(ranked[1].rel_path, "src/readme_notes.md");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn reads_text_and_image_and_blocks_traversal_and_secrets() {
        let root = make_temp_project("read");
        std::fs::create_dir_all(root.join("docs")).unwrap();
        std::fs::write(
            root.join("docs/spec.md"),
            "中文规范内容\n```rs\nfn a() {}\n```",
        )
        .unwrap();
        std::fs::write(root.join("shot.png"), b"OK").unwrap();
        std::fs::write(root.join(".env"), b"TOKEN=secret").unwrap();
        std::fs::write(root.join("nullbyte.txt"), b"abc\0def").unwrap();
        std::fs::write(
            root.join("huge.txt"),
            vec![b'a'; (MAX_TEXT_BYTES as usize) + 10],
        )
        .unwrap();

        let md =
            read_project_file(root.to_string_lossy().into_owned(), "docs/spec.md".into()).unwrap();
        assert!(!md.is_image);
        assert!(md.text_content.unwrap().contains("中文规范内容"));

        let img =
            read_project_file(root.to_string_lossy().into_owned(), "shot.png".into()).unwrap();
        assert!(img.is_image);
        assert_eq!(img.mime, "image/png");
        assert_eq!(img.data_base64.as_deref(), Some("T0s="));

        assert!(read_project_file(root.to_string_lossy().into_owned(), ".env".into()).is_err());
        assert!(
            read_project_file(root.to_string_lossy().into_owned(), "../outside.txt".into())
                .is_err()
        );
        assert!(
            read_project_file(root.to_string_lossy().into_owned(), "nullbyte.txt".into()).is_err()
        );
        assert!(read_project_file(root.to_string_lossy().into_owned(), "huge.txt".into()).is_err());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn git_context_parsers_filter_sensitive_files_and_whitelist_kinds() {
        let diff = "diff --git a/src/app.ts b/src/app.ts\n+const x = 1;\ndiff --git a/.env b/.env\n+API_KEY=secret\ndiff --git a/keys/id_rsa b/keys/id_rsa\n+PRIVATE\ndiff --git a/credentials.json b/credentials.json\n+{}\n";
        let (diff_files, filtered) = parse_git_diff_sections(diff);
        assert_eq!(filtered, 3);
        assert_eq!(diff_files.len(), 1);
        assert_eq!(diff_files[0].rel_path, "src/app.ts");
        assert!(diff_files[0].content.contains("+const x = 1;"));

        let status = " M src/main.rs\n?? .env.local\n?? secrets.json\nA  README.md\n";
        let (status_files, s_filtered) = parse_git_status_lines(status);
        assert_eq!(s_filtered, 2);
        assert_eq!(status_files.len(), 2);
        assert_eq!(status_files[0].rel_path, "src/main.rs");
        assert_eq!(status_files[1].rel_path, "README.md");

        let root = make_temp_project("git_bad_kind");
        assert!(get_git_context(root.to_string_lossy().into_owned(), "push".into(), None).is_err());
        assert_eq!(get_git_branch(String::new()).unwrap(), None);
        assert_eq!(
            get_git_branch(root.join("missing_subdir").to_string_lossy().into_owned()).unwrap(),
            None
        );
        if std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .arg("init")
            .output()
            .is_ok_and(|o| o.status.success())
        {
            let _ = std::process::Command::new("git")
                .arg("-C")
                .arg(&root)
                .args(["symbolic-ref", "HEAD", "refs/heads/feat/branch-indicator"])
                .output();
            assert_eq!(
                get_git_branch(root.to_string_lossy().into_owned()).unwrap(),
                Some("feat/branch-indicator".to_owned())
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
