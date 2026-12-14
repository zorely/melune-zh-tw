use std::time::Duration;

use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig};
use tauri::{AppHandle, Emitter};

use super::MediaCommandEvent;

pub struct SystemMediaControls {
    controls: Option<MediaControls>,
}

impl SystemMediaControls {
    pub fn new(app: AppHandle, hwnd: Option<*mut std::ffi::c_void>) -> Self {
        let config = PlatformConfig {
            dbus_name: "com.xhd2005.puretone",
            display_name: "迷音 MIYIN",
            hwnd,
        };

        let controls = match MediaControls::new(config) {
            Ok(mut ctrl) => {
                let app_handle = app.clone();
                let _ = ctrl.attach(move |ev: MediaControlEvent| {
                    let mapped = match ev {
                        MediaControlEvent::Play => Some(MediaCommandEvent {
                            command: "play".to_string(),
                            position_ms: None,
                        }),
                        MediaControlEvent::Pause => Some(MediaCommandEvent {
                            command: "pause".to_string(),
                            position_ms: None,
                        }),
                        MediaControlEvent::Toggle => Some(MediaCommandEvent {
                            command: "play".to_string(),
                            position_ms: None,
                        }),
                        MediaControlEvent::Next => Some(MediaCommandEvent {
                            command: "next".to_string(),
                            position_ms: None,
                        }),
                        MediaControlEvent::Previous => Some(MediaCommandEvent {
                            command: "previous".to_string(),
                            position_ms: None,
                        }),
                        MediaControlEvent::SetPosition(pos) => Some(MediaCommandEvent {
                            command: "seek".to_string(),
                            position_ms: Some(pos.0.as_millis() as u64),
                        }),
                        _ => None,
                    };
                    if let Some(cmd) = mapped {
                        let _ = app_handle.emit("echo-player://media-command", cmd);
                    }
                });
                Some(ctrl)
            }
            Err(_) => None,
        };

        Self { controls }
    }

    pub fn set_metadata(
        &mut self,
        title: &str,
        artist: &str,
        album: &str,
        cover_url: Option<&str>,
        duration_ms: Option<u64>,
    ) {
        let Some(ctrl) = self.controls.as_mut() else {
            return;
        };
        let _ = ctrl.set_metadata(MediaMetadata {
            title: Some(title),
            artist: Some(artist),
            album: Some(album),
            cover_url,
            duration: duration_ms.filter(|&d| d > 0).map(Duration::from_millis),
        });
    }

    pub fn set_playback(&mut self, is_playing: bool, position_ms: u64) {
        let Some(ctrl) = self.controls.as_mut() else {
            return;
        };
        let pos = Some(MediaPosition(Duration::from_millis(position_ms)));
        let pb = if is_playing {
            MediaPlayback::Playing { progress: pos }
        } else {
            MediaPlayback::Paused { progress: pos }
        };
        let _ = ctrl.set_playback(pb);
    }

    pub fn set_stopped(&mut self) {
        if let Some(ctrl) = self.controls.as_mut() {
            let _ = ctrl.set_playback(MediaPlayback::Stopped);
        }
    }
}
