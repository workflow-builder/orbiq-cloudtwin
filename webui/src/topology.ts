import {
  hierarchyLabels,
  isDirectory,
  isOwner,
  columns,
  type Resource,
  type Snapshot,
  type View,
} from "./model";

export const layerNames = {
  public: "Internet exposure",
  egress: "Egress (NVA / direct internet)",
  pe: "Private endpoints across subscriptions",
  onprem: "On-prem / gateways",
};
export type Layer = keyof typeof layerNames;
export const initialLayers: Layer[] = ["public"];
export const isGateway = (r: Resource) =>
  r.category === "Gateway" ||
  /virtualnetworkgateways$|vpn gateways?$|expressroutegateways$/i.test(r.type);
export const isPrivateEndpoint = (r: Resource) =>
  r.category === "Private endpoint" || /privateendpoints$/i.test(r.type);
export function layerData(
  rows: Resource[],
  audits: NonNullable<Snapshot["review"]>,
) {
  const gateways = rows.filter(isGateway);
  const endpoints = rows.filter(isPrivateEndpoint);
  const cross = endpoints.filter(
    (r) => r.endpointScope === "Cross-subscription",
  );
  const egress = rows.filter((r) => r.egress);
  const exposure = audits
    .filter((r) => r.table === "Public exposure")
    .reduce((n, r) => n + r.count, 0);
  return {
    gateways,
    cross,
    egress,
    exposure,
    unknown: endpoints.filter((r) => !r.endpointScope).length,
    counts: {
      public: exposure,
      egress: egress.length,
      pe: cross.length,
      onprem: gateways.length,
    },
  };
}
export type Overlay = { active: Layer[]; data: ReturnType<typeof layerData> };
type Link = NonNullable<Snapshot["connections"]>[number] & { delta?: string };
type Box = {
  id: string;
  label: string;
  kind: string;
  members: Resource[];
  up?: string;
  [field: string]: unknown;
};
export type Item = { id: string; label: string; members: Resource[] };

// Match the application grouping rules used in completed inventory reviews.
const suffix =
  /(?:preprod|nonprod|staging|sandbox|stage|prod|pprd|test|dev|int|qa|uat|tst|ppr|prd|dit|sbx|poc|stg|ci|dmz|np|lab)\d*$/;
function appStem(r: Resource) {
  const name = r.subscription?.toLowerCase();
  if (!name) return "";
  const parts = name.split("-");
  const numbered = parts.length >= 4 && /^\d+$/.test(parts[parts.length - 1]);
  const prefix = numbered ? parts[0] + "-" : "";
  let core = numbered
    ? parts.slice(1, -2).join("-")
    : parts
        .filter(
          (p) =>
            !/^\d+$/.test(p) &&
            !["cbk", "nprd", "hub"].includes(p) &&
            p.match(suffix)?.[0] !== p,
        )
        .join("-") || name;
  const mg = (r.management?.split(" / ").pop() ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  for (let i = 0; i < 5; i++) {
    const last = core;
    if (mg.length >= 3 && core.endsWith(mg) && core.length - mg.length >= 3)
      core = core.slice(0, -mg.length);
    if (core.search(suffix) >= 3) core = core.replace(suffix, "");
    if (last === core) break;
  }
  return prefix + core;
}

function buckets(rows: Resource[], get: (r: Resource) => string) {
  const groups = new Map<string, Resource[]>();
  for (const r of rows) {
    const key = get(r);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  return groups;
}

// Use short, renderer-safe IDs. Provider IDs stay in the underlying records.
export function topology(
  rows: Resource[],
  group: View["group"],
  links: Link[],
  changed: Set<string>,
  folded: Set<string>,
  levels: boolean,
  compact = false,
  outline = false,
  overlay?: Overlay,
  provider: Snapshot["provider"] = "azure",
  identify?: (value: string) => string,
) {
  const nodes: { data: Box; classes: string }[] = [],
    edges: {
      data: Item & {
        source: string;
        target: string;
        kind: string;
        count: number;
      };
    }[] = [];
  const paths = new Map<string, string[]>(),
    boxes = new Map<string, string>(),
    branches: string[] = [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const roots = new Map<string, string>();
  const hubs = new Map<string, string>();
  const ids = new Map(
    rows.map((r, i) => [r.id, identify?.("r" + r.id) ?? "r" + i]),
  );
  let serial = 0;
  const groupId = (parent: string, field: string, name: string) =>
    identify?.(JSON.stringify([parent, field, name])) ?? "g" + serial++;
  const tier =
    levels && group !== "environment" && rows.some((r) => r.environment);
  const subscriptions =
    levels && group !== "subscription" && rows.some((r) => r.subscription);
  const parentLinks = new Map<string, Set<string>>();
  for (const { source, target } of links) {
    if (!parentLinks.has(target)) parentLinks.set(target, new Set());
    parentLinks.get(target)!.add("hub:" + ids.get(source));
  }
  const hierarchy = hierarchyLabels[provider];
  const nested = group === "management";
  const segments = new Map<string, string[]>();

  if (nested)
    for (const r of rows) {
      const path = (r.management || "Unassigned").split(" / ");
      segments.set(r.id, path);
    }
  const groupLabel = nested
    ? hierarchy.groups
    : group === "subscription"
      ? hierarchy.leaves
      : columns[group];
  const captions: Record<string, string> = {
    cluster: groupLabel,
    app: "Applications",
    sub: hierarchy.leaves,
    envg: "Environments",
    vnet: "Resources",
    unchanged: "Resources",
  };
  const titles = new Map<number, Set<string>>();
  function add(data: Box) {
    if (typeof data.column === "number") {
      if (!titles.has(data.column)) titles.set(data.column, new Set());
      titles.get(data.column)!.add(captions[data.kind]);
    }
    const delta = data.members.reduce(
      (n, r) => n + Number(changed.has(r.id)),
      0,
    );
    const linked = new Set<string>();
    for (const r of data.members)
      parentLinks.get(r.id)?.forEach((h) => linked.add(h));
    const sev = ["Critical", "High", "Medium", "Low"].find((v) =>
      data.members.some((m) => m.severity === v),
    );
    if (overlay && ["cluster", "envg", "app", "sub"].includes(data.kind)) {
      const { active } = overlay;
      if (active.includes("pe"))
        data.n_pe_in = data.members.filter(
          (r) => r.endpointScope === "Cross-subscription",
        ).length;
      if (active.includes("onprem"))
        data.gatewayCount = data.members.filter(isGateway).length;
      if (active.includes("egress")) {
        const totals = new Map<string, number>();
        for (const { egress } of data.members)
          if (egress) totals.set(egress, (totals.get(egress) ?? 0) + 1);
        if (totals.size)
          data.egressTotals = [...totals]
            .map(([key, n]) => key + " × " + n)
            .join(", ");
      }
    }
    nodes.push({
      data: { ...data, sev, hubs: [...linked], delta },
      classes: delta ? "changed" : "",
    });
  }
  function link(
    source: string,
    target: string,
    members: Resource[],
    kind = "contains",
    label = "",
  ) {
    edges.push({
      data: {
        source,
        target,
        members,
        kind,
        label,
        id: "e" + edges.length,
        count: members.length,
      },
    });
  }
  const outgoing = new Map<string, number>();
  for (const l of links)
    outgoing.set(l.source, (outgoing.get(l.source) ?? 0) + 1);
  for (const [id, count] of outgoing) {
    const r = byId.get(id)!;
    const key = "hub:" + ids.get(id);
    hubs.set(id, key);
    add({
      id: key,
      label: r.name,
      kind: "hub",
      members: [r],
      family: r.family ?? r.type,
      region: r.region,
      readable: r.state !== "Referenced only",
      count,
      hub: ids.get(id),
    });
    boxes.set(id, key);
  }
  const types = (rs: Resource[]) => new Set(rs.map((r) => r.type)).size;
  function walk(
    rs: Resource[],
    depth: number,
    parent: string,
    parents: string[],
    visible: boolean,
    app = false,
  ) {
    const field = app
      ? "subscription"
      : depth === 0
        ? group
        : depth === 1 && tier
          ? "environment"
          : depth === 1 + Number(tier) && subscriptions
            ? "subscription"
            : null;
    if (field === "subscription" && depth > 0 && !app && provider === "azure") {
      // Only create an application group for distinct subscriptions with a shared numbered stem.
      const rest: Resource[] = [];
      for (const [stem, members] of buckets(rs, appStem)) {
        const count = new Set(members.map((r) => r.subscription)).size;
        if (!stem || count < 2) {
          rest.push(...members);
          continue;
        }
        const id = groupId(parent, "app", stem);
        branches.push(id);
        const open = !folded.has(id);
        if (visible) {
          add({
            id,
            kind: "app",
            label: stem,
            unit: "subscriptions",
            count,
            up: parent,
            members,
            env: members[0].environment,
            is_open: open,
            column: parents.length + 2,
          });
          link(parent, id, members);
        }
        walk(members, depth + 1, id, [...parents, id], visible && open, true);
      }
      rs = rest;
    }
    if (!field) {
      if (compact && visible) {
        const unchanged = rs.filter((r) => !changed.has(r.id));
        if (unchanged.length > 1) {
          const id = "unchanged-" + parent;
          add({
            id,
            kind: "unchanged",
            label: unchanged.length + " unchanged",
            members: unchanged,
            up: parent,
            column: parents.length + 2,
          });
          link(parent, id, unchanged);
          for (const r of unchanged) {
            boxes.set(r.id, id);
            paths.set(r.id, parents);
          }
          rs = rs.filter((r) => changed.has(r.id));
        }
      }
      for (const r of rs) {
        paths.set(r.id, parents);
        if (!visible || outline) continue;
        const id = ids.get(r.id)!;
        boxes.set(r.id, id);
        add({
          id,
          kind: "vnet",
          label: r.name,
          info: r.name + " · " + r.type,
          up: parent,
          members: [r],
          prefixes: r.state,
          column: parents.length + 2,
        });
        link(parent, id, [r]);
      }
      return;
    }
    for (const [label, members] of buckets(
      rs,
      (r) => r[field] || "Unreported",
    )) {
      const id = groupId(parent, field, label);
      branches.push(id);
      const open = !folded.has(id);
      if (visible) {
        const kind =
          depth === 0 ? "cluster" : field === "environment" ? "envg" : "sub";
        const env = members[0].environment ?? "unknown";
        const envs: Record<string, number> = Object.create(null);
        for (const r of members) {
          if (depth === 0) roots.set(r.id, id);
          boxes.set(r.id, id);
          if (r.environment)
            envs[r.environment] = (envs[r.environment] ?? 0) + 1;
        }
        add({
          id,
          label: field === "management" ? label.split(" / ").pop()! : label,
          kind,
          up: parent,
          members,
          expandable:
            field !== "subscription" || !nested || !members.every(isOwner),
          envs,
          env,
          unit: "items",
          count: members.length,
          n_apps: types(members),
          is_open: open,
          column: parents.length + 2,
        });
        if (parent) link(parent, id, members);
      }
      const childRows =
        field === "subscription" && nested
          ? members.filter((r) => !isOwner(r))
          : members;
      if (childRows !== members)
        for (const r of members) if (isOwner(r)) paths.set(r.id, parents);
      walk(childRows, depth + 1, id, [...parents, id], visible && open);
    }
  }
  function groups(
    rs: Resource[],
    depth: number,
    parent: string,
    parents: string[],
    visible: boolean,
  ) {
    for (const [label, members] of buckets(
      rs,
      (r) => segments.get(r.id)![depth],
    )) {
      const id = groupId(parent, "management", label);
      const childPath = [...parents, id];
      const children: Resource[] = [],
        direct: Resource[] = [];
      for (const r of members) {
        if (visible) {
          if (depth === 0) roots.set(r.id, id);
          boxes.set(r.id, id);
        }
        if (segments.get(r.id)!.length > depth + 1) children.push(r);
        else if (!isDirectory(r)) direct.push(r);
        else paths.set(r.id, parents);
      }
      const open = !folded.has(id);
      branches.push(id);
      if (visible) {
        add({
          id,
          kind: "cluster",
          label,
          up: parent,
          members,
          is_open: open,
          expandable: !!(children.length || direct.length),
          column: depth + 2,
          count: members.length,
          unit: "records",
          n_apps: types(members),
        });
        if (parent) link(parent, id, members);
      }
      if (children.length)
        groups(children, depth + 1, id, childPath, visible && open);
      if (direct.length) walk(direct, 1, id, childPath, visible && open);
    }
  }
  if (nested) groups(rows, 0, "", [], true);
  else walk(rows, 0, "", [], true);
  // Bundle connections at the group boundary. The Selection table retains the exact endpoints.
  const bundles = new Map<string, Link[]>();
  for (const l of links) {
    const key = JSON.stringify([
      l.source,
      roots.get(l.target),
      l.kind,
      l.delta,
    ]);
    if (!bundles.has(key)) bundles.set(key, []);
    bundles.get(key)!.push(l);
  }
  for (const bundle of bundles.values()) {
    const first = bundle[0],
      dest = roots.get(first.target)!;
    link(
      hubs.get(first.source)!,
      dest,
      [byId.get(first.source)!, ...bundle.map((l) => byId.get(l.target)!)],
      first.delta || first.kind,
      first.kind + (bundle.length > 1 ? " × " + bundle.length : ""),
    );
  }
  // These are scope totals. Drawing a path here would imply connectivity the snapshot does not establish.
  if (overlay) {
    const { active, data } = overlay;

    if (active.includes("public") && data.exposure)
      add({
        id: "layer-public",
        kind: "internet",
        label: "Internet · " + data.exposure,
        members: [],
      });
    if (active.includes("onprem") && data.gateways.length)
      add({
        id: "layer-gateways",
        kind: "onprem",
        label: "Gateways · " + data.gateways.length,
        members: data.gateways,
      });
  }
  const headings = [
    "Scope totals",
    rows.some((r) => r.role?.toLowerCase() === "hub")
      ? "Hubs"
      : "Connection sources",
  ];
  for (const [column, labels] of titles)
    headings[column] = [...labels].join(" · ");
  return { nodes, edges, headings, paths, boxes, branches };
}
