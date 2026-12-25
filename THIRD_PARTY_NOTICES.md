# Third-Party Notices

`suyori-project/client-web` is licensed under `AGPL-3.0-or-later`.

Key upstream dependencies and self-hosted runtime assets:
- `@suyori/sdk` (`MIT OR Apache-2.0`) — Suyori TypeScript contract SDK
- `react`, `react-dom` (`MIT`) — User interface runtime
- [WebGPU-Player](https://github.com/alchemyyy/WebGPU-Player) via `@aiostreams/webgpu-player@0.5.3` (`MIT AND LGPL-2.1-or-later AND BSD-2-Clause`) — Browser WebGPU + WebCodecs playback engine, engine workers, Dolby Vision RPU parser, audio output stage, and self-hosted lazy WebAssembly/WGSL decoder packages served under `/webgpu-player/`:
  - WebGPU-Player engine & audio output stage (`MIT`, Copyright (c) alchemyyy)
  - [Mediabunny](https://github.com/Vanilagy/mediabunny) (`MPL-2.0`) — Client-side Matroska/MP4/WebM/TS container demuxer bundled in the engine workers
  - [dovi_tool / dolby_vision](https://github.com/quietvoid/dovi_tool) (`MIT`) — Dolby Vision RPU parser (`libdovi/dovi-rpu-parser.wasm`)
  - [FFmpeg](https://ffmpeg.org/) (`LGPL-2.1-or-later`) — Supplemental AC-3, E-AC-3, TrueHD/MLP, MPEG-2, MPEG-4, VC-1, JPEG 2000, and WMA decoder packages (`wgpud/*.wasm`). Corresponding source archives (`ffmpeg-a59498db085e3d635532397128550141ab87408a.tar.gz`, `webgpu-player-decoders-672c83e67ce2.tar.gz`) are distributed in [alchemyyy/webgpu-player-decoders v0.1.1](https://github.com/alchemyyy/webgpu-player-decoders/releases/tag/v0.1.1); license text (`FFmpeg-COPYING.LGPLv2.1`) and `SOURCE.txt` are served alongside the modules under `/webgpu-player/wgpud/`.
  - [libdcadec](https://github.com/foo86/dcadec) (`LGPL-2.1-or-later`) — Supplemental DTS / DTS-HD MA decoder package (`wgpud/dts.wasm`). Corresponding source archive (`dcadec-b93deed1a231dd6dd7e39b9fe7d2abe05aa00158.tar.gz`) is distributed in [alchemyyy/webgpu-player-decoders v0.1.1](https://github.com/alchemyyy/webgpu-player-decoders/releases/tag/v0.1.1); license text (`libdcadec-COPYING.LGPLv2.1`) and `SOURCE.txt` are served under `/webgpu-player/wgpud/`.
  - [libaom](https://aomedia.googlesource.com/aom) (`BSD-2-Clause`) — Supplemental AV1 decoder package (`wgpud/av1.wasm`, `libaom-LICENSE`)
  - MIT Media Lab 1994 KEMAR HRIR dataset — HRTF/HRIR impulse response data (Bill Gardner and Keith Martin, MIT Media Lab, 1994; free for commercial and non-commercial use with attribution) used by WebGPU-Player's binaural spatial audio output stage
- [hls.js](https://github.com/video-dev/hls.js) (`Apache-2.0`) — Lazy-loaded HTTP Live Streaming (VOD HLS) Media Source Extensions playback engine
- [webgpu-player-passes](https://github.com/alchemyyy/webgpu-player-passes) (`v0.1.0`, `MIT`) — Self-hosted lazy-loaded WGSL shader passes served under `/webgpu-passes/`:
  - `catmull-rom.wgsl`, `sharpen.wgsl`, `smooth-motion.wgsl` (`MIT`, Copyright (c) alchemyyy)
  - [Anime4K](https://github.com/bloc97/Anime4K) (`MIT`, Copyright (c) 2019 bloc97) — `anime4k-l.wgsl`, `anime4k-ul.wgsl` (`Anime4K-LICENSE`)
  - [NVIDIA Image Scaling](https://github.com/NVIDIAGameWorks/NVIDIAImageScaling) (`MIT`, Copyright (c) 2022 NVIDIA CORPORATION & AFFILIATES) — `NVScaler.wgsl`, `NVSharpen.wgsl` (`NIS-LICENSE`)
- [JASSUB](https://github.com/ThaUnknown/jassub) — ASS/SSA rendering with a WebAssembly build of libass. The package declares `LGPL-2.1-or-later AND (FTL OR GPL-2.0-or-later) AND MIT AND MIT-Modern-Variant AND ISC AND NTP AND Zlib AND BSL-1.0`. Its bundled [Liberation Sans](https://github.com/liberation-fonts/liberation-fonts) fallback uses the SIL Open Font License.
- `abslink` (`Apache-2.0`), `rvfc-polyfill` (`GPL-3.0`), `lfa-ponyfill` and `throughput` (`MIT`) — JASSUB worker and video integration
- `vite`, `@vitejs/plugin-react` (`MIT`) — Frontend build tooling and development server
- `typescript` (`Apache-2.0`) — Static type checking
- `vitest` (`MIT`) — Unit test runner
- `playwright-core` (`Apache-2.0`, devDependency) — Real-browser playback verification
- `nginxinc/nginx-unprivileged` (`BSD-2-Clause` / `Apache-2.0` container base) — Static asset serving runtime image

The production build emits bundled package notices at `/licenses.md`. See [package-lock.json](package-lock.json) for exact package versions and source archives.
