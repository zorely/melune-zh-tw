import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  convertDomText,
  convertNameText,
  convertToTraditional,
  convertToTraditionalChars,
  ensureZhConvertLoaded,
} from '@/utils/zhConvert';
import {
  formatQualityPillLabel,
  isGenericQualityTag,
  isHiResSpec,
  resolveDisplayAudioSpec,
} from '@/services/playback/hiResBadge';
import { resolveMotionCoverSrc } from '@/utils/motionCover';
import { localTrackToSong } from '@/desktop/localAudioHelper';
import { enUS, zhCN, zhTW } from '@/i18n/messages';

describe('name conversion is s2t character-shape only (曾比特 regression)', () => {
  it('never phrase-converts artist/title/album names', async () => {
    await ensureZhConvertLoaded();
    expect(convertNameText('Mike 曾比特', 'zh-TW')).toBe('Mike 曾比特');
    expect(convertNameText('曾比特', 'zh-TW')).toBe('曾比特');
    expect(convertNameText('林家谦', 'zh-TW')).toBe('林家謙');
    expect(convertNameText('无答案', 'zh-TW')).toBe('無答案');
    expect(convertNameText('Hello World', 'zh-TW')).toBe('Hello World');
    expect(convertNameText('林家谦', 'zh-CN')).toBe('林家谦');
    expect(convertNameText('林家谦', 'en')).toBe('林家谦');
    expect(convertToTraditionalChars('Mike 曾比特')).toBe('Mike 曾比特');
  });

  it('UI/lyrics keep s2twp phrase conversion', async () => {
    await ensureZhConvertLoaded();
    expect(convertToTraditional('软件与网络')).toBe('軟體與網路');
    expect(convertToTraditional('歌单')).toBe('播放清單');
  });

  it('DOM safety net leaves already-Traditional names alone, still converts Simplified UI text', async () => {
    await ensureZhConvertLoaded();
    // Already s2t-converted name must not be re-mangled by the DOM pass.
    expect(convertDomText('Mike 曾比特')).toBe('Mike 曾比特');
    expect(convertDomText('林家謙')).toBe('林家謙');
    // Simplified remote UI text still gets full Taiwan phrase conversion.
    expect(convertDomText('软件')).toBe('軟體');
    expect(convertDomText('歌单')).toBe('播放清單');
    expect(convertDomText('Hello')).toBe('Hello');
  });
});

describe('quality pill shows the actual encoding/spec', () => {
  it('lossless shows codec + bit depth/sample rate', () => {
    expect(formatQualityPillLabel({ codec: 'ALAC', bitDepth: 24, sampleRate: 48000 })).toBe(
      'ALAC 24 Bit 48 kHz',
    );
    expect(formatQualityPillLabel({ codec: 'FLAC', bitDepth: 16, sampleRate: 44100 })).toBe(
      'FLAC 16 Bit 44.1 kHz',
    );
    expect(formatQualityPillLabel({ codec: 'ALAC', bitDepth: 24, sampleRate: 48000 }, 'en')).toBe(
      'ALAC 24 Bit 48 kHz',
    );
  });

  it('lossy shows sample rate/bitrate, never an invented bit depth', () => {
    expect(formatQualityPillLabel({ codec: 'AAC', sampleRate: 48000, bitrateKbps: 256 })).toBe(
      'AAC 256 kbps 48 kHz',
    );
    expect(formatQualityPillLabel({ codec: 'MP3', bitrateKbps: 320 })).toBe('MP3 320 kbps');
    expect(formatQualityPillLabel({ codec: 'AAC', sampleRate: 44100 })).toBe('AAC 44.1 kHz');
  });

  it('shows only what is known', () => {
    expect(formatQualityPillLabel({ codec: 'ALAC' })).toBe('ALAC');
    expect(formatQualityPillLabel({ codec: 'ALAC', sampleRate: 48000 })).toBe('ALAC 48 kHz');
    expect(formatQualityPillLabel(null)).toBe('');
    expect(formatQualityPillLabel({})).toBe('');
    expect(formatQualityPillLabel({ codec: 'DSD64', sampleRate: 2822400 })).toBe('DSD64');
  });

  it('generic quality tags are replaceable, special tags are not', () => {
    expect(isGenericQualityTag('本地無損 ALAC')).toBe(true);
    expect(isGenericQualityTag('本地音訊 AAC')).toBe(true);
    expect(isGenericQualityTag('無損 FLAC')).toBe(true);
    expect(isGenericQualityTag('Hi-Res')).toBe(true);
    expect(isGenericQualityTag('ALAC 24位元/48kHz')).toBe(true);
    expect(isGenericQualityTag('歌曲音效 · 現場')).toBe(false);
    expect(isGenericQualityTag('試聽片段')).toBe(false);
    expect(isGenericQualityTag('解灰音源')).toBe(false);
  });
});

describe('display spec prefers file metadata over decoder output', () => {
  it('24-bit file stays 24-bit even when decoder output is 16-bit', () => {
    const spec = resolveDisplayAudioSpec(
      { codec: 'ALAC', bitDepth: 24, sampleRate: 48000 },
      { codec: 'ALAC', bitDepth: 16, sampleRate: 48000, bitrateKbps: 1400 },
      { isLocal: true },
    );
    expect(spec).toMatchObject({ codec: 'ALAC', bitDepth: 24, sampleRate: 48000 });
    expect(isHiResSpec(spec)).toBe(true);
    expect(formatQualityPillLabel(spec)).toBe('ALAC 24 Bit 48 kHz');
  });

  it('local file with unknown depth does not borrow decoder output depth', () => {
    const spec = resolveDisplayAudioSpec(
      { codec: 'ALAC' },
      { codec: 'ALAC', bitDepth: 16, sampleRate: 48000 },
      { isLocal: true },
    );
    expect(spec?.bitDepth).toBeUndefined();
    expect(formatQualityPillLabel(spec)).toBe('ALAC 48 kHz');
  });

  it('streaming falls back to decoded spec; AAC bitrate fills from decoder', () => {
    const spec = resolveDisplayAudioSpec(
      { codec: 'AAC', sampleRate: 48000 },
      { codec: 'AAC', bitDepth: 16, sampleRate: 48000, bitrateKbps: 256 },
      { isLocal: true },
    );
    expect(formatQualityPillLabel(spec)).toBe('AAC 256 kbps 48 kHz');
    const streamed = resolveDisplayAudioSpec(null, { codec: 'FLAC', bitDepth: 24, sampleRate: 96000 });
    expect(formatQualityPillLabel(streamed)).toBe('FLAC 24 Bit 96 kHz');
    expect(resolveDisplayAudioSpec(null, null)).toBeNull();
  });
});

describe('local motion cover', () => {
  it('resolves local sources and rejects remote URLs (zero network)', () => {
    expect(resolveMotionCoverSrc('content://media/external/video/42')).toBe(
      'content://media/external/video/42',
    );
    expect(resolveMotionCoverSrc('/storage/emulated/0/Music/Album/cover.mp4')).toContain('cover.mp4');
    expect(resolveMotionCoverSrc('file:///storage/emulated/0/Music/cover.mp4')).toContain('cover.mp4');
    expect(resolveMotionCoverSrc('https://example.com/cover.mp4')).toBe('');
    expect(resolveMotionCoverSrc('http://192.168.1.2/cover.mp4')).toBe('');
    expect(resolveMotionCoverSrc('')).toBe('');
    expect(resolveMotionCoverSrc(undefined)).toBe('');
  });

  it('localTrackToSong carries motionCover/bitrate and labels actual spec', () => {
    const song = localTrackToSong({
      id: 'local_1',
      contentUri: 'content://media/external/audio/1',
      title: '无答案',
      artist: 'Mike 曾比特',
      album: 'Album',
      duration: 200,
      sizeBytes: 1000,
      fileName: 'x.m4a',
      folder: 'Album',
      mimeType: 'audio/mp4',
      format: 'ALAC',
      dateAdded: 0,
      codec: 'ALAC',
      bitDepth: 24,
      sampleRate: 48000,
      bitrateKbps: 1400,
      motionCover: 'content://media/external/video/9',
    });
    expect(song.motionCover).toBe('content://media/external/video/9');
    expect(song.bitrateKbps).toBe(1400);
    expect(song.sourceTag).toBe('ALAC 24 Bit 48 kHz');
  });

  it('setting exists in all three locales, default on, wired into playing page', () => {
    expect(zhTW['settings.motionCoverTitle']).toBe('本地動態封面');
    expect(zhCN['settings.motionCoverTitle']).toBeTruthy();
    expect(enUS['settings.motionCoverTitle']).toBeTruthy();
    expect(zhTW['settings.motionCoverSub']).toBeTruthy();
    const settings = readFileSync('src/stores/settings.ts', 'utf8');
    expect(settings).toContain('motionCoverEnabled: true');
    const np = readFileSync('src/components/NowPlayingSheet.vue', 'utf8');
    expect(np).toContain('<MotionCover');
    expect(np).toContain('player.specialSourceTag');
    const mc = readFileSync('src/components/MotionCover.vue', 'utf8');
    expect(mc).toContain('loop');
    expect(mc).toContain('muted');
    expect(mc).toContain('playsinline');
    expect(mc).toContain('visibilitychange');
  });
});
