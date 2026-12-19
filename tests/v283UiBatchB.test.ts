import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { lyricPaletteFromCover } from '@/utils/lyricPalette';

const read = (p: string) => readFileSync(p, 'utf8');
const np = () => read('src/components/NowPlayingSheet.vue');

/**
 * v2.8.3 修正批 B（版面微調）：
 * 3 進度條加粗 4 沉浸控制下移／歌詞上移、方形控制上移
 * 5 移除頂部拖曳把手、全屏鈕與頂部列對齊 6 規格小標籤去保真壓縮
 * 7 即時歌詞居中加大、跟專輯主色 8 移除音量滑桿
 */

describe('第 3 條：進度條加粗', () => {
  it('直屏／平板軌道 6px、拖曳 9px、thumb 14px（拖曳 36px）', () => {
    const src = np();
    expect(src).toContain('.scrub-track {\n  position: relative;\n  height: 6px;');
    expect(src).toContain('.scrub-track.is-scrubbing {\n  height: 9px;');
    expect(src).toContain('width: 14px;\n  height: 14px;');
    expect(src).toContain('width: 36px');
  });

  it('橫屏軌道同步加粗 6px／拖曳 10px', () => {
    const ls = read('src/components/LandscapeStudioStage.vue');
    expect(ls).toContain('.ls-scrub-track {\n  position: relative;\n  height: 6px;');
    expect(ls).toContain('.ls-scrub-track.is-scrubbing {\n  height: 10px;');
  });
});

describe('第 4 條：版面微調', () => {
  it('沉浸：歌詞區加高上移、控制列淨下移，meta 預留同步', () => {
    const src = np();
    expect(src).toContain(
      'margin: clamp(0px, 0.4dvh, 4px) 0 clamp(24px, 3.6dvh, 34px)',
    );
    expect(src).toContain('min-height: clamp(94px, 15dvh, 142px)');
    expect(src).toContain(
      'padding-bottom: calc(var(--safe-bottom) + 212px + clamp(94px, 15dvh, 142px))',
    );
  });

  it('方形：控制區塊底部留白加大上移，舞台預留同步微減', () => {
    const src = np();
    expect(src).toContain('.np-content:not(.is-immersive) .np-controls');
    expect(src).toContain('padding-bottom: calc(var(--safe-bottom) + 24px)');
    expect(src).toContain('padding: 8px 28px calc(var(--safe-bottom) + 210px)');
  });
});

describe('第 5 條：移除拖曳把手、全屏鈕對齊頂部列', () => {
  it('直屏／平板都沒有中央小橫條', () => {
    const src = np();
    expect(src).not.toContain('data-np-drag-pill');
    expect(src).not.toContain('class="np-handle"');
    expect(src).not.toContain('.np-handle {');
  });

  it('全屏鈕在頂部列右端垂直置中，橫屏鈕讓一格不重疊', () => {
    const src = np();
    const handleIdx = src.indexOf('data-np-handle-area');
    const toggleIdx = src.indexOf('data-np-cover-style-toggle');
    const stageIdx = src.indexOf('data-ring-carousel');
    expect(toggleIdx).toBeGreaterThan(handleIdx);
    expect(toggleIdx).toBeLessThan(stageIdx);
    expect(src).toContain(
      '.np-cover-style-toggle {\n  position: absolute;\n  top: 50%;\n  right: 22px;\n  transform: translateY(-50%);',
    );
    expect(src).toContain('.np-content .np-landscape-trigger {\n  right: 64px;');
  });
});

describe('第 6 條：規格小標籤只留規格', () => {
  it('中央標籤無保真壓縮圖標／文字，只剩規格字串', () => {
    const src = np();
    expect(src).toContain('data-np-spec-pill');
    expect(src).not.toContain('kind="lossless"');
    expect(src).not.toContain('currentIsLossless');
    const pillIdx = src.indexOf('data-np-spec-pill');
    expect(src.slice(pillIdx, pillIdx + 220)).toContain('{{ currentSpecLabel }}');
    expect(src.slice(pillIdx, pillIdx + 220)).not.toContain('HrBadge');
  });
});

describe('第 7 條：即時歌詞居中加大、跟專輯主色', () => {
  it('沉浸即時歌詞 19px 居中，已唱用主色亮色變體', () => {
    const src = np();
    expect(src).toContain('font-size: 19px');
    expect(src).toContain('align-items: center;\n  text-align: center;');
    expect(src).toContain("'--np-lyric-highlight': lyricPalette.value.highlightCss");
    expect(src).toContain('color: var(--np-lyric-highlight');
  });

  it('方形封面歌詞預覽同主色系、字體加大', () => {
    const src = np();
    expect(src).toContain('.np-cover-lyrics-line {\n  text-align: center;\n  color: var(--np-lyric-highlight');
    expect(src).toContain("'text-[19.5px]'");
    expect(src).toContain("'text-[17.5px]'");
  });

  it('主色亮色變體：有彩度封面跟色相、灰封面退回白色', () => {
    const blue = lyricPaletteFromCover({ dominant: '#2244cc' } as never);
    expect(blue.highlightCss).not.toBe('rgba(255, 255, 255, 0.98)');
    expect(blue.highlightRgb).not.toBe('255, 255, 255');
    const grey = lyricPaletteFromCover({ dominant: '#808080' } as never);
    expect(grey.highlightCss).toBe('rgba(255, 255, 255, 0.98)');
  });
});

describe('第 8 條：移除音量滑桿', () => {
  it('直屏／平板無音量列，邏輯與樣式無死碼', () => {
    const src = np();
    expect(src).not.toContain('np-volume');
    expect(src).not.toContain('npVolume');
    expect(src).not.toContain('iconVolume');
    expect(src).not.toContain('echoPlayer');
  });

  it('橫屏本來就沒有音量列，保持一致', () => {
    const ls = read('src/components/LandscapeStudioStage.vue');
    expect(ls).not.toContain('data-landscape-volume-row');
  });
});
