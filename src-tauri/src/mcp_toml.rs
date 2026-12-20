use serde_json::{Map, Value};

#[derive(Debug, Clone, PartialEq, Eq)]
enum Section {
    TopLevel,
    Server(String),
    ServerSub(String, String),
    Other,
}

fn split_toml_statements(raw: &str) -> Result<Vec<String>, String> {
    let normalized = raw.strip_prefix('\u{feff}').unwrap_or(raw).replace("\r\n", "\n");
    let chars: Vec<char> = normalized.chars().collect();
    let len = chars.len();
    let mut i = 0usize;
    let mut depth = 0usize;
    let mut current = String::new();
    let mut out = Vec::new();

    while i < len {
        // Multi-line basic string """..."""
        if i + 2 < len && chars[i] == '"' && chars[i + 1] == '"' && chars[i + 2] == '"' {
            current.push_str("\"\"\"");
            i += 3;
            let mut closed = false;
            while i < len {
                if chars[i] == '\\' && i + 1 < len {
                    current.push(chars[i]);
                    current.push(chars[i + 1]);
                    i += 2;
                    continue;
                }
                if i + 2 < len && chars[i] == '"' && chars[i + 1] == '"' && chars[i + 2] == '"' {
                    // Handle 4 or 5 quotes at end: emit extra quote(s) before closing """
                    let mut q_count = 3usize;
                    while i + q_count < len && chars[i + q_count] == '"' && q_count < 5 {
                        q_count += 1;
                    }
                    for _ in 0..q_count {
                        current.push('"');
                    }
                    i += q_count;
                    closed = true;
                    break;
                }
                current.push(chars[i]);
                i += 1;
            }
            if !closed {
                return Err(native_text!("Unclosed TOML multiline double-quoted string", "TOML 多行双引号字符串未闭合").into());
            }
            continue;
        }

        // Multi-line literal string '''...'''
        if i + 2 < len && chars[i] == '\'' && chars[i + 1] == '\'' && chars[i + 2] == '\'' {
            current.push_str("'''");
            i += 3;
            let mut closed = false;
            while i < len {
                if i + 2 < len && chars[i] == '\'' && chars[i + 1] == '\'' && chars[i + 2] == '\'' {
                    let mut q_count = 3usize;
                    while i + q_count < len && chars[i + q_count] == '\'' && q_count < 5 {
                        q_count += 1;
                    }
                    for _ in 0..q_count {
                        current.push('\'');
                    }
                    i += q_count;
                    closed = true;
                    break;
                }
                current.push(chars[i]);
                i += 1;
            }
            if !closed {
                return Err(native_text!("Unclosed TOML multiline single-quoted string", "TOML 多行单引号字符串未闭合").into());
            }
            continue;
        }

        // Single-line basic string "..."
        if chars[i] == '"' {
            current.push('"');
            i += 1;
            let mut closed = false;
            while i < len {
                let ch = chars[i];
                if ch == '\n' {
                    break;
                }
                if ch == '\\' && i + 1 < len {
                    current.push(ch);
                    current.push(chars[i + 1]);
                    i += 2;
                    continue;
                }
                current.push(ch);
                i += 1;
                if ch == '"' {
                    closed = true;
                    break;
                }
            }
            if !closed {
                return Err(native_text!("Unclosed TOML double-quoted string", "TOML 双引号字符串未闭合").into());
            }
            continue;
        }

        // Single-line literal string '...'
        if chars[i] == '\'' {
            current.push('\'');
            i += 1;
            let mut closed = false;
            while i < len {
                let ch = chars[i];
                if ch == '\n' {
                    break;
                }
                current.push(ch);
                i += 1;
                if ch == '\'' {
                    closed = true;
                    break;
                }
            }
            if !closed {
                return Err(native_text!("Unclosed TOML single-quoted string", "TOML 单引号字符串未闭合").into());
            }
            continue;
        }

        let ch = chars[i];
        if ch == '#' {
            while i < len && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if ch == '[' || ch == '{' {
            depth += 1;
            current.push(ch);
            i += 1;
            continue;
        }
        if ch == ']' || ch == '}' {
            depth = depth.saturating_sub(1);
            current.push(ch);
            i += 1;
            continue;
        }
        if ch == '\n' {
            if depth == 0 {
                let trimmed = current.trim();
                if !trimmed.is_empty() {
                    out.push(trimmed.to_owned());
                }
                current.clear();
            } else {
                current.push(' ');
            }
            i += 1;
            continue;
        }
        current.push(ch);
        i += 1;
    }

    if depth > 0 {
        return Err(native_text!("Unclosed TOML bracket", "TOML 括号未闭合").into());
    }
    let tail = current.trim();
    if !tail.is_empty() {
        out.push(tail.to_owned());
    }
    Ok(out)
}

fn unescape_basic_string(inner: &str, multiline: bool) -> Result<String, String> {
    let source = if multiline {
        inner.strip_prefix('\n').unwrap_or(inner)
    } else {
        inner
    };
    let chars: Vec<char> = source.chars().collect();
    let len = chars.len();
    let mut i = 0usize;
    let mut out = String::with_capacity(source.len());
    while i < len {
        let ch = chars[i];
        if ch != '\\' {
            out.push(ch);
            i += 1;
            continue;
        }
        i += 1;
        if i >= len {
            return Err(native_text!("Trailing TOML backslash", "TOML 字符串结尾存在孤立反斜杠").into());
        }
        match chars[i] {
            'b' => {
                out.push('\u{0008}');
                i += 1;
            }
            't' => {
                out.push('\t');
                i += 1;
            }
            'n' => {
                out.push('\n');
                i += 1;
            }
            'f' => {
                out.push('\u{000C}');
                i += 1;
            }
            'r' => {
                out.push('\r');
                i += 1;
            }
            '"' => {
                out.push('"');
                i += 1;
            }
            '\\' => {
                out.push('\\');
                i += 1;
            }
            'u' if i + 4 < len => {
                let hex: String = chars[i + 1..i + 5].iter().collect();
                let code = u32::from_str_radix(&hex, 16)
                    .map_err(|_| native_format!("Invalid TOML \\u escape: \\u{hex}", "TOML \\u 转义无效: \\u{hex}"))?;
                let c = char::from_u32(code).ok_or_else(|| native_format!("Invalid TOML Unicode code point: {hex}", "TOML Unicode 码点无效: {hex}"))?;
                out.push(c);
                i += 5;
            }
            'U' if i + 8 < len => {
                let hex: String = chars[i + 1..i + 9].iter().collect();
                let code = u32::from_str_radix(&hex, 16)
                    .map_err(|_| native_format!("Invalid TOML \\U escape: \\U{hex}", "TOML \\U 转义无效: \\U{hex}"))?;
                let c = char::from_u32(code).ok_or_else(|| native_format!("Invalid TOML Unicode code point: {hex}", "TOML Unicode 码点无效: {hex}"))?;
                out.push(c);
                i += 9;
            }
            ws if multiline && (ws == ' ' || ws == '\t' || ws == '\n') => {
                // Line-ending backslash trims newline + whitespace
                while i < len && matches!(chars[i], ' ' | '\t' | '\n') {
                    i += 1;
                }
            }
            other => {
                return Err(native_format!("Unsupported TOML escape: \\{other}", "TOML 不支持的转义字符: \\{other}"));
            }
        }
    }
    Ok(out)
}

fn parse_dotted_key(raw: &str) -> Result<Vec<String>, String> {
    let chars: Vec<char> = raw.trim().chars().collect();
    let len = chars.len();
    let mut i = 0usize;
    let mut parts = Vec::new();

    loop {
        while i < len && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= len {
            break;
        }
        if chars[i] == '"' {
            i += 1;
            let mut buf = String::new();
            let mut closed = false;
            while i < len {
                if chars[i] == '\\' && i + 1 < len {
                    buf.push(chars[i]);
                    buf.push(chars[i + 1]);
                    i += 2;
                    continue;
                }
                if chars[i] == '"' {
                    i += 1;
                    closed = true;
                    break;
                }
                buf.push(chars[i]);
                i += 1;
            }
            if !closed {
                return Err(native_text!("Unclosed double-quoted TOML key", "TOML 键名双引号未闭合").into());
            }
            parts.push(unescape_basic_string(&buf, false)?);
        } else if chars[i] == '\'' {
            i += 1;
            let mut buf = String::new();
            let mut closed = false;
            while i < len {
                if chars[i] == '\'' {
                    i += 1;
                    closed = true;
                    break;
                }
                buf.push(chars[i]);
                i += 1;
            }
            if !closed {
                return Err(native_text!("Unclosed single-quoted TOML key", "TOML 键名单引号未闭合").into());
            }
            parts.push(buf);
        } else {
            let mut buf = String::new();
            while i < len
                && (chars[i].is_ascii_alphanumeric() || chars[i] == '_' || chars[i] == '-')
            {
                buf.push(chars[i]);
                i += 1;
            }
            if buf.is_empty() {
                return Err(native_format!("Invalid TOML key: {}", "TOML 键名格式无效: {}", raw.trim()));
            }
            parts.push(buf);
        }

        while i < len && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= len {
            break;
        }
        if chars[i] != '.' {
            return Err(native_format!("Missing TOML key separator '.': {}", "TOML 键路径缺少分隔符 '.': {}", raw.trim()));
        }
        i += 1;
    }

    if parts.is_empty() {
        return Err(native_text!("Empty TOML key", "TOML 键名不能为空").into());
    }
    Ok(parts)
}

fn split_key_value_outside_quotes(stmt: &str) -> Option<(&str, &str)> {
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;
    for (idx, ch) in stmt.char_indices() {
        if in_double {
            if escaped {
                escaped = false;
                continue;
            }
            if ch == '\\' {
                escaped = true;
                continue;
            }
            if ch == '"' {
                in_double = false;
            }
            continue;
        }
        if in_single {
            if ch == '\'' {
                in_single = false;
            }
            continue;
        }
        match ch {
            '"' => in_double = true,
            '\'' => in_single = true,
            '=' => {
                let left = stmt[..idx].trim();
                let right = stmt[idx + 1..].trim();
                return Some((left, right));
            }
            _ => {}
        }
    }
    None
}

fn split_top_level_commas(inner: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut depth = 0usize;
    let bytes = inner.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        // Multi-line """..."""
        if i + 2 < bytes.len() && &bytes[i..i + 3] == b"\"\"\"" {
            i += 3;
            while i < bytes.len() {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    i += 2;
                    continue;
                }
                if i + 2 < bytes.len() && &bytes[i..i + 3] == b"\"\"\"" {
                    i += 3;
                    break;
                }
                i += 1;
            }
            continue;
        }
        // Multi-line '''...'''
        if i + 2 < bytes.len() && &bytes[i..i + 3] == b"'''" {
            i += 3;
            while i < bytes.len() {
                if i + 2 < bytes.len() && &bytes[i..i + 3] == b"'''" {
                    i += 3;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if bytes[i] == b'"' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    i += 2;
                    continue;
                }
                let b = bytes[i];
                i += 1;
                if b == b'"' {
                    break;
                }
            }
            continue;
        }
        if bytes[i] == b'\'' {
            i += 1;
            while i < bytes.len() {
                let b = bytes[i];
                i += 1;
                if b == b'\'' {
                    break;
                }
            }
            continue;
        }
        match bytes[i] {
            b'[' | b'{' => depth += 1,
            b']' | b'}' => depth = depth.saturating_sub(1),
            b',' if depth == 0 => {
                let part = inner[start..i].trim();
                if !part.is_empty() {
                    out.push(part);
                }
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }

    let tail = inner[start..].trim();
    if !tail.is_empty() {
        out.push(tail);
    }
    out
}

fn parse_toml_value(raw: &str) -> Result<Value, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err(native_text!("Empty TOML value", "TOML 值不能为空").into());
    }
    if s.starts_with("\"\"\"") && s.ends_with("\"\"\"") && s.len() >= 6 {
        return Ok(Value::String(unescape_basic_string(&s[3..s.len() - 3], true)?));
    }
    if s.starts_with("'''") && s.ends_with("'''") && s.len() >= 6 {
        let inner = &s[3..s.len() - 3];
        return Ok(Value::String(
            inner.strip_prefix('\n').unwrap_or(inner).to_owned(),
        ));
    }
    if s.starts_with('"') && s.ends_with('"') && s.len() >= 2 {
        return Ok(Value::String(unescape_basic_string(&s[1..s.len() - 1], false)?));
    }
    if s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2 {
        return Ok(Value::String(s[1..s.len() - 1].to_owned()));
    }
    if s == "true" {
        return Ok(Value::Bool(true));
    }
    if s == "false" {
        return Ok(Value::Bool(false));
    }
    if s.starts_with('[') && s.ends_with(']') {
        let inner = &s[1..s.len() - 1];
        let mut arr = Vec::new();
        for item in split_top_level_commas(inner) {
            arr.push(parse_toml_value(item)?);
        }
        return Ok(Value::Array(arr));
    }
    if s.starts_with('{') && s.ends_with('}') {
        let inner = &s[1..s.len() - 1];
        let mut obj = Map::new();
        for item in split_top_level_commas(inner) {
            let (k_raw, v_raw) = split_key_value_outside_quotes(item)
                .ok_or_else(|| native_format!("Invalid TOML inline table entry: {item}", "TOML 内联表项格式无效: {item}"))?;
            let keys = parse_dotted_key(k_raw)?;
            let val = parse_toml_value(v_raw)?;
            insert_nested_key(&mut obj, &keys, val);
        }
        return Ok(Value::Object(obj));
    }
    let clean_num = s.replace('_', "");
    if let Ok(n) = clean_num.parse::<i64>() {
        return Ok(Value::Number(n.into()));
    }
    if let Ok(f) = clean_num.parse::<f64>() {
        if let Some(num) = serde_json::Number::from_f64(f) {
            return Ok(Value::Number(num));
        }
    }
    // Keep dates / unquoted scalars safely as strings rather than failing unrelated fields
    Ok(Value::String(s.to_owned()))
}

fn insert_nested_key(obj: &mut Map<String, Value>, keys: &[String], val: Value) {
    if keys.is_empty() {
        return;
    }
    if keys.len() == 1 {
        obj.insert(keys[0].clone(), val);
        return;
    }
    let entry = obj
        .entry(keys[0].clone())
        .or_insert_with(|| Value::Object(Map::new()));
    if !entry.is_object() {
        *entry = Value::Object(Map::new());
    }
    if let Some(child_map) = entry.as_object_mut() {
        insert_nested_key(child_map, &keys[1..], val);
    }
}

fn ensure_server_obj<'a>(
    servers: &'a mut Map<String, Value>,
    server_name: &str,
) -> &'a mut Map<String, Value> {
    let entry = servers
        .entry(server_name.to_owned())
        .or_insert_with(|| Value::Object(Map::new()));
    if !entry.is_object() {
        *entry = Value::Object(Map::new());
    }
    entry.as_object_mut().expect("server object")
}

fn merge_object_into(target: &mut Map<String, Value>, field: &str, incoming: &Map<String, Value>) {
    let sub = target
        .entry(field.to_owned())
        .or_insert_with(|| Value::Object(Map::new()));
    if !sub.is_object() {
        *sub = Value::Object(Map::new());
    }
    if let Some(map) = sub.as_object_mut() {
        for (k, v) in incoming {
            map.insert(k.clone(), v.clone());
        }
    }
}

pub(crate) fn parse_toml_mcp_servers(raw: &str) -> Result<Map<String, Value>, String> {
    let statements = split_toml_statements(raw)?;
    let mut servers = Map::new();
    let mut current = Section::TopLevel;

    for stmt in statements {
        if stmt.starts_with("[[") && stmt.ends_with("]]") {
            current = Section::Other;
            continue;
        }
        if stmt.starts_with('[') && stmt.ends_with(']') {
            let inner = &stmt[1..stmt.len() - 1];
            let keys = parse_dotted_key(inner)?;
            if keys.first().map(String::as_str) == Some("mcp_servers") {
                match keys.len() {
                    2 => current = Section::Server(keys[1].clone()),
                    3 if matches!(keys[2].as_str(), "env" | "http_headers" | "headers") => {
                        current = Section::ServerSub(keys[1].clone(), keys[2].clone());
                    }
                    _ => current = Section::Other,
                }
                if let Section::Server(ref name) | Section::ServerSub(ref name, _) = current {
                    ensure_server_obj(&mut servers, name);
                }
            } else {
                current = Section::Other;
            }
            continue;
        }

        let Some((k_raw, v_raw)) = split_key_value_outside_quotes(&stmt) else {
            continue;
        };

        match &current {
            Section::Other => continue,
            Section::TopLevel => {
                let Ok(keys) = parse_dotted_key(k_raw) else {
                    continue;
                };
                if keys.first().map(String::as_str) == Some("mcp_servers") && keys.len() >= 3 {
                    let val = parse_toml_value(v_raw)?;
                    let srv_obj = ensure_server_obj(&mut servers, &keys[1]);
                    insert_nested_key(srv_obj, &keys[2..], val);
                }
            }
            Section::Server(srv_name) => {
                let keys = parse_dotted_key(k_raw)?;
                let val = parse_toml_value(v_raw)?;
                let srv_obj = ensure_server_obj(&mut servers, srv_name);
                insert_nested_key(srv_obj, &keys, val);
            }
            Section::ServerSub(srv_name, sub_name) => {
                let keys = parse_dotted_key(k_raw)?;
                let val = parse_toml_value(v_raw)?;
                let srv_obj = ensure_server_obj(&mut servers, srv_name);
                let target_field = if sub_name == "http_headers" {
                    "headers"
                } else {
                    sub_name.as_str()
                };
                let mut temp = Map::new();
                insert_nested_key(&mut temp, &keys, val);
                merge_object_into(srv_obj, target_field, &temp);
            }
        }
    }

    // Normalize Codex-specific fields (`http_headers`, `enabled`) onto standard keys
    for (_name, srv_val) in servers.iter_mut() {
        let Some(obj) = srv_val.as_object_mut() else {
            continue;
        };
        if let Some(Value::Object(http_hdrs)) = obj.remove("http_headers") {
            merge_object_into(obj, "headers", &http_hdrs);
        }
        if obj.get("enabled").and_then(|v| v.as_bool()) == Some(false)
            && !obj.contains_key("disabled")
        {
            obj.insert("disabled".to_owned(), Value::Bool(true));
        }
    }

    Ok(servers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_codex_toml_windows_paths_multiline_args_and_subtables() {
        let sample = "\u{feff}# Codex config
model = \"gpt-5\"

[model_providers.custom]
name = \"Custom\"
base_url = \"https://example.com/v1\"

[mcp_servers.filesystem]
command = 'C:\\Tools\\mcp\\fs-mcp.exe'
args = [
  \"--root\",
  'C:\\Dev\\moonstone',
]
cwd = 'C:\\Dev\\moonstone'
env = { LOG_LEVEL = \"info\", WIN_PATH = 'C:\\temp\\a' }

[mcp_servers.filesystem.env]
API_TOKEN = \"tok_secret_123\"

[mcp_servers.\"remote.docs\"]
url = \"https://docs.example.com/mcp\"
enabled = false

[mcp_servers.\"remote.docs\".http_headers]
Authorization = \"Bearer abc_456\"
";

        let servers = parse_toml_mcp_servers(sample).expect("parse toml mcp");
        assert_eq!(servers.len(), 2);

        let fs = servers["filesystem"].as_object().unwrap();
        assert_eq!(fs["command"].as_str(), Some("C:\\Tools\\mcp\\fs-mcp.exe"));
        assert_eq!(fs["args"].as_array().unwrap().len(), 2);
        assert_eq!(fs["args"][1].as_str(), Some("C:\\Dev\\moonstone"));
        assert_eq!(fs["cwd"].as_str(), Some("C:\\Dev\\moonstone"));
        assert_eq!(fs["env"]["LOG_LEVEL"].as_str(), Some("info"));
        assert_eq!(fs["env"]["WIN_PATH"].as_str(), Some("C:\\temp\\a"));
        assert_eq!(fs["env"]["API_TOKEN"].as_str(), Some("tok_secret_123"));

        let remote = servers["remote.docs"].as_object().unwrap();
        assert_eq!(remote["url"].as_str(), Some("https://docs.example.com/mcp"));
        assert_eq!(remote["disabled"].as_bool(), Some(true));
        assert_eq!(
            remote["headers"]["Authorization"].as_str(),
            Some("Bearer abc_456")
        );
    }

    #[test]
    fn skips_unrelated_tables_and_handles_quoted_hashes() {
        let sample = r##"
[projects.'C:\Dev\demo']
trust_level = "trusted"

[[rules]]
pattern = "#not-a-comment"

[mcp_servers.echo]
command = "npx"
args = ["-y", "@acme/echo#v1"] # trailing comment
enabled = true
"##;
        let servers = parse_toml_mcp_servers(sample).expect("parse toml");
        assert_eq!(servers.len(), 1);
        let echo = servers["echo"].as_object().unwrap();
        assert_eq!(echo["command"].as_str(), Some("npx"));
        assert_eq!(echo["args"][1].as_str(), Some("@acme/echo#v1"));
        assert!(echo.get("disabled").is_none());
    }
}
