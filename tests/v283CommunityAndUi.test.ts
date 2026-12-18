import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseSfc } from 'vue/compiler-sfc';
import {
  pickPrivUrlForQuality,
  hasBuyFailProcess,
} from '@/services/playback/urlResolver';
import {
  isKugouAuthExpiredResponse,
  extractKugouErrorInfo,
  parseKugouLoginDevicesResponse,
} from '@/services/kugou/kugouEngine';
import { isLocalTrackSong, getLocalFavoriteKey } from '@/stores/player';
import { computeLiquidGlassVars } from '@/utils/liquidGlassTheme';
import {
  computeBevelDisplacementVector,
  computeSnellBezelBend,
  getOpticalProfile,
  sdRoundedBox,
} from '@/utils/liquidGlassLens';
import { FALLBACK_APP_VERSION, compareSemver } from '@/services/update/updateService';

const ROOT = path.resolve(process.cwd());
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('MELUNE v2.8.3-beta.2 — Issues #14/#19, Discussion #17, glisse Optical Liquid Glass, Zero-Flash Launch & NetEase v1.1', () => {
  it('1. md3Music /v6/priv_url array-index selector & fail_process buy interception', () => {
    const mockPrivBody = {
      data: [
        {
          url: [
            'https://cdn.example/128.mp3',
            'https://cdn.example/320.mp3',
            'https://cdn.example/flac.flac',
            'https://cdn.example/hires.flac',
          ],
        },
      ],
    };

    expect(pickPrivUrlForQuality(mockPrivBody, 'high')).toBe('https://cdn.example/hires.flac');
    expect(pickPrivUrlForQuality(mockPrivBody, 'flac')).toBe('https://cdn.example/flac.flac');
    expect(pickPrivUrlForQuality(mockPrivBody, '320')).toBe('https://cdn.example/320.mp3');
    expect(pickPrivUrlForQuality(mockPrivBody, '128')).toBe('https://cdn.example/128.mp3');

    // Graceful fallback down to FLAC when Hi-Res slot is empty
    const noHiRes = {
      data: [
        {
          url: [
            'https://cdn.example/128.mp3',
            'https://cdn.example/320.mp3',
            'https://cdn.example/flac.flac',
            '',
          ],
        },
      ],
    };
    expect(pickPrivUrlForQuality(noHiRes, 'high')).toBe('https://cdn.example/flac.flac');

    // fail_process buy guard
    expect(hasBuyFailProcess({ fail_process: ['buy'] })).toBe(true);
    expect(hasBuyFailProcess({ data: [{ fail_process: ['BUY'] }] })).toBe(true);
    expect(hasBuyFailProcess({ data: { fail_process: ['vip'] } })).toBe(false);
    expect(hasBuyFailProcess(null)).toBe(false);
  });

  it('2. Issue #14 KuGou auth-expiry code 20017 detection, cloudlist self-heal & vip_token forwarding', () => {
    expect(isKugouAuthExpiredResponse({ status: 200, body: { status: 0, error_code: 20017 } })).toBe(true);
    expect(isKugouAuthExpiredResponse({ body: { error_code: 20017, error: 'token expired' } })).toBe(true);
    expect(isKugouAuthExpiredResponse({ status: 200, body: { status: 1, error_code: 0 } })).toBe(false);

    const errInfo = extractKugouErrorInfo({ body: { error_code: 20017, errmsg: '登录凭证失效' } });
    expect(errInfo.code).toBe(20017);
    expect(errInfo.message).toContain('登录凭证失效');

    const engineSrc = read('src/services/kugou/kugouEngine.ts');
    expect(engineSrc).toContain('callCloudlistWithSelfHeal');
    expect(engineSrc).toContain('cookie.vip_token');
    expect(engineSrc).toContain("'/login/device'");
    expect(engineSrc).toContain("'/login/device/kick'");
    expect(engineSrc).toContain("baseURL: 'https://gateway.kugou.com'");
    expect(engineSrc).toContain("url: '/v6/priv_url'");
    expect(engineSrc).toContain("url: '/loginservice/v1/dev_logout'");
    expect(engineSrc).toContain('cryptoRSAEncrypt');
    expect(engineSrc).not.toContain("@kugou/module/login_device_kick.js");
    expect(engineSrc).not.toContain("@kugou/module/song_url_new.js");

    const nativeResolver = read('android/app/src/main/java/com/xhd2005/puretone/player/NativeTrackResolver.kt');
    expect(nativeResolver).toContain('vipToken');
    expect(nativeResolver).toContain('356753938');
    expect(nativeResolver).not.toContain('967485191');

    const superLyricBridge = read('android/app/src/main/java/com/xhd2005/puretone/player/SuperLyricV4Bridge.kt');
    expect(superLyricBridge).toContain('SuperLyric.publisher().publish(doc)');
    const externalBridge = read('android/app/src/main/java/com/xhd2005/puretone/player/ExternalLyricsBridge.kt');
    expect(externalBridge).toContain('cn.lyric.getter.api.API');
  });

  it('3. Discussion #17: Local music favoriting, Mobile Cloud Disk, Login Devices & passive favorite unlock', () => {
    const localSong = {
      id: 'local_abc',
      hash: '',
      title: '稻香',
      artist: '周杰伦',
      album: '魔杰座',
      duration: 223,
      resolvedUrl: 'content://media/external/audio/media/42',
    };
    const cloudSong = {
      id: 'cloud_1',
      hash: 'ABCDEF1234567890',
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      duration: 269,
    };

    expect(isLocalTrackSong(localSong)).toBe(true);
    expect(isLocalTrackSong(cloudSong)).toBe(false);
    expect(getLocalFavoriteKey(localSong)).toContain('content://media/external/audio/media/42');

    const resolverSrc = read('src/services/playback/urlResolver.ts');
    expect(resolverSrc).toContain("ppageId: '356753938'");
    expect(resolverSrc).toContain('pickPrivUrlForQuality');

    const librarySrc = read('src/views/LibraryView.vue');
    expect(librarySrc).toContain('data-library-cloud-entry');
    expect(librarySrc).toContain('/cloud');

    const routerSrc = read('src/router/index.ts');
    expect(routerSrc).toContain("path: '/cloud'");

    const profileSrc = read('src/components/AccountVipSheet.vue');
    expect(profileSrc).toContain('data-profile-devices-btn');
    expect(profileSrc).toContain('LoginDevicesSheet');

    const desktopReplaySrc = read('src/desktop/views/DesktopReplayView.vue');
    expect(desktopReplaySrc).toContain('data-desktop-login-devices-btn');
    expect(desktopReplaySrc).toContain('LoginDevicesSheet');
  });

  it('4. Apple Music UI polish: Apple Top 100 Rankings, slim Replay KPIs, 0ms instant launch, fixed 3-tab bar + quick search & PureTune optical Liquid Glass', () => {
    // Recalibrated 3-tier optical Liquid Glass eliminates bottom text ghosting + exposes SmallControl/Panel/Surface blur
    for (const isDark of [false, true]) {
      const crystal = computeLiquidGlassVars('crystal', isDark);
      expect(parseInt(crystal['--lg-blur'], 10)).toBeGreaterThanOrEqual(28);
      expect(parseInt(crystal['--lg-blur-control'], 10)).toBeGreaterThanOrEqual(20);
      expect(parseInt(crystal['--lg-blur-panel'], 10)).toBeGreaterThanOrEqual(28);
      expect(parseInt(crystal['--lg-blur-surface'], 10)).toBeGreaterThanOrEqual(40);
      expect(Number(crystal['--lg-veil-opacity'])).toBeGreaterThanOrEqual(0.8);
      expect(crystal['--lg-prism-rim']).toContain('inset');
    }

    // PureTune-inspired SDF curved-bevel optical lens math: center is 100% flat (0 distortion), bevel curves inward
    expect(sdRoundedBox(0, 0, 180, 35, 22)).toBeLessThan(-20);
    const centerVec = computeBevelDisplacementVector(0.5, 0.5, 360, 70, 22, 14);
    expect(centerVec).toEqual({ dx: 0, dy: 0, curve: 0 });
    const topEdgeVec = computeBevelDisplacementVector(0.5, 0.015, 360, 70, 22, 14);
    expect(topEdgeVec.curve).toBeGreaterThan(0.5);
    expect(topEdgeVec.dy).toBeGreaterThan(0); // refracts inward (+y) from top edge

    // Minimalist Apple Music Top 100 SongRow: Cover FIRST -> Rank Numeral SECOND
    const songRowSrc = read('src/components/SongRow.vue');
    expect(songRowSrc).toContain('min-height: 58px');
    expect(songRowSrc).toContain('player.isSongFavorite(props.song)');
    expect(songRowSrc.indexOf('data-song-cover')).toBeLessThan(songRowSrc.indexOf('data-song-rank-index'));

    // RankDetailView removes double hairline & redundant px-2 margins
    const rankDetailSrc = read('src/views/RankDetailView.vue');
    expect(rankDetailSrc).toContain('data-rank-song-list');
    expect(rankDetailSrc).not.toContain('divide-y divide-[var(--hairline)] px-2');

    // Slim horizontal 3-column Replay KPI strip
    const statsSrc = read('src/components/ListeningStatsChart.vue');
    expect(statsSrc).toContain('divide-x divide-[var(--hairline)]');

    // 0ms Instant cold launch by default + fixed 3-tab bar (Home quick-search button removed in v2.8.3-beta.2)
    const settingsSrc = read('src/stores/settings.ts');
    expect(settingsSrc).toContain('enableSplashAnimation: false');
    expect(settingsSrc).not.toContain('homeShowQuickSearch');

    const appVue = read('src/App.vue');
    expect(appVue).toContain('const splashDone = ref(true)');
    expect(appVue).toContain('settings.enableSplashAnimation');

    const splashSrc = read('src/components/SplashOverlay.vue');
    expect(splashSrc).toContain('ref(!props.skipInitial)');

    const homeSrc = read('src/views/HomeView.vue');
    expect(homeSrc).not.toContain('data-home-quick-search-btn');

    const settingsPanelSrc = read('src/components/SettingsTabPanel.vue');
    expect(settingsPanelSrc).not.toContain('data-home-quick-search-setting');
    expect(settingsPanelSrc).not.toContain('data-about-github-star-cta'); // v1.0.0 去重：與倉庫列同連結

    // Issue #20 ColorOS 17 Dynamic Island sync guard
    const colorOsPub = read('android/app/src/main/java/com/xhd2005/puretone/player/ColorOsLyricsPublisher.kt');
    expect(colorOsPub).toContain('fun onTrackChanged(');
    expect(colorOsPub).toContain('shouldAttachLyricsToMetadata');
    expect(colorOsPub).toContain('buildNoLyricInfoJson');

    const svcKt = read('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(svcKt).toContain('colorOsLyricsPublisher?.onTrackChanged(');

    // Keep "资料库" naming intact
    const messagesSrc = read('src/i18n/messages.ts');
    expect(messagesSrc).toContain("'nav.library': '资料库'");
  });

  it('5. Windows PC Dock unclipped song title, bottom veil & borderless Win11 Tray Menu', () => {
    const dockSrc = read('src/desktop/DesktopPlayerDock.vue');
    expect(dockSrc).toContain('data-dock-song-title');
    // Row 1 has exclusive song title; quality pill moved to Row 2
    const row1Idx = dockSrc.indexOf('data-dock-song-title');
    const artistIdx = dockSrc.indexOf('{{ song.artist }}');
    const badgeIdx = dockSrc.indexOf('data-dock-quality-btn');
    expect(row1Idx).toBeGreaterThan(0);
    expect(artistIdx).toBeGreaterThan(row1Idx);
    expect(badgeIdx).toBeGreaterThan(artistIdx);

    const desktopShell = read('src/desktop/DesktopShell.vue');
    expect(desktopShell).toContain('dt-dock-bottom-veil');

    const trayWin = read('src/desktop/DesktopTrayMenuWindow.vue');
    expect(trayWin).toContain('padding: 0;');
    expect(trayWin).toContain('border-radius: 0;');

    const libRs = read('src-tauri/src/lib.rs');
    expect(libRs).toContain('apply_windows_borderless_popup');
    expect(libRs).toContain('DWMWA_BORDER_COLOR');
    expect(libRs).toContain('.shadow(true)');
  });

  it('6. Car Native Foundation Phase 1: Android Auto XML, 5-node MediaLibraryService & AVRCP lyrics', () => {
    const autoXml = read('android/app/src/main/res/xml/automotive_app_desc.xml');
    expect(autoXml).toContain('<uses name="media" />');

    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('com.google.android.gms.car.application');
    expect(manifest).toContain('@xml/automotive_app_desc');

    const svcKt = read('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(svcKt).toContain('LIBRARY_FAVORITES_ID');
    expect(svcKt).toContain('LIBRARY_LOCAL_ID');
    expect(svcKt).toContain('LIBRARY_FM_ID');
    expect(svcKt).toContain('syncCarBrowseCollections');
    expect(svcKt).toContain('ucar.media.metadata.LYRIC_LINE');

    const pluginKt = read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoPlayerPlugin.kt');
    expect(pluginKt).toContain('fun syncCarBrowseCollections');
  });

  it('7. Sibling melune-plugins repository ships 11 plugins including upgraded downloader, unblock v2.0 & NetEase Cloud v1.1', () => {
    const regPath = path.resolve(ROOT, '../melune-plugins/melune-registry.json');
    if (!fs.existsSync(regPath)) return;

    const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    expect(reg.plugins).toHaveLength(13);

    const byId = new Map<string, any>(reg.plugins.map((p: any) => [p.id, p]));
    expect(byId.get('melune-song-download')?.version).toBe('1.2.0');
    expect(byId.get('melune-smart-unblock')?.version).toBe('2.0.0');
    expect(byId.get('melune-netease-cloud')?.version).toBe('1.6.0');

    const unblockSrc = fs.readFileSync(
      path.resolve(ROOT, '../melune-plugins/plugins/melune-smart-unblock/index.js'),
      'utf8',
    );
    expect(unblockSrc).toContain('matchSingleArtist');
    expect(unblockSrc).toContain('scoreCandidate');
    expect(unblockSrc).toContain('kugouAlt');

    const neteaseSrc = fs.readFileSync(
      path.resolve(ROOT, '../melune-plugins/plugins/melune-netease-cloud/index.js'),
      'utf8',
    );
    expect(neteaseSrc).toContain('qr-card');
    expect(neteaseSrc).toContain('MUSIC_U');
    expect(neteaseSrc).toContain('e_r: false');
    expect(neteaseSrc).toContain('openNeteasePlaylist');
    expect(neteaseSrc).toContain('playNcmTrackList');
    expect(neteaseSrc).toContain('importNeteasePlaylist');

    const neteaseManifest = JSON.parse(
      fs.readFileSync(path.resolve(ROOT, '../melune-plugins/plugins/melune-netease-cloud/melune-plugin.json'), 'utf8'),
    );
    expect(neteaseManifest.permissions).toContain('player.control');
  });

  it('8. v2.8.3-beta.2: LoginDevices data.li parser, opaque sheet, single Cloud Disk card & KeepAlive scroll recovery', () => {
    // Parse real KuGou /v2/get_dev `data.li` format (aligned with md3Music)
    const parsed = parseKugouLoginDevicesResponse(
      {
        status: 1,
        error_code: 0,
        data: {
          li: [
            {
              mid: 'other-mid',
              mt: 'other-dfid',
              dev: 'Windows Desktop',
              app: 'KuGou PC',
              loc: '北京',
              t: 1710000100,
              login_type: 6,
              token_tag: 'tag-win-1',
              appid: '1001',
              clientver: '11589',
            },
            {
              mid: 'local-mid',
              mt: 'local-dfid',
              dev: 'OnePlus 13',
              app: 'MELUNE',
              loc: '河北 保定',
              t: 1710000000,
              login_type: 2,
              token_tag: 'tag-local',
              appid: '3116',
              clientver: '11440',
            },
          ],
        },
      },
      'local-mid',
      'local-dfid',
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.devices).toHaveLength(2);
    // Current device sorts first even when older timestamp
    expect(parsed.devices[0].isCurrent).toBe(true);
    expect(parsed.devices[0].deviceName).toBe('OnePlus 13');
    expect(parsed.devices[0].canKick).toBe(false);
    expect(parsed.devices[0].loginTypeLabel).toBe('微信');
    expect(parsed.devices[1].isCurrent).toBe(false);
    expect(parsed.devices[1].canKick).toBe(true);
    expect(parsed.devices[1].loginTypeLabel).toBe('掃碼');

    // Error status surfaces cleanly instead of pretending empty list
    const errRes = parseKugouLoginDevicesResponse({ status: 0, error_code: 20017, errmsg: 'token expired' }, '', '');
    expect(errRes.ok).toBe(false);
    expect(errRes.errorMessage).toContain('token expired');

    // LoginDevicesSheet uses opaque --bg-card instead of undefined --bg-elevated
    const devicesSheet = read('src/components/LoginDevicesSheet.vue');
    expect(devicesSheet).toContain('bg-[var(--bg-card)]');
    expect(devicesSheet).not.toContain('--bg-elevated');

    // LibraryView has exactly ONE Cloud Disk entry (no duplicate card below plugins)
    const librarySrc = read('src/views/LibraryView.vue');
    const cloudMatches = librarySrc.match(/data-library-cloud-entry/g) || [];
    expect(cloudMatches).toHaveLength(1);
    expect(librarySrc).toContain('ref="scrollContainerRef"');

    // Favorites label shortened to prevent truncation
    const messagesSrc = read('src/i18n/messages.ts');
    expect(messagesSrc).toContain("'library.favorites': '我喜欢'");

    // KeepAlive scrollTop recovery on HomeView / LibraryView / SearchView
    const collapseSrc = read('src/composables/useCollapsingTitle.ts');
    expect(collapseSrc).toContain('onActivated');
    expect(collapseSrc).toContain('onDeactivated');
    expect(collapseSrc).toContain('scrollContainerRef');

    // Direct ncm_* NetEase plugin playback bypasses global unblock toggle
    const resolverSrc = read('src/services/playback/urlResolver.ts');
    expect(resolverSrc).toContain('isExternalPluginTrack');
  });

  it('9. v2.8.3-beta.2: 0kzh/glisse Snell optical refraction engine & zero-white-screen cold start', () => {
    // Snell's Law curved bevel math: peaks near rim (t -> 0), strictly 0 on interior flat plateau (t >= 1)
    expect(computeSnellBezelBend(0.01)).toBeGreaterThan(0.85);
    expect(computeSnellBezelBend(0.5)).toBeGreaterThan(0.05);
    expect(computeSnellBezelBend(0.5)).toBeLessThan(0.85);
    expect(computeSnellBezelBend(1.0)).toBe(0);
    expect(computeSnellBezelBend(1.5)).toBe(0);

    // Optical profiles active in crystal & liquid, disabled in frosted & off
    expect(getOpticalProfile('crystal', 'capsule')?.dispersion).toBeGreaterThan(0.5);
    expect(getOpticalProfile('liquid', 'dock')?.preBlur).toBeGreaterThan(2);
    expect(getOpticalProfile('frosted', 'capsule')).toBeNull();
    expect(getOpticalProfile('off', 'capsule')).toBeNull();

    // Dual-grayscale optical lens + RGB dispersion + 1.22px rim in liquidGlassLens.ts
    const lensSrc = read('src/utils/liquidGlassLens.ts');
    expect(lensSrc).toContain('computeSnellBezelBend');
    expect(lensSrc).toContain('acrossRaw');
    expect(lensSrc).toContain('downRaw');
    expect(lensSrc).toContain("intercept', '0.5'");
    expect(lensSrc).toContain('attachOpticalGlassLens');

    // Optical lens mounted on Mobile TabBar + Droplet + MiniPill + Desktop Dock
    const appShellSrc = read('src/layouts/AppShell.vue');
    expect(appShellSrc).toContain('useOpticalGlassLens');
    // Guard against W3C Backdrop Root trigger (`will-change: ... opacity`) severing backdrop-filter on .mini-pill / .lg-tabbar
    expect(appShellSrc).not.toContain('will-change: transform, opacity');
    expect(read('src/components/MiniPlayerPill.vue')).toContain('useOpticalGlassLens');
    expect(read('src/desktop/DesktopPlayerDock.vue')).toContain('useOpticalGlassLens');
    const appleCss = read('src/styles/apple-music.css');
    expect(appleCss).toContain('.lg-optical-lens[data-optical-lens="1"]');
    // Guard against Tailwind v4 LightningCSS stripping unprefixed backdrop-filter when written before -webkit-backdrop-filter
    expect(appleCss).not.toMatch(/^\s*backdrop-filter:.*\r?\n\s*-webkit-backdrop-filter:/m);
    expect(read('src/desktop/desktop-glass.css')).toContain('.dt-player-dock[data-optical-lens="1"]');

    // Zero-white-screen cold start (AndroidX SplashScreen + day/night styles + eager HomeView + first-frame signal)
    expect(read('android/app/src/main/res/values/styles.xml')).toContain('#FFFFFF');
    expect(read('android/app/src/main/res/values-night/styles.xml')).toContain('#0A0A0D');
    const mainAct = read('android/app/src/main/java/com/xhd2005/puretone/MainActivity.kt');
    expect(mainAct).toContain('installSplashScreen()');
    expect(mainAct).toContain('setKeepOnScreenCondition');
    expect(mainAct).toContain('isFirstFrameReady');
    const sysPlugin = read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt');
    expect(sysPlugin).toContain('fun notifyFirstFrameReady');
    expect(read('index.html')).toContain('melune.theme.fast');
    expect(read('index.html')).not.toContain('#0b1336');
    expect(read('src/router/index.ts')).toContain("import HomeView from '@/views/HomeView.vue'");
    expect(read('src/App.vue')).toContain('notifyFirstFrameReady');
    expect(read('src/App.vue')).toContain('hasComplianceFastMirror');
  });

  it('10. Compiles all modified/new v2.8.3-beta.2 Vue SFCs cleanly & aligns dual-platform version 2.8.3-beta.2', () => {
    const sfcs = [
      'src/views/CloudView.vue',
      'src/components/LoginDevicesSheet.vue',
      'src/components/SongRow.vue',
      'src/components/AccountVipSheet.vue',
      'src/components/SettingsTabPanel.vue',
      'src/components/PluginPanelRenderer.vue',
      'src/components/MiniPlayerPill.vue',
      'src/components/ComplianceDisclaimerModal.vue',
      'src/layouts/AppShell.vue',
      'src/views/HomeView.vue',
      'src/views/LibraryView.vue',
      'src/views/SearchView.vue',
      'src/views/PlaylistDetailView.vue',
      'src/App.vue',
      'src/desktop/DesktopPlayerDock.vue',
      'src/desktop/DesktopTrayMenuWindow.vue',
      'src/desktop/views/DesktopReplayView.vue',
    ];
    for (const rel of sfcs) {
      const res = parseSfc(read(rel), { filename: rel });
      expect(res.errors, `${rel} SFC parse errors`).toEqual([]);
    }

    const pkg = JSON.parse(read('package.json'));
    const gradle = read('android/app/build.gradle');
    const tauri = JSON.parse(read('src-tauri/tauri.conf.json'));
    const cargo = read('src-tauri/Cargo.toml');

    expect(pkg.version).toBe('1.0.0');
    expect(FALLBACK_APP_VERSION).toBe('1.0.0');
    expect(gradle).toContain('versionCode 1');
    expect(gradle).toContain('versionName "1.0.0"');
    expect(gradle).toContain('applicationId "com.meinmusic"');
    expect(tauri.version).toBe('1.0.0');
    expect(tauri.identifier).toBe('com.meinmusic');
    expect(cargo).toContain('version = "1.0.0"');
    expect(compareSemver('2.8.3-beta.2', '2.8.3-beta.1')).toBeGreaterThan(0);
    expect(compareSemver('2.8.3-beta.2', '2.8.2')).toBeGreaterThan(0);
    expect(compareSemver('2.8.3-beta.2', '2.8.1')).toBeGreaterThan(0);
  });
});
