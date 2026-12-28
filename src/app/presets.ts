import { defaults } from './controls';
import type { Values } from './controls';

export interface Preset {
  name: string;
  note: string;
  /** What differs from the defaults. */
  values: Values;
}

/** Settings that belong to the source or the device, not to the look. Presets leave them alone. */
const KEPT = ['std', 'motion', 'pace', 'fit', 'tone.on', 'quality', 'beam.on', 'beamPct', 'beamEdge'];

const tv = { area: 'cropped', 'scan.on': true };

export const PRESETS: readonly Preset[] = [
  { name: 'Clean', note: 'A perfect cable', values: {} },
  { name: 'Living room', note: 'Good antenna, tube TV', values: { ...tv, 'channel.on': true, cnDb: 36 } },
  {
    name: 'Weak antenna', note: 'Snow, noise in the sound',
    values: { ...tv, 'channel.on': true, cnDb: 15, 'radioEcho.on': true, radioEchoLevel: 12, radioEchoDrift: 0.4 },
  },
  {
    name: 'City ghosts', note: 'Reflections from buildings',
    values: { ...tv, 'channel.on': true, cnDb: 32, 'radioEcho.on': true, radioEchoLevel: 38, radioEchoUs: 2.6, radioEchoPhase: 60 },
  },
  { name: 'Badly tuned', note: 'Sound gets into the picture', values: { ...tv, 'channel.on': true, cnDb: 34, tuningMhz: -0.75 } },
  { name: 'Home recording', note: 'VHS, first copy', values: { ...tv, 'tape.on': true, wear: 20 } },
  {
    name: 'Rented tape', note: 'Played too often',
    values: { ...tv, 'tape.on': true, wear: 60, tracking: 18, timebaseNs: 250 },
  },
  {
    name: 'Third copy', note: 'Long play, from friend to friend',
    values: { ...tv, 'tape.on': true, tapeSpeed: 'LP', generations: 3, wear: 35, timebaseNs: 200 },
  },
  {
    name: 'Eaten tape', note: 'Barely playable',
    values: { ...tv, 'tape.on': true, tapeSpeed: 'EP', wear: 95, tracking: 60, timebaseNs: 900, 'doc.on': false },
  },
  {
    name: 'Pirate channel', note: 'A copy on the air at night',
    values: { ...tv, 'tape.on': true, generations: 2, wear: 45, 'channel.on': true, cnDb: 17, tuningMhz: 0.2 },
  },
  {
    name: 'Studio monitor', note: 'A fine tube, well adjusted',
    values: { 'scan.on': true, scanMode: 'interlaced', 'mask.on': true, triads: 760, 'glow.on': true, glowPct: 3 },
  },
  {
    name: 'Old television', note: 'Tired tube, crooked picture',
    values: {
      ...tv, 'channel.on': true, cnDb: 33, 'mask.on': true, maskType: 'slots', triads: 500, 'glow.on': true, glowPct: 9,
      'glass.on': true, curvePct: 60, cornerPct: 45, 'geometry.on': true, 'breathing.on': true, 'convergence.on': true,
    },
  },
];

/** Settings of a preset, with the source left as it is. */
export function applyPreset(preset: Preset, current: Values): Values {
  const kept = Object.fromEntries(KEPT.map((key) => [key, current[key]!]));
  return { ...defaults(), ...preset.values, ...kept };
}

/** Whether the current look is exactly this preset. */
export function isActive(preset: Preset, current: Values): boolean {
  const wanted = applyPreset(preset, current);
  return Object.keys(wanted).every((key) => wanted[key] === current[key]);
}

/** The part of the settings that a preset stores. */
export function presetValues(values: Values): Values {
  const base = defaults();
  return Object.fromEntries(Object.entries(values).filter(([key, v]) => !KEPT.includes(key) && v !== base[key]));
}

// ---- Storage. It can be missing or full, then nothing is remembered. ----

const PREFIX = 'video-simulator:';

export function remember(key: string, value: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Not essential.
  }
}

export function recall<T>(key: string, fallback: T): T {
  try {
    const text = localStorage.getItem(PREFIX + key);
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Stored settings may come from an older version: only known keys of the right type are taken. */
export function mergeStored(stored: unknown): Values {
  const values = defaults();
  if (typeof stored !== 'object' || stored === null) return values;
  for (const [key, value] of Object.entries(stored)) {
    if (key in values && typeof value === typeof values[key]) values[key] = value;
  }
  return values;
}
