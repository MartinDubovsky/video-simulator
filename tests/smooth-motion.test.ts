import { afterEach, describe, expect, it, vi } from 'vitest';
import { FieldClock, refreshesPerField } from '../src/app/clock';
import { Deck } from '../src/app/deck';
import { VideoFeed } from '../src/app/video-feed';
import type { Frame, FrameReader } from '../src/app/video-feed';

afterEach(() => vi.useRealTimers());

/** Fields at every refresh of a screen. Times are rounded to milliseconds, as in Safari. */
function run(screen: number, rate: number, follow = true, missing: (i: number) => boolean = () => false): number[] {
  const clock = new FieldClock();
  const fields = [];
  for (let i = 0; i < screen * 4; i++) {
    if (missing(i)) continue;
    fields.push(clock.tick(Math.round((i * 1000) / screen), rate, follow));
  }
  return fields.slice(screen * 2);
}
const steps = (fields: number[]) => [...new Set(fields.slice(1).map((f, i) => f - fields[i]!))].sort();

describe('field clock', () => {
  it('gives every field the same number of refreshes', () => {
    expect(steps(run(60, 50))).toEqual([1]);
    expect(steps(run(60, 59.94))).toEqual([1]);
    const fast = run(120, 59.94);
    expect(steps(fast)).toEqual([0, 1]);
    for (let i = 2; i < fast.length; i++) expect(fast[i]! - fast[i - 2]!).toBe(1);
  });

  it('keeps the exact rate if asked to, or if the screen does not fit', () => {
    expect(steps(run(60, 50, false))).toEqual([0, 1]);
    const slow = run(30, 50);
    expect((slow.at(-1)! - slow[0]!) / ((slow.length - 1) / 30)).toBeCloseTo(50, 0);
    expect([refreshesPerField(75, 50), refreshesPerField(144, 50), refreshesPerField(100, 50)]).toEqual([0, 3, 2]);
  });

  it('counts refreshes that were left out, so that first and second fields stay apart', () => {
    const fields = run(60, 50, true, (i) => i % 10 === 7);
    expect(steps(fields)).toEqual([1, 2]);
  });
});

/** A video of numbered pictures. */
function reader(rate: number, duration: number, delay = 0) {
  const open = new Set<number>();
  const log = { most: 0, starts: 0 };
  const source: FrameReader = {
    duration, rate, dispose() {},
    async *frames(from) {
      log.starts++;
      for (let n = Math.floor(from * rate + 1e-6); n < Math.round(duration * rate); n++) {
        if (delay) await new Promise((done) => setTimeout(done, delay));
        const id = Math.random();
        open.add(id);
        log.most = Math.max(log.most, open.size);
        yield { time: n / rate, width: 4, height: 3, rotation: 0, image: undefined as never, draw() {}, close: () => void open.delete(id) } satisfies Frame;
      }
    },
  };
  return { source, open, log };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('video feed', () => {
  it('gives every field the picture of its moment, also across the loop', async () => {
    vi.useFakeTimers();
    const { source, open, log } = reader(60, 1);
    const feed = new VideoFeed(source);
    feed.start(0.5);
    await settle();
    const pictures = [];
    for (let i = 0; i < 90; i++) {
      pictures.push(Math.round(feed.at(0.5 + (i + 0.5) / 60)!.time * 60));
      await settle();
    }
    expect(pictures).toEqual(Array.from({ length: 90 }, (_, i) => 30 + i));
    expect(log.most).toBeLessThanOrEqual(6);
    feed.stop();
    await settle();
    expect(open.size).toBe(0);
  });

  it('gives up when decoding stays too slow', async () => {
    vi.useFakeTimers();
    const feed = new VideoFeed(reader(60, 100, 200).source);
    feed.start(0);
    for (let i = 0; i < 1500 && !feed.failed; i++) {
      await vi.advanceTimersByTimeAsync(16);
      feed.at((i * 16) / 1000);
    }
    expect(feed.failed).toBe(true);
  });

  it('does not blame the decoder when the page itself is slow', async () => {
    vi.useFakeTimers();
    const feed = new VideoFeed(reader(60, 100).source);
    feed.start(0);
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(1500);
      feed.at(i * 1.5);
    }
    expect(feed.failed).toBe(false);
    await settle();
    expect(feed.at(28.5)!.time).toBeCloseTo(28.5, 1);
  });
});

describe('recorder with its own decoder', () => {
  it('rests the video element in play and pause and uses it for searching', async () => {
    vi.useFakeTimers();
    const video = {
      currentTime: 0.2, playbackRate: 1, duration: 10, paused: true, seeking: false,
      pause() { this.paused = true; },
      async play() { this.paused = false; },
    };
    const feed = new VideoFeed(reader(60, 10).source);
    const deck = new Deck();
    deck.load(video as unknown as HTMLVideoElement, feed);
    await deck.setRunning(true);
    expect(deck.moving).toBe(false); // nothing decoded yet
    await settle();
    deck.tick();
    expect(deck.moving).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(video.paused).toBe(true);
    expect(deck.position).toBeCloseTo(1.2, 2);
    await deck.set('pause');
    await vi.advanceTimersByTimeAsync(500);
    expect(deck.position).toBeCloseTo(1.2, 2);
    await deck.set('forward');
    expect(deck.feedTime).toBeUndefined();
    expect(video.paused).toBe(false);
    expect(video.currentTime).toBeCloseTo(1.2, 2);
    video.currentTime = 5;
    await deck.set('play');
    await settle();
    deck.tick();
    expect(video.paused).toBe(true);
    expect(deck.feedTime).toBeCloseTo(5, 2);
    // Without usable pictures the element takes over at the same place.
    feed.failed = true;
    deck.tick();
    expect(deck.feedTime).toBeUndefined();
    expect(video.paused).toBe(false);
  });
});
