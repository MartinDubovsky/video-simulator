import { FONT } from './font';
import { SOURCE_WIDTH, makePicture } from './picture';
import type { Picture } from './picture';
import type { Standard } from './standards';

type Rgb = readonly [number, number, number];
const grey = (v: number): Rgb => [v, v, v];
/** Colour from its brightness and its differences R−Y and B−Y. */
const fromDifferences = (y: number, ry: number, by: number): Rgb =>
  [y + ry, y - (0.299 * ry + 0.114 * by) / 0.587, y + by];
const BARS_75 = [[1, 1, 0], [0, 1, 1], [0, 1, 0], [1, 0, 1], [1, 0, 0], [0, 0, 1]].map(
  ([r, g, b]) => [r! * 0.75, g! * 0.75, b! * 0.75] as const);

/** Black has to lie a little above zero here, because sources cannot be darker than that. */
const PLUGE_BLACK = 0.04;

/** SMPTE colour bars (EG 1): bars, reversed blue bars, and −I, white, +Q and PLUGE at the bottom. */
export function smpteBars(std: Standard): Picture {
  const black = grey(PLUGE_BLACK);
  const [yellow, cyan, green, magenta, red, blue] = BARS_75 as [Rgb, Rgb, Rgb, Rgb, Rgb, Rgb];
  const white = grey(0.75);
  const top = [white, yellow, cyan, green, magenta, red, blue];
  const middle = [blue, black, magenta, black, cyan, black, white];
  // The axes of American colour. They are raised just so far that no colour becomes negative.
  const minusI: Rgb = [0, 0.246, 0.413];
  const plusQ: Rgb = [0.254, 0, 0.47];
  return makePicture(SOURCE_WIDTH, std.activeRows, (x, y) => {
    const bar = Math.min(6, Math.floor(x * 7));
    if (y < 0.67) return top[bar]!;
    if (y < 0.75) return middle[bar]!;
    if (bar < 5) return [minusI, grey(1), plusQ, black][Math.min(3, Math.floor((x * 28) / 5))]!;
    // Blacker than black, black, and slightly brighter: only the last one may be seen on a well adjusted set.
    if (bar === 5) return grey([0, PLUGE_BLACK, 2 * PLUGE_BLACK][Math.min(2, Math.floor((x * 7 - 5) * 3))]!);
    return black;
  });
}

/** Lines per square of the grid, for 576 visible lines. */
const SQUARE = 42 / 576;
/** Half the width of a grid line, in squares: about 230 ns, or two lines high. */
const LINE_X = 1.6 / 42;
const LINE_Y = 1 / 42;
/** Frequencies of the gratings in MHz. NTSC has less room below its colour carrier. */
const GRATINGS = { PAL: [0.8, 1.8, 2.8, 3.8, 4.8], NTSC: [0.5, 1, 2, 3, 4] };

/**
 * Circle test card after the published description of the Philips PM5544, the pattern that most of Europe
 * saw before the programmes began. Every row tests something else; the help lists them.
 */
export function circleCard(std: Standard): Picture {
  const seconds = std.activeSamples / std.sampleRate;
  const perSquare = (seconds * SQUARE * 3) / 4;
  const gratings = std.name === 'PAL' ? GRATINGS.PAL : GRATINGS.NTSC;
  const text = `${std.name} ${std.lines}`;
  const { width, height } = { width: SOURCE_WIDTH, height: std.activeRows };

  /** `x` and `y` in squares from the centre. */
  const inside = (x: number, y: number): Rgb => {
    const box = Math.abs(x) < 2.5;
    // Black block on white: smearing to its right shows errors at low frequencies.
    if (y < -4.5) return grey(1);
    if (y < -3.5) return grey(box ? letter(text, x / 5 + 0.5, y + 4.5) : 1);
    // Square wave of 250 kHz: rounded or ringing edges.
    if (y < -2.5) return grey(Math.floor((x * perSquare * 0.5e6) + 1000) % 2 === 0 ? 0 : 0.75);
    if (y < -0.5) return BARS_75[Math.min(5, Math.max(0, Math.floor(x / 2 + 3)))]!;
    // Lines for the convergence of the three beams. The middle one shows whether the fields interlace.
    if (y < 0.5) return grey(Math.abs(y) < LINE_Y || Math.abs(x - Math.round(x)) < LINE_X ? 1 : 0);
    if (y < 2.5) {
      const band = Math.min(4, Math.max(0, Math.floor((x + 6) / 2.4)));
      const from = (x + 6 - band * 2.4) * perSquare;
      return grey(0.5 - 0.5 * Math.cos(2 * Math.PI * gratings[band]! * 1e6 * from));
    }
    if (y < 3.5) return grey(Math.min(5, Math.max(0, Math.floor(x / 2 + 3))) / 5);
    // A needle on white: echoes and lost detail.
    if (y < 4.5) return grey(box || Math.abs(x + 3.2) < LINE_X ? 0 : 1);
    // Red on yellow: colour that arrives late moves sideways.
    return Math.abs(x) < 1.25 ? BARS_75[4]! : BARS_75[0]!;
  };

  const outside = (x: number, y: number, row: number): Rgb => {
    const [ax, ay] = [Math.abs(x), Math.abs(y)];
    // Blocks around the edge: a cut picture, and how the clamp and the sync separator take the changes.
    if (ay > 6.5 || ax > 8.75) return grey((Math.floor(x + 100) + Math.floor(y + 100.5)) % 2 === 0 ? 1 : 0);
    const line = Math.abs(x - Math.round(x)) < LINE_X || Math.abs(ay - Math.floor(ay) - 0.5) < LINE_Y;
    const sign = y < 0 ? 1 : -1;
    if (ax > 6 && ax < 8 && ay < 5.5) {
      if (line) return grey(1);
      // Without its green difference a colour shows errors of the decoder matrix.
      if (ay > 4.5) return fromDifferences(0.5, -0.194 / 0.509 * 0.4 * sign, 0.4 * sign);
      const column = (s: number) => (x < 0 ? fromDifferences(0.5, 0.35 * s, 0) : fromDifferences(0.5, 0, 0.4 * s));
      if (ax > 7) return column(sign);
      // Opposite colours in neighbouring lines of a field: the PAL delay line turns them into grey.
      if (std.name === 'PAL') return column(Math.floor(row / 2) % 2 === 0 ? 1 : -1);
    }
    return grey(line ? 1 : 0.5);
  };

  return makePicture(width, height, (u, v) => {
    const x = (u - 0.5) / (SQUARE * 0.75);
    const y = (v - 0.5) / SQUARE;
    const row = Math.floor(v * height);
    // A soft edge of one pixel keeps the circle round.
    const edge = Math.min(1, Math.max(0, (6 - Math.hypot(x, y)) * 42 + 0.5));
    if (edge === 1) return inside(x, y);
    if (edge === 0) return outside(x, y, row);
    const [a, b] = [inside(x, y), outside(x, y, row)];
    return [0, 1, 2].map((c) => a[c]! * edge + b[c]! * (1 - edge)) as [number, number, number];
  });
}

/** White dots of a text in a box, whose place is given from 0 to 1. */
function letter(text: string, x: number, y: number): number {
  const columns = text.length * 6 + 3;
  const column = Math.floor(x * columns) - 2;
  const row = Math.floor(y * 11) - 2;
  const glyph = FONT[text[Math.floor(column / 6)] ?? ' '] ?? FONT[' ']!;
  return column >= 0 && row >= 0 && row < 7 && glyph.split(' ')[row]![((column % 6) + 6) % 6] === '1' ? 1 : 0;
}
