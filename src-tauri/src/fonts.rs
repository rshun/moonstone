use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontInfo {
    pub family: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub localized_name: Option<String>,
}

static SYSTEM_FONTS_CACHE: OnceLock<Mutex<Option<Vec<SystemFontInfo>>>> = OnceLock::new();

const MAX_TTC_FACES: u32 = 64;
const MAX_SFNT_TABLES: u16 = 128;
const MAX_NAME_TABLE_BYTES: usize = 65_536;
const MAX_NAME_RECORDS: u16 = 512;
const MAX_FONT_DIR_DEPTH: usize = 3;

const BLOCKED_SYMBOL_FAMILIES: &[&str] = &[
    "apple braille",
    "apple color emoji",
    "apple symbols",
    "bookshelf symbol 7",
    "hololens mdl2 assets",
    "lastresort",
    "marlett",
    "ms outlook",
    "ms reference specialty",
    "mt extra",
    "noto color emoji",
    "segoe fluent icons",
    "segoe mdl2 assets",
    "segoe ui emoji",
    "segoe ui symbol",
    "symbol",
    "webdings",
    "wingdings",
    "wingdings 2",
    "wingdings 3",
];

fn read_u16_be(buf: &[u8], offset: usize) -> Option<u16> {
    let bytes = buf.get(offset..offset + 2)?;
    Some(u16::from_be_bytes([bytes[0], bytes[1]]))
}

fn read_u32_be(buf: &[u8], offset: usize) -> Option<u32> {
    let bytes = buf.get(offset..offset + 4)?;
    Some(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn sanitize_family_name(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(
                    c,
                    '"' | '\'' | ';' | '{' | '}' | '<' | '>' | '\\' | '/' | '`'
                )
        })
        .collect::<String>()
        .trim()
        .to_owned();
    if cleaned.is_empty() || cleaned.chars().count() > 96 {
        return None;
    }
    if cleaned.starts_with('.') || cleaned.starts_with('@') || cleaned.starts_with('#') {
        return None;
    }
    let lower = cleaned.to_ascii_lowercase();
    if BLOCKED_SYMBOL_FAMILIES.iter().any(|b| *b == lower) {
        return None;
    }
    Some(cleaned)
}

fn decode_name_bytes(platform_id: u16, encoding_id: u16, bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }
    match platform_id {
        // Unicode (0) or Windows Unicode BMP (3, 1) / UCS-4 (3, 10) -> UTF-16BE
        0 | 3 if platform_id == 0 || encoding_id == 1 || encoding_id == 10 => {
            if bytes.len() % 2 != 0 {
                return None;
            }
            let units: Vec<u16> = bytes
                .chunks_exact(2)
                .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                .collect();
            String::from_utf16(&units).ok()
        }
        // Macintosh Roman (1, 0) -> accept clean ASCII subset
        1 if encoding_id == 0 => {
            if bytes.iter().all(|b| (0x20..=0x7E).contains(b)) {
                String::from_utf8(bytes.to_vec()).ok()
            } else {
                None
            }
        }
        _ => None,
    }
}

fn is_cjk_language(platform_id: u16, lang_id: u16) -> bool {
    platform_id == 3 && matches!(lang_id, 0x0804 | 0x0404 | 0x0C04 | 0x1004 | 0x0411 | 0x0412)
}

fn is_english_language(platform_id: u16, lang_id: u16) -> bool {
    (platform_id == 3 && (lang_id == 0x0409 || lang_id == 0x0809))
        || (platform_id == 0)
        || (platform_id == 1 && lang_id == 0)
}

fn has_non_ascii(s: &str) -> bool {
    !s.is_ascii()
}

fn parse_name_table(buf: &[u8]) -> Option<SystemFontInfo> {
    let count = read_u16_be(buf, 2)?.min(MAX_NAME_RECORDS) as usize;
    let string_offset = read_u16_be(buf, 4)? as usize;
    if buf.len() < 6 {
        return None;
    }

    // Prefer nameID 16 (Typographic Family) over nameID 1 (Font Family)
    let mut en_typographic: Option<String> = None;
    let mut en_legacy: Option<String> = None;
    let mut cjk_typographic: Option<String> = None;
    let mut cjk_legacy: Option<String> = None;
    let mut any_typographic: Option<String> = None;
    let mut any_legacy: Option<String> = None;

    for i in 0..count {
        let rec_off = 6 + i * 12;
        if rec_off + 12 > buf.len() {
            break;
        }
        let platform_id = read_u16_be(buf, rec_off)?;
        let encoding_id = read_u16_be(buf, rec_off + 2)?;
        let lang_id = read_u16_be(buf, rec_off + 4)?;
        let name_id = read_u16_be(buf, rec_off + 6)?;
        if name_id != 1 && name_id != 16 {
            continue;
        }
        let str_len = read_u16_be(buf, rec_off + 8)? as usize;
        let str_rel = read_u16_be(buf, rec_off + 10)? as usize;
        let start = string_offset.checked_add(str_rel)?;
        let end = start.checked_add(str_len)?;
        let raw_slice = match buf.get(start..end) {
            Some(s) => s,
            None => continue,
        };
        let Some(decoded) = decode_name_bytes(platform_id, encoding_id, raw_slice) else {
            continue;
        };
        let Some(clean) = sanitize_family_name(&decoded) else {
            continue;
        };

        if name_id == 16 {
            if is_cjk_language(platform_id, lang_id) && has_non_ascii(&clean) {
                if cjk_typographic.is_none() {
                    cjk_typographic = Some(clean.clone());
                }
            } else if is_english_language(platform_id, lang_id) && !has_non_ascii(&clean) {
                if en_typographic.is_none() {
                    en_typographic = Some(clean.clone());
                }
            }
            if any_typographic.is_none() {
                any_typographic = Some(clean);
            }
        } else if name_id == 1 {
            if is_cjk_language(platform_id, lang_id) && has_non_ascii(&clean) {
                if cjk_legacy.is_none() {
                    cjk_legacy = Some(clean.clone());
                }
            } else if is_english_language(platform_id, lang_id) && !has_non_ascii(&clean) {
                if en_legacy.is_none() {
                    en_legacy = Some(clean.clone());
                }
            }
            if any_legacy.is_none() {
                any_legacy = Some(clean);
            }
        }
    }

    let primary = en_typographic
        .or(en_legacy)
        .or_else(|| cjk_typographic.clone())
        .or_else(|| cjk_legacy.clone())
        .or(any_typographic)
        .or(any_legacy)?;
    let localized = cjk_typographic
        .or(cjk_legacy)
        .filter(|loc| !loc.eq_ignore_ascii_case(&primary));

    Some(SystemFontInfo {
        family: primary,
        localized_name: localized,
    })
}

fn parse_single_sfnt<R: Read + Seek>(reader: &mut R, sfnt_offset: u64) -> Option<SystemFontInfo> {
    reader.seek(SeekFrom::Start(sfnt_offset)).ok()?;
    let mut head = [0u8; 12];
    reader.read_exact(&mut head).ok()?;
    let magic = &head[0..4];
    if magic != [0x00, 0x01, 0x00, 0x00]
        && magic != b"OTTO"
        && magic != b"true"
        && magic != b"typ1"
    {
        return None;
    }
    let num_tables = read_u16_be(&head, 4)?.min(MAX_SFNT_TABLES) as usize;
    let mut dir_buf = vec![0u8; num_tables * 16];
    reader.read_exact(&mut dir_buf).ok()?;

    let mut name_offset_len: Option<(u64, usize)> = None;
    for i in 0..num_tables {
        let entry = &dir_buf[i * 16..(i + 1) * 16];
        if &entry[0..4] == b"name" {
            let off = read_u32_be(entry, 8)? as u64;
            let len = (read_u32_be(entry, 12)? as usize).min(MAX_NAME_TABLE_BYTES);
            if len >= 6 {
                name_offset_len = Some((off, len));
            }
            break;
        }
    }

    let (name_off, name_len) = name_offset_len?;
    reader.seek(SeekFrom::Start(name_off)).ok()?;
    let mut name_buf = vec![0u8; name_len];
    reader.read_exact(&mut name_buf).ok()?;
    parse_name_table(&name_buf)
}

pub fn extract_font_families_from_reader<R: Read + Seek>(reader: &mut R) -> Vec<SystemFontInfo> {
    let mut magic = [0u8; 4];
    if reader.seek(SeekFrom::Start(0)).is_err() || reader.read_exact(&mut magic).is_err() {
        return Vec::new();
    }
    if &magic == b"ttcf" {
        let mut ttc_head = [0u8; 8];
        if reader.read_exact(&mut ttc_head).is_err() {
            return Vec::new();
        }
        let num_fonts = read_u32_be(&ttc_head, 4).unwrap_or(0).min(MAX_TTC_FACES) as usize;
        let mut offsets_buf = vec![0u8; num_fonts * 4];
        if reader.read_exact(&mut offsets_buf).is_err() {
            return Vec::new();
        }
        let mut out = Vec::new();
        for i in 0..num_fonts {
            if let Some(off) = read_u32_be(&offsets_buf, i * 4) {
                if let Some(info) = parse_single_sfnt(reader, off as u64) {
                    out.push(info);
                }
            }
        }
        out
    } else {
        parse_single_sfnt(reader, 0).into_iter().collect()
    }
}

fn is_supported_font_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "ttf" | "otf" | "ttc" | "otc"
            )
        })
        .unwrap_or(false)
}

fn collect_fonts_in_dir(
    dir: &Path,
    depth: usize,
    by_key: &mut BTreeMap<String, SystemFontInfo>,
) {
    if depth > MAX_FONT_DIR_DEPTH || !dir.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            collect_fonts_in_dir(&path, depth + 1, by_key);
        } else if ft.is_file() && is_supported_font_extension(&path) {
            let Ok(mut file) = File::open(&path) else {
                continue;
            };
            for item in extract_font_families_from_reader(&mut file) {
                let key = item.family.to_lowercase();
                by_key
                    .entry(key)
                    .and_modify(|existing| {
                        if existing.localized_name.is_none() && item.localized_name.is_some() {
                            existing.localized_name = item.localized_name.clone();
                        }
                    })
                    .or_insert(item);
            }
        }
    }
}

fn platform_font_directories() -> Vec<PathBuf> {
    let mut dirs = Vec::new();

    #[cfg(target_os = "windows")]
    {
        let sys_root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        dirs.push(sys_root.join("Fonts"));
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(
                PathBuf::from(local_app_data)
                    .join("Microsoft")
                    .join("Windows")
                    .join("Fonts"),
            );
        }
    }

    #[cfg(target_os = "macos")]
    {
        dirs.push(PathBuf::from("/System/Library/Fonts"));
        dirs.push(PathBuf::from("/System/Library/Fonts/Supplemental"));
        dirs.push(PathBuf::from("/Library/Fonts"));
        if let Some(home) = std::env::var_os("HOME") {
            dirs.push(PathBuf::from(home).join("Library").join("Fonts"));
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        dirs.push(PathBuf::from("/usr/share/fonts"));
        dirs.push(PathBuf::from("/usr/local/share/fonts"));
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
            dirs.push(PathBuf::from(xdg).join("fonts"));
        }
        if let Some(home) = std::env::var_os("HOME") {
            let home_pb = PathBuf::from(home);
            dirs.push(home_pb.join(".local").join("share").join("fonts"));
            dirs.push(home_pb.join(".fonts"));
        }
    }

    dirs
}

pub fn scan_system_fonts() -> Vec<SystemFontInfo> {
    let mut by_key: BTreeMap<String, SystemFontInfo> = BTreeMap::new();
    for dir in platform_font_directories() {
        collect_fonts_in_dir(&dir, 0, &mut by_key);
    }
    let mut list: Vec<SystemFontInfo> = by_key.into_values().collect();
    list.sort_by(|a, b| {
        let a_cjk = a.localized_name.is_some();
        let b_cjk = b.localized_name.is_some();
        b_cjk
            .cmp(&a_cjk)
            .then_with(|| a.family.to_lowercase().cmp(&b.family.to_lowercase()))
    });
    list
}

#[tauri::command]
pub fn list_system_fonts(refresh: Option<bool>) -> Vec<SystemFontInfo> {
    let cache = SYSTEM_FONTS_CACHE.get_or_init(|| Mutex::new(None));
    if !refresh.unwrap_or(false) {
        if let Ok(guard) = cache.lock() {
            if let Some(cached) = guard.as_ref() {
                return cached.clone();
            }
        }
    }
    let scanned = scan_system_fonts();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(scanned.clone());
    }
    scanned
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn encode_utf16be(text: &str) -> Vec<u8> {
        let mut out = Vec::new();
        for u in text.encode_utf16() {
            out.extend_from_slice(&u.to_be_bytes());
        }
        out
    }

    fn build_synthetic_sfnt(
        base_offset: u32,
        records: &[(u16, u16, u16, u16, Vec<u8>)],
    ) -> Vec<u8> {
        // Build `name` table
        let count = records.len() as u16;
        let string_offset = 6 + (records.len() * 12);
        let mut name_table = Vec::new();
        name_table.extend_from_slice(&0u16.to_be_bytes()); // format
        name_table.extend_from_slice(&count.to_be_bytes());
        name_table.extend_from_slice(&(string_offset as u16).to_be_bytes());

        let mut pool = Vec::new();
        for (platform_id, encoding_id, lang_id, name_id, bytes) in records {
            let rel_off = pool.len() as u16;
            let len = bytes.len() as u16;
            name_table.extend_from_slice(&platform_id.to_be_bytes());
            name_table.extend_from_slice(&encoding_id.to_be_bytes());
            name_table.extend_from_slice(&lang_id.to_be_bytes());
            name_table.extend_from_slice(&name_id.to_be_bytes());
            name_table.extend_from_slice(&len.to_be_bytes());
            name_table.extend_from_slice(&rel_off.to_be_bytes());
            pool.extend_from_slice(bytes);
        }
        name_table.extend_from_slice(&pool);

        // Single-table SFNT (`0x00010000`, numTables = 1)
        let mut sfnt = Vec::new();
        sfnt.extend_from_slice(&[0x00, 0x01, 0x00, 0x00]);
        sfnt.extend_from_slice(&1u16.to_be_bytes());
        sfnt.extend_from_slice(&[0u8; 6]); // searchRange, entrySelector, rangeShift

        let table_offset = base_offset + (12 + 16) as u32;
        let table_len = name_table.len() as u32;
        sfnt.extend_from_slice(b"name");
        sfnt.extend_from_slice(&0u32.to_be_bytes());
        sfnt.extend_from_slice(&table_offset.to_be_bytes());
        sfnt.extend_from_slice(&table_len.to_be_bytes());
        sfnt.extend_from_slice(&name_table);
        sfnt
    }

    #[test]
    fn parses_sfnt_english_and_localized_cjk_names_and_filters_symbols() {
        let sfnt = build_synthetic_sfnt(
            0,
            &[
                (3, 1, 0x0409, 1, encode_utf16be("LXGW WenKai Medium")),
                (3, 1, 0x0409, 16, encode_utf16be("LXGW WenKai")),
                (3, 1, 0x0804, 16, encode_utf16be("霞鹜文楷")),
            ],
        );
        let parsed = extract_font_families_from_reader(&mut Cursor::new(sfnt));
        assert_eq!(
            parsed,
            vec![SystemFontInfo {
                family: "LXGW WenKai".to_owned(),
                localized_name: Some("霞鹜文楷".to_owned()),
            }]
        );

        // Private dot-prefixed and dingbat symbol fonts are rejected
        let dot_sfnt =
            build_synthetic_sfnt(0, &[(3, 1, 0x0409, 1, encode_utf16be(".SFNS-Regular"))]);
        assert!(extract_font_families_from_reader(&mut Cursor::new(dot_sfnt)).is_empty());

        let sym_sfnt =
            build_synthetic_sfnt(0, &[(3, 1, 0x0409, 1, encode_utf16be("Wingdings"))]);
        assert!(extract_font_families_from_reader(&mut Cursor::new(sym_sfnt)).is_empty());
    }

    #[test]
    fn parses_ttc_collection_with_multiple_faces() {
        // TTC header: "ttcf" (4) + version 1.0 (4) + numFonts=2 (4) + offset0 (4) + offset1 (4) = 20 bytes
        let off_a = 20u32;
        let face_a = build_synthetic_sfnt(
            off_a,
            &[
                (3, 1, 0x0409, 1, encode_utf16be("Microsoft YaHei")),
                (3, 1, 0x0804, 1, encode_utf16be("微软雅黑")),
            ],
        );
        let off_b = off_a + (face_a.len() as u32);
        let face_b = build_synthetic_sfnt(
            off_b,
            &[(3, 1, 0x0409, 1, encode_utf16be("Microsoft YaHei UI"))],
        );
        let mut ttc = Vec::new();
        ttc.extend_from_slice(b"ttcf");
        ttc.extend_from_slice(&[0x00, 0x01, 0x00, 0x00]);
        ttc.extend_from_slice(&2u32.to_be_bytes());
        ttc.extend_from_slice(&off_a.to_be_bytes());
        ttc.extend_from_slice(&off_b.to_be_bytes());
        ttc.extend_from_slice(&face_a);
        ttc.extend_from_slice(&face_b);

        let parsed = extract_font_families_from_reader(&mut Cursor::new(ttc));
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].family, "Microsoft YaHei");
        assert_eq!(parsed[0].localized_name.as_deref(), Some("微软雅黑"));
        assert_eq!(parsed[1].family, "Microsoft YaHei UI");
        assert_eq!(parsed[1].localized_name, None);
    }

    #[test]
    fn sanitize_family_name_strips_css_injection_chars() {
        assert_eq!(
            sanitize_family_name("JetBrains Mono\"; body { color: red }"),
            Some("JetBrains Mono body  color: red".to_owned())
        );
        assert_eq!(sanitize_family_name("@SimSun"), None);
        assert_eq!(sanitize_family_name("Webdings"), None);
    }

    #[test]
    fn host_system_font_scan_completes_cleanly_and_caches() {
        let first = list_system_fonts(Some(true));
        let second = list_system_fonts(Some(false));
        assert_eq!(first, second);
        for item in &first {
            assert!(!item.family.is_empty());
            assert!(!item.family.starts_with('.'));
            assert!(!item.family.starts_with('@'));
        }
        #[cfg(target_os = "windows")]
        if Path::new(r"C:\Windows\Fonts").is_dir() {
            assert!(!first.is_empty(), "expected installed fonts on Windows host");
        }
    }
}
