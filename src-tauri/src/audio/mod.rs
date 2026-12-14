pub mod cache;
pub mod convolver;
pub mod decoder;
pub mod dsd;
pub mod dsp;
pub mod loudness;
pub mod mixer;
pub mod smtc;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

use crate::http::HttpState;
use cache::{AudioCacheStats, DiskAudioCache, PreparedStreamMedia, ProgressiveStreamState};
use convolver::{
    decode_impulse_bytes, decode_impulse_file, delete_local_spatial_ir, import_local_spatial_ir,
    list_local_spatial_irs, LocalSpatialEffectEntry,
};
use decoder::{
    decode_file_into_deck, decode_source_into_deck, list_output_devices,
    resolve_effective_default_device_name, resolve_output_device, DesktopAudioOutputDevice,
};
use dsp::preset_bands;
use loudness::LoudnessStats;
use mixer::{
    create_deck_ringbuf, open_persistent_output_stream, AudioStreamSpec, DeckControl, DeckEnvelope,
    MixerDeckSlot, MixerSharedState, TransitionMode,
};
use smtc::SystemMediaControls;
use symphonia::core::io::MediaSource;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerTrackMetadata {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover_url: Option<String>,
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerLoadOptions {
    pub url: String,
    pub headers: Option<HashMap<String, String>>,
    pub metadata: PlayerTrackMetadata,
    pub auto_play: Option<bool>,
    pub track_seq: u64,
    pub cache_key: Option<String>,
    pub queue_index: Option<i64>,
    pub start_position_ms: Option<u64>,
    pub is_recovery: Option<bool>,
    pub variant_id: Option<String>,
    pub audio_track_index: Option<i32>,
    pub crossfade_ms: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpcomingTrackPayload {
    pub media_id: String,
    pub queue_index: i64,
    pub url: String,
    pub headers: Option<HashMap<String, String>>,
    pub metadata: PlayerTrackMetadata,
    pub cache_key: Option<String>,
    pub audio_track_index: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerStateSnapshot {
    pub is_playing: bool,
    pub is_buffering: bool,
    pub current_time_ms: u64,
    pub duration_ms: u64,
    pub volume: f32,
    pub speed: f32,
    pub repeat_one: bool,
    pub track_seq: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerTimeEvent {
    pub current_time_ms: u64,
    pub duration_ms: u64,
    pub is_playing: bool,
    pub track_seq: u64,
    pub sampled_at: u64,
    pub energy: f32,
    pub spectrum: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerStateEvent {
    pub is_playing: bool,
    pub is_buffering: bool,
    pub ended: bool,
    pub track_seq: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerErrorEvent {
    pub code: String,
    pub message: String,
    pub track_seq: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCommandEvent {
    pub command: String,
    pub position_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackRecoveryEvent {
    pub reason: String,
    pub position_ms: u64,
    pub error_code: String,
    pub message: String,
    pub track_seq: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackAutoAdvancedEvent {
    pub queue_index: i64,
    pub track_seq: u64,
    pub media_id: String,
    pub transition_mode: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputDeviceChangedEvent {
    pub device_name: String,
    pub sample_rate: u32,
    pub is_auto: bool,
    pub fell_back_to_default: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OkResult {
    pub ok: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedResult {
    pub cached: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovedResult {
    pub removed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearedResult {
    pub cleared: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpatialApplyResult {
    pub ok: bool,
    pub active_id: Option<String>,
    pub active_name: Option<String>,
    pub wet_mix: f32,
}

enum OutputThreadMsg {
    Ensure {
        preferred_device: Option<String>,
        reply: mpsc::Sender<Result<u32, String>>,
    },
    Rebuild {
        preferred_device: Option<String>,
        reply: mpsc::Sender<Result<u32, String>>,
    },
}

enum SmtcMsg {
    Metadata {
        title: String,
        artist: String,
        album: String,
        cover_url: Option<String>,
        duration_ms: Option<u64>,
    },
    Playback {
        is_playing: bool,
        position_ms: u64,
    },
    Stopped,
}

#[derive(Debug, Clone)]
struct PreparedUpcomingItem {
    payload: UpcomingTrackPayload,
    local_file: PathBuf,
    staged_seq: Option<u64>,
}

pub struct AudioEngineState {
    app: AppHandle,
    cache: Arc<DiskAudioCache>,
    spatial_ir_dir: PathBuf,
    mixer: Arc<MixerSharedState>,
    output_tx: Mutex<mpsc::Sender<OutputThreadMsg>>,
    active_control: Mutex<Option<Arc<DeckControl>>>,
    active_file: Mutex<Option<PathBuf>>,
    active_stream: Mutex<Option<Arc<ProgressiveStreamState>>>,
    active_audio_track_index: Mutex<Option<i32>>,
    preferred_device: Arc<Mutex<Option<String>>>,
    track_seq: AtomicU64,
    is_buffering: AtomicBool,
    volume: Mutex<f32>,
    speed: Mutex<f32>,
    repeat_one: AtomicBool,
    eq_bands: Mutex<[f32; 10]>,
    output_gain_db: Mutex<f32>,
    transition_mode: Mutex<TransitionMode>,
    transition_fade_ms: AtomicU32,
    upcoming_ready: Mutex<Option<PreparedUpcomingItem>>,
    auto_crossfade_armed_seq: AtomicU64,
    smtc_tx: Mutex<Option<mpsc::Sender<SmtcMsg>>>,
}

impl AudioEngineState {
    pub fn new(
        app: AppHandle,
        cache_root: &Path,
        data_root: &Path,
        hwnd_raw: Option<usize>,
    ) -> Result<Self, String> {
        let cache = Arc::new(DiskAudioCache::open(cache_root)?);
        let spatial_ir_dir = data_root.join("spatial_irs");
        let _ = std::fs::create_dir_all(&spatial_ir_dir);

        let mixer = Arc::new(MixerSharedState::new(48_000));
        let preferred_device = Arc::new(Mutex::new(None::<String>));

        // Dedicated OS thread owning the !Send cpal::Stream (WASAPI COM thread-safe!)
        // Also monitors Windows default output changes (Bluetooth/wired headphones connect/disconnect)
        // and recovers automatically from cpal StreamError::DeviceNotAvailable without dropping streams.
        let (output_tx, output_rx) = mpsc::channel::<OutputThreadMsg>();
        let out_mixer = mixer.clone();
        let out_app = app.clone();
        let out_pref = preferred_device.clone();
        thread::spawn(move || {
            let mut active_stream: Option<mixer::PersistentAudioOutput> = None;
            let mut tracked_preferred: Option<String> = None;
            let mut poll_ticks: u32 = 0;

            loop {
                match output_rx.recv_timeout(Duration::from_millis(350)) {
                    Ok(OutputThreadMsg::Ensure {
                        preferred_device,
                        reply,
                    }) => {
                        tracked_preferred =
                            preferred_device.filter(|s| !s.trim().is_empty());
                        if let Some(existing) = active_stream.as_ref() {
                            if !out_mixer.stream_error_flag.load(Ordering::Acquire) {
                                let _ = reply.send(Ok(existing.sample_rate));
                                continue;
                            }
                            active_stream.take();
                        }
                        let res = resolve_output_device(tracked_preferred.as_deref())
                            .and_then(|dev| open_persistent_output_stream(&dev, out_mixer.clone()));
                        match res {
                            Ok(out) => {
                                let sr = out.sample_rate;
                                active_stream = Some(out);
                                let _ = reply.send(Ok(sr));
                            }
                            Err(e) => {
                                let _ = reply.send(Err(e));
                            }
                        }
                    }
                    Ok(OutputThreadMsg::Rebuild {
                        preferred_device,
                        reply,
                    }) => {
                        tracked_preferred =
                            preferred_device.filter(|s| !s.trim().is_empty());
                        active_stream.take();
                        let res = resolve_output_device(tracked_preferred.as_deref())
                            .and_then(|dev| open_persistent_output_stream(&dev, out_mixer.clone()));
                        match res {
                            Ok(out) => {
                                let sr = out.sample_rate;
                                let name = out.device_name.clone();
                                if let Ok(mut dsp) = out_mixer.dsp.lock() {
                                    dsp.start_fade(0.0, 0);
                                    dsp.start_fade(1.0, 25);
                                }
                                active_stream = Some(out);
                                let _ = out_app.emit(
                                    "echo-player://output-device-changed",
                                    OutputDeviceChangedEvent {
                                        device_name: name,
                                        sample_rate: sr,
                                        is_auto: tracked_preferred.is_none(),
                                        fell_back_to_default: false,
                                    },
                                );
                                let _ = reply.send(Ok(sr));
                            }
                            Err(e) => {
                                let _ = reply.send(Err(e));
                            }
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        let Some(cur_name) =
                            active_stream.as_ref().map(|s| s.device_name.clone())
                        else {
                            continue;
                        };
                        poll_ticks = poll_ticks.wrapping_add(1);
                        let err_triggered =
                            out_mixer.stream_error_flag.swap(false, Ordering::AcqRel);

                        let should_check = err_triggered || (poll_ticks % 2 == 0);
                        if !should_check {
                            continue;
                        }

                        let needs_rebind = if tracked_preferred.is_none() {
                            if err_triggered {
                                true
                            } else {
                                match resolve_effective_default_device_name() {
                                    Some(target) => target != cur_name,
                                    None => false,
                                }
                            }
                        } else {
                            err_triggered
                        };

                        if !needs_rebind {
                            continue;
                        }

                        // Let Windows WASAPI settle Bluetooth A2DP stereo endpoints cleanly (~250ms)
                        thread::sleep(Duration::from_millis(250));
                        active_stream.take();

                        let res = resolve_output_device(tracked_preferred.as_deref())
                            .and_then(|dev| open_persistent_output_stream(&dev, out_mixer.clone()));
                        if let Ok(out) = res {
                            let sr = out.sample_rate;
                            let new_name = out.device_name.clone();
                            let fell_back = tracked_preferred
                                .as_deref()
                                .map(|p| p != new_name)
                                .unwrap_or(false);
                            if fell_back {
                                tracked_preferred = None;
                                if let Ok(mut pref) = out_pref.lock() {
                                    *pref = None;
                                }
                            }
                            if let Ok(mut dsp) = out_mixer.dsp.lock() {
                                dsp.start_fade(0.0, 0);
                                dsp.start_fade(1.0, 25);
                            }
                            active_stream = Some(out);
                            let _ = out_app.emit(
                                "echo-player://output-device-changed",
                                OutputDeviceChangedEvent {
                                    device_name: new_name,
                                    sample_rate: sr,
                                    is_auto: tracked_preferred.is_none(),
                                    fell_back_to_default: fell_back,
                                },
                            );
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        });

        // Dedicated thread for OS media controls (Windows SMTC / macOS NowPlaying)
        let (smtc_tx, smtc_rx) = mpsc::channel::<SmtcMsg>();
        let smtc_app = app.clone();
        thread::spawn(move || {
            let hwnd = hwnd_raw.map(|p| p as *mut std::ffi::c_void);
            let mut smtc = SystemMediaControls::new(smtc_app, hwnd);
            while let Ok(msg) = smtc_rx.recv() {
                match msg {
                    SmtcMsg::Metadata {
                        title,
                        artist,
                        album,
                        cover_url,
                        duration_ms,
                    } => {
                        smtc.set_metadata(
                            &title,
                            &artist,
                            &album,
                            cover_url.as_deref(),
                            duration_ms,
                        );
                    }
                    SmtcMsg::Playback {
                        is_playing,
                        position_ms,
                    } => {
                        smtc.set_playback(is_playing, position_ms);
                    }
                    SmtcMsg::Stopped => smtc.set_stopped(),
                }
            }
        });

        Ok(Self {
            app,
            cache,
            spatial_ir_dir,
            mixer,
            output_tx: Mutex::new(output_tx),
            active_control: Mutex::new(None),
            active_file: Mutex::new(None),
            active_stream: Mutex::new(None),
            active_audio_track_index: Mutex::new(None),
            preferred_device,
            track_seq: AtomicU64::new(0),
            is_buffering: AtomicBool::new(false),
            volume: Mutex::new(1.0),
            speed: Mutex::new(1.0),
            repeat_one: AtomicBool::new(false),
            eq_bands: Mutex::new([0.0; 10]),
            output_gain_db: Mutex::new(0.0),
            transition_mode: Mutex::new(TransitionMode::Fade),
            transition_fade_ms: AtomicU32::new(2600),
            upcoming_ready: Mutex::new(None),
            auto_crossfade_armed_seq: AtomicU64::new(0),
            smtc_tx: Mutex::new(Some(smtc_tx)),
        })
    }

    fn ensure_output_stream(&self) -> Result<u32, String> {
        let pref = self.preferred_device.lock().ok().and_then(|g| g.clone());
        let (tx, rx) = mpsc::channel();
        self.output_tx
            .lock()
            .map_err(|_| "音訊輸出執行緒鎖異常".to_string())?
            .send(OutputThreadMsg::Ensure {
                preferred_device: pref,
                reply: tx,
            })
            .map_err(|_| "音訊輸出執行緒已停止".to_string())?;
        rx.recv().map_err(|_| "音訊輸出響應超時".to_string())?
    }

    fn rebuild_output_stream(&self) -> Result<u32, String> {
        let pref = self.preferred_device.lock().ok().and_then(|g| g.clone());
        let (tx, rx) = mpsc::channel();
        self.output_tx
            .lock()
            .map_err(|_| "音訊輸出執行緒鎖異常".to_string())?
            .send(OutputThreadMsg::Rebuild {
                preferred_device: pref,
                reply: tx,
            })
            .map_err(|_| "音訊輸出執行緒已停止".to_string())?;
        rx.recv().map_err(|_| "音訊輸出響應超時".to_string())?
    }

    pub fn spawn_time_ticker(engine: Arc<Self>) {
        // Wire gapless promotion callback from real-time mixer -> JS track-auto-advanced event
        {
            let eng_gap = engine.clone();
            if let Ok(mut slots) = engine.mixer.decks.lock() {
                slots.on_gapless_promoted = Some(Box::new(move |new_seq| {
                    let eng = eng_gap.clone();
                    thread::spawn(move || {
                        eng.handle_gapless_promoted(new_seq);
                    });
                }));
            }
        }

        thread::spawn(move || {
            let mut tick_count: u64 = 0;
            let mut last_rebuffering_state = false;
            loop {
                thread::sleep(Duration::from_millis(100));
                tick_count = tick_count.wrapping_add(1);

                let ctrl = engine.active_control.lock().ok().and_then(|g| g.clone());
                if let Some(c) = ctrl {
                    let is_playing = c.playing.load(Ordering::Relaxed);
                    let rebuf_now = is_playing && c.rebuffering.load(Ordering::Acquire);
                    if rebuf_now != last_rebuffering_state {
                        last_rebuffering_state = rebuf_now;
                        engine.is_buffering.store(rebuf_now, Ordering::Relaxed);
                        engine.emit_state(is_playing, rebuf_now, false, c.track_seq);
                    }
                    if !is_playing {
                        continue;
                    }
                    let pos = c.current_position_ms();
                    let dur = c.duration_ms.load(Ordering::Relaxed);
                    let seq = c.track_seq;
                    let energy =
                        (engine.mixer.rms_energy_milli.load(Ordering::Relaxed) as f32 / 1000.0)
                            .clamp(0.0, 1.0);
                    let spectrum = engine.mixer.snapshot_spectrum(true);
                    let sampled_at = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);

                    let _ = engine.app.emit(
                        "echo-player://time-update",
                        PlayerTimeEvent {
                            current_time_ms: pos,
                            duration_ms: dur,
                            is_playing,
                            track_seq: seq,
                            sampled_at,
                            energy,
                            spectrum,
                        },
                    );

                    // Emit real-time LUFS telemetry every ~600ms (100% LOCK-FREE — zero DSP contention!)
                    if tick_count % 6 == 0 {
                        let _ = engine.app.emit(
                            "echo-player://loudness-stats",
                            engine.mixer.dsp_atomics.loudness_stats(),
                        );
                    }

                    // Check automatic Crossfade / Gapless lookahead trigger near track end!
                    if !engine.repeat_one.load(Ordering::Relaxed) && dur >= 15_000 {
                        let remaining_ms = dur.saturating_sub(pos);
                        engine.maybe_trigger_auto_transition(seq, remaining_ms);
                    }
                }
            }
        });
    }

    fn handle_gapless_promoted(&self, promoted_seq: u64) {
        let upcoming_opt = self.upcoming_ready.lock().ok().and_then(|mut g| {
            if g.as_ref().and_then(|u| u.staged_seq) == Some(promoted_seq) {
                g.take()
            } else {
                None
            }
        });

        let new_primary_ctrl = self
            .mixer
            .decks
            .lock()
            .ok()
            .and_then(|slots| slots.primary.as_ref().map(|d| d.control.clone()));

        if let Some(ctrl) = new_primary_ctrl {
            self.track_seq.store(promoted_seq, Ordering::Relaxed);
            if let Ok(mut g) = self.active_control.lock() {
                *g = Some(ctrl.clone());
            }
            if let Ok(mut dsp) = self.mixer.dsp.lock() {
                dsp.reset_for_new_track();
            }
            let _ = self.app.emit("echo-player://audio-spec", ctrl.get_spec());
        }

        if let Some(item) = upcoming_opt {
            if let Ok(mut fg) = self.active_file.lock() {
                *fg = Some(item.local_file);
            }
            self.update_metadata(item.payload.metadata.clone());
            let _ = self.app.emit(
                "echo-player://track-auto-advanced",
                TrackAutoAdvancedEvent {
                    queue_index: item.payload.queue_index,
                    track_seq: promoted_seq,
                    media_id: item.payload.media_id,
                    transition_mode: "gapless".to_string(),
                },
            );
        }
    }

    fn maybe_trigger_auto_transition(&self, active_seq: u64, remaining_ms: u64) {
        let mode = self
            .transition_mode
            .lock()
            .map(|g| *g)
            .unwrap_or(TransitionMode::Fade);
        if mode != TransitionMode::Crossfade && mode != TransitionMode::Gapless {
            return;
        }
        if self.auto_crossfade_armed_seq.load(Ordering::Acquire) == active_seq {
            return;
        }

        let fade_ms = self.transition_fade_ms.load(Ordering::Relaxed).clamp(800, 12_000) as u64;
        let trigger_window_ms = if mode == TransitionMode::Crossfade {
            fade_ms
        } else {
            // Stage Gapless deck ~4.5 seconds before EOF so its ringbuf is 100% pre-filled!
            4_500
        };

        if remaining_ms > trigger_window_ms || remaining_ms < 250 {
            return;
        }

        let candidate = self
            .upcoming_ready
            .lock()
            .ok()
            .and_then(|g| g.clone());
        let Some(item) = candidate else {
            return;
        };
        if !item.local_file.exists() {
            return;
        }
        if self
            .auto_crossfade_armed_seq
            .swap(active_seq, Ordering::AcqRel)
            == active_seq
        {
            return;
        }

        let next_seq = active_seq.saturating_add(1);
        let out_rate = self
            .mixer
            .output_sample_rate
            .load(Ordering::Relaxed)
            .max(8_000);

        if mode == TransitionMode::Gapless {
            // Pre-open Deck B silently in staged_gapless slot — mixer promotes on exact EOF sample!
            let ctrl = self.prepare_deck_control(
                next_seq,
                out_rate,
                0,
                item.payload.metadata.duration_ms.unwrap_or(0),
                false, // Decoder pre-fills ringbuf, mixer flips playing=true on sample 0 of Deck B
            );
            let (prod, cons) = create_deck_ringbuf();
            let app_end = self.app.clone();
            let app_err = self.app.clone();
            let app_spec = self.app.clone();

            let slot = MixerDeckSlot::new(
                cons,
                ctrl.clone(),
                DeckEnvelope::unity(),
                Some(Box::new(move || {
                    let _ = app_end.emit(
                        "echo-player://state-change",
                        PlayerStateEvent {
                            is_playing: false,
                            is_buffering: false,
                            ended: true,
                            track_seq: next_seq,
                        },
                    );
                })),
            );

            if let Ok(mut slots) = self.mixer.decks.lock() {
                slots.staged_gapless = Some(slot);
            }
            if let Ok(mut up) = self.upcoming_ready.lock() {
                if let Some(u) = up.as_mut() {
                    u.staged_seq = Some(next_seq);
                }
            }

            let file_path = item.local_file.clone();
            let track_idx = item.payload.audio_track_index.filter(|&i| i >= 0);
            thread::spawn(move || {
                let _ = decode_file_into_deck(
                    &file_path,
                    track_idx,
                    0,
                    out_rate,
                    prod,
                    ctrl,
                    move |spec| {
                        let _ = app_spec.emit("echo-player://audio-spec", spec);
                    },
                    move |msg| {
                        let _ = app_err.emit(
                            "echo-player://error",
                            PlayerErrorEvent {
                                code: "RUST_GAPLESS_ERROR".to_string(),
                                message: msg,
                                track_seq: next_seq,
                            },
                        );
                    },
                );
            });
            return;
        }

        // Crossfade mode: overlap Deck A fading out with Deck B fading in right now!
        let fade_u32 = (remaining_ms.min(fade_ms)).clamp(500, 12_000) as u32;
        self.track_seq.store(next_seq, Ordering::Relaxed);
        if let Ok(mut up) = self.upcoming_ready.lock() {
            up.take();
        }
        self.start_file_on_mixer(
            item.local_file,
            item.payload.audio_track_index.filter(|&i| i >= 0),
            next_seq,
            0,
            item.payload.metadata.duration_ms.unwrap_or(0),
            true,
            Some(fade_u32),
        );
        self.update_metadata(item.payload.metadata);
        let _ = self.app.emit(
            "echo-player://track-auto-advanced",
            TrackAutoAdvancedEvent {
                queue_index: item.payload.queue_index,
                track_seq: next_seq,
                media_id: item.payload.media_id,
                transition_mode: "crossfade".to_string(),
            },
        );
    }

    pub fn is_playing(&self) -> bool {
        self.active_control
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|c| c.playing.load(Ordering::Relaxed)))
            .unwrap_or(false)
    }

    fn send_smtc(&self, msg: SmtcMsg) {
        if let Ok(guard) = self.smtc_tx.lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(msg);
            }
        }
    }

    fn emit_state(&self, is_playing: bool, is_buffering: bool, ended: bool, seq: u64) {
        let _ = self.app.emit(
            "echo-player://state-change",
            PlayerStateEvent {
                is_playing,
                is_buffering,
                ended,
                track_seq: seq,
            },
        );
    }

    fn stop_all_decks(&self) {
        if let Ok(mut sguard) = self.active_stream.lock() {
            if let Some(prev_stream) = sguard.take() {
                prev_stream.cancel();
            }
        }
        if let Ok(mut guard) = self.active_control.lock() {
            if let Some(prev) = guard.take() {
                prev.playing.store(false, Ordering::Relaxed);
                prev.stop_flag.store(true, Ordering::Relaxed);
            }
        }
        if let Ok(mut slots) = self.mixer.decks.lock() {
            if let Some(d) = slots.primary.take() {
                d.control.playing.store(false, Ordering::Relaxed);
                d.control.stop_flag.store(true, Ordering::Relaxed);
            }
            if let Some(d) = slots.fading_out.take() {
                d.control.playing.store(false, Ordering::Relaxed);
                d.control.stop_flag.store(true, Ordering::Relaxed);
            }
            if let Some(d) = slots.staged_gapless.take() {
                d.control.playing.store(false, Ordering::Relaxed);
                d.control.stop_flag.store(true, Ordering::Relaxed);
            }
        }
    }

    fn prepare_deck_control(
        &self,
        seq: u64,
        out_rate: u32,
        start_position_ms: u64,
        expected_duration_ms: u64,
        auto_play: bool,
    ) -> Arc<DeckControl> {
        let ctrl = Arc::new(DeckControl::new(seq, out_rate));
        ctrl.playing.store(auto_play, Ordering::Relaxed);
        ctrl.repeat_one
            .store(self.repeat_one.load(Ordering::Relaxed), Ordering::Relaxed);
        ctrl.duration_ms
            .store(expected_duration_ms, Ordering::Relaxed);
        ctrl.reset_timeline(start_position_ms);
        let speed = *self.speed.lock().unwrap_or_else(|e| e.into_inner());
        ctrl.speed_milli
            .store((speed * 1000.0).round() as u64, Ordering::Relaxed);
        ctrl
    }

    fn install_deck_slot(
        &self,
        slot: MixerDeckSlot,
        out_rate: u32,
        crossfade_ms_override: Option<u32>,
    ) {
        let mode = self
            .transition_mode
            .lock()
            .map(|g| *g)
            .unwrap_or(TransitionMode::Fade);

        let effective_xfade_ms = match crossfade_ms_override {
            Some(ms) if ms > 0 => ms.clamp(120, 12_000),
            _ => match mode {
                TransitionMode::Off => 0,
                TransitionMode::Fade => 320,
                TransitionMode::Gapless => 40,
                TransitionMode::Crossfade => self
                    .transition_fade_ms
                    .load(Ordering::Relaxed)
                    .clamp(500, 12_000),
            },
        };

        if let Ok(mut slots) = self.mixer.decks.lock() {
            // Drop any previously staged gapless deck
            if let Some(stale) = slots.staged_gapless.take() {
                stale.control.playing.store(false, Ordering::Relaxed);
                stale.control.stop_flag.store(true, Ordering::Relaxed);
            }

            let had_playing_primary = slots
                .primary
                .as_ref()
                .map(|p| p.control.playing.load(Ordering::Relaxed))
                .unwrap_or(false);

            if had_playing_primary && effective_xfade_ms >= 80 {
                // Stop any older fading-out deck, move current primary into fading_out with equal-power fade-out!
                if let Some(older) = slots.fading_out.take() {
                    older.control.playing.store(false, Ordering::Relaxed);
                    older.control.stop_flag.store(true, Ordering::Relaxed);
                }
                if let Some(mut prev_primary) = slots.primary.take() {
                    prev_primary.on_ended = None; // Suppress ended event from outgoing crossfade track
                    prev_primary.envelope = DeckEnvelope::fade_out(effective_xfade_ms, out_rate);
                    slots.fading_out = Some(prev_primary);
                }
                let mut incoming = slot;
                incoming.envelope = DeckEnvelope::fade_in(effective_xfade_ms, out_rate);
                slots.primary = Some(incoming);
            } else {
                if let Some(prev) = slots.primary.take() {
                    prev.control.playing.store(false, Ordering::Relaxed);
                    prev.control.stop_flag.store(true, Ordering::Relaxed);
                }
                if let Some(older) = slots.fading_out.take() {
                    older.control.playing.store(false, Ordering::Relaxed);
                    older.control.stop_flag.store(true, Ordering::Relaxed);
                }
                let mut incoming = slot;
                incoming.envelope = if mode == TransitionMode::Off {
                    DeckEnvelope::unity()
                } else {
                    DeckEnvelope::fade_in(160, out_rate)
                };
                slots.primary = Some(incoming);
            }
        }

        if let Ok(mut dsp) = self.mixer.dsp.lock() {
            dsp.reset_for_new_track();
            dsp.start_fade(1.0, 0);
        }
    }

    fn start_file_on_mixer(
        &self,
        file_path: PathBuf,
        audio_track_index: Option<i32>,
        seq: u64,
        start_position_ms: u64,
        expected_duration_ms: u64,
        auto_play: bool,
        crossfade_ms_override: Option<u32>,
    ) {
        let out_rate = match self.ensure_output_stream() {
            Ok(sr) => sr,
            Err(err) => {
                self.is_buffering.store(false, Ordering::Relaxed);
                self.emit_state(false, false, false, seq);
                let _ = self.app.emit(
                    "echo-player://error",
                    PlayerErrorEvent {
                        code: "AUDIO_OUTPUT_ERROR".to_string(),
                        message: err,
                        track_seq: seq,
                    },
                );
                return;
            }
        };

        let ctrl = self.prepare_deck_control(
            seq,
            out_rate,
            start_position_ms,
            expected_duration_ms,
            auto_play,
        );
        let (prod, cons) = create_deck_ringbuf();

        let app_end = self.app.clone();
        let app_err = self.app.clone();
        let app_spec = self.app.clone();

        let slot = MixerDeckSlot::new(
            cons,
            ctrl.clone(),
            DeckEnvelope::unity(),
            Some(Box::new(move || {
                let _ = app_end.emit(
                    "echo-player://state-change",
                    PlayerStateEvent {
                        is_playing: false,
                        is_buffering: false,
                        ended: true,
                        track_seq: seq,
                    },
                );
            })),
        );

        self.install_deck_slot(slot, out_rate, crossfade_ms_override);

        if let Ok(mut guard) = self.active_control.lock() {
            *guard = Some(ctrl.clone());
        }
        if let Ok(mut fguard) = self.active_file.lock() {
            *fguard = Some(file_path.clone());
        }
        if let Ok(mut tguard) = self.active_audio_track_index.lock() {
            *tguard = audio_track_index;
        }

        self.is_buffering.store(false, Ordering::Relaxed);
        self.emit_state(auto_play, false, false, seq);
        self.send_smtc(SmtcMsg::Playback {
            is_playing: auto_play,
            position_ms: start_position_ms,
        });

        thread::spawn(move || {
            let _ = decode_file_into_deck(
                &file_path,
                audio_track_index,
                start_position_ms,
                out_rate,
                prod,
                ctrl,
                move |spec| {
                    let _ = app_spec.emit("echo-player://audio-spec", spec);
                },
                move |msg| {
                    let _ = app_err.emit(
                        "echo-player://error",
                        PlayerErrorEvent {
                            code: "RUST_DECODE_ERROR".to_string(),
                            message: msg,
                            track_seq: seq,
                        },
                    );
                },
            );
        });
    }

    fn start_progressive_on_mixer(
        &self,
        source: Box<dyn MediaSource>,
        shared: Arc<ProgressiveStreamState>,
        audio_track_index: Option<i32>,
        seq: u64,
        start_position_ms: u64,
        expected_duration_ms: u64,
        auto_play: bool,
        crossfade_ms_override: Option<u32>,
    ) {
        let out_rate = match self.ensure_output_stream() {
            Ok(sr) => sr,
            Err(err) => {
                shared.cancel();
                self.is_buffering.store(false, Ordering::Relaxed);
                self.emit_state(false, false, false, seq);
                let _ = self.app.emit(
                    "echo-player://error",
                    PlayerErrorEvent {
                        code: "AUDIO_OUTPUT_ERROR".to_string(),
                        message: err,
                        track_seq: seq,
                    },
                );
                return;
            }
        };

        let ctrl = self.prepare_deck_control(
            seq,
            out_rate,
            start_position_ms,
            expected_duration_ms,
            auto_play,
        );
        let (prod, cons) = create_deck_ringbuf();

        let app_end = self.app.clone();
        let app_err = self.app.clone();
        let app_spec = self.app.clone();

        let slot = MixerDeckSlot::new(
            cons,
            ctrl.clone(),
            DeckEnvelope::unity(),
            Some(Box::new(move || {
                let _ = app_end.emit(
                    "echo-player://state-change",
                    PlayerStateEvent {
                        is_playing: false,
                        is_buffering: false,
                        ended: true,
                        track_seq: seq,
                    },
                );
            })),
        );

        self.install_deck_slot(slot, out_rate, crossfade_ms_override);

        if let Ok(mut guard) = self.active_control.lock() {
            *guard = Some(ctrl.clone());
        }
        if let Ok(mut sguard) = self.active_stream.lock() {
            *sguard = Some(Arc::clone(&shared));
        }
        if let Ok(mut fguard) = self.active_file.lock() {
            *fguard = None;
        }
        if let Ok(mut tguard) = self.active_audio_track_index.lock() {
            *tguard = audio_track_index;
        }

        self.is_buffering.store(false, Ordering::Relaxed);
        self.emit_state(auto_play, false, false, seq);
        self.send_smtc(SmtcMsg::Playback {
            is_playing: auto_play,
            position_ms: start_position_ms,
        });

        thread::spawn(move || {
            let _ = decode_source_into_deck(
                source,
                None,
                None,
                audio_track_index,
                start_position_ms,
                out_rate,
                prod,
                ctrl,
                move |spec| {
                    let _ = app_spec.emit("echo-player://audio-spec", spec);
                },
                move |msg| {
                    let _ = app_err.emit(
                        "echo-player://error",
                        PlayerErrorEvent {
                            code: "RUST_DECODE_ERROR".to_string(),
                            message: msg,
                            track_seq: seq,
                        },
                    );
                },
            );
        });
    }

    pub async fn load(
        &self,
        http: &HttpState,
        options: PlayerLoadOptions,
        is_crossfade: bool,
    ) -> Result<(), String> {
        let seq = options.track_seq;
        self.track_seq.store(seq, Ordering::Relaxed);
        self.auto_crossfade_armed_seq.store(0, Ordering::Release);

        let xfade_override = if is_crossfade {
            Some(
                options
                    .crossfade_ms
                    .unwrap_or_else(|| self.transition_fade_ms.load(Ordering::Relaxed))
                    .clamp(250, 12_000),
            )
        } else {
            options.crossfade_ms
        };

        // Keep old track playing while new track buffers when crossfading!
        if xfade_override.unwrap_or(0) == 0 {
            let mode = self
                .transition_mode
                .lock()
                .map(|g| *g)
                .unwrap_or(TransitionMode::Fade);
            if mode == TransitionMode::Off {
                self.stop_all_decks();
            }
        }

        self.is_buffering.store(true, Ordering::Relaxed);
        self.emit_state(false, true, false, seq);

        self.send_smtc(SmtcMsg::Metadata {
            title: options.metadata.title.clone(),
            artist: options.metadata.artist.clone(),
            album: options.metadata.album.clone(),
            cover_url: options.metadata.cover_url.clone(),
            duration_ms: options.metadata.duration_ms,
        });

        let raw_url = options.url.trim();
        let local_path_opt = if let Some(stripped) = raw_url.strip_prefix("file://") {
            let decoded = url::Url::parse(raw_url)
                .ok()
                .and_then(|u| u.to_file_path().ok())
                .unwrap_or_else(|| PathBuf::from(stripped.trim_start_matches('/')));
            Some(decoded)
        } else if Path::new(raw_url).exists() {
            Some(PathBuf::from(raw_url))
        } else {
            None
        };

        let expected_dur = options.metadata.duration_ms.unwrap_or(0);
        let auto_play = options.auto_play.unwrap_or(true);
        let start_pos = options.start_position_ms.unwrap_or(0);
        let track_idx = options.audio_track_index.filter(|&i| i >= 0);

        if let Some(local_path) = local_path_opt {
            if self.track_seq.load(Ordering::Relaxed) != seq {
                return Ok(());
            }
            self.start_file_on_mixer(
                local_path,
                track_idx,
                seq,
                start_pos,
                expected_dur,
                auto_play,
                xfade_override,
            );
            return Ok(());
        }

        let client = http.client_for_downloads();
        let prepared = self
            .cache
            .prepare_progressive_stream(
                &client,
                raw_url,
                options.headers.as_ref(),
                options.cache_key.as_deref(),
                options.metadata.duration_ms,
            )
            .await;

        if self.track_seq.load(Ordering::Relaxed) != seq {
            if let Ok(PreparedStreamMedia::Progressive { shared, source, .. }) = prepared {
                shared.cancel();
                drop(source);
            }
            return Ok(());
        }

        match prepared {
            Ok(PreparedStreamMedia::CachedFile(path)) => {
                self.start_file_on_mixer(
                    path,
                    track_idx,
                    seq,
                    start_pos,
                    expected_dur,
                    auto_play,
                    xfade_override,
                );
                Ok(())
            }
            Ok(PreparedStreamMedia::Progressive {
                source,
                shared,
                suspected_short_trial,
            }) => {
                if suspected_short_trial && !options.is_recovery.unwrap_or(false) {
                    let _ = self.app.emit(
                        "echo-player://playback-recovery",
                        PlaybackRecoveryEvent {
                            reason: "short_trial_stream".to_string(),
                            position_ms: start_pos,
                            error_code: "TRIAL_CLIP_DETECTED".to_string(),
                            message: "檢測到疑似試聽片段，嘗試自動切換完整音源".to_string(),
                            track_seq: seq,
                        },
                    );
                }
                self.start_progressive_on_mixer(
                    Box::new(source),
                    shared,
                    track_idx,
                    seq,
                    start_pos,
                    expected_dur,
                    auto_play,
                    xfade_override,
                );
                Ok(())
            }
            Err(err) => {
                self.is_buffering.store(false, Ordering::Relaxed);
                self.emit_state(false, false, false, seq);
                // Surface the HTTP status in the code so the frontend can
                // classify network (5xx/429) vs expired-link (401/403) vs
                // unplayable (404); the frontend owns retry/skip policy and
                // this layer never auto-advances on its own.
                let http_status = err
                    .split("HTTP ")
                    .nth(1)
                    .and_then(|rest| rest.get(..3))
                    .filter(|code| code.chars().all(|c| c.is_ascii_digit()))
                    .map(|code| code.to_string());
                let error_code = match http_status {
                    Some(code) => format!("STREAM_FETCH_HTTP_{code}"),
                    None => "STREAM_FETCH_ERROR".to_string(),
                };
                let _ = self.app.emit(
                    "echo-player://playback-recovery",
                    PlaybackRecoveryEvent {
                        reason: "stream_error".to_string(),
                        position_ms: start_pos,
                        error_code,
                        message: err.clone(),
                        track_seq: seq,
                    },
                );
                Err(err)
            }
        }
    }

    pub fn sync_upcoming_tracks(
        engine: Arc<Self>,
        http: reqwest::Client,
        tracks: Vec<UpcomingTrackPayload>,
    ) {
        if tracks.is_empty() {
            engine.clear_upcoming();
            return;
        }
        let expected_seq = engine.track_seq.load(Ordering::Relaxed);
        // Pre-warm the next 2 tracks in background into DiskAudioCache so next / crossfade / gapless has 0ms wait!
        tauri::async_runtime::spawn(async move {
            for (idx, item) in tracks.into_iter().take(2).enumerate() {
                if engine.track_seq.load(Ordering::Relaxed) != expected_seq {
                    return;
                }
                let raw_url = item.url.trim();
                let local_opt = if let Some(stripped) = raw_url.strip_prefix("file://") {
                    url::Url::parse(raw_url)
                        .ok()
                        .and_then(|u| u.to_file_path().ok())
                        .or_else(|| Some(PathBuf::from(stripped.trim_start_matches('/'))))
                } else if Path::new(raw_url).exists() {
                    Some(PathBuf::from(raw_url))
                } else {
                    None
                };

                let resolved_path = if let Some(p) = local_opt.filter(|p| p.exists()) {
                    Some(p)
                } else {
                    engine
                        .cache
                        .fetch_or_get(
                            &http,
                            raw_url,
                            item.headers.as_ref(),
                            item.cache_key.as_deref(),
                            item.metadata.duration_ms,
                        )
                        .await
                        .ok()
                        .map(|f| f.local_path)
                };

                if engine.track_seq.load(Ordering::Relaxed) != expected_seq {
                    return;
                }
                if idx == 0 {
                    if let Some(local_file) = resolved_path {
                        if let Ok(mut g) = engine.upcoming_ready.lock() {
                            *g = Some(PreparedUpcomingItem {
                                payload: item,
                                local_file,
                                staged_seq: None,
                            });
                        }
                    }
                }
            }
        });
    }

    pub fn clear_upcoming(&self) {
        if let Ok(mut g) = self.upcoming_ready.lock() {
            g.take();
        }
        if let Ok(mut slots) = self.mixer.decks.lock() {
            if let Some(stale) = slots.staged_gapless.take() {
                stale.control.playing.store(false, Ordering::Relaxed);
                stale.control.stop_flag.store(true, Ordering::Relaxed);
            }
        }
    }

    pub fn play(&self) {
        let seq = self.track_seq.load(Ordering::Relaxed);
        if let Ok(guard) = self.active_control.lock() {
            if let Some(ctrl) = guard.as_ref() {
                if let Ok(mut dsp) = self.mixer.dsp.lock() {
                    dsp.start_fade(0.0, 0);
                    dsp.start_fade(1.0, 120);
                }
                ctrl.playing.store(true, Ordering::Relaxed);
                let pos = ctrl.current_position_ms();
                self.emit_state(true, false, false, seq);
                self.send_smtc(SmtcMsg::Playback {
                    is_playing: true,
                    position_ms: pos,
                });
            }
        }
    }

    pub fn pause(&self) {
        let seq = self.track_seq.load(Ordering::Relaxed);
        if let Ok(guard) = self.active_control.lock() {
            if let Some(ctrl) = guard.as_ref() {
                ctrl.playing.store(false, Ordering::Relaxed);
                let pos = ctrl.current_position_ms();
                self.emit_state(false, false, false, seq);
                self.send_smtc(SmtcMsg::Playback {
                    is_playing: false,
                    position_ms: pos,
                });
            }
        }
    }

    pub async fn fade_out_and_pause(&self, duration_ms: u32) {
        let ms = duration_ms.clamp(50, 5000);
        if let Ok(mut dsp) = self.mixer.dsp.lock() {
            dsp.start_fade(0.0, ms);
        }
        tokio::time::sleep(Duration::from_millis(ms as u64)).await;
        self.pause();
        if let Ok(mut dsp) = self.mixer.dsp.lock() {
            dsp.start_fade(1.0, 0);
        }
    }

    pub fn stop(&self) {
        let seq = self.track_seq.load(Ordering::Relaxed);
        self.clear_upcoming();
        self.stop_all_decks();
        self.is_buffering.store(false, Ordering::Relaxed);
        self.emit_state(false, false, false, seq);
        self.send_smtc(SmtcMsg::Stopped);
    }

    pub fn seek(&self, position_ms: u64) {
        let seq = self.track_seq.load(Ordering::Relaxed);
        if let Ok(guard) = self.active_control.lock() {
            if let Some(ctrl) = guard.as_ref() {
                let clamped = ctrl.request_seek(position_ms);
                self.auto_crossfade_armed_seq.store(0, Ordering::Release);
                if let Ok(mut dsp) = self.mixer.dsp.lock() {
                    dsp.start_fade(0.0, 0);
                    dsp.start_fade(1.0, 35);
                }
                let is_playing = ctrl.playing.load(Ordering::Relaxed);
                let dur = ctrl.duration_ms.load(Ordering::Relaxed);
                let energy =
                    (self.mixer.rms_energy_milli.load(Ordering::Relaxed) as f32 / 1000.0)
                        .clamp(0.0, 1.0);
                let spectrum = self.mixer.snapshot_spectrum(is_playing);
                let sampled_at = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                let _ = self.app.emit(
                    "echo-player://time-update",
                    PlayerTimeEvent {
                        current_time_ms: clamped,
                        duration_ms: dur,
                        is_playing,
                        track_seq: seq,
                        sampled_at,
                        energy,
                        spectrum,
                    },
                );
                self.send_smtc(SmtcMsg::Playback {
                    is_playing,
                    position_ms: clamped,
                });
            }
        }
    }

    pub fn set_volume(&self, volume: f32) {
        let clamped = if volume.is_finite() {
            volume.clamp(0.0, 1.0)
        } else {
            1.0
        };
        if let Ok(mut v) = self.volume.lock() {
            *v = clamped;
        }
        // Lock-free atomic store — DSP reads and smoothly slews per-sample on the audio thread!
        self.mixer.dsp_atomics.set_volume(clamped);
    }

    pub fn set_speed(&self, speed: f32) {
        let clamped = speed.clamp(0.5, 2.0);
        if let Ok(mut s) = self.speed.lock() {
            *s = clamped;
        }
        if let Ok(guard) = self.active_control.lock() {
            if let Some(ctrl) = guard.as_ref() {
                ctrl.commit_speed_change((clamped * 1000.0).round() as u64);
            }
        }
    }

    pub fn set_repeat_one(&self, enabled: bool) {
        self.repeat_one.store(enabled, Ordering::Relaxed);
        if let Ok(guard) = self.active_control.lock() {
            if let Some(ctrl) = guard.as_ref() {
                ctrl.repeat_one.store(enabled, Ordering::Relaxed);
            }
        }
    }

    pub fn set_transition_config(&self, mode: &str, fade_ms: Option<u32>) {
        let parsed = TransitionMode::from_str(mode);
        if let Ok(mut m) = self.transition_mode.lock() {
            *m = parsed;
        }
        if let Some(ms) = fade_ms {
            self.transition_fade_ms
                .store(ms.clamp(200, 12_000), Ordering::Relaxed);
        }
    }

    pub fn set_loudness_config(
        &self,
        enabled: bool,
        target_lufs: f32,
        max_boost_db: f32,
        max_cut_db: f32,
    ) {
        if let Ok(mut dsp) = self.mixer.dsp.lock() {
            dsp.set_loudness_config(enabled, target_lufs, max_boost_db, max_cut_db);
            let _ = self
                .app
                .emit("echo-player://loudness-stats", dsp.loudness_stats());
        }
    }

    pub fn get_loudness_stats(&self) -> LoudnessStats {
        self.mixer.dsp_atomics.loudness_stats()
    }

    pub fn get_audio_spec(&self) -> AudioStreamSpec {
        self.active_control
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|c| c.get_spec()))
            .unwrap_or_else(|| AudioStreamSpec {
                output_sample_rate: self
                    .mixer
                    .output_sample_rate
                    .load(Ordering::Relaxed)
                    .max(8_000),
                track_seq: self.track_seq.load(Ordering::Relaxed),
                ..Default::default()
            })
    }

    pub fn set_eq_bands(&self, bands: &[f32]) {
        let mut arr = [0.0_f32; 10];
        for i in 0..10 {
            arr[i] = bands.get(i).copied().unwrap_or(0.0).clamp(-12.0, 12.0);
        }
        if let Ok(mut guard) = self.eq_bands.lock() {
            *guard = arr;
        }
        if let Ok(mut dsp) = self.mixer.dsp.lock() {
            dsp.set_eq_bands(&arr);
        }
    }

    pub fn set_eq_preset(&self, preset: &str) {
        self.set_eq_bands(&preset_bands(preset));
    }

    pub fn set_output_gain_db(&self, gain_db: f32) {
        let clean = if gain_db.is_finite() {
            gain_db.clamp(-6.0, 12.0)
        } else {
            0.0
        };
        if let Ok(mut g) = self.output_gain_db.lock() {
            *g = clean;
        }
        // Lock-free atomic store — DSP reads and smoothly slews per-sample on the audio thread!
        self.mixer.dsp_atomics.set_output_gain_db(clean);
    }

    pub async fn apply_spatial_effect(
        &self,
        http: &HttpState,
        id: String,
        name: String,
        url_or_path: String,
        wet_mix: f32,
    ) -> Result<SpatialApplyResult, String> {
        let trimmed = url_or_path.trim().to_string();
        if trimmed.is_empty() {
            return Err("空間音效脈衝源為空".to_string());
        }

        let impulse = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            let client = http.client_for_downloads();
            let resp = client
                .get(&trimmed)
                .timeout(Duration::from_secs(20))
                .send()
                .await
                .map_err(|e| format!("下載空間脈衝檔案失敗: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("空間脈衝下載返回 HTTP {}", resp.status()));
            }
            let bytes = resp
                .bytes()
                .await
                .map_err(|e| format!("讀取空間脈衝響應失敗: {e}"))?
                .to_vec();
            let ext = trimmed
                .split('?')
                .next()
                .and_then(|u| Path::new(u).extension())
                .and_then(|e| e.to_str())
                .map(|s| s.to_string());
            tauri::async_runtime::spawn_blocking(move || {
                decode_impulse_bytes(bytes, ext.as_deref())
            })
            .await
            .map_err(|e| format!("解碼空間脈衝異常: {e}"))??
        } else {
            let local_path = if let Some(stripped) = trimmed.strip_prefix("local:") {
                self.spatial_ir_dir.join(stripped)
            } else if let Some(stripped) = trimmed.strip_prefix("file://") {
                url::Url::parse(&trimmed)
                    .ok()
                    .and_then(|u| u.to_file_path().ok())
                    .unwrap_or_else(|| PathBuf::from(stripped.trim_start_matches('/')))
            } else {
                PathBuf::from(&trimmed)
            };
            tauri::async_runtime::spawn_blocking(move || decode_impulse_file(&local_path))
                .await
                .map_err(|e| format!("解碼本地空間脈衝異常: {e}"))??
        };

        let clean_wet = wet_mix.clamp(0.0, 1.0);
        if let Ok(mut dsp) = self.mixer.dsp.lock() {
            dsp.apply_spatial_impulse(id.clone(), name.clone(), impulse, clean_wet);
            let (aid, aname, wet) = dsp.spatial_info();
            return Ok(SpatialApplyResult {
                ok: true,
                active_id: aid,
                active_name: aname,
                wet_mix: wet,
            });
        }
        Err("空間卷積器鎖異常".to_string())
    }

    pub fn set_spatial_wet_mix(&self, wet_mix: f32) {
        if let Ok(mut dsp) = self.mixer.dsp.lock() {
            dsp.set_spatial_wet_mix(wet_mix);
        }
    }

    pub fn clear_spatial_effect(&self) {
        if let Ok(mut dsp) = self.mixer.dsp.lock() {
            dsp.clear_spatial();
        }
    }

    pub fn list_local_spatial_effects(&self) -> Vec<LocalSpatialEffectEntry> {
        list_local_spatial_irs(&self.spatial_ir_dir)
    }

    pub fn delete_local_spatial_effect(&self, id: &str) -> Result<bool, String> {
        delete_local_spatial_ir(id, &self.spatial_ir_dir)
    }

    pub fn update_metadata(&self, meta: PlayerTrackMetadata) {
        if let Some(tray) = self.app.tray_by_id("melune-tray") {
            let tip = if meta.artist.trim().is_empty() {
                format!("迷音 · MIYIN — {}", meta.title)
            } else {
                format!("迷音 · MIYIN — {} · {}", meta.title, meta.artist)
            };
            let _ = tray.set_tooltip(Some(tip));
        }
        self.send_smtc(SmtcMsg::Metadata {
            title: meta.title,
            artist: meta.artist,
            album: meta.album,
            cover_url: meta.cover_url,
            duration_ms: meta.duration_ms,
        });
    }

    pub fn list_devices(&self) -> Vec<DesktopAudioOutputDevice> {
        let selected = self.preferred_device.lock().ok().and_then(|g| g.clone());
        list_output_devices(selected.as_deref())
    }

    pub fn set_device(&self, device_id: String) -> bool {
        let clean = device_id.trim().to_string();
        if let Ok(mut pref) = self.preferred_device.lock() {
            *pref = if clean.is_empty() { None } else { Some(clean) };
        }
        let Ok(_sr) = self.rebuild_output_stream() else {
            return false;
        };
        // Running Symphonia & DSD decoders now adapt live to `DeckControl.output_sample_rate`
        // without tearing down cached files or progressive HTTP streams! Just refresh audio-spec.
        if let Ok(guard) = self.active_control.lock() {
            if let Some(ctrl) = guard.as_ref() {
                let _ = self.app.emit("echo-player://audio-spec", ctrl.get_spec());
            }
        }
        true
    }

    pub fn snapshot(&self) -> PlayerStateSnapshot {
        let (is_playing, pos, dur) = self
            .active_control
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .map(|c| {
                (
                    c.playing.load(Ordering::Relaxed),
                    c.current_position_ms(),
                    c.duration_ms.load(Ordering::Relaxed),
                )
            })
            .unwrap_or((false, 0, 0));

        PlayerStateSnapshot {
            is_playing,
            is_buffering: self.is_buffering.load(Ordering::Relaxed),
            current_time_ms: pos,
            duration_ms: dur,
            volume: *self.volume.lock().unwrap_or_else(|e| e.into_inner()),
            speed: *self.speed.lock().unwrap_or_else(|e| e.into_inner()),
            repeat_one: self.repeat_one.load(Ordering::Relaxed),
            track_seq: self.track_seq.load(Ordering::Relaxed),
        }
    }
}

#[tauri::command]
pub async fn echo_player_load(
    audio: State<'_, Arc<AudioEngineState>>,
    http: State<'_, HttpState>,
    options: PlayerLoadOptions,
) -> Result<(), String> {
    audio.load(&http, options, false).await
}

#[tauri::command]
pub async fn echo_player_crossfade_load(
    audio: State<'_, Arc<AudioEngineState>>,
    http: State<'_, HttpState>,
    options: PlayerLoadOptions,
) -> Result<(), String> {
    audio.load(&http, options, true).await
}

#[tauri::command]
pub fn echo_player_sync_upcoming(
    audio: State<'_, Arc<AudioEngineState>>,
    http: State<'_, HttpState>,
    tracks: Vec<UpcomingTrackPayload>,
) {
    AudioEngineState::sync_upcoming_tracks(Arc::clone(&audio), http.client_for_downloads(), tracks);
}

#[tauri::command]
pub fn echo_player_clear_next(audio: State<'_, Arc<AudioEngineState>>) {
    audio.clear_upcoming();
}

#[tauri::command]
pub fn echo_player_play(audio: State<'_, Arc<AudioEngineState>>) {
    audio.play();
}

#[tauri::command]
pub fn echo_player_pause(audio: State<'_, Arc<AudioEngineState>>) {
    audio.pause();
}

#[tauri::command]
pub async fn echo_player_fade_out_pause(
    audio: State<'_, Arc<AudioEngineState>>,
    duration_ms: Option<u32>,
) -> Result<(), String> {
    audio.fade_out_and_pause(duration_ms.unwrap_or(1200)).await;
    Ok(())
}

#[tauri::command]
pub fn echo_player_stop(audio: State<'_, Arc<AudioEngineState>>) {
    audio.stop();
}

#[tauri::command]
pub fn echo_player_seek(audio: State<'_, Arc<AudioEngineState>>, position_ms: u64) {
    audio.seek(position_ms);
}

#[tauri::command]
pub fn echo_player_set_volume(audio: State<'_, Arc<AudioEngineState>>, volume: f32) {
    audio.set_volume(volume);
}

#[tauri::command]
pub fn echo_player_set_speed(audio: State<'_, Arc<AudioEngineState>>, speed: f32) {
    audio.set_speed(speed);
}

#[tauri::command]
pub fn echo_player_set_repeat_one(audio: State<'_, Arc<AudioEngineState>>, enabled: bool) {
    audio.set_repeat_one(enabled);
}

#[tauri::command]
pub fn echo_player_set_transition_config(
    audio: State<'_, Arc<AudioEngineState>>,
    mode: String,
    fade_ms: Option<u32>,
) {
    audio.set_transition_config(&mode, fade_ms);
}

#[tauri::command]
pub fn echo_player_set_loudness_config(
    audio: State<'_, Arc<AudioEngineState>>,
    enabled: bool,
    target_lufs: Option<f32>,
    max_boost_db: Option<f32>,
    max_cut_db: Option<f32>,
) {
    audio.set_loudness_config(
        enabled,
        target_lufs.unwrap_or(-14.0),
        max_boost_db.unwrap_or(6.0),
        max_cut_db.unwrap_or(-12.0),
    );
}

#[tauri::command]
pub fn echo_player_get_loudness_stats(
    audio: State<'_, Arc<AudioEngineState>>,
) -> LoudnessStats {
    audio.get_loudness_stats()
}

#[tauri::command]
pub fn echo_player_get_audio_spec(
    audio: State<'_, Arc<AudioEngineState>>,
) -> AudioStreamSpec {
    audio.get_audio_spec()
}

#[tauri::command]
pub fn echo_player_set_eq_preset(audio: State<'_, Arc<AudioEngineState>>, preset: String) {
    audio.set_eq_preset(&preset);
}

#[tauri::command]
pub fn echo_player_set_eq_bands(audio: State<'_, Arc<AudioEngineState>>, bands: Vec<f32>) {
    audio.set_eq_bands(&bands);
}

#[tauri::command]
pub fn echo_player_set_output_gain(audio: State<'_, Arc<AudioEngineState>>, gain_db: f32) {
    audio.set_output_gain_db(gain_db);
}

#[tauri::command]
pub async fn echo_player_apply_spatial_effect(
    audio: State<'_, Arc<AudioEngineState>>,
    http: State<'_, HttpState>,
    id: String,
    name: String,
    url_or_path: String,
    wet_mix: Option<f32>,
) -> Result<SpatialApplyResult, String> {
    audio
        .apply_spatial_effect(&http, id, name, url_or_path, wet_mix.unwrap_or(0.65))
        .await
}

#[tauri::command]
pub fn echo_player_set_spatial_wet_mix(audio: State<'_, Arc<AudioEngineState>>, wet_mix: f32) {
    audio.set_spatial_wet_mix(wet_mix);
}

#[tauri::command]
pub fn echo_player_clear_spatial_effect(audio: State<'_, Arc<AudioEngineState>>) {
    audio.clear_spatial_effect();
}

#[tauri::command]
pub async fn echo_player_list_local_spatial_effects(
    audio: State<'_, Arc<AudioEngineState>>,
) -> Result<Vec<LocalSpatialEffectEntry>, String> {
    let eng = Arc::clone(&audio);
    tauri::async_runtime::spawn_blocking(move || eng.list_local_spatial_effects())
        .await
        .map_err(|e| format!("讀取本地空間脈衝列表失敗: {e}"))
}

#[tauri::command]
pub async fn echo_player_import_local_spatial_effect(
    app: AppHandle,
    audio: State<'_, Arc<AudioEngineState>>,
) -> Result<Option<LocalSpatialEffectEntry>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Impulse Response (.irs / .wav / .flac)", &["irs", "wav", "flac", "ogg"])
        .pick_file(move |picked| {
            let _ = tx.send(picked);
        });
    let picked = rx.await.map_err(|_| "檔案選擇框已關閉".to_string())?;
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let raw = file_path.to_string();
    let src = if let Some(stripped) = raw.strip_prefix("file://") {
        url::Url::parse(&raw)
            .ok()
            .and_then(|u| u.to_file_path().ok())
            .unwrap_or_else(|| PathBuf::from(stripped.trim_start_matches('/')))
    } else {
        PathBuf::from(raw)
    };
    let store_dir = audio.spatial_ir_dir.clone();
    let entry = tauri::async_runtime::spawn_blocking(move || import_local_spatial_ir(&src, &store_dir))
        .await
        .map_err(|e| format!("匯入空間脈衝異常: {e}"))??;
    Ok(Some(entry))
}

#[tauri::command]
pub async fn echo_player_delete_local_spatial_effect(
    audio: State<'_, Arc<AudioEngineState>>,
    id: String,
) -> Result<bool, String> {
    let eng = Arc::clone(&audio);
    tauri::async_runtime::spawn_blocking(move || eng.delete_local_spatial_effect(&id))
        .await
        .map_err(|e| format!("刪除空間脈衝異常: {e}"))?
}

#[tauri::command]
pub fn echo_player_update_metadata(
    audio: State<'_, Arc<AudioEngineState>>,
    metadata: PlayerTrackMetadata,
) {
    audio.update_metadata(metadata);
}

#[tauri::command]
pub fn echo_player_get_state(audio: State<'_, Arc<AudioEngineState>>) -> PlayerStateSnapshot {
    audio.snapshot()
}

#[tauri::command]
pub async fn echo_player_cache_stats(
    audio: State<'_, Arc<AudioEngineState>>,
) -> Result<AudioCacheStats, String> {
    let eng = Arc::clone(&audio);
    tauri::async_runtime::spawn_blocking(move || eng.cache.stats())
        .await
        .map_err(|e| format!("Cache stats failed: {e}"))
}

#[tauri::command]
pub async fn echo_player_set_cache_max_mb(
    audio: State<'_, Arc<AudioEngineState>>,
    max_mb: u64,
) -> Result<AudioCacheStats, String> {
    let eng = Arc::clone(&audio);
    tauri::async_runtime::spawn_blocking(move || eng.cache.set_max_mb(max_mb))
        .await
        .map_err(|e| format!("Set cache cap failed: {e}"))
}

#[tauri::command]
pub async fn echo_player_is_cached(
    audio: State<'_, Arc<AudioEngineState>>,
    cache_key: String,
) -> Result<CachedResult, String> {
    let eng = Arc::clone(&audio);
    let cached = tauri::async_runtime::spawn_blocking(move || eng.cache.is_cached(&cache_key))
        .await
        .map_err(|e| format!("Cache check failed: {e}"))?;
    Ok(CachedResult { cached })
}

#[tauri::command]
pub async fn echo_player_remove_cached(
    audio: State<'_, Arc<AudioEngineState>>,
    cache_key: String,
) -> Result<RemovedResult, String> {
    let eng = Arc::clone(&audio);
    let removed = tauri::async_runtime::spawn_blocking(move || eng.cache.remove(&cache_key))
        .await
        .map_err(|e| format!("Cache remove failed: {e}"))?;
    Ok(RemovedResult { removed })
}

#[tauri::command]
pub async fn echo_player_clear_cache(
    audio: State<'_, Arc<AudioEngineState>>,
) -> Result<ClearedResult, String> {
    let eng = Arc::clone(&audio);
    let cleared = tauri::async_runtime::spawn_blocking(move || eng.cache.clear())
        .await
        .map_err(|e| format!("Cache clear failed: {e}"))?;
    Ok(ClearedResult { cleared })
}

#[tauri::command]
pub async fn echo_player_list_devices(
    audio: State<'_, Arc<AudioEngineState>>,
) -> Result<Vec<DesktopAudioOutputDevice>, String> {
    let eng = Arc::clone(&audio);
    tauri::async_runtime::spawn_blocking(move || eng.list_devices())
        .await
        .map_err(|e| format!("List devices failed: {e}"))
}

#[tauri::command]
pub async fn echo_player_set_device(
    audio: State<'_, Arc<AudioEngineState>>,
    device_id: String,
) -> Result<OkResult, String> {
    let eng = Arc::clone(&audio);
    let ok = tauri::async_runtime::spawn_blocking(move || eng.set_device(device_id))
        .await
        .map_err(|e| format!("Set device failed: {e}"))?;
    Ok(OkResult { ok })
}
