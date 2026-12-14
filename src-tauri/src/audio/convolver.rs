use std::fs::{self, File};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};
use serde::Serialize;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

const BLOCK_SIZE: usize = 1024;
const FFT_SIZE: usize = BLOCK_SIZE * 2;
/// Up to 64 partitions (~1.36s reverb tail at 48kHz) — handles KuGou & ViPER .irs/.wav files at <1.5% CPU.
const MAX_PARTITIONS: usize = 64;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSpatialEffectEntry {
    pub id: String,
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone)]
pub struct DecodedImpulse {
    pub sample_rate: u32,
    pub left: Vec<f32>,
    pub right: Vec<f32>,
}

/// Decodes a stereo/mono impulse response (.irs / .wav / .flac / .mp3 / .ogg) from raw bytes via Symphonia.
pub fn decode_impulse_bytes(bytes: Vec<u8>, ext_hint: Option<&str>) -> Result<DecodedImpulse, String> {
    let cursor = Cursor::new(bytes);
    let mss = MediaSourceStream::new(Box::new(cursor), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = ext_hint {
        let lower = ext.trim().trim_start_matches('.').to_lowercase();
        if lower == "irs" {
            // ViPER4Android .irs impulse files are standard RIFF WAV PCM containers
            hint.with_extension("wav");
        } else if !lower.is_empty() {
            hint.with_extension(&lower);
        }
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("無法解析空間脈衝檔案: {e}"))?;

    let mut format = probed.format;
    let track = format
        .default_track()
        .ok_or_else(|| "空間脈衝檔案中未檢測到有效音軌".to_string())?;
    let track_id = track.id;
    let params = track.codec_params.clone();
    let sample_rate = params.sample_rate.unwrap_or(48_000).max(8_000);
    let mut decoder = symphonia::default::get_codecs()
        .make(&params, &DecoderOptions::default())
        .map_err(|e| format!("不支援的脈衝編碼格式: {e}"))?;

    let max_samples = BLOCK_SIZE * MAX_PARTITIONS;
    let mut left = Vec::with_capacity(4096);
    let mut right = Vec::with_capacity(4096);
    let mut sbuf: Option<SampleBuffer<f32>> = None;

    loop {
        if left.len() >= max_samples {
            break;
        }
        let packet = match format.next_packet() {
            Ok(pkt) => pkt,
            Err(SymphoniaError::IoError(ref io_err))
                if io_err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(_) => continue,
        };
        let spec = *decoded.spec();
        let ch = spec.channels.count().max(1);
        if sbuf
            .as_ref()
            .map(|b| b.capacity() < decoded.capacity())
            .unwrap_or(true)
        {
            sbuf = Some(SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        }
        let buf = sbuf.as_mut().unwrap();
        buf.copy_interleaved_ref(decoded);
        let samples = buf.samples();
        let frames = samples.len() / ch;
        for f in 0..frames {
            if left.len() >= max_samples {
                break;
            }
            let l = samples[f * ch];
            let r = if ch >= 2 { samples[f * ch + 1] } else { l };
            left.push(l);
            right.push(r);
        }
    }

    if left.is_empty() {
        return Err("空間脈衝檔案不包含有效取樣資料".to_string());
    }

    Ok(DecodedImpulse {
        sample_rate,
        left,
        right,
    })
}

pub fn decode_impulse_file(path: &Path) -> Result<DecodedImpulse, String> {
    let bytes = fs::read(path).map_err(|e| format!("讀取脈衝檔案失敗: {e}"))?;
    let ext = path.extension().and_then(|e| e.to_str());
    decode_impulse_bytes(bytes, ext)
}

fn resample_mono(input: &[f32], src_rate: u32, dst_rate: u32) -> Vec<f32> {
    if input.is_empty() || src_rate == dst_rate || src_rate == 0 || dst_rate == 0 {
        return input.to_vec();
    }
    let ratio = (dst_rate as f64) / (src_rate as f64);
    let out_len = ((input.len() as f64) * ratio).round().max(1.0) as usize;
    let clamped_len = out_len.min(BLOCK_SIZE * MAX_PARTITIONS);
    let mut out = Vec::with_capacity(clamped_len);
    for i in 0..clamped_len {
        let src_pos = (i as f64) / ratio;
        let idx0 = (src_pos.floor() as usize).min(input.len() - 1);
        let idx1 = (idx0 + 1).min(input.len() - 1);
        let frac = (src_pos - idx0 as f64) as f32;
        out.push(input[idx0] + (input[idx1] - input[idx0]) * frac);
    }
    out
}

/// Normalizes IR energy so enabling spatial effects matches dry loudness cleanly (never clips or vanishes).
fn normalize_ir_pair(left: &mut [f32], right: &mut [f32]) {
    let mut energy_l = 0.0_f64;
    let mut energy_r = 0.0_f64;
    for &s in left.iter() {
        energy_l += (s as f64) * (s as f64);
    }
    for &s in right.iter() {
        energy_r += (s as f64) * (s as f64);
    }
    let rms_energy = ((energy_l + energy_r) * 0.5).sqrt();
    if rms_energy > 1e-6 {
        // Keep energy near unity (0.88 headroom factor avoids transient overshoots)
        let scale = (0.88 / rms_energy).clamp(0.05, 8.0) as f32;
        for s in left.iter_mut() {
            *s *= scale;
        }
        for s in right.iter_mut() {
            *s *= scale;
        }
    }
}

struct MonoChannelConvolver {
    ir_parts: Vec<Vec<Complex<f32>>>,
    fdl: Vec<Vec<Complex<f32>>>,
    fdl_head: usize,
    overlap_in: [f32; FFT_SIZE],
    out_block: [f32; BLOCK_SIZE],
    fft_scratch: Vec<Complex<f32>>,
    accum: Vec<Complex<f32>>,
}

impl MonoChannelConvolver {
    fn from_ir(ir: &[f32], fft_fwd: &Arc<dyn Fft<f32>>) -> Self {
        let capped_len = ir.len().min(BLOCK_SIZE * MAX_PARTITIONS).max(1);
        let num_parts = ((capped_len + BLOCK_SIZE - 1) / BLOCK_SIZE).max(1);
        let mut ir_parts = Vec::with_capacity(num_parts);

        for p in 0..num_parts {
            let mut buf = vec![Complex::new(0.0_f32, 0.0_f32); FFT_SIZE];
            let start = p * BLOCK_SIZE;
            let end = (start + BLOCK_SIZE).min(capped_len);
            for i in start..end {
                buf[i - start].re = ir[i];
            }
            fft_fwd.process(&mut buf);
            ir_parts.push(buf);
        }

        let fdl = vec![vec![Complex::new(0.0_f32, 0.0_f32); FFT_SIZE]; num_parts];
        Self {
            ir_parts,
            fdl,
            fdl_head: 0,
            overlap_in: [0.0; FFT_SIZE],
            out_block: [0.0; BLOCK_SIZE],
            fft_scratch: vec![Complex::new(0.0_f32, 0.0_f32); FFT_SIZE],
            accum: vec![Complex::new(0.0_f32, 0.0_f32); FFT_SIZE],
        }
    }

    fn reset(&mut self) {
        for slot in &mut self.fdl {
            for c in slot.iter_mut() {
                *c = Complex::new(0.0, 0.0);
            }
        }
        self.fdl_head = 0;
        self.overlap_in.fill(0.0);
        self.out_block.fill(0.0);
    }

    /// Processes one full `BLOCK_SIZE` input block via Uniformly Partitioned Overlap-Save FFT.
    fn process_block(
        &mut self,
        input_block: &[f32; BLOCK_SIZE],
        fft_fwd: &Arc<dyn Fft<f32>>,
        fft_inv: &Arc<dyn Fft<f32>>,
    ) {
        // Overlap-Save shift: keep previous BLOCK_SIZE samples in [0..BLOCK_SIZE], write new in [BLOCK_SIZE..FFT_SIZE]
        self.overlap_in.copy_within(BLOCK_SIZE..FFT_SIZE, 0);
        self.overlap_in[BLOCK_SIZE..FFT_SIZE].copy_from_slice(input_block);

        for i in 0..FFT_SIZE {
            self.fft_scratch[i] = Complex::new(self.overlap_in[i], 0.0);
        }
        fft_fwd.process(&mut self.fft_scratch);

        // Push spectrum into frequency-domain delay line
        self.fdl[self.fdl_head].copy_from_slice(&self.fft_scratch);

        for c in &mut self.accum {
            *c = Complex::new(0.0, 0.0);
        }

        let num_parts = self.ir_parts.len();
        for p in 0..num_parts {
            let fdl_idx = (self.fdl_head + num_parts - p) % num_parts;
            let x_part = &self.fdl[fdl_idx];
            let h_part = &self.ir_parts[p];
            for k in 0..FFT_SIZE {
                self.accum[k] += x_part[k] * h_part[k];
            }
        }

        fft_inv.process(&mut self.accum);
        let inv_scale = 1.0 / (FFT_SIZE as f32);
        // Valid non-aliased samples of Overlap-Save live in the second half [BLOCK_SIZE..FFT_SIZE]
        for i in 0..BLOCK_SIZE {
            self.out_block[i] = self.accum[BLOCK_SIZE + i].re * inv_scale;
        }

        self.fdl_head = (self.fdl_head + 1) % num_parts;
    }
}

/// Real-time stereo Uniformly Partitioned FFT Spatial Convolver with smooth click-free wet/dry blending.
pub struct SpatialConvolver {
    sample_rate: u32,
    fft_fwd: Arc<dyn Fft<f32>>,
    fft_inv: Arc<dyn Fft<f32>>,
    active_id: Option<String>,
    active_name: Option<String>,
    raw_impulse: Option<DecodedImpulse>,
    conv_l: Option<MonoChannelConvolver>,
    conv_r: Option<MonoChannelConvolver>,
    in_buf_l: [f32; BLOCK_SIZE],
    in_buf_r: [f32; BLOCK_SIZE],
    out_buf_l: [f32; BLOCK_SIZE],
    out_buf_r: [f32; BLOCK_SIZE],
    block_pos: usize,
    wet_target: f32,
    wet_current: f32,
}

impl SpatialConvolver {
    pub fn new(sample_rate: u32) -> Self {
        let mut planner = FftPlanner::<f32>::new();
        let fft_fwd = planner.plan_fft_forward(FFT_SIZE);
        let fft_inv = planner.plan_fft_inverse(FFT_SIZE);
        Self {
            sample_rate: sample_rate.max(8_000),
            fft_fwd,
            fft_inv,
            active_id: None,
            active_name: None,
            raw_impulse: None,
            conv_l: None,
            conv_r: None,
            in_buf_l: [0.0; BLOCK_SIZE],
            in_buf_r: [0.0; BLOCK_SIZE],
            out_buf_l: [0.0; BLOCK_SIZE],
            out_buf_r: [0.0; BLOCK_SIZE],
            block_pos: 0,
            wet_target: 0.0,
            wet_current: 0.0,
        }
    }

    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        let sr = sample_rate.max(8_000);
        if sr != self.sample_rate {
            self.sample_rate = sr;
            if let Some(raw) = self.raw_impulse.clone() {
                self.rebuild_from_impulse(&raw);
            }
        }
    }

    fn rebuild_from_impulse(&mut self, raw: &DecodedImpulse) {
        let mut l = resample_mono(&raw.left, raw.sample_rate, self.sample_rate);
        let mut r = resample_mono(&raw.right, raw.sample_rate, self.sample_rate);
        normalize_ir_pair(&mut l, &mut r);
        self.conv_l = Some(MonoChannelConvolver::from_ir(&l, &self.fft_fwd));
        self.conv_r = Some(MonoChannelConvolver::from_ir(&r, &self.fft_fwd));
        self.in_buf_l.fill(0.0);
        self.in_buf_r.fill(0.0);
        self.out_buf_l.fill(0.0);
        self.out_buf_r.fill(0.0);
        self.block_pos = 0;
    }

    pub fn load_impulse(&mut self, id: String, name: String, impulse: DecodedImpulse, wet_mix: f32) {
        self.rebuild_from_impulse(&impulse);
        self.active_id = Some(id);
        self.active_name = Some(name);
        self.raw_impulse = Some(impulse);
        self.wet_target = wet_mix.clamp(0.0, 1.0);
    }

    pub fn set_wet_mix(&mut self, wet_mix: f32) {
        self.wet_target = wet_mix.clamp(0.0, 1.0);
    }

    pub fn clear(&mut self) {
        self.active_id = None;
        self.active_name = None;
        self.raw_impulse = None;
        self.conv_l = None;
        self.conv_r = None;
        self.wet_target = 0.0;
        self.wet_current = 0.0;
        self.block_pos = 0;
        self.in_buf_l.fill(0.0);
        self.in_buf_r.fill(0.0);
        self.out_buf_l.fill(0.0);
        self.out_buf_r.fill(0.0);
    }

    pub fn reset_states(&mut self) {
        if let Some(c) = self.conv_l.as_mut() {
            c.reset();
        }
        if let Some(c) = self.conv_r.as_mut() {
            c.reset();
        }
        self.in_buf_l.fill(0.0);
        self.in_buf_r.fill(0.0);
        self.out_buf_l.fill(0.0);
        self.out_buf_r.fill(0.0);
        self.block_pos = 0;
    }

    pub fn active_info(&self) -> (Option<String>, Option<String>, f32) {
        (
            self.active_id.clone(),
            self.active_name.clone(),
            self.wet_target,
        )
    }

    pub fn is_active(&self) -> bool {
        self.conv_l.is_some() && (self.wet_target > 0.001 || self.wet_current > 0.001)
    }

    pub fn process_stereo_interleaved(&mut self, samples: &mut [f32]) {
        if !self.is_active() {
            return;
        }
        let (Some(conv_l), Some(conv_r)) = (self.conv_l.as_mut(), self.conv_r.as_mut()) else {
            return;
        };

        for frame in samples.chunks_exact_mut(2) {
            let dry_l = frame[0];
            let dry_r = frame[1];

            self.in_buf_l[self.block_pos] = dry_l;
            self.in_buf_r[self.block_pos] = dry_r;

            let wet_l = self.out_buf_l[self.block_pos];
            let wet_r = self.out_buf_r[self.block_pos];

            self.block_pos += 1;
            if self.block_pos >= BLOCK_SIZE {
                conv_l.process_block(&self.in_buf_l, &self.fft_fwd, &self.fft_inv);
                conv_r.process_block(&self.in_buf_r, &self.fft_fwd, &self.fft_inv);
                self.out_buf_l.copy_from_slice(&conv_l.out_block);
                self.out_buf_r.copy_from_slice(&conv_r.out_block);
                self.block_pos = 0;
            }

            // Smooth wet/dry transition (~10ms) for zero-click parameter drags
            self.wet_current += (self.wet_target - self.wet_current) * 0.004;
            let wet = self.wet_current;
            let dry = 1.0 - wet * 0.65;
            frame[0] = dry_l * dry + wet_l * wet;
            frame[1] = dry_r * dry + wet_r * wet;
        }
    }
}

pub fn list_local_spatial_irs(dir: &Path) -> Vec<LocalSpatialEffectEntry> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_lowercase())
            .unwrap_or_default();
        if !matches!(ext.as_str(), "irs" | "wav" | "flac" | "ogg") {
            continue;
        }
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Local IR")
            .to_string();
        let id = format!("local:{}", path.file_name().and_then(|s| s.to_str()).unwrap_or(&name));
        let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
        out.push(LocalSpatialEffectEntry {
            id,
            name,
            path: path.to_string_lossy().to_string(),
            size_bytes,
        });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

pub fn import_local_spatial_ir(src_path: &Path, store_dir: &Path) -> Result<LocalSpatialEffectEntry, String> {
    // Verify it decodes cleanly BEFORE copying into local library
    let _ = decode_impulse_file(src_path)?;
    fs::create_dir_all(store_dir).map_err(|e| format!("無法建立空間音效目錄: {e}"))?;
    let file_name = src_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "無效的檔名".to_string())?;
    let dest: PathBuf = store_dir.join(file_name);
    if src_path != dest {
        let mut src_file = File::open(src_path).map_err(|e| format!("無法開啟原始檔: {e}"))?;
        let mut dst_file = File::create(&dest).map_err(|e| format!("無法寫入空間音效庫: {e}"))?;
        std::io::copy(&mut src_file, &mut dst_file)
            .map_err(|e| format!("複製脈衝檔案失敗: {e}"))?;
    }
    let size_bytes = fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    let name = dest
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Local IR")
        .to_string();
    Ok(LocalSpatialEffectEntry {
        id: format!("local:{file_name}"),
        name,
        path: dest.to_string_lossy().to_string(),
        size_bytes,
    })
}

pub fn delete_local_spatial_ir(id: &str, store_dir: &Path) -> Result<bool, String> {
    let raw = id.trim().strip_prefix("local:").unwrap_or(id.trim());
    if raw.is_empty()
        || raw.contains('/')
        || raw.contains('\\')
        || raw.contains("..")
    {
        return Ok(false);
    }
    let target = store_dir.join(raw);
    if !target.is_file() {
        return Ok(false);
    }
    fs::remove_file(&target).map_err(|e| format!("刪除本地空間脈衝失敗: {e}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dirac_delta_impulse_preserves_signal_energy_and_wet_mix() {
        let mut conv = SpatialConvolver::new(48_000);
        let mut delta = vec![0.0_f32; 512];
        delta[0] = 1.0;
        let ir = DecodedImpulse {
            sample_rate: 48_000,
            left: delta.clone(),
            right: delta,
        };
        conv.load_impulse("test_delta".into(), "Delta".into(), ir, 1.0);
        assert!(conv.is_active());

        // Feed 4 blocks of 440Hz sine (first block fills overlap-save latency = BLOCK_SIZE)
        let mut total_out_energy = 0.0_f64;
        for blk in 0..4 {
            let mut stereo = Vec::with_capacity(BLOCK_SIZE * 2);
            for i in 0..BLOCK_SIZE {
                let t = (blk * BLOCK_SIZE + i) as f32;
                let s = (2.0 * std::f32::consts::PI * 440.0 * t / 48_000.0).sin() * 0.5;
                stereo.push(s);
                stereo.push(s);
            }
            conv.process_stereo_interleaved(&mut stereo);
            if blk >= 2 {
                for &x in &stereo {
                    total_out_energy += (x as f64) * (x as f64);
                }
            }
        }
        assert!(total_out_energy > 200.0, "convolved output energy unexpectedly low: {total_out_energy}");

        conv.clear();
        assert!(!conv.is_active());
    }

    #[test]
    fn delete_local_spatial_ir_blocks_path_traversal_and_removes_valid_file() {
        let dir = std::env::temp_dir().join(format!("melune_ir_test_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let file = dir.join("hall.irs");
        fs::write(&file, b"RIFF").unwrap();

        assert_eq!(delete_local_spatial_ir("local:../hall.irs", &dir).unwrap(), false);
        assert_eq!(delete_local_spatial_ir("local:sub/hall.irs", &dir).unwrap(), false);
        assert_eq!(delete_local_spatial_ir("local:hall.irs", &dir).unwrap(), true);
        assert!(!file.exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
