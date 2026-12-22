# Compatibility and artifacts

## Runtime matrix

| Component               | Release baseline                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------- |
| Hoardarr                | Terminal on `master` after v0.11.0. Pin the Git commit when building.                                |
| Configuration           | `schemaVersion: 2`                                                                                   |
| Application runtime     | Deno 2.9.8                                                                                           |
| Swamp official baseline | `20261105.030003.0-sha.363a1dad`                                                                     |
| Native Swamp derivative | `swamp-control-plane.patch` and `swamp-query-session.patch`, applied in order                        |
| Terminal reader         | `.hoardarr.4` with `swamp-query-revisions.patch` on top of the native `.hoardarr.2` writer           |
| Torlink                 | `torlnk` 1.10.0, source `c9f0ab0e90e9d02b63ecbb860d0f51722893e579` with durable and recovery patches |
| Node                    | 22.21.1                                                                                              |
| Compose gateway         | Gluetun 3.41.3                                                                                       |
| Native guest            | Ubuntu 26.04 x86-64; pinned image release and package checksums                                      |
| Native host             | Linux x86-64, KVM, systemd, GNU tools, Btrfs project storage, DevVM 0.1.1-rc.3, Lima 2.3.0           |

These pins record the tested baseline. They do not update themselves. Test dependency changes and
repeat native qualification when the runtime changes.

A newer Swamp may change CLI or datastore behavior, so update commissioned images explicitly. Native
APIs use the patched control-plane/durable datastore build. Demo and Compose use the official
upstream writer. All three installed profiles use the same pinned query companion by default. See
the [query protocol](../explanation/query-session.md) and the
[build pins](../../deploy/devvm/pins.json). The [standalone tour](../how-to/terminal-demo.md) uses
Node and fictional data.

Native examples use the pinned `devvm` CLI on the host with Hoardarr's isolated XDG directories.
`devvm ls` lists that inventory, and `devvm` opens the guest belonging to the current project
folder. Guest application commands use `sudo hoardarr-operator`. See the
[DevVM CLI guide](../how-to/devvm-cli.md) for paths, shell access and lifecycle commands. A DevVM
executable update is a separate pinned-input change from rebuilding the Hoardarr image.

## Accounts

Sign in to Swamp for installed fixtures and public extension pulls. Its account, plan and registry
terms are separate from Hoardarr's source license.

Native acquisition also needs a NordVPN account. Compose takes a provider WireGuard configuration.

## Distribution

The Git commit identifies a `master` build. Pushing a branch runs CI. A version tag runs the
[release workflow](../../.github/workflows/release.yml), which publishes a source archive, checksums
and an image under `ghcr.io/funsaized/hoardarr`. Verify the selected tag includes the terminal.
Older tags still ship the dashboard. See the [upgrade procedure](../migration.md).

| Artifact                                   | What it provides                                                                                |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| GitHub source archive/tag                  | CLI, behaviors, workflow generator, docs, tests, deployment kit and patches                     |
| `@funsaized/hoardarr` Swamp package        | Reusable behaviors, extension methods and reports; use `swamp extension pull`                   |
| `hoardarr:local` or a verified version tag | Non-root Deno/Node app with the upstream writer, query companion and patched Torlink            |
| Patched writer and reader with source      | Pinned Swamp build inputs; checksums in `deploy/devvm/pins.json`                                |
| `deploy/devvm` source kit                  | Public export/layer builders, guest provisioning, host enrollment, boot/backup/operator helpers |

Hoardarr has no separate npm package. Node runs Torlink and the standalone tour. The Torlink source
revision and patches ship with the kit. The Swamp package supplies reusable domain interfaces. The
CLI creates workflow definitions and their IDs for each installation.

The native kit builds a public layer from locally acquired inputs, then provisions each installation
privately. Published artifacts exclude production VM disks, credentials, recovery private keys and
packet captures.

Read [third-party notices](../../THIRD_PARTY_NOTICES.md) before redistributing bundled runtimes.

## Native Pi

Pi is a DevVM shared tool. Enrollment records its resolved build; updates require validation before
refreshing enrollment. Provider API keys stay in the isolated DevVM host login store. Pi requires an
API key in this deployment. The operator uses only `openai/gpt-6-luna` with `xhigh` reasoning.
Hoardarr retains its operator instructions, request commands and model-free media workflows. Linux
project mounts use `cache=none`; writable mapped databases belong on guest ext4.
