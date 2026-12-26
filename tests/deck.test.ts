import { describe, expect, it } from 'vitest';
import { SoundPipeline } from '../src/app/sound-pipeline';
import { defaults, toOsd, toSettings } from '../src/app/controls';
import { Deck } from '../src/app/deck';
import { canWrite, osdText } from '../src/app/osd';
import { HISTORY_SLOTS, SearchHistory } from '../src/app/search-history';
import { headLevel, headPosition, searchStrips } from '../src/signal/head-path';
import { TAPE_DEFAULTS } from '../src/signal/settings';
import type { TapeSettings } from '../src/signal/settings';
import { NTSC, PAL } from '../src/signal/standards';
import { ENVELOPE_STEP, tapeMotion } from '../src/signal/tape';
import { rms } from './helpers';

const tape = (s: Partial<TapeSettings>): TapeSettings => ({ ...TAPE_DEFAULTS, on: true, wear: 0, ...s });
const levels = (s: TapeSettings, second = false) =>
  Array.from({ length: 400 }, (_, i) => headLevel(s, headPosition(s, (i + 0.5) / 400, second, 0)));
/** Separate stretches where hardly any signal is left. */
const bars = (l: number[]) => l.filter((v, i) => v < 0.3 && (i === 0 || l[i - 1]! >= 0.3)).length;

describe('path of the heads', () => {
  it('stays on its track at normal speed', () => {
    expect(Math.min(...levels(tape({})))).toBe(1);
  });

  it.each([[3, 1], [5, 2], [7, 3], [9, 4], [-3, 2], [-5, 3], [-7, 4], [-9, 5]])('crosses noise at %i times speed, %i bars', (rate, count) => {
    expect(bars(levels(tape({ rate })))).toBe(count);
  });

  it('leaves noise at the edges of a still picture with two heads, not with four', () => {
    const first = levels(tape({ rate: 0 })), second = levels(tape({ rate: 0 }), true);
    expect(first[340]).toBeLessThan(0.2); // near the bottom
    expect(Math.min(...first.slice(0, 260))).toBeGreaterThan(0.3);
    expect(second[2]).toBeLessThan(0.3); // at the top
    expect(Math.min(...levels(tape({ rate: 0, heads: 4 })))).toBeGreaterThan(0.3);
  });

  it('loses the picture for a moment after a change of speed', () => {
    const through = [1, 0.8, 0.6, 0.4, 0.2, 0].map((unrest) => levels(tape({ unrest }))[200]!);
    expect(Math.min(...through)).toBeLessThan(0.3);
    expect(through.at(-1)).toBe(1);
  });
});

describe.each([PAL, NTSC])('$name search', (std) => {
  it('splits the picture into strips without gaps', () => {
    const strips = searchStrips(std, tape({ rate: 9 }), 0);
    expect(strips.length).toBeGreaterThanOrEqual(4);
    expect(strips[0]!.from).toBe(0);
    expect(strips.at(-1)!.to).toBe(std.activeRows);
    strips.slice(1).forEach((s, i) => {
      expect(s.from).toBe(strips[i]!.to);
      expect(s.height).toBeGreaterThan(strips[i]!.height);
    });
    expect(searchStrips(std, tape({}), 0)).toHaveLength(1);
  });

  it('only affects the last copy', () => {
    const s = tape({ rate: 7, generations: 2 });
    const lowest = (generation: number) => {
      const { envelope } = tapeMotion(std, s, 3, generation);
      return envelope.filter((v) => v < 0.3).length * ENVELOPE_STEP / std.samplesPerFrame;
    };
    expect(lowest(0)).toBeLessThan(0.01);
    expect(lowest(1)).toBeGreaterThan(0.1);
  });
});

describe('search buttons', () => {
  it('begin slowly and get faster with every press, up to the limit', async () => {
    const deck = new Deck();
    const shown: number[] = [];
    deck.onChange = () => shown.push(deck.rate);
    for (let i = 0; i < 5; i++) await deck.press('forward');
    expect(shown).toEqual([3, 5, 7, 9]);
    await deck.press('rewind');
    expect(deck.rate).toBe(-3);
    deck.topRate = 5;
    for (let i = 0; i < 3; i++) await deck.press('rewind');
    expect(deck.rate).toBe(-5);
    await deck.press('play');
    await deck.press('forward');
    expect(deck.rate).toBe(3);
  });
});

describe('sound of the recorder', () => {
  it('is muted at every speed but the normal one', () => {
    const settings = toSettings({ ...defaults(), 'tape.on': true }, PAL);
    const heard = (extra: Partial<TapeSettings>) => {
      const audio = Float32Array.from({ length: 9600 }, (_, i) => 0.3 * Math.sin(i / 8));
      return rms(new SoundPipeline(PAL).send([audio, audio], { ...settings, tape: { ...settings.tape, ...extra } }).taped[0]);
    };
    expect(heard({})).toBeGreaterThan(0.1);
    for (const rate of [0, 7, -7]) expect(heard({ rate })).toBe(0);
    expect(heard({ unrest: 0.9 })).toBe(0);
  });
});

describe('display of the recorder', () => {
  const values = { ...defaults(), 'tape.on': true, 'osd.on': true };
  it('needs a tape', () => {
    expect(toOsd({ ...values, 'tape.on': false })).toBeUndefined();
    expect(toOsd(values)).toMatchObject({ show: 'both', hide: true, tapeSpeed: 'SP' });
  });
  it('shows status, speed and counter', () => {
    expect(osdText(toOsd(values)!, 'play', 1, 3754.9)).toEqual({ status: 'PLAY >', speed: 'SP', counter: '1:02:34' });
    expect(osdText(toOsd({ ...values, osdShow: 'counter' })!, 'pause', 1, 0)).toEqual({ status: '', speed: '', counter: '0:00:00' });
  });
  it('disappears during playback only, and only if wanted', () => {
    const s = toOsd(values)!;
    expect(osdText(s, 'play', 4.9, 9).status).toBe('PLAY >');
    expect(osdText(s, 'play', 5, 9)).toEqual({ status: '', speed: '', counter: '' });
    expect(osdText(s, 'pause', 60, 9).status).toBe('PAUSE =');
    expect(osdText({ ...s, hide: false }, 'play', 60, 9).status).toBe('PLAY >');
  });
  it('has a character for everything it writes', () => {
    for (const mode of ['play', 'pause', 'forward', 'rewind'] as const) {
      for (const tapeSpeed of ['SP', 'LP', 'EP']) {
        const { status, speed, counter } = osdText({ ...toOsd(values)!, tapeSpeed }, mode, 0, 45_678_901);
        expect(canWrite(status + speed + counter + '0123456789')).toBe(true);
      }
    }
  });
});

describe('pictures kept for searching', () => {
  it('reuses its slots and gives lower strips later pictures', () => {
    const history = new SearchHistory();
    const slots = [0, 10, 20, 30, 40, 50].map((at) => history.add(at));
    expect(slots).toEqual([0, 1, 2, 3, 0, 1]);
    expect(Math.max(...slots)).toBeLessThan(HISTORY_SLOTS);
    // Slots now hold 20, 30, 40 and 50 ms.
    const strips = [{ from: 0, to: 100, height: 0 }, { from: 100, to: 200, height: 0.5 }, { from: 200, to: 300, height: 1 }];
    expect(history.choose(strips, 20, 50).map((s) => s.slot)).toEqual([3, 0, 1]);
  });
});
