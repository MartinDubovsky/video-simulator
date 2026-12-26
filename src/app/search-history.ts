import type { Strip } from '../signal/head-path';

/** Pictures of the source kept on the GPU, because a searching head reads from several moments in one field. */
export const HISTORY_SLOTS = 4;

/** Keeps track of which slot holds which moment. The pictures themselves stay in the signal chain. */
export class SearchHistory {
  private entries: { slot: number; at: number }[] = [];

  constructor(private readonly slots = HISTORY_SLOTS) {}

  /** Slot for the picture of this moment. The one that is furthest in the past is used again. */
  add(at: number): number {
    let slot = this.entries.length;
    if (slot >= this.slots) {
      const oldest = this.entries.reduce((a, b) => (b.at < a.at ? b : a));
      this.entries.splice(this.entries.indexOf(oldest), 1);
      slot = oldest.slot;
    }
    this.entries.push({ slot, at });
    return slot;
  }

  /** Which slot each strip of a field comes from. The lower ones were read later. */
  choose(strips: Strip[], fieldMs: number, now: number): { slot: number; from: number; to: number }[] {
    return strips.map(({ from, to, height }) => {
      const wanted = now - (1 - height) * fieldMs;
      const best = this.entries.reduce((a, b) => (Math.abs(b.at - wanted) < Math.abs(a.at - wanted) ? b : a));
      return { slot: best.slot, from, to };
    });
  }

  get empty(): boolean {
    return this.entries.length === 0;
  }

  clear(): void {
    this.entries = [];
  }
}
