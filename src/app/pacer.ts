interface Part {
  run: () => void;
  /** Time in fields when the result is needed. */
  due: number;
}

/**
 * Spreads the work for a picture over several refreshes. At 240 Hz a refresh takes 4 ms. If a whole frame
 * were computed in one of them, the screen would miss it, and a part of the picture would stay dark.
 */
export class Pacer {
  private parts: Part[] = [];

  get waiting(): number {
    return this.parts.length;
  }

  add(due: number, ...runs: (() => void)[]): void {
    this.parts.push(...runs.map((run) => ({ run, due })));
  }

  /**
   * Has to be called once per refresh, `steps` times per field. Does as little as possible, but enough to
   * be ready one refresh early. `done` is what this refresh has already done, in parts.
   */
  work(time: number, steps: number, done = 0): void {
    let count = 0;
    this.parts.forEach(({ due }, i) => {
      const left = Math.max(1, Math.ceil((due - time) * steps - 1e-3) - 1);
      count = Math.max(count, Math.ceil((i + 1 + done) / left));
    });
    for (const { run } of this.parts.splice(0, Math.max(0, count - done))) run();
  }

  /** Does everything now. */
  flush(): void {
    for (const { run } of this.parts.splice(0)) run();
  }

  clear(): void {
    this.parts = [];
  }
}
