// 音質分析（參考 Poweramp Audio Analysis 功能結構獨立實作）：
// 資料全部來自真實播放遙測——原生頻譜 tap、BS.1770 響度遙測、
// 解碼規格；峰值／動態範圍由頻譜與響度推估並誠實標示為估計，
// 不做假動畫、沒資料就顯示待檢測。

export interface AudioAnalysisInput {
  /** 原生頻譜 tap 的即時頻段能量（0..1） */
  spectrum: number[];
  measuredLufs: number;
  integratedLufs: number;
  targetLufs: number;
  appliedGainDb: number;
  levelingEnabled: boolean;
}

export interface AudioAnalysisResult {
  /** 即時峰值估計（dBFS，由頻譜最大頻段推估） */
  peakDbfs: number | null;
  /** 動態範圍估計（峰值 − 整合響度，dB） */
  dynamicRangeDb: number | null;
  /** 頻譜重心位置 0..1（低頻→高頻），無訊號為 null */
  spectralCentroid: number | null;
  hasSignal: boolean;
}

export function analyzeAudio(input: AudioAnalysisInput): AudioAnalysisResult {
  const bins = (input.spectrum || []).map((v) =>
    Math.max(0, Math.min(1, Number(v) || 0)),
  );
  const peak = bins.length ? Math.max(...bins) : 0;
  const hasSignal = peak > 0.001;
  const peakDbfs = hasSignal ? 20 * Math.log10(peak) : null;
  const integrated = Number(input.integratedLufs);
  const dynamicRangeDb =
    peakDbfs !== null && Number.isFinite(integrated) && integrated > -70
      ? Math.max(0, peakDbfs - integrated)
      : null;
  let centroid: number | null = null;
  if (hasSignal && bins.length > 1) {
    let weighted = 0;
    let total = 0;
    bins.forEach((v, i) => {
      weighted += v * (i / (bins.length - 1));
      total += v;
    });
    centroid = total > 0 ? weighted / total : null;
  }
  return { peakDbfs, dynamicRangeDb, spectralCentroid: centroid, hasSignal };
}

export function formatDb(value: number | null, digits = 1): string {
  if (value === null || !Number.isFinite(value)) return '待檢測';
  return `${value.toFixed(digits)} dB`;
}

export function formatLufs(value: number): string {
  if (!Number.isFinite(value) || value <= -70) return '待檢測';
  return `${value.toFixed(1)} LUFS`;
}

/**
 * 頻譜顯示上限按歌曲真實取樣率的 Nyquist，不截斷在 20kHz：
 * 48kHz 取樣顯示到 24kHz、96kHz 到 48kHz、192kHz 到 96kHz。
 */
export function spectrumMaxHz(sampleRate: number): number {
  const sr = Number(sampleRate) || 0;
  return sr > 0 ? sr / 2 : 24000;
}

/** 對數軸刻度：20Hz 起，每十倍一刻度，最後一刻度為 Nyquist 上限。 */
export function spectrumAxisTicks(sampleRate: number): Array<{ hz: number; label: string; position: number }> {
  const maxHz = spectrumMaxHz(sampleRate);
  const minHz = 20;
  const candidates = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 40000, 80000];
  const ticks = candidates
    .filter((hz) => hz < maxHz)
    .map((hz) => ({
      hz,
      label: hz >= 1000 ? `${hz / 1000}k` : `${hz}`,
      position: Math.log(hz / minHz) / Math.log(maxHz / minHz),
    }));
  ticks.push({
    hz: maxHz,
    label: maxHz >= 1000 ? `${Math.round(maxHz / 100) / 10}k` : `${maxHz}`,
    position: 1,
  });
  return ticks;
}
