import { expect, it } from 'vitest';
import { BLOCKS, defaults, toSettings } from '../src/app/controls';
import { PRESETS, applyPreset, mergeStored, presetValues } from '../src/app/presets';
import { complexSpectrum } from '../src/probes/analysis';
import { PAL } from '../src/signal/standards';

it('presets only use existing settings, within their range', () => {
  const known = defaults();
  const ranges = new Map(BLOCKS.flatMap((b) => b.controls).map((c) => [c.id, c]));
  for (const { name, values } of PRESETS) {
    for (const [key, value] of Object.entries(values)) {
      expect(typeof value, `${name}: ${key}`).toBe(typeof known[key]);
      const c = ranges.get(key);
      if (c?.kind === 'range') expect(Number(value) >= c.min && Number(value) <= c.max, `${name}: ${key}`).toBe(true);
      if (c?.kind === 'choice') expect(c.options.map(([v]) => v)).toContain(value);
    }
  }
});

it('a preset replaces the look but keeps the source settings', () => {
  const current = { ...defaults(), std: 'NTSC', fit: 'letterbox', 'noise.on': true };
  const next = applyPreset(PRESETS.find((p) => p.name === 'Rented tape')!, current);
  expect(next).toMatchObject({ std: 'NTSC', fit: 'letterbox', 'noise.on': false, 'tape.on': true });
  expect(applyPreset({ name: '', note: '', values: presetValues(next) }, current)).toEqual(next);
});

it('damaged or outdated storage falls back to defaults', () => {
  expect(mergeStored(null)).toEqual(defaults());
  expect(mergeStored({ snr: 'loud', gone: 5, wear: 70 })).toEqual({ ...defaults(), wear: 70 });
});

it('settings start with tape and channel off', () => {
  const s = toSettings(defaults(), PAL);
  expect(s.tape.on).toBe(false);
  expect(s.channel.on).toBe(false);
  expect(s.channel.echoGain).toBe(0);
});

it('complex spectrum tells positive from negative frequencies', () => {
  const x = new Float32Array(2 * 8192);
  for (let n = 0; n < 8192; n++) {
    x[n * 2] = 0.1 * Math.cos((2 * Math.PI * 300 * n) / 2048);
    x[n * 2 + 1] = 0.1 * Math.sin((2 * Math.PI * 300 * n) / 2048);
  }
  const db = complexSpectrum(x);
  expect(db.indexOf(Math.max(...db))).toBe(1024 + 300);
  expect(db[1324]).toBeCloseTo(-20, 1);
  expect(db[1024 - 300]).toBeLessThan(-80);
});
