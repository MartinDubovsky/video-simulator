import type { VideoFeed } from './video-feed';

/** Odd multiples of the normal speed, because then the noise bars stand still. */
export const SEARCH_RATES = [3, 5, 7, 9] as const;

export type DeckMode = 'play' | 'pause' | 'forward' | 'rewind';

/** Time the servo needs after a button until the picture is steady again. */
const SETTLE_MS = 450;
/** For so many screen refreshes a picture that was jumped to stays, or nobody could take it. */
const SHOWN_REFRESHES = 2;
/** After this time it is clear whether the browser really plays as fast as it was asked to. */
const TRIAL_MS = 700;

/** The transport of the video recorder: drives the video element, or a clock for photos and patterns. */
export class Deck {
  mode: DeckMode = 'play';
  /** Fastest search that the recorder has. */
  topRate = 9;
  /** Speed of the current search. */
  private searchRate: number = SEARCH_RATES[0];
  /** Told when the mode changes, also by itself at the beginning of the tape. */
  onChange: (mode: DeckMode) => void = () => {};

  private video: HTMLVideoElement | undefined;
  private feed: VideoFeed | undefined;
  /** Own time while the app decodes the video itself. It stands still until `at` is set. */
  private own: { time: number; at: number | undefined } | undefined;
  private running = false;
  private clock = 0;
  private last = performance.now();
  private changed = performance.now();
  private first = true;
  /** Search by jumping, for rewinding and for browsers that cannot play fast enough. */
  private jump: { time: number; at: number } | undefined;
  /** The element has reached a new place, and its picture can be taken before the next jump. */
  private landed = 0;
  private trial: { time: number; at: number } | undefined;

  /** Tape speed as a multiple of the normal one. */
  get rate(): number {
    return { play: 1, pause: 0, forward: this.searchRate, rewind: -this.searchRate }[this.mode];
  }

  /** 1 right after a button, falling to 0 when the servo has settled. */
  get unrest(): number {
    if (this.first) return 0;
    return Math.max(0, 1 - (performance.now() - this.changed) / SETTLE_MS);
  }

  get hasVideo(): boolean {
    return this.video !== undefined;
  }

  /** Seconds since the last button. */
  get since(): number {
    return (performance.now() - this.changed) / 1000;
  }

  /** Position on the tape in seconds. */
  get position(): number {
    if (this.jump) return this.jumpTarget();
    if (this.own) return this.feedTime! % this.feed!.duration;
    return this.video ? this.video.currentTime : this.clock;
  }

  /** Moment of the video to show, if the app decodes it itself. It goes on counting when the video starts over. */
  get feedTime(): number | undefined {
    if (!this.own) return undefined;
    const { time, at } = this.own;
    return at === undefined ? time : time + (performance.now() - at) / 1000;
  }

  /** Rewinding with pictures that the app decodes, not with the video element. */
  get rewinding(): boolean {
    return this.jump !== undefined && this.ownRewind;
  }

  /** The same, also while everything is frozen. */
  get ownRewind(): boolean {
    return this.mode === 'rewind' && this.feed?.rewinder !== undefined && !this.feed.rewinder.failed;
  }

  /** The tape is really running, not waiting for the first pictures. */
  get moving(): boolean {
    return this.running && this.mode !== 'pause' && (!this.own || this.own.at !== undefined);
  }

  load(video: HTMLVideoElement | undefined, feed?: VideoFeed): void {
    this.video = video;
    this.feed = feed;
    this.own = undefined;
    this.clock = 0;
    this.jump = this.trial = undefined;
    this.first = true;
    this.changed = performance.now();
    if (video) video.playbackRate = 1;
    if (this.mode !== 'play') {
      this.mode = 'play';
      this.onChange(this.mode);
    }
  }

  /** Shows the display of the recorder again, as if Play had just been pressed. */
  touch(): void {
    this.changed = performance.now();
    this.first = true;
  }

  /** A button of the recorder: a search begins slowly, and every further press of its button makes it faster. */
  async press(mode: DeckMode): Promise<void> {
    if (mode !== this.mode) {
      await this.set(mode);
    } else if (mode === 'forward' || mode === 'rewind') {
      const next = SEARCH_RATES.find((rate) => rate > this.searchRate && rate <= this.topRate);
      if (next) await this.change(mode, next);
    } else if (mode === 'play') {
      // Play pressed again brings the display back.
      this.touch();
    }
  }

  async set(mode: DeckMode): Promise<void> {
    if (mode !== this.mode) await this.change(mode, SEARCH_RATES[0]);
  }

  private async change(mode: DeckMode, searchRate: number): Promise<void> {
    // The place on the tape follows from the speed until now.
    if (this.video && this.jump) this.video.currentTime = this.jumpTarget();
    this.mode = mode;
    this.searchRate = searchRate;
    this.first = false;
    this.changed = performance.now();
    this.onChange(mode);
    await this.apply();
  }

  /** Follows the whole simulation, which can be frozen in any mode. */
  async setRunning(running: boolean): Promise<void> {
    if (this.video && this.jump) this.video.currentTime = this.jumpTarget();
    this.running = running;
    this.last = performance.now();
    await this.apply();
  }

  private async apply(): Promise<void> {
    const { video, mode } = this;
    this.jump = this.trial = undefined;
    if (!video) return;
    if (this.useFeed(video)) return;
    if (!this.running || mode === 'pause') {
      video.pause();
      return;
    }
    if (mode === 'rewind') {
      this.startJumping();
      return;
    }
    try {
      video.playbackRate = this.rate;
      this.trial = mode === 'forward' ? { time: video.currentTime, at: performance.now() } : undefined;
    } catch {
      this.startJumping();
      return;
    }
    await video.play();
  }

  /**
   * At normal speed and in pause the pictures come from the feed and the video element rests. For
   * searching, the element is better at leaving out pictures.
   */
  private useFeed(video: HTMLVideoElement): boolean {
    const { feed, mode } = this;
    if (feed && !feed.failed && (mode === 'play' || mode === 'pause')) {
      video.pause();
      if (this.own) {
        this.own = { time: this.feedTime!, at: undefined };
      } else {
        this.own = { time: video.currentTime, at: undefined };
        feed.start(video.currentTime);
      }
      this.startClock();
      return true;
    }
    if (this.own) {
      video.currentTime = this.position;
      this.own = undefined;
      feed!.stop();
    }
    return false;
  }

  /** Time only begins to run when there are pictures. */
  private startClock(): void {
    const { own, feed } = this;
    if (own && own.at === undefined && this.running && this.mode === 'play' && feed!.ready) own.at = performance.now();
  }

  private startJumping(): void {
    this.trial = undefined;
    this.video!.pause();
    this.video!.playbackRate = 1;
    this.jump = { time: this.video!.currentTime, at: performance.now() };
  }

  private jumpTarget(): number {
    const { time, at } = this.jump!;
    const target = time + (this.rate * (performance.now() - at)) / 1000;
    const length = this.video?.duration || Infinity;
    return Number.isFinite(length) && target > length ? target % length : Math.max(0, target);
  }

  /** Has to be called for every screen refresh. */
  tick(): void {
    const now = performance.now();
    const step = (now - this.last) / 1000;
    this.last = now;
    if (!this.running) return;
    const { video } = this;
    if (this.own) {
      if (this.feed!.failed) void this.apply().catch(() => {});
      else this.startClock();
    } else if (!video) {
      this.clock = Math.max(0, this.clock + this.rate * step);
    } else if (this.trial && now - this.trial.at > TRIAL_MS) {
      const done = video.currentTime - this.trial.time;
      const wanted = (this.rate * (now - this.trial.at)) / 1000;
      this.trial = undefined;
      // A negative distance means that the video has started over, so it is fast enough.
      if (done >= 0 && done < wanted * 0.5) this.startJumping();
    } else if (this.jump && !this.rewinding && !video.seeking && ++this.landed > SHOWN_REFRESHES) {
      this.landed = 0;
      video.currentTime = this.jumpTarget();
    }
    // At the beginning of the tape recorders change to playback.
    if (this.mode === 'rewind' && this.position <= 0) void this.set('play').catch(() => {});
  }
}
