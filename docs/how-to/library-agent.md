# Use your agent with Hoardarr

Open the terminal in **Night Shift** on the native dashboard and send a request such as “Get
Hoardarr Fixture Series, season 1 episode 2.” Hoardarr saves the original message and gives it a
link you can reopen. If a title matches several releases, the agent can ask which one you meant.
Reply in the same conversation to keep the earlier turns in context. Press Enter to send or
Shift+Enter for a new line. The terminal displays Pi’s words as they arrive and shows when a title
lookup starts.

Open **Transfers** to see what’s downloading, waiting or seeding. Each active download shows its
progress and measured speed. Select a title for its transfer history. **Catalog** lists movies,
series and episodes with a distinct icon and color for each. Filter by type or availability, then
sort by title, release date or delivery date. **Reference** includes provider incidents, commands,
workflow steps and imported record identifiers.

The native guest runs the inbox dispatcher while the Swamp service is active. Pi interprets
messages. Swamp resolves catalog identities, accepts requests and executes the media workflow. The
existing schedule reconciles downloads. A deferred request waits for a scheduled or manual run.
Stopping the browser or the model leaves accepted work in the datastore.

Open **Stats** to see received bytes, verified deliveries, active transfer minutes and current
library coverage. Select a range or a delivery to inspect it. The terminal can answer questions
about these readings. Select a catalog item to rename it, get a missing copy or preview a removal in
the terminal. Confirm a removal against the verified file list.

A private reverse proxy must pass same-origin `POST /api/library` for sending messages and reading
conversations. Allow server-sent events on `GET /api/library/live/<message-id>/stream` for live
replies and on `GET /api/changes` for dashboard updates. Set `guest.boardOrigin` to the dashboard’s
HTTPS origin and keep the proxy on the private network.

## Create a discovery brief

Open **Discovery briefs** on the Library page to enter the search and choose a cadence. A Friday
brief runs at 10 AM in its selected time zone. **Run now** queues a separate occurrence. **Ask
terminal** opens the selected brief so you can change its cadence, pause it, or run it again in
plain language.

A new brief suggests picks for review. Choose automatic requests in the brief when you want it to
acquire eligible picks. Pausing or editing the brief ends its previous revision's authority to
request new copies. Accepted requests stay in the library queue.

Open **Why this?** to review the source links and outstanding facts. **Save** keeps a pick in the
brief's collection and **Get** requests a copy. **Pass** dismisses a pick for the brief and **Undo**
restores it. When the title has a verified copy, **View file** opens its receipt and file manifest.

From an operator terminal, use the same JSON interface with `briefs.list`, `briefs.get`,
`briefs.save`, `briefs.run`, `briefs.pause`, `briefs.resume`, and `briefs.decide`. Use the current
revision for changes, the run and pick IDs for decisions, and the same command key after an
interrupted run request.

## Connect a harness

Set `guest.inboxAgent` to `external` in the installation configuration to let your harness claim
inbox messages. Set `guest.adapterUser` to its existing guest Unix account if it runs under a
separate account. Regenerate the guest units using the native configuration procedure. The library
socket accepts connections from the configured account. Pi is the default when the setting is
absent. Your harness can run anywhere it can reach its guest account over the existing management
connection.

Start `hoardarr-library` in that guest account. Send one JSON object per line. Read the response
before sending the next line. The first call lists the operations permitted on this connection.

```json
{ "version": 1, "op": "capabilities", "input": {} }
```

To save a message, generate a key in the client and persist it before sending. A retry with the same
words and key returns the same message. Each reply has an `ok` flag and a `result` or `error` field.

```json
{
  "version": 1,
  "op": "messages.put",
  "input": { "key": "fixture-episode-1", "text": "Get Hoardarr Fixture Series S01E02" }
}
```

1. Call `work.claim` with an empty input or the saved message `id`. An empty queue returns `null`.
   Keep the returned claim token. The claim expires after three minutes.
2. Use `library.find` with `text` to search holdings. Use `titles.resolve` with `mediaKind` (`movie`
   or `tv`), `query` and an optional `year` to obtain candidates.
3. Call `work.reply` with the message `id`, `token` and a `reply`. For an acquisition choose
   `{"kind":"request","proposal":{"resolutionId":"…","tmdbId":1,"selection":{"scope":"episode","season":1,"episode":2}}}`.
   Use the selected candidate's `localId` in place of `tmdbId` for a local identity. For a question
   use `{"kind":"question","text":"Which title?","choices":["First title","Second title"]}`. Pass
   the question's message ID as `parent` when submitting the answer. A read-only answer uses
   `{"kind":"answer","text":"…"}`.
4. Read `messages.get` with the message ID. Once accepted, the response includes `requestId`.
   `requests.get` takes that ID and returns target membership, deliveries and observed downloader
   time. The dispatcher reconnects a saved proposal to its accepted request after interruption. You
   can call `requests.accept` with the original message ID to do that explicitly.

A season or series request freezes the episodes aired by acceptance. A `follow` expands when
scheduled discovery sees newly aired episodes. Use `through-finale` with a season number to track
one season. Include `finalEpisode` when you know the last episode number. Without that number the
rule stays open. To end a rule, send `follows.stop` through the operator's `library call` with the
request ID and the revision from `requests.get`. Previously accepted targets retain their history.

An external curator reads versioned identity questions with `cases.pending` and submits a verdict
with `cases.reply`. The next reconciliation checks the current evidence before recording the
decision.

`cases.get` reads saved evidence for a dashboard item. An agent can request an exact archive preview
with `archives.preview` using a movie number or `series`, `season`, `first` and `last` episode
numbers. The operator confirms the verified preview after exporting the files.
[Archive procedure](archive-library.md)

Use `history.find` to look up imported titles, IDs and record names. The operator can pass a
result’s `group` and `locator` to `history.get` to read the retained evidence.

## Select a migrated generation

Use the enrolled project and native operator inside the guest. Record the current activation,
schedules and admissions. Drain the installation, stop the writers and take the installation's
agreed recovery copy. Keep the prior image, datastore and encrypted recovery capsule.

```sh
sudo hoardarr-operator library export --out "$PROJECT/instance/library-exports/cutover"
sudo hoardarr-operator library import --from "$PROJECT/instance/library-exports/cutover" --into "$PROJECT/instance/library-generations/agent"
sudo hoardarr-operator library verify --from "$PROJECT/instance/library-exports/cutover" --against "$PROJECT/instance/library-generations/agent"
sudo hoardarr-operator library activate --generation agent --verified-manifest "$DIGEST"
```

Use the digest returned by verification. Export, import and verification run independently of
selection. Activation checks the current frozen source again and leaves admissions closed. A pending
switch blocks service startup. Repeat the identical activation to finish a pending switch. After the
first write on the selected generation, recover forward with its records and journals. Qualify the
exact DevVM image and restore the recorded activation and schedule settings before resuming
unattended work. [Native operations](operate-native.md)

The history reader keeps its disposable SQLite index on the native guest filesystem. After an image
replacement, the first historical lookup rebuilds that index from the retained datastore. Before
reopening admissions, use `history.get` to retrieve an older catalog version. Check its version
against the export and inspect the payload.
