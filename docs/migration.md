# Upgrade from the dashboard to the terminal

Use this guide for an existing Astra installation, including v0.11.0. A new installation can start
with the [first run](tutorials/first-run.md). Keep the schema version at `2` and retain the
installation ID, provider bindings, paths, owner account and schedule settings. Changing storage
locations is a separate operation.

The owner interface now runs in a terminal. The image no longer serves a dashboard or needs a web
tunnel. See [where each browser task went](reference/terminal-design.md#where-the-browser-jobs-go)
and [what the terminal can change](reference/terminal-access.md).

## Prepare a recovery point

1. Record the running image, package digest and configuration. Keep the old image and its matching
   recovery inputs. Build or load the replacement separately.
2. Close admission, disable scheduled work and stop new owner requests. Let accepted work settle.
   Check the original command keys, reports, leases and external effects. Resolve any uncertain
   ownership before continuing. A stopped process can still own a run.
3. Stop consumers and the downloader. Keep the old generation offline. For a native guest follow
   [pause for maintenance](how-to/operate-native.md#pause-for-maintenance). Save the encrypted
   credentials and local checkout history **before replacing the guest disk**. Retain the agreed
   [backup and recovery inputs](how-to/backup-and-recovery.md). Keep the private key on the host.
4. Record the catalog, file hashes within the chosen scope, queue, partial files, intentional
   pauses, pending decisions, verified deliveries and automation permissions. A hash inventory
   cannot restore a file. Protect exports as private installation data.

## Rehearse the catalog transfer

On a stopped local installation use the original CLI to export. Set `repo` to the checkout and
`work` to a private directory outside the installation and payload roots. Choose unused paths.
Native operators should use the [operator commands](reference/terminal-access.md#operator-shell) and
the project’s designated export and generation directories.

```sh
umask 077
bin/hoardarr library export --dir "$repo" --hash-files --out "$work/export"
```

The v0.11.0 exporter accepts `--hash-files`. On the terminal version, add `--mapping` to that
command for a record-by-record inventory in `mapping-v1.json`. It requires file hashing. Use the
replacement CLI for a separate rehearsal generation.

```sh
bin/hoardarr library import --dir "$repo" --from "$work/export" --into "$work/rehearsal"
bin/hoardarr library verify --dir "$repo" --from "$work/export" --against "$work/rehearsal"
```

Compare the original IDs, counts, digests, files and unresolved records. Import and verification
leave the active generation selected. An in-place image upgrade keeps its existing datastore. Keep
the rehearsal separate and never run two writers against the same project.

## Replace the application

- **Native DevVM**. Follow [image deployment](how-to/operate-native.md#update-code-and-restart).
  Check the selected inventory and image before `devvm update`. Rebuild the control checkout with
  the [verified history handoff](how-to/backup-and-recovery.md#rebuild-the-guest). Verify service
  identity, enrollment and network protection before resuming. The image owns the runtime.
- **Compose**. Preserve the private configuration, secrets, runtime home, instance, state and
  payload mounts. Compare the [Compose template](../deploy/compose/compose.yaml) with the installed
  file. Keep local mount choices and the same UID and GID. Set `HOARDARR_IMAGE` to the verified
  image, check `docker compose config --quiet` and follow the [Compose guide](how-to/compose.md).
  Starting the application runs `apply` and starts the command service. Keep scheduling disabled
  during verification.
- **Demo**. Use the new package with the same `--dir`, configuration and payload. After the checks
  above, run `bin/hoardarr apply --dir "$repo" --no-pull`. Open one service and attach the client as
  described in the [quick start](../README.md#quick-start).

Apply recognizes previously shipped dashboard files by digest. If it finds an unknown file or a
link, preserve it and investigate. Keep the recovery copy until verification finishes. On the host,
retire only the old installation's browser tunnel after the terminal is working.

## Decide whether to resume

Confirm that the installation has one active generation, one command service and one downloader.
Compare receipts, retained partials, history, queue ownership, deliberate pauses, authority and
limits with the frozen inventory. Check all unconfirmed results by their original keys. Restore only
the work the owner had enabled. A stale reading, missing history or unexplained difference keeps
admission closed.

**Before any write**, a failed check allows a return to the retained image and unchanged state.
**After a write**, including `apply --no-pull` or Compose startup, freeze the current state and
recover forward from the newest verified generation. Check interrupted apply journals and
[recovery procedures](how-to/backup-and-recovery.md) before changing ownership. Never replace a
newer catalog with an older one or repeat an uncertain external action.
