import { describe, expect, it } from 'vitest';
import { colorBars, makePicture } from '../src/signal/picture';
import { noiseFromSnr } from '../src/signal/settings';
import { NTSC, PAL, lineStart, pulseKind, subcarrierQuarter } from '../src/signal/standards';
import { angleBetween, area, chroma, pass, rms } from './helpers';

const grey = (level: number, rows: number) => makePicture(32, rows, () => [level, level, level]);

describe.each([PAL, NTSC])('$name encoder', (std) => {
  const { encoded } = pass(std, grey(1, std.activeRows));
  const line = 100;
  const start = lineStart(std, line);

  it('uses the nominal levels', () => {
    expect(encoded[start + 40]).toBeCloseTo(std.syncLevel, 2);
    expect(encoded[start + Math.floor(std.syncSamples) + 8]).toBeCloseTo(0, 2);
    expect(encoded[start + 600]).toBeCloseTo(1, 2);
    const burst = encoded.slice(start + Math.round(std.burstStart) + 8, start + Math.round(std.burstStart) + 28);
    // In PAL the burst is sampled 45 degrees off its peaks.
    expect(rms(burst) * Math.SQRT2).toBeCloseTo(std.burstAmplitude, 2);
  });

  it('carries no subcarrier in a grey picture', () => {
    const picture = encoded.slice(start + 300, start + 800);
    expect(Math.max(...picture) - Math.min(...picture)).toBeLessThan(0.001);
  });

  it('places the vertical pulses of both fields', () => {
    const half = std.samplesPerFrame / std.lines / 2;
    const low = (h: number) => encoded[Math.round(h * half + half * 0.5)]! < std.syncLevel / 2;
    for (const begin of std.broadStart) {
      for (let j = 0; j < std.verticalPulses; j++) {
        expect(low(begin + j)).toBe(true);
        expect(pulseKind(std, begin + std.verticalPulses + j)).toBe('equalizing');
        expect(low(begin + std.verticalPulses + j)).toBe(false);
      }
    }
  });
});

it('swings the PAL burst between +135 and -135 degrees and keeps the NTSC burst at 180', () => {
  const signals = {
    PAL: pass(PAL, grey(0, 576), {}, {}, 0),
    NTSC: pass(NTSC, grey(0, 480), {}, {}, 0),
  };
  const angle = (std: typeof PAL, line: number) => {
    const { encoded } = signals[std.name as 'PAL' | 'NTSC'];
    let u = 0, v = 0;
    for (let i = 8; i < 28; i++) {
      const n = lineStart(std, line) + Math.round(std.burstStart) + i;
      const q = subcarrierQuarter(std, n, 0);
      u += encoded[n]! * [0, 1, 0, -1][q]!;
      v += encoded[n]! * [1, 0, -1, 0][q]!;
    }
    return (Math.atan2(v, u) * 180) / Math.PI;
  };
  expect(angle(PAL, 100)).toBeCloseTo(135, 0);
  expect(angle(PAL, 101)).toBeCloseTo(-135, 0);
  expect(Math.abs(angle(NTSC, 100))).toBeCloseTo(180, 0);
  expect(Math.abs(angle(NTSC, 101))).toBeCloseTo(180, 0);
});

const bars = [PAL, NTSC].flatMap((std) => (['notch', 'comb'] as const).map((separation) => ({ std, separation })));
describe.each(bars)('$std.name colour bars, $separation', ({ std, separation }) => {
  it('survive a clean chain', () => {
    const source = colorBars(std);
    const { picture } = pass(std, source, {}, { separation });
    for (let bar = 0; bar < 8; bar++) {
      const x = (bar + 0.5) / 8;
      area(picture, x, 0.5).forEach((v, c) => expect(Math.abs(v - area(source, x, 0.5)[c]!)).toBeLessThan(0.03));
    }
  });
});

describe('phase error of 20 degrees', () => {
  const red = 5.5 / 8;
  const reference = (std: typeof PAL) => chroma(area(colorBars(std), red, 0.5));

  it('turns the hue in NTSC, and the tint control turns it back', () => {
    const wrong = chroma(area(pass(NTSC, colorBars(NTSC), { phaseStatic: 20 }).picture, red, 0.5));
    expect(angleBetween(wrong[0], reference(NTSC)[0])).toBeCloseTo(20, 0);
    const fixed = chroma(area(pass(NTSC, colorBars(NTSC), { phaseStatic: 20 }, { hue: 20 }).picture, red, 0.5));
    expect(Math.abs(angleBetween(fixed[0], reference(NTSC)[0]))).toBeLessThan(2);
  });

  it('only costs saturation in PAL with a delay line', () => {
    const [angle, length] = chroma(area(pass(PAL, colorBars(PAL), { phaseStatic: 20 }).picture, red, 0.5));
    expect(Math.abs(angleBetween(angle, reference(PAL)[0]))).toBeLessThan(2);
    expect(length / reference(PAL)[1]).toBeCloseTo(Math.cos(Math.PI / 9), 1);
  });

  it('alternates from line to line in simple PAL', () => {
    const { picture } = pass(PAL, colorBars(PAL), { phaseStatic: 20 }, { palMode: 'simple' });
    // Neighbouring lines of one field are two rows apart.
    const a = chroma(area(picture, red, 0.5, 1))[0];
    const b = chroma(area(picture, red, 0.5 + 2 / 576, 1))[0];
    expect(Math.abs(angleBetween(a, b))).toBeCloseTo(40, -0.5);
  });
});

it('sees false colour in fine monochrome lines with a notch, less with a comb', () => {
  const cycles = (NTSC.subcarrier * NTSC.activeSamples) / NTSC.sampleRate;
  const lines = makePicture(960, 480, (x) => {
    const level = 0.5 + 0.3 * Math.sin(2 * Math.PI * cycles * x);
    return [level, level, level];
  });
  const notch = pass(NTSC, lines).components;
  const comb = pass(NTSC, lines, {}, { separation: 'comb' }).components;
  const span = [lineStart(NTSC, 100) + 300, lineStart(NTSC, 100) + 800] as const;
  expect(rms(notch.u.slice(...span)) + rms(notch.v.slice(...span))).toBeGreaterThan(0.1);
  expect(rms(comb.u.slice(...span)) + rms(comb.v.slice(...span))).toBeLessThan(0.03);
});

describe('sync', () => {
  it.each([
    { std: PAL, name: '300 samples', shift: 300 },
    { std: PAL, name: '100 lines', shift: 113_501 },
    { std: NTSC, name: '100 lines', shift: 91_000 },
  ])('$std.name recovers a picture displaced by $name', ({ std, shift }) => {
    const { timing, picture } = pass(std, colorBars(std), {}, {}, 1, shift);
    expect(timing.verticalLock).toBe(true);
    const source = colorBars(std);
    const y = (rgb: number[]) => 0.299 * rgb[0]! + 0.587 * rgb[1]! + 0.114 * rgb[2]!;
    for (const x of [0.07, 0.19, 0.55]) {
      expect(y(area(picture, x, 0.3))).toBeCloseTo(y(area(source, x, 0.3)), 1);
    }
  });

  it('stays exact on a clean signal', () => {
    for (const std of [PAL, NTSC]) {
      const { timing } = pass(std, colorBars(std), {}, { agc: 'sync' });
      expect(Math.max(...timing.offset.map(Math.abs))).toBeLessThan(0.3);
      expect(timing.vertical).toBe(0);
      expect(timing.gain).toBeCloseTo(1, 1);
    }
  });

  it('does not change the brightness when the sync pulses are cut', () => {
    for (const std of [PAL, NTSC]) {
      const white = (syncClip: number, agc: 'off' | 'carrier' | 'sync') =>
        area(pass(std, colorBars(std), { syncClip }, { agc }).picture, 0.07, 0.3)[1]!;
      expect(Math.abs(white(0.25, 'off') - white(1, 'off'))).toBeLessThan(0.02);
      // The carrier only gets weaker by a fifth.
      expect(white(1, 'carrier')).toBeCloseTo(white(1, 'off'), 1);
      expect(white(0.25, 'carrier') / white(1, 'carrier')).toBeLessThan(1.3);
      // What recorders measure is misled by it.
      expect(white(0.5, 'sync') / white(1, 'sync')).toBeGreaterThan(1.3);
    }
  });

  it('corrects a weak signal only if the input has automatic gain', () => {
    const white = (level: number, agc: 'off' | 'sync') =>
      area(pass(PAL, colorBars(PAL), { level }, { agc }).picture, 0.07, 0.3)[1]!;
    expect(white(0.5, 'off') / white(1, 'off')).toBeCloseTo(0.5, 1);
    expect(white(0.5, 'sync') / white(1, 'sync')).toBeCloseTo(1, 1);
  });

  it('keeps the black level through the vertical pulses', () => {
    const { timing } = pass(PAL, colorBars(PAL));
    expect(Math.max(...timing.black.map(Math.abs))).toBeLessThan(0.01);
  });

  it('rolls and yields finite values without sync at 0 dB', () => {
    const { timing, picture } = pass(PAL, colorBars(PAL), { syncClip: 0, noise: noiseFromSnr(0) });
    expect(timing.verticalLock).toBe(false);
    expect(timing.vertical).toBe(7);
    expect(picture.data.every(Number.isFinite)).toBe(true);
  });

  it('switches colour off when there is no usable burst', () => {
    const { components } = pass(PAL, colorBars(PAL), { bandwidth: 2e6 });
    expect(rms(components.u)).toBe(0);
  });
});
