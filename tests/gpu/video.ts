import { createChain } from '../../src/gpu/chain';
import { coarse, samePicture } from '../../src/app/same-picture';
import { drawFitted, fitTo43 } from '../../src/app/source';
import { SOURCE_WIDTH } from '../../src/signal/picture';
import {
  CHANNEL_DEFAULTS, DECODER_DEFAULTS, ENCODER_DEFAULTS, NO_IMPAIRMENT, TAPE_DEFAULTS,
} from '../../src/signal/settings';
import { PAL } from '../../src/signal/standards';

declare global {
  interface Window { video: Promise<Record<string, boolean> | undefined> }
}

/** A video that shows one drawn picture, so that nothing moves between two readings. */
async function drawnVideo(device: GPUDevice, width: number, height: number): Promise<HTMLVideoElement | undefined> {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d')!;
  const draw = () => {
    ['#c02020', '#20a040', '#3050d0', '#e0c030'].forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.fillRect((i % 2) * width * 0.4, i > 1 ? height * 0.3 : 0, width, height);
    });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(width * 0.7, height * 0.7, width * 0.1, height * 0.1);
  };
  draw();
  const video = document.createElement('video');
  video.muted = true;
  video.srcObject = canvas.captureStream(30);
  document.body.append(video);
  setInterval(draw, 30);
  await video.play();
  // The first picture can take a while on a slow machine.
  for (let i = 0; i < 20; i++) {
    await new Promise((done) => setTimeout(done, 500));
    try {
      device.importExternalTexture({ source: video });
      return video;
    } catch {
      // Not yet.
    }
  }
  return undefined;
}

/** Results by name, or undefined if this browser cannot give videos to the GPU at all. */
async function run(): Promise<Record<string, boolean> | undefined> {
  const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
  const std = PAL;
  const chain = await createChain(device, std, 'rgba8unorm', {
    encoder: ENCODER_DEFAULTS, tape: TAPE_DEFAULTS, impairments: NO_IMPAIRMENT, channel: CHANNEL_DEFAULTS, decoder: DECODER_DEFAULTS,
  });
  const rows = std.activeRows;
  const results: Record<string, boolean> = {};
  const row = (bytes: Uint8Array, y: number) => bytes.subarray(y * SOURCE_WIDTH * 4, (y + 1) * SOURCE_WIDTH * 4);
  const close = (a: Uint8Array, b: Uint8Array) => a.every((v, i) => Math.abs(v - b[i]!) <= 2);

  for (const [width, height] of [[1280, 720], [720, 1280]] as const) {
    const video = await drawnVideo(device, width, height);
    if (!video) return undefined;
    const picture = { image: video, width, height, rotation: 0 };
    const source = { element: video, size: () => ({ width, height }), dispose() {} };
    for (const mode of ['crop', 'letterbox'] as const) {
      chain.captureVideo('both', picture, fitTo43(width, height, mode));
      const ctx = new OffscreenCanvas(SOURCE_WIDTH, rows).getContext('2d')!;
      drawFitted(ctx, source, mode);
      const expected = coarse(ctx.getImageData(0, 0, SOURCE_WIDTH, rows).data, SOURCE_WIDTH, rows);
      for (const field of [0, 1] as const) {
        const taken = coarse(await chain.readPicture(field), SOURCE_WIDTH, rows);
        results[`${width} × ${height}, ${mode}, field ${field}`] = samePicture(expected, taken) === true;
      }
    }
    // A still tape shows the second field one row lower.
    const fit = fitTo43(width, height, 'crop');
    chain.captureVideo(0, picture, fit);
    chain.captureVideo(1, picture, fit, 1);
    const [first, second] = [await chain.readPicture(0), await chain.readPicture(1)];
    results[`${width} × ${height}, still`] = [100, 300, 500].every((y) => close(row(first, y), row(second, y + 1)));
    // A search puts the picture together from strips of several moments.
    chain.captureVideo({ slot: 0 }, picture, fit);
    chain.captureVideo({ slot: 2 }, picture, fitTo43(width, height, 'letterbox'));
    chain.compose([{ slot: 0, from: 0, to: 200 }, { slot: 2, from: 200, to: rows }]);
    const both = await chain.readPicture(1);
    chain.captureVideo(0, picture, fitTo43(width, height, 'letterbox'));
    const other = await chain.readPicture(0);
    results[`${width} × ${height}, search`] = close(row(both, 199), row(first, 199)) && close(row(both, 200), row(other, 200));
  }
  // For rewinding, more pictures are kept in a smaller size.
  {
    const [width, height] = [1280, 720];
    const video = await drawnVideo(device, width, height);
    if (!video) return undefined;
    const picture = { image: video, width, height, rotation: 0 };
    chain.captureVideo({ slot: 3, small: true }, picture, fitTo43(width, height, 'crop'));
    chain.captureVideo({ slot: 5, small: true }, picture, fitTo43(width, height, 'letterbox'));
    chain.compose([{ slot: 3, from: 0, to: 300 }, { slot: 5, from: 300, to: rows }], true);
    const taken = await chain.readPicture(1);
    const expected = new Uint8Array(taken.length);
    for (const [mode, from, to] of [['crop', 0, 300], ['letterbox', 300, rows]] as const) {
      chain.captureVideo(0, picture, fitTo43(width, height, mode));
      expected.set((await chain.readPicture(0)).subarray(from * SOURCE_WIDTH * 4, to * SOURCE_WIDTH * 4), from * SOURCE_WIDTH * 4);
    }
    results['small pictures for rewinding'] =
      samePicture(coarse(expected, SOURCE_WIDTH, rows), coarse(taken, SOURCE_WIDTH, rows)) === true;
  }
  // Phones store upright videos lying on their side, with a note to turn them.
  for (const rotation of [90, 180, 270]) {
    const [width, height] = rotation === 180 ? [640, 360] : [360, 640];
    const upright = new OffscreenCanvas(width, height);
    const ctx = upright.getContext('2d')!;
    ctx.fillStyle = '#2060c0';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#e0c030';
    ctx.fillRect(0, 0, width * 0.6, height * 0.45);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(width * 0.7, height * 0.5, width * 0.3, height * 0.2);
    const lying = rotation === 180 ? new OffscreenCanvas(width, height) : new OffscreenCanvas(height, width);
    const turn = lying.getContext('2d')!;
    turn.translate(lying.width / 2, lying.height / 2);
    turn.rotate((-rotation * Math.PI) / 180);
    turn.drawImage(upright, -width / 2, -height / 2);
    const image = new VideoFrame(lying, { timestamp: 0 });
    chain.captureVideo(0, { image, width, height, rotation }, fitTo43(width, height, 'letterbox'));
    image.close();
    const flat = new OffscreenCanvas(SOURCE_WIDTH, rows).getContext('2d')!;
    drawFitted(flat, { element: upright, size: () => ({ width, height }), dispose() {} }, 'letterbox');
    const expected = coarse(flat.getImageData(0, 0, SOURCE_WIDTH, rows).data, SOURCE_WIDTH, rows);
    results[`decoded picture turned by ${rotation}`] = samePicture(expected, coarse(await chain.readPicture(), SOURCE_WIDTH, rows)) === true;
  }
  if (errors.length > 0) throw new Error(errors[0]);
  return results;
}

window.video = run();
