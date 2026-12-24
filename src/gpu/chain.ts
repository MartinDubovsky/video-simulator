import { FILTER_ORDER, MID, TAPS, designFilters } from '../signal/chain-filters';
import type { Standard } from '../signal/standards';
import { SOUND_STEP, soundCount } from '../signal/sound';
import { ENVELOPE_STEP, tapeMotion } from '../signal/tape';
import { WIDE_MID, WIDE_TAPS, channelFilters, tapeFilters } from '../signal/wide-filters';
import type { ComplexFilter } from '../signal/wide-filters';
import { KILLER_THRESHOLD, VERTICAL_THRESHOLD } from '../signal/sync';
import { SOURCE_WIDTH } from '../signal/picture';
import { rasterWindow } from '../signal/window';
import type { Area } from '../signal/window';
import { packParams, paramsStruct } from './params';
import type { ChainSettings } from './params';
import channelShader from './shaders/channel.wgsl?raw';
import common from './shaders/common.wgsl?raw';
import decodeShader from './shaders/decode.wgsl?raw';
import displayShader from './shaders/display.wgsl?raw';
import encodeShader from './shaders/encode.wgsl?raw';
import impairShader from './shaders/impair.wgsl?raw';
import syncShader from './shaders/sync.wgsl?raw';
import tapeShader from './shaders/tape.wgsl?raw';

const WIDE_ORDER = [
  'tapeRecord', 'tapeHeads', 'tapePlay', 'tapeChroma', 'channelVideo', 'channelReceiver', 'channelNarrow',
] as const;
const screaming = (name: string) => name.replace(/[A-Z]/g, '_$&').toUpperCase();

/**
 * Places where the signal can be read. Composite points give one value per sample, the antenna
 * real and imaginary parts, the decoder Y, U, V, 0.
 */
export type ProbePoint = 'encoder' | 'tape' | 'cable' | 'antenna' | 'receiver' | 'decoder';
export const POINT_STRIDE: Record<ProbePoint, number> = {
  encoder: 1, tape: 1, cable: 1, antenna: 2, receiver: 1, decoder: 4,
};
export type View = 'woven' | 'first-field' | 'second-field' | 'original';
const VIEWS: View[] = ['woven', 'first-field', 'second-field', 'original'];

/** How the decoded frame is drawn on the screen. */
export interface DisplaySettings {
  area: Area;
  /** Brightens the area outside the picture, so that sync pulses stand out from blanking. */
  reveal: boolean;
  /** Steady scanlines stay in place; interlaced ones move by half a line with every field. */
  scan: 'off' | 'steady' | 'interlaced';
  /** 0 = no visible lines, 1 = narrow lines. */
  strength: number;
  /** Light of the previous field that is still visible, 0..1. Only for interlaced scanlines. */
  afterglow: number;
}

export const PLAIN_DISPLAY: DisplaySettings = {
  area: 'picture', reveal: false, scan: 'off', strength: 0, afterglow: 0,
};

/** Fills the `View` struct of display.wgsl. */
function packView(std: Standard, view: View, d: DisplaySettings, height: number): ArrayBuffer {
  const w = rasterWindow(std, d.area);
  const data = new ArrayBuffer(48);
  const scan = ['off', 'steady', 'interlaced'].indexOf(d.scan);
  new Uint32Array(data, 0, 4).set([VIEWS.indexOf(view), scan, +(d.area === 'full'), +d.reveal]);
  new Float32Array(data, 16, 7).set([
    w.x0, w.x1, w.row0, w.row1, d.strength, d.afterglow, height / (w.row1 - w.row0),
  ]);
  return data;
}

/** Numbers in `Timing` before the per-line records, and in one record. See common.wgsl. */
const TIMING_HEAD = 6;
const TIMING_LINE = 13;

export interface TimingReadout {
  vertical: number;
  gain: number;
  color: boolean;
  verticalLock: boolean;
  offset: Float32Array;
}

export interface Chain {
  readonly std: Standard;
  /** Copies the current source picture for the first (0) or second (1) field. */
  capture(field: 0 | 1, source: HTMLCanvasElement): void;
  /**
   * Runs one frame through the whole chain. `sound` is the phase of the sound carrier from
   * `SoundTransmitter`; without it the carrier is silent.
   */
  process(frame: number, settings: ChainSettings, sound?: Float32Array): void;
  /** Sound carrier of the last frame as received, for `SoundReceiver`. Only with the channel on. */
  readSound(frame: number): Promise<Float32Array>;
  show(target: GPUTexture, view: View, display: DisplaySettings): void;
  readSignal(point: ProbePoint, ranges: { start: number; length: number }[]): Promise<Float32Array[]>;
  readTiming(): Promise<TimingReadout>;
  destroy(): void;
}

export async function createChain(
  device: GPUDevice,
  std: Standard,
  format: GPUTextureFormat,
  initial: ChainSettings,
): Promise<Chain> {
  const constants = [
    `const TAPS = ${TAPS}u;`,
    `const MID = ${MID};`,
    `const VERTICAL_THRESHOLD = ${VERTICAL_THRESHOLD};`,
    `const KILLER_THRESHOLD = ${KILLER_THRESHOLD};`,
    `const WIDE_TAPS = ${WIDE_TAPS}u;`,
    `const WIDE_MID = ${WIDE_MID};`,
    ...FILTER_ORDER.map((name, i) => `const ${screaming(name)} = ${i * TAPS}u;`),
    ...WIDE_ORDER.map((name, i) => `const ${screaming(name)} = ${i * WIDE_TAPS}u;`),
  ].join('\n');
  const head = `${paramsStruct(std, initial)}\n${constants}\n${common}\n`;
  const load = (code: string) => device.createShaderModule({ code: head + code });
  const encodeModule = load(encodeShader);
  const tapeModule = load(tapeShader);
  const impairModule = load(impairShader);
  const channelModule = load(channelShader);
  const syncModule = load(syncShader);
  const decodeModule = load(decodeShader);
  const displayModule = load(displayShader);

  const total = std.samplesPerFrame;
  const buffer = (size: number, usage = 0) =>
    device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | usage });
  const base = buffer(total * 16);
  const encoded = buffer(total * 4);
  const workA = buffer(total * 4);
  const workB = buffer(total * 4);
  const taped = buffer(total * 4, GPUBufferUsage.COPY_DST);
  const cable = buffer(total * 4);
  const received = buffer(total * 4, GPUBufferUsage.COPY_DST);
  const tapeIn = buffer(total * 4, GPUBufferUsage.COPY_DST);
  const phases = buffer(total * 4);
  const lineSums = buffer(std.lines * 4);
  const envelope = buffer((Math.ceil(total / ENVELOPE_STEP) + 2) * 4, GPUBufferUsage.COPY_DST);
  const motion = buffer((std.lines + 1) * 8, GPUBufferUsage.COPY_DST);
  const waveA = buffer(total * 8);
  const antenna = buffer(total * 8);
  const carrier = buffer((std.lines + 1) * 8);
  const soundPhase = buffer((Math.ceil(total / SOUND_STEP) + 2) * 4, GPUBufferUsage.COPY_DST);
  const soundOut = buffer((Math.ceil(total / SOUND_STEP) + 1) * 8);
  const wide = buffer(WIDE_ORDER.length * WIDE_TAPS * 8, GPUBufferUsage.COPY_DST);
  const separated = buffer(total * 16);
  const components = buffer(total * 16);
  const timing = buffer((TIMING_HEAD + TIMING_LINE * 625) * 4);
  const coeffs = buffer(FILTER_ORDER.length * TAPS * 4, GPUBufferUsage.COPY_DST);
  const uniform = (size: number) =>
    device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const params = uniform(packParams(std, 0, initial).byteLength);
  const pictures = [0, 1].map(() =>
    device.createTexture({
      size: [SOURCE_WIDTH, std.activeRows],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    }),
  ) as [GPUTexture, GPUTexture];
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  const group = (pipeline: GPUPipelineBase, resources: Record<number, GPUBuffer | GPUTexture | GPUSampler>) =>
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: Object.entries(resources).map(([binding, r]) => ({
        binding: Number(binding),
        resource: r instanceof GPUBuffer ? { buffer: r } : r instanceof GPUTexture ? r.createView() : r,
      })),
    });
  const perSample = Math.ceil(total / 256);
  const perLine = Math.ceil(std.lines / 32);
  const pass = async (
    module: GPUShaderModule,
    entryPoint: string,
    count: number,
    resources: Record<number, GPUBuffer | GPUTexture | GPUSampler>,
  ) => {
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
    return { pipeline, count, group: group(pipeline, { 0: params, ...resources }) };
  };

  const line16 = Math.ceil(std.lines / 16);
  // `base` and `separated` are free while the tape and the channel run, so both stages borrow them.
  const [encodePasses, tapePasses, impairPasses, channelPasses, decodePasses] = await Promise.all([
    Promise.all([
      pass(encodeModule, 'samplePictures', perSample, { 2: pictures[0], 3: pictures[1], 4: sampler, 5: base }),
      pass(encodeModule, 'encode', perSample, { 1: coeffs, 6: base, 7: encoded }),
    ]),
    Promise.all([
      pass(tapeModule, 'record', perSample, { 2: tapeIn, 4: phases, 15: wide }),
      pass(tapeModule, 'integrate', line16, { 4: phases, 5: lineSums }),
      pass(tapeModule, 'joinLines', 1, { 5: lineSums }),
      pass(tapeModule, 'readHeads', perSample, { 2: tapeIn, 4: phases, 5: lineSums, 6: envelope, 9: base }),
      pass(tapeModule, 'filterHeads', perSample, { 8: base, 9: separated, 15: wide }),
      pass(tapeModule, 'demodulate', perSample, { 3: workA, 8: separated }),
      pass(tapeModule, 'deemphasize', perSample, { 2: workA, 3: workB, 15: wide }),
      pass(tapeModule, 'assemble', perSample, { 3: taped, 6: envelope, 7: motion, 8: separated, 10: workB }),
    ]),
    Promise.all([
      pass(impairModule, 'displace', perSample, { 2: taped, 3: workA }),
      pass(impairModule, 'distort', perSample, { 1: coeffs, 2: workA, 3: workB }),
      pass(impairModule, 'addInterference', perSample, { 2: workB, 3: workA }),
      pass(impairModule, 'limitBand', perSample, { 1: coeffs, 2: workA, 3: cable }),
    ]),
    Promise.all([
      pass(channelModule, 'transmit', perSample, { 2: cable, 5: waveA, 6: soundPhase, 15: wide }),
      pass(channelModule, 'propagate', perSample, { 4: waveA, 5: antenna }),
      pass(channelModule, 'tune', perSample, { 4: antenna, 5: waveA, 15: wide }),
      pass(channelModule, 'averageLines', line16, { 4: waveA, 7: carrier }),
      pass(channelModule, 'findCarrier', 1, { 7: carrier }),
      pass(channelModule, 'detect', perSample, { 3: received, 4: waveA, 7: carrier }),
      pass(channelModule, 'takeSound', Math.ceil(total / SOUND_STEP / 64) + 1, { 4: waveA, 5: soundOut, 15: wide }),
    ]),
    Promise.all([
      pass(syncModule, 'findPulses', perLine, { 2: received, 3: timing }),
      pass(syncModule, 'runFlywheel', 1, { 3: timing }),
      pass(syncModule, 'measureLines', perLine, { 2: received, 3: timing }),
      pass(syncModule, 'settle', 1, { 3: timing }),
      pass(decodeModule, 'decode', perSample, { 1: coeffs, 2: received, 3: timing, 4: separated }),
      pass(decodeModule, 'finish', perSample, { 4: components, 5: separated }),
    ]),
  ]);
  type Passes = (typeof encodePasses)[number][];
  const dispatch = (encoder: GPUCommandEncoder, steps: Passes) => {
    const compute = encoder.beginComputePass();
    for (const step of steps) {
      compute.setPipeline(step.pipeline);
      compute.setBindGroup(0, step.group);
      compute.dispatchWorkgroups(step.count);
    }
    compute.end();
  };

  const display = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module: displayModule, entryPoint: 'fullscreen' },
    fragment: { module: displayModule, entryPoint: 'display', targets: [{ format }] },
  });
  const viewBuffer = uniform(48);
  const displayGroup = group(display, {
    0: params, 2: timing, 3: components, 4: pictures[0], 5: sampler, 6: viewBuffer,
  });

  let designed = '';
  let designedTape = '';
  let designedChannel = '';
  const uploadWide = (filters: Partial<Record<(typeof WIDE_ORDER)[number], ComplexFilter>>) => {
    for (const [name, filter] of Object.entries(filters)) {
      const index = WIDE_ORDER.indexOf(name as (typeof WIDE_ORDER)[number]);
      device.queue.writeBuffer(wide, index * WIDE_TAPS * 8, filter as Float32Array<ArrayBuffer>);
    }
  };

  async function read(source: GPUBuffer, ranges: { start: number; length: number }[]): Promise<Float32Array[]> {
    const size = ranges.reduce((sum, r) => sum + r.length, 0) * 4;
    const staging = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    let offset = 0;
    for (const r of ranges) {
      encoder.copyBufferToBuffer(source, r.start * 4, staging, offset, r.length * 4);
      offset += r.length * 4;
    }
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const all = new Float32Array(staging.getMappedRange().slice(0));
    staging.destroy();
    let at = 0;
    return ranges.map((r) => all.subarray(at, (at += r.length)));
  }

  return {
    std,
    capture(field, source) {
      device.queue.copyExternalImageToTexture({ source }, { texture: pictures[field] }, [SOURCE_WIDTH, std.activeRows]);
    },
    process(frame, settings, sound) {
      const { encoder: e, impairments: i, decoder: d } = settings;
      const key = [e.chromaBandwidth, i.bandwidth, d.separation].join();
      if (key !== designed) {
        designed = key;
        const filters = designFilters(std, e, i, d);
        FILTER_ORDER.forEach((name, k) =>
          device.queue.writeBuffer(coeffs, k * TAPS * 4, filters[name] as Float32Array<ArrayBuffer>));
      }
      const { tape, channel } = settings;
      if (tape.on && designedTape !== tape.speed) {
        designedTape = tape.speed;
        const f = tapeFilters(std, tape.speed);
        uploadWide({ tapeRecord: f.record, tapeHeads: f.heads, tapePlay: f.play, tapeChroma: f.chroma });
      }
      const channelKey = [channel.palSound, channel.tuning].join();
      if (channel.on && designedChannel !== channelKey) {
        designedChannel = channelKey;
        const f = channelFilters(std, channel);
        uploadWide({ channelVideo: f.video, channelReceiver: f.receiver, channelNarrow: f.narrow });
      }

      device.queue.writeBuffer(params, 0, packParams(std, frame, settings));
      let encoder = device.createCommandEncoder();
      dispatch(encoder, encodePasses);
      if (tape.on) {
        for (let g = 0; g < tape.generations; g++) {
          encoder.copyBufferToBuffer(g === 0 ? encoded : taped, 0, tapeIn, 0, total * 4);
          device.queue.submit([encoder.finish()]);
          const m = tapeMotion(std, tape, frame, g);
          device.queue.writeBuffer(params, 0, packParams(std, frame, settings, g));
          device.queue.writeBuffer(motion, 0, m.lines as Float32Array<ArrayBuffer>);
          device.queue.writeBuffer(envelope, 0, m.envelope as Float32Array<ArrayBuffer>);
          encoder = device.createCommandEncoder();
          dispatch(encoder, tapePasses);
        }
      } else {
        encoder.copyBufferToBuffer(encoded, 0, taped, 0, total * 4);
      }
      dispatch(encoder, impairPasses);
      if (channel.on) {
        const silence = new Float32Array(Math.ceil(total / SOUND_STEP) + 2);
        device.queue.writeBuffer(soundPhase, 0, (sound ?? silence) as Float32Array<ArrayBuffer>);
        dispatch(encoder, channelPasses);
      } else {
        encoder.copyBufferToBuffer(cable, 0, received, 0, total * 4);
      }
      dispatch(encoder, decodePasses);
      device.queue.submit([encoder.finish()]);
    },
    async readSound(frame) {
      const [wave] = await read(soundOut, [{ start: 0, length: soundCount(std, frame) * 2 }]);
      return wave!;
    },
    show(target, view, settings) {
      device.queue.writeBuffer(viewBuffer, 0, packView(std, view, settings, target.height));
      const encoder = device.createCommandEncoder();
      const render = encoder.beginRenderPass({
        colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      render.setPipeline(display);
      render.setBindGroup(0, displayGroup);
      render.draw(3);
      render.end();
      device.queue.submit([encoder.finish()]);
    },
    readSignal(point, ranges) {
      const stride = POINT_STRIDE[point];
      const source = { encoder: encoded, tape: taped, cable, antenna, receiver: received, decoder: components }[point];
      return read(source, ranges.map((r) => ({ start: r.start * stride, length: r.length * stride })));
    },
    async readTiming() {
      const [all] = await read(timing, [{ start: 0, length: TIMING_HEAD + TIMING_LINE * std.lines }]);
      const t = all!;
      return {
        vertical: t[1]!,
        gain: t[2]!,
        color: t[3]! > 0,
        verticalLock: t[4]! > 0,
        offset: Float32Array.from({ length: std.lines }, (_, l) => t[TIMING_HEAD + l * TIMING_LINE]!),
      };
    },
    destroy() {
      [taped, cable, tapeIn, phases, lineSums, envelope, motion, waveA, antenna, carrier, soundPhase, soundOut, wide,
        base, encoded, workA, workB, received, separated, components, timing, coeffs, params, viewBuffer, ...pictures]
        .forEach((r) => r.destroy());
    },
  };
}
