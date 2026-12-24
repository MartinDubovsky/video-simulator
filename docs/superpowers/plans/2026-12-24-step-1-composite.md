# Step 1: Composite Signal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A web app that encodes video to PAL/NTSC composite, damages it, decodes it and shows the signal, live on iPhone and desktop.

**Architecture:** One frame is one `f32` run sampled at 4x subcarrier. Each block is a pure function on that run, written twice: a CPU reference in TypeScript and a WGSL compute pass checked against it. The UI only edits a plain settings object.

**Tech Stack:** TypeScript, Vite, Vitest, WebGPU/WGSL, GitHub Pages.

**Spec:** `docs/superpowers/specs/2026-12-24-analog-simulator-design.md`

## Global Constraints

- English everywhere: UI, docs, comments, commits.
- iOS 26+ Safari and current desktop Chrome. No WebGPU: show a message, never a blank page.
- No server, no uploads, no runtime dependencies.
- Levels are normalised: blanking = 0, white = 1.
- Subcarrier phase is `(n + frame * samplesPerFrame) mod 4` quarter turns.
- Noise depends only on `(seed, frame, sample)`.

## Review Focus

- Portrait or 16:9 phone video: fitted to 4:3, never stretched, rotation respected (Task 6).
- HDR or HEVC clip from the photo library: plays with sane colours, or a readable error (Task 6).
- 24/30/60 fps and variable-rate sources: fields picked by time, sound stays in sync (Task 6).
- Extreme settings (no sync, 0 dB SNR): torn or grey picture, never NaN, crash or freeze (Task 5).
- Tab hidden, or GPU device lost: app pauses and recovers (Task 6).

---

### Task 1: Standards, filters and speed test

**Files:** `src/signal/standards.ts`, `src/signal/filters.ts`, `src/speed-test/*`, `index.html`, `tests/*`, `.github/workflows/pages.yml`

**Produces:**
- `PAL: Standard`, `NTSC: Standard`
- `lineAt(std, n): { line: number; pos: number }`, `lineStart(std, line): number`
- `subcarrierQuarter(std, n, frame): 0 | 1 | 2 | 3`
- `pictureRow(std, line): number` (-1 outside the picture)
- `lowPass(taps, cutoffHz, sampleRate): Float32Array`, `notch(taps, centerHz, halfWidthHz, sampleRate): Float32Array`, `gainAt(h, hz, sampleRate): number`

- [x] Test: PAL frame is 709,379 samples, NTSC 477,750; subcarrier repeats after 4 and 2 frames
- [x] Test: `pictureRow` hits every row exactly once
- [x] Test: low-pass has unity DC gain and over 40 dB stop-band attenuation; notch removes the subcarrier
- [x] Speed test page: upload, encode, impair, band-limit, decode, display for a full PAL frame
- [x] GitHub Pages workflow
- [x] **Gate: owner runs it on iPhone 15 Pro.** Up to 20 ms per frame: continue. 20 to 40 ms: continue with 31-tap preview filters. Over 40 ms: stop and decide. Result on 2026-12-24: 2.5 / 4.3 / 7.2 ms with 31 / 63 / 127 taps, no slowdown in 30 s. All filters use 63 taps.

### Task 2: CPU reference encoder

**Files:** `src/signal/types.ts`, `src/signal/encode.ts`, `src/signal/patterns.ts`, `tests/encode.test.ts`

**Produces:** `Picture = { width; height; data: Float32Array /* RGB 0..1 */ }`, `encodeFrame(std, first: Picture, second: Picture, frame, settings: EncoderSettings): Float32Array`, `colorBars(std)`, `frequencySweep(std)`

- [x] Test: levels at sync tip, blanking, burst peak and white match `Standard` within 0.005
- [x] Test: equalising and broad pulses sit on the right half-lines in both fields
- [x] Test: burst phase is 180 deg for NTSC and alternates +135/-135 deg for PAL
- [x] Test: grey input has no subcarrier energy in the active picture
- [x] Implement, run `npm test`, commit

### Task 3: CPU reference decoder

**Files:** `src/signal/decode.ts`, `src/signal/sync.ts`, `tests/decode.test.ts`

**Produces:** `findSync(std, signal, prev: SyncState, settings): SyncState`, `decodeFrame(std, signal, sync, frame, settings: DecoderSettings): Picture`; `DecoderSettings` has `separation: 'notch' | 'comb'`, `palMode: 'simple' | 'delay-line'`, `hueDeg`, `agc`, `colorKiller`, `flywheel`

- [x] Test: colour-bar round trip is within 0.03 RGB at bar centres, both standards, both separations
- [x] Test: 20 deg phase error rotates NTSC hue by 20 deg; delay-line PAL keeps hue and scales saturation by cos 20 deg; simple PAL alternates +/-20 deg per line
- [x] Test: luma sine at the subcarrier frequency yields non-zero chroma with the notch decoder
- [x] Test: sync is recovered from a signal shifted by 300 samples and by 100 lines
- [x] Implement, run `npm test`, commit

### Task 4: CPU reference impairments

**Files:** `src/signal/impair.ts`, `src/signal/noise.ts`, `tests/impair.test.ts`

**Produces:** `ImpairmentSettings`, `impair(std, signal, frame, settings): Float32Array`, `gaussian(seed, frame, n): number`

- [x] Test: everything off returns the input unchanged
- [x] Test: measured SNR is within 0.2 dB of the setting; equal seed gives equal output
- [x] Test: each of reflection, carrier, hum, phase error, level, jitter and sync attenuation changes only what its definition says
- [x] Implement, run `npm test`, commit

### Task 5: GPU chain

**Files:** `src/gpu/chain.ts`, `src/gpu/shaders/*.wgsl`, `tests/gpu/parity.test.ts`

**Produces:** `createChain(device, std): Chain` with `render(source: GPUTexture, frame, settings)` and `readSignal(point: ProbePoint, start, length): Promise<Float32Array>`

- [x] Test: every block matches the CPU reference within 0.002 RMS on colour bars, both standards
- [x] Test: 0 dB SNR with sync removed yields only finite values
- [x] Reuse the passes from the speed test; run headless Chrome with a software adapter in CI
- [x] Implement, commit

### Task 6: Video input and live preview

**Files:** `src/app/source.ts`, `src/app/player.ts`, `src/app/fit.ts`, `tests/fit.test.ts`

**Produces:** `fitTo43(width, height, mode: 'crop' | 'letterbox')`, `fieldTimes(std, frame): [number, number]`, `Player` with `load(file | pattern)`, `play()`, `pause()`

- [x] Test: fit for 16:9, 9:16 and 4:3 keeps geometry
- [x] Test: field times for 24, 30 and 60 fps sources stay monotonic
- [x] Unsupported file shows a readable error; hidden tab pauses; lost device rebuilds the chain
- [x] Implement, move the speed test to `/speed-test.html`, commit

### Task 7: Probes

**Files:** `src/probes/oscilloscope.ts`, `src/probes/spectrum.ts`, `src/probes/vectorscope.ts`, `src/probes/fft.ts`, `tests/probes.test.ts`

- [x] Test: spectrum of a composite frame peaks at the subcarrier; axis units are MHz and volts
- [x] Test: colour bars land on their nominal vectorscope targets
- [x] Implement, commit

### Task 8: Interface

**Files:** `src/app/controls.ts`, `src/app/layout.css`, `src/app/main.ts`

- [x] One declarative table of controls: id, label, unit, range, default, explanation, block
- [x] Phone and desktop layouts from the spec; hold to compare; per-block bypass; reset
- [ ] Check the "done when" list from the spec on a real iPhone and desktop GPU
