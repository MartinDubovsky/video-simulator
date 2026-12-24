import type { Standard } from '../signal/standards';
import { VECTOR_TARGETS } from './analysis';

const COLORS = {
  grid: '#33383f', text: '#a5a9af', trace: '#f2c14e', y: '#e8e6e1', u: '#6fb1ff', v: '#ff8f7a',
};

/** Clears a canvas, matches it to its size on screen and returns its size in CSS pixels. */
function prepare(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const scale = Math.min(window.devicePixelRatio || 1, 3);
  if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = '11px system-ui, sans-serif';
  ctx.lineWidth = 1;
  return { ctx, w, h };
}

const LEFT = 44;
const BOTTOM = 18;
const TOP = 8;

interface Axis { min: number; max: number; ticks: number[]; label: (v: number) => string }

function axes(ctx: CanvasRenderingContext2D, w: number, h: number, xAxis: Axis, yAxis: Axis) {
  const px = (v: number) => LEFT + ((v - xAxis.min) / (xAxis.max - xAxis.min)) * (w - LEFT - 8);
  const py = (v: number) => TOP + (1 - (v - yAxis.min) / (yAxis.max - yAxis.min)) * (h - TOP - BOTTOM);
  ctx.strokeStyle = COLORS.grid;
  ctx.fillStyle = COLORS.text;
  ctx.beginPath();
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const t of yAxis.ticks) {
    ctx.moveTo(LEFT, py(t));
    ctx.lineTo(w - 8, py(t));
    ctx.fillText(yAxis.label(t), LEFT - 5, py(t));
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  for (const t of xAxis.ticks) {
    ctx.moveTo(px(t), TOP);
    ctx.lineTo(px(t), h - BOTTOM);
    // A label at the very edge would be cut off.
    ctx.textAlign = px(t) > w - 20 ? 'right' : 'center';
    ctx.fillText(xAxis.label(t), Math.min(px(t), w - 2), h - 4);
  }
  ctx.stroke();
  return { px, py };
}

function trace(ctx: CanvasRenderingContext2D, color: string, count: number, point: (i: number) => [number, number]) {
  ctx.strokeStyle = color;
  ctx.beginPath();
  for (let i = 0; i < count; i++) ctx.lineTo(...point(i));
  ctx.stroke();
}

/** One line of the composite signal in millivolts, or decoded Y, U and V. */
export function drawLine(canvas: HTMLCanvasElement, std: Standard, data: Float32Array, decoded: boolean): void {
  const { ctx, w, h } = prepare(canvas);
  const stride = decoded ? 4 : 1;
  const count = data.length / stride;
  const us = (i: number) => (i / std.sampleRate) * 1e6;
  const { px, py } = axes(ctx, w, h,
    { min: 0, max: us(count), ticks: [0, 10, 20, 30, 40, 50, 60], label: (v) => (v === 60 ? '60 µs' : `${v}`) },
    { min: -450, max: 1050, ticks: [-300, 0, 350, 700], label: (v) => (v === 700 ? '700 mV' : `${v}`) });
  ctx.save();
  ctx.beginPath();
  ctx.rect(LEFT, 0, w - LEFT, h - BOTTOM);
  ctx.clip();
  const series = decoded ? [[COLORS.u, 1], [COLORS.v, 2], [COLORS.y, 0]] as const : [[COLORS.trace, 0]] as const;
  for (const [color, k] of series) {
    trace(ctx, color, count, (i) => [px(us(i)), py(data[i * stride + k]! * std.millivolts)]);
  }
  ctx.restore();
  if (decoded) {
    ctx.textAlign = 'left';
    [['Y', COLORS.y], ['U', COLORS.u], ['V', COLORS.v]].forEach(([name, color], i) => {
      ctx.fillStyle = color!;
      ctx.fillText(name!, LEFT + 6 + i * 16, TOP + 10);
    });
  }
}

/** Strength of the vision carrier over one line, in percent of its peak at sync. */
export function drawCarrier(canvas: HTMLCanvasElement, std: Standard, wave: Float32Array): void {
  const { ctx, w, h } = prepare(canvas);
  const count = wave.length / 2;
  const us = (i: number) => (i / std.sampleRate) * 1e6;
  const { px, py } = axes(ctx, w, h,
    { min: 0, max: us(count), ticks: [0, 10, 20, 30, 40, 50, 60], label: (v) => (v === 60 ? '60 µs' : `${v}`) },
    { min: 0, max: 150, ticks: [0, 50, 100], label: (v) => `${v} %` });
  trace(ctx, COLORS.trace, count, (i) =>
    [px(us(i)), py(Math.min(150, 100 * Math.hypot(wave[i * 2]!, wave[i * 2 + 1]!)))]);
}

export interface SpectrumView {
  /** Frequencies of the first value and of the end of the data, in MHz. */
  from: number;
  to: number;
  /** Visible range in MHz. */
  min: number;
  max: number;
  marks: { mhz: number; name: string }[];
}

export function drawSpectrum(canvas: HTMLCanvasElement, db: Float32Array, view: SpectrumView): void {
  const { ctx, w, h } = prepare(canvas);
  const ticks = [];
  for (let t = Math.ceil(view.min); t <= view.max; t++) ticks.push(t);
  const last = ticks.at(-1);
  const { px, py } = axes(ctx, w, h,
    { min: view.min, max: view.max, ticks, label: (v) => (v === last ? 'MHz' : `${v}`) },
    { min: -100, max: 0, ticks: [-80, -60, -40, -20], label: (v) => `${v} dB` });
  ctx.fillStyle = COLORS.u;
  ctx.strokeStyle = COLORS.u;
  view.marks.forEach(({ mhz, name }, i) => {
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(px(mhz), TOP);
    ctx.lineTo(px(mhz), h - BOTTOM);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.textAlign = i === view.marks.length - 1 && i > 0 ? 'left' : i > 0 ? 'right' : 'left';
    ctx.fillText(name, px(mhz) + (ctx.textAlign === 'left' ? 4 : -4), TOP + 10);
  });
  ctx.save();
  ctx.beginPath();
  ctx.rect(LEFT, 0, w - LEFT - 8, h - BOTTOM);
  ctx.clip();
  const mhz = (i: number) => view.from + ((view.to - view.from) * i) / db.length;
  trace(ctx, COLORS.trace, db.length, (i) => [px(mhz(i)), py(Math.max(db[i]!, -100))]);
  ctx.restore();
}

/** Colour as direction = hue and distance = saturation. `data` holds Y, U, V, 0 per sample. */
export function drawVectors(canvas: HTMLCanvasElement, data: Float32Array[]): void {
  const { ctx, w, h } = prepare(canvas);
  const radius = Math.min(w, h) / 2 - 6;
  const scale = radius / 0.55;
  const cx = w / 2;
  const cy = h / 2;
  ctx.strokeStyle = COLORS.grid;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, 2 * Math.PI);
  ctx.moveTo(cx - radius, cy);
  ctx.lineTo(cx + radius, cy);
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx, cy + radius);
  ctx.stroke();
  ctx.fillStyle = 'rgb(242 193 78 / 0.35)';
  for (const line of data) {
    for (let i = 0; i < line.length; i += 8) ctx.fillRect(cx + line[i + 1]! * scale - 0.75, cy - line[i + 2]! * scale - 0.75, 1.5, 1.5);
  }
  ctx.strokeStyle = COLORS.text;
  ctx.fillStyle = COLORS.y;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const { name, u, v } of VECTOR_TARGETS) {
    ctx.strokeRect(cx + u * scale - 5, cy - v * scale - 5, 10, 10);
    ctx.fillText(name, cx + u * scale * 1.22, cy - v * scale * 1.22);
  }
}
