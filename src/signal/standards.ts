/** Timing and levels of a colour TV standard. Levels: blanking = 0, white = 1. */
export interface Standard {
  name: string;
  lines: number;
  frameRate: number;
  /** Colour subcarrier in Hz. */
  subcarrier: number;
  /** Four samples per subcarrier cycle. */
  sampleRate: number;
  samplesPerFrame: number;
  /** Visible picture rows, both fields together. */
  activeRows: number;
  /** First picture line of each field, counted from 0. */
  firstLine: readonly [number, number];
  /** Picture row shown by the first line of the first field. */
  firstRow: 0 | 1;
  /** Active picture, in samples from the leading edge of line sync. */
  activeStart: number;
  activeSamples: number;
  /** Line sync width in samples. */
  syncSamples: number;
  burstStart: number;
  burstSamples: number;
  /** Sync tip level and burst peak amplitude. */
  syncLevel: number;
  burstAmplitude: number;
}

const us = (sampleRate: number, microseconds: number) => (sampleRate * microseconds) / 1e6;

const PAL_RATE = 4 * 4_433_618.75;
export const PAL: Standard = {
  name: 'PAL',
  lines: 625,
  frameRate: 25,
  subcarrier: 4_433_618.75,
  sampleRate: PAL_RATE,
  samplesPerFrame: 709_379,
  activeRows: 576,
  firstLine: [22, 335],
  firstRow: 0,
  activeStart: us(PAL_RATE, 10.5),
  activeSamples: us(PAL_RATE, 51.95),
  syncSamples: us(PAL_RATE, 4.7),
  burstStart: us(PAL_RATE, 5.6),
  burstSamples: 40,
  syncLevel: -300 / 700,
  burstAmplitude: 150 / 700,
};

const NTSC_RATE = (4 * 315e6) / 88;
export const NTSC: Standard = {
  name: 'NTSC',
  lines: 525,
  frameRate: 30 / 1.001,
  subcarrier: 315e6 / 88,
  sampleRate: NTSC_RATE,
  samplesPerFrame: 477_750,
  activeRows: 480,
  firstLine: [22, 284],
  firstRow: 1,
  activeStart: us(NTSC_RATE, 9.4),
  activeSamples: us(NTSC_RATE, 52.66),
  syncSamples: us(NTSC_RATE, 4.7),
  burstStart: us(NTSC_RATE, 5.3),
  burstSamples: 36,
  syncLevel: -0.4,
  burstAmplitude: 0.2,
};

/**
 * Line containing sample `n`, and the position inside that line in samples.
 * Integer arithmetic keeps PAL exact although its lines are 1135.0064 samples long.
 */
export function lineAt(std: Standard, n: number): { line: number; pos: number } {
  const line = Math.floor((n * std.lines) / std.samplesPerFrame);
  return { line, pos: (n * std.lines - line * std.samplesPerFrame) / std.lines };
}

/** First sample that belongs to `line`. */
export function lineStart(std: Standard, line: number): number {
  return Math.ceil((line * std.samplesPerFrame) / std.lines);
}

/** Subcarrier phase at sample `n` in quarter turns, continuous across frames. */
export function subcarrierQuarter(std: Standard, n: number, frame: number): number {
  return (n + (frame % 4) * std.samplesPerFrame) % 4;
}

/** Picture row carried by `line`, or -1 for lines outside the picture. */
export function pictureRow(std: Standard, line: number): number {
  const perField = std.activeRows / 2;
  const first = line - std.firstLine[0];
  if (first >= 0 && first < perField) return first * 2 + std.firstRow;
  const second = line - std.firstLine[1];
  if (second >= 0 && second < perField) return second * 2 + (1 - std.firstRow);
  return -1;
}
