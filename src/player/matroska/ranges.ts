import { fetchMediaAsset, readAssetBytes } from "../mediaAssets.ts";
import { type Bytes, header, requireValid } from "./ebml.ts";

export interface FileElement {
  id: number;
  start: number;
  end: number;
}

const WINDOW = 2 * 1024 * 1024;

/** A single contiguous read window. Seeking never downloads the intervening
 * clusters. Strict response validation rejects servers ignoring byte ranges. */
export class RangeReader {
  private window: Bytes = new Uint8Array();
  private base = 0;
  constructor(
    private readonly url: string,
    readonly size: number,
    private readonly signal: AbortSignal,
  ) {
    requireValid(Number.isSafeInteger(size) && size > 0);
  }

  async read(start: number, length: number): Promise<Bytes> {
    this.signal.throwIfAborted();
    requireValid(
      start >= 0 &&
        length > 0 &&
        start + length <= this.size &&
        length <= 36 * 1024 * 1024,
    );
    const offset = start - this.base;
    if (offset >= 0 && offset + length <= this.window.length) {
      return this.window.subarray(offset, offset + length);
    }
    const end = Math.min(this.size, start + Math.max(length, WINDOW));
    const res = await fetchMediaAsset(
      this.url,
      this.signal,
      `bytes=${start}-${end - 1}`,
    );
    if (
      res.status !== 206 ||
      res.headers.get("content-range") !==
        `bytes ${start}-${end - 1}/${this.size}`
    ) {
      await res.body?.cancel();
      throw new Error("Byte ranges unavailable.");
    }
    const bytes = await readAssetBytes(res, end - start);
    requireValid(bytes.length === end - start);
    this.window = bytes;
    this.base = start;
    return bytes.subarray(0, length);
  }

  async at(position: number): Promise<FileElement> {
    const bytes = await this.read(position, Math.min(12, this.size - position));
    const { id, start, length } = header(bytes);
    const payload = position + start;
    // Only the outer Segment may have an unknown size.
    requireValid(length >= 0 || id === 0x18538067);
    const end = length >= 0 ? payload + length : this.size;
    requireValid(end <= this.size);
    return { id, start: payload, end };
  }

  payload(element: FileElement) {
    return this.read(element.start, element.end - element.start);
  }
}
