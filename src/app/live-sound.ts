import type { Chain } from '../gpu/chain';
import type { ChainSettings } from '../gpu/params';
import { blockLength } from '../signal/sound';
import type { Standard } from '../signal/standards';
import { testTone } from './audio-store';
import type { AudioStore } from './audio-store';
import { SoundPipeline, isMuted } from './sound-pipeline';

/** Sound waits this long before it is played, at first. The player asks for more when it runs dry. */
const BUFFER_SECONDS = 0.1;
/** A larger distance between sound and picture than this is corrected by a jump. */
const TOLERANCE_SECONDS = 0.12;

/** What the sound follows. */
export interface Media {
  /** Seconds from the beginning. */
  readonly position: number;
  /** Silent while false. */
  readonly moving: boolean;
}

/** Runs the sound along with the picture and plays it. */
export class LiveSound {
  enabled = false;
  /** Plays the sound as it was before the simulation. */
  original = false;
  tone = false;

  private context: AudioContext | undefined;
  private node: AudioWorkletNode | undefined;
  private store: AudioStore | undefined;
  private media: Media | undefined;
  private pipeline: SoundPipeline | undefined;
  private position = 0;
  private buffered = BUFFER_SECONDS;
  private learning = false;

  /** Has to be called from a tap or a click at least once. */
  async unlock(): Promise<void> {
    if (!this.context) {
      // Without this, the ring switch of an iPhone silences the simulation.
      const session = (navigator as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
      this.context = new AudioContext({ latencyHint: 'interactive' });
      await this.context.audioWorklet.addModule(new URL('playback-worklet.js', document.baseURI).href);
      this.node = new AudioWorkletNode(this.context, 'playback', { outputChannelCount: [2], numberOfInputs: 0 });
      this.node.port.onmessage = ({ data }) => (this.buffered = data);
      this.node.connect(this.context.destination);
    }
    if (this.context.state !== 'running') await this.context.resume();
  }

  setMedia(store: AudioStore | undefined, media: Media | undefined): void {
    this.store = store;
    this.media = media;
    this.position = media?.position ?? 0;
    this.node?.port.postMessage('clear');
  }

  /**
   * Plays the sound of one TV frame and returns the carrier phase for the GPU. Has to be called for
   * every frame, also for those whose picture is left out.
   */
  advance(std: Standard, frame: number, settings: ChainSettings): Float32Array | undefined {
    const { node } = this;
    if (!this.enabled || !node) return undefined;
    if (this.pipeline?.std !== std) {
      this.pipeline = new SoundPipeline(std);
    }
    const length = blockLength(std, frame);
    let source: Float32Array;
    if (this.media) {
      const latency = this.buffered + (this.context!.outputLatency || 0.02) - 1 / std.frameRate;
      const wanted = this.media.position + latency;
      if (Math.abs(this.position - wanted) > TOLERANCE_SECONDS) this.position = wanted;
      // Decoding the sound of a searched tape would only cost time.
      const silent = !this.media.moving || (isMuted(settings) && !this.original);
      if (!silent) void this.store?.prepare(this.position);
      source = (!silent && this.store?.read(this.position, length)) || new Float32Array(length);
    } else {
      source = this.tone ? testTone(this.position, length) : new Float32Array(length);
    }
    this.position += 1 / std.frameRate;
    const { taped, phase } = this.pipeline.send(source, settings);
    if (!phase) this.pipeline.forgetChannel();
    const heard = phase ? this.pipeline.hear(phase, frame, length) : taped;
    node.port.postMessage(this.original ? source : heard);
    return phase;
  }

  /** Called when the GPU has received the work for a frame with this phase: learns what the channel did to it. */
  finish(chain: Chain, frame: number, phase: Float32Array | undefined): void {
    const { pipeline } = this;
    if (!phase || !pipeline || this.learning) return;
    this.learning = true;
    chain.readSound(frame)
      .then((wave) => pipeline.learn(wave, phase, frame))
      .catch(() => {}) // the chain was rebuilt while its data was on the way
      .finally(() => (this.learning = false));
  }
}
