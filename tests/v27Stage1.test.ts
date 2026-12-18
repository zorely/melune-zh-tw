import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  albumSortKey,
  artistSortKey,
  balanceGains,
  buildSettingsExport,
  compareFileNameNumeric,
  decideBitPerfect,
  detectMqaFromEncoder,
  digestAuthorizationHeader,
  groupAlbumsMultiDisc,
  hardwareVolumeDbForPercent,
  lastFmReady,
  lastFmSignature,
  loadControlParams,
  loudnessPriority,
  parseDidlLite,
  parseDigestChallenge,
  parseIcyMetadata,
  parseRadioStationsXml,
  parseSettingsExport,
  parseWebDavPropfind,
  quantizeVolumePercent,
  radioStationsToXml,
  replayGainAppliedDb,
  sanitizeV27Settings,
  shouldScrobble,
  streamRateMbps,
  ttsAnnouncementText,
  upnpBrowseSoap,
  DEFAULT_V27_SETTINGS,
} from '@/services/v27/v27Core';

const read = (path: string) => readFileSync(path, 'utf8');

describe('v2.7 version', () => {
  it('versionCode 97 / 2.7 everywhere', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 97');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.3"');
    expect(read('.github/workflows/zh-tw-build.yml')).toContain('ARM64-v2.8');
  });
});

describe('v2.7 USB settings', () => {
  it('sanitizes to allowed档位 with defaults', () => {
    const s = sanitizeV27Settings({
      usb: { warmupSilenceMs: 123, bufferMs: 999, volumeSteps: 33, bitPerfectMode: 'bogus' },
    });
    expect(s.usb.warmupSilenceMs).toBe(0);
    expect(s.usb.bufferMs).toBe(200);
    expect(s.usb.volumeSteps).toBe(20);
    expect(s.usb.bitPerfectMode).toBe('off');
    expect(DEFAULT_V27_SETTINGS.usb.feedbackEnabled).toBe(true);
    expect(DEFAULT_V27_SETTINGS.network.chunkKb).toBe(64);
    expect(DEFAULT_V27_SETTINGS.network.quickStart).toBe(true);
    expect(DEFAULT_V27_SETTINGS.lastFm.wifiOnly).toBe(true);
    expect(DEFAULT_V27_SETTINGS.tts.delaySec).toBe(3);
    expect(DEFAULT_V27_SETTINGS.tts.volumePercent).toBe(70);
  });

  it('bit-perfect decisions', () => {
    expect(decideBitPerfect('off', 96000, 24, [48000], 16).bypassDsp).toBe(false);
    const forced = decideBitPerfect('on', 96000, 24, [48000], 16);
    expect(forced.bypassDsp).toBe(true);
    expect(forced.bypassDigitalVolume).toBe(true);
    expect(forced.supported).toBe(false);
    expect(forced.reason).toBe('unsupportedRate');
    expect(decideBitPerfect('whenPossible', 48000, 16, [48000], 24).bypassDsp).toBe(true);
    expect(decideBitPerfect('whenPossible', 192000, 24, [48000], 24).bypassDsp).toBe(false);
  });

  it('volume curve and steps', () => {
    expect(hardwareVolumeDbForPercent(100, 1)).toBeCloseTo(0);
    expect(hardwareVolumeDbForPercent(0, 1)).toBe(-60);
    expect(hardwareVolumeDbForPercent(50, 0.3333)).toBeGreaterThan(
      hardwareVolumeDbForPercent(50, 1),
    );
    expect(quantizeVolumePercent(52, 20)).toBe(50);
    expect(quantizeVolumePercent(99, 250)).toBe(99.2);
  });
});

describe('v2.7 DSP + ReplayGain', () => {
  it('balance gains are equal-power-ish and centered at 1', () => {
    expect(balanceGains(0)).toEqual([1, 1]);
    expect(balanceGains(-1)[1]).toBeCloseTo(0);
    expect(balanceGains(1)[0]).toBeCloseTo(0);
  });

  it('replay gain mode/offset/peak limiting', () => {
    const tags = { trackGainDb: -6, albumGainDb: -4, trackPeak: 0.5, albumPeak: 1 };
    expect(replayGainAppliedDb({ mode: 'off', offsetDb: 0 }, tags)).toBeNull();
    expect(replayGainAppliedDb({ mode: 'track', offsetDb: 0 }, tags)).toBe(-6);
    expect(replayGainAppliedDb({ mode: 'album', offsetDb: 2 }, tags)).toBe(-2);
    // peak 1.0 caps gain at 0 dB
    expect(replayGainAppliedDb({ mode: 'album', offsetDb: 12 }, tags)).toBeCloseTo(0);
    expect(replayGainAppliedDb({ mode: 'track', offsetDb: 0 }, {})).toBeNull();
  });

  it('RG wins over BS.1770 when tag exists', () => {
    expect(loudnessPriority({ mode: 'track', offsetDb: 0 }, { trackGainDb: -3 }, true)).toBe(
      'replayGain',
    );
    expect(loudnessPriority({ mode: 'track', offsetDb: 0 }, {}, true)).toBe('bs1770');
    expect(loudnessPriority({ mode: 'off', offsetDb: 0 }, {}, false)).toBe('none');
  });
});

describe('v2.7 library', () => {
  it('ignore The/A sort keys', () => {
    expect(artistSortKey('The Beatles', true)).toBe('Beatles');
    expect(artistSortKey('The Beatles', false)).toBe('The Beatles');
    expect(albumSortKey('A Night at the Opera', true)).toBe('Night at the Opera');
    expect(albumSortKey('An Evening', true)).toBe('Evening');
  });

  it('multi-disc grouping merges and sorts by disc/track', () => {
    const groups = groupAlbumsMultiDisc([
      { album: 'X', artist: 'Y', discNumber: 2, trackNumber: 1, title: 'd2t1' },
      { album: 'X', artist: 'Y', discNumber: 1, trackNumber: 2, title: 'd1t2' },
      { album: 'X', artist: 'Y', discNumber: 1, trackNumber: 1, title: 'd1t1' },
      { album: 'Z', artist: 'Y', title: 'other' },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].discCount).toBe(2);
    expect(groups[0].tracks.map((t) => t.title)).toEqual(['d1t1', 'd1t2', 'd2t1']);
  });

  it('file numeric sort modes', () => {
    expect(compareFileNameNumeric('02 a.flac', '10 b.flac', 'standard')).toBeLessThan(0);
    expect(compareFileNameNumeric('disc10 track1.flac', 'disc2 track9.flac', 'firstNumber')).toBeGreaterThan(0);
    expect(compareFileNameNumeric('a2.flac', 'b10.flac', 'firstNumber')).toBeLessThan(0);
    expect(
      compareFileNameNumeric('1-10.flac', '1-2.flac', 'firstThreeNumbers'),
    ).toBeGreaterThan(0);
  });
});

describe('v2.7 Last.fm / TTS / radio', () => {
  it('signature is stable and excludes format', () => {
    const sig = lastFmSignature({ method: 'auth.getMobileSession', username: 'u', api_key: 'k' }, 'secret');
    expect(sig).toMatch(/^[0-9a-f]{32}$/);
    expect(
      lastFmSignature(
        { method: 'auth.getMobileSession', username: 'u', api_key: 'k', format: 'json' },
        'secret',
      ),
    ).toBe(sig);
  });

  it('scrobble threshold: half or 4 minutes, >30s only', () => {
    expect(shouldScrobble(20, 20)).toBe(false);
    expect(shouldScrobble(180, 89)).toBe(false);
    expect(shouldScrobble(180, 90)).toBe(true);
    expect(shouldScrobble(1200, 239)).toBe(false);
    expect(shouldScrobble(1200, 240)).toBe(true);
  });

  it('not ready without user-filled keys', () => {
    expect(lastFmReady(DEFAULT_V27_SETTINGS.lastFm)).toBe(false);
  });

  it('tts text combos', () => {
    expect(ttsAnnouncementText('title', '歌', '歌手')).toBe('歌');
    expect(ttsAnnouncementText('artistTitle', '歌', '歌手')).toBe('歌手，歌');
    expect(ttsAnnouncementText('off', '歌', '歌手')).toBe('');
  });

  it('icy + radio xml round trip', () => {
    expect(parseIcyMetadata("StreamTitle='A - B';StreamUrl='';")).toEqual({ title: 'A - B', url: '' });
    const xml = radioStationsToXml([{ id: '1', name: '電台 & 一', url: 'https://example.com/a?x=1&y=2' }]);
    const parsed = parseRadioStationsXml(xml);
    expect(parsed[0].name).toBe('電台 & 一');
    expect(parsed[0].url).toBe('https://example.com/a?x=1&y=2');
  });
});

describe('v2.7 WebDAV / UPnP', () => {
  it('parses PROPFIND multistatus', () => {
    const xml = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">
      <d:response><d:href>/music/</d:href><d:propstat><d:prop>
      <d:displayname>music</d:displayname><d:resourcetype><d:collection/></d:resourcetype>
      </d:prop></d:propstat></d:response>
      <d:response><d:href>/music/%E6%AD%8C.flac</d:href><d:propstat><d:prop>
      <d:displayname>歌.flac</d:displayname><d:resourcetype/>
      <d:getcontentlength>12345</d:getcontentlength><d:getcontenttype>audio/flac</d:getcontenttype>
      </d:prop></d:propstat></d:response></d:multistatus>`;
    const entries = parseWebDavPropfind(xml, 'https://dav.example.com/music/');
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe('歌.flac');
    expect(entries[0].isDirectory).toBe(false);
    expect(entries[0].sizeBytes).toBe(12345);
  });

  it('digest auth header', () => {
    const challenge = parseDigestChallenge(
      'Digest realm="dav", nonce="abc123", qop="auth", opaque="xyz"',
    );
    expect(challenge?.realm).toBe('dav');
    const header = digestAuthorizationHeader({
      username: 'u',
      password: 'p',
      method: 'PROPFIND',
      uri: '/music/',
      challenge: challenge!,
      cnonce: 'cn',
    });
    expect(header).toContain('Digest username="u"');
    expect(header).toContain('qop=auth');
    expect(header).toMatch(/response="[0-9a-f]{32}"/);
  });

  it('parses DIDL-Lite from SOAP Result', () => {
    const didl =
      '&lt;DIDL-Lite&gt;&lt;container id=&quot;1&quot; parentID=&quot;0&quot; childCount=&quot;3&quot;&gt;' +
      '&lt;dc:title&gt;專輯&lt;/dc:title&gt;&lt;/container&gt;' +
      '&lt;item id=&quot;2&quot; parentID=&quot;1&quot;&gt;&lt;dc:title&gt;歌&lt;/dc:title&gt;' +
      '&lt;upnp:artist&gt;歌手&lt;/upnp:artist&gt;' +
      '&lt;res protocolInfo=&quot;http-get:*:audio/flac:*&quot; duration=&quot;0:03:30&quot;&gt;http://nas/2.flac&lt;/res&gt;&lt;/item&gt;&lt;/DIDL-Lite&gt;';
    const entries = parseDidlLite(`<Envelope><Body><BrowseResponse><Result>${didl}</Result></BrowseResponse></Body></Envelope>`);
    expect(entries).toHaveLength(2);
    expect(entries[0].isContainer).toBe(true);
    expect(entries[1].title).toBe('歌');
    expect(entries[1].artist).toBe('歌手');
    expect(entries[1].durationSec).toBe(210);
    expect(entries[1].resourceUrl).toBe('http://nas/2.flac');
    expect(upnpBrowseSoap('0')).toContain('BrowseDirectChildren');
  });
});

describe('v2.7 settings export / MQA / network', () => {
  it('export envelope round trip + version guard', () => {
    const env = buildSettingsExport({ a: 1 }, new Date('2026-12-18T00:00:00Z'));
    expect(env.version).toBe(1);
    const parsed = parseSettingsExport(JSON.stringify(env));
    expect(parsed.ok).toBe(true);
    expect(parseSettingsExport('{bad').ok).toBe(false);
    expect(parseSettingsExport(JSON.stringify({ ...env, version: 99 })).ok).toBe(false);
  });

  it('mqa detection from encoder metadata only', () => {
    expect(detectMqaFromEncoder('MQAENCODER 1.1').isMqa).toBe(true);
    expect(detectMqaFromEncoder('Lavf62.3').isMqa).toBe(false);
    expect(detectMqaFromEncoder('').isMqa).toBe(false);
  });

  it('load control + stream rate', () => {
    const quick = loadControlParams({ bufferSec: 30, chunkKb: 64, quickStart: true });
    expect(quick.maxBufferMs).toBe(30000);
    expect(quick.bufferForPlaybackMs).toBeLessThan(
      loadControlParams({ bufferSec: 30, chunkKb: 64, quickStart: false }).bufferForPlaybackMs,
    );
    expect(streamRateMbps(1_000_000, 1)).toBe(8);
  });
});

describe('v2.7 wiring', () => {
  it('native + UI entry points exist', () => {
    expect(read('src/components/V27Panels.vue')).toContain('data-v27-panels');
    expect(read('src/components/AudioEngineSettingsPanel.vue')).toContain('V27Panels');
    expect(read('src/stores/settings.ts')).toContain('patchV27');
    expect(read('android/app/src/main/java/com/xhd2005/puretone/player/V27Logic.kt')).toContain(
      'decideBitPerfect',
    );
    expect(
      read('android/app/src/main/java/com/xhd2005/puretone/player/DspEffects.kt'),
    ).toContain('class CrossfeedDsp');
    expect(
      read('android/app/src/main/java/com/xhd2005/puretone/player/usb/UsbAudioSink.kt'),
    ).toContain('warmupSilenceMs');
    const tw = read('src/i18n/messages.ts');
    expect(tw).toContain("'v27.bitPerfect': 'Bit-perfect 模式'");
    expect(tw).toContain('一律啟動');
  });
});

describe('v2.7 detail polish', () => {
  it('every v27 setting has a description and empty/error states are localized', async () => {
    const { zhTW, enUS } = await import('@/i18n/messages');
    const descKeys = [
      'v27.usbBufferDesc', 'v27.sampleRateLimitDesc', 'v27.volumeCurveDesc',
      'v27.volumeStepsDesc', 'v27.separateVolumeDesc', 'v27.releaseOnHomeDesc',
      'v27.releaseOnFocusLossDesc', 'v27.releaseOnTransientFocusLossDesc',
      'v27.autoStartOnInsertDesc', 'v27.feedbackDesc', 'v27.force16BitDesc',
      'v27.crossfeedStrengthDesc', 'v27.crossfeedCutoffDesc', 'v27.balanceDesc',
      'v27.monoDesc', 'v27.ignoreTheDesc', 'v27.ignoreADesc',
      'v27.fileNumericSortDesc', 'v27.lastFmEnabledDesc', 'v27.lastFmWifiOnlyDesc',
      'v27.ttsDesc', 'v27.ttsDelayDesc', 'v27.ttsVolumeDesc', 'v27.ttsVoiceDesc',
      'v27.ttsDuckingDesc', 'v27.radioDesc', 'v27.settingsDesc',
      'v27.streamRateDesc', 'v27.networkBufferDesc', 'v27.networkChunkDesc',
    ] as const;
    for (const key of descKeys) {
      expect(zhTW[key], key).toBeTruthy();
      expect(enUS[key], key).toBeTruthy();
      expect(enUS[key], key).not.toBe(key);
    }
    // No enUS v27 value may be a raw key placeholder.
    for (const [key, value] of Object.entries(enUS)) {
      if (key.startsWith('v27.')) expect(value, key).not.toBe(key);
    }
    const panel = read('src/components/V27Panels.vue');
    for (const key of [
      'v27.radioUrlInvalid', 'v27.radioImportEmpty', 'v27.webdavNotConfigured',
      'v27.webdavEmpty', 'v27.webdavAuthFailed', 'v27.webdavConnectFailed',
      'v27.webdavUnsupportedFile', 'v27.upnpEmpty', 'v27.upnpNoResults',
      'v27.upnpConnectFailed', 'v27.lastFmConnectFailed', 'v27.streamRateRefresh',
    ]) {
      expect(panel, key).toContain(key);
    }
    // Raw (possibly English) error messages must not reach toasts.
    expect(panel).not.toContain('showToast(e?.message');
    expect(panel).not.toContain('showToast(res.error');
  });
});
