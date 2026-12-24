import { MID, TAPS, wrap } from './chain-filters';
import type { ChainFilters } from './chain-filters';
import { COS4, SIN4 } from './encode';
import { makePicture } from './picture';
import type { Picture } from './picture';
import type { DecoderSettings } from './settings';
import { lineAt, subcarrierQuarter } from './standards';
import type { Standard } from './standards';
import type { LineTiming } from './sync';

/** Decoded luma and colour difference signals, one value per composite sample. */
export interface Components {
  y: Float32Array;
  u: Float32Array;
  v: Float32Array;
}

export function decodeFrame(
  std: Standard,
  x: Float32Array,
  timing: LineTiming,
  frame: number,
  s: DecoderSettings,
  filters: ChainFilters,
): Components {
  const total = std.samplesPerFrame;
  const at = (n: number) => x[wrap(n, total)]!;
  const y = new Float32Array(total);
  const u = new Float32Array(total);
  const v = new Float32Array(total);

  // The comb keeps what is inverted one comb delay away on both sides: the chroma.
  const comb = s.separation === 'comb'
    ? x.map((c, n) => (2 * c - at(n - std.combDelay) - at(n + std.combDelay)) / 4)
    : x;
  const hue = std.name === 'NTSC' ? (s.hue * Math.PI) / 180 : 0;

  for (let n = 0; n < total; n++) {
    let chroma = 0, a = 0, b = 0;
    for (let k = 0; k < TAPS; k++) {
      const m = wrap(n + k - MID, total);
      const c = comb[m]!;
      const q = subcarrierQuarter(std, m, frame);
      chroma += filters.trap[k]! * c;
      a += filters.demodulator[k]! * 2 * c * SIN4[q]!;
      b += filters.demodulator[k]! * 2 * c * COS4[q]!;
    }
    const line = lineAt(std, wrap(n - Math.round(timing.offset[lineAt(std, n).line]!), total)).line;
    y[n] = (x[n]! - chroma - timing.black[line]!) * timing.gain;
    if (!timing.color) continue;
    const c = timing.refCos[line]! * Math.cos(hue) - timing.refSin[line]! * Math.sin(hue);
    const q = timing.refSin[line]! * Math.cos(hue) + timing.refCos[line]! * Math.sin(hue);
    u[n] = (a * c + b * q) * timing.gain;
    v[n] = (b * c - a * q) * timing.gain * timing.vSign[line]!;
  }

  const scale = 1 / (1 - std.setup);
  const delay = Math.floor(total / std.lines);
  const average = std.name === 'PAL' && s.palMode === 'delay-line';
  const mix = (c: Float32Array) =>
    c.map((now, n) => (average ? (now + c[wrap(n - delay, total)]!) / 2 : now) * scale);
  return { y: y.map((l) => (l - std.setup) * scale), u: mix(u), v: mix(v) };
}

/** Position in the frame where the decoder shows picture coordinate (x, row). */
export function rasterPosition(std: Standard, timing: LineTiming, x: number, row: number): number {
  const field = row % 2 === std.firstRow ? 0 : 1;
  const line = wrap(std.firstLine[field] + Math.floor(row / 2) + timing.vertical, std.lines);
  const nominal = (line * std.samplesPerFrame) / std.lines;
  return nominal + timing.offset[line]! + std.activeStart + x * std.activeSamples;
}

export function toRgb(y: number, u: number, v: number): [number, number, number] {
  const b = y + u / 0.492;
  const r = y + v / 0.877;
  return [r, (y - 0.299 * r - 0.114 * b) / 0.587, b];
}

/** Draws decoded components as a picture. Values are not limited to 0..1. */
export function toPicture(std: Standard, c: Components, timing: LineTiming, width = 768): Picture {
  const total = std.samplesPerFrame;
  return makePicture(width, std.activeRows, (px, py) => {
    const at = rasterPosition(std, timing, px, Math.floor(py * std.activeRows));
    const n = Math.floor(at);
    const f = at - n;
    const get = (s: Float32Array) => s[wrap(n, total)]! * (1 - f) + s[wrap(n + 1, total)]! * f;
    return toRgb(get(c.y), get(c.u), get(c.v));
  });
}

