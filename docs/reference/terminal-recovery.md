# Library and recovery in the terminal demo

**Milestone 4 accepted on December 21, 2026 for isolated synthetic fixtures only.** This report
covers a disconnected demo. For an installed library, see the [owner controls](terminal-access.md)
and [release decision](terminal-qualification.md). The shared read socket accepts reads only. The
pinned persistent reader remains the default. [The results](../../tests/terminal/milestone4.json)
include the measurements, failed trials and the scope of each check.

## Follow a delivery

Open Queue with **4**. Press **A** to show only active work. When the selected movie moves to
Recent, press **Enter** on **Now in Recent** to follow it. Press **i** for evidence. A seed can
reach 100% before the downloader detaches it. **Ready to copy** requires the catalog transition
after detach. A copy error keeps the staging files available for inspection.

**Published** means the receipt exists and the catalog still needs to commit the delivery. The
terminal checks the receipt number, subject, manifest digest, byte count, destination and delivery
time against the current catalog row. It also checks possession. The verified row shows whether
staging cleanup has finished. A prior receipt can't verify a new attempt.

In the [Queue recording](../../tests/terminal/milestone4-queue.cast), Radio Salt stays on the same
line from acceptance through cleanup. The fixture writes staged observations through Swamp. The
publication and conflict tests run the actual offline media workflows and inspect their files.

## Review one item

Clear marks and press **M** on a title or open case. Read to the end with **Down** or **Page Down**.
Use **Tab** to choose an action, then **Enter** to review it. Confirmation starts on **Back**. Press
**Right**, then **Enter** to commit. A changed or expired review requires a new check. Press
**Escape** to return.

- **Report wrong release** applies to a delivered movie with a single qualifying named request. It
  records the rejected hash and withdraws fulfillment credit. The file and receipt remain.
  Replacement waits for a separate verified removal.
- **Remove local copy** requires a separate export. The fixture checks each exported file against
  its expected size and SHA-256, rejects hard links and checks storage identity again before
  removal. Inspect the file list, total and hashes. Press **Space** to confirm the export before
  choosing removal. **Queued** means the writer accepted the list. Use **v** on the result to check
  the archive outcome.
- **Get missing copy** requires proof of absence on the enrolled volume. A missing root or a
  replacement directory means storage is offline. Restore the original volume before checking again.
  **Get archived copy** opens a new request and retains the earlier receipts.
- For a wrong episode, keep the file and escalate the identity conflict to the operator. A series
  choice names a guide ID. A link compares one guide episode with one catalog episode. Exclusion
  applies to the reviewed revision. Changed guide evidence can reopen the case.

The [SSH recording](../../tests/terminal/milestone4-library.cast) follows the same report key across
a lost reply and a restart with intake disabled. The demo then enables intake again for the separate
removal.

## Interpret recovery evidence

Queue groups native observations from the same session and sample time. The recording uses UTC. At
02:06 UTC, four checks wait for VPN evidence. Paper Machines has an owner pause. Amber needs
operator inspection because a probe stopped partway through. A paused download without evidence of
who stopped it has unknown origin. Seeds have separate status. Compose doesn't run native recovery.

At 02:08:04 UTC, North Quay E05 and Last Ferry have gained 24 MiB and 16 MiB in four seconds. The
Clock has admission but still reads 120 MiB. Glass Antenna waits for a slot. The daemon supplied no
next probe time. **M** shows recorded changes. A manual pause or resume requires a fresh protected
sample and a second observation in the same session. Resuming confirms admission. Only later
comparable samples can show growth.

The daemon test uses the pinned patches, a simulated VPN status socket and a spy in place of the
peer engine. Only loopback exists in the private namespace. Interface counters stayed unchanged.
This covers the admission decisions. A working VPN, a physical mount failure and traffic through a
live peer engine remain outside this test.

## Disable controls and reconcile an interrupted command

Stop the demo broker and restart it from the same private directory without `--enable`. Keep the
session files, installation identity, generation and Swamp journals. Reattach with the same
`--session` name and check the saved key with **v**. The broker accepts only `command.status` while
disabled. Launch without `--commands` for a read-only terminal.

For a reserved or unknown outcome, retain the key. Compare the original envelope with the request,
decision, current hash, receipt and archive request. Check the method or workflow report before
recovery. An older successful report doesn't settle a later interrupted method. If an unlink lacks a
durable checkpoint, hold the remaining files for inspection. Never issue a second removal or add to
compensate for a lost reply.

The `unlink` test stops its own archive subprocess after a durable checkpoint. It checks the pending
archive ID, export and recorded paths, reaps the dead fixture run and runs
`bin/hoardarr recover --dir control --json` with the held lease. The next media run finishes the
accepted request. For an installed appliance, follow the
[protected operator procedure](../how-to/backup-and-recovery.md#recover-an-interrupted-run). Keep
admissions closed and leave journals and leases intact until the checks succeed.

## Qualification results

For the later release comparison checks, see [Hunting and reservations](terminal-hunting.md).

| Check                                                     | Result   | Evidence                                                                                                                                                                                              |
| --------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queue and recovery recordings                             | PASS     | Independent cell checks matched 18 Queue and 17 Library checkpoints. One focused Radio Salt row stayed on the same line for 31 frames.                                                                |
| Interrupted publication                                   | PASS     | Three interruption points left the same file, one receipt and verified cleanup.                                                                                                                       |
| Conflicting release                                       | PASS     | The conflicting episode and its staging files stayed intact. Two other episodes reached verified delivery.                                                                                            |
| Recovery after reboot                                     | PASS     | Four checks waited for VPN evidence. Three admissions followed. Two comparable sample pairs showed growth.                                                                                            |
| Manual control                                            | PASS     | Five unsafe readings denied control. Replaying the pause kept one provider call. The writer recorded the owner, time and session.                                                                     |
| Patched queue in isolation                                | PASS     | Seven tests passed. The peer spy saw zero starts across 17 blocked checks. Interface counters stayed unchanged.                                                                                       |
| Storage and history                                       | PASS     | Removing or replacing the enrolled directory blocked restore. Proven absence and later archival allowed two new deliveries. Three receipts remained.                                                  |
| Archive integrity                                         | PASS     | All 14 smoke checks passed. Same-size changes to the payload or export blocked removal. The two-file test held an unrecorded unlink for inspection. A killed writer recovered a recorded unlink once. |
| Wrong movie                                               | PASS     | After SSH loss, status returned the saved report. The file remained, with zero delivery credit. A separate checked removal freed 63 bytes and reopened the title.                                     |
| Episode and series identity                               | PASS     | The writer rejected stale and competing choices. Changed evidence reopened an exclusion. The operator linked the corrected identity and the unrelated show progressed.                                |
| Command and layout regressions                            | PASS     | Two terminals recovered one request. CLI and v1 agreed. The renderer passed 38 tests and 198 independent frame comparisons.                                                                           |
| Fresh DevVM                                               | PASS     | The guest verified 315 installed files, 23 generated units, private sockets and browser behavior at four widths. The recovery test logged zero errors.                                                |
| Shared reads and source expiry                            | PASS     | Six outages retained the draft. Eight viewer sessions left both resource inventories unchanged.                                                                                                       |
| Short performance probes                                  | PASS     | Neither size missed a measured limit on the host or guest. The guest had four CPUs, 4 GiB of memory, swap off and a durable 9p project.                                                               |
| Physical mount loss, live VPN or peers, installed Compose | UNTESTED | The fixtures use disposable directories and private network namespaces.                                                                                                                               |
| Full performance qualification                            | UNTESTED | Short probes omit the long idle, concurrent SSH and CPU pressure trials.                                                                                                                              |

The Deno suites passed 228 distinct tests. The
[machine-readable results](../../tests/terminal/milestone4.json) retain the failed trials. An early
Queue check caught one frame without the selected title after following it to Recent. A regression
test now covers that transition.

### Performance scope

The pinned persistent reader served the terminal. The benchmark checked its results against the
explicit paged reader. Each size had two launches per state, 1,000 edits, 100 previews, 100
synthetic updates, five single writes, five 250-record bursts and 60 seconds of idle sampling. The
launch and durable update p95 values equal the slowest observations in these short runs. The results
retain the original sample requirements of 30 launches per state and 100 updates per write size.
Update timing starts at the final durable write.

The following p95 values are in milliseconds. **Guest** uses the new sealed DevVM image. **Host**
uses the offline demo as a proxy. All four runs recorded zero missed inputs, dropped frames and
timeouts.

| Operation                   | Guest 500 | Guest 5,000 | Host 500 | Host 5,000 |
| --------------------------- | --------: | ----------: | -------: | ---------: |
| Cold                        |     2,141 |       9,475 |    1,422 |      3,314 |
| Corrupt checkpoint          |     2,134 |       9,462 |    1,360 |      3,075 |
| Dated prior frame           |       262 |         426 |      278 |        392 |
| Strict restart              |       919 |       1,061 |      901 |        999 |
| Warm                        |        67 |          67 |       61 |         62 |
| Edit                        |      0.38 |        0.36 |     0.34 |       0.35 |
| Preview                     |     83.67 |       84.84 |    83.43 |      84.55 |
| Synthetic sample            |      0.79 |        1.03 |     0.86 |       0.83 |
| Single write to paint       |       418 |         962 |      124 |        696 |
| Final write of 250 to paint |       417 |       1,135 |      334 |        889 |

The guest writer took 25.06 and 31.96 seconds at p95 to process the bursts. The final-write figures
only measure propagation. During short idle sampling, the guest reader used 1.87% and 4.51% of one
CPU. The client used 0.017% in both runs.

On the host, all 200 intake confirmations matched independently read requests. The p95 was 986 ms at
500 titles and 1,009 ms at 5,000. The host uses temporary memory-backed storage.

In three host outages per size, the terminal showed **Stale** 37 to 38 ms before expiry. The slowest
strict recovery took 12.34 ms at 500 titles and 54.02 ms at 5,000. The separate process double
stayed unavailable through its 60-second timeout. Strict recovery took 889 and 1,135 ms. At each
size, four read-only clients blocked eight draft submissions. The shared socket rejected two direct
write attempts per size. Independent Swamp inventories matched before and after.

Keep CPU headroom. In [milestone 2](terminal-qualification.md), both persistent readers timed out at
60 seconds on a cold 5,000-title library with all four guest CPUs busy. These runs added no
deliberate CPU pressure. The original first-paint, SSH and paged-reader exceptions remain in that
report. The [milestone 3 guest intake](terminal-commands.md) p95 results remain 2,101 and 2,111 ms
against limits of 1,500 and 2,000 ms. The owner accepted those misses for milestone 3. This run
doesn't change the scores or extend either decision.

## Reproduce the checks

Use the [disposable Swamp setup](../how-to/terminal-demo.md#test-with-disposable-swamp-data) to set
`out`, `cache`, `companion` and `options`. Install `libvterm` and the `libssh` headers, OpenSSH and
a C compiler. The launcher rejects existing output directories. It makes a fresh temporary demo for
each run and removes it on exit.

```bash
python3 tests/terminal/check_library.py
for case in replay library copies pause identity series conflict unlink episode faults race; do
  python3 tests/terminal/milestone3.py "$case" --reader "$companion" \
    --cache "$cache" --out "$out/$case"
done
python3 tests/terminal/check_episode.py "$out/episode/episode.cast" "$out/episode/run.log"
python3 tests/terminal/check_library.py "$out/replay" "$out/library"
for n in 500 5000; do
  python3 tests/terminal/storage.py "$n" "${options[@]}" --launches 2 --updates 5
  python3 tests/terminal/milestone3.py "$n" --reader "$companion" \
    --cache "$cache" --out "$out/intake$n"
  python3 tests/terminal/storage.py "$n" "${options[@]}" --outages --updates 3
  python3 tests/terminal/storage.py "$n" "${options[@]}" --read-only
done
```

Run the regression tests in a disconnected shell with a fresh temporary home, private writable
`/tmp`, pinned binaries and a populated offline Deno cache. Swamp needs read-only access to its
local configuration. Use the same isolation for each smoke test.

```bash
deno test --cached-only --frozen -A tests/terminal/{commands,reader,handoff}_test.ts \
  tests/{owner_view,owner_model,owner_projection,library_inventory,native,attention,identity_resolution,archive,movie_archive_review,requests,tracked_tv}_test.ts \
  extensions/models/_lib/transfer_observation_test.ts
deno test --cached-only --frozen -A \
  tests/{owner_reference,library_stats,maintenance,switch_release,torlink_identity,workflow}_test.ts \
  extensions/models/{provider,fixture_provider,local_destination,_lib/catalog_identity}_test.ts
python3 tests/owner_publication.py before between after
python3 tests/archive_smoke.py
python3 tests/episode_review_smoke.py
python3 tests/owner_smoke.py
node tests/terminal/demo.test.mjs
node tests/terminal/compare.mjs --cells /tmp/frames
python3 tests/terminal/check_frames.py /tmp/frames
python3 tests/terminal/shared.py
python3 tests/terminal/expiry.py
```

For the daemon check, use a disposable copy of the pinned Torlink source with its offline test
dependencies. Run from the repository root in the disconnected shell. Set `tor` to the new copy. The
test refuses any interface other than loopback.

```bash
for patch in durable recovery; do
  patch -d "$tor" -p1 < "deploy/devvm/patches/torlink-$patch.patch"
done
cp tests/terminal/recovery.test.ts.txt "$tor/src/download/m4.test.ts"
(cd "$tor" && node_modules/.bin/vitest run src/download/{queue.safemode,m4}.test.ts)
```

Follow the
[reference appliance instructions](../how-to/terminal-demo.md#measure-the-reference-appliance)
through the build and boot steps. Use a new work directory and the verified public inputs. Keep
deliberate CPU stress separate.

```bash
for n in 500 5000; do
  "${vm[@]}" probe "$id" "$n" --launches 2 --updates 5
done
"${vm[@]}" package "$id"
"${vm[@]}" stop "$id"
```
