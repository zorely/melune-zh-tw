import type { IconifyIcon } from '@iconify/vue';
import iconCalendarCheck from '@iconify/icons-tabler/calendar-check';
import iconUsersGroup from '@iconify/icons-tabler/users-group';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconMusic from '@iconify/icons-tabler/music';
import iconWaveSine from '@iconify/icons-tabler/wave-sine';
import iconPuzzle from '@iconify/icons-tabler/puzzle';
import iconTool from '@iconify/icons-tabler/tool';
import iconMoon from '@iconify/icons-tabler/moon';
import iconWand from '@iconify/icons-tabler/wand';
import iconPlaylistAdd from '@iconify/icons-tabler/playlist-add';
import iconLayoutGrid from '@iconify/icons-tabler/layout-grid';
import iconDownload from '@iconify/icons-tabler/download';
import iconDevices from '@iconify/icons-tabler/devices';
import iconMicrophone2 from '@iconify/icons-tabler/microphone-2';
import type { MelunePermission, MelunePluginManifest } from './types';

export interface PluginVisualIdentity {
  icon: IconifyIcon;
  gradientClass: string;
  /** Chromium 80+ rock-solid inline linear-gradient (never depends on Tailwind v4 `in oklab`) */
  gradientStyle: string;
  /** Solid hex fallback guaranteeing white foreground icon contrast on any Android WebView */
  fallbackBg: string;
  categoryLabel: string;
}

export function pluginVisualSurfaceStyle(visual?: Pick<PluginVisualIdentity, 'gradientStyle' | 'fallbackBg'> | null): Record<string, string> {
  const bg = visual?.fallbackBg || '#3456be';
  const grad = visual?.gradientStyle || 'linear-gradient(135deg, #3456be 0%, #5d82ff 100%)';
  return {
    backgroundColor: bg,
    backgroundImage: grad,
  };
}

function makeVisual(
  icon: IconifyIcon,
  fromHex: string,
  toHex: string,
  categoryLabel: string,
): PluginVisualIdentity {
  return {
    icon,
    gradientClass: `from-[${fromHex}] to-[${toHex}]`,
    gradientStyle: `linear-gradient(135deg, ${fromHex} 0%, ${toHex} 100%)`,
    fallbackBg: fromHex,
    categoryLabel,
  };
}

export function resolvePluginVisual(manifest: Pick<MelunePluginManifest, 'icon' | 'category'>): PluginVisualIdentity {
  const iconKey = String(manifest.icon || '').toLowerCase();
  const cat = manifest.category || 'utility';

  if (iconKey === 'layout-grid' || iconKey === 'mosaic') {
    return makeVisual(iconLayoutGrid, '#6366f1', '#ec4899', '視覺舞台');
  }
  if (iconKey === 'calendar-check') {
    return makeVisual(iconCalendarCheck, '#3456be', '#5d82ff', '帳號工具');
  }
  if (iconKey === 'users-group') {
    return makeVisual(iconUsersGroup, '#ff6b4a', '#ff375f', '帳號工具');
  }
  if (iconKey === 'microphone' || iconKey === 'karaoke') {
    return makeVisual(iconMicrophone2, '#f43f5e', '#fb7185', '音訊伴唱');
  }
  if (iconKey === 'download') {
    return makeVisual(iconDownload, '#0ea5e9', '#6366f1', '實用工具');
  }
  if (iconKey === 'devices' || iconKey === 'connect') {
    return makeVisual(iconDevices, '#007aff', '#5856d6', '多端互聯');
  }
  if (iconKey === 'playlist-add') {
    return makeVisual(iconPlaylistAdd, '#fa243c', '#ff6b4a', '實用工具');
  }
  if (iconKey === 'moon') {
    return makeVisual(iconMoon, '#312e81', '#6366f1', '實用工具');
  }
  if (iconKey === 'wand' || cat === 'lyrics') {
    return makeVisual(iconKey === 'wand' ? iconWand : iconSparkles, '#8b5cf6', '#ec4899', '歌詞增強');
  }
  if (iconKey === 'netease' || iconKey === 'cloud') {
    return makeVisual(iconMusic, '#e60026', '#ff4b6e', '網易雲源');
  }
  if (iconKey === 'qqmusic' || iconKey === 'qq') {
    return makeVisual(iconMusic, '#12b76a', '#2dd4bf', 'QQ 音樂源');
  }
  if (iconKey === 'qishui' || iconKey === 'soda') {
    return makeVisual(iconSparkles, '#06b6d4', '#2563eb', '汽水音樂源');
  }
  if (iconKey === 'sparkles' || iconKey === 'wave-sine' || iconKey === 'music' || cat === 'audio') {
    return makeVisual(
      iconKey === 'wave-sine' ? iconWaveSine : iconKey === 'music' ? iconMusic : iconSparkles,
      '#0ea5e9',
      '#3456be',
      '音訊擴充套件',
    );
  }
  if (cat === 'account') {
    return makeVisual(iconUsersGroup, '#3456be', '#6366f1', '帳號工具');
  }
  return makeVisual(iconKey === 'tool' ? iconTool : iconPuzzle, '#10b981', '#0d9488', '實用工具');
}

export const PLUGIN_CATEGORIES = [
  { id: 'all' as const, labelKey: 'plugins.cat.all' as const },
  { id: 'account' as const, labelKey: 'plugins.cat.account' as const },
  { id: 'audio' as const, labelKey: 'plugins.cat.audio' as const },
  { id: 'lyrics' as const, labelKey: 'plugins.cat.lyrics' as const },
  { id: 'utility' as const, labelKey: 'plugins.cat.utility' as const },
] as const;

export const PLUGIN_PERMISSION_META: Record<MelunePermission, { label: string; desc: string }> = {
  storage: { label: '隔離本地儲存', desc: '僅可讀寫該擴充套件專屬沙盒配置，無法讀取帳號憑證' },
  network: { label: 'HTTPS 網路請求', desc: '允許通過應用網路層訪問外部公開介面' },
  'kugou.api': { label: '曲庫介面呼叫', desc: '允許呼叫白名單曲庫與活動查詢介面' },
  'kugou.auth': { label: '帳號摘要與代簽', desc: '讀取當前帳號暱稱/狀態並由宿主安全代理呼叫（不暴露明文 Token）' },
  'kugou.playlist': { label: '雲端播放清單讀寫', desc: '允許查詢播放清單、新建播放清單及批次寫入曲目（由宿主統一代理同步）' },
  'audio.resolver': { label: '音訊源解析擴充套件', desc: '提供備用候選音源檢索與單曲鎖定能力' },
  'audio.dsp': { label: '即時音訊處理（伴唱）', desc: '允許調節宿主播放器 DSP 分頻伴唱/人聲抑制引數，停用外掛即刻恢復原聲' },
  'lyric.filter': { label: '歌詞淨化過濾', desc: '在展示前對歌詞文本執行過濾或排版增強' },
  'lyric.style': { label: '歌詞視覺預設擴充套件', desc: '向宿主播放器註冊聲明式歌詞排版樣式與視覺引數（零原始 HTML 注入）' },
  'landscape.stage': { label: '橫屏舞台擴充套件', desc: '向橫屏播放器註冊聲明式 120Hz 畫布舞台模式（僅限預設，安全隔離）' },
  'ui.panel': { label: '擴充套件控制面板', desc: '在擴充套件中心展示聲明式控制卡片（禁止原始 HTML 注入）' },
  'lifecycle.launch': { label: '啟動與登入事件', desc: '允許按擴充套件內使用者開關響應應用啟動或登入完成事件' },
  'player.control': { label: '播放控制與佇列', desc: '允許讀取播放狀態、定時暫停或直接播放擴充套件匯入的曲目佇列' },
  'media.local': { label: '本機音訊只讀掃描', desc: '僅通過系統 MediaStore 只讀掃描本機音訊並本地播放，絕不修改或刪除檔案' },
  'media.download': { label: '本地音樂儲存與下載', desc: '僅將使用者主動點擊下載的音訊與歌詞儲存至 Music/MIYIN 或使用者自選的 SAF 目錄' },
  'device.connect': { label: '多端區域網接力與雲同步', desc: '允許開啟本機區域網發現、手機遙控與 WebDAV 聽歌檔案同步，停用外掛即完全休眠埠' },
};
