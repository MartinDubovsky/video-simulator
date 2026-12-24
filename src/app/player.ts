import { createChain } from '../gpu/chain';
import type { Chain, DisplaySettings, View } from '../gpu/chain';
import type { ChainSettings } from '../gpu/params';
import { SOURCE_WIDTH } from '../signal/picture';
import type { Standard } from '../signal/standards';
import { rasterWindow } from '../signal/window';
import { planField } from './clock';
import { drawFitted } from './source';
import type { FitMode, Source } from './source';

export interface PlayerOptions {
  std: Standard;
  settings: ChainSettings;
  motion: 'film' | 'video';
  fit: FitMode;
  display: DisplaySettings;
}

/** At most this many frames may wait for the GPU; further ones are dropped. */
const MAX_PENDING = 2;
const MAX_RESTARTS = 3;
/** Limits the work on very large screens. */
const MAX_WIDTH = 2560;

/** Feeds the signal chain in step with the TV field rate and shows its output. */
export class Player {
  /** Called after a frame has been processed. */
  onFrame: (chain: Chain) => void = () => {};
  onError: (message: string) => void = () => {};
  /** Sound that travels with the picture. Only asked while time is running. */
  sound: {
    prepare(std: Standard, frame: number, settings: ChainSettings): Float32Array | undefined;
    finish(chain: Chain, frame: number): void;
  } | undefined;
  comparing = false;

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
  /** Size of the canvas on screen, in device pixels. */
  private screenSize = { width: 0, height: 0 };

  constructor(private readonly canvas: HTMLCanvasElement, private options: PlayerOptions) {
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

  /** Running time moves the source, the noise and the subcarrier. Paused, one frame stays frozen. */
  setPlaying(playing: boolean): void {
    if (playing && !this.running) {
      // Continue with the frame after the frozen one.
      const fieldMs = 1000 / (this.options.std.frameRate * 2);
      this.epoch = performance.now() - (Math.max(this.processed, 0) + 1) * 2 * fieldMs;
      this.field = -1;
    }
    this.running = playing;
    this.dirty = true;
  }

  setSource(source: Source): void {
    this.source = source;
    this.dirty = true;
  }

  update(options: PlayerOptions): void {
    const rebuild = options.std !== this.options.std;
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
      this.captured = this.processed = this.field = -1;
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
    drawFitted(this.stage, this.source, this.options.fit);
    this.chain.capture(field, this.stage.canvas);
  }

  private show(view: View): void {
    this.lastView = view;
    const { width, height } = this.outputSize();
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.chain!.show(this.context.getCurrentTexture(), this.comparing ? 'original' : view, this.options.display);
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

  private process(frame: number): void {
    const chain = this.chain!;
    const sound = this.running ? this.sound : undefined;
    chain.process(frame, this.options.settings, sound?.prepare(this.options.std, frame, this.options.settings));
    sound?.finish(chain, frame);
    this.processed = frame;
    this.pending++;
    void this.device!.queue.onSubmittedWorkDone().then(() => {
      if (this.chain === chain) this.pending--;
    });
    this.onFrame(chain);
  }

  private readonly tick = (now: number): void => {
    requestAnimationFrame(this.tick);
    if (!this.chain || !this.source || this.pending >= MAX_PENDING) return;

    if (!this.running) {
      if (!this.dirty) return;
      this.dirty = false;
      this.capture('both');
      this.process(Math.max(this.processed, 0));
      this.show(this.options.display.scan === 'off' ? 'woven' : 'first-field');
      return;
    }

    const field = Math.floor(((now - this.epoch) * this.options.std.frameRate * 2) / 1000);
    if (field === this.field || field < 0) return;
    this.field = field;
    this.dirty = false;
    const plan = planField(
      field, this.options.motion, this.captured, this.processed, this.options.display.scan,
    );
    if (plan.captureFirst) {
      this.capture(plan.captureSecond ? 'both' : 0);
      this.captured = plan.frame;
    } else if (plan.captureSecond) {
      this.capture(1);
    }
    if (plan.process) this.process(plan.frame);
    if (plan.view !== 'keep') this.show(plan.view);
  };
}
