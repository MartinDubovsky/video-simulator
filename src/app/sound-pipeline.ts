import type { ChainSettings } from '../gpu/params';
import { SoundReceiver, SoundTransmitter, TapeSound } from '../signal/sound';
import type { Standard } from '../signal/standards';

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
    const key = s.tape.on ? JSON.stringify(s.tape) : '';
    if (key !== this.tapeKey) {
      this.tapeKey = key;
      this.tape = s.tape.on ? new TapeSound(s.tape) : undefined;
    }
    const taped = this.tape ? this.tape.process(audio, this.std) : audio;
    return s.channel.on ? { taped, phase: this.transmitter.modulate(taped) } : { taped };
  }

  receive(wave: Float32Array, length: number): Float32Array {
    return this.receiver.demodulate(wave, length);
  }
}
