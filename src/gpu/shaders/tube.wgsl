// The picture tube: where the beam really lands, the coloured phosphor behind its mask, and the glass.

const TAU = 6.28318530718;

struct Tube {
  // Part of the raster in the kept picture: x from, x to, first row, number of rows
  kept: vec4f,
  // Size of the glass in pixels
  screen: vec2f,
  // Deflection errors, in parts of half the picture. Zero is a perfect set.
  size: vec2f,
  linearity: vec2f,
  // Distance from the blue to the red beam in the middle, in picture widths and heights
  apart: vec2f,
  // The same at the edges, growing from the middle outwards
  apartEdge: f32,
  sides: f32,
  ends: f32,
  trapezoid: f32,
  parallelogram: f32,
  bow: f32,
  // Radians
  tilt: f32,
  breathing: f32,
  curve: f32,
  corner: f32,
  glow: f32,
  brightness: f32,
  maskStrength: f32,
  // Groups of three colours across the picture
  triads: f32,
  // 0 = none, 1 = stripes, 2 = slots, 3 = dots
  mask: u32,
  // 0 = the picture is drawn without a tube
  on: u32,
  // 1 = the three beams do not meet
  split: u32,
  // Dark border around the glass, in parts of half its height, and the light that falls on it
  border: f32,
  spill: f32,
}

@group(0) @binding(8) var<uniform> tube: Tube;
// Light scattered in the glass, over the same part of the raster as the kept picture.
@group(0) @binding(9) var glowPicture: texture_2d<f32>;
// Beam current from top to bottom: around each height, and of the whole picture.
@group(0) @binding(10) var loadPicture: texture_2d<f32>;

// ---- Deflection ----

// Place in the picture whose light lands at `at`; both run from -1 to 1. The errors are taken back in
// reverse order. That is exact enough, because each of them is small.
fn deflected(at: vec2f, load: vec2f) -> vec2f {
  // Turned as a whole, by a crooked coil or the magnetic field of the earth. The picture is 4:3.
  let c = cos(tube.tilt);
  let s = sin(tube.tilt);
  var q = vec2f(c * at.x + s * at.y * 0.75, c * at.y - s * at.x / 0.75);
  // A bright picture loads the high voltage. The beam gets slower and is deflected further.
  let swelling = 1 + tube.breathing * (0.65 * load.y + 0.35 * load.x - 0.3);
  q /= (1 + tube.size) * swelling;
  q.x -= tube.bow * (1 - q.y * q.y) + tube.parallelogram * q.y;
  q.x /= 1 + tube.trapezoid * q.y;
  // Pincushion: the corners stay, the middle of the sides is pulled in.
  q /= 1 - vec2f(tube.sides, tube.ends) * (1 - q.yx * q.yx);
  // Uneven speed of the beam: one half is stretched and the other one squeezed.
  q -= tube.linearity * (1 - q * q);
  return q;
}

// ---- Glass ----

fn onGlass(uv: vec2f) -> vec2f {
  let q = uv * 2 - 1;
  return q * (1 + tube.curve * q.yx * q.yx);
}

// Distance to the edge of the glass in half heights, negative on the glass, and the direction outwards.
fn beyondGlass(at: vec2f) -> vec3f {
  let extent = vec2f(tube.screen.x / tube.screen.y, 1);
  let r = max(tube.corner, 0.001);
  let d = abs(at) * extent - (extent - r);
  let reach = max(d, vec2f(0));
  var away = select(vec2f(0, 1), vec2f(1, 0), d.x > d.y);
  if (reach.x + reach.y > 1e-5) { away = normalize(reach); }
  return vec3f(length(reach) + min(max(d.x, d.y), 0) - r, away * sign(at));
}

// ---- Mask ----

// How much of a pattern with this many periods per pixel is left when pixels average it.
fn resolved(frequency: f32) -> f32 {
  let a = 3.14159265 * max(frequency, 1e-4);
  return sin(a) / a * (1 - smoothstep(0.3, 0.45, frequency));
}

// Light of the three phosphors at a pixel, with an average of 1. Waves instead of hard edges, and none
// that the screen cannot show, so that there is no moire.
fn phosphor(pixel: vec2f) -> vec3f {
  let period = tube.screen.x / tube.triads;
  let third = TAU / 3 * vec3f(0, 1, 2);
  if (tube.mask == 3u) {
    // Dots: three waves at 120 degrees make a grid of round spots, one grid for every colour.
    let k = TAU / (period * 0.8660254);
    let a = k * pixel.y;
    let b = k * (0.8660254 * pixel.x - 0.5 * pixel.y);
    let c = -a - b;
    let sum = cos(vec3f(a) - third) + cos(vec3f(b) - third) + cos(vec3f(c) - third);
    return 1 + tube.maskStrength * 0.66 * resolved(1 / (period * 0.8660254)) * sum;
  }
  let phase = TAU * pixel.x / period - third;
  var light = 1 + tube.maskStrength * (1.654 * resolved(1 / period) * cos(phase)
    + 0.827 * resolved(2 / period) * cos(2 * phase));
  if (tube.mask == 2u) {
    // Slots: bridges interrupt the stripes, half a slot lower in every other group.
    var height = period * 1.4;
    if (view.scan > 0u) {
      // Makers matched the slots to the lines, or both together would make broad bands.
      let line = 2 * view.pixelsPerRow;
      height = select(line * 1.5, line * 0.6666667, height < line * 1.08);
    }
    let lower = 0.5 * (floor(pixel.x / period + 1.0 / 6) % 2);
    let bridge = cos(TAU * (pixel.y / height + lower));
    light *= 1 - tube.maskStrength * 0.5 * resolved(1 / height) * resolved(1 / period) * bridge;
  }
  return max(light, vec3f(0));
}

// Brightest spot of the mask compared with its average.
fn maskPeak() -> f32 {
  if (tube.mask == 0u) { return 1; }
  let period = tube.screen.x / tube.triads;
  if (tube.mask == 3u) { return 1 + tube.maskStrength * 1.98 * resolved(1 / (period * 0.8660254)); }
  return 1 + tube.maskStrength * (1.654 * resolved(1 / period) + 0.827 * resolved(2 / period));
}

// ---- Everything together ----

// Linear light of the raster at a place from -1 to 1.
fn struck(at: vec2f) -> vec3f {
  let x = at.x * 0.5 + 0.5;
  let y = (at.y * 0.5 + 0.5) * f32(p.rows);
  // Outside the drawn part there is nothing to see, or it would be smeared from its edge.
  if (x < tube.kept.x || x > tube.kept.y || y < tube.kept.z || y > tube.kept.z + tube.kept.w) { return vec3f(0); }
  if (view.scan == 0u) { return plain(x, y, false); }
  var light = beam(x, y, view.mode == 2u);
  if (view.scan == 2u) {
    light = (light + view.afterglow * beam(x, y, view.mode != 2u)) / (1.0 + view.afterglow);
  }
  return light;
}

// Place in the picture whose light lands at a place on the glass; both run from -1 to 1.
fn pictureAt(place: vec2f) -> vec2f {
  let share = place * 0.5 + 0.5;
  // From the visible window to the picture, whose errors are measured from its own middle.
  let at = vec2f(mix(view.x0, view.x1, share.x), mix(view.row0, view.row1, share.y) / f32(p.rows)) * 2 - 1;
  let load = textureSampleLevel(loadPicture, originalSampler, vec2f(0.5, share.y), 0).rg;
  return deflected(at, load);
}

fn scattered(q: vec2f) -> vec3f {
  let source = vec2f(q.x * 0.5 + 0.5, (q.y * 0.5 + 0.5) * f32(p.rows));
  return textureSampleLevel(glowPicture, originalSampler,
    vec2f((source.x - tube.kept.x) / (tube.kept.y - tube.kept.x), (source.y - tube.kept.z) / tube.kept.w), 0).rgb;
}

// Softness of the edge of the picture and depth of the shade next to it, in half heights.
const EDGE = 0.005;
const SHADE = 0.02;

// What surrounds the picture: first the rim of the glass, which has no phosphor but still guides some light,
// then a dark frame that slopes towards the viewer and mirrors the picture dimly.
fn aroundGlass(place: vec2f, edge: vec3f) -> vec3f {
  if (tube.spill == 0) { return vec3f(0); }
  let extent = vec2f(tube.screen.x / tube.screen.y, 1);
  let away = edge.yz;
  let along = vec2f(-away.y, away.x);
  let distance = max(edge.x, 0);
  // The mirrored place, blurred along the edge more and more with the distance.
  let mirrored = place * extent - away * (2 * distance + 0.03);
  var light = vec3f(0);
  for (var i = -3; i <= 3; i++) {
    let w = 0.25 * (1 - abs(f32(i)) / 4);
    light += w * scattered(pictureAt((mirrored + along * f32(i) * (0.02 + 0.6 * distance)) / extent));
  }
  let rim = 0.3 * tube.border;
  let guided = 0.35 * exp(-distance / 0.018) * (1 - smoothstep(rim * 0.8, rim, distance));
  let far = max(tube.border - rim, 1e-3);
  let slope = 0.22 * smoothstep(rim, rim * 1.25, distance) * pow(clamp(1 - (distance - rim) / far, 0, 1), 1.5);
  return light * tube.spill * (guided + slope);
}

fn onTube(uv: vec2f) -> vec3f {
  let framed = tube.curve > 0 || tube.corner > 0 || tube.border > 0;
  let place = onGlass((uv - 0.5) * (1 + tube.border) + 0.5);
  var visible = 1.0;
  var around = vec3f(0);
  if (framed) {
    let edge = beyondGlass(place);
    let soft = max(EDGE, 1.5 / tube.screen.y);
    visible = 1 - smoothstep(-soft, soft, edge.x);
    if (visible < 1) { around = aroundGlass(place, edge) * (1 - visible); }
    if (visible == 0) { return around; }
    // The glass is thick there and swallows some of the light.
    visible *= 1 - 0.4 * exp(min(edge.x, 0) / SHADE);
  }
  let q = pictureAt(place);

  var light: vec3f;
  if (tube.split == 1u) {
    // Red and blue lie on both sides of green. Towards the corners the paths differ more.
    let away = tube.apart + tube.apartEdge * q * dot(q, q) * 0.5;
    light = vec3f(struck(q + away).r, struck(q).g, struck(q - away).b);
  } else {
    light = struck(q);
  }
  if (tube.mask != 0u) { light *= phosphor((place * 0.5 + 0.5) * tube.screen); }
  if (tube.glow > 0) { light = mix(light, scattered(q), tube.glow); }

  // Lines and mask concentrate the light. A screen cannot show their peaks at full strength, so either
  // everything gets darker or the peaks are cut. `brightness` chooses between the two.
  var peak = maskPeak();
  if (view.scan > 0u) {
    let lines = 1 / (beamWidth(vec3f(1), beamBlur()).x * 2.5066283);
    peak *= max(1, select(lines, lines / (1 + view.afterglow), view.scan == 2u));
  }
  light *= pow(peak, tube.brightness - 1);
  // The rest is cut softly.
  let above = max(light - 0.75, vec3f(0));
  return (min(light, vec3f(0.75)) + 0.25 * (1 - exp(-4 * above))) * visible + around;
}

// ---- Light in the glass and load of the high voltage ----

@group(0) @binding(11) var halfway: texture_2d<f32>;

const REACH = 12;
// Width of the blur in parts of the picture
const BLUR = vec2f(0.022, 0.03);

@fragment
fn spreadAcross(in: VertexOut) -> @location(0) vec4f {
  // Only lines of the field that is shown: the others may not have been computed.
  let own = select(firstParity(), 1 - firstParity(), view.mode == 2u);
  let k = i32(round((tube.kept.z + in.uv.y * tube.kept.w - f32(own)) / 2));
  let width = tube.kept.y - tube.kept.x;
  var sum = vec3f(0);
  var weights = 0.0;
  for (var i = -REACH; i <= REACH; i++) {
    let d = f32(i) / f32(REACH) * 2.5;
    let w = exp(-d * d / 2);
    let x = tube.kept.x + in.uv.x * width + d * BLUR.x;
    sum += w * (raster(x, 2 * (k - 1) + own) + raster(x, 2 * k + own) + raster(x, 2 * (k + 1) + own));
    weights += 3 * w;
  }
  return vec4f(sum / weights, 1);
}

@fragment
fn spreadDown(in: VertexOut) -> @location(0) vec4f {
  var sum = vec3f(0);
  var weights = 0.0;
  for (var i = -REACH; i <= REACH; i++) {
    let d = f32(i) / f32(REACH) * 2.5;
    let w = exp(-d * d / 2);
    let at = in.uv + vec2f(0, d * BLUR.y * f32(p.rows) / tube.kept.w);
    sum += w * textureSampleLevel(halfway, originalSampler, at, 0).rgb;
    weights += w;
  }
  return vec4f(sum / weights, 1);
}

// The beam current is the sum of the three beams.
fn currentAt(x: f32, share: f32) -> f32 {
  let row = mix(view.row0, view.row1, share);
  let at = vec2f((x - tube.kept.x) / (tube.kept.y - tube.kept.x), (row - tube.kept.z) / tube.kept.w);
  return dot(textureSampleLevel(glowPicture, originalSampler, at, 0).rgb, vec3f(1.0 / 3));
}

@fragment
fn measureLoad(in: VertexOut) -> @location(0) vec4f {
  var near = 0.0;
  var all = 0.0;
  for (var i = 0; i < 24; i++) {
    let x = (f32(i) + 0.5) / 24;
    // The supply sags a little later than the light appears, so mostly lines above count.
    near += currentAt(x, in.uv.y) * 0.4 + currentAt(x, max(in.uv.y - 0.04, 0)) * 0.35 + currentAt(x, max(in.uv.y - 0.09, 0)) * 0.25;
    for (var j = 0; j < 12; j++) { all += currentAt(x, (f32(j) + 0.5) / 12); }
  }
  return vec4f(near / 24, all / 288, 0, 1);
}
