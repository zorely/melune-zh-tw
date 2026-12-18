import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  formatAudioSpecLabel,
  formatQualityPillLabel,
  formatSpecLabel,
  formatSpecLineLabel,
  isGenericQualityTag,
} from '@/services/playback/hiResBadge';
import {
  lyricSubMode,
  nextLyricSubSettings,
  pickLyricSubLine,
} from '@/services/playback/lyricSubLine';

const read = (p: string) => readFileSync(p, 'utf8');

/**
 * v2.8.2 第 2–7 條 UI 修正批（版面結構測試）：
 * 2 直屏沉浸整體上移、底部歌詞區彈性放大
 * 3 橫屏左欄一欄對齊、工具列不壓歌詞
 * 4 徽章緊跟歌名自適應（各表面共用 title-badge-row）
 * 5 規格格式「ALAC 24 Bit 48 kHz」／「AAC 256 kbps 44.1 kHz」
 * 6 3D 封面牆歌詞面板翻譯／發音副行，與歌詞頁設定連動
 * 7 Apple 式單色徽章（標誌加文字、無描邊框）
 */

describe('第 5 條：規格格式統一', () => {
  it('無損：格式 位元 kHz，Bit 大寫 B、無分隔點', () => {
    expect(formatSpecLabel({ codec: 'ALAC', bitDepth: 24, sampleRate: 48000 })).toBe(
      'ALAC 24 Bit 48 kHz',
    );
    expect(formatSpecLabel({ codec: 'FLAC', bitDepth: 16, sampleRate: 44100 })).toBe(
      'FLAC 16 Bit 44.1 kHz',
    );
  });

  it('有損：格式 kbps kHz', () => {
    expect(formatSpecLabel({ codec: 'AAC', bitrateKbps: 256, sampleRate: 44100 })).toBe(
      'AAC 256 kbps 44.1 kHz',
    );
    expect(formatSpecLabel({ codec: 'EAC3-JOC', bitrateKbps: 768, sampleRate: 48000 })).toBe(
      'E-AC-3 768 kbps 48 kHz',
    );
  });

  it('所有規格函式同一格式（一處顯示、不分岔）', () => {
    const spec = { codec: 'ALAC', bitDepth: 24, sampleRate: 96000 };
    expect(formatAudioSpecLabel(spec)).toBe('ALAC 24 Bit 96 kHz');
    expect(formatSpecLineLabel(spec)).toBe('ALAC 24 Bit 96 kHz');
    expect(formatQualityPillLabel(spec)).toBe('ALAC 24 Bit 96 kHz');
    expect(formatQualityPillLabel({ codec: 'AAC', bitrateKbps: 256, sampleRate: 44100 })).toBe(
      'AAC 256 kbps 44.1 kHz',
    );
  });

  it('新格式仍被認作通用品質標籤（去重不失效）', () => {
    expect(isGenericQualityTag('ALAC 24 Bit 48 kHz')).toBe(true);
    expect(isGenericQualityTag('AAC 256 kbps 44.1 kHz')).toBe(true);
    expect(isGenericQualityTag('E-AC-3 768 kbps 48 kHz')).toBe(true);
  });
});

describe('第 4 條：徽章緊跟歌名自適應', () => {
  const css = read('src/styles/apple-music.css');

  it('共用列：歌名可縮可省略、徽章不被擠掉', () => {
    expect(css).toContain('.title-badge-row');
    expect(css).toContain('flex: 0 1 auto');
    expect(css).toContain('.title-badge-row > :not(.title-badge-row__title)');
    expect(css).toContain('flex: none');
  });

  it('各表面都用同一列（直屏／mini／平板／橫屏／列表／CoverFlow／桌面）', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('data-title-badge-row="cover"');
    expect(np).toContain('data-title-badge-row="mini"');
    expect(np).toContain('data-title-badge-row="tablet"');
    expect(read('src/components/LandscapeStudioStage.vue')).toContain(
      'data-title-badge-row="landscape"',
    );
    expect(read('src/components/SongRow.vue')).toContain('data-title-badge-row="list"');
    expect(read('src/components/CoverFlowStage.vue')).toContain(
      'data-title-badge-row="coverflow"',
    );
    expect(read('src/desktop/DesktopSongTable.vue')).toContain(
      'data-title-badge-row="desktop-list"',
    );
  });

  it('歌名不再 flex-1 把徽章推到列尾', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).not.toContain('text-white flex-1"\n                    data-np-mini-title');
    expect(np).not.toContain('leading-snug min-w-0 flex-1 m-0');
    const ls = read('src/components/LandscapeStudioStage.vue');
    expect(ls).not.toContain('leading-tight flex-1"');
  });
});

describe('第 2 條：直屏沉浸整體上移', () => {
  const np = read('src/components/NowPlayingSheet.vue');

  it('底部即時歌詞區依螢幕高度彈性放大', () => {
    expect(np).toContain('min-height: clamp(76px, 13dvh, 124px)');
  });

  it('Apple 直屏比例：規格中央小標籤、音量滑桿、大控制鈕置中', () => {
    expect(np).toContain('data-np-spec-pill');
    expect(np).toContain('kind="lossless"');
    expect(np).toContain('class="np-volume-row" data-np-volume-row');
    expect(np).toContain('gap: clamp(20px, 7vw, 40px)');
  });

  it('定版參數：直式 3:4 貼頂＋鏡像模糊、進度 3／thumb 9-36、底部圖標 28', () => {
    expect(np).toContain('data-np-art-mirror');
    expect(np).toContain('top: calc(100vw * 4 / 3 - 150px)');
    expect(np).toContain('transform: scaleY(-1)');
    expect(np).toContain(':tall-frame="motionCoverIsTall"');
    expect(np).toContain('height: 3px');
    expect(np).toContain('width: 36px');
    expect(read('src/components/MotionCover.vue')).toContain('is-tall-frame');
    expect(read('src/components/MarqueeTitle.vue')).toContain('linear 3s infinite');
  });

  it('迷你→全屏：自迷你矩形展開、曲線與圓角定版', () => {
    expect(np).toContain('cubic-bezier(0.2, 0.06, 0, 1)');
    expect(np).toContain("borderRadius: '16px'");
    expect(read('src/components/MiniPlayerPill.vue')).toContain('ui.miniPlayerRect');
    expect(read('src/styles/apple-music.css')).toContain('--miniplayer-height: 64px');
  });

  it('專輯頁 uber header 定版參數', () => {
    const album = read('src/views/AlbumDetailView.vue');
    expect(album).toContain('height: min(calc(100vw * 4 / 3), 78dvh)');
    expect(album).toContain('height: 150px');
    expect(album).toContain('height: 120px');
    expect(album).toContain('album-pill-row');
    expect(album).toContain('border-radius: 30px');
    expect(album).toContain('width: min(calc(100vw - 144px), 360px)');
    expect(read('src/components/AlbumMetaLine.vue')).toContain('kind="lossless"');
  });

  it('歌名區與控制列同步上移（同一 clamp 公式）', () => {
    expect(np).toContain(
      'padding-bottom: calc(var(--safe-bottom) + 233px + clamp(76px, 13dvh, 124px))',
    );
  });
});

describe('第 3 條：橫屏重新排版', () => {
  const ls = read('src/components/LandscapeStudioStage.vue');

  it('左欄寬度由高度反推、封面與控制區同寬一欄', () => {
    expect(ls).toContain('--ls-col-w: min(42vw, calc(100dvh');
    expect(ls).toContain('grid-template-columns: var(--ls-col-w) minmax(0, 1fr)');
    expect(ls).toContain('.ls-compact-deck');
    expect(ls).toContain('width: 100%');
  });

  it('右欄預留工具列高度，工具列不壓歌詞', () => {
    expect(ls).toContain('padding-top: calc(max(var(--safe-top), 10px) + 38px)');
  });
});

describe('第 6 條：歌詞面板翻譯／發音副行', () => {
  const line = { translation: '譯文', romanization: 'romaji' };

  it('依共用設定挑副行，有資料才顯示', () => {
    expect(pickLyricSubLine(line, { showTranslation: true, showRomanization: false })).toEqual({
      kind: 'translation',
      text: '譯文',
    });
    expect(pickLyricSubLine(line, { showTranslation: false, showRomanization: true })).toEqual({
      kind: 'romanization',
      text: 'romaji',
    });
    expect(pickLyricSubLine(line, { showTranslation: false, showRomanization: false })).toBeNull();
    expect(
      pickLyricSubLine({ translation: '', romanization: '' }, {
        showTranslation: true,
        showRomanization: true,
      }),
    ).toBeNull();
  });

  it('切換循環翻譯→發音→關閉，寫回同一組設定', () => {
    expect(nextLyricSubSettings({ showTranslation: true, showRomanization: true })).toEqual({
      showTranslation: false,
      showRomanization: true,
    });
    expect(nextLyricSubSettings({ showTranslation: false, showRomanization: true })).toEqual({
      showTranslation: false,
      showRomanization: false,
    });
    expect(nextLyricSubSettings({ showTranslation: false, showRomanization: false })).toEqual({
      showTranslation: true,
      showRomanization: false,
    });
    expect(lyricSubMode({ showTranslation: true, showRomanization: true })).toBe('translation');
  });

  it('CoverFlow 與馬賽克面板都接同一邏輯與切換鈕', () => {
    const cf = read('src/components/CoverFlowStage.vue');
    expect(cf).toContain('data-coverflow-lyric-panel');
    expect(cf).toContain('data-coverflow-lyric-sub-toggle');
    expect(cf).toContain('pickLyricSubLine(lines[idx], settings)');
    const mosaic = read('src/components/FoliaCanvasMosaicStage.vue');
    expect(mosaic).toContain('pickLyricSubLine(activeLine, settings)');
    expect(mosaic).toContain('data-folia-lyric-sub-toggle');
    expect(mosaic).toContain('settings.showRomanization');
  });
});

describe('第 7 條：Apple 式單色徽章', () => {
  const hr = read('src/components/HrBadge.vue');
  const dolby = read('src/components/DolbyAtmosBadge.vue');

  it('無描邊框、無底色、單色跟隨表面文字色', () => {
    for (const src of [hr, dolby]) {
      expect(src).not.toContain('border: 1px solid');
      expect(src).toContain('color: inherit');
      expect(src).toContain('fill="currentColor"');
    }
  });

  it('標誌加文字：波形／果形／雙 D + ATMOS，保真壓縮在列', () => {
    expect(hr).toContain('data-badge-waveform-mark');
    expect(hr).toContain('data-badge-fruit-mark');
    expect(hr).toContain("'保真壓縮'");
    expect(hr).toContain("'Apple Digital Master'");
    expect(dolby).toContain('>ATMOS<');
    expect(dolby).toContain('aria-label="Dolby Atmos"');
  });

  it('同字級同基線成一套', () => {
    expect(hr).toContain('font-size: 10.5px');
    expect(dolby).toContain('font-size: 10.5px');
    expect(hr).toContain('vertical-align: baseline');
    expect(dolby).toContain('vertical-align: baseline');
  });
});
