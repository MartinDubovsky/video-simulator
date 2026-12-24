@group(0) @binding(2) var<storage, read> received: array<f32>;
@group(0) @binding(3) var<storage, read> t: Timing;
@group(0) @binding(4) var<storage, read_write> componentsOut: array<vec4f>;
@group(0) @binding(5) var<storage, read> componentsIn: array<vec4f>;

@compute @workgroup_size(256)
fn decode(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  var chroma = 0.0;
  var ab = vec2f(0);
  for (var k = 0u; k < TAPS; k++) {
    let at = i32(n + k) - MID;
    let m = wrapped(at);
    var c = received[m];
    if (p.comb == 1u) {
      c = (2.0 * c - received[wrapped(at - p.combDelay)] - received[wrapped(at + p.combDelay)]) / 4.0;
    }
    let q = quarter(m);
    chroma += coeffs[TRAP + k] * c;
    ab += coeffs[DEMODULATOR + k] * 2.0 * c * vec2f(SIN4[q], COS4[q]);
  }
  let shift = i32(floor(t.lines[lineAt(n).line].offset + 0.5));
  let line = lineAt(wrapped(i32(n) - shift)).line;
  let info = t.lines[line];
  let y = (received[n] - chroma - info.black) * t.gain;
  let hc = cos(p.hue);
  let hs = sin(p.hue);
  let r = vec2f(info.refCos * hc - info.refSin * hs, info.refSin * hc + info.refCos * hs);
  let uv = vec2f(dot(ab, r), (ab.y * r.x - ab.x * r.y) * info.vSign) * t.gain * t.color;
  componentsOut[n] = vec4f(y, uv, 0);
}

// PAL delay line and removal of the black-level setup.
@compute @workgroup_size(256)
fn finish(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= p.total) { return; }
  let now = componentsIn[n];
  var uv = now.yz;
  if (p.pal == 1u && p.delayLine == 1u) {
    uv = (uv + componentsIn[wrapped(i32(n) - i32(p.total / p.lines))].yz) / 2.0;
  }
  componentsOut[n] = vec4f(now.x - p.setup, uv, 0) / (1.0 - p.setup);
}
