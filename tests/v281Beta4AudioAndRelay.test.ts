import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { computeCoverCarouselLayout } from '@/utils/heroMorph';
import {
  APP_REPO,
  buildManifestCandidateUrls,
  FALLBACK_APP_VERSION,
} from '@/services/update/updateService';
import { DEFAULT_PLUGIN_REGISTRY_URL } from '@/services/plugins/types';
import {
  formatDevicePlatformLabel,
  useConnectStore,
} from '@/services/sync/meluneConnectService';
import { useSettingsStore } from '@/stores/settings';
import { usePlayerStore } from '@/stores/player';

const rootDir = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(rootDir, rel), 'utf8');

describe('MELUNE v2.8.1-beta.4 — Audio Stability, Dynamic FM, Tray Console, HaydenXue & Connect 2.0', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('1. Migrates all GitHub URLs to HaydenXue while preserving permanent Android/Tauri package identities', () => {
    expect(APP_REPO).toBe('zorely/miyin'); // zh-TW fork update channel
    expect(DEFAULT_PLUGIN_REGISTRY_URL).toBe('https://raw.githubusercontent.com/zorely/miyin/plugins/melune-registry.json'); // 1.0.0 正式版商店伺服器放使用者 GitHub
    expect(FALLBACK_APP_VERSION).toBe('1.0.0');

    const manifests = buildManifestCandidateUrls('auto', '', 'beta', 'android');
    expect(manifests.some((m) => m.url.includes('zorely/miyin'))).toBe(true);
    expect(manifests.some((m) => m.url.includes('xhd2005/puretone'))).toBe(false);

    const desktopPluginsSrc = read('src/desktop/desktopPlugins.ts');
    expect(desktopPluginsSrc).toContain('zorely/miyin/plugins/melune-desktop-registry.json');

    const pluginsStoreSrc = read('src/stores/plugins.ts');
    expect(pluginsStoreSrc).toContain('LEGACY_PLUGIN_REGISTRY_REPO'); // auto-migration mapping
    expect(pluginsStoreSrc).toContain('DEFAULT_PLUGIN_REGISTRY_URL');

    // Permanent immutable identities MUST NOT change (breaks overwrite installs & Windows Keyring!)
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('applicationId "com.meinmusic"');
    expect(gradle).toContain('versionCode 1');
    expect(gradle).toContain('versionName "1.0.0"');

    const tauriConf = JSON.parse(read('src-tauri/tauri.conf.json'));
    expect(tauriConf.identifier).toBe('com.meinmusic');
    expect(tauriConf.version).toBe('1.0.0');
  });

  it('2. Hardens PC audio engine against crackling, weak-network stutter, and adds Bluetooth A2DP auto-routing', () => {
    const dspRs = read('src-tauri/src/audio/dsp.rs');
    expect(dspRs).toContain('pub struct DspAtomics');
    expect(dspRs).toContain('pub fn soft_limit');
    expect(dspRs).toContain('fallback_linear_gain');

    const mixerRs = read('src-tauri/src/audio/mixer.rs');
    expect(mixerRs).toContain('dsp_atomics');
    expect(mixerRs).toContain('stream_error_flag');
    expect(mixerRs).toContain('rebuffering');
    expect(mixerRs).toContain('192_000 * 2');
    expect(mixerRs).toContain('commit_output_sample_rate_change');

    const decoderRs = read('src-tauri/src/audio/decoder.rs');
    expect(decoderRs).toContain('is_bluetooth_handsfree_name');
    expect(decoderRs).toContain('pick_preferred_stereo_name');
    expect(decoderRs).toContain('跟隨系統預設');

    const cacheRs = read('src-tauri/src/audio/cache.rs');
    expect(cacheRs).toContain('compute_initial_prebuffer_bytes');
    expect(cacheRs).toContain('Range');

    const modRs = read('src-tauri/src/audio/mod.rs');
    expect(modRs).toContain('echo-player://output-device-changed');
    expect(modRs).toContain('is_buffering');
  });

  it('3. Recovers Android Bluetooth hot-connect audio route & hardware volume stream cleanly', () => {
    const mainActivity = read('android/app/src/main/java/com/xhd2005/puretone/MainActivity.kt');
    expect(mainActivity).toContain('volumeControlStream = AudioManager.STREAM_MUSIC');

    const serviceKt = read('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(serviceKt).toContain('AudioDeviceCallback');
    expect(serviceKt).toContain('recoverAudioRouteForExternalOutput');
    expect(serviceKt).toContain('isExternalMusicOutputDeviceType');
    expect(serviceKt).toContain('shouldResetStuckAudioMode');
    expect(serviceKt).toContain('focusDuckFactor = 1.0f');
  });

  it('4. Decouples NowPlaying 3-slot cover swipe (zero off-side opacity) & unifies sheet tab transitions to Apple .ios-tab fade', () => {
    // Inactive side covers MUST stay opacity: 0 when idle so recycled slots never flash behind center cover
    const idleLayout = computeCoverCarouselLayout(0, 390, 0);
    expect(idleLayout.current.opacity).toBe(1);
    expect(idleLayout.prev.opacity).toBe(0);
    expect(idleLayout.next.opacity).toBe(0);

    const npSrc = read('src/components/NowPlayingSheet.vue');
    expect(npSrc).toContain('np-ring-slot-box');
    expect(npSrc).toContain('getSlotBoxStyle');
    expect(npSrc).toContain('upcomingNextSong');

    const appleCss = read('src/styles/apple-music.css');
    expect(appleCss).toContain('.pt-pane.is-active');
    expect(appleCss).not.toContain('box-shadow: -14px 0 34px');
    expect(appleCss).toContain('.fm-cover-fade-enter-active');
  });

  it('5. Dynamically updates Personal FM poster cover & persists lastFmSong across PC and Mobile', () => {
    const player = usePlayerStore();
    expect(player.lastFmSong).toBeNull();

    const desktopHome = read('src/desktop/views/DesktopHomeView.vue');
    expect(desktopHome).toContain('fmHeroCover');
    expect(desktopHome).toContain('fm-cover-fade');

    const mobileHome = read('src/views/HomeView.vue');
    expect(mobileHome).toContain('fmHeroCover');
    expect(mobileHome).toContain('fm-cover-fade');

    const fmView = read('src/views/PersonalFmView.vue');
    expect(fmView).toContain('coverUrl: st.coverUrl');
  });

  it('6. Ships PC zero-gutter floating GPU scrollbars, responsive dock volume clamp, and custom Liquid Glass tray console', () => {
    const glassCss = read('src/desktop/desktop-glass.css');
    expect(glassCss).toContain('scrollbar-width: none !important;');
    expect(glassCss).toContain('.dt-floating-scrollbar');
    expect(glassCss).toContain('.dt-floating-scrollbar-thumb');

    const dockSrc = read('src/desktop/DesktopPlayerDock.vue');
    expect(dockSrc).toContain('@container (max-width: 860px)');
    expect(dockSrc).toContain('@container (max-width: 720px)');
    expect(dockSrc).toContain('@container (max-width: 500px)');

    const caps = JSON.parse(read('src-tauri/capabilities/default.json'));
    expect(caps.windows).toContain('tray-menu');

    const trayVue = read('src/desktop/DesktopTrayMenuWindow.vue');
    expect(trayVue).toContain('data-desktop-tray-menu');
    expect(trayVue).not.toContain(':global(.dark)');

    const libRs = read('src-tauri/src/lib.rs');
    expect(libRs).toContain('echo_sys_sync_tray_state');
    expect(libRs).toContain('echo_sys_tray_action');
    expect(libRs).toContain('index.html?window=tray-menu');
  });

  it('7. Powers three-device symmetric MELUNE Connect 2.0 (Phone/Tablet/PC host, Push-Next, Continue-Playing, Exclusive Playback)', () => {
    expect(formatDevicePlatformLabel('windows')).toBe('電腦');
    expect(formatDevicePlatformLabel('android-tablet')).toBe('平板');
    expect(formatDevicePlatformLabel('android-phone')).toBe('手機');

    const settings = useSettingsStore();
    expect(typeof settings.connectAllowControlled).toBe('boolean');
    expect(settings.connectExclusivePlayback).toBe(true);
    expect(settings.connectContinuePromptEnabled).toBe(true);

    const connect = useConnectStore();
    connect.configureSmartBehavior({
      isLocalPlaying: () => false,
      isContinuePromptEnabled: () => true,
      isExclusivePlaybackEnabled: () => true,
    });
    connect.activeRemoteHost = {
      deviceId: 'tab-1',
      deviceName: 'Xiaomi Pad',
      platform: 'android-tablet',
      hostIp: '192.168.1.42',
      port: 43828,
      token: 'tok',
      lastSeenAt: Date.now(),
    };
    connect.connectionState = 'connected';
    connect.remoteStatus = {
      deviceId: 'tab-1',
      deviceName: 'Xiaomi Pad',
      playback: {
        title: '夢のしずく',
        artist: '松たか子',
        album: 'いつかの季節',
        coverUrl: 'https://example.com/cover.jpg',
        isPlaying: true,
        positionMs: 42000,
        durationMs: 304000,
        volume: 0.8,
        playMode: 'sequence',
        isFavorite: true,
        lyricLine: '夢のしずく',
        nextLyricLine: 'こぼれ落ちて',
        qualityLabel: 'FLAC',
        queueJson: '[]',
        currentIndex: 0,
        statsJson: '{}',
      },
    };

    connect.evaluateContinuePlayingPrompt(false);
    expect(connect.continuePlayingPrompt?.deviceName).toBe('Xiaomi Pad');
    expect(connect.continuePlayingPrompt?.platform).toBe('android-tablet');
    expect(connect.continuePlayingPrompt?.title).toBe('夢のしずく');

    // Dismissing hides the prompt for the same track until song changes
    connect.dismissContinuePlayingPrompt();
    expect(connect.continuePlayingPrompt).toBeNull();
    connect.evaluateContinuePlayingPrompt(false);
    expect(connect.continuePlayingPrompt).toBeNull();

    // Verify native Kotlin symmetric LAN host & Rust no_proxy LAN bridge exist
    const kotlinHost = read('android/app/src/main/java/com/xhd2005/puretone/plugins/MeluneLanHostServer.kt');
    expect(kotlinHost).toContain('/api/v1/queue/insert-next');
    expect(kotlinHost).toContain('/api/v1/stream/local');
    expect(kotlinHost).toContain('android-tablet');

    const rustHttp = read('src-tauri/src/http.rs');
    expect(rustHttp).toContain('echo_connect_lan_http_request');
    expect(rustHttp).toContain('is_private_lan_host');

    const rustConnect = read('src-tauri/src/connect.rs');
    expect(rustConnect).toContain('/api/v1/queue/insert-next');
  });
});
