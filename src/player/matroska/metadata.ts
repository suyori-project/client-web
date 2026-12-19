import type { ChapterMark } from "../../api/types.ts";
import {
  type Bytes,
  element,
  elements,
  field,
  join,
  requireValid,
  str,
  uint,
} from "./ebml.ts";
import { EmbeddedTrack } from "./embedded.ts";
import type { RangeReader } from "./ranges.ts";

export const CLUSTER = 0x1f43b675;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const CHAPTERS = 0x1043a770;
const ATTACHMENTS = 0x1941a469;
const CUES = 0x1c53bb6b;
const SECTIONS = new Set([INFO, TRACKS, CHAPTERS, ATTACHMENTS, CUES]);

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
      requireValid(chapters.length <= 4096);
    }
  }
  return chapters.sort((a, b) => a.startSeconds - b.startSeconds);
}

function parseFonts(section?: Bytes) {
  const fonts: Bytes[] = [];
  let remaining = 32 * 1024 * 1024;
  if (section) {
    for (const { data } of elements(section, 0x61a7)) {
      const filename = str(field(data, 0x466e));
      const mime = str(field(data, 0x4660));
      if (!/\.(ttf|otf|ttc)$/i.test(filename) && !/^font\//i.test(mime))
        continue;
      const font = field(data, 0x465c);
      requireValid(
        font?.length &&
          font.length <= Math.min(remaining, 8 * 1024 * 1024) &&
          fonts.length < 32,
      );
      fonts.push(font.slice());
      remaining -= font.length;
    }
  }
  return fonts;
}

function parseTracks(section: Bytes, fonts: Bytes[]) {
  const subtitles = new Map<number, EmbeddedTrack>();
  const numbers = new Set<number>();
  const tracks: Array<{
    number: number;
    type: number;
    raw: Bytes;
    codec: string;
    preferred: number;
    encoded: boolean;
  }> = [];
  for (const { data, raw } of elements(section, 0xae)) {
    const number = uint(field(data, 0xd7));
    requireValid(number > 0 && !numbers.has(number) && numbers.size < 128);
    numbers.add(number);
    if (!uint(field(data, 0xb9), 1)) continue;
    const codec = str(field(data, 0x86));
    const type = uint(field(data, 0x83));
    if (
      type === 17 &&
      ["S_ASS", "S_SSA", "S_TEXT/ASS", "S_TEXT/SSA"].includes(codec)
    ) {
      requireValid(!field(data, 0x6d80));
      subtitles.set(number, new EmbeddedTrack(data, fonts));
    } else if (type === 1 || type === 2) {
      tracks.push({
        number,
        type,
        raw,
        codec,
        preferred: uint(field(data, 0x88), 1),
        encoded: Boolean(field(data, 0x6d80)),
      });
    }
  }
  const select = (type: number) =>
    tracks.find((t) => t.type === type && t.preferred) ??
    tracks.find((t) => t.type === type);
  const video = select(1);
  const audio = select(2);
  requireValid(video && !video.encoded && !audio?.encoded);
  const videoCodec =
    video.codec === "V_AV1"
      ? "av01.0.08M.08"
      : video.codec === "V_VP9"
        ? "vp9"
        : undefined;
  requireValid(videoCodec && (!audio || audio.codec === "A_OPUS"));
  return {
    subtitles,
    video: video.number,
    audio: audio?.number,
    mime: `video/webm; codecs="${videoCodec}${audio ? ",opus" : ""}"`,
    initTracks: element(TRACKS, audio ? [video.raw, audio.raw] : [video.raw]),
  };
}

function parseInfo(data: Bytes) {
  const tickMs = uint(field(data, 0x2ad7b1), 1e6) / 1e6;
  const bytes = field(data, 0x4489);
  requireValid(tickMs > 0 && (bytes?.length === 8 || bytes?.length === 4));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ticks = bytes.length === 8 ? view.getFloat64(0) : view.getFloat32(0);
  const duration = (ticks * tickMs) / 1000;
  requireValid(Number.isFinite(duration) && duration > 0);
  const fields = [...elements(data)].filter((e) =>
    [0x2ad7b1, 0x4489, 0x4d80, 0x5741].includes(e.id),
  );
  return {
    tickMs,
    duration,
    initInfo: element(
      INFO,
      fields.map((e) => e.raw),
    ),
  };
}

function parseIndex(
  data: Bytes | undefined,
  video: number,
  subtitles: Map<number, EmbeddedTrack>,
  base: number,
  tickMs: number,
) {
  const index: Array<{ time: number; offset: number }> = [];
  const captions: Array<{ time: number; end: number; offset: number }> = [];
  if (data) {
    for (const point of elements(data, 0xbb)) {
      const time = (uint(field(point.data, 0xb3)) * tickMs) / 1000;
      for (const { data: pos } of elements(point.data, 0xb7)) {
        const track = uint(field(pos, 0xf7));
        const offset = base + uint(field(pos, 0xf1));
        if (track === video && index.at(-1)?.offset !== offset)
          index.push({ time, offset });
        if (subtitles.has(track)) {
          const duration = (uint(field(pos, 0xb2)) * tickMs) / 1000;
          if (duration) captions.push({ time, offset, end: time + duration });
        }
      }
    }
  }
  return { index, captions };
}

// The WebM byte stream format requires EBML, an open Segment, Info and Tracks.
// Only the container changes. Compressed video and audio packets are preserved.
const WEBM_HEADER = Uint8Array.of(
  0x1a,
  0x45,
  0xdf,
  0xa3,
  0x9f,
  0x42,
  0x86,
  0x81,
  1,
  0x42,
  0xf7,
  0x81,
  1,
  0x42,
  0xf2,
  0x81,
  4,
  0x42,
  0xf3,
  0x81,
  8,
  0x42,
  0x82,
  0x84,
  0x77,
  0x65,
  0x62,
  0x6d,
  0x42,
  0x87,
  0x81,
  4,
  0x42,
  0x85,
  0x81,
  2,
  0x18,
  0x53,
  0x80,
  0x67,
  0xff,
);

export async function readMetadata(reader: RangeReader) {
  const ebml = await reader.at(0);
  requireValid(
    ebml.id === 0x1a45dfa3 &&
      str(field(await reader.payload(ebml), 0x4282)) === "matroska",
  );
  const segment = await reader.at(ebml.end);
  requireValid(segment.id === 0x18538067);
  const offsets = new Map<number, number>();
  let position = segment.start;
  for (let i = 0; ; i++) {
    requireValid(i < 128 && position < segment.end);
    const part = await reader.at(position);
    if (part.id === CLUSTER) break;
    if (SECTIONS.has(part.id)) offsets.set(part.id, position);
    if (part.id === 0x114d9b74) {
      // SeekHead addresses are relative to the Segment payload, not the file.
      for (const { data } of elements(await reader.payload(part), 0x4dbb)) {
        const id = uint(field(data, 0x53ab));
        if (SECTIONS.has(id))
          offsets.set(id, segment.start + uint(field(data, 0x53ac)));
      }
    }
    position = part.end;
  }
  const section = async (id: number) => {
    const offset = offsets.get(id);
    if (offset === undefined) return;
    const part = await reader.at(offset);
    requireValid(part.id === id && part.end <= segment.end);
    return reader.payload(part);
  };
  const infoBytes = await section(INFO);
  const trackBytes = await section(TRACKS);
  requireValid(infoBytes && trackBytes);
  const { tickMs, duration, initInfo } = parseInfo(infoBytes);
  const { initTracks, ...tracks } = parseTracks(
    trackBytes,
    parseFonts(await section(ATTACHMENTS)),
  );
  return {
    ...tracks,
    tickMs,
    duration,
    init: join([WEBM_HEADER, initInfo, initTracks]),
    chapters: parseChapters(await section(CHAPTERS)),
    ...parseIndex(
      await section(CUES),
      tracks.video,
      tracks.subtitles,
      segment.start,
      tickMs,
    ),
    firstCluster: position,
    end: segment.end,
  };
}

export type MatroskaMetadata = Awaited<ReturnType<typeof readMetadata>>;
