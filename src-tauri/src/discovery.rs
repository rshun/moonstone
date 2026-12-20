use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const DEFAULT_LOG_TAIL_BYTES: usize = 32 * 1024;
const MAX_LOG_TAIL_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstanceRecord {
    pub id: String,
    #[serde(default)]
    pub engine: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub bot_handle: String,
    #[serde(default)]
    pub dir: String,
    #[serde(default)]
    pub exe_path: String,
    #[serde(default)]
    pub env_path: String,
    #[serde(default)]
    pub data_dir: String,
    #[serde(default)]
    pub log_path: String,
    #[serde(default)]
    pub listen: String,
    #[serde(default)]
    pub auto_start: bool,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstancesManifest {
    #[serde(default)]
    pub schema_version: i32,
    #[serde(default)]
    pub install_root: String,
    #[serde(default)]
    pub group_bus_dir: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub instances: Vec<InstanceRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DiscoveredLocalBot {
    pub id: String,
    pub engine: String,
    pub display_name: String,
    pub bot_handle: String,
    pub dir: String,
    pub exe_path: String,
    pub env_path: String,
    pub data_dir: String,
    pub log_path: String,
    pub host: String,
    pub port: u16,
    pub token: String,
    pub auto_start: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DiscoveredAiProject {
    pub name: String,
    pub work_dir: String,
    pub icon: String,
    pub sources: Vec<String>,
    pub stack_tags: Vec<String>,
    pub suggested_background: String,
}

/// Resolves the well-known `instances.json` discovery manifest path matching `agent-bot`:
/// - Windows: `%LOCALAPPDATA%\AgentBot\instances.json`
/// - Linux / macOS: `~/.local/share/agent-bot-instances/instances.json`
pub fn default_manifest_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(lad) = std::env::var("LOCALAPPDATA") {
            let trimmed = lad.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("AgentBot").join("instances.json");
            }
        }
        if let Ok(home) = std::env::var("USERPROFILE") {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join("AppData")
                    .join("Local")
                    .join("AgentBot")
                    .join("instances.json");
            }
        }
        PathBuf::from(r"C:\AgentBot\instances.json")
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join(".local")
                    .join("share")
                    .join("agent-bot-instances")
                    .join("instances.json");
            }
        }
        std::env::temp_dir()
            .join("agent-bot-instances")
            .join("instances.json")
    }
}

/// Parses `.env` text following the `agent-bot` contract:
/// ignores blank lines and `#` comments, strips optional `export ` prefix,
/// splits on first `=`, and trims surrounding whitespace and matching quotes.
pub fn parse_dotenv_map(raw: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let content = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    for raw_line in content.lines() {
        let mut line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("export ") {
            line = rest.trim_start();
        } else if let Some(rest) = line.strip_prefix("export\t") {
            line = rest.trim_start();
        }
        let Some((raw_key, raw_val)) = line.split_once('=') else {
            continue;
        };
        let key = raw_key.trim();
        if key.is_empty() {
            continue;
        }
        let mut val = raw_val.trim();
        if val.len() >= 2
            && ((val.starts_with('"') && val.ends_with('"'))
                || (val.starts_with('\'') && val.ends_with('\'')))
        {
            val = &val[1..val.len() - 1];
        }
        out.insert(key.to_string(), val.to_string());
    }
    out
}

/// Parses and validates a loopback `host:port` string.
/// Strictly permits only `127.0.0.1` or `localhost` (normalized to `127.0.0.1`).
pub fn parse_loopback_listen(addr: &str) -> Result<(String, u16), String> {
    let trimmed = addr.trim();
    if trimmed.is_empty() {
        return Err("listen address is empty".to_string());
    }
    let Some((raw_host, raw_port)) = trimmed.rsplit_once(':') else {
        return Err(format!("listen address must be host:port (got {trimmed})"));
    };
    let host = raw_host.trim();
    if !host.eq_ignore_ascii_case("127.0.0.1") && !host.eq_ignore_ascii_case("localhost") {
        return Err(format!(
            "only 127.0.0.1 or localhost is permitted for local desktop bots (got {host})"
        ));
    }
    let port: u16 = raw_port
        .trim()
        .parse()
        .map_err(|_| format!("invalid port in listen address: {trimmed}"))?;
    if port == 0 {
        return Err("port must be greater than 0".to_string());
    }
    Ok(("127.0.0.1".to_string(), port))
}

fn load_manifest_from(manifest_path: &Path) -> Result<Option<InstancesManifest>, String> {
    if !manifest_path.is_file() {
        return Ok(None);
    }
    let raw = fs::read_to_string(manifest_path)
        .map_err(|e| format!("read instances.json ({}) failed: {e}", manifest_path.display()))?;
    let clean = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let parsed: InstancesManifest = serde_json::from_str(clean)
        .map_err(|e| format!("parse instances.json ({}) failed: {e}", manifest_path.display()))?;
    Ok(Some(parsed))
}

fn canonical_match_key(path: &Path) -> Option<String> {
    let canon = fs::canonicalize(path).ok()?;
    #[cfg(target_os = "windows")]
    {
        Some(canon.to_string_lossy().to_lowercase())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Some(canon.to_string_lossy().to_string())
    }
}

fn paths_refer_to_same_existing(a: &Path, b: &Path) -> bool {
    match (canonical_match_key(a), canonical_match_key(b)) {
        (Some(ka), Some(kb)) => ka == kb,
        _ => false,
    }
}

///Matches a potentially not-yet-created file (such as `bot.log` before first boot)
/// by canonicalizing existing parent directories and comparing the exact file name.
fn paths_refer_to_same_file_or_pending(candidate: &Path, registered: &Path) -> bool {
    if paths_refer_to_same_existing(candidate, registered) {
        return true;
    }
    let (Some(cand_name), Some(reg_name)) = (candidate.file_name(), registered.file_name()) else {
        return false;
    };
    #[cfg(target_os = "windows")]
    let same_name = cand_name
        .to_string_lossy()
        .eq_ignore_ascii_case(&reg_name.to_string_lossy());
    #[cfg(not(target_os = "windows"))]
    let same_name = cand_name == reg_name;

    if !same_name {
        return false;
    }
    let (Some(cand_parent), Some(reg_parent)) = (candidate.parent(), registered.parent()) else {
        return false;
    };
    paths_refer_to_same_existing(cand_parent, reg_parent)
}

fn find_whitelisted_exe_instance<'a>(
    manifest: &'a InstancesManifest,
    exe_path: &str,
    work_dir: &str,
) -> Result<&'a InstanceRecord, String> {
    let req_exe = Path::new(exe_path.trim());
    let req_dir = Path::new(work_dir.trim());
    if !req_exe.is_file() {
        return Err(format!("bot executable not found: {}", req_exe.display()));
    }
    if !req_dir.is_dir() {
        return Err(format!("bot working directory not found: {}", req_dir.display()));
    }
    manifest
        .instances
        .iter()
        .find(|rec| {
            !rec.exe_path.trim().is_empty()
                && !rec.dir.trim().is_empty()
                && paths_refer_to_same_existing(req_exe, Path::new(rec.exe_path.trim()))
                && paths_refer_to_same_existing(req_dir, Path::new(rec.dir.trim()))
        })
        .ok_or_else(|| {
            "security check failed: target executable or working directory is not registered in instances.json"
                .to_string()
        })
}

pub fn discover_bots_from_manifest(manifest_path: &Path) -> Result<Vec<DiscoveredLocalBot>, String> {
    let Some(manifest) = load_manifest_from(manifest_path)? else {
        return Ok(Vec::new());
    };

    let mut discovered = Vec::new();
    for rec in manifest.instances {
        let exe_trimmed = rec.exe_path.trim();
        let env_trimmed = rec.env_path.trim();
        let dir_trimmed = rec.dir.trim();
        if exe_trimmed.is_empty() || env_trimmed.is_empty() {
            continue;
        }
        let exe_p = Path::new(exe_trimmed);
        let env_p = Path::new(env_trimmed);
        if !exe_p.is_file() || !env_p.is_file() {
            continue;
        }
        let Ok(env_raw) = fs::read_to_string(env_p) else {
            continue;
        };
        let env_map = parse_dotenv_map(&env_raw);
        let Some(token) = env_map
            .get("DESKTOP_TOKEN")
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
        else {
            continue;
        };

        let listen_raw = env_map
            .get("DESKTOP_LISTEN")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| rec.listen.trim());

        let Ok((host, port)) = parse_loopback_listen(listen_raw) else {
            continue;
        };

        let effective_dir = if !dir_trimmed.is_empty() {
            dir_trimmed.to_string()
        } else {
            exe_p
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default()
        };

        let display_name = if !rec.display_name.trim().is_empty() {
            rec.display_name.trim().to_string()
        } else if !rec.id.trim().is_empty() {
            rec.id.trim().to_string()
        } else {
            format!("Bot-{port}")
        };

        let bot_handle = if !rec.bot_handle.trim().is_empty() {
            rec.bot_handle.trim().trim_start_matches('@').to_lowercase()
        } else {
            rec.id.trim().to_lowercase()
        };

        discovered.push(DiscoveredLocalBot {
            id: rec.id.trim().to_string(),
            engine: rec.engine.trim().to_lowercase(),
            display_name,
            bot_handle,
            dir: effective_dir,
            exe_path: exe_trimmed.to_string(),
            env_path: env_trimmed.to_string(),
            data_dir: rec.data_dir.trim().to_string(),
            log_path: rec.log_path.trim().to_string(),
            host,
            port,
            token,
            auto_start: rec.auto_start,
            updated_at: rec.updated_at.trim().to_string(),
        });
    }

    Ok(discovered)
}

pub fn start_bot_with_manifest(
    manifest_path: &Path,
    exe_path: &str,
    work_dir: &str,
) -> Result<(), String> {
    let manifest = load_manifest_from(manifest_path)?
        .ok_or_else(|| "instances.json not found on this machine".to_string())?;
    let rec = find_whitelisted_exe_instance(&manifest, exe_path, work_dir)?;

    let mut cmd = Command::new(rec.exe_path.trim());
    cmd.current_dir(rec.dir.trim())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn()
        .map_err(|e| format!("failed to launch local bot process: {e}"))?;
    Ok(())
}

pub fn update_manifest_autostart_flag(
    manifest_path: &Path,
    exe_path: &Path,
    enable: bool,
) -> Result<(), String> {
    let raw = fs::read_to_string(manifest_path)
        .map_err(|e| format!("read instances.json for update: {e}"))?;
    let clean = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let mut root: serde_json::Value =
        serde_json::from_str(clean).map_err(|e| format!("parse instances.json Value: {e}"))?;

    let now = Utc::now().to_rfc3339();
    if let Some(obj) = root.as_object_mut() {
        obj.insert("updated_at".to_string(), serde_json::Value::String(now.clone()));
        if let Some(arr) = obj.get_mut("instances").and_then(|v| v.as_array_mut()) {
            for item in arr.iter_mut() {
                let matched = item
                    .get("exe_path")
                    .and_then(|v| v.as_str())
                    .map(|s| paths_refer_to_same_existing(exe_path, Path::new(s.trim())))
                    .unwrap_or(false);
                if matched {
                    if let Some(item_obj) = item.as_object_mut() {
                        item_obj.insert("auto_start".to_string(), serde_json::Value::Bool(enable));
                        item_obj.insert(
                            "updated_at".to_string(),
                            serde_json::Value::String(now.clone()),
                        );
                    }
                }
            }
        }
    }

    let serialized = serde_json::to_string_pretty(&root)
        .map_err(|e| format!("serialize instances.json: {e}"))?;
    let tmp_path = manifest_path.with_extension(format!("json.{}.tmp", std::process::id()));
    fs::write(&tmp_path, serialized.as_bytes())
        .map_err(|e| format!("write temporary instances.json: {e}"))?;
    fs::rename(&tmp_path, manifest_path)
        .map_err(|e| format!("atomic replace instances.json: {e}"))?;
    Ok(())
}

pub fn set_bot_autostart_with_manifest(
    manifest_path: &Path,
    exe_path: &str,
    work_dir: &str,
    enable: bool,
) -> Result<bool, String> {
    let manifest = load_manifest_from(manifest_path)?
        .ok_or_else(|| "instances.json not found on this machine".to_string())?;
    let rec = find_whitelisted_exe_instance(&manifest, exe_path, work_dir)?;

    let action = if enable { "on" } else { "off" };
    let mut cmd = Command::new(rec.exe_path.trim());
    cmd.args(["autostart", action])
        .current_dir(rec.dir.trim())
        .stdin(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd
        .output()
        .map_err(|e| format!("run autostart {action} failed: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            format!("exit status {}", output.status)
        };
        return Err(format!("autostart {action} failed: {detail}"));
    }

    // Best-effort atomic sync back into instances.json
    let _ = update_manifest_autostart_flag(manifest_path, Path::new(rec.exe_path.trim()), enable);
    Ok(enable)
}

pub fn read_bot_log_with_manifest(
    manifest_path: &Path,
    log_path: &str,
    tail_bytes: Option<usize>,
) -> Result<String, String> {
    let manifest = load_manifest_from(manifest_path)?
        .ok_or_else(|| "instances.json not found on this machine".to_string())?;
    let req_log = Path::new(log_path.trim());
    if log_path.trim().is_empty() {
        return Err("log_path must not be empty".to_string());
    }

    let rec = manifest
        .instances
        .iter()
        .find(|item| {
            !item.log_path.trim().is_empty()
                && paths_refer_to_same_file_or_pending(req_log, Path::new(item.log_path.trim()))
        })
        .ok_or_else(|| {
            "security check failed: log_path is not registered in instances.json".to_string()
        })?;

    let target_log = Path::new(rec.log_path.trim());
    if !target_log.is_file() {
        return Ok(String::new());
    }

    let limit = tail_bytes
        .unwrap_or(DEFAULT_LOG_TAIL_BYTES)
        .clamp(1024, MAX_LOG_TAIL_BYTES);

    let mut file = File::open(target_log).map_err(|e| format!("open bot log failed: {e}"))?;
    let total_len = file
        .metadata()
        .map_err(|e| format!("stat bot log failed: {e}"))?
        .len();

    let truncated = total_len > limit as u64;
    if truncated {
        file.seek(SeekFrom::End(-(limit as i64)))
            .map_err(|e| format!("seek bot log failed: {e}"))?;
    }

    let mut buf = Vec::with_capacity(limit.min(total_len as usize));
    file.read_to_end(&mut buf)
        .map_err(|e| format!("read bot log failed: {e}"))?;

    // Skip partial leading UTF-8 continuation bytes when slicing from mid-file
    let mut start = 0;
    if truncated {
        while start < buf.len() && (buf[start] & 0b1100_0000) == 0b1000_0000 {
            start += 1;
        }
    }

    Ok(String::from_utf8_lossy(&buf[start..]).to_string())
}

fn user_home_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(home) = std::env::var("USERPROFILE") {
            let t = home.trim();
            if !t.is_empty() {
                return Some(PathBuf::from(t));
            }
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let t = home.trim();
        if !t.is_empty() {
            return Some(PathBuf::from(t));
        }
    }
    None
}

struct AiProjectAccum {
    name_hint: Option<String>,
    clean_dir: String,
    sources: BTreeSet<String>,
}

fn register_ai_project_candidate(
    acc: &mut HashMap<String, AiProjectAccum>,
    raw_dir: &Path,
    name_hint: Option<&str>,
    source: &str,
) {
    if !raw_dir.is_dir() {
        return;
    }
    let lossy = raw_dir.to_string_lossy();
    // Skip temporary agent worktrees and OS temp directories
    if lossy.contains("--claude-worktrees-")
        || lossy.contains(".claude\\worktrees\\")
        || lossy.contains(".claude/worktrees/")
    {
        return;
    }
    let Some(key) = canonical_match_key(raw_dir) else {
        return;
    };
    let clean_str = raw_dir.to_string_lossy().trim().to_string();
    let entry = acc.entry(key).or_insert_with(|| AiProjectAccum {
        name_hint: None,
        clean_dir: clean_str,
        sources: BTreeSet::new(),
    });
    if entry.name_hint.is_none() {
        if let Some(nh) = name_hint.map(str::trim).filter(|s| !s.is_empty()) {
            entry.name_hint = Some(nh.to_string());
        }
    }
    entry.sources.insert(source.to_string());
}

fn inspect_project_stack(dir: &Path) -> (String, Vec<String>) {
    let mut tags = Vec::new();
    let mut primary_icon: Option<&str> = None;

    if dir.join("src-tauri").is_dir() {
        tags.push("Tauri".to_string());
        primary_icon = Some("⛵");
    }
    if dir.join("Cargo.toml").is_file() {
        tags.push("Rust".to_string());
        if primary_icon.is_none() {
            primary_icon = Some("🦀");
        }
    }
    if dir.join("go.mod").is_file() {
        tags.push("Go".to_string());
        if primary_icon.is_none() {
            primary_icon = Some("⚙️");
        }
    }
    if dir.join("package.json").is_file() {
        tags.push("Node / Web".to_string());
        if primary_icon.is_none() {
            primary_icon = Some("🌐");
        }
    }
    if dir.join("pyproject.toml").is_file() || dir.join("requirements.txt").is_file() {
        tags.push("Python".to_string());
        if primary_icon.is_none() {
            primary_icon = Some("🐍");
        }
    }
    if dir.join("pom.xml").is_file() || dir.join("build.gradle").is_file() {
        tags.push("Java".to_string());
        if primary_icon.is_none() {
            primary_icon = Some("☕");
        }
    }
    if dir.join("CLAUDE.md").is_file() {
        tags.push("CLAUDE.md".to_string());
    }
    if dir.join("AGENTS.md").is_file() {
        tags.push("AGENTS.md".to_string());
    }
    if dir.join(".agents").is_dir() || dir.join(".claude").is_dir() {
        tags.push("AI Skills".to_string());
    }
    if dir.join(".git").exists() {
        tags.push("Git".to_string());
    }

    let icon = primary_icon
        .unwrap_or(if tags.iter().any(|t| t == "CLAUDE.md" || t == "AGENTS.md" || t == "AI Skills") {
            "🤖"
        } else {
            "📁"
        })
        .to_string();

    (icon, tags)
}

fn scan_claude_projects_dir(claude_projects_dir: &Path, acc: &mut HashMap<String, AiProjectAccum>) {
    let Ok(entries) = fs::read_dir(claude_projects_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let sub_path = entry.path();
        if !sub_path.is_dir() {
            continue;
        }
        let sub_name = entry.file_name().to_string_lossy().to_string();
        if sub_name.contains("--claude-worktrees-") {
            continue;
        }
        let Ok(files) = fs::read_dir(&sub_path) else {
            continue;
        };
        let mut found_cwd = false;
        for f in files.flatten() {
            let fp = f.path();
            if fp.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Ok(file) = File::open(&fp) else {
                continue;
            };
            let reader = BufReader::new(file);
            for line in reader.lines().take(15).flatten() {
                let trimmed = line.trim();
                if !trimmed.contains("\"cwd\"") {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
                    if let Some(cwd) = val.get("cwd").and_then(|v| v.as_str()) {
                        register_ai_project_candidate(acc, Path::new(cwd), None, "Claude Code");
                        found_cwd = true;
                        break;
                    }
                }
            }
            if found_cwd {
                break;
            }
        }
    }
}

fn scan_codex_dir(codex_dir: &Path, acc: &mut HashMap<String, AiProjectAccum>) {
    let global_state_path = codex_dir.join(".codex-global-state.json");
    if global_state_path.is_file() {
        if let Ok(raw) = fs::read_to_string(&global_state_path) {
            let clean = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
            if let Ok(root) = serde_json::from_str::<serde_json::Value>(clean) {
                if let Some(obj) = root.as_object() {
                    if let Some(lp) = obj.get("local-projects").and_then(|v| v.as_object()) {
                        for item in lp.values() {
                            let name_hint = item.get("name").and_then(|v| v.as_str());
                            if let Some(paths) = item.get("rootPaths").and_then(|v| v.as_array()) {
                                for p in paths.iter().filter_map(|v| v.as_str()) {
                                    register_ai_project_candidate(acc, Path::new(p), name_hint, "Codex");
                                }
                            }
                        }
                    }
                    for (k, v) in obj {
                        if k.contains("saved-workspace-roots") || k.contains("active-workspace-roots") {
                            if let Some(arr) = v.as_array() {
                                for p in arr.iter().filter_map(|x| x.as_str()) {
                                    register_ai_project_candidate(acc, Path::new(p), None, "Codex");
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Also inspect `[projects."..."]` section headers in config.toml without reading any secret values
    let config_toml_path = codex_dir.join("config.toml");
    if config_toml_path.is_file() {
        if let Ok(raw) = fs::read_to_string(&config_toml_path) {
            for line in raw.lines() {
                let t = line.trim();
                if let Some(rest) = t.strip_prefix("[projects.\"") {
                    if let Some(end_idx) = rest.rfind("\"]") {
                        let unescaped = rest[..end_idx].replace("\\\\", "\\");
                        register_ai_project_candidate(acc, Path::new(&unescaped), None, "Codex");
                    }
                }
            }
        }
    }
}

fn scan_workspace_parent_dir(parent_dir: &Path, acc: &mut HashMap<String, AiProjectAccum>) {
    if !parent_dir.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(parent_dir) else {
        return;
    };
    const MARKERS: &[&str] = &[
        ".git",
        "CLAUDE.md",
        "AGENTS.md",
        ".agent_context.md",
        ".agents",
        ".claude",
        "package.json",
        "Cargo.toml",
        "go.mod",
        "pyproject.toml",
        "pom.xml",
    ];
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name.eq_ignore_ascii_case("node_modules") || name.eq_ignore_ascii_case("target") {
            continue;
        }
        if MARKERS.iter().any(|m| p.join(m).exists()) {
            register_ai_project_candidate(acc, &p, None, native_text!("Source folder scan", "代码目录扫描"));
        }
    }
}

pub fn discover_ai_projects_from_roots(
    home_dir: Option<&Path>,
    extra_scan_dir: Option<&Path>,
) -> Vec<DiscoveredAiProject> {
    let mut acc: HashMap<String, AiProjectAccum> = HashMap::new();

    if let Some(home) = home_dir {
        scan_claude_projects_dir(&home.join(".claude").join("projects"), &mut acc);
        scan_codex_dir(&home.join(".codex"), &mut acc);
    }
    if let Some(extra) = extra_scan_dir {
        scan_workspace_parent_dir(extra, &mut acc);
    }

    let mut out: Vec<DiscoveredAiProject> = acc
        .into_values()
        .map(|item| {
            let path_obj = Path::new(&item.clean_dir);
            let fallback_name = path_obj
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| item.clean_dir.clone());
            let name = item.name_hint.unwrap_or(fallback_name);
            let (icon, stack_tags) = inspect_project_stack(path_obj);
            let sources: Vec<String> = item.sources.into_iter().collect();
            let suggested_background = if stack_tags.is_empty() {
                native_format!("Local project imported from {}.", "从 {} 导入的本地工作项目。", sources.join(" / "))
            } else {
                native_format!(
                    "Local project imported from {} (detected: {}).", "从 {} 导入的本地工作项目（检测到：{}）。",
                    sources.join(" / "),
                    stack_tags.join("、")
                )
            };
            DiscoveredAiProject {
                name,
                work_dir: item.clean_dir,
                icon,
                sources,
                stack_tags,
                suggested_background,
            }
        })
        .collect();

    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

pub fn discover_local_ai_projects(extra_scan_dir: Option<&str>) -> Result<Vec<DiscoveredAiProject>, String> {
    let home = user_home_dir();
    let extra = extra_scan_dir
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    Ok(discover_ai_projects_from_roots(
        home.as_deref(),
        extra.as_deref(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_test_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join("moonstone_discovery_tests").join(format!(
            "{}_{}_{}",
            tag,
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parse_dotenv_handles_comments_exports_and_quotes() {
        let sample = "\u{feff}# comment line\n\nDESKTOP_LISTEN = \"127.0.0.1:18791\"\nexport DESKTOP_TOKEN='your_local_desktop_token_here'\nOTHER_KEY=plain_value\n";
        let map = parse_dotenv_map(sample);
        assert_eq!(
            map.get("DESKTOP_LISTEN").map(String::as_str),
            Some("127.0.0.1:18791")
        );
        assert_eq!(
            map.get("DESKTOP_TOKEN").map(String::as_str),
            Some("your_local_desktop_token_here")
        );
        assert_eq!(map.get("OTHER_KEY").map(String::as_str), Some("plain_value"));
    }

    #[test]
    fn parse_loopback_listen_rejects_non_loopback_hosts() {
        assert_eq!(
            parse_loopback_listen("127.0.0.1:18791").unwrap(),
            ("127.0.0.1".to_string(), 18791)
        );
        assert_eq!(
            parse_loopback_listen("localhost:18792").unwrap(),
            ("127.0.0.1".to_string(), 18792)
        );
        assert!(parse_loopback_listen("0.0.0.0:18791").is_err());
        assert!(parse_loopback_listen("192.168.1.10:18791").is_err());
    }

    #[test]
    fn discover_and_whitelist_security_checks_work() {
        let root = make_test_dir("discover");
        let bot_dir = root.join("codex-bot");
        let data_dir = bot_dir.join("data");
        fs::create_dir_all(&data_dir).unwrap();

        let exe_path = bot_dir.join("codex-bot-stub.exe");
        let env_path = bot_dir.join(".env");
        let log_path = data_dir.join("bot.log");
        let outside_file = root.join("unregistered.txt");

        fs::write(&exe_path, b"stub").unwrap();
        fs::write(
            &env_path,
            "DESKTOP_LISTEN=localhost:18795\nDESKTOP_TOKEN=\"your_local_desktop_token_here\"\n",
        )
        .unwrap();
        fs::write(&log_path, "line1\n日志第二行\n").unwrap();
        fs::write(&outside_file, "secret").unwrap();

        let manifest_path = root.join("instances.json");
        let manifest_json = serde_json::json!({
            "schema_version": 1,
            "install_root": root.to_string_lossy(),
            "group_bus_dir": root.join("group-bus").to_string_lossy(),
            "updated_at": "2026-12-12T16:20:00+08:00",
            "instances": [
                {
                    "id": "codex",
                    "engine": "codex",
                    "display_name": "Codex",
                    "bot_handle": "codex",
                    "dir": bot_dir.to_string_lossy(),
                    "exe_path": exe_path.to_string_lossy(),
                    "env_path": env_path.to_string_lossy(),
                    "data_dir": data_dir.to_string_lossy(),
                    "log_path": log_path.to_string_lossy(),
                    "listen": "127.0.0.1:18791",
                    "auto_start": false,
                    "updated_at": "2026-12-12T16:20:00+08:00"
                }
            ]
        });
        fs::write(
            &manifest_path,
            serde_json::to_string_pretty(&manifest_json).unwrap(),
        )
        .unwrap();

        let bots = discover_bots_from_manifest(&manifest_path).unwrap();
        assert_eq!(bots.len(), 1);
        assert_eq!(bots[0].id, "codex");
        assert_eq!(bots[0].host, "127.0.0.1");
        assert_eq!(bots[0].port, 18795, "DESKTOP_LISTEN in .env should override manifest listen");
        assert_eq!(bots[0].token, "your_local_desktop_token_here");

        // Registered log_path succeeds; unregistered path is rejected
        let log_content =
            read_bot_log_with_manifest(&manifest_path, &log_path.to_string_lossy(), Some(1024))
                .unwrap();
        assert!(log_content.contains("日志第二行"));

        let bad_log = read_bot_log_with_manifest(
            &manifest_path,
            &outside_file.to_string_lossy(),
            Some(1024),
        );
        assert!(bad_log.is_err(), "arbitrary file read must be blocked");

        // Unregistered executable must be blocked before spawn
        let bad_spawn = start_bot_with_manifest(
            &manifest_path,
            &outside_file.to_string_lossy(),
            &bot_dir.to_string_lossy(),
        );
        assert!(bad_spawn.is_err(), "unregistered executable must be blocked");

        // Atomic auto_start update preserves manifest structure
        update_manifest_autostart_flag(&manifest_path, &exe_path, true).unwrap();
        let reloaded = discover_bots_from_manifest(&manifest_path).unwrap();
        assert!(reloaded[0].auto_start);
    }

    #[test]
    fn discover_ai_projects_merges_claude_codex_and_folder_scan() {
        let fake_home = make_test_dir("ai_proj_home");
        let dev_root = make_test_dir("ai_proj_dev");

        let proj_alpha = dev_root.join("alpha-rust");
        let proj_beta = dev_root.join("beta-web");
        fs::create_dir_all(&proj_alpha).unwrap();
        fs::create_dir_all(&proj_beta).unwrap();
        fs::write(proj_alpha.join("Cargo.toml"), "[package]\nname=\"alpha\"\n").unwrap();
        fs::write(proj_alpha.join("CLAUDE.md"), "# Alpha").unwrap();
        fs::write(proj_beta.join("package.json"), "{}").unwrap();

        // 1. Simulate Claude Code project session JSONL pointing to proj_alpha
        let claude_sub = fake_home.join(".claude").join("projects").join("dev-alpha");
        fs::create_dir_all(&claude_sub).unwrap();
        let jsonl_line = serde_json::json!({
            "type": "user",
            "cwd": proj_alpha.to_string_lossy()
        });
        fs::write(
            claude_sub.join("sess.jsonl"),
            format!("{}\n", serde_json::to_string(&jsonl_line).unwrap()),
        )
        .unwrap();

        // 2. Simulate Codex .codex-global-state.json pointing to proj_alpha & proj_beta
        let codex_dir = fake_home.join(".codex");
        fs::create_dir_all(&codex_dir).unwrap();
        let codex_state = serde_json::json!({
            "local-projects": {
                "p1": {
                    "id": "p1",
                    "name": "Alpha Engine",
                    "rootPaths": [proj_alpha.to_string_lossy()]
                }
            },
            "electron-owner-value:saved-workspace-roots:1": [
                proj_beta.to_string_lossy()
            ]
        });
        fs::write(
            codex_dir.join(".codex-global-state.json"),
            serde_json::to_string(&codex_state).unwrap(),
        )
        .unwrap();

        let found = discover_ai_projects_from_roots(Some(&fake_home), Some(&dev_root));
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].name, "Alpha Engine");
        assert_eq!(found[0].icon, "🦀");
        assert!(found[0].sources.contains(&"Claude Code".to_string()));
        assert!(found[0].sources.contains(&"Codex".to_string()));
        assert_eq!(found[1].name, "beta-web");
        assert_eq!(found[1].icon, "🌐");
    }
}
