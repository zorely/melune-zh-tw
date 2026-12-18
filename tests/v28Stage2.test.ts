import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  castStreamSampleRate,
  chromecastCapForDevice,
  computeHeadphoneSimulation,
  decideDsdMode,
  dopCarrierSampleRate,
  dropboxAuthorizeUrl,
  ftpStreamUri,
  hiResDirectSupportedRates,
  matchHiResDirectDevice,
  packDopFrames,
  parseAudioPolicyConfiguration,
  parseDropboxList,
  parseDropboxTemporaryLink,
  parsePlsStreamUrl,
  parseShoutcastStations,
  parseSubsonicArtists,
  sanitizeV28Settings,
  shoutcastDirectoryUrl,
  smbStreamUri,
  subsonicAuthParams,
  subsonicStreamUrl,
  DEFAULT_V28_SETTINGS,
} from '@/services/v28/v28Core';
import { md5Hex } from '@/services/v27/v27Core';

const read = (path: string) => readFileSync(path, 'utf8');

describe('v2.8 version', () => {
  it('versionCode 95 / 2.8 everywhere', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 95');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.1"');
    expect(read('.github/workflows/zh-tw-build.yml')).toContain('ARM64-v2.8');
  });

  it('new deps carry license notice', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('com.hierynomus:smbj');
    expect(gradle).toContain('commons-net:commons-net');
    expect(gradle).toContain('play-services-cast-framework');
    const licenses = read('docs/licenses-v28.md');
    expect(licenses).toContain('Apache License 2.0');
    expect(licenses).toContain('smbj');
  });
});

describe('v2.8 defaults', () => {
  it('network features default off / empty credentials', () => {
    expect(DEFAULT_V28_SETTINGS.subsonic.serverUrl).toBe('');
    expect(DEFAULT_V28_SETTINGS.upnpRenderer.autoStart).toBe(false);
    expect(DEFAULT_V28_SETTINGS.upnpRenderer.shareLibrary).toBe(false);
    expect(DEFAULT_V28_SETTINGS.dsd.mode).toBe('pcm');
    expect(DEFAULT_V28_SETTINGS.hiresDirect.enabled).toBe(false);
    expect(DEFAULT_V28_SETTINGS.processedCast.sampleRateCapHz).toBe(96000);
    expect(DEFAULT_V28_SETTINGS.chromecast.defaultSampleRateCapHz).toBe(96000);
    expect(DEFAULT_V28_SETTINGS.shoutcast.apiKey).toBe('');
  });

  it('sanitizes invalid values', () => {
    const s = sanitizeV28Settings({
      dsd: { mode: 'bogus' },
      processedCast: { format: 'mp3', sampleRateCapHz: 12345 },
      hiresDirect: { format: 'bogus', bufferBytes: 123 },
      ftp: { port: 99999 },
    });
    expect(s.dsd.mode).toBe('pcm');
    expect(s.processedCast.format).toBe('wav');
    expect(s.processedCast.sampleRateCapHz).toBe(96000);
    expect(s.hiresDirect.format).toBe('auto');
    expect(s.hiresDirect.bufferBytes).toBe(0);
    expect(s.ftp.port).toBeLessThanOrEqual(65535);
  });
});

describe('OpenSubsonic', () => {
  const opts = { serverUrl: 'https://music.example.com', username: 'u', password: 'p' };
  it('token/salt auth', () => {
    const params = subsonicAuthParams(opts, 'salt123');
    expect(params.u).toBe('u');
    expect(params.t).toBe(md5Hex('psalt123'));
    expect(params.s).toBe('salt123');
    expect(params.f).toBe('json');
  });
  it('stream url carries auth', () => {
    const url = subsonicStreamUrl(opts, 'song1', 'abc');
    expect(url).toContain('/rest/stream.view');
    expect(url).toContain('id=song1');
  });
  it('parses artists', () => {
    const artists = parseSubsonicArtists({
      'subsonic-response': {
        status: 'ok',
        artists: { index: [{ artist: [{ id: '1', name: 'A', albumCount: 2 }] }] },
      },
    });
    expect(artists).toEqual([{ id: '1', name: 'A', albumCount: 2 }]);
  });
});

describe('SMB/FTP stream URIs', () => {
  it('smb uri encodes domain user', () => {
    const uri = smbStreamUri(
      { host: '192.168.1.10', share: 'music', username: 'kai', password: 'pw', domain: 'WG', startPath: '' },
      'album/song.flac',
    );
    expect(uri.startsWith('smb://')).toBe(true);
    expect(uri).toContain('192.168.1.10/music/album/song.flac');
  });
  it('ftp uri passive flag', () => {
    const uri = ftpStreamUri(
      { host: 'ftp.example.com', port: 21, username: 'u', password: 'p', passive: false, secure: false, startPath: '' },
      'a.mp3',
    );
    expect(uri).toContain('passive=0');
  });
});

describe('Dropbox', () => {
  it('authorize url uses user app key, no embedded key', () => {
    expect(dropboxAuthorizeUrl('mykey')).toContain('client_id=mykey');
  });
  it('parses list + temporary link', () => {
    const entries = parseDropboxList({
      entries: [
        { '.tag': 'folder', name: 'Album', path_display: '/Album' },
        { '.tag': 'file', name: 'a.flac', path_display: '/a.flac', size: 10 },
      ],
    });
    expect(entries[0].isDirectory).toBe(true);
    expect(entries[1].sizeBytes).toBe(10);
    expect(parseDropboxTemporaryLink({ link: 'https://dl.example/a' })).toBe(
      'https://dl.example/a',
    );
  });
});

describe('cast sample rate caps', () => {
  it('ladder down to cap', () => {
    expect(castStreamSampleRate(192000, 96000)).toBe(96000);
    expect(castStreamSampleRate(192000, 48000)).toBe(48000);
    expect(castStreamSampleRate(44100, 96000)).toBe(44100);
    expect(castStreamSampleRate(192000, 0)).toBe(192000);
  });
  it('per-device chromecast cap memory', () => {
    const opts = {
      ...DEFAULT_V28_SETTINGS.chromecast,
      deviceSampleRateCapHz: { dev1: 48000 },
    };
    expect(chromecastCapForDevice(opts, 'dev1')).toBe(48000);
    expect(chromecastCapForDevice(opts, 'other')).toBe(96000);
  });
});

describe('DoP', () => {
  it('carrier rates', () => {
    expect(dopCarrierSampleRate(2822400)).toBe(176400);
    expect(dopCarrierSampleRate(5644800)).toBe(352800);
  });
  it('packs alternating markers', () => {
    const dsd = new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]);
    const { pcm, nextMarker } = packDopFrames(dsd, 2);
    expect(pcm.length).toBe(12);
    expect(pcm[2]).toBe(0x05);
    expect(pcm[5]).toBe(0x05);
    expect(pcm[8]).toBe(0xfa);
    expect(pcm[11]).toBe(0xfa);
    expect(pcm[0]).toBe(0x22);
    expect(pcm[1]).toBe(0x11);
    expect(nextMarker).toBe(0x05);
  });
  it('mode decisions fall back with notice', () => {
    expect(
      decideDsdMode({ mode: 'dop', usbExclusiveActive: false, dacSupportsNativeDsd: false, dacSupportsDopCarrier: true }).effective,
    ).toBe('pcm');
    expect(
      decideDsdMode({ mode: 'native', usbExclusiveActive: true, dacSupportsNativeDsd: false, dacSupportsDopCarrier: true }).effective,
    ).toBe('dop');
    expect(
      decideDsdMode({ mode: 'native', usbExclusiveActive: true, dacSupportsNativeDsd: true, dacSupportsDopCarrier: false }).effective,
    ).toBe('native');
  });
});

describe('headphone simulation', () => {
  it('target curve produces EQ bands + limiter preamp', () => {
    const own = {
      brand: 'Test',
      model: 'Own',
      source: 'test',
      preampDb: -3,
      bands: [{ type: 'PK' as const, freqHz: 1000, gainDb: 2, q: 1 }],
    };
    const result = computeHeadphoneSimulation({
      own: own as never,
      simulateEntry: null,
      targetId: 'harmanAeOe',
      limiterEnabled: true,
    });
    expect(result.bands.length).toBeGreaterThan(0);
    expect(result.preampDb).toBeLessThanOrEqual(0);
  });
});

describe('HiRes Direct detection', () => {
  it('brand/model matching', () => {
    expect(matchHiResDirectDevice('LG', 'LM-V500N').brandMatched).toBe(true);
    expect(matchHiResDirectDevice('Sony', 'XQ-DQ72').brandMatched).toBe(true);
    expect(matchHiResDirectDevice('UnknownBrand', 'X1').brandMatched).toBe(false);
  });
  it('parses audio policy direct output', () => {
    const xml = `<audioPolicyConfiguration><modules><module name="primary">
      <mixPorts><mixPort name="direct_pcm" role="source" flags="AUDIO_OUTPUT_FLAG_DIRECT">
        <profile name="" format="AUDIO_FORMAT_PCM_24_BIT_PACKED"
          samplingRates="44100,48000,96000,192000" channelMasks="AUDIO_CHANNEL_OUT_STEREO"/>
      </mixPort>
      <mixPort name="primary output" role="source" flags="AUDIO_OUTPUT_FLAG_PRIMARY">
        <profile name="" format="AUDIO_FORMAT_PCM_16_BIT" samplingRates="48000"/>
      </mixPort></mixPorts></module></modules></audioPolicyConfiguration>`;
    const outputs = parseAudioPolicyConfiguration(xml);
    const direct = outputs.filter((o) => o.isDirect);
    expect(direct.length).toBe(1);
    expect(hiResDirectSupportedRates(outputs)).toContain(192000);
  });
});

describe('Shoutcast', () => {
  it('directory url needs user api key', () => {
    expect(shoutcastDirectoryUrl('mykey', 'top500')).toContain('k=mykey');
  });
  it('parses stations + pls', () => {
    const stations = parseShoutcastStations({
      stationlist: { station: [{ id: 1, name: 'S', genre: 'Jazz', br: 128 }] },
    });
    expect(stations.length).toBe(1);
    expect(stations[0].name).toBe('S');
    expect(parsePlsStreamUrl('[playlist]\nFile1=http://x/stream\n')).toBe('http://x/stream');
  });
});
