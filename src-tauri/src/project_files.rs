use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_SCAN_DEPTH: usize = 6;
const MAX_SCANNED_ENTRIES: usize = 4000;
const MAX_TEXT_BYTES: u64 = 128 * 1024;
const MAX_IMAGE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_GIT_CONTEXT_CHARS: usize = 256 * 1024;
const MAX_SNAPSHOT_HASH_BYTES: u64 = 4 * 1024 * 1024;
const MAX_SNAPSHOT_DIRTY_ENTRIES: usize = 500;
const MAX_UNTRACKED_PREVIEW_BYTES: usize = 8 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitExecutionFileEntry {
    pub rel_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orig_rel_path: Option<String>,
    pub index_status: String,
    pub worktree_status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_oid: Option<String>,
    pub exists_in_worktree: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_binary: Option<bool>,
    pub digest_status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unstaged_diff: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub staged_diff: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub untracked_preview: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitExecutionSnapshot {
    pub is_git_repo: bool,
    pub repo_root: String,
    pub work_dir: String,
    pub work_dir_rel_prefix: String,
    pub branch: String,
    pub head_oid: Option<String>,
    pub entries: Vec<GitExecutionFileEntry>,
    pub filtered_sensitive_count: usize,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub captured_at: String,
}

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
    let is_inside = run_readonly_git(work_dir, &["rev-parse", "--is-inside-work-tree"])
        .ok()
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("true"));
    if !is_inside {
        return Some(
            native_text!(
                "Host-provided Git check: this workspace folder is not a valid Git repository. No Git branch check is required; never run git commands or read .git/ (including .git/HEAD).\n",
                "宿主已预检 Git 状态：当前工作目录不是有效的 Git 仓库，无需检查 Git 分支；严禁调用终端 git 命令或读取 .git/ 目录（如 .git/HEAD）。\n"
            )
            .to_owned(),
        );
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
        })
        .unwrap_or_else(|| "HEAD (unborn)".to_owned());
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

fn strip_verbatim_prefix(p: PathBuf) -> PathBuf {
    let raw = p.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{stripped}"));
    }
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(stripped);
    }
    p
}

fn run_readonly_git_bytes(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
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
    Ok(output.stdout)
}

pub(crate) fn parse_porcelain_z_status(
    raw: &[u8],
) -> (Vec<(String, Option<String>, char, char)>, usize, bool) {
    let mut tokens = raw.split(|&b| b == 0).peekable();
    let mut parsed = Vec::new();
    let mut filtered_sensitive = 0usize;
    let mut truncated = false;

    while let Some(tok) = tokens.next() {
        if tok.is_empty() {
            continue;
        }
        if tok.len() < 4 || tok[2] != b' ' {
            continue;
        }
        let x = tok[0] as char;
        let y = tok[1] as char;
        let rel_path = String::from_utf8_lossy(&tok[3..]).replace('\\', "/");
        let is_rename_or_copy = matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C');
        let orig_rel_path = if is_rename_or_copy {
            tokens
                .next()
                .filter(|b| !b.is_empty())
                .map(|b| String::from_utf8_lossy(b).replace('\\', "/"))
        } else {
            None
        };

        let rel_sensitive = rel_path.trim().is_empty() || is_sensitive_rel_path(Path::new(&rel_path));
        let orig_sensitive = orig_rel_path
            .as_deref()
            .is_some_and(|op| is_sensitive_rel_path(Path::new(op)));
        if rel_sensitive || orig_sensitive {
            filtered_sensitive += 1;
            continue;
        }

        if parsed.len() >= MAX_SNAPSHOT_DIRTY_ENTRIES {
            truncated = true;
            break;
        }
        parsed.push((rel_path, orig_rel_path, x, y));
    }

    (parsed, filtered_sensitive, truncated)
}

fn hash_worktree_file_streaming(
    path: &Path,
    need_untracked_preview: bool,
) -> (bool, Option<u64>, Option<String>, Option<bool>, &'static str, Option<String>) {
    let Ok(sym_meta) = std::fs::symlink_metadata(path) else {
        return (false, None, None, None, "missing", None);
    };
    if sym_meta.file_type().is_symlink() {
        // Record symlink target string hash without following out of repo
        return match std::fs::read_link(path) {
            Ok(target) => {
                let target_bytes = target.to_string_lossy().into_owned().into_bytes();
                let digest = crate::updater::sha256_bytes(&target_bytes);
                (true, Some(target_bytes.len() as u64), Some(format!("symlink:{digest}")), Some(false), "ok", None)
            }
            Err(_) => (true, None, None, None, "unreadable", None),
        };
    }
    if !sym_meta.is_file() {
        return (false, None, None, None, "missing", None);
    }
    let size = sym_meta.len();
    if size > MAX_SNAPSHOT_HASH_BYTES {
        return (true, Some(size), None, None, "too_large", None);
    }
    let Ok(mut file) = std::fs::File::open(path) else {
        return (true, Some(size), None, None, "unreadable", None);
    };
    let inspect_cap = if need_untracked_preview {
        (MAX_UNTRACKED_PREVIEW_BYTES + 1).max(8192)
    } else {
        8192
    };
    let mut head_buf = vec![0u8; inspect_cap.min(size as usize)];
    if !head_buf.is_empty() && file.read_exact(&mut head_buf).is_err() {
        return (true, Some(size), None, None, "unreadable", None);
    }
    drop(file);
    let nul_window = head_buf.len().min(8192);
    let saw_nul = head_buf[..nul_window].contains(&0);
    let Ok(digest) = crate::updater::sha256_file(path) else {
        return (true, Some(size), None, None, "unreadable", None);
    };
    let preview = if need_untracked_preview && !saw_nul && !head_buf.is_empty() {
        let was_clipped = (size as usize) > MAX_UNTRACKED_PREVIEW_BYTES;
        let slice = if head_buf.len() > MAX_UNTRACKED_PREVIEW_BYTES {
            &head_buf[..MAX_UNTRACKED_PREVIEW_BYTES]
        } else {
            &head_buf[..]
        };
        let text = String::from_utf8_lossy(slice).replace("\r\n", "\n");
        let plus_lines: String = text
            .lines()
            .map(|l| format!("+{l}"))
            .collect::<Vec<_>>()
            .join("\n");
        Some(if was_clipped {
            format!("{plus_lines}\n… (preview truncated)")
        } else {
            plus_lines
        })
    } else {
        None
    };
    (true, Some(size), Some(digest), Some(saw_nul), "ok", preview)
}

fn collect_index_oids(repo_root: &Path, paths: &[String]) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if paths.is_empty() {
        return out;
    }
    for chunk in paths.chunks(100) {
        let mut args: Vec<&str> = Vec::with_capacity(chunk.len() + 3);
        args.push("ls-files");
        args.push("-s");
        args.push("-z");
        args.push("--");
        for p in chunk {
            args.push(p.as_str());
        }
        let Ok(raw) = run_readonly_git_bytes(repo_root, &args) else {
            continue;
        };
        for rec in raw.split(|&b| b == 0) {
            if rec.is_empty() {
                continue;
            }
            let text = String::from_utf8_lossy(rec);
            let Some((meta_part, path_part)) = text.split_once('\t') else {
                continue;
            };
            let mut cols = meta_part.split_whitespace();
            let _mode = cols.next();
            let Some(oid) = cols.next() else {
                continue;
            };
            let stage = cols.next().unwrap_or("0");
            let norm_path = path_part.replace('\\', "/");
            let entry = out.entry(norm_path).or_insert_with(String::new);
            if !entry.is_empty() {
                entry.push(',');
            }
            if stage == "0" {
                entry.push_str(oid);
            } else {
                entry.push_str(&format!("{stage}:{oid}"));
            }
        }
    }
    out
}

pub(crate) fn capture_git_execution_snapshot_sync(
    work_dir: &str,
    include_diffs: bool,
) -> GitExecutionSnapshot {
    let captured_at = chrono::Utc::now().to_rfc3339();
    let trimmed = work_dir.trim();
    if trimmed.is_empty() {
        return GitExecutionSnapshot {
            is_git_repo: false,
            repo_root: String::new(),
            work_dir: String::new(),
            work_dir_rel_prefix: String::new(),
            branch: String::new(),
            head_oid: None,
            entries: Vec::new(),
            filtered_sensitive_count: 0,
            truncated: false,
            error: None,
            captured_at,
        };
    }

    let Ok(canon_work) = PathBuf::from(trimmed).canonicalize() else {
        return GitExecutionSnapshot {
            is_git_repo: false,
            repo_root: String::new(),
            work_dir: trimmed.to_owned(),
            work_dir_rel_prefix: String::new(),
            branch: String::new(),
            head_oid: None,
            entries: Vec::new(),
            filtered_sensitive_count: 0,
            truncated: false,
            error: Some("work_dir_unavailable".to_owned()),
            captured_at,
        };
    };
    let clean_work = strip_verbatim_prefix(canon_work);
    if !clean_work.is_dir() {
        return GitExecutionSnapshot {
            is_git_repo: false,
            repo_root: String::new(),
            work_dir: clean_work.to_string_lossy().into_owned(),
            work_dir_rel_prefix: String::new(),
            branch: String::new(),
            head_oid: None,
            entries: Vec::new(),
            filtered_sensitive_count: 0,
            truncated: false,
            error: Some("work_dir_not_directory".to_owned()),
            captured_at,
        };
    }

    let Ok(inside) = run_readonly_git(&clean_work, &["rev-parse", "--is-inside-work-tree"]) else {
        return GitExecutionSnapshot {
            is_git_repo: false,
            repo_root: String::new(),
            work_dir: clean_work.to_string_lossy().into_owned(),
            work_dir_rel_prefix: String::new(),
            branch: String::new(),
            head_oid: None,
            entries: Vec::new(),
            filtered_sensitive_count: 0,
            truncated: false,
            error: None,
            captured_at,
        };
    };
    if !inside.trim().eq_ignore_ascii_case("true") {
        return GitExecutionSnapshot {
            is_git_repo: false,
            repo_root: String::new(),
            work_dir: clean_work.to_string_lossy().into_owned(),
            work_dir_rel_prefix: String::new(),
            branch: String::new(),
            head_oid: None,
            entries: Vec::new(),
            filtered_sensitive_count: 0,
            truncated: false,
            error: None,
            captured_at,
        };
    }

    let repo_root_path = match run_readonly_git(&clean_work, &["rev-parse", "--show-toplevel"]) {
        Ok(raw_top) => PathBuf::from(raw_top.trim())
            .canonicalize()
            .map(strip_verbatim_prefix)
            .unwrap_or_else(|_| strip_verbatim_prefix(PathBuf::from(raw_top.trim()))),
        Err(err) => {
            return GitExecutionSnapshot {
                is_git_repo: true,
                repo_root: String::new(),
                work_dir: clean_work.to_string_lossy().into_owned(),
                work_dir_rel_prefix: String::new(),
                branch: String::new(),
                head_oid: None,
                entries: Vec::new(),
                filtered_sensitive_count: 0,
                truncated: false,
                error: Some(err),
                captured_at,
            };
        }
    };

    let work_dir_rel_prefix = clean_work
        .strip_prefix(&repo_root_path)
        .ok()
        .map(normalize_rel_path)
        .unwrap_or_else(|| {
            // Case-insensitive fallback on Windows if drive letter casing differs
            let root_s = repo_root_path.to_string_lossy().replace('\\', "/");
            let work_s = clean_work.to_string_lossy().replace('\\', "/");
            let root_trim = root_s.trim_end_matches('/');
            if work_s.len() > root_trim.len()
                && work_s[..root_trim.len()].eq_ignore_ascii_case(root_trim)
                && work_s.as_bytes().get(root_trim.len()) == Some(&b'/')
            {
                work_s[root_trim.len() + 1..].trim_matches('/').to_owned()
            } else {
                String::new()
            }
        });

    let head_oid = run_readonly_git(&repo_root_path, &["rev-parse", "--verify", "HEAD"])
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());

    let branch = run_readonly_git(&repo_root_path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            head_oid
                .as_deref()
                .map(|oid| format!("HEAD@{}", &oid[..oid.len().min(7)]))
        })
        .unwrap_or_else(|| "HEAD".to_owned());

    let status_bytes = match run_readonly_git_bytes(
        &repo_root_path,
        &["status", "--porcelain=v1", "-z", "-uall"],
    ) {
        Ok(b) => b,
        Err(err) => {
            return GitExecutionSnapshot {
                is_git_repo: true,
                repo_root: repo_root_path.to_string_lossy().into_owned(),
                work_dir: clean_work.to_string_lossy().into_owned(),
                work_dir_rel_prefix,
                branch,
                head_oid,
                entries: Vec::new(),
                filtered_sensitive_count: 0,
                truncated: false,
                error: Some(err),
                captured_at,
            };
        }
    };

    let (raw_entries, filtered_sensitive_count, truncated) = parse_porcelain_z_status(&status_bytes);

    let tracked_paths: Vec<String> = raw_entries
        .iter()
        .filter(|(_, _, x, y)| !(*x == '?' && *y == '?'))
        .map(|(p, _, _, _)| p.clone())
        .collect();
    let index_oids = collect_index_oids(&repo_root_path, &tracked_paths);

    let mut unstaged_diffs: HashMap<String, String> = HashMap::new();
    let mut staged_diffs: HashMap<String, String> = HashMap::new();
    if include_diffs && !raw_entries.is_empty() {
        if let Ok(raw_unstaged) = run_readonly_git(&repo_root_path, &["diff", "--no-color"]) {
            let (items, _) = parse_git_diff_sections(&raw_unstaged);
            for item in items {
                unstaged_diffs.insert(item.rel_path, truncate_git_text(&item.content, 12_000));
            }
        }
        if let Ok(raw_staged) = run_readonly_git(&repo_root_path, &["diff", "--cached", "--no-color"]) {
            let (items, _) = parse_git_diff_sections(&raw_staged);
            for item in items {
                staged_diffs.insert(item.rel_path, truncate_git_text(&item.content, 12_000));
            }
        }
    }

    let mut entries = Vec::with_capacity(raw_entries.len());
    for (rel_path, orig_rel_path, x, y) in raw_entries {
        let is_untracked = x == '?' && y == '?';
        let abs_path = repo_root_path.join(&rel_path);
        let (exists_in_worktree, worktree_size, worktree_sha256, is_binary, digest_status, untracked_body) =
            hash_worktree_file_streaming(&abs_path, include_diffs && is_untracked);
        let untracked_preview = untracked_body.map(|body| {
            format!("diff --git a/{rel_path} b/{rel_path}\nnew untracked file\n--- /dev/null\n+++ b/{rel_path}\n{body}")
        });
        entries.push(GitExecutionFileEntry {
            index_oid: index_oids.get(&rel_path).cloned(),
            unstaged_diff: unstaged_diffs.remove(&rel_path),
            staged_diff: staged_diffs.remove(&rel_path),
            untracked_preview,
            rel_path,
            orig_rel_path,
            index_status: x.to_string(),
            worktree_status: y.to_string(),
            exists_in_worktree,
            worktree_size,
            worktree_sha256,
            is_binary,
            digest_status: digest_status.to_owned(),
        });
    }

    GitExecutionSnapshot {
        is_git_repo: true,
        repo_root: repo_root_path.to_string_lossy().into_owned(),
        work_dir: clean_work.to_string_lossy().into_owned(),
        work_dir_rel_prefix,
        branch,
        head_oid,
        entries,
        filtered_sensitive_count,
        truncated,
        error: None,
        captured_at,
    }
}

#[tauri::command]
pub async fn capture_git_execution_snapshot(
    work_dir: String,
    include_diffs: Option<bool>,
) -> Result<GitExecutionSnapshot, String> {
    let with_diffs = include_diffs.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        capture_git_execution_snapshot_sync(&work_dir, with_diffs)
    })
    .await
    .map_err(|e| native_format!("Git snapshot task failed: {e}", "Git 快照采集任务异常: {e}"))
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

    #[test]
    fn git_execution_snapshot_handles_unborn_staged_unstaged_rename_subdir_and_secrets() {
        let root = make_temp_project("git_exec_snap");
        let non_git = capture_git_execution_snapshot_sync(&root.to_string_lossy(), false);
        assert!(!non_git.is_git_repo);

        let run_git = |args: &[&str]| -> bool {
            std::process::Command::new("git")
                .arg("-C")
                .arg(&root)
                .args(["-c", "safe.directory=*"])
                .args(args)
                .output()
                .is_ok_and(|o| o.status.success())
        };
        if !run_git(&["init"]) {
            let _ = std::fs::remove_dir_all(&root);
            return;
        }
        let _ = run_git(&["config", "user.email", "test@example.com"]);
        let _ = run_git(&["config", "user.name", "Moonstone Test"]);
        let _ = run_git(&["symbolic-ref", "HEAD", "refs/heads/dev/v1.2.3"]);

        // 1) Unborn HEAD with untracked + sensitive file
        std::fs::create_dir_all(root.join("packages/app")).unwrap();
        std::fs::write(root.join("packages/app/main.ts"), "const v = 100;\n").unwrap();
        std::fs::write(root.join(".env"), "API_KEY=placeholder_do_not_read").unwrap();

        let snap_unborn = capture_git_execution_snapshot_sync(
            &root.join("packages/app").to_string_lossy(),
            true,
        );
        assert!(snap_unborn.is_git_repo);
        assert!(snap_unborn.head_oid.is_none());
        assert_eq!(snap_unborn.branch, "dev/v1.2.3");
        assert_eq!(snap_unborn.work_dir_rel_prefix, "packages/app");
        assert_eq!(snap_unborn.filtered_sensitive_count, 1);
        assert_eq!(snap_unborn.entries.len(), 1);
        assert_eq!(snap_unborn.entries[0].rel_path, "packages/app/main.ts");
        assert!(snap_unborn.entries[0].untracked_preview.as_deref().unwrap_or("").contains("+const v = 100;"));

        // 2) Initial commit + R-18 staged-only vs unstaged hash check + same-size rewrite
        assert!(run_git(&["add", "packages/app/main.ts"]));
        assert!(run_git(&["commit", "-m", "init"]));
        // Make staged modification AND further unstaged modification (`MM`)
        std::fs::write(root.join("packages/app/main.ts"), "const v = 200;\n").unwrap();
        assert!(run_git(&["add", "packages/app/main.ts"]));
        std::fs::write(root.join("packages/app/main.ts"), "const v = 300;\n").unwrap();
        let snap_mm1 = capture_git_execution_snapshot_sync(&root.to_string_lossy(), false);
        assert!(snap_mm1.head_oid.is_some());
        let e1 = &snap_mm1.entries[0];
        assert_eq!(e1.index_status, "M");
        assert_eq!(e1.worktree_status, "M");
        let idx1 = e1.index_oid.clone().unwrap();
        let sha1 = e1.worktree_sha256.clone().unwrap();

        // Same-size rewrite in worktree (`300` -> `301`, exact same byte length!)
        std::fs::write(root.join("packages/app/main.ts"), "const v = 301;\n").unwrap();
        let snap_mm2 = capture_git_execution_snapshot_sync(&root.to_string_lossy(), true);
        let e2 = &snap_mm2.entries[0];
        assert_eq!(e2.index_oid.as_deref(), Some(idx1.as_str()));
        assert_ne!(e2.worktree_sha256.as_deref(), Some(sha1.as_str()));
        assert!(e2.unstaged_diff.is_some());
        assert!(e2.staged_diff.is_some());

        let _ = std::fs::remove_dir_all(&root);
    }
}
