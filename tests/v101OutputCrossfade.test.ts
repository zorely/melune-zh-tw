import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildOutputDeviceIdentity,
  classifyAndroidOutputType,
  DEFAULT_OUTPUT_PROFILE_SETTINGS,
  findOutputProfile,
  removeOutputProfile,
  renameOutputProfile,
  resolveOutputDeviceSwitch,
  sanitizeOutputProfiles,
  upsertOutputProfile,
  type OutputProfileSettings,
} from '@/services/output/outputProfiles';
import {
  crossfadeSettingsFromLegacyTransition,
  resolveCrossfadeDecision,
  sanitizeCrossfadeSettings,
} from '@/services/playback/crossfadePolicy';
import { zhTW } from '@/i18n/messages';

const settingsWith = (patch: Partial<OutputProfileSettings>): OutputProfileSettings => ({
  ...DEFAULT_OUTPUT_PROFILE_SETTINGS,
  eqBands: [...DEFAULT_OUTPUT_PROFILE_SETTINGS.eqBands],
  compressorConfig: { ...DEFAULT_OUTPUT_PROFILE_SETTINGS.compressorConfig },
  ...patch,
});

describe('v1.0.1 per-output 裝置識別', () => {
  it('Android type 分類：喇叭／有線／藍牙／USB／HDMI／未知', () => {
    expect(classifyAndroidOutputType(2)).toBe('speaker');
    expect(classifyAndroidOutputType(4)).toBe('wired');
    expect(classifyAndroidOutputType(8)).toBe('bluetooth');
    expect(classifyAndroidOutputType(26)).toBe('bluetooth');
    expect(classifyAndroidOutputType(11)).toBe('usb');
    expect(classifyAndroidOutputType(22)).toBe('usb');
    expect(classifyAndroidOutputType(9)).toBe('hdmi');
    expect(classifyAndroidOutputType(999)).toBe('unknown');
  });

  it('同一裝置名稱正規化後鍵穩定（大小寫與空白不影響）', () => {
    const a = buildOutputDeviceIdentity({ nativeType: 8, name: '  AirPods   Pro ' });
    const b = buildOutputDeviceIdentity({ nativeType: 8, name: 'airpods pro' });
    expect(a.key).toBe(b.key);
    expect(a.kind).toBe('bluetooth');
  });

  it('USB DAC 以 VID:PID + 名稱區分同名裝置', () => {
    const a = buildOutputDeviceIdentity({
      kind: 'usb', name: 'USB DAC', nativeType: 11, vendorId: 0x1234, productId: 0x5678,
    });
    const b = buildOutputDeviceIdentity({
      kind: 'usb', name: 'USB DAC', nativeType: 11, vendorId: 0x1234, productId: 0x9999,
    });
    expect(a.key).not.toBe(b.key);
    expect(a.key).toContain('1234:5678');
  });

  it('未知裝置用預設檔鍵、不崩潰', () => {
    expect(buildOutputDeviceIdentity(null).key).toBe('unknown:default');
    expect(buildOutputDeviceIdentity(undefined).kind).toBe('unknown');
    expect(buildOutputDeviceIdentity({ name: '' }).key).toBe('unknown:default');
    expect(buildOutputDeviceIdentity({ nativeType: 2, name: '' }).key).toBe('speaker:builtin');
  });
});

describe('v1.0.1 per-output 設定檔套用與切換', () => {
  const speaker = buildOutputDeviceIdentity({ nativeType: 2, name: 'Pixel' });
  const bluetooth = buildOutputDeviceIdentity({ nativeType: 8, name: 'AirPods Pro' });
  const usb = buildOutputDeviceIdentity({
    kind: 'usb', name: ' dongle DAC ', nativeType: 11, vendorId: 0x2fc6, productId: 0xf06a,
  });

  it('新裝置首次出現以目前設定建檔、不套用（不改變聲音）', () => {
    const current = settingsWith({ eqPreset: 'bass', outputGainDb: 4.5 });
    const result = resolveOutputDeviceSwitch([], bluetooth, current, 1000);
    expect(result.matched).toBe(false);
    expect(result.applySettings).toBeNull();
    expect(findOutputProfile(result.profiles, bluetooth.key)?.settings.eqPreset).toBe('bass');
  });

  it('切回已知裝置套用其設定檔（EQ／增益／輸出模式各自獨立）', () => {
    let profiles = upsertOutputProfile(
      [], speaker, settingsWith({ eqPreset: 'flat', outputGainDb: 0, outputMode: 'auto' }), 1000,
    );
    profiles = upsertOutputProfile(
      profiles, bluetooth,
      settingsWith({ eqPreset: 'vocal', outputGainDb: 6, outputMode: 'float' }),
      2000,
    );
    profiles = upsertOutputProfile(
      profiles, usb,
      settingsWith({ eqMode: 'parametric', usbDigitalVolumePercent: 42, outputMode: 'int16' }),
      3000,
    );

    const toBluetooth = resolveOutputDeviceSwitch(profiles, bluetooth, settingsWith({}), 4000);
    expect(toBluetooth.matched).toBe(true);
    expect(toBluetooth.applySettings?.eqPreset).toBe('vocal');
    expect(toBluetooth.applySettings?.outputGainDb).toBe(6);
    expect(toBluetooth.applySettings?.outputMode).toBe('float');

    const toUsb = resolveOutputDeviceSwitch(profiles, usb, settingsWith({}), 5000);
    expect(toUsb.applySettings?.eqMode).toBe('parametric');
    expect(toUsb.applySettings?.usbDigitalVolumePercent).toBe(42);

    const toSpeaker = resolveOutputDeviceSwitch(profiles, speaker, settingsWith({}), 6000);
    expect(toSpeaker.applySettings?.outputGainDb).toBe(0);
  });

  it('編輯記錄只覆寫目前裝置設定檔，保留自訂名稱', () => {
    let profiles = upsertOutputProfile([], bluetooth, settingsWith({ eqPreset: 'pop' }), 1000);
    profiles = renameOutputProfile(profiles, bluetooth.key, '我的耳機');
    profiles = upsertOutputProfile(profiles, bluetooth, settingsWith({ eqPreset: 'jazz' }), 2000);
    const profile = findOutputProfile(profiles, bluetooth.key);
    expect(profile?.settings.eqPreset).toBe('jazz');
    expect(profile?.displayName).toBe('我的耳機');
    expect(profiles).toHaveLength(1);
  });

  it('刪除與清洗壞資料', () => {
    const profiles = upsertOutputProfile([], speaker, settingsWith({}), 1000);
    expect(removeOutputProfile(profiles, speaker.key)).toEqual([]);
    expect(sanitizeOutputProfiles(null)).toEqual([]);
    expect(sanitizeOutputProfiles([{ key: '' }, 'junk', null])).toEqual([]);
    const cleaned = sanitizeOutputProfiles([
      { key: 'bluetooth:x', kind: 'bluetooth', settings: { eqBands: [99], outputGainDb: 99 } },
    ]);
    expect(cleaned[0].settings.eqBands).toHaveLength(10);
    expect(cleaned[0].settings.outputGainDb).toBe(DEFAULT_OUTPUT_PROFILE_SETTINGS.outputGainDb);
  });
});

describe('v1.0.1 crossfade 細則決策', () => {
  const base = sanitizeCrossfadeSettings({
    autoEnabled: true,
    autoDurationMs: 6000,
    manualEnabled: true,
    manualDurationMs: 800,
    gaplessEnabled: false,
  });

  it('自動與手動分開時長', () => {
    expect(resolveCrossfadeDecision({ settings: base, trigger: 'auto', usbExclusiveEnabled: false }))
      .toEqual({ action: 'crossfade', durationMs: 6000, reason: 'auto-crossfade' });
    expect(resolveCrossfadeDecision({ settings: base, trigger: 'manual', usbExclusiveEnabled: false }))
      .toEqual({ action: 'crossfade', durationMs: 800, reason: 'manual-crossfade' });
  });

  it('自動關閉不影響手動，手動關閉不影響自動', () => {
    const autoOff = { ...base, autoEnabled: false };
    expect(resolveCrossfadeDecision({ settings: autoOff, trigger: 'auto', usbExclusiveEnabled: false }).action)
      .toBe('cut');
    expect(resolveCrossfadeDecision({ settings: autoOff, trigger: 'manual', usbExclusiveEnabled: false }).action)
      .toBe('crossfade');
    const manualOff = { ...base, manualEnabled: false };
    expect(resolveCrossfadeDecision({ settings: manualOff, trigger: 'manual', usbExclusiveEnabled: false }).action)
      .toBe('cut');
    expect(resolveCrossfadeDecision({ settings: manualOff, trigger: 'auto', usbExclusiveEnabled: false }).action)
      .toBe('crossfade');
  });

  it('gapless 與自動 crossfade 互斥，手動短淡入不受影響', () => {
    const gapless = sanitizeCrossfadeSettings({ ...base, gaplessEnabled: true });
    expect(gapless.autoEnabled).toBe(false);
    expect(resolveCrossfadeDecision({ settings: gapless, trigger: 'auto', usbExclusiveEnabled: false }))
      .toEqual({ action: 'gapless', durationMs: 0, reason: 'gapless' });
    expect(resolveCrossfadeDecision({ settings: gapless, trigger: 'manual', usbExclusiveEnabled: false }))
      .toEqual({ action: 'crossfade', durationMs: 800, reason: 'manual-crossfade' });
  });

  it('USB 獨佔一律禁用 crossfade（自動與手動）', () => {
    expect(resolveCrossfadeDecision({ settings: base, trigger: 'auto', usbExclusiveEnabled: true }))
      .toEqual({ action: 'cut', durationMs: 0, reason: 'usb-exclusive' });
    expect(resolveCrossfadeDecision({ settings: base, trigger: 'manual', usbExclusiveEnabled: true }))
      .toEqual({ action: 'cut', durationMs: 0, reason: 'usb-exclusive' });
  });

  it('時長清洗夾在範圍內', () => {
    const cleaned = sanitizeCrossfadeSettings({
      autoEnabled: true, autoDurationMs: 999999, manualEnabled: true,
      manualDurationMs: 10, gaplessEnabled: false,
    });
    expect(cleaned.autoDurationMs).toBe(10000);
    expect(cleaned.manualDurationMs).toBe(200);
  });

  it('舊 transitionMode 遷移保留聽感', () => {
    expect(crossfadeSettingsFromLegacyTransition('gapless', 1500)).toMatchObject({
      gaplessEnabled: true, autoEnabled: false, manualEnabled: true, manualDurationMs: 300,
    });
    expect(crossfadeSettingsFromLegacyTransition('rhythm', 4500)).toMatchObject({
      autoEnabled: true, autoDurationMs: 4500, manualEnabled: true, manualDurationMs: 1700,
    });
    expect(crossfadeSettingsFromLegacyTransition('fade', 3000)).toMatchObject({
      autoEnabled: true, autoDurationMs: 3000, manualDurationMs: 1300,
    });
    expect(crossfadeSettingsFromLegacyTransition('off', 0)).toMatchObject({
      autoEnabled: false, manualEnabled: false, gaplessEnabled: false,
    });
  });
});

describe('v1.0.1 接線（設定頁與雙 deck，非假開關）', () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

  it('設定頁有 crossfade 細則、互斥與 USB 提示、設定檔面板', () => {
    const panel = read('src/components/AudioEngineSettingsPanel.vue');
    expect(panel).toContain('data-crossfade-auto-toggle');
    expect(panel).toContain('data-crossfade-manual-toggle');
    expect(panel).toContain('data-crossfade-gapless-hint');
    expect(panel).toContain('data-crossfade-usb-hint');
    expect(panel).toContain('OutputProfilesPanel');
    const profiles = read('src/components/OutputProfilesPanel.vue');
    expect(profiles).toContain('data-output-profiles-empty');
    expect(profiles).toContain('data-output-profile-delete');
    expect(profiles).toContain('data-output-profile-overwrite');
  });

  it('手動切歌經決策把時長傳給雙 deck，原生同步細則', () => {
    const player = read('src/stores/player.ts');
    expect(player).toContain('resolveCrossfadeDecision');
    expect(player).toContain('fadeDurationMs: manualDecision.durationMs');
    const settings = read('src/stores/settings.ts');
    expect(settings).toContain('crossfadeManualDurationMs: crossfade.value.manualDurationMs');
    expect(settings).toContain('handleOutputDeviceChanged');
    const service = read(
      'android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt',
    );
    expect(service).toContain('crossfadeManualEnabled');
    expect(service).toContain('onAudioDevicesRemoved');
    expect(service).toContain('fun currentOutputDevice()');
  });

  it('繁體文案存在', () => {
    expect(zhTW['settings.outputProfileTitle']).toBe('輸出裝置設定檔');
    expect(zhTW['settings.crossfadeGaplessHint']).toContain('無縫銜接');
    expect(zhTW['settings.crossfadeUsbHint']).toContain('USB 獨佔');
    expect(zhTW['settings.outputProfileEmptyTitle']).toBe('尚無設定檔');
  });
});
