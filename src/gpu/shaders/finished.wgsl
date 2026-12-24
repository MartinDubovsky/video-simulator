// Shared by the decoder and the display, which both declare `separated`.
// Decoded Y, U, V at a sample, after the PAL delay line and without the black-level setup.
fn finished(n: u32) -> vec3f {
  let now = separated[n];
  var uv = unpack2x16float(now.y);
  if (PAL && p.delayLine == 1u) {
    uv = (uv + unpack2x16float(separated[wrapped(i32(n) - i32(TOTAL / LINES))].y)) / 2.0;
  }
  return vec3f(bitcast<f32>(now.x) - p.setup, uv) / (1.0 - p.setup);
}
