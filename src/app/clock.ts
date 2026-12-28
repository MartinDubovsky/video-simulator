/** What to do at a new field. Skipped fields never swap the first field with the second. */
export interface FieldPlan {
  frame: number;
  captureFirst: boolean;
  captureSecond: boolean;
  process: boolean;
  view: 'woven' | 'first-field' | 'second-field' | 'keep';
}

/**
 * Decides the work for TV field number `field`.
 * @param captured frame whose first field is already captured
 * @param processed last processed frame
 * @param scan scanline mode; it decides which fields of a film frame are drawn
 */
export function planField(
  field: number, motion: 'film' | 'video', captured: number, processed: number,
  scan: 'off' | 'steady' | 'interlaced' = 'off',
): FieldPlan {
  const frame = Math.floor(field / 2);
  if (motion === 'film') {
    const fresh = frame !== processed;
    let view: FieldPlan['view'] = fresh ? (scan === 'off' ? 'woven' : 'first-field') : 'keep';
    if (scan === 'interlaced') view = field % 2 === 0 ? 'first-field' : 'second-field';
    return { frame, captureFirst: fresh, captureSecond: fresh, process: fresh, view };
  }
  // The frame is complete after its second field; it is shown during the following two fields.
  if (field % 2 === 0) {
    return {
      frame, captureFirst: true, captureSecond: false, process: false,
      view: processed >= 0 && processed === frame - 1 ? 'second-field' : 'keep',
    };
  }
  return { frame, captureFirst: captured !== frame, captureSecond: true, process: true, view: 'first-field' };
}

export interface PreviewPlan {
  /** Only the first field is computed, which halves the work. */
  oneField: boolean;
  motion: 'film' | 'video';
  scan: 'off' | 'steady' | 'interlaced';
}

/**
 * How much of the signal the live picture needs. Steady scanlines over film never show the second
 * field, so leaving it out changes nothing. `fast` leaves it out in every case.
 */
export function previewPlan(want: Omit<PreviewPlan, 'oneField'> & { probing: boolean; fast: boolean }): PreviewPlan {
  const { motion, scan, probing, fast } = want;
  if (fast) return { oneField: true, motion: 'film', scan: scan === 'off' ? 'off' : 'steady' };
  // The probes also look at the second field.
  return { oneField: motion === 'film' && scan === 'steady' && !probing, motion, scan };
}

/** Largest change of the field rate for the sake of an even motion. 50 fields on a 60 Hz screen need 20 %. */
const MAX_STRETCH = 0.21;
const INTERVALS = 90;
/** While the beam is drawn, the fields fall back by one refresh in this many seconds. */
const SLIP_SECONDS = 60;

/**
 * Counts TV fields. A tube shows every field for exactly the same time. A screen that refreshes 60 times
 * a second cannot do that with 50 fields: every fifth one would stay twice as long, and motion would
 * stutter. So by default every field gets the same number of refreshes, and time passes a little faster
 * or slower for the signal. The video itself keeps its speed, because fields look up its picture by time.
 */
export class FieldClock {
  private position = 0;
  private last: number | undefined;
  private intervals: number[] = [];
  private refreshMs = 0;
  /** Refreshes per field, or 0 while the clock runs freely. */
  private refreshes = 0;
  private wanted = 50;

  /** Refresh rate of the screen in Hz, or 0 while it is unknown. */
  get screenRate(): number {
    return this.refreshMs ? 1000 / this.refreshMs : 0;
  }

  /** Fields per second as they really come. */
  get fieldRate(): number {
    return this.refreshes ? this.screenRate / this.refreshes : this.wanted;
  }

  /** How often the screen refreshes during a field, or 0 while that is unknown. */
  get steps(): number {
    return this.screenRate / this.fieldRate;
  }

  /** Time in fields. */
  get time(): number {
    return this.position;
  }

  /** Continues with this field. */
  restart(field: number): void {
    this.position = field;
    this.last = undefined;
  }

  /**
   * Has to be called for every refresh with its time; returns the current field.
   *
   * With `slip`, the fields drift slowly against the refreshes. An LCD changes the polarity of its pixels
   * with every refresh. If a pixel flashed at every fourth one for hours, it would always be the same
   * polarity, and an image could stay behind for a while.
   */
  tick(now: number, fieldRate: number, follow: boolean, slip = false): number {
    this.wanted = fieldRate;
    const passed = this.last === undefined ? 0 : Math.max(0, now - this.last);
    this.last = now;
    if (passed > 0) this.measure(passed);
    const refreshes = follow ? refreshesPerField(this.screenRate, fieldRate) : 0;
    if (refreshes !== this.refreshes) {
      this.refreshes = refreshes;
      if (refreshes) this.position = Math.round(this.position);
    }
    // Refreshes that were left out count as well, so that the fields keep their time.
    const count = passed > 0 && this.refreshMs ? Math.max(1, Math.round(passed / this.refreshMs)) : 0;
    if (refreshes) this.position += (count / refreshes) * (slip ? 1 - 1 / (SLIP_SECONDS * this.screenRate) : 1);
    // The beam has to move evenly, so it does not follow small errors of the time.
    else this.position += ((slip && count ? count * this.refreshMs : passed) * fieldRate) / 1000;
    return Math.floor(this.position + 1e-6);
  }

  private measure(passed: number): void {
    if (passed > 200) return; // the page was hidden or stuck
    this.intervals.push(passed);
    if (this.intervals.length > INTERVALS) this.intervals.shift();
    if (this.intervals.length < 20) return;
    if (this.refreshMs && this.intervals.length % 30 !== 0) return;
    // Left out refreshes only make intervals longer, so the short ones tell the rate.
    const low = [...this.intervals].sort((a, b) => a - b)[Math.floor(this.intervals.length / 4)]!;
    const usual = this.intervals.filter((t) => Math.abs(t - low) < low * 0.3);
    this.refreshMs = usual.reduce((sum, t) => sum + t, 0) / usual.length;
  }
}

/** How many refreshes one field gets, or 0 if no whole number comes close to the rate of the standard. */
export function refreshesPerField(screenRate: number, fieldRate: number): number {
  const n = Math.max(1, Math.round(screenRate / fieldRate));
  return Math.abs(screenRate / n / fieldRate - 1) <= MAX_STRETCH ? n : 0;
}
