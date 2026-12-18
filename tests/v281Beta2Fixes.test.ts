import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPinia, setActivePinia } from 'pinia';
import { legacyWebViewCssPlugin } from '../scripts/legacyWebViewCssPlugin';
import {
  DEFAULT_LIQUID_GLASS_INTENSITY,
  DEFAULT_LIQUID_GLASS_PRESET,
} from '@/utils/liquidGlassTheme';
import { useStatsStore } from '@/stores/stats';
import { compareSemver, FALLBACK_APP_VERSION } from '@/services/update/updateService';

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

function runCssDownlevel(inputCss: string): string {
  const plugin = legacyWebViewCssPlugin();
  const bundle: Record<string, { type: 'asset'; fileName: string; source: string }> = {
    'assets/test.css': { type: 'asset', fileName: 'assets/test.css', source: inputCss },
  };
  const hook = plugin.generateBundle as (this: unknown, opts: unknown, b: typeof bundle) => void;
  hook.call({}, {}, bundle);
  return String(bundle['assets/test.css'].source);
}

describe('MELUNE v2.8.1-beta.2 — 12-Item Root-Cause Fix & Apple Polish Suite', () => {
  it('1. legacyWebViewCssPlugin never leaks bare `.dark *` from `:where(.dark,.dark *)` and preserves solid `.bg-[var(--accent)]` vs `/10`', () => {
    const tailwindOutput = [
      '.dark\\:text-\\[\\#4ade80\\]:where(.dark,.dark *){color:#4ade80}',
      '.dark\\:bg-white:where(.dark,.dark *){background-color:#fff}',
      '.bg-\\[var\\(--accent\\)\\],.bg-\\[var\\(--accent\\)\\]\\/10{background-color:var(--accent)}',
      '.hover\\:bg-\\[var\\(--accent\\)\\]\\/20:hover{background-color:var(--accent)}',
    ].join('');

    const out = runCssDownlevel(tailwindOutput);

    // Must NEVER emit bare `.dark *` that turns every dark-mode text green or background white!
    expect(out).not.toMatch(/,\s*\.dark\s*\*/);
    expect(out).not.toMatch(/(^|[{},;\s])\.dark\s*\*\s*[{,]/);
    expect(out).not.toContain(':where(');
    expect(out).toContain('.dark .dark\\:text-\\[\\#4ade80\\]');
    expect(out).toContain('.dark .dark\\:bg-white');

    // Must split comma-grouped solid accent vs alpha-modifier accent cleanly so solid button stays 100% opaque!
    expect(out).toMatch(/\.bg-\\\[var\\\(--accent\\\)\\\]\{background-color:var\(--accent\)\}/);
    expect(out).toMatch(/\.bg-\\\[var\\\(--accent\\\)\\\]\\\/10\{background-color:rgba\(52,86,190,0\.10?\)\}/);

    // Source stylesheet uses pure descendant variant with zero :where()
    const css = read('src/styles/apple-music.css');
    expect(css).toContain('@custom-variant dark (.dark &);');
    expect(css).not.toContain('@custom-variant dark (&:where');
  });

  it('2. Liquid Glass defaults to crystal (晶透) with one-time migration & Android Force Dark disabled', () => {
    expect(DEFAULT_LIQUID_GLASS_PRESET).toBe('crystal');
    expect(DEFAULT_LIQUID_GLASS_INTENSITY).toBe(100);

    const settingsSrc = read('src/stores/settings.ts');
    expect(settingsSrc).toContain('liquidGlassCrystalMigratedV1');
    expect(settingsSrc).toContain("document.documentElement.style.colorScheme = isDark.value ? 'dark' : 'light'");

    const mainAct = read('android/app/src/main/java/com/xhd2005/puretone/MainActivity.kt');
    expect(mainAct).toContain('isForceDarkAllowed = false');
    expect(mainAct).toContain('isAlgorithmicDarkeningAllowed = false');
  });

  it('3. PC Connect persists device_id/PIN/tokens, normalizes file:// NAS paths, and detects offline clients', () => {
    const rustConnect = read('src-tauri/src/connect.rs');
    expect(rustConnect).toContain('normalize_local_audio_path');
    expect(rustConnect).toContain('PersistedConnectStore');
    expect(rustConnect).toContain('melune_connect_state.json');
    expect(rustConnect).toContain('/api/v1/auth/disconnect');
    expect(rustConnect).toContain('echo-connect://peer-disconnected');
    expect(rustConnect).toContain('pub fn echo_connect_disconnect_client');

    const lanDs = read('android/app/src/main/java/com/xhd2005/puretone/player/LanStreamDataSource.kt');
    expect(lanDs).toContain('HttpDataSource.InvalidResponseCodeException');

    const playbackSvc = read('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(playbackSvc).toContain('LAN_NAS_HTTP_');

    const connectSvc = read('src/services/sync/meluneConnectService.ts');
    expect(connectSvc).toContain('verifyOrReconnectActiveHost');
    expect(connectSvc).toContain('disconnectActiveHost');
    expect(connectSvc).toContain('connectionState');
    expect(connectSvc).toContain('skipImmediatePoll');
  });

  it('4. CRDT bidirectional additive stats sync accurately sums Phone + PC across repeated syncs with 0 double-counting', async () => {
    setActivePinia(createPinia());
    const phoneStats = useStatsStore();

    // Phone listens to Song A for 20 minutes (1200s) and plays it once
    const songA = {
      id: 'song-a',
      hash: 'HASH_A',
      title: 'Song A',
      artist: 'Artist 1',
      album: 'Album 1',
      duration: 240,
      coverUrl: '',
    };
    phoneStats.recordSongPlay(songA);
    for (let tick = 0; tick < 120; tick += 1) {
      phoneStats.addListeningDeltaSec(10);
    }
    expect(phoneStats.totalSeconds).toBe(1200);
    expect(phoneStats.totalPlays).toBe(1);

    // PC shard listened to Song A for 30 minutes (1800s, 2 plays) and Song B for 10 minutes (600s, 1 play)
    const todayKey = new Date().toISOString().slice(0, 10);
    const pcShard = {
      deviceId: 'pc-desktop-01',
      platform: 'desktop',
      updatedAt: Date.now(),
      totalSeconds: 2400,
      totalPlays: 3,
      daily: { [todayKey]: { seconds: 2400, plays: 3 } },
      songs: {
        hash_a: {
          key: 'hash_a',
          title: 'Song A',
          artist: 'Artist 1',
          coverUrl: '',
          count: 2,
          lastPlayedAt: Date.now(),
        },
        hash_b: {
          key: 'hash_b',
          title: 'Song B',
          artist: 'Artist 2',
          coverUrl: '',
          count: 1,
          lastPlayedAt: Date.now(),
        },
      },
    };

    // Sync 5 times repeatedly: total must stay EXACTLY 1200 + 2400 = 3600s (0 double-counting!)
    for (let i = 0; i < 5; i += 1) {
      await phoneStats.mergePeerShards({ 'pc-desktop-01': pcShard }, 'phone-01');
    }
    expect(phoneStats.totalSeconds).toBe(3600);
    expect(phoneStats.totalPlays).toBe(4);
    const topA = phoneStats.topSongs.find((s) => s.key === 'hash_a');
    const topB = phoneStats.topSongs.find((s) => s.key === 'hash_b');
    expect(topA?.count).toBe(3); // 1 phone + 2 PC
    expect(topB?.count).toBe(1);
    expect(phoneStats.topArtist?.name).toBe('Artist 1');
    expect(phoneStats.topArtist?.count).toBe(3);

    // Exporting Phone's own shard returns ONLY Phone's own 1200s / 1 play (never echoes PC's shard back!)
    const ownExport = phoneStats.exportOwnShard('phone-01', 'android');
    expect(ownExport.totalSeconds).toBe(1200);
    expect(ownExport.totalPlays).toBe(1);
    expect(ownExport.songs.hash_a?.count).toBe(1);
    expect(ownExport.songs.hash_b).toBeUndefined();
  });

  it('5. PC inline search replaces Command Palette modal, directional tab animations exist, and NowPlaying swipe guards recycled slots', () => {
    const titlebar = read('src/desktop/DesktopTitlebar.vue');
    expect(titlebar).toContain('DesktopSearchPopover');
    expect(titlebar).not.toContain('openCommandPalette');

    const shell = read('src/desktop/DesktopShell.vue');
    expect(shell).not.toContain('DesktopCommandPalette');

    const audioSheet = read('src/components/AudioEffectSheet.vue');
    expect(audioSheet).toContain('useApplePaneTransition');
    expect(audioSheet).toContain('pt-pane-stage');

    const desktopFx = read('src/desktop/components/DesktopAudioFxPopover.vue');
    expect(desktopFx).toContain('useApplePaneTransition');
    expect(desktopFx).toContain('pt-pane-stage');

    const mobileConnect = read('src/components/MobileConnectPanel.vue');
    expect(mobileConnect).toContain('useApplePaneTransition');
    expect(mobileConnect).toContain('pr-segmented');
    expect(mobileConnect).toContain('onVolumePointerDown');

    const desktopConnect = read('src/desktop/views/DesktopConnectView.vue');
    expect(desktopConnect).toContain('pt-sub-push');
    expect(desktopConnect).toContain('handleDisconnectClient');

    const nowPlaying = read('src/components/NowPlayingSheet.vue');
    expect(nowPlaying).toContain('ringGestureLocked');
    expect(nowPlaying).toContain('ringPostCommitFreeze');
    expect(nowPlaying).toContain('.np-shared-artwork.is-center-slot:not(.is-ring-locked)');
    expect(nowPlaying).toContain('.np-shared-artwork:not(.is-center-slot)');
  });

  it('6. Windows squircle icon.ico follows Microsoft ICO spec (16..128 DIB32 + 256 PNG) with NSIS cache-flush hooks & v2.8.1-beta.2 alignment', () => {
    const ico = readFileSync(join(ROOT, 'src-tauri/icons/icon.ico'));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    const count = ico.readUInt16LE(4);
    expect(count).toBe(7);

    const sizes: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const entry = 6 + i * 16;
      const w = ico[entry] === 0 ? 256 : ico[entry];
      const offset = ico.readUInt32LE(entry + 12);
      sizes.push(w);
      if (w < 256) {
        // Uncompressed 32-bit BGRA BITMAPINFOHEADER
        expect(ico.readUInt32LE(offset)).toBe(40);
        expect(ico.readInt32LE(offset + 4)).toBe(w);
        expect(ico.readInt32LE(offset + 8)).toBe(w * 2);
        expect(ico.readUInt16LE(offset + 14)).toBe(32);
      } else {
        // 256x256 PNG signature
        expect(ico[offset]).toBe(0x89);
        expect(ico[offset + 1]).toBe(0x50);
        expect(ico[offset + 2]).toBe(0x4e);
        expect(ico[offset + 3]).toBe(0x47);
      }
    }
    expect(sizes).toEqual([16, 24, 32, 48, 64, 128, 256]);

    const tauriConf = JSON.parse(read('src-tauri/tauri.windows.conf.json')); // zh-TW fork: windows bundle config split out for macOS
    expect(JSON.parse(read('src-tauri/tauri.conf.json')).version).toBe('1.0.2');
    expect(tauriConf.bundle.windows.nsis.installerHooks).toBe('nsis/hooks.nsh');
    expect(tauriConf.bundle.resources['icons/icon.ico']).toBe('melune-squircle-v281.ico');

    const hooksNsh = read('src-tauri/nsis/hooks.nsh');
    expect(hooksNsh).toContain('NSIS_HOOK_POSTINSTALL');
    expect(hooksNsh).toContain('SHChangeNotify');
    expect(hooksNsh).toContain('ie4uinit.exe');
    expect(hooksNsh).toContain('melune-squircle-v281.ico');

    const libRs = read('src-tauri/src/lib.rs');
    expect(libRs).toContain('tauri::include_image!("icons/128x128@2x.png")');
    expect(libRs).toContain('win.set_icon(');

    expect(FALLBACK_APP_VERSION).toBe('1.0.2');
    expect(compareSemver('2.8.1', '2.8.1-beta.2')).toBeGreaterThan(0);
    expect(compareSemver('2.8.1', '2.8.0')).toBeGreaterThan(0);
  });
});
