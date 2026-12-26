import { z } from "zod";
const field = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\x00-\x1f\x7f]+$/);
const pathField = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\x00-\x1f\x7f]+$/);
// Family, pseudonymous identity and the ordered scalar fields in network-drift.json.
const basis = z
  .array(
    z
      .string()
      .max(512)
      .regex(/^[^\x00-\x1f\x7f]*$/),
  )
  .min(2)
  .max(80)
  .optional();
const scope = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);
const numberWeight = z.number().int().min(0).max(1000);
const factor = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
export const scoringSchema = z
  .object({
    weights: z
      .record(factor, numberWeight)
      .refine((w) => Object.keys(w).length <= 64),
    multiplier: z.number().min(0).max(10),
    ratings: z
      .object({
        Critical: numberWeight,
        High: numberWeight,
        Medium: numberWeight,
      })
      .strict()
      .refine((r) => r.Critical > r.High && r.High > r.Medium),
  })
  .strict();
export type Scoring = z.infer<typeof scoringSchema>;
export const activitySchema = z
  .object({
    baseline: z.string().uuid(),
    start: z.string().datetime(),
    end: z.string().datetime(),
    partial: z.boolean(),
    events: z
      .array(
        z
          .object({
            resourceId: pathField.max(1024),
            at: z.string().datetime(),
            action: field,
            actor: field,
            client: field,
            fields: z.array(field).max(32),
          })
          .strict(),
      )
      .max(2000),
  })
  .strict();
export type Activity = z.infer<typeof activitySchema>;
export const snapshotFields = z
  .object({
    version: z.literal(1),
    id: z.string().uuid(),
    capturedAt: z.string().datetime(),
    provider: z.enum(["azure", "aws", "gcp"]),
    account: scope,
    scope,
    activity: activitySchema.optional(),
    scoring: scoringSchema.optional(),
    missing: z.array(field).max(20).optional(),
    checks: z
      .array(
        z.union([
          z
            .object({ kind: field, count: z.number().int().min(0).max(250000) })
            .strict(),
          z.object({ kind: field, error: field }).strict(),
        ]),
      )
      .min(1)
      .max(20)
      .optional(),
    collection: z
      .object({ version: field.optional(), detailed: z.boolean().optional() })
      .strict()
      .optional(),
    review: z
      .array(
        z
          .object({
            table: z.enum([
              "Coverage",
              "Findings",
              "Public exposure",
              "Access policies",
              "NSG rules",
              "NVA next hops",
              "Subscription risk",
              "Hubs",
              "Peerings",
              "Gateways",
              "Next hops",
              "Egress",
              "Listeners",
              "Log coverage",
            ]),
            name: field,
            basis,
            hubIds: pathField.optional(),
            workspaceKey: field.optional(),
            workspaceSub: field.optional(),
            count: z.number().int().positive().max(1e12),
            category: field.optional(),
            environment: field.optional(),
            rating: field.optional(),
            confidence: field.optional(),
            code: field.optional(),
            fixedBase: numberWeight.optional(),
            factors: z.array(factor).min(1).max(8).optional(),
            score: field.optional(),
            resource: field.optional(),
            mechanism: field.optional(),
            protection: field.optional(),
            recommendation: field.optional(),
            entry: field.optional(),
            ports: field.optional(),
            evidence: field.optional(),
            family: field.optional(),
            severity: field.optional(),
            region: field.optional(),
            role: field.optional(),
            egress: field.optional(),
            findings: field.optional(),
            spokes: field.optional(),
            env_src: field.optional(),
            tenant: field.optional(),
            prefixes: field.optional(),
            remote_readable: field.optional(),
            sync: field.optional(),
            gw_transit: field.optional(),
            use_remote_gw: field.optional(),
            fwd: field.optional(),
            remote_prefixes: field.optional(),
            peeringName: field.optional(),
            location: field.optional(),
            vnet_name: field.optional(),
            sku: field.optional(),
            in_spoke: field.optional(),
            n_route_tables: field.optional(),
            hub_name: field.optional(),
            tier: field.optional(),
            public: field.optional(),
            backends: field.optional(),
            workspace_sub_readable: field.optional(),
            storage: field.optional(),
            eventhub: field.optional(),
            categories: field.optional(),
            attached: field.optional(),
            rule: field.optional(),
            direction: field.optional(),
            access: field.optional(),
            priority: field.optional(),
            protocol: field.optional(),
            source: field.optional(),
            destination: field.optional(),
            flag: field.optional(),
            er: z.enum(["Yes", "No"]).optional(),
            fid: field.optional(),
            detail: field.optional(),
            first_seen: field.optional(),
            new: field.optional(),
            hubOrder: field.optional(),
            gateway: field.optional(),
            state: field.optional(),
            flags: field.optional(),
            targetTenant: field.optional(),
            targetOwner: field.optional(),
            subscription: field.optional(),
            subnets: field.optional(),
            listeners: field.optional(),
            publicListeners: field.optional(),
            hosts: field.optional(),
            workspace: field.optional(),
            settings: field.optional(),
            remoteId: pathField.max(1024).optional(),
            hubId: pathField.max(1024).optional(),
            resourceId: z.string().min(1).max(1024).optional(),
            policy: z
              .enum(["Enabled", "Disabled", "Secured by perimeter", "Other"])
              .optional(),
            owner: field.optional(),
          })
          .strict(),
      )
      .max(250000)
      .optional(),
    connections: z
      .array(
        z
          .object({
            source: z.string().min(1).max(1024),
            target: z.string().min(1).max(1024),
            kind: z.enum(["peering", "attachment", "dependency"]),
          })
          .strict(),
      )
      .max(250000)
      .optional(),
    resources: z
      .array(
        z
          .object({
            id: z
              .string()
              .min(1)
              .max(1024)
              .regex(/^[^\x00-\x1f\x7f]+$/),
            name: field,
            region: field,
            type: field,
            state: field,
            basis,
            targetId: pathField.max(1024).optional(),
            serviceType: field.optional(),
            hostnames: pathField.optional(),
            missingSubnets: field.optional(),
            network: field.optional(),
            subnet: field.optional(),
            zone: field.optional(),
            prefix: field.optional(),
            delegation: field.optional(),
            workload: field.optional(),
            nip: field.optional(),
            npe: field.optional(),
            egress_ip: field.optional(),
            nsg: field.optional(),
            rt: field.optional(),
            nat: field.optional(),
            n_peerings: field.optional(),
            use_remote_gw: field.optional(),
            n_workload_subnets: field.optional(),
            n_subnets_no_nsg: field.optional(),
            egress_detail: field.optional(),
            dns: field.optional(),
            hub_name: field.optional(),
            type_label: field.optional(),
            pna: field.optional(),
            detail: field.optional(),
            fqdn: field.optional(),
            vnet_integration: pathField.max(1024).optional(),
            attached_kind: field.optional(),
            attached_name: field.optional(),
            alloc: field.optional(),
            ddos: field.optional(),
            ip: field.optional(),
            target_type: field.optional(),
            target_visible: field.optional(),
            status: field.optional(),
            manual: field.optional(),
            cross_tenant: field.optional(),
            cross_sub: field.optional(),
            endpointGroup: field.optional(),
            target_name: field.optional(),
            target_sub_name: field.optional(),
            networkId: pathField.max(1024).optional(),
            hubId: pathField.max(1024).optional(),
            prefixes: field.optional(),
            targetTenant: field.optional(),
            targetOwner: field.optional(),
            flags: field.optional(),
            owner: field.optional(),
            severity: field.optional(),
            family: field.optional(),
            egress: field.optional(),
            endpointScope: z
              .enum(["Same subscription", "Cross-subscription"])
              .optional(),
            sku: field.optional(),
            access: field.optional(),
            exposure: field.optional(),
            exposureScore: field.optional(),
            blobAccess: field.optional(),
            defaultAction: field.optional(),
            ipRules: field.optional(),

            settings: field.optional(),
            privateEndpoints: field.optional(),
            subnets: field.optional(),
            networks: field.optional(),
            category: field.optional(),
            subscription: field.optional(),
            management: pathField.optional(),
            environment: field.optional(),
            role: field.optional(),
            group: field.optional(),
          })
          .strict(),
      )
      .max(250000),
  })
  .strict();
export const snapshotSchema = snapshotFields
  .refine((s) => {
    if (
      s.activity &&
      (s.activity.baseline === s.id ||
        s.activity.events.some(
          (e) =>
            Date.parse(e.at) < Date.parse(s.activity!.start) ||
            Date.parse(e.at) > Date.parse(s.activity!.end),
        ))
    )
      return false;
    if (
      s.review?.some((r) =>
        r.factors?.some((k) => typeof s.scoring?.weights[k] !== "number"),
      )
    )
      return false;
    const ids = new Set(s.resources.map((r) => r.id));
    const seen = new Set<string>();
    if (s.review?.some((r) => r.resourceId && !ids.has(r.resourceId)))
      return false;
    return (s.connections ?? []).every((c) => {
      const key = JSON.stringify([c.source, c.target, c.kind]);
      if (
        seen.has(key) ||
        c.source === c.target ||
        !ids.has(c.source) ||
        !ids.has(c.target)
      )
        return false;
      seen.add(key);
      return true;
    });
  })
  .refine(
    (s) => new Set(s.resources.map((r) => r.id)).size === s.resources.length,
  )
  .refine(
    (s) =>
      !s.checks ||
      (new Set(s.checks.map((c) => c.kind)).size === s.checks.length &&
        s.checks.reduce((n, c) => n + ("count" in c ? c.count : 0), 0) ===
          s.resources.length &&
        s.checks.every((c) => "error" in c === !!s.missing?.includes(c.kind))),
  );
// Only history responses may carry a directory preview. Uploads remain strict.
export type Snapshot = z.infer<typeof snapshotSchema> & {
  summary?: { resources: number; connections: number; review: number };
};
export type Browse = <T>(
  request: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<T>;
export const inventoryGaps = (s?: Snapshot) =>
  (s?.missing ?? []).filter(
    (k) => s?.provider !== "azure" || k !== "Inactive subscriptions",
  );
export const partialReview = (s?: Snapshot) =>
  !!s?.review?.some(
    (r) =>
      r.table === "Coverage" &&
      (r.name === "Azure configuration review" || r.name.startsWith("Network · ")) &&
      r.category === "Partial",
  );
export const incompleteMap = (s?: Snapshot) =>
  s?.provider === "azure" &&
  !!s.review?.some(
    (r) =>
      r.table === "Coverage" &&
      (r.name.startsWith("Unfinished queries · ") ||
        r.name.startsWith("Missing configuration records · subnet")),
  );

export const source = (s: Snapshot) =>
  JSON.stringify([s.provider, s.account, s.scope]);
export const labels = {
  azure: "Microsoft Azure",
  aws: "AWS",
  gcp: "Google Cloud",
};

export const reviewFields = {
  resource: "Resource",
  category: "Category",
  environment: "Environment",
  rating: "Rating",
  confidence: "Confidence",
  code: "Code",
  score: "Score",
  policy: "Public network access",
  mechanism: "Mechanism",
  protection: "Protection",
  recommendation: "Recommendation",
  entry: "Entry IP",
  ports: "Ports",
  evidence: "Evidence",
  first_seen: "First seen",
  new: "New since last",
  flags: "Flags",
  state: "State",
  targetTenant: "Target tenant",
  workspace: "Workspace",
  hosts: "Listeners",
  resourceId: "Resource ID",
};
export type ReviewRow = NonNullable<Snapshot["review"]>[number];
export const reviewKeys = Object.keys(
  reviewFields,
) as (keyof typeof reviewFields)[];
export type Resource = Snapshot["resources"][number];
export const columns = {
  name: "Name",
  type: "Type",
  region: "Region",
  zone: "Zone",
  network: "Network",
  subnet: "Subnet",
  state: "State",
  category: "Category",
  subscription: "Subscription",
  management: "Management group",
  environment: "Environment",
  role: "Role",
  group: "Resource group",
  severity: "Max severity",
  family: "Hub family",
  egress: "Egress",
  endpointScope: "Endpoint scope",
  sku: "SKU",
  access: "Network access",
  exposure: "Exposure rating",
  exposureScore: "Exposure score",
  blobAccess: "Anonymous blob policy",
  defaultAction: "Default action",
  ipRules: "IP rules",

  settings: "Settings",
  privateEndpoints: "Private endpoints",
  subnets: "Subnets",
  networks: "VNets",
  id: "ID",
};
export type Column = keyof typeof columns;
export const keys = Object.keys(columns) as Column[];
export const facets = keys.filter((k) => k !== "id" && k !== "name");
export type Change = {
  id: string;
  name: string;
  field: string;
  previous: string;
  current: string;
};
export function collectionGaps(now: Snapshot, before?: Snapshot) {
  const a = now.collection,
    b = before?.collection;
  const detailed =
    a?.detailed !== undefined &&
    b?.detailed !== undefined &&
    a.detailed !== b.detailed;
  const version = !!a?.version && !!b?.version && a.version !== b.version;
  const excluded = new Set<string>();
  if (version && before) {
    const services = (s: Snapshot) =>
      new Set(
        s.resources
          .filter((r) => r.category === "Managed service")
          .map((r) => r.type),
      );
    const older = services(before),
      newer = services(now);
    for (const type of older) if (!newer.has(type)) excluded.add(type);
    for (const type of newer) if (!older.has(type)) excluded.add(type);
  }
  return { detailed, version, excluded };
}
export const hierarchyLabels = {
  azure: {
    groups: "Management groups",
    leaves: "Subscriptions",
    group: "Management group",
    leaf: "Subscription",
  },
  aws: {
    groups: "Organizational units",
    leaves: "Accounts",
    group: "Organizational unit",
    leaf: "Account",
  },
  gcp: {
    groups: "Folders",
    leaves: "Projects",
    group: "Folder",
    leaf: "Project",
  },
};
export const networks = {
  azure: {
    singular: "VNet",
    plural: "VNets",
    scope: "Regional virtual networks with subnets spanning the region.",
  },
  aws: {
    singular: "VPC",
    plural: "VPCs",
    scope: "Regional VPCs with subnets in one Availability Zone each.",
  },
  gcp: {
    singular: "VPC network",
    plural: "VPC networks",
    scope: "Global VPC networks with regional subnets.",
  },
};
export function isNetwork(r: Resource) {
  return (
    /^(virtual network|vnet|vpc|vpc network|microsoft.network\/virtualnetworks|aws::ec2::vpc|compute.googleapis.com\/network)$/i.test(
      r.type,
    ) || r.category === "Virtual network"
  );
}
export function isSubnet(r: Resource) {
  return (
    /^(subnet|subnetwork|microsoft.network\/virtualnetworks\/subnets|aws::ec2::subnet|compute.googleapis.com\/subnetwork)$/i.test(
      r.type,
    ) || r.category === "Subnet"
  );
}
export function providerColumns(provider: Snapshot["provider"]) {
  const names = hierarchyLabels[provider];
  return {
    ...columns,
    management: names.group,
    subscription: names.leaf,
    network: networks[provider].singular,
    networks: networks[provider].plural,
    zone: provider === "aws" ? "Availability Zone" : "Zone",
  };
}
export const isOwner = (r: Resource) =>
  ["Subscription", "Project", "Account"].includes(r.category ?? "");
export const isDirectory = (r: Resource) =>
  ["Management group", "Folder", "Organizational unit"].includes(
    r.category ?? "",
  );
export const branchId = (r: Resource) =>
  r.owner ??
  (isOwner(r) || isDirectory(r)
    ? r.id
    : JSON.stringify([r.management, r.subscription]));
const branchSets = new WeakMap<string[], Set<string>>();
export function scopedReview(snapshot: Snapshot, rows: Resource[]) {
  if (rows.length === snapshot.resources.length) return snapshot.review;
  const owners = new Set(rows.map((r) => r.owner ?? r.id));
  const ids = new Set(rows.map((r) => r.id));
  return snapshot.review?.filter((r) =>
    r.resourceId ? ids.has(r.resourceId) : r.owner && owners.has(r.owner),
  );
}
export function changes(now: Snapshot, before?: Snapshot): Change[] {
  if (!before || source(now) !== source(before)) return [];
  const { detailed, excluded } = collectionGaps(now, before);
  const incomplete = incompleteMap(now) || incompleteMap(before);
  const comparable = (r: Resource) =>
    !(
      (detailed && r.category === "Diagnostics") ||
      (r.category === "Managed service" && excluded.has(r.type))
    );
  const old = new Map(
    before.resources.filter(comparable).map((r) => [r.id, r]),
  );
  const parents = (s: Snapshot) =>
    new Map(s.resources.filter(isOwner).map((r) => [r.id, r]));
  const earlier = parents(before),
    later = parents(now);
  const inherited = new Set([
    "subscription",
    "management",
    "environment",
    "severity",
    "family",
    "role",
  ]);
  const rows: Change[] = [];
  for (const r of now.resources) {
    if (!comparable(r)) continue;
    const prev = old.get(r.id);
    const common = { id: r.id, name: r.name };
    if (!prev) {
      if (!incomplete && !before.missing?.includes(r.category ?? r.type))
        rows.push({
          ...common,
          field: "Newly visible",
          previous: "—",
          current: r.type,
        });
    } else
      for (const k of keys) {
        if (prev[k] === r[k]) continue;
        if (
          r.owner &&
          r.owner === prev.owner &&
          inherited.has(k) &&
          earlier.has(r.owner) &&
          later.has(r.owner) &&
          earlier.get(r.owner)?.[k] === prev[k] &&
          later.get(r.owner)?.[k] === r[k]
        )
          continue;
        rows.push({
          ...common,
          field: providerColumns(now.provider)[k],
          previous: prev[k] ?? "—",
          current: r[k] ?? "—",
        });
      }
    old.delete(r.id);
  }
  for (const r of old.values())
    if (!incomplete && !now.missing?.includes(r.category ?? r.type))
      rows.push({
        id: r.id,
        name: r.name,
        field: "No longer visible",
        previous: r.type,
        current: "—",
      });
  // An omitted link list means unknown. Only compare two declared sets.
  if (!incomplete && now.connections && before.connections) {
    const encode = (c: NonNullable<Snapshot["connections"]>[number]) =>
      JSON.stringify([c.source, c.target, c.kind]);
    for (const [a, b, added] of [
      [now, before, true],
      [before, now, false],
    ] as const) {
      const other = new Set(b.connections!.map(encode));
      const names = new Map(a.resources.map((r) => [r.id, r.name]));
      for (const link of a.connections!) {
        if (other.has(encode(link))) continue;
        const target = names.get(link.target) ?? link.target;
        rows.push({
          id: link.source,
          name: names.get(link.source) ?? link.source,
          field: "Declared " + link.kind,
          previous: added ? "—" : target,
          current: added ? target : "—",
        });
      }
    }
  }
  return rows;
}
export const viewSchema = z
  .object({
    name: field.max(60),
    search: z.string().max(150),
    branches: z.array(pathField).max(250000).optional(),
    minimum: z.enum(["Critical", "High", "Medium", "Low"]).optional(),
    group: z.enum([
      "network",
      "subnet",
      "zone",
      "severity",
      "family",
      "egress",
      "endpointScope",
      "sku",
      "access",
      "exposure",
      "exposureScore",
      "blobAccess",
      "defaultAction",
      "ipRules",

      "settings",
      "privateEndpoints",
      "subnets",
      "networks",
      "type",
      "region",
      "state",
      "category",
      "subscription",
      "management",
      "environment",
      "role",
      "group",
    ]),
    filters: z
      .record(z.string(), z.array(pathField).max(100))
      .refine((o) => Object.keys(o).every((k) => facets.some((f) => f === k))),
  })
  .strict();
export type View = z.infer<typeof viewSchema>;
export const emptyView: View = {
  name: "",
  search: "",
  group: "type",
  filters: {},
};
export const levelsOfSeverity = ["Critical", "High", "Medium", "Low"] as const;
export function explain(d: Change) {
  if (d.field === "Newly visible")
    return "New record or newly available to the collecting account.";
  if (d.field === "No longer visible")
    return "Record missing. Check scope, permissions and collection coverage.";
  if (d.field.startsWith("Declared "))
    return d.current === "—"
      ? "Relationship absent from the newer data."
      : "Relationship recorded in the newer data.";
  if (
    [
      "Management group",
      "Environment",
      "Role",
      "Hub family",
      "Max severity",
      "Egress",
    ].includes(d.field)
  )
    return "Classification changed. Check the source and review method.";
  return "The recorded " + d.field.toLowerCase() + " changed between captures.";
}
// Limit repetition and disallow backreferences in expressions run across the inventory.
export function namePattern(search: string): RegExp | false | undefined {
  const s = search.trim();
  if (s.length < 2 || !s.startsWith("/") || !s.endsWith("/")) return;
  const body = s.slice(1, -1);
  if (
    !body ||
    /[(){}]|\\[1-9]/.test(body) ||
    (body.match(/[+*?]/g)?.length ?? 0) > 1
  )
    return false;
  try {
    return new RegExp(body, "i");
  } catch {
    return false;
  }
}
export function matches(
  r: Resource,
  view: View,
  pattern: RegExp | false | undefined = namePattern(view.search),
) {
  if (pattern === false) return false;
  if (view.branches?.length) {
    let allowed = branchSets.get(view.branches);
    if (!allowed) {
      allowed = new Set(view.branches);
      branchSets.set(view.branches, allowed);
    }
    if (!allowed.has(branchId(r))) return false;
  }
  if (
    pattern &&
    ![
      r.name,
      r.owner,
      r.subscription,
      r.region,
      r.type,
      r.network,
      r.subnet,
      r.zone,
      r.id,
    ].some((name) => name && pattern.test(name))
  )
    return false;
  if (view.minimum) {
    const rating = levelsOfSeverity.indexOf(
      r.severity as (typeof levelsOfSeverity)[number],
    );
    if (rating < 0 || rating > levelsOfSeverity.indexOf(view.minimum))
      return false;
  }
  const term = view.search.trim().toLowerCase();
  return (
    (!!pattern ||
      !term ||
      r.owner?.toLowerCase().includes(term) ||
      keys.some((k) => r[k]?.toLowerCase().includes(term))) &&
    facets.every((k) => {
      const values = view.filters[k];
      return !values?.length || values.includes(r[k] ?? "Unreported");
    })
  );
}
export type Library = {
  labels: Record<string, string>;
  views: Record<string, View[]>;
};
export type Edit =
  | { action: "label"; id: string; label: string }
  | { action: "views"; id: string; views: View[] }
  | { action: "prune"; ids: string[] };
export function metrics(rows: Resource[]) {
  return [
    ["Records", rows.length],
    ["Resource types", new Set(rows.map((r) => r.type)).size],
    [
      "Reported regions",
      new Set(rows.map((r) => r.region).filter((r) => r !== "Unreported")).size,
    ],
    ["Unreported state", rows.filter((r) => r.state === "Unreported").length],
  ] as const;
}

type Links = NonNullable<Snapshot["connections"]>;
export const isApplication = (r: Resource) =>
  /^(app service|web app|microsoft\.web\/sites|cloud run( service)?|lambda function|AWS::Lambda::Function|ecs service|AWS::ECS::Service)$/i.test(
    r.type,
  );
export function candidates(rows: Resource[], text: string, apps: boolean) {
  const term = text.trim().toLowerCase();
  const exact: Resource[] = [],
    partial: Resource[] = [];
  for (const r of rows) {
    if (apps && !isApplication(r)) continue;
    const name = r.name.toLowerCase(),
      id = r.id.toLowerCase();
    if (id === term) return [r];
    if (name === term) exact.push(r);
    else if (name.includes(term) || id.includes(term)) partial.push(r);
  }
  return exact.length
    ? exact
    : partial.sort(
        (a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name),
      );
}

// Only declared consumer -> provider relationships carry change impact.
// Inventory co-location, attachment and peering never imply dependence.
export function investigation(
  focus: Resource,
  apps: boolean,
  index: Map<string, Resource>,
  links: Links,
  provider: Snapshot["provider"] = "azure",
) {
  const consumers: Resource[] = [],
    providers: Resource[] = [],
    attached: Resource[] = [];
  const peered: Resource[] = [];
  const seenAttachments = new Set<string>();
  const items = new Map([[focus.id, focus]]);
  for (const c of links) {
    if (c.source !== focus.id && c.target !== focus.id) continue;
    const consumer = c.target === focus.id;
    const other = index.get(consumer ? c.source : c.target);
    if (!other) continue;
    if (c.kind === "peering") {
      if (apps || items.has(other.id)) continue;
      peered.push(other);
    } else if (c.kind === "attachment") {
      if (seenAttachments.has(other.id)) continue;
      seenAttachments.add(other.id);
      attached.push(other);
    } else if (!apps) (consumer ? consumers : providers).push(other);
    else continue;
    items.set(other.id, other);
  }
  // Legacy import hashes the same provider ID with separate table prefixes.
  if (focus.id.startsWith("paas-")) {
    const diag = index.get("diag-" + focus.id.slice(5));
    if (diag?.category === "Diagnostics" && !items.has(diag.id)) {
      attached.push(diag);
      items.set(diag.id, diag);
    }
  }
  const owner = focus.owner ?? (isOwner(focus) ? focus.id : undefined);
  const scope = Array.from(index.values()).filter((r) =>
    owner
      ? r.owner === owner
      : focus.subscription
        ? r.subscription === focus.subscription
        : !r.subscription && !r.owner,
  );
  const summary = (records: Resource[]) =>
    records.length
      ? records
          .slice(0, 4)
          .map((r) => r.name)
          .join(", ") + (records.length > 4 ? " +" + (records.length - 4) : "")
      : "None declared";
  const sections: [string, string][] = [];
  if (focus.network || focus.subnet || focus.zone) {
    sections.push([
      "Location",
      [
        focus.subscription,
        focus.network && networks[provider].singular + " " + focus.network,
        focus.subnet && "Subnet " + focus.subnet,
        focus.region,
        focus.zone,
      ]
        .filter(Boolean)
        .join(" → "),
    ]);
  }
  if (focus.access) sections.push(["Network access", focus.access]);
  if (focus.blobAccess)
    sections.push(["Anonymous blob policy", focus.blobAccess]);
  if (focus.exposure)
    sections.push([
      "Exposure review",
      focus.exposure + " · " + (focus.exposureScore ?? "Unscored"),
    ]);
  if (apps) {
    // Declared roles and same-scope inventory are deliberately distinct.
    for (const [label, pattern] of [
      ["Edge", /front ?door|cdn|cloudfront/i],
      ["Gateway / load balancer", /application ?gateway|load ?balancer/i],
      ["API management", /api ?management|api ?gateway/i],
    ] as const) {
      const count = attached.filter((r) => pattern.test(r.type)).length;
      const inventory = scope.filter((r) => pattern.test(r.type)).length;
      sections.push([
        label,
        count
          ? count + " attached"
          : inventory
            ? inventory + " in scope · link unknown"
            : "Unreported",
      ]);
    }
    sections.push([focus.type, focus.state]);
    const logs = attached.filter((r) => r.category === "Diagnostics");
    sections.push([
      "Diagnostics",
      logs.length
        ? logs
            .map(
              (r) =>
                r.state + (r.settings ? " · " + r.settings + " settings" : ""),
            )
            .join(", ")
        : focus.settings
          ? focus.settings + " settings"
          : "Unreported",
    ]);
  } else {
    sections.push(
      ["Direct dependents (" + consumers.length + ")", summary(consumers)],
      ["Depends on (" + providers.length + ")", summary(providers)],
      ["Attachments (" + attached.length + ")", summary(attached)],
      ["Peered networks (" + peered.length + ")", summary(peered)],
    );
    if (focus.privateEndpoints)
      sections.push(["Recorded private endpoints", focus.privateEndpoints]);
    if (owner || focus.subscription) {
      const services = scope.filter(
        (r) => r.category === "Managed service" || isApplication(r),
      );
      const networkCount = scope.filter(isNetwork).length;
      sections.push([
        hierarchyLabels[provider].leaf + " context",
        scope.length +
          " records · " +
          services.length +
          " services · " +
          networkCount +
          " " +
          networks[provider].plural,
      ]);
    }
    // Ownership is certain for an imported subscription even when application dependencies are unavailable.
    if (isOwner(focus)) {
      for (const r of scope) items.set(r.id, r);
      sections.push(["Owned inventory", scope.length + " records included"]);
    }
  }
  return { items: Array.from(items.values()), sections };
}
