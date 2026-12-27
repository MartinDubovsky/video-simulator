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
  let scaled = line * TOTAL;
  return Grid(i32(scaled / LINES), f32(scaled % LINES) / f32(LINES));
}

fn period() -> f32 { return f32(TOTAL) / f32(LINES); }

// Stage 1, per line: the lowest stretch as wide as a sync pulse.
@compute @workgroup_size(32)
fn findPulses(@builtin(global_invocation_id) id: vec3u) {
  let line = id.x;
  if (line >= LINES) { return; }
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

// The stages that look at all lines run in one group: many threads fetch the lines into shared memory,
// then one of them walks through it. Fetching line by line from a single thread would take far longer.
const TEAM = 64u;
var<workgroup> pulses: array<vec2f, LINES>;

// Stage 2, once: the horizontal flywheel.
@compute @workgroup_size(TEAM)
fn runFlywheel(@builtin(local_invocation_index) own: u32) {
  for (var l = own; l < p.activeLines; l += TEAM) { pulses[l] = vec2f(t.lines[l].depth, t.lines[l].candidate); }
  workgroupBarrier();
  if (own != 0u) { return; }
  var sum = 0.0;
  for (var l = 0u; l < p.activeLines; l++) { sum += pulses[l].x; }
  let enough = 0.6 * sum / f32(p.activeLines);
  t.enough = enough;
  var phase = t.phase;
  for (var l = 0u; l < p.activeLines; l++) {
    if (pulses[l].x > enough) {
      let error = pulses[l].y - phase;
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
  if (line >= LINES) { return; }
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

struct Sums { porch: f32, tip: f32, count: f32, burst: vec2f, alternating: vec2f }
struct Best { score: f32, line: u32 }

// Porch level and burst of every line; a porch of NO_PULSE marks lines without a normal sync pulse.
const NO_PULSE = 1e9;
var<workgroup> lineData: array<f32, LINES * 3u>;
var<workgroup> low: array<f32, LINES * 2u>;
var<workgroup> partial: array<Sums, TEAM>;
var<workgroup> bests: array<Best, TEAM>;

fn lowness(half: u32) -> f32 {
  let total = LINES * 2u;
  return low[half - select(0u, total, half >= total)];
}

// Stage 4, once: vertical position, gain, black level and colour reference.
@compute @workgroup_size(TEAM)
fn settle(@builtin(local_invocation_index) own: u32) {
  var mine = Sums();
  for (var l = own; l < p.activeLines; l += TEAM) {
    let porch = t.lines[l].porch;
    let burst = vec2f(t.lines[l].burstU, t.lines[l].burstV);
    let good = t.lines[l].depth > t.enough;
    if (good) {
      mine.porch += porch;
      mine.tip += t.lines[l].tip;
      mine.count += 1.0;
    }
    mine.burst += burst;
    mine.alternating += select(-1.0, 1.0, l % 2u == 0u) * burst;
    lineData[l * 3u] = select(NO_PULSE, porch, good);
    lineData[l * 3u + 1u] = burst.x;
    lineData[l * 3u + 2u] = burst.y;
  }
  partial[own] = mine;
  workgroupBarrier();
  var all = Sums();
  for (var i = 0u; i < TEAM; i++) {
    all.porch += partial[i].porch;
    all.tip += partial[i].tip;
    all.count += partial[i].count;
    all.burst += partial[i].burst;
    all.alternating += partial[i].alternating;
  }
  let blank = all.porch / max(all.count, 1.0);
  let syncDepth = max(blank - all.tip / max(all.count, 1.0), 0.04);

  for (var l = own; l < LINES; l += TEAM) {
    let known = l < p.activeLines;
    low[l * 2u] = select(0.0, clamp((blank - t.lines[l].halfA) / syncDepth, 0.0, 1.0), known);
    low[l * 2u + 1u] = select(0.0, clamp((blank - t.lines[l].halfB) / syncDepth, 0.0, 1.0), known);
  }
  workgroupBarrier();
  let total = LINES * 2u;
  let count = p.verticalPulses;
  let fields = select(2u, 1u, p.activeLines < LINES);
  var best = Best(-1e9, 0u);
  for (var l = own; l < p.activeLines; l += TEAM) {
    var score = 0.0;
    for (var field = 0u; field < fields; field++) {
      let start = l * 2u + select(p.broadA, p.broadB, field == 1u);
      for (var j = 0u; j < count; j++) {
        let k = (start + j) % total;
        score += lowness(k) - (lowness(k + total - count) + lowness(k + count)) / 2.0;
      }
    }
    score /= f32(fields * count);
    if (score > best.score) { best = Best(score, l); }
  }
  bests[own] = best;
  workgroupBarrier();
  if (own != 0u) { return; }

  for (var i = 1u; i < TEAM; i++) {
    let other = bests[i];
    if (other.score > best.score || (other.score == best.score && other.line < best.line)) { best = other; }
  }
  t.verticalLock = select(0.0, 1.0, best.score > VERTICAL_THRESHOLD);
  if (best.score > VERTICAL_THRESHOLD) {
    t.vertical = f32(best.line);
  } else {
    let lines = f32(p.rollLines);
    let rolled = t.vertical + p.roll;
    t.vertical = rolled - lines * floor(rolled / lines);
  }
  t.gain = 1.0;
  if (p.agc == 1u) { t.gain = clamp(-p.syncLevel / syncDepth, 0.25, 4.0); }
  if (p.agc == 2u) {
    // The carrier is strongest at the bottom of the pulses. Cut pulses make it only slightly weaker.
    let wanted = p.blankingCarrier - p.syncLevel * p.modulationDepth;
    let found = p.blankingCarrier - (blank - syncDepth) * p.modulationDepth;
    t.gain = clamp(wanted / max(found, 0.04), 0.25, 4.0);
  }

  let parity = select(-1.0, 1.0, -all.burst.x * all.alternating.y + all.burst.y * all.alternating.x >= 0);
  // The sum of all bursts, each turned back by its nominal angle.
  var average = -all.burst;
  if (PAL) { average = 0.70710678 * (parity * vec2f(all.alternating.y, -all.alternating.x) - all.burst); }
  average /= f32(p.activeLines);
  let strength = length(average);
  let color = p.colorKiller == 0u || strength * t.gain > KILLER_THRESHOLD * p.burstAmplitude;
  t.color = select(0.0, 1.0, color);

  var level = blank;
  var state = average;
  for (var l = 0u; l < p.activeLines; l++) {
    let porch = lineData[l * 3u];
    if (porch != NO_PULSE) { level += (porch - level) / 2.0; }
    t.lines[l].black = select(0.0, level, p.clampBlack == 1u);
    let u = lineData[l * 3u + 1u];
    let v = lineData[l * 3u + 2u];
    var r = vec2f(-u, -v);
    var sign = 1.0;
    if (PAL) {
      sign = parity * select(-1.0, 1.0, l % 2u == 0u);
      r = 0.70710678 * vec2f(-u + sign * v, -v - sign * u);
    }
    t.lines[l].vSign = sign;
    if (length(r) > 0.3 * strength) { state += (r - state) / p.burstLock; }
    let unit = state / max(length(state), 1e-9);
    t.lines[l].refCos = unit.x;
    t.lines[l].refSin = unit.y;
  }
}
