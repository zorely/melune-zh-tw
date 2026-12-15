import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, compileTemplate } from 'vue/compiler-sfc';
import { FALLBACK_APP_VERSION } from '@/services/update/updateService';
import { extractVersionChangelog } from '@/utils/changelogParser';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.resolve(ROOT, rel), 'utf8');

function walkFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

describe('MELUNE v2.7.2-beta.6 Permanent Anti-Flicker CI Guard, 78vh Sheet Parity & Apple Music UI Polish', () => {
  it('enforces repo-wide Android WebView anti-flicker guardrails across ALL Vue SFCs and global CSS', () => {
    const vueFiles = walkFiles(path.resolve(ROOT, 'src'), ['.vue']);
    expect(vueFiles.length).toBeGreaterThan(25);

    for (const absPath of vueFiles) {
      const rel = path.relative(ROOT, absPath).replace(/\\/g, '/');
      const src = fs.readFileSync(absPath, 'utf8');

      // Guard 1: ZERO legacy pt-seg-thumb + translate3d GPU layer promotion flicker anywhere in src/
      const hasLegacyThumbTransform =
        src.includes('pt-seg-thumb') && /pt-seg-thumb[\s\S]{0,240}translate3d\(/m.test(src);
      expect(hasLegacyThumbTransform, `${rel} must not use pt-seg-thumb with translate3d()`).toBe(false);

      // Guard 2: Every lg-modal and lg-dialog <Transition> must declare `appear` so async lazy mounts never snap
      const missingAppear = src.match(/<Transition\s+name="(lg-modal|lg-dialog)"\s*>/g);
      expect(missingAppear, `${rel} has lg-modal/lg-dialog <Transition> without appear`).toBeNull();
    }

    // Guard 3: Global CSS must never attach transient will-change inside -enter-active / -leave-active
    // and must never apply scale3d() on lg-dialog cards (prevents Android WebView scrollable-text re-raster flash)
    const css = read('src/styles/apple-music.css');
    const transitionSectionStart = css.indexOf('.am-sheet-enter-active');
    const transitionSectionEnd = css.indexOf('/* Unified Global iOS 26 Pill Switch');
    expect(transitionSectionStart).toBeGreaterThan(0);
    expect(transitionSectionEnd).toBeGreaterThan(transitionSectionStart);
    const transitionBlock = css.slice(transitionSectionStart, transitionSectionEnd);
    expect(transitionBlock).not.toContain('will-change:');

    const lgDialogBlock = css.slice(
      css.indexOf('.lg-dialog-enter-active'),
      css.indexOf('/* Generic fade */'),
    );
    expect(lgDialogBlock).not.toContain('scale3d(');
    expect(lgDialogBlock).not.toContain('translate3d(');
    expect(lgDialogBlock).not.toContain('transform:');
    expect(lgDialogBlock).toContain('opacity 220ms');
    expect(lgDialogBlock).toContain('opacity 170ms');

    const lgModalBlock = css.slice(
      css.indexOf('.lg-modal-enter-active'),
      css.indexOf('/* Centered Dialog Modal Transition'),
    );
    expect(lgModalBlock).toContain('opacity 360ms');
    expect(lgModalBlock).toContain('transform 360ms');
    expect(lgModalBlock).toContain('opacity 260ms');
    expect(lgModalBlock).toContain('transform 260ms');
  });

  it('keeps FluidCoverBackground GPU layers intact while paused, pre-warms NowPlaying sheets, and syncs native WebView surface color', () => {
    const fluid = read('src/components/FluidCoverBackground.vue');
    expect(fluid).toContain('staticMode');
    expect(fluid).toContain('data-fluid-static');
    // .fluid-bg.paused .orb must ONLY pause animation — NEVER drop will-change: auto (destroys 120vmin GPU textures)
    const pausedMatch = fluid.match(/\.fluid-bg\.paused\s+\.orb\s*\{[^}]*\}/);
    expect(pausedMatch).not.toBeNull();
    expect(pausedMatch![0]).toContain('animation-play-state: paused');
    expect(pausedMatch![0]).not.toContain('will-change: auto');

    const appVue = read('src/App.vue');
    expect(appVue).toContain('nowPlayingPrewarmTimer');
    expect(appVue).toContain('mountedOverlays.audioEffect = true');
    expect(appVue).toContain('mountedOverlays.songComments = true');
    expect(appVue).toContain('mountedOverlays.songAction = true');

    const sysKt = read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt');
    expect(sysKt).toContain('val surfaceColor = if (darkIcons) Color.WHITE else Color.parseColor("#0D0D10")');
    expect(sysKt).toContain('window.setBackgroundDrawable(ColorDrawable(surfaceColor))');
    expect(sysKt).toContain('bridge?.webView?.setBackgroundColor(surfaceColor)');
  });

  it('unifies all NowPlaying drawer sheets to the 78vh Apple Music baseline & upgrades SongCommentsSheet + ComplianceDisclaimerModal', () => {
    const commentsVue = read('src/components/SongCommentsSheet.vue');
    expect(commentsVue).toContain('h-[78vh] max-h-[78vh]');
    expect(commentsVue).toContain('data-comments-main-tabs');
    expect(commentsVue).toContain('data-comments-submode-bar');
    expect(commentsVue).toContain('network.lastRecoveredAt');
    expect(commentsVue).not.toContain('pt-seg-thumb');

    const audioVue = read('src/components/AudioEffectSheet.vue');
    expect(audioVue).toContain('h-[78vh] max-h-[78vh]');

    const addPlVue = read('src/components/AddToPlaylistSheet.vue');
    expect(addPlVue).toContain('h-[78vh] max-h-[78vh]');

    const unblockVue = read('src/components/UnblockSourceSheet.vue');
    expect(unblockVue).toContain('h-[78vh] max-h-[78vh]');

    const actionVue = read('src/components/SongActionSheet.vue');
    expect(actionVue).toContain('max-h-[78vh]');
    expect(actionVue).toContain('data-song-action-download');
    expect(actionVue).toContain('data-action-lyric-offset');
    expect(actionVue).toContain('sas-row-icon');

    const complianceVue = read('src/components/ComplianceDisclaimerModal.vue');
    expect(complianceVue).toContain('<Transition name="lg-dialog" appear>');
    expect(complianceVue).toContain('data-compliance-review-actions');
    expect(complianceVue).toContain('closeReview');
    expect(complianceVue).toContain('declineAndExit');
  });

  it('removes lyric offset clutter from NowPlayingSheet top bar while preserving real-time offset application', () => {
    const npVue = read('src/components/NowPlayingSheet.vue');
    expect(npVue).not.toContain('showLyricOffsetBar');
    expect(npVue).not.toContain("t('np.lyricOffset')");
    expect(npVue).not.toContain('.np-offset-bar');
    expect(npVue).toContain('currentLyricOffsetMs');
  });

  it('compiles all modified v2.7.2-beta.6 SFCs cleanly with zero Chromium 80+ forbidden CSS & verifies upgraded editorial views', () => {
    const sfcs = [
      'src/App.vue',
      'src/components/FluidCoverBackground.vue',
      'src/components/ComplianceDisclaimerModal.vue',
      'src/components/AudioEffectSheet.vue',
      'src/components/SongCommentsSheet.vue',
      'src/components/SongActionSheet.vue',
      'src/components/AddToPlaylistSheet.vue',
      'src/components/UnblockSourceSheet.vue',
      'src/components/LyricPosterModal.vue',
      'src/views/DailyRecommendView.vue',
      'src/views/NewSongsView.vue',
      'src/views/RecentPlaysView.vue',
      'src/views/RankingsView.vue',
      'src/views/SearchView.vue',
      'src/views/LibraryView.vue',
      'src/views/ArtistDetailView.vue',
    ];

    for (const rel of sfcs) {
      const code = read(rel);
      const parsed = parse(code, { filename: rel });
      expect(parsed.errors, `${rel} SFC parse errors`).toEqual([]);
      if (parsed.descriptor.template) {
        const tpl = compileTemplate({
          source: parsed.descriptor.template.content,
          filename: rel,
          id: rel,
        });
        expect(tpl.errors, `${rel} template compile errors`).toEqual([]);
      }
      expect(code, `${rel} must not use :global(.dark)`).not.toContain(':global(.dark)');
      expect(code, `${rel} must not use color-mix(`).not.toContain('color-mix(');
      expect(code, `${rel} must not use oklch(`).not.toContain('oklch(');
      expect(code, `${rel} must not use v-html`).not.toContain('v-html');
      expect(code, `${rel} must not use raw aspect-ratio CSS`).not.toContain('aspect-ratio:');
    }

    const daily = read('src/views/DailyRecommendView.vue');
    expect(daily).toContain('data-daily-hero');
    expect(daily).toContain('useCollapsingTitle');
    expect(daily).toContain('rounded-[14px]');
    expect(daily).toContain('network.lastRecoveredAt');

    const newSongs = read('src/views/NewSongsView.vue');
    expect(newSongs).toContain('data-newsongs-hero');
    expect(newSongs).toContain('network.lastRecoveredAt');

    const recent = read('src/views/RecentPlaysView.vue');
    expect(recent).toContain('data-recent-hero');

    const rankings = read('src/views/RankingsView.vue');
    expect(rankings).toContain('data-rankings-featured');
    expect(rankings).toContain('network.lastRecoveredAt');

    const search = read('src/views/SearchView.vue');
    expect(search).toContain('data-search-result-tabs');
    expect(search).toContain('data-search-hot-board');
    expect(search).toContain('data-audio-match-btn');
    expect(search).not.toContain('backdrop-blur-md');
    expect(search).not.toContain('pt-seg-thumb');

    const library = read('src/views/LibraryView.vue');
    expect(library).toContain('data-library-quick-cards');
    expect(library).not.toContain('backdrop-blur-md');
  });

  it('aligns version metadata & CHANGELOG notes cleanly', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.version).toBe('2.8.3');
    expect(FALLBACK_APP_VERSION).toBe('2.8.3');

    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 84');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.2.1"');

    const stableNotes = extractVersionChangelog(read('CHANGELOG.md'), '2.7.2');
    expect(stableNotes).toContain('78vh');
    expect(stableNotes).toContain('词轴');
    expect(stableNotes).toContain('AudioEffectSheet.vue');

    const beta6Notes = extractVersionChangelog(read('CHANGELOG.md'), '2.7.2-beta.6');
    expect(beta6Notes).toContain('EchoSystemPlugin.kt');
  });
});
