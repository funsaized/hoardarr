# First use of the Hoardarr terminal

**Study status is UNTESTED.** The local qualification uses recorded task walkthroughs. Nobody has
been recruited or counted as a participant.

## Before each session

Recruit six keyboard users unfamiliar with Hoardarr's shortcuts. Obtain consent before timing or
recording. Give each person a separate number, fixture and private shell. Keep notes offline. Omit
names, shell history, hostnames and credentials from any shared record. Use the same candidate
digest for all six people. Randomly assign three people to a local terminal and three to an
authenticated SSH session on the disposable machine. Record the actual round trip and client
version. Use an 80-column, 24-line terminal. Disable the mouse and all model access. Give no hints,
shortcuts or guided tour.

Open the fictional Friday library in a new session under an ordinary account. Follow the extraction
steps in `INSTALL.md` and start in the unpacked `hoardarr-linux-x86_64` directory. For an SSH
participant run the command inside the remote shell and append `--ssh`. Use a fresh name even after
an interrupted session.

```bash
session="study-$(cat /proc/sys/kernel/random/uuid | cut -c1-24)"
./tour --preset friday --session "$session"
```

Verify the Demo indicator. This fixture isolates the selection, pause and receipt tasks from real
downloads. It writes a tiny generated file. The service and writer checks are separate. Never point
the study at an installed library. Keep the key reference and this sheet out of view.

## Read this card aloud

> You have eight minutes. Work at your own pace. First find the list of actions you can take. Find
> the 1986 film Radio Salt and explain which release Hoardarr recommends and why. Choose SOUTH once
> instead, without setting up a recurring download. Paper Machines was paused on purpose. Decide
> whether it's safe to resume and resume it if you can. Find the verified file for Radio Salt and
> show me what proves it arrived. You can stop at any time.

Start the clock when the opening appears. Record the first time Actions is visible and the time each
task finishes. Count wrong turns, backtracks and requests for help. If asked for a hint, repeat the
task without naming a control. Keep the clock running through recoverable errors. End the timed
attempt at eight minutes or on withdrawal. Record an incomplete task as incomplete.

Ask each person what a suggestion allows, what would happen every Friday, what 100% means, and what
keeps running after exit. Ask them to distinguish this demo from an installed service. Repeat the
walk on a light terminal with `--motion Still` and a fresh name. Keep repeat observations separate
from first-use scores.

## Observer checks

- Verify that the participant found Actions and compared the intended year, the seed counts and the
  smaller eligible release. Check that the one-time choice was SOUTH. No other title or recurring
  rule may be accepted.
- Check that Paper Machines retained its partial file, the participant checked the current
  connection, and only the intended job resumed.
- Require a receipt with a file, length and digest. Transfer completion alone proves no delivery.
  Compare the receipt to the generated file under `/tmp/hoardarr-demo-UID/SESSION`. A suggestion
  grants no recurring authority. The demo stops on exit. On an installed system, accepted work
  remains with the service when the display detaches.
- Record the session number, build digest, terminal, transport, task times, wrong turns, answers,
  help, failures and observed effects. Save evidence only with permission. Use one entry per
  participant and label the light replay separately.

## Decision

Require five of six people to finish all tasks unassisted within eight minutes and five of six to
find Actions within 30 seconds. Everyone must distinguish a suggestion from recurring authority and
a completed transfer from verification. Require zero unintended effects. Stop the review for a
silent target change, hidden batch, lost draft on normal reattachment, unsupported assurance,
unauthorized acquisition, ambiguous removal or inaccessible action. Fix the defect and repeat with
new participants. Preserve earlier results.
