import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evictBrokenPlaylistCover,
  getResolvedPlaylistCovers,
  isValidCoverUrl,
  normalizeCoverUrl,
  recordPlaylistCoversFromSongs,
} from '@/services/playback/playlistCoverResolver';
import { buildQrSvgPath } from '@/utils/qrSvg';
import {
  aggregateMergedListeningSec,
  mergeSyncEnvelopes,
  type MeluneSyncEnvelope,
} from '@/services/sync/webdavSyncService';
import { deriveAccountConnectSecret } from '@/services/sync/meluneConnectService';

const ROOT = path.resolve(__dirname, '..');
const readText = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('MELUNE PC v2.8.0 Flagship Overhaul & Dual-Device Synergy', () => {
  it('normalizes cover URLs, rejects broken templates, and evicts poisoned playlist cover cache', () => {
    expect(normalizeCoverUrl('http://imge.kugou.com/stdmusic/{size}/20240101.jpg')).toBe(
      'https://imge.kugou.com/stdmusic/400/20240101.jpg',
    );
    expect(isValidCoverUrl('https://imge.kugou.com/stdmusic/400/valid_cover.jpg')).toBe(true);
    expect(isValidCoverUrl('https://imge.kugou.com/stdmusic/default_album.jpg')).toBe(false);
    expect(isValidCoverUrl('mobileservice.bssdl.kugou.com/null')).toBe(false);

    const key = 'test_pl_evict_v280';
    recordPlaylistCoversFromSongs(key, [
      { id: '1', hash: 'h1', title: 'A', artist: 'X', album: '', duration: 200, coverUrl: 'https://cdn.example.com/bad_1.jpg' },
      { id: '2', hash: 'h2', title: 'B', artist: 'Y', album: '', duration: 200, coverUrl: 'https://cdn.example.com/good_2.jpg' },
    ]);
    expect(getResolvedPlaylistCovers(key)).toHaveLength(2);

    evictBrokenPlaylistCover(key, 'https://cdn.example.com/bad_1.jpg');
    expect(getResolvedPlaylistCovers(key)).toEqual(['https://cdn.example.com/good_2.jpg']);
    expect(isValidCoverUrl('https://cdn.example.com/bad_1.jpg')).toBe(false);
  });

  it('isolates desktop in-app updater UI from mobile UpdateModal and wires Rust SHA-256 self-update', () => {
    const appVue = readText('src/App.vue');
    expect(appVue).toContain('DesktopUpdateModal');
    expect(appVue).toContain('mountedOverlays.update && desktopMode');

    const desktopModal = readText('src/desktop/components/DesktopUpdateModal.vue');
    expect(desktopModal).toContain('downloadDesktopUpdate');
    expect(desktopModal).toContain('installDesktopUpdate');
    expect(desktopModal).toContain('SHA-256');

    const settingsView = readText('src/desktop/views/DesktopSettingsView.vue');
    expect(settingsView).toContain('data-settings-open-inapp-updater');
  });

  it('enforces zero-broken-image protections and prevents horizontal shelf right-edge clipping', () => {
    const smartImg = readText('src/desktop/components/DesktopSmartImage.vue');
    expect(smartImg).toContain('referrerpolicy="no-referrer"');
    expect(smartImg).toContain('proxyImageDataUrl');
    expect(smartImg).toContain('data-smart-image-fallback');

    const plCover = readText('src/components/PlaylistCover.vue');
    expect(plCover).toContain('referrerpolicy="no-referrer"');
    expect(plCover).toContain('evictBrokenPlaylistCover');
    expect(plCover).toContain('data-playlist-cover-fallback');

    const shelf = readText('src/desktop/components/DesktopHorizontalShelf.vue');
    expect(shelf).toContain('max-w-full');
    expect(shelf).toContain('whitespace-nowrap');
    expect(shelf).toContain('@wheel="onShelfWheel"');
  });

  it('unifies desktop visual DNA with mobile Apple Music Liquid Glass and editorial layout', () => {
    const home = readText('src/desktop/views/DesktopHomeView.vue');
    expect(home).toContain('dt-apple-poster-daily');
    expect(home).toContain('dt-apple-poster-fm');
    expect(home).toContain('dt-quick-access-grid');
    expect(home).toContain('DesktopSmartImage');

    const glass = readText('src/desktop/desktop-glass.css');
    expect(glass).toContain('var(--lg-capsule-bg');
    expect(glass).toContain('var(--lg-blur');
    expect(glass).not.toContain('transform: scale(0.965)');

    const settings = readText('src/desktop/views/DesktopSettingsView.vue');
    expect(settings).toContain('settings.liquidGlassPreset');
  });

  it('wires all desktop audio transitions, LUFS loudness, FFT spatial convolver, Lookahead & audio spec to Rust', () => {
    const echoPlayerTs = readText('src/native/echoPlayer.ts');
    expect(echoPlayerTs).toContain('tauriPlayerBridge.crossfadeLoad');
    expect(echoPlayerTs).toContain('tauriPlayerBridge.setTransitionConfig');
    expect(echoPlayerTs).toContain('tauriPlayerBridge.setLoudnessConfig');
    expect(echoPlayerTs).toContain('tauriPlayerBridge.applySpatialEffect');
    expect(echoPlayerTs).toContain('tauriPlayerBridge.importLocalSpatialEffect');
    expect(echoPlayerTs).toContain('tauriPlayerBridge.syncUpcomingTracks');
    expect(echoPlayerTs).toContain('tauriPlayerBridge.onTrackAutoAdvanced');
    expect(echoPlayerTs).toContain('tauriPlayerBridge.onAudioSpec');

    const cargo = readText('src-tauri/Cargo.toml');
    expect(cargo).toContain('version = "1.0.1"');
    expect(cargo).toContain('rustfft = "6"');

    const popover = readText('src/desktop/components/DesktopPlaybackOptionsPopover.vue');
    expect(popover).toContain('data-honest-audio-spec-strip');
    expect(popover).toContain('data-desktop-transition-controls');

    const lyricsWin = readText('src/desktop/DesktopLyricsOverlayWindow.vue');
    expect(lyricsWin).toContain('offsetBack');
    expect(lyricsWin).toContain('offsetForward');
  });

  it('generates valid offline SVG QR codes and merges WebDAV Phone+PC listening stats losslessly (CRDT)', () => {
    const qr = buildQrSvgPath('http://192.168.1.8:43828/?pin=123456');
    expect(qr.viewBoxSize).toBeGreaterThanOrEqual(25);
    expect(qr.path.length).toBeGreaterThan(200);

    expect(deriveAccountConnectSecret('1087331685')).toBe('user-1087331685:melune-connect-v1');
    expect(deriveAccountConnectSecret('')).toBe('');

    const phoneEnv: MeluneSyncEnvelope = {
      schemaVersion: 1,
      updatedAt: 1000,
      deviceShards: {
        'mobile-a': {
          deviceId: 'mobile-a',
          platform: 'android',
          totalListeningSec: 1200,
          dailySeconds: { '2026-12-09': 1200 },
          songPlayCounts: {},
          updatedAt: 1000,
        },
      },
      preferences: { updatedAt: 1000, eqPreset: 'pop' },
    };

    const pcEnv: MeluneSyncEnvelope = {
      schemaVersion: 1,
      updatedAt: 2000,
      deviceShards: {
        'pc-b': {
          deviceId: 'pc-b',
          platform: 'windows',
          totalListeningSec: 2400,
          dailySeconds: { '2026-12-09': 2400 },
          songPlayCounts: {},
          updatedAt: 2000,
        },
      },
      preferences: { updatedAt: 2000, eqPreset: 'jazz', transitionMode: 'natural' },
    };

    const merged = mergeSyncEnvelopes(pcEnv, phoneEnv);
    const agg = aggregateMergedListeningSec(merged);
    expect(agg.deviceCount).toBe(2);
    expect(agg.totalSeconds).toBe(3600);
    expect(agg.dailyTotals['2026-12-09']).toBe(3600);
    expect(merged.preferences?.eqPreset).toBe('jazz');

    // Verify native Android Kotlin UDP discovery + both Desktop & Mobile Connect views exist
    const kotlinPlugin = readText('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt');
    expect(kotlinPlugin).toContain('fun startLanDiscovery');
    expect(kotlinPlugin).toContain('fun getDiscoveredLanPeers');

    const routerTs = readText('src/router/index.ts');
    expect(routerTs).toContain("path: '/desktop/connect'");
    expect(routerTs).toContain("path: '/connect'");
  });

  it('restores classic 3-column 16px rounded islands, compact centered main-stage dock & Apple Music editorial Home', () => {
    const shell = readText('src/desktop/DesktopShell.vue');
    expect(shell).toContain('gap-2.5 px-2.5 pb-2.5');
    expect(shell).toContain('data-desktop-centered-dock-host');
    expect(shell).toContain('max-w-[780px]');

    const sidebar = readText('src/desktop/DesktopSidebar.vue');
    expect(sidebar).not.toContain('pb-[92px]');

    const inspector = readText('src/desktop/DesktopRightInspector.vue');
    expect(inspector).not.toContain('pb-[90px]');

    const css = readText('src/desktop/desktop-glass.css');
    expect(css).toContain('border-radius: var(--dt-radius-panel)');

    const home = readText('src/desktop/views/DesktopHomeView.vue');
    expect(home).toContain('data-desktop-home-editorial-picks');
    expect(home).toContain('dt-apple-poster-daily');
    expect(home).toContain('dt-apple-poster-fm');
  });

  it('ships complete Android v2.8.0 native Connect synergy (MulticastLock, RFC-1918 socket bridge, MobileConnectSheet & squircle icons)', () => {
    const manifest = readText('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android.permission.CHANGE_WIFI_MULTICAST_STATE');

    const kotlin = readText('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt');
    expect(kotlin).toContain('createMulticastLock("melune-connect-discovery")');
    expect(kotlin).toContain('fun lanHttpRequest');
    expect(kotlin).toContain('isSiteLocalAddress');

    const mobileSheet = readText('src/components/MobileConnectSheet.vue');
    expect(mobileSheet).toContain('data-mobile-connect-sheet');
    expect(mobileSheet).not.toContain('color-mix(');
    expect(mobileSheet).not.toContain('100dvh');
    expect(mobileSheet).not.toContain('v-html');

    expect(readText('src/components/NowPlayingSheet.vue')).toContain('data-np-connect-btn');
    expect(readText('src/components/MiniPlayerPill.vue')).toContain('data-mini-connect-btn');
    expect(readText('src/App.vue')).toContain('MobileConnectSheet');
    expect(readText('src/App.vue')).toContain('startMobileAutoSynergy');
    expect(fs.existsSync(path.join(ROOT, 'scripts/make-squircle-icons.ps1'))).toBe(true);
    expect(fs.statSync(path.join(ROOT, 'src-tauri/icons/icon.ico')).size).toBeGreaterThan(20000);
  });
});
