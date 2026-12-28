import type { Standard } from '../signal/standards';
import type { RasterWindow } from '../signal/window';

/** What the beam does during one refresh of the screen. Times count in fields from the start of the shown one. */
export interface BeamStep {
  /** End of the refresh. */
  to: number;
  /** Refreshes per field. */
  steps: number;
  /** How long white shines, as a share of a field. Darker light shines for a shorter time. */
  length: number;
  /** Lets the light of a refresh fade into the next one, instead of the same flash for every line. */
  soft: boolean;
}

/** Slower screens show a field too few times for a moving beam. A little less than two allows for rounding. */
export const MIN_STEPS = 1.9;

/** When the beam reaches a picture row. A field starts with the blanked lines and ends with the last row. */
export const beamTime = (std: Standard, row: number): number => (std.lines - std.activeRows + row) / std.lines;

/**
 * Average light during the step, for a place that the beam hits at time `hit`. beam.wgsl does the same.
 * The place shines at full strength for a time that follows from its brightness. A screen cannot flash
 * brighter than white, but this way the light over a whole field is right at any refresh rate.
 *
 * The flash normally begins with the refresh in which the beam arrives. Then all lines get the same
 * sequence of levels, only at different moments, and look equally bright however slowly the pixels of the
 * screen react. A soft edge divides the flash between two refreshes, in a different way for every line.
 */
export function beamLight(hit: number, light: number, previous: number, { to, steps, length, soft }: BeamStep): number {
  const during = (start: number, l: number) => {
    const age = (to - start) * steps;
    const shines = l * length * steps;
    if (soft) return Math.max(0, Math.min(age, shines) - Math.max(age - 1, 0));
    return age < 0 ? 0 : Math.min(1, Math.max(0, shines - Math.floor(age)));
  };
  // The last rows can still shine from the field before the previous one, which looked almost the same.
  return during(hit, light) + during(hit - 1, previous) + during(hit - 2, previous);
}

/** Fills the `Beam` struct of beam.wgsl. */
export const packBeam = (std: Standard, w: RasterWindow, s: BeamStep): Float32Array<ArrayBuffer> =>
  new Float32Array([s.to, s.steps, s.length, +s.soft, beamTime(std, w.row0), beamTime(std, w.row1), 0, 0]);
