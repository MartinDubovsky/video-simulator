import { describe, expect, it } from 'vitest';
import { NTSC, PAL } from '../src/signal/standards';
import type { Standard } from '../src/signal/standards';
import { rasterWindow } from '../src/signal/window';
import type { Area } from '../src/signal/window';

const windowOf = (std: Standard, area: Area, surroundings = 1, hidden = 0.04) =>
  rasterWindow(std, { area, surroundings, hidden });

describe.each([PAL, NTSC])('$name raster window', (std) => {
  it('shows exactly the picture in 4:3', () => {
    expect(windowOf(std, 'picture')).toEqual({ x0: 0, x1: 1, row0: 0, row1: std.activeRows, aspect: 4 / 3 });
  });

  it('shows every line of the frame exactly once in full view', () => {
    const { row0, row1 } = windowOf(std, 'full');
    const lines = [];
    for (let row = row0; row < row1; row++) {
      const parity = Math.abs(row % 2);
      lines.push(std.firstLine[parity === std.firstRow ? 0 : 1] + (row - parity) / 2);
    }
    expect(lines.sort((a, b) => a - b)).toEqual(Array.from({ length: std.lines }, (_, l) => l));
  });

  it('reaches from the front porch before sync to the next sync in full view', () => {
    const { x0, x1 } = windowOf(std, 'full');
    const pos = (x: number) => std.activeStart + x * std.activeSamples;
    expect(pos(x0)).toBeLessThan(0);
    expect(pos(x0)).toBeGreaterThan(-30);
    expect(pos(x1)).toBeCloseTo(std.samplesPerFrame / std.lines, 6);
  });

  it('keeps the picture 4:3 when more or less of it is visible', () => {
    const some = [windowOf(std, 'cropped'), windowOf(std, 'full'), windowOf(std, 'full', 0.37), windowOf(std, 'cropped', 1, 0.09)];
    for (const w of some) {
      const pictureShape = (w.aspect / (w.x1 - w.x0)) * ((w.row1 - w.row0) / std.activeRows);
      expect(pictureShape).toBeCloseTo(4 / 3, 6);
    }
  });

  it('opens gradually from the exact picture to the full signal', () => {
    expect(windowOf(std, 'full', 0)).toEqual(windowOf(std, 'picture'));
    const [half, full] = [windowOf(std, 'full', 0.5), windowOf(std, 'full')];
    expect(half.x0).toBeCloseTo(full.x0 / 2, 6);
    expect(half.row0).toBe(full.row0 / 2);
    expect(half.row1).toBeLessThanOrEqual(full.row1);
  });
});
