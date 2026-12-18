// Subtitle payload decoding, SRT/ASS -> WebVTT conversion, and cue parsing.

export interface SubtitleCue {
  startSeconds: number;
  endSeconds: number;
  text: string;
}

function stripBom(input: string): string {
  return input.startsWith("\uFEFF") ? input.slice(1) : input;
}

function normalizeNewlines(input: string): string {
  return stripBom(input).replace(/\r\n?/g, "\n");
}

function looksLikeRawSubtitleText(input: string): boolean {
  const trimmed = stripBom(input).trimStart();
  return (
    trimmed.startsWith("WEBVTT") ||
    trimmed.startsWith("[Script Info]") ||
    trimmed.includes("-->") ||
    trimmed.includes("\nDialogue:") ||
    trimmed.startsWith("Dialogue:")
  );
}

/**
 * Decodes Proto3 JSON `bytes` (`FetchSubtitleResponse.payload`), which is
 * RFC 4648 base64-encoded UTF-8 text. Falls back gracefully if already plain text.
 */
export function decodeSubtitlePayload(payload: string): string {
  if (!payload) return "";
  if (looksLikeRawSubtitleText(payload)) {
    return normalizeNewlines(payload);
  }

  const compact = payload.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(compact)) {
    return normalizeNewlines(payload);
  }

  try {
    const standard = compact.replace(/-/g, "+").replace(/_/g, "/");
    const padded =
      standard.length % 4 === 0
        ? standard
        : standard + "=".repeat(4 - (standard.length % 4));
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return normalizeNewlines(new TextDecoder("utf-8").decode(bytes));
  } catch {
    return normalizeNewlines(payload);
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad3(n: number): string {
  return String(n).padStart(3, "0");
}

function normalizeSrtTimestamp(raw: string): string | null {
  const match = raw
    .trim()
    .match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = Number(match[4]!.padEnd(3, "0"));
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}.${pad3(millis)}`;
}

/** Convert SubRip (.srt) text into valid WebVTT. */
export function srtToWebVtt(srt: string): string {
  const normalized = normalizeNewlines(srt).trim();
  if (!normalized) return "WEBVTT\n";

  const blocks = normalized.split(/\n{2,}/);
  const cues: string[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
    if (lines.length === 0) continue;

    let timeLineIdx = 0;
    if (/^\d+$/.test(lines[0]!.trim()) && lines.length > 1) {
      timeLineIdx = 1;
    }

    const timeLine = lines[timeLineIdx];
    if (!timeLine || !timeLine.includes("-->")) continue;

    const [startRaw, restRaw] = timeLine.split("-->");
    if (!startRaw || !restRaw) continue;

    const restTokens = restRaw.trim().split(/\s+/);
    const endRaw = restTokens[0] ?? "";
    const cueSettings = restTokens.slice(1).join(" ");

    const start = normalizeSrtTimestamp(startRaw);
    const end = normalizeSrtTimestamp(endRaw);
    if (!start || !end) continue;

    const textLines = lines.slice(timeLineIdx + 1);
    if (textLines.length === 0) continue;

    const header = cueSettings
      ? `${start} --> ${end} ${cueSettings}`
      : `${start} --> ${end}`;
    cues.push(`${header}\n${textLines.join("\n")}`);
  }

  return cues.length > 0 ? `WEBVTT\n\n${cues.join("\n\n")}\n` : "WEBVTT\n";
}

function assTimestampToWebVtt(raw: string): string | null {
  const match = raw
    .trim()
    .match(/^(\d{1,2}):(\d{2}):(\d{2})[.:](\d{1,3})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const frac = match[4]!;
  // ASS uses centiseconds (2 digits); pad to 3 digits for milliseconds.
  const millis = Number(frac.slice(0, 3).padEnd(3, "0"));
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}.${pad3(millis)}`;
}

function cleanAssDialogueText(raw: string): string {
  return raw
    .replace(/\{[^}]*\}/g, "")
    .replace(/\\[Nn]/g, "\n")
    .replace(/\\h/g, "\u00A0")
    .trim();
}

/** Convert ASS/SSA dialogue events into valid WebVTT cues. */
export function assToWebVtt(ass: string): string {
  const lines = normalizeNewlines(ass).split("\n");
  let inEvents = false;
  let startIdx = 1;
  let endIdx = 2;
  let textIdx = 9;
  const cues: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("[") && line.endsWith("]")) {
      inEvents = line.toLowerCase() === "[events]";
      continue;
    }

    if (line.toLowerCase().startsWith("format:")) {
      const cols = line
        .slice("format:".length)
        .split(",")
        .map((c) => c.trim().toLowerCase());
      const s = cols.indexOf("start");
      const e = cols.indexOf("end");
      const t = cols.indexOf("text");
      if (s >= 0 && e >= 0 && t >= 0) {
        startIdx = s;
        endIdx = e;
        textIdx = t;
      }
      continue;
    }

    if (!line.toLowerCase().startsWith("dialogue:")) continue;
    // Allow standalone Dialogue lines even if [Events] header was omitted.
    if (!inEvents && lines.some((l) => l.trim().toLowerCase() === "[events]")) {
      continue;
    }

    const body = line.slice("dialogue:".length).trimStart();
    const parts: string[] = [];
    let cursor = 0;
    for (let i = 0; i < textIdx; i += 1) {
      const comma = body.indexOf(",", cursor);
      if (comma === -1) break;
      parts.push(body.slice(cursor, comma).trim());
      cursor = comma + 1;
    }
    if (parts.length < textIdx) continue;
    parts.push(body.slice(cursor));

    const start = assTimestampToWebVtt(parts[startIdx] ?? "");
    const end = assTimestampToWebVtt(parts[endIdx] ?? "");
    const text = cleanAssDialogueText(parts[textIdx] ?? "");
    if (!start || !end || !text) continue;

    cues.push(`${start} --> ${end}\n${text}`);
  }

  return cues.length > 0 ? `WEBVTT\n\n${cues.join("\n\n")}\n` : "WEBVTT\n";
}

/** Normalize VTT, SRT, or ASS/SSA subtitle text into valid WebVTT. */
export function normalizeToWebVtt(
  content: string,
  format?: string,
  contentType?: string,
): string {
  const normalized = normalizeNewlines(content);
  const fmt = (format ?? "").trim().toLowerCase();
  const mime = (contentType ?? "").trim().toLowerCase();

  if (
    fmt === "vtt" ||
    fmt === "webvtt" ||
    mime.includes("text/vtt") ||
    normalized.trimStart().startsWith("WEBVTT")
  ) {
    const trimmed = normalized.trimStart();
    return trimmed.startsWith("WEBVTT") ? `${trimmed}\n` : `WEBVTT\n\n${trimmed}\n`;
  }

  if (
    fmt === "ass" ||
    fmt === "ssa" ||
    mime.includes("x-ssa") ||
    mime.includes("x-ass") ||
    normalized.includes("[Script Info]") ||
    /^Dialogue:/im.test(normalized)
  ) {
    return assToWebVtt(normalized);
  }

  return srtToWebVtt(normalized);
}

function parseVttTimestampSeconds(raw: string): number | null {
  const parts = raw.trim().split(":");
  if (parts.length !== 2 && parts.length !== 3) return null;
  let hours = 0;
  let minutes = 0;
  let secondsPart = "";
  if (parts.length === 3) {
    hours = Number(parts[0]);
    minutes = Number(parts[1]);
    secondsPart = parts[2]!;
  } else {
    minutes = Number(parts[0]);
    secondsPart = parts[1]!;
  }
  const seconds = Number(secondsPart);
  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds)
  ) {
    return null;
  }
  return hours * 3600 + minutes * 60 + seconds;
}

/** Parse WebVTT cues into timed intervals for accessible subtitle display. */
export function parseWebVttCues(vtt: string): SubtitleCue[] {
  const blocks = normalizeNewlines(vtt).split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
    if (lines.length === 0) continue;
    if (lines[0]!.startsWith("WEBVTT") || lines[0]!.startsWith("NOTE")) {
      continue;
    }

    const timingIdx = lines.findIndex((l) => l.includes("-->"));
    if (timingIdx === -1) continue;

    const [startRaw, restRaw] = lines[timingIdx]!.split("-->");
    if (!startRaw || !restRaw) continue;
    const endRaw = restRaw.trim().split(/\s+/)[0] ?? "";

    const startSeconds = parseVttTimestampSeconds(startRaw);
    const endSeconds = parseVttTimestampSeconds(endRaw);
    if (startSeconds === null || endSeconds === null) continue;

    const text = lines
      .slice(timingIdx + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (!text) continue;

    cues.push({ startSeconds, endSeconds, text });
  }

  return cues;
}

/** Return active cue text at `currentTimeSeconds`, or empty string if none active. */
export function findActiveCueText(
  cues: readonly SubtitleCue[],
  currentTimeSeconds: number,
): string {
  const active = cues
    .filter(
      (cue) =>
        currentTimeSeconds >= cue.startSeconds &&
        currentTimeSeconds <= cue.endSeconds,
    )
    .map((cue) => cue.text);
  return active.join("\n");
}
