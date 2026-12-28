import { PLAIN_DISPLAY, createChain } from '../../src/gpu/chain';
import type { DisplaySettings, View } from '../../src/gpu/chain';
import { beamLight, beamTime } from '../../src/gpu/beam';
import { PERFECT_TUBE } from '../../src/gpu/tube';
import type { TubeSettings } from '../../src/gpu/tube';
import type { ChainSettings } from '../../src/gpu/params';
import { designFilters } from '../../src/signal/chain-filters';
import { decodeFrame, toPicture } from '../../src/signal/decode';
import { encodeFrame } from '../../src/signal/encode';
import { impair } from '../../src/signal/impair';
import { SOURCE_WIDTH, colorBars, makePicture } from '../../src/signal/picture';
import type { Picture } from '../../src/signal/picture';
import { CHANNEL_DEFAULTS, DECODER_DEFAULTS, ENCODER_DEFAULTS, NO_IMPAIRMENT, TAPE_DEFAULTS, noiseFromSnr } from '../../src/signal/settings';
import type { DecoderSettings, ImpairmentSettings } from '../../src/signal/settings';
import { NTSC, PAL } from '../../src/signal/standards';
import type { Standard } from '../../src/signal/standards';
import { FREE_RUNNING, findSync } from '../../src/signal/sync';
import { rasterWindow } from '../../src/signal/window';
import { runStages } from './stages';
import type { StageResult } from './stages';
import { toCanvas } from '../../src/app/source';

interface Result { name: string; errors: Record<string, number>; finite: boolean; image: string }

const difference = (a: Float32Array, b: Float32Array) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i]! - b[i]!) ** 2;
  return Math.sqrt(sum / a.length);
};

const everything: Partial<ImpairmentSettings> = {
  jitter: 0.5, phaseStatic: 10, phaseDifferential: 10, syncClip: 0.9, level: 0.7, echoDelay: 30, echoGain: 0.2,
  carrierHz: 1.1e6, carrierLevel: 0.03, humLevel: 0.05, noise: noiseFromSnr(35), bandwidth: 5.2e6,
};
const cases: [string, Standard, Partial<ImpairmentSettings>, Partial<DecoderSettings>][] = [
  ['PAL clean', PAL, {}, {}],
  ['NTSC clean', NTSC, {}, {}],
  ['PAL, everything on, comb', PAL, everything, { separation: 'comb', agc: 'sync' }],
  ['NTSC, everything on, hue', NTSC, everything, { hue: 15, agc: 'carrier' }],
  ['PAL, no sync, 0 dB', PAL, { syncClip: 0, noise: 1 }, {}],
];

async function readPicture(device: GPUDevice, texture: GPUTexture): Promise<Picture & { image: string }> {
  const { width, height } = texture;
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const staging = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture }, { buffer: staging, bytesPerRow }, [width, height]);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const bytes = new Uint8Array(staging.getMappedRange());
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) data[(y * width + x) * 3 + c] = bytes[y * bytesPerRow + x * 4 + c]! / 255;
  }
  const picture = { width, height, data };
  return { ...picture, image: toCanvas(picture).toDataURL() };
}

/** Checks the picture tube with a bright rectangle whose edges are easy to find. */
async function checkTube(device: GPUDevice, std: Standard): Promise<Result> {
  const settings: ChainSettings = {
    encoder: ENCODER_DEFAULTS, tape: TAPE_DEFAULTS, impairments: NO_IMPAIRMENT, channel: CHANNEL_DEFAULTS, decoder: DECODER_DEFAULTS,
  };
  const chain = await createChain(device, std, 'rgba8unorm', settings);
  const level = 0.6;
  // It covers the middle 80 % in both directions.
  const canvas = toCanvas(makePicture(SOURCE_WIDTH, std.activeRows, (x, y) => {
    const v = Math.abs(x - 0.5) < 0.4 && Math.abs(y - 0.5) < 0.4 ? level : 0;
    return [v, v, v];
  }));
  chain.capture(0, canvas);
  chain.capture(1, canvas);
  chain.process(0, settings);
  const [width, height] = [1920, 1440];
  const draw = async (tube: Partial<TubeSettings>, display: Partial<DisplaySettings> = {}) => {
    const target = device.createTexture({
      size: [width, height], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    chain.show(target, 'woven', { ...PLAIN_DISPLAY, ...display, tube: { ...PERFECT_TUBE, ...tube } });
    return readPicture(device, target);
  };
  const value = (p: Picture, x: number, y: number, c = 1) => p.data[(Math.floor(y) * width + Math.floor(x)) * 3 + c]!;
  /** Place of the rectangle's edge from the middle, in half pictures, in the direction `dx`, `dy`. */
  const edge = (p: Picture, dx: number, dy: number, away = 0, c = 1) => {
    const size = dx ? width : height;
    for (let i = size / 2 - 2; i > 0; i--) {
      const x = dx ? width / 2 + dx * i : (0.5 + away / 2) * width;
      const y = dy ? height / 2 + dy * i : (0.5 + away / 2) * height;
      if (value(p, x, y, c) > level / 2) return (i / size) * 2;
    }
    return 0;
  };
  /** Average linear light of the three colours around the middle. */
  const light = (p: Picture) => [0, 1, 2].map((c) => {
    let sum = 0, n = 0;
    for (let y = height * 0.35; y < height * 0.65; y++) for (let x = width * 0.35; x < width * 0.65; x++, n++) sum += value(p, x, y, c) ** 2.2;
    return sum / n;
  });

  const plain = await draw({ corner: 0.001 });
  const own = { x: edge(plain, 1, 0), y: edge(plain, 0, 1) };
  const near = (got: number, wanted: number) => Math.abs(got - wanted);
  const wide = await draw({ width: 0.05, height: -0.05 });
  const pin = await draw({ sides: 0.08 });
  const trapezoid = await draw({ trapezoid: 0.08 });
  const tilt = await draw({ tilt: 2 });
  const uneven = await draw({ linearityX: 0.06 });
  const split = await draw({ apartX: 0.01 });
  const breathing = await draw({ breathing: 0.1 });
  const masks = await Promise.all((['stripes', 'slots', 'dots'] as const).map(async (mask) =>
    light(await draw({ mask, maskStrength: 0.6, triads: 300 }))));
  const glow = await draw({ glow: 0.2 });
  const round = await draw({ corner: 0.3, curve: 0.05 });
  // Two fields with the same picture, in four refreshes each.
  const size = { width, height };
  const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC;
  let beam = 0;
  const beamRows = [0.15, 0.4, 0.6, 0.85];
  const sum = beamRows.map(() => 0);
  chain.expose(size, 'first-field', { ...PLAIN_DISPLAY, tube: { ...PERFECT_TUBE, corner: 0.001 } }, true);
  for (let k = 0; k < 8; k++) {
    if (k === 4) chain.expose(size, undefined, PLAIN_DISPLAY, true);
    const step = { from: (k % 4) / 4 - 0.05, to: (k % 4) / 4 + 0.2, length: 0.6 };
    const target = device.createTexture({ size: [width, height], format: 'rgba8unorm', usage });
    chain.sweep(target, step);
    const p = await readPicture(device, target);
    beamRows.forEach((v, i) => {
      const own = value(plain, width / 2, v * height) ** 2.2;
      const got = value(p, width / 2, v * height) ** 2.2;
      const hit = beamTime(std, (Math.floor(v * height) + 0.5) / height * std.activeRows);
      // Nothing was exposed before, so the first field also counts as the previous one.
      beam = Math.max(beam, Math.abs(got - beamLight(hit, own, own, step)));
      if (k >= 4) sum[i]! += got / 4 / (own * 0.6);
    });
  }
  const beamField = Math.max(...sum.map((s) => Math.abs(s - 1)));
  const errors = {
    beam, beamField,
    plain: Math.max(near(own.x, 0.8), near(own.y, 0.8)),
    size: Math.max(near(edge(wide, 1, 0), own.x * 1.05), near(edge(wide, 0, 1), own.y * 0.95)),
    // Half way to the corner the sides are bent less than in the middle.
    pincushion: Math.max(near(edge(pin, 1, 0), own.x * 0.92), near(edge(pin, 1, 0, 0.7), own.x * (1 - 0.08 * 0.51))),
    trapezoid: Math.max(near(edge(trapezoid, 1, 0, 0.7), own.x * 1.056), near(edge(trapezoid, 1, 0, -0.7), own.x * 0.944)),
    tilt: near(Math.abs(edge(tilt, 0, 1, 0.6) - edge(tilt, 0, 1, -0.6)), 2 * 0.6 * Math.tan((2 * Math.PI) / 180) / 0.75),
    uneven: near(edge(uneven, 1, 0) + edge(uneven, -1, 0), 2 * own.x),
    convergence: near(edge(split, -1, 0, 0, 0) - edge(split, -1, 0, 0, 2), 0.02),
    // The rectangle fills 64 % of the picture and 80 % of its lines, which is darker than the middle setting.
    breathing: near(edge(breathing, 1, 0), own.x * (1 + 0.1 * (level ** 2.2 * (0.65 * 0.64 + 0.35 * 0.8) - 0.3))),
    mask: Math.max(...masks.flat().map((v) => Math.abs(v / light(plain)[1]! - 1))),
    glow: value(glow, width * 0.92, height / 2) > 0.02 && value(glow, width * 0.92, height / 2) < level / 2 ? 0 : 1,
    corner: value(round, 3, 3),
  };
  chain.destroy();
  return { name: `${std.name} tube`, errors, finite: true, image: pin.image };
}

/** Checks the drawing options on a grey picture, where the expected values are simple. */
async function checkDisplay(device: GPUDevice, std: Standard): Promise<Result> {
  const settings: ChainSettings = {
    encoder: ENCODER_DEFAULTS, tape: TAPE_DEFAULTS, impairments: NO_IMPAIRMENT, channel: CHANNEL_DEFAULTS, decoder: DECODER_DEFAULTS,
  };
  const chain = await createChain(device, std, 'rgba8unorm', settings);
  const level = 128 / 255;
  const canvas = toCanvas(makePicture(SOURCE_WIDTH, std.activeRows, () => [level, level, level]));
  chain.capture(0, canvas);
  chain.capture(1, canvas);
  chain.process(0, settings);
  const draw = async (view: View, display: Partial<DisplaySettings>, height: number) => {
    const all = { ...PLAIN_DISPLAY, ...display };
    const { aspect } = rasterWindow(std, all);
    const target = device.createTexture({
      size: [Math.round(height * aspect), height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    chain.show(target, view, all);
    return readPicture(device, target);
  };
  const green = (p: Picture, u: number, v: number) =>
    p.data[(Math.floor(v * p.height) * p.width + Math.floor(u * p.width)) * 3 + 1]!;
  const light = (p: Picture, from: number, to: number) => {
    const values = [];
    for (let y = Math.round(p.height * from); y < p.height * to; y++) values.push(green(p, 0.6, (y + 0.5) / p.height) ** 2.2);
    return values;
  };
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

  const full = await draw('woven', { area: 'full', reveal: true }, 1000);
  const w = rasterWindow(std, { ...PLAIN_DISPLAY, area: 'full' });
  const across = (samples: number) => ((samples - std.activeStart) / std.activeSamples - w.x0) / (w.x1 - w.x0);
  const down = (row: number) => (row - w.row0) / (w.row1 - w.row0);
  // Blanking lies below black by the NTSC setup.
  const blanking = (-std.setup / (1 - std.setup) - std.syncLevel) * 0.5;

  const lines = await draw('first-field', { scan: 'steady', strength: 1 }, std.activeRows * 4);
  const other = await draw('second-field', { scan: 'interlaced', strength: 1 }, std.activeRows * 4);
  const steadyOther = await draw('second-field', { scan: 'steady', strength: 1 }, std.activeRows * 4);
  const flat = await draw('first-field', { scan: 'steady', strength: 0 }, std.activeRows * 4);
  const coarse = await draw('first-field', { scan: 'steady', strength: 1 }, std.activeRows);
  // Eight screen rows cover one line of a field.
  const stripes = light(lines, 0.4, 0.6);
  const strongest = (p: Picture) => {
    const v = light(p, 0.5, 0.5 + 8 / p.height);
    return v.indexOf(Math.max(...v));
  };
  const errors = {
    sync: green(full, across(std.syncSamples / 2), 0.5),
    blanking: Math.abs(green(full, across(std.burstStart + std.burstSamples + 15), 0.5) - blanking),
    broadPulse: green(full, across(300), down(2 * (std.broadStart[0] / 2 + 1 - std.firstLine[0]) + std.firstRow + 0.5)),
    pictureInFull: Math.abs(green(full, across(600), 0.5) - level),
    energy: Math.abs(mean(stripes) / level ** 2.2 - 1),
    gaps: Math.min(...stripes) / Math.max(...stripes),
    flat: 1 - Math.min(...light(flat, 0.4, 0.6)) / Math.max(...light(flat, 0.4, 0.6)),
    interlaceShift: Math.abs(Math.abs(strongest(lines) - strongest(other)) - 4) > 1 ? 1 : 0,
    steadyShift: Math.abs(strongest(lines) - strongest(steadyOther)),
    moire: Math.abs(mean(light(coarse, 0.3, 0.35)) / mean(light(coarse, 0.6, 0.65)) - 1),
  };
  chain.destroy();
  return { name: `${std.name} display`, errors, finite: true, image: full.image };
}

/** The first field has to look the same when the second one is not computed at all. */
async function checkOneField(device: GPUDevice, std: Standard, name: string, extra: Partial<ChainSettings>): Promise<Result> {
  const settings: ChainSettings = {
    encoder: ENCODER_DEFAULTS, tape: TAPE_DEFAULTS, impairments: NO_IMPAIRMENT, channel: CHANNEL_DEFAULTS,
    decoder: DECODER_DEFAULTS, ...extra,
  };
  const pictures = [];
  for (const oneField of [false, true]) {
    const chain = await createChain(device, std, 'rgba8unorm', settings);
    const canvas = toCanvas(colorBars(std));
    chain.capture('both', canvas);
    for (let f = 0; f < 3; f++) chain.process(f, settings, undefined, oneField);
    const target = device.createTexture({
      size: [SOURCE_WIDTH, std.activeRows],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    chain.show(target, 'first-field', PLAIN_DISPLAY);
    pictures.push(await readPicture(device, target));
    chain.destroy();
  }
  const [both, one] = pictures as [Picture & { image: string }, Picture & { image: string }];
  return { name: `${std.name} one field, ${name}`, errors: { oneField: difference(both.data, one.data) }, finite: true, image: one.image };
}

async function run(): Promise<{ results: Result[]; stages: StageResult[] }> {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter!.requestDevice();
  const problems: string[] = [];
  device.addEventListener('uncapturederror', (e) => problems.push(e.error.message));
  const results: Result[] = [];
  for (const [name, std, impairments, decoder] of cases) {
    const settings: ChainSettings = {
      encoder: ENCODER_DEFAULTS,
      tape: TAPE_DEFAULTS,
      channel: CHANNEL_DEFAULTS,
      impairments: { ...NO_IMPAIRMENT, ...impairments },
      decoder: { ...DECODER_DEFAULTS, ...decoder },
    };
    const frame = 3;
    const source = colorBars(std);
    // The GPU gets 8-bit pictures, so the reference does too.
    source.data = source.data.map((v) => Math.round(v * 255) / 255);
    const filters = designFilters(std, settings.encoder, settings.impairments, settings.decoder);
    const encoded = encodeFrame(std, source, source, frame, settings.encoder, filters);
    const received = impair(std, encoded, frame, settings.impairments, filters);
    const timing = findSync(std, received, frame, FREE_RUNNING, settings.decoder);
    const c = decodeFrame(std, received, timing, frame, settings.decoder, filters);
    const picture = toPicture(std, c, timing, SOURCE_WIDTH);

    const chain = await createChain(device, std, 'rgba8unorm', settings);
    const canvas = toCanvas(source);
    chain.capture(0, canvas);
    chain.capture(1, canvas);
    chain.process(frame, settings);
    const all = [{ start: 0, length: std.samplesPerFrame }];
    const [gpuEncoded] = await chain.readSignal('encoder', all);
    const [gpuReceived] = await chain.readSignal('receiver', all);
    const [gpuComponents] = await chain.readSignal('decoder', all);
    const gpuTiming = await chain.readTiming();
    const target = device.createTexture({
      size: [SOURCE_WIDTH, std.activeRows],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    chain.show(target, 'woven', PLAIN_DISPLAY);
    const shown = await readPicture(device, target);
    const channel = (k: number) => gpuComponents!.filter((_, i) => i % 4 === k);
    results.push({
      name,
      errors: {
        encoder: difference(encoded, gpuEncoded!),
        channel: difference(received, gpuReceived!),
        timing: difference(timing.offset, gpuTiming.offset),
        vertical: Math.abs(timing.vertical - gpuTiming.vertical),
        y: difference(c.y, channel(0)),
        u: difference(c.u, channel(1)),
        v: difference(c.v, channel(2)),
        picture: difference(picture.data.map((v) => Math.min(Math.max(v, 0), 1)), shown.data),
      },
      finite: gpuComponents!.every(Number.isFinite),
      image: shown.image,
    });
    chain.destroy();
  }
  for (const std of [PAL, NTSC]) {
    results.push(await checkDisplay(device, std));
    results.push(await checkTube(device, std));
  }
  const tape = { ...TAPE_DEFAULTS, on: true };
  const channel = { ...CHANNEL_DEFAULTS, on: true, carrierToNoise: 30 };
  results.push(
    await checkOneField(device, PAL, 'clean', {}),
    await checkOneField(device, NTSC, 'clean', {}),
    await checkOneField(device, PAL, 'tape and channel', { tape, channel }),
    await checkOneField(device, NTSC, 'tape and channel', { tape, channel }),
  );
  const stages = await runStages(device, readPicture);
  if (problems.length) throw new Error(problems.join('\n'));
  return { results, stages };
}

Object.assign(window, { parity: run() });
