import { describe, expect, it } from 'vitest';
import { planField } from '../src/app/clock';
import { BLOCKS, defaults, toSettings } from '../src/app/controls';
import { fitTo43 } from '../src/app/source';
import { VECTOR_TARGETS, spectrum } from '../src/probes/analysis';
import { colorBars } from '../src/signal/picture';
import { DECODER_DEFAULTS, ENCODER_DEFAULTS, NO_IMPAIRMENT } from '../src/signal/settings';
import { PAL, lineStart } from '../src/signal/standards';
import { pass } from './helpers';

describe('fit to 4:3', () => {
  const sizes = [[1920, 1080], [1080, 1920], [640, 480]] as const;
  it.each(sizes)('keeps the geometry of %i x %i', (w, h) => {
    for (const mode of ['crop', 'letterbox'] as const) {
      const { source: s, target: t } = fitTo43(w, h, mode);
      const sourceShape = (s.width * w) / (s.height * h);
      const targetShape = (t.width * 4) / (t.height * 3);
      expect(sourceShape).toBeCloseTo(targetShape, 6);
      const covers = mode === 'crop' ? t : s;
      expect(covers).toEqual({ x: 0, y: 0, width: 1, height: 1 });
      expect(Math.max(s.width, s.height)).toBe(1);
    }
  });
});

describe('field clock', () => {
  const run = (motion: 'film' | 'video', fields: number[]) => {
    let captured = -1, processed = -1;
    return fields.map((f) => {
      const plan = planField(f, motion, captured, processed);
      if (plan.captureFirst) captured = plan.frame;
      if (plan.process) processed = plan.frame;
      return plan;
    });
  };
  it('processes every film frame once', () => {
    expect(run('film', [0, 1, 2, 3]).map((p) => p.process)).toEqual([true, false, true, false]);
    expect(run('film', [1, 3]).map((p) => p.process)).toEqual([true, true]);
  });
  it('shows the video fields of one frame in order', () => {
    expect(run('video', [0, 1, 2, 3]).map((p) => p.view)).toEqual(['keep', 'first-field', 'second-field', 'first-field']);
  });
  it('draws both fields of a film frame only for interlaced scanlines', () => {
    const views = (scan: 'steady' | 'interlaced') => {
      let processed = -1;
      return [0, 1, 2, 3].map((f) => {
        const plan = planField(f, 'film', -1, processed, scan);
        if (plan.process) processed = plan.frame;
        return plan.view;
      });
    };
    expect(views('steady')).toEqual(['first-field', 'keep', 'first-field', 'keep']);
    expect(views('interlaced')).toEqual(['first-field', 'second-field', 'first-field', 'second-field']);
  });
  it('replaces a first field that was skipped', () => {
    expect(run('video', [0, 1, 3])[2]).toMatchObject({ captureFirst: true, captureSecond: true, process: true });
  });
});

describe('controls', () => {
  it('start with a clean signal', () => {
    const s = toSettings(defaults(), PAL);
    expect(s.encoder).toEqual(ENCODER_DEFAULTS);
    expect(s.decoder).toEqual(DECODER_DEFAULTS);
    const off = ['noise', 'bandwidth', 'echoGain', 'carrierLevel', 'humLevel', 'phaseStatic', 'phaseDifferential', 'level', 'syncClip', 'jitter'] as const;
    for (const key of off) expect(s.impairments[key]).toBe(NO_IMPAIRMENT[key]);
  });
  it('have unique names and defaults inside their range', () => {
    const all = BLOCKS.flatMap((b) => b.controls);
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
    for (const c of all) {
      if (c.kind === 'range') expect(c.value >= c.min && c.value <= c.max).toBe(true);
      else expect(c.options.map(([v]) => v)).toContain(c.value);
    }
  });
  it('convert units', () => {
    const v = { ...defaults(), 'echo.on': true, echoUs: 2, echoLevel: -50, 'jitter.on': true, jitterNs: 100 };
    const { impairments: i } = toSettings(v, PAL);
    expect(i.echoDelay).toBe(35);
    expect(i.echoGain).toBe(-0.5);
    expect(i.jitter).toBeCloseTo(1.77, 2);
  });
});

describe('probes', () => {
  it('show a sine wave at its frequency and level', () => {
    const hz = (300 * PAL.sampleRate) / 2048;
    const wave = Float32Array.from({ length: 16_384 }, (_, n) => 0.1 * Math.sin((2 * Math.PI * hz * n) / PAL.sampleRate));
    const db = spectrum(wave);
    expect(db.indexOf(Math.max(...db))).toBe(300);
    expect(db[300]).toBeCloseTo(-20, 1);
  });
  it('put the subcarrier of colour bars at 4.43 MHz', () => {
    const { encoded } = pass(PAL, colorBars(PAL));
    const db = spectrum(encoded.slice(lineStart(PAL, 60), lineStart(PAL, 60) + 65_536));
    const from = Math.round((3 / (PAL.sampleRate / 1e6)) * 2048);
    const high = db.slice(from);
    const peak = ((high.indexOf(Math.max(...high)) + from) * PAL.sampleRate) / 2048;
    // Colour energy sits on sidebands spaced by the line frequency of 15,625 Hz.
    expect(Math.abs(peak - PAL.subcarrier)).toBeLessThan(2 * 15_625);
  });
  it('show decoded colour bars on the vectorscope targets', () => {
    const { components: c } = pass(PAL, colorBars(PAL));
    const order = ['Yl', 'Cy', 'G', 'Mg', 'R', 'B'];
    order.forEach((name, i) => {
      const n = Math.round(lineStart(PAL, 100) + PAL.activeStart + ((i + 1.5) / 8) * PAL.activeSamples);
      const target = VECTOR_TARGETS.find((t) => t.name === name)!;
      expect(Math.hypot(c.u[n]! - target.u, c.v[n]! - target.v)).toBeLessThan(0.02);
    });
  });
});
