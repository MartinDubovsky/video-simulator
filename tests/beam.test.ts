import { describe, expect, it } from 'vitest';
import { FieldClock } from '../src/app/clock';
import { beamLight, beamTime } from '../src/gpu/beam';
import { NTSC, PAL } from '../src/signal/standards';

/** Light of one place during the refreshes of a screen, with the same brightness in every field. */
function refreshes(hit: number, light: number, steps: number, length: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => {
    const time = (i + 1) / steps;
    const to = time - Math.floor(time + 1e-9);
    return beamLight(hit, light, light, { from: to - 1 / steps, to, length });
  });
}
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

describe('moving beam', () => {
  it('reaches the last row at the end of the field', () => {
    for (const std of [PAL, NTSC]) {
      expect(beamTime(std, std.activeRows)).toBe(1);
      expect(beamTime(std, 0)).toBeGreaterThan(0.07);
      expect(beamTime(std, 0)).toBeLessThan(0.09);
    }
  });

  it.each([2, 2.4, 4, 4.004, 5, 2.88])('gives every row the same light with %f refreshes per field', (steps) => {
    for (const hit of [0.08, 0.3, 0.5, 0.77, 0.99]) {
      for (const light of [0.02, 0.4, 1]) {
        const all = refreshes(hit, light, steps, 0.6, Math.round(steps * 500));
        expect(mean(all)).toBeCloseTo(light * 0.6, 2);
        expect(Math.max(...all)).toBeLessThanOrEqual(1 + 1e-9);
      }
    }
  });

  it('lights the rows one after the other', () => {
    const brightest = [0.1, 0.4, 0.6, 0.9].map((hit) => {
      const all = refreshes(hit, 0.3, 4, 0.5, 8).slice(4);
      return all.indexOf(Math.max(...all));
    });
    expect(brightest).toEqual([0, 1, 2, 3]);
    // Most of the time a place is dark, which is what keeps motion sharp.
    expect(refreshes(0.3, 0.3, 4, 0.5, 8).slice(4).filter((l) => l === 0).length).toBeGreaterThanOrEqual(2);
  });

  it('starts the new field above and still shows the last one below', () => {
    const step = { from: 0.1, to: 0.35, length: 0.6 };
    expect(beamLight(0.2, 1, 0, step)).toBeGreaterThan(0);
    expect(beamLight(0.2, 0, 1, step)).toBe(0);
    expect(beamLight(0.9, 1, 0, step)).toBe(0);
    expect(beamLight(0.9, 0, 1, step)).toBeGreaterThan(0);
  });
});

describe('field clock with a moving beam', () => {
  it.each([[240, 59.94, 4], [240, 50, 5], [120, 59.94, 2], [144, 50, 3]])('drifts slowly at %i Hz', (screen, rate, steps) => {
    const clock = new FieldClock();
    const times = Array.from({ length: screen * 40 }, (_, i) => {
      clock.tick((i * 1000) / screen, rate, true, true);
      return clock.time;
    });
    expect(clock.steps).toBeCloseTo(steps, 2);
    const seconds = 20;
    const passed = times.at(-1)! - times.at(-1 - seconds * screen)!;
    // One refresh in ten seconds.
    expect((seconds * screen) / steps - passed).toBeCloseTo(2 / steps, 2);
  });
});
