# ORBIQ CloudTwin

Explore Azure, AWS and Google Cloud inventory in a local browser. Compare snapshots, inspect declared connections and export reports. An ORBIQ account is only needed to publish.

## Quick start

Install Git, Python 3.10+ and Node.js 20+ with npm.

Open Terminal or PowerShell in the folder where you keep projects. Run these commands once.

```sh
git clone https://github.com/workflow-builder/orbiq-cloudtwin.git
cd orbiq-cloudtwin
npm ci
npm run build
python3 cloudtwin.py demo
```

The build also creates a portable `dist/orbiq-cloudtwin.pyz`. Copy it to a computer with Python 3.10+ and run `python3 orbiq-cloudtwin.pyz demo` from its folder. Node.js is only needed to build from source.

On Windows, use `py -3` instead of `python3`. The demo uses fictional data and needs no cloud login. Your browser opens automatically. If it doesn't, open the private `http://127.0.0.1:…` link printed in the terminal. Keep the terminal open. **Ctrl+C** stops the server and discards the demo.

## Use your own cloud

From the same `orbiq-cloudtwin` directory, sign in to **one** provider with its CLI. Choose an account with read access.

| Provider | Sign in | Choose in CloudTwin |
| --- | --- | --- |
| Azure | `az login --use-device-code` | One resource group or the whole subscription via Resource Graph |
| AWS | `aws sso login --profile my-profile` | Configured profile, region and CloudFormation stack |
| Google Cloud | `gcloud auth login` | Project and supported services or VM zone |

Replace `my-profile` with your AWS profile. Start the console from the repository root.

```sh
python3 cloudtwin.py
```

Select the cloud, check the scope and choose **Allow read-only access**. Check **Coverage** for skipped services. Local snapshots are saved in `~/.orbiq-cloudtwin/history.sqlite`. Restart the same command to reopen them.

## Navigate the console

- **Scope** switches cloud sources, filters records and saves views. Try `/prod|test/` to match names.
- **Diagram** expands groups. Click a box or line to see its records below. Right-click a group to explore recorded neighbours. Drag the divider to resize the table.
- **Compare with** selects an earlier snapshot. **Drift** lists changes. **Open changes** focuses the diagram.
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
