use crate::storage::{LocalStore, StoredMessage};
use crate::updater::{current_app_version, is_newer_version, Sha256Hasher};
use crate::usage_ledger::{LedgerRecord, LEDGER_FILE_NAME};
use crate::AppState;
use chrono::Utc;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::State;

pub const BACKUP_FORMAT_VERSION: &str = "moonstone.backup.v1";
pub const BACKUP_MIN_READER_VERSION: &str = "1.2.5";
/// Reader capability version supported by this binary (`SAFE-01`).
pub const BACKUP_READER_CAPABILITY_VERSION: &str = "1.2.5";
pub const RESTORED_COPIES_DIR_NAME: &str = "restored_copies";
pub const COPY_META_FILE_NAME: &str = "copy_meta.json";

static NEXT_BACKUP_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) struct ActiveRestoredCopyState {
    pub info: RestoredCopySummary,
    pub copy_dir: PathBuf,
    pub store: Arc<LocalStore>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalStorageFiles {
    pub db_main_bytes: Option<u64>,
    pub db_wal_bytes: Option<u64>,
    pub db_shm_bytes: Option<u64>,
    pub db_total_bytes: Option<u64>,
    pub usage_ledger_bytes: Option<u64>,
    pub restored_copies_bytes: Option<u64>,
    pub restored_copies_count: usize,
    pub total_physical_bytes: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LogicalStorageBreakdown {
    pub workbench_config_bytes: u64,
    pub chat_messages_bytes: u64,
    pub reply_versions_bytes: u64,
    pub attachments_bytes: u64,
    pub git_summaries_bytes: u64,
    pub sync_journal_bytes: u64,
    pub total_logical_bytes: u64,
    pub project_count: usize,
    pub topic_count: usize,
    pub message_count: usize,
    pub version_count: usize,
    pub attachment_count: usize,
    pub inline_attachment_count: usize,
    pub metadata_only_attachment_count: usize,
    pub report_count: usize,
    pub pinned_count: usize,
    pub sync_pending_op_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StorageFootprintSummary {
    pub is_isolated_copy: bool,
    pub active_copy_id: Option<String>,
    pub physical: PhysicalStorageFiles,
    pub logical: LogicalStorageBreakdown,
    pub inspected_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupScopeManifest {
    pub included: Vec<String>,
    pub not_applicable: Vec<String>,
    pub excluded: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupAttachmentStats {
    pub total_count: usize,
    pub inline_data_count: usize,
    pub metadata_only_count: usize,
    pub stripped_external_url_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifestV1 {
    pub format_version: String,
    pub min_reader_version: String,
    pub app_version: String,
    pub created_at: String,
    pub backup_status: String,
    pub content_sha256: String,
    pub includes_usage_ledger: bool,
    pub project_count: usize,
    pub group_count: usize,
    pub topic_count: usize,
    pub message_count: usize,
    pub reply_version_count: usize,
    pub report_count: usize,
    pub pinned_count: usize,
    pub model_count: usize,
    pub degraded_message_count: usize,
    pub usage_ledger_record_count: usize,
    pub attachments: BackupAttachmentStats,
    pub scope: BackupScopeManifest,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupCreateResult {
    pub file_path: String,
    pub file_size_bytes: u64,
    pub manifest: BackupManifestV1,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupDiffMetric {
    pub current: usize,
    pub backup: usize,
    pub delta: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub common_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub only_in_backup_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub only_in_current_count: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupWorkspaceDiff {
    pub projects: BackupDiffMetric,
    pub topics: BackupDiffMetric,
    pub messages: BackupDiffMetric,
    pub reply_versions: BackupDiffMetric,
    pub reports: BackupDiffMetric,
    pub pinned_messages: BackupDiffMetric,
    pub models: BackupDiffMetric,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInspectionResult {
    pub file_path: String,
    pub file_name: String,
    pub file_size_bytes: u64,
    pub can_restore: bool,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub sqlite_quick_check_ok: bool,
    pub format_compatible: bool,
    pub checksum_verified: bool,
    pub broken_link_count: usize,
    pub broken_links: Vec<String>,
    pub manifest: Option<BackupManifestV1>,
    pub diff: Option<BackupWorkspaceDiff>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoredCopySummary {
    pub copy_id: String,
    pub label: String,
    pub source_backup_file_name: String,
    pub source_backup_created_at: String,
    pub restored_at: String,
    pub backup_status: String,
    pub project_count: usize,
    pub topic_count: usize,
    pub message_count: usize,
    pub includes_usage_ledger: bool,
    pub content_sha256: String,
    pub disk_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActiveWorkspaceCopyInfo {
    pub is_isolated_copy: bool,
    pub copy: Option<RestoredCopySummary>,
}

#[derive(Debug, Clone, Default)]
pub struct BackupFaultInjection {
    pub simulated_available_bytes: Option<u64>,
    pub simulate_fail_after_messages: Option<usize>,
}

#[derive(Debug, Default)]
struct WorkspaceEntitySummary {
    project_ids: HashSet<String>,
    topic_ids: HashSet<String>,
    model_count: usize,
    message_count: usize,
    reply_version_count: usize,
    report_count: usize,
    pinned_count: usize,
}

fn build_scope_manifest(include_usage_ledger: bool) -> BackupScopeManifest {
    let mut included = vec![
        "projects_and_topics".to_string(),
        "project_memory".to_string(),
        "groups_and_portable_models".to_string(),
        "messages_reports_and_pins".to_string(),
        "reply_versions_and_turn_adoptions".to_string(),
        "prompt_presets_and_quick_snippets".to_string(),
        "inline_attachments_and_attachment_metadata".to_string(),
    ];
    if include_usage_ledger {
        included.push("usage_ledger".to_string());
    }
    let not_applicable = vec![
        "workflows_v1_4".to_string(),
    ];
    let mut excluded = vec![
        "os_credentials_and_api_keys".to_string(),
        "local_work_dirs_and_write_scopes".to_string(),
        "outbound_approvals_and_active_locks".to_string(),
        "sync_identity_watermarks_and_outboxes".to_string(),
    ];
    if !include_usage_ledger {
        excluded.push("usage_ledger_optional".to_string());
    }
    BackupScopeManifest {
        included,
        not_applicable,
        excluded,
    }
}

fn file_len_if_exists(path: &Path) -> Option<u64> {
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() => Some(meta.len()),
        Ok(_) => None,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Some(0),
        Err(_) => None,
    }
}

fn sum_dir_bytes(dir: &Path) -> Option<u64> {
    if !dir.exists() {
        return Some(0);
    }
    let mut total = 0u64;
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries {
        let entry = entry.ok()?;
        let path = entry.path();
        let file_type = entry.file_type().ok()?;
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            let name = entry.file_name();
            if name.to_string_lossy().ends_with(".staging") {
                continue;
            }
            total = total.saturating_add(sum_dir_bytes(&path)?);
        } else if file_type.is_file() {
            total = total.saturating_add(entry.metadata().ok()?.len());
        }
    }
    Some(total)
}

fn find_existing_ancestor(path: &Path) -> Option<PathBuf> {
    let mut cur = Some(path);
    while let Some(p) = cur {
        if p.exists() {
            return Some(p.to_path_buf());
        }
        cur = p.parent();
    }
    None
}

fn query_available_disk_bytes(target_path: &Path) -> Option<u64> {
    let existing = find_existing_ancestor(target_path)?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn GetDiskFreeSpaceExW(
                lp_directory_name: *const u16,
                lp_free_bytes_available_to_caller: *mut u64,
                lp_total_number_of_bytes: *mut u64,
                lp_total_number_of_free_bytes: *mut u64,
            ) -> i32;
        }
        let dir = if existing.is_dir() {
            existing
        } else {
            existing.parent().map(Path::to_path_buf).unwrap_or(existing)
        };
        let wide: Vec<u16> = dir
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0u16))
            .collect();
        let mut free_avail: u64 = 0;
        let mut total_bytes: u64 = 0;
        let mut total_free: u64 = 0;
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_avail,
                &mut total_bytes,
                &mut total_free,
            )
        };
        if ok != 0 {
            Some(free_avail)
        } else {
            None
        }
    }
    #[cfg(unix)]
    {
        let dir = if existing.is_dir() {
            existing
        } else {
            existing.parent().map(Path::to_path_buf).unwrap_or(existing)
        };
        let out = std::process::Command::new("df")
            .arg("-Pk")
            .arg(&dir)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        let line = stdout.lines().nth(1)?;
        let cols: Vec<&str> = line.split_whitespace().collect();
        let avail_kb = cols.get(3)?.parse::<u64>().ok()?;
        Some(avail_kb.saturating_mul(1024))
    }
    #[cfg(not(any(target_os = "windows", unix)))]
    {
        let _ = existing;
        None
    }
}

fn sanitize_base_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let without_frag = trimmed.split('#').next().unwrap_or("");
    let without_query = without_frag.split('?').next().unwrap_or("");
    if let Some(scheme_pos) = without_query.find("://") {
        let scheme = &without_query[..scheme_pos + 3];
        let rest = &without_query[scheme_pos + 3..];
        let slash_pos = rest.find('/').unwrap_or(rest.len());
        let authority = &rest[..slash_pos];
        let path_part = &rest[slash_pos..];
        let clean_host = if let Some(at_pos) = authority.rfind('@') {
            &authority[at_pos + 1..]
        } else {
            authority
        };
        format!("{scheme}{clean_host}{path_part}")
    } else {
        without_query.to_string()
    }
}

fn sanitize_repo_hint(raw_hint: Option<&str>) -> Option<String> {
    let hint = raw_hint?.trim();
    if hint.is_empty() || hint.contains('/') || hint.contains('\\') || hint.contains(':') {
        None
    } else {
        Some(hint.to_string())
    }
}

fn is_cli_or_local_provider(provider: &str) -> bool {
    matches!(
        provider,
        "codex" | "antigravity" | "grok" | "opencode" | "ollama" | "lmstudio"
    )
}

fn copy_allowed_scalar_or_value(src: &Map<String, Value>, dst: &mut Map<String, Value>, key: &str) {
    if let Some(val) = src.get(key) {
        if !val.is_null() {
            dst.insert(key.to_string(), val.clone());
        }
    }
}

fn sanitize_build_diff_summary(val: &Value) -> Option<Value> {
    let obj = val.as_object()?;
    let mut out = Map::new();
    for key in [
        "branch",
        "beforeBranch",
        "beforeHeadOid",
        "afterHeadOid",
        "kind",
        "outcome",
        "uncertainReasons",
        "outOfScopeCount",
        "turnInterrupted",
        "totalChars",
        "filteredSensitiveCount",
        "capturedAt",
    ] {
        copy_allowed_scalar_or_value(obj, &mut out, key);
    }
    // Always strip local filesystem workDir and repoRoot
    out.insert("workDir".into(), Value::String(String::new()));
    if let Some(files) = obj.get("files").and_then(Value::as_array) {
        let mut clean_files = Vec::with_capacity(files.len());
        for f in files {
            if let Some(fobj) = f.as_object() {
                let mut fout = Map::new();
                for fkey in [
                    "relPath",
                    "origRelPath",
                    "content",
                    "charCount",
                    "category",
                    "changeScope",
                    "mixedChange",
                    "outOfScope",
                    "uncertainReason",
                    "defaultSelectedForReview",
                    "statusCode",
                ] {
                    copy_allowed_scalar_or_value(fobj, &mut fout, fkey);
                }
                clean_files.push(Value::Object(fout));
            }
        }
        out.insert("files".into(), Value::Array(clean_files));
    }
    Some(Value::Object(out))
}

fn sanitize_turn_adoption_record(val: &Value) -> Option<Value> {
    let obj = val.as_object()?;
    let mut out = Map::new();
    for key in [
        "turnKey",
        "action",
        "adoptedMessageId",
        "adoptedVersionId",
        "autoExcludedIds",
        "updatedAt",
        "opId",
    ] {
        copy_allowed_scalar_or_value(obj, &mut out, key);
    }
    Some(Value::Object(out))
}

fn sanitize_topic_fork_origin(val: &Value) -> Option<Value> {
    let obj = val.as_object()?;
    let parent_req_id = obj
        .get("parentRequirementId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let parent_chat_id = obj
        .get("parentChatId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let fork_msg_id = obj
        .get("forkPointMessageId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if (parent_req_id.is_empty() && parent_chat_id.is_empty()) || fork_msg_id.is_empty() {
        return None;
    }
    let mut out = Map::new();
    out.insert("parentRequirementId".into(), Value::String(parent_req_id.to_string()));
    out.insert("parentChatId".into(), Value::String(parent_chat_id.to_string()));
    out.insert(
        "parentTopicTitle".into(),
        Value::String(
            obj.get("parentTopicTitle")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string(),
        ),
    );
    out.insert("forkPointMessageId".into(), Value::String(fork_msg_id.to_string()));
    for k in [
        "forkPointSenderName",
        "forkPointExcerpt",
        "forkedMessageCount",
        "forkedAt",
    ] {
        copy_allowed_scalar_or_value(obj, &mut out, k);
    }
    Some(Value::Object(out))
}

struct ProjectedWorkbench {
    json_value: Value,
    valid_chat_ids: HashSet<String>,
    group_count: usize,
    project_count: usize,
    topic_count: usize,
    model_count: usize,
}

fn project_portable_workbench_state(raw_json: Option<&str>) -> Result<ProjectedWorkbench, String> {
    let parsed: Value = match raw_json {
        Some(s) if !s.trim().is_empty() => serde_json::from_str(s).map_err(|e| {
            native_format!(
                "Corrupted workbench metadata prevents creating a valid backup: {e}",
                "工作台核心配置 JSON 已损坏，无法生成可恢复的完整备份: {e}"
            )
        })?,
        _ => json!({
            "bots": [],
            "group": { "id": "grp_default", "name": "Group", "botIds": [], "mode": "mention", "maxTurns": 4 },
            "projects": [],
            "requirements": [],
            "unreadByChat": {},
            "activeTarget": null
        }),
    };
    let src = parsed.as_object().ok_or_else(|| {
        native_text!(
            "Workbench state root must be a JSON object",
            "工作台核心配置根节点不是有效对象，已阻断生成损坏备份"
        )
        .to_string()
    })?;

    let mut dst = Map::new();

    // 1. Safe UI & portable preference keys
    for key in [
        "locale",
        "themeMode",
        "colorPalette",
        "buttonStyle",
        "uiZoomMode",
        "uiZoomScale",
        "desktopNotifications",
        "autoCheckUpdates",
        "chatSystemPrompts",
        "includeProjectBgByChat",
        "shareGroupContextByChat",
        "compareViewByChat",
        "multiBotDispatchMode",
        "dmGroupFolded",
        "groupFolded",
        "groupFoldedById",
        "messageFontSize",
        "messageFontFamily",
        "closeToTray",
        "preventSleep",
        "globalShortcut",
        "customShortcuts",
        "aiTimeoutMinutes",
        "onboardingCompleted",
        "projectModelOverrides",
        "topicModelOverrides",
        "topicReasoningOverrides",
        "peerReplyContextPolicy",
        "peerReplyPolicyByChat",
        "contextBudgetPreset",
        "usageUnitPrices",
        "unreadByChat",
        "activeTarget",
    ] {
        copy_allowed_scalar_or_value(src, &mut dst, key);
    }

    // 2. Portable prompt presets & quick snippets
    if let Some(presets) = src.get("customPromptPresets").and_then(Value::as_array) {
        let mut out = Vec::new();
        for item in presets {
            if let Some(obj) = item.as_object() {
                let mut clean = Map::new();
                for k in ["id", "label", "prompt", "updatedAt"] {
                    copy_allowed_scalar_or_value(obj, &mut clean, k);
                }
                out.push(Value::Object(clean));
            }
        }
        dst.insert("customPromptPresets".into(), Value::Array(out));
    }

    if let Some(snippets) = src.get("quickSnippets").and_then(Value::as_array) {
        let mut out = Vec::new();
        for item in snippets {
            if let Some(obj) = item.as_object() {
                let mut clean = Map::new();
                for k in ["id", "title", "content", "updatedAt"] {
                    copy_allowed_scalar_or_value(obj, &mut clean, k);
                }
                out.push(Value::Object(clean));
            }
        }
        dst.insert("quickSnippets".into(), Value::Array(out));
    }

    // 3. Turn adoptions
    if let Some(adoptions_by_chat) = src.get("turnAdoptionsByChat").and_then(Value::as_object) {
        let mut clean_outer = Map::new();
        for (chat_id, chat_map) in adoptions_by_chat {
            if let Some(inner_obj) = chat_map.as_object() {
                let mut clean_inner = Map::new();
                for (turn_key, rec) in inner_obj {
                    if let Some(clean_rec) = sanitize_turn_adoption_record(rec) {
                        clean_inner.insert(turn_key.clone(), clean_rec);
                    }
                }
                if !clean_inner.is_empty() {
                    clean_outer.insert(chat_id.clone(), Value::Object(clean_inner));
                }
            }
        }
        dst.insert("turnAdoptionsByChat".into(), Value::Object(clean_outer));
    }

    // 4. Engine providers (explicitly strip secretId, keyEnv, and force directMode = "plan")
    if let Some(engines) = src.get("engineProviders").and_then(Value::as_array) {
        let mut clean_engines = Vec::with_capacity(engines.len());
        for eng in engines {
            if let Some(obj) = eng.as_object() {
                let mut clean = Map::new();
                for k in [
                    "id",
                    "tab",
                    "builtin",
                    "provider",
                    "name",
                    "avatar",
                    "color",
                    "enabled",
                    "systemPrompt",
                    "thinkingBudget",
                    "reasoningEffort",
                    "cachedModels",
                    "customModels",
                    "remoteMissingModels",
                ] {
                    copy_allowed_scalar_or_value(obj, &mut clean, k);
                }
                let provider = obj.get("provider").and_then(Value::as_str).unwrap_or("");
                let auth_mode = if is_cli_or_local_provider(provider) {
                    "none"
                } else {
                    "stored"
                };
                clean.insert("authMode".into(), Value::String(auth_mode.to_string()));
                clean.insert("directMode".into(), Value::String("plan".into()));
                if let Some(base_url) = obj.get("baseUrl").and_then(Value::as_str) {
                    let clean_url = sanitize_base_url(base_url);
                    if !clean_url.is_empty() {
                        clean.insert("baseUrl".into(), Value::String(clean_url));
                    }
                }
                clean_engines.push(Value::Object(clean));
            }
        }
        dst.insert("engineProviders".into(), Value::Array(clean_engines));
    }

    // 5. Portable model entries (`bots`) — strip secretId, keyEnv, token, tokenSecretId, local binary paths, build mode
    let mut valid_chat_ids = HashSet::new();
    let mut clean_bots = Vec::new();
    if let Some(bots) = src.get("bots").and_then(Value::as_array) {
        for bot in bots {
            if let Some(obj) = bot.as_object() {
                let Some(id) = obj.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                    continue;
                };
                valid_chat_ids.insert(format!("dm:{id}"));
                let mut clean = Map::new();
                for k in [
                    "id",
                    "providerId",
                    "inSidebar",
                    "remoteMissing",
                    "name",
                    "avatar",
                    "color",
                    "enabled",
                ] {
                    copy_allowed_scalar_or_value(obj, &mut clean, k);
                }
                clean.insert("host".into(), Value::String("127.0.0.1".into()));
                clean.insert("port".into(), Value::Number(0.into()));
                clean.insert("token".into(), Value::String(String::new()));
                if let Some(api_obj) = obj.get("api").and_then(Value::as_object) {
                    let mut clean_api = Map::new();
                    for ak in [
                        "provider",
                        "model",
                        "handle",
                        "cachedModels",
                        "systemPrompt",
                        "timeoutMinutes",
                        "thinkingBudget",
                        "reasoningEffort",
                    ] {
                        copy_allowed_scalar_or_value(api_obj, &mut clean_api, ak);
                    }
                    let provider = api_obj
                        .get("provider")
                        .and_then(Value::as_str)
                        .unwrap_or("compatible");
                    let auth_mode = if is_cli_or_local_provider(provider) {
                        "none"
                    } else {
                        "stored"
                    };
                    clean_api.insert("keyEnv".into(), Value::String(String::new()));
                    clean_api.insert("authMode".into(), Value::String(auth_mode.into()));
                    clean_api.insert("directMode".into(), Value::String("plan".into()));
                    if let Some(base_url) = api_obj.get("baseUrl").and_then(Value::as_str) {
                        let clean_url = sanitize_base_url(base_url);
                        if !clean_url.is_empty() {
                            clean_api.insert("baseUrl".into(), Value::String(clean_url));
                        }
                    }
                    clean.insert("api".into(), Value::Object(clean_api));
                }
                clean_bots.push(Value::Object(clean));
            }
        }
    }
    let model_count = clean_bots.len();
    dst.insert("bots".into(), Value::Array(clean_bots));

    // 6. Groups
    let sanitize_group = |g: &Value| -> Option<Value> {
        let obj = g.as_object()?;
        let mut clean = Map::new();
        for k in ["id", "name", "botIds", "mode", "maxTurns", "createdAt"] {
            copy_allowed_scalar_or_value(obj, &mut clean, k);
        }
        Some(Value::Object(clean))
    };
    if let Some(grp) = src.get("group").and_then(sanitize_group) {
        dst.insert("group".into(), grp);
    } else {
        dst.insert(
            "group".into(),
            json!({ "id": "grp_default", "name": "Group", "botIds": [], "mode": "mention", "maxTurns": 4 }),
        );
    }
    let mut group_count = 1usize;
    if let Some(groups) = src.get("groups").and_then(Value::as_array) {
        let clean_groups: Vec<Value> = groups.iter().filter_map(sanitize_group).collect();
        if !clean_groups.is_empty() {
            group_count = clean_groups.len();
        }
        dst.insert("groups".into(), Value::Array(clean_groups));
    }

    // 7. Projects (strip workDir & writeDirs unconditionally)
    let mut project_ids = HashSet::new();
    let mut clean_projects = Vec::new();
    if let Some(projects) = src.get("projects").and_then(Value::as_array) {
        for proj in projects {
            if let Some(obj) = proj.as_object() {
                if obj.get("deletedAt").is_some_and(|v| !v.is_null()) {
                    continue;
                }
                let Some(pid) = obj.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                    continue;
                };
                project_ids.insert(pid.to_string());
                let mut clean = Map::new();
                for k in [
                    "id",
                    "groupId",
                    "name",
                    "icon",
                    "background",
                    "archived",
                    "createdAt",
                    "updatedAt",
                ] {
                    copy_allowed_scalar_or_value(obj, &mut clean, k);
                }
                if let Some(hint) =
                    sanitize_repo_hint(obj.get("repoHint").and_then(Value::as_str))
                {
                    clean.insert("repoHint".into(), Value::String(hint));
                }
                clean.insert("workDir".into(), Value::String(String::new()));
                clean.insert("writeDirs".into(), Value::Array(Vec::new()));
                clean_projects.push(Value::Object(clean));
            }
        }
    }
    let project_count = clean_projects.len();
    dst.insert("projects".into(), Value::Array(clean_projects));

    // 8. Requirements / Topics (keep only non-deleted topics belonging to valid projects)
    let mut clean_requirements = Vec::new();
    if let Some(reqs) = src.get("requirements").and_then(Value::as_array) {
        for req in reqs {
            if let Some(obj) = req.as_object() {
                if obj.get("deletedAt").is_some_and(|v| !v.is_null()) {
                    continue;
                }
                let Some(pid) = obj.get("projectId").and_then(Value::as_str) else {
                    continue;
                };
                if !project_ids.contains(pid) {
                    continue;
                }
                let Some(cid) = obj.get("chatId").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                    continue;
                };
                valid_chat_ids.insert(cid.to_string());
                let mut clean = Map::new();
                for k in [
                    "id",
                    "projectId",
                    "groupId",
                    "title",
                    "icon",
                    "status",
                    "chatId",
                    "createdAt",
                    "updatedAt",
                ] {
                    copy_allowed_scalar_or_value(obj, &mut clean, k);
                }
                if let Some(fork_origin) = obj.get("forkOrigin").and_then(sanitize_topic_fork_origin) {
                    clean.insert("forkOrigin".into(), fork_origin);
                }
                clean_requirements.push(Value::Object(clean));
            }
        }
    }
    let topic_count = clean_requirements.len();
    dst.insert("requirements".into(), Value::Array(clean_requirements));

    // 9. Structured Project Memories (`MEM-01..03`, portable & scoped to valid non-deleted projects)
    if let Some(memories) = src.get("projectMemories").and_then(Value::as_array) {
        let mut clean_memories = Vec::new();
        for mem in memories {
            if let Some(obj) = mem.as_object() {
                if obj.get("deletedAt").is_some_and(|v| !v.is_null()) {
                    continue;
                }
                let Some(pid) = obj.get("projectId").and_then(Value::as_str) else {
                    continue;
                };
                if !project_ids.contains(pid) {
                    continue;
                }
                let mut clean = Map::new();
                for k in [
                    "id",
                    "projectId",
                    "category",
                    "title",
                    "content",
                    "status",
                    "injectionMode",
                    "allowedBotIds",
                    "supersedesId",
                    "supersededById",
                    "createdAt",
                    "updatedAt",
                ] {
                    copy_allowed_scalar_or_value(obj, &mut clean, k);
                }
                if let Some(src_obj) = obj.get("source").and_then(Value::as_object) {
                    let mut clean_src = Map::new();
                    for sk in [
                        "chatId",
                        "topicTitle",
                        "messageId",
                        "versionId",
                        "sourceKind",
                        "originBotIds",
                    ] {
                        copy_allowed_scalar_or_value(src_obj, &mut clean_src, sk);
                    }
                    clean.insert("source".into(), Value::Object(clean_src));
                }
                clean_memories.push(Value::Object(clean));
            }
        }
        dst.insert("projectMemories".into(), Value::Array(clean_memories));
    }

    // 10. Structured Anonymous Peer Reviews (`REV-01..02`, portable & scoped to valid chats, zero approvals/paths)
    if let Some(reviews_map) = src.get("peerReviewsByMessageId").and_then(Value::as_object) {
        let mut clean_reviews = Map::new();
        for (msg_id, raw_rec) in reviews_map {
            let Some(robj) = raw_rec.as_object() else {
                continue;
            };
            let Some(cid) = robj.get("chatId").and_then(Value::as_str) else {
                continue;
            };
            if cid.starts_with("grp:") && !valid_chat_ids.contains(cid) {
                continue;
            }
            let mut clean_rec = Map::new();
            for k in [
                "reviewId",
                "reviewMessageId",
                "chatId",
                "triggerMessageId",
                "triggerQuestionExcerpt",
                "criteria",
                "customCriteriaText",
                "shuffled",
                "shareGroupContextWasOff",
                "hadScopedExcludedInput",
                "solutions",
                "critiques",
                "verdict",
                "createdAt",
                "updatedAt",
            ] {
                copy_allowed_scalar_or_value(robj, &mut clean_rec, k);
            }
            clean_reviews.insert(msg_id.clone(), Value::Object(clean_rec));
        }
        if !clean_reviews.is_empty() {
            dst.insert("peerReviewsByMessageId".into(), Value::Object(clean_reviews));
        }
    }

    Ok(ProjectedWorkbench {
        json_value: Value::Object(dst),
        valid_chat_ids,
        group_count,
        project_count,
        topic_count,
        model_count,
    })
}

struct ProjectedMessageOutcome {
    skipped_deleted_or_orphan: bool,
    degraded: bool,
    reply_versions: usize,
    is_report: bool,
    is_pinned: bool,
    attachments: BackupAttachmentStats,
    stored: Option<StoredMessage>,
}

fn project_portable_message(
    raw_row: &StoredMessage,
    valid_chat_ids: &HashSet<String>,
    allow_partial: bool,
) -> Result<ProjectedMessageOutcome, String> {
    let cid = raw_row.chat_id.trim();
    if cid.is_empty() {
        return Ok(ProjectedMessageOutcome {
            skipped_deleted_or_orphan: true,
            degraded: false,
            reply_versions: 0,
            is_report: false,
            is_pinned: false,
            attachments: BackupAttachmentStats::default(),
            stored: None,
        });
    }
    // Requirement chats whose topic was already deleted are excluded cleanly so backup has zero orphan links;
    // historical `dm:*` chats are preserved so direct message history survives even if an old model was removed.
    if cid.starts_with("grp:") && !valid_chat_ids.contains(cid) {
        return Ok(ProjectedMessageOutcome {
            skipped_deleted_or_orphan: true,
            degraded: false,
            reply_versions: 0,
            is_report: false,
            is_pinned: false,
            attachments: BackupAttachmentStats::default(),
            stored: None,
        });
    }

    let parsed_res = serde_json::from_str::<Value>(&raw_row.payload_json);
    let parsed = match parsed_res {
        Ok(val) => val,
        Err(err) => {
            if !allow_partial {
                return Err(format!(
                    "BACKUP_PARTIAL_CONFIRM_REQUIRED: message {} in {} has degraded JSON ({err})",
                    raw_row.id, raw_row.chat_id
                ));
            }
            let fallback = json!({
                "id": raw_row.id,
                "chatId": raw_row.chat_id,
                "botId": raw_row.bot_id,
                "seqId": raw_row.seq_id,
                "senderType": raw_row.sender_type,
                "senderName": raw_row.sender_name,
                "text": raw_row.text,
                "parseDegraded": true,
                "parseDegradedReason": format!("backup_degraded_payload: {err}"),
                "createdAt": raw_row.created_at,
            });
            let payload_json = serde_json::to_string(&fallback).map_err(|e| e.to_string())?;
            return Ok(ProjectedMessageOutcome {
                skipped_deleted_or_orphan: false,
                degraded: true,
                reply_versions: 0,
                is_report: false,
                is_pinned: false,
                attachments: BackupAttachmentStats::default(),
                stored: Some(StoredMessage {
                    id: raw_row.id.clone(),
                    chat_id: raw_row.chat_id.clone(),
                    bot_id: raw_row.bot_id.clone(),
                    seq_id: raw_row.seq_id,
                    sender_type: raw_row.sender_type.clone(),
                    sender_name: raw_row.sender_name.clone(),
                    text: raw_row.text.clone(),
                    payload_json,
                    created_at: raw_row.created_at.clone(),
                }),
            });
        }
    };

    let Some(obj) = parsed.as_object() else {
        if !allow_partial {
            return Err(format!(
                "BACKUP_PARTIAL_CONFIRM_REQUIRED: message {} payload is not a JSON object",
                raw_row.id
            ));
        }
        let fallback = json!({
            "id": raw_row.id,
            "chatId": raw_row.chat_id,
            "senderType": raw_row.sender_type,
            "senderName": raw_row.sender_name,
            "text": raw_row.text,
            "parseDegraded": true,
            "parseDegradedReason": "backup_non_object_payload",
            "createdAt": raw_row.created_at,
        });
        return Ok(ProjectedMessageOutcome {
            skipped_deleted_or_orphan: false,
            degraded: true,
            reply_versions: 0,
            is_report: false,
            is_pinned: false,
            attachments: BackupAttachmentStats::default(),
            stored: Some(StoredMessage {
                payload_json: serde_json::to_string(&fallback).map_err(|e| e.to_string())?,
                ..raw_row.clone()
            }),
        });
    };

    if obj.get("deletedAt").is_some_and(|v| !v.is_null()) {
        return Ok(ProjectedMessageOutcome {
            skipped_deleted_or_orphan: true,
            degraded: false,
            reply_versions: 0,
            is_report: false,
            is_pinned: false,
            attachments: BackupAttachmentStats::default(),
            stored: None,
        });
    }

    let mut clean = Map::new();
    for key in [
        "id",
        "chatId",
        "kind",
        "botId",
        "botHandle",
        "seqId",
        "senderType",
        "senderName",
        "senderAvatar",
        "senderColor",
        "text",
        "reasoning",
        "usage",
        "durationMs",
        "modelName",
        "triggerMessageId",
        "apiRecipients",
        "apiRecipientHandles",
        "reactions",
        "excludeFromContext",
        "manualExcludeFromContext",
        "activeVersionId",
        "activeVersionUpdatedAt",
        "activeVersionOpId",
        "summary",
        "summaryMode",
        "summarySourceIds",
        "summaryEdited",
        "useAsContextAnchor",
        "compactedCount",
        "compactedByBotId",
        "compactedAt",
        "pinned",
        "parseDegraded",
        "parseDegradedReason",
        "createdAt",
        "updatedAt",
    ] {
        copy_allowed_scalar_or_value(obj, &mut clean, key);
    }

    clean.insert("id".into(), Value::String(raw_row.id.clone()));
    clean.insert("chatId".into(), Value::String(raw_row.chat_id.clone()));
    clean.insert("createdAt".into(), Value::String(raw_row.created_at.clone()));

    if let Some(reply_to) = obj.get("replyTo").and_then(Value::as_object) {
        let mut clean_rt = Map::new();
        for rk in [
            "messageId",
            "senderName",
            "excerpt",
            "quoteOnly",
            "selectedText",
            "versionId",
            "versionIndex",
            "sourceDeleted",
        ] {
            copy_allowed_scalar_or_value(reply_to, &mut clean_rt, rk);
        }
        clean.insert("replyTo".into(), Value::Object(clean_rt));
    }

    if let Some(adopt) = obj.get("adoptionRecord").and_then(sanitize_turn_adoption_record) {
        clean.insert("adoptionRecord".into(), adopt);
    }

    if let Some(bds) = obj.get("buildDiffSummary").and_then(sanitize_build_diff_summary) {
        clean.insert("buildDiffSummary".into(), bds);
    }

    // Attachments: preserve inline `data:` URLs and metadata; strip external/local file URLs & project_ref
    let mut att_stats = BackupAttachmentStats::default();
    if let Some(atts) = obj.get("attachments").and_then(Value::as_array) {
        let mut clean_atts = Vec::with_capacity(atts.len());
        for att in atts {
            if let Some(aobj) = att.as_object() {
                att_stats.total_count += 1;
                let mut ca = Map::new();
                for ak in [
                    "attachment_id",
                    "name",
                    "mime",
                    "size",
                    "sha256",
                    "is_image",
                    "created_at",
                ] {
                    copy_allowed_scalar_or_value(aobj, &mut ca, ak);
                }
                let raw_url = aobj.get("url").and_then(Value::as_str).unwrap_or("").trim();
                if raw_url.starts_with("data:") {
                    att_stats.inline_data_count += 1;
                    ca.insert("url".into(), Value::String(raw_url.to_string()));
                } else {
                    att_stats.metadata_only_count += 1;
                    if !raw_url.is_empty() {
                        att_stats.stripped_external_url_count += 1;
                    }
                    ca.insert("url".into(), Value::String(String::new()));
                }
                clean_atts.push(Value::Object(ca));
            }
        }
        clean.insert("attachments".into(), Value::Array(clean_atts));
    }

    // Reply versions
    let mut reply_version_count = 0usize;
    let mut valid_version_ids = HashSet::new();
    if let Some(versions) = obj.get("replyVersions").and_then(Value::as_array) {
        let mut clean_versions = Vec::with_capacity(versions.len());
        for ver in versions {
            if let Some(vobj) = ver.as_object() {
                let Some(vid) = vobj.get("versionId").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                    continue;
                };
                valid_version_ids.insert(vid.to_string());
                let mut cv = Map::new();
                for vk in [
                    "versionId",
                    "botId",
                    "botHandle",
                    "senderName",
                    "senderAvatar",
                    "senderColor",
                    "text",
                    "reasoning",
                    "usage",
                    "durationMs",
                    "modelName",
                    "createdAt",
                ] {
                    copy_allowed_scalar_or_value(vobj, &mut cv, vk);
                }
                if let Some(vbds) = vobj
                    .get("buildDiffSummary")
                    .and_then(sanitize_build_diff_summary)
                {
                    cv.insert("buildDiffSummary".into(), vbds);
                }
                clean_versions.push(Value::Object(cv));
            }
        }
        reply_version_count = clean_versions.len();
        clean.insert("replyVersions".into(), Value::Array(clean_versions));
    }

    // Heal dangling activeVersionId on export if needed so clean backups have consistent version pointers
    if let Some(active_vid) = clean
        .get("activeVersionId")
        .and_then(Value::as_str)
        .map(str::to_string)
    {
        if !active_vid.is_empty() && !valid_version_ids.contains(&active_vid) {
            if let Some(first_vid) = clean
                .get("replyVersions")
                .and_then(Value::as_array)
                .and_then(|arr| arr.last())
                .and_then(|v| v.get("versionId"))
                .and_then(Value::as_str)
                .map(str::to_string)
            {
                clean.insert("activeVersionId".into(), Value::String(first_vid));
            } else {
                clean.remove("activeVersionId");
            }
        }
    }

    let is_pinned = clean
        .get("pinned")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let is_report = clean
        .get("kind")
        .and_then(Value::as_str)
        .is_some_and(|k| k == "context_divider")
        && clean
            .get("summary")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
    let is_degraded = clean
        .get("parseDegraded")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let payload_json =
        serde_json::to_string(&Value::Object(clean)).map_err(|e| format!("serialize message: {e}"))?;

    Ok(ProjectedMessageOutcome {
        skipped_deleted_or_orphan: false,
        degraded: is_degraded,
        reply_versions: reply_version_count,
        is_report,
        is_pinned,
        attachments: att_stats,
        stored: Some(StoredMessage {
            id: raw_row.id.clone(),
            chat_id: raw_row.chat_id.clone(),
            bot_id: raw_row.bot_id.clone(),
            seq_id: raw_row.seq_id,
            sender_type: raw_row.sender_type.clone(),
            sender_name: raw_row.sender_name.clone(),
            text: raw_row.text.clone(),
            payload_json,
            created_at: raw_row.created_at.clone(),
        }),
    })
}

fn scan_value_for_forbidden_keys(val: &Value, path: &str) -> Result<(), String> {
    const FORBIDDEN_KEYS: &[&str] = &[
        "secretId",
        "tokenSecretId",
        "localProjectPaths",
        "externalSendAckBotIds",
        "skipLocalWriteConfirm",
        "skipCrossBotQuoteConfirm",
        "syncConfig",
        "pendingSyncOps",
        "syncOutboxes",
        "deferredSyncPatches",
        "quarantinedSyncEventsBySpace",
        "chatDraftsByChat",
        "regenerateRecipientId",
        "syncFieldVersions",
        "managedId",
        "exePath",
        "logPath",
        "project_ref",
        "repoRoot",
    ];
    match val {
        Value::Object(map) => {
            for (k, v) in map {
                if FORBIDDEN_KEYS.contains(&k.as_str()) {
                    return Err(format!("forbidden field '{k}' detected at {path}.{k}"));
                }
                if k == "workDir" && v.as_str().is_some_and(|s| !s.is_empty()) {
                    return Err(format!("non-empty workDir detected at {path}.workDir"));
                }
                if k == "writeDirs" && v.as_array().is_some_and(|arr| !arr.is_empty()) {
                    return Err(format!("non-empty writeDirs detected at {path}.writeDirs"));
                }
                if k == "directMode" && v.as_str() == Some("build") {
                    return Err(format!("directMode=build detected at {path}.directMode"));
                }
                if k == "token" && v.as_str().is_some_and(|s| !s.is_empty()) {
                    return Err(format!("non-empty token detected at {path}.token"));
                }
                if k == "keyEnv" && v.as_str().is_some_and(|s| !s.is_empty()) {
                    return Err(format!("non-empty keyEnv detected at {path}.keyEnv"));
                }
                scan_value_for_forbidden_keys(v, &format!("{path}.{k}"))?;
            }
            Ok(())
        }
        Value::Array(arr) => {
            for (idx, item) in arr.iter().enumerate() {
                scan_value_for_forbidden_keys(item, &format!("{path}[{idx}]"))?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn verify_sqlite_quick_check(conn: &Connection) -> Result<(), String> {
    let check: String = conn
        .query_row("PRAGMA quick_check(1);", [], |row| row.get(0))
        .map_err(|e| format!("sqlite quick_check failed: {e}"))?;
    if !check.eq_ignore_ascii_case("ok") {
        return Err(format!("sqlite quick_check reported corruption: {check}"));
    }
    Ok(())
}

fn compute_backup_content_sha256(conn: &Connection) -> Result<String, String> {
    let mut hasher = Sha256Hasher::new();
    hasher.update(BACKUP_FORMAT_VERSION.as_bytes());
    hasher.update(b"\n");

    let wb_raw: String = conn
        .query_row(
            "SELECT value_json FROM backup_kv WHERE key = 'workbench_v1'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("read backup_kv workbench_v1: {e}"))?;
    hasher.update(b"workbench_v1:");
    hasher.update(wb_raw.as_bytes());
    hasher.update(b"\n");

    let mut msg_stmt = conn
        .prepare(
            "SELECT id, chat_id, created_at, payload_json
             FROM backup_messages
             ORDER BY id ASC",
        )
        .map_err(|e| format!("prepare backup_messages hash: {e}"))?;
    let mut msg_rows = msg_stmt
        .query([])
        .map_err(|e| format!("query backup_messages hash: {e}"))?;
    while let Some(row) = msg_rows
        .next()
        .map_err(|e| format!("scan backup_messages hash: {e}"))?
    {
        let id: String = row.get(0).map_err(|e| e.to_string())?;
        let cid: String = row.get(1).map_err(|e| e.to_string())?;
        let cat: String = row.get(2).map_err(|e| e.to_string())?;
        let payload: String = row.get(3).map_err(|e| e.to_string())?;
        hasher.update(b"msg:");
        hasher.update(id.as_bytes());
        hasher.update(b"\t");
        hasher.update(cid.as_bytes());
        hasher.update(b"\t");
        hasher.update(cat.as_bytes());
        hasher.update(b"\t");
        hasher.update(payload.as_bytes());
        hasher.update(b"\n");
    }

    let has_ledger_table: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'backup_usage_ledger')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if has_ledger_table {
        let mut led_stmt = conn
            .prepare("SELECT line_json FROM backup_usage_ledger ORDER BY seq ASC")
            .map_err(|e| format!("prepare backup_usage_ledger hash: {e}"))?;
        let mut led_rows = led_stmt
            .query([])
            .map_err(|e| format!("query backup_usage_ledger hash: {e}"))?;
        while let Some(row) = led_rows
            .next()
            .map_err(|e| format!("scan backup_usage_ledger hash: {e}"))?
        {
            let line: String = row.get(0).map_err(|e| e.to_string())?;
            hasher.update(b"ledger:");
            hasher.update(line.as_bytes());
            hasher.update(b"\n");
        }
    }

    Ok(hasher.finalize_hex())
}

fn verify_sanitized_backup_conn(conn: &Connection) -> Result<(), String> {
    verify_sqlite_quick_check(conn)?;
    let wb_raw: String = conn
        .query_row(
            "SELECT value_json FROM backup_kv WHERE key = 'workbench_v1'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("verify workbench_v1 missing: {e}"))?;
    let wb_val: Value =
        serde_json::from_str(&wb_raw).map_err(|e| format!("verify workbench_v1 parse: {e}"))?;
    scan_value_for_forbidden_keys(&wb_val, "workbench_v1")?;

    let mut stmt = conn
        .prepare("SELECT id, payload_json FROM backup_messages")
        .map_err(|e| format!("prepare verify backup_messages: {e}"))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| format!("query verify backup_messages: {e}"))?;
    while let Some(row) = rows
        .next()
        .map_err(|e| format!("scan verify backup_messages: {e}"))?
    {
        let id: String = row.get(0).map_err(|e| e.to_string())?;
        let payload: String = row.get(1).map_err(|e| e.to_string())?;
        let mval: Value = serde_json::from_str(&payload)
            .map_err(|e| format!("verify message {id} parse: {e}"))?;
        scan_value_for_forbidden_keys(&mval, &format!("messages[{id}]"))?;
    }
    Ok(())
}

fn inspect_logical_breakdown_on_conn(conn: &Connection) -> Result<LogicalStorageBreakdown, String> {
    let mut out = LogicalStorageBreakdown::default();

    let wb_raw: Option<String> = conn
        .query_row(
            "SELECT value_json FROM kv_state WHERE key = 'workbench_v1'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("read workbench_v1 for footprint: {e}"))?;

    if let Some(raw) = wb_raw {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(obj) = val.as_object() {
                out.project_count = obj
                    .get("projects")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter(|p| !p.get("deletedAt").is_some_and(|v| !v.is_null()))
                            .count()
                    })
                    .unwrap_or(0);
                out.topic_count = obj
                    .get("requirements")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter(|r| !r.get("deletedAt").is_some_and(|v| !v.is_null()))
                            .count()
                    })
                    .unwrap_or(0);

                let mut sync_part_bytes = 0u64;
                for sk in [
                    "syncConfig",
                    "pendingSyncOps",
                    "syncOutboxes",
                    "deferredSyncPatches",
                    "quarantinedSyncEventsBySpace",
                ] {
                    if let Some(sv) = obj.get(sk) {
                        sync_part_bytes = sync_part_bytes.saturating_add(
                            serde_json::to_string(sv)
                                .map(|s| s.len() as u64)
                                .unwrap_or(0),
                        );
                    }
                }
                let raw_len = raw.len() as u64;
                out.sync_journal_bytes = out.sync_journal_bytes.saturating_add(sync_part_bytes);
                out.workbench_config_bytes = raw_len.saturating_sub(sync_part_bytes);
            } else {
                out.workbench_config_bytes = raw.len() as u64;
            }
        } else {
            out.workbench_config_bytes = raw.len() as u64;
        }
    }

    // Pending sync journal rows in kv_state (`outbox:*`)
    let (outbox_count, outbox_bytes): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(LENGTH(CAST(value_json AS BLOB))), 0)
             FROM kv_state
             WHERE key GLOB 'outbox:*'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| format!("inspect outbox journal footprint: {e}"))?;
    out.sync_pending_op_count = outbox_count.max(0) as usize;
    out.sync_journal_bytes = out
        .sync_journal_bytes
        .saturating_add(outbox_bytes.max(0) as u64);

    // Stream messages without loading entire DB into memory
    let mut stmt = conn
        .prepare("SELECT payload_json FROM messages")
        .map_err(|e| format!("prepare messages footprint: {e}"))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| format!("query messages footprint: {e}"))?;
    while let Some(row) = rows
        .next()
        .map_err(|e| format!("scan messages footprint: {e}"))?
    {
        let payload: String = row.get(0).map_err(|e| e.to_string())?;
        let total_row_bytes = payload.len() as u64;
        if let Ok(val) = serde_json::from_str::<Value>(&payload) {
            if val.get("deletedAt").is_some_and(|v| !v.is_null()) {
                continue;
            }
            out.message_count += 1;
            if val.get("pinned").and_then(Value::as_bool).unwrap_or(false) {
                out.pinned_count += 1;
            }
            if val.get("kind").and_then(Value::as_str) == Some("context_divider")
                && val
                    .get("summary")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty())
            {
                out.report_count += 1;
            }

            let mut sub_versions_bytes = 0u64;
            let mut sub_git_bytes = 0u64;
            let mut sub_att_bytes = 0u64;

            if let Some(bds) = val.get("buildDiffSummary") {
                if !bds.is_null() {
                    sub_git_bytes = sub_git_bytes.saturating_add(
                        serde_json::to_string(bds)
                            .map(|s| s.len() as u64)
                            .unwrap_or(0),
                    );
                }
            }

            if let Some(versions) = val.get("replyVersions").and_then(Value::as_array) {
                out.version_count += versions.len();
                let mut ver_git = 0u64;
                for v in versions {
                    if let Some(vbds) = v.get("buildDiffSummary") {
                        if !vbds.is_null() {
                            ver_git = ver_git.saturating_add(
                                serde_json::to_string(vbds)
                                    .map(|s| s.len() as u64)
                                    .unwrap_or(0),
                            );
                        }
                    }
                }
                let raw_ver_bytes = serde_json::to_string(versions)
                    .map(|s| s.len() as u64)
                    .unwrap_or(0);
                sub_git_bytes = sub_git_bytes.saturating_add(ver_git);
                sub_versions_bytes = raw_ver_bytes.saturating_sub(ver_git);
            }

            if let Some(atts) = val.get("attachments").and_then(Value::as_array) {
                out.attachment_count += atts.len();
                for a in atts {
                    let url = a.get("url").and_then(Value::as_str).unwrap_or("");
                    if url.starts_with("data:") {
                        out.inline_attachment_count += 1;
                    } else {
                        out.metadata_only_attachment_count += 1;
                    }
                }
                sub_att_bytes = serde_json::to_string(atts)
                    .map(|s| s.len() as u64)
                    .unwrap_or(0);
            }

            let carved = sub_versions_bytes
                .saturating_add(sub_git_bytes)
                .saturating_add(sub_att_bytes);
            let msg_core_bytes = total_row_bytes.saturating_sub(carved);

            out.reply_versions_bytes = out.reply_versions_bytes.saturating_add(sub_versions_bytes);
            out.git_summaries_bytes = out.git_summaries_bytes.saturating_add(sub_git_bytes);
            out.attachments_bytes = out.attachments_bytes.saturating_add(sub_att_bytes);
            out.chat_messages_bytes = out.chat_messages_bytes.saturating_add(msg_core_bytes);
        } else {
            out.message_count += 1;
            out.chat_messages_bytes = out.chat_messages_bytes.saturating_add(total_row_bytes);
        }
    }

    out.total_logical_bytes = out
        .workbench_config_bytes
        .saturating_add(out.chat_messages_bytes)
        .saturating_add(out.reply_versions_bytes)
        .saturating_add(out.attachments_bytes)
        .saturating_add(out.git_summaries_bytes)
        .saturating_add(out.sync_journal_bytes);

    Ok(out)
}

pub fn inspect_storage_footprint_for_store(
    active_store: &LocalStore,
    active_workspace_dir: &Path,
    primary_data_dir: &Path,
    active_copy_id: Option<String>,
) -> Result<StorageFootprintSummary, String> {
    let is_isolated_copy = active_copy_id.is_some();
    let (db_main_bytes, db_wal_bytes, db_shm_bytes) = if let Some(db_path) = active_store.db_path()
    {
        let mut wal_os = db_path.as_os_str().to_os_string();
        wal_os.push("-wal");
        let mut shm_os = db_path.as_os_str().to_os_string();
        shm_os.push("-shm");
        (
            file_len_if_exists(db_path),
            file_len_if_exists(&PathBuf::from(wal_os)),
            file_len_if_exists(&PathBuf::from(shm_os)),
        )
    } else {
        (None, None, None)
    };

    let db_total_bytes = match (db_main_bytes, db_wal_bytes, db_shm_bytes) {
        (Some(m), Some(w), Some(s)) => Some(m.saturating_add(w).saturating_add(s)),
        _ => None,
    };
    let usage_ledger_bytes = file_len_if_exists(&active_workspace_dir.join(LEDGER_FILE_NAME));

    let copies_root = primary_data_dir.join(RESTORED_COPIES_DIR_NAME);
    let restored_copies_list = list_restored_copies_in_dir(primary_data_dir);
    let restored_copies_count = restored_copies_list.len();
    let restored_copies_bytes = sum_dir_bytes(&copies_root);

    // P-08: Never double-count restored_copies_bytes if currently viewing one of those copies!
    let total_physical_bytes = if is_isolated_copy {
        match (db_total_bytes, usage_ledger_bytes) {
            (Some(db), Some(led)) => Some(db.saturating_add(led)),
            _ => None,
        }
    } else {
        match (db_total_bytes, usage_ledger_bytes, restored_copies_bytes) {
            (Some(db), Some(led), Some(cp)) => Some(db.saturating_add(led).saturating_add(cp)),
            _ => None,
        }
    };

    let logical = active_store.with_consistent_read(inspect_logical_breakdown_on_conn)?;

    Ok(StorageFootprintSummary {
        is_isolated_copy,
        active_copy_id,
        physical: PhysicalStorageFiles {
            db_main_bytes,
            db_wal_bytes,
            db_shm_bytes,
            db_total_bytes,
            usage_ledger_bytes,
            restored_copies_bytes,
            restored_copies_count,
            total_physical_bytes,
        },
        logical,
        inspected_at: Utc::now().to_rfc3339(),
    })
}

fn summarize_workspace_entities(conn: &Connection) -> Result<WorkspaceEntitySummary, String> {
    let mut summary = WorkspaceEntitySummary::default();
    let wb_raw: Option<String> = conn
        .query_row(
            "SELECT value_json FROM kv_state WHERE key = 'workbench_v1'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("summarize workbench_v1: {e}"))?;

    if let Some(raw) = wb_raw {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(projects) = val.get("projects").and_then(Value::as_array) {
                for p in projects {
                    if p.get("deletedAt").is_some_and(|v| !v.is_null()) {
                        continue;
                    }
                    if let Some(id) = p.get("id").and_then(Value::as_str).filter(|s| !s.is_empty())
                    {
                        summary.project_ids.insert(id.to_string());
                    }
                }
            }
            if let Some(reqs) = val.get("requirements").and_then(Value::as_array) {
                for r in reqs {
                    if r.get("deletedAt").is_some_and(|v| !v.is_null()) {
                        continue;
                    }
                    if let Some(id) = r.get("id").and_then(Value::as_str).filter(|s| !s.is_empty())
                    {
                        summary.topic_ids.insert(id.to_string());
                    }
                }
            }
            if let Some(bots) = val.get("bots").and_then(Value::as_array) {
                summary.model_count = bots.len();
            }
        }
    }

    let mut stmt = conn
        .prepare("SELECT payload_json FROM messages")
        .map_err(|e| format!("prepare summarize messages: {e}"))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| format!("query summarize messages: {e}"))?;
    while let Some(row) = rows
        .next()
        .map_err(|e| format!("scan summarize messages: {e}"))?
    {
        let payload: String = row.get(0).map_err(|e| e.to_string())?;
        if let Ok(val) = serde_json::from_str::<Value>(&payload) {
            if val.get("deletedAt").is_some_and(|v| !v.is_null()) {
                continue;
            }
            summary.message_count += 1;
            if val.get("pinned").and_then(Value::as_bool).unwrap_or(false) {
                summary.pinned_count += 1;
            }
            if val.get("kind").and_then(Value::as_str) == Some("context_divider")
                && val
                    .get("summary")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty())
            {
                summary.report_count += 1;
            }
            if let Some(vers) = val.get("replyVersions").and_then(Value::as_array) {
                summary.reply_version_count += vers.len();
            }
        } else {
            summary.message_count += 1;
        }
    }

    Ok(summary)
}

pub fn create_workbench_backup_with_opts(
    source_store: &LocalStore,
    source_workspace_dir: &Path,
    dest_file_path: &Path,
    include_usage_ledger: bool,
    allow_partial: bool,
    faults: &BackupFaultInjection,
) -> Result<BackupCreateResult, String> {
    if dest_file_path.as_os_str().is_empty() {
        return Err(
            native_text!("Backup destination path is empty", "备份保存路径不能为空").into(),
        );
    }
    if dest_file_path.exists() {
        return Err(native_text!(
            "Target backup file already exists. Refusing to overwrite an existing backup; choose a new filename.",
            "目标备份文件已存在。为防止覆盖既有备份，请选择新的备份文件名。"
        )
        .into());
    }
    if let Some(parent) = dest_file_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
    {
        fs::create_dir_all(parent).map_err(|e| {
            native_format!(
                "Cannot create backup destination directory: {e}",
                "创建备份目标目录失败: {e}"
            )
        })?;
    }

    // Estimate required bytes and check target disk free space (R-37)
    let est_db_bytes = source_store
        .db_path()
        .and_then(|p| {
            let mut wal = p.as_os_str().to_os_string();
            wal.push("-wal");
            Some(
                file_len_if_exists(p)
                    .unwrap_or(0)
                    .saturating_add(file_len_if_exists(&PathBuf::from(wal)).unwrap_or(0)),
            )
        })
        .unwrap_or(256 * 1024);
    let est_ledger_bytes = if include_usage_ledger {
        file_len_if_exists(&source_workspace_dir.join(LEDGER_FILE_NAME)).unwrap_or(0)
    } else {
        0
    };
    let required_bytes = est_db_bytes
        .saturating_add(est_ledger_bytes)
        .saturating_mul(12)
        .saturating_div(10)
        .saturating_add(2 * 1024 * 1024);

    if let Some(avail) = faults
        .simulated_available_bytes
        .or_else(|| query_available_disk_bytes(dest_file_path))
    {
        if avail < required_bytes {
            return Err(native_format!(
                "Insufficient free disk space on destination volume (available {} B, estimated required {} B).",
                "目标磁盘剩余空间不足（可用 {} 字节，预估至少需要 {} 字节），已安全取消备份。",
                avail,
                required_bytes
            ));
        }
    }

    let seq = NEXT_BACKUP_SEQ.fetch_add(1, Ordering::Relaxed);
    let part_file_name = format!(
        "{}.part.{}.{seq}",
        dest_file_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("moonstone.mbkp"),
        std::process::id()
    );
    let part_path = dest_file_path.with_file_name(part_file_name);
    let _ = fs::remove_file(&part_path);

    let write_outcome = (|| -> Result<BackupManifestV1, String> {
        let mut out_conn = Connection::open(&part_path).map_err(|e| {
            native_format!(
                "Cannot create staging backup archive: {e}",
                "创建备份暂存文件失败: {e}"
            )
        })?;
        out_conn
            .execute_batch(
                "
                PRAGMA journal_mode = DELETE;
                PRAGMA synchronous = FULL;
                CREATE TABLE backup_manifest (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL
                );
                CREATE TABLE backup_kv (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL
                );
                CREATE TABLE backup_messages (
                    id TEXT PRIMARY KEY,
                    chat_id TEXT NOT NULL,
                    bot_id TEXT NOT NULL DEFAULT '',
                    seq_id INTEGER NOT NULL DEFAULT 0,
                    sender_type TEXT NOT NULL,
                    sender_name TEXT NOT NULL,
                    text TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX idx_backup_messages_chat_time_id
                    ON backup_messages (chat_id, created_at ASC, id ASC);
                CREATE TABLE backup_usage_ledger (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT,
                    line_json TEXT NOT NULL
                );
                ",
            )
            .map_err(|e| format!("init backup sqlite schema: {e}"))?;

        let (
            group_count,
            project_count,
            topic_count,
            model_count,
            message_count,
            reply_version_count,
            report_count,
            pinned_count,
            degraded_message_count,
            att_totals,
        ) = source_store.with_consistent_read(|src_conn| {
            verify_sqlite_quick_check(src_conn)?;

            let wb_raw: Option<String> = src_conn
                .query_row(
                    "SELECT value_json FROM kv_state WHERE key = 'workbench_v1'",
                    [],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| format!("read source workbench_v1: {e}"))?;

            let projected_wb = project_portable_workbench_state(wb_raw.as_deref())?;
            let wb_serialized = serde_json::to_string(&projected_wb.json_value)
                .map_err(|e| format!("serialize projected workbench_v1: {e}"))?;

            let tx = out_conn
                .transaction()
                .map_err(|e| format!("begin backup write tx: {e}"))?;
            tx.execute(
                "INSERT INTO backup_kv (key, value_json) VALUES ('workbench_v1', ?1)",
                params![wb_serialized],
            )
            .map_err(|e| format!("insert backup_kv workbench_v1: {e}"))?;

            let mut msg_count = 0usize;
            let mut ver_count = 0usize;
            let mut rep_count = 0usize;
            let mut pin_count = 0usize;
            let mut deg_count = 0usize;
            let mut att_acc = BackupAttachmentStats::default();

            {
                let mut insert_msg = tx
                    .prepare(
                        "INSERT INTO backup_messages
                         (id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    )
                    .map_err(|e| format!("prepare insert backup_messages: {e}"))?;

                let mut src_stmt = src_conn
                    .prepare(
                        "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                         FROM messages
                         ORDER BY created_at ASC, id ASC",
                    )
                    .map_err(|e| format!("prepare source messages stream: {e}"))?;
                let mut rows = src_stmt
                    .query([])
                    .map_err(|e| format!("query source messages stream: {e}"))?;

                while let Some(row) = rows
                    .next()
                    .map_err(|e| format!("scan source message row: {e}"))?
                {
                    let raw_msg = StoredMessage {
                        id: row.get(0).map_err(|e| e.to_string())?,
                        chat_id: row.get(1).map_err(|e| e.to_string())?,
                        bot_id: row.get(2).map_err(|e| e.to_string())?,
                        seq_id: row.get(3).map_err(|e| e.to_string())?,
                        sender_type: row.get(4).map_err(|e| e.to_string())?,
                        sender_name: row.get(5).map_err(|e| e.to_string())?,
                        text: row.get(6).map_err(|e| e.to_string())?,
                        payload_json: row.get(7).map_err(|e| e.to_string())?,
                        created_at: row.get(8).map_err(|e| e.to_string())?,
                    };

                    let projected = project_portable_message(
                        &raw_msg,
                        &projected_wb.valid_chat_ids,
                        allow_partial,
                    )?;
                    if projected.skipped_deleted_or_orphan {
                        continue;
                    }
                    if let Some(clean_msg) = projected.stored {
                        if let Some(fail_at) = faults.simulate_fail_after_messages {
                            if msg_count >= fail_at {
                                return Err(
                                    "SIMULATED_MID_WRITE_FAILURE: disk write interrupted".into()
                                );
                            }
                        }
                        insert_msg
                            .execute(params![
                                clean_msg.id,
                                clean_msg.chat_id,
                                clean_msg.bot_id,
                                clean_msg.seq_id,
                                clean_msg.sender_type,
                                clean_msg.sender_name,
                                clean_msg.text,
                                clean_msg.payload_json,
                                clean_msg.created_at,
                            ])
                            .map_err(|e| format!("insert backup message {}: {e}", clean_msg.id))?;
                        msg_count += 1;
                        ver_count += projected.reply_versions;
                        if projected.is_report {
                            rep_count += 1;
                        }
                        if projected.is_pinned {
                            pin_count += 1;
                        }
                        if projected.degraded {
                            deg_count += 1;
                        }
                        att_acc.total_count += projected.attachments.total_count;
                        att_acc.inline_data_count += projected.attachments.inline_data_count;
                        att_acc.metadata_only_count += projected.attachments.metadata_only_count;
                        att_acc.stripped_external_url_count +=
                            projected.attachments.stripped_external_url_count;
                    }
                }
            }

            tx.commit()
                .map_err(|e| format!("commit backup messages tx: {e}"))?;

            Ok((
                projected_wb.group_count,
                projected_wb.project_count,
                projected_wb.topic_count,
                projected_wb.model_count,
                msg_count,
                ver_count,
                rep_count,
                pin_count,
                deg_count,
                att_acc,
            ))
        })?;

        let mut ledger_record_count = 0usize;
        if include_usage_ledger {
            let ledger_path = source_workspace_dir.join(LEDGER_FILE_NAME);
            if ledger_path.is_file() {
                let file = File::open(&ledger_path)
                    .map_err(|e| format!("open source usage ledger: {e}"))?;
                let reader = BufReader::new(file);
                let tx = out_conn
                    .transaction()
                    .map_err(|e| format!("begin backup ledger tx: {e}"))?;
                {
                    let mut insert_led = tx
                        .prepare("INSERT INTO backup_usage_ledger (line_json) VALUES (?1)")
                        .map_err(|e| format!("prepare insert backup ledger: {e}"))?;
                    for line_res in reader.lines() {
                        let Ok(line) = line_res else {
                            continue;
                        };
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if let Ok(rec) = serde_json::from_str::<LedgerRecord>(trimmed) {
                            if rec.validate().is_ok() {
                                let canonical = serde_json::to_string(&rec)
                                    .map_err(|e| format!("serialize ledger record: {e}"))?;
                                insert_led
                                    .execute(params![canonical])
                                    .map_err(|e| format!("insert ledger record: {e}"))?;
                                ledger_record_count += 1;
                            }
                        }
                    }
                }
                tx.commit()
                    .map_err(|e| format!("commit backup ledger tx: {e}"))?;
            }
        }

        // Post-write security & integrity scan BEFORE writing manifest or renaming!
        verify_sanitized_backup_conn(&out_conn)?;

        let content_sha256 = compute_backup_content_sha256(&out_conn)?;
        let backup_status = if degraded_message_count > 0 {
            "partial".to_string()
        } else {
            "complete".to_string()
        };

        let manifest = BackupManifestV1 {
            format_version: BACKUP_FORMAT_VERSION.to_string(),
            min_reader_version: BACKUP_MIN_READER_VERSION.to_string(),
            app_version: current_app_version(),
            created_at: Utc::now().to_rfc3339(),
            backup_status,
            content_sha256,
            includes_usage_ledger: include_usage_ledger,
            project_count,
            group_count,
            topic_count,
            message_count,
            reply_version_count,
            report_count,
            pinned_count,
            model_count,
            degraded_message_count,
            usage_ledger_record_count: ledger_record_count,
            attachments: att_totals,
            scope: build_scope_manifest(include_usage_ledger),
        };
        let manifest_json =
            serde_json::to_string(&manifest).map_err(|e| format!("serialize manifest: {e}"))?;
        out_conn
            .execute(
                "INSERT INTO backup_manifest (key, value_json) VALUES ('manifest_v1', ?1)",
                params![manifest_json],
            )
            .map_err(|e| format!("insert backup_manifest: {e}"))?;

        verify_sqlite_quick_check(&out_conn)?;
        out_conn
            .close()
            .map_err(|(_, e)| format!("close backup archive handle: {e}"))?;

        Ok(manifest)
    })();

    let manifest = match write_outcome {
        Ok(m) => m,
        Err(err) => {
            let _ = fs::remove_file(&part_path);
            return Err(err);
        }
    };

    if dest_file_path.exists() {
        let _ = fs::remove_file(&part_path);
        return Err(native_text!(
            "Target backup file was created concurrently; refusing to overwrite.",
            "目标备份文件已存在，已拒绝覆盖并清理暂存文件。"
        )
        .into());
    }

    if let Err(err) = fs::rename(&part_path, dest_file_path) {
        let _ = fs::remove_file(&part_path);
        return Err(native_format!(
            "Failed to finalize backup file: {err}",
            "完成备份文件写入失败: {err}"
        ));
    }

    let file_size_bytes = fs::metadata(dest_file_path)
        .map(|m| m.len())
        .unwrap_or(0);

    Ok(BackupCreateResult {
        file_path: dest_file_path.to_string_lossy().into_owned(),
        file_size_bytes,
        manifest,
    })
}

fn make_diff_metric(current: usize, backup: usize) -> BackupDiffMetric {
    BackupDiffMetric {
        current,
        backup,
        delta: (backup as i64) - (current as i64),
        common_count: None,
        only_in_backup_count: None,
        only_in_current_count: None,
    }
}

fn make_id_set_diff_metric(current_ids: &HashSet<String>, backup_ids: &HashSet<String>) -> BackupDiffMetric {
    let common = current_ids.intersection(backup_ids).count();
    let only_backup = backup_ids.difference(current_ids).count();
    let only_current = current_ids.difference(backup_ids).count();
    BackupDiffMetric {
        current: current_ids.len(),
        backup: backup_ids.len(),
        delta: (backup_ids.len() as i64) - (current_ids.len() as i64),
        common_count: Some(common),
        only_in_backup_count: Some(only_backup),
        only_in_current_count: Some(only_current),
    }
}

pub fn inspect_workbench_backup_for_store(
    active_store: &LocalStore,
    backup_file_path: &Path,
) -> Result<BackupInspectionResult, String> {
    let file_path_str = backup_file_path.to_string_lossy().into_owned();
    let file_name = backup_file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("backup.mbkp")
        .to_string();

    let fail_inspection = |size: u64,
                           quick_ok: bool,
                           fmt_ok: bool,
                           hash_ok: bool,
                           broken: Vec<String>,
                           manifest: Option<BackupManifestV1>,
                           code: &str,
                           msg: String|
     -> BackupInspectionResult {
        BackupInspectionResult {
            file_path: file_path_str.clone(),
            file_name: file_name.clone(),
            file_size_bytes: size,
            can_restore: false,
            error_code: Some(code.to_string()),
            error_message: Some(msg),
            sqlite_quick_check_ok: quick_ok,
            format_compatible: fmt_ok,
            checksum_verified: hash_ok,
            broken_link_count: broken.len(),
            broken_links: broken,
            manifest,
            diff: None,
        }
    };

    let meta = match fs::metadata(backup_file_path) {
        Ok(m) if m.is_file() => m,
        Ok(_) => {
            return Ok(fail_inspection(
                0,
                false,
                false,
                false,
                Vec::new(),
                None,
                "NOT_A_FILE",
                native_text!("Selected path is not a file.", "所选路径不是有效文件。").into(),
            ));
        }
        Err(e) => {
            return Ok(fail_inspection(
                0,
                false,
                false,
                false,
                Vec::new(),
                None,
                "FILE_NOT_FOUND",
                native_format!(
                    "Cannot read backup file: {e}",
                    "无法读取所选备份文件: {e}"
                ),
            ));
        }
    };
    let file_size = meta.len();
    if file_size < 100 {
        return Ok(fail_inspection(
            file_size,
            false,
            false,
            false,
            Vec::new(),
            None,
            "INVALID_SQLITE_HEADER",
            native_text!(
                "File is too small or truncated; not a valid Moonstone backup archive.",
                "文件过小或已截断，不是有效的 Moonstone 备份包。"
            )
            .into(),
        ));
    }

    // Verify standard 16-byte SQLite header before invoking rusqlite
    let mut header = [0u8; 16];
    {
        let mut f = match File::open(backup_file_path) {
            Ok(file) => file,
            Err(e) => {
                return Ok(fail_inspection(
                    file_size,
                    false,
                    false,
                    false,
                    Vec::new(),
                    None,
                    "OPEN_FAILED",
                    native_format!("Cannot open backup file: {e}", "打开备份文件失败: {e}"),
                ));
            }
        };
        if f.read_exact(&mut header).is_err() || &header != b"SQLite format 3\0" {
            return Ok(fail_inspection(
                file_size,
                false,
                false,
                false,
                Vec::new(),
                None,
                "INVALID_SQLITE_HEADER",
                native_text!(
                    "Invalid file header: expected a Moonstone SQLite backup archive.",
                    "文件头校验失败：不是有效的 Moonstone 单文件 SQLite 备份包。"
                )
                .into(),
            ));
        }
    }

    let conn = match Connection::open_with_flags(
        backup_file_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) {
        Ok(c) => c,
        Err(e) => {
            return Ok(fail_inspection(
                file_size,
                false,
                false,
                false,
                Vec::new(),
                None,
                "SQLITE_OPEN_ERROR",
                native_format!(
                    "SQLite could not open backup archive: {e}",
                    "SQLite 无法打开该备份文件: {e}"
                ),
            ));
        }
    };

    if let Err(err) = verify_sqlite_quick_check(&conn) {
        return Ok(fail_inspection(
            file_size,
            false,
            false,
            false,
            Vec::new(),
            None,
            "SQLITE_CORRUPT",
            native_format!(
                "Backup database failed integrity check: {err}",
                "备份文件数据库完整性校验失败: {err}"
            ),
        ));
    }

    // Check required core tables exist
    for required_table in ["backup_manifest", "backup_kv", "backup_messages"] {
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                params![required_table],
                |row| row.get(0),
            )
            .unwrap_or(false);
        if !exists {
            return Ok(fail_inspection(
                file_size,
                true,
                false,
                false,
                Vec::new(),
                None,
                "MISSING_CORE_TABLES",
                native_format!(
                    "Backup archive is missing required table '{required_table}'.",
                    "备份文件缺少核心数据表 '{required_table}'，无法恢复。"
                ),
            ));
        }
    }

    let manifest_raw: String = match conn
        .query_row(
            "SELECT value_json FROM backup_manifest WHERE key = 'manifest_v1'",
            [],
            |row| row.get(0),
        )
        .optional()
    {
        Ok(Some(s)) => s,
        _ => {
            return Ok(fail_inspection(
                file_size,
                true,
                false,
                false,
                Vec::new(),
                None,
                "MISSING_MANIFEST",
                native_text!(
                    "Backup manifest is missing from archive.",
                    "备份文件缺少 manifest_v1 清单记录，无法核验版本与哈希。"
                )
                .into(),
            ));
        }
    };

    let manifest: BackupManifestV1 = match serde_json::from_str(&manifest_raw) {
        Ok(m) => m,
        Err(e) => {
            return Ok(fail_inspection(
                file_size,
                true,
                false,
                false,
                Vec::new(),
                None,
                "INVALID_MANIFEST",
                native_format!(
                    "Backup manifest JSON is malformed: {e}",
                    "备份清单 JSON 解析失败: {e}"
                ),
            ));
        }
    };

    if manifest.format_version != BACKUP_FORMAT_VERSION {
        return Ok(fail_inspection(
            file_size,
            true,
            false,
            false,
            Vec::new(),
            Some(manifest.clone()),
            "UNSUPPORTED_FORMAT_VERSION",
            native_format!(
                "Unsupported backup format '{}' (supported: '{}').",
                "不支持的备份格式版本 '{}'（当前版本仅支持 '{}'）。",
                manifest.format_version,
                BACKUP_FORMAT_VERSION
            ),
        ));
    }

    if is_newer_version(BACKUP_READER_CAPABILITY_VERSION, &manifest.min_reader_version) {
        return Ok(fail_inspection(
            file_size,
            true,
            false,
            false,
            Vec::new(),
            Some(manifest.clone()),
            "NEWER_APP_REQUIRED",
            native_format!(
                "This backup requires Moonstone v{} or newer to restore.",
                "该备份文件至少需要升级至 Moonstone v{} 或更高版本才能恢复。",
                manifest.min_reader_version
            ),
        ));
    }

    if !matches!(manifest.backup_status.as_str(), "complete" | "partial") {
        return Ok(fail_inspection(
            file_size,
            true,
            false,
            false,
            Vec::new(),
            Some(manifest.clone()),
            "INVALID_BACKUP_STATUS",
            native_format!(
                "Backup status '{}' is not restorable.",
                "备份状态 '{}' 非可恢复状态，已拒绝恢复。",
                manifest.backup_status
            ),
        ));
    }

    // Content SHA-256 verification
    let actual_sha256 = match compute_backup_content_sha256(&conn) {
        Ok(h) => h,
        Err(e) => {
            return Ok(fail_inspection(
                file_size,
                true,
                true,
                false,
                Vec::new(),
                Some(manifest),
                "HASH_COMPUTE_ERROR",
                native_format!("Failed to compute content hash: {e}", "计算备份内容哈希失败: {e}"),
            ));
        }
    };
    if !actual_sha256.eq_ignore_ascii_case(&manifest.content_sha256) {
        return Ok(fail_inspection(
            file_size,
            true,
            true,
            false,
            Vec::new(),
            Some(manifest),
            "CHECKSUM_MISMATCH",
            native_text!(
                "Backup content SHA-256 checksum mismatch; archive was modified or corrupted.",
                "备份内容 SHA-256 哈希校验不匹配：文件可能已损坏或被篡改，已阻断恢复。"
            )
            .into(),
        ));
    }

    // Parse workbench_v1 and check referential integrity / broken links
    let wb_raw: String = match conn.query_row(
        "SELECT value_json FROM backup_kv WHERE key = 'workbench_v1'",
        [],
        |row| row.get(0),
    ) {
        Ok(s) => s,
        Err(e) => {
            return Ok(fail_inspection(
                file_size,
                true,
                true,
                true,
                Vec::new(),
                Some(manifest),
                "MISSING_WORKBENCH_STATE",
                native_format!("Missing workbench_v1 state: {e}", "缺少 workbench_v1 核心状态: {e}"),
            ));
        }
    };
    let wb_val: Value = match serde_json::from_str(&wb_raw) {
        Ok(v) => v,
        Err(e) => {
            return Ok(fail_inspection(
                file_size,
                true,
                true,
                true,
                Vec::new(),
                Some(manifest),
                "CORRUPT_WORKBENCH_JSON",
                native_format!("Corrupted workbench_v1 JSON: {e}", "备份内 workbench_v1 JSON 已损坏: {e}"),
            ));
        }
    };

    let mut broken_links: Vec<String> = Vec::new();
    let mut backup_project_ids = HashSet::new();
    let mut backup_topic_ids = HashSet::new();
    let mut backup_req_chat_ids = HashSet::new();

    if let Some(projects) = wb_val.get("projects").and_then(Value::as_array) {
        for p in projects {
            if let Some(pid) = p.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                backup_project_ids.insert(pid.to_string());
            } else {
                broken_links.push("project missing non-empty id".into());
            }
        }
    } else {
        broken_links.push("workbench_v1 missing projects array".into());
    }

    if let Some(reqs) = wb_val.get("requirements").and_then(Value::as_array) {
        for r in reqs {
            let rid = r.get("id").and_then(Value::as_str).unwrap_or("");
            let pid = r.get("projectId").and_then(Value::as_str).unwrap_or("");
            let cid = r.get("chatId").and_then(Value::as_str).unwrap_or("");
            if rid.is_empty() || cid.is_empty() {
                broken_links.push(format!("topic '{rid}' missing id or chatId"));
                continue;
            }
            if !backup_project_ids.contains(pid) {
                broken_links.push(format!(
                    "topic '{rid}' references missing projectId '{pid}'"
                ));
            }
            backup_topic_ids.insert(rid.to_string());
            backup_req_chat_ids.insert(cid.to_string());
        }
    } else {
        broken_links.push("workbench_v1 missing requirements array".into());
    }

    if let Some(memories) = wb_val.get("projectMemories").and_then(Value::as_array) {
        for mem in memories {
            let mid = mem.get("id").and_then(Value::as_str).unwrap_or("");
            let pid = mem.get("projectId").and_then(Value::as_str).unwrap_or("");
            if mid.is_empty() || !backup_project_ids.contains(pid) {
                broken_links.push(format!(
                    "projectMemory '{mid}' references missing projectId '{pid}'"
                ));
            }
        }
    }

    let backup_model_count = wb_val
        .get("bots")
        .and_then(Value::as_array)
        .map(|a| a.len())
        .unwrap_or(0);

    let mut backup_msg_ids = HashSet::new();
    let mut backup_msg_versions: std::collections::HashMap<String, HashSet<String>> =
        std::collections::HashMap::new();
    let mut backup_msg_count = 0usize;
    let mut backup_ver_count = 0usize;
    let mut backup_rep_count = 0usize;
    let mut backup_pin_count = 0usize;

    {
        let mut stmt = conn
            .prepare("SELECT id, chat_id, payload_json FROM backup_messages")
            .map_err(|e| format!("prepare inspect backup_messages: {e}"))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| format!("query inspect backup_messages: {e}"))?;
        while let Some(row) = rows
            .next()
            .map_err(|e| format!("scan inspect backup_messages: {e}"))?
        {
            let id: String = row.get(0).map_err(|e| e.to_string())?;
            let cid: String = row.get(1).map_err(|e| e.to_string())?;
            let payload: String = row.get(2).map_err(|e| e.to_string())?;
            backup_msg_count += 1;
            backup_msg_ids.insert(id.clone());

            if cid.starts_with("grp:") && !backup_req_chat_ids.contains(&cid) {
                broken_links.push(format!(
                    "message '{id}' references missing topic chatId '{cid}'"
                ));
            }
            match serde_json::from_str::<Value>(&payload) {
                Ok(mval) => {
                    if mval.get("pinned").and_then(Value::as_bool).unwrap_or(false) {
                        backup_pin_count += 1;
                    }
                    if mval.get("kind").and_then(Value::as_str) == Some("context_divider")
                        && mval
                            .get("summary")
                            .and_then(Value::as_str)
                            .is_some_and(|s| !s.trim().is_empty())
                    {
                        backup_rep_count += 1;
                    }
                    let mut vids = HashSet::new();
                    if let Some(vers) = mval.get("replyVersions").and_then(Value::as_array) {
                        backup_ver_count += vers.len();
                        for v in vers {
                            if let Some(vid) = v
                                .get("versionId")
                                .and_then(Value::as_str)
                                .filter(|s| !s.is_empty())
                            {
                                vids.insert(vid.to_string());
                            }
                        }
                    }
                    if let Some(active_vid) = mval
                        .get("activeVersionId")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        if !vids.contains(active_vid) {
                            broken_links.push(format!(
                                "message '{id}' references missing activeVersionId '{active_vid}'"
                            ));
                        }
                    }
                    backup_msg_versions.insert(id, vids);
                }
                Err(_) => {
                    broken_links.push(format!("message '{id}' has unparseable JSON payload"));
                }
            }
        }
    }

    // Verify turnAdoptionsByChat references if present
    if let Some(adoptions_by_chat) = wb_val.get("turnAdoptionsByChat").and_then(Value::as_object) {
        for (cid, inner) in adoptions_by_chat {
            if let Some(inner_map) = inner.as_object() {
                for (tkey, rec) in inner_map {
                    let adopted_mid = rec
                        .get("adoptedMessageId")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let adopted_vid = rec
                        .get("adoptedVersionId")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if !adopted_mid.is_empty() && !backup_msg_ids.contains(adopted_mid) {
                        broken_links.push(format!(
                            "turnAdoption '{cid}/{tkey}' references missing adoptedMessageId '{adopted_mid}'"
                        ));
                    } else if !adopted_mid.is_empty() && !adopted_vid.is_empty() {
                        if let Some(vset) = backup_msg_versions.get(adopted_mid) {
                            if !vset.is_empty() && !vset.contains(adopted_vid) {
                                broken_links.push(format!(
                                    "turnAdoption '{cid}/{tkey}' references missing adoptedVersionId '{adopted_vid}'"
                                ));
                            }
                        }
                    }
                }
            }
        }
    }

    if !broken_links.is_empty() {
        let count = broken_links.len();
        return Ok(fail_inspection(
            file_size,
            true,
            true,
            true,
            broken_links,
            Some(manifest),
            "BROKEN_REFERENCES",
            native_format!(
                "Backup failed referential integrity check ({count} broken reference(s) detected).",
                "备份文件引用断链校验未通过（检出 {count} 处缺失项目/话题/版本引用），已阻断恢复。"
            ),
        ));
    }

    // Compare against current active workspace
    let current = active_store.with_consistent_read(summarize_workspace_entities)?;
    let diff = BackupWorkspaceDiff {
        projects: make_id_set_diff_metric(&current.project_ids, &backup_project_ids),
        topics: make_id_set_diff_metric(&current.topic_ids, &backup_topic_ids),
        messages: make_diff_metric(current.message_count, backup_msg_count),
        reply_versions: make_diff_metric(current.reply_version_count, backup_ver_count),
        reports: make_diff_metric(current.report_count, backup_rep_count),
        pinned_messages: make_diff_metric(current.pinned_count, backup_pin_count),
        models: make_diff_metric(current.model_count, backup_model_count),
    };

    Ok(BackupInspectionResult {
        file_path: file_path_str,
        file_name,
        file_size_bytes: file_size,
        can_restore: true,
        error_code: None,
        error_message: None,
        sqlite_quick_check_ok: true,
        format_compatible: true,
        checksum_verified: true,
        broken_link_count: 0,
        broken_links: Vec::new(),
        manifest: Some(manifest),
        diff: Some(diff),
    })
}

fn validate_safe_copy_id(copy_id: &str) -> Result<String, String> {
    let trimmed = copy_id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 80
        || trimmed.ends_with(".staging")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(native_text!("Invalid restored copy ID", "无效的恢复副本标识").into());
    }
    Ok(trimmed.to_string())
}

pub fn list_restored_copies_in_dir(primary_data_dir: &Path) -> Vec<RestoredCopySummary> {
    let root = primary_data_dir.join(RESTORED_COPIES_DIR_NAME);
    let Ok(entries) = fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() {
            continue;
        }
        let dir_name = entry.file_name().to_string_lossy().to_string();
        if dir_name.ends_with(".staging") {
            continue;
        }
        let dir_path = entry.path();
        let meta_path = dir_path.join(COPY_META_FILE_NAME);
        let db_path = dir_path.join("moonstone.db");
        if !meta_path.is_file() || !db_path.is_file() {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&meta_path) {
            if let Ok(mut summary) = serde_json::from_str::<RestoredCopySummary>(&raw) {
                summary.disk_bytes = sum_dir_bytes(&dir_path).unwrap_or(summary.disk_bytes);
                out.push(summary);
            }
        }
    }
    out.sort_by(|a, b| b.restored_at.cmp(&a.restored_at));
    out
}

pub fn restore_workbench_backup_to_copy_with_opts(
    active_store_for_diff: &LocalStore,
    primary_data_dir: &Path,
    backup_file_path: &Path,
    custom_label: Option<&str>,
    faults: &BackupFaultInjection,
) -> Result<RestoredCopySummary, String> {
    let inspection = inspect_workbench_backup_for_store(active_store_for_diff, backup_file_path)?;
    if !inspection.can_restore {
        return Err(inspection.error_message.unwrap_or_else(|| {
            native_text!("Backup validation failed.", "备份文件校验未通过，无法恢复。").into()
        }));
    }
    let manifest = inspection
        .manifest
        .ok_or_else(|| "missing manifest after valid inspection".to_string())?;

    let copies_root = primary_data_dir.join(RESTORED_COPIES_DIR_NAME);
    fs::create_dir_all(&copies_root).map_err(|e| {
        native_format!(
            "Cannot create restored_copies directory: {e}",
            "创建恢复副本根目录失败: {e}"
        )
    })?;

    let required_bytes = inspection
        .file_size_bytes
        .saturating_mul(15)
        .saturating_div(10)
        .saturating_add(2 * 1024 * 1024);
    if let Some(avail) = faults
        .simulated_available_bytes
        .or_else(|| query_available_disk_bytes(&copies_root))
    {
        if avail < required_bytes {
            return Err(native_format!(
                "Insufficient free disk space to create isolated restored copy (available {} B, required {} B).",
                "磁盘剩余空间不足，无法创建独立恢复副本（可用 {} 字节，至少需要 {} 字节）。",
                avail,
                required_bytes
            ));
        }
    }

    let seq = NEXT_BACKUP_SEQ.fetch_add(1, Ordering::Relaxed);
    let now = Utc::now();
    let copy_id = format!("copy_{}_{seq}", now.timestamp_millis());
    let staging_dir = copies_root.join(format!("{copy_id}.staging"));
    let final_dir = copies_root.join(&copy_id);
    if final_dir.exists() {
        return Err("Restored copy ID collision; please retry.".into());
    }
    let _ = fs::remove_dir_all(&staging_dir);
    fs::create_dir_all(&staging_dir)
        .map_err(|e| format!("create staging restore dir: {e}"))?;

    let label = custom_label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            format!(
                "{} ({})",
                inspection.file_name,
                now.format("%Y-%m-%d %H:%M:%S")
            )
        });

    let stage_outcome = (|| -> Result<RestoredCopySummary, String> {
        let backup_conn = Connection::open_with_flags(
            backup_file_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| format!("open backup read-only for restore: {e}"))?;

        let wb_raw: String = backup_conn
            .query_row(
                "SELECT value_json FROM backup_kv WHERE key = 'workbench_v1'",
                [],
                |row| row.get(0),
            )
            .map_err(|e| format!("read backup workbench_v1: {e}"))?;

        // Re-project through allowlist AND attach clean isolated sync/permission defaults (`P-15`, `R-36`)
        let mut projected = project_portable_workbench_state(Some(&wb_raw))?;
        if let Some(root_obj) = projected.json_value.as_object_mut() {
            root_obj.insert("externalSendAckBotIds".into(), Value::Array(Vec::new()));
            root_obj.insert("localProjectPaths".into(), Value::Object(Map::new()));
            root_obj.insert("pendingSyncOps".into(), Value::Array(Vec::new()));
            root_obj.insert("syncOutboxes".into(), Value::Object(Map::new()));
            root_obj.insert("deferredSyncPatches".into(), Value::Object(Map::new()));
            root_obj.insert(
                "quarantinedSyncEventsBySpace".into(),
                Value::Object(Map::new()),
            );
            root_obj.insert("chatDraftsByChat".into(), Value::Object(Map::new()));
            root_obj.insert(
                "syncConfig".into(),
                json!({
                    "enabled": false,
                    "syncDir": "",
                    "deviceId": format!("restored_{copy_id}"),
                    "e2eeEnabled": false,
                    "devRoots": [],
                    "watermarks": {}
                }),
            );
        }
        let clean_wb_json = serde_json::to_string(&projected.json_value)
            .map_err(|e| format!("serialize restored workbench_v1: {e}"))?;

        let target_db_path = staging_dir.join("moonstone.db");
        {
            let target_store = LocalStore::open(&target_db_path)?;
            target_store.set_kv("workbench_v1", &clean_wb_json)?;

            let mut stmt = backup_conn
                .prepare(
                    "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                     FROM backup_messages
                     ORDER BY created_at ASC, id ASC",
                )
                .map_err(|e| format!("prepare restore messages: {e}"))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| format!("query restore messages: {e}"))?;
            let mut restored_msgs = 0usize;
            while let Some(row) = rows
                .next()
                .map_err(|e| format!("scan restore message: {e}"))?
            {
                if let Some(fail_at) = faults.simulate_fail_after_messages {
                    if restored_msgs >= fail_at {
                        return Err("SIMULATED_RESTORE_INTERRUPT: staging aborted".into());
                    }
                }
                let raw_msg = StoredMessage {
                    id: row.get(0).map_err(|e| e.to_string())?,
                    chat_id: row.get(1).map_err(|e| e.to_string())?,
                    bot_id: row.get(2).map_err(|e| e.to_string())?,
                    seq_id: row.get(3).map_err(|e| e.to_string())?,
                    sender_type: row.get(4).map_err(|e| e.to_string())?,
                    sender_name: row.get(5).map_err(|e| e.to_string())?,
                    text: row.get(6).map_err(|e| e.to_string())?,
                    payload_json: row.get(7).map_err(|e| e.to_string())?,
                    created_at: row.get(8).map_err(|e| e.to_string())?,
                };
                // Re-project message to ensure zero regenerateRecipientId / external file URLs even on crafted backups
                let clean_outcome =
                    project_portable_message(&raw_msg, &projected.valid_chat_ids, true)?;
                if let Some(clean_msg) = clean_outcome.stored {
                    target_store.upsert_with_ops(&clean_msg, &[])?;
                    restored_msgs += 1;
                }
            }
            assert!(
                target_store.pending_sync_ops()?.is_empty(),
                "restored copy must have zero queued sync outbox entries"
            );
            target_store.with_consistent_read(verify_sqlite_quick_check)?;
        }

        // Optional usage_ledger.jsonl restore
        let has_ledger_table: bool = backup_conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'backup_usage_ledger')",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);
        if manifest.includes_usage_ledger && has_ledger_table {
            let mut led_stmt = backup_conn
                .prepare("SELECT line_json FROM backup_usage_ledger ORDER BY seq ASC")
                .map_err(|e| format!("prepare restore ledger: {e}"))?;
            let mut led_rows = led_stmt
                .query([])
                .map_err(|e| format!("query restore ledger: {e}"))?;
            let mut ledger_file: Option<File> = None;
            while let Some(row) = led_rows
                .next()
                .map_err(|e| format!("scan restore ledger: {e}"))?
            {
                let line: String = row.get(0).map_err(|e| e.to_string())?;
                if let Ok(rec) = serde_json::from_str::<LedgerRecord>(&line) {
                    if rec.validate().is_ok() {
                        let f = match ledger_file.as_mut() {
                            Some(existing) => existing,
                            None => {
                                let created =
                                    File::create(staging_dir.join(LEDGER_FILE_NAME))
                                        .map_err(|e| format!("create restored ledger: {e}"))?;
                                ledger_file.insert(created)
                            }
                        };
                        let canonical = serde_json::to_string(&rec)
                            .map_err(|e| format!("serialize restored ledger: {e}"))?;
                        writeln!(f, "{canonical}")
                            .map_err(|e| format!("write restored ledger: {e}"))?;
                    }
                }
            }
            if let Some(f) = ledger_file {
                f.sync_data()
                    .map_err(|e| format!("sync restored ledger: {e}"))?;
            }
        }

        let mut summary = RestoredCopySummary {
            copy_id: copy_id.clone(),
            label,
            source_backup_file_name: inspection.file_name,
            source_backup_created_at: manifest.created_at,
            restored_at: now.to_rfc3339(),
            backup_status: manifest.backup_status,
            project_count: manifest.project_count,
            topic_count: manifest.topic_count,
            message_count: manifest.message_count,
            includes_usage_ledger: manifest.includes_usage_ledger,
            content_sha256: manifest.content_sha256,
            disk_bytes: 0,
        };
        let meta_json = serde_json::to_string_pretty(&summary)
            .map_err(|e| format!("serialize copy_meta.json: {e}"))?;
        fs::write(staging_dir.join(COPY_META_FILE_NAME), meta_json.as_bytes())
            .map_err(|e| format!("write copy_meta.json: {e}"))?;
        summary.disk_bytes = sum_dir_bytes(&staging_dir).unwrap_or(0);
        Ok(summary)
    })();

    let mut summary = match stage_outcome {
        Ok(s) => s,
        Err(err) => {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(err);
        }
    };

    if let Err(err) = fs::rename(&staging_dir, &final_dir) {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(native_format!(
            "Failed to finalize restored copy directory: {err}",
            "完成独立恢复副本落盘失败: {err}"
        ));
    }
    summary.disk_bytes = sum_dir_bytes(&final_dir).unwrap_or(summary.disk_bytes);
    Ok(summary)
}

// ============================================================================
// Tauri Commands
// ============================================================================

#[tauri::command]
pub fn inspect_storage_footprint(
    state: State<'_, AppState>,
) -> Result<StorageFootprintSummary, String> {
    let active_store = state.active_store()?;
    let active_dir = state.active_workspace_dir()?;
    let active_copy_id = state
        .active_copy
        .lock()
        .map_err(|_| "active copy mutex poisoned".to_string())?
        .as_ref()
        .map(|c| c.info.copy_id.clone());
    inspect_storage_footprint_for_store(
        &active_store,
        &active_dir,
        &state.data_dir,
        active_copy_id,
    )
}

#[tauri::command]
pub async fn create_workbench_backup(
    state: State<'_, AppState>,
    file_path: String,
    include_usage_ledger: Option<bool>,
    allow_partial: Option<bool>,
) -> Result<BackupCreateResult, String> {
    let active_store = state.active_store()?;
    let active_dir = state.active_workspace_dir()?;
    let dest = PathBuf::from(file_path.trim());
    let inc_ledger = include_usage_ledger.unwrap_or(false);
    let partial = allow_partial.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        create_workbench_backup_with_opts(
            &active_store,
            &active_dir,
            &dest,
            inc_ledger,
            partial,
            &BackupFaultInjection::default(),
        )
    })
    .await
    .map_err(|e| native_format!("Backup task failed: {e}", "执行备份任务异常: {e}"))?
}

#[tauri::command]
pub async fn inspect_workbench_backup(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<BackupInspectionResult, String> {
    let active_store = state.active_store()?;
    let target = PathBuf::from(file_path.trim());
    tauri::async_runtime::spawn_blocking(move || {
        inspect_workbench_backup_for_store(&active_store, &target)
    })
    .await
    .map_err(|e| native_format!("Inspect backup task failed: {e}", "校验备份文件任务异常: {e}"))?
}

#[tauri::command]
pub async fn restore_workbench_backup_to_copy(
    state: State<'_, AppState>,
    file_path: String,
    label: Option<String>,
) -> Result<RestoredCopySummary, String> {
    let active_store = state.active_store()?;
    let primary_data_dir = state.data_dir.clone();
    let target = PathBuf::from(file_path.trim());
    tauri::async_runtime::spawn_blocking(move || {
        restore_workbench_backup_to_copy_with_opts(
            &active_store,
            &primary_data_dir,
            &target,
            label.as_deref(),
            &BackupFaultInjection::default(),
        )
    })
    .await
    .map_err(|e| native_format!("Restore backup task failed: {e}", "恢复备份副本任务异常: {e}"))?
}

#[tauri::command]
pub fn list_restored_copies(state: State<'_, AppState>) -> Result<Vec<RestoredCopySummary>, String> {
    Ok(list_restored_copies_in_dir(&state.data_dir))
}

#[tauri::command]
pub fn get_active_workspace_copy(
    state: State<'_, AppState>,
) -> Result<ActiveWorkspaceCopyInfo, String> {
    let guard = state
        .active_copy
        .lock()
        .map_err(|_| "active copy mutex poisoned".to_string())?;
    Ok(ActiveWorkspaceCopyInfo {
        is_isolated_copy: guard.is_some(),
        copy: guard.as_ref().map(|c| c.info.clone()),
    })
}

#[tauri::command]
pub fn switch_active_workspace_copy(
    state: State<'_, AppState>,
    copy_id: Option<String>,
) -> Result<ActiveWorkspaceCopyInfo, String> {
    {
        let locks = state
            .locks
            .lock()
            .map_err(|_| "lock registry poisoned".to_string())?;
        if !locks.is_empty() {
            return Err(native_text!(
                "An active writable build task is holding a project write lock. Stop or complete it before switching workspace copies.",
                "当前有正在执行的可写任务持有项目写锁，请先停止或等待其完成后再切换工作区副本。"
            )
            .into());
        }
    }

    let cleaned_id = copy_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut guard = state
        .active_copy
        .lock()
        .map_err(|_| "active copy mutex poisoned".to_string())?;

    let Some(target_id_raw) = cleaned_id else {
        *guard = None;
        let _ = state.primary_store();
        return Ok(ActiveWorkspaceCopyInfo {
            is_isolated_copy: false,
            copy: None,
        });
    };

    let safe_id = validate_safe_copy_id(target_id_raw)?;
    let copy_dir = state
        .data_dir
        .join(RESTORED_COPIES_DIR_NAME)
        .join(&safe_id);
    let meta_path = copy_dir.join(COPY_META_FILE_NAME);
    let db_path = copy_dir.join("moonstone.db");
    if !meta_path.is_file() || !db_path.is_file() {
        return Err(native_format!(
            "Restored copy '{}' does not exist or is incomplete.",
            "未找到独立恢复副本 '{}' 或副本文件不完整。",
            safe_id
        ));
    }
    let meta_raw = fs::read_to_string(&meta_path)
        .map_err(|e| format!("read restored copy metadata: {e}"))?;
    let mut info: RestoredCopySummary = serde_json::from_str(&meta_raw)
        .map_err(|e| format!("parse restored copy metadata: {e}"))?;
    info.disk_bytes = sum_dir_bytes(&copy_dir).unwrap_or(info.disk_bytes);

    let copy_store = Arc::new(LocalStore::open(&db_path)?);
    *guard = Some(ActiveRestoredCopyState {
        info: info.clone(),
        copy_dir,
        store: copy_store,
    });

    Ok(ActiveWorkspaceCopyInfo {
        is_isolated_copy: true,
        copy: Some(info),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage_ledger::{record_bot_usage_to_dir, BotUsageRecordInput};

    fn temp_backup_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "moonstone_backup_{tag}_{}_{nanos}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn seed_sensitive_store(dir: &Path) -> LocalStore {
        let db_path = dir.join("moonstone.db");
        let store = LocalStore::open(&db_path).unwrap();
        let wb = json!({
            "locale": "zh-CN",
            "themeMode": "dark",
            "externalSendAckBotIds": ["bot_deepseek_secret_ack"],
            "localProjectPaths": {
                "proj_1": {
                    "workDir": "C:\\Users\\Alice\\FICTIONAL_SECRET_WORKDIR_991",
                    "writeDirs": ["C:\\Users\\Alice\\FICTIONAL_SECRET_WRITEDIR_992"]
                }
            },
            "syncConfig": {
                "enabled": true,
                "syncDir": "C:\\Users\\Alice\\Dropbox\\FICTIONAL_SYNC_DIR_993",
                "deviceId": "dev_secret_device_994",
                "e2eeEnabled": true,
                "watermarks": { "peer_a.ops.jsonl": 4096 }
            },
            "pendingSyncOps": [{
                "schema": "moonstone.sync_op.v1",
                "opId": "op_pending_secret_995",
                "deviceId": "dev_secret_device_994",
                "createdAt": "2026-12-26T00:00:00Z",
                "op": "delete_message",
                "targetId": "m_old"
            }],
            "syncOutboxes": {
                "space_1": [{ "opId": "op_outbox_secret_996" }]
            },
            "chatDraftsByChat": {
                "grp:g1:proj:proj_1:req:req_1": {
                    "chatId": "grp:g1:proj:proj_1:req:req_1",
                    "text": "UNFINISHED_QUEUED_DRAFT_TASK_997",
                    "transientLocalFileNames": ["C:\\Users\\Alice\\secret_local_draft.env"]
                }
            },
            "engineProviders": [{
                "id": "deepseek",
                "tab": "api",
                "builtin": true,
                "provider": "deepseek",
                "name": "DeepSeek",
                "avatar": "🐋",
                "color": "#3b82f6",
                "enabled": true,
                "authMode": "stored",
                "secretId": "sec_fictional_credential_ref_998",
                "keyEnv": "DEEPSEEK_FICTIONAL_ENV_KEY_999",
                "baseUrl": "https://user_cred:pass_cred_1001@api.deepseek.com/v1?api_key=sk_fictional_query_1002",
                "directMode": "build",
                "cachedModels": ["deepseek-chat"]
            }],
            "bots": [{
                "id": "bot_ds",
                "providerId": "deepseek",
                "inSidebar": true,
                "name": "DeepSeek Chat",
                "avatar": "🐋",
                "color": "#3b82f6",
                "host": "127.0.0.1",
                "port": 18900,
                "token": "tok_fictional_raw_bot_token_1003",
                "tokenSecretId": "tok_sec_ref_1004",
                "exePath": "C:\\Users\\Alice\\bin\\fictional_bot_exe_1005",
                "logPath": "C:\\Users\\Alice\\logs\\fictional_bot_log_1006",
                "enabled": true,
                "api": {
                    "provider": "deepseek",
                    "keyEnv": "DEEPSEEK_FICTIONAL_ENV_KEY_999",
                    "secretId": "sec_fictional_credential_ref_998",
                    "model": "deepseek-chat",
                    "handle": "deepseek_chat",
                    "authMode": "stored",
                    "baseUrl": "https://user_cred:pass_cred_1001@api.deepseek.com/v1?token=sk_fictional_query_1002",
                    "directMode": "build"
                }
            }],
            "group": {
                "id": "g1",
                "name": "Core Team",
                "botIds": ["bot_ds"],
                "mode": "mention",
                "maxTurns": 4
            },
            "projects": [{
                "id": "proj_1",
                "groupId": "g1",
                "name": "Moonstone App",
                "workDir": "C:\\Users\\Alice\\FICTIONAL_SECRET_WORKDIR_991",
                "repoHint": "moonstone-repo",
                "background": "Desktop workbench",
                "writeDirs": ["C:\\Users\\Alice\\FICTIONAL_SECRET_WRITEDIR_992"],
                "archived": false,
                "createdAt": "2026-12-20T00:00:00Z",
                "updatedAt": "2026-12-26T00:00:00Z"
            }],
            "requirements": [{
                "id": "req_1",
                "projectId": "proj_1",
                "groupId": "g1",
                "title": "SAFE-01 Design",
                "status": "active",
                "chatId": "grp:g1:proj:proj_1:req:req_1",
                "createdAt": "2026-12-20T00:00:00Z",
                "updatedAt": "2026-12-26T00:00:00Z"
            }],
            "turnAdoptionsByChat": {
                "grp:g1:proj:proj_1:req:req_1": {
                    "m_user_1": {
                        "turnKey": "m_user_1",
                        "action": "adopt",
                        "adoptedMessageId": "m_ai_1",
                        "adoptedVersionId": "ver_2",
                        "autoExcludedIds": [],
                        "updatedAt": "2026-12-26T00:02:00Z",
                        "opId": "adopt_op_1"
                    }
                }
            },
            "unreadByChat": {},
            "activeTarget": {
                "kind": "requirement",
                "groupId": "g1",
                "projectId": "proj_1",
                "requirementId": "req_1",
                "chatId": "grp:g1:proj:proj_1:req:req_1"
            }
        });
        store.set_kv("workbench_v1", &wb.to_string()).unwrap();

        let user_msg_payload = json!({
            "id": "m_user_1",
            "chatId": "grp:g1:proj:proj_1:req:req_1",
            "senderType": "user",
            "senderName": "You",
            "text": "Review backup architecture",
            "attachments": [
                {
                    "attachment_id": "att_inline",
                    "name": "diagram.png",
                    "mime": "image/png",
                    "size": 68,
                    "is_image": true,
                    "url": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
                },
                {
                    "attachment_id": "att_local",
                    "name": "local_notes.md",
                    "mime": "text/markdown",
                    "size": 120,
                    "is_image": false,
                    "url": "http://127.0.0.1:18900/files/att_local?token=FICTIONAL_ATTACHMENT_TOKEN_1007",
                    "project_ref": { "project_id": "proj_1", "rel_path": "FICTIONAL_PROJECT_REF_1008.md" }
                }
            ],
            "createdAt": "2026-12-26T00:01:00Z"
        });
        store
            .upsert_with_ops(
                &StoredMessage {
                    id: "m_user_1".into(),
                    chat_id: "grp:g1:proj:proj_1:req:req_1".into(),
                    bot_id: String::new(),
                    seq_id: 0,
                    sender_type: "user".into(),
                    sender_name: "You".into(),
                    text: "Review backup architecture".into(),
                    payload_json: user_msg_payload.to_string(),
                    created_at: "2026-12-26T00:01:00Z".into(),
                },
                &[json!({"spaceKey": "sp", "op": {"opId": "kv_outbox_secret_1009"}})],
            )
            .unwrap();

        let ai_msg_payload = json!({
            "id": "m_ai_1",
            "chatId": "grp:g1:proj:proj_1:req:req_1",
            "botId": "bot_ds",
            "senderType": "bot",
            "senderName": "DeepSeek Chat",
            "text": "Version 2 adopted answer",
            "pinned": true,
            "triggerMessageId": "m_user_1",
            "regenerateRecipientId": "FICTIONAL_REGEN_APPROVAL_1010",
            "activeVersionId": "ver_2",
            "buildDiffSummary": {
                "branch": "dev/v1.2.5",
                "repoRoot": "C:\\Users\\Alice\\FICTIONAL_GIT_REPOROOT_1011",
                "workDir": "C:\\Users\\Alice\\FICTIONAL_SECRET_WORKDIR_991",
                "kind": "snapshot_v2",
                "files": [{ "relPath": "src/main.rs", "content": "+fn ok() {}", "charCount": 11 }],
                "totalChars": 11,
                "filteredSensitiveCount": 0,
                "capturedAt": "2026-12-26T00:01:30Z"
            },
            "replyVersions": [
                {
                    "versionId": "ver_1",
                    "botId": "bot_ds",
                    "senderName": "DeepSeek Chat",
                    "text": "Version 1 draft",
                    "createdAt": "2026-12-26T00:01:20Z"
                },
                {
                    "versionId": "ver_2",
                    "botId": "bot_ds",
                    "senderName": "DeepSeek Chat",
                    "text": "Version 2 adopted answer",
                    "buildDiffSummary": {
                        "branch": "dev/v1.2.5",
                        "repoRoot": "C:\\Users\\Alice\\FICTIONAL_GIT_REPOROOT_1011",
                        "workDir": "C:\\Users\\Alice\\FICTIONAL_SECRET_WORKDIR_991",
                        "kind": "snapshot_v2",
                        "files": [],
                        "totalChars": 0,
                        "filteredSensitiveCount": 0,
                        "capturedAt": "2026-12-26T00:01:30Z"
                    },
                    "createdAt": "2026-12-26T00:01:30Z"
                }
            ],
            "createdAt": "2026-12-26T00:01:30Z"
        });
        store
            .upsert_with_ops(
                &StoredMessage {
                    id: "m_ai_1".into(),
                    chat_id: "grp:g1:proj:proj_1:req:req_1".into(),
                    bot_id: "bot_ds".into(),
                    seq_id: 1,
                    sender_type: "bot".into(),
                    sender_name: "DeepSeek Chat".into(),
                    text: "Version 2 adopted answer".into(),
                    payload_json: ai_msg_payload.to_string(),
                    created_at: "2026-12-26T00:01:30Z".into(),
                },
                &[],
            )
            .unwrap();

        let report_payload = json!({
            "id": "m_rep_1",
            "chatId": "grp:g1:proj:proj_1:req:req_1",
            "kind": "context_divider",
            "senderType": "system",
            "senderName": "Meeting Report",
            "text": "---",
            "summary": "## Decisions\n- Single-file SQLite allowlist backup",
            "summaryMode": "meeting_report",
            "useAsContextAnchor": true,
            "createdAt": "2026-12-26T00:02:30Z"
        });
        store
            .upsert_with_ops(
                &StoredMessage {
                    id: "m_rep_1".into(),
                    chat_id: "grp:g1:proj:proj_1:req:req_1".into(),
                    bot_id: String::new(),
                    seq_id: 0,
                    sender_type: "system".into(),
                    sender_name: "Meeting Report".into(),
                    text: "---".into(),
                    payload_json: report_payload.to_string(),
                    created_at: "2026-12-26T00:02:30Z".into(),
                },
                &[],
            )
            .unwrap();

        assert!(record_bot_usage_to_dir(
            dir,
            BotUsageRecordInput {
                event_id: "api:req_seed_1:r0".into(),
                ended_at: Some("2026-12-26T00:01:30Z".into()),
                channel: Some("subscription".into()),
                provider: "opencode".into(),
                model: Some("opencode-v1".into()),
                usage: Some(json!({ "prompt_tokens": 120, "completion_tokens": 45 })),
                requests: Some(1),
            },
        )
        .unwrap());

        store
    }

    #[test]
    fn r35_backup_strips_all_credentials_paths_approvals_sync_queues_and_verifies_raw_bytes() {
        let dir = temp_backup_dir("r35");
        let store = seed_sensitive_store(&dir);
        let backup_path = dir.join("clean_backup.mbkp");

        let res = create_workbench_backup_with_opts(
            &store,
            &dir,
            &backup_path,
            false, // usage_ledger excluded by default
            false,
            &BackupFaultInjection::default(),
        )
        .expect("create backup");

        assert_eq!(res.manifest.format_version, BACKUP_FORMAT_VERSION);
        assert_eq!(res.manifest.backup_status, "complete");
        assert!(!res.manifest.includes_usage_ledger);
        assert_eq!(res.manifest.usage_ledger_record_count, 0);
        assert_eq!(res.manifest.project_count, 1);
        assert_eq!(res.manifest.topic_count, 1);
        assert_eq!(res.manifest.message_count, 3);
        assert_eq!(res.manifest.reply_version_count, 2);
        assert_eq!(res.manifest.report_count, 1);
        assert_eq!(res.manifest.pinned_count, 1);
        assert_eq!(res.manifest.attachments.inline_data_count, 1);
        assert_eq!(res.manifest.attachments.metadata_only_count, 1);
        assert_eq!(res.manifest.attachments.stripped_external_url_count, 1);

        // Scan RAW binary SQLite bytes for every fictional secret/path/approval/queue marker!
        let raw_bytes = fs::read(&backup_path).unwrap();
        let raw_lossy = String::from_utf8_lossy(&raw_bytes);
        for forbidden_marker in [
            "bot_deepseek_secret_ack",
            "FICTIONAL_SECRET_WORKDIR_991",
            "FICTIONAL_SECRET_WRITEDIR_992",
            "FICTIONAL_SYNC_DIR_993",
            "dev_secret_device_994",
            "op_pending_secret_995",
            "op_outbox_secret_996",
            "UNFINISHED_QUEUED_DRAFT_TASK_997",
            "secret_local_draft.env",
            "sec_fictional_credential_ref_998",
            "DEEPSEEK_FICTIONAL_ENV_KEY_999",
            "user_cred:pass_cred_1001",
            "sk_fictional_query_1002",
            "tok_fictional_raw_bot_token_1003",
            "tok_sec_ref_1004",
            "fictional_bot_exe_1005",
            "fictional_bot_log_1006",
            "FICTIONAL_ATTACHMENT_TOKEN_1007",
            "FICTIONAL_PROJECT_REF_1008",
            "kv_outbox_secret_1009",
            "FICTIONAL_REGEN_APPROVAL_1010",
            "FICTIONAL_GIT_REPOROOT_1011",
            "api:req_seed_1:r0",
        ] {
            assert!(
                !raw_lossy.contains(forbidden_marker),
                "R-35 violation: forbidden marker '{forbidden_marker}' found in backup file bytes!"
            );
        }

        // Verify optional usage_ledger inclusion works when explicitly checked
        let backup_with_ledger = dir.join("with_ledger.mbkp");
        let res_led = create_workbench_backup_with_opts(
            &store,
            &dir,
            &backup_with_ledger,
            true,
            false,
            &BackupFaultInjection::default(),
        )
        .expect("create backup with ledger");
        assert!(res_led.manifest.includes_usage_ledger);
        assert_eq!(res_led.manifest.usage_ledger_record_count, 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn p08_storage_footprint_separates_physical_and_logical_without_double_counting() {
        let dir = temp_backup_dir("p08");
        let store = seed_sensitive_store(&dir);
        let backup_path = dir.join("seed.mbkp");
        create_workbench_backup_with_opts(
            &store,
            &dir,
            &backup_path,
            true,
            false,
            &BackupFaultInjection::default(),
        )
        .unwrap();

        let copy = restore_workbench_backup_to_copy_with_opts(
            &store,
            &dir,
            &backup_path,
            Some("Copy Alpha"),
            &BackupFaultInjection::default(),
        )
        .unwrap();

        let fp_primary = inspect_storage_footprint_for_store(&store, &dir, &dir, None).unwrap();
        assert!(!fp_primary.is_isolated_copy);
        assert_eq!(fp_primary.physical.restored_copies_count, 1);
        assert_eq!(
            fp_primary.physical.total_physical_bytes.unwrap(),
            fp_primary.physical.db_total_bytes.unwrap()
                + fp_primary.physical.usage_ledger_bytes.unwrap()
                + fp_primary.physical.restored_copies_bytes.unwrap()
        );
        assert_eq!(
            fp_primary.logical.total_logical_bytes,
            fp_primary.logical.workbench_config_bytes
                + fp_primary.logical.chat_messages_bytes
                + fp_primary.logical.reply_versions_bytes
                + fp_primary.logical.attachments_bytes
                + fp_primary.logical.git_summaries_bytes
                + fp_primary.logical.sync_journal_bytes
        );

        // Re-inspecting yields identical deterministic logical numbers
        let fp_again = inspect_storage_footprint_for_store(&store, &dir, &dir, None).unwrap();
        assert_eq!(fp_primary.logical, fp_again.logical);

        // When viewing the isolated copy itself, restored_copies_bytes is NOT double-counted into total_physical_bytes
        let copy_dir = dir.join(RESTORED_COPIES_DIR_NAME).join(&copy.copy_id);
        let copy_store = LocalStore::open(&copy_dir.join("moonstone.db")).unwrap();
        let fp_copy = inspect_storage_footprint_for_store(
            &copy_store,
            &copy_dir,
            &dir,
            Some(copy.copy_id),
        )
        .unwrap();
        assert!(fp_copy.is_isolated_copy);
        assert_eq!(
            fp_copy.physical.total_physical_bytes.unwrap(),
            fp_copy.physical.db_total_bytes.unwrap()
                + fp_copy.physical.usage_ledger_bytes.unwrap()
        );
        assert_eq!(fp_copy.logical.sync_pending_op_count, 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn r36_r37_rejects_overwrite_low_disk_mid_write_interrupt_corrupt_and_isolates_restored_copy() {
        let dir = temp_backup_dir("r36_r37");
        let store = seed_sensitive_store(&dir);
        let backup_path = dir.join("good.mbkp");

        // 1. Pre-check low disk space fails cleanly leaving zero .part files
        let low_disk_err = create_workbench_backup_with_opts(
            &store,
            &dir,
            &backup_path,
            false,
            false,
            &BackupFaultInjection {
                simulated_available_bytes: Some(1024),
                simulate_fail_after_messages: None,
            },
        )
        .unwrap_err();
        assert!(low_disk_err.contains("1024"));
        assert!(!backup_path.exists());

        // 2. Mid-write failure cleans up .part file and never lists/leaves partial backup
        let mid_err = create_workbench_backup_with_opts(
            &store,
            &dir,
            &backup_path,
            false,
            false,
            &BackupFaultInjection {
                simulated_available_bytes: None,
                simulate_fail_after_messages: Some(1),
            },
        )
        .unwrap_err();
        assert!(mid_err.contains("SIMULATED_MID_WRITE_FAILURE"));
        assert!(!backup_path.exists());
        let leftover_parts: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".part."))
            .collect();
        assert!(leftover_parts.is_empty(), ".part file must be cleaned up on error");

        // 3. Successful backup, followed by refusal to overwrite existing file
        create_workbench_backup_with_opts(
            &store,
            &dir,
            &backup_path,
            true,
            false,
            &BackupFaultInjection::default(),
        )
        .unwrap();
        let overwrite_err = create_workbench_backup_with_opts(
            &store,
            &dir,
            &backup_path,
            false,
            false,
            &BackupFaultInjection::default(),
        )
        .unwrap_err();
        assert!(
            overwrite_err.contains("exists") || overwrite_err.contains("已存在"),
            "must refuse overwriting existing backup"
        );

        // 4. Tampered checksum & unsupported formatVersion & broken links must all be blocked
        let tampered_path = dir.join("tampered.mbkp");
        fs::copy(&backup_path, &tampered_path).unwrap();
        {
            let tc = Connection::open(&tampered_path).unwrap();
            tc.execute(
                "UPDATE backup_messages SET text = 'tampered' WHERE id = 'm_user_1'",
                [],
            )
            .unwrap();
            tc.execute(
                "UPDATE backup_messages SET payload_json = '{\"id\":\"m_user_1\",\"chatId\":\"grp:g1:proj:proj_1:req:req_1\",\"text\":\"tampered\"}' WHERE id = 'm_user_1'",
                [],
            )
            .unwrap();
        }
        let insp_tampered = inspect_workbench_backup_for_store(&store, &tampered_path).unwrap();
        assert!(!insp_tampered.can_restore);
        assert_eq!(insp_tampered.error_code.as_deref(), Some("CHECKSUM_MISMATCH"));
        assert!(
            restore_workbench_backup_to_copy_with_opts(
                &store,
                &dir,
                &tampered_path,
                None,
                &BackupFaultInjection::default()
            )
            .is_err()
        );

        let future_ver_path = dir.join("future_ver.mbkp");
        fs::copy(&backup_path, &future_ver_path).unwrap();
        {
            let fc = Connection::open(&future_ver_path).unwrap();
            let raw: String = fc
                .query_row(
                    "SELECT value_json FROM backup_manifest WHERE key = 'manifest_v1'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            let mut mval: Value = serde_json::from_str(&raw).unwrap();
            mval["minReaderVersion"] = Value::String("9.9.0".into());
            fc.execute(
                "UPDATE backup_manifest SET value_json = ?1 WHERE key = 'manifest_v1'",
                params![mval.to_string()],
            )
            .unwrap();
        }
        let insp_future = inspect_workbench_backup_for_store(&store, &future_ver_path).unwrap();
        assert!(!insp_future.can_restore);
        assert_eq!(insp_future.error_code.as_deref(), Some("NEWER_APP_REQUIRED"));

        // 5. Interrupted restore cleans up .staging and leaves zero listed copies & primary DB untouched
        let interrupted_restore = restore_workbench_backup_to_copy_with_opts(
            &store,
            &dir,
            &backup_path,
            None,
            &BackupFaultInjection {
                simulated_available_bytes: None,
                simulate_fail_after_messages: Some(1),
            },
        );
        assert!(interrupted_restore.is_err());
        assert!(list_restored_copies_in_dir(&dir).is_empty());

        // 6. Valid restore into isolated copy leaves primary DB untouched & enforces clean permissions/sync
        store
            .upsert_with_ops(
                &StoredMessage {
                    id: "m_primary_only".into(),
                    chat_id: "grp:g1:proj:proj_1:req:req_1".into(),
                    bot_id: String::new(),
                    seq_id: 0,
                    sender_type: "user".into(),
                    sender_name: "You".into(),
                    text: "Added after backup in primary".into(),
                    payload_json: json!({
                        "id": "m_primary_only",
                        "chatId": "grp:g1:proj:proj_1:req:req_1",
                        "senderType": "user",
                        "senderName": "You",
                        "text": "Added after backup in primary",
                        "createdAt": "2026-12-26T01:00:00Z"
                    })
                    .to_string(),
                    created_at: "2026-12-26T01:00:00Z".into(),
                },
                &[],
            )
            .unwrap();

        let valid_insp = inspect_workbench_backup_for_store(&store, &backup_path).unwrap();
        assert!(valid_insp.can_restore);
        assert_eq!(valid_insp.diff.as_ref().unwrap().messages.current, 4);
        assert_eq!(valid_insp.diff.as_ref().unwrap().messages.backup, 3);
        assert_eq!(valid_insp.diff.as_ref().unwrap().messages.delta, -1);

        let copy_summary = restore_workbench_backup_to_copy_with_opts(
            &store,
            &dir,
            &backup_path,
            Some("Verified Copy"),
            &BackupFaultInjection::default(),
        )
        .unwrap();
        assert_eq!(list_restored_copies_in_dir(&dir).len(), 1);

        // Primary DB still has 4 messages and original syncConfig
        assert_eq!(
            store
                .list_messages("grp:g1:proj:proj_1:req:req_1", 100)
                .unwrap()
                .len(),
            4
        );

        // Restored copy DB has 3 messages, sync disabled, zero outbox ops, empty externalSendAckBotIds, plan mode, empty workDir
        let copy_db = dir
            .join(RESTORED_COPIES_DIR_NAME)
            .join(&copy_summary.copy_id)
            .join("moonstone.db");
        let copy_store = LocalStore::open(&copy_db).unwrap();
        assert_eq!(
            copy_store
                .list_messages("grp:g1:proj:proj_1:req:req_1", 100)
                .unwrap()
                .len(),
            3
        );
        assert!(copy_store.pending_sync_ops().unwrap().is_empty());
        let restored_wb: Value =
            serde_json::from_str(&copy_store.get_kv("workbench_v1").unwrap().unwrap()).unwrap();
        assert_eq!(restored_wb["syncConfig"]["enabled"], false);
        assert_eq!(restored_wb["syncConfig"]["syncDir"], "");
        assert_eq!(restored_wb["externalSendAckBotIds"], json!([]));
        assert_eq!(restored_wb["projects"][0]["workDir"], "");
        assert_eq!(restored_wb["projects"][0]["writeDirs"], json!([]));
        assert_eq!(restored_wb["bots"][0]["api"]["directMode"], "plan");
        assert!(restored_wb["bots"][0]["api"].get("secretId").is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn perf14_large_workspace_backup_and_restore_benchmark() {
        let dir = temp_backup_dir("perf14");
        let store = seed_sensitive_store(&dir);
        for i in 0..3000usize {
            let id = format!("m_perf_{i:05}");
            let ts = format!("2026-12-26T02:{:02}:{:02}Z", (i / 60) % 60, i % 60);
            let payload = json!({
                "id": id,
                "chatId": "grp:g1:proj:proj_1:req:req_1",
                "botId": "bot_ds",
                "senderType": if i % 2 == 0 { "user" } else { "bot" },
                "senderName": if i % 2 == 0 { "You" } else { "DeepSeek Chat" },
                "text": format!("Benchmark message #{i}: architecture notes and verification details."),
                "createdAt": ts,
            });
            store
                .upsert_with_ops(
                    &StoredMessage {
                        id,
                        chat_id: "grp:g1:proj:proj_1:req:req_1".into(),
                        bot_id: "bot_ds".into(),
                        seq_id: 0,
                        sender_type: if i % 2 == 0 { "user".into() } else { "bot".into() },
                        sender_name: "Bench".into(),
                        text: "Bench".into(),
                        payload_json: payload.to_string(),
                        created_at: ts,
                    },
                    &[],
                )
                .unwrap();
        }

        let backup_path = dir.join("perf14_3000.mbkp");
        let t0 = std::time::Instant::now();
        let created = create_workbench_backup_with_opts(
            &store,
            &dir,
            &backup_path,
            true,
            false,
            &BackupFaultInjection::default(),
        )
        .unwrap();
        let backup_ms = t0.elapsed().as_millis();

        let t1 = std::time::Instant::now();
        let restored = restore_workbench_backup_to_copy_with_opts(
            &store,
            &dir,
            &backup_path,
            Some("Perf14 Copy"),
            &BackupFaultInjection::default(),
        )
        .unwrap();
        let restore_ms = t1.elapsed().as_millis();

        assert_eq!(created.manifest.message_count, 3003);
        assert_eq!(restored.message_count, 3003);
        // Easily completes in < 10s even in unoptimized debug builds while keeping memory O(1) per row
        assert!(
            backup_ms < 15_000 && restore_ms < 15_000,
            "PERF-14 regression: backup={backup_ms}ms, restore={restore_ms}ms"
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
