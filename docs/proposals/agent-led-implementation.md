# Implementing the agent-led library

**I recommend a clean import.** Export the existing installation, import into a clean catalog
alongside it, and switch writers once. Leave the media files at their enrolled paths. Keep the old
generation as readable evidence. The new dashboard, agent interface, and catalog can then ship
together. The operation names below describe interfaces to build.

The first release should let an owner ask their own agent for an exact episode, close the session,
and find the request and its verified delivery in the dashboard or a different harness. Use the
native appliance as the deployment target and the offline demo for development. Keep the provider
contracts, Torlink, archive verification, VPN boundary, and Swamp workflow runner. The owner has
allowed breaking changes to software and interfaces and requires preservation of the library and
records. [Architecture assessment](agent-led-library.md)

## Decide what owns each fact

Use a new generation of the existing persistent Swamp datastore. This keeps the qualified native
write path on the persistent project and avoids introducing a second database to operate on the
guest's 9p mount. Expose one library contract to all clients. Store different facts separately where
they have different owners or lifetimes.

| Source of truth    | Write authority and contents                                                                                                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inbox message      | The intake behavior stores the owner's words, channel message key, actor, thread, and references to the selected item or earlier message. It also stores the current reasoning claim, the chosen command, or a clarification question.                                                      |
| Request            | The request behavior records accepted intent, originating message, resolved catalog identity, scope, cutoff or end condition, and frozen targets when applicable. A continuing follow records its rule and revision. The query layer calculates completion from its targets and deliveries. |
| Catalog item       | Library behaviors own the local identity of a movie, series, or episode, its provider aliases, parent series, episode coordinates, and established library folder. An alias can point to one item per provider and media kind. A title or path alone cannot establish a match.              |
| Delivery           | An immutable delivery record identifies the item, file manifest, verified destination, bytes, hash, time, and receipt evidence. A later archive or replacement references that delivery. Two deliveries of the same title remain distinguishable.                                           |
| Decision           | The case behavior stores the subject, evidence revision, permitted choices, next actor, and accepted answer with its authority. A provider incident may affect many requests. Link them to that one incident.                                                                               |
| Execution evidence | Swamp owns runs, reports and journals. Torlink owns the observed transfer session. The executor retains release attempts, cooldowns, pending effects, and cleanup checkpoints under existing ownership rules. These explain progress and support recovery.                                  |

“Fulfilled” answers a historical question about a request. “Available locally” describes a copy.
“Downloading” describes one attempt at an observed time. The first read model must show all three
when relevant. If historical evidence only proves that a delivery once existed, say so. A receipt is
evidence of publication at a point in time. A current filesystem check can establish whether the
copy still exists.

Keep the current stable local IDs wherever present. For rows that have only legacy keys, assign a
new identity once and retain a permanent typed mapping from installation, behavior, kind, and
resource name. Derive missing IDs deterministically from that typed source key and the enrolled
installation namespace. Store the mapping with the export and verify uniqueness on import. Never
merge equal titles or equal episode numbers across shows. Users see names, scope, and years. Tools
carry opaque handles. Reference accepts either the old identifier or the new one.

In generation B, turn the movie and episode behaviors into adapters over the catalog writer. Route
the request status join, archive claim, archive completion, replacement and identity resolution
through the same item and delivery identities before enabling those writers. Today `pipeline.commit`
validates a provider receipt and transitions the catalog, then `cleanup` runs separately. In B,
persist a delivery keyed by item and prepared publication attempt at that point. Reconcile a missing
catalog projection from the delivery record after a crash. Archiving appends the removal outcome for
that exact delivery. A subsequent download produces a new delivery. Disable old catalog transition
methods that can still mutate independent movie or episode rows. An automated call-site check plus
an effect-replay test should catch a missed writer.
[Current commit and cleanup](../../extensions/models/pipeline.ts) and
[archive worker](../../extensions/models/_lib/archive_queue.ts)

## A portable agent and an execution boundary

The guest runs a small management service for the inbox and library contract. The service writes
through typed Swamp methods. It can read status without starting a workflow. Pi is the first
adapter. A second, independently implemented stdio client must be able to complete the same request
using the published contract. An owner can start in their own client or send text through the board
to the selected adapter. Both paths produce the same durable records.

Start with one versioned JSON envelope over a private Unix socket, with a stdio wrapper for local
harnesses. Bind the principal and capabilities to the enrolled connection or service identity. The
adapter manifest declares its protocol version, supported duties, and how to invoke it. Keep
credentials and model settings with the adapter. The management gateway supplies only the case,
allowed choices, and necessary library tools. The existing board trusts its configured private
origin for writes. Treat that as a distinct owner surface. A newly connected harness gets its own
scoped principal. Expose maintenance and recovery through the operator path.

| First-release call                   | Input and result                                                                                                                                                                                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `capabilities`                       | Return protocol version, adapter duties, supported request scopes and allowed effects for this connection. A client can discover missing features before offering them.                                                                         |
| `messages.put`                       | Accept text, thread context and a stable sender-generated message key. Return a message handle after storage. Same principal, channel and key with the same content returns the same record. Changed content under that key returns a conflict. |
| `work.claim` and `work.reply`        | Claim one pending message with a time-limited token. Reply with a typed proposal, a short clarification and its choices, or an answer to a read-only question. Validate the claim generation and evidence revision when recording the reply.    |
| `library.find` and `titles.resolve`  | Search existing holdings and work first. External metadata resolution is a separate operation and may save candidates. Supply matching titles and years with candidate handles. A follow-up answer binds to the original ambiguity.             |
| `requests.accept` and `requests.get` | Accept a validated, chosen candidate and exact scope. Return the stable request handle and acceptance time. Read progress, next actor, observed time, current availability and evidence links without kicking the media workflow.               |

The first fixture is “Get Hoardarr Fixture Series, season 1 episode 2.” The existing smoke test
expects episode 102 and a verified file whose name contains `S01E02`. Use that fixture on both sides
of the new contract. The agent chooses the resolved series and episode. The engine reuses catalog
holdings, derives the destination under the existing layout, and verifies publication. A request to
file an episode with its series never conveys a raw filesystem path from the model.
[Existing end-to-end fixture](../../tests/requests_smoke.py)

### Three acknowledgments and two kinds of ownership

1. **Message saved.** The client persists the message key before its first send. The inbox writes
   the content before acknowledging it. An unavailable model leaves the message visible and pending.
   During fenced maintenance, return an explicit unavailable response to new writes.
2. **Request accepted.** Validate and save the chosen proposal under the current reasoning claim
   before allowing any effect. The engine accepts only that saved proposal. Derive the request key
   from the installation, original message, and action slot, independently of the agent or its
   session. The first release permits one acquisition per message. Confirm that the same key has the
   same intent fingerprint. Reuse the existing request behavior's candidate and replay checks. If
   the process dies between acceptance and linking the inbox message, replay the saved proposal and
   reconnect the existing request. A late agent cannot change a committed choice.
3. **Delivered.** After the destination returns a matching receipt, commit one delivery for the
   prepared item and publication attempt. Retry by this stable identity if the caller misses the
   acknowledgment. Recheck the manifest and destination before recording success after an uncertain
   publication. Save the delivery before authorizing staging cleanup. A duplicate request can
   reference that delivery without acquiring another copy.

Run model inference outside the installation lease. A reasoning claim can expire. Media ownership
requires the existing recovery proof before another writer can take over. Use one supervised
dispatcher to find durable accepted work eligible for an immediate attempt. It calls the validated
Swamp `media` workflow with the request scope. A busy owner delays the attempt. A lost run response
requires inspecting ownership, Swamp history, catalog and downloader observations before another
attempt. Persist the attempt reason and next eligibility. An ineligible or already served request
must not relaunch the same run on every poll.

Keep the existing distinction between a manual start, deferred work, and scheduled reconciliation.
With scheduling disabled, an explicitly requested immediate run can start once if admitted. Show
when a later reconciliation needs a manual run or schedule activation. Closing the model session
leaves already accepted requests available to Swamp. An ordinary scheduled transfer update uses zero
model calls. [Request execution today](../../src/requests.ts) and
[installation ownership](../explanation/locking.md)

## Build the export before changing a writer

The existing semantic inventory queries seven named behaviors. Its comparison focuses on catalog,
receipt, manifest and cleanup names. Requests, archive requests, and tracked-TV resources fall
outside that query. It also omits logs and reports. Extend it for this migration and retain its
current relocation contract for existing callers. A passing relocation comparison alone cannot
establish that the rewrite preserved the installation.
[Inventory reader](../../src/migration_inventory.ts) and
[existing comparison](../../extensions/models/_lib/migration.ts)

Export through Swamp's supported interfaces and the existing native maintenance and Torlink readers.
Produce a private manifest with installation identity, source image and schema versions, source
generation, capture boundary, record counts, and digests. Give every retained source record or
version a crosswalk entry with its source locator, digest, destination, and disposition. Include an
immutable, privately retained source generation for historical records the new engine does not
execute. Verify the history reader works with the old application services stopped.

| Export group                                                                                              | Import and proof                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Movies, series, episodes, provider aliases and tracked configuration                                      | Create catalog items and explicit rules. Preserve local-only movies and conflicting identities separately. Check both directions of every alias and parent link.                                                                                                                                                                                            |
| One-off requests, resolutions, pending expansion, accepted cutoffs and target sets                        | Preserve original text, keys, fingerprints, exact membership and pending work. Keep unknown historical origin as unknown. An old season request retains its acceptance-date cutoff.                                                                                                                                                                         |
| Current and previous deliveries, receipts, manifests, archive requests and confirmations                  | Import each delivery generation and each removal separately. Match item, path, bytes, hash, timestamp and archive scope. Preserve an incomplete archive for fenced recovery. Importing a confirmation must never trigger removal.                                                                                                                           |
| Files in the library, staging, partial transfers and Torlink state                                        | Record existing locations and the mapping to copies or in-flight attempts. Compare paths and sizes for the file inventory and existing hashes where available. Record verification coverage and access failures. Account for an unmatched file as an existing file of unknown provenance. Never organize, rename, remove, or reacquire files during import. |
| Release selections, provider incidents, cooldowns, rejected hashes, switches, reviews and prior decisions | Preserve enough evidence to explain a choice and resume the same work. Bind pending effects to their original item, transfer and revision. Account for consumed discovery budgets and request priorities before reactivating acquisition.                                                                                                                   |
| Swamp definitions, runs, retained versions, reports, board history, and installation controls             | Carry forward what the executor needs. Index the rest in read-only history with working Reference links. Include ownership, admissions, activation, configuration, storage identity, enqueue state and journals in the cutover inventory. Keep vaults and credentials in their existing protected recovery path.                                            |

For a record without an importer, retain its original bytes or preserved source artifact and a
readable entry in the crosswalk. Missing active dependencies, conflicting aliases, or uncertain
effects that could repeat a write block activation of the affected work. A historical ambiguity can
remain visible with its evidence. Older installations may have catalog delivery fields but no
surviving full receipt. Preserve those fields and their provenance. Never manufacture a receipt,
silently drop a record, or turn an archived copy into a new wanted item.

### Rehearse, switch, and recover

1. **Build on a copy.** Designate the old datastore as generation A and a separate empty target as
   B. Keep B isolated from live Torlink, provider credentials and writable production media.
   Redirect replayed effects to fixtures. Repeated imports of the same export must produce the same
   IDs, relationships and digests. Journal batches so a killed import resumes.
2. **Compare semantics and files.** Require complete source disposition, zero unexplained missing or
   extra records, valid request-to-item and delivery-to-receipt links, and matching covered file
   evidence. Compare known exceptions by identity and reason. Produce a machine-readable Swamp
   comparison report and a short human summary. Record which files the verifier rehashed under the
   chosen qualification scope. File counts alone cannot establish content integrity.
3. **Establish a consistent cutover point.** Record the owner's current admission and schedule
   settings. Stop new intake, inhibit media work, drain or recover the current owner, stop writers
   including Torlink before the final queue capture, and verify the fence. Take the agreed
   preservation copy of records and retain the chosen media backup scope. Regenerate the final
   export under the fence. Import into B and compare against that final manifest. Budget the outage
   using a timed rehearsal on a collection of comparable size.
4. **Select one writer.** Add an installation-bound active-generation manifest outside the
   disposable checkout. Publish it with the existing durable write primitive. Include generation,
   schema, allowed writer image and import-manifest digest. Teach host startup, provisioning, native
   checks, service startup, backup and restore to respect it. The current provisioner validates one
   specific datastore path. Change that check to validate the selected enrolled generation before
   switching. Fence the old VM at the host and expose A's records read-only to the history reader.
   An older image cannot enforce a generation marker it predates. Preserve the single enrolled media
   root. A restart during selection must yield A, B or closed admissions.
5. **Qualify B before enabling unattended writes.** Build and deploy the new DevVM image through the
   existing image process. Verify installation identity, storage paths, record parity, VPN and agent
   routes, archived history, current transfers, and the selected backup and qualification scope.
   Reconcile the live downloader and filesystem with B before allowing additions or cleanup. Run one
   authorized canary, trace it to a verified file, then restore the intended activation.
6. **Use the right rollback boundary.** Before B accepts any new message or performs a media effect,
   fence B and select the verified A image and generation. After the first new operational write in
   B, retain B and its journals and fence further effects. Recover forward on a compatible image by
   default. Returning to A now requires a tested reverse export of newer messages, decisions,
   receipts and effects, followed by reconciliation with actual files and Torlink. Restoring only
   A's old catalog could lose a request or repeat a removal.

The migration may retire v1 dashboards, generators and write commands. Preserve a working history
reader and the source export independently of the retired software. Track retirement of the legacy
store separately from acceptance of the new runtime.
[Native provisioning](../../deploy/devvm/provision.py), [native storage](../explanation/storage.md),
and [qualification procedures](../reference/qualification.md)

## Implementation backlog

Build four migration commands with distinct permissions. For example, the following names are
interface targets for implementation. Only the final command can change the active generation.

```text
hoardarr library export    --out EXPORT
hoardarr library import    --from EXPORT --into GENERATION
hoardarr library verify    --from EXPORT --against GENERATION
hoardarr library activate  --generation GENERATION --verified-manifest DIGEST
```

Export writes a private bundle and leaves the source read-only. Import refuses an active target and
resumes a partial target only when the source digest and schema match. Verify returns per-group
source and destination counts, crosswalk coverage, dangling references, discrepancies, file
verification coverage, and unresolved active effects. Activation rechecks the final source boundary,
matched installation, target digest and writer fence. A comparison of an earlier rehearsal cannot
activate a changed installation.

Review each numbered change independently. The first production writer switch happens at change 7.
Changes 3–6 run against fixtures or an isolated imported copy.

| Change                            | Implementation                                                                                                                                                                                                                                                       | Merge or release gate                                                                                                                                                                                                                                      |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Preservation inventory         | Extend the inventory reader and migration comparison report. Define export v2, the source crosswalk, fixtures for archived, local-only, active, ambiguous and unknown records, and a read-only export command.                                                       | An unknown resource and a removed request both appear in the diff. Export leaves catalog, files, queue and scheduling untouched.                                                                                                                           |
| 2. Canonical catalog and importer | Add versioned library schemas under `extensions/models/_lib`. Implement the generation importer, mapping and history reader. Register the behaviors in `src/install.ts`.                                                                                             | Two imports and an interrupted import have identical semantic digests. Existing archive, alias, request and receipt evidence round-trips. Every retained source entry has a disposition.                                                                   |
| 3. Library query and Reference    | Move the shared operation metadata below the board. Derive request progress, current copies, meaningful questions and freshness from library evidence. Adapt the board and CLI to the same query result.                                                             | A partially fulfilled request with an archived copy and a stale transfer observation renders correctly in both clients. The old identifier opens the imported record. Reference search, item links and workflow steps survive reload.                      |
| 4. Inbox and portable intake      | Implement the calls above, durable claim and saved-proposal replay. Split acceptance from the synchronous run in `src/requests.ts`. Package a scoped Pi adapter and a small independent client.                                                                      | Save a message with the model offline. Disconnect immediately after acceptance and recover it from the other client. Duplicate delivery of the message produces one accepted request. Competing adapters cannot apply different choices.                   |
| 5. Execute through Swamp          | Adapt catalog reads and transition methods in the movie/episode behaviors and `pipeline` to B. Preserve provider contracts, the existing media DAG, observation freshness and file checks. Wire in the dispatcher.                                                   | Offline fixture S01E02 reaches one verified delivery. Kill the process after provider add, publication and receipt commit in separate runs. Each replay reconciles existing effects and leaves one copy. Two requests for one episode share it.            |
| 6. Native integration and board   | Generate the management socket, dispatcher and adapter units in `src/native.ts`. Build Home, Library and Reference with deep links. Replace the copied shell prompt with an in-context case. Record fallback behavior for missing credentials or a disabled adapter. | Test with Pi and the independent harness. On desktop and mobile, send a request, reload, answer a clarification, find the file and open its evidence with zero identifier copy/paste. The browser and model can both go offline while Swamp finishes work. |
| 7. Migration and release          | Deliver the fenced cutover and recovery procedure above. Extend native startup, backup verification, and image compatibility checks. Rehearse an interrupted import and restarts immediately before and after generation selection.                                  | Reviewed final parity report, usable old history, a verified canary, preserved activation choices, and evidence that only the selected writer can run. Measure downtime and record the rollback boundary.                                                  |
| 8. Broaden autonomy               | Move the bounded identity curator onto the adapter contract. Add follow/unfollow, season-through-finale and exact archive preview/confirmation. Distinguish human questions from recoverable provider and transfer conditions.                                       | A stale answer cannot bind an episode. Ending a follow preserves other requests for shared targets. An expired archive preview or changed file requires a fresh decision. Historic scopes and past deliveries remain explainable.                          |

Changes 7 and 8 have a dependency on the installation's existing work. Before cutover, B must
continue every active v1 obligation, including configured follows and pending authorized archives,
through compatible deterministic execution or a verified drain before the final export. Change 8
adds the new agent commands for managing those features. A populated installation cannot launch with
old obligations stranded behind a future milestone.

Start the first change in the inventory test suite. Add a fixture containing an accepted request, an
archived previous delivery, a partial transfer, and a retained unknown record. Remove each in turn
from the candidate import. The comparison must identify each missing fact and its source. That gives
every subsequent change an executable definition of “preserve the library and records.”
[Inventory tests](../../tests/migration_inventory_test.ts),
[request tests](../../tests/requests_test.ts), and
[dashboard reference tests](../../tests/board_reference_test.ts)
