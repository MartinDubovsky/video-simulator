/** Faults and features of the picture tube. Lengths are parts of half the picture unless noted. */
export interface TubeSettings {
  /** 1 = peaks of light are cut to keep the picture bright, 0 = everything gets darker instead. */
  brightness: number;
  mask: 'none' | 'stripes' | 'slots' | 'dots';
  /** 0..1 */
  maskStrength: number;
  /** Groups of three colours across the picture. */
  triads: number;
  /** Share of the light that is scattered in the glass. */
  glow: number;
  curve: number;
  /** Radius of the corners in parts of half the height. */
  corner: number;
  /** Dark border around the glass, in parts of half its height. */
  border: number;
  /** Light of the picture that falls on the border, 0..1. */
  spill: number;
  width: number;
  height: number;
  /** Positive: the sides bend inwards (pincushion). Negative: outwards (barrel). */
  sides: number;
  ends: number;
  trapezoid: number;
  parallelogram: number;
  bow: number;
  /** Degrees */
  tilt: number;
  linearityX: number;
  linearityY: number;
  /** Red against blue, in parts of the picture. */
  apartX: number;
  apartY: number;
  apartEdge: number;
  /** Growth of the picture from black to white. */
  breathing: number;
}

export const PERFECT_TUBE: TubeSettings = {
  brightness: 1, mask: 'none', maskStrength: 0, triads: 560, glow: 0, curve: 0, corner: 0, border: 0, spill: 0, width: 0, height: 0,
  sides: 0, ends: 0, trapezoid: 0, parallelogram: 0, bow: 0, tilt: 0, linearityX: 0, linearityY: 0,
  apartX: 0, apartY: 0, apartEdge: 0, breathing: 0,
};

const BENDING = [
  'width', 'height', 'sides', 'ends', 'trapezoid', 'parallelogram', 'bow', 'tilt', 'linearityX', 'linearityY',
  'apartX', 'apartY', 'apartEdge', 'breathing',
] as const;

/** Whether the beam lands anywhere else than it should. */
export const isBent = (t: TubeSettings): boolean => BENDING.some((key) => t[key] !== 0);

/** Whether the picture has to be drawn as on a tube, with the real pixels of the screen. */
export const needsTube = (t: TubeSettings, scan: 'off' | 'steady' | 'interlaced'): boolean =>
  scan !== 'off' || t.mask !== 'none' || t.glow > 0 || t.curve > 0 || t.corner > 0 || t.border > 0 || isBent(t);

/** Size of the glass in a picture of this size. The border takes the rest. */
export const glassSize = (t: TubeSettings, { width, height }: { width: number; height: number }) =>
  ({ width: width / (1 + t.border), height: height / (1 + t.border) });

/** Fills the `Tube` struct of tube.wgsl. `kept` is the part of the raster in the kept picture. */
export function packTube(
  t: TubeSettings, on: boolean, kept: readonly [x0: number, x1: number, row0: number, rows: number],
  screen: { width: number; height: number },
): ArrayBuffer {
  const data = new ArrayBuffer(128);
  const glass = glassSize(t, screen);
  new Float32Array(data, 0, 26).set([
    ...kept, glass.width, glass.height, t.width, t.height, t.linearityX, t.linearityY, t.apartX, t.apartY,
    t.apartEdge, t.sides, t.ends, t.trapezoid, t.parallelogram, t.bow, (t.tilt * Math.PI) / 180, t.breathing,
    t.curve, t.corner, t.glow, t.brightness, t.maskStrength, t.triads,
  ]);
  const split = t.apartX !== 0 || t.apartY !== 0 || t.apartEdge !== 0;
  new Uint32Array(data, 104, 3).set([['none', 'stripes', 'slots', 'dots'].indexOf(t.mask), +on, +split]);
  new Float32Array(data, 116, 2).set([t.border, t.spill]);
  return data;
}
