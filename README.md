# Suyori Web Client

Browser client for [Suyori](https://github.com/suyori-project), licensed under `AGPL-3.0-or-later`.

`client-web` connects exclusively to the Suyori Public API (`suyori.api.v1.*`) over ConnectRPC JSON to browse server-evaluated shelves across anime, shows, and movies, manage your watch library and profile preferences, play streams over HTML5 `<video>`, and join Watch Together rooms.

## Features

- **Authentication**: Cookie-backed (`HttpOnly`, `SameSite=Lax`) OIDC Authorization Code with PKCE (`S256`) and RFC 8628 Device Code sign-in via `AuthService` (`GetCurrentUser`, `RefreshSession`, `Logout`).
- **Shelves & Discovery**: Server-evaluated layouts (`home`, `anime_home`, `shows_home`, `movies_home`, `discover`) with stale-shelf indicators and canonical search.
- **Library Management**: Six native watch statuses (`Watching`, `Rewatching`, `Paused`, `Completed`, `Plan to Watch`, `Dropped`), episode progress, 0–100 scoring, explicit field clearing via `FieldMask`, library entry deletion, manual tracker sync (`TriggerLibrarySync`), and open sync conflict resolution (`ListSyncConflicts`, `ResolveSyncConflict`).
- **Playback**: Native HTML5 `<video>` playback with runtime container/codec probing (`HTMLVideoElement.canPlayType`), episode selection, WebVTT subtitle rendering (including client-side SRT and ASS/SSA cue conversion fetched via `PlaybackService.FetchSubtitle`), periodic playback progress reporting and session teardown (`ReportPlaybackProgress`, `StopPlaybackSession`), intro/outro skip controls, transparent `FallbackTrace` inspection, and Watch Together room sync.
- **Profile Settings**: Personal playback language/skip preferences, self-service tracker OAuth linking, and personal library sync/conflict resolution only. Server administration is intentionally absent; see [`suyori-project/ops-ui`](https://github.com/suyori-project/ops-ui) for read-only operator diagnostics.

## Development

```bash
npm ci
npm run typecheck
npm test
npm run build
```

Run the local development server against a running `suyori-core` public listener (`http://127.0.0.1:8080` by default):

```bash
SUYORI_API_TARGET=http://127.0.0.1:8080 npm run dev
```

In container deployments, `nginx.conf.template` proxies `/suyori.api.v1.` to `SUYORI_CORE_UPSTREAM` (default `core:8080`), proxies `/plugins/` to `SUYORI_PLUGIN_RUNNER_UPSTREAM` (default `plugin-runner:50051`) with buffering disabled for HTTP byte-range seeking, and exposes `/healthz`.

## Documentation & Contracts

- User and operator guides: [`suyori-project/docs`](https://github.com/suyori-project/docs)
- Public API wire contracts (`suyori.api.v1.*`): [`suyori-project/contracts`](https://github.com/suyori-project/contracts)
- Contribution guidelines: [`CONTRIBUTING.md`](https://github.com/suyori-project/.github/blob/main/CONTRIBUTING.md)
