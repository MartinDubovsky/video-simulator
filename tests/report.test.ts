import { expect, it } from 'vitest';
import { drift, rate } from '../src/speed-test/report';

it('rates against the 40 ms PAL frame', () => {
  expect([8, 20, 21, 40, 41].map(rate)).toEqual(['comfortable', 'comfortable', 'tight', 'tight', 'too slow']);
});

it('compares the first and last fifth of a run per frame', () => {
  const batches = [10, 10, 15, 20, 30].map((ms) => ({ ms, frames: 5 }));
  expect(drift(batches)).toEqual({ start: 2, end: 6 });
});

it('handles a run with a single batch', () => {
  expect(drift([{ ms: 50, frames: 5 }])).toEqual({ start: 10, end: 10 });
});
