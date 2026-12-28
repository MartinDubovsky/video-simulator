import { describe, expect, it } from 'vitest';
import { FieldClock } from '../src/app/clock';
import { Pacer } from '../src/app/pacer';
import { beamLight, beamTime } from '../src/gpu/beam';
import { NTSC, PAL } from '../src/signal/standards';

/** Light of one place during the refreshes of a screen, with the same brightness in every field. */
function refreshes(hit: number, light: number, steps: number, length: number, count: number, soft = false): number[] {
  return Array.from({ length: count }, (_, i) => {
    const time = (i + 1) / steps;
    const to = time - Math.floor(time + 1e-9);
    return beamLight(hit, light, light, { to, steps, length, soft });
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
        for (const soft of [false, true]) {
          const all = refreshes(hit, light, steps, 0.6, Math.round(steps * 500), soft);
          expect(mean(all)).toBeCloseTo(light * 0.6, 2);
          expect(Math.max(...all)).toBeLessThanOrEqual(1 + 1e-9);
        }
      }
    }
  });

  it('gives every row the same flash, only at another time', () => {
    const flash = (hit: number, soft: boolean) => refreshes(hit, 0.45, 5, 0.6, 15, soft).slice(5, 10).sort().map((l) => l.toFixed(6)).join();
    const hits = [0.08, 0.15, 0.22, 0.31, 0.5, 0.63, 0.78, 0.97];
    expect(new Set(hits.map((h) => flash(h, false))).size).toBe(1);
    expect(new Set(hits.map((h) => flash(h, true))).size).toBeGreaterThan(4);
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
    const step = { to: 0.35, steps: 4, length: 0.6, soft: false };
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
    // One refresh in a minute.
    expect((seconds * screen) / steps - passed).toBeCloseTo(1 / 3 / steps, 3);
  });
});

describe('work between the refreshes', () => {
  /** Parts done in every refresh, for frames of `parts` parts that are taken every two fields. */
  function run(steps: number, parts: number): { perRefresh: number[] } {
    const pacer = new Pacer();
    const perRefresh: number[] = [];
    let done = 0;
    for (let i = 0; i < steps * 40; i++) {
      const time = i / steps;
      done = 0;
      const fresh = i % (steps * 2) === 0;
      if (fresh) {
        done = 1; // taking the picture
        const due = time + 2;
        pacer.add(due, ...Array.from({ length: parts }, () => () => { done++; }), () => {
          done++;
        });
      }
      const before = pacer.waiting;
      pacer.work(time, steps, fresh ? 1 : 0);
      expect(before - pacer.waiting).toBe(done - (fresh ? 1 : 0));
      perRefresh.push(done);
    }
    return { perRefresh };
  }

  it('does one part at a time if there is room', () => {
    expect(Math.max(...run(5, 5).perRefresh)).toBe(1);
    expect(Math.max(...run(4, 5).perRefresh)).toBe(1);
  });

  it('does several at once on slow screens, and never leaves anything behind', () => {
    for (const [steps, parts] of [[2, 5], [2, 12], [4, 20], [5, 14]] as const) {
      const { perRefresh } = run(steps, parts);
      const share = (parts + 2) / (steps * 2 - 1);
      expect(Math.max(...perRefresh)).toBeLessThanOrEqual(Math.ceil(share) + 1);
      expect(perRefresh.reduce((a, b) => a + b)).toBe((parts + 2) * 20);
    }
  });

  it('can do everything at once', () => {
    const pacer = new Pacer();
    const order: number[] = [];
    pacer.add(2, () => order.push(1), () => order.push(2));
    pacer.add(3, () => order.push(3));
    pacer.flush();
    expect(order).toEqual([1, 2, 3]);
    expect(pacer.waiting).toBe(0);
  });
});
