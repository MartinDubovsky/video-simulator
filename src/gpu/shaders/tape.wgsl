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

fn lineStart(line: u32) -> u32 { return (line * TOTAL + LINES - 1u) / LINES; }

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

var<workgroup> signalWindow: array<f32, WIDE_WINDOW>;
var<workgroup> pairWindow: array<vec4f, WIDE_WINDOW>;

// Real symmetric filter around place `c` of the window.
fn filtered(filterStart: u32, c: u32) -> f32 {
  let h = filterStart + u32(WIDE_MID);
  var sum = wide[h].x * signalWindow[c];
  for (var k = 1u; k <= u32(WIDE_MID); k++) { sum += wide[h + k].x * (signalWindow[c + k] + signalWindow[c - k]); }
  return sum;
}

// Luma with pre-emphasis becomes a phase step of the FM carrier, as a 32-bit fraction of a turn.
@compute @workgroup_size(256)
fn record(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WIDE_WINDOW; i += GROUP) { signalWindow[i] = signalIn[windowSample(group.x, i, WIDE_MID)]; }
  workgroupBarrier();
  let n = group.x * GROUP + own;
  let c = own + u32(WIDE_MID);
  if (n >= TOTAL) { return; }
  let y = filtered(TAPE_RECORD, c);
  // 0 = sync tip, 1 = white. Recorders clip the overshoots of the pre-emphasis.
  let x = clamp((y - p.syncLevel) / (1.0 - p.syncLevel), -0.45, 1.7);
  phase[n] = u32((p.tapeSync + x * p.tapeSwing) * 4294967296.0);
}

@compute @workgroup_size(16)
fn integrate(@builtin(global_invocation_id) id: vec3u) {
  let line = id.x;
  if (line >= LINES) { return; }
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
  for (var l = 0u; l < LINES; l++) {
    let own = lineSum[l];
    lineSum[l] = sum;
    sum += own;
  }
}

// xy = FM carrier from the heads, zw = colour at baseband. Both with noise and level losses.
@compute @workgroup_size(256)
fn readHeads(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= TOTAL) { return; }
  let angle = TURN * f32((phase[n] + lineSum[lineAt(n).line]) >> 8u) / 16777216.0;
  let a = level(n);
  let q = quarter(n);
  let seed = p.tapeSeed + 7919u * p.generation;
  let fm = a * vec2f(cos(angle), sin(angle)) + p.tapeLumaNoise * gaussian2(seed, n);
  let color = 2.0 * a * signalIn[n] * vec2f(SIN4[q], COS4[q]) + p.tapeChromaNoise * gaussian2(seed ^ 0x2545f491u, n);
  pairsOut[n] = vec4f(fm, color);
}

@compute @workgroup_size(256)
fn filterHeads(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WIDE_WINDOW; i += GROUP) { pairWindow[i] = pairsIn[windowSample(group.x, i, WIDE_MID)]; }
  workgroupBarrier();
  let n = group.x * GROUP + own;
  let c = own + u32(WIDE_MID);
  if (n >= TOTAL) { return; }
  let heads = TAPE_HEADS + u32(WIDE_MID);
  let chroma = TAPE_CHROMA + u32(WIDE_MID);
  let middle = pairWindow[c];
  var fm = wide[heads].x * middle.xy;
  var color = wide[chroma].x * middle.zw;
  for (var k = 1u; k <= u32(WIDE_MID); k++) {
    let after = pairWindow[c + k];
    let before = pairWindow[c - k];
    // The real part of the filter is even, the imaginary part odd.
    let h = wide[heads + k];
    let odd = after.xy - before.xy;
    fm += h.x * (after.xy + before.xy) + h.y * vec2f(-odd.y, odd.x);
    color += wide[chroma + k].x * (after.zw + before.zw);
  }
  pairsOut[n] = vec4f(fm, color);
}

// Limiter and frequency demodulator: only the angle between neighbouring samples matters.
fn demodulate(n: u32) -> f32 {
  let a = pairsIn[n].xy;
  let b = pairsIn[wrapped(i32(n) - 1)].xy;
  let turns = atan2(a.y * b.x - a.x * b.y, a.x * b.x + a.y * b.y) / TURN;
  let x = (fract(turns) - p.tapeSync) / p.tapeSwing;
  return clamp(p.syncLevel + x * (1.0 - p.syncLevel), -3.0, 4.0);
}

@compute @workgroup_size(256)
fn deemphasize(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WIDE_WINDOW; i += GROUP) { signalWindow[i] = demodulate(windowSample(group.x, i, WIDE_MID)); }
  workgroupBarrier();
  let n = group.x * GROUP + own;
  let c = own + u32(WIDE_MID);
  if (n < TOTAL) { signalOut[n] = filtered(TAPE_PLAY, c); }
}

fn cubic(a: f32, b: f32, c: f32, d: f32, t: f32) -> f32 {
  return b + 0.5 * t * (c - a + t * (2.0 * a - 5.0 * b + 4.0 * c - d + t * (3.0 * (b - c) + d - a)));
}

// Reads luma and colour at the moment the tape really passes, fills dropouts, and builds composite again.
@compute @workgroup_size(256)
fn assemble(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= TOTAL) { return; }
  let at = lineAt(n);
  let part = at.pos * f32(LINES) / f32(TOTAL);
  let m = mix(motion[at.line], motion[at.line + 1u], part);
  // Half a sample, because the demodulator measures between two samples.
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
