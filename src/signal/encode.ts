import { convolve } from './chain-filters';
import type { ChainFilters } from './chain-filters';
import { samplePicture } from './picture';
import type { Picture } from './picture';
import type { EncoderSettings } from './settings';
import { RISE, lineAt, pictureRow, pulseKind, subcarrierQuarter } from './standards';
import type { Standard } from './standards';

export const SIN4 = [0, 1, 0, -1] as const;
export const COS4 = [1, 0, -1, 0] as const;

/** NTSC I/Q axes are the V/U axes turned by 33 degrees. */
const IQ = (33 * Math.PI) / 180;

/** Smooth pulse whose edges take `RISE` samples. */
function pulse(pos: number, start: number, width: number): number {
  const edge = (x: number) => {
    const t = Math.min(Math.max(x / RISE, 0), 1);
    return t * t * (3 - 2 * t);
  };
  return edge(pos - start) * (1 - edge(pos - start - width));
}

/** +1 or -1: the sign of V on a PAL line. Always +1 in NTSC. */
export function vSwitch(std: Standard, line: number, frame: number): number {
  return std.name === 'PAL' && (line + frame) % 2 !== 0 ? -1 : 1;
}

/**
 * Encodes one frame. `first` and `second` are the pictures at the time of each field;
 * a field only takes its own rows from them.
 */
export function encodeFrame(
  std: Standard,
  first: Picture,
  second: Picture,
  frame: number,
  settings: EncoderSettings,
  filters: ChainFilters,
): Float32Array {
  const total = std.samplesPerFrame;
  const luma = new Float32Array(total);
  const a = new Float32Array(total);
  const b = new Float32Array(total);
  const inPicture = new Uint8Array(total);
  const ntsc = std.name === 'NTSC';

  for (let n = 0; n < total; n++) {
    const { line, pos } = lineAt(std, n);
    const row = pictureRow(std, line);
    const x = (pos - std.activeStart) / std.activeSamples;
    const half = Math.floor((n * 2 * std.lines) / total);
    if (row < 0 || x < 0 || x >= 1 || pulseKind(std, half) !== 'line') continue;
    const picture = line < std.firstLine[1] ? first : second;
    const [r, g, bl] = samplePicture(picture, x, (row + 0.5) / std.activeRows);
    const y = 0.299 * r + 0.587 * g + 0.114 * bl;
    const u = 0.492 * (bl - y) * settings.saturation;
    const v = 0.877 * (r - y) * settings.saturation;
    inPicture[n] = 1;
    luma[n] = y;
    a[n] = ntsc ? v * Math.cos(IQ) - u * Math.sin(IQ) : u;
    b[n] = ntsc ? v * Math.sin(IQ) + u * Math.cos(IQ) : v;
  }

  const fa = convolve(filters.chromaA, a);
  const fb = convolve(filters.chromaB, b);
  const out = new Float32Array(total);
  for (let n = 0; n < total; n++) {
    const { line, pos } = lineAt(std, n);
    const q = subcarrierQuarter(std, n, frame);
    const sign = vSwitch(std, line, frame);
    let level = 0;
    if (inPicture[n]) {
      const u = ntsc ? fb[n]! * Math.cos(IQ) - fa[n]! * Math.sin(IQ) : fa[n]!;
      const v = ntsc ? fb[n]! * Math.sin(IQ) + fa[n]! * Math.cos(IQ) : fb[n]!;
      level = std.setup + (1 - std.setup) * (luma[n]! + u * SIN4[q]! + sign * v * COS4[q]!);
    }
    const half = Math.floor((n * 2 * std.lines) / total);
    const kind = pulseKind(std, half);
    const halfPos = (n * 2 * std.lines - half * total) / (2 * std.lines);
    const width =
      kind === 'broad' ? std.broadSamples
      : kind === 'equalizing' ? std.equalizingSamples
      : half % 2 === 0 ? std.syncSamples
      : 0;
    if (width > 0) level += std.syncLevel * pulse(halfPos, 0, width);
    if (kind === 'line' && pulseKind(std, line * 2) === 'line') {
      // NTSC burst lies on -U; PAL burst swings between +135 and -135 degrees.
      const wave = ntsc ? -SIN4[q]! : Math.SQRT1_2 * (sign * COS4[q]! - SIN4[q]!);
      level += std.burstAmplitude * wave * pulse(pos, std.burstStart, std.burstSamples);
    }
    out[n] = level;
  }
  return out;
}
