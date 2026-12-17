import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseKrcText, parseLrcText } from '@/services/playback/krcParser';
import { layoutLyricLines } from '@/utils/lyricCanvasEngine';
import { isKugouAuthExpiredResponse } from '@/services/kugou/kugouEngine';
import { normalizePlaylistSortMode } from '@/services/playback/playlistSnapshotCache';
import {
  collectDesktopDiscoverablePeers,
  encodeClientPlaybackHintBase64,
} from '@/services/sync/meluneConnectService';

const root = resolve(__dirname, '..');
const readText = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

describe('v2.8.1-beta.6: PC sidebar zero white strip + Connect 2.0 TCP reverse discovery + GitHub Issues #5/#8/#9/#13/#14', () => {
  it('Workstream A (#2): DesktopSidebar uses overflow-hidden wheel-scroll (zero native scrollbar gutter) & Rust injects WebView2 env args', () => {
    const sidebar = readText('src/desktop/DesktopSidebar.vue');
    expect(sidebar).toContain('overflow-hidden dt-no-scrollbar');
    expect(sidebar).toContain('data-sidebar-wheel-scroll');
    expect(sidebar).toContain('@wheel="onSidebarWheel"');
    expect(sidebar).not.toContain('flex-1 dt-scroll');

    const libRs = readText('src-tauri/src/lib.rs');
    expect(libRs).toContain('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS');
    expect(libRs).toContain('FluentOverlayScrollbar,FluentScrollbar,OverlayScrollbar');
  });

  it('Workstream B (#3/#4): Connect 2.0 merges TCP-connected clients into desktop discoverable peers, encodes UTF-8 playback hints, and collapses QR when connected', () => {
    const peers = collectDesktopDiscoverablePeers({
      deviceId: 'pc-self',
      peers: [],
      connectedClients: [
        {
          deviceId: 'phone-001',
          deviceName: '小米 15 · 弥音手机',
          platform: 'android-phone',
          hostIp: '192.168.1.42',
          port: 43828,
          accountFp: 'fp1234',
          paired: true,
          lastSeenMs: Date.now(),
          online: true,
          reversePin: '654321',
        },
        {
          deviceId: 'phone-offline',
          deviceName: '离线手机',
          platform: 'android-phone',
          hostIp: '192.168.1.99',
          port: 43828,
          accountFp: '',
          paired: true,
          lastSeenMs: 0,
          online: false,
        },
      ],
    });
    expect(peers).toHaveLength(1);
    expect(peers[0].deviceId).toBe('phone-001');
    expect(peers[0].hostIp).toBe('192.168.1.42');
    expect(peers[0].port).toBe(43828);

    const b64 = encodeClientPlaybackHintBase64({
      title: '晴天',
      artist: '周杰伦',
      isPlaying: true,
      positionMs: 42_000,
      durationMs: 269_000,
    });
    expect(b64.length).toBeGreaterThan(10);
    const decoded = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    expect(decoded.title).toBe('晴天');
    expect(decoded.artist).toBe('周杰伦');

    const popover = readText('src/desktop/components/DesktopConnectPopover.vue');
    expect(popover).toContain('data-desktop-popover-connected-clients');
    expect(popover).toContain('data-desktop-popover-toggle-qr');
    expect(popover).toContain('!hasAnyConnectedPeer || showQrWhenConnected');
  });

  it('Workstream C (Issue #14): detects KuGou auth-expired responses, auto-resolves favoriteListId, and avoids false logged-out label in LibraryView', () => {
    expect(isKugouAuthExpiredResponse({ status: 401, body: {} })).toBe(true);
    expect(isKugouAuthExpiredResponse({ status: 200, body: { status: 0, error_code: 20018 } })).toBe(true);
    expect(isKugouAuthExpiredResponse({ status: 200, body: { status: 0, errmsg: 'token expired 请重新登录' } })).toBe(true);
    expect(isKugouAuthExpiredResponse({ status: 200, body: { status: 1, data: {} } })).toBe(false);
    expect(isKugouAuthExpiredResponse({ status: 500, body: { status: 0, error: 'network timeout' } })).toBe(false);

    const playerSrc = readText('src/stores/player.ts');
    expect(playerSrc).toContain('async function ensureFavoriteListReady()');
    expect(playerSrc).toContain('if (accounts.sessionExpired)');

    const libraryView = readText('src/views/LibraryView.vue');
    expect(libraryView).toContain('handleFavoriteCardClick');
    expect(libraryView).toContain('點擊同步我喜歡');
  });

  it('Workstream D (Issues #8/#9/#13 Native): Android manifest restores system Dynamic Island + warm resume + native catalog lockscreen skip', () => {
    const manifest = readText('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android.permission.POST_PROMOTED_NOTIFICATIONS');
    expect(manifest).toContain('com.vivo.musicwidgetmix.support.service');
    expect(manifest).toContain('android:alwaysRetainTaskState="true"');

    const svc = readText('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(svc).toContain('override fun hasNextMediaItem()');
    expect(svc).toContain('override fun hasPreviousMediaItem()');
    expect(svc).toContain('resolveNativeCatalogSkipIndex');
    expect(svc).toContain('android.requestPromotedOngoing');
    expect(svc).toContain('setNativeLiveLyricSyncEnabled');
    expect(svc).toContain('isWarmResumeEligible');
  });

  it('Workstream E (Issue #13 UI + Romaji): parses KRC & Netease romanization, lays out romaRows in Canvas engine, deduplicates NowPlaying FX icon, and prevents AudioEffectSheet quality truncation', () => {
    const langPayload = Buffer.from(
      JSON.stringify({
        content: [
          { type: 0, lyricContent: [['yu', 'me', 'no', 'shi', 'zu', 'ku']] },
          { type: 1, lyricContent: [['梦的点滴']] },
        ],
      }),
      'utf8',
    ).toString('base64');
    const krc = `[language:${langPayload}]\n[1000,3000]<0,500,0>夢<500,500,0>のしずく`;
    const parsedKrc = parseKrcText(krc);
    expect(parsedKrc.hasRomanization).toBe(true);
    expect(parsedKrc.hasTranslation).toBe(true);
    expect(parsedKrc.lines[0].romanization).toBe('yu me no shi zu ku');
    expect(parsedKrc.lines[0].translation).toBe('梦的点滴');

    const parsedLrc = parseLrcText(
      '[00:01.00]夢のしずく',
      '[00:01.00]梦的点滴',
      'netease',
      '[00:01.00]yume no shizuku',
    );
    expect(parsedLrc.hasRomanization).toBe(true);
    expect(parsedLrc.lines[0].romanization).toBe('yume no shizuku');

    const docWithRoma = layoutLyricLines(
      parsedKrc.lines,
      {
        viewportWidth: 360,
        viewportHeight: 640,
        fontSize: 'standard',
        showTranslation: true,
        showRomanization: true,
      },
      (txt) => txt.length * 10,
    );
    expect(docWithRoma.lines[0].romaRows.length).toBeGreaterThan(0);
    expect(docWithRoma.lines[0].transRows.length).toBeGreaterThan(0);

    const docWithoutRoma = layoutLyricLines(
      parsedKrc.lines,
      {
        viewportWidth: 360,
        viewportHeight: 640,
        fontSize: 'standard',
        showTranslation: true,
        showRomanization: false,
      },
      (txt) => txt.length * 10,
    );
    expect(docWithoutRoma.lines[0].romaRows.length).toBe(0);
    expect(docWithRoma.lines[0].height).toBeGreaterThan(docWithoutRoma.lines[0].height);

    const np = readText('src/components/NowPlayingSheet.vue');
    expect(np).not.toContain('data-np-audio-pill');
    expect(np).toContain('data-np-romanization-btn');
    // Footer must no longer contain a duplicate openAudioEffectSheet adjustments button
    const footerStart = np.indexOf('<div class="np-footer-bar">');
    const footerSlice = np.slice(footerStart, footerStart + 1800);
    expect(footerSlice).not.toContain('openAudioEffectSheet');

    const aes = readText('src/components/AudioEffectSheet.vue');
    expect(aes).toContain('opt.shortTitle');
    expect(aes).toContain('opt.spec');
    expect(aes).not.toContain('h-7.5 rounded-[10px] text-[12px] font-semibold border transition-colors truncate px-1');

    const avatar = readText('src/components/AvatarButton.vue');
    expect(avatar).toContain('border: 1.5px solid');
  });

  it('Workstream F (Issue #5): PlaylistDetailView persists sort pref and honors global defaultPlaylistSort', () => {
    expect(normalizePlaylistSortMode(null, false, 'title')).toBe('title');
    expect(normalizePlaylistSortMode('oldest', false, 'title')).toBe('oldest');
    expect(normalizePlaylistSortMode(null, true, 'title')).toBe('newest');

    const mobilePl = readText('src/views/PlaylistDetailView.vue');
    expect(mobilePl).toContain('readPlaylistSortPref');
    expect(mobilePl).toContain('writePlaylistSortPref');
    expect(mobilePl).toContain('settings.defaultPlaylistSort');
  });
});
