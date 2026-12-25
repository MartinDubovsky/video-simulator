import type { TapeSettings } from './settings';
import type { Standard } from './standards';
import { wander } from './wander';

/**
 * Tracks lie side by side on the tape, one field each, and are written alternately by two heads whose
 * gaps are tilted differently. A head can only read the tracks of its own tilt, every second one.
 * At normal speed the tape moves by one track per field and the head stays on its track. At any other
 * speed it crosses `rate - 1` tracks during a field, and between two readable ones there is only noise.
 */

/** Position of the head in tracks, where even numbers are the middle of a readable track. */
export function headPosition(s: TapeSettings, v: number, second: boolean, seconds: number): number {
  // While the servo looks for the right position, the head runs through several tracks.
  const lost = s.unrest * 2.6;
  if (s.rate === 1) return lost;
  if (s.rate === 0) {
    // The recorder stops the tape where the noise falls to the edge of the picture. With only two heads
    // the other one then has the wrong tilt for the same track. A second pair of heads avoids that.
    const stop = s.heads === 4 ? 2.03 : 1.87 + (second ? 1 : 0);
    return stop - v + lost;
  }
  // Search speeds are odd, so the noise bars stand still but for the inaccuracy of the servo.
  const unsteady = 0.25 * wander(s.seed * 977 + 5, 0.4)(seconds);
  return 0.35 + unsteady + (s.rate - 1) * v + lost;
}

/** Which track is being read: 0 is the current one, 2 the next of the same tilt. */
export const trackAt = (position: number): number => 2 * Math.round(position / 2);

/** Share of the full signal that the head picks up. Heads are a little wider than the tracks. */
export function headLevel(s: TapeSettings, position: number): number {
  const spare = s.heads === 4 ? 0.35 : 0.1;
  return Math.min(1, Math.max(0, 1 + spare - Math.abs(position - trackAt(position))));
}

/** Lines before the vertical sync at which the rotating heads change over. */
export const SWITCH_LINES = 6.5;

/** Height within the scan of a head, 0 to 1, for a line of the frame. */
export function scanHeight(std: Standard, line: number): number {
  const perField = std.lines / 2;
  return (((line + SWITCH_LINES) % perField) + perField) % perField / perField;
}

export interface Strip {
  /** Picture rows. */
  from: number;
  to: number;
  /** When the middle of the strip is read, as a share of the scan. */
  height: number;
}

/** Parts of the picture that come from different tracks, and so from different moments, during search. */
export function searchStrips(std: Standard, s: TapeSettings, seconds: number): Strip[] {
  const strips: (Strip & { track: number })[] = [];
  for (let k = 0; k < std.activeRows / 2; k++) {
    const line = std.firstLine[0] + k;
    const track = trackAt(headPosition(s, scanHeight(std, line), false, seconds));
    // Not wrapped: below the head switch the next scan has already begun, which is later still.
    const height = (line + SWITCH_LINES) / (std.lines / 2);
    const last = strips.at(-1);
    if (last?.track === track) {
      last.to = 2 * k + 2;
      last.height = (std.firstLine[0] + last.from / 2 + SWITCH_LINES + line + SWITCH_LINES) / std.lines;
    } else {
      strips.push({ from: 2 * k, to: 2 * k + 2, height, track });
    }
  }
  return strips.map(({ from, to, height }) => ({ from, to, height }));
}
