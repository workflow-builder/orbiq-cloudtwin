import "./replay.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const cli = process.argv.includes("--source")
  ? "cloudtwin.py"
  : "dist/orbiq-cloudtwin.pyz";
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
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).first().click();
  const choose = async (provider) => {
    const options = await page
      .getByLabel("Cloud source")
      .locator("option")
      .allTextContents();
    const index = options.findIndex((label) => label.startsWith(provider));
    assert(index >= 0);
    await page.getByLabel("Cloud source").selectOption({ index });
    await page.locator(".nm-flow .nm-chip").first().waitFor();
  };
  await page.setViewportSize({ width: 1536, height: 938 });
  await click("Connector");
  const help = page.getByRole("dialog", { name: "Open the local connector" });
  await help.getByText(/without demo/).waitFor();
  assert(
    (await help.locator("pre").innerText()).endsWith(cli.split("/").at(-1)),
  );
  await click("Back to demo");
  await help.waitFor({ state: "hidden" });
  const legend = page.locator("#legendBody");
  await legend.getByText("Boxes", { exact: true }).waitFor();
  await legend.getByText("On-prem link", { exact: true }).waitFor();
  await legend.getByText("NVA / firewall", { exact: true }).waitFor();
  await legend.getByText("Broken peering", { exact: true }).waitFor();
  await page.getByLabel("Visible only", { exact: true }).check();
  await legend.getByText("Group membership", { exact: true }).waitFor();
  assert.equal(
    await legend.getByText("On-prem link", { exact: true }).count(),
    0,
  );
  assert.equal(await legend.locator(".nm-flag.egress").count(), 0);
  const canvasWidth = async () =>
    (await page.locator("#cy").boundingBox()).width;
  const beforeLegend = await canvasWidth();
  await page.locator("#legendBtn").click();
  await legend.waitFor({ state: "hidden" });
  assert((await canvasWidth()) > beforeLegend);
  await page.reload();
  await page.locator("#legendBtn").filter({ hasText: "Show" }).waitFor();
  await page.locator("#legendBtn").click();
  await legend.waitFor();
  assert.equal(await canvasWidth(), beforeLegend);
  await legend
    .getByText("Group membership", { exact: true })
    .scrollIntoViewIfNeeded();
  await legend.evaluate((el) => (el.scrollTop = 0));
  for (const [cloud, file] of [
    ["Microsoft Azure", "azure"],
    ["AWS", "aws"],
    ["Google Cloud", "gcp"],
  ]) {
    await choose(cloud);
    // A horizontal relationship has a zero-height SVG bounding box.
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll(".react-flow__edge-path")).some(
        (path) => path.getTotalLength() > 0,
      ),
    );
    const settings = page.getByText("Connection settings", { exact: true });
    await settings.click();
    await page
      .getByText("Declared connections", { exact: false })
      .first()
      .waitFor();
    await settings.click();
    const sample = {
      azure: "app-checkout",
      aws: "PackOrder",
      gcp: "worker-01",
    }[file];
    const card = page.locator(".nm-chip").filter({ hasText: sample }).first();
    await card.hover();
    await page.mouse.wheel(0, -320);
    await page
      .locator("#cy .nm-current strong")
      .filter({ hasText: sample })
      .waitFor();
    await page.locator("#cy .ct-walk-edge button").first().click();
    await page
      .locator(".ct-trail nav button")
      .filter({ hasText: sample })
      .waitFor();
    await page.keyboard.press("Escape");
    await card.waitFor();
    const scopeFilter = page.getByLabel("Filter resources");
    await scopeFilter.fill("nonexistent-resource-demo");
    await click("Search");
    await page.getByLabel("Record type").selectOption("Resources");
    await page.getByLabel("Search snapshot records").fill(sample);
    await page
      .locator(".ct-hit button")
      .filter({ hasText: sample })
      .first()
      .click();
    await page
      .locator(".nm-current strong")
      .filter({ hasText: sample })
      .waitFor();
    await page.getByRole("button", { name: "Return to map" }).click();
    assert.equal(await scopeFilter.inputValue(), "nonexistent-resource-demo");
    await scopeFilter.fill("");
    await card.waitFor();
    const slider = page.getByLabel("Snapshot position", { exact: true });
    const flow = await page.locator("#cy .react-flow").elementHandle();
    assert.equal(await slider.inputValue(), "1");
    assert.equal(
      await page.getByRole("button", { name: /Play replay/ }).count(),
      0,
    );
    await click("Previous capture");
    assert.equal(await slider.inputValue(), "0");
    await click("Next capture");
    assert.equal(await slider.inputValue(), "1");
    await page.locator("#cy .react-flow__node[data-phase]").first().waitFor();
    assert(await flow.evaluate((el) => el.isConnected));
    if (process.env.CT_TIME_SCREENSHOT && file === "aws")
      await page.locator("#graphPane").screenshot({
        path: process.env.CT_TIME_SCREENSHOT,
        animations: "disabled",
      });
    await slider.press("ArrowLeft");
    await click("Return to original snapshot");
    assert.equal(await slider.inputValue(), "1");
    if (file === "azure") {
      const toggle = (label) =>
        page.getByRole("checkbox", { name: label, exact: true });
      await page.locator(".nm-internet").waitFor();
      await legend.getByText("Internet", { exact: true }).waitFor();
      await page
        .locator(".nm-entry")
        .getByText("stretailarchive", { exact: true })
        .waitFor();
      await legend.getByText("Configured exposure").waitFor();
      await toggle("Internet exposure").uncheck();
      await page.locator(".nm-entry").first().waitFor({ state: "hidden" });
      await legend
        .getByText("Internet", { exact: true })
        .waitFor({ state: "hidden" });
      await page.locator(".nm-internet").waitFor({ state: "hidden" });
      await toggle("Internet exposure").check();
      await page.locator(".nm-internet").click();
      await page
        .locator("#tablePane td")
        .getByText("stretailarchive", { exact: true })
        .waitFor();
      await page.getByLabel("Filter rating").selectOption("High");
      await page.getByLabel("Filter confidence").selectOption("High");
      await page.getByText("+1 vs baseline", { exact: true }).waitFor();
      await page
        .locator("#tablePane td")
        .getByText("52", { exact: true })
        .waitFor();
      for (const [label, selector] of [
        ["Egress (NVA / direct internet)", ".nm-flag.egress"],
        ["Private endpoints across subscriptions", ".nm-flag.pe"],
        ["On-prem / gateways", ".nm-onprem"],
      ]) {
        await toggle(label).check();
        await page.locator(selector).first().waitFor();
      }
      for (const name of ["pe", "gateway", "egress"])
        await legend.locator(".nm-flag." + name).waitFor();
      await click("View Cross-subscription PE");
      await page.locator("#tablePane td").getByText("pe-analytics").waitFor();
      await page.getByLabel("Investigate App Service").fill("checkout");
      await click("Find App Service");
      await page.locator("#tablePane td").getByText("app-checkout").waitFor();
      await page.locator(".ct-stages").getByText("1 attached").waitFor();
      await page
        .locator(".ct-stages")
        .getByText("Configured · 2 settings")
        .waitFor();
      await click("Show on map");
      await page.getByText(/Temporary map/).waitFor();
      await click("Restore map");
      await page.getByLabel("Investigate resource").fill("sqldb-orders");
      await click("Find resource");
      await page
        .locator(".ct-stages")
        .getByText("Direct dependents (1)")
        .waitFor();
      await page.locator(".ct-stages").getByText("app-checkout").waitFor();
      await page.getByLabel("Investigate resource").fill("vnet-shared");
      await click("Find resource");
      await page
        .locator(".ct-stages")
        .getByText("Direct dependents (0)")
        .waitFor();
      await page
        .locator(".ct-stages")
        .getByText("Peered networks (3)")
        .waitFor();
      assert.equal(await page.locator("#tablePane tbody tr").count(), 4);
      await click("Log coverage");
      await page.locator("#tablePane td").getByText("checkout-logs").waitFor();
      await click("Clear investigation");
      await page.getByLabel("Investigate resource").fill("no-such-record");
      await click("Find resource");
      await page.getByText(/No match in this scope/).waitFor();
      await click("Reset scope");
      await page.locator("#side").evaluate((el) => (el.scrollTop = 0));
    } else {
      assert(
        await page
          .getByRole("checkbox", { name: "Internet exposure" })
          .isEnabled(),
      );
      await page.locator(".nm-internet").waitFor();
    }
    await click("Drift");
    await page
      .locator("td .ct-events")
      .getByText(/demo-operator/)
      .first()
      .waitFor();
    await click("Reports");
    await page.getByText("Offline rescoring", { exact: true }).click();
    await page.getByLabel("High ≥").fill("61");
    await click("Apply scores");
    await page.getByText("Reset score preview").waitFor();
    await click("Restore captured scores");
    await click("Resources");
    await click("Network view");
    await page
      .locator(".nm-sub")
      .getByText(
        { aws: "WestSubnetA", azure: "catalog", gcp: "orders-central" }[file],
        { exact: true },
      )
      .first()
      .waitFor();
    assert.equal(
      await page.getByLabel("Group by", { exact: true }).inputValue(),
      "network",
    );
    await page
      .locator("#tabs")
      .getByText({ azure: "VNets", aws: "VPCs", gcp: "VPC networks" }[file], {
        exact: true,
      })
      .click();
    assert.equal(
      await page.locator("#tablePane tbody tr").count(),
      file === "azure" ? 4 : 1,
    );
    await click("Resources");
    if (process.argv.includes("--screenshots")) {
      await page.mouse.move(1, 1);
      await page.waitForTimeout(700);
      await page.screenshot({ path: "docs/" + file + ".png" });
    }
  }
  await click("Inventory");
  assert(
    await page
      .locator(".ct-brand img")
      .evaluate((i) => i.complete && i.naturalWidth > 0),
  );
  await click("Sketch a network");
  await page.getByLabel("Sketch provider").selectOption("aws");
  for (const [key, value] of Object.entries({
    network: "Sample",
    subnet: "Private A",
    region: "us-west-2",
    zone: "us-west-2a",
    workload: "Shipping",
  })) {
    await page.locator('input[name="' + key + '"]').fill(value);
  }
  await click("Add placement");
  await page
    .locator(".nm-chip")
    .getByText("Shipping", { exact: true })
    .waitFor();
  await page
    .locator(".nm-sub")
    .getByText("us-west-2a", { exact: true })
    .waitFor();
  const sketch = page.waitForEvent("download");
  await click("Download sketch");
  const path = join(env.ORBIQ_CLOUD_HOME, "sketch.json");
  await (await sketch).saveAs(path);
  await click("Undo");
  await page.locator(".ct-sketch-empty").waitFor();
  await page.locator(".ct-sketch input[type=file]").setInputFiles(path);
  await page
    .locator(".nm-chip")
    .getByText("Shipping", { exact: true })
    .waitFor();
  page.once("dialog", (d) => d.accept());
  await click("Close sketch");
  await click("Sketch a network");
  const entries = Array.from({ length: 10 }, (_, i) => ({
    network: "Retail",
    region: "eastus",
    subnet: "subnet-" + (i % 3),
    workload: "service-" + i,
  }));
  await page.locator(".ct-sketch input[type=file]").setInputFiles({
    name: "retail.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        kind: "cloudtwin-sketch",
        provider: "azure",
        entries,
      }),
    ),
  });
  await page
    .locator(".nm-chip")
    .getByText("service-9", { exact: true })
    .waitFor();
  assert.equal(await page.locator(".nm-chip").count(), 10);
  assert.equal(await page.locator(".nm-sub").count(), 3);
  page.once("dialog", (d) => d.accept());
  await click("Close sketch");
  await choose("Google Cloud");
  assert.deepEqual(errors, []);
  await click("Hide panel");
  await click("Show panel");
  await click("Resources");
  const bar = page.locator("#tbar");
  const tableHeight = (await bar.boundingBox()).height;
  const cells = page.locator("#tablePane tbody tr");
  const before = await cells.count();
  await bar.getByRole("button", { name: /^Columns/ }).click();
  const columns = page.getByRole("dialog", { name: "Columns and order" });
  const first = columns.locator("label").first();
  const initial = await first.innerText();
  await columns
    .getByRole("button", { name: / down$/ })
    .first()
    .click();
  assert.notEqual(await first.innerText(), initial);
  assert.equal((await bar.boundingBox()).height, tableHeight);
  await click("Reset columns");
  assert.equal(await first.innerText(), initial);
  await page.keyboard.press("Escape");
  await columns.waitFor({ state: "hidden" });
  await page
    .locator("#gbar")
    .getByRole("button", { name: /^Resources/ })
    .click();
  const resources = page.getByRole("dialog", { name: "Diagram resources" });
  await resources.getByRole("button", { name: "None" }).click();
  await page.locator("#cy p").waitFor();
  assert.equal(await cells.count(), before);
  await resources.getByRole("button", { name: "All" }).click();
  await page.locator(".nm-flow .nm-chip").first().waitFor();
  await click("Fit");
  await resources.waitFor({ state: "hidden" });
  const splitter = page.getByRole("separator", { name: "Resize table" });
  await splitter.press("ArrowUp");
  assert.equal(await splitter.getAttribute("aria-valuenow"), "55");
  await splitter.press("ArrowDown");
  await click("Connections");
  await page.locator("td").getByText("attachment").first().waitFor();
  await page.getByText("Connection settings", { exact: true }).click();
  await page.getByLabel(/Declared connections/).uncheck();
  await page.locator(".nm-hub").waitFor({ state: "hidden" });
  await page.getByLabel(/Declared connections/).check();
  await click("Drift");
  await page.getByText("Paused").waitFor();
  await click("Collapse all");
  await legend
    .getByText("Resource", { exact: true })
    .waitFor({ state: "hidden" });
  await page.locator(".nm-chip").first().waitFor({ state: "hidden" });
  await click("Expand all");
  await page.locator(".nm-chip").filter({ hasText: "storefront" }).click();
  await page.locator("#tablePane td").getByText("storefront").waitFor();
  await page.getByText(/What changed since/).waitFor();
  await click("Fit");
  await click("Changes only");
  await page.locator(".react-flow__node.unchanged").first().waitFor();
  await click("Open changes");
  await click("Reset scope");
  await click("Expand all");
  for (const [name, ext] of [
    ["SVG", "svg"],
    ["PNG", "png"],
    ["Export Excel", "xlsx"],
    ["Snapshot bundle", "zip"],
    ["KPIs", "md"],
  ]) {
    if (ext === "md") await click("Reports");
    const save = page.waitForEvent("download", { timeout: 14000 });
    await click(ext === "md" ? "KPI Markdown" : name);
    const file = await save;
    assert(file.suggestedFilename().endsWith("." + ext));
    await file.saveAs(join(env.ORBIQ_CLOUD_HOME, "test." + ext));
  }
  const search = page.getByLabel("Filter resources");
  await search.fill("/[bad/");
  await page.getByText(/Invalid pattern/).waitFor();
  await search.fill("/storefront|orders/");
  await page.locator("#tablePane tbody tr").first().waitFor();
  await search.fill("storefront");
  page.once("dialog", (d) => d.accept("Demo view"));
  await click("Save");
  await page.getByText("Saved.", { exact: true }).waitFor();
  await page.reload();
  await choose("Google Cloud");
  await page.getByLabel("Saved scopes").selectOption({ label: "Demo view" });
  await page.getByText("1 of 9 records").waitFor();
  await click("Reset scope");
  await click("Snapshots");
  await page.getByPlaceholder("Optional label").first().fill("December review");
  await click("Save label");
  await page.getByText("Saved.", { exact: true }).waitFor();
  await click("Coverage");
  await page.getByText("Data coverage").waitFor();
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
