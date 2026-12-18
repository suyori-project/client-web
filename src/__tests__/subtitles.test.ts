import { describe, expect, it } from "vitest";
import {
  assToWebVtt,
  decodeSubtitlePayload,
  findActiveCueText,
  normalizeToWebVtt,
  parseWebVttCues,
  srtToWebVtt,
} from "../player/subtitles.ts";

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

describe("subtitles utilities", () => {
  it("decodes UTF-8 base64 Proto3 bytes payloads without mangling multibyte text", () => {
    const raw = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nこんにちは世界\n";
    const base64 = encodeUtf8Base64(raw);
    expect(decodeSubtitlePayload(base64)).toBe(raw);
  });

  it("converts SRT subtitles to valid WebVTT", () => {
    const srt = [
      "1",
      "00:00:01,250 --> 00:00:04,500",
      "Hello, world!",
      "Second line",
      "",
      "2",
      "00:01:02,005 --> 00:01:05,900",
      "Goodbye.",
    ].join("\r\n");

    const vtt = srtToWebVtt(srt);
    expect(vtt).toBe(
      [
        "WEBVTT",
        "",
        "00:00:01.250 --> 00:00:04.500",
        "Hello, world!",
        "Second line",
        "",
        "00:01:02.005 --> 00:01:05.900",
        "Goodbye.",
        "",
      ].join("\n"),
    );
  });

  it("converts ASS/SSA events into WebVTT while preserving commas and cleaning override tags", () => {
    const ass = [
      "[Script Info]",
      "Title: Sample",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:02.50,0:00:06.05,Default,,0,0,0,,{\\i1}First line, with comma\\NSecond\\hline{\\i0}",
      "Dialogue: 0,0:01:10.00,0:01:12.25,Default,,0,0,0,,{\\an8}Top sign",
    ].join("\n");

    const vtt = assToWebVtt(ass);
    expect(vtt).toBe(
      [
        "WEBVTT",
        "",
        "00:00:02.500 --> 00:00:06.050",
        "First line, with comma",
        "Second\u00A0line",
        "",
        "00:01:10.000 --> 00:01:12.250",
        "Top sign",
        "",
      ].join("\n"),
    );
  });

  it("preserves WebVTT directly and parses timed cues accurately", () => {
    const input =
      "WEBVTT\n\n00:00:01.000 --> 00:00:03.500\nLine one\n\n00:00:05.000 --> 00:00:08.000\nLine two\n";
    const normalized = normalizeToWebVtt(input, "vtt", "text/vtt");
    expect(normalized.startsWith("WEBVTT")).toBe(true);

    const cues = parseWebVttCues(normalized);
    expect(cues).toEqual([
      { startSeconds: 1, endSeconds: 3.5, text: "Line one" },
      { startSeconds: 5, endSeconds: 8, text: "Line two" },
    ]);
    expect(findActiveCueText(cues, 0.5)).toBe("");
    expect(findActiveCueText(cues, 2.0)).toBe("Line one");
    expect(findActiveCueText(cues, 6.0)).toBe("Line two");
  });
});
