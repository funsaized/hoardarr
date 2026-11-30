# Archive exported library files

Export your media first. Hoardarr removes the local library files you select and preserves their
delivery history. You manage the exported copy.

In the native guest, preview a movie or a series by its numeric catalog ID. Movies and shows
imported through TMDB usually use their TMDB IDs. A show selection includes its delivered episodes
whose staging cleanup has finished.

```sh
sudo hoardarr-operator archive --movies 123 --dry-run
sudo hoardarr-operator archive --shows 456,789 --dry-run
```

A preview lists the files and their total size using the saved import manifests and file metadata.
Closing the preview leaves the queue empty. Remove `--dry-run` to submit a request. You can combine
`--movies` and `--shows` or use `--all movies`, `--all tv` or `--all both`.

## Archive an exact export

For a content-verified preview, run this in the guest:

```sh
sudo hoardarr-operator archive --movies 123 --dry-run --verify --json > preview.json
```

The `files` array lists the absolute path, size, current and recorded SHA-256, manifest digest,
transfer time, delivery key and catalog ID for each eligible file. Check `items` for skips and
verification failures. The preview reads the selected media and leaves the queue empty.

After checking the exported copies, the export operator returns a JSON object with `exportConfirmed`
set to `true` and a `files` array containing the approved rows. Include every manifest file for each
approved delivery. You can select one episode from a series preview. Save the returned object as
`approved.json`. For an authorized removal, keep the request UUID:

```sh
request_id=$(uuidgen)
sudo hoardarr-operator archive --approved-stdin --id "$request_id" --json < approved.json
```

Hoardarr rejects a busy installation at intake. The worker checks the approved batch under library
ownership before removal. If a file has changed, inspect the request status. After an interruption,
check the original UUID and its method report before retrying.

## Submit by catalog ID

Submission saves the exact deliveries eligible at that moment and tries to remove them immediately.
If another media run holds the installation, the request stays queued. The media workflow checks the
queue before releasing ownership. Later imports stay in the library. Add `--defer` to leave the
request for that workflow. With scheduling disabled, use `archive run` to process the request.

```sh
sudo hoardarr-operator archive --movies 123 --defer
sudo hoardarr-operator archive list
sudo hoardarr-operator archive status --id REQUEST_UUID
sudo hoardarr-operator archive cancel --id REQUEST_UUID
```

Copy the UUID from the submission result. You can cancel a queued request until a worker claims it.
To run one immediately, use `sudo hoardarr-operator archive run --id REQUEST_UUID`. For a scripted
submission, pass your own `--id UUID` and reuse it if the connection drops. Use `--json` for
per-item results, file counts, selected bytes and bytes removed. Demo and Compose installations use
`bin/hoardarr archive --dir PATH` with the same options and require a local destination.

Removal checks each selected delivery against its original receipt and hashes a file if its identity
changed or the receipt is missing. If the file contents, path or delivery changed, the request flags
that item for review and continues with the other items. Hoardarr removes empty directories after
the listed files. Untracked files and neighboring episodes stay in place.

The catalog keeps the original path, delivery status and archive time. The board shows how many
deliveries are available locally and how many you archived. Future episodes remain eligible for
acquisition. To restore a copy you want to keep, use the movie request option `--download-again`.
For a wrong movie, use `request replace` with the original request ID and release hash. You can
report it before or after archiving. Hoardarr keeps the old delivery receipt and excludes the
reported hash when it searches for a replacement.
[Movie request commands](../reference/operator-sheet.md)

An interrupted removal keeps its saved file list. Inspect the Swamp method report, follow the
[owner recovery procedure](backup-and-recovery.md#recover-an-interrupted-run), then run the same
request ID. Completed deliveries retain their results.

[Back to the README](../../README.md#reference)
