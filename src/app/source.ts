import type { Picture } from '../signal/picture';
import { VideoFeed } from './video-feed';
import type { Frame } from './video-feed';

/** Copies a picture to a canvas of the same size. */
export function toCanvas(p: Picture): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = p.width;
  canvas.height = p.height;
  const image = new ImageData(p.width, p.height);
  for (let i = 0; i < p.width * p.height; i++) {
    for (let c = 0; c < 3; c++) image.data[i * 4 + c] = Math.round(p.data[i * 3 + c]! * 255);
    image.data[i * 4 + 3] = 255;
  }
  canvas.getContext('2d')!.putImageData(image, 0, 0);
  return canvas;
}

export type FitMode = 'crop' | 'letterbox';

/** Source and destination rectangles as shares of the source and of the 4:3 picture. */
export interface Fit {
  source: { x: number; y: number; width: number; height: number };
  target: { x: number; y: number; width: number; height: number };
}

/** Fits a picture of any shape into 4:3 without stretching it. */
export function fitTo43(width: number, height: number, mode: FitMode): Fit {
  const ratio = width / height / (4 / 3);
  const full = { x: 0, y: 0, width: 1, height: 1 };
  const centered = (w: number, h: number) => ({ x: (1 - w) / 2, y: (1 - h) / 2, width: w, height: h });
  return mode === 'crop'
    ? { source: ratio > 1 ? centered(1 / ratio, 1) : centered(1, ratio), target: full }
    : { source: full, target: ratio > 1 ? centered(1, 1 / ratio) : centered(ratio, 1) };
}

/** Anything the player can take pictures from. */
export interface Source {
  element: CanvasImageSource;
  /** Displayed size, or undefined while nothing has loaded. */
  size(): { width: number; height: number } | undefined;
  video?: HTMLVideoElement;
  /** Draws a part of it, if `element` alone is not enough. */
  draw?: Frame['draw'];
  /** Pictures of the video decoded by the app. */
  feed?: VideoFeed;
  dispose(): void;
}

export function drawFitted(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, source: Source, mode: FitMode): void {
  const size = source.size();
  if (!size) return;
  const { width: W, height: H } = ctx.canvas;
  const fit = fitTo43(size.width, size.height, mode);
  if (mode === 'letterbox') {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
  }
  ctx.imageSmoothingQuality = 'high';
  const { source: s, target: t } = fit;
  const draw: Frame['draw'] = source.draw ?? ((to, ...box) => to.drawImage(source.element, ...box));
  draw(
    ctx,
    s.x * size.width, s.y * size.height, s.width * size.width, s.height * size.height,
    t.x * W, t.y * H, t.width * W, t.height * H,
  );
}

export function patternSource(p: Picture): Source {
  // Reported as 4:3, because pattern pixels are not square.
  const element = toCanvas(p);
  const [sx, sy] = [p.width / 1280, p.height / 960];
  return {
    element,
    size: () => ({ width: 1280, height: 960 }),
    // Straight from the original, so that every row of the pattern stays a row of the picture.
    draw: (ctx, x, y, w, h, ...goal) => ctx.drawImage(element, x * sx, y * sy, w * sx, h * sy, ...goal),
    dispose() {},
  };
}

const once = (target: EventTarget, good: string, bad: string): Promise<void> =>
  new Promise((resolve, reject) => {
    target.addEventListener(good, () => resolve(), { once: true });
    target.addEventListener(bad, () => reject(new Error('unreadable')), { once: true });
  });

/** Opens a video or a still image from the device. */
export async function fileSource(file: File, video: HTMLVideoElement): Promise<Source> {
  const url = URL.createObjectURL(file);
  try {
    if (file.type.startsWith('image/')) {
      const image = new Image();
      const loaded = once(image, 'load', 'error');
      image.src = url;
      await loaded;
      return {
        element: image,
        size: () => ({ width: image.naturalWidth, height: image.naturalHeight }),
        dispose: () => URL.revokeObjectURL(url),
      };
    }
    // `loadeddata` may never come on iOS before playback starts, so metadata has to do.
    const loaded = once(video, 'loadedmetadata', 'error');
    video.src = url;
    video.load();
    await loaded;
    if (!video.videoWidth) throw new Error('no picture');
    video.currentTime = 0.001; // makes iOS decode the first picture
    const feed = await VideoFeed.open(file, video.duration);
    return {
      element: video,
      size: () => (video.readyState >= 2 ? { width: video.videoWidth, height: video.videoHeight } : undefined),
      video,
      feed,
      dispose() {
        feed?.dispose();
        video.pause();
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(url);
      },
    };
  } catch {
    URL.revokeObjectURL(url);
    throw new Error(`This browser cannot play “${file.name}”. Try an MP4 (H.264) or MOV file.`);
  }
}
