# Terminal qualification

All eight milestones have acceptance decisions. On December 22, 2026, the local Linux x86-64
candidate received **acceptance with exceptions**. A separate decision approved removing the
dashboard. The shipped interface uses a private terminal service.
[Open the terminal](terminal-access.md) or [upgrade an existing library](../migration.md).

These results identify the tested packages by digest. A later source checkout, a Git tag and an
enrolled production guest each have their own identity. Run the relevant checks again for a new
build and keep the [native commissioning record](qualification.md) with its installation.

## What passed and what remains open

The [final decision](../../tests/terminal/release/milestone8.json) records **19 passed checks, 15
failed checks and one untested check**. The review covered an installed demo, isolated Compose and
disposable native guests. It verified the installer, permissions, migration, interruption recovery,
saved requests, owner controls, and absence of the dashboard. The 15 completed read-only inventory
checks left the Swamp inventory digests unchanged.

- All **82** performance paths completed across **83** attempts. **34** met every limit and **48**
  missed at least one. Across 28 gates and 14 combinations of reader, size and runtime, **200 of
  392** measurements met the targets. **192** missed. Compared with the earlier approved result, 36
  previously passing measurements missed, including 18 in the demo, 12 in Compose and six in the
  guest. The recorded timings include interrupted attempts.
- The misses cover startup, presentation, latency under contention, resource use and transport. Keep
  the [original limits](terminal-design.md#performance-and-design-review) when comparing a later
  build. A completed action can still miss its timing target.
- The [six-person first-use study](../../tests/terminal/release/study.md) remains **untested**. No
  eligible participants took part. Scripted keyboard journeys and screen comparisons cannot measure
  how easily a new user finds an action.
- New automatic acquisition and paid inference default to off. The automatic write test covered a
  generated demo file on eligible local storage. Shared storage, including the guest's 9p mount,
  stays suggestion-only for new automatic grants. Keep existing limits, pauses, scopes and
  obligations through an upgrade.

## Decision history

| Stage                 | Evidence and scope                                                                                                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Terminal design    | [Approved screens and keyboard model](terminal-design.md). The Friday fixture tests the four opening frames.                                                                                                                       |
| 2. Shared reading     | [Read-only results](../../tests/terminal/milestone2.json.gz). Accepted with exceptions for first visible input, SSH frames under load and the optional paged reader. The original 39 passing and 15 failing paths remain recorded. |
| 3. Command recovery   | [Episode confirmation](terminal-commands.md). One request and one verified receipt after a lost response. Both guest intake p95 results missed their targets.                                                                      |
| 4. Library and queue  | [Library recovery](terminal-recovery.md). Synthetic delivery, copy checks, restart, preservation of pauses and archive recovery.                                                                                                   |
| 5. Hunting            | [Release comparison and reservations](terminal-hunting.md). The first-key misses and storage limits remain in scope.                                                                                                               |
| 6. Curator            | [Authenticated integration](terminal-curator.md#authenticated-integration-and-decision). The isolated demo covered explicit consent, bounded acquisition and delivery.                                                             |
| 7. Compatible package | [Accepted with exceptions](../../tests/terminal/release/milestone7.json). The review at the cutoff recorded 13 passes, seven failures and two untested checks. 32 of 82 performance paths completed.                               |
| Dashboard retirement  | [Separate GO decision](../../tests/terminal/release/retirement.json). The review checked owner routes, preserved effects, recovery and retained comparisons.                                                                       |
| 8. Terminal release   | [Accepted with exceptions](../../tests/terminal/release/milestone8.json). The final review covered the installer and all 82 performance paths.                                                                                     |

The [initial hold](../../tests/terminal/acceptance.json) and
[earlier reader baseline](../../tests/terminal/reader-baseline.json.gz) are historical records. The
two compressed archives reproduce the original JSON byte for byte when decompressed. The comparison
uses the original JSON digests. The first hold and individual failed trials remain visible even
where a later decision accepted an exception.

## Scheduling and storage

Keep CPU and memory available for the reader and writer. The reference guest had four vCPUs, 4 GiB
RAM, no swap and a durable 9p project. With 5,000 titles and all four CPUs occupied by competing
work, **both persistent readers timed out on all 30 cold starts each** at 60 seconds. Without that
contention neither timed out. At 500 titles neither timed out in either condition. Recovery after
the load stopped leaves the original timeout in the score.

If the terminal shows stale data, reduce competing work and wait for a fresh read. Inspect the
original operation key and saved result before repeating a command. A transfer reaching 100% does
not establish that its file reached the library. Check its receipt and hash. A free-space check
cannot reserve capacity against unrelated programs. See [storage](../explanation/storage.md) and
[recovery](../how-to/backup-and-recovery.md).

## Verify the evidence

For public checks, follow [the fixture guide](../how-to/terminal-demo.md) and
[the source checks](../../CONTRIBUTING.md#run-the-checks). To inspect the archived reader result and
replay the saved milestone 2 recording with libvterm, run these commands from the source root.

```sh
python3 tests/terminal/verify_results.py tests/terminal/reader-baseline.json.gz
python3 tests/terminal/check_shared.py tests/terminal/milestone2.cast --durable --panes
python3 -m unittest discover -s tests/terminal -p 'measurement_archive_test.py'
```

Running `verify_results.py` without an argument checks the exact milestone 2 runtime sources. It
rejects a later checkout. Use the archived sources for that check. The release comparison
independently checks the reader, size, profile and failed-trial details for each result.

The complete release review needs the matching private qualification directory, including both
evidence sets, decisions, digests, kit and recovery records. Keep the raw captures outside Git. With
those inputs available, set `candidate` to the directory containing `QUALIFICATION.json`, `release`
and `evidence`, then run the following command.

```sh
python3 tests/terminal/release_review.py "$candidate" --through milestone8
```

This verifies the existing decision chain. It cannot qualify changed binaries or grant permission to
deploy them. See [preparing a release](../how-to/release.md) for publication checks.
