# ORBIQ CloudTwin

Explore Azure, AWS and Google Cloud inventory in a local browser. Compare snapshots, inspect declared connections and export reports. An ORBIQ account is only needed to publish.

## Download and run

Install Python 3.10+ and download [orbiq-cloudtwin.pyz](https://github.com/workflow-builder/orbiq-cloudtwin/releases/latest/download/orbiq-cloudtwin.pyz). Open Terminal in the download folder.

```sh
cd ~/Downloads
python3 orbiq-cloudtwin.pyz demo
```

On Windows, open PowerShell in Downloads and run `py -3 orbiq-cloudtwin.pyz demo`. The [release page](https://github.com/workflow-builder/orbiq-cloudtwin/releases/latest) includes a SHA-256 checksum.

The demo uses fictional data. Keep the terminal open. If the browser doesn't open, use the private localhost URL printed in the terminal. **Ctrl+C** stops the server and discards the demo.

## Build from source

Install Git, Python 3.10+ and Node.js 20+ with npm. Run these commands from your projects folder.

```sh
git clone https://github.com/workflow-builder/orbiq-cloudtwin.git
cd orbiq-cloudtwin
npm ci
npm run build
python3 dist/orbiq-cloudtwin.pyz demo
```

The build creates the same portable file in `dist/`. Only the build needs Node.js. You can also run `python3 cloudtwin.py demo` from the repository root after building.

## Use your own cloud

Sign in to **one** provider with its CLI. Choose an account with read access.

| Provider | Sign in | Choose in CloudTwin |
| --- | --- | --- |
| Azure | `az login --use-device-code` | One resource group or the whole subscription via Resource Graph |
| AWS | `aws sso login --profile my-profile` | Configured profile, region and CloudFormation stack |
| Google Cloud | `gcloud auth login` | Project and supported services or VM zone |

Replace `my-profile` with your AWS profile. From the folder containing the downloaded or built file, run without `demo`.

```sh
python3 orbiq-cloudtwin.pyz
```

Select the cloud, check the scope and choose **Allow read-only access**. Check **Coverage** for skipped services. Local snapshots are saved in `~/.orbiq-cloudtwin/history.sqlite`. Restart the same command to reopen them.

## Navigate the console

- **Scope** switches cloud sources, filters records and saves views. Try `/prod|test/` to match names.
- **Diagram** expands groups. Click a box or line to see its records below. Right-click a group to explore recorded neighbours. Drag the divider to resize the table.
- **Legend** shows the diagram symbols on the right. Hide or show it to resize the map. The browser remembers your choice for this site.
- **Compare with** selects an earlier snapshot. **Drift** lists changes. **Open changes** focuses the diagram.
- **Layers** shows recorded Internet exposure totals, egress classifications, cross-subscription private endpoints and gateways. Click a count for its table. A dash means no matching evidence in scope.
- **Investigate** finds resources and App Services by name. Review log coverage, choose **Show on map**, then **Clear investigation** to restore the view.
- **Connections** lists declared links. Gray lines show group membership. Violet lines summarize supplied links to each group. Inventory alone does not establish connectivity.

![Azure demo with the scope sidebar, diagram and inventory table](docs/azure.png)

<details>
<summary>AWS · Fulfillment</summary>

![AWS inventory and declared attachments](docs/aws.png)

</details>

<details>
<summary>Google Cloud · Orders</summary>

![Google Cloud project inventory and declared attachments](docs/gcp.png)

</details>

## Publish to ORBIQ

1. Choose **Publish to ORBIQ** locally and review the full snapshot, including resource names, IDs and links. Filters do not limit uploads.
2. Follow the sign-in link to **Infrastructure → CloudTwin**. Choose **Connect CLI → Generate upload code**.
3. Paste the single-use code locally and confirm within five minutes. Refresh the hosted console to see your snapshot.

Publishing is optional. The updated connector compresses snapshots over 2 MB. Both ends must support the new limits of 48 MB of JSON and 3.9 MB compressed. Cloud credentials stay local.

See [snapshot imports, connections and exports](methodology/README.md). Developed by **ORBIQ Lab**.
