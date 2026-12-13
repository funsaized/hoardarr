#!/bin/bash
# Run in an isolated, offline qualification image, with the test login in tmpfs.
set -euo pipefail
umask 077
test ! -e /etc/hoardarr/instance.json
test ! -w /opt/hoardarr
test -s /run/astra-auth/auth_verified.json
test "$(findmnt -n -o FSTYPE -T /run/astra-auth)" = tmpfs
test "$(findmnt -n -o FSTYPE -T "$PWD")" = 9p
test -e tests/owner_image.sh
n=${1:?}
[[ $n = 500 || $n = 5000 ]]
project="$PWD/library-$n"
root="/var/lib/astra-perf-$n"
repo="$root/control"
export SWAMP_CONFIG_DIR=/run/astra-auth HOARDARR_DENO=/usr/local/bin/deno HOARDARR_SWAMP=/usr/local/bin/swamp
export SWAMP_NO_INBOX_NOTICE=1 SWAMP_NO_TELEMETRY=1 SWAMP_NO_UPDATE_CHECK=1 DENO_NO_UPDATE_CHECK=1
export SWAMP_HOME="$root/cache/swamp" DENO_DIR="$root/cache/swamp/deno-cache" HOME="$root/home"
export SWAMP_CONTROL_PLANE_DIR="$project/instance/control-plane" SWAMP_DATASTORE_DURABLE=1
if [[ ${2:-} = seed ]]; then
  test ! -e "$root"
  mkdir -m 700 "$project"
  sudo -n install -d -m 700 -o "$(id -u)" -g "$(id -g)" "$root"
  mkdir -p "$project/instance" "$SWAMP_HOME" "$HOME" "$root/tests"
  cp -r /opt/hoardarr-cache "$DENO_DIR"
  chmod -R u+rwX "$DENO_DIR"
  for part in deploy src extensions; do ln -s "/opt/hoardarr/$part" "$root/$part"; done
  cp -r tests/owner_perf "$root/tests/"
  cp tests/native_config.ts "$root/tests/"
  swamp repo init "$repo" --no-vault --tool none --json >/dev/null
  (cd "$repo"
    swamp datastore setup filesystem --path "$project/instance/datastore" --json >/dev/null
    swamp datastore config migrate --json >/dev/null
  )
  /opt/hoardarr/bin/hoardarr init --profile demo --no-pull --dir "$repo" --json >/dev/null
  deno run --cached-only --no-config -A "$root/tests/owner_perf/seed.ts" "$repo" "$n" "$(cat epoch)" "$PWD/pixel.jpg"
elif [[ ${2:-} = session ]]; then
  deno run --cached-only --no-config -A "$root/tests/owner_perf/session.ts" "$repo" "${3:-1}"
elif [[ ${2:-} = source ]]; then
  deno run --cached-only --no-config -A "$root/tests/owner_perf/source.ts" /opt/hoardarr "$repo" "${3:-1}"
fi
