# video-simulator

Turns a video into a real PAL or NTSC signal, lets you damage it, and decodes it again. Runs entirely in the browser with WebGPU; your video never leaves the device.

**Status:** step 1 in progress. The site currently hosts a speed test that runs a full PAL frame through a simplified encode, impair and decode chain.

- [Design](docs/superpowers/specs/2026-12-24-analog-simulator-design.md)
- [Plan for step 1](docs/superpowers/plans/2026-12-24-step-1-composite.md)

## Requirements

A browser with WebGPU: Safari on iOS 26 or newer, or a current desktop Chrome or Edge.

## Development

```sh
npm install
npm run dev      # local server
npm test         # unit tests
npm run build    # type check and production build in dist/
```

Merging to `main` publishes the site through GitHub Pages. In the repository settings, Pages must use "GitHub Actions" as its source.
