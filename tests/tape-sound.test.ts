import { describe, expect, it } from 'vitest';
import { CHANNEL_DEFAULTS, TAPE_DEFAULTS } from '../src/signal/settings';
import { SOUND_RATE, SOUND_STEP, SoundReceiver, SoundTransmitter, TapeSound, blockLength, blockStart, soundCount, soundOffset } from '../src/signal/sound';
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
    const tx = new SoundTransmitter(std);
    const rx = new SoundReceiver(std);
    const out: number[] = [];
    for (let f = 0; f < 12; f++) {
      const audio = Float32Array.from({ length: blockLength(std, f) }, (_, i) =>
        0.5 * Math.sin((2 * Math.PI * 1000 * (blockStart(std, f) + i)) / SOUND_RATE));
      const phase = tx.modulate(audio);
      const wave = new Float32Array(soundCount(std, f) * 2);
      for (let i = 0; i < wave.length / 2; i++) {
        const at = i + soundOffset(std, f) / SOUND_STEP;
        const k = Math.floor(at);
        const turns = phase[k]! + (phase[k + 1]! - phase[k]!) * (at - k);
        wave[i * 2] = Math.cos(2 * Math.PI * turns);
        wave[i * 2 + 1] = Math.sin(2 * Math.PI * turns);
      }
      out.push(...rx.demodulate(wave, audio.length));
    }
    const tail = out.slice(4000, 4000 + 48 * 200);
    const { level, noise } = tone(tail, 1000);
    expect(level).toBeCloseTo(0.5, 1);
    expect(20 * Math.log10(level / Math.SQRT2 / noise)).toBeGreaterThan(45);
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

it('linear tape sound loses treble with speed and copies, Hi-Fi does not', () => {
  const treble = (s: Partial<typeof TAPE_DEFAULTS>) => {
    const audio = Float32Array.from({ length: 9600 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 8000 * i) / SOUND_RATE));
    const out = new TapeSound({ ...TAPE_DEFAULTS, wear: 0, timebase: 0, ...s }).process(audio, PAL);
    return rms(out.slice(4800)) / (0.3 * Math.SQRT1_2);
  };
  expect(treble({})).toBeGreaterThan(0.6);
  expect(treble({ speed: 'EP' })).toBeLessThan(0.3);
  expect(treble({ generations: 3 })).toBeLessThan(treble({}) * 0.9);
  expect(treble({ audio: 'hifi' })).toBeCloseTo(1, 1);
});
