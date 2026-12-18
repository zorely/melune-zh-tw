/**
 * 「抓動態封面」共用動作（v2.8.1 第 19 條）：專輯頁與歌曲操作
 * 選單共用忙碌狀態與結果提示。只在使用者主動點擊時連線；
 * 抓不到／失敗一律提示退回靜態封面，不露 raw 錯誤。
 */
import { ref } from 'vue';
import { useI18n } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import {
  AnimatedArtworkError,
  fetchAndCacheAnimatedArtwork,
} from '@/services/animatedArtwork/animatedArtwork';

export function useAnimatedArtworkFetch() {
  const { t } = useI18n();
  const ui = useUiStore();
  const fetchingArtwork = ref(false);

  async function fetchAnimatedArtworkFor(artist: string, album: string): Promise<boolean> {
    if (fetchingArtwork.value) return false;
    if (!String(artist || '').trim() || !String(album || '').trim()) {
      ui.showToast(t('animatedArtwork.needArtistAlbum'), 3000);
      return false;
    }
    fetchingArtwork.value = true;
    ui.showToast(t('animatedArtwork.fetching'));
    try {
      await fetchAndCacheAnimatedArtwork(artist, album);
      ui.showToast(t('animatedArtwork.success'), 3000);
      return true;
    } catch (e) {
      const code = e instanceof AnimatedArtworkError ? e.code : 'download';
      if (code === 'not-found') ui.showToast(t('animatedArtwork.notFound'), 3200);
      else if (code === 'unsupported') ui.showToast(t('animatedArtwork.unsupported'), 3200);
      else if (code === 'empty-query') ui.showToast(t('animatedArtwork.needArtistAlbum'), 3000);
      else ui.showToast(t('animatedArtwork.failed'), 3200);
      return false;
    } finally {
      fetchingArtwork.value = false;
    }
  }

  return { fetchingArtwork, fetchAnimatedArtworkFor };
}
