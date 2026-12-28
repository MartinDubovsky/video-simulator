// Runs the GPU parity test in headless Chrome. Works without a real GPU.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

/** Largest accepted RMS difference between the CPU reference and the GPU. */
const LIMIT = 0.002;
const LIMITS = {
  timing: 0.02, vertical: 0, picture: 0.005,
  // Display checks: levels as shown, then ratios of light.
  sync: 0.02, blanking: 0.03, broadPulse: 0.02, pictureInFull: 0.01,
  energy: 0.03, gaps: 0.12, flat: 0.05, interlaceShift: 0, steadyShift: 0, moire: 0.02,
  oneField: 0.02,
  // Tube checks: places in half pictures, then ratios of light.
  plain: 0.01, size: 0.006, pincushion: 0.008, trapezoid: 0.008, tilt: 0.008, uneven: 0.012, convergence: 0.004,
  breathing: 0.003, mask: 0.04, glow: 0, corner: 0,
  // The moving beam against its formula, and the light of a whole field.
  beam: 0.01, beamField: 0.02,
};

/** Largest colour error and noise, smallest sound quality in dB, per case. Damaged cases have their opposite limits. */
const STAGES = {
  'PAL tape, perfect': (r) => r.color < 0.04 && r.noise < 0.03,
  'NTSC tape, perfect': (r) => r.color < 0.04 && r.noise < 0.035,
  'PAL tape, normal': (r) => r.color < 0.05 && r.noise < 0.05,
  'PAL tape, EP, 3 copies': (r) => r.noise > 0.06,
  'PAL air, strong': (r) => r.color < 0.03 && r.noise < 0.03 && r.sound > 45,
  'PAL D-K air, strong': (r) => r.color < 0.03 && r.sound > 45,
  'NTSC air, strong': (r) => r.color < 0.03 && r.sound > 45,
  'PAL air, stereo': (r) => r.color < 0.03 && r.sound > 35 && r.separation > 30,
  'PAL D-K air, stereo': (r) => r.color < 0.03 && r.sound > 35 && r.separation > 30,
  'NTSC air, stereo': (r) => r.color < 0.03 && r.sound > 27 && r.separation > 15,
  'PAL air, envelope detector': (r) => r.color > 0.05 && r.sound > 45,
  'PAL air, 25 dB': (r) => r.noise > 0.05 && r.sound > 40,
  'PAL air, 6 dB': (r) => r.noise > 0.3 && r.sound < 30,
  'PAL air, tuned 800 kHz high': (r) => r.sound < 25,
};

const server = await createServer({ server: { port: 0 }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'],
});
let failed = false;
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error(e.message));
  page.on('console', (m) => console.log(m.text()));
  await page.goto(`${server.resolvedUrls.local[0]}tests/gpu/index.html`);
  await page.waitForFunction(() => 'parity' in window);
  page.setDefaultTimeout(0);
  const { results, stages } = await page.evaluate(() => window.parity);
  mkdirSync('test-output', { recursive: true });
  for (const { name, errors, finite, image } of results) {
    // With sync gone, tiny rounding differences decide where lines tear. Only finiteness counts then.
    const compare = !name.includes('no sync');
    const bad = Object.entries(errors).filter(([key, v]) => !(v <= (LIMITS[key] ?? LIMIT)));
    const ok = finite && (!compare || bad.length === 0);
    failed ||= !ok;
    const list = Object.entries(errors).map(([key, v]) => `${key} ${v.toFixed(5)}`).join(', ');
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${compare ? list : `finite: ${finite}`}`);
    writeFileSync(`test-output/${name.replace(/\W+/g, '-')}.png`, Buffer.from(image.split(',')[1], 'base64'));
  }
  for (const { name, color, noise, sound, separation, image } of stages) {
    const ok = STAGES[name]?.({ color, noise, sound, separation }) ?? true;
    failed ||= !ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: colour error ${color.toFixed(3)}, noise ${noise.toFixed(3)}${sound === undefined ? '' : `, sound ${sound.toFixed(1)} dB`}${separation === undefined ? '' : `, sides ${separation.toFixed(1)} dB apart`}`);
    writeFileSync(`test-output/${name.replace(/\W+/g, '-')}.png`, Buffer.from(image.split(',')[1], 'base64'));
  }
} finally {
  await browser.close();
}

// Reading videos directly only works if the whole browser runs on the software graphics card.
const videoBrowser = await chromium.launch({
  channel: 'chrome',
  args: [
    '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=vulkan',
    '--ignore-gpu-blocklist', '--enable-gpu', '--autoplay-policy=no-user-gesture-required',
  ],
});
try {
  const page = await videoBrowser.newPage();
  page.on('console', (m) => console.log(m.text()));
  await page.goto(`${server.resolvedUrls.local[0]}tests/gpu/video.html`);
  await page.waitForFunction(() => 'video' in window);
  const results = await page.evaluate(() => window.video);
  if (!results) console.log('SKIPPED video straight to the GPU: this browser cannot do it here. The app uses a canvas then.');
  for (const [name, ok] of Object.entries(results ?? {})) {
    failed ||= !ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} video straight to the GPU, ${name}`);
  }
} finally {
  await videoBrowser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
