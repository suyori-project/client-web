# Repository Instructions (`client-web`)

## Scope
Browser client for Suyori (`AGPL-3.0-or-later`) built with React 19, TypeScript, Vite, and Vitest. Consumes only the Public Client API (`suyori.api.v1.*`) over ConnectRPC JSON.

## Architectural Rules
- Never call `suyori.ops.v1.OpsService` or render operational, plugin, or server configuration controls in `client-web`. Profile settings are strictly limited to personal playback preferences, self-service tracker OAuth linking, and personal library sync/conflict resolution.
- Probe real browser container and codec support via `HTMLVideoElement.canPlayType` and render a real, visible HTML5 `<video>` element with WebVTT subtitle tracks (converting SRT and ASS/SSA cues to WebVTT); never mount fake or placeholder video canvases.
- Always send `credentials: "include"` on ConnectRPC requests so cookie-backed OIDC sessions persist across reloads and tracker OAuth redirects.
- Keep `Anime`, `Show`, and `Movie` domains cleanly separated in navigation and badges.
- Remain strictly protocol-generic; never reference private repositories, unofficial scrapers, or commercial debrid providers.

## Workflow
- Run `npm run typecheck`, `npm test`, and `npm run build` before committing, keep `package-lock.json` updated, and sign commits (`git commit -S`).
