use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, SampleFormat, Stream, StreamConfig};
use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::HeapRb;
use serde::Serialize;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, SeekMode, SeekTo};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::{Time, TimeBase};

use super::dsp::MeluneDspProcessor;
use super::mixer::{AudioStreamSpec, DeckControl};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAudioOutputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub is_selected: bool,
}

pub const SPECTRUM_BAND_COUNT: usize = 16;

/// 16 logarithmically spaced center frequencies (55 Hz – 15.6 kHz) for real-time audio spectrum visualization.
const SPECTRUM_CENTER_FREQS_HZ: [f32; SPECTRUM_BAND_COUNT] = [
    55.0, 90.0, 145.0, 220.0, 330.0, 490.0, 720.0, 1050.0, 1520.0, 2200.0, 3150.0, 4500.0, 6400.0,
    9000.0, 12200.0, 15600.0,
];

pub struct SharedAudioControl {
    pub playing: AtomicBool,
    pub stop_flag: AtomicBool,
    pub repeat_one: AtomicBool,
    pub seek_request_ms: AtomicU64, // u64::MAX means no pending seek
    pub position_ms: AtomicU64,
    pub duration_ms: AtomicU64,
    pub timeline_base_ms: AtomicU64,
    pub played_frames: AtomicU64,
    pub output_sample_rate: AtomicU32,
    pub flush_generation: AtomicU64,
    pub speed_milli: AtomicU64, // 1000 = 1.0x
    pub rms_energy_milli: AtomicU32, // 0..=1000 smoothed RMS audio pulse
    pub spectrum_bins: [AtomicU8; SPECTRUM_BAND_COUNT], // 0..=255 smoothed 16-band magnitudes
    pub dsp: Mutex<MeluneDspProcessor>,
}

impl SharedAudioControl {
    pub fn new() -> Self {
        Self {
            playing: AtomicBool::new(false),
            stop_flag: AtomicBool::new(false),
            repeat_one: AtomicBool::new(false),
            seek_request_ms: AtomicU64::new(u64::MAX),
            position_ms: AtomicU64::new(0),
            duration_ms: AtomicU64::new(0),
            timeline_base_ms: AtomicU64::new(0),
            played_frames: AtomicU64::new(0),
            output_sample_rate: AtomicU32::new(48_000),
            flush_generation: AtomicU64::new(0),
            speed_milli: AtomicU64::new(1000),
            rms_energy_milli: AtomicU32::new(0),
            spectrum_bins: std::array::from_fn(|_| AtomicU8::new(0)),
            dsp: Mutex::new(MeluneDspProcessor::new(48_000)),
        }
    }

    pub fn snapshot_spectrum(&self) -> Vec<u8> {
        if !self.playing.load(Ordering::Relaxed) {
            return vec![0; SPECTRUM_BAND_COUNT];
        }
        self.spectrum_bins
            .iter()
            .map(|b| b.load(Ordering::Relaxed))
            .collect()
    }

    pub fn update_rms_energy_from_stereo(&self, stereo: &[f32]) {
        if stereo.is_empty() {
            self.rms_energy_milli.store(0, Ordering::Relaxed);
            for bin in &self.spectrum_bins {
                bin.store(0, Ordering::Relaxed);
            }
            return;
        }
        let mut sum_sq = 0.0f64;
        for &s in stereo {
            let v = s as f64;
            sum_sq += v * v;
        }
        let rms = (sum_sq / (stereo.len() as f64)).sqrt();
        // Perceptual punch curve so acoustic/vocal peaks animate UI aura vividly without clipping
        let scaled = ((rms * 2.15).clamp(0.0, 1.0) * 1000.0).round() as u32;
        let prev = self.rms_energy_milli.load(Ordering::Relaxed);
        let smoothed = if scaled >= prev {
            (prev * 3 + scaled * 5) / 8
        } else {
            (prev * 5 + scaled * 3) / 8
        };
        self.rms_energy_milli
            .store(smoothed.min(1000), Ordering::Relaxed);

        // Zero-allocation 16-band Goertzel analyzer over up to 256 mono frames (~3µs)
        let total_frames = stereo.len() / 2;
        if total_frames < 8 || rms < 1e-5 {
            for bin in &self.spectrum_bins {
                let p = bin.load(Ordering::Relaxed) as u16;
                bin.store(((p * 5) / 8) as u8, Ordering::Relaxed);
            }
            return;
        }

        let n = total_frames.min(256);
        let mut mono = [0.0f32; 256];
        let stride = (total_frames / n).max(1);
        let n_minus_1 = (n.saturating_sub(1)).max(1) as f32;
        for i in 0..n {
            let idx = (i * stride) * 2;
            let l = stereo[idx];
            let r = stereo[idx + 1];
            // Light Hann window reduces spectral leakage across neighboring bands
            let w = 0.5 * (1.0 - (2.0 * std::f32::consts::PI * (i as f32) / n_minus_1).cos());
            mono[i] = 0.5 * (l + r) * w;
        }

        let sr = (self.output_sample_rate.load(Ordering::Relaxed).max(8_000) as f32) / (stride as f32);
        let nyquist = sr * 0.48;
        let inv_n = 4.0 / (n as f32); // Compensates 0.5 average gain of Hann window

        for (band_idx, &center_hz) in SPECTRUM_CENTER_FREQS_HZ.iter().enumerate() {
            let clamped_hz = center_hz.min(nyquist);
            let omega = 2.0 * std::f32::consts::PI * clamped_hz / sr;
            let coeff = 2.0 * omega.cos();
            let mut s1 = 0.0f32;
            let mut s2 = 0.0f32;
            for &x in &mono[..n] {
                let s0 = x + coeff * s1 - s2;
                s2 = s1;
                s1 = s0;
            }
            let power = (s1 * s1 + s2 * s2 - coeff * s1 * s2).max(0.0);
            let mag = power.sqrt() * inv_n;
            // Subtle pink-noise frequency tilt (+6dB across highs) + sqrt perceptual compression
            let tilt = 1.0 + (band_idx as f32) * 0.14;
            let norm = (mag * 1.85 * tilt).sqrt().clamp(0.0, 1.0);
            let target = (norm * 255.0).round() as u16;
            let prev_bin = self.spectrum_bins[band_idx].load(Ordering::Relaxed) as u16;
            let next_bin = if target >= prev_bin {
                (prev_bin * 2 + target * 6) / 8
            } else {
                (prev_bin * 5 + target * 3) / 8
            };
            self.spectrum_bins[band_idx].store(next_bin.min(255) as u8, Ordering::Relaxed);
        }
    }

    /// Frame-accurate real-time playback timeline computed from actual cpal output frames consumed.
    pub fn current_position_ms(&self) -> u64 {
        let base = self.timeline_base_ms.load(Ordering::Acquire);
        let frames = self.played_frames.load(Ordering::Relaxed);
        let rate = self.output_sample_rate.load(Ordering::Relaxed).max(8_000) as u128;
        let speed_milli = self.speed_milli.load(Ordering::Relaxed).clamp(500, 2000) as u128;
        let elapsed_ms = ((frames as u128) * speed_milli) / rate;
        let raw = base.saturating_add(elapsed_ms as u64);
        let dur = self.duration_ms.load(Ordering::Relaxed);
        if dur > 0 {
            raw.min(dur)
        } else {
            raw
        }
    }

    pub fn reset_timeline(&self, new_pos_ms: u64) {
        let dur = self.duration_ms.load(Ordering::Relaxed);
        let clamped = if dur > 0 { new_pos_ms.min(dur) } else { new_pos_ms };
        self.timeline_base_ms.store(clamped, Ordering::Release);
        self.played_frames.store(0, Ordering::Release);
        self.position_ms.store(clamped, Ordering::Release);
    }

    pub fn request_seek(&self, target_ms: u64) -> u64 {
        let dur = self.duration_ms.load(Ordering::Relaxed);
        let clamped = if dur > 0 { target_ms.min(dur) } else { target_ms };
        self.seek_request_ms.store(clamped, Ordering::Release);
        self.reset_timeline(clamped);
        // Trigger immediate ringbuf flush in the cpal audio callback for zero-latency seek response
        self.flush_generation.fetch_add(1, Ordering::AcqRel);
        clamped
    }

    pub fn commit_speed_change(&self, new_speed_milli: u64) {
        let cur = self.current_position_ms();
        self.reset_timeline(cur);
        self.speed_milli
            .store(new_speed_milli.clamp(500, 2000), Ordering::Release);
    }
}

pub fn is_bluetooth_handsfree_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("hands-free")
        || lower.contains("handsfree")
        || lower.contains("ag audio")
        || lower.contains("headset earphone")
        || lower.contains("免提")
        || lower.contains("擴音")
}

fn extract_bt_device_stem(name: &str) -> String {
    let inner = if let (Some(open), Some(close)) = (name.find('('), name.rfind(')')) {
        if close > open + 1 {
            &name[open + 1..close]
        } else {
            name
        }
    } else {
        name
    };
    let mut stem = inner.to_ascii_lowercase();
    for noise in [
        "hands-free ag audio",
        "hands-free",
        "handsfree",
        "ag audio",
        "stereo",
        "avrcp",
        "擴音音訊",
        "擴音",
        "立體聲",
    ] {
        stem = stem.replace(noise, " ");
    }
    stem.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// If Windows routes default output to a degraded 16kHz mono Bluetooth Hands-Free (HFP/AG Audio)
/// endpoint while the same headset's stereo A2DP endpoint is available, prefer the stereo endpoint.
pub fn pick_preferred_stereo_name(default_name: &str, all_names: &[String]) -> Option<String> {
    if !is_bluetooth_handsfree_name(default_name) {
        return None;
    }
    let stem = extract_bt_device_stem(default_name);
    if stem.len() >= 3 {
        if let Some(matched) = all_names
            .iter()
            .find(|n| !is_bluetooth_handsfree_name(n) && n.to_ascii_lowercase().contains(&stem))
        {
            return Some(matched.clone());
        }
    }
    None
}

pub fn list_output_devices(selected_id: Option<&str>) -> Vec<DesktopAudioOutputDevice> {
    let host = cpal::default_host();
    let raw_default_name = host
        .default_output_device()
        .and_then(|d| d.name().ok())
        .unwrap_or_default();

    let mut device_names = Vec::new();
    if let Ok(devices) = host.output_devices() {
        for device in devices {
            if let Ok(name) = device.name() {
                device_names.push(name);
            }
        }
    }

    let effective_default_name = pick_preferred_stereo_name(&raw_default_name, &device_names)
        .unwrap_or_else(|| raw_default_name.clone());

    let follow_system_selected = selected_id.map(|s| s.trim().is_empty()).unwrap_or(true);
    let mut out = Vec::with_capacity(device_names.len() + 1);
    let auto_label = if effective_default_name.is_empty() {
        "跟隨系統預設（自動切換）".to_string()
    } else {
        format!("跟隨系統預設（{}）", effective_default_name)
    };
    out.push(DesktopAudioOutputDevice {
        id: String::new(),
        name: auto_label,
        is_default: true,
        is_selected: follow_system_selected,
    });

    for name in device_names {
        let is_default = !effective_default_name.is_empty() && name == effective_default_name;
        let is_selected = match selected_id {
            Some(sel) if !sel.trim().is_empty() => sel == name,
            _ => false,
        };
        out.push(DesktopAudioOutputDevice {
            id: name.clone(),
            name,
            is_default,
            is_selected,
        });
    }
    out
}

pub(crate) fn resolve_effective_default_device_name() -> Option<String> {
    let host = cpal::default_host();
    let default_name = host.default_output_device()?.name().ok()?;
    if !is_bluetooth_handsfree_name(&default_name) {
        return Some(default_name);
    }
    let all_names: Vec<String> = host
        .output_devices()
        .ok()
        .map(|ds| ds.filter_map(|d| d.name().ok()).collect())
        .unwrap_or_default();
    Some(pick_preferred_stereo_name(&default_name, &all_names).unwrap_or(default_name))
}

pub(crate) fn resolve_output_device(preferred_id: Option<&str>) -> Result<Device, String> {
    let host = cpal::default_host();
    if let Some(pref) = preferred_id.filter(|s| !s.trim().is_empty()) {
        if let Ok(devices) = host.output_devices() {
            for d in devices {
                if d.name().ok().as_deref() == Some(pref) {
                    return Ok(d);
                }
            }
        }
    }
    let default_dev = host
        .default_output_device()
        .ok_or_else(|| "未檢測到可用的系統音訊輸出裝置".to_string())?;
    if let Ok(default_name) = default_dev.name() {
        if is_bluetooth_handsfree_name(&default_name) {
            if let Ok(devices) = host.output_devices() {
                let collected: Vec<(String, Device)> = devices
                    .filter_map(|d| d.name().ok().map(|n| (n, d)))
                    .collect();
                let all_names: Vec<String> = collected.iter().map(|(n, _)| n.clone()).collect();
                if let Some(stereo_name) = pick_preferred_stereo_name(&default_name, &all_names) {
                    if let Some((_, stereo_dev)) =
                        collected.into_iter().find(|(n, _)| n == &stereo_name)
                    {
                        return Ok(stereo_dev);
                    }
                }
            }
        }
    }
    Ok(default_dev)
}

fn build_cpal_stream<C>(
    device: &Device,
    mut cons: C,
    control: Arc<SharedAudioControl>,
) -> Result<(Stream, u32, usize), String>
where
    C: Consumer<Item = f32> + Send + 'static,
{
    let default_cfg = device
        .default_output_config()
        .map_err(|e| format!("無法獲取音訊裝置輸出配置: {e}"))?;
    let sample_rate = default_cfg.sample_rate().0;
    let out_channels = default_cfg.channels().max(1) as usize;
    let sample_format = default_cfg.sample_format();
    let config: StreamConfig = default_cfg.into();

    control
        .output_sample_rate
        .store(sample_rate.max(8_000), Ordering::Release);

    if let Ok(mut dsp) = control.dsp.lock() {
        dsp.set_sample_rate(sample_rate);
    }

    let err_fn = |err| {
        eprintln!("[MIYIN Audio] cpal stream error: {err}");
    };

    let initial_flush_gen = control.flush_generation.load(Ordering::Acquire);

    let stream = match sample_format {
        SampleFormat::F32 => {
            let ctrl = control.clone();
            let mut seen_flush = initial_flush_gen;
            let mut stereo_scratch = vec![0.0_f32; 4096 * 2];
            device.build_output_stream(
                &config,
                move |data: &mut [f32], _| {
                    fill_f32_output(
                        data,
                        out_channels,
                        &mut cons,
                        &ctrl,
                        &mut seen_flush,
                        &mut stereo_scratch,
                    );
                },
                err_fn,
                None,
            )
        }
        SampleFormat::I16 => {
            let ctrl = control.clone();
            let mut seen_flush = initial_flush_gen;
            let mut stereo_scratch = vec![0.0_f32; 4096 * 2];
            let mut tmp_scratch = vec![0.0_f32; 4096 * out_channels];
            device.build_output_stream(
                &config,
                move |data: &mut [i16], _| {
                    if tmp_scratch.len() < data.len() {
                        tmp_scratch.resize(data.len(), 0.0);
                    }
                    let slice = &mut tmp_scratch[..data.len()];
                    fill_f32_output(
                        slice,
                        out_channels,
                        &mut cons,
                        &ctrl,
                        &mut seen_flush,
                        &mut stereo_scratch,
                    );
                    for (dst, src) in data.iter_mut().zip(slice.iter()) {
                        *dst = (src.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
                    }
                },
                err_fn,
                None,
            )
        }
        SampleFormat::U16 => {
            let ctrl = control.clone();
            let mut seen_flush = initial_flush_gen;
            let mut stereo_scratch = vec![0.0_f32; 4096 * 2];
            let mut tmp_scratch = vec![0.0_f32; 4096 * out_channels];
            device.build_output_stream(
                &config,
                move |data: &mut [u16], _| {
                    if tmp_scratch.len() < data.len() {
                        tmp_scratch.resize(data.len(), 0.0);
                    }
                    let slice = &mut tmp_scratch[..data.len()];
                    fill_f32_output(
                        slice,
                        out_channels,
                        &mut cons,
                        &ctrl,
                        &mut seen_flush,
                        &mut stereo_scratch,
                    );
                    for (dst, src) in data.iter_mut().zip(slice.iter()) {
                        *dst = (((src.clamp(-1.0, 1.0) + 1.0) * 0.5) * u16::MAX as f32) as u16;
                    }
                },
                err_fn,
                None,
            )
        }
        other => {
            return Err(format!("暫不支援的音訊裝置取樣格式: {other:?}"));
        }
    }
    .map_err(|e| format!("初始化音訊輸出流失敗: {e}"))?;

    stream
        .play()
        .map_err(|e| format!("啟動音訊輸出流失敗: {e}"))?;
    Ok((stream, sample_rate, out_channels))
}

fn fill_f32_output<C: Consumer<Item = f32>>(
    out: &mut [f32],
    out_channels: usize,
    cons: &mut C,
    control: &SharedAudioControl,
    seen_flush_gen: &mut u64,
    stereo_buf: &mut Vec<f32>,
) {
    // Immediately purge stale audio buffered before a seek request
    let cur_flush = control.flush_generation.load(Ordering::Acquire);
    if cur_flush != *seen_flush_gen {
        while cons.try_pop().is_some() {}
        *seen_flush_gen = cur_flush;
        out.fill(0.0);
        return;
    }

    if !control.playing.load(Ordering::Relaxed) {
        control.rms_energy_milli.store(0, Ordering::Relaxed);
        out.fill(0.0);
        return;
    }

    let frames = out.len() / out_channels;
    let needed = frames * 2;
    if stereo_buf.len() < needed {
        stereo_buf.resize(needed, 0.0);
    }
    let stereo = &mut stereo_buf[..needed];
    stereo.fill(0.0);

    let mut read_frames = 0usize;
    for f in 0..frames {
        if let (Some(l), Some(r)) = (cons.try_pop(), cons.try_pop()) {
            stereo[f * 2] = l;
            stereo[f * 2 + 1] = r;
            read_frames += 1;
        } else {
            break;
        }
    }

    if read_frames > 0 {
        if let Ok(mut dsp) = control.dsp.try_lock() {
            dsp.process_stereo_interleaved(&mut stereo[..read_frames * 2]);
        }
        control.update_rms_energy_from_stereo(&stereo[..read_frames * 2]);
        control
            .played_frames
            .fetch_add(read_frames as u64, Ordering::Relaxed);
        control
            .position_ms
            .store(control.current_position_ms(), Ordering::Relaxed);
    } else {
        control.rms_energy_milli.store(0, Ordering::Relaxed);
    }

    for f in 0..frames {
        let l = stereo[f * 2];
        let r = stereo[f * 2 + 1];
        if out_channels == 1 {
            out[f] = (l + r) * 0.5;
        } else {
            out[f * out_channels] = l;
            out[f * out_channels + 1] = r;
            for ch in 2..out_channels {
                out[f * out_channels + ch] = 0.0;
            }
        }
    }
}

fn perform_format_seek(
    format: &mut Box<dyn symphonia::core::formats::FormatReader>,
    track_id: u32,
    target_ms: u64,
) -> bool {
    let secs = target_ms / 1000;
    let frac = (target_ms % 1000) as f64 / 1000.0;
    let target_time = Time::new(secs, frac);
    if format
        .seek(
            SeekMode::Accurate,
            SeekTo::Time {
                time: target_time,
                track_id: Some(track_id),
            },
        )
        .is_ok()
    {
        return true;
    }
    format
        .seek(
            SeekMode::Coarse,
            SeekTo::Time {
                time: target_time,
                track_id: Some(track_id),
            },
        )
        .is_ok()
}

/// Computes exact track duration in milliseconds.
/// Prefers `time_base.calc_time(n_frames)` because containers such as Matroska (.mka)
/// store `n_frames` in `time_base` ticks (e.g. 1/1000s ms) rather than audio PCM samples.
/// Falls back to `n_frames / sample_rate` only when `time_base` is unavailable.
pub fn compute_probed_duration_ms(
    n_frames: Option<u64>,
    time_base: Option<TimeBase>,
    sample_rate: Option<u32>,
) -> u64 {
    if let (Some(frames), Some(tb)) = (n_frames, time_base) {
        let t = tb.calc_time(frames);
        let ms = t
            .seconds
            .saturating_mul(1000)
            .saturating_add((t.frac * 1000.0).round() as u64);
        if ms > 0 {
            return ms;
        }
    }
    match (n_frames, sample_rate) {
        (Some(frames), Some(sr)) if sr > 0 => ((frames as u128 * 1000) / sr as u128) as u64,
        _ => 0,
    }
}


/// AC3 / E-AC3 (Dolby Digital) has no Symphonia decoder. Local files with
/// these extensions are transcoded once to a cached stereo WAV by the
/// *system* ffmpeg if one is installed; nothing is bundled or downloaded,
/// and streaming sources never take this path.
pub(crate) fn is_ac3_extension(ext: &str) -> bool {
    matches!(ext.to_ascii_lowercase().as_str(), "ac3" | "eac3")
}

fn ffmpeg_binary_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    }
}

/// Candidate ffmpeg locations: PATH first, then the usual macOS install
/// prefixes (GUI apps launched from Finder often inherit a minimal PATH
/// without Homebrew), then beside the executable.
fn ffmpeg_candidates() -> Vec<PathBuf> {
    let name = ffmpeg_binary_name();
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            if !dir.as_os_str().is_empty() {
                candidates.push(dir.join(name));
            }
        }
    }
    if cfg!(target_os = "macos") {
        candidates.push(PathBuf::from("/opt/homebrew/bin/ffmpeg"));
        candidates.push(PathBuf::from("/usr/local/bin/ffmpeg"));
        candidates.push(PathBuf::from("/usr/bin/ffmpeg"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(name));
        }
    }
    candidates
}

fn find_ffmpeg() -> Option<PathBuf> {
    ffmpeg_candidates().into_iter().find(|c| c.is_file())
}

fn ac3_cache_file_name(source: &Path, size_bytes: u64, modified_secs: u64) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    source.to_string_lossy().hash(&mut hasher);
    size_bytes.hash(&mut hasher);
    modified_secs.hash(&mut hasher);
    format!("ac3_{:016x}.wav", hasher.finish())
}

fn transcode_ac3_to_cached_wav(source: &Path) -> Result<PathBuf, String> {
    let meta = std::fs::metadata(source)
        .map_err(|e| format!("無法讀取 AC3/E-AC3 檔案資訊: {e}"))?;
    let modified_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let cache_dir = std::env::temp_dir().join("melune-ac3-cache");
    let cached = cache_dir.join(ac3_cache_file_name(source, meta.len(), modified_secs));
    if std::fs::metadata(&cached).map(|m| m.len() > 0).unwrap_or(false) {
        return Ok(cached);
    }

    let Some(ffmpeg) = find_ffmpeg() else {
        return Err(
            "此檔案為 AC3/E-AC3 格式，內建解碼器不支援，且系統找不到 ffmpeg。\
             請先安裝 ffmpeg（macOS 可用 Homebrew：brew install ffmpeg；\
             Windows 請安裝 ffmpeg 並加入 PATH），或先將檔案轉成 FLAC/WAV/MP3 再播放。"
                .to_string(),
        );
    };

    std::fs::create_dir_all(&cache_dir)
        .map_err(|e| format!("無法建立 AC3 轉碼暫存目錄: {e}"))?;
    static TRANSCODE_COUNTER: AtomicU64 = AtomicU64::new(0);
    let unique = TRANSCODE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = cache_dir.join(format!(
        ".{}.{}.{}.part.wav",
        cached
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "ac3".to_string()),
        std::process::id(),
        unique
    ));

    let mut command = std::process::Command::new(&ffmpeg);
    command
        .arg("-nostdin")
        .arg("-v")
        .arg("error")
        .arg("-y")
        .arg("-i")
        .arg(source)
        .arg("-map")
        .arg("0:a:0")
        .arg("-vn")
        .arg("-ac")
        .arg("2")
        .arg("-c:a")
        .arg("pcm_s16le")
        .arg("-f")
        .arg("wav")
        .arg(&tmp_path);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: never flash a console window during playback.
        command.creation_flags(0x0800_0000);
    }
    let output = command
        .output()
        .map_err(|e| format!("無法啟動系統 ffmpeg 轉碼 AC3/E-AC3: {e}"))?;
    if !output.status.success()
        || !std::fs::metadata(&tmp_path).map(|m| m.len() > 0).unwrap_or(false)
    {
        let _ = std::fs::remove_file(&tmp_path);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: String = stderr
            .trim()
            .chars()
            .rev()
            .take(300)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        return Err(format!(
            "使用系統 ffmpeg 轉碼 AC3/E-AC3 失敗（{tail}）。\
             可確認 ffmpeg 是否能正常解碼此檔案，或先轉成 FLAC/WAV 再播放。"
        ));
    }
    // Another deck may have produced the same cache file meanwhile.
    if std::fs::metadata(&cached).map(|m| m.len() > 0).unwrap_or(false) {
        let _ = std::fs::remove_file(&tmp_path);
        return Ok(cached);
    }
    std::fs::rename(&tmp_path, &cached)
        .map_err(|e| format!("無法儲存 AC3 轉碼暫存檔: {e}"))?;
    Ok(cached)
}

/// Returns the path that should actually be decoded: the source itself,
/// except AC3/E-AC3 local files, which become a cached transcoded WAV.
fn resolve_local_decode_path(file_path: &Path) -> Result<PathBuf, String> {
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default();
    if is_ac3_extension(ext) {
        transcode_ac3_to_cached_wav(file_path)
    } else {
        Ok(file_path.to_path_buf())
    }
}

/// Pure-Rust Symphonia + linear-interpolated speed/rate resampler + frame-accurate cpal playback loop.
pub fn run_playback_file(
    file_path: &Path,
    audio_track_index: Option<i32>,
    preferred_device: Option<&str>,
    start_position_ms: u64,
    control: Arc<SharedAudioControl>,
    on_ended: impl FnOnce() + Send + 'static,
    on_error: impl FnOnce(String) + Send + 'static,
) -> Result<(), String> {
    let decode_path = resolve_local_decode_path(file_path)?;
    let file = File::open(&decode_path).map_err(|e| format!("無法開啟音訊檔案: {e}"))?;
    let ext = decode_path
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| *e != "bin" && *e != "part");
    run_playback_source(
        Box::new(file),
        ext,
        audio_track_index,
        preferred_device,
        start_position_ms,
        control,
        on_ended,
        on_error,
    )
}

pub fn run_playback_source(
    source: Box<dyn MediaSource>,
    hint_ext: Option<&str>,
    audio_track_index: Option<i32>,
    preferred_device: Option<&str>,
    start_position_ms: u64,
    control: Arc<SharedAudioControl>,
    on_ended: impl FnOnce() + Send + 'static,
    on_error: impl FnOnce(String) + Send + 'static,
) -> Result<(), String> {
    let mss = MediaSourceStream::new(source, Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = hint_ext {
        if !ext.is_empty() && ext != "bin" && ext != "part" {
            hint.with_extension(ext);
        }
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("音訊容器解析失敗: {e}"))?;

    let mut format = probed.format;
    let selected_track = audio_track_index
        .filter(|&idx| idx >= 0)
        .and_then(|idx| {
            format
                .tracks()
                .iter()
                .filter(|t| t.codec_params.codec != symphonia::core::codecs::CODEC_TYPE_NULL)
                .nth(idx as usize)
        })
        .or_else(|| format.default_track())
        .ok_or_else(|| "音訊檔案中未發現有效音軌".to_string())?;
    let track_id = selected_track.id;
    let codec_params = selected_track.codec_params.clone();
    let src_channels = codec_params.channels.map(|c| c.count()).unwrap_or(2).max(1);
    let time_base = codec_params.time_base;

    let probed_duration_ms = compute_probed_duration_ms(
        codec_params.n_frames,
        codec_params.time_base,
        codec_params.sample_rate,
    );
    let existing_dur = control.duration_ms.load(Ordering::Relaxed);
    let is_suspicious_tiny_probe = existing_dur >= 30_000 && probed_duration_ms < 10_000;
    if probed_duration_ms >= 3_000 && !is_suspicious_tiny_probe {
        control
            .duration_ms
            .store(probed_duration_ms, Ordering::Relaxed);
    }

    let mut decoder = symphonia::default::get_codecs()
        .make(&codec_params, &DecoderOptions::default())
        .map_err(|e| format!("不支援的音訊編碼格式: {e}"))?;

    let device = resolve_output_device(preferred_device)?;
    // Compact ~0.45s stereo ring buffer balances glitch immunity with snappy responsiveness
    let rb = HeapRb::<f32>::new(48_000 * 2);
    let (mut prod, cons) = rb.split();

    let (_stream, out_rate, _out_channels) = build_cpal_stream(&device, cons, control.clone())?;

    let mut calibrate_next_packet = false;
    if start_position_ms > 0 {
        if perform_format_seek(&mut format, track_id, start_position_ms) {
            calibrate_next_packet = true;
            control.reset_timeline(start_position_ms);
        } else {
            // Fast packet-skip fallback for unindexed VBR/progressive streams so audio & progress NEVER desync!
            let mut reached_ms = 0u64;
            while !control.stop_flag.load(Ordering::Relaxed) {
                match format.next_packet() {
                    Ok(pkt) => {
                        if pkt.track_id() != track_id {
                            continue;
                        }
                        if let Some(tb) = time_base {
                            let t = tb.calc_time(pkt.ts());
                            let pkt_ms = t.seconds * 1000 + (t.frac * 1000.0) as u64;
                            reached_ms = pkt_ms;
                            if pkt_ms >= start_position_ms {
                                break;
                            }
                        } else {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            decoder.reset();
            control.reset_timeline(reached_ms);
            calibrate_next_packet = true;
        }
    } else {
        control.reset_timeline(0);
    }

    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    let mut resample_pos: f64 = 0.0;
    let mut prev_l: f32 = 0.0;
    let mut prev_r: f32 = 0.0;
    let mut active_out_rate = control.output_sample_rate.load(Ordering::Relaxed).max(8_000);
    if active_out_rate == 0 {
        active_out_rate = out_rate.max(8_000);
    }

    loop {
        if control.stop_flag.load(Ordering::Relaxed) {
            return Ok(());
        }

        // Handle pending seek requests with instant buffer flush
        let pending_seek = control.seek_request_ms.swap(u64::MAX, Ordering::AcqRel);
        if pending_seek != u64::MAX {
            if perform_format_seek(&mut format, track_id, pending_seek) {
                decoder.reset();
                resample_pos = 0.0;
                prev_l = 0.0;
                prev_r = 0.0;
                control.reset_timeline(pending_seek);
                control.flush_generation.fetch_add(1, Ordering::AcqRel);
                calibrate_next_packet = true;
                if let Ok(mut dsp) = control.dsp.lock() {
                    dsp.reset_states();
                    dsp.start_fade(0.0, 0);
                    dsp.start_fade(1.0, 40);
                }
            }
        }

        if !control.playing.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(18));
            continue;
        }

        // Backpressure when ring buffer already has sufficient headroom
        if prod.vacant_len() < 4096 {
            thread::sleep(Duration::from_millis(6));
            continue;
        }

        let packet = match format.next_packet() {
            Ok(pkt) => pkt,
            Err(SymphoniaError::IoError(ref io_err))
                if io_err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                if control.repeat_one.load(Ordering::Relaxed) {
                    perform_format_seek(&mut format, track_id, 0);
                    decoder.reset();
                    resample_pos = 0.0;
                    prev_l = 0.0;
                    prev_r = 0.0;
                    control.reset_timeline(0);
                    continue;
                }
                // Drain remaining audio while still honoring stop or seek requests!
                let mut reseeked = false;
                while !control.stop_flag.load(Ordering::Relaxed) && prod.occupied_len() > 256 {
                    if control.seek_request_ms.load(Ordering::Acquire) != u64::MAX {
                        reseeked = true;
                        break;
                    }
                    thread::sleep(Duration::from_millis(12));
                }
                if reseeked {
                    continue;
                }
                if !control.stop_flag.load(Ordering::Relaxed) {
                    on_ended();
                }
                return Ok(());
            }
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(err) => {
                on_error(format!("音訊解碼異常: {err}"));
                return Err(format!("音訊解碼異常: {err}"));
            }
        };

        if packet.track_id() != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(err) => {
                on_error(format!("音訊幀解碼失敗: {err}"));
                return Err(format!("音訊幀解碼失敗: {err}"));
            }
        };

        let spec = *decoded.spec();
        let ch = spec.channels.count().max(1);
        let frame_count = decoded.frames();
        if frame_count == 0 {
            continue;
        }

        // After coarse seek, sync timeline base once if packet timestamp differs meaningfully
        if calibrate_next_packet {
            calibrate_next_packet = false;
            if let Some(tb) = time_base {
                let t = tb.calc_time(packet.ts());
                let actual_ms = t.seconds * 1000 + (t.frac * 1000.0) as u64;
                let expected = control.timeline_base_ms.load(Ordering::Acquire);
                if actual_ms > 0 && actual_ms.abs_diff(expected) <= 15_000 {
                    control.reset_timeline(actual_ms);
                }
            }
        }

        if sample_buf
            .as_ref()
            .map(|b| b.capacity() < decoded.capacity())
            .unwrap_or(true)
        {
            sample_buf = Some(SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        }

        let sbuf = sample_buf.as_mut().unwrap();
        sbuf.copy_interleaved_ref(decoded);
        let interleaved = sbuf.samples();

        let cur_out_rate = control.output_sample_rate.load(Ordering::Relaxed).max(8_000);
        if cur_out_rate != active_out_rate {
            active_out_rate = cur_out_rate;
            resample_pos = 0.0;
        }
        let speed = (control.speed_milli.load(Ordering::Relaxed) as f64 / 1000.0).clamp(0.5, 2.0);
        let step = (spec.rate.max(8000) as f64 * speed) / active_out_rate as f64;
        let in_frames = interleaved.len() / ch.max(src_channels.min(ch));

        // High-precision linear interpolation resampler + mono-to-stereo upmix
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
                let base = (idx - 1) * ch;
                let l = interleaved.get(base).copied().unwrap_or(0.0);
                let r = if ch >= 2 {
                    interleaved.get(base + 1).copied().unwrap_or(l)
                } else {
                    l
                };
                (l, r)
            };
            let base1 = idx * ch;
            let l1 = interleaved.get(base1).copied().unwrap_or(l0);
            let r1 = if ch >= 2 {
                interleaved.get(base1 + 1).copied().unwrap_or(l1)
            } else {
                l1
            };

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

        if in_frames > 0 {
            let last_base = (in_frames - 1) * ch;
            prev_l = interleaved.get(last_base).copied().unwrap_or(0.0);
            prev_r = if ch >= 2 {
                interleaved.get(last_base + 1).copied().unwrap_or(prev_l)
            } else {
                prev_l
            };
        }
        resample_pos -= in_frames as f64;
    }
}

pub fn codec_type_label(codec: symphonia::core::codecs::CodecType) -> String {
    use symphonia::core::codecs::*;
    match codec {
        CODEC_TYPE_FLAC => "FLAC".to_string(),
        CODEC_TYPE_ALAC => "ALAC".to_string(),
        CODEC_TYPE_MP3 => "MP3".to_string(),
        CODEC_TYPE_AAC => "AAC".to_string(),
        CODEC_TYPE_VORBIS => "OGG".to_string(),
        CODEC_TYPE_OPUS => "OPUS".to_string(),
        CODEC_TYPE_PCM_S16LE
        | CODEC_TYPE_PCM_S16BE
        | CODEC_TYPE_PCM_S24LE
        | CODEC_TYPE_PCM_S24BE
        | CODEC_TYPE_PCM_S32LE
        | CODEC_TYPE_PCM_S32BE
        | CODEC_TYPE_PCM_F32LE
        | CODEC_TYPE_PCM_F32BE => "WAV".to_string(),
        _ => "AUDIO".to_string(),
    }
}

/// Decodes a local audio file directly into a DualDeckMixer ringbuf producer (persistent cpal output stream).
pub fn decode_file_into_deck(
    file_path: &Path,
    audio_track_index: Option<i32>,
    start_position_ms: u64,
    out_rate: u32,
    prod: ringbuf::HeapProd<f32>,
    control: Arc<DeckControl>,
    on_spec: impl FnOnce(AudioStreamSpec) + Send + 'static,
    on_error: impl FnOnce(String) + Send + 'static,
) -> Result<(), String> {
    if crate::audio::dsd::is_dsd_file(file_path) {
        return crate::audio::dsd::decode_dsd_file_into_deck(
            file_path,
            start_position_ms,
            out_rate,
            prod,
            control,
            on_spec,
            on_error,
        );
    }
    let decode_path = match resolve_local_decode_path(file_path) {
        Ok(p) => p,
        Err(msg) => {
            on_error(msg.clone());
            return Err(msg);
        }
    };
    let byte_len = std::fs::metadata(&decode_path).ok().map(|m| m.len());
    let file = File::open(&decode_path).map_err(|e| format!("無法開啟音訊檔案: {e}"))?;
    let ext = decode_path
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| *e != "bin" && *e != "part");
    decode_source_into_deck(
        Box::new(file),
        ext,
        byte_len,
        audio_track_index,
        start_position_ms,
        out_rate,
        prod,
        control,
        on_spec,
        on_error,
    )
}

/// Decodes any Symphonia `MediaSource` (cached file or progressive stream) into a DualDeckMixer ringbuf producer.
/// Signals `control.eof_reached = true` upon natural EOF so the persistent mixer executes 0ms gapless handoff
/// or clean end-of-track callbacks without ever tearing down the hardware audio stream.
pub fn decode_source_into_deck(
    source: Box<dyn MediaSource>,
    hint_ext: Option<&str>,
    known_byte_len: Option<u64>,
    audio_track_index: Option<i32>,
    start_position_ms: u64,
    out_rate: u32,
    mut prod: ringbuf::HeapProd<f32>,
    control: Arc<DeckControl>,
    on_spec: impl FnOnce(AudioStreamSpec) + Send + 'static,
    on_error: impl FnOnce(String) + Send + 'static,
) -> Result<(), String> {
    let source_byte_len = known_byte_len.or_else(|| source.byte_len());
    let mss = MediaSourceStream::new(source, Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = hint_ext {
        if !ext.is_empty() && ext != "bin" && ext != "part" {
            hint.with_extension(ext);
        }
    }

    let probed = match symphonia::default::get_probe().format(
        &hint,
        mss,
        &FormatOptions::default(),
        &MetadataOptions::default(),
    ) {
        Ok(p) => p,
        Err(e) => {
            let msg = format!("音訊容器解析失敗: {e}");
            on_error(msg.clone());
            return Err(msg);
        }
    };

    let mut format = probed.format;
    let selected_track = match audio_track_index
        .filter(|&idx| idx >= 0)
        .and_then(|idx| {
            format
                .tracks()
                .iter()
                .filter(|t| t.codec_params.codec != symphonia::core::codecs::CODEC_TYPE_NULL)
                .nth(idx as usize)
        })
        .or_else(|| format.default_track())
    {
        Some(t) => t,
        None => {
            let msg = "音訊檔案中未發現有效音軌".to_string();
            on_error(msg.clone());
            return Err(msg);
        }
    };
    let track_id = selected_track.id;
    let codec_params = selected_track.codec_params.clone();
    let src_channels = codec_params.channels.map(|c| c.count()).unwrap_or(2).max(1);
    let time_base = codec_params.time_base;

    let probed_duration_ms = compute_probed_duration_ms(
        codec_params.n_frames,
        codec_params.time_base,
        codec_params.sample_rate,
    );
    let existing_dur = control.duration_ms.load(Ordering::Relaxed);
    let is_suspicious_tiny_probe = existing_dur >= 30_000 && probed_duration_ms < 10_000;
    let effective_dur_ms = if probed_duration_ms >= 3_000 && !is_suspicious_tiny_probe {
        control
            .duration_ms
            .store(probed_duration_ms, Ordering::Relaxed);
        probed_duration_ms
    } else {
        existing_dur
    };

    let codec_label = codec_type_label(codec_params.codec);
    let src_sr = codec_params.sample_rate.unwrap_or(44_100);
    let bit_depth = codec_params
        .bits_per_sample
        .or(codec_params.bits_per_coded_sample)
        .unwrap_or(16) as u16;
    let bitrate_kbps = match (source_byte_len, effective_dur_ms) {
        (Some(bytes), dur_ms) if bytes > 0 && dur_ms >= 1_000 => {
            ((bytes as u128 * 8) / (dur_ms as u128)).clamp(32, 12_000) as u32
        }
        _ => 0,
    };

    let probed_spec = AudioStreamSpec {
        codec: codec_label,
        sample_rate: src_sr,
        bit_depth,
        bitrate_kbps,
        channels: src_channels as u16,
        output_sample_rate: out_rate.max(8_000),
        track_seq: control.track_seq,
    };
    control.set_spec(probed_spec.clone());
    on_spec(probed_spec);

    let mut decoder = match symphonia::default::get_codecs()
        .make(&codec_params, &DecoderOptions::default())
    {
        Ok(d) => d,
        Err(e) => {
            let msg = format!("不支援的音訊編碼格式: {e}");
            on_error(msg.clone());
            return Err(msg);
        }
    };

    let mut calibrate_next_packet = false;
    if start_position_ms > 0 {
        if perform_format_seek(&mut format, track_id, start_position_ms) {
            calibrate_next_packet = true;
            control.reset_timeline(start_position_ms);
        } else {
            // Fast packet-skip fallback for unindexed VBR/progressive streams so audio & progress NEVER desync!
            let mut reached_ms = 0u64;
            while !control.stop_flag.load(Ordering::Relaxed) {
                match format.next_packet() {
                    Ok(pkt) => {
                        if pkt.track_id() != track_id {
                            continue;
                        }
                        if let Some(tb) = time_base {
                            let t = tb.calc_time(pkt.ts());
                            let pkt_ms = t.seconds * 1000 + (t.frac * 1000.0) as u64;
                            reached_ms = pkt_ms;
                            if pkt_ms >= start_position_ms {
                                break;
                            }
                        } else {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            decoder.reset();
            control.reset_timeline(reached_ms);
            calibrate_next_packet = true;
        }
    } else {
        control.reset_timeline(0);
    }

    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    let mut resample_pos: f64 = 0.0;
    let mut prev_l: f32 = 0.0;
    let mut prev_r: f32 = 0.0;
    let mut active_out_rate = control.output_sample_rate.load(Ordering::Relaxed).max(8_000);
    if active_out_rate == 0 {
        active_out_rate = out_rate.max(8_000);
    }

    loop {
        if control.stop_flag.load(Ordering::Relaxed) {
            return Ok(());
        }

        let pending_seek = control.seek_request_ms.swap(u64::MAX, Ordering::AcqRel);
        if pending_seek != u64::MAX {
            if perform_format_seek(&mut format, track_id, pending_seek) {
                decoder.reset();
                resample_pos = 0.0;
                prev_l = 0.0;
                prev_r = 0.0;
                control.eof_reached.store(false, Ordering::Release);
                control.reset_timeline(pending_seek);
                control.flush_generation.fetch_add(1, Ordering::AcqRel);
                calibrate_next_packet = true;
            }
        }

        // Allow pre-filling the ring buffer even while staged (not yet playing) up to comfortable headroom
        if !control.playing.load(Ordering::Relaxed) && prod.occupied_len() >= 16_384 {
            thread::sleep(Duration::from_millis(16));
            continue;
        }

        if prod.vacant_len() < 4096 {
            thread::sleep(Duration::from_millis(5));
            continue;
        }

        let packet = match format.next_packet() {
            Ok(pkt) => pkt,
            Err(SymphoniaError::IoError(ref io_err))
                if io_err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                if control.repeat_one.load(Ordering::Relaxed) {
                    perform_format_seek(&mut format, track_id, 0);
                    decoder.reset();
                    resample_pos = 0.0;
                    prev_l = 0.0;
                    prev_r = 0.0;
                    control.reset_timeline(0);
                    continue;
                }
                control.eof_reached.store(true, Ordering::Release);
                // Keep thread alive briefly while buffer drains in case the user seeks back before end
                while !control.stop_flag.load(Ordering::Relaxed) && prod.occupied_len() > 0 {
                    if control.seek_request_ms.load(Ordering::Acquire) != u64::MAX {
                        break;
                    }
                    thread::sleep(Duration::from_millis(12));
                }
                if control.seek_request_ms.load(Ordering::Acquire) != u64::MAX {
                    continue;
                }
                return Ok(());
            }
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(err) => {
                let msg = format!("音訊解碼異常: {err}");
                on_error(msg.clone());
                return Err(msg);
            }
        };

        if packet.track_id() != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(err) => {
                let msg = format!("音訊幀解碼失敗: {err}");
                on_error(msg.clone());
                return Err(msg);
            }
        };

        let spec = *decoded.spec();
        let ch = spec.channels.count().max(1);
        let frame_count = decoded.frames();
        if frame_count == 0 {
            continue;
        }

        if calibrate_next_packet {
            calibrate_next_packet = false;
            if let Some(tb) = time_base {
                let t = tb.calc_time(packet.ts());
                let actual_ms = t.seconds * 1000 + (t.frac * 1000.0) as u64;
                let expected = control.timeline_base_ms.load(Ordering::Acquire);
                if actual_ms > 0 && actual_ms.abs_diff(expected) <= 15_000 {
                    control.reset_timeline(actual_ms);
                }
            }
        }

        if sample_buf
            .as_ref()
            .map(|b| b.capacity() < decoded.capacity())
            .unwrap_or(true)
        {
            sample_buf = Some(SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        }

        let sbuf = sample_buf.as_mut().unwrap();
        sbuf.copy_interleaved_ref(decoded);
        let interleaved = sbuf.samples();

        let cur_out_rate = control.output_sample_rate.load(Ordering::Relaxed).max(8_000);
        if cur_out_rate != active_out_rate {
            active_out_rate = cur_out_rate;
            resample_pos = 0.0;
        }
        let speed = (control.speed_milli.load(Ordering::Relaxed) as f64 / 1000.0).clamp(0.5, 2.0);
        let step = (spec.rate.max(8000) as f64 * speed) / active_out_rate as f64;
        let in_frames = interleaved.len() / ch.max(src_channels.min(ch));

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
                let base = (idx - 1) * ch;
                let l = interleaved.get(base).copied().unwrap_or(0.0);
                let r = if ch >= 2 {
                    interleaved.get(base + 1).copied().unwrap_or(l)
                } else {
                    l
                };
                (l, r)
            };
            let base1 = idx * ch;
            let l1 = interleaved.get(base1).copied().unwrap_or(l0);
            let r1 = if ch >= 2 {
                interleaved.get(base1 + 1).copied().unwrap_or(l1)
            } else {
                l1
            };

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

        if in_frames > 0 {
            let last_base = (in_frames - 1) * ch;
            prev_l = interleaved.get(last_base).copied().unwrap_or(0.0);
            prev_r = if ch >= 2 {
                interleaved.get(last_base + 1).copied().unwrap_or(prev_l)
            } else {
                prev_l
            };
        }
        resample_pos -= in_frames as f64;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_audio_control_frame_accurate_clock_and_speed_change() {
        let ctrl = SharedAudioControl::new();
        ctrl.duration_ms.store(240_000, Ordering::Relaxed);
        ctrl.output_sample_rate.store(48_000, Ordering::Relaxed);
        ctrl.reset_timeline(10_000);

        // 48,000 output frames at 48kHz @ 1.0x == +1000ms
        ctrl.played_frames.store(48_000, Ordering::Relaxed);
        assert_eq!(ctrl.current_position_ms(), 11_000);

        // Change speed to 1.5x -> commits 11_000ms base, resets played_frames to 0
        ctrl.commit_speed_change(1500);
        assert_eq!(ctrl.current_position_ms(), 11_000);

        // 48,000 output frames at 48kHz @ 1.5x == +1500ms -> 12_500ms
        ctrl.played_frames.store(48_000, Ordering::Relaxed);
        assert_eq!(ctrl.current_position_ms(), 12_500);
    }

    #[test]
    fn shared_audio_control_seek_increments_flush_generation_and_clamps_duration() {
        let ctrl = SharedAudioControl::new();
        ctrl.duration_ms.store(180_000, Ordering::Relaxed);
        let gen0 = ctrl.flush_generation.load(Ordering::Acquire);

        let clamped = ctrl.request_seek(999_999);
        assert_eq!(clamped, 180_000);
        assert_eq!(ctrl.current_position_ms(), 180_000);
        assert_eq!(ctrl.flush_generation.load(Ordering::Acquire), gen0 + 1);

        let mid = ctrl.request_seek(42_500);
        assert_eq!(mid, 42_500);
        assert_eq!(ctrl.current_position_ms(), 42_500);
        assert_eq!(ctrl.flush_generation.load(Ordering::Acquire), gen0 + 2);
    }

    #[test]
    fn matroska_time_base_duration_is_computed_accurately_not_five_seconds() {
        // KuGou .mka Song Effect containers store n_frames in ms (time_base = 1/1000)
        // Old bug: 240_000 * 1000 / 48_000 = 5_000 ms (0:05)!
        let mka_dur = compute_probed_duration_ms(
            Some(240_000),
            Some(TimeBase::new(1, 1000)),
            Some(48_000),
        );
        assert_eq!(mka_dur, 240_000);

        // FLAC/MP3 with sample-rate time_base (1/44100)
        let flac_dur = compute_probed_duration_ms(
            Some(10_584_000),
            Some(TimeBase::new(1, 44_100)),
            Some(44_100),
        );
        assert_eq!(flac_dur, 240_000);

        // Fallback when time_base is None
        let fallback_dur = compute_probed_duration_ms(Some(10_584_000), None, Some(44_100));
        assert_eq!(fallback_dur, 240_000);
    }

    #[test]
    fn shared_audio_control_rms_energy_tracks_pcm_amplitude() {
        let ctrl = SharedAudioControl::new();
        assert_eq!(ctrl.rms_energy_milli.load(Ordering::Relaxed), 0);

        // Silent buffer yields 0
        ctrl.update_rms_energy_from_stereo(&[0.0; 128]);
        assert_eq!(ctrl.rms_energy_milli.load(Ordering::Relaxed), 0);

        // Moderate 0.35 RMS sine/DC test signal yields bounded positive energy
        let loud = vec![0.35f32; 128];
        ctrl.update_rms_energy_from_stereo(&loud);
        let e1 = ctrl.rms_energy_milli.load(Ordering::Relaxed);
        assert!(e1 > 200 && e1 <= 1000, "unexpected energy {e1}");

        // Clipped signal clamps cleanly to <= 1000
        ctrl.update_rms_energy_from_stereo(&[1.0f32; 128]);
        ctrl.update_rms_energy_from_stereo(&[1.0f32; 128]);
        assert!(ctrl.rms_energy_milli.load(Ordering::Relaxed) <= 1000);
    }

    #[test]
    fn shared_audio_control_spectrum_tracks_frequency_bands() {
        let ctrl = SharedAudioControl::new();
        ctrl.output_sample_rate.store(48_000, Ordering::Relaxed);
        ctrl.playing.store(true, Ordering::Relaxed);

        // Generate a clean 1050 Hz sine wave (center of band 7)
        let frames = 256usize;
        let mut stereo = Vec::with_capacity(frames * 2);
        for i in 0..frames {
            let s = (2.0 * std::f32::consts::PI * 1050.0 * (i as f32) / 48_000.0).sin() * 0.5;
            stereo.push(s);
            stereo.push(s);
        }
        ctrl.update_rms_energy_from_stereo(&stereo);
        ctrl.update_rms_energy_from_stereo(&stereo);

        let bins = ctrl.snapshot_spectrum();
        assert_eq!(bins.len(), SPECTRUM_BAND_COUNT);
        assert!(
            bins[7] > 140,
            "expected 1050Hz band 7 to light up strongly, got {:?}",
            bins
        );
        assert!(
            bins[7] > bins[14],
            "expected 1050Hz band 7 ({}) to dominate 12.2kHz band 14 ({})",
            bins[7],
            bins[14]
        );

        // Paused snapshot returns all zeros
        ctrl.playing.store(false, Ordering::Relaxed);
        assert_eq!(ctrl.snapshot_spectrum(), vec![0u8; SPECTRUM_BAND_COUNT]);
    }

    #[test]
    fn bluetooth_handsfree_detection_and_stereo_a2dp_preference() {
        assert!(is_bluetooth_handsfree_name(
            "Headset (AirPods Pro Hands-Free AG Audio)"
        ));
        assert!(is_bluetooth_handsfree_name("頭戴式耳機 (WH-1000XM5 擴音)"));
        assert!(!is_bluetooth_handsfree_name(
            "Headphones (AirPods Pro Stereo)"
        ));
        assert!(!is_bluetooth_handsfree_name(
            "Speakers (Realtek(R) Audio)"
        ));

        let devices = vec![
            "Speakers (Realtek(R) Audio)".to_string(),
            "Headset (AirPods Pro Hands-Free AG Audio)".to_string(),
            "Headphones (AirPods Pro Stereo)".to_string(),
        ];
        assert_eq!(
            pick_preferred_stereo_name("Headset (AirPods Pro Hands-Free AG Audio)", &devices)
                .as_deref(),
            Some("Headphones (AirPods Pro Stereo)")
        );
        assert_eq!(
            pick_preferred_stereo_name("Speakers (Realtek(R) Audio)", &devices),
            None
        );

        let zh_devices = vec![
            "揚聲器 (Realtek Audio)".to_string(),
            "頭戴式耳機 (WH-1000XM5 擴音)".to_string(),
            "耳機 (WH-1000XM5 立體聲)".to_string(),
        ];
        assert_eq!(
            pick_preferred_stereo_name("頭戴式耳機 (WH-1000XM5 擴音)", &zh_devices).as_deref(),
            Some("耳機 (WH-1000XM5 立體聲)")
        );
    }

    #[test]
    fn ac3_fallback_only_triggers_for_ac3_extensions() {
        assert!(is_ac3_extension("ac3"));
        assert!(is_ac3_extension("EAC3"));
        assert!(!is_ac3_extension("mp4"));
        assert!(!is_ac3_extension("flac"));
        // Non-AC3 local paths pass through untouched (no ffmpeg involved).
        assert_eq!(
            resolve_local_decode_path(Path::new("/music/song.flac")).unwrap(),
            PathBuf::from("/music/song.flac")
        );
    }

    #[test]
    fn ac3_cache_name_is_stable_and_source_sensitive() {
        let a = ac3_cache_file_name(Path::new("/music/song.ac3"), 1234, 5678);
        let b = ac3_cache_file_name(Path::new("/music/song.ac3"), 1234, 5678);
        let changed = ac3_cache_file_name(Path::new("/music/song.ac3"), 9999, 5678);
        assert_eq!(a, b);
        assert_ne!(a, changed);
        assert!(a.starts_with("ac3_") && a.ends_with(".wav"));
    }

    #[test]
    fn ffmpeg_candidates_use_platform_binary_name() {
        let expected = if cfg!(target_os = "windows") {
            "ffmpeg.exe"
        } else {
            "ffmpeg"
        };
        assert!(ffmpeg_candidates()
            .iter()
            .all(|c| c.file_name().map(|n| n == expected).unwrap_or(false)));
    }
}
