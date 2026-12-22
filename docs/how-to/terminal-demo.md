# Try the terminal

Use the standalone tour to explore the controls. Use a shared fixture to test reconnection or a
disposable Swamp catalog to check the reader. None of these sessions needs access to a media
collection. To open an installed library, use the [owner terminal](../reference/terminal-access.md).

## Take the Friday tour

From the source checkout on Linux, use Bash and Node 22.21.1 in a UTF-8 terminal.

```sh
terminal/hoardarr --preset friday --session tour
```

1. Press `3` for Library. Use the arrows to browse and `b` to switch between posters and rows. Press
   `/`, type `Radio Salt`, then press `Enter`. Open the title and return with `Esc`.
2. Press `a` and use `Tab` to try a sample question. Check the attached title. Press `5` to review
   decisions after leaving the editor.
3. In Queue, press `r` on _Radio Salt_ to compare releases. Use Right then Enter to confirm a
   simulated choice. Press `v` for the receipt. To try recovery, use `:` to choose **Drop response
   once** before making another choice.
4. Press `q` in navigation to detach. Run the same command to reopen the named session. Choose
   **Reset demo** for a separate session.

The tour uses local synthetic data under `/tmp/hoardarr-demo-UID/NAME`. Work stops when the tour
closes. Try `--motion Still`, `--motion Skip`, `--ascii`, `--color mono` or `--ssh`. Run
`terminal/hoardarr --help` for the other presets. The
[screen studies](../reference/terminal-design.md) show the opening sequence.

## Prepare the shared fixture

Install Python 3.11 or later, Deno 2.9.8 and the development package for libvterm. Use Bash at the
repository root. These commands fetch the locked dependencies into a fresh cache, then check the
fixture offline. Keep this shell for the rest of the guide.

```bash
umask 077
out=$(mktemp -d)
cache="$out/cache"
export DENO_DIR="$cache"
deno cache --frozen cli/main.ts extensions/models/*.ts extensions/reports/*.ts \
  tests/terminal/{fixture,cel,server,reader_test}.ts
deno check --frozen --cached-only tests/terminal/{fixture,cel,server,reader_test}.ts
```

## Connect two terminals

Start the fixture in a third shell. Choose 500 or 5000 titles.

```bash
python3 tests/terminal/demo.py 5000
```

Run each printed command in a different terminal. Keep the session names distinct. For example, the
left command looks like `terminal/hoardarr --socket /tmp/…/read.sock --session left --mouse`. Use
the actual path the fixture prints. Each run owns a new private temporary directory. The fixture
removes it on exit, including checkpoints, positions, marks and drafts.

The default fixture simulates the companion's query session. The worker compares the whole inventory
every 750 milliseconds at 500 titles and every second at 5,000. It checks for hints every 200
milliseconds between comparisons. To simulate the original native session, append `session` to the
command. Append `paged` to simulate the official Swamp CLI. Look for `Paged` in the header. A
separate process reads each page, and the worker needs two matching inventories before it publishes
a result. A failure never switches readers.

- Type `/Archive 1` in one terminal. Press Enter to open the results. In the other, press 3 to open
  Library and use the arrow keys. Press `b` to switch between posters and rows.
- Use Space to mark a title, `s` to change the sort order and `a` to draft a question. `Esc` parks
  the draft. The shared terminal cannot submit it. Use `/` to search the catalog or `f` to narrow
  the loaded rows. Press `?` for keys.
- In the fixture shell, enter a percentage from 0 to 99. Type `single` for one title or `burst` for
  250. Try `miss` to change one title without sending a notice or updating the hint. Watch the next
  inventory repair the list. Only the fixture can make these changes.
- Type `offline` and `online` to interrupt and restore the synthetic source. Use `stop` and `start`
  to restart the service. The terminals reconnect automatically.
- Press `q` in navigation to detach. Rerun the same command to restore the position. Type `quit` in
  the fixture shell when finished.

Current means the worker confirmed the source for that window within 20 seconds and no event has
invalidated it. Historical identifies a checkpoint awaiting validation. Stale means a check failed,
expired or needs to run again after a change. Reconnecting keeps the last reading on screen while
the socket is down. Unavailable means there is no usable reading. Transfer samples have their own
four-second freshness window. The client reserves the last 40 milliseconds of each window to draw
the dated label. The meter labels older samples as saved. Times are UTC. If the system clock moves
back, a local monotonic timer still limits how long the terminal can show Current or live progress.

## Check the recorded frames

The Node tests compare screen studies, input sequences and saved frames. The second check sends
incremental redraws and full frames to separate libvterm instances.

```bash
node --test tests/terminal/*.test.mjs
node tests/terminal/compare.mjs --cells "$out/frames.json"
python3 tests/terminal/check_frames.py "$out/frames.json"
python3 tests/terminal/check_shared.py tests/terminal/milestone2.cast --durable --panes
```

To watch the recording, run `python3 tests/terminal/take.py play tests/terminal/milestone2.cast`.
For the results and outstanding limits, see
[terminal qualification](../reference/terminal-qualification.md).

## Test with disposable Swamp data

Use the shared fixture setup first. Install `bwrap` and the
[pinned official Swamp CLI](../reference/compatibility.md) and sign in. Use an ordinary account with
working user namespaces. These probes create temporary installations in a disconnected network
namespace. The process can read your usual sign-in. Keep your credentials out of the build
directory, recordings and test output.

Build the [query companion and native writer](../../README.md#build-the-query-reader) on Linux
x86-64. The first two commands also download Deno's bundler into the temporary cache so the fixture
can start without network access. The directory passed to each build must be new.

```bash
printf 'export const ready = true;\n' > "$out/probe.ts"
deno bundle --no-config --no-lock "$out/probe.ts" -o "$out/probe.js"
python3 deploy/devvm/build-swamp-reader.py --fetch --output "$out/native"
python3 deploy/devvm/build-swamp-reader.py --reader --fetch --output "$out/reader"
derivative="$out/native/swamp-hoardarr"
companion="$out/reader/swamp-hoardarr"
options=(--cache "$cache" --derivative "$derivative" --companion "$companion")
python3 tests/terminal/storage.py 500 "${options[@]}" --interactive
```

Run the printed commands in separate terminals. Press Enter in the driver shell to remove the
temporary library. Use 5000 in place of 500 for the larger fixture. Swamp supplies the records. The
fixture simulates transfer progress without connecting to a downloader.

| Mode        | Fixture writer on the host | Query process                                         |
| ----------- | -------------------------- | ----------------------------------------------------- |
| `companion` | Official Swamp CLI         | Separate Swamp `.4` session with inventory comparison |
| `session`   | Native Swamp `.2`          | Original Swamp `.2` session                           |
| `paged`     | Official Swamp CLI         | Official Swamp CLI, one process per page              |

The default reader is `companion`. A missing or mismatched binary stops startup. The installed
service supports `--paged` as an explicit, slower fallback. The `session` variant is a comparison in
the test harness. See the [query protocol](../explanation/query-session.md) for how the reader
detects changes.

### Measure the Swamp readers

Use a systemd user session with cgroup v2 for idle samples. Each service starts with a fresh seed.
Keep timing results separate from deliberate contention tests. These examples run one combination.
The [profile list](../../tests/terminal/verify_results.py) covers both sizes and each supported
reader.

```bash
probe=(python3 tests/terminal/storage.py 500 companion "${options[@]}")
"${probe[@]}" --suite --idle-seconds 1800 > "$out/500-companion.jsonl"
"${probe[@]}" --clients > "$out/500-companion-clients.jsonl"
"${probe[@]}" --returns > "$out/500-companion-returns.jsonl"
"${probe[@]}" --outages > "$out/500-companion-outages.jsonl"
"${probe[@]}" --recovery --revisions > "$out/500-companion-revisions.jsonl"
```

### Measure the reference appliance

The historical comparison uses a four-vCPU, 4 GiB guest without swap and a durable 9p project. It
requires KVM, DevVM, Lima, an isolated inventory and the **original** public export identified by
[PUBLIC_EXPORT](../../tests/owner_perf/native.py). Set `public_export` to that archive and
`artifacts` to the [pinned runtime inputs](native-devvm.md#2-acquire-the-runtime-files). Keep the
historical digest check intact. For a new installation follow the [native build](native-devvm.md).

```bash
work="dist/terminal-$(basename "$out")"
vm=(python3 -u tests/terminal/appliance.py --work "$work")
"${vm[@]}" build --export "$public_export" --artifacts "$artifacts" --official "$(command -v swamp)" \
  --native "$out/native" --companion "$out/reader" > "$out/build.log"
id=$(tail -1 "$out/build.log" | python3 -c 'import json,sys; print(json.load(sys.stdin)["layer"].removeprefix("hoardarr-perf-"))')
"${vm[@]}" boot "$id"
"${vm[@]}" package "$id"
```

Run the desired probe while the disposable guest is up. For example, the intake check in the
[episode report](../reference/terminal-commands.md#repeat-the-reference-gate) uses this guest. Stop
it after the last probe, including after a failed run.

```bash
"${vm[@]}" probe "$id" 500 companion --read-only > "$out/inventory-vm-500.jsonl"
"${vm[@]}" stop "$id"
```

### Measure the Compose runtime

Use rootless Podman with overlay support and the standalone `docker-compose` command. Set
`artifacts` to the same pinned inputs. This [test image](../../tests/terminal/Containerfile) uses
the Compose runtime base. It has no live VPN or providers. For an actual installation, follow the
[Compose guide](compose.md).

```bash
work="dist/terminal-$(basename "$out")"
mkdir -p "$work"
compose=(python3 -u tests/terminal/compose_cli.py --work "$work/podman" --runtime "$out/run")
"${compose[@]}" build --artifacts "$artifacts" --cache "$cache" --official "$(command -v swamp)" \
  --native "$derivative" --companion "$companion"
"${compose[@]}" probe 500 companion --read-only > "$out/inventory-container-500.jsonl"
```

### Score fresh measurements

Use a separate output directory for every repeat. The
[profile scorer](../../tests/terminal/score_profiles.py) checks the current source, executable and
fixture identities. It keeps misses and marks missing combinations as untested. A single probe
cannot qualify the release.

```bash
python3 tests/terminal/score_profiles.py "$out" > "$out/profile-gates.json"
```

Remove only your temporary fixtures and build outputs when finished. Keep the original recordings,
interrupted trials and private recovery inputs with the release they describe.
