/*! ORBIQ Lab | CloudTwin | 5faf8d1b-e4c5-42d0-9610-096a2c8a0d1c */
import {
  hierarchyLabels,
  networks,
  isNetwork,
  isSubnet,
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
  /aws::ec2::(?:internetgateway|natgateway|vpngateway|transitgateway)$|compute\.googleapis\.com\/(?:vpngateway|targetvpngateway)$|virtualnetworkgateways$|vpn gateways?$|expressroutegateways$/i.test(
    r.type,
  );
export const isPrivateEndpoint = (r: Resource) =>
  r.category === "Private endpoint" ||
  /^aws::ec2::vpcendpoint$/i.test(r.type) ||
  /privateendpoints$/i.test(r.type);
export function layerData(
  rows: Resource[],
  audits: NonNullable<Snapshot["review"]>,
  provider: Snapshot["provider"] = "azure",
) {
  const gateways = rows.filter(isGateway);
  const endpoints = rows.filter(isPrivateEndpoint);
  const cross =
    provider !== "azure"
      ? endpoints
      : endpoints.filter((r) => r.endpointScope === "Cross-subscription");
  const egress = rows.filter((r) => r.egress);
  const exposed = new Map<string, number>();
  for (const e of audits)
    if (e.table === "Public exposure" && e.resourceId)
      exposed.set(e.resourceId, (exposed.get(e.resourceId) ?? 0) + e.count);
  const exposure = audits
    .filter((r) => r.table === "Public exposure")
    .reduce((n, r) => n + r.count, 0);
  return {
    gateways,
    cross,
    egress,
    exposure,
    exposed,
    unknown:
      provider !== "azure"
        ? 0
        : endpoints.filter((r) => !r.endpointScope).length,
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

// Index stable inventory once per scope. A subscription usually owns many resources.
export function inventoryIndex(
  rows: Resource[],
  identify?: (key: string) => string,
) {
  const byId = new Map<string, Resource>();
  const ids = new Map<string, string>();
  const stems = new Map<string, Map<string, string>>();
  const segments = new Map<string, string[]>();
  for (const r of rows) {
    byId.set(r.id, r);
    ids.set(r.id, identify?.("r" + r.id) ?? "r" + ids.size);
  }
  function stem(r: Resource) {
    const name = r.subscription || "";
    const path = r.management || "";
    let names = stems.get(path);
    if (!names) stems.set(path, (names = new Map()));
    if (!names.has(name)) names.set(name, appStem(r));
    return names.get(name)!;
  }
  function parts(r: Resource) {
    const path = r.management || "Unassigned";
    if (!segments.has(path)) segments.set(path, path.split(" / "));
    return segments.get(path)!;
  }
  return { byId, ids, stem, parts };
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
  index = inventoryIndex(rows, identify),
  tree?: { paths: Map<string, string[]>; branches: string[] },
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
  const { byId, ids, stem: application, parts } = index;
  const roots = new Map<string, string>();
  const hubs = new Map<string, string>();

  let serial = 0;
  const groupId = (parent: string, field: string, name: string) =>
    identify?.(JSON.stringify([parent, field, name])) ?? "g" + serial++;
  const networkView = group === "network";
  const tier =
    levels && group !== "environment" && rows.some((r) => r.environment);
  const subscriptions =
    levels && group !== "subscription" && rows.some((r) => r.subscription);
  // In network view the containment tree already represents these exact placements.
  if (networkView)
    links = links.filter((l) => {
      if (l.kind !== "attachment") return true;
      const a = byId.get(l.source),
        b = byId.get(l.target);
      if (!a || !b || !a.networkId || a.networkId !== b.networkId) return true;
      return !(
        (isNetwork(a) && isSubnet(b)) ||
        (isSubnet(a) && a.subnet === b.subnet)
      );
    });
  // Endpoint attachments belong to their own layer, never the hub inventory.
  const endpointLinks = links.filter(
    (l) => l.kind === "attachment" && isPrivateEndpoint(byId.get(l.source)!),
  );
  links = links.filter(
    (l) => l.kind !== "attachment" || !isPrivateEndpoint(byId.get(l.source)!),
  );
  // A tenant can contain hundreds of gateway-to-app attachments. Group those sources
  // in the overview, without dropping any endpoints from the selection or connections table.
  const gatewaySources = new Set(
    links
      .filter(
        (l) =>
          l.kind === "attachment" &&
          /application ?gateways?/i.test(byId.get(l.source)!.type),
      )
      .map((l) => l.source),
  );
  const groupGateways = gatewaySources.size > 12;
  const sourceKey = (id: string) =>
    groupGateways && gatewaySources.has(id)
      ? "hub:gateways"
      : "hub:" + ids.get(id);
  const parentLinks = new Map<string, Set<string>>();
  for (const { source, target } of links) {
    if (!parentLinks.has(target)) parentLinks.set(target, new Set());
    parentLinks.get(target)!.add(sourceKey(source));
  }
  const hierarchy = hierarchyLabels[provider];
  const nested = group === "management";

  const groupLabel = nested
    ? hierarchy.groups
    : group === "subscription"
      ? hierarchy.leaves
      : columns[group];
  const captions: Record<string, string> = {
    nva: "Scope totals",
    cluster: networkView ? networks[provider].plural : groupLabel,
    app: "Applications",
    sub: networkView ? "Subnets" : hierarchy.leaves,
    envg: "Environments",
    vnet: "Resources",
    entry: "Resources",
    unchanged: "Resources",
  };
  const titles = new Map<number, Set<string>>();
  function add(data: Box) {
    if (typeof data.column === "number") {
      if (!titles.has(data.column)) titles.set(data.column, new Set());
      titles
        .get(data.column)!
        .add(data.range ? "Resource ranges" : captions[data.kind]);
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
      if (active.includes("public")) {
        data.n_exp = data.members.reduce(
          (sum, r) => sum + (overlay.data.exposed.get(r.id) ?? 0),
          0,
        );
        data.exp = ["Critical", "High", "Medium", "Low"].find((level) =>
          data.members.some((r) => r.exposure === level),
        );
      }
      if (active.includes("pe"))
        data.n_pe_in = data.members.filter((r) =>
          provider !== "azure"
            ? isPrivateEndpoint(r)
            : r.endpointScope === "Cross-subscription",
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
  if (groupGateways) {
    const gateways = Array.from(gatewaySources, (id) => byId.get(id)!);
    add({
      id: "hub:gateways",
      label: "App gateways × " + gateways.length,
      kind: "hub",
      readable: true,
      family: "Application gateway",
      members: gateways,
      count: links.filter((l) => gatewaySources.has(l.source)).length,
    });
  }
  for (const [id, count] of outgoing) {
    const r = byId.get(id)!;
    const key = sourceKey(id);
    hubs.set(id, key);
    if (key === "hub:gateways") continue;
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
    start = 0,
  ) {
    if (tree && !visible) return;
    const field = networkView
      ? depth === 0
        ? "network"
        : depth === 1
          ? "subnet"
          : null
      : app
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
      for (const [stem, members] of buckets(rs, application)) {
        const count = new Set(members.map((r) => r.subscription)).size;
        if (!stem || count < 2) {
          for (const member of members) rest.push(member);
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
      // Do not mount thousands of cards when opening one busy subscription or subnet.
      // Keep every ID in the path index so locating a resource opens its exact range.
      if (rs.length > 350) {
        const size = Math.max(200, Math.ceil(rs.length / 20));
        for (let i = 0; i < rs.length; i += size) {
          const members = rs.slice(i, i + size);
          const id = groupId(parent, "range", members[0].id);
          const open = !folded.has(id);
          branches.push(id);
          if (visible) {
            add({
              id,
              kind: "sub",
              range: true,
              up: parent,
              members,
              count: members.length,
              label:
                "Resources " +
                (start + i + 1) +
                "–" +
                (start + i + members.length),
              is_open: open,
              expandable: true,
              column: parents.length + 2,
            });
            link(parent, id, members);
            for (const r of members) boxes.set(r.id, id);
          }
          walk(
            members,
            depth,
            id,
            [...parents, id],
            visible && open,
            false,
            start + i,
          );
        }
        return;
      }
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
            if (!tree) paths.set(r.id, parents);
          }
          rs = rs.filter((r) => changed.has(r.id));
        }
      }
      for (const r of rs) {
        if (!tree) paths.set(r.id, parents);
        if (!visible || outline) continue;
        const id = ids.get(r.id)!;
        boxes.set(r.id, id);
        add({
          id,
          kind:
            overlay?.active.includes("public") && overlay.data.exposed.has(r.id)
              ? "entry"
              : "vnet",
          exp: r.exposure,
          label: r.name,
          info: r.name + " · " + r.type,
          up: parent,
          members: [r],
          prefixes: networkView
            ? isNetwork(r)
              ? networks[provider].singular
              : isSubnet(r)
                ? "Subnet"
                : (r.zone ?? r.type.split(/::|\//).pop())
            : r.state,
          column: parents.length + 2,
        });
        link(parent, id, [r]);
      }
      return;
    }
    for (const [label, members] of buckets(rs, (r) => {
      if (networkView && field === "network") {
        if (!r.networkId && !r.network) return "Unmapped";
        return JSON.stringify([
          provider === "gcp" && r.networkId ? "" : r.owner,
          provider === "aws" ? r.region : "",
          r.networkId ?? r.network,
        ]);
      }
      if (networkView && field === "subnet")
        return JSON.stringify([
          r.subnet,
          r.zone && provider === "aws" ? r.zone : "",
          r.region,
        ]);
      return r[field] || "Unreported";
    })) {
      const id = groupId(parent, field, label);
      const represented = (r: Resource) =>
        networkView
          ? field === "network"
            ? isNetwork(r) && !!r.networkId
            : isSubnet(r) && !!r.subnet
          : field === "subscription" && nested && isOwner(r);
      const childRows = members.filter((r) => !represented(r));
      if (childRows.length) branches.push(id);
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
          label: networkView
            ? field === "network"
              ? (members[0].network ?? "Unmapped")
              : (members[0].subnet ??
                (members[0].network ? "Network level" : "No subnet recorded"))
            : field === "management"
              ? label.split(" / ").pop()!
              : label,
          location: networkView
            ? field === "network"
              ? [
                  members[0].subscription,
                  provider === "gcp" && members[0].network
                    ? "Global"
                    : members[0].network
                      ? members[0].region
                      : "",
                ]
                  .filter(Boolean)
                  .join(" · ")
              : members[0].zone && provider === "aws"
                ? members[0].zone
                : members[0].region
            : undefined,
          kind,
          up: parent,
          members,
          expandable: childRows.length > 0,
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
      for (const r of members)
        if (!tree && represented(r)) paths.set(r.id, parents);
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
    if (tree && !visible) return;
    for (const [label, members] of buckets(rs, (r) => parts(r)[depth])) {
      const id = groupId(parent, "management", label);
      const childPath = [...parents, id];
      const children: Resource[] = [],
        direct: Resource[] = [];
      for (const r of members) {
        if (visible) {
          if (depth === 0) roots.set(r.id, id);
          boxes.set(r.id, id);
        }
        if (parts(r).length > depth + 1) children.push(r);
        else if (!isDirectory(r)) direct.push(r);
        else if (!tree) paths.set(r.id, parents);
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
      sourceKey(l.source),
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
      [
        ...new Set(
          bundle.flatMap((l) => [byId.get(l.source)!, byId.get(l.target)!]),
        ),
      ],
      first.delta || first.kind,
      first.kind + (bundle.length > 1 ? " × " + bundle.length : ""),
    );
  }
  // Only resource-linked review rows can create a configuration edge.
  if (overlay) {
    const { active, data } = overlay;

    if (active.includes("public") && data.exposure)
      add({
        id: "layer-public",
        kind: "internet",
        label: "Internet · " + data.exposure,
        members: [],
      });
    if (active.includes("public") && data.exposed.size) {
      const members = rows.filter(
        (r) => data.exposed.has(r.id) && roots.has(r.id),
      );
      for (const [root, items] of buckets(members, (r) => roots.get(r.id)!)) {
        link("layer-public", root, items, "public", "Configuration review");
      }
    }
    // Bundle egress by category. Avoid treating an inventory-only gateway as a WAN connection.
    if (active.includes("egress")) {
      const direct = data.egress.filter(
        (r) => r.egress === "direct-internet" && roots.has(r.id),
      );
      const via = data.egress.filter(
        (r) => r.egress?.includes("nva") && roots.has(r.id),
      );
      if (direct.length) {
        if (!active.includes("public") || !data.exposure)
          add({
            id: "layer-outbound",
            kind: "internet",
            label: "Internet",
            members: direct,
          });
        for (const [root, items] of buckets(direct, (r) => roots.get(r.id)!))
          link(
            root,
            active.includes("public") && data.exposure
              ? "layer-public"
              : "layer-outbound",
            items,
            "direct",
            "Direct egress",
          );
      }
      if (via.length) {
        add({
          id: "layer-nva",
          kind: "nva",
          column: 0,
          label: "NVA egress · " + via.length,
          members: via,
        });
        for (const [root, items] of buckets(via, (r) => roots.get(r.id)!))
          link(root, "layer-nva", items, "egress", "NVA egress");
      }
    }
    if (active.includes("pe")) {
      const pairs = new Map<
        string,
        { a: string; b: string; members: Set<Resource> }
      >();
      for (const l of endpointLinks) {
        const from = byId.get(l.source)!,
          to = byId.get(l.target)!;
        if (provider === "azure" && from.endpointScope !== "Cross-subscription")
          continue;
        const a = boxes.get(l.source),
          b = boxes.get(l.target);
        if (!a || !b || a === b) continue;
        const key = JSON.stringify([a, b]);
        if (!pairs.has(key)) pairs.set(key, { a, b, members: new Set() });
        pairs.get(key)!.members.add(from).add(to);
      }
      for (const { a, b, members } of pairs.values())
        link(
          a,
          b,
          [...members],
          "pe",
          provider === "azure"
            ? "Cross-subscription endpoint"
            : "Private endpoint",
        );
    }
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
  return {
    nodes,
    edges,
    headings,
    boxes,
    paths: tree?.paths ?? paths,
    branches: tree?.branches ?? branches,
  };
}
