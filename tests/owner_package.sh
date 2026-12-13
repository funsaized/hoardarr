#!/usr/bin/env bash
# Run against a trusted local prepare-layer.py build only. Never accept an installation as input.
set -euo pipefail
umask 077
if (( $# < 3 )); then
  echo 'Use owner_package.sh LAYER NEW_OUTPUT [browser|accessibility|races|recovery|smoke|demo] ...' >&2
  exit 2
fi
runtime=$(realpath -e -- "$1/runtime")
test -f "$1/runtime.tar.gz"
test -f "$1/hoardarr.policy"
mkdir -m 700 -- "$2"
output=$(realpath -e -- "$2")
shift 2
cd -- "$(dirname -- "$0")/.."
python3 deploy/devvm/bundle-manifest.py verify "$runtime"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
# Deno and Swamp's extension bundler must see the same packaged dependencies
# even on a completely offline machine with no pre-existing Swamp cache.
export SWAMP_HOME="$work/swamp"
mkdir -m 700 "$SWAMP_HOME"
export DENO_DIR="$SWAMP_HOME/deno-cache" PATH="$runtime/bin:$PATH"
export SWAMP_NO_INBOX_NOTICE=1 SWAMP_NO_TELEMETRY=1 SWAMP_NO_UPDATE_CHECK=1 DENO_NO_UPDATE_CHECK=1
export HOARDARR_SWAMP="$runtime/bin/swamp" HOARDARR_DENO="$runtime/bin/deno"
cp -a "$runtime/deno-cache" "$DENO_DIR"
cp -a "$runtime/hoardarr" "$work/app"
mkdir "$work/app/tests"
cp tests/{library_smoke.py,stats_browser.js,stats_timing.js,native_config.ts,owner_*.cjs,owner_*.ts,owner_smoke.py} "$work/app/tests/"
cd "$work/app"
deno --version
swamp --version
node --version
for suite in "$@"; do
  printf 'Testing %s\n' "$suite"
  case "$suite" in
    browser|races|recovery|accessibility)
      node "tests/owner_$suite.cjs" "$output/$suite"
      ;;
    smoke)
      # Keep the disposable repo for report inspection if a method fails.
      PYTHONPATH=tests python3 -u - "$output/smoke" <<'PY'
import os
import sys
from library_smoke import cli
from owner_smoke import exercise
repo = sys.argv[1]
os.mkdir(repo, 0o700)
cli(repo, "init", "--profile", "demo", "--no-pull")
exercise(repo)
PY
      ;;
    demo)
      node tests/owner_demo_browser.cjs "$output/demo" --extended --feedback --custody --local
      ;;
    *) echo "Unknown suite $suite" >&2; exit 2 ;;
  esac
done
