import { Buffer } from 'buffer';
import cryptoShim from '@/polyfills/nodeCryptoShim';
import { nativeHttpRequest } from '@/native/echoHttp';
import { BUILTIN_CHINA_MIRRORS, wrapWithMirrorPrefix } from '@/services/update/updateService';
import {
  ALL_MELUNE_PERMISSIONS,
  MELUNE_EXT_PROTOCOL,
  MELUNE_REGISTRY_PROTOCOL,
  type MelunePermission,
  type MelunePluginEntrySurface,
  type MelunePluginManifest,
  type MelunePluginPlatform,
  type MelunePluginPresentation,
  type MeluneRegistryIndex,
} from './types';
import { normalizeRegistryUrl } from './deepLink';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
const VALID_PERMISSIONS = new Set<string>(ALL_MELUNE_PERMISSIONS);

export function computeUtf8Sha256Hex(content: string): string {
  return String(cryptoShim.createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex')).toLowerCase();
}

export function isValidSha256(hash: unknown): hash is string {
  return typeof hash === 'string' && SHA256_HEX_RE.test(hash.trim());
}

export function validatePluginManifest(raw: unknown): MelunePluginManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('外掛清單格式無效');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.protocol !== MELUNE_EXT_PROTOCOL) {
    throw new Error(`不支援的外掛協議：${String(obj.protocol || 'unknown')}（需 ${MELUNE_EXT_PROTOCOL}）`);
  }
  const id = String(obj.id || '').trim();
  if (!PLUGIN_ID_RE.test(id)) {
    throw new Error(`外掛 ID 不合法：${id}`);
  }
  const name = String(obj.name || '').trim();
  const version = String(obj.version || '').trim();
  const author = String(obj.author || '').trim();
  const description = String(obj.description || '').trim();
  if (!name || !version || !author) {
    throw new Error(`外掛 ${id} 缺少必要欄位（name / version / author）`);
  }
  const sha256 = String(obj.sha256 || '').trim().toLowerCase();
  if (!isValidSha256(sha256)) {
    throw new Error(`外掛 ${id} 缺少有效的 64 位 SHA-256 校驗值`);
  }
  const rawPerms = Array.isArray(obj.permissions) ? obj.permissions : [];
  const rawHostPerms = Array.isArray(obj.hostPermissions) ? obj.hostPermissions : [];
  const permissions: MelunePermission[] = [];
  for (const p of [...rawPerms, ...rawHostPerms]) {
    const s = String(p || '').trim();
    if (!VALID_PERMISSIONS.has(s)) {
      throw new Error(`外掛 ${id} 聲明瞭未知權限：${s}`);
    }
    if (!permissions.includes(s as MelunePermission)) {
      permissions.push(s as MelunePermission);
    }
  }
  const entry = obj.entry ? String(obj.entry).trim() : 'index.js';
  const downloadUrl = obj.downloadUrl ? String(obj.downloadUrl).trim() : undefined;
  if (downloadUrl && !/^https:\/\//i.test(downloadUrl)) {
    throw new Error(`外掛 ${id} 下載地址必須使用 HTTPS`);
  }
  const cat = String(obj.category || 'utility').trim();
  const category =
    cat === 'audio' || cat === 'lyrics' || cat === 'account' || cat === 'utility' ? cat : 'utility';
  const rawPres = String(obj.presentation || '').trim();
  const presentation: MelunePluginPresentation | undefined =
    rawPres === 'page' || rawPres === 'sheet' ? rawPres : undefined;
  const rawSurface = String(obj.entrySurface || '').trim();
  const entrySurface: MelunePluginEntrySurface | undefined =
    rawSurface === 'library' || rawSurface === 'home' || rawSurface === 'none' ? rawSurface : undefined;
  const rawPlatforms = Array.isArray(obj.platforms)
    ? obj.platforms
        .map((p) => String(p || '').trim().toLowerCase())
        .filter((p): p is MelunePluginPlatform => p === 'android' || p === 'desktop')
    : [];
  const platforms: MelunePluginPlatform[] | undefined = rawPlatforms.length ? rawPlatforms : undefined;

  return {
    protocol: MELUNE_EXT_PROTOCOL,
    id,
    name,
    version,
    author,
    license: obj.license ? String(obj.license).trim() : undefined,
    description: description || name,
    tagline: obj.tagline ? String(obj.tagline).trim() : undefined,
    featured: Boolean(obj.featured),
    icon: obj.icon ? String(obj.icon).trim() : undefined,
    category,
    presentation,
    entrySurface,
    platforms,
    entry,
    downloadUrl,
    sha256,
    minAppVersion: obj.minAppVersion ? String(obj.minAppVersion).trim() : undefined,
    homepage: obj.homepage && /^https:\/\//i.test(String(obj.homepage)) ? String(obj.homepage).trim() : undefined,
    permissions,
    hostPermissions: rawHostPerms.length
      ? rawHostPerms
          .map((p) => String(p || '').trim())
          .filter((p): p is MelunePermission => VALID_PERMISSIONS.has(p))
      : undefined,
  };
}

export function validateRegistryIndex(raw: unknown): MeluneRegistryIndex {
  if (!raw || typeof raw !== 'object') {
    throw new Error('外掛源索引格式無效');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.protocol !== MELUNE_REGISTRY_PROTOCOL) {
    throw new Error(`不支援的外掛源協議：${String(obj.protocol || 'unknown')}（需 ${MELUNE_REGISTRY_PROTOCOL}）`);
  }
  const id = String(obj.id || '').trim();
  const name = String(obj.name || '').trim();
  if (!id || !name) {
    throw new Error('外掛源缺少 id 或 name');
  }
  const rawPlugins = Array.isArray(obj.plugins) ? obj.plugins : [];
  const plugins: MelunePluginManifest[] = [];
  for (const p of rawPlugins) {
    try {
      plugins.push(validatePluginManifest(p));
    } catch {
      // Forward-compat: skip individual future-schema plugins instead of failing the entire store
    }
  }

  return {
    protocol: MELUNE_REGISTRY_PROTOCOL,
    id,
    name,
    maintainer: obj.maintainer ? String(obj.maintainer).trim() : undefined,
    description: obj.description ? String(obj.description).trim() : undefined,
    homepage: obj.homepage && /^https:\/\//i.test(String(obj.homepage)) ? String(obj.homepage).trim() : undefined,
    updatedAt: obj.updatedAt ? String(obj.updatedAt).trim() : undefined,
    plugins,
  };
}

function appendCacheBuster(url: string, bustToken?: string): string {
  if (!bustToken) return url;
  return `${url}${url.includes('?') ? '&' : '?'}t=${encodeURIComponent(bustToken)}`;
}

export interface HttpsFetchCandidate {
  label: string;
  url: string;
  headers?: Record<string, string>;
}

/**
 * 擴充商店多來源備援（依序嘗試，任一通就載入）：
 * 1. raw.githubusercontent.com 直連
 * 2. jsDelivr CDN（fastly / cdn 兩個節點）
 * 3. GitHub API contents（raw media type）
 * 4. 既有加速鏡像（最後備援）
 * 逐來源逾時切換，總時限由 fetchUtf8WithMirrors 控制，骨架不會卡死。
 */
export function buildMirroredHttpsCandidates(
  url: string,
  options: { bustCache?: boolean } = {},
): HttpsFetchCandidate[] {
  const clean = String(url || '').trim();
  if (!/^https:\/\//i.test(clean)) return [];

  const bust = options.bustCache ? String(Date.now()) : '';
  const list: HttpsFetchCandidate[] = [];
  const seen = new Set<string>();
  const push = (label: string, u: string, headers?: Record<string, string>) => {
    if (!u || seen.has(u) || !/^https:\/\//i.test(u)) return;
    seen.add(u);
    list.push(headers ? { label, url: u, headers } : { label, url: u });
  };

  const rawGh = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/i.exec(clean);
  if (rawGh) {
    const [, owner, repo, branch, filePath] = rawGh;
    const freshRaw = appendCacheBuster(clean, bust);
    push('GitHub Raw 直連', freshRaw);
    push('CDN · fastly', `https://fastly.jsdelivr.net/gh/${owner}/${repo}@${branch}/${filePath}`);
    push('CDN · jsDelivr', `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${filePath}`);
    push(
      'GitHub API',
      `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}?ref=${encodeURIComponent(branch)}`,
      { Accept: 'application/vnd.github.raw+json' },
    );
    for (const mirror of BUILTIN_CHINA_MIRRORS.slice(0, 2)) {
      push(mirror.label, wrapWithMirrorPrefix(mirror.prefix, freshRaw));
    }
    return list;
  }

  push('HTTPS 直連', appendCacheBuster(clean, bust));
  return list;
}

async function fetchUtf8WithMirrors(
  url: string,
  timeoutMs = 8000,
  options: { bustCache?: boolean; deadlineMs?: number } = {},
): Promise<{ body: string; via: string }> {
  const candidates = buildMirroredHttpsCandidates(url, options);
  if (!candidates.length) {
    throw new Error('僅支援 HTTPS 外掛源地址');
  }
  // 總時限：多來源逐一嘗試不能無限拖，逾時就退場顯示錯誤與重試
  const deadline = Date.now() + (options.deadlineMs ?? 15_000);
  const failures: string[] = [];
  for (const cand of candidates) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      failures.push('總時限逾時');
      break;
    }
    try {
      const res = await nativeHttpRequest({
        method: 'GET',
        url: cand.url,
        headers: {
          Accept: 'application/json, text/javascript, text/plain, */*',
          'Cache-Control': 'no-cache',
          ...(cand.headers || {}),
        },
        connectTimeoutMs: Math.min(5000, remainingMs),
        readTimeoutMs: Math.min(timeoutMs, remainingMs),
        followRedirects: true,
      });
      if (res.status >= 200 && res.status < 300 && res.body) {
        return { body: res.body, via: cand.label };
      }
      failures.push(`${cand.label} HTTP ${res.status}`);
    } catch (err: any) {
      failures.push(`${cand.label}: ${err?.message || '連線逾時'}`);
    }
  }
  throw new Error(`無法拉取資源（${failures.join('；')}）`);
}

export async function fetchPluginRegistry(rawUrl: string): Promise<{
  registry: MeluneRegistryIndex;
  normalizedUrl: string;
  via: string;
}> {
  const normalizedUrl = normalizeRegistryUrl(rawUrl);
  if (!normalizedUrl) {
    throw new Error('無效的外掛源地址（需為 HTTPS 連結或 owner/repo 格式）');
  }
  const { body, via } = await fetchUtf8WithMirrors(normalizedUrl, 8500, { bustCache: true });
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error('外掛源返回的不是有效 JSON 格式');
  }
  const registry = validateRegistryIndex(parsed);
  return { registry, normalizedUrl, via };
}

export function resolvePluginDownloadUrl(manifest: MelunePluginManifest, registryUrl?: string): string {
  if (manifest.downloadUrl && /^https:\/\//i.test(manifest.downloadUrl)) {
    return manifest.downloadUrl;
  }
  if (!registryUrl) {
    throw new Error(`外掛 ${manifest.id} 未提供 downloadUrl`);
  }
  const base = registryUrl.replace(/[^/]+$/, '');
  const entry = (manifest.entry || 'index.js').replace(/^\/+/, '');
  const joined = entry.includes('/') ? `${base}${entry}` : `${base}plugins/${manifest.id}/${entry}`;
  if (!/^https:\/\//i.test(joined)) {
    throw new Error('外掛下載地址必須為 HTTPS');
  }
  return joined;
}

export function parseLocalPluginBundleJson(rawJsonText: string): {
  manifest: MelunePluginManifest;
  code: string;
  sha256: string;
} {
  let parsed: any;
  try {
    parsed = JSON.parse(String(rawJsonText || ''));
  } catch {
    throw new Error('本地外掛包不是有效的 JSON 檔案');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('本地外掛包格式無效');
  }
  const code = typeof parsed.code === 'string' ? parsed.code : '';
  if (!code.trim()) {
    throw new Error('本地外掛包缺少可執行的 code 欄位');
  }
  const actualSha = computeUtf8Sha256Hex(code);
  const rawManifest = parsed.manifest && typeof parsed.manifest === 'object' ? { ...parsed.manifest } : null;
  if (!rawManifest) {
    throw new Error('本地外掛包缺少 manifest 清單物件');
  }
  if (rawManifest.sha256 && String(rawManifest.sha256).trim().toLowerCase() !== actualSha) {
    throw new Error('本地外掛包 SHA-256 校驗不匹配，檔案可能已被篡改');
  }
  rawManifest.sha256 = actualSha;
  const manifest = validatePluginManifest(rawManifest);
  return { manifest, code, sha256: actualSha };
}

/**
 * Downloads a plugin bundle via HTTPS (with mirror acceleration) and enforces
 * STRICT SHA-256 verification before returning the code.
 */
export async function downloadAndVerifyPluginBundle(
  manifest: MelunePluginManifest,
  registryUrl?: string,
): Promise<{ code: string; sourceUrl: string; sha256: string; via: string }> {
  const validated = validatePluginManifest(manifest);
  const sourceUrl = resolvePluginDownloadUrl(validated, registryUrl);
  const { body, via } = await fetchUtf8WithMirrors(sourceUrl, 10000, { bustCache: true });
  const actualSha = computeUtf8Sha256Hex(body);
  if (actualSha !== validated.sha256.toLowerCase()) {
    throw new Error(
      `外掛「${validated.name}」SHA-256 校驗失敗，已阻止安裝（期望 ${validated.sha256.slice(0, 12)}…，實際 ${actualSha.slice(0, 12)}…）`,
    );
  }
  return { code: body, sourceUrl, sha256: actualSha, via };
}
