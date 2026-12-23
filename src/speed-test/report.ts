/** A PAL frame lasts 40 ms. Half of it is left for video decoding, sound and the interface. */
const FRAME_MS = 40;
const COMFORTABLE_MS = 20;

export type Rating = 'comfortable' | 'tight' | 'too slow';

export function rate(msPerFrame: number): Rating {
  if (msPerFrame <= COMFORTABLE_MS) return 'comfortable';
  return msPerFrame <= FRAME_MS ? 'tight' : 'too slow';
}

/** Average time per frame at the start and at the end of a run, to reveal heat throttling. */
export function drift(batches: { ms: number; frames: number }[]): { start: number; end: number } {
  const size = Math.max(1, Math.floor(batches.length / 5));
  const average = (part: typeof batches) =>
    part.reduce((s, b) => s + b.ms, 0) / part.reduce((s, b) => s + b.frames, 0);
  return { start: average(batches.slice(0, size)), end: average(batches.slice(-size)) };
}
