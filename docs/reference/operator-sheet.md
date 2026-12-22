# Operator sheet

Use `bin/hoardarr help` for flags. `--dir INSTANCE` selects a demo or Compose installation. For
native installations, use `devvm` on the host, then `sudo hoardarr-operator` in the guest. The
protected operator selects the installed guest configuration for you.

## Open the owner terminal

In the guest, run `hoardarr-terminal` as the installation account. In the Compose directory, run
`docker compose exec hoardarr hoardarr-terminal --dir /instance`. Use `:` to find Actions, `?` for
keys and `q` in navigation to detach. See [owner controls](terminal-access.md) for command effects
and permissions.

## Host: select and enter the VM

First [select the inventory and project](../how-to/devvm-cli.md#select-the-inventory-and-project).
DevVM selects the VM by project folder; check the production row's `FOLDER` in `devvm ls`.

| Host task                     | Command                                   |
| ----------------------------- | ----------------------------------------- |
| List VMs                      | `devvm ls`                                |
| Open the project's VM shell   | `devvm`                                   |
| Show its management hostname  | `devvm host`                              |
| Stop the project's VM         | `devvm stop`                              |
| Restart and open its shell    | `devvm restart`                           |
| Rebuild the application image | `devvm rebuild hoardarr`                  |
| Deploy the changed image      | `devvm update`                            |
| Inspect automatic boot        | `systemctl status hoardarr-devvm.service` |

[Pause work](../how-to/operate-native.md#pause-for-maintenance) before stopping or restarting. For
`devvm update`, follow the
[image deployment procedure](../how-to/operate-native.md#update-code-and-restart), including private
credential handoff. Application commands below run inside the guest shell.

## Guest: everyday commands

| Task                           | Command                                                  |
| ------------------------------ | -------------------------------------------------------- |
| Movie queue and library counts | `sudo hoardarr-operator movies`                          |
| Explain a movie                | `sudo hoardarr-operator movies explain TITLE_OR_TMDB_ID` |
| Native status                  | `sudo hoardarr-operator status`                          |
| Native catalog preview         | `sudo hoardarr-operator plan`                            |
| Refresh discovery and preview  | `sudo hoardarr-operator plan --refresh`                  |
| Manual reconciliation          | `sudo hoardarr-operator run`                             |
| Request command syntax         | `sudo hoardarr-operator request help`                    |
| Saved request progress         | `sudo hoardarr-operator request list`                    |

Allow at least three minutes for status reads. Keep long-running submissions and maintenance
commands in a persistent terminal and poll for completion. After a timeout, check the request ID and
saved workflow history before retrying with the same idempotency key.

The movie summary shows saved provider problems, rejection reasons and next search eligibility.
Archived deliveries count toward request history. To request a fresh local copy of an archived
movie, add `--download-again` to `request submit` with movie scope.

To replace a release on a movie request, read its current `items[].infoHash` with
`request status --id REQUEST_ID --json`, then run
`sudo hoardarr-operator request replace --id REQUEST_ID --hash CURRENT_TORRENT_HASH --json`.
Hoardarr excludes that hash for the movie, detaches it from the downloader while keeping its staged
files, and searches under the configured release policy. The result reports the alternate hash when
Hoardarr selects one. `downloaderConfirmed` indicates that the downloader accepted or observed it.
If the wrong movie has already arrived, use the same replacement command. A copy still in the
library shows `awaiting-archive`. Export any files you want to keep, then archive that movie by
catalog ID. Once the archive finishes, the next media run searches for another release. For a copy
you already archived, replacement starts the search immediately when the installation is free. Check
progress with the original request ID. [Archive a movie](../how-to/archive-library.md)

During selection and download, Hoardarr checks explicit TMDB and IMDb tags such as `{tmdb-123}` and
`[imdbid-tt1234567]` against known catalog IDs. A conflicting tag can trigger a retry within the
movie attempt limit. If the release label matches but the video shows another movie, report its hash
with `request replace`.

`plan` writes workflow history and reports. Use `status` and saved Swamp queries for read-only
inspection. `plan --refresh` can contact discovery services and update the catalog. `run` does real
acquisition and cleanup. A run can discover and submit downloads while it imports ready movies and
episodes into the library.

## Guest: maintenance

| Task                               | Command                                                 |
| ---------------------------------- | ------------------------------------------------------- |
| Close new admissions               | `sudo hoardarr-operator inhibit --reason "Maintenance"` |
| Open admissions after verification | `sudo hoardarr-operator admit`                          |
| Guest readiness                    | `sudo hoardarr-operator native-check`                   |

Follow the procedures to [resume](../how-to/operate-native.md#resume-after-vm-maintenance),
[change schedules](../how-to/operate-native.md#change-the-native-schedule) or
[take a complete snapshot](../how-to/backup-and-recovery.md#take-a-native-backup).

## Guest: services and diagnosis

| Task                    | Command                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------- |
| Guest daemons           | `sudo systemctl status hoardarr-terminal hoardarr-swamp hoardarr-torlink nordvpnd hoardarr-egress-guard` |
| Workflow failure report | `sudo hoardarr-operator swamp report get @swamp/workflow-summary --workflow media --json`                |
| Method failure report   | `sudo hoardarr-operator swamp report get @swamp/method-summary --model NAME --json`                      |
| Saved workflow history  | `sudo hoardarr-operator swamp workflow history media --json`                                             |

If a run fails, inspect its report, close admissions and prove writers have stopped. Then use the
recovery command for that owner. Preserve journals and leases while diagnosing it.

Keep admissions closed if storage is missing or changed, downloader state is corrupt, or the runtime
lacks qualification.

## Native paths

`P` is the inventoried project root.

| Native location                               | Meaning                                                 |
| --------------------------------------------- | ------------------------------------------------------- |
| `P/hoardarr.yaml`                             | Operator configuration                                  |
| `P/instance/datastore`                        | Preserved Swamp data and managed definitions            |
| `P/instance/control-plane`                    | Durable control-plane state                             |
| `P/state/maintenance/ownership`               | Owner and admission records                             |
| `P/state/maintenance/activation.json`         | Schedule activation bound to installation ID            |
| `P/state/maintenance/apply`                   | Configuration journals                                  |
| `P/state/torlink`                             | Downloader state, including torrent metadata            |
| `P/downloads`, `P/library`                    | Staging payloads and verified deliveries                |
| `P/runtime-home`, `P/secrets`                 | Private service home and credentials                    |
| `/var/lib/hoardarr/control`                   | Rebuildable guest ext4 checkout                         |
| `/etc/hoardarr`                               | Root-owned identity, commissioning and runtime manifest |
| `~/.hoardarr-host/config/devvm`               | Host DevVM configuration and registered layers          |
| `~/.hoardarr-host/data/devvm`                 | Host DevVM inventory, images and guest disks            |
| `~/.hoardarr-host/production-deployment.json` | Private host inventory/recovery paths                   |

Swamp listens on guest loopback port 9090, and Torlink on 9161. Use the `devvm` management shell for
application access.

[Back to the README](../../README.md#reference)

## Native Pi

Run `hoardarr-agent` in the guest. On the host, use
`devvm agent login pi --api-key --provider openai` to enter a key privately. Use
`devvm tools --json` to inspect the installed Pi version. Follow the image deployment procedure
before updating shared tools; enrollment rejects unqualified changes. See
[operator agent setup](../how-to/operate-native.md#open-the-operator-agent).

The operator uses `openai/gpt-6-luna` with `xhigh` reasoning.
