#!/bin/bash
# Entry points in the unpacked Linux demo. The release directory can stay read-only.
set -euo pipefail
umask 077
program=$(readlink -f -- "$0")
root=${program%/*}
entry=${program##*/}
export PATH="$root/bin:$PATH"
export HOARDARR_DENO="$root/bin/deno" HOARDARR_SWAMP="$root/bin/swamp"
export DENO_NO_UPDATE_CHECK=1 SWAMP_NO_UPDATE_CHECK=1 SWAMP_NO_INBOX_NOTICE=1
if [[ $entry == tour ]]; then
    exec "$root/app/terminal/hoardarr" "$@"
fi
[[ $entry == hoardarr || $entry == hoardarr-terminal ]] || exit 2
# Never inherit a control checkout, remote server or datastore from another project.
unset SWAMP_REPO_DIR SWAMP_SERVE_URL SWAMP_DATASTORE SWAMP_CONTROL_PLANE_DIR HOARDARR_TERMINAL_DIR
# Use the same private Swamp sign-in as the rest of this account. Only
# executable and dependency caches belong to this release.
cache="${XDG_CACHE_HOME:-$HOME/.cache}/hoardarr"
id=$(<"$root/runtime.sha256")
[[ $cache == /* && $id =~ ^[0-9a-f]{64}$ ]] || exit 2
export SWAMP_HOME="$cache/$id"
export DENO_DIR="$SWAMP_HOME/deno-cache"
if [[ ! -d $DENO_DIR ]]; then
    mkdir -p -- "$SWAMP_HOME"
    (
        flock -x 9
        if [[ ! -d $DENO_DIR ]]; then
            tmp=$(mktemp -d "$SWAMP_HOME/seed-XXXXXXXX")
            cp -R -- "$root/cache/." "$tmp/"
            mv -T -- "$tmp" "$DENO_DIR"
        fi
    ) 9>"$SWAMP_HOME/seed.lock"
fi
exec "$root/app/bin/$entry" "$@"
