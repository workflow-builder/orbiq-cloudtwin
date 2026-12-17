// Local-only tenant fixture. Run after npm run build with Chrome installed.
import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
const home = mkdtempSync(join(tmpdir(), "ct-scoped-"));
const env = { ...process.env, ORBIQ_CLOUD_HOME: home };
const app = process.argv[2] || "dist/orbiq-cloudtwin.pyz";
const python = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
let server, browser;
try {
  execFileSync(
    python,
    [
      "-B",
      "-c",
      `
import runpy,sys
sys.path.insert(0,sys.argv[1])
app=runpy.run_path(sys.argv[1])
def rec(key,name,category,path,**kw):
    return dict(id=key,name=name,category=category,type=category,management=path,state="Enabled",region="westus",**kw)
rows=[]
review=[]
for i in range(32):
 team=["Analytics","Finance","Retail","Operations","Platform","Legal","Distribution","Mobile"][i%8]
 mg="Directory / Corporate / "+team
 sid="s"+str(i)
 name=team+"-"+["prod","dev","test","sandbox"][i//8]
 rows.append(rec(sid,name,"Subscription",mg,subscription=name))
 hub="ref-"+str(i%3)
 net="vnet"+str(i)
 rows.append(rec(net,"net-"+str(i),"VNet",mg,subscription=name,owner=sid,role="spoke",hubId=hub))
 rows.append(rec("web"+str(i),"web-"+str(i),"Microsoft.Web/sites",mg,subscription=name,owner=sid))
 review.append(dict(table="Public exposure",resourceId="web"+str(i),resource="web-"+str(i),name="App Service",owner=sid,rating="High",score=str(i),count=1))
 review.append(dict(table="Findings",resourceId=net,resource="net-"+str(i),name="Network",owner=sid,rating="Critical" if i==3 else "Low",code="NET-006",count=1))
for i in range(3):
 review.append(dict(table="Hubs",hubId="ref-"+str(i),count=1,state="Inferred",name="Inferred hub "+str(i+1),region="west",family="Family A",spokes="11" if i!=2 else "10"))
snap=app["save"]("azure","fictional","azure-tenant",rows,connections=[],review=review,collection={"detailed":True})
print(len(app["payload"](snap)))
`,
      app,
    ],
    { env },
  );
  server = spawn(python, [app, "--no-browser"], {
    env: { ...env, PATH: home },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let url;
  for await (const line of createInterface({ input: server.stdout }))
    if (line.includes("/#")) {
      url = new URL(line.split(" ").at(-1));
      break;
    }
  assert(url);
  const headers = { "X-CloudTwin": url.hash.slice(1) };

  const res = await fetch(url.origin + "/history?offset=0", { headers });
  const raw = await res.text();
  const snap = JSON.parse(raw).history[0];
  browser = await chromium.launch({
    channel: process.env.CT_BROWSER || "chrome",
  });
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    const path = new URL(r.url()).pathname;
    if (path === "/browse" || path === "/export") errors.push("Unbounded load");
    if (path === "/view" && !r.ok()) errors.push("View HTTP " + r.status());
  });
  page.setDefaultTimeout(15000);
  await page.goto(url.href);
  const click = async (name) =>
    page.getByRole("button", { name, exact: true }).first().click();
  const tab = async (name) =>
    page.locator("#tabs button").filter({ hasText: name }).first().click();
  await page.locator(".nm-hub").first().waitFor();
  const shot = (name) =>
    process.env.CT_SHOTS
      ? page.screenshot({ path: join(process.env.CT_SHOTS, name + ".png") })
      : null;
  await page.waitForTimeout(300);
  const actions = page.locator("#top .ct-map-actions button");
  assert.deepEqual(
    (await actions.allTextContents()).map((s) => s.trim()),
    ["KPIs", "Export Excel", "New snapshot", "Snapshot bundle"],
  );
  assert.equal(
    await actions.evaluateAll(
      (buttons) => new Set(buttons.map((b) => b.offsetTop)).size,
    ),
    1,
  );
  await shot("scope");
  const viewport = () =>
    page
      .locator(".react-flow__viewport")
      .first()
      .evaluate((el) => el.style.transform);
  const beforeToggle = await viewport();
  await page.locator("#legendBtn").click();
  await page.locator("#legendBody").waitFor({ state: "hidden" });
  assert.equal(await viewport(), beforeToggle);
  await page.locator("#legendBtn").click();
  await page.locator("#legendBody").waitFor();
  assert.equal(await page.locator(".nm-hub").count(), 3);
  assert.match(await page.locator("#top").innerText(), /3 hubs inferred.*yes/);
  assert.match(
    await page.locator(".ct-sublist button").first().innerText(),
    /Operations-prod/,
  );
  await page
    .locator(".nm-cluster")
    .filter({ hasText: "Retail" })
    .first()
    .click();
  await page.locator("#selPane details[open] tbody tr").first().waitFor();
  assert.equal(
    await page.locator("#selPane details[open] tbody tr").count(),
    4,
  );
  await page
    .locator("#tabs button")
    .filter({ hasText: /Findings\s*4/ })
    .waitFor();
  assert.doesNotMatch(
    await page.locator("#selPane .ct-props").innerText(),
    /Environment (prd|dev|test|sbx)/,
  );
  await page.mouse.move(10, 10);
  await shot("select");
  await click("Show its environments");
  await page.locator(".nm-envg").first().waitFor();
  await tab("Findings");
  await page.getByText("1–4 of 4 records").waitFor();
  await page
    .getByLabel("Filter column Resource", { exact: true })
    .fill("net-10");
  await page.getByText("1–1 of 1 records").waitFor();
  await shot("table");
  await page.locator("#tabs .filtered").first().waitFor();
  await page.locator(".ct-fold").click();
  assert.equal(await page.locator(".ct-fold").getAttribute("aria-expanded"), "false");
  await page.getByText("Show panel", {exact:false}).waitFor();
  await page.locator(".ct-filter-chip").click();
  await tab("Findings");
  await page.getByText("1–32 of 32 records").waitFor();
  await page.getByLabel("Filter by name", { exact: true }).fill("^net-10$");
  await page.getByText("1–1 of 1 records").waitFor();
  await click("Directory");
  await page.locator(".ct-more summary").click();
  await click("prd · 8");
  await page.getByText("1–8 of 8 records").waitFor();
  page.once("dialog", (d) => d.accept("Production"));
  await click("Save");
  await page
    .getByLabel("Saved scopes")
    .locator("option")
    .filter({ hasText: "Production" })
    .waitFor({ state: "attached" });
  await click("Directory");
  await page.getByText("1–32 of 32 records").waitFor();
  await page.getByLabel("Saved scopes").selectOption("Production");
  await page.getByText("1–8 of 8 records").waitFor();
  await page.locator(".ct-sublist button").first().click();
  await click("Show VNets & exposed services");
  await page.locator(".nm-vnet").first().waitFor();
  await click("KPIs");
  await page
    .locator(".ct-kpis")
    .getByText(/Critical findings/)
    .waitFor();
  await click("Close");
  const { unzipSync, strFromU8 } = await import("fflate");
  const read = async (label) => {
    const d = page.waitForEvent("download");
    await click(label);
    return unzipSync(
      (await import("node:fs")).readFileSync(await (await d).path()),
    );
  };
  const xlsx = await read("Export Excel");
  assert.equal(
    Object.keys(xlsx).filter((k) => k.startsWith("xl/worksheets/")).length,
    16,
  );
  const data = strFromU8(xlsx["xl/worksheets/sheet2.xml"]);
  assert(data.includes("Retail-prod") && !data.includes("Retail-dev"));
  const zip = await read("Snapshot bundle");
  assert.deepEqual(JSON.parse(strFromU8(zip["snapshot.json"])), snap);
  await page
    .getByLabel("Front chain", { exact: true })
    .fill("web-3.azurewebsites.net");
  await page.getByLabel("Front chain", { exact: true }).press("Enter");
  await page
    .locator("#tablePane")
    .getByText("web-3", { exact: true })
    .first()
    .waitFor();
  const sections = page.locator(".ct-investigation summary");
  await sections
    .filter({ hasText: /Front chain and client IP \(1\)/ })
    .waitFor();
  const blast = page.getByLabel("Blast radius from a resource");
  await blast.fill("web-3");
  await blast.press("Enter");
  await sections
    .filter({ hasText: /Private paths into the resource \(0\)/ })
    .waitFor();
  await page.reload();
  await page.locator(".nm-hub").first().waitFor();
  const back = page.getByRole("button", { name: "Connector", exact: true });
  for (const width of [1450, 1024, 375]) {
    await page.setViewportSize({ width, height: 812 });
    const box = await back.boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= width && box.y < 60);
  }
  await back.click();
  await page.getByText("LOCAL CONNECTOR", { exact: true }).waitFor();
  await page.getByRole("button", { name: /View saved snapshots/ }).click();
  await back.waitFor();
  assert.equal(
    await page.getByLabel("Snapshot", { exact: true }).inputValue(),
    snap.id,
  );
  assert.deepEqual(errors, []);
  console.log("Hubs, filters, selection, exports and investigation passed.");
} finally {
  server?.kill();
  await browser?.close();
  rmSync(home, { recursive: true, force: true });
}
