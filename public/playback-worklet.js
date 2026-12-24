// Plays the blocks that the simulation delivers. The playback speed follows the fill level by a
// fraction of a percent, because the picture clock and the sound card never agree exactly.
const SIZE = 96000;
const TARGET = 4800; // 100 ms

class Playback extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = new Float32Array(SIZE);
    this.write = 0;
    this.read = 0;
    this.playing = false;
    this.gain = 0;
    this.port.onmessage = ({ data }) => {
      if (data === 'clear') {
        this.read = this.write;
        this.playing = false;
        return;
      }
      for (const v of data) this.ring[this.write++ % SIZE] = v;
      if (this.write - this.read > TARGET * 4) this.read = this.write - TARGET;
    };
  }

  process(_, [output]) {
    const [first] = output;
    // The simulation runs at 48 kHz, the sound card perhaps not.
    const ratio = 48000 / sampleRate;
    if (!this.playing && this.write - this.read >= TARGET) this.playing = true;
    const drift = (this.write - this.read - TARGET) / TARGET;
    const step = ratio * (1 + Math.max(-0.005, Math.min(0.005, drift * 0.005)));
    for (let i = 0; i < first.length; i++) {
      if (this.playing && this.write - this.read < 4) this.playing = false;
      this.gain += ((this.playing ? 1 : 0) - this.gain) * 0.01;
      const k = Math.floor(this.read);
      const t = this.read - k;
      first[i] = this.gain * (this.ring[k % SIZE] * (1 - t) + this.ring[(k + 1) % SIZE] * t);
      if (this.playing) this.read += step;
    }
    for (let c = 1; c < output.length; c++) output[c].set(first);
    return true;
  }
}

registerProcessor('playback', Playback);
