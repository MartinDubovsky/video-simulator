import { LIGHT_SLOTS, createChain } from '../gpu/chain';
import type { Chain, DisplaySettings, MovingPicture, View } from '../gpu/chain';
import { needsTube } from '../gpu/tube';
import { MIN_STEPS } from '../gpu/beam';
import type { ChainSettings } from '../gpu/params';
import { SOURCE_WIDTH } from '../signal/picture';
import type { Standard } from '../signal/standards';
import { rasterWindow } from '../signal/window';
import type { Carriers } from '../signal/sound';
import { searchStrips } from '../signal/head-path';
import { FieldClock, planField, previewPlan } from './clock';
import type { PreviewPlan } from './clock';
import type { Deck } from './deck';
import { Osd, osdText } from './osd';
import type { OsdSettings } from './osd';
import { Pacer } from './pacer';
import { REWIND_SLOTS } from './rewinder';
import { SearchHistory } from './search-history';
import { drawFitted, fitTo43 } from './source';
import type { FitMode, Source } from './source';
import { coarse, samePicture } from './same-picture';
import type { Frame } from './video-feed';
import { VideoMeter } from './video-meter';

export interface PlayerOptions {
  std: Standard;
  settings: ChainSettings;
  motion: 'film' | 'video';
  fit: FitMode;
  display: DisplaySettings;
  /** Display of the video recorder, if it is switched on. */
  osd: OsdSettings | undefined;
  /** `auto` computes one field instead of two when the device cannot keep up, `fast` always. */
  quality: 'auto' | 'exact' | 'fast';
  /** Gives every field the same number of screen refreshes, even if they then come a little faster. */
  follow: boolean;
  /** How long the moving beam makes white shine, as a share of a field, or 0 without a visible beam. */
  beam: number;
  /** See `BeamStep`. */
  softBeam: boolean;
  /** A probe needs both fields. */
  probing: boolean;
}

export interface PlayerStats {
  /** Pictures in the last two seconds, per second, and how many the TV standard asks for. */
  rate: number;
  wanted: number;
  /** Time from handing a frame to the GPU until it is done, in milliseconds. */
  frameMs: number;
  fast: boolean;
  /** Refresh rate of the screen in Hz, 0 while unknown. */
  screenRate: number;
  /** Refreshes per field, and how many refreshes per second really show the moving beam; 0 without it. */
  steps: number;
  sweeps: number;
  /** Longest part of the work that had to fit between two refreshes, in milliseconds. */
  longestMs: number;
}

/** A finished field that waits for the beam. */
interface Exposed { slot: number; width: number; height: number }

/** At most this many frames may wait for the GPU; further ones are dropped. */
const MAX_PENDING = 2;
const MAX_RESTARTS = 3;
/** Limits the work on very large screens. */
const MAX_WIDTH = 3840;
/** The same on a device that is too slow for the exact preview. */
const FAST_WIDTH = 1920;
/** Below this share of the wanted rate, the device counts as too slow. */
const KEEPS_UP = 0.88;
const RATE_WINDOW_MS = 2000;
/** With the beam, a picture is shown this many fields after it was taken, so that there is time to compute it. */
const BEAM_DELAY = 2;
/** Longest gap in frames that the sound fills. */
const MAX_SOUND_GAP = 6;

/** Feeds the signal chain in step with the TV field rate and shows its output. */
export class Player {
  /** Called after a frame has been processed. */
  onFrame: (chain: Chain) => void = () => {};
  onError: (message: string) => void = () => {};
  /** Sound that travels with the picture. Only asked while time is running. */
  sound: {
    advance(std: Standard, frame: number, settings: ChainSettings): Carriers | undefined;
    finish(chain: Chain, frame: number, phase: Carriers | undefined): void;
  } | undefined;
  /** Called once when the device turns out too slow for the current settings. `fast` = with one field as well. */
  onSlow: (stats: PlayerStats) => void = () => {};
  comparing = false;

  /** Follows the pictures of the video on their way into the signal. */
  readonly meter = new VideoMeter();

  /** When to compare the direct way from video to GPU with the canvas. */
  private checkAt = 0;
  private readonly history = new SearchHistory();
  /** Pictures for rewinding, by their moment in the video, counted backwards. */
  private readonly reverse = new SearchHistory(REWIND_SLOTS);
  private rewinding = false;
  private readonly osd = new Osd();

  private device: GPUDevice | undefined;
  private context: GPUCanvasContext;
  private format: GPUTextureFormat = 'bgra8unorm';
  private chain: Chain | undefined;
  private building = false;
  private suspended = false;
  private restarts = 0;
  private source: Source | undefined;
  private readonly stage: CanvasRenderingContext2D;
  private running = false;
  private dirty = true;
  private readonly clock = new FieldClock();
  /** The device is too slow for more fields than the standard has. */
  private tight = false;
  /** Moment of the video that belongs to a field. */
  private moment = { time: 0, field: -1 };
  private field = -1;
  private captured = -1;
  private processed = -1;
  private pending = 0;
  private lastView: View = 'woven';
  /** Start of the sound, which keeps the exact time of the standard. */
  private soundEpoch = performance.now();
  private soundFrame = -1;
  private soundPhase: Carriers | undefined;
  /** Moments of the last pictures, and since when they count. */
  private times: number[] = [];
  private since = performance.now();
  /** Field that the beam draws now, or -1 before the first one. */
  private beamField = -1;
  /** Fields that the beam draws now and drew before. */
  private shown: { now: Exposed; before: Exposed } | undefined;
  /** Finished fields and when they are due. */
  private ready: { field: number; light: Exposed }[] = [];
  private readonly pacer = new Pacer();
  private partTimes: { at: number; ms: number }[] = [];
  /** How the picture of a source that does not move has been taken already. */
  private stillTaken = '';
  /** Moments of the last refreshes with the beam. */
  private sweeps: number[] = [];
  private frameMs = 0;
  private slow = false;
  private reported = false;
  /** Size of the canvas on screen, in device pixels. */
  private screenSize = { width: 0, height: 0 };

  constructor(private readonly canvas: HTMLCanvasElement, private readonly deck: Deck, private options: PlayerOptions) {
    this.context = canvas.getContext('webgpu') as GPUCanvasContext;
    this.stage = document.createElement('canvas').getContext('2d')!;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      const scale = window.devicePixelRatio || 1;
      // The exact number of pixels, or every line would be slightly blurred by another scaling. Not in Safari.
      const exact = entry!.devicePixelContentBoxSize?.[0];
      // Only a correction of the last pixel is believed: emulated screens report a wrong scale here.
      const fits = exact && Math.abs(exact.inlineSize - width * scale) < 2 && Math.abs(exact.blockSize - height * scale) < 2;
      this.screenSize = fits ? { width: exact.inlineSize, height: exact.blockSize }
        : { width: Math.round(width * scale), height: Math.round(height * scale) };
      if (this.chain && this.processed >= 0) this.show(this.lastView);
    });
    try {
      observer.observe(canvas, { box: 'device-pixel-content-box' });
    } catch {
      observer.observe(canvas);
    }
  }

  async start(): Promise<void> {
    await this.openDevice();
    requestAnimationFrame(this.tick);
  }

  /** Size of the drawn picture in pixels. */
  get drawnSize(): { width: number; height: number } {
    return { width: this.canvas.width, height: this.canvas.height };
  }

  get playing(): boolean {
    return this.running;
  }

  get stats(): PlayerStats {
    const now = performance.now();
    this.times = this.times.filter((t) => now - t < RATE_WINDOW_MS);
    this.sweeps = this.sweeps.filter((t) => now - t < RATE_WINDOW_MS);
    this.partTimes = this.partTimes.filter((p) => now - p.at < RATE_WINDOW_MS);
    const span = Math.min(RATE_WINDOW_MS, Math.max(now - this.since, 1));
    return {
      rate: (this.times.length * 1000) / span,
      wanted: this.clock.fieldRate / 2,
      frameMs: this.beaming && this.times.length
        ? this.partTimes.reduce((sum, p) => sum + p.ms, 0) / this.times.length : this.frameMs,
      fast: this.fast,
      screenRate: this.clock.screenRate,
      steps: this.clock.steps,
      sweeps: this.beaming ? (this.sweeps.length * 1000) / RATE_WINDOW_MS : 0,
      longestMs: Math.max(0, ...this.partTimes.map((p) => p.ms)),
    };
  }

  /** Even one field per frame is too much. */
  get stalled(): boolean {
    return this.reported;
  }

  private get fast(): boolean {
    return this.options.quality === 'fast' || (this.options.quality === 'auto' && this.slow);
  }

  /** The beam is visible: it is switched on and the screen is fast enough. */
  private get beaming(): boolean {
    return this.options.beam > 0 && this.clock.steps >= MIN_STEPS && !this.comparing;
  }

  private get plan(): PreviewPlan {
    const { motion, display, probing } = this.options;
    return previewPlan({ motion, scan: display.scan, probing, fast: this.fast });
  }

  /** Starts a new measurement of the picture rate. */
  private restartClock(): void {
    this.times = [];
    this.since = performance.now();
  }

  /** Running time moves the source, the noise and the subcarrier. Paused, one frame stays frozen. */
  setPlaying(playing: boolean): void {
    if (playing && !this.running) {
      // Continue with the frame after the frozen one.
      this.clock.restart((Math.max(this.processed, 0) + 1) * 2);
      this.field = this.moment.field = -1;
      this.soundEpoch = performance.now();
      this.soundFrame = -1;
      this.restartClock();
    }
    // Fields get new numbers, so nothing may wait for an old one.
    if (this.chain) this.pacer.flush();
    this.ready = [];
    this.running = playing;
    this.dirty = true;
  }

  setSource(source: Source): void {
    this.source = source;
    this.stillTaken = '';
    this.history.clear();
    this.stopRewind();
    this.checkAt = 0;
    this.meter.watch(source.video);
    this.dirty = true;
  }

  update(options: PlayerOptions): void {
    const rebuild = options.std !== this.options.std;
    if (workload(options) !== workload(this.options)) {
      // Other settings, another chance for both fields.
      this.slow = this.reported = this.tight = false;
      this.restartClock();
    }
    this.options = options;
    this.dirty = true;
    this.stillTaken = '';
    if (rebuild) this.build().catch((e: unknown) => this.onError(e instanceof Error ? e.message : String(e)));
  }

  /** Redraws a paused picture, for example after the source has moved. */
  refresh(): void {
    this.dirty = true;
  }

  setComparing(on: boolean): void {
    this.comparing = on;
    if (this.chain && this.processed >= 0) this.show(this.lastView);
  }

  /** Frees the memory of the signal chain, for example during an export. */
  suspend(): void {
    this.suspended = true;
    this.pacer.clear();
    this.chain?.destroy();
    this.chain = undefined;
  }

  async resume(): Promise<void> {
    this.suspended = false;
    await this.build();
  }

  private async openDevice(): Promise<void> {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('WebGPU is present, but no graphics adapter is available.');
    const device = await adapter.requestDevice();
    this.device = device;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    device.addEventListener('uncapturederror', (e) => {
      // Not every device can read videos directly. The canvas does it then, and nobody needs to know.
      if (e.error.message.includes('ExternalTexture')) this.leaveWay();
      else this.onError(`Graphics error: ${e.error.message}`);
    });
    void device.lost.then(async () => {
      if (this.device !== device) return;
      this.chain = undefined;
      if (this.restarts++ >= MAX_RESTARTS) {
        this.onError('The graphics processor keeps stopping. Reload the page to try again.');
        return;
      }
      try {
        await this.openDevice();
      } catch (e) {
        this.onError(e instanceof Error ? e.message : String(e));
      }
    });
    await this.build();
  }

  private async build(): Promise<void> {
    if (this.building || this.suspended || !this.device) return;
    this.building = true;
    const device = this.device;
    const { std, settings } = this.options;
    try {
      const chain = await createChain(device, std, this.format, settings);
      if (device !== this.device || this.suspended) {
        chain.destroy();
        return;
      }
      this.chain?.destroy();
      this.stage.canvas.width = SOURCE_WIDTH;
      this.stage.canvas.height = std.activeRows;
      this.context.configure({ device, format: this.format, alphaMode: 'opaque' });
      this.chain = chain;
      this.pacer.clear();
      this.ready = [];
      this.shown = undefined;
      this.stillTaken = '';
      this.osd.forget();
      this.history.clear();
      this.stopRewind();
      this.captured = this.processed = this.field = this.soundFrame = this.beamField = -1;
      this.restartClock();
      this.pending = 0;
      this.clock.restart(0);
      this.moment.field = -1;
      this.soundEpoch = performance.now();
      this.dirty = true;
    } finally {
      this.building = false;
    }
    // The standard may have changed again in the meantime.
    if (this.options.std !== std) await this.build();
  }

  private capture(field: 0 | 1 | 'both'): void {
    if (!this.source || !this.chain) return;
    const begin = performance.now();
    const { video, feed } = this.source;
    // A still tape shows it differently, see captureThroughCanvas.
    const { tape } = this.settings;
    const still = `still ${tape.on && tape.rate === 0}`;
    if (!video && this.stillTaken === still) return;
    this.stillTaken = field === 'both' ? still : '';
    if (this.deck.ownRewind) {
      const slot = this.captureReverse();
      if (slot !== undefined) this.meter.taken(performance.now() - begin, slot);
      return;
    }
    const own = feed && this.deck.feedTime !== undefined;
    const frame = own ? feed.at(this.momentOf(field)) : undefined;
    if (own && !frame) return; // nothing decoded yet, the last picture stays
    if (!(video && this.meter.direct && this.captureDirect(field, frame))) this.captureThroughCanvas(field, frame);
    this.meter.taken(performance.now() - begin, frame?.time);
  }

  /**
   * Puts the picture together from what the rewinder has decoded. Until it has something, the last one stays.
   * Returns the slot of the largest part.
   */
  private captureReverse(): number | undefined {
    if (this.reverse.empty) return undefined;
    const { std } = this.options;
    const { tape } = this.settings;
    const seconds = Math.max(this.processed, 0) / std.frameRate;
    const during = Math.abs(tape.rate) / (std.frameRate * 2);
    const strips = this.reverse.choose(searchStrips(std, tape, seconds), during, -this.deck.position);
    this.chain!.compose(strips, true);
    return strips.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a)).slot;
  }

  /** Its pictures belong to one chain and one video. It starts again by itself with the next refresh. */
  private stopRewind(): void {
    this.source?.feed?.rewinder?.stop();
    this.reverse.clear();
    this.rewinding = false;
  }

  /** Starts and stops decoding backwards along with the recorder. */
  private followRewind(): void {
    const { deck, chain } = this;
    if (deck.rewinding === this.rewinding) return;
    this.rewinding = deck.rewinding;
    const rewinder = this.source?.feed?.rewinder;
    this.reverse.clear();
    rewinder?.stop();
    if (!this.rewinding || !rewinder) return;
    rewinder.start({
      position: () => deck.position,
      rate: () => Math.abs(deck.rate),
      take: (picture) => {
        const fit = fitTo43(picture.width, picture.height, this.options.fit);
        chain!.captureVideo({ slot: this.reverse.add(-picture.time, true), small: true }, picture, fit);
      },
      done: () => this.reverse.reveal(),
    });
  }

  /**
   * Moment of the video for the field that is captured now. Fields are spaced evenly and only follow the
   * clock slowly, so a late refresh does not make the motion uneven.
   */
  private momentOf(field: 0 | 1 | 'both'): number {
    const real = this.deck.feedTime!;
    const { moment } = this;
    const at = this.field - (this.field % 2) + (field === 1 ? 1 : 0);
    const next = moment.time + (at - moment.field) / this.clock.fieldRate;
    const error = real - next;
    const even = this.running && this.deck.moving && moment.field >= 0 && Math.abs(error) < 0.1;
    this.moment = { time: even ? next + error * 0.03 : real, field: at };
    return this.moment.time;
  }

  /** The way that pictures take now does not work here, so the next one is tried. */
  private leaveWay(): void {
    const feed = this.source?.feed;
    if (feed && !feed.failed) feed.failed = true;
    else this.meter.direct = false;
    this.meter.again();
    this.checkAt = 0;
  }

  /** The GPU reads the video itself. A canvas in between takes long with large videos on some devices. */
  private captureDirect(field: 0 | 1 | 'both', frame: Frame | undefined): boolean {
    const chain = this.chain!;
    const video = this.source!.video!;
    if (!frame && video.readyState < 2) return true; // nothing new yet, the last picture stays
    const { std, fit: mode } = this.options;
    const { tape } = this.settings;
    const picture = frame ?? fromElement(video);
    const fit = fitTo43(picture.width, picture.height, mode);
    const still = tape.on && tape.rate === 0;
    try {
      if (tape.on && Math.abs(tape.rate) > 1 && !this.history.empty) {
        const seconds = Math.max(this.processed, 0) / std.frameRate;
        chain.compose(this.history.choose(searchStrips(std, tape, seconds), 500 / std.frameRate, performance.now()));
      } else if (still && field !== 0) {
        // A still tape gives the same field twice, the second time half a line off, so the picture trembles.
        if (field === 'both') chain.captureVideo(0, picture, fit);
        chain.captureVideo(1, picture, fit, 1);
      } else {
        chain.captureVideo(field, picture, fit);
      }
      this.meter.tried(true);
    } catch {
      if (!this.meter.tried(false)) this.leaveWay();
      return false;
    }
    // While searching or paused the picture differs on purpose, so the check waits for normal play.
    const plain = !tape.on || tape.rate === 1;
    if (plain && field !== 1 && performance.now() >= this.checkAt) void this.checkDirect(chain, frame);
    return this.meter.direct;
  }

  /**
   * Some browsers may hand over videos black or not turned upright. So one picture is also taken through
   * the canvas, and if the two differ, the canvas is used from then on.
   */
  private async checkDirect(chain: Chain, frame: Frame | undefined): Promise<void> {
    this.checkAt = Infinity;
    const { source } = this;
    const rows = this.options.std.activeRows;
    const taken = chain.readPicture();
    const [width, height] = [120, 90];
    const small = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
    drawFitted(small, drawable(source!, frame), this.options.fit);
    const expected = coarse(small.getImageData(0, 0, width, height).data, width, height);
    const same = await taken.then((bytes) => samePicture(expected, coarse(bytes, SOURCE_WIDTH, rows)), () => undefined);
    if (this.source !== source || this.chain !== chain) return;
    if (same === false && !(frame && source!.feed!.failed)) this.leaveWay();
    if (same === undefined) this.checkAt = performance.now() + 2000;
  }

  private captureThroughCanvas(field: 0 | 1 | 'both', frame: Frame | undefined): void {
    const { stage } = this;
    const chain = this.chain!;
    const { tape } = this.settings;
    drawFitted(stage, drawable(this.source!, frame), this.options.fit);
    if (!(tape.on && tape.rate === 0) || field === 0) {
      chain.capture(field, stage.canvas);
      return;
    }
    if (field === 'both') chain.capture(0, stage.canvas);
    stage.drawImage(stage.canvas, 0, 1);
    chain.capture(1, stage.canvas);
  }

  /** Settings with the momentary state of the recorder. */
  private get settings(): ChainSettings {
    const { settings, osd } = this.options;
    if (!settings.tape.on) return settings;
    const { rate, unrest } = this.deck;
    return { ...settings, tape: { ...settings.tape, rate, unrest, osd: osd !== undefined } };
  }

  private updateDisplay(): void {
    const { osd, std } = this.options;
    if (!osd || !this.chain) return;
    const { mode, since, position } = this.deck;
    const picture = this.osd.render(std, osd, osdText(osd, mode, since, position));
    if (picture) this.chain.setDisplay(picture);
  }

  private show(view: View): void {
    this.lastView = view;
    const { width, height } = this.outputSize();
    this.fitCanvas(width, height);
    if (this.beaming) {
      this.pacer.flush();
      this.exposeNow(view);
      this.sweep();
      return;
    }
    const original = view === 'second-field' ? 'original-second' : 'original';
    this.chain!.show(this.context.getCurrentTexture(), this.comparing ? original : view, {
      ...this.options.display, scan: this.plan.scan,
    });
  }

  /** Returns whether the size has changed. */
  private fitCanvas(width: number, height: number): boolean {
    if (this.canvas.width === width && this.canvas.height === height) return false;
    this.canvas.width = width;
    this.canvas.height = height;
    return true;
  }

  /** Draws a field aside for the beam, in a free slot or the given one. */
  private expose(view: View, slot?: number): Exposed {
    const used = [this.shown?.now, this.shown?.before, ...this.ready.map((r) => r.light)].map((l) => l?.slot);
    slot ??= Array.from({ length: LIGHT_SLOTS }, (_, i) => i).find((i) => !used.includes(i))
      ?? this.ready.shift()!.light.slot;
    const size = this.outputSize();
    // The eye adds the light of both fields here, so nothing has to pretend that.
    const display = { ...this.options.display, scan: this.plan.scan, afterglow: 0 };
    this.chain!.expose(slot, size, view, display);
    this.lastView = view;
    return { slot, ...size };
  }

  /** Replaces what the beam draws at once, for example when the picture is paused or gets another size. */
  private exposeNow(view: View): void {
    this.ready = [];
    const now = this.expose(view, this.shown?.now.slot);
    const before = this.shown?.before ?? now;
    this.shown = { now, before: before.width === now.width && before.height === now.height ? before : now };
  }

  private sweep(): void {
    const { shown, clock } = this;
    if (!shown) return;
    this.fitCanvas(shown.now.width, shown.now.height);
    this.chain!.sweep(this.context.getCurrentTexture(), shown.now.slot, shown.before.slot, {
      to: clock.time - Math.floor(clock.time + 1e-6), steps: clock.steps, length: this.options.beam, soft: this.options.softBeam,
    });
  }

  /** Has to be called for every refresh while the beam is visible. Only shows what is finished already. */
  private moveBeam(field: number): void {
    if (this.processed < 0) return;
    if (!this.shown) this.exposeNow(this.lastView);
    if (field !== this.beamField) {
      let now = this.shown!.now;
      while (this.ready.length && this.ready[0]!.field <= field) now = this.ready.shift()!.light;
      this.shown = { now, before: this.shown!.now };
      this.beamField = field;
    }
    this.sweep();
    this.sweeps.push(performance.now());
    if (this.sweeps.length > 3000) this.sweeps.splice(0, 1500);
  }

  /** Runs a part of the work and measures how long the GPU needs for it. */
  private timed(run: () => void): () => void {
    return () => {
      const begin = performance.now();
      run();
      void this.device!.queue.onSubmittedWorkDone().then(() => {
        const now = performance.now();
        this.partTimes.push({ at: now, ms: now - begin });
      });
    };
  }

  /** Scanlines and everything else of a tube need the real pixels of the screen. Otherwise one pixel per row is enough. */
  private outputSize(): { width: number; height: number } {
    const { display } = this.options;
    const { std } = this.chain!;
    const { width, height } = this.screenSize;
    if (needsTube(display.tube, display.scan) && width > 0 && height > 0) {
      const scale = Math.min(1, (this.fast ? FAST_WIDTH : MAX_WIDTH) / width);
      return { width: Math.round(width * scale), height: Math.round(height * scale) };
    }
    const w = rasterWindow(std, display);
    return { width: Math.round(SOURCE_WIDTH * (w.x1 - w.x0)), height: w.row1 - w.row0 };
  }

  /** Computes a frame, either at once or in parts that are finished at the time `due`. */
  private process(frame: number, oneField: boolean, due?: number): void {
    const chain = this.chain!;
    const sound = this.running ? this.sound : undefined;
    const phase = sound && this.soundPhase;
    this.updateDisplay();
    this.processed = frame;
    this.times.push(performance.now());
    let begin = 0;
    let alone = false;
    const start = () => {
      begin = performance.now();
      alone = this.pending === 0;
    };
    const finish = () => {
      sound?.finish(chain, frame, phase);
      this.pending++;
      void this.device!.queue.onSubmittedWorkDone().then(() => {
        if (this.chain !== chain) return;
        this.pending--;
        // Parts that wait for each other say nothing about the time of a whole frame.
        if (alone && due === undefined) this.frameMs += (performance.now() - begin - this.frameMs) * (this.frameMs ? 0.1 : 1);
      });
      this.onFrame(chain);
    };
    if (due === undefined) {
      start();
      chain.process(frame, this.settings, phase, oneField);
      finish();
      return;
    }
    const parts = chain.parts(frame, this.settings, phase, oneField).map((part) => this.timed(part));
    const last = parts.pop()!;
    this.pacer.add(due, ...parts, () => {
      last();
      finish();
    });
  }

  /** Reacts when the picture falls behind for a while. */
  private judgeSpeed(now: number): void {
    if (now - this.since < RATE_WINDOW_MS + 1000) return;
    const stats = this.stats;
    if (stats.rate >= stats.wanted * KEEPS_UP) return;
    if (this.options.follow && !this.tight && this.clock.fieldRate > this.options.std.frameRate * 2.02) {
      // First the additional fields go, then half the lines.
      this.tight = true;
      this.restartClock();
    } else if (this.options.quality === 'auto' && !this.slow && !this.plan.oneField) {
      this.slow = true;
      this.restartClock();
      this.onSlow({ ...stats, fast: true });
    } else if (!this.reported) {
      this.reported = true;
      this.onSlow({ ...stats, fast: this.fast || this.plan.oneField });
    }
  }

  private readonly tick = (now: number): void => {
    requestAnimationFrame(this.tick);
    if (!this.chain || !this.source) return;
    const { std, display } = this.options;
    this.deck.tick();
    this.followRewind();
    const { settings } = this;
    const field = this.clock.tick(now, std.frameRate * 2, this.options.follow && !this.tight, this.beaming);
    // First the beam, whose picture is ready, then the work for the fields to come.
    const beaming = this.beaming && this.processed >= 0;
    if (beaming) this.moveBeam(field);
    else {
      this.pacer.flush();
      this.shown = undefined;
      this.beamField = -1;
    }

    if (!this.running) {
      if (!this.dirty || this.pending >= MAX_PENDING) return;
      this.dirty = false;
      this.capture('both');
      this.process(Math.max(this.processed, 0), false);
      this.show(display.scan === 'off' ? 'woven' : 'first-field');
      return;
    }

    if (settings.tape.on && Math.abs(settings.tape.rate) > 1 && this.deck.hasVideo && !this.deck.ownRewind) {
      const { video } = this.source;
      if (video && this.meter.direct && video.readyState >= 2) {
        const picture = fromElement(video);
        const fit = fitTo43(picture.width, picture.height, this.options.fit);
        try {
          this.chain.captureVideo({ slot: this.history.add(performance.now()) }, picture, fit);
        } catch {
          if (!this.meter.tried(false)) this.leaveWay();
          this.history.clear();
        }
      }
    } else if (!this.history.empty) {
      this.history.clear();
    }
    // The sound goes on for every frame, whether its picture is computed or not.
    const frame = Math.floor(((performance.now() - this.soundEpoch) * std.frameRate) / 1000);
    if (frame !== this.soundFrame) {
      const from = this.soundFrame < 0 ? frame : Math.max(this.soundFrame + 1, frame - MAX_SOUND_GAP);
      for (let f = from; f <= frame; f++) this.soundPhase = this.sound?.advance(std, f, settings);
      this.soundFrame = frame;
      this.judgeSpeed(performance.now());
    }
    if (field === this.field || this.pending >= MAX_PENDING) {
      this.pacer.work(this.clock.time, this.clock.steps);
      return;
    }
    this.field = field;
    this.dirty = false;
    const { oneField, motion, scan } = this.plan;
    const plan = planField(field, motion, this.captured, this.processed, scan);
    if (plan.captureFirst) {
      this.capture(plan.captureSecond ? 'both' : 0);
      this.captured = plan.frame;
    } else if (plan.captureSecond) {
      this.capture(1);
    }
    const due = beaming ? field + BEAM_DELAY : undefined;
    if (plan.process) this.process(plan.frame, oneField, due);
    if (plan.view !== 'keep') {
      const view = oneField ? 'first-field' : plan.view;
      if (due === undefined) this.show(view);
      else this.pacer.add(due, this.timed(() => this.ready.push({ field: due, light: this.expose(view) })));
    }
    if (beaming) this.pacer.work(this.clock.time, this.clock.steps, plan.captureFirst || plan.captureSecond ? 1 : 0);
  };
}

const fromElement = (video: HTMLVideoElement): MovingPicture =>
  ({ image: video, width: video.videoWidth, height: video.videoHeight, rotation: 0 });

/** The source as it is now, for drawing on a canvas. */
function drawable(source: Source, frame: Frame | undefined): Source {
  if (!frame) return source;
  return { element: frame.image, size: () => frame, draw: frame.draw, dispose() {} };
}

/** Everything that decides how long a frame takes. */
function workload(o: PlayerOptions): string {
  const { tape, channel } = o.settings;
  return [o.std.name, o.motion, o.follow, o.display.scan, o.quality, o.probing, o.beam > 0, tape.on && tape.generations, channel.on].join();
}
