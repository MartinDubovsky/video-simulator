import { PLAIN_DISPLAY, createChain } from '../../src/gpu/chain';
import type { ChainSettings } from '../../src/gpu/params';
import { toCanvas } from '../../src/app/source';
import { SOURCE_WIDTH, colorBars, samplePicture } from '../../src/signal/picture';
import type { Picture } from '../../src/signal/picture';
import {
  CHANNEL_DEFAULTS, DECODER_DEFAULTS, ENCODER_DEFAULTS, NO_IMPAIRMENT, TAPE_DEFAULTS,
} from '../../src/signal/settings';
import type { ChannelSettings, TapeSettings } from '../../src/signal/settings';
import { SOUND_RATE, SoundReceiver, SoundTransmitter, blockLength, blockStart } from '../../src/signal/sound';
import { NTSC, PAL } from '../../src/signal/standards';
import type { Standard } from '../../src/signal/standards';

export interface StageResult {
  name: string;
  /** Largest colour error in the middle of a bar, and picture noise there. */
  color: number;
  noise: number;
  /** Signal-to-noise ratio of a 1 kHz tone in dB, when the channel is on. */
  sound?: number;
  /** How much weaker the other side is on the left and on the right in dB, for stereo. */
  separation?: number;
  image: string;
}

type ReadPicture = (device: GPUDevice, texture: GPUTexture) => Promise<Picture & { image: string }>;

function toneToNoise(x: number[]): number {
  let c = 0, s = 0;
  const w = (2 * Math.PI * 1000) / SOUND_RATE;
  x.forEach((v, i) => { c += (2 * v * Math.cos(w * i)) / x.length; s += (2 * v * Math.sin(w * i)) / x.length; });
  const rest = x.reduce((sum, v, i) => sum + (v - c * Math.cos(w * i) - s * Math.sin(w * i)) ** 2, 0) / x.length;
  return 10 * Math.log10((c * c + s * s) / 2 / rest);
}

const level = (x: number[], hz: number): number => {
  let c = 0, s = 0;
  const w = (2 * Math.PI * hz) / SOUND_RATE;
  x.forEach((v, i) => { c += v * Math.cos(w * i); s += v * Math.sin(w * i); });
  return Math.hypot(c, s);
};
const separation = (left: number[], right: number[]): number =>
  20 * Math.log10(Math.min(level(left, 1000) / level(left, 400), level(right, 400) / level(right, 1000)));

/** Sends colour bars and a tone through tape and channel and measures what comes out. */
export async function runStages(device: GPUDevice, readPicture: ReadPicture): Promise<StageResult[]> {
  const clean: Partial<TapeSettings> = { on: true, wear: 0, timebase: 0 };
  const cases: [string, Standard, Partial<TapeSettings>, Partial<ChannelSettings>][] = [
    ['PAL tape, perfect', PAL, clean, {}],
    ['NTSC tape, perfect', NTSC, clean, {}],
    ['PAL tape, normal', PAL, { on: true }, {}],
    ['PAL tape, EP, 3 copies', PAL, { on: true, speed: 'EP', generations: 3, wear: 0.4 }, {}],
    ['PAL tape, worn and mistracked', PAL, { on: true, wear: 0.8, tracking: 0.5, timebase: 400e-9 }, {}],
    ['PAL air, strong', PAL, {}, { on: true, carrierToNoise: 60 }],
    ['PAL D-K air, strong', PAL, {}, { on: true, carrierToNoise: 60, palSound: 6.5e6 }],
    ['NTSC air, strong', NTSC, {}, { on: true, carrierToNoise: 60 }],
    ['PAL air, stereo', PAL, {}, { on: true, carrierToNoise: 60, stereo: true }],
    ['PAL D-K air, stereo', PAL, {}, { on: true, carrierToNoise: 60, palSound: 6.5e6, stereo: true }],
    ['NTSC air, stereo', NTSC, {}, { on: true, carrierToNoise: 60, stereo: true }],
    ['PAL air, envelope detector', PAL, {}, { on: true, carrierToNoise: 60, detector: 'envelope' }],
    ['PAL air, 25 dB', PAL, {}, { on: true, carrierToNoise: 25 }],
    ['PAL air, 6 dB', PAL, {}, { on: true, carrierToNoise: 6 }],
    ['PAL air, echo', PAL, {}, { on: true, echoGain: 0.4, echoPhase: 90 }],
    ['PAL air, tuned 800 kHz high', PAL, {}, { on: true, tuning: 0.8e6 }],
    ['PAL air, tuned 800 kHz low', PAL, {}, { on: true, tuning: -0.8e6 }],
  ];
  const results: StageResult[] = [];
  for (const [name, std, tape, channel] of cases) {
    const settings: ChainSettings = {
      encoder: ENCODER_DEFAULTS,
      tape: { ...TAPE_DEFAULTS, ...tape },
      impairments: NO_IMPAIRMENT,
      channel: { ...CHANNEL_DEFAULTS, ...channel },
      decoder: { ...DECODER_DEFAULTS, agc: channel.on ? 'carrier' : 'off' },
    };
    const chain = await createChain(device, std, 'rgba8unorm', settings);
    const source = colorBars(std);
    const canvas = toCanvas(source);
    chain.capture(0, canvas);
    chain.capture(1, canvas);
    const transmitter = new SoundTransmitter(std);
    const receiver = new SoundReceiver(std);
    const heard: [number[], number[]] = [[], []];
    const { stereo } = settings.channel;
    // The receiver takes a moment to open the second channel.
    const frames = stereo ? 14 : settings.channel.on ? 5 : 2;
    for (let f = 0; f < frames; f++) {
      const tone = (hz: number) => Float32Array.from({ length: blockLength(std, f) }, (_, i) =>
        0.4 * Math.sin((2 * Math.PI * hz * (blockStart(std, f) + i)) / SOUND_RATE));
      const audio = [tone(1000), tone(stereo ? 400 : 1000)] as const;
      chain.process(f, settings, transmitter.modulate(audio, stereo));
      if (!settings.channel.on) continue;
      receiver.demodulate(await chain.readSound(f), audio[0].length).forEach((x, c) => heard[c]!.push(...x));
    }
    const target = device.createTexture({
      size: [SOURCE_WIDTH, std.activeRows],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    chain.show(target, 'woven', PLAIN_DISPLAY);
    const shown = await readPicture(device, target);
    let color = 0;
    let variance = 0;
    for (let bar = 0; bar < 8; bar++) {
      const want = samplePicture(source, (bar + 0.5) / 8, 0.5);
      for (let c = 0; c < 3; c++) {
        const v: number[] = [];
        for (let y = 200; y < 264; y++) {
          for (let x = -15; x < 15; x++) {
            v.push(shown.data[(y * shown.width + Math.round((shown.width * (bar + 0.5)) / 8) + x) * 3 + c]!);
          }
        }
        const mean = v.reduce((a, b) => a + b, 0) / v.length;
        color = Math.max(color, Math.abs(mean - want[c]!));
        variance += v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length / 24;
      }
    }
    results.push({
      name, color, noise: Math.sqrt(variance),
      ...(settings.channel.on ? { sound: toneToNoise(heard[0].slice(-48 * 100)) } : {}),
      ...(stereo ? { separation: separation(heard[0].slice(-48 * 100), heard[1].slice(-48 * 100)) } : {}),
      image: shown.image,
    });
    chain.destroy();
  }
  return results;
}
