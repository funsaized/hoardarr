#!/usr/bin/env bash
set -euo pipefail
umask 077
mkdir -p "$HOME/.swamp/deno" "$DENO_DIR"
if [[ ! -x "$HOME/.swamp/deno/deno" ]]; then
  cp /usr/local/bin/deno "$HOME/.swamp/deno/deno"
fi
if [[ -d /opt/hoardarr-cache/npm ]]; then
  # A bind-mounted home hides the image's build cache. Seed missing immutable
  # dependency files, including Swamp's compiler, before the first install.
  cp -Rn /opt/hoardarr-cache/. "$DENO_DIR/"
fi
if [[ "${1:-}" == serve ]]; then
  shift
  if (( $# > 1 )) || [[ -n "${1:-}" && $1 != --no-pull ]]; then
    echo "Use serve [--no-pull]" >&2
    exit 2
  fi
  /opt/hoardarr/bin/hoardarr apply --dir /instance --config /config/hoardarr.yaml "$@"
  # Keep one command host in the same protected network namespace. A
  # terminal detach must leave both the reader and scheduled work running.
  terminal_pid=
  swamp_pid=
  function stop_services() {
    trap - TERM INT EXIT
    if [[ -n "$terminal_pid" ]]; then
      kill -TERM "$terminal_pid" 2>/dev/null || true
      wait "$terminal_pid" || true
    fi
    if [[ -n "$swamp_pid" ]]; then
      kill -TERM "$swamp_pid" 2>/dev/null || true
      wait "$swamp_pid" || true
    fi
  }
  trap stop_services EXIT
  trap 'exit 0' TERM INT
  swamp serve --repo-dir /instance --host 127.0.0.1 --port 9090 &
  swamp_pid=$!
  /opt/hoardarr/bin/hoardarr-terminal --dir /instance --serve --enable &
  terminal_pid=$!
  wait -n "$swamp_pid" "$terminal_pid" || exit "$?"
  exit 1
fi
exec /opt/hoardarr/bin/hoardarr "$@"
