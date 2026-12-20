use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

const DELETED_SECRETS_FILE: &str = ".deleted_secrets.json";

fn deleted_secrets_path(data_dir: &Path) -> PathBuf {
    data_dir.join("secrets").join(DELETED_SECRETS_FILE)
}

fn read_deleted_secret_ids(data_dir: &Path) -> BTreeSet<String> {
    let path = deleted_secrets_path(data_dir);
    let Ok(raw) = std::fs::read_to_string(path) else {
        return BTreeSet::new();
    };
    serde_json::from_str::<BTreeSet<String>>(&raw).unwrap_or_default()
}

fn write_deleted_secret_ids(data_dir: &Path, ids: &BTreeSet<String>) -> Result<(), String> {
    let dir = data_dir.join("secrets");
    std::fs::create_dir_all(&dir).map_err(|_| native_text!("Cannot create local key store", "无法创建本机密钥存储目录"))?;
    let serialized =
        serde_json::to_string(ids).map_err(|_| native_text!("Cannot serialize key deletion state", "序列化密钥删除状态失败").to_string())?;
    let target = deleted_secrets_path(data_dir);
    let tmp = dir.join(format!(".deleted_secrets.{}.tmp", std::process::id()));
    std::fs::write(&tmp, serialized.as_bytes()).map_err(|_| native_text!("Cannot write key deletion marker", "写入密钥删除标记失败"))?;
    if let Err(err) = std::fs::rename(&tmp, &target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(native_format!("Cannot update key deletion marker: {err}", "更新密钥删除标记失败: {err}"));
    }
    Ok(())
}

pub(crate) fn is_secret_deleted(data_dir: &Path, secret_id: &str) -> bool {
    read_deleted_secret_ids(data_dir).contains(secret_id)
}

pub(crate) fn mark_secret_deleted(data_dir: &Path, secret_id: &str) -> Result<(), String> {
    let mut ids = read_deleted_secret_ids(data_dir);
    if ids.insert(secret_id.to_owned()) {
        write_deleted_secret_ids(data_dir, &ids)?;
    }
    Ok(())
}

pub(crate) fn clear_secret_deleted(data_dir: &Path, secret_id: &str) -> Result<(), String> {
    let mut ids = read_deleted_secret_ids(data_dir);
    if ids.remove(secret_id) {
        write_deleted_secret_ids(data_dir, &ids)?;
    }
    Ok(())
}

pub(crate) fn legacy_secret_id_for(secret_id: &str) -> &str {
    if secret_id == SYNC_PASSPHRASE_SECRET_ID {
        LEGACY_SYNC_PASSPHRASE_SECRET_ID
    } else {
        secret_id
    }
}

/// Shared lazy-migration + deletion-tombstone resolution logic used by macOS Keychain
/// (and unit-tested across all platforms).
#[allow(dead_code)]
pub(crate) fn load_with_legacy_fallback<FPrimary, FLegacy, FSave>(
    data_dir: &Path,
    secret_id: &str,
    mut read_primary: FPrimary,
    mut read_legacy: FLegacy,
    mut save_primary: FSave,
    not_found_msg: &str,
) -> Result<String, String>
where
    FPrimary: FnMut(&str) -> Result<Option<String>, String>,
    FLegacy: FnMut(&str) -> Result<Option<String>, String>,
    FSave: FnMut(&str, &str) -> Result<(), String>,
{
    if let Some(val) = read_primary(secret_id)? {
        return Ok(val);
    }
    if is_secret_deleted(data_dir, secret_id) {
        return Err(not_found_msg.to_owned());
    }
    let legacy_id = legacy_secret_id_for(secret_id);
    if let Some(val) = read_legacy(legacy_id)? {
        let _ = save_primary(secret_id, &val);
        return Ok(val);
    }
    Err(not_found_msg.to_owned())
}

#[allow(dead_code)]
pub(crate) fn has_with_legacy_fallback<FPrimary, FLegacy>(
    data_dir: &Path,
    secret_id: &str,
    mut exists_primary: FPrimary,
    mut exists_legacy: FLegacy,
) -> Result<bool, String>
where
    FPrimary: FnMut(&str) -> Result<bool, String>,
    FLegacy: FnMut(&str) -> Result<bool, String>,
{
    if exists_primary(secret_id)? {
        return Ok(true);
    }
    if is_secret_deleted(data_dir, secret_id) {
        return Ok(false);
    }
    exists_legacy(legacy_secret_id_for(secret_id))
}

#[allow(dead_code)]
pub(crate) fn delete_with_verification<FExists, FDelete>(
    data_dir: &Path,
    secret_id: &str,
    mut exists_primary: FExists,
    mut delete_primary: FDelete,
) -> Result<(), String>
where
    FExists: FnMut(&str) -> Result<bool, String>,
    FDelete: FnMut(&str) -> Result<bool, String>,
{
    if exists_primary(secret_id)? {
        let ok = delete_primary(secret_id)?;
        if !ok || exists_primary(secret_id)? {
            return Err(native_text!("Cannot delete key from system credentials. Check permissions.", "删除系统凭据库中的密钥失败，请检查钥匙串权限后重试").into());
        }
    }
    mark_secret_deleted(data_dir, secret_id)?;
    Ok(())
}

pub fn validate_secret_id(secret_id: &str) -> Result<(), String> {
    if secret_id.len() < 4 || secret_id.len() > 64 {
        return Err(native_text!("Key identifier must contain 4–64 characters", "密钥标识长度须为 4–64 位").into());
    }
    if !secret_id
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    {
        return Err(native_text!("Key identifier may contain letters, digits, underscores and hyphens only", "密钥标识仅允许字母、数字、下划线或短横线").into());
    }
    Ok(())
}

pub fn validate_secret_value(secret: &str) -> Result<(), String> {
    if secret.is_empty()
        || secret.len() > 8192
        || !secret
            .bytes()
            .all(|c| c.is_ascii_graphic() && c != b'"' && c != b'\\')
    {
        return Err(native_text!("Empty or invalid API key. Avoid spaces, quotes and backslashes.", "API 密钥为空或包含无效字符（不允许空格、引号或反斜杠）").into());
    }
    Ok(())
}

pub fn save_secret(data_dir: &Path, secret_id: &str, secret: &str) -> Result<(), String> {
    validate_secret_id(secret_id)?;
    validate_secret_value(secret)?;
    platform::save_secret(data_dir, secret_id, secret)?;
    clear_secret_deleted(data_dir, secret_id)?;
    Ok(())
}

pub fn load_secret(data_dir: &Path, secret_id: &str) -> Result<String, String> {
    validate_secret_id(secret_id)?;
    let secret = platform::load_secret(data_dir, secret_id)?;
    validate_secret_value(&secret)?;
    Ok(secret)
}

pub fn has_secret(data_dir: &Path, secret_id: &str) -> Result<bool, String> {
    validate_secret_id(secret_id)?;
    platform::has_secret(data_dir, secret_id)
}

pub fn delete_secret(data_dir: &Path, secret_id: &str) -> Result<(), String> {
    validate_secret_id(secret_id)?;
    platform::delete_secret(data_dir, secret_id)?;
    mark_secret_deleted(data_dir, secret_id)?;
    Ok(())
}

pub fn load_local_bot_token(data_dir: &Path, secret_id: &str) -> Result<String, String> {
    if !secret_id.starts_with("local_tok_") {
        return Err(native_text!("Only local agent-bot tokens may be read", "仅允许读取本地 agent-bot 令牌").into());
    }
    load_secret(data_dir, secret_id)
}

const SYNC_PASSPHRASE_SECRET_ID: &str = "moonstone_sync_e2ee_v1";
#[allow(dead_code)]
const LEGACY_SYNC_PASSPHRASE_SECRET_ID: &str = "mayflower_sync_e2ee_v1";

pub fn validate_passphrase(passphrase: &str) -> Result<(), String> {
    if passphrase.len() < 8 || passphrase.len() > 256 {
        return Err(native_text!("Sync passphrase must contain 8–256 characters", "同步加密口令长度须为 8–256 字节").into());
    }
    if passphrase.chars().any(|c| c.is_control()) {
        return Err(native_text!("Sync passphrase cannot contain control characters or line breaks", "同步加密口令不允许包含控制字符或换行符").into());
    }
    Ok(())
}

pub fn save_sync_passphrase(data_dir: &Path, passphrase: &str) -> Result<(), String> {
    validate_passphrase(passphrase)?;
    platform::save_secret(data_dir, SYNC_PASSPHRASE_SECRET_ID, passphrase)?;
    clear_secret_deleted(data_dir, SYNC_PASSPHRASE_SECRET_ID)?;
    Ok(())
}

pub fn load_sync_passphrase(data_dir: &Path) -> Result<String, String> {
    let pass = platform::load_secret(data_dir, SYNC_PASSPHRASE_SECRET_ID)?;
    validate_passphrase(&pass)?;
    Ok(pass)
}

pub fn has_sync_passphrase(data_dir: &Path) -> Result<bool, String> {
    platform::has_secret(data_dir, SYNC_PASSPHRASE_SECRET_ID)
}

pub fn delete_sync_passphrase(data_dir: &Path) -> Result<(), String> {
    platform::delete_secret(data_dir, SYNC_PASSPHRASE_SECRET_ID)?;
    mark_secret_deleted(data_dir, SYNC_PASSPHRASE_SECRET_ID)?;
    Ok(())
}

pub(crate) fn migrate_legacy_dpapi_secrets(
    legacy_data_dir: &Path,
    new_data_dir: &Path,
) -> Result<usize, String> {
    platform::migrate_legacy_dpapi_secrets(legacy_data_dir, new_data_dir)
}

#[cfg(windows)]
mod platform {
    use std::ffi::c_void;
    use std::path::{Path, PathBuf};

    #[repr(C)]
    struct CryptDataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x01;

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const CryptDataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const CryptDataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut CryptDataBlob,
        ) -> i32;

        fn CryptUnprotectData(
            p_data_in: *const CryptDataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const CryptDataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut CryptDataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    fn secret_path(data_dir: &Path, secret_id: &str) -> PathBuf {
        data_dir.join("secrets").join(format!("{secret_id}.dpapi"))
    }

    fn entropy_bytes_with_prefix(prefix: &str, secret_id: &str) -> Vec<u8> {
        format!("{prefix}:{secret_id}").into_bytes()
    }

    fn entropy_bytes(secret_id: &str) -> Vec<u8> {
        entropy_bytes_with_prefix("moonstone.api_secret.v1", secret_id)
    }

    fn legacy_entropy_bytes(secret_id: &str) -> Vec<u8> {
        entropy_bytes_with_prefix("mayflower.api_secret.v1", secret_id)
    }

    fn dpapi_protect_with_entropy(plain: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
        let mut plain_buf = plain.to_vec();
        let mut entropy_buf = entropy.to_vec();
        let in_blob = CryptDataBlob {
            cb_data: u32::try_from(plain_buf.len()).map_err(|_| native_text!("Key too long", "密钥长度超出限制"))?,
            pb_data: plain_buf.as_mut_ptr(),
        };
        let entropy_blob = CryptDataBlob {
            cb_data: u32::try_from(entropy_buf.len()).map_err(|_| native_text!("Entropy too long", "熵长度超出限制"))?,
            pb_data: entropy_buf.as_mut_ptr(),
        };
        let mut out_blob = CryptDataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        let ok = unsafe {
            CryptProtectData(
                &in_blob,
                std::ptr::null(),
                &entropy_blob,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        plain_buf.fill(0);
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err(native_text!("Windows DPAPI encryption failed", "Windows DPAPI 加密保存密钥失败").into());
        }
        let cipher = unsafe {
            let slice = std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize);
            let vec = slice.to_vec();
            LocalFree(out_blob.pb_data.cast::<c_void>());
            vec
        };
        Ok(cipher)
    }

    fn dpapi_protect(plain: &[u8], secret_id: &str) -> Result<Vec<u8>, String> {
        let entropy = entropy_bytes(secret_id);
        dpapi_protect_with_entropy(plain, &entropy)
    }

    fn dpapi_unprotect_with_entropy(cipher: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
        let mut cipher_buf = cipher.to_vec();
        let mut entropy_buf = entropy.to_vec();
        let in_blob = CryptDataBlob {
            cb_data: u32::try_from(cipher_buf.len()).map_err(|_| native_text!("Ciphertext too long", "密文长度超出限制"))?,
            pb_data: cipher_buf.as_mut_ptr(),
        };
        let entropy_blob = CryptDataBlob {
            cb_data: u32::try_from(entropy_buf.len()).map_err(|_| native_text!("Entropy too long", "熵长度超出限制"))?,
            pb_data: entropy_buf.as_mut_ptr(),
        };
        let mut out_blob = CryptDataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &in_blob,
                std::ptr::null_mut(),
                &entropy_blob,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err(native_text!("Cannot decrypt saved API key. Save it again.", "无法解密已保存的 API 密钥，请重新输入并保存").into());
        }
        let plain = unsafe {
            let slice = std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize);
            let vec = slice.to_vec();
            std::ptr::write_bytes(out_blob.pb_data, 0, out_blob.cb_data as usize);
            LocalFree(out_blob.pb_data.cast::<c_void>());
            vec
        };
        Ok(plain)
    }

    fn dpapi_unprotect(cipher: &[u8], secret_id: &str) -> Result<Vec<u8>, String> {
        let entropy = entropy_bytes(secret_id);
        dpapi_unprotect_with_entropy(cipher, &entropy)
    }

    pub fn migrate_legacy_dpapi_secrets(
        legacy_data_dir: &Path,
        new_data_dir: &Path,
    ) -> Result<usize, String> {
        let legacy_dir = legacy_data_dir.join("secrets");
        if !legacy_dir.is_dir() {
            return Ok(0);
        }
        let new_dir = new_data_dir.join("secrets");
        let entries = std::fs::read_dir(&legacy_dir)
            .map_err(|e| native_format!("Cannot read legacy key directory: {e}", "无法读取旧密钥目录: {e}"))?;
        let mut migrated = 0usize;
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("dpapi") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if super::validate_secret_id(stem).is_err()
                && stem != super::LEGACY_SYNC_PASSPHRASE_SECRET_ID
            {
                continue;
            }
            let target_id = if stem == super::LEGACY_SYNC_PASSPHRASE_SECRET_ID {
                super::SYNC_PASSPHRASE_SECRET_ID
            } else {
                stem
            };
            let target_path = secret_path(new_data_dir, target_id);
            if target_path.exists() || super::is_secret_deleted(new_data_dir, target_id) {
                continue;
            }
            let cipher = std::fs::read(&path)
                .map_err(|e| native_format!("Cannot read legacy encrypted key {stem}: {e}", "无法读取旧加密密钥 {stem}: {e}"))?;
            let old_entropy = legacy_entropy_bytes(stem);
            let mut plain = dpapi_unprotect_with_entropy(&cipher, &old_entropy)
                .map_err(|_| native_format!("Cannot decrypt legacy key {stem}", "无法解密旧加密密钥 {stem}"))?;
            let new_cipher = dpapi_protect(&plain, target_id)?;
            plain.fill(0);

            std::fs::create_dir_all(&new_dir).map_err(|_| native_text!("Cannot create local key store", "无法创建本机密钥存储目录"))?;
            let tmp = new_dir.join(format!(".{target_id}.{}.tmp", std::process::id()));
            std::fs::write(&tmp, &new_cipher).map_err(|_| native_text!("Cannot write migrated key file", "无法写入迁移后的加密密钥文件"))?;
            if let Err(err) = std::fs::rename(&tmp, &target_path) {
                let _ = std::fs::remove_file(&tmp);
                return Err(native_format!("Cannot save migrated key: {err}", "保存迁移后的加密密钥失败: {err}"));
            }
            migrated += 1;
        }
        Ok(migrated)
    }

    #[cfg(test)]
    pub(crate) fn save_legacy_dpapi_for_test(
        data_dir: &Path,
        secret_id: &str,
        secret: &str,
    ) -> Result<(), String> {
        let dir = data_dir.join("secrets");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let entropy = legacy_entropy_bytes(secret_id);
        let cipher = dpapi_protect_with_entropy(secret.as_bytes(), &entropy)?;
        std::fs::write(secret_path(data_dir, secret_id), cipher).map_err(|e| e.to_string())
    }

    pub fn save_secret(data_dir: &Path, secret_id: &str, secret: &str) -> Result<(), String> {
        let dir = data_dir.join("secrets");
        std::fs::create_dir_all(&dir).map_err(|_| native_text!("Cannot create local key store", "无法创建本机密钥存储目录"))?;
        let cipher = dpapi_protect(secret.as_bytes(), secret_id)?;
        let target = secret_path(data_dir, secret_id);
        let tmp = dir.join(format!(".{secret_id}.{}.tmp", std::process::id()));
        std::fs::write(&tmp, &cipher).map_err(|_| native_text!("Cannot write encrypted key file", "无法写入加密密钥文件"))?;
        if let Err(err) = std::fs::rename(&tmp, &target) {
            let _ = std::fs::remove_file(&tmp);
            return Err(native_format!("Cannot save encrypted key file: {err}", "保存加密密钥文件失败: {err}"));
        }
        Ok(())
    }

    pub fn load_secret(data_dir: &Path, secret_id: &str) -> Result<String, String> {
        let path = secret_path(data_dir, secret_id);
        let cipher =
            std::fs::read(&path).map_err(|_| native_text!("Saved API key missing. Save it in bot settings.", "未找到已保存的 API 密钥，请在 Bot 设置中输入密钥"))?;
        let mut plain = dpapi_unprotect(&cipher, secret_id)?;
        let out = String::from_utf8(plain.clone())
            .map_err(|_| native_text!("Invalid saved API key encoding. Save it again.", "已保存的 API 密钥编码无效，请重新保存").to_string());
        plain.fill(0);
        out
    }

    pub fn has_secret(data_dir: &Path, secret_id: &str) -> Result<bool, String> {
        Ok(secret_path(data_dir, secret_id).is_file())
    }

    pub fn delete_secret(data_dir: &Path, secret_id: &str) -> Result<(), String> {
        let path = secret_path(data_dir, secret_id);
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(native_text!("Cannot delete saved API key", "删除已保存的 API 密钥失败").into()),
        }
    }
}

#[cfg(any(target_os = "macos", test))]
fn keychain_query_found(code: Option<i32>) -> Result<bool, String> {
    match code {
        Some(0) => Ok(true),
        Some(44) => Ok(false), // errSecItemNotFound (-25300) as an 8-bit exit status
        _ => Err(native_text!("Cannot verify macOS Keychain state", "无法确认 macOS Keychain 项目状态，请检查钥匙串权限").into()),
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::io::Write;
    use std::path::Path;
    use std::process::{Command, Stdio};

    const SERVICE: &str = "com.moonstone.workbench.api";
    const LEGACY_SERVICE: &str = "com.mayflower.workbench.api";
    const HEX_PREFIX: &str = "mshex:";
    const LEGACY_HEX_PREFIX: &str = "mfhex:";

    fn encode_hex(raw: &[u8]) -> String {
        let mut out = String::with_capacity(HEX_PREFIX.len() + raw.len() * 2);
        out.push_str(HEX_PREFIX);
        for b in raw {
            out.push_str(&format!("{b:02x}"));
        }
        out
    }

    fn decode_value(raw: &str) -> Result<String, String> {
        let trimmed = raw.trim();
        let hex_opt = trimmed
            .strip_prefix(HEX_PREFIX)
            .or_else(|| trimmed.strip_prefix(LEGACY_HEX_PREFIX));
        let Some(hex) = hex_opt else {
            return Ok(trimmed.to_owned());
        };
        if hex.len() % 2 != 0 {
            return Err(native_text!("Invalid Keychain key format", "Keychain 密钥格式无效").into());
        }
        let mut bytes = Vec::with_capacity(hex.len() / 2);
        for chunk in hex.as_bytes().chunks_exact(2) {
            let s = std::str::from_utf8(chunk).map_err(|_| native_text!("Invalid Keychain key encoding", "Keychain 密钥编码无效"))?;
            let b = u8::from_str_radix(s, 16).map_err(|_| native_text!("Invalid Keychain key encoding", "Keychain 密钥编码无效"))?;
            bytes.push(b);
        }
        String::from_utf8(bytes).map_err(|_| native_text!("Invalid Keychain key encoding", "Keychain 密钥编码无效").into())
    }

    fn find_password(service: &str, secret_id: &str) -> Result<Option<String>, String> {
        let output = Command::new("/usr/bin/security")
            .args([
                "find-generic-password",
                "-a",
                secret_id,
                "-s",
                service,
                "-w",
            ])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map_err(|_| native_text!("Cannot read macOS Keychain", "无法读取 macOS Keychain"))?;
        if !super::keychain_query_found(output.status.code())? {
            return Ok(None);
        }
        let raw = String::from_utf8(output.stdout).map_err(|_| native_text!("Invalid Keychain key encoding", "Keychain 密钥编码无效"))?;
        decode_value(&raw).map(Some)
    }

    fn exists_in_service(service: &str, secret_id: &str) -> Result<bool, String> {
        let status = Command::new("/usr/bin/security")
            .args(["find-generic-password", "-a", secret_id, "-s", service])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| native_text!("Cannot query macOS Keychain", "无法查询 macOS Keychain"))?;
        super::keychain_query_found(status.code())
    }

    pub fn migrate_legacy_dpapi_secrets(
        _legacy_data_dir: &Path,
        _new_data_dir: &Path,
    ) -> Result<usize, String> {
        // macOS lazily migrates Keychain items on read to avoid repeated system prompts.
        Ok(0)
    }

    pub fn save_secret(_data_dir: &Path, secret_id: &str, secret: &str) -> Result<(), String> {
        // Pass the secret via `security -i` stdin so it never appears in process arguments.
        let mut child = Command::new("/usr/bin/security")
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| native_text!("Cannot access macOS Keychain", "无法调用 macOS Keychain (security)"))?;
        let encoded = encode_hex(secret.as_bytes());
        let line = format!("add-generic-password -U -a {secret_id} -s {SERVICE} -w {encoded}\n");
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(line.as_bytes())
                .map_err(|_| native_text!("Cannot write macOS Keychain", "无法写入 macOS Keychain"))?;
        }
        let status = child.wait().map_err(|_| native_text!("Unexpected macOS Keychain save error", "macOS Keychain 保存异常"))?;
        if !status.success() {
            return Err(native_text!("macOS Keychain save failed", "macOS Keychain 保存密钥失败").into());
        }
        Ok(())
    }

    pub fn load_secret(data_dir: &Path, secret_id: &str) -> Result<String, String> {
        super::load_with_legacy_fallback(
            data_dir,
            secret_id,
            |id| find_password(SERVICE, id),
            |legacy_id| find_password(LEGACY_SERVICE, legacy_id),
            |id, val| save_secret(data_dir, id, val),
            native_text!("Key not found in macOS Keychain", "未在 macOS Keychain 找到已保存的 API 密钥，请在 Bot 设置中输入密钥"),
        )
    }

    pub fn has_secret(data_dir: &Path, secret_id: &str) -> Result<bool, String> {
        super::has_with_legacy_fallback(
            data_dir,
            secret_id,
            |id| exists_in_service(SERVICE, id),
            |legacy_id| exists_in_service(LEGACY_SERVICE, legacy_id),
        )
    }

    pub fn delete_secret(data_dir: &Path, secret_id: &str) -> Result<(), String> {
        super::delete_with_verification(
            data_dir,
            secret_id,
            |id| exists_in_service(SERVICE, id),
            |id| {
                let status = Command::new("/usr/bin/security")
                    .args(["delete-generic-password", "-a", id, "-s", SERVICE])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .map_err(|_| native_text!("Cannot delete macOS Keychain item", "无法删除 macOS Keychain 密钥").to_string())?;
                Ok(status.success())
            },
        )
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    use std::path::Path;

    pub fn migrate_legacy_dpapi_secrets(
        _legacy_data_dir: &Path,
        _new_data_dir: &Path,
    ) -> Result<usize, String> {
        Ok(0)
    }

    pub fn save_secret(_data_dir: &Path, _secret_id: &str, _secret: &str) -> Result<(), String> {
        Err(native_text!("Encrypted key storage unsupported on this system. Use environment variables.", "当前系统暂不支持内置加密保存密钥，请改用环境变量模式").into())
    }

    pub fn load_secret(_data_dir: &Path, _secret_id: &str) -> Result<String, String> {
        Err(native_text!("Encrypted key storage unsupported on this system. Use environment variables.", "当前系统暂不支持内置加密保存密钥，请改用环境变量模式").into())
    }

    pub fn has_secret(_data_dir: &Path, _secret_id: &str) -> Result<bool, String> {
        Ok(false)
    }

    pub fn delete_secret(_data_dir: &Path, _secret_id: &str) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keychain_lookup_only_accepts_explicit_not_found() {
        assert_eq!(keychain_query_found(Some(0)), Ok(true));
        assert_eq!(keychain_query_found(Some(44)), Ok(false));
        assert!(keychain_query_found(Some(1)).is_err());
        assert!(keychain_query_found(None).is_err());
    }

    #[test]
    fn validates_secret_ids_and_values() {
        assert!(validate_secret_id("sec_bot_1234").is_ok());
        for bad in ["", "abc", "../escape", "bad/id", "bad space", "bad.id"] {
            assert!(validate_secret_id(bad).is_err(), "should reject {bad}");
        }
        assert!(validate_secret_value("sk-test-123456").is_ok());
        for bad in ["", "has space", "has\"quote", "has\\slash", "中文"] {
            assert!(validate_secret_value(bad).is_err(), "should reject {bad}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn dpapi_round_trip_overwrite_tamper_and_delete() {
        let dir =
            std::env::temp_dir().join(format!("moonstone_secrets_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let sid = "sec_test_roundtrip";

        assert!(!has_secret(&dir, sid).unwrap());
        save_secret(&dir, sid, "sk-example-first-0001").unwrap();
        assert!(has_secret(&dir, sid).unwrap());
        assert_eq!(load_secret(&dir, sid).unwrap(), "sk-example-first-0001");

        // Ensure ciphertext on disk does not contain plaintext.
        let path = dir.join("secrets").join(format!("{sid}.dpapi"));
        let disk = std::fs::read(&path).unwrap();
        assert!(!disk.windows(10).any(|w| w == b"sk-example"));

        // Overwrite works cleanly.
        save_secret(&dir, sid, "sk-example-second-0002").unwrap();
        assert_eq!(load_secret(&dir, sid).unwrap(), "sk-example-second-0002");

        // Wrong secret_id fails due to bound entropy.
        let copy_id = "sec_test_wrong_entropy";
        std::fs::copy(&path, dir.join("secrets").join(format!("{copy_id}.dpapi"))).unwrap();
        assert!(load_secret(&dir, copy_id).is_err());

        // Tampered ciphertext fails.
        let mut tampered = disk.clone();
        if let Some(last) = tampered.last_mut() {
            *last ^= 0xFF;
        }
        std::fs::write(&path, tampered).unwrap();
        assert!(load_secret(&dir, sid).is_err());

        delete_secret(&dir, sid).unwrap();
        delete_secret(&dir, copy_id).unwrap();
        assert!(!has_secret(&dir, sid).unwrap());

        // Namespace isolation: local_bot_token reader must reject external API secret IDs.
        save_secret(&dir, "sec_external_1", "sk-external-secret").unwrap();
        assert!(load_local_bot_token(&dir, "sec_external_1").is_err());
        save_secret(&dir, "local_tok_bot_1", "desktop_token_abc").unwrap();
        assert_eq!(
            load_local_bot_token(&dir, "local_tok_bot_1").unwrap(),
            "desktop_token_abc"
        );
        delete_secret(&dir, "sec_external_1").unwrap();
        delete_secret(&dir, "local_tok_bot_1").unwrap();

        // Sync E2EE passphrase supports spaces and isolates from general API secrets.
        assert!(!has_sync_passphrase(&dir).unwrap());
        assert!(validate_passphrase("short").is_err());
        assert!(validate_passphrase("has\nnewline123").is_err());
        save_sync_passphrase(&dir, "correct horse battery staple").unwrap();
        assert!(has_sync_passphrase(&dir).unwrap());
        assert_eq!(
            load_sync_passphrase(&dir).unwrap(),
            "correct horse battery staple"
        );
        delete_sync_passphrase(&dir).unwrap();
        assert!(!has_sync_passphrase(&dir).unwrap());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn dpapi_migrates_legacy_mayflower_secrets_without_deleting_originals() {
        let root = std::env::temp_dir().join(format!(
            "moonstone_secrets_migrate_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let legacy_dir = root.join("dev.mayflower.workbench");
        let new_dir = root.join("dev.moonstone.workbench");
        let _ = std::fs::remove_dir_all(&root);

        platform::save_legacy_dpapi_for_test(&legacy_dir, "sec_legacy_api", "sk-legacy-123456")
            .unwrap();
        platform::save_legacy_dpapi_for_test(
            &legacy_dir,
            LEGACY_SYNC_PASSPHRASE_SECRET_ID,
            "legacy passphrase words",
        )
        .unwrap();

        let count = migrate_legacy_dpapi_secrets(&legacy_dir, &new_dir).unwrap();
        assert_eq!(count, 2);
        assert_eq!(load_secret(&new_dir, "sec_legacy_api").unwrap(), "sk-legacy-123456");
        assert_eq!(load_sync_passphrase(&new_dir).unwrap(), "legacy passphrase words");

        // Legacy originals remain intact.
        assert!(legacy_dir
            .join("secrets")
            .join("sec_legacy_api.dpapi")
            .is_file());
        assert!(legacy_dir
            .join("secrets")
            .join(format!("{LEGACY_SYNC_PASSPHRASE_SECRET_ID}.dpapi"))
            .is_file());

        // Second run is idempotent and skips already-migrated files.
        assert_eq!(migrate_legacy_dpapi_secrets(&legacy_dir, &new_dir).unwrap(), 0);

        // Deleting a migrated secret records a tombstone so re-running migration does NOT resurrect it.
        delete_secret(&new_dir, "sec_legacy_api").unwrap();
        assert!(!has_secret(&new_dir, "sec_legacy_api").unwrap());
        assert_eq!(migrate_legacy_dpapi_secrets(&legacy_dir, &new_dir).unwrap(), 0);
        assert!(!has_secret(&new_dir, "sec_legacy_api").unwrap());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn deleted_secret_tombstone_blocks_legacy_keychain_fallback_and_verifies_delete() {
        use std::collections::HashMap;
        use std::cell::RefCell;

        let dir = std::env::temp_dir().join(format!(
            "moonstone_keychain_fallback_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = std::fs::remove_dir_all(&dir);

        let primary = RefCell::new(HashMap::<String, String>::new());
        let mut legacy = HashMap::<String, String>::new();
        legacy.insert("sec_mac_1".to_owned(), "sk-legacy-mac-key".to_owned());
        legacy.insert(
            LEGACY_SYNC_PASSPHRASE_SECRET_ID.to_owned(),
            "legacy-mac-passphrase".to_owned(),
        );

        // 1. Lazy migration populates primary from legacy when not deleted.
        let loaded = load_with_legacy_fallback(
            &dir,
            "sec_mac_1",
            |id| Ok(primary.borrow().get(id).cloned()),
            |leg_id| Ok(legacy.get(leg_id).cloned()),
            |id, val| {
                primary.borrow_mut().insert(id.to_owned(), val.to_owned());
                Ok(())
            },
            "not found",
        )
        .unwrap();
        assert_eq!(loaded, "sk-legacy-mac-key");
        assert!(primary.borrow().contains_key("sec_mac_1"));

        // 2. Failed primary delete (command exit false / item still exists) returns error and does NOT silently pass.
        let failed_del = delete_with_verification(
            &dir,
            "sec_mac_1",
            |id| Ok(primary.borrow().contains_key(id)),
            |_id| Ok(false),
        );
        assert!(failed_del.is_err());
        assert!(!is_secret_deleted(&dir, "sec_mac_1"));

        // 3. Successful delete removes primary and records tombstone; legacy item remains untouched for rollback,
        //    yet neither has_with_legacy_fallback nor load_with_legacy_fallback resurrects it!
        delete_with_verification(
            &dir,
            "sec_mac_1",
            |id| Ok(primary.borrow().contains_key(id)),
            |id| {
                primary.borrow_mut().remove(id);
                Ok(true)
            },
        )
        .unwrap();
        assert!(is_secret_deleted(&dir, "sec_mac_1"));
        assert!(
            !has_with_legacy_fallback(
                &dir,
                "sec_mac_1",
                |id| Ok(primary.borrow().contains_key(id)),
                |leg_id| Ok(legacy.contains_key(leg_id)),
            )
            .unwrap()
        );
        assert!(
            load_with_legacy_fallback(
                &dir,
                "sec_mac_1",
                |id| Ok(primary.borrow().get(id).cloned()),
                |leg_id| Ok(legacy.get(leg_id).cloned()),
                |id, val| {
                    primary.borrow_mut().insert(id.to_owned(), val.to_owned());
                    Ok(())
                },
                "not found",
            )
            .is_err()
        );
        assert!(!primary.borrow().contains_key("sec_mac_1"));

        // 4. Sync passphrase legacy mapping obeys deletion tombstones too.
        delete_with_verification(
            &dir,
            SYNC_PASSPHRASE_SECRET_ID,
            |_id| Ok(false),
            |_id| Ok(true),
        )
        .unwrap();
        assert!(
            !has_with_legacy_fallback(
                &dir,
                SYNC_PASSPHRASE_SECRET_ID,
                |_id| Ok(false),
                |leg_id| Ok(legacy.contains_key(leg_id)),
            )
            .unwrap()
        );

        // 5. Saving a brand-new rotated secret clears the tombstone.
        clear_secret_deleted(&dir, "sec_mac_1").unwrap();
        assert!(!is_secret_deleted(&dir, "sec_mac_1"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
