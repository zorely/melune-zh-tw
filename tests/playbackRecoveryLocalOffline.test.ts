import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classifyPlaybackError,
  decidePlaybackRecovery,
  MAX_NETWORK_RECOVERY_ATTEMPTS,
  MAX_STREAM_RECOVERY_ATTEMPTS,
  NETWORK_BACKOFF_MS,
  networkBackoffMs,
  type PlaybackRecoveryInput,
} from '@/services/playback/playbackRecovery';
import {
  getLocalFileUri,
  isLocalAudioUri,
  isLocalSong,
  isRemoteStreamUri,
  mayEnrichOnline,
  shouldPrefetchUpcoming,
  visibleCoverUrlFor,
} from '@/services/playback/localOfflineGuard';
import {
  albumFormatFlags,
  atmosBadgeLabel,
  formatAudioSpecLabel,
  surroundSpecLabel,
  isHiResSpec,
  purchaseBadgeLabel,
} from '@/services/playback/hiResBadge';

const rootDir = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(rootDir, rel), 'utf-8');

function decide(overrides: Partial<PlaybackRecoveryInput>) {
  return decidePlaybackRecovery({
    reason: 'stream_error',
    positionMs: 0,
    attemptsSoFar: 0,
    enableUnblock: true,
    alreadyUnblocked: false,
    songTitle: '測試歌曲',
    canAutoSkip: true,
    autoSkipEnabled: true,
    ...overrides,
  });
}

describe('playback error classification', () => {
  it.each([
    ['SocketTimeoutException', 'network'],
    ['UnknownHostException: DNS failed', 'network'],
    ['HTTP 503 Service Unavailable', 'network'],
    ['HTTP 429 Too Many Requests', 'network'],
    ['HTTP 416 Range Not Satisfiable', 'network'],
    ['音訊流傳輸中斷', 'network'],
    ['connection reset by peer', 'network'],
    ['HTTP 401 Unauthorized', 'expired_link'],
    ['HTTP 403 Forbidden', 'expired_link'],
    ['HTTP 410 Gone', 'expired_link'],
    ['HTTP 404 Not Found', 'unplayable'],
    ['ERROR_CODE_DECODING_FORMAT_UNSUPPORTED', 'decode_unsupported'],
    ['版權限制，暫無可用音源', 'unplayable'],
  ])('classifies %s as %s', (message, expected) => {
    expect(classifyPlaybackError({ reason: 'stream_error', errorMessage: message })).toBe(expected);
  });

  it('classifies premature EOF as network and local errors as local', () => {
    expect(classifyPlaybackError({ reason: 'premature_eof' })).toBe('network');
    expect(
      classifyPlaybackError({ reason: 'stream_error', errorMessage: 'HTTP 404', isLocalTrack: true }),
    ).toBe('local');
    // Local decode-unsupported surfaces the real reason, not moved-file.
    expect(
      classifyPlaybackError({
        reason: 'stream_error',
        errorMessage: '此裝置不支援此音訊格式的解碼（AC3／E-AC3／ALAC 等需裝置內建解碼器）',
        isLocalTrack: true,
      }),
    ).toBe('decode_unsupported');
    expect(classifyPlaybackError({ reason: 'stream_error', errorMessage: 'something odd' })).toBe('unknown');
  });
});

describe('network errors never skip; backoff retry in place', () => {
  it('exposes the 1/2/4/8/15s backoff sequence with cap', () => {
    expect([...NETWORK_BACKOFF_MS]).toEqual([1_000, 2_000, 4_000, 8_000, 15_000]);
    expect(networkBackoffMs(1)).toBe(1_000);
    expect(networkBackoffMs(5)).toBe(15_000);
    expect(networkBackoffMs(99)).toBe(15_000);
  });

  it('retries at start-of-track through all attempts without skipping', () => {
    for (let attempts = 0; attempts < MAX_NETWORK_RECOVERY_ATTEMPTS; attempts += 1) {
      const d = decide({ attemptsSoFar: attempts, errorMessage: 'SocketTimeoutException' });
      expect(d.action).not.toBe('skip_next');
      expect(d.action).not.toBe('stop_with_notice');
      if ('delayMs' in d) expect(d.delayMs).toBe(NETWORK_BACKOFF_MS[attempts]);
    }
    const exhausted = decide({
      attemptsSoFar: MAX_NETWORK_RECOVERY_ATTEMPTS,
      errorMessage: 'SocketTimeoutException',
    });
    expect(exhausted.action).toBe('stop_with_notice');
    if (exhausted.action === 'stop_with_notice') expect(exhausted.notice).toBe('network_stopped');
  });

  it('unknown errors are transient: retry, never skip', () => {
    for (let attempts = 0; attempts <= MAX_NETWORK_RECOVERY_ATTEMPTS; attempts += 1) {
      expect(decide({ attemptsSoFar: attempts, errorMessage: '???' }).action).not.toBe('skip_next');
    }
  });
});

describe('confirmed-unplayable skip policy + setting', () => {
  it('404 skips only after tiers exhausted, at start, with setting on', () => {
    expect(
      decide({ attemptsSoFar: MAX_STREAM_RECOVERY_ATTEMPTS, errorMessage: 'HTTP 404' }).action,
    ).toBe('skip_next');
    expect(
      decide({
        attemptsSoFar: MAX_STREAM_RECOVERY_ATTEMPTS,
        errorMessage: 'HTTP 404',
        autoSkipEnabled: false,
      }).action,
    ).toBe('stop_with_notice');
    expect(
      decide({
        attemptsSoFar: MAX_STREAM_RECOVERY_ATTEMPTS,
        errorMessage: 'HTTP 404',
        positionMs: 60_000,
      }).action,
    ).toBe('stop_with_notice');
    expect(
      decide({
        attemptsSoFar: MAX_STREAM_RECOVERY_ATTEMPTS,
        errorMessage: 'HTTP 404',
        canAutoSkip: false,
      }).action,
    ).toBe('stop_with_notice');
  });

  it('expired link refreshes tiers first, then may skip', () => {
    expect(decide({ attemptsSoFar: 0, errorMessage: 'HTTP 403' }).action).toBe('reload_same_source');
    expect(
      decide({ attemptsSoFar: MAX_STREAM_RECOVERY_ATTEMPTS, errorMessage: 'HTTP 403' }).action,
    ).toBe('skip_next');
  });
});

describe('local file errors never skip and never switch source', () => {
  it('reloads the file once, then stops on the same track (setting on or off)', () => {
    const first = decide({ isLocalTrack: true, errorMessage: 'Permission denied' });
    expect(first.action).toBe('reload_same_source');
    for (const autoSkipEnabled of [true, false]) {
      const stopped = decide({ isLocalTrack: true, attemptsSoFar: 1, autoSkipEnabled });
      expect(stopped.action).toBe('stop_with_notice');
      if (stopped.action === 'stop_with_notice') expect(stopped.notice).toBe('local_stopped');
    }
  });

  it('local network-flavoured failures still never skip', () => {
    for (let attempts = 0; attempts <= 6; attempts += 1) {
      expect(
        decide({ isLocalTrack: true, attemptsSoFar: attempts, errorMessage: 'timeout' }).action,
      ).not.toBe('skip_next');
    }
  });
});

describe('local offline guard', () => {
  it.each([
    'content://media/external/audio/media/123',
    'file:///storage/emulated/0/Music/a.flac',
    'asset://local/a.mp3',
    'blob:http://localhost/abc',
    'http://asset.localhost/C%3A%5CMusic%5Ca.flac',
    'https://localhost/_capacitor_file_/storage/emulated/0/a.mp3',
    '/storage/emulated/0/Music/a.mp3',
    'C:\\Music\\a.flac',
    '\\\\NAS\\music\\a.flac',
  ])('treats %s as a local audio URI', (uri) => {
    expect(isLocalAudioUri(uri)).toBe(true);
    expect(isRemoteStreamUri(uri)).toBe(false);
  });

  it('treats CDN URLs as remote streams', () => {
    expect(isLocalAudioUri('https://cdn.example.com/song.mp3')).toBe(false);
    expect(isRemoteStreamUri('https://cdn.example.com/song.mp3')).toBe(true);
  });

  it('identifies local songs even when the URI was lost in queue assembly', () => {
    expect(isLocalSong({ id: 'local_abc', hash: '' })).toBe(true);
    expect(isLocalSong({ id: 'x', hash: 'local:abc' })).toBe(true);
    expect(isLocalSong({ id: 'x', hash: '', localFilePath: '/storage/a.mp3' })).toBe(true);
    expect(
      isLocalSong({ id: 'x', hash: 'ABCDEF0123456789', resolvedUrl: 'https://cdn.example.com/a.mp3' }),
    ).toBe(false);
  });

  it('getLocalFileUri falls back to localFilePath and never returns a stream URL', () => {
    expect(getLocalFileUri({ resolvedUrl: 'content://media/1' })).toBe('content://media/1');
    expect(
      getLocalFileUri({ resolvedUrl: 'https://cdn.example.com/a.mp3', localFilePath: '/storage/a.mp3' }),
    ).toBe('/storage/a.mp3');
    expect(getLocalFileUri({ resolvedUrl: 'https://cdn.example.com/a.mp3' })).toBe('');
  });

  it('mayEnrichOnline: local + offline mode on = no online enrichment', () => {
    const local = { id: 'local_1', hash: '' };
    const online = { id: 'x', hash: 'ABCDEF0123456789' };
    expect(mayEnrichOnline(local, true)).toBe(false);
    expect(mayEnrichOnline(local, false)).toBe(true);
    expect(mayEnrichOnline(online, true)).toBe(true);
  });
});

describe('local playback path guards (code assertions)', () => {
  it('urlResolver refuses online matching for local songs without a local URI', () => {
    const src = read('src/services/playback/urlResolver.ts');
    expect(src).toContain('isLocalSong(song) && !options.allowOnlineForLocal');
    expect(src).toContain('不以線上音源替代');
  });

  it('lyrics fetch stays offline for local songs by default', () => {
    const src = read('src/services/playback/krcParser.ts');
    expect(src).toContain('isLocalSong(song) && !options?.allowOnlineForLocal');
  });

  it('player rejects unblock candidates and remote custom streams for local tracks', () => {
    const src = read('src/stores/player.ts');
    expect(src).toContain('本地檔案將直接播放檔案本身，不以線上音源替代');
    expect(src).toContain('runRecoveryLoop');
    expect(src).not.toContain('暫無可用音源，已自動切下一首');
  });

  it('settings default both policies on and expose toggles on mobile + desktop', () => {
    const settings = read('src/stores/settings.ts');
    expect(settings).toContain('autoSkipUnplayableEnabled: true');
    expect(settings).toContain('localOfflineModeEnabled: true');
    expect(read('src/components/SettingsTabPanel.vue')).toContain('data-local-offline-toggle');
    expect(read('src/components/SettingsTabPanel.vue')).toContain('data-auto-skip-unplayable-toggle');
    expect(read('src/desktop/views/DesktopSettingsView.vue')).toContain('data-local-offline-toggle');
    expect(read('src/desktop/views/DesktopSettingsView.vue')).toContain('data-auto-skip-unplayable-toggle');
  });

  it('desktop local library auto cover-matching is gated by local offline mode', () => {
    const src = read('src/desktop/views/DesktopLocalMusicView.vue');
    expect(src).toContain('runCoverHydration(!settings.localOfflineModeEnabled)');
    expect(src).not.toContain('void runCoverHydration(true)');
  });

  it('Android native layer mirrors the policy (classify + gated advance + local guard)', () => {
    const svc = read('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(svc).toContain('fun classifyPlaybackErrorClass');
    expect(svc).toContain('fun shouldNativeAutoSkip');
    expect(svc).toContain('LOCAL_FILE_ERROR');
    expect(svc).toContain('fun setPlaybackPolicy');
    const resolver = read('android/app/src/main/java/com/xhd2005/puretone/player/NativeTrackResolver.kt');
    expect(resolver).toContain('if (looksLocal) return null');
    const plugin = read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoPlayerPlugin.kt');
    expect(plugin).toContain('fun setPlaybackPolicy');
  });

  it('i18n has the new keys in all three locales', () => {
    const messages = read('src/i18n/messages.ts');
    for (const key of [
      'settings.autoSkipUnplayableTitle',
      'settings.localOfflineTitle',
      'player.networkReconnecting',
      'player.localStopped',
    ]) {
      expect(messages.split(key).length - 1).toBe(3);
    }
    expect(messages).toContain('網路不穩定，正在重新連線…');
  });
});

describe('Hi-Res / purchase badges', () => {
  it('shows Hi-Res only for lossless >=24-bit actual spec', () => {
    expect(isHiResSpec({ codec: 'ALAC', bitDepth: 24, sampleRate: 96000 })).toBe(true);
    expect(isHiResSpec({ codec: 'FLAC', bitDepth: 24, sampleRate: 44100 })).toBe(true);
    expect(isHiResSpec({ codec: 'ALAC', bitDepth: 16, sampleRate: 44100 })).toBe(false);
    expect(isHiResSpec({ codec: 'FLAC', bitDepth: 16, sampleRate: 96000 })).toBe(false);
    expect(isHiResSpec({ codec: 'AAC', bitDepth: 24, sampleRate: 48000 })).toBe(false);
    expect(isHiResSpec({ codec: 'MP3', bitDepth: 0, sampleRate: 48000 })).toBe(false);
    expect(isHiResSpec({ codec: 'M4A', bitDepth: 24, sampleRate: 96000 })).toBe(false);
    expect(isHiResSpec(null)).toBe(false);
  });

  it('formats the honest spec label', () => {
    expect(formatAudioSpecLabel({ codec: 'ALAC', bitDepth: 24, sampleRate: 96000 })).toBe(
      '24-bit / 96 kHz · ALAC',
    );
    expect(formatAudioSpecLabel({ codec: 'FLAC', bitDepth: 24, sampleRate: 88200 })).toBe(
      '24-bit / 88.2 kHz · FLAC',
    );
    expect(formatAudioSpecLabel(null)).toBe('');
  });

  it('ADM wording requires ADM evidence; purchase alone stays iTunes 購買', () => {
    expect(purchaseBadgeLabel({ isAppleDigitalMaster: true, isItunesPurchase: true })).toBe(
      'Apple Digital Master',
    );
    expect(purchaseBadgeLabel({ isItunesPurchase: true })).toBe('iTunes 購買');
    expect(purchaseBadgeLabel({})).toBeNull();
    expect(purchaseBadgeLabel(null)).toBeNull();
  });

  it('badge UI is wired on cover, meta row and song table (album/local lists)', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('data-np-cover-badges');
    expect(np).toContain('data-np-meta-badges');
    expect(read('src/desktop/DesktopSongTable.vue')).toContain('AudioBadges');
    const badge = read('src/components/AudioBadges.vue');
    expect(badge).toContain('data-hires-badge');
    expect(badge).toContain('data-purchase-badge');
  });
});

describe('Dolby Atmos badge + decode-unsupported policy', () => {
  it('Atmos wording requires JOC evidence; plain E-AC-3 only shows spec', () => {
    expect(atmosBadgeLabel({ isDolbyAtmos: true })).toBe('Dolby Atmos');
    expect(atmosBadgeLabel({})).toBeNull();
    expect(surroundSpecLabel({ isDolbyAtmos: true, dolbyAtmosSpec: 'E-AC-3 · 5.1' })).toBe('E-AC-3 · 5.1');
    expect(surroundSpecLabel({}, { codec: 'E-AC-3' })).toBe('E-AC-3');
    expect(surroundSpecLabel({}, { codec: 'AAC' })).toBe('');
    expect(read('src/components/AudioBadges.vue')).toContain('data-atmos-badge');
  });

  it('device without Dolby decoder stops on same track, never skips', () => {
    for (let attempts = 0; attempts <= 4; attempts += 1) {
      const d = decide({
        attemptsSoFar: attempts,
        errorMessage: '此裝置不支援此音訊格式的解碼（AC3／E-AC3／ALAC 等需裝置內建解碼器）',
      });
      expect(d.action).toBe('stop_with_notice');
      if (d.action === 'stop_with_notice') expect(d.notice).toBe('decode_unsupported_stopped');
    }
  });
});

describe('album meta line format flags', () => {
  it('Atmos needs JOC evidence, Lossless needs lossless codec (AAC excluded)', () => {
    expect(albumFormatFlags([{ codec: 'AAC' }])).toEqual({ atmos: false, lossless: false });
    expect(albumFormatFlags([{ codec: 'ALAC' }])).toEqual({ atmos: false, lossless: true });
    expect(albumFormatFlags([{ codec: 'E-AC-3', isDolbyAtmos: true }])).toEqual({
      atmos: true,
      lossless: false,
    });
    expect(albumFormatFlags([])).toEqual({ atmos: false, lossless: false });
    const line = read('src/components/AlbumMetaLine.vue');
    expect(line).toContain('data-meta-atmos');
    // v2.2: Lossless label removed per user request.
    expect(line).not.toContain('data-meta-lossless');
    expect(read('src/components/AudioBadges.vue')).not.toContain('audio-badge-hires-sub');
    expect(read('src/views/AlbumDetailView.vue')).toContain('AlbumMetaLine');
    expect(read('src/components/NowPlayingSheet.vue')).toContain('data-np-meta-line');
  });
});

describe('airplane-mode local playback (v2.2 acceptance)', () => {
  const local = { resolvedUrl: 'content://media/external/audio/media/42', title: '有福氣' };
  const online = { hash: 'abc123', title: '線上歌', resolvedUrl: 'https://example.com/a.mp3' };

  it('never prefetches online tracks while a local track plays offline-mode', () => {
    expect(shouldPrefetchUpcoming(local, online, true)).toBe(false);
    expect(shouldPrefetchUpcoming(local, local, true)).toBe(true);
    expect(shouldPrefetchUpcoming(online, online, true)).toBe(true);
    expect(shouldPrefetchUpcoming(local, online, false)).toBe(true);
    expect(shouldPrefetchUpcoming(local, null, true)).toBe(false);
  });

  it('remote cover of a local track is never rendered in offline mode', () => {
    const withRemoteCover = { ...local, coverUrl: 'https://img.example.com/c.jpg' };
    expect(visibleCoverUrlFor(withRemoteCover, true)).toBe('');
    expect(visibleCoverUrlFor(withRemoteCover, false)).toBe('https://img.example.com/c.jpg');
    expect(visibleCoverUrlFor({ ...local, coverUrl: 'file:///covers/a.jpg' }, true)).toBe('file:///covers/a.jpg');
    expect(visibleCoverUrlFor({ ...online, coverUrl: 'https://img.example.com/c.jpg' }, true)).toBe(
      'https://img.example.com/c.jpg',
    );
  });

  it('local ALAC song is local and enrichment stays off by default policy', () => {
    expect(isLocalSong(local)).toBe(true);
    expect(mayEnrichOnline(local, true)).toBe(false);
  });
});
