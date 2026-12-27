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

/** Recording on VHS tape. */
export interface TapeSettings {
  on: boolean;
  /** SP, LP and EP (SLP): slower tape, longer recording, worse quality. */
  speed: 'SP' | 'LP' | 'EP';
  /** How many times the tape was copied, 1 = first recording. */
  generations: number;
  /** 0 = new tape, 1 = worn out: noise and dropouts. */
  wear: number;
  /** 0 = the heads follow the track, 1 = far off. */
  tracking: number;
  /** Typical timing error in seconds. */
  timebase: number;
  /** Replace dropouts with the line before. */
  dropoutCompensation: boolean;
  /** Linear track in mono or stereo, or Hi-Fi, which is always stereo. */
  audio: 'linear' | 'stereo' | 'hifi';
  /** Two heads leave noise in the still picture, four can avoid it. */
  heads: 2 | 4;
  /** Tape speed during playback of the last copy: 1 = normal, 0 = still, others = search. */
  rate: number;
  /** 1 while the servo has lost the tracks after a change of speed, 0 when settled. */
  unrest: number;
  /** Mix in the display of the recorder. */
  osd: boolean;
  seed: number;
}

/** Transmission over the air. */
export interface ChannelSettings {
  on: boolean;
  /** Distance of the PAL sound carrier from vision: 5.5 MHz (B/G), 6 MHz (I) or 6.5 MHz (D/K). */
  palSound: number;
  /** Send the sound in stereo, where the system can do it. */
  stereo: boolean;
  /** Carrier-to-noise ratio in dB, in 5 MHz. */
  carrierToNoise: number;
  /** Reflection on the way: delay in seconds, strength, phase in degrees and drift in turns per second. */
  echoDelay: number;
  echoGain: number;
  echoPhase: number;
  echoDrift: number;
  /** Tuning error in Hz. */
  tuning: number;
  detector: 'synchronous' | 'envelope';
  seed: number;
}

export interface DecoderSettings {
  separation: 'notch' | 'comb';
  palMode: 'simple' | 'delay-line';
  /** NTSC tint control in degrees. */
  hue: number;
  /**
   * Automatic gain. `carrier`: a television on its antenna keeps the strongest carrier constant, which is
   * that of the sync pulses. `sync`: recorders and capture cards measure the depth of the pulses in the video
   * signal. The video input of a television normally has none.
   */
  agc: 'off' | 'carrier' | 'sync';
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

export const TAPE_DEFAULTS: TapeSettings = {
  on: false, speed: 'SP', generations: 1, wear: 0.2, tracking: 0, timebase: 100e-9,
  dropoutCompensation: true, audio: 'linear', heads: 2, rate: 1, unrest: 0, osd: false, seed: 1,
};

export const CHANNEL_DEFAULTS: ChannelSettings = {
  on: false, palSound: 5.5e6, stereo: false, carrierToNoise: 45, echoDelay: 1.5e-6, echoGain: 0, echoPhase: 0, echoDrift: 0,
  tuning: 0, detector: 'synchronous', seed: 1,
};

export const DECODER_DEFAULTS: DecoderSettings = {
  separation: 'notch',
  palMode: 'delay-line',
  hue: 0,
  agc: 'off',
  colorKiller: true,
  clamp: true,
  flywheel: 5,
  burstLock: 10,
  roll: 7,
};

/** Noise amplitude for a signal-to-noise ratio in dB, relative to white. */
export const noiseFromSnr = (db: number): number => 10 ** (-db / 20);
