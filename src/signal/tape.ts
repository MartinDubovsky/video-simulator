import { SWITCH_LINES, headLevel, headPosition, scanHeight, trackAt } from './head-path';
import { gaussian, pcg } from './noise';
import type { TapeSettings } from './settings';
import type { Standard } from './standards';
import { wander } from './wander';

/** The playback level is given for every 16th sample. */
export const ENVELOPE_STEP = 16;

/** What the mechanics of a recorder do to one frame. Computed here, applied by the GPU. */
export interface TapeMotion {
  /** Per line start: timing error in samples and colour phase error in radians. One extra line at the end. */
  lines: Float32Array;
  /** Playback level of the heads, 1 = full. */
  envelope: Float32Array;
}

const uniform = (seed: number, frame: number, n: number): number =>
  pcg((n ^ pcg((frame ^ pcg(seed)) >>> 0)) >>> 0) / 2 ** 32;

/** Share of the signal that a mistracked head still reads at height `v` of a field (0 = top). */
export function trackingLevel(error: number, v: number, drift: number): number {
  if (error <= 0) return 1;
  const center = 0.8 + 0.12 * drift;
  const width = 0.05 + 0.3 * error;
  const band = Math.min(1, 1.5 * error) * Math.exp(-(((v - center) / width) ** 2));
  return (1 - 0.4 * error) * (1 - band);
}

export function tapeMotion(std: Standard, s: TapeSettings, frame: number, generation: number): TapeMotion {
  const seed = (s.seed * 101 + generation) >>> 0;
  const perField = std.lines / 2;
  const lines = new Float32Array((std.lines + 1) * 2);
  // Copies were recorded in normal playback. Only the last one is on the deck that is being operated.
  const deck = generation === s.generations - 1 ? s : { ...s, rate: 1, unrest: 0 };
  const special = deck.rate !== 1 || deck.unrest > 0;
  const error = s.timebase * std.sampleRate * (deck.rate === 1 ? 1 : 1.5) * (1 + 6 * deck.unrest);
  const phase = (k: number) => 2 * Math.PI * uniform(seed, 0, 1000 + k);

  // Slow wander of the transport and faster vibration of the drum. Nothing in it repeats.
  const [sway, shake, drum, buzz] = [1.7, 7, 60, 170].map((rate, k) => wander(seed * 16 + k, rate)) as [
    ReturnType<typeof wander>, ReturnType<typeof wander>, ReturnType<typeof wander>, ReturnType<typeof wander>,
  ];
  let rough = 0;
  for (let l = 0; l <= std.lines; l++) {
    const t = (frame + l / std.lines) / std.frameRate;
    const slow = 1.6 * sway(t) + 1.0 * shake(t);
    const fast = 1.2 * drum(t) + 0.7 * buzz(t);
    rough += (gaussian(seed, frame, l) - rough) * 0.35;
    // Field position counted from the head switch: a jump first, then the tape settles.
    const inField = ((l + SWITCH_LINES) % perField + perField) % perField;
    const field = Math.floor((l + SWITCH_LINES) / perField) % 2;
    const jump = (field === 0 ? 3.2 : -2.4) * Math.exp(-inField / 14);
    lines[l * 2] = error * (slow + fast + 0.6 * rough + jump) + (special ? searchError(std, deck, l, t) : 0);
    lines[l * 2 + 1] = 0.05 * gaussian((seed ^ 0x5bd1e995) >>> 0, frame, l) * (1 + s.wear);
  }

  const total = std.samplesPerFrame;
  const envelope = new Float32Array(Math.ceil(total / ENVELOPE_STEP) + 2).fill(1);
  const perLine = Math.ceil(total / std.lines / ENVELOPE_STEP);
  const period = total / std.lines;
  const drift = Math.sin(2 * Math.PI * 0.07 * (frame / std.frameRate) + phase(4));
  if (s.tracking > 0 || special) {
    // Tracking changes slowly down the field, once per line is enough.
    for (let i = 0; i < envelope.length; i += perLine) {
      const line = (i * ENVELOPE_STEP) / period;
      const height = scanHeight(std, line);
      let level = trackingLevel(s.tracking, height, drift);
      if (special) {
        const second = line + SWITCH_LINES >= perField && line + SWITCH_LINES < 2 * perField;
        level *= headLevel(deck, headPosition(deck, height, second, frame / std.frameRate));
      }
      envelope.fill(level, i, i + perLine);
    }
  }
  const fade = (start: number, length: number, level: number) => {
    const end = Math.min(envelope.length, Math.ceil((start + length) / ENVELOPE_STEP));
    for (let i = Math.max(0, Math.floor(start / ENVELOPE_STEP)); i < end; i++) envelope[i]! *= level;
  };
  for (const field of [1, 2]) fade((perField * field - SWITCH_LINES) * period, 10e-6 * std.sampleRate, 0.1);

  // Dropouts: spots where the magnetic layer is missing. Mostly short, sometimes a scratch over several lines.
  const count = Math.floor(s.wear ** 2 * 40 + uniform(seed, frame, 1));
  for (let i = 0; i < count; i++) {
    const at = uniform(seed, frame, 10 + i * 3) * total;
    const long = uniform(seed, frame, 11 + i * 3) > 0.93 ? 8 : 1;
    fade(at, (4 - 14 * Math.log(uniform(seed, frame, 12 + i * 3) + 1e-6)) * long * 1e-6 * std.sampleRate, 0.02);
  }
  return { lines, envelope };
}

/** Extra timing error in samples at other than normal speed. */
function searchError(std: Standard, s: TapeSettings, line: number, seconds: number): number {
  if (s.rate === 1) return 0;
  const height = scanHeight(std, line);
  // The head meets the tape at another speed, which the drum only makes up for on average.
  const slope = 0.5e-6 * (height - 0.5) * Math.sign(s.rate - 1);
  // In long play neighbouring tracks do not begin at the same point of a line, so every strip is offset.
  const track = trackAt(headPosition(s, height, false, seconds));
  const offset = s.speed === 'SP' ? 0 : 0.9e-6 * ((track / 2) % 2 === 0 ? -1 : 1);
  return (slope + offset) * std.sampleRate;
}

/** Noise of the played-back carrier and of the colour signal, relative to the full level. */
export function tapeNoise(s: TapeSettings): { luma: number; chroma: number } {
  const slower = { SP: 1, LP: 1.5, EP: 2 }[s.speed];
  return { luma: (0.05 + 0.16 * s.wear) * slower, chroma: (0.06 + 0.2 * s.wear) * slower };
}
