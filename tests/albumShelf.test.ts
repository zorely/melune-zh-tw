import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { enUS, zhCN, zhTW } from '@/i18n/messages';

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');

describe('album shelf (唱片架) display mode', () => {
  it('has Taiwan Traditional labels in all locales', () => {
    expect(zhTW['album.displayShelf']).toBe('唱片架');
    expect(zhCN['album.displayShelf']).toBe('唱片架');
    expect(enUS['album.displayShelf']).toBe('Shelf');
    expect(zhTW['album.shelfLabel']).toContain('唱片架');
  });

  it('component is a virtualized horizontal CSS-3D shelf with spine text', () => {
    const src = read('src/components/AlbumShelfView.vue');
    expect(src).toContain('perspective: 1100px');
    expect(src).toContain('preserve-3d');
    expect(src).toContain('rotateY');
    expect(src).toContain('writing-mode: vertical-rl');
    expect(src).toContain('convertToTraditional');
    expect(src).toContain('sampleSpineColor');
    expect(src).toContain('loading="lazy"');
    expect(src).toContain('const WINDOW = 8');
    expect(src).toContain('overflow-x: auto');
    expect(src).toContain('scroll-snap-type: x proximity');
    expect(src).toContain('album-shelf-reflection');
    expect(src).toContain('album-shelf-shadow');
    // Portrait / landscape / wide-desktop heights.
    expect(src).toContain('@media (orientation: portrait)');
    expect(src).toContain('@media (min-width: 1200px)');
    expect(src).toContain('clamp(');
  });

  it('interaction: centre tap selects, side tap centres, wheel/keyboard/focus work', () => {
    const src = read('src/components/AlbumShelfView.vue');
    // Side items glide to centre instead of navigating.
    expect(src).toContain('Math.abs(index - centerIndex.value) > 0.5');
    expect(src).toContain("emit('select', item)");
    expect(src).toContain('scrollToIndex(index)');
    // Vertical wheel -> horizontal scroll, released at the ends.
    expect(src).toContain("addEventListener('wheel', onWheel, { passive: false })");
    expect(src).toContain('el.scrollLeft += delta');
    // Keyboard + D-pad: arrows/Home/End, focusable region and buttons.
    expect(src).toContain("'ArrowRight'");
    expect(src).toContain("'ArrowLeft'");
    expect(src).toContain("'Home'");
    expect(src).toContain("'End'");
    expect(src).toContain('tabindex="0"');
    expect(src).toContain('type="button"');
    expect(src).toContain(':aria-label="spineText(item)"');
    expect(src).toContain('@focus="onItemFocus(index)"');
    expect(src).toContain(':focus-visible');
    // Reduced-motion / low-end degradation.
    expect(src).toContain('reducedEffects');
    expect(src).toContain("(prefers-reduced-motion: reduce)");
  });

  it('settings accept shelf on load, save and backup import; default stays grid', () => {
    const settings = read('src/stores/settings.ts');
    expect(settings).toContain("albumDisplayMode: 'grid' | 'stack' | 'shelf'");
    expect(settings).toContain("albumDisplayMode: 'grid'");
    expect(settings).toContain("saved.albumDisplayMode === 'shelf'");
    expect(settings).toContain(
      "saved.albumDisplayMode === 'stack' || saved.albumDisplayMode === 'shelf' || saved.albumDisplayMode === 'grid'",
    );
    expect(settings).toContain('albumDisplayMode: albumDisplayMode.value');
  });

  it('toggle offers grid / stack / shelf as a capsule', () => {
    const toggle = read('src/components/AlbumDisplayToggle.vue');
    expect(toggle).toContain("settings.albumDisplayMode = 'shelf'");
    expect(toggle).toContain("t('album.displayShelf')");
    expect(toggle).toContain('border-radius: 999px');
  });

  it('is wired into album lists and playlist lists with the shared preference', () => {
    for (const f of [
      'src/views/SearchView.vue',
      'src/views/ArtistDetailView.vue',
      'src/desktop/views/DesktopLocalMusicView.vue',
      'src/views/LibraryView.vue',
      'src/components/PluginPanelRenderer.vue',
    ]) {
      const src = read(f);
      expect(src, f).toContain('AlbumShelfView');
      expect(src, f).toContain('AlbumDisplayToggle');
      expect(src, f).toContain("settings.albumDisplayMode === 'shelf'");
    }
    // Search playlist tab and Library playlist sections both use the shelf.
    const search = read('src/views/SearchView.vue');
    expect(search).toContain('playlistShelfItems');
    expect(search).toContain('openPlaylistShelfItem');
    const library = read('src/views/LibraryView.vue');
    expect(library).toContain('playlistShelfItems(createdPlaylists)');
    expect(library).toContain('playlistShelfItems(collectedPlaylists)');
  });

  it('second Miyin release bumps Android version for overwrite install', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('applicationId "tw.zorely.miyin"');
    expect(gradle).toContain('versionCode 95');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.1"');
  });
});

describe('cover-dominant detail pages', () => {
  it('detail pages theme from the cover dominant colour with readable ink', () => {
    const theme = read('src/composables/useCoverTheme.ts');
    expect(theme).toContain('extractPaletteFromCoverUrl');
    expect(theme).toContain('resolveAccentForeground');
    expect(theme).toContain("'--detail-bg'");
    expect(theme).toContain("'--text-primary'");
    const palette = read('src/services/playback/coverPalette.ts');
    expect(palette).toContain('dominant');
    for (const f of [
      'src/views/AlbumDetailView.vue',
      'src/views/PlaylistDetailView.vue',
      'src/desktop/views/DesktopAlbumView.vue',
      'src/desktop/views/DesktopPlaylistView.vue',
    ]) {
      const src = read(f);
      expect(src, f).toContain('useCoverTheme');
      expect(src, f).toContain('detail-themed');
      expect(src, f).toContain(':style="themeStyle"');
    }
  });

  it('album detail: capsule play/shuffle, genre-year meta, disc grouping, duration', () => {
    const src = read('src/views/AlbumDetailView.vue');
    expect(src).toContain("t('common.play')");
    expect(src).toContain("t('common.shuffle')");
    expect(src).toContain('album-pill-btn'); // v2.8.2 定版藥丸列
    expect(src).toContain('AlbumMetaLine');
    expect(src).toContain('discGroups');
    expect(src).toContain("t('album.discNumber'");
    expect(src).toContain('show-duration');
    expect(src).toContain('detail-cover-enter');
    expect(zhTW['album.discNumber']).toBe('第 {count} 碟');
    expect(zhCN['album.discNumber']).toBe('第 {count} 碟');
    expect(enUS['album.discNumber']).toBe('Disc {count}');
    // Traditional display conversion keeps English titles untouched.
    expect(src).toContain('convertToTraditional');
  });

  it('playlist detail keeps collect/manage/batch and gains creator + duration rows', () => {
    const src = read('src/views/PlaylistDetailView.vue');
    expect(src).toContain('toggleCollectPlaylist');
    expect(src).toContain('manageSheetOpen');
    expect(src).toContain('batchMode');
    expect(src).toContain('displayCreator');
    expect(src).toContain('show-duration');
    expect(src).toContain('detail-cover-enter');
  });

  it('entry transition degrades to fade under reduced motion', () => {
    const css = read('src/styles/apple-music.css');
    expect(css).toContain('.detail-cover-enter');
    expect(css).toContain('@keyframes detail-cover-in');
    expect(css).toContain('prefers-reduced-motion: reduce');
  });
});

describe('built-in language options', () => {
  it('defaults to Taiwan Traditional with system/zh-TW/zh-CN/en choices', () => {
    const settings = read('src/stores/settings.ts');
    expect(settings).toContain("locale: 'zh-TW'");
    // Self-names in every locale.
    for (const pack of [zhTW, zhCN, enUS]) {
      expect(pack['settings.lang.zhTW']).toBe('繁體中文（台灣）');
      expect(pack['settings.lang.zhCN']).toBe('简体中文');
      expect(pack['settings.lang.en']).toBe('English');
    }
    expect(zhTW['settings.lang.system']).toBe('跟隨系統');
    expect(zhCN['settings.lang.system']).toBe('跟随系统');
  });

  it('mobile and desktop settings both expose the language picker', () => {
    const mobile = read('src/components/SettingsTabPanel.vue');
    expect(mobile).toContain('data-language-fold');
    expect(mobile).toContain('langOptions');
    expect(mobile).toContain('settings.locale = opt.id');
    const desktop = read('src/desktop/views/DesktopSettingsView.vue');
    expect(desktop).toContain('localeOptions');
    expect(desktop).toContain('settings.locale = val as AppLocale');
  });

  it('new shelf/detail strings go through i18n in all three locales', () => {
    for (const key of ['album.displayShelf', 'album.shelfLabel', 'album.discNumber'] as const) {
      expect(zhTW[key]).toBeTruthy();
      expect(zhCN[key]).toBeTruthy();
      expect(enUS[key]).toBeTruthy();
    }
    const shelf = read('src/components/AlbumShelfView.vue');
    expect(shelf).toContain("t('album.shelfLabel')");
  });
});
