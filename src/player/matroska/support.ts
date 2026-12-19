// MSE owns the real video surface. These diagnostics only report APIs and
// decoder configurations the browser actually exposes, never GPU readiness.
export interface DemuxSupport {
  videoDecoder: boolean;
  audioDecoder: boolean;
  externalTextureApi: boolean;
  mseCodecs: string[];
}

interface DecoderApi {
  isConfigSupported(config: object): Promise<{ supported?: boolean }>;
}

interface BrowserApis {
  VideoDecoder?: DecoderApi;
  AudioDecoder?: DecoderApi;
  navigator?: { gpu?: unknown };
  GPUDevice?: { prototype?: { importExternalTexture?: unknown } };
  MediaSource?: { isTypeSupported(type: string): boolean };
}

async function supports(decoder: DecoderApi | undefined, config: object) {
  try {
    return Boolean((await decoder?.isConfigSupported(config))?.supported);
  } catch {
    return false;
  }
}

export async function probeDemuxSupport(
  browser: BrowserApis = globalThis as unknown as BrowserApis,
): Promise<DemuxSupport> {
  const externalTextureApi = Boolean(
    browser.navigator?.gpu &&
    typeof browser.GPUDevice?.prototype?.importExternalTexture === "function",
  );
  const audioDecoder = await supports(browser.AudioDecoder, {
    codec: "opus",
    numberOfChannels: 2,
    sampleRate: 48_000,
  });
  const mseCodecs: string[] = [];
  let videoDecoder = false;
  for (const [id, codec, mse] of [
    ["av1", "av01.0.08M.08", "av01.0.08M.08"],
    ["vp9", "vp09.00.41.08", "vp9"],
  ] as const) {
    if (!(await supports(browser.VideoDecoder, { codec }))) continue;
    videoDecoder = true;
    try {
      if (
        audioDecoder &&
        browser.MediaSource?.isTypeSupported(`video/webm; codecs="${mse},opus"`)
      )
        mseCodecs.push(id);
    } catch {
      // A disabled or incomplete MSE API cannot take this codec.
    }
  }
  return { audioDecoder, videoDecoder, externalTextureApi, mseCodecs };
}
