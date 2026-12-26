import { describe, expect, it } from 'vitest';
import { advise, verdict } from '../src/app/benchmark';
import type { Measurement } from '../src/app/benchmark';
import { previewPlan } from '../src/app/clock';
import { BLOCKS, activeStages, defaults, toSettings } from '../src/app/controls';
import { HELP } from '../src/app/help';
import { PRESETS, applyPreset, isActive } from '../src/app/presets';
import { SoundPipeline } from '../src/app/sound-pipeline';
import { CHANNEL_DEFAULTS, TAPE_DEFAULTS } from '../src/signal/settings';
import { SOUND_RATE, SOUND_STEP, blockLength, blockStart, soundCount, soundOffset } from '../src/signal/sound';
import type { Stereo } from '../src/signal/sound';
import { TapeSound, speedError } from '../src/signal/tape-sound';
import { NTSC, PAL } from '../src/signal/standards';
import { wander } from '../src/signal/wander';
import { rms } from './helpers';

describe('preview plan', () => {
  const base = { motion: 'film', scan: 'steady', probing: false, fast: false } as const;
  it('leaves out the second field only where nobody sees it', () => {
    expect(previewPlan(base).oneField).toBe(true);
    expect(previewPlan({ ...base, probing: true }).oneField).toBe(false);
    expect(previewPlan({ ...base, scan: 'off' }).oneField).toBe(false);
    expect(previewPlan({ ...base, scan: 'interlaced' }).oneField).toBe(false);
    expect(previewPlan({ ...base, motion: 'video' }).oneField).toBe(false);
  });
  it('always leaves it out when fast', () => {
    expect(previewPlan({ motion: 'video', scan: 'interlaced', probing: true, fast: true }))
      .toEqual({ oneField: true, motion: 'film', scan: 'steady' });
  });
});

describe('device test', () => {
  const run = (...ms: number[]): Measurement[] =>
    ms.map((v, i) => ({ name: `Look ${i}`, ms: v, stages: {}, extreme: i === ms.length - 1 }));
  it('rates against the 40 ms frame', () => {
    expect([10, 30, 31, 40, 41].map(verdict)).toEqual(['smooth', 'smooth', 'borderline', 'borderline', 'drops frames']);
  });
  it('says what the device can do', () => {
    expect(advise(run(5, 10, 20))).toMatch(/everything smoothly/);
    expect(advise(run(5, 10, 50))).toMatch(/all presets/);
    expect(advise(run(5, 35, 50))).toMatch(/drop frames in the preview: Look 1\./);
    expect(advise(run(50, 60, 90))).toMatch(/too slow/);
  });
});

it('explains every stage that changes the signal', () => {
  const needed = BLOCKS.filter((b) => ['encoder', 'tape', 'impairments', 'channel', 'decoder'].includes(b.section));
  for (const { id } of needed) expect(HELP[id], id).toBeDefined();
  for (const id of Object.keys(HELP)) expect(BLOCKS.some((b) => b.id === id), id).toBe(true);
});

it('names the stages at work', () => {
  expect(activeStages(defaults())).toEqual([]);
  const tape = applyPreset(PRESETS.find((p) => p.name === 'Pirate channel')!, defaults());
  expect(activeStages(tape)).toEqual(['VHS SP, 2 copies', 'TV channel']);
  expect(activeStages({ ...defaults(), 'noise.on': true, flywheel: 20 })).toEqual(['Noise', 'Decoder adjusted']);
  expect(PRESETS.filter((p) => isActive(p, tape)).map((p) => p.name)).toEqual(['Pirate channel']);
});

describe('wander', () => {
  it('repeats for a seed, at any order of reading', () => {
    const a = wander(5, 3), b = wander(5, 3);
    const forward = [0.1, 1.7, 9.3].map(a);
    expect([9.3, 1.7, 0.1].map(b).reverse()).toEqual(forward);
    expect(wander(6, 3)(1.7)).not.toBe(forward[1]);
  });
});

/** Relative speed of the tape every 10 ms, measured from the zero crossings of a played-back tone. */
function speedOf(tape: Partial<typeof TAPE_DEFAULTS>, seconds: number): number[] {
  const tone = Float32Array.from({ length: seconds * SOUND_RATE }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 3000 * i) / SOUND_RATE));
  const [out] = new TapeSound({ ...TAPE_DEFAULTS, on: true, wear: 0, ...tape }, PAL).process([tone, tone]);
  const crossings: number[] = [];
  for (let i = SOUND_RATE; i < out.length; i++) {
    if (out[i - 1]! < 0 && out[i]! >= 0) crossings.push(i - out[i]! / (out[i]! - out[i - 1]!));
  }
  const speeds = [];
  for (let k = 0; k + 30 < crossings.length; k += 30) {
    speeds.push((30 * SOUND_RATE) / 3000 / (crossings[k + 30]! - crossings[k]!) - 1);
  }
  return speeds;
}

describe('wow and flutter', () => {
  const s = { timebase: 500e-9 };
  const speeds = speedOf(s, 40);

  it('has the intended size', () => {
    const size = rms(speeds) / speedError({ ...TAPE_DEFAULTS, wear: 0, ...s });
    expect(size).toBeGreaterThan(0.5);
    expect(size).toBeLessThan(1.6);
  });

  it('has no steady rhythm', () => {
    // A periodic movement puts most of its energy into one or two frequencies.
    const n = speeds.length;
    const power: number[] = [];
    for (let f = 1; f < n / 2; f++) {
      let re = 0, im = 0;
      speeds.forEach((v, i) => {
        re += v * Math.cos((2 * Math.PI * f * i) / n);
        im += v * Math.sin((2 * Math.PI * f * i) / n);
      });
      power.push(re * re + im * im);
    }
    const total = power.reduce((a, b) => a + b, 0);
    const strongest = power.sort((a, b) => b - a).slice(0, 2).reduce((a, b) => a + b, 0);
    expect(strongest / total).toBeLessThan(0.25);
  });
});

describe('live sound through the channel', () => {
  const settings = { ...toSettings(defaults(), PAL), channel: { ...CHANNEL_DEFAULTS, on: true } };
  const tone = (std: typeof PAL, f: number): Stereo => {
    const x = Float32Array.from({ length: blockLength(std, f) }, (_, i) =>
      0.5 * Math.sin((2 * Math.PI * 1000 * (blockStart(std, f) + i)) / SOUND_RATE));
    return [x, x];
  };
  const quality = (x: number[]) => {
    let c = 0, s = 0;
    const w = (2 * Math.PI * 1000) / SOUND_RATE;
    x.forEach((v, i) => { c += (2 * v * Math.cos(w * i)) / x.length; s += (2 * v * Math.sin(w * i)) / x.length; });
    const rest = rms(x.map((v, i) => v - c * Math.cos(w * i) - s * Math.sin(w * i)));
    return 20 * Math.log10(Math.hypot(c, s) / Math.SQRT2 / rest);
  };

  it.each([PAL, NTSC])('$name stays clean without any answer from the GPU', (std) => {
    const p = new SoundPipeline(std);
    const out: number[] = [];
    for (let f = 0; f < 10; f++) out.push(...p.hear(p.send(tone(std, f), settings).phase!, f, blockLength(std, f))[0]);
    expect(quality(out.slice(4000, 4000 + 48 * 200))).toBeGreaterThan(45);
  });

  it('takes over the noise of the channel, also from one field', () => {
    const learned = (noise: number) => {
      const p = new SoundPipeline(PAL);
      const out: number[] = [];
      for (let f = 0; f < 10; f++) {
        const { phase } = p.send(tone(PAL, f), settings);
        out.push(...p.hear(phase!, f, blockLength(PAL, f))[0]);
        const wave = new Float32Array(2 * Math.floor(soundCount(PAL, f) / 2));
        for (let i = 0; i < wave.length / 2; i++) {
          const at = i + soundOffset(PAL, f) / SOUND_STEP;
          const k = Math.floor(at);
          const { first } = phase!;
          const angle = 2 * Math.PI * (first[k]! + (first[k + 1]! - first[k]!) * (at - k));
          wave[i * 2] = Math.cos(angle) + noise * Math.sin(i * 12.9898 + f) * Math.cos(i * 78.233);
          wave[i * 2 + 1] = Math.sin(angle) + noise * Math.cos(i * 39.425 + f) * Math.sin(i * 11.13);
        }
        p.learn({ first: wave }, phase!, f);
      }
      return quality(out.slice(4000, 4000 + 48 * 200));
    };
    expect(learned(0)).toBeGreaterThan(45);
    expect(learned(0.4)).toBeLessThan(learned(0) - 10);
  });
});
