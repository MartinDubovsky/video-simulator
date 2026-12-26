import { SOUND_RATE } from './sound-rate';

/** Below this level the compander amplifies no further. */
const FLOOR = 0.03;

/**
 * Halves the dynamics before a noisy path and doubles them after it, so quiet passages stay above the noise.
 * Both directions derive the gain from the signal in between. As long as the path does not change it, they
 * cancel out exactly. Use one object per direction.
 */
export class Compander {
  private level = FLOOR;

  compress(x: number): number {
    const y = Math.max(-1.2, Math.min(1.2, x / this.level));
    this.follow(y);
    return y;
  }

  expand(y: number): number {
    const x = y * this.level;
    this.follow(y);
    return x;
  }

  private follow(y: number): void {
    const size = Math.abs(y);
    this.level = Math.max(FLOOR, this.level + (size - this.level) * (size > this.level ? RISE : FALL));
  }
}

const RISE = 1 - Math.exp(-1 / (0.0015 * SOUND_RATE));
const FALL = 1 - Math.exp(-1 / (0.06 * SOUND_RATE));
