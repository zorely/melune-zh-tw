import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'vue/compiler-sfc';
import {
  MAX_CLOUD_UPLOAD_BYTES,
  inferCloudBitrateCode,
  parseArtistTitleFromFileName,
  validateCloudUploadCandidate,
} from '@/services/cloud/cloudUploadStore';
import { findNextSpatialCandidate, toSpatialRect } from '@/tv/useSpatialNav';
import { resolveActiveShellMode, sanitizeUiFormFactorMode } from '@/platform/runtime';
import { resolvePlayableStream, clearCachedResolvedStream } from '@/services/playback/urlResolver';
import { groupKugouLoginDevices, kugouApi, parseKugouLoginDevicesResponse } from '@/services/kugou/kugouEngine';
import { compareSemver, FALLBACK_APP_VERSION } from '@/services/update/updateService';

const ROOT = path.resolve(__dirname, '..');

describe('MELUNE v2.8.3-beta.3 — Flagship Cloud Disk + Android TV 10-Foot Shell + Android Car Cockpit', () => {
  it('1. Validates cloud upload candidates (100MB limit, supported formats, filename parsing)', () => {
    expect(validateCloudUploadCandidate('周杰伦 - 晴天.flac', 32 * 1024 * 1024).valid).toBe(true);
    expect(validateCloudUploadCandidate('demo.MP3', 4 * 1024 * 1024).ext).toBe('mp3');
    expect(validateCloudUploadCandidate('oversize.wav', MAX_CLOUD_UPLOAD_BYTES + 1).valid).toBe(false);
    expect(validateCloudUploadCandidate('empty.mp3', 0).valid).toBe(false);
    expect(validateCloudUploadCandidate('notes.pdf', 12000).valid).toBe(false);

    expect(parseArtistTitleFromFileName('王菲 - 红豆.flac')).toEqual({ artist: '王菲', title: '红豆' });
    expect(parseArtistTitleFromFileName('Solo Track.mp3')).toEqual({ artist: '', title: 'Solo Track' });
    expect(inferCloudBitrateCode(980, 'flac')).toBe(5);
    expect(inferCloudBitrateCode(320, 'mp3')).toBe(4);
    expect(inferCloudBitrateCode(128, 'mp3')).toBe(2);
  });

  it('2. urlResolver prioritizes kugouApi.getCloudSongUrl for isCloudTrack queue auto-next', async () => {
    clearCachedResolvedStream();
    const cloudSpy = vi
      .spyOn(kugouApi, 'getCloudSongUrl')
      .mockResolvedValue('https://mcloud-cdn.kugou.com/private/track2.flac');
    const privSpy = vi.spyOn(kugouApi, 'getSongPrivilegeLite');

    try {
      const stream = await resolvePlayableStream(
        {
          id: 'cloud_2',
          hash: 'ABCDEF1234567890ABCDEF1234567890',
          title: 'Private Demo',
          artist: 'Independent',
          album: 'Cloud Disk',
          duration: 215,
          coverUrl: '',
          isCloudTrack: true,
          sourceTag: '音樂雲端硬碟',
        },
        'flac',
        { bypassCache: true },
      );

      expect(cloudSpy).toHaveBeenCalledTimes(1);
      expect(privSpy).not.toHaveBeenCalled();
      expect(stream.url).toBe('https://mcloud-cdn.kugou.com/private/track2.flac');
      expect(stream.sourceTag).toBe('音樂雲端硬碟');
      expect(stream.quality).toBe('flac');
    } finally {
      cloudSpy.mockRestore();
      privSpy.mockRestore();
      clearCachedResolvedStream();
    }
  });

  it('3. useSpatialNav 4-way geometry accurately moves focus across TV grid', () => {
    const railItem = toSpatialRect({ left: 40, top: 120, width: 200, height: 54 });
    const cardA = toSpatialRect({ left: 320, top: 120, width: 220, height: 150 });
    const cardB = toSpatialRect({ left: 580, top: 120, width: 220, height: 150 });
    const cardBelowA = toSpatialRect({ left: 320, top: 310, width: 220, height: 150 });

    const all = [
      { item: 'rail', rect: railItem },
      { item: 'cardA', rect: cardA },
      { item: 'cardB', rect: cardB },
      { item: 'cardBelowA', rect: cardBelowA },
    ];

    expect(findNextSpatialCandidate(railItem, all.slice(1), 'ArrowRight')?.item).toBe('cardA');
    expect(findNextSpatialCandidate(cardA, all.filter((x) => x.item !== 'cardA'), 'ArrowRight')?.item).toBe('cardB');
    expect(findNextSpatialCandidate(cardA, all.filter((x) => x.item !== 'cardA'), 'ArrowDown')?.item).toBe('cardBelowA');
    expect(findNextSpatialCandidate(cardA, all.filter((x) => x.item !== 'cardA'), 'ArrowLeft')?.item).toBe('rail');
    expect(findNextSpatialCandidate(cardBelowA, all.filter((x) => x.item !== 'cardBelowA'), 'ArrowUp')?.item).toBe('cardA');
    expect(findNextSpatialCandidate(railItem, all.slice(1), 'ArrowLeft')).toBeNull();
  });

  it('4. resolveActiveShellMode resolves auto, manual override, desktop, and URL preview flags', () => {
    expect(resolveActiveShellMode({ override: 'auto', detected: 'tv', isDesktop: false, search: '' })).toBe('tv');
    expect(resolveActiveShellMode({ override: 'auto', detected: 'car', isDesktop: false, search: '' })).toBe('car');
    expect(resolveActiveShellMode({ override: 'auto', detected: 'tablet', isDesktop: false, search: '' })).toBe('mobile');
    expect(resolveActiveShellMode({ override: 'auto', detected: 'phone', isDesktop: false, search: '' })).toBe('mobile');

    // Manual override wins over detected hardware
    expect(resolveActiveShellMode({ override: 'car', detected: 'phone', isDesktop: false, search: '' })).toBe('car');
    expect(resolveActiveShellMode({ override: 'mobile', detected: 'tv', isDesktop: false, search: '' })).toBe('mobile');

    // URL query preview hooks for headless visual verification
    expect(resolveActiveShellMode({ override: 'auto', detected: 'phone', isDesktop: false, search: '?mode=tv' })).toBe('tv');
    expect(resolveActiveShellMode({ override: 'auto', detected: 'phone', isDesktop: false, search: '?mode=car' })).toBe('car');
    expect(resolveActiveShellMode({ override: 'auto', detected: 'phone', isDesktop: false, search: '?desktop=1' })).toBe('desktop');
    expect(resolveActiveShellMode({ override: 'tv', detected: 'tv', isDesktop: true, search: '' })).toBe('desktop');

    expect(sanitizeUiFormFactorMode('tv')).toBe('tv');
    expect(sanitizeUiFormFactorMode('car')).toBe('car');
    expect(sanitizeUiFormFactorMode('invalid')).toBe('auto');
  });

  it('5. Android Manifest, Gradle ABI split, TV banner, and MediaBrowser Car tree are properly configured', () => {
    const manifest = fs.readFileSync(path.join(ROOT, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
    expect(manifest).toContain('android.software.leanback');
    expect(manifest).toContain('android.hardware.touchscreen');
    expect(manifest).toContain('android.intent.category.LEANBACK_LAUNCHER');
    expect(manifest).toContain('android:banner="@drawable/tv_banner_melune"');

    const bannerPath = path.join(ROOT, 'android/app/src/main/res/drawable/tv_banner_melune.xml');
    expect(fs.existsSync(bannerPath)).toBe(true);

    const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle'), 'utf8');
    expect(gradle).toContain("abiFilters 'arm64-v8a', 'x86_64'");
    expect(gradle).toContain("abiFilters 'arm64-v8a'");

    const serviceKt = fs.readFileSync(
      path.join(ROOT, 'android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt'),
      'utf8',
    );
    expect(serviceKt).toContain('LIBRARY_DAILY_ID');
    expect(serviceKt).toContain('LIBRARY_CLOUD_ID');
  });

  it('6. Compiles all v2.8.3-beta.3 Vue SFCs cleanly & enforces Android WebView CSS Guard + version alignment', () => {
    const sfcs = [
      'src/components/CloudUploadModal.vue',
      'src/views/CloudView.vue',
      'src/desktop/views/DesktopCloudView.vue',
      'src/tv/TvShell.vue',
      'src/tv/TvNowPlayingStage.vue',
      'src/car/CarShell.vue',
      'src/App.vue',
    ];
    for (const rel of sfcs) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const { errors } = parse(src, { filename: rel });
      expect(errors, `${rel} SFC parse errors`).toEqual([]);
    }

    // Strict Android WebView CSS Guard on new TV & Car stylesheets
    for (const cssRel of ['src/tv/tv-stage.css', 'src/car/car-cockpit.css']) {
      const css = fs.readFileSync(path.join(ROOT, cssRel), 'utf8');
      expect(css).not.toMatch(/\.dark\s+\*/);
      expect(css).not.toContain(':where(');
      expect(css).not.toContain('@layer');
      expect(css).not.toContain('oklch(');
      expect(css).not.toContain('oklab(');
      expect(css).not.toContain('color-mix(');
      // Verify -webkit-backdrop-filter always precedes standard backdrop-filter
      const lines = css.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (/^\s*backdrop-filter\s*:/.test(lines[i])) {
          expect(lines[i - 1] || '', `${cssRel}:${i + 1} missing preceding -webkit-backdrop-filter`).toMatch(
            /-webkit-backdrop-filter\s*:/,
          );
        }
      }
    }

    // Verify non-blurred CloudUploadModal backdrop, zero marketing copy in TV, and dedicated landscape Car QR + EQ modals
    const cloudModalSrc = fs.readFileSync(path.join(ROOT, 'src/components/CloudUploadModal.vue'), 'utf8');
    expect(cloudModalSrc).not.toMatch(/\.cloud-upload-backdrop\s*\{[^}]*backdrop-filter/s);
    const tvShellSrc = fs.readFileSync(path.join(ROOT, 'src/tv/TvShell.vue'), 'utf8');
    expect(tvShellSrc).not.toContain('Apple Music tvOS 级');
    expect(tvShellSrc).toContain('data-tv-chart-drill');
    const tvKtvSrc = fs.readFileSync(path.join(ROOT, 'src/tv/TvNowPlayingStage.vue'), 'utf8');
    expect(tvKtvSrc).toContain('data-tv-ktv-word-sweep');
    expect(tvKtvSrc).toContain('data-tv-ktv-queue-pane');
    const carShellSrc = fs.readFileSync(path.join(ROOT, 'src/car/CarShell.vue'), 'utf8');
    expect(carShellSrc).toContain('data-car-qr-modal');
    expect(carShellSrc).toContain('data-car-eq-modal');
    expect(carShellSrc).not.toContain('ui.loginModalOpen = true');

    // Verify all sheets/modals/shells wire real Vue GPU Transitions (no broken sheet-fade)
    const loginDevicesSrc = fs.readFileSync(path.join(ROOT, 'src/components/LoginDevicesSheet.vue'), 'utf8');
    expect(loginDevicesSrc).toContain('<Transition name="dev-sheet-modal" appear>');
    expect(loginDevicesSrc).toContain('dev-sheet-panel');
    expect(loginDevicesSrc).not.toContain('sheet-fade');
    expect(tvShellSrc).toContain('<Transition name="tv-page-swap"');
    expect(tvShellSrc).toContain('<Transition name="tv-modal-pop"');
    expect(tvKtvSrc).toContain('<Transition name="tv-ktv-reveal"');
    expect(carShellSrc).toContain('<Transition name="car-feed-swap"');
    expect(carShellSrc).toContain('<Transition name="car-modal-pop"');
    expect(carShellSrc).toContain('<Transition name="car-lyrics-slide"');

    // Dual-platform v2.8.3-beta.3 alignment check
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const tauri = JSON.parse(fs.readFileSync(path.join(ROOT, 'src-tauri/tauri.conf.json'), 'utf8'));
    const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle'), 'utf8');
    const cargo = fs.readFileSync(path.join(ROOT, 'src-tauri/Cargo.toml'), 'utf8');

    expect(pkg.version).toBe('2.8.3');
    expect(FALLBACK_APP_VERSION).toBe('2.8.3');
    expect(gradle).toContain('versionCode 92');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.6.3"');
    expect(tauri.version).toBe('2.8.3');
    expect(cargo).toContain('version = "2.8.3"');
    expect(compareSemver('2.8.3-beta.3', '2.8.3-beta.2')).toBeGreaterThan(0);
    expect(compareSemver('2.8.3-beta.3', '2.8.2')).toBeGreaterThan(0);
  });

  it('7. Deduplicates identical physical devices and folds same-name historical KuGou sessions cleanly', () => {
    const parsed = parseKugouLoginDevicesResponse(
      {
        status: 1,
        error_code: 0,
        data: {
          li: [
            { mid: 'mid_self', dev: 'PureTone', app: '安卓酷狗概念版', appid: '3116', ver: '12000', t: '1765624100', login_type: '2' },
            { mid: 'mid_self', dev: 'PureTone', app: '安卓酷狗概念版', appid: '3116', ver: '12000', t: '1765623000', login_type: '2' },
            { mid: 'mid_old_1', dev: 'PureTone', app: '安卓酷狗概念版', appid: '3116', ver: '12000', t: '1765624000', login_type: '6' },
            { mid: 'mid_old_2', dev: 'PureTone', app: '安卓酷狗概念版', appid: '3116', ver: '12000', t: '1765623500', login_type: '6' },
            { mid: 'mid_old_3', dev: 'PureTone', app: '安卓酷狗概念版', appid: '3116', ver: '12000', t: '1765622000', login_type: '6' },
            { mid: 'mid_echo_1', dev: 'EchoMusic', app: '安卓酷狗概念版', appid: '3116', ver: '12000', t: '1765621500', login_type: '2' },
            { mid: 'mid_echo_2', dev: 'EchoMusic', app: '安卓酷狗概念版', appid: '3116', ver: '12000', t: '1765621000', login_type: '2' },
            { mid: 'mid_vivo', dev: 'V2509A', app: '安卓酷狗概念版', appid: '3116', ver: '12000', t: '1765623800', login_type: '2' },
          ],
        },
      },
      'mid_self',
      '',
    );

    expect(parsed.ok).toBe(true);
    // Identical mid_self duplicate strictly removed: 8 raw -> 7 unique physical sessions
    expect(parsed.devices).toHaveLength(7);
    expect(parsed.devices[0].isCurrent).toBe(true);

    // Smart grouping folds PureTone(3) & EchoMusic(2) while keeping current PureTone standalone at top
    const groups = groupKugouLoginDevices(parsed.devices);
    expect(groups).toHaveLength(4);
    expect(groups[0].isCurrent).toBe(true);
    expect(groups[0].sessions).toHaveLength(1);
    const ptOldGroup = groups.find((g) => !g.isCurrent && g.primary.deviceName === 'PureTone');
    expect(ptOldGroup?.sessions).toHaveLength(3);
    expect(ptOldGroup?.kickableSessions).toHaveLength(3);
    const echoGroup = groups.find((g) => g.primary.deviceName === 'EchoMusic');
    expect(echoGroup?.sessions).toHaveLength(2);
  });
});
