import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";

const dir = mkdtempSync(join(tmpdir(), "ct-events-"));
const file = process.argv[2] || "dist/orbiq-cloudtwin.pyz";
const python = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
const uploads = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const record = JSON.parse(body);
  uploads.push(record);
  res.writeHead(201, { "content-type": "application/json" });
  res.end(JSON.stringify({ id: record.id }));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const env = {
  ...process.env,
  PATH: dir,
  ORBIQ_CLOUD_HOME: dir,
  ORBIQ_URL: "http://127.0.0.1:" + server.address().port,
};
const rid =
  "/subscriptions/aaaa/resourceGroups/example/providers/Example/stores/archive";
writeFileSync(
  join(dir, "az"),
  `#!${python}
import sys,json,datetime
if sys.argv[1]!="rest":
 open("${dir}/cli-invoked","w").close()
 sys.exit(1)
with open(sys.argv[sys.argv.index("--body")+1][1:]) as f: body=json.load(f)
assert body["subscriptions"]==["aaaa"] and body["query"].startswith("resourcechanges")
print(json.dumps({"data":[dict(target="${rid}",t=datetime.datetime.now(datetime.timezone.utc).isoformat(),action="Update",who="fixture-operator",client="Portal",changes={"properties.example":{"newValue":"OMITTED"}})]}))
`,
  { mode: 0o700 },
);
execFileSync(
  python,
  [
    "-B",
    "-c",
    `
from nm import __main__ as c
import datetime
for hours in (1,0):
 t=c.activity.iso(datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(hours=hours))
 c.save("azure","aaaa","example",[dict(id="${rid}",name="archive",region="test",type="Store",state="Paused" if hours else "Ready")],captured=t)
`,
  ],
  { env },
);
const srv = spawn(python, [file, "--no-browser"], { env });
let browser;
try {
  let url;
  for await (const line of createInterface({ input: srv.stdout })) {
    if (line.includes("/#")) {
      url = line.split(" ").at(-1);
      break;
    }
  }
  assert(url);
  browser = await chromium.launch({
    channel: process.env.CT_BROWSER || "chrome",
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(7500);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).first().click();
  await page.goto(url);
  // Reopening a saved workspace should not wait for CLI detection.
  await page.getByRole("button", { name: "Read cloud metadata" }).waitFor();
  assert.equal(await page.locator(".ct-choices").count(), 0);
  assert(!existsSync(join(dir,"cli-invoked")));
  await click("Drift");
  await click("Read activity");
  await page
    .locator("td .ct-events")
    .getByText(/fixture-operator/)
    .first()
    .waitFor();
  for (const include of [false, true]) {
    await click("Publish to ORBIQ");
    const checkbox = page.getByRole("checkbox", { name: /Include activity/ });
    assert(!(await checkbox.isChecked()));
    if (include) await checkbox.check();
    assert.equal(
      (await page.locator("[role=dialog] pre").innerText()).includes(
        "fixture-operator",
      ),
      include,
    );
    await page.getByLabel("Single-use code").fill("b".repeat(43));
    await click("Confirm publish");
    await page.getByText(/Published\. Refresh/).waitFor();
    await click("Close");
    assert.equal(!!uploads.at(-1).activity, include);
  }
  assert.equal(uploads[1].activity.events[0].actor, "fixture-operator");
  assert(!JSON.stringify(uploads).includes("OMITTED"));
  execFileSync(
    python,
    [
      "-B",
      "-c",
      "from nm import __main__ as c; assert 'fixture-operator' not in str(c.history())",
    ],
    { env },
  );
  console.log(
    "Attribution, explicit publish consent and SQLite isolation passed",
  );
} finally {
  srv.kill();
  await browser?.close();
  server.close();
}
