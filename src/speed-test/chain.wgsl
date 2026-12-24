// Simplified composite chain for one PAL frame. It has the cost profile of the
// real thing: every sample passes through four FIR filters of `taps` length.

struct Params {
  frameSamples: u32,
  lines: u32,
  taps: u32,
  frame: u32,
  activeStart: f32,
  activeSamples: f32,
  syncSamples: f32,
  burstStart: f32,
  burstSamples: f32,
  syncLevel: f32,
  burstAmplitude: f32,
  noise: f32,
  ghostDelay: u32,
  ghostGain: f32,
  seed: u32,
  firstLineA: u32,
  firstLineB: u32,
  rowsPerField: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
// Four filters back to back: chroma low-pass, channel low-pass, luma notch, demodulator low-pass.
@group(0) @binding(1) var<storage, read> coeffs: array<f32>;
@group(0) @binding(2) var source: texture_2d<f32>;
@group(0) @binding(3) var<storage, read> yuvIn: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> yuvOut: array<vec4f>;
@group(0) @binding(5) var<storage, read> signalIn: array<f32>;
@group(0) @binding(6) var<storage, read_write> signalOut: array<f32>;
@group(0) @binding(7) var linearSampler: sampler;

struct LinePos { line: u32, pos: f32 }

fn lineAt(n: u32) -> LinePos {
  let line = n * p.lines / p.frameSamples;
  let rest = n * p.lines - line * p.frameSamples;
  return LinePos(line, f32(rest) / f32(p.lines));
}

fn pictureRow(line: u32) -> i32 {
  if (line >= p.firstLineA && line < p.firstLineA + p.rowsPerField) {
    return i32(line - p.firstLineA) * 2;
  }
  if (line >= p.firstLineB && line < p.firstLineB + p.rowsPerField) {
    return i32(line - p.firstLineB) * 2 + 1;
  }
  return -1;
}

// (sin, cos) of the subcarrier. At four samples per cycle it only takes the values -1, 0, 1.
fn subcarrier(n: u32) -> vec2f {
  let q = (n + (p.frame % 4u) * (p.frameSamples % 4u)) % 4u;
  if (q == 0u) { return vec2f(0, 1); }
  if (q == 1u) { return vec2f(1, 0); }
  if (q == 2u) { return vec2f(0, -1); }
  return vec2f(-1, 0);
}

// PAL inverts V on every other line, continuously across frames of 625 lines.
fn vSwitch(line: u32) -> f32 {
  return select(-1.0, 1.0, (line + (p.frame % 2u)) % 2u == 0u);
}

fn neighbour(n: u32, k: i32) -> u32 {
  return u32(clamp(i32(n) + k, 0, i32(p.frameSamples) - 1));
}

@compute @workgroup_size(256)
fn sampleSource(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.frameSamples) { return; }
  let at = lineAt(n);
  let row = pictureRow(at.line);
  let x = (at.pos - p.activeStart) / p.activeSamples;
  if (row < 0 || x < 0 || x >= 1) {
    yuvOut[n] = vec4f(0);
    return;
  }
  let uv = vec2f(x, (f32(row) + 0.5) / f32(p.rowsPerField * 2u));
  let c = textureSampleLevel(source, linearSampler, uv, 0).rgb;
  let y = dot(c, vec3f(0.299, 0.587, 0.114));
  yuvOut[n] = vec4f(y, 0.492 * (c.b - y), 0.877 * (c.r - y), 0);
}

@compute @workgroup_size(256)
fn encode(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.frameSamples) { return; }
  let mid = i32(p.taps / 2u);
  var chroma = vec2f(0);
  for (var i = 0u; i < p.taps; i++) {
    chroma += coeffs[i] * yuvIn[neighbour(n, i32(i) - mid)].yz;
  }
  let at = lineAt(n);
  let sc = subcarrier(n);
  let v = vSwitch(at.line);
  var out = yuvIn[n].x + chroma.x * sc.x + v * chroma.y * sc.y;
  if (at.pos < p.syncSamples) {
    out = p.syncLevel;
  } else if (at.pos >= p.burstStart && at.pos < p.burstStart + p.burstSamples) {
    out = p.burstAmplitude * 0.70710678 * (v * sc.y - sc.x);
  }
  signalOut[n] = out;
}

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

fn gaussian(n: u32) -> f32 {
  let a = pcg(n ^ pcg(p.frame ^ pcg(p.seed)));
  let b = pcg(a);
  let u1 = (f32(a >> 8u) + 1.0) / 16777217.0;
  let u2 = f32(b >> 8u) / 16777216.0;
  return sqrt(-2.0 * log(u1)) * cos(6.2831853 * u2);
}

@compute @workgroup_size(256)
fn impair(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.frameSamples) { return; }
  let ghost = signalIn[neighbour(n, -i32(p.ghostDelay))];
  signalOut[n] = signalIn[n] + p.ghostGain * ghost + p.noise * gaussian(n);
}

@compute @workgroup_size(256)
fn bandLimit(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.frameSamples) { return; }
  let mid = i32(p.taps / 2u);
  var sum = 0.0;
  for (var i = 0u; i < p.taps; i++) {
    sum += coeffs[p.taps + i] * signalIn[neighbour(n, i32(i) - mid)];
  }
  signalOut[n] = sum;
}

@compute @workgroup_size(256)
fn decode(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.frameSamples) { return; }
  let mid = i32(p.taps / 2u);
  var luma = 0.0;
  var chroma = vec2f(0);
  for (var i = 0u; i < p.taps; i++) {
    let m = neighbour(n, i32(i) - mid);
    let s = signalIn[m];
    luma += coeffs[2u * p.taps + i] * s;
    chroma += coeffs[3u * p.taps + i] * s * 2.0 * subcarrier(m);
  }
  yuvOut[n] = vec4f(luma, chroma.x, chroma.y * vSwitch(lineAt(n).line), 0);
}

struct VertexOut { @builtin(position) position: vec4f, @location(0) uv: vec2f }

@vertex
fn fullscreen(@builtin(vertex_index) i: u32) -> VertexOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return VertexOut(vec4f(xy.x * 2 - 1, 1 - xy.y * 2, 0, 1), xy);
}

@fragment
fn display(in: VertexOut) -> @location(0) vec4f {
  let row = min(u32(in.uv.y * f32(p.rowsPerField * 2u)), p.rowsPerField * 2u - 1u);
  let line = select(p.firstLineA, p.firstLineB, row % 2u == 1u) + row / 2u;
  let start = f32(line * p.frameSamples % p.lines) / f32(p.lines);
  let x = start + p.activeStart + in.uv.x * p.activeSamples;
  let n = line * p.frameSamples / p.lines + u32(x);
  let now = mix(yuvIn[n], yuvIn[n + 1u], fract(x));
  // PAL delay line: average the chroma with the previous line of the same field.
  let chroma = 0.5 * (now.yz + yuvIn[n - p.frameSamples / p.lines].yz);
  let b = now.x + chroma.x / 0.492;
  let r = now.x + chroma.y / 0.877;
  let g = (now.x - 0.299 * r - 0.114 * b) / 0.587;
  return vec4f(r, g, b, 1);
}
