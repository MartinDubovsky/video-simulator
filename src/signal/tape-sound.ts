import { Compander } from './compander';
import { gaussian, pcg } from './noise';
import type { TapeSettings } from './settings';
import { SOUND_RATE, middle, silence } from './sound';
import type { Stereo } from './sound';
import type { Standard } from './standards';
import { trackingLevel } from './tape';
import { WANDER_RMS, WANDER_SPEED_RMS, wander } from './wander';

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

/** The narrow linear track at the edge of the tape. */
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

  /** `side` is 0 for a mono track, 1 and 2 for the two halves of a stereo track. */
  constructor(private readonly s: TapeSettings, private readonly generation: number, private readonly side: 0 | 1 | 2 = 0) {
    // A change of speed moves the position on the tape: the slower the change, the further.
    const parts = SPEED_CHANGES.map(({ rate, weight }, k) => ({
      movement: wander((s.seed * 211 + generation) * 16 + k, rate),
      size: ((speedError(s) * weight) / SPEED_WEIGHT) * (SOUND_RATE / (WANDER_SPEED_RMS * rate)),
    }));
    // Quiet and restless stretches alternate.
    const mood = wander((s.seed * 211 + generation) * 16 + 15, 0.15);
    // A sound head that is not quite upright reads one half of the track later. It moves with the tape.
    const lean = wander((s.seed * 211 + generation) * 16 + 14, 0.8);
    const skew = (seconds: number) => (0.25 + 1.5 * s.wear) * (0.6 + 0.4 * lean(seconds));
    const center = 8 + 4.5 * WANDER_RMS * Math.hypot(...parts.map((p) => p.size));
    this.lagAt = (seconds) => {
      const strength = 0.6 + 0.8 * Math.abs(mood(seconds));
      const lag = center + strength * parts.reduce((sum, p) => sum + p.size * p.movement(seconds), 0);
      return Math.min(Math.max(lag + (this.side === 2 ? skew(seconds) : 0), 2), LINE_LENGTH - 4);
    };
    this.lag = this.lagAt(0);
    this.low = new Biquad(LINEAR_HZ[s.speed], false, 0.54);
    this.low2 = new Biquad(LINEAR_HZ[s.speed], false, 1.31);
  }

  process(audio: Float32Array): Float32Array {
    const { s } = this;
    const seed = s.seed * 211 + this.generation + this.side * 50_021;
    // Half as wide a track gives half the power against the same hiss.
    const slower = { SP: 1, LP: 1.6, EP: 2.4 }[s.speed] * (this.side ? Math.SQRT2 : 1);
    return audio.map((x) => {
      const n = this.n++;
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

/** How much one half of a stereo track hears of the other. */
const CROSSTALK = 0.03;
/** Levels of the Hi-Fi carriers at which noise takes over, and above which nothing of it is left. */
const LOST = 0.12;
const CLEAR = 0.32;

/**
 * Hi-Fi sound: the rotating heads write one FM carrier for each side, deep in the tape below the picture.
 * A compander halves the dynamics on tape. Where a carrier is lost, bursts of noise get through, and if
 * that lasts, the recorder falls back to the linear track, which is mono.
 */
class HifiTrack {
  private readonly linear: TapeTrack;
  private readonly sides = [new Compander(), new Compander()] as const;
  private readonly playback = [new Compander(), new Compander()] as const;
  private readonly held = [0, 0];
  private readonly drift: (seconds: number) => number;
  private n = 0;
  private quality = 1;
  private width = 1;
  /** A dropout: its start and end in samples. */
  private hole = { from: -1, to: -1 };
  private field = -1;
  working = true;

  constructor(private readonly s: TapeSettings, private readonly generation: number, private readonly std: Standard) {
    this.linear = new TapeTrack(s, generation);
    this.drift = wander(s.seed * 101 + generation + 7, 0.1);
  }

  process(audio: Stereo): Stereo {
    const { s, std } = this;
    const edge = this.linear.process(middle(audio));
    const out = silence(audio[0].length);
    const fieldRate = std.frameRate * 2;
    const seed = s.seed * 211 + this.generation;
    const perField = SOUND_RATE / fieldRate;
    for (let i = 0; i < out[0].length; i++) {
      const n = this.n++;
      const field = Math.floor(n / perField);
      const height = n / perField - field;
      const change = field !== this.field;
      if (change) {
        this.field = field;
        this.hole = this.holeIn(field, perField);
      }
      const level = trackingLevel(s.tracking, height, this.drift(n / SOUND_RATE)) * (1 - 0.35 * s.wear)
        * (n >= this.hole.from && n < this.hole.to ? 0.05 : 1);
      let clear = 1;
      for (const c of [0, 1] as const) {
        // The right side has the higher carrier, which the tape gives back more weakly.
        const carrier = c === 0 ? level : level ** 1.4;
        const t = Math.min(1, Math.max(0, (carrier - LOST) / (CLEAR - LOST)));
        const kept = t * t * (3 - 2 * t);
        clear = Math.min(clear, kept);
        const noise = gaussian(seed + c * 60_013, 1, n);
        let y = this.sides[c].compress(audio[c][i]!);
        y = kept * y + noise * (0.0035 / Math.max(carrier, 0.1) + 0.25 * (1 - kept));
        // At the change of heads the last value is held, and both heads differ a little.
        if (change) y = this.held[c]!;
        this.held[c] = y;
        y += (field % 2 === 0 ? 1 : -1) * 0.002 * (1 + 2 * s.wear);
        out[c][i] = this.playback[c].expand(y);
      }
      this.quality += (clear - this.quality) / (0.15 * SOUND_RATE);
      if (this.quality < 0.7) this.working = false;
      if (this.quality > 0.9) this.working = true;
      this.width += ((this.working ? 1 : 0) - this.width) * 0.002;
      for (const c of [0, 1] as const) out[c][i] = out[c][i]! * this.width + edge[i]! * (1 - this.width);
    }
    return out;
  }

  private holeIn(field: number, perField: number): { from: number; to: number } {
    const chance = (k: number) => pcg((field * 4 + k) ^ pcg(this.s.seed * 307 + this.generation)) / 2 ** 32;
    if (chance(0) > this.s.wear ** 2 * 0.25) return { from: -1, to: -1 };
    const from = Math.floor((field + chance(1)) * perField);
    return { from, to: from + 5 - 30 * Math.log(chance(2) + 1e-6) };
  }
}

/** The sound of all generations of a tape. */
export class TapeSound {
  private readonly stages: ((audio: Stereo) => Stereo)[];
  private readonly hifi: HifiTrack[] = [];

  constructor(private readonly s: TapeSettings, std: Standard) {
    this.stages = Array.from({ length: s.generations }, (_, g) => {
      if (s.audio === 'hifi') {
        const track = new HifiTrack(s, g, std);
        this.hifi.push(track);
        return (x) => track.process(x);
      }
      if (s.audio === 'stereo') {
        const [left, right] = [new TapeTrack(s, g, 1), new TapeTrack(s, g, 2)];
        return ([l, r]) => [
          left.process(l.map((v, i) => v + CROSSTALK * r[i]!)), right.process(r.map((v, i) => v + CROSSTALK * l[i]!)),
        ];
      }
      const track = new TapeTrack(s, g);
      return (x) => {
        const mono = track.process(middle(x));
        return [mono, mono];
      };
    });
  }

  /** Whether both sides are separate now. */
  get stereo(): boolean {
    return this.s.audio === 'stereo' || (this.s.audio === 'hifi' && this.hifi.every((t) => t.working));
  }

  process(audio: Stereo): Stereo {
    return this.stages.reduce((x, stage) => stage(x), audio);
  }
}
