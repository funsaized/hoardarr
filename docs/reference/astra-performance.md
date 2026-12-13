# Native board performance

Astra previously started a Swamp process for each page of up to 5,000 results. A fresh reading
opened and projected the matching records again, even when none had changed. A second invalidation
could discard that work. A quick paint of an earlier reading hid the wait until the owner needed a
current decision or opened a link with `receipt=latest`.

## What a reading proves

The board has one catalog worker per installation. It runs the pinned native Swamp CLI over private
pipes. The CLI authenticates the local session and uses the repository's read context. The board
cannot send arbitrary predicates from a browser. Operator and agent calls still use their own
contracts. In particular, the agent snapshot uses recorded telemetry with its original capture time.

The first scan builds a projection and checks it against a complete list of current versions. Swamp
collects the list in one read transaction, including any internal pages. The board compares logical
identity and version metadata, including the independent resource ID. It fetches changed bodies by
ID, then asks Swamp to confirm those IDs again. A writer can delete and recreate a record with the
same name, version, timestamp and size while the reader is opening it. The second check keeps the
old ID from acquiring the new contents. The board also checks for records that disappeared, changed
names or stopped matching the projection. A limited result, an unknown installation or an
inconsistent batch cannot replace the last confirmed reading.

The worker normally polls for Swamp change hints every 400 ms. While a local save or receipt
acknowledgement runs, it can defer up to three polls to avoid scanning between the resource write
and its report. Further saves cannot extend that delay. The worker still compares the inventory
after 13 seconds and checks immediately after a write. An observation expires after 20 seconds.

When a background hint arrives, the browser can show the last confirmed revision while the worker
checks it. The board labels that reading and disables actions that require a current catalog. Strict
reads and links with `receipt=latest` wait for confirmation. A local write, conflict or operation
also makes the browser wait. The worker advances a counter so an earlier scan cannot certify the
change. The worker can reuse matching records on the next pass. It publishes the complete generation
in one step. A browser reconnect reads the selected route again. Event numbers help with delivery
and convey no permission to act.

The board checks settings separately, with a 60-second validity window. It keeps reading the
downloader even with no open tabs. A progress update need not open a library record. A read can show
a previous value while the owner browses. The interface identifies checks in progress and withholds
controls whose prerequisites have expired. The writer rechecks the operation. A click can show that
a save is pending. Only a successful reply confirms acceptance. Execution and verification of work
such as a removal require their own evidence.

The board keeps up to two of the four private socket connections ready for commands, even with all
tabs closed. It opens them one at a time. Each waiting process loads code, takes no operator lock
and sends no request to Swamp. After a minute with both connections ready, the board can open a
replacement while idle. It closes the oldest unused connection without sending a command, only after
the replacement connects. It leaves any connection claimed by a writer alone.

A policy check uses another connection. After a foreground request, the board can move an early
policy check back by up to four seconds. It schedules that check eight seconds before expiry. The
policy still expires at 60 seconds. The complete command still goes through authorization,
validation and the normal writer. If the connection drops before the reply arrives, the transport
never resends the command.

## Rebuild the private catalog

The board keeps a disposable copy in `state/maintenance/board-history.json.catalog` under the
persistent project. The file can contain private library data. Keep it out of reports and support
bundles. The service checks file ownership, mode 0600, a single hard link, a 96 MiB size limit and a
SHA-256 digest. It checks the installation, generation, datastore, schema and projection before
loading the rows. A restored reading remains historical until Swamp confirms it. An empty file
cannot establish an empty library.

The worker schedules the first copy after 250 ms. During a burst it saves the newest complete
revision after 3.5 seconds of quiet or 12 seconds from the first queued change, whichever comes
first. This delay applies only to the restart file. Swamp records each accepted change separately.

The file can also contain the last validated catalog with its joins already applied. One digest
covers both sections. At startup the worker checks the whole file and validates the joined catalog
before it shows any earlier content. It combines that catalog with the current transfer reading and
clock. This first view has no saved permissions. The worker opens the Swamp session in parallel,
rebuilds the joins from the individual records and checks the complete inventory. Only that check
can confirm the catalog. A write or conflict prevents reuse of the earlier view.

The board rebuilds automatically if it rejects the file. To force a cold rebuild during authorized
maintenance, verify the installation and project first. Stop only `hoardarr-board.service` in that
guest. With the service stopped, move the regular, owner-only `board-history.json.catalog` file
aside in the same private directory. Leave the separate history, transfer meter, control plane,
datastore and media in place. Start the board service and wait for a successful strict `owner.read`.
Check the title count, unread arrivals and a pinned receipt against independent Swamp reads before
resuming work. If the mount or active generation is unavailable, restore access to the original
installation. A copy from another generation cannot recover missing durable data.

## Reproduce the comparison

The private reference contains 340 source and test files, including the untracked Astra files that
accompanied `8d7847c`. Its adjacent SHA-256 manifest has digest
`ecae58eb917b15d033e6d3e194aa4c0f41df8341ff9884026bd88cd4e6a4022b`. Git alone cannot reconstruct
this snapshot. Keep the frozen tree and manifest together.

On the qualification host, from the checkout root, run the following command only with permission to
use a signed Swamp login for offline tests.

```sh
source dist/astra-perf/env && python3 tests/owner_perf/qualify.py --offline-login
```

The private environment selects the checked public export, original artifacts and tool paths. The
harness also accepts `--reference`, `--public-export`, `--artifacts` and `--compiler-cache`. The
original artifacts include the native `.1` binary and corresponding source archive. The build uses
the pinned Deno compiler, runtime and an offline dependency cache. Pass `--candidate-artifacts` to
reuse a build with matching digests. Use `--prepare-only` to check packaging without starting a
guest. A single `--size` or `--stage` selects a diagnostic run.

The comparison needs Linux x86-64 with KVM, DevVM, host Chromium, Playwright, Python, Deno and Node.
Each appliance has four CPUs, 4 GiB of memory and a persistent 9p project mount. The harness creates
a separate inventory, checks the image, and runs the generated board and socket commands under
temporary unit names. It binds an isolated identity and local provider in an unenrolled guest. It
checks for disabled networking and swap before transferring the login to guest memory. The browser
uses a loopback tunnel to the board's Unix socket. No API tokens or command bodies belong in the
measurements. The harness powers down its guests and keeps the private inventory.

The runner alternates the order of equivalent baseline and candidate cases. Test writers create
fictional records through Swamp. A separate Swamp process verifies the initial inventory and each
measured save. All resource IDs must be unique on the fresh fixture. The 500-title case has 1,891
resources. The 5,000-title case has 13,323 across three pages. Both include 120 episodes. The
scheduled workload runs a local Swamp workflow that adds an operator note. After the timed journeys,
the harness creates a fictional label and checks revision, deletion, recreation and rename. It then
measures a single change and a batch of 250 changes against a fresh full read.

Read `summary.json` in the printed results directory alongside `samples/`, `stress/`, the image
digests and the environment record. The browser records real input and requires matching content in
consecutive animation frames. It counts waiting for current evidence even when the previous screen
remains visible. The CLI timing hook records the commit separately from the HTTP response. Frozen
Astra lacks that hook. Its creation timestamps give conservative upper bounds on the time from
commit to paint. The report keeps those bounds separate from direct commit measurements.

The runner uses nearest ranks and keeps timeouts at the slow end of the distribution. Failed or
missing trials cannot qualify. It checks every idle, restart and cold trial. The four-tab test uses
separate visible windows in one browser context so Chromium schedules frames in all four. The
blocked event stream and the throttled connection have separate results. The latter uses 80 ms of
latency, 512 KiB/s down, 128 KiB/s up and fourfold CPU throttling.

The 30-minute runs allow the board and socket services up to 1.5 GiB and 100 MiB of growth after
warmup. CPU use may average up to 15% of one core with no viewers or 60% with viewers. The other
limits are six child starts per minute, 1 MiB/s of block reads and 2 MiB of traffic per minute per
idle tab. Guest block counters miss some reads over 9p. The report also samples logical reads from
running processes. Those samples can miss short-lived workers. The original board lacks process
tracing, so the count of its child starts is a lower bound.

## Release and recovery

Keep the [native image](../how-to/native-devvm.md) and its corresponding source together. Verify the
artifact pins and runtime manifest. Repeat local qualification on any changed image. A local result
grants no permission to deploy. For a separately authorized release, follow
[the native update procedure](../how-to/operate-native.md#update-code-and-restart), including the
operator's existing backup scope, closed admissions and lease checks. Preserve the installation
identity and the persistent project across replacement. Use DevVM to install the image.

If a check fails after replacement, keep admissions closed. Restore the previous qualified image and
compatible configuration through the same procedure. Check the installation, generation and storage
markers before allowing writes. Follow [recovery instructions](../how-to/backup-and-recovery.md) for
an interrupted run. Preserve deliberate pauses. Never acknowledge an arrival or repeat a command to
test whether recovery succeeded.
