import { describe, expect, it } from 'vitest';
import { gainAt, lowPass, notch } from '../src/signal/filters';
import { PAL } from '../src/signal/standards';

const fs = PAL.sampleRate;

describe.each([31, 63, 127])('%i taps', (taps) => {
  it('low-pass passes DC, halves the cutoff and is symmetric', () => {
    const h = lowPass(taps, 2.5e6, fs);
    expect(h).toHaveLength(taps);
    expect(gainAt(h, 0, fs)).toBeCloseTo(1, 5);
    expect(gainAt(h, 2.5e6, fs)).toBeCloseTo(0.5, 1);
    for (let i = 0; i < taps; i++) expect(h[i]).toBeCloseTo(h[taps - 1 - i]!, 7);
  });

  it('low-pass attenuates the stop band by more than 40 dB', () => {
    const h = lowPass(taps, 2.5e6, fs);
    for (let hz = 5e6; hz < fs / 2; hz += 1e5) expect(gainAt(h, hz, fs)).toBeLessThan(0.01);
  });

  it('notch passes DC and removes the subcarrier', () => {
    const h = notch(taps, PAL.subcarrier, 0.8e6, fs);
    expect(gainAt(h, 0, fs)).toBeCloseTo(1, 1);
    expect(gainAt(h, PAL.subcarrier, fs)).toBeLessThan(0.001);
  });
});

it('rejects an even number of taps', () => {
  expect(() => lowPass(32, 1e6, fs)).toThrow(/odd/);
});
