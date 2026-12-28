// Shows the part of the finished picture that the electron beam lights up during one refresh of the screen.

struct Beam {
  // Start and end of the refresh, in fields since the start of the current one
  begins: f32,
  ends: f32,
  // How long white shines, in fields
  length: f32,
  // When the beam reaches the upper and the lower edge
  top: f32,
  bottom: f32,
}
@group(0) @binding(0) var<uniform> beam: Beam;
@group(0) @binding(1) var current: texture_2d<f32>;
@group(0) @binding(2) var previous: texture_2d<f32>;

@vertex
fn cover(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32((i << 1u) & 2u) * 2 - 1, 1 - f32(i & 2u) * 2, 0, 1);
}

fn during(start: f32, light: vec3f) -> vec3f {
  return max(vec3f(0), min(vec3f(beam.ends), start + light * beam.length) - max(beam.begins, start));
}

@fragment
fn sweep(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let pixel = vec2i(position.xy);
  let hit = mix(beam.top, beam.bottom, position.y / f32(textureDimensions(current).y));
  let now = pow(textureLoad(current, pixel, 0).rgb, vec3f(2.2));
  let before = pow(textureLoad(previous, pixel, 0).rgb, vec3f(2.2));
  // The last rows can still shine from the field before the previous one, which looked almost the same.
  let light = (during(hit, now) + during(hit - 1, before) + during(hit - 2, before)) / (beam.ends - beam.begins);
  return vec4f(pow(light, vec3f(1 / 2.2)), 1);
}
