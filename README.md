# video-simulator

Turns a video into a real PAL or NTSC signal, lets you damage it, and decodes it again. Runs entirely in the browser with WebGPU; your video never leaves the device.

**[Open the app](https://martindubovsky.github.io/video-simulator/)**

What happens to a video, sample by sample:

1. **Encoder:** the picture becomes a PAL or NTSC composite signal.
2. **VHS (optional):** brightness is recorded as FM, colour on a low carrier. Wear, tracking, time-base errors, dropouts, tape speeds and up to five copies. Pause and picture search with noise bars, and the recorder's on-screen display.
3. **Impairments:** noise, bandwidth, reflection, interference, hum, phase error, level, sync clipping, jitter.
4. **TV channel (optional):** AM vision and FM sound (stereo as A2 or BTSC) on one antenna, with reflections, noise, a tuner and a detector. A fault hits picture and sound together.
5. **Decoder:** its own sync, colour reference and separation. Tearing, rolling, dot crawl and false colour arise by themselves.
6. **Display:** cropped like a TV or the full signal with blanking and sync, on a picture tube with scanlines, a moving beam on fast screens, mask, glow, curved glass, geometry errors, breathing and convergence errors.

Probes show the signal as a line, a spectrum or a vectorscope at six points. The result can be exported as MP4 with sound. Studio mode reduces all this to presets. The help window explains which signal every fault works on, and the Performance section tests what a device can handle. It also shows how many different pictures per second reach the signal. Motion runs at 50 or 60 fields per second, in step with the screen.

- [Design](docs/superpowers/specs/2026-12-24-analog-simulator-design.md)
- [Plan for step 1](docs/superpowers/plans/2026-12-24-step-1-composite.md)

## Requirements

A browser with WebGPU: Safari on iOS 26 or newer, or a current desktop Chrome or Edge.

## Development

```sh
npm install
npm run dev      # local server
npm test         # unit tests
npm run test:gpu # checks the shaders; needs Chrome, but no real GPU
npm run build    # type check and production build in dist/
```

Merging to `main` publishes the site through GitHub Pages. In the repository settings, Pages must use "GitHub Actions" as its source.

## Layout

- `src/signal`: filters, timing, sound and tape mechanics, and a reference implementation of the composite chain in plain TypeScript
- `src/gpu`: the whole chain as WebGPU compute shaders
- `src/probes`: signal analysis and drawing
- `src/app`: player, controls and interface; `controls.ts` lists every setting

The composite chain is tested against the reference sample by sample. Tape and channel have no second implementation; the tests send colour bars and a tone through them and measure colour error, noise and sound quality.

Reading and writing video files uses [Mediabunny](https://mediabunny.dev) (MPL-2.0), the only runtime dependency.
