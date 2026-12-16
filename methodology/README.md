# Reviewing inventory

1. Choose a provider and scope. Check Coverage for missing services before comparing snapshots.
2. Compare captures from the same account and scope. The diagram groups resources by their recorded fields. Gray lines show membership. Colored links show recorded relationships.
3. Review changes by resource ID. A missing record may reflect a permission or scope change. Confirm deletions in the provider console.
4. Review names and IDs before sharing an export or publishing to ORBIQ.

The demo uses fictional examples from `config/demo.json`. Live snapshots default to `~/.orbiq-cloudtwin/history.sqlite`. Set `ORBIQ_CLOUD_HOME` to choose another directory.

## Local commands

For the portable download, run these commands from the download folder and replace `cloudtwin.py` with `orbiq-cloudtwin.pyz`.

From the repository root, replace SUBSCRIPTION_ID with the ID of an Azure subscription you can read. The first command uses your current Azure CLI session.

```sh
python3 cloudtwin.py collect SUBSCRIPTION_ID --label "Before rollout"
python3 cloudtwin.py serve
```

Use `python3 cloudtwin.py list` to find the snapshot IDs. Compare two captures of the same source.

```sh
python3 cloudtwin.py diff OLD_ID NEW_ID
python3 cloudtwin.py kpi NEW_ID --compare OLD_ID
python3 cloudtwin.py prune --days 90
```

Diff writes a CSV to `exports/`. Prune previews old snapshots. Add `--yes` to delete the listed snapshots. Labels and the latest snapshot per source are protected.

## Import and export

Run commands from the cloned repository root. Choose a distinct series name for each source. An inventory import reads selected columns from an existing completed NetMap SQLite snapshot. It leaves the original file untouched. Import again to include recorded peerings, hub groups and review totals from older files. Previously imported copies stay unchanged.

The importer supports up to 100,000 inventory records. Findings, public exposure, NSG rules and NVA next hops are grouped counts. Raw rules, addresses and evidence stay in the original database. Drift skips diagnostics when collection depth differs. When query versions differ, it also skips managed service types recorded on only one side.

```sh
python3 cloudtwin.py import-inventory /path/to/snapshot.sqlite retail
python3 cloudtwin.py list
```

Copy the snapshot ID from the list. Replace SNAPSHOT_ID below to export the JSON into the current directory.

```sh
python3 cloudtwin.py export SNAPSHOT_ID
```

## Layer coverage

An inventory read may have only a subset of the layers. Import a completed snapshot again if an older CloudTwin copy lacks private endpoint classifications. The importer keeps the cross-subscription flag and omits the target account. Internet totals come from the recorded exposure review. Gateway counts alone do not confirm an on-premises connection. Egress badges summarize recorded classifications. Hover a badge for the breakdown.

The viewer operates on saved records. It does not probe endpoints, reconstruct live request paths or infer blast radius. Map overlays leave table filters unchanged.

## Supply your own connections

Use exact resource IDs from the exported snapshot. Save a JSON array in `connections.json` and replace the example IDs. Supported relationships are `peering`, `attachment` and `dependency`.

```json
[{"source":"resource-id-1","target":"resource-id-2","kind":"attachment"}]
```

```sh
python3 cloudtwin.py connections SNAPSHOT_ID connections.json
python3 cloudtwin.py
```

Open the new copy in Recent snapshots. It keeps the capture time and replaces the link list. The original snapshot remains unchanged. The demo includes fictional links. Azure subscription reads include peerings when both networks appear in the selected inventory. Other live reads provide inventory only.
