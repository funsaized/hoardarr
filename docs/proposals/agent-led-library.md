# An agent-led Hoardarr

Architecture proposal for discussion, December 3, 2026. Based on checkout `5d2d548` and a read-only
walkthrough of the running native dashboard.

The [implementation and migration plan](agent-led-implementation.md) specifies the clean catalog,
export/import cutover, first agent contract, and release gates.

## What I would build

Give the owner one place to tell their agent what belongs in the library. The agent can accept a
request, find out what the library already holds, apply the owner's standing instructions, explain a
delay and come back with a question. The owner can close the conversation or switch agents and still
find the request, the answer they gave and the file it produced.

This calls for a rewrite of intake, curation and the operator experience. The existing file engine
is a strong foundation. It already knows how to resume a transfer, reject a mismatched episode,
protect a destination, verify a copy and remember an archived delivery. I would put a small,
versioned library interface in front of it and make Pi the first client. I would fund a deeper
engine rewrite only where a specific failure or measurement calls for one.

The approved strategy already assigns library choices to people and agents, and durable effects to
Hoardarr. The missing piece is an implementation of that agreement that a second agent can use
without learning the guest's operating procedures. [Hoardarr strategy](../../STRATEGY.md)

## Where the current experience breaks down

I used Playwright on the running board over the local tunnel. I visited all six main views, opened
an episode review and its agent handoff, browsed a series by season on a 390-pixel screen, and
searched the installed workflow reference for delivery. These counts describe one observation.

| Question                                   | What the board showed                                                                                                                                                                                | What that implies for the design                                                                                                                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do I need to do anything?                  | Home showed one decision. Attention counted seven issues. Five were transfer conditions and the seventh was one EZTV incident affecting 52 titles.                                                   | Give the human badge a precise meaning. Count questions the owner can answer. Keep the incident and affected titles linked in system health.                                             |
| Are my files arriving?                     | Transfers counted six downloads and zero waiting. Three of the six were waiting for release metadata, two had stalled after receiving some data, and one showed recent growth.                       | A downloader session, observed byte growth and a promise to the user are three different facts. Show the last confirmed progress and what happens next.                                  |
| Can my agent handle this?                  | For The Apothecary Diaries, two sources agreed on title and date but disagreed on S03E09 versus S01E57. The inspector offered a question containing a long review key to paste into Pi in the guest. | Open the agent on the selected case with the evidence attached. It can seek corroboration, leave the case open, or ask which numbering the owner uses. Guessing would spoil the catalog. |
| What did I ask for and what did I receive? | Library grouped shows by season. Activity distinguished locally available and archived copies. Home emphasized individual transfers and the download rate.                                           | Keep browsing and delivery history. Add a request view that can say “8 of 10 episodes filed” even when the individual transfers are long gone.                                           |
| Can I still inspect the machinery?         | Reference exposed operator commands, and searching the installed workflow steps surfaced delivery planning, publication and cleanup.                                                                 | Preserve this as a first-class destination. Add links from each request and decision to its evidence.                                                                                    |

I also tried two navigation sketches in an isolated browser tab. A conversation alone offered no
direct path to a pending decision or the reference. A second sketch put the conversation beside a
named question, recent requests and a visible Reference link. At 1440 and 390 pixels I could open
the question, follow a request to its delivery evidence and open the delivery workflow without
copying an identifier or scrolling horizontally. This tested navigation with example data.
Production writes, agent reasoning and user comprehension still need separate qualification.

## Where the architecture already points

- One-off intake already saves a resolved intent and an idempotency key. Request status derives
  completion from target membership and verified deliveries, including delivery history. But the CLI
  normally waits for a scoped media run after accepting the request. Pi must generate a key,
  remember it across a timeout and discover whether the write succeeded. Acceptance and execution
  need separate acknowledgments. [Request command](../../src/requests.ts) and
  [request model and progress](../../extensions/models/_lib/requests.ts)
- The dashboard, CLI and Pi each interpret some of the same operations. The browser builds an agent
  prompt, the command bridge recognizes some failures by matching stderr text, and the board keeps
  its own operation journal. Even the CLI imports part of the operation contract from the board.
  Authority for commands and their outcomes belongs below all three clients.
  [Board bridge](../../deploy/board/command.py), [board service](../../deploy/board/service.ts) and
  [operation descriptions](../../deploy/board/operations.json)
- Two Pi integrations already exist. One launches an interactive operator with a shell and a
  playbook. The other accepts a bounded identity question over a socket, invokes a pinned Pi with
  tools disabled, and checks the returned evidence. The media workflow releases ownership before
  calling the curator, and applying an answer obtains fresh ownership. Generalize this second
  boundary for unattended judgment. [Operator launcher](../../deploy/devvm/pi/launch.py),
  [curator](../../deploy/devvm/pi/resolve.py) and [workflow definitions](../../src/workflows.ts)
- Provider interchangeability already works at a different level. A Swamp behavior can implement
  discovery, search, downloading, network checks or delivery. A destination returns a receipt that
  Hoardarr checks before cleanup. Agent interchangeability belongs above this layer. A new harness
  should be able to use every installed destination without shipping its own file mover.
  [Provider contracts](../providers.md)

## Ownership in the proposed system

```text
Owner in dashboard or own agent client
          │
          ▼
Durable inbox ──► Installed agent adapter (Pi first)
          │                  │ interprets a request or proposes a decision
          │                  ▼
          └────────► Library commands and queries ◄──── CLI / dashboard controls
                             │
                     accepted intent or decision
                             ▼
               Swamp behaviors and media workflows
                             │
                  providers / Torlink / filesystem
                             │
                     observations and receipts
                             ▼
            Shared request, library and case views ──► owner and agent
```

**The agent owns interpretation.** It can decide that “get the rest” refers to the season already
discussed, compare that scope with the holdings, pick a permitted action and explain its choice.
“Keep getting new episodes” creates a continuing instruction. “Get this season” needs an explicit
end condition. Today a one-off season freezes aired episodes on its acceptance date. The strategy
also calls for a season through its finale. Give those promises distinct representations and echo
the chosen end condition at intake. Existing accepted requests retain their original cutoff.

**Hoardarr owns authority and memory.** Store the original message, accepted scope, originating
principal, standing rule, and any decision that affected the library. A conversation can point to
these records. Replacing the harness or discarding a transcript must still leave enough evidence to
answer “Why is this here?” For items already on disk or in flight, attach the request to the
existing catalog identity and delivery history. Two requests may share the same episode. Ending a
standing instruction must respect any other request for it.

**Swamp owns execution.** A command admits work under the current policy. A workflow acquires the
existing owner, invokes the providers, journals uncertain effects and commits verified results.
Torlink continues transferring between runs. Keep the current separation of network readiness and
local delivery so a provider outage need only delay the affected work. Model output cannot attest
that a file arrived. The destination receipt establishes that fact. This fits Swamp's existing job,
step and child-workflow model.
[Swamp workflow design](https://github.com/swamp-club/swamp/blob/main/design/primitives/workflows.md)

**The dashboard owns presentation.** It reads the same request and case views as the agent and calls
the same commands for an authorized owner. Home brings together the conversation, open requests and
questions. Library and Reference each have a permanent navigation entry. Inside Reference retain
Transfers, service health, operation history, timestamps, raw states, copyable identifiers, command
effects, installed DAGs and links to reports. A user can go straight from an episode to its transfer
evidence. A user who prefers browsing can still use the library with the agent offline.

## The contract a second harness would implement

Start with a versioned local command protocol on the management side of the appliance. Have the CLI
and board call the same implementation. Publish typed inputs, outcomes and supported capabilities
from the core. Provide a small stdio adapter for a harness that launches tools. A remote harness can
later use an authenticated management transport carrying the same messages. Pi-specific prompts,
model selection, credentials and conversation format belong in the adapter.

| Proposed operation             | What the caller supplies                                          | Required behavior                                                                                                                                                              |
| ------------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Find and inspect               | Title, year, optional episode or a handle from a previous result  | Matching local holdings, previous deliveries, current work and ambiguity. Distinguish a catalog read from a provider lookup that saves results.                                |
| Request or follow              | Chosen title, scope and end condition, originating message key    | A durable acknowledgment with a human label and handle. Replaying the same key and intent returns the same acknowledgment. A changed intent under that key returns a conflict. |
| Read work                      | A request, library item, open case or change cursor               | Progress, freshness, next action, who owns it, and links to supporting evidence. These reads run without acquiring the media lease.                                            |
| Answer a case                  | An offered choice and its evidence revision                       | Revalidate against current evidence and authority. A stale choice returns the refreshed case. Record who decided, under which rule, and what changed.                          |
| Preview and confirm an archive | Selected local deliveries, then confirmation of the exact preview | Return titles, paths and bytes. Bind approval to frozen file evidence, recheck at removal, and retain the receipt and archive history.                                         |

The core issues opaque handles for tools to round-trip. People see “The Apothecary Diaries · Season
3” and dated request or delivery labels. When titles collide, offer the year, series or episode
choices. Deep links and the inspector retain full IDs. Keep request identity, catalog identity,
provider aliases, evidence revision and transfer hash separate internally. They answer different
questions. Replacing them all with a short title would make retries and remakes unsafe.

For example, “Get Severance season 1, episode 3” arrives with a stable message key. The agent
resolves the series and calls the request operation. If an eligible delivery already exists, the
response links to it. If a transfer exists, the request follows it. Otherwise the existing media
workflow gets a chance to acquire it. A lost response triggers lookup or replay with the same key.
The user sees the title immediately after acceptance and can return to the same request from a
different client. Archiving a copy and downloading it again each require an explicit request.

### How an agent files into the existing library

Suppose the owner says, “Put the remaining episodes alongside the ones I already have.” Look up the
series, verified holdings, established series folder and episode coverage. Record the requested
scope against that series. Give the agent a choice of configured destinations if the owner has more
than one. Persist its choice and the rule that allowed it. The engine derives relative names with
the existing naming code, validates the manifest, and publishes through the destination provider. A
new spelling from a feed must still resolve to the same catalog identity. A collision with different
bytes opens a case and preserves the existing copy. A verified receipt tells the owner where each
new episode landed. This also bounds the initial product to holdings Hoardarr can account for.
Adopting arbitrary files placed on disk by other tools would require a separate inventory and
verification design. [Library naming](../../extensions/models/_lib/library_naming.ts) and
[organization rules](../how-to/organize-library.md)

## What runs all the time

Run a supervised inbox and an adapter that can wake on a message, an unresolved case or a material
change in evidence. The system can be available all day while making zero model calls during an
uneventful download. A client can submit text while Pi is down. Report “Message saved, awaiting
agent” until Hoardarr accepts a typed request. A configured external harness can claim the same
pending work after the previous claim expires.

Give messages a stable key at ingress, persist them before acknowledging, and checkpoint a consumer
cursor. Allow at-least-once delivery. Scope each proposed command key to the originating message and
action, and store the intent fingerprint. Use a short claim for _reasoning work_ so an abandoned
conversation can resume. Media ownership keeps its current fencing rules. A worker losing a
reasoning claim must have its late answer rejected or deduplicated. Rebuild pending work from
durable records after a crash between saving an intent and waking the executor. Combine pending run
triggers while a media run owns the installation. Respect admissions, disabled scheduling and
explicit deferral when deciding whether a request permits an immediate run.

Use the existing persistent Swamp datastore for intake messages and case records in the first
implementation. Let one intake behavior serialize claim and acknowledgment changes. Keep the
accepted request as the record of what Hoardarr agreed to do. If the adapter crashes after
submission but before marking the message handled, recover by replaying that command key. A cursor
helps a client discover changes, and a full read restores its view after the cursor expires. This
avoids a transaction spanning a new message broker and the catalog. Measure the cost of reading
pending work as the backlog grows before introducing another storage service.

Give each adapter a principal and an owner-configured allowance for requesting, following and
resolving cases. A claim grants access only to the relevant case and permitted operations. Keep
evidence from providers and filenames as data. Set a per-case attempt limit, a retry time and a
model budget. The current curator already batches related questions, checks evidence revisions and
backs off. A replacement harness can change its reasoning while using those rules. Private model
credentials stay with the selected adapter. The model connection uses the management route. Media
providers keep the appliance's VPN and storage boundaries. Qualify both routes with the agent
connected and disconnected.
[Curator retry and validation](../../extensions/models/_lib/identity_agent.ts)

The owner determines how much discretion to delegate. Choosing among permitted releases, retrying
after a provider recovers and reusing an existing copy are ordinary engine work. Resolving a catalog
ambiguity can use a bounded agent decision with evidence. Changing the weekly allowance, adding a
show outside a standing rule or removing the last local copy needs authority for that specific
effect. The owner can confirm the exact archive preview in conversation. Host recovery and
commissioning stay with the operator. A third-party harness receives scoped tools, with no need for
the interactive operator's general shell privileges.

## Simplify status by answering two questions

A request asks “Did you do what I asked?” The library asks “Where is the copy now?” They need
separate answers. A season can be partly delivered while a provider is down. Hoardarr can fulfill a
request in October and archive its verified copy in November. Both facts should remain visible.

Use one shared projection for the agent, CLI and board. Each request carries progress, a short
explanation, next actor, next eligible time if known, and the observation time. Derive these values
from existing request, catalog, transfer, archive and decision records. Cache them when useful and
retain the source revision or timestamp. The projection can be rebuilt.

| Current evidence                                                          | Default view                                                                      | Who acts next                                                                                                         |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Acknowledged request, busy executor, metadata cooldown or future air date | Waiting, with the reason and next known opportunity                               | Hoardarr                                                                                                              |
| Bytes advancing, seeding, verifying or filing                             | In progress, with the last observation and delivered count                        | Hoardarr                                                                                                              |
| Provider outage or stalled partial data                                   | Show which part of the request must wait. Health groups the condition by cause.   | Hoardarr retries under policy. Escalate if an operator can restore service or the owner's deadline requires a choice. |
| Ambiguous identity after available checks                                 | Ask one specific question with evidence and a “leave unresolved” choice           | Agent first, then owner if their judgment matters                                                                     |
| Verified delivery, later cleanup pending                                  | Request fulfilled. Library shows the verified copy.                               | Hoardarr retries staging cleanup                                                                                      |
| Local copy archived                                                       | Library shows when it left and retains its delivery history                       | Owner can request a new copy                                                                                          |
| Uncertain external effect, changed storage identity or interrupted writer | Affected work paused, with one installation-level explanation and a recovery link | Operator after inspecting the journal and proving ownership                                                           |

Leave mixed requests intelligible. “8 of 10 filed, one waiting to air, one needs your choice” is
more useful than picking a single worst status for the season. Distinguish an unavailable reading
from an empty queue. Keep raw states in Reference. Measure whether users can predict who acts next
before removing any technical detail from the default view.

## Delivery sequence and decision gates

1. **Unify the reads.** Extract request progress, availability, attention ownership and freshness
   into a shared read model. Start from `requestProgress`, board catalog joins and the existing
   review projection. Replay saved and fixture observations, including archived and legacy
   identities. Compare outputs with today's board and CLI. Every “filed” result must trace to a
   verified delivery, and every question counted on Home must offer a meaningful choice.
2. **Ship one complete request path.** Add the inbox, stable ingress key, acknowledgment and request
   deep link. Start with one movie or exact episode. Pi and a minimal second client must both
   submit, reconnect and explain the same request. Exercise a lost acknowledgment, duplicate
   delivery, active media owner, closed admissions, model outage and guest restart. Require a single
   accepted intent per replay and at most one acquisition of a shared title. Preserve today's CLI
   for scripts. This slice tests the central bet before changing the root DAG.
3. **Move curation behind the same interface.** Adapt the existing identity worker. Replay past
   cases with its proposed answers recorded and compare them with accepted evidence. Add expiring
   reasoning claims, scoped authority and a budget before enabling automatic decisions. A stale
   revision must never link an episode. Unresolved cases must allow unrelated titles to continue.
   Add the in-context question and Reference links to the board. Replace the manual shell handoff.
4. **Make standing instructions and archives first-class.** Model a finite season through its
   finale, an ongoing follow, and a frozen one-off separately. Give standing rules a version and
   define how ending a rule affects future work and shared targets. Initially translate existing
   configured shows into a read-only view of their rules. Choose one writer before enabling edits.
   Bring the existing frozen archive preview and confirmation into the same client contract. Require
   an expired preview or changed file to return to review. After an image replacement, verify the
   archive history and download an archived title again on explicit request.
5. **Change execution granularity where measurements justify it.** Measure time from acceptance to
   scheduling, time waiting for ownership, time spent hashing/copying and which work an item failure
   delays. The current workflow can overlap online discovery with serial delivery under one owner.
   If a large copy routinely blocks independent work beyond the owner's target, split preparation
   from a short fenced catalog commit, with durable per-delivery reservations and reconciliation
   after interruption. That change needs crash and competing-writer tests across file publication
   and cleanup. Keep it off the critical path to the new experience.

For rollout, introduce additive, versioned records. Existing catalogs, receipts, frozen requests,
archive evidence and Torlink state keep their identities. Represent historical entries without a
known request as existing library history. Shadow-read the proposed views before enabling writes,
then enable one intake writer per operation. Route legacy CLI and new clients through it. Keep the
ability to disable the adapter and use the existing board and operator path. Verify an older image
can read any newly written records before treating image rollback as safe. Ship native changes
through a new DevVM image with the persistent project and the owner's chosen backup and
qualification scope. [Native persistence](../explanation/storage.md)

Judge the first release by asking an owner to request a title, find the delivered file, understand
why another is waiting, answer an ambiguity, and inspect the underlying Swamp run. Track identifier
copy/paste, shell handoffs, human prompts per request, durable acknowledgment latency, model calls
on routine transfers and duplicate external effects after replay. Target zero manual identifier
transfers on those journeys, zero model calls for ordinary transfer progress and zero duplicate
effects under the replay tests. Measure latency on the appliance before setting a time target. A
scripted browser walkthrough establishes reachability. Have an owner try the tasks without
instructions to establish comprehension.

For the first implementation milestone, ask one agent for an episode, close it, reopen the dashboard
or another harness, and follow that request to the verified file and the Swamp run that produced it.
