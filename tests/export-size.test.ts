import { describe, expect, it } from 'vitest';
import { exportBitrate, exportLayout, maskAdvice } from '../src/app/export-size';

describe('export sizes', () => {
  it('fills 4K in height, alone or centred between black sides', () => {
    expect(exportLayout('2880', 4 / 3)).toEqual({ width: 2880, height: 2160, picture: 2880 });
    expect(exportLayout('uhd', 4 / 3)).toEqual({ width: 3840, height: 2160, picture: 2880 });
  });

  it.each([4 / 3, 1.41, 1.2])('needs no padding and fits every codec at %f', (aspect) => {
    for (const size of ['960', '1408', '1920', '2880', 'uhd'] as const) {
      const { width, height, picture } = exportLayout(size, aspect);
      expect(width % 64).toBe(0);
      expect(height % 2).toBe(0);
      expect((width - picture) % 2).toBe(0);
    }
  });

  it('spends more on larger pictures and on the mask', () => {
    const [small, large] = [exportLayout('1408', 4 / 3), exportLayout('uhd', 4 / 3)];
    expect(exportBitrate(large, false, false)).toBeGreaterThan(2.5 * exportBitrate(small, false, false));
    expect(exportBitrate(large, true, true)).toBeLessThan(100e6);
  });

  it('warns when the mask gets lost', () => {
    expect(maskAdvice(2880, 560, 2880)).toBeUndefined();
    expect(maskAdvice(2880, 760, 2880)).toContain('640');
    expect(maskAdvice(1408, 560, 2880)).toContain('4K');
  });
});
