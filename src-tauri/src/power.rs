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
    use std::ffi::{c_char, c_void, CString};
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::sync::mpsc::{self, RecvTimeoutError, SyncSender};
    use std::thread::{self, JoinHandle};
    use std::time::Duration;

    type CFTypeRef = *const c_void;
    type CFStringRef = *const c_void;
    type IOReturn = i32;
    type IOPMAssertionLevel = u32;
    type IOPMAssertionID = u32;
    type IOPMUserActiveType = u32;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const K_IORETURN_SUCCESS: IOReturn = 0;
    const K_IOPM_ASSERTION_LEVEL_ON: IOPMAssertionLevel = 255;
    const K_IOPM_USER_ACTIVE_LOCAL: IOPMUserActiveType = 0;
    const K_IOPM_NULL_ASSERTION_ID: IOPMAssertionID = 0;
    // Periodically declare local user activity so modern macOS (Sonoma / Sequoia+) resets its
    // independent Screen Saver & Lock-Screen idle countdown in addition to display/system assertions.
    const USER_ACTIVITY_HEARTBEAT_INTERVAL: Duration = Duration::from_secs(25);

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const c_char,
            encoding: u32,
        ) -> CFStringRef;
        fn CFRelease(cf: CFTypeRef);
    }

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMAssertionCreateWithName(
            assertion_type: CFStringRef,
            assertion_level: IOPMAssertionLevel,
            assertion_name: CFStringRef,
            assertion_id: *mut IOPMAssertionID,
        ) -> IOReturn;

        fn IOPMAssertionDeclareUserActivity(
            assertion_name: CFStringRef,
            user_type: IOPMUserActiveType,
            assertion_id: *mut IOPMAssertionID,
        ) -> IOReturn;

        fn IOPMAssertionRelease(assertion_id: IOPMAssertionID) -> IOReturn;
    }

    struct CfString(CFStringRef);

    impl CfString {
        fn new(s: &str) -> Option<Self> {
            let c_str = CString::new(s).ok()?;
            let ptr = unsafe {
                CFStringCreateWithCString(std::ptr::null(), c_str.as_ptr(), K_CF_STRING_ENCODING_UTF8)
            };
            if ptr.is_null() {
                None
            } else {
                Some(Self(ptr))
            }
        }

        fn as_ptr(&self) -> CFStringRef {
            self.0
        }
    }

    impl Drop for CfString {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CFRelease(self.0);
                }
            }
        }
    }

    fn create_iopm_assertion(assertion_type: &str, reason: &CfString) -> IOPMAssertionID {
        let Some(type_cf) = CfString::new(assertion_type) else {
            return K_IOPM_NULL_ASSERTION_ID;
        };
        let mut id: IOPMAssertionID = K_IOPM_NULL_ASSERTION_ID;
        let rc = unsafe {
            IOPMAssertionCreateWithName(
                type_cf.as_ptr(),
                K_IOPM_ASSERTION_LEVEL_ON,
                reason.as_ptr(),
                &mut id,
            )
        };
        if rc == K_IORETURN_SUCCESS {
            id
        } else {
            K_IOPM_NULL_ASSERTION_ID
        }
    }

    fn release_iopm_assertion(id: &mut IOPMAssertionID) {
        let cur = *id;
        if cur != K_IOPM_NULL_ASSERTION_ID {
            unsafe {
                let _ = IOPMAssertionRelease(cur);
            }
            *id = K_IOPM_NULL_ASSERTION_ID;
        }
    }

    fn spawn_caffeinate_child() -> Result<Child, String> {
        let bin = if Path::new("/usr/bin/caffeinate").is_file() {
            "/usr/bin/caffeinate"
        } else {
            "caffeinate"
        };
        let pid = std::process::id().to_string();
        Command::new(bin)
            .args(["-d", "-i", "-s", "-w", &pid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| {
                native_format!(
                    "Could not start macOS caffeinate to prevent sleep: {e}",
                    "无法调用 macOS caffeinate 阻止睡眠与息屏: {e}"
                )
            })
    }

    fn cleanup_child(child_opt: &mut Option<Child>) {
        if let Some(mut child) = child_opt.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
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
                    let reason_cf = CfString::new("Moonstone Prevent Sleep and Screen Lock");
                    let mut display_id = K_IOPM_NULL_ASSERTION_ID;
                    let mut system_id = K_IOPM_NULL_ASSERTION_ID;
                    let mut activity_id = K_IOPM_NULL_ASSERTION_ID;

                    if let Some(ref reason) = reason_cf {
                        display_id = create_iopm_assertion("PreventUserIdleDisplaySleep", reason);
                        system_id = create_iopm_assertion("PreventUserIdleSystemSleep", reason);
                        unsafe {
                            let _ = IOPMAssertionDeclareUserActivity(
                                reason.as_ptr(),
                                K_IOPM_USER_ACTIVE_LOCAL,
                                &mut activity_id,
                            );
                        }
                    }

                    let mut caffeinate_child: Option<Child> = None;
                    let mut init_err: Option<String> = None;
                    match spawn_caffeinate_child() {
                        Ok(child) => caffeinate_child = Some(child),
                        Err(err) => init_err = Some(err),
                    }

                    if display_id == K_IOPM_NULL_ASSERTION_ID && caffeinate_child.is_none() {
                        release_iopm_assertion(&mut activity_id);
                        release_iopm_assertion(&mut system_id);
                        let _ = init_tx.send(Err(init_err.unwrap_or_else(|| {
                            native_text!(
                                "macOS rejected power assertions to prevent sleep and screen lock",
                                "macOS 拒绝创建防休眠与防息屏锁屏电源断言"
                            )
                            .to_string()
                        })));
                        return;
                    }

                    let _ = init_tx.send(Ok(()));

                    loop {
                        match stop_rx.recv_timeout(USER_ACTIVITY_HEARTBEAT_INTERVAL) {
                            Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
                            Err(RecvTimeoutError::Timeout) => {
                                if let Some(ref reason) = reason_cf {
                                    unsafe {
                                        let _ = IOPMAssertionDeclareUserActivity(
                                            reason.as_ptr(),
                                            K_IOPM_USER_ACTIVE_LOCAL,
                                            &mut activity_id,
                                        );
                                    }
                                }
                                if let Some(ref mut child) = caffeinate_child {
                                    if !matches!(child.try_wait(), Ok(None)) {
                                        let _ = child.wait();
                                        caffeinate_child = spawn_caffeinate_child().ok();
                                    }
                                }
                            }
                        }
                    }

                    cleanup_child(&mut caffeinate_child);
                    release_iopm_assertion(&mut activity_id);
                    release_iopm_assertion(&mut display_id);
                    release_iopm_assertion(&mut system_id);
                })
                .map_err(|e| {
                    native_format!(
                        "Could not start macOS keep-awake thread: {e}",
                        "无法启动 macOS 防休眠与防息屏守护线程: {e}"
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
                        "macOS keep-awake thread terminated unexpectedly",
                        "macOS 防休眠与防息屏守护线程异常退出"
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
