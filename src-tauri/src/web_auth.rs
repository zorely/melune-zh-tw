use std::collections::BTreeMap;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const AUTH_WINDOW_LABEL: &str = "melune-web-auth";
const DEFAULT_TIMEOUT_MS: u64 = 300_000;
const POLL_INTERVAL_MS: u64 = 700;
const SETTLE_DELAY_MS: u64 = 650;

const ALLOWED_HOST_SUFFIXES: &[&str] = &[
    "qishui.com",
    "douyin.com",
    "iesdouyin.com",
    "bytedance.com",
    "163.com",
    "qq.com",
    "gtimg.cn",
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebAuthLoginOptions {
    pub url: String,
    pub title: Option<String>,
    #[serde(default)]
    pub cookie_urls: Vec<String>,
    #[serde(default)]
    pub required_cookie_groups: Vec<Vec<String>>,
    pub user_agent: Option<String>,
    #[serde(default = "default_true")]
    pub clear_existing_cookies: bool,
    pub timeout_ms: Option<u64>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebAuthLoginResult {
    pub ok: bool,
    pub cancelled: bool,
    pub cookie: String,
    pub cookies: BTreeMap<String, String>,
    pub final_url: Option<String>,
    pub error: Option<String>,
}

fn is_allowed_auth_url(raw: &str) -> Option<Url> {
    let parsed = Url::parse(raw.trim()).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let allowed = ALLOWED_HOST_SUFFIXES
        .iter()
        .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")));
    if allowed {
        Some(parsed)
    } else {
        None
    }
}

fn is_invalid_cookie_value(v: &str) -> bool {
    let t = v.trim();
    t.is_empty()
        || t.eq_ignore_ascii_case("null")
        || t.eq_ignore_ascii_case("undefined")
        || t.eq_ignore_ascii_case("deleted")
        || t.eq_ignore_ascii_case("none")
}

fn harvest_cookies_from_window(
    win: &tauri::WebviewWindow,
    probe_urls: &[Url],
) -> BTreeMap<String, String> {
    let mut merged = BTreeMap::new();
    let mut urls = probe_urls.to_vec();
    if let Ok(cur) = win.url() {
        if is_allowed_auth_url(cur.as_str()).is_some()
            && !urls.iter().any(|u| u.as_str() == cur.as_str())
        {
            urls.push(cur);
        }
    }
    for u in urls {
        if let Ok(list) = win.cookies_for_url(u) {
            for c in list {
                let name = c.name().trim();
                let value = c.value().trim();
                if name.is_empty() || is_invalid_cookie_value(value) {
                    continue;
                }
                merged.insert(name.to_string(), value.to_string());
            }
        }
    }
    merged
}

fn matches_required_groups(cookies: &BTreeMap<String, String>, groups: &[Vec<String>]) -> bool {
    groups.iter().any(|group| {
        !group.is_empty()
            && group.iter().all(|req_name| {
                cookies
                    .get(req_name)
                    .or_else(|| {
                        cookies
                            .iter()
                            .find(|(k, _)| k.eq_ignore_ascii_case(req_name))
                            .map(|(_, v)| v)
                    })
                    .map(|v| !is_invalid_cookie_value(v))
                    .unwrap_or(false)
            })
    })
}

fn err_result(msg: impl Into<String>, cancelled: bool) -> WebAuthLoginResult {
    WebAuthLoginResult {
        ok: false,
        cancelled,
        cookie: String::new(),
        cookies: BTreeMap::new(),
        final_url: None,
        error: Some(msg.into()),
    }
}

/// Opens a dedicated, isolated native Tauri WebView2 window pointing to an official allowlisted
/// music-source login portal. Never automates or bypasses verification — waits cleanly until the
/// user completes login & verification in the visible window, reads HttpOnly + standard cookies via
/// `cookies_for_url`, closes the modal automatically, and returns the verified session cookies.
#[tauri::command]
pub async fn echo_web_auth_open(
    app: AppHandle,
    options: WebAuthLoginOptions,
) -> Result<WebAuthLoginResult, String> {
    let target_url = match is_allowed_auth_url(&options.url) {
        Some(u) => u,
        None => {
            return Ok(err_result(
                "目標登入地址不在官方音源白名單域名內，已攔截",
                false,
            ));
        }
    };

    let mut probe_urls: Vec<Url> = Vec::new();
    for raw in &options.cookie_urls {
        if let Some(u) = is_allowed_auth_url(raw) {
            if !probe_urls.iter().any(|e| e.as_str() == u.as_str()) {
                probe_urls.push(u);
            }
        }
    }
    if !probe_urls.iter().any(|e| e.as_str() == target_url.as_str()) {
        probe_urls.insert(0, target_url.clone());
    }

    let required_groups: Vec<Vec<String>> = options
        .required_cookie_groups
        .into_iter()
        .map(|g| {
            g.into_iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        })
        .filter(|g| !g.is_empty())
        .collect();
    if required_groups.is_empty() {
        return Ok(err_result("未指定登入檢測憑證欄位", false));
    }

    // Close any stale auth window before creating a fresh one
    if let Some(existing) = app.get_webview_window(AUTH_WINDOW_LABEL) {
        let _ = existing.destroy();
        tokio::time::sleep(Duration::from_millis(120)).await;
    }

    let window_title = options
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("官方網頁授權登入")
        .to_string();

    // Isolated profile directory so clearing auth cookies NEVER affects MIYIN's main WebView storage!
    let auth_profile_dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("melune-desktop"))
        .join("web-auth-profile");
    let _ = std::fs::create_dir_all(&auth_profile_dir);

    let mut builder = WebviewWindowBuilder::new(
        &app,
        AUTH_WINDOW_LABEL,
        WebviewUrl::External(target_url.clone()),
    )
    .title(format!("{window_title} · 迷音"))
    .inner_size(560.0, 760.0)
    .min_inner_size(420.0, 560.0)
    .center()
    .resizable(true)
    .focused(true)
    .data_directory(auth_profile_dir);

    if let Some(ua) = options.user_agent.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        builder = builder.user_agent(ua);
    }

    let win = match builder.build() {
        Ok(w) => w,
        Err(e) => {
            return Ok(err_result(
                format!("無法建立官方網頁登入視窗：{e}"),
                false,
            ));
        }
    };

    if options.clear_existing_cookies {
        let _ = win.clear_all_browsing_data();
        let _ = win.navigate(target_url.clone());
    }

    let closed_flag = Arc::new(AtomicBool::new(false));
    let closed_for_event = Arc::clone(&closed_flag);
    win.on_window_event(move |ev| {
        if matches!(ev, WindowEvent::Destroyed | WindowEvent::CloseRequested { .. }) {
            closed_for_event.store(true, Ordering::SeqCst);
        }
    });

    let timeout = Duration::from_millis(
        options
            .timeout_ms
            .unwrap_or(DEFAULT_TIMEOUT_MS)
            .clamp(30_000, 600_000),
    );
    let started = Instant::now();

    loop {
        tokio::time::sleep(Duration::from_millis(POLL_INTERVAL_MS)).await;

        if closed_flag.load(Ordering::SeqCst) || app.get_webview_window(AUTH_WINDOW_LABEL).is_none() {
            return Ok(WebAuthLoginResult {
                ok: false,
                cancelled: true,
                cookie: String::new(),
                cookies: BTreeMap::new(),
                final_url: None,
                error: None,
            });
        }

        if started.elapsed() >= timeout {
            let _ = win.destroy();
            return Ok(err_result("網頁授權登入超時，請重新開啟嘗試", false));
        }

        let win_clone = win.clone();
        let urls_clone = probe_urls.clone();
        let snap = tokio::task::spawn_blocking(move || {
            harvest_cookies_from_window(&win_clone, &urls_clone)
        })
        .await
        .unwrap_or_default();
        if matches_required_groups(&snap, &required_groups) {
            // Brief grace window so companion session cookies settle before closing
            tokio::time::sleep(Duration::from_millis(SETTLE_DELAY_MS)).await;
            let final_url = win.url().ok().map(|u| u.to_string());
            let win_final = win.clone();
            let urls_final = probe_urls.clone();
            let final_snap = tokio::task::spawn_blocking(move || {
                harvest_cookies_from_window(&win_final, &urls_final)
            })
            .await
            .unwrap_or_default();
            let chosen = if final_snap.is_empty() { snap } else { final_snap };
            let cookie_header = chosen
                .iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
                .join("; ");
            let _ = win.destroy();
            return Ok(WebAuthLoginResult {
                ok: true,
                cancelled: false,
                cookie: cookie_header,
                cookies: chosen,
                final_url,
                error: None,
            });
        }
    }
}
