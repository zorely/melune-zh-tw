/**
 * Playback error recovery policy.
 *
 * Hard rules (2026-12-15, user-reported "network fluctuation skips track",
 * reproduced while playing a LOCAL file on Android):
 * - Network-class errors (timeout / disconnect / DNS / 5xx / 429 / Range
 *   resume failure / premature EOF) NEVER auto-skip. Pause on the same
 *   track at the same position and retry in place with exponential
 *   backoff, re-resolving a fresh stream URL/token each attempt.
 * - Local-file errors NEVER auto-skip and never switch to an online
 *   matched source. One in-place reload, then stop on the same track
 *   with a retryable notice (SAF permission / SD card / moved file).
 * - Only a confirmed-unplayable track (404 / copyright-gray after source
 *   switching + quality downgrade all failed / unsupported decode, or an
 *   expired link that still fails after fresh-link re-resolution) may
 *   auto-skip, only at start-of-track, only when the user setting
 *   "auto-skip unplayable" is on, and only within the consecutive-skip cap
 *   enforced by the caller (`canAutoSkip`).
 * - Unknown errors are treated as transient (retry, never skip): only a
 *   positively classified unplayable error may skip.
 */

/** In-place recovery tiers for non-network errors (fresh link → unblock → stable quality). */
export const MAX_STREAM_RECOVERY_ATTEMPTS = 3;
/** Backoff retries for network-class errors before stopping on the same track. */
export const MAX_NETWORK_RECOVERY_ATTEMPTS = 5;
export const START_OF_TRACK_THRESHOLD_MS = 5_000;

/** Delay before network retry attempt N (1-based): 1s / 2s / 4s / 8s / 15s cap. */
export const NETWORK_BACKOFF_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000];

export function networkBackoffMs(attempt: number): number {
  const idx = Math.max(1, Math.floor(Number(attempt) || 1)) - 1;
  return NETWORK_BACKOFF_MS[Math.min(idx, NETWORK_BACKOFF_MS.length - 1)];
}

export type PlaybackRecoveryReason =
  | 'upcoming_dropped'
  | 'upcoming_refresh'
  | 'stream_error'
  | 'premature_eof'
  | 'short_trial_stream';

export type PlaybackErrorClass =
  | 'network'
  | 'expired_link'
  | 'unplayable'
  | 'local'
  | 'decode_unsupported'
  | 'unknown';

export type RecoveryNotice =
  | 'network_reconnecting'
  | 'network_stopped'
  | 'unplayable_skip'
  | 'unplayable_stopped'
  | 'local_stopped'
  | 'trial_stopped'
  | 'decode_unsupported_stopped';

export type RecoveryDecision =
  | { action: 'refresh_upcoming' }
  | {
      action: 'reload_same_source' | 'reload_force_unblock' | 'reload_stable_quality';
      positionMs: number;
      attempt: number;
      delayMs: number;
      errorClass: PlaybackErrorClass;
      notice?: RecoveryNotice;
    }
  | { action: 'skip_next'; toastMessage: string; errorClass: PlaybackErrorClass; notice: RecoveryNotice }
  | { action: 'stop_with_notice'; toastMessage: string; errorClass: PlaybackErrorClass; notice: RecoveryNotice };

export interface PlaybackRecoveryInput {
  reason: PlaybackRecoveryReason;
  positionMs: number;
  attemptsSoFar: number;
  enableUnblock: boolean;
  alreadyUnblocked: boolean;
  songTitle: string;
  errorMessage?: string;
  errorCode?: string;
  /** True when the current track is an on-device local file. Local errors never skip / never switch source. */
  isLocalTrack?: boolean;
  /** User setting "auto-skip when unplayable". Defaults to true; network/local errors ignore it (never skip). */
  autoSkipEnabled?: boolean;
  /** True when playlist/FM has another track AND consecutive auto-skip limit isn't reached */
  canAutoSkip?: boolean;
}

function extractHttpStatus(text: string): number {
  const m =
    /\bHTTP[/ ]?(\d{3})\b/i.exec(text) ||
    /\b(?:status|code|response)[=:\s]+(\d{3})\b/i.exec(text) ||
    /^\s*(\d{3})\b/.exec(text) ||
    /\b(401|403|404|408|410|416|425|429|451|500|502|503|504)\b/.exec(text);
  return m ? Number(m[1]) : 0;
}

export function classifyPlaybackError(input: {
  reason?: PlaybackRecoveryReason;
  errorMessage?: string;
  errorCode?: string;
  isLocalTrack?: boolean;
}): PlaybackErrorClass {
  const text = `${input.errorCode || ''} ${input.errorMessage || ''}`.trim();
  const lower = text.toLowerCase();
  // Decode-unsupported wins over local so the real reason is shown instead
  // of the generic moved-file message; both stop on the same track.
  if (
    /decoding_format_unsupported|decoding_format_exceeds|decoder_init_failed|parsing_container_unsupported|parsing_manifest_unsupported|不支援此音訊格式的解碼|不支持此音频格式的解码/.test(
      lower,
    )
  ) {
    return 'decode_unsupported';
  }
  if (input.isLocalTrack) return 'local';

  if (input.reason === 'short_trial_stream' || /trial|試聽片段|试听片段/.test(lower)) {
    return 'unplayable';
  }
  if (
    /decoding_format_unsupported|decoding_format_exceeds|decoder_init_failed|parsing_container_unsupported|parsing_manifest_unsupported|codec|decode|解碼|解码|格式不支援|格式不支持/.test(
      lower,
    )
  ) {
    // Device lacks the decoder (e.g. Dolby AC-3/E-AC-3, ALAC): stop on the
    // same track with a clear notice — never auto-skip past the user's song.
    return 'decode_unsupported';
  }
  if (
    /版權|版权|無版權|无版权|灰歌|isgray|no[_ ]?source|暫無可用音源|暂无可用音源|無可用音源|no playable|unplayable/.test(
      lower,
    )
  ) {
    return 'unplayable';
  }

  const status = extractHttpStatus(text);
  if (status === 401 || status === 403 || status === 410) return 'expired_link';
  if (status === 404 || status === 451) return 'unplayable';
  if (status === 408 || status === 416 || status === 425 || status === 429 || status >= 500) {
    return 'network';
  }
  if (/forbidden|unauthorized|expired|token.*(?:invalid|expired)|直鏈.*失效|直链.*失效|權限已失效|权限已失效/.test(lower)) {
    return 'expired_link';
  }
  if (/not found|音源連結不可用|音源链接不可用|檔案不存在|文件不存在/.test(lower)) {
    return 'unplayable';
  }
  if (input.reason === 'premature_eof') return 'network';
  if (
    /timeout|timed out|socket|connect|network|dns|unknown host|unreachable|reset by peer|broken pipe|premature|eof|range|too many requests|rate limit|offline|no internet|connection (?:closed|reset|abort)|ssl|handshake|超時|逾時|超时|網路|网络|斷線|断线|連線中斷|连接中断|傳輸中斷|传输中断|起播緩衝|起播缓冲|ioexception|io error|source error|stream_fetch_error/.test(
      lower,
    )
  ) {
    return 'network';
  }
  return 'unknown';
}

function summarizeReasonLabel(errorClass: PlaybackErrorClass, reason: PlaybackRecoveryReason): string {
  if (reason === 'short_trial_stream') return '僅返回試聽片段';
  if (errorClass === 'local') return '本地檔案讀取失敗';
  if (errorClass === 'network') return '網路不穩定';
  if (errorClass === 'expired_link') return '直鏈權限已失效';
  if (errorClass === 'unplayable') return '音源不可用';
  return '音訊流載入異常';
}

function shortTitleOf(title: string): string {
  const clean = String(title || '當前歌曲').trim() || '當前歌曲';
  return clean.length > 14 ? `${clean.slice(0, 14)}…` : clean;
}

export function decidePlaybackRecovery(input: PlaybackRecoveryInput): RecoveryDecision {
  if (input.reason === 'upcoming_dropped' || input.reason === 'upcoming_refresh') {
    return { action: 'refresh_upcoming' };
  }

  const safePos = Math.max(0, Math.round(Number(input.positionMs) || 0));
  const attempts = Math.max(0, Math.floor(Number(input.attemptsSoFar) || 0));
  const isStartOfTrack = safePos < START_OF_TRACK_THRESHOLD_MS;
  const errorClass = classifyPlaybackError(input);
  const shortTitle = shortTitleOf(input.songTitle);
  const reasonLabel = summarizeReasonLabel(errorClass, input.reason);

  if (input.reason === 'short_trial_stream') {
    if (attempts < MAX_STREAM_RECOVERY_ATTEMPTS && input.enableUnblock && !input.alreadyUnblocked && !input.isLocalTrack) {
      return {
        action: 'reload_force_unblock',
        positionMs: safePos,
        attempt: attempts + 1,
        delayMs: 0,
        errorClass,
      };
    }
    return {
      action: 'stop_with_notice',
      errorClass,
      notice: 'trial_stopped',
      toastMessage: `「${shortTitle}」當前源僅為試聽片段，請點擊換源獲取完整版`,
    };
  }

  if (errorClass === 'decode_unsupported') {
    return {
      action: 'stop_with_notice',
      errorClass,
      notice: 'decode_unsupported_stopped',
      toastMessage: `「${shortTitle}」此裝置不支援此音訊格式的解碼（如 Dolby AC-3／E-AC-3），已停在原曲`,
    };
  }

  if (errorClass === 'local') {
    if (attempts === 0) {
      return {
        action: 'reload_same_source',
        positionMs: safePos,
        attempt: 1,
        delayMs: 1_000,
        errorClass,
      };
    }
    return {
      action: 'stop_with_notice',
      errorClass,
      notice: 'local_stopped',
      toastMessage: `「${shortTitle}」本地檔案讀取失敗，已停在原曲（檔案可能已被移動或權限失效，點播放重試）`,
    };
  }

  if (errorClass === 'network' || errorClass === 'unknown') {
    if (attempts < MAX_NETWORK_RECOVERY_ATTEMPTS) {
      const attempt = attempts + 1;
      const action =
        attempt === 1
          ? 'reload_same_source'
          : attempt === 2 && input.enableUnblock && !input.alreadyUnblocked
            ? 'reload_force_unblock'
            : 'reload_stable_quality';
      return {
        action,
        positionMs: safePos,
        attempt,
        delayMs: networkBackoffMs(attempt),
        errorClass,
        notice: 'network_reconnecting',
      };
    }
    return {
      action: 'stop_with_notice',
      errorClass,
      notice: 'network_stopped',
      toastMessage: `「${shortTitle}」${reasonLabel}，已暫停在當前進度（網路恢復後點播放續播）`,
    };
  }

  if (attempts < MAX_STREAM_RECOVERY_ATTEMPTS) {
    const attempt = attempts + 1;
    const action =
      attempt === 1
        ? 'reload_same_source'
        : attempt === 2 && input.enableUnblock && !input.alreadyUnblocked
          ? 'reload_force_unblock'
          : 'reload_stable_quality';
    return {
      action,
      positionMs: safePos,
      attempt,
      delayMs: attempt === 1 ? 0 : 1_000,
      errorClass,
    };
  }

  const maySkip =
    isStartOfTrack && Boolean(input.canAutoSkip) && input.autoSkipEnabled !== false;
  if (maySkip) {
    return {
      action: 'skip_next',
      errorClass,
      notice: 'unplayable_skip',
      toastMessage: `「${shortTitle}」${reasonLabel}，已自動切下一首`,
    };
  }
  return {
    action: 'stop_with_notice',
    errorClass,
    notice: 'unplayable_stopped',
    toastMessage: `「${shortTitle}」${reasonLabel}，已暫停在當前進度（點播放續播或換源）`,
  };
}
