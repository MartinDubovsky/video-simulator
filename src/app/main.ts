import './style.css';
import type { Chain, ProbePoint } from '../gpu/chain';
import { MIN_STEPS } from '../gpu/beam';
import { complexSpectrum, spectrum } from '../probes/analysis';
import { drawCarrier, drawLine, drawSpectrum, drawVectors } from '../probes/draw';
import { colorBars, frequencySweep, zonePlate } from '../signal/picture';
import { circleCard, smpteBars } from '../signal/test-cards';
import { NTSC, PAL, lineStart } from '../signal/standards';
import type { Standard } from '../signal/standards';
import { rasterWindow } from '../signal/window';
import { AudioStore } from './audio-store';
import { advise, describe, runBenchmark, verdict } from './benchmark';
import type { Measurement } from './benchmark';
import { BLOCKS, activeStages, toDisplay, toOsd, toSettings } from './controls';
import type { Block, Control, Values } from './controls';
import { Deck } from './deck';
import type { DeckMode } from './deck';
import { exportVideo } from './exporter';
import { exportLayout, maskAdvice } from './export-size';
import type { ExportSize } from './export-size';
import { glassSize } from '../gpu/tube';
import { Fullscreen } from './fullscreen';
import { CHAIN, HELP } from './help';
import { LiveSound } from './live-sound';
import { Player } from './player';
import type { PlayerOptions, PlayerStats } from './player';
import type { VideoStats } from './video-meter';
import { PRESETS, applyPreset, isActive, mergeStored, presetValues, recall, remember } from './presets';
import type { Preset } from './presets';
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
const pointSelect = get<HTMLSelectElement>('point');

const PATTERNS = { bars: colorBars, smpte: smpteBars, circle: circleCard, sweep: frequencySweep, rings: zonePlate };
type PatternName = keyof typeof PATTERNS;
const DEFAULT_PATTERN: PatternName = 'circle';
type Probe = 'none' | 'line' | 'spectrum' | 'vectors';

let values: Values = mergeStored(recall('settings', null));
let source: Source | undefined;
let pattern: PatternName | undefined = DEFAULT_PATTERN;
let probe: Probe = 'line';
let point: ProbePoint = 'cable';
let player: Player | undefined;
/** The opened video file. Patterns and photos have none. */
let videoFile: File | undefined;
let audio: AudioStore | undefined;
/** The GPU is busy with an export or the device test. */
let busy = false;
const sound = new LiveSound();
const deck = new Deck();

const standard = (): Standard => (values.std === 'NTSC' ? NTSC : PAL);
const options = (): PlayerOptions => ({
  std: standard(),
  settings: toSettings(values, standard()),
  // Nothing moves in a photo or a pattern, so one picture per frame is enough.
  motion: values.motion === 'video' && source?.video ? 'video' : 'film',
  follow: values.pace !== 'exact',
  beam: values['beam.on'] === true ? Number(values.beamPct) / 100 : 0,
  softBeam: values.beamEdge === 'soft',
  fit: values.fit === 'letterbox' ? 'letterbox' : 'crop',
  display: toDisplay(values),
  osd: toOsd(values),
  quality: values.quality === 'fast' || values.quality === 'exact' ? values.quality : 'auto',
  probing: probe !== 'none',
});

function say(text: string): void {
  message.textContent = text;
  message.hidden = !text;
}

// ---- Source ----

function setSource(next: Source, name?: PatternName, file?: File, store?: AudioStore): void {
  const previous = source;
  const oldAudio = audio;
  source = next;
  pattern = name;
  videoFile = file;
  audio = store;
  deck.load(next.video, next.feed);
  player?.setSource(next);
  player?.update(options());
  sound.setMedia(store, next.video && deck);
  previous?.dispose();
  oldAudio?.dispose();
  document.querySelectorAll<HTMLButtonElement>('[data-pattern]').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.pattern === name)));
}

const usePattern = (name: PatternName) => setSource(patternSource(PATTERNS[name](standard())), name);

async function setPlaying(on: boolean): Promise<void> {
  try {
    await deck.setRunning(on);
  } catch {
    say('Tap Play to start the video.');
    on = false;
    await deck.setRunning(false);
  }
  player?.setPlaying(on);
  for (const button of [playButton, get('overlay-play')]) button.textContent = on ? 'Pause' : 'Play';
}

async function setSound(on: boolean): Promise<void> {
  if (on) {
    try {
      await sound.unlock();
    } catch {
      say('Sound could not be started.');
      on = false;
    }
  }
  sound.enabled = on;
  muteButton.setAttribute('aria-pressed', String(on));
  for (const button of [muteButton, get('overlay-sound')]) button.textContent = on ? 'Sound on' : 'Sound off';
}

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  fileInput.value = ''; // lets the same file be chosen again
  if (!file) return;
  say('Opening…');
  // Started here, while the browser still counts this as an action of the user.
  const soundReady = file.type.startsWith('image/') ? undefined : setSound(true);
  // The video element is shared, so an old video has to go before a new one loads.
  if (source?.video) usePattern(DEFAULT_PATTERN);
  try {
    const next = await fileSource(file, video);
    let note = '';
    let store: AudioStore | undefined;
    if (next.video) {
      const opened = await AudioStore.open(file);
      store = opened.store;
      if (!store && !opened.silent) note = 'This browser cannot decode the sound of this video.';
      await store?.prepare(0);
    }
    setSource(next, undefined, next.video && file, store);
    say(note);
    await soundReady;
    await setPlaying(true);
  } catch (e) {
    say(e instanceof Error ? e.message : String(e));
    if (!pattern) usePattern(DEFAULT_PATTERN);
  }
});
video.addEventListener('seeked', () => player?.refresh());
playButton.addEventListener('click', () => {
  say('');
  void setPlaying(!player?.playing);
});
muteButton.addEventListener('click', () => void setSound(!sound.enabled));
document.querySelectorAll<HTMLButtonElement>('[data-pattern]').forEach((button) =>
  button.addEventListener('click', () => {
    say('');
    usePattern(button.dataset.pattern as PatternName);
  }));

let resume = false;
document.addEventListener('visibilitychange', () => {
  if (busy) return;
  if (document.hidden) {
    resume = player?.playing ?? false;
    void setPlaying(false);
  } else if (resume) {
    void setPlaying(true);
  }
});

// ---- Video recorder ----

const showDeck = (mode: DeckMode) => document.querySelectorAll<HTMLElement>('[data-deck]').forEach((button) => {
  const active = button.dataset.deck === mode;
  button.setAttribute('aria-pressed', String(active));
  // The speed of a search stands on its button.
  if (active && Math.abs(deck.rate) > 1) button.dataset.speed = `${Math.abs(deck.rate)}×`;
  else delete button.dataset.speed;
});
deck.onChange = (mode) => {
  showDeck(mode);
  player?.refresh();
};
showDeck(deck.mode);
document.querySelectorAll<HTMLElement>('[data-deck]').forEach((button) =>
  button.addEventListener('click', async () => {
    const mode = button.dataset.deck as DeckMode;
    try {
      await deck.press(mode);
      if (!player?.playing) await setPlaying(true);
    } catch {
      say('The browser could not change the speed of this video.');
    }
  }));

// ---- Comparison ----

let held = false;
let pinned = false;
const compare = () => {
  player?.setComparing(held || pinned);
  sound.original = held || pinned;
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

// ---- Full screen ----

const fullscreen = new Fullscreen(screen.parentElement!, (active) =>
  (active ? get('exit-fullscreen') : get('enter-fullscreen')).focus({ preventScroll: true }));
get('enter-fullscreen').addEventListener('click', () => void fullscreen.toggle());
get('exit-fullscreen').addEventListener('click', () => void fullscreen.toggle());
get('overlay-play').addEventListener('click', () => playButton.click());
get('overlay-sound').addEventListener('click', () => muteButton.click());
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (e.key === 'Escape' && fullscreen.active) void fullscreen.toggle();
  // Typing a preset name must not switch anything.
  if (e.key.toLowerCase() === 'f' && !(e.target as Element).matches('input[type=text], select') && !help.open) void fullscreen.toggle();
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
  applyValues();
  if (id === 'beam.on') explainBeam();
}

/** Says why nothing changes on a slow screen. */
function explainBeam(): void {
  const { screenRate = 0, steps = 0 } = player?.stats ?? {};
  const slow = values['beam.on'] === true && steps > 0 && steps < MIN_STEPS;
  say(slow ? `The moving beam needs a screen with at least 100 Hz. The browser draws at ${screenRate.toFixed(0)} Hz here.` : '');
}

let lastOsd: string | undefined = JSON.stringify(toOsd(values));

function applyValues(): void {
  sound.tone = values['tone.on'] === true;
  deck.topRate = Number(values.topSearch);
  // Without a tape there is nothing to operate.
  if (values['tape.on'] !== true) void deck.set('play').catch(() => {});
  const osd = JSON.stringify(toOsd(values));
  if (osd !== lastOsd) {
    lastOsd = osd;
    deck.touch();
  }
  player?.update(options());
  updateVisibility();
  remember('settings', values);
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

/** Signal, method and effect of one block, from help.ts. */
function explanation(id: string): HTMLElement {
  const list = document.createElement('dl');
  const { signal, how, see } = HELP[id]!;
  for (const [term, text] of [['Signal', signal], ['Simulation', how], ['Look for', see]] as const) {
    list.append(
      Object.assign(document.createElement('dt'), { textContent: term }),
      Object.assign(document.createElement('dd'), { textContent: text }),
    );
  }
  return list;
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
  if (HELP[block.id]) {
    const details = document.createElement('details');
    details.append(Object.assign(document.createElement('summary'), { textContent: 'How it works' }), explanation(block.id));
    element.append(details);
  }
  return element;
}

function renderControls(): void {
  document.querySelectorAll<HTMLElement>('[data-section]').forEach((panel) => {
    panel.querySelector('.blocks')?.replaceChildren(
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
  for (const [tab, on] of [
    ['tape', values['tape.on'] === true],
    ['impairments', BLOCKS.some((b) => b.section === 'impairments' && values[`${b.id}.on`] === true)],
    ['channel', values['channel.on'] === true],
    ['tube', BLOCKS.some((b) => b.section === 'tube' && values[`${b.id}.on`] === true)],
  ] as const) document.querySelector(`[data-tab=${tab}]`)!.classList.toggle('active', on);
  // Points behind a stage that is switched off show the same as the one before.
  for (const [value, on] of [['tape', values['tape.on']], ['antenna', values['channel.on']], ['receiver', values['channel.on']]] as const) {
    pointSelect.querySelector<HTMLOptionElement>(`[value=${value}]`)!.disabled = on !== true;
  }
  if (pointSelect.selectedOptions[0]?.disabled) {
    pointSelect.value = 'cable';
    point = 'cable';
  }
  document.body.classList.toggle('taped', values['tape.on'] === true);
  const stages = activeStages(values);
  get('in-use').querySelector('p')!.textContent =
    stages.length ? `In use: ${stages.join(' · ')}` : 'In use: nothing, the signal is clean';
  document.querySelectorAll<HTMLElement>('.card').forEach((card) => {
    const preset = cards.get(card);
    if (preset) card.firstElementChild!.setAttribute('aria-pressed', String(isActive(preset, values)));
  });
  lineInput.max = String(standard().activeRows - 1);
  const { aspect } = rasterWindow(standard(), toDisplay(values));
  document.querySelector<HTMLElement>('.view')!.style.setProperty('--aspect', String(aspect));
  updateLine();
  showExportAdvice();
}

function selectTab(section: string): void {
  const wide = innerWidth >= 900;
  // On a desktop all sections are open, so a tab is a shortcut to its place.
  if (wide) document.querySelector(`[data-section="${section}"]`)?.scrollIntoView();
  else document.querySelector('.sections')!.scrollTop = 0;
  document.querySelectorAll<HTMLElement>('[data-section]').forEach((p) =>
    p.classList.toggle('current', p.dataset.section === section));
  document.querySelectorAll<HTMLElement>('[data-tab]').forEach((t) =>
    t.setAttribute('aria-pressed', String(t.dataset.tab === section)));
}
document.querySelectorAll<HTMLElement>('[data-tab]').forEach((tab) =>
  tab.addEventListener('click', () => selectTab(tab.dataset.tab!)));

function usePreset(preset: Preset): void {
  values = applyPreset(preset, values);
  renderControls();
  applyValues();
}

get('reset').addEventListener('click', () => usePreset(PRESETS[0]!));

// ---- Presets and mode ----

/** Which preset a card on the page stands for. */
const cards = new WeakMap<HTMLElement, Preset>();
let own: Preset[] = recall<Preset[]>('presets', []);

function presetCard(preset: Preset, onDelete?: () => void): HTMLElement {
  const card = document.createElement('div');
  card.className = 'card';
  cards.set(card, preset);
  const use = document.createElement('button');
  use.type = 'button';
  use.append(
    Object.assign(document.createElement('strong'), { textContent: preset.name }),
    Object.assign(document.createElement('span'), { textContent: preset.note }),
  );
  use.addEventListener('click', () => usePreset(preset));
  card.append(use);
  if (onDelete) {
    const remove = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Delete', className: 'delete' });
    remove.setAttribute('aria-label', `Delete ${preset.name}`);
    remove.addEventListener('click', onDelete);
    card.append(remove);
  }
  return card;
}

function renderPresets(): void {
  get('presets').replaceChildren(...PRESETS.map((p) => presetCard(p)));
  get('own-presets').replaceChildren(...own.map((p) => presetCard(p, () => {
    own = own.filter((other) => other !== p);
    remember('presets', own);
    renderPresets();
  })));
  updateVisibility();
}

get<HTMLFormElement>('save-preset').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = get<HTMLInputElement>('preset-name');
  const name = input.value.trim();
  if (!name) return;
  own = [...own.filter((p) => p.name !== name), { name, note: '', values: presetValues(values) }];
  remember('presets', own);
  input.value = '';
  input.blur();
  renderPresets();
});

get('open-lab').addEventListener('click', () => {
  document.querySelector<HTMLInputElement>('input[name=mode][value=lab]')!.checked = true;
  setMode('lab');
  // Straight to the stage that does the most.
  selectTab(values['tape.on'] ? 'tape' : values['channel.on'] ? 'channel' : 'impairments');
});

function setMode(mode: string): void {
  document.body.dataset.mode = mode;
  remember('mode', mode);
  const current = document.querySelector<HTMLElement>('[data-tab][aria-pressed=true]');
  if (!current || (mode === 'studio' && 'lab' in current.dataset)) selectTab('presets');
  selectProbe();
}
document.querySelectorAll<HTMLInputElement>('input[name=mode]').forEach((i) =>
  i.addEventListener('change', () => setMode(i.value)));

// ---- Export ----

const exportButton = get<HTMLButtonElement>('export');
const exportSave = get<HTMLButtonElement>('export-save');
const exportSize = get<HTMLSelectElement>('export-size');
let abort: AbortController | undefined;
let finished: File | undefined;

/** Tells whether the mask survives in the chosen size. */
function showExportAdvice(): void {
  const display = toDisplay(values);
  const { tube } = display;
  const { aspect } = rasterWindow(standard(), display);
  const glassWidth = (size: ExportSize) => {
    const { picture, height } = exportLayout(size, aspect);
    return glassSize(tube, { width: picture, height }).width;
  };
  const advice = tube.mask === 'none' ? undefined
    : maskAdvice(glassWidth(exportSize.value as ExportSize), tube.triads, glassWidth('2880'));
  get('export-advice').textContent = advice ?? '';
  get('export-advice').hidden = !advice;
}
exportSize.addEventListener('change', showExportAdvice);

exportButton.addEventListener('click', async () => {
  if (!source || !player) return;
  const error = get('export-error');
  const length = Number(get<HTMLSelectElement>('export-length').value);
  error.hidden = true;
  exportSave.hidden = true;
  finished = undefined;
  if (!videoFile && !Number.isFinite(length)) {
    error.textContent = 'A photo or a pattern has no length of its own. Choose 10 or 30 seconds.';
    error.hidden = false;
    return;
  }
  busy = true;
  abort = new AbortController();
  exportButton.hidden = true;
  get('export-progress').hidden = false;
  get('export-status').textContent = 'Preparing…';
  await setPlaying(false);
  player.suspend();
  const begin = performance.now();
  try {
    const blob = await exportVideo({
      options: options(),
      file: videoFile,
      source,
      tone: sound.tone,
      length,
      size: exportSize.value as ExportSize,
      signal: abort.signal,
      onProgress(done, total) {
        get<HTMLProgressElement>('export-bar').value = done / total;
        const left = ((performance.now() - begin) / 1000 / done) * (total - done);
        const time = left >= 90 ? `${Math.round(left / 60)} min` : `${Math.ceil(left)} s`;
        get('export-status').textContent = `${Math.floor((100 * done) / total)} %, about ${time} left`;
      },
    });
    const name = (videoFile?.name.replace(/\.[^.]*$/, '') ?? pattern ?? 'picture').replace(/[^\p{L}\p{N}._ -]/gu, '');
    finished = new File([blob], `${name}-${standard().name.toLowerCase()}.mp4`, { type: 'video/mp4' });
    exportSave.textContent = `Save video (${(blob.size / 1e6).toFixed(1)} MB)`;
    exportSave.hidden = false;
  } catch (e) {
    if (!(e instanceof DOMException && e.name === 'AbortError')) {
      error.textContent = `The export failed. ${e instanceof Error ? e.message : String(e)}`;
      error.hidden = false;
    }
  }
  busy = false;
  get('export-progress').hidden = true;
  exportButton.hidden = false;
  await player.resume();
});
get('export-cancel').addEventListener('click', () => abort?.abort());

exportSave.addEventListener('click', async () => {
  if (!finished) return;
  // On phones the share sheet offers "Save Video"; elsewhere a download is simpler.
  const phone = matchMedia('(pointer: coarse)').matches;
  if (phone && navigator.canShare?.({ files: [finished] })) {
    try {
      await navigator.share({ files: [finished] });
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(finished);
  Object.assign(document.createElement('a'), { href: url, download: finished.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
});

// ---- Performance ----

const benchmarkButton = get<HTMLButtonElement>('benchmark');
let benchmarkAbort: AbortController | undefined;
let benchmarkText = '';

function showBenchmark({ gpu, results }: { gpu: string; results: Measurement[] }): void {
  benchmarkText = describe(gpu, results);
  get('benchmark-results').querySelector('tbody')!.replaceChildren(...results.map((r) => {
    const row = document.createElement('tr');
    row.dataset.verdict = verdict(r.ms);
    for (const text of [r.name, `${r.ms.toFixed(1)} ms`, verdict(r.ms)]) {
      row.append(Object.assign(document.createElement('td'), { textContent: text }));
    }
    return row;
  }));
  get('benchmark-advice').textContent = advise(results);
  for (const id of ['benchmark-advice', 'benchmark-results', 'benchmark-note', 'benchmark-copy']) get(id).hidden = false;
  benchmarkButton.textContent = 'Test again';
}

benchmarkButton.addEventListener('click', async () => {
  if (!player || busy) return;
  const error = get('benchmark-error');
  error.hidden = true;
  busy = true;
  benchmarkAbort = new AbortController();
  benchmarkButton.hidden = true;
  get('benchmark-progress').hidden = false;
  const wasPlaying = player.playing;
  await setPlaying(false);
  player.suspend();
  try {
    const outcome = await runBenchmark({
      signal: benchmarkAbort.signal,
      onProgress(name, share) {
        get<HTMLProgressElement>('benchmark-bar').value = share;
        get('benchmark-status').textContent = name;
      },
    });
    showBenchmark(outcome);
    remember('benchmark', outcome);
  } catch (e) {
    if (!(e instanceof DOMException && e.name === 'AbortError')) {
      error.textContent = `The test failed. ${e instanceof Error ? e.message : String(e)}`;
      error.hidden = false;
    }
  }
  busy = false;
  get('benchmark-progress').hidden = true;
  benchmarkButton.hidden = false;
  await player.resume();
  await setPlaying(wasPlaying);
});
get('benchmark-cancel').addEventListener('click', () => benchmarkAbort?.abort());
get('benchmark-copy').addEventListener('click', async () => {
  const button = get('benchmark-copy');
  try {
    await navigator.clipboard.writeText(benchmarkText);
    button.textContent = 'Copied';
    setTimeout(() => (button.textContent = 'Copy details'), 1500);
  } catch {
    window.prompt('Copy the details:', benchmarkText);
  }
});

setInterval(() => {
  if (!player || busy) return;
  const line = get('live-rate');
  const load = get<HTMLMeterElement>('live-load');
  if (!player.playing) {
    line.textContent = 'Not playing.';
    load.value = 0;
    return;
  }
  const { rate, wanted, frameMs, fast, screenRate, steps, sweeps, longestMs } = player.stats;
  const v = player.meter.stats;
  get('video-rate').hidden = !v;
  if (v) get('video-rate').textContent = describeVideo(v);
  const share = (frameMs * wanted) / 1000;
  load.value = Math.min(1, share);
  line.textContent = `Now ${Math.min(rate, wanted).toFixed(0)} of ${wanted.toFixed(0)} frames/s, ${frameMs.toFixed(0)} ms per frame`
    + `${fast ? '. Preview is Fast.' : '.'}`
    + (sweeps ? ` The beam moves in ${steps.toFixed(1)} steps per field, ${sweeps.toFixed(0)} of ${screenRate.toFixed(0)} per second. The longest part of the work took ${longestMs.toFixed(1)} of ${(1000 / screenRate).toFixed(1)} ms.` : '');
}, 500);

/** One line about the video, which can be the slow part even if the simulation is fast. */
function describeVideo(v: VideoStats): string {
  const fileRate = source?.feed?.rate;
  const size = `Video ${v.width} × ${v.height}${fileRate ? ` with ${fileRate.toFixed(0)} pictures/s` : ''}`;
  if (v.own && v.used !== undefined) {
    return `${size}: ${v.used.toFixed(0)} different pictures/s are used, decoded by the app, ${v.direct ? 'straight to the GPU' : 'through a canvas'}.`;
  }
  const way = v.direct ? 'straight to the GPU' : 'through a canvas';
  if (v.delivered === undefined || v.used === undefined) return `${size}, ${way}.`;
  return `${size}: the browser delivers ${v.delivered.toFixed(0)} new pictures/s, ${v.used.toFixed(0)} are used, ${way}.`;
}

get('copy-status').addEventListener('click', async () => {
  if (!player) return;
  const { rate, wanted, frameMs, fast, screenRate, steps, sweeps, longestMs } = player.stats;
  const v = player.meter.stats;
  const text = [
    `video-simulator status, ${new Date().toISOString()}`,
    navigator.userAgent,
    `Playing: ${player.playing}, recorder: ${deck.mode}, stages: ${activeStages(values).join(', ') || 'none'}`,
    `${rate.toFixed(1)} of ${wanted.toFixed(1)} frames/s, ${frameMs.toFixed(1)} ms per frame${fast ? ', fast' : ''}`,
    v ? `${describeVideo(v)} ${v.takeMs.toFixed(1)} ms each.` : 'No video.',
    `Screen ${innerWidth} × ${innerHeight} at ${devicePixelRatio}, ${screenRate.toFixed(1)} Hz`,
    `Moving beam: ${sweeps ? `${steps.toFixed(2)} steps per field, ${sweeps.toFixed(1)} per second, longest part ${longestMs.toFixed(1)} of ${(1000 / screenRate).toFixed(1)} ms, edge ${values.beamEdge}` : 'off'}`,
    `${standard().name}, fields ${options().motion}, ${(wanted * 2).toFixed(1)} per second, scanlines ${options().display.scan}, drawn ${player.drawnSize.width} × ${player.drawnSize.height}`,
  ].join('\n');
  const button = get('copy-status');
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
    setTimeout(() => (button.textContent = 'Copy current status'), 1500);
  } catch {
    window.prompt('Copy the status:', text);
  }
});

function onSlow({ rate, wanted, fast }: PlayerStats): void {
  const numbers = `${rate.toFixed(0)} of ${wanted.toFixed(0)} frames/s`;
  const text = !fast
    ? `This device cannot keep up (${numbers}). Try preview quality Fast.`
    : values.quality === 'auto' && !player!.stalled
      ? `This device could not keep up (${numbers}), so the preview now computes one field. Export stays exact.`
      : `This device cannot keep up (${numbers}). Fewer tape copies help most. Sound and export are not affected.`;
  say(text);
  setTimeout(() => {
    if (message.textContent === text) say('');
  }, 8000);
}

// ---- Help ----

const help = get<HTMLDialogElement>('help');

function renderHelp(): void {
  get('help-chain').replaceChildren(...CHAIN.map((stage) => {
    const item = document.createElement('li');
    const add = (tag: string, text: string, className = '') =>
      item.append(Object.assign(document.createElement(tag), { textContent: text, className }));
    add('strong', stage.name);
    add('span', stage.text);
    add('span', `→ ${stage.output}`, 'output');
    if (stage.probe) add('span', `Probe: ${stage.probe}`, 'where');
    return item;
  }));
  const titles = { source: 'Source', encoder: 'Encoder', tape: 'VHS', impairments: 'Impairments', channel: 'TV channel', decoder: 'Decoder', display: 'Display', tube: 'CRT' };
  get('help-entries').replaceChildren(...Object.entries(titles).flatMap(([section, title]) => {
    const blocks = BLOCKS.filter((b) => b.section === section && HELP[b.id]);
    return [
      Object.assign(document.createElement('h4'), { textContent: title }),
      ...blocks.map((b) => {
        const details = document.createElement('details');
        details.classList.toggle('active', section !== 'decoder' && values[`${b.id}.on`] === true);
        details.append(Object.assign(document.createElement('summary'), { textContent: b.title }), explanation(b.id));
        return details;
      }),
    ];
  }));
}

document.querySelectorAll('.open-help').forEach((button) => button.addEventListener('click', () => {
  renderHelp();
  help.showModal();
}));
get('close-help').addEventListener('click', () => help.close());
help.addEventListener('click', (e) => {
  if (e.target === help) help.close(); // the dimmed area around it
});

// ---- Probes ----

function updateLine(): void {
  const row = Math.min(lineInput.valueAsNumber, standard().activeRows - 1);
  lineOutput.textContent = String(row);
  const display = toDisplay(values);
  const { row0, row1 } = rasterWindow(standard(), display);
  // The border around the glass makes the picture smaller.
  const share = 0.5 + ((row + 0.5 - row0) / (row1 - row0) - 0.5) / (1 + display.tube.border);
  lineMarker.style.top = `${share * 100}%`;
  lineMarker.hidden = probe !== 'line' || row < row0 || row >= row1;
}

function selectProbe(): void {
  const chosen = document.querySelector<HTMLInputElement>('input[name=probe]:checked')!.value as Probe;
  probe = document.body.dataset.mode === 'studio' ? 'none' : chosen;
  point = pointSelect.value as ProbePoint;
  probePanel.hidden = probe === 'none';
  probePanel.dataset.probe = probe;
  document.querySelector('.view')!.classList.toggle('probing', probe !== 'none');
  // The vectorscope needs decoded colour, so it has no choice of a point.
  get('points').hidden = probe === 'vectors' || probe === 'none';
  updateLine();
  player?.update(options());
}
document.querySelectorAll('input[name=probe]').forEach((i) => i.addEventListener('change', selectProbe));
pointSelect.addEventListener('change', selectProbe);
lineInput.addEventListener('input', () => {
  updateLine();
  player?.refresh();
});

const PROBE_INTERVAL_MS = 80;
let probing = false;
let again = false;
let lastProbe = 0;

/** Line of the frame that carries a picture row. */
const rowLine = (std: Standard, row: number) =>
  std.firstLine[row % 2 === std.firstRow ? 0 : 1] + Math.floor(row / 2);

async function readProbe(chain: Chain): Promise<void> {
  const { std } = chain;
  const period = Math.ceil(std.samplesPerFrame / std.lines);
  const at = point;
  if (probe === 'line') {
    const start = lineStart(std, rowLine(std, Math.min(lineInput.valueAsNumber, std.activeRows - 1)));
    const [line] = await chain.readSignal(at, [{ start, length: period }]);
    if (at === 'antenna') drawCarrier(probeCanvas, std, line!);
    else drawLine(probeCanvas, std, line!, at === 'decoder');
  } else if (probe === 'spectrum') {
    const [part] = await chain.readSignal(at, [{ start: lineStart(std, 60), length: 65_536 }]);
    const half = std.sampleRate / 2e6;
    const color = std.subcarrier / 1e6;
    if (at === 'antenna') {
      const tone = std.name === 'PAL' ? Number(values.palSound) : 4.5;
      drawSpectrum(probeCanvas, complexSpectrum(part!), {
        from: -half, to: half, min: -2, max: Math.min(8, half),
        marks: [{ mhz: 0, name: 'vision' }, { mhz: color, name: 'colour' }, { mhz: tone, name: 'sound' }],
      });
    } else {
      const signal = at === 'decoder' ? part!.filter((_, i) => i % 4 === 0) : part!;
      drawSpectrum(probeCanvas, spectrum(signal), {
        from: 0, to: half, min: 0, max: Math.min(8, half), marks: [{ mhz: color, name: 'subcarrier' }],
      });
    }
  } else if (probe === 'vectors') {
    const step = Math.floor(std.activeRows / 24);
    const ranges = Array.from({ length: 24 }, (_, i) => ({
      start: Math.floor(lineStart(std, rowLine(std, i * step)) + std.activeStart),
      length: Math.floor(std.activeSamples),
    }));
    drawVectors(probeCanvas, await chain.readSignal('decoder', ranges));
  }
  const timing = await chain.readTiming();
  readout.textContent = [
    timing.verticalLock ? 'Sync locked' : 'Sync lost',
    timing.color ? 'colour on' : 'colour off',
    `gain ${timing.gain.toFixed(2)}×`,
    ...(sound.stereo === undefined ? [] : [sound.stereo ? 'stereo' : 'mono']),
    player?.playing ? `${Math.min(player.stats.rate, std.frameRate).toFixed(0)} frames/s` : 'frozen',
  ].join(' · ');
}

function onFrame(chain: Chain): void {
  const now = performance.now();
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
  deck.topRate = Number(values.topSearch);
  renderControls();
  renderPresets();
  const stored = recall<{ gpu: string; results: Measurement[] } | null>('benchmark', null);
  if (stored?.results?.length) showBenchmark(stored);
  if (innerWidth < 900) document.querySelector<HTMLInputElement>('input[name=probe][value=none]')!.checked = true;
  const mode = recall<string>('mode', 'lab') === 'studio' ? 'studio' : 'lab';
  document.querySelector<HTMLInputElement>(`input[name=mode][value=${mode}]`)!.checked = true;
  selectTab('presets');
  setMode(mode);
  if (location.hash === '#performance') selectTab('performance');
  void setSound(false);
  if (!navigator.gpu) {
    say('This browser has no WebGPU. Use Safari on iOS 26 or newer, or a current desktop Chrome or Edge.');
    return;
  }
  try {
    player = new Player(screen, deck, options());
    player.sound = sound;
    sound.tone = values['tone.on'] === true;
    player.onFrame = onFrame;
    player.onError = say;
    player.onSlow = onSlow;
    usePattern(DEFAULT_PATTERN);
    await player.start();
    await setPlaying(true);
  } catch (e) {
    say(e instanceof Error ? e.message : String(e));
  }
}
void start();

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('./sw.js').catch(() => {}); // the app also works without it
}
