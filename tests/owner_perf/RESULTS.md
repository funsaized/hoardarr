# Astra local performance measurements

## Release checkpoint

The release passed all 84 limits in the startup, warm read, navigation with current data and strict
read comparison. The [measurement table](comparison.csv) includes 12 additional observations without
a limit. It lists sample counts, errors, p50, p95, p99, worst times and individual startup trials.
All times below are p95 milliseconds, with 100 inputs per cell.

| Operation                      | Astra 500 | Release 500 | Astra 5,000 | Release 5,000 |
| ------------------------------ | --------: | ----------: | ----------: | ------------: |
| Today, desktop, usable         |      61.9 |        58.8 |        76.4 |          68.5 |
| Today, phone, usable           |      62.8 |        60.9 |        74.2 |          66.7 |
| Library shelf, HTTP            |     3.733 |       2.469 |      13.346 |         3.202 |
| Search, HTTP                   |     4.289 |       2.101 |      17.936 |         4.443 |
| Latest receipt, warm HTTP      |     4.840 |       3.498 |      14.467 |         4.966 |
| Strict read after expiry, HTTP |    Failed |       5.994 |      Failed |         7.025 |

Frozen Astra returned expired evidence on 17 of 100 strict reads at 500 titles and 78 of 100 at
5,000. All 200 release responses passed the freshness check. The strict test times an HTTP request
when a check is due. It includes any wait for a new observation. Background work before the request
has a separate cost.

The full performance suite remains incomplete. The scoped report records `qualified: false`. The
release checkpoint excludes the full ten-minute returns, 30-minute viewer runs, writer and transfer
combinations, fault and race scenarios, and four-tab tests with the full backlog. The observations
below identify earlier builds and individual regressions separately. They do not fill gaps in the
comparison.

## Reproduce the comparison

From this checkout on the qualification host, with permission to use the signed Swamp login for the
offline guests, run

```sh
source dist/astra-perf/env && python3 tests/owner_perf/qualify.py --offline-login
```

For the release comparison alone, append
`--stage start --stage warm --stage protected --stage strict` to the command. The runner prints a
new private output directory. Keep the frozen inputs, timings and reports private. See
[native board performance](../../docs/reference/astra-performance.md) for prerequisites, checkpoint
recovery and the separate release procedure. This run grants no release approval.

The baseline is the 340-file working copy of Astra, including untracked files. A checkout of
`8d7847c` would measure Night Shift. Packaging the frozen working copy reproduced the `a1425874720d`
bundle manifest from the original observation. An independent offline build reproduced both runtime
archives byte for byte.

| Input                     | SHA-256                                                            |
| ------------------------- | ------------------------------------------------------------------ |
| Frozen input manifest     | `ecae58eb917b15d033e6d3e194aa4c0f41df8341ff9884026bd88cd4e6a4022b` |
| Astra bundle manifest     | `a1425874720d4849be48df919228f80ea72b930c2ec1f20e0ef1bae4672576a0` |
| Candidate bundle manifest | `dfddd5626ec2ad264f3f3157e8ae6fd1d179486299ddeae28c1e155c4ac4de5c` |
| Astra with Swamp `.1`     | `fee7c00c9494ec305eb1af11c006c246de138987e8e5fac34d1861b331b3b6c8` |
| Candidate with Swamp `.2` | `af7fc47d3b28dc990f6b08840ee81656401fbfafd9d176a250a6ab69dd130425` |

The first release scan found generated Deno files named after the build host's source directory. The
export and layer builders now keep the downloaded dependencies and exclude files that depend on
local paths. The builders normalize ownership, modes and timestamps in the archive. Building from a
separate clean source tree and recompiling the patched Swamp binary both reproduced the candidate
digest above. Earlier builds remain useful for diagnosing failures. Only runs of the archive above
count toward the release gates.

DevVM 0.1.1-rc.3 ran each appliance with four CPUs, 4 GiB of memory and a persistent 9p project. The
host used Chromium 159.0.8154.58, Playwright 1.62.1, Node 22.21.1 and Deno 2.9.8. The paired
fixtures used seed 1473121 and the same starting time. Swamp writers created all fictional data. The
separate image smoke checks used each version's own browser assertions. The timed cases used the
shared driver outside the guest.

In the full protocol, the blocked stream and throttled tests use a separate pair of fresh
installations so their 400 saves cannot change the healthy workloads. Strict reads establish
readiness before timing new contexts. The driver allows ten seconds for an adverse Today visit, two
seconds for ordinary navigation, five seconds for a throttled or optional route and 40 seconds for a
transfer change. A timeout counts as a failure. The driver reports host pressure and browser
milestones separately. It never deducts them from a result.

On the primary pair, each appliance opens one unread receipt, then revisits that exact manifest
without writing another mark. The candidate has a second test after the adverse workloads. In a
healthy browser it opens 100 different unread receipts per device. Every click must show the
selected files, verification time and both hashes. After the reply, an independent Swamp process
must find exactly the expected set of marks, each at version one. The test times the complete wait
from the trusted input to the reply. It never counts record creation as acceptance.

The full command alternates the order of the two appliances. For this run, the long series also ran
in parallel on separate guests. A host interruption split the 500-title desktop reference saves into
groups of 60 and 40. The independent count matched all 60 recorded writes before the series resumed
at the next scheduled input. Both groups kept their timeouts. No request was resent to fill a
missing sample.

On an earlier development build, the host stopped both setup controllers during fixture creation.
The independent writers in each guest kept running. After verifying the same image and installation,
I waited for the five writer totals and checked every resource ID through Swamp. I resumed the
comparison without repeating the writes. A later interruption split the five 500-title desktop
traffic visits into groups of one and four. Each visit used a fresh browser context and a full ten
seconds of additional traffic measurement.

Another interruption occurred during the throttled desktop series at 5,000 titles. The first 60
complete reference trials included 628 timeouts. The next six actions belong to an unfinished trial.
They remain in the private record. None timed out. A separate Swamp count confirmed that the fixture
had no pending conversations. The driver resumed from the next random selection after the 60
complete trials.

On the same reference, the controller stopped after 85 desktop transfer changes with the event
stream blocked. All 85 produced a result. I kept them in the diagnostic record and ran a full,
uninterrupted series of 100 changes for the comparison. Two idle runs also finished early by the
guest clock. The one-viewer run was 25 ms short of 30 minutes and the four-viewer run was 29 ms
short. I repeated both. A host tunnel closed during the second four-viewer test, so I repeated it
again with a dedicated tunnel. The two uninterrupted guest observations lasted 1,800.11 and 1,800.08
seconds. The raw record includes the shorter observations and the disconnected run.

On the 500-title reference, the first visit to an unread receipt timed out with no mark. A second
visit showed the files after 5,196 ms. The writer reported success and Swamp confirmed one mark at
version one, but the page still hadn't confirmed the new unread count after 90 seconds. Both visits
count as failures. The driver now keeps checking for a late mark after the first timeout. It
preserves the missed deadline and never issues another write while it waits.

On the 5,000-title reference, the file view first appeared after 28.64 seconds. The visit missed the
five-second deadline and the driver still lacked confirmation at 300 seconds. Swamp found one mark
for that receipt. This establishes the effect of the click but leaves the time to a successful reply
unknown. The comparison records the timeout.

One phone trial on the 500-title reference exposed a measurement error. On the previous-page action,
the catalog expired between two checks while the driver was preparing the input. The page appeared
after 62 ms, but the reading was still out of date at the two-second limit. That attempt remains a
timeout in the original series.

The extra warm comparison now checks for at least 250 ms of remaining validity before it dispatches
an input. It records freshness again at the trusted browser event. Both checks must pass. The timer
still starts at that event. If the reading expires during the interaction, the wait for a current
frame counts. The ordinary navigation series has no such margin.

One earlier phone transfer on the 500-title appliance produced an impossible observation-to-paint
time of −62.8 ms. Between successive samples, the offset from guest to host time dropped from 100.4
ms to 0.5 ms. I kept the failed sample and changed how the harness measures across clocks.

The new transfer and write trials check the clocks both before and after the change. Each check uses
the shortest of 12 round trips and keeps half that round trip as uncertainty. For the time from a
guest event to paint, the driver uses the earliest event time consistent with the two checks. For
the time from input to commit, it uses the latest. The checks run outside the timed interaction. The
report verifies both calculations and requires a frame in every tab after the latest possible commit
and before the next change. Some earlier Astra and development runs used a single clock check. Time
from click to reply always uses the host clock.

The harness measures idle use before the four-tab workload. That workload adds a note roughly every
36 seconds, regardless of how many pages the browser has opened. A slower run therefore accumulates
more notes. Independent Swamp counts must match across the pair for each idle run and at the start
of the first active run. For every active run, the final count must equal the starting count plus
one entry per successful job.

Sometimes a timeout on Astra leaves no button for the next action. The driver keeps the failed
action in its distribution. For a reference navigation or read-only file test it can append up to
20% more visits to reach the required number of actual inputs. Every new visit counts. This rule
never allows a second attempt to write the same command.

The first reference four-tab desktop run at 500 titles exposed this problem. In one tab, the second
selection of a title timed out. The test tried to open Library before the new document could finish
loading, then reloaded again. Of 1,000 Library attempts, 167 failed in that loop. Some later actions
had only 832 inputs. After logging a failure, the driver now waits for the new document to show
Today before issuing the next input.

I kept that entire run and added a second desktop block of 200 journeys per tab, starting at the
next selection in the same random sequence. Swamp counted 830 notes before the first block, 859
between blocks and 881 after the second. Those counts match all 51 scheduled writes. Every action
now has at least 1,632 measured inputs. Both blocks retain every timeout. The report checks change
delivery in each block separately.

The in-process comparison passed 3,105 checks. It covers filter and sort combinations, Unicode
search, pinned items, alternate transfers, roles, storage loss and stale inputs. One series changed
the inbox and receipt marks 12 times while retaining each generation. Reading those generations in
reverse still produced the same results as frozen Astra. A separate test advanced the clock through
UTC midnight with no catalog write. The episode card and the season count changed together.

### Regression checks

`deno task check` and `deno task test` passed, with 365 tests. I also checked the CLI, board
service, workers and test entry points with Deno, checked the browser scripts with Node and ran 44
Python tests. The documentation checks covered local links in 41 files.

The release package verified 9,341 files. The browser suite exercised widths of 320, 390, 820 and
1,440 pixels. Each decision produced one effect. Stats kept focus and its chart across a refresh and
used no extra fetches to switch between warm ranges. I reviewed the phone and desktop recordings.
The recovery tests covered VPN and volume failures, an incident, an empty catalog, arrivals and
initial load. The two race tests each recorded one write and one stream.

All 56 accessibility checks passed. They include light and dark views, keyboard operation, reduced
motion and reflow at 200% Chromium zoom. At that zoom the 1,440 × 900 window had a verified 720 ×
450 content area.

The release image also passed a migration from frozen Astra. I forced an exit during the asset
update and checked that recovery restored the old assets. The complete replay retained 757 records
across eight groups, including 554 Swamp resources, 19 behavior identities and eight workflows.
Three library files and the shared partial file kept their hashes. Admission, limits, schedule and
switch policy matched. The separate Night Shift upgrade passed as well.

Two manual and two scheduled synthetic media runs finished without a failed step. Both paths reached
the stopped seed state, detached the transfer, delivered the same verified bytes and cleared staging
and the lease. I checked the Swamp workflow reports and scheduled triggers.

### Browser comparison with Night Shift

The older `tests/owner_metrics.cjs` comparison starts with data ready. All 34 archived board files
matched `8d7847c`. The check ran seven times for each combination of the two clients, two library
sizes and two screen widths. On the larger fixture, median transfer size fell from 2,132,616 to
224,966 bytes and requests fell from 24 to 13 on each device. The appliance results below measure
the additional change since Astra.

## Startup on the mounted library

These are the slowest times in milliseconds from service start through a verified frame. Each
combination of device, library size and startup mode had five independent trials. The cold gate
compares each candidate trial with its matching reference trial. The remaining two gates apply to
each restart. Current content requires the expected decision, arrivals and transfers plus usable
controls.

| Startup measurement        | Width | Astra 500 | Candidate 500 | Astra 5,000 | Candidate 5,000 |      Target | Result |
| -------------------------- | ----: | --------: | ------------: | ----------: | --------------: | ----------: | ------ |
| Cold rebuild               | 1,440 |    27,385 |         3,002 |    181,436* |          11,596 | 3× or 3,000 | Pass   |
| Cold rebuild               |   390 |    27,818 |         2,953 |    172,920* |          11,401 | 3× or 3,000 | Pass   |
| Restart to prior content   | 1,440 |    33,435 |           367 |    177,309* |             615 |       1,000 | Pass   |
| Restart to prior content   |   390 |    28,400 |           374 |    174,596* |             635 |       1,000 | Pass   |
| Restart to current content | 1,440 |    33,435 |         1,734 |    179,074* |           1,802 |       3,000 | Pass   |
| Restart to current content |   390 |    28,400 |         1,787 |    176,470* |           1,793 |       3,000 | Pass   |

Each starred measurement includes a client timeout. All 20 reference starts at 5,000 titles had one.
They count as failures. The table shows when the automatic retry finally displayed the right
content. Those times give a lower bound on the improvement. The smallest cold speedup across pairs
was 8.26× at 500 titles and 14.54× at 5,000. No candidate startup timed out.

On the slowest 5,000-title phone restart, the service socket opened at 187 ms. Chromium first
painted at 242 ms. The first board reading arrived at 605 ms and the prior content appeared at 635
ms. The worker finished restoring individual records at 870 ms. Swamp completed its inventory at
1,647 ms and the worker finished reconciliation at 1,670 ms. Policy checks finished at 1,729 ms. The
browser received the confirmed view at 1,772 ms. The usable frame followed at 1,793 ms. Several of
these operations ran in parallel.

## Where the time went

On the 5,000-title appliance, frozen Astra's projection returned 13,322 rows on three pages. The two
complete calls took 164.22 and 157.88 seconds. Decoding the replies in the caller took 35 and 25
**milliseconds**. A metadata inventory of all 13,323 resources took 2.75 and 2.72 seconds. Even a
query restricted to the movie model and spec took 51.59 and 52.28 seconds when it opened the
matching records. Reading just that slice of metadata took 0.92 and 0.94 seconds.

The cost came primarily from repeatedly opening and projecting records on the mounted datastore. The
board now asks a local Swamp session for the complete inventory, opens changed records and confirms
their identities before publication. The worker can reuse validated records across a retry. A
transfer tick updates the live reading separately. In the frozen invalidation test the second change
discarded the first scan and forced a second full read.

The bundled `swamp data query --server` client resolves server credentials and sends each request
and cursor separately. It offers no snapshot spanning those requests. The appliance instead uses
`swamp data query --session --json` over private pipes. The session runs inside the local read
context and only supports the pinned filesystem datastore. No additional listener or operator
credential is needed.

Here are both source trials in milliseconds on the 5,000-title fixture. Each CLI measurement
includes all its child processes. Both session trials use the same Swamp process. Only the first
empty query includes its startup. The empty query evaluates a false predicate and can still scan
metadata.

| Operation      |         Astra CLI |   Candidate CLI | Candidate session |
| -------------- | ----------------: | --------------: | ----------------: |
| Empty query    |       1,044 / 960 |   1,745 / 1,152 |       1,245 / 259 |
| Old projection | 164,216 / 157,882 | 40,388 / 42,882 |   40,400 / 35,883 |
| Full metadata  |     2,746 / 2,722 |   3,149 / 3,724 |         576 / 424 |
| Movie metadata |         919 / 939 |   1,024 / 1,223 |         151 / 165 |
| One body       |         867 / 850 |     995 / 1,106 |         138 / 128 |
| 250 bodies     |     3,496 / 3,513 |   1,702 / 1,915 |         303 / 304 |

Starting a fresh candidate process to read a single record was slower in both trials. Even inside
the running session, the old projection still took about 40 seconds. The new scan selects resources
by metadata and evaluates those attribute conditions in the projection. This lets Swamp open records
concurrently on the first pass. The worker then compares metadata and requests only the bodies it
needs.

On the 500-title fixture, frozen Astra read 1,890 matching records on one page. Swamp spent 18.11
and 27.28 seconds in the child process. Decoding 1,118,697 bytes took about 5 ms each time. Asking a
fresh Swamp process for a single record still took 893 and 934 ms. The candidate session took 81 and
60 ms to list all 1,891 versions, 49 and 39 ms to open one record, and 181 and 173 ms to open 250
records. Running the old projection in that session took 5.22 and 5.05 seconds.

## Failed runs that changed the design

### Returning to Today

In the first parallel run of archive
`bae33fb41bdbba3b9f3d8af319b6888fd9b0af21cfde205ecd88fe691b4bf309`, the ready Today comparison
failed on the smaller library. Each device made 100 visits in fresh contexts. On desktop, p95 rose
from 67.9 ms to 92.9 ms against an 87.9 ms limit. On the phone it rose from 75.5 ms to 119.8 ms
against 95.5 ms. All 200 visits reached the correct state. At 5,000 titles the same cases passed at
64.7 ms and 66.6 ms.

The phone's first board reading at 500 titles arrived at 80.7 ms p95, up from 47.0 ms. Chromium
reached `DOMContentLoaded` at 61.1 ms p95, up from 32.2 ms. The server spent 7.07 ms p95 on the
requested reading, including 3.13 ms on the view and 0.23 ms on serialization. These percentiles
describe different stages and need not come from the same visit.

Machine-wide CPU stalls during those phone visits reached 21.06 ms p95 on the candidate and 2.13 ms
on the reference. The parallel run overlapped the candidate's 5,000-title source tests. The
reference measurements took place earlier. A host stall can affect many processes. These timings
cannot identify which work caused the difference. All times include the full wait.

To check the rendering cost, I started each revision's loopback fixture server with the catalog in
memory. Both served the same fictional data. Each pair of visits used two fresh Chromium contexts.
The next pair reversed the order. After two warmups per group, all 800 timed visits showed the
decision, 25 arrivals, live progress and usable controls in consecutive frames. The smaller case had
499 movies and four transfers. The larger one had 4,999 movies and four transfers.

| Device  | Smaller, p95 ms | Larger, p95 ms |
| ------- | --------------: | -------------: |
| Desktop |     60.2 → 58.7 |    64.3 → 61.1 |
| Phone   |     61.4 → 60.1 |    63.4 → 60.1 |

The regression did not recur on loopback. That test excludes the appliance and cannot qualify it. On
the qualification host, `bash "$Q/client12" rendercheck 100` reproduces this diagnostic after
loading the private environment. Choose a new output name for subsequent runs. The driver has
SHA-256 `88d6171419cb94c8766e6f1e4708c679a72848c9a6f93792291ebe1737c57c08`.

On both devices the first build transferred 234,220 bytes at 500 titles and 234,223 at 5,000 at p95.
That is about 9.4 KB more than Astra. Both versions made 14 requests at p95. In five separate visits
per device, the candidate transferred at most 244,026 bytes in 15 requests through another ten
seconds of idle. The median additional traffic was 608 bytes and zero requests on the smaller
fixture. On the larger one, the desktop median was 1,219 bytes and zero requests and the phone
median was 9,679 bytes and one request.

A second development build and the release image repeated all four independent Today series. The
[first comparison](parallel-earlier.csv), [second comparison](parallel.csv) and
[release comparison](parallel-release.csv) include the worst visits and all errors. The two guests
worked independently. In the separate alternating comparison each pair of cases ran in succession.

The table shows p95 milliseconds to a usable Today in a new browser context.

| Titles | Width | Astra | First build | Second build | Release | Limit | Release result |
| -----: | ----: | ----: | ----------: | -----------: | ------: | ----: | -------------- |
|    500 | 1,440 |  67.9 |        92.9 |           73 |    60.8 |  87.9 | Pass           |
|    500 |   390 |  75.5 |       119.8 |           79 |    60.4 |  95.5 | Pass           |
|  5,000 | 1,440 |  72.2 |        64.7 |         64.3 |    59.7 |  92.2 | Pass           |
|  5,000 |   390 |  78.3 |        66.6 |         75.7 |    60.5 |  98.3 | Pass           |

On the release image, a new browser transferred 234,492 bytes at 500 titles and 234,495 at 5,000 at
p95. Both devices still made 14 requests at p95. In five separate visits per device and size, the
highest total through ten more seconds of idle was 253,369 bytes in 16 requests. The medians for
extra traffic were 10,287 and 9,676 bytes on the smaller library and 10,290 and 1,219 bytes on the
larger one, in desktop and phone order. The median was one additional request except on the
5,000-title phone, where it was zero.

### Saved-state startup

Archive `31853c5f6dc7168077d404d0e917a0dfad3113d8067a172e9fa235aaaf169263` missed one of ten
saved-state restarts at 5,000 titles. In the last phone trial the socket was ready at 232 ms. The
browser painted at 291 ms, but the first board reading arrived at 1,018 ms. The correct historical
content appeared at 1,053 ms against a limit of 1,000 ms. Current controls were available at 2,909
ms.

In that trial restoring the private file took 561 ms. Rebuilding joins took 102 ms and validation
took 161 ms within that interval. Swamp startup began at about 1,020 ms. The new worker opens the
session while reading the file. It validates a saved copy of the joined catalog for historical
display and applies the current transfers and clock. Both sections share one digest and the same 96
MiB file limit. The worker still derives the confirmed catalog from the individual records. The
restart test rejects a changed byte even in the section decoded later.

### Saving immediately after an absence

The first complete strict-read series on Swamp `.2` used archive
`6663b0962763c290b05d90f20a8e4f77479a21a75e9fe3eeeb0b64acdf65e61a`. The series passed. The same
image failed after idle. One immediate save took 2,128 ms after a 90-second absence. The socket
reached the CLI at 221 ms and the Swamp child took another 1,862 ms. When the next owner saved, the
board already had a waiting process. Acceptance took 1,279 ms. Another save took 2,379 ms when a
policy refresh took the prepared connection. Across the 20 immediate saves after a 90-second
absence, five exceeded two seconds. All five count as failures.

On this earlier image, all ten returns after ten minutes at 5,000 titles were usable within 86 ms.
Two of the ten immediate saves took 2,024 and 2,153 ms. The 500-title run stopped with signal 15
after one ten-minute absence. Its two saves took 2,647 and 1,367 ms. The partial run cannot qualify
either device. All the saves had a single durable version.

Reserving one connection and keeping background checks off it improved the first save. On archive
`9f55a13c306b0329aaf70ebeda66b92bd11e77421cd19e09124acceffff6aaad`, all 40 returns met the content
and control deadlines. One of the 40 immediate saves still exceeded two seconds. The second owner to
save after a ten-minute absence waited 2,039 ms on the 500-title desktop fixture. A policy check
began about 700 ms before that click. Its Swamp process took 2,350 ms. The writer ran for 1,932 ms
during the check. The save had one durable version. It missed the response deadline.

The candidate keeps two connections ready for the two permitted foreground commands. It staggers
their startup. A recent request can defer an early policy renewal by up to four seconds. A stalled
renewal still withdraws permission at 60 seconds. A deterministic test holds it across that deadline
and checks that a strict reader waits for a new observation.

Two reserved connections alone still missed the deadline on `bae33fb41bdb`. After 100 strict reads
over 33 minutes and 90 seconds with every tab closed, each of the first two saves used an existing
connection. Each wrote a single version. The old processes took several seconds to respond.

| Titles | Device  | Click to commit, ms | Click to reply, ms | Next save to reply, ms |
| -----: | ------- | ------------------: | -----------------: | ---------------------: |
|    500 | Desktop |               2,274 |              2,920 |                    906 |
|    500 | Phone   |               2,916 |              3,670 |                  1,307 |
|  5,000 | Desktop |               4,358 |              5,127 |                  1,046 |
|  5,000 | Phone   |               5,452 |              6,375 |                    974 |

The host reported 988 MiB and 2,067 MiB of swapped memory for the two guests. Those counters cover
the whole guest. They cannot identify which pages the writer needed. At 5,000 titles the two Swamp
calls alone took 4,056 and 5,720 ms. Both calls used a waiting process. The next pair of writers had
been waiting for about 90 seconds.

That archive completed five 90-second absences at 500 titles. At 5,000 titles the measurement
process stopped on signal 15 during the fifth absence. The independent count found 13 notes,
matching the five changes while away and eight completed saves. I retained those results and started
the replacement image with fresh fixtures. No interrupted trial contributes a pass.

The candidate now replaces one unused connection at a time after a minute of inactivity. A socket
test first failed because the older connection stayed open. It now checks that the old peer sees
only end of file, the other connection stays usable and no command runs during replacement.

After 100 strict reads and the first 90-second absence on the earlier 500-title image, both saves
used waiting processes. The host reported 1,187 MiB of swapped memory for that guest just before the
absence. The desktop input reached the CLI after about 45 ms. Swamp committed the message 650 ms
after the click. The CLI returned after about 1,126 ms, and Chromium received the successful reply
after 1,156 ms. The phone's commit and reply took 551 and 1,003 ms. Separate Swamp readers confirmed
one version of each message 2,221 and 2,050 ms after the respective inputs. Those readbacks ran in
the test harness, outside the user request.

### Acknowledgements and four-tab navigation

Archive `5a234d449ac3e63c6acaf67143562e8c4d733e6072a0786278394ace8e91e228` passed the 500-title
gates. At 5,000 titles, seven of 100 desktop receipt acknowledgements exceeded two seconds. The p95
was 2,058 ms on desktop and 1,567 ms on the phone. Each series also wrote 100 complete restart
copies, about 1.14 GiB per device. The browser waited for the writer to verify the manifest and
commit the mark. The restart copy was competing with that work.

The board now groups updates to the disposable restart file and refills the private socket after a
command finishes. Local saves can defer up to three optional change polls. The writer still checks
the exact receipt, and every accepted command still requires its own durable reply.

On the same archive, the largest cumulative layout shift across four tabs reached 0.556 on desktop
and 0.536 on the phone. Both exceeded 0.1. One phone visit to Activity took 915 ms, including 896 ms
waiting for a response. A background change hint held the new route until the inventory finished.
The board now displays the previous reading with a check in progress and disables controls that need
a current catalog. A strict read, a link to the latest receipt or a local write still waits for the
check. The timing driver still waits for the correct, confirmed state.

I ran an additional diagnostic on archive
`f53fcb1ce813752d70893dd24b0e953642c62aedb03a1f18da928da22c8019e4`. It differs from the release only
in the reference document. This fixture started with 30 unanswered notes. Desktop and phone both
recorded zero layout shift and zero long tasks during four-tab navigation. For 100 distinct receipts
per device, the board wrote 20 restart copies on desktop and 21 on the phone. The p95 replies took
1,530 and 1,322 ms. A formatting error in the private diagnostic stopped the controller after the
desktop series. I checked the 100 committed marks before starting the phone series at receipt 101.
The full protocol starts the four-tab test with 830 unanswered notes and checks receipts after 400
saves on a separate fixture. A shorter regression check with fewer notes cannot establish
performance under that full backlog.

### Host contention and fault injection

On archive `9f55a13c306b`, 500-title desktop navigation missed ten p95 limits. Library took 103 ms
against 49.9 ms on frozen Astra and search took 110.4 ms against 46.1 ms. Chromium reported 17 long
tasks. During the run Linux reported CPU stalls over 19% of a ten-second window. The phone run
recorded no long tasks. These observations cover the whole host and cannot attribute a delay to a
particular process.

An early fault test paused the older of two Swamp readers. That could be the history reader. The
catalog continued to renew while the test expected it to be blocked. The 100 results at 5,000 titles
remain diagnostic only. The revised test uses two groups of 50 strict requests, each on a freshly
started service without a history reader. It requires a new catalog observation after the release of
every hold. The guest clock supplies both times.

A host tunnel interruption affected two of the original 100 strict reads on the 500-title reference.
A new reference installation repeated startup, source costs, warm visits and the entire strict
series. Seventeen strict responses in the repeat contained expired policy information. At 5,000
titles, 78 of 100 responses had expired by the time they arrived. The p95 HTTP times alone were
25.66 s and 166.49 s. Neither series has a finite p95 for an actionable result.

On frozen Astra at 500 titles, the desktop showed prior content in 75–109 ms after 90 seconds away.
The current decision and eligible action took 24.4–26.4 seconds. At 5,000 titles the first pair of
tabs took 178 seconds. Each of the other eight visits timed out twice before becoming usable after
248–267 seconds. The timings count those attempts as failures even though every following save
committed.

On the 500-title reference, each of the four writers committed 100 new conversations per device.
Swamp confirmed version one for all 800. The count rose from 30 to 830. In all 800 attempts the
reader tab timed out waiting for the new count with current controls. Its 8.5-second observation
window starts before input. Frozen Astra records creation time before commit, so those windows
cannot give an exact time from commit to paint.

For the 200 board saves in that series, the p95 pending indicator appeared in 32 ms on desktop and
48.8 ms on the phone. The corresponding successful HTTP responses took 2,555 and 2,306 ms. The
confirmation painted at 2,582 and 2,332 ms. The distinction matters when diagnosing a save that
succeeded even though the second tab still showed the earlier conversation count.

## View construction at 25,000 movies

Each cell shows p95 milliseconds for frozen Astra → candidate, including JSON serialization. Each
case used four warmups and 100 measurements per query. The stock fixture archives all but 25 movies.
The second distribution restores three of every four movies and their deliveries. Changing runs
update the transfer reading between samples.

| Query            |        Stock | Stock changing |        Shelf | Shelf changing | Limit | Result |
| ---------------- | -----------: | -------------: | -----------: | -------------: | ----: | ------ |
| Today            |  7.01 → 0.27 |    6.76 → 0.29 | 34.44 → 0.22 |   44.38 → 0.22 |    10 | Pass   |
| Library          | 30.87 → 1.63 |   34.41 → 1.15 | 61.27 → 0.23 |   64.99 → 0.23 |    25 | Pass   |
| Archive search   | 61.28 → 2.54 |   67.94 → 2.92 | 96.54 → 3.18 |  114.33 → 2.80 |    25 | Pass   |
| Transfers        |  7.33 → 0.22 |    7.52 → 0.24 | 40.56 → 0.19 |   45.96 → 0.19 |    10 | Pass   |
| Title detail     | 38.02 → 1.62 |   32.95 → 1.58 | 58.91 → 0.33 |   60.13 → 0.35 |    25 | Pass   |
| New search terms | 48.34 → 2.41 |   46.91 → 2.20 | 75.42 → 2.17 |   71.82 → 1.84 |    25 | Pass   |
| New selections   | 29.97 → 1.72 |   31.89 → 1.51 | 58.00 → 0.32 |   62.52 → 0.34 |    25 | Pass   |

Indexing adds work up front. Validation through the first serialized Today took 162–213 ms on Astra
and 295–356 ms on the candidate across these 25,000-movie runs. The same measurements were 6.8 →
12.3 ms on an empty library, 33.1 → 36.7 ms at 500 movies and 59.9 → 90.8 ms at 5,000. Appliance
startup also includes source reads, HTTP and paint.

A separate worker advanced the transfer counter independently of requests. Every request took one
snapshot and checked the rendered values against it. In an early trial, JavaScript timers missed
Today and Transfers. They overlapped only 32 of 700 candidate calls on stock data and 98 of 700 on
the fuller shelf. With a 0.1 ms wait between increments, the worker overlapped all seven query
types. It advanced during 635 and 637 of 700 calls on the candidate, on the stock and fuller shelves
respectively. On Astra the corresponding counts were 700 and 700.

| Query            | Stock concurrent | Shelf concurrent | Limit | Result |
| ---------------- | ---------------: | ---------------: | ----: | ------ |
| Today            |      6.81 → 0.26 |     27.36 → 0.26 |    10 | Pass   |
| Library          |     37.67 → 1.00 |     50.42 → 0.25 |    25 | Pass   |
| Archive search   |     65.72 → 1.95 |     88.92 → 3.06 |    25 | Pass   |
| Transfers        |      7.81 → 0.22 |     37.39 → 0.22 |    10 | Pass   |
| Title detail     |     34.77 → 1.24 |     54.13 → 0.38 |    25 | Pass   |
| New search terms |     53.17 → 1.76 |     67.57 → 2.01 |    25 | Pass   |
| New selections   |     32.37 → 1.18 |     52.63 → 0.37 |    25 | Pass   |
