# A local query session for Swamp

Has any resource changed since the last complete reading? Which bodies does the reader need to
fetch? A terminal that follows a library needs to answer both questions frequently. Starting a
process per page makes even an unchanged library expensive to watch. A file timestamp or a notice
alone can't answer either question.

Hoardarr starts a pinned query process alongside the terminal service. Native and Compose use
`swamp-reader` (`.hoardarr.4`). The
[session patch](../../deploy/devvm/patches/swamp-query-session.patch) adds the original interface to
the native writer (`.hoardarr.2`). The
[comparison patch](../../deploy/devvm/patches/swamp-query-revisions.patch) adds exact matching and a
connection-local change hint to the reader. Both build on the same upstream revision (`363a1dad`).
Compose keeps the upstream writer. A reader cannot authorize a write.

## Who can query the catalog

The patched CLI accepts `swamp data query --session --json`. It authenticates once per process and
reads a local, single-namespace v2 filesystem store. It rejects remote options, a different engine,
a foreign namespace or a changed store. Hoardarr owns both pipes. Terminal clients cannot send query
expressions.

The upstream CLI at `363a1dad` has no session switch. At the pinned revision the remote `data.query`
handler supports a projection, but the protocol limits an expression to 4,096 characters and a page
to 10,000 results. Hoardarr's projection takes 10,687 characters. The worker capability interface
separately rejects projections. Neither upstream interface compares two complete local inventories
in a transaction.

## Protocol

Send one UTF-8 JSON object per line. Wait for a reply before sending the next request. The initial
reply includes `session: 1`, a binding to the canonical datastore path and, when available,
`compareInventory: 1`. Bindings and inventory IDs are local identifiers. Neither grants access.

- A predicate, a projection and a positive limit request a sorted reading with the existing CEL
  semantics. Page limits are conservative. Treat any limited result as incomplete.
- A hint request returns an opaque value or null. On the same connection the reader can combine
  SQLite's data version with the shared writer tracker. A path or file replacement invalidates the
  session. A matching value says nothing about completeness.
- An inventory request supplies behavior names, resource specifications and a limit. Populate the
  catalog if necessary. Within one read transaction, check the namespace, select the records marked
  `is_latest` and sort by creation time with the catalog's identity tie breakers. Include namespace,
  behavior name, normalized type, behavior ID, specification, data name, independent data ID,
  version, creation time and size.
- A client can include the previous complete inventory ID in `compare`. Generate a new inventory.
  Compare the count and every field of every tuple. Return `matched`, the count and `limited: false`
  only on exact equality. Otherwise send the new descriptors and a fresh ID for a complete result.
  Cache one complete comparison per connection. Discard the client's comparison on scope change,
  disconnect or process rotation.

The first implementation sorted every inventory and constructed new arrays even for an exact match.
The revised reader asks SQLite to encode the full tuples as JSON arrays in scan order. It compares
the entire byte string and the count against the previous complete scan. Equal sequences must
produce the same result under the defined sort order. When any byte differs, including after a
change of scan order, it reads the sorted descriptors in the same transaction. It caches only
complete, immutable results. A change to the scan order can cause extra work. It cannot hide a
changed tuple. The reader creates no tables or indexes in the store.

The reader limits a request to 512 KiB and an inventory to 150,001 rows. Hoardarr rejects replies
larger than 128 MiB and requires fewer than 150,001 rows. The CLI ends a session after 20,000
requests or 30 minutes, checked at each request. The client rotates earlier at 18,000 requests or 25
minutes. A new process authenticates again.

The application owns the check interval. Hoardarr checks hints every 200 milliseconds and starts a
new comparison after 750 to 1,000 milliseconds, depending on the number of descriptors. The
comparison still runs when there are no viewers. After a hint changes, the worker checks again in
120 milliseconds. If the hint keeps moving, the worker waits for two quiet intervals. It tries a
complete read after at most 14 intervals and checks again before fetching changed bodies. A commit
notice ends the wait at the next interval. A clock correction or a long read cannot extend the
20-second limit on source evidence.

The original session lacks the comparison capability. On a local store without a write tracker,
Hoardarr also checks the newest in-scope ID. A different ID schedules a full read. It still takes a
full inventory to detect deletions or changes that leave the newest ID intact. To bound memory
during sustained updates, the application replaces the original query process after it returns 4,096
targeted rows, counting both projected data and verification reads. It waits for publication before
replacing the child. Quiet inventory checks consume none of this allowance.

## Recovery and review

A write notice revokes the displayed evidence. A changed hint schedules work. Neither can make a
page current. Fetch changed bodies by immutable ID, then recheck the selected descriptors. A name
and version alone can point to a new resource after deletion and recreation. Retry after any change
to the installation, generation, inventory fence or hint. Keep the observation time from the start
of the complete inventory.

To review this independently, build both variants with
[the terminal guide](../how-to/terminal-demo.md#test-with-disposable-swamp-data). Compare complete
descriptors and projections with the official CLI before and after fixture writes. Exercise equal
timestamps, missing bodies, renames, removals, empty scopes, store replacement, repeated inventory
IDs and truncated replies. Measure idle CPU with the child included. Keep the existing one-shot CLI
and its error behavior intact.

Before adding a storage engine, specify how it produces a consistent snapshot and how the reader
detects a replacement. For shared or remote stores, also define when to renew authorization and
which resource limits apply.
