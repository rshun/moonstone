use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DiscoveredAiProject {
    pub name: String,
    pub work_dir: String,
    pub icon: String,
    pub sources: Vec<String>,
    pub stack_tags: Vec<String>,
    pub suggested_background: String,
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
        .unwrap_or(
            if tags
                .iter()
                .any(|t| t == "CLAUDE.md" || t == "AGENTS.md" || t == "AI Skills")
            {
                "🤖"
            } else {
                "📁"
            },
        )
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
        if name.starts_with('.')
            || name.eq_ignore_ascii_case("node_modules")
            || name.eq_ignore_ascii_case("target")
        {
            continue;
        }
        if MARKERS.iter().any(|m| p.join(m).exists()) {
            register_ai_project_candidate(
                acc,
                &p,
                None,
                native_text!("Source folder scan", "代码目录扫描"),
            );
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
                native_format!(
                    "Local project imported from {}.",
                    "从 {} 导入的本地工作项目。",
                    sources.join(" / ")
                )
            } else {
                native_format!(
                    "Local project imported from {} (detected: {}).",
                    "从 {} 导入的本地工作项目（检测到：{}）。",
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
    use chrono::Utc;

    fn make_test_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .join("moonstone_discovery_tests")
            .join(format!(
                "{}_{}_{}",
                tag,
                std::process::id(),
                Utc::now().timestamp_nanos_opt().unwrap_or(0)
            ));
        fs::create_dir_all(&dir).unwrap();
        dir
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
