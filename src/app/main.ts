import './style.css';
import type { Chain, ProbePoint } from '../gpu/chain';
import { spectrum } from '../probes/analysis';
import { drawLine, drawSpectrum, drawVectors } from '../probes/draw';
import { colorBars, frequencySweep, zonePlate } from '../signal/picture';
import { NTSC, PAL, lineStart } from '../signal/standards';
import type { Standard } from '../signal/standards';
import { rasterWindow } from '../signal/window';
import { BLOCKS, defaults, toDisplay, toSettings } from './controls';
import type { Block, Control, Section, Values } from './controls';
import { Player } from './player';
import type { PlayerOptions } from './player';
import { fileSource, patternSource } from './source';
import type { Source } from './source';

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const screen = get<HTMLCanvasElement>('screen');
const probeCanvas = get<HTMLCanvasElement>('probe');
const probePanel = get('probe-panel');
const lineMarker = get('line-marker');
const lineInput = get<HTMLInputElement>('probe-line');
const lineOutput = get('probe-line-value');
const message = get('message');
const playButton = get<HTMLButtonElement>('play');
const muteButton = get<HTMLButtonElement>('mute');
const compareButton = get<HTMLButtonElement>('compare');
const fileInput = get<HTMLInputElement>('file');
const video = get<HTMLVideoElement>('video');
const readout = get('readout');

const PATTERNS = { bars: colorBars, sweep: frequencySweep, rings: zonePlate };
type PatternName = keyof typeof PATTERNS;
type Probe = 'none' | 'line' | 'spectrum' | 'vectors';

let values: Values = defaults();
let source: Source | undefined;
let pattern: PatternName | undefined = 'bars';
let probe: Probe = 'line';
let point: ProbePoint = 'channel';
let player: Player | undefined;

const standard = (): Standard => (values.std === 'NTSC' ? NTSC : PAL);
const options = (): PlayerOptions => ({
  std: standard(),
  settings: toSettings(values, standard()),
  motion: values.motion === 'video' ? 'video' : 'film',
  fit: values.fit === 'letterbox' ? 'letterbox' : 'crop',
  display: toDisplay(values),
});

function say(text: string): void {
  message.textContent = text;
  message.hidden = !text;
}

// ---- Source ----

function setSource(next: Source, name?: PatternName): void {
  const previous = source;
  source = next;
  pattern = name;
  player?.setSource(next);
  previous?.dispose();
  muteButton.hidden = !next.video;
  document.querySelectorAll<HTMLButtonElement>('[data-pattern]').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.pattern === name)));
}

const usePattern = (name: PatternName) => setSource(patternSource(PATTERNS[name](standard())), name);

async function setPlaying(on: boolean): Promise<void> {
  if (on && source?.video) {
    try {
      await source.video.play();
    } catch {
      say('Tap Play to start the video.');
      on = false;
    }
  }
  if (!on) source?.video?.pause();
  player?.setPlaying(on);
  playButton.textContent = on ? 'Pause' : 'Play';
}

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  fileInput.value = ''; // lets the same file be chosen again
  if (!file) return;
  say('Opening…');
  // The video element is shared, so an old video has to go before a new one loads.
  if (source?.video) usePattern('bars');
  try {
    setSource(await fileSource(file, video));
    say('');
    await setPlaying(true);
  } catch (e) {
    say(e instanceof Error ? e.message : String(e));
    if (!pattern) usePattern('bars');
  }
});
video.addEventListener('seeked', () => player?.refresh());
playButton.addEventListener('click', () => {
  say('');
  void setPlaying(!player?.playing);
});
muteButton.addEventListener('click', () => {
  video.muted = !video.muted;
  muteButton.textContent = video.muted ? 'Sound off' : 'Sound on';
});
document.querySelectorAll<HTMLButtonElement>('[data-pattern]').forEach((button) =>
  button.addEventListener('click', () => {
    say('');
    usePattern(button.dataset.pattern as PatternName);
  }));

let resume = false;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    resume = player?.playing ?? false;
    void setPlaying(false);
  } else if (resume) {
    void setPlaying(true);
  }
});

// ---- Comparison ----

let held = false;
let pinned = false;
const compare = () => {
  player?.setComparing(held || pinned);
  screen.parentElement!.classList.toggle('original', held || pinned);
};
screen.addEventListener('pointerdown', (e) => {
  screen.setPointerCapture(e.pointerId);
  held = true;
  compare();
});
for (const type of ['pointerup', 'pointercancel'] as const) {
  screen.addEventListener(type, () => {
    held = false;
    compare();
  });
}
screen.addEventListener('contextmenu', (e) => e.preventDefault());
compareButton.addEventListener('click', () => {
  pinned = !pinned;
  compareButton.setAttribute('aria-pressed', String(pinned));
  compare();
});

// ---- Controls ----

const format = (c: Control, v: number) => {
  const decimals = (String('step' in c ? c.step : 1).split('.')[1] ?? '').length;
  const unit = 'unit' in c ? c.unit : '';
  return `${v.toFixed(decimals).replace('-', '−')}${unit && !'%°'.includes(unit) ? '\u00a0' : ''}${unit}`;
};

function change(id: string, value: Values[string]): void {
  const before = standard();
  values[id] = value;
  // Patterns are drawn for the number of lines of a standard.
  if (standard() !== before && pattern) usePattern(pattern);
  player?.update(options());
  updateVisibility();
}

function renderControl(c: Control): HTMLElement {
  const element = buildControl(c);
  element.dataset.control = c.id;
  return element;
}

function buildControl(c: Control): HTMLElement {
  if (c.kind === 'choice') {
    const box = document.createElement('div');
    box.className = 'segments';
    box.role = 'radiogroup';
    box.ariaLabel = c.label;
    for (const [value, label] of c.options) {
      const item = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = c.id;
      input.value = value;
      input.checked = values[c.id] === value;
      input.addEventListener('change', () => change(c.id, value));
      item.append(input, Object.assign(document.createElement('span'), { textContent: label }));
      box.append(item);
    }
    return box;
  }
  const row = document.createElement('label');
  row.className = 'range';
  const name = Object.assign(document.createElement('span'), { textContent: c.label });
  const output = document.createElement('output');
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(c.min);
  input.max = String(c.max);
  input.step = String(c.step);
  input.value = String(values[c.id]);
  const label = () => {
    output.textContent = format(c, input.valueAsNumber);
    input.setAttribute('aria-valuetext', output.textContent);
  };
  label();
  input.addEventListener('input', () => {
    label();
    change(c.id, input.valueAsNumber);
  });
  row.append(name, output, input);
  return row;
}

function renderBlock(block: Block): HTMLElement {
  const element = document.createElement('section');
  element.className = 'block';
  element.dataset.block = block.id;
  const title = Object.assign(document.createElement('h3'), { textContent: block.title });
  const help = Object.assign(document.createElement('p'), { textContent: block.help });
  const body = document.createElement('div');
  body.className = 'block-controls';
  body.append(...block.controls.map(renderControl));
  if (block.on === undefined) {
    element.append(title);
  } else {
    const header = document.createElement('label');
    header.className = 'switch';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.role = 'switch';
    input.checked = values[`${block.id}.on`] === true;
    input.addEventListener('change', () => change(`${block.id}.on`, input.checked));
    header.append(title, input);
    element.append(header);
  }
  element.append(help);
  if (block.controls.length) element.append(body);
  return element;
}

function renderControls(): void {
  document.querySelectorAll<HTMLElement>('[data-section]').forEach((panel) => {
    panel.querySelector('.blocks')!.replaceChildren(
      ...BLOCKS.filter((b) => b.section === panel.dataset.section).map(renderBlock));
  });
  updateVisibility();
}

function updateVisibility(): void {
  const applies = ({ when }: Block | Control) => !when || values[when[0]] === when[1];
  for (const block of BLOCKS) {
    const element = document.querySelector<HTMLElement>(`[data-block="${block.id}"]`)!;
    element.hidden = !applies(block);
    for (const c of block.controls) {
      element.querySelector<HTMLElement>(`[data-control="${c.id}"]`)!.hidden = !applies(c);
    }
    const controls = element.querySelector<HTMLElement>('.block-controls');
    if (controls && block.on !== undefined) controls.hidden = values[`${block.id}.on`] !== true;
  }
  const active = BLOCKS.filter((b) => b.section === 'impairments' && values[`${b.id}.on`] === true).length;
  get('active-count').textContent = active ? String(active) : '';
  lineInput.max = String(standard().activeRows - 1);
  const { aspect } = rasterWindow(standard(), toDisplay(values).area);
  document.querySelector<HTMLElement>('.view')!.style.setProperty('--aspect', String(aspect));
  updateLine();
}

function selectTab(section: Section): void {
  document.querySelectorAll<HTMLElement>('[data-section]').forEach((p) =>
    p.classList.toggle('current', p.dataset.section === section));
  document.querySelectorAll<HTMLElement>('[data-tab]').forEach((t) =>
    t.setAttribute('aria-pressed', String(t.dataset.tab === section)));
}
document.querySelectorAll<HTMLElement>('[data-tab]').forEach((tab) =>
  tab.addEventListener('click', () => selectTab(tab.dataset.tab as Section)));

get('reset').addEventListener('click', () => {
  const { std, motion, fit } = values;
  values = { ...defaults(), std: std!, motion: motion!, fit: fit! };
  renderControls();
  player?.update(options());
});

// ---- Probes ----

function updateLine(): void {
  const row = Math.min(lineInput.valueAsNumber, standard().activeRows - 1);
  lineOutput.textContent = String(row);
  const { row0, row1 } = rasterWindow(standard(), toDisplay(values).area);
  lineMarker.style.top = `${((row + 0.5 - row0) / (row1 - row0)) * 100}%`;
  lineMarker.hidden = probe !== 'line' || row < row0 || row >= row1;
}

function selectProbe(): void {
  probe = document.querySelector<HTMLInputElement>('input[name=probe]:checked')!.value as Probe;
  point = document.querySelector<HTMLInputElement>('input[name=point]:checked')!.value as ProbePoint;
  probePanel.hidden = probe === 'none';
  probePanel.dataset.probe = probe;
  document.querySelector('.view')!.classList.toggle('probing', probe !== 'none');
  // The vectorscope needs decoded colour, so it has no choice of a point.
  get('points').hidden = probe === 'vectors' || probe === 'none';
  updateLine();
  player?.refresh();
}
document.querySelectorAll('input[name=probe], input[name=point]').forEach((i) => i.addEventListener('change', selectProbe));
lineInput.addEventListener('input', () => {
  updateLine();
  player?.refresh();
});

const PROBE_INTERVAL_MS = 80;
let probing = false;
let again = false;
let lastProbe = 0;
let frames: number[] = [];

/** Line of the frame that carries a picture row. */
const rowLine = (std: Standard, row: number) =>
  std.firstLine[row % 2 === std.firstRow ? 0 : 1] + Math.floor(row / 2);

async function readProbe(chain: Chain): Promise<void> {
  const { std } = chain;
  const period = Math.ceil(std.samplesPerFrame / std.lines);
  if (probe === 'line') {
    const start = lineStart(std, rowLine(std, Math.min(lineInput.valueAsNumber, std.activeRows - 1)));
    const [line] = await chain.readSignal(point, [{ start, length: period }]);
    if (chain.std === standard()) drawLine(probeCanvas, std, line!, point === 'decoder');
  } else if (probe === 'spectrum') {
    const [part] = await chain.readSignal(point, [{ start: lineStart(std, 60), length: 65_536 }]);
    const signal = point === 'decoder' ? part!.filter((_, i) => i % 4 === 0) : part!;
    drawSpectrum(probeCanvas, std, spectrum(signal));
  } else if (probe === 'vectors') {
    const step = Math.floor(std.activeRows / 24);
    const ranges = Array.from({ length: 24 }, (_, i) => ({
      start: Math.floor(lineStart(std, rowLine(std, i * step)) + std.activeStart),
      length: Math.floor(std.activeSamples),
    }));
    drawVectors(probeCanvas, await chain.readSignal('decoder', ranges));
  }
  const timing = await chain.readTiming();
  const now = performance.now();
  frames = frames.filter((t) => now - t < 1000);
  readout.textContent = [
    timing.verticalLock ? 'Sync locked' : 'Sync lost',
    timing.color ? 'colour on' : 'colour off',
    `gain ${timing.gain.toFixed(2)}×`,
    player?.playing ? `${frames.length} frames/s` : 'frozen',
  ].join(' · ');
}

function onFrame(chain: Chain): void {
  const now = performance.now();
  frames.push(now);
  if (probing) {
    again = !player?.playing;
    return;
  }
  if (player?.playing && now - lastProbe < PROBE_INTERVAL_MS) return;
  lastProbe = now;
  probing = true;
  // A chain can be destroyed while its data is on the way; the next frame will do.
  readProbe(chain).catch(() => {}).finally(() => {
    probing = false;
    if (again) {
      again = false;
      player?.refresh();
    }
  });
}

// ---- Start ----

async function start(): Promise<void> {
  renderControls();
  selectTab('impairments');
  if (innerWidth < 900) document.querySelector<HTMLInputElement>('input[name=probe][value=none]')!.checked = true;
  selectProbe();
  if (!navigator.gpu) {
    say('This browser has no WebGPU. Use Safari on iOS 26 or newer, or a current desktop Chrome or Edge.');
    return;
  }
  try {
    player = new Player(screen, options());
    player.onFrame = onFrame;
    player.onError = say;
    usePattern('bars');
    await player.start();
    await setPlaying(true);
  } catch (e) {
    say(e instanceof Error ? e.message : String(e));
  }
}
void start();
