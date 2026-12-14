import { Capacitor, registerPlugin } from '@capacitor/core';
import { isDesktopRuntime, isNativeAppRuntime } from '@/platform/runtime';
import { tauriHttpBridge } from '@/platform/tauriBridges';
import { notifySlowRequestDelta } from '@/stores/network';

export interface NativeHttpRequestOptions {
  requestId?: string;
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  bodyEncoding?: 'utf8' | 'base64';
  responseType?: 'text' | 'base64';
  connectTimeoutMs?: number;
  readTimeoutMs?: number;
  callTimeoutMs?: number;
  followRedirects?: boolean;
}

const SLOW_REQUEST_THRESHOLD_MS = 2500;
let autoReqSeq = 0;

export interface NativeHttpResponse {
  status: number;
  url: string;
  headers: Record<string, string>;
  setCookies: string[];
  body: string;
  bodyEncoding: 'utf8' | 'base64';
}

export interface EchoHttpPluginInterface {
  request(options: NativeHttpRequestOptions): Promise<NativeHttpResponse>;
  cancel(options: { requestId: string }): Promise<void>;
}

const EchoHttpNative = registerPlugin<EchoHttpPluginInterface>('EchoHttp');

export function isNativePlatform(): boolean {
  return isNativeAppRuntime();
}

export async function nativeHttpRequest(options: NativeHttpRequestOptions): Promise<NativeHttpResponse> {
  const isLongPoll = /(?:long|lp)\.open\.weixin\.qq\.com/i.test(options.url || '');
  const readTimeoutMs = options.readTimeoutMs ?? 15000;
  const callTimeoutMs = Math.max(
    3000,
    Math.min(60000, options.callTimeoutMs ?? Math.max(readTimeoutMs + 3000, 18000)),
  );

  let markedSlow = false;
  const slowTimer = isLongPoll
    ? null
    : setTimeout(() => {
        markedSlow = true;
        notifySlowRequestDelta(1);
      }, SLOW_REQUEST_THRESHOLD_MS);

  const releaseSlow = () => {
    if (slowTimer !== null) clearTimeout(slowTimer);
    if (markedSlow) {
      markedSlow = false;
      notifySlowRequestDelta(-1);
    }
  };

  if (isDesktopRuntime()) {
    const reqId = options.requestId || `http_${++autoReqSeq}`;
    const watchdogMs = callTimeoutMs + 3000;
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race<NativeHttpResponse>([
        tauriHttpBridge.request({ ...options, requestId: reqId, callTimeoutMs }),
        new Promise<NativeHttpResponse>((_, reject) => {
          watchdogTimer = setTimeout(() => {
            void tauriHttpBridge.cancel(reqId).catch(() => {});
            reject(new Error('網路請求超時，請稍後重試'));
          }, watchdogMs);
        }),
      ]);
    } finally {
      if (watchdogTimer !== null) clearTimeout(watchdogTimer);
      releaseSlow();
    }
  }

  if (Capacitor.isNativePlatform()) {
    const reqId = options.requestId || `http_${++autoReqSeq}`;
    const watchdogMs = callTimeoutMs + 3000;
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race<NativeHttpResponse>([
        EchoHttpNative.request({ ...options, requestId: reqId, callTimeoutMs }),
        new Promise<NativeHttpResponse>((_, reject) => {
          watchdogTimer = setTimeout(() => {
            void EchoHttpNative.cancel({ requestId: reqId }).catch(() => {});
            reject(new Error('網路請求超時，請稍後重試'));
          }, watchdogMs);
        }),
      ]);
    } finally {
      if (watchdogTimer !== null) clearTimeout(watchdogTimer);
      releaseSlow();
    }
  }
  // Web browser / Vitest fallback
  const controller = new AbortController();
  const timeoutMs = Math.min(callTimeoutMs, readTimeoutMs);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let bodyPayload: BodyInit | undefined;
    if (options.body !== undefined && options.method.toUpperCase() !== 'GET' && options.method.toUpperCase() !== 'HEAD') {
      if (options.bodyEncoding === 'base64') {
        const bin = atob(options.body);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        bodyPayload = bytes;
      } else {
        bodyPayload = options.body;
      }
    }
    const res = await fetch(options.url, {
      method: options.method,
      headers: options.headers,
      body: bodyPayload,
      redirect: options.followRedirects === false ? 'manual' : 'follow',
      signal: controller.signal,
    });
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const setCookies: string[] = [];
    const headerWithGetSetCookie = res.headers as Headers & { getSetCookie?: () => string[] };
    if (typeof headerWithGetSetCookie.getSetCookie === 'function') {
      setCookies.push(...headerWithGetSetCookie.getSetCookie());
    } else if (headers['set-cookie']) {
      setCookies.push(headers['set-cookie']);
    }

    if (options.responseType === 'base64') {
      const ab = await res.arrayBuffer();
      const bytes = new Uint8Array(ab);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
      return {
        status: res.status,
        url: res.url || options.url,
        headers,
        setCookies,
        body: btoa(bin),
        bodyEncoding: 'base64',
      };
    }

    const text = await res.text();
    return {
      status: res.status,
      url: res.url || options.url,
      headers,
      setCookies,
      body: text,
      bodyEncoding: 'utf8',
    };
  } finally {
    clearTimeout(timer);
    releaseSlow();
  }
}

export async function nativeHttpCancel(requestId: string): Promise<void> {
  if (isDesktopRuntime()) {
    await tauriHttpBridge.cancel(requestId).catch(() => {});
    return;
  }
  if (Capacitor.isNativePlatform()) {
    await EchoHttpNative.cancel({ requestId });
  }
}
