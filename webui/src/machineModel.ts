export type ProcessRow = {
  pid: number;
  parent: number;
  name: string;
  app: string;
  system: boolean;
  cpu: number | null;
  rss: number | null;
  elapsed: number | null;
  state: string;
  threads?: number;
  ports: number[];
};
export type Interval = [number, number | null];
export type AgentThread = {
  subagent: boolean | null;
  turns: Interval[];
  calls: Interval[];
};
export type MachineSnapshot = {
  captured: number;
  seconds: number;
  warnings: string[];
  hardware: {
    os: string;
    chip: string;
    cores: number | null;
    ram: number | null;
  };
  containers: number | null;
  processes: ProcessRow[];
  agents?: { window: number; partial: boolean; threads: AgentThread[] } | null;
};
export const groups = [
  "Browsers",
  "Apps & AI",
  "Local services",
  "System & other",
] as const;
export type Category = (typeof groups)[number];
export const stateLabel = (value: string) =>
  (
    ({
      S: "Sleeping",
      I: "Idle",
      R: "Running",
      T: "Stopped",
      U: "Waiting",
      D: "Waiting",
      Z: "Exited",
    }) as Record<string, string>
  )[value] || value;
export const processStatus = (p: ProcessRow) =>
  p.threads == null
    ? stateLabel(p.state)
    : p.threads + (p.threads === 1 ? " thread" : " threads");
export function memory(kb: number | null) {
  if (kb == null) return "—";
  if (kb >= 1048576) return (kb / 1048576).toFixed(2) + " GiB";
  return kb >= 1024 ? Math.round(kb / 1024) + " MiB" : kb + " KiB";
}
export function age(total: number | null) {
  if (total == null) return "—";
  return [
    Math.floor(total / 86400) + "d",
    (Math.floor(total / 3600) % 24) + "h",
    (Math.floor(total / 60) % 60) + "m",
    (total % 60) + "s",
  ]
    .slice(
      total >= 86400 ? 0 : total >= 3600 ? 1 : 2,
      total >= 86400 ? 2 : total >= 3600 ? 3 : 4,
    )
    .join(" ");
}
export const pct = (n: number | null) => (n == null ? "—" : n.toFixed(1) + "%");
export const cpu = (rows: ProcessRow[]) =>
  rows.reduce((x, p) => x + (p.cpu ?? 0), 0);
export const cores = (rows: ProcessRow[]) =>
  rows.some((r) => r.cpu !== null)
    ? (cpu(rows) / 100).toFixed(2) + " cores"
    : "CPU unavailable";
export const byCpu = (a: ProcessRow, b: ProcessRow) =>
  (b.cpu ?? -1) - (a.cpu ?? -1) ||
  (b.rss ?? -1) - (a.rss ?? -1) ||
  a.pid - b.pid;

// Retain the exact executable in process details and use familiar names on the map.
export const executableName = (p: ProcessRow) =>
  /\.exe$/i.test(p.name) ? p.name.slice(0, -4).toLowerCase() : p.name;
const windowsApps = new Map<string, [Category, string]>([
  ["msedge", [groups[0], "Microsoft Edge"]],
  ["chrome", [groups[0], "Chrome"]],
  ["firefox", [groups[0], "Firefox"]],
  ["brave", [groups[0], "Brave Browser"]],
  ["code", [groups[1], "VS Code"]],
  ["codex", [groups[1], "Codex"]],
  ["claude", [groups[1], "Claude"]],
  ["devenv", [groups[1], "Visual Studio"]],
  ["chatgpt", [groups[1], "ChatGPT"]],
  ["powershell", [groups[1], "Windows PowerShell"]],
  ["pwsh", [groups[1], "PowerShell"]],
  ["windowsterminal", [groups[1], "Windows Terminal"]],
  ["cmd", [groups[1], "Command Prompt"]],
  ["svchost", [groups[2], "Service Host"]],
  ["sqlservr", [groups[2], "SQL Server"]],
  ["wsl", [groups[2], "WSL"]],
  ["wslhost", [groups[2], "WSL"]],
  ["vmmemwsl", [groups[2], "WSL"]],
]);
export function classify(p: ProcessRow): [Category, string] {
  const name = p.app || executableName(p);
  const windows = !p.app && (/\.exe$/i.test(p.name) || /^vmmemwsl$/i.test(name));
  if (windows) {
    const label = windowsApps.get(name.toLowerCase());
    if (label) return label;
  }
  if (
    /chrome|chromium|firefox|safari|brave browser|microsoft edge|vivaldi|^arc$|^opera$|^msedge$/i.test(
      name,
    )
  )
    return [groups[0], name.replace(/^Google Chrome/, "Chrome")];
  if (/^(docker|com\.docker|dockerd|containerd)/i.test(name))
    return [
      groups[2],
      /^(docker|docker desktop|com\.docker.*)$/i.test(name)
        ? "Docker Desktop"
        : name,
    ];
  if (/^(postgres|postmaster)(:|$| )/i.test(name))
    return [groups[2], "PostgreSQL"];
  if (
    /^(python[0-9.]*|ollama|mysqld|mariadbd|mongod|redis-server|nginx|httpd|caddy|node|deno|bun)$/i.test(
      name,
    )
  )
    return [groups[2], /^python/i.test(name) ? "Python" : name];
  if (
    /^(codex|codex-code-mode-host|claude|opencode|opencode-pty|chatgpt|cursor|visual studio code|code|copilot-runtime|gemini|windsurf|zed|antigravity|xcode|idea|terminal|iterm2)$/i.test(
      name,
    )
  )
    return [groups[1], name === "Visual Studio Code" ? "VS Code" : name];
  if (p.system && !p.app) return [groups[3], "System services"];
  return [groups[3], p.app || (windows ? name : "Other processes")];
}
function indexBy<T, K>(rows: T[], key: (x: T) => K) {
  const out = new Map<K, T[]>();
  for (const row of rows) {
    const id = key(row);
    if (!out.has(id)) out.set(id, []);
    out.get(id)!.push(row);
  }
  return out;
}
function role(p: ProcessRow) {
  if (p.name.includes("(Renderer)")) return "Renderer";
  if (p.name.includes("(GPU)")) return "GPU helper";
  if (p.name.includes("crashpad")) return "Crash handler";
  return p.name.replace(/^Google Chrome (for Testing )?Helper/, "Helper");
}
export type Card = {
  id: string;
  kind: "host" | "group" | "app" | "summary" | "process" | "more";
  label: string;
  sub: string;
  category?: Category;
  rows: ProcessRow[];
  children: Card[];
  process?: ProcessRow;
  expanded?: boolean;
  multipleBrowsers?: boolean;
  target?: string;
  parent?: string;
  note?: string;
  share?: number;
};
const count = (rs: ProcessRow[]) =>
  rs.length + (rs.length === 1 ? " process" : " processes");
const card = (
  id: string,
  kind: Card["kind"],
  label: string,
  rows: ProcessRow[],
  category?: Category,
  sub = count(rows),
): Card => ({ id, kind, label, sub, category, rows, children: [] });
export type Expansion = { open: Set<string>; pages: Record<string, number> };
export function machineTree(data: MachineSnapshot, { open, pages }: Expansion) {
  const all = data.processes;
  const root = card(
    "machine",
    "host",
    data.hardware.os.startsWith("macOS")
      ? "Your Mac"
      : data.hardware.os.startsWith("Windows Server")
        ? "Windows Server"
        : data.hardware.os.startsWith("Windows")
          ? "Windows PC"
          : "This computer",
    all,
  );
  const byParent = indexBy(all, (r) => r.parent);
  const subRows = (r: ProcessRow) =>
    (byParent.get(r.pid) || []).filter((v) => v !== r);
  const sorted = (lists: ProcessRow[][]) =>
    lists.sort((a, b) => cpu(b) - cpu(a) || b.length - a.length);
  const groupRows = indexBy(all, (p) => classify(p)[0]);
  function page<T>(parent: Card, items: T[], toNode: (item: T) => Card) {
    const limit = 8,
      offset =
        Math.min(
          pages[parent.id] || 0,
          Math.floor((items.length - 1) / limit),
        ) * limit;
    if (!items.length) return;
    parent.children = items.slice(offset, offset + limit).map(toNode);
    if (items.length > limit) {
      const more = card(
        parent.id + ":more",
        "more",
        offset + limit < items.length
          ? "Next " + Math.min(limit, items.length - offset - limit)
          : "First page",
        [],
        parent.category,
        offset +
          1 +
          "–" +
          Math.min(offset + limit, items.length) +
          " of " +
          items.length,
      );
      more.target = parent.id;
      more.note = String(
        offset + limit < items.length ? offset / limit + 1 : 0,
      );
      parent.children.push(more);
    }
  }
  function process(
    p: ProcessRow,
    parent: Card,
    ancestors: number[],
    treeTotal?: number,
  ): Card {
    const children = subRows(p)
      .filter((c) => !ancestors.includes(c.pid))
      .sort(byCpu);
    const browser = treeTotal != null;
    const rows = browser ? [p, ...children] : [p];
    const z = card(
      parent.id + ":" + p.pid,
      "process",
      browser ? "PID " + p.pid : role(p),
      rows,
      parent.category,
      browser ? children.length + " helpers" : "PID " + p.pid,
    );
    z.process = p;
    z.expanded = open.has(z.id);
    if (browser) {
      z.share = treeTotal ? cpu(rows) / treeTotal : 0;
      z.note =
        children.filter((c) => (c.cpu ?? 0) > 50).length +
        " busy · " +
        age(p.elapsed);
    }
    if (z.expanded && ancestors.length < 32)
      page(z, children, (c) => process(c, z, [...ancestors, p.pid]));
    return z;
  }
  for (const category of groups) {
    const members = groupRows.get(category);
    if (!members) continue;
    const group = card(category, "group", category, members, category);
    root.children.push(group);
    group.expanded = open.has(category);
    if (!group.expanded) continue;
    const apps = sorted([...indexBy(members, (p) => classify(p)[1]).values()]);
    page(group, apps, (rs) => {
      const name = classify(rs[0])[1];
      const app = card(category + ":" + name, "app", name, rs, category);
      const ids = new Set(rs.map((p) => p.pid));
      let roots = rs.filter((r) => r.pid === r.parent || !ids.has(r.parent));
      if (!roots.length) roots = rs.slice(0, 1);
      const isBrowser = category === groups[0];
      const main = isBrowser
        ? roots.filter((p) => !p.name.includes("crashpad") && subRows(p).length)
        : [];
      const heads = main.length ? main : roots;
      app.multipleBrowsers = main.length > 1;
      const rootSet = new Set(heads);
      const other = roots.filter((p) => !rootSet.has(p));
      const ports = Array.from(new Set(rs.flatMap((p) => p.ports)));
      const type = main.length ? "browser tree" : "root process";
      const summary = card(
        app.id + ":roots",
        "summary",
        heads.length +
          " " +
          type +
          (heads.length === 1 ? "" : type === "root process" ? "es" : "s"),
        rs,
        category,
      );
      const busy = rs.filter(
        (r) => !rootSet.has(r) && (r.cpu ?? 0) > 50,
      ).length;
      summary.sub = main.length
        ? busy + (busy === 1 ? " busy helper" : " busy helpers")
        : cores(rs);
      if (name === "ChatGPT") {
        const helpers = rs.filter((p) => /^codex/i.test(p.name)).length;
        if (helpers) summary.sub = helpers + " Codex helpers";
      }
      if (ports.length && !main.length) {
        summary.label =
          ports.length === 1 ? "TCP " + ports[0] : ports.length + " TCP ports";
        summary.sub =
          "Loopback · " +
          heads.length +
          (heads.length === 1 ? " root" : " roots");
      }
      if (name === "Docker Desktop" || name === "dockerd") {
        summary.label = "Docker engine";
        summary.sub =
          data.containers == null
            ? "Count unavailable"
            : data.containers +
              (data.containers === 1 ? " container" : " containers");
      }
      app.target = summary.id;
      app.expanded = summary.expanded = open.has(summary.id);
      app.children.push(summary);
      if (summary.expanded) {
        const total = main.length ? cpu(rs) : undefined;
        const sum = (p: ProcessRow) => cpu([p, ...subRows(p)]);
        page(
          summary,
          heads.sort((a, b) => sum(b) - sum(a) || byCpu(a, b)),
          (p) => process(p, summary, [], total),
        );
        if (other.length) {
          const extra = card(
            app.id + ":other",
            "summary",
            other.every((p) => p.name.includes("crashpad"))
              ? "Crash handlers"
              : "Other roots",
            other,
            category,
          );
          extra.expanded = open.has(extra.id);
          if (extra.expanded)
            page(extra, other.sort(byCpu), (r) => process(r, extra, []));
          app.children.push(extra);
        }
      }
      return app;
    });
  }
  return root;
}

export type Placement = {
  node: Card;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
};
// Compact adjacent branches using their occupied ranges in each column.
export function layout(root: Card) {
  const widths = [152, 176, 210, 185, 185, 185];
  const next: number[] = [];
  const placed: Placement[] = [];
  function visit(
    node: Card,
    depth: number,
    x: number,
    top: number,
    parent?: Card,
  ): number {
    const width = widths[depth] || 185;
    node.parent = parent?.id;
    const height =
      node.kind === "host"
        ? 180
        : node.kind === "group"
          ? 66
          : node.kind === "process" && node.expanded && !node.children.length
            ? 155
            : node.share != null
              ? 85
              : node.kind === "more"
                ? 44
                : 58;
    const start = Math.max(top, next[depth] || 0);
    const childX = x + width + 48;
    let branchTop = start;
    const ys = node.children.map((c) => {
      const y = visit(c, depth + 1, childX, branchTop, node);
      if (node.kind === "host") branchTop = Math.max(...next.slice(1)) + 6;
      return y;
    });
    const mid = ys.length
      ? (ys[0] + ys[ys.length - 1]) / 2
      : start + height / 2;
    const y = Math.max(start, mid - height / 2);
    next[depth] = y + height + 12;
    placed.push({ node, x, y, width, height, depth });
    return y + height / 2;
  }
  visit(root, 0, 0, 0);
  return placed.reverse();
}
