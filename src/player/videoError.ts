export interface MediaErrorLike {
  code?: number;
  message?: string;
}

const MEDIA_ERR_ABORTED = 1;
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

const URL_PATTERN = /\b(?:https?|blob|wss?):\/\/[^\s"'<>]+/gi;
const MEDIA_PATH = /\/(?:sessions|plugins\/storage_local\/files)\/[^\s"'<>]+/gi;
const QUERY_FRAGMENT_PATTERN = /[^\s"'<>]*\?[^\s"'<>]+/g;
const SENSITIVE_PARAM_PATTERN =
  /\b(?:access_token|refresh_token|id_token|token|auth|authorization|sig|signature|api_key|apikey|key|secret|password|session|cookie|jwt|expires|hdnts|x-amz-[a-z0-9-]+)=[^\s&;,"'<>]+/gi;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;

/**
 * Strips raw URLs, query parameters, and credential-like key/value pairs from
 * browser `MediaError.message` strings so stream tokens are never surfaced in UI.
 */
export function sanitizeMediaErrorMessage(message?: string): string {
  if (!message) return "";
  const cleaned = message
    .replace(URL_PATTERN, "")
    .replace(MEDIA_PATH, "")
    .replace(QUERY_FRAGMENT_PATTERN, "")
    .replace(SENSITIVE_PARAM_PATTERN, "")
    .replace(BEARER_PATTERN, "")
    .replace(/(?:""|''|\(\))/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .replace(/[:;,\-–—]+$/g, "")
    .trim();

  if (!cleaned) return "";
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned;
}

/**
 * Formats an HTML5 `<video>` `MediaError` into a clear, sanitized user-facing
 * explanation without leaking stream URLs, query parameters, or tokens.
 */
export function formatVideoPlaybackError(
  mediaError: MediaErrorLike | null | undefined,
): string {
  let summary: string;
  switch (mediaError?.code) {
    case MEDIA_ERR_ABORTED:
      summary =
        "Video playback was aborted before the stream finished loading.";
      break;
    case MEDIA_ERR_NETWORK:
      summary =
        "A network error interrupted video playback. Check your connection and try again.";
      break;
    case MEDIA_ERR_DECODE:
      summary =
        "The browser could not decode this video stream. The stream may use an unsupported codec profile or bit depth, or be corrupted.";
      break;
    case MEDIA_ERR_SRC_NOT_SUPPORTED:
      summary =
        "This browser cannot play the stream's container or codec format. The selected source may require an unsupported container or codec.";
      break;
    default:
      summary =
        "The browser's HTML5 video player could not load or play this stream.";
      break;
  }

  const detail = sanitizeMediaErrorMessage(mediaError?.message);
  return detail ? `${summary} (${detail})` : summary;
}
