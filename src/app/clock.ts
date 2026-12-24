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
