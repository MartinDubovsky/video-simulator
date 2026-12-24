import { defineConfig } from 'vitest/config';

// Relative paths work both locally and under /video-simulator/ on GitHub Pages.
export default defineConfig({
  base: './',
  build: { rollupOptions: { input: ['index.html', 'speed-test.html'] } },
  test: { testTimeout: 60_000 },
});
