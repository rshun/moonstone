use crate::mcp_client::{self, McpProbeResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

const MAX_SKILL_INDEX_BYTES: u64 = 256 * 1024;
const MAX_SKILL_READ_BYTES: u64 = 64 * 1024;
const MAX_MCP_CONFIG_BYTES: u64 = 512 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpSourceEntry {
    pub id: String,
    pub label: String,
    pub path: String,
    #[serde(default = "default_mcp_format")]
    pub format: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsConfig {
    #[serde(default = "default_skills_dirs")]
    pub skills_dirs: Vec<String>,
    #[serde(default = "default_mcp_config_path_str")]
    pub mcp_config_path: String,
    #[serde(default)]
    pub mcp_sources: Vec<McpSourceEntry>,
    #[serde(default)]
    pub disabled_skills: Vec<String>,
    #[serde(default)]
    pub disabled_mcp_servers: Vec<String>,
    #[serde(default = "default_true")]
    pub auto_inject_skill_index: bool,
    #[serde(default = "default_true")]
    pub enable_api_mcp_tools: bool,
    #[serde(default = "default_true")]
    pub include_project_skills: bool,
    #[serde(default = "default_true")]
    pub agents_md_enabled: bool,
    #[serde(default)]
    pub agents_md_path: String,
    #[serde(default = "default_true")]
    pub include_project_agents_md: bool,
}

fn default_true() -> bool {
    true
}

fn default_mcp_format() -> String {
    "auto".to_owned()
}

fn default_skills_dirs() -> Vec<String> {
    vec![
        "~/.gemini/config/skills".to_owned(),
        "~/.agents/skills".to_owned(),
        "~/.moonstone/skills".to_owned(),
    ]
}

fn default_mcp_config_path_str() -> String {
    "~/.moonstone/mcp_config.json".to_owned()
}

fn known_mcp_presets() -> [(&'static str, &'static str, &'static str, &'static str); 5] {
    [
        (
            "moonstone",
            native_text!("Moonstone default", "Moonstone 默认"),
            "~/.moonstone/mcp_config.json",
            "json",
        ),
        (
            "gemini",
            "Gemini / Antigravity",
            "~/.gemini/config/mcp_config.json",
            "json",
        ),
        ("codex", "Codex", "~/.codex/config.toml", "toml"),
        ("claude", "Claude", "~/.claude.json", "json"),
        ("opencode", "OpenCode", "~/.config/opencode/opencode.json", "json"),
    ]
}

fn known_agents_md_presets() -> [(&'static str, &'static str); 5] {
    [
        ("Moonstone AGENTS.md", "~/.moonstone/AGENTS.md"),
        ("Codex AGENTS.md", "~/.codex/AGENTS.md"),
        ("Claude CLAUDE.md", "~/.claude/CLAUDE.md"),
        ("Gemini GEMINI.md", "~/.gemini/GEMINI.md"),
        ("Shared AGENTS.md", "~/.agents/AGENTS.md"),
    ]
}

impl Default for ExtensionsConfig {
    fn default() -> Self {
        Self {
            skills_dirs: default_skills_dirs(),
            mcp_config_path: default_mcp_config_path_str(),
            mcp_sources: Vec::new(),
            disabled_skills: Vec::new(),
            disabled_mcp_servers: Vec::new(),
            auto_inject_skill_index: true,
            enable_api_mcp_tools: true,
            include_project_skills: true,
            agents_md_enabled: true,
            agents_md_path: String::new(),
            include_project_agents_md: true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentsMdEntry {
    pub scope: String,
    pub path: String,
    pub resolved_path: String,
    pub exists: bool,
    pub char_count: usize,
    pub truncated: bool,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentsMdBundle {
    pub enabled: bool,
    pub global: Option<AgentsMdEntry>,
    pub project: Option<AgentsMdEntry>,
    pub combined_content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedExtensionPathItem {
    pub label: String,
    pub path: String,
    pub resolved_path: String,
    pub exists: bool,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedExtensionPaths {
    pub config_path: String,
    pub config_exists: bool,
    pub items: Vec<DetectedExtensionPathItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSummary {
    pub name: String,
    pub description: String,
    pub scope: String,
    pub source_dir: String,
    pub skill_dir: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillContent {
    pub name: String,
    pub description: String,
    pub scope: String,
    pub content: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerSummary {
    pub key: String,
    pub source_id: String,
    pub source_label: String,
    pub source_path: String,
    pub name: String,
    pub transport: String,
    pub command_preview: Option<String>,
    pub url_preview: Option<String>,
    pub env_key_names: Vec<String>,
    pub header_key_names: Vec<String>,
    pub enabled: bool,
    pub config_disabled: bool,
    pub config_error: Option<String>,
    pub conflict: bool,
    pub effective_tool_prefix: String,
}

// Intentionally does NOT derive Serialize so secrets in env/headers can never cross Tauri IPC.
#[derive(Debug, Clone)]
pub(crate) enum RawMcpTransport {
    Stdio {
        command: String,
        args: Vec<String>,
        env: HashMap<String, String>,
        cwd: Option<String>,
    },
    Http {
        url: String,
        headers: HashMap<String, String>,
    },
}

#[derive(Debug, Clone)]
pub(crate) struct RawMcpServer {
    pub key: String,
    pub source_id: String,
    pub source_label: String,
    pub source_path: String,
    pub name: String,
    pub transport: RawMcpTransport,
    pub enabled: bool,
    pub config_disabled: bool,
    pub config_error: Option<String>,
    pub conflict: bool,
    pub effective_tool_prefix: String,
}

pub(crate) fn user_home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        env::var_os("USERPROFILE")
            .or_else(|| env::var_os("HOME"))
            .map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        env::var_os("HOME").map(PathBuf::from)
    }
}

pub(crate) fn expand_tilde(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        if let Some(home) = user_home_dir() {
            return home;
        }
    } else if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        if let Some(home) = user_home_dir() {
            let mut out = home;
            for part in rest.split(['/', '\\']).filter(|s| !s.is_empty()) {
                out.push(part);
            }
            return out;
        }
    }
    PathBuf::from(trimmed)
}

fn default_extensions_config_path() -> Result<PathBuf, String> {
    let home = user_home_dir().ok_or(native_text!("Home directory not found", "找不到本机用户目录"))?;
    Ok(home.join(".moonstone").join("extensions.json"))
}

fn sanitize_source_id(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        "custom".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn match_known_preset(raw_path: &str) -> Option<(&'static str, &'static str, &'static str, &'static str)> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let resolved_input = expand_tilde(trimmed);
    for preset in known_mcp_presets() {
        if preset.2.eq_ignore_ascii_case(trimmed) || expand_tilde(preset.2) == resolved_input {
            return Some(preset);
        }
    }
    None
}

fn source_from_legacy_path(raw_path: &str) -> McpSourceEntry {
    let clean = raw_path.trim();
    if let Some((id, label, _, fmt)) = match_known_preset(clean) {
        return McpSourceEntry {
            id: id.to_owned(),
            label: label.to_owned(),
            path: clean.to_owned(),
            format: fmt.to_owned(),
            enabled: true,
        };
    }
    let inferred_fmt = if clean.to_ascii_lowercase().ends_with(".toml") {
        "toml"
    } else {
        "auto"
    };
    let label = Path::new(clean)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .map(|n| native_format!("Custom ({n})", "自定义 ({n})"))
        .unwrap_or_else(|| native_text!("Custom MCP configuration", "自定义 MCP 配置").to_owned());
    McpSourceEntry {
        id: "custom".to_owned(),
        label,
        path: clean.to_owned(),
        format: inferred_fmt.to_owned(),
        enabled: true,
    }
}

fn normalize_mcp_sources(raw_sources: Vec<McpSourceEntry>, legacy_path: &str) -> Vec<McpSourceEntry> {
    let seed = if raw_sources.is_empty() {
        vec![source_from_legacy_path(legacy_path)]
    } else {
        raw_sources
    };
    let mut seen_paths = HashSet::new();
    let mut used_ids = HashSet::new();
    let mut clean_sources = Vec::new();

    for entry in seed {
        let path = entry.path.trim().to_owned();
        if path.is_empty() {
            continue;
        }
        let path_key = path.to_ascii_lowercase();
        if !seen_paths.insert(path_key) {
            continue;
        }
        let preset = match_known_preset(&path);
        let base_id = if entry.id.trim().is_empty() {
            preset
                .map(|p| p.0.to_owned())
                .unwrap_or_else(|| "custom".to_owned())
        } else {
            sanitize_source_id(&entry.id)
        };
        let mut unique_id = base_id.clone();
        let mut suffix = 2usize;
        while !used_ids.insert(unique_id.clone()) {
            unique_id = format!("{base_id}-{suffix}");
            suffix += 1;
        }
        let label = if entry.label.trim().is_empty() {
            preset
                .map(|p| p.1.to_owned())
                .unwrap_or_else(|| unique_id.clone())
        } else {
            entry.label.trim().to_owned()
        };
        let fmt_lower = entry.format.trim().to_ascii_lowercase();
        let format = match fmt_lower.as_str() {
            "json" | "toml" | "auto" => fmt_lower,
            _ => preset.map(|p| p.3.to_owned()).unwrap_or_else(|| "auto".to_owned()),
        };
        clean_sources.push(McpSourceEntry {
            id: unique_id,
            label,
            path,
            format,
            enabled: entry.enabled,
        });
    }

    if clean_sources.is_empty() {
        clean_sources.push(source_from_legacy_path(&default_mcp_config_path_str()));
    }
    clean_sources
}

fn sanitize_config(mut cfg: ExtensionsConfig) -> ExtensionsConfig {
    let mut seen_dirs = HashSet::new();
    let mut clean_dirs = Vec::new();
    for d in cfg.skills_dirs {
        let t = d.trim().to_owned();
        if t.is_empty() {
            continue;
        }
        let key = t.to_ascii_lowercase();
        if seen_dirs.insert(key) {
            clean_dirs.push(t);
        }
    }
    cfg.skills_dirs = clean_dirs;
    cfg.mcp_config_path = cfg.mcp_config_path.trim().to_owned();
    if cfg.mcp_config_path.is_empty() {
        cfg.mcp_config_path = default_mcp_config_path_str();
    }
    cfg.mcp_sources = normalize_mcp_sources(cfg.mcp_sources, &cfg.mcp_config_path);
    cfg.mcp_config_path = cfg
        .mcp_sources
        .iter()
        .find(|s| s.enabled)
        .or_else(|| cfg.mcp_sources.first())
        .map(|s| s.path.clone())
        .unwrap_or_else(default_mcp_config_path_str);
    cfg.disabled_skills = cfg
        .disabled_skills
        .into_iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    cfg.disabled_mcp_servers = cfg
        .disabled_mcp_servers
        .into_iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    cfg
}

pub(crate) fn load_extensions_config_from_path(path: &Path) -> ExtensionsConfig {
    let Ok(raw) = fs::read_to_string(path) else {
        return sanitize_config(ExtensionsConfig::default());
    };
    let parsed = serde_json::from_str::<ExtensionsConfig>(&raw).unwrap_or_default();
    sanitize_config(parsed)
}

pub(crate) fn load_extensions_config() -> ExtensionsConfig {
    let Ok(path) = default_extensions_config_path() else {
        return sanitize_config(ExtensionsConfig::default());
    };
    load_extensions_config_from_path(&path)
}

fn save_extensions_config_to_path(
    path: &Path,
    cfg: ExtensionsConfig,
) -> Result<ExtensionsConfig, String> {
    let clean = sanitize_config(cfg);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| native_format!("Could not create extension configuration folder: {e}", "创建扩展配置目录失败: {e}"))?;
    }
    let json =
        serde_json::to_string_pretty(&clean).map_err(|e| native_format!("Could not serialize extension configuration: {e}", "序列化扩展配置失败: {e}"))?;
    fs::write(path, format!("{json}\n")).map_err(|e| native_format!("Could not save extension configuration: {e}", "保存扩展配置失败: {e}"))?;
    Ok(clean)
}

#[tauri::command]
pub fn get_extensions_config() -> ExtensionsConfig {
    load_extensions_config()
}

#[tauri::command]
pub fn save_extensions_config(config: ExtensionsConfig) -> Result<ExtensionsConfig, String> {
    let path = default_extensions_config_path()?;
    save_extensions_config_to_path(&path, config)
}

#[tauri::command]
pub fn detect_common_extension_paths() -> Result<DetectedExtensionPaths, String> {
    let cfg_path = default_extensions_config_path()?;
    let skill_candidates = [
        (native_text!("Global Gemini skills", "Gemini 全局 Skills"), "~/.gemini/config/skills"),
        (native_text!("Shared agent skills", "通用 Agent Skills"), "~/.agents/skills"),
        ("Moonstone Skills", "~/.moonstone/skills"),
    ];
    let mut items: Vec<DetectedExtensionPathItem> = skill_candidates
        .into_iter()
        .map(|(label, path)| {
            let resolved = expand_tilde(path);
            let exists = fs::metadata(&resolved).map(|m| m.is_dir()).unwrap_or(false);
            DetectedExtensionPathItem {
                label: label.to_owned(),
                path: path.to_owned(),
                resolved_path: resolved.to_string_lossy().into_owned(),
                exists,
                kind: "skills_dir".to_owned(),
                source_id: None,
                format: None,
            }
        })
        .collect();

    for (source_id, label, path, format) in known_mcp_presets() {
        let resolved = expand_tilde(path);
        let exists = fs::metadata(&resolved).map(|m| m.is_file()).unwrap_or(false);
        items.push(DetectedExtensionPathItem {
            label: format!("{label} MCP"),
            path: path.to_owned(),
            resolved_path: resolved.to_string_lossy().into_owned(),
            exists,
            kind: "mcp_file".to_owned(),
            source_id: Some(source_id.to_owned()),
            format: Some(format.to_owned()),
        });
    }

    for (label, path) in known_agents_md_presets() {
        let resolved = expand_tilde(path);
        let exists = fs::metadata(&resolved).map(|m| m.is_file()).unwrap_or(false);
        items.push(DetectedExtensionPathItem {
            label: label.to_owned(),
            path: path.to_owned(),
            resolved_path: resolved.to_string_lossy().into_owned(),
            exists,
            kind: "agents_md_file".to_owned(),
            source_id: None,
            format: Some("md".to_owned()),
        });
    }

    Ok(DetectedExtensionPaths {
        config_path: cfg_path.to_string_lossy().into_owned(),
        config_exists: cfg_path.is_file(),
        items,
    })
}

fn unquote_yaml_scalar(raw: &str) -> String {
    let s = raw.trim();
    if s.len() >= 2
        && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')))
    {
        return s[1..s.len() - 1].trim().to_owned();
    }
    s.to_owned()
}

pub(crate) fn parse_skill_frontmatter(raw: &str) -> (Option<String>, Option<String>, String) {
    let normalized = raw.replace("\r\n", "\n");
    let trimmed_start = normalized.trim_start_matches('\u{feff}');
    let mut name: Option<String> = None;
    let mut description: Option<String> = None;
    let mut body = trimmed_start.to_owned();

    if let Some(after_open) = trimmed_start.strip_prefix("---\n") {
        let mut fm_lines = Vec::new();
        let mut found_close = false;
        let mut offset = "---\n".len();
        for line in after_open.split_inclusive('\n') {
            offset += line.len();
            let clean_line = line.trim_end_matches('\n');
            if clean_line.trim() == "---" {
                found_close = true;
                break;
            }
            fm_lines.push(clean_line.to_owned());
        }
        if found_close {
            body = trimmed_start[offset..].trim_start_matches('\n').to_owned();
            let mut idx = 0usize;
            while idx < fm_lines.len() {
                let line = &fm_lines[idx];
                let t = line.trim();
                if t.is_empty() || t.starts_with('#') {
                    idx += 1;
                    continue;
                }
                if let Some((k, rest)) = line.split_once(':') {
                    let key = k.trim();
                    let val = rest.trim();
                    if val == ">-" || val == ">" || val == "|-" || val == "|" {
                        let is_literal = val.starts_with('|');
                        idx += 1;
                        let mut block_lines = Vec::new();
                        while idx < fm_lines.len() {
                            let next = &fm_lines[idx];
                            if next.trim().is_empty() {
                                block_lines.push(String::new());
                                idx += 1;
                                continue;
                            }
                            if next.starts_with(' ') || next.starts_with('\t') {
                                block_lines.push(next.trim().to_owned());
                                idx += 1;
                            } else {
                                break;
                            }
                        }
                        let joined = if is_literal {
                            block_lines.join("\n")
                        } else {
                            block_lines
                                .into_iter()
                                .filter(|l| !l.is_empty())
                                .collect::<Vec<_>>()
                                .join(" ")
                        }
                        .trim()
                        .to_owned();
                        if !joined.is_empty() {
                            if key == "name" && name.is_none() {
                                name = Some(joined);
                            } else if key == "description" && description.is_none() {
                                description = Some(joined);
                            }
                        }
                        continue;
                    }
                    let scalar = unquote_yaml_scalar(val);
                    if !scalar.is_empty() {
                        if key == "name" && name.is_none() {
                            name = Some(scalar);
                        } else if key == "description" && description.is_none() {
                            description = Some(scalar);
                        }
                    }
                }
                idx += 1;
            }
        }
    }

    (name, description, body)
}

fn fallback_description_from_body(body: &str) -> String {
    for line in body.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') || t.starts_with("```") {
            continue;
        }
        return t.chars().take(180).collect();
    }
    native_text!("Custom skill guide", "自定义 Skill 指南").to_owned()
}

fn resolve_skill_md_in_dir(dir: &Path) -> Option<PathBuf> {
    for fname in ["SKILL.md", "skill.md"] {
        let cand = dir.join(fname);
        if fs::metadata(&cand).map(|m| m.is_file()).unwrap_or(false) {
            return Some(cand);
        }
    }
    None
}

pub(crate) fn discover_skills_with_paths(
    cfg: &ExtensionsConfig,
    work_dir: Option<&str>,
) -> Vec<(SkillSummary, PathBuf)> {
    let mut roots: Vec<(PathBuf, &str)> = Vec::new();
    if cfg.include_project_skills {
        if let Some(wd) = work_dir.map(str::trim).filter(|s| !s.is_empty()) {
            let proj_root = PathBuf::from(wd);
            if proj_root.is_dir() {
                roots.push((proj_root.join(".agents/skills"), "project"));
                roots.push((proj_root.join(".agent/skills"), "project"));
                roots.push((proj_root.join(".claude/skills"), "project"));
            }
        }
    }
    for dir in &cfg.skills_dirs {
        let resolved = expand_tilde(dir);
        roots.push((resolved, "global"));
    }

    let disabled_set: HashSet<String> = cfg
        .disabled_skills
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .collect();
    let mut seen_names = HashSet::new();
    let mut found = Vec::new();

    for (root, scope) in roots {
        if !fs::metadata(&root).map(|m| m.is_dir()).unwrap_or(false) {
            continue;
        }
        let Ok(entries) = fs::read_dir(&root) else {
            continue;
        };
        let mut child_dirs = Vec::new();
        for entry in entries.flatten() {
            let p = entry.path();
            if fs::metadata(&p).map(|m| m.is_dir()).unwrap_or(false) {
                child_dirs.push(p);
            }
        }
        child_dirs.sort();

        for skill_dir in child_dirs {
            let Some(skill_md) = resolve_skill_md_in_dir(&skill_dir) else {
                continue;
            };
            let Ok(meta) = fs::metadata(&skill_md) else {
                continue;
            };
            if meta.len() > MAX_SKILL_INDEX_BYTES {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&skill_md) else {
                continue;
            };
            let dir_name = skill_dir
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("skill")
                .to_owned();
            let (parsed_name, parsed_desc, body) = parse_skill_frontmatter(&raw);
            let final_name = parsed_name
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or(dir_name);
            let name_key = final_name.to_ascii_lowercase();
            if !seen_names.insert(name_key.clone()) {
                continue;
            }
            let final_desc = parsed_desc
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| fallback_description_from_body(&body));
            let enabled = !disabled_set.contains(&name_key);
            found.push((
                SkillSummary {
                    name: final_name,
                    description: final_desc,
                    scope: scope.to_owned(),
                    source_dir: root.to_string_lossy().into_owned(),
                    skill_dir: skill_dir.to_string_lossy().into_owned(),
                    enabled,
                },
                skill_md,
            ));
        }
    }

    found
}

#[tauri::command]
pub fn list_skills(work_dir: Option<String>) -> Vec<SkillSummary> {
    let cfg = load_extensions_config();
    discover_skills_with_paths(&cfg, work_dir.as_deref())
        .into_iter()
        .map(|(summary, _)| summary)
        .collect()
}

pub(crate) fn read_skill_from_config(
    cfg: &ExtensionsConfig,
    name: &str,
    work_dir: Option<&str>,
) -> Result<SkillContent, String> {
    let target = name.trim().to_ascii_lowercase();
    if target.is_empty() {
        return Err(native_text!("Skill name cannot be empty", "Skill 名称不能为空").into());
    }
    let items = discover_skills_with_paths(cfg, work_dir);
    let Some((summary, path)) = items
        .into_iter()
        .find(|(s, _)| s.name.to_ascii_lowercase() == target)
    else {
        return Err(native_format!("Skill not found: {name}", "未找到 Skill：{name}"));
    };
    let raw = fs::read_to_string(&path).map_err(|e| native_format!("Could not read skill: {e}", "读取 Skill 内容失败: {e}"))?;
    let (_, _, body) = parse_skill_frontmatter(&raw);
    let body_trimmed = body.trim();
    let max_chars = MAX_SKILL_READ_BYTES as usize;
    let mut truncated = false;
    let content = if body_trimmed.len() > max_chars {
        truncated = true;
        let mut end = max_chars;
        while end > 0 && !body_trimmed.is_char_boundary(end) {
            end -= 1;
        }
        native_format!(
            "{}\n\n… (skill truncated to 64 KB)", "{}\n\n…（Skill 正文过长，已截断至 64KB）",
            &body_trimmed[..end]
        )
    } else {
        body_trimmed.to_owned()
    };
    Ok(SkillContent {
        name: summary.name,
        description: summary.description,
        scope: summary.scope,
        content,
        truncated,
    })
}

#[tauri::command]
pub fn read_skill(name: String, work_dir: Option<String>) -> Result<SkillContent, String> {
    let cfg = load_extensions_config();
    read_skill_from_config(&cfg, &name, work_dir.as_deref())
}

fn validate_mcp_http_url(raw: &str) -> Result<String, String> {
    let url = tauri::Url::parse(raw.trim()).map_err(|_| native_text!("Invalid MCP URL", "MCP URL 格式无效").to_owned())?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if !(url.scheme() == "https" || (local && url.scheme() == "http"))
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(native_text!("Use HTTPS or loopback HTTP for MCP endpoints without embedded credentials", "MCP HTTP 地址仅支持 HTTPS（本机回环可用 HTTP），且不允许内嵌凭据").into());
    }
    Ok(url.to_string())
}

fn sanitize_url_preview(raw: &str) -> String {
    let Ok(mut url) = tauri::Url::parse(raw.trim()) else {
        return native_text!("[invalid URL]", "[无效 URL]").to_owned();
    };
    let _ = url.set_username("");
    let _ = url.set_password(None);
    url.set_query(None);
    url.set_fragment(None);
    url.to_string()
}

fn is_sensitive_arg_value(arg: &str) -> bool {
    let lower = arg.to_ascii_lowercase();
    if lower.starts_with("sk-") || lower.starts_with("ghp_") || lower.starts_with("bearer ") {
        return true;
    }
    for key in [
        "key=",
        "token=",
        "secret=",
        "password=",
        "passwd=",
        "auth=",
        "apikey=",
        "api_key=",
    ] {
        if lower.contains(key) {
            return true;
        }
    }
    false
}

fn sanitize_command_preview(command: &str, args: &[String]) -> String {
    let bin_name = Path::new(command.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(command.trim());
    if args.is_empty() {
        return bin_name.to_owned();
    }
    let mut parts = vec![bin_name.to_owned()];
    let mut prev_flag_sensitive = false;
    for arg in args.iter().take(6) {
        let lower = arg.to_ascii_lowercase();
        if prev_flag_sensitive || is_sensitive_arg_value(arg) {
            parts.push(native_text!("[redacted]", "[已隐藏]").to_owned());
            prev_flag_sensitive = false;
        } else {
            prev_flag_sensitive = lower.starts_with('-')
                && (lower.contains("token")
                    || lower.contains("key")
                    || lower.contains("secret")
                    || lower.contains("password")
                    || lower.contains("auth"));
            let short: String = arg.chars().take(48).collect();
            parts.push(short);
        }
    }
    if args.len() > 6 {
        parts.push(native_format!("…(+{} arguments)", "…(+{} 参数)", args.len() - 6));
    }
    parts.join(" ")
}

fn parse_string_map(val: Option<&Value>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(obj) = val.and_then(|v| v.as_object()) else {
        return map;
    };
    for (k, v) in obj {
        if let Some(s) = v.as_str() {
            map.insert(k.clone(), s.to_owned());
        } else if v.is_number() || v.is_boolean() {
            map.insert(k.clone(), v.to_string());
        }
    }
    map
}

fn extract_mcp_servers_map(source: &McpSourceEntry, raw: &str) -> Result<serde_json::Map<String, Value>, String> {
    let use_toml = match source.format.trim().to_ascii_lowercase().as_str() {
        "toml" => true,
        "json" => false,
        _ => source.path.trim().to_ascii_lowercase().ends_with(".toml"),
    };
    if use_toml {
        return crate::mcp_toml::parse_toml_mcp_servers(raw);
    }
    let clean_raw = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let val: Value =
        serde_json::from_str(clean_raw).map_err(|e| native_format!("Invalid MCP JSON: {e}", "MCP 配置 JSON 格式无效: {e}"))?;
    let servers_obj = val
        .get("mcpServers")
        .or_else(|| val.get("servers"))
        .or_else(|| val.get("mcp"))
        .and_then(|v| v.as_object());
    Ok(servers_obj.cloned().unwrap_or_default())
}

fn push_source_error(out: &mut Vec<RawMcpServer>, source: &McpSourceEntry, err: String) {
    out.push(RawMcpServer {
        key: format!("{}::__error__", source.id),
        source_id: source.id.clone(),
        source_label: source.label.clone(),
        source_path: source.path.clone(),
        name: native_text!("(Configuration parsing failed)", "（配置文件解析失败）").to_owned(),
        transport: RawMcpTransport::Stdio {
            command: String::new(),
            args: Vec::new(),
            env: HashMap::new(),
            cwd: None,
        },
        enabled: false,
        config_disabled: false,
        config_error: Some(err),
        conflict: false,
        effective_tool_prefix: source.id.clone(),
    });
}

fn parse_mcp_servers_for_source(
    source: &McpSourceEntry,
    disabled_set: &HashSet<&str>,
) -> Vec<RawMcpServer> {
    let path = expand_tilde(&source.path);
    if !fs::metadata(&path).map(|m| m.is_file()).unwrap_or(false) {
        return Vec::new();
    }
    let Ok(meta) = fs::metadata(&path) else {
        return Vec::new();
    };
    if meta.len() > MAX_MCP_CONFIG_BYTES {
        let mut out = Vec::new();
        push_source_error(&mut out, source, native_text!("MCP configuration exceeds 512 KB", "MCP 配置文件超过 512KB 上限").to_owned());
        return out;
    }
    let raw = match fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) => {
            let mut out = Vec::new();
            push_source_error(&mut out, source, native_format!("Could not read MCP configuration: {e}", "读取 MCP 配置文件失败: {e}"));
            return out;
        }
    };
    let servers_map = match extract_mcp_servers_map(source, &raw) {
        Ok(m) => m,
        Err(e) => {
            let mut out = Vec::new();
            push_source_error(&mut out, source, e);
            return out;
        }
    };

    let mut names: Vec<&String> = servers_map.keys().collect();
    names.sort();

    let mut out = Vec::new();
    for name in names {
        let Some(obj) = servers_map[name].as_object() else {
            continue;
        };
        let explicit_disabled = obj
            .get("disabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let explicit_enabled = obj.get("enabled").and_then(|v| v.as_bool());
        let config_disabled = explicit_disabled || explicit_enabled == Some(false);
        let composite_key = format!("{}::{}", source.id, name);
        let enabled = !config_disabled
            && !disabled_set.contains(composite_key.as_str())
            && !disabled_set.contains(name.as_str());

        if let Some(url_raw) = obj
            .get("url")
            .or_else(|| obj.get("serverUrl"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let mut headers = parse_string_map(obj.get("headers"));
            for (k, v) in parse_string_map(obj.get("http_headers")) {
                headers.entry(k).or_insert(v);
            }
            let config_error = validate_mcp_http_url(url_raw).err();
            out.push(RawMcpServer {
                key: composite_key,
                source_id: source.id.clone(),
                source_label: source.label.clone(),
                source_path: source.path.clone(),
                name: name.clone(),
                transport: RawMcpTransport::Http {
                    url: url_raw.to_owned(),
                    headers,
                },
                enabled,
                config_disabled,
                config_error,
                conflict: false,
                effective_tool_prefix: name.clone(),
            });
            continue;
        }

        let (command, args) = if let Some(arr) = obj.get("command").and_then(|v| v.as_array()) {
            let items: Vec<String> = arr
                .iter()
                .filter_map(|item| item.as_str().map(str::trim))
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect();
            if let Some((head, tail)) = items.split_first() {
                (head.clone(), tail.to_vec())
            } else {
                (String::new(), Vec::new())
            }
        } else {
            let cmd = obj
                .get("command")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("")
                .to_owned();
            let a = obj
                .get("args")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|item| item.as_str().map(str::to_owned))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            (cmd, a)
        };

        let mut env_map = parse_string_map(obj.get("env"));
        for (k, v) in parse_string_map(obj.get("environment")) {
            env_map.entry(k).or_insert(v);
        }
        let cwd = obj
            .get("cwd")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let config_error = if command.is_empty() {
            Some(native_text!("Missing command or URL", "缺少 command 或 url 字段").to_owned())
        } else {
            None
        };
        out.push(RawMcpServer {
            key: composite_key,
            source_id: source.id.clone(),
            source_label: source.label.clone(),
            source_path: source.path.clone(),
            name: name.clone(),
            transport: RawMcpTransport::Stdio {
                command,
                args,
                env: env_map,
                cwd,
            },
            enabled,
            config_disabled,
            config_error,
            conflict: false,
            effective_tool_prefix: name.clone(),
        });
    }
    out
}

pub(crate) fn parse_mcp_servers_from_file(
    cfg: &ExtensionsConfig,
) -> Result<Vec<RawMcpServer>, String> {
    let sources = normalize_mcp_sources(cfg.mcp_sources.clone(), &cfg.mcp_config_path);
    let disabled_set: HashSet<&str> = cfg
        .disabled_mcp_servers
        .iter()
        .map(String::as_str)
        .collect();

    let mut out = Vec::new();
    for source in &sources {
        if !source.enabled {
            continue;
        }
        out.extend(parse_mcp_servers_for_source(source, &disabled_set));
    }

    let mut active_name_counts: HashMap<String, usize> = HashMap::new();
    for srv in &out {
        if srv.enabled && srv.config_error.is_none() {
            let lower = srv.name.to_ascii_lowercase();
            *active_name_counts.entry(lower).or_insert(0) += 1;
        }
    }
    for srv in &mut out {
        let lower = srv.name.to_ascii_lowercase();
        let has_conflict = srv.enabled
            && srv.config_error.is_none()
            && active_name_counts.get(&lower).copied().unwrap_or(0) > 1;
        srv.conflict = has_conflict;
        srv.effective_tool_prefix = if has_conflict {
            format!("{}__{}", srv.source_id, srv.name)
        } else {
            srv.name.clone()
        };
    }

    Ok(out)
}

pub(crate) fn summarize_mcp_server(raw: &RawMcpServer) -> McpServerSummary {
    match &raw.transport {
        RawMcpTransport::Stdio {
            command, args, env, ..
        } => {
            let mut env_keys: Vec<String> = env.keys().cloned().collect();
            env_keys.sort();
            McpServerSummary {
                key: raw.key.clone(),
                source_id: raw.source_id.clone(),
                source_label: raw.source_label.clone(),
                source_path: raw.source_path.clone(),
                name: raw.name.clone(),
                transport: "stdio".to_owned(),
                command_preview: if command.is_empty() {
                    None
                } else {
                    Some(sanitize_command_preview(command, args))
                },
                url_preview: None,
                env_key_names: env_keys,
                header_key_names: Vec::new(),
                enabled: raw.enabled,
                config_disabled: raw.config_disabled,
                config_error: raw.config_error.clone(),
                conflict: raw.conflict,
                effective_tool_prefix: raw.effective_tool_prefix.clone(),
            }
        }
        RawMcpTransport::Http { url, headers } => {
            let mut header_keys: Vec<String> = headers.keys().cloned().collect();
            header_keys.sort();
            McpServerSummary {
                key: raw.key.clone(),
                source_id: raw.source_id.clone(),
                source_label: raw.source_label.clone(),
                source_path: raw.source_path.clone(),
                name: raw.name.clone(),
                transport: "http".to_owned(),
                command_preview: None,
                url_preview: Some(sanitize_url_preview(url)),
                env_key_names: Vec::new(),
                header_key_names: header_keys,
                enabled: raw.enabled,
                config_disabled: raw.config_disabled,
                config_error: raw.config_error.clone(),
                conflict: raw.conflict,
                effective_tool_prefix: raw.effective_tool_prefix.clone(),
            }
        }
    }
}

#[tauri::command]
pub fn list_mcp_servers() -> Result<Vec<McpServerSummary>, String> {
    let cfg = load_extensions_config();
    let raw_list = parse_mcp_servers_from_file(&cfg)?;
    Ok(raw_list.iter().map(summarize_mcp_server).collect())
}

#[tauri::command]
pub async fn probe_mcp_server(server_name: String) -> Result<McpProbeResult, String> {
    let cfg = load_extensions_config();
    let raw_list = parse_mcp_servers_from_file(&cfg)?;
    let target = raw_list
        .iter()
        .find(|s| s.key == server_name)
        .or_else(|| raw_list.iter().find(|s| s.name == server_name))
        .cloned()
        .ok_or_else(|| native_format!("MCP server not found: {server_name}", "未在 MCP 配置中找到服务：{server_name}"))?;
    tauri::async_runtime::spawn_blocking(move || mcp_client::probe_server(&target))
        .await
        .map_err(|_| native_text!("MCP probe failed", "探测 MCP 服务任务异常").to_string())
}

#[tauri::command]
pub fn open_extension_path(
    app: AppHandle,
    target_kind: String,
    path_override: Option<String>,
) -> Result<String, String> {
    let cfg = load_extensions_config();
    let target: PathBuf = match target_kind.as_str() {
        "extensions_config" => {
            let p = default_extensions_config_path()?;
            if !p.exists() {
                save_extensions_config_to_path(&p, cfg)?;
            }
            p
        }
        "mcp_config" => {
            let default_raw = default_mcp_config_path_str();
            let req_raw = path_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&cfg.mcp_config_path);
            let allowed = req_raw.eq_ignore_ascii_case(&cfg.mcp_config_path)
                || cfg
                    .mcp_sources
                    .iter()
                    .any(|s| s.path.trim().eq_ignore_ascii_case(req_raw))
                || known_mcp_presets()
                    .iter()
                    .any(|(_, _, preset_path, _)| preset_path.eq_ignore_ascii_case(req_raw));
            if !allowed {
                return Err(native_text!("Only configured or standard MCP configuration files may be opened", "仅允许打开已配置或标准预设 MCP 配置文件").into());
            }
            let p = expand_tilde(req_raw);
            let default_p = expand_tilde(&default_raw);
            // Never auto-create or modify third-party Agent config files (Gemini / Codex / Claude / OpenCode).
            if !p.exists() && p == default_p {
                if let Some(parent) = p.parent() {
                    fs::create_dir_all(parent).map_err(|e| native_format!("Could not create folder: {e}", "创建目录失败: {e}"))?;
                }
                fs::write(&p, "{\n  \"mcpServers\": {}\n}\n")
                    .map_err(|e| native_format!("Could not create default MCP configuration: {e}", "创建默认 MCP 配置文件失败: {e}"))?;
            }
            if !p.exists() {
                return Err(native_format!("MCP configuration missing: {}", "MCP 配置文件不存在：{}", p.to_string_lossy()));
            }
            p
        }
        "skills_dir" => {
            let req_raw = path_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or(native_text!("Select a skills folder", "未指定 Skills 目录"))?;
            let allowed = cfg
                .skills_dirs
                .iter()
                .any(|d| d.trim().eq_ignore_ascii_case(req_raw))
                || matches!(
                    req_raw,
                    "~/.moonstone/skills" | "~/.mayflower/skills" | "~/.gemini/config/skills" | "~/.agents/skills"
                );
            if !allowed {
                return Err(native_text!("Only configured or standard skills folders may be opened", "仅允许打开已配置或标准通用 Skills 目录").into());
            }
            let p = expand_tilde(req_raw);
            let moonstone_skills = expand_tilde("~/.moonstone/skills");
            if !p.exists() && p == moonstone_skills {
                fs::create_dir_all(&p).map_err(|e| native_format!("Could not create skills folder: {e}", "创建 Skills 目录失败: {e}"))?;
            }
            if !fs::metadata(&p).map(|m| m.is_dir()).unwrap_or(false) {
                return Err(native_format!("Skills folder missing: {}", "Skills 目录不存在：{}", p.to_string_lossy()));
            }
            p
        }
        "agents_md" => {
            let req_raw = path_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(cfg.agents_md_path.trim());
            if req_raw.is_empty() {
                return Err(native_text!("No AGENTS.md path configured", "尚未配置 AGENTS.md 路径").into());
            }
            let allowed = req_raw.eq_ignore_ascii_case(cfg.agents_md_path.trim())
                || known_agents_md_presets()
                    .iter()
                    .any(|(_, preset_path)| preset_path.eq_ignore_ascii_case(req_raw));
            if !allowed {
                return Err(native_text!("Only configured or standard AGENTS.md files may be opened", "仅允许打开已配置或标准预设的 AGENTS.md 文件").into());
            }
            let p = expand_tilde(req_raw);
            let default_p = expand_tilde("~/.moonstone/AGENTS.md");
            if !p.exists() && p == default_p {
                if let Some(parent) = p.parent() {
                    fs::create_dir_all(parent).map_err(|e| native_format!("Could not create folder: {e}", "创建目录失败: {e}"))?;
                }
                fs::write(
                    &p,
                    "# AGENTS.md\n\n<!-- Write your global AI agent instructions here -->\n",
                )
                .map_err(|e| native_format!("Could not create AGENTS.md: {e}", "创建 AGENTS.md 失败: {e}"))?;
            }
            if !fs::metadata(&p).map(|m| m.is_file()).unwrap_or(false) {
                return Err(native_format!("AGENTS.md file missing: {}", "AGENTS.md 文件不存在：{}", p.to_string_lossy()));
            }
            p
        }
        _ => return Err(native_text!("Unknown extension path type", "未知的扩展路径类型").into()),
    };

    let target_str = target.to_string_lossy().into_owned();
    app.opener()
        .open_path(target_str.clone(), None::<&str>)
        .map_err(|e| native_format!("Could not open path: {e}", "无法打开路径: {e}"))?;
    Ok(target_str)
}

fn read_agents_md_entry(scope: &str, raw_path: &str, resolved: &Path) -> AgentsMdEntry {
    let resolved_str = resolved.to_string_lossy().into_owned();
    let Ok(meta) = fs::metadata(resolved) else {
        return AgentsMdEntry {
            scope: scope.to_owned(),
            path: raw_path.to_owned(),
            resolved_path: resolved_str,
            exists: false,
            char_count: 0,
            truncated: false,
            content: String::new(),
        };
    };
    if !meta.is_file() {
        return AgentsMdEntry {
            scope: scope.to_owned(),
            path: raw_path.to_owned(),
            resolved_path: resolved_str,
            exists: false,
            char_count: 0,
            truncated: false,
            content: String::new(),
        };
    }
    let Ok(bytes) = fs::read(resolved) else {
        return AgentsMdEntry {
            scope: scope.to_owned(),
            path: raw_path.to_owned(),
            resolved_path: resolved_str,
            exists: true,
            char_count: 0,
            truncated: false,
            content: String::new(),
        };
    };
    let max_bytes = MAX_SKILL_READ_BYTES as usize;
    let truncated = bytes.len() > max_bytes;
    let slice = if truncated { &bytes[..max_bytes] } else { &bytes[..] };
    let text = String::from_utf8_lossy(slice)
        .replace("\r\n", "\n")
        .trim_start_matches('\u{feff}')
        .trim()
        .to_owned();
    let char_count = text.chars().count();
    AgentsMdEntry {
        scope: scope.to_owned(),
        path: raw_path.to_owned(),
        resolved_path: resolved_str,
        exists: true,
        char_count,
        truncated,
        content: text,
    }
}

pub(crate) fn read_agents_md_with_config(
    cfg: &ExtensionsConfig,
    work_dir: Option<&str>,
) -> AgentsMdBundle {
    let global = {
        let trimmed = cfg.agents_md_path.trim();
        if trimmed.is_empty() {
            None
        } else {
            let resolved = expand_tilde(trimmed);
            Some(read_agents_md_entry("global", trimmed, &resolved))
        }
    };

    let project = if cfg.include_project_agents_md {
        work_dir
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|dir| {
                let base = expand_tilde(dir);
                if !base.is_dir() {
                    return None;
                }
                for name in ["AGENTS.md", "AGENT.md"] {
                    let cand = base.join(name);
                    if fs::metadata(&cand).map(|m| m.is_file()).unwrap_or(false) {
                        return Some(read_agents_md_entry("project", name, &cand));
                    }
                }
                None
            })
    } else {
        None
    };

    let mut sections = Vec::new();
    if cfg.agents_md_enabled {
        if let Some(ref g) = global {
            if !g.content.is_empty() {
                sections.push(format!("[Global AGENTS.md: {}]\n{}", g.path, g.content));
            }
        }
        if let Some(ref p) = project {
            if !p.content.is_empty() {
                sections.push(format!("[Project {}]\n{}", p.path, p.content));
            }
        }
    }

    AgentsMdBundle {
        enabled: cfg.agents_md_enabled,
        global,
        project,
        combined_content: sections.join("\n\n"),
    }
}

#[tauri::command]
pub fn read_agents_md(work_dir: Option<String>) -> Result<AgentsMdBundle, String> {
    let cfg = load_extensions_config();
    Ok(read_agents_md_with_config(&cfg, work_dir.as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!(
            "moonstone_ext_test_{tag}_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_yaml_frontmatter_single_and_folded_multiline() {
        let single =
            "---\nname: \"my-skill\"\ndescription: 'Quick check skill'\n---\n\n# Body\nDo step 1.";
        let (n1, d1, b1) = parse_skill_frontmatter(single);
        assert_eq!(n1.as_deref(), Some("my-skill"));
        assert_eq!(d1.as_deref(), Some("Quick check skill"));
        assert!(b1.starts_with("# Body"));

        let folded = "---\nname: agy-style\ndescription: >-\n  First line of description\n  second line here.\n---\nDetails here.";
        let (n2, d2, b2) = parse_skill_frontmatter(folded);
        assert_eq!(n2.as_deref(), Some("agy-style"));
        assert_eq!(
            d2.as_deref(),
            Some("First line of description second line here.")
        );
        assert_eq!(b2.trim(), "Details here.");
    }

    #[test]
    fn discovers_skills_with_project_precedence_and_reads_content() {
        let root = temp_dir("skills");
        let global_skills = root.join("global_skills");
        let proj_dir = root.join("proj");
        let proj_skills = proj_dir.join(".agents/skills");
        fs::create_dir_all(global_skills.join("shared-skill")).unwrap();
        fs::create_dir_all(global_skills.join("global-only")).unwrap();
        fs::create_dir_all(proj_skills.join("shared-skill")).unwrap();

        fs::write(
            global_skills.join("shared-skill/SKILL.md"),
            "---\nname: shared-skill\ndescription: Global version\n---\nGlobal body",
        )
        .unwrap();
        fs::write(
            global_skills.join("global-only/SKILL.md"),
            "---\nname: global-only\ndescription: Only global\n---\nGlobal only body",
        )
        .unwrap();
        fs::write(
            proj_skills.join("shared-skill/SKILL.md"),
            "---\nname: shared-skill\ndescription: Project version\n---\nProject body",
        )
        .unwrap();

        let cfg = ExtensionsConfig {
            skills_dirs: vec![global_skills.to_string_lossy().into_owned()],
            disabled_skills: vec!["global-only".to_owned()],
            ..ExtensionsConfig::default()
        };
        let list = discover_skills_with_paths(&cfg, Some(&proj_dir.to_string_lossy()));
        assert_eq!(list.len(), 2);
        let shared = list.iter().find(|(s, _)| s.name == "shared-skill").unwrap();
        assert_eq!(shared.0.scope, "project");
        assert_eq!(shared.0.description, "Project version");
        assert!(shared.0.enabled);

        let disabled = list.iter().find(|(s, _)| s.name == "global-only").unwrap();
        assert!(!disabled.0.enabled);

        let content =
            read_skill_from_config(&cfg, "shared-skill", Some(&proj_dir.to_string_lossy()))
                .unwrap();
        assert_eq!(content.content, "Project body");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_mcp_config_and_redacts_secrets_from_summary() {
        let root = temp_dir("mcp");
        let mcp_file = root.join("mcp_config.json");
        fs::write(
            &mcp_file,
            r#"{
              "mcpServers": {
                "local-db": {
                  "command": "npx",
                  "args": ["-y", "sqlite-mcp", "--token", "secret_arg_123"],
                  "env": {
                    "DB_API_KEY": "real_secret_value_should_never_leak",
                    "ENV_NAME": "prod"
                  }
                },
                "remote-mcp": {
                  "url": "https://mcp.example.com/mcp?secret=bad_query",
                  "headers": {
                    "Authorization": "Bearer real_bearer_secret_999"
                  }
                },
                "off-srv": {
                  "command": "node",
                  "disabled": true
                }
              }
            }"#,
        )
        .unwrap();

        let cfg = ExtensionsConfig {
            mcp_config_path: mcp_file.to_string_lossy().into_owned(),
            ..ExtensionsConfig::default()
        };
        let raw = parse_mcp_servers_from_file(&cfg).unwrap();
        assert_eq!(raw.len(), 3);
        let summaries: Vec<McpServerSummary> = raw.iter().map(summarize_mcp_server).collect();
        let json_out = serde_json::to_string(&summaries).unwrap();

        assert!(!json_out.contains("real_secret_value_should_never_leak"));
        assert!(!json_out.contains("real_bearer_secret_999"));
        assert!(!json_out.contains("secret_arg_123"));
        assert!(!json_out.contains("bad_query"));
        assert!(json_out.contains("DB_API_KEY"));
        assert!(json_out.contains("Authorization"));

        let off = summaries.iter().find(|s| s.name == "off-srv").unwrap();
        assert!(!off.enabled);
        assert!(off.config_disabled);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn aggregates_multiple_sources_toml_opencode_and_resolves_conflicts() {
        let root = temp_dir("multi_mcp");
        let gemini_file = root.join("gemini_mcp.json");
        let codex_file = root.join("codex.toml");
        let opencode_file = root.join("opencode.json");

        fs::write(
            &gemini_file,
            r#"{
              "mcpServers": {
                "shared": { "command": "npx", "args": ["gemini-shared"] },
                "only_gem": { "command": "npx", "args": ["g-only"] }
              }
            }"#,
        )
        .unwrap();
        fs::write(
            &codex_file,
            r#"
[mcp_servers.shared]
command = 'C:\Tools\codex-shared.exe'
env = { CODEX_SECRET = "should_never_cross_ipc" }

[mcp_servers.codex_only]
url = "https://mcp.codex.test/rpc"

[mcp_servers.codex_only.http_headers]
X-Api-Key = "codex_header_secret_999"
"#,
        )
        .unwrap();
        fs::write(
            &opencode_file,
            r#"{
              "mcp": {
                "oc_local": {
                  "type": "local",
                  "command": ["uvx", "mcp-oc"],
                  "environment": { "OC_TOKEN": "oc_secret_777" }
                }
              }
            }"#,
        )
        .unwrap();

        let cfg = sanitize_config(ExtensionsConfig {
            mcp_sources: vec![
                McpSourceEntry {
                    id: "gemini".to_owned(),
                    label: "Gemini".to_owned(),
                    path: gemini_file.to_string_lossy().into_owned(),
                    format: "json".to_owned(),
                    enabled: true,
                },
                McpSourceEntry {
                    id: "codex".to_owned(),
                    label: "Codex".to_owned(),
                    path: codex_file.to_string_lossy().into_owned(),
                    format: "toml".to_owned(),
                    enabled: true,
                },
                McpSourceEntry {
                    id: "opencode".to_owned(),
                    label: "OpenCode".to_owned(),
                    path: opencode_file.to_string_lossy().into_owned(),
                    format: "json".to_owned(),
                    enabled: true,
                },
            ],
            disabled_mcp_servers: vec!["gemini::only_gem".to_owned()],
            ..ExtensionsConfig::default()
        });

        let raw = parse_mcp_servers_from_file(&cfg).unwrap();
        assert_eq!(raw.len(), 5);

        let gem_shared = raw.iter().find(|s| s.key == "gemini::shared").unwrap();
        let codex_shared = raw.iter().find(|s| s.key == "codex::shared").unwrap();
        assert!(gem_shared.conflict);
        assert!(codex_shared.conflict);
        assert_eq!(gem_shared.effective_tool_prefix, "gemini__shared");
        assert_eq!(codex_shared.effective_tool_prefix, "codex__shared");

        let only_gem = raw.iter().find(|s| s.key == "gemini::only_gem").unwrap();
        assert!(!only_gem.enabled);

        let oc_local = raw.iter().find(|s| s.key == "opencode::oc_local").unwrap();
        assert!(oc_local.enabled);
        assert!(!oc_local.conflict);

        let summaries: Vec<McpServerSummary> = raw.iter().map(summarize_mcp_server).collect();
        let json_out = serde_json::to_string(&summaries).unwrap();
        assert!(!json_out.contains("should_never_cross_ipc"));
        assert!(!json_out.contains("codex_header_secret_999"));
        assert!(!json_out.contains("oc_secret_777"));
        assert!(json_out.contains("CODEX_SECRET"));
        assert!(json_out.contains("X-Api-Key"));
        assert!(json_out.contains("OC_TOKEN"));

        // Disabling one side of conflict clears conflict on the surviving server
        let mut cfg_single = cfg.clone();
        cfg_single.disabled_mcp_servers.push("codex::shared".to_owned());
        let raw_single = parse_mcp_servers_from_file(&cfg_single).unwrap();
        let gem_after = raw_single.iter().find(|s| s.key == "gemini::shared").unwrap();
        assert!(!gem_after.conflict);
        assert_eq!(gem_after.effective_tool_prefix, "shared");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn migrates_legacy_mcp_config_path_into_mcp_sources() {
        let cfg = sanitize_config(ExtensionsConfig {
            mcp_config_path: "~/.codex/config.toml".to_owned(),
            ..ExtensionsConfig::default()
        });
        assert_eq!(cfg.mcp_sources.len(), 1);
        assert_eq!(cfg.mcp_sources[0].id, "codex");
        assert_eq!(cfg.mcp_sources[0].format, "toml");
        assert!(cfg.mcp_sources[0].enabled);
    }

    #[test]
    fn reads_global_and_project_agents_md_and_respects_flags() {
        let root = temp_dir("agents_md");
        let global_file = root.join("GLOBAL_AGENTS.md");
        let project_dir = root.join("proj");
        fs::create_dir_all(&project_dir).unwrap();
        fs::write(&global_file, "# Global Rule\nAlways use UTF-8.").unwrap();
        fs::write(project_dir.join("AGENTS.md"), "# Project Rule\nKeep minimal diff.").unwrap();

        let cfg = ExtensionsConfig {
            agents_md_enabled: true,
            agents_md_path: global_file.to_string_lossy().into_owned(),
            include_project_agents_md: true,
            ..ExtensionsConfig::default()
        };
        let bundle = read_agents_md_with_config(&cfg, Some(&project_dir.to_string_lossy()));
        assert!(bundle.enabled);
        assert!(bundle.global.as_ref().is_some_and(|g| g.exists && g.content.contains("UTF-8")));
        assert!(bundle.project.as_ref().is_some_and(|p| p.exists && p.content.contains("minimal diff")));
        assert!(bundle.combined_content.contains("Always use UTF-8."));
        assert!(bundle.combined_content.contains("Keep minimal diff."));

        let disabled_cfg = ExtensionsConfig {
            agents_md_enabled: false,
            ..cfg
        };
        let disabled_bundle =
            read_agents_md_with_config(&disabled_cfg, Some(&project_dir.to_string_lossy()));
        assert!(!disabled_bundle.enabled);
        assert!(disabled_bundle.combined_content.is_empty());

        let _ = fs::remove_dir_all(&root);
    }
}
