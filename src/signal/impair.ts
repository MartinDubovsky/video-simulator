import { convolve, wrap } from './chain-filters';
import type { ChainFilters } from './chain-filters';
import { gaussian } from './noise';
import type { ImpairmentSettings } from './settings';
import { lineAt } from './standards';
import type { Standard } from './standards';

/** Half length of the interpolator used for line displacement. */
export const INTERPOLATOR = 4;
/** Separates the random stream of line jitter from that of noise. */
export const JITTER_SEED = 0x9e3779b9;

/** Phase step per sample as a 32-bit fraction of a turn. Integers keep long runs exact. */
export const phaseStep = (hz: number, std: Standard): number => Math.round((hz / std.sampleRate) * 2 ** 32) >>> 0;
/** Phase at the first sample of a frame. */
export const framePhase = (step: number, std: Standard, frame: number): number =>
  Math.imul(Math.imul(step, std.samplesPerFrame), frame) >>> 0;

const sine = (step: number, start: number, n: number): number =>
  Math.sin((2 * Math.PI * ((Math.imul(step, n) + start) >>> 0)) / 2 ** 32);

/** Windowed-sinc value at a fractional position. */
function interpolate(x: Float32Array, at: number): number {
  const base = Math.floor(at);
  const f = at - base;
  let sum = 0;
  for (let k = 1 - INTERPOLATOR; k <= INTERPOLATOR; k++) {
    const d = f - k;
    const w = Math.abs(d) < 1e-6 ? 1 : (Math.sin(Math.PI * d) / (Math.PI * d)) * Math.cos((Math.PI * d) / (2 * INTERPOLATOR)) ** 2;
    sum += w * x[wrap(base + k, x.length)]!;
  }
  return sum;
}

/** Damages one frame. The stages run in the order a signal would meet them. */
export function impair(
  std: Standard,
  input: Float32Array,
  frame: number,
  s: ImpairmentSettings,
  filters: ChainFilters,
): Float32Array {
  const total = std.samplesPerFrame;
  let x: Float32Array = Float32Array.from(input);

  if (s.jitter > 0) {
    const from = x;
    x = from.map((_, n) => {
      const { line } = lineAt(std, n);
      return interpolate(from, n - s.jitter * gaussian((s.seed ^ JITTER_SEED) >>> 0, frame, line));
    });
  }

  if (s.phaseStatic !== 0 || s.phaseDifferential !== 0) {
    const chroma = convolve(filters.band, x);
    const shifted = convolve(filters.quadrature, x);
    x = x.map((v, n) => {
      const luma = Math.min(Math.max(v - chroma[n]!, 0), 1.2);
      const fixed = lineAt(std, n).pos >= std.activeStart ? s.phaseStatic : 0;
      const angle = ((fixed + s.phaseDifferential * luma) * Math.PI) / 180;
      return v + chroma[n]! * (Math.cos(angle) - 1) + shifted[n]! * Math.sin(angle);
    });
  }

  if (s.syncClip < 1 || s.level !== 1) {
    x = x.map((v) => (s.syncClip < 1 ? Math.max(v, std.syncLevel * s.syncClip) : v) * s.level);
  }

  const carrier = phaseStep(s.carrierHz, std);
  const carrierStart = framePhase(carrier, std, frame);
  const hum = phaseStep(s.humHz, std);
  const humStart = framePhase(hum, std, frame);
  const direct = x;
  x = direct.map((v, n) => {
    let out = v;
    if (s.echoGain !== 0) out += s.echoGain * direct[wrap(n - s.echoDelay, total)]!;
    if (s.carrierLevel > 0) out += s.carrierLevel * sine(carrier, carrierStart, n);
    if (s.humLevel > 0) out += s.humLevel * sine(hum, humStart, n);
    if (s.noise > 0) out += s.noise * gaussian(s.seed, frame, n);
    return out;
  });

  return s.bandwidth > 0 ? convolve(filters.channel, x) : x;
}
