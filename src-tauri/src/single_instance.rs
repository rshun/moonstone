use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const DEFAULT_LOCK_ID: &str = "dev.moonstone.workbench.single-instance";
const WAKEUP_FILE_NAME: &str = "instance.wakeup.json";
static NONCE_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Serialize, Deserialize)]
struct WakeupDescriptor {
    port: u16,
    nonce: String,
    pid: u32,
}

pub enum SingleInstanceOutcome {
    Primary(SingleInstanceGuard),
    AlreadyRunning { notified_existing: bool },
}

pub struct SingleInstanceGuard {
    _platform_lock: PlatformLock,
    wakeup_file: PathBuf,
    port: u16,
    shutdown: Arc<AtomicBool>,
}

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        if self.port != 0 {
            let addr = SocketAddr::from(([127, 0, 0, 1], self.port));
            let _ = TcpStream::connect_timeout(&addr, Duration::from_millis(50));
        }
        let _ = std::fs::remove_file(&self.wakeup_file);
    }
}

/// Acquires the single-instance lock for Moonstone.
/// - If this is the first running instance, starts a localhost wakeup listener and returns `Primary`.
/// - If another instance already holds the lock, signals it to focus its main window and returns `AlreadyRunning`.
pub fn acquire_or_notify<F>(data_dir: &Path, on_wakeup: F) -> Result<SingleInstanceOutcome, String>
where
    F: Fn() + Send + 'static,
{
    acquire_or_notify_with_id(data_dir, DEFAULT_LOCK_ID, on_wakeup)
}

fn acquire_or_notify_with_id<F>(
    data_dir: &Path,
    lock_id: &str,
    on_wakeup: F,
) -> Result<SingleInstanceOutcome, String>
where
    F: Fn() + Send + 'static,
{
    std::fs::create_dir_all(data_dir).map_err(|e| native_format!("Cannot create single-instance data directory: {e}", "创建单实例数据目录失败: {e}"))?;
    let wakeup_file = data_dir.join(WAKEUP_FILE_NAME);

    match PlatformLock::try_acquire(data_dir, lock_id)? {
        Some(platform_lock) => {
            let shutdown = Arc::new(AtomicBool::new(false));
            let (port, listener_started) =
                start_wakeup_listener(&wakeup_file, Arc::clone(&shutdown), on_wakeup);
            Ok(SingleInstanceOutcome::Primary(SingleInstanceGuard {
                _platform_lock: platform_lock,
                wakeup_file,
                port: if listener_started { port } else { 0 },
                shutdown,
            }))
        }
        None => {
            let notified_existing = notify_existing_instance(&wakeup_file);
            Ok(SingleInstanceOutcome::AlreadyRunning { notified_existing })
        }
    }
}

fn generate_wakeup_nonce() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = NONCE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    format!("{pid:x}-{nanos:x}-{seq:x}")
}

fn write_wakeup_descriptor(wakeup_file: &Path, desc: &WakeupDescriptor) -> Result<(), String> {
    let bytes = serde_json::to_vec(desc).map_err(|e| native_format!("Cannot serialize activation settings: {e}", "序列化唤醒配置失败: {e}"))?;
    let tmp = wakeup_file.with_extension(format!("json.{}.tmp", std::process::id()));
    std::fs::write(&tmp, &bytes).map_err(|e| native_format!("Cannot write temporary activation settings: {e}", "写入唤醒配置临时文件失败: {e}"))?;
    if let Err(err) = std::fs::rename(&tmp, wakeup_file) {
        let _ = std::fs::remove_file(&tmp);
        return Err(native_format!("Cannot replace activation settings: {err}", "替换唤醒配置文件失败: {err}"));
    }
    Ok(())
}

fn start_wakeup_listener<F>(
    wakeup_file: &Path,
    shutdown: Arc<AtomicBool>,
    on_wakeup: F,
) -> (u16, bool)
where
    F: Fn() + Send + 'static,
{
    let Ok(listener) = TcpListener::bind(("127.0.0.1", 0)) else {
        return (0, false);
    };
    let Ok(local_addr) = listener.local_addr() else {
        return (0, false);
    };
    let port = local_addr.port();
    let nonce = generate_wakeup_nonce();
    let desc = WakeupDescriptor {
        port,
        nonce: nonce.clone(),
        pid: std::process::id(),
    };
    if write_wakeup_descriptor(wakeup_file, &desc).is_err() {
        return (0, false);
    }

    let expected_line = format!("WAKE {nonce}");
    let _ = std::thread::Builder::new()
        .name("moonstone-single-instance".to_string())
        .spawn(move || {
            for incoming in listener.incoming() {
                if shutdown.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(mut stream) = incoming else {
                    continue;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
                let mut line = String::new();
                let mut reader = BufReader::new(&stream);
                if reader.read_line(&mut line).is_ok() && line.trim() == expected_line {
                    on_wakeup();
                    let _ = stream.write_all(b"OK\n");
                    let _ = stream.flush();
                }
            }
        });

    (port, true)
}

fn notify_existing_instance(wakeup_file: &Path) -> bool {
    for attempt in 0..6 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(80));
        }
        let Ok(raw) = std::fs::read_to_string(wakeup_file) else {
            continue;
        };
        let Ok(desc) = serde_json::from_str::<WakeupDescriptor>(&raw) else {
            continue;
        };
        if desc.port == 0 || desc.nonce.is_empty() {
            continue;
        }
        let addr = SocketAddr::from(([127, 0, 0, 1], desc.port));
        let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else {
            continue;
        };
        let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
        let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
        let payload = format!("WAKE {}\n", desc.nonce);
        if stream.write_all(payload.as_bytes()).is_err() {
            continue;
        }
        let _ = stream.flush();
        let mut resp = String::new();
        let mut reader = BufReader::new(&stream);
        if reader.read_line(&mut resp).is_ok() && resp.trim() == "OK" {
            return true;
        }
    }
    false
}

#[cfg(windows)]
mod platform {
    use std::ffi::c_void;
    use std::path::Path;

    const ERROR_ALREADY_EXISTS: u32 = 183;

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(
            lp_mutex_attributes: *mut c_void,
            b_initial_owner: i32,
            lp_name: *const u16,
        ) -> *mut c_void;
        fn GetLastError() -> u32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    pub struct PlatformLock {
        handle: *mut c_void,
    }

    // Kernel mutex handle is owned exclusively by this guard and closed once on Drop.
    unsafe impl Send for PlatformLock {}
    unsafe impl Sync for PlatformLock {}

    impl PlatformLock {
        pub fn try_acquire(_data_dir: &Path, lock_id: &str) -> Result<Option<Self>, String> {
            let mut wide_name: Vec<u16> = format!("Local\\{lock_id}")
                .encode_utf16()
                .collect();
            wide_name.push(0);
            let handle = unsafe { CreateMutexW(std::ptr::null_mut(), 1, wide_name.as_ptr()) };
            if handle.is_null() {
                return Err(native_format!("Cannot create Windows instance mutex: {}", "创建 Windows 单实例互斥锁失败: {}", unsafe {
                    GetLastError()
                }));
            }
            let last_err = unsafe { GetLastError() };
            if last_err == ERROR_ALREADY_EXISTS {
                unsafe {
                    CloseHandle(handle);
                }
                return Ok(None);
            }
            Ok(Some(Self { handle }))
        }
    }

    impl Drop for PlatformLock {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    CloseHandle(self.handle);
                }
                self.handle = std::ptr::null_mut();
            }
        }
    }
}

#[cfg(unix)]
mod platform {
    use std::fs::{File, OpenOptions};
    use std::os::unix::io::AsRawFd;
    use std::path::Path;

    const LOCK_EX: i32 = 2;
    const LOCK_NB: i32 = 4;
    const LOCK_UN: i32 = 8;

    extern "C" {
        fn flock(fd: i32, operation: i32) -> i32;
    }

    pub struct PlatformLock {
        _file: File,
    }

    impl PlatformLock {
        pub fn try_acquire(data_dir: &Path, lock_id: &str) -> Result<Option<Self>, String> {
            let safe_name: String = lock_id
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            let lock_path = data_dir.join(format!("{safe_name}.lock"));
            let file = OpenOptions::new()
                .create(true)
                .read(true)
                .write(true)
                .truncate(false)
                .open(&lock_path)
                .map_err(|e| native_format!("Cannot open instance lock file: {e}", "打开单实例锁文件失败: {e}"))?;
            let rc = unsafe { flock(file.as_raw_fd(), LOCK_EX | LOCK_NB) };
            if rc != 0 {
                let err = std::io::Error::last_os_error();
                if err.kind() == std::io::ErrorKind::WouldBlock {
                    return Ok(None);
                }
                return Err(native_format!("Cannot acquire instance lock: {err}", "获取单实例文件锁失败: {err}"));
            }
            Ok(Some(Self { _file: file }))
        }
    }

    impl Drop for PlatformLock {
        fn drop(&mut self) {
            // Explicitly unlock the kernel open-file-description flock entry immediately
            // so concurrent fork()-before-exec() child descriptors on macOS/BSD cannot
            // hold the advisory lock alive after the primary guard is dropped.
            unsafe {
                let _ = flock(self._file.as_raw_fd(), LOCK_UN);
            }
        }
    }
}

#[cfg(not(any(windows, unix)))]
mod platform {
    use std::path::Path;

    pub struct PlatformLock;

    impl PlatformLock {
        pub fn try_acquire(_data_dir: &Path, _lock_id: &str) -> Result<Option<Self>, String> {
            Ok(Some(Self))
        }
    }
}

use platform::PlatformLock;

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    fn make_temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "moonstone_single_instance_{tag}_{}_{}",
            std::process::id(),
            NONCE_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn second_instance_is_rejected_notifies_primary_and_releases_on_drop() {
        let dir = make_temp_dir("lifecycle");
        let lock_id = format!(
            "dev.moonstone.test.single_instance.{}.{}",
            std::process::id(),
            NONCE_COUNTER.fetch_add(1, Ordering::Relaxed)
        );
        let wakeups = Arc::new(AtomicUsize::new(0));
        let wakeups_clone = Arc::clone(&wakeups);

        let first = acquire_or_notify_with_id(&dir, &lock_id, move || {
            wakeups_clone.fetch_add(1, Ordering::SeqCst);
        })
        .expect("primary acquire");

        let guard = match first {
            SingleInstanceOutcome::Primary(g) => g,
            SingleInstanceOutcome::AlreadyRunning { .. } => {
                panic!("first instance should become primary")
            }
        };

        // Invalid wakeup token should be ignored
        let addr = SocketAddr::from(([127, 0, 0, 1], guard.port));
        if let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) {
            let _ = s.write_all(b"WAKE invalid-nonce\n");
            let _ = s.flush();
        }
        std::thread::sleep(Duration::from_millis(40));
        assert_eq!(wakeups.load(Ordering::SeqCst), 0);

        // Second instance should see AlreadyRunning and trigger primary wakeup
        let second = acquire_or_notify_with_id(&dir, &lock_id, || {}).expect("second acquire");
        match second {
            SingleInstanceOutcome::Primary(_) => panic!("second instance must not acquire lock"),
            SingleInstanceOutcome::AlreadyRunning { notified_existing } => {
                assert!(notified_existing, "second instance should notify primary");
            }
        }
        assert_eq!(wakeups.load(Ordering::SeqCst), 1);

        // Dropping primary guard releases lock so a new instance can acquire it
        drop(guard);
        let third = acquire_or_notify_with_id(&dir, &lock_id, || {}).expect("third acquire");
        assert!(matches!(third, SingleInstanceOutcome::Primary(_)));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
