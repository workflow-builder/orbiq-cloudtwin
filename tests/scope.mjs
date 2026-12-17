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
  const bytes = +execFileSync(
    python,
    [
      "-B",
      "-c",
      `
import runpy,sys
app=runpy.run_path(sys.argv[1])
def rec(key,name,category,path,**kw):
    return dict(id=key,name=name,category=category,type=category,management=path,state="Enabled",region="westus",**kw)
def path(i):
    return "Root / Platform / Enterprise / Region "+str(i%29)
groups=["Root","Root / Platform","Root / Platform / Enterprise"]+[path(i) for i in range(29)]
rows=[rec("group:"+str(i),p.split(" / ")[-1],"Management group",p) for i,p in enumerate(groups)]
for i in range(1099):
    rows.append(rec("s"+str(i),"Shop "+str(i),"Subscription",path(i),subscription="Shop "+str(i)))
def rid(i):
    return f"/subscriptions/s{i%1099}/resourceGroups/shop/providers/Example.Services/records/{i}/"+"x"*130
for i in range(172243-len(rows)):
    sub=i%1099
    rows.append(rec(rid(i),"widget-"+str(i),"Service",path(sub),owner="s"+str(sub),subscription="Shop "+str(sub),group="group-"+"z"*216))
links=[dict(source=rid(i),target=rid(i+1099),kind="attachment") for i in range(63651)]
review=[dict(table="Findings",name="Policy",count=1,owner="s"+str(i%1099),resourceId=rid(i)) for i in range(7293)]
snap=app["save"]("azure","fictional","azure-tenant",rows,connections=links,review=review)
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
  const start = Date.now();
  const res = await fetch(url.origin + "/history?offset=0", { headers });
  const raw = await res.text();
  const snap = JSON.parse(raw).history[0];
  assert.deepEqual(snap.summary, {
    resources: 172243,
    connections: 63651,
    review: 7293,
  });
  assert.equal(snap.resources.length, 1131);
  assert(raw.length < 500000);
  const response = await fetch(url.origin + "/view", {
    method: "POST",
    headers,
    body: "{}",
  });
  assert.equal(response.status, 403);
  console.log(
    "Snapshot bytes",
    bytes,
    "history bytes",
    raw.length,
    "ms",
    Date.now() - start,
  );
  browser = await chromium.launch({
    channel: process.env.CT_BROWSER || "chrome",
  });
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
  });
  const errors = [],
    pages = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    const path = new URL(r.url()).pathname;
    if (path === "/browse" || path === "/export") errors.push("Unbounded load");
    if (path === "/view") pages.push(r.json());
  });
  page.setDefaultTimeout(15000);
  await page.goto(url.href);
  const tree = page.locator(".ct-tree");
  await tree.locator(".ct-owner-count").first().waitFor();
  assert.equal(
    await tree.locator(".ct-owner-count").first().textContent(),
    "1,099",
  );
  assert.equal(
    await tree.getByRole("checkbox", { name: "Shop 0", exact: true }).count(),
    0,
  );
  await page.locator(".nm-cluster").first().waitFor();
  await page.locator("#tabs .on").filter({ hasText: "Selection" }).waitFor();
  await page
    .locator("#tabs button")
    .filter({ hasText: "Subscriptions" })
    .click();
  await page.getByText(/1–100 of 1,099 records/).waitFor();
  const initial = await Promise.all(pages);
  let prompt = "";
  page.once("dialog", async (dialog) => {
    prompt = dialog.message();
    await dialog.dismiss();
  });
  await page.locator("#gbar").getByRole("button", { name: "Expand all", exact: true }).click();
  assert.match(prompt, /1099 subscriptions/);
  assert.equal(await page.locator(".nm-cluster").count(), 29);
  assert.equal(
    initial[1].nodes.filter((n) => n.data.kind === "cluster").length,
    29,
  );
  assert.equal(initial[1].tabs.Resources, 172243);
  assert.equal(initial[1].tabs.Connections, 63651);
  assert.equal(initial[0].subscriptions.length, 1099);
  console.log(
    "Subscription directory and visible graph",
    JSON.stringify(initial).length,
    "bytes",
  );
  await page.locator("#tabs button").filter({ hasText: "Resources" }).click();
  await page.getByText("1–100 of 172,243 records").waitFor();
  await page.getByPlaceholder("Filter resources").fill("widget-171111");
  await page.getByText("widget-171111", { exact: true }).waitFor();
  await page.getByPlaceholder("Filter resources").fill("");
  await page.getByText("1–100 of 172,243 records").waitFor();
  const group = tree
    .locator("summary")
    .filter({ hasText: /Region 0\s*38/ })
    .first();
  await group.click({ position: { x: 5, y: 8 } });
  await tree.getByRole("checkbox", { name: "Shop 0", exact: true }).check();
  await page.getByText("1–100 of 157 records").waitFor();
  const parts = await Promise.all(pages);
  assert(parts.every((p) => !p.rows || p.rows.length <= 100));
  const scoped = parts.find((p) => p.tabs?.Resources === 157);
  assert.equal(scoped.tabs.Findings, 7);
  assert.equal(scoped.tabs.Connections, 58);
  assert(
    parts
      .find((p) => p.total === 157)
      .rows.every((r) => (r.owner ?? r.id) === "s0"),
  );
  await page.getByRole("button", { name: "Directory", exact: true }).click();
  await page.getByText("1–100 of 172,243 records").waitFor();
  await page.getByRole("button", { name: "Publish to ORBIQ" }).click();
  await page
    .getByRole("dialog")
    .getByText(/172,243 resources/)
    .waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "Directory counts, lazy branches, scoped data and full publish totals passed.",
  );
} finally {
  server?.kill();
  await browser?.close();
  rmSync(home, { recursive: true, force: true });
}
