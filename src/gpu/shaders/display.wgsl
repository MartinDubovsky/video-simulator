struct View {
  // 0 = both fields woven, 1 = first field only, 2 = second field only, 3 = original picture
  mode: u32,
}

@group(0) @binding(2) var<storage, read> t: Timing;
@group(0) @binding(3) var<storage, read> components: array<vec4f>;
@group(0) @binding(4) var original: texture_2d<f32>;
@group(0) @binding(5) var originalSampler: sampler;
@group(0) @binding(6) var<uniform> view: View;

struct VertexOut { @builtin(position) position: vec4f, @location(0) uv: vec2f }

@vertex
fn fullscreen(@builtin(vertex_index) i: u32) -> VertexOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return VertexOut(vec4f(xy.x * 2 - 1, 1 - xy.y * 2, 0, 1), xy);
}

// Decoded components at relative x on a picture row.
fn raster(x: f32, row: u32) -> vec3f {
  let first = select(p.firstLineB, p.firstLineA, row % 2u == p.firstRow);
  let line = (first + row / 2u + u32(floor(t.vertical))) % p.lines;
  let scaled = line * p.total;
  let at = f32(scaled % p.lines) / f32(p.lines) + t.lines[line].offset + p.activeStart + x * p.activeSamples;
  let n = i32(scaled / p.lines) + i32(floor(at));
  return mix(components[wrapped(n)].xyz, components[wrapped(n + 1)].xyz, fract(at));
}

@fragment
fn display(in: VertexOut) -> @location(0) vec4f {
  if (view.mode == 3u) { return vec4f(textureSampleLevel(original, originalSampler, in.uv, 0).rgb, 1); }
  let y = in.uv.y * f32(p.rows);
  var c: vec3f;
  if (view.mode == 0u) {
    c = raster(in.uv.x, min(u32(y), p.rows - 1u));
  } else {
    // One field: blend its two nearest lines, half a frame line apart from the other field.
    let parity = select(1u - p.firstRow, p.firstRow, view.mode == 1u);
    let k = clamp((y - 0.5 - f32(parity)) / 2.0, 0.0, f32(p.rows / 2u - 1u));
    let k0 = u32(floor(k));
    let k1 = min(k0 + 1u, p.rows / 2u - 1u);
    c = mix(raster(in.uv.x, k0 * 2u + parity), raster(in.uv.x, k1 * 2u + parity), fract(k));
  }
  let b = c.x + c.y / 0.492;
  let r = c.x + c.z / 0.877;
  let g = (c.x - 0.299 * r - 0.114 * b) / 0.587;
  return vec4f(r, g, b, 1);
}
