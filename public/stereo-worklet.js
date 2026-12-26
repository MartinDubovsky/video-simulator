// Plays the blocks that the simulation delivers. The playback speed follows the fill level by a
// fraction of a percent, because the picture clock and the sound card never agree exactly.
const SIZE = 96000;
const FIRST_TARGET = 4800; // 100 ms
const MOST_TARGET = 19200;

class Playback extends AudioWorkletProcessor {
  constructor() {
    super();
    this.rings = [new Float32Array(SIZE), new Float32Array(SIZE)];
    this.write = 0;
    this.read = 0;
    this.playing = false;
    this.gain = 0;
    this.target = FIRST_TARGET;
    this.port.onmessage = ({ data }) => {
      if (data === 'clear') {
        this.read = this.write;
        this.playing = false;
        return;
      }
      const [left, right] = data;
      for (let i = 0; i < left.length; i++) {
        this.rings[0][this.write % SIZE] = left[i];
        this.rings[1][this.write++ % SIZE] = right[i];
      }
      if (this.write - this.read > this.target * 4) this.read = this.write - this.target;
    };
  }

  // A device that delivers unevenly gets a longer buffer. A pause also ends here, but then nothing
  // arrives for a while, and `lastDry` keeps it from counting.
  runDry() {
    this.playing = false;
    if (currentTime - (this.lastDry ?? -10) < 5 && this.target < MOST_TARGET) {
      this.target = Math.min(MOST_TARGET, this.target * 1.5);
      this.port.postMessage(this.target / 48000);
    }
    this.lastDry = currentTime;
  }

  process(_, [output]) {
    // The simulation runs at 48 kHz, the sound card perhaps not.
    const ratio = 48000 / sampleRate;
    if (!this.playing && this.write - this.read >= this.target) this.playing = true;
    const drift = (this.write - this.read - this.target) / this.target;
    const step = ratio * (1 + Math.max(-0.005, Math.min(0.005, drift * 0.005)));
    for (let i = 0; i < output[0].length; i++) {
      if (this.playing && this.write - this.read < 4) this.runDry();
      this.gain += ((this.playing ? 1 : 0) - this.gain) * 0.01;
      const k = Math.floor(this.read);
      const t = this.read - k;
      for (let c = 0; c < output.length; c++) {
        const ring = this.rings[c % 2];
        output[c][i] = this.gain * (ring[k % SIZE] * (1 - t) + ring[(k + 1) % SIZE] * t);
      }
      if (this.playing) this.read += step;
    }
    return true;
  }
}

registerProcessor('playback', Playback);
