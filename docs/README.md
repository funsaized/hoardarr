# Hoardarr documentation

Start with the [Friday tour](how-to/terminal-demo.md) for a fictional library, or
[run your first reconciliation](tutorials/first-run.md) to watch the demo deliver a file. If you
already run the dashboard, read the [upgrade guide](migration.md) before changing an image.

## Use the library

| Task                                                   | Guide                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Open the terminal, find an action or check permissions | [Commands and permissions](reference/terminal-access.md)                        |
| Ask about a title or review standing instructions      | [Use your agent](how-to/library-agent.md)                                       |
| See how the terminal handles a lost reply              | [Recover a confirmed episode](reference/terminal-commands.md)                   |
| Compare releases and keep a partial download           | [Hunting and reservations](reference/terminal-hunting.md)                       |
| Check deliveries, stages and pauses                    | [Library and queue recovery](reference/terminal-recovery.md)                    |
| Review suggestions, spending limits and consent        | [Curator controls and tests](reference/terminal-curator.md)                     |
| Rename files or retire a local copy                    | [Organize](how-to/organize-library.md) and [archive](how-to/archive-library.md) |

## Install and operate

- [Compare supported versions](reference/compatibility.md) and
  [choose a profile](../README.md#run-modes).
- [Install Compose](how-to/compose.md) or [build a native DevVM](how-to/native-devvm.md).
- [Select the VM](how-to/devvm-cli.md), [operate the guest](how-to/operate-native.md) and
  [look up an operator command](reference/operator-sheet.md).
- [Configure providers and limits](reference/configuration.md) and
  [try a schedule](tutorials/running-and-scheduling.md).
- [Back up, rebuild or recover](how-to/backup-and-recovery.md). Keep private installation data and
  the matching software together for recovery.

## Understand the system

- [Architecture and tools](explanation/tools.md) and [terminal design](reference/terminal-design.md)
- [Query sessions and freshness](explanation/query-session.md)
- [Scheduling and ownership](explanation/scheduling.md) and
  [operations that can overlap](explanation/locking.md)
- [Storage and verified delivery](explanation/storage.md)
- [VPN and management traffic](explanation/networking.md) and [security boundaries](../SECURITY.md)

## Build and verify

- [Contribute a change](../CONTRIBUTING.md), [write a provider](providers.md) or
  [check documentation](how-to/documentation-style.md).
- [Review terminal qualification](reference/terminal-qualification.md), including timing misses, the
  user study and the dashboard retirement decision.
- [Qualify a native installation](reference/qualification.md) and
  [prepare a release](how-to/release.md).
- [Check bundled software notices](../THIRD_PARTY_NOTICES.md) before redistributing a build.
