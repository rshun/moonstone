use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::time::{Duration, Instant};

pub const MAX_DOC_FILE_BYTES: u64 = 20 * 1024 * 1024; // 20 MB single-file hard limit
pub const MAX_INFLATED_BYTES: usize = 32 * 1024 * 1024; // 32 MB cumulative decompression guard
pub const MAX_PDF_PAGES: usize = 500;
pub const MAX_DOCX_SECTIONS: usize = 300;
pub const DEFAULT_PARSE_TIMEOUT_MS: u64 = 5_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DocExtractedPage {
    pub page_number: usize,
    pub text: String,
    pub char_count: usize,
    pub has_images: bool,
    pub is_empty: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DocExtractedSection {
    pub index: usize,
    pub title: String,
    pub level: usize,
    pub text: String,
    pub char_count: usize,
    pub start_char: usize,
    pub end_char: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedDocumentResult {
    pub status: String,
    pub doc_kind: String,
    pub file_name: String,
    pub file_size_bytes: u64,
    pub total_pages: Option<usize>,
    pub parsed_page_count: usize,
    pub catalog_truncated: bool,
    pub pages: Vec<DocExtractedPage>,
    pub empty_page_numbers: Vec<usize>,
    pub sections: Vec<DocExtractedSection>,
    pub full_text: String,
    pub total_chars: usize,
    pub parse_duration_ms: u64,
    pub error_detail: Option<String>,
}

#[derive(Debug)]
enum ParseError {
    Timeout,
    Encrypted(String),
    Corrupted(String),
}

struct ParseBudget {
    deadline: Instant,
    inflated_total: usize,
    max_inflated: usize,
}

impl ParseBudget {
    fn new(timeout_ms: u64, max_inflated: usize) -> Self {
        Self {
            deadline: Instant::now() + Duration::from_millis(timeout_ms),
            inflated_total: 0,
            max_inflated,
        }
    }

    #[inline]
    fn check_time(&self) -> Result<(), ParseError> {
        if Instant::now() > self.deadline {
            Err(ParseError::Timeout)
        } else {
            Ok(())
        }
    }

    #[inline]
    fn add_inflated(&mut self, delta: usize) -> Result<(), ParseError> {
        self.inflated_total = self.inflated_total.saturating_add(delta);
        if self.inflated_total > self.max_inflated {
            Err(ParseError::Corrupted(
                native_text!(
                    "Decompressed document stream exceeded 32 MB safety limit",
                    "文档解压后数据超出 32 MB 安全上限"
                )
                .to_string(),
            ))
        } else {
            Ok(())
        }
    }
}

fn empty_failure_result(
    status: &str,
    doc_kind: &str,
    file_name: String,
    file_size_bytes: u64,
    started: Instant,
    detail: Option<String>,
) -> ExtractedDocumentResult {
    ExtractedDocumentResult {
        status: status.to_string(),
        doc_kind: doc_kind.to_string(),
        file_name,
        file_size_bytes,
        total_pages: None,
        parsed_page_count: 0,
        catalog_truncated: false,
        pages: Vec::new(),
        empty_page_numbers: Vec::new(),
        sections: Vec::new(),
        full_text: String::new(),
        total_chars: 0,
        parse_duration_ms: started.elapsed().as_millis() as u64,
        error_detail: detail,
    }
}

pub fn detect_doc_kind_by_name(file_name: &str) -> &'static str {
    let lower = file_name.trim().to_ascii_lowercase();
    if lower.ends_with(".pdf") {
        "pdf"
    } else if lower.ends_with(".docx") {
        "docx"
    } else {
        "unknown"
    }
}

fn decode_base64_payload(input: &str) -> Result<Vec<u8>, String> {
    let trimmed = input.trim();
    let raw = if let Some(idx) = trimmed.find(";base64,") {
        &trimmed[idx + 8..]
    } else {
        trimmed
    };
    let mut out = Vec::with_capacity((raw.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in raw.bytes() {
        if b.is_ascii_whitespace() || b == b'=' {
            continue;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => {
                return Err(native_text!(
                    "Invalid Base64 character in document payload",
                    "文档载荷包含无效的 Base64 字符"
                )
                .to_string())
            }
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
            if out.len() as u64 > MAX_DOC_FILE_BYTES + 16 {
                break;
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn extract_local_document(file_path: String) -> Result<ExtractedDocumentResult, String> {
    tauri::async_runtime::spawn_blocking(move || extract_document_from_path_sync(Path::new(&file_path)))
        .await
        .map_err(|e| {
            native_format!(
                "Document extraction worker failed: {e}",
                "本地文档提取线程执行异常: {e}"
            )
        })?
}

#[tauri::command]
pub async fn extract_document_bytes(
    file_name: String,
    data_base64: String,
) -> Result<ExtractedDocumentResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let kind = detect_doc_kind_by_name(&file_name);
        if kind == "unknown" {
            return Ok(empty_failure_result(
                "unsupported_format",
                kind,
                file_name,
                0,
                started,
                Some(
                    native_text!(
                        "Only .pdf and .docx documents are supported",
                        "仅支持提取本地 .pdf 与 .docx 文档正文"
                    )
                    .to_string(),
                ),
            ));
        }
        let bytes = decode_base64_payload(&data_base64)?;
        Ok(extract_document_from_bytes_with_timeout(
            &file_name,
            &bytes,
            DEFAULT_PARSE_TIMEOUT_MS,
        ))
    })
    .await
    .map_err(|e| {
        native_format!(
            "Document extraction worker failed: {e}",
            "本地文档提取线程执行异常: {e}"
        )
    })?
}

pub fn extract_document_from_path_sync(path: &Path) -> Result<ExtractedDocumentResult, String> {
    let started = Instant::now();
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("document")
        .to_string();
    let doc_kind = detect_doc_kind_by_name(&file_name);
    if doc_kind == "unknown" {
        return Ok(empty_failure_result(
            "unsupported_format",
            doc_kind,
            file_name,
            0,
            started,
            Some(
                native_text!(
                    "Only .pdf and .docx documents are supported",
                    "仅支持提取本地 .pdf 与 .docx 文档正文"
                )
                .to_string(),
            ),
        ));
    }

    let meta = fs::metadata(path).map_err(|e| {
        native_format!(
            "Cannot read selected document: {e}",
            "无法读取所选文档文件: {e}"
        )
    })?;
    if !meta.is_file() {
        return Err(
            native_text!("Selected path is not a regular file", "所选路径不是普通文件").to_string(),
        );
    }
    let file_len = meta.len();
    if file_len > MAX_DOC_FILE_BYTES {
        return Ok(empty_failure_result(
            "file_too_large",
            doc_kind,
            file_name,
            file_len,
            started,
            Some(native_format!(
                "Document size ({:.2} MB) exceeds the 20 MB local extraction limit",
                "文档体积（{:.2} MB）超出单文件 20 MB 本地提取上限",
                file_len as f64 / (1024.0 * 1024.0)
            )),
        ));
    }

    let f = File::open(path).map_err(|e| {
        native_format!(
            "Cannot open selected document: {e}",
            "无法打开所选文档文件: {e}"
        )
    })?;
    let mut bytes = Vec::with_capacity(file_len as usize);
    f.take(MAX_DOC_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| {
            native_format!(
                "Failed while reading document bytes: {e}",
                "读取文档内容失败: {e}"
            )
        })?;
    Ok(extract_document_from_bytes_with_timeout(
        &file_name,
        &bytes,
        DEFAULT_PARSE_TIMEOUT_MS,
    ))
}

pub fn extract_document_from_bytes_with_timeout(
    file_name: &str,
    bytes: &[u8],
    timeout_ms: u64,
) -> ExtractedDocumentResult {
    let started = Instant::now();
    let clean_name = file_name.trim().to_string();
    let doc_kind = detect_doc_kind_by_name(&clean_name);
    let size_u64 = bytes.len() as u64;

    if doc_kind == "unknown" {
        return empty_failure_result(
            "unsupported_format",
            doc_kind,
            clean_name,
            size_u64,
            started,
            Some(
                native_text!(
                    "Only .pdf and .docx documents are supported",
                    "仅支持提取本地 .pdf 与 .docx 文档正文"
                )
                .to_string(),
            ),
        );
    }

    if size_u64 > MAX_DOC_FILE_BYTES {
        return empty_failure_result(
            "file_too_large",
            doc_kind,
            clean_name,
            size_u64,
            started,
            Some(native_format!(
                "Document size ({:.2} MB) exceeds the 20 MB local extraction limit",
                "文档体积（{:.2} MB）超出单文件 20 MB 本地提取上限",
                size_u64 as f64 / (1024.0 * 1024.0)
            )),
        );
    }

    if bytes.is_empty() {
        return empty_failure_result(
            "corrupted",
            doc_kind,
            clean_name,
            0,
            started,
            Some(native_text!("Document file is empty", "文档文件为空").to_string()),
        );
    }

    let mut budget = ParseBudget::new(timeout_ms, MAX_INFLATED_BYTES);
    let outcome = match doc_kind {
        "pdf" => extract_pdf_bytes(bytes, &clean_name, started, &mut budget),
        "docx" => extract_docx_bytes(bytes, &clean_name, started, &mut budget),
        _ => unreachable!(),
    };

    match outcome {
        Ok(res) => res,
        Err(ParseError::Timeout) => empty_failure_result(
            "parse_timeout",
            doc_kind,
            clean_name,
            size_u64,
            started,
            Some(
                native_text!(
                    "Local document extraction timed out after 5 seconds",
                    "本地文档解析超过 5 秒时限已中止"
                )
                .to_string(),
            ),
        ),
        Err(ParseError::Encrypted(msg)) => {
            empty_failure_result("encrypted", doc_kind, clean_name, size_u64, started, Some(msg))
        }
        Err(ParseError::Corrupted(msg)) => {
            empty_failure_result("corrupted", doc_kind, clean_name, size_u64, started, Some(msg))
        }
    }
}

// ============================================================================
// Pure-Rust RFC 1951 DEFLATE & RFC 1950 Zlib Decompressor (Deadline-Bounded)
// ============================================================================

const LENGTH_BASE: [u16; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
    131, 163, 195, 227, 258,
];
const LENGTH_EXTRA: [u8; 29] = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE: [u16; 30] = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA: [u8; 30] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
];
const CODE_LEN_ORDER: [usize; 19] = [
    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
];

struct BitReader<'a> {
    data: &'a [u8],
    byte_pos: usize,
    bit_buf: u32,
    bit_cnt: u8,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self {
            data,
            byte_pos: 0,
            bit_buf: 0,
            bit_cnt: 0,
        }
    }

    #[inline]
    fn read_bit(&mut self) -> Result<u32, ParseError> {
        if self.bit_cnt == 0 {
            if self.byte_pos >= self.data.len() {
                return Err(ParseError::Corrupted(
                    "Unexpected EOF in compressed stream".to_string(),
                ));
            }
            self.bit_buf = u32::from(self.data[self.byte_pos]);
            self.byte_pos += 1;
            self.bit_cnt = 8;
        }
        let bit = self.bit_buf & 1;
        self.bit_buf >>= 1;
        self.bit_cnt -= 1;
        Ok(bit)
    }

    #[inline]
    fn read_bits(&mut self, count: u8) -> Result<u32, ParseError> {
        let mut val = 0u32;
        for i in 0..count {
            val |= self.read_bit()? << i;
        }
        Ok(val)
    }

    fn align_to_byte(&mut self) {
        self.bit_buf = 0;
        self.bit_cnt = 0;
    }

    fn read_aligned_u16_le(&mut self) -> Result<u16, ParseError> {
        self.align_to_byte();
        if self.byte_pos + 2 > self.data.len() {
            return Err(ParseError::Corrupted(
                "Unexpected EOF reading stored block header".to_string(),
            ));
        }
        let lo = u16::from(self.data[self.byte_pos]);
        let hi = u16::from(self.data[self.byte_pos + 1]);
        self.byte_pos += 2;
        Ok(lo | (hi << 8))
    }

    fn read_aligned_slice(&mut self, len: usize) -> Result<&'a [u8], ParseError> {
        self.align_to_byte();
        if self.byte_pos + len > self.data.len() {
            return Err(ParseError::Corrupted(
                "Unexpected EOF reading stored DEFLATE bytes".to_string(),
            ));
        }
        let s = &self.data[self.byte_pos..self.byte_pos + len];
        self.byte_pos += len;
        Ok(s)
    }
}

struct HuffmanTable {
    counts: [u16; 16],
    symbols: Vec<u16>,
}

impl HuffmanTable {
    fn from_lengths(lengths: &[u8]) -> Result<Self, ParseError> {
        let mut counts = [0u16; 16];
        for &l in lengths {
            if l as usize > 15 {
                return Err(ParseError::Corrupted("Invalid Huffman code length".to_string()));
            }
            counts[l as usize] += 1;
        }
        if counts[0] as usize == lengths.len() {
            return Ok(Self {
                counts,
                symbols: Vec::new(),
            });
        }
        let mut left: i32 = 1;
        for len in 1..=15 {
            left <<= 1;
            left -= i32::from(counts[len]);
            if left < 0 {
                return Err(ParseError::Corrupted(
                    "Over-subscribed Huffman tree".to_string(),
                ));
            }
        }
        let mut offsets = [0usize; 16];
        for len in 1..15 {
            offsets[len + 1] = offsets[len] + usize::from(counts[len]);
        }
        let total_syms = offsets[15] + usize::from(counts[15]);
        let mut symbols = vec![0u16; total_syms];
        for (sym, &l) in lengths.iter().enumerate() {
            if l != 0 {
                let slot = offsets[l as usize];
                symbols[slot] = sym as u16;
                offsets[l as usize] += 1;
            }
        }
        Ok(Self { counts, symbols })
    }

    fn fixed_lit_len() -> Result<Self, ParseError> {
        let mut lengths = [0u8; 288];
        for l in &mut lengths[0..=143] {
            *l = 8;
        }
        for l in &mut lengths[144..=255] {
            *l = 9;
        }
        for l in &mut lengths[256..=279] {
            *l = 7;
        }
        for l in &mut lengths[280..=287] {
            *l = 8;
        }
        Self::from_lengths(&lengths)
    }

    fn fixed_dist() -> Result<Self, ParseError> {
        let lengths = [5u8; 32];
        Self::from_lengths(&lengths)
    }

    #[inline]
    fn decode(&self, reader: &mut BitReader<'_>) -> Result<u16, ParseError> {
        let mut code: i32 = 0;
        let mut first: i32 = 0;
        let mut index: usize = 0;
        for len in 1..=15 {
            code |= reader.read_bit()? as i32;
            let count = i32::from(self.counts[len]);
            if code - count < first {
                let pos = index + (code - first) as usize;
                return self
                    .symbols
                    .get(pos)
                    .copied()
                    .ok_or_else(|| ParseError::Corrupted("Huffman symbol out of range".into()));
            }
            index += count as usize;
            first = (first + count) << 1;
            code <<= 1;
        }
        Err(ParseError::Corrupted("Invalid Huffman code in stream".into()))
    }
}

fn inflate_raw(data: &[u8], budget: &mut ParseBudget) -> Result<Vec<u8>, ParseError> {
    let mut reader = BitReader::new(data);
    let mut out: Vec<u8> = Vec::new();
    let mut step_counter: usize = 0;

    loop {
        budget.check_time()?;
        let bfinal = reader.read_bit()?;
        let btype = reader.read_bits(2)?;

        match btype {
            0 => {
                let len = reader.read_aligned_u16_le()?;
                let nlen = reader.read_aligned_u16_le()?;
                if len ^ nlen != 0xFFFF {
                    return Err(ParseError::Corrupted(
                        "Stored DEFLATE block length complement mismatch".into(),
                    ));
                }
                budget.add_inflated(usize::from(len))?;
                let slice = reader.read_aligned_slice(usize::from(len))?;
                out.extend_from_slice(slice);
            }
            1 | 2 => {
                let (lit_len_table, dist_table) = if btype == 1 {
                    (HuffmanTable::fixed_lit_len()?, HuffmanTable::fixed_dist()?)
                } else {
                    let hlit = reader.read_bits(5)? as usize + 257;
                    let hdist = reader.read_bits(5)? as usize + 1;
                    let hclen = reader.read_bits(4)? as usize + 4;
                    if hlit > 286 || hdist > 30 {
                        return Err(ParseError::Corrupted(
                            "Dynamic Huffman count out of spec".into(),
                        ));
                    }
                    let mut code_len_lengths = [0u8; 19];
                    for i in 0..hclen {
                        code_len_lengths[CODE_LEN_ORDER[i]] = reader.read_bits(3)? as u8;
                    }
                    let code_len_table = HuffmanTable::from_lengths(&code_len_lengths)?;
                    let total_codes = hlit + hdist;
                    let mut lengths = vec![0u8; total_codes];
                    let mut idx = 0usize;
                    while idx < total_codes {
                        let sym = code_len_table.decode(&mut reader)?;
                        match sym {
                            0..=15 => {
                                lengths[idx] = sym as u8;
                                idx += 1;
                            }
                            16 => {
                                if idx == 0 {
                                    return Err(ParseError::Corrupted(
                                        "Repeat code 16 at start of dynamic table".into(),
                                    ));
                                }
                                let prev = lengths[idx - 1];
                                let repeat = reader.read_bits(2)? as usize + 3;
                                if idx + repeat > total_codes {
                                    return Err(ParseError::Corrupted(
                                        "Dynamic Huffman repeat overflow".into(),
                                    ));
                                }
                                for slot in &mut lengths[idx..idx + repeat] {
                                    *slot = prev;
                                }
                                idx += repeat;
                            }
                            17 => {
                                let repeat = reader.read_bits(3)? as usize + 3;
                                if idx + repeat > total_codes {
                                    return Err(ParseError::Corrupted(
                                        "Dynamic Huffman zero repeat overflow".into(),
                                    ));
                                }
                                idx += repeat;
                            }
                            18 => {
                                let repeat = reader.read_bits(7)? as usize + 11;
                                if idx + repeat > total_codes {
                                    return Err(ParseError::Corrupted(
                                        "Dynamic Huffman long zero repeat overflow".into(),
                                    ));
                                }
                                idx += repeat;
                            }
                            _ => {
                                return Err(ParseError::Corrupted(
                                    "Unknown code-length symbol".into(),
                                ))
                            }
                        }
                    }
                    if lengths.get(256).copied().unwrap_or(0) == 0 {
                        return Err(ParseError::Corrupted(
                            "Dynamic Huffman table missing EOB symbol 256".into(),
                        ));
                    }
                    (
                        HuffmanTable::from_lengths(&lengths[..hlit])?,
                        HuffmanTable::from_lengths(&lengths[hlit..])?,
                    )
                };

                loop {
                    step_counter = step_counter.wrapping_add(1);
                    if step_counter & 0xFFF == 0 {
                        budget.check_time()?;
                    }
                    let sym = lit_len_table.decode(&mut reader)?;
                    if sym < 256 {
                        budget.add_inflated(1)?;
                        out.push(sym as u8);
                    } else if sym == 256 {
                        break;
                    } else {
                        let len_idx = (sym - 257) as usize;
                        if len_idx >= LENGTH_BASE.len() {
                            return Err(ParseError::Corrupted("Invalid DEFLATE length code".into()));
                        }
                        let match_len = usize::from(LENGTH_BASE[len_idx])
                            + reader.read_bits(LENGTH_EXTRA[len_idx])? as usize;
                        let dist_sym = dist_table.decode(&mut reader)? as usize;
                        if dist_sym >= DIST_BASE.len() {
                            return Err(ParseError::Corrupted(
                                "Invalid DEFLATE distance code".into(),
                            ));
                        }
                        let dist = usize::from(DIST_BASE[dist_sym])
                            + reader.read_bits(DIST_EXTRA[dist_sym])? as usize;
                        if dist == 0 || dist > out.len() {
                            return Err(ParseError::Corrupted(
                                "DEFLATE back-reference distance out of bounds".into(),
                            ));
                        }
                        budget.add_inflated(match_len)?;
                        out.reserve(match_len);
                        for _ in 0..match_len {
                            let b = out[out.len() - dist];
                            out.push(b);
                        }
                    }
                }
            }
            _ => {
                return Err(ParseError::Corrupted(
                    "Reserved DEFLATE block type 3".into(),
                ))
            }
        }

        if bfinal == 1 {
            break;
        }
    }

    Ok(out)
}

fn inflate_zlib_or_raw(data: &[u8], budget: &mut ParseBudget) -> Result<Vec<u8>, ParseError> {
    let trimmed = trim_ascii_stream_margins(data);
    if trimmed.len() >= 2 {
        let cmf = trimmed[0];
        let flg = trimmed[1];
        let is_zlib_header = (cmf & 0x0F) == 8
            && (cmf >> 4) <= 7
            && ((u16::from(cmf) << 8 | u16::from(flg)) % 31 == 0);
        if is_zlib_header {
            let start = if (flg & 0x20) != 0 { 6 } else { 2 };
            if trimmed.len() > start {
                match inflate_raw(&trimmed[start..], budget) {
                    Ok(decoded) => return Ok(decoded),
                    Err(inner_err) => {
                        return inflate_raw(trimmed, budget).map_err(|_| inner_err);
                    }
                }
            }
        }
    }
    inflate_raw(trimmed, budget)
}

fn trim_ascii_stream_margins(mut data: &[u8]) -> &[u8] {
    while let Some(&b) = data.first() {
        if b == b'\r' || b == b'\n' {
            data = &data[1..];
        } else {
            break;
        }
    }
    while let Some(&b) = data.last() {
        if b == b'\r' || b == b'\n' || b == b' ' {
            data = &data[..data.len() - 1];
        } else {
            break;
        }
    }
    data
}

fn apply_png_predictor(data: &[u8], columns: usize, predictor: usize) -> Result<Vec<u8>, ParseError> {
    if predictor < 10 || columns == 0 {
        return Ok(data.to_vec());
    }
    let stride = columns + 1;
    if data.is_empty() {
        return Ok(Vec::new());
    }
    let row_count = data.len() / stride;
    let mut out = Vec::with_capacity(row_count * columns);
    let mut prev_row = vec![0u8; columns];

    for r in 0..row_count {
        let row_slice = &data[r * stride..(r + 1) * stride];
        let filter = row_slice[0];
        let mut cur_row = vec![0u8; columns];
        for i in 0..columns {
            let raw = row_slice[i + 1];
            let left = if i >= 1 { cur_row[i - 1] } else { 0 };
            let up = prev_row[i];
            let up_left = if i >= 1 { prev_row[i - 1] } else { 0 };
            cur_row[i] = match filter {
                0 => raw,
                1 => raw.wrapping_add(left),
                2 => raw.wrapping_add(up),
                3 => raw.wrapping_add(((u16::from(left) + u16::from(up)) / 2) as u8),
                4 => {
                    let p = i32::from(left) + i32::from(up) - i32::from(up_left);
                    let pa = (p - i32::from(left)).abs();
                    let pb = (p - i32::from(up)).abs();
                    let pc = (p - i32::from(up_left)).abs();
                    let pr = if pa <= pb && pa <= pc {
                        left
                    } else if pb <= pc {
                        up
                    } else {
                        up_left
                    };
                    raw.wrapping_add(pr)
                }
                _ => {
                    return Err(ParseError::Corrupted(
                        "Unsupported PNG predictor filter in PDF stream".into(),
                    ))
                }
            };
        }
        out.extend_from_slice(&cur_row);
        prev_row = cur_row;
    }
    Ok(out)
}

// ============================================================================
// Pure-Rust OOXML (.docx) ZIP + Chapter / Paragraph Text Extractor
// ============================================================================

const OLE2_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

#[derive(Debug, Clone)]
struct ZipEntryMeta {
    compression_method: u16,
    gp_flags: u16,
    compressed_size: usize,
    local_header_offset: usize,
}

fn read_u16_le(buf: &[u8], off: usize) -> Option<u16> {
    let b = buf.get(off..off + 2)?;
    Some(u16::from_le_bytes([b[0], b[1]]))
}

fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
    let b = buf.get(off..off + 4)?;
    Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn parse_zip_directory(bytes: &[u8]) -> Result<HashMap<String, ZipEntryMeta>, ParseError> {
    if bytes.len() >= 8 && bytes[..8] == OLE2_MAGIC {
        return Err(ParseError::Encrypted(
            native_text!(
                "This DOCX document is password-encrypted (Office EncryptedPackage) and cannot be extracted locally",
                "该 DOCX 文档受密码加密保护（Office EncryptedPackage），无法在本地提取正文"
            )
            .to_string(),
        ));
    }
    if bytes.len() < 22 || (!bytes.starts_with(b"PK\x03\x04") && !bytes.starts_with(b"PK\x05\x06")) {
        return Err(ParseError::Corrupted(
            native_text!(
                "Invalid or corrupted DOCX archive header",
                "无效或已损坏的 DOCX 压缩包文件头"
            )
            .to_string(),
        ));
    }

    let search_back = bytes.len().min(65_557);
    let min_off = bytes.len() - search_back;
    let mut eocd_off: Option<usize> = None;
    for pos in (min_off..=bytes.len() - 22).rev() {
        if &bytes[pos..pos + 4] == b"PK\x05\x06" {
            let comment_len = usize::from(read_u16_le(bytes, pos + 20).unwrap_or(0));
            if pos + 22 + comment_len <= bytes.len() {
                eocd_off = Some(pos);
                break;
            }
        }
    }
    let eocd = eocd_off.ok_or_else(|| {
        ParseError::Corrupted(
            native_text!(
                "Corrupted DOCX file: ZIP central directory missing",
                "DOCX 文件已损坏：未找到 ZIP 中央目录记录"
            )
            .to_string(),
        )
    })?;

    let entry_count = usize::from(read_u16_le(bytes, eocd + 10).unwrap_or(0));
    let cd_size = read_u32_le(bytes, eocd + 12).unwrap_or(0) as usize;
    let cd_offset = read_u32_le(bytes, eocd + 16).unwrap_or(0) as usize;
    if cd_offset.saturating_add(cd_size) > bytes.len() {
        return Err(ParseError::Corrupted(
            native_text!(
                "Corrupted DOCX file: truncated central directory",
                "DOCX 文件已损坏：中央目录偏移越界或文件被截断"
            )
            .to_string(),
        ));
    }

    let mut entries = HashMap::new();
    let mut cur = cd_offset;
    for _ in 0..entry_count {
        if cur + 46 > bytes.len() || &bytes[cur..cur + 4] != b"PK\x01\x02" {
            return Err(ParseError::Corrupted(
                native_text!(
                    "Corrupted DOCX central directory entry",
                    "DOCX 中央目录条目损坏"
                )
                .to_string(),
            ));
        }
        let gp_flags = read_u16_le(bytes, cur + 8).unwrap_or(0);
        if gp_flags & 0x0001 != 0 {
            return Err(ParseError::Encrypted(
                native_text!(
                    "This DOCX archive is encrypted and cannot be extracted locally",
                    "该 DOCX 压缩条目已加密，无法在本地提取正文"
                )
                .to_string(),
            ));
        }
        let compression_method = read_u16_le(bytes, cur + 10).unwrap_or(0);
        let compressed_size = read_u32_le(bytes, cur + 20).unwrap_or(0) as usize;
        let name_len = usize::from(read_u16_le(bytes, cur + 28).unwrap_or(0));
        let extra_len = usize::from(read_u16_le(bytes, cur + 30).unwrap_or(0));
        let comment_len = usize::from(read_u16_le(bytes, cur + 32).unwrap_or(0));
        let local_header_offset = read_u32_le(bytes, cur + 42).unwrap_or(0) as usize;

        let name_end = cur + 46 + name_len;
        if name_end > bytes.len() {
            return Err(ParseError::Corrupted("Truncated ZIP filename".into()));
        }
        let name = String::from_utf8_lossy(&bytes[cur + 46..name_end]).to_string();
        entries.insert(
            name,
            ZipEntryMeta {
                compression_method,
                gp_flags,
                compressed_size,
                local_header_offset,
            },
        );
        cur = name_end
            .saturating_add(extra_len)
            .saturating_add(comment_len);
    }

    Ok(entries)
}

fn read_zip_entry_bytes(
    archive: &[u8],
    meta: &ZipEntryMeta,
    budget: &mut ParseBudget,
) -> Result<Vec<u8>, ParseError> {
    budget.check_time()?;
    if meta.gp_flags & 0x0001 != 0 {
        return Err(ParseError::Encrypted(
            native_text!(
                "Encrypted DOCX entry cannot be read",
                "DOCX 加密条目无法读取"
            )
            .to_string(),
        ));
    }
    let off = meta.local_header_offset;
    if off + 30 > archive.len() || &archive[off..off + 4] != b"PK\x03\x04" {
        return Err(ParseError::Corrupted(
            native_text!(
                "Corrupted DOCX local file header",
                "DOCX 本地文件头损坏"
            )
            .to_string(),
        ));
    }
    let local_flags = read_u16_le(archive, off + 6).unwrap_or(0);
    if local_flags & 0x0001 != 0 {
        return Err(ParseError::Encrypted(
            native_text!(
                "Encrypted DOCX entry cannot be read",
                "DOCX 加密条目无法读取"
            )
            .to_string(),
        ));
    }
    let name_len = usize::from(read_u16_le(archive, off + 26).unwrap_or(0));
    let extra_len = usize::from(read_u16_le(archive, off + 28).unwrap_or(0));
    let data_start = off + 30 + name_len + extra_len;
    let data_end = data_start.saturating_add(meta.compressed_size);
    if data_end > archive.len() {
        return Err(ParseError::Corrupted(
            native_text!(
                "Corrupted DOCX entry payload bounds",
                "DOCX 内部数据流被截断"
            )
            .to_string(),
        ));
    }
    let slice = &archive[data_start..data_end];
    match meta.compression_method {
        0 => {
            budget.add_inflated(slice.len())?;
            Ok(slice.to_vec())
        }
        8 => inflate_raw(slice, budget),
        other => Err(ParseError::Corrupted(native_format!(
            "Unsupported ZIP compression method ({other}) in DOCX",
            "DOCX 使用了不支持的压缩算法 ({other})"
        ))),
    }
}

fn decode_xml_entities(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after_amp = &rest[amp + 1..];
        if let Some(semi) = after_amp.find(';') {
            let ent = &after_amp[..semi];
            let decoded_char = match ent {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ if ent.starts_with("#x") || ent.starts_with("#X") => {
                    u32::from_str_radix(&ent[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                }
                _ if ent.starts_with('#') => ent[1..].parse::<u32>().ok().and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded_char {
                out.push(ch);
            } else {
                out.push('&');
                out.push_str(ent);
                out.push(';');
            }
            rest = &after_amp[semi + 1..];
        } else {
            out.push('&');
            rest = after_amp;
        }
    }
    out.push_str(rest);
    out
}

fn extract_xml_attr(tag: &str, attr_local_name: &str) -> Option<String> {
    // Matches `w:val="..."` or `val="..."` or single-quoted equivalents
    let bytes = tag.as_bytes();
    let mut idx = 0usize;
    while idx < bytes.len() {
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        let start = idx;
        while idx < bytes.len()
            && !bytes[idx].is_ascii_whitespace()
            && bytes[idx] != b'='
            && bytes[idx] != b'>'
            && bytes[idx] != b'/'
        {
            idx += 1;
        }
        if idx == start {
            idx += 1;
            continue;
        }
        let raw_name = &tag[start..idx];
        let local = raw_name.rsplit(':').next().unwrap_or(raw_name);
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        if idx < bytes.len() && bytes[idx] == b'=' {
            idx += 1;
            while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
                idx += 1;
            }
            if idx < bytes.len() && (bytes[idx] == b'"' || bytes[idx] == b'\'') {
                let quote = bytes[idx];
                idx += 1;
                let val_start = idx;
                while idx < bytes.len() && bytes[idx] != quote {
                    idx += 1;
                }
                let val = &tag[val_start..idx];
                if idx < bytes.len() {
                    idx += 1;
                }
                if local == attr_local_name {
                    return Some(decode_xml_entities(val));
                }
            }
        }
    }
    None
}

fn infer_heading_level_from_name(style_name_or_id: &str) -> Option<usize> {
    let lower = style_name_or_id.trim().to_lowercase();
    let cjk_heading = "\u{6807}\u{9898}";
    for lvl in 1..=6 {
        if lower == format!("heading {lvl}")
            || lower == format!("heading{lvl}")
            || lower == format!("{cjk_heading} {lvl}")
            || lower == format!("{cjk_heading}{lvl}")
            || lower == format!("h{lvl}")
        {
            return Some(lvl);
        }
    }
    None
}

fn parse_docx_heading_styles(styles_xml: &str) -> HashMap<String, usize> {
    let mut map = HashMap::new();
    let mut cursor = styles_xml;
    while let Some(start) = cursor.find("<w:style") {
        let rest = &cursor[start..];
        let after_prefix = rest.as_bytes().get(8).copied().unwrap_or(b'>');
        if !after_prefix.is_ascii_whitespace() && after_prefix != b'>' {
            cursor = &rest[8..];
            continue;
        }
        let Some(end_rel) = rest.find("</w:style>") else {
            break;
        };
        let block = &rest[..end_rel];
        let open_end = block.find('>').unwrap_or(block.len());
        let open_tag = &block[..open_end];
        if let Some(style_id) = extract_xml_attr(open_tag, "styleId") {
            let mut level = infer_heading_level_from_name(&style_id);
            if level.is_none() {
                if let Some(name_pos) = block.find("<w:name") {
                    let sub = &block[name_pos..];
                    let tag_end = sub.find('>').unwrap_or(sub.len());
                    if let Some(val) = extract_xml_attr(&sub[..tag_end], "val") {
                        level = infer_heading_level_from_name(&val);
                    }
                }
            }
            if level.is_none() {
                if let Some(ol_pos) = block.find("<w:outlineLvl") {
                    let sub = &block[ol_pos..];
                    let tag_end = sub.find('>').unwrap_or(sub.len());
                    if let Some(val) = extract_xml_attr(&sub[..tag_end], "val") {
                        if let Ok(n) = val.parse::<usize>() {
                            if n < 6 {
                                level = Some(n + 1);
                            }
                        }
                    }
                }
            }
            if let Some(lvl) = level {
                map.insert(style_id, lvl);
            }
        }
        cursor = &rest[end_rel + 10..];
    }
    map
}

#[derive(Debug)]
struct DocxParagraph {
    heading_level: Option<usize>,
    text: String,
}

fn parse_docx_document_paragraphs(
    xml: &str,
    heading_styles: &HashMap<String, usize>,
    budget: &ParseBudget,
) -> Result<Vec<DocxParagraph>, ParseError> {
    if !xml.contains("<w:document") && !xml.contains("<w:body") && !xml.contains("<p") {
        return Err(ParseError::Corrupted(
            native_text!(
                "Invalid DOCX word/document.xml structure",
                "DOCX 内部 word/document.xml 结构损坏"
            )
            .to_string(),
        ));
    }

    let mut paragraphs: Vec<DocxParagraph> = Vec::new();
    let mut in_p = false;
    let mut in_ppr = false;
    let mut in_t = false;
    let mut in_del = false;
    let mut in_instr = false;
    let mut in_table_row = false;
    let mut cur_p_heading: Option<usize> = None;
    let mut cur_p_text = String::new();
    let mut cur_row_cells: Vec<String> = Vec::new();
    let mut in_tc = false;
    let mut cur_cell_paras: Vec<String> = Vec::new();

    let bytes = xml.as_bytes();
    let mut pos = 0usize;
    let mut tag_step = 0usize;

    while pos < bytes.len() {
        if tag_step & 0x3FF == 0 {
            budget.check_time()?;
        }
        tag_step = tag_step.wrapping_add(1);

        if let Some(rel_lt) = xml[pos..].find('<') {
            if in_t && !in_del && !in_instr && rel_lt > 0 {
                let text_chunk = &xml[pos..pos + rel_lt];
                cur_p_text.push_str(&decode_xml_entities(text_chunk));
            }
            let tag_start = pos + rel_lt;
            if xml[tag_start..].starts_with("<!--") {
                if let Some(end_c) = xml[tag_start + 4..].find("-->") {
                    pos = tag_start + 4 + end_c + 3;
                    continue;
                } else {
                    break;
                }
            }
            let Some(rel_gt) = xml[tag_start..].find('>') else {
                return Err(ParseError::Corrupted(
                    native_text!("Unclosed XML tag in DOCX", "DOCX XML 标签未闭合").to_string(),
                ));
            };
            let raw_tag = &xml[tag_start + 1..tag_start + rel_gt];
            pos = tag_start + rel_gt + 1;

            let trimmed_tag = raw_tag.trim();
            if trimmed_tag.is_empty() || trimmed_tag.starts_with('?') || trimmed_tag.starts_with('!') {
                continue;
            }
            let is_closing = trimmed_tag.starts_with('/');
            let is_self_closing = !is_closing && trimmed_tag.ends_with('/');
            let name_src = if is_closing {
                trimmed_tag[1..].trim()
            } else {
                trimmed_tag
            };
            let full_name = name_src
                .split(|c: char| c.is_ascii_whitespace() || c == '/')
                .next()
                .unwrap_or("");
            let local_name = full_name.rsplit(':').next().unwrap_or(full_name);

            match (local_name, is_closing, is_self_closing) {
                ("tr", false, false) => {
                    in_table_row = true;
                    cur_row_cells.clear();
                }
                ("tr", true, _) => {
                    if in_table_row {
                        let row_line = cur_row_cells
                            .iter()
                            .map(|c| c.trim())
                            .collect::<Vec<_>>()
                            .join(" | ");
                        if !row_line.replace('|', "").trim().is_empty() {
                            paragraphs.push(DocxParagraph {
                                heading_level: None,
                                text: row_line,
                            });
                        }
                    }
                    in_table_row = false;
                    cur_row_cells.clear();
                }
                ("tc", false, false) => {
                    in_tc = true;
                    cur_cell_paras.clear();
                }
                ("tc", true, _) => {
                    if in_tc {
                        cur_row_cells.push(cur_cell_paras.join(" "));
                    }
                    in_tc = false;
                    cur_cell_paras.clear();
                }
                ("p", false, false) => {
                    in_p = true;
                    cur_p_heading = None;
                    cur_p_text.clear();
                }
                ("p", true, _) => {
                    if in_p {
                        let cleaned = cur_p_text.trim().to_string();
                        if !cleaned.is_empty() {
                            if in_tc {
                                cur_cell_paras.push(cleaned);
                            } else {
                                paragraphs.push(DocxParagraph {
                                    heading_level: cur_p_heading,
                                    text: cleaned,
                                });
                            }
                        }
                    }
                    in_p = false;
                    in_ppr = false;
                    cur_p_heading = None;
                    cur_p_text.clear();
                }
                ("pPr", false, false) => {
                    if in_p {
                        in_ppr = true;
                    }
                }
                ("pPr", true, _) => {
                    in_ppr = false;
                }
                ("pStyle", false, _) if in_ppr => {
                    if let Some(style_val) = extract_xml_attr(trimmed_tag, "val") {
                        if let Some(&lvl) = heading_styles.get(&style_val) {
                            cur_p_heading = Some(lvl);
                        } else if let Some(lvl) = infer_heading_level_from_name(&style_val) {
                            cur_p_heading = Some(lvl);
                        }
                    }
                }
                ("outlineLvl", false, _) if in_ppr => {
                    if cur_p_heading.is_none() {
                        if let Some(val) = extract_xml_attr(trimmed_tag, "val") {
                            if let Ok(n) = val.parse::<usize>() {
                                if n < 6 {
                                    cur_p_heading = Some(n + 1);
                                }
                            }
                        }
                    }
                }
                ("t", false, false) => {
                    in_t = true;
                }
                ("t", true, _) => {
                    in_t = false;
                }
                ("delText" | "del", false, false) => {
                    in_del = true;
                }
                ("delText" | "del", true, _) => {
                    in_del = false;
                }
                ("instrText", false, false) => {
                    in_instr = true;
                }
                ("instrText", true, _) => {
                    in_instr = false;
                }
                ("tab", false, _) if in_p && !in_del => {
                    cur_p_text.push('\t');
                }
                ("br" | "cr", false, _) if in_p && !in_del => {
                    cur_p_text.push('\n');
                }
                _ => {}
            }
        } else {
            break;
        }
    }

    Ok(paragraphs)
}

fn extract_docx_bytes(
    bytes: &[u8],
    file_name: &str,
    started: Instant,
    budget: &mut ParseBudget,
) -> Result<ExtractedDocumentResult, ParseError> {
    let entries = parse_zip_directory(bytes)?;
    let doc_entry = entries.get("word/document.xml").ok_or_else(|| {
        ParseError::Corrupted(
            native_text!(
                "Invalid DOCX file: word/document.xml is missing",
                "无效的 DOCX 文件：缺少 word/document.xml 正文部分"
            )
            .to_string(),
        )
    })?;

    let heading_styles = if let Some(styles_meta) = entries.get("word/styles.xml") {
        if let Ok(styles_bytes) = read_zip_entry_bytes(bytes, styles_meta, budget) {
            let styles_str = String::from_utf8_lossy(&styles_bytes);
            parse_docx_heading_styles(&styles_str)
        } else {
            HashMap::new()
        }
    } else {
        HashMap::new()
    };

    let doc_xml_bytes = read_zip_entry_bytes(bytes, doc_entry, budget)?;
    let doc_xml = std::str::from_utf8(&doc_xml_bytes).map_err(|_| {
        ParseError::Corrupted(
            native_text!(
                "DOCX word/document.xml is not valid UTF-8",
                "DOCX word/document.xml 编码损坏（非有效 UTF-8）"
            )
            .to_string(),
        )
    })?;

    let paragraphs = parse_docx_document_paragraphs(doc_xml, &heading_styles, budget)?;
    if paragraphs.is_empty() || paragraphs.iter().all(|p| p.text.trim().is_empty()) {
        return Ok(empty_failure_result(
            "scanned_or_empty",
            "docx",
            file_name.to_string(),
            bytes.len() as u64,
            started,
            Some(
                native_text!(
                    "No extractable text found in DOCX (the document may contain only embedded images; OCR is not supported)",
                    "DOCX 中未提取到可识别正文（可能仅包含嵌入图片或扫描图，当前版本不支持 OCR）"
                )
                .to_string(),
            ),
        ));
    }

    // Group into Chapters / Sections (`章节`), never fabricating page counts (`total_pages: None`).
    let has_headings = paragraphs.iter().any(|p| p.heading_level.is_some());
    let mut raw_sections: Vec<(String, usize, Vec<String>)> = Vec::new();

    if has_headings {
        for p in paragraphs {
            if let Some(lvl) = p.heading_level {
                let title = p.text.lines().next().unwrap_or(&p.text).trim().to_string();
                raw_sections.push((title, lvl, vec![p.text]));
            } else if let Some(last) = raw_sections.last_mut() {
                last.2.push(p.text);
            } else {
                let lead_title = native_text!("Opening Section", "开篇内容").to_string();
                raw_sections.push((lead_title, 1, vec![p.text]));
            }
        }
    } else {
        // Chunk heading-less DOCX into ~3,000-char logical text blocks so users can pick either blocks or char ranges
        let mut cur_lines: Vec<String> = Vec::new();
        let mut cur_chars = 0usize;
        let mut block_idx = 1usize;
        for p in paragraphs {
            let p_chars = p.text.chars().count();
            if !cur_lines.is_empty() && cur_chars + p_chars > 3000 {
                let title = native_format!("Text Segment #{block_idx}", "正文段落组 #{block_idx}");
                raw_sections.push((title, 1, std::mem::take(&mut cur_lines)));
                cur_chars = 0;
                block_idx += 1;
            }
            cur_chars += p_chars;
            cur_lines.push(p.text);
        }
        if !cur_lines.is_empty() {
            let title = if block_idx == 1 {
                native_text!("Full Document Body", "文档正文").to_string()
            } else {
                native_format!("Text Segment #{block_idx}", "正文段落组 #{block_idx}")
            };
            raw_sections.push((title, 1, cur_lines));
        }
    }

    let catalog_truncated = raw_sections.len() > MAX_DOCX_SECTIONS;
    if catalog_truncated {
        raw_sections.truncate(MAX_DOCX_SECTIONS);
    }

    let mut sections = Vec::with_capacity(raw_sections.len());
    let mut full_text = String::new();
    let mut char_cursor = 0usize;

    for (idx, (title, level, paras)) in raw_sections.into_iter().enumerate() {
        let sec_text = paras.join("\n\n");
        let sec_chars = sec_text.chars().count();
        if !full_text.is_empty() {
            full_text.push_str("\n\n");
            char_cursor += 2;
        }
        let start_char = char_cursor + 1;
        let end_char = char_cursor + sec_chars;
        full_text.push_str(&sec_text);
        char_cursor = end_char;

        sections.push(DocExtractedSection {
            index: idx + 1,
            title,
            level,
            text: sec_text,
            char_count: sec_chars,
            start_char,
            end_char,
        });
    }

    Ok(ExtractedDocumentResult {
        status: "ok".to_string(),
        doc_kind: "docx".to_string(),
        file_name: file_name.to_string(),
        file_size_bytes: bytes.len() as u64,
        total_pages: None, // Never guess DOCX page counts (PRD §4.3)
        parsed_page_count: 0,
        catalog_truncated,
        pages: Vec::new(),
        empty_page_numbers: Vec::new(),
        sections,
        total_chars: char_cursor,
        full_text,
        parse_duration_ms: started.elapsed().as_millis() as u64,
        error_detail: None,
    })
}

// ============================================================================
// Pure-Rust PDF 1.0 - 2.0 Paginated Text Extractor (xref + XRefStm + ToUnicode)
// ============================================================================

#[allow(dead_code)]
#[derive(Debug, Clone)]
enum PdfObj {
    Null,
    Bool(bool),
    Int(i64),
    Real(f64),
    Name(String),
    Str(Vec<u8>),
    Array(Vec<PdfObj>),
    Dict(HashMap<String, PdfObj>),
    Stream {
        dict: HashMap<String, PdfObj>,
        data: Vec<u8>,
    },
    Ref(u32, u16),
}

impl PdfObj {
    fn as_dict(&self) -> Option<&HashMap<String, PdfObj>> {
        match self {
            PdfObj::Dict(d) => Some(d),
            PdfObj::Stream { dict, .. } => Some(dict),
            _ => None,
        }
    }

    fn as_name(&self) -> Option<&str> {
        match self {
            PdfObj::Name(s) => Some(s.as_str()),
            _ => None,
        }
    }

    fn as_i64(&self) -> Option<i64> {
        match self {
            PdfObj::Int(n) => Some(*n),
            PdfObj::Real(f) => Some(*f as i64),
            _ => None,
        }
    }

    fn as_f64(&self) -> Option<f64> {
        match self {
            PdfObj::Int(n) => Some(*n as f64),
            PdfObj::Real(f) => Some(*f),
            _ => None,
        }
    }

    fn as_array(&self) -> Option<&[PdfObj]> {
        match self {
            PdfObj::Array(a) => Some(a.as_slice()),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy)]
enum XrefLoc {
    Offset(usize),
    Compressed { obj_stm_num: u32, index: usize },
}

#[inline]
fn is_pdf_ws(b: u8) -> bool {
    matches!(b, 0 | 9 | 10 | 12 | 13 | 32)
}

#[inline]
fn is_pdf_delim(b: u8) -> bool {
    matches!(
        b,
        b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
    )
}

struct PdfLexer<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> PdfLexer<'a> {
    fn new(buf: &'a [u8], pos: usize) -> Self {
        Self { buf, pos }
    }

    fn skip_ws_and_comments(&mut self) {
        while self.pos < self.buf.len() {
            let b = self.buf[self.pos];
            if is_pdf_ws(b) {
                self.pos += 1;
            } else if b == b'%' {
                while self.pos < self.buf.len()
                    && self.buf[self.pos] != b'\n'
                    && self.buf[self.pos] != b'\r'
                {
                    self.pos += 1;
                }
            } else {
                break;
            }
        }
    }

    fn peek_byte(&mut self) -> Option<u8> {
        self.skip_ws_and_comments();
        self.buf.get(self.pos).copied()
    }

    fn read_word(&mut self) -> Option<&'a [u8]> {
        self.skip_ws_and_comments();
        if self.pos >= self.buf.len() {
            return None;
        }
        let start = self.pos;
        while self.pos < self.buf.len()
            && !is_pdf_ws(self.buf[self.pos])
            && !is_pdf_delim(self.buf[self.pos])
        {
            self.pos += 1;
        }
        if self.pos > start {
            Some(&self.buf[start..self.pos])
        } else {
            None
        }
    }

    fn parse_name(&mut self) -> Result<String, ParseError> {
        self.pos += 1; // skip '/'
        let mut out = Vec::new();
        while self.pos < self.buf.len() {
            let b = self.buf[self.pos];
            if is_pdf_ws(b) || is_pdf_delim(b) {
                break;
            }
            if b == b'#' && self.pos + 2 < self.buf.len() {
                if let (Some(h1), Some(h2)) = (
                    hex_nibble(self.buf[self.pos + 1]),
                    hex_nibble(self.buf[self.pos + 2]),
                ) {
                    out.push((h1 << 4) | h2);
                    self.pos += 3;
                    continue;
                }
            }
            out.push(b);
            self.pos += 1;
        }
        Ok(String::from_utf8_lossy(&out).into_owned())
    }

    fn parse_literal_string(&mut self) -> Result<Vec<u8>, ParseError> {
        self.pos += 1; // skip '('
        let mut out = Vec::new();
        let mut depth = 1i32;
        while self.pos < self.buf.len() {
            let b = self.buf[self.pos];
            self.pos += 1;
            match b {
                b'(' => {
                    depth += 1;
                    out.push(b'(');
                }
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        return Ok(out);
                    }
                    out.push(b')');
                }
                b'\\' => {
                    if self.pos >= self.buf.len() {
                        break;
                    }
                    let esc = self.buf[self.pos];
                    self.pos += 1;
                    match esc {
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'(' => out.push(b'('),
                        b')' => out.push(b')'),
                        b'\\' => out.push(b'\\'),
                        b'\r' => {
                            if self.buf.get(self.pos) == Some(&b'\n') {
                                self.pos += 1;
                            }
                        }
                        b'\n' => {}
                        b'0'..=b'7' => {
                            let mut oct = u16::from(esc - b'0');
                            for _ in 0..2 {
                                if let Some(&nb) = self.buf.get(self.pos) {
                                    if (b'0'..=b'7').contains(&nb) {
                                        oct = (oct << 3) | u16::from(nb - b'0');
                                        self.pos += 1;
                                    } else {
                                        break;
                                    }
                                }
                            }
                            out.push((oct & 0xFF) as u8);
                        }
                        other => out.push(other),
                    }
                }
                other => out.push(other),
            }
        }
        Ok(out)
    }

    fn parse_hex_string(&mut self) -> Result<Vec<u8>, ParseError> {
        self.pos += 1; // skip '<'
        let mut nibbles = Vec::new();
        while self.pos < self.buf.len() {
            let b = self.buf[self.pos];
            self.pos += 1;
            if b == b'>' {
                break;
            }
            if is_pdf_ws(b) {
                continue;
            }
            if let Some(n) = hex_nibble(b) {
                nibbles.push(n);
            }
        }
        if nibbles.len() % 2 == 1 {
            nibbles.push(0);
        }
        let mut out = Vec::with_capacity(nibbles.len() / 2);
        for pair in nibbles.chunks_exact(2) {
            out.push((pair[0] << 4) | pair[1]);
        }
        Ok(out)
    }

    fn parse_object(
        &mut self,
        depth: usize,
        allow_stream: bool,
        length_lookup: Option<&dyn Fn(u32, u16) -> Option<usize>>,
    ) -> Result<Option<PdfObj>, ParseError> {
        if depth > 48 {
            return Err(ParseError::Corrupted("PDF object nesting too deep".into()));
        }
        let Some(b) = self.peek_byte() else {
            return Ok(None);
        };
        match b {
            b'/' => Ok(Some(PdfObj::Name(self.parse_name()?))),
            b'(' => Ok(Some(PdfObj::Str(self.parse_literal_string()?))),
            b'<' => {
                if self.buf.get(self.pos + 1) == Some(&b'<') {
                    self.pos += 2;
                    let mut dict = HashMap::new();
                    loop {
                        let Some(nb) = self.peek_byte() else {
                            break;
                        };
                        if nb == b'>' && self.buf.get(self.pos + 1) == Some(&b'>') {
                            self.pos += 2;
                            break;
                        }
                        if nb != b'/' {
                            // Recover gracefully from minor malformed token inside dict
                            self.pos += 1;
                            continue;
                        }
                        let key = self.parse_name()?;
                        if let Some(val) = self.parse_object(depth + 1, false, length_lookup)? {
                            dict.insert(key, val);
                        } else {
                            break;
                        }
                    }

                    if allow_stream {
                        let saved = self.pos;
                        self.skip_ws_and_comments();
                        if self.buf.get(self.pos..self.pos + 6) == Some(b"stream") {
                            self.pos += 6;
                            if self.buf.get(self.pos) == Some(&b'\r') {
                                self.pos += 1;
                            }
                            if self.buf.get(self.pos) == Some(&b'\n') {
                                self.pos += 1;
                            }
                            let stream_start = self.pos;
                            let explicit_len = match dict.get("Length") {
                                Some(PdfObj::Int(n)) if *n >= 0 => Some(*n as usize),
                                Some(PdfObj::Ref(onum, ogen)) => {
                                    length_lookup.and_then(|f| f(*onum, *ogen))
                                }
                                _ => None,
                            };
                            let stream_data = if let Some(l) = explicit_len.filter(|&l| {
                                stream_start.saturating_add(l) <= self.buf.len()
                                    && has_endstream_near(self.buf, stream_start + l)
                            }) {
                                self.pos = stream_start + l;
                                skip_past_endstream(self.buf, &mut self.pos);
                                self.buf[stream_start..stream_start + l].to_vec()
                            } else if let Some(rel_end) =
                                find_subslice(&self.buf[stream_start..], b"endstream")
                            {
                                let mut actual_end = stream_start + rel_end;
                                if actual_end > stream_start && self.buf[actual_end - 1] == b'\n' {
                                    actual_end -= 1;
                                    if actual_end > stream_start && self.buf[actual_end - 1] == b'\r' {
                                        actual_end -= 1;
                                    }
                                } else if actual_end > stream_start
                                    && self.buf[actual_end - 1] == b'\r'
                                {
                                    actual_end -= 1;
                                }
                                self.pos = stream_start + rel_end + 9;
                                self.buf[stream_start..actual_end].to_vec()
                            } else {
                                return Err(ParseError::Corrupted(
                                    "Unclosed PDF stream (missing endstream)".into(),
                                ));
                            };
                            return Ok(Some(PdfObj::Stream {
                                dict,
                                data: stream_data,
                            }));
                        } else {
                            self.pos = saved;
                        }
                    }
                    Ok(Some(PdfObj::Dict(dict)))
                } else {
                    Ok(Some(PdfObj::Str(self.parse_hex_string()?)))
                }
            }
            b'[' => {
                self.pos += 1;
                let mut arr = Vec::new();
                loop {
                    let Some(nb) = self.peek_byte() else {
                        break;
                    };
                    if nb == b']' {
                        self.pos += 1;
                        break;
                    }
                    if let Some(item) = self.parse_object(depth + 1, false, length_lookup)? {
                        arr.push(item);
                    } else {
                        break;
                    }
                }
                Ok(Some(PdfObj::Array(arr)))
            }
            b')' | b'>' | b']' => {
                self.pos += 1;
                Ok(None)
            }
            _ => {
                let Some(word) = self.read_word() else {
                    return Ok(None);
                };
                match word {
                    b"true" => Ok(Some(PdfObj::Bool(true))),
                    b"false" => Ok(Some(PdfObj::Bool(false))),
                    b"null" => Ok(Some(PdfObj::Null)),
                    _ => {
                        let s = std::str::from_utf8(word).unwrap_or("");
                        if let Ok(int_val) = s.parse::<i64>() {
                            // Check if this is `obj_num gen_num R`
                            if int_val >= 0 {
                                let saved = self.pos;
                                if let Some(w2) = self.read_word() {
                                    if let Ok(gen_val) =
                                        std::str::from_utf8(w2).unwrap_or("").parse::<u16>()
                                    {
                                        if let Some(b"R") = self.read_word() {
                                            return Ok(Some(PdfObj::Ref(int_val as u32, gen_val)));
                                        }
                                    }
                                }
                                self.pos = saved;
                            }
                            Ok(Some(PdfObj::Int(int_val)))
                        } else if let Ok(real_val) = s.parse::<f64>() {
                            Ok(Some(PdfObj::Real(real_val)))
                        } else {
                            Ok(Some(PdfObj::Name(s.to_string())))
                        }
                    }
                }
            }
        }
    }
}

#[inline]
fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn rfind_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).rposition(|w| w == needle)
}

fn has_endstream_near(buf: &[u8], pos: usize) -> bool {
    let end = (pos + 24).min(buf.len());
    if pos >= end {
        return false;
    }
    find_subslice(&buf[pos..end], b"endstream").is_some()
}

fn skip_past_endstream(buf: &[u8], pos: &mut usize) {
    let end = (*pos + 32).min(buf.len());
    if let Some(rel) = find_subslice(&buf[*pos..end], b"endstream") {
        *pos += rel + 9;
    }
}

struct PdfDoc<'a> {
    bytes: &'a [u8],
    xref: HashMap<u32, XrefLoc>,
    cache: HashMap<u32, PdfObj>,
    obj_stm_cache: HashMap<u32, HashMap<u32, PdfObj>>,
    trailer: HashMap<String, PdfObj>,
}

impl<'a> PdfDoc<'a> {
    fn open(bytes: &'a [u8], budget: &mut ParseBudget) -> Result<Self, ParseError> {
        let header_probe = &bytes[..bytes.len().min(1024)];
        if find_subslice(header_probe, b"%PDF-").is_none() {
            return Err(ParseError::Corrupted(
                native_text!(
                    "Invalid PDF file: missing %PDF- header",
                    "无效或已损坏的 PDF 文件：缺少 %PDF- 文件头"
                )
                .to_string(),
            ));
        }

        let mut doc = Self {
            bytes,
            xref: HashMap::new(),
            cache: HashMap::new(),
            obj_stm_cache: HashMap::new(),
            trailer: HashMap::new(),
        };

        let tail_start = bytes.len().saturating_sub(4096);
        let mut parsed_any_xref = false;
        if let Some(rel_sx) = rfind_subslice(&bytes[tail_start..], b"startxref") {
            let mut lex = PdfLexer::new(bytes, tail_start + rel_sx + 9);
            if let Some(w) = lex.read_word() {
                if let Ok(first_xref_off) = std::str::from_utf8(w).unwrap_or("").parse::<usize>() {
                    if first_xref_off < bytes.len() {
                        let mut visited = HashSet::new();
                        let _ = doc.load_xref_chain(first_xref_off, &mut visited, budget)?;
                        parsed_any_xref = !doc.xref.is_empty();
                    }
                }
            }
        }

        // Fallback linear object index scan when startxref offset is misaligned
        if !parsed_any_xref || !doc.trailer.contains_key("Root") {
            doc.scan_linear_objects_and_trailer(budget)?;
        }

        if doc.trailer.contains_key("Encrypt") {
            return Err(ParseError::Encrypted(
                native_text!(
                    "This PDF is encrypted or password-protected and cannot be extracted locally",
                    "该 PDF 受密码或权限加密保护，无法在本地提取正文"
                )
                .to_string(),
            ));
        }

        Ok(doc)
    }

    fn load_xref_chain(
        &mut self,
        offset: usize,
        visited: &mut HashSet<usize>,
        budget: &mut ParseBudget,
    ) -> Result<(), ParseError> {
        if !visited.insert(offset) || offset >= self.bytes.len() {
            return Ok(());
        }
        budget.check_time()?;

        let mut lex = PdfLexer::new(self.bytes, offset);
        lex.skip_ws_and_comments();
        if self.bytes.get(lex.pos..lex.pos + 4) == Some(b"xref") {
            lex.pos += 4;
            loop {
                lex.skip_ws_and_comments();
                if self.bytes.get(lex.pos..lex.pos + 7) == Some(b"trailer") {
                    lex.pos += 7;
                    break;
                }
                let Some(w1) = lex.read_word() else {
                    break;
                };
                let Some(w2) = lex.read_word() else {
                    break;
                };
                let Ok(first_obj) = std::str::from_utf8(w1).unwrap_or("").parse::<u32>() else {
                    break;
                };
                let Ok(count) = std::str::from_utf8(w2).unwrap_or("").parse::<u32>() else {
                    break;
                };
                for i in 0..count {
                    let Some(off_w) = lex.read_word() else { break };
                    let Some(_gen_w) = lex.read_word() else { break };
                    let Some(flag_w) = lex.read_word() else { break };
                    if flag_w == b"n" {
                        if let Ok(obj_off) = std::str::from_utf8(off_w).unwrap_or("").parse::<usize>()
                        {
                            if obj_off > 0 && obj_off < self.bytes.len() {
                                self.xref
                                    .entry(first_obj + i)
                                    .or_insert(XrefLoc::Offset(obj_off));
                            }
                        }
                    }
                }
            }

            if let Some(PdfObj::Dict(tr_dict)) = lex.parse_object(0, false, None)? {
                let prev_off = tr_dict
                    .get("Prev")
                    .and_then(PdfObj::as_i64)
                    .filter(|&n| n > 0)
                    .map(|n| n as usize);
                let xref_stm_off = tr_dict
                    .get("XRefStm")
                    .and_then(PdfObj::as_i64)
                    .filter(|&n| n > 0)
                    .map(|n| n as usize);
                for (k, v) in tr_dict {
                    self.trailer.entry(k).or_insert(v);
                }
                if let Some(stm_off) = xref_stm_off {
                    self.load_xref_chain(stm_off, visited, budget)?;
                }
                if let Some(p_off) = prev_off {
                    self.load_xref_chain(p_off, visited, budget)?;
                }
            }
        } else {
            // PDF 1.5+ Cross-Reference Stream (`N G obj << /Type /XRef ... >> stream`)
            if let Ok(Some(PdfObj::Stream { dict, data })) =
                self.parse_indirect_object_at(offset, false)
            {
                let prev_off = dict
                    .get("Prev")
                    .and_then(PdfObj::as_i64)
                    .filter(|&n| n > 0)
                    .map(|n| n as usize);
                let decoded = decode_pdf_stream_bytes(&dict, &data, budget)?;
                if let Some(w_arr) = dict.get("W").and_then(PdfObj::as_array) {
                    if w_arr.len() == 3 {
                        let w0 = w_arr[0].as_i64().unwrap_or(0).max(0) as usize;
                        let w1 = w_arr[1].as_i64().unwrap_or(0).max(0) as usize;
                        let w2 = w_arr[2].as_i64().unwrap_or(0).max(0) as usize;
                        let entry_width = w0 + w1 + w2;
                        if entry_width > 0 {
                            let size = dict.get("Size").and_then(PdfObj::as_i64).unwrap_or(0).max(0)
                                as u32;
                            let mut subsections: Vec<(u32, u32)> = Vec::new();
                            if let Some(idx_arr) = dict.get("Index").and_then(PdfObj::as_array) {
                                for pair in idx_arr.chunks_exact(2) {
                                    let first = pair[0].as_i64().unwrap_or(0).max(0) as u32;
                                    let cnt = pair[1].as_i64().unwrap_or(0).max(0) as u32;
                                    subsections.push((first, cnt));
                                }
                            } else {
                                subsections.push((0, size));
                            }

                            let mut cursor = 0usize;
                            for (first_obj, cnt) in subsections {
                                for i in 0..cnt {
                                    if cursor + entry_width > decoded.len() {
                                        break;
                                    }
                                    let f_type = if w0 == 0 {
                                        1
                                    } else {
                                        read_be_uint(&decoded[cursor..cursor + w0])
                                    };
                                    let f2 =
                                        read_be_uint(&decoded[cursor + w0..cursor + w0 + w1]);
                                    let f3 = read_be_uint(
                                        &decoded[cursor + w0 + w1..cursor + entry_width],
                                    );
                                    cursor += entry_width;

                                    let obj_id = first_obj + i;
                                    match f_type {
                                        1 if f2 > 0 && (f2 as usize) < self.bytes.len() => {
                                            self.xref
                                                .entry(obj_id)
                                                .or_insert(XrefLoc::Offset(f2 as usize));
                                        }
                                        2 if f2 > 0 => {
                                            self.xref.entry(obj_id).or_insert(XrefLoc::Compressed {
                                                obj_stm_num: f2 as u32,
                                                index: f3 as usize,
                                            });
                                        }
                                        _ => {}
                                    }
                                }
                            }
                        }
                    }
                }
                for (k, v) in dict {
                    self.trailer.entry(k).or_insert(v);
                }
                if let Some(p_off) = prev_off {
                    self.load_xref_chain(p_off, visited, budget)?;
                }
            }
        }
        Ok(())
    }

    fn scan_linear_objects_and_trailer(&mut self, budget: &mut ParseBudget) -> Result<(), ParseError> {
        let mut i = 0usize;
        let len = self.bytes.len();
        while i + 6 < len {
            if i & 0x3FFF == 0 {
                budget.check_time()?;
            }
            if self.bytes[i].is_ascii_digit() && (i == 0 || is_pdf_ws(self.bytes[i - 1])) {
                let start = i;
                let mut lex = PdfLexer::new(self.bytes, start);
                if let (Some(w1), Some(w2), Some(w3)) =
                    (lex.read_word(), lex.read_word(), lex.read_word())
                {
                    if w3 == b"obj" {
                        if let (Ok(obj_num), Ok(_gen)) = (
                            std::str::from_utf8(w1).unwrap_or("").parse::<u32>(),
                            std::str::from_utf8(w2).unwrap_or("").parse::<u16>(),
                        ) {
                            self.xref.entry(obj_num).or_insert(XrefLoc::Offset(start));
                            i = lex.pos;
                            continue;
                        }
                    }
                }
            }
            if self.bytes.get(i..i + 7) == Some(b"trailer")
                && (i == 0 || is_pdf_ws(self.bytes[i - 1]))
            {
                let mut lex = PdfLexer::new(self.bytes, i + 7);
                if let Ok(Some(PdfObj::Dict(tr))) = lex.parse_object(0, false, None) {
                    for (k, v) in tr {
                        self.trailer.insert(k, v);
                    }
                }
            }
            i += 1;
        }

        if !self.trailer.contains_key("Root") {
            // Find any object with `/Type /Catalog` or `/Encrypt`
            let keys: Vec<u32> = self.xref.keys().copied().collect();
            for obj_id in keys {
                if let Ok(Some(obj)) = self.get_object(obj_id, budget, 0) {
                    if let Some(d) = obj.as_dict() {
                        if d.get("Type").and_then(PdfObj::as_name) == Some("Catalog") {
                            self.trailer.insert("Root".into(), PdfObj::Ref(obj_id, 0));
                        }
                        if d.get("Type").and_then(PdfObj::as_name) == Some("XRef") {
                            for (k, v) in d {
                                if k == "Root" || k == "Encrypt" {
                                    self.trailer.entry(k.clone()).or_insert_with(|| v.clone());
                                }
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn parse_indirect_object_at(
        &self,
        offset: usize,
        resolve_indirect_len: bool,
    ) -> Result<Option<PdfObj>, ParseError> {
        let mut lex = PdfLexer::new(self.bytes, offset);
        let Some(_w1) = lex.read_word() else {
            return Ok(None);
        };
        let Some(_w2) = lex.read_word() else {
            return Ok(None);
        };
        let Some(w3) = lex.read_word() else {
            return Ok(None);
        };
        if w3 != b"obj" {
            return Ok(None);
        }

        let lookup = |num: u32, _gen: u16| -> Option<usize> {
            if !resolve_indirect_len {
                return None;
            }
            if let Some(XrefLoc::Offset(off)) = self.xref.get(&num) {
                let mut l2 = PdfLexer::new(self.bytes, *off);
                let _ = l2.read_word()?;
                let _ = l2.read_word()?;
                if l2.read_word()? != b"obj" {
                    return None;
                }
                if let Ok(Some(PdfObj::Int(n))) = l2.parse_object(0, false, None) {
                    if n >= 0 {
                        return Some(n as usize);
                    }
                }
            }
            None
        };
        lex.parse_object(0, true, Some(&lookup))
    }

    fn get_object(
        &mut self,
        obj_num: u32,
        budget: &mut ParseBudget,
        depth: usize,
    ) -> Result<Option<PdfObj>, ParseError> {
        if depth > 24 {
            return Ok(None);
        }
        budget.check_time()?;
        if let Some(cached) = self.cache.get(&obj_num) {
            return Ok(Some(cached.clone()));
        }
        let Some(&loc) = self.xref.get(&obj_num) else {
            return Ok(None);
        };
        match loc {
            XrefLoc::Offset(off) => {
                let parsed = self.parse_indirect_object_at(off, true)?;
                if let Some(ref o) = parsed {
                    self.cache.insert(obj_num, o.clone());
                }
                Ok(parsed)
            }
            XrefLoc::Compressed { obj_stm_num, index } => {
                if !self.obj_stm_cache.contains_key(&obj_stm_num) {
                    let mut sub_map = HashMap::new();
                    if let Some(PdfObj::Stream { dict, data }) =
                        self.get_object(obj_stm_num, budget, depth + 1)?
                    {
                        let n_objs = dict.get("N").and_then(PdfObj::as_i64).unwrap_or(0).max(0)
                            as usize;
                        let first_off =
                            dict.get("First").and_then(PdfObj::as_i64).unwrap_or(0).max(0) as usize;
                        let decoded = decode_pdf_stream_bytes(&dict, &data, budget)?;
                        let mut hlex = PdfLexer::new(&decoded, 0);
                        let mut pairs: Vec<(u32, usize)> = Vec::with_capacity(n_objs);
                        for _ in 0..n_objs {
                            let Some(w_id) = hlex.read_word() else { break };
                            let Some(w_off) = hlex.read_word() else { break };
                            if let (Ok(id), Ok(rel_off)) = (
                                std::str::from_utf8(w_id).unwrap_or("").parse::<u32>(),
                                std::str::from_utf8(w_off).unwrap_or("").parse::<usize>(),
                            ) {
                                pairs.push((id, first_off.saturating_add(rel_off)));
                            }
                        }
                        for (idx, (oid, start_off)) in pairs.into_iter().enumerate() {
                            if start_off < decoded.len() {
                                let mut olex = PdfLexer::new(&decoded, start_off);
                                if let Ok(Some(val)) = olex.parse_object(0, false, None) {
                                    sub_map.insert(oid, val.clone());
                                    if idx == index && oid == obj_num {
                                        self.cache.insert(obj_num, val);
                                    }
                                }
                            }
                        }
                    }
                    self.obj_stm_cache.insert(obj_stm_num, sub_map);
                }
                let found = self
                    .obj_stm_cache
                    .get(&obj_stm_num)
                    .and_then(|m| m.get(&obj_num))
                    .cloned();
                if let Some(ref o) = found {
                    self.cache.insert(obj_num, o.clone());
                }
                Ok(found)
            }
        }
    }

    fn resolve<'b>(
        &mut self,
        obj: &'b PdfObj,
        budget: &mut ParseBudget,
        depth: usize,
    ) -> Result<PdfObj, ParseError> {
        match obj {
            PdfObj::Ref(num, _) => Ok(self
                .get_object(*num, budget, depth + 1)?
                .unwrap_or(PdfObj::Null)),
            other => Ok(other.clone()),
        }
    }
}

fn read_be_uint(bytes: &[u8]) -> u64 {
    let mut v = 0u64;
    for &b in bytes {
        v = (v << 8) | u64::from(b);
    }
    v
}

fn ascii85_decode(data: &[u8], budget: &mut ParseBudget) -> Result<Vec<u8>, ParseError> {
    let mut out = Vec::new();
    let mut group = [0u8; 5];
    let mut count = 0usize;
    let mut i = 0usize;
    while i < data.len() {
        let b = data[i];
        i += 1;
        if b == b'~' && data.get(i) == Some(&b'>') {
            break;
        }
        if is_pdf_ws(b) {
            continue;
        }
        if b == b'z' && count == 0 {
            budget.add_inflated(4)?;
            out.extend_from_slice(&[0, 0, 0, 0]);
            continue;
        }
        if !(b'!'..=b'u').contains(&b) {
            continue;
        }
        group[count] = b - b'!';
        count += 1;
        if count == 5 {
            let mut val: u64 = 0;
            for &d in &group {
                val = val * 85 + u64::from(d);
            }
            budget.add_inflated(4)?;
            out.extend_from_slice(&(val as u32).to_be_bytes());
            count = 0;
        }
    }
    if count >= 2 {
        for slot in &mut group[count..5] {
            *slot = 84;
        }
        let mut val: u64 = 0;
        for &d in &group {
            val = val * 85 + u64::from(d);
        }
        let bytes4 = (val as u32).to_be_bytes();
        budget.add_inflated(count - 1)?;
        out.extend_from_slice(&bytes4[..count - 1]);
    }
    Ok(out)
}

fn ascii_hex_decode(data: &[u8], budget: &mut ParseBudget) -> Result<Vec<u8>, ParseError> {
    let mut nibbles = Vec::new();
    for &b in data {
        if b == b'>' {
            break;
        }
        if let Some(n) = hex_nibble(b) {
            nibbles.push(n);
        }
    }
    if nibbles.len() % 2 == 1 {
        nibbles.push(0);
    }
    budget.add_inflated(nibbles.len() / 2)?;
    let mut out = Vec::with_capacity(nibbles.len() / 2);
    for pair in nibbles.chunks_exact(2) {
        out.push((pair[0] << 4) | pair[1]);
    }
    Ok(out)
}

fn decode_pdf_stream_bytes(
    dict: &HashMap<String, PdfObj>,
    raw_data: &[u8],
    budget: &mut ParseBudget,
) -> Result<Vec<u8>, ParseError> {
    let filters: Vec<String> = match dict.get("Filter") {
        Some(PdfObj::Name(n)) => vec![n.clone()],
        Some(PdfObj::Array(arr)) => arr
            .iter()
            .filter_map(|o| o.as_name().map(str::to_string))
            .collect(),
        _ => Vec::new(),
    };

    if filters.is_empty() {
        budget.add_inflated(raw_data.len())?;
        return Ok(raw_data.to_vec());
    }

    let mut cur = raw_data.to_vec();
    for (idx, f) in filters.iter().enumerate() {
        budget.check_time()?;
        match f.as_str() {
            "FlateDecode" | "Fl" => {
                cur = inflate_zlib_or_raw(&cur, budget)?;
                let parms = match dict.get("DecodeParms") {
                    Some(PdfObj::Dict(d)) => Some(d),
                    Some(PdfObj::Array(arr)) => arr.get(idx).and_then(PdfObj::as_dict),
                    _ => None,
                };
                if let Some(p) = parms {
                    let predictor = p.get("Predictor").and_then(PdfObj::as_i64).unwrap_or(1) as usize;
                    let columns = p.get("Columns").and_then(PdfObj::as_i64).unwrap_or(1) as usize;
                    if predictor >= 10 {
                        cur = apply_png_predictor(&cur, columns, predictor)?;
                    }
                }
            }
            "ASCII85Decode" | "A85" => {
                cur = ascii85_decode(&cur, budget)?;
            }
            "ASCIIHexDecode" | "AHx" => {
                cur = ascii_hex_decode(&cur, budget)?;
            }
            _ => {
                // Unsupported binary/image filter (e.g. DCTDecode, JPXDecode) — return empty for text
                return Ok(Vec::new());
            }
        }
    }
    Ok(cur)
}

#[derive(Debug, Clone, Default)]
struct FontDecoder {
    is_two_byte_cid: bool,
    cmap_1byte: HashMap<u8, String>,
    cmap_2byte: HashMap<u16, String>,
    cmap_var: HashMap<Vec<u8>, String>,
    differences_1byte: HashMap<u8, String>,
    is_mac_roman: bool,
}

impl FontDecoder {
    fn decode_bytes(&self, bytes: &[u8]) -> String {
        if bytes.starts_with(&[0xFE, 0xFF]) && bytes.len() >= 4 {
            return decode_utf16be(&bytes[2..]);
        }
        let has_cmap = !self.cmap_1byte.is_empty()
            || !self.cmap_2byte.is_empty()
            || !self.cmap_var.is_empty();

        if has_cmap {
            let mut out = String::new();
            let mut i = 0usize;
            while i < bytes.len() {
                if !self.cmap_var.is_empty() {
                    let mut matched = false;
                    for clen in (1..=4).rev() {
                        if i + clen <= bytes.len() {
                            if let Some(s) = self.cmap_var.get(&bytes[i..i + clen]) {
                                out.push_str(s);
                                i += clen;
                                matched = true;
                                break;
                            }
                        }
                    }
                    if matched {
                        continue;
                    }
                }
                if (self.is_two_byte_cid || !self.cmap_2byte.is_empty()) && i + 2 <= bytes.len() {
                    let code = u16::from_be_bytes([bytes[i], bytes[i + 1]]);
                    if let Some(s) = self.cmap_2byte.get(&code) {
                        out.push_str(s);
                        i += 2;
                        continue;
                    }
                    if self.is_two_byte_cid && self.cmap_1byte.is_empty() {
                        if let Some(ch) = char::from_u32(u32::from(code)) {
                            if !ch.is_control() || ch == '\n' || ch == '\t' {
                                out.push(ch);
                            }
                        }
                        i += 2;
                        continue;
                    }
                }
                let b = bytes[i];
                if let Some(s) = self.cmap_1byte.get(&b) {
                    out.push_str(s);
                } else if let Some(s) = self.differences_1byte.get(&b) {
                    out.push_str(s);
                } else if b >= 0x20 && b <= 0x7E {
                    out.push(b as char);
                }
                i += 1;
            }
            return out;
        }

        if self.is_two_byte_cid && bytes.len() % 2 == 0 {
            // Identity-H fallback without ToUnicode: only emit printable ASCII if 0x00XX, avoid garbled glyph IDs
            let mut out = String::new();
            for pair in bytes.chunks_exact(2) {
                let code = u16::from_be_bytes([pair[0], pair[1]]);
                if (0x0020..=0x007E).contains(&code) {
                    out.push((code as u8) as char);
                }
            }
            return out;
        }

        let mut out = String::with_capacity(bytes.len());
        for &b in bytes {
            if let Some(s) = self.differences_1byte.get(&b) {
                out.push_str(s);
            } else if self.is_mac_roman {
                out.push(decode_mac_roman_byte(b));
            } else {
                out.push(decode_win_ansi_byte(b));
            }
        }
        out
    }
}

fn decode_utf16be(bytes: &[u8]) -> String {
    let u16s: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_be_bytes([c[0], c[1]]))
        .collect();
    char::decode_utf16(u16s)
        .filter_map(|r| r.ok())
        .filter(|&c| c != '\0')
        .collect()
}

fn decode_cmap_target_hex(target_bytes: &[u8]) -> String {
    if target_bytes.is_empty() {
        return String::new();
    }
    if target_bytes.len() == 1 {
        return (target_bytes[0] as char).to_string();
    }
    decode_utf16be(target_bytes)
}

fn parse_tounicode_cmap(cmap_data: &[u8], decoder: &mut FontDecoder) {
    let mut lex = PdfLexer::new(cmap_data, 0);
    while let Some(b) = lex.peek_byte() {
        if b == b'<' || b == b'(' || b == b'[' || b == b'/' {
            let _ = lex.parse_object(0, false, None);
            continue;
        }
        let Some(word) = lex.read_word() else {
            break;
        };
        if word == b"begincodespacerange" {
            while let Some(nb) = lex.peek_byte() {
                if nb == b'<' && cmap_data.get(lex.pos + 1) != Some(&b'<') {
                    if let (Ok(lo), Ok(hi)) = (lex.parse_hex_string(), lex.parse_hex_string()) {
                        if lo.len() == 2 && hi.len() == 2 {
                            decoder.is_two_byte_cid = true;
                        }
                    }
                } else if let Some(w) = lex.read_word() {
                    if w == b"endcodespacerange" {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if word == b"beginbfchar" {
            while let Some(nb) = lex.peek_byte() {
                if nb == b'<' && cmap_data.get(lex.pos + 1) != Some(&b'<') {
                    let Ok(src) = lex.parse_hex_string() else {
                        break;
                    };
                    let Some(tb) = lex.peek_byte() else { break };
                    if tb == b'<' {
                        let Ok(dst) = lex.parse_hex_string() else {
                            break;
                        };
                        let mapped = decode_cmap_target_hex(&dst);
                        if !mapped.is_empty() {
                            insert_cmap_entry(decoder, src, mapped);
                        }
                    } else {
                        let _ = lex.parse_object(0, false, None);
                    }
                } else if let Some(w) = lex.read_word() {
                    if w == b"endbfchar" {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if word == b"beginbfrange" {
            while let Some(nb) = lex.peek_byte() {
                if nb == b'<' && cmap_data.get(lex.pos + 1) != Some(&b'<') {
                    let Ok(lo) = lex.parse_hex_string() else { break };
                    let Ok(hi) = lex.parse_hex_string() else { break };
                    let Some(tb) = lex.peek_byte() else { break };
                    let lo_val = read_be_uint(&lo);
                    let hi_val = read_be_uint(&hi);
                    let width = lo.len();
                    if tb == b'<' {
                        let Ok(dst_start) = lex.parse_hex_string() else {
                            break;
                        };
                        if hi_val >= lo_val && (hi_val - lo_val) <= 4096 && (1..=4).contains(&width)
                        {
                            let base_str = decode_cmap_target_hex(&dst_start);
                            let mut base_chars: Vec<u32> =
                                base_str.chars().map(u32::from).collect();
                            for offset in 0..=(hi_val - lo_val) {
                                let code_val = lo_val + offset;
                                let code_bytes = uint_to_be_width(code_val, width);
                                if !base_chars.is_empty() {
                                    let mut cur_chars = base_chars.clone();
                                    if let Some(last) = cur_chars.last_mut() {
                                        *last = last.saturating_add(offset as u32);
                                    }
                                    let mapped: String = cur_chars
                                        .into_iter()
                                        .filter_map(char::from_u32)
                                        .collect();
                                    if !mapped.is_empty() {
                                        insert_cmap_entry(decoder, code_bytes, mapped);
                                    }
                                }
                                let _ = &mut base_chars;
                            }
                        }
                    } else if tb == b'[' {
                        if let Ok(Some(PdfObj::Array(arr))) = lex.parse_object(0, false, None) {
                            if hi_val >= lo_val
                                && (hi_val - lo_val) <= 4096
                                && (1..=4).contains(&width)
                            {
                                for (idx, item) in arr.into_iter().enumerate() {
                                    let code_val = lo_val + idx as u64;
                                    if code_val > hi_val {
                                        break;
                                    }
                                    if let PdfObj::Str(dst_bytes) = item {
                                        let mapped = decode_cmap_target_hex(&dst_bytes);
                                        if !mapped.is_empty() {
                                            insert_cmap_entry(
                                                decoder,
                                                uint_to_be_width(code_val, width),
                                                mapped,
                                            );
                                        }
                                    }
                                }
                            }
                        }
                    } else {
                        let _ = lex.parse_object(0, false, None);
                    }
                } else if let Some(w) = lex.read_word() {
                    if w == b"endbfrange" {
                        break;
                    }
                } else {
                    break;
                }
            }
        }
    }
}

fn uint_to_be_width(val: u64, width: usize) -> Vec<u8> {
    let be = val.to_be_bytes();
    be[8 - width..].to_vec()
}

fn insert_cmap_entry(decoder: &mut FontDecoder, src: Vec<u8>, mapped: String) {
    match src.len() {
        1 => {
            decoder.cmap_1byte.insert(src[0], mapped);
        }
        2 => {
            decoder.is_two_byte_cid = true;
            decoder
                .cmap_2byte
                .insert(u16::from_be_bytes([src[0], src[1]]), mapped);
        }
        _ => {
            decoder.cmap_var.insert(src, mapped);
        }
    }
}

fn glyph_name_to_unicode(name: &str) -> Option<String> {
    if name.len() == 1 && name.as_bytes()[0].is_ascii_alphabetic() {
        return Some(name.to_string());
    }
    if let Some(hex) = name.strip_prefix("uni") {
        if hex.len() >= 4 && hex.len() % 4 == 0 {
            let mut out = String::new();
            for chunk in hex.as_bytes().chunks_exact(4) {
                let s = std::str::from_utf8(chunk).ok()?;
                let cp = u32::from_str_radix(s, 16).ok()?;
                out.push(char::from_u32(cp)?);
            }
            return Some(out);
        }
    }
    if let Some(hex) = name.strip_prefix('u') {
        if (4..=6).contains(&hex.len()) && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            let cp = u32::from_str_radix(hex, 16).ok()?;
            return Some(char::from_u32(cp)?.to_string());
        }
    }
    let mapped = match name {
        "space" | "nbspace" => " ",
        "zero" => "0",
        "one" => "1",
        "two" => "2",
        "three" => "3",
        "four" => "4",
        "five" => "5",
        "six" => "6",
        "seven" => "7",
        "eight" => "8",
        "nine" => "9",
        "period" => ".",
        "comma" => ",",
        "colon" => ":",
        "semicolon" => ";",
        "hyphen" | "minus" => "-",
        "endash" => "–",
        "emdash" => "—",
        "underscore" => "_",
        "slash" | "fraction" => "/",
        "backslash" => "\\",
        "parenleft" => "(",
        "parenright" => ")",
        "bracketleft" => "[",
        "bracketright" => "]",
        "braceleft" => "{",
        "braceright" => "}",
        "less" => "<",
        "greater" => ">",
        "equal" => "=",
        "plus" => "+",
        "asterisk" => "*",
        "percent" => "%",
        "ampersand" => "&",
        "at" => "@",
        "numbersign" => "#",
        "dollar" => "$",
        "exclam" => "!",
        "question" => "?",
        "quotesingle" | "quoteright" | "quoteleft" => "'",
        "quotedbl" | "quotedblleft" | "quotedblright" => "\"",
        "bullet" => "•",
        "ellipsis" => "…",
        "fi" => "fi",
        "fl" => "fl",
        "ff" => "ff",
        "ffi" => "ffi",
        "ffl" => "ffl",
        _ => return None,
    };
    Some(mapped.to_string())
}

fn decode_win_ansi_byte(b: u8) -> char {
    match b {
        0x80 => '€',
        0x82 => '‚',
        0x83 => 'ƒ',
        0x84 => '„',
        0x85 => '…',
        0x86 => '†',
        0x87 => '‡',
        0x88 => 'ˆ',
        0x89 => '‰',
        0x8A => 'Š',
        0x8B => '‹',
        0x8C => 'Œ',
        0x8E => 'Ž',
        0x91 => '‘',
        0x92 => '’',
        0x93 => '“',
        0x94 => '”',
        0x95 => '•',
        0x96 => '–',
        0x97 => '—',
        0x98 => '˜',
        0x99 => '™',
        0x9A => 'š',
        0x9B => '›',
        0x9C => 'œ',
        0x9E => 'ž',
        0x9F => 'Ÿ',
        0x00..=0x08 | 0x0B..=0x0C | 0x0E..=0x1F => ' ',
        other => other as char,
    }
}

fn decode_mac_roman_byte(b: u8) -> char {
    match b {
        0xD0 => '–',
        0xD1 => '—',
        0xD2 => '“',
        0xD3 => '”',
        0xD4 => '‘',
        0xD5 => '’',
        0xA5 => '•',
        0xC9 => '…',
        0x00..=0x1F if b != b'\n' && b != b'\r' && b != b'\t' => ' ',
        other => other as char,
    }
}

fn build_page_font_decoders(
    doc: &mut PdfDoc<'_>,
    resources: &HashMap<String, PdfObj>,
    budget: &mut ParseBudget,
) -> Result<HashMap<String, FontDecoder>, ParseError> {
    let mut decoders = HashMap::new();
    let Some(font_entry) = resources.get("Font").cloned() else {
        return Ok(decoders);
    };
    let resolved_fonts = doc.resolve(&font_entry, budget, 0)?;
    let Some(fonts_dict) = resolved_fonts.as_dict().cloned() else {
        return Ok(decoders);
    };

    for (font_key, font_ref) in fonts_dict {
        let font_obj = doc.resolve(&font_ref, budget, 0)?;
        let Some(fdict) = font_obj.as_dict().cloned() else {
            continue;
        };
        let mut decoder = FontDecoder::default();
        if fdict.get("Subtype").and_then(PdfObj::as_name) == Some("Type0") {
            if let Some(enc_name) = fdict.get("Encoding").and_then(PdfObj::as_name) {
                if enc_name.contains("Identity") || enc_name.contains("Uni") {
                    decoder.is_two_byte_cid = true;
                }
            }
        }
        if let Some(enc_val) = fdict.get("Encoding") {
            let resolved_enc = doc.resolve(enc_val, budget, 0)?;
            match resolved_enc {
                PdfObj::Name(ref n) if n == "MacRomanEncoding" => {
                    decoder.is_mac_roman = true;
                }
                PdfObj::Dict(ref edict) => {
                    if edict.get("BaseEncoding").and_then(PdfObj::as_name)
                        == Some("MacRomanEncoding")
                    {
                        decoder.is_mac_roman = true;
                    }
                    if let Some(diffs_val) = edict.get("Differences") {
                        let resolved_diffs = doc.resolve(diffs_val, budget, 0)?;
                        if let Some(arr) = resolved_diffs.as_array() {
                            let mut cur_code: i64 = 0;
                            for item in arr {
                                match item {
                                    PdfObj::Int(c) => cur_code = *c,
                                    PdfObj::Name(gname) => {
                                        if (0..=255).contains(&cur_code) {
                                            if let Some(u) = glyph_name_to_unicode(gname) {
                                                decoder.differences_1byte.insert(cur_code as u8, u);
                                            }
                                        }
                                        cur_code += 1;
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        if let Some(tu_val) = fdict.get("ToUnicode") {
            let resolved_tu = doc.resolve(tu_val, budget, 0)?;
            if let PdfObj::Stream { dict, data } = resolved_tu {
                if let Ok(cmap_bytes) = decode_pdf_stream_bytes(&dict, &data, budget) {
                    parse_tounicode_cmap(&cmap_bytes, &mut decoder);
                }
            }
        }

        decoders.insert(font_key, decoder);
    }

    Ok(decoders)
}

fn collect_pdf_pages(
    doc: &mut PdfDoc<'_>,
    node_ref: &PdfObj,
    inherited_resources: Option<HashMap<String, PdfObj>>,
    visited: &mut HashSet<u32>,
    out_pages: &mut Vec<(HashMap<String, PdfObj>, HashMap<String, PdfObj>)>,
    budget: &mut ParseBudget,
) -> Result<(), ParseError> {
    budget.check_time()?;
    if let PdfObj::Ref(num, _) = node_ref {
        if !visited.insert(*num) {
            return Ok(());
        }
    }
    let resolved = doc.resolve(node_ref, budget, 0)?;
    let Some(dict) = resolved.as_dict().cloned() else {
        return Ok(());
    };

    let mut effective_res = inherited_resources.unwrap_or_default();
    if let Some(res_val) = dict.get("Resources") {
        if let Ok(res_obj) = doc.resolve(res_val, budget, 0) {
            if let Some(rdict) = res_obj.as_dict() {
                for (k, v) in rdict {
                    effective_res.insert(k.clone(), v.clone());
                }
            }
        }
    }

    let node_type = dict.get("Type").and_then(PdfObj::as_name).unwrap_or("");
    if node_type == "Pages" || dict.contains_key("Kids") {
        if let Some(kids_val) = dict.get("Kids") {
            let kids_obj = doc.resolve(kids_val, budget, 0)?;
            if let Some(kids_arr) = kids_obj.as_array() {
                let kids_cloned = kids_arr.to_vec();
                for kid in kids_cloned {
                    collect_pdf_pages(
                        doc,
                        &kid,
                        Some(effective_res.clone()),
                        visited,
                        out_pages,
                        budget,
                    )?;
                }
            }
        }
    } else if node_type == "Page" || dict.contains_key("Contents") || dict.contains_key("MediaBox")
    {
        out_pages.push((dict, effective_res));
    }

    Ok(())
}

fn extract_text_from_content_stream(
    doc: &mut PdfDoc<'_>,
    content_bytes: &[u8],
    resources: &HashMap<String, PdfObj>,
    fonts: &HashMap<String, FontDecoder>,
    has_images: &mut bool,
    out_text: &mut String,
    xobj_depth: usize,
    budget: &mut ParseBudget,
) -> Result<(), ParseError> {
    let default_font = FontDecoder::default();
    let mut active_font_name = String::new();
    let mut operands: Vec<PdfObj> = Vec::new();
    let mut last_tm_y: Option<f64> = None;
    let mut last_tm_x: Option<f64> = None;
    let mut step = 0usize;

    let mut lex = PdfLexer::new(content_bytes, 0);
    while let Some(b) = lex.peek_byte() {
        step = step.wrapping_add(1);
        if step & 0x7FF == 0 {
            budget.check_time()?;
        }

        if matches!(b, b'/' | b'(' | b'<' | b'[') {
            if let Some(obj) = lex.parse_object(0, false, None)? {
                operands.push(obj);
                continue;
            } else {
                break;
            }
        }

        let Some(word) = lex.read_word() else {
            break;
        };
        let word_str = std::str::from_utf8(word).unwrap_or("");

        // Handle inline image `BI ... ID <binary> EI` so binary bytes aren't misread as text operators
        if word == b"BI" {
            *has_images = true;
            if let Some(rel_ei) = find_inline_image_end(&content_bytes[lex.pos..]) {
                lex.pos += rel_ei;
            }
            operands.clear();
            continue;
        }

        if word_str == "true" {
            operands.push(PdfObj::Bool(true));
            continue;
        }
        if word_str == "false" {
            operands.push(PdfObj::Bool(false));
            continue;
        }
        if word_str == "null" {
            operands.push(PdfObj::Null);
            continue;
        }
        if let Ok(iv) = word_str.parse::<i64>() {
            operands.push(PdfObj::Int(iv));
            continue;
        }
        if let Ok(rv) = word_str.parse::<f64>() {
            operands.push(PdfObj::Real(rv));
            continue;
        }

        // Otherwise `word` is a PDF content operator
        let current_decoder = fonts.get(&active_font_name).unwrap_or(&default_font);
        match word {
            b"BT" => {
                last_tm_y = None;
                last_tm_x = None;
            }
            b"ET" => {
                if !out_text.ends_with('\n') && !out_text.is_empty() {
                    out_text.push('\n');
                }
            }
            b"Tf" => {
                if operands.len() >= 2 {
                    if let Some(fname) = operands[operands.len() - 2].as_name() {
                        active_font_name = fname.to_string();
                    }
                }
            }
            b"Td" | b"TD" => {
                if operands.len() >= 2 {
                    let tx = operands[operands.len() - 2].as_f64().unwrap_or(0.0);
                    let ty = operands[operands.len() - 1].as_f64().unwrap_or(0.0);
                    if ty.abs() > 1.5 {
                        push_soft_newline(out_text);
                    } else if tx > 2.0 && !out_text.ends_with(' ') && !out_text.ends_with('\n') {
                        out_text.push(' ');
                    }
                }
            }
            b"T*" => {
                push_soft_newline(out_text);
            }
            b"Tm" => {
                if operands.len() >= 6 {
                    let e_x = operands[operands.len() - 2].as_f64().unwrap_or(0.0);
                    let f_y = operands[operands.len() - 1].as_f64().unwrap_or(0.0);
                    if let Some(prev_y) = last_tm_y {
                        if (f_y - prev_y).abs() > 2.5 {
                            push_soft_newline(out_text);
                        } else if let Some(prev_x) = last_tm_x {
                            if e_x - prev_x > 8.0
                                && !out_text.ends_with(' ')
                                && !out_text.ends_with('\n')
                            {
                                out_text.push(' ');
                            }
                        }
                    }
                    last_tm_x = Some(e_x);
                    last_tm_y = Some(f_y);
                }
            }
            b"Tj" => {
                if let Some(PdfObj::Str(s)) = operands.last() {
                    out_text.push_str(&current_decoder.decode_bytes(s));
                }
            }
            b"'" => {
                push_soft_newline(out_text);
                if let Some(PdfObj::Str(s)) = operands.last() {
                    out_text.push_str(&current_decoder.decode_bytes(s));
                }
            }
            b"\"" => {
                push_soft_newline(out_text);
                if let Some(PdfObj::Str(s)) = operands.last() {
                    out_text.push_str(&current_decoder.decode_bytes(s));
                }
            }
            b"TJ" => {
                if let Some(PdfObj::Array(items)) = operands.last() {
                    for item in items {
                        match item {
                            PdfObj::Str(s) => {
                                out_text.push_str(&current_decoder.decode_bytes(s));
                            }
                            PdfObj::Int(k) if *k < -180 => {
                                if !out_text.ends_with(' ') && !out_text.ends_with('\n') {
                                    out_text.push(' ');
                                }
                            }
                            PdfObj::Real(k) if *k < -180.0 => {
                                if !out_text.ends_with(' ') && !out_text.ends_with('\n') {
                                    out_text.push(' ');
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
            b"Do" if xobj_depth < 3 => {
                if let Some(xname) = operands.last().and_then(PdfObj::as_name) {
                    if let Some(xobj_map_val) = resources.get("XObject").cloned() {
                        if let Ok(resolved_map) = doc.resolve(&xobj_map_val, budget, 0) {
                            if let Some(xdict_entry) =
                                resolved_map.as_dict().and_then(|d| d.get(xname)).cloned()
                            {
                                if let Ok(PdfObj::Stream { dict, data }) =
                                    doc.resolve(&xdict_entry, budget, 0)
                                {
                                    let subtype =
                                        dict.get("Subtype").and_then(PdfObj::as_name).unwrap_or("");
                                    if subtype == "Image" {
                                        *has_images = true;
                                    } else if subtype == "Form" {
                                        if let Ok(form_bytes) =
                                            decode_pdf_stream_bytes(&dict, &data, budget)
                                        {
                                            let mut form_res = resources.clone();
                                            if let Some(fr) = dict.get("Resources") {
                                                if let Ok(r_fr) = doc.resolve(fr, budget, 0) {
                                                    if let Some(fr_d) = r_fr.as_dict() {
                                                        for (rk, rv) in fr_d {
                                                            form_res.insert(rk.clone(), rv.clone());
                                                        }
                                                    }
                                                }
                                            }
                                            let form_fonts =
                                                build_page_font_decoders(doc, &form_res, budget)?;
                                            extract_text_from_content_stream(
                                                doc,
                                                &form_bytes,
                                                &form_res,
                                                &form_fonts,
                                                has_images,
                                                out_text,
                                                xobj_depth + 1,
                                                budget,
                                            )?;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            _ => {}
        }
        operands.clear();
    }

    Ok(())
}

fn find_inline_image_end(slice: &[u8]) -> Option<usize> {
    for i in 0..slice.len().saturating_sub(3) {
        if is_pdf_ws(slice[i]) && slice[i + 1] == b'E' && slice[i + 2] == b'I' && is_pdf_ws(slice[i + 3])
        {
            return Some(i + 4);
        }
    }
    None
}

#[inline]
fn push_soft_newline(buf: &mut String) {
    if !buf.is_empty() && !buf.ends_with('\n') {
        buf.push('\n');
    }
}

fn clean_extracted_page_text(raw: &str) -> String {
    let mut lines_out: Vec<String> = Vec::new();
    let mut blank_streak = 0usize;
    for line in raw.lines() {
        let cleaned: String = line
            .chars()
            .filter(|&c| c == '\t' || (!c.is_control() && c != '\u{FFFD}'))
            .collect();
        let trimmed_end = cleaned.trim_end();
        if trimmed_end.trim().is_empty() {
            blank_streak += 1;
            if blank_streak == 1 && !lines_out.is_empty() {
                lines_out.push(String::new());
            }
        } else {
            blank_streak = 0;
            lines_out.push(trimmed_end.to_string());
        }
    }
    lines_out.join("\n").trim().to_string()
}

fn extract_pdf_bytes(
    bytes: &[u8],
    file_name: &str,
    started: Instant,
    budget: &mut ParseBudget,
) -> Result<ExtractedDocumentResult, ParseError> {
    let mut doc = PdfDoc::open(bytes, budget)?;
    let root_ref = doc.trailer.get("Root").cloned().ok_or_else(|| {
        ParseError::Corrupted(
            native_text!(
                "Corrupted PDF: missing document /Root catalog",
                "PDF 文件已损坏：缺少文档 /Root 目录对象"
            )
            .to_string(),
        )
    })?;
    let catalog = doc.resolve(&root_ref, budget, 0)?;
    let pages_ref = catalog
        .as_dict()
        .and_then(|d| d.get("Pages"))
        .cloned()
        .ok_or_else(|| {
            ParseError::Corrupted(
                native_text!(
                    "Corrupted PDF: missing /Pages tree in catalog",
                    "PDF 文件已损坏：缺少 /Pages 页树结构"
                )
                .to_string(),
            )
        })?;

    let mut page_entries = Vec::new();
    let mut visited_nodes = HashSet::new();
    collect_pdf_pages(
        &mut doc,
        &pages_ref,
        None,
        &mut visited_nodes,
        &mut page_entries,
        budget,
    )?;

    if page_entries.is_empty() {
        return Err(ParseError::Corrupted(
            native_text!(
                "Corrupted PDF: /Pages tree contains zero valid pages",
                "PDF 文件已损坏：未解析到任何有效页面"
            )
            .to_string(),
        ));
    }

    let true_total_pages = page_entries.len();
    let catalog_truncated = true_total_pages > MAX_PDF_PAGES;
    let parse_count = true_total_pages.min(MAX_PDF_PAGES);

    let mut pages = Vec::with_capacity(parse_count);
    let mut empty_page_numbers = Vec::new();
    let mut full_text = String::new();
    let mut total_chars = 0usize;

    for (idx, (page_dict, resources)) in page_entries.into_iter().take(parse_count).enumerate() {
        budget.check_time()?;
        let page_num = idx + 1;
        let fonts = build_page_font_decoders(&mut doc, &resources, budget)?;
        let mut has_images = false;
        if let Some(xobj_val) = resources.get("XObject").cloned() {
            if let Ok(resolved_xo) = doc.resolve(&xobj_val, budget, 0) {
                if let Some(xdict) = resolved_xo.as_dict() {
                    if !xdict.is_empty() {
                        has_images = true;
                    }
                }
            }
        }

        let mut content_streams: Vec<Vec<u8>> = Vec::new();
        if let Some(contents_val) = page_dict.get("Contents") {
            let resolved_contents = doc.resolve(contents_val, budget, 0)?;
            match resolved_contents {
                PdfObj::Stream { dict, data } => {
                    if let Ok(dec) = decode_pdf_stream_bytes(&dict, &data, budget) {
                        content_streams.push(dec);
                    }
                }
                PdfObj::Array(arr) => {
                    for item in arr {
                        if let Ok(PdfObj::Stream { dict, data }) = doc.resolve(&item, budget, 0) {
                            if let Ok(dec) = decode_pdf_stream_bytes(&dict, &data, budget) {
                                content_streams.push(dec);
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        let mut raw_page_text = String::new();
        if !content_streams.is_empty() {
            let joined_stream = content_streams.join(&b'\n');
            extract_text_from_content_stream(
                &mut doc,
                &joined_stream,
                &resources,
                &fonts,
                &mut has_images,
                &mut raw_page_text,
                0,
                budget,
            )?;
        }

        let cleaned = clean_extracted_page_text(&raw_page_text);
        let char_count = cleaned.chars().count();
        let is_empty = cleaned.is_empty();
        if is_empty {
            empty_page_numbers.push(page_num);
        } else {
            if !full_text.is_empty() {
                full_text.push_str("\n\n");
            }
            full_text.push_str(&cleaned);
            total_chars += char_count;
        }

        pages.push(DocExtractedPage {
            page_number: page_num,
            text: cleaned,
            char_count,
            has_images,
            is_empty,
        });
    }

    if total_chars == 0 {
        return Ok(ExtractedDocumentResult {
            status: "scanned_or_empty".to_string(),
            doc_kind: "pdf".to_string(),
            file_name: file_name.to_string(),
            file_size_bytes: bytes.len() as u64,
            total_pages: Some(true_total_pages),
            parsed_page_count: parse_count,
            catalog_truncated,
            pages,
            empty_page_numbers,
            sections: Vec::new(),
            full_text: String::new(),
            total_chars: 0,
            parse_duration_ms: started.elapsed().as_millis() as u64,
            error_detail: Some(
                native_text!(
                    "No extractable text layer found in PDF (likely a scanned or image-only PDF; OCR is not supported)",
                    "PDF 中未检测到可提取的文字层（可能为扫描件或纯图片 PDF，当前版本不支持 OCR）"
                )
                .to_string(),
            ),
        });
    }

    Ok(ExtractedDocumentResult {
        status: "ok".to_string(),
        doc_kind: "pdf".to_string(),
        file_name: file_name.to_string(),
        file_size_bytes: bytes.len() as u64,
        total_pages: Some(true_total_pages),
        parsed_page_count: parse_count,
        catalog_truncated,
        pages,
        empty_page_numbers,
        sections: Vec::new(),
        full_text,
        total_chars,
        parse_duration_ms: started.elapsed().as_millis() as u64,
        error_detail: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Builds a valid stored-DEFLATE (RFC 1951 btype=0) stream wrapped in RFC 1950 zlib header
    /// so unit tests can generate real FlateDecode PDF streams and compressed DOCX ZIPs with zero external crates.
    fn zlib_compress_stored(raw: &[u8]) -> Vec<u8> {
        let mut out = vec![0x78, 0x01]; // CMF=0x78 (deflate, 32K), FLG=0x01 (check bits)
        out.extend_from_slice(&deflate_raw_stored(raw));
        // Adler-32
        let mut s1: u32 = 1;
        let mut s2: u32 = 0;
        for &b in raw {
            s1 = (s1 + u32::from(b)) % 65521;
            s2 = (s2 + s1) % 65521;
        }
        let adler = (s2 << 16) | s1;
        out.extend_from_slice(&adler.to_be_bytes());
        out
    }

    fn deflate_raw_stored(raw: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let chunks: Vec<&[u8]> = if raw.is_empty() {
            vec![&[]]
        } else {
            raw.chunks(65535).collect()
        };
        for (idx, chunk) in chunks.iter().enumerate() {
            let bfinal = if idx + 1 == chunks.len() { 1u8 } else { 0u8 };
            out.push(bfinal); // btype = 00
            let len = chunk.len() as u16;
            let nlen = !len;
            out.extend_from_slice(&len.to_le_bytes());
            out.extend_from_slice(&nlen.to_le_bytes());
            out.extend_from_slice(chunk);
        }
        out
    }

    fn build_synthetic_zip(entries: &[(&str, &[u8], bool, bool)]) -> Vec<u8> {
        let mut buf = Vec::new();
        let mut cd = Vec::new();
        for &(name, content, use_deflate, encrypted_flag) in entries {
            let local_off = buf.len() as u32;
            let payload = if use_deflate {
                deflate_raw_stored(content)
            } else {
                content.to_vec()
            };
            let method: u16 = if use_deflate { 8 } else { 0 };
            let gp: u16 = if encrypted_flag { 1 } else { 0 };
            let name_bytes = name.as_bytes();

            // Local file header
            buf.extend_from_slice(b"PK\x03\x04");
            buf.extend_from_slice(&20u16.to_le_bytes()); // version needed
            buf.extend_from_slice(&gp.to_le_bytes());
            buf.extend_from_slice(&method.to_le_bytes());
            buf.extend_from_slice(&0u16.to_le_bytes());
            buf.extend_from_slice(&0u16.to_le_bytes());
            buf.extend_from_slice(&0u32.to_le_bytes()); // crc32 (not required for extraction)
            buf.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            buf.extend_from_slice(&(content.len() as u32).to_le_bytes());
            buf.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            buf.extend_from_slice(&0u16.to_le_bytes());
            buf.extend_from_slice(name_bytes);
            buf.extend_from_slice(&payload);

            // Central directory entry
            cd.extend_from_slice(b"PK\x01\x02");
            cd.extend_from_slice(&20u16.to_le_bytes());
            cd.extend_from_slice(&20u16.to_le_bytes());
            cd.extend_from_slice(&gp.to_le_bytes());
            cd.extend_from_slice(&method.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&0u32.to_le_bytes());
            cd.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(content.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&0u32.to_le_bytes());
            cd.extend_from_slice(&local_off.to_le_bytes());
            cd.extend_from_slice(name_bytes);
        }

        let cd_off = buf.len() as u32;
        let cd_len = cd.len() as u32;
        buf.extend_from_slice(&cd);

        // EOCD
        buf.extend_from_slice(b"PK\x05\x06");
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        buf.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        buf.extend_from_slice(&cd_len.to_le_bytes());
        buf.extend_from_slice(&cd_off.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf
    }

    fn build_synthetic_pdf(
        page_streams: &[(&[u8], bool)],
        include_tounicode_cjk: bool,
        encrypted: bool,
    ) -> Vec<u8> {
        // Object 1: Catalog -> Pages 2
        // Object 2: Pages -> Kids [3 .. 3+N-1]
        // Font F1 -> Object (3 + 2*N)
        // ToUnicode CMap -> Object (4 + 2*N)
        let n = page_streams.len();
        let font_obj_id = (3 + 2 * n) as u32;
        let cmap_obj_id = font_obj_id + 1;
        let encrypt_obj_id = cmap_obj_id + 1;

        let mut pdf = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
        let mut offsets: HashMap<u32, usize> = HashMap::new();

        offsets.insert(1, pdf.len());
        pdf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

        let kids_refs: String = (0..n)
            .map(|i| format!("{} 0 R", 3 + i * 2))
            .collect::<Vec<_>>()
            .join(" ");
        offsets.insert(2, pdf.len());
        pdf.extend_from_slice(
            format!("2 0 obj\n<< /Type /Pages /Count {n} /Kids [ {kids_refs} ] >>\nendobj\n")
                .as_bytes(),
        );

        for (i, &(raw_stream, flate)) in page_streams.iter().enumerate() {
            let page_id = (3 + i * 2) as u32;
            let content_id = page_id + 1;
            offsets.insert(page_id, pdf.len());
            pdf.extend_from_slice(
                format!(
                    "{page_id} 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 {font_obj_id} 0 R >> >> /Contents {content_id} 0 R >>\nendobj\n"
                )
                .as_bytes(),
            );

            let stream_payload = if flate {
                zlib_compress_stored(raw_stream)
            } else {
                raw_stream.to_vec()
            };
            offsets.insert(content_id, pdf.len());
            let filter_part = if flate { " /Filter /FlateDecode" } else { "" };
            pdf.extend_from_slice(
                format!(
                    "{content_id} 0 obj\n<< /Length {}{filter_part} >>\nstream\n",
                    stream_payload.len()
                )
                .as_bytes(),
            );
            pdf.extend_from_slice(&stream_payload);
            pdf.extend_from_slice(b"\nendstream\nendobj\n");
        }

        offsets.insert(font_obj_id, pdf.len());
        if include_tounicode_cjk {
            pdf.extend_from_slice(
                format!(
                    "{font_obj_id} 0 obj\n<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode {cmap_obj_id} 0 R >>\nendobj\n"
                )
                .as_bytes(),
            );
            let cmap = b"/CIDInit /ProcSet findresource begin 12 dict begin begincmap \
                1 begincodespacerange <0001> <FFFF> endcodespacerange \
                2 beginbfchar <0001> <6708> <0002> <77F3> endbfchar \
                1 beginbfrange <0010> <0012> <0041> endbfrange \
                endcmap CMapName currentdict /CMap defineresource pop end end";
            let cmap_z = zlib_compress_stored(cmap);
            offsets.insert(cmap_obj_id, pdf.len());
            pdf.extend_from_slice(
                format!(
                    "{cmap_obj_id} 0 obj\n<< /Length {} /Filter /FlateDecode >>\nstream\n",
                    cmap_z.len()
                )
                .as_bytes(),
            );
            pdf.extend_from_slice(&cmap_z);
            pdf.extend_from_slice(b"\nendstream\nendobj\n");
        } else {
            pdf.extend_from_slice(
                format!(
                    "{font_obj_id} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n"
                )
                .as_bytes(),
            );
            offsets.insert(cmap_obj_id, pdf.len());
            pdf.extend_from_slice(format!("{cmap_obj_id} 0 obj\nnull\nendobj\n").as_bytes());
        }

        let max_id = if encrypted {
            offsets.insert(encrypt_obj_id, pdf.len());
            pdf.extend_from_slice(
                format!(
                    "{encrypt_obj_id} 0 obj\n<< /Filter /Standard /V 4 /R 4 >>\nendobj\n"
                )
                .as_bytes(),
            );
            encrypt_obj_id
        } else {
            cmap_obj_id
        };

        let xref_offset = pdf.len();
        pdf.extend_from_slice(format!("xref\n0 {}\n", max_id + 1).as_bytes());
        pdf.extend_from_slice(b"0000000000 65535 f \n");
        for id in 1..=max_id {
            let off = offsets.get(&id).copied().unwrap_or(0);
            pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        let enc_part = if encrypted {
            format!(" /Encrypt {encrypt_obj_id} 0 R")
        } else {
            String::new()
        };
        pdf.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R{enc_part} >>\nstartxref\n{xref_offset}\n%%EOF\n",
                max_id + 1
            )
            .as_bytes(),
        );
        pdf
    }

    #[test]
    fn deflate_handles_fixed_and_dynamic_huffman_streams() {
        // 1. RFC 1950 zlib Fixed-Huffman (BTYPE=1) compressed vector
        let zlib_fixed: &[u8] = &[
            120, 156, 243, 72, 205, 201, 201, 87, 240, 205, 207, 207, 43, 46, 201, 207, 75, 85,
            112, 241, 119, 214, 53, 48, 84, 84, 240, 192, 46, 14, 0, 125, 42, 15, 23,
        ];
        let mut budget = ParseBudget::new(5000, MAX_INFLATED_BYTES);
        let decoded_fixed = inflate_zlib_or_raw(zlib_fixed, &mut budget).expect("inflate fixed");
        assert_eq!(
            String::from_utf8(decoded_fixed).unwrap(),
            "Hello Moonstone DOC-01! Hello Moonstone DOC-01!"
        );

        // 2. RFC 1950 zlib Dynamic-Huffman (BTYPE=2) compressed vector
        let zlib_dynamic: &[u8] = &[
            120, 218, 21, 208, 57, 110, 3, 49, 16, 68, 209, 171, 232, 0, 52, 192, 94, 184, 25,
            168, 200, 78, 13, 247, 37, 148, 106, 2, 249, 254, 240, 159, 168, 162, 122, 236, 226,
            207, 117, 189, 222, 127, 215, 235, 249, 248, 254, 253, 250, 232, 246, 249, 168, 174,
            222, 202, 180, 90, 185, 44, 91, 133, 220, 90, 165, 124, 183, 26, 138, 209, 106, 42,
            189, 213, 82, 158, 86, 91, 99, 182, 58, 154, 65, 169, 107, 221, 93, 202, 180, 205,
            181, 169, 91, 232, 208, 183, 212, 1, 176, 33, 235, 16, 54, 101, 6, 98, 139, 132, 177,
            45, 115, 32, 59, 178, 128, 242, 206, 219, 88, 110, 228, 125, 10, 183, 12, 52, 15, 217,
            132, 243, 36, 241, 28, 111, 225, 57, 222, 198, 115, 188, 141, 231, 120, 7, 207, 143,
            188, 227, 69, 103, 5, 94, 24, 137, 23, 46, 247, 123, 28, 235, 2, 47, 216, 23, 120, 49,
            228, 137, 23, 83, 62, 240, 98, 145, 120, 177, 229, 19, 47, 240, 22, 94, 226, 109, 188,
            196, 219, 120, 137, 119, 240, 50, 20, 253, 254, 174, 36, 247, 63, 201, 126, 77, 225,
        ];
        assert_eq!((zlib_dynamic[2] >> 1) & 3, 2, "must exercise BTYPE=2 dynamic Huffman");
        let expected_dyn = format!(
            "Moonstone DOC-01: {}",
            (0..45)
                .map(|i| format!("P{i}={}", i * 7))
                .collect::<Vec<_>>()
                .join(",")
        );
        let decoded_dyn =
            inflate_zlib_or_raw(zlib_dynamic, &mut budget).expect("inflate dynamic");
        assert_eq!(String::from_utf8(decoded_dyn).unwrap(), expected_dyn);
    }

    #[test]
    fn extracts_docx_chapters_tables_and_never_guesses_page_count() {
        let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
            <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
              <w:style w:type="paragraph" w:styleId="CustomH1"><w:name w:val="heading 1"/></w:style>
              <w:style w:type="paragraph" w:styleId="CustomH2"><w:name w:val="标题 2"/></w:style>
            </w:styles>"#.as_bytes();
        let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
              <w:body>
                <w:p><w:pPr><w:pStyle w:val="CustomH1"/></w:pPr><w:r><w:t>1. System Overview</w:t></w:r></w:p>
                <w:p><w:r><w:t>Local-first extraction &amp; zero silent upload.</w:t></w:r><w:del><w:delText>DELETED_SECRET</w:delText></w:del></w:p>
                <w:p><w:pPr><w:pStyle w:val="CustomH2"/></w:pPr><w:r><w:t>1.1 Security Matrix</w:t></w:r></w:p>
                <w:tbl>
                  <w:tr>
                    <w:tc><w:p><w:r><w:t>Format</w:t></w:r></w:p></w:tc>
                    <w:tc><w:p><w:r><w:t>Max Size</w:t></w:r></w:p></w:tc>
                  </w:tr>
                  <w:tr>
                    <w:tc><w:p><w:r><w:t>PDF / DOCX</w:t></w:r></w:p></w:tc>
                    <w:tc><w:p><w:r><w:t>20 MB</w:t></w:r></w:p></w:tc>
                  </w:tr>
                </w:tbl>
              </w:body>
            </w:document>"#;
        let docx = build_synthetic_zip(&[
            ("word/styles.xml", styles_xml, true, false),
            ("word/document.xml", doc_xml.as_bytes(), true, false),
        ]);

        let res = extract_document_from_bytes_with_timeout("architecture.docx", &docx, 5000);
        assert_eq!(res.status, "ok");
        assert_eq!(res.doc_kind, "docx");
        assert_eq!(
            res.total_pages, None,
            "DOCX must NEVER fabricate or guess total_pages (PRD §4.3)"
        );
        assert_eq!(res.sections.len(), 2);
        assert_eq!(res.sections[0].title, "1. System Overview");
        assert_eq!(res.sections[0].level, 1);
        assert!(res.sections[0]
            .text
            .contains("Local-first extraction & zero silent upload."));
        assert!(
            !res.full_text.contains("DELETED_SECRET"),
            "Tracked deletions must not leak into extracted DOCX text"
        );
        assert_eq!(res.sections[1].title, "1.1 Security Matrix");
        assert_eq!(res.sections[1].level, 2);
        assert!(res.sections[1].text.contains("PDF / DOCX | 20 MB"));
    }

    #[test]
    fn detects_encrypted_corrupted_and_empty_docx() {
        // 1. OLE2 EncryptedPackage DOCX
        let mut ole2 = OLE2_MAGIC.to_vec();
        ole2.extend_from_slice(&[0u8; 64]);
        let enc_res = extract_document_from_bytes_with_timeout("locked.docx", &ole2, 5000);
        assert_eq!(enc_res.status, "encrypted");

        // 2. ZIP encrypted flag bit 0
        let zip_enc = build_synthetic_zip(&[("word/document.xml", b"<w:document/>", false, true)]);
        let zip_enc_res = extract_document_from_bytes_with_timeout("zip_locked.docx", &zip_enc, 5000);
        assert_eq!(zip_enc_res.status, "encrypted");

        // 3. Corrupted DOCX
        let bad_res =
            extract_document_from_bytes_with_timeout("broken.docx", b"not-a-zip-archive", 5000);
        assert_eq!(bad_res.status, "corrupted");

        // 4. Empty image-only DOCX
        let empty_xml = br#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:drawing/></w:r></w:p></w:body></w:document>"#;
        let empty_docx = build_synthetic_zip(&[("word/document.xml", empty_xml, true, false)]);
        let empty_res = extract_document_from_bytes_with_timeout("scan.docx", &empty_docx, 5000);
        assert_eq!(empty_res.status, "scanned_or_empty");
    }

    #[test]
    fn extracts_pdf_pages_flate_tounicode_cjk_and_flags_empty_pages() {
        // Page 1: FlateDecode + ToUnicode CJK (<0001><0002> -> "月石") + bfrange (<0010><0011><0012> -> "ABC")
        // Page 2: Empty / image-only scanned page -> flagged in empty_page_numbers!
        // Page 3: Uncompressed TJ kerning array
        let p1 = b"BT /F1 12 Tf 72 720 Td <00010002> Tj 0 -18 Td <001000110012> Tj ET";
        let p2 = b"q 500 0 0 700 0 0 cm Q";
        let p3 = b"BT /F1 12 Tf 72 700 Td [<0010> -240 <0012>] TJ ET";
        let pdf = build_synthetic_pdf(&[(p1, true), (p2, true), (p3, false)], true, false);

        let res = extract_document_from_bytes_with_timeout("spec.pdf", &pdf, 5000);
        assert_eq!(res.status, "ok");
        assert_eq!(res.total_pages, Some(3));
        assert_eq!(res.pages.len(), 3);
        assert!(res.pages[0].text.contains("月石"));
        assert!(res.pages[0].text.contains("ABC"));
        assert!(res.pages[1].is_empty);
        assert_eq!(res.empty_page_numbers, vec![2]);
        assert_eq!(res.pages[2].text, "A C");
    }

    #[test]
    fn detects_encrypted_scanned_corrupted_and_oversized_pdf() {
        let enc_pdf =
            build_synthetic_pdf(&[(b"BT /F1 12 Tf (Secret) Tj ET", false)], false, true);
        let enc_res = extract_document_from_bytes_with_timeout("encrypted.pdf", &enc_pdf, 5000);
        assert_eq!(enc_res.status, "encrypted");
        assert!(enc_res.full_text.is_empty());

        let scanned_pdf = build_synthetic_pdf(&[(b"q 100 0 0 100 0 0 cm Q", true)], false, false);
        let scan_res = extract_document_from_bytes_with_timeout("scanned.pdf", &scanned_pdf, 5000);
        assert_eq!(scan_res.status, "scanned_or_empty");
        assert_eq!(scan_res.total_pages, Some(1));
        assert_eq!(scan_res.empty_page_numbers, vec![1]);

        let corrupt_res =
            extract_document_from_bytes_with_timeout("corrupt.pdf", b"not-a-pdf", 5000);
        assert_eq!(corrupt_res.status, "corrupted");
        assert_eq!(
            corrupt_res.total_pages, None,
            "Corrupted PDF must not return guessed page count"
        );
    }
}
