import { describe, expect, it } from 'vitest';
import { NTSC, PAL } from '../src/signal/standards';
import { rasterWindow } from '../src/signal/window';

describe.each([PAL, NTSC])('$name raster window', (std) => {
  it('shows exactly the picture in 4:3', () => {
    expect(rasterWindow(std, 'picture')).toEqual({ x0: 0, x1: 1, row0: 0, row1: std.activeRows, aspect: 4 / 3 });
  });

  it('shows every line of the frame exactly once in full view', () => {
    const { row0, row1 } = rasterWindow(std, 'full');
    const lines = [];
    for (let row = row0; row < row1; row++) {
      const parity = Math.abs(row % 2);
      lines.push(std.firstLine[parity === std.firstRow ? 0 : 1] + (row - parity) / 2);
    }
    expect(lines.sort((a, b) => a - b)).toEqual(Array.from({ length: std.lines }, (_, l) => l));
  });

  it('reaches from the front porch before sync to the next sync in full view', () => {
    const { x0, x1 } = rasterWindow(std, 'full');
    const pos = (x: number) => std.activeStart + x * std.activeSamples;
    expect(pos(x0)).toBeLessThan(0);
    expect(pos(x0)).toBeGreaterThan(-30);
    expect(pos(x1)).toBeCloseTo(std.samplesPerFrame / std.lines, 6);
  });

  it('keeps the picture 4:3 when more or less of it is visible', () => {
    for (const area of ['cropped', 'full'] as const) {
      const w = rasterWindow(std, area);
      const pictureShape = (w.aspect / (w.x1 - w.x0)) * ((w.row1 - w.row0) / std.activeRows);
      expect(pictureShape).toBeCloseTo(4 / 3, 6);
    }
  });
});
