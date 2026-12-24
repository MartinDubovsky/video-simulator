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
  const results = await page.evaluate(() => window.parity);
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
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
