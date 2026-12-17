/**
 * v2.7 播放掛鉤：切歌時觸發 TTS 播報與 Last.fm Now Playing / Scrobble。
 * 只在使用者開啟對應功能且（Last.fm）填好 key 並連接後才連線；
 * 本地播放零聯網守衛：Last.fm/TTS 都是使用者主動開啟的功能，
 * 未開啟時完全不動作、不連線。
 */
import { watch } from 'vue';
import { echoPlayer } from '@/native/echoPlayer';
import { useSettingsStore } from '@/stores/settings';
import { usePlayerStore } from '@/stores/player';
import { lastFmReady, shouldScrobble, ttsAnnouncementText } from './v27Core';
import { lastFmScrobble, lastFmUpdateNowPlaying } from './v27Clients';

let installed = false;

export function installV27Runtime(): void {
  if (installed) return;
  installed = true;
  const settings = useSettingsStore();
  const player = usePlayerStore();

  let ttsTimer: number | null = null;
  let scrobbleTimer: number | null = null;
  let currentKey = '';
  let startedAtSec = 0;
  let playedSec = 0;
  let lastTickMs = 0;
  let scrobbled = false;

  function clearTimers() {
    if (ttsTimer !== null) window.clearTimeout(ttsTimer);
    if (scrobbleTimer !== null) window.clearInterval(scrobbleTimer);
    ttsTimer = null;
    scrobbleTimer = null;
  }

  async function wifiAllowed(): Promise<boolean> {
    if (!settings.v27.lastFm.wifiOnly) return true;
    const stats = await echoPlayer.getStreamStats().catch(() => null);
    // 無法確認網路型態時不回報（僅 Wi-Fi 的保守口徑）。
    return stats?.isWifi === true;
  }

  watch(
    () => player.currentSong,
    (song) => {
      const key = song ? `${song.id}|${song.hash}|${song.title}|${song.artist}` : '';
      if (key === currentKey) return;
      currentKey = key;
      clearTimers();
      playedSec = 0;
      scrobbled = false;
      startedAtSec = Math.floor(Date.now() / 1000);
      lastTickMs = Date.now();
      if (!song) return;

      // TTS 播報（延遲後唸；切歌會取消上一首的排程）。
      const tts = settings.v27.tts;
      const text = ttsAnnouncementText(tts.mode, song.title, song.artist);
      if (text) {
        ttsTimer = window.setTimeout(() => {
          const current = settings.v27.tts;
          void echoPlayer.speakTts({
            text,
            volumePercent: current.volumePercent,
            voiceName: current.voiceName,
            ducking: current.ducking,
          });
        }, Math.max(0, tts.delaySec * 1000));
      }

      // Last.fm：Now Playing + 門檻 Scrobble（過半或 4 分鐘，取先到）。
      const lf = settings.v27.lastFm;
      if (!lastFmReady(lf) || !song.title || !song.artist) return;
      const track = {
        artist: song.artist,
        title: song.title,
        album: song.album || undefined,
        durationSec: song.duration || 0,
      };
      void wifiAllowed().then((allowed) => {
        if (allowed && currentKey === key) {
          void lastFmUpdateNowPlaying(settings.v27.lastFm, track).catch(() => {});
        }
      });
      scrobbleTimer = window.setInterval(() => {
        const now = Date.now();
        if (player.isPlaying) playedSec += (now - lastTickMs) / 1000;
        lastTickMs = now;
        if (scrobbled || currentKey !== key) return;
        const durationSec = track.durationSec || (player.durationMs || 0) / 1000;
        if (!shouldScrobble(durationSec, playedSec)) return;
        scrobbled = true;
        void wifiAllowed().then((allowed) => {
          if (!allowed) return;
          void lastFmScrobble(settings.v27.lastFm, {
            ...track,
            durationSec,
            startedAtSec,
          }).catch(() => {});
        });
      }, 1000);
    },
    { immediate: false },
  );
}
