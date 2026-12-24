@group(0) @binding(2) var firstPicture: texture_2d<f32>;
@group(0) @binding(3) var secondPicture: texture_2d<f32>;
@group(0) @binding(4) var pictureSampler: sampler;
@group(0) @binding(5) var<storage, read_write> baseOut: array<vec4f>;
@group(0) @binding(6) var<storage, read> baseIn: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> signalOut: array<f32>;

const COS33 = 0.838670568;
const SIN33 = 0.544639035;

const KIND_LINE = 0u;
const KIND_BROAD = 1u;
const KIND_EQUALIZING = 2u;

fn pulseKind(half: u32) -> u32 {
  let total = LINES * 2u;
  for (var field = 0u; field < 2u; field++) {
    let offset = (half + total - select(p.broadA, p.broadB, field == 1u)) % total;
    if (offset < p.verticalPulses) { return KIND_BROAD; }
    if (offset < 2u * p.verticalPulses || offset >= total - p.verticalPulses) { return KIND_EQUALIZING; }
  }
  return KIND_LINE;
}

fn pulse(pos: f32, start: f32, width: f32) -> f32 {
  return smoothstep(0.0, RISE, pos - start) * (1.0 - smoothstep(0.0, RISE, pos - start - width));
}

// Luma and two colour components at composite rate, before band limiting. w = inside the picture.
@compute @workgroup_size(256)
fn samplePictures(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= TOTAL) { return; }
  let at = lineAt(n);
  let row = pictureRow(at.line);
  let x = (at.pos - p.activeStart) / p.activeSamples;
  if (row < 0 || x < 0 || x >= 1 || pulseKind(n * 2u * LINES / TOTAL) != KIND_LINE) {
    baseOut[n] = vec4f(0);
    return;
  }
  let uv = vec2f(x, (f32(row) + 0.5) / f32(p.rows));
  var c: vec3f;
  if (at.line < p.firstLineB) {
    c = textureSampleLevel(firstPicture, pictureSampler, uv, 0).rgb;
  } else {
    c = textureSampleLevel(secondPicture, pictureSampler, uv, 0).rgb;
  }
  let y = dot(c, vec3f(0.299, 0.587, 0.114));
  let u = 0.492 * (c.b - y) * p.saturation;
  let v = 0.877 * (c.r - y) * p.saturation;
  if (PAL) {
    baseOut[n] = vec4f(y, u, v, 1);
  } else {
    baseOut[n] = vec4f(y, v * COS33 - u * SIN33, v * SIN33 + u * COS33, 1);
  }
}

var<workgroup> chromaWindow: array<vec2f, WINDOW>;

@compute @workgroup_size(256)
fn encode(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WINDOW; i += GROUP) { chromaWindow[i] = baseIn[windowSample(group.x, i, MID)].yz; }
  workgroupBarrier();
  let n = group.x * GROUP + own;
  let c = own + u32(MID);
  if (n >= TOTAL) { return; }
  let at = lineAt(n);
  let q = quarter(n);
  let sign = vSwitch(at.line);
  var level = 0.0;
  let base = baseIn[n];
  if (base.w > 0) {
    let a = CHROMA_A + u32(MID);
    let b = CHROMA_B + u32(MID);
    var ab = vec2f(coeffs[a], coeffs[b]) * chromaWindow[c];
    for (var k = 1u; k <= u32(MID); k++) {
      ab += vec2f(coeffs[a + k], coeffs[b + k]) * (chromaWindow[c + k] + chromaWindow[c - k]);
    }
    var uv = ab;
    if (!PAL) { uv = vec2f(ab.y * COS33 - ab.x * SIN33, ab.y * SIN33 + ab.x * COS33); }
    level = p.setup + (1.0 - p.setup) * (base.x + uv.x * SIN4[q] + sign * uv.y * COS4[q]);
  }
  let halfLines = 2u * LINES;
  let half = n * halfLines / TOTAL;
  let halfPos = f32(n * halfLines - half * TOTAL) / f32(halfLines);
  let kind = pulseKind(half);
  var width = 0.0;
  if (kind == KIND_BROAD) { width = p.broadSamples; }
  else if (kind == KIND_EQUALIZING) { width = p.equalizingSamples; }
  else if (half % 2u == 0u) { width = p.syncSamples; }
  if (width > 0) { level += p.syncLevel * pulse(halfPos, 0, width); }
  if (kind == KIND_LINE && pulseKind(at.line * 2u) == KIND_LINE) {
    var wave = -SIN4[q];
    if (PAL) { wave = 0.70710678 * (sign * COS4[q] - SIN4[q]); }
    level += p.burstAmplitude * wave * pulse(at.pos, p.burstStart, p.burstSamples);
  }
  signalOut[n] = level;
}
