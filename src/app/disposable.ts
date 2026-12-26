/** Tells packets apart whose picture no other one needs, so that they can be left out before decoding. */
export class Disposable {
  /** Highest layer seen in HEVC. Pictures of lower layers may still be needed by higher ones. */
  private top = 0;
  private readonly kind: 'avc' | 'hevc' | undefined;
  private readonly lengthSize: number = 4;

  constructor(config: { codec: string; description?: AllowSharedBufferSource }) {
    const { codec, description } = config;
    // Without a description the stream is divided by start codes. That is rare in files.
    if (!description) return;
    const bytes = ArrayBuffer.isView(description)
      ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength) : new Uint8Array(description);
    if (codec.startsWith('avc') && bytes.length > 4) {
      this.kind = 'avc';
      this.lengthSize = (bytes[4]! & 3) + 1;
    } else if (/^(hvc|hev)/.test(codec) && bytes.length > 21) {
      this.kind = 'hevc';
      this.lengthSize = (bytes[21]! & 3) + 1;
    }
  }

  test(data: Uint8Array): boolean {
    if (!this.kind) return false;
    for (let at = 0; at + this.lengthSize + 1 < data.length;) {
      let size = 0;
      for (let i = 0; i < this.lengthSize; i++) size = size * 256 + data[at + i]!;
      const head = at + this.lengthSize;
      if (this.kind === 'avc') {
        const type = data[head]! & 31;
        if (type >= 1 && type <= 5) return (data[head]! >> 5) % 4 === 0;
      } else {
        const type = (data[head]! >> 1) & 63;
        if (type < 32) {
          const layer = data[head + 1]! & 7;
          this.top = Math.max(this.top, layer);
          return type < 16 && type % 2 === 0 && layer === this.top;
        }
      }
      at = head + size;
    }
    return false;
  }
}
