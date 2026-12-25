// VHS: luma is recorded as FM, colour on a low carrier next to it ("colour under").
// The colour path is linear, so it is simulated at its own baseband.

@group(0) @binding(2) var<storage, read> signalIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> signalOut: array<f32>;
// Phase of the FM carrier inside each block of 256 samples, and at the start of each block.
@group(0) @binding(4) var<storage, read_write> phase: array<u32>;
@group(0) @binding(5) var<storage, read_write> blockPhase: array<u32>;
@group(0) @binding(6) var<storage, read> envelope: array<f32>;
@group(0) @binding(7) var<storage, read> motion: array<vec2f>;
// Complex values, packed as two 16-bit floats. Colour is narrow, so every fourth sample is enough.
@group(0) @binding(8) var<storage, read> carrierIn: array<u32>;
@group(0) @binding(9) var<storage, read_write> carrierOut: array<u32>;
@group(0) @binding(10) var<storage, read> demodulated: array<f32>;
@group(0) @binding(11) var<storage, read_write> colorOut: array<u32>;
@group(0) @binding(12) var<storage, read> colorIn: array<u32>;
@group(0) @binding(13) var display: texture_2d<f32>;
@group(0) @binding(14) var displaySampler: sampler;

const TURN = 6.283185307;
const ENVELOPE_STEP = 16u;
const COLOR_STEP = 4u;
const COLOR_COUNT = (TOTAL + COLOR_STEP - 1u) / COLOR_STEP;
const BLOCKS = (TOTAL + GROUP - 1u) / GROUP;

fn level(n: u32) -> f32 {
  let i = n / ENVELOPE_STEP;
  return mix(envelope[i], envelope[i + 1u], f32(n % ENVELOPE_STEP) / f32(ENVELOPE_STEP));
}

// One value of tape noise for the carrier and one for the colour.
fn tapeNoise(n: u32) -> vec2f {
  return gaussian2(p.tapeSeed + 7919u * p.generation, n) * vec2f(p.tapeLumaNoise, p.tapeChromaNoise);
}

var<workgroup> signalWindow: array<f32, WIDE_WINDOW>;
var<workgroup> scan: array<u32, GROUP>;

// Real symmetric filter around place `c` of the window.
fn filtered(filterStart: u32, c: u32) -> f32 {
  let h = filterStart + u32(WIDE_MID);
  var sum = wide[h].x * signalWindow[c];
  for (var k = 1u; k <= u32(WIDE_MID); k++) { sum += wide[h + k].x * (signalWindow[c + k] + signalWindow[c - k]); }
  return sum;
}

// Luma with pre-emphasis becomes a phase step of the FM carrier, as a 32-bit fraction of a turn.
// The steps are added up inside the block by a parallel prefix sum.
@compute @workgroup_size(256)
fn record(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WIDE_WINDOW; i += GROUP) { signalWindow[i] = signalIn[windowSample(group.x, i, WIDE_MID)]; }
  workgroupBarrier();
  let n = group.x * GROUP + own;
  let y = filtered(TAPE_RECORD, own + u32(WIDE_MID));
  // 0 = sync tip, 1 = white. Recorders clip the overshoots of the pre-emphasis.
  let x = clamp((y - p.syncLevel) / (1.0 - p.syncLevel), -0.45, 1.7);
  scan[own] = select(0u, u32((p.tapeSync + x * p.tapeSwing) * 4294967296.0), n < TOTAL);
  workgroupBarrier();
  for (var d = 0u; d < 8u; d++) {
    if (((own >> d) & 1u) == 1u) { scan[own] += scan[((own >> d) << d) - 1u]; }
    workgroupBarrier();
  }
  if (n < TOTAL) { phase[n] = scan[own]; }
  if (own == GROUP - 1u) { blockPhase[group.x] = scan[own]; }
}

var<workgroup> blocks: array<u32, BLOCKS>;

// The same prefix sum over the blocks gives the phase at the start of each.
@compute @workgroup_size(256)
fn joinBlocks(@builtin(local_invocation_index) own: u32) {
  for (var i = own; i < BLOCKS; i += GROUP) {
    if (i == 0u) { blocks[i] = 0u; } else { blocks[i] = blockPhase[i - 1u]; }
  }
  workgroupBarrier();
  for (var d = 0u; d < 12u; d++) {
    for (var i = own; i < BLOCKS; i += GROUP) {
      if (((i >> d) & 1u) == 1u) { blocks[i] += blocks[((i >> d) << d) - 1u]; }
    }
    workgroupBarrier();
  }
  for (var i = own; i < BLOCKS; i += GROUP) { blockPhase[i] = blocks[i]; }
}

fn carrierAt(n: u32) -> f32 {
  let angle = TURN * f32((phase[n] + blockPhase[n / GROUP]) >> 8u) / 16777216.0;
  return level(n) * cos(angle) + tapeNoise(n).x;
}

// The heads pick up a weak, noisy carrier. The filter keeps its band and only positive frequencies,
// which makes the signal complex, ready for demodulation.
@compute @workgroup_size(256)
fn readCarrier(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WIDE_WINDOW; i += GROUP) { signalWindow[i] = carrierAt(windowSample(group.x, i, WIDE_MID)); }
  workgroupBarrier();
  let n = group.x * GROUP + own;
  let c = own + u32(WIDE_MID);
  if (n >= TOTAL) { return; }
  let heads = TAPE_HEADS + u32(WIDE_MID);
  var fm = vec2f(wide[heads].x * signalWindow[c], 0);
  for (var k = 1u; k <= u32(WIDE_MID); k++) {
    // The real part of the filter is even, the imaginary part odd.
    let after = signalWindow[c + k];
    let before = signalWindow[c - k];
    fm += wide[heads + k] * vec2f(after + before, after - before);
  }
  carrierOut[n] = pack2x16float(fm);
}

fn colorSignalAt(n: u32) -> f32 { return level(n) * signalIn[n] + tapeNoise(n).y; }

// Colour, shifted down to zero frequency. At four samples per cycle the subcarrier is 1, 0, -1, 0, so even
// neighbours only meet one of its phases and odd neighbours the other.
@compute @workgroup_size(64)
fn readColor(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WIDE_WINDOW; i += 64u) { signalWindow[i] = colorSignalAt(windowSample(group.x, i, WIDE_MID)); }
  workgroupBarrier();
  let n = group.x * GROUP + own * COLOR_STEP;
  if (n >= TOTAL) { return; }
  let c = own * COLOR_STEP + u32(WIDE_MID);
  let h = TAPE_CHROMA + u32(WIDE_MID);
  var even = wide[h].x * signalWindow[c];
  var odd = 0.0;
  var sign = 1.0;
  for (var k = 1u; k <= u32(WIDE_MID); k += 2u) {
    odd += sign * wide[h + k].x * (signalWindow[c + k] - signalWindow[c - k]);
    sign = -sign;
    if (k < u32(WIDE_MID)) { even += sign * wide[h + k + 1u].x * (signalWindow[c + k + 1u] + signalWindow[c - k - 1u]); }
  }
  let q = quarter(n);
  colorOut[n / COLOR_STEP] = pack2x16float(2.0 * vec2f(even * SIN4[q] + odd * COS4[q], even * COS4[q] - odd * SIN4[q]));
}

// Limiter and frequency demodulator: only the angle between neighbouring samples matters.
fn demodulate(n: u32) -> f32 {
  let a = unpack2x16float(carrierIn[n]);
  let b = unpack2x16float(carrierIn[wrapped(i32(n) - 1)]);
  let turns = atan2(a.y * b.x - a.x * b.y, a.x * b.x + a.y * b.y) / TURN;
  let x = (fract(turns) - p.tapeSync) / p.tapeSwing;
  return clamp(p.syncLevel + x * (1.0 - p.syncLevel), -3.0, 4.0);
}

@compute @workgroup_size(256)
fn deemphasize(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WIDE_WINDOW; i += GROUP) { signalWindow[i] = demodulate(windowSample(group.x, i, WIDE_MID)); }
  workgroupBarrier();
  let n = group.x * GROUP + own;
  if (n < TOTAL) { signalOut[n] = filtered(TAPE_PLAY, own + u32(WIDE_MID)); }
}

fn curve(t: f32) -> vec4f {
  // Weights of a cubic through four neighbours.
  return 0.5 * vec4f(-t + 2.0 * t * t - t * t * t, 2.0 - 5.0 * t * t + 3.0 * t * t * t, t + 4.0 * t * t - 3.0 * t * t * t, t * t * t - t * t);
}

fn color(i: i32) -> vec2f { return unpack2x16float(colorIn[clamp(i, 0, i32(COLOR_COUNT) - 1)]); }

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
  let y = dot(curve(t), vec4f(
    demodulated[wrapped(source - 1)], demodulated[wrapped(source)],
    demodulated[wrapped(source + 1)], demodulated[wrapped(source + 2)]));
  let place = wrapped(source);
  let i = i32(place / COLOR_STEP);
  let w = curve((f32(place % COLOR_STEP) + t) / f32(COLOR_STEP));
  let c = w.x * color(i - 1) + w.y * color(i) + w.z * color(i + 1) + w.w * color(i + 2);
  let turned = vec2f(c.x * cos(m.y) - c.y * sin(m.y), c.x * sin(m.y) + c.y * cos(m.y));
  let q = quarter(n);
  var out = y + turned.x * SIN4[q] + turned.y * COS4[q];
  if (p.osd == 1u) {
    // The character generator follows the sync of the tape, so it moves along with the picture.
    let shown = lineAt(wrapped(i32(n) + i32(floor(m.x))));
    let row = pictureRow(shown.line);
    let x = (shown.pos + fract(m.x) - p.activeStart) / p.activeSamples;
    if (row >= 0 && x >= 0 && x < 1) {
      let c = textureSampleLevel(display, displaySampler, vec2f(x, (f32(row) + 0.5) / f32(p.rows)), 0);
      let luma = dot(c.rgb, vec3f(0.299, 0.587, 0.114));
      let wave = 0.492 * (c.b - luma) * SIN4[q] + vSwitch(shown.line) * 0.877 * (c.r - luma) * COS4[q];
      out = mix(out, p.setup + (1.0 - p.setup) * (luma + wave), c.a);
    }
  }
  signalOut[n] = out;
}
