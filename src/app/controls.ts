import type { DisplaySettings } from '../gpu/chain';
import type { ChainSettings } from '../gpu/params';
import { DECODER_DEFAULTS, NO_IMPAIRMENT, noiseFromSnr } from '../signal/settings';
import type { Standard } from '../signal/standards';

export type Value = number | string | boolean;
export type Values = Record<string, Value>;
export type Section = 'source' | 'encoder' | 'impairments' | 'decoder' | 'display';

/** Shown only while another setting has this value. */
type When = readonly [id: string, value: Value];

interface Common {
  id: string;
  label: string;
  when?: When;
}
export interface Range extends Common {
  kind: 'range';
  min: number;
  max: number;
  step: number;
  unit: string;
  value: number;
}
export interface Choice extends Common {
  kind: 'choice';
  options: readonly (readonly [value: string, label: string])[];
  value: string;
}
export type Control = Range | Choice;

/** A block of controls with one explanation. With `on`, the block has a switch. */
export interface Block {
  section: Section;
  id: string;
  title: string;
  help: string;
  on?: boolean;
  when?: When;
  controls: readonly Control[];
}

const range = (id: string, label: string, value: number, min: number, max: number, step: number, unit: string): Range =>
  ({ kind: 'range', id, label, value, min, max, step, unit });
const choice = (id: string, label: string, value: string, ...options: [string, string][]): Choice =>
  ({ kind: 'choice', id, label, value, options });

/** Every setting of the app. The interface and the defaults are both built from this table. */
export const BLOCKS: readonly Block[] = [
  {
    section: 'source', id: 'standard', title: 'TV standard',
    help: 'PAL sends 625 lines 25 times a second, NTSC 525 lines about 30 times. They also protect colour differently.',
    controls: [choice('std', 'Standard', 'PAL', ['PAL', 'PAL'], ['NTSC', 'NTSC'])],
  },
  {
    section: 'source', id: 'motion', title: 'Motion',
    help: 'Film takes both fields from one moment. Video takes them half a frame apart, for smoother motion and real interlace flicker.',
    controls: [choice('motion', 'Fields', 'film', ['film', 'Film'], ['video', 'Video'])],
  },
  {
    section: 'source', id: 'fit', title: 'Shape',
    help: 'Analog TV is 4:3. Wider or taller pictures are cropped, or shown whole with black bars.',
    controls: [choice('fit', 'Fit', 'crop', ['crop', 'Crop'], ['letterbox', 'Black bars'])],
  },
  {
    section: 'encoder', id: 'chroma', title: 'Colour',
    help: 'Colour gets far less bandwidth than brightness, so it smears sideways. NTSC gives its Q component even less.',
    controls: [
      range('chromaMhz', 'Colour bandwidth', 1.3, 0.3, 3, 0.1, 'MHz'),
      range('saturation', 'Saturation', 100, 0, 200, 1, '%'),
    ],
  },
  {
    section: 'impairments', id: 'noise', title: 'Noise', on: false,
    help: 'Random voltage added to the signal, as from a weak antenna. In the colour band it turns into coloured blotches.',
    controls: [range('snr', 'Signal-to-noise ratio', 26, 0, 50, 1, 'dB')],
  },
  {
    section: 'impairments', id: 'band', title: 'Bandwidth limit', on: false,
    help: 'Removes high frequencies. Fine detail goes first, and below the subcarrier the colour goes too.',
    controls: [range('bandMhz', 'Bandwidth', 4, 1, 7, 0.1, 'MHz')],
  },
  {
    section: 'impairments', id: 'echo', title: 'Reflection', on: false,
    help: 'A delayed copy of the signal, as when it bounces off a building. Shows as a ghost to the right.',
    controls: [
      range('echoUs', 'Delay', 1.5, 0.1, 10, 0.05, 'µs'),
      range('echoLevel', 'Strength, negative = inverted', 30, -80, 80, 1, '%'),
    ],
  },
  {
    section: 'impairments', id: 'carrier', title: 'Interfering carrier', on: false,
    help: 'A steady foreign signal, such as another transmitter. Draws a pattern; near the subcarrier it also makes false colour.',
    controls: [
      range('carrierMhz', 'Frequency', 2.1, 0.05, 7, 0.01, 'MHz'),
      range('carrierLevel', 'Level', 8, 0, 60, 1, '%'),
    ],
  },
  {
    section: 'impairments', id: 'hum', title: 'Mains hum', on: false,
    help: 'Mains voltage leaking into the signal. Turn off the decoder’s black-level clamp to see its full effect.',
    controls: [
      choice('humHz', 'Frequency', '50', ['50', '50 Hz'], ['60', '60 Hz']),
      range('humLevel', 'Level', 25, 0, 80, 1, '%'),
    ],
  },
  {
    section: 'impairments', id: 'phase', title: 'Subcarrier phase error', on: false,
    help: 'Turns the colour of the picture against the burst. NTSC changes hue, PAL cancels the error between lines.',
    controls: [
      range('phaseDeg', 'Constant error', 25, -90, 90, 1, '°'),
      range('phaseDiffDeg', 'Extra error at white', 0, -60, 60, 1, '°'),
    ],
  },
  {
    section: 'impairments', id: 'level', title: 'Signal level', on: false,
    help: 'Too weak or too strong a signal. Automatic gain corrects it, but also lifts the noise.',
    controls: [range('levelPct', 'Level', 40, 10, 200, 1, '%')],
  },
  {
    section: 'impairments', id: 'clip', title: 'Sync clipping', on: false,
    help: 'Cuts off the bottom of the sync pulses, as an overloaded amplifier does. Add noise and the picture starts to tear.',
    controls: [range('clipPct', 'Sync that remains', 25, 0, 100, 1, '%')],
  },
  {
    section: 'impairments', id: 'jitter', title: 'Line jitter', on: false,
    help: 'Every line arrives slightly early or late. A slow flywheel in the decoder shows it as ragged edges.',
    controls: [range('jitterNs', 'Typical displacement', 150, 0, 2000, 10, 'ns')],
  },
  {
    section: 'impairments', id: 'random', title: 'Random seed',
    help: 'The same number always gives exactly the same noise and jitter, so experiments can be repeated.',
    controls: [range('seed', 'Seed', 1, 1, 99, 1, '')],
  },
  {
    section: 'decoder', id: 'separation', title: 'Brightness and colour separation',
    help: 'A notch simply cuts out the colour band. A comb compares lines: sharper, but wrong where the picture changes vertically.',
    controls: [choice('separation', 'Filter', 'notch', ['notch', 'Notch'], ['comb', 'Comb'])],
  },
  {
    section: 'decoder', id: 'pal', title: 'PAL decoder', when: ['std', 'PAL'],
    help: 'The delay line averages colour with the previous line and cancels phase errors. Without it they show as Hanover bars.',
    controls: [choice('palMode', 'Type', 'delay-line', ['delay-line', 'Delay line'], ['simple', 'Simple'])],
  },
  {
    section: 'decoder', id: 'tint', title: 'Tint', when: ['std', 'NTSC'],
    help: 'The knob that NTSC sets needed: turns all hues by the same angle to undo a phase error.',
    controls: [range('hue', 'Tint', 0, -90, 90, 1, '°')],
  },
  {
    section: 'decoder', id: 'agc', title: 'Automatic gain', on: DECODER_DEFAULTS.agc,
    help: 'Measures the depth of the sync pulses and brings the signal to its nominal level.',
    controls: [],
  },
  {
    section: 'decoder', id: 'clamp', title: 'Black-level clamp', on: DECODER_DEFAULTS.clamp,
    help: 'Sets black anew on every line, which removes slow disturbances such as hum.',
    controls: [],
  },
  {
    section: 'decoder', id: 'killer', title: 'Colour killer', on: DECODER_DEFAULTS.colorKiller,
    help: 'Switches to black and white when the colour burst is too weak, instead of showing coloured noise.',
    controls: [],
  },
  {
    section: 'decoder', id: 'hold', title: 'Sync and colour lock',
    help: 'How many lines the decoder averages. High values ignore noise but follow real timing changes slowly.',
    controls: [
      range('flywheel', 'Horizontal flywheel', DECODER_DEFAULTS.flywheel, 1, 60, 1, 'lines'),
      range('burstLock', 'Colour reference', DECODER_DEFAULTS.burstLock, 1, 100, 1, 'lines'),
      range('roll', 'Roll when sync is lost', DECODER_DEFAULTS.roll, -30, 30, 1, 'lines/frame'),
    ],
  },
  {
    section: 'display', id: 'area', title: 'Visible area',
    help: 'TV sets hide the picture’s edges behind their frame. Full signal shows everything the beam scans: blanking, sync pulses and colour burst.',
    controls: [choice('area', 'Area', 'picture', ['cropped', 'Like a TV'], ['picture', 'Picture'], ['full', 'Full signal'])],
  },
  {
    section: 'display', id: 'reveal', title: 'Brighten blanking', on: true, when: ['area', 'full'],
    help: 'Lifts only the area outside the picture. Blanking turns grey and the sync pulses, which are blacker than black, stay black.',
    controls: [],
  },
  {
    section: 'display', id: 'scan', title: 'Scanlines', on: false,
    help: 'Draws every line as the soft stripe of an electron beam, wider where it is brighter. Clearest with a large picture.',
    controls: [
      range('scanStrength', 'Strength', 80, 0, 100, 1, '%'),
      choice('scanMode', 'Movement', 'steady', ['steady', 'Steady'], ['interlaced', 'Interlaced']),
      { ...range('afterglow', 'Afterglow of the previous field', 35, 0, 100, 1, '%'), when: ['scanMode', 'interlaced'] },
    ],
  },
];

/** Default of every control, and of every block switch under `<block>.on`. */
export function defaults(): Values {
  const values: Values = {};
  for (const block of BLOCKS) {
    if (block.on !== undefined) values[`${block.id}.on`] = block.on;
    for (const c of block.controls) values[c.id] = c.value;
  }
  return values;
}

export function toDisplay(v: Values): DisplaySettings {
  return {
    area: v.area === 'full' || v.area === 'cropped' ? v.area : 'picture',
    reveal: v['reveal.on'] === true,
    scan: v['scan.on'] !== true ? 'off' : v.scanMode === 'interlaced' ? 'interlaced' : 'steady',
    strength: Number(v.scanStrength) / 100,
    afterglow: Number(v.afterglow) / 100,
  };
}

/** Turns what the user sees into what the signal chain needs. */
export function toSettings(v: Values, std: Standard): ChainSettings {
  const num = (id: string) => Number(v[id]);
  const on = (block: string) => v[`${block}.on`] === true;
  const samples = (seconds: number) => seconds * std.sampleRate;
  const off = NO_IMPAIRMENT;
  return {
    encoder: { chromaBandwidth: num('chromaMhz') * 1e6, saturation: num('saturation') / 100 },
    impairments: {
      seed: num('seed'),
      noise: on('noise') ? noiseFromSnr(num('snr')) : off.noise,
      bandwidth: on('band') ? num('bandMhz') * 1e6 : off.bandwidth,
      echoDelay: Math.round(samples(num('echoUs') * 1e-6)),
      echoGain: on('echo') ? num('echoLevel') / 100 : off.echoGain,
      carrierHz: num('carrierMhz') * 1e6,
      carrierLevel: on('carrier') ? num('carrierLevel') / 100 : off.carrierLevel,
      humHz: num('humHz'),
      humLevel: on('hum') ? num('humLevel') / 100 : off.humLevel,
      phaseStatic: on('phase') ? num('phaseDeg') : off.phaseStatic,
      phaseDifferential: on('phase') ? num('phaseDiffDeg') : off.phaseDifferential,
      level: on('level') ? num('levelPct') / 100 : off.level,
      syncClip: on('clip') ? num('clipPct') / 100 : off.syncClip,
      jitter: on('jitter') ? samples(num('jitterNs') * 1e-9) : off.jitter,
    },
    decoder: {
      separation: v.separation === 'comb' ? 'comb' : 'notch',
      palMode: v.palMode === 'simple' ? 'simple' : 'delay-line',
      hue: num('hue'),
      agc: on('agc'),
      clamp: on('clamp'),
      colorKiller: on('killer'),
      flywheel: num('flywheel'),
      burstLock: num('burstLock'),
      roll: num('roll'),
    },
  };
}
