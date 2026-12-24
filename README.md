# video-simulator

Turns a video into a real PAL or NTSC signal, lets you damage it, and decodes it again. Runs entirely in the browser with WebGPU; your video never leaves the device.

**Status:** step 1, the composite signal, is complete. The TV channel with sound, export and VHS are next.

- Encodes video, photos or test patterns to PAL or NTSC composite, sample by sample.
- Adds noise, bandwidth limits, reflections, interference, hum, phase errors, sync clipping and jitter.
- Decodes the result with its own sync, colour reference and luma/chroma separation, so tearing, rolling, dot crawl and false colour arise by themselves.
- Shows the signal at three points as a line, a spectrum or a vectorscope.
- Can show the whole scanned frame with blanking and sync, and simulates CRT scanlines.

- [Design](docs/superpowers/specs/2026-12-24-analog-simulator-design.md)
- [Plan for step 1](docs/superpowers/plans/2026-12-24-step-1-composite.md)

## Requirements

A browser with WebGPU: Safari on iOS 26 or newer, or a current desktop Chrome or Edge.

## Development

```sh
npm install
npm run dev      # local server
npm test         # unit tests
npm run test:gpu # compares the GPU with the CPU reference; needs Chrome, but no real GPU
npm run build    # type check and production build in dist/
```

Merging to `main` publishes the site through GitHub Pages. In the repository settings, Pages must use "GitHub Actions" as its source.

## Layout

- `src/signal`: the reference implementation of the whole chain in plain TypeScript
- `src/gpu`: the same chain as WebGPU compute shaders
- `src/probes`: signal analysis and drawing
- `src/app`: player, controls and interface; `controls.ts` lists every setting
