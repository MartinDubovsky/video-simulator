import { afterEach, describe, expect, it, vi } from 'vitest';
import { REWIND_SLOTS, Rewinder } from '../src/app/rewinder';
import type { GroupReader } from '../src/app/rewinder';
import { SearchHistory } from '../src/app/search-history';

afterEach(() => vi.useRealTimers());

/** A video of 60 pictures/s with a key picture every `group` seconds, on a device that needs `ms` per picture. */
function video(group: number, ms: number) {
  const log = { decoded: 0, active: 0, most: 0 };
  const reader: GroupReader = {
    async before(time) {
      if (time <= 1e-6) return undefined;
      const start = Math.floor((time - 1e-6) / group) * group;
      return {
        start,
        length: Math.round((time - start) * 60),
        async decode(count, want, take) {
          log.most = Math.max(log.most, ++log.active);
          for (let i = 0; i < count; i++) {
            await new Promise((done) => setTimeout(done, ms));
            log.decoded++;
            const at = start + i / 60;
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

/** Rewinds from `from` seconds at 7 times the speed and notes what is shown at 50 fields a second. */
async function rewind(group: number, ms: number, from = 30) {
  vi.useFakeTimers();
  const { reader, log } = video(group, ms);
  const rewinder = new Rewinder(reader);
  const kept = new SearchHistory(REWIND_SLOTS);
  const slots = new Map<number, number>();
  const begin = performance.now();
  const position = () => Math.max(0, from - (7 * (performance.now() - begin)) / 1000);
  rewinder.start(position, () => 7, ({ time }) => slots.set(kept.add(-time), time));
  const shown: { wanted: number; time: number }[] = [];
  for (let i = 0; i < 150; i++) {
    await vi.advanceTimersByTimeAsync(20);
    if (kept.empty) continue;
    const [strip] = kept.choose([{ from: 0, to: 576, height: 1 }], 0.14, -position());
    shown.push({ wanted: position(), time: slots.get(strip!.slot)! });
  }
  rewinder.stop();
  const settled = shown.slice(40);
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
    const r = await rewind(1, 12);
    expect(r.backwards).toBe(true);
    expect(r.perSecond).toBeGreaterThan(5);
    expect(r.error).toBeLessThan(1.5);
  });

  it('works with key pictures far apart', async () => {
    const r = await rewind(5, 2);
    expect(r.perSecond).toBeGreaterThan(5);
    expect(r.error).toBeLessThan(3);
  });

  it('never decodes two groups at once, also after quick changes', async () => {
    vi.useFakeTimers();
    const { reader, log } = video(1, 5);
    const rewinder = new Rewinder(reader);
    for (let i = 0; i < 5; i++) {
      rewinder.start(() => 20, () => 7, () => {});
      await vi.advanceTimersByTimeAsync(30);
      rewinder.stop();
    }
    expect(log.most).toBe(1);
  });
});
