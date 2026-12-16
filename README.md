# ORBIQ CloudTwin

Review Azure, AWS and Google Cloud inventory in a local browser console. Compare snapshots and export reports. Snapshots stay on your computer unless you publish them to ORBIQ.

## Run from source

Requires Python 3.10+ and Node.js 20+.

```sh
npm ci
npm run build
python3 dist/orbiq-cloudtwin.pyz demo
```

For your own inventory, sign in with `az`, `aws` or `gcloud` and run the last command without `demo`. Keep the terminal open while using the console. Press Ctrl+C to stop.
