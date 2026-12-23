# Repository Instructions (`client-web`)

## Scope
Browser client for Suyori (`AGPL-3.0-or-later`) built with React 19, TypeScript, Vite, and Vitest. Consumes only the Public Client API (`suyori.api.v1.*`) over ConnectRPC JSON and streams media exclusively through the same-origin `/media/` relay.

## Architectural Rules
- Never call `suyori.ops.v1.OpsService` or render operational, plugin, or server configuration controls in `client-web`. Profile settings are strictly limited to personal playback preferences, self-service tracker OAuth linking, and personal library sync/conflict resolution.
- Use the self-hosted WebGPU-Player engine (`WebGPU` + `WebCodecs` + lazy self-hosted WASM/WGSL decoders and WGSL shader passes + JASSUB/PGS overlays) as the primary browser playback engine when WebGPU is available, with seamless HTML5/MSE fallback when WebGPU is unavailable or cannot decode a stream. Probe real browser capabilities; never fabricate decoder support or mount fake/placeholder video canvases.
- All media streams, subtitles, fonts, and trickplay assets flow through same-origin `/media/`; never introduce plugin-specific proxy routes or third-party runtime CDN fetches.
- Always send `credentials: "include"` on ConnectRPC requests so cookie-backed OIDC sessions persist across reloads and tracker OAuth redirects.
- Keep `Anime`, `Show`, and `Movie` domains cleanly separated in navigation and badges.
- Remain strictly protocol-generic; never hardcode concrete provider names or plugin IDs, and never reference private repositories, unofficial scrapers, or commercial debrid providers.

## Workflow
- Run `npm run typecheck`, `npm run check:agnosticism`, `npm test`, and `npm run build` before committing, keep `package-lock.json` updated, and sign commits (`git commit -S`).
