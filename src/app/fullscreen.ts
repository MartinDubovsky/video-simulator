/** Time after which the buttons disappear. */
const IDLE_MS = 2500;

/**
 * Shows one element over the whole screen. Browsers without full screen for ordinary elements,
 * such as Safari on iPhone, get the element spread over the whole page instead.
 */
export class Fullscreen {
  active = false;
  private timer = 0;
  private lock: WakeLockSentinel | undefined;

  constructor(private readonly element: HTMLElement, private readonly onChange: (active: boolean) => void) {
    document.addEventListener('fullscreenchange', () => {
      if (this.active && !document.fullscreenElement) this.apply(false);
    });
    for (const type of ['pointermove', 'pointerdown', 'focusin']) element.addEventListener(type, () => this.wake());
  }

  async toggle(): Promise<void> {
    if (this.active) {
      if (document.fullscreenElement) await document.exitFullscreen();
      this.apply(false);
      return;
    }
    try {
      await this.element.requestFullscreen?.({ navigationUI: 'hide' });
    } catch {
      // Refused: filling the page is still better than nothing.
    }
    this.apply(true);
  }

  private apply(active: boolean): void {
    if (active === this.active) return;
    this.active = active;
    document.body.classList.toggle('fullscreen', active);
    this.onChange(active);
    if (active) {
      this.wake();
      navigator.wakeLock?.request('screen').then((lock) => {
        if (this.active) this.lock = lock;
        else void lock.release();
      }).catch(() => {}); // the screen may turn off, nothing else changes
    } else {
      void this.lock?.release().catch(() => {});
      this.lock = undefined;
    }
  }

  private wake(): void {
    this.element.classList.remove('idle');
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.element.classList.add('idle'), IDLE_MS);
  }
}
