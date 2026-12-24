import { defineConfig } from 'vitest/config';

// Relative paths work both locally and under /video-simulator/ on GitHub Pages.
export default defineConfig({
  base: './',
  test: { testTimeout: 60_000 },
});
