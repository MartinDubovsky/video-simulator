import type { ChannelSettings, TapeSettings } from './settings';
import type { Standard } from './standards';

/** Length of the filters for tape and channel. They need sharper edges than those of the composite chain. */
export const WIDE_TAPS = 127;
export const WIDE_MID = (WIDE_TAPS - 1) / 2;

/** Interleaved real and imaginary parts. */
export type ComplexFilter = Float32Array;

const GRID = 1024;

/** Zero-phase filter from a gain curve over positive and negative frequencies (frequency sampling, Hamming window). */
export function designFilter(gain: (hz: number) => number, sampleRate: number): ComplexFilter {
  const curve = Array.from({ length: GRID }, (_, i) => gain(((i < GRID / 2 ? i : i - GRID) * sampleRate) / GRID));
  const out = new Float32Array(WIDE_TAPS * 2);
  for (let t = 0; t < WIDE_TAPS; t++) {
    const k = t - WIDE_MID;
    let re = 0, im = 0;
    curve.forEach((g, i) => {
      if (g === 0) return;
      const angle = (2 * Math.PI * ((i * k) % GRID)) / GRID;
      re += g * Math.cos(angle);
      im += g * Math.sin(angle);
    });
    const window = 0.54 + 0.46 * Math.cos((Math.PI * k) / (WIDE_MID + 1));
    // The filter is applied as a sum over x[n + k], hence the conjugate.
    out[t * 2] = (re / GRID) * window;
    out[t * 2 + 1] = (-im / GRID) * window;
  }
  return out;
}

/** Complex response of a filter at one frequency. */
export function responseAt(h: ComplexFilter, hz: number, sampleRate: number): [number, number] {
  let re = 0, im = 0;
  for (let t = 0; t < h.length / 2; t++) {
    const angle = (2 * Math.PI * hz * (t - WIDE_MID)) / sampleRate;
    const c = Math.cos(angle), s = Math.sin(angle);
    re += h[t * 2]! * c - h[t * 2 + 1]! * s;
    im += h[t * 2]! * s + h[t * 2 + 1]! * c;
  }
  return [re, im];
}

/** 1 below `from`, 0 above `to`, a cosine slope in between. */
const fall = (f: number, from: number, to: number): number =>
  f <= from ? 1 : f >= to ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * (f - from)) / (to - from));

// ---- Tape ----

/** Frequencies of the VHS luma carrier at sync tip and white, and of the colour-under carrier. */
export const tapeCarrier = (std: Standard): { sync: number; white: number; under: number } =>
  std.name === 'PAL' ? { sync: 3.8e6, white: 4.8e6, under: 626_953 } : { sync: 3.4e6, white: 4.4e6, under: 629_371 };

/** Luma bandwidth per tape speed. */
export const TAPE_LUMA_HZ = { SP: 3.0e6, LP: 2.6e6, EP: 2.3e6 } as const;

/** Boost of high frequencies before recording; playback undoes it and lowers the noise with it. */
const emphasis = (f: number): number => Math.sqrt((1 + (f / 0.25e6) ** 2) / (1 + (f / 1e6) ** 2));

export function tapeFilters(std: Standard, speed: TapeSettings['speed']) {
  const fs = std.sampleRate;
  const limit = TAPE_LUMA_HZ[speed] * (std.name === 'PAL' ? 1 : 0.94);
  const wanted = (f: number) => fall(Math.abs(f), limit - 0.25e6, limit + 0.25e6);
  const record = designFilter((f) => emphasis(f) * wanted(f), fs);
  // Playback inverts what the finite recording filter really does, not its ideal curve.
  let play = designFilter((f) => wanted(f) / emphasis(f), fs);
  const target = Array.from({ length: GRID }, (_, i) => {
    const f = ((i < GRID / 2 ? i : i - GRID) * fs) / GRID;
    return wanted(f) / emphasis(f);
  });
  for (let round = 0; round < 6; round++) {
    for (let i = 0; i < GRID; i++) {
      const f = ((i < GRID / 2 ? i : i - GRID) * fs) / GRID;
      if (Math.abs(f) > limit - 0.3e6) continue;
      const total = responseAt(record, f, fs)[0] * responseAt(play, f, fs)[0];
      target[i]! *= 1 + 0.7 * (1 / Math.max(total, 0.2) - 1);
    }
    play = designFilter((f) => target[Math.round((f * GRID) / fs + GRID) % GRID]!, fs);
  }
  const { sync, white } = tapeCarrier(std);
  const center = (sync + white) / 2;
  // The heads lose the highest frequencies; below lies the colour-under band.
  const heads = designFilter((f) => (f < 0 ? 0 : fall(-f, -1.4e6, -1.0e6) * fall(f, center + 1.8e6, center + 3e6)), fs);
  const chroma = designFilter((f) => fall(Math.abs(f), 0.35e6, 0.65e6), fs);
  return { record, heads, play, chroma };
}

// ---- Channel ----

/** Vision carrier level at blanking and its drop from blanking to white. Modulation is negative: sync is strongest. */
export const modulation = (std: Standard): { blanking: number; depth: number } =>
  std.name === 'PAL' ? { blanking: 0.73, depth: 0.63 } : { blanking: 0.75, depth: 0.625 };

export const soundCarrier = (std: Standard, s: ChannelSettings): number => (std.name === 'PAL' ? s.palSound : 4.5e6);
/** Distance of the second sound carrier of European stereo from the first: 15.5 lines. */
const SECOND_HZ = 15.5 * 15_625;
/** Britain never used it: with sound at 6 MHz, stereo was digital. */
export const hasSecondCarrier = (std: Standard, s: ChannelSettings): boolean => std.name === 'PAL' && s.stereo && s.palSound !== 6e6;
/** Above the first carrier in B/G, below it in D/K. */
export const secondCarrier = (std: Standard, s: ChannelSettings): number =>
  soundCarrier(std, s) + (s.palSound > 6e6 ? -SECOND_HZ : SECOND_HZ);
/** Sound carrier amplitude against the vision carrier at sync tip (-13 dB). */
export const SOUND_LEVEL = 0.224;
/** The second one is weaker (-20 dB). */
export const SECOND_LEVEL = 0.1;
/** Share of the sound carrier that the picture receiver lets through for intercarrier sound. */
const SOUND_SHELF = 0.03;

export function channelFilters(std: Standard, s: ChannelSettings) {
  const fs = std.sampleRate;
  const sound = soundCarrier(std, s);
  // The picture has to end below the lowest sound carrier.
  const lowest = hasSecondCarrier(std, s) ? Math.min(sound, secondCarrier(std, s)) : sound;
  const video = designFilter((f) => fall(Math.abs(f), lowest - 0.75e6, lowest - 0.3e6), fs);
  const receiver = designFilter((offset) => {
    // A wrongly tuned set moves the whole channel against its filter.
    const f = offset + s.tuning;
    if (f <= -0.75e6 || f >= sound + 0.8e6) return 0;
    if (f < 0.75e6) return 1 + f / 0.75e6; // Nyquist slope: both sidebands add up to a flat response
    const shelf = 2 * SOUND_SHELF;
    return shelf * fall(f, sound + 0.3e6, sound + 0.8e6) + (2 - shelf) * fall(f, lowest - 0.75e6, lowest - 0.3e6);
  }, fs);
  // Narrow window around DC for the sound carrier after it has been shifted there.
  const narrow = designFilter((f) => fall(Math.abs(f), 0.02e6, 0.2e6), fs);
  /** A window, shifted up to a sound carrier. */
  const shifted = (window: ComplexFilter, hz: number) => window.map((_, i) => {
    const angle = (-2 * Math.PI * hz * ((i >> 1) - WIDE_MID)) / fs;
    return window[i & ~1]! * (i % 2 === 0 ? Math.cos(angle) : Math.sin(angle));
  });
  // American stereo needs more room around its carrier.
  const wide = std.name === 'NTSC' && s.stereo;
  const tone = shifted(wide ? designFilter((f) => fall(Math.abs(f), 0.12e6, 0.3e6), fs) : narrow, sound);
  return { video, receiver, narrow, tone, second: shifted(narrow, secondCarrier(std, s)) };
}
