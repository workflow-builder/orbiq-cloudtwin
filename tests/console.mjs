import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const cli = process.argv.includes("--source") ? "cloudtwin.py" : "dist/orbiq-cloudtwin.pyz";
const mock = createServer((req, res) => {
  assert.equal(req.url, "/api/cloudtwin/upload");
  assert.equal(req.headers["x-cloudtwin-code"], "a".repeat(43));
  let data = "";
  req.on("data", (b) => (data += b));
  req.on("end", () => {
    const snap = JSON.parse(data);
    assert.equal(snap.account, "demo");
    assert.equal(snap.provider, "gcp");
    res.writeHead(201, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ id: snap.id }));
  });
});
mock.listen(0, "127.0.0.1");
await once(mock, "listening");
const env = {
  ...process.env,
  ORBIQ_CLOUD_HOME: mkdtempSync(join(tmpdir(), "ct-test-")),
  ORBIQ_URL: "http://127.0.0.1:" + mock.address().port,
};

const srv = spawn("python3", [cli, "demo", "--no-browser"], {
  env,
  stdio: ["ignore", "pipe", "inherit"],
});
let browser;
try {
  const line = await Promise.race([
    once(srv.stdout, "data"),
    once(srv, "exit").then(() => {
      throw Error("Server stopped");
    }),
  ]);
  const url = line[0].toString().match(/http:\/\/127.0.0.1:\d+\/#\S+/)[0];
  assert.equal((await fetch(new URL("/history", url))).status, 403);
  browser = await chromium.launch({
    channel: process.env.CT_BROWSER || "chrome",
  });
  const page = await browser.newPage({
    viewport: { width: 1120, height: 810 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(4000);
  await page.goto(url);
  const click = (name) => page.getByRole("button", { name }).first().click();
  if (process.argv.includes("--screenshots")) {
    await page.setViewportSize({ width: 1456, height: 1230 });
    for (const [file, provider, item] of [
      ["azure", /Microsoft Azure/, "vm-catalog-01"],
      ["aws", /AWS/, "ShippingWorker"],
      ["gcp", /Google Cloud/, "storefront"],
    ]) {
      await click(provider);
      if (file !== "azure") await click("Toggle color theme");
      await click(item);
      await page.locator(".ct-title h1, .ct-title h2").first().click();
      const canvas = await page.locator(".ct-canvas").boundingBox();
      await page.screenshot({
        path: "docs/" + file + ".png",
        clip: {
          x: 0,
          y: 0,
          width: 1456,
          height: Math.floor(canvas.y + canvas.height),
        },
      });
    }
    await page.setViewportSize({ width: 1120, height: 810 });
  }
  await click(/Microsoft Azure/);
  await click(/^Network ·/);
  assert.equal(
    await page.getByRole("button", { name: /vnet-retail-prod/ }).count(),
    0,
  );
  await click(/^Network ·/);
  await page.getByRole("button", { name: /vnet-retail-prod/ }).waitFor();
  await click("Changes");
  await page.getByText("Newly visible").waitFor();
  await page.getByText("Paused").waitFor();
  await click(/Google Cloud/);
  await click("storefront");
  await click("Toggle color theme");
  await page.screenshot({ path: join(env.ORBIQ_CLOUD_HOME, "desktop.png") });
  const exact = (name) =>
    page.getByRole("button", { name, exact: true }).first().click();
  async function saveFile(label, extension) {
    const next = page.waitForEvent("download");
    await exact(label);
    const dl = await next;
    await dl.saveAs(join(env.ORBIQ_CLOUD_HOME, "test." + extension));
    assert(dl.suggestedFilename().endsWith(extension));
  }
  await saveFile("SVG", "svg");
  await saveFile("PNG", "png");
  const width = () =>
    page
      .locator(".ct-drawing")
      .evaluate((n) => n.getBoundingClientRect().width);
  const initial = await width();
  await exact("Zoom in");
  assert((await width()) > initial);
  await exact("Fit");
  await exact("Collapse all");
  assert.equal(
    await page.getByRole("button", { name: /storefront/ }).count(),
    0,
  );
  await exact("Expand all");
  await click("Changes only");
  assert.equal(
    await page.getByRole("button", { name: /orders-api/ }).count(),
    0,
  );
  await click("Changes only");
  await exact("Reports");
  await saveFile("Excel workbook", "xlsx");
  await saveFile("Full snapshot ZIP", "zip");
  await saveFile("KPI Markdown", "md");
  await page.locator("summary").first().click();
  await page.getByLabel("View name").fill("Demo view");
  await page.getByLabel("Filter resources").fill("storefront");
  await exact("Save view");
  await page.getByText("Saved.", { exact: true }).waitFor();
  await page.reload();
  await click(/Google Cloud/);
  await page.locator("summary").first().click();
  await exact("Demo view");
  await page.getByText("1 of 8 records").waitFor();
  await exact("Reset scope");
  await exact("Snapshots");
  await page.getByPlaceholder("Optional label").first().fill("December review");
  await exact("Save label");
  await page.getByText("Saved.", { exact: true }).waitFor();
  await exact("Coverage");
  await page.getByText("Data coverage").waitFor();
  await exact("Topology");
  await page.setViewportSize({ width: 375, height: 812 });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await click("Resources");
  const save = page.waitForEvent("download");
  await click("CSV");
  assert.match((await save).suggestedFilename(), /\.csv$/);
  await click("Publish to ORBIQ");
  await page.getByLabel("Single-use code").fill("a".repeat(43));
  await click("Confirm publish");
  await page.getByText(/Published\. Refresh/).waitFor();
  assert.deepEqual(errors, []);
  console.log("Local UI and mock upload passed", env.ORBIQ_CLOUD_HOME);
} finally {
  await browser?.close();
  srv.kill();
  mock.close();
}
