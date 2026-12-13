# Owner board and library interface

Start with the [owner walkthrough](../how-to/library-agent.md). This reference describes what the
controls can change and which records to check after an interruption. See the
[local qualification notes](owner-qualification.md) for the rehearsals, measurements and release
steps.

## What changed

The comparison uses the source and tests at `8d7847c`. All 244 application files in the cached
0.10.5 image bundle matched that commit by SHA-256. They included 34 board assets. The December 11
owner review described a running board with four transfers, an eleven-hour catalog reading and a
buried decision. Those are observations from that review. The local tests use fictional data to
reproduce those cases. The review can't establish which revision an appliance runs today.

The [agent proposal](../proposals/agent-led-library.md) and its
[implementation plan](../proposals/agent-led-implementation.md) describe a clean import. The
existing v1 inbox, request membership, export and generation switch already cover those records.
This version adds optional fields and new reads. Existing installations can keep the active
generation. The [discovery proposal](../proposals/browser-discovery.md) informs the evidence on each
pick. The [Night Shift design](../proposals/night-shift-product-design.md) connects work to a title.
Today puts unanswered decisions ahead of both the posters and the conversation.

| Earlier route or action                        | Where to go now                               | Evidence, effect and failure handling                                                                                                                                                  | Local checks                                    |
| ---------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Library home, arrivals and Attention           | Today and Decisions                           | The new summary counts open choices separately from unattended repairs. Opening a manifest marks that receipt. A batch covers the visible receipts only.                               | `owner_browser.cjs`, `requests_test.ts`         |
| Terminal and saved messages                    | Ask and the conversation link                 | A saved question survives a lost stream. New independent choices can share a message. The writer checks each answer against its proposal revision.                                     | `owner_demo_browser.cjs`, `owner_smoke.py`      |
| Add title and series detail                    | Library, Add a title and season coverage      | Compare names, years, sources and holdings. A named request freezes its scope or records an expanding follow. Overlapping targets share catalog work.                                  | `requests_test.ts`, `requests_smoke.py`         |
| Catalog and title management                   | Library, filters and Manage                   | Shelf opens on current copies. Search All to include earlier deliveries and titles you haven't requested. A rename checks the old label. An artwork change checks the previous choice. | `owner_races.cjs`, `night_shift_smoke.py`       |
| Briefs                                         | Discover                                      | Preview has no effect. Saving can queue a one-time run. The owner can pause, edit, run, save a pick, pass, undo or get it. Older results retain their original evidence.               | `briefs_smoke.py`, `brief_research_test.ts`     |
| Transfers, item timeline and health actions    | Activity, Transfers and the title             | Queue position, progress, seeding, verification and cleanup have separate evidence. Check the timeline in either order. Only retained samples can explain past progress.               | `owner_recovery.cjs`, `switch_release_test.ts`  |
| Delivery timeline and receipt                  | Activity, Deliveries and File history         | The manifest identifies paths, byte counts and digests. A prior receipt can coexist with a new transfer. A missing mount blocks a file check.                                          | `owner_smoke.py`, `archive_test.ts`             |
| Episode review and failed searches             | Decisions and Activity, Repairs               | A link or exclusion binds to specific evidence. New evidence can reopen a case. Source incidents identify affected shows and the next probe when known.                                | `episode_review_smoke.py`, `board_test.ts`      |
| Operations, service feed and command search    | Activity, Operations, Service feed and Ctrl+K | Inspect the saved command separately from its workflow and result. Pausing the feed leaves downloader readings active.                                                                 | `owner_http_test.ts`, `board_reference_test.ts` |
| Stats and delivery rows                        | Activity, Stats                               | Select the hour, day or week and a chart reading. Gaps and meter restarts interrupt comparisons. Coverage always describes current copies.                                             | `library_stats_test.ts`, `stats_browser.js`     |
| Reference, workflow steps and imported records | Activity, Reference                           | Search commands and their effects, browse steps or search imported history. Only the operator can retrieve the underlying imported record.                                             | `owner_races.cjs`, `board_reference_test.ts`    |
| Connection badge and schedule                  | Automation                                    | The new view separates successful reads, changes, source health, configured schedule, workflow attempts and the last success in retained history.                                      | `owner_view_test.ts`, `owner_recovery.cjs`      |

The old `home`, `catalog`, `attention` and `briefs` view names still open their destinations.
Conversation, title, episode, receipt, activity section and stats links carry the selection in the
URL. Back and Forward restore the previous selection and position. Local drafts stay in the same
browser tab. Reload a pre-upgrade tab after cutover. The old full-catalog `GET /api/board` returns
410. No old board bundle runs alongside the new one.

Search matches the current label, provider names, original titles in accepted requests, years and
episode codes. **Check copies** appears when a previous delivery needs inspection. The board keeps
those records out of **Wanted**. In **Discover** and **Library**, images come from the same cached
artwork record for the exact catalog identity. A missing image leaves the title and year readable.

## Operations and roles

The version 1 envelope contains `version`, `op` and `input`. Ask for `capabilities` with an empty
input on the connection you plan to use. The CLI assigns the principal. A field in a message cannot
select one. The board uses same-origin `POST /api/library` and its own private socket. The external
harness uses the adapter socket. The local operator uses `hoardarr library call`.

| Operations                                                                    | Browser | Adapter | Operator | Effect                                                                                                         |
| ----------------------------------------------------------------------------- | ------- | ------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| `capabilities`                                                                | Yes     | Yes     | Yes      | List permissions. The old HTTP route omitted this socket read.                                                 |
| `owner.read`, `automation.get`, `automation.history`, `transfers.history`     | Yes     | Yes     | Yes      | New bounded views. The adapter's owner view omits messages, saved picks and briefs and disables owner actions. |
| `titles.resolve`                                                              | Yes     | Yes     | Yes      | Look up and save candidate evidence.                                                                           |
| `titles.request`                                                              | Yes     | No      | Yes      | Accept a specific candidate and scope.                                                                         |
| `messages.put`, `messages.get`, `messages.list`                               | Yes     | Yes     | Yes      | Save a turn or read the shared inbox. Give socket access only to a trusted harness.                            |
| `messages.decide`, `messages.retry`                                           | Yes     | No      | Yes      | Answer one revision or resume a held turn. Both are new.                                                       |
| `work.claim`, `work.reply`                                                    | No      | Yes     | Yes      | Claim a turn or submit an interpretation with a live token.                                                    |
| `requests.accept`                                                             | No      | Yes     | Yes      | Recheck a recorded proposal against the original owner's words and the resolution.                             |
| `requests.get`, `library.find`, `library.stats`                               | Yes     | Yes     | Yes      | Read membership, matching titles or aggregate measurements.                                                    |
| `follows.finale`, `follows.stop`                                              | Yes     | No      | Yes      | Set the last episode of an open season once, or stop future additions at the reviewed revision.                |
| `cases.pending`, `cases.reply`                                                | No      | Yes     | Yes      | Read or submit identity evidence under the existing reconciliation policy.                                     |
| `cases.get`, `history.find`                                                   | Yes     | Yes     | Yes      | Read case details or search imported records.                                                                  |
| `history.get`                                                                 | No      | No      | Yes      | Read a full imported record.                                                                                   |
| `briefs.list`, `briefs.get`, `briefs.preview`                                 | Yes     | No      | Yes      | Read instructions and results. The new preview interprets criteria without queuing research.                   |
| `briefs.save`, `briefs.pause`, `briefs.resume`, `briefs.run`, `briefs.decide` | Yes     | No      | Yes      | Save a revision, control scheduling or record one pick decision.                                               |
| `arrivals.get`, `arrivals.ack`, `files.get`                                   | Yes     | No      | Yes      | Read arrival state, mark named receipts or open a manifest.                                                    |
| `library.rename`, `artwork.change`                                            | Yes     | No      | Yes      | Change a display label or choose artwork.                                                                      |
| `copies.inspect`, `copies.request`                                            | Yes     | No      | Yes      | Check one exact local receipt or request missing copies. Inspection is new.                                    |
| `copies.preview`, `copies.remove`                                             | Yes     | No      | Yes      | Verify the selection or confirm its saved preview.                                                             |
| `archives.preview`                                                            | No      | Yes     | Yes      | Prepare an operator archive preview.                                                                           |
| `archives.confirm`                                                            | No      | No      | Yes      | Confirm the operator archive selection.                                                                        |

The browser accepts at most 32 KiB per library request. Responses through the private library socket
must fit 1 MiB. The operation list lives in `src/library_contract.ts`. The board and the command
socket both check it. The browser also checks the enrolled Host and Origin, including the port.
Service units restrict the board to the private sockets, loopback and the Swamp executable.

`/api/operate/` accepts six command names and up to 4 KiB of typed arguments. **Preview plan**
(`preview`) records a dry run in workflow history and reports. **Refresh discovery** (`discover`)
also queries providers and can change the catalog. **Run media** (`run`) can acquire, deliver and
clean up files. `confirm` chooses a tracked series. `resolve` links or excludes an episode, retries
a search, checks health or resumes a transfer or seed. `replace` rejects the exact release for a
named movie request. For a delivered movie, **Report wrong release** records the exclusion. The file
stays in place until you separately confirm removal. That receipt no longer counts as an unread
arrival or a fulfilled request. Each action passes a fixed command to the operator service. Opening
a page starts none of them. Only the operator can change policy, enroll credentials, apply
configuration or recover a lease.

## Read a result after an interruption

1. Open the original conversation or request. A message ID derives from actor and key. A claim lasts
   three minutes. Expired tokens cannot answer. The dispatcher backs off from one minute to one day
   and holds the turn after 18 failures. An explicit retry resumes it. Busy immediate attempts stop
   after eight tries. The accepted request remains eligible for scheduled work.
2. For a compound message, check each part's revision, recorded choice and result. The requests
   behavior serializes writers and saves the choice before its effect. It uses the same message and
   slot to recover an accepted request or scheduled brief. A repeated command with different input
   conflicts. Review the current evidence before choosing again. **Decision evidence** identifies
   the proposer, the principal who chose the action, its key and the saved result. A clarification
   label from a curator cannot run a brief command or authorize a download. A curator can offer up
   to eight drafts, all subject to owner review.
3. For an operator action, inspect **Operations**. The private journal retains 50 entries and
   checkpoints the command key, fingerprint, actor, target and revision before dispatch. An
   interrupted entry means the outcome needs investigation. Inspect the run and the current title
   before authorizing another attempt. A command can succeed while delivery is still pending.
4. In a title's **Item timeline**, compare the request, catalog changes, attempts, switch journal,
   checks, receipts and cleanup times. Technical evidence includes record identifiers. Repeated
   readings show their count and first and last times. **View retained samples** reads up to 30
   saved versions. Swamp may have collected older versions. Sequence numbers identify comparable
   sessions within that response.
5. Check **Automation** for the last successful observation. The catalog change time records when
   the board first saw different data. It can survive a restart. The update connection signals when
   the page should read again. A failed refresh leaves the last reading visible. After reconnect the
   page reads the current selection again. A live reply is temporary. Only a saved message, request,
   decision or receipt establishes what happened.
6. In **Workflow checks**, an interrupted parent can leave a child marked running in history. The
   board checks for the same workflow and run ID in Swamp's active list. A stale heartbeat or
   unconfirmed run needs a separate operator check. A heartbeat proves neither completion nor
   progress. Only the operator can recover ownership.

When you return, **Checking catalog** shows how old the last reading is. You can browse while Swamp
checks for changes. If you open a title during that check, its controls for changing the library
wait for current evidence. A board write invalidates the previous catalog. The next read waits for
the result, as does a link with `receipt=latest`.

The native board shares a validated catalog across tabs. After a restart, it can show the last saved
reading while it checks Swamp. A missing or damaged copy forces a rebuild. The board checks the
current downloader reading separately and matches transfers by hash. See
[catalog recovery and performance checks](astra-performance.md). The socket view uses saved
telemetry and its original capture time. A missing or older reading cannot establish a stall. The
board reads up to 30 cards per page, 40 episodes, receipts, candidates or linked requests per detail
page and 12 picks per collection page. An `owner.read` query with `item` and `receipt` selects a
specific verification timestamp or `latest`. Check `detail.selectedReceipt` even on later history
pages. If an older link no longer matches, the board leaves newer receipts unread.

`files.get` accepts `subject`, optional `verifiedAt`, `offset` and `fileOffset`. The response
includes up to ten receipts with 40 files each. Check `total` and `fileCount` before requesting
another page. Removal always verifies the full selection.

## Follow the records through a run

- A movie uses `m-<catalog ID>`. An episode uses `e-<catalog ID>` under `s-<series ID>`. Provider
  aliases and installation UUIDs preserve identity across renames and imports. The requests behavior
  stores `request-r-<digest>`, the intent fingerprint, acceptance time and target membership.
  Request metadata freezes snapshots at acceptance. Later observations can expand a follow and
  supply listings outside the request without authorizing downloads. For an open season, **Set
  finale** records the number, actor, revision, command key and time. The original intent stays
  intact. Future additions stop at the chosen number, including results of a lookup already in
  progress. Stopping checks the most recent revision from acceptance, membership expansion or the
  finale choice.
- A brief uses a UUID and a revision. The run key combines the brief and its occurrence. A manual
  key is independent of the local Friday date. A scheduled media run must reach the brief step while
  eligible. Research has a 30-minute deadline. The writer checks current identity, demand, evidence,
  opt-in and revision before an automatic request. Missing model access doesn't authorize an
  alternative source or another occurrence. A paused or edited rule leaves work already accepted
  intact. **Instruction and run evidence** shows who saved the revision and whether the schedule,
  board or operator queued that occurrence. Older records can lack these fields. After the deadline
  the writer can finish recording a request it already accepted. It cannot accept another pick from
  that run automatically.
- A regional movie run records its week, region and language. Starting Monday UTC, digital
  discoveries for the region and qualifying feed admissions consume the weekly limit. A completion
  marker can close the run with capacity left. A saved feed allowance describes the point before
  feed discovery. Named and brief requests enter acquisition separately. TV has distinct search and
  submission limits within the combined batch. The engine keeps recent episodes, rotation and
  request fairness. Concurrency counts simultaneous operations.
- The existing media workflow holds the installation lease. It replays durable evidence before new
  discovery and acquisition. Neither a browser nor the interpreter owns a second queue. Configured
  and installed switch policies must cover the exact title. A guarded switch rechecks the hash,
  downloader session, VPN interface, byte count, staging identity, headroom, alternate and attempt
  ceiling. It journals the attempt before detaching, preserves partial files and reconciles an
  uncertain submission against a fresh snapshot. An empty metadata timeout has a separate zero-byte
  guard. The workflow compares hashes without regard to case. A second claim or an unfinished switch
  keeps that hash out of the removal lists. Turning off new switches still allows a saved switch to
  finish. Manual resume requires a paused transfer, a fresh reading on the expected interface and an
  online address. A second reading in the same session must confirm progress or queue admission. A
  rejected release stays on hold until a fresh snapshot confirms its absence. An ambiguous batch of
  episodes needs operator review.
- A retry date belongs to the search that produced it. A year correction, a replacement or a new
  copy request can supersede the previous search. A completed delivery keeps that search in the
  timeline without scheduling another attempt.
- A finished download awaits verification. Delivery reserves the target, prepares the manifest,
  publishes without overwriting conflicts and commits the verified receipt before conditional
  staging cleanup. The receipt ID combines subject and verification time. A failed mount check
  leaves possession unknown. A confirmed absence requires the same volume and a new owner request
  for that receipt. A deliberate [local removal](../how-to/archive-library.md) retains history and
  creates no backup. A previously removed file and a new download can appear together.

The archive writer distinguishes an owner's verified preview from an operator preview. An older
preview without an owner marker requires the operator. Create a fresh preview in the board before
confirming there. If the files change, check the archive result for the actual bytes removed. A
pending or disputed batch leaves the affected copies unconfirmed until a newer exact check.

See [configuration](configuration.md) for the installation limits and
[recovery](../how-to/backup-and-recovery.md) for writer checks and lease recovery.
