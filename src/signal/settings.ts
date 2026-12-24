export interface EncoderSettings {
  /** Bandwidth of U and V (PAL) or I (NTSC) in Hz. NTSC Q gets 0.31 of it, as in the standard. */
  chromaBandwidth: number;
  saturation: number;
}

/** Values that make a stage do nothing are noted; the interface uses them for disabled effects. */
export interface ImpairmentSettings {
  /** Seed of all random effects. */
  seed: number;
  /** Standard deviation of random line displacement in samples. 0 = off. */
  jitter: number;
  /** Subcarrier phase error of the picture against the burst, in degrees. 0 = off. */
  phaseStatic: number;
  /** Extra phase error at white level (differential phase), in degrees. 0 = off. */
  phaseDifferential: number;
  /** Share of the sync depth that survives clipping. 1 = off. */
  syncClip: number;
  /** Signal level. 1 = off. */
  level: number;
  /** Reflection: delay in samples and relative strength, negative = inverted. 0 = off. */
  echoDelay: number;
  echoGain: number;
  /** Interfering carrier: frequency in Hz and amplitude. 0 = off. */
  carrierHz: number;
  carrierLevel: number;
  /** Mains hum: frequency in Hz and amplitude. 0 = off. */
  humHz: number;
  humLevel: number;
  /** Standard deviation of noise, relative to white. 0 = off. */
  noise: number;
  /** Channel bandwidth in Hz, 0 = unlimited. */
  bandwidth: number;
}

export interface DecoderSettings {
  separation: 'notch' | 'comb';
  palMode: 'simple' | 'delay-line';
  /** NTSC tint control in degrees. */
  hue: number;
  agc: boolean;
  colorKiller: boolean;
  /** Restore the black level on every line. */
  clamp: boolean;
  /** Time constant of the horizontal flywheel, in lines. 1 = follow every sync pulse. */
  flywheel: number;
  /** Time constant of the colour reference, in lines. */
  burstLock: number;
  /** Lines per frame by which the picture rolls when vertical sync is lost. */
  roll: number;
}

export const ENCODER_DEFAULTS: EncoderSettings = { chromaBandwidth: 1.3e6, saturation: 1 };

export const NO_IMPAIRMENT: ImpairmentSettings = {
  seed: 1,
  jitter: 0,
  phaseStatic: 0,
  phaseDifferential: 0,
  syncClip: 1,
  level: 1,
  echoDelay: 0,
  echoGain: 0,
  carrierHz: 0,
  carrierLevel: 0,
  humHz: 50,
  humLevel: 0,
  noise: 0,
  bandwidth: 0,
};

export const DECODER_DEFAULTS: DecoderSettings = {
  separation: 'notch',
  palMode: 'delay-line',
  hue: 0,
  agc: true,
  colorKiller: true,
  clamp: true,
  flywheel: 5,
  burstLock: 10,
  roll: 7,
};

/** Noise amplitude for a signal-to-noise ratio in dB, relative to white. */
export const noiseFromSnr = (db: number): number => 10 ** (-db / 20);
