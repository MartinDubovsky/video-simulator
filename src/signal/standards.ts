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
  /** Black level above blanking (the NTSC "setup"). */
  setup: number;
  /** Half-line where the broad vertical sync pulses of each field start. */
  broadStart: readonly [number, number];
  /** Broad pulses per field; as many equalising pulses come before and after them. */
  verticalPulses: number;
  equalizingSamples: number;
  broadSamples: number;
  /** Back porch part used for black-level clamping: whole subcarrier cycles from the burst start. */
  clampSamples: number;
  /** Delay after which the subcarrier is inverted: two lines in PAL, one in NTSC. */
  combDelay: number;
  /** Millivolts per unit of level. */
  millivolts: number;
}

/** Rise time of sync and burst edges, in samples (about 0.25 us). */
export const RISE = 4;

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
  setup: 0,
  broadStart: [0, 625],
  verticalPulses: 5,
  equalizingSamples: us(PAL_RATE, 2.35),
  broadSamples: us(PAL_RATE, 27.3),
  clampSamples: 80,
  combDelay: 2270,
  millivolts: 700,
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
  setup: 0.075,
  broadStart: [6, 531],
  verticalPulses: 6,
  equalizingSamples: us(NTSC_RATE, 2.3),
  broadSamples: us(NTSC_RATE, 27.1),
  clampSamples: 52,
  combDelay: 910,
  millivolts: 714,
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

/** Kind of sync pulse that starts at the beginning of half-line `half`. */
export function pulseKind(std: Standard, half: number): 'line' | 'broad' | 'equalizing' {
  const total = std.lines * 2;
  for (const start of std.broadStart) {
    const offset = (half - start + total) % total;
    if (offset < std.verticalPulses) return 'broad';
    if (offset < 2 * std.verticalPulses || offset >= total - std.verticalPulses) return 'equalizing';
  }
  return 'line';
}
