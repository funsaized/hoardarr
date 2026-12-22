# Build and provision a native DevVM

This is the image builder and initial installation guide. For an existing installation, use
[DevVM startup](devvm-cli.md) and [native operations](operate-native.md).

This build puts NordVPN, Torlink and Swamp in a disposable Ubuntu guest while preserving host
networking. It needs Linux x86-64, KVM, systemd and Btrfs project storage. [Compose](compose.md) has
a shorter installation path.

You'll build a public layer, test a disposable qualification VM, then provision production with
separate credentials. There is no preconfigured VM disk. Allow time for the
[qualification gates](../reference/qualification.md), including a physical host reboot and restore.

## 1. Prepare the build environment

Use the exact revisions in [`pins.json`](../../deploy/devvm/pins.json). Install DevVM from its
[pinned source](https://github.com/devvmhq/devvm/tree/e9bd270398730bf0f7ffe44e8f78f5da323daeb7),
Lima 2.3.0, Node 22.21.1 and Deno 2.9.8. Keep DevVM's config/data directories separate from other
VMs. From the source checkout on the physical host, select that isolated inventory:

```sh
export PATH="$HOME/.hoardarr-host/tools/bin:$PATH"
export XDG_CONFIG_HOME="$HOME/.hoardarr-host/config"
export XDG_DATA_HOME="$HOME/.hoardarr-host/data"
export DEVVM_LIMA_HOME="$HOME/.hoardarr-lima"
devvm --version
devvm doctor
devvm ls
```

Keep these exports in the host terminal used for the build. The [DevVM CLI guide](devvm-cli.md)
explains inventory and project selection. Its Ubuntu base must match the pinned release and the base
package versions in `deploy/devvm/base-dependencies.json`.

## 2. Acquire the runtime files

Use a private build directory on Linux x86-64. Install Python 3.11 or later, Git, curl and patch.
Set `artifacts` to the directory that `prepare-layer.py` reads. This example uses `/private/build`
throughout. Replace it with a location owned by the build account.

```sh
umask 077
artifacts=/private/build/artifacts
mkdir -p "$artifacts"
work=$(mktemp -d)
python3 deploy/devvm/build-swamp-reader.py --fetch --output "$work/writer"
python3 deploy/devvm/build-swamp-reader.py --reader --fetch --output "$work/reader"
install -m 0755 "$work/writer/swamp-hoardarr" "$artifacts/swamp-hoardarr"
install -m 0644 "$work/writer/swamp-hoardarr-source.tar.gz" "$artifacts/swamp-hoardarr-source.tar.gz"
install -m 0755 "$work/reader/swamp-hoardarr" "$artifacts/swamp-reader"
install -m 0644 "$work/reader/swamp-hoardarr-source.tar.gz" "$artifacts/swamp-reader-source.tar.gz"
```

The builder verifies the native writer (`.hoardarr.2`), the query reader (`.hoardarr.4`) and both
source archives against [the pins](../../deploy/devvm/pins.json). Run the two builds in sequence.
They use the same temporary compiler path. A matching release kit already includes the prepared
layer. For a rebuild keep both binary and source pairs together.

Download the official Deno Linux x86-64 zip as `deno.zip` and the Node Linux x64 tar.xz as
`node.tar.xz`. Use the versions and archive hashes in the pins. The layer builder checks each input
again.

Find the browser inputs under `agentBrowser` and `chromium` in
[`pins.json`](../../deploy/devvm/pins.json). Download the two versioned agent-browser npm archives
and the Linux Chromium headless shell archive into the same artifacts directory. Keep the original
filenames. The layer verifies each archive and retains its license notices.

Research runs use a separate service with a fresh browser home. They reach approved public sites
through the VPN. The owner uses `hoardarr-terminal` over the guest management connection.

## 3. Acquire OS packages

Acquire the OS packages listed in `deploy/devvm/package-checks.json` from authenticated Ubuntu and
NordVPN package repositories on an Ubuntu 26.04 build guest. For each row, use
`apt-get download PACKAGE=VERSION`. Retain the `.deb` files in a private package directory; the
builder checks them against the signed-index digests in the lock.

If a package changes or becomes unavailable, update its pin explicitly and qualify the new input.
Keep checksum checking enabled. Never export packages, caches or runtime trees from a credentialed
production guest.

## 4. Build and register the layer

Create a fresh public export and layer:

```sh
python3 deploy/devvm/build-public-export.py \
  --work /private/build/inputs \
  --packages /private/build/packages \
  --swamp /private/build/artifacts/swamp-hoardarr
python3 deploy/devvm/prepare-layer.py \
  --public-export /private/build/inputs/export.tar \
  --artifacts /private/build/artifacts \
  --output /private/build/layer \
  --bundle-url http://host.lima.internal:18765/runtime.tar.gz
```

The export builder uses registry authentication to pull the pinned public extensions. It builds
patched Torlink and a fresh dependency cache. `export.tar` contains only public code, checked
packages and caches; review it before redistribution. Keep the work directory private.

`prepare-layer.py` produces `runtime.tar.gz`, `hoardarr.sh` and `hoardarr.policy`.

Register the generated script/policy in the selected DevVM inventory:

```sh
install -d -m 700 "$XDG_CONFIG_HOME/devvm/layers"
install -m 700 /private/build/layer/hoardarr.sh "$XDG_CONFIG_HOME/devvm/layers/hoardarr.sh"
install -m 600 /private/build/layer/hoardarr.policy "$XDG_CONFIG_HOME/devvm/layers/hoardarr.policy"
```

Serve only `runtime.tar.gz` at the pinned URL while building, then use the CLI:

```sh
devvm build hoardarr
devvm images
```

DevVM's [image guide](https://devvm.dev/docs/using/images/) describes the image chain. For a changed
layer, `devvm rebuild hoardarr` rebuilds the image; existing VMs keep their installed runtime until
an explicit update. The enrolled host lifecycle helper serves the one checked archive on loopback
for remakes. Keep the archive and DevVM image/package caches with the recovery kit.

## 5. Provision a qualification guest

Create a new mode-700 persistent project owned by the unprivileged operator. Use a separate project
for qualification. On the physical host, replace the absolute path below with that new directory:

```sh
mkdir -m 700 /ABSOLUTE/SHARED/QUALIFICATION
cd /ABSOLUTE/SHARED/QUALIFICATION
export PATH="$HOME/.hoardarr-host/tools/bin:$PATH"
export XDG_CONFIG_HOME="$HOME/.hoardarr-host/config"
export XDG_DATA_HOME="$HOME/.hoardarr-host/data"
export DEVVM_LIMA_HOME="$HOME/.hoardarr-lima"
devvm --layers hoardarr --tools none --agents pi --network open --ports none --no-git-protect --no-input
```

DevVM creates the guest, shares this project through 9p at the same absolute path and opens its
management shell. All following provisioning and application commands run inside that shell.
Generate an RSA recovery key on the physical host; the private key stays there. Transfer only its
public key to the guest, for example through the shared project.

Before provisioning, create a private `secrets` directory under the shared qualification project.
Save the qualification account's Swamp JSON there as `swamp.json`, with the fields `key` and
`signinToken`. The service user owns the directory and file, with modes 700 and 600 respectively.
Keep credentials out of the image and build directory. Swamp checks the account during repository
initialization. Without it, fresh provisioning can stop after it creates the installation identity.

Run the following command in the guest management shell.

```sh
sudo /usr/local/sbin/hoardarr-provision fresh \
  --project /ABSOLUTE/SHARED/QUALIFICATION --purpose qualification \
  --public-key /private/recovery-public.pem
```

Provisioning creates the root identity, storage markers, ext4 control checkout and read-only
observation sockets. It leaves media services disabled and admissions closed.

## 6. Add credentials and qualify

Add the TMDB key through `sudo hoardarr-operator swamp vault put hoardarr TMDB_API_KEY`.

Authenticate and configure NordVPN as root through its supported account flow. Keep tokens out of
layer scripts. The generated profile expects OpenVPN TCP and `nordtun`, with the firewall, kill
switch and autoconnect enabled.

Run the disposable network matrix and the synthetic acquisition, backup, remake and restore checks.
Then exit to the host, create a different persistent production project, and run the same `devvm`
creation command from that folder with the same inventory exports. The examples in the operations
guide use `$HOME/.local/share/hoardarr-devvm` for this project. Repeat fresh provisioning in its
guest shell with `--purpose production`, a fresh identity and its own credentials. Commission only
with evidence for that exact runtime manifest.

## 7. Enroll the production host

After production provisioning, exit the guest and return to the source checkout on the host.
`devvm ls` shows the actual VM name and persistent folder to record with the recovery assets:

```sh
devvm ls
python3 deploy/devvm/enroll-host.py \
  --devvm /ABSOLUTE/PATH/TO/devvm \
  --project "$HOME/.local/share/hoardarr-devvm" \
  --config-home "$HOME/.hoardarr-host/config" \
  --data-home "$HOME/.hoardarr-host/data" \
  --vm ACTUAL_DEVVM_NAME \
  --backup-root /PRIVATE/SEPARATE/BACKUPS \
  --recovery-key /PRIVATE/RECOVERY/private.pem \
  --runtime-bundle /PRIVATE/BUILD/layer/runtime.tar.gz
```

Enrollment checks the guest, storage and recovery-key identities, then writes a private deployment
record and persistent host helpers. It refuses to replace an existing enrollment, leaves admissions
closed and does not install a service.

## 8. Review the boot service

Render the host unit, inspect it, then install that exact unit:

```sh
mkdir -p "$HOME/.hoardarr-host/reviewed"
python3 deploy/devvm/install-host.py --operator-uid "$(id -u)" --render \
  > "$HOME/.hoardarr-host/reviewed/hoardarr-devvm.service"
cat "$HOME/.hoardarr-host/reviewed/hoardarr-devvm.service"
sudo python3 deploy/devvm/install-host.py --operator-uid "$(id -u)"
```

The unit starts one VM through the enrolled DevVM lifecycle helper as the operator and checks its
readiness. Physical host VPN/Tailscale settings stay as they are, and media scheduling stays off.

Complete G6 and production commissioning, then follow
[resume after VM maintenance](operate-native.md#resume-after-vm-maintenance) to enable and start the
guest application services. Verify a manual run before enabling the first production schedule.
Subsequent starts use `devvm`; the enabled services start with the guest.

[Back to the README](../../README.md#reference)

## Native Pi and shared tools

DevVM 0.1.1-rc.3 supplies Pi as a read-only shared tool. The Hoardarr image contains operator
instructions and a launcher, without a second Pi installation. Record the resolved Pi version and
build in enrollment; `devvm update` also updates shared tools and therefore requires qualification.
Use `devvm mount-cache none` for existing Linux projects before their next start. Keep SQLite WAL
databases on guest-native storage. The Swamp control checkout already uses guest ext4.

After a verified image deployment, run this from the host source checkout:

```sh
python3 deploy/devvm/refresh-host.py \
  --deployment "$HOME/.hoardarr-host/production-deployment.json" \
  --devvm /ABSOLUTE/PATH/TO/devvm \
  --runtime-bundle /PRIVATE/BUILD/layer/runtime.tar.gz \
  --lima-home "$HOME/.hoardarr-lima"
```

The helper verifies the existing storage and VM identities and matches the installed runtime
manifest to the selected bundle. Ordinary boot rejects image or shared-tool changes until this
refresh succeeds. Refreshing enrollment neither commissions the guest nor opens admissions.

The shorter Lima path avoids Unix socket path limits for enrolled VM names. On an existing
installation it can be a private symlink to the original Lima directory, keeping disk paths intact.
Use the same `DEVVM_LIMA_HOME` for all commands; enrollment preserves it for host boot.

Provisioning allows the DevVM host address `192.168.5.2/32` through NordVPN. The independent media
guard still rejects that address outside the root-managed operator slice. After credential recovery,
connect NordVPN before running Swamp validation or application checks.
