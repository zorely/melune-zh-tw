use std::collections::HashMap;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use dashmap::DashMap;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, SET_COOKIE};
use reqwest::{Client, Method, redirect::Policy};
use serde::{Deserialize, Serialize};
use tauri::State;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeHttpRequestOptions {
    pub request_id: Option<String>,
    pub method: String,
    pub url: String,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    pub body_encoding: Option<String>,
    pub response_type: Option<String>,
    pub connect_timeout_ms: Option<u64>,
    pub read_timeout_ms: Option<u64>,
    pub call_timeout_ms: Option<u64>,
    pub follow_redirects: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeHttpResponse {
    pub status: u16,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub set_cookies: Vec<String>,
    pub body: String,
    pub body_encoding: String,
}

pub struct HttpState {
    client_follow: Client,
    client_no_redirect: Client,
    client_lan_direct: Client,
    in_flight: DashMap<String, CancellationToken>,
    image_cache: DashMap<String, String>,
}

fn is_private_lan_host(host: &str) -> bool {
    let clean = host.trim().trim_start_matches('[').trim_end_matches(']');
    if clean.eq_ignore_ascii_case("localhost") {
        return true;
    }
    if let Ok(ip) = clean.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v4) => {
                v4.is_private() || v4.is_loopback() || v4.is_link_local()
            }
            std::net::IpAddr::V6(v6) => v6.is_loopback(),
        };
    }
    false
}

impl HttpState {
    pub fn new() -> Result<Self, String> {
        let client_follow = Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .pool_idle_timeout(Duration::from_secs(30))
            .pool_max_idle_per_host(6)
            .build()
            .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

        let client_no_redirect = Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(12))
            .pool_idle_timeout(Duration::from_secs(30))
            .pool_max_idle_per_host(4)
            .build()
            .map_err(|e| format!("Failed to build no-redirect HTTP client: {e}"))?;

        // Strictly no_proxy() client so Windows VPN/Clash/V2Ray proxies never hijack LAN peer calls!
        let client_lan_direct = Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(4))
            .pool_idle_timeout(Duration::from_secs(20))
            .pool_max_idle_per_host(4)
            .build()
            .map_err(|e| format!("Failed to build direct LAN HTTP client: {e}"))?;

        Ok(Self {
            client_follow,
            client_no_redirect,
            client_lan_direct,
            in_flight: DashMap::new(),
            image_cache: DashMap::new(),
        })
    }

    pub async fn execute_lan_direct(
        &self,
        method_str: String,
        raw_url: String,
        headers_opt: Option<HashMap<String, String>>,
        body_opt: Option<String>,
        timeout_ms: Option<u64>,
    ) -> Result<NativeHttpResponse, String> {
        let parsed = url::Url::parse(raw_url.trim())
            .map_err(|e| format!("無效的區域網地址: {e}"))?;
        if parsed.scheme() != "http" {
            return Err("僅允許通過 http:// 訪問區域網裝置".to_string());
        }
        let host = parsed.host_str().unwrap_or("");
        if !is_private_lan_host(host) {
            return Err(format!("已攔截非區域網地址: {host}"));
        }
        let method = Method::from_bytes(method_str.trim().to_uppercase().as_bytes())
            .unwrap_or(Method::GET);
        let mut builder = self
            .client_lan_direct
            .request(method, parsed.as_str())
            .timeout(Duration::from_millis(timeout_ms.unwrap_or(5000).clamp(1000, 15000)));
        if let Some(hdrs) = headers_opt {
            let mut map = HeaderMap::new();
            for (k, v) in hdrs {
                if let (Ok(name), Ok(val)) = (
                    HeaderName::from_bytes(k.trim().as_bytes()),
                    HeaderValue::from_str(&v),
                ) {
                    map.append(name, val);
                }
            }
            builder = builder.headers(map);
        }
        if let Some(b) = body_opt {
            if !b.is_empty() {
                builder = builder.body(b);
            }
        }
        let resp = builder
            .send()
            .await
            .map_err(|e| format!("區域網直連請求失敗: {e}"))?;
        let status = resp.status().as_u16();
        let final_url = resp.url().to_string();
        let mut headers = HashMap::new();
        for (name, value) in resp.headers() {
            if let Ok(val_str) = value.to_str() {
                headers.insert(name.as_str().to_lowercase(), val_str.to_string());
            }
        }
        let text = resp
            .text()
            .await
            .map_err(|e| format!("讀取區域網響應失敗: {e}"))?;
        Ok(NativeHttpResponse {
            status,
            url: final_url,
            headers,
            set_cookies: Vec::new(),
            body: text,
            body_encoding: "utf8".to_string(),
        })
    }

    pub async fn proxy_image_data_url(&self, raw_url: &str) -> Result<String, String> {
        let clean = raw_url.trim();
        if !clean.starts_with("http://") && !clean.starts_with("https://") {
            return Err("Invalid image URL".to_string());
        }
        if let Some(cached) = self.image_cache.get(clean) {
            return Ok(cached.value().clone());
        }

        let resp = self
            .client_follow
            .get(clean)
            .header(
                "User-Agent",
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            )
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("Image fetch failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Image HTTP {}", resp.status()));
        }

        let mime = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(';').next().unwrap_or("image/jpeg").trim().to_lowercase())
            .filter(|m| m.starts_with("image/"))
            .unwrap_or_else(|| "image/jpeg".to_string());

        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("Image read failed: {e}"))?;
        if bytes.is_empty() || bytes.len() > 4 * 1024 * 1024 {
            return Err("Invalid image byte length".to_string());
        }

        let data_url = format!("data:{mime};base64,{}", BASE64.encode(&bytes));
        if self.image_cache.len() >= 180 {
            self.image_cache.clear();
        }
        self.image_cache.insert(clean.to_string(), data_url.clone());
        Ok(data_url)
    }

    pub fn client_for_downloads(&self) -> Client {
        self.client_follow.clone()
    }

    pub fn cancel(&self, request_id: &str) {
        if let Some((_, token)) = self.in_flight.remove(request_id) {
            token.cancel();
        }
    }

    pub async fn execute(&self, options: NativeHttpRequestOptions) -> Result<NativeHttpResponse, String> {
        let method = Method::from_bytes(options.method.trim().to_uppercase().as_bytes())
            .map_err(|e| format!("Invalid HTTP method: {e}"))?;

        let follow = options.follow_redirects.unwrap_or(true);
        let client = if follow {
            &self.client_follow
        } else {
            &self.client_no_redirect
        };

        let call_timeout_ms = options
            .call_timeout_ms
            .or(options.read_timeout_ms)
            .unwrap_or(18_000)
            .clamp(3_000, 60_000);

        let mut req_headers = HeaderMap::new();
        if let Some(map) = &options.headers {
            for (k, v) in map {
                if let (Ok(name), Ok(val)) = (
                    HeaderName::from_bytes(k.trim().as_bytes()),
                    HeaderValue::from_str(v),
                ) {
                    req_headers.append(name, val);
                }
            }
        }

        let mut builder = client
            .request(method.clone(), &options.url)
            .headers(req_headers)
            .timeout(Duration::from_millis(call_timeout_ms));

        if let Some(body) = &options.body {
            if method != Method::GET && method != Method::HEAD {
                if options.body_encoding.as_deref() == Some("base64") {
                    let bytes = BASE64
                        .decode(body)
                        .map_err(|e| format!("Invalid base64 request body: {e}"))?;
                    builder = builder.body(bytes);
                } else {
                    builder = builder.body(body.clone());
                }
            }
        }

        let token = CancellationToken::new();
        let req_id = options.request_id.clone().unwrap_or_default();
        if !req_id.is_empty() {
            self.in_flight.insert(req_id.clone(), token.clone());
        }

        let result = tokio::select! {
            _ = token.cancelled() => Err("請求已取消".to_string()),
            res = async {
                let resp = builder.send().await.map_err(|e| format!("網路請求失敗: {e}"))?;
                let status = resp.status().as_u16();
                let final_url = resp.url().to_string();

                let mut headers = HashMap::new();
                let mut set_cookies = Vec::new();
                for (name, value) in resp.headers() {
                    if let Ok(val_str) = value.to_str() {
                        if name == SET_COOKIE {
                            set_cookies.push(val_str.to_string());
                        }
                        headers.insert(name.as_str().to_lowercase(), val_str.to_string());
                    }
                }

                if options.response_type.as_deref() == Some("base64") {
                    let bytes = resp.bytes().await.map_err(|e| format!("讀取響應流失敗: {e}"))?;
                    Ok(NativeHttpResponse {
                        status,
                        url: final_url,
                        headers,
                        set_cookies,
                        body: BASE64.encode(&bytes),
                        body_encoding: "base64".to_string(),
                    })
                } else {
                    let text = resp.text().await.map_err(|e| format!("讀取響應文本失敗: {e}"))?;
                    Ok(NativeHttpResponse {
                        status,
                        url: final_url,
                        headers,
                        set_cookies,
                        body: text,
                        body_encoding: "utf8".to_string(),
                    })
                }
            } => res,
        };

        if !req_id.is_empty() {
            self.in_flight.remove(&req_id);
        }

        result
    }
}

#[tauri::command]
pub async fn echo_http_request(
    state: State<'_, HttpState>,
    options: NativeHttpRequestOptions,
) -> Result<NativeHttpResponse, String> {
    state.execute(options).await
}

#[tauri::command]
pub fn echo_http_cancel(state: State<'_, HttpState>, request_id: String) {
    state.cancel(&request_id);
}

#[tauri::command]
pub async fn echo_sys_proxy_image(
    state: State<'_, HttpState>,
    url: String,
) -> Result<String, String> {
    state.proxy_image_data_url(&url).await
}

#[tauri::command]
pub async fn echo_connect_lan_http_request(
    state: State<'_, HttpState>,
    method: String,
    url: String,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<NativeHttpResponse, String> {
    state
        .execute_lan_direct(method, url, headers, body, timeout_ms)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_lan_host_filter_blocks_public_domains_and_allows_rfc1918() {
        assert!(is_private_lan_host("192.168.1.42"));
        assert!(is_private_lan_host("10.0.0.15"));
        assert!(is_private_lan_host("172.16.8.9"));
        assert!(is_private_lan_host("127.0.0.1"));
        assert!(is_private_lan_host("localhost"));
        assert!(!is_private_lan_host("8.8.8.8"));
        assert!(!is_private_lan_host("github.com"));
    }

    #[test]
    fn http_state_cancels_in_flight_token() {
        let state = HttpState::new().expect("http state");
        let token = CancellationToken::new();
        state.in_flight.insert("req_1".to_string(), token.clone());
        assert!(!token.is_cancelled());
        state.cancel("req_1");
        assert!(token.is_cancelled());
        assert!(state.in_flight.is_empty());
    }
}
