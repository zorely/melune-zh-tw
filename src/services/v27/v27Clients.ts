/**
 * v2.7 網路客戶端：Last.fm / WebDAV 瀏覽 / UPnP ContentDirectory。
 * 所有連線都只在使用者主動開啟功能、填入設定或點選瀏覽時發生；
 * 本地播放零聯網守衛不受影響。
 */
import { nativeHttpRequest } from '@/native/echoHttp';
import {
  basicAuthorizationHeader,
  digestAuthorizationHeader,
  lastFmNowPlayingParams,
  lastFmScrobbleParams,
  lastFmSignedParams,
  parseDigestChallenge,
  parseDidlLite,
  parseWebDavPropfind,
  upnpBrowseSoap,
  upnpSearchSoap,
  upnpTitleSearchCriteria,
  webDavPropfindBody,
  type LastFmOptions,
  type UpnpEntry,
  type WebDavEntry,
} from './v27Core';

const LASTFM_API_URL = 'https://ws.audioscrobbler.com/2.0/';

function formEncode(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

async function lastFmPost(
  params: Record<string, string>,
  opts: LastFmOptions,
): Promise<Record<string, unknown>> {
  const signed = lastFmSignedParams(params, opts.apiKey, opts.apiSecret);
  const res = await nativeHttpRequest({
    method: 'POST',
    url: LASTFM_API_URL,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formEncode(signed),
  });
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(res.body || '{}') as Record<string, unknown>;
  } catch {
    throw new Error('Last.fm 回應無法解析');
  }
  if (typeof parsed.error === 'number') {
    throw new Error(String(parsed.message || `Last.fm 錯誤 ${parsed.error}`));
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Last.fm HTTP ${res.status}`);
  }
  return parsed;
}

/**
 * auth.getMobileSession：以使用者帳密換 session key。
 * 密碼只用於這一次請求，不保存。
 */
export async function lastFmGetMobileSession(input: {
  apiKey: string;
  apiSecret: string;
  username: string;
  password: string;
}): Promise<string> {
  const res = await lastFmPost(
    {
      method: 'auth.getMobileSession',
      username: input.username,
      password: input.password,
    },
    {
      enabled: true,
      apiKey: input.apiKey,
      apiSecret: input.apiSecret,
      username: input.username,
      sessionKey: '',
      wifiOnly: true,
    },
  );
  const session = res.session as { key?: string } | undefined;
  const key = String(session?.key || '').trim();
  if (!key) throw new Error('Last.fm 未回傳 session key');
  return key;
}

export async function lastFmUpdateNowPlaying(
  opts: LastFmOptions,
  track: { artist: string; title: string; album?: string; durationSec?: number },
): Promise<void> {
  await lastFmPost(
    lastFmNowPlayingParams({
      artist: track.artist,
      track: track.title,
      album: track.album,
      durationSec: track.durationSec,
      sessionKey: opts.sessionKey,
    }),
    opts,
  );
}

export async function lastFmScrobble(
  opts: LastFmOptions,
  track: {
    artist: string;
    title: string;
    album?: string;
    durationSec?: number;
    startedAtSec: number;
  },
): Promise<void> {
  await lastFmPost(
    lastFmScrobbleParams({
      artist: track.artist,
      track: track.title,
      album: track.album,
      durationSec: track.durationSec,
      timestampSec: track.startedAtSec,
      sessionKey: opts.sessionKey,
    }),
    opts,
  );
}

// ---------------------------------------------------------------------------
// WebDAV 曲庫瀏覽
// ---------------------------------------------------------------------------

export interface WebDavBrowseConfig {
  baseUrl: string;
  username: string;
  password: string;
}

/**
 * PROPFIND Depth:1 瀏覽。先送 Basic（有帳號時），401 且帶 Digest
 * challenge 時改用 Digest 重送。
 */
export async function webDavBrowse(
  config: WebDavBrowseConfig,
  folderUrl: string,
): Promise<WebDavEntry[]> {
  const url = folderUrl || config.baseUrl;
  const headers: Record<string, string> = {
    Depth: '1',
    'Content-Type': 'application/xml; charset=utf-8',
  };
  if (config.username) {
    headers.Authorization = basicAuthorizationHeader(config.username, config.password);
  }
  let res = await nativeHttpRequest({
    method: 'PROPFIND',
    url,
    headers,
    body: webDavPropfindBody(),
  });
  if (res.status === 401 && config.username) {
    const challengeHeader =
      res.headers['www-authenticate'] || res.headers['WWW-Authenticate'] || '';
    const challenge = parseDigestChallenge(challengeHeader);
    if (challenge) {
      let uri = url;
      try {
        const parsed = new URL(url);
        uri = parsed.pathname + parsed.search;
      } catch {
        // 保持原值
      }
      res = await nativeHttpRequest({
        method: 'PROPFIND',
        url,
        headers: {
          ...headers,
          Authorization: digestAuthorizationHeader({
            username: config.username,
            password: config.password,
            method: 'PROPFIND',
            uri,
            challenge,
          }),
        },
        body: webDavPropfindBody(),
      });
    }
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error('WebDAV 認證失敗，請檢查帳號密碼');
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`WebDAV 瀏覽失敗（HTTP ${res.status}）`);
  }
  return parseWebDavPropfind(res.body || '', url);
}

/** 串流播放用的認證標頭（Basic；Digest 串流由播放器 401 後無法重送，UI 會提示）。 */
export function webDavStreamHeaders(config: WebDavBrowseConfig): Record<string, string> {
  if (!config.username) return {};
  return { Authorization: basicAuthorizationHeader(config.username, config.password) };
}

// ---------------------------------------------------------------------------
// UPnP ContentDirectory 瀏覽 / 搜尋
// ---------------------------------------------------------------------------

export async function upnpBrowse(
  controlUrl: string,
  objectId: string,
  startingIndex = 0,
  requestedCount = 200,
): Promise<UpnpEntry[]> {
  const res = await nativeHttpRequest({
    method: 'POST',
    url: controlUrl,
    headers: {
      'Content-Type': 'text/xml; charset="utf-8"',
      SOAPACTION: '"urn:schemas-upnp-org:service:ContentDirectory:1#Browse"',
    },
    body: upnpBrowseSoap(objectId, startingIndex, requestedCount),
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`UPnP 瀏覽失敗（HTTP ${res.status}）`);
  }
  return parseDidlLite(res.body || '');
}

export async function upnpSearch(
  controlUrl: string,
  containerId: string,
  keyword: string,
  startingIndex = 0,
  requestedCount = 200,
): Promise<UpnpEntry[]> {
  const res = await nativeHttpRequest({
    method: 'POST',
    url: controlUrl,
    headers: {
      'Content-Type': 'text/xml; charset="utf-8"',
      SOAPACTION: '"urn:schemas-upnp-org:service:ContentDirectory:1#Search"',
    },
    body: upnpSearchSoap(
      containerId,
      upnpTitleSearchCriteria(keyword),
      startingIndex,
      requestedCount,
    ),
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`UPnP 搜尋失敗（HTTP ${res.status}）`);
  }
  return parseDidlLite(res.body || '');
}
