import { ALL_FORMATS, AudioBufferSink, BlobSource, Input } from 'mediabunny';
import { SOUND_RATE } from '../signal/sound';

const CHUNK_SECONDS = 2;
/** Decoded chunks kept in memory: about a minute. */
const KEEP = 30;

/** Decodes the sound of a file bit by bit, as mono at the simulation rate. */
export class AudioStore {
  private readonly chunks = new Map<number, Float32Array>();
  private readonly loading = new Map<number, Promise<void>>();

  private constructor(private readonly input: Input, private readonly sink: AudioBufferSink) {}

  /** Returns undefined when the file has no sound or the browser cannot decode it. */
  static async open(file: Blob): Promise<{ store?: AudioStore; silent: boolean }> {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    try {
      const track = await input.getPrimaryAudioTrack();
      if (track && (await track.canDecode())) return { store: new AudioStore(input, new AudioBufferSink(track)), silent: false };
      input.dispose();
      return { silent: !track };
    } catch {
      input.dispose();
      return { silent: false };
    }
  }

  /** Samples from `seconds` on. What is not decoded yet stays silent. */
  read(seconds: number, length: number): Float32Array {
    const out = new Float32Array(length);
    const size = CHUNK_SECONDS * SOUND_RATE;
    const start = Math.round(seconds * SOUND_RATE);
    for (let i = 0; i < length; i++) {
      const at = start + i;
      if (at >= 0) out[i] = this.chunks.get(Math.floor(at / size))?.[at % size] ?? 0;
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
        .catch(() => void this.chunks.set(index, new Float32Array(CHUNK_SECONDS * SOUND_RATE)))
        .finally(() => this.loading.delete(index));
      this.loading.set(index, job);
    }
    return job;
  }

  private async decode(index: number): Promise<Float32Array> {
    const begin = index * CHUNK_SECONDS;
    const out = new Float32Array(CHUNK_SECONDS * SOUND_RATE);
    for await (const { buffer, timestamp } of this.sink.buffers(begin, begin + CHUNK_SECONDS)) {
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
      const from = Math.max(0, Math.ceil((timestamp - begin) * SOUND_RATE - 1e-6));
      const to = Math.min(out.length, Math.ceil((timestamp - begin + buffer.duration) * SOUND_RATE - 1e-6));
      for (let i = from; i < to; i++) {
        const at = Math.max(0, (i / SOUND_RATE + begin - timestamp) * buffer.sampleRate);
        const k = Math.min(Math.floor(at), buffer.length - 1);
        const next = Math.min(k + 1, buffer.length - 1);
        for (const x of channels) out[i]! += (x[k]! + (x[next]! - x[k]!) * (at - k)) / channels.length;
      }
    }
    return out;
  }
}

/** Test tone for patterns: 1 kHz, as broadcasters used. */
export function testTone(seconds: number, length: number): Float32Array {
  return Float32Array.from({ length }, (_, i) => 0.25 * Math.sin(2 * Math.PI * 1000 * (seconds + i / SOUND_RATE)));
}
