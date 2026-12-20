// Native commands, progress events and the tray share the workbench language.
static UI_ENGLISH: AtomicBool = AtomicBool::new(false);

macro_rules! native_text {
    ($en:literal, $zh:literal) => {{
        if crate::UI_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { $en } else { $zh }
    }};
}

macro_rules! native_format {
    ($en:literal, $zh:literal $($args:tt)*) => {{
        if crate::UI_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) {
            format!($en $($args)*)
        } else {
            format!($zh $($args)*)
        }
    }};
}

mod api_chat;
mod discovery;
mod extensions;
mod mcp_client;
mod mcp_toml;
mod migration;
mod project_files;
mod secrets;
mod single_instance;
mod storage;
mod sync;
mod updater;
mod usage_ledger;

use chrono::Utc;
use discovery::{DiscoveredAiProject, DiscoveredLocalBot};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use storage::{LocalStore, SearchHit, StoredMessage};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use updater::AppUpdateCheckInfo;

static NEXT_LOCK_LEASE_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProjectWriteLock {
    pub project_id: String,
    pub requirement_id: String,
    pub requirement_title: String,
    pub acquired_at: String,
    #[serde(default)]
    pub lease_id: String,
}

#[derive(Debug, Clone)]
struct ProjectLockEntry {
    lock: ProjectWriteLock,
    leases: BTreeSet<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LockAcquireResult {
    pub acquired: bool,
    pub holder: Option<ProjectWriteLock>,
}

pub(crate) struct AppState {
    store: LocalStore,
    locks: Mutex<HashMap<String, ProjectLockEntry>>,
    cache_dir: PathBuf,
    pub(crate) data_dir: PathBuf,
    close_to_tray: AtomicBool,
    active_global_shortcut: Mutex<Option<String>>,
    _single_instance: single_instance::SingleInstanceGuard,
}

fn normalize_shortcut_input(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if trimmed.len() > 80 || trimmed.chars().any(|c| c.is_control()) {
        return Err(native_text!("Invalid global shortcut", "全局快捷键格式无效").into());
    }
    Ok(Some(trimmed.to_owned()))
}

#[cfg(desktop)]
fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[cfg(desktop)]
fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let focused = win.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = win.hide();
        } else {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

#[cfg(desktop)]
fn setup_system_tray(app: &AppHandle) {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let Ok(show_item) = MenuItem::with_id(app, "tray_show", native_text!("Show Moonstone", "显示 Moonstone"), true, None::<&str>)
    else {
        return;
    };
    let Ok(quit_item) = MenuItem::with_id(app, "tray_quit", native_text!("Quit", "退出应用"), true, None::<&str>)
    else {
        return;
    };
    let Ok(menu) = Menu::with_items(app, &[&show_item, &quit_item]) else {
        return;
    };
    app.manage(TrayLabels(show_item, quit_item));
    let mut tray_builder = TrayIconBuilder::with_id("moonstone-tray")
        .menu(&menu)
        .tooltip("Moonstone")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray_show" => show_main_window(app),
            "tray_quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        tray_builder = tray_builder.icon(icon);
    }
    if let Err(err) = tray_builder.build(app) {
        eprintln!("moonstone tray init warning: {err}");
    }
}

#[cfg(desktop)]
struct TrayLabels(tauri::menu::MenuItem<tauri::Wry>, tauri::menu::MenuItem<tauri::Wry>);

#[tauri::command]
fn set_ui_language(app: AppHandle, english: bool) -> Result<(), String> {
    UI_ENGLISH.store(english, Ordering::Relaxed);
    #[cfg(desktop)]
    if let Some(labels) = app.try_state::<TrayLabels>() {
        labels.0.set_text(native_text!("Show Moonstone", "显示 Moonstone")).map_err(|e| e.to_string())?;
        labels.1.set_text(native_text!("Quit", "退出应用")).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn set_close_to_tray(state: State<AppState>, enabled: bool) -> Result<(), String> {
    state.close_to_tray.store(enabled, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
fn set_global_shortcut(
    app: AppHandle,
    state: State<AppState>,
    shortcut: Option<String>,
) -> Result<Option<String>, String> {
    let normalized = normalize_shortcut_input(shortcut.as_deref())?;
    #[cfg(desktop)]
    {
        use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
        let mut active_guard = state
            .active_global_shortcut
            .lock()
            .map_err(|_| native_text!("Shortcut state lock failed", "快捷键状态锁异常").to_string())?;
        if let Some(prev) = active_guard.take() {
            if let Ok(prev_parsed) = prev.parse::<Shortcut>() {
                let _ = app.global_shortcut().unregister(prev_parsed);
            }
        }
        if let Some(ref clean) = normalized {
            let parsed: Shortcut = clean
                .parse()
                .map_err(|e| native_format!("Invalid shortcut (example Ctrl+Shift+M): {e}", "快捷键格式无效（示例：Ctrl+Shift+M）：{e}"))?;
            app.global_shortcut()
                .register(parsed)
                .map_err(|e| native_format!("Global shortcut registration failed. It may already be in use: {e}", "全局快捷键注册失败（可能已被其他应用占用）：{e}"))?;
            *active_guard = Some(clean.clone());
        }
    }
    #[cfg(not(desktop))]
    let _ = (&app, &state);
    Ok(normalized)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowZoomMetrics {
    pub maximized: bool,
    pub logical_width: f64,
}

#[tauri::command]
fn get_window_zoom_metrics(window: tauri::WebviewWindow) -> Result<WindowZoomMetrics, String> {
    let maximized = window.is_maximized().unwrap_or(false);
    let logical_width = window
        .inner_size()
        .ok()
        .zip(window.scale_factor().ok())
        .map(|(size, sf)| {
            if sf > 0.0 {
                size.width as f64 / sf
            } else {
                size.width as f64
            }
        })
        .unwrap_or(1280.0);
    Ok(WindowZoomMetrics {
        maximized,
        logical_width,
    })
}

#[tauri::command]
fn set_webview_zoom(window: tauri::WebviewWindow, scale: f64) -> Result<f64, String> {
    let clamped = if scale.is_finite() {
        scale.clamp(0.85, 1.50)
    } else {
        1.0
    };
    window
        .set_zoom(clamped)
        .map_err(|e| native_format!("Could not set zoom: {e}", "设置界面缩放失败: {e}"))?;
    Ok(clamped)
}

#[tauri::command]
fn set_window_title(window: tauri::WebviewWindow, title: String) -> Result<(), String> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    window
        .set_title(trimmed)
        .map_err(|e| native_format!("Could not set window title: {e}", "设置窗口标题失败: {e}"))
}

#[tauri::command]
fn load_workbench_state(state: State<AppState>) -> Result<Option<String>, String> {
    state.store.get_kv("workbench_v1")
}

#[tauri::command]
fn save_workbench_state(state: State<AppState>, payload_json: String) -> Result<(), String> {
    state.store.set_kv("workbench_v1", &payload_json)
}

#[tauri::command]
fn pending_sync_ops(state: State<AppState>) -> Result<Vec<String>, String> {
    state.store.pending_sync_ops()
}

#[tauri::command]
fn ack_sync_ops(state: State<AppState>, ids: Vec<String>) -> Result<(), String> {
    state.store.ack_sync_ops(&ids)
}

#[tauri::command]
fn upsert_message(
    state: State<AppState>,
    message: StoredMessage,
    ops: Option<Vec<serde_json::Value>>,
) -> Result<bool, String> {
    state.store.upsert_with_ops(&message, ops.as_deref().unwrap_or_default())
}

#[tauri::command]
fn sync_message_payloads(state: State<AppState>, ids: Vec<String>) -> Result<Vec<String>, String> {
    state.store.sync_message_payloads(&ids)
}

#[tauri::command]
fn list_messages(
    state: State<AppState>,
    chat_id: String,
    limit: Option<i64>,
) -> Result<Vec<StoredMessage>, String> {
    state.store.list_messages(&chat_id, limit.unwrap_or(500))
}

#[tauri::command]
fn search_messages(
    state: State<AppState>,
    query: String,
    chat_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<SearchHit>, String> {
    state
        .store
        .search_messages(&query, chat_id.as_deref(), limit.unwrap_or(50))
}

#[tauri::command]
fn get_bot_cursor(state: State<AppState>, bot_id: String) -> Result<i64, String> {
    state.store.get_cursor(&bot_id)
}

#[tauri::command]
fn set_bot_cursor(state: State<AppState>, bot_id: String, last_seq_id: i64) -> Result<(), String> {
    state.store.set_cursor(&bot_id, last_seq_id)
}

fn acquire_lock_in_registry(
    locks: &mut HashMap<String, ProjectLockEntry>,
    project_id: String,
    requirement_id: String,
    requirement_title: String,
    force: bool,
) -> LockAcquireResult {
    if let Some(existing) = locks.get(&project_id) {
        if existing.lock.requirement_id != requirement_id && !force {
            return LockAcquireResult {
                acquired: false,
                holder: Some(existing.lock.clone()),
            };
        }
    }
    let lease_id = format!(
        "lease_{}",
        NEXT_LOCK_LEASE_SEQ.fetch_add(1, Ordering::Relaxed)
    );
    if let Some(existing) = locks.get_mut(&project_id) {
        if existing.lock.requirement_id == requirement_id {
            existing.leases.insert(lease_id.clone());
            existing.lock.requirement_title = requirement_title;
            existing.lock.lease_id = lease_id;
            return LockAcquireResult {
                acquired: true,
                holder: Some(existing.lock.clone()),
            };
        }
    }
    let mut leases = BTreeSet::new();
    leases.insert(lease_id.clone());
    let lock = ProjectWriteLock {
        project_id: project_id.clone(),
        requirement_id,
        requirement_title,
        acquired_at: Utc::now().to_rfc3339(),
        lease_id,
    };
    locks.insert(
        project_id,
        ProjectLockEntry {
            lock: lock.clone(),
            leases,
        },
    );
    LockAcquireResult {
        acquired: true,
        holder: Some(lock),
    }
}

fn release_lock_in_registry(
    locks: &mut HashMap<String, ProjectLockEntry>,
    project_id: &str,
    requirement_id: &str,
    lease_id: Option<&str>,
) {
    if requirement_id == "*" {
        locks.remove(project_id);
        return;
    }
    let Some(existing) = locks.get_mut(project_id) else {
        return;
    };
    if existing.lock.requirement_id != requirement_id {
        return;
    }
    if let Some(lid) = lease_id.map(str::trim).filter(|s| !s.is_empty()) {
        existing.leases.remove(lid);
        if existing.leases.is_empty() {
            locks.remove(project_id);
        } else if existing.lock.lease_id == lid {
            if let Some(remaining) = existing.leases.iter().next_back() {
                existing.lock.lease_id = remaining.clone();
            }
        }
    } else {
        locks.remove(project_id);
    }
}

#[tauri::command]
fn acquire_project_write_lock(
    state: State<AppState>,
    project_id: String,
    requirement_id: String,
    requirement_title: String,
    force: Option<bool>,
) -> Result<LockAcquireResult, String> {
    let mut locks = state
        .locks
        .lock()
        .map_err(|_| "lock registry poisoned".to_string())?;
    Ok(acquire_lock_in_registry(
        &mut locks,
        project_id,
        requirement_id,
        requirement_title,
        force.unwrap_or(false),
    ))
}

#[tauri::command]
fn release_project_write_lock(
    state: State<AppState>,
    project_id: String,
    requirement_id: String,
    lease_id: Option<String>,
) -> Result<(), String> {
    let mut locks = state
        .locks
        .lock()
        .map_err(|_| "lock registry poisoned".to_string())?;
    release_lock_in_registry(&mut locks, &project_id, &requirement_id, lease_id.as_deref());
    Ok(())
}

#[tauri::command]
fn get_project_write_locks(state: State<AppState>) -> Result<Vec<ProjectWriteLock>, String> {
    let locks = state
        .locks
        .lock()
        .map_err(|_| "lock registry poisoned".to_string())?;
    Ok(locks.values().map(|entry| entry.lock.clone()).collect())
}

#[tauri::command]
fn open_project_file(app: AppHandle, work_dir: String, rel_path: String) -> Result<(), String> {
    let root = PathBuf::from(work_dir.trim())
        .canonicalize()
        .map_err(|e| format!("invalid project work_dir: {e}"))?;
    let rel = Path::new(rel_path.trim());
    if rel.is_absolute() {
        return Err("rel_path must be relative to project work_dir".to_string());
    }
    let target = root
        .join(rel)
        .canonicalize()
        .map_err(|e| format!("file not found: {e}"))?;
    if !target.starts_with(&root) {
        return Err("target path escapes bound project work_dir".to_string());
    }
    let target_str = target.to_string_lossy().to_string();
    app.opener()
        .open_path(target_str, None::<&str>)
        .map_err(|e| format!("open file failed: {e}"))
}

#[tauri::command]
fn save_and_open_attachment(
    app: AppHandle,
    state: State<AppState>,
    attachment_id: String,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let safe_id: String = attachment_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    if safe_id.is_empty() {
        return Err("invalid attachment_id".to_string());
    }
    let safe_name = Path::new(&file_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("attachment.bin");
    let dir = state.cache_dir.join("attachments").join(&safe_id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("create attachment cache dir: {e}"))?;
    let path = dir.join(safe_name);
    std::fs::write(&path, bytes).map_err(|e| format!("write attachment: {e}"))?;
    let path_str = path.to_string_lossy().to_string();
    app.opener()
        .open_path(path_str.clone(), None::<&str>)
        .map_err(|e| format!("open attachment failed: {e}"))?;
    Ok(path_str)
}

const MAX_IMPORT_JSON_BYTES: u64 = 32 * 1024 * 1024;

#[tauri::command]
fn read_json_file(file_path: String) -> Result<String, String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("file_path must not be empty".to_string());
    }
    let target = PathBuf::from(trimmed);
    let is_json = target
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("json"))
        .unwrap_or(false);
    if !is_json {
        return Err(native_text!("Only .json imports are supported", "仅支持导入 .json 格式文件").to_string());
    }
    let meta = std::fs::metadata(&target).map_err(|e| native_format!("Could not read import file metadata: {e}", "读取导入文件信息失败: {e}"))?;
    if !meta.is_file() {
        return Err(native_text!("Invalid import file", "导入目标不是有效文件").to_string());
    }
    if meta.len() > MAX_IMPORT_JSON_BYTES {
        return Err(native_text!("JSON import exceeds 32 MB", "导入 JSON 文件超过 32MB 上限").to_string());
    }
    let raw = std::fs::read_to_string(&target).map_err(|e| native_format!("Could not read JSON import: {e}", "读取 JSON 导入文件失败: {e}"))?;
    Ok(raw.strip_prefix('\u{feff}').unwrap_or(&raw).to_owned())
}

#[tauri::command]
fn export_json_file(file_path: String, json_content: String) -> Result<String, String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("file_path must not be empty".to_string());
    }
    let mut target = PathBuf::from(trimmed);
    let is_json = target
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("json"))
        .unwrap_or(false);
    if !is_json {
        target.set_extension("json");
    }
    if let Some(parent) = target.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent).map_err(|e| format!("create export directory: {e}"))?;
    }
    std::fs::write(&target, json_content.as_bytes())
        .map_err(|e| format!("write json export: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
fn export_markdown_file(file_path: String, markdown_content: String) -> Result<String, String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("file_path must not be empty".to_string());
    }
    let mut target = PathBuf::from(trimmed);
    let is_md = target
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"))
        .unwrap_or(false);
    if !is_md {
        target.set_extension("md");
    }
    if let Some(parent) = target.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent).map_err(|e| format!("create export directory: {e}"))?;
    }
    std::fs::write(&target, markdown_content.as_bytes())
        .map_err(|e| format!("write markdown export: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
fn discover_local_bots() -> Result<Vec<DiscoveredLocalBot>, String> {
    let manifest_path = discovery::default_manifest_path();
    discovery::discover_bots_from_manifest(&manifest_path)
}

#[tauri::command]
fn start_local_bot(exe_path: String, work_dir: String) -> Result<(), String> {
    let manifest_path = discovery::default_manifest_path();
    discovery::start_bot_with_manifest(&manifest_path, &exe_path, &work_dir)
}

#[tauri::command]
fn set_local_bot_autostart(
    exe_path: String,
    work_dir: String,
    enable: bool,
) -> Result<bool, String> {
    let manifest_path = discovery::default_manifest_path();
    discovery::set_bot_autostart_with_manifest(&manifest_path, &exe_path, &work_dir, enable)
}

#[tauri::command]
fn read_local_bot_log(log_path: String, tail_bytes: Option<usize>) -> Result<String, String> {
    let manifest_path = discovery::default_manifest_path();
    discovery::read_bot_log_with_manifest(&manifest_path, &log_path, tail_bytes)
}

#[tauri::command]
fn delete_chat_messages(state: State<AppState>, chat_id: String) -> Result<usize, String> {
    state.store.delete_messages_by_chat(&chat_id)
}

#[tauri::command]
fn delete_messages_by_ids(
    state: State<AppState>,
    chat_id: String,
    message_ids: Vec<String>,
    ops: Option<Vec<serde_json::Value>>,
) -> Result<usize, String> {
    state.store.delete_messages_by_ids(&chat_id, &message_ids, ops.as_deref().unwrap_or_default())
}

#[tauri::command]
fn discover_local_ai_projects(
    extra_scan_dir: Option<String>,
) -> Result<Vec<DiscoveredAiProject>, String> {
    discovery::discover_local_ai_projects(extra_scan_dir.as_deref())
}

#[tauri::command]
fn get_app_version() -> String {
    updater::current_app_version()
}

#[tauri::command]
fn save_api_secret(
    state: State<AppState>,
    secret_id: String,
    secret: String,
) -> Result<(), String> {
    secrets::save_secret(&state.data_dir, &secret_id, &secret)
}

#[tauri::command]
fn has_api_secret(state: State<AppState>, secret_id: String) -> Result<bool, String> {
    secrets::has_secret(&state.data_dir, &secret_id)
}

#[tauri::command]
fn delete_api_secret(state: State<AppState>, secret_id: String) -> Result<(), String> {
    secrets::delete_secret(&state.data_dir, &secret_id)
}

#[tauri::command]
fn load_local_bot_token(state: State<AppState>, secret_id: String) -> Result<String, String> {
    secrets::load_local_bot_token(&state.data_dir, &secret_id)
}

#[tauri::command]
async fn check_app_update() -> Result<AppUpdateCheckInfo, String> {
    tauri::async_runtime::spawn_blocking(updater::check_latest_update_sync)
        .await
        .map_err(|e| native_format!("Update check task failed: {e}", "检查更新任务异常: {e}"))?
}

#[tauri::command]
async fn download_and_install_app_update(
    app: AppHandle,
    state: State<'_, AppState>,
    download_url: String,
    asset_name: String,
    expected_size: Option<u64>,
    expected_sha256: Option<String>,
) -> Result<(), String> {
    let cache_dir = state.cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        updater::download_verify_and_install_sync(
            app,
            cache_dir,
            download_url,
            asset_name,
            expected_size,
            expected_sha256,
        )
    })
    .await
    .map_err(|e| native_format!("Update task failed: {e}", "执行更新任务异常: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init());
    #[cfg(desktop)]
    {
        use tauri_plugin_global_shortcut::{Builder as ShortcutBuilder, ShortcutState};
        builder = builder.plugin(
            ShortcutBuilder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_main_window(app);
                    }
                })
                .build(),
        );
    }
    builder
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. } => {
                let _ = window.emit("window-metrics-changed", ());
            }
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "main" {
                    if let Some(st) = window.try_state::<AppState>() {
                        if st.close_to_tray.load(Ordering::Relaxed) {
                            api.prevent_close();
                            let _ = window.hide();
                        }
                    }
                }
            }
            _ => {}
        })
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("resolve app_data_dir: {e}"))?;
            let wakeup_handle = app.handle().clone();
            let single_instance_guard = match single_instance::acquire_or_notify(&data_dir, move || {
                #[cfg(desktop)]
                show_main_window(&wakeup_handle);
            }) {
                Ok(single_instance::SingleInstanceOutcome::Primary(guard)) => guard,
                Ok(single_instance::SingleInstanceOutcome::AlreadyRunning { notified_existing }) => {
                    if !notified_existing {
                        eprintln!("moonstone: another instance is already running (wakeup listener unreachable)");
                    }
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.hide();
                    }
                    std::process::exit(0);
                }
                Err(err) => {
                    eprintln!("moonstone single-instance lock error: {err}");
                    return Err(err.into());
                }
            };
            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| data_dir.join("cache"));
            let home_dir = std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .map(PathBuf::from);
            let migration_report =
                migration::migrate_from_legacy_mayflower_if_needed(&data_dir, home_dir.as_deref());
            if let Some(fatal_err) = migration_report.fatal_db_error {
                let msg = native_format!(
                    "Mayflower migration failed. New database creation stopped to protect chats and projects.\n\nReason: {fatal_err}\n\nClose Mayflower, verify disk write access and restart Moonstone to retry.", "旧版 Mayflower 数据库迁移失败，为保护您的历史聊天与项目数据，本次已中止创建新数据库。\n\n原因：{fatal_err}\n\n请先关闭正在运行的旧版 Mayflower 并确认磁盘可写后，重新启动 Moonstone 自动重试迁移。"
                );
                eprintln!("moonstone fatal migration block: {msg}");
                #[cfg(desktop)]
                {
                    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                    let _ = app
                        .dialog()
                        .message(msg.clone())
                        .title(native_text!("Moonstone migration failed", "Moonstone 数据迁移失败"))
                        .kind(MessageDialogKind::Error)
                        .blocking_show();
                }
                return Err(msg.into());
            }
            let db_path = data_dir.join("moonstone.db");
            let store = LocalStore::open(&db_path)?;
            if let Ok(Some(raw)) = store.get_kv("workbench_v1") {
                if let Ok(saved) = serde_json::from_str::<serde_json::Value>(&raw) {
                    UI_ENGLISH.store(saved["locale"] == "en", Ordering::Relaxed);
                }
            }
            #[cfg(desktop)]
            if migration_report.review_ledger || migration_report.review_extensions {
                use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                let mut notes = Vec::new();
                if migration_report.review_extensions {
                    notes.push(native_text!("Existing Moonstone extensions retained. Compare configuration and skills with Mayflower.", "已保留 Moonstone 中已有的扩展文件。请对照 Mayflower 核对配置和 Skills。"));
                }
                if migration_report.review_ledger {
                    notes.push(native_text!("Usage migration incomplete. Check both ledgers and disk space. Migration will retry on restart.", "使用量账本迁移未完成，历史统计可能不完整。请核对两份账本和磁盘空间，重启时将重试。"));
                }
                app.dialog().message(notes.join("\n")).title(native_text!("Moonstone migration", "Moonstone 迁移提示"))
                    .kind(MessageDialogKind::Warning).show(|_| {});
            }
            #[cfg(desktop)]
            if migration_report.review_legacy_history {
                use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                let _ = app.dialog()
                    .message(native_text!("Moonstone has settings or data but no chat history. Both databases were preserved. Back up both data folders before exporting history from Mayflower and importing it into Moonstone.", "Moonstone 已有设置或数据，但没有聊天记录。已保留两个数据库。若需恢复，请先备份两个应用的数据目录，再从 Mayflower 导出所需历史并导入 Moonstone。"))
                    .title(native_text!("Mayflower history found", "发现 Mayflower 历史消息"))
                    .kind(MessageDialogKind::Warning)
                    .blocking_show();
            }
            app.manage(AppState {
                store,
                locks: Mutex::new(HashMap::new()),
                cache_dir,
                data_dir,
                close_to_tray: AtomicBool::new(false),
                active_global_shortcut: Mutex::new(None),
                _single_instance: single_instance_guard,
            });
            #[cfg(desktop)]
            setup_system_tray(app.handle());
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.center();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            api_chat::check_api_profile,
            api_chat::list_api_models,
            api_chat::api_chat,
            api_chat::cancel_api_chat,
            save_api_secret,
            has_api_secret,
            delete_api_secret,
            load_local_bot_token,
            load_workbench_state,
            save_workbench_state,
            pending_sync_ops,
            ack_sync_ops,
            upsert_message,
            sync_message_payloads,
            list_messages,
            search_messages,
            get_bot_cursor,
            set_bot_cursor,
            acquire_project_write_lock,
            release_project_write_lock,
            get_project_write_locks,
            open_project_file,
            save_and_open_attachment,
            export_json_file,
            export_markdown_file,
            read_json_file,
            discover_local_bots,
            start_local_bot,
            set_local_bot_autostart,
            read_local_bot_log,
            delete_chat_messages,
            delete_messages_by_ids,
            discover_local_ai_projects,
            get_app_version,
            check_app_update,
            download_and_install_app_update,
            get_window_zoom_metrics,
            set_webview_zoom,
            set_window_title,
            set_ui_language,
            set_close_to_tray,
            set_global_shortcut,
            project_files::list_project_files,
            project_files::read_project_file,
            project_files::get_git_branch,
            project_files::get_git_context,
            extensions::get_extensions_config,
            extensions::save_extensions_config,
            extensions::detect_common_extension_paths,
            extensions::list_skills,
            extensions::read_skill,
            extensions::list_mcp_servers,
            extensions::probe_mcp_server,
            extensions::open_extension_path,
            usage_ledger::record_bot_usage,
            usage_ledger::get_usage_ledger_summary,
            api_chat::probe_local_model_services,
            sync::detect_cloud_sync_dirs,
            sync::get_local_device_info,
            sync::sync_write_device_state,
            sync::sync_append_device_ops,
            sync::sync_pull_remote_changes,
            sync::sync_store_attachment,
            sync::sync_read_attachment,
            sync::sync_match_local_repos,
            sync::sync_save_passphrase,
            sync::sync_has_passphrase,
            sync::sync_load_passphrase,
            sync::sync_delete_passphrase
        ])
        .run(tauri::generate_context!())
        .expect("error while running Moonstone desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_json_file_enforces_json_extension_and_writes_utf8() {
        let out_dir = std::env::temp_dir().join("moonstone_export_tests");
        let base_path = out_dir.join(format!("proj_export_{}", std::process::id()));
        let saved = export_json_file(
            base_path.to_string_lossy().to_string(),
            r#"{"schema":"moonstone.project_export.v2"}"#.to_string(),
        )
        .expect("export json");
        assert!(saved.ends_with(".json"));
        let read_back = std::fs::read_to_string(&saved).expect("read exported json");
        assert_eq!(read_back, r#"{"schema":"moonstone.project_export.v2"}"#);
    }

    #[test]
    fn read_json_file_strips_bom_and_rejects_non_json() {
        let out_dir = std::env::temp_dir().join("moonstone_export_tests");
        std::fs::create_dir_all(&out_dir).unwrap();
        let json_path = out_dir.join(format!("import_bom_{}.json", std::process::id()));
        let txt_path = out_dir.join(format!("import_bad_{}.txt", std::process::id()));
        std::fs::write(&json_path, "\u{feff}{\"schema\":\"moonstone.topic_export.v1\"}").unwrap();
        std::fs::write(&txt_path, "{}").unwrap();

        let content = read_json_file(json_path.to_string_lossy().into_owned()).expect("read json");
        assert_eq!(content, "{\"schema\":\"moonstone.topic_export.v1\"}");

        let err = read_json_file(txt_path.to_string_lossy().into_owned()).unwrap_err();
        assert!(err.contains(".json"));

        let _ = std::fs::remove_file(&json_path);
        let _ = std::fs::remove_file(&txt_path);
    }

    #[test]
    fn export_markdown_file_enforces_md_extension_and_writes_utf8() {
        let out_dir = std::env::temp_dir().join("moonstone_export_tests");
        let base_path = out_dir.join(format!("md_export_{}", std::process::id()));
        let saved = export_markdown_file(
            base_path.to_string_lossy().to_string(),
            "# 会议纪要\n\n- 结论\n".to_string(),
        )
        .expect("export md");
        assert!(saved.ends_with(".md"));
        let read_back = std::fs::read_to_string(&saved).expect("read md");
        assert_eq!(read_back, "# 会议纪要\n\n- 结论\n");
        let _ = std::fs::remove_file(&saved);
    }

    #[test]
    fn normalizes_shortcut_input_safely() {
        assert_eq!(normalize_shortcut_input(None).unwrap(), None);
        assert_eq!(normalize_shortcut_input(Some("   ")).unwrap(), None);
        assert_eq!(
            normalize_shortcut_input(Some("  Ctrl+Shift+M ")).unwrap(),
            Some("Ctrl+Shift+M".into())
        );
        assert!(normalize_shortcut_input(Some("Ctrl+\nM")).is_err());
    }

    #[test]
    fn write_lock_leases_isolate_reentrant_and_forced_takeover_releases() {
        let mut locks = HashMap::new();
        let first = acquire_lock_in_registry(
            &mut locks,
            "p1".into(),
            "req_a".into(),
            "Topic A".into(),
            false,
        );
        assert!(first.acquired);
        let lease_a1 = first.holder.unwrap().lease_id;
        assert!(!lease_a1.is_empty());

        // Re-entrant same-topic acquisition gets a distinct lease; releasing lease_a1 keeps lock alive
        let second = acquire_lock_in_registry(
            &mut locks,
            "p1".into(),
            "req_a".into(),
            "Topic A".into(),
            false,
        );
        assert!(second.acquired);
        let lease_a2 = second.holder.unwrap().lease_id;
        assert_ne!(lease_a1, lease_a2);

        release_lock_in_registry(&mut locks, "p1", "req_a", Some(&lease_a1));
        assert!(locks.contains_key("p1"));

        // Foreign topic blocked without force, succeeds with force and invalidates old leases
        let blocked = acquire_lock_in_registry(
            &mut locks,
            "p1".into(),
            "req_b".into(),
            "Topic B".into(),
            false,
        );
        assert!(!blocked.acquired);

        let forced = acquire_lock_in_registry(
            &mut locks,
            "p1".into(),
            "req_b".into(),
            "Topic B".into(),
            true,
        );
        assert!(forced.acquired);
        let lease_b = forced.holder.unwrap().lease_id;

        // Stale release from req_a cannot drop req_b's lock
        release_lock_in_registry(&mut locks, "p1", "req_a", Some(&lease_a2));
        assert_eq!(locks.get("p1").unwrap().lock.requirement_id, "req_b");

        release_lock_in_registry(&mut locks, "p1", "req_b", Some(&lease_b));
        assert!(!locks.contains_key("p1"));
    }
}
