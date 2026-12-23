import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const live = process.argv.includes("--local-status");
const folder = mkdtempSync(join(tmpdir(), "ct-start-"));
const env = { ...process.env, ORBIQ_CLOUD_HOME: folder };
if (!live) {
  env.PATH = folder;
  writeFileSync(
    join(folder, "az"),
    '#!/bin/sh\necho "Please run az login" >&2\nexit 1\n',
    { mode: 0o700 },
  );
  writeFileSync(
    join(folder, "gcloud"),
    `#!/bin/sh
case "$1" in
 auth) echo '[{"status":"ACTIVE"}]' ;;
 config) echo '{"core":{"project":"example-project"}}' ;;
 compute) echo yes > "$ORBIQ_CLOUD_HOME/read"
   while [ ! -f "$ORBIQ_CLOUD_HOME/continue" ]; do /bin/sleep 0.1; done
   echo '[]' ;;
 run) echo '[{"metadata":{"name":"Orders API","uid":"123","labels":{"cloud.googleapis.com/location":"west"}},"status":{"conditions":[{"type":"Ready","status":"True"}]}}]' ;;
 sql) echo "Permission denied" >&2; exit 1 ;;
 storage) echo '[{"name":"Example bucket","location":"US"}]' ;;
 *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  );
}
const python =
  process.env.PYTHON ||
  (await import("node:child_process"))
    .execFileSync("which", ["python3"], { encoding: "utf8" })
    .trim();
const start = () =>
  spawn(
    python,
    [process.env.CT_ARCHIVE || "dist/orbiq-cloudtwin.pyz", "--no-browser"],
    {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
async function link(server) {
  for await (const line of createInterface({ input: server.stdout })) {
    if (line.includes("/#")) return line.split(" ").at(-1);
  }
  throw new Error("Missing private URL");
}
let srv = start();
let browser;
try {
  const url = await link(srv);
  browser = await chromium.launch({
    channel: process.env.CT_BROWSER || "chrome",
  });
  const page = await browser.newPage({
    viewport: { width: 1000, height: 800 },
  });
  page.setDefaultTimeout(7000);
  const connector = page.getByRole("button", {
    name: "Connector",
    exact: true,
  });

  await page.goto(url);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByText("Choose a cloud").waitFor();
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.getByText("Choose a cloud").waitFor();
  const project = page.getByLabel("Project", { exact: true });
  if (live) {
    console.log(
      "Local CLI states",
      await page.locator(".ct-choices small").allTextContents(),
    );
    console.log(
      "Prefilled project",
      (await project.count()) === 1 && !!(await project.inputValue()),
    );
  } else {
    assert.equal(await project.inputValue(), "example-project");
    assert.equal(
      await page.getByLabel("Inventory", { exact: true }).inputValue(),
      "project",
    );
    await page.getByLabel("Inventory", { exact: true }).selectOption("vm");
    assert.equal(
      await page.getByLabel("Zone", { exact: true }).inputValue(),
      "all-zones",
    );
    await page.getByLabel("Inventory", { exact: true }).selectOption("project");
    await page.screenshot({ path: join(folder, "start.png") });
    await page.getByRole("button", { name: /Microsoft Azure/ }).click();
    await page
      .getByRole("button", { name: "Sign in with Microsoft Azure" })
      .waitFor();
    await page.getByRole("button", { name: /AWS/ }).click();
    await page.getByText(/aws configure sso/).waitFor();
    assert.match(
      await page.locator(".ct-setup a").first().getAttribute("href"),
      /^https:\/\/docs.aws.amazon.com\//,
    );
    await page.getByRole("button", { name: /Google Cloud/ }).click();
    await page.getByRole("button", { name: "Check again" }).click();
    await page.getByRole("button", { name: "Check again" }).waitFor();
    const denied = await fetch(new URL("/read", url), {
      method: "POST",
      headers: {
        Origin: new URL(url).origin,
        "X-CloudTwin": new URL(url).hash.slice(1),
      },
      body: JSON.stringify({
        provider: "gcp",
        account: "example-project",
        scope: "all-zones",
      }),
    });
    assert.equal(denied.status, 403);
    assert(!existsSync(join(folder, "read")));
    const started = page.waitForResponse((r) => r.url().endsWith("/read"));
    await page.getByRole("button", { name: "Allow read-only access" }).click();
    const accepted = await started;
    assert.equal(accepted.status(), 202);
    const job = await accepted.json();
    assert.equal(job.state, "running");
    await page.getByText("Preparing your first snapshot").waitFor();
    await page
      .getByRole("status")
      .getByText(/Reading Google Cloud services|Checked \d+ of \d+ services/)
      .waitFor();
    const auth = {
      Origin: new URL(url).origin,
      "X-CloudTwin": new URL(url).hash.slice(1),
    };
    assert.equal((await fetch(new URL("/alive", url))).status, 403);
    const current = async () =>
      (await (await fetch(new URL("/alive", url), { headers: auth })).json())
        .read;
    assert.equal((await current()).id, job.id);
    const duplicate = await fetch(new URL("/read", url), {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        provider: "gcp",
        consent: true,
        account: "example-project",
        scope: "project-wide",
      }),
    });
    assert.equal(duplicate.status, 409);
    assert.deepEqual(
      (await (await fetch(new URL("/history", url), { headers: auth })).json())
        .history,
      [],
    );
    await page.reload();
    await page.getByRole("progressbar").waitFor();
    assert.equal((await current()).id, job.id);
    await page.getByRole("button", { name: "Sketch a network" }).click();
    await page.locator('input[name="network"]').fill("Draft network");
    writeFileSync(join(folder, "continue"), "yes");
    await page.getByRole("progressbar").waitFor({ state: "detached" });
    assert.equal((await current()).state, "ready");
    assert.equal(
      await page.locator('input[name="network"]').inputValue(),
      "Draft network",
    );
    await page.getByRole("button", { name: "Close sketch" }).click();
    await page.getByText("Partial inventory").waitFor();
    await page.getByText("Permission denied").waitFor();
    await page
      .locator(".ct-check")
      .filter({ hasText: "Compute instance" })
      .getByText("0 records")
      .waitFor();
    await page.screenshot({ path: join(folder, "review.png"), fullPage: true });
    await page.getByRole("button", { name: "Explore map" }).click();
    await page.getByRole("button", { name: /Orders API/ }).waitFor();
    assert(existsSync(join(folder, "read")));
    const saved = page.getByRole("button", { name: /View saved snapshots/ });
    await page.reload();
    await connector.waitFor();
    for (const width of [1024, 375]) {
      await page.setViewportSize({ width, height: 812 });
      for (const end of [false, true]) {
        await page.locator("#top").evaluate((el, end) => {
          el.scrollLeft = end ? el.scrollWidth : 0;
        }, end);
        const box = await connector.boundingBox();
        assert(box && box.x >= 0 && box.x + box.width <= width && box.y < 60);
      }
    }
    await page.screenshot({
      path: join(folder, "toolbar.png"),
      clip: { x: 0, y: 0, width: 375, height: 100 },
    });
    await connector.click();
    await page.getByText("Choose a cloud").waitFor();
    await saved.click();
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.getByText("Partial inventory").waitFor();
    await page.getByText("Permission denied").waitFor();
    await page
      .locator(".ct-check")
      .filter({ hasText: "Compute instance" })
      .getByText("0 records")
      .waitFor();
    await page.screenshot({ path: join(folder, "review.png"), fullPage: true });
    await page.getByRole("button", { name: "Explore map" }).click();
    await page.getByRole("button", { name: /Orders API/ }).waitFor();
    await page.getByRole("button", { name: "New snapshot" }).click();
    await page.getByRole("button", { name: /Microsoft Azure/ }).click();
    writeFileSync(
      join(folder, "az"),
      `#!/bin/sh
case "$1 $2" in
 "account show") echo '{"id":"demo-sub","state":"Enabled","name":"Retail","username":"user-one"}' ;;
 "account list") echo '[{"id":"demo-sub","name":"Retail","username":"user-one"},{"id":"second-sub","name":"Other","username":"USER-ONE"},{"id":"unrelated","name":"Unrelated","username":"user-two"}]' ;;
 "rest --method")
   if [ ! -f "$ORBIQ_CLOUD_HOME/attempt" ]; then
     echo yes > "$ORBIQ_CLOUD_HOME/attempt"
     echo 'BadRequest InvalidQuery PRIVATE' >&2
     exit 1
   fi
   echo '{"data":[{"name":"Graph fixture","id":"/subscriptions/demo-sub/a","type":"Example"}]}' ;;
 "resource list") echo '[{"id":"/subscriptions/demo-sub/b","name":"List fixture","type":"Store"}]' ;;
 "group show") echo '"/subscriptions/demo-sub/resourceGroups/retail"' ;;
 *) exit 1 ;;
esac
`,
    );
    await page.getByRole("button", { name: "Check again" }).click();
    const mode = page.getByLabel("Inventory", { exact: true });
    await mode.waitFor();
    assert.equal(
      await page
        .getByLabel("Subscription ID", { exact: true })
        .locator("option")
        .count(),
      2,
    );
    const read = () =>
      page.getByRole("button", { name: "Allow read-only access" }).click();
    await read();
    await page
      .getByRole("alert")
      .filter({ hasText: /Azure Resource Graph failed/ })
      .waitFor();
    assert(!(await page.getByRole("alert").innerText()).includes("PRIVATE"));
    const count = () =>
      Number(
        execFileSync(python, [
          "-c",
          "import sqlite3,sys; print(sqlite3.connect(sys.argv[1]).execute('select count(*) from snapshots').fetchone()[0])",
          join(folder, "history.sqlite"),
        ]).toString(),
      );
    assert.equal(count(), 1);
    await page.getByRole("button", { name: "Review setup" }).click();
    for (const [choice, total] of [
      ["subscription", 2],
      ["basic", 3],
      ["group", 4],
    ]) {
      await mode.selectOption(choice);
      if (choice === "group")
        await page.getByLabel("Resource group", { exact: true }).fill("retail");
      await read();
      await page.getByRole("button", { name: "Open snapshot" }).click();
      await page.getByRole("button", { name: "New snapshot" }).waitFor();
      assert.equal(count(), total);
      await page.getByRole("button", { name: "New snapshot" }).click();
    }
    assert.equal(
      await page.getByLabel("Resource group", { exact: true }).inputValue(),
      "retail",
    );
    await page.reload();
    await connector.waitFor();
    assert.equal(await page.locator(".ct-choices").count(), 0);
    // Reopen the terminal link in a clean tab with a completed read and local history.
    const fresh = await browser.newPage();
    fresh.setDefaultTimeout(7000);
    const requests = [];
    fresh.on("request", (req) => {
      const path = new URL(req.url()).pathname;
      if (
        ["/session", "/signin", "/activity", "/read", "/publish"].includes(path)
      )
        requests.push(path);
    });
    await fresh.goto(url);
    await fresh
      .getByRole("button", { name: "New snapshot", exact: true })
      .waitFor();
    assert.equal(count(), 4);
    assert.equal(await fresh.locator(".ct-choices").count(), 0);
    assert.deepEqual(requests, []);
    await fresh
      .getByRole("button", { name: "New snapshot", exact: true })
      .click();
    const group = fresh.getByLabel("Resource group", { exact: true });
    assert.equal(await group.inputValue(), "retail");
    await group.press("Enter");
    await fresh.getByRole("button", { name: /View saved snapshots/ }).click();
    await fresh
      .getByRole("button", { name: "New snapshot", exact: true })
      .click();
    await group.waitFor();
    assert.equal(count(), 4);
    assert.deepEqual(requests, []);
    await fresh.getByRole("button", { name: "Allow read-only access" }).click();
    await fresh.getByRole("button", { name: "Open snapshot" }).click();
    assert.equal(count(), 5);
    assert.deepEqual(requests, ["/read"]);
    await fresh.close();
  }
  const exit = once(srv, "exit");
  srv.kill("SIGINT");
  await exit;
  await page.getByText("Local console disconnected").waitFor();
  if (!live) {
    // No CLI process may run during startup, snapshot switching or reload.
    for (const tool of ["az", "gcloud", "aws"]) {
      writeFileSync(
        join(folder, tool),
        '#!/bin/sh\necho called >> "$ORBIQ_CLOUD_HOME/cli-calls"\nexit 1\n',
        { mode: 0o700 },
      );
    }
    srv = start();
    let resume;
    const delay = new Promise((resolve) => {
      resume = resolve;
    });
    let checks = 0;
    await page.route("**/session", async (route) => {
      checks++;
      await delay;
      await route.continue();
    });
    const nextUrl = await link(srv);
    const mutations = [];
    page.on("request", (req) => {
      const path = new URL(req.url()).pathname;
      if (["/signin", "/activity", "/read", "/publish"].includes(path))
        mutations.push(path);
    });
    const history = await (
      await fetch(new URL("/history", nextUrl), {
        headers: { "X-CloudTwin": new URL(nextUrl).hash.slice(1) },
      })
    ).json();
    assert.equal(history.history.length, 5);
    const [latest, earlier] = history.history;
    await page.goto(nextUrl);
    const snapshots = page.getByLabel("Snapshot", { exact: true });
    await snapshots.waitFor();
    assert.equal(await snapshots.inputValue(), latest.id);
    await snapshots.selectOption(earlier.id);
    await page.reload();
    await snapshots.waitFor();
    assert.equal(await snapshots.inputValue(), earlier.id);
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    assert.equal(checks, 0);
    assert(!existsSync(join(folder, "cli-calls")));
    assert.deepEqual(mutations, []);
    await connector.click();
    await page.getByText("Checking local cloud CLIs…").waitFor();
    await page
      .getByRole("button", { name: /View saved snapshots .*5/ })
      .click();
    await snapshots.waitFor();
    assert.equal(await snapshots.inputValue(), earlier.id);
    await connector.click();
    await page.getByText("Checking local cloud CLIs…").waitFor();
    resume();
    await page.getByText("Choose a cloud").waitFor();
    assert.equal(checks, 1);
    assert(existsSync(join(folder, "cli-calls")));
    await page.getByText("LOCAL CONNECTOR", { exact: true }).waitFor();
    await page.reload();
    await snapshots.waitFor();
    assert.equal(await snapshots.inputValue(), earlier.id);
    assert.equal(checks, 1);
    assert.deepEqual(mutations, []);
    console.log(
      "Latest saved snapshot opened without any CLI calls. Selection, refresh, cancellation and explicit consent passed.",
    );
    await page.screenshot({
      path: join(folder, "connector.png"),
      clip: { x: 0, y: 0, width: 1000, height: 470 },
    });
  }
  console.log("Startup and shutdown passed", folder);
} finally {
  await browser?.close();
  if (srv.exitCode === null) srv.kill();
}
