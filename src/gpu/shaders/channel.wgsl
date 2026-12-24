// The TV channel at complex baseband: the vision carrier lies at 0 Hz, the sound carrier above it.

@group(0) @binding(2) var<storage, read> signalIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> signalOut: array<f32>;
@group(0) @binding(4) var<storage, read> waveIn: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> waveOut: array<vec2f>;
@group(0) @binding(6) var<storage, read> soundPhase: array<f32>;
@group(0) @binding(7) var<storage, read_write> sums: array<vec2f>;

const TURN = 6.283185307;
const SOUND_STEP = 32u;

fn gaussian2(seed: u32, n: u32) -> vec2f {
  let a = pcg(n ^ pcg(p.frame ^ pcg(seed)));
  let b = pcg(a);
  let radius = sqrt(-2.0 * log(f32((a >> 8u) + 1u) / 16777217.0));
  let angle = TURN * f32(b >> 8u) / 16777216.0;
  return radius * vec2f(cos(angle), sin(angle));
}

fn soundTurns(n: u32) -> f32 { return f32((p.soundStep * n + p.soundStart) >> 8u) / 16777216.0; }

var<workgroup> signalWindow: array<f32, WIDE_WINDOW>;
var<workgroup> waveWindow: array<vec2f, WIDE_WINDOW>;

// Transmitter: negative amplitude modulation for vision, frequency modulation for sound.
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
  let vision = max(p.blankingCarrier - p.modulationDepth * v, 0.02);
  let i = n / SOUND_STEP;
  let turns = soundTurns(n) + mix(soundPhase[i], soundPhase[i + 1u], f32(n % SOUND_STEP) / f32(SOUND_STEP));
  let angle = TURN * fract(turns);
  waveOut[n] = vec2f(vision, 0) + p.soundLevel * vec2f(cos(angle), sin(angle));
}

// The way to the antenna: one reflection and noise.
@compute @workgroup_size(256)
fn propagate(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x;
  if (n >= TOTAL) { return; }
  let late = waveIn[wrapped(i32(n) - p.radioDelay)];
  let echo = vec2f(late.x * p.radioEchoCos - late.y * p.radioEchoSin, late.x * p.radioEchoSin + late.y * p.radioEchoCos);
  waveOut[n] = waveIn[n] + echo + p.radioNoise * gaussian2(p.radioSeed, n);
}

@compute @workgroup_size(256)
fn tune(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) own: u32) {
  for (var i = own; i < WIDE_WINDOW; i += GROUP) { waveWindow[i] = waveIn[windowSample(group.x, i, WIDE_MID)]; }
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
@compute @workgroup_size(16)
fn averageLines(@builtin(global_invocation_id) id: vec3u) {
  let line = id.x;
  if (line >= LINES) { return; }
  let start = line * TOTAL / LINES;
  let count = TOTAL / LINES;
  var sum = vec2f(0);
  for (var i = 0u; i < count; i++) { sum += waveIn[start + i]; }
  sums[line] = sum / f32(count);
}

@compute @workgroup_size(1)
fn findCarrier() {
  var sum = vec2f(0);
  for (var l = 0u; l < LINES; l++) { sum += sums[l]; }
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

// Intercarrier sound: the vision carrier beats with the sound carrier, so whatever disturbs one is heard.
@compute @workgroup_size(64)
fn takeSound(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x * SOUND_STEP + p.soundOffset;
  if (n >= TOTAL) { return; }
  var tone = vec2f(0);
  var vision = vec2f(0);
  for (var k = 0u; k < WIDE_TAPS; k++) {
    let s = waveIn[wrapped(i32(n + k) - WIDE_MID)];
    // This filter lies around the sound carrier, the other one around the vision carrier.
    let h = wide[CHANNEL_SOUND + k];
    tone += vec2f(h.x * s.x - h.y * s.y, h.x * s.y + h.y * s.x);
    vision += wide[CHANNEL_NARROW + k].x * s;
  }
  // Take away the turning of the unmodulated carrier.
  let angle = TURN * soundTurns(n);
  let sound = vec2f(tone.x * cos(angle) + tone.y * sin(angle), tone.y * cos(angle) - tone.x * sin(angle));
  let v = vision / max(length(vision), 1e-6);
  waveOut[id.x] = vec2f(sound.x * v.x + sound.y * v.y, sound.y * v.x - sound.x * v.y);
}
