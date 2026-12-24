import { expect, it } from 'vitest';
import { colorBars } from '../src/signal/picture';
import { NO_IMPAIRMENT, noiseFromSnr } from '../src/signal/settings';
import type { ImpairmentSettings } from '../src/signal/settings';
import { NTSC, PAL, lineStart } from '../src/signal/standards';
import { impair } from '../src/signal/impair';
import { pass, rms } from './helpers';

const { encoded, filters } = pass(PAL, colorBars(PAL));
const run = (s: Partial<ImpairmentSettings>, frame = 1) => impair(PAL, encoded, frame, { ...NO_IMPAIRMENT, ...s }, filters);
const difference = (a: Float32Array, b = encoded) => a.map((v, n) => v - b[n]!);

it('changes nothing when everything is off', () => expect(run({})).toEqual(encoded));

it.each([0, 20, 40])('adds noise at %i dB, repeatably', (db) => {
  const s = { noise: noiseFromSnr(db), seed: 5 };
  expect(-20 * Math.log10(rms(difference(run(s))))).toBeCloseTo(db, 1);
  expect(run(s)).toEqual(run(s));
  expect(run(s)).not.toEqual(run({ ...s, seed: 6 }));
  expect(run(s, 1)).not.toEqual(run(s, 2));
});

it('adds a delayed copy', () => {
  const out = difference(run({ echoGain: -0.3, echoDelay: 40 }));
  for (const n of [5000, 100_000, 400_000]) expect(out[n]).toBeCloseTo(-0.3 * encoded[n - 40]!, 5);
});

it('adds a carrier that continues across frames', () => {
  const s = { carrierHz: 1e6, carrierLevel: 0.2 };
  expect(rms(difference(run(s)))).toBeCloseTo(0.2 * Math.SQRT1_2, 3);
  const wave = (n: number, frame: number) => 0.2 * Math.sin(2 * Math.PI * 1e6 * ((n + frame * PAL.samplesPerFrame) / PAL.sampleRate));
  expect(difference(run(s, 3))[1234]).toBeCloseTo(wave(1234, 3), 2);
});

it('adds mains hum with one period per PAL field', () => {
  const out = difference(run({ humHz: 50, humLevel: 0.3 }, 0));
  expect(out[Math.round(PAL.samplesPerFrame / 8)]).toBeCloseTo(0.3, 3);
  expect(out[Math.round((PAL.samplesPerFrame * 3) / 8)]).toBeCloseTo(-0.3, 3);
});

it('scales the level and clips only the sync', () => {
  const out = run({ level: 0.5, syncClip: 0.6 });
  const start = lineStart(PAL, 100);
  expect(out[start + 40]).toBeCloseTo(PAL.syncLevel * 0.6 * 0.5, 4);
  expect(out[start + 220]).toBeCloseTo(encoded[start + 220]! * 0.5, 4);
});

it('turns only the chroma of the picture, not the burst', () => {
  const out = difference(run({ phaseStatic: 30 }));
  const start = lineStart(PAL, 100);
  expect(rms(out.slice(start + 60, start + 150))).toBeLessThan(0.001);
  expect(rms(out.slice(start + 320, start + 400))).toBeGreaterThan(0.05);
});

it('displaces lines by the requested amount', () => {
  const { timing } = pass(NTSC, colorBars(NTSC), { jitter: 6 }, { flywheel: 1 });
  expect(rms(timing.offset.slice(30))).toBeGreaterThan(5);
  expect(rms(timing.offset.slice(30))).toBeLessThan(7);
});

it('limits the bandwidth', () => {
  const s = { carrierHz: 5e6, carrierLevel: 0.5, bandwidth: 3e6 };
  const f = pass(PAL, colorBars(PAL), s).filters;
  const clean = impair(PAL, encoded, 1, { ...NO_IMPAIRMENT, bandwidth: 3e6 }, f);
  expect(rms(difference(impair(PAL, encoded, 1, { ...NO_IMPAIRMENT, ...s }, f), clean))).toBeLessThan(0.002);
});
