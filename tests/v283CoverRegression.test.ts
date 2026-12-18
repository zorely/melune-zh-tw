import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  isMotionBackdropHeartbeatStale,
  MOTION_BACKDROP_HEARTBEAT_STALE_MS,
  tallCoverExtensionLayout,
} from '@/utils/motionCover';

const read = (p: string) => readFileSync(p, 'utf8');

/**
 * v2.8.3 修正批 A（封面迴歸）：
 * 1. 直屏沉浸 tall 靜態、動態封面同時消失、只剩棕色空白——就緒旗標
 *    一設不再退回，影片沒畫出來時靜態墊底也被藏著。修法：首幀心跳
 *    門控＋錯誤立即退回＋原生首幀旗標在 surface 重建時重置。
 * 2. tall 影片下方到歌名之間深色空帶——就緒後模糊延伸層被整層藏起、
 *    鏡像層太晚不透明。修法：模糊延伸只在影片框以下淡入保留，鏡像
 *    層到影片底邊已不透明並延伸到螢幕底緣。
 */

describe('迴歸 1：靜態封面墊底門控（心跳＋錯誤退回）', () => {
  it('心跳新鮮才算就緒，逾時即判定影片沒畫出來', () => {
    const t0 = 100_000;
    expect(isMotionBackdropHeartbeatStale(t0, t0)).toBe(false);
    expect(
      isMotionBackdropHeartbeatStale(t0, t0 + MOTION_BACKDROP_HEARTBEAT_STALE_MS),
    ).toBe(false);
    expect(
      isMotionBackdropHeartbeatStale(t0, t0 + MOTION_BACKDROP_HEARTBEAT_STALE_MS + 1),
    ).toBe(true);
    // 從未收到心跳（0）一律視為未就緒，靜態封面墊底顯示。
    expect(isMotionBackdropHeartbeatStale(0, t0)).toBe(true);
  });

  it('NowPlayingSheet：ready 只記心跳、看門狗逾時退回、error 立即退回', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('@ready="onMotionBackdropReady"');
    expect(np).toContain('@error="onMotionBackdropError"');
    expect(np).toContain('isMotionBackdropHeartbeatStale(motionBackdropHeartbeatAt, Date.now())');
    expect(np).toContain('motionBackdropReady.value = false;');
    // 舊版一次性就緒寫法不得回來。
    expect(np).not.toContain('@ready="motionBackdropReady = motionBackdropWanted"');
    // 靜態墊底三件套仍以就緒旗標為門：未就緒時流體背景與靜態封面都在。
    expect(np).toContain('v-if="!motionBackdropReady"');
    expect(np).toContain("'is-motion-backdrop': motionBackdropReady");
  });

  it('MotionCover：原生與 Web 錯誤都向上通知呼叫端退回墊底', () => {
    const mc = read('src/components/MotionCover.vue');
    expect(mc).toContain("error: [src: string]");
    expect(mc).toContain("emit('error', ev.src)");
    expect(mc).toContain("emit('error', resolvedSrc.value)");
  });

  it('原生：surface 重建／backdrop 切換／預載換入／錯誤都重置首幀旗標', () => {
    const plugin = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCoverPlugin.kt',
    );
    // backdrop reparent 後舊幀不算數。
    expect(plugin).toContain('backdropMode = enabled\n        // Reparent');
    // surface 銷毀退回首幀並藏起 overlay。
    expect(plugin).toContain('onSurfaceTextureDestroyed');
    expect(plugin).toMatch(/onSurfaceTextureDestroyed[\s\S]{0,400}firstFrameRendered = false/);
    // 預載換入不得直接補發就緒（預載從未畫進目前 surface）。
    expect(plugin).not.toContain('firstFrameRendered = incomingFirstFrame');
    expect(plugin).not.toContain('if (firstFrameRendered) emitFirstFrame(owner, src, 0L)\n            } else {');
    // 同來源重申補發仍保留，當作 JS 心跳來源。
    expect(plugin).toContain('if (src == currentSrc && firstFrameRendered && src != failedSrc)');
  });
});

describe('迴歸 2：tall 影片下方延伸無空帶', () => {
  it('任何常見螢幕高度：鏡像層覆蓋影片底邊到螢幕底緣、無縫隙', () => {
    const widths = [360, 393, 412, 430];
    const heights = [640, 740, 844, 915, 960, 1200];
    for (const w of widths) {
      for (const h of heights) {
        const layout = tallCoverExtensionLayout(w, h);
        // 鏡像層自影片底邊上方起重疊，到影片底邊已完全不透明。
        expect(layout.mirrorTopPx).toBeLessThan(layout.videoBottomPx);
        expect(layout.mirrorOpaqueFromPx).toBeLessThanOrEqual(
          Math.max(layout.videoBottomPx, (w * 4) / 3),
        );
        if (h >= (w * 4) / 3) {
          expect(layout.mirrorOpaqueFromPx).toBeLessThanOrEqual(layout.videoBottomPx + 0.001);
          // 鏡像層一路延伸到（或超過）螢幕底緣，底邊以下無空帶。
          expect(layout.mirrorTopPx + layout.mirrorHeightPx).toBeGreaterThanOrEqual(h);
          // 模糊延伸層在影片底邊後不久完全不透明，銜接區由鏡像層覆蓋。
          expect(layout.blurOpaqueFromPx - layout.videoBottomPx).toBeLessThanOrEqual(24);
        }
      }
    }
  });

  it('CSS 與版面公式一致：鏡像延伸到底緣、tall 模糊層只在框下淡入', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain("'is-motion-backdrop-tall': motionBackdropReady && motionCoverIsTall");
    expect(np).toContain('.np-content.is-motion-backdrop-tall .np-shared-artwork .art-blur-fill');
    expect(np).toContain('transparent calc(100vw * 4 / 3 - 160px)');
    expect(np).toContain('#000 calc(100vw * 4 / 3 + 24px)');
    // 鏡像層：頂邊公式不變（定版），高度延伸到底緣、150px 處不透明。
    expect(np).toContain('top: calc(100vw * 4 / 3 - 150px)');
    expect(np).toContain('height: max(220px, calc(100% - (100vw * 4 / 3 - 150px)))');
    expect(np).toContain('#000 150px');
    // 舊空帶公式不得回來。
    expect(np).not.toContain('height: 62dvh');
    expect(np).not.toContain('#000 34%');
  });
});
