# Local qualification of the owner board

Read the [owner walkthrough](../how-to/library-agent.md) for the two-part request and the
[interface reference](owner-board.md) for the route comparison, permission table and data model.
This rehearsal started from `8d7847c` on December 11, 2026. Checks continued on December 12 UTC. The
tests used fictional titles, temporary installations, local files and a separate DevVM inventory. It
left the running library, credentials, activation and backup choices alone.

For the comparison against this Astra worktree, see
[native board performance](astra-performance.md). The measurements here compare Astra with Night
Shift and use a different baseline.

## What the tests proved

| Journey                                  | Evidence and checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Choose one episode and lose the response | `tests/owner_demo_browser.cjs` chose the 2026 match for “Get Fixture S01E02”, dropped the HTTP response after acceptance and restarted the dispatcher. Replaying the choice produced one request, one target and one verified file. A second browser followed the original message to the matching receipt. The test checked the file digest and inspected the failed Swamp method reports for a changed answer and an obsolete revision.                                                                                                |
| Share an episode                         | The same demo saved the Friday rule while the series remained undecided. A through-finale follow later included that episode. Setting the finale rejected an older stop command. Stopping at the new revision kept all three targets. `tests/requests_test.ts` compared eight overlapping requests across air dates and a season boundary. A result that arrived after the owner set the finale added only episodes through the chosen number and changed the membership revision.                                                       |
| Review suggestions                       | The demo checked local, eligible and uncertain films, authority for each run, a replayed manual run, earlier editions, pause and resume. Pass, preview, cancel, undo and save left the instruction unchanged. A repeated Get produced one delivery. `tests/requests_test.ts` checked aliases, revoked and current permission, partial acceptance across a deadline, expired claims and a week without a curator. `tests/briefs_smoke.py` distinguishes an independently due Friday from a manual run.                                    |
| Keep partial files                       | `tests/owner_switch.ts` uses real journal and filesystem operations with a simulated downloader. It exits with status 83 after the alternate submission succeeds. A conflicting claim and a storage block halted recovery. With new switches disabled, the saved attempt finished with one detachment, one submission and one commit. The protected file keeps its inode and digest. The fourth episode has its own receipt. `tests/owner_recovery.cjs` checks four transfers before and during the switch and three after verification. |
| Resolve an episode                       | `tests/episode_review_smoke.py` let a different series progress, raced old choices against fresh evidence, linked the current match and checked the recorded resolution. The provider tests cover delayed retries, common source failures and reopening. The browser checks the exact incident link and its invalidation.                                                                                                                                                                                                                |
| Resume publication                       | `tests/owner_publication.py` injects a failure before commit and a separate failure during cleanup after commit in copies of the demo. Both runs inspect workflow and method reports before replay. Each retains one file and receipt and clears staging. Archive tests also stop processes around link and unlink. The browser checks an operator preview, same-size content drift, export, exact removal, retained history and deliberate reacquisition.                                                                               |
| Lose a dependency                        | `tests/owner_smoke.py` distinguishes lost storage from confirmed absence. Only the explicit recovery request restores the file. The socket and browser tests cover a lost stream, stale telemetry, a blocked VPN reading, wrong Host and Origin, conflicting command keys, hostile markup and untrusted suggestions. They exercise the application response to those observations.                                                                                                                                                       |
| Return to the library                    | `tests/owner_browser.cjs` and `tests/owner_races.cjs` check a decision above arrivals, one acknowledgement then four visible receipts, search outside the shelf, saved filters, Back and Forward, a late read, typed drafts, command search, chart gaps and keyboard focus. The recovery test starts empty, disconnects, populates the library and checks focus and text selection after reconnection.                                                                                                                                   |

The phone demo also reported a delivered movie as the wrong release. It checked the saved exclusion,
opened the separate removal preview and cancelled. The file still matched its original digest. The
request tests confirmed that removing the reported file keeps its receipt and excludes its release
from the next search. The control plan tests covered conflicting catalog claims, including hashes
that differ only in letter case, and both releases in an unfinished switch.

## Reproduce the local checks

The host used Deno 2.9.8, Swamp `20261105.030003.0-sha.363a1dad`, Python 3.14.10, Node 26.14.0,
Playwright 1.62.1, Chromium `159.0.8154.58`, axe-core 4.10.3 and `ffmpeg` 9.1. Use an authenticated
Swamp CLI. Put the test-only Node packages on `NODE_PATH` and point `CHROMIUM` at the local
executable. Playwright needs its `ffmpeg` tool for recording and the conversion uses `ffmpeg` on the
path. None of these browser test dependencies ship in the page. The Python tests include a Btrfs
device check. It ran on this host. Other filesystems skip it.

From the checkout root, use a fresh private directory for the baseline, fixtures and evidence. Run
the browser tests in sequence because they share loopback ports.

```sh
umask 077
Q=$(mktemp -d)
mkdir "$Q/old" "$Q/temporary"
git archive 8d7847c | tar -xf - -C "$Q/old"
export TMPDIR="$Q/temporary"
export HOARDARR_SWAMP="$(command -v swamp)"
deno task check
deno check cli/main.ts deploy/board/*.ts tests/owner*.ts
deno task test
deno task docs:setup
python3 -m unittest discover -s tests -p '*_test.py'
python3 tests/docs_links.py
deno task docs:lint:changed
```

The test run passed 339 Deno tests and 13 Python tests. Additional checks used `deno fmt --check` on
the changed files, `node --check` on each changed JavaScript entry, `git diff --check` and
`deno lint --rules-exclude=no-import-prefix,no-window,no-window-prefix,require-await` on the changed
TypeScript and JavaScript. Those exceptions allow the repository's pinned imports, browser globals
and asynchronous test doubles.

```sh
bash tests/swamp_smoke.sh
python3 tests/library_smoke.py
python3 tests/night_shift_smoke.py
python3 tests/requests_smoke.py
python3 tests/episode_coverage_smoke.py explicit
python3 tests/episode_coverage_smoke.py compact
python3 tests/episode_coverage_smoke.py queued
python3 tests/episode_review_smoke.py
python3 tests/briefs_smoke.py
python3 tests/archive_smoke.py
python3 tests/owner_smoke.py
python3 tests/owner_upgrade.py "$Q/old"
python3 tests/owner_publication.py before after
node tests/owner_demo_browser.cjs "$Q/demoFinale" --extended --feedback --custody --local
node tests/owner_recovery.cjs "$Q/recoveryFinal"
node tests/owner_races.cjs "$Q/racesFinal"
node tests/owner_accessibility.cjs "$Q/axe10"
node tests/owner_metrics.cjs "$Q/old/deploy/board" "$Q/metrics17" 7
RECORD=1 node tests/owner_browser.cjs "$Q/recordings"
```

Keep the output private. A failed workflow or method needs its report before another attempt. Use
`swamp report get @swamp/workflow-summary --workflow media --json` in the affected demo for a media
failure, or `swamp report get @swamp/method-summary --model requests --json` for a request method.
Substitute the actual workflow or behavior name.

A termination signal interrupted a combined smoke run during the destination conflict. Only the
preceding runs had complete summaries. The recorded process had exited. No writer remained, and the
only stale media run matched the lease. In that disposable demo, `swamp run doctor` confirmed the
stale record before `swamp run doctor --fix`. Running `bin/hoardarr recover --dir "$DEMO" --json`
from the checkout released the matching owner. The original test continued through the conflict and
retry. A fresh demo also passed the full script. In the interrupted demo, history still showed the
observation step as running. The board now compares that exact ID with
`swamp run history --active --json` and shows unconfirmed activity. For a native guest use the
[operator procedure](../how-to/backup-and-recovery.md#recover-an-interrupted-run).

## Upgrade rehearsal

The compatible update keeps the current datastore. The rehearsal also exported a separate copy,
imported it into a new generation and verified the preserved records. One demo included removal and
reacquisition. It verified 796 records, two hashed files, three deliveries and two requests. A
second demo included an active episode with a 45% partial, overlapping requests, a Friday schedule
and a pending question. Its export covered 757 records including three library files and one staging
file with content hashes. The test interrupted an application transaction after the first asset
write, waited for the process to exit with status 88 and recovered its journal before applying the
replacement.

After `apply --no-pull`, every record key and identifier matched. The only changed values were eight
behavior definitions for the two catalogs, fixture, brief research, archives, pipeline, requests and
request metadata. The test compared the active queue, partial hash, admission, schedule, search and
submission budgets, switch policy, accepted membership and revisions. It also checked the unanswered
question and Friday cadence. It left the original generation active.

## Browser measurements

`tests/owner_metrics.cjs` opens fresh Chromium contexts on loopback. The two fixtures contain 117 or
4,999 movies, four transfers from one series, 25 unread arrivals and one episode decision. This
gives the old catalog 118 or 5,000 groups. Each pair uses the same generated titles, progress and
receipts. The previous scripts run against a local reproduction of the old HTTP responses. An
unchanged revision omits the repeated readings. The new scripts use the board handler with in-memory
sources. Both sides start with data ready. These timings exclude cold Swamp calls, remote providers,
tunnels and devices on a slow connection.

The test alternated which version ran first and took the median of seven pairs per size and
viewport. An independent offline demo ran on the same host during this comparison. Usable time ends
one animation frame after the document contains the decision title, arrivals and 75% reading. The
decision can still be below the fold. The request tally includes subscriptions and assets through
the following 500 ms. Body sizes count decoded bytes and exclude event streams. Update time runs
from the live event in the page until the frame after the 81% reading appears. Shift sums layout
changes before interaction, excluding recent input. Values use the earlier version first in each
cell.

| Groups | Viewport   | Usable (ms)   | Bytes               | Requests | Update (ms)  | Shift    |
| ------ | ---------- | ------------- | ------------------- | -------- | ------------ | -------- |
| 118    | 1440 × 900 | 90.1 → 71.9   | 359,096 → 215,740   | 24 → 13  | 146.2 → 92.0 | 0.64 → 0 |
| 118    | 390 × 844  | 88.1 → 76.2   | 359,096 → 215,740   | 24 → 13  | 143.6 → 94.9 | 0 → 0    |
| 5,000  | 1440 × 900 | 118.9 → 109.6 | 2,132,616 → 215,741 | 24 → 13  | 146.5 → 91.2 | 0.64 → 0 |
| 5,000  | 390 × 844  | 117.2 → 111.6 | 2,132,616 → 215,741 | 24 → 13  | 145.7 → 93.1 | 0 → 0    |

Each version asked for one decision and sent zero operation commands on load. At phone width, the
question title moved from 2,671 to 393 CSS pixels from the top. The new **Review** button starts
at 468. At both widths, opening the decision and confirming a choice took three actions, down from
four. Each version sent one command. The replacement also replays a dropped command response without
a second effect.

Each pair used fresh servers and separate browser contexts. An earlier build took 119 ms on the
large desktop fixture against 110 ms for the old client. Catalog validation delayed the script
response. The server now sends the script first and shares read-only work across tabs. The browser
loads the main modules in parallel. It requests three chart scripts and two stylesheets when Stats
opens. The server still has to inspect the catalog when it changes. On the large phone fixture, the
median usable time changed from 117.2 ms to 111.6 ms. The next update reached the screen 52.6 ms
sooner. The initial responses used about 90% fewer bytes. Individual timings varied. The raw
observations and first screenshots are in `metrics17/measurements.json` and `metrics17/`.

A separate visit included Swamp reads on a populated demo with a new board process for each
viewport. Today appeared in 1,338 ms on the phone and 1,328 ms on desktop. The phone made one
`owner.read` call and the desktop made two `owner.read` calls. All data versions and workflow run
IDs and states in Swamp matched before and after both visits. These single observations include CLI
startup and a smaller catalog than the performance fixtures.

`tests/owner_races.cjs` also holds a catalog check open across a reload. The test requires Today to
appear with the previous reading and its age before it releases the check. It verifies that the
focused decision stays in place when the check finishes. `tests/owner_http_test.ts` covers two
returning tabs, a first visit with no reading yet and a write that invalidates the previous result.

## Private recordings and access checks

`tests/owner_browser.cjs` uses touch at widths 320, 390 and 820 and a desktop pointer at 1440. The
two private walkthroughs use 390 × 844 and 1440 × 900. Each includes the question, confirmation,
protected transfer, manifest, removal review, discovery preview, stats and diagnostics. The fixture
simulates command effects. The separate demo checks the real writers. The evidence directory
includes stills for all four widths. With 83 receipts for one title, the test opened an older
manifest outside the history page, checked an unavailable link and selected the newest receipt from
page two. It checked the exact acknowledgements after each visit. The chart test switched ranges
seven times. Two new ranges each required one fetch. Five return visits reused those readings. Keep
those files and the source recordings off the public site and out of version control.

`tests/owner_accessibility.cjs` runs axe, examines the accessible tree and checks focus, clipping,
tab order, contrast and keyboard actions. It tests both Night and Print with reduced motion. A
temporary Chromium extension sets real 200% zoom at 1440 × 900. A shorter phone viewport simulates a
software keyboard. The 56 checks cover the main views, long untrusted evidence and command controls.
The checks include placeholder contrast and control boundaries. Delaying chart code and interrupting
a stylesheet request also tested navigation and reload after failure. These checks cannot establish
how every screen reader speaks the page or how a physical phone keyboard behaves.

## Check the package and image

Use [the native build procedure](../how-to/native-devvm.md#4-build-and-register-the-layer) with the
pinned Ubuntu image and a separate inventory. This run reused a checked public export and the pinned
artifacts from a previous local build. `prepare-layer.py` verifies the package and runtime digests.
`LAYER` below is its new output directory. The host package harness verifies the manifest and uses
private copies of the application and dependency cache with the packaged tools. It runs the demo
with synthetic providers. The browser still runs on the host.

```sh
python3 deploy/devvm/prepare-layer.py \
  --public-export "$PUBLIC_EXPORT" --artifacts "$ARTIFACTS" --output "$LAYER" \
  --bundle-url http://host.lima.internal:18765/runtime.tar.gz
RECORD=1 bash tests/owner_package.sh "$LAYER" "$Q/boardProof" browser recovery races accessibility
bash tests/owner_package.sh "$LAYER" "$Q/boardSmoke" smoke
bash tests/owner_package.sh "$LAYER" "$Q/boardDemo" demo
for screen in phone desktop
do
  movie="$Q/boardProof/browser/$screen.mp4"
  ffprobe -v error -show_entries stream=codec_name,width,height,nb_frames,duration "$movie"
  ffmpeg -v error -i "$movie" -f null -
  ffmpeg -v error -i "$movie" -vf 'fps=1/2,scale=240:-2,tile=5x5' -frames:v 1 \
    "$Q/boardProof/browser/$screen-frames.jpg"
done
```

Register the script and policy under the same **new** layer name in the isolated inventory. Serve
only the checked archive on loopback for the build. Use a short, new absolute path for `PROJECT`.
`PLAYWRIGHT_ROOT` contains the test-only `playwright` package. Copy the tests into the shared
project before starting the disposable guest.

```sh
install -m 700 "$LAYER/hoardarr.sh" "$XDG_CONFIG_HOME/devvm/layers/hoardarr-astra-board.sh"
install -m 600 "$LAYER/hoardarr.policy" "$XDG_CONFIG_HOME/devvm/layers/hoardarr-astra-board.policy"
devvm build hoardarr-astra-board --no-input
mkdir -m 700 "$PROJECT" "$PROJECT/tests"
cp tests/{native_config.ts,stats_browser.js,stats_timing.js,owner_image.sh,owner_socket.py,owner_server.ts,owner_fixture.ts,owner_browser.cjs,owner_switch.ts,owner_recovery.cjs} "$PROJECT/tests/"
tar -C "$PLAYWRIGHT_ROOT" -cf "$PROJECT/playwright.tar" playwright
cd "$PROJECT"
devvm --layers hoardarr-astra-board --tools none --agents none --network none --ports none \
  --cpus 4 --memory 4 --no-git-protect --no-input
```

In the guest, run `TEST_PRIVATE_SOCKET=1 bash tests/owner_image.sh` from the shared project as its
unprivileged owner. It checks the hashes and permissions of the installed application, generates
units in a temporary directory, runs `systemd-analyze verify` and exercises the board and
interrupted switch with the installed browser. The optional socket test uses `sudo -n systemd-run`
in that guest to give an unprivileged process its own network and temporary `/run` directory. It
launches the installed service entry with the Deno permissions from the generated unit. It uses a
private test home because the guest has no enrolled identity. It checks both socket permissions,
identical asset bytes, the workflow reference, forbidden roles and origins, and the response to a
missing catalog. Use `exit` and verify the disposable VM name and folder with `devvm ls` before
`devvm stop` on the host.

The network-isolated run used DevVM `0.1.1-rc.3`, Deno 2.9.8, Node 22.21.1, Swamp
`20261105.030003.0-sha.363a1dad.hoardarr.1` and Chromium `160.0.8195.19`. It checked 23 units. The
client supplies fonts for characters outside the bundled display faces. The minimal guest displayed
boxes for the two Chinese characters in `白夜`. For a second check, the browser used a temporary
font configuration with Noto Sans CJK. With `TEST_CLIENT_FONT="Noto Sans CJK"` set for
`tests/owner_browser.cjs`, Chromium reported two glyphs from that family and rendered the title
correctly. The board draws the arrow for opening a record in CSS so it works even on the minimal
client. The application makes no external font requests.

### Fresh provisioning and scheduled work

A separate fresh qualification rehearsal with `umask 077` exposed a permission failure before the
service user could enter the checkout. The new image grants the service group traversal of the new
root-owned parent and writes the public identity with mode 644. The rebuilt guest reached
`swamp repo init`. It stopped with `auth_gate_blocked` and `no_credential`. Admissions remained
closed. The observation sockets and guard ran while both media services stayed inactive.

The next rehearsal used a new disposable project and guest with a short-lived, read-only
[Swamp credential](../how-to/native-devvm.md#5-provision-a-qualification-guest). Provisioning
succeeded. All four scheduled workflows passed validation with admissions closed. If provisioning
stops after it creates an identity, start with a new project and guest. Never repeat `fresh` over
that identity.

In separate demo projects inside the isolated guest, both manual and scheduled runs stopped seeding,
detached the transfer, verified the delivered file and cleared staging. Both released their leases.
The test harness removed the temporary account file and revoked the credentials. These checks used
synthetic providers. They didn't exercise a live curator or downloader, network faults on the
running installation, a physical host reboot or a full restore.

## Release and recovery

These steps require separate operator authorization. Record the active generation, installation ID,
runtime manifest, selected backup scope, schedule, admissions and service states before maintenance.

1. Prepare and register the release layer using the [build guide](../how-to/native-devvm.md). In the
   [selected inventory](../how-to/devvm-cli.md), check `devvm ls` and `devvm images`. Use
   `devvm rebuild hoardarr` for the registered layer. Qualify the exact build on a disposable
   installation. Retain the previous archive and matching recovery material.
2. [Pause the installation](../how-to/operate-native.md#pause-for-maintenance) with
   `sudo hoardarr-operator inhibit --reason "Owner board update"`. Check
   `sudo hoardarr-operator status`, wait for a null lease, stop both media services and verify they
   report inactive. Preserve the operator's backup choice. Stop the credential writers and
   [export the recovery capsule](../how-to/backup-and-recovery.md#rebuild-the-guest).
3. In the verified host project run `devvm update`. Restore the same identity with
   `sudo hoardarr-rehydrate --source /PRIVATE/GUEST/RECOVERY`, then run
   `sudo hoardarr-provision rebuild --project /ABSOLUTE/SHARED/PROJECT` in the new guest. Follow the
   capsule procedure for decryption, transfer and cleanup. Keep the private key on the host.
   Preserve the selected generation and its journals.
4. Verify the installed manifest, mounts, identities, workflow validation and shared tools. Complete
   the applicable [qualification and commissioning checks](qualification.md). Use only the scope the
   operator approved. [Refresh enrollment](../how-to/native-devvm.md#native-pi-and-shared-tools)
   against the new bundle. Run `sudo hoardarr-operator apply --no-pull` with admissions closed.
   Compare the queue, partials, receipts, scopes, pending decisions and settings.
5. Run `sudo hoardarr-operator doctor`. Follow the
   [resume procedure](../how-to/operate-native.md#resume-after-vm-maintenance) only for work that
   was active and authorized. Preserve deliberate pauses. Verify `native-check`, `status` and a
   fresh owner read. Reload old tabs and check a known receipt.

Stop on any mismatch. Inspect the failed Swamp report, confirm that writers have stopped and
[recover the correct owner](../how-to/backup-and-recovery.md#recover-an-interrupted-run). Use
`recover-apply --journal PATH` for a configuration transaction. Keep admissions closed through
verification. An image update doesn't require a generation change. If a separate migration is in
progress, [verify the generation](../how-to/library-agent.md#select-a-migrated-generation) before
activation. After new writes, recover forward from that generation and its journals. Restoring an
earlier image alone can't undo an external effect or a library write. Once an owner has set a finale
on an existing follow, keep a reader that understands the saved boundary. An earlier writer could
resume adding episodes past the chosen number.
