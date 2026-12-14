mod audio;
mod connect;
mod http;
mod local_media;
mod storage;
mod updater;
mod web_auth;

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Size, State, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use audio::{AudioEngineState, MediaCommandEvent};
use connect::ConnectState;
use http::HttpState;
use local_media::{sanitize_file_name, DownloadState};
use storage::StorageState;
use updater::UpdaterState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppLaunchFlags {
    pub open_now_playing: bool,
    pub pending_deep_link: Option<String>,
    pub pending_open_plugin_id: Option<String>,
    pub version_name: String,
    pub version_code: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopWindowState {
    pub maximized: bool,
    pub fullscreen: bool,
    pub mini_mode: bool,
    pub platform: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopLyricsWindowState {
    pub visible: bool,
    pub locked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayMenuSyncPayload {
    pub title: String,
    pub artist: String,
    pub cover_url: String,
    pub is_playing: bool,
    pub is_favorite: bool,
    pub progress: f32,
    pub volume: f32,
    pub muted: bool,
    pub mini_mode: bool,
    pub lyrics_visible: bool,
    pub lyrics_locked: bool,
    pub dark: bool,
    pub accent_color: String,
}

impl Default for TrayMenuSyncPayload {
    fn default() -> Self {
        Self {
            title: String::new(),
            artist: String::new(),
            cover_url: String::new(),
            is_playing: false,
            is_favorite: false,
            progress: 0.0,
            volume: 0.85,
            muted: false,
            mini_mode: false,
            lyrics_visible: false,
            lyrics_locked: false,
            dark: true,
            accent_color: "#fa2d48".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayCommandEvent {
    pub action: String,
    pub value: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveImageResult {
    pub saved: bool,
    pub path: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedResult {
    pub opened: bool,
}

#[derive(Debug, Clone)]
struct SavedWindowGeometry {
    width: f64,
    height: f64,
    x: f64,
    y: f64,
    was_maximized: bool,
}

pub struct DesktopAppState {
    pub close_to_tray: AtomicBool,
    pub tray_hint_emitted: AtomicBool,
    pub mini_mode: AtomicBool,
    pub lyrics_locked: AtomicBool,
    pub audio_cache_dir: PathBuf,
    saved_geometry: Mutex<Option<SavedWindowGeometry>>,
    pub pending_deep_link: Mutex<Option<String>>,
    pub tray_state: Mutex<TrayMenuSyncPayload>,
    pub tray_last_opened_ms: AtomicU64,
}

impl DesktopAppState {
    pub fn new(audio_cache_dir: PathBuf) -> Self {
        Self {
            close_to_tray: AtomicBool::new(true),
            tray_hint_emitted: AtomicBool::new(false),
            mini_mode: AtomicBool::new(false),
            lyrics_locked: AtomicBool::new(false),
            audio_cache_dir,
            saved_geometry: Mutex::new(None),
            pending_deep_link: Mutex::new(None),
            tray_state: Mutex::new(TrayMenuSyncPayload::default()),
            tray_last_opened_ms: AtomicU64::new(0),
        }
    }
}

pub(crate) fn exit_app_cleanly(app: &AppHandle) {
    if let Some(audio) = app.try_state::<Arc<AudioEngineState>>() {
        audio.stop();
    }
    if let Some(tw) = app.get_webview_window("tray-menu") {
        let _ = tw.destroy();
    }
    if let Some(lw) = app.get_webview_window("desktop-lyrics") {
        let _ = lw.destroy();
    }
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.hide();
    }
    // 1.2s failsafe watchdog so the app can NEVER hang as a zombie process on Windows WebView2 shutdown
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(1200));
        std::process::exit(0);
    });
    app.exit(0);
}

fn emit_minimized_to_tray_hint_once(app: &AppHandle) {
    if let Some(ds) = app.try_state::<DesktopAppState>() {
        if !ds.tray_hint_emitted.swap(true, Ordering::AcqRel) {
            let _ = app.emit(
                "echo-sys://minimized-to-tray-hint",
                serde_json::json!({ "closeToTray": true }),
            );
        }
    }
}

fn current_platform_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

fn read_window_state(app: &AppHandle) -> DesktopWindowState {
    let mini_mode = app
        .try_state::<DesktopAppState>()
        .map(|ds| ds.mini_mode.load(Ordering::Relaxed))
        .unwrap_or(false);
    if let Some(win) = app.get_webview_window("main") {
        DesktopWindowState {
            maximized: win.is_maximized().unwrap_or(false),
            fullscreen: win.is_fullscreen().unwrap_or(false),
            mini_mode,
            platform: current_platform_name().to_string(),
        }
    } else {
        DesktopWindowState {
            maximized: false,
            fullscreen: false,
            mini_mode,
            platform: current_platform_name().to_string(),
        }
    }
}

fn read_desktop_lyrics_state(app: &AppHandle) -> DesktopLyricsWindowState {
    let visible = app
        .get_webview_window("desktop-lyrics")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let locked = app
        .try_state::<DesktopAppState>()
        .map(|ds| ds.lyrics_locked.load(Ordering::Relaxed))
        .unwrap_or(false);
    DesktopLyricsWindowState { visible, locked }
}

fn compute_default_lyrics_position(app: &AppHandle, overlay_width: f64, overlay_height: f64) -> (f64, f64) {
    let mut pos_x = 260.0_f64;
    let mut pos_y = 680.0_f64;
    if let Some(main_win) = app.get_webview_window("main") {
        if let Ok(Some(monitor)) = main_win.current_monitor() {
            let scale = monitor.scale_factor().max(1.0);
            let mon_w = monitor.size().width as f64 / scale;
            let mon_h = monitor.size().height as f64 / scale;
            let mon_x = monitor.position().x as f64 / scale;
            let mon_y = monitor.position().y as f64 / scale;
            pos_x = mon_x + ((mon_w - overlay_width) * 0.5).max(16.0);
            pos_y = mon_y + (mon_h - overlay_height - 76.0).max(40.0);
        }
    }
    (pos_x, pos_y)
}

fn ensure_or_toggle_desktop_lyrics(app: &AppHandle, visible: bool) -> DesktopLyricsWindowState {
    if !visible {
        if let Some(win) = app.get_webview_window("desktop-lyrics") {
            let _ = win.hide();
        }
        let st = read_desktop_lyrics_state(app);
        let _ = app.emit("echo-sys://desktop-lyrics-state", st.clone());
        return st;
    }

    if let Some(win) = app.get_webview_window("desktop-lyrics") {
        let _ = win.show();
        let st = read_desktop_lyrics_state(app);
        let _ = app.emit("echo-sys://desktop-lyrics-state", st.clone());
        return st;
    }

    let overlay_width = 760.0_f64;
    let overlay_height = 124.0_f64;
    let (pos_x, pos_y) = compute_default_lyrics_position(app, overlay_width, overlay_height);

    let builder = WebviewWindowBuilder::new(
        app,
        "desktop-lyrics",
        WebviewUrl::App("index.html?window=desktop-lyrics".into()),
    )
    .title("MELUNE Lyrics")
    .inner_size(overlay_width, overlay_height)
    .min_inner_size(420.0, 92.0)
    .position(pos_x, pos_y)
    .decorations(false)
    .transparent(true)
    .background_color(tauri::window::Color(0, 0, 0, 0))
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(true)
    .focused(false);

    #[cfg(target_os = "windows")]
    let builder = builder
        .additional_browser_args("--hide-scrollbars --disable-features=FluentOverlayScrollbar,FluentScrollbar,OverlayScrollbar");

    if let Ok(win) = builder.build() {
        let locked = app
            .try_state::<DesktopAppState>()
            .map(|ds| ds.lyrics_locked.load(Ordering::Relaxed))
            .unwrap_or(false);
        let _ = win.set_ignore_cursor_events(locked);
        let close_app = app.clone();
        win.on_window_event(move |ev| {
            if let WindowEvent::CloseRequested { api, .. } = ev {
                api.prevent_close();
                if let Some(w) = close_app.get_webview_window("desktop-lyrics") {
                    let _ = w.hide();
                }
                let st = read_desktop_lyrics_state(&close_app);
                let _ = close_app.emit("echo-sys://desktop-lyrics-state", st);
            }
        });
    }

    let st = read_desktop_lyrics_state(app);
    let _ = app.emit("echo-sys://desktop-lyrics-state", st.clone());
    st
}

fn reset_desktop_lyrics_position_internal(app: &AppHandle) -> DesktopLyricsWindowState {
    let overlay_width = 760.0_f64;
    let overlay_height = 124.0_f64;
    let (pos_x, pos_y) = compute_default_lyrics_position(app, overlay_width, overlay_height);
    if let Some(win) = app.get_webview_window("desktop-lyrics") {
        let _ = win.set_size(Size::Logical(LogicalSize::new(overlay_width, overlay_height)));
        let _ = win.set_position(LogicalPosition::new(pos_x, pos_y));
        let _ = win.show();
    }
    let st = read_desktop_lyrics_state(app);
    let _ = app.emit("echo-sys://desktop-lyrics-state", st.clone());
    st
}

fn set_desktop_lyrics_locked_internal(app: &AppHandle, locked: bool) -> DesktopLyricsWindowState {
    if let Some(ds) = app.try_state::<DesktopAppState>() {
        ds.lyrics_locked.store(locked, Ordering::Relaxed);
    }
    if let Some(win) = app.get_webview_window("desktop-lyrics") {
        let _ = win.set_ignore_cursor_events(locked);
    }
    let st = read_desktop_lyrics_state(app);
    let _ = app.emit("echo-sys://desktop-lyrics-state", st.clone());
    st
}

fn set_mini_mode_internal(app: &AppHandle, enabled: bool) -> DesktopWindowState {
    let Some(win) = app.get_webview_window("main") else {
        return read_window_state(app);
    };
    let Some(ds) = app.try_state::<DesktopAppState>() else {
        return read_window_state(app);
    };

    let currently_mini = ds.mini_mode.load(Ordering::Relaxed);
    if enabled == currently_mini {
        return read_window_state(app);
    }

    if enabled {
        let scale = win.scale_factor().unwrap_or(1.0).max(1.0);
        let was_maximized = win.is_maximized().unwrap_or(false);
        if was_maximized {
            let _ = win.unmaximize();
        }
        let size = win
            .inner_size()
            .map(|s| (s.width as f64 / scale, s.height as f64 / scale))
            .unwrap_or((1320.0, 840.0));
        let pos = win
            .outer_position()
            .map(|p| (p.x as f64 / scale, p.y as f64 / scale))
            .unwrap_or((120.0, 80.0));

        if let Ok(mut g) = ds.saved_geometry.lock() {
            *g = Some(SavedWindowGeometry {
                width: size.0.max(980.0),
                height: size.1.max(640.0),
                x: pos.0,
                y: pos.1,
                was_maximized,
            });
        }

        let _ = win.set_fullscreen(false);
        let _ = win.set_min_size(Some(Size::Logical(LogicalSize::new(308.0, 108.0))));
        let _ = win.set_size(Size::Logical(LogicalSize::new(364.0, 122.0)));
        let _ = win.set_always_on_top(true);
        ds.mini_mode.store(true, Ordering::Relaxed);
    } else {
        let _ = win.set_always_on_top(false);
        let _ = win.set_min_size(Some(Size::Logical(LogicalSize::new(980.0, 640.0))));
        let saved = ds.saved_geometry.lock().ok().and_then(|mut g| g.take());
        if let Some(geo) = saved {
            let _ = win.set_size(Size::Logical(LogicalSize::new(geo.width, geo.height)));
            let _ = win.set_position(LogicalPosition::new(geo.x, geo.y));
            if geo.was_maximized {
                let _ = win.maximize();
            }
        } else {
            let _ = win.set_size(Size::Logical(LogicalSize::new(1320.0, 840.0)));
            let _ = win.center();
        }
        ds.mini_mode.store(false, Ordering::Relaxed);
    }

    let st = read_window_state(app);
    let _ = app.emit("echo-sys://window-state", st.clone());
    st
}

#[tauri::command]
fn echo_sys_launch_flags(
    app: AppHandle,
    desktop: State<'_, DesktopAppState>,
) -> AppLaunchFlags {
    let deep = desktop
        .pending_deep_link
        .lock()
        .ok()
        .and_then(|mut g| g.take());
    AppLaunchFlags {
        open_now_playing: false,
        pending_deep_link: deep,
        pending_open_plugin_id: None,
        version_name: app.package_info().version.to_string(),
        version_code: 40,
    }
}

#[tauri::command]
async fn echo_sys_save_image(base64_image: String, file_name: Option<String>) -> SaveImageResult {
    tauri::async_runtime::spawn_blocking(move || {
        let payload = base64_image
            .split_once(",")
            .map(|(_, b)| b)
            .unwrap_or(&base64_image);
        let Ok(bytes) = BASE64.decode(payload.trim()) else {
            return SaveImageResult {
                saved: false,
                path: None,
            };
        };
        let dir = dirs::picture_dir()
            .or_else(dirs::download_dir)
            .unwrap_or_else(std::env::temp_dir)
            .join("MELUNE");
        if fs::create_dir_all(&dir).is_err() {
            return SaveImageResult {
                saved: false,
                path: None,
            };
        }
        let name = file_name
            .map(|f| sanitize_file_name(&f))
            .unwrap_or_else(|| format!("MELUNE_Poster_{}.png", rand::random::<u32>()));
        let final_name = if name.ends_with(".png") || name.ends_with(".jpg") || name.ends_with(".webp") {
            name
        } else {
            format!("{name}.png")
        };
        let dest = dir.join(final_name);
        if fs::write(&dest, &bytes).is_ok() {
            SaveImageResult {
                saved: true,
                path: Some(dest.to_string_lossy().to_string()),
            }
        } else {
            SaveImageResult {
                saved: false,
                path: None,
            }
        }
    })
    .await
    .unwrap_or(SaveImageResult {
        saved: false,
        path: None,
    })
}

#[tauri::command]
async fn echo_sys_save_text_file(
    app: AppHandle,
    default_name: String,
    content: String,
) -> Result<SaveImageResult, String> {
    let clean_raw = sanitize_file_name(default_name.trim());
    let clean_name = if clean_raw.is_empty() {
        "melune-backup.json".to_string()
    } else if clean_raw.ends_with(".json") {
        clean_raw
    } else {
        format!("{clean_raw}.json")
    };

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(&clean_name)
        .add_filter("JSON Backup", &["json"])
        .save_file(move |picked| {
            let _ = tx.send(picked);
        });

    let picked = rx.await.map_err(|_| "Save dialog closed".to_string())?;
    let Some(file_path) = picked else {
        return Ok(SaveImageResult {
            saved: false,
            path: None,
        });
    };

    let dest = PathBuf::from(normalize_local_fs_path(&file_path.to_string()));
    let dest_str = dest.to_string_lossy().to_string();
    tokio::task::spawn_blocking(move || {
        if let Some(parent) = dest.parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(&dest, content.as_bytes()).map_err(|e| format!("Write backup file failed: {e}"))
    })
    .await
    .map_err(|e| format!("Save task failed: {e}"))??;

    Ok(SaveImageResult {
        saved: true,
        path: Some(dest_str),
    })
}

#[tauri::command]
fn echo_sys_open_external(app: AppHandle, url: String) -> OpenedResult {
    let opened = app.opener().open_url(url, None::<&str>).is_ok();
    OpenedResult { opened }
}

#[cfg(target_os = "windows")]
fn apply_windows_rounded_corners(win: &tauri::WebviewWindow, rounded: bool) {
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWCP_DONOTROUND: u32 = 1;
    const DWMWCP_ROUND: u32 = 2;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const std::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    if let Ok(hwnd) = win.hwnd() {
        let pref: u32 = if rounded { DWMWCP_ROUND } else { DWMWCP_DONOTROUND };
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd.0 as isize,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&pref as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

/// Applies native Windows 11 rounded corners WITHOUT the default 1px DWM accent/gray ring,
/// eliminating outer borders/halos on frameless popup windows such as the tray menu.
#[cfg(target_os = "windows")]
fn apply_windows_borderless_popup(win: &tauri::WebviewWindow) {
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWCP_ROUND: u32 = 2;
    const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const std::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    if let Ok(hwnd) = win.hwnd() {
        let pref: u32 = DWMWCP_ROUND;
        let border_none: u32 = DWMWA_COLOR_NONE;
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd.0 as isize,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&pref as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd.0 as isize,
                DWMWA_BORDER_COLOR,
                (&border_none as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

fn normalize_local_fs_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(stripped) = trimmed.strip_prefix("file:///") {
        // Windows file:///C:/... -> C:\...
        if stripped.len() >= 2 && stripped.as_bytes()[1] == b':' {
            return stripped.replace('/', "\\");
        }
        return format!("/{stripped}");
    }
    if let Some(stripped) = trimmed.strip_prefix("file://") {
        if stripped.len() >= 2 && stripped.as_bytes()[1] == b':' {
            return stripped.replace('/', "\\");
        }
        return stripped.to_string();
    }
    trimmed.to_string()
}

#[tauri::command]
fn echo_sys_open_folder(path: Option<String>) -> OpenedResult {
    let clean = normalize_local_fs_path(&path.unwrap_or_default());
    let target = if clean.is_empty() {
        let dir = dirs::audio_dir()
            .or_else(dirs::download_dir)
            .unwrap_or_else(std::env::temp_dir)
            .join("MELUNE");
        let _ = fs::create_dir_all(&dir);
        dir
    } else {
        PathBuf::from(clean)
    };

    #[cfg(target_os = "windows")]
    let opened = {
        let mut cmd = std::process::Command::new("explorer.exe");
        if target.is_file() {
            cmd.arg(format!("/select,{}", target.to_string_lossy()));
        } else {
            let dir = if target.exists() {
                target
            } else {
                target
                    .parent()
                    .map(|p| p.to_path_buf())
                    .unwrap_or(target)
            };
            cmd.arg(dir);
        }
        cmd.spawn().is_ok()
    };

    #[cfg(target_os = "macos")]
    let opened = {
        let mut cmd = std::process::Command::new("open");
        if target.is_file() {
            cmd.arg("-R").arg(&target);
        } else {
            cmd.arg(&target);
        }
        cmd.spawn().is_ok()
    };

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let opened = std::process::Command::new("xdg-open")
        .arg(if target.is_file() {
            target.parent().unwrap_or(&target)
        } else {
            &target
        })
        .spawn()
        .is_ok();

    OpenedResult { opened }
}

#[tauri::command]
fn echo_sys_reveal_in_folder(path: String) -> OpenedResult {
    let clean = normalize_local_fs_path(&path);
    if clean.is_empty() {
        return echo_sys_open_folder(None);
    }
    echo_sys_open_folder(Some(clean))
}

#[tauri::command]
async fn echo_sys_open_audio_cache_dir(desktop: State<'_, DesktopAppState>) -> Result<OpenedResult, String> {
    let dir = desktop.audio_cache_dir.clone();
    let _ = fs::create_dir_all(&dir);
    let path_str = dir.to_string_lossy().to_string();
    Ok(echo_sys_open_folder(Some(path_str)))
}

#[tauri::command]
fn echo_sys_window_state(app: AppHandle) -> DesktopWindowState {
    read_window_state(&app)
}

#[tauri::command]
async fn echo_sys_window_action(
    app: AppHandle,
    desktop: State<'_, DesktopAppState>,
    action: String,
) -> Result<DesktopWindowState, String> {
    if let Some(win) = app.get_webview_window("main") {
        match action.as_str() {
            "minimize" => {
                let _ = win.minimize();
            }
            "toggleMaximize" => {
                if desktop.mini_mode.load(Ordering::Relaxed) {
                    return Ok(set_mini_mode_internal(&app, false));
                }
                if win.is_maximized().unwrap_or(false) {
                    let _ = win.unmaximize();
                } else {
                    let _ = win.maximize();
                }
            }
            "toggleFullscreen" => {
                if desktop.mini_mode.load(Ordering::Relaxed) {
                    let _ = set_mini_mode_internal(&app, false);
                }
                let next = !win.is_fullscreen().unwrap_or(false);
                let _ = win.set_fullscreen(next);
            }
            "hideToTray" => {
                let _ = win.hide();
                emit_minimized_to_tray_hint_once(&app);
            }
            "close" => {
                if desktop.close_to_tray.load(Ordering::Relaxed) {
                    let _ = win.hide();
                    emit_minimized_to_tray_hint_once(&app);
                } else {
                    exit_app_cleanly(&app);
                }
            }
            _ => {}
        }
    }
    let st = read_window_state(&app);
    let _ = app.emit("echo-sys://window-state", st.clone());
    Ok(st)
}

#[tauri::command]
async fn echo_sys_set_mini_mode(app: AppHandle, enabled: bool) -> Result<DesktopWindowState, String> {
    Ok(set_mini_mode_internal(&app, enabled))
}

#[tauri::command]
async fn echo_sys_set_mini_size(app: AppHandle, height: f64) -> Result<(), String> {
    if let Some(ds) = app.try_state::<DesktopAppState>() {
        if !ds.mini_mode.load(Ordering::Relaxed) {
            return Ok(());
        }
    }
    if let Some(win) = app.get_webview_window("main") {
        let clamped_h = height.clamp(112.0, 440.0);
        let _ = win.set_size(Size::Logical(LogicalSize::new(364.0, clamped_h)));
    }
    Ok(())
}

#[tauri::command]
async fn echo_sys_set_mini_always_on_top(app: AppHandle, enabled: bool) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_always_on_top(enabled);
    }
    Ok(enabled)
}

/// Async command prevents Windows WebView2 main-thread deadlock when building secondary windows.
#[tauri::command]
async fn echo_sys_desktop_lyrics_toggle(
    app: AppHandle,
    visible: bool,
) -> Result<DesktopLyricsWindowState, String> {
    Ok(ensure_or_toggle_desktop_lyrics(&app, visible))
}

#[tauri::command]
async fn echo_sys_desktop_lyrics_set_locked(
    app: AppHandle,
    locked: bool,
) -> Result<DesktopLyricsWindowState, String> {
    Ok(set_desktop_lyrics_locked_internal(&app, locked))
}

#[tauri::command]
async fn echo_sys_desktop_lyrics_reset_pos(
    app: AppHandle,
) -> Result<DesktopLyricsWindowState, String> {
    Ok(reset_desktop_lyrics_position_internal(&app))
}

#[tauri::command]
fn echo_sys_desktop_lyrics_state(app: AppHandle) -> DesktopLyricsWindowState {
    read_desktop_lyrics_state(&app)
}

#[tauri::command]
async fn echo_sys_desktop_lyrics_sync(app: AppHandle, payload: serde_json::Value) {
    if let Some(win) = app.get_webview_window("desktop-lyrics") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.emit("echo-desktop-lyrics://sync", payload);
        }
    }
}

#[tauri::command]
fn echo_sys_set_theme(app: AppHandle, dark: bool) {
    #[cfg(target_os = "windows")]
    if let Some(win) = app.get_webview_window("main") {
        let _ = window_vibrancy::apply_mica(&win, Some(dark));
        let maximized = win.is_maximized().unwrap_or(false);
        apply_windows_rounded_corners(&win, !maximized);
    }
    #[cfg(target_os = "macos")]
    if let Some(win) = app.get_webview_window("main") {
        let _ = dark;
        let _ = window_vibrancy::apply_vibrancy(
            &win,
            window_vibrancy::NSVisualEffectMaterial::HudWindow,
            None,
            Some(16.0),
        );
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (&app, dark);
    }
}

const TRAY_MENU_LOGICAL_W: f64 = 288.0;
const TRAY_MENU_LOGICAL_H: f64 = 384.0;

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Computes DPI-normalized clamped logical `(x, y)` for the custom Liquid Glass tray popup:
/// prefers directly above the taskbar icon, falls back below for top taskbars, and clamps
/// strictly inside the monitor's visible bounds with an 8px margin.
pub fn compute_tray_menu_position(
    click_x: f64,
    click_y: f64,
    mon_x: f64,
    mon_y: f64,
    mon_w: f64,
    mon_h: f64,
    menu_w: f64,
    menu_h: f64,
) -> (f64, f64) {
    let min_x = mon_x + 8.0;
    let max_x = (mon_x + mon_w - menu_w - 8.0).max(min_x);
    let x = (click_x - menu_w * 0.5).clamp(min_x, max_x);

    let min_y = mon_y + 8.0;
    let max_y = (mon_y + mon_h - menu_h - 8.0).max(min_y);
    let above_y = click_y - menu_h - 6.0;
    let y = if above_y >= min_y {
        above_y.min(max_y)
    } else {
        (click_y + 10.0).clamp(min_y, max_y)
    };
    (x, y)
}

fn hide_tray_menu_internal(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("tray-menu") {
        let _ = win.hide();
    }
}

fn ensure_tray_menu_window(app: &AppHandle, show_at: Option<(f64, f64)>) {
    if let Some(win) = app.get_webview_window("tray-menu") {
        if let Some((x, y)) = show_at {
            if let Some(ds) = app.try_state::<DesktopAppState>() {
                ds.tray_last_opened_ms.store(now_unix_ms(), Ordering::Release);
            }
            let _ = win.set_size(Size::Logical(LogicalSize::new(
                TRAY_MENU_LOGICAL_W,
                TRAY_MENU_LOGICAL_H,
            )));
            let _ = win.set_position(LogicalPosition::new(x, y));
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
            if let Some(ds) = app.try_state::<DesktopAppState>() {
                if let Ok(state) = ds.tray_state.lock() {
                    let _ = app.emit("echo-sys://tray-menu-state", state.clone());
                }
            }
        }
        return;
    }

    let (pos_x, pos_y) = show_at.unwrap_or((-2000.0, -2000.0));
    let visible = show_at.is_some();
    if visible {
        if let Some(ds) = app.try_state::<DesktopAppState>() {
            ds.tray_last_opened_ms.store(now_unix_ms(), Ordering::Release);
        }
    }

    let initial_dark = app
        .try_state::<DesktopAppState>()
        .and_then(|ds| ds.tray_state.lock().ok().map(|s| s.dark))
        .unwrap_or(true);
    let initial_bg = if initial_dark {
        tauri::window::Color(24, 27, 36, 255)
    } else {
        tauri::window::Color(248, 249, 252, 255)
    };

    let builder = WebviewWindowBuilder::new(
        app,
        "tray-menu",
        WebviewUrl::App("index.html?window=tray-menu".into()),
    )
    .title("MELUNE Tray")
    .inner_size(TRAY_MENU_LOGICAL_W, TRAY_MENU_LOGICAL_H)
    .position(pos_x, pos_y)
    .decorations(false)
    .transparent(false)
    .background_color(initial_bg)
    .shadow(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .visible(visible)
    .focused(visible);

    #[cfg(target_os = "windows")]
    let builder = builder
        .additional_browser_args("--hide-scrollbars --disable-features=FluentOverlayScrollbar,FluentScrollbar,OverlayScrollbar");

    if let Ok(win) = builder.build() {
        #[cfg(target_os = "windows")]
        apply_windows_borderless_popup(&win);
        let app_ev = app.clone();
        win.on_window_event(move |ev| match ev {
            WindowEvent::Focused(false) => {
                // Brief 200ms guard against Windows taskbar right-click release focus jitter
                let recently_opened = app_ev
                    .try_state::<DesktopAppState>()
                    .map(|ds| {
                        now_unix_ms().saturating_sub(ds.tray_last_opened_ms.load(Ordering::Acquire))
                            < 200
                    })
                    .unwrap_or(false);
                if !recently_opened {
                    hide_tray_menu_internal(&app_ev);
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                hide_tray_menu_internal(&app_ev);
            }
            _ => {}
        });
    }
}

fn toggle_tray_menu_at(app: &AppHandle, click_pos: tauri::PhysicalPosition<f64>) {
    if let Some(win) = app.get_webview_window("tray-menu") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
            return;
        }
    }

    // Resolve the monitor containing the tray click (multi-monitor & mixed-DPI safe!)
    let chosen_monitor = app
        .available_monitors()
        .ok()
        .and_then(|mons| {
            mons.into_iter().find(|m| {
                let p = m.position();
                let s = m.size();
                let x = click_pos.x;
                let y = click_pos.y;
                x >= p.x as f64
                    && x <= (p.x as f64 + s.width as f64)
                    && y >= p.y as f64
                    && y <= (p.y as f64 + s.height as f64)
            })
        })
        .or_else(|| app.primary_monitor().ok().flatten());

    let (x, y) = if let Some(mon) = chosen_monitor {
        let scale = mon.scale_factor().max(1.0);
        let mon_x = mon.position().x as f64 / scale;
        let mon_y = mon.position().y as f64 / scale;
        let mon_w = mon.size().width as f64 / scale;
        let mon_h = mon.size().height as f64 / scale;
        compute_tray_menu_position(
            click_pos.x / scale,
            click_pos.y / scale,
            mon_x,
            mon_y,
            mon_w,
            mon_h,
            TRAY_MENU_LOGICAL_W,
            TRAY_MENU_LOGICAL_H,
        )
    } else {
        (
            (click_pos.x - TRAY_MENU_LOGICAL_W * 0.5).max(8.0),
            (click_pos.y - TRAY_MENU_LOGICAL_H - 8.0).max(8.0),
        )
    };

    ensure_tray_menu_window(app, Some((x, y)));
}

#[tauri::command]
fn echo_sys_sync_tray_state(
    app: AppHandle,
    desktop: State<'_, DesktopAppState>,
    payload: TrayMenuSyncPayload,
) {
    let dark = payload.dark;
    if let Ok(mut g) = desktop.tray_state.lock() {
        *g = payload.clone();
    }
    if let Some(win) = app.get_webview_window("tray-menu") {
        let bg = if dark {
            tauri::window::Color(24, 27, 36, 255)
        } else {
            tauri::window::Color(248, 249, 252, 255)
        };
        let _ = win.set_background_color(Some(bg));
    }
    let _ = app.emit("echo-sys://tray-menu-state", payload);
}

#[tauri::command]
fn echo_sys_get_tray_state(desktop: State<'_, DesktopAppState>) -> TrayMenuSyncPayload {
    desktop
        .tray_state
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

#[tauri::command]
fn echo_sys_hide_tray_menu(app: AppHandle) {
    hide_tray_menu_internal(&app);
}

#[tauri::command]
fn echo_sys_tray_action(app: AppHandle, action: String, value: Option<f64>) {
    match action.as_str() {
        "show_main" => {
            hide_tray_menu_internal(&app);
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }
        "toggle_mini" => {
            hide_tray_menu_internal(&app);
            let next = app
                .try_state::<DesktopAppState>()
                .map(|ds| !ds.mini_mode.load(Ordering::Relaxed))
                .unwrap_or(true);
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
            }
            let _ = set_mini_mode_internal(&app, next);
        }
        "toggle_play" => {
            let playing = app
                .try_state::<Arc<AudioEngineState>>()
                .map(|a| a.is_playing())
                .unwrap_or(false);
            let _ = app.emit(
                "echo-player://media-command",
                MediaCommandEvent {
                    command: if playing { "pause" } else { "play" }.to_string(),
                    position_ms: None,
                },
            );
        }
        "previous" => {
            let _ = app.emit(
                "echo-player://media-command",
                MediaCommandEvent {
                    command: "previous".to_string(),
                    position_ms: None,
                },
            );
        }
        "next" => {
            let _ = app.emit(
                "echo-player://media-command",
                MediaCommandEvent {
                    command: "next".to_string(),
                    position_ms: None,
                },
            );
        }
        "toggle_favorite" | "toggle_mute" => {
            let _ = app.emit("echo-sys://tray-command", TrayCommandEvent { action, value });
        }
        "volume" => {
            if let Some(v) = value {
                let clean = (v as f32).clamp(0.0, 1.0);
                if let Some(audio) = app.try_state::<Arc<AudioEngineState>>() {
                    audio.set_volume(clean);
                }
                let _ = app.emit(
                    "echo-sys://tray-command",
                    TrayCommandEvent {
                        action: "volume".to_string(),
                        value: Some(clean as f64),
                    },
                );
            }
        }
        "toggle_lyrics" => {
            hide_tray_menu_internal(&app);
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                let cur = read_desktop_lyrics_state(&app_clone).visible;
                let _ = ensure_or_toggle_desktop_lyrics(&app_clone, !cur);
            });
        }
        "toggle_lyrics_lock" => {
            hide_tray_menu_internal(&app);
            let locked = app
                .try_state::<DesktopAppState>()
                .map(|ds| ds.lyrics_locked.load(Ordering::Relaxed))
                .unwrap_or(false);
            let _ = set_desktop_lyrics_locked_internal(&app, !locked);
        }
        "open_settings" => {
            hide_tray_menu_internal(&app);
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
            let _ = app.emit(
                "echo-sys://tray-command",
                TrayCommandEvent {
                    action: "open_settings".to_string(),
                    value: None,
                },
            );
        }
        "quit" => {
            hide_tray_menu_internal(&app);
            exit_app_cleanly(&app);
        }
        _ => {}
    }
}

#[tauri::command]
fn echo_sys_set_close_to_tray(desktop: State<'_, DesktopAppState>, enabled: bool) {
    desktop.close_to_tray.store(enabled, Ordering::Relaxed);
}

#[tauri::command]
async fn echo_sys_exit_app(app: AppHandle) {
    exit_app_cleanly(&app);
}

fn setup_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // Custom Apple Liquid Glass Tray Console Popup (replaces ugly Win32 dark TrackPopupMenu):
    // Left-click restores/focuses the main window; Right-click opens our floating glass console!
    let mut builder = TrayIconBuilder::with_id("melune-tray")
        .tooltip("弥音 · MELUNE")
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } => {
                let app = tray.app_handle();
                hide_tray_menu_internal(app);
                if let Some(win) = app.get_webview_window("main") {
                    if win.is_visible().unwrap_or(false) {
                        let _ = win.set_focus();
                    } else {
                        let _ = win.show();
                        let _ = win.unminimize();
                        let _ = win.set_focus();
                    }
                }
            }
            TrayIconEvent::Click {
                button: MouseButton::Right,
                button_state: MouseButtonState::Up,
                position,
                ..
            } => {
                let app = tray.app_handle().clone();
                toggle_tray_menu_at(&app, position);
            }
            _ => {}
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    {
        // Enforce zero native Windows 11 Fluent/Overlay scrollbar tracks across all WebView2 panels
        // before Tauri creates the CoreWebView2Environment.
        const REQUIRED_ARGS: &str =
            "--hide-scrollbars --disable-features=FluentOverlayScrollbar,FluentScrollbar,OverlayScrollbar";
        let current = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
        if !current.contains("--hide-scrollbars") {
            let next = if current.trim().is_empty() {
                REQUIRED_ARGS.to_string()
            } else {
                format!("{current} {REQUIRED_ARGS}")
            };
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", next);
        }
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
            for arg in args {
                if arg.starts_with("melune://") {
                    let _ = app.emit(
                        "echo-sys://deep-link",
                        serde_json::json!({ "url": arg }),
                    );
                }
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();

            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("melune_data"));
            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("melune_cache"));

            let http_state = HttpState::new()?;
            let storage_state = Arc::new(StorageState::open(&data_dir)?);
            let download_state = DownloadState::new();
            let desktop_state = DesktopAppState::new(cache_dir.join("audio_cache"));

            #[cfg(target_os = "windows")]
            let hwnd_raw = app
                .get_webview_window("main")
                .and_then(|w| w.hwnd().ok())
                .map(|h| h.0 as usize);
            #[cfg(not(target_os = "windows"))]
            let hwnd_raw: Option<usize> = None;

            let audio_state = Arc::new(AudioEngineState::new(
                handle.clone(),
                &cache_dir,
                &data_dir,
                hwnd_raw,
            )?);
            AudioEngineState::spawn_time_ticker(audio_state.clone());
            let updater_state = UpdaterState::new();
            let connect_state = ConnectState::new(handle.clone());

            app.manage(http_state);
            app.manage(storage_state);
            app.manage(download_state);
            app.manage(desktop_state);
            app.manage(audio_state);
            app.manage(updater_state);
            app.manage(connect_state);

            // Explicitly bind crisp 256px rounded-rectangle squircle icon at runtime so Windows Taskbar & Alt-Tab
            // never fall back to stale shell IconCache entries.
            if let Some(win) = app.get_webview_window("main") {
                let icon = tauri::include_image!("icons/128x128@2x.png");
                let _ = win.set_icon(icon);
            }

            // Apply native Windows 11 DWM rounded corners & subtle OS vibrancy (fails gracefully on Win10)
            #[cfg(target_os = "windows")]
            if let Some(win) = app.get_webview_window("main") {
                let _ = window_vibrancy::apply_mica(&win, None);
                apply_windows_rounded_corners(&win, true);
            }
            #[cfg(target_os = "macos")]
            if let Some(win) = app.get_webview_window("main") {
                let _ = window_vibrancy::apply_vibrancy(
                    &win,
                    window_vibrancy::NSVisualEffectMaterial::HudWindow,
                    None,
                    Some(16.0),
                );
            }

            let _ = setup_tray(&handle);

            // Pre-warm hidden Liquid Glass tray console window shortly after startup so
            // even the very first right-click on the tray icon opens instantaneously (<15ms).
            let prewarm_handle = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1400));
                let h = prewarm_handle.clone();
                let _ = prewarm_handle.run_on_main_thread(move || {
                    ensure_tray_menu_window(&h, None);
                });
            });

            // Wire melune:// deep-link events
            let dl_handle = handle.clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    let s = url.to_string();
                    if let Some(ds) = dl_handle.try_state::<DesktopAppState>() {
                        if let Ok(mut pending) = ds.pending_deep_link.lock() {
                            *pending = Some(s.clone());
                        }
                    }
                    let _ = dl_handle.emit(
                        "echo-sys://deep-link",
                        serde_json::json!({ "url": s }),
                    );
                }
            });

            // Intercept window close to minimize to tray when enabled
            if let Some(win) = app.get_webview_window("main") {
                let win_handle = handle.clone();
                let win_ref = win.clone();
                win.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        if let Some(ds) = win_handle.try_state::<DesktopAppState>() {
                            if ds.close_to_tray.load(Ordering::Relaxed) {
                                api.prevent_close();
                                let _ = win_ref.hide();
                                emit_minimized_to_tray_hint_once(&win_handle);
                            } else {
                                api.prevent_close();
                                exit_app_cleanly(&win_handle);
                            }
                        }
                    }
                    WindowEvent::Resized(_) => {
                        #[cfg(target_os = "windows")]
                        {
                            let maximized = win_ref.is_maximized().unwrap_or(false);
                            apply_windows_rounded_corners(&win_ref, !maximized);
                        }
                        let _ = win_handle
                            .emit("echo-sys://window-state", read_window_state(&win_handle));
                    }
                    _ => {}
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Zero-CORS HTTP & Headerless Cover Proxy
            http::echo_http_request,
            http::echo_http_cancel,
            http::echo_sys_proxy_image,
            http::echo_connect_lan_http_request,
            // Official Allowlisted In-App WebView Auth Bridge
            web_auth::echo_web_auth_open,
            // Encrypted SQLite KV & Snapshot Cache
            storage::echo_sys_kv_get,
            storage::echo_sys_kv_set,
            storage::echo_sys_kv_delete,
            storage::echo_sys_kv_keys,
            storage::echo_sys_snapshot_stats,
            storage::echo_sys_snapshot_clear,
            // Local Media Scanner & Streaming Tag Downloader
            local_media::echo_sys_pick_audio_folder,
            local_media::echo_sys_pick_audio_files,
            local_media::echo_sys_probe_local_audio_paths,
            local_media::echo_sys_import_dropped_audio,
            local_media::echo_sys_scan_local_audio,
            local_media::echo_sys_read_cover_data_url,
            local_media::echo_sys_read_local_lyrics,
            local_media::echo_sys_download_audio,
            local_media::echo_sys_cancel_download,
            local_media::echo_sys_probe_upload_file,
            local_media::echo_sys_read_file_slice_base64,
            local_media::echo_sys_scan_folder_upload_paths,
            // Pure-Rust Native Audio Engine v3 (Persistent Dual-Deck Crossfade/Gapless, Lookahead, LUFS & Partitioned FFT Spatial DSP)
            audio::echo_player_load,
            audio::echo_player_crossfade_load,
            audio::echo_player_sync_upcoming,
            audio::echo_player_clear_next,
            audio::echo_player_play,
            audio::echo_player_pause,
            audio::echo_player_fade_out_pause,
            audio::echo_player_stop,
            audio::echo_player_seek,
            audio::echo_player_set_volume,
            audio::echo_player_set_speed,
            audio::echo_player_set_repeat_one,
            audio::echo_player_set_transition_config,
            audio::echo_player_set_loudness_config,
            audio::echo_player_get_loudness_stats,
            audio::echo_player_get_audio_spec,
            audio::echo_player_set_eq_preset,
            audio::echo_player_set_eq_bands,
            audio::echo_player_set_output_gain,
            audio::echo_player_apply_spatial_effect,
            audio::echo_player_set_spatial_wet_mix,
            audio::echo_player_clear_spatial_effect,
            audio::echo_player_list_local_spatial_effects,
            audio::echo_player_import_local_spatial_effect,
            audio::echo_player_delete_local_spatial_effect,
            audio::echo_player_update_metadata,
            audio::echo_player_get_state,
            audio::echo_player_cache_stats,
            audio::echo_player_set_cache_max_mb,
            audio::echo_player_is_cached,
            audio::echo_player_remove_cached,
            audio::echo_player_clear_cache,
            audio::echo_player_list_devices,
            audio::echo_player_set_device,
            // Native In-App Desktop Self-Updater (Multi-Mirror + SHA-256 + NSIS/Portable)
            updater::echo_sys_get_install_mode,
            updater::echo_sys_download_desktop_update,
            updater::echo_sys_cancel_desktop_update,
            updater::echo_sys_install_desktop_update,
            // App-Native Zero-Friction MELUNE Connect (UDP Auto-Discovery + HTTP + HMAC Handshake + Built-in Web Remote)
            connect::echo_connect_get_info,
            connect::echo_connect_set_account_secret,
            connect::echo_connect_set_discovery,
            connect::echo_connect_set_device_name,
            connect::echo_connect_rotate_pin,
            connect::echo_connect_update_snapshot,
            connect::echo_connect_sync_local_library,
            connect::echo_connect_disconnect_client,
            connect::echo_connect_send_local_track,
            // Desktop Window, MiniPlayer, Floating Lyrics, System & Theme
            echo_sys_launch_flags,
            echo_sys_save_image,
            echo_sys_save_text_file,
            echo_sys_open_external,
            echo_sys_open_folder,
            echo_sys_reveal_in_folder,
            echo_sys_open_audio_cache_dir,
            echo_sys_window_state,
            echo_sys_window_action,
            echo_sys_set_mini_mode,
            echo_sys_set_mini_size,
            echo_sys_set_mini_always_on_top,
            echo_sys_desktop_lyrics_toggle,
            echo_sys_desktop_lyrics_set_locked,
            echo_sys_desktop_lyrics_reset_pos,
            echo_sys_desktop_lyrics_state,
            echo_sys_desktop_lyrics_sync,
            echo_sys_sync_tray_state,
            echo_sys_get_tray_state,
            echo_sys_hide_tray_menu,
            echo_sys_tray_action,
            echo_sys_set_theme,
            echo_sys_set_close_to_tray,
            echo_sys_exit_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running MELUNE desktop application");
}

#[cfg(test)]
mod tray_tests {
    use super::compute_tray_menu_position;

    #[test]
    fn tray_menu_positions_above_bottom_taskbar_and_clamps_within_monitor() {
        // Bottom-right taskbar click on 1920x1080 screen
        let (x, y) = compute_tray_menu_position(1860.0, 1060.0, 0.0, 0.0, 1920.0, 1080.0, 312.0, 414.0);
        assert!(x <= 1920.0 - 312.0 - 8.0 + 1e-6);
        assert!(x >= 8.0);
        assert!(y < 1060.0 - 414.0);
        assert!(y >= 8.0);

        // Top taskbar click -> flips below cursor so menu never clips off top edge
        let (_tx, ty) = compute_tray_menu_position(1800.0, 22.0, 0.0, 0.0, 1920.0, 1080.0, 312.0, 414.0);
        assert!(ty >= 30.0 && ty <= 1080.0 - 414.0 - 8.0);
    }
}
