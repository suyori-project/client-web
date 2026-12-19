# Suyori Web Client

Browser client for [Suyori](https://github.com/suyori-project), licensed under `AGPL-3.0-or-later`.

`client-web` connects exclusively to the Suyori Public API (`suyori.api.v1.*`) over ConnectRPC JSON to browse server-evaluated shelves across anime, shows, and movies, manage your watch library and profile preferences, play streams over HTML5 `<video>`, and join Watch Together rooms.

## Features

- **Authentication**: Cookie-backed (`HttpOnly`, `SameSite=Lax`) OIDC Authorization Code with PKCE (`S256`) and RFC 8628 Device Code sign-in via `AuthService` (`GetCurrentUser`, `RefreshSession`, `Logout`).
- **Shelves & Discovery**: Server-evaluated layouts (`home`, `anime_home`, `shows_home`, `movies_home`, `discover`) with stale-shelf indicators and canonical search.
- **Library Management**: Six native watch statuses (`Watching`, `Rewatching`, `Paused`, `Completed`, `Plan to Watch`, `Dropped`), episode progress, 0–100 scoring, explicit field clearing via `FieldMask`, library entry deletion, manual tracker sync (`TriggerLibrarySync`), and open sync conflict resolution (`ListSyncConflicts`, `ResolveSyncConflict`).
- **Playback** uses a visible HTML5 video player. It probes browser codec support, reports progress and releases sessions on exit. Select an episode, inspect the delivery decision, or skip an intro or outro when the server supplies timings. Auto-skip applies once per segment so you can rewind to watch it.
- **Subtitles** use JASSUB for styled ASS/SSA tracks and native WebVTT for VTT and converted SRT. Without WebAssembly or offscreen canvas support, styled tracks fall back to plain captions. The renderer uses the bundled font and session attachments with online font lookup disabled.
- **Watch Together** lets a host share a room ID with viewers who have opened the same title and episode. The host's player publishes play, pause, speed and seek changes. Guests follow the room clock and can use Sync Playback to catch up.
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

The container exposes `/healthz` and proxies the following paths.

| Path | Upstream | Default |
| --- | --- | --- |
| `/suyori.api.v1.` and `/ws/watch-together/` | `SUYORI_CORE_UPSTREAM` | `core:8080` |
| `/plugins/storage_local/files/` | `SUYORI_PLUGIN_RUNNER_UPSTREAM` | `plugin-runner:50051` |
| `/sessions/` | `SUYORI_WORKER_UPSTREAM` | `worker-ffmpeg:8081` |

Watch Together requires a session cookie and the web origin in the server's `cors_allowed_origins`. Forward WebSocket upgrades at any outer proxy. Media routes accept GET and HEAD for seeking and resolve the optional worker only on demand. Keep signed media paths out of access logs.

## Documentation & Contracts

- User and operator guides: [`suyori-project/docs`](https://github.com/suyori-project/docs)
- Public API wire contracts (`suyori.api.v1.*`): [`suyori-project/contracts`](https://github.com/suyori-project/contracts)
- Contribution guidelines: [`CONTRIBUTING.md`](https://github.com/suyori-project/.github/blob/main/CONTRIBUTING.md)
