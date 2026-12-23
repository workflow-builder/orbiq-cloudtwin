import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

// No real profiles or cloud endpoints. Exercise the CLI argument boundary and the portable build.
export async function organizationChecks(file, hosted) {
  const folder = mkdtempSync(join(tmpdir(), "ct-org-"));
  const python = execFileSync("which", ["python3"], {
    encoding: "utf8",
  }).trim();
  const fixture = `#!${python}
import json,sys
a=sys.argv[1:]
if a[:2]==["account","show"]:
 if "--subscription" in a:assert a[a.index("--subscription")+1]=="retail"
 data=dict(id="retail",tenant="tenant",state="Enabled",username="user-one")
elif a[:2]==["account","list"]:
 data=[dict(name="Retail",id="retail",tenant="tenant",username="USER-ONE"),
       dict(name="Other",id="other",tenant="tenant",username="user-one"),
       dict(name="Unrelated",id="unrelated",tenant="tenant",username="user-two")]
elif a[0]=="rest":
 with open(a[a.index("--body")+1][1:]) as f:request=json.load(f)
 q=request["query"]
 if "managementgroups" in q:rows=[dict(name="empty",displayName="Empty group",parent="root")]
 elif "subscriptions" in q:
  rows=[dict(subscriptionId=k,name=k,tenantId="tenant",state="Enabled",
   chain=[dict(name=k+"-dept",displayName=k+" team"),dict(name="root",displayName="Tenant Root")]) for k in ("retail","other")]
 else:
  assert "where tenantId =~ 'tenant'" in q and "subscriptions" not in request
  if "net=pack" in q or "publicPolicy=" in q:
   import time
   time.sleep(2)
  rows=[dict(name=k+" workload",id="/subscriptions/"+k+"/resourceGroups/g/providers/Microsoft.Storage/storageAccounts/store",subscriptionId=k,type="microsoft.storage/storageaccounts",net=dict(pna="Enabled" if k=="retail" else "Disabled",blobPublic=k=="retail")) for k in ("other","retail")]
  if "net=pack" not in q and "publicPolicy=" not in q:rows=[]
 with open(a[a.index("--output-file")+1],"w") as f:json.dump(dict(data=rows),f)
 print("Message from CLI wrapper")
 sys.exit(0)
elif a[0]=="auth":data=[dict(status="ACTIVE")]
elif a[0]=="config":data=dict(core=dict(project="demo"))
elif a[0]=="asset":
 assert "--scope=organizations/123" in a
 data=[dict(assetType="cloudresourcemanager.googleapis.com/"+kind,name="//cloudresourcemanager.googleapis.com/"+key,displayName=label,parentFullResourceName="//cloudresourcemanager.googleapis.com/"+parent) for kind,key,label,parent in [("Folder","folders/1","Shopping","organizations/123"),("Project","projects/2","Orders","folders/1")]]
 data.append(dict(assetType="Store",name="//demo/store",project="projects/2",displayName="Orders workload"))
elif a[0]=="configure":print("demo");sys.exit(0)
elif a[1]=="describe-organization":data="o-test"
elif a[1]=="list-roots":data=[dict(id="r-1",name="Root")]
elif a[1]=="list-organizational-units-for-parent":data=[dict(id="ou-2",name="Billing")] if "r-1" in a else []
elif a[1]=="list-accounts-for-parent":data=[dict(id="123456789012",name="Receipts",state="ACTIVE")] if "ou-2" in a else []
elif a[0]=="configservice":data=[json.dumps(dict(accountId="123456789012",resourceType="Store",resourceId="ledger"))]
else:sys.exit(1)
print(json.dumps(data))
`;
  for (const exe of ["az", "gcloud", "aws"])
    writeFileSync(join(folder, exe), fixture, { mode: 0o700 });
  const env = { ...process.env, PATH: folder, ORBIQ_CLOUD_HOME: folder };
  if (hosted) env.ORBIQ_URL = hosted.url;
  const cli = spawn(python, [file, "--no-browser"], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  let browser;
  try {
    let url;
    for await (const line of createInterface({ input: cli.stdout }))
      if (line.includes("/#")) {
        url = new URL(line.split(" ").at(-1));
        break;
      }
    browser = await chromium.launch({
      channel: process.env.CT_BROWSER || "chrome",
    });
    const page = await browser.newPage({
      viewport: { width: 1500, height: 910 },
    });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url.href);
    const click = (p, name) =>
      p.getByRole("button", { name, exact: true }).first().click();
    for (const [provider, mode, branch, leaf, workload] of [
      [
        "Microsoft Azure",
        /Entire tenant/,
        "retail team",
        "retail",
        "retail workload",
      ],
      [
        "Google Cloud",
        /Entire organization/,
        "Shopping",
        "Orders",
        "Orders workload",
      ],
      ["AWS", /AWS Organizations/, "Billing", "Receipts", "ledger"],
    ]) {
      await page
        .locator(".ct-choices")
        .getByRole("button", { name: new RegExp(provider) })
        .click();
      await page.getByRole("checkbox", { name: mode }).check();
      if (provider === "Microsoft Azure")
        await page
          .getByLabel("Coverage", { exact: true })
          .selectOption("network");
      if (provider === "Google Cloud")
        await page.getByLabel("Organization ID").fill("123");
      if (provider === "AWS") {
        await page.getByLabel("Region", { exact: true }).fill("us-west-2");
        await page.getByLabel("AWS Config aggregator").fill("central");
      }
      await click(page, "Allow read-only access");
      if (provider === "Microsoft Azure") {
        await page.getByText("Live preview", { exact: true }).waitFor();
        await page
          .locator(".nm-cluster")
          .getByText("Tenant Root", { exact: true })
          .first()
          .waitFor();
        assert.equal(
          await page.getByRole("button", { name: "Publish to ORBIQ" }).count(),
          0,
        );
      } else await click(page, "Open snapshot");
      const inspect = async (p) => {
        if (p === hosted?.page) {
          const back = p
            .locator("#top")
            .getByRole("link", { name: "Connector", exact: true });
          await back.waitFor();
          assert.equal(await back.getAttribute("href"), "/lab/connectors");
        }
        if (provider === "Microsoft Azure") {
          await p.locator(".nm-sub").getByText(leaf, { exact: true }).waitFor();
          await p
            .locator(".nm-sub")
            .filter({ hasText: leaf })
            .getByTitle("Show / hide VNets and exposed services")
            .click();
          await p.locator(".nm-entry").getByText(/×1/).first().waitFor();
          await p.locator(".nm-sub").getByText(leaf, { exact: true }).click();
          await p
            .locator("#tabs .on")
            .filter({ hasText: "Selection" })
            .waitFor();
          await p
            .locator("#tabs button")
            .filter({ hasText: "Public exposure" })
            .click();
          await p.getByText("1–1 of 1 records").waitFor();
          await p
            .getByLabel("Filter column Subscription", { exact: true })
            .fill(leaf);
          await p.getByText("1–1 of 1 records").waitFor();
          await p.locator(".ct-filter-chip").click();
          await click(p, "Inventory workspace");
        }
        await p
          .locator(".nm-cluster")
          .getByText(branch, { exact: true })
          .waitFor();
        await p.locator(".nm-sub").getByText(leaf, { exact: true }).waitFor();
        await p
          .locator(".nm-chip")
          .getByText(workload, { exact: true })
          .waitFor();
        if (provider === "Microsoft Azure")
          await p
            .locator(".ct-tree")
            .getByText("Empty group", { exact: true })
            .waitFor();
        if (provider === "Microsoft Azure") {
          await p
            .locator(".nm-entry")
            .getByText(workload, { exact: true })
            .waitFor();
          await click(p, "View Public exposure");
          await p
            .locator("#tablePane td")
            .getByText("PaaS public-all")
            .waitFor();
          assert.equal(await p.locator("#tablePane tbody tr").count(), 1);
          await click(p, "Findings");
          await p.locator("#tablePane td").getByText("EXP-009").waitFor();
          await click(p, "Resources");
        }
        await p.locator(".ct-tree").getByLabel(branch, { exact: true }).check();
        await p.getByText(/3 of \d+ records/).waitFor();
        await p.locator(".ct-tree").getByLabel(leaf, { exact: true }).uncheck();
        await p.getByText(/1 of \d+ records/).waitFor();
        if (provider === "Microsoft Azure")
          await p.locator(".nm-internet").waitFor({ state: "hidden" });
        await click(p, "Show entire hierarchy");
        await p
          .locator(".nm-chip")
          .getByText(workload, { exact: true })
          .waitFor();
        await click(p, "Expand all");
        await p.waitForFunction(() => {
          const pane = document.querySelector("#cy").getBoundingClientRect();
          const boxes = [...document.querySelectorAll(".react-flow__node")].map(
            (n) => n.getBoundingClientRect(),
          );
          return (
            boxes.length > 2 &&
            boxes.every(
              (a, i) =>
                a.width > 0 &&
                a.left >= pane.left &&
                a.right <= pane.right &&
                a.top >= pane.top &&
                a.bottom <= pane.bottom &&
                boxes
                  .slice(i + 1)
                  .every(
                    (b) =>
                      a.right < b.left ||
                      a.left > b.right ||
                      a.top > b.bottom ||
                      a.bottom < b.top,
                  ),
            )
          );
        });
        return p.locator("#tablePane tbody tr").allTextContents();
      };
      await page.locator(".nm-sub").getByText(leaf, { exact: true }).waitFor();
      await page.reload();
      if (provider === "Microsoft Azure") {
        const reads = [];
        page.on("request", (request) => {
          const path = new URL(request.url()).pathname;
          if (["/read", "/signin", "/activity", "/publish"].includes(path))
            reads.push(path);
        });
        const back = page.getByRole("button", {
          name: "Connector",
          exact: true,
        });
        await back.waitFor();
        const snap = page.getByLabel("Snapshot", { exact: true });
        const id = await snap.inputValue();
        for (const [name, repeat] of [
          ["Connector", false],
          ["New snapshot", true],
        ]) {
          await click(page, name);
          await page
            .getByText(repeat ? "NEW SNAPSHOT" : "LOCAL CONNECTOR", {
              exact: true,
            })
            .waitFor();
          assert.equal(
            await page
              .getByRole("checkbox", { name: /Entire tenant/ })
              .isChecked(),
            repeat,
          );
          await page
            .getByRole("button", { name: /View saved snapshots/ })
            .click();
          await back.waitFor();
          assert.equal(await snap.inputValue(), id);
          assert.deepEqual(reads, []);
        }
      }
      const local = await inspect(page);
      if (hosted) {
        const history = await (
          await fetch(url.origin + "/history", {
            headers: { "X-CloudTwin": url.hash.slice(1) },
          })
        ).json();
        const latest = history.history[0];
        if (provider === "Microsoft Azure")
          assert.equal(latest.scope, "azure-tenant-network");
        await click(page, "Publish to ORBIQ");
        await page.getByLabel("Single-use code").fill(await hosted.generate());
        await click(page, "Confirm publish");
        await page.getByText(/Published\. Refresh/).waitFor();
        await click(page, "Close");
        const saved = await (
          await hosted.request("history?library=1", "alice")
        ).json();
        assert.deepEqual(
          saved.history.find((s) => s.id === latest.id),
          latest,
        );
        await hosted.page.reload();
        assert.deepEqual(await inspect(hosted.page), local);
      }
      console.log(
        provider,
        "organization hierarchy and branch selection passed",
        hosted ? "with publish" : "locally",
      );
      await click(page, "New snapshot");
    }
    if (hosted) {
      const target = hosted.page.getByLabel("Cloud source");
      const options = await target.locator("option").allTextContents();
      await target.selectOption({
        index: options.findIndex((name) => name.startsWith("Google Cloud")),
      });
      const choice = await target.inputValue();
      await hosted.page.reload();
      await hosted.page
        .locator(".nm-chip")
        .getByText("Orders workload", { exact: true })
        .waitFor();
      assert.equal(await target.inputValue(), choice);
    }
    assert.deepEqual(errors, []);
  } finally {
    cli.kill();
    await browser?.close();
  }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href)
  await organizationChecks(process.argv[2] || "dist/orbiq-cloudtwin.pyz");
