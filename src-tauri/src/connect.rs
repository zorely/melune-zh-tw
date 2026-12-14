use std::collections::HashMap;
use std::fs;
use std::io::SeekFrom;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use dashmap::DashMap;
use lofty::file::TaggedFileExt;
use lofty::probe::Probe;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::local_media::{read_cover_file_as_data_url, sanitize_file_name};

pub const CONNECT_DISCOVERY_PORT: u16 = 43827;
const CLIENT_ONLINE_TIMEOUT_MS: u64 = 12_000;

/// Normalizes local file paths passed from JS/Tauri (`file://C:/...`, `file:///C:/...`,
/// URL-encoded paths, or raw OS paths) into a real filesystem `PathBuf` that Windows `is_file()` accepts.
pub fn normalize_local_audio_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return PathBuf::new();
    }
    let stripped = if let Some(rest) = trimmed
        .strip_prefix("file:///")
        .or_else(|| trimmed.strip_prefix("FILE:///"))
    {
        // On Windows `file:///C:/foo` -> `C:/foo`; on Unix `file:///Users/foo` -> `/Users/foo`
        let bytes = rest.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            rest.to_string()
        } else if cfg!(target_os = "windows") {
            rest.to_string()
        } else {
            format!("/{rest}")
        }
    } else if let Some(rest) = trimmed
        .strip_prefix("file://")
        .or_else(|| trimmed.strip_prefix("FILE://"))
    {
        let cleaned = rest.strip_prefix("localhost/").unwrap_or(rest);
        let bytes = cleaned.as_bytes();
        if bytes.len() >= 3
            && bytes[0] == b'/'
            && bytes[1].is_ascii_alphabetic()
            && bytes[2] == b':'
        {
            cleaned[1..].to_string()
        } else {
            cleaned.to_string()
        }
    } else {
        trimmed.to_string()
    };

    let direct = PathBuf::from(&stripped);
    if direct.is_file() || !stripped.contains('%') {
        return direct;
    }
    // Fallback percent-decoding for URL-encoded spaces / CJK characters (e.g. `My%20Song.flac`)
    let decoded = percent_decode_path(&stripped);
    let decoded_path = PathBuf::from(&decoded);
    if decoded_path.is_file() {
        decoded_path
    } else {
        decoded_path
    }
}

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

/// Pure-Rust RFC 2104 HMAC-SHA256 using existing `sha2` crate (zero extra dependencies).
pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    let mut key_block = [0u8; 64];
    if key.len() > 64 {
        let hashed = Sha256::digest(key);
        key_block[..32].copy_from_slice(&hashed);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(&ipad);
    inner.update(message);
    let inner_digest = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(&opad);
    outer.update(&inner_digest);
    let out = outer.finalize();

    let mut res = [0u8; 32];
    res.copy_from_slice(&out);
    res
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn compute_account_fingerprint(account_secret: &str) -> String {
    let clean = account_secret.trim();
    if clean.is_empty() {
        return String::new();
    }
    let mut h = Sha256::new();
    h.update(b"melune-fp-v1:");
    h.update(clean.as_bytes());
    hex::encode(h.finalize())[..24].to_string()
}

pub fn compute_auto_auth_proof(account_secret: &str, nonce: &str, client_device_id: &str) -> String {
    let msg = format!("{nonce}:{client_device_id}");
    hex::encode(hmac_sha256(account_secret.as_bytes(), msg.as_bytes()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanDiscoveryBeacon {
    pub app: String,
    pub v: u8,
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub port: u16,
    pub account_fp: String,
    #[serde(default)]
    pub host_ip: String,
    #[serde(default)]
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConnectPlaybackSnapshot {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover_url: String,
    pub is_playing: bool,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub volume: f32,
    pub play_mode: String,
    pub is_favorite: bool,
    pub lyric_line: String,
    pub next_lyric_line: String,
    pub quality_label: String,
    pub queue_json: String,
    pub current_index: i64,
    pub stats_json: String,
    #[serde(default)]
    pub paused_at_ms: u64,
    #[serde(default)]
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectClientPlaybackHint {
    pub title: String,
    pub artist: String,
    #[serde(default)]
    pub cover_url: String,
    #[serde(default)]
    pub is_playing: bool,
    #[serde(default)]
    pub position_ms: u64,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub paused_at_ms: u64,
    #[serde(default)]
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectPeerInfo {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub host_ip: String,
    pub port: u16,
    pub account_fp: String,
    pub paired: bool,
    pub last_seen_ms: u64,
    #[serde(default)]
    pub online: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playback_hint: Option<ConnectClientPlaybackHint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reverse_pin: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersistedConnectStore {
    pub device_id: String,
    pub device_name: String,
    pub pin: String,
    #[serde(default)]
    pub authorized_tokens: HashMap<String, ConnectPeerInfo>,
}

pub fn load_persisted_connect_store(path: &PathBuf) -> Option<PersistedConnectStore> {
    let raw = fs::read_to_string(path).ok()?;
    let parsed: PersistedConnectStore = serde_json::from_str(&raw).ok()?;
    if parsed.device_id.trim().is_empty() || parsed.pin.trim().is_empty() {
        return None;
    }
    Some(parsed)
}

pub fn save_persisted_connect_store(path: &PathBuf, store: &PersistedConnectStore) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(store).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    if fs::rename(&tmp, path).is_err() {
        let _ = fs::remove_file(path);
        fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectNasTrackInput {
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration: u64,
    pub size_bytes: u64,
    pub format: String,
    pub mime_type: String,
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub cover_file_path: Option<String>,
    #[serde(default)]
    pub cover_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectNasTrackMeta {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration: u64,
    pub size_bytes: u64,
    pub format: String,
    pub mime_type: String,
    pub folder: String,
    pub has_cover: bool,
}

#[derive(Debug, Clone)]
pub struct NasTrackEntry {
    pub meta: ConnectNasTrackMeta,
    pub file_path: PathBuf,
    pub cover_file_path: Option<PathBuf>,
    pub cover_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectServerInfo {
    pub running: bool,
    pub discovery_enabled: bool,
    pub device_id: String,
    pub device_name: String,
    pub host_ip: String,
    pub port: u16,
    pub pin: String,
    pub pairing_url: String,
    pub account_fp: String,
    pub peers: Vec<ConnectPeerInfo>,
    pub connected_clients: Vec<ConnectPeerInfo>,
    pub nas_track_count: usize,
    pub nas_lossless_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRemoteCommandEvent {
    pub command: String,
    pub value: Option<serde_json::Value>,
    pub from_device_id: String,
    pub from_device_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectHandoffEvent {
    pub payload: serde_json::Value,
    pub from_device_id: String,
    pub from_device_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectTrackReceivedEvent {
    pub file_name: String,
    pub path: String,
    pub size_bytes: u64,
    pub from_device_name: String,
    #[serde(default)]
    pub auto_play: bool,
}

pub struct ConnectState {
    app: AppHandle,
    services_started: AtomicBool,
    running: AtomicBool,
    discovery_enabled: AtomicBool,
    port: AtomicU16,
    device_id: String,
    device_name: Mutex<String>,
    host_ip: Mutex<String>,
    pin: Mutex<String>,
    account_secret: Mutex<String>,
    snapshot: Mutex<ConnectPlaybackSnapshot>,
    snapshot_updated_at_ms: AtomicU64,
    /// Issued Bearer tokens -> client device info
    authorized_tokens: DashMap<String, ConnectPeerInfo>,
    /// Pending nonces -> unix_ms
    nonces: DashMap<String, u64>,
    /// Discovered LAN peers via UDP broadcast or TCP client reverse-presence piggyback
    discovered_peers: DashMap<String, LanDiscoveryBeacon>,
    /// RAM-only reverse pairing PINs reported over already-authenticated Bearer channels (never written to disk)
    reverse_pins: DashMap<String, String>,
    /// RAM-only compact playback hints reported by connected clients on heartbeat
    client_playback_hints: DashMap<String, ConnectClientPlaybackHint>,
    /// Opaque track ID -> PC local audio entry (strictly prevents filesystem path traversal)
    nas_tracks: DashMap<String, NasTrackEntry>,
    nas_order: Mutex<Vec<String>>,
    transfer_dir: PathBuf,
    store_path: PathBuf,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn generate_pin() -> String {
    let n = (rand::random::<u32>() % 900_000) + 100_000;
    format!("{n:06}")
}

fn generate_token() -> String {
    let mut raw = [0u8; 24];
    for b in &mut raw {
        *b = rand::random::<u8>();
    }
    hex::encode(raw)
}

fn detect_local_lan_ipv4() -> String {
    // Connecting a UDP socket to an external address doesn't send packets — OS chooses the best LAN interface!
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("114.114.114.114:53").is_ok() || sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(local) = sock.local_addr() {
                if let IpAddr::V4(ip) = local.ip() {
                    if !ip.is_loopback() && !ip.is_unspecified() {
                        return ip.to_string();
                    }
                }
            }
        }
    }
    "127.0.0.1".to_string()
}

fn detect_default_device_name() -> String {
    let host = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "Windows PC".to_string());
    let clean = host.trim();
    if clean.is_empty() {
        "MIYIN PC".to_string()
    } else {
        format!("{clean} · 迷音 PC")
    }
}

impl ConnectState {
    pub fn new(app: AppHandle) -> Arc<Self> {
        let store_path = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| {
                dirs::data_local_dir()
                    .unwrap_or_else(std::env::temp_dir)
                    .join("MIYIN")
            })
            .join("melune_connect_state.json");

        let persisted = load_persisted_connect_store(&store_path);
        let (device_id, device_name, pin, restored_tokens) = match persisted {
            Some(saved) => {
                let name = if saved.device_name.trim().is_empty() {
                    detect_default_device_name()
                } else {
                    saved.device_name
                };
                (saved.device_id, name, saved.pin, saved.authorized_tokens)
            }
            None => (
                format!("pc-{}", &generate_token()[..12]),
                detect_default_device_name(),
                generate_pin(),
                HashMap::new(),
            ),
        };

        let transfer_dir = dirs::audio_dir()
            .or_else(dirs::download_dir)
            .unwrap_or_else(std::env::temp_dir)
            .join("MIYIN")
            .join("Connect");
        let _ = fs::create_dir_all(&transfer_dir);

        let authorized_tokens = DashMap::new();
        for (tok, mut peer) in restored_tokens {
            if !tok.trim().is_empty() {
                // Restored paired phones start offline until they ping /api/v1/status,
                // while keeping their Bearer token valid across PC restarts!
                peer.online = false;
                authorized_tokens.insert(tok, peer);
            }
        }

        let state = Arc::new(Self {
            app,
            services_started: AtomicBool::new(false),
            running: AtomicBool::new(false),
            discovery_enabled: AtomicBool::new(false),
            port: AtomicU16::new(0),
            device_id,
            device_name: Mutex::new(device_name),
            host_ip: Mutex::new(detect_local_lan_ipv4()),
            pin: Mutex::new(pin),
            account_secret: Mutex::new(String::new()),
            snapshot: Mutex::new(ConnectPlaybackSnapshot::default()),
            snapshot_updated_at_ms: AtomicU64::new(0),
            authorized_tokens,
            nonces: DashMap::new(),
            discovered_peers: DashMap::new(),
            reverse_pins: DashMap::new(),
            client_playback_hints: DashMap::new(),
            nas_tracks: DashMap::new(),
            nas_order: Mutex::new(Vec::new()),
            transfer_dir,
            store_path,
        });
        state.persist_store();

        // Dormant by default (zero bound ports, zero UDP broadcasts) until melune-connect plugin activates it!
        state
    }

    fn persist_store(&self) {
        let mut tokens = HashMap::new();
        for entry in self.authorized_tokens.iter() {
            let mut sanitized = entry.value().clone();
            sanitized.playback_hint = None;
            sanitized.reverse_pin = None;
            tokens.insert(entry.key().clone(), sanitized);
        }
        let store = PersistedConnectStore {
            device_id: self.device_id.clone(),
            device_name: self
                .device_name
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "MIYIN PC".to_string()),
            pin: self.pin.lock().map(|g| g.clone()).unwrap_or_default(),
            authorized_tokens: tokens,
        };
        let _ = save_persisted_connect_store(&self.store_path, &store);
    }

    pub fn ensure_started(state: &Arc<Self>) {
        if state
            .services_started
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            Self::start_background_services(state.clone());
        }
    }

    fn start_background_services(state: Arc<Self>) {
        // 1. Lightweight Tokio HTTP server for MIYIN Connect + Zero-Install Web Remote
        let srv_state = state.clone();
        tauri::async_runtime::spawn(async move {
            let listener = match TcpListener::bind("0.0.0.0:43828").await {
                Ok(l) => l,
                Err(_) => match TcpListener::bind("0.0.0.0:0").await {
                    Ok(l) => l,
                    Err(e) => {
                        eprintln!("[MIYIN Connect] TCP bind failed: {e}");
                        return;
                    }
                },
            };
            let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
            srv_state.port.store(port, Ordering::Release);
            srv_state.running.store(true, Ordering::Release);

            loop {
                match listener.accept().await {
                    Ok((stream, peer_addr)) => {
                        let st = srv_state.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = handle_http_connection(stream, peer_addr, st).await;
                        });
                    }
                    Err(_) => {
                        tokio::time::sleep(Duration::from_millis(80)).await;
                    }
                }
            }
        });

        // 2. Lightweight UDP LAN auto-discovery broadcaster (2.5s interval when enabled)
        let bcast_state = state.clone();
        std::thread::spawn(move || {
            let Ok(sock) = UdpSocket::bind("0.0.0.0:0") else {
                return;
            };
            let _ = sock.set_broadcast(true);
            let target = SocketAddr::new(IpAddr::V4(Ipv4Addr::BROADCAST), CONNECT_DISCOVERY_PORT);

            loop {
                std::thread::sleep(Duration::from_millis(2500));
                // Real-time client heartbeat timeout monitor: mark silent phones offline & notify PC UI
                let now = now_ms();
                let mut timed_out: Vec<ConnectPeerInfo> = Vec::new();
                for mut entry in bcast_state.authorized_tokens.iter_mut() {
                    if entry.online && now.saturating_sub(entry.last_seen_ms) > CLIENT_ONLINE_TIMEOUT_MS {
                        entry.online = false;
                        timed_out.push(entry.clone());
                    }
                }
                for peer in timed_out {
                    let _ = bcast_state.app.emit(
                        "echo-connect://peer-disconnected",
                        serde_json::json!({
                            "deviceId": peer.device_id,
                            "deviceName": peer.device_name,
                            "reason": "timeout",
                        }),
                    );
                }

                if !bcast_state.running.load(Ordering::Acquire)
                    || !bcast_state.discovery_enabled.load(Ordering::Acquire)
                {
                    continue;
                }
                let port = bcast_state.port.load(Ordering::Acquire);
                if port == 0 {
                    continue;
                }
                let ip = detect_local_lan_ipv4();
                if let Ok(mut g) = bcast_state.host_ip.lock() {
                    *g = ip.clone();
                }
                let secret = bcast_state
                    .account_secret
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                let beacon = LanDiscoveryBeacon {
                    app: "melune".to_string(),
                    v: 1,
                    device_id: bcast_state.device_id.clone(),
                    device_name: bcast_state
                        .device_name
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| "MIYIN PC".to_string()),
                    platform: if cfg!(target_os = "macos") {
                        "macos".to_string()
                    } else {
                        "windows".to_string()
                    },
                    port,
                    account_fp: compute_account_fingerprint(&secret),
                    host_ip: ip,
                    last_seen_ms: now_ms(),
                };
                if let Ok(payload) = serde_json::to_vec(&beacon) {
                    let _ = sock.send_to(&payload, target);
                }
            }
        });

        // 3. Lightweight UDP LAN listener to auto-discover nearby MIYIN Mobile apps
        let listen_state = state.clone();
        std::thread::spawn(move || {
            let Ok(sock) = UdpSocket::bind(("0.0.0.0", CONNECT_DISCOVERY_PORT)) else {
                return;
            };
            let _ = sock.set_read_timeout(Some(Duration::from_secs(2)));
            let mut buf = [0u8; 2048];
            loop {
                if !listen_state.discovery_enabled.load(Ordering::Acquire) {
                    std::thread::sleep(Duration::from_millis(600));
                    continue;
                }
                if let Ok((n, from)) = sock.recv_from(&mut buf) {
                    if let Ok(mut beacon) = serde_json::from_slice::<LanDiscoveryBeacon>(&buf[..n])
                    {
                        if beacon.app == "melune" && beacon.device_id != listen_state.device_id {
                            if beacon.host_ip.is_empty() || beacon.host_ip == "127.0.0.1" {
                                beacon.host_ip = from.ip().to_string();
                            }
                            beacon.last_seen_ms = now_ms();
                            listen_state
                                .discovered_peers
                                .insert(beacon.device_id.clone(), beacon);
                        }
                    }
                }
                // Evict stale peers (> 14s silent)
                let cutoff = now_ms().saturating_sub(14_000);
                listen_state
                    .discovered_peers
                    .retain(|_, v| v.last_seen_ms >= cutoff);
            }
        });
    }

    pub fn set_account_secret(&self, secret: String) {
        if let Ok(mut g) = self.account_secret.lock() {
            *g = secret.trim().to_string();
        }
    }

    pub fn set_discovery_enabled(&self, enabled: bool) {
        self.discovery_enabled.store(enabled, Ordering::Release);
        if !enabled {
            self.discovered_peers.clear();
        }
    }

    pub fn set_device_name(&self, name: String) {
        let clean = name.trim();
        if !clean.is_empty() {
            if let Ok(mut g) = self.device_name.lock() {
                *g = clean.to_string();
            }
            self.persist_store();
        }
    }

    pub fn rotate_pin(&self) -> String {
        let next = generate_pin();
        if let Ok(mut g) = self.pin.lock() {
            *g = next.clone();
        }
        self.authorized_tokens.clear();
        self.persist_store();
        next
    }

    pub fn disconnect_by_token(&self, token: &str) -> Option<ConnectPeerInfo> {
        let removed = self.authorized_tokens.remove(token.trim()).map(|(_, v)| v);
        if let Some(ref peer) = removed {
            self.persist_store();
            let _ = self.app.emit(
                "echo-connect://peer-disconnected",
                serde_json::json!({
                    "deviceId": peer.device_id,
                    "deviceName": peer.device_name,
                    "reason": "client_disconnect",
                }),
            );
        }
        removed
    }

    pub fn disconnect_client_by_id(&self, device_id: &str) -> Option<ConnectPeerInfo> {
        let target = device_id.trim();
        if target.is_empty() {
            return None;
        }
        let mut removed: Option<ConnectPeerInfo> = None;
        let keys: Vec<String> = self
            .authorized_tokens
            .iter()
            .filter(|e| e.value().device_id == target)
            .map(|e| e.key().clone())
            .collect();
        for k in keys {
            if let Some((_, peer)) = self.authorized_tokens.remove(&k) {
                removed = Some(peer);
            }
        }
        if let Some(ref peer) = removed {
            self.persist_store();
            let _ = self.app.emit(
                "echo-connect://peer-disconnected",
                serde_json::json!({
                    "deviceId": peer.device_id,
                    "deviceName": peer.device_name,
                    "reason": "host_revoked",
                }),
            );
        }
        removed
    }

    pub fn update_snapshot(&self, snap: ConnectPlaybackSnapshot) {
        if let Ok(mut g) = self.snapshot.lock() {
            *g = snap;
        }
        self.snapshot_updated_at_ms.store(now_ms(), Ordering::Release);
    }

    pub fn live_snapshot(&self) -> ConnectPlaybackSnapshot {
        let base = self
            .snapshot
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let updated_at = self.snapshot_updated_at_ms.load(Ordering::Acquire);
        compute_live_snapshot(&base, updated_at, now_ms())
    }

    pub fn sync_local_library(&self, tracks: Vec<ConnectNasTrackInput>) {
        self.nas_tracks.clear();
        let mut order = Vec::with_capacity(tracks.len());
        for item in tracks {
            let clean_id = item.id.trim().to_string();
            let clean_path = item.path.trim().to_string();
            if clean_id.is_empty() || clean_path.is_empty() {
                continue;
            }
            let file_path = normalize_local_audio_path(&clean_path);
            let cover_file_path = item
                .cover_file_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(normalize_local_audio_path);
            let cover_data_url = item
                .cover_data_url
                .as_deref()
                .map(str::trim)
                .filter(|s| s.starts_with("data:image/"))
                .map(|s| s.to_string());
            let format_upper = item.format.trim().to_uppercase();
            let has_cover = cover_data_url.is_some()
                || cover_file_path.as_ref().map(|p| p.is_file()).unwrap_or(false)
                || matches!(format_upper.as_str(), "FLAC" | "MP3" | "M4A" | "ALAC" | "OGG" | "OPUS");
            let meta = ConnectNasTrackMeta {
                id: clean_id.clone(),
                title: item.title,
                artist: item.artist,
                album: item.album,
                duration: item.duration,
                size_bytes: item.size_bytes,
                format: if format_upper.is_empty() {
                    "AUDIO".to_string()
                } else {
                    format_upper
                },
                mime_type: if item.mime_type.trim().is_empty() {
                    "application/octet-stream".to_string()
                } else {
                    item.mime_type
                },
                folder: item.folder,
                has_cover,
            };
            self.nas_tracks.insert(
                clean_id.clone(),
                NasTrackEntry {
                    meta,
                    file_path,
                    cover_file_path,
                    cover_data_url,
                },
            );
            order.push(clean_id);
        }
        if let Ok(mut g) = self.nas_order.lock() {
            *g = order;
        }
    }

    pub fn query_nas_library(
        &self,
        keyword: &str,
        offset: usize,
        limit: usize,
    ) -> (Vec<ConnectNasTrackMeta>, usize, u64, usize) {
        let q = keyword.trim().to_lowercase();
        let order = self
            .nas_order
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let mut matched = Vec::new();
        let mut total_size: u64 = 0;
        let mut lossless_count: usize = 0;

        for id in order {
            let Some(entry) = self.nas_tracks.get(&id) else {
                continue;
            };
            let m = &entry.meta;
            if !q.is_empty() {
                let hit = m.title.to_lowercase().contains(&q)
                    || m.artist.to_lowercase().contains(&q)
                    || m.album.to_lowercase().contains(&q)
                    || m.folder.to_lowercase().contains(&q)
                    || m.format.to_lowercase().contains(&q);
                if !hit {
                    continue;
                }
            }
            total_size = total_size.saturating_add(m.size_bytes);
            if is_lossless_format(&m.format) {
                lossless_count += 1;
            }
            matched.push(m.clone());
        }
        let total = matched.len();
        let capped_limit = limit.clamp(1, 500);
        let page = matched
            .into_iter()
            .skip(offset)
            .take(capped_limit)
            .collect();
        (page, total, total_size, lossless_count)
    }

    pub fn get_nas_track(&self, track_id: &str) -> Option<NasTrackEntry> {
        let clean = track_id.trim();
        if clean.is_empty() || clean.contains('/') || clean.contains('\\') || clean.contains("..") {
            return None;
        }
        self.nas_tracks.get(clean).map(|e| e.value().clone())
    }

    pub fn info(&self) -> ConnectServerInfo {
        let host_ip = self
            .host_ip
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "127.0.0.1".to_string());
        let port = self.port.load(Ordering::Acquire);
        let pin = self.pin.lock().map(|g| g.clone()).unwrap_or_default();
        let secret = self
            .account_secret
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let pairing_url = format!("http://{host_ip}:{port}/?pin={pin}");

        let now = now_ms();
        let connected_clients: Vec<ConnectPeerInfo> = self
            .authorized_tokens
            .iter()
            .map(|entry| {
                let mut c = entry.value().clone();
                c.online = c.online && now.saturating_sub(c.last_seen_ms) <= CLIENT_ONLINE_TIMEOUT_MS;
                c.playback_hint = if c.online {
                    self.client_playback_hints.get(&c.device_id).map(|h| h.value().clone())
                } else {
                    None
                };
                c.reverse_pin = if c.online {
                    self.reverse_pins.get(&c.device_id).map(|p| p.value().clone())
                } else {
                    None
                };
                c
            })
            .collect();
        let connected_ids: std::collections::HashSet<String> = connected_clients
            .iter()
            .map(|c| c.device_id.clone())
            .collect();

        let peers: Vec<ConnectPeerInfo> = self
            .discovered_peers
            .iter()
            .map(|entry| {
                let b = entry.value();
                ConnectPeerInfo {
                    device_id: b.device_id.clone(),
                    device_name: b.device_name.clone(),
                    platform: b.platform.clone(),
                    host_ip: b.host_ip.clone(),
                    port: b.port,
                    account_fp: b.account_fp.clone(),
                    paired: connected_ids.contains(&b.device_id),
                    last_seen_ms: b.last_seen_ms,
                    online: true,
                    playback_hint: self.client_playback_hints.get(&b.device_id).map(|h| h.value().clone()),
                    reverse_pin: self.reverse_pins.get(&b.device_id).map(|p| p.value().clone()),
                }
            })
            .collect();

        let mut nas_lossless_count = 0usize;
        for entry in self.nas_tracks.iter() {
            if is_lossless_format(&entry.value().meta.format) {
                nas_lossless_count += 1;
            }
        }

        ConnectServerInfo {
            running: self.running.load(Ordering::Acquire),
            discovery_enabled: self.discovery_enabled.load(Ordering::Acquire),
            device_id: self.device_id.clone(),
            device_name: self
                .device_name
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "MIYIN PC".to_string()),
            host_ip,
            port,
            pin,
            pairing_url,
            account_fp: compute_account_fingerprint(&secret),
            peers,
            connected_clients,
            nas_track_count: self.nas_tracks.len(),
            nas_lossless_count,
        }
    }

    pub fn verify_auto_auth(
        &self,
        nonce: &str,
        client_device_id: &str,
        client_device_name: &str,
        client_platform: &str,
        peer_ip: &str,
        proof: &str,
    ) -> Option<String> {
        let secret = self
            .account_secret
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        if secret.is_empty() {
            return None;
        }
        let issued_at = self.nonces.remove(nonce)?.1;
        if now_ms().saturating_sub(issued_at) > 60_000 {
            return None;
        }
        let expected = compute_auto_auth_proof(&secret, nonce, client_device_id);
        if !constant_time_eq(expected.as_bytes(), proof.trim().to_lowercase().as_bytes()) {
            return None;
        }
        Some(self.issue_client_token(
            client_device_id,
            client_device_name,
            client_platform,
            peer_ip,
            &compute_account_fingerprint(&secret),
        ))
    }

    pub fn verify_pin_pair(
        &self,
        pin: &str,
        client_device_id: &str,
        client_device_name: &str,
        client_platform: &str,
        peer_ip: &str,
    ) -> Option<String> {
        let current_pin = self.pin.lock().map(|g| g.clone()).unwrap_or_default();
        if current_pin.is_empty()
            || !constant_time_eq(current_pin.as_bytes(), pin.trim().as_bytes())
        {
            return None;
        }
        Some(self.issue_client_token(
            client_device_id,
            client_device_name,
            client_platform,
            peer_ip,
            "",
        ))
    }

    fn issue_client_token(
        &self,
        client_device_id: &str,
        client_device_name: &str,
        client_platform: &str,
        peer_ip: &str,
        account_fp: &str,
    ) -> String {
        let token = generate_token();
        let peer = ConnectPeerInfo {
            device_id: if client_device_id.trim().is_empty() {
                format!("mobile-{}", &token[..8])
            } else {
                client_device_id.trim().to_string()
            },
            device_name: if client_device_name.trim().is_empty() {
                "迷音手機端".to_string()
            } else {
                client_device_name.trim().to_string()
            },
            platform: if client_platform.trim().is_empty() {
                "android".to_string()
            } else {
                client_platform.trim().to_string()
            },
            host_ip: peer_ip.to_string(),
            port: 0,
            account_fp: account_fp.to_string(),
            paired: true,
            last_seen_ms: now_ms(),
            online: true,
            playback_hint: None,
            reverse_pin: None,
        };
        // Deduplicate previous sessions from same device_id
        self.authorized_tokens
            .retain(|_, v| v.device_id != peer.device_id);
        self.authorized_tokens.insert(token.clone(), peer.clone());
        self.persist_store();
        let _ = self.app.emit("echo-connect://peer-connected", peer);
        token
    }

    fn lookup_token(&self, token: &str) -> Option<ConnectPeerInfo> {
        let mut entry = self.authorized_tokens.get_mut(token.trim())?;
        let was_offline = !entry.online;
        entry.last_seen_ms = now_ms();
        entry.online = true;
        let peer = entry.clone();
        drop(entry);
        if was_offline {
            let _ = self.app.emit("echo-connect://peer-connected", &peer);
        }
        Some(peer)
    }

    /// Records a mobile/tablet client's reverse LAN host endpoint and compact playback hint
    /// piggybacked over an active TCP HTTP request — completely eliminating dependency on
    /// inbound UDP broadcasts (which Windows Firewall / Mesh routers frequently drop).
    fn record_client_reverse_presence(
        &self,
        token: Option<&str>,
        peer_ip: &str,
        headers: &HashMap<String, String>,
        body_json: Option<&serde_json::Value>,
        fallback_peer: Option<&ConnectPeerInfo>,
        allow_reverse_pin: bool,
    ) {
        let (beacon_opt, hint_opt, rev_pin_opt) = parse_client_reverse_presence(
            headers,
            body_json,
            peer_ip,
            fallback_peer,
            &self.device_id,
            now_ms(),
        );

        let target_device_id = beacon_opt
            .as_ref()
            .map(|b| b.device_id.clone())
            .or_else(|| fallback_peer.map(|p| p.device_id.clone()))
            .unwrap_or_default();

        if let Some(beacon) = beacon_opt {
            self.discovered_peers
                .insert(beacon.device_id.clone(), beacon.clone());
            if let Some(tok) = token {
                if let Some(mut entry) = self.authorized_tokens.get_mut(tok.trim()) {
                    entry.host_ip = beacon.host_ip.clone();
                    entry.port = beacon.port;
                    if !beacon.device_name.is_empty() {
                        entry.device_name = beacon.device_name.clone();
                    }
                    if !beacon.platform.is_empty() {
                        entry.platform = beacon.platform.clone();
                    }
                    if !beacon.account_fp.is_empty() {
                        entry.account_fp = beacon.account_fp.clone();
                    }
                }
            }
        }

        if allow_reverse_pin {
            if let Some(pin) = rev_pin_opt {
                if !target_device_id.is_empty() {
                    self.reverse_pins.insert(target_device_id.clone(), pin);
                }
            }
        }

        if let Some(hint) = hint_opt {
            if !target_device_id.is_empty() {
                if hint.title.trim().is_empty() {
                    self.client_playback_hints.remove(&target_device_id);
                } else {
                    self.client_playback_hints.insert(target_device_id, hint);
                }
            }
        }
    }
}

pub fn parse_client_reverse_presence(
    headers: &HashMap<String, String>,
    body_json: Option<&serde_json::Value>,
    peer_ip: &str,
    fallback_peer: Option<&ConnectPeerInfo>,
    self_device_id: &str,
    ts_ms: u64,
) -> (
    Option<LanDiscoveryBeacon>,
    Option<ConnectClientPlaybackHint>,
    Option<String>,
) {
    let hdr_port = headers
        .get("x-melune-host-port")
        .and_then(|v| v.trim().parse::<u16>().ok())
        .unwrap_or(0);
    let body_port = body_json
        .and_then(|j| j.get("clientHostPort"))
        .and_then(|v| v.as_u64())
        .and_then(|p| u16::try_from(p).ok())
        .unwrap_or(0);
    let host_port = if hdr_port > 0 { hdr_port } else { body_port };

    let host_device_id = headers
        .get("x-melune-host-device-id")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            body_json
                .and_then(|j| j.get("clientHostDeviceId"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .or_else(|| fallback_peer.map(|p| p.device_id.clone()))
        .unwrap_or_default();

    let host_device_name = headers
        .get("x-melune-host-device-name")
        .map(|s| url_decode_simple(s.trim()))
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            body_json
                .and_then(|j| j.get("clientDeviceName"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .or_else(|| fallback_peer.map(|p| p.device_name.clone()))
        .unwrap_or_else(|| "迷音手機端".to_string());

    let host_platform = headers
        .get("x-melune-host-platform")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            body_json
                .and_then(|j| j.get("platform"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .or_else(|| fallback_peer.map(|p| p.platform.clone()))
        .unwrap_or_else(|| "android-phone".to_string());

    let account_fp = headers
        .get("x-melune-account-fp")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            body_json
                .and_then(|j| j.get("clientAccountFp"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .or_else(|| fallback_peer.map(|p| p.account_fp.clone()))
        .unwrap_or_default();

    let clean_ip = peer_ip.trim().trim_start_matches("::ffff:").to_string();
    let beacon = if host_port > 0
        && !host_device_id.is_empty()
        && host_device_id != self_device_id
        && !clean_ip.is_empty()
        && clean_ip != "127.0.0.1"
    {
        Some(LanDiscoveryBeacon {
            app: "melune".to_string(),
            v: 1,
            device_id: host_device_id,
            device_name: host_device_name,
            platform: host_platform,
            port: host_port,
            account_fp,
            host_ip: clean_ip,
            last_seen_ms: ts_ms,
        })
    } else {
        None
    };

    let reverse_pin = headers
        .get("x-melune-host-pin")
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() >= 4 && s.len() <= 12 && s.chars().all(|c| c.is_ascii_digit()));

    let playback_hint = headers
        .get("x-melune-client-playback")
        .and_then(|b64| BASE64.decode(b64.trim()).ok())
        .and_then(|bytes| serde_json::from_slice::<ConnectClientPlaybackHint>(&bytes).ok());

    (beacon, playback_hint, reverse_pin)
}

async fn handle_http_connection(
    mut stream: TcpStream,
    peer_addr: SocketAddr,
    state: Arc<ConnectState>,
) -> Result<(), String> {
    let mut header_buf = Vec::with_capacity(4096);
    let mut temp = [0u8; 2048];
    let header_end;

    loop {
        let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut temp))
            .await
            .map_err(|_| "timeout".to_string())?
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(());
        }
        header_buf.extend_from_slice(&temp[..n]);
        if let Some(pos) = find_header_end(&header_buf) {
            header_end = pos;
            break;
        }
        if header_buf.len() > 64 * 1024 {
            return Ok(());
        }
    }

    let header_str = String::from_utf8_lossy(&header_buf[..header_end]);
    let mut lines = header_str.split("\r\n");
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_uppercase();
    let raw_target = parts.next().unwrap_or("/");

    let mut headers = HashMap::<String, String>::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_lowercase(), v.trim().to_string());
        }
    }

    let content_len: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
        .min(64 * 1024 * 1024); // Cap LAN track upload at 64MB per request

    let mut body = Vec::with_capacity(content_len);
    let extra_start = header_end + 4;
    if extra_start < header_buf.len() {
        body.extend_from_slice(&header_buf[extra_start..]);
    }
    while body.len() < content_len {
        let to_read = (content_len - body.len()).min(16 * 1024);
        let mut chunk = vec![0u8; to_read];
        let n = tokio::time::timeout(Duration::from_secs(30), stream.read(&mut chunk))
            .await
            .map_err(|_| "body timeout".to_string())?
            .map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }

    let (path, query_str) = raw_target.split_once('?').unwrap_or((raw_target, ""));
    let query = parse_query_map(query_str);
    let peer_ip = peer_addr.ip().to_string();

    if method == "OPTIONS" {
        return send_response(&mut stream, 204, "text/plain", b"").await;
    }

    if !state.discovery_enabled.load(Ordering::Relaxed) {
        return send_json(
            &mut stream,
            503,
            &serde_json::json!({ "ok": false, "error": "迷音接力外掛當前未啟用" }),
        )
        .await;
    }

    // Public endpoints: Web Remote HTML + Challenge + Auth
    if method == "GET" && (path == "/" || path == "/index.html") {
        let html = build_web_remote_html(&state);
        return send_response(&mut stream, 200, "text/html; charset=utf-8", html.as_bytes()).await;
    }

    if method == "GET" && path == "/api/v1/challenge" {
        let nonce = generate_token()[..24].to_string();
        state.nonces.insert(nonce.clone(), now_ms());
        let info = state.info();
        let json = serde_json::json!({
            "nonce": nonce,
            "deviceId": info.device_id,
            "deviceName": info.device_name,
            "platform": if cfg!(target_os = "macos") { "macos" } else { "windows" },
            "accountFp": info.account_fp,
        });
        return send_json(&mut stream, 200, &json).await;
    }

    if method == "POST" && path == "/api/v1/auth/auto" {
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
        let nonce = parsed.get("nonce").and_then(|v| v.as_str()).unwrap_or("");
        let cid = parsed
            .get("clientDeviceId")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let cname = parsed
            .get("clientDeviceName")
            .and_then(|v| v.as_str())
            .unwrap_or("迷音手機端");
        let cplat = parsed
            .get("platform")
            .and_then(|v| v.as_str())
            .unwrap_or("android");
        let proof = parsed.get("proof").and_then(|v| v.as_str()).unwrap_or("");

        if let Some(token) = state.verify_auto_auth(nonce, cid, cname, cplat, &peer_ip, proof) {
            let created_peer = state.authorized_tokens.get(&token).map(|e| e.value().clone());
            state.record_client_reverse_presence(
                Some(&token),
                &peer_ip,
                &headers,
                Some(&parsed),
                created_peer.as_ref(),
                true,
            );
            let info = state.info();
            return send_json(
                &mut stream,
                200,
                &serde_json::json!({
                    "ok": true,
                    "token": token,
                    "deviceId": info.device_id,
                    "deviceName": info.device_name,
                    "platform": "windows",
                }),
            )
            .await;
        }
        return send_json(
            &mut stream,
            403,
            &serde_json::json!({ "ok": false, "error": "帳號指紋或自動握手校驗失敗" }),
        )
        .await;
    }

    if method == "POST" && path == "/api/v1/auth/pair" {
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
        let pin = parsed.get("pin").and_then(|v| v.as_str()).unwrap_or("");
        let cid = parsed
            .get("clientDeviceId")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let cname = parsed
            .get("clientDeviceName")
            .and_then(|v| v.as_str())
            .unwrap_or("移動遙控端");
        let cplat = parsed
            .get("platform")
            .and_then(|v| v.as_str())
            .unwrap_or("web");

        if let Some(token) = state.verify_pin_pair(pin, cid, cname, cplat, &peer_ip) {
            let created_peer = state.authorized_tokens.get(&token).map(|e| e.value().clone());
            state.record_client_reverse_presence(
                Some(&token),
                &peer_ip,
                &headers,
                Some(&parsed),
                created_peer.as_ref(),
                true,
            );
            let info = state.info();
            return send_json(
                &mut stream,
                200,
                &serde_json::json!({
                    "ok": true,
                    "token": token,
                    "deviceId": info.device_id,
                    "deviceName": info.device_name,
                    "platform": "windows",
                }),
            )
            .await;
        }
        return send_json(
            &mut stream,
            403,
            &serde_json::json!({ "ok": false, "error": "配對碼錯誤或已過期" }),
        )
        .await;
    }

    // All remaining /api/v1/* routes require valid Bearer token (or ?token=...)
    let bearer = headers
        .get("authorization")
        .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
        .map(|s| s.to_string())
        .or_else(|| query.get("token").cloned())
        .unwrap_or_default();

    let Some(client_peer) = state.lookup_token(&bearer) else {
        return send_json(
            &mut stream,
            401,
            &serde_json::json!({ "ok": false, "error": "未授權，請重新配對" }),
        )
        .await;
    };

    if method == "POST" && path == "/api/v1/auth/disconnect" {
        let _ = state.disconnect_by_token(&bearer);
        return send_json(&mut stream, 200, &serde_json::json!({ "ok": true })).await;
    }

    if method == "GET" && path == "/api/v1/status" {
        state.record_client_reverse_presence(
            Some(&bearer),
            &peer_ip,
            &headers,
            None,
            Some(&client_peer),
            true,
        );
        let snap = state.live_snapshot();
        let device_name = state
            .device_name
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        return send_json(
            &mut stream,
            200,
            &serde_json::json!({
                "ok": true,
                "deviceId": state.device_id,
                "deviceName": device_name,
                "platform": "windows",
                "playback": snap,
                "nasTrackCount": state.nas_tracks.len(),
            }),
        )
        .await;
    }

    if method == "POST" && path == "/api/v1/control" {
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
        let command = parsed
            .get("command")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let value = parsed.get("value").cloned();
        let _ = state.app.emit(
            "echo-connect://remote-command",
            ConnectRemoteCommandEvent {
                command,
                value,
                from_device_id: client_peer.device_id,
                from_device_name: client_peer.device_name,
            },
        );
        return send_json(&mut stream, 200, &serde_json::json!({ "ok": true })).await;
    }

    if method == "POST" && path == "/api/v1/handoff/push" {
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
        let _ = state.app.emit(
            "echo-connect://handoff-incoming",
            ConnectHandoffEvent {
                payload: parsed,
                from_device_id: client_peer.device_id,
                from_device_name: client_peer.device_name,
            },
        );
        return send_json(&mut stream, 200, &serde_json::json!({ "ok": true })).await;
    }

    if method == "POST" && path == "/api/v1/queue/insert-next" {
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
        let _ = state.app.emit(
            "echo-connect://queue-insert-next",
            ConnectHandoffEvent {
                payload: parsed,
                from_device_id: client_peer.device_id,
                from_device_name: client_peer.device_name,
            },
        );
        return send_json(&mut stream, 200, &serde_json::json!({ "ok": true })).await;
    }

    if method == "GET" && path == "/api/v1/handoff/pull" {
        let snap = state.live_snapshot();
        let _ = state.app.emit(
            "echo-connect://handoff-pulled",
            serde_json::json!({
                "toDeviceId": client_peer.device_id,
                "toDeviceName": client_peer.device_name,
            }),
        );
        return send_json(
            &mut stream,
            200,
            &serde_json::json!({
                "ok": true,
                "playback": snap,
            }),
        )
        .await;
    }

    if method == "GET" && path == "/api/v1/library/local" {
        let kw = query.get("q").map(String::as_str).unwrap_or("");
        let offset = query
            .get("offset")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(0);
        let limit = query
            .get("limit")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(200);
        let (tracks, total, total_size_bytes, lossless_count) =
            state.query_nas_library(kw, offset, limit);
        return send_json(
            &mut stream,
            200,
            &serde_json::json!({
                "ok": true,
                "total": total,
                "totalSizeBytes": total_size_bytes,
                "losslessCount": lossless_count,
                "tracks": tracks,
            }),
        )
        .await;
    }

    if method == "GET" && path == "/api/v1/library/cover" {
        let track_id = query.get("id").map(String::as_str).unwrap_or("");
        let Some(entry) = state.get_nas_track(track_id) else {
            return send_json(
                &mut stream,
                404,
                &serde_json::json!({ "ok": false, "error": "曲目不存在" }),
            )
            .await;
        };
        let data_url = load_nas_cover_data_url(&entry);
        return send_json(
            &mut stream,
            200,
            &serde_json::json!({
                "ok": true,
                "dataUrl": data_url.unwrap_or_default(),
            }),
        )
        .await;
    }

    if (method == "GET" || method == "HEAD") && path == "/api/v1/stream/local" {
        let track_id = query.get("id").map(String::as_str).unwrap_or("");
        let Some(entry) = state.get_nas_track(track_id) else {
            return send_json(
                &mut stream,
                404,
                &serde_json::json!({ "ok": false, "error": "NAS 曲目不存在或已移除" }),
            )
            .await;
        };
        if !entry.file_path.is_file() {
            return send_json(
                &mut stream,
                404,
                &serde_json::json!({ "ok": false, "error": "電腦本地音訊檔案已被移動或刪除" }),
            )
            .await;
        }
        let range_hdr = headers.get("range").map(String::as_str);
        return stream_local_audio_file(
            &mut stream,
            &entry.file_path,
            &entry.meta.mime_type,
            range_hdr,
            method == "HEAD",
        )
        .await;
    }

    if method == "POST" && path == "/api/v1/sync/stats" {
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
        let _ = state.app.emit(
            "echo-connect://stats-merge",
            ConnectHandoffEvent {
                payload: parsed,
                from_device_id: client_peer.device_id,
                from_device_name: client_peer.device_name,
            },
        );
        let pc_stats = state
            .snapshot
            .lock()
            .map(|g| g.stats_json.clone())
            .unwrap_or_default();
        return send_json(
            &mut stream,
            200,
            &serde_json::json!({
                "ok": true,
                "statsJson": pc_stats,
            }),
        )
        .await;
    }

    if method == "POST" && path == "/api/v1/transfer/track" {
        let raw_name = headers
            .get("x-file-name")
            .or_else(|| headers.get("x-melune-filename"))
            .map(|s| url_decode_simple(s.trim()))
            .filter(|s| !s.is_empty())
            .or_else(|| query.get("name").cloned())
            .unwrap_or_else(|| format!("track_{}.flac", now_ms()));
        let auto_play = query
            .get("autoPlay")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        let safe = sanitize_file_name(&raw_name);
        let final_name = if safe.is_empty() {
            format!("track_{}.flac", now_ms())
        } else {
            safe
        };
        let _ = fs::create_dir_all(&state.transfer_dir);
        let dest = state.transfer_dir.join(&final_name);
        if fs::write(&dest, &body).is_ok() {
            let ev = ConnectTrackReceivedEvent {
                file_name: final_name,
                path: dest.to_string_lossy().to_string(),
                size_bytes: body.len() as u64,
                from_device_name: client_peer.device_name,
                auto_play,
            };
            let _ = state.app.emit("echo-connect://track-received", &ev);
            return send_json(&mut stream, 200, &serde_json::json!({ "ok": true, "file": ev }))
                .await;
        }
        return send_json(
            &mut stream,
            500,
            &serde_json::json!({ "ok": false, "error": "寫入音訊檔案失敗" }),
        )
        .await;
    }

    send_json(
        &mut stream,
        404,
        &serde_json::json!({ "ok": false, "error": "Not Found" }),
    )
    .await
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn parse_query_map(q: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            map.insert(k.to_string(), url_decode_simple(v));
        }
    }
    map
}

fn url_decode_simple(input: &str) -> String {
    url::form_urlencoded::parse(format!("x={input}").as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| input.to_string())
}

async fn send_json(
    stream: &mut TcpStream,
    status: u16,
    val: &serde_json::Value,
) -> Result<(), String> {
    let bytes = serde_json::to_vec(val).unwrap_or_else(|_| b"{}".to_vec());
    send_response(stream, status, "application/json; charset=utf-8", &bytes).await
}

async fn send_response(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> Result<(), String> {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        _ => "Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type, Authorization, X-File-Name, X-Melune-Filename, X-Melune-Host-Port, X-Melune-Host-Device-Id, X-Melune-Host-Device-Name, X-Melune-Host-Platform, X-Melune-Account-Fp, X-Melune-Host-Pin, X-Melune-Client-Playback\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await.map_err(|e| e.to_string())?;
    if !body.is_empty() {
        stream.write_all(body).await.map_err(|e| e.to_string())?;
    }
    let _ = stream.flush().await;
    Ok(())
}

/// Zero-install Apple Music Liquid Glass mobile Web Remote served directly by PC Rust server.
fn build_web_remote_html(state: &ConnectState) -> String {
    let dev_name = state
        .device_name
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "MIYIN PC".to_string());
    format!(
        r##"<!doctype html>
<html lang="zh-TW">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
<title>迷音接力 · {dev_name}</title>
<style>
:root{{--bg:#08090d;--card:rgba(255,255,255,.07);--border:rgba(255,255,255,.11);--accent:#6b96ff;--fg:#fff;--sub:rgba(255,255,255,.62)}}
*{{box-sizing:border-box;-webkit-tap-highlight-color:transparent}}
body{{margin:0;min-height:100vh;background:radial-gradient(circle at 20% 0%,#1c2e6b 0%,#08090d 55%);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","PingFang TC",sans-serif;display:flex;justify-content:center;padding:20px}}
.app{{width:100%;max-width:420px;display:flex;flex-direction:column;gap:16px}}
.card{{background:var(--card);border:1px solid var(--border);backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);border-radius:24px;padding:18px}}
.top{{display:flex;align-items:center;justify-content:space-between;font-size:13px;color:var(--sub)}}
.dot{{width:8px;height:8px;border-radius:99px;background:#34c759;display:inline-block;margin-right:6px}}
.cover-wrap{{width:220px;height:220px;margin:10px auto;border-radius:20px;overflow:hidden;box-shadow:0 20px 44px rgba(0,0,0,.48);background:rgba(255,255,255,.06);display:flex;align-items:center;justify-content:center}}
.cover-wrap img{{width:100%;height:100%;object-fit:cover}}
.title{{text-align:center;font-size:20px;font-weight:700;margin:8px 0 4px}}
.artist{{text-align:center;font-size:13px;color:var(--sub)}}
.lyric{{text-align:center;font-size:13px;color:var(--accent);min-height:22px;margin-top:10px}}
.controls{{display:flex;align-items:center;justify-content:center;gap:22px;margin-top:14px}}
button{{border:0;background:rgba(255,255,255,.1);color:#fff;border-radius:99px;cursor:pointer;font-weight:600;transition:transform .12s}}
button:active{{transform:scale(.93)}}
.btn-sm{{width:46px;height:46px;font-size:18px}}
.btn-play{{width:62px;height:62px;background:#fff;color:#0b0d14;font-size:22px}}
input[type=range]{{width:100%;accent-color:var(--accent);margin-top:10px}}
.row{{display:flex;align-items:center;justify-content:space-between;font-size:12px;color:var(--sub)}}
.pin-box{{display:flex;gap:8px;margin-top:10px}}
.pin-box input{{flex:1;padding:12px 14px;border-radius:14px;border:1px solid var(--border);background:rgba(0,0,0,.35);color:#fff;font-size:16px;text-align:center;letter-spacing:4px}}
.pin-box button{{padding:0 18px;border-radius:14px;background:var(--accent)}}
</style>
</head>
<body>
<div class="app">
  <div class="top">
    <span><i class="dot"></i>{dev_name}</span>
    <span id="qBadge">MIYIN Connect</span>
  </div>
  <div id="pairCard" class="card" style="display:none">
    <div style="font-weight:700;font-size:16px">輸入 6 位配對碼連線電腦</div>
    <div style="font-size:12px;color:var(--sub);margin-top:4px">配對一次後本機瀏覽器自動記住</div>
    <div class="pin-box">
      <input id="pinInput" maxlength="6" placeholder="6 位數字"/>
      <button onclick="pairNow()">連線</button>
    </div>
    <div id="pairErr" style="color:#ff5c7c;font-size:12px;margin-top:8px"></div>
  </div>
  <div id="remoteCard" class="card" style="display:none">
    <div class="cover-wrap"><img id="cover" referrerpolicy="no-referrer" alt=""/></div>
    <div class="title" id="title">等待播放</div>
    <div class="artist" id="artist">迷音 · MIYIN</div>
    <div class="lyric" id="lyric"></div>
    <input id="seek" type="range" min="0" max="1000" value="0" onchange="doSeek(this.value)"/>
    <div class="row"><span id="tCur">0:00</span><span id="tDur">0:00</span></div>
    <div class="controls">
      <button class="btn-sm" onclick="sendCmd('previous')">⏮</button>
      <button class="btn-play" id="playBtn" onclick="sendCmd('toggle')">▶</button>
      <button class="btn-sm" onclick="sendCmd('next')">⏭</button>
      <button class="btn-sm" id="favBtn" onclick="sendCmd('favorite')">♡</button>
    </div>
    <div class="row" style="margin-top:16px"><span>電腦音量</span><span id="volTxt">100%</span></div>
    <input id="vol" type="range" min="0" max="100" value="100" oninput="setVol(this.value)"/>
  </div>
</div>
<script>
const params=new URLSearchParams(location.search);
let token=localStorage.getItem('melune_remote_token')||'';
let durMs=0;
async function pairNow(autoPin){{
  const pin=(autoPin||document.getElementById('pinInput').value||'').trim();
  if(!pin)return;
  const r=await fetch('/api/v1/auth/pair',{{method:'POST',headers:{{'Content-Type':'application/json'}},body:JSON.stringify({{pin,clientDeviceId:'web-'+navigator.userAgent.slice(0,16),clientDeviceName:'手機網頁遙控',platform:'web'}})}}).then(x=>x.json()).catch(()=>({{ok:false}}));
  if(r.ok&&r.token){{token=r.token;localStorage.setItem('melune_remote_token',token);showRemote();}}
  else{{document.getElementById('pairCard').style.display='block';document.getElementById('pairErr').textContent=r.error||'配對失敗';}}
}}
function showRemote(){{document.getElementById('pairCard').style.display='none';document.getElementById('remoteCard').style.display='block';poll();}}
function fmt(ms){{const s=Math.max(0,Math.floor(ms/1000));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0')}}
async function poll(){{
  if(!token)return;
  const r=await fetch('/api/v1/status',{{headers:{{Authorization:'Bearer '+token}}}});
  if(r.status===401){{token='';localStorage.removeItem('melune_remote_token');document.getElementById('remoteCard').style.display='none';document.getElementById('pairCard').style.display='block';return;}}
  const d=await r.json();const p=d.playback||{{}};
  document.getElementById('title').textContent=p.title||'等待播放';
  document.getElementById('artist').textContent=p.artist||'迷音 · MIYIN';
  document.getElementById('lyric').textContent=p.lyricLine||'';
  document.getElementById('qBadge').textContent=p.qualityLabel||'MIYIN Connect';
  if(p.coverUrl)document.getElementById('cover').src=p.coverUrl;
  document.getElementById('playBtn').textContent=p.isPlaying?'⏸':'▶';
  document.getElementById('favBtn').textContent=p.isFavorite?'♥':'♡';
  durMs=p.durationMs||0;
  document.getElementById('tCur').textContent=fmt(p.positionMs||0);
  document.getElementById('tDur').textContent=fmt(durMs);
  if(durMs>0)document.getElementById('seek').value=Math.round(((p.positionMs||0)/durMs)*1000);
  const vPct=Math.round((p.volume??1)*100);
  document.getElementById('vol').value=vPct;document.getElementById('volTxt').textContent=vPct+'%';
}}
async function sendCmd(command,value){{
  if(!token)return;
  await fetch('/api/v1/control',{{method:'POST',headers:{{'Content-Type':'application/json',Authorization:'Bearer '+token}},body:JSON.stringify({{command,value}})}});
  setTimeout(poll,180);
}}
function doSeek(v){{if(durMs>0)sendCmd('seek',Math.round((Number(v)/1000)*durMs));}}
function setVol(v){{document.getElementById('volTxt').textContent=v+'%';sendCmd('volume',Number(v)/100);}}
if(params.get('pin')){{pairNow(params.get('pin'));}}
else if(token){{showRemote();}}
else{{document.getElementById('pairCard').style.display='block';}}
setInterval(poll,1200);
</script>
</body>
</html>"##
    )
}

#[tauri::command]
pub fn echo_connect_get_info(connect: State<'_, Arc<ConnectState>>) -> ConnectServerInfo {
    connect.info()
}

#[tauri::command]
pub fn echo_connect_set_account_secret(connect: State<'_, Arc<ConnectState>>, secret: String) {
    connect.set_account_secret(secret);
}

#[tauri::command]
pub fn echo_connect_set_discovery(connect: State<'_, Arc<ConnectState>>, enabled: bool) -> ConnectServerInfo {
    if enabled {
        ConnectState::ensure_started(connect.inner());
    }
    connect.set_discovery_enabled(enabled);
    connect.info()
}

#[tauri::command]
pub fn echo_connect_set_device_name(connect: State<'_, Arc<ConnectState>>, name: String) -> ConnectServerInfo {
    connect.set_device_name(name);
    connect.info()
}

#[tauri::command]
pub fn echo_connect_rotate_pin(connect: State<'_, Arc<ConnectState>>) -> ConnectServerInfo {
    let _ = connect.rotate_pin();
    connect.info()
}

#[tauri::command]
pub fn echo_connect_update_snapshot(
    connect: State<'_, Arc<ConnectState>>,
    snapshot: ConnectPlaybackSnapshot,
) {
    connect.update_snapshot(snapshot);
}

#[tauri::command]
pub fn echo_connect_sync_local_library(
    connect: State<'_, Arc<ConnectState>>,
    tracks: Vec<ConnectNasTrackInput>,
) -> ConnectServerInfo {
    connect.sync_local_library(tracks);
    connect.info()
}

#[tauri::command]
pub fn echo_connect_disconnect_client(
    connect: State<'_, Arc<ConnectState>>,
    device_id: String,
) -> ConnectServerInfo {
    let _ = connect.disconnect_client_by_id(&device_id);
    connect.info()
}

/// Streams a local audio file (FLAC/DSD/MP3/etc.) directly from disk to a peer MIYIN device
/// over raw HTTP/1.1 TCP in 64 KB chunks (zero WebView Base64 overhead, constant memory).
#[tauri::command]
pub async fn echo_connect_send_local_track(
    file_path: String,
    file_name: String,
    host_ip: String,
    port: u16,
    token: String,
    auto_play: Option<bool>,
) -> Result<serde_json::Value, String> {
    let path = normalize_local_audio_path(&file_path);
    if !path.is_file() {
        return Err("本地音訊檔案不存在或無法讀取".to_string());
    }
    let safe_name = sanitize_file_name(
        if file_name.trim().is_empty() {
            path.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("track.audio")
        } else {
            file_name.trim()
        },
    );
    let mut file = tokio::fs::File::open(&path)
        .await
        .map_err(|e| format!("開啟本地音訊失敗: {e}"))?;
    let file_size = file
        .metadata()
        .await
        .map_err(|e| e.to_string())?
        .len();
    if file_size == 0 || file_size > 256 * 1024 * 1024 {
        return Err("音訊檔案為空或超過 256 MB 區域網傳輸上限".to_string());
    }

    let addr = format!("{}:{}", host_ip.trim(), port);
    let mut stream = tokio::time::timeout(Duration::from_secs(8), TcpStream::connect(&addr))
        .await
        .map_err(|_| "連線遠端裝置超時".to_string())?
        .map_err(|e| format!("無法連線到遠端裝置 ({addr}): {e}"))?;

    let encoded_name = percent_encode_query(&safe_name);
    let auto_flag = if auto_play.unwrap_or(false) { "1" } else { "0" };
    let head = format!(
        "POST /api/v1/transfer/track?name={encoded_name}&autoPlay={auto_flag} HTTP/1.1\r\n\
         Host: {addr}\r\n\
         Authorization: Bearer {}\r\n\
         Content-Type: application/octet-stream\r\n\
         X-File-Name: {encoded_name}\r\n\
         Content-Length: {file_size}\r\n\
         Connection: close\r\n\r\n",
        token.trim()
    );
    stream
        .write_all(head.as_bytes())
        .await
        .map_err(|e| format!("傳送請求頭失敗: {e}"))?;

    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .await
            .map_err(|e| format!("讀取本地檔案失敗: {e}"))?;
        if n == 0 {
            break;
        }
        stream
            .write_all(&buf[..n])
            .await
            .map_err(|e| format!("寫入遠端裝置失敗: {e}"))?;
    }
    let _ = stream.flush().await;

    let mut resp_buf = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(15), stream.read_to_end(&mut resp_buf)).await;
    let resp_text = String::from_utf8_lossy(&resp_buf);
    let status_code = resp_text
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    let body_part = resp_text
        .split_once("\r\n\r\n")
        .map(|(_, b)| b.trim())
        .unwrap_or("{}");
    if status_code == 200 {
        let parsed = serde_json::from_str::<serde_json::Value>(body_part).unwrap_or_else(|_| {
            serde_json::json!({ "ok": true, "fileName": safe_name, "sizeBytes": file_size })
        });
        Ok(parsed)
    } else {
        let err_msg = serde_json::from_str::<serde_json::Value>(body_part)
            .ok()
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(|s| s.to_string()))
            .unwrap_or_else(|| format!("遠端接收失敗 (HTTP {status_code})"));
        Err(err_msg)
    }
}

fn percent_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.as_bytes() {
        let ch = *b as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub fn is_lossless_format(fmt: &str) -> bool {
    matches!(
        fmt.trim().to_uppercase().as_str(),
        "FLAC" | "WAV" | "ALAC" | "DSF" | "DFF" | "DSD" | "AIFF"
    )
}

/// Real-time playback position extrapolation so pulling from PC captures the exact beat at pull time.
pub fn compute_live_snapshot(
    snap: &ConnectPlaybackSnapshot,
    updated_at_ms: u64,
    current_now_ms: u64,
) -> ConnectPlaybackSnapshot {
    let mut out = snap.clone();
    out.updated_at_ms = updated_at_ms;
    if snap.is_playing && updated_at_ms > 0 && current_now_ms >= updated_at_ms {
        let elapsed = current_now_ms.saturating_sub(updated_at_ms).min(2500);
        let live_pos = snap.position_ms.saturating_add(elapsed);
        out.position_ms = if snap.duration_ms > 0 {
            live_pos.min(snap.duration_ms)
        } else {
            live_pos
        };
    }
    out
}

/// RFC 7233 single-range byte parser: returns `Some((start, end_inclusive, is_partial))` or `None` if 416.
pub fn parse_http_range_header(
    range_header: Option<&str>,
    file_size: u64,
) -> Option<(u64, u64, bool)> {
    if file_size == 0 {
        return None;
    }
    let Some(raw) = range_header.map(str::trim).filter(|s| !s.is_empty()) else {
        return Some((0, file_size - 1, false));
    };
    let spec = raw
        .strip_prefix("bytes=")
        .or_else(|| raw.strip_prefix("BYTES="))?
        .split(',')
        .next()?
        .trim();
    let (start_str, end_str) = spec.split_once('-')?;
    if start_str.is_empty() {
        let suffix = end_str.trim().parse::<u64>().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = file_size.saturating_sub(suffix);
        return Some((start, file_size - 1, true));
    }
    let start = start_str.trim().parse::<u64>().ok()?;
    if start >= file_size {
        return None;
    }
    let end = if end_str.trim().is_empty() {
        file_size - 1
    } else {
        end_str.trim().parse::<u64>().ok()?.min(file_size - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end, true))
}

fn load_nas_cover_data_url(entry: &NasTrackEntry) -> Option<String> {
    if let Some(ref cached) = entry.cover_data_url {
        if !cached.is_empty() {
            return Some(cached.clone());
        }
    }
    if let Some(ref cp) = entry.cover_file_path {
        if let Some(url) = read_cover_file_as_data_url(cp) {
            return Some(url);
        }
    }
    // Extract embedded tag artwork directly for tracks without a cached sidecar cover (<= 1.5MB)
    let tagged = Probe::open(&entry.file_path).ok()?.read().ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    let pic = tag.pictures().first()?;
    let bytes = pic.data();
    if bytes.is_empty() || bytes.len() > 1536 * 1024 {
        return None;
    }
    let mime = pic
        .mime_type()
        .map(|m| m.as_str())
        .unwrap_or("image/jpeg");
    Some(format!("data:{mime};base64,{}", BASE64.encode(bytes)))
}

async fn stream_local_audio_file(
    stream: &mut TcpStream,
    file_path: &PathBuf,
    mime_type: &str,
    range_header: Option<&str>,
    head_only: bool,
) -> Result<(), String> {
    let mut file = tokio::fs::File::open(file_path)
        .await
        .map_err(|e| format!("無法開啟本地音訊檔案: {e}"))?;
    let file_size = file
        .metadata()
        .await
        .map_err(|e| e.to_string())?
        .len();

    let Some((start, end, is_partial)) = parse_http_range_header(range_header, file_size) else {
        let head = format!(
            "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{file_size}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        stream.write_all(head.as_bytes()).await.map_err(|e| e.to_string())?;
        return Ok(());
    };

    let content_len = end - start + 1;
    let status_line = if is_partial {
        "HTTP/1.1 206 Partial Content"
    } else {
        "HTTP/1.1 200 OK"
    };
    let mut head = format!(
        "{status_line}\r\nContent-Type: {mime_type}\r\nAccept-Ranges: bytes\r\nContent-Length: {content_len}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\n"
    );
    if is_partial {
        head.push_str(&format!("Content-Range: bytes {start}-{end}/{file_size}\r\n"));
    }
    head.push_str("Connection: close\r\n\r\n");

    stream
        .write_all(head.as_bytes())
        .await
        .map_err(|e| e.to_string())?;

    if head_only {
        let _ = stream.flush().await;
        return Ok(());
    }

    if start > 0 {
        file.seek(SeekFrom::Start(start))
            .await
            .map_err(|e| e.to_string())?;
    }

    let mut remaining = content_len;
    let mut buf = vec![0u8; 64 * 1024];
    while remaining > 0 {
        let to_read = (remaining as usize).min(buf.len());
        let n = file.read(&mut buf[..to_read]).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        stream
            .write_all(&buf[..n])
            .await
            .map_err(|e| e.to_string())?;
        remaining = remaining.saturating_sub(n as u64);
    }
    let _ = stream.flush().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc2104_hmac_sha256_matches_standard_vector() {
        // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            hex::encode(mac),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn same_account_fingerprint_and_proof_reject_mismatch() {
        let secret_a = "user-1087331685:melune-connect-v1";
        let secret_b = "user-9999999999:melune-connect-v1";
        assert_ne!(
            compute_account_fingerprint(secret_a),
            compute_account_fingerprint(secret_b)
        );
        let p_valid = compute_auto_auth_proof(secret_a, "nonce_abc", "phone_1");
        let p_forged = compute_auto_auth_proof(secret_b, "nonce_abc", "phone_1");
        assert!(constant_time_eq(p_valid.as_bytes(), p_valid.as_bytes()));
        assert!(!constant_time_eq(p_valid.as_bytes(), p_forged.as_bytes()));
    }

    #[test]
    fn live_snapshot_extrapolates_only_when_playing_and_clamps_to_duration() {
        let mut snap = ConnectPlaybackSnapshot::default();
        snap.is_playing = true;
        snap.position_ms = 60_000;
        snap.duration_ms = 61_200;

        let live = compute_live_snapshot(&snap, 10_000, 10_950);
        assert_eq!(live.position_ms, 60_950);

        // Clamps to duration_ms
        let clamped = compute_live_snapshot(&snap, 10_000, 12_000);
        assert_eq!(clamped.position_ms, 61_200);

        // Paused snapshot must NEVER drift
        snap.is_playing = false;
        let paused = compute_live_snapshot(&snap, 10_000, 11_500);
        assert_eq!(paused.position_ms, 60_000);
    }

    #[test]
    fn http_range_parser_handles_open_ended_closed_suffix_and_invalid() {
        assert_eq!(parse_http_range_header(None, 1000), Some((0, 999, false)));
        assert_eq!(
            parse_http_range_header(Some("bytes=0-499"), 1000),
            Some((0, 499, true))
        );
        assert_eq!(
            parse_http_range_header(Some("bytes=500-"), 1000),
            Some((500, 999, true))
        );
        assert_eq!(
            parse_http_range_header(Some("bytes=-200"), 1000),
            Some((800, 999, true))
        );
        assert_eq!(
            parse_http_range_header(Some("bytes=200-5000"), 1000),
            Some((200, 999, true))
        );
        assert_eq!(parse_http_range_header(Some("bytes=1000-"), 1000), None);
        assert_eq!(parse_http_range_header(Some("bytes=600-400"), 1000), None);
        assert_eq!(parse_http_range_header(None, 0), None);
    }

    #[test]
    fn lossless_format_detection_covers_dsd_and_flac() {
        assert!(is_lossless_format("dsf"));
        assert!(is_lossless_format("DFF"));
        assert!(is_lossless_format("flac"));
        assert!(!is_lossless_format("mp3"));
    }

    #[test]
    fn normalize_local_audio_path_strips_file_uri_and_decodes_cjk() {
        assert_eq!(
            normalize_local_audio_path("file://C:/Users/15907/Music/晴天.flac"),
            PathBuf::from("C:/Users/15907/Music/晴天.flac")
        );
        assert_eq!(
            normalize_local_audio_path("file:///D:/Audio/My%20Track.dsf"),
            PathBuf::from("D:/Audio/My Track.dsf")
        );
        assert_eq!(
            normalize_local_audio_path(r"C:\Music\Beyond\舊日的足跡.flac"),
            PathBuf::from(r"C:\Music\Beyond\舊日的足跡.flac")
        );
    }

    #[test]
    fn persisted_connect_store_roundtrips_device_id_pin_and_tokens() {
        let tmp_path = std::env::temp_dir().join(format!("melune_connect_test_{}.json", now_ms()));
        let mut tokens = HashMap::new();
        tokens.insert(
            "tok_abc123".to_string(),
            ConnectPeerInfo {
                device_id: "mobile-01".to_string(),
                device_name: "迷音手機版".to_string(),
                platform: "android".to_string(),
                host_ip: "10.70.161.100".to_string(),
                port: 0,
                account_fp: "fp123".to_string(),
                paired: true,
                last_seen_ms: 1_700_000_000_000,
                online: true,
                playback_hint: None,
                reverse_pin: None,
            },
        );
        let store = PersistedConnectStore {
            device_id: "pc-fixed-001".to_string(),
            device_name: "HAYDEN · 迷音 PC".to_string(),
            pin: "654321".to_string(),
            authorized_tokens: tokens,
        };
        save_persisted_connect_store(&tmp_path, &store).expect("save store");
        let loaded = load_persisted_connect_store(&tmp_path).expect("load store");
        let _ = fs::remove_file(&tmp_path);
        assert_eq!(loaded.device_id, "pc-fixed-001");
        assert_eq!(loaded.pin, "654321");
        assert!(loaded.authorized_tokens.contains_key("tok_abc123"));
        assert_eq!(loaded.authorized_tokens["tok_abc123"].device_id, "mobile-01");
    }

    #[test]
    fn tcp_reverse_presence_parses_host_port_pin_and_base64_playback_hint() {
        let hint = ConnectClientPlaybackHint {
            title: "晴天".to_string(),
            artist: "周杰倫".to_string(),
            cover_url: "https://img.example/cover.jpg".to_string(),
            is_playing: false,
            position_ms: 82_000,
            duration_ms: 269_000,
            paused_at_ms: 1_700_000_050_000,
            updated_at_ms: 1_700_000_055_000,
        };
        let hint_b64 = BASE64.encode(serde_json::to_vec(&hint).unwrap());
        let mut headers = HashMap::new();
        headers.insert("x-melune-host-port".to_string(), "43828".to_string());
        headers.insert("x-melune-host-device-id".to_string(), "phone-99aabbcc".to_string());
        headers.insert("x-melune-host-device-name".to_string(), "%E5%BC%A5%E9%9F%B3%E6%89%8B%E6%9C%BA".to_string());
        headers.insert("x-melune-host-platform".to_string(), "android-phone".to_string());
        headers.insert("x-melune-account-fp".to_string(), "fp_abcdef123456".to_string());
        headers.insert("x-melune-host-pin".to_string(), "246810".to_string());
        headers.insert("x-melune-client-playback".to_string(), hint_b64);

        let (beacon, parsed_hint, rev_pin) = parse_client_reverse_presence(
            &headers,
            None,
            "::ffff:192.168.1.42",
            None,
            "pc-self-001",
            1_700_000_060_000,
        );
        let b = beacon.expect("expected reverse beacon");
        assert_eq!(b.device_id, "phone-99aabbcc");
        assert_eq!(b.device_name, "迷音手機");
        assert_eq!(b.host_ip, "192.168.1.42");
        assert_eq!(b.port, 43828);
        assert_eq!(b.account_fp, "fp_abcdef123456");
        assert_eq!(rev_pin.as_deref(), Some("246810"));
        let ph = parsed_hint.expect("expected playback hint");
        assert_eq!(ph.title, "晴天");
        assert_eq!(ph.artist, "周杰倫");
        assert_eq!(ph.position_ms, 82_000);
    }
}
