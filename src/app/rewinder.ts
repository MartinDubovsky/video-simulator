/** Pictures that depend on each other: the first can be decoded alone, the others only after it. */
export interface Group {
  /** Moment of the first picture in seconds. */
  start: number;
  /**
   * Decodes from the beginning up to a moment and hands over the pictures that `want` accepts. `sparse`
   * leaves out pictures that no other one needs. The image is only valid during the call of `take`.
   */
  decode(o: {
    until: number;
    sparse: boolean;
    want: (time: number) => boolean;
    take: (picture: Taken) => void;
    running: () => boolean;
  }): Promise<void>;
}
export interface Taken {
  time: number;
  image: VideoFrame;
  width: number;
  height: number;
  rotation: number;
}
export interface GroupReader {
  /** The group that contains the last picture before this moment, or undefined at the beginning. */
  before(time: number): Promise<Group | undefined>;
  dispose(): void;
}

/** Pictures kept on the GPU. The group being shown and the next one have to fit in. */
export const REWIND_SLOTS = 160;
/** Most pictures of one group. Films often have ten seconds in one. */
const PER_GROUP = 75;
/** More pictures per second than this would not be seen in a search. */
const MOST_RATE = 25;
/** Time in ms for starting and finishing a group, however short it is. */
const OVERHEAD = 10;

/**
 * Pictures for rewinding. Videos can only be decoded forwards, so this goes back group by group, decodes
 * each one from its beginning and keeps some of its pictures on the GPU, to be shown in reverse order.
 * The last picture of a group is needed first but comes last. So the next group begins early enough, and
 * if the device is too slow, the end of a group is left out.
 */
export class Rewinder {
  /** The video cannot be decoded this way. */
  failed = false;
  private run = 0;
  /** Milliseconds for one second of video, with all pictures and without those that can be left out. */
  private cost = { all: 80, sparse: 50 };
  /** There is only one decoder, so a new start waits until the last group is finished. */
  private work: Promise<void> = Promise.resolve();

  constructor(private readonly reader: GroupReader) {}

  /**
   * `position` gives the moment that the tape shows now; it decreases by `rate()` seconds per second.
   * `done` is called when all pictures of a group have been taken: only then is the order right.
   */
  start(o: { position: () => number; rate: () => number; take: (picture: Taken) => void; done: () => void }): void {
    const run = ++this.run;
    this.work = this.work.then(() => this.pump(run, o)).catch(() => {
      if (run === this.run) this.failed = true;
    });
  }

  stop(): void {
    this.run++;
  }

  dispose(): void {
    this.stop();
    this.reader.dispose();
  }

  private async pump(run: number, { position, rate, take, done }: Parameters<Rewinder['start']>[0]): Promise<void> {
    const running = () => run === this.run;
    const { cost } = this;
    /** Moments of the pictures that the tape has not reached yet. */
    let ahead: number[] = [];
    let end = Infinity;
    while (running()) {
      // What has already gone by does not need to be decoded any more.
      end = Math.min(end, position());
      const group = await this.reader.before(end);
      if (!group || !running()) return;
      const { start } = group;
      const span = end - start;
      const spacing = () => Math.max(rate() / MOST_RATE, span / PER_GROUP);
      const early = () => {
        ahead = ahead.filter((time) => time < position());
        // Seconds that decoding takes, but no longer than the tape needs for the group.
        const work = Math.min(span * cost.all / 1000, span / rate());
        return position() - end > rate() * (0.3 + 1.5 * work) || ahead.length + span / spacing() + 1 > REWIND_SLOTS;
      };
      while (running() && early()) await new Promise((resolve) => setTimeout(resolve, 5));
      if (!running()) return;

      /** Latest moment whose picture is ready before the tape gets there. */
      const reach = (ms: number) => start + Math.max(0, position() - start) / (1 + (rate() * ms) / 1000);
      const sparse = reach(cost.all * 1.1) < end;
      const until = Math.max(start, sparse ? Math.min(end, reach(cost.sparse * 1.1)) : end);
      const step = spacing();
      let next = start;
      const begin = performance.now();
      await group.decode({
        until, sparse, running,
        want: (time) => time >= next - 1e-4 && time < end,
        take: (picture) => {
          next = picture.time + step;
          ahead.push(picture.time);
          take(picture);
        },
      });
      if (!running()) return;
      done();
      if (until - start > 0.1) {
        const kind = sparse ? 'sparse' : 'all';
        const measured = Math.max(1, performance.now() - begin - OVERHEAD) / (until - start);
        const change = (measured - cost[kind]) * 0.5;
        // Both change together, or the way that is not used would never get another chance.
        const factor = (cost[kind] + change) / cost[kind];
        cost.all *= factor;
        cost.sparse *= factor;
      }
      end = start;
    }
  }
}
