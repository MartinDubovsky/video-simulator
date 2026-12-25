import type { Strip } from '../signal/head-path';

/** The last few pictures of the source, because a searching head reads from several moments in one field. */
export class SearchHistory {
  private readonly entries: { canvas: HTMLCanvasElement; at: number }[] = [];

  add(draw: (ctx: CanvasRenderingContext2D) => void, width: number, height: number, now: number): void {
    // The oldest canvas is used again.
    const entry = this.entries.length >= 4 ? this.entries.shift()! : { canvas: document.createElement('canvas'), at: 0 };
    const { canvas } = entry;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    draw(canvas.getContext('2d')!);
    entry.at = now;
    this.entries.push(entry);
  }

  /** Puts a field together from its strips. The lower ones were read later. */
  compose(ctx: CanvasRenderingContext2D, strips: Strip[], fieldMs: number, now: number): void {
    const { width } = ctx.canvas;
    for (const { from, to, height } of strips) {
      const wanted = now - (1 - height) * fieldMs;
      const best = this.entries.reduce((a, b) => (Math.abs(b.at - wanted) < Math.abs(a.at - wanted) ? b : a));
      ctx.drawImage(best.canvas, 0, from, width, to - from, 0, from, width, to - from);
    }
  }

  get empty(): boolean {
    return this.entries.length === 0;
  }

  clear(): void {
    this.entries.length = 0;
  }
}
