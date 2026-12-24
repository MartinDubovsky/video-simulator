import { describe, expect, it } from 'vitest';
import { NTSC, PAL, lineAt, lineStart, pictureRow, subcarrierQuarter } from '../src/signal/standards';

describe.each([
  { std: PAL, frameSamples: 709_379, colorFrames: 4 },
  { std: NTSC, frameSamples: 477_750, colorFrames: 2 },
])('$std.name', ({ std, frameSamples, colorFrames }) => {
  it('has the expected number of samples per frame', () => {
    expect(std.samplesPerFrame).toBe(frameSamples);
    expect(std.sampleRate / std.frameRate).toBeCloseTo(frameSamples, 0);
  });

  it('repeats the subcarrier phase only after a full colour frame sequence', () => {
    const start = Array.from({ length: colorFrames + 1 }, (_, f) => subcarrierQuarter(std, 0, f));
    expect(start[colorFrames]).toBe(start[0]);
    expect(new Set(start.slice(0, colorFrames)).size).toBe(colorFrames);
  });

  it('continues the subcarrier across a frame boundary', () => {
    const last = subcarrierQuarter(std, std.samplesPerFrame - 1, 0);
    expect(subcarrierQuarter(std, 0, 1)).toBe((last + 1) % 4);
  });

  it('assigns every sample to a line and a position inside it', () => {
    const perLine = std.samplesPerFrame / std.lines;
    for (let line = 0; line < std.lines; line++) {
      const n = lineStart(std, line);
      expect(lineAt(std, n).line).toBe(line);
      expect(lineAt(std, n).pos).toBeLessThan(1);
      if (n > 0) expect(lineAt(std, n - 1).line).toBe(line - 1);
      expect(lineAt(std, n + 500).pos).toBeCloseTo(n + 500 - line * perLine, 3);
    }
  });

  it('maps active lines to every picture row exactly once', () => {
    const rows = Array.from({ length: std.lines }, (_, l) => pictureRow(std, l)).filter((r) => r >= 0);
    expect(rows.sort((a, b) => a - b)).toEqual(Array.from({ length: std.activeRows }, (_, i) => i));
  });
});

it('puts the second NTSC field above the first and the second PAL field below it', () => {
  expect(pictureRow(PAL, PAL.firstLine[1])).toBe(pictureRow(PAL, PAL.firstLine[0]) + 1);
  expect(pictureRow(NTSC, NTSC.firstLine[1])).toBe(pictureRow(NTSC, NTSC.firstLine[0]) - 1);
});
