import './style.css';
import { defaults, toDisplay, toSettings } from '../app/controls';
import { PRESETS, applyPreset } from '../app/presets';
import { toCanvas } from '../app/source';
import { createChain } from '../gpu/chain';
import type { Chain } from '../gpu/chain';
import { SoundTransmitter, blockLength } from '../signal/sound';
import { colorBars } from '../signal/picture';
import { PAL } from '../signal/standards';
import { drift, rate } from './report';

const query = new URLSearchParams(location.search);
/** Shorter runs for automated checks: ?frames=2&seconds=1 */
const FRAMES = Number(query.get('frames')) || 60;
const SECONDS = Number(query.get('seconds')) || 20;
/** Small batches keep each piece of GPU work short, so the browser never aborts it. */
const BATCH = Math.min(4, FRAMES);

/** From the lightest to the heaviest use of the real signal chain. */
const SCENARIOS: { name: string; preset: string; extra?: Record<string, number | boolean> }[] = [
  { name: 'Clean', preset: 'Clean' },
  { name: 'Weak antenna', preset: 'Weak antenna' },
  { name: 'Rented tape', preset: 'Rented tape' },
  { name: 'Third copy', preset: 'Third copy' },
  { name: 'Pirate channel', preset: 'Pirate channel' },
  { name: 'Five copies, on air', preset: 'Pirate channel', extra: { generations: 5 } },
];
const SUSTAINED = 'Pirate channel';

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const start = element<HTMLButtonElement>('start');
const copy = element<HTMLButtonElement>('copy');
const status = element('status');
const rows = element('rows');
const screen = element<HTMLCanvasElement>('screen');
const picture = toCanvas(colorBars(PAL));

let report: string[] = [];
let wasHidden = false;
/** Kept after a run, because destroying the device would blank the last picture. */
let lastDevice: GPUDevice | undefined;
document.addEventListener('visibilitychange', () => (wasHidden ||= document.hidden));

function addRow(label: string, value: string, note: string, detail = ''): void {
  const row = document.createElement('tr');
  for (const text of [label, value, note]) row.appendChild(document.createElement('td')).textContent = text;
  row.dataset.note = note;
  rows.append(row);
  report.push(`${label}: ${value} (${note})${detail && `; ${detail}`}`);
}

async function openDevice(): Promise<GPUDevice> {
  if (!navigator.gpu) {
    throw new Error('This browser has no WebGPU. Use Safari on iOS 26 or newer, or a current desktop Chrome or Edge.');
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU is present, but no graphics adapter is available.');
  const { vendor, architecture } = adapter.info;
  report.push(`GPU: ${[vendor, architecture].filter(Boolean).join(' ') || 'unknown'}`);
  const canTime = adapter.features.has('timestamp-query');
  return adapter.requestDevice({ requiredFeatures: canTime ? ['timestamp-query'] : [] });
}

function prepare(name: string) {
  const { preset, extra } = SCENARIOS.find((s) => s.name === name)!;
  const values = { ...applyPreset(PRESETS.find((p) => p.name === preset)!, defaults()), ...extra };
  return { settings: toSettings(values, PAL), display: toDisplay(values) };
}

async function measure(device: GPUDevice): Promise<void> {
  const context = screen.getContext('webgpu')!;
  const format = navigator.gpu.getPreferredCanvasFormat();
  // As large as a phone or a window on a desktop shows it.
  screen.width = 1280;
  screen.height = 960;
  context.configure({ device, format });
  const transmitter = new SoundTransmitter(PAL);
  const chain: Chain = await createChain(device, PAL, format, prepare('Clean').settings);

  const runBatch = async ({ settings, display }: ReturnType<typeof prepare>, first: number) => {
    const begin = performance.now();
    for (let i = 0; i < BATCH; i++) {
      const frame = first + i;
      chain.capture('both', picture);
      chain.process(frame, settings, transmitter.modulate(new Float32Array(blockLength(PAL, frame))));
      chain.show(context.getCurrentTexture(), display.scan === 'off' ? 'woven' : 'first-field', display);
    }
    await device.queue.onSubmittedWorkDone();
    return { ms: performance.now() - begin, frames: BATCH };
  };

  for (const { name } of SCENARIOS) {
    status.textContent = `Measuring: ${name}…`;
    const scenario = prepare(name);
    await runBatch(scenario, 0); // warm-up
    let ms = 0;
    let frames = 0;
    while (frames < FRAMES) {
      const batch = await runBatch(scenario, BATCH + frames);
      ms += batch.ms;
      frames += batch.frames;
    }
    // For the tape this is the time of one copy.
    const stages = Object.entries(await chain.readStageTimes()).map(([stage, t]) => `${stage} ${t.toFixed(1)}`);
    addRow(name, `${(ms / frames).toFixed(1)} ms`, rate(ms / frames), stages.join(', '));
  }

  const batches: { ms: number; frames: number }[] = [];
  const begin = performance.now();
  const scenario = prepare(SUSTAINED);
  while (performance.now() - begin < SECONDS * 1000 || batches.length === 0) {
    const left = Math.ceil(SECONDS - (performance.now() - begin) / 1000);
    status.textContent = `Full load, ${Math.max(0, left)} s left…`;
    batches.push(await runBatch(scenario, batches.length * BATCH));
  }
  const { start: first, end: last } = drift(batches);
  addRow(`${SECONDS} s ${SUSTAINED}`, `${first.toFixed(1)} → ${last.toFixed(1)} ms`, rate(last));

  if (wasHidden) report.push('Warning: the page was hidden during the test');
  status.textContent = wasHidden
    ? 'Done, but the page was in the background for a while. Please run it again.'
    : 'Done. Copy the results and send them back.';
}

async function run(): Promise<void> {
  report = [`video-simulator speed test 2, ${new Date().toISOString()}`, navigator.userAgent];
  rows.replaceChildren();
  wasHidden = false;
  lastDevice?.destroy();
  const device = (lastDevice = await openDevice());
  const failed = new Promise<never>((_, reject) => {
    device.addEventListener('uncapturederror', (e) => reject(new Error(e.error.message)));
    void device.lost.then((info) => {
      if (info.reason !== 'destroyed') reject(new Error(`The GPU was lost: ${info.message || 'no details'}`));
    });
  });
  // The race below reports the error; this only prevents an "unhandled rejection" warning.
  failed.catch(() => {});
  await Promise.race([failed, measure(device)]);
}

start.addEventListener('click', async () => {
  start.disabled = true;
  copy.hidden = true;
  status.classList.remove('error');
  status.textContent = 'Starting…';
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report.push(`Error: ${message}`);
    status.classList.add('error');
    status.textContent = message;
  }
  start.textContent = 'Run again';
  start.disabled = false;
  copy.hidden = false;
});

copy.addEventListener('click', async () => {
  const text = report.join('\n');
  try {
    await navigator.clipboard.writeText(text);
    copy.textContent = 'Copied';
    setTimeout(() => (copy.textContent = 'Copy results'), 1500);
  } catch {
    window.prompt('Copy the results:', text);
  }
});
