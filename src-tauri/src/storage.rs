use chrono::Utc;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

static NEXT_EXPORT_SNAPSHOT_SEQ: AtomicU64 = AtomicU64::new(1);
const EXPORT_SNAPSHOT_TTL: Duration = Duration::from_secs(600);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredMessage {
    pub id: String,
    pub chat_id: String,
    pub bot_id: String,
    pub seq_id: i64,
    pub sender_type: String,
    pub sender_name: String,
    pub text: String,
    pub payload_json: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub id: String,
    pub chat_id: String,
    pub sender_name: String,
    pub text: String,
    pub created_at: String,
    #[serde(default)]
    pub bot_id: String,
    #[serde(default)]
    pub is_report: bool,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MessageCursor {
    pub created_at: String,
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredMessagePage {
    pub messages: Vec<StoredMessage>,
    pub has_more_before: bool,
    pub has_more_after: bool,
    pub oldest_cursor: Option<MessageCursor>,
    pub newest_cursor: Option<MessageCursor>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredLocateWindow {
    pub found: bool,
    pub page: StoredMessagePage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatOutlineNode {
    pub id: String,
    pub chat_id: String,
    pub sender_type: String,
    pub sender_name: String,
    pub bot_id: String,
    pub kind: String,
    pub pinned: bool,
    pub use_as_context_anchor: bool,
    pub exclude_from_context: bool,
    pub snippet: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatExportTopicManifest {
    pub chat_id: String,
    pub expected_count: usize,
    pub expected_ids: Vec<String>,
    pub oldest_cursor: Option<MessageCursor>,
    pub newest_cursor: Option<MessageCursor>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSnapshotManifest {
    pub snapshot_id: String,
    pub created_at: String,
    pub topics: Vec<ChatExportTopicManifest>,
}

enum ExportSnapshotBackend {
    WalReadConn(Connection),
    FrozenMemory(HashMap<String, Vec<StoredMessage>>),
}

struct ExportSnapshotEntry {
    created_instant: Instant,
    backend: ExportSnapshotBackend,
}

fn map_stored_message_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredMessage> {
    Ok(StoredMessage {
        id: row.get(0)?,
        chat_id: row.get(1)?,
        bot_id: row.get(2)?,
        seq_id: row.get(3)?,
        sender_type: row.get(4)?,
        sender_name: row.get(5)?,
        text: row.get(6)?,
        payload_json: row.get(7)?,
        created_at: row.get(8)?,
    })
}

fn make_cursor(msg: &StoredMessage) -> MessageCursor {
    MessageCursor {
        created_at: msg.created_at.clone(),
        id: msg.id.clone(),
    }
}

fn collapse_outline_snippet(raw: &str, max_chars: usize) -> String {
    let mut normalized = String::new();
    let mut prev_ws = false;
    for ch in raw.trim().chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                normalized.push(' ');
                prev_ws = true;
            }
        } else {
            normalized.push(ch);
            prev_ws = false;
        }
        if normalized.chars().count() >= max_chars {
            break;
        }
    }
    normalized.trim().to_string()
}

pub struct LocalStore {
    conn: Mutex<Connection>,
    db_path: Option<PathBuf>,
    export_snapshots: Mutex<HashMap<String, ExportSnapshotEntry>>,
}

impl LocalStore {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        let is_memory = db_path == Path::new(":memory:") || db_path.to_string_lossy() == ":memory:";
        if !is_memory {
            if let Some(parent) = db_path.parent().filter(|p| !p.as_os_str().is_empty()) {
                std::fs::create_dir_all(parent).map_err(|e| format!("create data dir: {e}"))?;
            }
        }
        let conn = Connection::open(db_path).map_err(|e| format!("open sqlite: {e}"))?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS kv_state (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS messages (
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

            CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_bot_seq
                ON messages (bot_id, seq_id)
                WHERE bot_id <> '' AND seq_id > 0;

            CREATE INDEX IF NOT EXISTS idx_messages_chat_time
                ON messages (chat_id, created_at ASC);

            CREATE INDEX IF NOT EXISTS idx_messages_chat_time_id
                ON messages (chat_id, created_at ASC, id ASC);

            CREATE TABLE IF NOT EXISTS bot_cursors (
                bot_id TEXT PRIMARY KEY,
                last_seq_id INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS write_task_records (
                attempt_id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL,
                attempt_seq INTEGER NOT NULL DEFAULT 1,
                project_id TEXT NOT NULL,
                project_name TEXT NOT NULL DEFAULT '',
                chat_id TEXT NOT NULL,
                requirement_id TEXT NOT NULL,
                requirement_title TEXT NOT NULL DEFAULT '',
                bot_id TEXT NOT NULL,
                bot_name TEXT NOT NULL DEFAULT '',
                provider TEXT NOT NULL DEFAULT '',
                step_id TEXT NOT NULL DEFAULT 'chat_write',
                step_label TEXT NOT NULL DEFAULT '',
                rw_mode TEXT NOT NULL DEFAULT 'write',
                phase TEXT NOT NULL,
                lease_id TEXT NOT NULL DEFAULT '',
                work_dir TEXT NOT NULL DEFAULT '',
                write_dirs_json TEXT NOT NULL DEFAULT '[]',
                request_id TEXT NOT NULL DEFAULT '',
                pid INTEGER,
                process_started_at TEXT,
                last_evidence TEXT NOT NULL DEFAULT '',
                terminal_recorded_at TEXT,
                started_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_write_task_records_phase_updated
                ON write_task_records (phase, updated_at DESC);

            CREATE INDEX IF NOT EXISTS idx_write_task_records_task
                ON write_task_records (task_id, attempt_seq DESC);
            ",
        )
        .map_err(|e| format!("migrate sqlite: {e}"))?;

        Ok(Self {
            conn: Mutex::new(conn),
            db_path: if is_memory {
                None
            } else {
                Some(db_path.to_path_buf())
            },
            export_snapshots: Mutex::new(HashMap::new()),
        })
    }

    pub fn db_path(&self) -> Option<&Path> {
        self.db_path.as_deref()
    }

    pub(crate) fn with_consistent_read<T, F>(&self, f: F) -> Result<T, String>
    where
        F: FnOnce(&Connection) -> Result<T, String>,
    {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "store mutex poisoned".to_string())?;
        let started_tx = if conn.is_autocommit() {
            conn.execute_batch("BEGIN DEFERRED;")
                .map_err(|e| format!("begin consistent read snapshot: {e}"))?;
            true
        } else {
            false
        };
        let result = f(&conn);
        if started_tx {
            let _ = conn.execute_batch("ROLLBACK;");
        }
        result
    }

    pub fn get_kv(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
        conn.query_row(
            "SELECT value_json FROM kv_state WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("get_kv: {e}"))
    }

    pub fn set_kv(&self, key: &str, value_json: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO kv_state (key, value_json, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![key, value_json, now],
        )
        .map_err(|e| format!("set_kv: {e}"))?;
        Ok(())
    }

    // Use the existing KV table so upgrading requires no schema change.
    fn journal(tx: &rusqlite::Transaction<'_>, entries: &[serde_json::Value]) -> Result<(), String> {
        for entry in entries {
            let id = entry["op"]["opId"].as_str().filter(|s| !s.is_empty()).ok_or("missing opId")?;
            tx.execute(
                "INSERT INTO kv_state(key, value_json, updated_at) VALUES (?1, ?2, ?3)",
                params![format!("outbox:{id}"), entry.to_string(), Utc::now().to_rfc3339()],
            ).map_err(|e| format!("journal sync operation: {e}"))?;
        }
        Ok(())
    }

    pub fn pending_sync_ops(&self) -> Result<Vec<String>, String> {
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned")?;
        let mut stmt = conn.prepare("SELECT value_json FROM kv_state WHERE key GLOB 'outbox:*' ORDER BY rowid")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |row| row.get(0)).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn ack_sync_ops(&self, ids: &[String]) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "store mutex poisoned")?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for id in ids {
            tx.execute("DELETE FROM kv_state WHERE key = ?1", [format!("outbox:{id}")])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    #[cfg(test)]
    fn upsert_message(&self, msg: &StoredMessage) -> Result<bool, String> {
        self.upsert_with_ops(msg, &[])
    }

    pub fn upsert_with_ops(&self, msg: &StoredMessage, ops: &[serde_json::Value]) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
        if !msg.bot_id.is_empty() && msg.seq_id > 0 {
            let exists: Option<(String, String)> = conn
                .query_row(
                    "SELECT id, payload_json FROM messages WHERE bot_id = ?1 AND seq_id = ?2",
                    params![msg.bot_id, msg.seq_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|e| format!("check dedup: {e}"))?;
            if exists.is_some_and(|(id, payload)| id != msg.id || payload == msg.payload_json) {
                return Ok(false);
            }
        }
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let changed = tx
            .execute(
                "INSERT INTO messages (id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO UPDATE SET
                   text = excluded.text,
                   payload_json = excluded.payload_json",
                params![
                    msg.id,
                    msg.chat_id,
                    msg.bot_id,
                    msg.seq_id,
                    msg.sender_type,
                    msg.sender_name,
                    msg.text,
                    msg.payload_json,
                    msg.created_at
                ],
            )
            .map_err(|e| format!("upsert_message: {e}"))?;
        Self::journal(&tx, ops)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(changed > 0)
    }

    pub fn sync_message_payloads(&self, ids: &[String]) -> Result<Vec<String>, String> {
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
        let mut stmt = conn.prepare("SELECT payload_json FROM messages WHERE id = ?1")
            .map_err(|e| format!("prepare sync lookup: {e}"))?;
        let mut rows = Vec::new();
        for id in ids {
            if let Some(payload) = stmt.query_row([id], |row| row.get::<_, String>(0))
                .optional().map_err(|e| format!("sync lookup: {e}"))? {
                rows.push(payload);
            }
        }
        Ok(rows)
    }

    pub fn list_messages(&self, chat_id: &str, limit: i64) -> Result<Vec<StoredMessage>, String> {
        let page = self.query_messages_page(chat_id, "latest", limit, None, None)?;
        Ok(page.messages)
    }

    pub fn query_messages_page(
        &self,
        chat_id: &str,
        mode: &str,
        limit: i64,
        cursor: Option<&MessageCursor>,
        upper_bound: Option<&MessageCursor>,
    ) -> Result<StoredMessagePage, String> {
        let cid = chat_id.trim();
        if cid.is_empty() {
            return Ok(StoredMessagePage {
                messages: Vec::new(),
                has_more_before: false,
                has_more_after: false,
                oldest_cursor: None,
                newest_cursor: None,
            });
        }
        let page_size: usize = if limit <= 0 {
            500
        } else {
            limit.clamp(1, 2000) as usize
        };
        let fetch_limit = (page_size + 1) as i64;
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| format!("begin query_messages_page tx: {e}"))?;

        let has_older_than = |c: &MessageCursor| -> Result<bool, String> {
            let found: Option<i64> = tx
                .query_row(
                    "SELECT 1 FROM messages
                     WHERE chat_id = ?1
                       AND (created_at < ?2 OR (created_at = ?2 AND id < ?3))
                     LIMIT 1",
                    params![cid, c.created_at, c.id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| format!("check has_more_before: {e}"))?;
            Ok(found.is_some())
        };

        let has_newer_than = |c: &MessageCursor, ub: Option<&MessageCursor>| -> Result<bool, String> {
            let found: Option<i64> = if let Some(bound) = ub {
                tx.query_row(
                    "SELECT 1 FROM messages
                     WHERE chat_id = ?1
                       AND (created_at > ?2 OR (created_at = ?2 AND id > ?3))
                       AND (created_at < ?4 OR (created_at = ?4 AND id <= ?5))
                     LIMIT 1",
                    params![cid, c.created_at, c.id, bound.created_at, bound.id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| format!("check bounded has_more_after: {e}"))?
            } else {
                tx.query_row(
                    "SELECT 1 FROM messages
                     WHERE chat_id = ?1
                       AND (created_at > ?2 OR (created_at = ?2 AND id > ?3))
                     LIMIT 1",
                    params![cid, c.created_at, c.id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| format!("check has_more_after: {e}"))?
            };
            Ok(found.is_some())
        };

        let (messages, has_more_before, has_more_after) = match mode {
            "latest" => {
                let mut rows = Vec::new();
                if let Some(ub) = upper_bound {
                    let mut stmt = tx
                        .prepare(
                            "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                             FROM messages
                             WHERE chat_id = ?1
                               AND (created_at < ?2 OR (created_at = ?2 AND id <= ?3))
                             ORDER BY created_at DESC, id DESC
                             LIMIT ?4",
                        )
                        .map_err(|e| format!("prepare latest bounded: {e}"))?;
                    let mapped = stmt
                        .query_map(params![cid, ub.created_at, ub.id, fetch_limit], map_stored_message_row)
                        .map_err(|e| format!("query latest bounded: {e}"))?;
                    for item in mapped {
                        rows.push(item.map_err(|e| format!("scan latest bounded: {e}"))?);
                    }
                } else {
                    let mut stmt = tx
                        .prepare(
                            "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                             FROM messages
                             WHERE chat_id = ?1
                             ORDER BY created_at DESC, id DESC
                             LIMIT ?2",
                        )
                        .map_err(|e| format!("prepare latest: {e}"))?;
                    let mapped = stmt
                        .query_map(params![cid, fetch_limit], map_stored_message_row)
                        .map_err(|e| format!("query latest: {e}"))?;
                    for item in mapped {
                        rows.push(item.map_err(|e| format!("scan latest: {e}"))?);
                    }
                }
                let more_before = rows.len() > page_size;
                if more_before {
                    rows.truncate(page_size);
                }
                rows.reverse();
                let more_after = if let Some(last) = rows.last() {
                    has_newer_than(&make_cursor(last), upper_bound)?
                } else {
                    false
                };
                (rows, more_before, more_after)
            }
            "before" => {
                let c = cursor.ok_or_else(|| "missing cursor for 'before' mode".to_string())?;
                let mut rows = Vec::new();
                if let Some(ub) = upper_bound {
                    let mut stmt = tx
                        .prepare(
                            "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                             FROM messages
                             WHERE chat_id = ?1
                               AND (created_at < ?2 OR (created_at = ?2 AND id < ?3))
                               AND (created_at < ?4 OR (created_at = ?4 AND id <= ?5))
                             ORDER BY created_at DESC, id DESC
                             LIMIT ?6",
                        )
                        .map_err(|e| format!("prepare before bounded: {e}"))?;
                    let mapped = stmt
                        .query_map(
                            params![cid, c.created_at, c.id, ub.created_at, ub.id, fetch_limit],
                            map_stored_message_row,
                        )
                        .map_err(|e| format!("query before bounded: {e}"))?;
                    for item in mapped {
                        rows.push(item.map_err(|e| format!("scan before bounded: {e}"))?);
                    }
                } else {
                    let mut stmt = tx
                        .prepare(
                            "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                             FROM messages
                             WHERE chat_id = ?1
                               AND (created_at < ?2 OR (created_at = ?2 AND id < ?3))
                             ORDER BY created_at DESC, id DESC
                             LIMIT ?4",
                        )
                        .map_err(|e| format!("prepare before: {e}"))?;
                    let mapped = stmt
                        .query_map(params![cid, c.created_at, c.id, fetch_limit], map_stored_message_row)
                        .map_err(|e| format!("query before: {e}"))?;
                    for item in mapped {
                        rows.push(item.map_err(|e| format!("scan before: {e}"))?);
                    }
                }
                let more_before = rows.len() > page_size;
                if more_before {
                    rows.truncate(page_size);
                }
                rows.reverse();
                let more_after = if let Some(last) = rows.last() {
                    has_newer_than(&make_cursor(last), upper_bound)?
                } else {
                    let exists_at_or_after: Option<i64> = tx
                        .query_row(
                            "SELECT 1 FROM messages
                             WHERE chat_id = ?1
                               AND (created_at > ?2 OR (created_at = ?2 AND id >= ?3))
                             LIMIT 1",
                            params![cid, c.created_at, c.id],
                            |row| row.get(0),
                        )
                        .optional()
                        .map_err(|e| format!("check empty before has_more_after: {e}"))?;
                    exists_at_or_after.is_some()
                };
                (rows, more_before, more_after)
            }
            "earliest" => {
                let mut rows = Vec::new();
                if let Some(ub) = upper_bound {
                    let mut stmt = tx
                        .prepare(
                            "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                             FROM messages
                             WHERE chat_id = ?1
                               AND (created_at < ?2 OR (created_at = ?2 AND id <= ?3))
                             ORDER BY created_at ASC, id ASC
                             LIMIT ?4",
                        )
                        .map_err(|e| format!("prepare earliest bounded: {e}"))?;
                    let mapped = stmt
                        .query_map(params![cid, ub.created_at, ub.id, fetch_limit], map_stored_message_row)
                        .map_err(|e| format!("query earliest bounded: {e}"))?;
                    for item in mapped {
                        rows.push(item.map_err(|e| format!("scan earliest bounded: {e}"))?);
                    }
                } else {
                    let mut stmt = tx
                        .prepare(
                            "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                             FROM messages
                             WHERE chat_id = ?1
                             ORDER BY created_at ASC, id ASC
                             LIMIT ?2",
                        )
                        .map_err(|e| format!("prepare earliest: {e}"))?;
                    let mapped = stmt
                        .query_map(params![cid, fetch_limit], map_stored_message_row)
                        .map_err(|e| format!("query earliest: {e}"))?;
                    for item in mapped {
                        rows.push(item.map_err(|e| format!("scan earliest: {e}"))?);
                    }
                }
                let more_after = rows.len() > page_size;
                if more_after {
                    rows.truncate(page_size);
                }
                (rows, false, more_after)
            }
            "after" => {
                let c = cursor.ok_or_else(|| "missing cursor for 'after' mode".to_string())?;
                let mut rows = Vec::new();
                if let Some(ub) = upper_bound {
                    let mut stmt = tx
                        .prepare(
                            "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                             FROM messages
                             WHERE chat_id = ?1
                               AND (created_at > ?2 OR (created_at = ?2 AND id > ?3))
                               AND (created_at < ?4 OR (created_at = ?4 AND id <= ?5))
                             ORDER BY created_at ASC, id ASC
                             LIMIT ?6",
                        )
                        .map_err(|e| format!("prepare after bounded: {e}"))?;
                    let mapped = stmt
                        .query_map(
                            params![cid, c.created_at, c.id, ub.created_at, ub.id, fetch_limit],
                            map_stored_message_row,
                        )
                        .map_err(|e| format!("query after bounded: {e}"))?;
                    for item in mapped {
                        rows.push(item.map_err(|e| format!("scan after bounded: {e}"))?);
                    }
                } else {
                    let mut stmt = tx
                        .prepare(
                            "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                             FROM messages
                             WHERE chat_id = ?1
                               AND (created_at > ?2 OR (created_at = ?2 AND id > ?3))
                             ORDER BY created_at ASC, id ASC
                             LIMIT ?4",
                        )
                        .map_err(|e| format!("prepare after: {e}"))?;
                    let mapped = stmt
                        .query_map(params![cid, c.created_at, c.id, fetch_limit], map_stored_message_row)
                        .map_err(|e| format!("query after: {e}"))?;
                    for item in mapped {
                        rows.push(item.map_err(|e| format!("scan after: {e}"))?);
                    }
                }
                let more_after = rows.len() > page_size;
                if more_after {
                    rows.truncate(page_size);
                }
                let more_before = if let Some(first) = rows.first() {
                    has_older_than(&make_cursor(first))?
                } else {
                    let exists_at_or_before: Option<i64> = tx
                        .query_row(
                            "SELECT 1 FROM messages
                             WHERE chat_id = ?1
                               AND (created_at < ?2 OR (created_at = ?2 AND id <= ?3))
                             LIMIT 1",
                            params![cid, c.created_at, c.id],
                            |row| row.get(0),
                        )
                        .optional()
                        .map_err(|e| format!("check empty after has_more_before: {e}"))?;
                    exists_at_or_before.is_some()
                };
                (rows, more_before, more_after)
            }
            other => return Err(format!("unsupported message page mode: {other}")),
        };

        let oldest_cursor = messages.first().map(make_cursor);
        let newest_cursor = messages.last().map(make_cursor);
        Ok(StoredMessagePage {
            messages,
            has_more_before,
            has_more_after,
            oldest_cursor,
            newest_cursor,
        })
    }

    pub fn locate_message_window(
        &self,
        chat_id: &str,
        message_id: &str,
        before_count: i64,
        after_count: i64,
    ) -> Result<StoredLocateWindow, String> {
        let cid = chat_id.trim();
        let mid = message_id.trim();
        if cid.is_empty() || mid.is_empty() {
            return Ok(StoredLocateWindow {
                found: false,
                page: StoredMessagePage {
                    messages: Vec::new(),
                    has_more_before: false,
                    has_more_after: false,
                    oldest_cursor: None,
                    newest_cursor: None,
                },
            });
        }
        let before_cap = before_count.clamp(0, 1000) as usize;
        let after_cap = after_count.clamp(0, 1000) as usize;
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| format!("begin locate_message_window tx: {e}"))?;

        let target: Option<StoredMessage> = tx
            .query_row(
                "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                 FROM messages
                 WHERE chat_id = ?1 AND id = ?2",
                params![cid, mid],
                map_stored_message_row,
            )
            .optional()
            .map_err(|e| format!("query locate target: {e}"))?;

        let Some(target_msg) = target else {
            return Ok(StoredLocateWindow {
                found: false,
                page: StoredMessagePage {
                    messages: Vec::new(),
                    has_more_before: false,
                    has_more_after: false,
                    oldest_cursor: None,
                    newest_cursor: None,
                },
            });
        };

        let mut before_rows = Vec::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                     FROM messages
                     WHERE chat_id = ?1
                       AND (created_at < ?2 OR (created_at = ?2 AND id < ?3))
                     ORDER BY created_at DESC, id DESC
                     LIMIT ?4",
                )
                .map_err(|e| format!("prepare locate before: {e}"))?;
            let mapped = stmt
                .query_map(
                    params![cid, target_msg.created_at, target_msg.id, (before_cap + 1) as i64],
                    map_stored_message_row,
                )
                .map_err(|e| format!("query locate before: {e}"))?;
            for item in mapped {
                before_rows.push(item.map_err(|e| format!("scan locate before: {e}"))?);
            }
        }
        let has_more_before = before_rows.len() > before_cap;
        if has_more_before {
            before_rows.truncate(before_cap);
        }
        before_rows.reverse();

        let mut after_rows = Vec::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                     FROM messages
                     WHERE chat_id = ?1
                       AND (created_at > ?2 OR (created_at = ?2 AND id > ?3))
                     ORDER BY created_at ASC, id ASC
                     LIMIT ?4",
                )
                .map_err(|e| format!("prepare locate after: {e}"))?;
            let mapped = stmt
                .query_map(
                    params![cid, target_msg.created_at, target_msg.id, (after_cap + 1) as i64],
                    map_stored_message_row,
                )
                .map_err(|e| format!("query locate after: {e}"))?;
            for item in mapped {
                after_rows.push(item.map_err(|e| format!("scan locate after: {e}"))?);
            }
        }
        let has_more_after = after_rows.len() > after_cap;
        if has_more_after {
            after_rows.truncate(after_cap);
        }

        let mut combined = Vec::with_capacity(before_rows.len() + 1 + after_rows.len());
        combined.extend(before_rows);
        combined.push(target_msg);
        combined.extend(after_rows);

        let oldest_cursor = combined.first().map(make_cursor);
        let newest_cursor = combined.last().map(make_cursor);
        Ok(StoredLocateWindow {
            found: true,
            page: StoredMessagePage {
                messages: combined,
                has_more_before,
                has_more_after,
                oldest_cursor,
                newest_cursor,
            },
        })
    }

    pub fn list_chat_outline(&self, chat_id: &str) -> Result<Vec<ChatOutlineNode>, String> {
        let cid = chat_id.trim();
        if cid.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, chat_id, bot_id, sender_type, sender_name, text, payload_json, created_at
                 FROM messages
                 WHERE chat_id = ?1
                 ORDER BY created_at ASC, id ASC",
            )
            .map_err(|e| format!("prepare list_chat_outline: {e}"))?;

        let rows = stmt
            .query_map(params![cid], |row| {
                let id: String = row.get(0)?;
                let chat_id: String = row.get(1)?;
                let bot_id: String = row.get(2)?;
                let sender_type: String = row.get(3)?;
                let sender_name: String = row.get(4)?;
                let text: String = row.get(5)?;
                let payload_json: String = row.get(6)?;
                let created_at: String = row.get(7)?;
                Ok((id, chat_id, bot_id, sender_type, sender_name, text, payload_json, created_at))
            })
            .map_err(|e| format!("query list_chat_outline: {e}"))?;

        let mut outline = Vec::new();
        for item in rows {
            let (id, chat_id, bot_id, sender_type, sender_name, text, payload_json, created_at) =
                item.map_err(|e| format!("scan outline row: {e}"))?;
            let mut kind = String::from("message");
            let mut pinned = false;
            let mut use_as_context_anchor = false;
            let mut exclude_from_context = false;
            let mut deleted = false;
            let mut summary_text = String::new();

            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&payload_json) {
                if let Some(k) = val.get("kind").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    kind = k.to_string();
                }
                pinned = val.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false);
                exclude_from_context = val
                    .get("excludeFromContext")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                deleted = val
                    .get("deletedAt")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| !s.trim().is_empty());
                if kind == "context_divider" {
                    use_as_context_anchor = val
                        .get("useAsContextAnchor")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(true);
                    if let Some(s) = val.get("summary").and_then(|v| v.as_str()) {
                        summary_text = s.to_string();
                    }
                }
            }
            if deleted {
                continue;
            }
            let is_outline_node = sender_type == "user" || kind == "context_divider" || pinned;
            if !is_outline_node {
                continue;
            }
            let raw_snippet = if kind == "context_divider" && !summary_text.trim().is_empty() {
                &summary_text
            } else {
                &text
            };
            outline.push(ChatOutlineNode {
                id,
                chat_id,
                sender_type,
                sender_name,
                bot_id,
                kind,
                pinned,
                use_as_context_anchor,
                exclude_from_context,
                snippet: collapse_outline_snippet(raw_snippet, 120),
                created_at,
            });
        }
        Ok(outline)
    }

    fn query_topic_manifest_on_conn(
        conn: &Connection,
        chat_id: &str,
    ) -> Result<ChatExportTopicManifest, String> {
        let cid = chat_id.trim();
        let expected_count_i64: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM messages WHERE chat_id = ?1",
                params![cid],
                |row| row.get(0),
            )
            .map_err(|e| format!("count snapshot messages: {e}"))?;
        let expected_count = expected_count_i64.max(0) as usize;

        let mut stmt = conn
            .prepare(
                "SELECT id, created_at
                 FROM messages
                 WHERE chat_id = ?1
                 ORDER BY created_at ASC, id ASC",
            )
            .map_err(|e| format!("prepare snapshot manifest ids: {e}"))?;
        let rows = stmt
            .query_map(params![cid], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| format!("query snapshot manifest ids: {e}"))?;

        let mut expected_ids = Vec::with_capacity(expected_count);
        let mut oldest_cursor: Option<MessageCursor> = None;
        let mut newest_cursor: Option<MessageCursor> = None;
        for item in rows {
            let (id, created_at) = item.map_err(|e| format!("scan snapshot manifest id: {e}"))?;
            if oldest_cursor.is_none() {
                oldest_cursor = Some(MessageCursor {
                    created_at: created_at.clone(),
                    id: id.clone(),
                });
            }
            newest_cursor = Some(MessageCursor {
                created_at,
                id: id.clone(),
            });
            expected_ids.push(id);
        }

        if expected_ids.len() != expected_count {
            return Err(format!(
                "snapshot manifest count mismatch for {cid}: count={expected_count}, ids={}",
                expected_ids.len()
            ));
        }

        Ok(ChatExportTopicManifest {
            chat_id: cid.to_owned(),
            expected_count,
            expected_ids,
            oldest_cursor,
            newest_cursor,
        })
    }

    pub fn begin_export_snapshot(
        &self,
        chat_ids: &[String],
    ) -> Result<ExportSnapshotManifest, String> {
        let mut unique_chats = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for raw in chat_ids {
            let cid = raw.trim();
            if !cid.is_empty() && seen.insert(cid.to_owned()) {
                unique_chats.push(cid.to_owned());
            }
        }

        let snapshot_id = format!(
            "exp_snap_{}_{}",
            Utc::now().timestamp_millis(),
            NEXT_EXPORT_SNAPSHOT_SEQ.fetch_add(1, Ordering::Relaxed)
        );
        let created_at = Utc::now().to_rfc3339();

        let (topics, backend) = if let Some(ref path) = self.db_path {
            let rconn = Connection::open_with_flags(
                path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
            .map_err(|e| format!("open snapshot read connection: {e}"))?;
            rconn
                .execute_batch("PRAGMA busy_timeout = 5000; BEGIN DEFERRED;")
                .map_err(|e| format!("begin snapshot read tx: {e}"))?;
            // Force acquisition of the WAL read mark immediately even when `unique_chats` is empty
            let _: i64 = rconn
                .query_row("SELECT COUNT(*) FROM sqlite_master", [], |r| r.get(0))
                .map_err(|e| format!("pin wal read mark: {e}"))?;
            let mut manifests = Vec::with_capacity(unique_chats.len());
            for cid in &unique_chats {
                manifests.push(Self::query_topic_manifest_on_conn(&rconn, cid)?);
            }
            (manifests, ExportSnapshotBackend::WalReadConn(rconn))
        } else {
            let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
            let tx = conn
                .unchecked_transaction()
                .map_err(|e| format!("begin memory snapshot tx: {e}"))?;
            let mut manifests = Vec::with_capacity(unique_chats.len());
            let mut frozen = HashMap::with_capacity(unique_chats.len());
            for cid in &unique_chats {
                manifests.push(Self::query_topic_manifest_on_conn(&tx, cid)?);
                let mut stmt = tx
                    .prepare(
                        "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                         FROM messages
                         WHERE chat_id = ?1
                         ORDER BY created_at ASC, id ASC",
                    )
                    .map_err(|e| format!("prepare memory snapshot rows: {e}"))?;
                let mapped = stmt
                    .query_map(params![cid], map_stored_message_row)
                    .map_err(|e| format!("query memory snapshot rows: {e}"))?;
                let mut rows = Vec::new();
                for item in mapped {
                    rows.push(item.map_err(|e| format!("scan memory snapshot row: {e}"))?);
                }
                frozen.insert(cid.clone(), rows);
            }
            (manifests, ExportSnapshotBackend::FrozenMemory(frozen))
        };

        let mut snapshots = self
            .export_snapshots
            .lock()
            .map_err(|_| "snapshot mutex poisoned".to_string())?;
        let now = Instant::now();
        snapshots.retain(|_, entry| now.duration_since(entry.created_instant) < EXPORT_SNAPSHOT_TTL);
        snapshots.insert(
            snapshot_id.clone(),
            ExportSnapshotEntry {
                created_instant: now,
                backend,
            },
        );

        Ok(ExportSnapshotManifest {
            snapshot_id,
            created_at,
            topics,
        })
    }

    pub fn read_export_snapshot_page(
        &self,
        snapshot_id: &str,
        chat_id: &str,
        after_cursor: Option<&MessageCursor>,
        limit: i64,
    ) -> Result<StoredMessagePage, String> {
        let sid = snapshot_id.trim();
        let cid = chat_id.trim();
        if sid.is_empty() || cid.is_empty() {
            return Err("invalid export snapshot or chat id".to_string());
        }
        let page_size: usize = if limit <= 0 {
            500
        } else {
            limit.clamp(1, 2000) as usize
        };
        let fetch_limit = (page_size + 1) as i64;

        let snapshots = self
            .export_snapshots
            .lock()
            .map_err(|_| "snapshot mutex poisoned".to_string())?;
        let entry = snapshots
            .get(sid)
            .ok_or_else(|| format!("export snapshot not found or expired: {sid}"))?;

        match &entry.backend {
            ExportSnapshotBackend::WalReadConn(rconn) => {
                let mut rows = Vec::new();
                if let Some(c) = after_cursor {
                    let mut stmt = rconn
                        .prepare(
                            "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                             FROM messages
                             WHERE chat_id = ?1
                               AND (created_at > ?2 OR (created_at = ?2 AND id > ?3))
                             ORDER BY created_at ASC, id ASC
                             LIMIT ?4",
                        )
                        .map_err(|e| format!("prepare snapshot page after: {e}"))?;
                    let mapped = stmt
                        .query_map(params![cid, c.created_at, c.id, fetch_limit], map_stored_message_row)
                        .map_err(|e| format!("query snapshot page after: {e}"))?;
                    for item in mapped {
                        rows.push(item.map_err(|e| format!("scan snapshot page after: {e}"))?);
                    }
                } else {
                    let mut stmt = rconn
                        .prepare(
                            "SELECT id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at
                             FROM messages
                             WHERE chat_id = ?1
                             ORDER BY created_at ASC, id ASC
                             LIMIT ?2",
                        )
                        .map_err(|e| format!("prepare snapshot page earliest: {e}"))?;
                    let mapped = stmt
                        .query_map(params![cid, fetch_limit], map_stored_message_row)
                        .map_err(|e| format!("query snapshot page earliest: {e}"))?;
                    for item in mapped {
                        rows.push(item.map_err(|e| format!("scan snapshot page earliest: {e}"))?);
                    }
                }
                let has_more_after = rows.len() > page_size;
                if has_more_after {
                    rows.truncate(page_size);
                }
                let oldest_cursor = rows.first().map(make_cursor);
                let newest_cursor = rows.last().map(make_cursor);
                Ok(StoredMessagePage {
                    messages: rows,
                    has_more_before: after_cursor.is_some(),
                    has_more_after,
                    oldest_cursor,
                    newest_cursor,
                })
            }
            ExportSnapshotBackend::FrozenMemory(map) => {
                let all = map.get(cid).map(Vec::as_slice).unwrap_or(&[]);
                let start_idx = if let Some(c) = after_cursor {
                    all.iter()
                        .position(|m| {
                            m.created_at > c.created_at
                                || (m.created_at == c.created_at && m.id > c.id)
                        })
                        .unwrap_or(all.len())
                } else {
                    0
                };
                let rem = &all[start_idx..];
                let has_more_after = rem.len() > page_size;
                let slice = if has_more_after {
                    rem[..page_size].to_vec()
                } else {
                    rem.to_vec()
                };
                let oldest_cursor = slice.first().map(make_cursor);
                let newest_cursor = slice.last().map(make_cursor);
                Ok(StoredMessagePage {
                    messages: slice,
                    has_more_before: start_idx > 0,
                    has_more_after,
                    oldest_cursor,
                    newest_cursor,
                })
            }
        }
    }

    pub fn close_export_snapshot(&self, snapshot_id: &str) -> Result<bool, String> {
        let mut snapshots = self
            .export_snapshots
            .lock()
            .map_err(|_| "snapshot mutex poisoned".to_string())?;
        if let Some(entry) = snapshots.remove(snapshot_id.trim()) {
            if let ExportSnapshotBackend::WalReadConn(rconn) = entry.backend {
                let _ = rconn.execute_batch("ROLLBACK;");
            }
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn search_messages(
        &self,
        query: &str,
        chat_id: Option<&str>,
        limit: i64,
    ) -> Result<Vec<SearchHit>, String> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let pattern = format!("%{}%", q);
        let lim = if limit <= 0 || limit > 200 { 50 } else { limit };
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;

        let mut out = Vec::new();
        let build_hit = |row: &rusqlite::Row<'_>| -> rusqlite::Result<SearchHit> {
            let id: String = row.get(0)?;
            let chat_id: String = row.get(1)?;
            let bot_id: String = row.get(2)?;
            let sender_name: String = row.get(3)?;
            let text: String = row.get(4)?;
            let payload_json: String = row.get(5)?;
            let created_at: String = row.get(6)?;

            let mut is_report = false;
            let mut pinned = false;
            let mut preview_text = text;
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&payload_json) {
                pinned = val.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false);
                let kind = val.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                let summary = val
                    .get("summary")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .unwrap_or("");
                if kind == "context_divider" && !summary.is_empty() {
                    is_report = true;
                    preview_text = summary.to_string();
                }
            }
            Ok(SearchHit {
                id,
                chat_id,
                sender_name,
                text: preview_text,
                created_at,
                bot_id,
                is_report,
                pinned,
            })
        };

        if let Some(cid) = chat_id.filter(|s| !s.trim().is_empty()) {
            let mut stmt = conn
                .prepare(
                    "SELECT id, chat_id, bot_id, sender_name, text, payload_json, created_at
                     FROM messages
                     WHERE chat_id = ?1 AND (text LIKE ?2 OR payload_json LIKE ?2)
                     ORDER BY created_at DESC, rowid DESC
                     LIMIT ?3",
                )
                .map_err(|e| format!("prepare search: {e}"))?;
            let rows = stmt
                .query_map(params![cid, pattern, lim], build_hit)
                .map_err(|e| format!("query search: {e}"))?;
            for item in rows {
                let hit = item.map_err(|e| format!("scan hit: {e}"))?;
                if hit.text.to_lowercase().contains(&q.to_lowercase()) {
                    out.push(hit);
                }
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, chat_id, bot_id, sender_name, text, payload_json, created_at
                     FROM messages
                     WHERE text LIKE ?1 OR payload_json LIKE ?1
                     ORDER BY created_at DESC, rowid DESC
                     LIMIT ?2",
                )
                .map_err(|e| format!("prepare global search: {e}"))?;
            let rows = stmt
                .query_map(params![pattern, lim], build_hit)
                .map_err(|e| format!("query global search: {e}"))?;
            for item in rows {
                let hit = item.map_err(|e| format!("scan hit: {e}"))?;
                if hit.text.to_lowercase().contains(&q.to_lowercase()) {
                    out.push(hit);
                }
            }
        }
        Ok(out)
    }

    pub fn get_cursor(&self, bot_id: &str) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
        let seq: Option<i64> = conn
            .query_row(
                "SELECT last_seq_id FROM bot_cursors WHERE bot_id = ?1",
                params![bot_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("get_cursor: {e}"))?;
        Ok(seq.unwrap_or(0))
    }

    pub fn set_cursor(&self, bot_id: &str, last_seq_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO bot_cursors (bot_id, last_seq_id, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(bot_id) DO UPDATE SET
               last_seq_id = MAX(bot_cursors.last_seq_id, excluded.last_seq_id),
               updated_at = excluded.updated_at",
            params![bot_id, last_seq_id, now],
        )
        .map_err(|e| format!("set_cursor: {e}"))?;
        Ok(())
    }

    pub fn delete_messages_by_chat(&self, chat_id: &str) -> Result<usize, String> {
        let cid = chat_id.trim();
        if cid.is_empty() {
            return Ok(0);
        }
        let conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
        let deleted = conn
            .execute("DELETE FROM messages WHERE chat_id = ?1", params![cid])
            .map_err(|e| format!("delete_messages_by_chat: {e}"))?;
        Ok(deleted)
    }

    pub fn delete_messages_by_ids(
        &self,
        chat_id: &str,
        message_ids: &[String],
        ops: &[serde_json::Value],
    ) -> Result<usize, String> {
        let cid = chat_id.trim();
        if cid.is_empty() || message_ids.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|_| "store mutex poisoned".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("begin delete_messages_by_ids tx: {e}"))?;
        let mut total = 0usize;
        {
            let mut stmt = tx
                .prepare("DELETE FROM messages WHERE chat_id = ?1 AND id = ?2")
                .map_err(|e| format!("prepare delete_messages_by_ids: {e}"))?;
            for raw_id in message_ids {
                let mid = raw_id.trim();
                if mid.is_empty() {
                    continue;
                }
                let changed = stmt
                    .execute(params![cid, mid])
                    .map_err(|e| format!("exec delete_messages_by_ids: {e}"))?;
                total += changed;
            }
        }
        Self::journal(&tx, ops)?;
        tx.commit()
            .map_err(|e| format!("commit delete_messages_by_ids tx: {e}"))?;
        Ok(total)
    }

    pub fn insert_write_task_record(
        &self,
        rec: &crate::task_records::WriteTaskRecord,
    ) -> Result<(), String> {
        let write_dirs_json = serde_json::to_string(&rec.write_dirs)
            .map_err(|e| format!("serialize write_dirs: {e}"))?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_string())?;
        conn.execute(
            "INSERT INTO write_task_records (
                attempt_id, task_id, attempt_seq, project_id, project_name,
                chat_id, requirement_id, requirement_title, bot_id, bot_name,
                provider, step_id, step_label, rw_mode, phase,
                lease_id, work_dir, write_dirs_json, request_id, pid,
                process_started_at, last_evidence, terminal_recorded_at, started_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9, ?10,
                ?11, ?12, ?13, ?14, ?15,
                ?16, ?17, ?18, ?19, ?20,
                ?21, ?22, ?23, ?24, ?25
             )",
            params![
                rec.attempt_id,
                rec.task_id,
                rec.attempt_seq,
                rec.project_id,
                rec.project_name,
                rec.chat_id,
                rec.requirement_id,
                rec.requirement_title,
                rec.bot_id,
                rec.bot_name,
                rec.provider,
                rec.step_id,
                rec.step_label,
                rec.rw_mode,
                rec.phase,
                rec.lease_id,
                rec.work_dir,
                write_dirs_json,
                rec.request_id,
                rec.pid,
                rec.process_started_at,
                rec.last_evidence,
                rec.terminal_recorded_at,
                rec.started_at,
                rec.updated_at,
            ],
        )
        .map_err(|e| format!("insert write_task_record: {e}"))?;
        Ok(())
    }

    fn map_write_task_row(
        row: &rusqlite::Row<'_>,
    ) -> rusqlite::Result<crate::task_records::WriteTaskRecord> {
        let raw_dirs: String = row.get(17)?;
        let write_dirs: Vec<String> = serde_json::from_str(&raw_dirs).unwrap_or_default();
        Ok(crate::task_records::WriteTaskRecord {
            attempt_id: row.get(0)?,
            task_id: row.get(1)?,
            attempt_seq: row.get(2)?,
            project_id: row.get(3)?,
            project_name: row.get(4)?,
            chat_id: row.get(5)?,
            requirement_id: row.get(6)?,
            requirement_title: row.get(7)?,
            bot_id: row.get(8)?,
            bot_name: row.get(9)?,
            provider: row.get(10)?,
            step_id: row.get(11)?,
            step_label: row.get(12)?,
            rw_mode: row.get(13)?,
            phase: row.get(14)?,
            lease_id: row.get(15)?,
            work_dir: row.get(16)?,
            write_dirs,
            request_id: row.get(18)?,
            pid: row.get(19)?,
            process_started_at: row.get(20)?,
            last_evidence: row.get(21)?,
            terminal_recorded_at: row.get(22)?,
            started_at: row.get(23)?,
            updated_at: row.get(24)?,
        })
    }

    pub fn get_write_task_record(
        &self,
        attempt_id: &str,
    ) -> Result<Option<crate::task_records::WriteTaskRecord>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_string())?;
        conn.query_row(
            "SELECT attempt_id, task_id, attempt_seq, project_id, project_name,
                    chat_id, requirement_id, requirement_title, bot_id, bot_name,
                    provider, step_id, step_label, rw_mode, phase,
                    lease_id, work_dir, write_dirs_json, request_id, pid,
                    process_started_at, last_evidence, terminal_recorded_at, started_at, updated_at
             FROM write_task_records WHERE attempt_id = ?1",
            params![attempt_id],
            Self::map_write_task_row,
        )
        .optional()
        .map_err(|e| format!("get_write_task_record: {e}"))
    }

    pub fn list_unfinished_write_task_records(
        &self,
    ) -> Result<Vec<crate::task_records::WriteTaskRecord>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT attempt_id, task_id, attempt_seq, project_id, project_name,
                        chat_id, requirement_id, requirement_title, bot_id, bot_name,
                        provider, step_id, step_label, rw_mode, phase,
                        lease_id, work_dir, write_dirs_json, request_id, pid,
                        process_started_at, last_evidence, terminal_recorded_at, started_at, updated_at
                 FROM write_task_records
                 WHERE terminal_recorded_at IS NULL
                   AND phase IN ('prepared', 'dispatching', 'running', 'unknown')
                 ORDER BY started_at ASC, attempt_id ASC",
            )
            .map_err(|e| format!("prepare list_unfinished_write_task_records: {e}"))?;
        let rows = stmt
            .query_map([], Self::map_write_task_row)
            .map_err(|e| format!("query list_unfinished_write_task_records: {e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("row list_unfinished_write_task_records: {e}"))?);
        }
        Ok(out)
    }

    pub fn list_write_task_records(
        &self,
        include_recent_terminal: bool,
        limit: usize,
    ) -> Result<Vec<crate::task_records::WriteTaskRecord>, String> {
        let cap = limit.clamp(1, 200) as i64;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_string())?;
        let sql = if include_recent_terminal {
            "SELECT attempt_id, task_id, attempt_seq, project_id, project_name,
                    chat_id, requirement_id, requirement_title, bot_id, bot_name,
                    provider, step_id, step_label, rw_mode, phase,
                    lease_id, work_dir, write_dirs_json, request_id, pid,
                    process_started_at, last_evidence, terminal_recorded_at, started_at, updated_at
             FROM write_task_records
             ORDER BY CASE WHEN terminal_recorded_at IS NULL THEN 0 ELSE 1 END ASC,
                      updated_at DESC, attempt_id DESC
             LIMIT ?1"
        } else {
            "SELECT attempt_id, task_id, attempt_seq, project_id, project_name,
                    chat_id, requirement_id, requirement_title, bot_id, bot_name,
                    provider, step_id, step_label, rw_mode, phase,
                    lease_id, work_dir, write_dirs_json, request_id, pid,
                    process_started_at, last_evidence, terminal_recorded_at, started_at, updated_at
             FROM write_task_records
             WHERE terminal_recorded_at IS NULL
               AND phase IN ('prepared', 'dispatching', 'running', 'unknown')
             ORDER BY updated_at DESC, attempt_id DESC
             LIMIT ?1"
        };
        let mut stmt = conn
            .prepare(sql)
            .map_err(|e| format!("prepare list_write_task_records: {e}"))?;
        let rows = stmt
            .query_map(params![cap], Self::map_write_task_row)
            .map_err(|e| format!("query list_write_task_records: {e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("row list_write_task_records: {e}"))?);
        }
        Ok(out)
    }

    pub fn transition_write_task_to_dispatching(
        &self,
        attempt_id: &str,
        lease_id: &str,
        request_id: &str,
        updated_at: &str,
    ) -> Result<crate::task_records::WriteTaskRecord, String> {
        {
            let conn = self
                .conn
                .lock()
                .map_err(|_| "sqlite mutex poisoned".to_string())?;
            let changed = conn
                .execute(
                    "UPDATE write_task_records
                     SET phase = 'dispatching',
                         lease_id = ?2,
                         request_id = ?3,
                         last_evidence = 'dispatching_persisted_before_send',
                         updated_at = ?4
                     WHERE attempt_id = ?1
                       AND phase = 'prepared'
                       AND terminal_recorded_at IS NULL",
                    params![attempt_id, lease_id, request_id, updated_at],
                )
                .map_err(|e| format!("transition_write_task_to_dispatching: {e}"))?;
            if changed == 0 {
                return Err(format!(
                    "write attempt '{attempt_id}' is not in 'prepared' state or was already finalized"
                ));
            }
        }
        self.get_write_task_record(attempt_id)?
            .ok_or_else(|| format!("write attempt '{attempt_id}' disappeared after update"))
    }

    pub fn mark_write_task_running(
        &self,
        attempt_id: &str,
        pid: Option<u32>,
        process_started_at: Option<&str>,
        updated_at: &str,
    ) -> Result<Option<crate::task_records::WriteTaskRecord>, String> {
        {
            let conn = self
                .conn
                .lock()
                .map_err(|_| "sqlite mutex poisoned".to_string())?;
            let pid_i64 = pid.map(i64::from);
            conn.execute(
                "UPDATE write_task_records
                 SET phase = 'running',
                     pid = COALESCE(?2, pid),
                     process_started_at = COALESCE(?3, process_started_at),
                     last_evidence = 'execution_in_flight',
                     updated_at = ?4
                 WHERE attempt_id = ?1
                   AND phase IN ('dispatching', 'running')
                   AND terminal_recorded_at IS NULL",
                params![attempt_id, pid_i64, process_started_at, updated_at],
            )
            .map_err(|e| format!("mark_write_task_running: {e}"))?;
        }
        self.get_write_task_record(attempt_id)
    }

    pub fn update_write_task_phase_on_startup(
        &self,
        attempt_id: &str,
        new_phase: &str,
        lease_id: Option<&str>,
        evidence: &str,
        terminal_recorded_at: Option<&str>,
        updated_at: &str,
    ) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_string())?;
        conn.execute(
            "UPDATE write_task_records
             SET phase = ?2,
                 lease_id = COALESCE(?3, lease_id),
                 last_evidence = ?4,
                 terminal_recorded_at = COALESCE(?5, terminal_recorded_at),
                 updated_at = ?6
             WHERE attempt_id = ?1
               AND terminal_recorded_at IS NULL",
            params![
                attempt_id,
                new_phase,
                lease_id,
                evidence,
                terminal_recorded_at,
                updated_at
            ],
        )
        .map_err(|e| format!("update_write_task_phase_on_startup: {e}"))?;
        Ok(())
    }

    pub fn finalize_or_mark_unknown_write_attempt(
        &self,
        attempt_id: &str,
        outcome_phase: &str,
        evidence: &str,
        allow_from_unknown: bool,
        updated_at: &str,
    ) -> Result<(bool, crate::task_records::WriteTaskRecord), String> {
        let existing = self
            .get_write_task_record(attempt_id)?
            .ok_or_else(|| format!("write attempt '{attempt_id}' not found"))?;
        if existing.terminal_recorded_at.is_some() {
            return Ok((false, existing));
        }
        if existing.phase == "unknown" && !allow_from_unknown && outcome_phase != "unknown" {
            // Once an attempt entered UNKNOWN (unverified), only explicit verification/resolution can record terminal state!
            return Ok((false, existing));
        }
        let is_terminal = matches!(
            outcome_phase,
            "completed" | "failed" | "cancelled" | "aborted_pre_dispatch"
        );
        let term_ts: Option<&str> = if is_terminal { Some(updated_at) } else { None };
        {
            let conn = self
                .conn
                .lock()
                .map_err(|_| "sqlite mutex poisoned".to_string())?;
            let changed = conn
                .execute(
                    "UPDATE write_task_records
                     SET phase = ?2,
                         last_evidence = ?3,
                         terminal_recorded_at = ?4,
                         updated_at = ?5
                     WHERE attempt_id = ?1
                       AND terminal_recorded_at IS NULL",
                    params![attempt_id, outcome_phase, evidence, term_ts, updated_at],
                )
                .map_err(|e| format!("finalize_or_mark_unknown_write_attempt: {e}"))?;
            if changed == 0 {
                let reloaded = self
                    .get_write_task_record(attempt_id)?
                    .unwrap_or(existing);
                return Ok((false, reloaded));
            }
        }
        let updated = self
            .get_write_task_record(attempt_id)?
            .ok_or_else(|| format!("write attempt '{attempt_id}' missing after finalize"))?;
        Ok((true, updated))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sync_journal_survives_reopen_until_acknowledged() {
        let db = std::env::temp_dir().join(format!(
            "moonstone-outbox-{}-{}.db",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let entry = serde_json::json!({
            "spaceKey": "/A",
            "op": {"opId": "del-1", "op": "delete_message", "targetId": "m"}
        });
        {
            let store = LocalStore::open(&db).unwrap();
            store.delete_messages_by_ids("c", &["m".into()], std::slice::from_ref(&entry)).unwrap();
        }
        {
            let store = LocalStore::open(&db).unwrap();
            store.ack_sync_ops(&["unrelated".into()]).unwrap();
            assert_eq!(store.pending_sync_ops().unwrap(), vec![entry.to_string()]);
            store.ack_sync_ops(&["del-1".into()]).unwrap();
        }
        assert!(LocalStore::open(&db).unwrap().pending_sync_ops().unwrap().is_empty());
    }

    #[test]
    fn open_and_roundtrip_operations_succeed() {
        let store = LocalStore::open(Path::new(":memory:")).expect("open in-memory LocalStore");

        assert_eq!(store.get_kv("workbench_v1").unwrap(), None);
        store.set_kv("workbench_v1", r#"{"ok":true}"#).unwrap();
        assert_eq!(
            store.get_kv("workbench_v1").unwrap().as_deref(),
            Some(r#"{"ok":true}"#)
        );

        let msg1 = StoredMessage {
            id: "m1".to_string(),
            chat_id: "dm:bot_codex".to_string(),
            bot_id: "bot_codex".to_string(),
            seq_id: 1,
            sender_type: "bot".to_string(),
            sender_name: "Codex".to_string(),
            text: "hello moonstone".to_string(),
            payload_json: r#"{"id":"m1"}"#.to_string(),
            created_at: "2026-12-12T00:00:00Z".to_string(),
        };
        let msg2 = StoredMessage {
            id: "m2".to_string(),
            chat_id: "dm:bot_codex".to_string(),
            bot_id: "bot_codex".to_string(),
            seq_id: 2,
            sender_type: "bot".to_string(),
            sender_name: "Codex".to_string(),
            text: "second message".to_string(),
            payload_json: r#"{"id":"m2"}"#.to_string(),
            created_at: "2026-12-12T00:00:00Z".to_string(),
        };

        let entry = serde_json::json!({"spaceKey":"A", "op":{"opId":"test-1"}});
        assert!(store.upsert_with_ops(&msg1, &[serde_json::Value::Null]).is_err());
        assert!(store.sync_message_payloads(&[msg1.id.clone()]).unwrap().is_empty());
        assert!(store.upsert_with_ops(&msg1, &[entry.clone()]).unwrap());
        assert_eq!(store.pending_sync_ops().unwrap(), vec![entry.to_string()]);
        assert!(store.delete_messages_by_ids(&msg1.chat_id, &[msg1.id.clone()], &[entry]).is_err());
        assert_eq!(store.sync_message_payloads(&[msg1.id.clone()]).unwrap().len(), 1);
        store.ack_sync_ops(&["test-1".into()]).unwrap();
        assert!(store.pending_sync_ops().unwrap().is_empty());
        assert!(!store.upsert_message(&msg1).unwrap(), "duplicate (bot_id, seq_id) should be skipped");
        let mut patch = msg1.clone();
        patch.payload_json = r#"{"id":"m1","pinned":true}"#.to_string();
        assert!(store.upsert_message(&patch).unwrap());
        assert_eq!(store.sync_message_payloads(&[patch.id]).unwrap(), vec![patch.payload_json]);
        assert!(store.upsert_message(&msg2).unwrap());

        let listed = store.list_messages("dm:bot_codex", 50).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, "m1");
        assert_eq!(listed[1].id, "m2");

        let hits = store.search_messages("moonstone", Some("dm:bot_codex"), 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "m1");

        assert_eq!(store.get_cursor("bot_codex").unwrap(), 0);
        store.set_cursor("bot_codex", 5).unwrap();
        store.set_cursor("bot_codex", 3).unwrap();
        assert_eq!(store.get_cursor("bot_codex").unwrap(), 5);

        assert_eq!(store.delete_messages_by_chat("dm:bot_codex").unwrap(), 2);
        assert!(store.list_messages("dm:bot_codex", 50).unwrap().is_empty());
    }

    #[test]
    fn delete_messages_by_ids_removes_only_selected_rows_in_target_chat() {
        let store = LocalStore::open(Path::new(":memory:")).expect("open in-memory LocalStore");

        for (id, chat, seq) in [
            ("m1", "dm:bot_grok", 1),
            ("m2", "dm:bot_grok", 2),
            ("m3", "dm:bot_grok", 3),
            ("other1", "dm:bot_codex", 1),
        ] {
            store
                .upsert_message(&StoredMessage {
                    id: id.to_string(),
                    chat_id: chat.to_string(),
                    bot_id: "bot_test".to_string(),
                    seq_id: if chat == "dm:bot_grok" { seq } else { 100 + seq },
                    sender_type: "bot".to_string(),
                    sender_name: "Bot".to_string(),
                    text: format!("msg {id}"),
                    payload_json: format!(r#"{{"id":"{id}"}}"#),
                    created_at: format!("2026-12-12T00:00:0{seq}Z"),
                })
                .unwrap();
        }

        let deleted = store
            .delete_messages_by_ids(
                "dm:bot_grok",
                &[
                    "m1".to_string(),
                    "m3".to_string(),
                    "other1".to_string(),
                    "nonexistent".to_string(),
                ],
                &[],
            )
            .unwrap();
        assert_eq!(deleted, 2);

        let remaining_grok = store.list_messages("dm:bot_grok", 50).unwrap();
        assert_eq!(remaining_grok.len(), 1);
        assert_eq!(remaining_grok[0].id, "m2");

        let remaining_codex = store.list_messages("dm:bot_codex", 50).unwrap();
        assert_eq!(remaining_codex.len(), 1);
        assert_eq!(remaining_codex[0].id, "other1");
    }

    #[test]
    fn open_recovers_partially_migrated_v010_database() {
        let unique = format!(
            "moonstone_migration_test_{}_{}.db",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        );
        let db_path = std::env::temp_dir().join("moonstone_tests").join(unique);
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }

        // Simulate v0.1.0 database state where migration aborted right before idx_messages_chat_time
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "
                PRAGMA journal_mode = WAL;
                CREATE TABLE IF NOT EXISTS kv_state (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS messages (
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
                CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_bot_seq
                    ON messages (bot_id, seq_id)
                    WHERE bot_id <> '' AND seq_id > 0;
                ",
            )
            .unwrap();
        }

        let store = LocalStore::open(&db_path).expect("recover partially migrated database");
        store.set_cursor("bot_antigravity", 12).unwrap();
        assert_eq!(store.get_cursor("bot_antigravity").unwrap(), 12);
    }

    #[test]
    fn latest_window_and_backward_cursor_preserve_501_and_10000_messages_without_truncating_db() {
        let store = LocalStore::open(Path::new(":memory:")).expect("open in-memory LocalStore");
        let chat = "req:grp_default:proj_m1:req_10k";

        // Insert 10,000 messages inside a single SQLite setup block for speed, then verify 501 & 10,000 windows
        {
            let mut conn = store.conn.lock().unwrap();
            let tx = conn.transaction().unwrap();
            {
                let mut stmt = tx
                    .prepare(
                        "INSERT INTO messages (id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at)
                         VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8)",
                    )
                    .unwrap();
                for i in 1..=10_000usize {
                    let id = format!("msg_{i:05}");
                    let sender_type = if i % 2 == 1 { "user" } else { "bot" };
                    let sender_name = if i % 2 == 1 { "You" } else { "AlphaBot" };
                    let bot_id = if i % 2 == 1 { "" } else { "bot_alpha" };
                    let text = format!("Synthetic message #{i}");
                    let ts = chrono::DateTime::from_timestamp(1_796_000_000 + i as i64, 0)
                        .unwrap()
                        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
                    let pinned = i == 1 || i == 5000;
                    let payload = format!(
                        r#"{{"id":"{id}","chatId":"{chat}","senderType":"{sender_type}","senderName":"{sender_name}","text":"{text}","pinned":{pinned},"createdAt":"{ts}"}}"#
                    );
                    stmt.execute(params![id, chat, bot_id, sender_type, sender_name, text, payload, ts])
                        .unwrap();
                }
            }
            tx.commit().unwrap();
        }

        // Latest 500 window must expose #9501..#10000 in ascending order (never #1..#500!)
        let latest = store.query_messages_page(chat, "latest", 500, None, None).unwrap();
        assert_eq!(latest.messages.len(), 500);
        assert_eq!(latest.messages.first().unwrap().id, "msg_09501");
        assert_eq!(latest.messages.last().unwrap().id, "msg_10000");
        assert!(latest.has_more_before);
        assert!(!latest.has_more_after);

        // Legacy list_messages(500) also returns the latest 500 in ascending order
        let legacy_latest = store.list_messages(chat, 500).unwrap();
        assert_eq!(legacy_latest.first().unwrap().id, "msg_09501");
        assert_eq!(legacy_latest.last().unwrap().id, "msg_10000");

        // Backward pagination from #9501 all the way back to #1 recovers all 10,000 rows without dupes or gaps
        let mut cursor = latest.oldest_cursor.clone();
        let mut collected_backward: Vec<String> = latest.messages.iter().map(|m| m.id.clone()).collect();
        let mut has_more = latest.has_more_before;
        while has_more {
            let page = store
                .query_messages_page(chat, "before", 500, cursor.as_ref(), None)
                .unwrap();
            assert!(!page.messages.is_empty());
            let mut batch_ids: Vec<String> = page.messages.iter().map(|m| m.id.clone()).collect();
            batch_ids.extend(collected_backward);
            collected_backward = batch_ids;
            cursor = page.oldest_cursor;
            has_more = page.has_more_before;
        }
        assert_eq!(collected_backward.len(), 10_000);
        assert_eq!(collected_backward.first().unwrap(), "msg_00001");
        assert_eq!(collected_backward.last().unwrap(), "msg_10000");

        // Complete forward batch read with fixed upper_bound ignores concurrent #10001 inserted mid-read
        let bound = latest.newest_cursor.clone().unwrap();
        store
            .upsert_message(&StoredMessage {
                id: "msg_10001".into(),
                chat_id: chat.into(),
                bot_id: String::new(),
                seq_id: 0,
                sender_type: "user".into(),
                sender_name: "You".into(),
                text: "Concurrent post-snapshot message".into(),
                payload_json: r#"{"id":"msg_10001"}"#.into(),
                created_at: chrono::DateTime::from_timestamp(1_796_010_001, 0)
                    .unwrap()
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            })
            .unwrap();

        let mut forward_ids = Vec::new();
        let first_batch = store
            .query_messages_page(chat, "earliest", 2000, None, Some(&bound))
            .unwrap();
        forward_ids.extend(first_batch.messages.iter().map(|m| m.id.clone()));
        let mut after_cursor = first_batch.newest_cursor;
        let mut more_after = first_batch.has_more_after;
        while more_after {
            let next_batch = store
                .query_messages_page(chat, "after", 2000, after_cursor.as_ref(), Some(&bound))
                .unwrap();
            forward_ids.extend(next_batch.messages.iter().map(|m| m.id.clone()));
            after_cursor = next_batch.newest_cursor;
            more_after = next_batch.has_more_after;
        }
        assert_eq!(forward_ids.len(), 10_000);
        assert_eq!(forward_ids, collected_backward);
    }

    #[test]
    fn same_timestamp_cross_page_order_is_stable_regardless_of_insertion_rowid() {
        let store = LocalStore::open(Path::new(":memory:")).expect("open in-memory LocalStore");
        let chat = "req:grp_default:proj_m1:req_r25";
        let shared_ts = "2026-12-20T08:00:00.000Z";

        // Insert 25 identical-timestamp rows in non-monotonic stride-7 permutation
        let mut order = Vec::new();
        let mut pos = 0usize;
        let mut used = std::collections::HashSet::new();
        while order.len() < 25 {
            while used.contains(&pos) {
                pos = (pos + 1) % 25;
            }
            used.insert(pos);
            order.push(pos + 1);
            pos = (pos + 7) % 25;
        }

        for idx in order {
            let id = format!("same_ts_{idx:03}");
            store
                .upsert_message(&StoredMessage {
                    id: id.clone(),
                    chat_id: chat.into(),
                    bot_id: String::new(),
                    seq_id: 0,
                    sender_type: "user".into(),
                    sender_name: "You".into(),
                    text: format!("Row {idx}"),
                    payload_json: format!(r#"{{"id":"{id}"}}"#),
                    created_at: shared_ts.into(),
                })
                .unwrap();
        }

        let expected: Vec<String> = (1..=25).map(|i| format!("same_ts_{i:03}")).collect();

        // Page backward 7 at a time
        let mut back_pages = Vec::new();
        let head = store.query_messages_page(chat, "latest", 7, None, None).unwrap();
        back_pages.push(head.messages.iter().map(|m| m.id.clone()).collect::<Vec<_>>());
        let mut cur = head.oldest_cursor;
        let mut more = head.has_more_before;
        while more {
            let p = store.query_messages_page(chat, "before", 7, cur.as_ref(), None).unwrap();
            back_pages.push(p.messages.iter().map(|m| m.id.clone()).collect::<Vec<_>>());
            cur = p.oldest_cursor;
            more = p.has_more_before;
        }
        back_pages.reverse();
        let stitched_back: Vec<String> = back_pages.into_iter().flatten().collect();
        assert_eq!(stitched_back, expected);

        // Page forward 7 at a time
        let mut stitched_fwd = Vec::new();
        let start = store.query_messages_page(chat, "earliest", 7, None, None).unwrap();
        stitched_fwd.extend(start.messages.iter().map(|m| m.id.clone()));
        let mut fcur = start.newest_cursor;
        let mut fmore = start.has_more_after;
        while fmore {
            let p = store.query_messages_page(chat, "after", 7, fcur.as_ref(), None).unwrap();
            stitched_fwd.extend(p.messages.iter().map(|m| m.id.clone()));
            fcur = p.newest_cursor;
            fmore = p.has_more_after;
        }
        assert_eq!(stitched_fwd, expected);
    }

    #[test]
    fn locate_message_window_and_outline_handle_missing_targets_and_corrupt_payload_gracefully() {
        let store = LocalStore::open(Path::new(":memory:")).expect("open in-memory LocalStore");
        let chat = "req:grp_default:proj_m1:req_locate";

        for i in 1..=20usize {
            let id = format!("m_{i:02}");
            let ts = format!("2026-12-21T00:00:{i:02}.000Z");
            let (sender_type, payload) = if i == 5 {
                (
                    "system",
                    serde_json::json!({
                        "id": id,
                        "kind": "context_divider",
                        "summary": "## Report #5\nKey summary",
                        "useAsContextAnchor": true
                    })
                    .to_string(),
                )
            } else if i == 10 {
                // Corrupt payload_json on a user message
                ("user", format!(r#"{{"id":"{id}","corrupt_json":"#))
            } else if i == 14 {
                // Pinned bot reply
                ("bot", format!(r#"{{"id":"{id}","pinned":true}}"#))
            } else if i % 2 == 1 {
                ("user", format!(r#"{{"id":"{id}"}}"#))
            } else {
                ("bot", format!(r#"{{"id":"{id}"}}"#))
            };
            store
                .upsert_message(&StoredMessage {
                    id,
                    chat_id: chat.into(),
                    bot_id: if sender_type == "bot" { "bot_a".into() } else { String::new() },
                    seq_id: 0,
                    sender_type: sender_type.into(),
                    sender_name: sender_type.into(),
                    text: format!("Text {i}"),
                    payload_json: payload,
                    created_at: ts,
                })
                .unwrap();
        }

        let located = store.locate_message_window(chat, "m_10", 3, 3).unwrap();
        assert!(located.found);
        let ids: Vec<String> = located.page.messages.iter().map(|m| m.id.clone()).collect();
        assert_eq!(ids, vec!["m_07", "m_08", "m_09", "m_10", "m_11", "m_12", "m_13"]);
        assert!(located.page.has_more_before);
        assert!(located.page.has_more_after);

        let missing = store.locate_message_window(chat, "m_99", 3, 3).unwrap();
        assert!(!missing.found);
        assert!(missing.page.messages.is_empty());

        let outline = store.list_chat_outline(chat).unwrap();
        let outline_ids: Vec<&str> = outline.iter().map(|n| n.id.as_str()).collect();
        assert!(outline_ids.contains(&"m_01"));
        assert!(outline_ids.contains(&"m_05")); // report divider
        assert!(outline_ids.contains(&"m_10")); // user row even with corrupt payload_json
        assert!(outline_ids.contains(&"m_14")); // pinned bot reply
        assert!(!outline_ids.contains(&"m_02")); // unpinned ordinary bot reply excluded from outline
    }

    #[test]
    fn export_snapshot_isolates_concurrent_inserts_updates_and_deletes_on_wal_disk_db() {
        let unique = format!(
            "moonstone_wal_snap_{}_{}.db",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        );
        let db_path = std::env::temp_dir().join("moonstone_tests").join(unique);
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }

        let store = LocalStore::open(&db_path).expect("open disk WAL LocalStore");
        let chat_main = "req:grp_default:proj_r24:req_2001";
        let chat_empty = "req:grp_default:proj_r24:req_empty";

        {
            let mut conn = store.conn.lock().unwrap();
            let tx = conn.transaction().unwrap();
            {
                let mut stmt = tx
                    .prepare(
                        "INSERT INTO messages (id, chat_id, bot_id, seq_id, sender_type, sender_name, text, payload_json, created_at)
                         VALUES (?1, ?2, '', 0, 'user', 'You', ?3, ?4, ?5)",
                    )
                    .unwrap();
                for i in 1..=2001usize {
                    let id = format!("msg_{i:05}");
                    let text = format!("Original snapshot body #{i}");
                    let ts = chrono::DateTime::from_timestamp(1_797_000_000 + i as i64, 0)
                        .unwrap()
                        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
                    let payload = serde_json::json!({
                        "id": id,
                        "chatId": chat_main,
                        "senderType": "user",
                        "senderName": "You",
                        "text": text,
                        "createdAt": ts
                    })
                    .to_string();
                    stmt.execute(params![id, chat_main, text, payload, ts]).unwrap();
                }
            }
            tx.commit().unwrap();
        }

        // Capture WAL export snapshot covering both 2,001-message topic and empty topic
        let manifest = store
            .begin_export_snapshot(&[chat_main.to_string(), chat_empty.to_string()])
            .unwrap();
        assert_eq!(manifest.topics.len(), 2);
        assert_eq!(manifest.topics[0].expected_count, 2001);
        assert_eq!(manifest.topics[0].expected_ids.len(), 2001);
        assert_eq!(manifest.topics[1].expected_count, 0);
        assert!(manifest.topics[1].expected_ids.is_empty());

        // Read batch 1 (500 rows)
        let batch1 = store
            .read_export_snapshot_page(&manifest.snapshot_id, chat_main, None, 500)
            .unwrap();
        assert_eq!(batch1.messages.len(), 500);
        assert!(batch1.has_more_after);

        // Concurrent mutations mid-export on main connection:
        // 1) Update #600 (in upcoming batch 2)
        // 2) Delete #1200 (in upcoming batch 3)
        // 3) Insert #2002 and insert into previously empty topic
        store
            .upsert_message(&StoredMessage {
                id: "msg_00600".into(),
                chat_id: chat_main.into(),
                bot_id: String::new(),
                seq_id: 0,
                sender_type: "user".into(),
                sender_name: "You".into(),
                text: "MUTATED AFTER SNAPSHOT".into(),
                payload_json: r#"{"id":"msg_00600","text":"MUTATED AFTER SNAPSHOT"}"#.into(),
                created_at: chrono::DateTime::from_timestamp(1_797_000_600, 0)
                    .unwrap()
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            })
            .unwrap();
        store
            .delete_messages_by_ids(chat_main, &["msg_01200".into()], &[])
            .unwrap();
        store
            .upsert_message(&StoredMessage {
                id: "msg_02002".into(),
                chat_id: chat_main.into(),
                bot_id: String::new(),
                seq_id: 0,
                sender_type: "user".into(),
                sender_name: "You".into(),
                text: "NEW AFTER SNAPSHOT".into(),
                payload_json: r#"{"id":"msg_02002"}"#.into(),
                created_at: chrono::DateTime::from_timestamp(1_797_002_002, 0)
                    .unwrap()
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            })
            .unwrap();
        store
            .upsert_message(&StoredMessage {
                id: "empty_late_1".into(),
                chat_id: chat_empty.into(),
                bot_id: String::new(),
                seq_id: 0,
                sender_type: "user".into(),
                sender_name: "You".into(),
                text: "LATE EMPTY CHAT ROW".into(),
                payload_json: r#"{"id":"empty_late_1"}"#.into(),
                created_at: "2026-12-25T00:00:00.000Z".into(),
            })
            .unwrap();

        // Finish reading remaining snapshot batches: must match t0 manifest 100%
        let mut collected = batch1.messages;
        let mut cur = batch1.newest_cursor;
        let mut more = batch1.has_more_after;
        while more {
            let next = store
                .read_export_snapshot_page(&manifest.snapshot_id, chat_main, cur.as_ref(), 500)
                .unwrap();
            collected.extend(next.messages);
            cur = next.newest_cursor;
            more = next.has_more_after;
        }
        assert_eq!(collected.len(), 2001);
        assert_eq!(
            collected.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
            manifest.topics[0].expected_ids
        );
        let row600 = collected.iter().find(|m| m.id == "msg_00600").unwrap();
        assert_eq!(row600.text, "Original snapshot body #600");
        assert!(collected.iter().any(|m| m.id == "msg_01200"));

        let empty_snap = store
            .read_export_snapshot_page(&manifest.snapshot_id, chat_empty, None, 500)
            .unwrap();
        assert!(empty_snap.messages.is_empty());

        assert!(store.close_export_snapshot(&manifest.snapshot_id).unwrap());
        drop(store);
        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(db_path.with_extension("db-wal"));
        let _ = std::fs::remove_file(db_path.with_extension("db-shm"));
    }
}
