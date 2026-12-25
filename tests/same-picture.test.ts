import { describe, expect, it } from 'vitest';
import { coarse, samePicture } from '../src/app/same-picture';

const [W, H] = [120, 90];

function picture(color: (x: number, y: number) => [number, number, number]): Float32Array {
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set([...color(x / W, y / H), 255], (y * W + x) * 4);
  return coarse(data, W, H);
}

const scene = (x: number, y: number): [number, number, number] => [200 * y, 80 + 100 * x, x > 0.6 && y < 0.4 ? 220 : 30];

describe('comparing two pictures', () => {
  it('accepts the same picture with slightly different colours', () => {
    const other = picture((x, y) => scene(x, y).map((v) => v * 0.9 + 12) as [number, number, number]);
    expect(samePicture(picture(scene), other)).toBe(true);
  });

  it('rejects black, turned and upside down pictures', () => {
    expect(samePicture(picture(scene), picture(() => [0, 0, 0]))).toBe(false);
    expect(samePicture(picture(scene), picture((x, y) => scene(y, 1 - x)))).toBe(false);
    expect(samePicture(picture(scene), picture((x, y) => scene(1 - x, 1 - y)))).toBe(false);
  });

  it('cannot tell from a plain dark picture', () => {
    expect(samePicture(picture(() => [5, 5, 5]), picture(() => [0, 0, 0]))).toBeUndefined();
  });
});
