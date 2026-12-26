import { describe, expect, it } from 'vitest';
import { CHANNEL_DEFAULTS, TAPE_DEFAULTS } from '../src/signal/settings';
import { SOUND_RATE, SOUND_STEP, SoundReceiver, SoundTransmitter, blockLength, blockStart, soundCount, soundOffset } from '../src/signal/sound';
import type { Carriers, Stereo } from '../src/signal/sound';
import { TapeSound } from '../src/signal/tape-sound';
import { gaussian } from '../src/signal/noise';
import type { Standard } from '../src/signal/standards';
import { NTSC, PAL } from '../src/signal/standards';
import { tapeMotion, trackingLevel } from '../src/signal/tape';
import { channelFilters, responseAt, tapeFilters } from '../src/signal/wide-filters';
import { rms } from './helpers';

const gain = (h: Float32Array, hz: number, fs: number) => Math.hypot(...responseAt(h, hz, fs));

describe.each([PAL, NTSC])('$name', (std) => {
  const fs = std.sampleRate;

  it('tape playback undoes the recording emphasis', () => {
    const { record, play } = tapeFilters(std, 'SP');
    for (let hz = 0; hz <= 2.2e6; hz += 1e5) {
      expect(Math.abs(responseAt(record, hz, fs)[0] * responseAt(play, hz, fs)[0] - 1)).toBeLessThan(0.05);
    }
    expect(gain(record, 1e6, fs)).toBeGreaterThan(2);
  });

  it('receiver has a Nyquist slope, a flat video band and a weak sound carrier', () => {
    const { receiver } = channelFilters(std, CHANNEL_DEFAULTS);
    const sound = std.name === 'PAL' ? 5.5e6 : 4.5e6;
    expect(gain(receiver, 0, fs)).toBeCloseTo(1, 1);
    for (let hz = 0; hz < sound - 0.9e6; hz += 1e5) {
      expect(gain(receiver, hz, fs) + gain(receiver, -hz, fs)).toBeCloseTo(2, 1);
    }
    expect(gain(receiver, sound, fs)).toBeCloseTo(0.06, 1.7);
  });

  it('sound survives FM, also across frame boundaries', () => {
    const { audio: [left] } = overTheAir(std, sine(1000, 0.5), sine(1000, 0.5), false);
    const { level, noise } = tone(left, 1000);
    expect(level).toBeCloseTo(0.5, 1);
    expect(20 * Math.log10(level / Math.SQRT2 / noise)).toBeGreaterThan(45);
  });

  it('stereo keeps both sides apart', () => {
    for (const [l, r] of [[1000, 400], [5000, 1000]] as const) {
      const { audio: [left, right], stereo } = overTheAir(std, sine(l, 0.3), sine(r, 0.3), true);
      expect(stereo).toBe(true);
      const db = (x: number[], want: number, other: number) => 20 * Math.log10(tone(x, want).level / tone(x, other).level);
      expect(tone(left, l).level).toBeCloseTo(0.3, 1);
      expect(tone(right, r).level).toBeCloseTo(0.3, 1);
      expect(db(left, l, r)).toBeGreaterThan(20);
      expect(db(right, r, l)).toBeGreaterThan(20);
      // No whistle of the pilot tone is left.
      expect(tone(left, 15_734).level).toBeLessThan(0.002);
    }
  });

  it('stereo is noisier than mono and is given up in strong noise', () => {
    const hiss = (stereo: boolean, noise: number) => {
      const result = overTheAir(std, sine(1000, 0.3), sine(400, 0.3), stereo, noise);
      const [x] = result.audio;
      const a = tone(x, 1000), b = tone(x, 400);
      return { hiss: Math.sqrt(Math.max(0, a.noise ** 2 - b.level ** 2 / 2)), stereo: result.stereo };
    };
    expect(hiss(true, 0.05).stereo).toBe(true);
    expect(hiss(true, 0.05).hiss).toBeGreaterThan(hiss(false, 0.05).hiss);
    expect(hiss(true, 0.6).stereo).toBe(false);
  });

  it('spaces the sound carrier values evenly across frames', () => {
    for (let f = 0; f < 40; f++) {
      const last = soundOffset(std, f) + (soundCount(std, f) - 1) * SOUND_STEP;
      expect(soundOffset(std, f + 1) + std.samplesPerFrame - last).toBe(SOUND_STEP);
    }
  });

  it('tape motion repeats for a seed and jumps at the head switch', () => {
    const s = { ...TAPE_DEFAULTS, timebase: 500e-9 };
    const a = tapeMotion(std, s, 7, 0);
    expect(tapeMotion(std, s, 7, 0)).toEqual(a);
    expect(tapeMotion(std, s, 7, 1).lines).not.toEqual(a.lines);
    const at = Math.floor(std.lines / 2 - 6);
    expect(Math.abs(a.lines[at * 2]! - a.lines[(at - 2) * 2]!)).toBeGreaterThan(10);
  });
});

type Sound = (sample: number) => number;
const sine = (hz: number, level: number): Sound => (i) => level * Math.sin((2 * Math.PI * hz * i) / SOUND_RATE);

/** Sends sound on its carriers without a picture. `noise` is relative to the first carrier. */
function overTheAir(std: Standard, l: Sound, r: Sound, stereo: boolean, noise = 0) {
  const tx = new SoundTransmitter(std);
  const rx = new SoundReceiver(std);
  const out: [number[], number[]] = [[], []];
  for (let f = 0; f < 20; f++) {
    const block = (sound: Sound) => Float32Array.from({ length: blockLength(std, f) }, (_, i) => sound(blockStart(std, f) + i));
    const audio: Stereo = [block(l), block(r)];
    const receive = (phase: Float32Array, seed: number, amount: number) => {
      const wave = new Float32Array(soundCount(std, f) * 2);
      for (let i = 0; i < wave.length / 2; i++) {
        const at = i + soundOffset(std, f) / SOUND_STEP;
        const k = Math.floor(at);
        const turns = phase[k]! + (phase[k + 1]! - phase[k]!) * (at - k);
        wave[i * 2] = Math.cos(2 * Math.PI * turns) + amount * gaussian(seed, f, i);
        wave[i * 2 + 1] = Math.sin(2 * Math.PI * turns) + amount * gaussian(seed + 1, f, i);
      }
      return wave;
    };
    const { first, second } = tx.modulate(audio, stereo);
    const waves: Carriers = { first: receive(first, 1, noise), ...(second ? { second: receive(second, 3, noise * 2.24) } : {}) };
    rx.demodulate(waves, audio[0].length).forEach((x, c) => out[c]!.push(...x));
  }
  const settled = out.map((x) => x.slice(12_000, 12_000 + 48 * 300)) as [number[], number[]];
  return { audio: settled, stereo: rx.stereo };
}

/** Amplitude of a tone, and RMS of everything else. */
function tone(x: number[], hz: number): { level: number; noise: number } {
  let c = 0, s = 0;
  const w = (2 * Math.PI * hz) / SOUND_RATE;
  x.forEach((v, i) => { c += (2 * v * Math.cos(w * i)) / x.length; s += (2 * v * Math.sin(w * i)) / x.length; });
  return { level: Math.hypot(c, s), noise: rms(x.map((v, i) => v - c * Math.cos(w * i) - s * Math.sin(w * i))) };
}

it('good tracking keeps the full level, bad tracking loses a band', () => {
  expect(trackingLevel(0, 0.8, 0)).toBe(1);
  expect(trackingLevel(0.8, 0.8, 0)).toBeLessThan(0.05);
  expect(trackingLevel(0.3, 0.1, 0)).toBeGreaterThan(0.8);
});

const played = (s: Partial<typeof TAPE_DEFAULTS>, l: Sound, r: Sound, length = 48_000) => {
  const tape = new TapeSound({ ...TAPE_DEFAULTS, wear: 0, timebase: 0, ...s }, PAL);
  const audio: Stereo = [Float32Array.from({ length }, (_, i) => l(i)), Float32Array.from({ length }, (_, i) => r(i))];
  const [left, right] = tape.process(audio);
  return { left: [...left.slice(length / 2)], right: [...right.slice(length / 2)], stereo: tape.stereo };
};

it('linear tape sound loses treble with speed and copies, Hi-Fi does not', () => {
  const treble = (s: Partial<typeof TAPE_DEFAULTS>) =>
    rms(played(s, sine(8000, 0.3), sine(8000, 0.3)).left) / (0.3 * Math.SQRT1_2);
  expect(treble({})).toBeGreaterThan(0.6);
  expect(treble({ speed: 'EP' })).toBeLessThan(0.3);
  expect(treble({ generations: 3 })).toBeLessThan(treble({}) * 0.9);
  expect(treble({ audio: 'hifi' })).toBeCloseTo(1, 1);
});

it('tape tracks keep as much of stereo as they should', () => {
  const apart = (audio: 'linear' | 'stereo' | 'hifi') => {
    const { left } = played({ audio }, sine(1000, 0.3), sine(400, 0.3));
    return 20 * Math.log10(tone(left, 1000).level / tone(left, 400).level);
  };
  expect(Math.abs(apart('linear'))).toBeLessThan(1);
  expect(apart('stereo')).toBeGreaterThan(25);
  expect(apart('stereo')).toBeLessThan(35);
  expect(apart('hifi')).toBeGreaterThan(45);
});

it('Hi-Fi is quiet on a good tape and falls back to mono when tracking is lost', () => {
  const noise = (s: Partial<typeof TAPE_DEFAULTS>) => rms(played(s, () => 0, () => 0).left);
  expect(noise({ audio: 'hifi' })).toBeLessThan(noise({ audio: 'linear' }) / 5);
  expect(noise({ audio: 'stereo' })).toBeGreaterThan(noise({ audio: 'linear' }) * 1.2);
  expect(played({ audio: 'hifi' }, sine(1000, 0.3), sine(400, 0.3)).stereo).toBe(true);
  const lost = played({ audio: 'hifi', tracking: 0.9 }, sine(1000, 0.3), sine(400, 0.3));
  expect(lost.stereo).toBe(false);
  expect(tone(lost.left, 400).level).toBeGreaterThan(0.1);
});
