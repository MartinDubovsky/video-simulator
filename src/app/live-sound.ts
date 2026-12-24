import type { Chain } from '../gpu/chain';
import type { ChainSettings } from '../gpu/params';
import { blockLength } from '../signal/sound';
import type { Standard } from '../signal/standards';
import { testTone } from './audio-store';
import type { AudioStore } from './audio-store';
import { SoundPipeline } from './sound-pipeline';

/** Sound waits this long in the player and on its way through the GPU. */
const PIPELINE_SECONDS = 0.13;
/** A larger distance between sound and picture than this is corrected by a jump. */
const TOLERANCE_SECONDS = 0.12;

/** Runs the sound along with the picture and plays it. */
export class LiveSound {
  enabled = false;
  /** Plays the sound as it was before the simulation. */
  original = false;
  tone = false;

  private context: AudioContext | undefined;
  private node: AudioWorkletNode | undefined;
  private store: AudioStore | undefined;
  private video: HTMLVideoElement | undefined;
  private pipeline: SoundPipeline | undefined;
  private position = 0;
  private queue: Promise<void> = Promise.resolve();
  private pending = new Map<number, { taped: Float32Array; source: Float32Array; radio: boolean }>();

  /** Has to be called from a tap or a click at least once. */
  async unlock(): Promise<void> {
    if (!this.context) {
      // Without this, the ring switch of an iPhone silences the simulation.
      const session = (navigator as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
      this.context = new AudioContext({ latencyHint: 'interactive' });
      await this.context.audioWorklet.addModule(new URL('playback-worklet.js', document.baseURI).href);
      this.node = new AudioWorkletNode(this.context, 'playback', { outputChannelCount: [2], numberOfInputs: 0 });
      this.node.connect(this.context.destination);
    }
    if (this.context.state !== 'running') await this.context.resume();
  }

  setMedia(store: AudioStore | undefined, video: HTMLVideoElement | undefined): void {
    this.store = store;
    this.video = video;
    this.position = video?.currentTime ?? 0;
    this.node?.port.postMessage('clear');
  }

  /** Takes the sound of one TV frame and returns the carrier phase for the GPU. */
  prepare(std: Standard, frame: number, settings: ChainSettings): Float32Array | undefined {
    if (!this.enabled || !this.node) return undefined;
    if (this.pipeline?.std !== std) this.pipeline = new SoundPipeline(std);
    const length = blockLength(std, frame);
    let source: Float32Array;
    if (this.video) {
      const latency = PIPELINE_SECONDS + (this.context!.outputLatency || 0.02) - 1 / std.frameRate;
      const wanted = this.video.currentTime + latency;
      if (Math.abs(this.position - wanted) > TOLERANCE_SECONDS) this.position = wanted;
      void this.store?.prepare(this.position);
      source = this.store?.read(this.position, length) ?? new Float32Array(length);
    } else {
      source = this.tone ? testTone(this.position, length) : new Float32Array(length);
    }
    this.position += 1 / std.frameRate;
    const { taped, phase } = this.pipeline.send(source, settings);
    this.pending.set(frame, { taped, source, radio: phase !== undefined });
    return phase;
  }

  /** Fetches what the receiver made of the sound, and plays it. */
  finish(chain: Chain, frame: number): void {
    const block = this.pending.get(frame);
    this.pending.delete(frame);
    const { pipeline, node } = this;
    if (!block || !pipeline || !node) return;
    const wave = block.radio ? chain.readSound(frame) : undefined;
    this.queue = this.queue.then(async () => {
      const heard = wave ? pipeline.receive(await wave, block.taped.length) : block.taped;
      node.port.postMessage(this.original ? block.source : heard);
    }).catch(() => {}); // the chain was rebuilt while its data was on the way
  }
}
