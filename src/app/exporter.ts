import {
  ALL_FORMATS, AudioBufferSource, BlobSource, Input, Mp4OutputFormat, Output,
  VideoSample, VideoSampleSink, VideoSampleSource, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec,
} from 'mediabunny';
import { createChain } from '../gpu/chain';
import type { View } from '../gpu/chain';
import { SOURCE_WIDTH } from '../signal/picture';
import { SOUND_RATE, blockLength, blockStart, silence } from '../signal/sound';
import { rasterWindow } from '../signal/window';
import { AudioStore, testTone } from './audio-store';
import { exportBitrate, exportLayout } from './export-size';
import type { ExportSize } from './export-size';
import { openExportFile } from './export-file';
import { Osd, osdText } from './osd';
import type { PlayerOptions } from './player';
import { SoundPipeline } from './sound-pipeline';
import { drawFitted, fitTo43 } from './source';
import type { FitMode, Source } from './source';

export interface ExportJob {
  options: PlayerOptions;
  /** The video file, or nothing for a photo or a pattern, which then comes from `source`. */
  file: File | undefined;
  source: Source;
  tone: boolean;
  /** Seconds; Infinity = the whole video. */
  length: number;
  size: ExportSize;
  onProgress(done: number, total: number): void;
  signal: AbortSignal;
}

function drawSample(ctx: CanvasRenderingContext2D, sample: VideoSample, mode: FitMode): void {
  const { width: W, height: H } = ctx.canvas;
  const w = sample.displayWidth;
  const h = sample.displayHeight;
  const { source: s, target: t } = fitTo43(w, h, mode);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';
  sample.draw(ctx, s.x * w, s.y * h, s.width * w, s.height * h, t.x * W, t.y * H, t.width * W, t.height * H);
}

/** Runs every frame through the chain, without hurry, and writes an MP4 file. */
export async function exportVideo(job: ExportJob): Promise<Blob> {
  const { options, signal } = job;
  const { std, display, osd } = options;
  // An export is one uninterrupted playback, with the display of the recorder if it is on.
  const settings = { ...options.settings, tape: { ...options.settings.tape, osd: osd !== undefined } };
  const recorder = new Osd();
  const { aspect } = rasterWindow(std, display);
  const layout = exportLayout(job.size, aspect);
  const { width, height } = layout;
  // Separate fields need twice as many pictures.
  const fields = options.motion === 'video' || display.scan === 'interlaced';
  const rate = std.frameRate * (fields ? 2 : 1);

  const bitrate = exportBitrate(layout, fields, display.tube.mask !== 'none');
  const videoCodec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width, height, bitrate });
  const audioCodec = await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: SOUND_RATE });
  if (!videoCodec) throw new Error(`This browser cannot create videos with ${width} × ${height} pixels. Try a smaller size.`);

  const input = job.file && new Input({ source: new BlobSource(job.file), formats: ALL_FORMATS });
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No graphics adapter is available.');
  const device = await adapter.requestDevice();
  let problem: Error | undefined;
  device.addEventListener('uncapturederror', (e) => (problem = new Error(e.error.message)));
  void device.lost.then((info) => {
    if (info.reason !== 'destroyed') problem = new Error('The graphics processor stopped during the export.');
  });
  const lock = await navigator.wakeLock?.request('screen').catch(() => undefined);
  const file = await openExportFile();
  const output = new Output({ format: new Mp4OutputFormat(), target: file.target });
  let audio: AudioStore | undefined;

  try {
    const track = await input?.getPrimaryVideoTrack();
    if (input && !(track && (await track.canDecode()))) throw new Error('This browser cannot decode the video for export.');
    audio = job.file && (await AudioStore.open(job.file)).store;
    const duration = track ? await track.computeDuration() : Infinity;
    const seconds = Math.min(job.length, duration);
    if (!Number.isFinite(seconds)) throw new Error('Choose a length for the export.');
    const total = Math.max(1, Math.floor(seconds * std.frameRate));

    const pictures = new VideoSampleSource({
      codec: videoCodec,
      bitrate,
      keyFrameInterval: 2,
    });
    output.addVideoTrack(pictures, { frameRate: rate });
    const sound = audioCodec ? new AudioBufferSource({ codec: audioCodec, bitrate: 160_000 }) : undefined;
    if (sound) output.addAudioTrack(sound);
    await output.start();

    const chain = await createChain(device, std, 'rgba8unorm', settings);
    const pipeline = new SoundPipeline(std);
    const target = device.createTexture({
      size: [layout.picture, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    /** The picture in the middle of a wider video. It starts out black. */
    const wide = layout.picture === width ? undefined : device.createTexture({
      size: [width, height], format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
    });
    const staging = device.createBuffer({
      size: width * height * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const canvas = document.createElement('canvas');
    canvas.width = SOURCE_WIDTH;
    canvas.height = std.activeRows;
    const stage = canvas.getContext('2d')!;

    const video = options.motion === 'video';
    const times = function* () {
      for (let f = 0; f < total; f++) {
        yield f / std.frameRate;
        if (video) yield (f + 0.5) / std.frameRate;
      }
    };
    const samples = track && new VideoSampleSink(track).samplesAtTimestamps(times());
    const nextPicture = async () => {
      if (!samples) return drawFitted(stage, job.source, options.fit);
      const { value } = await samples.next();
      // Before the first and after the last picture the previous one stays.
      if (value) {
        drawSample(stage, value, options.fit);
        value.close();
      }
    };

    let written = 0;
    const write = async (view: View) => {
      chain.show(target, view, display);
      const encoder = device.createCommandEncoder();
      if (wide) {
        encoder.copyTextureToTexture(
          { texture: target }, { texture: wide, origin: [(width - layout.picture) / 2, 0] }, [layout.picture, height]);
      }
      encoder.copyTextureToBuffer({ texture: wide ?? target }, { buffer: staging, bytesPerRow: width * 4 }, [width, height]);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const sample = new VideoSample(new Uint8Array(staging.getMappedRange().slice(0)), {
        format: 'RGBX', codedWidth: width, codedHeight: height, timestamp: written / rate, duration: 1 / rate,
      });
      staging.unmap();
      written++;
      await pictures.add(sample);
      sample.close();
    };

    for (let f = 0; f < total; f++) {
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (problem) throw problem;
      await nextPicture();
      chain.capture(video ? 0 : 'both', canvas);
      if (video) {
        await nextPicture();
        chain.capture(1, canvas);
      }

      const at = blockStart(std, f) / SOUND_RATE;
      const count = blockLength(std, f);
      await audio?.prepare(at, 1);
      const dry = audio?.read(at, count) ?? (job.tone && !job.file ? testTone(at, count) : silence(count));
      const { taped, phase } = pipeline.send(dry, settings);
      const shown = osd && recorder.render(std, osd, osdText(osd, 'play', at, at));
      if (shown) chain.setDisplay(shown);
      chain.process(f, settings, phase);
      const heard = phase ? pipeline.receive(await chain.readSound(f), count) : taped;
      if (sound) {
        const buffer = new AudioBuffer({ numberOfChannels: 2, length: count, sampleRate: SOUND_RATE });
        for (let c = 0; c < 2; c++) buffer.copyToChannel(heard[c as 0 | 1].map((v) => Math.max(-1, Math.min(1, v))), c);
        await sound.add(buffer);
      }

      if (fields) {
        await write('first-field');
        await write('second-field');
      } else {
        await write(display.scan === 'off' ? 'woven' : 'first-field');
      }
      job.onProgress(f + 1, total);
    }
    await samples?.return(undefined);
    await output.finalize();
    return await file.blob();
  } catch (e) {
    if (output.state !== 'finalized') await output.cancel().catch(() => {});
    await file.discard();
    throw e;
  } finally {
    audio?.dispose();
    input?.dispose();
    device.destroy();
    await lock?.release().catch(() => {});
  }
}
