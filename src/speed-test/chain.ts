import { lowPass, notch } from '../signal/filters';
import { PAL } from '../signal/standards';
import shader from './chain.wgsl?raw';

export const SOURCE_WIDTH = 768;
export const SOURCE_HEIGHT = 576;

export interface SpeedChain {
  /** Uploads the source and queues one complete PAL frame. */
  submit(source: HTMLCanvasElement, frame: number): void;
  /** Resolves when all queued work has finished. */
  finished(): Promise<undefined>;
  destroy(): void;
}

/** Builds the simplified chain with filters of the given length. */
export async function createSpeedChain(
  device: GPUDevice,
  context: GPUCanvasContext,
  format: GPUTextureFormat,
  taps: number,
): Promise<SpeedChain> {
  const module = device.createShaderModule({ code: shader });
  const compute = (entryPoint: string) =>
    device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
  const [sampleSource, encode, impair, bandLimit, decode, display] = await Promise.all([
    compute('sampleSource'),
    compute('encode'),
    compute('impair'),
    compute('bandLimit'),
    compute('decode'),
    device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'fullscreen' },
      fragment: { module, entryPoint: 'display', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    }),
  ]);

  const samples = PAL.samplesPerFrame;
  const storage = (bytesPerSample: number) =>
    device.createBuffer({ size: samples * bytesPerSample, usage: GPUBufferUsage.STORAGE });
  const yuv = storage(16);
  const decoded = storage(16);
  const composite = storage(4);
  const received = storage(4);

  const filters = [
    lowPass(taps, 1.3e6, PAL.sampleRate),
    lowPass(taps, 5.5e6, PAL.sampleRate),
    notch(taps, PAL.subcarrier, 0.8e6, PAL.sampleRate),
    lowPass(taps, 1.3e6, PAL.sampleRate),
  ];
  const coeffs = device.createBuffer({
    size: 4 * taps * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  filters.forEach((h, i) => device.queue.writeBuffer(coeffs, i * taps * 4, new Float32Array(h)));

  // Field order must match `Params` in chain.wgsl.
  const paramData = new ArrayBuffer(18 * 4 + 8);
  const u32 = new Uint32Array(paramData);
  const f32 = new Float32Array(paramData);
  u32.set([samples, PAL.lines, taps, 0]);
  f32.set(
    [
      PAL.activeStart,
      PAL.activeSamples,
      PAL.syncSamples,
      PAL.burstStart,
      PAL.burstSamples,
      PAL.syncLevel,
      PAL.burstAmplitude,
      10 ** (-34 / 20), // 34 dB signal-to-noise ratio
    ],
    4,
  );
  u32[12] = Math.round(PAL.sampleRate * 1.5e-6); // reflection after 1.5 us
  f32[13] = 0.12;
  u32.set([1, ...PAL.firstLine, PAL.activeRows / 2], 14);
  const params = device.createBuffer({
    size: paramData.byteLength,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const texture = device.createTexture({
    size: [SOURCE_WIDTH, SOURCE_HEIGHT],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  const bind = (pipeline: GPUComputePipeline | GPURenderPipeline, entries: Record<number, GPUBindingResource>) =>
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: Object.entries(entries).map(([binding, resource]) => ({ binding: Number(binding), resource })),
    });
  const p = { buffer: params };
  const h = { buffer: coeffs };
  const passes: [GPUComputePipeline, GPUBindGroup][] = [
    [sampleSource, bind(sampleSource, { 0: p, 2: texture.createView(), 4: { buffer: yuv }, 7: sampler })],
    [encode, bind(encode, { 0: p, 1: h, 3: { buffer: yuv }, 6: { buffer: composite } })],
    [impair, bind(impair, { 0: p, 5: { buffer: composite }, 6: { buffer: received } })],
    [bandLimit, bind(bandLimit, { 0: p, 1: h, 5: { buffer: received }, 6: { buffer: composite } })],
    [decode, bind(decode, { 0: p, 1: h, 4: { buffer: decoded }, 5: { buffer: composite } })],
  ];
  const displayGroup = bind(display, { 0: p, 3: { buffer: decoded } });

  return {
    submit(source, frame) {
      u32[3] = frame;
      device.queue.writeBuffer(params, 0, paramData);
      device.queue.copyExternalImageToTexture({ source }, { texture }, [SOURCE_WIDTH, SOURCE_HEIGHT]);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      for (const [pipeline, group] of passes) {
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(Math.ceil(samples / 256));
      }
      pass.end();
      const render = encoder.beginRenderPass({
        colorAttachments: [
          { view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' },
        ],
      });
      render.setPipeline(display);
      render.setBindGroup(0, displayGroup);
      render.draw(3);
      render.end();
      device.queue.submit([encoder.finish()]);
    },
    finished: () => device.queue.onSubmittedWorkDone(),
    destroy() {
      [yuv, decoded, composite, received, coeffs, params, texture].forEach((r) => r.destroy());
    },
  };
}
