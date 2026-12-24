// Prepended to every shader, after the generated `Params` struct and filter constants.
// The CPU reference in src/signal explains the algorithms; both must stay in step.

struct LineInfo {
  offset: f32,
  black: f32,
  refCos: f32,
  refSin: f32,
  vSign: f32,
  candidate: f32,
  depth: f32,
  porch: f32,
  tip: f32,
  burstU: f32,
  burstV: f32,
  halfA: f32,
  halfB: f32,
}

struct Timing {
  // The first two survive from frame to frame.
  phase: f32,
  vertical: f32,
  gain: f32,
  color: f32,
  verticalLock: f32,
  enough: f32,
  lines: array<LineInfo, 625>,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> coeffs: array<f32>;
// Complex filters for tape and channel.
@group(0) @binding(15) var<storage, read> wide: array<vec2f>;

const RISE = 4.0;
const SIN4 = vec4f(0, 1, 0, -1);
const COS4 = vec4f(1, 0, -1, 0);

struct LinePos { line: u32, pos: f32 }

fn lineAt(n: u32) -> LinePos {
  let line = n * p.lines / p.total;
  return LinePos(line, f32(n * p.lines - line * p.total) / f32(p.lines));
}

fn wrapped(n: i32) -> u32 {
  let total = i32(p.total);
  return u32(((n % total) + total) % total);
}

fn quarter(n: u32) -> u32 {
  return (n + (p.frame % 4u) * p.total) % 4u;
}

fn pictureRow(line: u32) -> i32 {
  let perField = p.rows / 2u;
  if (line >= p.firstLineA && line < p.firstLineA + perField) {
    return i32((line - p.firstLineA) * 2u + p.firstRow);
  }
  if (line >= p.firstLineB && line < p.firstLineB + perField) {
    return i32((line - p.firstLineB) * 2u + 1u - p.firstRow);
  }
  return -1;
}

fn vSwitch(line: u32) -> f32 {
  return select(1.0, -1.0, p.pal == 1u && (line + p.frame % 2u) % 2u == 1u);
}

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

fn gaussian(seed: u32, n: u32) -> f32 {
  let a = pcg(n ^ pcg(p.frame ^ pcg(seed)));
  let b = pcg(a);
  let u1 = f32((a >> 8u) + 1u) / 16777217.0;
  let u2 = f32(b >> 8u) / 16777216.0;
  return sqrt(-2.0 * log(u1)) * cos(6.283185307 * u2);
}
