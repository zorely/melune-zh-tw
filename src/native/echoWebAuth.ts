import { Capacitor, registerPlugin } from '@capacitor/core';
import { isDesktopRuntime, tauriInvoke } from '@/platform/runtime';

export interface WebAuthLoginOptions {
  url: string;
  title?: string;
  cookieUrls: string[];
  requiredCookieGroups: string[][];
  userAgent?: string;
  clearExistingCookies?: boolean;
  timeoutMs?: number;
}

export interface WebAuthLoginResult {
  ok: boolean;
  cancelled?: boolean;
  cookie: string;
  cookies: Record<string, string>;
  finalUrl?: string;
  error?: string;
}

interface EchoWebAuthCapacitorPlugin {
  openWebLogin(options: WebAuthLoginOptions): Promise<WebAuthLoginResult>;
}

const EchoWebAuthNative = registerPlugin<EchoWebAuthCapacitorPlugin>('EchoWebAuth');

const ALLOWED_WEB_AUTH_SUFFIXES = [
  'qishui.com',
  'douyin.com',
  'iesdouyin.com',
  'bytedance.com',
  '163.com',
  'qq.com',
  'gtimg.cn',
];

export function isAllowedWebAuthUrl(rawUrl: string): boolean {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_WEB_AUTH_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

export function isNativeWebAuthSupported(): boolean {
  return isDesktopRuntime() || Capacitor.isNativePlatform();
}

export async function openNativeWebAuthLogin(options: WebAuthLoginOptions): Promise<WebAuthLoginResult> {
  if (!isAllowedWebAuthUrl(options.url)) {
    return {
      ok: false,
      cancelled: false,
      cookie: '',
      cookies: {},
      error: '目標登入地址不在官方音源白名單域名內，已攔截',
    };
  }
  const safeCookieUrls = (options.cookieUrls || []).filter(isAllowedWebAuthUrl);
  if (!safeCookieUrls.length) safeCookieUrls.push(options.url);

  const payload: WebAuthLoginOptions = {
    ...options,
    cookieUrls: safeCookieUrls,
    clearExistingCookies: options.clearExistingCookies !== false,
  };

  if (isDesktopRuntime()) {
    return tauriInvoke<WebAuthLoginResult>('echo_web_auth_open', { options: payload });
  }
  if (Capacitor.isNativePlatform()) {
    return EchoWebAuthNative.openWebLogin(payload);
  }
  return {
    ok: false,
    cancelled: false,
    cookie: '',
    cookies: {},
    error: '當前執行環境不支援原生內建網頁登入，請使用 Android 或 Windows 客戶端',
  };
}
