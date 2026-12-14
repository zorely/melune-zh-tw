//! Pure-Rust Zero-Bloat Native DSD64 / DSD128 / DSD256 Decoder (.dsf, .dff, .dsd).
//!
//! Parses Sony DSF ("DSD ") and Philips DSDIFF ("FRM8" + "DSD ") containers by magic bytes
//! (supporting `.dsf`, `.dff`, and `.dsd` extensions), extracts exact duration and DSF ID3v2
//! metadata/cover art, and decimates 1-bit PDM streams in real time via a 64-tap
//! Blackman-windowed low-pass FIR byte-lookup table (256 entries × 8 byte phases) directly
//! into 88.2 kHz 32-bit float stereo PCM for `DualDeckMixer` with sample-accurate seeking.

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::Duration;

use lofty::file::TaggedFileExt;
use lofty::probe::Probe;
use lofty::tag::Accessor;
use ringbuf::traits::{Observer, Producer};

use crate::audio::mixer::{AudioStreamSpec, DeckControl};

const DSD64_BASE_RATE: u32 = 2_822_400;
const TARGET_PCM_RATE: u32 = 88_200; // DSD64 / 32, DSD128 / 64, DSD256 / 128

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DsdContainerKind {
    Dsf,
    Dff,
}

#[derive(Debug, Clone)]
pub struct DsdStreamInfo {
    pub kind: DsdContainerKind,
    pub sample_rate_hz: u32,
    pub channels: u32,
    pub sample_count_per_channel: u64,
    pub block_size_per_channel: usize,
    pub lsb_first: bool,
    pub data_offset: u64,
    pub data_byte_len: u64,
    pub metadata_offset: u64,
}

impl DsdStreamInfo {
    pub fn duration_ms(&self) -> u64 {
        if self.sample_rate_hz == 0 {
            return 0;
        }
        ((self.sample_count_per_channel as u128 * 1000) / self.sample_rate_hz as u128) as u64
    }

    pub fn dsd_label(&self) -> &'static str {
        if self.sample_rate_hz >= DSD64_BASE_RATE * 4 {
            "DSD256"
        } else if self.sample_rate_hz >= DSD64_BASE_RATE * 2 {
            "DSD128"
        } else {
            "DSD64"
        }
    }

    /// Bytes per channel consumed per output 88.2 kHz PCM frame:
    /// DSD64 (2.8224 MHz) = 32 bits = 4 bytes; DSD128 = 8 bytes; DSD256 = 16 bytes.
    pub fn bytes_per_pcm_frame(&self) -> usize {
        let ratio = (self.sample_rate_hz / TARGET_PCM_RATE).max(8) as usize;
        (ratio / 8).max(1)
    }
}

#[derive(Debug, Clone, Default)]
pub struct DsdProbedMetadata {
    pub duration_sec: u64,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub cover_bytes: Option<Vec<u8>>,
    pub cover_mime: Option<String>,
}

/// 64-tap Blackman-windowed low-pass FIR lookup table for 8-byte (64-bit) sliding PDM window.
/// `lut[byte_pos][byte_val]` stores the weighted sum for 8 bits of 1-bit PDM (±1.0), LSB-first.
struct DsdFirLut {
    lsb: [[f32; 256]; 8],
    msb: [[f32; 256]; 8],
}

fn fir_lut() -> &'static DsdFirLut {
    static LUT: OnceLock<DsdFirLut> = OnceLock::new();
    LUT.get_or_init(|| {
        const TAPS: usize = 64;
        // Cutoff ~0.0155 of DSD64 fs (~43.7 kHz) cleanly removes high-frequency noise shaping
        let fc = 0.0155_f64;
        let mut h = [0.0_f64; TAPS];
        let m = (TAPS - 1) as f64;
        let mut sum = 0.0_f64;
        for (i, coeff) in h.iter_mut().enumerate() {
            let n = i as f64 - m * 0.5;
            let sinc = if n.abs() < 1e-12 {
                2.0 * fc
            } else {
                (2.0 * std::f64::consts::PI * fc * n).sin() / (std::f64::consts::PI * n)
            };
            let w = 0.42
                - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / m).cos()
                + 0.08 * (4.0 * std::f64::consts::PI * i as f64 / m).cos();
            let v = sinc * w;
            *coeff = v;
            sum += v;
        }
        // Normalize unity DC gain with gentle -3dB headroom matching SACD reference level
        let norm = if sum.abs() > 1e-12 { 0.7079 / sum } else { 1.0 };
        for coeff in &mut h {
            *coeff *= norm;
        }

        let mut lsb = [[0.0_f32; 256]; 8];
        let mut msb = [[0.0_f32; 256]; 8];
        for byte_idx in 0..8 {
            for val in 0..256 {
                let mut acc_lsb = 0.0_f64;
                let mut acc_msb = 0.0_f64;
                for bit in 0..8 {
                    let tap = h[byte_idx * 8 + bit];
                    let s_lsb = if ((val >> bit) & 1) != 0 { 1.0 } else { -1.0 };
                    let s_msb = if ((val >> (7 - bit)) & 1) != 0 { 1.0 } else { -1.0 };
                    acc_lsb += s_lsb * tap;
                    acc_msb += s_msb * tap;
                }
                lsb[byte_idx][val] = acc_lsb as f32;
                msb[byte_idx][val] = acc_msb as f32;
            }
        }
        DsdFirLut { lsb, msb }
    })
}

struct ChannelDecimator {
    ring: [u8; 8],
    pos: usize,
    lsb_first: bool,
}

impl ChannelDecimator {
    fn new(lsb_first: bool) -> Self {
        // 0x69 / 0x96 is standard DSD silence pattern (alternating 0/1 -> 0.0 DC)
        Self {
            ring: [0x69; 8],
            pos: 0,
            lsb_first,
        }
    }

    fn reset(&mut self) {
        self.ring = [0x69; 8];
        self.pos = 0;
    }

    #[inline]
    fn push_byte(&mut self, b: u8) {
        self.ring[self.pos] = b;
        self.pos = (self.pos + 1) & 7;
    }

    #[inline]
    fn sample(&self) -> f32 {
        let lut = fir_lut();
        let table = if self.lsb_first { &lut.lsb } else { &lut.msb };
        let mut sum = 0.0_f32;
        for i in 0..8 {
            let idx = (self.pos + i) & 7;
            sum += table[i][self.ring[idx] as usize];
        }
        sum.clamp(-1.0, 1.0)
    }
}

pub fn is_dsd_extension(ext: &str) -> bool {
    matches!(ext.to_ascii_lowercase().as_str(), "dsf" | "dff" | "dsd")
}

pub fn is_dsd_file(path: &Path) -> bool {
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        if is_dsd_extension(ext) {
            return true;
        }
    }
    let Ok(mut f) = File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 16];
    if f.read_exact(&mut magic).is_err() {
        return false;
    }
    &magic[0..4] == b"DSD " || (&magic[0..4] == b"FRM8" && &magic[12..16] == b"DSD ")
}

fn read_u32_le(b: &[u8]) -> u32 {
    u32::from_le_bytes([b[0], b[1], b[2], b[3]])
}
fn read_u64_le(b: &[u8]) -> u64 {
    u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]])
}
fn read_u16_be(b: &[u8]) -> u16 {
    u16::from_be_bytes([b[0], b[1]])
}
fn read_u32_be(b: &[u8]) -> u32 {
    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
}
fn read_u64_be(b: &[u8]) -> u64 {
    u64::from_be_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]])
}

pub fn parse_dsd_header<R: Read + Seek>(reader: &mut R) -> Result<DsdStreamInfo, String> {
    let file_len = reader.seek(SeekFrom::End(0)).map_err(|e| e.to_string())?;
    reader.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;

    let mut magic = [0u8; 4];
    reader.read_exact(&mut magic).map_err(|e| format!("讀取 DSD 頭部失敗: {e}"))?;

    if &magic == b"DSD " {
        // Sony DSF Container
        let mut dsd_rest = [0u8; 24];
        reader.read_exact(&mut dsd_rest).map_err(|e| format!("DSF 頭損壞: {e}"))?;
        let chunk_size = read_u64_le(&dsd_rest[0..8]);
        let metadata_offset = read_u64_le(&dsd_rest[16..24]);
        if chunk_size > 28 {
            reader.seek(SeekFrom::Start(chunk_size)).map_err(|e| e.to_string())?;
        }

        let mut fmt = [0u8; 52];
        reader.read_exact(&mut fmt).map_err(|e| format!("DSF fmt 塊損壞: {e}"))?;
        if &fmt[0..4] != b"fmt " {
            return Err("DSF 缺少 fmt 塊".to_string());
        }
        let fmt_size = read_u64_le(&fmt[4..12]);
        let format_id = read_u32_le(&fmt[16..20]);
        if format_id != 0 {
            return Err("不支援非標準壓縮 DSF 格式".to_string());
        }
        let channels = read_u32_le(&fmt[24..28]).max(1);
        let sample_rate_hz = read_u32_le(&fmt[28..32]);
        let bits_per_sample = read_u32_le(&fmt[32..36]);
        let sample_count_per_channel = read_u64_le(&fmt[36..44]);
        let block_size_per_channel = (read_u32_le(&fmt[44..48]) as usize).max(1);

        if fmt_size > 52 {
            reader
                .seek(SeekFrom::Current((fmt_size - 52) as i64))
                .map_err(|e| e.to_string())?;
        }

        let mut data_hdr = [0u8; 12];
        reader.read_exact(&mut data_hdr).map_err(|e| format!("DSF data 塊損壞: {e}"))?;
        if &data_hdr[0..4] != b"data" {
            return Err("DSF 缺少 data 塊".to_string());
        }
        let data_chunk_size = read_u64_le(&data_hdr[4..12]);
        let data_offset = reader.stream_position().map_err(|e| e.to_string())?;
        let data_byte_len = data_chunk_size
            .saturating_sub(12)
            .min(file_len.saturating_sub(data_offset));

        Ok(DsdStreamInfo {
            kind: DsdContainerKind::Dsf,
            sample_rate_hz: if sample_rate_hz > 0 { sample_rate_hz } else { DSD64_BASE_RATE },
            channels,
            sample_count_per_channel,
            block_size_per_channel,
            lsb_first: bits_per_sample <= 1,
            data_offset,
            data_byte_len,
            metadata_offset,
        })
    } else if &magic == b"FRM8" {
        // Philips DSDIFF (.dff) Container
        let mut frm_rest = [0u8; 12];
        reader.read_exact(&mut frm_rest).map_err(|e| format!("DFF 頭損壞: {e}"))?;
        let form_end = (12 + read_u64_be(&frm_rest[0..8])).min(file_len);
        if &frm_rest[8..12] != b"DSD " {
            return Err("無效的 DFF 表單標識".to_string());
        }

        let mut sample_rate_hz = DSD64_BASE_RATE;
        let mut channels = 2u32;
        let mut data_offset = 0u64;
        let mut data_byte_len = 0u64;
        let mut is_dst = false;

        let mut pos = 16u64;
        while pos + 12 <= form_end {
            reader.seek(SeekFrom::Start(pos)).map_err(|e| e.to_string())?;
            let mut chdr = [0u8; 12];
            if reader.read_exact(&mut chdr).is_err() {
                break;
            }
            let cid = &chdr[0..4];
            let csize = read_u64_be(&chdr[4..12]);
            let body_start = pos + 12;
            let body_end = (body_start + csize).min(form_end);

            if cid == b"PROP" && csize >= 4 {
                let mut ptype = [0u8; 4];
                if reader.read_exact(&mut ptype).is_ok() && &ptype == b"SND " {
                    let mut ppos = body_start + 4;
                    while ppos + 12 <= body_end {
                        reader.seek(SeekFrom::Start(ppos)).map_err(|e| e.to_string())?;
                        let mut shdr = [0u8; 12];
                        if reader.read_exact(&mut shdr).is_err() {
                            break;
                        }
                        let scid = &shdr[0..4];
                        let scsize = read_u64_be(&shdr[4..12]);
                        if scid == b"FS  " && scsize >= 4 {
                            let mut b = [0u8; 4];
                            if reader.read_exact(&mut b).is_ok() {
                                sample_rate_hz = read_u32_be(&b);
                            }
                        } else if scid == b"CHNL" && scsize >= 2 {
                            let mut b = [0u8; 2];
                            if reader.read_exact(&mut b).is_ok() {
                                channels = (read_u16_be(&b) as u32).max(1);
                            }
                        } else if scid == b"CMPR" && scsize >= 4 {
                            let mut b = [0u8; 4];
                            if reader.read_exact(&mut b).is_ok() && &b == b"DST " {
                                is_dst = true;
                            }
                        }
                        let padded = scsize + (scsize & 1);
                        ppos = ppos.saturating_add(12).saturating_add(padded);
                    }
                }
            } else if cid == b"DSD " {
                data_offset = body_start;
                data_byte_len = csize.min(file_len.saturating_sub(body_start));
                break;
            } else if cid == b"DST " {
                is_dst = true;
            }

            let padded = csize + (csize & 1);
            pos = body_start.saturating_add(padded);
        }

        if is_dst {
            return Err("暫不支援 DST 壓縮封裝的 DFF 檔案，請使用未壓縮 DSF/DFF".to_string());
        }
        if data_offset == 0 || data_byte_len == 0 {
            return Err("DFF 檔案中未找到有效 DSD 音軌資料".to_string());
        }

        let sample_count_per_channel = (data_byte_len / channels as u64) * 8;
        Ok(DsdStreamInfo {
            kind: DsdContainerKind::Dff,
            sample_rate_hz: if sample_rate_hz > 0 { sample_rate_hz } else { DSD64_BASE_RATE },
            channels,
            sample_count_per_channel,
            block_size_per_channel: 1,
            lsb_first: false, // DFF stores MSB first
            data_offset,
            data_byte_len,
            metadata_offset: 0,
        })
    } else {
        Err("不支援的 DSD 檔案頭標識".to_string())
    }
}

/// Probes duration and optional embedded ID3v2 tags + album art from `.dsf` / `.dff` / `.dsd`.
pub fn probe_dsd_metadata(path: &Path) -> Option<DsdProbedMetadata> {
    let mut file = File::open(path).ok()?;
    let info = parse_dsd_header(&mut file).ok()?;
    let mut meta = DsdProbedMetadata {
        duration_sec: info.duration_ms() / 1000,
        ..Default::default()
    };

    // Sony DSF files append standard ID3v2 tag right at `metadata_offset`
    if info.kind == DsdContainerKind::Dsf && info.metadata_offset > info.data_offset {
        if file.seek(SeekFrom::Start(info.metadata_offset)).is_ok() {
            let mut id3_bytes = Vec::new();
            if file.take(4 * 1024 * 1024).read_to_end(&mut id3_bytes).is_ok()
                && id3_bytes.len() > 10
                && &id3_bytes[0..3] == b"ID3"
            {
                let cursor = std::io::Cursor::new(id3_bytes);
                if let Ok(probed) = Probe::new(cursor).guess_file_type() {
                    if let Ok(tagged) = probed.read() {
                        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                            if let Some(t) = tag.title() {
                                if !t.trim().is_empty() {
                                    meta.title = Some(t.trim().to_string());
                                }
                            }
                            if let Some(a) = tag.artist() {
                                if !a.trim().is_empty() {
                                    meta.artist = Some(a.trim().to_string());
                                }
                            }
                            if let Some(al) = tag.album() {
                                if !al.trim().is_empty() {
                                    meta.album = Some(al.trim().to_string());
                                }
                            }
                            if let Some(pic) = tag.pictures().first() {
                                meta.cover_bytes = Some(pic.data().to_vec());
                                meta.cover_mime = Some(
                                    pic.mime_type()
                                        .map(|m| m.as_str().to_string())
                                        .unwrap_or_else(|| "image/jpeg".to_string()),
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    Some(meta)
}

/// Decodes a local `.dsf` / `.dff` / `.dsd` file into a `DualDeckMixer` ringbuf producer.
pub fn decode_dsd_file_into_deck(
    file_path: &Path,
    start_position_ms: u64,
    out_rate: u32,
    mut prod: ringbuf::HeapProd<f32>,
    control: Arc<DeckControl>,
    on_spec: impl FnOnce(AudioStreamSpec) + Send + 'static,
    on_error: impl FnOnce(String) + Send + 'static,
) -> Result<(), String> {
    let mut file = match File::open(file_path) {
        Ok(f) => f,
        Err(e) => {
            let msg = format!("無法開啟 DSD 檔案: {e}");
            on_error(msg.clone());
            return Err(msg);
        }
    };

    let info = match parse_dsd_header(&mut file) {
        Ok(i) => i,
        Err(msg) => {
            on_error(msg.clone());
            return Err(msg);
        }
    };

    let dur_ms = info.duration_ms();
    if dur_ms > 0 {
        control.duration_ms.store(dur_ms, Ordering::Relaxed);
    }

    let bitrate_kbps = ((info.sample_rate_hz as u64 * info.channels as u64) / 1000) as u32;
    on_spec(AudioStreamSpec {
        codec: info.dsd_label().to_string(),
        sample_rate: info.sample_rate_hz,
        bit_depth: 1,
        bitrate_kbps,
        channels: info.channels as u16,
        output_sample_rate: out_rate,
        track_seq: control.track_seq,
    });

    let channels = info.channels.max(1) as usize;
    let bytes_per_pcm = info.bytes_per_pcm_frame();
    let total_channel_bytes = info.sample_count_per_channel / 8;

    let mut dec_l = ChannelDecimator::new(info.lsb_first);
    let mut dec_r = ChannelDecimator::new(info.lsb_first);
    let mut resample_pos: f64 = 0.0;
    let mut prev_l: f32 = 0.0;
    let mut prev_r: f32 = 0.0;

    // Position in per-channel DSD bytes
    let ms_to_ch_byte = |ms: u64| -> u64 {
        let bits = (ms as u128 * info.sample_rate_hz as u128) / 1000;
        let bytes = (bits / 8) as u64;
        let aligned = (bytes / bytes_per_pcm as u64) * bytes_per_pcm as u64;
        aligned.min(total_channel_bytes)
    };

    let mut cur_ch_byte = ms_to_ch_byte(start_position_ms);
    control.reset_timeline(start_position_ms.min(dur_ms));

    let block_sz = info.block_size_per_channel.max(1);
    let mut block_buf = vec![0u8; block_sz * channels];
    let mut dff_chunk = vec![0u8; 4096 * channels];
    let mut pcm_interleaved: Vec<f32> = Vec::with_capacity(2048);

    loop {
        if control.stop_flag.load(Ordering::Relaxed) {
            return Ok(());
        }

        let pending_seek = control.seek_request_ms.swap(u64::MAX, Ordering::AcqRel);
        if pending_seek != u64::MAX {
            let clamped = if dur_ms > 0 { pending_seek.min(dur_ms) } else { pending_seek };
            cur_ch_byte = ms_to_ch_byte(clamped);
            dec_l.reset();
            dec_r.reset();
            resample_pos = 0.0;
            prev_l = 0.0;
            prev_r = 0.0;
            control.reset_timeline(clamped);
            control.flush_generation.fetch_add(1, Ordering::AcqRel);
        }

        if cur_ch_byte >= total_channel_bytes {
            control.eof_reached.store(true, Ordering::Release);
            while !control.stop_flag.load(Ordering::Relaxed) {
                let reseek = control.seek_request_ms.swap(u64::MAX, Ordering::AcqRel);
                if reseek != u64::MAX {
                    control.eof_reached.store(false, Ordering::Release);
                    let clamped = if dur_ms > 0 { reseek.min(dur_ms) } else { reseek };
                    cur_ch_byte = ms_to_ch_byte(clamped);
                    dec_l.reset();
                    dec_r.reset();
                    resample_pos = 0.0;
                    prev_l = 0.0;
                    prev_r = 0.0;
                    control.reset_timeline(clamped);
                    control.flush_generation.fetch_add(1, Ordering::AcqRel);
                    break;
                }
                thread::sleep(Duration::from_millis(20));
            }
            if control.eof_reached.load(Ordering::Acquire) {
                return Ok(());
            }
            continue;
        }

        pcm_interleaved.clear();

        match info.kind {
            DsdContainerKind::Dsf => {
                let block_idx = (cur_ch_byte / block_sz as u64) as u64;
                let offset_in_block = (cur_ch_byte % block_sz as u64) as usize;
                let file_off = info.data_offset + block_idx * (block_sz * channels) as u64;
                if file.seek(SeekFrom::Start(file_off)).is_err() {
                    cur_ch_byte = total_channel_bytes;
                    continue;
                }
                let to_read = block_buf.len();
                let mut read_total = 0;
                while read_total < to_read {
                    match file.read(&mut block_buf[read_total..]) {
                        Ok(0) => break,
                        Ok(n) => read_total += n,
                        Err(_) => break,
                    }
                }
                if read_total < block_sz {
                    cur_ch_byte = total_channel_bytes;
                    continue;
                }
                let avail_in_block = block_sz
                    .saturating_sub(offset_in_block)
                    .min((total_channel_bytes - cur_ch_byte) as usize);
                let frames_here = avail_in_block / bytes_per_pcm;
                if frames_here == 0 {
                    cur_ch_byte = total_channel_bytes;
                    continue;
                }

                for f in 0..frames_here {
                    let base = offset_in_block + f * bytes_per_pcm;
                    for k in 0..bytes_per_pcm {
                        let bl = block_buf[base + k];
                        let br = if channels >= 2 && block_sz + base + k < read_total {
                            block_buf[block_sz + base + k]
                        } else {
                            bl
                        };
                        dec_l.push_byte(bl);
                        dec_r.push_byte(br);
                    }
                    pcm_interleaved.push(dec_l.sample());
                    pcm_interleaved.push(dec_r.sample());
                }
                cur_ch_byte += (frames_here * bytes_per_pcm) as u64;
            }
            DsdContainerKind::Dff => {
                let rem_ch_bytes = (total_channel_bytes - cur_ch_byte) as usize;
                let max_ch_bytes = (dff_chunk.len() / channels).min(rem_ch_bytes);
                let aligned_ch_bytes = (max_ch_bytes / bytes_per_pcm) * bytes_per_pcm;
                if aligned_ch_bytes == 0 {
                    cur_ch_byte = total_channel_bytes;
                    continue;
                }
                let file_off = info.data_offset + cur_ch_byte * channels as u64;
                if file.seek(SeekFrom::Start(file_off)).is_err() {
                    cur_ch_byte = total_channel_bytes;
                    continue;
                }
                let byte_target = aligned_ch_bytes * channels;
                let mut read_total = 0;
                while read_total < byte_target {
                    match file.read(&mut dff_chunk[read_total..byte_target]) {
                        Ok(0) => break,
                        Ok(n) => read_total += n,
                        Err(_) => break,
                    }
                }
                let read_ch_bytes = read_total / channels;
                let frames_here = read_ch_bytes / bytes_per_pcm;
                if frames_here == 0 {
                    cur_ch_byte = total_channel_bytes;
                    continue;
                }
                for f in 0..frames_here {
                    for k in 0..bytes_per_pcm {
                        let byte_frame = (f * bytes_per_pcm + k) * channels;
                        let bl = dff_chunk[byte_frame];
                        let br = if channels >= 2 {
                            dff_chunk[byte_frame + 1]
                        } else {
                            bl
                        };
                        dec_l.push_byte(bl);
                        dec_r.push_byte(br);
                    }
                    pcm_interleaved.push(dec_l.sample());
                    pcm_interleaved.push(dec_r.sample());
                }
                cur_ch_byte += (frames_here * bytes_per_pcm) as u64;
            }
        }

        let in_frames = pcm_interleaved.len() / 2;
        if in_frames == 0 {
            continue;
        }

        let cur_out_rate = control
            .output_sample_rate
            .load(Ordering::Relaxed)
            .max(out_rate.min(8_000))
            .max(8_000);
        let speed = (control.speed_milli.load(Ordering::Relaxed) as f64 / 1000.0).clamp(0.5, 2.0);
        let step = (TARGET_PCM_RATE as f64 * speed) / cur_out_rate as f64;

        let mut aborted_for_seek = false;
        while resample_pos < in_frames as f64 {
            if control.stop_flag.load(Ordering::Relaxed) {
                return Ok(());
            }
            if control.seek_request_ms.load(Ordering::Acquire) != u64::MAX {
                aborted_for_seek = true;
                break;
            }
            let idx = resample_pos.floor() as usize;
            let frac = (resample_pos - idx as f64) as f32;
            let (l0, r0) = if idx == 0 {
                (prev_l, prev_r)
            } else {
                let b = (idx - 1) * 2;
                (pcm_interleaved[b], pcm_interleaved[b + 1])
            };
            let b1 = idx * 2;
            let l1 = pcm_interleaved.get(b1).copied().unwrap_or(l0);
            let r1 = pcm_interleaved.get(b1 + 1).copied().unwrap_or(r0);

            let out_l = l0 + (l1 - l0) * frac;
            let out_r = r0 + (r1 - r0) * frac;

            while prod.vacant_len() < 2 {
                if control.stop_flag.load(Ordering::Relaxed) {
                    return Ok(());
                }
                if control.seek_request_ms.load(Ordering::Acquire) != u64::MAX {
                    aborted_for_seek = true;
                    break;
                }
                thread::sleep(Duration::from_millis(2));
            }
            if aborted_for_seek {
                break;
            }
            let _ = prod.try_push(out_l);
            let _ = prod.try_push(out_r);
            resample_pos += step;
        }

        if aborted_for_seek {
            continue;
        }
        prev_l = pcm_interleaved[(in_frames - 1) * 2];
        prev_r = pcm_interleaved[(in_frames - 1) * 2 + 1];
        resample_pos -= in_frames as f64;
    }
}

/// Ensures cached cover bytes extracted from DSF ID3v2 are persisted for fast UI rendering.
pub fn write_dsd_cover_to_cache(
    bytes: &[u8],
    mime: &str,
    cover_cache_dir: &Path,
    short_hash: &str,
) -> Option<String> {
    let ext = if mime.contains("png") {
        "png"
    } else if mime.contains("webp") {
        "webp"
    } else {
        "jpg"
    };
    let out = cover_cache_dir.join(format!("{short_hash}.{ext}"));
    if !out.exists() {
        let _ = fs::create_dir_all(cover_cache_dir);
        fs::write(&out, bytes).ok()?;
    }
    Some(out.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn build_minimal_dsf(sample_rate: u32, sample_count: u64, fill_byte: u8) -> Vec<u8> {
        let block_sz: u32 = 4096;
        let data_payload_len = (block_sz * 2) as u64;
        let total_size = 28 + 52 + 12 + data_payload_len;
        let mut out = Vec::with_capacity(total_size as usize);
        // DSD chunk (28 bytes)
        out.extend_from_slice(b"DSD ");
        out.extend_from_slice(&28u64.to_le_bytes());
        out.extend_from_slice(&total_size.to_le_bytes());
        out.extend_from_slice(&0u64.to_le_bytes());
        // fmt chunk (52 bytes)
        out.extend_from_slice(b"fmt ");
        out.extend_from_slice(&52u64.to_le_bytes());
        out.extend_from_slice(&1u32.to_le_bytes()); // format version
        out.extend_from_slice(&0u32.to_le_bytes()); // DSD raw
        out.extend_from_slice(&2u32.to_le_bytes()); // stereo
        out.extend_from_slice(&2u32.to_le_bytes()); // channel num
        out.extend_from_slice(&sample_rate.to_le_bytes());
        out.extend_from_slice(&1u32.to_le_bytes()); // bits per sample (LSB)
        out.extend_from_slice(&sample_count.to_le_bytes());
        out.extend_from_slice(&block_sz.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        // data chunk
        out.extend_from_slice(b"data");
        out.extend_from_slice(&(12 + data_payload_len).to_le_bytes());
        out.resize(out.len() + data_payload_len as usize, fill_byte);
        out
    }

    #[test]
    fn parses_dsf_header_and_computes_exact_duration() {
        let raw = build_minimal_dsf(2_822_400, 2_822_400 * 10, 0x69);
        let mut cur = Cursor::new(raw);
        let info = parse_dsd_header(&mut cur).expect("should parse DSF");
        assert_eq!(info.kind, DsdContainerKind::Dsf);
        assert_eq!(info.channels, 2);
        assert_eq!(info.sample_rate_hz, 2_822_400);
        assert_eq!(info.duration_ms(), 10_000);
        assert_eq!(info.dsd_label(), "DSD64");
        assert_eq!(info.bytes_per_pcm_frame(), 4);
    }

    #[test]
    fn fir_decimator_outputs_zero_dc_for_silence_and_positive_for_all_ones() {
        let mut dec = ChannelDecimator::new(true);
        for _ in 0..16 {
            dec.push_byte(0x69); // DSD silence pattern
        }
        assert!(dec.sample().abs() < 0.01, "DSD silence should have ~0 DC");

        for _ in 0..16 {
            dec.push_byte(0xFF); // +1 full scale
        }
        let peak = dec.sample();
        assert!(peak > 0.65 && peak <= 0.75, "expected ~0.708 SACD 0dB, got {peak}");
    }
}
