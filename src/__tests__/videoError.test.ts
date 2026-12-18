import { describe, expect, it } from "vitest";
import {
  formatVideoPlaybackError,
  sanitizeMediaErrorMessage,
} from "../player/videoError.ts";

describe("videoError formatting and sanitization", () => {
  it("explains MEDIA_ERR_SRC_NOT_SUPPORTED container/codec incompatibility clearly", () => {
    const msg = formatVideoPlaybackError({
      code: 4,
      message: "MEDIA_ELEMENT_ERROR: Format error",
    });

    expect(msg).toContain("container or codec");
    expect(msg).toContain("MEDIA_ELEMENT_ERROR: Format error");
  });

  it("explains aborted, network, decode, and unknown HTML5 video errors", () => {
    expect(formatVideoPlaybackError({ code: 1 })).toContain("aborted");
    expect(formatVideoPlaybackError({ code: 2 })).toContain("network error");
    expect(formatVideoPlaybackError({ code: 3 })).toContain("could not decode");
    expect(formatVideoPlaybackError(null)).toContain("HTML5 video player");
  });

  it("strips raw stream URLs, query parameters, and tokens from MediaError messages", () => {
    const raw =
      "DEMUXER_ERROR_COULD_NOT_OPEN: https://cdn.example.invalid/stream.mkv?token=super-secret-token&sig=deadbeef";
    const formatted = formatVideoPlaybackError({ code: 4, message: raw });

    expect(formatted).toContain("DEMUXER_ERROR_COULD_NOT_OPEN");
    expect(formatted).not.toContain("cdn.example.invalid");
    expect(formatted).not.toContain("super-secret-token");
    expect(formatted).not.toContain("deadbeef");
    expect(formatted).not.toContain("?token=");
  });

  it("strips relative query strings and credential parameters", () => {
    expect(
      sanitizeMediaErrorMessage(
        "Failed on /streams/video.mp4?access_token=tok123&expires=9999 Bearer eyJhbGci.payload.sig",
      ),
    ).toBe("Failed on");
    expect(
      sanitizeMediaErrorMessage("https://cdn.example.invalid/ep1.mp4?key=abc"),
    ).toBe("");
  });
});
