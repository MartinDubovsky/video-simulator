import { framePhase, phaseStep } from './impair';
import { gaussian } from './noise';
import type { ChannelSettings, TapeSettings } from './settings';
import type { Standard } from './standards';
import { WANDER_RMS, WANDER_SPEED_RMS, wander } from './wander';
import { soundCarrier } from './wide-filters';

/** All sound is processed as mono at this rate. */
export const SOUND_RATE = 48_000;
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
export function soundPhaseStep(std: Standard, s: ChannelSettings, frame: number): { step: number; start: number } {
  const step = phaseStep(soundCarrier(std, s), std);
  return { step, start: framePhase(step, std, frame) };
}

/** Turns audio into the phase of a frequency-modulated carrier. */
export class SoundTransmitter {
  private phase = 0;
  private last = 0;
  private before = 0;
  constructor(private readonly std: Standard) {}

  /** Phase in turns at every 32nd sample of the frame, and one step beyond its end. */
  modulate(audio: Float32Array): Float32Array {
    const { std } = this;
    // Pre-emphasis: a boost of high tones that the receiver takes back together with the noise.
    const x = new Float32Array(audio.length + 1);
    x[0] = this.last;
    const tau = emphasisTime(std) * SOUND_RATE;
    for (let i = 0; i < audio.length; i++) {
      const v = audio[i]!;
      const boosted = v + tau * (v - this.before);
      this.before = v;
      x[i + 1] = Math.max(-1.2, Math.min(1.2, boosted));
    }
    this.last = x[audio.length]!;

    const steps = std.samplesPerFrame / SOUND_STEP;
    const out = new Float32Array(Math.ceil(steps) + 2);
    const swing = (deviation(std) * SOUND_STEP) / std.sampleRate;
    let phase = this.phase;
    for (let i = 0; i < out.length; i++) {
      out[i] = phase;
      const at = Math.min((i / steps) * audio.length, audio.length);
      const k = Math.min(Math.floor(at), audio.length - 1);
      phase += swing * (x[k]! + (x[k + 1]! - x[k]!) * (at - k));
    }
    // The frame ends between two steps.
    const whole = Math.floor(steps);
    const end = out[whole]! + (out[whole + 1]! - out[whole]!) * (steps - whole);
    this.phase = end - Math.floor(end);
    return out;
  }
}

/** Half length of the resampling filter, in output samples. */
const REACH = 6;
/** Carrier values next to a frame boundary that are bridged, because filters wrap around there. */
const SEAM = 7;
/** Steps of the tabulated filter between two carrier values. */
const FINE = 64;

/** FM receiver: discriminator, de-emphasis and conversion to the audio rate. */
export class SoundReceiver {
  private readonly rate: number;
  private lastI = 1;
  private lastQ = 0;
  private history: Float32Array;
  private lowpass = 0;
  /** Low-pass at 15 kHz, tabulated finely because its position falls anywhere between two values. */
  private readonly kernel: Float32Array;
  private readonly reach: number;

  constructor(private readonly std: Standard) {
    this.rate = std.sampleRate / SOUND_STEP;
    this.reach = (REACH * this.rate) / SOUND_RATE;
    const cutoff = 15_000 / this.rate;
    this.kernel = Float32Array.from({ length: Math.ceil(this.reach * FINE) + 2 }, (_, i) => {
      const d = i / FINE;
      const sinc = d === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * d) / (Math.PI * d);
      return d >= this.reach ? 0 : sinc * (0.5 + 0.5 * Math.cos((Math.PI * d) / this.reach));
    });
    this.history = new Float32Array(Math.ceil((2 * REACH * this.rate) / SOUND_RATE) + 2);
  }

  /** `wave` holds pairs of real and imaginary parts. Returns `length` audio samples. */
  demodulate(wave: Float32Array, length: number): Float32Array {
    const count = wave.length / 2;
    const { history } = this;
    const x = new Float32Array(history.length + count);
    x.set(history);
    const base = history.length;
    const scale = this.rate / (2 * Math.PI * deviation(this.std));
    for (let i = 0; i < count; i++) {
      const re = wave[i * 2]!;
      const im = wave[i * 2 + 1]!;
      x[base + i] = Math.atan2(im * this.lastI - re * this.lastQ, re * this.lastI + im * this.lastQ) * scale;
      this.lastI = re;
      this.lastQ = im;
    }
    // Both ends of a frame are unreliable: hold them until good values follow.
    const tail = x[x.length - SEAM - 1]!;
    for (let i = x.length - SEAM; i < x.length; i++) x[i] = tail;
    const from = x[base - 1]!;
    const to = x[base + SEAM]!;
    for (let i = 0; i < SEAM; i++) x[base + i] = from + ((to - from) * (i + 1)) / (SEAM + 1);

    // Low-pass and resampling in one step.
    const { reach, kernel } = this;
    const out = new Float32Array(length);
    const blend = 1 - Math.exp(-1 / (emphasisTime(this.std) * SOUND_RATE));
    for (let i = 0; i < length; i++) {
      const at = reach + (i * count) / length;
      let sum = 0, weight = 0;
      for (let k = Math.ceil(at - reach); k <= at + reach && k < x.length; k++) {
        const w = kernel[Math.round(Math.abs(k - at) * FINE)]!;
        sum += w * x[k]!;
        weight += w;
      }
      this.lowpass += blend * (sum / weight - this.lowpass);
      out[i] = this.lowpass;
    }
    this.history = x.slice(x.length - history.length);
    return out;
  }
}

/** Second-order low-pass or high-pass filter. */
class Biquad {
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  private readonly b0: number; private readonly b1: number; private readonly a1: number; private readonly a2: number;
  constructor(hz: number, high = false, q = Math.SQRT1_2) {
    const w = (2 * Math.PI * Math.min(hz, SOUND_RATE * 0.45)) / SOUND_RATE;
    const alpha = Math.sin(w) / (2 * q);
    const c = Math.cos(w);
    const a0 = 1 + alpha;
    this.b0 = (high ? 1 + c : 1 - c) / 2 / a0;
    this.b1 = (high ? -(1 + c) : 1 - c) / a0;
    this.a1 = (-2 * c) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  next(x: number): number {
    const y = this.b0 * (x + this.x2) + this.b1 * this.x1 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

const LINEAR_HZ = { SP: 10_000, LP: 7_000, EP: 4_800 } as const;
const LINE_LENGTH = 16_384;
/** The tape speed is recalculated after this many samples. */
const SPEED_STEP = 32;

/** Wow and flutter: random changes of tape speed, spread over slow and fast ones. */
const SPEED_CHANGES = [
  { rate: 0.5, weight: 1 }, { rate: 1.7, weight: 0.8 }, { rate: 4.7, weight: 0.55 },
  { rate: 11, weight: 0.35 }, { rate: 27, weight: 0.2 },
] as const;
const SPEED_WEIGHT = Math.hypot(...SPEED_CHANGES.map((c) => c.weight));

/** Typical deviation of the tape speed, 0.001 = 0.1 %. A good recorder reaches that, a worn one many times more. */
export const speedError = (s: TapeSettings): number => s.timebase * 7000 + s.wear * 0.0015;

/** Sound of one VHS generation: a narrow linear track, or Hi-Fi written by the rotating heads. */
class TapeTrack {
  private readonly low: Biquad;
  private readonly low2: Biquad;
  private readonly high = new Biquad(70, true);
  private readonly hiss = new Biquad(900, true);
  private readonly delay = new Float32Array(LINE_LENGTH);
  private n = 0;
  private lag = 0;
  private lagStep = 0;
  private readonly lagAt: (seconds: number) => number;

  constructor(private readonly s: TapeSettings, private readonly generation: number) {
    // A change of speed moves the position on the tape: the slower the change, the further.
    const parts = SPEED_CHANGES.map(({ rate, weight }, k) => ({
      movement: wander((s.seed * 211 + generation) * 16 + k, rate),
      size: ((speedError(s) * weight) / SPEED_WEIGHT) * (SOUND_RATE / (WANDER_SPEED_RMS * rate)),
    }));
    // Quiet and restless stretches alternate.
    const mood = wander((s.seed * 211 + generation) * 16 + 15, 0.15);
    const center = 8 + 4.5 * WANDER_RMS * Math.hypot(...parts.map((p) => p.size));
    this.lagAt = (seconds) => {
      const strength = 0.6 + 0.8 * Math.abs(mood(seconds));
      const lag = center + strength * parts.reduce((sum, p) => sum + p.size * p.movement(seconds), 0);
      return Math.min(Math.max(lag, 2), LINE_LENGTH - 4);
    };
    this.lag = this.lagAt(0);
    this.low = new Biquad(LINEAR_HZ[s.speed], false, 0.54);
    this.low2 = new Biquad(LINEAR_HZ[s.speed], false, 1.31);
  }

  process(audio: Float32Array, std: Standard): Float32Array {
    const { s } = this;
    const seed = s.seed * 211 + this.generation;
    const hifi = s.audio === 'hifi';
    const slower = { SP: 1, LP: 1.6, EP: 2.4 }[s.speed];
    const fieldRate = std.frameRate * 2;
    return audio.map((x) => {
      const n = this.n++;
      const t = n / SOUND_RATE;
      if (hifi) {
        // The sound changes heads with the picture; poor tracking makes every change audible.
        const sinceSwitch = (t * fieldRate) % 1;
        const loss = Math.max(0, s.tracking * 1.6 - 0.35) + s.wear * 0.05;
        const tick = sinceSwitch < 0.02 + 0.3 * Math.max(0, s.tracking - 0.3) ? loss : 0;
        return x * (1 - Math.min(1, tick)) + gaussian(seed, 0, n) * (0.0004 + 0.4 * tick);
      }
      // Uneven tape speed changes the pitch: wow is slow, flutter fast.
      this.delay[n % LINE_LENGTH] = x;
      if (n % SPEED_STEP === 0) this.lagStep = (this.lagAt((n + SPEED_STEP) / SOUND_RATE) - this.lag) / SPEED_STEP;
      this.lag += this.lagStep;
      const at = n - this.lag;
      const k = Math.floor(at);
      const read = (i: number) => this.delay[((i % LINE_LENGTH) + LINE_LENGTH) % LINE_LENGTH]!;
      const moved = read(k) + (read(k + 1) - read(k)) * (at - k);
      const noise = this.hiss.next(gaussian(seed, 0, n)) * (0.003 + 0.012 * s.wear) * slower;
      return this.high.next(this.low2.next(this.low.next(Math.tanh(moved * 1.1) / 1.1 + noise)));
    });
  }
}

export class TapeSound {
  private readonly tracks: TapeTrack[];
  constructor(s: TapeSettings) {
    this.tracks = Array.from({ length: s.generations }, (_, g) => new TapeTrack(s, g));
  }
  process(audio: Float32Array, std: Standard): Float32Array {
    return this.tracks.reduce((x, track) => track.process(x, std), audio);
  }
}
