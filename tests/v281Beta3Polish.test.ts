import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ref } from 'vue';
import { computeLiquidGlassVars, DEFAULT_LIQUID_GLASS_PRESET } from '@/utils/liquidGlassTheme';
import { useApplePaneTransition } from '@/composables/useApplePaneTransition';
import { normalizeSong } from '@/services/kugou/kugouEngine';
import { compareSemver, FALLBACK_APP_VERSION } from '@/services/update/updateService';

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('MELUNE v2.8.1-beta.3 — Dual-Platform Android & PC Full Polish Regression Suite', () => {
  it('1. Android ExoPlayer hardens CBR/MP3 seeking, pre-seek guard, and non-Range local temp-file fallback', () => {
    const svc = read('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(svc).toContain('setConstantBitrateSeekingAlwaysEnabled(true)');
    expect(svc).toContain('Mp3Extractor.FLAG_ENABLE_CONSTANT_BITRATE_SEEKING_ALWAYS');
    expect(svc).toContain('pendingNativeSeekTargetMs');
    expect(svc).toContain('ensureSeekableThenSeek');
    expect(svc).toContain('isCurrentMediaItemSeekable');
    expect(svc).toContain('seek_fallback_');

    const playerSrc = read('src/stores/player.ts');
    expect(playerSrc).toContain('pendingSeekGuardUntil = Date.now() + 1800');
    expect(playerSrc).toContain('estimateChorusRangeFromLyrics');
    expect(playerSrc).toContain('void seek(clx.startMs, { autoResume: true })');

    const npSrc = read('src/components/NowPlayingSheet.vue');
    expect(npSrc).toContain('computed(() => player.climaxRange)');
    expect(npSrc).toContain('player.jumpToClimax()');

    const lyricEngine = read('src/utils/lyricCanvasEngine.ts');
    expect(lyricEngine).toContain('hitPaddingY = 14');
    const lyricView = read('src/components/KrcLyricsView.vue');
    expect(lyricView).toContain('hitTestLyricLine(docLayout, localY + scrollY, 14)');
    expect(lyricView).toContain('tapGuardUntilPerf');
  });

  it('2. Zero-flicker Apple simultaneous parallax pane transitions eliminate mode="out-in" and transient will-change/scale', async () => {
    const activeIdx = ref(0);
    const pane = useApplePaneTransition(activeIdx, 50);

    expect(pane.getPaneClass(0)).toEqual(['is-active']);
    expect(pane.getPaneClass(1)).toEqual(['is-after', 'is-idle']);
    expect(pane.getPaneClass(2)).toEqual(['is-after', 'is-idle']);

    // Jumping 0 -> 2: pane 2 slides in on top, pane 0 recedes at -28%, skipped pane 1 stays hidden (is-idle)
    activeIdx.value = 2;
    await Promise.resolve();
    expect(pane.getPaneClass(2)).toContain('is-active');
    expect(pane.getPaneClass(2)).toContain('is-ios-push-front');
    expect(pane.getPaneClass(0)).toEqual(['is-leaving', 'is-before']);
    expect(pane.getPaneClass(1)).toEqual(['is-before', 'is-idle']);

    // Backward jump 2 -> 0: pane 2 pushes off to right on top, pane 0 returns from -28%
    activeIdx.value = 0;
    await Promise.resolve();
    expect(pane.getPaneClass(0)).toContain('is-active');
    expect(pane.getPaneClass(0)).toContain('is-ios-pop-back');
    expect(pane.getPaneClass(2)).toEqual(['is-leaving', 'is-after', 'is-ios-pop-front']);
    expect(pane.getPaneClass(1)).toEqual(['is-after', 'is-idle']);

    const css = read('src/styles/apple-music.css');
    expect(css).not.toContain('.pt-tab-forward-enter-active');
    expect(css).not.toContain('scale(0.988)');
    expect(css).toContain('.pt-pane.is-ios-push-front');
    expect(css).toContain('.pt-sub-push-enter-active');

    for (const rel of [
      'src/components/AudioEffectSheet.vue',
      'src/components/MobileConnectPanel.vue',
      'src/desktop/components/DesktopAudioFxPopover.vue',
      'src/desktop/views/DesktopConnectView.vue',
    ]) {
      expect(read(rel)).not.toContain('mode="out-in"');
    }
  });

  it('3. Mobile & Desktop Connect UI unifies with official PluginPanelRenderer minimalism and MobileConnectSheet header parity', () => {
    const panel = read('src/components/MobileConnectPanel.vue');
    expect(panel).toContain('pr-segmented');
    expect(panel).toContain('pt-pane-stage');
    expect(panel).toContain('useApplePaneTransition');
    expect(panel).not.toContain('#4f7cff');
    expect(panel).not.toContain('--ml-hero-blue-bg');

    const sheet = read('src/components/MobileConnectSheet.vue');
    expect(sheet).toContain('resolvePluginVisual');
    expect(sheet).toContain('pluginVisualSurfaceStyle');

    const desktopView = read('src/desktop/views/DesktopConnectView.vue');
    expect(desktopView).not.toContain('#4f7cff');
  });

  it('4. 5-layer iOS 26 Liquid Glass provides luminous specular borders + outer contour on Light & OLED Dark with zero color-mix/oklch', () => {
    expect(DEFAULT_LIQUID_GLASS_PRESET).toBe('crystal');
    for (const preset of ['liquid', 'crystal'] as const) {
      for (const isDark of [false, true]) {
        const vars = computeLiquidGlassVars(preset, isDark);
        expect(vars['--lg-border-width']).toBe('1px');
        expect(vars['--lg-outer-ring']).toContain('0 0 0 0.5px');
        expect(Number(vars['--lg-bright'])).toBeGreaterThan(1);
        expect(Number(vars['--lg-contrast'])).toBeGreaterThan(1);
        for (const v of Object.values(vars)) {
          expect(v).not.toContain('color-mix(');
          expect(v).not.toContain('oklch(');
        }
      }
    }
  });

  it('5. KuGou normalizeSong extracts albuminfo.name, albumname, and album_info.name + 4-layer playlist backfill', () => {
    const fromPlaylistTrackAll = normalizeSong({
      hash: 'ABCD1234',
      name: '松たか子 - 夢のしずく (梦的点滴)',
      timelen: 304000,
      albuminfo: { id: 98765, name: 'いつかの桜' },
      singerinfo: [{ id: 100, name: '松たか子' }],
    });
    expect(fromPlaylistTrackAll.album).toBe('いつかの桜');
    expect(fromPlaylistTrackAll.albumId).toBe('98765');

    const fromPrivilegeShape = normalizeSong({
      hash: 'EFGH5678',
      songname: '执迷不悔',
      singername: '王菲',
      albumname: '十万个为什么',
      album_id: '54321',
    });
    expect(fromPrivilegeShape.album).toBe('十万个为什么');
    expect(fromPrivilegeShape.albumId).toBe('54321');

    const engineSrc = read('src/services/kugou/kugouEngine.ts');
    expect(engineSrc).toContain('enrichSongsAlbumMetadata');
    const plView = read('src/desktop/views/DesktopPlaylistView.vue');
    expect(plView).toContain('missingAlbums');
    expect(plView).toContain('enrichMissingAlbumsInBackground');
  });

  it('6. PC Home 4-card balanced Bento, SongTable 6 quick actions + responsive narrow layout, and complete PC MV removal', () => {
    const home = read('src/desktop/views/DesktopHomeView.vue');
    expect(home).toContain('dt-quick-access-grid');
    expect(home).toContain('data-home-quick-card="favorites"');
    expect(home).toContain('data-home-quick-card="recent"');
    expect(home).toContain('data-home-quick-card="rankings"');
    expect(home).toContain('data-home-quick-card="replay"');
    expect(home).not.toContain('quickPlaylists');

    const table = read('src/desktop/DesktopSongTable.vue');
    expect(table).toContain('data-row-quick-fav');
    expect(table).toContain('data-row-quick-play-next');
    expect(table).toContain('data-row-quick-add-playlist');
    expect(table).toContain('data-row-quick-comments');
    expect(table).toContain('data-row-quick-download');
    expect(table).toContain('data-row-quick-more');
    expect(table).toContain('dt-row-secondary-action');

    expect(existsSync(join(ROOT, 'src/desktop/components/DesktopMvModal.vue'))).toBe(false);
    expect(read('src/desktop/desktopState.ts')).not.toContain('mvModalSong');
    expect(read('src/desktop/DesktopContextMenu.vue')).not.toContain('watchMv');
    expect(read('src/desktop/DesktopShell.vue')).not.toContain('DesktopMvModal');
  });

  it('7. PC zero-white-edge scrollbars, shared anchored Create Playlist popover, fullscreen top seam fix, z-[145] Poster, and Apple PC comments', () => {
    const glassCss = read('src/desktop/desktop-glass.css');
    expect(glassCss).not.toContain('scrollbar-width: thin');
    expect(glassCss).toContain('background: transparent !important;');

    const popover = read('src/desktop/components/DesktopCreatePlaylistPopover.vue');
    expect(popover).toContain('<Teleport to="body">');
    expect(popover).toContain('data-desktop-create-playlist-popover');
    expect(popover).not.toContain('lg-scrim');

    expect(read('src/desktop/views/DesktopLibraryView.vue')).toContain('DesktopCreatePlaylistPopover');
    expect(read('src/desktop/DesktopSidebar.vue')).toContain('DesktopCreatePlaylistPopover');

    const stage = read('src/desktop/DesktopImmersiveStage.vue');
    expect(stage).toContain('onStageEscapeCapture');
    expect(stage).not.toContain('flex-1 min-h-0 flex items-center justify-center overflow-hidden');

    const poster = read('src/components/LyricPosterModal.vue');
    expect(poster).toContain('<Teleport to="body">');
    expect(poster).toContain('z-[145]');
    expect(poster).toContain('data-lyric-poster-desktop-card');

    const inspector = read('src/desktop/DesktopRightInspector.vue');
    expect(inspector).toContain('activeCommentsSong');
    expect(inspector).toContain('data-inspector-external-comments-banner');
    expect(inspector).toContain('data-desktop-comment-card');
    expect(inspector).toContain('toggleCommentLike');
  });

  it('8. Version alignment across package.json, Android Gradle, Tauri, Cargo, and updateService for 2.8.1-beta.3', () => {
    const pkg = JSON.parse(read('package.json'));
    const gradle = read('android/app/build.gradle');
    const tauriConf = JSON.parse(read('src-tauri/tauri.conf.json'));
    const cargo = read('src-tauri/Cargo.toml');

    expect(pkg.version).toBe('2.8.3');
    expect(gradle).toContain('versionCode 95');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.1"');
    expect(tauriConf.version).toBe('2.8.3');
    expect(cargo).toContain('version = "2.8.3"');
    expect(FALLBACK_APP_VERSION).toBe('2.8.3');
    expect(compareSemver('2.8.1', '2.8.1-beta.2')).toBeGreaterThan(0);
  });
});
