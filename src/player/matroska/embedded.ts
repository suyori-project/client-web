import type { SubtitleTrack } from "../../api/types.ts";
import { type Bytes, field, str, uint, requireValid } from "./ebml.ts";

interface Cue {
  data: string;
  start: number;
  duration: number;
}

function assTime(ms: number) {
  const time = Math.max(0, Math.round(ms / 10));
  const pair = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return `${Math.floor(time / 360000)}:${pair((time / 6000) % 60)}:${pair((time / 100) % 60)}.${pair(time % 100)}`;
}

/** Keep packets once across range seeks, including Matroska ReadOrder.
 * New selections replay the collected cues before subscribing to later ones. */
export class EmbeddedTrack implements SubtitleTrack {
  readonly trackId: string;
  readonly language: string;
  readonly label: string;
  readonly format: string;
  readonly header: string;
  private readonly cues = new Map<string, Cue>();
  private readonly orders = new Set<string>();
  private readonly listeners = new Set<(cue: Cue) => void>();
  private byteCount = 0;

  constructor(
    track: Bytes,
    readonly fonts: Bytes[],
  ) {
    const number = uint(field(track, 0xd7));
    this.trackId = `matroska-${number}`;
    this.language = str(field(track, 0x22b59c)) || "und";
    this.label = str(field(track, 0x536e)) || "Embedded";
    this.format = str(field(track, 0x86)).endsWith("ASS") ? "ass" : "ssa";
    this.header = str(field(track, 0x63a2));
    requireValid(
      this.header.includes("[Script Info]") && this.header.includes("[Events]"),
    );
  }

  add(payload: Bytes, start: number, duration: number) {
    let data = str(payload);
    const order = data.split(",", 1)[0]!;
    requireValid(
      /^\d{1,6}$/.test(order) &&
        duration > 0 &&
        Number.isFinite(start + duration),
    );
    const key = `${order}:${start}`;
    if (this.cues.has(key)) return;
    // A concatenated segment can restart ReadOrder. Keep later captions
    // distinct for libass while still de-duplicating repeated range reads.
    if (this.orders.has(order)) {
      data = String(1_000_000 + this.cues.size) + data.slice(order.length);
    }
    this.orders.add(order);
    this.byteCount += payload.length;
    requireValid(this.byteCount <= 8 * 1024 * 1024 && this.cues.size < 100_000);
    const cue = { data, start: Math.max(0, start), duration };
    this.cues.set(key, cue);
    for (const listener of this.listeners) listener(cue);
  }

  subscribe(next: (cue: Cue) => void, replay = true) {
    if (replay) for (const cue of this.cues.values()) next(cue);
    this.listeners.add(next);
    return () => this.listeners.delete(next);
  }

  // Plain caption fallback reuses the existing ASS -> WebVTT converter.
  toScript() {
    const lines = [this.header];
    for (const { data, start, duration } of this.cues.values()) {
      const [, layer, ...fields] = data.split(",");
      lines.push(
        `Dialogue: ${layer},${assTime(start)},${assTime(start + duration)},${fields.join(",")}`,
      );
    }
    return lines.join("\n");
  }
}
