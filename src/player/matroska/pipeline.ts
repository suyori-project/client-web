import type { MediaStreamDescriptor } from "../../api/types.ts";
import { demuxCluster, nextCluster } from "./cluster.ts";
import { requireValid } from "./ebml.ts";
import { CLUSTER, readMetadata } from "./metadata.ts";
import { RangeReader } from "./ranges.ts";

// Appends and removals may not overlap. Wait for updateend even on a slow
// decoder, and detach the listeners when the source is replaced or stopped.
function update(
  buffer: SourceBuffer,
  signal: AbortSignal,
  operation: () => void,
) {
  return new Promise<void>((resolve, reject) => {
    const listeners = new AbortController();
    const done = (ok: boolean) => {
      listeners.abort();
      if (ok) resolve();
      else reject(new Error("Media buffer unavailable."));
    };
    const options = { signal: listeners.signal };
    buffer.addEventListener("updateend", () => done(true), options);
    buffer.addEventListener("error", () => done(false), options);
    buffer.addEventListener("abort", () => done(false), options);
    signal.addEventListener("abort", () => done(false), options);
    try {
      signal.throwIfAborted();
      operation();
    } catch {
      done(false);
    }
  });
}

function bufferedUntil(ranges: TimeRanges, time: number) {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= time + 0.05 && ranges.end(i) > time)
      return ranges.end(i);
  }
  return 0;
}

/** Validate the source and demux the first cluster before replacing the current
 * URL. Only the demuxed WebM track pair is appended to the browser decoder. */
export async function prepareMatroska(
  stream: MediaStreamDescriptor,
  video: HTMLVideoElement,
  signal: AbortSignal,
  onFailure: () => void,
) {
  requireValid(stream.supportsByteRange && typeof MediaSource !== "undefined");
  const reader = new RangeReader(
    stream.streamUrl,
    Number(stream.sizeBytes),
    signal,
  );
  const meta = await readMetadata(reader);
  requireValid(MediaSource.isTypeSupported(meta.mime));
  const first = await nextCluster(reader, meta, meta.firstCluster);
  requireValid(first);
  const { data: firstData, position: afterFirst } = first;
  signal.throwIfAborted();
  const source = new MediaSource();
  const url = URL.createObjectURL(source);
  const startup = window.setTimeout(fail, 20_000);
  let failed = false;

  function fail() {
    if (signal.aborted || failed) return;
    failed = true;
    window.clearTimeout(startup);
    onFailure();
  }

  async function open() {
    const buffer = source.addSourceBuffer(meta.mime);
    await update(buffer, signal, () => buffer.appendBuffer(meta.init));
    source.duration = meta.duration;
    await update(buffer, signal, () => buffer.appendBuffer(firstData));
    let position = afterFirst;
    let busy = false;
    let seekRequested = false;

    async function pump() {
      if (busy || failed || signal.aborted) return;
      busy = true;
      try {
        while (!failed && !signal.aborted) {
          const time = video.currentTime;
          const ranges = buffer.buffered;
          const end = bufferedUntil(ranges, time);
          if (seekRequested && !end && time < meta.duration) {
            seekRequested = false;
            // Start one keyframe early so the decoder gets audio pre-roll.
            position = meta.firstCluster;
            for (const cue of meta.index) {
              if (cue.time > time - 1) break;
              position = cue.offset;
            }
            // A subtitle can span several keyframes. Fetch its original
            // cluster if the seek starts later than the caption.
            const earlier = new Set(
              meta.captions
                .filter(
                  (c) => c.offset < position && c.time <= time && c.end > time,
                )
                .map((c) => c.offset),
            );
            requireValid(earlier.size <= 16);
            for (const offset of earlier) {
              const cluster = await reader.at(offset);
              requireValid(cluster.id === CLUSTER && cluster.end <= meta.end);
              demuxCluster(await reader.payload(cluster), meta);
            }
            if (seekRequested) continue;
          }
          seekRequested = false;
          if (ranges.length && time > 45 && ranges.start(0) < time - 45) {
            await update(buffer, signal, () => buffer.remove(0, time - 30));
            continue;
          }
          if (end - time > 30) break;
          if (position === meta.end && source.readyState === "ended") break;
          const next = await nextCluster(reader, meta, position);
          if (seekRequested) continue;
          if (!next) {
            position = meta.end;
            if (source.readyState === "open") source.endOfStream();
            break;
          }
          await update(buffer, signal, () => buffer.appendBuffer(next.data));
          position = next.position;
        }
      } catch {
        fail();
      } finally {
        busy = false;
      }
    }

    video.addEventListener("timeupdate", () => void pump(), { signal });
    video.addEventListener(
      "seeking",
      () => {
        seekRequested = true;
        void pump();
      },
      { signal },
    );
    await pump();
  }

  source.addEventListener("sourceopen", () => void open().catch(fail), {
    signal,
    once: true,
  });
  video.addEventListener(
    "loadeddata",
    () => {
      if (video.currentSrc === url) window.clearTimeout(startup);
    },
    { signal },
  );
  signal.addEventListener(
    "abort",
    () => {
      window.clearTimeout(startup);
      URL.revokeObjectURL(url);
    },
    { once: true },
  );
  return {
    url,
    chapters: meta.chapters,
    subtitles: Array.from(meta.subtitles.values()),
  };
}
