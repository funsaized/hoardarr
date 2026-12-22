# Terminal design

Hoardarr opens on Tonight. The selected title, its status and the next decision stay in view
together. On a wide screen the agent sits beside the list. On a narrow screen it moves below the
list. The bottom strip shows the subject of the next question and the keys that work in this pane.

Run `terminal/hoardarr --preset friday --motion Always` from the source tree to try the fictional
library. The tests compare the four 80×24 studies below with the cells drawn by the demo. The
fixture labels the session **Demo**. Its clock and status line reflect that choice.

![Tonight in the Friday demo](../images/tonight.png)

## Screen studies

Each numbered position below is one-based. The right seam is an actual cell. No hidden gutters. The
studies use narrow symbols and a terminal where ambiguous characters take one cell. Read the frames
top to bottom, with the text strip always above the bottom edge. The opening frames show one run
with a successful read between the first two frames.

### 80×24 at 240 ms

```text
   .                  ·                            .                     +     │
             *                     .                         ·                 │
       ·                  .               +                          .         │
                  ·                                    .                       │
                              ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄                                │
    ╺━━━━╸               ▄███████████████████████▄                ╺━━━━╸       │
                      ╺━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╸                          │
       ▄██  ▄██  ▄███             ▀▀▀▀▀▀▀▀▀                     ██▄  ██████▄   │
      ██   ██               ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀                     ██   ▀██ │
  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  │
     ██▀▀▀██              ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀                 ██▀██▄    │
    ██   ██  ██                 ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄                   ██  ▀██▄     │
   ▀                            ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀                            ▀   │
                      ─────────────────────────────────                        │
━━━╸   ╺━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━▀▄▀━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╸   ╺━━━│
                           ╱     ╱     │     ╲     ╲                           │
 ──────────────────────╱───────╱───────┼───────╲───────╲────────────────────── │
                   ╱         ╱         │         ╲         ╲                   │
               ╱           ╱           │           ╲           ╲               │
           ╱             ╱             │             ╲             ╲           │
                                                                               │
  Checking library · no reading yet                                            │
  Type a title  ▌                            Enter Tonight   Esc Skip          │
  / Find a title   ^G Ask  Tab Places             : All actions   ? Keys       │
```

### 80×24 at 1,080 ms

```text
   ·                   +                    .                    ·           * │
            .                   ▄▄▄▄▄▄▄▄▄▄▄▄▄▄           ·                     │
      *                  ·  ▄████████████████████▄                    .        │
                  .       ▄████████████████████████▄        +                  │
    ·                   ▄████████████████████████████▄                  ·      │
  ━━━━━━━━╸      ╺━━━━━▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀━━━━━╸       ╺━━━━━━━━   │
      ▄██  ▄██  ▄████▄    ▄██▄   ██████▄  █████▄     ▄██▄   ██████▄  ██████▄   │
      ██   ██  ██▀  ▀██  ▄█▀▀█▄  ██   ▀██ ██  ▀██▄  ▄█▀▀█▄  ██   ▀██ ██   ▀██  │
     ███████  ██    ██ ▄██  ██▄ ██▄▄▄██▀ ██    ██ ▄██  ██▄ ██▄▄▄██▀ ██▄▄▄██▀   │
     ██▀▀▀██  ██    ██ ████████ ██▀██▄   ██    ██ ████████ ██▀██▄   ██▀██▄     │
    ██   ██  ██▄  ▄██ ██▀  ▀██ ██  ▀██▄ ██▄▄▄██▀ ██▀  ▀██ ██  ▀██▄ ██  ▀██▄    │
    █▀   ▀█   ▀████▀  █▀    ▀█ █▀    ▀█ █████▀   █▀    ▀█ █▀    ▀█ █▀    ▀█    │
   ╺━━━━━━━━━━╸        ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀        ╺━━━━━━━━━━╸   │
                      ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀                      │
━━━╸   ╺━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━▀▄▀━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╸   ╺━━━│
                       ╱       ╱       │       ╲       ╲                       │
 ─────────────────╱─────────╱──────────┼──────────╲─────────╲───────────────── │
            ╱            ╱             │             ╲            ╲            │
      ╱               ╱                │                ╲               ╲      │
╱                  ╱                   │                   ╲                  ╲│
                                                                               │
  Live · 2 arrivals · Last Ferry 64% · 1 question                              │
  Type a title  ▌                            Enter Tonight   Esc Skip          │
  / Find a title   ^G Ask  Tab Places             : All actions   ? Keys       │
```

### 80×24 at 1,680 ms

```text
 HOARDARR  ▀▄▀    FRI 18 DEC   21:30            2 arrived   1 question   Live  │
──────────────┬─ Tonight ──────────────────────────────────────────── 0 marked ─
                  ARRIVED SINCE FRI 11 DEC         Year   Time    Verified     │
▌1 Tonight     ›  The Snow Line                    2019    88m    ✓ 18:36      │
 2 Explore        North Quay · S01E04              2026    44m    ✓ Wed        │
 3 Library                                                                     │
 4 Queue   1      IN FLIGHT                                                    │
 5 Review  1      Last Ferry                       1994    91m    ↓ 64%        │
                                                                               │
             ·              ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀    +                   │
       ╺━━━━━━━━━━╸            ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀             ·                │
          .                  ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀                            │
                 ·         ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀                           │
                  ╺━━━━━━━▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀━━━━━━━╸                  │
━━━╸ Agent ╺━━━━━━━━━━━━━━━━━━━━━━━━━━▀▄▀━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━│
                  ╱           ╱        │        ╲           ╲                  │
 ───────────╱──────────────╱───────────┼───────────╲──────────────╲─────────── │
      ╱                 ╱              │              ╲                 ╲      │
                                                                               │
                                                                               │
 21:29  Glass Orchard  Two episodes share that number.          1 pending      │
  Live · 2 arrivals · Last Ferry 64% · 1 question                              │
  Type a title  ▌                            Enter Tonight   Esc Skip          │
  / Find a title   ^G Ask  Tab Places             : All actions   ? Keys       │
```

### 80×24 at 1,920 ms and at rest

```text
 HOARDARR  ▀▄▀    FRI 18 DEC   21:30            2 arrived   1 question   Live  │
──────────────┬─ Tonight ──────────────────────────────────────────── 0 marked ─
                  ARRIVED SINCE FRI 11 DEC         Year   Time    Verified     │
▌1 Tonight     ›  The Snow Line                    2019    88m    ✓ 18:36      │
 2 Explore        North Quay · S01E04              2026    44m    ✓ Wed        │
 3 Library                                                                     │
 4 Queue   1      IN FLIGHT                                                    │
 5 Review  1      Last Ferry                       1994    91m    ↓ 64%        │
                                                                               │
 Collections      YOUR CALL                                                    │
   Snowbound      The Glass Orchard · S02E03       2025    48m    ? Match      │
   Friday                                                                      │
                  2 new copies    v Open file    + More like this    - Less    │
                                                                               │
━━━╸ Agent ╺━━━━━━━━━━━━━━━━━━━━━━━━━━▀▄▀━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━│
 18:36  The Snow Line  ·  Friday pick                      i Why this one?     │
        Mystery, 88 min. You asked for short films and marked Black Ice +.     │
        ✓ 2.1 GiB verified     v Receipt                                       │
                                                                               │
 21:30  Last Ferry   ████████████▊░░░░░░░ 64%    +16 MiB in 4s    seen 2s ago  │
 21:29  Glass Orchard  Two episodes share that number.          5 Compare      │
───────────────────────────────────────────────────────────────────────────────│
 a Ask about The Snow Line (2019)                        / Find   f Filter     │
 ↑↓ Move   Enter Open   Space Mark   r Releases   Tab Panes   : Actions  ? Keys│
```

Rows 1–2 carry the clock, freshness and active list. Rows 3–14 have a 15-cell rail, 64-cell content
area and the seam. Pointer at 16, mark at 17, titles at 19. `▌` stays by the destination while the
active edge moves. Row 15 remains the horizon. Rows 16–21 give the reason, outcome, measured
progress and a question. The bottom three rows hold the rule, attached subject and keys. Use the
spare rows for titles in a busy week. Keep the selected title and the question visible.

### Last light

The opening draws the Hoardarr lettering, sun and reflection with half blocks. The same three teeth
mark the agent pane when the list appears. The renderer clips the drawing above the input strip and
keeps the prompt in place during the handoff. In a small split, keep the title and reason visible
before adding secondary columns. In monochrome, the pointer, marks and status words still carry the
selection and outcome.

## One keyboard system

The five places answer different questions. Tonight shows what changed. Explore is where unknown
titles, collections of suggestions and brief editions belong. Library answers “what do I have or
have I had?” with current holdings first. Queue follows accepted work across stages and shows
receipts beside recent completions. Review contains only decisions I can resolve.

Press `1` through `5` to change places, `Tab` to move between panes, `Enter` to open the selection
and `Esc` to go back. Use `:` to search Actions or `?` for the keys in context. A mark selects a
row. Confirmation applies to the subjects named in the review. A completed transfer still needs a
file check before Hoardarr can call the copy verified.

### Where the browser jobs go

The terminal replaces the dashboard. These are the entry points for an installed library. The
[access tables](terminal-access.md) list the corresponding reads, writes and permissions.

| Former browser job                                            | Terminal entry point                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Today, arrivals, outstanding choices, storage notice          | `U` Arrivals or `J` Decisions                                            |
| Ask, subject, threads, reply, retry, saved proposal           | `a` Ask, `t` Conversations, then a turn or part                          |
| Add title, match local or provider identity, request status   | `N` Add a title, then `R` Requests                                       |
| Shelf, All, filters, sort, seasons, coverage and labels       | `Y` Library shelves, then a title or season                              |
| Personal artwork and display preferences                      | Artwork source on a title or Settings in Actions                         |
| Discover examples, criteria, run history and saved collection | `B` Briefs, `G` Friday, `T` Taste, `D` Different lineup                  |
| Transfers, stages, seed and timeline                          | `X` Transfers and seeds, then timeline or samples                        |
| Deliveries, file history, checks, recovery and removal        | `V` Deliveries, Check files, Preview removal, or `W` This week           |
| Wrong release and identity decisions                          | `J` Decisions or Report wrong release on a title                         |
| Failed searches, repairs and source incidents                 | Repairs, then source incident, affected title or Ask                     |
| Operations and run history                                    | `O` Operations, then Run history                                         |
| Feed, automation, connection                                  | Service feed, `H` Automation and health or `L` Review existing authority |
| Stats and reference                                           | `Z` Stats or Reference in Actions                                        |

## Performance and design review

The following targets define the test protocol. A measured miss stays a miss after an exception. For
historical context, the [browser measurements](../../tests/owner_perf/comparison.csv) used different
launch and presentation boundaries. Compare like states on the same profile.

| Gate on reference guest                                                       |                     500 titles |                   5,000 titles |
| ----------------------------------------------------------------------------- | -----------------------------: | -----------------------------: |
| Launch to accepting first key, all states, p95                                |                          50 ms |                          70 ms |
| Warm launch to useful current list, p95                                       |                         150 ms |                         250 ms |
| Restart to dated, navigable prior frame, p95                                  |                         500 ms |                         800 ms |
| Restart to strict current frame on healthy storage, p95                       |                            2 s |                            3 s |
| Cold or corrupt checkpoint to useful current library, p95                     |                            4 s |                           13 s |
| Local key to painted edit, movement or mark, p95                              |                          16 ms |                          25 ms |
| Remote key to paint at 80 ms RTT, p95                                         |                         130 ms |                         150 ms |
| Warm filter or uncached detail to correct rows, p95                           |                         120 ms |                         200 ms |
| New live sample to paint / actual daemon change to paint, p95                 |                 150 ms / 4.5 s |                   250 ms / 5 s |
| Durable change to paint, single / 250-record burst, p95                       |                      1 s / 2 s |                    1.5 s / 3 s |
| Confirmation to durable result for ordinary intake, p95                       |                          1.5 s |                            2 s |
| Reattach to same subject and reconciled known key, warm / restarted           |                      1 s / 3 s |                    1.5 s / 4 s |
| Mean idle CPU, one client / shared service including query children, one core |                      0.5% / 5% |                     0.5% / 10% |
| Private memory, client / shared service and children, peak                    |                   48 / 512 MiB |                 64 / 1,024 MiB |
| SSH per PTY, idle / active / whole slow intro                                 | 12 KiB/min / 12 KiB/s / 32 KiB | 12 KiB/min / 16 KiB/s / 32 KiB |

**Method.** Reuse `tests/owner_perf` seed 1473121, 120 episodes, six transfers, frozen times, mixed
names and the 1,891/13,323-resource starting census. Keep extra fault records in a named overlay.
Use the same four-vCPU, 4 GiB no-swap disposable guest and 9p project for comparison. Report host
load, profile, binary digests, terminal, locale, dimensions, color, SSH settings and fixture
revision. Compare equal input sequences on paired fresh fixtures. Run the fallback official Swamp
reader on demo and Compose too, report misses by profile and don't advertise unmeasured parity.

1. Warm means a confirmed worker, new PTY. Restart means a new worker with a valid historical
   checkpoint. Cold means no checkpoint or process caches. Run corruption separately. Also hold the
   source offline past expiry. Require an explicit stale badge within one paint of expiry, zero
   stale writes, and strict recovery within the restart budget from restored access. Test continuous
   input during cold startup. A placeholder never counts as a useful list.
2. Measure from process launch after SSH authentication, inject a known first key through a PTY and
   require it to appear once. Timestamp writes and decode output with an independent VT emulator.
   End at the first correct stable cell frame including selected identity, row state, reason,
   decision count, subject and enabled or blocked controls. Report actual presentation with an
   unedited recording too. Run startup with immediate skip for the service gates. Separately time
   the complete opening from launch, with a warm list usable by 2.1 s. Record readiness behind the
   art and the full visible delay. No subtracting startup failures.
3. Use 30 launches per state/size, 1,000 timed keys and at least 100 samples for each read, write,
   update and reconnect path. Report nearest-rank p50/p95/p99, worst case, dropped frames, missed
   inputs and timeouts as infinite. Reconcile against independent Swamp IDs and digests. Any lost or
   repeated effect fails regardless of percentile. For unknown external effects measure time to a
   visible hold, never call a timeout a successful recovery.
4. Correlate monotonic input, writer commit, sample, notice, query, frame flush and observed paint.
   Calibrate host/guest offset and report uncertainty. Include one and four terminals, 90-second and
   ten-minute returns, blocked subscriptions, 20 keys/s, 25 reply fragments/s, eight transfer
   changes/s in the synthetic stress feed and a 250-record burst. Count process launches and logical
   reads. Zero model calls or catalog inventories caused by navigation. Include the cost of periodic
   checks and writes. No typing gap over 100 ms locally during a healthy run.
5. Measure 30 minutes with zero, one and four viewers. Use cgroup CPU time divided by wall time,
   peak memory plus per-process proportional resident samples, and transport byte counters in both
   directions after handshake. Allow ≤32 MiB steady-state service growth and ≤5 MiB per client.
   Measure real SSH at 80 ms round trip and 512 KiB/s down, 128 KiB/s up, plus a 160 ms/64 KiB/s
   degraded run. At the latter require ≤300 ms p95 remote echo and preserved input. Test inside and
   outside `tmux`, an actual small split, resize storms, suspend and shell restoration.
6. Compare each frame and the final handoff against saved cells at all three sizes, 24-bit color,
   256 colors, mono, ASCII and reduced motion. Replay raw PTY traces including split paste and
   terminal controls. Compare incremental output with fresh full renders. Require an **unedited**
   fixture recording from shell launch to shell restoration, with a slow source, a real resize, a
   lost connection, reattach and receipt. Review at normal speed, reduced motion and over the
   constrained link. Reject a generic text banner, illegible chrome, fake activity, hidden help or a
   jump in the prompt. Keep evidence private.

**First-time test.** Give six keyboard users who haven't seen the keys a fictional library at 80×24,
half over SSH. No model, mouse or coaching. Ask them to find _Radio Salt_, explain the
recommendation, choose SOUTH instead of NORTH, recover a deliberately paused eligible job and locate
its verified file. Measure unassisted success, time, wrong turns and whether they can say what keeps
running after exit. Require at least five of six to complete all tasks within eight minutes, five to
find Actions in 30 seconds, everyone to distinguish suggestion from recurring authority and 100%
from verification, and no unintended effects. Replay on a light background and with motion off. Fail
review on any silent target change, hidden batch, lost draft on a normal reattach, unsupported
certainty, unauthorized acquisition, destructive ambiguity or inaccessible action. Redesign and
rerun with new participants.
