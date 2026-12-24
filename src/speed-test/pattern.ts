import { SOURCE_HEIGHT, SOURCE_WIDTH } from './chain';

const BARS = ['#bfbfbf', '#bfbf00', '#00bfbf', '#00bf00', '#bf00bf', '#bf0000', '#0000bf'];

/** Draws moving colour bars, a grey ramp and a frame counter. */
export function drawPattern(ctx: CanvasRenderingContext2D, frame: number): void {
  const barWidth = SOURCE_WIDTH / BARS.length;
  BARS.forEach((color, i) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.floor(i * barWidth), 0, Math.ceil(barWidth), SOURCE_HEIGHT * 0.7);
  });
  const ramp = ctx.createLinearGradient(0, 0, SOURCE_WIDTH, 0);
  ramp.addColorStop(0, '#000');
  ramp.addColorStop(1, '#fff');
  ctx.fillStyle = ramp;
  ctx.fillRect(0, SOURCE_HEIGHT * 0.7, SOURCE_WIDTH, SOURCE_HEIGHT * 0.3);

  ctx.fillStyle = '#fff';
  ctx.fillRect((frame * 6) % SOURCE_WIDTH, SOURCE_HEIGHT * 0.52, 12, SOURCE_HEIGHT * 0.12);
  ctx.fillStyle = '#000';
  ctx.fillRect(SOURCE_WIDTH / 2 - 90, SOURCE_HEIGHT * 0.78, 180, 70);
  ctx.fillStyle = '#fff';
  ctx.font = '600 44px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(frame).padStart(5, '0'), SOURCE_WIDTH / 2, SOURCE_HEIGHT * 0.78 + 37);
}
