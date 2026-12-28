import { FILTER_ORDER, MID, TAPS, designFilters } from '../signal/chain-filters';
import { lineStart } from '../signal/standards';
import type { Standard } from '../signal/standards';
import { SOUND_STEP, soundCount, soundOffset } from '../signal/sound';
import type { Carriers } from '../signal/sound';
import { ENVELOPE_STEP, tapeMotion } from '../signal/tape';
import { WIDE_MID, WIDE_TAPS, channelFilters, hasSecondCarrier, tapeFilters } from '../signal/wide-filters';
import type { ComplexFilter } from '../signal/wide-filters';
import { KILLER_THRESHOLD, VERTICAL_THRESHOLD } from '../signal/sync';
import { SOURCE_WIDTH } from '../signal/picture';
import { rasterWindow } from '../signal/window';
import { PERFECT_TUBE, glassSize, isBent, needsTube, packTube } from './tube';
import type { TubeSettings } from './tube';
import { packBeam } from './beam';
import type { BeamStep } from './beam';
import type { Area, RasterWindow } from '../signal/window';
import type { ImpairmentSettings } from '../signal/settings';
import { activeLines, packParams, paramsStruct } from './params';
import type { ChainSettings } from './params';
import beamShader from './shaders/beam.wgsl?raw';
import channelShader from './shaders/channel.wgsl?raw';
import common from './shaders/common.wgsl?raw';
import decodeShader from './shaders/decode.wgsl?raw';
import finishedShader from './shaders/finished.wgsl?raw';
import displayShader from './shaders/display.wgsl?raw';
import tubeShader from './shaders/tube.wgsl?raw';
import encodeShader from './shaders/encode.wgsl?raw';
import impairShader from './shaders/impair.wgsl?raw';
import syncShader from './shaders/sync.wgsl?raw';
import tapeShader from './shaders/tape.wgsl?raw';
import stripShader from './shaders/strip.wgsl?raw';
import videoShader from './shaders/video.wgsl?raw';
import type { Fit } from '../app/source';

const WIDE_ORDER = [
  'tapeRecord', 'tapeHeads', 'tapePlay', 'tapeChroma', 'channelVideo', 'channelReceiver', 'channelNarrow',
  'channelSound', 'channelSecond',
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
export type View = 'woven' | 'first-field' | 'second-field' | 'original' | 'original-second';
const VIEWS: View[] = ['woven', 'first-field', 'second-field', 'original', 'original-second'];

/** How the decoded frame is drawn on the screen. */
export interface DisplaySettings {
  area: Area;
  /** Share of the blanking area that is visible around the picture in the full view, 0..1. */
  surroundings: number;
  /** Share of the picture hidden behind each edge in the cropped view. */
  hidden: number;
  /** Brightens the area outside the picture, so that sync pulses stand out from blanking. */
  reveal: boolean;
  /** Steady scanlines stay in place; interlaced ones move by half a line with every field. */
  scan: 'off' | 'steady' | 'interlaced';
  /** 0 = no visible lines, 1 = narrow lines. */
  strength: number;
  /** Light of the previous field that is still visible, 0..1. Only for interlaced scanlines. */
  afterglow: number;
  tube: TubeSettings;
}

export const PLAIN_DISPLAY: DisplaySettings = {
  area: 'picture', surroundings: 1, hidden: 0.04, reveal: false, scan: 'off', strength: 0, afterglow: 0,
  tube: PERFECT_TUBE,
};

/** Fills the `View` struct of display.wgsl. */
function packView(std: Standard, view: View, d: DisplaySettings, height: number): ArrayBuffer {
  const w = rasterWindow(std, d);
  const data = new ArrayBuffer(48);
  const scan = ['off', 'steady', 'interlaced'].indexOf(d.scan);
  new Uint32Array(data, 0, 4).set([VIEWS.indexOf(view), scan, +(d.area === 'full'), +d.reveal]);
  new Float32Array(data, 16, 7).set([
    w.x0, w.x1, w.row0, w.row1, d.strength, d.afterglow, height / (w.row1 - w.row0),
  ]);
  return data;
}

/** Rows kept above and below the visible area. */
const SPARE_ROWS = 4;
/** Share of the visible area kept on every side when a bent picture may show more of it. */
const SPARE_SHARE = 0.12;
/** Size of the blurred picture for the light scattered in the glass. */
const GLOW_SIZE = [160, 120] as const;
/** More would not show anything new: a line has about 1100 samples. */
const MAX_RASTER_WIDTH = 1536;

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

/** A picture that the GPU can read without a copy. */
export interface MovingPicture {
  image: HTMLVideoElement | VideoFrame;
  /** Size as displayed. */
  width: number;
  height: number;
  /** Clockwise turn in degrees that makes the image upright. */
  rotation: number;
}

/** Two fields are on the screen and two more are being prepared. */
export const LIGHT_SLOTS = 4;

export interface Chain {
  readonly std: Standard;
  /** Copies the current source picture for the first field (0), the second (1) or both. */
  capture(field: 0 | 1 | 'both', source: HTMLCanvasElement): void;
  /**
   * Takes the current picture straight from a video: for a field, or to keep it in a slot for later.
   * `shift` moves it down by rows. Fails where the browser cannot hand a video to the GPU.
   */
  captureVideo(to: 0 | 1 | 'both' | { slot: number; small?: boolean }, picture: MovingPicture, fit: Fit, shift?: number): void;
  /** The source picture of one field as RGBA bytes, `SOURCE_WIDTH` × the active rows. */
  readPicture(field?: 0 | 1): Promise<Uint8Array>;
  /**
   * Puts both fields together from rows of pictures kept in slots. Small slots are a separate set with a
   * quarter of the pixels: enough for what is left of a searching recorder's picture.
   */
  compose(strips: { slot: number; from: number; to: number }[], small?: boolean): void;
  /** Picture of the recorder's display, as large as the source pictures. Used while `tape.osd` is on. */
  setDisplay(source: HTMLCanvasElement): void;
  /**
   * Runs one frame through the whole chain. `sound` holds the phases of the sound carriers from
   * `SoundTransmitter`; without them the carriers are silent. With `oneField`, only the first field is
   * computed, in half the time; then only the view of the first field is valid.
   */
  process(frame: number, settings: ChainSettings, sound?: Carriers, oneField?: boolean): void;
  /**
   * The same as `process`, cut into parts that can be spread over several refreshes. They have to run in this
   * order. Until the last one has run, `show` and `expose` draw the frame before.
   */
  parts(frame: number, settings: ChainSettings, sound?: Carriers, oneField?: boolean): (() => void)[];
  /**
   * Sound carriers of the last frame as received, for `SoundReceiver`. Only with the channel on.
   * Covers only the first field if nothing else was computed.
   */
  readSound(frame: number): Promise<Carriers>;
  show(target: GPUTexture, view: View, display: DisplaySettings): void;
  /** Draws a field aside for `sweep`, in one of `LIGHT_SLOTS` places. */
  expose(slot: number, size: { width: number; height: number }, view: View, display: DisplaySettings): void;
  /**
   * Draws what the beam lights up during one refresh, from the current field and the one before. The target
   * has to be as large as the current one.
   */
  sweep(target: GPUTexture, now: number, before: number, step: BeamStep): void;
  readSignal(point: ProbePoint, ranges: { start: number; length: number }[]): Promise<Float32Array[]>;
  readTiming(): Promise<TimingReadout>;
  /** GPU time of each stage of the last frame in milliseconds. Empty where the browser cannot measure it. */
  readStageTimes(): Promise<Record<string, number>>;
  destroy(): void;
}

export async function createChain(
  device: GPUDevice,
  std: Standard,
  format: GPUTextureFormat,
  initial: ChainSettings,
): Promise<Chain> {
  /** Room for the values of one sound carrier. */
  const soundValues = Math.ceil(std.samplesPerFrame / SOUND_STEP) + 2;
  const constants = [
    // Constants rather than uniforms: the compiler turns divisions by them into something fast.
    `const TOTAL = ${std.samplesPerFrame}u;`,
    `const LINES = ${std.lines}u;`,
    `const PAL = ${std.name === 'PAL'};`,
    `const TAPS = ${TAPS}u;`,
    `const MID = ${MID};`,
    `const VERTICAL_THRESHOLD = ${VERTICAL_THRESHOLD};`,
    `const KILLER_THRESHOLD = ${KILLER_THRESHOLD};`,
    `const SOUND_VALUES = ${soundValues}u;`,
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
  const decodeModule = load(decodeShader + finishedShader);
  const displayModule = load(displayShader + tubeShader + finishedShader);

  const total = std.samplesPerFrame;
  const buffers: GPUBuffer[] = [];
  const buffer = (size: number, usage = 0) => {
    const b = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | usage });
    buffers.push(b);
    return b;
  };
  const encoded = buffer(total * 4);
  const workA = buffer(total * 4);
  const workB = buffer(total * 4);
  const taped = buffer(total * 4);
  const cable = buffer(total * 4);
  const received = buffer(total * 4);
  const phases = buffer(total * 4);
  const blockPhases = buffer(Math.ceil(total / 256) * 4);
  const tapeCarrier = buffer(total * 4);
  const tapeColor = buffer(Math.ceil(total / 4) * 4);
  const envelope = buffer((Math.ceil(total / ENVELOPE_STEP) + 2) * 4, GPUBufferUsage.COPY_DST);
  const motion = buffer((std.lines + 1) * 8, GPUBufferUsage.COPY_DST);
  const wave = buffer(total * 8);
  const carrier = buffer((std.lines + 1) * 8);
  // Twice the room, for the second carrier.
  const soundPhase = buffer(soundValues * 2 * 4, GPUBufferUsage.COPY_DST);
  const soundOut = buffer(soundValues * 2 * 8);
  const wide = buffer(WIDE_ORDER.length * WIDE_TAPS * 8, GPUBufferUsage.COPY_DST);
  const separated = buffer(total * 8);
  const timing = buffer((TIMING_HEAD + TIMING_LINE * 625) * 4);
  const coeffs = buffer(FILTER_ORDER.length * TAPS * 4, GPUBufferUsage.COPY_DST);
  const uniform = (size: number) =>
    device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const params = uniform(packParams(std, 0, initial).byteLength);
  const pictureUsage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC
    | GPUTextureUsage.RENDER_ATTACHMENT;
  const pictures = [0, 1].map(() =>
    device.createTexture({ size: [SOURCE_WIDTH, std.activeRows], format: 'rgba8unorm', usage: pictureUsage }),
  ) as [GPUTexture, GPUTexture];
  const osd = device.createTexture({
    size: [SOURCE_WIDTH, std.activeRows],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  const group = (pipeline: GPUPipelineBase, resources: Record<number, GPUBuffer | GPUTexture | GPUSampler>) =>
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: Object.entries(resources).map(([binding, r]) => ({
        binding: Number(binding),
        resource: r instanceof GPUBuffer ? { buffer: r } : r instanceof GPUTexture ? r.createView() : r,
      })),
    });
  // Work per dispatch: groups of 256 samples, of 32, 16 or 64 lines (every fourth of them), and so on.
  type Extent = 'samples' | 'lines' | 'carrierLines' | 'sound' | 'once';
  const count = (extent: Extent, lines: number): number => ({
    samples: Math.ceil((lines === std.lines ? total : lineStart(std, lines)) / 256),
    lines: Math.ceil(lines / 32),
    carrierLines: Math.ceil(lines / 64),
    sound: Math.ceil((lines === std.lines ? total : lineStart(std, lines)) / (32 * SOUND_STEP)),
    once: 1,
  })[extent];

  type Resources = Record<number, GPUBuffer | GPUTexture | GPUSampler>;
  /** Every shader pass with its fixed resources. Browsers only accept bindings that a shader really uses. */
  const definitions = {
    encode: [encodeModule, 'samples', { 0: params, 1: coeffs, 2: pictures[0], 3: pictures[1], 4: sampler, 7: encoded }],
    record: [tapeModule, 'samples', { 0: params, 4: phases, 5: blockPhases, 15: wide }],
    joinBlocks: [tapeModule, 'once', { 5: blockPhases }],
    readCarrier: [tapeModule, 'samples', { 0: params, 4: phases, 5: blockPhases, 6: envelope, 9: tapeCarrier, 15: wide }],
    readColor: [tapeModule, 'samples', { 0: params, 6: envelope, 11: tapeColor, 15: wide }],
    deemphasize: [tapeModule, 'samples', { 0: params, 3: workB, 8: tapeCarrier, 15: wide }],
    assemble: [tapeModule, 'samples', { 0: params, 3: taped, 6: envelope, 7: motion, 10: workB, 12: tapeColor, 13: osd, 14: sampler }],
    displace: [impairModule, 'samples', { 0: params }],
    distort: [impairModule, 'samples', { 0: params, 1: coeffs }],
    addInterference: [impairModule, 'samples', { 0: params }],
    limitBand: [impairModule, 'samples', { 1: coeffs }],
    transmit: [channelModule, 'samples', { 0: params, 3: workA, 15: wide }],
    tune: [channelModule, 'samples', { 0: params, 5: wave, 6: soundPhase, 8: workA, 15: wide }],
    averageLines: [channelModule, 'carrierLines', { 4: wave, 7: carrier }],
    findCarrier: [channelModule, 'once', { 0: params, 7: carrier }],
    detect: [channelModule, 'samples', { 0: params, 3: received, 4: wave, 7: carrier }],
    takeSound: [channelModule, 'sound', { 0: params, 4: wave, 5: soundOut, 15: wide }],
    storeAntenna: [channelModule, 'samples', { 0: params, 6: soundPhase, 8: workA }],
    findPulses: [syncModule, 'lines', { 0: params, 3: timing }],
    runFlywheel: [syncModule, 'once', { 0: params, 3: timing }],
    measureLines: [syncModule, 'lines', { 0: params, 3: timing }],
    settle: [syncModule, 'once', { 0: params, 3: timing }],
    decode: [decodeModule, 'samples', { 0: params, 1: coeffs, 3: timing, 4: separated }],
    storeComponents: [decodeModule, 'samples', { 0: params, 5: separated }],
  } as const satisfies Record<string, readonly [GPUShaderModule, Extent, Resources]>;
  type PassName = keyof typeof definitions;
  const pipelines = Object.fromEntries(await Promise.all(Object.entries(definitions).map(async ([entryPoint, [module]]) => [
    entryPoint, await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }),
  ] as const))) as Record<PassName, GPUComputePipeline>;

  interface Step { pipeline: GPUComputePipeline; extent: Extent; group: GPUBindGroup }
  const steps = new Map<string, Step>();
  /** A pass between two buffers. Binding 2 is the signal it reads, `outputBinding` the place it writes to. */
  const step = (name: PassName, input?: GPUBuffer, output?: GPUBuffer, outputBinding = 3): Step => {
    const key = [name, input && buffers.indexOf(input), output && buffers.indexOf(output)].join();
    let made = steps.get(key);
    if (!made) {
      const [, extent, fixed] = definitions[name];
      const resources: Resources = { ...fixed };
      if (input) resources[2] = input;
      if (output) resources[outputBinding] = output;
      made = { pipeline: pipelines[name], extent, group: group(pipelines[name], resources) };
      steps.set(key, made);
    }
    return made;
  };

  const impairments = (i: ImpairmentSettings, input: GPUBuffer): { steps: Step[]; output: GPUBuffer } => {
    const names: PassName[] = [];
    // A stage that has nothing to do is left out.
    if (i.jitter > 0) names.push('displace');
    if (i.phaseStatic !== 0 || i.phaseDifferential !== 0 || i.syncClip < 1 || i.level !== 1) names.push('distort');
    if (i.echoGain !== 0 || i.carrierLevel > 0 || i.humLevel > 0 || i.noise > 0) names.push('addInterference');
    if (i.bandwidth > 0) names.push('limitBand');
    let from = input;
    const list = names.map((name, k) => {
      const to = k === names.length - 1 ? cable : [workA, workB][k % 2]!;
      const made = step(name, from, to);
      from = to;
      return made;
    });
    return { steps: list, output: from };
  };

  const stages = ['encoder', 'tape', 'impairments', 'channel', 'decoder', 'display'] as const;
  type Stage = (typeof stages)[number];
  const clock = device.features.has('timestamp-query')
    ? device.createQuerySet({ type: 'timestamp', count: stages.length * 2 })
    : undefined;
  const clockBuffer = clock && device.createBuffer({
    size: stages.length * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
  });
  let timed = new Set<Stage>();
  const timestamps = (stage: Stage) => {
    if (!clock) return {};
    timed.add(stage);
    const at = stages.indexOf(stage) * 2;
    return { timestampWrites: { querySet: clock, beginningOfPassWriteIndex: at, endOfPassWriteIndex: at + 1 } };
  };

  /** Lines computed in the current frame. */
  let lines = std.lines;
  const dispatch = (encoder: GPUCommandEncoder, stage: Stage | undefined, list: Step[]) => {
    const compute = encoder.beginComputePass(stage && timestamps(stage));
    for (const s of list) {
      compute.setPipeline(s.pipeline);
      compute.setBindGroup(0, s.group);
      compute.dispatchWorkgroups(count(s.extent, lines));
    }
    compute.end();
  };

  const display = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module: displayModule, entryPoint: 'fullscreen' },
    fragment: { module: displayModule, entryPoint: 'display', targets: [{ format }] },
  });
  const beamModule = device.createShaderModule({ code: beamShader });
  const sweeping = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module: beamModule, entryPoint: 'cover' },
    fragment: { module: beamModule, entryPoint: 'sweep', targets: [{ format }] },
  });
  const beamBuffer = uniform(32);
  /** Finished fields, as they would look on the screen. */
  const exposed: { texture: GPUTexture; window: RasterWindow }[] = [];
  const sweepGroups = new Map<string, GPUBindGroup>();
  const viewBuffer = uniform(48);
  const tubeBuffer = uniform(128);
  /** Linear light needs more than 8 bits. */
  const rasterFormat = 'rgba16float';
  const inner = (entryPoint: string) => device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module: displayModule, entryPoint: 'fullscreen' },
    fragment: { module: displayModule, entryPoint, targets: [{ format: rasterFormat }] },
  });
  const [rasterize, spreadAcross, spreadDown, measureLoad] = await Promise.all(
    ['rasterize', 'spreadAcross', 'spreadDown', 'measureLoad'].map(inner)) as [
    GPURenderPipeline, GPURenderPipeline, GPURenderPipeline, GPURenderPipeline];
  const rasterizeGroup = group(rasterize, { 0: params, 2: timing, 3: separated, 6: viewBuffer, 8: tubeBuffer });
  const lightTexture = (size: readonly [number, number]) => device.createTexture({
    size: [...size], format: rasterFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const [halfway, glow, beamLoad] = [lightTexture(GLOW_SIZE), lightTexture(GLOW_SIZE), lightTexture([1, 64])];
  const spreadDownGroup = group(spreadDown, { 0: params, 5: sampler, 8: tubeBuffer, 11: halfway });
  const measureLoadGroup = group(measureLoad, { 5: sampler, 6: viewBuffer, 8: tubeBuffer, 9: glow });
  let raster: { texture: GPUTexture; groups: GPUBindGroup[]; spread: GPUBindGroup } | undefined;
  /** What the raster picture shows; empty after a new frame. */
  let rasterKey = '';
  const rasterFor = (width: number, height: number) => {
    if (raster?.texture.width === width && raster.texture.height === height) return raster;
    raster?.texture.destroy();
    rasterKey = '';
    const texture = lightTexture([width, height]);
    raster = {
      texture,
      groups: pictures.map((picture) =>
        group(display, {
          0: params, 4: picture, 5: sampler, 6: viewBuffer, 7: texture, 8: tubeBuffer, 9: glow, 10: beamLoad,
        })),
      spread: group(spreadAcross, { 0: params, 5: sampler, 6: viewBuffer, 7: texture, 8: tubeBuffer }),
    };
    return raster;
  };

  /** Buffers behind the probe points. They depend on the stages that are switched on. */
  const points: Partial<Record<ProbePoint, GPUBuffer>> = {
    encoder: encoded, tape: encoded, cable: encoded, receiver: encoded,
  };

  const videoModule = device.createShaderModule({ code: videoShader });
  const videoPipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module: videoModule, entryPoint: 'corner' },
    fragment: { module: videoModule, entryPoint: 'takePicture', targets: [{ format: 'rgba8unorm' }] },
  });
  const stripModule = device.createShaderModule({ code: stripShader });
  const stripPipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module: stripModule, entryPoint: 'corner' },
    fragment: { module: stripModule, entryPoint: 'enlarge', targets: [{ format: 'rgba8unorm' }] },
  });
  const fitBuffer = uniform(64);
  const slots: GPUTexture[] = [];
  const smallSlots: { texture: GPUTexture; group: GPUBindGroup }[] = [];

  /** The last frame had two sound carriers. */
  let second = false;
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

  /** The work for one frame in the order in which it has to run. `split` cuts the long stages. */
  function parts(
    frame: number, settings: ChainSettings, sound: Carriers | undefined, oneField = false, split = false,
  ): (() => void)[] {
    const { encoder: e, impairments: i, decoder: d, tape, channel } = settings;
    const list: (() => void)[] = [];
    const add = (stage: Stage, groups: Step[][], before?: () => void) => {
      (split ? groups : [groups.flat()]).forEach((steps, k) => list.push(() => {
        if (k === 0) before?.();
        const encoder = device.createCommandEncoder();
        dispatch(encoder, stage, steps);
        device.queue.submit([encoder.finish()]);
      }));
    };
    add('encoder', [[step('encode')]], () => {
      const key = [e.chromaBandwidth, i.bandwidth, d.separation].join();
      if (key !== designed) {
        designed = key;
        const filters = designFilters(std, e, i, d);
        FILTER_ORDER.forEach((name, k) =>
          device.queue.writeBuffer(coeffs, k * TAPS * 4, filters[name] as Float32Array<ArrayBuffer>));
      }
      if (tape.on && designedTape !== tape.speed) {
        designedTape = tape.speed;
        const f = tapeFilters(std, tape.speed);
        uploadWide({ tapeRecord: f.record, tapeHeads: f.heads, tapePlay: f.play, tapeChroma: f.chroma });
      }
      const channelKey = [channel.palSound, channel.tuning, channel.stereo].join();
      if (channel.on && designedChannel !== channelKey) {
        designedChannel = channelKey;
        const f = channelFilters(std, channel);
        uploadWide({ channelVideo: f.video, channelReceiver: f.receiver, channelNarrow: f.narrow, channelSound: f.tone, channelSecond: f.second });
      }

      timed = new Set();
      lines = activeLines(std, oneField);
      device.queue.writeBuffer(params, 0, packParams(std, frame, settings, 0, oneField));
    });
    let signal = encoded;
    if (tape.on) {
      for (let g = 0; g < tape.generations; g++) {
        // Every copy has its own settings, which only change between two submissions.
        add('tape', [
          [step('record', signal), step('joinBlocks'), step('readCarrier')],
          [step('readColor', signal), step('deemphasize'), step('assemble')],
        ], () => {
          const m = tapeMotion(std, tape, frame, g);
          device.queue.writeBuffer(params, 0, packParams(std, frame, settings, g, oneField));
          device.queue.writeBuffer(motion, 0, m.lines as Float32Array<ArrayBuffer>);
          device.queue.writeBuffer(envelope, 0, m.envelope as Float32Array<ArrayBuffer>);
        });
        signal = taped;
      }
    }
    const used = { tape: signal, cable: signal, receiver: signal };
    const damaged = impairments(i, signal);
    if (damaged.steps.length) add('impairments', [damaged.steps]);
    signal = used.cable = damaged.output;
    if (channel.on) {
      add('channel', [
        [step('transmit', signal)], [step('tune')],
        [step('averageLines'), step('findCarrier'), step('detect'), step('takeSound')],
      ], () => {
        const silence = new Float32Array(soundValues);
        device.queue.writeBuffer(soundPhase, 0, (sound?.first ?? silence) as Float32Array<ArrayBuffer>);
        second = hasSecondCarrier(std, channel);
        if (second) device.queue.writeBuffer(soundPhase, soundValues * 4, (sound?.second ?? silence) as Float32Array<ArrayBuffer>);
      });
      signal = received;
    }
    used.receiver = signal;
    add('decoder', [
      [step('findPulses', signal), step('runFlywheel'), step('measureLines', signal), step('settle')],
      [step('decode', signal)],
    ]);
    const decode = list.pop()!;
    list.push(() => {
      decode();
      // Until now, the screen could still draw the last frame again.
      rasterKey = '';
      Object.assign(points, used);
    });
    return list;
  }

  function show(target: GPUTexture, view: View, settings: DisplaySettings): void {
    device.queue.writeBuffer(viewBuffer, 0, packView(std, view, settings, glassSize(settings.tube, target).height));
    const w = rasterWindow(std, settings);
    const { tube } = settings;
    const bent = isBent(tube);
    const [across, down] = [w.x1 - w.x0, w.row1 - w.row0];
    const spareX = bent ? across * SPARE_SHARE : 0;
    const spareRows = bent ? Math.ceil(down * SPARE_SHARE) : SPARE_ROWS;
    const kept = [w.x0 - spareX, w.x1 + spareX, w.row0 - spareRows, down + 2 * spareRows] as const;
    device.queue.writeBuffer(tubeBuffer, 0, packTube(tube, needsTube(tube, settings.scan), kept, target));
    const picture = rasterFor(
      Math.round(Math.min(target.width, MAX_RASTER_WIDTH) * (1 + (2 * spareX) / across)), kept[3]);
    const encoder = device.createCommandEncoder();
    const draw = (to: GPUTexture, pipeline: GPURenderPipeline, resources: GPUBindGroup, timing = {}) => {
      const render = encoder.beginRenderPass({
        colorAttachments: [{ view: to.createView(), loadOp: 'clear', storeOp: 'store' }],
        ...timing,
      });
      render.setPipeline(pipeline);
      render.setBindGroup(0, resources);
      render.draw(3);
      render.end();
    };
    const key = [...kept, settings.reveal, settings.area === 'full'].join();
    const original = view === 'original' || view === 'original-second';
    if (!original && key !== rasterKey) {
      rasterKey = key;
      draw(picture.texture, rasterize, rasterizeGroup);
    }
    if (!original && (tube.glow > 0 || tube.breathing > 0 || tube.spill > 0)) {
      draw(halfway, spreadAcross, picture.spread);
      draw(glow, spreadDown, spreadDownGroup);
      draw(beamLoad, measureLoad, measureLoadGroup);
    }
    draw(target, display, picture.groups[view === 'original-second' ? 1 : 0]!, timestamps('display'));
    device.queue.submit([encoder.finish()]);
  }

  return {
    std,
    setDisplay(source) {
      device.queue.copyExternalImageToTexture({ source }, { texture: osd }, [SOURCE_WIDTH, std.activeRows]);
    },
    captureVideo(to, picture, fit, shift = 0) {
      const small = typeof to === 'object' && to.small === true;
      const size: [number, number] = small ? [SOURCE_WIDTH / 2, Math.ceil(std.activeRows / 2)] : [SOURCE_WIDTH, std.activeRows];
      const kept = () => device.createTexture({ size, format: 'rgba8unorm', usage: pictureUsage });
      let target = pictures[to === 1 ? 1 : 0];
      if (small) {
        if (!smallSlots[to.slot]) {
          const texture = kept();
          const group = device.createBindGroup({
            layout: stripPipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: texture.createView() }, { binding: 1, resource: sampler }],
          });
          smallSlots[to.slot] = { texture, group };
        }
        target = smallSlots[to.slot]!.texture;
      } else if (typeof to === 'object') {
        target = slots[to.slot] ??= kept();
      }
      const { source: s, target: t } = fit;
      // The sampler reads two pixels at once, so one reading per two pixels is enough.
      const taps = (pixels: number, share: number, goal: number, points: number) =>
        Math.min(4, Math.max(1, Math.ceil((pixels * share) / (goal * points) / 2)));
      device.queue.writeBuffer(fitBuffer, 0, new Float32Array([
        s.x, s.y, s.width, s.height, t.x, t.y, t.width, t.height,
        taps(picture.width, s.width, t.width, size[0]), taps(picture.height, s.height, t.height, size[1]),
        shift, size[1],
      ]));
      device.queue.writeBuffer(fitBuffer, 48, new Uint32Array([picture.rotation / 90]));
      const encoder = device.createCommandEncoder();
      const render = encoder.beginRenderPass({
        colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      render.setPipeline(videoPipeline);
      // The link to the video only lasts until the end of the current task.
      render.setBindGroup(0, device.createBindGroup({
        layout: videoPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: fitBuffer } },
          { binding: 1, resource: device.importExternalTexture({ source: picture.image }) },
          { binding: 2, resource: sampler },
        ],
      }));
      render.draw(3);
      render.end();
      if (to === 'both') encoder.copyTextureToTexture({ texture: pictures[0] }, { texture: pictures[1] }, size);
      device.queue.submit([encoder.finish()]);
    },
    async readPicture(field = 0) {
      // Rows of 960 pixels need no padding.
      const bytesPerRow = SOURCE_WIDTH * 4;
      const staging = device.createBuffer({
        size: bytesPerRow * std.activeRows, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToBuffer(
        { texture: pictures[field] }, { buffer: staging, bytesPerRow }, [SOURCE_WIDTH, std.activeRows],
      );
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const bytes = new Uint8Array(staging.getMappedRange()).slice();
      staging.destroy();
      return bytes;
    },
    compose(strips, small) {
      const encoder = device.createCommandEncoder();
      if (small) {
        for (const picture of pictures) {
          const render = encoder.beginRenderPass({
            colorAttachments: [{ view: picture.createView(), loadOp: 'load', storeOp: 'store' }],
          });
          render.setPipeline(stripPipeline);
          for (const { slot, from, to } of strips) {
            const kept = smallSlots[slot];
            if (!kept || to <= from) continue;
            render.setScissorRect(0, from, SOURCE_WIDTH, to - from);
            render.setBindGroup(0, kept.group);
            render.draw(3);
          }
          render.end();
        }
        device.queue.submit([encoder.finish()]);
        return;
      }
      for (const { slot, from, to } of strips) {
        const texture = slots[slot];
        if (!texture) continue;
        for (const picture of pictures) {
          encoder.copyTextureToTexture(
            { texture, origin: [0, from] }, { texture: picture, origin: [0, from] }, [SOURCE_WIDTH, to - from],
          );
        }
      }
      device.queue.submit([encoder.finish()]);
    },
    capture(field, source) {
      const size = [SOURCE_WIDTH, std.activeRows];
      device.queue.copyExternalImageToTexture({ source }, { texture: pictures[field === 1 ? 1 : 0] }, size);
      if (field !== 'both') return;
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToTexture({ texture: pictures[0] }, { texture: pictures[1] }, size);
      device.queue.submit([encoder.finish()]);
    },
    process(frame, settings, sound, oneField) {
      for (const part of parts(frame, settings, sound, oneField, false)) part();
    },
    parts(frame, settings, sound, oneField) {
      return parts(frame, settings, sound, oneField, true);
    },
    async readSound(frame) {
      const values = lines === std.lines
        ? soundCount(std, frame)
        : Math.floor((total / 2 - soundOffset(std, frame)) / SOUND_STEP);
      const ranges = [{ start: 0, length: values * 2 }];
      if (second) ranges.push({ start: soundValues * 2, length: values * 2 });
      const [first, other] = await read(soundOut, ranges);
      return other ? { first: first!, second: other } : { first: first! };
    },
    show,
    expose(slot, { width, height }, view, settings) {
      let texture = exposed[slot]?.texture;
      if (texture?.width !== width || texture.height !== height) {
        texture?.destroy();
        sweepGroups.clear();
        texture = device.createTexture({
          size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
      }
      exposed[slot] = { texture, window: rasterWindow(std, settings) };
      show(texture, view, settings);
    },
    sweep(target, now, before, step) {
      const [current, last] = [exposed[now], exposed[before]];
      if (!current || !last) return;
      const key = `${now} ${before}`;
      if (!sweepGroups.has(key)) {
        sweepGroups.set(key, device.createBindGroup({
          layout: sweeping.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: beamBuffer } },
            { binding: 1, resource: current.texture.createView() },
            { binding: 2, resource: last.texture.createView() },
          ],
        }));
      }
      device.queue.writeBuffer(beamBuffer, 0, packBeam(std, current.window, step));
      const encoder = device.createCommandEncoder();
      const render = encoder.beginRenderPass({
        colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      render.setPipeline(sweeping);
      render.setBindGroup(0, sweepGroups.get(key)!);
      render.draw(3);
      render.end();
      device.queue.submit([encoder.finish()]);
    },
    readSignal(point, ranges) {
      const stride = POINT_STRIDE[point];
      // Two of them are normally not stored, because nothing but a probe needs them.
      const onDemand = { antenna: 'storeAntenna', decoder: 'storeComponents' } as const;
      if (point === 'antenna' || point === 'decoder') {
        const store = (points[point] ??= buffer(total * stride * 4));
        const encoder = device.createCommandEncoder();
        dispatch(encoder, undefined, [step(onDemand[point], undefined, store, point === 'antenna' ? 5 : 6)]);
        device.queue.submit([encoder.finish()]);
      }
      return read(points[point]!, ranges.map((r) => ({ start: r.start * stride, length: r.length * stride })));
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
    async readStageTimes() {
      if (!clock || !clockBuffer) return {};
      const used = [...timed];
      const staging = device.createBuffer({
        size: clockBuffer.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const encoder = device.createCommandEncoder();
      encoder.resolveQuerySet(clock, 0, clock.count, clockBuffer, 0);
      encoder.copyBufferToBuffer(clockBuffer, 0, staging, 0, clockBuffer.size);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const t = new BigInt64Array(staging.getMappedRange().slice(0));
      staging.destroy();
      return Object.fromEntries(used.map((stage) => {
        const at = stages.indexOf(stage) * 2;
        return [stage, Number(t[at + 1]! - t[at]!) / 1e6];
      }));
    },
    destroy() {
      raster?.texture.destroy();
      exposed.forEach((e) => e?.texture.destroy());
      clock?.destroy();
      clockBuffer?.destroy();
      [...buffers, params, viewBuffer, tubeBuffer, beamBuffer, halfway, glow, beamLoad, fitBuffer, osd, ...pictures, ...slots, ...smallSlots.map((s) => s.texture)].forEach((r) => r.destroy());
    },
  };
}
