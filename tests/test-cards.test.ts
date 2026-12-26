import { describe, expect, it } from 'vitest';
import { Disposable } from '../src/app/disposable';
import { SOURCE_WIDTH } from '../src/signal/picture';
import type { Picture } from '../src/signal/picture';
import { NTSC, PAL } from '../src/signal/standards';
import { circleCard, smpteBars } from '../src/signal/test-cards';

const at = (p: Picture, u: number, v: number) => {
  const i = (Math.floor(v * p.height) * p.width + Math.floor(u * p.width)) * 3;
  return [...p.data.slice(i, i + 3)];
};
const differences = ([r, g, b]: number[]) => {
  const y = 0.299 * r! + 0.587 * g! + 0.114 * b!;
  return { y, ry: r! - y, by: b! - y, gy: g! - y };
};

describe('SMPTE bars', () => {
  const p = smpteBars(NTSC);
  it('has seven bars, and the reversed ones share the blue of the bar above', () => {
    for (let i = 0; i < 7; i++) {
      const [top, middle] = [at(p, (i + 0.5) / 7, 0.3), at(p, (i + 0.5) / 7, 0.71)];
      expect(Math.abs(top[2]! - middle[2]!)).toBeLessThan(0.05);
    }
  });
  it('puts −I and +Q on the axes of NTSC colour', () => {
    const angle = (u: number) => {
      const { ry, by } = differences(at(p, u, 0.9));
      return ((Math.atan2(0.877 * ry, 0.493 * by) * 180) / Math.PI + 360) % 360;
    };
    expect(angle(0.09)).toBeCloseTo(303, -0.5);
    expect(angle(0.45)).toBeCloseTo(33, -0.5);
  });
});

describe('circle card', () => {
  it.each([PAL, NTSC])('$name has a round circle and colours without a green difference at the sides', (std) => {
    const p = circleCard(std);
    expect([p.width, p.height]).toEqual([SOURCE_WIDTH, std.activeRows]);
    const square = 42 / 576;
    const place = (x: number, y: number) => at(p, 0.5 + x * square * 0.75, 0.5 + y * square);
    expect(place(0, -5.5)).toEqual([1, 1, 1]);
    expect(place(0, -6.2)[0]).toBe(1); // a grid line above the circle
    expect(place(0.4, -6.2)[0]).toBe(0.5);
    for (const side of [-1, 1]) {
      expect(Math.abs(differences(place(7.4 * side, 5)).gy)).toBeLessThan(0.002);
      expect(differences(place(7.4 * side, 5)).y).toBeCloseTo(0.5, 2);
    }
  });

  it('cancels its striped columns in a PAL delay line', () => {
    const p = circleCard(PAL);
    const u = 0.5 - (6.5 * 42 * 0.75) / 576;
    const row = 200;
    const [a, b] = [differences(at(p, u, (row + 0.5) / 576)), differences(at(p, u, (row + 2.5) / 576))];
    expect(Math.abs(a.ry)).toBeGreaterThan(0.3);
    expect(a.ry + b.ry).toBeCloseTo(0, 5);
  });
});

describe('pictures that can be left out', () => {
  const nal = (...bytes: number[]) => [0, 0, 0, bytes.length, ...bytes];
  it('finds them in H.264 and HEVC', () => {
    const avc = new Disposable({ codec: 'avc1.640028', description: Uint8Array.from([1, 100, 0, 40, 0xff, 0xe1]) });
    expect(avc.test(Uint8Array.from([...nal(6, 1, 2), ...nal(0x01, 9, 9)]))).toBe(true);
    expect(avc.test(Uint8Array.from(nal(0x41, 9, 9)))).toBe(false);
    expect(avc.test(Uint8Array.from(nal(0x65, 9, 9)))).toBe(false);
    const hevc = new Disposable({ codec: 'hvc1.2.4.L153', description: new Uint8Array(23).fill(3, 21, 22) });
    expect(hevc.test(Uint8Array.from(nal(1 << 1, 2, 9)))).toBe(false);
    expect(hevc.test(Uint8Array.from(nal(0, 2, 9)))).toBe(true);
    expect(hevc.test(Uint8Array.from(nal(0, 1, 9)))).toBe(false); // a lower layer
    expect(new Disposable({ codec: 'vp09.00.10.08' }).test(Uint8Array.from([1, 2, 3, 4, 5, 6]))).toBe(false);
  });
});
