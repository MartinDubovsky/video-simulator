import { ALL_FORMATS, AudioBufferSink, BlobSource, Input } from 'mediabunny';
import { SOUND_RATE, silence } from '../signal/sound';
import type { Stereo } from '../signal/sound';

const CHUNK_SECONDS = 2;
/** Decoded chunks kept in memory: about a minute. */
const KEEP = 30;

/** Decodes the sound of a file bit by bit, as stereo at the simulation rate. */
export class AudioStore {
  private readonly chunks = new Map<number, Stereo>();
  private readonly loading = new Map<number, Promise<void>>();

  private constructor(private readonly input: Input, private readonly sink: AudioBufferSink, readonly stereo: boolean) {}

  /** Returns undefined when the file has no sound or the browser cannot decode it. */
  static async open(file: Blob): Promise<{ store?: AudioStore; silent: boolean }> {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    try {
      const track = await input.getPrimaryAudioTrack();
      if (track && (await track.canDecode())) return { store: new AudioStore(input, new AudioBufferSink(track), (await track.getNumberOfChannels()) > 1), silent: false };
      input.dispose();
      return { silent: !track };
    } catch {
      input.dispose();
      return { silent: false };
    }
  }

  /** Samples from `seconds` on. What is not decoded yet stays silent. */
  read(seconds: number, length: number): Stereo {
    const out = silence(length);
    const size = CHUNK_SECONDS * SOUND_RATE;
    const start = Math.round(seconds * SOUND_RATE);
    for (let i = 0; i < length; i++) {
      const at = start + i;
      const chunk = at >= 0 ? this.chunks.get(Math.floor(at / size)) : undefined;
      if (chunk) for (const c of [0, 1] as const) out[c][i] = chunk[c][at % size]!;
    }
    return out;
  }

  /** Makes sure that the sound around a moment is decoded. */
  prepare(seconds: number, ahead = 2): Promise<void> {
    const first = Math.max(0, Math.floor(seconds / CHUNK_SECONDS));
    const jobs = [];
    for (let i = first; i <= first + ahead; i++) jobs.push(this.load(i));
    // The beginning stays, for videos that play in a loop.
    for (const key of this.chunks.keys()) {
      if (this.chunks.size <= KEEP) break;
      if (key > 1 && (key < first || key > first + ahead)) this.chunks.delete(key);
    }
    return Promise.all(jobs).then(() => {});
  }

  dispose(): void {
    this.input.dispose();
  }

  private load(index: number): Promise<void> {
    if (this.chunks.has(index)) return Promise.resolve();
    let job = this.loading.get(index);
    if (!job) {
      job = this.decode(index)
        .then((chunk) => void this.chunks.set(index, chunk))
        .catch(() => void this.chunks.set(index, silence(CHUNK_SECONDS * SOUND_RATE)))
        .finally(() => this.loading.delete(index));
      this.loading.set(index, job);
    }
    return job;
  }

  private async decode(index: number): Promise<Stereo> {
    const begin = index * CHUNK_SECONDS;
    const out = silence(CHUNK_SECONDS * SOUND_RATE);
    for await (const { buffer, timestamp } of this.sink.buffers(begin, begin + CHUNK_SECONDS)) {
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
      const shares = downmix(buffer.numberOfChannels);
      const from = Math.max(0, Math.ceil((timestamp - begin) * SOUND_RATE - 1e-6));
      const to = Math.min(out[0].length, Math.ceil((timestamp - begin + buffer.duration) * SOUND_RATE - 1e-6));
      for (let i = from; i < to; i++) {
        const at = Math.max(0, (i / SOUND_RATE + begin - timestamp) * buffer.sampleRate);
        const k = Math.min(Math.floor(at), buffer.length - 1);
        const next = Math.min(k + 1, buffer.length - 1);
        channels.forEach((x, c) => {
          const v = x[k]! + (x[next]! - x[k]!) * (at - k);
          out[0][i]! += v * shares[c]![0];
          out[1][i]! += v * shares[c]![1];
        });
      }
    }
    return out;
  }
}

/** Share of every channel of a file on the left and on the right. */
export function downmix(channels: number): (readonly [number, number])[] {
  const [left, right, both] = [[1, 0], [0, 1], [Math.SQRT1_2, Math.SQRT1_2]] as const;
  if (channels === 1) return [[1, 1]];
  if (channels === 2) return [left, right];
  const list = channels === 4 ? [left, right, left, right]
    : channels === 6 ? [left, right, both, [0, 0] as const, left, right]
    : Array.from({ length: channels }, (_, c) => (c < 2 ? [left, right][c]! : c === 2 ? both : [0, 0] as const));
  // Loud passages on all channels must not clip. Surround channels count a little less.
  const weights = list.map(([l, r], c) => (c < 3 ? [l, r] : [l * Math.SQRT1_2, r * Math.SQRT1_2]) as [number, number]);
  const most = weights.reduce((sum, [l]) => sum + l, 0);
  return weights.map(([l, r]) => [l / most, r / most] as const);
}

/**
 * Test tone for patterns: 1 kHz, as broadcasters used. To tell the sides apart, the left one pauses for a
 * quarter of a second every three seconds.
 */
export function testTone(seconds: number, length: number): Stereo {
  const right = Float32Array.from({ length }, (_, i) => 0.25 * Math.sin(2 * Math.PI * 1000 * (seconds + i / SOUND_RATE)));
  return [right.map((v, i) => ((seconds + i / SOUND_RATE) % 3 < 0.25 ? 0 : v)), right];
}
