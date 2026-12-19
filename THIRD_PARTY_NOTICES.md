# Third-Party Notices

`suyori-project/client-web` is licensed under `AGPL-3.0-or-later`.

Key upstream dependencies:
- `react`, `react-dom` (`MIT`) — User interface runtime
- [JASSUB](https://github.com/ThaUnknown/jassub) — ASS/SSA rendering with a WebAssembly build of libass. The package declares `LGPL-2.1-or-later AND (FTL OR GPL-2.0-or-later) AND MIT AND MIT-Modern-Variant AND ISC AND NTP AND Zlib AND BSL-1.0`. Its bundled [Liberation Sans](https://github.com/liberation-fonts/liberation-fonts) fallback uses the SIL Open Font License.
- `abslink` (`Apache-2.0`), `rvfc-polyfill` (`GPL-3.0`), `lfa-ponyfill` and `throughput` (`MIT`) — JASSUB worker and video integration
- `vite`, `@vitejs/plugin-react` (`MIT`) — Frontend build tooling and development server
- `typescript` (`Apache-2.0`) — Static type checking
- `vitest` (`MIT`) — Unit test runner
- `nginxinc/nginx-unprivileged` (`BSD-2-Clause` / `Apache-2.0` container base) — Static asset serving runtime image

The production build emits bundled package notices at `/licenses.md`. See [package-lock.json](package-lock.json) for exact package versions and source archives.
