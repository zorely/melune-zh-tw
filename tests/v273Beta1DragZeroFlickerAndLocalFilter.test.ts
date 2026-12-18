import fs from 'node:fs';
import path from 'node:path';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, afterEach } from 'vitest';
import { parse, compileTemplate } from 'vue/compiler-sfc';
import {
  computeZeroFlickerSheetFrame,
  useDraggableSheet,
} from '@/composables/useDraggableSheet';
import { computeUtf8Sha256Hex, validatePluginManifest } from '@/services/plugins/registryClient';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { FALLBACK_APP_VERSION } from '@/services/update/updateService';
import { extractVersionChangelog } from '@/utils/changelogParser';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.resolve(ROOT, rel), 'utf8');

describe('MELUNE v2.7.3-beta.1 Zero-Flicker Direct-DOM Drag, Replay Profile & Local Recording Filter', () => {
  afterEach(() => {
    pluginRuntime.unloadPlugin('melune-local-music');
  });

  it('computes zero-transform height & marginBottom frames cleanly without lifting fixed sheets off the bottom', () => {
    // Fixed-height sheet (AudioEffectSheet): upward pull clamped strictly to 0; downward pull uses negative marginBottom
    expect(computeZeroFlickerSheetFrame([], 0, 900, -120)).toEqual({
      heightPx: null,
      marginBottomPx: 0,
    });
    expect(computeZeroFlickerSheetFrame([], 0, 900, 84)).toEqual({
      heightPx: null,
      marginBottomPx: -84,
    });

    // Multi-detent sheet (SongCommentsSheet [0.78, 0.90] starting at 78vh = 780px on 1000px viewport)
    expect(computeZeroFlickerSheetFrame([0.78, 0.90], 0, 1000, 0)).toEqual({
      heightPx: 780,
      marginBottomPx: 0,
    });
    // Drag UP 100px -> smoothly grows height to 880px (zero translate3d!)
    expect(computeZeroFlickerSheetFrame([0.78, 0.90], 0, 1000, -100)).toEqual({
      heightPx: 880,
      marginBottomPx: 0,
    });
    // Drag DOWN 60px below 780px -> keeps height 780px and slides downward via marginBottom: -60px
    expect(computeZeroFlickerSheetFrame([0.78, 0.90], 0, 1000, 60)).toEqual({
      heightPx: 780,
      marginBottomPx: -60,
    });

    // Resting sheetStyle emits ZERO transform, ZERO transition & ZERO dynamic height reflow
    const sheet = useDraggableSheet({
      onDismiss: () => {},
    });
    expect(sheet.sheetStyle.value.transform).toBeUndefined();
    expect(sheet.sheetStyle.value.transition).toBeUndefined();
    expect(sheet.sheetStyle.value.height).toBeUndefined();

    const dragSrc = read('src/composables/useDraggableSheet.ts');
    expect(dragSrc).toContain('requestAnimationFrame');
    expect(dragSrc).toContain('marginBottom');
    expect(dragSrc).not.toContain('const dragDeltaY = ref(');
    expect(dragSrc).not.toContain('style.transform = `translate3d');

    const css = read('src/styles/apple-music.css');
    const scrimBlock = css.slice(css.indexOf('.lg-scrim {'), css.indexOf('.lg-scrim {') + 140);
    expect(scrimBlock).toContain('overflow: hidden;');

    const activePaneIdx = css.indexOf('.pt-pane.is-active {');
    const activePaneBlock = css.slice(activePaneIdx, activePaneIdx + 240);
    expect(activePaneBlock).toContain('transform: none;');
    expect(activePaneBlock).not.toContain('translate3d(0, 0, 0)');
  });

  it('compiles upgraded Replay Profile & ListeningStatsChart SFCs cleanly with zero Chromium 80+ forbidden CSS', () => {
    const sfcs = [
      'src/components/AccountVipSheet.vue',
      'src/components/ListeningStatsChart.vue',
      'src/components/AudioEffectSheet.vue',
      'src/components/SongCommentsSheet.vue',
      'src/components/AddToPlaylistSheet.vue',
      'src/components/SongActionSheet.vue',
      'src/components/UnblockSourceSheet.vue',
    ];
    for (const rel of sfcs) {
      const code = read(rel);
      const parsed = parse(code, { filename: rel });
      expect(parsed.errors, `${rel} SFC parse errors`).toEqual([]);
      if (parsed.descriptor.template) {
        const tpl = compileTemplate({
          source: parsed.descriptor.template.content,
          filename: rel,
          id: `v273b1-${rel.replace(/[^a-z0-9]/gi, '_')}`,
        });
        expect(tpl.errors, `${rel} template compile errors`).toEqual([]);
      }
      expect(code).not.toContain(':global(.dark)');
      expect(code).not.toContain('color-mix(');
      expect(code).not.toContain('oklch(');
      expect(code).not.toContain('v-html');
      expect(code).not.toContain('aspect-ratio:');
    }

    const accountVue = read('src/components/AccountVipSheet.vue');
    expect(accountVue).toContain('data-profile-hero-card');
    expect(accountVue).toContain(':ref="dragSheet.setSheetEl"');

    const statsVue = read('src/components/ListeningStatsChart.vue');
    expect(statsVue).toContain('data-listening-stats-card');
    expect(statsVue).toContain('data-stats-bento-kpis');
    expect(statsVue).toContain('stats-rank-fill');
  });

  it('filters OEM Chinese recordings end-to-end in melune-local-music v2.5.0 (tracks, folders & one-tap exclude)', async () => {
    const pluginDir = path.resolve(ROOT, '../melune-plugins/plugins/melune-local-music');
    if (!fs.existsSync(pluginDir)) return;

    setActivePinia(createPinia());
    const manifestRaw = JSON.parse(fs.readFileSync(path.join(pluginDir, 'melune-plugin.json'), 'utf8'));
    const code = fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8');
    const manifest = validatePluginManifest({ ...manifestRaw, sha256: computeUtf8Sha256Hex(code) });
    expect(manifest.version).toBe('2.5.0');

    pluginRuntime.setHostBridge({
      getAppVersion: () => '2.7.3-beta.1',
      getActiveAccount: () => null,
      listAccounts: () => [],
      getAuthForUser: () => null,
      refreshAccount: async () => {},
      showToast: () => {},
      checkLocalAudioPermission: async () => true,
      requestLocalAudioPermission: async () => true,
      scanLocalAudio: async () => ({
        granted: true,
        total: 5,
        tracks: [
          {
            id: 'trk_music_1',
            mediaStoreId: 1,
            contentUri: 'content://media/external/audio/media/1',
            title: 'Broken Record',
            artist: 'Katy Perry',
            album: 'Teenage Dream',
            duration: 215,
            sizeBytes: 32000000,
            fileName: 'Katy Perry - Broken Record.flac',
            folder: 'Music',
            relativePath: 'Music/Pop',
            mimeType: 'audio/flac',
            format: 'FLAC',
            dateAdded: 1700000001,
          },
          {
            id: 'trk_rec_coloros',
            mediaStoreId: 2,
            contentUri: 'content://media/external/audio/media/2',
            title: '标准录音 001',
            artist: '<unknown>',
            album: '',
            duration: 90,
            sizeBytes: 1200000,
            fileName: '标准录音 001.m4a',
            folder: 'Standard Recordings',
            relativePath: 'Music/Recordings/Standard Recordings',
            mimeType: 'audio/mp4',
            format: 'M4A',
            dateAdded: 1700000002,
          },
          {
            id: 'trk_rec_vivo',
            mediaStoreId: 3,
            contentUri: 'content://media/external/audio/media/3',
            title: '20261203_142010',
            artist: '未知歌手',
            album: '',
            duration: 45,
            sizeBytes: 600000,
            fileName: '20261203_142010.m4a',
            folder: 'Call',
            relativePath: 'Record/Call',
            mimeType: 'audio/mp4',
            format: 'M4A',
            dateAdded: 1700000003,
          },
          {
            id: 'trk_rec_download',
            mediaStoreId: 4,
            contentUri: 'content://media/external/audio/media/4',
            title: '新录音 2',
            artist: '<unknown>',
            album: '',
            duration: 60,
            sizeBytes: 800000,
            fileName: '新录音 2.m4a',
            folder: 'Download',
            relativePath: 'Download',
            mimeType: 'audio/mp4',
            format: 'M4A',
            dateAdded: 1700000004,
          },
          {
            id: 'trk_custom_dir',
            mediaStoreId: 5,
            contentUri: 'content://media/external/audio/media/5',
            title: '晴天',
            artist: '周杰伦',
            album: '叶惠美',
            duration: 269,
            sizeBytes: 38000000,
            fileName: '周杰伦 - 晴天.flac',
            folder: 'JayChou',
            relativePath: 'Music/JayChou',
            mimeType: 'audio/flac',
            format: 'FLAC',
            dateAdded: 1700000005,
          },
        ],
        folders: [
          { name: 'Music', path: 'Music/Pop', count: 1, isRecordingLike: false, isRecommendedMusic: true },
          { name: 'Standard Recordings', path: 'Music/Recordings/Standard Recordings', count: 1, isRecordingLike: true, isRecommendedMusic: false },
          { name: 'Call', path: 'Record/Call', count: 1, isRecordingLike: true, isRecommendedMusic: false },
          { name: 'JayChou', path: 'Music/JayChou', count: 1, isRecordingLike: false, isRecommendedMusic: true },
        ],
      }),
    });

    await pluginRuntime.loadPlugin({
      manifest,
      code,
      sourceUrl: 'https://example.com/local-music.js',
      enabled: true,
      installedAt: Date.now(),
      updatedAt: Date.now(),
      grantedPermissions: manifest.permissions,
    });
    await pluginRuntime.dispatchPluginAction('melune-local-music', 'scanNow');

    const libPanel = await pluginRuntime.renderPluginPanel('melune-local-music');
    const trackListBlock = libPanel?.sections
      .flatMap((s) => s.blocks)
      .find((b) => b.type === 'track-list');
    expect(trackListBlock?.type).toBe('track-list');
    if (trackListBlock && trackListBlock.type === 'track-list') {
      const ids = trackListBlock.items.map((it) => it.id);
      // Legitimate songs (including "Broken Record") preserved; all 3 recordings strictly filtered out!
      expect(ids).toEqual(['trk_music_1', 'trk_custom_dir']);
    }

    // Folder grid must also hide blocked recording directories
    await pluginRuntime.dispatchPluginAction('melune-local-music', 'setCategory', { category: 'folders' });
    const foldersPanel = await pluginRuntime.renderPluginPanel('melune-local-music');
    const folderGrid = foldersPanel?.sections
      .flatMap((s) => s.blocks)
      .find((b) => b.type === 'media-grid');
    expect(folderGrid?.type).toBe('media-grid');
    if (folderGrid && folderGrid.type === 'media-grid') {
      const names = folderGrid.items.map((it) => it.title);
      expect(names).toContain('Music');
      expect(names).toContain('JayChou');
      expect(names).not.toContain('Standard Recordings');
      expect(names).not.toContain('Call');
    }

    // One-tap exclude folder removes tracks from that folder immediately
    await pluginRuntime.dispatchPluginAction('melune-local-music', 'excludeFolderNow', { path: 'Music/JayChou' });
    await pluginRuntime.dispatchPluginAction('melune-local-music', 'setCategory', { category: 'songs' });
    const afterExclude = await pluginRuntime.renderPluginPanel('melune-local-music');
    const afterList = afterExclude?.sections
      .flatMap((s) => s.blocks)
      .find((b) => b.type === 'track-list');
    if (afterList && afterList.type === 'track-list') {
      expect(afterList.items.map((it) => it.id)).toEqual(['trk_music_1']);
    }
  });

  it('verifies native EchoSystemPlugin recording rules and v2.7.3-beta.1 version alignment', () => {
    const sysKt = read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt');
    expect(sysKt).toContain('MediaStore.Audio.Media.IS_MUSIC');
    expect(sysKt).toContain('RECORDING_EXACT_SEGMENTS');
    expect(sysKt).toContain('TIMESTAMP_RECORDING_NAME_REGEX');
    expect(sysKt).toContain('excludeRecordings: Boolean');

    const pkg = JSON.parse(read('package.json'));
    expect(pkg.version).toBe(FALLBACK_APP_VERSION);

    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain(`versionName "${pkg.version}-miyin.2.8.2"`);

    const notes = extractVersionChangelog(read('CHANGELOG.md'), '2.7.3-beta.1');
    expect(notes).toContain('useDraggableSheet.ts');
    expect(notes).toContain('melune-local-music@2.5.0');
  });
});
