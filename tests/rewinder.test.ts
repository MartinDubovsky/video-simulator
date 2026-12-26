import { afterEach, describe, expect, it, vi } from 'vitest';
import { REWIND_SLOTS, Rewinder } from '../src/app/rewinder';
import type { GroupReader } from '../src/app/rewinder';
import { SearchHistory } from '../src/app/search-history';

afterEach(() => vi.useRealTimers());

/** A video with a key picture every `group` seconds, on a device that needs `ms` per picture. */
function video(group: number, ms: number, fps = 60) {
  const log = { decoded: 0, active: 0, most: 0 };
  const reader: GroupReader = {
    async before(time) {
      if (time <= 1e-6) return undefined;
      const start = Math.floor((time - 1e-6) / group) * group;
      return {
        start,
        async decode({ until, sparse, want, take, running }) {
          log.most = Math.max(log.most, ++log.active);
          for (let i = 0; start + i / fps <= until + 1e-6 && running(); i++) {
            // Two of three pictures can be left out.
            if (sparse && i % 3 !== 0) continue;
            await new Promise((done) => setTimeout(done, ms));
            log.decoded++;
            const at = start + i / fps;
            if (want(at)) take({ time: at, image: undefined as never, width: 16, height: 9, rotation: 0 });
          }
          log.active--;
        },
      };
    },
    dispose() {},
  };
  return { reader, log };
}

/** Rewinds and notes what is shown at 50 fields a second. */
async function rewind(group: number, ms: number, { from = 60, rate = 7, fps = 60 } = {}) {
  vi.useFakeTimers();
  const { reader, log } = video(group, ms, fps);
  const rewinder = new Rewinder(reader);
  const kept = new SearchHistory(REWIND_SLOTS);
  const slots = new Map<number, number>();
  const begin = performance.now();
  const position = () => Math.max(0, from - (rate * (performance.now() - begin)) / 1000);
  rewinder.start({
    position, rate: () => rate, take: ({ time }) => slots.set(kept.add(-time, true), time), done: () => kept.reveal(),
  });
  const shown: { wanted: number; time: number }[] = [];
  for (let i = 0; i < 400; i++) {
    await vi.advanceTimersByTimeAsync(20);
    if (kept.empty) continue;
    const [strip] = kept.choose([{ from: 0, to: 576, height: 1 }], rate / 50, -position());
    shown.push({ wanted: position(), time: slots.get(strip!.slot)! });
  }
  rewinder.stop();
  const settled = shown.slice(60);
  const changes = settled.filter((s, i) => i > 0 && s.time !== settled[i - 1]!.time).length;
  return {
    log,
    perSecond: changes / (settled.length / 50),
    backwards: settled.every((s, i) => i === 0 || s.time <= settled[i - 1]!.time),
    error: Math.max(...settled.map((s) => Math.abs(s.time - s.wanted))),
  };
}

describe('rewinding', () => {
  it('shows many pictures in reverse order on a fast device', async () => {
    const r = await rewind(1, 1);
    expect(r.backwards).toBe(true);
    expect(r.perSecond).toBeGreaterThan(18);
    expect(r.error).toBeLessThan(0.4);
  });

  it('shows fewer pictures on a slow device, but keeps up with the tape', async () => {
    const r = await rewind(1, 6);
    expect(r.backwards).toBe(true);
    expect(r.perSecond).toBeGreaterThan(8);
    expect(r.error).toBeLessThan(1.5);
  });

  it.each([3, 5, 9])('stays smooth in a film with ten seconds between key pictures at %i times the speed', async (rate) => {
    const r = await rewind(10.4, 2, { from: 90, rate, fps: 24 });
    expect(r.backwards).toBe(true);
    expect(r.perSecond).toBeGreaterThan(14);
    expect(r.error).toBeLessThan(1);
  });

  it('never decodes two groups at once, also after quick changes', async () => {
    vi.useFakeTimers();
    const { reader, log } = video(1, 5);
    const rewinder = new Rewinder(reader);
    for (let i = 0; i < 5; i++) {
      rewinder.start({ position: () => 20, rate: () => 7, take: () => {}, done: () => {} });
      await vi.advanceTimersByTimeAsync(30);
      rewinder.stop();
    }
    expect(log.most).toBe(1);
  });
});
