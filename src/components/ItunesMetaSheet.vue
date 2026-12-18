<script setup lang="ts">
/**
 * 「用 iTunes 補齊資料 / 套用高解析封面」sheet（v2.8.1）。
 * 以歌名 + 歌手搜候選、列候選讓使用者選，確認後只補空缺欄位
 * （覆蓋需勾選），結果持久化於曲庫覆寫紀錄；封面下載後存曲庫
 * 封面快取（現有標籤寫入僅支援下載時 MP3 / FLAC，無法原地改寫
 * 既有本地檔），播放時不連網。
 */
import { computed, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconCheck from '@iconify/icons-tabler/check';
import iconDisc from '@iconify/icons-tabler/disc';
import iconMusic from '@iconify/icons-tabler/music';
import iconX from '@iconify/icons-tabler/x';
import type { Song } from '@/types/music';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import {
  deriveArtistEnglishName,
  fetchArtistEnglishName,
  formatArtistDisplayName,
  ItunesError,
  scoreItunesCandidate,
  searchItunes,
  type ItunesTrack,
} from '@/services/itunes/itunesClient';
import {
  applyItunesMetaToSong,
  buildItunesMetaPatch,
  downloadArtworkDataUrl,
  itunesMetaKeysOf,
  saveItunesMetaOverride,
} from '@/services/itunes/itunesMeta';

const props = defineProps<{
  song: Song | null;
  /** cover：以套用封面為主（預設勾選封面）；meta：補齊資料。 */
  mode: 'meta' | 'cover';
}>();

const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();
const player = usePlayerStore();
const settings = useSettingsStore();
const ui = useUiStore();

const loading = ref(false);
const applying = ref(false);
const errorText = ref('');
const candidates = ref<Array<{ track: ItunesTrack; score: number }>>([]);
const selectedId = ref<number>(0);
const overwrite = ref(false);
const alsoCover = ref(false);
const englishName = ref('');

const selected = computed(
  () => candidates.value.find((c) => c.track.trackId === selectedId.value)?.track ?? null,
);

function errorMessage(e: unknown): string {
  if (e instanceof ItunesError) {
    if (e.code === 'network') return t('itunes.errorNetwork');
    if (e.code === 'http') return t('itunes.errorHttp');
  }
  return t('itunes.errorGeneric');
}

function formatDuration(sec: number): string {
  if (!sec) return '';
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

async function loadCandidates(song: Song) {
  loading.value = true;
  errorText.value = '';
  candidates.value = [];
  selectedId.value = 0;
  englishName.value = '';
  overwrite.value = false;
  alsoCover.value = props.mode === 'cover' || !song.coverUrl;
  if (!settings.itunesEnabled) {
    errorText.value = t('itunes.disabledHint');
    loading.value = false;
    return;
  }
  const artist = song.artist === '本地藝術家' ? '' : song.artist;
  const term = [song.title, artist].filter(Boolean).join(' ');
  try {
    const res = await searchItunes(term, { country: settings.itunesCountry });
    const scored = res.songs
      .map((track) => ({
        track,
        score: scoreItunesCandidate(
          { title: song.title, artist: song.artist, album: song.album, durationSec: song.duration },
          track,
        ),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);
    candidates.value = scored;
    if (scored.length) await selectCandidate(scored[0].track);
  } catch (e) {
    errorText.value = errorMessage(e);
  } finally {
    loading.value = false;
  }
}

async function selectCandidate(track: ItunesTrack) {
  selectedId.value = track.trackId;
  englishName.value = props.song
    ? deriveArtistEnglishName(props.song.artist, track.artistName)
    : '';
  if (!englishName.value && props.song && track.artistId) {
    englishName.value = await fetchArtistEnglishName(track.artistId, props.song.artist, {
      country: settings.itunesCountry,
    });
  }
}

/** 確認前預覽：將補上 / 覆蓋的欄位（目前值 → 新值）。 */
const previewRows = computed<Array<{ label: string; from: string; to: string }>>(() => {
  const song = props.song;
  const cand = selected.value;
  if (!song || !cand) return [];
  const patch = buildItunesMetaPatch(song, cand, {
    overwrite: overwrite.value,
    artistEnglishName: englishName.value || undefined,
  });
  const rows: Array<{ label: string; from: string; to: string }> = [];
  const push = (label: string, from: unknown, to: unknown) => {
    if (to !== undefined && String(to) !== String(from ?? '')) {
      rows.push({ label, from: String(from ?? ''), to: String(to) });
    }
  };
  push(t('itunes.fieldTitle'), song.title, patch.title);
  push(t('itunes.fieldArtist'), song.artist, patch.artist);
  push(t('itunes.fieldAlbum'), song.album, patch.album);
  push(
    t('itunes.fieldArtistEnglish'),
    song.artistEnglishName,
    patch.artistEnglishName
      ? formatArtistDisplayName(song.artist, patch.artistEnglishName)
      : undefined,
  );
  push(t('itunes.releaseDate'), song.releaseDate, patch.releaseDate);
  push(t('itunes.genre'), song.genre, patch.genre);
  push(t('itunes.fieldTrackNumber'), song.trackNumber, patch.trackNumber);
  return rows;
});

async function confirmApply() {
  const song = props.song;
  const cand = selected.value;
  if (!song || !cand || applying.value) return;
  applying.value = true;
  echoSystem.haptic('medium');
  try {
    const patch = buildItunesMetaPatch(song, cand, {
      overwrite: overwrite.value,
      artistEnglishName: englishName.value || undefined,
    });
    let coverDataUrl: string | undefined;
    let coverFailed = false;
    if (alsoCover.value && cand.artworkUrlHiRes) {
      try {
        coverDataUrl = await downloadArtworkDataUrl(cand.artworkUrlHiRes);
      } catch {
        coverFailed = true;
      }
    }
    const record = await saveItunesMetaOverride(song, {
      ...patch,
      coverDataUrl,
      coverSourceUrl: coverDataUrl ? cand.artworkUrlHiRes : undefined,
    });
    // 立即套用到目前歌曲物件與佇列 / 最近播放 / 本地收藏中的同一首。
    const keys = new Set(itunesMetaKeysOf(song));
    const applyTo = (list: Song[]) => {
      for (const item of list) {
        if (itunesMetaKeysOf(item).some((k) => keys.has(k))) {
          applyItunesMetaToSong(item, record);
        }
      }
    };
    applyItunesMetaToSong(song, record);
    applyTo(player.queue);
    applyTo(player.recentPlays);
    applyTo(player.localFavorites);
    emit('close');
    if (coverFailed) {
      ui.showToast(t('itunes.coverFailed'), 3600);
    } else if (coverDataUrl) {
      ui.showToast(t('itunes.coverAppliedToCache'), 4200);
    } else {
      ui.showToast(t('itunes.metaApplied'));
    }
  } catch (e) {
    errorText.value = errorMessage(e);
  } finally {
    applying.value = false;
  }
}

watch(
  () => props.song,
  (song) => {
    if (song) void loadCandidates(song);
  },
);
</script>

<template>
  <Transition name="lg-modal" appear>
    <div v-if="song" class="fixed inset-0 z-[90] flex flex-col justify-end lg-scrim" @click="emit('close')">
      <div class="lg-sheet-slide" @click.stop>
        <div
          class="lg-sheet-panel rounded-t-[28px] px-4 pt-3 pb-[calc(var(--safe-bottom)+18px)] max-h-[82vh] flex flex-col overflow-hidden"
          data-itunes-meta-sheet
        >
          <div class="w-11 h-1.5 rounded-full bg-[var(--text-tertiary)]/55 mx-auto shrink-0" />
          <div class="flex items-center gap-3 px-1 py-3 am-hairline-b shrink-0">
            <div class="min-w-0 flex-1">
              <div class="text-[16px] font-bold text-[var(--text-primary)] truncate">{{ t('itunes.metaSheetTitle') }}</div>
              <div class="text-[12.5px] text-[var(--text-secondary)] truncate mt-0.5">
                {{ song.title }} · {{ formatArtistDisplayName(song.artist, song.artistEnglishName) }}
              </div>
            </div>
            <button
              type="button"
              class="w-8 h-8 rounded-full bg-[var(--bg-subtle)] border-0 flex items-center justify-center text-[var(--text-secondary)] am-tap shrink-0"
              :aria-label="t('common.close')"
              @click="emit('close')"
            >
              <Icon :icon="iconX" class="w-4 h-4" />
            </button>
          </div>

          <div class="flex-1 am-scroll py-3 space-y-3">
            <p class="text-[12.5px] leading-relaxed text-[var(--text-secondary)] m-0">{{ t('itunes.metaSheetDesc') }}</p>

            <div v-if="loading" class="py-10 text-center text-[14px] text-[var(--text-secondary)]">
              {{ t('itunes.searchingCandidates') }}
            </div>
            <div v-else-if="errorText" class="py-10 text-center text-[14px] text-[var(--text-secondary)]">{{ errorText }}</div>
            <div v-else-if="!candidates.length" class="py-10 text-center text-[14px] text-[var(--text-secondary)]">
              {{ t('itunes.noCandidates') }}
            </div>

            <template v-else>
              <div class="rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] overflow-hidden divide-y divide-[var(--hairline)] shadow-xs">
                <button
                  v-for="cand in candidates"
                  :key="cand.track.trackId"
                  type="button"
                  class="w-full px-3 py-2.5 bg-transparent border-0 flex items-center gap-3 text-left am-tap"
                  :data-itunes-candidate="cand.track.trackId"
                  @click="selectCandidate(cand.track)"
                >
                  <div class="w-11 h-11 rounded-[8px] overflow-hidden bg-[var(--bg-subtle)] shrink-0 flex items-center justify-center">
                    <img v-if="cand.track.artworkUrl" :src="cand.track.artworkUrl" :alt="cand.track.trackName" class="w-full h-full object-cover" loading="lazy" />
                    <Icon v-else :icon="iconMusic" class="w-4.5 h-4.5 text-[var(--text-tertiary)]" />
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="text-[14.5px] font-semibold truncate text-[var(--text-primary)]">{{ cand.track.trackName }}</div>
                    <div class="text-[12px] text-[var(--text-secondary)] truncate">
                      {{ cand.track.artistName }}<template v-if="cand.track.collectionName"> · {{ cand.track.collectionName }}</template>
                    </div>
                    <div class="text-[11.5px] text-[var(--text-tertiary)] truncate tabular-nums">
                      <template v-if="cand.track.releaseDate">{{ cand.track.releaseDate }} · </template>
                      <template v-if="cand.track.genre">{{ cand.track.genre }} · </template>
                      {{ t('itunes.matchScore', { score: cand.score }) }}
                      <template v-if="cand.track.durationSec"> · {{ formatDuration(cand.track.durationSec) }}</template>
                    </div>
                  </div>
                  <span
                    v-if="selectedId === cand.track.trackId"
                    class="w-6 h-6 rounded-full am-accent-bg text-[var(--accent-fg)] flex items-center justify-center shrink-0"
                  >
                    <Icon :icon="iconCheck" class="w-3.5 h-3.5" />
                  </span>
                </button>
              </div>

              <div v-if="selected" class="rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] px-4 py-3 shadow-xs space-y-2.5">
                <div class="flex items-center gap-3">
                  <div class="w-16 h-16 rounded-[10px] overflow-hidden bg-[var(--bg-subtle)] shrink-0 flex items-center justify-center">
                    <img v-if="selected.artworkUrlHiRes" :src="selected.artworkUrlHiRes" :alt="selected.trackName" class="w-full h-full object-cover" />
                    <Icon v-else :icon="iconDisc" class="w-7 h-7 text-[var(--text-tertiary)]" />
                  </div>
                  <div class="min-w-0 text-[12.5px] text-[var(--text-secondary)] space-y-0.5">
                    <div v-if="selected.releaseDate" class="tabular-nums">{{ t('itunes.releaseDate') }}：{{ selected.releaseDate }}</div>
                    <div v-if="selected.genre">{{ t('itunes.genre') }}：{{ selected.genre }}</div>
                    <div v-if="selected.trackNumber" class="tabular-nums">
                      {{ t('itunes.fieldTrackNumber') }}：{{ selected.trackNumber }}<template v-if="selected.trackCount"> / {{ selected.trackCount }}</template>
                    </div>
                  </div>
                </div>
                <div v-if="previewRows.length" class="divide-y divide-[var(--hairline)]">
                  <div v-for="row in previewRows" :key="row.label" class="flex items-baseline gap-2 py-1.5 text-[12.5px]">
                    <span class="w-20 shrink-0 font-semibold text-[var(--text-primary)]">{{ row.label }}</span>
                    <span class="min-w-0 truncate text-[var(--text-tertiary)] line-through">{{ row.from || '—' }}</span>
                    <span class="shrink-0 text-[var(--text-tertiary)]">→</span>
                    <span class="min-w-0 truncate font-medium text-[var(--text-primary)]">{{ row.to }}</span>
                  </div>
                </div>
                <label class="flex items-center gap-2.5 text-[13px] text-[var(--text-primary)] am-tap">
                  <input v-model="alsoCover" type="checkbox" class="ios-switch shrink-0" data-itunes-also-cover />
                  <span>{{ t('itunes.alsoApplyCover') }}</span>
                </label>
                <label class="flex items-center gap-2.5 text-[13px] text-[var(--text-primary)] am-tap">
                  <input v-model="overwrite" type="checkbox" class="ios-switch shrink-0" data-itunes-overwrite />
                  <span>{{ t('itunes.overwriteExisting') }}</span>
                </label>
              </div>

              <p class="text-[11px] text-[var(--text-tertiary)] m-0">{{ t('itunes.sourceNote') }}</p>
            </template>
          </div>

          <button
            v-if="selected && !loading"
            type="button"
            class="h-12 rounded-full am-accent-bg text-[var(--accent-fg)] text-[15px] font-semibold border-0 shrink-0 am-tap disabled:opacity-50"
            :disabled="applying"
            data-itunes-confirm-apply
            @click="confirmApply"
          >
            {{ applying ? t('itunes.applying') : t('itunes.confirmApply') }}
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>
