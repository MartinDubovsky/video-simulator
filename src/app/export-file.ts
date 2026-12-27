import { BufferTarget, StreamTarget } from 'mediabunny';
import type { StreamTargetChunk, Target } from 'mediabunny';

/** Where an export is written to. */
export interface ExportFile {
  target: Target;
  /** The finished video, after the target has been closed. */
  blob(): Promise<Blob>;
  /** Removes an unfinished file. */
  discard(): Promise<void>;
}

const NAME = 'export.mp4';

/**
 * A long video in 4K needs gigabytes, so it goes to a private file on the disk if the browser has one.
 * Otherwise it stays in memory. The file of the last export is replaced.
 */
export async function openExportFile(): Promise<ExportFile> {
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(NAME).catch(() => {});
    const handle = await root.getFileHandle(NAME, { create: true });
    const writable = await handle.createWritable();
    return {
      target: new StreamTarget(writable as WritableStream<StreamTargetChunk>, { chunked: true }),
      blob: () => handle.getFile(),
      discard: () => root.removeEntry(NAME).catch(() => {}),
    };
  } catch {
    const target = new BufferTarget();
    return {
      target,
      blob: async () => new Blob([target.buffer!], { type: 'video/mp4' }),
      discard: async () => {},
    };
  }
}
