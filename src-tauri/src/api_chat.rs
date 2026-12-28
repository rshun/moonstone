#[path = "anthropic.rs"]
mod anthropic;
#[path = "direct.rs"]
mod direct;
use crate::usage_ledger::{self, LedgerRecord, NormalizedUsage};
use crate::{extensions, mcp_client, secrets, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::Instant;
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
struct RequestRegistry {
    active: HashMap<String, Child>,
    cancelled: VecDeque<String>,
}

impl RequestRegistry {
    fn is_cancelled(&self, id: &str) -> bool {
        self.cancelled.iter().any(|item| item == id)
    }

    fn mark_cancelled(&mut self, id: &str) {
        let clean = id.trim();
        if clean.is_empty() || self.is_cancelled(clean) {
            return;
        }
        if self.cancelled.len() >= 256 {
            self.cancelled.pop_front();
        }
        self.cancelled.push_back(clean.to_owned());
    }
}

static REQUESTS: LazyLock<Mutex<RequestRegistry>> =
    LazyLock::new(|| Mutex::new(RequestRegistry::default()));

const STATUS_MARKER: &str = "\n__MF_HTTP_STATUS__:";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiProfile {
    provider: String,
    #[serde(default)]
    key_env: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    auth_mode: Option<String>,
    #[serde(default)]
    secret_id: Option<String>,
    #[serde(default)]
    base_url: Option<String>,
    #[serde(default)]
    channel: Option<String>,
    #[serde(default)]
    pub(crate) direct_mode: Option<String>,
    #[serde(default)]
    pub(crate) thinking_budget: Option<u32>,
    #[serde(default)]
    pub(crate) reasoning_effort: Option<String>,
    #[serde(default)]
    pub(crate) timeout_minutes: Option<u32>,
}

pub(crate) fn sanitize_reasoning_effort(raw: Option<&str>) -> Result<Option<&'static str>, String> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match trimmed {
        "none" => Ok(Some("none")),
        "low" => Ok(Some("low")),
        "medium" => Ok(Some("medium")),
        "high" => Ok(Some("high")),
        "xhigh" => Ok(Some("xhigh")),
        _ => Err(native_text!("Reasoning effort must be none, low, medium, high or xhigh", "思考强度仅支持 none / low / medium / high / xhigh").into()),
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiImageInput {
    pub mime: String,
    pub data_base64: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone, Default, Deserialize, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApiChatUsage {
    pub input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_write_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
}

pub(super) fn normalized_to_api_usage(u: &NormalizedUsage) -> ApiChatUsage {
    let total_tokens = u.total_tokens_provider.or_else(|| {
        u.input_tokens.zip(u.output_tokens).map(|(i, o)| {
            i.saturating_add(u.cached_input_tokens.unwrap_or(0))
                .saturating_add(u.cache_write_tokens.unwrap_or(0))
                .saturating_add(o)
        })
    });
    ApiChatUsage {
        input_tokens: u.input_tokens,
        cached_input_tokens: u.cached_input_tokens,
        cache_write_tokens: u.cache_write_tokens,
        output_tokens: u.output_tokens,
        reasoning_tokens: u.reasoning_tokens,
        total_tokens,
    }
}

#[derive(Clone, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApiChatResult {
    pub content: String,
    pub reasoning: Option<String>,
    pub usage: Option<ApiChatUsage>,
    pub duration_ms: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiChatChunkEvent {
    pub request_id: String,
    pub delta: Option<String>,
    pub reasoning_delta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_text: Option<String>,
}

#[derive(Deserialize, Serialize)]
pub struct Turn {
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub images: Vec<ApiImageInput>,
}

pub(super) fn emit_chunk(
    app: Option<&AppHandle>,
    request_id: &str,
    delta: Option<String>,
    reasoning_delta: Option<String>,
) {
    let Some(handle) = app else {
        return;
    };
    let has_text = delta.as_ref().is_some_and(|s| !s.is_empty());
    let has_reasoning = reasoning_delta.as_ref().is_some_and(|s| !s.is_empty());
    if !has_text && !has_reasoning {
        return;
    }
    let _ = handle.emit(
        "api-chat-chunk",
        ApiChatChunkEvent {
            request_id: request_id.to_owned(),
            delta: delta.filter(|s| !s.is_empty()),
            reasoning_delta: reasoning_delta.filter(|s| !s.is_empty()),
            reset: None,
            status_text: None,
        },
    );
}

pub(super) fn emit_status_reset(app: Option<&AppHandle>, request_id: &str, status_text: &str) {
    let Some(handle) = app else {
        return;
    };
    let _ = handle.emit(
        "api-chat-chunk",
        ApiChatChunkEvent {
            request_id: request_id.to_owned(),
            delta: None,
            reasoning_delta: None,
            reset: Some(true),
            status_text: Some(status_text.to_owned()),
        },
    );
}

pub(super) fn emit_status(app: Option<&AppHandle>, request_id: &str, status_text: &str) {
    let Some(handle) = app else {
        return;
    };
    let _ = handle.emit(
        "api-chat-chunk",
        ApiChatChunkEvent {
            request_id: request_id.to_owned(),
            delta: None,
            reasoning_delta: None,
            reset: None,
            status_text: Some(status_text.to_owned()),
        },
    );
}

fn normalize_base_url(base: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(base.trim()).map_err(|_| native_text!("Invalid API URL", "API 地址无效"))?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if !(url.scheme() == "https" || (local && url.scheme() == "http"))
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(native_text!("Use HTTPS (HTTP allowed locally) without credentials, query or fragment", "API 地址需要 HTTPS（本机可用 HTTP），不能包含凭据、查询或片段").into());
    }
    Ok(url)
}

fn endpoint(base: &str) -> Result<String, String> {
    let mut url = normalize_base_url(base)?;
    let path = url.path().trim_end_matches('/');
    if !path.ends_with("/chat/completions") {
        url.set_path(&format!("{path}/chat/completions"));
    }
    Ok(url.to_string())
}

fn models_endpoint(base: &str) -> Result<String, String> {
    let mut url = normalize_base_url(base)?;
    let mut path = url.path().trim_end_matches('/');
    if let Some(prefix) = path.strip_suffix("/chat/completions") {
        path = prefix.trim_end_matches('/');
    }
    if !path.ends_with("/models") {
        url.set_path(&format!("{path}/models"));
    }
    Ok(url.to_string())
}

fn is_loopback_base_url(base: &str) -> bool {
    let Ok(url) = normalize_base_url(base) else {
        return false;
    };
    matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
}

fn default_local_base_url(provider: &str) -> Option<&'static str> {
    match provider {
        "ollama" => Some("http://127.0.0.1:11434/v1"),
        "lmstudio" => Some("http://127.0.0.1:1234/v1"),
        _ => None,
    }
}

fn resolve_auth_mode(profile: &ApiProfile) -> Result<&'static str, String> {
    match profile.auth_mode.as_deref() {
        Some("none") => {
            if matches!(profile.provider.as_str(), "ollama" | "lmstudio") {
                Ok("none")
            } else {
                Err(native_text!("Only local models (Ollama or LM Studio) support keyless access", "仅本机模型（Ollama / LM Studio）支持免密钥模式").into())
            }
        }
        Some("stored") => Ok("stored"),
        Some("env") => Ok("env"),
        Some(_) => Err(native_text!("Unknown key authentication mode", "未知密钥认证模式").into()),
        None => {
            if matches!(profile.provider.as_str(), "ollama" | "lmstudio") {
                Ok("none")
            } else if profile
                .secret_id
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
            {
                Ok("stored")
            } else {
                Ok("env")
            }
        }
    }
}

fn validate_key_env(name: &str) -> Result<&str, String> {
    let prefix = name
        .strip_suffix("_API_KEY")
        .ok_or(native_text!("Variable name must end in _API_KEY", "变量名须以 _API_KEY 结尾"))?;
    if prefix.is_empty()
        || name.len() > 100
        || !prefix
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
    {
        return Err(native_text!("Use uppercase letters, digits and underscores only", "环境变量名只允许大写字母、数字和下划线").into());
    }
    Ok(prefix)
}

fn resolve_base_and_key(
    profile: &ApiProfile,
    data_dir: Option<&Path>,
    require_model: bool,
) -> Result<(String, String), String> {
    if require_model && (profile.model.trim().is_empty() || profile.model.len() > 200) {
        return Err(native_text!("Enter a valid model name", "请填写有效模型名称").into());
    }

    let auth_mode = resolve_auth_mode(profile)?;
    let (base, key) = match auth_mode {
        "none" => {
            let default_base = default_local_base_url(&profile.provider)
                .ok_or(native_text!("Only Ollama and LM Studio support keyless access", "仅 Ollama / LM Studio 支持免密钥连接"))?;
            let base = profile
                .base_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(default_base)
                .to_owned();
            if !is_loopback_base_url(&base) {
                return Err(
                    native_text!("Keyless local models require 127.0.0.1 or localhost", "合规与安全限制：本机免密钥模型仅允许连接 127.0.0.1 / localhost / [::1]").into(),
                );
            }
            (base, String::new())
        }
        "stored" => {
            let sid = profile
                .secret_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or(native_text!("Enter and save the API key first", "请先填写并保存 API 密钥"))?;
            let dir = data_dir.ok_or(native_text!("Local key storage directory unavailable", "找不到本机密钥存储目录"))?;
            let key = secrets::load_secret(dir, sid)?;
            let base = match profile.provider.as_str() {
                "deepseek" => "https://api.deepseek.com".to_owned(),
                "anthropic" => profile
                    .base_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("https://api.anthropic.com")
                    .to_owned(),
                "compatible" => profile
                    .base_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or(native_text!("Enter a compatible API base URL", "请填写兼容接口地址 (Base URL)"))?
                    .to_owned(),
                "ollama" => profile
                    .base_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("http://127.0.0.1:11434/v1")
                    .to_owned(),
                "lmstudio" => profile
                    .base_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("http://127.0.0.1:1234/v1")
                    .to_owned(),
                _ => return Err(native_text!("Unsupported provider", "服务商不支持").into()),
            };
            (base, key)
        }
        "env" => {
            let name = &profile.key_env;
            let prefix = validate_key_env(name)?;
            // Keep the destination paired with the secret outside the webview and saved workspace.
            let base = match profile.provider.as_str() {
                "deepseek" if name == "DEEPSEEK_API_KEY" => "https://api.deepseek.com".to_owned(),
                "anthropic" => profile
                    .base_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("https://api.anthropic.com")
                    .to_owned(),
                "compatible" if name != "DEEPSEEK_API_KEY" => profile
                    .base_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .map(Ok)
                    .unwrap_or_else(|| {
                        std::env::var(format!("{prefix}_BASE_URL")).map_err(|_| {
                            native_format!("{prefix}_BASE_URL missing. Enter the endpoint or set the environment variable.", "未找到 {prefix}_BASE_URL，请填写接口地址或设置环境变量")
                        })
                    })?,
                _ => return Err(native_text!("Provider and environment variable do not match", "服务商与环境变量不匹配").into()),
            };
            let key = std::env::var(name)
                .map_err(|_| native_format!("Set {name} and restart Moonstone", "未找到 {name}，请设置后重新启动 Moonstone"))?;
            secrets::validate_secret_value(&key)?;
            (base, key)
        }
        _ => unreachable!(),
    };

    normalize_base_url(&base)?;
    Ok((base, key))
}

#[cfg(not(windows))]
pub(crate) fn resolve_unix_curl_binary() -> std::path::PathBuf {
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join("curl");
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    for fallback in [
        "/usr/bin/curl",
        "/opt/homebrew/bin/curl",
        "/usr/local/bin/curl",
        "/run/current-system/sw/bin/curl",
    ] {
        let path = std::path::Path::new(fallback);
        if path.is_file() {
            return path.to_path_buf();
        }
    }
    std::path::PathBuf::from("curl")
}

pub(super) fn curl_command(url: &str, key_env: &str, stream: bool) -> Result<Command, String> {
    curl_command_with_timeout(url, key_env, stream, None)
}

pub(super) fn curl_command_with_timeout(
    url: &str,
    key_env: &str,
    stream: bool,
    timeout_minutes: Option<u32>,
) -> Result<Command, String> {
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let root = std::env::var_os("SystemRoot").ok_or(native_text!("Windows system directory not found", "找不到 Windows 系统目录"))?;
        let mut c = Command::new(
            std::path::PathBuf::from(root)
                .join("System32")
                .join("curl.exe"),
        );
        c.creation_flags(0x08000000);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = Command::new(resolve_unix_curl_binary());
    let write_out = if stream {
        "\n__MF_HTTP_STATUS__:%{http_code}"
    } else {
        "\n%{http_code}"
    };
    let max_time_str = match (stream, timeout_minutes) {
        (true, Some(m)) => ((m.clamp(1, 120) as u64) * 60).to_string(),
        (true, None) => "420".to_owned(),
        (false, Some(m)) => ((m.clamp(1, 120) as u64) * 60).to_string(),
        (false, None) => "45".to_owned(),
    };
    cmd.args([
        "-q",
        "--silent",
        "--globoff",
        "--noproxy",
        "localhost,127.0.0.1,::1",
        "--connect-timeout",
        "12",
        "--max-time",
        &max_time_str,
        "--header",
        "Content-Type: application/json",
        "--write-out",
        write_out,
        "--config",
        "-",
        "--url",
        url,
    ]);
    if stream {
        cmd.arg("-N");
    }
    cmd.env_remove("SSLKEYLOGFILE");
    if !key_env.trim().is_empty() {
        cmd.env_remove(key_env.trim());
    }
    Ok(cmd)
}

#[tauri::command]
pub fn check_api_profile(state: State<'_, AppState>, profile: ApiProfile) -> Result<(), String> {
    if direct::supported(&profile.provider) {
        direct::sanitize_model(&profile.model)?;
        direct::sanitize_direct_mode(&profile.provider, profile.direct_mode.as_deref())?;
        return direct::executable(&profile.provider).map(|_| ());
    }
    resolve_base_and_key(&profile, Some(&state.data_dir), true).map(|_| ())
}

#[tauri::command]
pub async fn list_api_models(
    state: State<'_, AppState>,
    profile: ApiProfile,
) -> Result<Vec<String>, String> {
    if direct::supported(&profile.provider) {
        let provider = profile.provider.clone();
        return tauri::async_runtime::spawn_blocking(move || direct::list_models(&provider))
            .await
            .map_err(|_| native_text!("Model listing task failed", "获取模型列表任务异常").to_string())?;
    }
    let (base, key) = resolve_base_and_key(&profile, Some(&state.data_dir), false)?;
    let key_env = profile.key_env.clone();
    let provider = profile.provider.clone();
    let req_id = format!(
        "models_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    tauri::async_runtime::spawn_blocking(move || {
        if provider == "anthropic" {
            return anthropic::list_models_http(&base, &key, &key_env, req_id);
        }
        if provider == "ollama" {
            if let Ok(models) = list_models_http(&base, &key, &key_env, format!("{req_id}_v1")) {
                if !models.is_empty() {
                    return Ok(models);
                }
            }
            return list_ollama_tags(&base, &key, &key_env, req_id);
        }
        list_models_http(&base, &key, &key_env, req_id)
    })
    .await
    .map_err(|_| native_text!("Model listing task failed", "获取模型列表任务异常").to_string())?
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelServiceInfo {
    pub provider: String,
    pub label: String,
    pub base_url: String,
    pub reachable: bool,
    pub models: Vec<String>,
}

fn parse_ollama_tags_body(body: &str) -> Result<Vec<String>, String> {
    let data: Value = serde_json::from_str(body).map_err(|_| native_text!("Invalid JSON in Ollama model list", "Ollama 模型列表不是有效的 JSON"))?;
    let items = data["models"]
        .as_array()
        .ok_or(native_text!("Missing models array in Ollama response", "Ollama 接口未返回 models 列表"))?;
    let mut unique = BTreeSet::new();
    for item in items {
        if let Some(name) = item["name"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            unique.insert(name.to_owned());
        }
    }
    Ok(unique.into_iter().collect())
}

fn ollama_tags_endpoint(base: &str) -> Result<String, String> {
    let mut url = normalize_base_url(base)?;
    let mut path = url.path().trim_end_matches('/');
    if let Some(prefix) = path.strip_suffix("/v1") {
        path = prefix.trim_end_matches('/');
    }
    url.set_path(&format!("{path}/api/tags"));
    Ok(url.to_string())
}

fn list_ollama_tags(base: &str, key: &str, key_env: &str, id: String) -> Result<Vec<String>, String> {
    let url = ollama_tags_endpoint(base)?;
    let config = if key.is_empty() {
        String::new()
    } else {
        format!("header = \"Authorization: Bearer {key}\"\n")
    };
    let cmd = curl_command(&url, key_env, false)?;
    let raw = exchange(
        cmd,
        id,
        config,
        native_text!("Could not start system curl", "无法启动系统 curl"),
        native_text!("Cannot connect to local Ollama. Check that it is running.", "连接本机 Ollama 服务失败，请确认 Ollama 已启动"),
    )?;
    let body = check_http_status(&raw)?;
    parse_ollama_tags_body(body)
}

#[tauri::command]
pub async fn probe_local_model_services() -> Result<Vec<LocalModelServiceInfo>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut results = Vec::new();
        let req_ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);

        let ollama_base = "http://127.0.0.1:11434/v1";
        let ollama_models = list_ollama_tags(
            ollama_base,
            "",
            "",
            format!("probe_ollama_tags_{req_ts}"),
        )
        .or_else(|_| {
            list_models_http(ollama_base, "", "", format!("probe_ollama_v1_{req_ts}"))
        });
        results.push(match ollama_models {
            Ok(models) => LocalModelServiceInfo {
                provider: "ollama".into(),
                label: "Ollama (127.0.0.1:11434)".into(),
                base_url: ollama_base.into(),
                reachable: true,
                models,
            },
            Err(_) => LocalModelServiceInfo {
                provider: "ollama".into(),
                label: "Ollama (127.0.0.1:11434)".into(),
                base_url: ollama_base.into(),
                reachable: false,
                models: vec![],
            },
        });

        let lms_base = "http://127.0.0.1:1234/v1";
        let lms_models = list_models_http(lms_base, "", "", format!("probe_lms_{req_ts}"));
        results.push(match lms_models {
            Ok(models) => LocalModelServiceInfo {
                provider: "lmstudio".into(),
                label: "LM Studio (127.0.0.1:1234)".into(),
                base_url: lms_base.into(),
                reachable: true,
                models,
            },
            Err(_) => LocalModelServiceInfo {
                provider: "lmstudio".into(),
                label: "LM Studio (127.0.0.1:1234)".into(),
                base_url: lms_base.into(),
                reachable: false,
                models: vec![],
            },
        });

        results
    })
    .await
    .map_err(|_| native_text!("Local model discovery failed", "探测本机模型服务异常").to_string())
}

#[tauri::command]
pub fn cancel_api_chat(request_id: String) -> Result<(), String> {
    let child = {
        let mut reg = REQUESTS.lock().map_err(|_| native_text!("Invalid request state", "请求状态异常"))?;
        reg.mark_cancelled(&request_id);
        reg.active.remove(&request_id)
    };
    if let Some(mut child) = child {
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(())
}

// Stable error identifiers are translated by the UI at the IPC boundary.
fn http_code_error(code: &str) -> Result<(), String> {
    match code.trim() {
        "200" => Ok(()),
        "401" | "403" => Err("moonstone:apiAuth".into()),
        "402" => Err("moonstone:apiBalance".into()),
        "429" => Err("moonstone:apiRateLimit".into()),
        "400" | "404" | "422" => Err("moonstone:apiRequest".into()),
        _ => Err("moonstone:apiUnavailable".into()),
    }
}

fn check_http_status(raw: &[u8]) -> Result<&str, String> {
    let raw = std::str::from_utf8(raw).map_err(|_| native_text!("Invalid response encoding", "响应编码无效"))?;
    let (body, code) = raw.rsplit_once('\n').ok_or(native_text!("No valid API response", "API 未返回有效响应"))?;
    http_code_error(code)?;
    Ok(body)
}

fn extract_usage(val: &Value, provider: &str) -> Option<NormalizedUsage> {
    let u = val.get("usage").filter(|u| u.is_object())?;
    let is_anthropic_shape = provider.eq_ignore_ascii_case("anthropic")
        || (u.get("prompt_tokens").is_none()
            && (u.get("cache_read_input_tokens").is_some()
                || u.get("cache_creation_input_tokens").is_some()));
    if is_anthropic_shape {
        usage_ledger::normalize_anthropic_usage(u)
    } else {
        usage_ledger::normalize_openai_usage(u)
    }
}

fn redact(text: &str, key: &str) -> String {
    if key.is_empty() {
        text.to_owned()
    } else {
        text.replace(key, native_text!("[redacted]", "[已隐藏]"))
    }
}

#[cfg(test)]
fn parse_non_stream_json(body: &str, key: &str, duration_ms: u64) -> Result<ApiChatResult, String> {
    let data: Value = serde_json::from_str(body).map_err(|_| native_text!("Invalid JSON response", "不是有效的 JSON 响应"))?;
    let msg = &data["choices"][0]["message"];
    let answer = msg["content"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or(native_text!("No text returned. Check model chat support.", "接口未返回文字，请检查模型是否支持 Chat Completions"))?;
    let reasoning = msg
        .get("reasoning_content")
        .or_else(|| msg.get("reasoning"))
        .and_then(|v| v.as_str())
        .map(|s| redact(s, key))
        .filter(|s| !s.trim().is_empty());
    Ok(ApiChatResult {
        content: redact(answer, key),
        reasoning,
        usage: extract_usage(&data, "compatible").as_ref().map(normalized_to_api_usage),
        duration_ms,
    })
}

#[derive(Default, Clone)]
struct AccumulatedToolCall {
    id: String,
    name: String,
    arguments: String,
}

struct RoundOutcome {
    content: String,
    reasoning: Option<String>,
    usage: Option<NormalizedUsage>,
    tool_calls: Vec<AccumulatedToolCall>,
}

struct RoundError {
    message: String,
    retry_without_stream_options: bool,
    retry_without_tools: bool,
    retry_without_reasoning_effort: bool,
}

fn merge_usage(
    acc: Option<NormalizedUsage>,
    next: Option<NormalizedUsage>,
) -> Option<NormalizedUsage> {
    usage_ledger::merge_normalized_usage(acc, next)
}

fn parse_non_stream_round(body: &str, key: &str, provider: &str) -> Result<RoundOutcome, String> {
    let data: Value = serde_json::from_str(body).map_err(|_| native_text!("Invalid JSON response", "不是有效的 JSON 响应"))?;
    let msg = &data["choices"][0]["message"];
    let mut tool_calls = Vec::new();
    if let Some(arr) = msg.get("tool_calls").and_then(|v| v.as_array()) {
        for (idx, tc) in arr.iter().enumerate() {
            let name = tc["function"]["name"]
                .as_str()
                .unwrap_or("")
                .trim()
                .to_owned();
            if name.is_empty() {
                continue;
            }
            let id = tc["id"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("call_{idx}"));
            let arguments = match &tc["function"]["arguments"] {
                Value::String(s) => s.clone(),
                v if !v.is_null() => v.to_string(),
                _ => "{}".to_owned(),
            };
            tool_calls.push(AccumulatedToolCall {
                id,
                name,
                arguments: redact(&arguments, key),
            });
        }
    }
    let answer = msg["content"]
        .as_str()
        .map(|s| redact(s, key))
        .unwrap_or_default();
    if answer.trim().is_empty() && tool_calls.is_empty() {
        return Err(native_text!("No text returned. Check model chat support.", "接口未返回文字，请检查模型是否支持 Chat Completions").into());
    }
    let reasoning = msg
        .get("reasoning_content")
        .or_else(|| msg.get("reasoning"))
        .and_then(|v| v.as_str())
        .map(|s| redact(s, key))
        .filter(|s| !s.trim().is_empty());
    Ok(RoundOutcome {
        content: answer,
        reasoning,
        usage: extract_usage(&data, provider),
        tool_calls,
    })
}

fn parse_models_response(raw: &[u8]) -> Result<Vec<String>, String> {
    let body = check_http_status(raw)?;
    let data: Value = serde_json::from_str(body).map_err(|_| native_text!("Invalid JSON in model list", "模型列表响应不是有效的 JSON"))?;
    let items = data["data"]
        .as_array()
        .ok_or(native_text!("Missing data array. Check the models endpoint.", "模型接口未返回 data 列表，请手动填写模型 ID"))?;
    let mut unique = BTreeSet::new();
    for item in items {
        if let Some(id) = item["id"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            unique.insert(id.to_owned());
        }
    }
    Ok(unique.into_iter().collect())
}

fn list_models_http(
    base: &str,
    key: &str,
    key_env: &str,
    id: String,
) -> Result<Vec<String>, String> {
    let url = models_endpoint(base)?;
    let config = if key.is_empty() {
        String::new()
    } else {
        format!("header = \"Authorization: Bearer {key}\"\n")
    };
    let cmd = curl_command(&url, key_env, false)?;
    let raw = exchange(
        cmd,
        id,
        config,
        native_text!("Could not start system curl", "无法启动系统 curl"),
        native_text!("Connection failed or timed out. Check the network and API endpoint.", "连接失败或超时，请检查网络与 API 地址"),
    )?;
    parse_models_response(&raw)
}

fn valid_image_mime(mime: &str) -> bool {
    matches!(
        mime.trim(),
        "image/png" | "image/jpeg" | "image/webp" | "image/gif"
    )
}

fn build_api_messages_json(messages: &[Turn]) -> Result<(Vec<Value>, bool), String> {
    if messages.is_empty() || messages.len() > 101 {
        return Err(native_text!("Invalid conversation format or length", "对话格式或长度无效").into());
    }
    let mut has_images = false;
    let mut non_system_count = 0usize;
    let mut out = Vec::with_capacity(messages.len());

    for (idx, turn) in messages.iter().enumerate() {
        match turn.role.as_str() {
            "system" => {
                if idx != 0 || !turn.images.is_empty() {
                    return Err(native_text!("Invalid system prompt position or format", "系统提示词位置或格式无效").into());
                }
                out.push(json!({ "role": "system", "content": turn.content }));
            }
            "user" | "assistant" => {
                non_system_count += 1;
                if turn.images.is_empty() {
                    out.push(json!({ "role": turn.role, "content": turn.content }));
                } else {
                    if turn.role != "user" || turn.images.len() > 3 {
                        return Err(native_text!("Only user messages support images (up to 3)", "仅用户消息支持最多 3 张图片附件").into());
                    }
                    has_images = true;
                    let mut parts = Vec::with_capacity(turn.images.len() + 1);
                    if !turn.content.is_empty() {
                        parts.push(json!({ "type": "text", "text": turn.content }));
                    }
                    for img in &turn.images {
                        let mime = img.mime.trim();
                        if !valid_image_mime(mime)
                            || img.data_base64.is_empty()
                            || img.data_base64.len() > 8 * 1024 * 1024
                            || !img.data_base64.bytes().all(|b| {
                                b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=')
                            })
                        {
                            return Err(native_text!("Invalid or oversized image. Use PNG, JPEG, WEBP or GIF.", "图片格式无效或体积过大（仅支持 PNG/JPEG/WEBP/GIF）").into());
                        }
                        parts.push(json!({
                            "type": "image_url",
                            "image_url": { "url": format!("data:{mime};base64,{}", img.data_base64) }
                        }));
                    }
                    out.push(json!({ "role": "user", "content": parts }));
                }
            }
            _ => return Err(native_text!("Invalid conversation format", "对话格式无效").into()),
        }
    }

    if non_system_count == 0 {
        return Err(native_text!("Invalid conversation format", "对话格式无效").into());
    }
    Ok((out, has_images))
}

fn complete(
    profile: ApiProfile,
    messages: Vec<Turn>,
    id: String,
    data_dir: &Path,
    work_dir: Option<&str>,
    authorized_write_dirs: Option<&[String]>,
    pinned_git_summary: Option<&str>,
    enable_mcp: bool,
    app: Option<&AppHandle>,
) -> Result<ApiChatResult, String> {
    if REQUESTS
        .lock()
        .map_err(|_| native_text!("Invalid request state", "请求状态异常"))?
        .is_cancelled(&id)
    {
        return Err(native_text!("Canceled", "已取消").into());
    }
    if direct::supported(&profile.provider) {
        return direct::run(
            &profile,
            &messages,
            id,
            Some(data_dir),
            work_dir,
            authorized_write_dirs,
            pinned_git_summary,
            app,
        );
    }
    let (base, key) = resolve_base_and_key(&profile, Some(data_dir), true)?;
    let mcp_hub = if enable_mcp {
        let cfg = extensions::load_extensions_config();
        if cfg.enable_api_mcp_tools {
            extensions::parse_mcp_servers_from_file(&cfg)
                .ok()
                .map(|servers| mcp_client::ActiveMcpHub::connect_enabled(&servers))
                .filter(|hub| !hub.is_empty())
        } else {
            None
        }
    } else {
        None
    };
    if profile.provider == "anthropic" {
        let url = anthropic::messages_endpoint(&base)?;
        return anthropic::send_with_mcp(
            profile,
            messages,
            id,
            url,
            key,
            mcp_hub,
            Some(data_dir),
            &base,
            app,
        );
    }
    let url = endpoint(&base)?;
    send_with_mcp(
        profile,
        messages,
        id,
        url,
        key,
        mcp_hub,
        Some(data_dir),
        &base,
        app,
    )
}

#[allow(dead_code)]
fn send(
    profile: ApiProfile,
    messages: Vec<Turn>,
    id: String,
    url: String,
    key: String,
    app: Option<&AppHandle>,
) -> Result<ApiChatResult, String> {
    let base_hint = url.clone();
    send_with_mcp(profile, messages, id, url, key, None, None, &base_hint, app)
}

impl RoundError {
    fn simple(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retry_without_stream_options: false,
            retry_without_tools: false,
            retry_without_reasoning_effort: false,
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn execute_chat_round(
    profile: &ApiProfile,
    working_messages: &[Value],
    has_images: bool,
    tools: Option<&[Value]>,
    include_stream_options: bool,
    include_reasoning_effort: bool,
    id: &str,
    url: &str,
    key: &str,
    app: Option<&AppHandle>,
) -> Result<RoundOutcome, RoundError> {
    let mut payload = json!({
        "model": profile.model,
        "stream": true,
        "messages": working_messages
    });
    let effort = sanitize_reasoning_effort(profile.reasoning_effort.as_deref())
        .map_err(RoundError::simple)?;
    if include_reasoning_effort {
        if let Some(eff) = effort {
            payload["reasoning_effort"] = json!(eff);
        }
    }
    if include_stream_options {
        payload["stream_options"] = json!({ "include_usage": true });
    }
    if let Some(t) = tools.filter(|arr| !arr.is_empty()) {
        payload["tools"] = json!(t);
    }
    let body = payload.to_string();
    let max_body = if has_images {
        16 * 1024 * 1024
    } else {
        512 * 1024
    };
    if body.len() > max_body {
        return Err(RoundError::simple(
            native_text!("Conversation or attachments too long. Shorten them or start a new context.", "对话或附件过长，请新建上下文或精简内容"),
        ));
    }
    // Neither the key nor the prompt goes into process arguments, files or logs.
    let config = if key.is_empty() {
        format!("data-binary = {}\n", json!(body))
    } else {
        format!(
            "header = \"Authorization: Bearer {key}\"\ndata-binary = {}\n",
            json!(body)
        )
    };
    let cmd = curl_command_with_timeout(url, &profile.key_env, true, profile.timeout_minutes)
        .map_err(RoundError::simple)?;

    let req_id_emit = id.to_owned();
    let key_clone = key.to_owned();
    let provider_name = profile.provider.clone();
    let mut saw_sse = false;
    let mut stream_err = false;
    let mut content_acc = String::new();
    let mut reasoning_acc = String::new();
    let mut usage_acc: Option<NormalizedUsage> = None;
    let mut tool_calls_map: BTreeMap<u64, AccumulatedToolCall> = BTreeMap::new();

    let raw = exchange_streaming_with_limits(
        cmd,
        id.to_owned(),
        config,
        native_text!("Could not start system curl", "无法启动系统 curl"),
        native_text!("Connection failed or timed out. Check the network and API endpoint.", "连接失败或超时，请检查网络与 API 地址"),
        StreamLimits::for_api_with_timeout(profile.timeout_minutes),
        |line_bytes| {
            let Ok(line_str) = std::str::from_utf8(line_bytes) else {
                return;
            };
            let trimmed = line_str.trim();
            let Some(data) = trimmed.strip_prefix("data:") else {
                return;
            };
            let data = data.trim();
            if data.is_empty() || data == "[DONE]" {
                return;
            }
            let Ok(val) = serde_json::from_str::<Value>(data) else {
                return;
            };
            saw_sse = true;
            if val.get("error").is_some_and(|e| !e.is_null()) {
                stream_err = true;
                return;
            }
            if let Some(u) = extract_usage(&val, &provider_name) {
                usage_acc = Some(u);
            }
            let delta_obj = &val["choices"][0]["delta"];
            let delta = delta_obj["content"]
                .as_str()
                .map(|s| redact(s, &key_clone))
                .filter(|s| !s.is_empty());
            let r_delta = delta_obj
                .get("reasoning_content")
                .or_else(|| delta_obj.get("reasoning"))
                .and_then(|v| v.as_str())
                .map(|s| redact(s, &key_clone))
                .filter(|s| !s.is_empty());
            if let Some(tcs) = delta_obj.get("tool_calls").and_then(|v| v.as_array()) {
                for tc in tcs {
                    let idx = tc.get("index").and_then(|v| v.as_u64()).unwrap_or(0);
                    let entry = tool_calls_map.entry(idx).or_default();
                    if let Some(tc_id) = tc.get("id").and_then(|v| v.as_str()) {
                        entry.id.push_str(tc_id);
                    }
                    if let Some(fn_name) = tc["function"]["name"].as_str() {
                        entry.name.push_str(fn_name);
                    }
                    if let Some(fn_args) = tc["function"]["arguments"].as_str() {
                        entry.arguments.push_str(&redact(fn_args, &key_clone));
                    }
                }
            }
            if let Some(ref d) = delta {
                content_acc.push_str(d);
            }
            if let Some(ref rd) = r_delta {
                reasoning_acc.push_str(rd);
            }
            emit_chunk(app, &req_id_emit, delta, r_delta);
        },
    )
    .map(|o| o.stdout)
    .map_err(RoundError::simple)?;

    let raw_str = std::str::from_utf8(&raw).map_err(|_| RoundError::simple(native_text!("Invalid response encoding", "响应编码无效")))?;
    let (resp_body, code) = raw_str
        .rsplit_once(STATUS_MARKER)
        .ok_or_else(|| RoundError::simple(native_text!("No valid API response", "API 未返回有效响应")))?;
    let trimmed_code = code.trim();
    if let Err(err) = http_code_error(trimmed_code) {
        let is_400_422 = matches!(trimmed_code, "400" | "422");
        let retry_without_stream_options =
            include_stream_options && !saw_sse && is_400_422 && profile.provider == "compatible";
        let retry_without_reasoning_effort =
            include_reasoning_effort && effort.is_some() && !saw_sse && is_400_422;
        let retry_without_tools = tools.is_some() && is_400_422;
        return Err(RoundError {
            message: err,
            retry_without_stream_options,
            retry_without_tools,
            retry_without_reasoning_effort,
        });
    }

    if saw_sse {
        let tool_calls: Vec<AccumulatedToolCall> = tool_calls_map
            .into_values()
            .enumerate()
            .filter_map(|(pos, mut tc)| {
                let clean_name = tc.name.trim().to_owned();
                if clean_name.is_empty() {
                    return None;
                }
                tc.name = clean_name;
                if tc.id.trim().is_empty() {
                    tc.id = format!("call_{pos}");
                }
                Some(tc)
            })
            .collect();
        if stream_err && content_acc.trim().is_empty() && tool_calls.is_empty() {
            return Err(RoundError::simple(native_text!("API stream error. Check the model and permissions.", "API 流式响应返回错误，请检查模型和额度")));
        }
        if content_acc.trim().is_empty() && tool_calls.is_empty() {
            return Err(RoundError::simple(
                native_text!("No text returned. Check model chat support.", "接口未返回文字，请检查模型是否支持 Chat Completions"),
            ));
        }
        return Ok(RoundOutcome {
            content: content_acc,
            reasoning: if reasoning_acc.trim().is_empty() {
                None
            } else {
                Some(reasoning_acc)
            },
            usage: usage_acc,
            tool_calls,
        });
    }

    parse_non_stream_round(resp_body, key, &profile.provider).map_err(RoundError::simple)
}

fn record_api_round_ledger(
    data_dir: Option<&Path>,
    id: &str,
    round: usize,
    profile: &ApiProfile,
    resolved_base_url: &str,
    usage: Option<&NormalizedUsage>,
) {
    let Some(dir) = data_dir else {
        return;
    };
    let record = LedgerRecord::new(
        format!("api:{id}:r{round}"),
        usage_ledger::now_utc_rfc3339(),
        usage_ledger::resolve_api_channel(profile.channel.as_deref(), Some(resolved_base_url))
            .to_owned(),
        usage_ledger::sanitize_single_line(&profile.provider, "unknown"),
        usage_ledger::sanitize_model_name(Some(&profile.model)),
        usage,
        1,
    );
    let _ = usage_ledger::append_record(dir, &record);
}

#[allow(clippy::too_many_arguments)]
fn send_with_mcp(
    profile: ApiProfile,
    messages: Vec<Turn>,
    id: String,
    url: String,
    key: String,
    mut mcp_hub: Option<mcp_client::ActiveMcpHub>,
    data_dir: Option<&Path>,
    resolved_base_url: &str,
    app: Option<&AppHandle>,
) -> Result<ApiChatResult, String> {
    let started = Instant::now();
    let (mut working_messages, has_images) = build_api_messages_json(&messages)?;
    let mut total_reasoning = String::new();
    let mut total_usage: Option<NormalizedUsage> = None;
    let mut use_tools = mcp_hub.as_ref().is_some_and(|h| !h.is_empty());
    let mut include_stream_options = matches!(profile.provider.as_str(), "deepseek" | "compatible");
    let mut include_reasoning_effort = true;
    const MAX_TOOL_ROUNDS: usize = 6;

    for round in 0..=MAX_TOOL_ROUNDS {
        let tools_slice = if use_tools && round < MAX_TOOL_ROUNDS {
            mcp_hub.as_ref().map(|h| h.openai_tools())
        } else {
            None
        };
        let outcome = match execute_chat_round(
            &profile,
            &working_messages,
            has_images,
            tools_slice,
            include_stream_options,
            include_reasoning_effort,
            &id,
            &url,
            &key,
            app,
        ) {
            Ok(out) => out,
            Err(err) if round == 0 => {
                let mut current_err = err;
                let mut retried_outcome: Option<RoundOutcome> = None;

                if current_err.retry_without_stream_options {
                    include_stream_options = false;
                    match execute_chat_round(
                        &profile,
                        &working_messages,
                        has_images,
                        tools_slice,
                        false,
                        include_reasoning_effort,
                        &id,
                        &url,
                        &key,
                        app,
                    ) {
                        Ok(out) => retried_outcome = Some(out),
                        Err(next_err) => current_err = next_err,
                    }
                }

                if retried_outcome.is_none() && current_err.retry_without_reasoning_effort {
                    include_reasoning_effort = false;
                    match execute_chat_round(
                        &profile,
                        &working_messages,
                        has_images,
                        tools_slice,
                        include_stream_options,
                        false,
                        &id,
                        &url,
                        &key,
                        app,
                    ) {
                        Ok(out) => retried_outcome = Some(out),
                        Err(next_err) => current_err = next_err,
                    }
                }

                if let Some(out) = retried_outcome {
                    out
                } else if current_err.retry_without_tools {
                    use_tools = false;
                    emit_status(app, &id, native_text!("Model does not support tools. Switching to chat only…", "当前模型不支持工具调用，已自动切换为纯对话模式…"));
                    execute_chat_round(
                        &profile,
                        &working_messages,
                        has_images,
                        None,
                        include_stream_options,
                        include_reasoning_effort,
                        &id,
                        &url,
                        &key,
                        app,
                    )
                    .map_err(|e| e.message)?
                } else {
                    return Err(current_err.message);
                }
            }
            Err(err) => return Err(err.message),
        };

        record_api_round_ledger(
            data_dir,
            &id,
            round,
            &profile,
            resolved_base_url,
            outcome.usage.as_ref(),
        );

        total_usage = merge_usage(total_usage, outcome.usage);
        if let Some(ref r) = outcome.reasoning {
            if !total_reasoning.is_empty() {
                total_reasoning.push_str("\n\n");
            }
            total_reasoning.push_str(r);
        }

        if outcome.tool_calls.is_empty() || round >= MAX_TOOL_ROUNDS {
            let final_content = if outcome.content.trim().is_empty() {
                return Err(native_text!("No final text returned", "接口未返回最终文字回复").into());
            } else {
                outcome.content
            };
            return Ok(ApiChatResult {
                content: final_content,
                reasoning: if total_reasoning.trim().is_empty() {
                    None
                } else {
                    Some(total_reasoning)
                },
                usage: total_usage.as_ref().map(normalized_to_api_usage),
                duration_ms: started.elapsed().as_millis() as u64,
            });
        }

        let Some(ref mut hub) = mcp_hub else {
            return Err(native_text!("The model requested a disabled MCP tool", "模型请求了未启用的 MCP 工具").into());
        };
        let tc_json: Vec<Value> = outcome
            .tool_calls
            .iter()
            .map(|tc| {
                json!({
                    "id": tc.id,
                    "type": "function",
                    "function": {
                        "name": tc.name,
                        "arguments": if tc.arguments.trim().is_empty() { "{}" } else { tc.arguments.as_str() }
                    }
                })
            })
            .collect();
        let mut assistant_msg = json!({
            "role": "assistant",
            "content": if outcome.content.is_empty() { Value::Null } else { Value::String(outcome.content.clone()) },
            "tool_calls": tc_json
        });
        if let Some(ref r) = outcome.reasoning {
            if profile.provider == "deepseek" {
                assistant_msg["reasoning_content"] = Value::String(r.clone());
            }
        }
        working_messages.push(assistant_msg);

        for tc in &outcome.tool_calls {
            let label = hub
                .resolve_route(&tc.name)
                .map(|(s, t)| format!("{s}/{t}"))
                .unwrap_or_else(|| tc.name.clone());
            emit_status(app, &id, &native_format!("🔌 Calling MCP tool: {label}…", "🔌 正在调用 MCP 工具：{label}…"));
            let tool_output = redact(&hub.call_openai_tool(&tc.name, &tc.arguments), &key);
            working_messages.push(json!({
                "role": "tool",
                "tool_call_id": tc.id,
                "content": tool_output
            }));
        }
        emit_status(app, &id, native_text!("Incorporating MCP results…", "正在整合 MCP 工具结果继续回复…"));
    }

    Err(native_text!("MCP tool round limit exceeded", "MCP 工具调用轮次超出限制").into())
}

pub(super) struct ExchangeOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct StreamLimits {
    pub max_output: usize,
    pub idle_timeout: std::time::Duration,
    pub total_timeout: Option<std::time::Duration>,
}

impl StreamLimits {
    pub(super) const DEFAULT: Self = Self {
        max_output: 8 * 1024 * 1024,
        idle_timeout: std::time::Duration::from_secs(180),
        total_timeout: Some(std::time::Duration::from_secs(435)),
    };

    pub(super) fn for_direct_cli(_direct_mode: &str) -> Self {
        Self {
            max_output: 32 * 1024 * 1024,
            idle_timeout: std::time::Duration::from_secs(300),
            total_timeout: None,
        }
    }

    pub(super) fn for_api_with_timeout(timeout_minutes: Option<u32>) -> Self {
        match timeout_minutes.filter(|&m| m > 0) {
            Some(m) => {
                let secs = (m.clamp(1, 120) as u64) * 60;
                Self {
                    max_output: Self::DEFAULT.max_output,
                    idle_timeout: std::time::Duration::from_secs(secs),
                    total_timeout: Some(std::time::Duration::from_secs(secs.saturating_add(15))),
                }
            }
            None => Self::DEFAULT,
        }
    }

    pub(super) fn for_direct_cli_with_timeout(
        direct_mode: &str,
        timeout_minutes: Option<u32>,
    ) -> Self {
        match timeout_minutes.filter(|&m| m > 0) {
            Some(m) => {
                let secs = (m.clamp(1, 120) as u64) * 60;
                Self {
                    max_output: 32 * 1024 * 1024,
                    idle_timeout: std::time::Duration::from_secs(secs),
                    total_timeout: None,
                }
            }
            None => Self::for_direct_cli(direct_mode),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StreamReadFailure {
    TooLarge,
    Io,
}

fn format_output_limit_error(max_output: usize) -> String {
    let mb = max_output / (1024 * 1024);
    if mb >= 1 {
        native_format!("Response or stream exceeds {mb} MB. Reduce terminal output and retry.", "响应或事件流输出超过上限（{mb}MB），请减少单轮终端输出后重试")
    } else {
        native_format!("Response or stream exceeds {max_output} bytes. Reduce terminal output and retry.", "响应或事件流输出超过上限（{max_output} 字节），请减少单轮终端输出后重试")
    }
}

pub(super) fn exchange(
    cmd: Command,
    id: String,
    config: String,
    start_error: &str,
    run_error: &str,
) -> Result<Vec<u8>, String> {
    exchange_streaming(cmd, id, config, start_error, run_error, |_| {})
}

pub(super) fn exchange_streaming<F>(
    cmd: Command,
    id: String,
    config: String,
    start_error: &str,
    run_error: &str,
    on_line: F,
) -> Result<Vec<u8>, String>
where
    F: FnMut(&[u8]),
{
    exchange_streaming_with_stderr(cmd, id, config, start_error, run_error, on_line)
        .map(|out| out.stdout)
}

pub(super) fn exchange_streaming_with_stderr<F>(
    cmd: Command,
    id: String,
    config: String,
    start_error: &str,
    run_error: &str,
    on_line: F,
) -> Result<ExchangeOutput, String>
where
    F: FnMut(&[u8]),
{
    exchange_streaming_with_limits(
        cmd,
        id,
        config,
        start_error,
        run_error,
        StreamLimits::DEFAULT,
        on_line,
    )
}

pub(super) fn exchange_streaming_with_limits<F>(
    mut cmd: Command,
    id: String,
    config: String,
    start_error: &str,
    run_error: &str,
    limits: StreamLimits,
    mut on_line: F,
) -> Result<ExchangeOutput, String>
where
    F: FnMut(&[u8]),
{
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let (mut input, output, err_output) = {
        let mut requests = REQUESTS.lock().map_err(|_| native_text!("Invalid request state", "请求状态异常"))?;
        if requests.is_cancelled(&id) {
            return Err(native_text!("Canceled", "已取消").into());
        }
        if requests.active.contains_key(&id) {
            return Err(native_text!("Request sent", "请求已发送").into());
        }
        let mut child = cmd.spawn().map_err(|_| start_error)?;
        let pipes = (
            child.stdin.take().unwrap(),
            child.stdout.take().unwrap(),
            child.stderr.take().unwrap(),
        );
        requests.active.insert(id.clone(), child);
        pipes
    };

    const MAX_STDERR: usize = 16 * 1024;
    let started = std::time::Instant::now();
    let last_activity_ms = Arc::new(AtomicU64::new(0));
    let stderr_activity = Arc::clone(&last_activity_ms);
    let stderr_handle = std::thread::spawn(move || {
        use std::io::Read;
        let mut reader = BufReader::new(err_output);
        let mut captured = Vec::new();
        let mut buf = [0u8; 2048];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let now_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
                    stderr_activity.store(now_ms, Ordering::Relaxed);
                    if captured.len() < MAX_STDERR {
                        let room = MAX_STDERR - captured.len();
                        let take = n.min(room);
                        captured.extend_from_slice(&buf[..take]);
                    }
                }
            }
        }
        captured
    });

    let max_output = limits.max_output;
    let stdout_activity = Arc::clone(&last_activity_ms);
    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<u8>, StreamReadFailure>>();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(output);
        let mut total = 0usize;
        let mut line = Vec::new();
        loop {
            line.clear();
            match reader.read_until(b'\n', &mut line) {
                Ok(0) => break,
                Ok(n) => {
                    let now_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
                    stdout_activity.store(now_ms, Ordering::Relaxed);
                    total = total.saturating_add(n);
                    if total > max_output {
                        let _ = tx.send(Err(StreamReadFailure::TooLarge));
                        break;
                    }
                    if tx.send(Ok(line.clone())).is_err() {
                        break;
                    }
                }
                Err(_) => {
                    let _ = tx.send(Err(StreamReadFailure::Io));
                    break;
                }
            }
        }
    });

    let writer = std::thread::spawn(move || input.write_all(config.as_bytes()));
    let mut raw = Vec::new();
    let mut read_failure: Option<StreamReadFailure> = None;
    let mut reader_done = false;

    loop {
        if !reader_done && read_failure.is_none() {
            match rx.recv_timeout(std::time::Duration::from_millis(25)) {
                Ok(Ok(chunk)) => {
                    on_line(&chunk);
                    raw.extend_from_slice(&chunk);
                    while !reader_done && read_failure.is_none() {
                        match rx.try_recv() {
                            Ok(Ok(next_chunk)) => {
                                on_line(&next_chunk);
                                raw.extend_from_slice(&next_chunk);
                            }
                            Ok(Err(err)) => {
                                read_failure = Some(err);
                            }
                            Err(std::sync::mpsc::TryRecvError::Empty) => break,
                            Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                                reader_done = true;
                                break;
                            }
                        }
                    }
                }
                Ok(Err(err)) => {
                    read_failure = Some(err);
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    reader_done = true;
                }
            }
        } else {
            std::thread::sleep(std::time::Duration::from_millis(25));
        }

        let elapsed = started.elapsed();
        let now_ms = elapsed.as_millis().min(u64::MAX as u128) as u64;
        let idle_ms = now_ms.saturating_sub(last_activity_ms.load(Ordering::Relaxed));
        let total_timed_out = limits
            .total_timeout
            .is_some_and(|limit| elapsed >= limit);
        let idle_timed_out =
            !reader_done && std::time::Duration::from_millis(idle_ms) >= limits.idle_timeout;

        let mut requests = REQUESTS.lock().map_err(|_| native_text!("Invalid request state", "请求状态异常"))?;
        let child = requests.active.get_mut(&id).ok_or(native_text!("Canceled", "已取消"))?;
        let status = child.try_wait();
        if read_failure.is_some() || status.is_err() || total_timed_out || idle_timed_out {
            let _ = child.kill();
            let _ = child.wait();
            requests.active.remove(&id);
            return Err(match read_failure {
                Some(StreamReadFailure::TooLarge) => format_output_limit_error(limits.max_output),
                Some(StreamReadFailure::Io) => native_text!("Transfer failed or response too large", "请求传输失败或响应过大").into(),
                None if idle_timed_out => {
                    let idle_secs = limits.idle_timeout.as_secs();
                    if idle_secs >= 1 {
                        native_format!("{run_error} (no output for {idle_secs} seconds)", "{run_error}（长时间无新输出已超时，超过 {idle_secs} 秒无响应）")
                    } else {
                        native_format!("{run_error} (idle timeout)", "{run_error}（长时间无新输出已超时）")
                    }
                }
                None if total_timed_out => {
                    let total_secs = limits.total_timeout.map(|d| d.as_secs()).unwrap_or(0);
                    if total_secs >= 60 {
                        native_format!(
                            "{run_error} (exceeded {} minutes, split the task and retry)", "{run_error}（总执行时长超出 {} 分钟上限，建议拆分任务后重试）",
                            total_secs / 60
                        )
                    } else {
                        native_format!("{run_error} (time limit exceeded, split the task and retry)", "{run_error}（总执行时长超出上限，建议拆分任务后重试）")
                    }
                }
                None => run_error.into(),
            });
        }
        if let Ok(Some(exit)) = status {
            requests.active.remove(&id);
            drop(requests);
            let writer_ok = matches!(writer.join(), Ok(Ok(())));
            if !exit.success() || !writer_ok {
                let stderr = stderr_handle.join().unwrap_or_default();
                if let Some(hint) = direct::sanitize_stderr_hint(&stderr) {
                    return Err(format!("{run_error}（{hint}）"));
                }
                return Err(run_error.into());
            }
            let drain_deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            while !reader_done {
                let remaining = drain_deadline.saturating_duration_since(std::time::Instant::now());
                if remaining.is_zero() {
                    break;
                }
                match rx.recv_timeout(remaining) {
                    Ok(Ok(chunk)) => {
                        on_line(&chunk);
                        raw.extend_from_slice(&chunk);
                    }
                    Ok(Err(StreamReadFailure::TooLarge)) => {
                        return Err(format_output_limit_error(limits.max_output));
                    }
                    Ok(Err(StreamReadFailure::Io)) => return Err(native_text!("Transfer failed or response too large", "请求传输失败或响应过大").into()),
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                        reader_done = true;
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => break,
                }
            }
            let stderr = stderr_handle.join().unwrap_or_default();
            return Ok(ExchangeOutput {
                stdout: raw,
                stderr,
            });
        }
        drop(requests);
    }
}

#[tauri::command]
pub async fn api_chat(
    app: AppHandle,
    state: State<'_, AppState>,
    mut profile: ApiProfile,
    messages: Vec<Turn>,
    request_id: String,
    work_dir: Option<String>,
    authorized_write_dirs: Option<Vec<String>>,
    pinned_git_summary: Option<String>,
    enable_mcp: Option<bool>,
    timeout_minutes: Option<u32>,
) -> Result<ApiChatResult, String> {
    let data_dir = state.data_dir.clone();
    let mcp_enabled = enable_mcp.unwrap_or(false);
    if profile.timeout_minutes.is_none() {
        profile.timeout_minutes = timeout_minutes.filter(|&m| m > 0);
    }
    tauri::async_runtime::spawn_blocking(move || {
        complete(
            profile,
            messages,
            request_id,
            &data_dir,
            work_dir.as_deref(),
            authorized_write_dirs.as_deref(),
            pinned_git_summary.as_deref(),
            mcp_enabled,
            Some(&app),
        )
    })
    .await
    .map_err(|_| native_text!("Request task failed", "请求任务异常").to_string())?
}

#[cfg(test)]
mod tests {
    #[test]
    fn http_errors_use_locale_independent_codes() {
        for (status, code) in [("401", "apiAuth"), ("403", "apiAuth"), ("402", "apiBalance"),
            ("429", "apiRateLimit"), ("422", "apiRequest"), ("503", "apiUnavailable")] {
            assert_eq!(super::http_code_error(status).unwrap_err(), format!("moonstone:{code}"));
        }
        assert!(super::http_code_error("200").is_ok());
    }

    use super::*;

    #[test]
    fn local_compatible_streaming_and_non_stream_fallback() {
        use std::io::{BufRead, BufReader, Read};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = endpoint(&format!("http://{}/v1", listener.local_addr().unwrap())).unwrap();
        let server = std::thread::spawn(move || {
            // Request 1: SSE stream with reasoning + content + usage
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&stream);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut headers).unwrap() > 0);
            }
            assert!(headers.starts_with("POST /v1/chat/completions "));
            assert!(headers.contains("Authorization: Bearer example_key"));
            let size = headers
                .to_ascii_lowercase()
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            let data: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(data["stream"], true);
            assert_eq!(data["messages"][0]["role"], "system");
            assert_eq!(data["messages"][1]["content"], "你好\n\"test\"\\");
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"先想\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"收\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"到example_key\"}}]}\n\n",
                "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5,\"total_tokens\":15}}\n\n",
                "data: [DONE]\n\n"
            );
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            )
            .unwrap();

            // Request 2: non-stream JSON fallback
            let (mut stream2, _) = listener.accept().unwrap();
            let mut reader2 = BufReader::new(&stream2);
            let mut headers2 = String::new();
            while !headers2.ends_with("\r\n\r\n") {
                assert!(reader2.read_line(&mut headers2).unwrap() > 0);
            }
            let size2 = headers2
                .to_ascii_lowercase()
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let mut body2 = vec![0; size2];
            reader2.read_exact(&mut body2).unwrap();
            let reply2 = r#"{"choices":[{"message":{"content":"普通返回","reasoning_content":"思路"}}],"usage":{"prompt_tokens":3,"completion_tokens":2}}"#;
            write!(
                stream2,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                reply2.len(),
                reply2
            )
            .unwrap();
        });

        let profile = ApiProfile {
            provider: "compatible".into(),
            key_env: "EXAMPLE_API_KEY".into(),
            model: "example".into(),
            auth_mode: None,
            secret_id: None,
            base_url: None,
            channel: None,
            direct_mode: None,
            thinking_budget: None,
            reasoning_effort: None,
            timeout_minutes: None,
        };
        let turns = vec![
            Turn {
                role: "system".into(),
                content: "你是助手".into(),
                images: vec![],
            },
            Turn {
                role: "user".into(),
                content: "你好\n\"test\"\\".into(),
                images: vec![],
            },
        ];
        let res = send(
            profile,
            turns,
            "test_sse".into(),
            url.clone(),
            "example_key".into(),
            None,
        )
        .unwrap();
        assert_eq!(res.content, "收到[已隐藏]");
        assert_eq!(res.reasoning.as_deref(), Some("先想"));
        assert_eq!(
            res.usage,
            Some(ApiChatUsage {
                input_tokens: Some(10),
                cached_input_tokens: None,
                cache_write_tokens: None,
                output_tokens: Some(5),
                reasoning_tokens: None,
                total_tokens: Some(15),
            })
        );

        let profile2 = ApiProfile {
            provider: "compatible".into(),
            key_env: "EXAMPLE_API_KEY".into(),
            model: "example".into(),
            auth_mode: None,
            secret_id: None,
            base_url: None,
            channel: None,
            direct_mode: None,
            thinking_budget: None,
            reasoning_effort: None,
            timeout_minutes: None,
        };
        let res2 = send(
            profile2,
            vec![Turn {
                role: "user".into(),
                content: "hi".into(),
                images: vec![],
            }],
            "test_json".into(),
            url,
            "example_key".into(),
            None,
        )
        .unwrap();
        assert_eq!(res2.content, "普通返回");
        assert_eq!(res2.reasoning.as_deref(), Some("思路"));
        assert_eq!(res2.usage.as_ref().and_then(|u| u.total_tokens), Some(5));
        server.join().unwrap();
    }

    #[test]
    fn multimodal_payload_and_system_validation() {
        let turns = vec![Turn {
            role: "user".into(),
            content: "看图".into(),
            images: vec![ApiImageInput {
                mime: "image/png".into(),
                data_base64: "AAAA".into(),
                name: "shot.png".into(),
            }],
        }];
        let (msgs, has_img) = build_api_messages_json(&turns).unwrap();
        assert!(has_img);
        assert_eq!(msgs[0]["content"][0]["text"], "看图");
        assert_eq!(
            msgs[0]["content"][1]["image_url"]["url"],
            "data:image/png;base64,AAAA"
        );

        assert!(build_api_messages_json(&[
            Turn {
                role: "user".into(),
                content: "u".into(),
                images: vec![]
            },
            Turn {
                role: "system".into(),
                content: "late".into(),
                images: vec![]
            }
        ])
        .is_err());
    }

    #[test]
    fn local_compatible_models_list() {
        use std::io::{BufRead, BufReader};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!(
            "http://{}/v1/chat/completions",
            listener.local_addr().unwrap()
        );
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(&stream);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut headers).unwrap() > 0);
            }
            assert!(headers.starts_with("GET /v1/models "));
            assert!(headers.contains("Authorization: Bearer example_key"));
            let reply = r#"{"data":[{"id":"z-model"},{"id":"a-model"},{"id":"z-model"}]}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                reply.len(),
                reply
            )
            .unwrap();
        });
        let models = list_models_http(&base, "example_key", "", "models_test".into()).unwrap();
        assert_eq!(models, vec!["a-model", "z-model"]);
        server.join().unwrap();
    }

    #[test]
    fn endpoints_and_models_paths() {
        assert_eq!(
            endpoint("https://example.org/v1/").unwrap(),
            "https://example.org/v1/chat/completions"
        );
        assert_eq!(
            models_endpoint("https://example.org/v1/chat/completions").unwrap(),
            "https://example.org/v1/models"
        );
        assert_eq!(
            models_endpoint("https://api.deepseek.com").unwrap(),
            "https://api.deepseek.com/models"
        );
        assert!(endpoint("http://127.0.0.1:8888/v1").is_ok());
        for url in [
            "http://example.org",
            "file:///tmp",
            "https://user@example.org",
            "https://example.org/?key=value",
            "https://example.org/#frag",
        ] {
            assert!(endpoint(url).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn stored_secret_profile_resolves_with_explicit_base_url() {
        let dir =
            std::env::temp_dir().join(format!("moonstone_api_stored_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        secrets::save_secret(&dir, "sec_compat_1", "sk-stored-demo").unwrap();
        let profile = ApiProfile {
            provider: "compatible".into(),
            key_env: String::new(),
            model: "demo-model".into(),
            auth_mode: Some("stored".into()),
            secret_id: Some("sec_compat_1".into()),
            base_url: Some("https://api.example.com/v1".into()),
            channel: None,
            direct_mode: None,
            thinking_budget: None,
            reasoning_effort: None,
            timeout_minutes: None,
        };
        let (base, key) = resolve_base_and_key(&profile, Some(&dir), true).unwrap();
        assert_eq!(base, "https://api.example.com/v1");
        assert_eq!(key, "sk-stored-demo");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn errors_and_echo_do_not_expose_key() {
        assert_eq!(
            parse_non_stream_json(
                r#"{"choices":[{"message":{"content":"example_key"}}]}"#,
                "example_key",
                12
            )
            .unwrap()
            .content,
            "[已隐藏]"
        );
        assert!(!check_http_status(b"example_key\n401")
            .unwrap_err()
            .contains("example_key"));
    }

    #[test]
    fn exchange_streaming_with_stderr_captures_bounded_stderr() {
        const MARK: &str = "MOONSTONE_STDERR_TEST";
        if std::env::var_os(MARK).is_some() {
            println!("out-line");
            eprintln!("permission required: rag-mcp__get_index_stats");
            return;
        }
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.env(MARK, "1").args([
            "exchange_streaming_with_stderr_captures_bounded_stderr",
            "--nocapture",
        ]);
        let mut streamed_lines = Vec::new();
        let res = exchange_streaming_with_stderr(
            cmd,
            "stderr_test".into(),
            String::new(),
            "spawn",
            "run",
            |line| streamed_lines.push(String::from_utf8_lossy(line).into_owned()),
        )
        .unwrap();
        assert!(String::from_utf8_lossy(&res.stdout).contains("out-line"));
        assert!(streamed_lines.iter().any(|l| l.contains("out-line")));
        assert!(String::from_utf8_lossy(&res.stderr)
            .contains("permission required: rag-mcp__get_index_stats"));
    }

    #[test]
    fn mcp_tool_calling_loop_via_loopback_http() {
        use std::io::{BufRead, BufReader, Read};
        let mcp_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let mcp_url = format!("http://{}/mcp", mcp_listener.local_addr().unwrap());

        let mcp_thread = std::thread::spawn(move || {
            for _ in 0..4 {
                let (mut stream, _) = mcp_listener.accept().unwrap();
                let mut reader = BufReader::new(&stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    if reader.read_line(&mut headers).unwrap_or(0) == 0 {
                        break;
                    }
                }
                let size = headers
                    .to_ascii_lowercase()
                    .lines()
                    .find_map(|s| s.strip_prefix("content-length: "))
                    .and_then(|s| s.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                let mut body = vec![0; size];
                reader.read_exact(&mut body).unwrap();
                let req: Value = serde_json::from_slice(&body).unwrap();
                let method = req["method"].as_str().unwrap_or("");
                if let Some(id) = req.get("id").cloned() {
                    let resp = match method {
                        "initialize" => json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "protocolVersion": "2024-11-05",
                                "capabilities": { "tools": {} },
                                "serverInfo": { "name": "mock-calc", "version": "1.0" }
                            }
                        }),
                        "tools/list" => json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "tools": [{
                                    "name": "multiply",
                                    "description": "Multiply two integers",
                                    "inputSchema": {
                                        "type": "object",
                                        "properties": { "a": { "type": "integer" }, "b": { "type": "integer" } }
                                    }
                                }]
                            }
                        }),
                        "tools/call" => {
                            let a = req["params"]["arguments"]["a"].as_i64().unwrap_or(0);
                            let b = req["params"]["arguments"]["b"].as_i64().unwrap_or(0);
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "content": [{ "type": "text", "text": format!("{}", a * b) }],
                                    "isError": false
                                }
                            })
                        }
                        _ => {
                            json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"not found"}})
                        }
                    };
                    let body_str = resp.to_string();
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body_str.len(),
                        body_str
                    )
                    .unwrap();
                } else {
                    write!(
                        stream,
                        "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    )
                    .unwrap();
                }
            }
        });

        let llm_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let llm_url =
            endpoint(&format!("http://{}/v1", llm_listener.local_addr().unwrap())).unwrap();
        let llm_thread = std::thread::spawn(move || {
            // Round 1: LLM receives tools and streams tool_call
            let (mut s1, _) = llm_listener.accept().unwrap();
            let mut r1 = BufReader::new(&s1);
            let mut h1 = String::new();
            while !h1.ends_with("\r\n\r\n") {
                assert!(r1.read_line(&mut h1).unwrap() > 0);
            }
            let sz1 = h1
                .to_ascii_lowercase()
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let mut b1 = vec![0; sz1];
            r1.read_exact(&mut b1).unwrap();
            let d1: Value = serde_json::from_slice(&b1).unwrap();
            assert_eq!(d1["tools"][0]["function"]["name"], "mcp__calc__multiply");
            let sse1 = concat!(
                "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"mcp__calc__multiply\",\"arguments\":\"{\\\"a\\\":6,\"}}]}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"b\\\":7}\"}}]}}]}\n\n",
                "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":4,\"total_tokens\":14}}\n\n",
                "data: [DONE]\n\n"
            );
            write!(
                s1,
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse1.len(),
                sse1
            )
            .unwrap();

            // Round 2: LLM receives tool output "42" and returns final answer
            let (mut s2, _) = llm_listener.accept().unwrap();
            let mut r2 = BufReader::new(&s2);
            let mut h2 = String::new();
            while !h2.ends_with("\r\n\r\n") {
                assert!(r2.read_line(&mut h2).unwrap() > 0);
            }
            let sz2 = h2
                .to_ascii_lowercase()
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let mut b2 = vec![0; sz2];
            r2.read_exact(&mut b2).unwrap();
            let d2: Value = serde_json::from_slice(&b2).unwrap();
            let msgs = d2["messages"].as_array().unwrap();
            assert_eq!(msgs.last().unwrap()["role"], "tool");
            assert_eq!(msgs.last().unwrap()["content"], "42");
            let sse2 = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"结果是 42\"}}]}\n\n",
                "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":20,\"completion_tokens\":5,\"total_tokens\":25}}\n\n",
                "data: [DONE]\n\n"
            );
            write!(
                s2,
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse2.len(),
                sse2
            )
            .unwrap();
        });

        let raw_srv = extensions::RawMcpServer {
            key: "moonstone::calc".into(),
            source_id: "moonstone".into(),
            source_label: "Moonstone 默认".into(),
            source_path: "~/.moonstone/mcp_config.json".into(),
            name: "calc".into(),
            transport: extensions::RawMcpTransport::Http {
                url: mcp_url,
                headers: HashMap::new(),
            },
            enabled: true,
            config_disabled: false,
            config_error: None,
            conflict: false,
            effective_tool_prefix: "calc".into(),
        };
        let hub = mcp_client::ActiveMcpHub::connect_enabled(&[raw_srv]);
        assert!(!hub.is_empty());

        let profile = ApiProfile {
            provider: "compatible".into(),
            key_env: String::new(),
            model: "demo".into(),
            auth_mode: None,
            secret_id: None,
            base_url: None,
            channel: None,
            direct_mode: None,
            thinking_budget: None,
            reasoning_effort: None,
            timeout_minutes: None,
        };
        let ledger_dir = std::env::temp_dir().join(format!(
            "moonstone_api_mcp_ledger_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&ledger_dir);
        let res = send_with_mcp(
            profile,
            vec![Turn {
                role: "user".into(),
                content: "6*7?".into(),
                images: vec![],
            }],
            "test_mcp_loop".into(),
            llm_url.clone(),
            "example_key".into(),
            Some(hub),
            Some(&ledger_dir),
            &llm_url,
            None,
        )
        .unwrap();
        assert_eq!(res.content, "结果是 42");
        assert_eq!(res.usage.as_ref().and_then(|u| u.total_tokens), Some(39));
        let ledger_raw =
            std::fs::read_to_string(ledger_dir.join(usage_ledger::LEDGER_FILE_NAME)).unwrap();
        let ledger_lines: Vec<LedgerRecord> = ledger_raw
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(ledger_lines.len(), 2);
        assert_eq!(ledger_lines[0].event_id, "api:test_mcp_loop:r0");
        assert_eq!(ledger_lines[1].event_id, "api:test_mcp_loop:r1");
        assert_eq!(ledger_lines[0].channel, "direct_api");
        assert_eq!(ledger_lines[0].provider, "compatible");
        assert_eq!(ledger_lines[0].model, "demo");
        assert_eq!(ledger_lines[0].requests, 1);
        assert_eq!(ledger_lines[0].input_tokens, Some(10));
        assert_eq!(ledger_lines[1].input_tokens, Some(20));
        let _ = std::fs::remove_dir_all(&ledger_dir);
        mcp_thread.join().unwrap();
        llm_thread.join().unwrap();
    }

    #[test]
    fn compatible_stream_options_retries_without_on_400_and_records_cache_reasoning() {
        use std::io::{BufRead, BufReader, Read};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = endpoint(&format!("http://{}/v1", listener.local_addr().unwrap())).unwrap();
        let server = std::thread::spawn(move || {
            // Attempt 1: includes stream_options -> reject with 400
            let (mut s1, _) = listener.accept().unwrap();
            let mut r1 = BufReader::new(&s1);
            let mut h1 = String::new();
            while !h1.ends_with("\r\n\r\n") {
                assert!(r1.read_line(&mut h1).unwrap() > 0);
            }
            let sz1 = h1
                .to_ascii_lowercase()
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let mut b1 = vec![0; sz1];
            r1.read_exact(&mut b1).unwrap();
            let d1: Value = serde_json::from_slice(&b1).unwrap();
            assert_eq!(d1["stream_options"]["include_usage"], true);
            let err_body = r#"{"error":{"message":"unsupported stream_options"}}"#;
            write!(
                s1,
                "HTTP/1.1 400 Bad Request\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                err_body.len(),
                err_body
            )
            .unwrap();

            // Attempt 2: retries without stream_options -> returns SSE with cached + reasoning
            let (mut s2, _) = listener.accept().unwrap();
            let mut r2 = BufReader::new(&s2);
            let mut h2 = String::new();
            while !h2.ends_with("\r\n\r\n") {
                assert!(r2.read_line(&mut h2).unwrap() > 0);
            }
            let sz2 = h2
                .to_ascii_lowercase()
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let mut b2 = vec![0; sz2];
            r2.read_exact(&mut b2).unwrap();
            let d2: Value = serde_json::from_slice(&b2).unwrap();
            assert!(d2.get("stream_options").is_none());
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"成功\"}}]}\n\n",
                "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":1000,\"completion_tokens\":200,\"total_tokens\":1200,\"prompt_tokens_details\":{\"cached_tokens\":600},\"completion_tokens_details\":{\"reasoning_tokens\":80}}}\n\n",
                "data: [DONE]\n\n"
            );
            write!(
                s2,
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            )
            .unwrap();
        });

        let ledger_dir = std::env::temp_dir().join(format!(
            "moonstone_stream_opts_retry_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&ledger_dir);
        let profile = ApiProfile {
            provider: "compatible".into(),
            key_env: String::new(),
            model: "demo-compat".into(),
            auth_mode: None,
            secret_id: None,
            base_url: Some("http://127.0.0.1:4000/v1".into()),
            channel: None,
            direct_mode: None,
            thinking_budget: None,
            reasoning_effort: None,
            timeout_minutes: None,
        };
        let res = send_with_mcp(
            profile,
            vec![Turn {
                role: "user".into(),
                content: "hi".into(),
                images: vec![],
            }],
            "test_stream_opts_fallback".into(),
            url,
            "example_key".into(),
            None,
            Some(&ledger_dir),
            "http://127.0.0.1:4000/v1",
            None,
        )
        .unwrap();
        assert_eq!(res.content, "成功");
        let usage = res.usage.unwrap();
        assert_eq!(usage.input_tokens, Some(400));
        assert_eq!(usage.cached_input_tokens, Some(600));
        assert_eq!(usage.output_tokens, Some(200));
        assert_eq!(usage.reasoning_tokens, Some(80));
        assert_eq!(usage.total_tokens, Some(1200));

        let ledger_raw =
            std::fs::read_to_string(ledger_dir.join(usage_ledger::LEDGER_FILE_NAME)).unwrap();
        let lines: Vec<LedgerRecord> = ledger_raw
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].event_id, "api:test_stream_opts_fallback:r0");
        assert_eq!(lines[0].channel, "litellm");
        assert_eq!(lines[0].input_tokens, Some(400));
        assert_eq!(lines[0].cached_input_tokens, Some(600));
        assert_eq!(lines[0].output_tokens, Some(200));
        assert_eq!(lines[0].reasoning_tokens, Some(80));
        assert_eq!(lines[0].total_tokens_provider, Some(1200));
        let _ = std::fs::remove_dir_all(&ledger_dir);
        server.join().unwrap();
    }

    #[test]
    fn anthropic_streaming_thinking_cache_and_local_ollama_guards() {
        assert_eq!(
            anthropic::messages_endpoint("https://api.anthropic.com").unwrap(),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            anthropic::models_endpoint("https://api.anthropic.com/v1/messages").unwrap(),
            "https://api.anthropic.com/v1/models"
        );
        assert_eq!(
            ollama_tags_endpoint("http://127.0.0.1:11434/v1").unwrap(),
            "http://127.0.0.1:11434/api/tags"
        );
        let parsed_tags =
            parse_ollama_tags_body(r#"{"models":[{"name":"qwen2.5-coder:14b"},{"name":"llama3.2"}]}"#)
                .unwrap();
        assert_eq!(parsed_tags, vec!["llama3.2", "qwen2.5-coder:14b"]);

        // Keyless local model must strictly reject non-loopback destinations.
        let bad_ollama = ApiProfile {
            provider: "ollama".into(),
            key_env: String::new(),
            model: "qwen2.5".into(),
            auth_mode: Some("none".into()),
            secret_id: None,
            base_url: Some("https://remote.example.com/v1".into()),
            channel: None,
            direct_mode: None,
            thinking_budget: None,
            reasoning_effort: None,
            timeout_minutes: None,
        };
        assert!(resolve_base_and_key(&bad_ollama, None, true).is_err());

        // Loopback local model succeeds without a key.
        let good_ollama = ApiProfile {
            provider: "ollama".into(),
            key_env: String::new(),
            model: "qwen2.5".into(),
            auth_mode: Some("none".into()),
            secret_id: None,
            base_url: Some("http://127.0.0.1:11434/v1".into()),
            channel: None,
            direct_mode: None,
            thinking_budget: None,
            reasoning_effort: None,
            timeout_minutes: None,
        };
        let (loc_base, loc_key) = resolve_base_and_key(&good_ollama, None, true).unwrap();
        assert_eq!(loc_base, "http://127.0.0.1:11434/v1");
        assert!(loc_key.is_empty());

        // Loopback Anthropic SSE server with thinking_delta + prompt cache usage -> ledger.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let url = format!("http://{addr}/v1/messages");
        let server = std::thread::spawn(move || {
            use std::io::{BufRead, BufReader, Read, Write};
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut headers = Vec::new();
            let mut line = String::new();
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                headers.push(line.to_ascii_lowercase());
            }
            assert!(headers.iter().any(|h| h == "x-api-key: sk-ant-test-key\r\n"));
            assert!(headers.iter().any(|h| h == "anthropic-version: 2023-06-01\r\n"));
            let cl = headers
                .iter()
                .find_map(|h| h.strip_prefix("content-length: "))
                .unwrap()
                .trim()
                .parse::<usize>()
                .unwrap();
            let mut body = vec![0u8; cl];
            reader.read_exact(&mut body).unwrap();
            let req: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(req["thinking"]["type"], "enabled");
            assert_eq!(req["thinking"]["budget_tokens"], 2048);
            assert_eq!(req["system"][0]["cache_control"]["type"], "ephemeral");

            let sse = concat!(
                "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":50,\"cache_read_input_tokens\":300,\"cache_creation_input_tokens\":20}}}\n\n",
                "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"先核对架构\"}}\n\n",
                "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"结论如下\"}}\n\n",
                "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":90}}\n\n",
                "data: {\"type\":\"message_stop\"}\n\n"
            );
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            )
            .unwrap();
        });

        let ledger_dir = std::env::temp_dir().join(format!(
            "moonstone_anthropic_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&ledger_dir);
        let profile = ApiProfile {
            provider: "anthropic".into(),
            key_env: String::new(),
            model: "claude-sonnet-4-5".into(),
            auth_mode: Some("stored".into()),
            secret_id: Some("sec_ant".into()),
            base_url: Some("https://api.anthropic.com".into()),
            channel: None,
            direct_mode: None,
            thinking_budget: Some(2048),
            reasoning_effort: None,
            timeout_minutes: None,
        };
        let res = anthropic::send_with_mcp(
            profile,
            vec![
                Turn {
                    role: "system".into(),
                    content: "你是架构师".into(),
                    images: vec![],
                },
                Turn {
                    role: "user".into(),
                    content: "分析设计".into(),
                    images: vec![],
                },
            ],
            "test_anthropic_sse".into(),
            url,
            "sk-ant-test-key".into(),
            None,
            Some(&ledger_dir),
            "https://api.anthropic.com",
            None,
        )
        .unwrap();
        assert_eq!(res.content, "结论如下");
        assert_eq!(res.reasoning.as_deref(), Some("先核对架构"));
        let usage = res.usage.unwrap();
        assert_eq!(usage.input_tokens, Some(50));
        assert_eq!(usage.cached_input_tokens, Some(300));
        assert_eq!(usage.cache_write_tokens, Some(20));
        assert_eq!(usage.output_tokens, Some(90));

        let ledger_raw =
            std::fs::read_to_string(ledger_dir.join(usage_ledger::LEDGER_FILE_NAME)).unwrap();
        assert!(ledger_raw.contains("direct_api"));
        assert!(ledger_raw.contains("claude-sonnet-4-5"));
        let _ = std::fs::remove_dir_all(&ledger_dir);
        server.join().unwrap();
    }

    #[test]
    fn reasoning_effort_sanitization_anthropic_mapping_and_openai_fallback() {
        assert_eq!(sanitize_reasoning_effort(None).unwrap(), None);
        assert_eq!(sanitize_reasoning_effort(Some("   ")).unwrap(), None);
        assert_eq!(sanitize_reasoning_effort(Some("high")).unwrap(), Some("high"));
        assert!(sanitize_reasoning_effort(Some("ultra")).is_err());

        let make_ant = |effort: Option<&str>, budget: Option<u32>| ApiProfile {
            provider: "anthropic".into(),
            key_env: String::new(),
            model: "claude-sonnet-4-5".into(),
            auth_mode: None,
            secret_id: None,
            base_url: None,
            channel: None,
            direct_mode: None,
            thinking_budget: budget,
            reasoning_effort: effort.map(str::to_owned),
            timeout_minutes: None,
        };
        assert_eq!(
            anthropic::resolve_anthropic_thinking_budget(&make_ant(Some("none"), Some(4096)))
                .unwrap(),
            None
        );
        assert_eq!(
            anthropic::resolve_anthropic_thinking_budget(&make_ant(Some("high"), Some(2048)))
                .unwrap(),
            Some(16384)
        );
        assert_eq!(
            anthropic::resolve_anthropic_thinking_budget(&make_ant(None, Some(4096))).unwrap(),
            Some(4096)
        );

        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = endpoint(&format!("http://{}/v1", listener.local_addr().unwrap())).unwrap();
        let server = std::thread::spawn(move || {
            let mut saw_effort = false;
            for attempt in 0..3 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut headers).unwrap() > 0);
                }
                let sz = headers
                    .to_ascii_lowercase()
                    .lines()
                    .find_map(|s| s.strip_prefix("content-length: "))
                    .unwrap()
                    .parse::<usize>()
                    .unwrap();
                let mut body = vec![0; sz];
                reader.read_exact(&mut body).unwrap();
                let parsed: Value = serde_json::from_slice(&body).unwrap();
                if parsed.get("reasoning_effort").is_some() {
                    if attempt == 0 {
                        assert_eq!(parsed["reasoning_effort"], "high");
                        saw_effort = true;
                    }
                    let err_body = r#"{"error":{"message":"unknown parameter reasoning_effort"}}"#;
                    write!(
                        stream,
                        "HTTP/1.1 400 Bad Request\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        err_body.len(),
                        err_body
                    )
                    .unwrap();
                } else {
                    assert!(saw_effort);
                    let ok = r#"{"choices":[{"message":{"content":"已降级兼容返回"}}]}"#;
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        ok.len(),
                        ok
                    )
                    .unwrap();
                    return;
                }
            }
            panic!("reasoning_effort fallback did not complete within 3 attempts");
        });

        let profile = ApiProfile {
            provider: "compatible".into(),
            key_env: String::new(),
            model: "demo".into(),
            auth_mode: None,
            secret_id: None,
            base_url: Some("http://127.0.0.1:4000/v1".into()),
            channel: None,
            direct_mode: None,
            thinking_budget: None,
            reasoning_effort: Some("high".into()),
            timeout_minutes: None,
        };
        let res = send_with_mcp(
            profile,
            vec![Turn {
                role: "user".into(),
                content: "hi".into(),
                images: vec![],
            }],
            "test_effort_fallback".into(),
            url.clone(),
            "example_key".into(),
            None,
            None,
            &url,
            None,
        )
        .unwrap();
        assert_eq!(res.content, "已降级兼容返回");
        server.join().unwrap();
    }

    #[test]
    fn cancel_before_spawn_blocks_request_execution() {
        let req_id = format!("pre_cancelled_req_{}", std::process::id());
        cancel_api_chat(req_id.clone()).unwrap();
        let profile = ApiProfile {
            provider: "compatible".into(),
            key_env: "DEEPSEEK_API_KEY".into(),
            model: "demo".into(),
            auth_mode: None,
            secret_id: None,
            base_url: Some("http://127.0.0.1:9/v1".into()),
            channel: None,
            direct_mode: None,
            thinking_budget: None,
            reasoning_effort: None,
            timeout_minutes: None,
        };
        let err = complete(
            profile,
            vec![Turn {
                role: "user".into(),
                content: "hello".into(),
                images: vec![],
            }],
            req_id,
            &std::env::temp_dir(),
            None,
            None,
            None,
            false,
            None,
        )
        .unwrap_err();
        assert_eq!(err, "已取消");
    }

    #[test]
    fn exchange_streaming_with_limits_activity_idle_and_size_guards() {
        use std::io::Write;

        const MARK: &str = "MOONSTONE_STREAM_LIMITS_TEST";
        if let Ok(mode) = std::env::var(MARK) {
            match mode.as_str() {
                "active" => {
                    for i in 0..4 {
                        println!("tick-{i}");
                        let _ = std::io::stdout().flush();
                        std::thread::sleep(std::time::Duration::from_millis(120));
                    }
                }
                "hang" => {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                }
                "oversize" => {
                    println!("{}", "x".repeat(256));
                    let _ = std::io::stdout().flush();
                }
                _ => {}
            }
            return;
        }

        let spawn_mode = |mode: &str| {
            let mut cmd = Command::new(std::env::current_exe().unwrap());
            cmd.env(MARK, mode).args([
                "exchange_streaming_with_limits_activity_idle_and_size_guards",
                "--nocapture",
            ]);
            cmd
        };

        // 0) Direct CLI limits enforce 5-minute idle timeout with no fixed total wall-clock cap
        for mode in ["plan", "build"] {
            let direct_limits = StreamLimits::for_direct_cli(mode);
            assert_eq!(direct_limits.idle_timeout, std::time::Duration::from_secs(300));
            assert!(direct_limits.total_timeout.is_none());
        }

        // 1) Active streaming exceeds idle_timeout overall (~480ms > 260ms) but stays alive via chunks
        let active_res = exchange_streaming_with_limits(
            spawn_mode("active"),
            format!("stream_active_{}", std::process::id()),
            String::new(),
            "spawn",
            "run",
            StreamLimits {
                max_output: 4096,
                idle_timeout: std::time::Duration::from_millis(260),
                total_timeout: None,
            },
            |_| {},
        )
        .unwrap();
        let active_out = String::from_utf8_lossy(&active_res.stdout);
        assert!(active_out.contains("tick-0") && active_out.contains("tick-3"));

        // 2) Silent hang is terminated once idle_timeout elapses
        let hang_err = exchange_streaming_with_limits(
            spawn_mode("hang"),
            format!("stream_hang_{}", std::process::id()),
            String::new(),
            "spawn",
            "run",
            StreamLimits {
                max_output: 4096,
                idle_timeout: std::time::Duration::from_millis(180),
                total_timeout: Some(std::time::Duration::from_secs(5)),
            },
            |_| {},
        )
        .err()
        .expect("silent hang should time out");
        assert!(hang_err.contains("长时间无新输出已超时"), "got: {hang_err}");

        // 3) Output cap returns explicit oversize error
        let size_err = exchange_streaming_with_limits(
            spawn_mode("oversize"),
            format!("stream_oversize_{}", std::process::id()),
            String::new(),
            "spawn",
            "run",
            StreamLimits {
                max_output: 64,
                idle_timeout: std::time::Duration::from_secs(2),
                total_timeout: Some(std::time::Duration::from_secs(5)),
            },
            |_| {},
        )
        .err()
        .expect("oversize stream should fail");
        assert!(
            size_err.contains("响应或事件流输出超过上限"),
            "got: {size_err}"
        );
    }

    #[test]
    fn stream_limits_respect_optional_timeout_minutes() {
        let default_api = StreamLimits::for_api_with_timeout(None);
        assert_eq!(default_api.idle_timeout, StreamLimits::DEFAULT.idle_timeout);
        assert_eq!(default_api.total_timeout, StreamLimits::DEFAULT.total_timeout);

        let custom_api = StreamLimits::for_api_with_timeout(Some(10));
        assert_eq!(custom_api.idle_timeout, std::time::Duration::from_secs(600));
        assert_eq!(
            custom_api.total_timeout,
            Some(std::time::Duration::from_secs(615))
        );

        let default_cli = StreamLimits::for_direct_cli_with_timeout("plan", None);
        assert_eq!(default_cli.idle_timeout, std::time::Duration::from_secs(300));
        assert!(default_cli.total_timeout.is_none());

        let custom_cli = StreamLimits::for_direct_cli_with_timeout("build", Some(12));
        assert_eq!(custom_cli.idle_timeout, std::time::Duration::from_secs(720));
        assert!(custom_cli.total_timeout.is_none());
    }
}
