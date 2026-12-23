const DEFAULT_WINDOW_SECONDS = 0.035;
const MIN_WINDOW_SAMPLES = 256;

interface AnalyserRmsOptions {
  sampleRate?: number;
  windowSeconds?: number;
}

/** RMS of an analyser's latest time-domain window, reusing `buf` across reads. */
export function analyserRms(
  analyser: AnalyserNode,
  buf: { current: Float32Array<ArrayBuffer> | null },
  options?: AnalyserRmsOptions
): number {
  const fftSize = analyser.fftSize;
  if (!fftSize) return 0;
  if (!buf.current || buf.current.length !== fftSize) {
    buf.current = new Float32Array(fftSize);
  }
  analyser.getFloatTimeDomainData(buf.current);
  const data = buf.current;
  const sampleRate = options?.sampleRate ?? analyser.context?.sampleRate;
  const windowSeconds = options?.windowSeconds ?? DEFAULT_WINDOW_SECONDS;
  const sampleCount =
    sampleRate && windowSeconds > 0
      ? Math.min(data.length, Math.max(MIN_WINDOW_SAMPLES, Math.round(sampleRate * windowSeconds)))
      : data.length;
  const start = data.length - sampleCount;
  let sumSquares = 0;
  for (let i = start; i < data.length; i++) {
    const v = data[i];
    sumSquares += v * v;
  }
  return Math.sqrt(sumSquares / sampleCount);
}

/** RMS as dBFS: 0 dB is full scale, silence is -Infinity. */
export function rmsToDbfs(rms: number): number {
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}

/** A meter's fill (0..100) for an RMS level, with `floorDb` at the bottom. */
export function rmsToPercent(rms: number, floorDb = -60): number {
  if (!(rms > 0)) return 0;
  const db = Math.max(rmsToDbfs(rms), floorDb);
  return ((db - floorDb) / -floorDb) * 100;
}
