// The TV channel at complex baseband: the vision carrier lies at 0 Hz, the sound carrier above it.

@group(0) @binding(2) var<storage, read> signalIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> signalOut: array<f32>;
@group(0) @binding(4) var<storage, read> waveIn: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> waveOut: array<vec2f>;
@group(0) @binding(6) var<storage, read> soundPhase: array<f32>;
@group(0) @binding(7) var<storage, read_write> sums: array<vec2f>;
@group(0) @binding(8) var<storage, read> vision: array<f32>;

const TURN = 6.283185307;
const SOUND_STEP = 32u;

fn soundTurns(n: u32) -> f32 { return f32((p.soundStep * n + p.soundStart) >> 8u) / 16777216.0; }
fn secondTurns(n: u32) -> f32 { return f32((p.secondStep * n + p.secondStart) >> 8u) / 16777216.0; }

var<workgroup> signalWindow: array<f32, WIDE_WINDOW>;
var<workgroup> waveWindow: array<vec2f, WIDE_WINDOW>;

// Transmitter: negative amplitude modulation for vision.
@compute @workgroup_size(256)
fn transmit(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WIDE_WINDOW; i += GROUP) { signalWindow[i] = signalIn[windowSample(group.x, i, WIDE_MID)]; }
  workgroupBarrier();
  let n = group.x * GROUP + own;
  let c = own + u32(WIDE_MID);
  if (n >= TOTAL) { return; }
  let video = CHANNEL_VIDEO + u32(WIDE_MID);
  var v = wide[video].x * signalWindow[c];
  for (var k = 1u; k <= u32(WIDE_MID); k++) { v += wide[video + k].x * (signalWindow[c + k] + signalWindow[c - k]); }
  // Vision never switches the carrier off completely, which intercarrier sound depends on.
  signalOut[n] = max(p.blankingCarrier - p.modulationDepth * v, 0.02);
}

// All carriers together. Sound modulates the frequency of its own, or of two for stereo in PAL.
fn transmitted(n: u32) -> vec2f {
  let i = n / SOUND_STEP;
  let share = f32(n % SOUND_STEP) / f32(SOUND_STEP);
  let turns = soundTurns(n) + mix(soundPhase[i], soundPhase[i + 1u], share);
  let angle = TURN * fract(turns);
  var wave = vec2f(vision[n], 0) + p.soundLevel * vec2f(cos(angle), sin(angle));
  if (p.secondLevel > 0) {
    let k = SOUND_VALUES + i;
    let second = TURN * fract(secondTurns(n) + mix(soundPhase[k], soundPhase[k + 1u], share));
    wave += p.secondLevel * vec2f(cos(second), sin(second));
  }
  return wave;
}

// What reaches the antenna: the signal, one reflection and noise.
fn antennaAt(n: u32) -> vec2f {
  var wave = transmitted(n) + p.radioNoise * gaussian2(p.radioSeed, n);
  if (p.radioEchoCos != 0 || p.radioEchoSin != 0) {
    let late = transmitted(wrapped(i32(n) - p.radioDelay));
    wave += vec2f(late.x * p.radioEchoCos - late.y * p.radioEchoSin, late.x * p.radioEchoSin + late.y * p.radioEchoCos);
  }
  return wave;
}

// Only for the probe: the tuner reads the antenna directly.
@compute @workgroup_size(256)
fn storeAntenna(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < TOTAL) { waveOut[id.x] = antennaAt(id.x); }
}

@compute @workgroup_size(256)
fn tune(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WIDE_WINDOW; i += GROUP) { waveWindow[i] = antennaAt(windowSample(group.x, i, WIDE_MID)); }
  workgroupBarrier();
  let n = group.x * GROUP + own;
  let c = own + u32(WIDE_MID);
  if (n >= TOTAL) { return; }
  let receiver = CHANNEL_RECEIVER + u32(WIDE_MID);
  var sum = wide[receiver].x * waveWindow[c];
  for (var k = 1u; k <= u32(WIDE_MID); k++) {
    let after = waveWindow[c + k];
    let before = waveWindow[c - k];
    let h = wide[receiver + k];
    let odd = after - before;
    sum += h.x * (after + before) + h.y * vec2f(-odd.y, odd.x);
  }
  waveOut[n] = sum;
}

// The average over whole lines is the vision carrier, whose phase the synchronous detector needs.
// Every fourth line is plenty.
@compute @workgroup_size(16)
fn averageLines(@builtin(global_invocation_id) id: vec3u) {
  let line = id.x * 4u;
  if (line >= LINES) { return; }
  let start = line * TOTAL / LINES;
  let count = TOTAL / LINES;
  var sum = vec2f(0);
  for (var i = 0u; i < count; i++) { sum += waveIn[start + i]; }
  sums[id.x] = sum / f32(count);
}

@compute @workgroup_size(1)
fn findCarrier() {
  var sum = vec2f(0);
  for (var i = 0u; i < p.activeLines / 4u; i++) { sum += sums[i]; }
  sums[LINES] = sum / max(length(sum), 1e-9);
}

@compute @workgroup_size(256)
fn detect(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= TOTAL) { return; }
  var level = length(waveIn[n]);
  if (p.synchronous == 1u) { level = dot(waveIn[n], sums[LINES]); }
  signalOut[n] = (p.blankingCarrier - level) / p.modulationDepth;
}

const SOUND_GROUP = 32u;
const SOUND_WINDOW = SOUND_GROUP * SOUND_STEP + WIDE_TAPS - 1u;
var<workgroup> soundWindow: array<vec2f, SOUND_WINDOW>;

// Intercarrier sound: the vision carrier beats with the sound carrier, so whatever disturbs one is heard.
@compute @workgroup_size(32)
fn takeSound(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  let first = group.x * SOUND_GROUP * SOUND_STEP + p.soundOffset;
  for (var i = own; i < SOUND_WINDOW; i += SOUND_GROUP) { soundWindow[i] = waveIn[wrapped(i32(first + i) - WIDE_MID)]; }
  workgroupBarrier();
  let n = first + own * SOUND_STEP;
  if (n >= TOTAL) { return; }
  let c = own * SOUND_STEP + u32(WIDE_MID);
  // One filter lies around the sound carrier, the other one around the vision carrier.
  let high = CHANNEL_SOUND + u32(WIDE_MID);
  let low = CHANNEL_NARROW + u32(WIDE_MID);
  var tone = wide[high].x * soundWindow[c];
  var carrier = wide[low].x * soundWindow[c];
  for (var k = 1u; k <= u32(WIDE_MID); k++) {
    let after = soundWindow[c + k];
    let before = soundWindow[c - k];
    let h = wide[high + k];
    let odd = after - before;
    tone += h.x * (after + before) + h.y * vec2f(-odd.y, odd.x);
    carrier += wide[low + k].x * (after + before);
  }
  // Take away the turning of the unmodulated carrier.
  let angle = TURN * soundTurns(n);
  let sound = vec2f(tone.x * cos(angle) + tone.y * sin(angle), tone.y * cos(angle) - tone.x * sin(angle));
  let v = carrier / max(length(carrier), 1e-6);
  let at = group.x * SOUND_GROUP + own;
  waveOut[at] = vec2f(sound.x * v.x + sound.y * v.y, sound.y * v.x - sound.x * v.y);
  if (p.secondLevel == 0) { return; }

  let filterStart = CHANNEL_SECOND + u32(WIDE_MID);
  var other = wide[filterStart].x * soundWindow[c];
  for (var k = 1u; k <= u32(WIDE_MID); k++) {
    let after = soundWindow[c + k];
    let before = soundWindow[c - k];
    let h = wide[filterStart + k];
    let odd = after - before;
    other += h.x * (after + before) + h.y * vec2f(-odd.y, odd.x);
  }
  let turned = TURN * secondTurns(n);
  let right = vec2f(other.x * cos(turned) + other.y * sin(turned), other.y * cos(turned) - other.x * sin(turned));
  waveOut[SOUND_VALUES + at] = vec2f(right.x * v.x + right.y * v.y, right.y * v.x - right.x * v.y);
}
