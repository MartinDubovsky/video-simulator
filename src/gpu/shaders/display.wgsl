// Layout matches `packView` in chain.ts.
struct View {
  // 0 = both fields woven, 1 = first field, 2 = second field, 3 and 4 = original picture of either field
  mode: u32,
  // 0 = no scanlines, 1 = steady, 2 = interlaced
  scan: u32,
  // 1 = everything outside the picture is visible
  full: u32,
  // 1 = brighten the area outside the picture
  reveal: u32,
  x0: f32,
  x1: f32,
  row0: f32,
  row1: f32,
  strength: f32,
  afterglow: f32,
  // Screen pixels per picture row
  pixelsPerRow: f32,
}

@group(0) @binding(2) var<storage, read> t: Timing;
@group(0) @binding(3) var<storage, read> separated: array<vec2u>;
@group(0) @binding(4) var original: texture_2d<f32>;
@group(0) @binding(5) var originalSampler: sampler;
@group(0) @binding(6) var<uniform> view: View;

struct VertexOut { @builtin(position) position: vec4f, @location(0) uv: vec2f }

@vertex
fn fullscreen(@builtin(vertex_index) i: u32) -> VertexOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return VertexOut(vec4f(xy.x * 2 - 1, 1 - xy.y * 2, 0, 1), xy);
}

// The frame is first drawn once as a plain picture in linear light, one texture row per raster row, with
// some room around it. Everything after that only reads this picture, at any screen size.

// Decoded colour at relative x on a row. Rows below 0 and above the picture lead into the vertical blanking.
fn decoded(x: f32, row: i32) -> vec3f {
  let parity = row & 1;
  let first = select(p.firstLineB, p.firstLineA, u32(parity) == p.firstRow);
  let lines = i32(p.rollLines);
  let line = u32((i32(first) + (row - parity) / 2 + i32(floor(t.vertical)) + 2 * lines) % lines);
  let scaled = line * TOTAL;
  let at = f32(scaled % LINES) / f32(LINES) + t.lines[line].offset + p.activeStart + x * p.activeSamples;
  let n = i32(scaled / LINES) + i32(floor(at));
  let c = mix(finished(wrapped(n)), finished(wrapped(n + 1)), fract(at));
  let b = c.x + c.y / 0.492;
  let r = c.x + c.z / 0.877;
  let g = (c.x - 0.299 * r - 0.114 * b) / 0.587;
  let rgb = vec3f(r, g, b);
  let outside = x < 0 || x >= 1 || row < 0 || row >= i32(p.rows);
  // A set blanks its beam outside the picture. Only the full view shows what is there.
  if (outside && view.full == 0u) { return vec3f(0); }
  if (outside && view.reveal == 1u) { return (rgb - p.syncLevel) * 0.5; }
  return rgb;
}

@fragment
fn rasterize(in: VertexOut) -> @location(0) vec4f {
  let row = i32(tube.kept.z) + i32(floor(in.position.y));
  let rgb = decoded(mix(tube.kept.x, tube.kept.y, in.uv.x), row);
  return vec4f(pow(clamp(rgb, vec3f(0), vec3f(1)), vec3f(2.2)), 1);
}

@group(0) @binding(7) var rasterPicture: texture_2d<f32>;

fn raster(x: f32, row: i32) -> vec3f {
  let v = (f32(row) - tube.kept.z + 0.5) / tube.kept.w;
  return textureSampleLevel(rasterPicture, originalSampler, vec2f((x - tube.kept.x) / (tube.kept.y - tube.kept.x), v), 0).rgb;
}

fn firstParity() -> i32 { return i32(p.firstRow); }

// Too few pixels per line would turn the stripes into moire, so they soften instead.
fn beamBlur() -> f32 { return 0.12 * smoothstep(0.36, 0.6, 0.5 / view.pixelsPerRow); }
fn beamWidth(light: vec3f, blur: f32) -> vec3f {
  let narrow = mix(vec3f(0.15), vec3f(0.24), light);
  return sqrt(pow(mix(vec3f(0.5), narrow, view.strength), vec3f(2)) + blur);
}

// The electron beam: every line of a field is a soft stripe that grows wider with brightness.
// Stripes keep their energy, so the picture does not get darker. Works in linear light.
fn beam(x: f32, y: f32, second: bool) -> vec3f {
  let own = select(firstParity(), 1 - firstParity(), second);
  let steady = view.scan == 1u;
  let grid = select(own, firstParity(), steady);
  let at = (y - 0.5 - f32(grid)) / 2.0;
  let blur = beamBlur();
  var sum = vec3f(0);
  for (var j = -1; j <= 1; j++) {
    let k = i32(round(at)) + j;
    var light: vec3f;
    if (steady && second) {
      // This field lies half a line off the steady stripes; its two neighbours meet in the middle.
      light = (raster(x, 2 * k + grid - 1) + raster(x, 2 * k + grid + 1)) / 2.0;
    } else {
      light = raster(x, 2 * k + own);
    }
    let width = beamWidth(light, blur);
    let d = at - f32(k);
    sum += light * exp(-d * d / (2.0 * width * width)) / (width * 2.5066283);
  }
  return sum;
}

@fragment
fn display(in: VertexOut) -> @location(0) vec4f {
  let x = mix(view.x0, view.x1, in.uv.x);
  let y = mix(view.row0, view.row1, in.uv.y);
  if (view.mode >= 3u) {
    let uv = vec2f(x, y / f32(p.rows));
    let c = textureSampleLevel(original, originalSampler, uv, 0).rgb;
    return vec4f(select(vec3f(0), c, all(uv >= vec2f(0)) && all(uv < vec2f(1))), 1);
  }
  if (tube.on == 1u) { return vec4f(pow(onTube(in.uv), vec3f(1.0 / 2.2)), 1); }
  return vec4f(pow(plain(x, y, view.full == 0u), vec3f(1.0 / 2.2)), 1);
}

// The picture without stripes. `limit` repeats the first and last row outside the picture.
fn plain(x: f32, y: f32, limit: bool) -> vec3f {
  if (view.mode == 0u) {
    // With one pixel per row this picks exactly that row; larger targets blend neighbours.
    var r = y - 0.5;
    if (limit) { r = clamp(r, 0.0, f32(p.rows - 1u)); }
    let row = i32(floor(r + 1e-3));
    return mix(raster(x, row), raster(x, row + 1), max(r - f32(row), 0.0));
  }
  // One field: blend its two nearest lines, half a frame line apart from the other field.
  let parity = select(1 - firstParity(), firstParity(), view.mode == 1u);
  var k = (y - 0.5 - f32(parity)) / 2.0;
  if (limit) { k = clamp(k, 0.0, f32(p.rows / 2u - 1u)); }
  let row = i32(floor(k)) * 2 + parity;
  let last = i32(p.rows) - 2 + parity;
  let next = select(row + 2, min(row + 2, last), limit);
  return mix(raster(x, row), raster(x, next), fract(k));
}
