/** Linear-phase FIR low-pass (windowed sinc, Hamming) with unity gain at DC. */
export function lowPass(taps: number, cutoffHz: number, sampleRate: number): Float32Array {
  if (taps % 2 === 0) throw new Error('The number of filter taps must be odd');
  const mid = (taps - 1) / 2;
  const fc = cutoffHz / sampleRate;
  const h = Array.from({ length: taps }, (_, i) => {
    const k = i - mid;
    const sinc = k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k);
    return sinc * (0.54 + 0.46 * Math.cos((Math.PI * k) / mid));
  });
  const sum = h.reduce((a, b) => a + b, 0);
  return Float32Array.from(h, (v) => v / sum);
}

/** FIR notch: the input minus a band-pass normalised to unity gain at the centre. */
export function notch(taps: number, centerHz: number, halfWidthHz: number, sampleRate: number): Float32Array {
  const mid = (taps - 1) / 2;
  const band = lowPass(taps, halfWidthHz, sampleRate).map(
    (v, i) => 2 * v * Math.cos((2 * Math.PI * centerHz * (i - mid)) / sampleRate),
  );
  const peak = gainAt(band, centerHz, sampleRate);
  return band.map((v, i) => (i === mid ? 1 : 0) - v / peak);
}

/** Magnitude response of a symmetric FIR filter at one frequency. */
export function gainAt(h: Float32Array, hz: number, sampleRate: number): number {
  const mid = (h.length - 1) / 2;
  let sum = 0;
  h.forEach((v, i) => (sum += v * Math.cos((2 * Math.PI * hz * (i - mid)) / sampleRate)));
  return Math.abs(sum);
}
