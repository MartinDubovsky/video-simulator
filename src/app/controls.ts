import type { DisplaySettings } from '../gpu/chain';
import type { ChainSettings } from '../gpu/params';
import type { TubeSettings } from '../gpu/tube';
import { DECODER_DEFAULTS, NO_IMPAIRMENT, noiseFromSnr } from '../signal/settings';
import type { Standard } from '../signal/standards';
import type { OsdSettings } from './osd';

export type Value = number | string | boolean;
export type Values = Record<string, Value>;
export type Section = 'source' | 'encoder' | 'tape' | 'impairments' | 'channel' | 'decoder' | 'display' | 'tube' | 'performance';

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
    help: 'Video takes every field from its own moment, for 50 or 60 pictures a second as on a real TV. Film shows 25 or 30. Match screen shows every field equally long; Exact keeps the rate of the standard and stutters if the screen has another one.',
    controls: [
      choice('motion', 'Fields', 'video', ['video', 'Video'], ['film', 'Film']),
      choice('pace', 'Field rate', 'screen', ['screen', 'Match screen'], ['exact', 'Exact']),
    ],
  },
  {
    section: 'source', id: 'fit', title: 'Shape',
    help: 'Analog TV is 4:3. Wider or taller pictures are cropped, or shown whole with black bars.',
    controls: [choice('fit', 'Fit', 'crop', ['crop', 'Crop'], ['letterbox', 'Black bars'])],
  },
  {
    section: 'source', id: 'tone', title: 'Test tone', on: false,
    help: 'A 1 kHz tone with the test patterns and photos, to hear what tape and channel do to the sound.',
    controls: [],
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
    section: 'tape', id: 'tape', title: 'Record on VHS', on: false,
    help: 'Records brightness as FM and colour on a low carrier next to it, then plays both back. Detail is lost even on a new tape.',
    controls: [
      choice('tapeSpeed', 'Tape speed', 'SP', ['SP', 'SP'], ['LP', 'LP'], ['EP', 'EP']),
      range('generations', 'Copies', 1, 1, 5, 1, ''),
    ],
  },
  {
    section: 'tape', id: 'condition', title: 'Condition', when: ['tape.on', true],
    help: 'Worn tape gives a weaker signal: noise, dropouts and hiss. Wrong tracking makes the heads miss part of the track.',
    controls: [
      range('wear', 'Wear', 20, 0, 100, 1, '%'),
      range('tracking', 'Tracking error', 0, 0, 100, 1, '%'),
    ],
  },
  {
    section: 'tape', id: 'timebase', title: 'Time-base error', when: ['tape.on', true],
    help: 'The tape never runs quite evenly, so lines wobble. At the bottom, where the heads change over, the picture jumps.',
    controls: [range('timebaseNs', 'Typical error', 100, 0, 2000, 10, 'ns')],
  },
  {
    section: 'tape', id: 'doc', title: 'Dropout compensator', on: true, when: ['tape.on', true],
    help: 'Fills holes in the signal with the line before. Without it they flash as streaks.',
    controls: [],
  },
  {
    section: 'tape', id: 'deck', title: 'Pause and search', when: ['tape.on', true],
    help: 'For the VCR buttons below the picture. A search begins at 3×, and pressing its button again makes it faster. At any speed but the normal one the heads cross several tracks, which leaves bars of noise.',
    controls: [
      choice('heads', 'Video heads', '2', ['2', '2 heads'], ['4', '4 heads']),
      choice('topSearch', 'Fastest search', '9', ['3', '3×'], ['5', '5×'], ['7', '7×'], ['9', '9×']),
    ],
  },
  {
    section: 'tape', id: 'osd', title: 'On-screen display', on: false, when: ['tape.on', true],
    help: 'The recorder writes PLAY, PAUSE, FF or REW and its counter into the picture signal. Noise of the tape does not touch it, everything after the tape does.',
    controls: [
      choice('osdShow', 'Content', 'both', ['both', 'Both'], ['status', 'Status'], ['counter', 'Counter']),
      choice('osdHide', 'During playback', 'hide', ['hide', 'Hide after 5 s'], ['stay', 'Always visible']),
      choice('osdColor', 'Colour', 'white', ['white', 'White'], ['green', 'Green']),
    ],
  },
  {
    section: 'tape', id: 'tapeAudio', title: 'Sound track', when: ['tape.on', true],
    help: 'The linear track is narrow and hisses; split in two for stereo, it hisses more. Hi-Fi is written by the rotating heads: clean, but it buzzes when tracking is off and then falls back to mono.',
    controls: [choice('tapeSound', 'Track', 'linear', ['linear', 'Linear mono'], ['stereo', 'Linear stereo'], ['hifi', 'Hi-Fi stereo'])],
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
    help: 'Too weak or too strong a video signal: the picture gets dark or glaring. Automatic gain of the video input, under Decoder, corrects it but also lifts the noise.',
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
    help: 'The same number always gives exactly the same noise, jitter and dropouts, so experiments can be repeated.',
    controls: [range('seed', 'Seed', 1, 1, 99, 1, '')],
  },
  {
    section: 'channel', id: 'channel', title: 'Send over the air', on: false,
    help: 'Picture modulates the strength of one carrier, sound the frequency of another. Both share the same antenna, noise and tuner.',
    controls: [
      range('cnDb', 'Signal above noise', 30, 0, 60, 1, 'dB'),
      { ...choice('palSound', 'Sound carrier', '6.5', ['5.5', '5.5 MHz'], ['6', '6 MHz'], ['6.5', '6.5 MHz']), when: ['std', 'PAL'] },
    ],
  },
  {
    section: 'channel', id: 'airSound', title: 'Sound', when: ['channel.on', true],
    help: 'PAL sends the right side on a second, weaker sound carrier. NTSC hides the difference of both sides above the sound. Weak signals hiss more in stereo, until the set returns to mono. With PAL sound at 6 MHz, stereo was digital (NICAM), which is not simulated, so it stays mono.',
    controls: [choice('airSound', 'Transmission', 'stereo', ['stereo', 'Stereo'], ['mono', 'Mono'])],
  },
  {
    section: 'channel', id: 'radioEcho', title: 'Reflection', on: false, when: ['channel.on', true],
    help: 'The signal also arrives by a detour. Its phase decides if the ghost is bright, dark or smeared. A passing plane makes it flutter.',
    controls: [
      range('radioEchoUs', 'Delay', 1.5, 0.1, 10, 0.05, 'µs'),
      range('radioEchoLevel', 'Strength', 30, 0, 95, 1, '%'),
      range('radioEchoPhase', 'Phase', 0, 0, 360, 5, '°'),
      range('radioEchoDrift', 'Flutter', 0, 0, 10, 0.1, 'Hz'),
    ],
  },
  {
    section: 'channel', id: 'tuning', title: 'Tuning', when: ['channel.on', true],
    help: 'Too low, and the sound carrier disturbs the picture. Too high, and detail, colour and finally sound disappear.',
    controls: [range('tuningMhz', 'Tuning error', 0, -2, 2, 0.05, 'MHz')],
  },
  {
    section: 'channel', id: 'detector', title: 'Vision detector', when: ['channel.on', true],
    help: 'Old sets measured only the strength of the carrier, which darkens strong colours. A synchronous detector also uses its phase.',
    controls: [choice('detector', 'Type', 'synchronous', ['synchronous', 'Synchronous'], ['envelope', 'Envelope'])],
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
    section: 'decoder', id: 'agc', title: 'Automatic gain, antenna', on: true, when: ['channel.on', true],
    help: 'Every television keeps its strongest carrier constant, however well the station is received.',
    controls: [],
  },
  {
    section: 'decoder', id: 'inputGain', title: 'Automatic gain, video input', on: false, when: ['channel.on', false],
    help: 'Measures the depth of the sync pulses and brings the signal to its nominal level, as video recorders and capture cards do. Televisions have none here. Cut sync pulses mislead it: the picture gets too bright.',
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
    controls: [
      choice('area', 'Area', 'picture', ['cropped', 'Like a TV'], ['picture', 'Picture'], ['full', 'Full signal']),
      { ...range('hiddenPct', 'Hidden at each edge', 4, 0, 12, 0.5, '%'), when: ['area', 'cropped'] },
      { ...range('surroundPct', 'Visible surroundings', 100, 0, 100, 1, '%'), when: ['area', 'full'] },
    ],
  },
  {
    section: 'display', id: 'reveal', title: 'Brighten blanking', on: true, when: ['area', 'full'],
    help: 'Lifts only the area outside the picture. Blanking turns grey and the sync pulses, which are blacker than black, stay black.',
    controls: [],
  },
  {
    section: 'tube', id: 'scan', title: 'Scanlines', on: false,
    help: 'Draws every line as the soft stripe of an electron beam, wider where it is brighter. Clearest with a large picture. Brightness decides whether peaks of light are cut to keep the picture bright, or everything gets darker as on a real tube seen by day.',
    controls: [
      range('scanStrength', 'Strength', 80, 0, 100, 1, '%'),
      choice('scanMode', 'Movement', 'steady', ['steady', 'Steady'], ['interlaced', 'Interlaced']),
      { ...range('afterglow', 'Afterglow of the previous field', 35, 0, 100, 1, '%'), when: ['scanMode', 'interlaced'] },
      range('tubeLight', 'Brightness', 75, 0, 100, 1, '%'),
    ],
  },
  {
    section: 'tube', id: 'beam', title: 'Moving beam', on: false,
    help: 'Draws the picture from top to bottom in every field, as the electron beam does, so motion is as sharp as on a tube. It needs a screen with at least 100 Hz, better 240 Hz. The picture flickers and is darker. Do not use it if flickering light can cause you seizures or headaches.',
    controls: [
      range('beamPct', 'Light time of white', 60, 20, 90, 5, '%'),
      choice('beamEdge', 'Edge of the beam', 'sharp', ['sharp', 'Sharp'], ['soft', 'Soft']),
    ],
  },
  {
    section: 'tube', id: 'mask', title: 'Mask', on: false,
    help: 'The red, green and blue phosphors behind the mask. It needs at least three screen pixels for each group of colours, so it is made for a large screen and fades out on a phone.',
    controls: [
      choice('maskType', 'Type', 'stripes', ['stripes', 'Stripes'], ['slots', 'Slots'], ['dots', 'Dots']),
      range('maskPct', 'Strength', 50, 0, 100, 1, '%'),
      range('triads', 'Colour groups across', 560, 240, 1000, 20, ''),
    ],
  },
  {
    section: 'tube', id: 'glow', title: 'Glow', on: false,
    help: 'Light that is scattered in the thick front glass. Bright areas get a halo, and dark ones next to them are not quite black.',
    controls: [range('glowPct', 'Scattered light', 8, 1, 50, 1, '%')],
  },
  {
    section: 'tube', id: 'glass', title: 'Curved glass', on: false,
    help: 'The shape of the front glass. It bends mask and picture alike. A dark border around it catches some light from the picture.',
    controls: [
      range('curvePct', 'Curvature', 35, 0, 100, 1, '%'),
      range('cornerPct', 'Round corners', 35, 0, 100, 1, '%'),
      range('borderPct', 'Dark border', 6, 0, 20, 1, '%'),
      range('spillPct', 'Light on the border', 50, 0, 100, 1, '%'),
    ],
  },
  {
    section: 'tube', id: 'geometry', title: 'Geometry', on: false,
    help: 'Errors of the magnetic deflection. The values that appear first are those of a tired set. A crosshatch such as the PM5544 circle shows them best.',
    controls: [
      range('geoSides', 'Sides bent inwards', 3, -10, 10, 0.5, '%'),
      range('geoEnds', 'Top and bottom bent inwards', 1.5, -10, 10, 0.5, '%'),
      range('geoTrapezoid', 'Trapezoid', 1, -10, 10, 0.5, '%'),
      range('geoSkew', 'Parallelogram', 0.5, -10, 10, 0.5, '%'),
      range('geoBow', 'Bow', 0.5, -10, 10, 0.5, '%'),
      range('geoTilt', 'Tilt', 0.6, -5, 5, 0.1, '°'),
      range('geoLinX', 'Uneven width', 2, -10, 10, 0.5, '%'),
      range('geoLinY', 'Uneven height', 1.5, -10, 10, 0.5, '%'),
      range('geoWidth', 'Width', 0, -10, 10, 0.5, '%'),
      range('geoHeight', 'Height', 0, -10, 10, 0.5, '%'),
    ],
  },
  {
    section: 'tube', id: 'breathing', title: 'Breathing', on: false,
    help: 'A weak high voltage. The picture grows when it gets brighter, and bright areas push out its edges.',
    controls: [range('breathPct', 'Growth from black to white', 4, 0.5, 15, 0.5, '%')],
  },
  {
    section: 'tube', id: 'convergence', title: 'Convergence', on: false,
    help: 'The red, green and blue beams do not meet in one spot, so edges get coloured fringes. It is hardest to adjust in the corners.',
    controls: [
      range('convX', 'Red to blue, sideways', 0.2, -1, 1, 0.05, '%'),
      range('convY', 'Red to blue, up and down', 0.15, -1, 1, 0.05, '%'),
      range('convEdge', 'More towards the edges', 0.4, 0, 2, 0.05, '%'),
    ],
  },
  {
    section: 'performance', id: 'preview', title: 'Preview quality',
    help: 'Auto computes everything exactly and switches to Fast when the device falls behind. Fast computes one of the two fields, so half the lines. Export is always exact.',
    controls: [choice('quality', 'Quality', 'auto', ['auto', 'Auto'], ['exact', 'Exact'], ['fast', 'Fast'])],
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

export function toOsd(v: Values): OsdSettings | undefined {
  if (v['tape.on'] !== true || v['osd.on'] !== true) return undefined;
  return {
    show: v.osdShow === 'status' || v.osdShow === 'counter' ? v.osdShow : 'both',
    hide: v.osdHide !== 'stay',
    color: v.osdColor === 'green' ? 'green' : 'white',
    tapeSpeed: String(v.tapeSpeed),
  };
}

export function toDisplay(v: Values): DisplaySettings {
  return {
    area: v.area === 'full' || v.area === 'cropped' ? v.area : 'picture',
    surroundings: Number(v.surroundPct) / 100,
    hidden: Number(v.hiddenPct) / 100,
    reveal: v['reveal.on'] === true,
    scan: v['scan.on'] !== true ? 'off' : v.scanMode === 'interlaced' ? 'interlaced' : 'steady',
    strength: Number(v.scanStrength) / 100,
    afterglow: Number(v.afterglow) / 100,
    tube: toTube(v),
  };
}

function toTube(v: Values): TubeSettings {
  /** Value of a control as a share, or 0 while its block is off. */
  const share = (block: string, id: string, scale = 0.01) => (v[`${block}.on`] === true ? Number(v[id]) * scale : 0);
  const geometry = (id: string) => share('geometry', id);
  const { maskType } = v;
  return {
    brightness: Number(v.tubeLight) / 100,
    mask: v['mask.on'] !== true ? 'none' : maskType === 'slots' || maskType === 'dots' ? maskType : 'stripes',
    maskStrength: share('mask', 'maskPct'),
    triads: Number(v.triads),
    glow: share('glow', 'glowPct'),
    curve: share('glass', 'curvePct', 0.0009),
    corner: share('glass', 'cornerPct', 0.004),
    border: share('glass', 'borderPct'),
    spill: share('glass', 'spillPct'),
    width: geometry('geoWidth'),
    height: geometry('geoHeight'),
    sides: geometry('geoSides'),
    ends: geometry('geoEnds'),
    trapezoid: geometry('geoTrapezoid'),
    parallelogram: geometry('geoSkew'),
    bow: geometry('geoBow'),
    tilt: share('geometry', 'geoTilt', 1),
    linearityX: geometry('geoLinX'),
    linearityY: geometry('geoLinY'),
    breathing: share('breathing', 'breathPct'),
    apartX: share('convergence', 'convX'),
    apartY: share('convergence', 'convY'),
    apartEdge: share('convergence', 'convEdge'),
  };
}

/** Names of the stages that change the signal right now, for a short summary. */
export function activeStages(v: Values): string[] {
  const base = defaults();
  const changed = (section: Section) =>
    BLOCKS.some((b) => b.section === section && b.controls.some((c) => v[c.id] !== base[c.id]))
    || BLOCKS.some((b) => b.section === section && b.on !== undefined && v[`${b.id}.on`] !== b.on);
  const list: string[] = [];
  if (changed('encoder')) list.push('Encoder adjusted');
  if (v['tape.on'] === true) {
    const copies = Number(v.generations);
    list.push(`VHS ${v.tapeSpeed}${copies > 1 ? `, ${copies} copies` : ''}`);
  }
  for (const b of BLOCKS) if (b.section === 'impairments' && v[`${b.id}.on`] === true) list.push(b.title);
  if (v['channel.on'] === true) list.push('TV channel');
  if (changed('decoder')) list.push('Decoder adjusted');
  return list;
}

/** Turns what the user sees into what the signal chain needs. */
export function toSettings(v: Values, std: Standard): ChainSettings {
  const num = (id: string) => Number(v[id]);
  const on = (block: string) => v[`${block}.on`] === true;
  const samples = (seconds: number) => seconds * std.sampleRate;
  const off = NO_IMPAIRMENT;
  return {
    encoder: { chromaBandwidth: num('chromaMhz') * 1e6, saturation: num('saturation') / 100 },
    tape: {
      on: on('tape'),
      speed: v.tapeSpeed === 'LP' || v.tapeSpeed === 'EP' ? v.tapeSpeed : 'SP',
      generations: num('generations'),
      wear: num('wear') / 100,
      tracking: num('tracking') / 100,
      timebase: num('timebaseNs') * 1e-9,
      dropoutCompensation: on('doc'),
      audio: v.tapeSound === 'hifi' || v.tapeSound === 'stereo' ? v.tapeSound : 'linear',
      heads: v.heads === '4' ? 4 : 2,
      // Changed by the player while the recorder is operated.
      rate: 1,
      unrest: 0,
      osd: false,
      seed: num('seed'),
    },
    channel: {
      on: on('channel'),
      palSound: num('palSound') * 1e6,
      stereo: v.airSound !== 'mono',
      carrierToNoise: num('cnDb'),
      echoDelay: num('radioEchoUs') * 1e-6,
      echoGain: on('radioEcho') ? num('radioEchoLevel') / 100 : 0,
      echoPhase: num('radioEchoPhase'),
      echoDrift: num('radioEchoDrift'),
      tuning: num('tuningMhz') * 1e6,
      detector: v.detector === 'envelope' ? 'envelope' : 'synchronous',
      seed: num('seed'),
    },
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
      agc: v['channel.on'] === true ? (on('agc') ? 'carrier' : 'off') : (on('inputGain') ? 'sync' : 'off'),
      clamp: on('clamp'),
      colorKiller: on('killer'),
      flywheel: num('flywheel'),
      burstLock: num('burstLock'),
      roll: num('roll'),
    },
  };
}
