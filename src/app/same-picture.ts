/** Columns and rows in which two pictures are compared. */
const COLUMNS = 12;
const ROWS = 9;

/** Average colours of a picture in a coarse grid, 0..1: all red cells, then green, then blue. */
export function coarse(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Float32Array {
  const cells = COLUMNS * ROWS;
  const sums = new Float32Array(cells * 3);
  const counts = new Float32Array(cells);
  for (let y = 0; y < height; y += 2) {
    const row = Math.floor((y * ROWS) / height) * COLUMNS;
    for (let x = 0; x < width; x += 2) {
      const cell = row + Math.floor((x * COLUMNS) / width);
      const i = (y * width + x) * 4;
      counts[cell]! += 255;
      for (let c = 0; c < 3; c++) sums[c * cells + cell]! += rgba[i + c]!;
    }
  }
  return sums.map((v, i) => v / counts[i % cells]!);
}

/**
 * Whether two coarse pictures show the same thing. Slightly different colours are fine, a black, turned
 * or shifted picture is not. Undefined if the expected picture is too plain to tell.
 */
export function samePicture(expected: Float32Array, taken: Float32Array): boolean | undefined {
  const n = expected.length;
  const mean = (a: Float32Array) => a.reduce((sum, v) => sum + v, 0) / n;
  const [me, mt] = [mean(expected), mean(taken)];
  let [ee, tt, et, distance] = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const [e, t] = [expected[i]! - me, taken[i]! - mt];
    ee += e * e;
    tt += t * t;
    et += e * t;
    distance += Math.abs(expected[i]! - taken[i]!) / n;
  }
  if (distance > 0.15) return false;
  if (Math.sqrt(ee / n) < 0.05) return undefined;
  return et > 0.8 * Math.sqrt(ee * tt);
}
