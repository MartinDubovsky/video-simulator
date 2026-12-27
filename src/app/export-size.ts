/** Sizes of an exported video. */
export type ExportSize = '960' | '1408' | '1920' | '2880' | 'uhd';

export interface ExportLayout {
  /** The whole video. Its width is a multiple of 64, so that rows need no padding when they are read back. */
  width: number;
  height: number;
  /** Width of the simulated picture in the middle. The rest stays black. */
  picture: number;
}

/** `aspect` is that of the simulated picture. */
export function exportLayout(size: ExportSize, aspect: number): ExportLayout {
  if (size === 'uhd') return { width: 3840, height: 2160, picture: Math.min(3840, 2 * Math.round((2160 * aspect) / 2)) };
  const width = Number(size);
  return { width, height: 2 * Math.round(width / aspect / 2), picture: width };
}

/** Bits per second. Noise and the mask are hard to compress, so the rate is generous. */
export function exportBitrate({ picture }: ExportLayout, fields: boolean, mask: boolean): number {
  return Math.round(14e6 * (picture / 1408) ** 1.5 * (fields ? 1.5 : 1) * (mask ? 1.3 : 1));
}

/** What to know about the mask before exporting, or nothing if it fits. `pixels` is the width of the glass, `most` the same in 4K. */
export function maskAdvice(pixels: number, triads: number, most: number): string | undefined {
  const each = pixels / triads;
  if (each < 3) return 'The mask is too fine for this size and will hardly be visible. Choose 4K or fewer colour groups.';
  // Common video formats store colour with half the resolution of brightness.
  if (each < 4.5) {
    const fit = Math.floor(most / 4.5 / 20) * 20;
    return `The mask will lose some of its colour, because video files store colour less finely. In 4K, up to ${fit} colour groups keep it.`;
  }
  return undefined;
}
