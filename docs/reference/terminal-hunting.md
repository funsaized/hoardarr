# Hunt for a release and keep a partial download

**The owner approved milestone 5 on December 21, 2026 for disposable synthetic fixtures only.** The
three [first-key timing misses](#short-probes) remain failures. The owner accepted them as
exceptions for this milestone. Hard byte enforcement through restart remains unproven. For current
limits on automatic picks, see the [release decision](terminal-qualification.md).

[Milestone 6, Personal curator](terminal-curator.md#authenticated-integration-and-decision), records
the later approval for an isolated demo. Run the commands here only in a fresh, disconnected demo.
Leave production and its catalogs alone.

[Watch the hunt](../../tests/terminal/milestone5.cast),
[watch the switch](../../tests/terminal/milestone5-switch.cast) or
[check the results](../../tests/terminal/milestone5.json).

## Results

| Check                             | Result   | Evidence                                                                                                                             |
| --------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Hunt, choose and recover          | PASS     | Independent replay checked 16 screens. The same key returned after the lost reply in 1,720 ms.                                       |
| Own a release through delivery    | PASS     | Two media cycles produced one matching SOUTH receipt for 63 synthetic bytes. Publication settled the space claim and closed the pin. |
| Switch and keep the partial       | PASS     | Eight more screens, 384 MiB retained, SOUTH at zero and no second add after a lost reply.                                            |
| Serialize the final slot          | PASS     | One of two concurrent processes reserved it. A direct Get shared the first target and another Get used no automatic slot.            |
| Capacity and interruption         | PASS     | The competing writer blocked submission. A separate interruption before add left both directories empty and the claim outstanding.   |
| Hard quota through restart        | UNTESTED | No supported quota. The preflight refused the extra byte in every run.                                                               |
| First key at 500 titles           | FAIL     | One host and two guest timings exceeded 50 ms.                                                                                       |
| Other measured read limits        | PASS     | No missed inputs, dropped frames or timeouts in the short probes.                                                                    |
| Full qualification and deployment | UNTESTED | No live provider, production, Compose or deliberate saturation run.                                                                  |

The regression suites passed 306 Deno tests, 40 terminal tests and 74 scoring tests. All 198
independently checked renderer frames matched. Publication recovered the same file and one receipt
after interruptions before, during and after commit. The existing export check blocked removal until
the owner confirmed the export separately.

Unfiltered Deno lint reported 18 pinned imports and 18 async functions without an await across the
checked files. Swamp requires pinned package imports. With those two rules excluded, the remaining
rules passed. The new guide had no Vale findings.

## Compare two releases

In Queue, select Radio Salt and press **r**. The first screen shows the dates of up to three old
candidates. Press **/** to search the offline sources. Pier and Beam answer. Coast times out.
Hoardarr checks title, year or episode, exclusions and policy before ranking the results. A hash
appears once even if two sources report it. If the sources disagree about its name or size, you can
inspect it but can't choose it.

Press **Down** to compare SOUTH with NORTH. SOUTH has 21 seeders and saves 0.6 GiB. Press **i** for
the names, hashes, reports from each source and failed checks. Use **s** to sort, **f** to hide
rejections and **Space** to keep a different release in A while you move B. The star stays on NORTH.
Page Up and Page Down move 20 places. A search shows at most 200 releases.

In Library press **S** for Shows. Open North Quay, then Season 1. The fixture has four episodes
present, one missing and two yet to air. Move to **E05 · Tide Tables** and press **r**. Escape
returns to E05. Resolve an unknown episode before choosing a release.

Opening the list or leaving a preview spends no attempt. The media worker may continue while you
look. Press **h** and confirm to hold selection. To pick SOUTH, highlight it, press **Enter** and
read the costs and shared requests. Scroll to the end on a small screen. **Back** has focus. Press
**Right**, then **Enter** to lock SOUTH. The worker checks again under the media lease before it
adds the release.

The review expires after five minutes. A new search, changed policy, another claim or changed
catalog evidence can invalidate it sooner. If a pin goes stale, the worker waits. Search again and
confirm the release, or press **l** and confirm **Let Hoardarr choose**. The owner can replace a
choice. A matching verified delivery closes it. Sorting, restarting and losing a reply leave the
choice in place. Reattach with the same session name and press **v** to check the saved key.

## Switch a stalled transfer

If TIDE starts during review, Hoardarr refuses the original choice. Review the transfer separately.
A switch requires an enabled title, a recent stall with unchanged bytes, a healthy downloader
session and enough attempts and space. A shared hash, another seed, a different file or a completed
transfer blocks detachment.

The demo retains 402,653,184 bytes under the attempt ID in the staging volume's `.hoardarr-retained`
directory. The test checks the device, inode, length and SHA-256 before and after the move. SOUTH
starts at zero. Keeping TIDE consumes disk space. A planned removal frees nothing. Use the existing
[export and removal checks](terminal-recovery.md) for verified copies.

## What the byte limit protects

**New autonomous acquisition stays off.** The offline provider reports a hold before writing a
payload when metadata exceeds the reservation. Even an exact fit gets a suggestion only. Neither the
provider nor the shared volume proved it could keep every writer under a quota through a restart. A
free-space check can't make that promise.

On the 9p share, the guest saw an 8 MiB competing file. Neither side reported a change in free
bytes, even after a repeat with flushed random data. Both sides showed empty staging and destination
directories. In a separate host test a 384 MiB competing writer pushed the observed free space below
the required floor. Submission waited until the writer closed its file.

The demo provider calls `requests.reserveMedia` under the media lease before submission and
publication. The requests writer records outstanding staging and copy bytes, plus 1 MiB of scratch
per delivery. It counts each device once, preserves the free-space floor and checks the manifest
again before publication. Provider calls run outside the requests lock. If the writer stops after
reserving an add, the next writer holds it for reconciliation. Time alone never clears it.

Signal Hill uses decimal GB. A volume with 38 GB free, 4 GB committed and a 20 GB floor has 14 GB
available. Staging and verification each need 14 GB. With 1 GB of scratch the total is 29 GB, **15
GB short**. The repository's default staging floor remains 20 GiB.

Only the isolated accounting test supplies a set of bids and ceilings. The requests writer records a
decision and its charge together. A direct Get uses no automatic slot. Overlapping demand shares a
target. Regional admissions also count against their own limit. Live charges carry over Monday UTC.
A retry adds its bytes, and an uncertain attempt blocks further charges. These forecasts create no
grants, provider calls or accepted requests. Existing acquisition authority and the regional
counters remain in place.

## Stop new decisions

In the private fixture, restart the
[command broker](terminal-commands.md#disable-intake-and-finish-accepted-work) without `--enable`.
Leave the read service and installation identity intact. The broker accepts status checks. Keep both
the command files and Swamp history. Don't delete the pins or replace the writer with a version that
ignores them.

Disable new switches in the demo's requests and pipeline settings. Keep the compatible
`switchReleases` step in the media workflow. The switch test disables new starts after losing an add
reply. With a fresh lease the writer checks the saved attempt against the downloader before
committing. If the alternate is absent after an uncertain add, the journal stays at `adding`.
Inspect the provider result, catalog and retained file before any repair. Don't resubmit the add.

## Qualification limits

The owner accepted [three milestone 2 exceptions](terminal-qualification.md). The first visible key
on the small guest, concurrent SSH paints in Compose and the optional paged reader keep their
original scores. The pinned persistent reader remains the default. Both persistent readers timed out
at 60 seconds on a cold 5,000-title 9p fixture with four saturated guest CPUs. Leave CPU headroom.
The new probes exclude deliberate stress.

The [milestone 3 guest intake scores](terminal-commands.md) remain **FAIL**. The owner accepted
2,101 and 2,111 ms at p95 against limits of 1,500 and 2,000 ms for that milestone. These exceptions
don't cover the new misses.

### Short probes

Each run used two launches per state, 1,000 edits, 100 previews, 100 synthetic samples, five single
writes, five bursts of 250 records and 60 seconds of idle sampling. Launch and update p95 values
therefore equal the slowest observations. Full qualification requires 30 launches per state and 100
updates per write size. Keep the short runs separate from full qualification and from deliberate CPU
load.

Times below are p95 in milliseconds. The guest used a fresh four-CPU DevVM image with 9p. The host
used temporary memory-backed storage. Single and burst timings start at the last durable write. The
writer row includes the work of writing all 250 records.

| Operation              | Guest 500 | Guest 5,000 | Host 500 | Host 5,000 |
| ---------------------- | --------: | ----------: | -------: | ---------: |
| Cold launch            |     2,481 |       9,686 |    1,499 |      3,313 |
| Corrupt checkpoint     |     2,414 |       9,686 |    1,357 |      3,267 |
| Strict restart         |     1,052 |       1,143 |      908 |      1,048 |
| Warm launch            |        70 |          69 |       63 |         66 |
| Single write to paint  |       466 |         978 |      231 |        778 |
| Burst to paint         |       469 |       1,214 |      355 |      1,043 |
| Writer for 250 records |    29,377 |      27,917 |    1,581 |      1,795 |

Guest reader idle CPU was 2.281% and 4.915% of one core at 500 and 5,000 titles respectively.

The 500-title host proxy took 196.017 ms to show the first key on cold launch. The same check on the
500-title guest took 51.101 ms cold and 50.240 ms on restart. All three exceed 50 ms. Swamp and
terminal checks ran concurrently on the host during the first proxy trial. Once those checks
finished, a separate 500-title host repeat measured 41.391 ms. Both results count. Two samples can't
explain the difference.

Each of the 200 host intake confirmations matched an independent Swamp read. Intake p95 was
1,099.796 ms at 500 titles and 1,090.117 ms at 5,000. These host measurements don't replace the
guest intake scores.

The read-only socket refused four direct requests across eight viewer sessions. All 16 draft
submissions stayed local. The inventories matched before and after. Six outage trials preserved
drafts and marked the view stale before expiry. The slowest strict recovery took 13.914 ms at 500
titles and 48.206 ms at 5,000. The separate process double remained unavailable until its 60-second
timeout.

## Run the checks again

Follow the [offline setup](../how-to/terminal-demo.md#test-with-disposable-swamp-data) for the
pinned binaries, Deno cache, private output directory and shell variables. Each invocation needs a
new output directory. Run the unit tests in a disconnected shell with temporary storage.

```bash
deno test --cached-only --frozen -A tests/{hunting,bounded_search,switch_release,requests,release_feed,workflow}_test.ts \
  tests/terminal/{commands,reader,handoff}_test.ts \
  extensions/models/{movie_catalog,episode_catalog,pipeline,provider,fixture_provider,local_destination}_test.ts
deno run --cached-only --frozen -A tests/owner_switch.ts
python3 tests/owner_publication.py before between after
python3 tests/terminal/qualification_test.py
python3 tests/terminal/shared.py
python3 tests/terminal/expiry.py
node tests/terminal/compare.mjs --cells "$out/frames"
python3 tests/terminal/check_frames.py "$out/frames"
node tests/terminal/demo.test.mjs
node tests/terminal/hunt.test.mjs
python3 tests/terminal/check_hunt.py
for case in hunt hunt-guards hunt-take hunt-switch reserve episode faults library; do
  python3 tests/terminal/milestone3.py "$case" --reader "$companion" \
    --cache "$cache" --out "$out/$case"
done
python3 tests/terminal/check_hunt.py "$out/hunt-take/hunt.cast" "$out/hunt-switch/switch.cast"
```

Use the [short regression probes](terminal-recovery.md#reproduce-the-checks) and a fresh
qualification image with its own DevVM inventory. After boot, run the byte test before the timing
probes. Stop the disposable guest when the checks finish.

```bash
python3 tests/terminal/byte_share.py --work "$work" "$id"
for n in 500 5000; do
  python3 tests/terminal/storage.py "$n" "${options[@]}" --launches 2 --updates 5
  python3 tests/terminal/milestone3.py "$n" --reader "$companion" \
    --cache "$cache" --out "$out/intake$n"
  python3 tests/terminal/storage.py "$n" "${options[@]}" --outages --updates 3
  python3 tests/terminal/storage.py "$n" "${options[@]}" --read-only
  python3 tests/terminal/appliance.py --work "$work" probe "$id" "$n" --launches 2 --updates 5
done
python3 tests/terminal/appliance.py --work "$work" stop "$id"
```
