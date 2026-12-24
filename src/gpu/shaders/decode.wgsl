@group(0) @binding(2) var<storage, read> received: array<f32>;
@group(0) @binding(3) var<storage, read> t: Timing;
@group(0) @binding(4) var<storage, read_write> componentsOut: array<vec4f>;
@group(0) @binding(5) var<storage, read> componentsIn: array<vec4f>;

// x = chroma candidate, yz = the same multiplied by the subcarrier in both phases
var<workgroup> chromaWindow: array<vec3f, WINDOW>;

fn chromaAt(m: u32) -> vec3f {
  var c = received[m];
  if (p.comb == 1u) {
    let at = i32(m);
    c = (2.0 * c - received[wrapped(at - p.combDelay)] - received[wrapped(at + p.combDelay)]) / 4.0;
  }
  let q = quarter(m);
  return c * vec3f(1.0, 2.0 * SIN4[q], 2.0 * COS4[q]);
}

@compute @workgroup_size(256)
fn decode(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WINDOW; i += GROUP) { chromaWindow[i] = chromaAt(windowSample(group.x, i, MID)); }
  workgroupBarrier();
  let n = group.x * GROUP + own;
  let c = own + u32(MID);
  if (n >= TOTAL) { return; }
  let trap = TRAP + u32(MID);
  let low = DEMODULATOR + u32(MID);
  var sum = vec2f(coeffs[trap], coeffs[low]).xyy * chromaWindow[c];
  for (var k = 1u; k <= u32(MID); k++) {
    sum += vec2f(coeffs[trap + k], coeffs[low + k]).xyy * (chromaWindow[c + k] + chromaWindow[c - k]);
  }
  let chroma = sum.x;
  let ab = sum.yz;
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
  if (n >= TOTAL) { return; }
  let now = componentsIn[n];
  var uv = now.yz;
  if (PAL && p.delayLine == 1u) {
    uv = (uv + componentsIn[wrapped(i32(n) - i32(TOTAL / LINES))].yz) / 2.0;
  }
  componentsOut[n] = vec4f(now.x - p.setup, uv, 0) / (1.0 - p.setup);
}
