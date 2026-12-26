import type { ChainSettings } from '../gpu/params';
import { SOUND_STEP, SoundReceiver, SoundTransmitter, silence, soundCount, soundOffset } from '../signal/sound';
import type { Carriers, Stereo } from '../signal/sound';
import type { Standard } from '../signal/standards';
import { TapeSound } from '../signal/tape-sound';
import { hasSecondCarrier } from '../signal/wide-filters';

/** Recorders switch the sound off at every speed but the normal one, and until the servo has settled. */
export const isMuted = ({ tape }: ChainSettings): boolean => tape.on && (tape.rate !== 1 || tape.unrest > 0.2);

/** The way of the sound through tape and channel, frame by frame. */
export class SoundPipeline {
  private readonly transmitter: SoundTransmitter;
  private readonly receiver: SoundReceiver;
  private tape: TapeSound | undefined;
  private tapeKey = '';
  private onAir = false;

  constructor(readonly std: Standard) {
    this.transmitter = new SoundTransmitter(std);
    this.receiver = new SoundReceiver(std);
  }

  /** Sound after the tape and, if there is a channel, the carrier phases for the GPU. */
  send(audio: Stereo, s: ChainSettings): { taped: Stereo; phase?: Carriers } {
    const { on, speed, generations, wear, tracking, timebase, audio: track, seed } = s.tape;
    const key = on ? [speed, generations, wear, tracking, timebase, track, seed].join() : '';
    if (key !== this.tapeKey) {
      this.tapeKey = key;
      this.tape = s.tape.on ? new TapeSound(s.tape, this.std) : undefined;
    }
    let taped = this.tape ? this.tape.process(audio) : audio;
    if (isMuted(s)) taped = silence(audio[0].length);
    this.onAir = s.channel.on;
    if (!s.channel.on) return { taped };
    const stereo = s.channel.stereo && (this.std.name === 'NTSC' || hasSecondCarrier(this.std, s.channel));
    return { taped, phase: this.transmitter.modulate(taped, stereo) };
  }

  receive(waves: Carriers, length: number): Stereo {
    return this.receiver.demodulate(waves, length);
  }

  /** Whether both sides still differ at the end of the way. */
  get stereo(): boolean {
    return (this.tape?.stereo ?? true) && (!this.onAir || this.receiver.stereo);
  }

  // The live sound does not wait for the GPU. What the channel does to a sound carrier is taken from
  // the last frame that is ready and applied to that of the current one, so the sound never
  // stops when the picture drops frames. The export uses `receive` with the exact values.

  private channel: Carriers | undefined;
  private uses = 0;

  /** Learns the current effect of the channel from a received frame and the phases that were sent. */
  learn(waves: Carriers, sent: Carriers, frame: number): void {
    const first = this.effect(waves.first, sent.first, frame);
    const second = waves.second && sent.second && this.effect(waves.second, sent.second, frame);
    this.channel = second ? { first, second } : { first };
    this.uses = 0;
  }

  private effect(wave: Float32Array, phase: Float32Array, frame: number): Float32Array {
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
    return effect;
  }

  /** Sound of a frame as heard through the channel that was learned last. */
  hear(sent: Carriers, frame: number, length: number): Stereo {
    // The same noise twice in a row would rattle, so every other time it starts one field later.
    const late = this.uses++ % 2 === 1;
    const first = this.arrive(sent.first, this.channel?.first, late, frame);
    const second = sent.second && this.arrive(sent.second, this.channel?.second, late, frame);
    return this.receiver.demodulate(second ? { first, second } : { first }, length);
  }

  private arrive(phase: Float32Array, effect: Float32Array | undefined, late: boolean, frame: number): Float32Array {
    const count = soundCount(this.std, frame);
    const first = soundOffset(this.std, frame) / SOUND_STEP;
    const wave = new Float32Array(count * 2);
    const size = effect ? effect.length / 2 : 0;
    const shift = late ? Math.floor(size / 2) : 0;
    for (let i = 0; i < count; i++) {
      const angle = 2 * Math.PI * phaseAt(phase, first + i);
      const c = Math.cos(angle), s = Math.sin(angle);
      const k = effect ? (i + shift) % size : 0;
      const re = effect ? effect[k * 2]! : 1, im = effect ? effect[k * 2 + 1]! : 0;
      wave[i * 2] = re * c - im * s;
      wave[i * 2 + 1] = re * s + im * c;
    }
    return wave;
  }

  forgetChannel(): void {
    this.channel = undefined;
  }
}

function phaseAt(phase: Float32Array, at: number): number {
  const k = Math.min(Math.floor(at), phase.length - 2);
  return phase[k]! + (phase[k + 1]! - phase[k]!) * (at - k);
}
