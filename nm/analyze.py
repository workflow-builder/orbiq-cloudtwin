"""Offline configuration review for ORBIQ CloudTwin."""
import hashlib
import ipaddress
import json
import re
from collections import Counter, defaultdict

# Original offline analysis passes. The adapter supplies only the approved scope.
class store:
    @staticmethod
    def raw(data, name):
        return data.get(name, [])

    read_table = raw
    has_table = staticmethod(lambda data, name: name in data)
    get_meta = staticmethod(lambda data: data.get("meta", {}))


SPECIAL_SUBNETS = {"gatewaysubnet", "azurefirewallsubnet", "azurefirewallmanagementsubnet",
                   "azurebastionsubnet", "routeserversubnet"}
SEV_RANK = {"Critical": 4, "High": 3, "Medium": 2, "Low": 1, "Info": 0, "": -1, None: -1}
EGRESS_RANK = {"direct-internet": 6, "possible-bgp": 5, "nva-unmapped": 4, "spoke-nva": 4, "other-hub-nva": 3,
               "nat-gateway": 2, "forced-tunnel": 1, "hub-nva": 0, "no-outbound": 0, "blocked": 0,
               "hub": 0, "no-workload": -1, "": -1}
INTERNET_SRC = {"*", "internet", "any", "0.0.0.0/0", "0.0.0.0", "::/0"}
PROBE_ANY_PORT = 33333

FINDINGS = {
    "NET-001": ("Spoke-to-spoke peering (bypasses the hub)", "High",
                "Route spoke-to-spoke traffic through the hub NVA/firewall, or document an approved exception."),
    "NET-002": ("Peering not connected", "Medium",
                "Re-sync or remove the broken peering (the remote side was deleted or never created)."),
    "NET-003": ("Cross-tenant peering", "High",
                "Confirm the remote tenant is approved and the peering is documented."),
    "NET-004": ("Overlapping address space", "Medium",
                "Re-address one of the VNets; overlapping ranges break routing through the hub."),
    "NET-005": ("Gateway in a spoke (shadow VPN / on-prem path)", "High",
                "Confirm the gateway is approved; on-prem connectivity should terminate in the hub."),
    "NET-006": ("Workload subnet egresses directly to the internet", "High",
                "Add a 0.0.0.0/0 UDR to the hub NVA/firewall (or confirm BGP forced tunnelling)."),
    "NET-007": ("Egress through another region's NVA", "Low",
                "Check that cross-region egress is intended (latency, data residency)."),
    "NET-008": ("Workload subnet without NSG", "Medium", "Attach an NSG to the subnet."),
    "EXP-001": ("NSG allows Internet to a management port", "Critical",
                "Remove the rule or restrict the source; use Bastion or just-in-time access for management."),
    "EXP-002": ("NSG allows Internet to any port", "High", "Restrict destination ports and source ranges."),
    "EXP-003": ("VM with a public IP", "High",
                "Remove the public IP; publish through App Gateway / Front Door or manage through Bastion."),
    "EXP-004": ("PaaS service open to all networks", "High",
                "Disable public network access or set the firewall default action to Deny; use private endpoints."),
    "EXP-005": ("AKS API server public without authorized IP ranges", "High",
                "Enable a private cluster or set authorized IP ranges."),
    "EXP-006": ("App Gateway public listener without WAF in Prevention mode", "High",
                "Enable WAF (v2) in Prevention mode with a WAF policy."),
    "EXP-007": ("Orphaned public IP", "Low", "Delete the unused public IP."),
    "EXP-008": ("Private endpoint not approved, or connected to another tenant", "Medium",
                "Review the connection; reject unknown cross-tenant connections."),
    "EXP-009": ("Storage account allows anonymous blob access", "High", "Set allowBlobPublicAccess = false."),
    "EXP-010": ("Load balancer exposes a management port", "High",
                "Remove the inbound NAT / load-balancing rule for the management port."),
    "LOG-001": ("Gateway or secret-holding resource without diagnostic settings", "Medium",
                "Send resource logs to the central Log Analytics workspace."),
}

EXP004_TYPES = {"microsoft.keyvault/vaults", "microsoft.storage/storageaccounts", "microsoft.sql/servers",
                "microsoft.documentdb/databaseaccounts", "microsoft.containerregistry/registries",
                "microsoft.servicebus/namespaces", "microsoft.eventhub/namespaces",
                "microsoft.cognitiveservices/accounts", "microsoft.search/searchservices",
                "microsoft.appconfiguration/configurationstores", "microsoft.eventgrid/topics",
                "microsoft.eventgrid/domains", "microsoft.signalrservice/signalr",
                "microsoft.machinelearningservices/workspaces"}
LOG_TYPES = {"microsoft.network/applicationgateways", "microsoft.network/azurefirewalls",
             "microsoft.network/frontdoors", "microsoft.cdn/profiles", "microsoft.apimanagement/service",
             "microsoft.keyvault/vaults", "microsoft.network/virtualnetworkgateways", "microsoft.network/bastionhosts"}

TYPE_LABEL = {
    "microsoft.keyvault/vaults": "Key Vault", "microsoft.storage/storageaccounts": "Storage",
    "microsoft.sql/servers": "SQL server", "microsoft.dbforpostgresql/flexibleservers": "PostgreSQL flex",
    "microsoft.dbforpostgresql/servers": "PostgreSQL", "microsoft.dbformysql/flexibleservers": "MySQL flex",
    "microsoft.documentdb/databaseaccounts": "Cosmos DB", "microsoft.servicebus/namespaces": "Service Bus",
    "microsoft.eventhub/namespaces": "Event Hubs", "microsoft.containerregistry/registries": "Container Registry",
    "microsoft.web/sites": "App Service", "microsoft.apimanagement/service": "API Management",
    "microsoft.containerservice/managedclusters": "AKS", "microsoft.cognitiveservices/accounts": "Cognitive/OpenAI",
    "microsoft.search/searchservices": "AI Search", "microsoft.cache/redis": "Redis",
    "microsoft.datafactory/factories": "Data Factory", "microsoft.synapse/workspaces": "Synapse",
    "microsoft.databricks/workspaces": "Databricks", "microsoft.appconfiguration/configurationstores": "App Configuration",
    "microsoft.eventgrid/topics": "Event Grid topic", "microsoft.eventgrid/domains": "Event Grid domain",
    "microsoft.signalrservice/signalr": "SignalR", "microsoft.machinelearningservices/workspaces": "ML workspace",
    "microsoft.app/managedenvironments": "Container Apps env", "microsoft.operationalinsights/workspaces": "Log Analytics",
    "microsoft.network/applicationgateways": "Application Gateway", "microsoft.network/azurefirewalls": "Azure Firewall",
    "microsoft.network/frontdoors": "Front Door (classic)", "microsoft.cdn/profiles": "Front Door / CDN profile",
    "microsoft.network/virtualnetworkgateways": "VNet gateway", "microsoft.network/bastionhosts": "Bastion",
    "microsoft.app/containerapps": "Container App", "microsoft.containerinstance/containergroups": "Container Instance",
    "microsoft.web/staticsites": "Static Web App", "microsoft.sql/managedinstances": "SQL Managed Instance",
    "microsoft.appplatform/spring": "Spring Apps", "microsoft.devices/iothubs": "IoT Hub",
    "microsoft.kusto/clusters": "Data Explorer", "microsoft.batch/batchaccounts": "Batch",
    "microsoft.signalrservice/webpubsub": "Web PubSub", "microsoft.eventgrid/namespaces": "Event Grid namespace",
    "microsoft.dashboard/grafana": "Managed Grafana", "microsoft.purview/accounts": "Purview",
    "microsoft.hdinsight/clusters": "HDInsight",
}


# ---------------------------------------------------------------- helpers
def lo(x):
    return (x or "").lower()


def sub_of(rid):
    p = lo(rid).split("/")
    return p[2] if len(p) > 2 and p[1] == "subscriptions" else ""


def name_of(rid):
    return (rid or "").rstrip("/").split("/")[-1]


def rg_of(rid):
    p = (rid or "").split("/")
    return p[4] if len(p) > 4 else ""


def vnet_of_subnet(sid):
    return lo(sid).split("/subnets/")[0] if "/subnets/" in lo(sid) else ""


def type_of(rid):
    """'/subscriptions/x/resourceGroups/y/providers/Microsoft.KeyVault/vaults/z' -> 'microsoft.keyvault/vaults'"""
    p = lo(rid).split("/providers/")
    if len(p) < 2:
        return ""
    segs = p[-1].split("/")
    if len(segs) < 3:
        return ""
    return "/".join([segs[0]] + segs[1::2][: (len(segs) - 1) // 2])


def net(prefix):
    try:
        n = ipaddress.ip_network(prefix, strict=False)
        return n if n.version == 4 else None
    except (ValueError, TypeError):
        return None


def props(x):
    return (x or {}).get("properties") or {}


def port_ranges(rule):
    rngs = rule.get("destinationPortRanges") or [rule.get("destinationPortRange") or "*"]
    out = []
    for r in rngs:
        r = str(r).strip()
        if r in ("*", "", "Any"):
            out.append((0, 65535))
        elif "-" in r:
            a, b = r.split("-", 1)
            try:
                out.append((int(a), int(b)))
            except ValueError:
                pass
        else:
            try:
                out.append((int(r), int(r)))
            except ValueError:
                pass
    return out


def src_internet(rule):
    srcs = rule.get("sourceAddressPrefixes") or [rule.get("sourceAddressPrefix") or ""]
    return any(lo(s) in INTERNET_SRC for s in srcs)


def fid(code, key):
    return code + ":" + hashlib.sha1(key.encode()).hexdigest()[:12]


# ---------------------------------------------------------------- analysis
class Analysis:
    def __init__(self, con, cfg, log=print):
        self.con, self.cfg, self.log = con, cfg, log
        self.meta = store.get_meta(con)
        self.findings = []
        self.coverage = []
        self.mgmt_ports = {int(k): v for k, v in cfg["mgmt_ports"].items()}
        self.check_ports = sorted(set(self.mgmt_ports) | {80, 443, PROBE_ANY_PORT})

    # ---- findings / coverage
    def finding(self, code, resource, sub, evidence, key=None, severity=None, confidence="High", name=None):
        title, sev, rec = FINDINGS[code]
        s = self.subs.get(sub, {})
        self.findings.append({
            "fid": fid(code, key or resource), "code": code, "title": title, "severity": severity or sev,
            "confidence": confidence, "resource": resource, "resource_name": name or name_of(resource),
            "sub": sub, "sub_name": s.get("name", sub), "mg_path": s.get("mg_path", ""), "env": s.get("env", ""),
            "evidence": evidence, "recommendation": rec, "first_seen": None, "new": None})

    def cov(self, area, item, detail, count=1):
        self.coverage.append({"area": area, "item": item, "detail": detail, "count": count})

    # ---- 1. hierarchy
    def hierarchy(self):
        raw_mgs = store.raw(self.con, "mgs")
        by = {m["name"]: m for m in raw_mgs}
        # Resource Graph lists only the MGs the account can read; every subscription's ancestor chain names the rest
        # (up to the Tenant Root Group), so rebuild the full hierarchy from the chains.
        for s in store.raw(self.con, "subs"):
            chain = s.get("chain") or []
            if isinstance(chain, str):
                chain = json.loads(chain or "[]")
            for i, c in enumerate(chain):
                n = c.get("name")
                if n and n not in by:
                    parent = chain[i + 1].get("name") if i + 1 < len(chain) else ""
                    by[n] = {"name": n, "displayName": c.get("displayName") or n, "parent": parent}
        raw_mgs = list(by.values())

        def path(n):
            names, seen = [], set()
            while n in by and n not in seen:
                seen.add(n)
                names.append(by[n].get("displayName") or n)
                n = by[n].get("parent")
            return list(reversed(names))

        self.mgs = [{"id": m["name"], "name": m.get("displayName") or m["name"], "parent": m.get("parent") or "",
                     "path": " / ".join(path(m["name"]))} for m in raw_mgs]
        raw_subs = store.raw(self.con, "subs")
        self.home_tenant = lo(Counter(lo(s.get("tenantId")) for s in raw_subs).most_common(1)[0][0]) if raw_subs else ""
        self.subs = {}
        for s in raw_subs:
            sid = lo(s["subscriptionId"])
            chain = s.get("chain") or []
            mgp = " / ".join(reversed([c.get("displayName") or c.get("name") or "" for c in chain]))
            env, src = self.infer_env(s.get("name") or "", s.get("tags") or {}, mgp)
            self.subs[sid] = {"sub": sid, "name": s.get("name") or sid, "state": s.get("state"),
                              "tenant": lo(s.get("tenantId")), "mg": chain[0].get("name") if chain else "",
                              "mg_name": chain[0].get("displayName") if chain else "", "mg_path": mgp,
                              "mg_chain": [c.get("name") for c in chain], "env": env, "env_src": src}
        self.tenants = {d["sub"]: lo(d.get("tenant")) for d in store.raw(self.con, "tenants")}

    def infer_env(self, name, tags, mgpath):
        return infer_environment(name, tags, mgpath, self.cfg["environment_tokens"])

    def tenant_of(self, sub):
        if sub in self.subs:
            return self.subs[sub]["tenant"]
        return self.tenants.get(sub) or ""

    # ---- 2. topology
    def topology(self):
        self.vnets = {}
        for v in store.raw(self.con, "vnets"):
            vid = lo(v["id"])
            self.vnets[vid] = {"id": vid, "name": v["name"], "sub": lo(v["subscriptionId"]), "rg": v.get("resourceGroup"),
                               "location": v.get("location"), "prefixes": v.get("prefixes") or [],
                               "dns": v.get("dns") or [], "peerings_raw": v.get("peerings") or [],
                               "ddos": bool(v.get("ddos"))}
        self.infra = defaultdict(list)
        for r in store.raw(self.con, "infra"):
            self.infra[r["type"]].append(r)
        self.gw_vnet, self.fw_vnet, self.fw_ip = {}, {}, {}
        for g in self.infra["microsoft.network/virtualnetworkgateways"]:
            ipc = (props(g).get("ipConfigurations") or [{}])[0]
            self.gw_vnet[lo(g["id"])] = vnet_of_subnet(props(ipc).get("subnet", {}).get("id"))
        for f in self.infra["microsoft.network/azurefirewalls"]:
            ipc = (props(f).get("ipConfigurations") or [{}])[0]
            vid = vnet_of_subnet(props(ipc).get("subnet", {}).get("id"))
            self.fw_vnet[lo(f["id"])] = vid
            ip = props(ipc).get("privateIPAddress") or ((props(f).get("hubIPAddresses") or {}).get("privateIPAddress"))
            if ip:
                self.fw_ip[ip] = (lo(f["id"]), vid)
        gw_vnets, fw_vnets = set(self.gw_vnet.values()), set(self.fw_vnet.values())

        ref = Counter()
        ref_spokes = defaultdict(list)
        hub_space = defaultdict(set)
        hub_gws = defaultdict(set)
        for v in self.vnets.values():
            for p in v["peerings_raw"]:
                pp = props(p)
                rid = lo((pp.get("remoteVirtualNetwork") or {}).get("id"))
                if not rid:
                    continue
                ref[rid] += 1
                ref_spokes[rid].append(v["id"])
                for pre in ((pp.get("remoteAddressSpace") or pp.get("remoteVirtualNetworkAddressSpace") or {})
                            .get("addressPrefixes") or []):
                    hub_space[rid].add(pre)
                for g in pp.get("remoteGateways") or []:
                    hub_gws[rid].add(lo(g.get("id")))

        self.hubs = {}
        for rid, n in ref.items():
            readable = rid in self.vnets
            if readable:
                is_hub = n >= 5 or (rid in gw_vnets and n >= 2) or (rid in fw_vnets and n >= 1)
            else:
                is_hub = n >= 5
            if not is_hub:
                continue
            locs = Counter(self.vnets[s]["location"] for s in ref_spokes[rid] if s in self.vnets)
            v = self.vnets.get(rid)
            gws = hub_gws[rid] | {g for g, vn in self.gw_vnet.items() if vn == rid}
            self.hubs[rid] = {"id": rid, "name": v["name"] if v else name_of(rid), "sub": sub_of(rid),
                              "readable": readable, "prefixes": sorted(v["prefixes"] if v else hub_space[rid]),
                              "gateways": sorted(gws),
                              "location": v["location"] if v else (locs.most_common(1)[0][0] if locs else ""),
                              "n_spokes": n, "tenant": self.tenant_of(sub_of(rid)) or self.home_tenant}
        fam = defaultdict(int)
        for h in self.hubs.values():
            fam[h["sub"]] += h["n_spokes"]
        letters = {s: chr(65 + i) for i, (s, _) in enumerate(sorted(fam.items(), key=lambda x: -x[1]))}
        for h in self.hubs.values():
            h["family"] = f"Family {letters[h['sub']]} ({h['sub'][:8]})"
            h["er"] = any("/virtualnetworkgateways/" in g for g in h["gateways"])
            if not h["readable"]:
                self.cov("Hub", h["name"], f"Inferred from {h['n_spokes']} spoke peerings; hub subscription "
                         f"{h['sub']} not readable (NVA/firewall rules unknown)")

        for v in self.vnets.values():
            hubs = [lo(props(p).get("remoteVirtualNetwork", {}).get("id")) for p in v["peerings_raw"]]
            hubs = [h for h in hubs if h in self.hubs]
            v["n_peerings"] = len(v["peerings_raw"])
            v["use_remote_gw"] = any(props(p).get("useRemoteGateways") for p in v["peerings_raw"])
            if v["id"] in self.hubs:
                v["role"], v["hub"] = "hub", v["id"]
            elif hubs:
                v["role"], v["hub"] = "spoke", hubs[0]
            elif v["peerings_raw"]:
                v["role"], v["hub"] = "peered-no-hub", ""
            else:
                v["role"], v["hub"] = "isolated", ""

        self.peerings = []
        seen_pairs = set()
        for v in self.vnets.values():
            for p in v["peerings_raw"]:
                pp = props(p)
                rid = lo((pp.get("remoteVirtualNetwork") or {}).get("id"))
                rsub = sub_of(rid)
                rten = self.tenant_of(rsub)
                remote = self.vnets.get(rid)
                if v["role"] == "hub":
                    cls = "hub-hub" if rid in self.hubs else "hub-spoke"
                elif rid in self.hubs:
                    cls = "spoke-hub"
                elif remote:
                    cls = "spoke-spoke"
                else:
                    cls = "spoke-external"
                flags = []
                if cls in ("spoke-spoke", "spoke-external"):
                    flags.append("hub-bypass")
                cross_tenant = bool(rten) and rten != self.home_tenant
                if cross_tenant:
                    flags.append("cross-tenant")
                state = pp.get("peeringState") or ""
                if state != "Connected":
                    flags.append("not-connected")
                if not remote and rid not in self.hubs:
                    flags.append("remote-unreadable")
                row = {"id": lo(p.get("id")), "name": p.get("name"), "vnet": v["id"], "vnet_name": v["name"],
                       "sub": v["sub"], "remote_id": rid, "remote_name": name_of(rid), "remote_sub": rsub,
                       "remote_tenant": rten or "unknown", "remote_readable": bool(remote), "state": state,
                       "sync": pp.get("peeringSyncLevel"), "gw_transit": bool(pp.get("allowGatewayTransit")),
                       "use_remote_gw": bool(pp.get("useRemoteGateways")), "fwd": bool(pp.get("allowForwardedTraffic")),
                       "vnet_access": bool(pp.get("allowVirtualNetworkAccess")),
                       "remote_prefixes": ", ".join((pp.get("remoteAddressSpace") or {}).get("addressPrefixes") or []),
                       "cls": cls, "flags": ", ".join(flags)}
                self.peerings.append(row)
                pair = tuple(sorted([v["id"], rid]))
                if "hub-bypass" in flags and pair not in seen_pairs:
                    seen_pairs.add(pair)
                    self.finding("NET-001", v["id"], v["sub"], f"{v['name']} <-> {name_of(rid)} ({cls}, state {state})",
                                 key="|".join(pair), name=v["name"])
                if cross_tenant:
                    self.finding("NET-003", v["id"], v["sub"], f"{v['name']} -> {name_of(rid)} in tenant {rten}",
                                 key=row["id"], name=v["name"])
                if state != "Connected":
                    self.finding("NET-002", v["id"], v["sub"],
                                 f"{p.get('name')}: state {state}, sync {pp.get('peeringSyncLevel')}",
                                 key=row["id"], name=v["name"])
        unread = {p["remote_id"] for p in self.peerings if "remote-unreadable" in p["flags"]}
        if unread:
            self.cov("Peering", "Unreadable remote VNets (not hubs)",
                     ", ".join(sorted(name_of(r) for r in unread))[:500], len(unread))
        xt = {p["remote_tenant"] for p in self.peerings if "cross-tenant" in p["flags"]}
        if xt:
            self.cov("Peering", "Cross-tenant remotes", "Remote side visible only as an ID: " + ", ".join(sorted(xt)), len(xt))

        self.gateways = []
        for t in ("microsoft.network/virtualnetworkgateways", "microsoft.network/azurefirewalls",
                  "microsoft.network/bastionhosts", "microsoft.network/natgateways",
                  "microsoft.network/expressroutecircuits", "microsoft.network/connections",
                  "microsoft.network/virtualhubs", "microsoft.network/virtualwans",
                  "microsoft.network/networkvirtualappliances", "microsoft.network/localnetworkgateways"):
            for g in self.infra[t]:
                gid = lo(g["id"])
                pp = props(g)
                vid = self.gw_vnet.get(gid) or self.fw_vnet.get(gid) or vnet_of_subnet(
                    props((pp.get("ipConfigurations") or [{}])[0]).get("subnet", {}).get("id"))
                v = self.vnets.get(vid, {})
                role = v.get("role", "")
                kind = t.split("/")[-1]
                detail = pp.get("gatewayType") or (pp.get("serviceProviderProperties") or {}).get("serviceProviderName") or ""
                if kind == "connections":
                    peer = pp.get("localNetworkGateway2") or pp.get("peer") or {}
                    detail = f"{pp.get('connectionType')} -> {name_of(peer.get('id'))}"
                if kind == "localnetworkgateways":
                    detail = ", ".join((pp.get("localNetworkAddressSpace") or {}).get("addressPrefixes") or [])[:120]
                sku = g.get("sku")
                self.gateways.append({"id": gid, "name": g["name"], "kind": kind, "sub": lo(g["subscriptionId"]),
                                      "location": g.get("location"), "vnet": vid, "vnet_name": v.get("name", ""),
                                      "vnet_role": role, "detail": detail,
                                      "sku": sku.get("name") if isinstance(sku, dict) else sku,
                                      "in_spoke": role in ("spoke", "isolated", "peered-no-hub")})
                if kind == "virtualnetworkgateways" and role in ("spoke", "isolated", "peered-no-hub"):
                    self.finding("NET-005", gid, lo(g["subscriptionId"]),
                                 f"{detail} gateway {g['name']} in {role} VNet {v.get('name', vid)}")

    # ---- 3. routes / NVA / egress
    def egress(self):
        self.rts = {}
        for rt in store.raw(self.con, "routetables"):
            d = None
            for r in rt.get("routes") or []:
                rp = props(r)
                if rp.get("addressPrefix") == "0.0.0.0/0":
                    d = (rp.get("nextHopType") or "", rp.get("nextHopIpAddress") or "")
            self.rts[lo(rt["id"])] = {"default": d, "disableBgp": bool(rt.get("disableBgp")), "name": rt["name"],
                                      "nroutes": len(rt.get("routes") or [])}
        self.subnets = {}
        for s in store.raw(self.con, "subnets"):
            sid = lo(s["id"])
            if not sid:
                continue
            nip, npe = s.get("nip") or 0, s.get("npe") or 0
            special = lo(s.get("name")) in SPECIAL_SUBNETS
            dele = s.get("delegations") or []
            self.subnets[sid] = {"id": sid, "vnet": lo(s["vnetId"]), "sub": lo(s["subscriptionId"]), "name": s["name"],
                                 "prefix": s.get("prefix"), "nsg": lo(s.get("nsg")), "rt": lo(s.get("rt")),
                                 "nat": lo(s.get("nat")), "nip": nip, "npe": npe,
                                 "delegation": ", ".join(props(d).get("serviceName", "") for d in dele),
                                 "default_outbound": s.get("defaultOutbound"),
                                 "special": special, "workload": (not special) and (nip > npe or bool(dele))}

        hub_nets = [(net(p), hid) for hid, h in self.hubs.items() for p in h["prefixes"] if net(p)]
        vnet_nets = [(net(p), vid) for vid, v in self.vnets.items() for p in v["prefixes"] if net(p)]
        fwd_nics = {}
        for n in store.raw(self.con, "nics"):
            if n.get("fwd"):
                for c in n.get("ipcs") or []:
                    ip = props(c).get("privateIPAddress")
                    if ip:
                        fwd_nics[ip] = lo(n["id"])
        ip_use = defaultdict(lambda: {"rts": set(), "subnets": 0, "hubs": Counter()})
        for sn in self.subnets.values():
            rt = self.rts.get(sn["rt"])
            if rt and rt["default"] and lo(rt["default"][0]) == "virtualappliance":
                u = ip_use[rt["default"][1]]
                u["rts"].add(sn["rt"])
                u["subnets"] += 1
                hub = self.vnets.get(sn["vnet"], {}).get("hub")
                if hub:
                    u["hubs"][hub] += 1
        self.nva = {}
        for ip, u in ip_use.items():
            try:
                a = ipaddress.ip_address(ip)
            except ValueError:
                a = None
            hub, method, conf = "", "", "Low"
            if a:
                for n_, hid in hub_nets:
                    if a in n_:
                        hub, method, conf = hid, "IP inside hub address space (from peering)", "High"
                        break
            if not hub and ip in self.fw_ip:
                _, vid = self.fw_ip[ip]
                if vid in self.hubs:
                    hub, method, conf = vid, "Azure Firewall private IP", "High"
                else:
                    method, conf = f"Azure Firewall in non-hub VNet {self.vnets.get(vid, {}).get('name', vid)}", "High"
            if not hub and not method and a:
                for n_, vid in vnet_nets:
                    if a in n_:
                        if vid in self.hubs:
                            hub, method, conf = vid, "IP inside readable hub VNet", "High"
                        else:
                            method, conf = f"NVA inside spoke VNet {self.vnets[vid]['name']}", "High"
                        break
            if not hub and not method and u["hubs"]:
                h, c = u["hubs"].most_common(1)[0]
                tot = sum(u["hubs"].values())
                hub, method = h, f"majority of spokes using it ({c}/{tot})"
                conf = "Medium" if c / tot >= 0.8 else "Low"
            hh = self.hubs.get(hub, {})
            self.nva[ip] = {"ip": ip, "hub": hub, "hub_name": hh.get("name", ""), "family": hh.get("family", ""),
                            "region": hh.get("location", ""), "method": method or "unmapped", "confidence": conf,
                            "n_route_tables": len(u["rts"]), "n_subnets": u["subnets"], "nic": fwd_nics.get(ip, ""),
                            "spoke_nva": method.startswith("NVA inside spoke") or method.startswith("Azure Firewall in non-hub")}

        for sn in self.subnets.values():
            v = self.vnets.get(sn["vnet"], {})
            rt = self.rts.get(sn["rt"])
            d = rt["default"] if rt else None
            eg, ip = "", ""
            if v.get("role") == "hub":
                eg = "hub"
            elif not sn["workload"]:
                eg = "no-workload"
            elif d:
                t, ip = lo(d[0]), d[1]
                if t == "virtualappliance":
                    m = self.nva.get(ip, {})
                    if m.get("spoke_nva"):
                        eg = "spoke-nva"
                    elif not m.get("hub"):
                        eg = "nva-unmapped"
                    elif m["hub"] == v.get("hub"):
                        eg = "hub-nva"
                    else:
                        eg = "other-hub-nva"
                elif t == "internet":
                    eg = "direct-internet"
                elif t == "virtualnetworkgateway":
                    eg = "forced-tunnel"
                else:
                    eg = "blocked"
            elif sn["nat"]:
                eg = "nat-gateway"
            elif sn["default_outbound"] is False:
                eg = "no-outbound"
            elif v.get("use_remote_gw") and not (rt and rt["disableBgp"]):
                eg = "possible-bgp"
            else:
                eg = "direct-internet"
            sn["egress"], sn["egress_ip"] = eg, ip
            sn["egress_hub"] = self.nva.get(ip, {}).get("hub_name", "") if ip else ""
            sn["explicit_internet"] = bool(d and lo(d[0]) == "internet")

        by_vnet = defaultdict(list)
        for s in self.subnets.values():
            by_vnet[s["vnet"]].append(s)
        for v in self.vnets.values():
            sns = by_vnet.get(v["id"], [])
            v["n_subnets"] = len(sns)
            wl = [s for s in sns if s["workload"]]
            v["n_workload_subnets"] = len(wl)
            no_nsg = [s for s in wl if not s["nsg"]]
            v["n_subnets_no_nsg"] = len(no_nsg)
            c = Counter(s["egress"] for s in wl)
            v["egress_detail"] = ", ".join(f"{k}:{n}" for k, n in c.most_common())
            v["egress"] = "hub" if v["role"] == "hub" else (max(c, key=lambda k: EGRESS_RANK.get(k, 0)) if c else "no-workload")
            env = self.subs.get(v["sub"], {}).get("env", "")
            direct = [s for s in wl if s["egress"] == "direct-internet"]
            if direct and v["role"] != "hub":
                explicit = any(s["explicit_internet"] for s in direct)
                self.finding("NET-006", v["id"], v["sub"],
                             f"{len(direct)} workload subnet(s): " + ", ".join(s["name"] for s in direct[:8]) +
                             (" (explicit 0.0.0.0/0 -> Internet route)" if explicit else " (no UDR: system default route)"),
                             severity="High" if env in ("prd", "pprd") else "Medium", name=v["name"])
            other = [s for s in wl if s["egress"] == "other-hub-nva"]
            if other:
                self.finding("NET-007", v["id"], v["sub"],
                             f"Peered to {self.hubs.get(v['hub'], {}).get('name')}, but default route -> "
                             f"{other[0]['egress_ip']} ({other[0]['egress_hub']})", name=v["name"])
            if no_nsg:
                self.finding("NET-008", v["id"], v["sub"], ", ".join(s["name"] for s in no_nsg[:10]), name=v["name"])

    # ---- 4. overlaps
    def overlaps(self):
        groups = defaultdict(list)
        for v in self.vnets.values():
            g = v["hub"] or ("peer:" + v["id"])
            for p in v["prefixes"]:
                n_ = net(p)
                if n_:
                    groups[g].append((n_, v["id"]))
        for hid, h in self.hubs.items():
            if not h["readable"]:
                for p in h["prefixes"]:
                    n_ = net(p)
                    if n_:
                        groups[hid].append((n_, hid))
        for p in self.peerings:
            if p["cls"] == "spoke-spoke" and p["remote_id"] in self.vnets:
                for vid in (p["vnet"], p["remote_id"]):
                    for pre in self.vnets[vid]["prefixes"]:
                        n_ = net(pre)
                        if n_:
                            groups["pair:" + p["vnet"]].append((n_, vid))
        seen = set()
        for g, items in groups.items():
            items.sort(key=lambda x: (int(x[0].network_address), x[0].prefixlen))
            active = []
            for n_, owner in items:
                active = [(a, o) for a, o in active if int(a.broadcast_address) >= int(n_.network_address)]
                for a, o in active:
                    if o != owner:
                        pair = tuple(sorted([o, owner]))
                        if pair in seen:
                            continue
                        seen.add(pair)
                        va = self.vnets.get(pair[0]) or self.hubs.get(pair[0], {})
                        vb = self.vnets.get(pair[1]) or self.hubs.get(pair[1], {})
                        self.finding("NET-004", pair[0], va.get("sub", sub_of(pair[0])),
                                     f"{va.get('name')} {a} overlaps {vb.get('name')} {n_} (same hub / peering domain)",
                                     key="|".join(pair), name=va.get("name"))
                active.append((n_, owner))

    # ---- 5. NSGs
    def nsgs(self):
        self.nsg = {}
        self.nsg_rules = []
        mg = self.mgmt_ports
        for n in store.raw(self.con, "nsgs"):
            nid = lo(n["id"])
            rules = []
            for r in n.get("rules") or []:
                rp = dict(props(r))
                rp["name"] = r.get("name")
                rules.append(rp)
            inbound = sorted([r for r in rules if lo(r.get("direction")) == "inbound"], key=lambda r: r.get("priority", 9999))
            subnets = [lo(s.get("id")) for s in n.get("subnets") or []]
            entry = {"id": nid, "name": n["name"], "sub": lo(n["subscriptionId"]), "subnets": subnets,
                     "nnic": n.get("nnic") or 0, "open": {p: self._first_match(inbound, p) for p in self.check_ports}}
            self.nsg[nid] = entry
            parts = ([f"{len(subnets)} subnet(s)"] if subnets else []) + ([f"{entry['nnic']} NIC(s)"] if entry["nnic"] else [])
            attached = ", ".join(parts) or "unattached"
            for r in rules:
                flag = ""
                if lo(r.get("direction")) == "inbound" and lo(r.get("access")) == "allow" and src_internet(r):
                    rngs = port_ranges(r)
                    hit = sorted({f"{p}/{mg[p]}" for p in mg for a, b in rngs if a <= p <= b})
                    wide = any(b - a >= 1000 for a, b in rngs)
                    flag = "internet-any" if wide else ("internet-mgmt" if hit else "internet-port")
                    if hit and not wide:
                        flag += " (" + ", ".join(hit) + ")"
                srcs = r.get("sourceAddressPrefixes") or [r.get("sourceAddressPrefix") or ""]
                dsts = r.get("destinationAddressPrefixes") or [r.get("destinationAddressPrefix") or ""]
                self.nsg_rules.append({
                    "nsg": nid, "nsg_name": n["name"], "sub": entry["sub"], "attached": attached,
                    "rule": r.get("name"), "direction": r.get("direction"), "access": r.get("access"),
                    "priority": r.get("priority"), "protocol": r.get("protocol"),
                    "source": ", ".join(x for x in srcs if x) or ("ASG" if r.get("sourceApplicationSecurityGroups") else ""),
                    "destination": ", ".join(x for x in dsts if x) or ("ASG" if r.get("destinationApplicationSecurityGroups") else ""),
                    "ports": ", ".join(r.get("destinationPortRanges") or [str(r.get("destinationPortRange") or "")]),
                    "flag": flag})

    def _first_match(self, inbound, port):
        """Effective result for traffic from the Internet to `port`: (allowed, rule name, wide)."""
        for r in inbound:
            if lo(r.get("protocol")) not in ("*", "tcp", "udp", "any"):
                continue
            if not src_internet(r):
                continue
            rngs = port_ranges(r)
            if any(a <= port <= b for a, b in rngs):
                return (lo(r.get("access")) == "allow", r.get("name"), any(b - a >= 1000 for a, b in rngs))
        return (False, "DenyAllInBound (default)", False)

    def nsg_open(self, nsg_ids):
        """Ports open from Internet through subnet NSG + NIC NSG. No NSG at all = everything open."""
        nsgs = [self.nsg[i] for i in nsg_ids if i and i in self.nsg]
        if not nsgs:
            return {p: True for p in self.check_ports}, ["no NSG"]
        return ({p: all(n["open"][p][0] for n in nsgs) for p in self.check_ports}, [n["name"] for n in nsgs])

    # ---- 6. exposure
    def score(self, base, env):
        return round(base * (self.cfg["prod_multiplier"] if env == "prd" else 1))

    def rating(self, s):
        r = self.cfg["ratings"]
        return "Critical" if s >= r["Critical"] else "High" if s >= r["High"] else "Medium" if s >= r["Medium"] else "Low"

    def expose(self, rid, name, rtype, sub, mechanism, entry, ports, protection, base, confidence, detail, code="",
               category="network"):
        env = self.subs.get(sub, {}).get("env", "")
        sc = self.score(base, env)
        self.exposure.append({"id": lo(rid), "key": lo(rid) + "|" + ("paas" if category == "paas" else mechanism), "name": name, "type": rtype,
                              "category": category, "sub": sub, "sub_name": self.subs.get(sub, {}).get("name", sub),
                              "rg": rg_of(rid), "env": env, "mechanism": mechanism, "entry": entry, "ports": ports,
                              "protection": protection, "score": sc, "rating": self.rating(sc),
                              "confidence": confidence, "detail": detail, "code": code})

    def exposure_pass(self):
        c = self.cfg
        self.exposure = []
        deep = defaultdict(dict)
        for d in store.read_table(self.con, "raw_deep"):
            deep[d["id"]][d["kind"]] = (d["status"], json.loads(d["data"]) if d["data"] else None)
        self.deep = deep
        self.deep_ran = store.has_table(self.con, "raw_deep")
        nics = {lo(n["id"]): n for n in store.raw(self.con, "nics")}
        lbs = {lo(l["id"]): l for l in store.raw(self.con, "lbs")}
        agws = {lo(a["id"]): a for a in store.raw(self.con, "appgws")}
        wafpol = {lo(w["id"]): props(w) for w in self.infra["microsoft.network/applicationgatewaywebapplicationfirewallpolicies"]}
        self.pips = []
        public_lb, public_agw = defaultdict(list), defaultdict(list)
        nsg_public = set()
        for p in store.raw(self.con, "pips"):
            conf = lo(p.get("ipconf"))
            pid = lo(p["id"])
            sub = lo(p["subscriptionId"])
            kind, owner = "orphan", ""
            if "/networkinterfaces/" in conf:
                owner = conf.split("/ipconfigurations/")[0]
                kind = "vm" if lo(nics.get(owner, {}).get("vm")) else "nic"
            elif "/loadbalancers/" in conf:
                owner, kind = conf.split("/frontendipconfigurations/")[0], "load-balancer"
            elif "/applicationgateways/" in conf:
                owner, kind = conf.split("/frontendipconfigurations/")[0], "app-gateway"
            elif "/azurefirewalls/" in conf:
                owner, kind = conf.split("/azurefirewallipconfigurations/")[0], "firewall"
            elif "/virtualnetworkgateways/" in conf:
                owner, kind = conf.split("/ipconfigurations/")[0], "vnet-gateway"
            elif "/bastionhosts/" in conf:
                owner, kind = conf.split("/bastionhostipconfigurations/")[0], "bastion"
            elif p.get("nat"):
                owner, kind = lo(p["nat"]), "nat-gateway"
            elif conf:
                owner, kind = conf, "other:" + type_of(conf)
            self.pips.append({"id": pid, "name": p["name"], "sub": sub, "ip": p.get("ip"), "sku": p.get("sku"),
                              "alloc": p.get("alloc"), "attached_kind": kind, "attached_id": owner,
                              "attached_name": name_of(owner) if owner else "", "fqdn": p.get("fqdn"),
                              "ddos": p.get("ddos"), "location": p.get("location")})
            entry = p.get("ip") or p.get("fqdn") or ""
            if kind == "vm":
                n = nics[owner]
                sn_ids = [lo(props(ci).get("subnet", {}).get("id")) for ci in n.get("ipcs") or []]
                chain = [self.subnets.get(s, {}).get("nsg") for s in sn_ids] + [lo(n.get("nsg"))]
                opened, names = self.nsg_open(chain)
                nsg_public.update(x for x in chain if x)
                mg_open = [f"{pt}/{self.mgmt_ports[pt]}" for pt in self.mgmt_ports if opened.get(pt)]
                any_open = opened.get(PROBE_ANY_PORT)
                base = c["vm_public_ip"] + (c["mgmt_port_open"] if mg_open else 0) + (c["any_port_open"] if any_open else 0)
                ports = "ANY" if any_open else ", ".join(mg_open + [str(x) for x in (80, 443) if opened.get(x)])
                vm = lo(n.get("vm"))
                self.expose(vm, name_of(vm), "Virtual machine", sub, "VM public IP", entry, ports,
                            "NSG: " + ", ".join(names), base, "High",
                            f"NIC {n['name']}; open from Internet: {ports or 'none (NSG denies)'}", "EXP-003")
                self.finding("EXP-003", vm, sub, f"{p.get('ip')} on {n['name']}; open from Internet: {ports or 'none'}",
                             severity="Critical" if mg_open else "High")
            elif kind == "load-balancer":
                public_lb[owner].append(p)
            elif kind == "app-gateway":
                public_agw[owner].append(p)
            elif kind == "orphan":
                self.expose(pid, p["name"], "Public IP", sub, "Orphaned public IP", entry, "", "not attached",
                            c["orphan_public_ip"], "High", "Allocated but unattached", "EXP-007")
                self.finding("EXP-007", pid, sub, f"{p.get('ip') or 'no address'} ({p.get('sku')})")
            elif kind in ("firewall", "vnet-gateway", "bastion", "nat-gateway"):
                self.expose(owner, name_of(owner), kind, sub, "Infrastructure public IP", entry, "",
                            "platform service", c["infra_public_ip"], "High", f"{kind} {name_of(owner)}")
            elif kind == "nic":
                self.expose(owner, name_of(owner), "Network interface", sub, "NIC public IP (no VM)", entry, "",
                            "NSG: " + (nics.get(owner, {}).get("nsg") and name_of(nics[owner]["nsg"]) or "none on NIC"),
                            10, "Medium", "Public IP on a NIC not attached to a VM")
            else:
                self.expose(owner or pid, name_of(owner or pid), kind, sub, "Public IP (other)", entry, "",
                            "unknown", 10, "Low", conf)
        self.nsg_public = nsg_public

        for lid, ps in public_lb.items():
            l = lbs.get(lid, {})
            sub = sub_of(lid)
            ports = set()
            for r in (l.get("rules") or []) + (l.get("natrules") or []):
                fp = props(r).get("frontendPort")
                if fp:
                    ports.add(int(fp))
            for r in l.get("natpools") or []:
                rp = props(r)
                if rp.get("frontendPortRangeStart") is not None:
                    ports.add(int(rp["frontendPortRangeStart"]))
            mg_hit = sorted(f"{pt}/{self.mgmt_ports[pt]}" for pt in ports if pt in self.mgmt_ports)
            base = c["lb_public"] + (c["lb_mgmt_port"] if mg_hit else 0)
            aks = (l.get("name") or "").lower() in ("kubernetes", "kubernetes-internal")
            self.expose(lid, l.get("name", name_of(lid)), "Load balancer", sub, "Public load balancer",
                        ", ".join(x.get("ip") or "" for x in ps), ", ".join(str(x) for x in sorted(ports)[:20]),
                        "backend NSG not evaluated", base, "Medium",
                        ("AKS service load balancer; " if aks else "") + f"{len(ps)} public frontend(s)",
                        "EXP-010" if mg_hit else "")
            if mg_hit:
                self.finding("EXP-010", lid, sub, f"Frontend ports {', '.join(mg_hit)}", confidence="Medium")

        self.agw_info = {}
        for aid, a in agws.items():
            sub = sub_of(aid)
            fes = {lo(f.get("id")): bool(props(f).get("publicIPAddress")) for f in a.get("fe") or []}
            ports = {lo(p.get("id")): props(p).get("port") for p in a.get("ports") or []}
            pub_listeners, hosts, lports = [], set(), set()
            for li in a.get("listeners") or []:
                lp = props(li)
                is_pub = fes.get(lo((lp.get("frontendIPConfiguration") or {}).get("id")), False)
                if lp.get("hostName"):
                    hosts.add(lp["hostName"])
                for h in lp.get("hostNames") or []:
                    hosts.add(h)
                if is_pub:
                    pub_listeners.append(li)
                    lports.add(ports.get(lo((lp.get("frontendPort") or {}).get("id"))))
            tier = lo((a.get("sku") or {}).get("tier"))
            mode = "none"
            if "waf" in tier:
                wc = a.get("waf") or {}
                pol = wafpol.get(lo(a.get("policy")))
                if pol:
                    ps_ = pol.get("policySettings") or {}
                    mode = (ps_.get("mode") or "Detection") if lo(ps_.get("state")) == "enabled" else "disabled"
                elif wc:
                    mode = (wc.get("firewallMode") or "Detection") if wc.get("enabled") else "disabled"
                elif a.get("policy"):
                    mode = "policy (unreadable)"
                else:
                    mode = "unknown"
            backends = []
            for bp in a.get("pools") or []:
                for ba in props(bp).get("backendAddresses") or []:
                    backends.append(ba.get("fqdn") or ba.get("ipAddress") or "")
            self.agw_info[aid] = {"id": aid, "name": a["name"], "sub": sub, "public": bool(public_agw.get(aid)),
                                  "waf_mode": mode, "hosts": ", ".join(sorted(hosts)),
                                  "backends": ", ".join(sorted(set(b for b in backends if b))),
                                  "tier": tier, "listeners": len(a.get("listeners") or []),
                                  "public_listeners": len(pub_listeners), "state": a.get("state")}
            if public_agw.get(aid):
                lm = lo(mode)
                base = (c["appgw_waf_prevention"] if lm == "prevention" else
                        c["appgw_waf_detection"] if lm == "detection" else c["appgw_no_waf"])
                self.expose(aid, a["name"], "Application Gateway", sub, "Public App Gateway listener",
                            ", ".join(x.get("ip") or "" for x in public_agw[aid]),
                            ", ".join(str(x) for x in sorted(p for p in lports if p)),
                            f"WAF: {mode}", base, "Medium",
                            f"{len(pub_listeners)} public listener(s); hosts: {', '.join(sorted(hosts)[:6])}",
                            "EXP-006" if lm != "prevention" else "")
                if lm != "prevention" and pub_listeners:
                    self.finding("EXP-006", aid, sub, f"WAF mode: {mode}; {len(pub_listeners)} public listener(s); tier {tier}",
                                 severity="High" if lm in ("none", "disabled") else "Medium")

        for t in ("microsoft.cdn/profiles/afdendpoints", "microsoft.network/frontdoors"):
            for f in self.infra[t]:
                pp = props(f)
                host = pp.get("hostName") or ", ".join(props(e).get("hostName", "") for e in pp.get("frontendEndpoints") or [])
                self.expose(f["id"], f["name"], "Front Door", lo(f["subscriptionId"]), "Front Door endpoint", host, "443",
                            "Front Door (WAF policy not evaluated)", c["frontdoor_endpoint"], "Medium", t)
        self.paas_pass()

    def paas_pass(self):
        c = self.cfg
        sens = set(c["sensitive_types"])
        pe_count = Counter(lo(p.get("target")) for p in store.raw(self.con, "pes"))
        self.paas = []
        raw_paas = store.raw(self.con, "paas")
        # Container Apps environments: internal (VNet only) or external, needed to judge each app's ingress
        aca_env_internal = {lo(r["id"]): bool((r.get("net") or {}).get("acaInternal")) for r in raw_paas
                            if r["type"] == "microsoft.app/managedenvironments"}
        aca_env_with_apps = {lo((r.get("net") or {}).get("acaEnvId")) for r in raw_paas if r["type"] == "microsoft.app/containerapps"}
        for r in raw_paas:
            t, rid, sub = r["type"], lo(r["id"]), lo(r["subscriptionId"])
            n = r.get("net") or {}
            pna = lo(n.get("pna"))
            acl = n.get("acl") or {}
            if not isinstance(acl, dict):
                acl = {}
            da = lo(acl.get("defaultAction"))
            iprules = acl.get("ipRules") or n.get("ipRules") or []
            vnetrules = acl.get("virtualNetworkRules") or n.get("vnetRules") or []
            cls, detail, conf = "public-all", "", "High"
            ports = "443"
            dp = self.deep.get(rid, {})
            if t == "microsoft.operationalinsights/workspaces":
                cls = "n/a"
            elif t == "microsoft.app/containerapps":
                ing = n.get("acaIngress") or {}
                env_id = lo(n.get("acaEnvId"))
                if not ing:
                    cls, detail = "private", "no ingress"
                elif not ing.get("external"):
                    cls, detail = "private", "internal ingress (reachable inside the environment only)"
                elif aca_env_internal.get(env_id):
                    cls, detail = "private", "external ingress, but the environment is internal (VNet only)"
                else:
                    allow = [x for x in ing.get("ipSecurityRestrictions") or [] if lo(x.get("action")) == "allow"]
                    ports = str(ing.get("exposedPort") or ing.get("targetPort") or "443")
                    if allow:
                        cls, detail = "public-restricted", f"external ingress, {len(allow)} IP allow rule(s)"
                    else:
                        detail = "external ingress, no IP restrictions"
                    if env_id not in aca_env_internal:
                        conf = "Medium"
                        detail += " (environment not readable)"
            elif t == "microsoft.containerinstance/containergroups":
                ip = n.get("aciIp") or {}
                if lo(ip.get("type")) == "public":
                    ps = [str(x.get("port")) for x in ip.get("ports") or [] if x.get("port")]
                    ports = ",".join(ps) or "?"
                    detail = f"public IP {ip.get('ip') or ''} ports {ports}".strip()
                else:
                    cls, detail = "private", "private IP (VNet)" if n.get("aciSubnets") else "no public IP"
            elif t == "microsoft.sql/managedinstances":
                if n.get("miPublic"):
                    cls, conf, ports = "public-rules-unknown", "Medium", "3342"
                    detail = "public data endpoint enabled (port 3342); the NSG on the instance subnet decides who can reach it"
                else:
                    cls, detail = "private", "public data endpoint disabled"
            elif t == "microsoft.appplatform/spring":
                sn = n.get("springNet") or {}
                if sn.get("serviceRuntimeSubnetId") or sn.get("appSubnetId"):
                    cls, detail = "private", "VNet-injected"
                else:
                    detail = "not VNet-injected: apps with an assigned endpoint are public"
            elif t == "microsoft.hdinsight/clusters":
                hn = n.get("hdiNet") or {}
                if lo(hn.get("privateLink")) == "enabled":
                    cls, detail = "private", "Private Link enabled"
                else:
                    detail = "cluster gateway public (HTTPS 443); NSG on the cluster subnet not evaluated"
                    conf = "Medium"
            elif (t == "microsoft.app/managedenvironments" and not n.get("acaInternal") and pna != "disabled"
                  and rid in aca_env_with_apps):
                cls, detail = "n/a", "external environment: exposure assessed per Container App"
            elif pna == "disabled":
                cls = "private"
            elif t == "microsoft.containerservice/managedclusters":
                aks = n.get("aks") or {}
                if aks.get("enablePrivateCluster"):
                    cls = "private"
                elif aks.get("authorizedIPRanges"):
                    cls, detail = "public-restricted", f"{len(aks['authorizedIPRanges'])} authorized range(s)"
                else:
                    detail = "API server public, no authorized IP ranges"
            elif t == "microsoft.apimanagement/service":
                vt = lo(n.get("apimVnet") or "none")
                cls = {"internal": "private", "external": "public-vnet-external"}.get(vt, "public-all")
                detail = f"virtualNetworkType={n.get('apimVnet') or 'None'}"
            elif t == "microsoft.web/sites":
                st, cfgw = dp.get("webcfg", (None, None))
                if cfgw:
                    rs = [x for x in cfgw.get("ipSecurityRestrictions") or [] if lo(x.get("action")) == "allow"
                          and lo(x.get("ipAddress")) not in ("any", "")]
                    if rs:
                        cls, detail = "public-restricted", f"{len(rs)} access restriction(s): " + ", ".join(
                            (x.get("ipAddress") or x.get("tag") or name_of(x.get("vnetSubnetResourceId")) or "")[:40] for x in rs[:4])
                    else:
                        detail = "no access restrictions"
                else:
                    conf, detail = "Medium", "access restrictions not checked (run --deep)"
            elif t == "microsoft.app/managedenvironments":
                cls = "private" if n.get("acaInternal") else "public-all"
            elif t == "microsoft.sql/servers":
                st, fw = dp.get("sqlfw", (None, None))
                if fw is None:
                    cls, conf, detail = "public-rules-unknown", "Low", "firewall rules not checked (run --deep)"
                else:
                    def ipn(x):
                        try:
                            return int(ipaddress.ip_address(x))
                        except ValueError:
                            return 0
                    wide = [f for f in fw if ipn(f["end"]) - ipn(f["start"]) > 2 ** 24]
                    azure = [f for f in fw if f["start"] == "0.0.0.0" and f["end"] == "0.0.0.0"]
                    other = [f for f in fw if f not in wide and f not in azure]
                    if wide:
                        detail = "rule(s) " + ", ".join(f"{f['name']} {f['start']}-{f['end']}" for f in wide[:3])
                    elif azure and not other:
                        cls, detail = "public-azure-services", "AllowAllWindowsAzureIps (any Azure tenant)"
                    elif other:
                        cls, detail = "public-restricted", f"{len(other)} IP rule(s)" + (" + Azure services" if azure else "")
                    else:
                        cls, detail = "public-vnet-only", "no IP firewall rules"
            elif t in ("microsoft.dbforpostgresql/flexibleservers", "microsoft.dbformysql/flexibleservers",
                       "microsoft.dbforpostgresql/servers", "microsoft.cache/redis", "microsoft.synapse/workspaces"):
                if t.endswith("flexibleservers") and not pna:
                    cls, detail = "private", "VNet-injected (no publicNetworkAccess)"
                else:
                    cls, conf, detail = "public-rules-unknown", "Low", "firewall rules are separate resources (not evaluated)"
            elif t in ("microsoft.servicebus/namespaces", "microsoft.eventhub/namespaces"):
                st, nr = dp.get("netrules", (None, None))
                if nr is None:
                    cls, conf, detail = "public-rules-unknown", "Low", "network rule set not checked (run --deep)"
                elif lo(nr.get("defaultAction")) == "deny":
                    cls = "public-restricted" if nr.get("ipRules") else "public-vnet-only"
                    detail = f"{len(nr.get('ipRules') or [])} IP rule(s), {nr.get('vnetRules')} VNet rule(s)"
                else:
                    detail = "defaultAction=Allow"
            elif t == "microsoft.documentdb/databaseaccounts":
                if iprules:
                    cls, detail = "public-restricted", f"{len(iprules)} IP rule(s)"
                elif n.get("vnetFilter"):
                    cls = "public-vnet-only"
            elif t == "microsoft.search/searchservices":
                if iprules:
                    cls, detail = "public-restricted", f"{len(iprules)} IP rule(s)"
            elif t.startswith("microsoft.eventgrid/"):
                rules = n.get("inboundIpRules") or []
                if rules:
                    cls, detail = "public-restricted", f"{len(rules)} inbound IP rule(s)"
                else:
                    detail = "no inbound IP rules"
            elif t == "microsoft.devices/iothubs":
                nrs = n.get("iotRules") or {}
                flt = n.get("iotIpFilter") or []
                if lo(nrs.get("defaultAction")) == "deny":
                    cls, detail = "public-restricted", f"network rule set: deny by default, {len(nrs.get('ipRules') or [])} IP rule(s)"
                elif flt:
                    cls, conf, detail = "public-restricted", "Medium", f"{len(flt)} IP filter rule(s)"
                else:
                    detail = "no IP filter"
            elif t == "microsoft.kusto/clusters":
                rng = n.get("kustoRanges") or []
                if rng:
                    cls, detail = "public-restricted", f"{len(rng)} allowed IP range(s)"
            elif t == "microsoft.batch/batchaccounts":
                acc = n.get("batchAcc") or {}
                if lo(acc.get("defaultAction")) == "deny":
                    ips = acc.get("ipRules") or []
                    cls = "public-restricted" if ips else "public-vnet-only"
                    detail = f"account access: deny by default, {len(ips)} IP rule(s)"
            elif t == "microsoft.signalrservice/webpubsub":
                acl2 = n.get("pubsubAcl") or {}
                if lo(acl2.get("defaultAction")) == "deny":
                    cls, conf, detail = "public-restricted", "Medium", "network ACL: deny by default"
            elif t in ("microsoft.web/staticsites", "microsoft.dashboard/grafana", "microsoft.purview/accounts"):
                detail = "public network access enabled (no IP rules at network level)"
            elif t == "microsoft.containerregistry/registries" and lo(r.get("sku")) in ("basic", "standard"):
                detail = f"{r.get('sku')} SKU cannot restrict networks"
            elif da == "deny":
                cls = "public-restricted" if iprules else "public-vnet-only"
                detail = f"defaultAction=Deny; {len(iprules)} IP rule(s), {len(vnetrules)} VNet rule(s); bypass={acl.get('bypass')}"
            else:
                detail = "defaultAction=Allow" if da else "no network ACL"
            label = TYPE_LABEL.get(t, t)
            row = {"id": rid, "name": r["name"], "type": t, "type_label": label, "kind": r.get("kind"), "sub": sub,
                   "rg": r.get("resourceGroup"), "location": r.get("location"), "public_access": cls,
                   "pna": n.get("pna"), "default_action": acl.get("defaultAction"), "ip_rules": len(iprules),
                   "n_pe": pe_count.get(rid, 0), "fqdn": n.get("fqdn"), "detail": detail,
                   "blob_public": bool(n.get("blobPublic")), "hostnames": ", ".join((n.get("hostNames") or [])[:5]),
                   "vnet_integration": n.get("vnetSubnet") or ""}
            self.paas.append(row)
            if cls in ("private", "n/a"):
                continue
            pe_note = f"; {row['n_pe']} private endpoint(s)" if row["n_pe"] else ""
            if t in ("microsoft.web/sites", "microsoft.app/containerapps", "microsoft.web/staticsites", "microsoft.appplatform/spring"):
                base = c["web_public"] if cls == "public-all" else c["web_public_restricted"]
            elif t == "microsoft.containerinstance/containergroups":
                base = c.get("aci_public", 30)
            elif t == "microsoft.containerservice/managedclusters":
                base = c["aks_public_no_ranges"] if cls == "public-all" else c["aks_public_ranges"]
            elif t == "microsoft.apimanagement/service":
                base = c["apim_public"] if cls == "public-all" else c["apim_external"]
            elif cls == "public-all":
                base = c["paas_public_all_sensitive"] if t in sens else c["paas_public_all"]
            elif cls in ("public-rules-unknown", "public-azure-services"):
                base = c["paas_public_rules_unknown"]
            elif cls == "public-restricted":
                base = c["paas_public_restricted"]
            else:
                base = c["paas_vnet_only"]
            blob = t == "microsoft.storage/storageaccounts" and row["blob_public"]
            if blob:
                base += c["storage_blob_public"]
            code = ""
            if t == "microsoft.containerservice/managedclusters" and cls == "public-all":
                code = "EXP-005"
            elif t in EXP004_TYPES and cls == "public-all":
                code = "EXP-004"
            prot = {"public-restricted": "IP rules", "public-vnet-only": "VNet rules / trusted services only",
                    "public-azure-services": "Azure-services rule only", "public-vnet-external": "VNet (External mode)",
                    "public-rules-unknown": "firewall rules not evaluated"}.get(cls, "none at network level")
            self.expose(rid, r["name"], label, sub, "PaaS " + cls, row["fqdn"] or "", ports, prot + pe_note,
                        base, conf, detail, code, category="paas")
            env = self.subs.get(sub, {}).get("env", "")
            if code == "EXP-004":
                self.finding("EXP-004", rid, sub, f"{label}: {detail or 'public network access enabled'}{pe_note}",
                             severity="Critical" if (t in sens and env == "prd") else "High")
            elif code == "EXP-005":
                self.finding("EXP-005", rid, sub, "API server public, no authorized IP ranges",
                             severity="Critical" if env == "prd" else "High")
            if blob:
                self.finding("EXP-009", rid, sub, "allowBlobPublicAccess = true (containers may still be private)",
                             key=rid + "|blob", confidence="Medium")

    # ---- 7. NSG findings
    def nsg_findings(self):
        for n in self.nsg.values():
            if not n["subnets"] and not n["nnic"]:
                continue
            mg_open = [(p, n["open"][p][1]) for p in self.mgmt_ports if n["open"][p][0]]
            conf = "High" if n["id"] in self.nsg_public else "Medium"
            note = "" if conf == "High" else " (no VM public IP behind it; reachable only via LB/NVA paths)"
            if mg_open:
                self.finding("EXP-001", n["id"], n["sub"],
                             "Internet -> " + ", ".join(f"{p}/{self.mgmt_ports[p]} (rule {r})" for p, r in mg_open) + note,
                             confidence=conf, severity="Critical" if conf == "High" else "High")
            a = n["open"][PROBE_ANY_PORT]
            if a[0] and a[2]:
                self.finding("EXP-002", n["id"], n["sub"], f"Internet -> any port (rule {a[1]})" + note, confidence=conf)

    # ---- 8. private endpoints
    def private_endpoints(self):
        self.pes = []
        for p in store.raw(self.con, "pes"):
            sub = lo(p["subscriptionId"])
            vid = vnet_of_subnet(p.get("subnet"))
            tgt = lo(p.get("target"))
            tsub = sub_of(tgt)
            tten = self.tenant_of(tsub)
            cross_tenant = bool(tten) and tten != self.home_tenant
            row = {"id": lo(p["id"]), "name": p["name"], "sub": sub, "vnet": vid,
                   "vnet_name": self.vnets.get(vid, {}).get("name", name_of(vid)), "subnet": name_of(p.get("subnet")),
                   "ip": p.get("ip"), "target": tgt, "target_name": name_of(tgt), "target_type": type_of(tgt),
                   "target_sub": tsub, "target_sub_name": self.subs.get(tsub, {}).get("name", ""),
                   "target_visible": tsub in self.subs, "target_tenant": tten or "unknown",
                   "group": ", ".join(p.get("groups") or []), "status": p.get("status"), "manual": bool(p.get("manual")),
                   "cross_sub": tsub != sub, "cross_tenant": cross_tenant}
            self.pes.append(row)
            st = p.get("status") or ""
            if (st and st != "Approved") or cross_tenant:
                # cross-tenant data services (storage, SQL, web...) matter most; consuming a provider's
                # private link service is the normal SaaS pattern; Disconnected = stale endpoint
                if cross_tenant and row["target_type"] != "microsoft.network/privatelinkservices":
                    sev = "High"
                elif cross_tenant or st in ("Pending", "Rejected"):
                    sev = "Medium"
                else:
                    sev = "Low"
                self.finding("EXP-008", row["id"], sub,
                             f"-> {row['target_name']} ({row['target_type']}) status {st}" +
                             (f", target tenant {tten}" if cross_tenant else ""), severity=sev)
        nvis = sum(1 for p in self.pes if not p["target_visible"])
        if nvis:
            self.cov("Private endpoint", "Targets in unreadable subscriptions", "Target resource visible only as an ID", nvis)

    # ---- 9. diagnostics (deep scan)
    def diagnostics(self):
        self.diag = []
        if not self.deep_ran:
            self.cov("Deep scan", "Not run", "SQL firewall rules, App Service access restrictions, Service Bus/Event Hubs "
                     "network rules and diagnostic settings were not evaluated. Run `collect --deep`.")
            return
        types = {}
        for r in store.raw(self.con, "paas"):
            types[lo(r["id"])] = (r["type"], r["name"], lo(r["subscriptionId"]))
        for r in store.raw(self.con, "appgws"):
            types[lo(r["id"])] = ("microsoft.network/applicationgateways", r["name"], lo(r["subscriptionId"]))
        for r in store.raw(self.con, "infra"):
            types[lo(r["id"])] = (r["type"], r["name"], lo(r["subscriptionId"]))
        denied = Counter()
        for rid, kinds in self.deep.items():
            for kind, (st, data) in kinds.items():
                if st != "ok":
                    denied[(kind, st)] += 1
            if "diag" not in kinds:
                continue
            st, data = kinds["diag"]
            t, nm, sub = types.get(rid, ("", name_of(rid), sub_of(rid)))
            ws = sorted({lo(d.get("workspace")) for d in data or [] if d.get("workspace")})
            self.diag.append({"id": rid, "name": nm, "type": TYPE_LABEL.get(t, t), "sub": sub, "status": st,
                              "n_settings": len(data or []), "workspaces": ", ".join(name_of(w) for w in ws),
                              "workspace_ids": ", ".join(ws),
                              "workspace_sub_readable": all(sub_of(w) in self.subs for w in ws) if ws else None,
                              "storage": any(d.get("storage") for d in data or []),
                              "eventhub": any(d.get("eventhub") for d in data or []),
                              "categories": ", ".join(sorted({c for d in data or [] for c in d.get("logs") or [] if c}))[:300]})
            if st == "ok" and not data and t in LOG_TYPES:
                self.finding("LOG-001", rid, sub, f"{TYPE_LABEL.get(t, t)} has no diagnostic settings", name=nm)
        for (kind, st), n in denied.items():
            self.cov("Deep scan", f"{kind}: {st}", "ARM GET did not return data", n)
        if self.meta.get("deep_filter"):
            self.cov("Deep scan", "Partial", f"Deep scan limited to subscriptions matching /{self.meta['deep_filter']}/")

    # ---- 10. roll-ups
    def rollup(self):
        by_sub_v = defaultdict(list)
        for v in self.vnets.values():
            by_sub_v[v["sub"]].append(v)
        exp_by = defaultdict(list)
        for e in self.exposure:
            exp_by[e["sub"]].append(e)
        f_by = defaultdict(list)
        for f in self.findings:
            f_by[f["sub"]].append(f)
        for sid, s in self.subs.items():
            vs = by_sub_v.get(sid, [])
            roles = {v["role"] for v in vs}
            s["role"] = ("hub" if "hub" in roles else "spoke" if "spoke" in roles else "peered-no-hub" if "peered-no-hub" in roles
                         else "isolated" if roles else "no-vnet")
            hubs = sorted({v["hub"] for v in vs if v["hub"] and v["role"] != "hub"})
            s["hubs"] = ", ".join(self.hubs[h]["name"] for h in hubs)
            s["hub_ids"] = hubs
            s["hub_family"] = ", ".join(sorted({self.hubs[h]["family"] for h in hubs}))
            s["regions"] = ", ".join(sorted({v["location"] for v in vs if v.get("location")}))
            s["region"] = Counter(v["location"] for v in vs).most_common(1)[0][0] if vs else ""
            egs = [v["egress"] for v in vs if v["role"] != "hub"]
            s["egress"] = max(egs, key=lambda k: EGRESS_RANK.get(k, 0)) if egs else ("hub" if vs else "")
            s["n_vnets"] = len(vs)
            s["prefixes"] = ", ".join(p for v in vs for p in v["prefixes"])[:300]
            ex = exp_by.get(sid, [])
            real = [e for e in ex if e["mechanism"] != "Infrastructure public IP"]
            s["n_public"] = len([e for e in real if e["category"] == "network"])
            s["n_paas_public"] = len([e for e in real if e["category"] == "paas" and e["mechanism"] != "PaaS public-vnet-only"])
            scores = sorted((e["score"] for e in real), reverse=True)
            s["score"] = (scores[0] + min(20, 2 * (len(scores) - 1))) if scores else 0
            s["exposure_rating"] = self.rating(s["score"]) if scores else ""
            fs = f_by.get(sid, [])
            s["n_findings"] = len(fs)
            s["max_sev"] = max((f["severity"] for f in fs), key=lambda x: SEV_RANK[x]) if fs else ""
            s["n_critical"] = sum(1 for f in fs if f["severity"] == "Critical")
            s["n_high"] = sum(1 for f in fs if f["severity"] == "High")


def infer_environment(name, tags, mgpath, tokens):
    n = name.lower()
    for env, rx in tokens:
        if re.search(rx, n):
            return env, "name"
    for k, v in (tags or {}).items():
        if k.lower() in ("environment", "env", "environnement", "stage"):
            for env, rx in tokens:
                if re.search(rx, str(v).lower()):
                    return env, "tag"
    mp = mgpath.lower()
    for token, env in (("sandbox", "sbx"), ("evaluation", "lab"), ("decommission", "decom"), ("labs", "lab")):
        if token in mp:
            return env, "mg"
    return "unknown", ""
