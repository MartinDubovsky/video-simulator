import type { ChainSettings } from '../gpu/params';
import { SOUND_STEP, SoundReceiver, SoundTransmitter, TapeSound, soundCount, soundOffset } from '../signal/sound';
import type { Standard } from '../signal/standards';

/** Recorders switch the sound off at every speed but the normal one, and until the servo has settled. */
export const isMuted = ({ tape }: ChainSettings): boolean => tape.on && (tape.rate !== 1 || tape.unrest > 0.2);

/** The way of the sound through tape and channel, frame by frame. */
export class SoundPipeline {
  private readonly transmitter: SoundTransmitter;
  private readonly receiver: SoundReceiver;
  private tape: TapeSound | undefined;
  private tapeKey = '';

  constructor(readonly std: Standard) {
    this.transmitter = new SoundTransmitter(std);
    this.receiver = new SoundReceiver(std);
  }

  /** Sound after the tape and, if there is a channel, the carrier phase for the GPU. */
  send(audio: Float32Array, s: ChainSettings): { taped: Float32Array; phase?: Float32Array } {
    const { on, speed, generations, wear, tracking, timebase, audio: track, seed } = s.tape;
    const key = on ? [speed, generations, wear, tracking, timebase, track, seed].join() : '';
    if (key !== this.tapeKey) {
      this.tapeKey = key;
      this.tape = s.tape.on ? new TapeSound(s.tape) : undefined;
    }
    let taped = this.tape ? this.tape.process(audio, this.std) : audio;
    if (isMuted(s)) taped = new Float32Array(audio.length);
    return s.channel.on ? { taped, phase: this.transmitter.modulate(taped) } : { taped };
  }

  receive(wave: Float32Array, length: number): Float32Array {
    return this.receiver.demodulate(wave, length);
  }

  // The live sound does not wait for the GPU. What the channel does to the sound carrier is taken from
  // the last frame that is ready and applied to the carrier of the current one, so the sound never
  // stops when the picture drops frames. The export uses `receive` with the exact values.

  private channel: Float32Array | undefined;
  private uses = 0;

  /** Learns the current effect of the channel from a received frame and the phase that was sent. */
  learn(wave: Float32Array, phase: Float32Array, frame: number): void {
    const count = soundCount(this.std, frame);
    const first = soundOffset(this.std, frame) / SOUND_STEP;
    const known = wave.length / 2;
    const effect = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      if (i >= known) {
        // Only the first field was computed. The second one looks alike.
        effect[i * 2] = effect[(i - known) * 2]!;
        effect[i * 2 + 1] = effect[(i - known) * 2 + 1]!;
        continue;
      }
      const angle = 2 * Math.PI * phaseAt(phase, first + i);
      const c = Math.cos(angle), s = Math.sin(angle);
      const re = wave[i * 2]!, im = wave[i * 2 + 1]!;
      effect[i * 2] = re * c + im * s;
      effect[i * 2 + 1] = im * c - re * s;
    }
    this.channel = effect;
    this.uses = 0;
  }

  /** Sound of a frame as heard through the channel that was learned last. */
  hear(phase: Float32Array, frame: number, length: number): Float32Array {
    const count = soundCount(this.std, frame);
    const first = soundOffset(this.std, frame) / SOUND_STEP;
    const wave = new Float32Array(count * 2);
    const effect = this.channel;
    const size = effect ? effect.length / 2 : 0;
    // The same noise twice in a row would rattle, so every other time it starts one field later.
    const shift = this.uses++ % 2 === 0 ? 0 : Math.floor(size / 2);
    for (let i = 0; i < count; i++) {
      const angle = 2 * Math.PI * phaseAt(phase, first + i);
      const c = Math.cos(angle), s = Math.sin(angle);
      const k = effect ? (i + shift) % size : 0;
      const re = effect ? effect[k * 2]! : 1, im = effect ? effect[k * 2 + 1]! : 0;
      wave[i * 2] = re * c - im * s;
      wave[i * 2 + 1] = re * s + im * c;
    }
    return this.receiver.demodulate(wave, length);
  }

  forgetChannel(): void {
    this.channel = undefined;
  }
}

function phaseAt(phase: Float32Array, at: number): number {
  const k = Math.min(Math.floor(at), phase.length - 2);
  return phase[k]! + (phase[k + 1]! - phase[k]!) * (at - k);
}
