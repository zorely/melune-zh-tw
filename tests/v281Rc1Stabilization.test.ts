import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compareSemver } from '@/services/update/updateService';

const rootDir = resolve(__dirname, '..');
const readText = (relPath: string) => readFileSync(resolve(rootDir, relPath), 'utf8');

describe('MELUNE v2.8.1-rc.1 Flagship Stabilization & 3-Platform Self-Consistency', () => {
  it('1. Mobile Apple Music Aesthetics & SongRow Vue 3 Boolean Prop Cover Fix', () => {
    const songRow = readText('src/components/SongRow.vue');
    expect(songRow).toContain('withDefaults(');
    expect(songRow).toContain('showCover: true');
    expect(songRow).toContain('showIndex: false');
    expect(songRow).toContain('data-song-rank-index');
    expect(songRow).toContain('data-song-cover');
    expect(songRow).toContain('data-song-track-index');

    const rankDetail = readText('src/views/RankDetailView.vue');
    expect(rankDetail).toContain(':show-cover="true"');
    expect(rankDetail).toContain(':show-index="true"');

    const albumDetail = readText('src/views/AlbumDetailView.vue');
    expect(albumDetail).toContain(':show-cover="false"');

    const nowPlaying = readText('src/components/NowPlayingSheet.vue');
    expect(nowPlaying).toContain('justify-content: center;\n  gap: 16px;');
    expect(nowPlaying).toContain('align-items: center;');
    expect(nowPlaying).toContain(':static-mode="renderedLandscape && activeLandscapeMode !== \'studio\'"');
    expect(nowPlaying).not.toContain(':static-mode="renderedLandscape || isTabletLandscapeSplit"');

    const home = readText('src/views/HomeView.vue');
    expect(home).toContain('text-[34px] font-bold');
    expect(home).toContain('<AvatarButton class="md:hidden" />');
    expect(home).not.toContain('text-[#d97706]');
    expect(home).not.toContain('text-[#b45309]');

    const css = readText('src/styles/apple-music.css');
    expect(css).toContain('--rank-card-bg: #ffffff;');
    expect(css).toContain('html.is-transparent-window #app');
  });

  it('2. Issues #15 & #13: Doze-proof Native Sleep Timer + Universal OEM MediaSession Duration/Lyrics', () => {
    const playerStore = readText('src/stores/player.ts');
    expect(playerStore).toContain('sleepDeadlineAtMs');
    expect(playerStore).toContain('tickSleepTimerFromWallClock');
    expect(playerStore).toContain('echoPlayer.setSleepTimer');
    expect(playerStore).toContain('echoPlayer.onSleepTimerEnded');

    const svc = readText('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(svc).toContain('ACTION_SLEEP_TIMER_EXPIRED');
    expect(svc).toContain('fun setSleepTimer(durationMs: Long, mode: String)');
    expect(svc).toContain('fun computeSleepRemainingMs(');
    expect(svc).toContain('override fun getDuration(): Long');
    expect(svc).toContain('override fun isCurrentMediaItemSeekable(): Boolean');

    const publisher = readText('android/app/src/main/java/com/xhd2005/puretone/player/ColorOsLyricsPublisher.kt');
    expect(publisher).toContain('private val enabled: Boolean = true');
    expect(publisher).toContain('ANDROID_LYRIC_KEY = "android.media.metadata.LYRIC"');
    expect(publisher).toContain('UCAR_LYRICS_WHOLE_KEY = "ucar.media.metadata.LYRICS_WHOLE"');
    expect(publisher).toContain('METADATA_KEY_DURATION');
  });

  it('3. Zero-Tolerance P0 Eradication (Tray route, Search focus, Transfer folders, Lyrics offset, Audio & Plugins)', () => {
    const shell = readText('src/desktop/DesktopShell.vue');
    expect(shell).toContain("router.push('/desktop/settings')");
    expect(shell).not.toContain("router.push('/settings')");
    expect(shell).toContain('lyricOffsetMs: offsetMs');
    expect(shell).toContain('getSerializedPcQueueJson()');

    const searchView = readText('src/desktop/views/DesktopSearchView.vue');
    expect(searchView).toContain('desktop.requestFocusSearch()');
    expect(searchView).not.toContain('openCommandPalette');

    const connectView = readText('src/desktop/views/DesktopConnectView.vue');
    expect(connectView).toContain('safTreeUris: folders');

    const echoPlayer = readText('src/native/echoPlayer.ts');
    expect(echoPlayer).toContain('tauriPlayerBridge.deleteLocalSpatialEffect');
    expect(echoPlayer).toContain('lastDesktopTransitionMode');
    expect(echoPlayer).toContain('lastDesktopTargetLufs');

    const pluginsStore = readText('src/stores/plugins.ts');
    expect(pluginsStore).toContain('isPluginDesktopCompatible(item.manifest)');

    const trayWin = readText('src/desktop/DesktopTrayMenuWindow.vue');
    expect(trayWin).toContain('syncDocumentBg(');
    expect(trayWin).toContain('padding: 0;');

    const mainTs = readText('src/main.ts');
    expect(mainTs).toContain("windowRole === 'desktop-lyrics' || windowRole === 'tray-menu'");

    const libRs = readText('src-tauri/src/lib.rs');
    expect(libRs).toContain('apply_windows_borderless_popup');
    expect(libRs).toContain('DWMWA_BORDER_COLOR');
    expect(libRs).toContain('echo_player_delete_local_spatial_effect');
  });

  it('4. Connect 2.0 3-Platform Symmetry (Android Sync Bind, VPN IP Filter, TCP Reverse Presence & Rust Headers)', () => {
    const lanKt = readText('android/app/src/main/java/com/xhd2005/puretone/plugins/MeluneLanHostServer.kt');
    expect(lanKt).toContain('bindServerSocketSync()');
    expect(lanKt).toContain('recordClientReversePresence(');
    expect(lanKt).toContain('isPreferredLanInterfaceName(');
    expect(lanKt).toContain('X-Melune-Client-Playback');

    const connectRs = readText('src-tauri/src/connect.rs');
    expect(connectRs).toContain('"platform": "windows"');
    expect(connectRs).toContain('.get("x-file-name")');
    expect(connectRs).toContain('pub auto_play: bool');

    const appVue = readText('src/App.vue');
    expect(appVue).toContain('connect.selectTargetHost(target)');
    expect(appVue).toContain('getSerializedMobileQueueJson()');
  });

  it('5. P1 Cross-Platform Self-Consistency, Dead Component Deletion & SemVer RC Ordering', () => {
    const dtSettings = readText('src/desktop/views/DesktopSettingsView.vue');
    const glassMatches = dtSettings.match(/settings\.liquidGlassPreset/g) || [];
    expect(glassMatches.length).toBeLessThanOrEqual(2); // model-value + update handler on single row
    expect(dtSettings).toContain('data-desktop-lufs-target-row');
    expect(dtSettings).toContain('echoPlayer.setOutputGainDb');

    const fxPopover = readText('src/desktop/components/DesktopAudioFxPopover.vue');
    expect(fxPopover).toContain('data-desktop-fx-lufs-pills');
    expect(fxPopover).toContain('data-desktop-import-ir-btn');
    expect(fxPopover).toContain('removeLocalIr');

    const inspector = readText('src/desktop/DesktopRightInspector.vue');
    expect(inspector).toContain('player.activeAudioSpec');

    const settingsStore = readText('src/stores/settings.ts');
    expect(settingsStore).toContain('saved.connectAllowControlled');
    expect(settingsStore).toContain('applyDesktopVisualPrefs();');

    const networkStore = readText('src/stores/network.ts');
    expect(networkStore).toContain("window.removeEventListener('online', handleWindowOnline)");

    const uiStore = readText('src/stores/ui.ts');
    expect(uiStore).toContain('portraitCoverWallOpen.value');

    expect(existsSync(resolve(rootDir, 'src/desktop/components/DesktopCommandPalette.vue'))).toBe(false);
    expect(existsSync(resolve(rootDir, 'src/desktop/components/DesktopDownloadPickerDrawer.vue'))).toBe(false);
    expect(existsSync(resolve(rootDir, 'src/desktop/components/DesktopDownloadSettingsDrawer.vue'))).toBe(false);

    expect(compareSemver('2.8.1-rc.1', '2.8.1-beta.6')).toBeGreaterThan(0);
    expect(compareSemver('2.8.1', '2.8.1-rc.1')).toBeGreaterThan(0);
  });
});
