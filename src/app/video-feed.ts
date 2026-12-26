import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input, VideoSampleSink } from 'mediabunny';
import type { InputVideoTrack, VideoSample } from 'mediabunny';
import { Disposable } from './disposable';
import { Rewinder } from './rewinder';
import type { Group, GroupReader } from './rewinder';

/** One decoded picture of a video. */
export interface Frame {
  /** Seconds from the beginning. In a loop it goes on counting. */
  time: number;
  /** Size as displayed, that is after turning. */
  width: number;
  height: number;
  /** Clockwise turn in degrees that makes the image upright. */
  rotation: number;
  image: VideoFrame;
  draw(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, ...box: Box): void;
  close(): void;
}
type Box = [sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number];

/** Where the pictures come from. */
export interface FrameReader {
  frames(from: number): AsyncGenerator<Frame, void, unknown>;
  duration: number;
  /** Pictures per second of the file. */
  rate: number;
  dispose(): void;
}

/** Pictures decoded ahead here. The library keeps a few more. Phones have room for only a few large ones. */
const AHEAD = 3;
/** Further behind than this, decoding starts again at the current moment. */
const MAX_LAG = 0.5;
/** So many new starts in this time mean that the device cannot decode the video fast enough. */
const MAX_RESTARTS = 4;
const RESTART_WINDOW_MS = 30_000;

/**
 * Decodes a video ahead of time, so that every field gets exactly the picture of its moment. A video
 * element decides by itself which pictures it hands over, and some browsers leave out many of them.
 */
export class VideoFeed {
  /** The pictures cannot be used. Playback then has to go on with the video element. */
  failed = false;
  private queue: Frame[] = [];
  private current: Frame | undefined;
  private run = 0;
  private resume: (() => void) | undefined;
  private restarts: number[] = [];
  private asked = 0;

  constructor(private readonly reader: FrameReader, readonly rewinder?: Rewinder) {}

  /** Undefined if this browser cannot decode the video here. */
  static async open(file: Blob, duration: number): Promise<VideoFeed | undefined> {
    if (typeof VideoDecoder === 'undefined' || !Number.isFinite(duration) || duration <= 0) return undefined;
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (track && (await track.canDecode())) {
        const { averagePacketRate } = await track.computePacketStats(120);
        const sink = new VideoSampleSink(track);
        return new VideoFeed({
          duration,
          rate: averagePacketRate,
          async *frames(from) {
            for await (const sample of sink.samples(from)) yield toFrame(sample);
          },
          dispose: () => input.dispose(),
        }, new Rewinder(await groupReader(track)));
      }
    } catch {
      // The video element may still be able to play it.
    }
    input.dispose();
    return undefined;
  }

  get rate(): number {
    return this.reader.rate;
  }

  get duration(): number {
    return this.reader.duration;
  }

  /** Enough is decoded to begin. */
  get ready(): boolean {
    return this.queue.length > 0;
  }

  start(from: number): void {
    this.clear();
    const run = this.run;
    this.pump(run, from).catch(() => {
      if (run === this.run) this.restart(from);
    });
  }

  /** Lets go of all pictures and stops decoding. */
  stop(): void {
    this.clear();
    this.current?.close();
    this.current = undefined;
  }

  dispose(): void {
    this.rewinder?.dispose();
    this.failed = true;
    this.stop();
    this.reader.dispose();
  }

  /** The picture that is visible at a moment. It stays valid until the next call. */
  at(time: number): Frame | undefined {
    const now = performance.now();
    // After a pause of the whole page, being behind says nothing about the decoder.
    const hurried = now - this.asked < 200;
    this.asked = now;
    while (this.queue.length > 0 && (!this.current || this.queue[0]!.time <= time + 1e-4)) {
      this.current?.close();
      this.current = this.queue.shift();
    }
    if (this.current && this.queue.length === 0 && time - this.current.time > MAX_LAG) {
      if (hurried) this.restart(time);
      else this.start(time);
    }
    this.resume?.();
    return this.current;
  }

  private restart(from: number): void {
    const now = performance.now();
    this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
    this.restarts.push(now);
    if (this.restarts.length > MAX_RESTARTS) {
      this.failed = true;
      this.clear();
    } else {
      this.start(from);
    }
  }

  private clear(): void {
    this.run++;
    this.resume?.();
    for (const frame of this.queue) frame.close();
    this.queue = [];
  }

  private async pump(run: number, from: number): Promise<void> {
    const { duration } = this.reader;
    let lap = Math.floor(from / duration);
    let begin = from - lap * duration;
    for (;;) {
      let empty = true;
      for await (const frame of this.reader.frames(begin)) {
        if (run !== this.run) return frame.close();
        empty = false;
        frame.time += lap * duration;
        this.queue.push(frame);
        while (this.queue.length >= AHEAD && run === this.run) {
          await new Promise<void>((done) => (this.resume = done));
          this.resume = undefined;
        }
        if (run !== this.run) return;
      }
      if (run !== this.run) return;
      if (empty && begin === 0) throw new Error('This video has no pictures.');
      lap++;
      begin = 0;
    }
  }
}

function toFrame(sample: VideoSample): Frame {
  const image = sample.toVideoFrame();
  return {
    time: sample.timestamp,
    width: sample.displayWidth,
    height: sample.displayHeight,
    rotation: sample.rotation,
    image,
    draw: (ctx, ...box) => sample.draw(ctx, ...box),
    close() {
      image.close();
      sample.close();
    },
  };
}

/** Reads groups of pictures for rewinding, all with one decoder. */
async function groupReader(track: InputVideoTrack): Promise<GroupReader> {
  const packets = new EncodedPacketSink(track);
  const config = await track.getDecoderConfig();
  const [width, height, rotation] = [await track.getDisplayWidth(), await track.getDisplayHeight(), await track.getRotation()];
  if (!config) throw new Error('This video cannot be decoded.');
  const disposable = new Disposable(config);
  let decoder: VideoDecoder | undefined;
  let output: (image: VideoFrame) => void = (image) => image.close();
  let failure: ((error: Error) => void) | undefined;
  const ready = () => {
    if (!decoder || decoder.state === 'closed') {
      decoder = new VideoDecoder({ output: (image) => output(image), error: (error) => failure?.(error) });
    }
    if (decoder.state === 'unconfigured') decoder.configure(config);
    return decoder;
  };

  return {
    async before(time) {
      const last = time <= 0 ? null : await packets.getPacket(time - 1e-3, { metadataOnly: true });
      const first = last && (await packets.getKeyPacket(last.timestamp, { verifyKeyPackets: true }));
      if (!first) return undefined;
      return {
        start: first.timestamp,
        async decode({ until, sparse, want, take, running }) {
          // The order in the file is that of decoding, so this one may come before others that are earlier.
          const goal = await packets.getPacket(Math.max(until, first.timestamp), { metadataOnly: true });
          const active = ready();
          output = (image) => {
            const at = image.timestamp / 1e6;
            if (running() && at >= first.timestamp - 1e-4 && want(at)) take({ time: at, image, width, height, rotation });
            image.close();
          };
          const broken = new Promise<never>((_, reject) => (failure = reject));
          broken.catch(() => {});
          for await (const packet of packets.packets(first)) {
            if (!running()) return active.state === 'configured' ? active.reset() : undefined;
            if (packet.sequenceNumber > (goal ?? first).sequenceNumber) break;
            if (packet !== first && sparse && disposable.test(packet.data)) continue;
            active.decode(packet.toEncodedVideoChunk());
            while (active.decodeQueueSize > QUEUE) {
              await Promise.race([broken, new Promise((done) => {
                active.addEventListener('dequeue', done, { once: true });
                setTimeout(done, 20); // where the event is missing
              })]);
            }
          }
          await Promise.race([active.flush(), broken]);
        },
      } satisfies Group;
    },
    dispose() {
      if (decoder && decoder.state !== 'closed') decoder.close();
      decoder = undefined;
    },
  };
}

/** Packets that wait in front of the decoder, so that it never runs dry and can still be stopped quickly. */
const QUEUE = 8;
