#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
engine="${1:-docker}"
image="$("$engine" build --quiet .)"
web="$("$engine" run --detach --rm \
  --env SUYORI_CORE_UPSTREAM=127.0.0.1:4032 \
  --env SUYORI_PLUGIN_RUNNER_UPSTREAM=127.0.0.1:4031 "$image")"
cleanup() {
  "$engine" stop --time 2 "$web" >/dev/null
}
trap cleanup EXIT

exercise() {
  local ready=false
  for _ in {1..30}; do
    if "$engine" exec "$web" wget -qO- http://127.0.0.1:8080/healthz | grep -Fxq ok; then
      ready=true
      break
    fi
    sleep 0.25
  done
  if [[ "$ready" != true ]]; then
    echo "Web proxy failed to start" >&2
    return 1
  fi

  # Forbid disk spooling in either direction for the unprivileged Nginx user.
  "$engine" exec "$web" sh -ec '
    chmod 0500 /tmp/client_temp /tmp/proxy_temp
    test ! -w /tmp/client_temp && test ! -w /tmp/proxy_temp
  '

  # No published host ports. The transfer and playback fixtures take turns
  # listening on the same Core loopback port.
  "$engine" run --rm --network="container:$web" \
    --env SUYORI_TEST_MEDIA_IMAGE=1 \
    --volume "$PWD/tests/media-proxy.test.mjs:/test/media-proxy.test.mjs:ro" \
    --volume "$PWD/tests/playback-proxy.test.mjs:/test/playback-proxy.test.mjs:ro" \
    --volume "$PWD/tests/transfer-proxy.test.mjs:/test/transfer-proxy.test.mjs:ro" \
    docker.io/library/node:24-alpine node --test --test-concurrency=1 \
      /test/media-proxy.test.mjs /test/playback-proxy.test.mjs /test/transfer-proxy.test.mjs
  "$engine" logs "$web" 2>&1 | awk '
    /[?]exp=|sig=|source_nntp|storage_local|\/plugins\// { leaked=1 }
    /transfer-log-check|suyori[.]api[.]v1[.]DataPortabilityService\/(Import|Export)UserData[? ]/ { leaked=1 }
    /playback-(log|auth|cookie)-check|suyori[.]api[.]v1[.]PlaybackService\/(ResolvePlayback|ReportPlaybackFailure)[? ]/ { leaked=1 }
    END { if (leaked) { print "Sensitive proxy route appeared in logs"; exit 1 } }
  '
}

exercise
"$engine" restart --time 2 "$web" >/dev/null
exercise
