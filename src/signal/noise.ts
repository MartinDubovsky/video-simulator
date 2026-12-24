/** PCG hash of a 32-bit integer. The GPU uses the same function. */
export function pcg(v: number): number {
  const s = (Math.imul(v, 747796405) + 2891336453) >>> 0;
  const w = Math.imul(((s >>> ((s >>> 28) + 4)) ^ s) >>> 0, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}

/** Normally distributed value that depends only on its arguments. */
export function gaussian(seed: number, frame: number, n: number): number {
  const a = pcg((n ^ pcg((frame ^ pcg(seed)) >>> 0)) >>> 0);
  const b = pcg(a);
  const u1 = ((a >>> 8) + 1) / 16777217;
  const u2 = (b >>> 8) / 16777216;
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}
