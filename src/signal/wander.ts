import { gaussian } from './noise';

/**
 * Smooth random movement over time without any repeating rhythm: random values at regular moments,
 * joined by a cubic B-spline. Faster than `rate` times a second nothing changes much.
 * The same seed always gives the same movement, at whatever moments it is read.
 */
export function wander(seed: number, rate: number): (seconds: number) => number {
  let index = NaN;
  const c = [0, 0, 0, 0];
  return (seconds) => {
    const at = Math.max(0, seconds * rate);
    const k = Math.floor(at);
    if (k !== index) {
      index = k;
      for (let i = 0; i < 4; i++) c[i] = gaussian(seed >>> 0, 0x3c6ef372, k + i);
    }
    const t = at - k;
    const u = 1 - t;
    return (u * u * u * c[0]! + (3 * t * t * t - 6 * t * t + 4) * c[1]!
      + (3 * u * u * u - 6 * u * u + 4) * c[2]! + t * t * t * c[3]!) / 6;
  };
}

/** RMS of the movement, and of its speed for a rate of 1. */
export const WANDER_RMS = 0.479;
export const WANDER_SPEED_RMS = 0.816;
