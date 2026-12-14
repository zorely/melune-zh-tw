use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};
use tokio_util::sync::CancellationToken;

use crate::http::HttpState;
use crate::local_media::sanitize_file_name;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateCandidate {
    pub url: String,
    pub label: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateDownloadOptions {
    pub version: String,
    pub file_name: String,
    pub expected_sha256: Option<String>,
    pub candidates: Vec<DesktopUpdateCandidate>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInstallModeInfo {
    /// "installed" (NSIS) or "portable" (ZIP/unpacked folder)
    pub mode: String,
    pub exe_path: String,
    pub install_dir: String,
    pub can_self_install: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateProgressEvent {
    pub stage: String, // "downloading" | "verifying" | "ready" | "error" | "cancelled"
    pub version: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f32,
    pub speed_bytes_per_sec: u64,
    pub active_mirror_label: String,
    pub file_path: Option<String>,
    pub sha256: Option<String>,
    pub verified: bool,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateDownloadResult {
    pub ok: bool,
    pub file_path: Option<String>,
    pub sha256: Option<String>,
    pub verified: bool,
    pub mirror_label: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateInstallResult {
    pub launched: bool,
    pub mode: String,
    pub message: String,
}

pub struct UpdaterState {
    active_cancel: Mutex<Option<CancellationToken>>,
    last_downloaded_path: Mutex<Option<PathBuf>>,
}

impl UpdaterState {
    pub fn new() -> Self {
        Self {
            active_cancel: Mutex::new(None),
            last_downloaded_path: Mutex::new(None),
        }
    }

    pub fn cancel_active(&self) {
        if let Ok(mut g) = self.active_cancel.lock() {
            if let Some(tok) = g.take() {
                tok.cancel();
            }
        }
    }

    fn set_active_token(&self, token: CancellationToken) {
        if let Ok(mut g) = self.active_cancel.lock() {
            if let Some(prev) = g.replace(token) {
                prev.cancel();
            }
        }
    }

    fn clear_active_token(&self) {
        if let Ok(mut g) = self.active_cancel.lock() {
            g.take();
        }
    }
}

pub fn detect_install_mode_from_path(exe_path: &Path) -> DesktopInstallModeInfo {
    let dir = exe_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    let has_uninstaller = dir.join("uninstall.exe").exists() || dir.join("Uninstall.exe").exists();
    // Normalize both separators so Windows paths classify correctly on macOS too
    let dir_lower = exe_path
        .to_string_lossy()
        .to_lowercase()
        .replace('\\', "/");
    let in_programs = dir_lower.contains("/programs/")
        || dir_lower.contains("/program files")
        || dir_lower.contains("/applications/");
    let is_installed = has_uninstaller || in_programs;
    DesktopInstallModeInfo {
        mode: if is_installed {
            "installed".to_string()
        } else {
            "portable".to_string()
        },
        exe_path: exe_path.to_string_lossy().to_string(),
        install_dir: dir.to_string_lossy().to_string(),
        can_self_install: cfg!(target_os = "windows"),
    }
}

pub fn verify_file_sha256(path: &Path, expected_hex: &str) -> Result<(String, bool), String> {
    let mut file = File::open(path).map_err(|e| format!("无法打开安装包进行校验: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = std::io::Read::read(&mut file, &mut buf)
            .map_err(|e| format!("读取安装包校验失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let actual = hex::encode(hasher.finalize());
    let clean_expected = expected_hex.trim().to_lowercase();
    if clean_expected.is_empty() {
        return Ok((actual, false));
    }
    Ok((actual.clone(), actual == clean_expected))
}

#[tauri::command]
pub fn echo_sys_get_install_mode() -> DesktopInstallModeInfo {
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("MELUNE.exe"));
    detect_install_mode_from_path(&exe)
}

#[tauri::command]
pub fn echo_sys_cancel_desktop_update(updater: State<'_, UpdaterState>) -> bool {
    updater.cancel_active();
    true
}

#[tauri::command]
pub async fn echo_sys_download_desktop_update(
    app: AppHandle,
    http: State<'_, HttpState>,
    updater: State<'_, UpdaterState>,
    options: DesktopUpdateDownloadOptions,
) -> Result<DesktopUpdateDownloadResult, String> {
    if options.candidates.is_empty() {
        return Ok(DesktopUpdateDownloadResult {
            ok: false,
            file_path: None,
            sha256: None,
            verified: false,
            mirror_label: None,
            error: Some("没有可用的更新下载节点".to_string()),
        });
    }

    let token = CancellationToken::new();
    updater.set_active_token(token.clone());

    let update_dir = std::env::temp_dir().join("melune-updates");
    let _ = fs::create_dir_all(&update_dir);
    let safe_name = sanitize_file_name(options.file_name.trim());
    let final_name = if safe_name.is_empty() {
        format!("MELUNE-v{}-x64-setup.exe", sanitize_file_name(&options.version))
    } else {
        safe_name
    };
    let final_path = update_dir.join(&final_name);
    let part_path = update_dir.join(format!("{final_name}.part"));

    // Fast path: if already downloaded and strictly SHA-256 verified, reuse immediately!
    let expected_sha = options
        .expected_sha256
        .clone()
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    if final_path.exists() && expected_sha.len() == 64 {
        if let Ok((actual, true)) = verify_file_sha256(&final_path, &expected_sha) {
            updater.clear_active_token();
            if let Ok(mut g) = updater.last_downloaded_path.lock() {
                *g = Some(final_path.clone());
            }
            let path_str = final_path.to_string_lossy().to_string();
            let _ = app.emit(
                "echo-system://desktop-update-progress",
                DesktopUpdateProgressEvent {
                    stage: "ready".to_string(),
                    version: options.version.clone(),
                    downloaded_bytes: fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0),
                    total_bytes: fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0),
                    percent: 100.0,
                    speed_bytes_per_sec: 0,
                    active_mirror_label: "本地已校验缓存".to_string(),
                    file_path: Some(path_str.clone()),
                    sha256: Some(actual.clone()),
                    verified: true,
                    message: Some("已完成 SHA-256 完整性校验，可立即安装".to_string()),
                },
            );
            return Ok(DesktopUpdateDownloadResult {
                ok: true,
                file_path: Some(path_str),
                sha256: Some(actual),
                verified: true,
                mirror_label: Some("本地已校验缓存".to_string()),
                error: None,
            });
        }
    }

    let client = http.client_for_downloads();
    let mut last_error = String::from("所有更新节点下载失败");

    for cand in &options.candidates {
        if token.is_cancelled() {
            let _ = fs::remove_file(&part_path);
            updater.clear_active_token();
            let _ = app.emit(
                "echo-system://desktop-update-progress",
                DesktopUpdateProgressEvent {
                    stage: "cancelled".to_string(),
                    version: options.version.clone(),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    percent: 0.0,
                    speed_bytes_per_sec: 0,
                    active_mirror_label: cand.label.clone(),
                    file_path: None,
                    sha256: None,
                    verified: false,
                    message: Some("已取消下载".to_string()),
                },
            );
            return Ok(DesktopUpdateDownloadResult {
                ok: false,
                file_path: None,
                sha256: None,
                verified: false,
                mirror_label: None,
                error: Some("已取消下载".to_string()),
            });
        }

        let clean_url = cand.url.trim();
        if !clean_url.starts_with("https://") {
            continue;
        }

        let _ = app.emit(
            "echo-system://desktop-update-progress",
            DesktopUpdateProgressEvent {
                stage: "downloading".to_string(),
                version: options.version.clone(),
                downloaded_bytes: 0,
                total_bytes: 0,
                percent: 0.0,
                speed_bytes_per_sec: 0,
                active_mirror_label: cand.label.clone(),
                file_path: None,
                sha256: None,
                verified: false,
                message: Some(format!("正在连接 {}...", cand.label)),
            },
        );

        let send_fut = client
            .get(clean_url)
            .timeout(Duration::from_secs(180))
            .send();

        let resp = tokio::select! {
            _ = token.cancelled() => {
                let _ = fs::remove_file(&part_path);
                updater.clear_active_token();
                return Ok(DesktopUpdateDownloadResult {
                    ok: false,
                    file_path: None,
                    sha256: None,
                    verified: false,
                    mirror_label: None,
                    error: Some("已取消下载".to_string()),
                });
            }
            r = send_fut => match r {
                Ok(resp) if resp.status().is_success() => resp,
                Ok(resp) => {
                    last_error = format!("{} 返回 HTTP {}", cand.label, resp.status());
                    continue;
                }
                Err(e) => {
                    last_error = format!("{} 连接失败: {e}", cand.label);
                    continue;
                }
            }
        };

        let total_bytes = resp.content_length().unwrap_or(0);
        let _ = fs::remove_file(&part_path);
        let mut out_file = match File::create(&part_path) {
            Ok(f) => f,
            Err(e) => {
                last_error = format!("无法创建临时更新文件: {e}");
                break;
            }
        };

        let mut hasher = Sha256::new();
        let mut downloaded: u64 = 0;
        let mut stream = resp.bytes_stream();
        let started_at = Instant::now();
        let mut last_emit = Instant::now();
        let mut failed_stream = false;

        loop {
            let chunk_opt = tokio::select! {
                _ = token.cancelled() => {
                    drop(out_file);
                    let _ = fs::remove_file(&part_path);
                    updater.clear_active_token();
                    let _ = app.emit(
                        "echo-system://desktop-update-progress",
                        DesktopUpdateProgressEvent {
                            stage: "cancelled".to_string(),
                            version: options.version.clone(),
                            downloaded_bytes: downloaded,
                            total_bytes,
                            percent: 0.0,
                            speed_bytes_per_sec: 0,
                            active_mirror_label: cand.label.clone(),
                            file_path: None,
                            sha256: None,
                            verified: false,
                            message: Some("已取消下载".to_string()),
                        },
                    );
                    return Ok(DesktopUpdateDownloadResult {
                        ok: false,
                        file_path: None,
                        sha256: None,
                        verified: false,
                        mirror_label: None,
                        error: Some("已取消下载".to_string()),
                    });
                }
                next = stream.next() => next,
            };

            match chunk_opt {
                Some(Ok(bytes)) => {
                    if let Err(e) = out_file.write_all(&bytes) {
                        last_error = format!("写入更新包失败: {e}");
                        failed_stream = true;
                        break;
                    }
                    hasher.update(&bytes);
                    downloaded = downloaded.saturating_add(bytes.len() as u64);

                    if last_emit.elapsed() >= Duration::from_millis(120) {
                        last_emit = Instant::now();
                        let elapsed = started_at.elapsed().as_secs_f64().max(0.05);
                        let speed = (downloaded as f64 / elapsed) as u64;
                        let percent = if total_bytes > 0 {
                            ((downloaded as f64 / total_bytes as f64) * 100.0).clamp(0.0, 99.5)
                                as f32
                        } else {
                            0.0
                        };
                        let _ = app.emit(
                            "echo-system://desktop-update-progress",
                            DesktopUpdateProgressEvent {
                                stage: "downloading".to_string(),
                                version: options.version.clone(),
                                downloaded_bytes: downloaded,
                                total_bytes,
                                percent,
                                speed_bytes_per_sec: speed,
                                active_mirror_label: cand.label.clone(),
                                file_path: None,
                                sha256: None,
                                verified: false,
                                message: None,
                            },
                        );
                    }
                }
                Some(Err(e)) => {
                    last_error = format!("{} 下载中断: {e}", cand.label);
                    failed_stream = true;
                    break;
                }
                None => break,
            }
        }

        let _ = out_file.flush();
        drop(out_file);

        if failed_stream || downloaded < 512 * 1024 {
            let _ = fs::remove_file(&part_path);
            if !failed_stream {
                last_error = format!("{} 返回的安装包体积极异常 ({downloaded} bytes)", cand.label);
            }
            continue;
        }

        // Strict SHA-256 verification
        let _ = app.emit(
            "echo-system://desktop-update-progress",
            DesktopUpdateProgressEvent {
                stage: "verifying".to_string(),
                version: options.version.clone(),
                downloaded_bytes: downloaded,
                total_bytes: total_bytes.max(downloaded),
                percent: 99.8,
                speed_bytes_per_sec: 0,
                active_mirror_label: cand.label.clone(),
                file_path: None,
                sha256: None,
                verified: false,
                message: Some("正在校验 SHA-256 完整性...".to_string()),
            },
        );

        let actual_sha = hex::encode(hasher.finalize());
        let verified = if expected_sha.len() == 64 {
            if actual_sha != expected_sha {
                let _ = fs::remove_file(&part_path);
                last_error = format!(
                    "{} SHA-256 校验未通过（已拦截损坏或被劫持的安装包），正在切换节点...",
                    cand.label
                );
                continue;
            }
            true
        } else {
            false
        };

        let _ = fs::remove_file(&final_path);
        if let Err(e) = fs::rename(&part_path, &final_path) {
            let _ = fs::copy(&part_path, &final_path).map_err(|ce| format!("{e} / {ce}"));
            let _ = fs::remove_file(&part_path);
        }

        updater.clear_active_token();
        if let Ok(mut g) = updater.last_downloaded_path.lock() {
            *g = Some(final_path.clone());
        }
        let final_str = final_path.to_string_lossy().to_string();
        let _ = app.emit(
            "echo-system://desktop-update-progress",
            DesktopUpdateProgressEvent {
                stage: "ready".to_string(),
                version: options.version.clone(),
                downloaded_bytes: downloaded,
                total_bytes: total_bytes.max(downloaded),
                percent: 100.0,
                speed_bytes_per_sec: 0,
                active_mirror_label: cand.label.clone(),
                file_path: Some(final_str.clone()),
                sha256: Some(actual_sha.clone()),
                verified,
                message: Some(if verified {
                    "SHA-256 校验通过，点击「立即安装并重启」完成升级".to_string()
                } else {
                    "更新包已下载完毕，可立即安装".to_string()
                }),
            },
        );

        return Ok(DesktopUpdateDownloadResult {
            ok: true,
            file_path: Some(final_str),
            sha256: Some(actual_sha),
            verified,
            mirror_label: Some(cand.label.clone()),
            error: None,
        });
    }

    updater.clear_active_token();
    let _ = app.emit(
        "echo-system://desktop-update-progress",
        DesktopUpdateProgressEvent {
            stage: "error".to_string(),
            version: options.version,
            downloaded_bytes: 0,
            total_bytes: 0,
            percent: 0.0,
            speed_bytes_per_sec: 0,
            active_mirror_label: String::new(),
            file_path: None,
            sha256: None,
            verified: false,
            message: Some(last_error.clone()),
        },
    );

    Ok(DesktopUpdateDownloadResult {
        ok: false,
        file_path: None,
        sha256: None,
        verified: false,
        mirror_label: None,
        error: Some(last_error),
    })
}

#[tauri::command]
pub fn echo_sys_install_desktop_update(
    app: AppHandle,
    updater: State<'_, UpdaterState>,
    file_path: Option<String>,
    silent: Option<bool>,
) -> Result<DesktopUpdateInstallResult, String> {
    let target = file_path
        .map(|s| PathBuf::from(s.trim()))
        .or_else(|| updater.last_downloaded_path.lock().ok().and_then(|g| g.clone()))
        .ok_or_else(|| "尚未下载更新安装包".to_string())?;

    if !target.exists() {
        return Err("安装包文件不存在或已被清理，请重新下载".to_string());
    }

    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())
        .unwrap_or_default();

    let mode_info = echo_sys_get_install_mode();

    #[cfg(target_os = "windows")]
    {
        if ext == "exe" {
            let use_silent = silent.unwrap_or(false);
            let mut cmd = std::process::Command::new(&target);
            if use_silent {
                cmd.arg("/S");
            }
            cmd.spawn()
                .map_err(|e| format!("拉起 Windows 安装程序失败: {e}"))?;

            // Gracefully exit MELUNE shortly after installer launches so files can be replaced cleanly
            let app_exit = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(450));
                crate::exit_app_cleanly(&app_exit);
            });

            return Ok(DesktopUpdateInstallResult {
                launched: true,
                mode: mode_info.mode,
                message: "已启动更新安装程序，弥音正在优雅退出以完成升级...".to_string(),
            });
        }

        // Portable ZIP: reveal downloaded archive in Explorer so user can extract cleanly
        let _ = std::process::Command::new("explorer")
            .args(["/select,", &target.to_string_lossy()])
            .spawn();
        return Ok(DesktopUpdateInstallResult {
            launched: true,
            mode: "portable".to_string(),
            message: "已定位便携版更新压缩包，请解压覆盖当前目录后重启弥音".to_string(),
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, silent);
        Ok(DesktopUpdateInstallResult {
            launched: false,
            mode: mode_info.mode,
            message: format!("更新包已就绪: {}", target.to_string_lossy()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_verification_accepts_exact_match_and_rejects_tampering() {
        let dir = std::env::temp_dir().join("melune_updater_test");
        let _ = fs::create_dir_all(&dir);
        let file = dir.join("payload.bin");
        fs::write(&file, b"melune-v2.8.0-test-installer").unwrap();

        let expected = hex::encode(Sha256::digest(b"melune-v2.8.0-test-installer"));
        let (actual, ok) = verify_file_sha256(&file, &expected).unwrap();
        assert!(ok);
        assert_eq!(actual, expected);

        let (_, tampered_ok) =
            verify_file_sha256(&file, &"0".repeat(64)).unwrap();
        assert!(!tampered_ok);

        let _ = fs::remove_file(&file);
    }

    #[test]
    fn detect_install_mode_distinguishes_installed_vs_portable() {
        let installed = detect_install_mode_from_path(Path::new(
            r"C:\Users\demo\AppData\Local\Programs\MELUNE\MELUNE.exe",
        ));
        assert_eq!(installed.mode, "installed");

        let portable = detect_install_mode_from_path(Path::new(
            r"D:\PortableApps\MELUNE-Portable\MELUNE.exe",
        ));
        assert_eq!(portable.mode, "portable");
    }
}
