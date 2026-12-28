use crate::extensions::{expand_tilde, RawMcpServer, RawMcpTransport};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::env;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
const MAX_TOOL_OUTPUT_CHARS: usize = 32 * 1024;
const MAX_HTTP_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_STDERR_BYTES: usize = 16 * 1024;
const MAX_TOOLS_EXPOSED: usize = 64;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpProbeResult {
    pub ok: bool,
    pub server_key: String,
    pub server_name: String,
    pub transport: String,
    pub tools: Vec<McpToolInfo>,
    pub latency_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct McpToolCallResult {
    pub text: String,
    pub is_error: bool,
}

fn redact_secrets<'a, I>(text: &str, secrets: I) -> String
where
    I: IntoIterator<Item = &'a str>,
{
    let mut out = text.to_owned();
    for s in secrets {
        let clean = s.trim();
        if clean.len() >= 4 {
            out = out.replace(clean, native_text!("[redacted]", "[已隐藏]"));
        }
    }
    out
}

fn decode_process_stderr(bytes: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_owned();
    }
    #[cfg(windows)]
    {
        if !bytes.is_empty() && bytes.len() <= i32::MAX as usize {
            #[link(name = "kernel32")]
            extern "system" {
                fn MultiByteToWideChar(
                    code_page: u32,
                    dw_flags: u32,
                    lp_multi_byte_str: *const u8,
                    cb_multi_byte: i32,
                    lp_wide_char_str: *mut u16,
                    cch_wide_char: i32,
                ) -> i32;
            }
            const CP_ACP: u32 = 0;
            // SAFETY: Passing valid pointer/length to Win32 MultiByteToWideChar for read-only size query then fill.
            let wide_len = unsafe {
                MultiByteToWideChar(
                    CP_ACP,
                    0,
                    bytes.as_ptr(),
                    bytes.len() as i32,
                    std::ptr::null_mut(),
                    0,
                )
            };
            if wide_len > 0 {
                let mut wide = vec![0u16; wide_len as usize];
                let written = unsafe {
                    MultiByteToWideChar(
                        CP_ACP,
                        0,
                        bytes.as_ptr(),
                        bytes.len() as i32,
                        wide.as_mut_ptr(),
                        wide_len,
                    )
                };
                if written > 0 {
                    return String::from_utf16_lossy(&wide[..written as usize]);
                }
            }
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    let truncated: String = text.chars().take(max_chars).collect();
    native_format!("{truncated}\n… (output truncated to 32 KB)", "{truncated}\n…（输出过长，已截断至 32KB）")
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return None;
    }
    let direct = expand_tilde(trimmed);
    if direct.is_absolute() && direct.is_file() {
        return Some(direct);
    }
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let cand = dir.join(trimmed);
        if cand.is_file() {
            return Some(cand);
        }
        #[cfg(windows)]
        {
            for ext in ["exe", "cmd", "bat"] {
                let with_ext = dir.join(format!("{trimmed}.{ext}"));
                if with_ext.is_file() {
                    return Some(with_ext);
                }
            }
        }
    }
    None
}

fn build_stdio_command(
    command: &str,
    args: &[String],
    env_map: &HashMap<String, String>,
    cwd: Option<&str>,
) -> Result<Command, String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err(native_text!("MCP stdio command cannot be empty", "MCP Stdio command 不能为空").into());
    }
    let resolved = find_in_path(trimmed).unwrap_or_else(|| expand_tilde(trimmed));

    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let is_script = resolved
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
        let mut c = if is_script {
            let root = env::var_os("SystemRoot").ok_or(native_text!("Windows system directory not found", "找不到 Windows 系统目录"))?;
            let cmd_exe = PathBuf::from(root).join("System32").join("cmd.exe");
            let mut wrap = Command::new(cmd_exe);
            wrap.arg("/C").arg(&resolved);
            wrap
        } else {
            Command::new(&resolved)
        };
        c.creation_flags(0x08000000);
        c
    };

    #[cfg(not(windows))]
    let mut cmd = Command::new(&resolved);

    cmd.args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_remove("SSLKEYLOGFILE");

    if let Some(work_dir) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        let p = expand_tilde(work_dir);
        if p.is_dir() {
            cmd.current_dir(p);
        }
    }
    for (k, v) in env_map {
        if !k.trim().is_empty() {
            cmd.env(k.trim(), v);
        }
    }
    Ok(cmd)
}

pub(crate) struct StdioMcpSession {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Result<String, String>>,
    next_id: u64,
    env_values: Vec<String>,
}

impl StdioMcpSession {
    pub fn connect(
        command: &str,
        args: &[String],
        env_map: &HashMap<String, String>,
        cwd: Option<&str>,
    ) -> Result<Self, String> {
        let mut cmd = build_stdio_command(command, args, env_map, cwd)?;
        let mut child = cmd
            .spawn()
            .map_err(|e| native_format!("Could not start stdio MCP server ({command}): {e}", "无法启动 Stdio MCP 服务（{command}）：{e}"))?;
        let stdin = child.stdin.take().ok_or(native_text!("Cannot open MCP stdin", "无法打开 MCP 标准输入"))?;
        let stdout = child.stdout.take().ok_or(native_text!("Cannot open MCP stdout", "无法打开 MCP 标准输出"))?;
        let stderr = child.stderr.take();

        if let Some(err_stream) = stderr {
            std::thread::spawn(move || {
                use std::io::Read;
                let mut reader = BufReader::new(err_stream);
                let mut total = 0usize;
                let mut buf = [0u8; 1024];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            total = total.saturating_add(n);
                            if total > MAX_STDERR_BYTES * 8 {
                                // Continue draining to prevent pipe deadlock without unbounded storage.
                                continue;
                            }
                        }
                    }
                }
            });
        }

        let (tx, rx) = mpsc::channel::<Result<String, String>>();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) => break,
                    Ok(_) => {
                        let trimmed = line.trim();
                        if !trimmed.is_empty() && tx.send(Ok(trimmed.to_owned())).is_err() {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Err(native_format!("Cannot read MCP output: {e}", "读取 MCP 输出失败: {e}")));
                        break;
                    }
                }
            }
        });

        let mut session = Self {
            child,
            stdin,
            rx,
            next_id: 1,
            env_values: env_map.values().cloned().collect(),
        };
        session.initialize()?;
        Ok(session)
    }

    fn write_json_line(&mut self, payload: &Value) -> Result<(), String> {
        let text =
            serde_json::to_string(payload).map_err(|e| native_format!("Cannot serialize MCP request: {e}", "序列化 MCP 请求失败: {e}"))?;
        self.stdin
            .write_all(text.as_bytes())
            .and_then(|_| self.stdin.write_all(b"\n"))
            .and_then(|_| self.stdin.flush())
            .map_err(|e| native_format!("Cannot write MCP stdin: {e}", "写入 MCP 标准输入失败: {e}"))
    }

    fn request(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let req_id = self.next_id;
        self.next_id += 1;
        let payload = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": method,
            "params": params
        });
        self.write_json_line(&payload)?;

        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(native_format!("MCP request {method} timed out", "MCP 请求 {method} 超时"));
            }
            let line = match self.rx.recv_timeout(remaining) {
                Ok(Ok(l)) => l,
                Ok(Err(err)) => return Err(err),
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    return Err(native_format!("MCP request {method} timed out", "MCP 请求 {method} 超时"));
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(native_text!("MCP server exited", "MCP 服务进程已退出").into());
                }
            };
            let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let Some(msg_id) = msg.get("id").and_then(|v| v.as_u64()) else {
                // Skip server notifications.
                continue;
            };
            if msg_id != req_id {
                continue;
            }
            if let Some(err_obj) = msg.get("error").filter(|v| !v.is_null()) {
                let err_msg = err_obj["message"].as_str().unwrap_or(native_text!("MCP server error", "MCP 服务返回错误"));
                return Err(redact_secrets(
                    err_msg,
                    self.env_values.iter().map(String::as_str),
                ));
            }
            return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
        }
    }

    fn initialize(&mut self) -> Result<(), String> {
        let _ = self.request(
            "initialize",
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {
                    "name": "moonstone",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
            Duration::from_secs(15),
        )?;
        self.write_json_line(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }))
    }

    pub fn list_tools(&mut self) -> Result<Vec<McpToolInfo>, String> {
        let res = self.request("tools/list", json!({}), Duration::from_secs(15))?;
        parse_tools_list_value(&res)
    }

    pub fn call_tool(&mut self, name: &str, arguments: Value) -> Result<McpToolCallResult, String> {
        let res = self.request(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
            Duration::from_secs(30),
        )?;
        Ok(parse_tool_call_result(
            &res,
            self.env_values.iter().map(String::as_str),
        ))
    }
}

impl Drop for StdioMcpSession {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub(crate) struct HttpMcpSession {
    url: String,
    headers: HashMap<String, String>,
    session_id: Option<String>,
    next_id: u64,
}

impl HttpMcpSession {
    pub fn connect(url: &str, headers: &HashMap<String, String>) -> Result<Self, String> {
        let mut s = Self {
            url: url.trim().to_owned(),
            headers: headers.clone(),
            session_id: None,
            next_id: 1,
        };
        s.initialize()?;
        Ok(s)
    }

    fn secret_iter(&self) -> impl Iterator<Item = &str> {
        self.headers.values().map(String::as_str)
    }

    fn send_jsonrpc(
        &mut self,
        payload: &Value,
        expect_response: bool,
    ) -> Result<Option<Value>, String> {
        #[cfg(windows)]
        let mut cmd = {
            use std::os::windows::process::CommandExt;
            let root = env::var_os("SystemRoot").ok_or(native_text!("Windows system directory not found", "找不到 Windows 系统目录"))?;
            let mut c = Command::new(PathBuf::from(root).join("System32").join("curl.exe"));
            c.creation_flags(0x08000000);
            c
        };
        #[cfg(not(windows))]
        let mut cmd = Command::new(crate::api_chat::resolve_unix_curl_binary());

        let body =
            serde_json::to_string(payload).map_err(|e| native_format!("Cannot serialize MCP request: {e}", "序列化 MCP 请求失败: {e}"))?;
        let mut config_lines = vec![
            "header = \"Content-Type: application/json\"".to_owned(),
            "header = \"Accept: application/json, text/event-stream\"".to_owned(),
        ];
        if let Some(ref sid) = self.session_id {
            config_lines.push(format!(
                "header = {}",
                json!(format!("Mcp-Session-Id: {sid}"))
            ));
        }
        for (k, v) in &self.headers {
            let key = k.trim();
            if key.is_empty()
                || key.eq_ignore_ascii_case("content-type")
                || key.eq_ignore_ascii_case("accept")
                || key.eq_ignore_ascii_case("mcp-session-id")
            {
                continue;
            }
            config_lines.push(format!("header = {}", json!(format!("{key}: {v}"))));
        }
        config_lines.push(format!("data-binary = {}", json!(body)));
        let config_str = format!("{}\n", config_lines.join("\n"));

        #[cfg(windows)]
        cmd.arg("--ssl-no-revoke");

        cmd.args([
            "-q",
            "--silent",
            "--show-error",
            "--globoff",
            "--noproxy",
            "localhost,127.0.0.1,::1",
            "--connect-timeout",
            "10",
            "--max-time",
            "30",
            "-i",
            "--config",
            "-",
            "--url",
            &self.url,
        ])
        .env_remove("SSLKEYLOGFILE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|_| native_text!("Cannot start curl for MCP", "无法启动系统 curl 请求 MCP 服务").to_owned())?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(config_str.as_bytes())
                .map_err(|_| native_text!("Cannot write MCP HTTP request", "写入 MCP HTTP 请求失败").to_owned())?;
        }
        let output = child
            .wait_with_output()
            .map_err(|_| native_text!("Failed waiting for MCP HTTP response", "等待 MCP HTTP 响应失败").to_owned())?;
        if !output.status.success() {
            let err_raw = decode_process_stderr(&output.stderr);
            return Err(redact_secrets(
                &native_format!("MCP HTTP request failed: {}", "MCP HTTP 请求失败: {}", err_raw.trim()),
                self.secret_iter(),
            ));
        }
        if output.stdout.len() > MAX_HTTP_BODY_BYTES {
            return Err(native_text!("MCP HTTP response exceeds 4 MB", "MCP HTTP 响应超过 4MB 上限").into());
        }
        let raw_text = String::from_utf8_lossy(&output.stdout);
        let (headers_block, resp_body) = split_http_headers_and_body(&raw_text);
        if let Some(status_code) = parse_http_status_code(headers_block) {
            if !(200..300).contains(&status_code) {
                return Err(native_format!("MCP HTTP status {status_code}", "MCP HTTP 服务返回状态码 {status_code}"));
            }
        }
        if let Some(sid) = extract_header_case_insensitive(headers_block, "mcp-session-id") {
            self.session_id = Some(sid);
        }
        if !expect_response {
            return Ok(None);
        }
        let parsed = extract_jsonrpc_from_http_body(resp_body, self.secret_iter())?;
        Ok(Some(parsed))
    }

    fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let req_id = self.next_id;
        self.next_id += 1;
        let payload = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": method,
            "params": params
        });
        let resp = self
            .send_jsonrpc(&payload, true)?
            .ok_or(native_text!("No MCP HTTP response", "MCP HTTP 未返回响应内容"))?;
        if let Some(err_obj) = resp.get("error").filter(|v| !v.is_null()) {
            let msg = err_obj["message"].as_str().unwrap_or(native_text!("MCP server error", "MCP 服务返回错误"));
            return Err(redact_secrets(msg, self.secret_iter()));
        }
        Ok(resp.get("result").cloned().unwrap_or(Value::Null))
    }

    fn initialize(&mut self) -> Result<(), String> {
        let _ = self.request(
            "initialize",
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {
                    "name": "moonstone",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
        )?;
        let _ = self.send_jsonrpc(
            &json!({
                "jsonrpc": "2.0",
                "method": "notifications/initialized"
            }),
            false,
        );
        Ok(())
    }

    pub fn list_tools(&mut self) -> Result<Vec<McpToolInfo>, String> {
        let res = self.request("tools/list", json!({}))?;
        parse_tools_list_value(&res)
    }

    pub fn call_tool(&mut self, name: &str, arguments: Value) -> Result<McpToolCallResult, String> {
        let res = self.request(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        )?;
        Ok(parse_tool_call_result(&res, self.secret_iter()))
    }
}

fn split_http_headers_and_body(raw: &str) -> (&str, &str) {
    // Handle possible multiple header blocks (e.g. 100 Continue) by splitting on the last blank line before body.
    let mut cursor = raw;
    let mut last_headers = "";
    loop {
        if let Some((h, b)) = cursor.split_once("\r\n\r\n") {
            if h.starts_with("HTTP/") {
                last_headers = h;
                cursor = b;
                if b.starts_with("HTTP/") {
                    continue;
                }
                return (last_headers, cursor);
            }
        } else if let Some((h, b)) = cursor.split_once("\n\n") {
            if h.starts_with("HTTP/") {
                last_headers = h;
                cursor = b;
                if b.starts_with("HTTP/") {
                    continue;
                }
                return (last_headers, cursor);
            }
        }
        break;
    }
    (last_headers, cursor)
}

fn parse_http_status_code(headers: &str) -> Option<u16> {
    let first_line = headers.lines().next()?.trim();
    let mut parts = first_line.split_whitespace();
    let _proto = parts.next()?;
    parts.next()?.parse::<u16>().ok()
}

fn extract_header_case_insensitive(headers: &str, target: &str) -> Option<String> {
    for line in headers.lines() {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case(target) {
                let val = v.trim();
                if !val.is_empty() {
                    return Some(val.to_owned());
                }
            }
        }
    }
    None
}

fn extract_jsonrpc_from_http_body<'a, I>(body: &str, secrets: I) -> Result<Value, String>
where
    I: IntoIterator<Item = &'a str>,
{
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Err(native_text!("Empty MCP HTTP response body", "MCP HTTP 响应体为空").into());
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        return Ok(val);
    }
    let mut last_json: Option<Value> = None;
    for line in trimmed.lines() {
        let l = line.trim();
        let Some(data) = l.strip_prefix("data:") else {
            continue;
        };
        let payload = data.trim();
        if payload.is_empty() || payload == "[DONE]" {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<Value>(payload) {
            if val.get("result").is_some() || val.get("error").is_some() {
                return Ok(val);
            }
            last_json = Some(val);
        }
    }
    if let Some(val) = last_json {
        return Ok(val);
    }
    let preview: String = trimmed.chars().take(160).collect();
    Err(redact_secrets(
        &native_format!("Cannot parse MCP HTTP response: {preview}", "无法解析 MCP HTTP 响应: {preview}"),
        secrets,
    ))
}

fn parse_tools_list_value(val: &Value) -> Result<Vec<McpToolInfo>, String> {
    let items = val
        .get("tools")
        .and_then(|v| v.as_array())
        .ok_or(native_text!("Invalid MCP tools/list response", "MCP tools/list 响应缺少 tools 列表"))?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let Some(name) = item["name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let description = item["description"].as_str().unwrap_or("").trim().to_owned();
        let schema = item
            .get("inputSchema")
            .filter(|v| v.is_object())
            .cloned()
            .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
        out.push(McpToolInfo {
            name: name.to_owned(),
            description,
            input_schema: schema,
        });
    }
    Ok(out)
}

fn parse_tool_call_result<'a, I>(val: &Value, secrets: I) -> McpToolCallResult
where
    I: IntoIterator<Item = &'a str>,
{
    let is_error = val
        .get("isError")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let mut parts = Vec::new();
    if let Some(items) = val.get("content").and_then(|v| v.as_array()) {
        for item in items {
            if let Some(txt) = item.get("text").and_then(|v| v.as_str()) {
                parts.push(txt.to_owned());
            } else if let Some(data) = item.get("data").and_then(|v| v.as_str()) {
                parts.push(native_format!("[Binary data, length {}]", "[二进制/数据片段，长度 {}]", data.len()));
            } else {
                parts.push(item.to_string());
            }
        }
    } else if !val.is_null() {
        parts.push(val.to_string());
    }
    let joined = parts.join("\n\n");
    let redacted = redact_secrets(&joined, secrets);
    McpToolCallResult {
        text: truncate_chars(&redacted, MAX_TOOL_OUTPUT_CHARS),
        is_error,
    }
}

pub(crate) enum McpSession {
    Stdio(StdioMcpSession),
    Http(HttpMcpSession),
}

impl McpSession {
    pub fn connect(server: &RawMcpServer) -> Result<Self, String> {
        if let Some(ref err) = server.config_error {
            return Err(err.clone());
        }
        match &server.transport {
            RawMcpTransport::Stdio {
                command,
                args,
                env,
                cwd,
            } => Ok(Self::Stdio(StdioMcpSession::connect(
                command,
                args,
                env,
                cwd.as_deref(),
            )?)),
            RawMcpTransport::Http { url, headers } => {
                Ok(Self::Http(HttpMcpSession::connect(url, headers)?))
            }
        }
    }

    pub fn list_tools(&mut self) -> Result<Vec<McpToolInfo>, String> {
        match self {
            Self::Stdio(s) => s.list_tools(),
            Self::Http(s) => s.list_tools(),
        }
    }

    pub fn call_tool(&mut self, name: &str, arguments: Value) -> Result<McpToolCallResult, String> {
        match self {
            Self::Stdio(s) => s.call_tool(name, arguments),
            Self::Http(s) => s.call_tool(name, arguments),
        }
    }
}

pub(crate) fn probe_server(server: &RawMcpServer) -> McpProbeResult {
    let started = Instant::now();
    let transport = match server.transport {
        RawMcpTransport::Stdio { .. } => "stdio",
        RawMcpTransport::Http { .. } => "http",
    }
    .to_owned();

    let res = (|| -> Result<Vec<McpToolInfo>, String> {
        let mut session = McpSession::connect(server)?;
        session.list_tools()
    })();

    let latency_ms = started.elapsed().as_millis() as u64;
    match res {
        Ok(tools) => McpProbeResult {
            ok: true,
            server_key: server.key.clone(),
            server_name: server.name.clone(),
            transport,
            tools,
            latency_ms,
            error: None,
        },
        Err(err) => McpProbeResult {
            ok: false,
            server_key: server.key.clone(),
            server_name: server.name.clone(),
            transport,
            tools: Vec::new(),
            latency_ms,
            error: Some(err),
        },
    }
}

fn sanitize_fn_segment(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "item".to_owned()
    } else {
        trimmed.to_owned()
    }
}

pub(crate) fn build_openai_tool_name(
    server: &str,
    tool: &str,
    used: &mut HashSet<String>,
) -> String {
    let s = sanitize_fn_segment(server);
    let t = sanitize_fn_segment(tool);
    let base = format!("mcp__{s}__{t}");
    let mut candidate: String = base.chars().take(64).collect();
    let mut suffix = 2usize;
    while !used.insert(candidate.clone()) {
        let tag = format!("_{suffix}");
        let max_prefix = 64usize.saturating_sub(tag.len());
        let prefix: String = base.chars().take(max_prefix).collect();
        candidate = format!("{prefix}{tag}");
        suffix += 1;
    }
    candidate
}

pub(crate) struct ActiveMcpHub {
    sessions: HashMap<String, McpSession>,
    openai_tools: Vec<Value>,
    tool_routes: HashMap<String, (String, String)>,
}

impl ActiveMcpHub {
    pub fn connect_enabled(servers: &[RawMcpServer]) -> Self {
        let mut sessions = HashMap::new();
        let mut openai_tools = Vec::new();
        let mut tool_routes = HashMap::new();
        let mut used_names = HashSet::new();

        for srv in servers {
            if !srv.enabled || srv.config_error.is_some() {
                continue;
            }
            if openai_tools.len() >= MAX_TOOLS_EXPOSED {
                break;
            }
            let Ok(mut session) = McpSession::connect(srv) else {
                continue;
            };
            let Ok(tools) = session.list_tools() else {
                continue;
            };
            if tools.is_empty() {
                continue;
            }
            for tool in tools {
                if openai_tools.len() >= MAX_TOOLS_EXPOSED {
                    break;
                }
                let fn_name = build_openai_tool_name(
                    &srv.effective_tool_prefix,
                    &tool.name,
                    &mut used_names,
                );
                tool_routes.insert(fn_name.clone(), (srv.key.clone(), tool.name.clone()));
                openai_tools.push(json!({
                    "type": "function",
                    "function": {
                        "name": fn_name,
                        "description": format!("[MCP {}] {}", srv.effective_tool_prefix, tool.description),
                        "parameters": tool.input_schema
                    }
                }));
            }
            sessions.insert(srv.key.clone(), session);
        }

        Self {
            sessions,
            openai_tools,
            tool_routes,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.openai_tools.is_empty()
    }

    pub fn openai_tools(&self) -> &[Value] {
        &self.openai_tools
    }

    pub fn resolve_route(&self, fn_name: &str) -> Option<(String, String)> {
        self.tool_routes.get(fn_name).cloned()
    }

    pub fn call_openai_tool(&mut self, fn_name: &str, raw_args: &str) -> String {
        let Some((srv_name, orig_tool)) = self.tool_routes.get(fn_name).cloned() else {
            return native_format!("MCP tool not found: {fn_name}", "未找到 MCP 工具：{fn_name}");
        };
        let Some(session) = self.sessions.get_mut(&srv_name) else {
            return native_format!("MCP server {srv_name} disconnected", "MCP 服务 {srv_name} 未连接");
        };
        let args_val: Value = if raw_args.trim().is_empty() {
            json!({})
        } else {
            match serde_json::from_str::<Value>(raw_args) {
                Ok(v) if v.is_object() => v,
                Ok(_) => json!({}),
                Err(e) => return native_format!("Invalid tool argument JSON: {e}", "工具参数 JSON 无效: {e}"),
            }
        };
        match session.call_tool(&orig_tool, args_val) {
            Ok(res) => {
                if res.is_error {
                    native_format!("Tool error:\n{}", "工具执行返回错误：\n{}", res.text)
                } else if res.text.trim().is_empty() {
                    native_text!("(Tool succeeded with no output)", "（工具执行成功，返回为空）").to_owned()
                } else {
                    res.text
                }
            }
            Err(err) => native_format!("MCP tool call failed: {err}", "调用 MCP 工具失败：{err}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn handle_mock_mcp_rpc(req: &Value) -> Option<Value> {
        let id = req.get("id")?.clone();
        let method = req["method"].as_str().unwrap_or("");
        match method {
            "initialize" => Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "mock-mcp", "version": "1.0.0" }
                }
            })),
            "tools/list" => Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "tools": [{
                        "name": "echo_sum",
                        "description": "Add two integers",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "a": { "type": "integer" },
                                "b": { "type": "integer" }
                            },
                            "required": ["a", "b"]
                        }
                    }]
                }
            })),
            "tools/call" => {
                let a = req["params"]["arguments"]["a"].as_i64().unwrap_or(0);
                let b = req["params"]["arguments"]["b"].as_i64().unwrap_or(0);
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{ "type": "text", "text": format!("sum={}", a + b) }],
                        "isError": false
                    }
                }))
            }
            _ => Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": "Method not found" }
            })),
        }
    }

    #[test]
    fn stdio_mcp_initialize_list_and_call() {
        const MARK: &str = "MOONSTONE_MOCK_STDIO_MCP";
        if env::var_os(MARK).is_some() {
            let stdin = std::io::stdin();
            let mut stdout = std::io::stdout();
            let mut line = String::new();
            while stdin.read_line(&mut line).unwrap_or(0) > 0 {
                if let Ok(req) = serde_json::from_str::<Value>(line.trim()) {
                    if let Some(resp) = handle_mock_mcp_rpc(&req) {
                        writeln!(stdout, "{resp}").unwrap();
                        stdout.flush().unwrap();
                    }
                }
                line.clear();
            }
            return;
        }

        let exe = env::current_exe().unwrap();
        let mut env_map = HashMap::new();
        env_map.insert(MARK.to_owned(), "1".to_owned());
        let args = vec![
            "mcp_client::tests::stdio_mcp_initialize_list_and_call".to_owned(),
            "--nocapture".to_owned(),
        ];
        let mut session =
            StdioMcpSession::connect(&exe.to_string_lossy(), &args, &env_map, None).unwrap();
        let tools = session.list_tools().unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "echo_sum");

        let call = session
            .call_tool("echo_sum", json!({"a": 19, "b": 23}))
            .unwrap();
        assert!(!call.is_error);
        assert_eq!(call.text, "sum=42");
    }

    #[test]
    fn http_mcp_initialize_list_and_call_via_loopback() {
        use std::io::Read;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());

        let server_thread = std::thread::spawn(move || {
            for idx in 0..4 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    if reader.read_line(&mut headers).unwrap_or(0) == 0 {
                        break;
                    }
                }
                assert!(headers.contains("X-Test-Key: secret_header_token"));
                let content_len = headers
                    .lines()
                    .find_map(|l| {
                        let (k, v) = l.split_once(':')?;
                        if k.trim().eq_ignore_ascii_case("content-length") {
                            v.trim().parse::<usize>().ok()
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0);
                let mut buf = vec![0u8; content_len];
                reader.read_exact(&mut buf).unwrap();
                let req: Value = serde_json::from_slice(&buf).unwrap();
                if let Some(resp_val) = handle_mock_mcp_rpc(&req) {
                    let resp_str = resp_val.to_string();
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: sess-123\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        resp_str.len(),
                        resp_str
                    )
                    .unwrap();
                } else {
                    assert_eq!(idx, 1);
                    write!(
                        stream,
                        "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    )
                    .unwrap();
                }
            }
        });

        let mut headers = HashMap::new();
        headers.insert("X-Test-Key".to_owned(), "secret_header_token".to_owned());
        let mut session = HttpMcpSession::connect(&url, &headers).unwrap();
        assert_eq!(session.session_id.as_deref(), Some("sess-123"));
        let tools = session.list_tools().unwrap();
        assert_eq!(tools.len(), 1);
        let call = session
            .call_tool("echo_sum", json!({"a": 7, "b": 8}))
            .unwrap();
        assert_eq!(call.text, "sum=15");
        server_thread.join().unwrap();
    }

    #[test]
    fn builds_distinct_tool_names_for_cross_source_name_conflicts() {
        let mut used = HashSet::new();
        let t1 = build_openai_tool_name("gemini__docs", "search", &mut used);
        let t2 = build_openai_tool_name("codex__docs", "search", &mut used);
        assert_eq!(t1, "mcp__gemini__docs__search");
        assert_eq!(t2, "mcp__codex__docs__search");
        assert_ne!(t1, t2);
    }

    #[test]
    fn decode_process_stderr_handles_utf8_and_non_utf8() {
        assert_eq!(decode_process_stderr(b"curl: (35) schannel"), "curl: (35) schannel");
        // Non-UTF-8 bytes (e.g. GBK) should decode without panicking or losing ASCII prefix.
        let decoded = decode_process_stderr(b"curl: (35) \xb4\xed\xce\xf3");
        assert!(decoded.starts_with("curl: (35) "));
        assert!(!decoded.is_empty());
    }
}
