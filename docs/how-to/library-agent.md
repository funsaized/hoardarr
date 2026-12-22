# Use your agent with Hoardarr

In the native terminal, select a title and press `a`. Type a question and press Enter. The agent
answers in the same pane. Type your follow-up there. Use Ctrl+J for a new line and Page Up to read
earlier turns. Chat can read library information. Use Add a title or Manage to change the library.

Press `Esc` to return to the library. A named session keeps your unsent draft. Press `t` to open a
saved conversation. If a reply fails, Ctrl+T opens the turn with its retry action.

## Give Hoardarr two jobs

Suppose you want to follow a season and find three short mysteries every Friday. You can ask for
both in one message. Check each result separately. You can also use these controls without a model.

1. Press `N` to find the show. Check the year, series ID, existing copies and season number. Choose
   the scope you want. Leave the final episode blank if you don't know it yet.
2. Press `R` for Requests. Check which episodes Hoardarr accepted. Set the finale once you know the
   last episode number. Stopping a follow preserves the episodes you already requested.
3. Press `B` for Briefs. Set the region, time zone, Friday schedule, genre, runtime and limit.
   Review the preview and save a suggestion brief. Press `G` to review Friday's picks.
4. Press `J` for Decisions and `X` for Transfers. Open Automation with `H` to see when Swamp can
   run. A deferred request needs a scheduled or manual run. Torlink continues active transfers
   between runs.

A saved message and a live reply can both precede acceptance. After a disconnect, check
**Operations** and the original key before trying again. Swamp keeps the durable conversation. The
private service carries reply progress without an HTTP endpoint.

Press `V` to check a delivery against its manifest. Restore an offline volume before deciding a file
is missing. Use **Report wrong release** on a title to exclude the release and keep the old receipt.
[Export and verify the files](archive-library.md) before you confirm removal.

## Create a discovery brief

Use the fields for firm limits. Storefront runtimes round up to whole minutes, so a film that runs
99 minutes and 30 seconds can miss a 99-minute limit. Review the evidence for each pick. Save or
pass on a suggestion, or request a specific copy. A one-time run and a recurring brief have separate
histories.

Keep new automatic acquisitions off on shared storage and live providers. Pausing or editing a brief
ends its previous revision's authority to request new copies. Requests that Hoardarr already
accepted stay in the queue.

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
4. Read `messages.get` with the message ID. A directly accepted request has a `requestId`. An owner
   choice records its result and any request or brief ID in the corresponding `plan` entry.
   `requests.get` takes that ID and returns target membership, deliveries and observed downloader
   time. The dispatcher reconnects a saved proposal to its accepted request after interruption. You
   can call `requests.accept` with the original message ID to do that explicitly.

A harness can also propose a rule. Send a question with empty `choices` and a `drafts` array in the
`work.reply` input. For example, use the ID and token from the claim in this input.

```json
{
  "id": "<message id>",
  "token": "<claim token>",
  "reply": { "kind": "question", "text": "Would Friday suggestions help?", "choices": [] },
  "drafts": [
    {
      "kind": "brief",
      "settings": {
        "text": "Suggest three mysteries every Friday",
        "cadence": "friday",
        "timezone": "America/New_York",
        "region": "US",
        "genres": ["Mystery"],
        "limit": 3
      }
    }
  ]
}
```

The owner can edit, save or decline each proposal. The writer only accepts an inferred request when
the original owner message explicitly names the same title and scope and the lookup produced one
exact match. The owner reviews other proposals in **Ask**. A harness cannot save a standing
instruction, turn on automatic requests or confirm removal. See the
[operation and role table](../reference/terminal-access.md) for the terminal, socket and operator
permissions.

A season or series request freezes the episodes aired by acceptance. A `follow` expands when
scheduled discovery sees newly aired episodes. Use `through-finale` with a season number to track
one season. Include `finalEpisode` when you know the last episode number. Without that number the
rule stays open. An owner can supply the number later. Through the operator's `library call`, send
`follows.finale` with the `id` and `revision` from `requests.get`, a positive `episode` number and a
UUID `key`. Keep that key for a retry. To stop a follow, send `follows.stop` with its current `id`
and `revision`. Both commands preserve the original request and its accepted episodes.

An external curator reads versioned identity questions with `cases.pending` and submits a verdict
with `cases.reply`. The next reconciliation checks the current evidence before recording the
decision.

`cases.get` reads saved evidence for an identity decision. In Actions, open **Repairs** to attach a
source incident to **Ask**. A later observation can change the evidence. Follow the link back to
**Repairs** to check which titles still need attention.

An agent can request an exact archive preview with `archives.preview` using a movie number or
`series`, `season`, `first` and `last` episode numbers. The operator confirms the verified preview
after exporting the files. [Archive procedure](archive-library.md)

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
