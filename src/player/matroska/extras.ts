// Lightweight Matroska header reader for WebGPU-Player: extracts chapters,
// embedded fonts (TTF/OTF/TTC), and all subtitle tracks (ASS/SSA, UTF8/SRT,
// and HDMV PGS) regardless of video/audio codec (HEVC 10-bit, AV1, FLAC, etc.).

import type { ChapterMark, SubtitleTrack } from "../../api/types.ts";
import { PgsDecoder, type PgsDisplaySet } from "../pgsRenderer.ts";
import type { WebGpuSubtitleBlock } from "../webgpu/types.ts";
import {
  type Bytes,
  elements,
  field,
  requireValid,
  str,
  uint,
} from "./ebml.ts";
import { EmbeddedTrack } from "./embedded.ts";
import { CLUSTER } from "./metadata.ts";
import { RangeReader } from "./ranges.ts";

const TRACKS = 0x1654ae6b;
const CHAPTERS = 0x1043a770;
const ATTACHMENTS = 0x1941a469;
const EXTRA_SECTIONS = new Set([TRACKS, CHAPTERS, ATTACHMENTS]);

function formatSrtTime(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1000);
  const millis = clamped % 1000;
  const pad2 = (v: number) => String(v).padStart(2, "0");
  const pad3 = (v: number) => String(v).padStart(3, "0");
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}.${pad3(millis)}`;
}

/** Embedded Matroska UTF-8 / SRT subtitle track populated dynamically as clusters stream. */
export class EmbeddedTextTrack implements SubtitleTrack {
  readonly trackId: string;
  readonly language: string;
  readonly label: string;
  readonly format = "vtt";
  private readonly cues = new Map<
    string,
    { startMs: number; endMs: number; text: string }
  >();
  private readonly listeners = new Set<() => void>();

  constructor(track: Bytes) {
    const number = uint(field(track, 0xd7));
    this.trackId = `matroska-text-${number}`;
    this.language = str(field(track, 0x22b59c)) || "und";
    this.label = str(field(track, 0x536e)) || "Embedded";
  }

  add(payload: Bytes, startMs: number, durationMs: number | null): void {
    const text = str(payload).trim();
    if (!text) return;
    const duration = durationMs && durationMs > 0 ? durationMs : 4_000;
    const start = Math.max(0, startMs);
    const key = `${Math.round(start)}:${text.slice(0, 48)}`;
    if (this.cues.has(key)) return;
    if (this.cues.size >= 50_000) return;
    this.cues.set(key, { startMs: start, endMs: start + duration, text });
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  toWebVtt(): string {
    const sorted = Array.from(this.cues.values()).sort(
      (a, b) => a.startMs - b.startMs,
    );
    const lines = ["WEBVTT", ""];
    for (const cue of sorted) {
      lines.push(
        `${formatSrtTime(cue.startMs)} --> ${formatSrtTime(cue.endMs)}`,
      );
      lines.push(cue.text);
      lines.push("");
    }
    return lines.join("\n");
  }
}

/** Embedded Matroska HDMV PGS bitmap subtitle track populated dynamically. */
export class EmbeddedPgsTrack implements SubtitleTrack {
  readonly trackId: string;
  readonly language: string;
  readonly label: string;
  readonly format = "pgs";
  private readonly decoder = new PgsDecoder();
  private readonly displaySets: PgsDisplaySet[] = [];
  private readonly seenKeys = new Set<string>();
  private readonly listeners = new Set<() => void>();

  constructor(track: Bytes) {
    const number = uint(field(track, 0xd7));
    this.trackId = `matroska-pgs-${number}`;
    this.language = str(field(track, 0x22b59c)) || "und";
    this.label = str(field(track, 0x536e)) || "Embedded (PGS)";
  }

  add(payload: Bytes, ptsMs: number): void {
    const key = `${Math.round(ptsMs)}:${payload.byteLength}:${payload[0] ?? 0}`;
    if (this.seenKeys.has(key)) return;
    this.seenKeys.add(key);
    const produced = this.decoder.feed(payload, ptsMs);
    if (produced.length === 0) return;
    for (const set of produced) {
      this.displaySets.push(set);
    }
    this.displaySets.sort((a, b) => a.ptsMs - b.ptsMs);
    for (const listener of this.listeners) listener();
  }

  getDisplaySetAt(timeSeconds: number): PgsDisplaySet | null {
    const targetMs = timeSeconds * 1000;
    let active: PgsDisplaySet | null = null;
    for (const set of this.displaySets) {
      if (set.ptsMs <= targetMs + 20) active = set;
      else break;
    }
    if (!active || active.objects.length === 0) return null;
    return active;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export type EmbeddedSubtitleTrack =
  | EmbeddedTrack
  | EmbeddedTextTrack
  | EmbeddedPgsTrack;

export interface MatroskaExtras {
  chapters: ChapterMark[];
  fonts: Bytes[];
  subtitlesByTrackNumber: Map<number, EmbeddedSubtitleTrack>;
  subtitles: EmbeddedSubtitleTrack[];
}

function parseChapters(section?: Bytes): ChapterMark[] {
  const chapters: ChapterMark[] = [];
  const edition = section && field(section, 0x45b9);
  if (edition) {
    for (const { data } of elements(edition, 0xb6)) {
      const display = field(data, 0x80);
      const title = display && str(field(display, 0x85));
      chapters.push({
        title: title || `Chapter ${chapters.length + 1}`,
        startSeconds: uint(field(data, 0x91)) / 1e9,
        endSeconds: uint(field(data, 0x92)) / 1e9,
      });
      if (chapters.length >= 4096) break;
    }
  }
  return chapters.sort((a, b) => a.startSeconds - b.startSeconds);
}

function parseFonts(section?: Bytes): Bytes[] {
  const fonts: Bytes[] = [];
  let remaining = 32 * 1024 * 1024;
  if (section) {
    for (const { data } of elements(section, 0x61a7)) {
      const filename = str(field(data, 0x466e));
      const mime = str(field(data, 0x4660));
      if (!/\.(ttf|otf|ttc)$/i.test(filename) && !/^font\//i.test(mime)) {
        continue;
      }
      const font = field(data, 0x465c);
      if (
        !font?.length ||
        font.length > Math.min(remaining, 8 * 1024 * 1024) ||
        fonts.length >= 32
      ) {
        continue;
      }
      fonts.push(font.slice());
      remaining -= font.length;
    }
  }
  return fonts;
}

function parseSubtitleTracks(
  section: Bytes,
  fonts: Bytes[],
): Map<number, EmbeddedSubtitleTrack> {
  const subtitles = new Map<number, EmbeddedSubtitleTrack>();
  for (const { data } of elements(section, 0xae)) {
    const number = uint(field(data, 0xd7));
    if (!number || subtitles.has(number)) continue;
    if (!uint(field(data, 0xb9), 1)) continue;
    const type = uint(field(data, 0x83));
    if (type !== 17) continue;
    // Skip tracks with content compression/encryption we cannot decode inline.
    if (field(data, 0x6d80)) continue;
    const codec = str(field(data, 0x86));
    try {
      if (["S_ASS", "S_SSA", "S_TEXT/ASS", "S_TEXT/SSA"].includes(codec)) {
        subtitles.set(number, new EmbeddedTrack(data, fonts));
      } else if (codec === "S_TEXT/UTF8" || codec === "S_TEXT/WEBVTT") {
        subtitles.set(number, new EmbeddedTextTrack(data));
      } else if (codec === "S_HDMV/PGS") {
        subtitles.set(number, new EmbeddedPgsTrack(data));
      }
    } catch {
      // Ignore malformed individual subtitle track definitions.
    }
  }
  return subtitles;
}

/**
 * Feeds streamed Matroska subtitle blocks emitted by WebGPU-Player into the
 * matching extracted embedded subtitle tracks.
 */
export function feedMatroskaSubtitleBlocks(
  extras: MatroskaExtras | null,
  blocks: readonly WebGpuSubtitleBlock[],
): void {
  if (!extras || blocks.length === 0) return;
  for (const block of blocks) {
    const track = extras.subtitlesByTrackNumber.get(block.trackNumber);
    if (!track) continue;
    const payload: Bytes =
      block.data.buffer instanceof ArrayBuffer
        ? (block.data as Bytes)
        : new Uint8Array(block.data);
    try {
      if (track instanceof EmbeddedTrack) {
        const duration =
          block.durationMs && block.durationMs > 0 ? block.durationMs : 4_000;
        track.add(payload, block.timestampMs, duration);
      } else if (track instanceof EmbeddedTextTrack) {
        track.add(payload, block.timestampMs, block.durationMs);
      } else if (track instanceof EmbeddedPgsTrack) {
        track.add(payload, block.timestampMs);
      }
    } catch {
      // Ignore malformed individual subtitle blocks without disrupting playback.
    }
  }
}

/**
 * Reads Matroska chapters, embedded fonts, and subtitle track metadata over
 * HTTP byte ranges. Returns null cleanly for non-Matroska containers or errors.
 */
export async function readMatroskaExtras(
  url: string,
  sizeBytes: number | undefined,
  signal: AbortSignal,
): Promise<MatroskaExtras | null> {
  try {
    let totalSize = sizeBytes && Number.isFinite(sizeBytes) ? sizeBytes : 0;
    if (totalSize <= 0) {
      const head = await fetch(new URL(url, document.baseURI), {
        method: "HEAD",
        signal,
        credentials: "same-origin",
        referrerPolicy: "no-referrer",
      });
      if (!head.ok) return null;
      totalSize = Number(head.headers.get("content-length")) || 0;
    }
    if (totalSize <= 32) return null;
    const reader = new RangeReader(url, totalSize, signal);
    const ebml = await reader.at(0);
    requireValid(
      ebml.id === 0x1a45dfa3 &&
        str(field(await reader.payload(ebml), 0x4282)) === "matroska",
    );
    const segment = await reader.at(ebml.end);
    requireValid(segment.id === 0x18538067);

    const offsets = new Map<number, number>();
    let position = segment.start;
    for (let i = 0; i < 128 && position < segment.end; i += 1) {
      const part = await reader.at(position);
      if (part.id === CLUSTER) break;
      if (EXTRA_SECTIONS.has(part.id)) offsets.set(part.id, position);
      if (part.id === 0x114d9b74) {
        for (const { data } of elements(await reader.payload(part), 0x4dbb)) {
          const id = uint(field(data, 0x53ab));
          if (EXTRA_SECTIONS.has(id)) {
            offsets.set(id, segment.start + uint(field(data, 0x53ac)));
          }
        }
      }
      position = part.end;
    }

    const section = async (id: number) => {
      const offset = offsets.get(id);
      if (offset === undefined) return undefined;
      const part = await reader.at(offset);
      if (part.id !== id || part.end > segment.end) return undefined;
      return reader.payload(part);
    };

    const [trackBytes, attachmentBytes, chapterBytes] = await Promise.all([
      section(TRACKS),
      section(ATTACHMENTS),
      section(CHAPTERS),
    ]);
    const fonts = parseFonts(attachmentBytes);
    const subtitlesByTrackNumber = trackBytes
      ? parseSubtitleTracks(trackBytes, fonts)
      : new Map<number, EmbeddedSubtitleTrack>();
    return {
      chapters: parseChapters(chapterBytes),
      fonts,
      subtitlesByTrackNumber,
      subtitles: Array.from(subtitlesByTrackNumber.values()),
    };
  } catch {
    return null;
  }
}
