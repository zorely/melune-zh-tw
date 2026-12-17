import fs from 'node:fs';
import path from 'node:path';
import { createPinia, setActivePinia } from 'pinia';
import { parse as parseSfc, compileTemplate } from 'vue/compiler-sfc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDraggableSheet } from '../src/composables/useDraggableSheet';
import { useNetworkStore, notifySlowRequestDelta } from '../src/stores/network';
import { usePluginsStore } from '../src/stores/plugins';
import { useUiStore } from '../src/stores/ui';
import { usePlayerStore } from '../src/stores/player';
import { useSettingsStore } from '../src/stores/settings';
import { kugouApi } from '../src/services/kugou/kugouEngine';
import { echoPlayer } from '../src/native/echoPlayer';
import { FALLBACK_APP_VERSION } from '../src/services/update/updateService';
import { extractVersionChangelog } from '../src/utils/changelogParser';
import { enUS, zhCN, zhTW } from '../src/i18n/messages';
import { pluginRuntime } from '../src/services/plugins/pluginRuntime';
import router from '../src/router';

const read = (relPath: string) => fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  };
}

describe('MELUNE v2.7.2-beta.5 Flicker Fix, Audio Layout, Orb 3-Tier Return, Weak-Network Resilience, Hub Return & UI Redesign', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('eliminates SegmentedControl & resting sheet GPU layer flicker with Chromium 80+ safe CSS', () => {
    // 1. Resting sheet at detent max (offsetY === 0) must NOT apply permanent translate3d/transition
    const sheet = useDraggableSheet({ onDismiss: () => {} });
    expect(sheet.sheetStyle.value.transform).toBeUndefined();
    expect(sheet.sheetStyle.value.transition).toBeUndefined();

    // 2. SegmentedControl uses flat left calc (zero translate3d layer promotion/demotion flicker)
    const segSrc = read('src/components/SegmentedControl.vue');
    expect(segSrc).toContain('left: leftExpr');
    expect(segSrc).not.toContain('translate3d(');

    const css = read('src/styles/apple-music.css');
    expect(css).toContain('--seg-thumb-bg:');
    expect(css).toContain('contain: layout paint style;');
    expect(css).toContain('isolation: isolate;');
    expect(css).toContain('transition: left 220ms');

    const accountSheetSrc = read('src/components/AccountVipSheet.vue');
    expect(accountSheetSrc).toContain('tabThumbStyle');
    expect(accountSheetSrc).not.toContain('translate3d(${activeTabIndex * 100}%');
  });

  it('compiles all modified v2.7.2-beta.5 SFCs cleanly with zero forbidden CSS & preserves visual/test contracts', () => {
    const sfcs = [
      'src/App.vue',
      'src/components/SegmentedControl.vue',
      'src/components/AccountVipSheet.vue',
      'src/components/PluginHubTab.vue',
      'src/components/AudioEffectSheet.vue',
      'src/components/MiniPlayerPill.vue',
      'src/components/NowPlayingSheet.vue',
      'src/components/SettingsTabPanel.vue',
      'src/views/HomeView.vue',
      'src/views/PersonalFmView.vue',
    ];
    for (const rel of sfcs) {
      const src = read(rel);
      const parsed = parseSfc(src, { filename: rel });
      expect(parsed.errors, `${rel} SFC parse errors`).toEqual([]);
      if (parsed.descriptor.template) {
        const compiled = compileTemplate({
          source: parsed.descriptor.template.content,
          filename: rel,
          id: `beta5-${rel.replace(/[^a-z0-9]/gi, '_')}`,
        });
        expect(compiled.errors, `${rel} template compile errors`).toEqual([]);
      }
      expect(src, `${rel} must not use :global(.dark)`).not.toContain(':global(.dark)');
      expect(src, `${rel} must not use color-mix(`).not.toContain('color-mix(');
      expect(src, `${rel} must not use oklch(`).not.toContain('oklch(');
      expect(src, `${rel} must not use v-html`).not.toContain('v-html');
      if (rel !== 'src/components/NowPlayingSheet.vue') {
        expect(src, `${rel} must not use raw aspect-ratio:`).not.toContain('aspect-ratio:');
      }
    }

    // AudioEffectSheet: standalone aligned quality card + Apple underline tab bar + non-locked song effect grid
    const fxSrc = read('src/components/AudioEffectSheet.vue');
    expect(fxSrc).toContain('aes-underline-tabs');
    expect(fxSrc).toContain('data-audio-quality-strip');
    expect(fxSrc).toContain('data-song-effect-cancel-btn');
    expect(fxSrc).not.toContain(':disabled="player.songEffectSwitching"');

    // SettingsTabPanel: visual 3 theme cards, 2 accent swatch cards, folded language & lyrics display rows
    const settingsSrc = read('src/components/SettingsTabPanel.vue');
    expect(settingsSrc).toContain('data-appearance-cards');
    expect(settingsSrc).toContain('data-accent-cards');
    expect(settingsSrc).toContain('data-language-fold');
    expect(settingsSrc).toContain('data-lyrics-display-fold');
    expect(settingsSrc).toContain('data-lyric-render-mode-setting');
    expect(settingsSrc).toContain('data-settings-audio-entry');

    // PersonalFmView: immersive vinyl cover stage + zero accidental auto-play + weak-network cancel/retry
    const fmSrc = read('src/views/PersonalFmView.vue');
    expect(fmSrc).toContain('data-personal-fm-page');
    expect(fmSrc).toContain('data-fm-vinyl-stage');
    expect(fmSrc).toContain('data-fm-primary-play-btn');
    expect(fmSrc).toContain('data-fm-cancel-btn');
    expect(fmSrc).toContain('data-fm-stations-retry-btn');
    expect(fmSrc).toContain('player.setPersonalFmPreferences');

    // New i18n keys present across all 3 locales
    for (const k of [
      'settings.lyricsDisplayTitle',
      'settings.lyricsDisplaySub',
      'settings.permStatusReady',
      'settings.permStatusPending',
    ] as const) {
      expect(zhCN[k].trim().length, `zhCN.${k}`).toBeGreaterThan(0);
      expect(zhTW[k].trim().length, `zhTW.${k}`).toBeGreaterThan(0);
      expect(enUS[k].trim().length, `enUS.${k}`).toBeGreaterThan(0);
    }
  });

  it('implements seamless Plugin Hub return flow (stacked sheet + auto-restore page + clear on forward jump)', async () => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    const ui = useUiStore();
    const plugins = usePluginsStore();
    const pushSpy = vi.spyOn(router, 'push').mockResolvedValue(undefined as any);
    vi.spyOn(pluginRuntime, 'getPluginRuntimeStatus').mockReturnValue({
      loaded: true,
      hasPanel: true,
      hasAudioResolver: false,
      hasAudioEffect: false,
      hasLyricFilter: false,
      hasMediaDownloader: false,
      lastError: '',
    } as any);

    plugins.installed = [
      {
        manifest: {
          protocol: 'melune-ext/v1',
          id: 'melune-audio-match',
          name: '听歌识曲',
          version: '2.0.1',
          author: 'MELUNE',
          description: 'match',
          sha256: 'a'.repeat(64),
          presentation: 'sheet',
          permissions: ['ui.panel'],
        },
        code: '',
        sourceUrl: 'https://example.com/a.js',
        enabled: true,
        installedAt: 1,
        updatedAt: 1,
        grantedPermissions: ['ui.panel'],
      },
      {
        manifest: {
          protocol: 'melune-ext/v1',
          id: 'melune-local-music',
          name: '本地音乐',
          version: '2.4.0',
          author: 'MELUNE',
          description: 'local',
          sha256: 'b'.repeat(64),
          presentation: 'page',
          permissions: ['ui.panel'],
        },
        code: '',
        sourceUrl: 'https://example.com/b.js',
        enabled: true,
        installedAt: 1,
        updatedAt: 1,
        grantedPermissions: ['ui.panel'],
      },
    ];

    // 1. Sheet plugin stacks directly over AccountVipSheet without dismissing Plugin Hub!
    ui.openAccountSheet('plugins');
    plugins.saveHubScrollTop(320);
    expect(plugins.openPlugin('melune-audio-match')).toBe(true);
    expect(ui.accountSheetOpen).toBe(true);
    expect(plugins.detailPluginId).toBe('melune-audio-match');
    expect(plugins.pendingReturnToHub).toBe(false);

    // 2. Full-page plugin records return state & closes AccountVipSheet temporarily
    expect(plugins.openPlugin('melune-local-music')).toBe(true);
    expect(ui.accountSheetOpen).toBe(false);
    expect(plugins.pendingReturnToHub).toBe(true);
    expect(plugins.pendingReturnTab).toBe('plugins');
    expect(pushSpy).toHaveBeenCalledWith('/plugin/melune-local-music');

    // 3. Consuming return state restores tab + scrollTop exactly once
    const restored = plugins.consumePendingReturnToHub();
    expect(restored).toEqual({ tab: 'plugins', scrollTop: 320 });
    expect(plugins.consumePendingReturnToHub()).toBeNull();

    // 4. Clearing return flag on forward jump prevents unwanted popup
    ui.openAccountSheet('plugins');
    plugins.openPlugin('melune-local-music');
    plugins.clearPendingReturnToHub();
    expect(plugins.consumePendingReturnToHub()).toBeNull();
  });

  it('prevents songEffectSwitching deadlock when reverting to 原聲 triggers reload or concurrent preemption', async () => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    const player = usePlayerStore();
    const settings = useSettingsStore();
    const network = useNetworkStore();
    network.setOnline(true);

    const song = {
      id: 'fx-song-1',
      hash: '11111111111111111111111111111111',
      title: 'Test Song',
      artist: 'Test Artist',
      album: 'Test Album',
      duration: 210,
      coverUrl: '',
    };

    vi.spyOn(echoPlayer, 'load').mockResolvedValue(undefined);
    vi.spyOn(echoPlayer, 'crossfadeToTrack').mockResolvedValue(undefined);
    vi.spyOn(echoPlayer, 'setRepeatOne').mockResolvedValue(undefined);
    vi.spyOn(echoPlayer, 'restoreOriginalTrackStream').mockResolvedValue(false);
    vi.spyOn(echoPlayer, 'swapTrackVariantStream').mockResolvedValue({ ok: true });
    vi.spyOn(kugouApi, 'getSongPrivilegeLite').mockResolvedValue({ body: { data: [] } } as any);
    vi.spyOn(kugouApi, 'getSongUrlNew').mockResolvedValue({ status: 200, body: { status: 0, data: [] } } as any);
    vi.spyOn(kugouApi, 'resolveSongEffectUrl').mockResolvedValue({
      kind: 'magic_mkv',
      label: '伴奏',
      url: 'https://cdn.example.com/accompany.mkv',
      audioTrackIndex: 0,
    });
    vi.spyOn(kugouApi, 'getSongUrl').mockResolvedValue({
      status: 200,
      body: {
        status: 1,
        url: ['https://cdn.example.com/original.flac'],
        extName: 'flac',
        bitRate: 900,
        fileSize: 25_000_000,
        timeLength: 210,
      },
    } as any);

    // Load track directly in accompany mode (simulating post-track-switch variant playback)
    settings.songEffectId = 'accompany';
    await player.playSong(song);
    expect(player.activeSongEffectId).toBe('accompany');
    expect(player.songEffectSwitching).toBe(false);

    // Switching back to 原聲 when restoreOriginalTrackStream() returns false triggers inner loadAndPlayCurrent()
    // which increments trackSeq! Previously this deadlocked songEffectSwitching === true FOREVER.
    const reverted = await player.applySongEffect('off');
    expect(reverted).toBe(true);
    expect(player.songEffectSwitching).toBe(false);
    expect(player.songEffectSlow).toBe(false);
    expect(player.activeSongEffectId).toBe('off');

    // Manual cancel releases lock immediately
    player.songEffectSwitching = true;
    player.songEffectSlow = true;
    player.cancelSongEffectSwitch();
    expect(player.songEffectSwitching).toBe(false);
    expect(player.songEffectSlow).toBe(false);
  });

  it('tracks weak-network slow requests & triggers recovery signals cleanly in network store', () => {
    setActivePinia(createPinia());
    const net = useNetworkStore();
    net.init();
    net.setOnline(true);
    expect(net.isWeakNetwork).toBe(false);

    notifySlowRequestDelta(1);
    expect(net.slowRequestCount).toBe(1);
    expect(net.isWeakNetwork).toBe(true);

    notifySlowRequestDelta(-1);
    expect(net.slowRequestCount).toBe(0);
    expect(net.isWeakNetwork).toBe(false);

    net.setOnline(false);
    expect(net.isOnline).toBe(false);
    const prevRec = net.lastRecoveredAt;
    net.setOnline(true);
    expect(net.isOnline).toBe(true);
    expect(net.lastRecoveredAt).toBeGreaterThan(prevRec);
    net.dispose();
  });

  it('verifies native 3-tier orb foreground return, OkHttp callTimeout, service bind timeout & v2.7.2-beta.5 version alignment', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android.permission.REORDER_TASKS');

    const orbKt = read('android/app/src/main/java/com/xhd2005/puretone/audio/AudioMatchOrbManager.kt');
    expect(orbKt).toContain('Phase.MENU');
    expect(orbKt).toContain('buildQuickMenuPillView');
    expect(orbKt).toContain('appTasks');
    expect(orbKt).toContain('moveToFront()');
    expect(orbKt).toContain('MODE_BACKGROUND_ACTIVITY_START_ALLOWED');
    expect(orbKt).toContain('已收藏 ✓');
    expect(orbKt).toContain('DOUBLE_TAP_WINDOW_MS');

    const httpKt = read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoHttpPlugin.kt');
    expect(httpKt).toContain('callTimeout(');
    expect(httpKt).toContain('callTimeoutMs');

    const playerKt = read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoPlayerPlugin.kt');
    expect(playerKt).toContain('onTimeout: (() -> Unit)? = null');
    expect(playerKt).toContain('pollUntilReady()');

    const appVue = read('src/App.vue');
    expect(appVue).toContain('data-offline-banner');
    expect(appVue).toContain('onOpenPluginIntent');
    expect(appVue).toContain('openRequestedPluginSurface');
    expect(appVue).toContain('consumePendingReturnToHub');

    const pkg = JSON.parse(read('package.json')) as { version: string };
    expect(pkg.version).toBe('2.8.3');
    expect(FALLBACK_APP_VERSION).toBe('2.8.3');
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 92');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.6.3"');

    const notes = extractVersionChangelog(read('CHANGELOG.md'), '2.7.2-beta.5');
    expect(notes).toContain('SegmentedControl.vue');
    expect(notes).toContain('AudioMatchOrbManager.kt');
    expect(notes).toContain('songEffectOpSeq');
    expect(notes).toContain('PersonalFmView.vue');
  });
});
