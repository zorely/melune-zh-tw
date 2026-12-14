import { nativeHttpRequest } from '@/native/echoHttp';
import { echoSystem, type UpdateDownloadCandidate } from '@/native/echoSystem';
import { isDesktopRuntime, isDesktopUiMode } from '@/platform/runtime';
import type { UpdateChannel, UpdateMirrorMode } from '@/stores/settings';
export type { UpdateChannel };

export type UpdatePlatform = 'android' | 'desktop';

// zh-TW fork: update checks point at this fork so upstream releases cannot overwrite the Traditional Chinese build.
// Upstream project: https://github.com/HaydenXue/puretone (author Hayden Xue, GPL-3.0).
export const APP_REPO = 'zorely/melune-zh-tw';
export const APP_REPO_URL = `https://github.com/${APP_REPO}`;
export const APP_RELEASES_URL = `${APP_REPO_URL}/releases`;
export const APP_AUTHOR = 'HaydenXue';
export const FALLBACK_APP_VERSION = '2.8.3';

const LAST_CHECK_KEY = 'update.lastCheckAt.v1';
const SKIPPED_VERSION_KEY = 'update.skippedVersion.v1';

const UPDATES_RAW_STABLE_MANIFEST_URL = `https://raw.githubusercontent.com/${APP_REPO}/updates/latest.json`;
const UPDATES_RAW_BETA_MANIFEST_URL = `https://raw.githubusercontent.com/${APP_REPO}/updates/beta.json`;
const UPDATES_RAW_DESKTOP_STABLE_MANIFEST_URL = `https://raw.githubusercontent.com/${APP_REPO}/updates/desktop-latest.json`;
const UPDATES_RAW_DESKTOP_BETA_MANIFEST_URL = `https://raw.githubusercontent.com/${APP_REPO}/updates/desktop-beta.json`;
const GITHUB_RELEASES_LATEST_API = `https://api.github.com/repos/${APP_REPO}/releases/latest`;
const GITHUB_RELEASES_LIST_API = `https://api.github.com/repos/${APP_REPO}/releases?per_page=10`;

export interface MirrorNode {
  id: string;
  label: string;
  prefix: string;
}

export const BUILTIN_CHINA_MIRRORS: readonly MirrorNode[] = [
  { id: 'ghfast', label: '国内加速 · ghfast', prefix: 'https://ghfast.top/' },
  { id: 'ghproxy', label: '国内加速 · gh-proxy', prefix: 'https://gh-proxy.com/' },
  { id: 'akams', label: '国内加速 · akams', prefix: 'https://github.akams.cn/' },
  { id: 'ghproxynet', label: '国内加速 · ghproxy', prefix: 'https://ghproxy.net/' },
] as const;

const JSDELIVR_STABLE_MANIFEST_NODES: readonly UpdateDownloadCandidate[] = [
  { label: 'CDN · fastly', url: `https://fastly.jsdelivr.net/gh/${APP_REPO}@updates/latest.json` },
  { label: 'CDN · jsDelivr', url: `https://cdn.jsdelivr.net/gh/${APP_REPO}@updates/latest.json` },
  { label: 'CDN · gcore', url: `https://gcore.jsdelivr.net/gh/${APP_REPO}@updates/latest.json` },
] as const;

const JSDELIVR_BETA_MANIFEST_NODES: readonly UpdateDownloadCandidate[] = [
  { label: 'CDN · fastly (Beta)', url: `https://fastly.jsdelivr.net/gh/${APP_REPO}@updates/beta.json` },
  { label: 'CDN · jsDelivr (Beta)', url: `https://cdn.jsdelivr.net/gh/${APP_REPO}@updates/beta.json` },
  { label: 'CDN · gcore (Beta)', url: `https://gcore.jsdelivr.net/gh/${APP_REPO}@updates/beta.json` },
] as const;

const JSDELIVR_DESKTOP_STABLE_MANIFEST_NODES: readonly UpdateDownloadCandidate[] = [
  { label: 'CDN · fastly (Desktop)', url: `https://fastly.jsdelivr.net/gh/${APP_REPO}@updates/desktop-latest.json` },
  { label: 'CDN · jsDelivr (Desktop)', url: `https://cdn.jsdelivr.net/gh/${APP_REPO}@updates/desktop-latest.json` },
  { label: 'CDN · gcore (Desktop)', url: `https://gcore.jsdelivr.net/gh/${APP_REPO}@updates/desktop-latest.json` },
] as const;

const JSDELIVR_DESKTOP_BETA_MANIFEST_NODES: readonly UpdateDownloadCandidate[] = [
  { label: 'CDN · fastly (Desktop Beta)', url: `https://fastly.jsdelivr.net/gh/${APP_REPO}@updates/desktop-beta.json` },
  { label: 'CDN · jsDelivr (Desktop Beta)', url: `https://cdn.jsdelivr.net/gh/${APP_REPO}@updates/desktop-beta.json` },
  { label: 'CDN · gcore (Desktop Beta)', url: `https://gcore.jsdelivr.net/gh/${APP_REPO}@updates/desktop-beta.json` },
] as const;

export function resolveUpdatePlatform(explicit?: UpdatePlatform): UpdatePlatform {
  if (explicit === 'android' || explicit === 'desktop') return explicit;
  return isDesktopRuntime() || isDesktopUiMode() ? 'desktop' : 'android';
}

export interface ReleaseUpdateInfo {
  latestVersion: string;
  currentVersion: string;
  hasUpdate: boolean;
  channel: UpdateChannel;
  platform?: UpdatePlatform;
  isPrerelease: boolean;
  title: string;
  releaseNotes: string;
  publishedAt: string;
  htmlUrl: string;
  apkUrl: string;
  apkFileName: string;
  apkSizeBytes: number;
  apkSha256?: string;
  downloadCandidates: UpdateDownloadCandidate[];
  checkedVia?: string;
}

export interface LatestManifestPayload {
  version: string;
  tag?: string;
  platform?: UpdatePlatform;
  channel?: UpdateChannel;
  prerelease?: boolean;
  title?: string;
  releaseNotes?: string;
  publishedAt?: string;
  htmlUrl?: string;
  apkFileName?: string;
  apkSizeBytes?: number;
  apkSha256?: string;
  githubDownloadUrl?: string;
}

export function normalizeMirrorPrefix(raw?: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  // Strictly enforce HTTPS for update mirrors (never permit cleartext HTTP MITM downgrade)
  if (!/^https:\/\//i.test(trimmed)) return '';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

export function wrapWithMirrorPrefix(prefix: string, targetUrl: string): string {
  const cleanPrefix = normalizeMirrorPrefix(prefix);
  if (!cleanPrefix || !targetUrl) return targetUrl;
  return `${cleanPrefix}${targetUrl}`;
}

export function isPrereleaseVersion(version: string): boolean {
  const clean = String(version || '').trim().replace(/^v/i, '');
  return /^\d+\.\d+\.\d+-[0-9A-Za-z.-]+/.test(clean);
}

export function normalizeSemver(version: string): [number, number, number] {
  const clean = String(version || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[-+]/)[0];
  const parts = clean.split('.').map((p) => Number.parseInt(p, 10) || 0);
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function extractPrereleaseParts(version: string): string[] {
  const clean = String(version || '')
    .trim()
    .replace(/^v/i, '')
    .split('+')[0];
  const dashIdx = clean.indexOf('-');
  if (dashIdx < 0) return [];
  return clean
    .slice(dashIdx + 1)
    .split('.')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Full SemVer 2.0 comparison including pre-release ordering:
 * `2.6.0 > 2.6.0-rc.1 > 2.6.0-beta.2 > 2.6.0-beta.1 > 2.5.5`.
 * Returns > 0 if `a > b`, 0 if equal, < 0 if `a < b`.
 */
export function compareSemver(a: string, b: string): number {
  const pa = normalizeSemver(a);
  const pb = normalizeSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  const preA = extractPrereleaseParts(a);
  const preB = extractPrereleaseParts(b);
  if (preA.length === 0 && preB.length === 0) return 0;
  if (preA.length === 0) return 1;
  if (preB.length === 0) return -1;
  const maxLen = Math.max(preA.length, preB.length);
  for (let i = 0; i < maxLen; i += 1) {
    const ia = preA[i];
    const ib = preB[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const numA = /^\d+$/.test(ia) ? Number.parseInt(ia, 10) : null;
    const numB = /^\d+$/.test(ib) ? Number.parseInt(ib, 10) : null;
    if (numA !== null && numB !== null) {
      if (numA !== numB) return numA - numB;
    } else if (numA !== null) {
      return -1;
    } else if (numB !== null) {
      return 1;
    } else {
      const cmp = ia.localeCompare(ib);
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

export function pickReleaseApkAsset(
  assets: Array<{ name?: string; browser_download_url?: string; size?: number; digest?: string }>,
): { url: string; fileName: string; sizeBytes: number; sha256?: string } | null {
  if (!Array.isArray(assets) || !assets.length) return null;
  const apks = assets.filter(
    (a) => typeof a?.browser_download_url === 'string' && /\.apk$/i.test(String(a?.name || '')),
  );
  if (!apks.length) return null;
  const preferred =
    apks.find((a) => /release/i.test(String(a.name || ''))) ||
    apks.find((a) => /melune|puretone/i.test(String(a.name || ''))) ||
    apks[0];
  const rawDigest = String(preferred.digest || '').trim();
  const shaMatch = rawDigest.match(/^(?:sha256:)?([0-9a-f]{64})$/i);
  return {
    url: String(preferred.browser_download_url || ''),
    fileName: String(preferred.name || 'MELUNE-update.apk'),
    sizeBytes: Number(preferred.size || 0),
    sha256: shaMatch ? shaMatch[1].toLowerCase() : undefined,
  };
}

export function buildManifestCandidateUrls(
  mode: UpdateMirrorMode = 'auto',
  customMirror = '',
  channel: UpdateChannel = 'stable',
  platform: UpdatePlatform = 'android',
): Array<{ url: string; label: string; kind: 'manifest' | 'github-api' | 'github-releases-list' }> {
  const out: Array<{ url: string; label: string; kind: 'manifest' | 'github-api' | 'github-releases-list' }> = [];
  const seen = new Set<string>();
  const push = (url: string, label: string, kind: 'manifest' | 'github-api' | 'github-releases-list') => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, label, kind });
  };

  const isBeta = channel === 'beta';
  const customPrefix = normalizeMirrorPrefix(customMirror);

  if (platform === 'desktop') {
    const rawDesktopUrl = isBeta ? UPDATES_RAW_DESKTOP_BETA_MANIFEST_URL : UPDATES_RAW_DESKTOP_STABLE_MANIFEST_URL;
    const desktopCdnNodes = isBeta ? JSDELIVR_DESKTOP_BETA_MANIFEST_NODES : JSDELIVR_DESKTOP_STABLE_MANIFEST_NODES;

    if (customPrefix) {
      push(
        wrapWithMirrorPrefix(customPrefix, rawDesktopUrl),
        isBeta ? '自定义加速节点 (Desktop Beta)' : '自定义加速节点 (Desktop)',
        'manifest',
      );
    }
    if (mode !== 'direct') {
      for (const m of BUILTIN_CHINA_MIRRORS) {
        push(
          wrapWithMirrorPrefix(m.prefix, rawDesktopUrl),
          isBeta ? `${m.label} (Desktop Beta)` : `${m.label} (Desktop)`,
          'manifest',
        );
      }
      for (const cdn of desktopCdnNodes) {
        push(cdn.url, cdn.label, 'manifest');
      }
    }
    push(rawDesktopUrl, isBeta ? 'GitHub Raw 直连 (Desktop Beta)' : 'GitHub Raw 直连 (Desktop)', 'manifest');
    if (isBeta) {
      push(UPDATES_RAW_DESKTOP_STABLE_MANIFEST_URL, 'GitHub Raw 直连 (Desktop 稳定兜底)', 'manifest');
    }
    // Strictly NEVER fall back to Android latest.json / beta.json or GitHub .apk Releases API
    return out;
  }

  const rawManifestUrl = isBeta ? UPDATES_RAW_BETA_MANIFEST_URL : UPDATES_RAW_STABLE_MANIFEST_URL;
  const cdnNodes = isBeta ? JSDELIVR_BETA_MANIFEST_NODES : JSDELIVR_STABLE_MANIFEST_NODES;

  if (customPrefix) {
    push(wrapWithMirrorPrefix(customPrefix, rawManifestUrl), isBeta ? '自定义加速节点 (Beta)' : '自定义加速节点', 'manifest');
  }

  if (mode !== 'direct') {
    for (const m of BUILTIN_CHINA_MIRRORS) {
      push(wrapWithMirrorPrefix(m.prefix, rawManifestUrl), isBeta ? `${m.label} (Beta)` : m.label, 'manifest');
    }
    for (const cdn of cdnNodes) {
      push(cdn.url, cdn.label, 'manifest');
    }
  }

  push(rawManifestUrl, isBeta ? 'GitHub Raw 直连 (Beta)' : 'GitHub Raw 直连', 'manifest');
  if (isBeta) {
    push(GITHUB_RELEASES_LIST_API, 'GitHub Releases 直连 (Beta)', 'github-releases-list');
    // Graceful fallback to stable latest.json when beta.json has not yet been seeded
    push(UPDATES_RAW_STABLE_MANIFEST_URL, 'GitHub Raw 直连 (稳定兜底)', 'manifest');
  }
  push(GITHUB_RELEASES_LATEST_API, 'GitHub API 直连', 'github-api');
  return out;
}

export function buildApkDownloadCandidates(
  githubApkUrl: string,
  mode: UpdateMirrorMode = 'auto',
  customMirror = '',
  options: { apkSha256?: string; requireSha256ForMirrors?: boolean } = {},
): UpdateDownloadCandidate[] {
  const cleanUrl = String(githubApkUrl || '').trim();
  if (!cleanUrl || !/^https:\/\//i.test(cleanUrl)) return [];

  const out: UpdateDownloadCandidate[] = [];
  const seen = new Set<string>();
  const push = (url: string, label: string) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, label });
  };

  const isGithubHost = /^https:\/\/(?:github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)\//i.test(
    cleanUrl,
  );
  const hasValidSha256 = /^[0-9a-f]{64}$/i.test(String(options.apkSha256 || '').trim());
  const mirrorsAllowed = !options.requireSha256ForMirrors || hasValidSha256;
  const customPrefix = normalizeMirrorPrefix(customMirror);

  if (mirrorsAllowed && customPrefix && isGithubHost) {
    push(wrapWithMirrorPrefix(customPrefix, cleanUrl), '自定义加速节点');
  }
  if (mirrorsAllowed && mode !== 'direct' && isGithubHost) {
    for (const m of BUILTIN_CHINA_MIRRORS) {
      push(wrapWithMirrorPrefix(m.prefix, cleanUrl), m.label);
    }
  }
  push(cleanUrl, 'GitHub 直连');
  return out;
}

export function parseLatestManifestJson(
  rawBody: string,
  expectedPlatform?: UpdatePlatform,
): LatestManifestPayload | null {
  try {
    const data = JSON.parse(rawBody);
    if (!data || typeof data !== 'object') return null;
    const version = String(data.version ?? data.tag ?? '')
      .trim()
      .replace(/^v/i, '');
    if (!version || !/^\d+\.\d+\.\d+/.test(version)) return null;

    const declaredPlatform =
      data.platform === 'desktop' || data.platform === 'android'
        ? (data.platform as UpdatePlatform)
        : undefined;

    if (expectedPlatform === 'desktop') {
      if (declaredPlatform && declaredPlatform !== 'desktop') return null;
      const desktopFile = String(
        data.installerFileName ?? data.desktopFileName ?? data.fileName ?? data.apkFileName ?? '',
      ).trim();
      const desktopUrl = String(
        data.installerDownloadUrl ?? data.downloadUrl ?? data.githubDownloadUrl ?? '',
      ).trim();
      // Reject any Android APK payload from ever entering the desktop update channel
      if (/\.apk(\?.*)?$/i.test(desktopFile) || /\.apk(\?.*)?$/i.test(desktopUrl)) {
        return null;
      }
      const isDesktopArtifact =
        declaredPlatform === 'desktop' ||
        /\.(exe|msi|zip|dmg|appimage)$/i.test(desktopFile) ||
        /\.(exe|msi|zip|dmg|appimage)(\?.*)?$/i.test(desktopUrl);
      if (!isDesktopArtifact) return null;

      const shaRaw = String(data.installerSha256 ?? data.sha256 ?? data.apkSha256 ?? '')
        .trim()
        .toLowerCase();
      const resolvedFile = desktopFile || `MELUNE-v${version}-x64-setup.exe`;
      return {
        version,
        tag: String(data.tag || `v${version}`).trim(),
        platform: 'desktop',
        channel: data.channel === 'beta' ? 'beta' : 'stable',
        prerelease: typeof data.prerelease === 'boolean' ? data.prerelease : isPrereleaseVersion(version),
        title: String(data.title || `MELUNE Desktop v${version}`).trim(),
        releaseNotes: String(data.releaseNotes ?? data.notes ?? '').trim(),
        publishedAt: String(data.publishedAt || '').slice(0, 10),
        htmlUrl: String(data.htmlUrl || `${APP_RELEASES_URL}/tag/v${version}`).trim(),
        apkFileName: resolvedFile,
        apkSizeBytes: Number(data.installerSizeBytes ?? data.sizeBytes ?? data.apkSizeBytes ?? 0) || 0,
        apkSha256: /^[0-9a-f]{64}$/.test(shaRaw) ? shaRaw : undefined,
        githubDownloadUrl: String(
          desktopUrl || `${APP_REPO_URL}/releases/download/v${version}/${resolvedFile}`,
        ).trim(),
      };
    }

    const shaRaw = String(data.apkSha256 ?? data.sha256 ?? '').trim().toLowerCase();
    return {
      version,
      tag: String(data.tag || `v${version}`).trim(),
      platform: declaredPlatform || 'android',
      channel: data.channel === 'beta' ? 'beta' : 'stable',
      prerelease: typeof data.prerelease === 'boolean' ? data.prerelease : isPrereleaseVersion(version),
      title: String(data.title || `MELUNE v${version}`).trim(),
      releaseNotes: String(data.releaseNotes ?? data.notes ?? '').trim(),
      publishedAt: String(data.publishedAt || '').slice(0, 10),
      htmlUrl: String(data.htmlUrl || `${APP_RELEASES_URL}/tag/v${version}`).trim(),
      apkFileName: String(data.apkFileName || `MELUNE-v${version}-release.apk`).trim(),
      apkSizeBytes: Number(data.apkSizeBytes || 0) || 0,
      apkSha256: /^[0-9a-f]{64}$/.test(shaRaw) ? shaRaw : undefined,
      githubDownloadUrl: String(
        data.githubDownloadUrl ||
          `${APP_REPO_URL}/releases/download/v${version}/${String(data.apkFileName || `MELUNE-v${version}-release.apk`).trim()}`,
      ).trim(),
    };
  } catch {
    return null;
  }
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function getCurrentAppVersion(): Promise<string> {
  try {
    const flags = await echoSystem.getLaunchFlags();
    if (flags?.versionName) return flags.versionName;
  } catch {
    // ignore
  }
  return FALLBACK_APP_VERSION;
}

export function shouldPromptAutoUpdate(
  info: Pick<ReleaseUpdateInfo, 'hasUpdate' | 'latestVersion'> | null | undefined,
  skippedVersion = '',
): boolean {
  if (!info || !info.hasUpdate) return false;
  const latest = String(info.latestVersion || '').trim();
  const skipped = String(skippedVersion || '').trim();
  if (!latest) return false;
  return !skipped || skipped !== latest;
}

export async function checkForAppUpdate(
  options: {
    silent?: boolean;
    currentVersion?: string;
    mirrorMode?: UpdateMirrorMode;
    customMirror?: string;
    channel?: UpdateChannel;
    platform?: UpdatePlatform;
  } = {},
): Promise<ReleaseUpdateInfo | null> {
  const currentVersion = options.currentVersion || (await getCurrentAppVersion());
  const mirrorMode = options.mirrorMode || 'auto';
  const customMirror = options.customMirror || '';
  const channel: UpdateChannel = options.channel === 'beta' ? 'beta' : 'stable';
  const platform: UpdatePlatform = resolveUpdatePlatform(options.platform);

  const endpoints = buildManifestCandidateUrls(mirrorMode, customMirror, channel, platform);
  let resolvedInfo: ReleaseUpdateInfo | null = null;
  let lastStatus = 0;

  for (const ep of endpoints) {
    try {
      const res = await nativeHttpRequest({
        method: 'GET',
        url: ep.url,
        headers: {
          Accept: ep.kind === 'manifest' ? 'application/json' : 'application/vnd.github+json',
          'User-Agent': platform === 'desktop' ? `MELUNE-Desktop/${currentVersion}` : `MELUNE-Android/${currentVersion}`,
          'Cache-Control': 'no-cache',
        },
        connectTimeoutMs: 4500,
        readTimeoutMs: 6000,
      });

      lastStatus = res.status;
      if (res.status < 200 || res.status >= 300 || !res.body) {
        continue;
      }

      if (ep.kind === 'manifest') {
        const manifest = parseLatestManifestJson(res.body, platform);
        if (!manifest) continue;
        const latestVersion = manifest.version;
        const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
        const rawDownloadUrl = manifest.githubDownloadUrl || '';
        const downloadCandidates = buildApkDownloadCandidates(rawDownloadUrl, mirrorMode, customMirror, {
          apkSha256: manifest.apkSha256,
          requireSha256ForMirrors: true,
        });
        const isPre = Boolean(manifest.prerelease || isPrereleaseVersion(latestVersion));
        resolvedInfo = {
          latestVersion,
          currentVersion,
          hasUpdate,
          channel,
          platform,
          isPrerelease: isPre,
          title: manifest.title || (platform === 'desktop' ? `MELUNE Desktop v${latestVersion}` : `MELUNE v${latestVersion}`),
          releaseNotes: manifest.releaseNotes || '包含常规体验优化与问题修复。',
          publishedAt: manifest.publishedAt || '',
          htmlUrl: manifest.htmlUrl || APP_RELEASES_URL,
          apkUrl: downloadCandidates[0]?.url || rawDownloadUrl,
          apkFileName:
            manifest.apkFileName ||
            (platform === 'desktop' ? `MELUNE-v${latestVersion}-x64-setup.exe` : `MELUNE-v${latestVersion}-release.apk`),
          apkSizeBytes: manifest.apkSizeBytes || 0,
          apkSha256: manifest.apkSha256,
          downloadCandidates,
          checkedVia: ep.label,
        };
        break;
      } else if (platform === 'android') {
        const parsed = JSON.parse(res.body);
        const data =
          ep.kind === 'github-releases-list' && Array.isArray(parsed)
            ? parsed
                .filter((item: any) => item && !item.draft && String(item.tag_name || '').trim())
                .sort((a: any, b: any) =>
                  compareSemver(String(b.tag_name || ''), String(a.tag_name || '')),
                )[0]
            : parsed;
        if (!data || typeof data !== 'object') continue;
        const tagName = String(data?.tag_name || data?.name || currentVersion).trim();
        const latestVersion = tagName.replace(/^v/i, '');
        const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
        const apk = pickReleaseApkAsset(data?.assets || []);
        const rawApkUrl = apk?.url || '';
        const downloadCandidates = buildApkDownloadCandidates(rawApkUrl, mirrorMode, customMirror, {
          apkSha256: apk?.sha256,
          requireSha256ForMirrors: true,
        });
        const isPre = Boolean(data?.prerelease || isPrereleaseVersion(latestVersion));
        resolvedInfo = {
          latestVersion,
          currentVersion,
          hasUpdate,
          channel,
          platform: 'android',
          isPrerelease: isPre,
          title: String(data?.name || `MELUNE v${latestVersion}`),
          releaseNotes: String(data?.body || '包含常规体验优化与问题修复。').trim(),
          publishedAt: String(data?.published_at || '').slice(0, 10),
          htmlUrl: String(data?.html_url || APP_RELEASES_URL),
          apkUrl: downloadCandidates[0]?.url || rawApkUrl,
          apkFileName: apk?.fileName || `MELUNE-v${latestVersion}-release.apk`,
          apkSizeBytes: apk?.sizeBytes || 0,
          apkSha256: apk?.sha256,
          downloadCandidates,
          checkedVia: ep.label,
        };
        break;
      }
    } catch {
      // Automatically fail over to next Mainland mirror / CDN / direct endpoint
    }
  }

  if (!resolvedInfo) {
    // Desktop channel is physically isolated from Android APK releases:
    // if desktop-latest.json / desktop-beta.json is not published yet, stay gracefully up-to-date.
    if (platform === 'desktop') {
      await echoSystem.kvSetJson(LAST_CHECK_KEY, Date.now()).catch(() => {});
      if (options.silent) return null;
      return {
        latestVersion: currentVersion,
        currentVersion,
        hasUpdate: false,
        channel,
        platform: 'desktop',
        isPrerelease: isPrereleaseVersion(currentVersion),
        title: `MELUNE Desktop v${currentVersion}`,
        releaseNotes: '当前为最新本地桌面版本，PC 端更新通道已与 Android APK 独立隔离。',
        publishedAt: '',
        htmlUrl: APP_RELEASES_URL,
        apkUrl: '',
        apkFileName: '',
        apkSizeBytes: 0,
        downloadCandidates: [],
        checkedVia: '桌面端独立更新通道（本地模式）',
      };
    }

    throw new Error(
      lastStatus > 0
        ? `全部更新节点暂不可达（HTTP ${lastStatus}），请稍后重试或配置自定义镜像`
        : '网络连接超时，请在「偏好设置 → 更新线路」配置自定义镜像或稍后重试',
    );
  }

  await echoSystem.kvSetJson(LAST_CHECK_KEY, Date.now());

  if (options.silent) {
    const skipped = await echoSystem.kvGetJson<string>(SKIPPED_VERSION_KEY, '');
    if (!shouldPromptAutoUpdate(resolvedInfo, skipped)) return null;
  }

  return resolvedInfo;
}

export async function skipUpdateVersion(version: string): Promise<void> {
  await echoSystem.kvSetJson(SKIPPED_VERSION_KEY, version);
}

export async function clearSkippedUpdateVersion(): Promise<void> {
  await echoSystem.kvDelete(SKIPPED_VERSION_KEY);
}
