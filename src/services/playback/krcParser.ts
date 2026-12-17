import pako from 'pako';
import { Buffer } from 'buffer';
import type { LyricLine, LyricWord, ParsedLyrics, Song } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { nativeHttpRequest } from '@/native/echoHttp';
import { echoSystem, type LocalLyricsResult } from '@/native/echoSystem';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { isLocalSong, logLocalOfflineBlock } from './localOfflineGuard';
import { isTtmlText, parseTtmlLyrics } from './ttmlParser';

// Standard KuGou KRC XOR decryption key (16 bytes)
const KRC_XOR_KEY = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];

/**
 * Decode Base64-encoded encrypted KuGou KRC payload -> UTF-8 KRC text
 */
export function decodeKrcBase64(base64Content: string): string {
  const raw = Buffer.from(base64Content.trim(), 'base64');
  // KRC starts with 4-byte magic header "krc1"
  if (raw.length < 5) return raw.toString('utf8');
  const isMagic = raw[0] === 0x6b && raw[1] === 0x72 && raw[2] === 0x63 && raw[3] === 0x31;
  if (!isMagic) {
    // Already plain text / LRC encoded in base64
    return raw.toString('utf8');
  }
  const decrypted = new Uint8Array(raw.length - 4);
  for (let i = 0; i < decrypted.length; i += 1) {
    decrypted[i] = raw[i + 4] ^ KRC_XOR_KEY[i % KRC_XOR_KEY.length];
  }
  const inflated = pako.inflate(decrypted);
  return Buffer.from(inflated).toString('utf8').replace(/^\uFEFF/, '');
}

interface KrcLanguageTrack {
  type: number; // 0 = romanization/transliteration, 1 = translation
  lyricContent: string[][];
}

function parseKrcLanguageHeader(krcText: string): { translations: string[]; romanizations: string[] } {
  const m = /\[language:([A-Za-z0-9+/=]+)\]/i.exec(krcText);
  if (!m) return { translations: [], romanizations: [] };
  try {
    const jsonStr = Buffer.from(m[1], 'base64').toString('utf8');
    const parsed = JSON.parse(jsonStr) as { content?: KrcLanguageTrack[] };
    const tracks = Array.isArray(parsed?.content) ? parsed.content : [];
    const translations: string[] = [];
    const romanizations: string[] = [];
    for (const track of tracks) {
      if (!Array.isArray(track?.lyricContent)) continue;
      if (track.type === 1) {
        for (const row of track.lyricContent) {
          translations.push(Array.isArray(row) ? row.join('').trim() : String(row || '').trim());
        }
      } else if (track.type === 0) {
        for (const row of track.lyricContent) {
          romanizations.push(Array.isArray(row) ? row.join(' ').trim() : String(row || '').trim());
        }
      }
    }
    return { translations, romanizations };
  } catch {
    return { translations: [], romanizations: [] };
  }
}

/**
 * Parse decoded KRC text into word-by-word LyricLine[] with translations
 */
export function parseKrcText(krcText: string): ParsedLyrics {
  const cleaned = String(krcText || '').replace(/^\uFEFF/, '');
  const { translations, romanizations } = parseKrcLanguageHeader(cleaned);
  const rawLines = cleaned.split(/\r?\n/);

  const lineRe = /^\[(\d+),(\d+)\](.*)$/;
  const wordRe = /<(\d+),(\d+),\d+>([^<]*)/g;

  const lines: LyricLine[] = [];
  let lyricIdx = 0;

  for (const raw of rawLines) {
    const m = lineRe.exec(raw.trim());
    if (!m) continue;
    const lineStart = Number(m[1]);
    const lineDur = Number(m[2]);
    const body = m[3] || '';

    const words: LyricWord[] = [];
    let fullText = '';
    wordRe.lastIndex = 0;
    let wm: RegExpExecArray | null;
    while ((wm = wordRe.exec(body)) !== null) {
      const wOffset = Number(wm[1]);
      const wDur = Number(wm[2]);
      const wText = wm[3] || '';
      if (wText.length > 0) {
        words.push({
          startMs: lineStart + wOffset,
          durationMs: Math.max(40, wDur),
          text: wText,
        });
        fullText += wText;
      }
    }

    const trimmedText = (fullText || body.replace(/<[^>]+>/g, '')).trim();
    const translation = translations[lyricIdx] || undefined;
    const romanization = romanizations[lyricIdx] || undefined;
    lyricIdx += 1;

    if (!trimmedText) continue;
    lines.push({
      startMs: lineStart,
      endMs: lineStart + Math.max(200, lineDur),
      text: trimmedText,
      translation: translation && translation !== '//' ? translation : undefined,
      romanization: romanization && romanization !== '//' ? romanization : undefined,
      words: words.length > 0 ? words : undefined,
    });
  }

  lines.sort((a, b) => a.startMs - b.startMs);
  return {
    lines,
    hasWordTiming: lines.some((l) => Boolean(l.words && l.words.length > 0)),
    hasTranslation: lines.some((l) => Boolean(l.translation)),
    hasRomanization: lines.some((l) => Boolean(l.romanization)),
    source: 'kugou-krc',
  };
}

/**
 * Parse standard LRC (supporting optional interleaved bilingual translation and romanization/transliteration tracks)
 */
export function parseLrcText(
  lrcText: string,
  translationLrc?: string,
  source: ParsedLyrics['source'] = 'kugou-lrc',
  romanizationLrc?: string,
): ParsedLyrics {
  const timeRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const entries = new Map<number, string[]>();
  const romaMap = new Map<number, string>();

  const parseTimestampedMap = (text: string, onEntry: (startMs: number, content: string) => void) => {
    for (const raw of String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const matches = [...raw.matchAll(timeRe)];
      if (!matches.length) continue;
      const content = raw.replace(timeRe, '').trim();
      if (!content || content === '//') continue;
      for (const m of matches) {
        const min = Number(m[1]) || 0;
        const sec = Number(m[2]) || 0;
        const ms = Number(String(m[3] || '0').padEnd(3, '0').slice(0, 3)) || 0;
        const startMs = min * 60000 + sec * 1000 + ms;
        onEntry(startMs, content);
      }
    }
  };

  parseTimestampedMap(lrcText, (startMs, content) => {
    const bucket = entries.get(startMs) ?? [];
    if (!bucket.includes(content)) bucket.push(content);
    entries.set(startMs, bucket);
  });
  if (translationLrc) {
    parseTimestampedMap(translationLrc, (startMs, content) => {
      const bucket = entries.get(startMs) ?? [];
      if (!bucket.includes(content)) bucket.push(content);
      entries.set(startMs, bucket);
    });
  }
  if (romanizationLrc) {
    parseTimestampedMap(romanizationLrc, (startMs, content) => {
      if (!romaMap.has(startMs)) romaMap.set(startMs, content);
    });
  }

  const sortedTimes = Array.from(entries.keys()).sort((a, b) => a - b);
  const lines: LyricLine[] = sortedTimes.map((startMs, idx) => {
    const texts = entries.get(startMs)!;
    const nextStart = sortedTimes[idx + 1] ?? startMs + 4000;
    const roma = romaMap.get(startMs);
    return {
      startMs,
      endMs: Math.max(startMs + 300, nextStart),
      text: texts[0],
      translation: texts.length > 1 ? texts[1] : undefined,
      romanization: roma && roma !== texts[0] ? roma : undefined,
    };
  });

  return {
    lines,
    hasWordTiming: false,
    hasTranslation: lines.some((l) => Boolean(l.translation)),
    hasRomanization: lines.some((l) => Boolean(l.romanization)),
    source,
  };
}

const LRC_TIMESTAMP_RE = /\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/;
const LRC_METADATA_RE = /^\[(?:ti|ar|al|by|offset|length|re|ve|id|hash|sign|qq|total|language)\s*:[^\]]*\]$/i;
// Enhanced-LRC per-word tags like <00:12.50>
const ENHANCED_LRC_WORD_TAG_RE = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

export function hasLrcTimestamps(text: string): boolean {
  return LRC_TIMESTAMP_RE.test(String(text || ''));
}

/**
 * Parse plain (untimed) lyrics text: one line per lyric line, spread evenly
 * across the track duration (4s per line when the duration is unknown).
 */
export function parsePlainLyricsText(
  text: string,
  durationSec: number,
  source: ParsedLyrics['source'] = 'embedded',
): ParsedLyrics {
  const texts = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((raw) =>
      raw
        .replace(ENHANCED_LRC_WORD_TAG_RE, '')
        .replace(/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/g, '')
        .trim(),
    )
    .filter((line) => line.length > 0 && !LRC_METADATA_RE.test(line));

  const totalMs =
    Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec * 1000) : texts.length * 4000;
  const slotMs = texts.length > 0 ? totalMs / texts.length : 0;
  const lines: LyricLine[] = texts.map((lineText, idx) => {
    const startMs = Math.round(idx * slotMs);
    const endMs = Math.round((idx + 1) * slotMs);
    return { startMs, endMs: Math.max(startMs + 300, endMs), text: lineText };
  });

  return {
    lines,
    hasWordTiming: false,
    hasTranslation: false,
    hasRomanization: false,
    source,
  };
}

/**
 * Local lyrics payload. `sidecarTtml` is the same-name .ttml sidecar
 * (Apple Music word-by-word); native layers that do not return it yet
 * simply omit the field. TTML found inside the .lrc/embedded strings
 * (some tools embed it in tags) is detected and parsed as TTML too.
 */
export interface LocalLyricsInput extends Omit<LocalLyricsResult, 'sidecarTtml'> {
  sidecarTtml?: string | null;
}

/**
 * Pick lyrics from a local file result, in priority order:
 * sidecar .ttml > sidecar .lrc (timed or plain) > embedded tag lyrics
 * (TTML, timed or plain). A malformed/empty TTML falls through to the
 * next candidate instead of masking usable .lrc/embedded lyrics.
 * Returns null when nothing yields any line.
 */
export function pickLocalLyrics(
  result: LocalLyricsInput | null | undefined,
  durationSec: number,
): ParsedLyrics | null {
  if (!result) return null;

  const ttml = String(result.sidecarTtml || '').trim();
  if (ttml) {
    const parsed = parseTtmlLyrics(ttml, { durationSec, source: 'local-ttml' });
    if (parsed.lines.length > 0) return parsed;
  }

  const candidates: Array<{ text: string | null; source: 'local-lrc' | 'embedded' }> = [
    { text: result.sidecarLyrics, source: 'local-lrc' },
    { text: result.embeddedLyrics, source: 'embedded' },
  ];
  for (const { text, source } of candidates) {
    const clean = String(text || '').trim();
    if (!clean) continue;
    if (isTtmlText(clean)) {
      const parsed = parseTtmlLyrics(clean, {
        durationSec,
        source: source === 'local-lrc' ? 'local-ttml' : 'embedded',
      });
      if (parsed.lines.length > 0) return parsed;
      continue;
    }
    const parsed = hasLrcTimestamps(clean)
      ? parseLrcText(clean.replace(ENHANCED_LRC_WORD_TAG_RE, ''), undefined, source)
      : parsePlainLyricsText(clean, durationSec, source);
    if (parsed.lines.length > 0) return parsed;
  }
  return null;
}

/** Filesystem path / content URI for a local song, or '' when not local. */
export function getLocalSongPath(song: Song): string {
  const localPath = String(song.localFilePath || '').trim();
  if (localPath) return localPath;
  const resolved = String(song.resolvedUrl || '').trim();
  if (/^(?:file|content):\/\//i.test(resolved)) return resolved;
  return '';
}

async function fetchNeteaseFallbackLyrics(song: Song): Promise<ParsedLyrics | null> {
  try {
    const kw = encodeURIComponent(`${song.title} ${song.artist}`.trim());
    const searchRes = await nativeHttpRequest({
      method: 'GET',
      url: `https://music.163.com/api/search/get/web?s=${kw}&type=1&offset=0&limit=5`,
      headers: { Referer: 'https://music.163.com/', 'User-Agent': 'Mozilla/5.0' },
      readTimeoutMs: 6000,
    });
    const parsedSearch = JSON.parse(searchRes.body);
    const id = parsedSearch?.result?.songs?.[0]?.id;
    if (!id) return null;

    const lrcRes = await nativeHttpRequest({
      method: 'GET',
      url: `https://music.163.com/api/song/lyric?id=${id}&lv=1&tv=1&rv=1`,
      headers: { Referer: 'https://music.163.com/', 'User-Agent': 'Mozilla/5.0' },
      readTimeoutMs: 6000,
    });
    const parsedLrc = JSON.parse(lrcRes.body);
    const orig = String(parsedLrc?.lrc?.lyric || '').trim();
    const trans = String(parsedLrc?.tlyric?.lyric || '').trim();
    const roma = String(parsedLrc?.romalrc?.lyric || '').trim();
    if (!orig) return null;
    const parsed = parseLrcText(orig, trans, 'netease', roma);
    return parsed.lines.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

async function fetchLrclibFallbackLyrics(song: Song): Promise<ParsedLyrics | null> {
  try {
    const url = `https://lrclib.net/api/get?track_name=${encodeURIComponent(song.title)}&artist_name=${encodeURIComponent(song.artist)}`;
    const res = await nativeHttpRequest({
      method: 'GET',
      url,
      headers: { 'User-Agent': 'EchoMusicMobile/1.0' },
      readTimeoutMs: 6000,
    });
    if (res.status !== 200) return null;
    const data = JSON.parse(res.body);
    const synced = String(data?.syncedLyrics || '').trim();
    if (!synced) return null;
    const parsed = parseLrcText(synced, undefined, 'lrclib');
    return parsed.lines.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

const lyricsCache = new Map<string, ParsedLyrics>();

export function clearLyricsCache(): void {
  lyricsCache.clear();
}

export async function fetchLyricsForSong(
  song: Song,
  options?: {
    /**
     * Online lyric lookup for a LOCAL song. Defaults to false (hard rule:
     * local playback is zero-network; lyrics come from sidecar .ttml/
     * .lrc / embedded tags only). Callers may pass true only when the user has
     * explicitly turned off local offline mode or explicitly invoked an
     * online match — and the result only fills lyrics metadata.
     */
    allowOnlineForLocal?: boolean;
  },
): Promise<ParsedLyrics> {
  const localPath = getLocalSongPath(song);
  // Local songs are keyed by file path so their lyrics never mix with the
  // online cache entries of a same-title streaming track (or vice versa).
  const cacheKey = localPath ? `local:${localPath}` : song.hash || `${song.artist}:${song.title}`;
  const cached = lyricsCache.get(cacheKey);
  if (cached) {
    // Local offline: plugin lyric filters can reach the network via
    // ctx.http/ctx.kugou, so local lyrics bypass them entirely.
    if (isLocalSong(song) && !options?.allowOnlineForLocal) return cached;
    return pluginRuntime.applyLyricFilters(cached, song);
  }

  // 0. Local file: sidecar .ttml > sidecar .lrc > embedded, before online
  if (localPath) {
    const localResult = await echoSystem.readLocalLyrics(localPath).catch(() => null);
    const localLyrics = pickLocalLyrics(localResult, song.duration);
    if (localLyrics) {
      lyricsCache.set(cacheKey, localLyrics);
      if (!options?.allowOnlineForLocal) return localLyrics;
      return pluginRuntime.applyLyricFilters(localLyrics, song);
    }
  }

  if (isLocalSong(song) && !options?.allowOnlineForLocal) {
    logLocalOfflineBlock('online lyrics lookup', song);
    return { lines: [], hasWordTiming: false, hasTranslation: false, source: 'none' };
  }

  // 1. KuGou KRC (word-by-word + embedded translation)
  try {
    const keyword = `${song.artist} - ${song.title}`.trim();
    const searchRes = await kugouApi.searchLyric(keyword, song.hash, song.duration * 1000);
    const candidates = searchRes?.body?.candidates ?? [];
    if (Array.isArray(candidates) && candidates.length > 0) {
      const best = candidates[0];
      const dlRes = await kugouApi.downloadLyric(String(best.id), String(best.accesskey), 'krc');
      const content = String(dlRes?.body?.content || '');
      if (content) {
        const decoded = decodeKrcBase64(content);
        const parsed =
          decoded.includes('<') && /\[\d+,\d+\]/.test(decoded)
            ? parseKrcText(decoded)
            : parseLrcText(decoded, undefined, 'kugou-lrc');
        if (parsed.lines.length > 0) {
          lyricsCache.set(cacheKey, parsed);
          return pluginRuntime.applyLyricFilters(parsed, song);
        }
      }
    }
  } catch {
    // continue to fallback
  }

  // 2. NetEase bilingual LRC fallback
  const neLyrics = await fetchNeteaseFallbackLyrics(song);
  if (neLyrics) {
    lyricsCache.set(cacheKey, neLyrics);
    return pluginRuntime.applyLyricFilters(neLyrics, song);
  }

  // 3. LRCLIB international fallback
  const lrcLib = await fetchLrclibFallbackLyrics(song);
  if (lrcLib) {
    lyricsCache.set(cacheKey, lrcLib);
    return pluginRuntime.applyLyricFilters(lrcLib, song);
  }

  return { lines: [], hasWordTiming: false, hasTranslation: false, source: 'none' };
}
