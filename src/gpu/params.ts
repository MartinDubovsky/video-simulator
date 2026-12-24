import { framePhase, phaseStep } from '../signal/impair';
import type { DecoderSettings, EncoderSettings, ImpairmentSettings } from '../signal/settings';
import type { Standard } from '../signal/standards';
import { syncWindow } from '../signal/sync';

export interface ChainSettings {
  encoder: EncoderSettings;
  impairments: ImpairmentSettings;
  decoder: DecoderSettings;
}

type Kind = 'u32' | 'i32' | 'f32';
type Fields = Record<string, [Kind, number]>;

/** The single source of the uniform layout: the WGSL struct is generated from the same list. */
function fields(std: Standard, frame: number, s: ChainSettings): Fields {
  const { encoder: e, impairments: i, decoder: d } = s;
  const carrier = phaseStep(i.carrierHz, std);
  const hum = phaseStep(i.humHz, std);
  const flag = (on: boolean) => ['u32', +on] as [Kind, number];
  return {
    total: ['u32', std.samplesPerFrame],
    lines: ['u32', std.lines],
    frame: ['u32', frame],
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
    hue: ['f32', std.name === 'NTSC' ? (d.hue * Math.PI) / 180 : 0],
    agc: flag(d.agc),
    colorKiller: flag(d.colorKiller),
    clampBlack: flag(d.clamp),
    flywheel: ['f32', d.flywheel],
    burstLock: ['f32', d.burstLock],
    roll: ['f32', d.roll],
  };
}

export function packParams(std: Standard, frame: number, s: ChainSettings): ArrayBuffer {
  const list = Object.values(fields(std, frame, s));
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
  const members = Object.entries(fields(std, 0, s)).map(([name, [kind]]) => `  ${name}: ${kind},`);
  return `struct Params {\n${members.join('\n')}\n}\n`;
}
