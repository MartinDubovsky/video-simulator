import { SOURCE_WIDTH } from '../signal/picture';
import type { Standard } from '../signal/standards';
import type { DeckMode } from './deck';

export interface OsdSettings {
  show: 'both' | 'status' | 'counter';
  /** Hide a few seconds after playback has started. */
  hide: boolean;
  color: 'white' | 'green';
  tapeSpeed: string;
}

export interface OsdText {
  status: string;
  speed: string;
  counter: string;
}

/** Seconds until the display disappears during playback. */
export const OSD_SECONDS = 5;

const STATUS: Record<DeckMode, string> = { play: 'PLAY >', pause: 'PAUSE =', forward: 'FF >>', rewind: 'REW <<' };

/** What a home recorder shows at a moment. Empty strings are left out. */
export function osdText(s: OsdSettings, mode: DeckMode, since: number, seconds: number): OsdText {
  if (s.hide && mode === 'play' && since >= OSD_SECONDS) return { status: '', speed: '', counter: '' };
  const t = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, '0');
  const status = s.show !== 'counter';
  return {
    status: status ? STATUS[mode] : '',
    speed: status ? s.tapeSpeed : '',
    counter: s.show === 'status' ? '' : `${Math.floor(t / 3600)}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}`,
  };
}

/** Dots of a character generator, five by seven. `>`, `<` and `=` are the symbols for play, back and pause. */
const FONT: Record<string, string> = {
  A: '01110 10001 10001 11111 10001 10001 10001',
  E: '11111 10000 10000 11110 10000 10000 11111',
  F: '11111 10000 10000 11110 10000 10000 10000',
  L: '10000 10000 10000 10000 10000 10000 11111',
  P: '11110 10001 10001 11110 10000 10000 10000',
  R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110',
  U: '10001 10001 10001 10001 10001 10001 01110',
  W: '10001 10001 10001 10101 10101 11011 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100',
  0: '01110 10001 10011 10101 11001 10001 01110',
  1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00110 01000 10000 11111',
  3: '11110 00001 00001 01110 00001 00001 11110',
  4: '00010 00110 01010 10010 11111 00010 00010',
  5: '11111 10000 11110 00001 00001 10001 01110',
  6: '00110 01000 10000 11110 10001 10001 01110',
  7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110',
  9: '01110 10001 10001 01111 00001 00010 01100',
  ':': '00000 00100 00100 00000 00100 00100 00000',
  '>': '10000 11000 11100 11110 11100 11000 10000',
  '<': '00001 00011 00111 01111 00111 00011 00001',
  '=': '11011 11011 11011 11011 11011 11011 11011',
  ' ': '00000 00000 00000 00000 00000 00000 00000',
};
export const canWrite = (text: string): boolean => [...text].every((c) => c in FONT);

/** Size of a dot: three lines of each field high, and square on a 4:3 screen. */
const DOT_HEIGHT = 6;
const DOT_WIDTH = 7;
const COLORS = { white: '#ebebeb', green: '#30d050' };

/** Draws the display of the recorder. The picture is empty wherever there is no character. */
export class Osd {
  private readonly canvas = document.createElement('canvas');
  private key = '';

  /** Returns a picture when it has changed since the last call. */
  render(std: Standard, s: OsdSettings, text: OsdText): HTMLCanvasElement | undefined {
    const key = [std.name, s.color, text.status, text.speed, text.counter].join('|');
    if (key === this.key) return undefined;
    this.key = key;
    const { canvas } = this;
    canvas.width = SOURCE_WIDTH;
    canvas.height = std.activeRows; // also clears it
    const ctx = canvas.getContext('2d')!;
    const top = 2 * Math.round(std.activeRows * 0.055);
    const bottom = 2 * Math.round(std.activeRows * 0.445) - 7 * DOT_HEIGHT;
    const left = Math.round(SOURCE_WIDTH * 0.1);
    const widthOf = (t: string) => (t.length * 6 - 1) * DOT_WIDTH;
    this.write(ctx, s, text.status, left, top);
    this.write(ctx, s, text.speed, left, bottom);
    this.write(ctx, s, text.counter, SOURCE_WIDTH - left - widthOf(text.counter), bottom);
    return canvas;
  }

  /** Makes the next `render` return a picture in any case, for a new signal chain. */
  forget(): void {
    this.key = '';
  }

  private write(ctx: CanvasRenderingContext2D, s: OsdSettings, text: string, x: number, y: number): void {
    const dots: [number, number][] = [];
    [...text].forEach((char, i) => {
      (FONT[char] ?? FONT[' ']!).split(' ').forEach((row, r) => {
        [...row].forEach((dot, c) => {
          if (dot === '1') dots.push([x + (i * 6 + c) * DOT_WIDTH, y + r * DOT_HEIGHT]);
        });
      });
    });
    // A dark edge keeps the characters readable on a bright picture.
    ctx.fillStyle = '#080808';
    for (const [dx, dy] of dots) ctx.fillRect(dx - 4, dy - 2, DOT_WIDTH + 8, DOT_HEIGHT + 4);
    ctx.fillStyle = COLORS[s.color];
    for (const [dx, dy] of dots) ctx.fillRect(dx, dy, DOT_WIDTH, DOT_HEIGHT);
  }
}
