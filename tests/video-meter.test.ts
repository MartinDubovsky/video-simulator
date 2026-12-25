import { describe, expect, it } from 'vitest';
import { VideoMeter } from '../src/app/video-meter';

describe('direct way from video to GPU', () => {
  it('survives a moment without a picture, but not a lasting failure', () => {
    const meter = new VideoMeter();
    for (let i = 0; i < 30; i++) meter.tried(i % 5 === 0);
    expect(meter.direct).toBe(true);
    for (let i = 0; i < 10; i++) meter.tried(false);
    expect(meter.direct).toBe(false);
  });
});
