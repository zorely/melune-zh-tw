import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  isLocalMotionCoverNativeSrc,
  motionCoverPayloadChanged,
  type MotionCoverShowOptions,
} from '@/native/echoSystem';

const basePayload: MotionCoverShowOptions = {
  owner: 'motion-cover-1',
  src: 'content://media/external/video/9',
  x: 24,
  y: 120,
  width: 342,
  height: 342,
  cornerRadius: 22,
  alpha: 1,
  active: true,
  visible: true,
  dpr: 2.625,
  badge: { x: 250, y: 300, width: 82, height: 24, radius: 6 },
};

describe('native motion cover source gate (local zero-network)', () => {
  it('accepts content/file/absolute-path local sources', () => {
    expect(isLocalMotionCoverNativeSrc('content://media/external/video/9')).toBe(true);
    expect(
      isLocalMotionCoverNativeSrc(
        'content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fcover.mp4',
      ),
    ).toBe(true);
    expect(isLocalMotionCoverNativeSrc('file:///storage/emulated/0/Music/cover.mp4')).toBe(true);
    // Legacy v2.3 cache-copy path persisted in the library.
    expect(
      isLocalMotionCoverNativeSrc('/data/user/0/com.xhd2005.puretone/cache/motion_covers/abc.mp4'),
    ).toBe(true);
  });

  it('rejects remote and non-file sources', () => {
    expect(isLocalMotionCoverNativeSrc('https://example.com/cover.mp4')).toBe(false);
    expect(isLocalMotionCoverNativeSrc('http://localhost/_capacitor_file_/cover.mp4')).toBe(false);
    expect(isLocalMotionCoverNativeSrc('blob:https://localhost/1234')).toBe(false);
    expect(isLocalMotionCoverNativeSrc('data:video/mp4;base64,AAAA')).toBe(false);
    expect(isLocalMotionCoverNativeSrc('cover.mp4')).toBe(false);
    expect(isLocalMotionCoverNativeSrc('')).toBe(false);
    expect(isLocalMotionCoverNativeSrc(null)).toBe(false);
    expect(isLocalMotionCoverNativeSrc(undefined)).toBe(false);
  });
});

describe('motion cover overlay payload change detection', () => {
  it('always sends the first payload and src/active/visible changes', () => {
    expect(motionCoverPayloadChanged(null, basePayload)).toBe(true);
    expect(
      motionCoverPayloadChanged(basePayload, { ...basePayload, src: 'content://media/10' }),
    ).toBe(true);
    expect(motionCoverPayloadChanged(basePayload, { ...basePayload, active: false })).toBe(true);
    expect(motionCoverPayloadChanged(basePayload, { ...basePayload, visible: false })).toBe(true);
  });

  it('drops sub-pixel jitter but forwards real movement (carousel swipe)', () => {
    expect(motionCoverPayloadChanged(basePayload, { ...basePayload, x: 24.3 })).toBe(false);
    expect(motionCoverPayloadChanged(basePayload, { ...basePayload, alpha: 0.995 })).toBe(false);
    expect(motionCoverPayloadChanged(basePayload, { ...basePayload, x: 10 })).toBe(true);
    expect(motionCoverPayloadChanged(basePayload, { ...basePayload, width: 300 })).toBe(true);
    expect(motionCoverPayloadChanged(basePayload, { ...basePayload, alpha: 0.6 })).toBe(true);
  });

  it('forwards badge notch changes', () => {
    expect(motionCoverPayloadChanged(basePayload, { ...basePayload, badge: null })).toBe(true);
    expect(
      motionCoverPayloadChanged(
        { ...basePayload, badge: null },
        { ...basePayload, badge: null },
      ),
    ).toBe(false);
    expect(
      motionCoverPayloadChanged(basePayload, {
        ...basePayload,
        badge: { x: 200, y: 300, width: 132, height: 24, radius: 6 },
      }),
    ).toBe(true);
  });
});

describe('native motion cover wiring', () => {
  const plugin = readFileSync(
    'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCoverPlugin.kt',
    'utf8',
  );
  const mainActivity = readFileSync(
    'android/app/src/main/java/com/xhd2005/puretone/MainActivity.kt',
    'utf8',
  );
  const scanner = readFileSync(
    'android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt',
    'utf8',
  );
  const component = readFileSync('src/components/MotionCover.vue', 'utf8');

  it('registers the plugin and plays muted, looping, local-only', () => {
    expect(mainActivity).toContain('registerPlugin(MotionCoverPlugin::class.java)');
    expect(plugin).toContain('@CapacitorPlugin(name = "MotionCover")');
    expect(plugin).toContain('Player.REPEAT_MODE_ALL');
    expect(plugin).toContain('exo.volume = 0f');
    expect(plugin).toContain('setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true)');
    // Touch falls through to the WebView cover gestures.
    expect(plugin).toContain('override fun onTouchEvent(event: MotionEvent): Boolean = false');
    expect(plugin).toContain(
      'override fun onInterceptTouchEvent(ev: MotionEvent): Boolean = false',
    );
    // Badge notch + rounded-corner clip.
    expect(plugin).toContain('Path.Op.DIFFERENCE');
    // Static cover shows until the first frame renders.
    expect(plugin).toContain('onRenderedFirstFrame');
  });

  it('scanner streams content URIs instead of copying video into cache', () => {
    // v2.8.1: chosen URI recorded per folder, disc subfolders inherit it.
    expect(scanner).toContain('motionCoverByFolder[curRelPath] = chosen.uri');
    expect(scanner).toContain('obj.put("motionCover", inherited)');
    expect(scanner).toContain('uriByFolder[folder] = chosen.uri');
    expect(scanner).not.toContain('resolveMotionCoverPath');
    expect(scanner).not.toContain('MotionCopyBudget');
  });

  it('component uses native overlay on Android and <video> elsewhere', () => {
    expect(component).toContain('motionCoverNative.isSupported()');
    expect(component).toContain('data-np-cover-badges');
    expect(component).toContain('heart-burst-overlay');
    expect(component).toContain('<video');
    expect(component).toContain('motionCoverNative.release(owner)');
  });
});
