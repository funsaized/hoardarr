#!/usr/bin/env bash
# Run as an ordinary user in an unenrolled, disposable DevVM with the test files mounted here.
set -euo pipefail
umask 077
test -d /opt/hoardarr
test ! -w /opt/hoardarr
test ! -e /etc/hoardarr/installation.json
test ! -e /etc/hoardarr/instance.json
test -s playwright.tar
test -f tests/owner_browser.cjs
test -f tests/owner_switch.ts
test -f tests/owner_recovery.cjs
test -f tests/native_config.ts
project=$PWD
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
export CHROMIUM=/usr/local/bin/hoardarr-chromium
export NODE_PATH="$sandbox/node_modules" DENO_DIR="$sandbox/cache"
mkdir -m 700 "$NODE_PATH"
tar xf playwright.tar -C "$NODE_PATH"
cp -r /opt/hoardarr-cache "$DENO_DIR"
cp -r tests "$sandbox/"
cd "$sandbox"
for part in deploy src extensions; do ln -s "/opt/hoardarr/$part" "$part"; done
python3 - <<'PY'
import hashlib, json, os
from pathlib import Path
files = [r for r in json.loads(Path("/etc/hoardarr/runtime-manifest.json").read_text())["entries"]
         if r["path"].startswith("hoardarr/")]
assert len(files) > 100
for r in files:
    path = Path("/opt") / r["path"]
    assert path.is_file() and not os.access(path, os.W_OK), path
    assert hashlib.sha256(path.read_bytes()).hexdigest() == r["sha256"], path
print("Verified",len(files),"read-only installed application files")
PY
deno --version
swamp --version
node --version
"$CHROMIUM" --version
deno run --cached-only --no-config --allow-read --allow-env=TORLINK_STATE_DIR --allow-run=/usr/local/bin/swamp - <<'JS'
import { boardHandler } from "file:///opt/hoardarr/deploy/board/service.ts";
if (typeof boardHandler !== "function") throw Error("Missing board service");
JS
# Generate from the installed code into the temporary directory. Never install these units.
deno run --cached-only --no-config --allow-read --allow-sys=uid,gid --allow-write="$sandbox/units" - <<'JS'
import { nativeConfig } from "./tests/native_config.ts";
import { guestAssets } from "file:///opt/hoardarr/src/native.ts";
const c = nativeConfig(Deno.cwd());
const user = (await Deno.readTextFile("/etc/passwd")).split("\n").map((s)=>s.split(":"))
  .find((row)=>Number(row[2]) === Deno.uid());
Object.assign(c.guest, {user:user[0], uid:Deno.uid(), gid:Deno.gid()});
await guestAssets(c, c.guest.repoRoot, Deno.cwd()+"/units");
JS
units=(units/*.service units/*.socket units/*.timer)
systemd-analyze verify "${units[@]}"
printf 'Verified %d generated units\n' "${#units[@]}"
if [[ ${TEST_PRIVATE_SOCKET:-0} == 1 ]]; then
  # The unprivileged probe can reach only its own HTTP and chat sockets. Do not
  # enroll the image, install a unit or open the guest's management sockets.
  mkdir -m 700 private-run
  sudo -n systemd-run --quiet --wait --pipe --collect --expand-environment=no \
    --uid="$(id -u)" --gid="$(id -g)" --working-directory="$sandbox" \
    -p NoNewPrivileges=yes -p PrivateNetwork=yes -p UMask=0077 \
    -p TemporaryFileSystem=/run -p "BindPaths=$sandbox/private-run:/run/hoardarr-board" \
    -p ProtectSystem=strict -p ProtectHome=yes -p "ReadWritePaths=$sandbox" \
    -p RuntimeMaxSec=60 /usr/bin/python3 "$sandbox/tests/owner_socket.py"
fi
node tests/owner_browser.cjs "$project/screens" 390 1440 320 820
node tests/owner_recovery.cjs "$project/recovery" initial
