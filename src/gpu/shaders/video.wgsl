// Takes a picture straight from a video, scaled and fitted, without a detour through a canvas.

struct Fit {
  // Parts of the video and of the picture as x, y, width, height, from 0 to 1.
  source: vec4f,
  goal: vec4f,
  // Readings per pixel in both directions, so that large videos do not flicker when made smaller.
  taps: vec2f,
  // Rows by which the picture is moved down.
  shift: f32,
  rows: f32,
  // Quarter turns clockwise that make the video upright.
  turns: u32,
}

@group(0) @binding(0) var<uniform> fit: Fit;
@group(0) @binding(1) var video: texture_external;
@group(0) @binding(2) var videoSampler: sampler;

struct VertexOut { @builtin(position) position: vec4f, @location(0) uv: vec2f }

@vertex
fn corner(@builtin(vertex_index) i: u32) -> VertexOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return VertexOut(vec4f(xy.x * 2 - 1, 1 - xy.y * 2, 0, 1), xy);
}

// Place in the stored image for a place in the upright one.
fn stored(at: vec2f) -> vec2f {
  switch fit.turns {
    case 1u: { return vec2f(at.y, 1 - at.x); }
    case 2u: { return 1 - at; }
    case 3u: { return vec2f(1 - at.y, at.x); }
    default: { return at; }
  }
}

@fragment
fn takePicture(in: VertexOut) -> @location(0) vec4f {
  let place = (in.uv - vec2f(0, fit.shift / fit.rows) - fit.goal.xy) / fit.goal.zw;
  let pixel = vec2f(dpdx(place.x), dpdy(place.y));
  var sum = vec3f(0);
  for (var y = 0.0; y < fit.taps.y; y += 1.0) {
    for (var x = 0.0; x < fit.taps.x; x += 1.0) {
      let inside = place + ((vec2f(x, y) + 0.5) / fit.taps - 0.5) * pixel;
      sum += textureSampleBaseClampToEdge(video, videoSampler, stored(fit.source.xy + clamp(inside, vec2f(0), vec2f(1)) * fit.source.zw)).rgb;
    }
  }
  let visible = all(place >= vec2f(0)) && all(place < vec2f(1));
  return vec4f(select(vec3f(0), sum / (fit.taps.x * fit.taps.y), visible), 1);
}
