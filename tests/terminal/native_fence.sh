#!/bin/bash
# Guest side only. Do not enroll or operate a production guest.
set -euo pipefail
umask 077
[[ "$PWD" =~ /dist/pqa[a-f0-9]{8}$ ]]
test "$(findmnt -n -o FSTYPE -T "$PWD")" = 9p
test "$(findmnt -n -o TARGET -T "$PWD")" = "$PWD"
test "$UID" -gt 0
test -e tests/qualification-only
test -f public.pem
function assert_identity() {
  python3 - <<'PY'
from pathlib import Path
import json,os
path=Path("/etc/hoardarr/instance.json")
assert path.lstat().st_uid==0 and path.resolve()==path
identity=json.loads(path.read_text())
assert identity["purpose"]=="qualification" and identity["projectRoot"]==os.getcwd()
assert identity["uid"]==os.getuid() and identity["repoRoot"]=="/var/lib/hoardarr/control"
assert not Path("/etc/hoardarr/commissioned.json").exists()
print("Qualification",identity["installationId"],flush=True)
PY
}

function attach_config() {
  # The host exports a read-only bind in the VM process's own mount namespace.
  # Relocate the guest view outside the snapshot area. Never copy login bytes.
  mkdir -p -m 700 runtime-home/.config/swamp
  test ! -L runtime-home
  test ! -L login
  test ! -e secrets/swamp.json
  if ! mountpoint -q /run/terminal-qa-login; then
    sudo -n install -d -m 700 /run/terminal-qa-login
    sudo -n mount --bind "$PWD/login" /run/terminal-qa-login
    sudo -n mount --make-private /run/terminal-qa-login
    sudo -n mount -o remount,bind,ro /run/terminal-qa-login
    sudo -n mount -t tmpfs -o mode=0700,uid="$UID",size=1m none "$PWD/login"
  fi
  if ! mountpoint -q runtime-home/.config/swamp; then
    sudo -n mount --bind /run/terminal-qa-login "$PWD/runtime-home/.config/swamp"
    sudo -n mount -o remount,bind,ro "$PWD/runtime-home/.config/swamp"
  fi
  test "$(findmnt -n -o FSTYPE -T runtime-home/.config/swamp)" = 9p
  test "$(findmnt -n -o FSTYPE -T "$PWD/login")" = tmpfs
  [[ "$(findmnt -n -o OPTIONS -T runtime-home/.config/swamp)" =~ (^|,)ro(,|$) ]]
}

function detached() {
  if mountpoint -q runtime-home/.config/swamp; then
    sudo -n umount "$PWD/runtime-home/.config/swamp"
  fi
  test "$(findmnt -n -o FSTYPE -T "$PWD/login")" = tmpfs
  test "$(findmnt -n -o TARGET -T "$PWD/runtime-home/.config/swamp")" = "$PWD"
  python3 - <<'PY'
from pathlib import Path
assert not any(Path("runtime-home/.config/swamp").iterdir())
assert not any(Path("login").iterdir())
assert not Path("secrets/swamp.json").exists()
PY
}

function offline_operator() {
  detached
  test "$(findmnt -n -o FSTYPE -T /run/terminal-qa-login)" = 9p
  [[ "$(findmnt -n -o OPTIONS -T /run/terminal-qa-login)" =~ (^|,)ro(,|$) ]]
  sudo -n systemd-run --wait --pipe --collect --quiet --expand-environment=no \
    -p User="$USER" -p Group="$(id -g)" -p NoNewPrivileges=yes -p UMask=0077 \
    -p WorkingDirectory=/var/lib/hoardarr/control -p KillMode=control-group \
    -p BindReadOnlyPaths=/etc/hoardarr/resolv.conf:/etc/resolv.conf \
    /usr/local/libexec/hoardarr-exec /usr/bin/env SWAMP_CONFIG_DIR=/run/terminal-qa-login \
    /usr/local/bin/deno run --cached-only --allow-all /opt/hoardarr/cli/main.ts \
    "$@" --dir /var/lib/hoardarr/control
}

case "$1" in
  fresh)
    test ! -e /etc/hoardarr/instance.json
    test ! -f hoardarr.yaml
    attach_config
    sudo -n /usr/local/sbin/hoardarr-provision fresh --purpose qualification --project "$PWD" --public-key "$PWD/public.pem"
    assert_identity
    ;;
  provision)
    assert_identity
    test -f instance/checkout.json
    test ! -f state/maintenance/ownership/lease.json
    attach_config
    sudo -n /usr/local/sbin/hoardarr-provision rebuild --project "$PWD"
    assert_identity
    ;;
  compare)
    assert_identity
    sudo -n hoardarr-operator swamp run history --active --json
    sudo -n hoardarr-operator swamp data query 'modelName == "movie-catalog" && specName == "movie"' --select 'content' --json | python3 -c '
import json,sys
s=json.load(sys.stdin)
rows=s["results"]
assert not s["limited"] and len(rows)==2
assert [(r["tmdbId"], r["title"], r["year"], r["status"]) for r in sorted(rows,key=lambda r:r["year"])]==[(99123001,"Synthetic Delta",2025,"wanted"),(99123002,"Synthetic Delta",2026,"wanted")]
print("two stable identities")
'
    detached
    out=$(mktemp -d /var/tmp/qa-mapping-XXXXXXXX)
    echo "$out"
    map=()
    if test -f /opt/hoardarr/extensions/models/_lib/library_mapping.ts; then map+=(--mapping); fi
    offline_operator library export --hash-files "${map[@]}" --out "$out/export" --json
    offline_operator library import --from "$out/export" --into "$out/alternate" --json
    offline_operator library verify --from "$out/export" --against "$out/alternate" --json
    ;;
  inspect)
    assert_identity
    sudo -n /usr/local/libexec/hoardarr-maintenance-status </dev/null
    sudo -n hoardarr-operator swamp workflow validate media --json
    sudo -n hoardarr-operator swamp doctor extensions --json
    ;;
  seed)
    assert_identity
    sudo -n /usr/local/libexec/hoardarr-maintenance-status </dev/null | python3 -c '
import json,sys
s=json.load(sys.stdin)
assert not any(s[k] for k in ["swampPids","workerPids","torlinkPids"])
assert not any(unit["pids"] for unit in s["services"])
assert json.load(open("state/maintenance/ownership/admission.json"))["inhibited"]
'
    sudo -n hoardarr-operator swamp behavior get movie-catalog --json | python3 -c '
import json,sys
print("Catalog",json.load(sys.stdin)["id"])'
    sudo -n hoardarr-operator swamp data query 'modelName == "movie-catalog" && specName == "movie"' --json | python3 -c '
import json,sys
assert not json.load(sys.stdin)["results"]'
    sudo -n hoardarr-operator swamp behavior run movie-catalog ingest --json --stdin <<'JSON'
{"discoveries":[{"tmdbId":99123001,"title":"Synthetic Delta","releaseDate":"2025-01-01","year":2025,"overview":null,"discoveredAt":"2026-12-18T09:00:00.000Z"},{"tmdbId":99123002,"title":"Synthetic Delta","releaseDate":"2026-01-01","year":2026,"overview":null,"discoveredAt":"2026-12-18T09:00:00.000Z"}]}
JSON
    sudo -n hoardarr-operator swamp run history --active --json
    ;;
  legacy)
    assert_identity
    test ! -e state/maintenance/ownership/lease.json
    sudo -n /usr/local/libexec/hoardarr-maintenance-status </dev/null | python3 -c '
import json,sys
s=json.load(sys.stdin)
assert not any(s[k] for k in ["swampPids","workerPids","torlinkPids"])
assert not any(unit["pids"] for unit in s["services"])
assert json.load(open("state/maintenance/ownership/admission.json"))["inhibited"]
'
    # A synthetic previous UI journal, separate from Swamp's real run history.
    python3 - <<'PY'
from pathlib import Path
import hashlib,json,time,uuid
root=Path("state/maintenance")
assert root.resolve()==Path.cwd()/root
now=round(time.time()*1000)//60000*60000-120000
rows=[
    dict(id=str(uuid.uuid4()),commandKey=str(uuid.uuid4()),authority="board",mode="resolve",
         status="Running",action="retry",subject="m-99123001",subjectLabel="Synthetic Delta",
         revision="2026-12-18T09:00:00.000Z",started=now+9000),
    dict(id=str(uuid.uuid4()),commandKey=str(uuid.uuid4()),authority="board",mode="preview",
         status="Succeeded",started=now+3000,finished=now+5000),
]
for name,value in [
    ("board-history.json",dict(history=rows,preview=None)),
    ("board-history.json.transfers",dict(version=1,slots=[[now,now+3000,1201,3000,3000,3000]])),
]:
    path=root/name
    with path.open("x") as output:
        json.dump(value,output)
    print(name,hashlib.sha256(path.read_bytes()).hexdigest())
PY
    ;;
  interrupt)
    assert_identity
    detached
    test ! -e state/maintenance/ownership/lease.json
    test "$(findmnt -n -o FSTYPE -T /run/terminal-qa-login)" = 9p
    [[ "$(findmnt -n -o OPTIONS -T /run/terminal-qa-login)" =~ (^|,)ro(,|$) ]]
    sha256sum hoardarr.yaml
    status=0
    sudo -n systemd-run --wait --pipe --collect --quiet --expand-environment=no \
      -p User="$USER" -p Group="$(id -g)" -p NoNewPrivileges=yes -p UMask=0077 \
      -p WorkingDirectory=/var/lib/hoardarr/control -p KillMode=control-group \
      -p BindReadOnlyPaths=/etc/hoardarr/resolv.conf:/etc/resolv.conf \
      /usr/local/libexec/hoardarr-exec /usr/bin/env SWAMP_CONFIG_DIR=/run/terminal-qa-login \
      /usr/local/bin/deno run --cached-only --no-config --allow-all - <<'INJECT' || status=$?
@interrupt_apply.ts@
INJECT
    test "$status" = 88
    test -f state/maintenance/ownership/lease.json
    sha256sum hoardarr.yaml
    echo "exit $status"
    ;;
  recover)
    assert_identity
    detached
    journal=$(python3 - <<'PY'
from pathlib import Path
import hashlib,json,re,tarfile,uuid
root=Path("state/maintenance")
assert root.resolve()==Path.cwd()/root
lease=json.loads((root/"ownership/lease.json").read_text())
owner=str(uuid.UUID(lease["owner"]))
assert lease["kind"]=="configuration" and owner==lease["owner"]
assert json.loads((root/"ownership/admission.json").read_text())["inhibited"] is True
p,=[j for j in (root/"apply").glob("*/journal.json") if json.loads(j.read_text())["owner"]==owner]
assert p.resolve()==Path.cwd()/p and re.fullmatch("hoardarr-apply-[0-9a-f]{16}",p.parent.name)
record=json.loads(p.read_text())
assert record["phase"]=="applying"
assert set(record["archiveHashes"])=={"before.tar",*(f"external-{i}.tar" for i in range(3))}
for name,digest in record["archiveHashes"].items():
    file=p.parent/name
    assert file.resolve()==Path.cwd()/file
    with file.open("rb") as src:assert hashlib.file_digest(src,"sha256").hexdigest()==digest
with tarfile.open(p.parent/"external-1.tar","r:") as tar:
    assert tar.getnames()==["hoardarr.yaml"]
    saved=tar.extractfile("hoardarr.yaml").read()
assert Path("hoardarr.yaml").read_bytes()==saved+f"\n# Isolated interruption {owner}\n".encode()
print(p.parent.resolve())
PY
)
    echo "$journal"
    offline_operator recover-apply --journal "$journal" --json
    test ! -e state/maintenance/ownership/lease.json
    python3 - "$journal" <<'PY'
import json,sys,tarfile
from pathlib import Path
root=Path(sys.argv[1])
assert json.loads((root/"journal.json").read_text())["phase"]=="rolled-back"
gate=json.loads(Path("state/maintenance/ownership/admission.json").read_text())
assert gate==dict(inhibited=True,reason="Interrupted configuration recovery")
with tarfile.open(root/"external-1.tar","r:") as tar:
    assert tar.extractfile("hoardarr.yaml").read()==Path("hoardarr.yaml").read_bytes()
PY
    sha256sum hoardarr.yaml
    attach_config
    ;;
  quiesce)
    assert_identity
    test ! -f state/maintenance/ownership/lease.json
    sudo -n systemctl stop nordvpnd.socket nordvpnd.service
    detached
    sudo -n /usr/local/libexec/hoardarr-maintenance-status </dev/null
    ;;
  seal)
    assert_identity
    sudo -n hoardarr-operator inhibit --reason "Synthetic qualification snapshot"
    sudo -n systemctl stop hoardarr-swamp.service hoardarr-torlink.service
    sudo -n systemctl stop nordvpnd.socket nordvpnd.service
    detached
    sudo -n /usr/local/libexec/hoardarr-maintenance-status </dev/null
    sudo -n /usr/local/libexec/hoardarr-recovery-capsule export
    ;;
  snapshot)
    assert_identity
    detached
    out=$(mktemp -d /var/tmp/qa-snapshot-XXXXXXXX)
    echo "$out"
    offline_operator backup --backup-dir "$out"
    ;;
  *) exit 2 ;;
esac
