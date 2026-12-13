#!/bin/bash
# Only in our sealed, disposable DevVM. Keep the generated service permission
# set, command, working directory, socket activation and unprivileged wrapper.
# Isolate unit identity, service home and test login in the mount namespace.
set -euo pipefail
source tests/owner_perf/guest.sh "${1:?}" check
port=${2:?}
[[ $port =~ ^[0-9]{4,5}$ && -d $repo && -O $root ]]
test ! -e /etc/hoardarr/installation.json
test -z "$(swapon --show)"
test ! -e /etc/systemd/system/hoardarr-board.service
test ! -e /run/hoardarr/board-command.sock
systemd=/run/systemd/system
here=$PWD
cp tests/owner_perf/{units.ts,provider.py} "$root/tests/owner_perf/"
cd "$root"
deno run --cached-only --no-config --allow-sys=uid,gid --allow-read --allow-write="$root" \
  tests/owner_perf/units.ts "$here" "$port"
mkdir -p "$project"/{runtime-home,state/maintenance/ownership,state/torlink/data} "$repo/assets/native" cache/xdg
test -e "$project/hoardarr.yaml" || cp "$repo/hoardarr.yaml" "$project/hoardarr.yaml"
cp units/workflow-reference.json "$repo/assets/native/"
sudo -n install -d -m 755 /run/astra-perf
sudo -n install -d -m 700 -o "$(id -u)" -g "$(id -g)" /run/astra-perf-provider /run/astra-perf/home /run/astra-perf/home/.config /run/astra-perf/home/.config/swamp
sudo -n install -d -m 755 /var/cache/hoardarr /run/hoardarr
sudo -n install -d -m 755 "/run/astra-perf/etc-$n"
sudo -n install -m 644 identity.json "/run/astra-perf/etc-$n/instance.json"
sudo -n install -m 644 /etc/hoardarr/{resolv.conf,runtime-manifest.json} "/run/astra-perf/etc-$n/"
python3 - <<'PY'
from pathlib import Path
import json
import os
import re
import subprocess

root = Path.cwd()
identity = json.loads(Path("identity.json").read_text())
project = Path(identity["projectRoot"])
assert identity["purpose"] == "qualification" and identity["uid"] == os.getuid()
assert re.fullmatch(r"/[A-Za-z0-9_./-]+/dist/p[a-z0-9]+/library-(500|5000)", str(project))
maintenance = project / "state/maintenance"
for file, value in [(maintenance / ".hoardarr-storage.json", {"installationId": identity["installationId"]}),
                    (maintenance / "ownership/admission.json", {"inhibited": False, "reason": ""})]:
    if file.exists():
        assert json.loads(file.read_text()) == value
    else:
        file.write_text(json.dumps(value))
for suffix in ["board.service", "board-library.socket", "board-library@.service"]:
    original = (root / "units" / ("hoardarr-" + suffix)).read_text()
    kind = "[Socket]" if suffix.endswith(".socket") else "[Service]"
    body = original[original.index(kind):]
    if kind == "[Service]":
        body += f"""BindReadOnlyPaths=/run/astra-perf/etc-{project.name.split('-')[1]}:/etc/hoardarr
BindPaths={root}/cache:/var/cache/hoardarr
BindPaths=/run/astra-perf/home:{project}/runtime-home
BindReadOnlyPaths=/run/astra-auth:{project}/runtime-home/.config/swamp
Environment=HOARDARR_OWNER_TRACE=1
IOAccounting=true
CPUAccounting=true
MemoryAccounting=true
IPAddressDeny=any
IPAddressAllow=localhost
LimitCORE=0
"""
    name = "astra-perf-" + suffix
    file = root / name
    file.write_text("[Unit]\nDescription=Offline performance test\n" + body)
    subprocess.run(["sudo", "-n", "install", "-m", "644", file, "/run/systemd/system/" + name], check=True)
PY
sudo -n systemctl daemon-reload
if ! systemctl is-active --quiet astra-perf-provider.service; then
  sudo -n systemd-run --quiet --collect --unit=astra-perf-provider --uid="$(id -u)" --gid="$(id -g)" \
    -p IPAddressDeny=any -p IPAddressAllow=localhost -p NoNewPrivileges=yes -p ProtectSystem=strict \
    -p ProtectHome=yes -p PrivateTmp=yes -p LimitCORE=0 /usr/bin/python3 "$root/tests/owner_perf/provider.py"
fi
sudo -n systemctl restart astra-perf-board-library.socket
sudo -n systemctl restart astra-perf-board.service
