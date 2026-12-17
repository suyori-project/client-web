# Suyori Web Client

Browser client for [Suyori](https://github.com/suyori-project), licensed under `AGPL-3.0-or-later`.

`client-web` connects exclusively to the Suyori Public API (`suyori.api.v1.*`) over ConnectRPC JSON to browse server-evaluated shelves across anime, shows, and movies, manage your watch library and profile preferences, stream media with automatic capability negotiation, and join Watch Together rooms.

## Features

- **Authentication**: OIDC Authorization Code with PKCE (S256) and RFC 8628 Device Code sign-in via `AuthService`.
- **Shelves & Discovery**: Server-evaluated layouts (`home`, `anime_home`, `shows_home`, `movies_home`, `discover`) with stale-shelf indicators and canonical search.
- **Library Management**: Six native watch statuses (`Watching`, `Rewatching`, `Paused`, `Completed`, `Plan to Watch`, `Dropped`), episode progress, 0–100 scoring, and sync conflict resolution.
- **Playback**: Runtime WebGPU / WebCodecs / `<video>` capability probing with safe fallback to `<video>` + JASSUB subtitle canvas, intro/outro skip controls, transparent `FallbackTrace` inspection, and Watch Together room sync.
- **Profile Settings**: Personal playback language/skip preferences and self-service tracker OAuth linking only. Server administration is intentionally absent; see [`suyori-project/ops-ui`](https://github.com/suyori-project/ops-ui) for read-only operator diagnostics.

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

## Documentation & Contracts

- User and operator guides: [`suyori-project/docs`](https://github.com/suyori-project/docs)
- Public API wire contracts (`suyori.api.v1.*`): [`suyori-project/contracts`](https://github.com/suyori-project/contracts)
- Contribution guidelines: [`CONTRIBUTING.md`](https://github.com/suyori-project/.github/blob/main/CONTRIBUTING.md)
