/** A group of pictures: the first can be decoded alone, the others only one after the other. */
export interface Group {
  /** Moment of the first picture in seconds. */
  start: number;
  /** Pictures up to the wanted end, in the order of decoding. */
  length: number;
  /**
   * Decodes the first `count` pictures and hands over those that `want` accepts. The image is only
   * valid during the call of `take`.
   */
  decode(count: number, want: (time: number) => boolean, take: (picture: Taken) => void): Promise<void>;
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

/** Pictures kept on the GPU. Two groups have to fit in: the one being shown and the next. */
export const REWIND_SLOTS = 24;
const PER_GROUP = 10;
/** More pictures per second than this would not be seen in a search. */
const MOST_RATE = 25;
/** Real seconds that decoding may run ahead. */
const AHEAD = 0.5;
/** Share of the available time that decoding plans to use. */
const EFFORT = 0.8;

/**
 * Pictures for rewinding. Videos can only be decoded forwards, so this goes back group by group, decodes
 * each one from its beginning and keeps some of its pictures on the GPU, to be shown in reverse order.
 * If the device is too slow for whole groups, the later pictures of every group are left out.
 */
export class Rewinder {
  /** The video cannot be decoded this way. */
  failed = false;
  private run = 0;
  /** Milliseconds per picture and per group. */
  private perPicture = 2;
  /** There is only one decoder, so a new start waits until the last group is finished. */
  private work: Promise<void> = Promise.resolve();

  constructor(private readonly reader: GroupReader) {}

  /** `position` gives the moment that the tape shows now; it decreases by `rate()` seconds per second. */
  start(position: () => number, rate: () => number, take: (picture: Taken) => void): void {
    const run = ++this.run;
    this.work = this.work.then(() => this.pump(run, position, rate, take)).catch(() => {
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

  private async pump(run: number, position: () => number, rate: () => number, take: (picture: Taken) => void): Promise<void> {
    const running = () => run === this.run;
    let end = Infinity;
    while (running()) {
      // What has already gone by does not need to be decoded any more.
      end = Math.min(end, position());
      const group = await this.reader.before(end);
      if (!group || !running()) return;
      while (running() && position() - end > rate() * AHEAD) await new Promise((done) => setTimeout(done, 5));

      const span = end - group.start;
      // From now until the tape has gone through this group.
      const time = (Math.max(0, position() - group.start) / rate()) * 1000 * EFFORT;
      const count = Math.max(1, Math.min(group.length, Math.floor(time / this.perPicture)));
      const spacing = Math.max(rate() / MOST_RATE, span / PER_GROUP);
      let next = group.start;
      const begin = performance.now();
      await group.decode(count, (t) => t >= next - 1e-4 && t < end, (picture) => {
        if (!running()) return;
        next = picture.time + spacing;
        take(picture);
      });
      const cost = (performance.now() - begin) / count;
      this.perPicture += (cost - this.perPicture) * 0.5;
      end = group.start;
    }
  }
}
