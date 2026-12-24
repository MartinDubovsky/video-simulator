/** In-place radix-2 FFT. The length has to be a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const step = (-2 * Math.PI) / size;
    for (let k = 0; k < size / 2; k++) {
      const c = Math.cos(step * k);
      const s = Math.sin(step * k);
      for (let i = k; i < n; i += size) {
        const j = i + size / 2;
        const r = re[j]! * c - im[j]! * s;
        const q = re[j]! * s + im[j]! * c;
        re[j] = re[i]! - r;
        im[j] = im[i]! - q;
        re[i]! += r;
        im[i]! += q;
      }
    }
  }
}

const SEGMENT = 2048;

/**
 * Average power spectrum in dB. 0 dB is a sine wave of amplitude 1.
 * Bin `i` lies at `i * sampleRate / 2048`.
 */
export function spectrum(x: Float32Array): Float32Array {
  const power = new Float64Array(SEGMENT / 2);
  let count = 0;
  for (let start = 0; start + SEGMENT <= x.length; start += SEGMENT / 2, count++) {
    const re = new Float64Array(SEGMENT);
    const im = new Float64Array(SEGMENT);
    for (let i = 0; i < SEGMENT; i++) re[i] = x[start + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SEGMENT));
    fft(re, im);
    for (let i = 0; i < SEGMENT / 2; i++) power[i]! += re[i]! ** 2 + im[i]! ** 2;
  }
  // A Hann window halves the amplitude, and half of it lies at negative frequencies.
  const scale = (4 / SEGMENT) ** 2 / Math.max(count, 1);
  return Float32Array.from(power, (v) => 10 * Math.log10(v * scale + 1e-12));
}

/**
 * Spectrum of a complex signal given as pairs. Runs from minus to plus half the sample rate,
 * 0 dB is a carrier of amplitude 1.
 */
export function complexSpectrum(x: Float32Array): Float32Array {
  const power = new Float64Array(SEGMENT);
  let count = 0;
  for (let start = 0; start + SEGMENT <= x.length / 2; start += SEGMENT / 2, count++) {
    const re = new Float64Array(SEGMENT);
    const im = new Float64Array(SEGMENT);
    for (let i = 0; i < SEGMENT; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SEGMENT);
      re[i] = x[(start + i) * 2]! * w;
      im[i] = x[(start + i) * 2 + 1]! * w;
    }
    fft(re, im);
    for (let i = 0; i < SEGMENT; i++) power[(i + SEGMENT / 2) % SEGMENT]! += re[i]! ** 2 + im[i]! ** 2;
  }
  const scale = (2 / SEGMENT) ** 2 / Math.max(count, 1);
  return Float32Array.from(power, (v) => 10 * Math.log10(v * scale + 1e-12));
}

export interface Target {
  name: string;
  u: number;
  v: number;
}

/** Where the 75 % colour bars belong on a vectorscope. */
export const VECTOR_TARGETS: Target[] = [
  ['R', 1, 0, 0], ['Mg', 1, 0, 1], ['B', 0, 0, 1], ['Cy', 0, 1, 1], ['G', 0, 1, 0], ['Yl', 1, 1, 0],
].map(([name, r, g, b]) => {
  const [R, G, B] = [r, g, b].map((c) => Number(c) * 0.75) as [number, number, number];
  const y = 0.299 * R + 0.587 * G + 0.114 * B;
  return { name: String(name), u: 0.492 * (B - y), v: 0.877 * (R - y) };
});
