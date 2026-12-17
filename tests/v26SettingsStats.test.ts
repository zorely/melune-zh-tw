import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';

const mocks = vi.hoisted(() => {
  const kv = new Map<string, unknown>();
  const player: Record<string, ReturnType<typeof vi.fn>> = {};
  const mk = (impl?: (...args: never[]) => unknown) =>
    vi.fn(impl ?? (async () => undefined));
  for (const name of [
    'setEqPreset',
    'setEqBands',
    'clearSpatialEffect',
    'applySpatialEffect',
    'setSpatialEffectWetMix',
    'setTransitionConfig',
    'setTransitionFadeMs',
    'setLoudnessConfig',
    'setVolumeLeveling',
    'setOutputGainDb',
    'setNativeLiveLyricSyncEnabled',
    'setLiveLyric',
    'setAudioCacheMaxMb',
    'setPlaybackPolicy',
    'setParametricEq',
    'setCompressorConfig',
    'setReverbPreset',
    'setPitchRatio',
    'setOutputMode',
    'setDitherEnabled',
    'setLyricDisplayModes',
    'setUsbAudioConfig',
    'getUsbAudioState',
    'requestUsbAudioPermission',
    'getSignalPath',
  ]) {
    player[name] = mk();
  }
  player.setReverseEnabled = vi.fn(async () => ({ ok: true }));
  return { kv, player };
});

vi.mock('@/native/echoPlayer', () => ({ echoPlayer: mocks.player }));
vi.mock('@/native/echoSystem', () => ({
  echoSystem: {
    kvGetJson: vi.fn(async (key: string, fallback: unknown) =>
      mocks.kv.has(key) ? mocks.kv.get(key) : fallback,
    ),
    kvSetJson: vi.fn(async (key: string, value: unknown) => {
      mocks.kv.set(key, value);
    }),
    setStatusBarStyle: vi.fn(async () => undefined),
    setHapticsEnabled: vi.fn(async () => undefined),
    setDesktopLyricsConfig: vi.fn(async () => undefined),
  },
}));
vi.mock('@/platform/runtime', () => ({
  isDesktopRuntime: () => false,
  isDesktopUiMode: () => false,
  sanitizeUiFormFactorMode: (raw: unknown) =>
    raw === 'mobile' || raw === 'car' || raw === 'tv' ? raw : 'auto',
}));
vi.mock('@/platform/tauriBridges', () => ({
  tauriSystemBridge: { setCloseToTray: vi.fn(async () => undefined) },
}));
vi.mock('@/i18n', () => ({
  applyLocaleToDocument: vi.fn(),
  resolveEffectiveLocale: (loc: string) => (loc === 'system' ? 'zh-TW' : loc),
}));

import {
  sanitizeCompressorConfig,
  sanitizeParametricEqPreset,
  sanitizePitchRatio,
  useSettingsStore,
} from '@/stores/settings';
import {
  cleanMonthlyBuckets,
  deriveMonthlyFromDaily,
  mergeMonthlyMax,
  useStatsStore,
} from '@/stores/stats';
import { zhCN, zhTW, enUS } from '@/i18n/messages';
import type { Song } from '@/types/music';

const PRESET = {
  name: 'HD600 校正',
  inputGainDb: -6,
  outputGainDb: 0,
  bands: [
    { type: 'low-shelf' as const, frequencyHz: 105, gainDb: 4, q: 0.7, enabled: true },
    { type: 'peaking' as const, frequencyHz: 1000, gainDb: -3, q: 1.41, enabled: true },
  ],
};

beforeEach(() => {
  setActivePinia(createPinia());
  mocks.kv.clear();
  for (const fn of Object.values(mocks.player)) fn.mockClear();
  mocks.player.setReverseEnabled.mockImplementation(async () => ({ ok: true }));
});

describe('v2.6 settings sanitizers', () => {
  it('參數 EQ 壞資料退回安全值、頻段上限與範圍夾制', () => {
    expect(sanitizeParametricEqPreset(null)).toBeNull();
    const clean = sanitizeParametricEqPreset({
      name: ' x ',
      inputGainDb: 99,
      bands: [{ type: 'bogus', frequencyHz: 1, gainDb: -99, q: 0 }],
    });
    expect(clean).toMatchObject({ name: 'x', inputGainDb: 24 });
    expect(clean?.bands[0]).toEqual({
      type: 'peaking',
      frequencyHz: 10,
      gainDb: -24,
      q: 0.1,
      enabled: true,
    });
  });

  it('壓限與變調預設/夾制', () => {
    expect(sanitizeCompressorConfig(undefined)).toEqual({
      enabled: false,
      thresholdDb: -18,
      ratio: 3,
      attackMs: 10,
      releaseMs: 180,
      makeupDb: 0,
    });
    expect(sanitizePitchRatio(9)).toBe(2);
    expect(sanitizePitchRatio('bad')).toBe(1);
  });
});

describe('v2.6 settings store', () => {
  it('舊設定遷移：eqMode=graphic、showLockScreenLyrics 同步車載與通知', async () => {
    mocks.kv.set('settings.v1', { showLockScreenLyrics: true, eqPreset: 'rock' });
    const settings = useSettingsStore();
    await settings.hydrate();
    expect(settings.eqMode).toBe('graphic');
    expect(settings.carBluetoothLyricsEnabled).toBe(true);
    expect(settings.notificationLyricsEnabled).toBe(true);
    expect(settings.usbPromptOnInsert).toBe(true);
    expect(settings.reverbWetMix).toBe(0.35);
    expect(settings.usbDigitalVolumePercent).toBe(70);
    expect(settings.usbHardwareVolumeDb).toBe(-20);
    const snap = settings.exportSnapshot();
    expect(snap.eqMode).toBe('graphic');
    expect(snap.parametricEqPreset).toBeNull();
    expect(snap.compressorConfig.enabled).toBe(false);
  });

  it('圖形/參數切換不互相覆寫，parametric 時 eqPreset watcher 不誤觸', async () => {
    const settings = useSettingsStore();
    await settings.hydrate();
    settings.setEqBandGain(0, 5);
    const graphicBands = [...settings.eqBands];
    settings.applyParametricEqPreset(PRESET);
    expect(settings.eqMode).toBe('parametric');
    expect(settings.eqBands).toEqual(graphicBands);
    expect(mocks.player.setParametricEq).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'HD600 校正' }),
    );
    mocks.player.setEqPreset.mockClear();
    settings.eqPreset = 'jazz';
    await nextTick();
    expect(mocks.player.setEqPreset).not.toHaveBeenCalled();
    expect(settings.eqBands).toEqual(graphicBands);
    settings.setEqMode('graphic');
    expect(settings.parametricEqPreset?.name).toBe('HD600 校正');
    expect(settings.eqBands).toEqual(graphicBands);
  });

  it('預設儲存/刪除與預覽不覆寫目前預設', async () => {
    const settings = useSettingsStore();
    await settings.hydrate();
    settings.applyParametricEqPreset(PRESET);
    expect(settings.saveParametricEqPreset('我的校正')?.name).toBe('我的校正');
    expect(settings.parametricEqPresets.map((p) => p.name)).toEqual(['我的校正']);
    settings.applyParametricEqPreset(
      { ...PRESET, name: '預覽' },
      { saveAsCurrent: false },
    );
    expect(settings.parametricEqPreset?.name).toBe('我的校正');
    expect(settings.deleteParametricEqPreset('我的校正')).toBe(true);
    expect(settings.parametricEqPresets).toEqual([]);
  });

  it('混響與空間音效互斥（雙向）', async () => {
    const settings = useSettingsStore();
    await settings.hydrate();
    settings.setSpatialEffectState({ id: 'sp1', name: '空間', source: 'local' });
    settings.setReverbPreset('hall', 0.4);
    expect(settings.spatialEffectId).toBe('');
    expect(mocks.player.clearSpatialEffect).toHaveBeenCalled();
    expect(mocks.player.setReverbPreset).toHaveBeenCalledWith('hall', 0.4);
    settings.setSpatialEffectState({ id: 'sp2', name: '空間2', source: 'local' });
    expect(settings.reverbPresetId).toBe('');
    expect(mocks.player.setReverbPreset).toHaveBeenLastCalledWith('', 0.4);
  });

  it('倒放 native 失敗回滾並回傳錯誤', async () => {
    const settings = useSettingsStore();
    await settings.hydrate();
    mocks.player.setReverseEnabled.mockImplementation(async () => ({
      ok: false,
      error: '串流不支援倒放',
    }));
    const res = await settings.setReverseEnabled(true);
    expect(res).toEqual({ ok: false, error: '串流不支援倒放' });
    expect(settings.reverseEnabled).toBe(false);
  });

  it('USB fromNative 回報不重複推原生；一般切換會推', async () => {
    const settings = useSettingsStore();
    await settings.hydrate();
    mocks.player.setUsbAudioConfig.mockClear();
    settings.setUsbExclusiveEnabled(true);
    expect(mocks.player.setUsbAudioConfig).toHaveBeenCalledTimes(1);
    expect(mocks.player.setUsbAudioConfig).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, promptOnInsert: true, volumeMode: 'digital' }),
    );
    settings.setUsbExclusiveEnabled(false, { fromNative: true });
    await nextTick();
    expect(settings.usbExclusiveEnabled).toBe(false);
    expect(mocks.player.setUsbAudioConfig).toHaveBeenCalledTimes(1);
  });

  it('歌詞模式：floating 連動桌面歌詞、off 連動關閉、舊欄位同步', async () => {
    const settings = useSettingsStore();
    await settings.hydrate();
    settings.setLyricDisplayModes({ statusBarMode: 'floating' });
    expect(settings.desktopLyricsEnabled).toBe(true);
    settings.setLyricDisplayModes({ statusBarMode: 'off', carBluetooth: true });
    expect(settings.desktopLyricsEnabled).toBe(false);
    expect(settings.showLockScreenLyrics).toBe(true);
    expect(mocks.player.setLyricDisplayModes).toHaveBeenLastCalledWith({
      carBluetooth: true,
      notification: false,
      statusBarMode: 'off',
    });
  });

  it('隱藏清單與短曲目過濾進 export/import', async () => {
    const settings = useSettingsStore();
    await settings.hydrate();
    settings.hideSong('k1');
    settings.hideSong('k1');
    settings.hideFolder('/music/live');
    settings.setFilterUnder60Sec(true);
    const snap = settings.exportSnapshot();
    expect(snap.hiddenSongKeys).toEqual(['k1']);
    expect(snap.hiddenFolders).toEqual(['/music/live']);
    expect(snap.filterUnder60Sec).toBe(true);
    settings.clearHidden();
    expect(settings.hiddenSongKeys).toEqual([]);
    await settings.importSnapshot(snap);
    expect(settings.hiddenSongKeys).toEqual(['k1']);
    settings.unhideSong('k1');
    settings.unhideFolder('/music/live');
    expect(settings.hiddenFolders).toEqual([]);
  });
});

describe('v2.6 stats monthly', () => {
  it('月度桶純函式：清洗、由 daily 推導、max 合併', () => {
    expect(cleanMonthlyBuckets({ '2026-13': { seconds: 1, plays: 1 }, '2026-01': { seconds: -5, plays: 2 } })).toEqual({
      '2026-01': { seconds: 0, plays: 2 },
    });
    expect(
      deriveMonthlyFromDaily({
        '2026-01-02': { seconds: 60, plays: 1 },
        '2026-01-20': { seconds: 120, plays: 2 },
        '2026-02-01': { seconds: 30, plays: 1 },
      }),
    ).toEqual({
      '2026-01': { seconds: 180, plays: 3 },
      '2026-02': { seconds: 30, plays: 1 },
    });
    expect(
      mergeMonthlyMax(
        { '2026-01': { seconds: 100, plays: 5 } },
        { '2026-01': { seconds: 80, plays: 9 } },
      ),
    ).toEqual({ '2026-01': { seconds: 100, plays: 9 } });
  });

  it('recordSongPlay/addListeningDeltaSec 同步月度桶與 album，年度欄位暴露', async () => {
    const stats = useStatsStore();
    await stats.importSnapshot({
      daily: { '2025-12-31': { seconds: 600, plays: 3 } },
      songs: {},
      artists: {},
    } as never);
    expect(stats.monthlyStats['2025-12']).toEqual({ seconds: 600, plays: 3 });
    expect(stats.statsStartedAt).toBe('2025-12-01');

    const song = {
      id: 's1',
      hash: 'ABC',
      title: '歌',
      artist: '歌手',
      album: '專輯甲',
      duration: 200,
      coverUrl: '',
    } as Song;
    stats.recordSongPlay(song);
    stats.addListeningDeltaSec(10);
    const month = new Date().toISOString().slice(0, 7);
    // 本地月份可能與 UTC 差一天，改由 monthlyStats 找非 2025-12 的桶
    const current = Object.entries(stats.monthlyStats).find(([k]) => k !== '2025-12');
    expect(current?.[1]).toEqual({ seconds: 10, plays: 1 });
    expect(month).toBeTruthy();
    expect(stats.annualSongs[0]).toMatchObject({ title: '歌', album: '專輯甲', count: 1 });
    expect(stats.annualArtists).toEqual({ 歌手: 1 });
    const snap = stats.exportSnapshot();
    expect(snap.monthly?.['2025-12']).toEqual({ seconds: 600, plays: 3 });
    expect(snap.own?.monthly?.['2025-12']).toEqual({ seconds: 600, plays: 3 });
    expect(stats.exportOwnShard('dev1', 'android').monthly?.['2025-12']).toEqual({
      seconds: 600,
      plays: 3,
    });
  });

  it('peer 分片月度 max 合併、舊分片由 daily 推導、album 保留', async () => {
    const stats = useStatsStore();
    await stats.mergePeerShards(
      {
        peer1: {
          deviceId: 'peer1',
          totalSeconds: 900,
          totalPlays: 4,
          daily: { '2026-03-05': { seconds: 300, plays: 2 } },
          songs: {
            k1: {
              key: 'k1',
              title: '歌',
              artist: '歌手',
              album: '專輯乙',
              coverUrl: '',
              count: 4,
              lastPlayedAt: 1,
            },
          },
          updatedAt: 1,
        },
      },
      'self',
    );
    expect(stats.monthlyStats['2026-03']).toEqual({ seconds: 300, plays: 2 });
    expect(stats.annualSongs[0].album).toBe('專輯乙');
    // 重複合併同一分片不重複計
    await stats.mergePeerShards(
      {
        peer1: {
          deviceId: 'peer1',
          totalSeconds: 900,
          totalPlays: 4,
          daily: { '2026-03-05': { seconds: 300, plays: 2 } },
          monthly: { '2026-03': { seconds: 900, plays: 4 } },
          songs: {},
          updatedAt: 2,
        },
      },
      'self',
    );
    expect(stats.monthlyStats['2026-03']).toEqual({ seconds: 900, plays: 4 });
  });
});

describe('v2.6 i18n keys', () => {
  it('audioV26/libraryV26 三語齊全', () => {
    const keys = Object.keys(zhCN).filter(
      (k) => k.startsWith('audioV26.') || k.startsWith('libraryV26.'),
    );
    expect(keys.length).toBeGreaterThan(100);
    for (const k of keys) {
      expect(zhTW[k as keyof typeof zhTW], k).toBeTruthy();
      expect(enUS[k as keyof typeof enUS], k).toBeTruthy();
    }
  });
});
