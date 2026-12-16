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

The importer supports up to 100,000 inventory records. Findings and exposure records retain resource links when available. Older aggregate reports, NSG rules and NVA next hops use grouped counts. Raw rules, addresses and evidence stay in the original database. Drift skips diagnostics when collection depth differs. When query versions differ, it also skips managed service types recorded on only one side.

```sh
python3 cloudtwin.py import-inventory /path/to/snapshot.sqlite retail
python3 cloudtwin.py list
```

Copy the snapshot ID from the list. Replace SNAPSHOT_ID below to export the JSON into the current directory.

```sh
python3 cloudtwin.py export SNAPSHOT_ID
```

## Layer coverage

An inventory read may have only a subset of the layers. Import a completed snapshot again if an older CloudTwin copy lacks private endpoint classifications. The importer links private endpoints to targets already present in the inventory. Internet totals count configuration records. A single resource may have multiple records. Gateway counts alone do not confirm an on-premises connection. Egress badges summarize recorded classifications. Hover a badge for the breakdown.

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

## Azure review coverage

CloudTwin runs the original Azure classification passes in memory. The service list is in [queries.py](../nm/queries.py) and the weights are in [scoring.json](../config/scoring.json). A configuration review does not probe workloads or verify anonymous data access.

| Area | What the viewer retains |
| --- | --- |
| Managed services | Access classification, private endpoint count, IP rule count, default action when reported and the anonymous blob policy for Storage |
| Network review | Exposure mechanism, protection summary, score, rating and confidence for supported public IP associations, load balancers, application gateways and Front Door |
| Findings | Review code, severity, confidence, resource link when recorded and recommended action |
| Topology | Scope hierarchy, peering, endpoint targets in inventory, matching gateway and App Service names, egress classes and gateway summaries |
| History | Resource changes, score and policy changes, review filters and baseline counts |

Optional settings use read-only Azure management requests. Unavailable reads appear in Coverage. A resource group review can miss connections outside that group. Resource list mode, AWS and Google Cloud inventory do not run Azure review rules.

### Differences from the research viewer

CloudTwin stores projected metadata. Raw rule bodies, addresses, hostnames and evidence strings stay out of the review projection. Actor identities are included only in explicitly attached activity. NVA and security rule tables summarize records. An inventory-only snapshot cannot be rescored without the original evidence. Collect a new snapshot or reimport a completed database. The hosted viewer reads published metadata and cannot use the terminal session.

### Activity and scoring

The local CLI supports `activity OLD_ID NEW_ID` and `analyze ID --scoring config/scoring.json`. Activity uses a ten-minute margin around the comparison. A report contains at most 2,000 events and up to 32 changed field names per event. Azure uses [Resource Graph changes](https://learn.microsoft.com/en-us/azure/governance/resource-graph/changes/get-resource-changes). The lookup matches resource IDs and child changes. [AWS CloudTrail](https://docs.aws.amazon.com/cli/latest/reference/cloudtrail/lookup-events.html) uses the selected profile and region. Use `--profile` and supply `--region` for an aggregator. Stack matches depend on the current physical ID mapping. [Google Cloud Audit Logs](https://cloud.google.com/logging/docs/audit) uses a single project. Supply `--project NUMBER` for an organization. Retention, permissions, renamed resources and missing event references limit attribution. An event can coincide with a change without proving its cause.

Publishing with activity replaces the previous attachment for the same snapshot. Publishing without it leaves the existing attachment intact. The full hosted snapshot bundle includes attached activity. Local lookups stay in memory and are excluded from SQLite. Credentials and raw event bodies are never uploaded.

Offline rescoring preserves the recorded classifications. Numeric weights, production multiplier and ordered rating thresholds are editable. Fixed bases still use the production multiplier. Older records without scoring inputs support rating changes only. Reimporting a completed NetMap database replays available input tables in memory to recover scoring factors. Changes to the classification rules themselves require a new review. AWS Config and Google Cloud use equivalent endpoint weights when settings are available. These are configuration signals only. No service is contacted to test reachability.

For maintainers with the reference checkout, run `python3 tests/compare_reference.py /path/to/netmap` to compare rule definitions, queries and scoring. Append `--snapshots` to check saved exposure and subscription scores offline. Run `npm test` for the portable package and browser fixtures.

### Compare a copy offline

Run `python3 tools/compare_origin.py FILE --reference /path/to/trusted/orbiq-cloudtwin.pyz` from the repository root. Use a verified release as the reference. The tool compares exact file contents, including renamed files in ZIPs, wheels and zipapps. It never runs the supplied code. The shared project ID in `ORIGIN.json` identifies the project only. Anyone can remove or copy it.
