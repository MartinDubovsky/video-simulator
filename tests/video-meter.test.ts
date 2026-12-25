import { describe, expect, it } from 'vitest';
import { VideoMeter } from '../src/app/video-meter';

describe('direct way from video to GPU', () => {
  it('survives a moment without a picture, but not a lasting failure', () => {
    const meter = new VideoMeter();
    for (let i = 0; i < 30; i++) expect(meter.tried(i % 5 === 0)).toBe(true);
    const lasting = Array.from({ length: 10 }, () => meter.tried(false));
    expect(lasting.at(-1)).toBe(false);
  });
});
