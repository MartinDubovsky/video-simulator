@group(0) @binding(2) var<storage, read> signalIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> signalOut: array<f32>;

const PI = 3.14159265;
const INTERPOLATOR = 4;
const JITTER_SEED = 0x9e3779b9u;

@compute @workgroup_size(256)
fn displace(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  if (p.jitter <= 0) {
    signalOut[n] = signalIn[n];
    return;
  }
  let shift = -p.jitter * gaussian(p.seed ^ JITTER_SEED, lineAt(n).line);
  let base = i32(floor(shift));
  let f = shift - floor(shift);
  var sum = 0.0;
  for (var k = 1 - INTERPOLATOR; k <= INTERPOLATOR; k++) {
    let d = f - f32(k);
    var w = 1.0;
    if (abs(d) >= 1e-6) {
      let c = cos(PI * d / f32(2 * INTERPOLATOR));
      w = sin(PI * d) / (PI * d) * c * c;
    }
    sum += w * signalIn[wrapped(i32(n) + base + k)];
  }
  signalOut[n] = sum;
}

@compute @workgroup_size(256)
fn distort(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  var v = signalIn[n];
  if (p.phaseStatic != 0 || p.phaseDifferential != 0) {
    var chroma = 0.0;
    var shifted = 0.0;
    for (var k = 0u; k < TAPS; k++) {
      let s = signalIn[wrapped(i32(n + k) - MID)];
      chroma += coeffs[BAND + k] * s;
      shifted += coeffs[QUADRATURE + k] * s;
    }
    let luma = clamp(v - chroma, 0.0, 1.2);
    let fixed = select(0.0, p.phaseStatic, lineAt(n).pos >= p.activeStart);
    let angle = fixed + p.phaseDifferential * luma;
    v += chroma * (cos(angle) - 1.0) + shifted * sin(angle);
  }
  if (p.syncClip < 1) { v = max(v, p.syncLevel * p.syncClip); }
  signalOut[n] = v * p.level;
}

fn sine(phase: u32) -> f32 {
  return sin(f32(phase >> 8u) / 16777216.0 * 2.0 * PI);
}

@compute @workgroup_size(256)
fn addInterference(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  var v = signalIn[n];
  if (p.echoGain != 0) { v += p.echoGain * signalIn[wrapped(i32(n) - p.echoDelay)]; }
  if (p.carrierLevel > 0) { v += p.carrierLevel * sine(p.carrierStep * n + p.carrierStart); }
  if (p.humLevel > 0) { v += p.humLevel * sine(p.humStep * n + p.humStart); }
  if (p.noise > 0) { v += p.noise * gaussian(p.seed, n); }
  signalOut[n] = v;
}

@compute @workgroup_size(256)
fn limitBand(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  if (p.limitBandwidth == 0u) {
    signalOut[n] = signalIn[n];
    return;
  }
  var sum = 0.0;
  for (var k = 0u; k < TAPS; k++) { sum += coeffs[CHANNEL + k] * signalIn[wrapped(i32(n + k) - MID)]; }
  signalOut[n] = sum;
}
