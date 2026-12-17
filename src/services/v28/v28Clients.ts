/**
 * v2.8 網路客戶端：OpenSubsonic/Navidrome、Dropbox、Shoutcast。
 * 所有連線都只在使用者主動填入設定或點選瀏覽/播放時發生；
 * 本地播放零聯網守衛不受影響。SMB/FTP 瀏覽與串流在原生層
 * （SmbFtpDataSources），UPnP/Chromecast 投放亦在原生層。
 */
import { nativeHttpRequest } from '@/native/echoHttp';
import {
  parseDropboxList,
  parseDropboxTemporaryLink,
  parseDropboxToken,
  parsePlsStreamUrl,
  parseShoutcastGenres,
  parseShoutcastStations,
  parseSubsonicAlbumList,
  parseSubsonicAlbumSongs,
  parseSubsonicArtistAlbums,
  parseSubsonicArtists,
  parseSubsonicPlaylistSongs,
  parseSubsonicPlaylists,
  parseSubsonicSearch,
  shoutcastDirectoryUrl,
  shoutcastTuneUrl,
  subsonicApiUrl,
  type DropboxOptions,
  type DropboxTokenResult,
  type RemoteFileEntry,
  type ShoutcastStation,
  type SubsonicAlbum,
  type SubsonicArtist,
  type SubsonicOptions,
  type SubsonicPlaylist,
  type SubsonicSearchResult,
  type SubsonicSong,
} from './v28Core';

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await nativeHttpRequest({ method: 'GET', url, headers });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`請求失敗（HTTP ${res.status}）`);
  }
  try {
    return JSON.parse(res.body || '{}') as unknown;
  } catch {
    throw new Error('伺服器回應無法解析');
  }
}

// ---------------------------------------------------------------------------
// OpenSubsonic / Navidrome
// ---------------------------------------------------------------------------

export async function subsonicPing(opts: SubsonicOptions): Promise<void> {
  const json = await getJson(subsonicApiUrl(opts, 'ping'));
  const root = (json as Record<string, unknown>)['subsonic-response'] as
    | Record<string, unknown>
    | undefined;
  if (!root || root.status !== 'ok') {
    const error = (root?.error ?? {}) as Record<string, unknown>;
    if (Number(error.code) === 40) throw new Error('認證失敗，請檢查帳號密碼');
    throw new Error(String(error.message || '無法連接伺服器'));
  }
}

export async function subsonicArtists(opts: SubsonicOptions): Promise<SubsonicArtist[]> {
  return parseSubsonicArtists(await getJson(subsonicApiUrl(opts, 'getArtists')));
}

export async function subsonicArtistAlbums(
  opts: SubsonicOptions,
  artistId: string,
): Promise<SubsonicAlbum[]> {
  return parseSubsonicArtistAlbums(
    await getJson(subsonicApiUrl(opts, 'getArtist', { id: artistId })),
  );
}

export async function subsonicAlbumSongs(
  opts: SubsonicOptions,
  albumId: string,
): Promise<SubsonicSong[]> {
  return parseSubsonicAlbumSongs(await getJson(subsonicApiUrl(opts, 'getAlbum', { id: albumId })));
}

export async function subsonicRecentAlbums(opts: SubsonicOptions): Promise<SubsonicAlbum[]> {
  return parseSubsonicAlbumList(
    await getJson(subsonicApiUrl(opts, 'getAlbumList2', { type: 'newest', size: 100 })),
  );
}

export async function subsonicPlaylists(opts: SubsonicOptions): Promise<SubsonicPlaylist[]> {
  return parseSubsonicPlaylists(await getJson(subsonicApiUrl(opts, 'getPlaylists')));
}

export async function subsonicPlaylistSongs(
  opts: SubsonicOptions,
  playlistId: string,
): Promise<SubsonicSong[]> {
  return parseSubsonicPlaylistSongs(
    await getJson(subsonicApiUrl(opts, 'getPlaylist', { id: playlistId })),
  );
}

export async function subsonicSearch(
  opts: SubsonicOptions,
  query: string,
): Promise<SubsonicSearchResult> {
  return parseSubsonicSearch(
    await getJson(
      subsonicApiUrl(opts, 'search3', {
        query,
        artistCount: 50,
        albumCount: 50,
        songCount: 100,
      }),
    ),
  );
}

// ---------------------------------------------------------------------------
// Dropbox（OAuth authorization code；App key 由使用者填入）
// ---------------------------------------------------------------------------

function formEncode(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

/** 以授權碼換 access/refresh token（密碼不涉及，App key 為 client_id）。 */
export async function dropboxExchangeCode(
  appKey: string,
  code: string,
): Promise<DropboxTokenResult> {
  const res = await nativeHttpRequest({
    method: 'POST',
    url: 'https://api.dropboxapi.com/oauth2/token',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formEncode({
      code: code.trim(),
      grant_type: 'authorization_code',
      client_id: appKey.trim(),
    }),
  });
  let json: unknown = {};
  try {
    json = JSON.parse(res.body || '{}') as unknown;
  } catch {
    throw new Error('Dropbox 回應無法解析');
  }
  if (res.status < 200 || res.status >= 300) {
    const root = json as Record<string, unknown>;
    throw new Error(String(root.error_description || root.error || `Dropbox 授權失敗（HTTP ${res.status}）`));
  }
  return parseDropboxToken(json);
}

/** 以 refresh token 換新的 access token。 */
export async function dropboxRefreshToken(
  appKey: string,
  refreshToken: string,
): Promise<DropboxTokenResult> {
  const res = await nativeHttpRequest({
    method: 'POST',
    url: 'https://api.dropboxapi.com/oauth2/token',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formEncode({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: appKey.trim(),
    }),
  });
  let json: unknown = {};
  try {
    json = JSON.parse(res.body || '{}') as unknown;
  } catch {
    throw new Error('Dropbox 回應無法解析');
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error('Dropbox 登入已失效，請重新授權');
  }
  const parsed = parseDropboxToken(json);
  return { ...parsed, refreshToken: parsed.refreshToken || refreshToken };
}

async function dropboxRpc(
  opts: DropboxOptions,
  endpoint: string,
  arg: Record<string, unknown>,
): Promise<unknown> {
  const res = await nativeHttpRequest({
    method: 'POST',
    url: `https://api.dropboxapi.com/2/${endpoint}`,
    headers: {
      Authorization: `Bearer ${opts.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(arg),
  });
  let json: unknown = {};
  try {
    json = JSON.parse(res.body || '{}') as unknown;
  } catch {
    throw new Error('Dropbox 回應無法解析');
  }
  if (res.status === 401) throw new Error('Dropbox 登入已失效，請重新授權');
  if (res.status < 200 || res.status >= 300) {
    const root = json as Record<string, unknown>;
    throw new Error(String(root.error_summary || `Dropbox 請求失敗（HTTP ${res.status}）`));
  }
  return json;
}

export async function dropboxListFolder(
  opts: DropboxOptions,
  path: string,
): Promise<RemoteFileEntry[]> {
  const json = await dropboxRpc(opts, 'files/list_folder', {
    path: path === '/' ? '' : path,
    recursive: false,
    include_media_info: false,
  });
  return parseDropboxList(json);
}

/** 取得 4 小時有效的 temporary link 作為串流 URL。 */
export async function dropboxTemporaryLink(
  opts: DropboxOptions,
  path: string,
): Promise<string> {
  const json = await dropboxRpc(opts, 'files/get_temporary_link', { path });
  return parseDropboxTemporaryLink(json);
}

export async function dropboxAccountName(opts: DropboxOptions): Promise<string> {
  const json = (await dropboxRpc(opts, 'users/get_current_account', {})) as Record<
    string,
    unknown
  >;
  const name = (json.name ?? {}) as Record<string, unknown>;
  return String(name.display_name || json.email || '');
}

// ---------------------------------------------------------------------------
// Shoutcast 目錄
// ---------------------------------------------------------------------------

export async function shoutcastTopStations(apiKey: string): Promise<ShoutcastStation[]> {
  return parseShoutcastStations(await getJson(shoutcastDirectoryUrl(apiKey, 'top500')));
}

export async function shoutcastSearchStations(
  apiKey: string,
  query: string,
): Promise<ShoutcastStation[]> {
  return parseShoutcastStations(await getJson(shoutcastDirectoryUrl(apiKey, 'search', query)));
}

export async function shoutcastGenres(apiKey: string): Promise<string[]> {
  return parseShoutcastGenres(await getJson(shoutcastDirectoryUrl(apiKey, 'genre')));
}

/** 調諧：取 tunein PLS 並解析出實際串流 URL。 */
export async function shoutcastTune(apiKey: string, stationId: string): Promise<string> {
  const res = await nativeHttpRequest({
    method: 'GET',
    url: shoutcastTuneUrl(apiKey, stationId),
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`電台調諧失敗（HTTP ${res.status}）`);
  }
  const url = parsePlsStreamUrl(res.body || '');
  if (!url) throw new Error('電台未回傳串流位址');
  return url;
}
