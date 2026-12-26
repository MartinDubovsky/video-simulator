import { framePhase, phaseStep } from './impair';
import { Compander } from './compander';
import type { ChannelSettings } from './settings';
import { SOUND_RATE } from './sound-rate';
import type { Standard } from './standards';
import { secondCarrier, soundCarrier } from './wide-filters';

export { SOUND_RATE };

/** Left and right. */
export type Stereo = readonly [left: Float32Array, right: Float32Array];
/** One value list per sound carrier: phases in turns, or received real and imaginary parts. */
export interface Carriers {
  first: Float32Array;
  /** Only PAL has a second one, and only for stereo. */
  second?: Float32Array;
}

export const silence = (length: number): Stereo => [new Float32Array(length), new Float32Array(length)];
export const middle = ([left, right]: Stereo): Float32Array => left.map((v, i) => (v + right[i]!) / 2);

/** The GPU delivers one value of the sound carrier for this many samples. */
export const SOUND_STEP = 32;

/** First audio sample that belongs to a TV frame. NTSC frames differ in length by one sample. */
export const blockStart = (std: Standard, frame: number): number => Math.round((frame * SOUND_RATE) / std.frameRate);
export const blockLength = (std: Standard, frame: number): number => blockStart(std, frame + 1) - blockStart(std, frame);

const deviation = (std: Standard): number => (std.name === 'PAL' ? 50_000 : 25_000);
const emphasisTime = (std: Standard): number => (std.name === 'PAL' ? 50e-6 : 75e-6);

/** Offset of the first carrier value in a frame; keeps the spacing even across frames. */
export const soundOffset = (std: Standard, frame: number): number =>
  (SOUND_STEP - (((frame % SOUND_STEP) * (std.samplesPerFrame % SOUND_STEP)) % SOUND_STEP)) % SOUND_STEP;
export const soundCount = (std: Standard, frame: number): number =>
  Math.ceil((std.samplesPerFrame - soundOffset(std, frame)) / SOUND_STEP);

/** Phase of the unmodulated sound carrier, in the integer form used by the GPU. */
export function soundPhaseStep(std: Standard, s: ChannelSettings, frame: number, second = false): { step: number; start: number } {
  const step = phaseStep(second ? secondCarrier(std, s) : soundCarrier(std, s), std);
  return { step, start: framePhase(step, std, frame) };
}

/** Sound carrier values per second. */
const stepRate = (std: Standard): number => std.sampleRate / SOUND_STEP;
const lineRate = (std: Standard): number => std.lines * std.frameRate;

/**
 * American stereo (BTSC): the sum of both sides is sent as before, so old sets hear it. The difference
 * lies above it on a suppressed carrier at twice the line frequency. A pilot tone at the line frequency
 * tells the receiver that it is there, and with which phase. Levels are relative to the sum.
 */
const PILOT_NTSC = 0.2;
const DIFFERENCE = 2;
/**
 * European stereo (A2): a second, weaker carrier only for the right side. The first one keeps the sum. The
 * second also has a pilot tone at 3.5 times the line frequency, whose strength swings 117.5 times a second.
 */
const PILOT_PAL = 0.05;
const PILOT_PAL_LINES = 3.5;

/** Pre-emphasis: a boost of high tones that the receiver takes back together with the noise. */
class Emphasis {
  private before = 0;
  private last = 0;
  constructor(private readonly std: Standard) {}
  /** The result begins with the last value of the block before. */
  apply(audio: Float32Array): Float32Array {
    const x = new Float32Array(audio.length + 1);
    x[0] = this.last;
    const tau = emphasisTime(this.std) * SOUND_RATE;
    for (let i = 0; i < audio.length; i++) {
      const v = audio[i]!;
      x[i + 1] = Math.max(-1.2, Math.min(1.2, v + tau * (v - this.before)));
      this.before = v;
    }
    this.last = x[audio.length]!;
    return x;
  }
}

/** Phase of one carrier, continuous from frame to frame. */
class Modulator {
  private phase = 0;
  constructor(private readonly std: Standard) {}
  /** `value` gives the frequency in units of the full deviation, in the middle of every step. */
  run(value: (step: number) => number): Float32Array {
    const { std } = this;
    const steps = std.samplesPerFrame / SOUND_STEP;
    const out = new Float32Array(Math.ceil(steps) + 2);
    const swing = deviation(std) / stepRate(std);
    let phase = this.phase;
    for (let i = 0; i < out.length; i++) {
      out[i] = phase;
      phase += swing * value(i + 0.5);
    }
    // The frame ends between two steps.
    const whole = Math.floor(steps);
    const end = out[whole]! + (out[whole + 1]! - out[whole]!) * (steps - whole);
    this.phase = end - Math.floor(end);
    return out;
  }
}

/** Turns audio into the phases of the frequency-modulated sound carriers. */
export class SoundTransmitter {
  private readonly main: Emphasis;
  private readonly right: Emphasis;
  private readonly first: Modulator;
  private readonly second: Modulator;
  private readonly compander = new Compander();
  private difference = 0;
  private frames = 0;

  constructor(private readonly std: Standard) {
    this.main = new Emphasis(std);
    this.right = new Emphasis(std);
    this.first = new Modulator(std);
    this.second = new Modulator(std);
  }

  /** Phases in turns at every 32nd sample of the frame, and one step beyond its end. */
  modulate(audio: Stereo, stereo = false): Carriers {
    const { std } = this;
    const { length } = audio[0];
    const steps = std.samplesPerFrame / SOUND_STEP;
    const read = (x: Float32Array) => (step: number) => {
      const at = Math.min((step / steps) * length, length);
      const k = Math.min(Math.floor(at), length - 1);
      return x[k]! + (x[k + 1]! - x[k]!) * (at - k);
    };
    const sum = read(this.main.apply(middle(audio)));
    const frame = this.frames++;
    if (!stereo) return { first: this.first.run(sum) };
    if (std.name === 'PAL') {
      const right = read(this.right.apply(audio[1]));
      const turn = (2 * Math.PI) / stepRate(std);
      const pilot = turn * PILOT_PAL_LINES * lineRate(std);
      const mark = (turn * lineRate(std)) / 133;
      const begin = (frame % 266) * steps;
      return {
        first: this.first.run(sum),
        second: this.second.run((i) =>
          right(i) + PILOT_PAL * (1 + 0.5 * Math.sin(mark * (begin + i))) * Math.sin(pilot * (begin + i))),
      };
    }
    const x = new Float32Array(length + 1);
    x[0] = this.difference;
    for (let i = 0; i < length; i++) x[i + 1] = this.compander.compress((audio[0][i]! - audio[1][i]!) / 2);
    this.difference = x[length]!;
    const difference = read(x);
    // A frame has a whole number of lines, so the pilot begins every frame with the same phase.
    const pilot = (2 * Math.PI * lineRate(std)) / stepRate(std);
    return {
      first: this.first.run((i) =>
        sum(i) + PILOT_NTSC * Math.sin(pilot * i) + DIFFERENCE * difference(i) * Math.sin(2 * pilot * i)),
    };
  }
}

/** Carrier values next to a frame boundary that are bridged, because filters wrap around there. */
const SEAM = 7;
/** Steps of the tabulated filter between two carrier values. */
const FINE = 64;

/** Half length of the filter below, and how many values it leaves unreliable after a frame boundary. */
const SPLIT = 5;
const SPLIT_SEAM = SEAM + 2 * SPLIT;

/** Separates two neighbouring carriers better than the short filter on the GPU can: passes 110 kHz to both sides. */
class CarrierFilter {
  private history = new Float32Array(4 * SPLIT);
  private readonly taps: number[];
  constructor(std: Standard) {
    const cutoff = 125_000 / stepRate(std);
    const taps = Array.from({ length: SPLIT + 1 }, (_, k) =>
      (k === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * k) / (Math.PI * k)) * (0.54 + 0.46 * Math.cos((Math.PI * k) / (SPLIT + 1))));
    const sum = taps.reduce((a, v, k) => a + (k ? 2 : 1) * v, 0);
    this.taps = taps.map((v) => v / sum);
  }
  /** Delays by `SPLIT` values. */
  run(wave: Float32Array): Float32Array {
    const { history, taps } = this;
    const x = new Float32Array(history.length + wave.length);
    x.set(history);
    x.set(wave, history.length);
    const out = new Float32Array(wave.length);
    for (let i = 0; i < out.length; i++) {
      const c = i + 2 * SPLIT;
      let sum = taps[0]! * x[c]!;
      for (let k = 1; k <= SPLIT; k++) sum += taps[k]! * (x[c - 2 * k]! + x[c + 2 * k]!);
      out[i] = sum;
    }
    this.history = x.slice(x.length - history.length);
    return out;
  }
}

/** Frequency of a received carrier in units of the full deviation. */
class Discriminator {
  private lastI = 1;
  private lastQ = 0;
  constructor(private readonly std: Standard) {}
  run(wave: Float32Array): Float32Array {
    const scale = stepRate(this.std) / (2 * Math.PI * deviation(this.std));
    const out = new Float32Array(wave.length / 2);
    for (let i = 0; i < out.length; i++) {
      const re = wave[i * 2]!;
      const im = wave[i * 2 + 1]!;
      out[i] = Math.atan2(im * this.lastI - re * this.lastQ, re * this.lastI + im * this.lastQ) * scale;
      this.lastI = re;
      this.lastQ = im;
    }
    return out;
  }
}

/** Low-pass at 15 kHz and conversion to the audio rate in one step. */
class Resampler {
  private history: Float32Array;
  /** Tabulated finely because its position falls anywhere between two values. */
  private readonly kernel: Float32Array;
  private readonly reach: number;

  /** `half` is half the length of the filter in audio samples. */
  constructor(std: Standard, half: number) {
    const rate = stepRate(std);
    this.reach = (half * rate) / SOUND_RATE;
    const cutoff = 15_000 / rate;
    this.kernel = Float32Array.from({ length: Math.ceil(this.reach * FINE) + 2 }, (_, i) => {
      const d = i / FINE;
      const sinc = d === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * d) / (Math.PI * d);
      return d >= this.reach ? 0 : sinc * (0.5 + 0.5 * Math.cos((Math.PI * d) / this.reach));
    });
    this.history = new Float32Array(Math.ceil((2 * half * rate) / SOUND_RATE) + 2);
  }

  run(input: Float32Array, length: number): Float32Array {
    const { history, reach, kernel } = this;
    const count = input.length;
    const x = new Float32Array(history.length + count);
    x.set(history);
    x.set(input, history.length);
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const at = reach + (i * count) / length;
      let sum = 0, weight = 0;
      for (let k = Math.ceil(at - reach); k <= at + reach && k < x.length; k++) {
        const w = kernel[Math.round(Math.abs(k - at) * FINE)]!;
        sum += w * x[k]!;
        weight += w;
      }
      out[i] = sum / weight;
    }
    this.history = x.slice(x.length - history.length);
    return out;
  }
}

/** Both ends of a frame are unreliable: straight lines replace them. Returns the last good value. */
function bridge(x: Float32Array, from: number, head = SEAM): number {
  const n = x.length;
  const tail = x[n - SEAM - 1]!;
  x.fill(tail, n - SEAM);
  const to = x[head]!;
  for (let i = 0; i < head; i++) x[i] = from + ((to - from) * (i + 1)) / (head + 1);
  return tail;
}

/** Strength and phase of one frequency. `turn` is its angle per value. */
function measure(x: Float32Array, turn: number, from = SEAM, to = x.length - SEAM): { size: number; angle: number } {
  // Whole periods only, or the rest would count as well.
  const length = Math.floor(Math.round(((to - from) * turn) / (2 * Math.PI) - 0.5) * ((2 * Math.PI) / turn));
  let s = 0, c = 0;
  // Turning a pointer step by step is much faster than a sine for every value.
  const [stepRe, stepIm] = [Math.cos(turn), Math.sin(turn)];
  let re = Math.cos(turn * from), im = Math.sin(turn * from);
  for (let i = from; i < from + length; i++) {
    s += x[i]! * im;
    c += x[i]! * re;
    const next = re * stepRe - im * stepIm;
    im = re * stepIm + im * stepRe;
    re = next;
  }
  return { size: (2 * Math.hypot(s, c)) / length, angle: Math.atan2(c, s) };
}

/** FM receiver: takes the sound off the carriers and separates the sides if there is a pilot tone. */
export class SoundReceiver {
  /** Whether both sides are separated at the moment. */
  stereo = false;
  /** Slides from 0 (the same on both sides) to 1, so that a change does not click. */
  private width = 0;
  private readonly firstFilter: CarrierFilter;
  private readonly secondFilter: CarrierFilter;
  private readonly first: Discriminator;
  private readonly second: Discriminator;
  private readonly main: Resampler;
  private readonly side: Resampler;
  private readonly compander = new Compander();
  private lowMain = 0;
  private lowSide = 0;
  private lastMain = 0;
  private lastSide = 0;
  private quality = 0;
  private noise = 0;
  private frame = 0;

  constructor(private readonly std: Standard) {
    this.firstFilter = new CarrierFilter(std);
    this.secondFilter = new CarrierFilter(std);
    this.first = new Discriminator(std);
    this.second = new Discriminator(std);
    // The American difference signal begins right above the sum and needs a steeper filter.
    const half = std.name === 'PAL' ? 6 : 12;
    this.main = new Resampler(std, half);
    this.side = new Resampler(std, half);
  }

  /** The carriers hold pairs of real and imaginary parts. Returns `length` audio samples. */
  demodulate(waves: Carriers, length: number): Stereo {
    const x = this.first.run(waves.second ? this.firstFilter.run(waves.first) : waves.first);
    const pal = this.std.name === 'PAL';
    const turn = (2 * Math.PI * lineRate(this.std)) / stepRate(this.std);
    let side: Float32Array | undefined;
    if (pal) {
      if (waves.second) {
        side = this.second.run(this.secondFilter.run(waves.second));
        this.judge(measure(side, turn * PILOT_PAL_LINES).size / PILOT_PAL, side, [2.6, 2.9, 4.1, 4.4]);
        this.lastSide = bridge(side, this.lastSide, SPLIT_SEAM);
      } else {
        this.judge(0, x, []);
      }
      this.lastMain = bridge(x, this.lastMain, waves.second ? SPLIT_SEAM : SEAM);
    } else {
      const pilot = measure(x, turn);
      this.judge(pilot.size / PILOT_NTSC, x, [3.3, 3.45, 3.6, 3.75]);
      if (pilot.size > PILOT_NTSC * 0.3) side = this.split(x, turn, pilot);
      else this.lastMain = bridge(x, this.lastMain);
    }

    const sum = this.main.run(x, length);
    const other = this.side.run(side ?? new Float32Array(x.length), length);
    const blend = 1 - Math.exp(-1 / (emphasisTime(this.std) * SOUND_RATE));
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      this.lowMain += blend * (sum[i]! - this.lowMain);
      const m = this.lowMain;
      let d: number;
      if (pal) {
        this.lowSide += blend * (other[i]! - this.lowSide);
        d = m - this.lowSide;
      } else {
        d = this.compander.expand(other[i]! / DIFFERENCE);
      }
      this.width += ((this.stereo ? 1 : 0) - this.width) * 0.001;
      left[i] = m + d * this.width;
      right[i] = m - d * this.width;
    }
    return [left, right];
  }

  /** A receiver only opens the second channel if the pilot tone stands clearly above the noise. */
  private judge(pilot: number, x: Float32Array, quiet: number[]): void {
    const turn = (2 * Math.PI * lineRate(this.std)) / stepRate(this.std);
    // At these places between the signals there is nothing but noise. One of them per frame is enough.
    if (quiet.length) this.noise += (measure(x, turn * quiet[this.frame++ % quiet.length]!).size - this.noise) * 0.2;
    const good = pilot > 0.4 && this.noise < NOISE_LIMIT ? 1 : 0;
    this.quality += (good - this.quality) * 0.2;
    if (this.quality > 0.7) this.stereo = true;
    if (this.quality < 0.3) this.stereo = false;
  }

  /** Takes sum and difference apart. `x` becomes the sum; both still contain higher frequencies. */
  private split(x: Float32Array, turn: number, pilot: { size: number; angle: number }): Float32Array {
    const n = x.length;
    const carrier = Float32Array.from(x, (_, i) => Math.sin(2 * (turn * i + pilot.angle)));
    for (let i = 0; i < n; i++) x[i]! -= pilot.size * Math.sin(turn * i + pilot.angle);
    // At both ends, sum and difference go on as they are nearby, on a clean carrier.
    const near = Math.round((4 * Math.PI) / turn);
    const mean = (from: number): [number, number] => {
      let m = 0, d = 0;
      for (let i = from; i < from + near; i++) { m += x[i]! / near; d += (2 * x[i]! * carrier[i]!) / near; }
      return [m, d];
    };
    const [m0, d0] = [this.lastMain, this.lastSide];
    const [m1, d1] = mean(SEAM);
    const [m2, d2] = mean(n - SEAM - near);
    for (let i = 0; i < SEAM; i++) {
      const t = (i + 1) / (SEAM + 1);
      x[i] = m0 + (m1 - m0) * t + (d0 + (d1 - d0) * t) * carrier[i]!;
      const k = n - SEAM + i;
      x[k] = m2 + d2 * carrier[k]!;
    }
    this.lastMain = m2;
    this.lastSide = d2;
    return x.map((v, i) => 2 * v * carrier[i]!);
  }
}

/** Noise of a frequency measured over a frame, in units of the deviation, that ends stereo reception. */
const NOISE_LIMIT = 0.012;
