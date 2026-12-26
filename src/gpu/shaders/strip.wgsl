// Draws a kept picture in full size. The caller limits the rows.

@group(0) @binding(0) var kept: texture_2d<f32>;
@group(0) @binding(1) var keptSampler: sampler;

struct VertexOut { @builtin(position) position: vec4f, @location(0) uv: vec2f }

@vertex
fn corner(@builtin(vertex_index) i: u32) -> VertexOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return VertexOut(vec4f(xy.x * 2 - 1, 1 - xy.y * 2, 0, 1), xy);
}

@fragment
fn enlarge(in: VertexOut) -> @location(0) vec4f {
  return textureSample(kept, keptSampler, in.uv);
}
