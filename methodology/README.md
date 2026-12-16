# Reviewing inventory

1. Choose a provider and scope. Check Coverage for missing services before comparing snapshots.
2. Compare captures from the same account and scope. The diagram groups resources by their recorded fields. A line represents membership.
3. Review changes by resource ID. A missing record may reflect a permission or scope change. Confirm deletions in the provider console.
4. Review names and IDs before sharing an export or publishing to ORBIQ.

The demo uses fictional examples from `config/demo.json`. Live snapshots default to `~/.orbiq-cloudtwin/history.sqlite`. Set `ORBIQ_CLOUD_HOME` to choose another directory.

## Import and export

Run commands from the cloned repository root. Choose a distinct series name for each source. An inventory import reads selected columns from an existing completed NetMap SQLite snapshot. It leaves the original file untouched.

```sh
python3 cloudtwin.py import-inventory /path/to/snapshot.sqlite retail
python3 cloudtwin.py list
```

Copy the snapshot ID from the list. Replace SNAPSHOT_ID below to export the JSON into the current directory.

```sh
python3 cloudtwin.py export SNAPSHOT_ID
```

## Supply your own connections

Use exact resource IDs from the exported snapshot. Save a JSON array in `connections.json` and replace the example IDs. Supported relationships are `peering`, `attachment` and `dependency`.

```json
[{"source":"resource-id-1","target":"resource-id-2","kind":"attachment"}]
```

```sh
python3 cloudtwin.py connections SNAPSHOT_ID connections.json
python3 cloudtwin.py
```

Open the new copy in Recent snapshots. It keeps the capture time and replaces the link list. The original snapshot remains unchanged. The demo includes fictional links. Live inventory reads do not discover links automatically.
