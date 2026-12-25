use super::{
    check_http_status, curl_command, curl_command_with_timeout, emit_chunk, emit_status, exchange,
    exchange_streaming_with_limits, http_code_error, merge_usage, normalize_base_url,
    normalized_to_api_usage, record_api_round_ledger, redact, valid_image_mime,
    AccumulatedToolCall, ApiChatResult, ApiProfile, RoundError, RoundOutcome, StreamLimits, Turn,
    STATUS_MARKER,
};
use crate::mcp_client::ActiveMcpHub;
use crate::usage_ledger::{self, NormalizedUsage};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::time::Instant;
use tauri::AppHandle;

const ANTHROPIC_VERSION: &str = "2023-06-01";
const MAX_TOOL_ROUNDS: usize = 6;

pub(super) fn messages_endpoint(base: &str) -> Result<String, String> {
    let mut url = normalize_base_url(base)?;
    let path = url.path().trim_end_matches('/');
    if !path.ends_with("/v1/messages") {
        if path.ends_with("/v1") {
            url.set_path(&format!("{path}/messages"));
        } else {
            url.set_path(&format!("{path}/v1/messages"));
        }
    }
    Ok(url.to_string())
}

pub(super) fn models_endpoint(base: &str) -> Result<String, String> {
    let mut url = normalize_base_url(base)?;
    let mut path = url.path().trim_end_matches('/');
    if let Some(prefix) = path.strip_suffix("/messages") {
        path = prefix.trim_end_matches('/');
    }
    if !path.ends_with("/models") {
        if path.ends_with("/v1") {
            url.set_path(&format!("{path}/models"));
        } else {
            url.set_path(&format!("{path}/v1/models"));
        }
    }
    Ok(url.to_string())
}

pub(super) fn list_models_http(
    base: &str,
    key: &str,
    key_env: &str,
    id: String,
) -> Result<Vec<String>, String> {
    let url = models_endpoint(base)?;
    let config = format!(
        "header = \"x-api-key: {key}\"\nheader = \"anthropic-version: {ANTHROPIC_VERSION}\"\n"
    );
    let cmd = curl_command(&url, key_env, false)?;
    let raw = exchange(
        cmd,
        id,
        config,
        native_text!("Could not start system curl", "无法启动系统 curl"),
        native_text!("Connection failed or timed out. Check the network and Anthropic endpoint.", "连接失败或超时，请检查网络与 Anthropic 接口地址"),
    )?;
    let body = check_http_status(&raw)?;
    let data: Value = serde_json::from_str(body).map_err(|_| native_text!("Invalid JSON in model list", "模型列表响应不是有效的 JSON"))?;
    let items = data["data"]
        .as_array()
        .ok_or(native_text!("Missing data array. Check the models endpoint.", "模型接口未返回 data 列表，请手动填写模型 ID"))?;
    let mut unique = BTreeSet::new();
    for item in items {
        if let Some(model_id) = item["id"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            unique.insert(model_id.to_owned());
        }
    }
    Ok(unique.into_iter().collect())
}

fn convert_tools(openai_tools: &[Value]) -> Vec<Value> {
    openai_tools
        .iter()
        .filter_map(|t| {
            let f = t.get("function")?;
            let name = f.get("name")?.as_str()?.trim();
            if name.is_empty() {
                return None;
            }
            Some(json!({
                "name": name,
                "description": f.get("description").and_then(|v| v.as_str()).unwrap_or(""),
                "input_schema": f.get("parameters").cloned().unwrap_or_else(|| json!({"type": "object"}))
            }))
        })
        .collect()
}

fn build_messages_and_system(turns: &[Turn]) -> Result<(Option<Vec<Value>>, Vec<Value>, bool), String> {
    if turns.is_empty() || turns.len() > 101 {
        return Err(native_text!("Invalid conversation format or length", "对话格式或长度无效").into());
    }
    let mut system_blocks: Option<Vec<Value>> = None;
    let mut merged: Vec<(String, Vec<Value>)> = Vec::new();
    let mut has_images = false;

    for (idx, turn) in turns.iter().enumerate() {
        match turn.role.as_str() {
            "system" => {
                if idx != 0 || !turn.images.is_empty() {
                    return Err(native_text!("Invalid system prompt position or format", "系统提示词位置或格式无效").into());
                }
                if !turn.content.trim().is_empty() {
                    system_blocks = Some(vec![json!({
                        "type": "text",
                        "text": turn.content,
                        "cache_control": { "type": "ephemeral" }
                    })]);
                }
            }
            "user" | "assistant" => {
                let mut blocks: Vec<Value> = Vec::new();
                if !turn.content.is_empty() {
                    blocks.push(json!({ "type": "text", "text": turn.content }));
                }
                if !turn.images.is_empty() {
                    if turn.role != "user" || turn.images.len() > 3 {
                        return Err(native_text!("Only user messages support images (up to 3)", "仅用户消息支持最多 3 张图片附件").into());
                    }
                    has_images = true;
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
                        blocks.push(json!({
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": mime,
                                "data": img.data_base64
                            }
                        }));
                    }
                }
                if blocks.is_empty() {
                    blocks.push(json!({ "type": "text", "text": "" }));
                }
                if let Some((last_role, last_blocks)) = merged.last_mut() {
                    if last_role == &turn.role {
                        last_blocks.extend(blocks);
                        continue;
                    }
                }
                merged.push((turn.role.clone(), blocks));
            }
            _ => return Err(native_text!("Invalid conversation format", "对话格式无效").into()),
        }
    }

    if merged.is_empty() {
        return Err(native_text!("Invalid conversation format", "对话格式无效").into());
    }

    // Apply ephemeral prompt-caching breakpoint to the prior user turn when multi-turn.
    if merged.len() >= 3 {
        let anchor_idx = merged.len() - 2;
        if let Some((_, blocks)) = merged.get_mut(anchor_idx) {
            if let Some(last_block) = blocks.last_mut() {
                if let Some(obj) = last_block.as_object_mut() {
                    obj.insert("cache_control".into(), json!({ "type": "ephemeral" }));
                }
            }
        }
    }

    let messages_json = merged
        .into_iter()
        .map(|(role, content)| json!({ "role": role, "content": content }))
        .collect();

    Ok((system_blocks, messages_json, has_images))
}

pub(super) fn resolve_anthropic_thinking_budget(profile: &ApiProfile) -> Result<Option<u32>, String> {
    let effort = super::sanitize_reasoning_effort(profile.reasoning_effort.as_deref())?;
    Ok(match effort {
        Some("none") => None,
        Some("low") => Some(2048),
        Some("medium") => Some(8192),
        Some("high") => Some(16384),
        Some("xhigh") => Some(32768),
        _ => profile
            .thinking_budget
            .filter(|&b| b >= 1024)
            .map(|b| b.clamp(1024, 32768)),
    })
}

fn execute_round(
    profile: &ApiProfile,
    system_blocks: Option<&[Value]>,
    working_messages: &[Value],
    has_images: bool,
    anthropic_tools: Option<&[Value]>,
    id: &str,
    url: &str,
    key: &str,
    app: Option<&AppHandle>,
) -> Result<RoundOutcome, RoundError> {
    let thinking_budget =
        resolve_anthropic_thinking_budget(profile).map_err(RoundError::simple)?;
    let max_tokens = thinking_budget.map(|b| b + 4096).unwrap_or(8192);

    let mut payload = json!({
        "model": profile.model,
        "max_tokens": max_tokens,
        "stream": true,
        "messages": working_messages
    });
    if let Some(sys) = system_blocks.filter(|s| !s.is_empty()) {
        payload["system"] = json!(sys);
    }
    if let Some(budget) = thinking_budget {
        payload["thinking"] = json!({
            "type": "enabled",
            "budget_tokens": budget
        });
    }
    if let Some(t) = anthropic_tools.filter(|arr| !arr.is_empty()) {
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

    let config = format!(
        "header = \"x-api-key: {key}\"\nheader = \"anthropic-version: {ANTHROPIC_VERSION}\"\ndata-binary = {}\n",
        json!(body)
    );
    let cmd = curl_command_with_timeout(url, &profile.key_env, true, profile.timeout_minutes)
        .map_err(RoundError::simple)?;

    let req_id_emit = id.to_owned();
    let key_clone = key.to_owned();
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
        native_text!("Connection failed or timed out. Check the network and Anthropic endpoint.", "连接失败或超时，请检查网络与 Anthropic 接口地址"),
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
            let ev_type = val["type"].as_str().unwrap_or("");
            match ev_type {
                "message_start" => {
                    if let Some(u) = val["message"].get("usage").filter(|u| u.is_object()) {
                        usage_acc = merge_usage(usage_acc.take(), usage_ledger::normalize_anthropic_usage(u));
                    }
                }
                "content_block_start" => {
                    let idx = val["index"].as_u64().unwrap_or(0);
                    let cb = &val["content_block"];
                    if cb["type"].as_str() == Some("tool_use") {
                        let entry = tool_calls_map.entry(idx).or_default();
                        if let Some(tc_id) = cb["id"].as_str() {
                            entry.id = tc_id.to_owned();
                        }
                        if let Some(name) = cb["name"].as_str() {
                            entry.name = name.to_owned();
                        }
                    }
                }
                "content_block_delta" => {
                    let idx = val["index"].as_u64().unwrap_or(0);
                    let delta = &val["delta"];
                    match delta["type"].as_str().unwrap_or("") {
                        "text_delta" => {
                            if let Some(text) = delta["text"].as_str() {
                                let clean = redact(text, &key_clone);
                                if !clean.is_empty() {
                                    content_acc.push_str(&clean);
                                    emit_chunk(app, &req_id_emit, Some(clean), None);
                                }
                            }
                        }
                        "thinking_delta" => {
                            if let Some(thinking) = delta["thinking"].as_str() {
                                let clean = redact(thinking, &key_clone);
                                if !clean.is_empty() {
                                    reasoning_acc.push_str(&clean);
                                    emit_chunk(app, &req_id_emit, None, Some(clean));
                                }
                            }
                        }
                        "input_json_delta" => {
                            if let Some(part) = delta["partial_json"].as_str() {
                                let entry = tool_calls_map.entry(idx).or_default();
                                entry.arguments.push_str(&redact(part, &key_clone));
                            }
                        }
                        _ => {}
                    }
                }
                "message_delta" => {
                    if let Some(u) = val.get("usage").filter(|u| u.is_object()) {
                        usage_acc = merge_usage(usage_acc.take(), usage_ledger::normalize_anthropic_usage(u));
                    }
                }
                "error" => {
                    stream_err = true;
                }
                _ => {}
            }
        },
    )
    .map(|o| o.stdout)
    .map_err(RoundError::simple)?;

    let raw_str = std::str::from_utf8(&raw).map_err(|_| RoundError::simple(native_text!("Invalid response encoding", "响应编码无效")))?;
    let (resp_body, code) = raw_str
        .rsplit_once(STATUS_MARKER)
        .ok_or_else(|| RoundError::simple(native_text!("Anthropic API returned no usable response", "Anthropic API 未返回有效响应")))?;
    let trimmed_code = code.trim();
    if let Err(err) = http_code_error(trimmed_code) {
        let is_400_422 = matches!(trimmed_code, "400" | "422");
        return Err(RoundError {
            message: err,
            retry_without_stream_options: false,
            retry_without_tools: anthropic_tools.is_some() && is_400_422,
            retry_without_reasoning_effort: false,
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
                    tc.id = format!("toolu_{pos}");
                }
                Some(tc)
            })
            .collect();
        if stream_err && content_acc.trim().is_empty() && tool_calls.is_empty() {
            return Err(RoundError::simple(native_text!("Anthropic stream error", "Anthropic 流式响应返回错误，请检查模型和额度")));
        }
        if content_acc.trim().is_empty() && tool_calls.is_empty() {
            return Err(RoundError::simple(native_text!("Anthropic returned no text", "Anthropic 接口未返回文字内容")));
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

    // Non-stream JSON fallback
    let data: Value =
        serde_json::from_str(resp_body).map_err(|_| RoundError::simple(native_text!("Invalid JSON response", "不是有效的 JSON 响应")))?;
    let mut text_out = String::new();
    let mut thinking_out = String::new();
    let mut tool_calls = Vec::new();
    if let Some(arr) = data["content"].as_array() {
        for (pos, block) in arr.iter().enumerate() {
            match block["type"].as_str().unwrap_or("") {
                "text" => {
                    if let Some(t) = block["text"].as_str() {
                        text_out.push_str(&redact(t, key));
                    }
                }
                "thinking" => {
                    if let Some(t) = block["thinking"].as_str() {
                        if !thinking_out.is_empty() {
                            thinking_out.push('\n');
                        }
                        thinking_out.push_str(&redact(t, key));
                    }
                }
                "tool_use" => {
                    let name = block["name"].as_str().unwrap_or("").trim().to_owned();
                    if name.is_empty() {
                        continue;
                    }
                    let tc_id = block["id"]
                        .as_str()
                        .filter(|s| !s.trim().is_empty())
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("toolu_{pos}"));
                    let arguments = if block["input"].is_null() {
                        "{}".to_owned()
                    } else {
                        redact(&block["input"].to_string(), key)
                    };
                    tool_calls.push(AccumulatedToolCall {
                        id: tc_id,
                        name,
                        arguments,
                    });
                }
                _ => {}
            }
        }
    }
    if text_out.trim().is_empty() && tool_calls.is_empty() {
        return Err(RoundError::simple(native_text!("Anthropic returned no text", "Anthropic 接口未返回文字内容")));
    }
    let usage = data
        .get("usage")
        .filter(|u| u.is_object())
        .and_then(usage_ledger::normalize_anthropic_usage);
    Ok(RoundOutcome {
        content: text_out,
        reasoning: if thinking_out.trim().is_empty() {
            None
        } else {
            Some(thinking_out)
        },
        usage,
        tool_calls,
    })
}

#[allow(clippy::too_many_arguments)]
pub(super) fn send_with_mcp(
    profile: ApiProfile,
    messages: Vec<Turn>,
    id: String,
    url: String,
    key: String,
    mut mcp_hub: Option<ActiveMcpHub>,
    data_dir: Option<&Path>,
    resolved_base_url: &str,
    app: Option<&AppHandle>,
) -> Result<ApiChatResult, String> {
    let started = Instant::now();
    let (system_blocks, mut working_messages, has_images) = build_messages_and_system(&messages)?;
    let mut total_reasoning = String::new();
    let mut total_usage: Option<NormalizedUsage> = None;
    let mut use_tools = mcp_hub.as_ref().is_some_and(|h| !h.is_empty());
    let anthropic_tools: Option<Vec<Value>> = mcp_hub
        .as_ref()
        .filter(|h| !h.is_empty())
        .map(|h| convert_tools(h.openai_tools()))
        .filter(|v| !v.is_empty());

    for round in 0..=MAX_TOOL_ROUNDS {
        let tools_slice = if use_tools && round < MAX_TOOL_ROUNDS {
            anthropic_tools.as_deref()
        } else {
            None
        };
        let outcome = match execute_round(
            &profile,
            system_blocks.as_deref(),
            &working_messages,
            has_images,
            tools_slice,
            &id,
            &url,
            &key,
            app,
        ) {
            Ok(out) => out,
            Err(err) if round == 0 && err.retry_without_tools => {
                use_tools = false;
                emit_status(app, &id, native_text!("This Anthropic model does not support tools. Switching to chat only…", "当前 Anthropic 模型不支持工具调用，已切换为纯对话模式…"));
                execute_round(
                    &profile,
                    system_blocks.as_deref(),
                    &working_messages,
                    has_images,
                    None,
                    &id,
                    &url,
                    &key,
                    app,
                )
                .map_err(|e| e.message)?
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
                return Err(native_text!("Anthropic returned no final text", "Anthropic 接口未返回最终文字回复").into());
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
        let mut assistant_blocks: Vec<Value> = Vec::new();
        if !outcome.content.is_empty() {
            assistant_blocks.push(json!({ "type": "text", "text": outcome.content }));
        }
        for tc in &outcome.tool_calls {
            let input_val: Value = serde_json::from_str(if tc.arguments.trim().is_empty() {
                "{}"
            } else {
                tc.arguments.as_str()
            })
            .unwrap_or_else(|_| json!({}));
            assistant_blocks.push(json!({
                "type": "tool_use",
                "id": tc.id,
                "name": tc.name,
                "input": input_val
            }));
        }
        working_messages.push(json!({
            "role": "assistant",
            "content": assistant_blocks
        }));

        let mut tool_results: Vec<Value> = Vec::new();
        for tc in &outcome.tool_calls {
            let label = hub
                .resolve_route(&tc.name)
                .map(|(s, t)| format!("{s}/{t}"))
                .unwrap_or_else(|| tc.name.clone());
            emit_status(app, &id, &native_format!("🔌 Calling MCP tool: {label}…", "🔌 正在调用 MCP 工具：{label}…"));
            let tool_output = redact(&hub.call_openai_tool(&tc.name, &tc.arguments), &key);
            tool_results.push(json!({
                "type": "tool_result",
                "tool_use_id": tc.id,
                "content": tool_output
            }));
        }
        working_messages.push(json!({
            "role": "user",
            "content": tool_results
        }));
        emit_status(app, &id, native_text!("Incorporating MCP results…", "正在整合 MCP 工具结果继续回复…"));
    }

    Err(native_text!("MCP tool round limit exceeded", "MCP 工具调用轮次超出限制").into())
}
