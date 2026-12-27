use chrono::Utc;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

const LEGACY_DATA_DIR_NAME: &str = "dev.mayflower.workbench";
const LEGACY_DB_NAME: &str = "mayflower.db";
const NEW_DB_NAME: &str = "moonstone.db";
const MIGRATION_MARKER_NAME: &str = ".migrated_from_mayflower";
const LEGACY_EXT_DIR_NAME: &str = ".mayflower";
const NEW_EXT_DIR_NAME: &str = ".moonstone";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MigrationReport {
    pub migrated_db: bool,
    pub review_legacy_history: bool,
    pub migrated_ledger: bool,
    pub migrated_secrets: usize,
    pub migrated_extensions: bool,
    pub review_extensions: bool,
    pub review_ledger: bool,
    pub skipped_already_migrated: bool,
    pub fatal_db_error: Option<String>,
    pub warnings: Vec<String>,
}

const CURRENT_LEDGER_VERIFICATION_VERSION: u32 = 1;

#[derive(Debug, Clone, Default)]
struct MigrationStageState {
    completed: bool,
    db_done: bool,
    ledger_done: bool,
    ledger_verified_version: u32,
    secrets_done: bool,
    extensions_done: bool,
}

fn load_stage_state(marker_path: &Path) -> MigrationStageState {
    let Ok(raw) = fs::read_to_string(marker_path) else {
        return MigrationStageState::default();
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return MigrationStageState::default();
    };
    // A migratedAt-only marker could have been written after creating an empty shell.
    let legacy = val.get("completed").is_none() && val.get("migratedAt").is_some();
    let completed = val.get("completed").and_then(Value::as_bool).unwrap_or(false);
    MigrationStageState {
        completed,
        db_done: completed
            || val
                .get("dbDone")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        ledger_done: completed
            || val
                .get("ledgerDone")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        ledger_verified_version: val
            .get("ledgerVerificationVersion")
            .and_then(Value::as_u64)
            .unwrap_or(0) as u32,
        secrets_done: legacy || completed
            || val
                .get("secretsDone")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        extensions_done: legacy || completed
            || val
                .get("extensionsDone")
                .and_then(Value::as_bool)
                .unwrap_or(false),
    }
}

// Publish only complete files; clean up temporary artifacts on failure and never leave litter inside skills/.
fn publish_missing_file(src: &Path, dst: &Path, bytes: &[u8]) -> std::io::Result<bool> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

    if dst.try_exists()? {
        if !dst.symlink_metadata()?.file_type().is_file() {
            return Err(std::io::Error::other("unexpected migration target type"));
        }
        // Even an empty file can be an intentional edit.
        return Ok(false);
    }

    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let base_name = dst
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("ext");
    let tmp = dst.with_file_name(format!(".moonstone-{base_name}-{pid}-{seq}.tmp"));

    let mut created = false;
    let mut publish = || -> std::io::Result<()> {
        let mut options = fs::OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut out = options.write(true).create_new(true).open(&tmp)?;
        created = true;
        out.write_all(bytes)?;
        if let Ok(src_meta) = fs::metadata(src) {
            let _ = out.set_permissions(src_meta.permissions());
        }
        out.sync_all()?;
        drop(out);
        if fs::read(&tmp)? != bytes {
            return Err(std::io::Error::other("migration verification failed"));
        }
        // Atomic create-if-absent, including when a concurrent writer wins the race.
        fs::hard_link(&tmp, dst)?;
        Ok(())
    };

    let result = publish();
    if created {
        let _ = fs::remove_file(&tmp);
    }
    result.map(|_| true)
}

fn migrate_ledger(src: &Path, dst: &Path) -> std::io::Result<bool> {
    if !src.try_exists()? {
        return Ok(false);
    }
    let bytes = fs::read(src)?;
    if publish_missing_file(src, dst, &bytes)? {
        return Ok(true);
    }
    // Preserve appended usage, but never certify a partial or divergent ledger.
    if !fs::read(dst)?.starts_with(&bytes) {
        return Err(std::io::Error::other("existing ledger differs from legacy history; preserved both for review"));
    }
    Ok(false)
}

fn copy_dir_recursive_collect_errors(
    src: &Path,
    dst: &Path,
    review: &mut bool,
    errors: &mut Vec<String>,
) -> usize {
    if let Err(e) = fs::create_dir_all(dst) {
        errors.push(format!("create dir {}: {e}", dst.display()));
        return 0;
    }
    let entries = match fs::read_dir(src) {
        Ok(it) => it,
        Err(e) => {
            errors.push(format!("read dir {}: {e}", src.display()));
            return 0;
        }
    };
    let mut copied = 0usize;
    for entry_res in entries {
        let entry = match entry_res {
            Ok(ent) => ent,
            Err(e) => {
                errors.push(format!("enumerate entry in {}: {e}", src.display()));
                continue;
            }
        };
        let src_path = entry.path();
        let file_name = entry.file_name();
        let dst_path = dst.join(file_name);
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(e) => {
                errors.push(format!("stat {}: {e}", src_path.display()));
                continue;
            }
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            copied += copy_dir_recursive_collect_errors(&src_path, &dst_path, review, errors);
        } else if file_type.is_file() {
            match fs::read(&src_path).and_then(|data| publish_missing_file(&src_path, &dst_path, &data)) {
                Ok(true) => copied += 1,
                Ok(false) => *review = true,
                Err(e) => errors.push(format!(
                    "copy {} -> {}: {e}",
                    src_path.display(),
                    dst_path.display()
                )),
            }
        }
    }
    copied
}

fn rewrite_legacy_extensions_json(raw: &str) -> Option<String> {
    let mut val: Value = serde_json::from_str(raw).ok()?;
    let obj = val.as_object_mut()?;
    let mut changed = false;

    if let Some(dirs) = obj.get_mut("skillsDirs").and_then(Value::as_array_mut) {
        for item in dirs.iter_mut() {
            if let Some(s) = item.as_str() {
                let normalized = s.trim();
                if normalized.eq_ignore_ascii_case("~/.mayflower/skills") {
                    *item = Value::String("~/.moonstone/skills".to_owned());
                    changed = true;
                }
            }
        }
    }

    if let Some(mcp_path) = obj.get_mut("mcpConfigPath") {
        if mcp_path
            .as_str()
            .map(|s| s.trim().eq_ignore_ascii_case("~/.mayflower/mcp_config.json"))
            .unwrap_or(false)
        {
            *mcp_path = Value::String("~/.moonstone/mcp_config.json".to_owned());
            changed = true;
        }
    }

    if let Some(sources) = obj.get_mut("mcpSources").and_then(Value::as_array_mut) {
        for src in sources.iter_mut() {
            let Some(src_obj) = src.as_object_mut() else {
                continue;
            };
            let is_legacy_builtin = src_obj
                .get("id")
                .and_then(Value::as_str)
                .map(|s| s.eq_ignore_ascii_case("mayflower"))
                .unwrap_or(false);
            if is_legacy_builtin {
                src_obj.insert("id".to_owned(), Value::String("moonstone".to_owned()));
                if src_obj
                    .get("label")
                    .and_then(Value::as_str)
                    .map(|s| s.trim() == "Mayflower 默认" || s.trim().eq_ignore_ascii_case("Mayflower Default"))
                    .unwrap_or(true)
                {
                    src_obj.insert("label".to_owned(), Value::String("Moonstone 默认".to_owned()));
                }
                changed = true;
            }
            if src_obj
                .get("path")
                .and_then(Value::as_str)
                .map(|s| s.trim().eq_ignore_ascii_case("~/.mayflower/mcp_config.json"))
                .unwrap_or(false)
            {
                src_obj.insert(
                    "path".to_owned(),
                    Value::String("~/.moonstone/mcp_config.json".to_owned()),
                );
                changed = true;
            }
        }
    }

    if !changed {
        return None;
    }
    serde_json::to_string_pretty(&val).ok()
}

/// Checks whether `db_path` already holds any user business data.
/// Empty 0-row shell databases (e.g. created after an aborted startup) return `Ok(false)`
/// so legacy Mayflower history can still be recovered safely without ever overwriting real user data.
pub fn db_has_business_data(db_path: &Path) -> Result<bool, String> {
    if !db_path.exists() {
        return Ok(false);
    }
    if !db_path.is_file() {
        return Err(format!("database path {} is not a regular file", db_path.display()));
    }
    let conn = Connection::open(db_path)
        .map_err(|e| format!("inspect existing db {}: {e}", db_path.display()))?;
    conn.busy_timeout(std::time::Duration::from_secs(3))
        .map_err(|e| format!("set inspect busy_timeout: {e}"))?;

    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .map_err(|e| format!("list tables in {}: {e}", db_path.display()))?;
    let tables: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| format!("read tables in {}: {e}", db_path.display()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("collect tables in {}: {e}", db_path.display()))?;

    for table in tables {
        if !matches!(
            table.as_str(),
            "kv_state" | "messages" | "bot_cursors" | "write_task_records"
        ) {
            return Ok(true);
        }
        let sql = format!("SELECT EXISTS(SELECT 1 FROM \"{table}\" LIMIT 1)");
        let has_rows: i64 = conn
            .query_row(&sql, [], |row| row.get(0))
            .map_err(|e| format!("check rows in {table}: {e}"))?;
        if has_rows != 0 {
            return Ok(true);
        }
    }
    Ok(false)
}

fn has_history(path: &Path) -> Result<bool, rusqlite::Error> {
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='messages')",
        [], |r| r.get(0),
    )?;
    if !exists {
        return Ok(false);
    }
    conn.query_row("SELECT EXISTS(SELECT 1 FROM messages)", [], |r| r.get(0))
}

fn verify_sqlite_integrity(db_path: &Path) -> Result<(), String> {
    let conn = Connection::open(db_path)
        .map_err(|e| format!("open migrated db for verification {}: {e}", db_path.display()))?;
    let status: String = conn
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(|e| format!("verify migrated db {}: {e}", db_path.display()))?;
    if !status.trim().eq_ignore_ascii_case("ok") {
        return Err(format!(
            "migrated db integrity check failed for {}: {status}",
            db_path.display()
        ));
    }
    Ok(())
}

fn migrate_sqlite_db(
    legacy_db: &Path,
    new_data_dir: &Path,
    new_db: &Path,
    replace_empty_shell: bool,
) -> Result<(), String> {
    fs::create_dir_all(new_data_dir)
        .map_err(|e| format!("create new data dir {}: {e}", new_data_dir.display()))?;
    let tmp_db = new_data_dir.join(format!(".{NEW_DB_NAME}.migrating"));
    if tmp_db.exists() {
        let _ = fs::remove_file(&tmp_db);
    }
    let tmp_str = tmp_db.to_string_lossy().to_string();

    {
        let conn = Connection::open(legacy_db)
            .map_err(|e| format!("open legacy db {}: {e}", legacy_db.display()))?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| format!("set legacy db busy_timeout: {e}"))?;
        conn.execute("VACUUM INTO ?1", [&tmp_str])
            .map_err(|e| format!("VACUUM INTO {}: {e}", tmp_db.display()))?;
    }

    if let Err(err) = verify_sqlite_integrity(&tmp_db) {
        let _ = fs::remove_file(&tmp_db);
        return Err(err);
    }

    if replace_empty_shell && new_db.exists() {
        // Double-check new_db is still empty right before replacing it.
        if db_has_business_data(new_db)? {
            let _ = fs::remove_file(&tmp_db);
            return Ok(());
        }
        let _ = fs::remove_file(new_data_dir.join(format!("{NEW_DB_NAME}-wal")));
        let _ = fs::remove_file(new_data_dir.join(format!("{NEW_DB_NAME}-shm")));
        fs::remove_file(new_db)
            .map_err(|e| format!("replace empty shell db {}: {e}", new_db.display()))?;
    }

    if let Err(err) = fs::rename(&tmp_db, new_db) {
        let _ = fs::remove_file(&tmp_db);
        return Err(format!("rename migrated db to {}: {err}", new_db.display()));
    }
    Ok(())
}

fn migrate_extensions_dir(legacy_ext: &Path, new_ext: &Path, review: &mut bool) -> Result<bool, String> {
    if !legacy_ext.is_dir() {
        return Ok(false);
    }
    fs::create_dir_all(new_ext)
        .map_err(|e| format!("create extensions dir {}: {e}", new_ext.display()))?;

    let mut errors = Vec::new();
    let mut touched = false;

    let legacy_cfg = legacy_ext.join("extensions.json");
    let new_cfg = new_ext.join("extensions.json");
    if legacy_cfg.exists() {
        match fs::read_to_string(&legacy_cfg) {
            Ok(raw) => {
                let out = rewrite_legacy_extensions_json(&raw).unwrap_or(raw);
                match publish_missing_file(&legacy_cfg, &new_cfg, out.as_bytes()) {
                    Ok(false) => *review = true,
                    Ok(true) => touched = true,
                    Err(e) => errors.push(format!("write migrated extensions.json: {e}")),
                }
            }
            Err(e) => errors.push(format!("read legacy extensions.json: {e}")),
        }
    }

    let legacy_mcp = legacy_ext.join("mcp_config.json");
    let new_mcp = new_ext.join("mcp_config.json");
    if legacy_mcp.exists() {
        match fs::read(&legacy_mcp).and_then(|data| publish_missing_file(&legacy_mcp, &new_mcp, &data)) {
            Ok(false) => *review = true,
            Ok(true) => touched = true,
            Err(e) => errors.push(format!("copy legacy mcp_config.json: {e}")),
        }
    }

    let legacy_skills = legacy_ext.join("skills");
    if legacy_skills.exists() {
        let copied = copy_dir_recursive_collect_errors(
            &legacy_skills,
            &new_ext.join("skills"),
            review,
            &mut errors,
        );
        if copied > 0 {
            touched = true;
        }
    }

    if !errors.is_empty() {
        return Err(errors.join("; "));
    }
    Ok(touched)
}

/// Performs a staged, idempotent, copy-only migration from legacy Mayflower
/// (`dev.mayflower.workbench` and `~/.mayflower`) into Moonstone.
///
/// Legacy files and directories are NEVER modified or deleted so rolling back
/// to Mayflower remains 100% safe.
pub fn migrate_from_legacy_mayflower_if_needed(
    new_data_dir: &Path,
    home_dir: Option<&Path>,
) -> MigrationReport {
    let mut report = MigrationReport::default();
    let marker_path = new_data_dir.join(MIGRATION_MARKER_NAME);
    let mut stage = load_stage_state(&marker_path);
    if stage.completed && stage.ledger_verified_version >= CURRENT_LEDGER_VERIFICATION_VERSION {
        report.skipped_already_migrated = true;
        return report;
    }

    let legacy_data_dir: Option<PathBuf> = new_data_dir
        .parent()
        .map(|parent| parent.join(LEGACY_DATA_DIR_NAME))
        .filter(|dir| dir.is_dir() && dir != new_data_dir);
    let legacy_ext_dir = home_dir
        .map(|home| home.join(LEGACY_EXT_DIR_NAME))
        .filter(|dir| dir.is_dir());

    if legacy_data_dir.is_none() && legacy_ext_dir.is_none() {
        return report;
    }

    if let Some(ref old_dir) = legacy_data_dir {
        if !stage.db_done {
            let legacy_db = old_dir.join(LEGACY_DB_NAME);
            let new_db = new_data_dir.join(NEW_DB_NAME);
            if !legacy_db.exists() {
                stage.db_done = true;
            } else {
                match db_has_business_data(&new_db) {
                    Ok(true) => {
                        // Even a settings-only target may contain user choices. Never overwrite it.
                        report.review_legacy_history = matches!(has_history(&new_db), Ok(false))
                            && matches!(has_history(&legacy_db), Ok(true));
                        stage.db_done = true;
                    }
                    Ok(false) => {
                        let replace_shell = new_db.exists();
                        match migrate_sqlite_db(&legacy_db, new_data_dir, &new_db, replace_shell) {
                            Ok(()) => {
                                report.migrated_db = true;
                                stage.db_done = true;
                            }
                            Err(err) => {
                                eprintln!("moonstone migration db fatal error: {err}");
                                report.fatal_db_error = Some(err.clone());
                                report.warnings.push(err);
                            }
                        }
                    }
                    Err(err) => {
                        eprintln!("moonstone migration inspect new db error: {err}");
                        report.fatal_db_error = Some(err.clone());
                        report.warnings.push(err);
                    }
                }
            }
        }

        if !stage.ledger_done
            || stage.ledger_verified_version < CURRENT_LEDGER_VERIFICATION_VERSION
        {
            let legacy_ledger = old_dir.join(crate::usage_ledger::LEDGER_FILE_NAME);
            let new_ledger = new_data_dir.join(crate::usage_ledger::LEDGER_FILE_NAME);
            match fs::create_dir_all(new_data_dir)
                .and_then(|_| migrate_ledger(&legacy_ledger, &new_ledger))
            {
                Ok(copied) => {
                    report.migrated_ledger = copied;
                    stage.ledger_done = true;
                    stage.ledger_verified_version = CURRENT_LEDGER_VERIFICATION_VERSION;
                }
                Err(err) => {
                    report.review_ledger = true;
                    report.warnings.push(format!("usage ledger migration: {err}"));
                }
            }
        }

        if !stage.secrets_done {
            match crate::secrets::migrate_legacy_dpapi_secrets(old_dir, new_data_dir) {
                Ok(count) => {
                    report.migrated_secrets = count;
                    stage.secrets_done = true;
                }
                Err(err) => {
                    eprintln!("moonstone migration secrets warning: {err}");
                    report.warnings.push(err);
                }
            }
        }
    } else {
        stage.db_done = true;
        stage.ledger_done = true;
        stage.ledger_verified_version = CURRENT_LEDGER_VERIFICATION_VERSION;
        stage.secrets_done = true;
    }

    if let (Some(home), Some(ref old_ext)) = (home_dir, &legacy_ext_dir) {
        if !stage.extensions_done {
            let new_ext = home.join(NEW_EXT_DIR_NAME);
            match migrate_extensions_dir(old_ext, &new_ext, &mut report.review_extensions) {
                Ok(migrated) => {
                    report.migrated_extensions = migrated;
                    stage.extensions_done = true;
                }
                Err(err) => {
                    eprintln!("moonstone migration extensions warning: {err}");
                    report.warnings.push(err);
                }
            }
        }
    } else {
        stage.extensions_done = true;
    }

    stage.completed = stage.db_done
        && stage.ledger_done
        && stage.ledger_verified_version >= CURRENT_LEDGER_VERIFICATION_VERSION
        && stage.secrets_done
        && stage.extensions_done
        && report.fatal_db_error.is_none()
        && report.warnings.is_empty();

    // Persist staged progress only when we are not blocking initial DB creation,
    // or when at least one stage succeeded, so partial extension/ledger failures retry cleanly.
    let should_persist_marker = stage.completed
        || stage.db_done
        || stage.ledger_done
        || stage.secrets_done
        || stage.extensions_done;
    if should_persist_marker && report.fatal_db_error.is_none() {
        if let Ok(()) = fs::create_dir_all(new_data_dir) {
            let marker = json!({
                "migratedAt": Utc::now().to_rfc3339(),
                "source": LEGACY_DATA_DIR_NAME,
                "completed": stage.completed,
                "dbDone": stage.db_done,
                "ledgerDone": stage.ledger_done,
                "ledgerVerificationVersion": stage.ledger_verified_version,
                "secretsDone": stage.secrets_done,
                "extensionsDone": stage.extensions_done,
                "migratedDb": report.migrated_db,
                "migratedLedger": report.migrated_ledger,
                "migratedSecrets": report.migrated_secrets,
                "migratedExtensions": report.migrated_extensions,
                "warnings": report.warnings,
            });
            if let Ok(serialized) = serde_json::to_string_pretty(&marker) {
                let _ = fs::write(&marker_path, serialized.as_bytes());
            }
        }
    }

    report
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "moonstone_migration_test_{tag}_{}_{}",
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
    fn migrates_wal_sqlite_ledger_and_extensions_without_deleting_legacy() {
        let root = temp_root("full");
        let appdata_parent = root.join("appdata");
        let legacy_data = appdata_parent.join(LEGACY_DATA_DIR_NAME);
        let new_data = appdata_parent.join("dev.moonstone.workbench");
        let home = root.join("home");
        let legacy_ext = home.join(LEGACY_EXT_DIR_NAME);
        fs::create_dir_all(&legacy_data).unwrap();
        fs::create_dir_all(legacy_ext.join("skills").join("my-skill")).unwrap();

        // Populate a legacy WAL SQLite DB with uncommitted WAL data.
        let legacy_db = legacy_data.join(LEGACY_DB_NAME);
        {
            let conn = Connection::open(&legacy_db).unwrap();
            conn.execute_batch(
                "PRAGMA journal_mode=WAL;
                 CREATE TABLE kv_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO kv_state (key, value) VALUES ('workbench', '{\"bots\":[\"codex\"]}');",
            )
            .unwrap();
            // Intentionally keep conn dropped without manual cleanup of rows.
        }

        // Populate legacy usage ledger.
        fs::write(
            legacy_data.join(crate::usage_ledger::LEDGER_FILE_NAME),
            "{\"event_id\":\"evt_1\"}\n",
        )
        .unwrap();

        // Populate legacy extensions directory.
        fs::write(
            legacy_ext.join("extensions.json"),
            r#"{
              "skillsDirs": ["~/.gemini/config/skills", "~/.mayflower/skills", "D:/custom/skills"],
              "mcpConfigPath": "~/.mayflower/mcp_config.json",
              "mcpSources": [
                {"id": "mayflower", "label": "Mayflower 默认", "path": "~/.mayflower/mcp_config.json", "format": "json", "enabled": true},
                {"id": "custom", "label": "My MCP", "path": "D:/custom/mcp.json", "format": "json", "enabled": true}
              ]
            }"#,
        )
        .unwrap();
        fs::write(
            legacy_ext.join("mcp_config.json"),
            r#"{"mcpServers":{}}"#,
        )
        .unwrap();
        fs::write(
            legacy_ext.join("skills").join("my-skill").join("SKILL.md"),
            "# My Skill\n",
        )
        .unwrap();
        // Ephemeral cli dir should NOT be copied.
        fs::create_dir_all(legacy_ext.join("cli").join("codex")).unwrap();
        fs::write(legacy_ext.join("cli").join("codex").join("temp.txt"), "x").unwrap();

        let report = migrate_from_legacy_mayflower_if_needed(&new_data, Some(&home));
        assert!(report.warnings.is_empty(), "unexpected warnings: {:?}", report.warnings);
        assert!(report.migrated_db);
        assert!(report.migrated_ledger);
        assert!(report.migrated_extensions);
        assert!(!report.skipped_already_migrated);

        // Verify migrated SQLite DB content.
        let new_db = new_data.join(NEW_DB_NAME);
        assert!(new_db.is_file());
        {
            let conn = Connection::open(&new_db).unwrap();
            let val: String = conn
                .query_row("SELECT value FROM kv_state WHERE key = 'workbench'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(val, r#"{"bots":["codex"]}"#);
        }

        // Verify ledger copied.
        let ledger_text =
            fs::read_to_string(new_data.join(crate::usage_ledger::LEDGER_FILE_NAME)).unwrap();
        assert_eq!(ledger_text, "{\"event_id\":\"evt_1\"}\n");

        // Verify extensions copied and default paths rewritten.
        let new_ext = home.join(NEW_EXT_DIR_NAME);
        let cfg_text = fs::read_to_string(new_ext.join("extensions.json")).unwrap();
        let cfg_val: Value = serde_json::from_str(&cfg_text).unwrap();
        assert_eq!(cfg_val["skillsDirs"][1], "~/.moonstone/skills");
        assert_eq!(cfg_val["skillsDirs"][2], "D:/custom/skills");
        assert_eq!(cfg_val["mcpConfigPath"], "~/.moonstone/mcp_config.json");
        assert_eq!(cfg_val["mcpSources"][0]["id"], "moonstone");
        assert_eq!(cfg_val["mcpSources"][0]["label"], "Moonstone 默认");
        assert_eq!(cfg_val["mcpSources"][0]["path"], "~/.moonstone/mcp_config.json");
        assert_eq!(cfg_val["mcpSources"][1]["id"], "custom");
        assert!(new_ext.join("mcp_config.json").is_file());
        assert!(new_ext.join("skills").join("my-skill").join("SKILL.md").is_file());
        assert!(!new_ext.join("cli").exists());

        // Verify legacy files are untouched.
        assert!(legacy_db.is_file());
        assert!(legacy_ext.join("extensions.json").is_file());

        // Verify idempotency: modify new DB and re-run migration.
        {
            let conn = Connection::open(&new_db).unwrap();
            conn.execute(
                "UPDATE kv_state SET value = '{\"bots\":[\"updated\"]}' WHERE key = 'workbench'",
                [],
            )
            .unwrap();
        }
        let report2 = migrate_from_legacy_mayflower_if_needed(&new_data, Some(&home));
        assert!(report2.skipped_already_migrated);
        {
            let conn = Connection::open(&new_db).unwrap();
            let val: String = conn
                .query_row("SELECT value FROM kv_state WHERE key = 'workbench'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(val, r#"{"bots":["updated"]}"#);
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_marker_with_settings_only_target_requests_review() {
        let root = temp_root("settings_only");
        let old = root.join(LEGACY_DATA_DIR_NAME);
        let new = root.join("dev.moonstone.workbench");
        fs::create_dir_all(&old).unwrap();
        fs::create_dir_all(&new).unwrap();
        Connection::open(old.join(LEGACY_DB_NAME)).unwrap()
            .execute_batch("CREATE TABLE messages(id TEXT); INSERT INTO messages VALUES ('m');").unwrap();
        let store = crate::storage::LocalStore::open(&new.join(NEW_DB_NAME)).unwrap();
        store.set_kv("workbench_v1", "{}").unwrap();
        fs::write(new.join(MIGRATION_MARKER_NAME), r#"{"migratedAt":"old"}"#).unwrap();
        let stage = load_stage_state(&new.join(MIGRATION_MARKER_NAME));
        assert!(stage.secrets_done && stage.extensions_done);
        assert!(!stage.db_done && !stage.ledger_done);
        let report = migrate_from_legacy_mayflower_if_needed(&new, None);
        assert!(report.review_legacy_history);
        assert!(!report.migrated_db);
        assert_eq!(store.get_kv("workbench_v1").unwrap().as_deref(), Some("{}"));
    }

    #[test]
    fn legacy_marker_verifies_truncated_ledger_and_preserves_both_files() {
        let root = temp_root("legacy_truncated_ledger");
        let old = root.join(LEGACY_DATA_DIR_NAME);
        let new = root.join("dev.moonstone.workbench");
        fs::create_dir_all(&old).unwrap();
        fs::create_dir_all(&new).unwrap();

        let old_ledger = old.join(crate::usage_ledger::LEDGER_FILE_NAME);
        let new_ledger = new.join(crate::usage_ledger::LEDGER_FILE_NAME);
        fs::write(&old_ledger, "{\"id\":1}\n{\"id\":2}\n").unwrap();
        fs::write(&new_ledger, "{\"id\":1}\n").unwrap();
        fs::write(new.join(MIGRATION_MARKER_NAME), r#"{"migratedAt":"old"}"#).unwrap();

        let report = migrate_from_legacy_mayflower_if_needed(&new, None);
        assert!(report.review_ledger);
        assert_eq!(fs::read_to_string(&old_ledger).unwrap(), "{\"id\":1}\n{\"id\":2}\n");
        assert_eq!(fs::read_to_string(&new_ledger).unwrap(), "{\"id\":1}\n");
    }

    #[test]
    fn completed_staged_marker_without_ledger_verification_rechecks_truncated_ledger() {
        let root = temp_root("staged_completed_truncated_ledger");
        let old = root.join(LEGACY_DATA_DIR_NAME);
        let new = root.join("dev.moonstone.workbench");
        fs::create_dir_all(&old).unwrap();
        fs::create_dir_all(&new).unwrap();

        let old_ledger = old.join(crate::usage_ledger::LEDGER_FILE_NAME);
        let new_ledger = new.join(crate::usage_ledger::LEDGER_FILE_NAME);
        fs::write(&old_ledger, "{\"id\":1}\n{\"id\":2}\n").unwrap();
        fs::write(&new_ledger, "{\"id\":1}\n").unwrap();
        // Marker written by an intermediate staged build before ledgerVerificationVersion existed
        fs::write(
            new.join(MIGRATION_MARKER_NAME),
            r#"{"completed":true,"dbDone":true,"ledgerDone":true,"secretsDone":true,"extensionsDone":true}"#,
        )
        .unwrap();

        let report = migrate_from_legacy_mayflower_if_needed(&new, None);
        assert!(!report.skipped_already_migrated);
        assert!(report.review_ledger);
        assert_eq!(fs::read_to_string(&old_ledger).unwrap(), "{\"id\":1}\n{\"id\":2}\n");
        assert_eq!(fs::read_to_string(&new_ledger).unwrap(), "{\"id\":1}\n");
    }

    #[test]
    fn never_overwrites_existing_moonstone_db() {
        let root = temp_root("no_overwrite");
        let appdata_parent = root.join("appdata");
        let legacy_data = appdata_parent.join(LEGACY_DATA_DIR_NAME);
        let new_data = appdata_parent.join("dev.moonstone.workbench");
        fs::create_dir_all(&legacy_data).unwrap();
        fs::create_dir_all(&new_data).unwrap();

        {
            let conn = Connection::open(legacy_data.join(LEGACY_DB_NAME)).unwrap();
            conn.execute_batch(
                "CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('old');",
            )
            .unwrap();
        }
        {
            let conn = Connection::open(new_data.join(NEW_DB_NAME)).unwrap();
            conn.execute_batch(
                "CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('new');",
            )
            .unwrap();
        }

        let report = migrate_from_legacy_mayflower_if_needed(&new_data, None);
        assert!(!report.migrated_db);
        let conn = Connection::open(new_data.join(NEW_DB_NAME)).unwrap();
        let val: String = conn.query_row("SELECT v FROM t", [], |r| r.get(0)).unwrap();
        assert_eq!(val, "new");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn failed_db_migration_blocks_startup_and_recovers_on_retry_even_over_empty_shell() {
        let root = temp_root("db_retry");
        let appdata_parent = root.join("appdata");
        let legacy_data = appdata_parent.join(LEGACY_DATA_DIR_NAME);
        let new_data = appdata_parent.join("dev.moonstone.workbench");
        fs::create_dir_all(&legacy_data).unwrap();

        let legacy_db = legacy_data.join(LEGACY_DB_NAME);
        // 1. Corrupt/unreadable SQLite header simulates transient first-boot migration failure (BUG-04).
        fs::write(&legacy_db, b"not a valid sqlite file").unwrap();

        let failed_report = migrate_from_legacy_mayflower_if_needed(&new_data, None);
        assert!(failed_report.fatal_db_error.is_some());
        assert!(!new_data.join(NEW_DB_NAME).exists());
        assert!(!new_data.join(MIGRATION_MARKER_NAME).exists());

        // 2. Replace with valid legacy DB AND simulate an empty 0-row moonstone.db left by an older build.
        fs::remove_file(&legacy_db).unwrap();
        {
            let conn = Connection::open(&legacy_db).unwrap();
            conn.execute_batch(
                "CREATE TABLE kv_state (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
                 INSERT INTO kv_state VALUES ('workbench', '{\"projects\":[\"p1\"]}', '2026-12-19T00:00:00Z');",
            )
            .unwrap();
        }
        let _empty_store = crate::storage::LocalStore::open(&new_data.join(NEW_DB_NAME)).unwrap();
        drop(_empty_store);
        assert!(!db_has_business_data(&new_data.join(NEW_DB_NAME)).unwrap());

        fs::write(new_data.join(MIGRATION_MARKER_NAME), r#"{"migratedAt":"old"}"#).unwrap();
        // 3. Retry recovers all legacy data cleanly and marks completion.
        let retry_report = migrate_from_legacy_mayflower_if_needed(&new_data, None);
        assert!(retry_report.fatal_db_error.is_none());
        assert!(retry_report.migrated_db);
        assert!(db_has_business_data(&new_data.join(NEW_DB_NAME)).unwrap());
        assert!(new_data.join(MIGRATION_MARKER_NAME).is_file());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn migration_preserves_empty_edits_and_detects_incomplete_ledgers() {
        let root = temp_root("ledger_retry");
        fs::create_dir_all(&root).unwrap();
        let src = root.join("legacy");
        let dst = root.join("current");
        fs::write(&src, b"abc").unwrap();
        fs::write(&dst, b"").unwrap();
        assert!(!publish_missing_file(&src, &dst, b"abc").unwrap());
        assert_eq!(fs::read(&dst).unwrap().len(), 0);
        fs::write(&dst, b"ab").unwrap();
        assert!(migrate_ledger(&src, &dst).is_err());
        assert_eq!(fs::read(&dst).unwrap(), b"ab");
        fs::write(&dst, b"abcd").unwrap();
        assert!(!migrate_ledger(&src, &dst).unwrap());
        assert_eq!(fs::read(&dst).unwrap(), b"abcd");
    }

    #[test]
    fn partial_extension_migration_is_not_marked_complete_and_retries_missing_files() {
        let root = temp_root("ext_partial");
        let appdata_parent = root.join("appdata");
        let legacy_data = appdata_parent.join(LEGACY_DATA_DIR_NAME);
        let new_data = appdata_parent.join("dev.moonstone.workbench");
        let home = root.join("home");
        let legacy_ext = home.join(LEGACY_EXT_DIR_NAME);
        let new_ext = home.join(NEW_EXT_DIR_NAME);
        fs::create_dir_all(&legacy_data).unwrap();
        fs::create_dir_all(legacy_ext.join("skills").join("skill-a")).unwrap();
        fs::write(
            legacy_ext.join("skills").join("skill-a").join("SKILL.md"),
            "# Skill A\n",
        )
        .unwrap();

        // Block `~/.moonstone/skills` creation on run 1 by placing a regular file at `~/.moonstone/skills` (BUG-07).
        fs::create_dir_all(&new_ext).unwrap();
        fs::write(new_ext.join("skills"), b"blocker file").unwrap();

        let run1 = migrate_from_legacy_mayflower_if_needed(&new_data, Some(&home));
        assert!(!run1.warnings.is_empty());
        let marker1: Value =
            serde_json::from_str(&fs::read_to_string(new_data.join(MIGRATION_MARKER_NAME)).unwrap())
                .unwrap();
        assert_eq!(marker1["completed"], Value::Bool(false));
        assert_eq!(marker1["extensionsDone"], Value::Bool(false));

        // Remove blocker and retry -> staged migration fills in the missing skill and marks completed=true.
        fs::remove_file(new_ext.join("skills")).unwrap();
        let skill = new_ext.join("skills").join("skill-a").join("SKILL.md");
        fs::create_dir_all(skill.parent().unwrap()).unwrap();
        fs::write(&skill, "# Ski").unwrap();
        let mcp = new_ext.join("mcp_config.json");
        fs::write(legacy_ext.join("mcp_config.json"), "{}").unwrap();
        fs::write(&mcp, "{").unwrap();
        let run2 = migrate_from_legacy_mayflower_if_needed(&new_data, Some(&home));
        assert!(run2.review_extensions);
        assert_eq!(fs::read_to_string(mcp).unwrap(), "{");
        assert_eq!(fs::read_to_string(skill).unwrap(), "# Ski");
        assert!(run2.warnings.is_empty(), "unexpected warnings: {:?}", run2.warnings);
        assert!(new_ext.join("skills").join("skill-a").join("SKILL.md").is_file());
        let marker2: Value =
            serde_json::from_str(&fs::read_to_string(new_data.join(MIGRATION_MARKER_NAME)).unwrap())
                .unwrap();
        assert_eq!(marker2["completed"], Value::Bool(true));
        assert_eq!(marker2["extensionsDone"], Value::Bool(true));

        let _ = fs::remove_dir_all(&root);
    }
}
