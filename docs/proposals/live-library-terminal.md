# A live terminal for the library

December 9, 2026. Design proposal based on the running Night Shift board and checkout `a907b1d`.

Make the terminal the front door to Hoardarr. Open it on a prompt and the work the owner last asked
for. Let someone type “get this episode again,” or choose **Get again** on the episode. Both should
produce the same accepted command, follow the same job, and show the same file when it arrives. Keep
the current Swamp media engine. The redesign belongs in the library commands, the way clients
observe their effects, and the workspace where people use them.

The [product design and interactive study](night-shift-product-design.md) develop the owner
experience for this architecture.

## Walkthrough of the running board

I used Playwright to visit Home, Transfers, Library and Reference, inspect a delivered movie, open a
saved tracking conversation, and drill from a series through a season to an episode. I used a 1440 ×
900 desktop viewport and a 390 × 844 phone viewport. The observations below describe this
installation at the time of the walkthrough. I used disposable demo libraries for writes.

- On desktop the Night Shift banner, navigation and “Your library” heading sit above a chat panel
  that asks “What would you like to find?” The adjacent panel gives transfer speed more space than
  the last request's outcome. The recent conversations list leads with their full opening messages.
  A shorter header would give the current conversation and its work room above the fold.
- A saved series-tracking request showed a title clarification and “Request accepted.” Library
  listed the series as “8 episodes · 0 remaining.” On the phone I expanded season 1. All eight
  episodes said “Removed from this library.” S01E02 had a verified delivery, a later 2.0 GiB removal
  and a detailed timeline. The inspector offered Back and Copy references. The page fit the phone.
  The missing step was being able to say “get this one again” there.
- One delivered movie had a timeline down to the verified copy and staging cleanup. Its inspector
  exposed no edit or removal action. Reference documented operations that the owner could use from
  the guest. Preserve that evidence and put the applicable verbs beside the title.
- Transfers counted four downloading and zero waiting. Opening the list revealed one waiting for
  release metadata and three stalled with partial files. Lead with those conditions. Keep the last
  measured progress and next attempt visible so the owner can tell whether they can help.

In a separate browser tab I typed an unsent draft and used Playwright to interrupt only board
refreshes. The header reported “Connection lost.” Recent conversations stayed visible, but the
prompt disappeared. Keep the draft and transcript accessible when a background read fails.

The December 3 proposal anticipated the agent inbox. This checkout already has versioned library
calls, durable messages and acceptance, Pi reply streaming, and catalog migration tools. The next
investment should give that interface authority over the rest of the library lifecycle.
[Earlier design](agent-led-library.md) · [Library interface](../../src/library_api.ts) ·
[Catalog migration](../../src/library_migration.ts)

## What people can do today and what to add

“Add” should put a title in the owner's collection or request it for acquisition according to their
words. A saved title can exist before a file arrives. “Edit” should cover the owner's title,
preferences and selection. Keep provider identity, episode numbering evidence and verified file
manifests separate from those edits. A display-name change should be immediate. Moving a file
requires a separate, explicit organize operation.

| Scope   | Available today across the system                                                                                                                                                              | Proposed owner controls                                                                                                                                                                                                            |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Movie   | Resolve and request a named film, inspect delivery, request another download, replace a release, archive a verified local copy. The entry points differ.                                       | Add or save, inspect copies and work, edit the display name or preferred quality, replace, cancel outstanding demand, remove from collection, remove a selected local copy.                                                        |
| Episode | Request a particular episode, inspect its identity and history, archive an exact local delivery. Explicit download-again accepts movies only.                                                  | Add, inspect, get again, edit a local label, override or inherit the series preference, skip or resume this episode, remove its copy.                                                                                              |
| Season  | Request a fixed set of aired episodes or follow through the finale. Library groups episodes by season. Exact archive previews can select a same-season range.                                  | Apply an action to the whole season or selected episodes. Show counts for present, removed, wanted and unresolved. Show which future episodes the request includes.                                                                |
| Series  | Request aired episodes, follow future episodes, inspect by season. The operator can stop a follow and the archive CLI can select entire shows. Configured show interests also generate demand. | Add or follow, inspect holdings and effective tracking, edit defaults, stop future acquisition, remove the show from the collection, or remove selected seasons' files. Show exceptions and other sources of demand in the result. |

[Request scopes and fulfillment](../../extensions/models/_lib/requests.ts) ·
[Archive selectors and effects](../how-to/archive-library.md) · [Configuration](../../src/config.ts)

A request, a collection entry and a local copy have different lifetimes. Implement **Stop
following** by ending the relevant standing instruction. **Cancel request** withdraws that request's
demand. A second request for the same episode still has a claim on it. **Remove from collection**
hides the entry from the owner's shelf and records that choice across discovery runs. **Remove
files** names the affected copies and bytes. If someone says “delete this show,” use the selected
series and ask one concrete question about which effects they want. For file removal, bind the
owner's confirmation to that exact preview and report any changed or skipped files. Getting an
archived copy again starts a new acquisition. It may depend on finding another release.

## How the terminal should feel

Keep Night Shift's dark palette, cyan accent and recognizable identity in a compact header. Give
most of the screen to the transcript. Pin the prompt to the bottom and display the selected movie,
series, season or episode beside it. Clicking a result, following a link and moving with the
keyboard should all set that same context. On desktop, show the selected item's inspector alongside
the transcript. On a phone, open the inspector as a sheet and return focus to the prompt on close.

One proposed interaction, with illustrative data:

```text
library › Signal House › Season 1
› What do I have?
  8 aired · 0 on disk · 8 previously removed       [Episodes]

› Get episode 2 again
  Accepted · S01E02 “Birther of Worlds”             [View request]
  Searching for a release…
  Downloading · 462 MiB of 2.0 GiB · observed 4s ago
  Available locally · 2.0 GiB                       [View file record]
›
```

The accepted row should appear when the write commits. Later observations update it in place,
including after a reload. Keep a running command in the transcript while the user types the next
one. Put recent commands on the Up arrow, scoped actions and completion on Tab or an action menu,
and ordinary searchable Library and Transfers views one shortcut away. Every shortcut needs a
visible touch equivalent. Announce milestones to screen readers, keep focus and scroll stable, and
respect reduced motion. Animate a changed value briefly when new data arrives. A stalled item should
show when bytes last moved. Store the unsent draft locally across a disconnect.

Run unambiguous, reversible edits immediately and offer undo when Hoardarr can restore the old
value. Ask about identity when two titles fit, or about scope when deletion could mean several
things. Keep IDs, provider selection rules and workflow steps in an expandable inspector. The UI can
supply the revision, retry key and parent series from the selection. Expose a deterministic action
menu even when the language model is unavailable.

## The execution path

1. **One library command contract.** Grow the existing versioned interface. Put each command's typed
   inputs, handler, access check, allowed subjects and outcomes in one registry. Have the board,
   CLI, Pi and external adapters call it. Authorize using the connection's identity and installed
   provider capabilities. Derive the actions offered on an item from that contract and the item's
   state. Bind mutations to the acting owner, selected subject and revision. A stale edit returns
   the changed fields, and replaying a submitted command returns its original receipt. Today the
   board has separate library and operator bridges, and the shipped Pi turn can only answer,
   clarify, find or request. Adding prompt examples alone cannot grant it an episode reacquisition
   or edit operation. [Library interface](../../src/library_api.ts) ·
   [Board service](../../deploy/board/service.ts) · [Pi adapter](../../deploy/devvm/pi/resolve.py)
2. **Separate intake from media work.** Save the message or deterministic command with its retry
   key, return a receipt, then wake a worker. Give interpretation and media dispatch independent
   queues. Today the native inbox dispatcher can wait for an accepted request's media run before
   claiming the next turn. A user asking what is on disk should be able to get an answer while a
   different series is copying. Let Swamp retain installation ownership for side effects. Pass
   series-wide work to a single batch method with stable target IDs and individual outcomes.
   [Dispatcher](../../src/library_api.ts) · [Native timer](../../src/native.ts) ·
   [Media workflows](../../src/workflows.ts)
3. **Make holdings and demand queryable.** Move the catalog projection into the core. The library
   API imports the board's catalog builder. The builder can read up to 50,000 records at once, and
   agent search returns at most 40 matches without a next page. Provide paged queries by stable
   movie, series, episode and delivery IDs. Project request membership, local availability with the
   time and basis of the observation, outstanding work, and effective rules. Resolve precedence from
   the most specific preference to the broadest. Check the episode, season, series and installation
   in order. Show all remaining reasons for acquisition when a user changes one rule. Include
   configured interests and follows in that calculation.
   [Board catalog](../../deploy/board/service.ts) · [Library search](../../src/library_api.ts) ·
   [Acquisition configuration](../../src/workflows.ts)
4. **Publish committed changes.** Start a client with a snapshot and a cursor from the same catalog
   revision. Stream subsequent command, item and delivery changes with sequence numbers and stable
   IDs over Server-Sent Events. Couple each event to the corresponding durable write or derive it
   from committed records so a crash cannot publish a success that never committed. Replay from the
   last cursor on reconnect. If it expired, reload the snapshot. Coalesce frequent downloader
   samples and timestamp them at observation. Stream Pi's provisional text separately. Today reply
   streaming keeps one recent frame per active message in memory. The board polls every 15 or 60
   seconds and the catalog has its own 60-second cache. A connected socket alone says little about
   the age of a transfer reading. [Chat stream](../../src/chat_stream.ts) ·
   [Board refresh](../../deploy/board/board.js) · [Service caches](../../deploy/board/service.ts)
5. **Preserve delivery evidence.** Keep discovery, Torlink, verified publication, cleanup and
   archive checks behind the existing behaviors and Swamp workflows. Carry the operation and item
   IDs through the workflow and attach the receipt to the terminal row. Under file-removal or
   replacement retries, recheck the frozen selection and record per-copy outcomes. Keep immutable
   receipts readable after the owner renames or removes a title. Use the existing DevVM image
   boundary and persistent project for deployment. [Provider contracts](../providers.md) ·
   [Storage layout](../explanation/storage.md) ·
   [Swamp workflow design](https://github.com/swamp-club/swamp/blob/main/design/primitives/workflows.md)

## First release and how to judge it

Start with **get this archived episode again**. The journey crosses the precise gap observed on the
phone. It needs a selected subject, explicit reacquisition, a durable receipt, background execution,
a verified delivery and a live update in two clients. The original request keeps its historical
delivery, and the new request needs its own copy. Use this slice to ship the prompt, one shared
command and the event path together.

Then ship movie and episode edits, cancellation and local removal. Add season and series scope,
inherited preferences, exceptions and bulk outcomes once the single-item actions work. Route
existing board and CLI commands through the same handlers incrementally. Keep old request IDs,
receipts and accepted scopes readable. Introduce any additional catalog records alongside the
current ones. If the schema requires a new generation, rehearse the existing export, import,
verification and writer switch against a copy of the persistent project before shipping the DevVM
image. Preserve the owner's backup and qualification scope.

Use a disposable fixture with a movie, a series, two seasons, a shared episode and an archived copy.
Drive each command both from the terminal and from direct controls in Playwright. Have a second
client watch the same subject. Simulate a lost acknowledgement, a disconnect during delivery, a
stale removal preview, an unavailable agent and a partially completed batch. Assert the resulting
files, receipts, effective follows, neighboring episodes and visible outcomes. Keep a seeded large
library for checking search pagination and replay. Add these journeys to CI. Its current Python test
discovery excludes the standalone library and archive smoke scripts.

Proposed release targets on the local appliance are a durable acknowledgement within one second at
p95 after a client submits a resolved command, and a committed change visible in a second connected
client within two seconds at p95. Time model interpretation and provider observation separately. A
reload must recover the same request. Replaying the same command must yield exactly one effect.
Measure the steps on desktop and mobile. From an episode already in view, **Get again** should take
one action, and deleting a selected local copy should take one preview and confirmation.

For this analysis the existing library smoke test drove the public interface through real Swamp
workflows and produced one verified fixture episode after repeated submissions. The archive smoke
test exercised movie and series removal, cancellation, byte accounting and preserved history. A
third smoke test exercised seven overlapping requests for one movie and five episodes, including
whole-series and individual scopes. Live model interpretation, production writes and the proposed
latency targets still need qualification. [Library smoke test](../../tests/library_smoke.py) ·
[Archive smoke test](../../tests/archive_smoke.py) ·
[Request smoke test](../../tests/requests_smoke.py) ·
[CI configuration](../../.github/workflows/ci.yml)
