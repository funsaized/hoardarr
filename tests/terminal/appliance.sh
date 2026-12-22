#!/bin/bash
# Only for a fresh, unenrolled task guest. The image supplies the entire application.
set -euo pipefail
umask 077
test ! -e /etc/hoardarr/instance.json
test ! -w /opt/hoardarr
test "$(findmnt -n -o FSTYPE -T "$PWD")" = 9p
test "$(nproc)" = 4
test "$(wc -l < /proc/swaps)" = 1
test -f tests/qualification-only
test -d login
test "$UID" -gt 0
python3 - <<'PY'
import hashlib,json,os,platform,subprocess
from pathlib import Path
root = Path("/opt/hoardarr")
pins = json.loads((root/"deploy/devvm/pins.json").read_text())
memory = int(Path("/proc/meminfo").read_text().split()[1])
assert 3500 * 1024 < memory <= 4096 * 1024
programs = {}
for file, expected in [("/usr/local/bin/swamp",pins["swamp"]["derivative"]),
                       ("/usr/local/bin/swamp-reader",pins["swamp"]["reader"]),
                       ("swamp-official",pins["swamp"])]:
    with open(file,"rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    assert expected["sha256"] == actual
    programs[expected["version"]] = actual
for command in ("node","deno"):
    version = subprocess.check_output([command,"--version"],text=True).splitlines()[0]
    assert pins[command]["version"] in version
    programs[command] = version
print(json.dumps(dict(storage="9p",cpus=os.cpu_count(),memory_KiB=memory,swap=False,
                      kernel=platform.release(),programs=programs,load=os.getloadavg())))
PY
if [[ $1 = verify ]]; then
  exit 0
fi
[[ $1 = measure && $2 =~ ^(500|5000)$ && $3 =~ ^(session|companion)$ ]]
[[ $4 =~ ^[1-9][0-9]*$ && $5 =~ ^[1-9][0-9]*$ && $6 =~ ^[0-9]+$ ]]
[[ $7 =~ ^[01]$ && $8 =~ ^(service|pressure|release|clients|continuity|scheduling|cpu|loss|read-only|intake|installed|daemon|package|compatible)$ ]]
[[ $# = 8 || ( $# = 9 && "$9" = import ) ]]
# Workload processes have a private, disconnected network namespace. The
# management connection stays outside it. Pass no SSH environment or login bytes.
inside=()
if [[ $8 = daemon ]]; then
    # Only in a new anonymous network namespace inside the test VM.
    inside=(/bin/bash -ec '[[ $(ip -o link show | cut -d: -f2) == " lo" ]]
        ip link set lo up
        exec "$@"' --)
fi
sudo -n unshare --net -- "${inside[@]}" setpriv --reuid="$UID" --regid="$(id -g)" --init-groups \
    env -i PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 HOME=/nonexistent \
    LD_LIBRARY_PATH="$PWD" XDG_RUNTIME_DIR="/run/user/$UID" \
    SWAMP_CONFIG_DIR="$PWD/login" SWAMP_NO_UPDATE_CHECK=1 SWAMP_NO_INBOX_NOTICE=1 \
    SWAMP_NO_TELEMETRY=1 DENO_NO_UPDATE_CHECK=1 PYTHONDONTWRITEBYTECODE=1 \
    python3 -u tests/terminal/in_guest.py "${@:2}"
