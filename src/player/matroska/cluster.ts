import {
  type Bytes,
  element,
  elements,
  field,
  requireValid,
  uint,
  vint,
} from "./ebml.ts";
import { CLUSTER, type MatroskaMetadata } from "./metadata.ts";
import type { RangeReader } from "./ranges.ts";

/** WebM accepts Matroska SimpleBlock and BlockGroup directly. Preserve lacing,
 * keyframe flags, Opus discard padding and signed block offsets byte for byte. */
export function demuxCluster(payload: Bytes, meta: MatroskaMetadata) {
  const time = elements(payload, 0xe7).next().value;
  requireValid(time);
  const ticks = uint(time.data);
  const output: Array<{ raw: Bytes; relative: number }> = [];
  for (const entry of elements(payload)) {
    const grouped = entry.id === 0xa0;
    if (!grouped && entry.id !== 0xa3) continue;
    const block = grouped ? field(entry.data, 0xa1) : entry.data;
    requireValid(block);
    const { value: track, width } = vint(block);
    requireValid(track > 0 && block.length > width + 3);
    const relative = new DataView(block.buffer, block.byteOffset).getInt16(
      width,
    );
    if (track === meta.video || track === meta.audio) {
      // Opus carries intrinsic packet duration. Some muxers additionally
      // write the trimmed duration and DiscardPadding. Preserve the padding
      // only, so a decoder never subtracts it twice from the final packet.
      const raw =
        grouped && track === meta.audio && field(entry.data, 0x75a2)
          ? element(
              0xa0,
              [...elements(entry.data)]
                .filter((e) => ![0x9b, 0xbf].includes(e.id))
                .map((e) => e.raw),
            )
          : entry.raw;
      output.push({ raw, relative });
    } else {
      const sub = meta.subtitles.get(track);
      if (!sub) continue;
      requireValid(grouped && !(block[width + 2]! & 0x06));
      const duration = uint(field(entry.data, 0x9b));
      sub.add(
        block.subarray(width + 3),
        (ticks + relative) * meta.tickMs,
        duration * meta.tickMs,
      );
    }
  }
  if (!output.length) return;
  // Matroska interleaves by decode time whereas WebM MSE requires block
  // timestamps to be nondecreasing, even across different tracks.
  output.sort((a, b) => a.relative - b.relative);
  return element(CLUSTER, [time.raw, ...output.map((block) => block.raw)]);
}

export async function nextCluster(
  reader: RangeReader,
  meta: MatroskaMetadata,
  position: number,
) {
  for (let skipped = 0; position < meta.end; skipped++) {
    requireValid(skipped < 128);
    const part = await reader.at(position);
    requireValid(part.end <= meta.end);
    position = part.end;
    if (part.id !== CLUSTER) continue;
    const data = demuxCluster(await reader.payload(part), meta);
    if (data) return { position, data };
  }
}
