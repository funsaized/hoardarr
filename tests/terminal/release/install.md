# Install the local Hoardarr candidate

Use Linux x86-64, Bash, Python 3.11 or later, Git, coreutils, `flock`, `stty` and an ordinary user
account. The demo includes Node, Deno, Swamp, the pinned companion and the offline dependency cache.
Use your existing Swamp sign-in for the installed demo. The standalone tour works without one.

This kit covers local qualification. Keep it separate from your running installation. Leave paid
inference, schedules and new acquisitions off. Free space at a demo write boundary covers one
generated file. Keep live providers and 9p storage in suggestions-only mode. Reserve CPU headroom.
Both persistent readers timed out at 60 seconds on cold 5,000-title libraries with all four guest
CPUs busy.

## Open Tonight

In the kit directory, compare the first digest with the signed decision. Stop on any mismatch.
Extract into a new directory.

```bash
sha256sum SHA256SUMS
sha256sum --quiet -c SHA256SUMS
umask 077
install_dir=$(mktemp -d "$HOME/hoardarr-release-XXXXXXXX")
tar -xzf demo/hoardarr-linux-x86_64.tar.gz -C "$install_dir"
cd "$install_dir/hoardarr-linux-x86_64"
sha256sum --quiet -c SHA256SUMS
pwd
```

For the fictional Friday library run `./tour --preset friday`. To try the installed writer instead,
use these commands once. Keep the installation separate from the extracted package. Pick a new
location if this name already exists.

```bash
demo="$HOME/hoardarr-qualification"
./hoardarr init --profile demo --dir "$demo" --no-pull
./hoardarr doctor --dir "$demo"
./hoardarr run --dir "$demo"
./hoardarr status --dir "$demo"
./hoardarr run --dir "$demo"
./hoardarr-terminal --dir "$demo" --serve --enable
```

The first cycle stages the file. The next cycle verifies it and records delivery. Wait for `Ready`.
In another terminal, change to the directory printed by `pwd` and run

```bash
./hoardarr-terminal --dir "$HOME/hoardarr-qualification"
```

Press `:` for Actions or `?` for keys. Use `Y` to browse the library, `N` to find a title, `Esc` to
go back and `q` from navigation to detach. Reconnect with the same command. Use different
`--session` names for concurrent terminals. Over SSH, add `--ssh`. To reduce motion, add
`--motion Skip`. After a lost response, inspect **Operations** and the original key before taking
another action. A completed transfer still needs a verified receipt.

Detaching leaves the service running. Stop the foreground service with Ctrl-C once work settles.
Restart it without `--enable` for read-only use. The explicit fallback is `--serve --paged`. Reopen
with the client command above. The package's `app/docs/reference/terminal-access.md` lists
permissions and operator commands.

## Install another profile

- **Compose.** From the kit, run `docker load -i compose/hoardarr-compose.tar`. Compare the loaded
  image ID with `compose.image` in `RELEASE.json`. From the extracted package run
  `./hoardarr init --profile compose-vpn-local --dir "$HOME/hoardarr-instance"` for a new instance.
  Follow the Compose section in `app/README.md` for private files and ownership. Set
  `HOARDARR_IMAGE` in the instance's `.env` to the exact local tag in `compose.tags`. Check the
  rendered configuration, UID, GID, Gluetun network and every mount before starting services. From
  the instance directory use `docker compose exec hoardarr hoardarr-terminal --dir /instance`.
- **DevVM.** Use the pinned versions and a separate inventory as described in
  `app/docs/how-to/native-devvm.md`. The kit's `native` directory contains the prepared layer.
  Register its script and policy in that inventory. From the kit run
  `python3 native/serve_bundle.py "$(awk '$2=="native/runtime.tar.gz" {print $1}' SHA256SUMS)"`. In
  another shell with the same inventory, run `devvm build hoardarr` for a new layer or
  `devvm rebuild hoardarr` for a replacement. Check `devvm images` and stop the temporary archive
  server. Provision a new qualification project only once. On a commissioned guest, open
  `hoardarr-terminal` as the installation account. Keep an uncommissioned guest inhibited.

## Upgrade and recover

1. Preserve the old package, configuration, installation ID, matching recovery inputs and agreed
   backup scope. Close intake and schedules. Let current work finish, then stop consumers and the
   daemon. Confirm the lease is clear. Check every incomplete operation and its Swamp report.
2. At the frozen source use `library export --hash-files --out PATH` within the approved scope. Add
   `--mapping` on a supporting release. Use `library import --from PATH --into EMPTY` and
   `library verify --from PATH --against EMPTY` on a separate generation. Compare the original
   records, IDs, files, queue, pauses, history and authority with the replacement. Keep exports
   private. A hash inventory cannot replace a backup.
3. For a demo, keep the same `--dir` and payload. From the new package, run
   `./hoardarr apply --dir "$demo" --no-pull` only after the backup and inventory checks pass. For
   Compose, preserve the private volumes, user and network. Starting the application container runs
   apply. For native replacement, save the encrypted capsule and local checkout history **before**
   `devvm update`. Follow `app/docs/how-to/backup-and-recovery.md` to rehydrate and provision in
   rebuild mode with the verified history digest. Leave the recovery private key on the host.
4. Before writes, a failed check means returning to the retained image and unchanged generation.
   Verify history again. Treat `apply --no-pull` as a write. After writes, freeze and recover
   forward from the newest verified state. For demo and Compose, first restore a copy in a separate
   fenced generation. Reconcile original command keys, pins, budget, partials and receipts. Never
   overwrite newer state with an older catalog or retry an uncertain add.
5. If a native apply stops mid-transaction, keep writers stopped and admissions closed. Match the
   configuration lease owner with the interrupted journal in `state/maintenance/apply`. Check the
   phase, archives and external effects before using
   `sudo hoardarr-operator recover-apply --journal "$checkpoint"`. Set `checkpoint` to the absolute
   directory containing that journal. If ownership is uncertain, effects changed or a check fails,
   leave the lease intact and recover forward. A successful rollback leaves admissions closed.
6. Require one active generation, one command service and one daemon. Verify permissions and
   protection before restoring any previously authorized work. Keep deliberate pauses. Hold
   admission on any discrepancy, unknown effect or missing evidence. Production deployment needs
   separate authorization.
