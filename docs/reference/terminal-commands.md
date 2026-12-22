# Recover a confirmed episode

**Milestone 3 accepted with two performance exceptions on December 20, 2026.** The named episode
survived the lost reply with one effect and one verified receipt. The owner accepted the reference
guest intake p95 of 2,101 ms at 500 titles and 2,111 ms at 5,000 titles. The original 1,500 and
2,000 ms limits still apply to the scores below. Both results remain FAIL.

This report covers the disposable episode fixture. For a live installation, use the
[owner controls](terminal-access.md) and [current release decision](terminal-qualification.md). The
[milestone 2 exceptions and CPU headroom requirement](terminal-qualification.md) still apply. The
[milestone 4 report](terminal-recovery.md) records the owner's approval of Library and recovery.

[Watch the SSH recording](../../tests/terminal/milestone3.cast) or
[inspect the measurements](../../tests/terminal/milestone3.json). The
[first take](../../tests/terminal/milestone3-first.cast) retains the old read-only label in command
mode and the extra splash on reconnect. Both recordings contain only synthetic data.

## What survived the disconnect

The owner asked for **Get Fixture S01E02**, chose 2026 over 2004, checked the series ID and episode,
then moved from **Back** to **Get once** and pressed Enter. The broker withheld the reply after
Swamp saved the acceptance. The harness cut the encrypted connection, stopped the broker and reader,
restarted both with new intake disabled and opened a second SSH connection. An unread subscriber
stayed connected to the first reader. Recovery required no notice.

The new terminal looked up the saved key before offering another action. The CLI and the v1 adapter
both returned one fulfilled request with one target, `e-102`. Independent Swamp queries found one
attempt, one simulated add and one delivery receipt. Python hashed the 63-byte file and rebuilt its
manifest digest. Both values matched the final screen. A separate check changed one byte without
changing the size. Status returned **Unknown** and withheld the receipt until the original bytes
were back.

The final take lasts 34.74 seconds. The second launch reached the recovered request in 2,208 ms
after both services were ready. That single measurement includes compiling the test peer and
connecting over SSH. The connection uses OpenSSH and a temporary `libssh` peer over a socket pair,
with 80 ms round trip, 512 KiB/s down and 128 KiB/s up. The peer accepts only the fixture account
and a fixed demo action. It never logs into an installed machine. The shell resizes before SSH. The
episode runs at 80×24.

## What the key authorizes

The demo needs `--commands --session NAME` alongside `--socket /tmp/terminal-qa-ID/read.sock`. Press
**a** to type the exact request above. Clear marks first. Use Down to choose 2026, Enter to review,
then Right and Enter as separate keystrokes. A stale reading clears the affirmative choice. If the
writer reports a changed or expired choice, go back to Ask for a fresh review. **v** checks the
saved key. The episode view keeps the editor and selection underneath it.

- The Linux broker checks the private directory owner and the kernel's Unix peer UID. It accepts one
  JSON line up to 32 KiB, with a 1 MiB reply limit. Only the owner endpoint can use
  `episode.review`, `episode.get` and `command.status`. The shared read socket and v1 adapter have
  no route to these verbs. Role fields, arbitrary text, wider scopes and unknown operations fail
  validation.
- The client flushes the draft and saves the envelope in `command-NAME` with mode 0600. It syncs the
  file and directory before sending. Removing the separate `client-NAME` session leaves the key
  intact. The client checks status on reattach. A different installation or generation quarantines
  the pending key.
- The requests behavior checks admission, the reviewed slot revision, the saved resolution and
  candidate, and the single-episode scope. The review lasts two minutes. Swamp retains the actor,
  key, canonical command digest, preconditions and result in a `terminalCommand` resource. Identical
  replay consults that record before testing a newer revision. Changed content conflicts.
- The writer reserves the command and slot before accepting the deterministic child request. The
  existing inbox can finish a reserved slot. After a confirmed absent or reserved key, review the
  same envelope before retrying. Leave an unknown outcome on hold and check again. The media
  workflow alone owns the downstream effect.
- Status follows the request to its frozen episode and checks series, season, episode, verification
  time, receipt ordinal and digest. The demo expects one local file and one receipt. Conflicting
  evidence prevents a verified result.

## Acceptance matrix

| Check                                                                       | Result   | Evidence                                                                                                                                                             |
| --------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026 episode, lost reply, restart, disabled writes and verified receipt     | PASS     | Real Swamp writers, CLI, v1, file and 14 ordered screen checks                                                                                                       |
| Disconnect before the key, delete session and recover                       | PASS     | Private envelope survived. Lookup found no command and no request.                                                                                                   |
| Interrupt after journal, slot and request writes                            | PASS     | Injected throws in copied behaviors. The inbox finished the same request. Unit tests also interrupted both message links and final result.                           |
| Interrupt the simulated add                                                 | PASS     | The provider saved the torrent and threw. The wrapper succeeded but the saved add step reported failure. Two runs of the same request left one identity and receipt. |
| Duplicate submission                                                        | PASS     | Two terminal sessions, 80×24 and 48×14, submitted the same key. Both saw the same new request.                                                                       |
| Conflict, stale revision, expired review and wrong actor or generation      | PASS     | Real denials and conflict reports, plus schema and writer tests for expiry, changed identity and replay after a revision advance                                     |
| Missed notices, slow subscriber, source expiry and recovery                 | PASS     | Restart with an unread subscriber, independent backpressure and repair tests, both reader modes                                                                      |
| Compatibility                                                               | PASS     | 153 Deno tests, 37 Node tests, 198 independent cell comparisons and three Swamp smoke suites                                                                         |
| Reference guest intake, 500 titles                                          | FAIL     | 2,101 ms p95 against 1,500 ms                                                                                                                                        |
| Reference guest intake, 5,000 titles                                        | FAIL     | 2,111 ms p95 against 2,000 ms                                                                                                                                        |
| Host intake at both sizes                                                   | PASS     | Proxy only. The guest decides the gate.                                                                                                                              |
| Initial timing attempts                                                     | FAIL     | Three incomplete host runs and one failed guest run                                                                                                                  |
| Distinct enrolled Unix accounts, Compose writes and 100 reconnects per size | UNTESTED | One fixture owner and two recorded SSH recoveries                                                                                                                    |

The separate read-only SSH regression painted all 160 edits across direct SSH and `tmux` at 80 and
160 ms round trip. The first compatibility run failed nine local socket tests because the sandbox
denied Unix listeners. All 153 passed in a disconnected network namespace. The first fault driver
looked for a nested method report that Swamp did not produce. The repeat checked the invoking
method, workflow reports and saved step output.

## Confirmation to durable acceptance

The clock starts at the final Enter written to the PTY and stops at the first **Accepted** cells
decoded by `libvterm`. Each run checks the displayed IDs against independent Swamp reads. Values are
nearest ranks in milliseconds. The [proposal](terminal-design.md#performance-and-design-review) sets
p95 limits of 1,500 and 2,000 ms.

| Reference guest on 9p | Completed |   p50 |   p95 |   p99 | Worst | Over limit |
| --------------------- | --------: | ----: | ----: | ----: | ----: | ---------: |
| 500 titles            |   100/100 | 1,987 | 2,101 | 2,131 | 2,535 |        100 |
| 5,000 titles          |   100/100 | 2,002 | 2,111 | 2,215 | 2,354 |         52 |

The disposable DevVM had four virtual CPUs, 4 GiB of memory and no swap. Each size used a fresh
durable 9p store, the pinned native `.2` writer and the persistent `.4` reader. The fixture ran
offline without competing stress workers. The two runs matched 200 distinct request IDs across the
two stores. The reader, paged CLI and direct export agreed before each run. All 342 and 312 current
reads matched fresh source evidence. Their maximum ages were 125 and 582 ms.

An Ubuntu mirror lookup failed during the first image build. The retry used the same verified
bundle. The first 500-title guest driver loaded the host lock and tried to read a test-only package
absent from the offline image. The terminal showed **Unknown**. That trial completed 0/100 with
infinite p95. A preflight command also failed on an unsupported flag. The final driver uses the
guest reader's application-only cache settings and checks imports before seeding.

| Host demo on tmpfs | Completed | p50 |   p95 |   p99 | Worst |
| ------------------ | --------: | --: | ----: | ----: | ----: |
| 500 titles         |   100/100 | 943 | 1,023 | 1,040 | 1,046 |
| 5,000 titles       |   100/100 | 930 | 1,003 | 1,016 | 1,024 |

Both host runs beat the numerical limits. They are proxies for the guest. They overlapped, with no
intentional CPU pressure. The harness used the pinned official writer and persistent `.4` reader,
Astra seed 1473121, 120 episodes and six transfers. The starting inventories contain 1,891 and
13,323 resources. Timing uses the 2004 match and stops before dispatch because the large seed
already uses `e-102` for another series. The 2026 delivery test starts with an empty demo.

At 500 titles the first driver lost affirmative focus before confirming and completed 0/100. The
next tried to review while stale and completed 1/100. The first 5,000-title attempt hit the same
stale guard and completed 0/100. All three p95 values are infinite. The corrected driver waited for
**Current** and checked the visible choice. Each host run used a new session on its original seed
with the earlier review and request records still present.

Keep CPU headroom. In the separate
[milestone 2 pressure test](terminal-qualification.md#scheduling-and-storage), both persistent
readers timed out after 60 seconds on a cold 5,000-title 9p library with all four guest CPUs busy.
No command result changes that finding.

## Repeat the checks

Use the
[offline demo prerequisites and build commands](../how-to/terminal-demo.md#test-with-disposable-swamp-data)
to set `out`, `cache`, `artifacts` and `companion`. Use the pinned official Swamp, Deno and Node on
PATH. Install `libvterm`, the `libssh` development headers, a C compiler and OpenSSH. The launcher
checks binary hashes, creates a private temporary directory, disables networking and initializes a
new demo without pulling providers. Swamp can read its normal login locally. The launcher accepts no
catalog path.

```bash
python3 tests/terminal/check_episode.py
deno test --cached-only --frozen -A tests/requests_test.ts tests/terminal/commands_test.ts
for test in episode faults race 500 5000; do
  python3 tests/terminal/milestone3.py "$test" --reader "$companion" \
    --cache "$cache" --out "$out/$test"
done
python3 tests/terminal/check_episode.py "$out/episode/episode.cast" "$out/episode/run.log"
```

Each new output directory contains `run.log`. The episode run also writes the unedited
`episode.cast`. Use a fresh output directory for each repeat. The launcher removes the disposable
library on exit.

### Repeat the reference gate

Follow
[the appliance build and boot steps](../how-to/terminal-demo.md#measure-the-reference-appliance)
through `boot` with a new work directory. Run these probes in that shell. Each probe verifies the
image pins and starts a new offline library. The default reader stays pinned. Paged reads serve as a
comparison during setup.

```bash
for n in 500 5000; do
  "${vm[@]}" probe "$id" "$n" --intake > "$out/intake$n.log" 2> "$out/intake$n.err"
done
"${vm[@]}" stop "$id"
```

Read the final two JSON objects in each successful log for the confirmation samples and source
audit. Check the exit status as well. The driver prints partial timings even if the subsequent
request comparison fails.

## Disable intake and finish accepted work

In the disposable demo, stop the enabled broker and restart `tests/terminal/command_broker.py` from
the same private directory without `--enable`. Keep the read service running or restart it against
the same demo identity. The broker now accepts only `command.status`. Keep the command files and
Swamp history. Reattach with the same session name and check the request ID with **v**.

The recording driver performs this switch. It runs `bin/hoardarr library tick --dir control` and
`bin/hoardarr request run --dir control --id "$request_id"` in the isolated fixture, then checks the
receipt by key. Use only the existing accepted ID. An uncertain add calls for inspecting the saved
provider step, queue and delivery records before any recovery. Never issue a second add to
compensate for a missing acknowledgement.
