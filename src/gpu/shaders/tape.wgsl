// VHS: luma is recorded as FM, colour on a low carrier next to it ("colour under").
// The colour path is linear, so it is simulated at its own baseband.

@group(0) @binding(2) var<storage, read> signalIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> signalOut: array<f32>;
@group(0) @binding(4) var<storage, read_write> phase: array<u32>;
@group(0) @binding(5) var<storage, read_write> lineSum: array<u32>;
@group(0) @binding(6) var<storage, read> envelope: array<f32>;
@group(0) @binding(7) var<storage, read> motion: array<vec2f>;
@group(0) @binding(8) var<storage, read> pairsIn: array<vec4f>;
@group(0) @binding(9) var<storage, read_write> pairsOut: array<vec4f>;
@group(0) @binding(10) var<storage, read> demodulated: array<f32>;

const TURN = 6.283185307;
const ENVELOPE_STEP = 16u;

fn lineStart(line: u32) -> u32 { return (line * p.total + p.lines - 1u) / p.lines; }

fn level(n: u32) -> f32 {
  let i = n / ENVELOPE_STEP;
  return mix(envelope[i], envelope[i + 1u], f32(n % ENVELOPE_STEP) / f32(ENVELOPE_STEP));
}

// Two independent normally distributed values.
fn gaussian2(seed: u32, n: u32) -> vec2f {
  let a = pcg(n ^ pcg(p.frame ^ pcg(seed)));
  let b = pcg(a);
  let radius = sqrt(-2.0 * log(f32((a >> 8u) + 1u) / 16777217.0));
  let angle = TURN * f32(b >> 8u) / 16777216.0;
  return radius * vec2f(cos(angle), sin(angle));
}

// Luma with pre-emphasis becomes a phase step of the FM carrier, as a 32-bit fraction of a turn.
@compute @workgroup_size(256)
fn record(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  var y = 0.0;
  for (var k = 0u; k < WIDE_TAPS; k++) { y += wide[TAPE_RECORD + k].x * signalIn[wrapped(i32(n + k) - WIDE_MID)]; }
  // 0 = sync tip, 1 = white. Recorders clip the overshoots of the pre-emphasis.
  let x = clamp((y - p.syncLevel) / (1.0 - p.syncLevel), -0.45, 1.7);
  phase[n] = u32((p.tapeSync + x * p.tapeSwing) * 4294967296.0);
}

@compute @workgroup_size(16)
fn integrate(@builtin(global_invocation_id) id: vec3u) {
  let line = id.x;
  if (line >= p.lines) { return; }
  var sum = 0u;
  let end = lineStart(line + 1u);
  for (var n = lineStart(line); n < end; n++) {
    sum += phase[n];
    phase[n] = sum;
  }
  lineSum[line] = sum;
}

@compute @workgroup_size(1)
fn joinLines() {
  var sum = 0u;
  for (var l = 0u; l < p.lines; l++) {
    let own = lineSum[l];
    lineSum[l] = sum;
    sum += own;
  }
}

// xy = FM carrier from the heads, zw = colour at baseband. Both with noise and level losses.
@compute @workgroup_size(256)
fn readHeads(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  let angle = TURN * f32((phase[n] + lineSum[lineAt(n).line]) >> 8u) / 16777216.0;
  let a = level(n);
  let q = quarter(n);
  let seed = p.tapeSeed + 7919u * p.generation;
  let fm = a * vec2f(cos(angle), sin(angle)) + p.tapeLumaNoise * gaussian2(seed, n);
  let color = 2.0 * a * signalIn[n] * vec2f(SIN4[q], COS4[q]) + p.tapeChromaNoise * gaussian2(seed ^ 0x2545f491u, n);
  pairsOut[n] = vec4f(fm, color);
}

@compute @workgroup_size(256)
fn filterHeads(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  var fm = vec2f(0);
  var color = vec2f(0);
  for (var k = 0u; k < WIDE_TAPS; k++) {
    let s = pairsIn[wrapped(i32(n + k) - WIDE_MID)];
    let h = wide[TAPE_HEADS + k];
    fm += vec2f(h.x * s.x - h.y * s.y, h.x * s.y + h.y * s.x);
    color += wide[TAPE_CHROMA + k].x * s.zw;
  }
  pairsOut[n] = vec4f(fm, color);
}

// Limiter and frequency demodulator: only the angle between neighbouring samples matters.
@compute @workgroup_size(256)
fn demodulate(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  let a = pairsIn[n].xy;
  let b = pairsIn[wrapped(i32(n) - 1)].xy;
  let turns = atan2(a.y * b.x - a.x * b.y, a.x * b.x + a.y * b.y) / TURN;
  let x = (fract(turns) - p.tapeSync) / p.tapeSwing;
  signalOut[n] = clamp(p.syncLevel + x * (1.0 - p.syncLevel), -3.0, 4.0);
}

@compute @workgroup_size(256)
fn deemphasize(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  var y = 0.0;
  // Half a sample: the demodulator measures between two samples.
  for (var k = 0u; k < WIDE_TAPS; k++) { y += wide[TAPE_PLAY + k].x * signalIn[wrapped(i32(n + k) - WIDE_MID)]; }
  signalOut[n] = y;
}

fn cubic(a: f32, b: f32, c: f32, d: f32, t: f32) -> f32 {
  return b + 0.5 * t * (c - a + t * (2.0 * a - 5.0 * b + 4.0 * c - d + t * (3.0 * (b - c) + d - a)));
}

// Reads luma and colour at the moment the tape really passes, fills dropouts, and builds composite again.
@compute @workgroup_size(256)
fn assemble(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  let at = lineAt(n);
  let part = at.pos * f32(p.lines) / f32(p.total);
  let m = mix(motion[at.line], motion[at.line + 1u], part);
  let shift = m.x + 0.5;
  var source = i32(n) + i32(floor(shift));
  let t = fract(shift);
  if (p.dropoutCompensation == 1u) {
    for (var i = 0; i < 4 && level(wrapped(source)) < 0.3; i++) { source -= p.combDelay; }
  }
  let y = cubic(
    demodulated[wrapped(source - 1)], demodulated[wrapped(source)],
    demodulated[wrapped(source + 1)], demodulated[wrapped(source + 2)], t);
  let c = mix(pairsIn[wrapped(source)].zw, pairsIn[wrapped(source + 1)].zw, t);
  let turned = vec2f(c.x * cos(m.y) - c.y * sin(m.y), c.x * sin(m.y) + c.y * cos(m.y));
  let q = quarter(n);
  signalOut[n] = y + turned.x * SIN4[q] + turned.y * COS4[q];
}
