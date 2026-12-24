@group(0) @binding(2) var<storage, read> received: array<f32>;
@group(0) @binding(3) var<storage, read> t: Timing;
// x = luma, y = both colour difference signals packed as 16-bit floats
@group(0) @binding(4) var<storage, read_write> separatedOut: array<vec2u>;
@group(0) @binding(5) var<storage, read> separated: array<vec2u>;
@group(0) @binding(6) var<storage, read_write> componentsOut: array<vec4f>;

var<workgroup> chromaWindow: array<f32, WINDOW>;

// The comb keeps what is inverted one comb delay away on both sides: the chroma.
fn chromaAt(m: u32) -> f32 {
  let c = received[m];
  if (p.comb == 0u) { return c; }
  return (2.0 * c - received[wrapped(i32(m) - p.combDelay)] - received[wrapped(i32(m) + p.combDelay)]) / 4.0;
}

// At four samples per cycle the subcarrier is 1, 0, -1, 0. The trap therefore only has even coefficients,
// and of the demodulator even neighbours meet one phase of the subcarrier, odd ones the other.
@compute @workgroup_size(256)
fn decode(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WINDOW; i += GROUP) { chromaWindow[i] = chromaAt(windowSample(group.x, i, MID)); }
  workgroupBarrier();
  let n = group.x * GROUP + own;
  let c = own + u32(MID);
  if (n >= TOTAL) { return; }
  let trap = TRAP + u32(MID);
  let demodulator = DEMODULATOR + u32(MID);
  var chroma = coeffs[trap] * chromaWindow[c];
  var even = coeffs[demodulator] * chromaWindow[c];
  var odd = 0.0;
  var sign = 1.0;
  for (var k = 1u; k <= u32(MID); k += 2u) {
    odd += sign * coeffs[demodulator + k] * (chromaWindow[c + k] - chromaWindow[c - k]);
    sign = -sign;
    if (k < u32(MID)) {
      let pair = chromaWindow[c + k + 1u] + chromaWindow[c - k - 1u];
      even += sign * coeffs[demodulator + k + 1u] * pair;
      chroma += coeffs[trap + k + 1u] * pair;
    }
  }
  let q = quarter(n);
  let ab = 2.0 * vec2f(even * SIN4[q] + odd * COS4[q], even * COS4[q] - odd * SIN4[q]);

  let shift = i32(floor(t.lines[lineAt(n).line].offset + 0.5));
  let line = lineAt(wrapped(i32(n) - shift)).line;
  let info = t.lines[line];
  let y = (received[n] - chroma - info.black) * t.gain;
  let r = vec2f(info.refCos * p.hueCos - info.refSin * p.hueSin, info.refSin * p.hueCos + info.refCos * p.hueSin);
  let uv = vec2f(dot(ab, r), (ab.y * r.x - ab.x * r.y) * info.vSign) * t.gain * t.color;
  separatedOut[n] = vec2u(bitcast<u32>(y), pack2x16float(uv));
}

// Only for the probe: the display does the same for the samples it needs.
@compute @workgroup_size(256)
fn storeComponents(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < TOTAL) { componentsOut[id.x] = vec4f(finished(id.x), 0); }
}
