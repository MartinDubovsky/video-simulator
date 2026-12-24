import { createChain } from '../gpu/chain';
import { SoundTransmitter, blockLength } from '../signal/sound';
import { colorBars } from '../signal/picture';
import { PAL } from '../signal/standards';
import { previewPlan } from './clock';
import { defaults, toDisplay, toSettings } from './controls';
import type { Values } from './controls';
import { PRESETS, applyPreset } from './presets';
import { toCanvas } from './source';

export interface Measurement {
  name: string;
  /** Milliseconds per frame. A PAL frame lasts 40. */
  ms: number;
  /** GPU time of each stage where the browser can measure it. For the tape, one copy. */
  stages: Record<string, number>;
  /** Not one of the presets, but the most demanding settings. */
  extreme: boolean;
}

export type Verdict = 'smooth' | 'borderline' | 'drops frames';

const FRAME_MS = 40;
/** Video decoding, sound and the interface need their share too. */
const SAFE_MS = 30;

export const verdict = (ms: number): Verdict => (ms <= SAFE_MS ? 'smooth' : ms <= FRAME_MS ? 'borderline' : 'drops frames');

/** What the results mean for the person, in a sentence or two. */
export function advise(results: Measurement[]): string {
  const slow = (r: Measurement) => verdict(r.ms) !== 'smooth';
  const presets = results.filter((r) => !r.extreme);
  const troubled = presets.filter(slow);
  if (!results.some(slow)) return 'This device runs everything smoothly, even five tape copies on the air.';
  if (!troubled.length) {
    return 'This device runs all presets smoothly. Only extreme settings, such as five tape copies with both fields, may drop frames in the preview.';
  }
  if (troubled.length < presets.length) {
    return `This device is fine for lighter looks. These may drop frames in the preview: ${troubled.map((r) => r.name).join(', ')}. Sound and export are not affected.`;
  }
  return 'This device is too slow for a smooth preview. Pictures will be left out, but sound and export stay complete. Looks without VHS and TV channel work best.';
}

const LOOKS: { name: string; preset: string; extra?: Values; extreme?: boolean }[] = [
  { name: 'Clean', preset: 'Clean' },
  { name: 'Living room', preset: 'Living room' },
  { name: 'Rented tape', preset: 'Rented tape' },
  { name: 'Third copy', preset: 'Third copy' },
  { name: 'Pirate channel', preset: 'Pirate channel' },
  { name: 'Five copies on the air', preset: 'Pirate channel', extra: { generations: 5 }, extreme: true },
  {
    name: 'The same with both fields', preset: 'Pirate channel',
    extra: { generations: 5, scanMode: 'interlaced' }, extreme: true,
  },
];

const BATCH = 4;
const WIDTH = 1280;
const HEIGHT = 960;

/** Runs typical looks as fast as possible, each for a moment, exactly as the preview would compute them. */
export async function runBenchmark(options: {
  signal: AbortSignal;
  onProgress(name: string, share: number): void;
  /** Milliseconds per look. */
  duration?: number;
}): Promise<{ gpu: string; results: Measurement[] }> {
  const { signal, onProgress, duration = 1500 } = options;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No graphics adapter is available.');
  const canTime = adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({ requiredFeatures: canTime ? ['timestamp-query'] : [] });
  let problem: Error | undefined;
  device.addEventListener('uncapturederror', (e) => (problem = new Error(e.error.message)));
  void device.lost.then((info) => {
    if (info.reason !== 'destroyed') problem = new Error('The graphics processor stopped during the test.');
  });
  const { vendor, architecture } = adapter.info;

  try {
    const looks = LOOKS.map(({ name, preset, extra, extreme = false }) => {
      const values = { ...applyPreset(PRESETS.find((p) => p.name === preset)!, defaults()), ...extra };
      const display = toDisplay(values);
      const plan = previewPlan({ motion: 'film', scan: display.scan, probing: false, fast: false });
      return { name, extreme, plan, display, settings: toSettings(values, PAL) };
    });
    const chain = await createChain(device, PAL, 'rgba8unorm', looks[0]!.settings);
    const target = device.createTexture({
      size: [WIDTH, HEIGHT], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const picture = toCanvas(colorBars(PAL));
    const transmitter = new SoundTransmitter(PAL);
    const results: Measurement[] = [];
    let frame = 0;
    for (const [i, look] of looks.entries()) {
      onProgress(look.name, i / looks.length);
      const batches: number[] = [];
      const begin = performance.now();
      do {
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        if (problem) throw problem;
        const start = performance.now();
        for (let k = 0; k < BATCH; k++, frame++) {
          chain.capture('both', picture);
          const phase = transmitter.modulate(new Float32Array(blockLength(PAL, frame)));
          chain.process(frame, look.settings, phase, look.plan.oneField);
          chain.show(target, look.plan.scan === 'off' ? 'woven' : 'first-field', look.display);
        }
        await device.queue.onSubmittedWorkDone();
        batches.push((performance.now() - start) / BATCH);
      } while (performance.now() - begin < duration || batches.length < 2);
      // Graphics chips speed up only under load, so the first half does not count.
      const settled = batches.slice(Math.floor(batches.length / 2)).sort((a, b) => a - b);
      results.push({
        name: look.name,
        extreme: look.extreme,
        ms: settled[Math.floor(settled.length / 2)]!,
        stages: await chain.readStageTimes(),
      });
    }
    return { gpu: [vendor, architecture].filter(Boolean).join(' ') || 'unknown', results };
  } finally {
    device.destroy();
  }
}

/** The results as text, for sending to someone. */
export function describe(gpu: string, results: Measurement[]): string {
  const lines = results.map((r) => {
    const stages = Object.entries(r.stages).map(([name, ms]) => `${name} ${ms.toFixed(1)}`).join(', ');
    return `${r.name}: ${r.ms.toFixed(1)} ms (${verdict(r.ms)})${stages && `; ${stages}`}`;
  });
  return [`video-simulator device test 3, ${new Date().toISOString()}`, navigator.userAgent, `GPU: ${gpu}`, ...lines].join('\n');
}
