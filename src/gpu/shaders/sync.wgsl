@group(0) @binding(2) var<storage, read> received: array<f32>;
@group(0) @binding(3) var<storage, read_write> t: Timing;

const SHOULDER = 20;
const TIP_START = 16;
const TIP_SAMPLES = 48;
const BURST_SAMPLES = 28;

fn at(n: i32) -> f32 { return received[wrapped(n)]; }

fn mean(start: i32, count: i32) -> f32 {
  var sum = 0.0;
  for (var i = 0; i < count; i++) { sum += at(start + i); }
  return sum / f32(count);
}

// Nominal start of a line as a whole sample and a fraction, to keep f32 exact.
struct Grid { whole: i32, part: f32 }

fn gridStart(line: u32) -> Grid {
  let scaled = line * p.total;
  return Grid(i32(scaled / p.lines), f32(scaled % p.lines) / f32(p.lines));
}

fn period() -> f32 { return f32(p.total) / f32(p.lines); }

// Stage 1, per line: the lowest stretch as wide as a sync pulse.
@compute @workgroup_size(32)
fn findPulses(@builtin(global_invocation_id) id: vec3u) {
  let line = id.x;
  if (line >= p.lines) { return; }
  let w = p.syncWindow;
  let grid = gridStart(line);
  let ideal = grid.part + RISE / 2.0 + (p.syncSamples - f32(w) + 1.0) / 2.0;
  let span = i32(floor(period()));
  let start = i32(floor(ideal + t.phase - f32(span) / 2.0));
  let first = grid.whole + start;
  var sum = 0.0;
  for (var i = 0; i < w; i++) { sum += at(first + i); }
  var best = sum;
  var found = 0;
  for (var i = 1; i < span; i++) {
    sum += at(first + i + w - 1) - at(first + i - 1);
    if (sum < best) {
      best = sum;
      found = i;
    }
  }
  let low = mean(first + found, w);
  let left = mean(first + found - SHOULDER, w);
  let right = mean(first + found + SHOULDER, w);
  let slope = ((left + right) / 2.0 - low) / f32(SHOULDER);
  var fine = 0.0;
  if (slope > 1e-6) { fine = clamp((left - right) / 2.0 / slope, -8.0, 8.0); }
  t.lines[line].depth = min(mean(first + found - w, w), mean(first + found + w, w)) - low;
  t.lines[line].candidate = f32(start + found) + fine - ideal;
}

// Stage 2, once: the horizontal flywheel.
@compute @workgroup_size(1)
fn runFlywheel() {
  var sum = 0.0;
  for (var l = 0u; l < p.lines; l++) { sum += t.lines[l].depth; }
  t.enough = 0.6 * sum / f32(p.lines);
  var phase = t.phase;
  for (var l = 0u; l < p.lines; l++) {
    if (t.lines[l].depth > t.enough) {
      let error = t.lines[l].candidate - phase;
      phase += (error - period() * round(error / period())) / p.flywheel;
    }
    t.lines[l].offset = phase;
  }
  t.phase = phase - period() * round(phase / period());
}

// Stage 3, per line: levels, burst and half-line averages.
@compute @workgroup_size(32)
fn measureLines(@builtin(global_invocation_id) id: vec3u) {
  let line = id.x;
  if (line >= p.lines) { return; }
  let grid = gridStart(line);
  let start = grid.whole + i32(floor(grid.part + t.lines[line].offset + 0.5));
  let porch = start + i32(round(p.burstStart));
  t.lines[line].porch = mean(porch, p.clampSamples);
  t.lines[line].tip = mean(start + TIP_START, TIP_SAMPLES);
  var burst = vec2f(0);
  for (var i = 0; i < BURST_SAMPLES; i++) {
    let n = wrapped(porch + 6 + i);
    let q = quarter(n);
    burst += 2.0 / f32(BURST_SAMPLES) * received[n] * vec2f(SIN4[q], COS4[q]);
  }
  t.lines[line].burstU = burst.x;
  t.lines[line].burstV = burst.y;
  let half = period() / 2.0;
  let count = i32(floor(half * 0.6));
  t.lines[line].halfA = mean(start + i32(floor(half * 0.2)), count);
  t.lines[line].halfB = mean(start + i32(floor(half * 1.2)), count);
}

var<private> blank: f32;
var<private> syncDepth: f32;

fn lowness(half: u32) -> f32 {
  let k = half % (p.lines * 2u);
  let v = select(t.lines[k / 2u].halfA, t.lines[k / 2u].halfB, k % 2u == 1u);
  return clamp((blank - v) / syncDepth, 0.0, 1.0);
}

fn reference(line: u32) -> vec2f {
  let u = t.lines[line].burstU;
  let v = t.lines[line].burstV;
  if (p.pal == 0u) { return vec2f(-u, -v); }
  let sign = t.lines[line].vSign;
  return 0.70710678 * vec2f(-u + sign * v, -v - sign * u);
}

// Stage 4, once: vertical position, gain, black level and colour reference.
@compute @workgroup_size(1)
fn settle() {
  var tip = 0.0;
  var count = 0.0;
  for (var l = 0u; l < p.lines; l++) {
    if (t.lines[l].depth > t.enough) {
      blank += t.lines[l].porch;
      tip += t.lines[l].tip;
      count += 1.0;
    }
  }
  blank /= max(count, 1.0);
  syncDepth = max(blank - tip / max(count, 1.0), 0.04);

  let total = p.lines * 2u;
  let pulses = p.verticalPulses;
  var bestScore = -1e9;
  var bestLine = 0u;
  for (var l = 0u; l < p.lines; l++) {
    var score = 0.0;
    for (var field = 0u; field < 2u; field++) {
      let start = l * 2u + select(p.broadA, p.broadB, field == 1u);
      for (var j = 0u; j < pulses; j++) {
        let k = start + j;
        score += lowness(k) - (lowness(k + total - pulses) + lowness(k + pulses)) / 2.0;
      }
    }
    score /= f32(2u * pulses);
    if (score > bestScore) {
      bestScore = score;
      bestLine = l;
    }
  }
  t.verticalLock = select(0.0, 1.0, bestScore > VERTICAL_THRESHOLD);
  if (bestScore > VERTICAL_THRESHOLD) {
    t.vertical = f32(bestLine);
  } else {
    let lines = f32(p.lines);
    let rolled = t.vertical + p.roll;
    t.vertical = rolled - lines * floor(rolled / lines);
  }
  t.gain = select(1.0, clamp(-p.syncLevel / syncDepth, 0.25, 4.0), p.agc == 1u);

  var level = blank;
  var sum = vec2f(0);
  var alternating = vec2f(0);
  for (var l = 0u; l < p.lines; l++) {
    if (t.lines[l].depth > t.enough) { level += (t.lines[l].porch - level) / 2.0; }
    t.lines[l].black = select(0.0, level, p.clampBlack == 1u);
    let burst = vec2f(t.lines[l].burstU, t.lines[l].burstV);
    sum += burst;
    alternating += select(-1.0, 1.0, l % 2u == 0u) * burst;
  }
  let parity = select(-1.0, 1.0, -sum.x * alternating.y + sum.y * alternating.x >= 0);
  var average = vec2f(0);
  for (var l = 0u; l < p.lines; l++) {
    t.lines[l].vSign = select(1.0, parity * select(-1.0, 1.0, l % 2u == 0u), p.pal == 1u);
    average += reference(l) / f32(p.lines);
  }
  let strength = length(average);
  let color = p.colorKiller == 0u || strength * t.gain > KILLER_THRESHOLD * p.burstAmplitude;
  t.color = select(0.0, 1.0, color);
  var state = average;
  for (var l = 0u; l < p.lines; l++) {
    let r = reference(l);
    if (length(r) > 0.3 * strength) { state += (r - state) / p.burstLock; }
    let unit = state / max(length(state), 1e-9);
    t.lines[l].refCos = unit.x;
    t.lines[l].refSin = unit.y;
  }
}
