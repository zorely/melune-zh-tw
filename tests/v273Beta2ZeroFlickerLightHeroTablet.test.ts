import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parse, compileTemplate } from 'vue/compiler-sfc';
import { useDraggableSheet } from '@/composables/useDraggableSheet';
import { evaluateViewportLayout } from '@/composables/useResponsiveViewport';
import {
  pluginVisualSurfaceStyle,
  resolvePluginVisual,
} from '@/services/plugins/pluginUiMeta';
import { FALLBACK_APP_VERSION } from '@/services/update/updateService';
import { extractVersionChangelog } from '@/utils/changelogParser';
import {
  stripGradientColorInterpolation,
  transformCssForLegacyWebView,
} from '../scripts/legacyWebViewCssPlugin';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.resolve(ROOT, rel), 'utf8');

describe('MELUNE v2.7.3-beta.2 Zero-Flicker Iron Law, Legacy WebView Plugin Icons, Light Hero & Tablet Adaptation', () => {
  it('enforces permanent zero-flicker sheet iron law: zero multi-detent height dragging & zero pre-dismiss snap-back', () => {
    const componentsDir = path.resolve(ROOT, 'src/components');
    const vueFiles = fs.readdirSync(componentsDir).filter((f) => f.endsWith('.vue'));

    for (const file of vueFiles) {
      const src = read(`src/components/${file}`);
      if (!src.includes('useDraggableSheet(')) continue;
      // Permanent CI guardrail: NO bottom sheet may reintroduce 120Hz height-resizing detents
      expect(src, `${file} must NOT pass detents to useDraggableSheet`).not.toMatch(
        /useDraggableSheet\s*\(\s*\{[\s\S]{0,200}detents\s*:/,
      );
    }

    // Verify dismiss keeps dragged marginBottom frozen (NEVER resets to '' before onDismiss() -> zero 1-frame snap-back flash!)
    const dismissed = vi.fn();
    const sheet = useDraggableSheet({ onDismiss: dismissed });
    const fakePanel = {
      isConnected: true,
      style: {
        transition: '',
        marginBottom: '',
        height: '',
      },
    } as unknown as HTMLElement;

    // Directly simulate attaching the panel via closest() fallback on touchstart
    const mkTouchEvent = (clientY: number) =>
      ({
        cancelable: true,
        preventDefault: vi.fn(),
        currentTarget: { closest: () => fakePanel },
        touches: [{ clientY }],
      }) as unknown as TouchEvent;

    // 1. Pulling UP must NEVER mutate height or lift marginBottom > 0
    sheet.onHandleTouchStart(mkTouchEvent(500));
    sheet.onHandleTouchMove(mkTouchEvent(360));
    expect(fakePanel.style.height).toBe('');
    expect(fakePanel.style.marginBottom).toBe('');
    sheet.onHandleTouchEnd();
    expect(dismissed).not.toHaveBeenCalled();

    // 2. Pulling DOWN past dismiss threshold (> 96px) freezes negative marginBottom before onDismiss()
    sheet.onHandleTouchStart(mkTouchEvent(200));
    sheet.onHandleTouchMove(mkTouchEvent(420));
    sheet.onHandleTouchEnd();
    expect(dismissed).toHaveBeenCalledTimes(1);
    expect(fakePanel.style.marginBottom).toBe('-220px');
    expect(fakePanel.style.transition).toBe('none');

    // Static check: endDrag() executable code never invokes clearInlineDragStyles()
    const dragSrc = read('src/composables/useDraggableSheet.ts');
    const endDragIdx = dragSrc.indexOf('function endDrag()');
    const endDragRaw = dragSrc.slice(endDragIdx, dragSrc.indexOf('function onHandleTouchStart', endDragIdx));
    const endDragCode = endDragRaw.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(endDragCode).not.toMatch(/\bclearInlineDragStyles\s*\(/);
  });

  it('strips Tailwind v4 gradient `in oklab` interpolation and provides Chromium 80+ inline gradients for all plugin icons', () => {
    const sampleTw4Css =
      '.bg-gradient-to-br{--tw-gradient-position:to bottom right in oklab;background-image:linear-gradient(var(--tw-gradient-stops))}' +
      '.bg-gradient-to-r{--tw-gradient-position:to right in oklch longer hue;background-image:linear-gradient(var(--tw-gradient-stops))}' +
      '.custom{background-image:linear-gradient(135deg in oklab, #6366f1, #ec4899);}';

    const stripped = stripGradientColorInterpolation(sampleTw4Css);
    expect(stripped).toContain('--tw-gradient-position:to bottom right;');
    expect(stripped).toContain('--tw-gradient-position:to right;');
    expect(stripped).toContain('linear-gradient(135deg, #6366f1, #ec4899)');
    expect(stripped).not.toContain('in oklab');
    expect(stripped).not.toContain('in oklch');

    const fullPipeline = transformCssForLegacyWebView(sampleTw4Css);
    expect(fullPipeline).not.toContain('in oklab');
    expect(fullPipeline).not.toContain('in oklch');

    // Every plugin icon identity emits a valid Chromium 80+ linear-gradient + solid hex fallback
    const iconKeys = [
      'layout-grid',
      'calendar-check',
      'users-group',
      'microphone',
      'download',
      'playlist-add',
      'moon',
      'wand',
      'wave-sine',
      'music',
      'sparkles',
      'tool',
      '',
    ];
    for (const iconKey of iconKeys) {
      const visual = resolvePluginVisual({ icon: iconKey, category: 'utility' });
      expect(visual.fallbackBg).toMatch(/^#[0-9a-f]{6}$/i);
      expect(visual.gradientStyle).toMatch(/^linear-gradient\(135deg,\s*#[0-9a-f]{6}\s+0%,\s*#[0-9a-f]{6}\s+100%\)$/i);
      const styleObj = pluginVisualSurfaceStyle(visual);
      expect(styleObj.backgroundColor).toBe(visual.fallbackBg);
      expect(styleObj.backgroundImage).toBe(visual.gradientStyle);
    }

    // All 6 plugin icon host SFCs bind pluginVisualSurfaceStyle
    for (const rel of [
      'src/components/PluginHubTab.vue',
      'src/components/PluginDetailSheet.vue',
      'src/components/PluginInstallModal.vue',
      'src/components/AccountVipSheet.vue',
      'src/views/HomeView.vue',
      'src/views/LibraryView.vue',
    ]) {
      expect(read(rel), `${rel} must use pluginVisualSurfaceStyle`).toContain('pluginVisualSurfaceStyle');
    }
  });

  it('replaces all 5 Light Mode dark hero slabs with adaptive Light/Dark CSS variable surfaces', () => {
    const css = read('src/styles/apple-music.css');
    const darkIdx = css.indexOf('.dark {');
    const lightRoot = css.slice(0, darkIdx);
    const darkBlock = css.slice(darkIdx, css.indexOf('}', darkIdx) + 1);

    const requiredHeroTokens = [
      '--ml-hero-blue-bg:',
      '--ml-hero-slate-bg:',
      '--ml-hero-rose-bg:',
      '--ml-hero-indigo-bg:',
      '--ml-hero-emerald-bg:',
      '--ml-hero-border:',
      '--ml-hero-shadow:',
      '--ml-hero-scrim:',
      '--ml-hero-title:',
      '--ml-hero-sub:',
      '--ml-hero-btn-primary-bg:',
      '--ml-hero-btn-sec-bg:',
    ];
    for (const token of requiredHeroTokens) {
      expect(lightRoot, `Light :root missing ${token}`).toContain(token);
      expect(darkBlock, `.dark missing ${token}`).toContain(token);
    }

    // Verify all 5 upgraded pages use --ml-hero-* tokens, compile cleanly, and obey Chromium 80+ CSS guards
    const heroPages = [
      { rel: 'src/components/AccountVipSheet.vue', token: 'var(--ml-hero-blue-bg)' },
      { rel: 'src/views/RecentPlaysView.vue', token: 'var(--ml-hero-slate-bg)' },
      { rel: 'src/views/PersonalFmView.vue', token: 'var(--ml-hero-rose-bg)' },
      { rel: 'src/views/DailyRecommendView.vue', token: 'var(--ml-hero-blue-bg)' },
      { rel: 'src/views/NewSongsView.vue', token: 'var(--ml-hero-rose-bg)' },
    ];
    for (const { rel, token } of heroPages) {
      const code = read(rel);
      expect(code, `${rel} must consume ${token}`).toContain(token);
      const parsed = parse(code, { filename: rel });
      expect(parsed.errors, `${rel} SFC parse errors`).toEqual([]);
      if (parsed.descriptor.template) {
        const tpl = compileTemplate({
          source: parsed.descriptor.template.content,
          filename: rel,
          id: `v273b2-${rel.replace(/[^a-z0-9]/gi, '_')}`,
        });
        expect(tpl.errors, `${rel} template compile errors`).toEqual([]);
      }
      expect(code).not.toContain(':global(.dark)');
      expect(code).not.toContain('color-mix(');
      expect(code).not.toContain('oklch(');
      expect(code).not.toContain('v-html');
      expect(code).not.toContain('aspect-ratio:');
    }
  });

  it('unlocks Android tablet orientation and provides complete iPadOS-style tablet UI adaptation', () => {
    // Viewport classification across phone portrait, tablet portrait, tablet landscape & phone landscape
    expect(evaluateViewportLayout(390, 844)).toEqual({
      width: 390,
      height: 844,
      isTablet: false,
      isLandscape: false,
      isTabletLandscapeSplit: false,
    });
    expect(evaluateViewportLayout(800, 1200)).toEqual({
      width: 800,
      height: 1200,
      isTablet: true,
      isLandscape: false,
      isTabletLandscapeSplit: false,
    });
    expect(evaluateViewportLayout(1180, 820)).toEqual({
      width: 1180,
      height: 820,
      isTablet: true,
      isLandscape: true,
      isTabletLandscapeSplit: true,
    });
    // Compact phone held sideways (height 390 < 440) should not trigger tablet split
    expect(evaluateViewportLayout(844, 390).isTabletLandscapeSplit).toBe(false);

    // Android Manifest unlocked from forced portrait lock + resizeableActivity enabled
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).not.toContain('android:screenOrientation="portrait"');
    expect(manifest).toContain('android:screenOrientation="unspecified"');
    expect(manifest).toContain('android:resizeableActivity="true"');

    // Native policy wired into MainActivity & EchoSystemPlugin
    const mainKt = read('android/app/src/main/java/com/xhd2005/puretone/MainActivity.kt');
    expect(mainKt).toContain('TabletOrientationPolicy.defaultOrientationFor');
    expect(mainKt).toContain('onConfigurationChanged');

    const sysKt = read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt');
    expect(sysKt).toContain('TabletOrientationPolicy.exitLandscapeStageOrientationFor');
    expect(sysKt).toContain('isLandscapeStageActive');

    // Web UI tablet features: centered sheets, tablet sidebar, dual-column NowPlaying split stage
    const css = read('src/styles/apple-music.css');
    expect(css).toContain('.lg-sheet-slide > .lg-sheet-panel');
    expect(css).toContain('max-width: 560px');

    const shell = read('src/layouts/AppShell.vue');
    expect(shell).toContain('data-tablet-sidebar');
    expect(shell).toContain('tabletShortcuts');

    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('data-tablet-split-stage');
    expect(np).toContain('useResponsiveViewport');
    const npParsed = parse(np, { filename: 'src/components/NowPlayingSheet.vue' });
    expect(npParsed.errors).toEqual([]);
    const npTpl = compileTemplate({
      source: npParsed.descriptor.template!.content,
      filename: 'src/components/NowPlayingSheet.vue',
      id: 'v273b2-NowPlayingSheet',
    });
    expect(npTpl.errors).toEqual([]);
  });

  it('aligns v2.7.4-beta.1 version metadata and historical v2.7.3 changelog cleanly', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.version).toBe('2.8.3');
    expect(FALLBACK_APP_VERSION).toBe('2.8.3');

    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 92');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.6.3"');

    const stableNotes = extractVersionChangelog(read('CHANGELOG.md'), '2.7.3');
    expect(stableNotes).toContain('useDraggableSheet.ts');
    expect(stableNotes).toContain('TabletOrientationPolicy.kt');
    expect(stableNotes).toContain('in oklab');
    expect(stableNotes).toContain('melune-local-music@2.5.0');

    const beta2Notes = extractVersionChangelog(read('CHANGELOG.md'), '2.7.3-beta.2');
    expect(beta2Notes).toContain('TabletOrientationPolicy.kt');
  });
});
