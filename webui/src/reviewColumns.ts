import { columns, hierarchyLabels, networks, type Snapshot } from "./model";
export type Row = Record<string, string | number | string[] | boolean>;
export const kpiLabels = [
  "Critical findings",
  "High findings",
  "Exposure items rated Critical/High",
  "PaaS open to all networks (EXP-004)",
  "NSGs with management ports open to Internet (EXP-001)",
  "VMs with a public IP (EXP-003)",
  "VNets with workload subnets egressing directly (NET-006)",
  "Hub-bypass peerings (NET-001)",
  "Cross-tenant links (NET-003 + high EXP-008)",
  "Gateways in spokes (NET-005)",
  "Orphaned public IPs (EXP-007)",
  "VNets with workload subnets lacking an NSG (NET-008)",
  "Public App Gateways not in WAF Prevention (EXP-006)",
];
export const catalog: Record<
  string,
  { title: string; cols: Record<string, string> }
> = {
  Risk: {
    title: "Subscriptions",
    cols: {
      name: "Subscription",
      sub: "Subscription ID",
      mg_path: "Management group path",
      env: "Env",
      env_src: "Env source",
      region: "Main region",
      role: "Role",
      hubs: "Hub(s)",
      hub_family: "Hub family",
      egress: "Egress",
      n_vnets: "#VNets",
      n_resources: "#Resources",
      prefixes: "Address space",
      n_public: "#Public endpoints",
      n_paas_public: "#PaaS public",
      score: "Exposure score",
      exposure_rating: "Exposure rating",
      max_sev: "Max finding",
      n_critical: "#Critical",
      n_high: "#High",
      n_findings: "#Findings",
      state: "State",
    },
  },
  Networks: {
    title: "VNets",
    cols: {
      name: "VNet",
      subscription: "Subscription",
      region: "Region",
      prefixes: "Address space",
      role: "Role",
      hub_name: "Hub",
      n_peerings: "#Peerings",
      use_remote_gw: "Uses remote GW",
      subnets: "#Subnets",
      n_workload_subnets: "#Workload subnets",
      n_subnets_no_nsg: "#Without NSG",
      egress: "Egress",
      egress_detail: "Egress by subnet",
      dns: "DNS servers",
      id: "Resource ID",
    },
  },
  Peerings: {
    title: "Peerings",
    cols: {
      name: "Local VNet",
      subscription: "Local subscription",
      resource: "Remote VNet",
      targetOwner: "Remote subscription",
      targetTenant: "Remote tenant",
      remote_readable: "Remote readable",
      category: "Classification",
      flags: "Flags",
      state: "State",
      sync: "Sync",
      gw_transit: "GW transit",
      use_remote_gw: "Use remote GW",
      fwd: "Forwarded traffic",
      remote_prefixes: "Remote address space",
      peeringName: "Peering name",
      remoteId: "Remote reference",
    },
  },
  "Public exposure": {
    title: "Public exposure",
    cols: {
      resource: "Resource",
      name: "Type",
      subscription: "Subscription",
      environment: "Env",
      mechanism: "How it is exposed",
      entry: "Entry point (IP / FQDN)",
      ports: "Ports",
      protection: "What protects it",
      score: "Score",
      rating: "Rating",
      confidence: "Confidence",
      detail: "Detail",
      code: "Finding",
      resourceId: "Resource ID",
      count: "Count",
    },
  },
  Endpoints: {
    title: "Private endpoints",
    cols: {
      name: "Private endpoint",
      subscription: "Subscription",
      network: "VNet",
      subnet: "Subnet",
      ip: "IP",
      target_name: "Target",
      target_type: "Target type",
      endpointGroup: "Group",
      target_sub_name: "Target subscription",
      targetOwner: "Target sub ID",
      target_visible: "Target readable",
      targetTenant: "Target tenant",
      status: "Status",
      cross_sub: "Cross-sub",
      cross_tenant: "Cross-tenant",
      manual: "Manual",
      endpointScope: "Scope",
    },
  },
  "NSG rules": {
    title: "NSG rules",
    cols: {
      name: "NSG",
      subscription: "Subscription",
      attached: "Attached to",
      rule: "Rule",
      direction: "Direction",
      access: "Access",
      priority: "Priority",
      protocol: "Protocol",
      source: "Source",
      destination: "Destination",
      ports: "Ports",
      flag: "Flag",
      count: "Count",
    },
  },
  Findings: {
    title: "Findings",
    cols: {
      code: "ID",
      rating: "Severity",
      confidence: "Confidence",
      name: "Finding",
      resource: "Resource",
      subscription: "Subscription",
      environment: "Env",
      management: "MG path",
      evidence: "Evidence",
      recommendation: "Recommendation",
      first_seen: "First seen",
      new: "New since last",
      resourceId: "Resource ID",
      count: "Count",
    },
  },
  "Managed services": {
    title: "PaaS network access",
    cols: {
      name: "Resource",
      type_label: "Type",
      subscription: "Subscription",
      access: "Network access",
      pna: "publicNetworkAccess",
      defaultAction: "Default action",
      ipRules: "#IP rules",
      privateEndpoints: "#Private endpoints",
      blobAccess: "Blob public",
      fqdn: "FQDN",
      detail: "Detail",
      vnet_integration: "VNet integration",
      id: "Resource ID",
    },
  },
  "Public IPs": {
    title: "Public IPs",
    cols: {
      name: "Public IP",
      subscription: "Subscription",
      ip: "Address",
      attached_kind: "Attached to (kind)",
      attached_name: "Attached to",
      sku: "SKU",
      alloc: "Allocation",
      fqdn: "FQDN",
      ddos: "DDoS",
      region: "Region",
    },
  },
  Gateways: {
    title: "Gateways & firewalls",
    cols: {
      name: "Name",
      category: "Kind",
      subscription: "Subscription",
      location: "Region",
      vnet_name: "VNet",
      role: "VNet role",
      gateway: "Detail",
      sku: "SKU",
      in_spoke: "In a spoke",
    },
  },
  Listeners: {
    title: "App Gateways",
    cols: {
      name: "App Gateway",
      subscription: "Subscription",
      tier: "Tier",
      public: "Public frontend",
      protection: "WAF mode",
      listeners: "#Listeners",
      publicListeners: "#Public listeners",
      hosts: "Listener host names",
      backends: "Backends",
      state: "State",
    },
  },
  Hubs: {
    title: "Hubs & NVAs",
    cols: {
      name: "Hub VNet",
      family: "Family",
      region: "Region",
      spokes: "#Spokes (tenant)",
      state: "Readable",
      prefixes: "Address space",
      gateway: "Gateways (from peerings)",
      er: "On-prem gateway",
      owner: "Hub subscription",
      tenant: "Tenant",
      hubId: "Hub reference",
    },
  },
  "Next hops": {
    title: "NVA next hops",
    cols: {
      name: "Next-hop IP",
      hub_name: "Hub",
      family: "Family",
      region: "Region",
      category: "Mapped by",
      confidence: "Confidence",
      n_route_tables: "#Route tables",
      subnets: "#Subnets",
    },
  },
  "Log coverage": {
    title: "Log coverage",
    cols: {
      name: "Resource",
      category: "Type",
      subscription: "Subscription",
      state: "Read status",
      settings: "#Diagnostic settings",
      workspace: "Workspace(s)",
      workspace_sub_readable: "Workspace sub readable",
      storage: "To storage",
      eventhub: "To Event Hub",
      categories: "Log categories",
    },
  },
  Drift: {
    title: "Drift",
    cols: {
      change: "Change",
      type: "Object type",
      name: "Object",
      subscription: "Subscription",
      fields: "Field",
      before: "Before",
      after: "After",
      meaning: "What it means",
      id: "Key",
    },
  },
  Coverage: {
    title: "Coverage",
    cols: {
      name: "Area",
      category: "Item",
      detail: "What we can't see",
      count: "Count",
    },
  },
};
export function title(k: string, p: Snapshot["provider"]) {
  if (p !== "azure") {
    if (k === "NSG rules") return p === "aws" ? "Security group rules" : "Firewall rules";
    if (k === "Listeners") return "Load balancers";
    if (k === "Endpoints") return p === "aws" ? "VPC endpoints" : "Private Service Connect";
  }
  return k === "Risk"
    ? hierarchyLabels[p].leaves
    : k === "Networks"
      ? networks[p].plural
      : (catalog[k]?.title ?? k);
}
export function columnsFor(
  tab: string,
  rows: Row[],
  p: Snapshot["provider"],
): Record<string, string> {
  const cols = {
    ...(catalog[tab]?.cols ?? (tab === "Resources" ? columns : {})),
  } as Record<string, string>;
  if (tab === "Subnets")
    return {
      name: "Subnet",
      network: networks[p].singular,
      subscription: hierarchyLabels[p].leaf,
      prefix: "Address prefix",
      workload: "Workload",
      nsg: p === "aws" ? "Security group" : p === "gcp" ? "Firewall" : "NSG",
      rt: "Route table",
      nat: "NAT",
      egress: "Egress",
      egress_ip: "Next hop IP",
      nip: "IP configurations",
      npe: "Private endpoints",
      delegation: "Delegation",
      id: "ID",
    };
  if (p !== "azure") {
    for (const [k, text] of Object.entries(cols))
      cols[k] = text
        .replace(/Subscription/g, hierarchyLabels[p].leaf)
        .replace(/VNet/g, networks[p].singular)
        .replace(/NSG/g, p === "aws" ? "Security group" : "Firewall")
        .replace("Management group", hierarchyLabels[p].group);
  }
  if (!catalog[tab])
    for (const key of rows.flatMap((r) => Object.keys(r)))
      if (
        !Object.hasOwn(cols, key) &&
        !["table", "factors", "fixedBase", "basis", "workspaceKey"].includes(
          key,
        )
      )
        cols[key] = key
          .replace(/([A-Z])/g, " $1")
          .replaceAll("_", " ")
          .replace(/^./, (s) => s.toUpperCase());
  return cols;
}
export function rowValues(row: Row, owners: Map<string, Row>): Row {
  const s = owners.get(String(row.owner || row.sub || row.id));
  const out = { ...row };
  // Retain the actual ID when a directory name or resource label was omitted.
  if (s || row.owner) {
    out.subscription ||= s?.name || row.owner;
    if (s?.mg_path) out.management ||= s.mg_path;
    if (s?.env) out.environment ||= s.env;
  }
  if (row.resourceId && ["Findings", "Public exposure"].includes(String(row.table)))
    out.resource ||= row.resourceId;
  return out;
}
