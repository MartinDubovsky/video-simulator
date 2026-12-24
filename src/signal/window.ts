import type { Standard } from './standards';

/** How much of the scanned frame the screen shows. */
export type Area = 'cropped' | 'picture' | 'full';

/** Share of the picture that a home TV hides behind each edge of its frame. */
const HIDDEN = 0.04;

/** Visible part of the raster. x counts picture widths, rows count picture rows; 0 is the picture's top left. */
export interface RasterWindow {
  x0: number;
  x1: number;
  row0: number;
  row1: number;
  /** Width to height on screen, so that the picture itself stays 4:3. */
  aspect: number;
}

export function rasterWindow(std: Standard, area: Area): RasterWindow {
  const rows = std.activeRows;
  let x0 = 0, x1 = 1, row0 = 0, row1 = rows;
  if (area === 'cropped') {
    x0 = HIDDEN;
    x1 = 1 - HIDDEN;
    row0 = Math.round(rows * HIDDEN);
    row1 = rows - row0;
  } else if (area === 'full') {
    // One whole line, plus the front porch once more on the left, and every line of the frame.
    const period = std.samplesPerFrame / std.lines;
    const porch = period - std.activeStart - std.activeSamples;
    x0 = -(std.activeStart + porch) / std.activeSamples;
    x1 = 1 + porch / std.activeSamples;
    row0 = -2 * std.firstLine[0];
    row1 = row0 + std.lines;
  }
  return { x0, x1, row0, row1, aspect: ((4 / 3) * (x1 - x0) * rows) / (row1 - row0) };
}
