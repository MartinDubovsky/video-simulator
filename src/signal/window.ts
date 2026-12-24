import type { Standard } from './standards';

/** How much of the scanned frame the screen shows. */
export type Area = 'cropped' | 'picture' | 'full';

export interface AreaSettings {
  area: Area;
  /** For `full`: share of the blanking area that is visible, 0..1. */
  surroundings: number;
  /** For `cropped`: share of the picture behind each edge of the frame. */
  hidden: number;
}

/** Visible part of the raster. x counts picture widths, rows count picture rows; 0 is the picture's top left. */
export interface RasterWindow {
  x0: number;
  x1: number;
  row0: number;
  row1: number;
  /** Width to height on screen, so that the picture itself stays 4:3. */
  aspect: number;
}

export function rasterWindow(std: Standard, { area, surroundings, hidden }: AreaSettings): RasterWindow {
  const rows = std.activeRows;
  let x0 = 0, x1 = 1, row0 = 0, row1 = rows;
  if (area === 'cropped') {
    x0 = hidden;
    x1 = 1 - hidden;
    row0 = Math.round(rows * hidden);
    row1 = rows - row0;
  } else if (area === 'full') {
    // One whole line, plus the front porch once more on the left, and every line of the frame.
    const period = std.samplesPerFrame / std.lines;
    const porch = period - std.activeStart - std.activeSamples;
    x0 = 0 - ((std.activeStart + porch) / std.activeSamples) * surroundings;
    x1 = 1 + (porch / std.activeSamples) * surroundings;
    const above = 2 * std.firstLine[0];
    row0 = 0 - Math.round(above * surroundings);
    row1 = rows + Math.round((std.lines - above - rows) * surroundings);
  }
  return { x0, x1, row0, row1, aspect: ((4 / 3) * (x1 - x0) * rows) / (row1 - row0) };
}
