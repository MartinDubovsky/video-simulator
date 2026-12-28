import type { Standard } from '../signal/standards';
import type { RasterWindow } from '../signal/window';

/** What the beam does during one refresh of the screen. Times count in fields from the start of the shown one. */
export interface BeamStep {
  from: number;
  to: number;
  /** How long white shines, as a share of a field. Darker light shines for a shorter time. */
  length: number;
}

/** Slower screens show a field too few times for a moving beam. A little less than two allows for rounding. */
export const MIN_STEPS = 1.9;

/** When the beam reaches a picture row. A field starts with the blanked lines and ends with the last row. */
export const beamTime = (std: Standard, row: number): number => (std.lines - std.activeRows + row) / std.lines;

/**
 * Average light during the step, for a place that the beam hits at time `hit`. beam.wgsl does the same.
 * The place shines at full strength for a time that follows from its brightness. A screen cannot flash
 * brighter than white, but this way the light over a whole field is exactly right at any refresh rate.
 */
export function beamLight(hit: number, light: number, previous: number, { from, to, length }: BeamStep): number {
  const during = (start: number, l: number) => Math.max(0, Math.min(to, start + l * length) - Math.max(from, start));
  // The last rows can still shine from the field before the previous one, which looked almost the same.
  return (during(hit, light) + during(hit - 1, previous) + during(hit - 2, previous)) / (to - from);
}

/** Fills the `Beam` struct of beam.wgsl. */
export const packBeam = (std: Standard, w: RasterWindow, step: BeamStep): Float32Array<ArrayBuffer> =>
  new Float32Array([step.from, step.to, step.length, beamTime(std, w.row0), beamTime(std, w.row1), 0, 0, 0]);
