import { createChain } from '../gpu/chain';
import type { Chain, DisplaySettings, View } from '../gpu/chain';
import type { ChainSettings } from '../gpu/params';
import { SOURCE_WIDTH } from '../signal/picture';
import type { Standard } from '../signal/standards';
import { rasterWindow } from '../signal/window';
import { searchStrips } from '../signal/head-path';
import { planField, previewPlan } from './clock';
import type { PreviewPlan } from './clock';
import type { Deck } from './deck';
import { Osd, osdText } from './osd';
import type { OsdSettings } from './osd';
import { SearchHistory } from './search-history';
import { drawFitted } from './source';
import type { FitMode, Source } from './source';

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
}

/** At most this many frames may wait for the GPU; further ones are dropped. */
const MAX_PENDING = 2;
const MAX_RESTARTS = 3;
/** Limits the work on very large screens. */
const MAX_WIDTH = 2560;
/** Below this share of the wanted rate, the device counts as too slow. */
const KEEPS_UP = 0.88;
const RATE_WINDOW_MS = 2000;
/** Longest gap in frames that the sound fills. */
const MAX_SOUND_GAP = 6;

/** Feeds the signal chain in step with the TV field rate and shows its output. */
export class Player {
  /** Called after a frame has been processed. */
  onFrame: (chain: Chain) => void = () => {};
  onError: (message: string) => void = () => {};
  /** Sound that travels with the picture. Only asked while time is running. */
  sound: {
    advance(std: Standard, frame: number, settings: ChainSettings): Float32Array | undefined;
    finish(chain: Chain, frame: number): void;
  } | undefined;
  /** Called once when the device turns out too slow for the current settings. `fast` = with one field as well. */
  onSlow: (stats: PlayerStats) => void = () => {};
  comparing = false;

  private readonly history = new SearchHistory();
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
  private epoch = performance.now();
  private field = -1;
  private captured = -1;
  private processed = -1;
  private pending = 0;
  private lastView: View = 'woven';
  private soundFrame = -1;
  private soundPhase: Float32Array | undefined;
  /** Moments of the last pictures, and since when they count. */
  private times: number[] = [];
  private since = performance.now();
  private frameMs = 0;
  private slow = false;
  private reported = false;
  /** Size of the canvas on screen, in device pixels. */
  private screenSize = { width: 0, height: 0 };

  constructor(private readonly canvas: HTMLCanvasElement, private readonly deck: Deck, private options: PlayerOptions) {
    this.context = canvas.getContext('webgpu') as GPUCanvasContext;
    this.stage = document.createElement('canvas').getContext('2d')!;
    new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      const scale = window.devicePixelRatio || 1;
      this.screenSize = { width: Math.round(width * scale), height: Math.round(height * scale) };
      if (this.chain && this.processed >= 0) this.show(this.lastView);
    }).observe(canvas);
  }

  async start(): Promise<void> {
    await this.openDevice();
    requestAnimationFrame(this.tick);
  }

  get playing(): boolean {
    return this.running;
  }

  get stats(): PlayerStats {
    const now = performance.now();
    this.times = this.times.filter((t) => now - t < RATE_WINDOW_MS);
    const span = Math.min(RATE_WINDOW_MS, Math.max(now - this.since, 1));
    return {
      rate: (this.times.length * 1000) / span,
      wanted: this.options.std.frameRate,
      frameMs: this.frameMs,
      fast: this.fast,
    };
  }

  /** Even one field per frame is too much. */
  get stalled(): boolean {
    return this.reported;
  }

  private get fast(): boolean {
    return this.options.quality === 'fast' || (this.options.quality === 'auto' && this.slow);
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
      const fieldMs = 1000 / (this.options.std.frameRate * 2);
      this.epoch = performance.now() - (Math.max(this.processed, 0) + 1) * 2 * fieldMs;
      this.field = -1;
      this.soundFrame = -1;
      this.restartClock();
    }
    this.running = playing;
    this.dirty = true;
  }

  setSource(source: Source): void {
    this.source = source;
    this.history.clear();
    this.dirty = true;
  }

  update(options: PlayerOptions): void {
    const rebuild = options.std !== this.options.std;
    if (workload(options) !== workload(this.options)) {
      // Other settings, another chance for both fields.
      this.slow = this.reported = false;
      this.restartClock();
    }
    this.options = options;
    this.dirty = true;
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
    device.addEventListener('uncapturederror', (e) => this.onError(`Graphics error: ${e.error.message}`));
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
      this.osd.forget();
      this.history.clear();
      this.captured = this.processed = this.field = this.soundFrame = -1;
      this.restartClock();
      this.pending = 0;
      this.epoch = performance.now();
      this.dirty = true;
    } finally {
      this.building = false;
    }
    // The standard may have changed again in the meantime.
    if (this.options.std !== std) await this.build();
  }

  private capture(field: 0 | 1 | 'both'): void {
    if (!this.source || !this.chain) return;
    const { stage, chain, source } = this;
    const { std, fit } = this.options;
    const { tape } = this.settings;
    const still = tape.on && tape.rate === 0;
    if (tape.on && !still && tape.rate !== 1 && !this.history.empty) {
      const seconds = Math.max(this.processed, 0) / std.frameRate;
      this.history.compose(stage, searchStrips(std, tape, seconds), 500 / std.frameRate, performance.now());
    } else {
      drawFitted(stage, source, fit);
    }
    if (!still || field === 0) {
      chain.capture(field, stage.canvas);
      return;
    }
    // A still tape gives the same field twice, the second time half a line off, so the picture trembles.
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
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.chain!.show(this.context.getCurrentTexture(), this.comparing ? 'original' : view, {
      ...this.options.display, scan: this.plan.scan,
    });
  }

  /** Scanlines need the real pixels of the screen. Otherwise one pixel per row is enough. */
  private outputSize(): { width: number; height: number } {
    const { display } = this.options;
    const { std } = this.chain!;
    const { width, height } = this.screenSize;
    if (display.scan !== 'off' && width > 0 && height > 0) {
      const scale = Math.min(1, MAX_WIDTH / width);
      return { width: Math.round(width * scale), height: Math.round(height * scale) };
    }
    const w = rasterWindow(std, display);
    return { width: Math.round(SOURCE_WIDTH * (w.x1 - w.x0)), height: w.row1 - w.row0 };
  }

  private process(frame: number, oneField: boolean): void {
    const chain = this.chain!;
    const sound = this.running ? this.sound : undefined;
    const begin = performance.now();
    const alone = this.pending === 0;
    this.updateDisplay();
    chain.process(frame, this.settings, sound && this.soundPhase, oneField);
    sound?.finish(chain, frame);
    this.processed = frame;
    this.times.push(begin);
    this.pending++;
    void this.device!.queue.onSubmittedWorkDone().then(() => {
      if (this.chain !== chain) return;
      this.pending--;
      if (alone) this.frameMs += (performance.now() - begin - this.frameMs) * (this.frameMs ? 0.1 : 1);
    });
    this.onFrame(chain);
  }

  /** Reacts when the picture falls behind for a while. */
  private judgeSpeed(now: number): void {
    if (now - this.since < RATE_WINDOW_MS + 1000) return;
    const stats = this.stats;
    if (stats.rate >= stats.wanted * KEEPS_UP) return;
    if (this.options.quality === 'auto' && !this.slow && !this.plan.oneField) {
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
    const { settings } = this;

    if (!this.running) {
      if (!this.dirty || this.pending >= MAX_PENDING) return;
      this.dirty = false;
      this.capture('both');
      this.process(Math.max(this.processed, 0), false);
      this.show(display.scan === 'off' ? 'woven' : 'first-field');
      return;
    }

    const field = Math.floor(((now - this.epoch) * std.frameRate * 2) / 1000);
    if (field < 0) return;
    if (settings.tape.on && Math.abs(settings.tape.rate) > 1 && this.deck.hasVideo) {
      const { canvas } = this.stage;
      const { source } = this;
      this.history.add((ctx) => drawFitted(ctx, source, this.options.fit), canvas.width, canvas.height, performance.now());
    } else if (!this.history.empty) {
      this.history.clear();
    }
    // The sound goes on for every frame, whether its picture is computed or not.
    const frame = Math.floor(field / 2);
    if (frame !== this.soundFrame) {
      const from = this.soundFrame < 0 ? frame : Math.max(this.soundFrame + 1, frame - MAX_SOUND_GAP);
      for (let f = from; f <= frame; f++) this.soundPhase = this.sound?.advance(std, f, settings);
      this.soundFrame = frame;
      this.judgeSpeed(performance.now());
    }
    if (field === this.field || this.pending >= MAX_PENDING) return;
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
    if (plan.process) this.process(plan.frame, oneField);
    if (plan.view !== 'keep') this.show(oneField ? 'first-field' : plan.view);
  };
}

/** Everything that decides how long a frame takes. */
function workload(o: PlayerOptions): string {
  const { tape, channel } = o.settings;
  return [o.std.name, o.motion, o.display.scan, o.quality, o.probing, tape.on && tape.generations, channel.on].join();
}
