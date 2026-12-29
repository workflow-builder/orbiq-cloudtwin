// Test the portable UI against synthetic processes, without reading the host.
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const folder = mkdtempSync(join(tmpdir(), "ct-machine-"));
const python = execFileSync(
  process.platform === "win32" ? "python" : "python3",
  ["-c", "import sys; print(sys.executable)"],
  { encoding: "utf8" },
).trim();
const archive =
  process.env.CT_ARCHIVE ||
  (existsSync("dist/orbiq-cloudtwin.pyz")
    ? "dist/orbiq-cloudtwin.pyz"
    : "client/public/cloudtwin/orbiq-cloud.pyz");
const server = spawn(python, [archive, "--no-browser"], {
  env: { ...process.env, ORBIQ_CLOUD_HOME: folder, PATH: folder },
  stdio: ["ignore", "pipe", "inherit"],
});
const app = "Google Chrome for Testing";
const row = (pid, parent, name, cpu = 0, bundle = app) => ({
  pid,
  parent,
  name,
  cpu,
  app: bundle,
  rss: 21500,
  state: "S",
  elapsed: 73,
  ports: [],
  system: false,
});
const snap = {
  hardware: {
    os: "macOS",
    cores: 12,
    chip: "Apple silicon",
    ram: 24 * 2 ** 30,
  },
  captured: 1800000000000,
  seconds: 1.05,
  warnings: [],
  containers: 0,
  processes: [
    ...[100, 200, 300].flatMap((pid) => [
      row(pid, 1, app),
      row(pid + 1, pid, app + " Helper (GPU)", 88),
      row(pid + 2, pid, app + " Helper (Renderer)", 32),
    ]),
    row(400, 1, "firefox", 2, "Firefox"),
    row(401, 400, "plugin-container", 3, "Firefox"),
    row(500, 1, "Code", 0, "Visual Studio Code"),
    row(501, 500, "codex", 1, ""),
    row(502, 1, "claude", 1, ""),
    { ...row(600, 1, "postgres", 1, ""), ports: [5433] },
    row(601, 600, "postgres", 0, ""),
    row(700, 1, "Finder", 2, "Finder"),
  ],
  agents: {
    window: 300,
    partial: false,
    threads: [
      {
        subagent: false,
        turns: [[20, null]],
        calls: [
          [21, 32],
          [220, 270],
        ],
      },
      { subagent: true, turns: [[125, 167]], calls: [] },
    ],
  },
};
const winRow = (pid, parent, name, threads, cpu = 0) => ({
  ...row(pid, parent, name, cpu, ""),
  threads,
  state: "",
});
const windows = {
  ...snap,
  hardware: {
    os: "Windows (build 26100)",
    chip: "Intel Core Ultra 7",
    cores: 16,
    ram: 32 * 2 ** 30,
  },
  processes: [
    ...[100, 200].flatMap((pid) => [
      winRow(pid, 1, "msedge.exe", 33, 10),
      winRow(pid + 1, pid, "msedge.exe", 12, 87),
      winRow(pid + 2, pid, "msedge.exe", 8, 7),
    ]),
    winRow(350, 1, "Chrome.EXE", 22, 11),
    winRow(370, 1, "Code.exe", 19, 12),
    winRow(380, 370, "Codex.exe", 9, 5),
    winRow(390, 1, "WindowsTerminal.exe", 13, 3),
    { ...winRow(400, 1, "svchost.exe", 10), ports: [8421] },
    winRow(450, 1, "wslhost.exe", 4),
    { ...winRow(4, 0, "System", 90, null), system: true, rss: null, elapsed: null },
  ],
};
let browser;
try {
  let url;
  for await (const line of createInterface({ input: server.stdout }))
    if (line.includes("/#")) {
      url = line.split(" ").at(-1);
      break;
    }
  assert.ok(url);
  const issues = [];
  browser = await chromium.launch({
    channel: process.env.CT_BROWSER || "chrome",
  });
  const page = await browser.newPage({
    viewport: { width: 1380, height: 865 },
    colorScheme: "light",
  });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (err) => issues.push(err.message));
  const button = (name) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  let reads = 0;
  let sample = snap;
  await page.route("**/machine", async (route) => {
    const req = route.request();
    assert.equal(req.method(), "POST");
    assert.deepEqual(req.postDataJSON(), { consent: true, agents: true });
    reads++;
    await route.fulfill({ json: sample });
  });
  await page.goto(url);
  await button("This computer").click();
  assert.equal(reads, 0);
  const choice = page.getByRole("checkbox", { name: /Include Codex/ });
  assert.equal(await choice.isChecked(), false);
  await choice.check();
  await button("Read this computer").click();
  await button(/^3 browser trees/).waitFor();
  assert.equal(reads, 1);
  await button(/^3 browser trees/).click();
  assert.equal(await button(/^PID 100 /).count(), 0);
  await button(/^3 browser trees/).click();
  await button(/^PID 100 /).click();
  const helper = button(/^GPU helper PID 101/);
  await helper.waitFor();
  const parent = await button(/^PID 100 /).boundingBox();
  assert.ok((await helper.boundingBox()).x > parent.x);
  assert.ok((await page.locator(".react-flow__edge-path").count()) > 5);
  await helper.click();
  await page.getByText("Parent PID 100", { exact: true }).waitFor();
  await helper.click();
  if (process.env.CT_SCREEN_DIR)
    await page.screenshot({
      path: join(process.env.CT_SCREEN_DIR, "machine.png"),
    });
  await button("Agent activity").click();
  await button(/Thread 1/).waitFor();
  await button(/Subagent 2/).click();
  await page.getByText(/Subagent 2 · Turns/).waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator(".mt-machine.ct-night").waitFor();
  if (process.env.CT_SCREEN_DIR)
    await page.screenshot({
      path: join(process.env.CT_SCREEN_DIR, "agents.png"),
    });
  await button("CPU activity").click();
  await button(/PID 101/).click();
  await page.getByText(/RSS · .* elapsed/).waitFor();
  await button("Processes").click();
  await page.getByRole("searchbox").fill("5433");
  assert.equal(await page.locator("tbody tr").count(), 1);
  await button("postgres").click();
  await page.getByText(/1 children|1 child/).waitFor();
  await button("System map").click();
  await helper.waitFor();
  await button("Refresh").click();
  await button("Refresh").waitFor();
  assert.equal(reads, 2);
  await helper.waitFor();
  await button("Collapse all").click();
  assert.equal(await helper.count(), 0);
  await button("Expand groups").click();
  await button(/^TCP 5433/).waitFor();
  await button("Connector").click();
  await button(/Microsoft Azure/).waitFor();
  assert.equal(await page.locator(".mt-machine").count(), 0);

  sample = windows;
  await button("This computer").click();
  await choice.check();
  await button("Read this computer").click();
  await button(/^Windows PC /).waitFor();
  await button(/^Microsoft Edge 6 processes/).waitFor();
  await button(/^Chrome 1 process/).waitFor();
  await button(/^VS Code /).waitFor();
  await button(/^PID 100 /).click();
  const edgeChild = button(/^msedge.exe PID 101/);
  await edgeChild.waitFor();
  assert.ok((await edgeChild.boundingBox()).x > (await button(/^PID 100 /).boundingBox()).x);
  await edgeChild.click();
  await page.getByText(/12 threads · .* RSS/).waitFor();
  await edgeChild.click();
  await button(/^Local services /).click();
  await button(/^Service Host /).waitFor();
  await button(/^WSL /).waitFor();
  if (process.env.CT_SCREEN_DIR)
    await page.screenshot({
      path: join(process.env.CT_SCREEN_DIR, "windows.png"),
    });
  await button("Agent activity").click();
  await page.getByText("codex · 1", { exact: true }).waitFor();
  await button("Processes").click();
  await button("Threads").click();
  const first = page.locator("tbody tr").first();
  assert.equal(await first.locator("button").innerText(), "System");
  assert.equal(await first.getByText("—", { exact: true }).count(), 3);
  await page.getByRole("searchbox").fill("8421");
  await button("svchost.exe").waitFor();
  sample = { ...windows, hardware: { ...windows.hardware, os: "Windows Server (build 26100)" } };
  await button("Refresh").click();
  await button("System map").click();
  await button(/^Windows Server \d+ processes/).waitFor();
  await button("Connector").click();
  await button(/Microsoft Azure/).waitFor();
  assert.deepEqual(issues, []);
  console.log(
    "Machine map, inline helpers, agent intervals, CPU, process filter, theme, Windows PC and Server fixtures and connector return passed.",
  );
} finally {
  await browser?.close();
  server.kill("SIGINT");
}
