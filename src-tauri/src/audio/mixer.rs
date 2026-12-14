use std::f32::consts::FRAC_PI_2;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{Device, SampleFormat, Stream, StreamConfig};
use ringbuf::traits::{Consumer, Observer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};
use serde::Serialize;

use super::dsp::{DspAtomics, MeluneDspProcessor};

pub const MIXER_SPECTRUM_BANDS: usize = 16;

const SPECTRUM_CENTER_FREQS_HZ: [f32; MIXER_SPECTRUM_BANDS] = [
    55.0, 90.0, 145.0, 220.0, 330.0, 490.0, 720.0, 1050.0, 1520.0, 2200.0, 3150.0, 4500.0, 6400.0,
    9000.0, 12200.0, 15600.0,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransitionMode {
    Off,
    Fade,
    Gapless,
    Crossfade,
}

impl TransitionMode {
    pub fn from_str(raw: &str) -> Self {
        match raw.trim().to_lowercase().as_str() {
            "off" | "none" => Self::Off,
            "gapless" => Self::Gapless,
            "crossfade" | "overlap" | "natural" | "rhythm" => Self::Crossfade,
            _ => Self::Fade,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Fade => "fade",
            Self::Gapless => "gapless",
            Self::Crossfade => "crossfade",
        }
    }
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AudioStreamSpec {
    pub codec: String,
    pub sample_rate: u32,
    pub bit_depth: u16,
    pub bitrate_kbps: u32,
    pub channels: u16,
    pub output_sample_rate: u32,
    pub track_seq: u64,
}

/// Per-deck playback control shared between a Symphonia decoder thread and the persistent cpal mixer.
pub struct DeckControl {
    pub track_seq: u64,
    pub playing: AtomicBool,
    pub rebuffering: AtomicBool,
    pub stop_flag: AtomicBool,
    pub repeat_one: AtomicBool,
    pub eof_reached: AtomicBool,
    pub ended_emitted: AtomicBool,
    pub seek_request_ms: AtomicU64,
    pub position_ms: AtomicU64,
    pub duration_ms: AtomicU64,
    pub timeline_base_ms: AtomicU64,
    pub played_frames: AtomicU64,
    pub output_sample_rate: AtomicU32,
    pub flush_generation: AtomicU64,
    pub speed_milli: AtomicU64,
    pub spec: Mutex<AudioStreamSpec>,
}

impl DeckControl {
    pub fn new(track_seq: u64, output_sample_rate: u32) -> Self {
        Self {
            track_seq,
            playing: AtomicBool::new(false),
            rebuffering: AtomicBool::new(false),
            stop_flag: AtomicBool::new(false),
            repeat_one: AtomicBool::new(false),
            eof_reached: AtomicBool::new(false),
            ended_emitted: AtomicBool::new(false),
            seek_request_ms: AtomicU64::new(u64::MAX),
            position_ms: AtomicU64::new(0),
            duration_ms: AtomicU64::new(0),
            timeline_base_ms: AtomicU64::new(0),
            played_frames: AtomicU64::new(0),
            output_sample_rate: AtomicU32::new(output_sample_rate.max(8_000)),
            flush_generation: AtomicU64::new(0),
            speed_milli: AtomicU64::new(1000),
            spec: Mutex::new(AudioStreamSpec {
                output_sample_rate: output_sample_rate.max(8_000),
                track_seq,
                ..Default::default()
            }),
        }
    }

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
        self.eof_reached.store(false, Ordering::Release);
        self.rebuffering.store(false, Ordering::Release);
        self.seek_request_ms.store(clamped, Ordering::Release);
        self.reset_timeline(clamped);
        self.flush_generation.fetch_add(1, Ordering::AcqRel);
        clamped
    }

    pub fn commit_speed_change(&self, new_speed_milli: u64) {
        let cur = self.current_position_ms();
        self.reset_timeline(cur);
        self.speed_milli
            .store(new_speed_milli.clamp(500, 2000), Ordering::Release);
    }

    /// Dynamically adapts timeline & decoder resampling rate when hardware output device
    /// changes sample rate (e.g., 48kHz Speakers -> 44.1kHz Bluetooth) without stopping streams.
    pub fn commit_output_sample_rate_change(&self, new_rate: u32) {
        let clamped = new_rate.max(8_000);
        let prev = self.output_sample_rate.load(Ordering::Relaxed);
        if prev != clamped {
            let cur = self.current_position_ms();
            self.reset_timeline(cur);
            self.output_sample_rate.store(clamped, Ordering::Release);
            if let Ok(mut spec) = self.spec.lock() {
                spec.output_sample_rate = clamped;
            }
            self.flush_generation.fetch_add(1, Ordering::AcqRel);
        }
    }

    pub fn set_spec(&self, mut spec: AudioStreamSpec) {
        spec.output_sample_rate = self.output_sample_rate.load(Ordering::Relaxed).max(8_000);
        spec.track_seq = self.track_seq;
        if let Ok(mut guard) = self.spec.lock() {
            *guard = spec;
        }
    }

    pub fn get_spec(&self) -> AudioStreamSpec {
        self.spec
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| AudioStreamSpec {
                output_sample_rate: self.output_sample_rate.load(Ordering::Relaxed).max(8_000),
                track_seq: self.track_seq,
                ..Default::default()
            })
    }
}

/// Equal-power cosine envelope (`sin(π/2 * t)` fade-in, `cos(π/2 * t)` fade-out).
#[derive(Debug, Clone, Copy)]
pub struct DeckEnvelope {
    /// Progress `0.0..=1.0` in f64 to avoid float drift across long 12s crossfades
    pub progress: f64,
    pub step_per_frame: f64,
    pub fading_in: bool,
    pub active: bool,
}

impl DeckEnvelope {
    pub fn unity() -> Self {
        Self {
            progress: 1.0,
            step_per_frame: 0.0,
            fading_in: true,
            active: false,
        }
    }

    pub fn fade_in(duration_ms: u32, sample_rate: u32) -> Self {
        if duration_ms == 0 {
            return Self::unity();
        }
        let frames = ((sample_rate.max(8_000) as f64) * (duration_ms as f64) / 1000.0).max(1.0);
        Self {
            progress: 0.0,
            step_per_frame: 1.0 / frames,
            fading_in: true,
            active: true,
        }
    }

    pub fn fade_out(duration_ms: u32, sample_rate: u32) -> Self {
        if duration_ms == 0 {
            return Self {
                progress: 1.0,
                step_per_frame: 0.0,
                fading_in: false,
                active: false,
            };
        }
        let frames = ((sample_rate.max(8_000) as f64) * (duration_ms as f64) / 1000.0).max(1.0);
        Self {
            progress: 0.0,
            step_per_frame: 1.0 / frames,
            fading_in: false,
            active: true,
        }
    }

    #[inline]
    pub fn next_gain(&mut self) -> f32 {
        if !self.active {
            return if self.fading_in { 1.0 } else { 0.0 };
        }
        let t = self.progress.clamp(0.0, 1.0) as f32;
        let gain = if self.fading_in {
            (t * FRAC_PI_2).sin()
        } else {
            (t * FRAC_PI_2).cos()
        };
        self.progress += self.step_per_frame;
        if self.progress >= 1.0 - 1e-9 {
            self.progress = 1.0;
            self.active = false;
        }
        gain
    }

    #[inline]
    pub fn is_finished_fade_out(&self) -> bool {
        !self.fading_in && !self.active
    }
}

pub struct MixerDeckSlot {
    pub consumer: HeapCons<f32>,
    pub control: Arc<DeckControl>,
    pub envelope: DeckEnvelope,
    pub seen_flush_gen: u64,
    pub on_ended: Option<Box<dyn FnOnce() + Send>>,
}

impl MixerDeckSlot {
    pub fn new(
        consumer: HeapCons<f32>,
        control: Arc<DeckControl>,
        envelope: DeckEnvelope,
        on_ended: Option<Box<dyn FnOnce() + Send>>,
    ) -> Self {
        let seen_flush_gen = control.flush_generation.load(Ordering::Acquire);
        Self {
            consumer,
            control,
            envelope,
            seen_flush_gen,
            on_ended,
        }
    }

    fn flush_if_needed(&mut self) -> bool {
        let cur = self.control.flush_generation.load(Ordering::Acquire);
        if cur != self.seen_flush_gen {
            while self.consumer.try_pop().is_some() {}
            self.seen_flush_gen = cur;
            return true;
        }
        false
    }
}

pub struct MixerSharedState {
    pub output_sample_rate: AtomicU32,
    pub rms_energy_milli: AtomicU32,
    pub spectrum_bins: [AtomicU8; MIXER_SPECTRUM_BANDS],
    pub dsp_atomics: Arc<DspAtomics>,
    pub dsp: Mutex<MeluneDspProcessor>,
    pub decks: Mutex<DualDeckSlots>,
    pub stream_error_flag: Arc<AtomicBool>,
    last_out_l_bits: AtomicU32,
    last_out_r_bits: AtomicU32,
}

pub struct DualDeckSlots {
    pub primary: Option<MixerDeckSlot>,
    pub fading_out: Option<MixerDeckSlot>,
    pub staged_gapless: Option<MixerDeckSlot>,
    pub on_gapless_promoted: Option<Box<dyn FnMut(u64) + Send>>,
}

impl Default for DualDeckSlots {
    fn default() -> Self {
        Self {
            primary: None,
            fading_out: None,
            staged_gapless: None,
            on_gapless_promoted: None,
        }
    }
}

impl MixerSharedState {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8_000);
        let dsp_atomics = Arc::new(DspAtomics::new());
        Self {
            output_sample_rate: AtomicU32::new(sr),
            rms_energy_milli: AtomicU32::new(0),
            spectrum_bins: std::array::from_fn(|_| AtomicU8::new(0)),
            dsp: Mutex::new(MeluneDspProcessor::with_atomics(sr, dsp_atomics.clone())),
            dsp_atomics,
            decks: Mutex::new(DualDeckSlots::default()),
            stream_error_flag: Arc::new(AtomicBool::new(false)),
            last_out_l_bits: AtomicU32::new(0.0_f32.to_bits()),
            last_out_r_bits: AtomicU32::new(0.0_f32.to_bits()),
        }
    }

    pub fn snapshot_spectrum(&self, is_playing: bool) -> Vec<u8> {
        if !is_playing {
            return vec![0; MIXER_SPECTRUM_BANDS];
        }
        self.spectrum_bins
            .iter()
            .map(|b| b.load(Ordering::Relaxed))
            .collect()
    }

    pub fn update_meter_from_stereo(&self, stereo: &[f32]) {
        if stereo.is_empty() {
            self.rms_energy_milli.store(0, Ordering::Relaxed);
            for bin in &self.spectrum_bins {
                bin.store(0, Ordering::Relaxed);
            }
            return;
        }
        let mut sum_sq = 0.0_f64;
        for &s in stereo {
            let v = s as f64;
            sum_sq += v * v;
        }
        let rms = (sum_sq / (stereo.len() as f64)).sqrt();
        let scaled = ((rms * 2.15).clamp(0.0, 1.0) * 1000.0).round() as u32;
        let prev = self.rms_energy_milli.load(Ordering::Relaxed);
        let smoothed = if scaled >= prev {
            (prev * 3 + scaled * 5) / 8
        } else {
            (prev * 5 + scaled * 3) / 8
        };
        self.rms_energy_milli
            .store(smoothed.min(1000), Ordering::Relaxed);

        let total_frames = stereo.len() / 2;
        if total_frames < 8 || rms < 1e-5 {
            for bin in &self.spectrum_bins {
                let p = bin.load(Ordering::Relaxed) as u16;
                bin.store(((p * 5) / 8) as u8, Ordering::Relaxed);
            }
            return;
        }

        let n = total_frames.min(256);
        let mut mono = [0.0_f32; 256];
        let stride = (total_frames / n).max(1);
        let n_minus_1 = (n.saturating_sub(1)).max(1) as f32;
        for i in 0..n {
            let idx = (i * stride) * 2;
            let l = stereo[idx];
            let r = stereo[idx + 1];
            let w = 0.5 * (1.0 - (2.0 * std::f32::consts::PI * (i as f32) / n_minus_1).cos());
            mono[i] = 0.5 * (l + r) * w;
        }

        let sr = (self.output_sample_rate.load(Ordering::Relaxed).max(8_000) as f32) / (stride as f32);
        let nyquist = sr * 0.48;
        let inv_n = 4.0 / (n as f32);

        for (band_idx, &center_hz) in SPECTRUM_CENTER_FREQS_HZ.iter().enumerate() {
            let clamped_hz = center_hz.min(nyquist);
            let omega = 2.0 * std::f32::consts::PI * clamped_hz / sr;
            let coeff = 2.0 * omega.cos();
            let mut s1 = 0.0_f32;
            let mut s2 = 0.0_f32;
            for &x in &mono[..n] {
                let s0 = x + coeff * s1 - s2;
                s2 = s1;
                s1 = s0;
            }
            let power = (s1 * s1 + s2 * s2 - coeff * s1 * s2).max(0.0);
            let mag = power.sqrt() * inv_n;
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

    /// Core real-time dual-deck mixing callback (shared by F32/I16/U16 cpal output streams & unit tests).
    pub fn render_stereo_block(&self, stereo: &mut [f32]) -> usize {
        stereo.fill(0.0);
        let frames = stereo.len() / 2;
        if frames == 0 {
            return 0;
        }

        let mut any_audio_frames = 0usize;
        let mut ended_callbacks: Vec<Box<dyn FnOnce() + Send>> = Vec::new();

        if let Ok(mut slots) = self.decks.try_lock() {
            // 1. Mix fading-out deck (Deck A during crossfade / soft switch)
            let mut drop_fading = false;
            if let Some(fade_deck) = slots.fading_out.as_mut() {
                let flushed = fade_deck.flush_if_needed();
                if !flushed {
                    for f in 0..frames {
                        if fade_deck.envelope.is_finished_fade_out() {
                            drop_fading = true;
                            break;
                        }
                        if let (Some(l), Some(r)) = (fade_deck.consumer.try_pop(), fade_deck.consumer.try_pop()) {
                            let g = fade_deck.envelope.next_gain();
                            stereo[f * 2] += l * g;
                            stereo[f * 2 + 1] += r * g;
                            any_audio_frames = any_audio_frames.max(f + 1);
                        } else if fade_deck.control.eof_reached.load(Ordering::Acquire) {
                            drop_fading = true;
                            break;
                        } else {
                            break;
                        }
                    }
                    if fade_deck.envelope.is_finished_fade_out() {
                        drop_fading = true;
                    }
                }
            }
            if drop_fading {
                if let Some(old) = slots.fading_out.take() {
                    old.control.playing.store(false, Ordering::Relaxed);
                    old.control.stop_flag.store(true, Ordering::Relaxed);
                }
            }

            // 2. Mix primary deck (with 0ms sample-accurate gapless promotion if EOF reached!)
            let mut primary_played = 0usize;
            let mut gapless_promote = false;
            let mut primary_ended = false;
            let has_staged_gapless = slots.staged_gapless.is_some();

            if let Some(primary) = slots.primary.as_mut() {
                let flushed = primary.flush_if_needed();
                if !flushed && primary.control.playing.load(Ordering::Relaxed) {
                    let eof_now = primary.control.eof_reached.load(Ordering::Acquire);
                    // Adaptive weak-network re-buffer hysteresis (ExoPlayer-style):
                    // When the ring buffer drains mid-stream on slow Wi-Fi, pause cleanly
                    // until ~2.2s of PCM (or EOF) has accumulated instead of machine-gun chopping!
                    let sr = primary
                        .control
                        .output_sample_rate
                        .load(Ordering::Relaxed)
                        .max(8_000) as usize;
                    let resume_threshold_samples =
                        ((sr * 22 / 10) * 2).min((DECK_RINGBUF_STEREO_SAMPLES * 6) / 10);
                    let mut hold_for_rebuffer =
                        primary.control.rebuffering.load(Ordering::Acquire);
                    if hold_for_rebuffer {
                        if eof_now || primary.consumer.occupied_len() >= resume_threshold_samples {
                            primary.control.rebuffering.store(false, Ordering::Release);
                            primary.envelope = DeckEnvelope::fade_in(28, sr as u32);
                            hold_for_rebuffer = false;
                        }
                    }

                    if !hold_for_rebuffer {
                        for f in 0..frames {
                            if let (Some(l), Some(r)) =
                                (primary.consumer.try_pop(), primary.consumer.try_pop())
                            {
                                let g = primary.envelope.next_gain();
                                stereo[f * 2] += l * g;
                                stereo[f * 2 + 1] += r * g;
                                primary_played += 1;
                                any_audio_frames = any_audio_frames.max(f + 1);
                            } else if primary.control.eof_reached.load(Ordering::Acquire)
                                && primary.consumer.occupied_len() < 2
                            {
                                // Primary finished! If a gapless deck is staged, switch seamlessly on the VERY NEXT SAMPLE!
                                if has_staged_gapless {
                                    gapless_promote = true;
                                } else if !primary.control.ended_emitted.swap(true, Ordering::AcqRel)
                                {
                                    primary_ended = true;
                                }
                                break;
                            } else {
                                // Ring buffer drained mid-stream (not EOF): engage re-buffer hysteresis!
                                if !primary.control.eof_reached.load(Ordering::Acquire) {
                                    primary.control.rebuffering.store(true, Ordering::Release);
                                }
                                break;
                            }
                        }
                    }

                    if primary_played > 0 {
                        primary
                            .control
                            .played_frames
                            .fetch_add(primary_played as u64, Ordering::Relaxed);
                        primary
                            .control
                            .position_ms
                            .store(primary.control.current_position_ms(), Ordering::Relaxed);
                    }
                }
            }

            if gapless_promote {
                if let Some(old_primary) = slots.primary.take() {
                    old_primary.control.playing.store(false, Ordering::Relaxed);
                    old_primary.control.stop_flag.store(true, Ordering::Relaxed);
                }
                if let Some(mut next_deck) = slots.staged_gapless.take() {
                    next_deck.control.playing.store(true, Ordering::Relaxed);
                    next_deck.envelope = DeckEnvelope::unity();
                    let next_seq = next_deck.control.track_seq;
                    // Continue filling remaining frames in THIS SAME callback block -> 0ms gapless seam!
                    let mut next_played = 0usize;
                    for f in primary_played..frames {
                        if let (Some(l), Some(r)) =
                            (next_deck.consumer.try_pop(), next_deck.consumer.try_pop())
                        {
                            stereo[f * 2] += l;
                            stereo[f * 2 + 1] += r;
                            next_played += 1;
                            any_audio_frames = any_audio_frames.max(f + 1);
                        } else {
                            break;
                        }
                    }
                    if next_played > 0 {
                        next_deck
                            .control
                            .played_frames
                            .fetch_add(next_played as u64, Ordering::Relaxed);
                        next_deck
                            .control
                            .position_ms
                            .store(next_deck.control.current_position_ms(), Ordering::Relaxed);
                    }
                    slots.primary = Some(next_deck);
                    if let Some(cb) = slots.on_gapless_promoted.as_mut() {
                        cb(next_seq);
                    }
                }
            } else if primary_ended {
                if let Some(primary) = slots.primary.as_mut() {
                    primary.control.playing.store(false, Ordering::Relaxed);
                    if let Some(cb) = primary.on_ended.take() {
                        ended_callbacks.push(cb);
                    }
                }
            }
        }

        // Fire ended callbacks outside lock
        for cb in ended_callbacks {
            std::thread::spawn(cb);
        }

        if any_audio_frames > 0 {
            let active_slice = &mut stereo[..any_audio_frames * 2];
            if let Ok(mut dsp) = self.dsp.try_lock() {
                dsp.process_stereo_interleaved(active_slice);
            } else {
                // CRITICAL anti-crackle guard: if DSP lock is briefly held (e.g., loading a spatial IR
                // or changing EQ bands), NEVER output raw unattenuated 100% PCM — apply lock-free
                // atomic volume + output gain + fade + soft limiter instead!
                let fallback_gain = self.dsp_atomics.fallback_linear_gain();
                for s in active_slice.iter_mut() {
                    *s = MeluneDspProcessor::soft_limit(*s * fallback_gain);
                }
            }
            // If this block ended early (underrun / end of stream / pause mid-block), apply a
            // micro fade-down ramp over up to 64 frames (~1.3ms) to eliminate click/pop artifacts.
            if any_audio_frames < frames {
                let tail_l = stereo[(any_audio_frames - 1) * 2];
                let tail_r = stereo[(any_audio_frames - 1) * 2 + 1];
                if tail_l.abs().max(tail_r.abs()) > 1e-4 {
                    let ramp_frames = (frames - any_audio_frames).min(64);
                    for i in 0..ramp_frames {
                        let k = 1.0 - ((i + 1) as f32 / (ramp_frames + 1) as f32);
                        let idx = (any_audio_frames + i) * 2;
                        stereo[idx] = tail_l * k;
                        stereo[idx + 1] = tail_r * k;
                    }
                }
            }
            self.update_meter_from_stereo(&stereo[..any_audio_frames * 2]);
        } else {
            // Smooth de-click ramp from previous block's final sample to 0.0 on pause or lock miss
            let prev_l = f32::from_bits(self.last_out_l_bits.load(Ordering::Relaxed));
            let prev_r = f32::from_bits(self.last_out_r_bits.load(Ordering::Relaxed));
            if prev_l.is_finite()
                && prev_r.is_finite()
                && prev_l.abs().max(prev_r.abs()) > 1e-4
            {
                let ramp_frames = frames.min(64);
                for f in 0..ramp_frames {
                    let k = 1.0 - ((f + 1) as f32 / ramp_frames as f32);
                    stereo[f * 2] = prev_l * k;
                    stereo[f * 2 + 1] = prev_r * k;
                }
            }
            self.rms_energy_milli.store(0, Ordering::Relaxed);
            for bin in &self.spectrum_bins {
                let p = bin.load(Ordering::Relaxed) as u16;
                bin.store(((p * 4) / 8) as u8, Ordering::Relaxed);
            }
        }

        let last_l = stereo[(frames - 1) * 2];
        let last_r = stereo[(frames - 1) * 2 + 1];
        self.last_out_l_bits.store(
            if last_l.is_finite() { last_l } else { 0.0 }.to_bits(),
            Ordering::Relaxed,
        );
        self.last_out_r_bits.store(
            if last_r.is_finite() { last_r } else { 0.0 }.to_bits(),
            Ordering::Relaxed,
        );

        any_audio_frames
    }
}

pub struct PersistentAudioOutput {
    _stream: Stream,
    pub sample_rate: u32,
    pub device_name: String,
}

pub fn open_persistent_output_stream(
    device: &Device,
    shared: Arc<MixerSharedState>,
) -> Result<PersistentAudioOutput, String> {
    let default_cfg = device
        .default_output_config()
        .map_err(|e| format!("無法獲取音訊裝置輸出配置: {e}"))?;
    let sample_rate = default_cfg.sample_rate().0.max(8_000);
    let out_channels = default_cfg.channels().max(1) as usize;
    let sample_format = default_cfg.sample_format();
    let config: StreamConfig = default_cfg.into();
    let device_name = device.name().unwrap_or_else(|_| "Default Output".to_string());

    shared
        .output_sample_rate
        .store(sample_rate, Ordering::Release);
    shared.stream_error_flag.store(false, Ordering::Release);
    if let Ok(mut dsp) = shared.dsp.lock() {
        dsp.set_sample_rate(sample_rate);
    }
    if let Ok(slots) = shared.decks.lock() {
        if let Some(d) = slots.primary.as_ref() {
            d.control.commit_output_sample_rate_change(sample_rate);
        }
        if let Some(d) = slots.fading_out.as_ref() {
            d.control.commit_output_sample_rate_change(sample_rate);
        }
        if let Some(d) = slots.staged_gapless.as_ref() {
            d.control.commit_output_sample_rate_change(sample_rate);
        }
    }

    let err_flag = shared.stream_error_flag.clone();
    let err_fn = move |err| {
        eprintln!("[MIYIN Mixer] cpal stream error (triggering auto-recovery): {err}");
        err_flag.store(true, Ordering::Release);
    };

    let stream = match sample_format {
        SampleFormat::F32 => {
            let st = shared.clone();
            let mut stereo_scratch = vec![0.0_f32; 4096 * 2];
            device.build_output_stream(
                &config,
                move |data: &mut [f32], _| {
                    let frames = data.len() / out_channels;
                    let needed = frames * 2;
                    if stereo_scratch.len() < needed {
                        stereo_scratch.resize(needed, 0.0);
                    }
                    let slice = &mut stereo_scratch[..needed];
                    st.render_stereo_block(slice);
                    write_stereo_to_f32(data, out_channels, slice, frames);
                },
                err_fn,
                None,
            )
        }
        SampleFormat::I16 => {
            let st = shared.clone();
            let mut stereo_scratch = vec![0.0_f32; 4096 * 2];
            device.build_output_stream(
                &config,
                move |data: &mut [i16], _| {
                    let frames = data.len() / out_channels;
                    let needed = frames * 2;
                    if stereo_scratch.len() < needed {
                        stereo_scratch.resize(needed, 0.0);
                    }
                    let slice = &mut stereo_scratch[..needed];
                    st.render_stereo_block(slice);
                    for f in 0..frames {
                        let l = (slice[f * 2].clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
                        let r = (slice[f * 2 + 1].clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
                        if out_channels == 1 {
                            data[f] = ((l as i32 + r as i32) / 2) as i16;
                        } else {
                            data[f * out_channels] = l;
                            data[f * out_channels + 1] = r;
                            for ch in 2..out_channels {
                                data[f * out_channels + ch] = 0;
                            }
                        }
                    }
                },
                err_fn,
                None,
            )
        }
        SampleFormat::U16 => {
            let st = shared.clone();
            let mut stereo_scratch = vec![0.0_f32; 4096 * 2];
            device.build_output_stream(
                &config,
                move |data: &mut [u16], _| {
                    let frames = data.len() / out_channels;
                    let needed = frames * 2;
                    if stereo_scratch.len() < needed {
                        stereo_scratch.resize(needed, 0.0);
                    }
                    let slice = &mut stereo_scratch[..needed];
                    st.render_stereo_block(slice);
                    for f in 0..frames {
                        let l = (((slice[f * 2].clamp(-1.0, 1.0) + 1.0) * 0.5) * u16::MAX as f32) as u16;
                        let r = (((slice[f * 2 + 1].clamp(-1.0, 1.0) + 1.0) * 0.5) * u16::MAX as f32) as u16;
                        if out_channels == 1 {
                            data[f] = ((l as u32 + r as u32) / 2) as u16;
                        } else {
                            data[f * out_channels] = l;
                            data[f * out_channels + 1] = r;
                            for ch in 2..out_channels {
                                data[f * out_channels + ch] = u16::MAX / 2;
                            }
                        }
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
    .map_err(|e| format!("初始化持久化音訊混音流失敗: {e}"))?;

    stream
        .play()
        .map_err(|e| format!("啟動持久化音訊混音流失敗: {e}"))?;

    Ok(PersistentAudioOutput {
        _stream: stream,
        sample_rate,
        device_name,
    })
}

fn write_stereo_to_f32(out: &mut [f32], out_channels: usize, stereo: &[f32], frames: usize) {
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

/// 4.0 seconds of stereo f32 PCM at 48kHz (~1.5 MB) for rock-solid weak-network playback
pub const DECK_RINGBUF_STEREO_SAMPLES: usize = 192_000 * 2;

pub fn create_deck_ringbuf() -> (HeapProd<f32>, HeapCons<f32>) {
    let rb = HeapRb::<f32>::new(DECK_RINGBUF_STEREO_SAMPLES);
    rb.split()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ringbuf::traits::Producer;

    #[test]
    fn equal_power_crossfade_preserves_constant_power_across_decks() {
        let mixer = MixerSharedState::new(48_000);
        let (mut prod_a, cons_a) = create_deck_ringbuf();
        let (mut prod_b, cons_b) = create_deck_ringbuf();

        let ctrl_a = Arc::new(DeckControl::new(1, 48_000));
        let ctrl_b = Arc::new(DeckControl::new(2, 48_000));
        ctrl_a.playing.store(true, Ordering::Relaxed);
        ctrl_b.playing.store(true, Ordering::Relaxed);

        // Fill 4800 frames (100ms) on Deck A = 0.4, Deck B = 0.4
        for _ in 0..4800 {
            let _ = prod_a.try_push(0.4);
            let _ = prod_a.try_push(0.4);
            let _ = prod_b.try_push(0.4);
            let _ = prod_b.try_push(0.4);
        }

        {
            let mut slots = mixer.decks.lock().unwrap();
            slots.fading_out = Some(MixerDeckSlot::new(
                cons_a,
                ctrl_a.clone(),
                DeckEnvelope::fade_out(100, 48_000),
                None,
            ));
            slots.primary = Some(MixerDeckSlot::new(
                cons_b,
                ctrl_b.clone(),
                DeckEnvelope::fade_in(100, 48_000),
                None,
            ));
        }

        let mut stereo = vec![0.0_f32; 4800 * 2];
        let rendered = mixer.render_stereo_block(&mut stereo);
        assert_eq!(rendered, 4800);

        // At midpoint (frame 2400), cos(pi/4) + sin(pi/4) = sqrt(2) -> 0.4 * 1.414 ≈ 0.565
        let mid = stereo[2400 * 2];
        assert!(
            mid > 0.50 && mid < 0.62,
            "expected equal-power crossfade midpoint ~0.565, got {mid}"
        );

        // At end (frame 4799), Deck A faded out cleanly, Deck B near unity 0.4
        let tail = stereo[4799 * 2];
        assert!(
            (tail - 0.4).abs() < 0.03,
            "expected tail ~0.4 after crossfade completion, got {tail}"
        );

        // Fading-out deck should be dropped & stopped cleanly once envelope completes
        let mut next_block = vec![0.0_f32; 64];
        mixer.render_stereo_block(&mut next_block);
        assert!(mixer.decks.lock().unwrap().fading_out.is_none());
        assert!(ctrl_a.stop_flag.load(Ordering::Relaxed));
    }

    #[test]
    fn gapless_promotion_has_zero_silent_frames_between_decks() {
        let mixer = MixerSharedState::new(48_000);
        let (mut prod_a, cons_a) = create_deck_ringbuf();
        let (mut prod_b, cons_b) = create_deck_ringbuf();

        let ctrl_a = Arc::new(DeckControl::new(10, 48_000));
        let ctrl_b = Arc::new(DeckControl::new(11, 48_000));
        ctrl_a.playing.store(true, Ordering::Relaxed);
        ctrl_a.eof_reached.store(true, Ordering::Release);

        // 10 frames of Deck A = 0.25, immediately followed by 20 frames of Deck B = 0.60
        for _ in 0..10 {
            let _ = prod_a.try_push(0.25);
            let _ = prod_a.try_push(0.25);
        }
        for _ in 0..20 {
            let _ = prod_b.try_push(0.60);
            let _ = prod_b.try_push(0.60);
        }

        let promoted_seq = Arc::new(AtomicU64::new(0));
        let promoted_seq_cb = promoted_seq.clone();
        {
            let mut slots = mixer.decks.lock().unwrap();
            slots.primary = Some(MixerDeckSlot::new(
                cons_a,
                ctrl_a,
                DeckEnvelope::unity(),
                None,
            ));
            slots.staged_gapless = Some(MixerDeckSlot::new(
                cons_b,
                ctrl_b,
                DeckEnvelope::unity(),
                None,
            ));
            slots.on_gapless_promoted = Some(Box::new(move |seq| {
                promoted_seq_cb.store(seq, Ordering::Release);
            }));
        }

        let mut stereo = vec![0.0_f32; 30 * 2];
        let rendered = mixer.render_stereo_block(&mut stereo);
        assert_eq!(rendered, 30);
        assert_eq!(promoted_seq.load(Ordering::Acquire), 11);

        // Frame 9 is last sample of Deck A (0.25), Frame 10 is FIRST sample of Deck B (0.60) — ZERO silence!
        assert!((stereo[9 * 2] - 0.25).abs() < 1e-3);
        assert!((stereo[10 * 2] - 0.60).abs() < 1e-3);
        assert!((stereo[29 * 2] - 0.60).abs() < 1e-3);
    }

    #[test]
    fn dsp_lock_contention_never_blasts_unattenuated_pcm() {
        let mixer = MixerSharedState::new(48_000);
        mixer.dsp_atomics.set_volume(0.15);

        let (mut prod, cons) = create_deck_ringbuf();
        let ctrl = Arc::new(DeckControl::new(99, 48_000));
        ctrl.playing.store(true, Ordering::Relaxed);
        for i in 0..64 {
            let sample = if i == 10 { f32::NAN } else { 0.9_f32 };
            let _ = prod.try_push(sample);
            let _ = prod.try_push(0.9_f32);
        }
        {
            let mut slots = mixer.decks.lock().unwrap();
            slots.primary = Some(MixerDeckSlot::new(cons, ctrl, DeckEnvelope::unity(), None));
        }

        // Simulate concurrent DSP mutex contention (e.g., loading spatial IR)
        let _dsp_guard = mixer.dsp.lock().unwrap();

        let mut stereo = vec![0.0_f32; 64 * 2];
        let rendered = mixer.render_stereo_block(&mut stereo);
        assert_eq!(rendered, 64);
        // Sample 10 had NaN on left channel -> must be sanitized to 0.0
        assert_eq!(stereo[10 * 2], 0.0);
        // All other samples must be attenuated by 0.15 (~0.135), NEVER blasting 0.9!
        for &s in &stereo {
            assert!(s.is_finite(), "non-finite sample leaked: {s}");
            assert!(s.abs() <= 0.16, "unattenuated PCM blast detected: {s}");
        }
    }

    #[test]
    fn pause_or_underrun_declicks_smoothly_to_zero() {
        let mixer = MixerSharedState::new(48_000);
        let (mut prod, cons) = create_deck_ringbuf();
        let ctrl = Arc::new(DeckControl::new(100, 48_000));
        ctrl.playing.store(true, Ordering::Relaxed);
        for _ in 0..64 {
            let _ = prod.try_push(0.5);
            let _ = prod.try_push(0.5);
        }
        {
            let mut slots = mixer.decks.lock().unwrap();
            slots.primary = Some(MixerDeckSlot::new(
                cons,
                ctrl.clone(),
                DeckEnvelope::unity(),
                None,
            ));
        }

        let mut active = vec![0.0_f32; 64 * 2];
        mixer.render_stereo_block(&mut active);
        assert!((active[63 * 2] - 0.5).abs() < 1e-3);

        // Abrupt pause -> next block must ramp smoothly down instead of hard cliff 0.5 -> 0.0
        ctrl.playing.store(false, Ordering::Relaxed);
        let mut paused = vec![0.0_f32; 128 * 2];
        mixer.render_stereo_block(&mut paused);
        assert!(paused[0] > 0.45 && paused[0] < 0.5, "first ramp sample was {}", paused[0]);
        assert!(paused[32 * 2] > 0.15 && paused[32 * 2] < 0.35);
        assert_eq!(paused[63 * 2], 0.0);
        assert_eq!(paused[127 * 2], 0.0);
    }

    #[test]
    fn weak_network_rebuffer_hysteresis_waits_for_headroom_then_resumes_cleanly() {
        let mixer = MixerSharedState::new(48_000);
        let (mut prod, cons) = create_deck_ringbuf();
        let ctrl = Arc::new(DeckControl::new(101, 48_000));
        ctrl.playing.store(true, Ordering::Relaxed);

        // Push only 32 frames (not EOF), then request a 64-frame block -> triggers underrun -> rebuffering!
        for _ in 0..32 {
            let _ = prod.try_push(0.4);
            let _ = prod.try_push(0.4);
        }
        {
            let mut slots = mixer.decks.lock().unwrap();
            slots.primary = Some(MixerDeckSlot::new(
                cons,
                ctrl.clone(),
                DeckEnvelope::unity(),
                None,
            ));
        }
        let mut block1 = vec![0.0_f32; 64 * 2];
        let r1 = mixer.render_stereo_block(&mut block1);
        assert_eq!(r1, 32);
        assert!(ctrl.rebuffering.load(Ordering::Acquire));

        // Drip-feed only 1000 frames (~20ms) -> MUST STAY IN REBUFFERING (0 choppy output!)
        for _ in 0..1000 {
            let _ = prod.try_push(0.4);
            let _ = prod.try_push(0.4);
        }
        let mut block2 = vec![0.0_f32; 64 * 2];
        let r2 = mixer.render_stereo_block(&mut block2);
        assert_eq!(r2, 0, "must hold cleanly while rebuffering instead of stuttering");
        assert!(ctrl.rebuffering.load(Ordering::Acquire));

        // Accumulate >= 2.2s (105,600 frames) -> exits rebuffering and resumes with smooth fade-in!
        for _ in 0..106_000 {
            let _ = prod.try_push(0.4);
            let _ = prod.try_push(0.4);
        }
        let mut block3 = vec![0.0_f32; 64 * 2];
        let r3 = mixer.render_stereo_block(&mut block3);
        assert_eq!(r3, 64);
        assert!(!ctrl.rebuffering.load(Ordering::Acquire));
    }
}
