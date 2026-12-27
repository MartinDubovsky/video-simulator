import { framePhase, phaseStep } from '../signal/impair';
import type {
  ChannelSettings, DecoderSettings, EncoderSettings, ImpairmentSettings, TapeSettings,
} from '../signal/settings';
import { soundOffset, soundPhaseStep } from '../signal/sound';
import type { Standard } from '../signal/standards';
import { syncWindow } from '../signal/sync';
import { tapeNoise } from '../signal/tape';
import { SECOND_LEVEL, SOUND_LEVEL, hasSecondCarrier, modulation, tapeCarrier } from '../signal/wide-filters';

export interface ChainSettings {
  encoder: EncoderSettings;
  tape: TapeSettings;
  impairments: ImpairmentSettings;
  channel: ChannelSettings;
  decoder: DecoderSettings;
}

type Kind = 'u32' | 'i32' | 'f32';
type Fields = Record<string, [Kind, number]>;

/** Lines to compute for the first field alone: its picture, the lines around it and room for the filters. */
export const activeLines = (std: Standard, oneField: boolean): number =>
  oneField ? std.firstLine[0] + std.activeRows / 2 + 6 : std.lines;

/** The single source of the uniform layout: the WGSL struct is generated from the same list. */
function fields(std: Standard, frame: number, s: ChainSettings, generation: number, oneField: boolean): Fields {
  const { encoder: e, tape: t, impairments: i, channel: c, decoder: d } = s;
  const { sync, white } = tapeCarrier(std);
  const swing = white - sync;
  const noise = tapeNoise(t);
  const { blanking, depth } = modulation(std);
  const sound = soundPhaseStep(std, c, frame);
  const second = soundPhaseStep(std, c, frame, true);
  const echo = 2 * Math.PI * (c.echoPhase / 360 + ((c.echoDrift * frame) / std.frameRate) % 1);
  const carrier = phaseStep(i.carrierHz, std);
  const hum = phaseStep(i.humHz, std);
  const hue = std.name === 'NTSC' ? (d.hue * Math.PI) / 180 : 0;
  const flag = (on: boolean) => ['u32', +on] as [Kind, number];
  return {
    total: ['u32', std.samplesPerFrame],
    lines: ['u32', std.lines],
    frame: ['u32', frame],
    activeLines: ['u32', activeLines(std, oneField)],
    // Without vertical lock the picture rolls through the lines that were computed.
    rollLines: ['u32', oneField ? Math.ceil(std.lines / 2) : std.lines],
    pal: flag(std.name === 'PAL'),
    rows: ['u32', std.activeRows],
    firstLineA: ['u32', std.firstLine[0]],
    firstLineB: ['u32', std.firstLine[1]],
    firstRow: ['u32', std.firstRow],
    activeStart: ['f32', std.activeStart],
    activeSamples: ['f32', std.activeSamples],
    syncSamples: ['f32', std.syncSamples],
    equalizingSamples: ['f32', std.equalizingSamples],
    broadSamples: ['f32', std.broadSamples],
    broadA: ['u32', std.broadStart[0]],
    broadB: ['u32', std.broadStart[1]],
    verticalPulses: ['u32', std.verticalPulses],
    burstStart: ['f32', std.burstStart],
    burstSamples: ['f32', std.burstSamples],
    burstAmplitude: ['f32', std.burstAmplitude],
    syncLevel: ['f32', std.syncLevel],
    setup: ['f32', std.setup],
    clampSamples: ['i32', std.clampSamples],
    combDelay: ['i32', std.combDelay],
    syncWindow: ['i32', syncWindow(std)],
    saturation: ['f32', e.saturation],
    seed: ['u32', i.seed],
    jitter: ['f32', i.jitter],
    phaseStatic: ['f32', (i.phaseStatic * Math.PI) / 180],
    phaseDifferential: ['f32', (i.phaseDifferential * Math.PI) / 180],
    syncClip: ['f32', i.syncClip],
    level: ['f32', i.level],
    echoDelay: ['i32', i.echoDelay],
    echoGain: ['f32', i.echoGain],
    carrierStep: ['u32', carrier],
    carrierStart: ['u32', framePhase(carrier, std, frame)],
    carrierLevel: ['f32', i.carrierLevel],
    humStep: ['u32', hum],
    humStart: ['u32', framePhase(hum, std, frame)],
    humLevel: ['f32', i.humLevel],
    noise: ['f32', i.noise],
    limitBandwidth: flag(i.bandwidth > 0),
    comb: flag(d.separation === 'comb'),
    delayLine: flag(d.palMode === 'delay-line'),
    hueCos: ['f32', Math.cos(hue)],
    hueSin: ['f32', Math.sin(hue)],
    // 0 = off, 1 = by the depth of the sync pulses, 2 = by the carrier at their bottom
    agc: ['u32', ['off', 'sync', 'carrier'].indexOf(d.agc)],
    colorKiller: flag(d.colorKiller),
    clampBlack: flag(d.clamp),
    flywheel: ['f32', d.flywheel],
    burstLock: ['f32', d.burstLock],
    roll: ['f32', d.roll],
    generation: ['u32', generation],
    tapeSync: ['f32', sync / std.sampleRate],
    tapeSwing: ['f32', swing / std.sampleRate],
    // `tapeNoise` is meant per complex part; the tape signal is real.
    tapeLumaNoise: ['f32', noise.luma * Math.SQRT1_2],
    tapeChromaNoise: ['f32', noise.chroma * Math.SQRT1_2],
    tapeSeed: ['u32', t.seed],
    dropoutCompensation: flag(t.dropoutCompensation),
    // The display comes from the last recorder, not from the tape.
    osd: flag(t.osd && generation === t.generations - 1),
    blankingCarrier: ['f32', blanking],
    modulationDepth: ['f32', depth],
    soundLevel: ['f32', SOUND_LEVEL],
    soundStep: ['u32', sound.step],
    soundStart: ['u32', sound.start],
    // 0 without a second carrier.
    secondLevel: ['f32', hasSecondCarrier(std, c) ? SECOND_LEVEL : 0],
    secondStep: ['u32', second.step],
    secondStart: ['u32', second.start],
    soundOffset: ['u32', soundOffset(std, frame)],
    radioDelay: ['i32', Math.round(c.echoDelay * std.sampleRate)],
    radioEchoCos: ['f32', c.echoGain * Math.cos(echo)],
    radioEchoSin: ['f32', c.echoGain * Math.sin(echo)],
    // The ratio is meant for a 5 MHz channel; the noise fills the whole sampled band, half in each part.
    radioNoise: ['f32', Math.sqrt((10 ** (-c.carrierToNoise / 10) * std.sampleRate) / 5e6 / 2)],
    radioSeed: ['u32', c.seed + 4096],
    synchronous: flag(c.detector === 'synchronous'),
  };
}

export function packParams(std: Standard, frame: number, s: ChainSettings, generation = 0, oneField = false): ArrayBuffer {
  const list = Object.values(fields(std, frame, s, generation, oneField));
  const buffer = new ArrayBuffer(Math.ceil(list.length / 4) * 16);
  const view = new DataView(buffer);
  list.forEach(([kind, value], i) => {
    if (kind === 'f32') view.setFloat32(i * 4, value, true);
    else if (kind === 'i32') view.setInt32(i * 4, value, true);
    else view.setUint32(i * 4, value, true);
  });
  return buffer;
}

export function paramsStruct(std: Standard, s: ChainSettings): string {
  const members = Object.entries(fields(std, 0, s, 0, false)).map(([name, [kind]]) => `  ${name}: ${kind},`);
  return `struct Params {\n${members.join('\n')}\n}\n`;
}
