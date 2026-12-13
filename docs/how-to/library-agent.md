# Use your agent with Hoardarr

Use **Ask** from any page. Select a title first to attach it. Check the name beside the message and
remove it if you mean something else. Press Enter to send or Shift+Enter to start a new line. Press
`/` to focus the composer. A draft stays in this tab when you change pages. A saved conversation has
a link you can open on another device with access to your library.

## Give Hoardarr two jobs

Try this in **Ask**.

> Keep up with this season, find three short mysteries every Friday, and only bother me about
> choices you can’t make.

1. Choose **Review brief**. The draft interprets “short” as at most 99 minutes. Change that limit if
   you meant something else. Check the time zone and region. **Preview brief** starts no work.
   **Save brief** schedules suggestions.
2. Return to **Decisions** in **Today**. Select **Choose title and scope**, enter the show and check
   the match. Check the year, source, existing holdings and season number. Leave the final episode
   blank if you don't know it yet.
3. Open **Track request** to see the accepted episodes. Use **Set finale** once you know the last
   episode number. The follow ends when the request includes every episode through that number.
   **Stop following** ends future additions immediately. Both choices keep accepted episodes. For a
   single episode, try “Get Hoardarr Fixture Series S01E02” in a demo. **Library** also has **Add a
   title** if you prefer direct controls.
4. Check **Today** for decisions and new files. Routine checks and repairs stay in **Activity**. If
   progress stops, open **Transfers** for the last growth, the evidence behind a wait and the
   conditions for the next check. A completed download still needs verification.

A saved message, a live reply and an accepted request mean different things. Reopen the conversation
to see the recorded result for each part. While Pi is unavailable, you can still use the controls.
The native dispatcher handles exact named requests. Swamp runs the media schedule and Torlink
continues active transfers between runs. Open **Automation** to check when Swamp can run. A deferred
request needs an eligible scheduled or manual run.

For a movie you can identify without a provider lookup, select **Add a title**, choose a movie, then
select the option to use a title and year you verified. Check the source in the results. This
records your identification. A matching release still has to pass the installation's rules.

To check a delivery, select its receipt. On a local destination, **Check local files** compares the
files with the manifest. If the volume is available and every file in that copy is missing, you can
request that copy again. If you removed the copy deliberately, use **Get copy** from **Archived**.
If the volume goes offline, **Check copies** lists the affected records. Restore the volume before
checking individual files. No new requests follow from the outage. Before removing anything else,
[export and verify the files](archive-library.md).

If a movie you requested turns out to be the wrong release, open its title in **Library**. **Report
wrong release** excludes that release and leaves the file in place. You can find the title again
under **Check copies**. After exporting the file, open **Manage** and **Remove this copy**. Review
the paths, sizes and hashes. Only confirming removal reopens the request. The receipt stays in the
library.

A private reverse proxy must pass same-origin `POST /api/library` for sending messages and reading
conversations. Allow server-sent events on `GET /api/library/live/<message-id>/stream` for live
replies and on `GET /api/changes` for dashboard updates. Set `guest.boardOrigin` to the dashboard’s
HTTPS origin and keep the proxy on the private network.

## Create a discovery brief

Open **Discover** and choose **New brief** or **Edit example**. A one-time brief queues work when
you save it. Friday briefs become eligible at 10 AM in the selected time zone. A media run must
reach the brief step that Friday. **Run now** queues a separate occurrence. Open a past run to see
its original picks and evidence. **Ask about this** attaches the brief to a message.

Use the fields for firm limits. Storefront runtimes round up to whole minutes, so a 99 minute, 30
second film can miss a 99 minute limit. Preferences and exclusions match reported genres. After you
pass a film or mark a local match useful, you can preview a change to this brief’s genres. Only
saving the edit changes the rule.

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
[operation and role table](../reference/owner-board.md) for the browser, socket and operator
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

`cases.get` reads saved evidence for a dashboard item. In **Activity**, open **Repairs** to attach a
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
