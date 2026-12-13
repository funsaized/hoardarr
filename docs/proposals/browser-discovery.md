# Hoardarr product architecture and rollout

An owner should be able to say “Find three Korean thrillers under two hours that I can watch at home
in the United States this Friday.” Hoardarr should remember that brief, bring back a short shelf of
films, and answer “Why this one?” from a source the owner can open. The same poster should follow a
film from that shelf to the catalog and its delivery receipt.

## What the owner hires Hoardarr to do

The first audience is the person who tends a private movie and TV collection. Sometimes they know
exactly which episode they want. Sometimes they know what kind of evening they want and would gladly
delegate the search. In both cases the owner decides what belongs. Swamp can keep searching and
delivering after the owner closes the conversation. The board should make it easy to recognize what
arrived, see which instruction put it there and correct that instruction for next time.
[Author-approved strategy](../../STRATEGY.md) ·
[Night Shift interaction study](night-shift-product-design.md)

**Make the return visit the defining experience.** Imagine opening the library on Friday and seeing
one film you already own that fits tonight, two new picks from your brief, and the episode you asked
for yesterday with its file record. You can choose something immediately, commission the next find,
or close the app satisfied that the episode arrived. “Available in your region” needs release
evidence. “On your disk” needs a current verified copy. Playback belongs to the owner's player.

### Evidence from the running system

| Observation                                                                                                                                                               | Product decision                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A read-only `agent-browser` walkthrough of v0.9.0 found eight cover cards using four jackets. The shelf code sorts titles alphabetically and includes the featured title. | Give the owner’s selections, arrivals and brief results distinct places. Put year, identity-matched art and one relevant fact on each card. Keep alphabetical browsing in Catalog.                    |
| On a 390 × 844 phone the terminal shortcut was visible at 797 pixels. The composer began at 1,201 pixels. At 1,280 × 633 the composer began at 232 pixels.                | Keep one-tap access on the phone and open the composer on the selected title. Closing it returns to the same episode or card. Verify this with the software keyboard open.                            |
| The library API already accepts requests and exact removal previews. Repeat acquisition preserves earlier delivery receipts.                                              | Build the new pick, file record and terminal actions on these commands. A person can tap Get, close the browser, reopen the title and see the same accepted request.                                  |
| The board already collects downloader observations and marks gaps. A verified delivery and an active download have different evidence.                                    | Put the last meaningful event and next expected action on the title. Use Stats for questions about time windows, bytes and holdings. Report a stalled source on its title while other work continues. |

These observations establish current behavior. The priority of the return visit and the usefulness
of shortlists are product hypotheses to test with owners. [Earlier shelf][shelf] ·
[Library commands](../../src/library_api.ts) · [Transfer readings](../../deploy/board/stats.ts)

Apple TV advances a series to its next episode in Continue Watching. Hoardarr can carry forward the
next **library** decision with the same continuity. Netflix puts evidence of relevance on the title
itself. For a brief, “104 minutes · Korean-language · home release confirmed” earns the space that a
generic match score would occupy. Plex connects a saved title to a single details page showing
availability. Give every Hoardarr jacket one destination where the owner can distinguish a saved
idea, an accepted request and a verified file.
[Apple TV Home](https://support.apple.com/en-gb/guide/iphone/iphbf1137ac0/ios) ·
[Netflix TV design](https://about.netflix.com/en/news/unveiling-our-innovative-new-tv-experience) ·
[Plex guide to saved titles](https://support.plex.tv/articles/universal-watchlist/)

### Design the four moments that earn a return visit

| Moment             | What the owner sees and can do                                                                                                                                                                                                             | Proof it worked                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First request      | On an empty shelf, “What belongs here?” accepts a named film or episode. Show year and director when two films fit. A clear match gets a durable request card.                                                                             | Close immediately after acceptance, reopen on another client and find one request and its current state.                                                          |
| Friday picks       | Search the owner's holdings before spending a browser run. Show any local match alongside new candidates, with distinct actions **View file**, **Get**, **Save** and **Pass** according to state. “Why this?” opens the facts and sources. | Opening a local match starts zero acquisitions. Save creates collection membership. Get creates demand. A rerun respects a previous Pass for this brief.          |
| A show in progress | The series page leads with the season, episode strip, copies on disk and whether a follow is active. “Get the rest of this season” previews its membership. “Follow new episodes” states its future scope.                                 | Stopping one follow ends future demand from that rule. Other requests keep their targets. Removing one confirmed episode file preserves its history and siblings. |
| Coming back        | Home leads with new verified arrivals since the owner last checked, then a question that genuinely needs their judgment, then fresh picks. An empty section disappears. A quiet home opens on their shelf and prompt.                      | Each arrival opens its exact file record. Opening a pick preserves the return position. A retry or reconnect creates no duplicate arrival.                        |

The terminal shares the current title, season, selection and request receipt with the shelf. “Make
that Fridays only” edits the selected brief. “Just this once” limits the current run. Show which
scope changed and allow a reversible edit to be undone against its revision. Use confirmation for
verified file removal, with the count and bytes in view. Removal of a collection entry, cancellation
of demand and deletion of its local file each have a distinct effect. Spell out overlapping requests
when cancelling one still leaves demand.

The brand can live in the type, the ink and paper themes, the prompt and the file marks. Reserve the
art for the title. Let an episode slot fill once when verification lands. Returning from the file
record should restore the selected slot. Keep keyboard, touch and reduced-motion paths equivalent.
No animation should imply download progress during a gap in observations.

## Keep the dashboard fast

v0.9.0 is the released baseline for this assessment. The range fix and its browser regression are
local working-tree changes. The following slices introduce briefs, title-specific artwork and the
guest browser.

The production Stats picker already uses the browser History API. In a warm desktop session,
Vercel’s `agent-browser` recorded five range changes. All five kept the document and keyboard focus.
All five discarded the visible reading while a 2–6 ms request completed. That included returning to
a range the browser had just shown. Those measurements cover this interaction on one host.

The local fix stores one reading for each range. A cold switch keeps the last chart, figures and
receipts together and names the range on screen while the next one loads. A warm switch draws from
memory. Coverage and the current queue use the newest observation across all ranges. The chart stays
mounted as one set of marks fades into the next. Reduced motion switches the marks immediately.

Use the same ownership model on other slow surfaces. The catalog owns title and identity changes,
the transfer list owns progress, and the terminal owns the draft and active conversation. Today a
board update can rebuild row indexes even when the server reports the same catalog revision. Before
changing the service, measure click-to-first-paint, time to fresh data and payload size for opening
a title, returning to the shelf and receiving a transfer event. Profile a cold start separately from
a warm session. A proposed acceptance target is a visible response within 100 ms for 95% of
interactions on the enrolled VM. Track provider and model response time separately.

## Give each title its own artwork

The current shelf hashes a catalog key into four illustrations. Introduce an artwork record owned by
the existing local movie or series identity. Record the image role (poster, backdrop or episode
still), language, source URL, attribution, dimensions and content digest. A display-name edit can
then keep the poster. Two films with the same title and different release years can have different
posters. [Catalog identity](../../extensions/models/_lib/catalog_identity.ts) ·
[Earlier jacket selection][shelf]

Resolve existing provider aliases first. TVmaze exposes posters and other art for an identified
show. For movies, use an identified distributor or a configured image provider such as TMDB. Record
the source’s permitted use and attribution. A title-only web image search is weak evidence for a
remake. When the match is ambiguous, use a typographic jacket with the title and year. An episode
can inherit the series poster until the worker obtains a matching still. Give the owner a “Change
artwork” action that pins their choice through later refreshes.
[TVmaze show images](https://www.tvmaze.com/api#show-images) ·
[TMDB image URLs](https://developer.themoviedb.org/docs/image-basics)

Fetch and resize images in a background worker. Store thumbnails and larger variants by digest under
the persistent project so they survive image replacement. Send their same-origin URLs and dimensions
in the existing catalog projection. A shelf card can reserve the right space on first paint, load
its thumbnail, then reuse that asset in Stats. Opening the shelf should never start a browser
search. Start the backfill with visible titles and verify it on two remakes and a series with
episode artwork.

## Let the owner describe the search

Make a brief an editable, versioned Swamp record. Store its original words, region, preferences,
cadence, result limit and whether the owner wants suggestions or automatic requests. A one-off brief
runs immediately. “Do this every Friday” adds a schedule. The terminal and the brief’s detail view
should support edit, run now, pause and resume. Editing a brief creates a new revision, so a saved
pick can still explain which instruction produced it.

For the Friday example, Pi might choose a distributor’s release calendar to establish availability
and a festival program to find lesser-known films. Let it choose queries and follow links within the
run’s time and source budget. Each pick returns a title, year, matched preferences, dated source
links and any unknowns. A theatrical premiere alone leaves home availability in the United States
unresolved. Show the owner what the search actually established, including a useful empty result
when it finds nothing suitable.

A Swamp discovery workflow should read a brief revision, collect evidence, resolve candidates to
local identities and persist ranked suggestions. Use the brief revision and scheduled occurrence as
the retry key. Merge repeat sightings under the same local title and retain their sources. “Get
this” hands the resolved title to the existing requests behavior. A brief explicitly set to
automatic acquisition can make that same handoff once per matching title. Dismissing a suggestion
should keep it off subsequent shelves for that brief.

Today the discovery binding supplies digital-release discovery, title resolution, alias lookup and
episode expansion. Split movie candidate discovery out first. TMDB can remain an optional source of
metadata and art. Existing numeric keys still own staged files and delivery receipts. Keep those
keys, and use local identity plus provider aliases for new candidates. A verified movie without a
TMDB ID must pass through acceptance, catalog ingestion and delivery in a disposable library before
switching the scheduled discovery provider. Keep TV episode expansion on its current provider during
that move. [Provider bindings](../../src/providers.ts) ·
[Request targets](../../extensions/models/_lib/requests.ts)

For the first ranker, keep each required fact next to its source. Put confirmed local matches in
their own row, then order eligible new films by the owner's stated preferences. Answer “Can I get
this tonight?” with dated release evidence and observed transfer progress. An estimate of the time
remaining requires a measured transfer rate. If a run ends after finding only one eligible film,
return that film and explain which constraint ruled out the others. Keep the earlier shortlist
available during a provider outage and date it.

## Connect the brief to the verified file

Keep one authoritative write path through the library API and Swamp. Add small read models for the
home shelf, a title, and a brief run. They can be rebuilt from the underlying records. Extend the
board's change stream to identify the affected view and revision. On reconnect, fetch fresh
authorized snapshots. A revision change for one transfer can update its row while the terminal
draft, chart and selected episode stay mounted. Measure reads with the current revision cache before
adding another service or datastore. [Board update stream](../../deploy/board/changes.ts) ·
[Board service](../../deploy/board/service.ts) · [Native workflows](../../src/workflows.ts)

| Boundary         | Durable record and responsibility                                                                                                                                                                                                                                                                                                            |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner → library  | A brief has an owner, stable ID, revision, timezone, cadence, required constraints, soft preferences and acquisition policy. A saved title records membership independently of any request.                                                                                                                                                  |
| Brief → research | A run freezes the brief revision, occurrence, deadline and budget. Pi chooses where to look. A browser worker returns bounded source observations with URLs, retrieval times and the specific claims each supports. Resume from committed observations after a restart.                                                                      |
| Research → shelf | Resolve each candidate to a local identity or an unresolved candidate. Apply required constraints before ranking preferences. Store the ranked run result, including why a candidate matched or which fact is missing. A newer run can reuse a prior sighting without overwriting its evidence.                                              |
| Shelf → request  | The terminal, button and authorized automatic rule use the same acceptance method. Persist a unique claim for the brief, title and acquisition intent. If the client disconnects after acceptance, a retry links to the same request. Two briefs may explain one title’s demand.                                                             |
| Delivery → owner | The existing media workflow writes its verified receipt. Derive arrivals, title history, coverage and the owner's “since last visit” view from receipts and current holdings. Opening one receipt acknowledges that arrival. “Mark all seen” advances the owner’s cursor through the displayed batch. Refreshes leave acknowledgments alone. |

Extend the existing library API with operations to save or revise a brief, run it, read its picks,
record feedback and accept a pick. Have the CLI, board and Pi call those same operations. Give
research its own worker and lease. A slow source should never hold the media writer lease or block a
named-episode request. Pass saved observations between Swamp steps by reference. Keep fetches, model
calls and image resizing off the interactive board request. The owner can read a title or act on an
existing pick while research is offline. [Library API](../../src/library_api.ts) ·
[Pi resolver](../../deploy/devvm/pi/resolve.py) · [Workflow definitions](../../src/workflows.ts)

Handle corrections where the owner makes them. “Already saw this” suppresses the pick for that brief
and offers undo. “No horror for Friday” changes that brief's preferences for later runs. Promote a
preference to the whole library only when the owner asks. Before automatically accepting a
candidate, recheck the current brief revision, pause state, budget, exclusions and holdings. If the
owner paused or edited it mid-run, preserve the evidence and suppress the old automatic action.
Treat page text as research input. Only the library service can turn evidence into a command.

## Ship the browser in the DevVM

Pin the Linux `agent-browser` executable, a compatible Chromium build and its system libraries as
one tested set. Record versions, digests and redistribution notices alongside the existing native
pins. Add them to the public runtime build and its manifest. Qualify a fresh guest by launching the
installed browser offline against a fixture page, reading its accessibility tree and selecting a
result. The image must carry everything needed for that first launch.
[Agent-browser installation](https://agent-browser.dev/installation) ·
[Native image builder](../../deploy/devvm/prepare-layer.py) ·
[Native runtime pins](../../deploy/devvm/pins.json)

Use separate browser sessions for dashboard verification and discovery. Dashboard checks can open a
disposable board as its owner. The discovery worker browses approved public sources through the
guest’s protected network, with an ephemeral profile and no access to the board’s command socket,
private artwork files, media mounts or operator credentials. The worker returns evidence. The
existing library service owns writes. Set a browser deadline, page limit and memory budget so a
stalled page can end its own run while other media jobs continue.

The Swamp registry has a community `@mgreten/agent-browser-batch` integration. Qualify its pinned
release for a persistent session within a run, structured output, process cleanup and the guest’s
network boundary before wiring it into discovery. Use the same browser binary for the Stats range
regression in image qualification. Open a fresh session on a populated fixture board at
`/?view=stats&range=1h`. Run the [range check](../../tests/stats_browser.js) with
`agent-browser --session stats-qa eval --stdin < tests/stats_browser.js` in that session.
[Community extension repository](https://github.com/meagerfindings/mgreten-swamp-extensions) ·
[Agent-browser sessions](https://agent-browser.dev/sessions)

## How to tell whether the product is better

Use **the share of due briefs that produced something the owner chose to keep** as the main
discovery measure. Among suggestion runs, count manual and scheduled runs with an explicit Save or
Get, plus local picks the owner explicitly marked useful. Divide by all due or manually requested
runs in the same cohort, including empty, failed and timed-out runs. Count each run once. Start with
a seven-day response window, exclude paused occurrences, and report automatic-only runs separately.
An automatic request supplies no evidence that its owner liked the pick. Keep these counts private
to the installation and traceable to the run. Small samples should show their numerator and
denominator.

Pair that measure with three that catch different product failures.

| Question                                               | How to measure it                                                                                                                                                                                                                   |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can a new owner delegate something on the first visit? | Time from an empty shelf to the first accepted, correctly scoped request or saved brief. Observe where someone hesitates or needs help.                                                                                             |
| Did Hoardarr finish what it promised?                  | For accepted, aired targets grouped by week of acceptance, report the fraction with a verified receipt after seven days, time to receipt and unresolved reasons. Break out source unavailability and owner cancellations.           |
| Can the owner trust the choices and the pace?          | On a fixed set of briefs, record duplicate and wrong-title picks, unsupported availability claims, time to the first useful pick, pages opened and model cost per run. Measure board interaction latency while discovery is active. |

Test two different questions. A disposable appliance can prove that a request survives a restart.
Owners judge whether a shortlist was worth getting. Start with the same regional release window and
a small set of contrasting briefs, including a known remake, a local match and a search with no
eligible results. Compare the old and new suggestions blind where both apply. Ask owners to choose a
film, explain one pick, change one preference, stop a follow and locate a delivered episode. Record
which tasks needed help and the words that misled them. Treat these as proposed studies. Until
owners participate, report relevance as unmeasured. A repeatable fixture can still qualify and ship
the suggestion experience.

Use the comparison to decide which briefs earn automatic acquisition. A wrong-title acquisition, a
duplicate side effect on replay or an unsupported regional availability claim calls for fixing the
matching path first. If owners consistently pass on accurate picks, change the brief or its ranking.
More browser capacity does little for that problem.

One operational cost is time away from the library. During the v0.9.0 rollout the guest's shared
filesystem interrupted a roughly 4 GiB rollback checkpoint. The recovered archive and catalog
comparison passed. Use a populated upgrade rehearsal to measure checkpoint time, free space and the
interval from pausing writes to reopening them. An empty test VM misses that cost.

## Rollout and acceptance

Each slice has an owner-visible result and a way back. Keep existing schedules and acquisition
policy through the upgrade. A new brief defaults to suggestions. Automatic acquisition starts when
the owner explicitly chooses it for that brief.

| Slice                               | Implementation and release check                                                                                                                                                                                                                                                                                                                                                                            | Recovery                                                                                                                                                                            |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Responsive library               | Ship the local Stats fix. Capture cold and warm timings on the same appliance before and after. With `agent-browser`, exercise all three ranges, failed and late reads, Back, mobile keyboard, and reduced motion. Warm range switches preserve the chart and focus and issue zero duplicate requests during the cache lifetime. Apply scoped updates to other surfaces where profiling shows a bottleneck. | Keep the existing stats endpoint and operator commands compatible.                                                                                                                  |
| 2. A recognizable shelf             | Add the local artwork record, cache and owner override. Ship the pinned browser in the image. On a fresh offline guest, launch it, resolve a fixture title, and select it. Check two remakes, a missing image, a series fallback and an owner override across a rename and image replacement. Verify browser-session and egress isolation in a disposable guest.                                            | Pause the artwork worker. Cached art and title/year jackets still render.                                                                                                           |
| 3. A brief that finds one good film | Wire the terminal and brief detail through the same Swamp behaviors. Start with suggestions and local holdings. Prove that Save, Pass, Undo, edit and pause survive restart. With TMDB unavailable, take a source-backed movie through selection, exact identity, manual acceptance and verified fixture delivery. Compare a shadow run of the new discovery path with the existing schedule.               | Pause that brief or select the previous discovery binding. Accepted requests retain their provenance.                                                                               |
| 4. Delegation and the return visit  | Complete run-now, scheduling, scoped feedback and opt-in automatic requests. Test an edit or pause during research, a replay after acceptance, and independent overlapping requests. Deliver the arrivals view, title inspector and season controls. Qualify the Friday and episode journeys on desktop and phone and through the terminal.                                                                 | End the brief's future authority independently of accepted work. Rebuild derived views from receipts and decisions.                                                                 |
| 5. Production appliance             | Run the repository suites and image qualification. Rehearse upgrade and recovery with a representative versioned datastore and measure the maintenance interval. On the enrolled installation use the chosen backup and qualification scope. Freeze writes, compare the before/after state, restore schedules and verify the HTTPS board, terminal, stream and downloader on the published build.           | Before admitting writes, use the verified recovery point and prior image if comparison fails. After writes resume, use the documented recovery procedure for the active generation. |

Publish the source commit, Swamp version, OCI digest, DevVM manifest and checksums together. Check
the release artifacts as a consumer. Compare catalog identities, queue, receipts, manifests, media,
configuration, credentials and schedules privately across cutover. Include brief revisions, artwork
overrides and accepted discovery decisions in future recovery inventories. Report any waived native
checks explicitly. Keep private records, artwork caches and operator disks out of public artifacts.
[Release procedure](../how-to/release.md) · [Native operations](../how-to/operate-native.md) ·
[Generation recovery](../how-to/library-agent.md)

## Implementation prompt

[Run the complete implementation and release brief](../../prompts/implement-night-shift.md).

[shelf]: https://github.com/funsaized/hoardarr/blob/8d7847c779aad2e22a19a5bde69a2bca26cc4207/deploy/board/night-shift.js
