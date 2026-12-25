export interface VideoStats {
  width: number;
  height: number;
  /** New pictures per second that the browser delivers, or undefined where it does not tell. */
  delivered: number | undefined;
  /** New pictures per second that reach the signal. */
  used: number | undefined;
  /** Milliseconds to take over one picture. */
  takeMs: number;
  /** Straight from the video, or through a canvas as a fallback. */
  direct: boolean;
}

const WINDOW_MS = 2000;

/** Counts pictures on their way from the video to the signal, to find out where they get lost. */
/** Failures in a row after which the GPU no longer tries to read the video directly. */
const MAX_FAILURES = 10;

export class VideoMeter {
  direct = true;
  private failures = 0;
  private video: HTMLVideoElement | undefined;
  private delivered: number[] = [];
  private used: number[] = [];
  private count = 0;
  private lastUsed = 0;
  private takeMs = 0;
  private request = 0;

  /**
   * Notes whether the GPU got a picture directly. Right after loading or seeking a video there may be
   * none for a moment, so only repeated failures end the direct way.
   */
  tried(ok: boolean): void {
    this.failures = ok ? 0 : this.failures + 1;
    if (this.failures >= MAX_FAILURES) this.direct = false;
  }

  watch(video: HTMLVideoElement | undefined): void {
    if (this.video && this.request) this.video.cancelVideoFrameCallback?.(this.request);
    this.video = video;
    this.request = this.count = this.lastUsed = this.takeMs = this.failures = 0;
    this.direct = true;
    this.delivered = [];
    this.used = [];
    // Asking for every picture also keeps browsers from slowing down a video that is not visible.
    const next = () => {
      if (this.video !== video || !video?.requestVideoFrameCallback) return;
      this.request = video.requestVideoFrameCallback(() => {
        this.count++;
        this.delivered.push(performance.now());
        next();
      });
    };
    next();
  }

  /** Call when the signal chain has taken over a picture. */
  taken(ms: number): void {
    this.takeMs += (ms - this.takeMs) * 0.1;
    if (this.count !== this.lastUsed) {
      this.lastUsed = this.count;
      this.used.push(performance.now());
    }
  }

  get stats(): VideoStats | undefined {
    const { video } = this;
    if (!video?.videoWidth) return undefined;
    const now = performance.now();
    const rate = (list: number[]) => (list.length * 1000) / WINDOW_MS;
    this.delivered = this.delivered.filter((t) => now - t < WINDOW_MS);
    this.used = this.used.filter((t) => now - t < WINDOW_MS);
    const known = 'requestVideoFrameCallback' in video;
    return {
      width: video.videoWidth,
      height: video.videoHeight,
      delivered: known ? rate(this.delivered) : undefined,
      used: known ? rate(this.used) : undefined,
      takeMs: this.takeMs,
      direct: this.direct,
    };
  }
}
