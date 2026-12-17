"""AWS and Google Cloud network review with the same tables, roles and rules as the Azure assessment.

Each provider's records are normalized into one network model (networks, subnets, routes, hubs, peerings,
gateways, compute interfaces, security rules, load balancers, managed services, endpoints), analysed like
netmap analyses Azure, and projected with the Azure code (assessment.apply, facts.capture). The map, tables,
drift and exports therefore work unchanged.

Sources (read-only, documented APIs):
- AWS Organizations scope: AWS Config advanced queries over an aggregator (select-aggregate-resource-config).
- AWS region scope: EC2, Elastic Load Balancing and RDS Describe APIs.
- Google Cloud organization scope: Cloud Asset Inventory resource content (gcloud asset list).
Only the reviewed facts are kept, as for Azure.
"""
import hashlib
import ipaddress
import json
import re
from collections import Counter, defaultdict

if __package__:
    from . import analyze, assessment, facts
else:
    import analyze, assessment, facts

INTERNET = {"0.0.0.0/0", "::/0", "0.0.0.0"}
PROBE_ANY_PORT = analyze.PROBE_ANY_PORT
ON_PREM = {"VPN gateway", "VPN connection", "Direct Connect", "Cloud VPN", "Interconnect attachment", "Cloud Router"}

TITLES = {
    "aws": {
        "NET-001": ("VPC peering between spokes (bypasses the Transit Gateway or hub VPC)", "High",
                    "Route spoke-to-spoke traffic through the Transit Gateway and inspection VPC, or document an approved exception."),
        "NET-002": ("VPC peering not active", "Medium", "Accept, repair or delete the peering connection."),
        "NET-003": ("Peering or attachment with an account outside the organization", "High",
                    "Confirm the external account is approved and the connection is documented."),
        "NET-004": ("Overlapping CIDR blocks between connected VPCs", "Medium",
                    "Re-address one of the VPCs; overlapping ranges break routing through the Transit Gateway."),
        "NET-005": ("VPN or Direct Connect gateway in a spoke VPC (shadow on-prem path)", "High",
                    "On-premises connectivity should terminate on the Transit Gateway or hub VPC."),
        "NET-006": ("Workload subnet routes directly to an internet gateway", "High",
                    "Route 0.0.0.0/0 through the Transit Gateway inspection VPC or a NAT gateway; remove public IPs from workloads."),
        "EXP-001": ("Security group allows the internet to a management port", "Critical",
                    "Remove the rule or restrict the source; use Session Manager or a bastion for management."),
        "EXP-002": ("Security group allows the internet to all ports", "High", "Restrict ports and source ranges."),
        "EXP-003": ("EC2 instance or interface with a public IP", "High",
                    "Remove the public IP; publish through a load balancer and manage through Session Manager."),
        "EXP-004": ("Database publicly accessible and open to the internet", "High",
                    "Set PubliclyAccessible = false or restrict the security group; use private connectivity."),
        "EXP-005": ("EKS API endpoint public to all addresses", "High",
                    "Enable the private endpoint and restrict publicAccessCidrs, or disable public access."),
        "EXP-007": ("Elastic IP not associated", "Low", "Release the unused Elastic IP."),
        "EXP-008": ("Interface endpoint pending, rejected or to a provider outside the readable organization", "Medium",
                    "Review the endpoint connection and the service provider account."),
        "EXP-009": ("S3 bucket public access block incomplete", "Medium",
                    "Enable all four Block Public Access settings (bucket or account level)."),
        "EXP-010": ("Internet-facing load balancer listens on a management port", "High",
                    "Remove the listener or move management behind private access."),
    },
    "gcp": {
        "NET-001": ("VPC peering between spokes (bypasses the hub)", "High",
                    "Route spoke-to-spoke traffic through the hub (NCC or hub VPC with NVAs), or document an approved exception."),
        "NET-002": ("VPC peering not active", "Medium", "Re-create the peering on both sides or delete it."),
        "NET-003": ("VPC peering with a project outside the organization", "High",
                    "Confirm the external project is approved and the peering is documented."),
        "NET-004": ("Overlapping subnet ranges between connected networks", "Medium",
                    "Re-address one of the subnets; overlapping ranges block route exchange."),
        "NET-005": ("Cloud VPN or Interconnect in a spoke network (shadow on-prem path)", "High",
                    "On-premises connectivity should terminate in the hub or Shared VPC host network."),
        "NET-006": ("Workload subnet reaches the internet directly (external IPs on the default route)", "High",
                    "Remove external IPs, route 0.0.0.0/0 through an NVA, or use Cloud NAT."),
        "EXP-001": ("Firewall rule allows the internet to a management port", "Critical",
                    "Restrict the source ranges; use IAP TCP forwarding for SSH and RDP."),
        "EXP-002": ("Firewall rule allows the internet to all ports", "High", "Restrict ports and source ranges."),
        "EXP-003": ("VM instance with an external IP", "High",
                    "Remove the external IP; publish through a load balancer and manage through IAP."),
        "EXP-004": ("Cloud SQL public IP authorized for all networks", "High",
                    "Remove 0.0.0.0/0 from authorized networks or disable the public IP; use Private Service Access."),
        "EXP-005": ("GKE control plane public without authorized networks", "High",
                    "Enable authorized networks or a private endpoint."),
        "EXP-007": ("Reserved external IP address not in use", "Low", "Release the unused address."),
        "EXP-008": ("Private Service Connect endpoint pending, rejected or to a project outside the organization", "Medium",
                    "Review the endpoint and the producer project."),
        "EXP-010": ("External load balancer forwards a management port", "High",
                    "Remove the forwarding rule port or restrict access with Cloud Armor."),
    },
}


# ---------------------------------------------------------------- helpers
def g(d, *names, default=None):
    """Case-insensitive lookup: AWS Config returns camelCase for classic EC2 types and
    PascalCase for CloudFormation-schema types; EC2 Describe returns PascalCase."""
    if not isinstance(d, dict):
        return default
    for n in names:
        if n in d:
            return d[n]
    low = {str(k).lower(): v for k, v in d.items()}
    for n in names:
        v = low.get(n.lower())
        if v is not None:
            return v
    return default


def lo(v):
    return str(v or "").strip().lower()


def items(v):
    return v if isinstance(v, list) else []


def name_tag(cfg, tags=None, default=""):
    for t in items(tags if tags is not None else g(cfg, "tags")):
        if isinstance(t, dict) and lo(g(t, "key")) == "name" and g(t, "value"):
            return str(g(t, "value"))
    if isinstance(tags, dict):
        for k, v in tags.items():
            if lo(k) == "name" and v:
                return str(v)
    return default


def overlaps(a, b):
    try:
        return ipaddress.ip_network(a, strict=False).overlaps(ipaddress.ip_network(b, strict=False))
    except ValueError:
        return False


def to_range(proto, lo_port, hi_port):
    p = lo(proto)
    if p in ("-1", "all", "*", ""):
        return [(0, 65535)]
    if lo_port in (None, "", -1) and hi_port in (None, "", -1):
        return [(0, 65535)] if p in ("tcp", "udp", "6", "17") else []
    try:
        a = int(lo_port)
        b = int(hi_port if hi_port not in (None, "") else lo_port)
    except (TypeError, ValueError):
        return []
    return [(max(0, a), min(65535, b))]


def gcp_ports(spec):
    """Firewall allowed/denied entry -> port ranges for tcp/udp/all."""
    proto = lo(g(spec, "IPProtocol", "ipProtocol"))
    if proto not in ("tcp", "udp", "all", "sctp", "6", "17"):
        return []
    ports = items(g(spec, "ports"))
    if not ports:
        return [(0, 65535)]
    out = []
    for p in ports:
        parts = str(p).split("-")
        try:
            out.append((int(parts[0]), int(parts[-1])))
        except ValueError:
            continue
    return out


def covers(ranges, port):
    return any(a <= port <= b for a, b in ranges)


def is_all(ranges):
    return any(a <= 1 and b >= 65535 for a, b in ranges) or any(a == 0 and b >= 65535 for a, b in ranges)


def fmt_ranges(ranges):
    if is_all(ranges):
        return "all"
    return ", ".join(str(a) if a == b else f"{a}-{b}" for a, b in sorted(set(ranges)))


def gname(url):
    """Compute self link or partial path -> Cloud Asset Inventory resource name."""
    u = str(url or "")
    if u.startswith("//"):
        return u.lower()
    m = re.search(r"(projects/[^/]+/.+)$", u)
    return ("//compute.googleapis.com/" + m.group(1)).lower() if m else ""


def gproject(url):
    m = re.search(r"projects/([^/]+)", str(url or ""))
    return m.group(1).lower() if m else ""


def leaf(v):
    return str(v or "").rstrip("/").rsplit("/", 1)[-1]


class Result:
    """Same attributes the Azure projection reads from analyze.Analysis."""
    def __init__(self):
        self.subs, self.hubs, self.vnets, self.subnets = {}, {}, {}, {}
        self.peerings, self.paas, self.pips, self.pes, self.gateways = [], [], [], [], []
        self.nva, self.agw_info, self.diag, self.nsg_rules = {}, {}, [], []
        self.exposure, self.findings, self.coverage = [], [], []


class Net:
    """Provider-neutral network model."""
    def __init__(self, provider):
        self.provider = provider
        self.networks = {}       # id -> {id,name,sub,location,prefixes,dns}
        self.subnets = {}        # id -> {id,name,network,sub,prefix,location,rt}
        self.route_tables = {}   # id -> {id,network,sub,subnets:set,main:bool,routes:[{dest,kind,target,state}]}
        self.routes = defaultdict(list)  # GCP: network -> [{dest,priority,kind,target,tags}]
        self.nat = defaultdict(list)     # GCP: (network, region) -> [{all:bool, subnets:set, ips:[]}]
        self.peerings = []       # {id,name,vnet,sub,remote_id,remote_sub,remote_name,state,import_routes}
        self.hubs = {}           # id -> {id,name,sub,location,kind,prefixes}
        self.attachments = []    # {hub,network,sub,kind,state,owner}
        self.gateways = []       # {id,name,kind,network,sub,location,detail,sku,hub}
        self.compute = []        # {id,name,sub,subnet,network,ip,public_ip,groups,tags,sas,kind,workload}
        self.groups = {}         # AWS security groups: id -> {id,name,sub,network}
        self.rules = []          # {group,group_name,sub,network,direction,access,protocol,ports,sources,dests,priority,targets,target_sas,name,disabled}
        self.lbs = []            # {id,name,sub,network,public,entry,ports,groups,kind}
        self.addresses = []      # {id,name,sub,ip,attached_kind,attached_id,attached_name,infra}
        self.endpoints = []      # {id,name,sub,network,service,target_sub,target_name,status,kind,ip,external}
        self.services = []       # {id,name,sub,type,label,access,entry,detail,factor,code,network,sensitive}
        self.notes = []          # (area,item,detail,count)


# ---------------------------------------------------------------- analysis
def analyze_net(net, owners, cfg=None):
    """owners: sub -> {name, mg_path, state}. Returns a Result shaped like the Azure analysis."""
    cfg = cfg or assessment.config()
    titles = TITLES[net.provider]
    tokens = cfg["environment_tokens"]
    mgmt = {int(k): v for k, v in cfg["mgmt_ports"].items()}
    check_ports = sorted(set(mgmt) | {80, 443})
    res = Result()

    for sub, o in owners.items():
        env, src = analyze.infer_environment(o.get("name") or sub, o.get("tags") or {}, o.get("mg_path") or "", tokens)
        res.subs[sub] = dict(sub=sub, name=o.get("name") or sub, state=o.get("state", ""), mg_path=o.get("mg_path", ""),
                             mg=(o.get("mg_path") or "").split(" / ")[-1], mg_name=(o.get("mg_path") or "").split(" / ")[-1],
                             env=env, env_src=src)

    def env_of(sub):
        return res.subs.get(sub, {}).get("env", "")

    def finding(code, resource, sub, evidence, key=None, severity=None, confidence="High", name=None):
        title, sev, rec = titles.get(code) or analyze.FINDINGS[code]
        s = res.subs.get(sub, {})
        res.findings.append({
            "fid": analyze.fid(code, key or resource), "code": code, "title": title, "severity": severity or sev,
            "confidence": confidence, "resource": lo(resource), "resource_name": name or leaf(resource),
            "sub": sub, "sub_name": s.get("name", sub), "mg_path": s.get("mg_path", ""), "env": s.get("env", ""),
            "evidence": evidence, "recommendation": rec, "first_seen": None, "new": None})

    def score(factors, sub):
        base = sum(cfg[f] for f in factors)
        return round(base * (cfg["prod_multiplier"] if env_of(sub) == "prd" else 1))

    def rating(s):
        r = cfg["ratings"]
        return "Critical" if s >= r["Critical"] else "High" if s >= r["High"] else "Medium" if s >= r["Medium"] else "Low"

    def expose(rid, name, rtype, sub, mechanism, entry, ports, protection, factors, confidence, detail, code="",
               category="network"):
        sc = score(factors, sub)
        res.exposure.append({"id": lo(rid), "key": lo(rid) + "|" + ("paas" if category == "paas" else mechanism), "name": name,
                             "type": rtype, "category": category, "sub": sub, "sub_name": res.subs.get(sub, {}).get("name", sub),
                             "rg": "", "env": env_of(sub), "mechanism": mechanism, "entry": entry, "ports": ports,
                             "protection": protection, "score": sc, "rating": rating(sc), "confidence": confidence,
                             "detail": detail, "code": code, "factors": list(factors)})

    # ---- hubs: provider hubs (Transit Gateway, NCC hub, Shared VPC host network) and inferred hub networks
    hubs = {h: dict(v) for h, v in net.hubs.items()}
    degree = Counter()
    for p in net.peerings:
        if lo(p.get("state")) in ("active", "connected"):
            degree[p["vnet"]] += 1
    attached = {a["network"] for a in net.attachments}
    for nid, n in degree.items():
        if n >= 3 and nid in net.networks and nid not in hubs and nid not in attached:
            v = net.networks[nid]
            hubs[nid] = dict(id=nid, name=v["name"], sub=v["sub"], location=v.get("location", ""), kind="Hub network (peering)",
                             prefixes=v.get("prefixes", []), network=nid)
    hub_networks = {h.get("network") or h["id"] for h in hubs.values() if (h.get("network") or h["id"]) in net.networks}

    # ---- network roles and hub membership
    vhub = {}
    for a in net.attachments:
        if a["hub"] in hubs and lo(a.get("state")) not in ("deleted", "deleting", "rejected", "failed"):
            vhub.setdefault(a["network"], a["hub"])
    by_net_peers = defaultdict(list)
    for p in net.peerings:
        by_net_peers[p["vnet"]].append(p)
    for nid, ps in by_net_peers.items():
        if nid in vhub or nid in hub_networks:
            continue
        for p in ps:
            if p["remote_id"] in hub_networks:
                vhub[nid] = next(h for h, v in hubs.items() if (v.get("network") or h) == p["remote_id"])
                break

    subnets_by_net = defaultdict(list)
    for s in net.subnets.values():
        subnets_by_net[s["network"]].append(s)
    compute_by_subnet = defaultdict(list)
    compute_by_net = defaultdict(list)
    for c in net.compute:
        if c.get("subnet"):
            compute_by_subnet[c["subnet"]].append(c)
        if c.get("network"):
            compute_by_net[c["network"]].append(c)

    for nid, v in net.networks.items():
        role = ("hub" if nid in hub_networks else "spoke" if nid in vhub else
                "peered-no-hub" if by_net_peers.get(nid) else "isolated")
        hub = nid if role == "hub" else vhub.get(nid, "")
        if role == "hub":
            hub = next((h for h, x in hubs.items() if (x.get("network") or h) == nid), nid)
        res.vnets[nid] = dict(id=nid, name=v["name"], sub=v["sub"], location=v.get("location", ""), prefixes=list(v.get("prefixes") or []),
                              dns=list(v.get("dns") or []), role=role, hub=hub if role != "hub" else "", hub_of=hub if role == "hub" else "",
                              n_subnets=len(subnets_by_net.get(nid, [])), n_peerings=len(by_net_peers.get(nid, [])),
                              use_remote_gw="", n_workload_subnets=0, n_subnets_no_nsg="", egress="", egress_detail="")

    # ---- NVA addresses (route next hops)
    ip_of = {c["id"]: c.get("ip") for c in net.compute}
    ip_of.update({c.get("instance"): c.get("ip") for c in net.compute if c.get("instance") and c.get("ip")})
    ip_of.update({c.get("eni"): c.get("ip") for c in net.compute if c.get("eni") and c.get("ip")})
    lb_ip = {lb["id"]: lb.get("ip") for lb in net.lbs if lb.get("ip")}

    def nva(ip, network, method, sub):
        if not ip:
            return
        v = res.vnets.get(network, {})
        hub = v.get("hub_of") or v.get("hub") or ""
        n = res.nva.setdefault(ip, dict(ip=ip, method=method, family=hubs.get(hub, {}).get("name") or v.get("name", ""),
                                        n_subnets=0, hub=hub, region=v.get("location", ""), confidence="High",
                                        n_route_tables=0, sub=sub))
        n["n_route_tables"] += 1

    # ---- subnet egress
    nat_ip = {}
    for gw in net.gateways:
        if gw["kind"] == "NAT gateway" and gw.get("ip"):
            nat_ip[gw["id"]] = gw["ip"]
    main_rt = {rt["network"]: rt for rt in net.route_tables.values() if rt.get("main")}
    rt_of = {}
    for rt in net.route_tables.values():
        for s in rt.get("subnets", ()):
            rt_of[s] = rt

    def aws_egress(subnet, public):
        rt = rt_of.get(subnet["id"]) or main_rt.get(subnet["network"])
        if not rt:
            return "no-outbound", "", "no route table recorded"
        default = next((r for r in rt["routes"] if r.get("dest") in ("0.0.0.0/0",)), None)
        if not default:
            return "no-outbound", "", f"{rt['id']}: no default route"
        if lo(default.get("state")) == "blackhole":
            return "blocked", "", f"{rt['id']}: default route is a blackhole"
        k, t = default["kind"], default.get("target", "")
        if k == "igw":
            return ("direct-internet" if public else "no-outbound"), "", f"{rt['id']}: 0.0.0.0/0 -> {t}" + ("" if public else " (no public IPs)")
        if k == "nat":
            return "nat-gateway", nat_ip.get(t, ""), f"{rt['id']}: 0.0.0.0/0 -> {t}"
        if k == "tgw":
            return "hub-nva", "", f"{rt['id']}: 0.0.0.0/0 -> {t}"
        if k in ("eni", "instance"):
            ip = ip_of.get(t, "")
            nva(ip, subnet["network"], "route table", subnet["sub"])
            hub = res.vnets.get(subnet["network"], {}).get("role") == "hub"
            return ("hub-nva" if hub else "spoke-nva"), ip, f"{rt['id']}: 0.0.0.0/0 -> {t}"
        if k == "vpce":
            return "spoke-nva", "", f"{rt['id']}: 0.0.0.0/0 -> firewall endpoint {t}"
        if k == "vgw":
            return "forced-tunnel", "", f"{rt['id']}: 0.0.0.0/0 -> {t}"
        if k == "pcx":
            return "nva-unmapped", "", f"{rt['id']}: 0.0.0.0/0 -> peering {t}"
        return "nva-unmapped", "", f"{rt['id']}: 0.0.0.0/0 -> {t}"

    def gcp_egress(subnet, public):
        routes = [r for r in net.routes.get(subnet["network"], []) if r.get("dest") == "0.0.0.0/0" and not r.get("tags")]
        default = min(routes, key=lambda r: r.get("priority", 1000), default=None)
        if not default:
            peers = by_net_peers.get(subnet["network"], [])
            if any(p.get("import_routes") for p in peers):
                return "possible-bgp", "", "no local default route; custom routes imported over peering"
            return "no-outbound", "", "no default route"
        k, t = default["kind"], default.get("target", "")
        if k == "internet":
            if public:
                return "direct-internet", "", "default-internet-gateway with external IPs"
            for nat in net.nat.get((subnet["network"], subnet.get("location", "")), []):
                if nat["all"] or subnet["id"] in nat["subnets"]:
                    return "nat-gateway", (nat.get("ips") or [""])[0], "Cloud NAT"
            return "no-outbound", "", "default-internet-gateway without external IPs or Cloud NAT"
        if k in ("instance", "ip", "ilb"):
            ip = ip_of.get(t) or lb_ip.get(t) or (t if re.fullmatch(r"[\d.]+", t or "") else "")
            nva(ip, subnet["network"], "route", subnet["sub"])
            hub = res.vnets.get(subnet["network"], {}).get("role") == "hub"
            return ("hub-nva" if hub else "spoke-nva"), ip, f"0.0.0.0/0 -> {leaf(t)}"
        if k == "vpn":
            return "forced-tunnel", "", f"0.0.0.0/0 -> VPN tunnel {leaf(t)}"
        return "nva-unmapped", "", f"0.0.0.0/0 -> {leaf(t)}"

    for s in net.subnets.values():
        cs = [c for c in compute_by_subnet.get(s["id"], []) if c.get("workload")]
        public = any(c.get("public_ip") for c in cs)
        if net.provider == "aws":
            egress, ip, detail = aws_egress(s, public)
        else:
            egress, ip, detail = gcp_egress(s, public)
        res.subnets[s["id"]] = dict(id=s["id"], sub=s["sub"], prefix=s.get("prefix", ""), workload=bool(cs), egress=egress if cs else "no-workload",
                                    egress_ip=ip if cs else "", nsg="", rt=(rt_of.get(s["id"]) or {}).get("id", ""), nat="",
                                    delegation="", nip=str(len(cs)), npe="", detail=detail, network=s["network"], name=s.get("name", ""))
    for nid, v in res.vnets.items():
        subs_ = [res.subnets[s["id"]] for s in subnets_by_net.get(nid, []) if s["id"] in res.subnets]
        work = [s for s in subs_ if s["workload"]]
        v["n_workload_subnets"] = len(work)
        if not subs_ and compute_by_net.get(nid):  # GCP auto-mode references without subnet records
            work = [dict(egress="direct-internet" if any(c.get("public_ip") for c in compute_by_net[nid]) else "no-outbound")]
        egs = [s["egress"] for s in work]
        v["egress"] = max(egs, key=lambda k: analyze.EGRESS_RANK.get(k, 0)) if egs else "no-workload"
        v["egress_detail"] = "; ".join(sorted(Counter(f"{s['egress']}" for s in work).keys()))[:256]
        for s in work:
            if s.get("egress") == "direct-internet" and s.get("id"):
                finding("NET-006", s["id"], s["sub"], f"{s.get('name') or leaf(s['id'])} in {v['name']}: {s.get('detail','')}",
                        key=s["id"], name=s.get("name"))

    # ---- hubs result
    spokes = Counter(vhub.values())
    for hid, h in hubs.items():
        gws = [gw for gw in net.gateways if gw.get("hub") == hid or (gw.get("network") and gw["network"] == (h.get("network") or hid))]
        er = any(gw["kind"] in ON_PREM for gw in gws) or any(a["hub"] == hid and a.get("kind") in ("vpn", "direct-connect-gateway", "interconnect") for a in net.attachments)
        res.hubs[hid] = dict(id=hid, name=h.get("name") or leaf(hid), family=h.get("family") or h.get("name") or leaf(hid),
                             location=h.get("location", ""), n_spokes=spokes.get(hid, 0) or h.get("n_spokes", 0), er=er,
                             readable=True, gateways=[gw["id"] for gw in gws if gw["kind"] in ON_PREM], prefixes=list(h.get("prefixes") or []),
                             tenant="", sub=h.get("sub", ""), kind=h.get("kind", ""))

    # ---- peerings (classified like netmap)
    def side(nid):
        return "hub" if nid in hub_networks or nid in hubs else "spoke" if nid in net.networks else "external"
    for p in net.peerings:
        local, remote = p["vnet"], p["remote_id"]
        if local not in net.networks:
            continue
        a, b = side(local), side(remote)
        cls = f"{'hub' if a == 'hub' else 'spoke'}-{b}"
        flags = []
        rsub = p.get("remote_sub") or (net.networks.get(remote) or {}).get("sub", "")
        if rsub and rsub not in owners:
            flags.append("cross-tenant")
        elif rsub and rsub != p["sub"]:
            flags.append("cross-subscription")
        state = "Connected" if lo(p.get("state")) in ("active", "connected") else (p.get("state") or "Unknown").title()
        rec = dict(id=p.get("id") or f"{local}|{remote}", name=p.get("name", ""), vnet=local, vnet_name=net.networks[local]["name"],
                   sub=p["sub"], remote_id=remote, remote_name=p.get("remote_name") or (net.networks.get(remote) or {}).get("name") or leaf(remote),
                   remote_sub=rsub, remote_tenant="", remote_readable=remote in net.networks, cls=cls, state=state,
                   flags=", ".join(flags), sync="", gw_transit="", use_remote_gw="", fwd="",
                   remote_prefixes=", ".join((net.networks.get(remote) or {}).get("prefixes") or p.get("remote_prefixes") or []))
        res.peerings.append(rec)
        if state != "Connected":
            finding("NET-002", local, p["sub"], f"{rec['vnet_name']} -> {rec['remote_name']}: {state}", key=rec["id"], name=rec["vnet_name"])
        elif cls == "spoke-spoke" and vhub.get(local) and vhub.get(remote):
            finding("NET-001", local, p["sub"], f"{rec['vnet_name']} <-> {rec['remote_name']} while both use hub "
                    f"{res.hubs.get(vhub[local], {}).get('name', leaf(vhub[local]))}", key="|".join(sorted((local, remote))), name=rec["vnet_name"])
        if "cross-tenant" in flags:
            finding("NET-003", local, p["sub"], f"{rec['vnet_name']} -> {rec['remote_name']} (owner {rsub} outside the organization)",
                    key=rec["id"], name=rec["vnet_name"])
    for a in net.attachments:
        if a["network"] not in net.networks or a["hub"] not in res.hubs:
            continue
        v = net.networks[a["network"]]
        h = res.hubs[a["hub"]]
        flags = [h.get("kind") or "hub attachment"]
        owner = a.get("owner") or h.get("sub", "")
        if owner and owner not in owners:
            flags.append("cross-tenant")
            finding("NET-003", a["network"], v["sub"], f"{v['name']} attached to {h['name']} owned by {owner} outside the organization",
                    key=a["network"] + "|" + a["hub"], name=v["name"])
        res.peerings.append(dict(id=f"{a['network']}|{a['hub']}", name=a.get("id", ""), vnet=a["network"], vnet_name=v["name"], sub=v["sub"],
                                 remote_id=a["hub"], remote_name=h["name"], remote_sub=owner, remote_tenant="", remote_readable=True,
                                 cls="spoke-hub", state="Connected" if lo(a.get("state")) in ("", "available", "active", "connected") else str(a["state"]).title(),
                                 flags=", ".join(flags), sync="", gw_transit="", use_remote_gw="", fwd="", remote_prefixes=", ".join(h.get("prefixes") or [])))

    # ---- overlapping address space between connected networks
    groups_ = defaultdict(set)
    for nid, v in res.vnets.items():
        if v["hub"] or v["hub_of"]:
            groups_[v["hub"] or v["hub_of"]].add(nid)
    pairs = set()
    for members in groups_.values():
        ms = sorted(members)
        for i, x in enumerate(ms):
            for y in ms[i + 1:]:
                pairs.add((x, y))
    for p in net.peerings:
        if p["vnet"] in net.networks and p["remote_id"] in net.networks:
            pairs.add(tuple(sorted((p["vnet"], p["remote_id"]))))
    for x, y in sorted(pairs):
        if len(pairs) > 200000:
            break
        hit = next(((a, b) for a in res.vnets[x]["prefixes"] for b in res.vnets[y]["prefixes"] if overlaps(a, b)), None)
        if hit:
            finding("NET-004", x, res.vnets[x]["sub"], f"{res.vnets[x]['name']} {hit[0]} overlaps {res.vnets[y]['name']} {hit[1]}",
                    key=f"{x}|{y}", name=res.vnets[x]["name"])

    # ---- gateways
    for gw in net.gateways:
        v = res.vnets.get(gw.get("network"), {})
        role = v.get("role", "")
        rec = dict(id=gw["id"], name=gw["name"], kind=gw["kind"], vnet=gw.get("network", ""), vnet_name=v.get("name", ""),
                   vnet_role=role, sub=gw["sub"], location=gw.get("location", ""), sku=gw.get("sku", ""),
                   in_spoke=role in ("spoke", "peered-no-hub", "isolated"), detail=gw.get("detail", ""))
        res.gateways.append(rec)
        if gw["kind"] in ON_PREM and rec["in_spoke"] and gw["kind"] != "Cloud Router":
            finding("NET-005", gw["id"], gw["sub"], f"{gw['kind']} {gw['name']} in {role} network {v.get('name', '')}", name=gw["name"])

    # ---- security rules and their evaluation
    rules_by_group = defaultdict(list)
    rules_by_net = defaultdict(list)
    for r in net.rules:
        if r.get("disabled"):
            continue
        if r.get("group"):
            rules_by_group[r["group"]].append(r)
        if r.get("network"):
            rules_by_net[r["network"]].append(r)
    attached_count = Counter()
    for c in net.compute:
        for gid in c.get("groups") or ():
            attached_count[gid] += 1
    for lb in net.lbs:
        for gid in lb.get("groups") or ():
            attached_count[gid] += 1

    def applies(rule, c):
        if net.provider == "aws":
            return True
        tg, sa = rule.get("targets") or set(), rule.get("target_sas") or set()
        if not tg and not sa:
            return True
        return bool(tg & set(c.get("tags") or ())) or bool(sa & set(c.get("sas") or ()))

    def internet_rules(c):
        """Inbound rules from the internet that apply to this compute item."""
        if net.provider == "aws":
            rs = [r for gid in c.get("groups") or () for r in rules_by_group.get(gid, [])]
        else:
            rs = [r for r in rules_by_net.get(c.get("network"), []) if applies(r, c)]
        return [r for r in rs if r["direction"] == "Inbound" and any(lo(s) in INTERNET for s in r["sources"])]

    def open_ports(c):
        rs = internet_rules(c)
        if not rs:
            return [], False, []
        def allowed(port):
            hits = [r for r in rs if covers(r["ports"], port)]
            if not hits:
                return None
            if net.provider == "gcp":
                best = min(hits, key=lambda r: (r.get("priority", 1000), r["access"] != "Deny"))
                return best if best["access"] == "Allow" else None
            return hits[0]
        found = {p: allowed(p) for p in check_ports + [PROBE_ANY_PORT]}
        ports = [p for p in check_ports if found[p]]
        used = sorted({(r.get("group_name") or r.get("name")) for r in found.values() if r})
        return ports, bool(found[PROBE_ANY_PORT]), used

    def port_text(ports, anyp):
        if anyp:
            return "all ports"
        return ", ".join(f"{p}/{mgmt[p]}" if p in mgmt else str(p) for p in ports)

    for r in net.rules:
        from_net = r["direction"] == "Inbound" and any(lo(s) in INTERNET for s in r["sources"])
        allow = r["access"] == "Allow"
        mg = [p for p in mgmt if covers(r["ports"], p)]
        flag = ""
        if from_net and allow:
            flag = "internet-any" if is_all(r["ports"]) else "internet-mgmt" if mg else "internet"
        gid = r.get("group") or r.get("id") or r.get("name")
        res.nsg_rules.append(dict(nsg=gid, nsg_name=r.get("group_name") or r.get("name"), sub=r["sub"],
                                  attached=str(attached_count.get(r.get("group"), "")) if net.provider == "aws" else ("tags: " + ", ".join(sorted(r.get("targets") or [])) if r.get("targets") else "all instances"),
                                  rule=r.get("name") or f"{r['protocol']} {fmt_ranges(r['ports'])}", direction=r["direction"], access=r["access"],
                                  priority=str(r.get("priority") if r.get("priority") is not None else ""), protocol=r["protocol"],
                                  source=", ".join(r["sources"])[:256], destination=", ".join(r.get("dests") or [])[:256],
                                  ports=fmt_ranges(r["ports"]), flag=flag))
        if r.get("disabled") or not (from_net and allow):
            continue
        used = attached_count.get(r.get("group"), 0) if net.provider == "aws" else sum(
            1 for c in compute_by_net.get(r.get("network"), []) if applies(r, c))
        label = r.get("group_name") or r.get("name")
        if is_all(r["ports"]):
            finding("EXP-002", gid, r["sub"], f"{label}: {', '.join(r['sources'])} -> all ports" + ("" if used else " (not attached)"),
                    key=f"{gid}|{r.get('name','')}|any", confidence="High" if used else "Medium", name=label)
        elif mg:
            finding("EXP-001", gid, r["sub"], f"{label}: internet -> " + ", ".join(f"{p}/{mgmt[p]}" for p in sorted(mg)) +
                    ("" if used else " (not attached)"), key=f"{gid}|{r.get('name','')}|mgmt",
                    severity="Critical" if used else "Medium", confidence="High" if used else "Medium", name=label)

    # ---- exposure: compute with public IPs
    merged = {}
    for c in net.compute:
        if not c.get("public_ip"):
            continue
        m = merged.setdefault(c["id"], dict(c, groups=list(c.get("groups") or []), ips=[]))
        m["ips"].append(c["public_ip"])
        m["groups"] = sorted(set(m["groups"]) | set(c.get("groups") or []))
    for c in merged.values():
        c["public_ip"] = ", ".join(dict.fromkeys(c["ips"]))
        ports, anyp, used = open_ports(c)
        factors = ["vm_public_ip"] + (["mgmt_port_open"] if any(p in mgmt for p in ports) else []) + (["any_port_open"] if anyp else [])
        prot = ("Security groups: " if net.provider == "aws" else "Firewall rules: ") + (", ".join(used) if used else "no internet rule")
        expose(c["id"], c["name"], c.get("type_label") or ("EC2 instance" if net.provider == "aws" else "VM instance"), c["sub"],
               "VM public IP", c["public_ip"], port_text(ports, anyp), prot, factors,
               "High" if used else "Medium", "Reachable ports from the internet per rules" if used else "Public IP; no inbound internet rule")
        if c.get("workload", True):
            finding("EXP-003", c["id"], c["sub"], f"{c['name']} public IP {c['public_ip']}" + (f", open {port_text(ports, anyp)}" if ports or anyp else ""),
                    name=c["name"])

    # ---- exposure: load balancers
    for lb in net.lbs:
        if not lb.get("public"):
            continue
        ports = sorted({p for p in lb.get("ports") or [] if isinstance(p, int)})
        mg = [p for p in ports if p in mgmt]
        factors = ["lb_public"] + (["lb_mgmt_port"] if mg else [])
        expose(lb["id"], lb["name"], lb.get("kind") or "Load balancer", lb["sub"], "Public load balancer", lb.get("entry", ""),
               ", ".join(f"{p}/{mgmt[p]}" if p in mgmt else str(p) for p in ports), lb.get("protection") or "Listener ports",
               factors, "High", lb.get("detail", ""))
        if mg:
            finding("EXP-010", lb["id"], lb["sub"], f"{lb['name']} listens on " + ", ".join(f"{p}/{mgmt[p]}" for p in mg), name=lb["name"])

    # ---- public addresses
    for a in net.addresses:
        rec = dict(id=a["id"], name=a["name"], sub=a["sub"], ip=a.get("ip", ""), attached_kind=a.get("attached_kind", ""),
                   attached_id=a.get("attached_id", ""), attached_name=a.get("attached_name", ""), sku="", alloc="Static", ddos="", fqdn="")
        res.pips.append(rec)
        if not a.get("attached_id"):
            expose(a["id"], a["name"], "Public IP", a["sub"], "Orphaned public IP", a.get("ip", ""), "", "Not attached",
                   ["orphan_public_ip"], "High", "")
            finding("EXP-007", a["id"], a["sub"], f"{a['name']} {a.get('ip', '')} not associated", name=a["name"])
        elif a.get("infra"):
            expose(a["id"], a["name"], "Public IP", a["sub"], "Infrastructure public IP", a.get("ip", ""), "", a.get("attached_kind", ""),
                   ["infra_public_ip"], "High", a.get("attached_name", ""))

    # ---- managed services
    for s in net.services:
        res.paas.append(dict(id=s["id"], name=s["name"], type=s["type"], type_label=s.get("label", ""), public_access=s.get("access", "unknown"),
                             n_pe=0, ip_rules=s.get("ip_rules", 0), default_action=s.get("default_action", ""), pna=s.get("pna", ""),
                             detail=s.get("detail", ""), fqdn=s.get("entry", ""), hostnames=s.get("entry", ""), vnet_integration="",
                             sub=s["sub"]))
        if not s.get("factor"):
            continue
        mech = {"public-all": "PaaS public-all", "public-restricted": "PaaS public-restricted",
                "public-rules-unknown": "PaaS public-rules-unknown"}.get(s.get("access"), s.get("mechanism") or "PaaS public-rules-unknown")
        expose(s["id"], s["name"], s.get("label") or s["type"], s["sub"], s.get("mechanism") or mech, s.get("entry", ""),
               s.get("ports", ""), s.get("protection") or "Service network settings", [s["factor"]], s.get("confidence", "High"),
               s.get("detail", ""), code=s.get("code", ""), category=s.get("category", "paas"))
        if s.get("code"):
            finding(s["code"], s["id"], s["sub"], s.get("evidence") or f"{s['name']}: {s.get('detail', '')}",
                    confidence=s.get("confidence", "High"), severity=s.get("severity"), name=s["name"])

    # ---- endpoints (Interface endpoints / Private Service Connect)
    for e in net.endpoints:
        tsub = e.get("target_sub", "")
        cross_tenant = bool(e.get("external")) or bool(tsub and tsub not in owners)
        rec = dict(id=e["id"], name=e["name"], sub=e["sub"], vnet=e.get("network", ""), target=e.get("service", ""),
                   target_type=e.get("kind", ""), target_visible=bool(tsub and tsub in owners), status=e.get("status", ""),
                   manual="", cross_tenant=cross_tenant, cross_sub=bool(tsub and tsub != e["sub"]) or cross_tenant,
                   group=leaf(e.get("service", "")), ip=e.get("ip", ""), target_name=e.get("target_name") or leaf(e.get("service", "")),
                   target_sub=tsub, target_sub_name=res.subs.get(tsub, {}).get("name", ""), target_tenant="")
        res.pes.append(rec)
        st = lo(e.get("status"))
        bad = st in ("pendingacceptance", "pending", "rejected", "failed", "expired", "closed")
        if bad or cross_tenant:
            finding("EXP-008", e["id"], e["sub"], f"-> {rec['target_name']} status {e.get('status') or 'unknown'}" +
                    (", provider outside the readable organization" if cross_tenant else ""),
                    severity="Medium" if bad else "Low", name=e["name"])

    # ---- coverage notes
    for area, item, detail, count in net.notes:
        res.coverage.append({"area": area, "item": item, "detail": detail, "count": count})

    # ---- rollup (same as Azure)
    by_sub_v = defaultdict(list)
    for v in res.vnets.values():
        by_sub_v[v["sub"]].append(v)
    exp_by = defaultdict(list)
    for e in res.exposure:
        exp_by[e["sub"]].append(e)
    f_by = defaultdict(list)
    for f in res.findings:
        f_by[f["sub"]].append(f)
    # Shared VPC service projects own no network: their workloads sit in the host project's VPC, which is the hub.
    attached = defaultdict(set)
    for c in net.compute:
        v = net.networks.get(c.get("network"))
        if v and c.get("sub") and c["sub"] != v["sub"] and c.get("network") in res.hubs:
            attached[c["sub"]].add(c["network"])
    for sid, s in res.subs.items():
        vs = by_sub_v.get(sid, [])
        roles = {v["role"] for v in vs}
        if attached.get(sid) and not roles - {"isolated"}:
            roles = roles | {"spoke"}
        s["role"] = ("hub" if "hub" in roles else "spoke" if "spoke" in roles else "peered-no-hub" if "peered-no-hub" in roles
                     else "isolated" if roles else "no-vnet")
        hl = sorted({v["hub"] for v in vs if v["hub"] and v["role"] != "hub"} | attached.get(sid, set()))
        if attached.get(sid):
            s["attached_hubs"] = sorted(attached[sid])
        s["hubs"] = ", ".join(res.hubs[h]["name"] for h in hl if h in res.hubs)
        s["hub_ids"] = hl
        s["hub_family"] = ", ".join(sorted({res.hubs[h]["family"] for h in hl if h in res.hubs}))
        s["regions"] = ", ".join(sorted({v["location"] for v in vs if v.get("location")}))
        s["region"] = Counter(v["location"] for v in vs).most_common(1)[0][0] if vs else ""
        egs = [v["egress"] for v in vs if v["role"] != "hub"]
        s["egress"] = max(egs, key=lambda k: analyze.EGRESS_RANK.get(k, 0)) if egs else ("hub" if vs else "")
        s["n_vnets"] = len(vs)
        s["prefixes"] = ", ".join(p for v in vs for p in v["prefixes"])[:300]
        ex = exp_by.get(sid, [])
        real = [e for e in ex if e["mechanism"] != "Infrastructure public IP"]
        s["n_public"] = len([e for e in real if e["category"] == "network"])
        s["n_paas_public"] = len([e for e in real if e["category"] == "paas"])
        scores = sorted((e["score"] for e in real), reverse=True)
        s["score"] = (scores[0] + min(20, 2 * (len(scores) - 1))) if scores else 0
        s["exposure_rating"] = rating(s["score"]) if scores else ""
        fs = f_by.get(sid, [])
        s["n_findings"] = len(fs)
        s["max_sev"] = max((f["severity"] for f in fs), key=lambda x: analyze.SEV_RANK[x]) if fs else ""
        s["n_critical"] = sum(1 for f in fs if f["severity"] == "Critical")
        s["n_high"] = sum(1 for f in fs if f["severity"] == "High")
    return res


def project(net, result, rows, index, review, links, known=None):
    """Write the reviewed facts into the snapshot rows and review, exactly as the Azure read does."""
    owners = {k: k for k in (known or owners_from(rows))}
    for key, row in index.items():
        sub = row.get("owner") or (next(iter(owners)) if len(owners) == 1 else None)
        env = result.subs.get(sub, {}).get("env")
        if env and env != "unknown":
            row["environment"] = env
    assessment.apply(result, index, owners, review, TITLES[net.provider])
    facts.capture(result, index, owners, review)
    # Networks in the map need their prefixes even when the hub label is unknown.
    seen = {(l["source"], l["target"], l["kind"]) for l in links}
    def link(a, b, kind):
        if a in index and b in index:
            x, y = index[a]["id"], index[b]["id"]
            key = (min(x, y), max(x, y), kind) if kind == "peering" else (x, y, kind)
            if x != y and key not in seen and (y, x, kind) not in seen:
                seen.add(key)
                links.append(dict(source=key[0], target=key[1], kind=kind))
    for p in net.peerings:
        if lo(p.get("state")) in ("active", "connected"):
            link(p["vnet"], p["remote_id"], "peering")
    for a in net.attachments:
        link(a["network"], a["hub"], "attachment")
    for e in net.endpoints:
        if e.get("network"):
            link(e["id"], e["network"], "attachment")
    if not result.vnets:
        review.append(dict(table="Coverage", name="Network review", category="No networks",
                           count=1, detail="No VPC network was returned. Check the scope and read permissions."))
        return
    hubs = len(result.hubs)
    review.append(dict(table="Coverage", name="Network review", category=net.provider.upper() if net.provider == "aws" else "Google Cloud",
                       count=len(result.vnets), detail=f"{hubs} hub(s), {len(result.peerings)} peering/attachment record(s), "
                       f"{len(result.exposure)} exposure record(s), {len(result.findings)} finding(s)"))


def record_coverage(review, checks):
    """Keep network query coverage separate from the non-overlapping inventory checks."""
    for check in checks:
        if "error" in check:
            review.append(dict(table="Coverage", name="Network · "+check["kind"], category="Partial",
                               detail="Network settings unavailable. Check scope, read permissions and service support.", count=1))
        elif check["count"]:
            review.append(dict(table="Coverage", name="Network · "+check["kind"], category="Reviewed",
                               count=check["count"]))


def owners_from(rows):
    out = {}
    for r in rows:
        if r.get("category") in ("Account", "Project", "Subscription"):
            out[r["id"]] = dict(name=r.get("name") or r["id"], mg_path=r.get("management", ""), state=r.get("state", ""))
    return out


def review(net, rows, review_rows, links, owners=None):
    """Analyse and project one provider network model into a snapshot."""
    index = {}
    for r in rows:
        key = r.get("_key")
        if key:
            index[key] = r
    owners = owners or owners_from(rows)
    result = analyze_net(net, owners)
    project(net, result, rows, index, review_rows, links, owners)
    for r in rows:
        r.pop("_key", None)
    return result


# ---------------------------------------------------------------- AWS
AWS_TYPES = (
    "AWS::EC2::VPC", "AWS::EC2::Subnet", "AWS::EC2::RouteTable", "AWS::EC2::SecurityGroup", "AWS::EC2::NetworkInterface",
    "AWS::EC2::Instance", "AWS::EC2::VPCPeeringConnection", "AWS::EC2::TransitGateway", "AWS::EC2::TransitGatewayAttachment",
    "AWS::EC2::NatGateway", "AWS::EC2::InternetGateway", "AWS::EC2::VPNGateway", "AWS::EC2::VPNConnection", "AWS::EC2::EIP",
    "AWS::EC2::VPCEndpoint", "AWS::EC2::VPCEndpointService", "AWS::ElasticLoadBalancingV2::LoadBalancer",
    "AWS::ElasticLoadBalancingV2::Listener", "AWS::ElasticLoadBalancing::LoadBalancer", "AWS::RDS::DBInstance",
    "AWS::EKS::Cluster", "AWS::NetworkFirewall::Firewall", "AWS::S3::Bucket",
)


def aws_net(records):
    """records: dicts with owner, region, type, id, name, cfg (Config configuration or Describe item)."""
    net = Net("aws")
    by_type = defaultdict(list)
    for r in records:
        by_type[r["type"]].append(r)
    key = lambda v: lo(v)
    sg_rows = {}
    eni_ip = {}
    for r in by_type["AWS::EC2::VPC"]:
        c = r["cfg"]
        cidrs = [x for x in [g(c, "cidrBlock")] + [g(a, "cidrBlock") for a in items(g(c, "cidrBlockAssociationSet"))] if x]
        net.networks[key(r["id"])] = dict(id=key(r["id"]), name=r.get("name") or name_tag(c, r.get("tags")) or r["id"], sub=r["owner"],
                                          location=r["region"], prefixes=sorted(set(cidrs)), dns=[])
    for r in by_type["AWS::EC2::Subnet"]:
        c = r["cfg"]
        net.subnets[key(r["id"])] = dict(id=key(r["id"]), name=r.get("name") or name_tag(c, r.get("tags")) or r["id"],
                                         network=key(g(c, "vpcId")), sub=r["owner"], prefix=g(c, "cidrBlock", default=""), location=r["region"])
    for r in by_type["AWS::EC2::RouteTable"]:
        c = r["cfg"]
        routes = []
        for rt in items(g(c, "routes")):
            dest = g(rt, "destinationCidrBlock", "destinationIpv6CidrBlock") or ""
            gw = lo(g(rt, "gatewayId"))
            if g(rt, "natGatewayId"):
                kind, target = "nat", key(g(rt, "natGatewayId"))
            elif g(rt, "transitGatewayId"):
                kind, target = "tgw", key(g(rt, "transitGatewayId"))
            elif g(rt, "vpcPeeringConnectionId"):
                kind, target = "pcx", key(g(rt, "vpcPeeringConnectionId"))
            elif g(rt, "instanceId"):
                kind, target = "instance", key(g(rt, "instanceId"))
            elif g(rt, "networkInterfaceId"):
                kind, target = "eni", key(g(rt, "networkInterfaceId"))
            elif g(rt, "vpcEndpointId") or gw.startswith("vpce-"):
                kind, target = "vpce", key(g(rt, "vpcEndpointId") or gw)
            elif gw.startswith("igw-"):
                kind, target = "igw", gw
            elif gw.startswith("vgw-"):
                kind, target = "vgw", gw
            elif gw == "local":
                kind, target = "local", "local"
            else:
                kind, target = "other", gw or lo(g(rt, "egressOnlyInternetGatewayId", "carrierGatewayId", "localGatewayId"))
            routes.append(dict(dest=dest, kind=kind, target=target, state=g(rt, "state", default="")))
        assoc = items(g(c, "associations"))
        net.route_tables[key(r["id"])] = dict(id=key(r["id"]), network=key(g(c, "vpcId")), sub=r["owner"],
                                              subnets={key(g(a, "subnetId")) for a in assoc if g(a, "subnetId")},
                                              main=any(g(a, "main") is True for a in assoc), routes=routes)
    for r in by_type["AWS::EC2::SecurityGroup"]:
        c = r["cfg"]
        gid = key(r["id"])
        name = g(c, "groupName") or r.get("name") or r["id"]
        net.groups[gid] = dict(id=gid, name=name, sub=r["owner"], network=key(g(c, "vpcId")))
        for direction, field in (("Inbound", "ipPermissions"), ("Outbound", "ipPermissionsEgress")):
            for i, perm in enumerate(items(g(c, field))):
                sources = []
                for x in items(g(perm, "ipv4Ranges", "ipRanges")):
                    sources.append(g(x, "cidrIp") if isinstance(x, dict) else str(x))
                for x in items(g(perm, "ipv6Ranges")):
                    sources.append(g(x, "cidrIpv6") if isinstance(x, dict) else str(x))
                for x in items(g(perm, "userIdGroupPairs")):
                    sources.append("sg:" + str(g(x, "groupId") or ""))
                for x in items(g(perm, "prefixListIds")):
                    sources.append("pl:" + str(g(x, "prefixListId") or ""))
                proto = str(g(perm, "ipProtocol", default="-1"))
                net.rules.append(dict(group=gid, group_name=name, sub=r["owner"], network=key(g(c, "vpcId")), direction=direction,
                                      access="Allow", protocol="all" if proto == "-1" else proto,
                                      ports=to_range(proto, g(perm, "fromPort"), g(perm, "toPort")),
                                      sources=[s for s in sources if s] if direction == "Inbound" else ["(group members)"],
                                      dests=[s for s in sources if s] if direction == "Outbound" else [], priority=None,
                                      name=f"{direction.lower()}-{i + 1} {'all' if proto == '-1' else proto} "
                                           f"{fmt_ranges(to_range(proto, g(perm, 'fromPort'), g(perm, 'toPort')))}"))
    eips = {}
    for r in by_type["AWS::EC2::EIP"]:
        c = r["cfg"]
        eips[lo(g(c, "networkInterfaceId"))] = g(c, "publicIp")
    instances = {}
    for r in by_type["AWS::EC2::Instance"]:
        c = r["cfg"]
        st = g(c, "state")
        state = lo(g(st, "name") if isinstance(st, dict) else st)
        if state in ("terminated", "shutting-down"):
            continue
        instances[key(r["id"])] = r
    seen_instance = set()
    for r in by_type["AWS::EC2::NetworkInterface"]:
        c = r["cfg"]
        itype = lo(g(c, "interfaceType")) or "interface"
        managed = g(c, "requesterManaged") is True
        att = g(c, "attachment") or {}
        inst = key(g(att, "instanceId"))
        assoc = g(c, "association") or {}
        pub = g(assoc, "publicIp") or eips.get(key(r["id"]), "")
        desc = str(g(c, "description") or "")
        groups = [key(g(x, "groupId")) for x in items(g(c, "groups"))]
        workload = (itype in ("interface", "efa", "trunk", "branch") and not managed) or itype == "lambda"
        ip = g(c, "privateIpAddress", default="")
        eni_ip[key(r["id"])] = ip
        label = instances.get(inst, {}).get("name") or name_tag(instances.get(inst, {}).get("cfg", {})) or inst or desc or r["id"]
        if inst:
            seen_instance.add(inst)
        net.compute.append(dict(id=inst if inst in instances else key(r["id"]), eni=key(r["id"]), instance=inst, name=label, sub=r["owner"],
                                subnet=key(g(c, "subnetId")), network=key(g(c, "vpcId")), ip=ip, public_ip=pub, groups=groups,
                                workload=workload, kind=itype, type_label="EC2 instance" if inst else f"Network interface ({itype})"))
    for iid, r in instances.items():
        if iid in seen_instance:
            continue
        c = r["cfg"]
        net.compute.append(dict(id=iid, instance=iid, name=r.get("name") or name_tag(c, r.get("tags")) or r["id"], sub=r["owner"],
                                subnet=key(g(c, "subnetId")), network=key(g(c, "vpcId")), ip=g(c, "privateIpAddress", default=""),
                                public_ip=g(c, "publicIpAddress", default=""), workload=True, kind="instance", type_label="EC2 instance",
                                groups=[key(g(x, "groupId")) for x in items(g(c, "securityGroups"))]))
    # Peering connections: one record per readable side.
    peer_pairs=set()
    for r in by_type["AWS::EC2::VPCPeeringConnection"]:
        c = r["cfg"]
        req, acc = g(c, "requesterVpcInfo") or {}, g(c, "accepterVpcInfo") or {}
        st = g(c, "status")
        state = g(st, "code") if isinstance(st, dict) else st
        a, b = key(g(req, "vpcId")), key(g(acc, "vpcId"))
        ao, bo = str(g(req, "ownerId") or ""), str(g(acc, "ownerId") or "")
        name = r.get("name") or name_tag(c, r.get("tags")) or r["id"]
        for local, remote, lo_, ro, info in ((a, b, ao, bo, acc), (b, a, bo, ao, req)):
            if local in net.networks and remote and (local,remote) not in peer_pairs:
                peer_pairs.add((local,remote))
                net.peerings.append(dict(id=f"{local}|{remote}", name=name, vnet=local, sub=net.networks[local]["sub"], remote_id=remote,
                                         remote_sub=ro, remote_name=remote, state=state or "Unknown",
                                         remote_prefixes=[g(info, "cidrBlock")] if g(info, "cidrBlock") else []))
    for r in by_type["AWS::EC2::TransitGateway"]:
        c = r["cfg"]
        tid = key(g(c, "transitGatewayId", "id") or r["id"])
        net.hubs[tid] = dict(id=tid, name=r.get("name") or name_tag(c, r.get("tags")) or tid, sub=str(g(c, "ownerId") or r["owner"]),
                             location=r["region"], kind="Transit Gateway", prefixes=[x for x in items(g(g(c, "options") or {}, "transitGatewayCidrBlocks")) if x])
    for r in by_type["AWS::EC2::TransitGatewayAttachment"]:
        c = r["cfg"]
        tid = key(g(c, "transitGatewayId"))
        rtype = lo(g(c, "resourceType")) or "vpc"
        vpc = key(g(c, "vpcId") or (g(c, "resourceId") if rtype == "vpc" else ""))
        if tid and tid not in net.hubs:
            net.hubs[tid] = dict(id=tid, name=tid, sub=str(g(c, "transitGatewayOwnerId") or ""), location=r["region"],
                                 kind="Transit Gateway", prefixes=[])
        if rtype == "vpc" and vpc:
            net.attachments.append(dict(id=key(r["id"]), hub=tid, network=vpc, sub=r["owner"], kind="vpc",
                                        state=g(c, "state", default="available"), owner=str(g(c, "transitGatewayOwnerId") or "")))
        elif tid:
            net.attachments.append(dict(id=key(r["id"]), hub=tid, network="", sub=r["owner"], kind=rtype, state=g(c, "state", default="")))
    for r in by_type["AWS::EC2::NatGateway"]:
        c = r["cfg"]
        addrs = items(g(c, "natGatewayAddresses"))
        ip = next((g(a, "publicIp") for a in addrs if g(a, "publicIp")), "")
        net.gateways.append(dict(id=key(r["id"]), name=r.get("name") or name_tag(c, r.get("tags")) or r["id"], kind="NAT gateway",
                                 network=key(g(c, "vpcId")), sub=r["owner"], location=r["region"], ip=ip,
                                 detail=f"{g(c, 'connectivityType') or 'public'} {ip}".strip()))
    for r in by_type["AWS::EC2::InternetGateway"]:
        c = r["cfg"]
        for a in items(g(c, "attachments")):
            net.gateways.append(dict(id=key(r["id"]), name=r.get("name") or name_tag(c, r.get("tags")) or r["id"], kind="Internet gateway",
                                     network=key(g(a, "vpcId")), sub=r["owner"], location=r["region"], detail=g(a, "state", default="")))
    for r in by_type["AWS::EC2::VPNGateway"]:
        c = r["cfg"]
        for a in items(g(c, "vpcAttachments")):
            if lo(g(a, "state")) in ("attached", "attaching"):
                net.gateways.append(dict(id=key(r["id"]), name=r.get("name") or name_tag(c, r.get("tags")) or r["id"], kind="VPN gateway",
                                         network=key(g(a, "vpcId")), sub=r["owner"], location=r["region"],
                                         detail=f"ASN {g(c, 'amazonSideAsn') or ''}".strip()))
    for r in by_type["AWS::EC2::VPNConnection"]:
        c = r["cfg"]
        tgw = key(g(c, "transitGatewayId"))
        if tgw:
            net.attachments.append(dict(id=key(r["id"]), hub=tgw, network="", sub=r["owner"], kind="vpn", state=g(c, "state", default="")))
            net.gateways.append(dict(id=key(r["id"]), name=r.get("name") or name_tag(c, r.get("tags")) or r["id"], kind="VPN connection",
                                     network="", hub=tgw, sub=r["owner"], location=r["region"], detail=f"to {tgw}"))
    for r in by_type["AWS::NetworkFirewall::Firewall"]:
        c = r["cfg"]
        net.gateways.append(dict(id=key(r["id"]), name=r.get("name") or g(c, "firewallName", "FirewallName") or r["id"], kind="Network Firewall",
                                 network=key(g(c, "vpcId", "VpcId")), sub=r["owner"], location=r["region"], detail="AWS Network Firewall"))
    eni_owner = {c["eni"]: c for c in net.compute if c.get("eni")}
    for r in by_type["AWS::EC2::EIP"]:
        c = r["cfg"]
        eni = key(g(c, "networkInterfaceId"))
        inst = key(g(c, "instanceId"))
        holder = eni_owner.get(eni, {})
        infra = holder.get("kind") in ("nat_gateway", "network_load_balancer", "gateway_load_balancer")
        net.addresses.append(dict(id=key(r["id"]), name=r.get("name") or g(c, "publicIp") or r["id"], sub=r["owner"], ip=g(c, "publicIp", default=""),
                                  attached_kind=("Instance" if inst else holder.get("type_label", "Network interface")) if (eni or inst or g(c, "associationId")) else "",
                                  attached_id=inst or eni or key(g(c, "associationId")), attached_name=holder.get("name", ""), infra=infra))
    services = {}
    for r in by_type["AWS::EC2::VPCEndpointService"]:
        c = r["cfg"]
        sname = lo(g(c, "serviceName"))
        if sname:
            services[sname] = r["owner"]
    for r in by_type["AWS::EC2::VPCEndpoint"]:
        c = r["cfg"]
        etype = lo(g(c, "vpcEndpointType")) or "interface"
        sname = lo(g(c, "serviceName"))
        aws_managed = sname.startswith("com.amazonaws.") and not sname.startswith("com.amazonaws.vpce.")
        if etype == "gateway" or aws_managed:
            continue
        owner = services.get(sname, "")
        net.endpoints.append(dict(id=key(r["id"]), name=r.get("name") or name_tag(c, r.get("tags")) or r["id"], sub=r["owner"],
                                  network=key(g(c, "vpcId")), service=sname, target_sub=owner, target_name=sname,
                                  status=g(c, "state", default=""), kind=f"{etype} endpoint", external=not owner))
    listeners = defaultdict(list)
    for r in by_type["AWS::ElasticLoadBalancingV2::Listener"]:
        c = r["cfg"]
        arn = lo(g(c, "loadBalancerArn"))
        try:
            listeners[arn].append(int(g(c, "port")))
        except (TypeError, ValueError):
            pass
    for r in by_type["AWS::ElasticLoadBalancingV2::LoadBalancer"]:
        c = r["cfg"]
        arn = lo(g(c, "loadBalancerArn") or r["id"])
        kind = lo(g(c, "type")) or "application"
        if kind == "gateway":
            continue
        net.lbs.append(dict(id=key(r["id"]), name=g(c, "loadBalancerName") or r.get("name") or leaf(r["id"]), sub=r["owner"],
                            network=key(g(c, "vpcId")), public=lo(g(c, "scheme")) == "internet-facing", entry=g(c, "dNSName", "dnsName", default=""),
                            ports=listeners.get(arn, []), groups=[key(x) for x in items(g(c, "securityGroups"))],
                            kind=f"{kind.title()} Load Balancer", protection="Security groups" if g(c, "securityGroups") else "No security group (NLB)",
                            detail=f"{len(listeners.get(arn, []))} listener(s)" if listeners.get(arn) else "Listeners not recorded"))
    for r in by_type["AWS::ElasticLoadBalancing::LoadBalancer"]:
        c = r["cfg"]
        ports = []
        for d in items(g(c, "listenerDescriptions")):
            try:
                ports.append(int(g(g(d, "listener") or {}, "loadBalancerPort")))
            except (TypeError, ValueError):
                pass
        net.lbs.append(dict(id=key(r["id"]), name=g(c, "loadBalancerName") or r.get("name") or r["id"], sub=r["owner"],
                            network=key(g(c, "vpcid", "vpcId")), public=lo(g(c, "scheme")) == "internet-facing", entry=g(c, "dnsname", "dNSName", default=""),
                            ports=ports, groups=[key(x) for x in items(g(c, "securityGroups"))], kind="Classic Load Balancer"))
    inbound=defaultdict(list)
    for rule in net.rules:
        if rule["direction"]=="Inbound" and any(lo(s) in INTERNET for s in rule["sources"]):
            inbound[rule.get("group")].append(rule["ports"])
    for r in by_type["AWS::RDS::DBInstance"]:
        c = r["cfg"]
        public = g(c, "publiclyAccessible") is True
        ep = g(c, "endpoint") or {}
        port = g(ep, "port")
        sgs = [key(g(x, "vpcSecurityGroupId")) for x in items(g(c, "vpcSecurityGroups"))]
        open_all = False
        if public:
            open_all = any(port is None or (str(port).isdigit() and covers(ports,int(port)))
                           for gid in sgs for ports in inbound.get(gid,()))
        access = "public-all" if public and open_all else "public-restricted" if public else "private"
        name = g(c, "dBInstanceIdentifier", "dbInstanceIdentifier") or r.get("name") or r["id"]
        net.services.append(dict(id=key(r["id"]), name=name, sub=r["owner"], type="AWS::RDS::DBInstance", label="RDS database",
                                 access=access, entry=g(ep, "address", default=""), ports=str(port or ""),
                                 factor="paas_public_all_sensitive" if access == "public-all" else "paas_public_restricted" if public else "",
                                 code="EXP-004" if access == "public-all" else "", detail=f"{g(c, 'engine') or ''} publiclyAccessible={public}",
                                 evidence=f"{name}: publiclyAccessible and security group open to the internet on {port}",
                                 protection="Security groups: " + ", ".join(sgs) if sgs else "No security group"))
    for r in by_type["AWS::EKS::Cluster"]:
        c = r["cfg"]
        vpc = g(c, "resourcesVpcConfig") or {}
        public = g(vpc, "endpointPublicAccess") is not False
        cidrs = [x for x in items(g(vpc, "publicAccessCidrs")) if x]
        everyone = public and (not cidrs or any(x in INTERNET for x in cidrs))
        name = g(c, "name") or r.get("name") or r["id"]
        net.services.append(dict(id=key(r["id"]), name=name, sub=r["owner"], type="AWS::EKS::Cluster", label="EKS cluster",
                                 access="public-all" if everyone else "public-restricted" if public else "private",
                                 entry=g(c, "endpoint", default=""), mechanism="Kubernetes API public" if public else "",
                                 factor="aks_public_no_ranges" if everyone else "aks_public_ranges" if public else "",
                                 code="EXP-005" if everyone else "", category="paas",
                                 detail=("public access CIDRs: " + ", ".join(cidrs)) if cidrs else "public endpoint" if public else "private endpoint",
                                 evidence=f"{name}: API endpoint public to " + (", ".join(cidrs) or "0.0.0.0/0")))
    for r in by_type["AWS::S3::Bucket"]:
        c = r["cfg"]
        block = g(c, "publicAccessBlockConfiguration")
        keys = ("blockPublicAcls", "ignorePublicAcls", "blockPublicPolicy", "restrictPublicBuckets")
        if isinstance(block, dict) and all(isinstance(g(block, k), bool) for k in keys) and not all(g(block, k) for k in keys):
            name = r.get("name") or r["id"]
            net.services.append(dict(id=key(r["id"]), name=name, sub=r["owner"], type="AWS::S3::Bucket", label="S3 bucket",
                                     access="public-rules-unknown", factor="paas_public_rules_unknown", code="EXP-009", confidence="Medium",
                                     detail="Bucket-level block incomplete; account-level block and bucket policy not evaluated",
                                     evidence=f"{name}: " + ", ".join(k for k in keys if not g(block, k)) + " disabled at bucket level"))
    # ENI IPs for NVA next hops reference instances too.
    for cmp in net.compute:
        if not cmp.get("ip") and cmp.get("eni"):
            cmp["ip"] = eni_ip.get(cmp["eni"], "")
    if not by_type["AWS::EC2::RouteTable"]:
        net.notes.append(("Egress", "Route tables not recorded", "Egress cannot be classified without route tables.", 1))
    if not by_type["AWS::EC2::SecurityGroup"]:
        net.notes.append(("Security rules", "Security groups not recorded", "Reachable ports cannot be evaluated.", 1))
    return net


def local_owner(net, account_id, key):
    """Region snapshots key the owner as '<account>.<region>'; map raw account IDs in references to it."""
    for p in net.peerings:
        if p.get("remote_sub") == account_id:
            p["remote_sub"] = key
    for a in net.attachments:
        if a.get("owner") == account_id:
            a["owner"] = key
    for h in net.hubs.values():
        if h.get("sub") == account_id:
            h["sub"] = key
    for e in net.endpoints:
        if e.get("target_sub") == account_id:
            e["target_sub"] = key


def config_row_id(owner, region, rtype, rid):
    uid = json.dumps([owner, region, rtype, rid])
    return "config:" + hashlib.sha256(uid.encode()).hexdigest()


def aws_config(api, flags, aggregator, owners, progress=print):
    """Network records from an AWS Config aggregator, one advanced query per resource type."""
    records, checks = [], []
    for rtype in AWS_TYPES:
        progress(f"Reading AWS Config network records · {rtype}")
        # Do not request customer gateway configuration or tunnel options.
        columns = "configuration.transitGatewayId, configuration.state" if rtype=="AWS::EC2::VPNConnection" else "configuration"
        expression = (f"SELECT accountId, awsRegion, resourceType, resourceId, resourceName, tags, {columns} "
                      f"WHERE resourceType = '{rtype}'")
        try:
            data = api.run("aws", ["configservice", "select-aggregate-resource-config",
                                   "--configuration-aggregator-name", api.check(aggregator),
                                   "--expression", expression, "--query", "Results", "--max-items", "100001", *flags])
            if not isinstance(data,list) or len(data)>100000:
                raise ValueError("Incomplete AWS Config response")
        except (ValueError, OSError):  # one unsupported type must not stop the read
            checks.append(dict(kind=rtype, error="Unavailable"))
            continue
        n = 0
        for raw in data or []:
            try:
                item = json.loads(raw) if isinstance(raw, str) else raw
            except ValueError:
                continue
            if not isinstance(item,dict) or item.get("resourceType")!=rtype or not item.get("resourceId"):
                continue
            owner = str(item.get("accountId") or "")
            if owner not in owners:
                continue
            cfg = item.get("configuration") or {}
            if isinstance(cfg, str):
                try:
                    cfg = json.loads(cfg)
                except ValueError:
                    cfg = {}
            if not isinstance(cfg,dict):
                continue
            records.append(dict(owner=owner, region=item.get("awsRegion") or "", region_raw=item.get("awsRegion"),
                                type=item["resourceType"], id=item["resourceId"],
                                name=item.get("resourceName") or "", cfg=cfg, tags=item.get("tags")))
            n += 1
        checks.append(dict(kind=rtype, count=n))
    return records, checks


def camel(v):
    """EC2 Describe (PascalCase) -> Config-style camelCase keys."""
    if isinstance(v, dict):
        return {(k[:1].lower() + k[1:]) if isinstance(k, str) else k: camel(x) for k, x in v.items()}
    if isinstance(v, list):
        return [camel(x) for x in v]
    return v


AWS_DESCRIBE = (
    # (type, service, operation, result path, id field)
    ("AWS::EC2::VPC", "ec2", "describe-vpcs", "Vpcs", "VpcId"),
    ("AWS::EC2::Subnet", "ec2", "describe-subnets", "Subnets", "SubnetId"),
    ("AWS::EC2::RouteTable", "ec2", "describe-route-tables", "RouteTables", "RouteTableId"),
    ("AWS::EC2::SecurityGroup", "ec2", "describe-security-groups", "SecurityGroups", "GroupId"),
    ("AWS::EC2::NetworkInterface", "ec2", "describe-network-interfaces", "NetworkInterfaces", "NetworkInterfaceId"),
    ("AWS::EC2::Instance", "ec2", "describe-instances", "Reservations[].Instances[]", "InstanceId"),
    ("AWS::EC2::VPCPeeringConnection", "ec2", "describe-vpc-peering-connections", "VpcPeeringConnections", "VpcPeeringConnectionId"),
    ("AWS::EC2::TransitGateway", "ec2", "describe-transit-gateways", "TransitGateways", "TransitGatewayId"),
    ("AWS::EC2::TransitGatewayAttachment", "ec2", "describe-transit-gateway-attachments", "TransitGatewayAttachments", "TransitGatewayAttachmentId"),
    ("AWS::EC2::NatGateway", "ec2", "describe-nat-gateways", "NatGateways", "NatGatewayId"),
    ("AWS::EC2::InternetGateway", "ec2", "describe-internet-gateways", "InternetGateways", "InternetGatewayId"),
    ("AWS::EC2::VPNGateway", "ec2", "describe-vpn-gateways", "VpnGateways", "VpnGatewayId"),
    ("AWS::EC2::VPNConnection", "ec2", "describe-vpn-connections", "VpnConnections[].{VpnConnectionId:VpnConnectionId,TransitGatewayId:TransitGatewayId,State:State,Tags:Tags}", "VpnConnectionId"),
    ("AWS::EC2::EIP", "ec2", "describe-addresses", "Addresses", "AllocationId"),
    ("AWS::EC2::VPCEndpoint", "ec2", "describe-vpc-endpoints", "VpcEndpoints", "VpcEndpointId"),
    ("AWS::EC2::VPCEndpointService", "ec2", "describe-vpc-endpoint-service-configurations", "ServiceConfigurations", "ServiceId"),
    ("AWS::ElasticLoadBalancingV2::LoadBalancer", "elbv2", "describe-load-balancers", "LoadBalancers", "LoadBalancerArn"),
    ("AWS::ElasticLoadBalancing::LoadBalancer", "elb", "describe-load-balancers", "LoadBalancerDescriptions", "LoadBalancerName"),
    ("AWS::RDS::DBInstance", "rds", "describe-db-instances", "DBInstances", "DBInstanceArn"),
)


def aws_describe(api, flags, owner, region, progress=print):
    """Network records for one account and region from the Describe APIs."""
    records, checks = [], []
    for rtype, service, op, path, idf in AWS_DESCRIBE:
        progress(f"Reading {service} {op.replace('describe-', '').replace('-', ' ')}")
        try:
            data = api.run("aws", [service, op, "--query", path, *flags])
            if not isinstance(data, list):
                raise ValueError("Unexpected response")
        except (ValueError,OSError):
            checks.append(dict(kind=rtype, error="Unavailable. Check regional read access."))
            continue
        for item in data:
            if not isinstance(item, dict) or not item.get(idf):
                continue
            cfg = camel(item)
            # Describe uses the same shapes as Config for these fields, except a few names.
            if rtype == "AWS::EC2::TransitGatewayAttachment":
                cfg.setdefault("vpcId", cfg.get("resourceId") if lo(cfg.get("resourceType")) == "vpc" else "")
            if rtype == "AWS::ElasticLoadBalancing::LoadBalancer":
                cfg.setdefault("vpcid", cfg.get("vPCId") or cfg.get("vpcId"))
                cfg.setdefault("dnsname", cfg.get("dNSName"))
            records.append(dict(owner=owner, region=region, type=rtype, id=str(item[idf]),
                                name=name_tag(cfg, cfg.get("tags")) or "", cfg=cfg, tags=cfg.get("tags")))
        checks.append(dict(kind=rtype, count=sum(1 for r in records if r["type"] == rtype)))
    lbs = [r for r in records if r["type"] == "AWS::ElasticLoadBalancingV2::LoadBalancer"]
    incomplete=len(lbs)>200
    for r in lbs[:200]:
        try:
            data = api.run("aws", ["elbv2", "describe-listeners", "--load-balancer-arn", r["id"], "--query", "Listeners", *flags])
            if not isinstance(data,list):
                raise ValueError("Unexpected response")
        except (ValueError,OSError):
            incomplete=True
            continue
        for item in data:
            if isinstance(item, dict) and item.get("ListenerArn"):
                records.append(dict(owner=owner, region=region, type="AWS::ElasticLoadBalancingV2::Listener", id=item["ListenerArn"],
                                    name="", cfg=camel(item), tags=None))
    if incomplete:
        checks.append(dict(kind="Load balancer listeners",error="Some listeners were not read."))
    return records, checks


ROW_TYPES_AWS = {"AWS::EC2::VPC", "AWS::EC2::Subnet", "AWS::EC2::Instance", "AWS::EC2::SecurityGroup", "AWS::EC2::TransitGateway",
                 "AWS::EC2::EIP", "AWS::EC2::NatGateway", "AWS::EC2::InternetGateway", "AWS::EC2::VPNGateway", "AWS::EC2::VPNConnection",
                 "AWS::EC2::VPCEndpoint", "AWS::EC2::VPCPeeringConnection", "AWS::ElasticLoadBalancingV2::LoadBalancer",
                 "AWS::ElasticLoadBalancing::LoadBalancer", "AWS::RDS::DBInstance", "AWS::EKS::Cluster", "AWS::NetworkFirewall::Firewall",
                 "AWS::S3::Bucket"}


def display_name(rec):
    """Describe output carries names in type-specific fields rather than a Name tag."""
    c = rec.get("cfg") or {}
    return str(g(c, "loadBalancerName", "dBInstanceIdentifier", "groupName", "transitGatewayId", "publicIp", "name") or "")


def aws_index(records, rows, row_id, make_row):
    """Join normalized keys to snapshot rows, adding rows for reviewed network objects not yet listed."""
    by_id = {r["id"]: r for r in rows}
    for rec in records:
        if rec["type"] not in ROW_TYPES_AWS:
            continue
        rid = row_id(rec)
        row = by_id.get(rid)
        if row is None:
            if not rec.get("name"):
                rec = dict(rec, name=display_name(rec))
            row = make_row(rec, rid)
            if row is None:
                continue
            rows.append(row)
            by_id[rid] = row
        row["_key"] = lo(rec["id"])
        if rec["type"]=="AWS::EC2::Subnet":
            row["category"]="Subnet"
        elif rec["type"]=="AWS::EC2::EIP":
            row["category"]="Public IP"
        elif rec["type"]=="AWS::EC2::VPCEndpoint":
            row["category"]="Private endpoint"
        if rec["type"] == "AWS::EC2::TransitGateway":
            row["_key"] = lo(g(rec["cfg"], "transitGatewayId") or rec["id"])


# ---------------------------------------------------------------- Google Cloud
GCP_TYPES = (
    "cloudresourcemanager.googleapis.com/Project", "compute.googleapis.com/Project", "compute.googleapis.com/Network",
    "compute.googleapis.com/Subnetwork", "compute.googleapis.com/Firewall", "compute.googleapis.com/Route",
    "compute.googleapis.com/Router", "compute.googleapis.com/Address", "compute.googleapis.com/GlobalAddress",
    "compute.googleapis.com/ForwardingRule", "compute.googleapis.com/GlobalForwardingRule", "compute.googleapis.com/Instance",
    "compute.googleapis.com/VpnGateway", "compute.googleapis.com/TargetVpnGateway", "compute.googleapis.com/InterconnectAttachment",
    "compute.googleapis.com/ServiceAttachment", "sqladmin.googleapis.com/Instance", "container.googleapis.com/Cluster",
    "run.googleapis.com/Service", "networkconnectivity.googleapis.com/Hub", "networkconnectivity.googleapis.com/Spoke",
)


def gcp_net(assets):
    """assets: Cloud Asset Inventory records with name, assetType, ancestors and resource.data."""
    net = Net("gcp")
    by_type = defaultdict(list)
    pid_to_owner, hosts = {}, set()
    for a in assets:
        by_type[a.get("assetType")].append(a)
    def owner(a):
        anc = a.get("ancestors") or []
        return anc[0] if anc and str(anc[0]).startswith("projects/") else ""
    def data(a):
        return (a.get("resource") or {}).get("data") or {}
    for a in by_type["cloudresourcemanager.googleapis.com/Project"]:
        d = data(a)
        if d.get("projectId") and d.get("projectNumber"):
            pid_to_owner[lo(d["projectId"])] = "projects/" + str(d["projectNumber"])
    for a in by_type["compute.googleapis.com/Project"]:
        d = data(a)
        if d.get("xpnProjectStatus") == "HOST":
            hosts.add(owner(a) or pid_to_owner.get(lo(d.get("name")), ""))
    def proj_owner(url):
        pid = gproject(url)
        if pid.isdigit():
            return "projects/" + pid
        return pid_to_owner.get(pid, "projects/" + pid if pid else "")
    for a in by_type["compute.googleapis.com/Network"]:
        d, nid = data(a), lo(a["name"])
        net.networks[nid] = dict(id=nid, name=d.get("name") or leaf(nid), sub=owner(a), location="global", prefixes=[], dns=[])
        if owner(a) in hosts:
            net.hubs[nid] = dict(id=nid, name=d.get("name") or leaf(nid), sub=owner(a), location="global", kind="Shared VPC host",
                                 network=nid, prefixes=[])
        for p in d.get("peerings") or []:
            remote = gname(p.get("network"))
            net.peerings.append(dict(id=f"{nid}|{remote}", name=p.get("name", ""), vnet=nid, sub=owner(a), remote_id=remote,
                                     remote_sub=proj_owner(p.get("network")), remote_name=leaf(remote), state=p.get("state", "Unknown"),
                                     import_routes=bool(p.get("importCustomRoutes"))))
    for a in by_type["compute.googleapis.com/Subnetwork"]:
        d, sid = data(a), lo(a["name"])
        network = gname(d.get("network"))
        prefix = d.get("ipCidrRange", "")
        net.subnets[sid] = dict(id=sid, name=d.get("name") or leaf(sid), network=network, sub=owner(a), prefix=prefix,
                                location=leaf(d.get("region")))
        if network in net.networks and prefix:
            net.networks[network]["prefixes"].append(prefix)
            if net.hubs.get(network) is not None:
                net.hubs[network]["prefixes"].append(prefix)
    for v in net.networks.values():
        v["prefixes"] = sorted(set(v["prefixes"]))
    for a in by_type["compute.googleapis.com/Firewall"]:
        d = data(a)
        direction = "Inbound" if d.get("direction", "INGRESS") == "INGRESS" else "Outbound"
        for access, field in (("Allow", "allowed"), ("Deny", "denied")):
            for spec in d.get(field) or []:
                ports = gcp_ports(spec)
                proto = lo(spec.get("IPProtocol") or spec.get("ipProtocol"))
                if not ports and proto not in ("icmp", "esp", "ah", "ipip"):
                    continue
                net.rules.append(dict(group="", name=d.get("name") or leaf(a["name"]), group_name=d.get("name") or leaf(a["name"]),
                                      sub=owner(a), network=gname(d.get("network")), direction=direction, access=access,
                                      protocol=proto or "all", ports=ports, sources=list(d.get("sourceRanges") or ([] if d.get("sourceTags") else
                                      (["0.0.0.0/0"] if direction == "Inbound" and not d.get("sourceServiceAccounts") else []))) +
                                      ["tag:" + t for t in d.get("sourceTags") or []],
                                      dests=list(d.get("destinationRanges") or []), priority=int(d.get("priority", 1000)),
                                      targets=set(d.get("targetTags") or []), target_sas=set(d.get("targetServiceAccounts") or []),
                                      disabled=bool(d.get("disabled")), id=lo(a["name"])))
    for a in by_type["compute.googleapis.com/Route"]:
        d = data(a)
        nid = gname(d.get("network"))
        if d.get("nextHopGateway"):
            kind, target = ("internet" if "default-internet-gateway" in d["nextHopGateway"] else "other"), d["nextHopGateway"]
        elif d.get("nextHopInstance"):
            kind, target = "instance", gname(d["nextHopInstance"])
        elif d.get("nextHopIp"):
            kind, target = "ip", d["nextHopIp"]
        elif d.get("nextHopIlb"):
            kind, target = "ilb", gname(d["nextHopIlb"]) if "/" in str(d["nextHopIlb"]) else d["nextHopIlb"]
        elif d.get("nextHopVpnTunnel"):
            kind, target = "vpn", gname(d["nextHopVpnTunnel"])
        else:
            kind, target = "other", d.get("nextHopNetwork") or d.get("nextHopPeering") or ""
        net.routes[nid].append(dict(dest=d.get("destRange", ""), priority=int(d.get("priority", 1000)), kind=kind, target=target,
                                    tags=list(d.get("tags") or [])))
    addresses = {}
    for t in ("compute.googleapis.com/Address", "compute.googleapis.com/GlobalAddress"):
        for a in by_type[t]:
            d = data(a)
            addresses[gname(d.get("selfLink") or a["name"])] = d.get("address", "")
            if d.get("addressType", "EXTERNAL") == "EXTERNAL" and d.get("address"):
                users = d.get("users") or []
                user = users[0] if users else ""
                infra = "/routers/" in user
                net.addresses.append(dict(id=lo(a["name"]), name=d.get("name") or leaf(a["name"]), sub=owner(a), ip=d["address"],
                                          attached_kind=("Cloud NAT" if "/routers/" in user else leaf(str(user).rsplit("/", 2)[-2]) if user else ""),
                                          attached_id=gname(user) if user else "", attached_name=leaf(user), infra=bool(infra or "/routers/" in user)))
    for a in by_type["compute.googleapis.com/Router"]:
        d = data(a)
        nid, region = gname(d.get("network")), leaf(d.get("region"))
        for nat in d.get("nats") or []:
            mode = nat.get("sourceSubnetworkIpRangesToNat", "")
            subs = {gname(s.get("name")) for s in nat.get("subnetworks") or []}
            ips = [addresses.get(gname(u), "") for u in nat.get("natIps") or []]
            net.nat[nid, region].append(dict(all=mode.startswith("ALL_SUBNETWORKS"), subnets=subs, ips=[i for i in ips if i]))
        has_hybrid = any(i.get("linkedVpnTunnel") or i.get("linkedInterconnectAttachment") for i in d.get("interfaces") or [])
        if has_hybrid or d.get("bgp"):
            net.gateways.append(dict(id=lo(a["name"]), name=d.get("name") or leaf(a["name"]), kind="Cloud Router", network=nid,
                                     sub=owner(a), location=region, detail=f"ASN {(d.get('bgp') or {}).get('asn', '')}".strip()))
        if d.get("nats"):
            net.gateways.append(dict(id=lo(a["name"]) + "/nat", name=(d.get("name") or leaf(a["name"])) + " NAT", kind="NAT gateway",
                                     network=nid, sub=owner(a), location=region, ip=next((i for n in net.nat[nid, region] for i in n["ips"]), ""),
                                     detail="Cloud NAT"))
    for t, kind in (("compute.googleapis.com/VpnGateway", "Cloud VPN"), ("compute.googleapis.com/TargetVpnGateway", "Cloud VPN")):
        for a in by_type[t]:
            d = data(a)
            net.gateways.append(dict(id=lo(a["name"]), name=d.get("name") or leaf(a["name"]), kind=kind, network=gname(d.get("network")),
                                     sub=owner(a), location=leaf(d.get("region")), detail="HA VPN" if t.endswith("/VpnGateway") else "Classic VPN"))
    routers = {lo(a["name"]): gname(data(a).get("network")) for a in by_type["compute.googleapis.com/Router"]}
    for a in by_type["compute.googleapis.com/InterconnectAttachment"]:
        d = data(a)
        net.gateways.append(dict(id=lo(a["name"]), name=d.get("name") or leaf(a["name"]), kind="Interconnect attachment",
                                 network=routers.get(gname(d.get("router")), ""), sub=owner(a), location=leaf(d.get("region")),
                                 detail=f"{d.get('type', '')} {d.get('bandwidth', '')}".strip()))
    sub_net = {s: v["network"] for s, v in net.subnets.items()}
    for a in by_type["compute.googleapis.com/Instance"]:
        d = data(a)
        tags = set((d.get("tags") or {}).get("items") or [])
        sas = {s.get("email") for s in d.get("serviceAccounts") or [] if s.get("email")}
        for i, nic in enumerate(d.get("networkInterfaces") or []):
            pub = next((c.get("natIP") for c in nic.get("accessConfigs") or [] if c.get("natIP")), "")
            subnet = gname(nic.get("subnetwork"))
            network = gname(nic.get("network")) or sub_net.get(subnet, "")
            net.compute.append(dict(id=lo(a["name"]), name=d.get("name") or leaf(a["name"]), sub=owner(a), subnet=subnet, network=network,
                                    ip=nic.get("networkIP", ""), public_ip=pub, tags=tags, sas=sas, workload=True, kind="instance",
                                    type_label="VM instance", nic=i, forwarding=bool(d.get("canIpForward"))))
        # Shared VPC: a service project's VM in the host project's network counts as a spoke of that host.
    for a in by_type["compute.googleapis.com/ForwardingRule"] + by_type["compute.googleapis.com/GlobalForwardingRule"]:
        d = data(a)
        target = str(d.get("target") or "")
        scheme = d.get("loadBalancingScheme", "")
        ports = []
        if d.get("portRange"):
            lo_, _, hi_ = str(d["portRange"]).partition("-")
            try:
                lo_i, hi_i = int(lo_), int(hi_ or lo_)
                ports = [lo_i] if lo_i == hi_i else [p for p in range(lo_i, min(hi_i, lo_i + 50) + 1)]
            except ValueError:
                ports = []
        for p in d.get("ports") or []:
            try:
                ports.append(int(p))
            except ValueError:
                pass
        if "/serviceAttachments/" in target:
            tsub = proj_owner(target)
            net.endpoints.append(dict(id=lo(a["name"]), name=d.get("name") or leaf(a["name"]), sub=owner(a), network=gname(d.get("network")),
                                      service=gname(target), target_sub=tsub, target_name=leaf(target), status=d.get("pscConnectionStatus", ""),
                                      kind="Private Service Connect", ip=d.get("IPAddress", ""), external=bool(tsub and tsub not in (set(pid_to_owner.values())))))
            continue
        if target in ("all-apis", "vpc-sc") or d.get("pscConnectionId"):
            continue
        lb = dict(id=lo(a["name"]), name=d.get("name") or leaf(a["name"]), sub=owner(a), network=gname(d.get("network")),
                  public=scheme in ("EXTERNAL", "EXTERNAL_MANAGED"), entry=d.get("IPAddress", ""), ip=d.get("IPAddress", ""),
                  ports=ports, groups=[], kind=f"{'External' if scheme.startswith('EXTERNAL') else 'Internal'} load balancer ({leaf(target).split('-')[0] or 'rule'})",
                  protection="Cloud Armor / backend firewall (not evaluated)", detail=f"{d.get('IPProtocol', '')} {d.get('portRange', '')}".strip())
        net.lbs.append(lb)
    sa_owner = {}
    for a in by_type["compute.googleapis.com/ServiceAttachment"]:
        sa_owner[lo(a["name"])] = owner(a)
    for e in net.endpoints:
        if e["service"] in sa_owner:
            e["target_sub"] = sa_owner[e["service"]]
            e["external"] = False
    for a in by_type["sqladmin.googleapis.com/Instance"]:
        d = data(a)
        ipc = (d.get("settings") or {}).get("ipConfiguration") or {}
        public = bool(ipc.get("ipv4Enabled"))
        nets = [n.get("value") for n in ipc.get("authorizedNetworks") or [] if n.get("value")]
        everyone = public and any(n in INTERNET for n in nets)
        ip = next((x.get("ipAddress") for x in d.get("ipAddresses") or [] if x.get("type") == "PRIMARY"), "")
        name = d.get("name") or leaf(a["name"])
        net.services.append(dict(id=lo(a["name"]), name=name, sub=owner(a), type="sqladmin.googleapis.com/Instance", label="Cloud SQL",
                                 access="public-all" if everyone else "public-restricted" if public else "private", entry=ip,
                                 ip_rules=len(nets), factor="paas_public_all_sensitive" if everyone else "paas_public_restricted" if public else "",
                                 code="EXP-004" if everyone else "", detail=f"{d.get('databaseVersion', '')} authorized networks: " + (", ".join(nets) or "none"),
                                 evidence=f"{name}: public IP with 0.0.0.0/0 authorized"))
    for a in by_type["container.googleapis.com/Cluster"]:
        d = data(a)
        priv = d.get("privateClusterConfig") or {}
        man = d.get("masterAuthorizedNetworksConfig") or {}
        public = not priv.get("enablePrivateEndpoint")
        restricted = bool(man.get("enabled"))
        cidrs = [c.get("cidrBlock") for c in man.get("cidrBlocks") or [] if c.get("cidrBlock")]
        everyone = public and (not restricted or any(c in INTERNET for c in cidrs))
        name = d.get("name") or leaf(a["name"])
        net.services.append(dict(id=lo(a["name"]), name=name, sub=owner(a), type="container.googleapis.com/Cluster", label="GKE cluster",
                                 access="public-all" if everyone else "public-restricted" if public else "private", entry=d.get("endpoint", ""),
                                 mechanism="Kubernetes API public" if public else "", category="paas",
                                 factor="aks_public_no_ranges" if everyone else "aks_public_ranges" if public else "",
                                 code="EXP-005" if everyone else "", detail=("authorized networks: " + ", ".join(cidrs)) if restricted else "no authorized networks",
                                 evidence=f"{name}: control plane public without authorized networks"))
        subnet = gname(d.get("subnetwork")) if "/" in str(d.get("subnetwork") or "") else ""
        if subnet:
            net.compute.append(dict(id=lo(a["name"]), name=name, sub=owner(a), subnet=subnet, network=sub_net.get(subnet, ""), ip="",
                                    public_ip="", workload=True, kind="gke", type_label="GKE nodes"))
    for a in by_type["run.googleapis.com/Service"]:
        d = data(a)
        ingress = ((d.get("metadata") or {}).get("annotations") or {}).get("run.googleapis.com/ingress") or d.get("ingress", "")
        public = lo(ingress) in ("all", "ingress_traffic_all")
        name = (d.get("metadata") or {}).get("name") or d.get("name") or leaf(a["name"])
        url = (d.get("status") or {}).get("url") or d.get("uri", "")
        net.services.append(dict(id=lo(a["name"]), name=name, sub=owner(a), type="run.googleapis.com/Service", label="Cloud Run service",
                                 access="public-all" if public else "private", entry=url, mechanism="Public web app" if public else "",
                                 factor="web_public" if public else "", detail=f"ingress {ingress or 'unreported'}"))
    for a in by_type["networkconnectivity.googleapis.com/Hub"]:
        d = data(a)
        hid = lo(a["name"])
        net.hubs[hid] = dict(id=hid, name=leaf(d.get("name") or a["name"]), sub=owner(a), location="global", kind="NCC hub", prefixes=[])
    for a in by_type["networkconnectivity.googleapis.com/Spoke"]:
        d = data(a)
        # Hub names can repeat across projects. Match the full NCC resource reference.
        ref=lo(d.get("hub"))
        full="//networkconnectivity.googleapis.com/"+ref[ref.index("projects/"):] if "projects/" in ref else ""
        hub=full if full in net.hubs else ""
        vpc = gname((d.get("linkedVpcNetwork") or {}).get("uri"))
        if hub and vpc:
            net.attachments.append(dict(id=lo(a["name"]), hub=hub, network=vpc, sub=owner(a), kind="vpc", state=d.get("state", "ACTIVE")))
        elif hub and (d.get("linkedVpnTunnels") or d.get("linkedInterconnectAttachments")):
            net.attachments.append(dict(id=lo(a["name"]), hub=hub, network="", sub=owner(a),
                                        kind="vpn" if d.get("linkedVpnTunnels") else "interconnect", state=d.get("state", "")))
    # Shared VPC: count service projects attached to each host network as its spokes.
    service = defaultdict(set)
    for c in net.compute:
        v = net.networks.get(c.get("network"))
        if v and c["sub"] != v["sub"] and v["sub"] in hosts:
            service[c["network"]].add(c["sub"])
    for nid, subs in service.items():
        if nid in net.hubs:
            net.hubs[nid]["n_spokes"] = len(subs)
    if hosts:
        net.notes.append(("Shared VPC", "Service projects", "Service projects use host-project subnets; their VMs appear under the host network.",
                          sum(len(s) for s in service.values()) or 1))
    return net


def gcp_assets(api, org, progress=print):
    progress("Reading network configuration from Cloud Asset Inventory")
    try:
        data = api.run("gcp", ["asset", "list", "--organization=" + api.check(org), "--content-type=resource",
                               "--asset-types=" + ",".join(GCP_TYPES),
                               "--format=json(name,assetType,ancestors,resource.data,resource.location)", "--limit=250001", "--quiet"])
    except (ValueError,OSError):
        return [], [dict(kind="Network configuration", error="Unavailable")]
    if (not isinstance(data, list) or len(data)>250000
            or any(not isinstance(a,dict) or not a.get("name") or not a.get("assetType")
                   or not isinstance(a.get("resource") or {},dict) for a in data)):
        return [], [dict(kind="Network configuration", error="Incomplete response")]
    root="organizations/"+org
    if any(any(str(k).startswith("organizations/") and k!=root for k in a.get("ancestors") or []) for a in data):
        raise api.ReadError("Cloud Asset Inventory returned another organization.")
    return data, [dict(kind="Network configuration", count=len(data))]
