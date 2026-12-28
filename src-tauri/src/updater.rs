use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/rshun/moonstone/releases/latest";
const ALLOWED_DOWNLOAD_PREFIX: &str = "https://github.com/rshun/moonstone/releases/download/";
const UPDATE_PROGRESS_EVENT: &str = "app-update-progress";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppUpdateCheckInfo {
    pub current_version: String,
    pub latest_version: String,
    pub tag_name: String,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub published_at: String,
    pub update_available: bool,
    pub asset_name: Option<String>,
    pub download_url: Option<String>,
    pub asset_size: Option<u64>,
    pub sha256: Option<String>,
    pub can_auto_install: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppUpdateProgressPayload {
    pub phase: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
struct GithubReleaseResponse {
    #[serde(default)]
    tag_name: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    html_url: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GithubReleaseAsset>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct GithubReleaseAsset {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub browser_download_url: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub digest: Option<String>,
}

pub fn current_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

pub fn normalize_version(raw: &str) -> String {
    raw.trim()
        .trim_start_matches('v')
        .trim_start_matches('V')
        .trim()
        .to_string()
}

fn parse_semver_parts(ver: &str) -> (Vec<u64>, Option<String>) {
    let clean = normalize_version(ver);
    let without_build = clean.split('+').next().unwrap_or("");
    let mut iter = without_build.splitn(2, '-');
    let core = iter.next().unwrap_or("");
    let prerelease = iter.next().map(|s| s.to_string()).filter(|s| !s.is_empty());
    let nums = core
        .split('.')
        .map(|seg| seg.trim().parse::<u64>().unwrap_or(0))
        .collect::<Vec<_>>();
    (nums, prerelease)
}

/// Returns true strictly when `latest` represents a newer semantic version than `current`.
pub fn is_newer_version(current: &str, latest: &str) -> bool {
    let (cur_nums, cur_pre) = parse_semver_parts(current);
    let (lat_nums, lat_pre) = parse_semver_parts(latest);
    if lat_nums.is_empty() {
        return false;
    }
    let max_len = cur_nums.len().max(lat_nums.len());
    for i in 0..max_len {
        let c = *cur_nums.get(i).unwrap_or(&0);
        let l = *lat_nums.get(i).unwrap_or(&0);
        if l > c {
            return true;
        }
        if l < c {
            return false;
        }
    }
    // Same numeric core: stable release is newer than a pre-release
    match (cur_pre, lat_pre) {
        (Some(_), None) => true,
        _ => false,
    }
}

pub fn parse_sha256_digest(digest: Option<&str>) -> Option<String> {
    let raw = digest?.trim();
    let hex_part = raw
        .strip_prefix("sha256:")
        .or_else(|| raw.strip_prefix("SHA256:"))
        .unwrap_or(raw)
        .trim();
    if hex_part.len() == 64 && hex_part.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(hex_part.to_ascii_lowercase())
    } else {
        None
    }
}

pub fn validate_release_download_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(native_text!("Missing update URL", "更新包下载地址为空").to_string());
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || c == '"' || c == '\'')
    {
        return Err(native_text!("Invalid characters in update URL", "更新包下载地址包含非法字符").to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with(ALLOWED_DOWNLOAD_PREFIX) {
        return Err(native_text!("Updates must come from official GitHub Releases", "出于安全保护，仅允许从官方 GitHub Release 地址下载更新包").to_string());
    }
    Ok(())
}

pub fn sanitize_asset_filename(name: &str) -> Result<String, String> {
    let base = Path::new(name.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    let cleaned: String = base
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(*c, '.' | '_' | '-'))
        .collect();
    if cleaned.is_empty() || cleaned.starts_with('.') {
        return Err(native_text!("Invalid installer filename", "无效的更新安装包文件名").to_string());
    }
    Ok(cleaned)
}

pub fn select_asset_for_platform<'a>(
    assets: &'a [GithubReleaseAsset],
    target_os: &str,
    target_arch: &str,
) -> Option<&'a GithubReleaseAsset> {
    let find_matching = |pred: &dyn Fn(&str) -> bool| -> Option<&'a GithubReleaseAsset> {
        assets.iter().find(|a| {
            let lower = a.name.to_ascii_lowercase();
            !lower.ends_with(".sig") && pred(&lower)
        })
    };

    match target_os {
        "windows" => {
            if target_arch == "aarch64" {
                find_matching(&|n| {
                    (n.contains("arm64") || n.contains("aarch64")) && n.ends_with("-setup.exe")
                })
                .or_else(|| find_matching(&|n| n.ends_with("x64-setup.exe")))
                .or_else(|| find_matching(&|n| n.ends_with("-setup.exe") || n.ends_with(".exe")))
                .or_else(|| find_matching(&|n| n.ends_with(".msi")))
            } else {
                find_matching(&|n| n.ends_with("x64-setup.exe"))
                    .or_else(|| find_matching(&|n| n.ends_with("-setup.exe") || n.ends_with(".exe")))
                    .or_else(|| find_matching(&|n| n.contains("x64") && n.ends_with(".msi")))
                    .or_else(|| find_matching(&|n| n.ends_with(".msi")))
            }
        }
        "macos" => {
            if target_arch == "aarch64" {
                find_matching(&|n| {
                    (n.contains("aarch64") || n.contains("arm64")) && n.ends_with(".app.tar.gz")
                })
                .or_else(|| {
                    find_matching(&|n| {
                        (n.contains("aarch64") || n.contains("arm64")) && n.ends_with(".dmg")
                    })
                })
            } else {
                find_matching(&|n| {
                    (n.contains("x64") || n.contains("x86_64")) && n.ends_with(".app.tar.gz")
                })
                .or_else(|| {
                    find_matching(&|n| {
                        (n.contains("x64") || n.contains("x86_64")) && n.ends_with(".dmg")
                    })
                })
            }
        }
        "linux" => {
            if target_arch == "aarch64" {
                find_matching(&|n| {
                    (n.contains("aarch64") || n.contains("arm64")) && n.ends_with(".appimage")
                })
                .or_else(|| {
                    find_matching(&|n| {
                        (n.contains("aarch64") || n.contains("arm64")) && n.ends_with(".deb")
                    })
                })
            } else {
                find_matching(&|n| {
                    (n.contains("amd64") || n.contains("x86_64") || n.contains("x64"))
                        && n.ends_with(".appimage")
                })
                .or_else(|| find_matching(&|n| n.ends_with(".appimage") || n.ends_with(".deb")))
            }
        }
        _ => None,
    }
}

fn configure_hidden_cmd(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = cmd;
    }
}

fn curl_binary_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "curl.exe"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "curl"
    }
}

fn fetch_latest_release_json() -> Result<String, String> {
    let user_agent = format!("Moonstone-Desktop/{}", current_app_version());
    let mut cmd = Command::new(curl_binary_name());
    configure_hidden_cmd(&mut cmd);
    cmd.args([
        "-fsSL",
        "--connect-timeout",
        "10",
        "--max-time",
        "20",
        "-H",
        "Accept: application/vnd.github+json",
        "-H",
        &format!("User-Agent: {user_agent}"),
        GITHUB_LATEST_RELEASE_API,
    ]);

    match cmd.output() {
        Ok(out) if out.status.success() => {
            return String::from_utf8(out.stdout)
                .map_err(|e| native_format!("Cannot decode GitHub Releases response: {e}", "解析 GitHub Release 响应编码失败: {e}"));
        }
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            #[cfg(not(target_os = "windows"))]
            {
                return Err(native_format!(
                    "GitHub Releases request failed ({}): {}", "请求 GitHub Releases 失败 ({}): {}",
                    out.status,
                    if stderr.is_empty() { native_text!("Network unavailable or request blocked", "网络不可达或请求受限") } else { &stderr }
                ));
            }
            #[cfg(target_os = "windows")]
            {
                if !stderr.is_empty() {
                    // Fall through to PowerShell fallback below in case curl TLS/proxy differs
                }
            }
        }
        Err(_err) => {
            #[cfg(not(target_os = "windows"))]
            {
                return Err(native_format!("Cannot run curl to check updates: {_err}", "无法调用系统 curl 检查更新: {_err}"));
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        let mut ps = Command::new("powershell.exe");
        configure_hidden_cmd(&mut ps);
        ps.env("MF_UPDATER_API", GITHUB_LATEST_RELEASE_API);
        ps.env("MF_UPDATER_UA", &user_agent);
        ps.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
             [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; \
             (Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 -Headers @{ 'Accept'='application/vnd.github+json'; 'User-Agent'=$env:MF_UPDATER_UA } -Uri $env:MF_UPDATER_API).Content",
        ]);
        let out = ps
            .output()
            .map_err(|e| native_format!("GitHub Releases request failed: {e}", "请求 GitHub Releases 失败: {e}"))?;
        if !out.status.success() {
            let err_msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(native_format!(
                "Update check failed: {}", "检查更新失败: {}",
                if err_msg.is_empty() { native_text!("Cannot connect to GitHub Releases", "无法连接 GitHub Releases") } else { &err_msg }
            ));
        }
        return String::from_utf8(out.stdout)
            .map_err(|e| native_format!("Cannot parse update response: {e}", "解析更新响应失败: {e}"));
    }
}

pub(crate) fn can_auto_install_asset(
    valid_url: bool,
    digest: Option<&str>,
    target_os: &str,
) -> bool {
    valid_url
        && parse_sha256_digest(digest).is_some()
        && matches!(target_os, "windows" | "macos")
}

pub(crate) fn require_expected_sha256(expected_sha256: Option<&str>) -> Result<String, String> {
    parse_sha256_digest(expected_sha256).ok_or_else(|| {
        native_text!(
            "Release asset is missing a valid SHA-256 digest. Automatic installation is blocked; please download and verify manually from GitHub Releases.",
            "发布资产缺少有效的 SHA-256 摘要，出于安全保护已阻止自动安装，请前往 GitHub Releases 页面手动下载校验。"
        )
        .to_string()
    })
}

pub fn check_latest_update_sync() -> Result<AppUpdateCheckInfo, String> {
    let current = current_app_version();
    let raw_json = fetch_latest_release_json()?;
    let release: GithubReleaseResponse = serde_json::from_str(&raw_json)
        .map_err(|e| native_format!("Cannot parse GitHub Releases response: {e}", "解析 GitHub Release JSON 失败: {e}"))?;

    let latest = normalize_version(&release.tag_name);
    if latest.is_empty() || release.draft || release.prerelease {
        return Ok(AppUpdateCheckInfo {
            current_version: current.clone(),
            latest_version: current,
            tag_name: release.tag_name,
            release_name: release.name,
            release_notes: String::new(),
            release_url: release.html_url,
            published_at: release.published_at.unwrap_or_default(),
            update_available: false,
            asset_name: None,
            download_url: None,
            asset_size: None,
            sha256: None,
            can_auto_install: false,
        });
    }

    let has_update = is_newer_version(&current, &latest);
    let matched_asset =
        select_asset_for_platform(&release.assets, std::env::consts::OS, std::env::consts::ARCH);

    let (asset_name, download_url, asset_size, sha256, can_auto_install) =
        if let Some(asset) = matched_asset {
            let valid_url = validate_release_download_url(&asset.browser_download_url).is_ok();
            let parsed_sha256 = parse_sha256_digest(asset.digest.as_deref());
            let auto_supported =
                can_auto_install_asset(valid_url, asset.digest.as_deref(), std::env::consts::OS);
            (
                Some(asset.name.clone()),
                if valid_url {
                    Some(asset.browser_download_url.clone())
                } else {
                    None
                },
                Some(asset.size),
                parsed_sha256,
                auto_supported,
            )
        } else {
            (None, None, None, None, false)
        };

    Ok(AppUpdateCheckInfo {
        current_version: current,
        latest_version: latest.clone(),
        tag_name: if release.tag_name.is_empty() {
            format!("v{latest}")
        } else {
            release.tag_name
        },
        release_name: if release.name.trim().is_empty() {
            format!("Moonstone v{latest}")
        } else {
            release.name
        },
        release_notes: release.body.unwrap_or_default(),
        release_url: release.html_url,
        published_at: release.published_at.unwrap_or_default(),
        update_available: has_update,
        asset_name,
        download_url,
        asset_size,
        sha256,
        can_auto_install,
    })
}

fn emit_progress(
    app: &AppHandle,
    phase: &str,
    downloaded_bytes: u64,
    total_bytes: u64,
    percent: f64,
    message: impl Into<String>,
) {
    let clamped = percent.clamp(0.0, 100.0);
    let _ = app.emit(
        UPDATE_PROGRESS_EVENT,
        AppUpdateProgressPayload {
            phase: phase.to_string(),
            downloaded_bytes,
            total_bytes,
            percent: clamped,
            message: message.into(),
        },
    );
}

fn download_file_with_progress(
    app: &AppHandle,
    url: &str,
    part_path: &Path,
    expected_size: Option<u64>,
) -> Result<u64, String> {
    let total = expected_size.unwrap_or(0);
    emit_progress(app, "downloading", 0, total, 0.0, native_text!("Connecting to GitHub to download update…", "正在连接 GitHub 下载更新包…"));

    let user_agent = format!("Moonstone-Desktop/{}", current_app_version());
    let part_str = part_path.to_string_lossy().to_string();

    let mut cmd = Command::new(curl_binary_name());
    configure_hidden_cmd(&mut cmd);
    cmd.args([
        "-fSL",
        "--connect-timeout",
        "15",
        "--max-time",
        "600",
        "-H",
        &format!("User-Agent: {user_agent}"),
        "-o",
        &part_str,
        url,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    match cmd.spawn() {
        Ok(mut child) => {
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        if !status.success() {
                            let mut err_buf = String::new();
                            if let Some(mut se) = child.stderr.take() {
                                let _ = se.read_to_string(&mut err_buf);
                            }
                            return Err(native_format!(
                                "Installer download failed ({}): {}", "下载更新安装包失败 ({}): {}",
                                status,
                                err_buf.trim()
                            ));
                        }
                        break;
                    }
                    Ok(None) => {
                        let downloaded = fs::metadata(part_path).map(|m| m.len()).unwrap_or(0);
                        let pct = if total > 0 {
                            ((downloaded as f64 / total as f64) * 100.0).min(99.5)
                        } else if downloaded > 0 {
                            50.0
                        } else {
                            2.0
                        };
                        emit_progress(
                            app,
                            "downloading",
                            downloaded,
                            total,
                            pct,
                            native_text!("Downloading installer…", "正在下载新版本安装包…"),
                        );
                        std::thread::sleep(Duration::from_millis(120));
                    }
                    Err(e) => return Err(native_format!("Cannot monitor update download: {e}", "监控更新下载进程失败: {e}")),
                }
            }
        }
        Err(spawn_err) => {
            #[cfg(not(target_os = "windows"))]
            {
                return Err(native_format!("Cannot start curl download: {spawn_err}", "启动系统 curl 下载失败: {spawn_err}"));
            }
            #[cfg(target_os = "windows")]
            {
                let _ = spawn_err;
                let mut ps = Command::new("powershell.exe");
                configure_hidden_cmd(&mut ps);
                ps.env("MF_DL_URL", url);
                ps.env("MF_DL_OUT", &part_str);
                ps.env("MF_DL_UA", &user_agent);
                ps.args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; \
                     Invoke-WebRequest -UseBasicParsing -TimeoutSec 600 -Headers @{ 'User-Agent'=$env:MF_DL_UA } -Uri $env:MF_DL_URL -OutFile $env:MF_DL_OUT",
                ]);
                let out = ps
                    .output()
                    .map_err(|e| native_format!("Installer download failed: {e}", "下载更新安装包失败: {e}"))?;
                if !out.status.success() {
                    let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    return Err(native_format!("Installer download failed: {msg}", "下载更新安装包失败: {msg}"));
                }
            }
        }
    }

    let final_len = fs::metadata(part_path)
        .map(|m| m.len())
        .map_err(|e| native_format!("Cannot read downloaded installer size: {e}", "读取已下载安装包大小失败: {e}"))?;
    if final_len == 0 {
        return Err(native_text!("Empty installer. Update stopped.", "下载的更新安装包为空文件，已中止更新").to_string());
    }
    emit_progress(
        app,
        "downloading",
        final_len,
        total.max(final_len),
        100.0,
        native_text!("Download complete", "更新包下载完成"),
    );
    Ok(final_len)
}

pub fn download_verify_and_install_sync(
    app: AppHandle,
    cache_dir: PathBuf,
    download_url: String,
    asset_name: String,
    expected_size: Option<u64>,
    expected_sha256: Option<String>,
) -> Result<(), String> {
    validate_release_download_url(&download_url)?;
    let expected_hex = require_expected_sha256(expected_sha256.as_deref())?;
    let safe_name = sanitize_asset_filename(&asset_name)?;

    let updates_dir = cache_dir.join("updates");
    fs::create_dir_all(&updates_dir).map_err(|e| native_format!("Cannot create update cache: {e}", "创建更新缓存目录失败: {e}"))?;

    let part_path = updates_dir.join(format!("{safe_name}.part"));
    let final_path = updates_dir.join(&safe_name);

    let downloaded_len =
        download_file_with_progress(&app, &download_url, &part_path, expected_size)?;

    if let Some(exp_size) = expected_size.filter(|s| *s > 0) {
        if downloaded_len != exp_size {
            return Err(native_format!(
                "Installer size mismatch (expected {exp_size} bytes, got {downloaded_len}). Installation stopped.", "安装包字节数校验不一致（预期 {exp_size} 字节，实际 {downloaded_len} 字节），已中止安装"
            ));
        }
    }

    emit_progress(
        &app,
        "verifying",
        downloaded_len,
        downloaded_len,
        100.0,
        native_text!("Verifying SHA-256 integrity…", "正在执行 SHA-256 完整性校验…"),
    );

    let actual_hex = sha256_file(&part_path)?;
    if !actual_hex.eq_ignore_ascii_case(&expected_hex) {
        return Err(native_format!(
            "Installer SHA-256 mismatch (expected {}…, got {}…). Installation stopped.", "安装包 SHA-256 校验未通过（预期 {}…，实际 {}…），已中止安装",
            &expected_hex[..12],
            &actual_hex[..12]
        ));
    }

    fs::rename(&part_path, &final_path).map_err(|e| native_format!("Cannot save verified installer: {e}", "保存验证后的更新安装包失败: {e}"))?;

    emit_progress(
        &app,
        "installing",
        downloaded_len,
        downloaded_len,
        100.0,
        installing_progress_message_for_target(std::env::consts::OS, &safe_name),
    );

    launch_platform_installer(&app, &final_path, &updates_dir)
}

pub(crate) fn should_exit_app_after_installer_launch(
    target_os: &str,
    installer_filename: &str,
    has_macos_app_bundle: bool,
) -> bool {
    let lower = installer_filename.trim().to_ascii_lowercase();
    match target_os {
        "windows" => true,
        "macos" => {
            if lower.ends_with(".app.tar.gz") {
                has_macos_app_bundle
            } else {
                lower.ends_with(".dmg") || lower.ends_with(".pkg")
            }
        }
        _ => false,
    }
}

pub(crate) fn installing_progress_message_for_target(
    target_os: &str,
    installer_filename: &str,
) -> String {
    let lower = installer_filename.trim().to_ascii_lowercase();
    if target_os == "macos" && lower.ends_with(".dmg") {
        native_text!(
            "Verified. Opening disk image and closing current app…",
            "校验通过，正在打开安装镜像并自动关闭当前程序…"
        )
        .to_string()
    } else {
        native_text!(
            "Verified. Installing and restarting…",
            "校验通过，正在启动自动覆盖安装并重启应用…"
        )
        .to_string()
    }
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn schedule_app_exit(app: &AppHandle, delay_ms: u64) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(delay_ms));
        handle.exit(0);
    });
}

#[cfg(target_os = "windows")]
fn launch_platform_installer(
    app: &AppHandle,
    installer_path: &Path,
    _updates_dir: &Path,
) -> Result<(), String> {
    let lower = installer_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if lower.ends_with(".msi") {
        Command::new("msiexec.exe")
            .arg("/i")
            .arg(installer_path.as_os_str())
            .arg("/passive")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| native_format!("Cannot start MSI installer: {e}", "启动 MSI 更新安装器失败: {e}"))?;
    } else {
        // Tauri NSIS installer flags:
        // /P = Passive progress UI (no wizard clicks), /UPDATE = Update mode, /R = Relaunch app after update
        Command::new(installer_path)
            .args(["/P", "/UPDATE", "/R"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| native_format!("Cannot start NSIS updater: {e}", "启动 NSIS 自动更新安装程序失败: {e}"))?;
    }

    if should_exit_app_after_installer_launch("windows", &lower, false) {
        schedule_app_exit(app, 380);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn find_current_macos_app_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    for ancestor in exe.ancestors() {
        if ancestor
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("app"))
            .unwrap_or(false)
        {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn find_extracted_app_bundle(dir: &Path) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        let is_app = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("app"))
            .unwrap_or(false);
        if is_app && path.is_dir() {
            return Some(path);
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn launch_platform_installer(
    app: &AppHandle,
    installer_path: &Path,
    updates_dir: &Path,
) -> Result<(), String> {
    let name_lower = installer_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if name_lower.ends_with(".app.tar.gz") {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let stage_dir = updates_dir.join(format!("stage_{stamp}"));
        fs::create_dir_all(&stage_dir).map_err(|e| native_format!("Cannot create extraction directory: {e}", "创建解包暂存目录失败: {e}"))?;

        let status = Command::new("/usr/bin/tar")
            .arg("-xzf")
            .arg(installer_path.as_os_str())
            .arg("-C")
            .arg(stage_dir.as_os_str())
            .status()
            .map_err(|e| native_format!("Cannot extract macOS update: {e}", "解压 macOS 更新包失败: {e}"))?;
        if !status.success() {
            return Err(native_text!("macOS .app.tar.gz extraction failed", "解压 macOS .app.tar.gz 更新包失败").to_string());
        }

        let extracted_app = find_extracted_app_bundle(&stage_dir)
            .ok_or_else(|| native_text!("Moonstone app missing from update", "更新包内未找到 Moonstone.app 应用包").to_string())?;

        if let Some(target_app) = find_current_macos_app_bundle() {
            Command::new("/bin/sh")
                .arg("-c")
                .arg("sleep 1; /usr/bin/ditto \"$1\" \"$2\" && (/usr/bin/xattr -dr com.apple.quarantine \"$2\" >/dev/null 2>&1 || true) && /usr/bin/open \"$2\"")
                .arg("--")
                .arg(extracted_app.as_os_str())
                .arg(target_app.as_os_str())
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| native_format!("Cannot start macOS replacement script: {e}", "启动 macOS 应用自动替换脚本失败: {e}"))?;

            if should_exit_app_after_installer_launch("macos", &name_lower, true) {
                schedule_app_exit(app, 380);
            }
            return Ok(());
        }

        Command::new("/usr/bin/open")
            .arg(stage_dir.as_os_str())
            .spawn()
            .map_err(|e| native_format!("Cannot open update folder: {e}", "打开更新目录失败: {e}"))?;
        return Ok(());
    }

    let open_status = Command::new("/usr/bin/open")
        .arg(installer_path.as_os_str())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| native_format!("Cannot open macOS disk image: {e}", "打开 macOS 安装镜像失败: {e}"))?;
    if !open_status.success() {
        return Err(native_format!(
            "Failed to open macOS disk image ({open_status})",
            "打开 macOS 安装镜像失败 ({open_status})"
        ));
    }
    if should_exit_app_after_installer_launch("macos", &name_lower, false) {
        schedule_app_exit(app, 450);
    }
    Ok(())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn launch_platform_installer(
    app: &AppHandle,
    installer_path: &Path,
    updates_dir: &Path,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let target = installer_path
        .parent()
        .unwrap_or(updates_dir)
        .to_string_lossy()
        .to_string();
    app.opener()
        .open_path(target, None::<&str>)
        .map_err(|e| native_format!("Cannot open installer folder: {e}", "打开更新包所在目录失败: {e}"))
}

// ============================================================================
// Pure-Rust FIPS 180-4 SHA-256 implementation (zero external crate dependency)
// ============================================================================

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub(crate) struct Sha256Hasher {
    state: [u32; 8],
    buffer: [u8; 64],
    buffer_len: usize,
    total_len: u64,
}

impl Sha256Hasher {
    pub(crate) fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
            ],
            buffer: [0u8; 64],
            buffer_len: 0,
            total_len: 0,
        }
    }

    fn compress_block(state: &mut [u32; 8], block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for (i, word) in w.iter_mut().take(16).enumerate() {
            let j = i * 4;
            *word = u32::from_be_bytes([block[j], block[j + 1], block[j + 2], block[j + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let mut a = state[0];
        let mut b = state[1];
        let mut c = state[2];
        let mut d = state[3];
        let mut e = state[4];
        let mut f = state[5];
        let mut g = state[6];
        let mut h = state[7];

        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    pub(crate) fn update(&mut self, mut input: &[u8]) {
        self.total_len = self.total_len.wrapping_add(input.len() as u64);
        if self.buffer_len > 0 {
            let needed = 64 - self.buffer_len;
            if input.len() < needed {
                self.buffer[self.buffer_len..self.buffer_len + input.len()].copy_from_slice(input);
                self.buffer_len += input.len();
                return;
            }
            self.buffer[self.buffer_len..64].copy_from_slice(&input[..needed]);
            let block = self.buffer;
            Self::compress_block(&mut self.state, &block);
            self.buffer_len = 0;
            input = &input[needed..];
        }

        while input.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&input[..64]);
            Self::compress_block(&mut self.state, &block);
            input = &input[64..];
        }

        if !input.is_empty() {
            self.buffer[..input.len()].copy_from_slice(input);
            self.buffer_len = input.len();
        }
    }

    pub(crate) fn finalize_hex(mut self) -> String {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buffer[self.buffer_len] = 0x80;
        self.buffer_len += 1;

        if self.buffer_len > 56 {
            for b in &mut self.buffer[self.buffer_len..64] {
                *b = 0;
            }
            let block = self.buffer;
            Self::compress_block(&mut self.state, &block);
            self.buffer_len = 0;
        }

        for b in &mut self.buffer[self.buffer_len..56] {
            *b = 0;
        }
        self.buffer[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buffer;
        Self::compress_block(&mut self.state, &block);

        let mut hex = String::with_capacity(64);
        for word in self.state {
            use std::fmt::Write;
            let _ = write!(&mut hex, "{word:08x}");
        }
        hex
    }
}

pub(crate) fn sha256_bytes(data: &[u8]) -> String {
    let mut hasher = Sha256Hasher::new();
    hasher.update(data);
    hasher.finalize_hex()
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| native_format!("Cannot open installer for validation: {e}", "打开安装包进行校验失败: {e}"))?;
    let mut hasher = Sha256Hasher::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| native_format!("Cannot read installer for validation: {e}", "读取安装包进行校验失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize_hex())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_nist_vectors() {
        assert_eq!(
            sha256_bytes(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_bytes(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_bytes(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn semver_comparison_handles_tags_and_multi_digit_numbers() {
        assert!(is_newer_version("0.3.1", "v0.3.2"));
        assert!(is_newer_version("v0.3.1", "0.4.0"));
        assert!(is_newer_version("0.3.2", "0.3.10"));
        assert!(!is_newer_version("0.3.10", "0.3.2"));
        assert!(!is_newer_version("0.3.1", "v0.3.1"));
        assert!(is_newer_version("0.3.1-beta.1", "0.3.1"));
        assert!(!is_newer_version("0.3.1", "0.3.1-beta.1"));
    }

    #[test]
    fn selects_expected_release_asset_per_os_and_arch() {
        let sample_assets = vec![
            GithubReleaseAsset {
                name: "Moonstone_0.3.2_aarch64.dmg".into(),
                browser_download_url:
                    "https://github.com/rshun/moonstone/releases/download/v0.3.2/Moonstone_0.3.2_aarch64.dmg".into(),
                size: 5188729,
                digest: Some("sha256:4649bd27bbe7405cb1dc2270dd3a3fef0242accee3db492a47a105f947a5af3f".into()),
            },
            GithubReleaseAsset {
                name: "Moonstone_0.3.2_x64-setup.exe".into(),
                browser_download_url:
                    "https://github.com/rshun/moonstone/releases/download/v0.3.2/Moonstone_0.3.2_x64-setup.exe".into(),
                size: 3482568,
                digest: Some("sha256:3b25b30d03c6c4d07ebf810e6fed7bb4030cd8f7aca836df652812e527db11e6".into()),
            },
            GithubReleaseAsset {
                name: "Moonstone_0.3.2_x64_en-US.msi".into(),
                browser_download_url:
                    "https://github.com/rshun/moonstone/releases/download/v0.3.2/Moonstone_0.3.2_x64_en-US.msi".into(),
                size: 4902912,
                digest: None,
            },
            GithubReleaseAsset {
                name: "Moonstone_aarch64.app.tar.gz".into(),
                browser_download_url:
                    "https://github.com/rshun/moonstone/releases/download/v0.3.2/Moonstone_aarch64.app.tar.gz".into(),
                size: 4897236,
                digest: None,
            },
            GithubReleaseAsset {
                name: "Moonstone_x64.app.tar.gz".into(),
                browser_download_url:
                    "https://github.com/rshun/moonstone/releases/download/v0.3.2/Moonstone_x64.app.tar.gz".into(),
                size: 5046505,
                digest: None,
            },
        ];

        assert_eq!(
            select_asset_for_platform(&sample_assets, "windows", "x86_64")
                .map(|a| a.name.as_str()),
            Some("Moonstone_0.3.2_x64-setup.exe")
        );
        assert_eq!(
            select_asset_for_platform(&sample_assets, "macos", "aarch64")
                .map(|a| a.name.as_str()),
            Some("Moonstone_aarch64.app.tar.gz")
        );
        assert_eq!(
            select_asset_for_platform(&sample_assets, "macos", "x86_64")
                .map(|a| a.name.as_str()),
            Some("Moonstone_x64.app.tar.gz")
        );
    }

    #[test]
    fn enforces_official_github_release_download_prefix() {
        assert!(validate_release_download_url(
            "https://github.com/rshun/moonstone/releases/download/v0.3.2/Moonstone_0.3.2_x64-setup.exe"
        )
        .is_ok());
        assert!(validate_release_download_url("https://evil.example.com/Moonstone.exe").is_err());
        assert!(
            parse_sha256_digest(Some(
                "sha256:3b25b30d03c6c4d07ebf810e6fed7bb4030cd8f7aca836df652812e527db11e6"
            ))
            .is_some()
        );
    }

    #[test]
    fn macos_dmg_and_windows_installers_auto_exit_while_linux_stays_open() {
        assert!(should_exit_app_after_installer_launch(
            "macos",
            "Moonstone_1.3.3_aarch64.dmg",
            false
        ));
        assert!(should_exit_app_after_installer_launch(
            "macos",
            "Moonstone_aarch64.app.tar.gz",
            true
        ));
        assert!(!should_exit_app_after_installer_launch(
            "macos",
            "Moonstone_aarch64.app.tar.gz",
            false
        ));
        assert!(should_exit_app_after_installer_launch(
            "windows",
            "Moonstone_1.3.3_x64-setup.exe",
            false
        ));
        assert!(should_exit_app_after_installer_launch(
            "windows",
            "Moonstone_1.3.3_x64_en-US.msi",
            false
        ));
        assert!(!should_exit_app_after_installer_launch(
            "linux",
            "Moonstone_1.3.3_amd64.deb",
            false
        ));
        let mac_dmg_msg =
            installing_progress_message_for_target("macos", "Moonstone_1.3.3_aarch64.dmg");
        assert!(
            mac_dmg_msg.contains("自动关闭") || mac_dmg_msg.contains("closing current app"),
            "unexpected macOS DMG message: {mac_dmg_msg}"
        );
    }

    #[test]
    fn missing_or_invalid_digest_blocks_auto_install_and_verify() {
        let valid_digest =
            "sha256:3b25b30d03c6c4d07ebf810e6fed7bb4030cd8f7aca836df652812e527db11e6";
        assert!(can_auto_install_asset(true, Some(valid_digest), "windows"));
        assert!(can_auto_install_asset(true, Some(valid_digest), "macos"));
        assert!(!can_auto_install_asset(true, None, "windows"));
        assert!(!can_auto_install_asset(true, Some(""), "macos"));
        assert!(!can_auto_install_asset(true, Some("sha256:short"), "windows"));
        assert!(!can_auto_install_asset(false, Some(valid_digest), "windows"));
        assert!(!can_auto_install_asset(true, Some(valid_digest), "linux"));

        assert!(require_expected_sha256(Some(valid_digest)).is_ok());
        assert!(require_expected_sha256(None).is_err());
        assert!(require_expected_sha256(Some("not-a-valid-hash")).is_err());
    }
}
