// HDMV PGS (S_HDMV/PGS) binary subtitle decoder and transparent canvas renderer.
// Supports PCS (0x16), WDS (0x17), PDS (0x14), ODS (0x15, including multi-fragment
// RLE bitmaps), and END (0x80) segments in real time.

const SEG_PDS = 0x14;
const SEG_ODS = 0x15;
const SEG_PCS = 0x16;
const SEG_WDS = 0x17;
const SEG_END = 0x80;

export interface PgsBitmapObject {
  objectId: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface PgsDisplaySet {
  ptsMs: number;
  videoWidth: number;
  videoHeight: number;
  objects: PgsBitmapObject[];
}

interface PcsObjectRef {
  objectId: number;
  x: number;
  y: number;
  cropped: boolean;
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
}

interface PendingObject {
  width: number;
  height: number;
  chunks: Uint8Array[];
  expectedLength: number;
  receivedLength: number;
}

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

// Convert BT.709 / HDMV YCbCrA palette entry into RGBA bytes.
function ycbcraToRgba(
  y: number,
  cr: number,
  cb: number,
  a: number,
): [number, number, number, number] {
  const yf = (y - 16) * 1.16438356;
  const crf = cr - 128;
  const cbf = cb - 128;
  const r = clampByte(yf + 1.79274107 * crf);
  const g = clampByte(yf - 0.21324861 * cbf - 0.53290933 * crf);
  const b = clampByte(yf + 2.11240179 * cbf);
  return [r, g, b, a];
}

function decodeRle(
  data: Uint8Array,
  width: number,
  height: number,
  palette: Uint8ClampedArray,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  let pos = 0;
  let x = 0;
  let y = 0;

  const paint = (colorIdx: number, count: number) => {
    const pOff = colorIdx * 4;
    const r = palette[pOff] ?? 0;
    const g = palette[pOff + 1] ?? 0;
    const b = palette[pOff + 2] ?? 0;
    const a = palette[pOff + 3] ?? 0;
    for (let i = 0; i < count && y < height; i += 1) {
      if (x < width) {
        const dst = (y * width + x) * 4;
        rgba[dst] = r;
        rgba[dst + 1] = g;
        rgba[dst + 2] = b;
        rgba[dst + 3] = a;
        x += 1;
      }
    }
  };

  while (pos < data.length && y < height) {
    const b0 = data[pos++]!;
    if (b0 !== 0) {
      paint(b0, 1);
      continue;
    }
    if (pos >= data.length) break;
    const flags = data[pos++]!;
    if (flags === 0) {
      x = 0;
      y += 1;
      continue;
    }
    const mode = flags >> 6;
    let count = flags & 0x3f;
    let color = 0;
    if (mode === 0) {
      // 00xxxxxx: run of color 0
      color = 0;
    } else if (mode === 1) {
      // 01xxxxxx yyyyyyyy: long run of color 0
      if (pos >= data.length) break;
      count = (count << 8) | data[pos++]!;
      color = 0;
    } else if (mode === 2) {
      // 10xxxxxx cccccccc: short run of color c
      if (pos >= data.length) break;
      color = data[pos++]!;
    } else {
      // 11xxxxxx yyyyyyyy cccccccc: long run of color c
      if (pos + 1 >= data.length) break;
      count = (count << 8) | data[pos++]!;
      color = data[pos++]!;
    }
    paint(color, count);
  }
  return rgba;
}

function concatBytes(chunks: Uint8Array[], total: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Stateful HDMV PGS stream decoder supporting both Matroska raw segment blocks
 * and standard PG-headered `.sup` streams.
 */
export class PgsDecoder {
  private readonly palettes = new Map<number, Uint8ClampedArray>();
  private readonly pendingObjects = new Map<number, PendingObject>();
  private readonly completedObjects = new Map<
    number,
    { width: number; height: number; rle: Uint8Array }
  >();
  private videoWidth = 1920;
  private videoHeight = 1080;
  private paletteId = 0;
  private pcsObjects: PcsObjectRef[] = [];

  feed(packet: Uint8Array, ptsMs: number): PgsDisplaySet[] {
    const sets: PgsDisplaySet[] = [];
    const view = new DataView(
      packet.buffer,
      packet.byteOffset,
      packet.byteLength,
    );
    let offset = 0;

    while (offset + 3 <= packet.byteLength) {
      let segPtsMs = ptsMs;
      // Handle optional 10-byte "PG" SUP container framing if present.
      if (
        offset + 13 <= packet.byteLength &&
        packet[offset] === 0x50 &&
        packet[offset + 1] === 0x47
      ) {
        segPtsMs = view.getUint32(offset + 2) / 90;
        offset += 10;
      }
      const segType = packet[offset]!;
      const segSize = view.getUint16(offset + 1);
      offset += 3;
      if (offset + segSize > packet.byteLength) break;
      const body = packet.subarray(offset, offset + segSize);
      offset += segSize;

      const produced = this.handleSegment(segType, body, segPtsMs);
      if (produced) sets.push(produced);
    }

    return sets;
  }

  private handleSegment(
    type: number,
    body: Uint8Array,
    ptsMs: number,
  ): PgsDisplaySet | null {
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);

    if (type === SEG_PCS && body.byteLength >= 11) {
      this.videoWidth = view.getUint16(0) || 1920;
      this.videoHeight = view.getUint16(2) || 1080;
      const compState = body[7]!;
      if (compState === 0x80 || compState === 0x40) {
        this.palettes.clear();
        this.completedObjects.clear();
        this.pendingObjects.clear();
      }
      this.paletteId = body[9]!;
      const count = body[10]!;
      this.pcsObjects = [];
      let pos = 11;
      for (let i = 0; i < count && pos + 8 <= body.byteLength; i += 1) {
        const objectId = view.getUint16(pos);
        const cropped = (body[pos + 3]! & 0x40) !== 0;
        const x = view.getUint16(pos + 4);
        const y = view.getUint16(pos + 6);
        pos += 8;
        let cropX = 0;
        let cropY = 0;
        let cropW = 0;
        let cropH = 0;
        if (cropped && pos + 8 <= body.byteLength) {
          cropX = view.getUint16(pos);
          cropY = view.getUint16(pos + 2);
          cropW = view.getUint16(pos + 4);
          cropH = view.getUint16(pos + 6);
          pos += 8;
        }
        this.pcsObjects.push({
          objectId,
          x,
          y,
          cropped,
          cropX,
          cropY,
          cropW,
          cropH,
        });
      }
      return null;
    }

    if (type === SEG_WDS) {
      return null;
    }

    if (type === SEG_PDS && body.byteLength >= 2) {
      const id = body[0]!;
      const palette = this.palettes.get(id) ?? new Uint8ClampedArray(256 * 4);
      for (let pos = 2; pos + 5 <= body.byteLength; pos += 5) {
        const entryId = body[pos]!;
        const [r, g, b, a] = ycbcraToRgba(
          body[pos + 1]!,
          body[pos + 2]!,
          body[pos + 3]!,
          body[pos + 4]!,
        );
        const off = entryId * 4;
        palette[off] = r;
        palette[off + 1] = g;
        palette[off + 2] = b;
        palette[off + 3] = a;
      }
      this.palettes.set(id, palette);
      return null;
    }

    if (type === SEG_ODS && body.byteLength >= 4) {
      const objectId = view.getUint16(0);
      const seqFlag = body[3]!;
      const isFirst = (seqFlag & 0x80) !== 0;
      const isLast = (seqFlag & 0x40) !== 0;
      if (isFirst) {
        if (body.byteLength < 11) return null;
        const dataLen =
          (body[4]! << 16) | (body[5]! << 8) | body[6]!;
        const width = view.getUint16(7);
        const height = view.getUint16(9);
        const rleChunk = body.subarray(11);
        const pending: PendingObject = {
          width,
          height,
          chunks: [rleChunk.slice()],
          expectedLength: Math.max(0, dataLen - 4),
          receivedLength: rleChunk.byteLength,
        };
        if (isLast) {
          this.pendingObjects.delete(objectId);
          this.completedObjects.set(objectId, {
            width,
            height,
            rle: concatBytes(pending.chunks, pending.receivedLength),
          });
        } else {
          this.pendingObjects.set(objectId, pending);
        }
      } else {
        const pending = this.pendingObjects.get(objectId);
        if (!pending) return null;
        const chunk = body.subarray(4);
        pending.chunks.push(chunk.slice());
        pending.receivedLength += chunk.byteLength;
        if (isLast || pending.receivedLength >= pending.expectedLength) {
          this.pendingObjects.delete(objectId);
          this.completedObjects.set(objectId, {
            width: pending.width,
            height: pending.height,
            rle: concatBytes(pending.chunks, pending.receivedLength),
          });
        }
      }
      return null;
    }

    if (type === SEG_END) {
      const palette =
        this.palettes.get(this.paletteId) ?? new Uint8ClampedArray(256 * 4);
      const objects: PgsBitmapObject[] = [];
      for (const ref of this.pcsObjects) {
        const obj = this.completedObjects.get(ref.objectId);
        if (!obj || obj.width === 0 || obj.height === 0) continue;
        const rgba = decodeRle(obj.rle, obj.width, obj.height, palette);
        objects.push({
          objectId: ref.objectId,
          x: ref.x,
          y: ref.y,
          width: obj.width,
          height: obj.height,
          rgba,
        });
      }
      return {
        ptsMs,
        videoWidth: this.videoWidth,
        videoHeight: this.videoHeight,
        objects,
      };
    }

    return null;
  }
}

export function renderPgsDisplaySet(
  canvas: HTMLCanvasElement,
  displaySet: PgsDisplaySet | null,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (!displaySet || displaySet.objects.length === 0) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  if (
    canvas.width !== displaySet.videoWidth ||
    canvas.height !== displaySet.videoHeight
  ) {
    canvas.width = displaySet.videoWidth;
    canvas.height = displaySet.videoHeight;
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (const obj of displaySet.objects) {
    const img = ctx.createImageData(obj.width, obj.height);
    img.data.set(obj.rgba);
    ctx.putImageData(img, obj.x, obj.y);
  }
}
