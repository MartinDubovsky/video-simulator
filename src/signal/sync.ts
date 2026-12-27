import { wrap } from './chain-filters';
import { COS4, SIN4 } from './encode';
import type { DecoderSettings } from './settings';
import { RISE, subcarrierQuarter } from './standards';
import type { Standard } from './standards';
import { modulation } from './wide-filters';

/** What the decoder remembers from one frame to the next. */
export interface SyncState {
  /** Horizontal oscillator phase against the nominal line grid, in samples. */
  phase: number;
  /** Grid line on which the decoder starts the frame. */
  vertical: number;
}

export const FREE_RUNNING: SyncState = { phase: 0, vertical: 0 };

/** Everything the decoder knows about each line of the received signal. */
export interface LineTiming extends SyncState {
  /** Start of every line against the nominal grid, in samples. */
  offset: Float32Array;
  black: Float32Array;
  /** Unit vector of the colour reference per line. */
  refCos: Float32Array;
  refSin: Float32Array;
  vSign: Float32Array;
  gain: number;
  color: boolean;
  verticalLock: boolean;
}

/** Width of the window that looks for sync pulses: whole subcarrier cycles, so chroma cancels out. */
export const syncWindow = (std: Standard): number => 4 * Math.round(std.syncSamples / 4);
/** Distance used to interpolate the pulse position. It has to stay inside the front porch. */
export const SYNC_SHOULDER = 20;
/** Vertical sync is accepted when the pulses are at least this clear, 1 = perfect. */
export const VERTICAL_THRESHOLD = 0.65;
/** Colour is switched off when the burst falls below this share of its nominal amplitude. */
export const KILLER_THRESHOLD = 0.15;
const TIP_START = 16;
const TIP_SAMPLES = 48;
const BURST_SAMPLES = 28;

/** `tip` is the received level of the sync pulses, `depth` their distance from black. */
function automaticGain(std: Standard, kind: DecoderSettings['agc'], tip: number, depth: number): number {
  if (kind === 'off') return 1;
  const { blanking, depth: swing } = modulation(std);
  // The carrier is strongest at the bottom of the pulses. Cut pulses make it only slightly weaker.
  const wanted = kind === 'sync' ? -std.syncLevel : blanking - std.syncLevel * swing;
  const found = kind === 'sync' ? depth : blanking - tip * swing;
  return Math.min(Math.max(wanted / Math.max(found, 0.04), 0.25), 4);
}

const wrapHalf = (x: number, period: number): number => x - period * Math.round(x / period);

/**
 * Finds sync, levels and colour reference in a received frame.
 * The same four stages run on the GPU (sync.wgsl).
 */
export function findSync(
  std: Standard,
  x: Float32Array,
  frame: number,
  previous: SyncState,
  s: DecoderSettings,
): LineTiming {
  const { lines, samplesPerFrame: total } = std;
  const period = total / lines;
  const at = (n: number) => x[wrap(n, total)]!;
  const mean = (start: number, count: number) => {
    let sum = 0;
    for (let i = 0; i < count; i++) sum += at(start + i);
    return sum / count;
  };

  // Stage 1: in every line find the lowest stretch as wide as a sync pulse.
  const window = syncWindow(std);
  const center = RISE / 2 + (std.syncSamples - window + 1) / 2;
  const candidate = new Float32Array(lines);
  const depth = new Float32Array(lines);
  for (let l = 0; l < lines; l++) {
    const ideal = l * period + center;
    const span = Math.floor(period);
    const from = Math.floor(ideal + previous.phase - span / 2);
    let sum = mean(from, window) * window;
    let best = sum;
    let where = from;
    for (let i = 1; i < span; i++) {
      sum += at(from + i + window - 1) - at(from + i - 1);
      if (sum < best) {
        best = sum;
        where = from + i;
      }
    }
    const low = mean(where, window);
    const left = mean(where - SYNC_SHOULDER, window);
    const right = mean(where + SYNC_SHOULDER, window);
    const slope = ((left + right) / 2 - low) / SYNC_SHOULDER;
    const fine = slope > 1e-6 ? Math.min(Math.max((left - right) / 2 / slope, -8), 8) : 0;
    // Broad and equalising pulses lack a full-depth step on both sides, which rejects them below.
    depth[l] = Math.min(mean(where - window, window), mean(where + window, window)) - low;
    candidate[l] = where + fine - ideal;
  }

  // Stage 2: the flywheel follows the pulses with some inertia.
  const enough = 0.6 * (depth.reduce((a, b) => a + b, 0) / lines);
  const offset = new Float32Array(lines);
  let phase = previous.phase;
  for (let l = 0; l < lines; l++) {
    if (depth[l]! > enough) phase += wrapHalf(candidate[l]! - phase, period) / s.flywheel;
    offset[l] = phase;
  }

  // Stage 3: measure levels, burst and half-line averages at the timing just found.
  const porch = new Float32Array(lines);
  const tip = new Float32Array(lines);
  const burstU = new Float32Array(lines);
  const burstV = new Float32Array(lines);
  const halves = new Float32Array(lines * 2);
  const half = period / 2;
  const halfSamples = Math.floor(half * 0.6);
  for (let l = 0; l < lines; l++) {
    const start = Math.round(l * period + offset[l]!);
    porch[l] = mean(start + Math.round(std.burstStart), std.clampSamples);
    tip[l] = mean(start + TIP_START, TIP_SAMPLES);
    const burst = start + Math.round(std.burstStart) + 6;
    for (let i = 0; i < BURST_SAMPLES; i++) {
      const n = wrap(burst + i, total);
      const q = subcarrierQuarter(std, n, frame);
      burstU[l]! += (2 / BURST_SAMPLES) * x[n]! * SIN4[q]!;
      burstV[l]! += (2 / BURST_SAMPLES) * x[n]! * COS4[q]!;
    }
    for (let h = 0; h < 2; h++) halves[l * 2 + h] = mean(start + Math.floor(half * (h + 0.2)), halfSamples);
  }

  // Stage 4: vertical position, gain, black level and colour reference.
  const average = (v: Float32Array) => {
    let sum = 0, count = 0;
    v.forEach((level, l) => {
      if (depth[l]! > enough) {
        sum += level;
        count++;
      }
    });
    return sum / Math.max(count, 1);
  };
  const blank = average(porch);
  const syncDepth = Math.max(blank - average(tip), 0.04);
  const lowness = halves.map((v) => Math.min(Math.max((blank - v) / syncDepth, 0), 1));
  const pulses = std.verticalPulses;
  let bestScore = -Infinity;
  let bestLine = 0;
  for (let l = 0; l < lines; l++) {
    let score = 0;
    for (const start of std.broadStart) {
      for (let j = 0; j < pulses; j++) {
        const k = l * 2 + start + j;
        const total2 = lines * 2;
        score += lowness[wrap(k, total2)]! - (lowness[wrap(k - pulses, total2)]! + lowness[wrap(k + pulses, total2)]!) / 2;
      }
    }
    score /= 2 * pulses;
    if (score > bestScore) {
      bestScore = score;
      bestLine = l;
    }
  }
  const verticalLock = bestScore > VERTICAL_THRESHOLD;
  const vertical = verticalLock ? bestLine : wrap(previous.vertical + s.roll, lines);

  const gain = automaticGain(std, s.agc, blank - syncDepth, syncDepth);

  const black = new Float32Array(lines);
  let level = blank;
  for (let l = 0; l < lines; l++) {
    // Broad pulses cover the back porch, so lines without a normal sync pulse keep the last level.
    if (depth[l]! > enough) level += (porch[l]! - level) / 2;
    black[l] = s.clamp ? level : 0;
  }

  // The swinging PAL burst tells which lines carry inverted V.
  let sumU = 0, sumV = 0, altU = 0, altV = 0;
  for (let l = 0; l < lines; l++) {
    const alt = l % 2 === 0 ? 1 : -1;
    sumU += burstU[l]!;
    sumV += burstV[l]!;
    altU += alt * burstU[l]!;
    altV += alt * burstV[l]!;
  }
  const pal = std.name === 'PAL';
  const parity = -sumU * altV + sumV * altU >= 0 ? 1 : -1;
  const vSign = new Float32Array(lines).map((_, l) => (pal ? parity * (l % 2 === 0 ? 1 : -1) : 1));
  // Turn every burst back by its nominal angle; what is left is the reference phase.
  const reference = (l: number): [number, number] => {
    const u = burstU[l]!;
    const v = burstV[l]!;
    if (!pal) return [-u, -v];
    const sign = vSign[l]!;
    return [Math.SQRT1_2 * (-u + sign * v), Math.SQRT1_2 * (-v - sign * u)];
  };
  let meanC = 0, meanS = 0;
  for (let l = 0; l < lines; l++) {
    const [c, q] = reference(l);
    meanC += c / lines;
    meanS += q / lines;
  }
  const strength = Math.hypot(meanC, meanS);
  const color = !s.colorKiller || strength * gain > KILLER_THRESHOLD * std.burstAmplitude;
  const refCos = new Float32Array(lines);
  const refSin = new Float32Array(lines);
  let c = meanC, q = meanS;
  for (let l = 0; l < lines; l++) {
    const [rc, rs] = reference(l);
    if (Math.hypot(rc, rs) > 0.3 * strength) {
      c += (rc - c) / s.burstLock;
      q += (rs - q) / s.burstLock;
    }
    const length = Math.max(Math.hypot(c, q), 1e-9);
    refCos[l] = c / length;
    refSin[l] = q / length;
  }

  return {
    phase: wrapHalf(phase, period), vertical, offset, black, refCos, refSin, vSign, gain, color, verticalLock,
  };
}
