import { PLAIN_DISPLAY, createChain } from '../../src/gpu/chain';
import type { DisplaySettings, View } from '../../src/gpu/chain';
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
  ['PAL, everything on, comb', PAL, everything, { separation: 'comb' }],
  ['NTSC, everything on, hue', NTSC, everything, { hue: 15 }],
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
  for (const std of [PAL, NTSC]) results.push(await checkDisplay(device, std));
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
