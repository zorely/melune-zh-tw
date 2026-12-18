import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isManualFormFactorPreview,
  needsFormFactorSwitchConfirmation,
} from '@/platform/runtime';
import { sanitizeAudioSourcePriority } from '@/stores/settings';

const rootDir = resolve(__dirname, '..');
const readSrc = (rel: string) => readFileSync(resolve(rootDir, rel), 'utf8');

describe('v2.8.3-beta.6 Multi-Form-Factor & PC Dock Popover Polish', () => {
  it('physically isolates ALL 4 desktop dock popovers outside .dt-player-dock optical-lens grid', () => {
    const dockVue = readSrc('src/desktop/DesktopPlayerDock.vue');
    const capsuleMarker = dockVue.indexOf('data-desktop-floating-dock-capsule');
    expect(capsuleMarker).toBeGreaterThan(0);

    const beforeCapsule = dockVue.slice(0, capsuleMarker);
    const afterCapsule = dockVue.slice(capsuleMarker);

    // All 4 floating popovers must be mounted BEFORE .dt-player-dock (as siblings inside <footer>), NEVER inside it!
    expect(beforeCapsule).toContain('data-dock-popover-layer="audioFx"');
    expect(beforeCapsule).toContain('data-dock-popover-layer="playbackOptions"');
    expect(beforeCapsule).toContain('data-dock-popover-layer="connect"');
    expect(beforeCapsule).toContain('data-dock-popover-layer="outputDevice"');
    expect(beforeCapsule).toContain('<DesktopAudioFxPopover');
    expect(beforeCapsule).toContain('<DesktopPlaybackOptionsPopover');
    expect(beforeCapsule).toContain('<DesktopConnectPopover');
    expect(beforeCapsule).toContain('data-desktop-output-popover');

    // None of the popovers may reside inside .dt-player-dock where `.dt-player-dock > * { position: relative }` breaks them
    expect(afterCapsule).not.toContain('<DesktopAudioFxPopover');
    expect(afterCapsule).not.toContain('<DesktopPlaybackOptionsPopover');
    expect(afterCapsule).not.toContain('<DesktopConnectPopover');
    expect(afterCapsule).not.toContain('data-desktop-output-popover');

    // Viewport max-height guards on short windows
    expect(readSrc('src/desktop/components/DesktopAudioFxPopover.vue')).toContain('calc(100vh-148px)');
    expect(readSrc('src/desktop/components/DesktopPlaybackOptionsPopover.vue')).toContain('calc(100vh-148px)');
    expect(readSrc('src/desktop/components/DesktopConnectPopover.vue')).toContain('calc(100vh-148px)');
  });

  it('enforces anti-trap form-factor confirmation & manual-preview escape detection', () => {
    // Switching phone/tablet -> car/tv MUST require confirmation
    expect(needsFormFactorSwitchConfirmation('car', 'phone')).toBe(true);
    expect(needsFormFactorSwitchConfirmation('tv', 'phone')).toBe(true);
    expect(needsFormFactorSwitchConfirmation('car', 'tablet')).toBe(true);
    expect(needsFormFactorSwitchConfirmation('tv', 'tablet')).toBe(true);

    // Returning to auto/mobile OR selecting native matching hardware must NOT nag
    expect(needsFormFactorSwitchConfirmation('auto', 'phone')).toBe(false);
    expect(needsFormFactorSwitchConfirmation('mobile', 'phone')).toBe(false);
    expect(needsFormFactorSwitchConfirmation('tv', 'tv')).toBe(false);
    expect(needsFormFactorSwitchConfirmation('car', 'car')).toBe(false);

    // Safe-area Escape Pill shows strictly for manual non-native preview
    expect(isManualFormFactorPreview({ override: 'tv', detected: 'phone', activeShell: 'tv' })).toBe(true);
    expect(isManualFormFactorPreview({ override: 'car', detected: 'phone', activeShell: 'car' })).toBe(true);
    expect(isManualFormFactorPreview({ override: 'auto', detected: 'tv', activeShell: 'tv' })).toBe(false);
    expect(isManualFormFactorPreview({ override: 'auto', detected: 'car', activeShell: 'car' })).toBe(false);
    expect(isManualFormFactorPreview({ override: 'tv', detected: 'tv', activeShell: 'tv' })).toBe(false);

    const appVue = readSrc('src/App.vue');
    expect(appVue).toContain('data-form-factor-confirm-modal');
    expect(appVue).toContain('data-form-factor-revert-bar');
    expect(appVue).toContain('data-form-factor-escape-pill');
  });

  it('eliminates unconditional autofocus & touch white focus ring on ComplianceDisclaimerModal', () => {
    const comp = readSrc('src/components/ComplianceDisclaimerModal.vue');
    expect(comp).not.toMatch(/<button[^>]*\bautofocus\b/);
    expect(comp).toContain('isTvFocusMode()');
    expect(comp).toContain('.compliance-focus-btn:focus {\n  outline: none;');
    expect(comp).toContain(':global(html.is-tv-mode) .compliance-focus-btn:focus');
  });

  it('redesigns CloudUploadModal into MELUNE Apple Grouped Inset List with PC dropzone & no mobile item on PC', () => {
    const cloud = readSrc('src/components/CloudUploadModal.vue');
    expect(cloud).toContain('data-cloud-apple-list');
    expect(cloud).toContain('data-cloud-desktop-dropzone');
    expect(cloud).toContain("v-if=\"variant === 'mobile' && isNativeAppRuntime()\"");
    expect(cloud).not.toContain('cloud-mode-card');
    expect(cloud).not.toContain('is-emerald');
    expect(cloud).not.toContain("{{ uploadStore.isUploading ? '后台继续上传' : '取消' }}");
  });

  it('upgrades Tablet iPadOS sidebar, wide grids, split heroes, and wide MiniPlayerPill', () => {
    const shell = readSrc('src/layouts/AppShell.vue');
    expect(shell).toContain("id: 'cloud'");
    expect(shell).toContain('data-tablet-nav="local"');
    expect(shell).toContain('data-tablet-sidebar-playlist');

    const mini = readSrc('src/components/MiniPlayerPill.vue');
    expect(mini).toContain('data-mini-tablet-prev');
    expect(mini).toContain('data-mini-tablet-like');
    expect(mini).toContain('data-mini-tablet-lyrics');
    expect(mini).toContain('data-mini-tablet-queue');
    expect(mini).toContain('.mini-btn-tablet-only');
    expect(mini).toContain('@media (min-width: 768px)');

    expect(readSrc('src/views/PlaylistDetailView.vue')).toContain('md:flex md:items-end');
    expect(readSrc('src/views/AlbumDetailView.vue')).toContain('md:flex-row');
    expect(readSrc('src/views/RankDetailView.vue')).toContain('md:flex md:items-end');
  });

  it('unifies official PureToneMark & MeluneBrandAboutCard across TV and Car with zero WebView-unsafe CSS', () => {
    const tvShell = readSrc('src/tv/TvShell.vue');
    const tvKtv = readSrc('src/tv/TvNowPlayingStage.vue');
    const carShell = readSrc('src/car/CarShell.vue');
    const brandCard = readSrc('src/components/MeluneBrandAboutCard.vue');

    expect(tvShell).toContain('<PureToneMark');
    expect(tvShell).not.toContain('tv-brand-mark');
    expect(tvShell).toContain('<MeluneBrandAboutCard variant="tv" />');
    expect(tvShell).toContain('data-tv-new-songs');
    expect(tvShell).toContain('data-tv-recent-plays');
    expect(tvShell).toContain('data-tv-settings-page');

    expect(tvKtv).toContain('data-tv-ktv-scrubber');
    expect(tvKtv).toContain('data-tv-ktv-next-up');
    expect(tvKtv).toContain('data-tv-ktv-font-btn');

    expect(carShell).toContain('<PureToneMark');
    expect(carShell).toContain('<MeluneBrandAboutCard variant="car" />');
    expect(carShell).toContain('data-car-lyrics-controls');
    expect(carShell).toContain('data-car-local-folders');
    expect(carShell).toContain('data-car-charts-grid');

    expect(brandCard).toContain('HaydenXue');
    expect(brandCard).toContain('GPL-3.0');

    // Android WebView CSS Guard across TV + Car + BrandCard styles
    for (const cssPath of ['src/tv/tv-stage.css', 'src/car/car-cockpit.css']) {
      const css = readSrc(cssPath);
      expect(css).not.toMatch(/\.dark\s+\*/);
      expect(css).not.toContain(':where(');
      expect(css).not.toContain('@layer');
      expect(css).not.toContain('oklch(');
      expect(css).not.toContain('oklab(');
      expect(css).not.toContain('color-mix(');
      expect(css).toContain('-webkit-mask-image:');
    }
  });

  it('prevents LoginDevicesSheet open flicker, styles 3 music-source plugins, and aligns v2.8.3-beta.6 metadata', () => {
    const devSheet = readSrc('src/components/LoginDevicesSheet.vue');
    expect(devSheet).toContain('<Transition name="dev-sheet-modal" appear>');
    expect(devSheet).toContain('min-h-[46vh]');
    expect(devSheet).toContain('dev-sheet-panel');
    expect(devSheet).toContain('rgba(0, 0, 0, 0.46)');
    expect(devSheet).not.toContain('bg-black/48');

    const appVue = readSrc('src/App.vue');
    expect(appVue).toContain('<Transition name="lg-dialog" appear>');

    const uiMeta = readSrc('src/services/plugins/pluginUiMeta.ts');
    expect(uiMeta).toContain('qqmusic');
    expect(uiMeta).toContain('qishui');
    expect(uiMeta).toContain('netease');

    const pkg = JSON.parse(readSrc('package.json'));
    const tauri = JSON.parse(readSrc('src-tauri/tauri.conf.json'));
    const gradle = readSrc('android/app/build.gradle');
    const cargo = readSrc('src-tauri/Cargo.toml');
    expect(pkg.version).toBe('2.8.3');
    expect(tauri.version).toBe('2.8.3');
    expect(gradle).toContain('versionCode 97');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.3"');
    expect(cargo).toContain('version = "2.8.3"');
  });

  it('wires multi-source search pills, free-order + origin-first routing, qr-card imageUrl, and keeps Home strictly pure', () => {
    // Priority sanitizer invariants
    expect(sanitizeAudioSourcePriority(undefined)).toEqual(['kugou']);
    expect(sanitizeAudioSourcePriority(['melune-qq-music', 'kugou', 'melune-netease-cloud', 'kugou'])).toEqual([
      'melune-qq-music',
      'kugou',
      'melune-netease-cloud',
    ]);
    expect(sanitizeAudioSourcePriority(['melune-qq-music'])).toEqual(['kugou', 'melune-qq-music']);

    // Host plugin runtime & renderer
    const runtimeSrc = readSrc('src/services/plugins/pluginRuntime.ts');
    expect(runtimeSrc).toContain('registerSearchProvider');
    expect(runtimeSrc).toContain('listSearchProviders');
    expect(runtimeSrc).toContain('searchViaProvider');
    expect(runtimeSrc).toContain('onlyPluginId');

    const rendererSrc = readSrc('src/components/PluginPanelRenderer.vue');
    expect(rendererSrc).toContain('blk.imageUrl || qrDataUrls[blk.value]');

    // Origin-first + pre-KuGou + post-KuGou routing in urlResolver
    const resolverSrc = readSrc('src/services/playback/urlResolver.ts');
    expect(resolverSrc).toContain('originPluginId');
    expect(resolverSrc).toContain('preKugouPlugins');
    expect(resolverSrc).toContain('postKugouPlugins');

    // Search views expose conditional source switcher pills; Settings expose AudioSourcePriorityCard
    expect(readSrc('src/views/SearchView.vue')).toContain('data-search-source-pills');
    expect(readSrc('src/desktop/views/DesktopSearchView.vue')).toContain('data-desktop-search-source-pills');
    expect(readSrc('src/components/SettingsTabPanel.vue')).toContain('<AudioSourcePriorityCard');
    expect(readSrc('src/desktop/views/DesktopSettingsView.vue')).toContain('<AudioSourcePriorityCard');

    // Iron guard: NEVER put source switchers on HomeView / DesktopHomeView!
    expect(readSrc('src/views/HomeView.vue')).not.toContain('search-source-pills');
    expect(readSrc('src/views/HomeView.vue')).not.toContain('AudioSourcePriorityCard');
    expect(readSrc('src/desktop/views/DesktopHomeView.vue')).not.toContain('search-source-pills');
    expect(readSrc('src/desktop/views/DesktopHomeView.vue')).not.toContain('AudioSourcePriorityCard');
  });
});
