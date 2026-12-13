#!/bin/bash
# Supplemental real demo in a second, empty repository in an offline appliance.
# The measured board fixtures and their counters must remain untouched.
set -euo pipefail
umask 077
test -z "$(swapon --show)"
test "$(findmnt -n -o FSTYPE -T /run/astra-auth)" = tmpfs
test -s /run/astra-auth/auth_verified.json
test -z "$(ip -4 route show default)"
test -z "$(ip -6 -o address show scope global)"
test ! -e /etc/hoardarr/instance.json
test ! -w /opt/hoardarr
test -s playwright.tar && test -f tests/owner_image.sh
work=$(mktemp -d /var/tmp/astra-command.XXXXXXXX)
export HOME="$work/home" TMPDIR="$work/tmp" SWAMP_HOME="$work/swamp"
export SWAMP_CONFIG_DIR=/run/astra-auth DENO_DIR="$SWAMP_HOME/deno-cache"
export CHROMIUM=/usr/local/bin/hoardarr-chromium NODE_PATH="$work/node_modules"
export HOARDARR_SWAMP=/usr/local/bin/swamp HOARDARR_DENO=/usr/local/bin/deno
export SWAMP_NO_TELEMETRY=1 SWAMP_NO_UPDATE_CHECK=1 SWAMP_NO_INBOX_NOTICE=1 DENO_NO_UPDATE_CHECK=1
unset SWAMP_CONTROL_PLANE_DIR SWAMP_REPO_DIR
mkdir -m 700 "$SWAMP_HOME" "$TMPDIR" "$HOME" "$NODE_PATH"
tar xf playwright.tar -C "$NODE_PATH"
cp -r /opt/hoardarr-cache "$DENO_DIR"
chmod -R u+rwX "$DENO_DIR"
cp -r /opt/hoardarr "$work/app"
chmod u+w "$work/app"
mkdir "$work/app/tests"
cp tests/{owner_fixture.ts,owner_server.ts,owner_switch.ts,owner_demo_browser.cjs} "$work/app/tests/"
cd "$work/app"
node tests/owner_demo_browser.cjs "$work/output" --completion >"$work/demo.log" 2>&1
cat "$work/output/completion.json"
