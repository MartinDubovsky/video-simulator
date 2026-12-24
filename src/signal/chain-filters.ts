import { lowPass, notch } from './filters';
import type { DecoderSettings, EncoderSettings, ImpairmentSettings } from './settings';
import type { Standard } from './standards';

/** Length of every filter in the chain. */
export const TAPS = 63;
export const MID = (TAPS - 1) / 2;

/** All filters of the chain, shared by the CPU reference and the GPU. */
export interface ChainFilters {
  /** Encoder low-pass for U (PAL) or I (NTSC), and for V or Q. */
  chromaA: Float32Array;
  chromaB: Float32Array;
  /** Subcarrier band, and the same band shifted by 90 degrees. */
  band: Float32Array;
  quadrature: Float32Array;
  channel: Float32Array;
  /** Band removed from luma in the decoder. */
  trap: Float32Array;
  demodulator: Float32Array;
}

export const FILTER_ORDER = [
  'chromaA', 'chromaB', 'band', 'quadrature', 'channel', 'trap', 'demodulator',
] as const satisfies readonly (keyof ChainFilters)[];

function bandAround(std: Standard, halfWidthHz: number): Float32Array {
  return notch(TAPS, std.subcarrier, halfWidthHz, std.sampleRate).map((v, i) => (i === MID ? 1 : 0) - v);
}

export function designFilters(
  std: Standard,
  encoder: EncoderSettings,
  impairments: ImpairmentSettings,
  decoder: DecoderSettings,
): ChainFilters {
  const low = (hz: number) => lowPass(TAPS, hz, std.sampleRate);
  const band = bandAround(std, 1.3e6);
  return {
    chromaA: low(encoder.chromaBandwidth),
    chromaB: low(encoder.chromaBandwidth * (std.name === 'NTSC' ? 0.31 : 1)),
    band,
    // At four samples per cycle, the neighbours of a sample are 90 degrees away on either side.
    quadrature: band.map((_, i) => ((band[i - 1] ?? 0) - (band[i + 1] ?? 0)) / 2),
    channel: impairments.bandwidth > 0 ? low(impairments.bandwidth) : Float32Array.from({ length: TAPS }, (_, i) => +(i === MID)),
    trap: bandAround(std, decoder.separation === 'comb' ? 1.3e6 : 0.8e6),
    demodulator: low(1.3e6),
  };
}

/** Index into a frame that continues at the other end. */
export const wrap = (n: number, length: number): number => ((n % length) + length) % length;

/** Filters a whole frame. */
export function convolve(h: Float32Array, x: Float32Array): Float32Array {
  const n = x.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    if (i >= MID && i < n - MID) for (let k = 0; k < TAPS; k++) sum += h[k]! * x[i + k - MID]!;
    else for (let k = 0; k < TAPS; k++) sum += h[k]! * x[wrap(i + k - MID, n)]!;
    out[i] = sum;
  }
  return out;
}
