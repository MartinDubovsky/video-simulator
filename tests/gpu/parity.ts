import { createChain } from '../../src/gpu/chain';
import type { ChainSettings } from '../../src/gpu/params';
import { designFilters } from '../../src/signal/chain-filters';
import { decodeFrame, toPicture } from '../../src/signal/decode';
import { encodeFrame } from '../../src/signal/encode';
import { impair } from '../../src/signal/impair';
import { SOURCE_WIDTH, colorBars } from '../../src/signal/picture';
import type { Picture } from '../../src/signal/picture';
import { DECODER_DEFAULTS, ENCODER_DEFAULTS, NO_IMPAIRMENT, noiseFromSnr } from '../../src/signal/settings';
import type { DecoderSettings, ImpairmentSettings } from '../../src/signal/settings';
import { NTSC, PAL } from '../../src/signal/standards';
import type { Standard } from '../../src/signal/standards';
import { FREE_RUNNING, findSync } from '../../src/signal/sync';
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

async function run(): Promise<Result[]> {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter!.requestDevice();
  const problems: string[] = [];
  device.addEventListener('uncapturederror', (e) => problems.push(e.error.message));
  const results: Result[] = [];
  for (const [name, std, impairments, decoder] of cases) {
    const settings: ChainSettings = {
      encoder: ENCODER_DEFAULTS,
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
    const [gpuReceived] = await chain.readSignal('channel', all);
    const [gpuComponents] = await chain.readSignal('decoder', all);
    const gpuTiming = await chain.readTiming();
    const target = device.createTexture({
      size: [SOURCE_WIDTH, std.activeRows],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    chain.show(target, 'woven');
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
  if (problems.length) throw new Error(problems.join('\n'));
  return results;
}

Object.assign(window, { parity: run() });
