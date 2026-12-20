# Suyori Web Client

Browser client for [Suyori](https://github.com/suyori-project), licensed under `AGPL-3.0-or-later`.

`client-web` connects exclusively to the Suyori Public API (`suyori.api.v1.*`) over ConnectRPC JSON to browse server-evaluated shelves across anime, shows, and movies, manage your watch library and profile preferences, play streams over HTML5 `<video>`, and join Watch Together rooms.

## Features

- **Authentication**: Cookie-backed (`HttpOnly`, `SameSite=Lax`) OIDC Authorization Code with PKCE (`S256`) and RFC 8628 Device Code sign-in via `AuthService` (`GetCurrentUser`, `RefreshSession`, `Logout`).
- **Discovery** shows your server’s shelves and recommendations. Browse Anime, Shows, or Movies to search within a single domain. Choose **Add to library** to save a title for later. Open a title to follow available prequels, sequels, and other related entries.
- **Library Management**: Six native watch statuses (`Watching`, `Rewatching`, `Paused`, `Completed`, `Plan to Watch`, `Dropped`), episode progress, 0–100 scoring, explicit field clearing via `FieldMask`, library entry deletion, manual tracker sync (`TriggerLibrarySync`), and open sync conflict resolution (`ListSyncConflicts`, `ResolveSyncConflict`).
- **Playback** lets you switch between available versions without losing your place, jump to chapters and preview frames on the timeline when the server supplies thumbnails. You can skip an intro or outro when timings are available. Auto-skip applies once per segment so you can rewind to watch it.
- **Quick filters** narrow the version list to direct play, SDR, stereo or AAC audio, dual audio, or sources without remuxing. If the current stream is outside the selected group, the player requests the highest-ranked match at the same position. Select the filter again to see all versions.
- **Matroska** files with AV1 or VP9 video and Opus audio can play directly in compatible browsers. The player reads byte ranges, extracts chapters, subtitles and fonts, and sends the original audio and video packets to the browser through Media Source Extensions. If that fails, it requests a compatible stream from the server, which can include a lossless remux when a worker is available.
- **Progress** waits in browser storage during a connection outage and syncs when the same viewer and profile reconnect. The queue contains playback identifiers, position, duration, pause state and event timing. Clearing site data removes unsent progress.
- **Subtitles** use JASSUB for styled ASS/SSA tracks and native WebVTT for VTT and converted SRT. Without WebAssembly or offscreen canvas support, styled tracks fall back to plain captions. The renderer uses the bundled font and session attachments with online font lookup disabled.
- **Watch Together** lets a host share a room ID with viewers who have opened the same title and episode. The host's player publishes play, pause, speed and seek changes. Guests follow the room clock and can use Sync Playback to catch up.
- **Profile Settings** lets you choose a starting page, audio and subtitle languages, skip preferences, and linked library trackers. Accounts with multiple profiles can switch between them in the header. Use **Manage Profiles** to rename a profile, add one when your account allows it, or change which opens by default. To delete your default profile, first make a different one the default.

## Playback sharing

Sharing starts off for each profile. If your server offers a destination, select the profile in the header, open **Profile Settings**, choose a destination under **Playback sharing**, and select **Share playback**. People who can see your activity on that service may see the title, episode, progress and whether playback is paused.

Select **Off** and then **Turn off sharing** to revoke that profile’s choice, even if the destination is offline. Saving audio or subtitle preferences is a separate action. [Integration tracking](https://github.com/suyori-project/client-web/issues/15).

## Linking a tracker

Choose a profile in the header, then open **Profile Settings**. Select an available tracker and choose **Link Tracker via OAuth**. Approve access and return in the same browser tab. The initial sync applies to that profile and tracker. Repeat for additional services. **Unlink** removes a single connection. Your server manages any links marked **Server managed**.

Use **Sync Now** to sync the profile’s linked trackers. Review each conflict’s local and remote values, then choose **Keep Local**, **Keep Remote**, or **Keep Merged**. The last option asks the server to merge without rolling back progress.

## Development

```bash
npm ci
npm run typecheck
npm test
npm run build
```

The test suite includes a local HTTP fixture for signed media. To repeat those checks against the production container before and after restart, run `bash tests/media-proxy-image.sh` with Docker or `bash tests/media-proxy-image.sh podman` with Podman.

Run the local development server against a running `suyori-core` public listener (`http://127.0.0.1:8080` by default):

```bash
SUYORI_API_TARGET=http://127.0.0.1:8080 npm run dev
```

The container exposes `/healthz` and proxies the following paths.

| Path | Upstream | Default |
| --- | --- | --- |
| `/suyori.api.v1.` and `/ws/watch-together/` | `SUYORI_CORE_UPSTREAM` | `core:8080` |
| `/plugins/storage_local/files/` and `/plugins/source_nntp/streams/` | `SUYORI_PLUGIN_RUNNER_UPSTREAM` | `plugin-runner:50051` |
| `/sessions/` | `SUYORI_WORKER_UPSTREAM` | `worker-ffmpeg:8081` |

For tracker OAuth, register the exact callback `https://<web-host>/auth/tracker/callback` with each provider and allow the web origin in Core. Route the callback to this client. Keep its query parameters out of proxy logs. The sign-in callback remains at the root path.

For local development, set `SUYORI_PLUGIN_RUNNER_TARGET` to the runner origin (default `http://127.0.0.1:50051`). Both proxies pass signed media requests to the runner without browser credentials. Configure the NNTP mount to issue URLs under `/plugins/source_nntp/streams/` on the web origin. Route each request to the runner that issued its URL. The runner validates the signature and expiration.

Watch Together requires a session cookie and the web origin in the server's `cors_allowed_origins`. Forward WebSocket upgrades at any outer proxy. Media routes accept GET and HEAD for seeking and resolve the optional worker only on demand. Keep signed media paths out of access logs.

## Documentation & Contracts

- User and operator guides: [`suyori-project/docs`](https://github.com/suyori-project/docs)
- Public API wire contracts (`suyori.api.v1.*`): [`suyori-project/contracts`](https://github.com/suyori-project/contracts)
- Contribution guidelines: [`CONTRIBUTING.md`](https://github.com/suyori-project/.github/blob/main/CONTRIBUTING.md)
