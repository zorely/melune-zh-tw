import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileTemplate, parse as parseSfc } from 'vue/compiler-sfc';
import {
  computeLiquidGlassVars,
  DEFAULT_LIQUID_GLASS_INTENSITY,
  DEFAULT_LIQUID_GLASS_PRESET,
  sanitizeLiquidGlassIntensity,
  sanitizeLiquidGlassPreset,
} from '@/utils/liquidGlassTheme';
import {
  sanitizeKeepScreenOnMode,
  shouldKeepNowPlayingScreenOn,
} from '@/utils/keepScreenOnPolicy';
import { buildCenteredNativeCatalogWindow } from '@/stores/player';

const rootDir = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(rootDir, rel), 'utf-8');

describe('MELUNE v2.7.4-beta.3 — Background Survival, Personal FM Fix, Liquid Glass Slider & Keep-Awake', () => {
  it('Pillar 1 (Web): buildCenteredNativeCatalogWindow keeps 1200-track centered window around currentIndex', () => {
    const small = Array.from({ length: 120 }, (_, i) => ({ id: `s_${i}` }));
    const smallWin = buildCenteredNativeCatalogWindow(small, 42, 1200);
    expect(smallWin.startOffset).toBe(0);
    expect(smallWin.mappedIndex).toBe(42);
    expect(smallWin.tracks).toHaveLength(120);

    const large = Array.from({ length: 1600 }, (_, i) => ({ id: `s_${i}` }));
    const tailWin = buildCenteredNativeCatalogWindow(large, 1350, 1200);
    expect(tailWin.tracks).toHaveLength(1200);
    expect(tailWin.startOffset + tailWin.mappedIndex).toBe(1350);
    expect(tailWin.tracks[tailWin.mappedIndex].id).toBe('s_1350');
    expect(tailWin.tracks[tailWin.tracks.length - 1].id).toBe('s_1599');

    const headWin = buildCenteredNativeCatalogWindow(large, 10, 1200);
    expect(headWin.startOffset).toBe(0);
    expect(headWin.mappedIndex).toBe(10);
    expect(headWin.tracks[10].id).toBe('s_10');

    const playerSrc = read('src/stores/player.ts');
    const syncIdx = playerSrc.indexOf('syncNativeContextAndCatalog(true);');
    const loadIdx = playerSrc.indexOf('await echoPlayer.load({');
    expect(syncIdx).toBeGreaterThan(-1);
    expect(loadIdx).toBeGreaterThan(syncIdx);
  });

  it('Pillar 1 (Native): all 7 Android background/screen-off auto-stop root causes & flight recorder are hardened', () => {
    const svc = read('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    // RC-1: Fixed EOF autonomous guard
    expect(svc).toContain('shouldRunEofAutonomousFallback(');
    expect(svc).not.toContain('if (exoPlayer.isPlaying || exoPlayer.playWhenReady) return@Runnable');
    // RC-2: Media3 FGS shield + START_STICKY
    expect(svc).toContain('if ((raw == Player.STATE_ENDED || raw == Player.STATE_IDLE) && isBackgroundTransitionActive())');
    expect(svc).toContain('Player.STATE_BUFFERING');
    expect(svc).toContain('return START_STICKY');
    // RC-4: Screen-off receiver + single-deck gapless + proactive 35s lookahead
    expect(svc).toContain('Intent.ACTION_SCREEN_OFF');
    expect(svc).toContain('shouldUseDualDeckOverlap(');
    expect(svc).toContain('launchProactiveNativeLookahead(');
    expect(svc).toContain('shouldTriggerProactiveNativeLookahead(');
    // RC-5: Adaptive ticker & low-power WiFi lock (no 4h LOW_LATENCY lock)
    expect(svc).toContain('computeTickerIntervalMs(');
    expect(svc).toContain('stopTimeTicker()');
    expect(svc).toContain('WIFI_MODE_FULL_HIGH_PERF');
    expect(svc).not.toContain('WIFI_MODE_FULL_LOW_LATENCY');
    // RC-6: Trial stream auto-skip timeout
    expect(svc).toContain('TRIAL_RECOVERY_FALLBACK_TIMEOUT_MS');
    expect(svc).toContain('TRIAL_AUTO_SKIP');
    // Flight recorder hooks
    expect(svc).toContain('PlaybackFlightRecorder.record(');

    // MainActivity stops forcing Chromium webView.onResume() while backgrounded/screen-off
    const mainAct = read('android/app/src/main/java/com/xhd2005/puretone/MainActivity.kt');
    expect(mainAct).toContain('EchoPlaybackService.setAppInForeground(false)');
    expect(mainAct).toContain('EchoPlaybackService.setAppInForeground(true)');
    expect(mainAct).toContain('pm.isInteractive');
    const onPauseMatch = mainAct.match(/override fun onPause\(\)[\s\S]*?override fun onStop\(\)/);
    expect(onPauseMatch).toBeTruthy();
    expect(onPauseMatch![0]).not.toContain('webView?.onResume()');

    // EchoPlayerPlugin uses startService (avoiding cold-start 5s FGS timeout) & exposes diagnostics
    const playerPlugin = read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoPlayerPlugin.kt');
    expect(playerPlugin).toContain('fun getPlaybackDiagnostics(');
    expect(playerPlugin).toContain('fun clearPlaybackDiagnostics(');
    expect(playerPlugin).toContain('startPlaybackServiceIfNeeded(');
    expect(playerPlugin).not.toContain('ContextCompat.startForegroundService');

    // NativeTrackResolver has offline SimpleCache, /v2/get_res_privilege/lite, /v6/priv_url & 24-char dfid
    const resolver = read('android/app/src/main/java/com/xhd2005/puretone/player/NativeTrackResolver.kt');
    expect(resolver).toContain('findCachedStreamForTrack');
    expect(resolver).toContain('/v2/get_res_privilege/lite');
    expect(resolver).toContain('/v6/priv_url');
    expect(resolver).toContain('executeWithTransientRetry');
    expect(resolver).toContain('ensureDfid');

    // Collapsible diagnostics UI in Settings
    const settingsPanel = read('src/components/SettingsTabPanel.vue');
    expect(settingsPanel).toContain('data-bg-diag-toggle');
    expect(settingsPanel).toContain('data-bg-diag-panel');
    expect(settingsPanel).toContain('getPlaybackDiagnostics');
  });

  it('Pillar 2: Personal FM separates activeFmMode/activeFmPoolId from preview preferences & adds refresh button', () => {
    const playerSrc = read('src/stores/player.ts');
    expect(playerSrc).toContain('const activeFmMode = ref<');
    expect(playerSrc).toContain('const activeFmPoolId = ref<');
    expect(playerSrc).toContain('const activeFmStationId = ref<');

    const fmView = read('src/views/PersonalFmView.vue');
    expect(fmView).toContain('player.activeFmMode === selectedMode.value');
    expect(fmView).toContain('player.activeFmPoolId === selectedPoolId.value');
    expect(fmView).toContain('player.setPersonalFmPreferences');
    expect(fmView).toContain('data-fm-refresh-btn');
    expect(fmView).toContain('換一批');
    expect(fmView).toContain('切換並播放');
  });

  it('Pillar 3: Global Liquid Glass 4-tier optical presets produce Chromium 80+ safe CSS tokens', () => {
    expect(DEFAULT_LIQUID_GLASS_INTENSITY).toBe(100);
    expect(DEFAULT_LIQUID_GLASS_PRESET).toBe('crystal');
    expect(sanitizeLiquidGlassIntensity(undefined)).toBe(100);
    expect(sanitizeLiquidGlassIntensity(null)).toBe(100);
    expect(sanitizeLiquidGlassIntensity('')).toBe(100);
    expect(sanitizeLiquidGlassIntensity(Number.NaN)).toBe(100);
    expect(sanitizeLiquidGlassIntensity(-25)).toBe(0);
    expect(sanitizeLiquidGlassIntensity(150)).toBe(100);
    expect(sanitizeLiquidGlassIntensity('55')).toBe(55);

    expect(sanitizeLiquidGlassPreset(0)).toBe('off');
    expect(sanitizeLiquidGlassPreset(30)).toBe('frosted');
    expect(sanitizeLiquidGlassPreset(65)).toBe('liquid');
    expect(sanitizeLiquidGlassPreset(100)).toBe('crystal');

    const lightOff = computeLiquidGlassVars('off', false);
    const lightFrosted = computeLiquidGlassVars('frosted', false);
    const lightLiquid = computeLiquidGlassVars('liquid', false);
    const lightCrystal = computeLiquidGlassVars('crystal', false);
    const darkOff = computeLiquidGlassVars('off', true);
    const darkCrystal = computeLiquidGlassVars('crystal', true);

    expect(lightOff['--lg-blur']).toBe('0px');
    expect(lightOff['--lg-sat']).toBe('100%');
    expect(lightOff['--lg-specular']).toBe('none');
    expect(lightOff['--lg-veil-opacity']).toBe('1');
    expect(lightFrosted['--lg-blur']).toBe('32px');
    expect(lightLiquid['--lg-blur']).toBe('26px');
    expect(lightCrystal['--lg-blur']).toBe('30px');
    expect(lightCrystal['--lg-sat']).toBe('195%');
    expect(Number(lightCrystal['--lg-veil-opacity'])).toBeGreaterThanOrEqual(0.75);
    expect(darkOff['--lg-blur']).toBe('0px');
    expect(darkCrystal['--lg-blur']).toBe('30px');
    expect(lightCrystal['--lg-capsule-bg']).not.toBe(darkCrystal['--lg-capsule-bg']);

    // Zero forbidden Chromium <111 CSS functions across all generated values
    for (const map of [lightOff, lightFrosted, lightLiquid, lightCrystal, darkOff, darkCrystal]) {
      for (const [k, v] of Object.entries(map)) {
        expect(v, `${k} must avoid color-mix`).not.toContain('color-mix(');
        expect(v, `${k} must avoid oklch`).not.toContain('oklch(');
        expect(v, `${k} must avoid oklab`).not.toContain('oklab(');
      }
    }

    const css = read('src/styles/apple-music.css');
    expect(css).toContain('blur(var(--lg-blur');
    expect(css).toContain('saturate(var(--lg-sat');
    expect(css).toContain('var(--lg-fluid-btn-bg)');
    expect(css).not.toContain('color-mix(');
    expect(css).not.toContain('oklch(');

    const settingsPanel = read('src/components/SettingsTabPanel.vue');
    expect(settingsPanel).toContain('data-liquid-glass-card');
    expect(settingsPanel).toContain('data-liquid-glass-control');
    expect(settingsPanel).not.toContain('data-liquid-glass-slider');

    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('background: var(--lg-fluid-btn-bg)');
  });

  it('Pillar 4: Cover & Lyrics keep-screen-on policy & orthogonal Android FLAG_KEEP_SCREEN_ON wiring', () => {
    expect(sanitizeKeepScreenOnMode(undefined)).toBe('off');
    expect(sanitizeKeepScreenOnMode('invalid')).toBe('off');
    expect(sanitizeKeepScreenOnMode('lyrics')).toBe('lyrics');
    expect(sanitizeKeepScreenOnMode('both')).toBe('both');

    const base = {
      nowPlayingOpen: true,
      isPlaying: true,
      nowPlayingMode: 'cover' as const,
      isLandscape: false,
      isTabletLandscapeSplit: false,
      tabletRightTab: 'lyrics' as const,
    };

    // Off -> always false
    expect(shouldKeepNowPlayingScreenOn({ ...base, mode: 'off' })).toBe(false);
    // Paused or closed -> always false
    expect(shouldKeepNowPlayingScreenOn({ ...base, mode: 'both', isPlaying: false })).toBe(false);
    expect(shouldKeepNowPlayingScreenOn({ ...base, mode: 'both', nowPlayingOpen: false })).toBe(false);
    // Lyrics only
    expect(shouldKeepNowPlayingScreenOn({ ...base, mode: 'lyrics', nowPlayingMode: 'cover' })).toBe(false);
    expect(shouldKeepNowPlayingScreenOn({ ...base, mode: 'lyrics', nowPlayingMode: 'lyrics' })).toBe(true);
    expect(shouldKeepNowPlayingScreenOn({ ...base, mode: 'lyrics', isLandscape: true })).toBe(true);
    expect(
      shouldKeepNowPlayingScreenOn({ ...base, mode: 'lyrics', isTabletLandscapeSplit: true, tabletRightTab: 'queue' }),
    ).toBe(false);
    expect(
      shouldKeepNowPlayingScreenOn({ ...base, mode: 'lyrics', isTabletLandscapeSplit: true, tabletRightTab: 'lyrics' }),
    ).toBe(true);
    // Both (cover + lyrics)
    expect(shouldKeepNowPlayingScreenOn({ ...base, mode: 'both', nowPlayingMode: 'cover' })).toBe(true);
    expect(shouldKeepNowPlayingScreenOn({ ...base, mode: 'both', nowPlayingMode: 'lyrics' })).toBe(true);
    expect(shouldKeepNowPlayingScreenOn({ ...base, mode: 'both', nowPlayingMode: 'queue' })).toBe(false);

    // Native Android orthogonal keep-screen-on state
    const sysPlugin = read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt');
    expect(sysPlugin).toContain('fun setKeepScreenOn(');
    expect(sysPlugin).toContain('isLandscapeStageActive');
    expect(sysPlugin).toContain('userKeepScreenOnActive');
    expect(sysPlugin).toContain('syncWindowKeepScreenOn(');

    // Dual UI entry points + NowPlaying lifecycle cleanup
    const settingsPanel = read('src/components/SettingsTabPanel.vue');
    expect(settingsPanel).toContain('data-keep-screen-on-setting');
    const actionSheet = read('src/components/SongActionSheet.vue');
    expect(actionSheet).toContain('data-song-action-keep-screen');
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('shouldKeepNowPlayingScreenOn(');
    expect(np).toContain('echoSystem.setKeepScreenOn(false)');
  });

  it('compiles all modified Vue SFCs cleanly with zero Chromium 80+ CSS or v-html regressions', () => {
    const sfcs = [
      'src/views/PersonalFmView.vue',
      'src/components/NowPlayingSheet.vue',
      'src/components/SongActionSheet.vue',
      'src/components/SettingsTabPanel.vue',
    ];
    for (const rel of sfcs) {
      const src = read(rel);
      expect(src, `${rel} must never use v-html`).not.toContain('v-html');
      expect(src, `${rel} must never use :global(.dark)`).not.toContain(':global(.dark)');
      expect(src, `${rel} must never use color-mix(`).not.toContain('color-mix(');
      expect(src, `${rel} must never use oklch(`).not.toContain('oklch(');
      expect(src, `${rel} must never use oklab(`).not.toContain('oklab(');

      const parsed = parseSfc(src, { filename: rel });
      expect(parsed.errors, `${rel} SFC parse errors`).toEqual([]);
      if (parsed.descriptor.template) {
        const compiled = compileTemplate({
          source: parsed.descriptor.template.content,
          filename: rel,
          id: `v274b3-${path.basename(rel)}`,
        });
        expect(compiled.errors, `${rel} template compile errors`).toEqual([]);
      }
    }
  });
});
