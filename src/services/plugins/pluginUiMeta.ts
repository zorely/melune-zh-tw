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
    return makeVisual(iconLayoutGrid, '#6366f1', '#ec4899', '视觉舞台');
  }
  if (iconKey === 'calendar-check') {
    return makeVisual(iconCalendarCheck, '#3456be', '#5d82ff', '账号工具');
  }
  if (iconKey === 'users-group') {
    return makeVisual(iconUsersGroup, '#ff6b4a', '#ff375f', '账号工具');
  }
  if (iconKey === 'microphone' || iconKey === 'karaoke') {
    return makeVisual(iconMicrophone2, '#f43f5e', '#fb7185', '音频伴唱');
  }
  if (iconKey === 'download') {
    return makeVisual(iconDownload, '#0ea5e9', '#6366f1', '实用工具');
  }
  if (iconKey === 'devices' || iconKey === 'connect') {
    return makeVisual(iconDevices, '#007aff', '#5856d6', '多端互联');
  }
  if (iconKey === 'playlist-add') {
    return makeVisual(iconPlaylistAdd, '#fa243c', '#ff6b4a', '实用工具');
  }
  if (iconKey === 'moon') {
    return makeVisual(iconMoon, '#312e81', '#6366f1', '实用工具');
  }
  if (iconKey === 'wand' || cat === 'lyrics') {
    return makeVisual(iconKey === 'wand' ? iconWand : iconSparkles, '#8b5cf6', '#ec4899', '歌词增强');
  }
  if (iconKey === 'netease' || iconKey === 'cloud') {
    return makeVisual(iconMusic, '#e60026', '#ff4b6e', '网易云源');
  }
  if (iconKey === 'qqmusic' || iconKey === 'qq') {
    return makeVisual(iconMusic, '#12b76a', '#2dd4bf', 'QQ 音乐源');
  }
  if (iconKey === 'qishui' || iconKey === 'soda') {
    return makeVisual(iconSparkles, '#06b6d4', '#2563eb', '汽水音乐源');
  }
  if (iconKey === 'sparkles' || iconKey === 'wave-sine' || iconKey === 'music' || cat === 'audio') {
    return makeVisual(
      iconKey === 'wave-sine' ? iconWaveSine : iconKey === 'music' ? iconMusic : iconSparkles,
      '#0ea5e9',
      '#3456be',
      '音频扩展',
    );
  }
  if (cat === 'account') {
    return makeVisual(iconUsersGroup, '#3456be', '#6366f1', '账号工具');
  }
  return makeVisual(iconKey === 'tool' ? iconTool : iconPuzzle, '#10b981', '#0d9488', '实用工具');
}

export const PLUGIN_CATEGORIES = [
  { id: 'all' as const, labelKey: 'plugins.cat.all' as const },
  { id: 'account' as const, labelKey: 'plugins.cat.account' as const },
  { id: 'audio' as const, labelKey: 'plugins.cat.audio' as const },
  { id: 'lyrics' as const, labelKey: 'plugins.cat.lyrics' as const },
  { id: 'utility' as const, labelKey: 'plugins.cat.utility' as const },
] as const;

export const PLUGIN_PERMISSION_META: Record<MelunePermission, { label: string; desc: string }> = {
  storage: { label: '隔离本地存储', desc: '仅可读写该扩展专属沙盒配置，无法读取账号凭证' },
  network: { label: 'HTTPS 网络请求', desc: '允许通过应用网络层访问外部公开接口' },
  'kugou.api': { label: '曲库接口调用', desc: '允许调用白名单曲库与活动查询接口' },
  'kugou.auth': { label: '账号摘要与代签', desc: '读取当前账号昵称/状态并由宿主安全代理调用（不暴露明文 Token）' },
  'kugou.playlist': { label: '云端歌单读写', desc: '允许查询歌单、新建歌单及批量写入曲目（由宿主统一代理同步）' },
  'audio.resolver': { label: '音频源解析扩展', desc: '提供备用候选音源检索与单曲锁定能力' },
  'audio.dsp': { label: '实时音频处理（伴唱）', desc: '允许调节宿主播放器 DSP 分频伴唱/人声抑制参数，停用插件即刻恢复原声' },
  'lyric.filter': { label: '歌词净化过滤', desc: '在展示前对歌词文本执行过滤或排版增强' },
  'lyric.style': { label: '歌词视觉预设扩展', desc: '向宿主播放器注册声明式歌词排版样式与视觉参数（零原始 HTML 注入）' },
  'landscape.stage': { label: '横屏舞台扩展', desc: '向横屏播放器注册声明式 120Hz 画布舞台模式（仅限预设，安全隔离）' },
  'ui.panel': { label: '扩展控制面板', desc: '在扩展中心展示声明式控制卡片（禁止原始 HTML 注入）' },
  'lifecycle.launch': { label: '启动与登录事件', desc: '允许按扩展内用户开关响应应用启动或登录完成事件' },
  'player.control': { label: '播放控制与队列', desc: '允许读取播放状态、定时暂停或直接播放扩展导入的曲目队列' },
  'media.local': { label: '本机音频只读扫描', desc: '仅通过系统 MediaStore 只读扫描本机音频并本地播放，绝不修改或删除文件' },
  'media.download': { label: '本地音乐保存与下载', desc: '仅将用户主动点选下载的音频与歌词保存至 Music/MIYIN 或用户自选的 SAF 目录' },
  'device.connect': { label: '多端局域网接力与云同步', desc: '允许开启本机局域网发现、手机遥控与 WebDAV 听歌档案同步，停用插件即完全休眠端口' },
};
