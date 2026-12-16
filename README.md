# ORBIQ CloudTwin

Navigate your Azure, AWS and Google Cloud infrastructure visually. Expand a group, select a resource and compare snapshots to see what changed.

## Explore the demo

The diagrams group fictional resources by category and service type. Lines show how resources are grouped. They do not indicate network connections.

**Azure · Retail platform**

![Azure inventory showing two virtual networks, a load balancer, compute and storage](docs/azure.png)

<details>
<summary><strong>AWS · Order fulfillment</strong></summary>

![AWS fulfillment stack with a VPC, subnets, Lambda functions and DynamoDB](docs/aws.png)

</details>

<details>
<summary><strong>Google Cloud · Orders project</strong></summary>

![Google Cloud project with Cloud Run services, Compute Engine workers and Cloud SQL](docs/gcp.png)

</details>

## Run locally

Requires Python 3.10+ and Node.js 20+.

```sh
npm ci
npm run build
python3 dist/orbiq-cloudtwin.pyz demo
```

For your own inventory, sign in with `az`, `aws` or `gcloud` and omit `demo`. Keep the terminal open. Press Ctrl+C to stop.

Snapshots stay on your computer unless you publish them to ORBIQ.
