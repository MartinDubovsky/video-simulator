import type { Standard } from './standards';

/** RGB picture, 0..1, three values per pixel. */
export interface Picture {
  width: number;
  height: number;
  data: Float32Array;
}

/** Width of source pictures. The pixels are not square: any width stands for a 4:3 picture. */
export const SOURCE_WIDTH = 960;

export function makePicture(
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly [number, number, number],
): Picture {
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel((x + 0.5) / width, (y + 0.5) / height), (y * width + x) * 3);
  }
  return { width, height, data };
}

/** Bilinear sample at relative coordinates, with the edges extended. */
export function samplePicture(p: Picture, u: number, v: number): [number, number, number] {
  const x = Math.min(Math.max(u * p.width - 0.5, 0), p.width - 1);
  const y = Math.min(Math.max(v * p.height - 0.5, 0), p.height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, p.width - 1);
  const y1 = Math.min(y0 + 1, p.height - 1);
  const at = (xi: number, yi: number, c: number) => p.data[(yi * p.width + xi) * 3 + c]!;
  return [0, 1, 2].map((c) => {
    const top = at(x0, y0, c) * (1 - x + x0) + at(x1, y0, c) * (x - x0);
    const bottom = at(x0, y1, c) * (1 - x + x0) + at(x1, y1, c) * (x - x0);
    return top * (1 - y + y0) + bottom * (y - y0);
  }) as [number, number, number];
}

const BARS = [[1, 1, 1], [1, 1, 0], [0, 1, 1], [0, 1, 0], [1, 0, 1], [1, 0, 0], [0, 0, 1], [0, 0, 0]] as const;

/** Colour bars at 75 % amplitude with a full white first bar. */
export function colorBars(std: Standard): Picture {
  return makePicture(SOURCE_WIDTH, std.activeRows, (x) => {
    const i = Math.min(7, Math.floor(x * 8));
    const [r, g, b] = BARS[i]!;
    const a = i === 0 ? 1 : 0.75;
    return [r * a, g * a, b * a];
  });
}

export const SWEEP_START_HZ = 0.5e6;
export const SWEEP_END_HZ = 6e6;

/** Monochrome lines whose frequency rises from left to right. */
export function frequencySweep(std: Standard): Picture {
  const seconds = std.activeSamples / std.sampleRate;
  return makePicture(SOURCE_WIDTH, std.activeRows, (x) => {
    const cycles = seconds * (SWEEP_START_HZ * x + ((SWEEP_END_HZ - SWEEP_START_HZ) * x * x) / 2);
    const level = 0.5 + 0.4 * Math.sin(2 * Math.PI * cycles);
    return [level, level, level];
  });
}

/** Rings that get finer towards the edges and reveal false colour in every direction. */
export function zonePlate(std: Standard): Picture {
  return makePicture(SOURCE_WIDTH, std.activeRows, (x, y) => {
    const dx = (x - 0.5) * 4;
    const dy = (y - 0.5) * 3;
    const level = 0.5 + 0.45 * Math.cos(66 * (dx * dx + dy * dy));
    return [level, level, level];
  });
}
