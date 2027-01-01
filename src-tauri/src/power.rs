use std::sync::Mutex;

/// Cross-platform keep-awake controller preventing idle system sleep and display turn-off
/// while enabled, with deterministic release when disabled or when the application exits.
pub struct KeepAwakeController {
    inner: Mutex<PlatformKeepAwake>,
}

impl KeepAwakeController {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(PlatformKeepAwake::new()),
        }
    }

    pub fn set_enabled(&self, enabled: bool) -> Result<bool, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| native_text!("Power state lock failed", "电源状态锁异常").to_string())?;
        guard.set_enabled(enabled)?;
        Ok(guard.is_enabled())
    }

    #[allow(dead_code)]
    pub fn is_enabled(&self) -> bool {
        self.inner.lock().map(|g| g.is_enabled()).unwrap_or(false)
    }
}

#[cfg(windows)]
mod platform {
    use std::sync::mpsc::{self, SyncSender};
    use std::thread::{self, JoinHandle};

    const ES_CONTINUOUS: u32 = 0x8000_0000;
    const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
    const ES_DISPLAY_REQUIRED: u32 = 0x0000_0002;

    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(es_flags: u32) -> u32;
    }

    struct WorkerHandle {
        stop_tx: Option<SyncSender<()>>,
        join_handle: Option<JoinHandle<()>>,
    }

    impl WorkerHandle {
        fn stop(&mut self) {
            if let Some(tx) = self.stop_tx.take() {
                let _ = tx.send(());
            }
            if let Some(handle) = self.join_handle.take() {
                let _ = handle.join();
            }
        }
    }

    pub struct PlatformKeepAwake {
        worker: Option<WorkerHandle>,
    }

    impl PlatformKeepAwake {
        pub fn new() -> Self {
            Self { worker: None }
        }

        pub fn is_enabled(&self) -> bool {
            self.worker.is_some()
        }

        pub fn set_enabled(&mut self, enabled: bool) -> Result<(), String> {
            if !enabled {
                if let Some(mut w) = self.worker.take() {
                    w.stop();
                }
                return Ok(());
            }
            if self.worker.is_some() {
                return Ok(());
            }

            let (init_tx, init_rx) = mpsc::sync_channel::<Result<(), String>>(1);
            let (stop_tx, stop_rx) = mpsc::sync_channel::<()>(1);

            let join_handle = thread::Builder::new()
                .name("moonstone-keep-awake".to_string())
                .spawn(move || {
                    let prev = unsafe {
                        SetThreadExecutionState(
                            ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED,
                        )
                    };
                    if prev == 0 {
                        let _ = init_tx.send(Err(native_text!(
                            "Windows rejected SetThreadExecutionState",
                            "Windows 拒绝设置系统防休眠与防息屏状态"
                        )
                        .to_string()));
                        return;
                    }
                    let _ = init_tx.send(Ok(()));
                    // Hold execution state on this dedicated OS thread until stopped or dropped,
                    // then clear ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED on the exact same thread.
                    let _ = stop_rx.recv();
                    unsafe {
                        SetThreadExecutionState(ES_CONTINUOUS);
                    }
                })
                .map_err(|e| {
                    native_format!(
                        "Could not start power keep-awake thread: {e}",
                        "无法启动防休眠守护线程: {e}"
                    )
                })?;

            match init_rx.recv() {
                Ok(Ok(())) => {
                    self.worker = Some(WorkerHandle {
                        stop_tx: Some(stop_tx),
                        join_handle: Some(join_handle),
                    });
                    Ok(())
                }
                Ok(Err(err)) => {
                    let _ = join_handle.join();
                    Err(err)
                }
                Err(_) => {
                    let _ = join_handle.join();
                    Err(native_text!(
                        "Power keep-awake thread terminated unexpectedly",
                        "防休眠守护线程异常退出"
                    )
                    .to_string())
                }
            }
        }
    }

    impl Drop for PlatformKeepAwake {
        fn drop(&mut self) {
            if let Some(mut w) = self.worker.take() {
                w.stop();
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::path::Path;
    use std::process::{Child, Command, Stdio};

    pub struct PlatformKeepAwake {
        child: Option<Child>,
    }

    impl PlatformKeepAwake {
        pub fn new() -> Self {
            Self { child: None }
        }

        pub fn is_enabled(&self) -> bool {
            self.child.is_some()
        }

        fn cleanup(&mut self) {
            if let Some(mut child) = self.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }

        pub fn set_enabled(&mut self, enabled: bool) -> Result<(), String> {
            if !enabled {
                self.cleanup();
                return Ok(());
            }
            if let Some(ref mut child) = self.child {
                if matches!(child.try_wait(), Ok(None)) {
                    return Ok(());
                }
                self.cleanup();
            }

            let bin = if Path::new("/usr/bin/caffeinate").is_file() {
                "/usr/bin/caffeinate"
            } else {
                "caffeinate"
            };
            let pid = std::process::id().to_string();
            let child = Command::new(bin)
                .args(["-d", "-i", "-w", &pid])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| {
                    native_format!(
                        "Could not start macOS caffeinate to prevent sleep: {e}",
                        "无法调用 macOS caffeinate 阻止睡眠与息屏: {e}"
                    )
                })?;
            self.child = Some(child);
            Ok(())
        }
    }

    impl Drop for PlatformKeepAwake {
        fn drop(&mut self) {
            self.cleanup();
        }
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod platform {
    use std::process::{Child, Command, Stdio};
    use std::time::Duration;

    pub struct PlatformKeepAwake {
        child: Option<Child>,
    }

    impl PlatformKeepAwake {
        pub fn new() -> Self {
            Self { child: None }
        }

        pub fn is_enabled(&self) -> bool {
            self.child.is_some()
        }

        fn cleanup(&mut self) {
            if let Some(mut child) = self.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }

        pub fn set_enabled(&mut self, enabled: bool) -> Result<(), String> {
            if !enabled {
                self.cleanup();
                return Ok(());
            }
            if let Some(ref mut child) = self.child {
                if matches!(child.try_wait(), Ok(None)) {
                    return Ok(());
                }
                self.cleanup();
            }

            let mut child = Command::new("systemd-inhibit")
                .args([
                    "--what=idle:sleep",
                    "--who=Moonstone",
                    "--why=Keep system and screen awake while Moonstone setting is enabled",
                    "--mode=block",
                    "sleep",
                    "infinity",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| {
                    native_format!(
                        "Could not start systemd-inhibit to prevent sleep: {e}",
                        "无法调用 systemd-inhibit 阻止睡眠与息屏: {e}"
                    )
                })?;

            std::thread::sleep(Duration::from_millis(25));
            if let Ok(Some(status)) = child.try_wait() {
                return Err(native_format!(
                    "systemd-inhibit exited immediately ({status})",
                    "systemd-inhibit 启动后立即退出（{status}），当前桌面环境可能不支持电源抑制"
                ));
            }
            self.child = Some(child);
            Ok(())
        }
    }

    impl Drop for PlatformKeepAwake {
        fn drop(&mut self) {
            self.cleanup();
        }
    }
}

#[cfg(not(any(windows, unix)))]
mod platform {
    pub struct PlatformKeepAwake {
        enabled: bool,
    }

    impl PlatformKeepAwake {
        pub fn new() -> Self {
            Self { enabled: false }
        }

        pub fn is_enabled(&self) -> bool {
            self.enabled
        }

        pub fn set_enabled(&mut self, enabled: bool) -> Result<(), String> {
            self.enabled = enabled;
            Ok(())
        }
    }
}

use platform::PlatformKeepAwake;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keep_awake_controller_starts_disabled_and_handles_idempotent_disable() {
        let ctrl = KeepAwakeController::new();
        assert!(!ctrl.is_enabled());
        assert_eq!(ctrl.set_enabled(false).unwrap(), false);
        assert!(!ctrl.is_enabled());
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn keep_awake_controller_toggles_on_and_off_cleanly() {
        let ctrl = KeepAwakeController::new();
        assert_eq!(ctrl.set_enabled(true).unwrap(), true);
        assert!(ctrl.is_enabled());
        // Idempotent second enable
        assert_eq!(ctrl.set_enabled(true).unwrap(), true);
        assert!(ctrl.is_enabled());
        // Clean release
        assert_eq!(ctrl.set_enabled(false).unwrap(), false);
        assert!(!ctrl.is_enabled());
    }
}
