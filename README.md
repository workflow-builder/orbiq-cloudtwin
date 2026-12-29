# ORBIQ CloudTwin

[![Latest release](https://img.shields.io/github/v/release/workflow-builder/orbiq-cloudtwin)](https://github.com/workflow-builder/orbiq-cloudtwin/releases/latest)
[![Release asset downloads including checksums](https://img.shields.io/github/downloads/workflow-builder/orbiq-cloudtwin/total?label=asset%20downloads)](https://github.com/workflow-builder/orbiq-cloudtwin/releases)
[![GitHub stars](https://img.shields.io/github/stars/workflow-builder/orbiq-cloudtwin?style=flat)](https://github.com/workflow-builder/orbiq-cloudtwin/stargazers)
[![MIT license](https://img.shields.io/badge/license-MIT-4252bb)](LICENSE)

CloudTwin maps Azure, AWS and Google Cloud resources from read-only snapshots. Investigate public exposure, trace dependencies and compare changes locally without an ORBIQ account.

[![Download CloudTwin](https://img.shields.io/badge/Download-.pyz-5244ca?style=for-the-badge)](https://github.com/workflow-builder/orbiq-cloudtwin/releases/latest/download/orbiq-cloudtwin.pyz)
[![Try the demo](https://img.shields.io/badge/Try_the_demo-08786a?style=for-the-badge)](#try-the-demo)
[![Star on GitHub](https://img.shields.io/badge/Star_on_GitHub-252940?style=for-the-badge)](https://github.com/workflow-builder/orbiq-cloudtwin#start-of-content)

**What’s exposed in `retail-prod`?** In this fictional Azure subscription, `stretailarchive` allows all networks but blocks anonymous blob access. CloudTwin also flags `snet-checkout` as a subnet without a network security group (NSG).

![CloudTwin walkthrough of retail-prod showing the network and blob access settings for stretailarchive and the NET-008 finding for snet-checkout](docs/azure-investigation.gif)

## Download and run

Install Python 3.10+ and download [orbiq-cloudtwin.pyz](https://github.com/workflow-builder/orbiq-cloudtwin/releases/latest/download/orbiq-cloudtwin.pyz). Open Terminal in the download folder.

```sh
cd ~/Downloads
python3 orbiq-cloudtwin.pyz
```

On Windows, open PowerShell in Downloads and run `py -3 orbiq-cloudtwin.pyz`. The [release page](https://github.com/workflow-builder/orbiq-cloudtwin/releases/latest) includes a SHA-256 checksum.

CloudTwin opens your latest local snapshot without calling a cloud CLI. Use **Snapshot** to switch saved maps or **New snapshot** to open the connector. On the first run, the connector opens automatically.

Keep the terminal open. If the browser doesn't open, use the private localhost URL printed in the terminal. Press **Ctrl+C** to stop.

The `serve` and `console` commands use the same startup behavior.

Snapshots stay on your computer unless you choose to [publish to ORBIQ](#publish-to-orbiq). Publishing sends the full snapshot, even when the view is filtered.

<details>
<summary><strong>Build from source</strong></summary>

Install Git, Python 3.10+ and Node.js 20+ with npm. The build downloads and verifies the pinned urllib3 wheel from PyPI once. Run these commands from your projects folder.

```sh
git clone https://github.com/workflow-builder/orbiq-cloudtwin.git
cd orbiq-cloudtwin
npm ci
npm run build
python3 dist/orbiq-cloudtwin.pyz
```

The build creates the same portable file in `dist/`. Only the build needs Node.js. You can also run `python3 cloudtwin.py` from the repository root after building.

</details>

## Map this computer

In the local connector on Windows, Windows Server, macOS or Linux, choose **This computer** and then **Read this computer**. From a saved cloud map, use **Connector** first. Each read samples the computer running the connector. **Refresh** takes a new sample. No cloud sign-in is needed.

- Expand a group, application or browser tree to the right. Select a PID to see its children or inspect a leaf. Use the canvas controls to pan, zoom or fit the map.
- **CPU activity** groups busy processes by parent. A reading of 100% corresponds to one logical core. **Processes** searches names, apps, PIDs and observed local TCP ports. RSS includes shared memory. Grouping by executable and app bundle is approximate.
- **Agent activity** is optional. Enable the checkbox before reading, or enable it in this view and refresh. It summarizes recent local Codex turn and tool events from the last five minutes. An open turn can be waiting. Helper counts do not measure agents or model requests. The reader limits file sizes and read time, and flags partial coverage.
- On Windows, run the connector with Windows Python to see the host. Running it inside WSL shows the Linux environment. Windows shows thread counts and uses the working set for RSS. Protected processes can have missing readings, shown as a dash. No elevation is requested.
- The map includes TCP listeners on localhost when available. Windows uses the local TCP table. macOS and Linux use `lsof`. Docker counts come from a local socket or, on Windows, the installed Docker CLI and the local engine pipe. A missing count means unknown.

This view keeps the sample in the browser's memory. Returning to **Connector** clears it. It does not add a cloud snapshot or support publishing. The report omits command arguments, executable paths, agent messages and tool arguments. Demo mode cannot read the machine.

## Use your own cloud

Sign in to **one** provider with its CLI. Choose an account with read access.

| Provider | Sign in | Choose in CloudTwin |
| --- | --- | --- |
| [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli) | `az login --use-device-code` | Subscription via Resource Graph or Resource list, or one resource group |
| [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) | `aws configure sso --profile my-profile` then `aws sso login --profile my-profile` | Configured profile, region and CloudFormation stack |
| [Google Cloud CLI](https://docs.cloud.google.com/sdk/docs/install) | `gcloud init` | Project and supported services or VM zone |

<details>
<summary><strong>Connect and open your first snapshot</strong></summary>

Replace `my-profile` with your AWS profile. If the connector is already open, choose **Check again** after signing in. Choose **View saved snapshots** to return without starting a read.

Select the cloud, check the scope and choose **Allow read-only access**. CloudTwin opens immediately and shows progress at the top. Keep the terminal running. You can refresh the tab, explore a saved map or sketch a network while the read runs locally.

For Azure, choose **Coverage → Network and exposure only** to read network topology and supported services directly. **Full inventory and exposure** includes the other resource types too. For complete Azure directories with over 500 active subscriptions, CloudTwin can use the network queries for both inventory and analysis, then fetch just the remaining types. Each has separate history. From the terminal, add `--network` to `organization azure SUBSCRIPTION_ID` or `collect SUBSCRIPTION_ID`.

For an Azure tenant, **Live preview** shows the directory first and adds searchable inventory while the read runs. When a saved map is open, choose **Live preview** to switch. The preview shows up to 1,000 matching resources plus the directory. Search includes all records received so far. Only the completed snapshot includes the final analysis and can be published.

Large snapshots open as a collapsed **Network map**. The server builds the visible diagram and pages the active table 100 rows at a time. Choose a branch to narrow the view or **Directory** to return to the whole organization. **Show VNets** opens a subscription. **Resources** filters exposed service types.

Existing large snapshots are indexed once on first open. This uses additional local disk space and requires no cloud access. Older captures can only display the fields they recorded. Use **New snapshot** to collect missing details.

The first snapshot opens automatically. If you already have one open, choose **Open snapshot** when the new one is ready. Check **Coverage** for skipped services. Local snapshots are saved in `~/.orbiq-cloudtwin/history.sqlite`. Refresh the tab to stay on your snapshot. Failed reads leave history unchanged.

</details>

<details>
<summary><strong>Collect from the terminal</strong></summary>

After signing in to Azure, use the active subscription to select the tenant. This command reads network and exposure data across its accessible subscriptions, saves the snapshot locally, then opens it.

```sh
python3 orbiq-cloudtwin.pyz collect --tenant --network --open
```

Omit `--tenant` for just the active subscription or pass a specific ID after `collect`. Omit `--network` for full inventory. Omit `--open` to collect without a browser, then use `python3 orbiq-cloudtwin.pyz serve` to view the saved map offline.

Both the connector and the command run the same Python collector. It reuses HTTPS connections and keeps Azure tokens in memory. HTTP and HTTPS proxies support connection reuse, including Basic proxy authentication. CloudTwin respects system bypass rules and `REQUESTS_CA_BUNDLE` or `CURL_CA_BUNDLE`. The terminal shows the transport, request count and average request time. Custom clouds and unsupported proxy setups use [az rest](https://learn.microsoft.com/en-us/cli/azure/reference-index?view=azure-cli-latest#az-rest). This mode reads each response from a private temporary file and removes it immediately. Set `ORBIQ_AZURE_TRANSPORT=cli` to request it explicitly.

Azure reads remove repeated Resource Graph IDs before counting resources and report the total in **Coverage**. If a resource changes between pages, CloudTwin keeps the first version and counts the change separately. Inactive subscriptions stay in the directory. Unfinished queries and missing details are flagged as coverage gaps. A failed read with no usable inventory leaves the previous snapshot intact. Large maps open in expandable ranges. Choose **Load older sources** to bring earlier snapshots into memory.

Use **← Connector** to choose a cloud from scratch. **New snapshot** starts with the saved scope. Both wait for **Allow read-only access**. Choose **View saved snapshots** to return to your previous map.

In the saved map, **Scope** filters subscription and VNet names. Save a scope or use **More filters** to narrow the list. Click a box, line or subscription to open **Selection**. The chip above the tables clears the selection filter. Right-click a box for its neighbourhood.

**KPIs** and **Export Excel** use the sidebar scope. **Snapshot bundle** downloads the whole saved snapshot, including hidden branches, as CloudTwin JSON and a KPI report. Raw provider responses stay out of the bundle. Older captures can lack hub references or detailed columns. Choose **New snapshot** to refresh them.

Local Azure inventory supports up to 250,000 records including the directory and subnets. Large snapshots publish in batches. The local and hosted maps share the same controls.

If Azure rejects Resource Graph, check the subscription and sign-in, then try **Subscription · Resource list** for basic inventory. It has separate history and skips peerings and policy totals.

</details>

<details>
<summary><strong>Map a network</strong></summary>

Choose **Network view** in Diagram. Select a network or subnet to inspect its resources. Search by name, region, zone or ID. **Unmapped** keeps resources without a confirmed placement visible. Older snapshots may need a fresh read.

| Provider | What to select | Layout |
| --- | --- | --- |
| [Azure](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-overview) | Resource Graph | Regional VNet → subnet → resources |
| [AWS](https://docs.aws.amazon.com/vpc/latest/userguide/what-is-amazon-vpc.html) | Regional VPCs and compute | Regional VPC → subnet in one Availability Zone → resources |
| [Google Cloud](https://docs.cloud.google.com/vpc/docs/vpc) | Project · services and VPC networks | Global VPC network → regional subnet → resources |

For a regional AWS snapshot from the terminal, run `python3 orbiq-cloudtwin.pyz aws-region us-west-2 --profile my-profile`. The network map includes VPCs, subnets, EC2, Transit Gateways, peering and routes. Review security groups, load balancers, endpoints and RDS network access under **Public exposure** and **Findings**. Check **Coverage** for missing permissions.

**Sketch a network** works without cloud access. Choose a provider and add planned placements. Download the sketch as JSON and reopen it later. Sketches stay separate from snapshots and never deploy resources.

</details>

<details>
<summary><strong>View an entire organization</strong></summary>

Choose a cloud and tick the organization option before **Allow read-only access**.

| Cloud | Scope |
| --- | --- |
| Azure | **Entire tenant** reads visible management groups, subscriptions and resources in the selected tenant. |
| AWS | **AWS Organizations** reads roots, organizational units and accounts. Enter an existing AWS Config aggregator and its region to review recorded networks, traffic rules, gateways and public access. |
| Google Cloud | **Entire organization** uses the numeric organization ID to read folders, projects and supported resources from Cloud Asset Inventory. The map shows Shared VPC hosts, attached service projects, peering and egress. Select **Include VPC placement** for Compute Engine network references. |

The account and project tables show resource counts. Select a map link to filter the highlighted tabs. **Hide panel** expands the diagram. Clear the selection or pick a tab to continue.

Use the left tree to select a branch or combine accounts. **Show entire hierarchy** clears that selection. Check **Coverage** for gaps. A login only includes what your existing permissions allow.

</details>

<details>
<summary><strong>Azure exposure review</strong></summary>

Choose **Subscription · Resource Graph** or **Entire tenant**. A single resource group limits the review to that group. **Resource list** is inventory only. The collector reads configuration, without contacting workloads.

**Include additional settings** optionally reads SQL firewall policies, App Service restrictions, messaging rules and diagnostic settings individually. The terminal equivalents are `collect SUBSCRIPTION_ID --deep` and `organization azure SUBSCRIPTION_ID --deep`. Use `--deep-filter 'Retail|Platform'` to limit those extra reads to matching subscription or group names.

Open **Public exposure** and select a resource to locate it. Try `stretailarchive` in the demo. Storage network access and permission to allow anonymous blobs are separate settings. Neither proves a container is readable. Check **Coverage** for incomplete reads.

</details>

## Navigate the console

[Walk through a resource and replay saved snapshots](docs/cloudtwin-walkthrough.md) to follow connections and see what changed between captures.

![Azure demo with the scope sidebar, diagram and inventory table](docs/azure.png)

<details>
<summary>AWS · Fulfillment</summary>

![AWS inventory and declared attachments](docs/aws.png)

</details>

<details>
<summary>Google Cloud · Orders</summary>

![Google Cloud project inventory and declared attachments](docs/gcp.png)

</details>

Use **Network map** for server-side navigation and risk ranking. Smaller snapshots also offer **Inventory workspace** for individual resource cards and reports. The diagram and table controls below depend on the selected view.

- **Scope** switches cloud sources, filters records and saves views. Try `/prod|test/` to match names.
- **Diagram** expands groups. Click a box or line to see related records below. Right-click a group to explore recorded neighbours. **Resources** filters the diagram. The legend follows the visible items. Use **Columns** above the table to show or reorder fields.
- **Legend** shows the diagram symbols on the right. Hide or show it without moving the network map. The browser remembers your choice for this site.
- **Compare with** selects an earlier snapshot. **Drift** lists changes. **Open changes** focuses the diagram.
- **Layers** shows recorded Internet exposure totals, egress classifications, cross-subscription private endpoints and gateways. Click a count for its table. A dash means no matching evidence in scope.
- **Blast radius** shows direct dependents, dependencies and attachments. Try `sqldb-orders` in the Azure demo.
- **Front chain** shows recorded service stages and diagnostics. Try `app-checkout`. A service in the same scope is not proof of a traffic route.
- **Findings** shows resource-specific review codes and recommendations. Filter **Public exposure** by rating and confidence and compare counts with the baseline. **Access policies** shows separate policy counts for Azure subscription reads.
- **Connections** lists declared links. Gray lines show group membership. Violet lines summarize supplied links to each group. Inventory alone does not establish connectivity.

## Review changes and scores

- **Drift** compares subscriptions, hubs, VNets, peerings, public IPs, exposures, managed services, NSG rules, gateways, private endpoints and findings. For field-level comparisons, use two Azure network snapshots captured or imported with v0.16.0 or later. Older snapshots keep their inventory and review comparisons. A closed finding means it was absent from the later snapshot. Check coverage before concluding it was fixed.
- For linked Azure subscriptions, CloudTwin uses the CLI account cache. It leaves the tenant unknown when that cache has no match.
- In **Drift**, select an earlier snapshot and choose **Read activity**. Azure uses Resource Graph, AWS uses CloudTrail and Google Cloud uses Admin Activity logs. Matching events show the actor, time and operation. The local lookup is temporary. **Include activity and actor identities** adds the selected comparison to an upload. Publish both snapshots to see it in ORBIQ.
- In **Reports → Offline rescoring**, adjust the weights, production multiplier or rating thresholds. The preview updates both snapshots. **Restore captured scores** resets it. For a permanent copy, save numeric overrides such as `{"storage_blob_public": 10}` in `weights.json` and run the commands below.

```sh
python3 orbiq-cloudtwin.pyz list
python3 orbiq-cloudtwin.pyz analyze SNAPSHOT_ID --scoring weights.json
```

AWS Config settings are optional. Google Cloud project reads include reported access settings. Missing policies and inherited controls leave effective access unknown.

For a terminal report, run `python3 orbiq-cloudtwin.pyz kpi` or `python3 orbiq-cloudtwin.pyz excel` beside the download. Both use the latest saved snapshot by default. Add a snapshot ID and optionally `--compare OLD_ID`, `--mg "Group name"`, `--match REGEX`, `--region REGION` or `--env ENV`. Terminal Excel export needs `openpyxl`. The console exports Excel without it.

## Try the demo

Run this in your download folder to explore fictional data without signing in to a cloud account.

```sh
python3 orbiq-cloudtwin.pyz demo
```

On Windows, use `py -3 orbiq-cloudtwin.pyz demo`. Press **Ctrl+C** to stop. Run without `demo` to connect your own cloud.

<details>
<summary><strong>Investigate a storage account or trace a database dependency</strong></summary>

Choose **Microsoft Azure** under **Cloud source**. The built-in demo includes the storage account. The subnet finding appears only in the walkthrough above.

**What changed since the last snapshot?** Open **Public exposure**. Set **Rating** and **Confidence** to **High**. Find `stretailarchive` and compare the count with the baseline.

**What depends on the orders database?** Enter `sqldb-orders` under **Blast radius** and click **Go**. The demo lists `app-checkout` as a direct dependent. Choose **Show on map** to see both subscriptions.

![Azure demo showing app-checkout in one subscription depending on sqldb-orders in another](docs/cloudtwin-demo.gif)

</details>

## Publish to ORBIQ

1. Choose **Publish to ORBIQ** locally and review the full snapshot, including resource names, IDs, linked subscription IDs, inferred hub names, IP addresses, network prefixes, ports, target tenant IDs, listener hosts, gateway backends, DNS records, NSG rules, workspaces and finding evidence. Filters do not limit uploads.
2. Follow the sign-in link to **Infrastructure → CloudTwin**. Choose **Connect CLI → Generate upload code**.
3. Paste the single-use code locally and confirm within five minutes. Refresh the hosted console to see your snapshot.

Publishing is optional. Start within five minutes of generating a code. Large transfers have 30 minutes to finish and support up to 256 batches of 15,000 rows or about 2.9 MB each, whichever comes first. CloudTwin checks each batch and retries temporary failures. Only a complete upload appears in history. If interrupted, generate a new code and publish the saved snapshot again. Cloud credentials stay local.

See [snapshot imports, connections and exports](methodology/README.md). Developed by **ORBIQ Lab** · [MIT license](LICENSE).
