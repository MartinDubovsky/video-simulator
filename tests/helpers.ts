import { designFilters } from '../src/signal/chain-filters';
import { decodeFrame, toPicture } from '../src/signal/decode';
import { encodeFrame } from '../src/signal/encode';
import { impair } from '../src/signal/impair';
import type { Picture } from '../src/signal/picture';
import { DECODER_DEFAULTS, ENCODER_DEFAULTS, NO_IMPAIRMENT } from '../src/signal/settings';
import type { DecoderSettings, ImpairmentSettings } from '../src/signal/settings';
import type { Standard } from '../src/signal/standards';
import { FREE_RUNNING, findSync } from '../src/signal/sync';

export function pass(
  std: Standard,
  picture: Picture,
  impairments: Partial<ImpairmentSettings> = {},
  decoder: Partial<DecoderSettings> = {},
  frame = 1,
  shift = 0,
) {
  const imp = { ...NO_IMPAIRMENT, ...impairments };
  const dec = { ...DECODER_DEFAULTS, ...decoder };
  const filters = designFilters(std, ENCODER_DEFAULTS, imp, dec);
  const encoded = encodeFrame(std, picture, picture, frame, ENCODER_DEFAULTS, filters);
  let received = impair(std, encoded, frame, imp, filters);
  if (shift) received = received.map((_, n) => received[(n - shift + received.length) % received.length]!);
  const timing = findSync(std, received, frame, FREE_RUNNING, dec);
  const components = decodeFrame(std, received, timing, frame, dec, filters);
  return { encoded, received, timing, components, picture: toPicture(std, components, timing), filters };
}

/** Mean RGB of a small area around relative coordinates, over an even number of rows. */
export function area(p: Picture, x: number, y: number, rows = 16): number[] {
  const cx = Math.round(x * p.width);
  const cy = Math.round(y * p.height);
  const sum = [0, 0, 0];
  for (let j = 0; j < rows; j++) {
    for (let i = -6; i < 6; i++) {
      for (let c = 0; c < 3; c++) sum[c]! += p.data[((cy + j) * p.width + cx + i) * 3 + c]!;
    }
  }
  return sum.map((v) => v / (rows * 12));
}

/** Colour difference vector as [angle in degrees, length]. */
export function chroma([r, g, b]: number[]): [number, number] {
  const y = 0.299 * r! + 0.587 * g! + 0.114 * b!;
  const u = 0.492 * (b! - y);
  const v = 0.877 * (r! - y);
  return [(Math.atan2(v, u) * 180) / Math.PI, Math.hypot(u, v)];
}

export const angleBetween = (a: number, b: number): number => ((a - b + 540) % 360) - 180;
export const rms = (x: ArrayLike<number>): number =>
  Math.sqrt(Array.from(x).reduce((s, v) => s + v * v, 0) / x.length);
