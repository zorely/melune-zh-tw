import { describe, expect, it } from 'vitest';
import {
  getLocalSongPath,
  parsePlainLyricsText,
  pickLocalLyrics,
} from '@/services/playback/krcParser';
import { convertDisplayText, convertToTraditional, ensureZhConvertLoaded, isZhConvertReady } from '@/utils/zhConvert';
import { LOCAL_AUDIO_EXTENSIONS, localTrackToSong } from '@/desktop/localAudioHelper';
import { enUS, zhCN, zhTW } from '@/i18n/messages';
import type { Song } from '@/types/music';

function makeSong(partial: Partial<Song>): Song {
  return {
    id: 'x',
    hash: '',
    title: 'Title',
    artist: 'Artist',
    album: 'Album',
    duration: 180,
    coverUrl: '',
    ...partial,
  };
}

describe('parsePlainLyricsText', () => {
  it('spreads untimed lines evenly across the duration', () => {
    const parsed = parsePlainLyricsText('第一行\n第二行\n第三行\n第四行', 200);
    expect(parsed.source).toBe('embedded');
    expect(parsed.hasWordTiming).toBe(false);
    expect(parsed.lines).toHaveLength(4);
    expect(parsed.lines.map((l) => l.startMs)).toEqual([0, 50000, 100000, 150000]);
    expect(parsed.lines[3].endMs).toBe(200000);
    expect(parsed.lines[1].text).toBe('第二行');
  });

  it('drops blank lines and LRC metadata, falls back to 4s per line', () => {
    const parsed = parsePlainLyricsText('[ti:某歌]\n[ar:某人]\n\n歌词一\n\n歌词二\n', 0);
    expect(parsed.lines.map((l) => l.text)).toEqual(['歌词一', '歌词二']);
    expect(parsed.lines[0].startMs).toBe(0);
    expect(parsed.lines[1].startMs).toBe(4000);
    expect(parsed.lines[1].endMs).toBe(8000);
  });

  it('returns no lines for empty text', () => {
    expect(parsePlainLyricsText('  \n\n', 180).lines).toHaveLength(0);
  });
});

describe('pickLocalLyrics priority: sidecar .lrc > embedded', () => {
  it('prefers timed sidecar over embedded', () => {
    const parsed = pickLocalLyrics(
      {
        sidecarLyrics: '[00:01.00]外挂第一行\n[00:05.00]外挂第二行',
        embeddedLyrics: '内嵌第一行\n内嵌第二行',
      },
      180,
    );
    expect(parsed?.source).toBe('local-lrc');
    expect(parsed?.lines[0]).toMatchObject({ startMs: 1000, text: '外挂第一行' });
    expect(parsed?.lines[1].startMs).toBe(5000);
  });

  it('uses embedded timed lyrics when there is no sidecar', () => {
    const parsed = pickLocalLyrics(
      { sidecarLyrics: null, embeddedLyrics: '[00:02.50]内嵌同步行\n[00:06.00]下一行' },
      180,
    );
    expect(parsed?.source).toBe('embedded');
    expect(parsed?.lines[0].startMs).toBe(2500);
  });

  it('uses embedded plain lyrics evenly spread when untimed', () => {
    const parsed = pickLocalLyrics(
      { sidecarLyrics: '   ', embeddedLyrics: '甲\n乙' },
      100,
    );
    expect(parsed?.source).toBe('embedded');
    expect(parsed?.lines.map((l) => l.startMs)).toEqual([0, 50000]);
  });

  it('falls through to embedded when the sidecar has no usable lines', () => {
    const parsed = pickLocalLyrics(
      { sidecarLyrics: '[ti:只有标题]', embeddedLyrics: '真正的歌词' },
      60,
    );
    expect(parsed?.source).toBe('embedded');
    expect(parsed?.lines[0].text).toBe('真正的歌词');
  });

  it('returns null when nothing local exists (online flow takes over)', () => {
    expect(pickLocalLyrics(null, 180)).toBeNull();
    expect(pickLocalLyrics({ sidecarLyrics: null, embeddedLyrics: null }, 180)).toBeNull();
    expect(pickLocalLyrics(undefined, 180)).toBeNull();
  });
});

describe('getLocalSongPath', () => {
  it('prefers localFilePath, then file/content URIs, else empty', () => {
    expect(getLocalSongPath(makeSong({ localFilePath: '/music/a.flac' }))).toBe('/music/a.flac');
    expect(getLocalSongPath(makeSong({ resolvedUrl: 'content://media/external/audio/1' }))).toBe(
      'content://media/external/audio/1',
    );
    expect(getLocalSongPath(makeSong({ resolvedUrl: 'file:///music/a.mp3' }))).toBe('file:///music/a.mp3');
    expect(getLocalSongPath(makeSong({ hash: 'abc', resolvedUrl: 'https://example.com/a.mp3' }))).toBe('');
    expect(getLocalSongPath(makeSong({ hash: 'abc' }))).toBe('');
  });
});

describe('convertToTraditional (OpenCC s2twp)', () => {
  it('converts Simplified to Taiwan Traditional with phrase conversion', async () => {
    await ensureZhConvertLoaded();
    expect(isZhConvertReady()).toBe(true);
    expect(convertToTraditional('音乐终会停止，余音却可以绵延')).toBe('音樂終會停止，餘音卻可以綿延');
    // Taiwan phrase preferences, not just character mapping
    expect(convertToTraditional('软件与网络')).toBe('軟體與網路');
    expect(convertToTraditional('')).toBe('');
    expect(convertToTraditional('Hello 世界')).toBe('Hello 世界');
  });

  it('display title/artist convert only in zh-TW, English preserved (v2.2)', async () => {
    await ensureZhConvertLoaded();
    expect(convertDisplayText('无答案', 'zh-TW')).toBe('無答案');
    expect(convertDisplayText('林家谦', 'zh-TW')).toBe('林家謙');
    expect(convertDisplayText('Hello World', 'zh-TW')).toBe('Hello World');
    expect(convertDisplayText('无答案', 'zh-CN')).toBe('无答案');
    expect(convertDisplayText('无答案', 'en')).toBe('无答案');
  });
});

describe('local audio extensions', () => {
  it('supports aiff/aif/ac3/eac3/mp4 without labelling lossy formats lossless', () => {
    for (const ext of ['aiff', 'aif', 'ac3', 'eac3', 'mp4']) {
      expect(LOCAL_AUDIO_EXTENSIONS).toContain(ext);
    }
    const base = {
      id: '1',
      contentUri: '/music/x',
      title: 'x',
      artist: 'y',
      album: 'z',
      duration: 10,
      sizeBytes: 1,
      folder: '',
      mimeType: 'audio/x',
      dateAdded: 0,
    };
    const aiff = localTrackToSong({ ...base, fileName: 'x.aiff', format: 'AIFF' });
    expect(aiff.resolvedQuality).toBe('flac');
    const m4a = localTrackToSong({ ...base, fileName: 'x.m4a', format: 'M4A' });
    expect(m4a.resolvedQuality).toBe('320');
    expect(m4a.sourceTag).not.toContain('无损');
    const ac3 = localTrackToSong({ ...base, fileName: 'x.ac3', format: 'AC3' });
    expect(ac3.resolvedQuality).toBe('320');
  });
});

describe('i18n lyrics-to-traditional key', () => {
  it('exists in all three locales and zh-TW lyricOffset is 詞軸', () => {
    expect(zhTW['np.lyricsToTraditional']).toBe('歌詞轉繁體');
    expect(zhCN['np.lyricsToTraditional']).toBeTruthy();
    expect(enUS['np.lyricsToTraditional']).toBeTruthy();
    expect(zhTW['np.lyricOffset']).toBe('詞軸');
  });
});
