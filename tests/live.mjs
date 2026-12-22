// Offline end-to-end test. The connector can resolve only synthetic CLI tools.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const python = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
const browser = await chromium.launch({
  channel: process.env.CT_BROWSER || "chrome",
});
const cli =
  process.env.CT_ARCHIVE ||
  (existsSync("dist/orbiq-cloudtwin.pyz")
    ? "dist/orbiq-cloudtwin.pyz"
    : "client/public/cloudtwin/orbiq-cloud.pyz");
try {
  for (const tool of ["az", "aws", "gcloud"]) {
    const folder = mkdtempSync(join(tmpdir(), "ct-sync-"));
    const stage = (state) => writeFileSync(join(folder, "stage"), state + "\n");
    stage("Running");
    writeFileSync(
      join(folder, tool),
      `#!/bin/sh
read state < "$ORBIQ_CLOUD_HOME/stage"
case "$1 $2" in
 "account show") echo '{"id":"demo-sub","name":"Retail","state":"Enabled"}' ;;
 "account list") echo '[{"id":"demo-sub","name":"Retail"}]' ;;
 "configure list-profiles") echo 'default' ;;
 "cloudformation describe-stacks") echo '"arn:aws:cloudformation:us-east-1:123456789012:stack/example"' ;;
 "auth list") echo '[{"status":"ACTIVE"}]' ;;
 "config list") echo '{"core":{"project":"example-project"}}' ;;
 "resource list")
  if [ "$state" = "Failed" ]; then exit 1; fi
  echo '[{"id":"/subscriptions/demo-sub/app","name":"Orders","state":"'$state'","type":"Service","region":"west"}]' ;;
 "compute instances"|"cloudformation list-stack-resources")
  if [ "$state" = "Failed" ]; then exit 1; fi
  echo '[{"id":"app","name":"Orders","state":"'$state'","status":"'$state'","type":"Service","region":"west"}]' ;;
 *) exit 1 ;;
esac
`,
      { mode: 0o700 },
    );
    const srv = spawn(python, [cli, "--no-browser"], {
      env: { ...process.env, PATH: folder, ORBIQ_CLOUD_HOME: folder },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const page = await browser.newPage({
      viewport: { width: 1480, height: 930 },
    });
    const reads = [];
    page.on("request", (req) => {
      if (req.url().endsWith("/read") || req.url().endsWith("/publish"))
        reads.push(req.postDataJSON());
    });
    page.setDefaultTimeout(12000);
    try {
      let url;
      for await (const line of createInterface({ input: srv.stdout })) {
        if (line.includes("/#")) {
          url = line.split(" ").at(-1);
          break;
        }
      }
      await page.clock.install();
      await page.goto(url);
      const click = (name) =>
        page.getByRole("button", { name, exact: true }).click();
      await page.getByLabel("Read frequency").waitFor();
      assert.equal(await page.getByLabel("Read frequency").inputValue(), "0");
      if (tool === "az")
        await page
          .getByLabel("Inventory", { exact: true })
          .selectOption("basic");
      if (tool === "aws") {
        await page.locator("input[name=account]").fill("us-east-1");
        await page.locator("input[name=scope]").fill("example");
      }
      if (tool === "gcloud")
        await page.getByLabel("Inventory", { exact: true }).selectOption("vm");
      await page.getByLabel("Read frequency").selectOption("60");
      assert.equal(reads.length, 0);
      await click("Start live sync");
      const bar = page.locator(".ct-sync");
      await bar.getByText(/Checked/).waitFor();
      const picker = page.getByLabel("Snapshot", { exact: true });
      const first = await picker.inputValue();
      const flow = await page.locator("#cy .react-flow").elementHandle();
      await page.clock.fastForward(61000);
      await bar.getByText(/No changes/).waitFor();
      assert.equal(await picker.locator("option").count(), 1);
      assert.deepEqual(reads[1], { ...reads[0], previous: first });
      stage("Paused");
      await click("Search");
      await page.locator(".ct-hit button").first().click();

      await page.locator(".nm-current strong").waitFor();
      await page.clock.fastForward(61000);
      await bar.getByText(/New capture waiting/).waitFor();
      assert.equal(await picker.inputValue(), first);
      await click("Return to map");
      await page.locator("#cy [data-phase=changed]").first().waitFor();
      assert(await flow.evaluate((el) => el.isConnected));
      assert.notEqual(await picker.inputValue(), first);
      assert.equal(await picker.locator("option").count(), 2);
      if (process.env.CT_SYNC_SCREENSHOT && tool === "aws")
        await page.locator("#graphPane").screenshot({
          path: process.env.CT_SYNC_SCREENSHOT,
          animations: "disabled",
        });
      if (tool === "az") {
        stage("Failed");
        await click("Sync now");
        await bar.getByText("Sync stopped").waitFor();
        assert.equal(await picker.locator("option").count(), 2);
        await page.clock.fastForward(120000);
        assert.equal(reads.length, 4);
        await bar.getByText("Dismiss").click();
      } else {
        await click("Search");
        await page.locator(".ct-hit button").first().click();

        await page.locator(".nm-current strong").waitFor();
        await click("Stop sync");
        await page.locator(".nm-current strong").waitFor();
        await click("Return to map");
      }
      await page.clock.fastForward(120000);
      assert.equal(reads.length, tool === "az" ? 4 : 3);
      await page.reload();
      await picker.waitFor();
      await page.clock.fastForward(120000);
      assert.equal(reads.length, tool === "az" ? 4 : 3);
      console.log(
        tool,
        "automatic reads, deduplication, held resource walk, diagram and stop passed",
      );
    } catch (e) {
      console.error(
        tool,
        reads.length,
        (await page.locator("body").innerText()).slice(0, 450),
      );
      throw e;
    } finally {
      await page.close();
      if (srv.exitCode === null) {
        const end = once(srv, "exit");
        srv.kill("SIGINT");
        await end;
      }
    }
  }
} finally {
  await browser.close();
}
