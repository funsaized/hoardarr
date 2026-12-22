# Prepare a release

Record the Git commit, release tag, Swamp extension version, OCI image digest and native manifest
separately. A push to `master` runs CI. The branch push does not publish a new tag, change the
extension registry or deploy a guest.

See the [terminal decisions and remaining limits](../reference/terminal-qualification.md). Preserve
the matching evidence for each candidate. A passing source check cannot replace an installation
rehearsal.

## 1. Check the source

Run the checks in [Contributing](../../CONTRIBUTING.md), the fixture tutorial and the appropriate
network tests. Review the diff for credentials, personal deployment paths and generated state.

Build the [query companion and container](compose.md#1-create-the-installation) from the same
checkout. Verify the application and terminal launchers, render the Compose configuration and run
`tests/network_isolation.sh`. For a native build, verify the additional
[writer and public export inputs](native-devvm.md#2-acquire-the-runtime-files).

Use [the kit builder](../../tools/assemble_release.py) only with the matching runtime, image and
demo. Keep the signed review inputs private. The source archive produced by the GitHub release job
contains the builders. The tested local kit also includes the built artifacts.

## 2. Set the extension version

Use `swamp auth whoami --json`, then `swamp extension version --manifest manifest.yaml --json`.
Update the manifest, the versions and upgrade steps for changed behaviors, and their built-in
provider descriptors. The terminal candidate uses `2026.12.22.1`. Check availability again before
publishing.

With the [demo prerequisites](../tutorials/first-run.md) and a Swamp sign-in, run the upgrade check
from the repository root. It creates a disposable library from the v0.11.0 source, reopens the
rollback copy, interrupts an upgrade and verifies recovery after the first new write.

```sh
previous=$(mktemp -d)
git archive v0.11.0 | tar -x -C "$previous"
python3 tests/owner_upgrade.py "$previous"
```

Remove the temporary source directory after the check. Never pass an installed project as the
previous source.

## 3. Review the package

Run `swamp extension fmt manifest.yaml`, its `--check` mode,
`swamp extension quality manifest.yaml --json`, and
`swamp extension push manifest.yaml --dry-run --json`. Review and resolve the findings. Complete any
content-hash-bound review required by that Swamp version before publication.

The pinned Swamp checker looks for literal upgrade steps in each entry point. The public movie,
episode, media files and network session behaviors share their steps with the installed versions. If
the checker reports a missing array, run `deno task test`. The
[extension tests](../../tests/extension_release_test.ts) compare each pair of upgrade chains and
check their order and final versions.

## 4. Push and publish

Commit coherent changes and push the source branch. Wait for CI to pass. Publish the reviewed
extension with `swamp extension push manifest.yaml --yes --json` only when authorized to publish
that namespace. Verify the registry reports the intended version and contents.

## 5. Tag the release

After the maintainer authorizes publication, push a new `vMAJOR.MINOR.PATCH` tag. The release action
checks source, builds and checks the image, tests VPN isolation, then pushes the versioned GHCR
image and creates a source archive with checksums. Check the action and actual registry digest; a
tag push alone does not prove delivery.

## Credentials and native artifacts

The default CI needs no account credentials. Authenticated fixture smoke tests use an isolated local
installation. Do not add a production API key to a public CI workflow.

Include the complete corresponding source, license and exception notices and checksums for each
patched Swamp binary. Verify both the native writer and the query reader before distribution.
Acquire native OS package exports locally. Never attach an operator VM disk, project archive,
recovery key, token file or qualification capture to a public release.

Changing source or dependency inputs changes the native bundle hash. Build a fresh manifest and
repeat the required gates; do not copy an older production commissioning record into the release.

[Back to the README](../../README.md#reference)
