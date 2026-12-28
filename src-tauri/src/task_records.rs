use crate::storage::LocalStore;
use crate::{
    release_lease_by_id_in_registry, resolve_physical_write_scope, AppState, ProjectLockEntry,
    ProjectWriteLock, RECOVERY_LEASE_PREFIX,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::process::Command;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WriteTaskRecord {
    pub attempt_id: String,
    pub task_id: String,
    pub attempt_seq: i64,
    pub project_id: String,
    pub project_name: String,
    pub chat_id: String,
    pub requirement_id: String,
    pub requirement_title: String,
    pub bot_id: String,
    pub bot_name: String,
    pub provider: String,
    pub step_id: String,
    pub step_label: String,
    pub rw_mode: String,
    pub phase: String,
    pub lease_id: String,
    pub work_dir: String,
    pub write_dirs: Vec<String>,
    pub request_id: String,
    pub pid: Option<i64>,
    pub process_started_at: Option<String>,
    pub last_evidence: String,
    pub terminal_recorded_at: Option<String>,
    pub started_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareWriteTaskInput {
    pub attempt_id: String,
    pub task_id: String,
    pub attempt_seq: Option<i64>,
    pub project_id: String,
    pub project_name: Option<String>,
    pub chat_id: String,
    pub requirement_id: String,
    pub requirement_title: Option<String>,
    pub bot_id: String,
    pub bot_name: Option<String>,
    pub provider: Option<String>,
    pub step_id: Option<String>,
    pub step_label: Option<String>,
    pub work_dir: String,
    pub write_dirs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinalizeWriteAttemptOutcome {
    pub applied: bool,
    pub record: WriteTaskRecord,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnverifiedWriteInspection {
    pub attempt_id: String,
    pub phase: String,
    pub pid_status: String,
    pub work_dir_exists: bool,
    pub git_branch: Option<String>,
    pub git_changed_files: Vec<String>,
    pub git_filtered_sensitive_count: usize,
    pub inspected_at: String,
}

fn contains_secret_like_token(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    lower.contains("-----begin ")
        || lower.contains("bearer ")
        || s.contains("sk-")
        || s.contains("ghp_")
        || s.contains("AKIA")
}

fn sanitize_short_field(raw: &str, max_chars: usize, field_name: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if contains_secret_like_token(trimmed) {
        return Err(format!(
            "Refusing to persist sensitive token material in write execution record field '{field_name}'"
        ));
    }
    Ok(trimmed.chars().take(max_chars).collect())
}

pub fn recovery_lease_id_for_attempt(attempt_id: &str) -> String {
    format!("{RECOVERY_LEASE_PREFIX}{}", attempt_id.trim())
}

fn ensure_not_isolated_copy(state: &AppState) -> Result<(), String> {
    let guard = state
        .active_copy
        .lock()
        .map_err(|_| "active copy mutex poisoned".to_string())?;
    if guard.is_some() {
        return Err(native_text!(
            "Write execution is disabled while viewing an isolated backup copy",
            "浏览独立恢复副本时禁止发起或变更本机写入任务"
        )
        .to_string());
    }
    Ok(())
}

pub(crate) fn insert_recovery_protection_lock(
    locks: &mut HashMap<String, ProjectLockEntry>,
    rec: &WriteTaskRecord,
) {
    let recovery_lease = recovery_lease_id_for_attempt(&rec.attempt_id);
    let mut effective_paths: Vec<String> = rec
        .write_dirs
        .iter()
        .map(|p| p.trim().to_owned())
        .filter(|p| !p.is_empty())
        .collect();
    if effective_paths.is_empty() && !rec.work_dir.trim().is_empty() {
        effective_paths.push(rec.work_dir.trim().to_owned());
    }

    if let Some(existing) = locks.get_mut(&rec.project_id) {
        existing.leases.insert(recovery_lease.clone());
        for p in &effective_paths {
            if !existing.lock.write_paths.contains(p) {
                existing.lock.write_paths.push(p.clone());
            }
        }
        existing.scopes = existing
            .lock
            .write_paths
            .iter()
            .map(|p| resolve_physical_write_scope(p))
            .collect();
        existing.lock.lease_id = recovery_lease;
        existing.lock.conflict_kind = Some("unverified_write_recovery".to_owned());
        return;
    }

    let scopes = effective_paths
        .iter()
        .map(|p| resolve_physical_write_scope(p))
        .collect();
    let mut leases = BTreeSet::new();
    leases.insert(recovery_lease.clone());
    let lock = ProjectWriteLock {
        project_id: rec.project_id.clone(),
        project_name: if rec.project_name.is_empty() {
            None
        } else {
            Some(rec.project_name.clone())
        },
        requirement_id: rec.requirement_id.clone(),
        requirement_title: rec.requirement_title.clone(),
        acquired_at: rec.started_at.clone(),
        lease_id: recovery_lease,
        write_paths: effective_paths,
        conflict_kind: Some("unverified_write_recovery".to_owned()),
        conflict_path: None,
    };
    locks.insert(
        rec.project_id.clone(),
        ProjectLockEntry {
            lock,
            leases,
            scopes,
        },
    );
}

/// TASK-03 / P-05 / R-10 / R-20:
/// Runs synchronously during startup BEFORE any write command is exposed.
/// - `prepared` (proven not yet dispatched) -> discarded to `aborted_pre_dispatch`, never auto-run.
/// - `dispatching` / `running` / `unknown` -> marked `unknown` (unverified) and immediately locks
///   all bound physical write directories against same-project and cross-project overlapping writes!
pub(crate) fn reconcile_unfinished_writes_on_startup(
    store: &LocalStore,
    locks: &mut HashMap<String, ProjectLockEntry>,
) -> Result<Vec<WriteTaskRecord>, String> {
    let unfinished = store.list_unfinished_write_task_records()?;
    let now = Utc::now().to_rfc3339();
    let mut protected_records = Vec::new();

    for mut rec in unfinished {
        if rec.phase == "prepared" {
            store.update_write_task_phase_on_startup(
                &rec.attempt_id,
                "aborted_pre_dispatch",
                None,
                "aborted_before_dispatch_on_restart",
                Some(&now),
                &now,
            )?;
            continue;
        }

        // `dispatching`, `running`, or `unknown` -> maintain `unknown` and restore physical write protection
        let recovery_lease = recovery_lease_id_for_attempt(&rec.attempt_id);
        let evidence = if rec.phase == "unknown" && !rec.last_evidence.is_empty() {
            rec.last_evidence.clone()
        } else {
            format!("unverified_after_restart_from_{}", rec.phase)
        };
        store.update_write_task_phase_on_startup(
            &rec.attempt_id,
            "unknown",
            Some(&recovery_lease),
            &evidence,
            None,
            &now,
        )?;
        rec.phase = "unknown".to_string();
        rec.lease_id = recovery_lease;
        rec.last_evidence = evidence;
        rec.updated_at = now.clone();
        insert_recovery_protection_lock(locks, &rec);
        protected_records.push(rec);
    }

    Ok(protected_records)
}

fn check_local_pid_liveness(pid: Option<i64>) -> &'static str {
    let Some(raw_pid) = pid.filter(|p| *p > 0) else {
        return "not_recorded";
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let filter = format!("PID eq {raw_pid}");
        if let Ok(out) = Command::new("tasklist")
            .args(["/FI", &filter, "/NH", "/FO", "CSV"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            if text.contains(&format!("\"{raw_pid}\"")) {
                return "pid_present_identity_unverified";
            }
            return "pid_not_running";
        }
        "probe_unavailable"
    }
    #[cfg(not(windows))]
    {
        if let Ok(status) = Command::new("kill")
            .args(["-0", &raw_pid.to_string()])
            .status()
        {
            if status.success() {
                return "pid_present_identity_unverified";
            }
            return "pid_not_running";
        }
        "probe_unavailable"
    }
}

pub fn prepare_write_attempt_with_store(
    store: &LocalStore,
    input: PrepareWriteTaskInput,
) -> Result<WriteTaskRecord, String> {
    let attempt_id = sanitize_short_field(&input.attempt_id, 96, "attempt_id")?;
    let task_id = sanitize_short_field(&input.task_id, 96, "task_id")?;
    let project_id = sanitize_short_field(&input.project_id, 96, "project_id")?;
    let chat_id = sanitize_short_field(&input.chat_id, 160, "chat_id")?;
    let requirement_id = sanitize_short_field(&input.requirement_id, 96, "requirement_id")?;
    let bot_id = sanitize_short_field(&input.bot_id, 96, "bot_id")?;
    if attempt_id.is_empty()
        || task_id.is_empty()
        || project_id.is_empty()
        || chat_id.is_empty()
        || requirement_id.is_empty()
        || bot_id.is_empty()
    {
        return Err("Missing required identifier in write execution record".to_string());
    }

    let work_dir = sanitize_short_field(&input.work_dir, 512, "work_dir")?;
    let mut clean_dirs = Vec::new();
    for dir in input.write_dirs {
        let d = sanitize_short_field(&dir, 512, "write_dirs")?;
        if !d.is_empty() && !clean_dirs.contains(&d) {
            clean_dirs.push(d);
        }
    }
    if clean_dirs.is_empty() && !work_dir.is_empty() {
        clean_dirs.push(work_dir.clone());
    }
    if clean_dirs.is_empty() {
        return Err("Writable task record requires at least one bound write directory".to_string());
    }

    let now = Utc::now().to_rfc3339();
    let rec = WriteTaskRecord {
        attempt_id,
        task_id,
        attempt_seq: input.attempt_seq.unwrap_or(1).max(1),
        project_id,
        project_name: sanitize_short_field(
            input.project_name.as_deref().unwrap_or(""),
            120,
            "project_name",
        )?,
        chat_id,
        requirement_id,
        requirement_title: sanitize_short_field(
            input.requirement_title.as_deref().unwrap_or(""),
            160,
            "requirement_title",
        )?,
        bot_id,
        bot_name: sanitize_short_field(input.bot_name.as_deref().unwrap_or(""), 120, "bot_name")?,
        provider: sanitize_short_field(input.provider.as_deref().unwrap_or(""), 48, "provider")?,
        step_id: {
            let s = sanitize_short_field(
                input.step_id.as_deref().unwrap_or("chat_write"),
                64,
                "step_id",
            )?;
            if s.is_empty() {
                "chat_write".to_string()
            } else {
                s
            }
        },
        step_label: sanitize_short_field(
            input.step_label.as_deref().unwrap_or(""),
            120,
            "step_label",
        )?,
        rw_mode: "write".to_string(),
        phase: "prepared".to_string(),
        lease_id: String::new(),
        work_dir,
        write_dirs: clean_dirs,
        request_id: String::new(),
        pid: None,
        process_started_at: None,
        last_evidence: "prepared_awaiting_dispatch".to_string(),
        terminal_recorded_at: None,
        started_at: now.clone(),
        updated_at: now,
    };
    store.insert_write_task_record(&rec)?;
    Ok(rec)
}

pub fn finalize_attempt_with_store_and_locks(
    store: &LocalStore,
    locks: &mut HashMap<String, ProjectLockEntry>,
    attempt_id: &str,
    outcome_phase: &str,
    evidence: &str,
) -> Result<FinalizeWriteAttemptOutcome, String> {
    if !matches!(
        outcome_phase,
        "completed" | "failed" | "cancelled" | "unknown"
    ) {
        return Err(format!("Unsupported write attempt outcome phase: {outcome_phase}"));
    }
    let clean_evidence = sanitize_short_field(evidence, 240, "evidence")?;
    let now = Utc::now().to_rfc3339();
    let (applied, mut record) = store.finalize_or_mark_unknown_write_attempt(
        attempt_id.trim(),
        outcome_phase,
        &clean_evidence,
        false,
        &now,
    )?;

    if !applied {
        // R-20: Duplicate or late receipt MUST NOT release any active or subsequent attempt's lock!
        return Ok(FinalizeWriteAttemptOutcome { applied: false, record });
    }

    if outcome_phase == "unknown" {
        // P-05 / R-33: Unknown outcome retains/promotes physical write protection lock and NEVER unlocks on timeout!
        let rec_lease = recovery_lease_id_for_attempt(&record.attempt_id);
        if !record.lease_id.is_empty() && record.lease_id != rec_lease {
            release_lease_by_id_in_registry(locks, &record.project_id, &record.lease_id);
        }
        record.lease_id = rec_lease;
        insert_recovery_protection_lock(locks, &record);
    } else {
        // Terminal outcome verified: release ONLY the specific lease bound to this attempt_id!
        if !record.lease_id.is_empty() {
            release_lease_by_id_in_registry(locks, &record.project_id, &record.lease_id);
        }
        let rec_lease = recovery_lease_id_for_attempt(&record.attempt_id);
        release_lease_by_id_in_registry(locks, &record.project_id, &rec_lease);
    }

    Ok(FinalizeWriteAttemptOutcome {
        applied: true,
        record,
    })
}

pub fn resolve_unknown_attempt_with_store_and_locks(
    store: &LocalStore,
    locks: &mut HashMap<String, ProjectLockEntry>,
    attempt_id: &str,
    resolution: &str,
    note: &str,
) -> Result<FinalizeWriteAttemptOutcome, String> {
    let target_phase = match resolution {
        "mark_failed_and_unlock" => "failed",
        "mark_cancelled_and_unlock" => "cancelled",
        _ => {
            return Err(format!(
                "Unsupported unverified write resolution '{resolution}'"
            ))
        }
    };
    let existing = store
        .get_write_task_record(attempt_id.trim())?
        .ok_or_else(|| format!("Write task attempt '{}' not found", attempt_id.trim()))?;
    if existing.terminal_recorded_at.is_some() || existing.phase != "unknown" {
        // R-20: Already resolved -> idempotent no-op, never touch any active lock!
        return Ok(FinalizeWriteAttemptOutcome {
            applied: false,
            record: existing,
        });
    }

    let clean_note = sanitize_short_field(note, 200, "note")?;
    let evidence = if clean_note.is_empty() {
        format!("manually_verified_{target_phase}")
    } else {
        format!("manually_verified_{target_phase}:{clean_note}")
    };
    let now = Utc::now().to_rfc3339();
    let (applied, record) = store.finalize_or_mark_unknown_write_attempt(
        attempt_id.trim(),
        target_phase,
        &evidence,
        true,
        &now,
    )?;

    if applied {
        if !existing.lease_id.is_empty() {
            release_lease_by_id_in_registry(locks, &record.project_id, &existing.lease_id);
        }
        let rec_lease = recovery_lease_id_for_attempt(&record.attempt_id);
        release_lease_by_id_in_registry(locks, &record.project_id, &rec_lease);
    }

    Ok(FinalizeWriteAttemptOutcome { applied, record })
}

#[tauri::command]
pub fn prepare_write_task_attempt(
    state: State<AppState>,
    input: PrepareWriteTaskInput,
) -> Result<WriteTaskRecord, String> {
    ensure_not_isolated_copy(&state)?;
    prepare_write_attempt_with_store(state.primary_store(), input)
}

#[tauri::command]
pub fn begin_write_task_dispatch(
    state: State<AppState>,
    attempt_id: String,
    lease_id: String,
    request_id: String,
) -> Result<WriteTaskRecord, String> {
    ensure_not_isolated_copy(&state)?;
    let clean_attempt = sanitize_short_field(&attempt_id, 96, "attempt_id")?;
    let clean_lease = sanitize_short_field(&lease_id, 96, "lease_id")?;
    let clean_req = sanitize_short_field(&request_id, 96, "request_id")?;
    if clean_attempt.is_empty() || clean_lease.is_empty() || clean_req.is_empty() {
        return Err("attempt_id, lease_id, and request_id are required before dispatching write".to_string());
    }
    let now = Utc::now().to_rfc3339();
    state.primary_store().transition_write_task_to_dispatching(
        &clean_attempt,
        &clean_lease,
        &clean_req,
        &now,
    )
}

#[tauri::command]
pub fn mark_write_task_running(
    state: State<AppState>,
    attempt_id: String,
    pid: Option<u32>,
    process_started_at: Option<String>,
) -> Result<Option<WriteTaskRecord>, String> {
    ensure_not_isolated_copy(&state)?;
    let clean_attempt = sanitize_short_field(&attempt_id, 96, "attempt_id")?;
    let clean_started = match process_started_at {
        Some(ref ts) => Some(sanitize_short_field(ts, 64, "process_started_at")?),
        None => None,
    };
    let now = Utc::now().to_rfc3339();
    state.primary_store().mark_write_task_running(
        &clean_attempt,
        pid,
        clean_started.as_deref(),
        &now,
    )
}

#[tauri::command]
pub fn finalize_write_task_attempt(
    state: State<AppState>,
    attempt_id: String,
    outcome_phase: String,
    evidence: Option<String>,
) -> Result<FinalizeWriteAttemptOutcome, String> {
    ensure_not_isolated_copy(&state)?;
    let mut locks = state
        .locks
        .lock()
        .map_err(|_| "lock registry poisoned".to_string())?;
    finalize_attempt_with_store_and_locks(
        state.primary_store(),
        &mut locks,
        &attempt_id,
        outcome_phase.trim(),
        evidence.as_deref().unwrap_or(""),
    )
}

#[tauri::command]
pub fn inspect_unverified_write_attempt(
    state: State<AppState>,
    attempt_id: String,
) -> Result<UnverifiedWriteInspection, String> {
    let rec = state
        .primary_store()
        .get_write_task_record(attempt_id.trim())?
        .ok_or_else(|| {
            native_text!(
                "Write execution record not found",
                "未找到对应的写入执行记录"
            )
            .to_string()
        })?;
    let pid_status = check_local_pid_liveness(rec.pid).to_string();
    let dir_path = Path::new(rec.work_dir.trim());
    let work_dir_exists = !rec.work_dir.trim().is_empty() && dir_path.is_dir();
    let mut git_branch = None;
    let mut git_changed_files = Vec::new();
    let mut git_filtered_sensitive_count = 0usize;

    if work_dir_exists {
        git_branch = crate::project_files::get_git_branch(rec.work_dir.clone())
            .ok()
            .flatten();
        if let Ok(snap) =
            crate::project_files::get_git_context(rec.work_dir.clone(), "status".to_string(), Some(10))
        {
            git_filtered_sensitive_count = snap.filtered_sensitive_count;
            for f in snap.files.into_iter().take(30) {
                git_changed_files.push(f.rel_path);
            }
        }
    }

    Ok(UnverifiedWriteInspection {
        attempt_id: rec.attempt_id,
        phase: rec.phase,
        pid_status,
        work_dir_exists,
        git_branch,
        git_changed_files,
        git_filtered_sensitive_count,
        inspected_at: Utc::now().to_rfc3339(),
    })
}

#[tauri::command]
pub fn resolve_unverified_write_attempt(
    state: State<AppState>,
    attempt_id: String,
    resolution: String,
    note: Option<String>,
) -> Result<FinalizeWriteAttemptOutcome, String> {
    ensure_not_isolated_copy(&state)?;
    let mut locks = state
        .locks
        .lock()
        .map_err(|_| "lock registry poisoned".to_string())?;
    resolve_unknown_attempt_with_store_and_locks(
        state.primary_store(),
        &mut locks,
        &attempt_id,
        resolution.trim(),
        note.as_deref().unwrap_or(""),
    )
}

#[tauri::command]
pub fn list_write_task_records(
    state: State<AppState>,
    include_recent_terminal: Option<bool>,
) -> Result<Vec<WriteTaskRecord>, String> {
    // Isolated backup copies never inherit or expose primary active write tasks (R-36)
    {
        let guard = state
            .active_copy
            .lock()
            .map_err(|_| "active copy mutex poisoned".to_string())?;
        if guard.is_some() {
            return Ok(Vec::new());
        }
    }
    state
        .primary_store()
        .list_write_task_records(include_recent_terminal.unwrap_or(false), 100)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acquire_lock_in_registry;

    #[test]
    fn task03_p05_r10_r20_r34_startup_recovery_blocks_same_and_overlapping_dirs_and_isolates_late_receipts() {
        let store = LocalStore::open(Path::new(":memory:")).expect("in-memory store");
        let root_dir = std::env::temp_dir().join(format!(
            "moonstone_task03_repo_{}",
            std::process::id()
        ));
        let sub_dir = root_dir.join("packages").join("web");
        std::fs::create_dir_all(&sub_dir).unwrap();
        let root_str = root_dir.to_string_lossy().into_owned();
        let sub_str = sub_dir.to_string_lossy().into_owned();

        // 1. Reject secret material in write execution record fields (Section 5.1 minimal non-sensitive rule)
        let bad = prepare_write_attempt_with_store(
            &store,
            PrepareWriteTaskInput {
                attempt_id: "att_secret".into(),
                task_id: "task_secret".into(),
                attempt_seq: Some(1),
                project_id: "proj_a".into(),
                project_name: Some("sk-1234567890abcdef".into()),
                chat_id: "chat_a".into(),
                requirement_id: "req_a".into(),
                requirement_title: None,
                bot_id: "bot_codex".into(),
                bot_name: None,
                provider: Some("codex".into()),
                step_id: None,
                step_label: None,
                work_dir: root_str.clone(),
                write_dirs: vec![root_str.clone()],
            },
        );
        assert!(bad.is_err(), "secret-like tokens must be rejected");

        // 2. Attempt A1: only `prepared` (not yet dispatched) before crash -> aborted on restart without holding lock
        prepare_write_attempt_with_store(
            &store,
            PrepareWriteTaskInput {
                attempt_id: "att_pre".into(),
                task_id: "task_pre".into(),
                attempt_seq: Some(1),
                project_id: "proj_clean".into(),
                project_name: Some("CleanProj".into()),
                chat_id: "chat_clean".into(),
                requirement_id: "req_clean".into(),
                requirement_title: Some("Topic Clean".into()),
                bot_id: "bot_codex".into(),
                bot_name: Some("Codex".into()),
                provider: Some("codex".into()),
                step_id: None,
                step_label: None,
                work_dir: root_str.clone(),
                write_dirs: vec![root_str.clone()],
            },
        )
        .unwrap();

        // 3. Attempt A2: persisted `dispatching` before sudden crash (no terminal receipt persisted!)
        prepare_write_attempt_with_store(
            &store,
            PrepareWriteTaskInput {
                attempt_id: "att_crashed".into(),
                task_id: "task_crashed".into(),
                attempt_seq: Some(1),
                project_id: "proj_a".into(),
                project_name: Some("Project Alpha".into()),
                chat_id: "chat_a".into(),
                requirement_id: "req_a".into(),
                requirement_title: Some("Topic Alpha".into()),
                bot_id: "bot_codex".into(),
                bot_name: Some("Codex".into()),
                provider: Some("codex".into()),
                step_id: Some("chat_write".into()),
                step_label: Some("Apply patch".into()),
                work_dir: root_str.clone(),
                write_dirs: vec![root_str.clone()],
            },
        )
        .unwrap();
        store
            .transition_write_task_to_dispatching(
                "att_crashed",
                "lease_orig_1",
                "req_id_1",
                &Utc::now().to_rfc3339(),
            )
            .unwrap();

        // 4. Simulate application restart: reconcile_unfinished_writes_on_startup runs BEFORE locks open
        let mut locks: HashMap<String, ProjectLockEntry> = HashMap::new();
        let protected = reconcile_unfinished_writes_on_startup(&store, &mut locks).unwrap();
        assert_eq!(protected.len(), 1);
        assert_eq!(protected[0].attempt_id, "att_crashed");
        assert_eq!(protected[0].phase, "unknown");

        let pre_rec = store.get_write_task_record("att_pre").unwrap().unwrap();
        assert_eq!(pre_rec.phase, "aborted_pre_dispatch");
        assert!(pre_rec.terminal_recorded_at.is_some());
        assert!(!locks.contains_key("proj_clean"));

        // 5. While `att_crashed` is in UNKNOWN, ALL conflicting writes MUST be blocked:
        // 5a. Same project & same topic re-entrant write -> BLOCKED!
        let same_topic_try = acquire_lock_in_registry(
            &mut locks,
            "proj_a".into(),
            Some("Project Alpha".into()),
            "req_a".into(),
            "Topic Alpha".into(),
            vec![root_str.clone()],
            false,
        );
        assert!(!same_topic_try.acquired);
        assert_eq!(
            same_topic_try.holder.unwrap().conflict_kind.as_deref(),
            Some("unverified_write_recovery")
        );

        // 5b. Same project force takeover from Topic B -> BLOCKED!
        let force_try = acquire_lock_in_registry(
            &mut locks,
            "proj_a".into(),
            Some("Project Alpha".into()),
            "req_b".into(),
            "Topic Beta".into(),
            vec![root_str.clone()],
            true,
        );
        assert!(!force_try.acquired);

        // 5c. Cross-project overlapping subdirectory (`packages/web` inside `root_dir`, P-16 / R-34) -> BLOCKED!
        let overlap_proj_try = acquire_lock_in_registry(
            &mut locks,
            "proj_sub".into(),
            Some("SubProject".into()),
            "req_sub".into(),
            "Sub Topic".into(),
            vec![sub_str],
            true,
        );
        assert!(!overlap_proj_try.acquired);
        assert_eq!(
            overlap_proj_try.holder.unwrap().conflict_kind.as_deref(),
            Some("unverified_write_recovery")
        );

        // 5d. Late unverified runtime finalize call cannot bypass explicit UNKNOWN verification
        let late_unverified = finalize_attempt_with_store_and_locks(
            &store,
            &mut locks,
            "att_crashed",
            "completed",
            "late_pipe_eof",
        )
        .unwrap();
        assert!(!late_unverified.applied);
        assert!(locks.contains_key("proj_a"));

        // 6. Explicit user verification resolves `att_crashed` once and releases its recovery lock
        let resolved = resolve_unknown_attempt_with_store_and_locks(
            &store,
            &mut locks,
            "att_crashed",
            "mark_cancelled_and_unlock",
            "checked git status",
        )
        .unwrap();
        assert!(resolved.applied);
        assert_eq!(resolved.record.phase, "cancelled");
        assert!(resolved.record.terminal_recorded_at.is_some());
        assert!(!locks.contains_key("proj_a"));

        // 7. R-20: Start a brand-new Attempt A3 on `proj_a`, then send duplicate/late resolve & finalize for `att_crashed`
        let new_lock = acquire_lock_in_registry(
            &mut locks,
            "proj_a".into(),
            Some("Project Alpha".into()),
            "req_a".into(),
            "Topic Alpha".into(),
            vec![root_str],
            false,
        );
        assert!(new_lock.acquired);
        let new_lease = new_lock.holder.unwrap().lease_id;

        let dup_resolve = resolve_unknown_attempt_with_store_and_locks(
            &store,
            &mut locks,
            "att_crashed",
            "mark_failed_and_unlock",
            "duplicate click",
        )
        .unwrap();
        assert!(!dup_resolve.applied);
        assert_eq!(
            dup_resolve.record.phase, "cancelled",
            "terminal state must be recorded only once"
        );
        assert!(
            locks
                .get("proj_a")
                .map(|e| e.leases.contains(&new_lease))
                .unwrap_or(false),
            "R-20: late/duplicate action on old attempt MUST NOT unlock newer attempt's lease"
        );
    }
}
