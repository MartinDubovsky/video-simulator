import './style.css';
import { SOURCE_HEIGHT, SOURCE_WIDTH, createSpeedChain } from './chain';
import type { SpeedChain } from './chain';
import { drawPattern } from './pattern';
import { drift, rate } from './report';

const TAPS = [31, 63, 127];
const SUSTAINED_TAPS = 63;
/** Small batches keep each piece of GPU work short, so the browser never aborts it. */
const BATCH = 5;

const query = new URLSearchParams(location.search);
/** Shorter runs for automated checks: ?frames=5&seconds=1 */
const FRAMES = Number(query.get('frames')) || 100;
const SECONDS = Number(query.get('seconds')) || 30;

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const start = element<HTMLButtonElement>('start');
const copy = element<HTMLButtonElement>('copy');
const status = element('status');
const rows = element('rows');
const screen = element<HTMLCanvasElement>('screen');

const pattern = document.createElement('canvas');
pattern.width = SOURCE_WIDTH;
pattern.height = SOURCE_HEIGHT;
const patternContext = pattern.getContext('2d')!;

let report: string[] = [];
let wasHidden = false;
/** Kept after a run, because destroying the device would blank the last picture. */
let lastDevice: GPUDevice | undefined;
document.addEventListener('visibilitychange', () => (wasHidden ||= document.hidden));

function addRow(label: string, value: string, note: string): void {
  const row = document.createElement('tr');
  for (const text of [label, value, note]) row.appendChild(document.createElement('td')).textContent = text;
  row.dataset.note = note;
  rows.append(row);
  report.push(`${label}: ${value} (${note})`);
}

async function runBatch(chain: SpeedChain, firstFrame: number): Promise<{ ms: number; frames: number }> {
  const begin = performance.now();
  for (let i = 0; i < BATCH; i++) {
    drawPattern(patternContext, firstFrame + i);
    chain.submit(pattern, firstFrame + i);
  }
  await chain.finished();
  return { ms: performance.now() - begin, frames: BATCH };
}

async function openDevice(): Promise<GPUDevice> {
  if (!navigator.gpu) {
    throw new Error('This browser has no WebGPU. Use Safari on iOS 26 or newer, or a current desktop Chrome or Edge.');
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU is present, but no graphics adapter is available.');
  const { vendor, architecture } = adapter.info;
  report.push(`GPU: ${[vendor, architecture].filter(Boolean).join(' ') || 'unknown'}`);
  return adapter.requestDevice();
}

async function run(): Promise<void> {
  report = [`video-simulator speed test, ${new Date().toISOString()}`, navigator.userAgent];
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

async function measure(device: GPUDevice): Promise<void> {
  const context = screen.getContext('webgpu')!;
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format });

  for (const taps of TAPS) {
    status.textContent = `Measuring filters with ${taps} taps…`;
    const chain = await createSpeedChain(device, context, format, taps);
    await runBatch(chain, 0); // warm-up
    let ms = 0;
    let frames = 0;
    while (frames < FRAMES) {
      const batch = await runBatch(chain, BATCH + frames);
      ms += batch.ms;
      frames += batch.frames;
    }
    addRow(`${taps} taps`, `${(ms / frames).toFixed(1)} ms`, rate(ms / frames));
    chain.destroy();
  }

  const chain = await createSpeedChain(device, context, format, SUSTAINED_TAPS);
  const batches: { ms: number; frames: number }[] = [];
  const begin = performance.now();
  while (performance.now() - begin < SECONDS * 1000 || batches.length === 0) {
    const left = Math.ceil(SECONDS - (performance.now() - begin) / 1000);
    status.textContent = `Full load, ${Math.max(0, left)} s left…`;
    batches.push(await runBatch(chain, batches.length * BATCH));
  }
  chain.destroy();
  const { start: first, end: last } = drift(batches);
  addRow(`${SECONDS} s full load`, `${first.toFixed(1)} → ${last.toFixed(1)} ms`, rate(last));

  if (wasHidden) report.push('Warning: the page was hidden during the test');
  status.textContent = wasHidden
    ? 'Done, but the page was in the background for a while. Please run it again.'
    : 'Done. Copy the results and send them back.';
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
