use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use dashmap::DashMap;
use futures_util::StreamExt;
use lofty::config::WriteOptions;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::prelude::*;
use lofty::probe::Probe;
use lofty::config::ParseOptions;
use lofty::file::AudioFile;
use lofty::mp4::{Mp4Codec, Mp4File};
use lofty::tag::{ItemKey, ItemValue, Tag, TagItem, TagType};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use md5::Md5;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio_util::sync::CancellationToken;
use walkdir::WalkDir;

use crate::http::HttpState;

const AUDIO_EXTENSIONS: [&str; 16] = [
    "flac", "mp3", "wav", "m4a", "aac", "ogg", "opus", "alac", "dsf", "dff", "dsd", "aiff",
    "aif", "ac3", "eac3", "mp4",
];

const CLOUD_UPLOAD_EXTENSIONS: [&str; 9] = [
    "mp3", "flac", "wav", "m4a", "aac", "ogg", "ape", "wma", "opus",
];

pub const MAX_CLOUD_UPLOAD_BYTES: u64 = 100 * 1024 * 1024;
const MAX_UPLOAD_SLICE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadAudioProbeResult {
    pub path: String,
    pub file_name: String,
    pub ext: String,
    pub size_bytes: u64,
    pub md5: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: u64,
    pub bitrate_kbps: u32,
    pub too_large: bool,
    pub supported: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSliceBase64Result {
    pub base64: String,
    pub bytes_read: usize,
    pub eof: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanUploadFolderResult {
    pub paths: Vec<String>,
    pub skipped_too_large: usize,
    pub skipped_unsupported: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAudioScanOptions {
    pub min_duration_sec: Option<u64>,
    pub limit: Option<usize>,
    pub include_folders: Option<Vec<String>>,
    pub exclude_folders: Option<Vec<String>>,
    pub exclude_recordings: Option<bool>,
    pub saf_tree_uris: Option<Vec<String>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAudioTrackInfo {
    pub id: String,
    pub content_uri: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration: u64,
    pub size_bytes: u64,
    pub file_name: String,
    pub folder: String,
    pub relative_path: String,
    pub mime_type: String,
    pub format: String,
    pub date_added: u64,
    pub cover_file_path: Option<String>,
    pub cover_data_url: Option<String>,
    /// iTunes Store purchase atoms present (see ItunesMarkers). Boolean
    /// only — account atom values are never exposed.
    pub is_itunes_purchase: bool,
    /// Explicit Apple Digital Master marker atom present in the file.
    /// Never inferred from purchase atoms; normally false.
    pub is_apple_digital_master: bool,
    /// Actual stream codec (e.g. ALAC vs AAC inside .m4a) when probed.
    pub codec: Option<String>,
    /// Source bit depth when the format carries one (None for AAC etc.).
    pub bit_depth: Option<u32>,
    pub sample_rate: Option<u32>,
    /// Dolby Atmos only with dec3 JOC evidence; plain E-AC-3 is false.
    pub is_dolby_atmos: bool,
    /// Honest surround spec, e.g. "E-AC-3 · 5.1" / "E-AC-3 JOC · 5.1".
    pub dolby_atmos_spec: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAudioFolderInfo {
    pub name: String,
    pub path: String,
    pub count: usize,
    pub is_recording_like: bool,
    pub is_recommended_music: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAudioScanResult {
    pub granted: bool,
    pub tracks: Vec<LocalAudioTrackInfo>,
    pub total: usize,
    pub folders: Vec<LocalAudioFolderInfo>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedLocalFolderResult {
    pub cancelled: bool,
    pub tree_uri: Option<String>,
    pub path: Option<String>,
    pub label: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedLocalFilesResult {
    pub cancelled: bool,
    pub paths: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadAudioFileOptions {
    pub task_id: String,
    pub url: String,
    pub headers: Option<HashMap<String, String>>,
    pub base_file_name: String,
    pub ext: String,
    pub subfolder: Option<String>,
    pub saf_tree_uri: Option<String>,
    pub skip_existing: Option<bool>,
    pub embed_tags: Option<bool>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub cover_url: Option<String>,
    pub lyrics_text: Option<String>,
    pub write_lrc: Option<bool>,
    pub lrc_content: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadAudioFileResult {
    pub skipped: bool,
    pub saved_path: String,
    pub content_uri: String,
    pub bytes_written: u64,
    pub tagged: bool,
    pub lrc_written: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDownloadProgressEvent {
    pub task_id: String,
    pub received_bytes: u64,
    pub total_bytes: u64,
    pub speed_bytes_per_sec: u64,
    pub stage: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelResult {
    pub cancelled: bool,
}

pub struct DownloadState {
    tasks: DashMap<String, CancellationToken>,
}

impl DownloadState {
    pub fn new() -> Self {
        Self {
            tasks: DashMap::new(),
        }
    }

    pub fn cancel(&self, task_id: &str) -> bool {
        if let Some((_, token)) = self.tasks.remove(task_id) {
            token.cancel();
            true
        } else {
            false
        }
    }
}

pub fn sanitize_file_name(input: &str) -> String {
    let invalid = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
    let cleaned: String = input
        .chars()
        .map(|c| if invalid.contains(&c) || c.is_control() { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "MELUNE_Track".to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "flac" => "audio/flac",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" | "alac" | "mp4" => "audio/mp4",
        "aac" => "audio/aac",
        "aiff" | "aif" => "audio/aiff",
        "ac3" => "audio/ac3",
        "eac3" => "audio/eac3",
        "ogg" => "audio/ogg",
        "opus" => "audio/opus",
        "dsf" | "dsd" => "audio/dsf",
        "dff" => "audio/dff",
        _ => "application/octet-stream",
    }
}

/// True only when lofty's MP4-specific properties positively identify an
/// ALAC stream inside an `.m4a` / `.mp4` container. The generic
/// `TaggedFile::properties()` (FileProperties) does not carry a codec, so
/// this re-reads the file as `Mp4File`; any failure means "unknown" and the
/// caller keeps the honest container label instead of guessing.
fn mp4_container_codec(path: &Path) -> Option<Mp4Codec> {
    let mut file = File::open(path).ok()?;
    Mp4File::read_from(&mut file, ParseOptions::new())
        .ok()
        .map(|mp4| *mp4.properties().codec())
}

fn mp4_container_is_alac(path: &Path) -> bool {
    matches!(mp4_container_codec(path), Some(Mp4Codec::ALAC))
}

/// Actual codec label for badge/spec use: MP4-family files report the
/// stream codec (ALAC vs AAC) when lofty can identify it, other formats
/// fall back to the honest format label.
fn codec_label_for_ext(ext: &str, path: &Path) -> String {
    match ext {
        "m4a" | "mp4" | "alac" => {
            if let Some(dolby) = crate::audio::decoder::probe_mp4_dolby(path) {
                return dolby.codec.to_string();
            }
            match mp4_container_codec(path) {
                Some(Mp4Codec::ALAC) => "ALAC".to_string(),
                Some(Mp4Codec::AAC) => "AAC".to_string(),
                _ => format_label_for_ext(ext, path),
            }
        }
        _ => format_label_for_ext(ext, path),
    }
}

/// Honest display label for a local file: container extension by default,
/// upgraded to ALAC only on positive codec identification (see above).
fn format_label_for_ext(ext: &str, path: &Path) -> String {
    if crate::audio::dsd::is_dsd_extension(ext) {
        return "DSD".to_string();
    }
    match ext {
        "m4a" | "mp4" if mp4_container_is_alac(path) => "ALAC".to_string(),
        "aif" | "aiff" => "AIFF".to_string(),
        "eac3" => "E-AC3".to_string(),
        _ => ext.to_uppercase(),
    }
}

/// iTunes Store purchase markers found in an MP4/M4A `ilst`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ItunesMarkers {
    /// True when store-purchase atoms are present (cnID/atID/plID/sfID/
    /// apID/akID/purd). This proves the file came from the iTunes Store —
    /// nothing more. In particular it does NOT prove Apple Digital Master
    /// mastering: `isMasteredForItunes` is an Apple Music Catalog API
    /// field, and no ADM-specific file atom is publicly documented.
    pub is_itunes_purchase: bool,
    /// True only when an explicit Apple Digital Master / Mastered for
    /// iTunes marker atom is present in the file itself. Never inferred
    /// from AAC + purchase atoms.
    pub is_apple_digital_master: bool,
}

/// Atom types the iTunes Store writes into purchased files. `©too`
/// (encoder) is deliberately absent: any iTunes/ffmpeg-encoded rip carries
/// it, so it proves encoding tool, not purchase. Account-bearing atoms
/// (apID/ownr) are matched by type only — their values are never read,
/// returned, logged, or uploaded.
const ITUNES_PURCHASE_ATOMS: [&[u8; 4]; 7] = [
    b"cnID", b"atID", b"plID", b"sfID", b"apID", b"akID", b"purd",
];

fn mp4_box_header(bytes: &[u8], pos: usize, end: usize) -> Option<(usize, usize, [u8; 4])> {
    if pos + 8 > end || pos + 8 > bytes.len() {
        return None;
    }
    let size32 = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]);
    let mut typ = [0u8; 4];
    typ.copy_from_slice(&bytes[pos + 4..pos + 8]);
    let (header_len, size) = match size32 {
        0 => (8, end - pos),
        1 => {
            if pos + 16 > end {
                return None;
            }
            let size64 = u64::from_be_bytes([
                bytes[pos + 8],
                bytes[pos + 9],
                bytes[pos + 10],
                bytes[pos + 11],
                bytes[pos + 12],
                bytes[pos + 13],
                bytes[pos + 14],
                bytes[pos + 15],
            ]);
            (16, usize::try_from(size64).ok()?)
        }
        n => (8, n as usize),
    };
    if size < header_len || pos + size > end {
        return None;
    }
    Some((header_len, size, typ))
}

/// Scans one `ilst` box body for purchase / ADM marker atoms. Freeform
/// `----` atoms are inspected by mean/name only (e.g. mean
/// `com.apple.iTunes`); iTunSMPB/iTunNORM-style names are gapless/volume
/// data present in ordinary rips too, so they never count as purchase.
fn scan_ilst_for_itunes_markers(bytes: &[u8], start: usize, end: usize) -> ItunesMarkers {
    let mut markers = ItunesMarkers::default();
    let mut pos = start;
    while let Some((header_len, size, typ)) = mp4_box_header(bytes, pos, end) {
        let body = pos + header_len;
        let atom_end = pos + size;
        if ITUNES_PURCHASE_ATOMS.contains(&&typ) {
            markers.is_itunes_purchase = true;
        } else if &typ == b"----" {
            // Freeform: 'mean' + 'name' sub-atoms (version/flags + text).
            let mut sub = body;
            let mut mean = String::new();
            let mut name = String::new();
            while let Some((sub_header, sub_size, sub_type)) =
                mp4_box_header(bytes, sub, atom_end)
            {
                let text_start = sub + sub_header + 4; // skip version/flags
                let text_end = sub + sub_size;
                if text_start <= text_end && text_end <= bytes.len() {
                    let text =
                        String::from_utf8_lossy(&bytes[text_start..text_end]).to_lowercase();
                    match &sub_type {
                        b"mean" => mean = text,
                        b"name" => name = text,
                        _ => {}
                    }
                }
                sub += sub_size;
            }
            let squashed: String = name.chars().filter(|c| c.is_alphanumeric()).collect();
            if squashed.contains("appledigitalmaster")
                || squashed.contains("masteredforitunes")
                || squashed.contains("ismasteredforitunes")
            {
                markers.is_apple_digital_master = true;
            }
            let _ = mean; // com.apple.iTunes mean alone proves nothing
        }
        pos += size;
    }
    markers
}

/// Walks moov/udta/meta/ilst in an in-memory MP4 (head or whole file).
fn scan_mp4_bytes_for_itunes_markers(bytes: &[u8]) -> ItunesMarkers {
    fn walk(bytes: &[u8], start: usize, end: usize, depth: usize) -> ItunesMarkers {
        let mut markers = ItunesMarkers::default();
        if depth > 6 {
            return markers;
        }
        let mut pos = start;
        while let Some((header_len, size, typ)) = mp4_box_header(bytes, pos, end) {
            let body = pos + header_len;
            let atom_end = pos + size;
            let found = match &typ {
                b"moov" | b"udta" => walk(bytes, body, atom_end, depth + 1),
                // meta carries 4 bytes of version/flags before its children.
                b"meta" if body + 4 <= atom_end => walk(bytes, body + 4, atom_end, depth + 1),
                b"ilst" => scan_ilst_for_itunes_markers(bytes, body, atom_end),
                _ => ItunesMarkers::default(),
            };
            markers.is_itunes_purchase |= found.is_itunes_purchase;
            markers.is_apple_digital_master |= found.is_apple_digital_master;
            pos += size;
        }
        markers
    }
    walk(bytes, 0, bytes.len(), 0)
}

/// Detects iTunes purchase / ADM markers in a local MP4-family file by
/// reading only the `moov` box (capped), wherever it sits in the file.
/// Any failure yields the default (no markers) rather than a guess.
fn detect_itunes_markers(path: &Path) -> ItunesMarkers {
    const MOOV_CAP_BYTES: u64 = 32 * 1024 * 1024;
    let Ok(mut file) = File::open(path) else {
        return ItunesMarkers::default();
    };
    let Ok(file_len) = file.metadata().map(|m| m.len()) else {
        return ItunesMarkers::default();
    };
    let mut pos: u64 = 0;
    for _ in 0..64 {
        if pos + 8 > file_len {
            break;
        }
        let mut header = [0u8; 16];
        if file.seek(SeekFrom::Start(pos)).is_err() {
            break;
        }
        let read = file.read(&mut header).unwrap_or(0);
        if read < 8 {
            break;
        }
        let size32 = u32::from_be_bytes([header[0], header[1], header[2], header[3]]);
        let typ = &header[4..8];
        let size: u64 = match size32 {
            0 => file_len - pos,
            1 if read >= 16 => u64::from_be_bytes([
                header[8], header[9], header[10], header[11], header[12], header[13], header[14],
                header[15],
            ]),
            1 => break,
            n => n as u64,
        };
        if size < 8 {
            break;
        }
        if typ == b"moov" {
            if size > MOOV_CAP_BYTES {
                break;
            }
            let mut moov = vec![0u8; size as usize];
            if file.seek(SeekFrom::Start(pos)).is_err()
                || file.read_exact(&mut moov).is_err()
            {
                break;
            }
            return scan_mp4_bytes_for_itunes_markers(&moov);
        }
        pos += size;
    }
    ItunesMarkers::default()
}

/// Purchase/ADM markers only exist in MP4-family containers; skip the
/// extra file read for every other format during scans.
fn itunes_markers_for_ext(ext: &str, path: &Path) -> ItunesMarkers {
    match ext {
        "m4a" | "mp4" | "alac" => detect_itunes_markers(path),
        _ => ItunesMarkers::default(),
    }
}

fn is_recording_folder(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.contains("record")
        || lower.contains("录音") || lower.contains("錄音")
        || lower.contains("voice")
        || lower.contains("wechat")
        || lower.contains("callrec")
}

fn sha256_short(input: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input);
    let out = hasher.finalize();
    hex::encode(&out[..12])
}

fn resolve_scan_roots(options: &LocalAudioScanOptions) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let mut seen = HashSet::new();

    if let Some(uris) = &options.saf_tree_uris {
        for raw in uris {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let p = PathBuf::from(trimmed);
            if p.exists() && seen.insert(p.clone()) {
                roots.push(p);
            }
        }
    }

    if roots.is_empty() {
        if let Some(music_dir) = dirs::audio_dir() {
            if music_dir.exists() && seen.insert(music_dir.clone()) {
                roots.push(music_dir);
            }
        }
    }
    roots
}

const MAX_INLINE_COVER_BYTES: usize = 220 * 1024;
const MAX_READ_COVER_BYTES: usize = 4 * 1024 * 1024;

fn image_mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext.to_lowercase().as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

fn encode_cover_data_url(bytes: &[u8], mime: &str) -> Option<String> {
    if bytes.is_empty() || bytes.len() > MAX_READ_COVER_BYTES {
        return None;
    }
    Some(format!("data:{mime};base64,{}", BASE64.encode(bytes)))
}

pub fn read_cover_file_as_data_url(path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let ext = path.extension().and_then(|e| e.to_str())?;
    let mime = image_mime_for_ext(ext)?;
    let meta = fs::metadata(path).ok()?;
    if meta.len() == 0 || meta.len() as usize > MAX_READ_COVER_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    encode_cover_data_url(&bytes, mime)
}

/// Persists an embedded cover into the hash-addressed cache dir and returns
/// `(cover_file_path, inline_data_url)`.
///
/// A cached file is only reused when it exists, is a regular file, and has
/// exactly the expected length — empty/truncated leftovers from an
/// interrupted write are rewritten instead of being trusted forever. The
/// write result is checked (and re-verified by length); on any failure no
/// path is handed back, and the cover is returned as an inline data URL
/// instead (up to the 4 MB `encode_cover_data_url` cap) so the frontend
/// still has art to show.
fn persist_embedded_cover(
    data: &[u8],
    ext: &str,
    mime: &str,
    cover_cache_dir: &Path,
) -> (Option<String>, Option<String>) {
    if data.is_empty() {
        return (None, None);
    }
    let hash = sha256_short(data);
    let out_path = cover_cache_dir.join(format!("{hash}.{ext}"));
    let cache_file_intact = |path: &Path| {
        fs::metadata(path)
            .map(|meta| meta.is_file() && meta.len() == data.len() as u64)
            .unwrap_or(false)
    };
    let written = cache_file_intact(&out_path)
        || (fs::create_dir_all(cover_cache_dir).is_ok()
            && fs::write(&out_path, data).is_ok()
            && cache_file_intact(&out_path));
    if written {
        let inline = if data.len() <= MAX_INLINE_COVER_BYTES {
            encode_cover_data_url(data, mime)
        } else {
            None
        };
        (Some(out_path.to_string_lossy().to_string()), inline)
    } else {
        (None, encode_cover_data_url(data, mime))
    }
}

fn extract_embedded_cover_all_tags(
    tagged: &lofty::file::TaggedFile,
    cover_cache_dir: &Path,
) -> (Option<String>, Option<String>) {
    // Prioritize CoverFront across ALL tags (VorbisComments, ID3v2, MP4, APE, etc.)
    let mut chosen: Option<&Picture> = None;
    for tag in tagged.tags() {
        for pic in tag.pictures() {
            if pic.data().is_empty() {
                continue;
            }
            if pic.pic_type() == PictureType::CoverFront {
                chosen = Some(pic);
                break;
            }
            if chosen.is_none() {
                chosen = Some(pic);
            }
        }
        if chosen.map(|p| p.pic_type() == PictureType::CoverFront).unwrap_or(false) {
            break;
        }
    }

    let Some(pic) = chosen else {
        return (None, None);
    };

    let (ext, mime) = match pic.mime_type() {
        Some(MimeType::Png) => ("png", "image/png"),
        Some(MimeType::Unknown(s)) if s.to_lowercase().contains("webp") => ("webp", "image/webp"),
        _ => ("jpg", "image/jpeg"),
    };
    persist_embedded_cover(pic.data(), ext, mime, cover_cache_dir)
}

fn find_sidecar_cover(audio_path: &Path) -> (Option<String>, Option<String>) {
    let Some(parent) = audio_path.parent() else {
        return (None, None);
    };
    let stem = audio_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();

    let mut base_names: Vec<String> = Vec::with_capacity(6);
    if !stem.is_empty() {
        base_names.push(stem.to_string());
    }
    for name in ["cover", "folder", "front", "album", "artwork"] {
        base_names.push(name.to_string());
    }

    for base in &base_names {
        for ext in ["jpg", "jpeg", "png", "webp"] {
            let candidate = parent.join(format!("{base}.{ext}"));
            if candidate.is_file() {
                if let Ok(meta) = fs::metadata(&candidate) {
                    if meta.len() > 0 && meta.len() as usize <= MAX_READ_COVER_BYTES {
                        let inline = if meta.len() as usize <= MAX_INLINE_COVER_BYTES {
                            read_cover_file_as_data_url(&candidate)
                        } else {
                            None
                        };
                        return (Some(candidate.to_string_lossy().to_string()), inline);
                    }
                }
            }
        }
    }
    (None, None)
}

fn probe_single_audio_file(path: &Path, cover_cache_dir: &Path) -> Option<LocalAudioTrackInfo> {
    if !path.is_file() {
        return None;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    if !AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        return None;
    }
    let meta = fs::metadata(path).ok()?;
    let size_bytes = meta.len();
    let date_added = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| file_name.clone());
    let folder_name = path
        .parent()
        .and_then(|p| p.file_name())
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Local".to_string());

    let mut title = stem;
    let mut artist = String::new();
    let mut album = String::new();
    let mut duration = 0u64;
    let mut bit_depth: Option<u32> = None;
    let mut sample_rate: Option<u32> = None;
    let mut cover_file_path = None;
    let mut cover_data_url = None;

    if crate::audio::dsd::is_dsd_extension(&ext) {
        if let Some(dsd_meta) = crate::audio::dsd::probe_dsd_metadata(path) {
            duration = dsd_meta.duration_sec;
            if let Some(t) = dsd_meta.title {
                title = t;
            }
            if let Some(a) = dsd_meta.artist {
                artist = a;
            }
            if let Some(al) = dsd_meta.album {
                album = al;
            }
            if let Some(pic_bytes) = dsd_meta.cover_bytes {
                let mime = dsd_meta.cover_mime.as_deref().unwrap_or("image/jpeg");
                let h = sha256_short(&pic_bytes);
                cover_file_path = crate::audio::dsd::write_dsd_cover_to_cache(
                    &pic_bytes,
                    mime,
                    &cover_cache_dir,
                    &h,
                );
                if pic_bytes.len() <= MAX_INLINE_COVER_BYTES {
                    cover_data_url = encode_cover_data_url(&pic_bytes, mime);
                }
            }
        }
    } else if let Ok(tagged) = Probe::open(path).and_then(|p| p.read()) {
        duration = tagged.properties().duration().as_secs();
        bit_depth = tagged.properties().bit_depth().map(|b| b as u32);
        sample_rate = tagged.properties().sample_rate();
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(t) = tag.title() {
                if !t.trim().is_empty() {
                    title = t.trim().to_string();
                }
            }
            if let Some(a) = tag.artist() {
                artist = a.trim().to_string();
            }
            if let Some(al) = tag.album() {
                album = al.trim().to_string();
            }
        }
        let (embedded_path, embedded_data) = extract_embedded_cover_all_tags(&tagged, cover_cache_dir);
        cover_file_path = embedded_path;
        cover_data_url = embedded_data;
    }

    if cover_file_path.is_none() {
        let (sidecar_path, sidecar_data) = find_sidecar_cover(path);
        cover_file_path = sidecar_path;
        cover_data_url = sidecar_data;
    }

    let full_path = path.to_string_lossy().to_string();
    let uri = format!("file://{}", full_path.replace('\\', "/"));
    let id = format!("local_{}", sha256_short(full_path.as_bytes()));

    let itunes_markers = itunes_markers_for_ext(&ext, path);
    let dolby_info = match ext.as_str() {
        "m4a" | "mp4" => crate::audio::decoder::probe_mp4_dolby(path),
        _ => None,
    };
    Some(LocalAudioTrackInfo {
        id,
        content_uri: uri,
        title,
        artist,
        album,
        duration,
        size_bytes,
        file_name,
        folder: folder_name,
        relative_path: full_path,
        mime_type: mime_for_ext(&ext).to_string(),
        format: format_label_for_ext(&ext, path),
        date_added,
        cover_file_path,
        cover_data_url,
        is_itunes_purchase: itunes_markers.is_itunes_purchase,
        is_apple_digital_master: itunes_markers.is_apple_digital_master,
        codec: Some(codec_label_for_ext(&ext, path)),
        bit_depth,
        sample_rate,
        is_dolby_atmos: dolby_info.as_ref().map(|d| d.is_dolby_atmos).unwrap_or(false),
        dolby_atmos_spec: dolby_info.map(|d| d.spec),
    })
}

#[tauri::command]
pub fn echo_sys_read_cover_data_url(path: String) -> Option<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return None;
    }
    read_cover_file_as_data_url(Path::new(trimmed))
}

#[tauri::command]
pub async fn echo_sys_pick_audio_folder(app: AppHandle) -> Result<PickedLocalFolderResult, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    let picked = rx.await.map_err(|_| "Folder dialog closed".to_string())?;
    match picked {
        Some(path) => {
            let full = path.to_string();
            let label = Path::new(&full)
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| full.clone());
            Ok(PickedLocalFolderResult {
                cancelled: false,
                tree_uri: Some(full.clone()),
                path: Some(full),
                label: Some(label),
            })
        }
        None => Ok(PickedLocalFolderResult {
            cancelled: true,
            tree_uri: None,
            path: None,
            label: None,
        }),
    }
}

#[tauri::command]
pub async fn echo_sys_pick_audio_files(app: AppHandle) -> Result<PickedLocalFilesResult, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("音訊檔案", &AUDIO_EXTENSIONS)
        .pick_files(move |files| {
            let _ = tx.send(files);
        });
    let picked = rx.await.map_err(|_| "File dialog closed".to_string())?;
    match picked {
        Some(files) if !files.is_empty() => Ok(PickedLocalFilesResult {
            cancelled: false,
            paths: files.into_iter().map(|p| p.to_string()).collect(),
        }),
        _ => Ok(PickedLocalFilesResult {
            cancelled: true,
            paths: Vec::new(),
        }),
    }
}

#[tauri::command]
pub async fn echo_sys_probe_local_audio_paths(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<LocalAudioTrackInfo>, String> {
    let cover_cache_dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("melune"))
        .join("local_covers");

    tokio::task::spawn_blocking(move || {
        let mut tracks = Vec::new();
        let mut seen = HashSet::new();
        for raw in paths {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let p = PathBuf::from(trimmed);
            if p.is_dir() {
                for entry in WalkDir::new(&p).follow_links(false).into_iter().flatten() {
                    if tracks.len() >= 1000 {
                        break;
                    }
                    let ep = entry.path();
                    if !ep.is_file() {
                        continue;
                    }
                    let key = ep.to_string_lossy().to_lowercase();
                    if !seen.insert(key) {
                        continue;
                    }
                    if let Some(info) = probe_single_audio_file(ep, &cover_cache_dir) {
                        tracks.push(info);
                    }
                }
            } else if p.is_file() {
                let key = p.to_string_lossy().to_lowercase();
                if seen.insert(key) {
                    if let Some(info) = probe_single_audio_file(&p, &cover_cache_dir) {
                        tracks.push(info);
                    }
                }
            }
        }
        Ok(tracks)
    })
    .await
    .map_err(|e| format!("Probe local audio failed: {e}"))?
}

#[tauri::command]
pub async fn echo_sys_import_dropped_audio(
    app: AppHandle,
    file_name: String,
    data_base64: String,
) -> Result<LocalAudioTrackInfo, String> {
    let ext = Path::new(&file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    if !AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("不支援的音訊格式: .{ext}"));
    }

    let cache_root = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("melune"));
    let drop_dir = cache_root.join("dropped_audio");
    let cover_cache_dir = cache_root.join("local_covers");

    tokio::task::spawn_blocking(move || {
        let bytes = BASE64
            .decode(data_base64.trim())
            .map_err(|e| format!("音訊資料解碼失敗: {e}"))?;
        if bytes.is_empty() {
            return Err("音訊檔案為空".to_string());
        }
        fs::create_dir_all(&drop_dir).map_err(|e| format!("建立臨時音訊目錄失敗: {e}"))?;
        let hash = sha256_short(&bytes);
        let safe_name = sanitize_file_name(&file_name);
        let target_path = drop_dir.join(format!("{hash}_{safe_name}"));
        if !target_path.exists() {
            fs::write(&target_path, &bytes).map_err(|e| format!("寫入拖拽音訊失敗: {e}"))?;
        }
        let mut info = probe_single_audio_file(&target_path, &cover_cache_dir)
            .ok_or_else(|| "無法解析該音訊檔案的後設資料".to_string())?;
        // Preserve original file name / clean stem when tags are missing
        let orig_stem = Path::new(&file_name)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        if info.title.starts_with(&format!("{hash}_")) && !orig_stem.is_empty() {
            info.title = orig_stem;
        }
        info.file_name = file_name;
        info.folder = "拖入播放".to_string();
        Ok(info)
    })
    .await
    .map_err(|e| format!("匯入拖拽音訊失敗: {e}"))?
}

#[tauri::command]
pub async fn echo_sys_scan_local_audio(
    app: AppHandle,
    options: Option<LocalAudioScanOptions>,
) -> Result<LocalAudioScanResult, String> {
    let opts = options.unwrap_or(LocalAudioScanOptions {
        min_duration_sec: Some(15),
        limit: Some(2500),
        include_folders: None,
        exclude_folders: None,
        exclude_recordings: Some(true),
        saf_tree_uris: None,
    });

    let cover_cache_dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("melune"))
        .join("local_covers");

    tokio::task::spawn_blocking(move || {
        let roots = resolve_scan_roots(&opts);
        let min_dur = opts.min_duration_sec.unwrap_or(10);
        let limit = opts.limit.unwrap_or(2500).clamp(50, 10_000);
        let exclude_rec = opts.exclude_recordings.unwrap_or(true);

        let include_set: HashSet<String> = opts
            .include_folders
            .unwrap_or_default()
            .into_iter()
            .map(|s| s.to_lowercase())
            .collect();
        let exclude_set: HashSet<String> = opts
            .exclude_folders
            .unwrap_or_default()
            .into_iter()
            .map(|s| s.to_lowercase())
            .collect();

        let mut tracks = Vec::new();
        let mut folder_counts: HashMap<String, (String, usize)> = HashMap::new();

        for root in roots {
            for entry in WalkDir::new(&root).follow_links(false).into_iter().flatten() {
                if tracks.len() >= limit {
                    break;
                }
                if !entry.file_type().is_file() {
                    continue;
                }
                let path = entry.path();
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_lowercase())
                    .unwrap_or_default();
                if !AUDIO_EXTENSIONS.contains(&ext.as_str()) {
                    continue;
                }

                let parent = path.parent().unwrap_or(&root);
                let folder_name = parent
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "Music".to_string());
                let folder_path = parent.to_string_lossy().to_string();
                let folder_lower = folder_name.to_lowercase();

                if exclude_rec && is_recording_folder(&folder_name) {
                    continue;
                }
                if !exclude_set.is_empty()
                    && (exclude_set.contains(&folder_lower)
                        || exclude_set.contains(&folder_path.to_lowercase()))
                {
                    continue;
                }
                if !include_set.is_empty()
                    && !include_set.contains(&folder_lower)
                    && !include_set.contains(&folder_path.to_lowercase())
                {
                    continue;
                }

                let meta = match fs::metadata(path) {
                    Ok(m) => m,
                    Err(_) => continue,
                };
                let size_bytes = meta.len();
                let date_added = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);

                let file_name = path
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default();
                let stem = path
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| file_name.clone());

                let mut title = stem;
                let mut artist = String::new();
                let mut album = String::new();
                let mut duration = 0u64;
                let mut bit_depth: Option<u32> = None;
                let mut sample_rate: Option<u32> = None;
                let mut cover_file_path = None;
                let mut cover_data_url = None;

                if crate::audio::dsd::is_dsd_extension(&ext) {
        if let Some(dsd_meta) = crate::audio::dsd::probe_dsd_metadata(path) {
            duration = dsd_meta.duration_sec;
            if let Some(t) = dsd_meta.title {
                title = t;
            }
            if let Some(a) = dsd_meta.artist {
                artist = a;
            }
            if let Some(al) = dsd_meta.album {
                album = al;
            }
            if let Some(pic_bytes) = dsd_meta.cover_bytes {
                let mime = dsd_meta.cover_mime.as_deref().unwrap_or("image/jpeg");
                let h = sha256_short(&pic_bytes);
                cover_file_path = crate::audio::dsd::write_dsd_cover_to_cache(
                    &pic_bytes,
                    mime,
                    &cover_cache_dir,
                    &h,
                );
                if pic_bytes.len() <= MAX_INLINE_COVER_BYTES {
                    cover_data_url = encode_cover_data_url(&pic_bytes, mime);
                }
            }
        }
    } else if let Ok(tagged) = Probe::open(path).and_then(|p| p.read()) {
                    duration = tagged.properties().duration().as_secs();
                    bit_depth = tagged.properties().bit_depth().map(|b| b as u32);
                    sample_rate = tagged.properties().sample_rate();
                    if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                        if let Some(t) = tag.title() {
                            if !t.trim().is_empty() {
                                title = t.trim().to_string();
                            }
                        }
                        if let Some(a) = tag.artist() {
                            artist = a.trim().to_string();
                        }
                        if let Some(al) = tag.album() {
                            album = al.trim().to_string();
                        }
                    }
                    let (embedded_path, embedded_data) =
                        extract_embedded_cover_all_tags(&tagged, &cover_cache_dir);
                    cover_file_path = embedded_path;
                    cover_data_url = embedded_data;
                }

                if cover_file_path.is_none() {
                    let (sidecar_path, sidecar_data) = find_sidecar_cover(path);
                    cover_file_path = sidecar_path;
                    cover_data_url = sidecar_data;
                }

                if duration > 0 && duration < min_dur {
                    continue;
                }

                let full_path = path.to_string_lossy().to_string();
                let uri = format!("file://{}", full_path.replace('\\', "/"));
                let id = format!("local_{}", sha256_short(full_path.as_bytes()));

                let entry_count = folder_counts
                    .entry(folder_path.clone())
                    .or_insert_with(|| (folder_name.clone(), 0));
                entry_count.1 += 1;

                let itunes_markers = itunes_markers_for_ext(&ext, path);
                let dolby_info = match ext.as_str() {
                    "m4a" | "mp4" => crate::audio::decoder::probe_mp4_dolby(path),
                    _ => None,
                };
                tracks.push(LocalAudioTrackInfo {
                    id,
                    content_uri: uri,
                    title,
                    artist,
                    album,
                    duration,
                    size_bytes,
                    file_name,
                    folder: folder_name,
                    relative_path: full_path,
                    mime_type: mime_for_ext(&ext).to_string(),
                    format: format_label_for_ext(&ext, path),
                    date_added,
                    cover_file_path,
                    cover_data_url,
                    is_itunes_purchase: itunes_markers.is_itunes_purchase,
                    is_apple_digital_master: itunes_markers.is_apple_digital_master,
                    codec: Some(codec_label_for_ext(&ext, path)),
                    bit_depth,
                    sample_rate,
                    is_dolby_atmos: dolby_info
                        .as_ref()
                        .map(|d| d.is_dolby_atmos)
                        .unwrap_or(false),
                    dolby_atmos_spec: dolby_info.map(|d| d.spec),
                });
            }
        }

        let mut folders: Vec<LocalAudioFolderInfo> = folder_counts
            .into_iter()
            .map(|(path, (name, count))| LocalAudioFolderInfo {
                is_recording_like: is_recording_folder(&name),
                is_recommended_music: name.to_lowercase().contains("music")
                    || name.to_lowercase().contains("melune")
                    || name.contains("音乐")
                    || name.contains("音樂")
                    || name.to_lowercase().contains("miyin"),
                name,
                path,
                count,
            })
            .collect();
        folders.sort_by(|a, b| b.count.cmp(&a.count));

        let total = tracks.len();
        Ok(LocalAudioScanResult {
            granted: true,
            tracks,
            total,
            folders,
        })
    })
    .await
    .map_err(|e| format!("Local audio scan failed: {e}"))?
}

fn write_audio_tags(
    file_path: &Path,
    title: Option<&str>,
    artist: Option<&str>,
    album: Option<&str>,
    cover_bytes: Option<&[u8]>,
    lyrics_text: Option<&str>,
) -> bool {
    let Ok(mut tagged) = Probe::open(file_path).and_then(|p| p.read()) else {
        return false;
    };
    let tag_type = tagged.primary_tag_type();
    if tagged.tag(tag_type).is_none() {
        tagged.insert_tag(Tag::new(tag_type));
    }
    let Some(tag) = tagged.tag_mut(tag_type) else {
        return false;
    };

    if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
        tag.set_title(t.trim().to_string());
    }
    if let Some(a) = artist.filter(|s| !s.trim().is_empty()) {
        tag.set_artist(a.trim().to_string());
    }
    if let Some(al) = album.filter(|s| !s.trim().is_empty()) {
        tag.set_album(al.trim().to_string());
    }
    if let Some(lyr) = lyrics_text.filter(|s| !s.trim().is_empty()) {
        tag.insert(TagItem::new(
            ItemKey::Lyrics,
            lofty::tag::ItemValue::Text(lyr.to_string()),
        ));
    }
    if let Some(bytes) = cover_bytes.filter(|b| !b.is_empty()) {
        let mime = if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
            MimeType::Png
        } else {
            MimeType::Jpeg
        };
        let pic = Picture::new_unchecked(PictureType::CoverFront, Some(mime), None, bytes.to_vec());
        tag.remove_picture_type(PictureType::CoverFront);
        tag.push_picture(pic);
    }

    let write_opts = if tag_type == TagType::Id3v2 {
        WriteOptions::default().use_id3v23(true)
    } else {
        WriteOptions::default()
    };

    tagged.save_to_path(file_path, write_opts).is_ok()
}

#[tauri::command]
pub async fn echo_sys_download_audio(
    app: AppHandle,
    http: State<'_, HttpState>,
    downloads: State<'_, DownloadState>,
    options: DownloadAudioFileOptions,
) -> Result<DownloadAudioFileResult, String> {
    let base_dir = if let Some(custom) = options
        .saf_tree_uri
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        PathBuf::from(custom)
    } else {
        dirs::audio_dir()
            .or_else(dirs::download_dir)
            .unwrap_or_else(std::env::temp_dir)
            .join("MIYIN")
    };

    let target_dir = match options
        .subfolder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(sub) => base_dir.join(sanitize_file_name(sub)),
        None => base_dir,
    };

    fs::create_dir_all(&target_dir)
        .map_err(|e| format!("無法建立下載目錄 {}: {e}", target_dir.display()))?;

    let clean_name = sanitize_file_name(&options.base_file_name);
    let clean_ext = options
        .ext
        .trim()
        .trim_start_matches('.')
        .to_lowercase();
    let ext = if clean_ext.is_empty() {
        "mp3".to_string()
    } else {
        clean_ext
    };
    let final_path = target_dir.join(format!("{clean_name}.{ext}"));

    if options.skip_existing.unwrap_or(true) && final_path.exists() {
        let len = fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
        let uri = format!("file://{}", final_path.to_string_lossy().replace('\\', "/"));
        return Ok(DownloadAudioFileResult {
            skipped: true,
            saved_path: final_path.to_string_lossy().to_string(),
            content_uri: uri,
            bytes_written: len,
            tagged: false,
            lrc_written: false,
        });
    }

    let token = CancellationToken::new();
    downloads
        .tasks
        .insert(options.task_id.clone(), token.clone());

    let client = http.client_for_downloads();
    let mut headers = HeaderMap::new();
    if let Some(hmap) = &options.headers {
        for (k, v) in hmap {
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.trim().as_bytes()),
                HeaderValue::from_str(v),
            ) {
                headers.append(name, val);
            }
        }
    }

    let tmp_path = target_dir.join(format!(".{clean_name}.{ext}.part"));
    let download_res: Result<(u64, bool, bool), String> = async {
        let resp = client
            .get(&options.url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| format!("下載請求失敗: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("音訊下載失敗 (HTTP {})", resp.status().as_u16()));
        }
        let total_bytes = resp.content_length().unwrap_or(0);
        let mut file = File::create(&tmp_path)
            .map_err(|e| format!("無法建立臨時檔案: {e}"))?;

        let mut stream = resp.bytes_stream();
        let mut received: u64 = 0;
        let started = Instant::now();
        let mut last_emit = Instant::now();

        while let Some(chunk_res) = tokio::select! {
            _ = token.cancelled() => return Err("下載已取消".to_string()),
            next = stream.next() => next,
        } {
            let chunk = chunk_res.map_err(|e| format!("下載流讀取失敗: {e}"))?;
            file.write_all(&chunk)
                .map_err(|e| format!("寫入本地檔案失敗: {e}"))?;
            received = received.saturating_add(chunk.len() as u64);

            if last_emit.elapsed().as_millis() >= 180 {
                let elapsed = started.elapsed().as_secs_f64().max(0.05);
                let speed = (received as f64 / elapsed) as u64;
                let _ = app.emit(
                    "echo-sys://audio-download-progress",
                    AudioDownloadProgressEvent {
                        task_id: options.task_id.clone(),
                        received_bytes: received,
                        total_bytes,
                        speed_bytes_per_sec: speed,
                        stage: "downloading".to_string(),
                    },
                );
                last_emit = Instant::now();
            }
        }
        file.flush().map_err(|e| format!("重新整理檔案失敗: {e}"))?;
        drop(file);
        fs::rename(&tmp_path, &final_path).map_err(|e| format!("儲存目標檔案失敗: {e}"))?;

        let mut tagged = false;
        if options.embed_tags.unwrap_or(true) {
            let _ = app.emit(
                "echo-sys://audio-download-progress",
                AudioDownloadProgressEvent {
                    task_id: options.task_id.clone(),
                    received_bytes: received,
                    total_bytes: total_bytes.max(received),
                    speed_bytes_per_sec: 0,
                    stage: "tagging".to_string(),
                },
            );

            let cover_bytes = if let Some(cover_url) = options
                .cover_url
                .as_deref()
                .map(str::trim)
                .filter(|u| u.starts_with("http"))
            {
                client
                    .get(cover_url)
                    .send()
                    .await
                    .ok()
                    .and_then(|r| if r.status().is_success() { Some(r) } else { None })
                    .map(|r| async move { r.bytes().await.ok().map(|b| b.to_vec()) })
            } else {
                None
            };
            let resolved_cover = match cover_bytes {
                Some(fut) => fut.await,
                None => None,
            };

            let fp = final_path.clone();
            let title = options.title.clone();
            let artist = options.artist.clone();
            let album = options.album.clone();
            let lyrics = options.lyrics_text.clone();
            tagged = tokio::task::spawn_blocking(move || {
                write_audio_tags(
                    &fp,
                    title.as_deref(),
                    artist.as_deref(),
                    album.as_deref(),
                    resolved_cover.as_deref(),
                    lyrics.as_deref(),
                )
            })
            .await
            .unwrap_or(false);
        }

        let mut lrc_written = false;
        if options.write_lrc.unwrap_or(false) {
            if let Some(lrc) = options
                .lrc_content
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                let lrc_path = target_dir.join(format!("{clean_name}.lrc"));
                if fs::write(&lrc_path, lrc.as_bytes()).is_ok() {
                    lrc_written = true;
                }
            }
        }

        Ok((received, tagged, lrc_written))
    }
    .await;

    downloads.tasks.remove(&options.task_id);
    if download_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }

    let (bytes_written, tagged, lrc_written) = download_res?;
    let uri = format!("file://{}", final_path.to_string_lossy().replace('\\', "/"));

    Ok(DownloadAudioFileResult {
        skipped: false,
        saved_path: final_path.to_string_lossy().to_string(),
        content_uri: uri,
        bytes_written,
        tagged,
        lrc_written,
    })
}

#[tauri::command]
pub fn echo_sys_cancel_download(
    downloads: State<'_, DownloadState>,
    task_id: String,
) -> CancelResult {
    CancelResult {
        cancelled: downloads.cancel(&task_id),
    }
}

pub fn probe_upload_file_sync(path: &Path) -> Result<UploadAudioProbeResult, String> {
    if !path.is_file() {
        return Err("檔案不存在或無法讀取".to_string());
    }
    let meta = fs::metadata(path).map_err(|e| format!("讀取檔案資訊失敗: {e}"))?;
    let size_bytes = meta.len();
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "audio.mp3".to_string());
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| file_name.clone());

    let supported = CLOUD_UPLOAD_EXTENSIONS.contains(&ext.as_str());
    let too_large = size_bytes == 0 || size_bytes > MAX_CLOUD_UPLOAD_BYTES;

    let mut title = stem;
    let mut artist = String::new();
    let mut album = String::new();
    let mut duration_ms = 0u64;
    let mut bitrate_kbps = 0u32;

    if supported && !too_large {
        if let Ok(tagged) = Probe::open(path).and_then(|p| p.read()) {
            duration_ms = tagged.properties().duration().as_millis() as u64;
            bitrate_kbps = tagged.properties().audio_bitrate().unwrap_or(0);
            if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                if let Some(t) = tag.title().filter(|v| !v.trim().is_empty()) {
                    title = t.trim().to_string();
                }
                if let Some(a) = tag.artist().filter(|v| !v.trim().is_empty()) {
                    artist = a.trim().to_string();
                }
                if let Some(al) = tag.album().filter(|v| !v.trim().is_empty()) {
                    album = al.trim().to_string();
                }
            }
        }
    }

    let md5 = if supported && !too_large {
        let mut f = File::open(path).map_err(|e| format!("開啟檔案計算 MD5 失敗: {e}"))?;
        let mut hasher = Md5::new();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = f.read(&mut buf).map_err(|e| format!("讀取檔案失敗: {e}"))?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        hex::encode(hasher.finalize())
    } else {
        String::new()
    };

    Ok(UploadAudioProbeResult {
        path: path.to_string_lossy().to_string(),
        file_name,
        ext,
        size_bytes,
        md5,
        title,
        artist,
        album,
        duration_ms,
        bitrate_kbps,
        too_large,
        supported,
    })
}

pub fn read_file_slice_base64_sync(
    path: &Path,
    offset: u64,
    length: usize,
) -> Result<FileSliceBase64Result, String> {
    if !path.is_file() {
        return Err("檔案不存在".to_string());
    }
    let meta = fs::metadata(path).map_err(|e| format!("讀取檔案大小失敗: {e}"))?;
    let total = meta.len();
    if offset >= total || length == 0 {
        return Ok(FileSliceBase64Result {
            base64: String::new(),
            bytes_read: 0,
            eof: true,
        });
    }
    let want = length.min(MAX_UPLOAD_SLICE_BYTES).min((total - offset) as usize);
    let mut file = File::open(path).map_err(|e| format!("開啟檔案失敗: {e}"))?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("定位檔案切片失敗: {e}"))?;
    let mut buf = vec![0u8; want];
    let mut total_read = 0usize;
    while total_read < want {
        let n = file
            .read(&mut buf[total_read..])
            .map_err(|e| format!("讀取檔案切片失敗: {e}"))?;
        if n == 0 {
            break;
        }
        total_read += n;
    }
    buf.truncate(total_read);
    let eof = offset + (total_read as u64) >= total;
    Ok(FileSliceBase64Result {
        base64: BASE64.encode(&buf),
        bytes_read: total_read,
        eof,
    })
}

pub fn scan_folder_upload_paths_sync(folder: &Path) -> Result<ScanUploadFolderResult, String> {
    if !folder.is_dir() {
        return Err("所選路徑不是有效資料夾".to_string());
    }
    let mut paths = Vec::new();
    let mut skipped_too_large = 0usize;
    let mut skipped_unsupported = 0usize;
    for entry in WalkDir::new(folder).follow_links(false).into_iter().flatten() {
        if paths.len() >= 500 {
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let p = entry.path();
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_lowercase())
            .unwrap_or_default();
        if !CLOUD_UPLOAD_EXTENSIONS.contains(&ext.as_str()) {
            skipped_unsupported += 1;
            continue;
        }
        let len = fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        if len == 0 || len > MAX_CLOUD_UPLOAD_BYTES {
            skipped_too_large += 1;
            continue;
        }
        paths.push(p.to_string_lossy().to_string());
    }
    Ok(ScanUploadFolderResult {
        paths,
        skipped_too_large,
        skipped_unsupported,
    })
}

#[tauri::command]
pub async fn echo_sys_probe_upload_file(path: String) -> Result<UploadAudioProbeResult, String> {
    let clean = normalize_local_fs_path_basic(&path);
    tokio::task::spawn_blocking(move || probe_upload_file_sync(Path::new(&clean)))
        .await
        .map_err(|e| format!("探針任務失敗: {e}"))?
}

#[tauri::command]
pub async fn echo_sys_read_file_slice_base64(
    path: String,
    offset: u64,
    length: usize,
) -> Result<FileSliceBase64Result, String> {
    let clean = normalize_local_fs_path_basic(&path);
    tokio::task::spawn_blocking(move || read_file_slice_base64_sync(Path::new(&clean), offset, length))
        .await
        .map_err(|e| format!("讀取分片任務失敗: {e}"))?
}

#[tauri::command]
pub async fn echo_sys_scan_folder_upload_paths(
    folder_path: String,
) -> Result<ScanUploadFolderResult, String> {
    let clean = normalize_local_fs_path_basic(&folder_path);
    tokio::task::spawn_blocking(move || scan_folder_upload_paths_sync(Path::new(&clean)))
        .await
        .map_err(|e| format!("掃描資料夾任務失敗: {e}"))?
}

const MAX_LYRICS_FILE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLyricsResult {
    pub embedded_lyrics: Option<String>,
    pub sidecar_lyrics: Option<String>,
    pub sidecar_ttml: Option<String>,
}

fn percent_decode_lossy(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(v) = u8::from_str_radix(hex, 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Resolves a frontend-supplied local path that may be a bare filesystem
/// path or a `file://` URI (Windows `file:///C:/...`, macOS
/// `file:///Users/...`, percent-encoded, or UNC `file://server/share`).
/// Bare paths are returned untouched (no percent-decoding), so a literal
/// `%20` in a real file name survives.
pub(crate) fn resolve_local_path_input(raw: &str) -> PathBuf {
    let mut trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed = &trimmed[1..trimmed.len() - 1];
    }
    let is_file_uri = trimmed
        .get(..7)
        .map(|prefix| prefix.eq_ignore_ascii_case("file://"))
        .unwrap_or(false);
    if !is_file_uri {
        return PathBuf::from(trimmed);
    }
    let rest = percent_decode_lossy(&trimmed[7..]);
    // file://localhost/Users/... -> /Users/...
    let rest = match rest.strip_prefix("localhost") {
        Some(after) if after.starts_with('/') => after.to_string(),
        _ => rest,
    };
    let bytes = rest.as_bytes();
    // file:///C:/Music/a.flac (rest = "/C:/Music/a.flac") -> C:\Music\a.flac
    if bytes.len() >= 3
        && bytes[0] == b'/'
        && bytes[1].is_ascii_alphabetic()
        && bytes[2] == b':'
    {
        return PathBuf::from(rest[1..].replace('/', "\\"));
    }
    // file://C:/Music/a.flac -> C:\Music\a.flac
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return PathBuf::from(rest.replace('/', "\\"));
    }
    // file:///Users/kai/a.flac -> /Users/kai/a.flac (already absolute)
    if rest.starts_with('/') {
        return PathBuf::from(rest);
    }
    // file://server/share/a.flac -> \\server\share\a.flac (UNC)
    if rest.contains('/') {
        return PathBuf::from(format!("\\\\{}", rest.replace('/', "\\")));
    }
    PathBuf::from(rest)
}

fn normalize_local_fs_path_basic(raw: &str) -> String {
    resolve_local_path_input(raw).to_string_lossy().to_string()
}

/// Same-directory `.lrc` candidates for an audio file, most specific first:
/// `song.lrc`, `song.LRC` (case-sensitive filesystems), `song.flac.lrc`.
fn sidecar_lyrics_candidates(audio_path: &Path) -> Vec<PathBuf> {
    let mut candidates = vec![
        audio_path.with_extension("lrc"),
        audio_path.with_extension("LRC"),
    ];
    if let Some(file_name) = audio_path.file_name().and_then(|n| n.to_str()) {
        if let Some(parent) = audio_path.parent() {
            candidates.push(parent.join(format!("{file_name}.lrc")));
        }
    }
    // No dedup: on case-insensitive filesystems `song.lrc` / `song.LRC`
    // may compare equal as paths, and re-reading the same file is harmless.
    candidates
}

fn clean_lyrics_text(text: &str) -> Option<String> {
    let cleaned = text
        .trim_start_matches('\u{feff}')
        .trim_end_matches(['\0', '\r', '\n', ' ', '\t']);
    if cleaned.trim().is_empty() {
        None
    } else {
        Some(cleaned.to_string())
    }
}

/// Decodes raw `.lrc` bytes: BOM-aware UTF-8 / UTF-16 first, then strict
/// UTF-8, otherwise GB18030 vs Big5 scored by replacement / private-use /
/// control characters (ties prefer GB18030, the more common LRC encoding;
/// Big5 text usually produces private-use code points when misread as
/// GB18030, which is what lets it win when it should).
fn decode_lyrics_bytes(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return clean_lyrics_text(&String::from_utf8_lossy(&bytes[3..]));
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (text, _, _) = encoding_rs::UTF_16LE.decode(bytes);
        return clean_lyrics_text(&text);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (text, _, _) = encoding_rs::UTF_16BE.decode(bytes);
        return clean_lyrics_text(&text);
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return clean_lyrics_text(text);
    }
    fn penalty(text: &str) -> usize {
        text.chars()
            .map(|c| match c {
                '\u{fffd}' => 100,
                '\u{e000}'..='\u{f8ff}' => 50,
                '\u{3040}'..='\u{30ff}' => 50, // kana: Big5 misread as GB18030
                c if c.is_control() && !matches!(c, '\n' | '\r' | '\t') => 50,
                _ => 0,
            })
            .sum()
    }
    let (gb_text, _, _) = encoding_rs::GB18030.decode(bytes);
    let (big5_text, _, _) = encoding_rs::BIG5.decode(bytes);
    if penalty(&big5_text) < penalty(&gb_text) {
        clean_lyrics_text(&big5_text)
    } else {
        clean_lyrics_text(&gb_text)
    }
}

/// Same-directory `.ttml` candidates (Apple Music word-by-word lyrics),
/// most specific first: `song.ttml`, `song.TTML`, `song.歌詞.ttml`,
/// `song.lyrics.ttml`, `song.flac.ttml`.
fn sidecar_ttml_candidates(audio_path: &Path) -> Vec<PathBuf> {
    let mut candidates = vec![
        audio_path.with_extension("ttml"),
        audio_path.with_extension("TTML"),
    ];
    if let Some(file_name) = audio_path.file_name().and_then(|n| n.to_str()) {
        if let Some(parent) = audio_path.parent() {
            let stem = file_name.rsplit_once('.').map(|(s, _)| s).unwrap_or(file_name);
            candidates.push(parent.join(format!("{stem}.歌詞.ttml")));
            candidates.push(parent.join(format!("{stem}.lyrics.ttml")));
            candidates.push(parent.join(format!("{file_name}.ttml")));
        }
    }
    candidates
}

fn read_sidecar_lyrics(audio_path: &Path) -> Option<String> {
    read_sidecar_candidates(&sidecar_lyrics_candidates(audio_path))
}

fn read_sidecar_ttml(audio_path: &Path) -> Option<String> {
    read_sidecar_candidates(&sidecar_ttml_candidates(audio_path))
}

fn read_sidecar_candidates(candidates: &[PathBuf]) -> Option<String> {
    for candidate in candidates {
        let Ok(meta) = fs::metadata(candidate) else {
            continue;
        };
        if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_LYRICS_FILE_BYTES {
            continue;
        }
        if let Ok(bytes) = fs::read(candidate) {
            if let Some(text) = decode_lyrics_bytes(&bytes) {
                return Some(text);
            }
        }
    }
    None
}

fn is_native_lyrics_key(name: &str) -> bool {
    matches!(
        name.trim().to_uppercase().as_str(),
        "LYRICS"
            | "UNSYNCEDLYRICS"
            | "UNSYNCED LYRICS"
            | "USLT"
            | "\u{00a9}LYR"
            | "LYR"
    )
}

/// Embedded lyrics via lofty across all tags. `ItemKey::Lyrics` is lofty's
/// normalized key for MP4 `©lyr`, ID3v2 `USLT`, and Vorbis `LYRICS`; the
/// second pass also catches un-normalized native keys (e.g. Vorbis
/// `UNSYNCEDLYRICS`) that lofty 0.22 leaves as `ItemKey::Unknown`.
fn extract_embedded_lyrics(path: &Path) -> Option<String> {
    let tagged = Probe::open(path).ok()?.read().ok()?;
    for tag in tagged.tags() {
        if let Some(text) = tag.get_string(&ItemKey::Lyrics) {
            if text.len() as u64 <= MAX_LYRICS_FILE_BYTES {
                if let Some(cleaned) = clean_lyrics_text(text) {
                    return Some(cleaned);
                }
            }
        }
    }
    for tag in tagged.tags() {
        for item in tag.items() {
            let is_lyrics = match item.key() {
                ItemKey::Lyrics => true,
                ItemKey::Unknown(name) => is_native_lyrics_key(name),
                _ => false,
            };
            if !is_lyrics {
                continue;
            }
            if let ItemValue::Text(text) = item.value() {
                if text.len() as u64 <= MAX_LYRICS_FILE_BYTES {
                    if let Some(cleaned) = clean_lyrics_text(text) {
                        return Some(cleaned);
                    }
                }
            }
        }
    }
    None
}

/// Reads embedded tag lyrics, same-name `.lrc` sidecar lyrics and
/// same-name `.ttml` sidecar lyrics for a local audio file. Each field
/// is `None` when absent; the frontend decides which source wins
/// (.ttml > .lrc > embedded).
#[tauri::command]
pub async fn echo_sys_read_local_lyrics(path: String) -> Result<LocalLyricsResult, String> {
    if path.trim().is_empty() {
        return Err("路徑為空，無法讀取歌詞".to_string());
    }
    tokio::task::spawn_blocking(move || {
        let resolved = resolve_local_path_input(&path);
        LocalLyricsResult {
            embedded_lyrics: extract_embedded_lyrics(&resolved),
            sidecar_lyrics: read_sidecar_lyrics(&resolved),
            sidecar_ttml: read_sidecar_ttml(&resolved),
        }
    })
    .await
    .map_err(|e| format!("讀取本地歌詞失敗: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_windows_forbidden_filename_chars() {
        assert_eq!(sanitize_file_name("周杰倫 - 晴天: Live*?.flac"), "周杰倫 - 晴天_ Live__.flac");
        assert_eq!(sanitize_file_name("   ...  "), "MELUNE_Track");
    }

    #[test]
    fn discovers_sidecar_cover_and_generates_inline_data_url() {
        let dir = std::env::temp_dir().join(format!("melune_cover_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let audio = dir.join("song.flac");
        let cover = dir.join("cover.png");
        fs::write(&audio, b"fake").unwrap();
        fs::write(&cover, [0x89u8, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]).unwrap();

        let (found_path, inline_url) = find_sidecar_cover(&audio);
        assert!(found_path.unwrap().ends_with("cover.png"));
        assert!(inline_url.unwrap().starts_with("data:image/png;base64,"));

        // Non-image files are safely rejected by read_cover_file_as_data_url
        assert!(read_cover_file_as_data_url(&audio).is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn embedded_cover_cache_rewrites_empty_and_truncated_files() {
        let dir = std::env::temp_dir().join(format!(
            "melune_cover_cache_rewrite_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let data: &[u8] = b"\xff\xd8\xff\xe0fake-jpeg-cover-bytes";
        let out_path = dir.join(format!("{}.jpg", sha256_short(data)));

        // Empty leftover from an interrupted write must be rewritten.
        fs::write(&out_path, b"").unwrap();
        let (path, inline) = persist_embedded_cover(data, "jpg", "image/jpeg", &dir);
        assert_eq!(path.as_deref(), Some(out_path.to_string_lossy().as_ref()));
        assert!(inline.unwrap().starts_with("data:image/jpeg;base64,"));
        assert_eq!(fs::read(&out_path).unwrap(), data);

        // Truncated (non-empty but wrong length) leftover likewise.
        fs::write(&out_path, &data[..4]).unwrap();
        let (path, _) = persist_embedded_cover(data, "jpg", "image/jpeg", &dir);
        assert!(path.is_some());
        assert_eq!(fs::read(&out_path).unwrap(), data);

        // Intact cache entry (exact length) is reused, not rewritten.
        let same_len = vec![0xABu8; data.len()];
        fs::write(&out_path, &same_len).unwrap();
        let (path, _) = persist_embedded_cover(data, "jpg", "image/jpeg", &dir);
        assert!(path.is_some());
        assert_eq!(fs::read(&out_path).unwrap(), same_len);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn embedded_cover_write_failure_returns_data_url_not_path() {
        let dir = std::env::temp_dir().join(format!(
            "melune_cover_cache_failure_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        // Cache dir path occupied by a regular file: create_dir_all and
        // the write under it both fail.
        let blocked_dir = dir.join("not_a_dir");
        fs::write(&blocked_dir, b"occupied").unwrap();

        // Larger than the 220 KB inline threshold but within 4 MB: the
        // failure fallback must still supply a data URL.
        let data = vec![0x5Au8; MAX_INLINE_COVER_BYTES + 1024];
        let (path, inline) = persist_embedded_cover(&data, "jpg", "image/jpeg", &blocked_dir);
        assert!(path.is_none());
        assert!(inline.unwrap().starts_with("data:image/jpeg;base64,"));

        // Beyond the 4 MB cap there is no data URL either — and still
        // no bogus path.
        let huge = vec![0x5Au8; MAX_READ_COVER_BYTES + 1];
        let (path, inline) = persist_embedded_cover(&huge, "jpg", "image/jpeg", &blocked_dir);
        assert!(path.is_none());
        assert!(inline.is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn streams_upload_md5_and_exact_slices() {
        let dir = std::env::temp_dir().join(format!("melune_upload_slice_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let sample = dir.join("demo_track.mp3");
        let payload = b"hello melune cloud streaming upload!";
        fs::write(&sample, payload).unwrap();

        let probe = probe_upload_file_sync(&sample).unwrap();
        assert!(probe.supported);
        assert!(!probe.too_large);
        assert_eq!(probe.size_bytes, payload.len() as u64);
        assert_eq!(probe.md5.len(), 32);
        // Verify MD5 against direct digest
        let mut h = Md5::new();
        h.update(payload);
        assert_eq!(probe.md5, hex::encode(h.finalize()));

        let s1 = read_file_slice_base64_sync(&sample, 0, 12).unwrap();
        assert_eq!(s1.bytes_read, 12);
        assert!(!s1.eof);
        assert_eq!(BASE64.decode(&s1.base64).unwrap(), &payload[..12]);

        let s2 = read_file_slice_base64_sync(&sample, 12, 1024).unwrap();
        assert_eq!(s2.bytes_read, payload.len() - 12);
        assert!(s2.eof);
        assert_eq!(BASE64.decode(&s2.base64).unwrap(), &payload[12..]);

        let scanned = scan_folder_upload_paths_sync(&dir).unwrap();
        assert_eq!(scanned.paths.len(), 1);
        assert_eq!(scanned.skipped_too_large, 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolves_file_uris_and_bare_paths() {
        assert_eq!(
            resolve_local_path_input("file:///Users/kai/Music/a%20b.flac"),
            PathBuf::from("/Users/kai/Music/a b.flac")
        );
        assert_eq!(
            resolve_local_path_input("file:///C:/Music/a%20b.flac"),
            PathBuf::from("C:\\Music\\a b.flac")
        );
        assert_eq!(
            resolve_local_path_input("file://C:/Music/a.flac"),
            PathBuf::from("C:\\Music\\a.flac")
        );
        assert_eq!(
            resolve_local_path_input("file://localhost/Users/kai/a.flac"),
            PathBuf::from("/Users/kai/a.flac")
        );
        assert_eq!(
            resolve_local_path_input("file://server/share/a.flac"),
            PathBuf::from("\\\\server\\share\\a.flac")
        );
        // Bare paths are untouched, including a literal %20 in the name.
        assert_eq!(
            resolve_local_path_input("/Users/kai/a%20b.flac"),
            PathBuf::from("/Users/kai/a%20b.flac")
        );
        assert_eq!(
            resolve_local_path_input("C:\\Music\\a.flac"),
            PathBuf::from("C:\\Music\\a.flac")
        );
    }

    #[test]
    fn derives_sidecar_lyrics_candidates() {
        let candidates = sidecar_lyrics_candidates(Path::new("/music/song.flac"));
        assert_eq!(candidates[0], PathBuf::from("/music/song.lrc"));
        assert_eq!(candidates[1], PathBuf::from("/music/song.LRC"));
        assert_eq!(candidates[2], PathBuf::from("/music/song.flac.lrc"));
    }

    #[test]
    fn derives_sidecar_ttml_candidates() {
        let candidates = sidecar_ttml_candidates(Path::new("/music/song.flac"));
        assert_eq!(candidates[0], PathBuf::from("/music/song.ttml"));
        assert_eq!(candidates[1], PathBuf::from("/music/song.TTML"));
        assert_eq!(candidates[2], PathBuf::from("/music/song.歌詞.ttml"));
        assert_eq!(candidates[3], PathBuf::from("/music/song.lyrics.ttml"));
        assert_eq!(candidates[4], PathBuf::from("/music/song.flac.ttml"));
    }

    #[test]
    fn reads_sidecar_ttml_next_to_audio_file() {
        let dir = std::env::temp_dir().join(format!("melune_ttml_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let audio = dir.join("song.flac");
        fs::write(&audio, b"fake").unwrap();
        fs::write(dir.join("song.ttml"), "<tt><body><div><p>歌詞</p></div></body></tt>").unwrap();
        assert!(read_sidecar_ttml(&audio)
            .as_deref()
            .is_some_and(|t| t.contains("歌詞")));
        assert_eq!(read_sidecar_ttml(&dir.join("missing.mp3")), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn decodes_lyrics_in_common_encodings() {
        assert_eq!(
            decode_lyrics_bytes("[00:01.00]歌詞".as_bytes()).as_deref(),
            Some("[00:01.00]歌詞")
        );
        // UTF-8 BOM
        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice("歌詞".as_bytes());
        assert_eq!(decode_lyrics_bytes(&bom).as_deref(), Some("歌詞"));
        // UTF-16LE with BOM: 歌詞
        assert_eq!(
            decode_lyrics_bytes(&[0xFF, 0xFE, 0x4C, 0x6B, 0x5E, 0x8A]).as_deref(),
            Some("歌詞")
        );
        // GBK: 这是歌词
        assert_eq!(
            decode_lyrics_bytes(&[0xD5, 0xE2, 0xCA, 0xC7, 0xB8, 0xE8, 0xB4, 0xCA]).as_deref(),
            Some("这是歌词")
        );
        // Big5: [00:01.00]這是我的歌詞啊
        assert_eq!(
            decode_lyrics_bytes(&[
                0x5B, 0x30, 0x30, 0x3A, 0x30, 0x31, 0x2E, 0x30, 0x30, 0x5D, 0xB3, 0x6F, 0xAC,
                0x4F, 0xA7, 0xDA, 0xAA, 0xBA, 0xBA, 0x71, 0xB5, 0xFC, 0xB0, 0xDA,
            ])
            .as_deref(),
            Some("[00:01.00]這是我的歌詞啊")
        );
        assert_eq!(decode_lyrics_bytes(b""), None);
        assert_eq!(decode_lyrics_bytes(b"  \r\n"), None);
    }

    #[test]
    fn reads_sidecar_lrc_next_to_audio_file() {
        let dir = std::env::temp_dir().join(format!("melune_lyrics_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let audio = dir.join("song.flac");
        fs::write(&audio, b"fake").unwrap();
        // GBK-encoded sidecar: 这是歌词
        fs::write(
            dir.join("song.lrc"),
            [0xD5, 0xE2, 0xCA, 0xC7, 0xB8, 0xE8, 0xB4, 0xCA],
        )
        .unwrap();
        assert_eq!(read_sidecar_lyrics(&audio).as_deref(), Some("这是歌词"));
        assert_eq!(read_sidecar_lyrics(&dir.join("missing.mp3")), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn new_format_extensions_have_mime_and_honest_labels() {
        assert_eq!(mime_for_ext("aiff"), "audio/aiff");
        assert_eq!(mime_for_ext("aif"), "audio/aiff");
        assert_eq!(mime_for_ext("ac3"), "audio/ac3");
        assert_eq!(mime_for_ext("eac3"), "audio/eac3");
        assert_eq!(mime_for_ext("mp4"), "audio/mp4");
        for ext in ["aiff", "aif", "ac3", "eac3", "mp4"] {
            assert!(AUDIO_EXTENSIONS.contains(&ext), "{ext} missing");
            // Cloud upload stays with the KuGou-supported set.
            assert!(!CLOUD_UPLOAD_EXTENSIONS.contains(&ext), "{ext} leaked");
        }
        assert_eq!(format_label_for_ext("aif", Path::new("x.aif")), "AIFF");
        assert_eq!(format_label_for_ext("eac3", Path::new("x.eac3")), "E-AC3");
        assert_eq!(format_label_for_ext("flac", Path::new("x.flac")), "FLAC");
        // Unreadable / non-ALAC MP4 containers keep the container label.
        assert_eq!(format_label_for_ext("m4a", Path::new("missing.m4a")), "M4A");
    }

    /// Real .m4a fixtures (scripts/generate-codec-test-fixtures.sh): the
    /// container label must follow the actual codec — ALAC files are
    /// labelled ALAC (lossless), AAC files stay M4A and are never upgraded
    /// to a lossless label — and lofty must read back the embedded
    /// title / ©lyr lyrics / cover art from both.
    #[test]
    fn m4a_codec_label_and_embedded_tags_follow_actual_codec() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/codec");
        for (file, is_alac, label) in [
            ("alac-44100-16.m4a", true, "ALAC"),
            ("alac-48000-24.m4a", true, "ALAC"),
            ("alac-96000-24.m4a", true, "ALAC"),
            ("aac-lc-44100-256k.m4a", false, "M4A"),
            ("aac-lc-48000-256k.m4a", false, "M4A"),
        ] {
            let path = dir.join(file);
            assert_eq!(mp4_container_is_alac(&path), is_alac, "{file}");
            assert_eq!(format_label_for_ext("m4a", &path), label, "{file}");

            let lyrics = extract_embedded_lyrics(&path)
                .unwrap_or_else(|| panic!("{file} embedded lyrics missing"));
            assert!(lyrics.contains("第一行歌詞測試"), "{file} lyrics: {lyrics}");

            let tagged = Probe::open(&path).unwrap().read().unwrap();
            let title = tagged
                .primary_tag()
                .and_then(|t| t.title().map(|s| s.to_string()))
                .unwrap_or_default();
            assert!(title.starts_with("Miyin Codec Test"), "{file} title: {title}");

            let cache_dir = std::env::temp_dir()
                .join(format!("melune_codec_cover_test_{}", std::process::id()));
            let (cover_path, cover_data_url) =
                extract_embedded_cover_all_tags(&tagged, &cache_dir);
            assert!(cover_path.is_some(), "{file} cover file missing");
            assert!(
                cover_data_url
                    .as_deref()
                    .map(|u| u.starts_with("data:image/png;base64,"))
                    .unwrap_or(false),
                "{file} cover data url: {cover_data_url:?}"
            );
            let _ = fs::remove_dir_all(&cache_dir);
        }
    }

    /// iTunes purchase detection: the synthetic purchase fixture
    /// (scripts/inject-itunes-purchase-atoms.py) is flagged, ordinary
    /// AAC/ALAC fixtures are not — even though they carry a ©too encoder
    /// atom — and purchase atoms alone never imply Apple Digital Master.
    #[test]
    fn itunes_purchase_atoms_detected_without_adm_claim() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/codec");
        let purchase = detect_itunes_markers(&dir.join("aac-itunes-purchase.m4a"));
        assert!(purchase.is_itunes_purchase);
        assert!(!purchase.is_apple_digital_master);

        for file in [
            "aac-lc-44100-256k.m4a",
            "aac-lc-48000-256k.m4a",
            "alac-44100-16.m4a",
            "alac-96000-24.m4a",
        ] {
            assert_eq!(
                detect_itunes_markers(&dir.join(file)),
                ItunesMarkers::default(),
                "{file} must not be flagged as iTunes purchase / ADM"
            );
        }
        assert_eq!(
            detect_itunes_markers(&dir.join("missing.m4a")),
            ItunesMarkers::default()
        );
    }

    #[test]
    fn itunes_freeform_gapless_atoms_are_not_purchase_but_explicit_adm_name_is() {
        fn atom(typ: &[u8; 4], payload: &[u8]) -> Vec<u8> {
            let mut out = ((8 + payload.len()) as u32).to_be_bytes().to_vec();
            out.extend_from_slice(typ);
            out.extend_from_slice(payload);
            out
        }
        fn freeform(name: &str) -> Vec<u8> {
            let mut mean_payload = vec![0u8; 4];
            mean_payload.extend_from_slice(b"com.apple.iTunes");
            let mut name_payload = vec![0u8; 4];
            name_payload.extend_from_slice(name.as_bytes());
            let mut data_payload = vec![0u8; 8];
            data_payload.extend_from_slice(b"1");
            let mut body = atom(b"mean", &mean_payload);
            body.extend(atom(b"name", &name_payload));
            body.extend(atom(b"data", &data_payload));
            atom(b"----", &body)
        }
        fn wrap_ilst(atoms: Vec<u8>) -> Vec<u8> {
            let ilst = atom(b"ilst", &atoms);
            let mut meta_body = vec![0u8; 4];
            meta_body.extend(ilst);
            let meta = atom(b"meta", &meta_body);
            let udta = atom(b"udta", &meta);
            atom(b"moov", &udta)
        }

        // iTunSMPB (gapless) is written by ordinary iTunes rips too.
        let gapless = wrap_ilst(freeform("iTunSMPB"));
        assert_eq!(
            scan_mp4_bytes_for_itunes_markers(&gapless),
            ItunesMarkers::default()
        );

        // Only an explicit ADM marker name flips the ADM flag.
        let adm = wrap_ilst(freeform("AppleDigitalMaster"));
        let markers = scan_mp4_bytes_for_itunes_markers(&adm);
        assert!(markers.is_apple_digital_master);
        assert!(!markers.is_itunes_purchase);
    }
}
