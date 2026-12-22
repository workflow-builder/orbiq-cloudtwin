"""Builds the visible graph for a scope.

Levels (a left-to-right tree): hubs | spoke group (e.g. MG "Payments", one box, linked to every hub it uses) -> environment
(prd, pprd, test, dev ...) -> application group (2+ subscriptions sharing a name stem) -> subscription -> VNet / exposed services.
Every level is collapsed until the user expands it; parents stay visible.
Layers: public exposure (Internet node), private endpoints (cross-subscription), egress (NVA / direct internet),
on-prem (gateways). Focus mode shows the neighbourhood of one node.
"""
import re
from collections import Counter, defaultdict

if __package__:
    from .analyze import SEV_RANK
else:
    from analyze import SEV_RANK
RATING_RANK = {"Critical": 4, "High": 3, "Medium": 2, "Low": 1, "": 0, None: 0}
ENV_ORDER = ["prd", "pprd", "test", "dev", "sbx", "lab", "decom", "unknown"]
_SUFFIXES = sorted(["dev", "int", "qa", "uat", "test", "tst", "ppr", "pprd", "preprod", "prod", "prd", "dit", "sandbox",
                    "sbx", "poc", "stg", "stage", "staging", "ci", "dmz", "nonprod", "np", "lab"], key=len, reverse=True)
_ENV_TOKENS = set(_SUFFIXES) | {"cbk", "nprd", "hub"}
_SUFFIX_RX = re.compile(r"(?:%s)\d*$" % "|".join(_SUFFIXES))


def app_stem(sv):
    """Application name stem: app-orders-prd-001 -> app-orders; app-ordersdev-dev-002 -> app-orders."""
    parts = (sv.get("name") or "").lower().split("-")
    if len(parts) >= 4 and parts[-1].isdigit():
        bu, core = parts[0], "-".join(parts[1:-2])
    else:
        bu, core = "", "-".join(p for p in parts if p not in _ENV_TOKENS and not p.isdigit()) or "-".join(parts)
    mg = re.sub(r"[^a-z0-9]", "", (sv.get("mg_name") or "").lower())
    for _ in range(5):
        before = core
        if mg and len(mg) >= 3 and core.endswith(mg) and len(core) - len(mg) >= 3:
            core = core[: -len(mg)]
        m = _SUFFIX_RX.search(core)
        if m and m.start() >= 3:
            core = core[: m.start()]
        if core == before:
            break
    return f"{bu}-{core}" if bu else core


def group_value(s, group, hubs):
    if group == "env":
        return s.get("env") or "unknown"
    if group == "region":
        return s.get("region") or "no network"
    if group == "family":
        return s.get("hub_family") or "no hub"
    return s.get("mg_name") or "No management group"


def build(m, scope=None, group="mg", expand=None, expand_all=None, open_subs=None, layers=(), focus=None,
          hops=1, delta=None, collapse=None, hide_types=None, changes_only=False):
    hide = {str(t) for t in (hide_types or [])}  # exposed-resource types the user switched off in "Resources"

    # comparing with "Changes only": an expanded box shows only children with changes, the rest folded into one box
    only = set((delta or {}).get("subs") or {}) if (changes_only and delta) else None

    def fold(up, members, what="subscription"):
        if only is None:
            return members
        keep = [x for x in members if x in only]
        rest = sorted(x for x in members if x not in only)
        if rest:
            nid = "unch:" + up
            nodes[nid] = node(nid, f"{len(rest)} unchanged {what}{'s' if len(rest) > 1 else ''}", "unchanged", count=len(rest),
                              faded=True, members=rest, up=up, envs=env_counts(rest),
                              info="No changes since the compared snapshot. Click to list them.")
            add_edge(up, nid, "contains", cls="faded")
        return keep

    def exps(s):
        return [e for e in m.exp_by_sub.get(s, []) if e["type"] not in hide]

    expand, open_subs, layers = set(expand or []), set(open_subs or []), set(layers or [])
    collapse = set(collapse or [])  # boxes the user closed again after "expand all"
    scope = set(scope) if scope is not None else set(m.subs)
    nodes, edges = {}, {}
    notes = []

    # ---------- focus: neighbourhood of one node
    siblings = {}
    if focus:
        seeds = set()
        if focus.startswith("sub:"):
            seeds = {focus[4:]} & set(m.subs)
        elif focus.startswith("vnet:"):
            seeds = {m.vnets.get(focus[5:], {}).get("sub")}
        elif focus.startswith("hub:"):
            seeds = {s for s in scope if focus[4:] in m.subs[s]["hub_ids"]}
        elif focus.startswith(("clu:", "app:", "envg:")):
            seeds = {s for s in scope if focus in (cluster_id(m, s, group), app_id(m, s, group), env_id(m, s, group))}
        seeds.intersection_update(m.subs)
        adj = defaultdict(set)
        for p in m.peerings:
            if p["cls"] in ("spoke-spoke",) and p["remote_sub"] in m.subs:
                adj[p["sub"]].add(p["remote_sub"])
                adj[p["remote_sub"]].add(p["sub"])
        for (a, b), n in m.pe_pairs.items():
            adj[a].add(b)
            adj[b].add(a)
        found, frontier = set(seeds), set(seeds)
        for _ in range(max(1, int(hops))):
            frontier = {n for s in frontier for n in adj[s]} - found
            found |= frontier
        for s in found:
            for h in m.subs.get(s, {}).get("hub_ids", []):
                siblings[h] = sorted(x["sub"] for x in m.subs.values() if h in x["hub_ids"] and x["sub"] not in found)
        scope = found
        expand_all = True
        if len(seeds) == 1:
            open_subs |= seeds
        notes.append(f"Neighbourhood of {focus} ({hops} hop(s)): {len(found)} subscription(s) linked by "
                     f"spoke-to-spoke peerings or private endpoints. Reach through a hub depends on NVA rules (not visible).")

    if expand_all is None:
        expand_all = len(scope) <= 12  # tiny scopes open fully; larger ones start collapsed
    app_n = Counter(app_id(m, s, group) for s in scope)
    split_env = group != "env"  # grouping by environment already splits by env at the first level

    def env_of(s):
        return env_id(m, s, group) if split_env else None

    def app_of(s):
        """Application-group id, or None when the subscription is alone under its name stem (shown directly)."""
        return app_id(m, s, group) if app_n[app_id(m, s, group)] > 1 else None

    def chain(s):  # boxes from the spoke group down to the subscription's direct parent
        return [b for b in (cluster_id(m, s, group), env_of(s), app_of(s)) if b]

    for s in open_subs & scope:  # an opened subscription always shows its parents
        for b in chain(s):
            expand.add(b)
            collapse.discard(b)

    def is_open(bid):
        return bid in expand or (bool(expand_all) and bid not in collapse)

    def sub_rep(s):
        """Deepest visible box that stands for subscription s."""
        if s not in scope:
            return ctx_sub(s)
        if s in open_subs:
            return "sub:" + s
        for b in chain(s):
            if not is_open(b):
                return b
        return "sub:" + s

    def ctx_sub(s):
        nid = "sub:" + s
        if nid not in nodes:
            sv = m.subs.get(s)
            if not sv:
                return ext_node(s)
            nodes[nid] = node(nid, sv["name"], "sub", env=sv["env"], sev=sv["max_sev"], faded=True,
                              info=f"Outside current scope · {sv['mg_path']}", sub=s)
        return nid

    def ext_node(key, label=None, tenant=None):
        nid = "ext:" + key
        if nid not in nodes:
            nodes[nid] = node(nid, label or ("unreadable " + key[:8]), "external", faded=True,
                              info=f"Not readable{(' · tenant ' + tenant) if tenant else ''}: {key}")
        return nid

    def add_edge(a, b, kind, label="", cls="", **data):
        if a == b:
            if kind in ("bypass", "pe") and a in nodes:  # link inside one collapsed box: keep it visible as a badge
                k = "n_bypass" if kind == "bypass" else "n_pe_in"
                nodes[a]["data"][k] = nodes[a]["data"].get(k, 0) + data.get("count", 1)
            return
        k = (a, b, kind, cls if kind == "bypass" else "")
        if k in edges:
            edges[k]["data"]["count"] += data.get("count", 1)
            c = edges[k]["data"]["count"]
            edges[k]["data"]["label"] = str(c) if c > 1 else edges[k]["data"]["label"]
            return
        edges[k] = {"data": dict({"id": f"e{len(edges)}", "source": a, "target": b, "kind": kind,
                                  "label": label, "count": data.pop("count", 1)}, **data),
                    "classes": " ".join(x for x in (kind, cls) if x)}

    # ---------- hubs
    in_scope_hubs = Counter()
    for s in sorted(scope):
        for h in m.subs[s]["hub_ids"]:
            in_scope_hubs[h] += 1
    for hid, n in in_scope_hubs.items():
        h = m.hubs[hid]
        nodes["hub:" + hid] = node("hub:" + hid, h["name"], "hub", count=n, family=h["family"], region=h["location"],
                                   n_spokes=h["n_spokes"], gw=h.get("gateways") or "",
                                   info=f"{h['family']} · {h['location']} · {n} spoke(s) in scope / {h['n_spokes']} total · "
                                        f"{'readable' if h['readable'] else 'inferred (not readable)'}",
                                   faded=not h["readable"], hub=hid, readable=bool(h["readable"]))
    for hid, members in siblings.items():
        n = len(members)
        if n and "hub:" + hid in nodes:
            sid = "sib:" + hid
            nodes[sid] = node(sid, f"{n} other spokes", "siblings", count=n, faded=True, members=members,
                              info=f"Other spokes of {m.hubs[hid]['name']}: shared hub membership (traffic unverified)", hub=hid, up="hub:" + hid)
            add_edge(sid, "hub:" + hid, "peering", cls="faded")

    # ---------- spoke groups -> environments -> application groups -> subscriptions -> vnets
    def agg(members):
        ex = [e for x in members for e in exps(x)]
        return dict(sev=max((m.subs[x]["max_sev"] for x in members), key=lambda v: SEV_RANK[v], default=""),
                    exp=max((e["rating"] for e in ex), key=lambda r: RATING_RANK[r], default=""), n_exp=len(ex),
                    n_findings=sum(m.subs[x]["n_findings"] or 0 for x in members),
                    delta=sum((delta or {}).get("subs", {}).get(x, 0) for x in members),
                    hubs=sorted({"hub:" + h for x in members for h in m.subs[x]["hub_ids"]}))

    def env_counts(members):
        c = Counter(m.subs[x]["env"] for x in members)
        return {e: c[e] for e in sorted(c, key=env_rank)}

    def sub_node(s, up):
        sv = m.subs[s]
        nid = "sub:" + s
        ex = exps(s)
        is_o = s in open_subs
        nodes[nid] = node(nid, sv["name"], "sub", env=sv["env"], sev=sv["max_sev"],
                          exp=max((e["rating"] for e in ex), key=lambda r: RATING_RANK[r], default=""), is_open=is_o,
                          n_findings=sv["n_findings"], n_exp=len(ex), egress=sv["egress"] or "", up=up,
                          count=sv["n_vnets"], role=sv["role"], parent_open=is_o, sub=s, hub=m.primary_hub(s),
                          hubs=sorted("hub:" + h for h in sv["hub_ids"]),
                          info=f"{sv['mg_path']} · {sv['env']} · {sv['role']} · hub {sv['hubs'] or '-'} · egress {sv['egress'] or '-'} · "
                               f"{sv['n_findings']} finding(s), max {sv['max_sev'] or '-'} · {len(ex)} exposure item(s)",
                          cluster=cluster_id(m, s, group), app=app_of(s) or "", envg=env_of(s) or "",
                          delta=(delta or {}).get("subs", {}).get(s, 0))
        add_edge(up, nid, "contains")
        if is_o:
            for v in m.vnets_by_sub.get(s, []):
                vid = "vnet:" + v["id"]
                nodes[vid] = node(vid, v["name"], "vnet", env=sv["env"], role=v["role"], prefixes=v["prefixes"], egress=v["egress"],
                                  info=f"{v['prefixes']} · {v['role']} · egress {v['egress']} · "
                                       f"{v['n_subnets']} subnets ({v['n_subnets_no_nsg']} workload w/o NSG)",
                                  sub=s, vnet=v["id"], networkId=v.get("networkId") or v["id"], hub=v["hub"], up=nid)
                add_edge(nid, vid, "contains")

    def subs_under(up, members):
        """Application groups (2+ subscriptions with the same name stem) and single subscriptions under box `up`."""
        members = fold(up, members)
        apps = defaultdict(list)
        for x in members:
            apps[app_of(x) or "sub:" + x].append(x)
        for aid, ms in sorted(apps.items(), key=lambda kv: m.subs[kv[1][0]]["name"]):
            if aid.startswith("sub:"):
                sub_node(ms[0], up)
                continue
            nodes[aid] = node(aid, m.subs[ms[0]]["app"], "app", count=len(ms), envs=env_counts(ms), is_open=is_open(aid),
                              env=m.subs[ms[0]]["env"], up=up,
                              info=f"{len(ms)} subscriptions sharing the name {m.subs[ms[0]]['app']}: " +
                                   ", ".join(sorted(m.subs[x]["name"] for x in ms)), **agg(ms))
            add_edge(up, aid, "contains")
            if is_open(aid) or any(x in open_subs for x in ms):
                for x in sorted(ms, key=lambda x: m.subs[x]["name"]):
                    sub_node(x, aid)

    clusters = defaultdict(list)
    for s in sorted(scope):
        clusters[cluster_id(m, s, group)].append(s)
    for cid, members in clusters.items():
        gv = group_value(m.subs[members[0]], group, m.hubs)
        hubc = Counter(h for x in members for h in m.subs[x]["hub_ids"][:1])
        envs = env_counts(members)
        nodes[cid] = node(cid, str(gv), "cluster", count=len(members), env=Counter(m.subs[x]["env"] for x in members).most_common(1)[0][0],
                          envs=envs, n_apps=len({m.subs[x]["app"] for x in members}), n_hubs=len(hubc),
                          hub=hubc.most_common(1)[0][0] if hubc else "", is_open=is_open(cid),
                          info=f"{len(members)} subscription(s) · {', '.join(f'{e} {n}' for e, n in envs.items())} · "
                               f"{len(hubc)} hub(s) · {sum(len(exps(x)) for x in members)} exposure item(s)",
                          **agg(members))
        for h, n in hubc.items():
            add_edge(cid, "hub:" + h, "peering", count=n, label=str(n))
        if not is_open(cid):
            continue
        if not split_env:
            subs_under(cid, members)
            continue
        by_env = defaultdict(list)
        if only is not None:  # environments without changes fold into one box
            members = fold(cid, members)
        for x in members:
            by_env[m.subs[x]["env"]].append(x)
        for e in sorted(by_env, key=env_rank):
            ms = by_env[e]
            eid = env_id(m, ms[0], group)
            nodes[eid] = node(eid, e, "envg", count=len(ms), env=e, up=cid, is_open=is_open(eid),
                              n_apps=len({m.subs[x]["app"] for x in ms}),
                              info=f"{len(ms)} {e} subscription(s) in {gv}", **agg(ms))
            add_edge(cid, eid, "contains")
            if is_open(eid) or any(x in open_subs for x in ms):
                subs_under(eid, ms)

    def vrep(vid):
        v = m.vnets.get(vid)
        if not v:
            return None
        if v["sub"] in open_subs and v["sub"] in scope:
            return "vnet:" + vid
        return sub_rep(v["sub"])

    # ---------- non-hub peerings (bypass / external / broken)
    for p in m.peerings:
        if p["sub"] not in scope:
            continue
        if p["cls"] in ("spoke-spoke", "spoke-external", "hub-hub") or "cross-tenant" in (p["flags"] or ""):
            a = vrep(p["vnet"]) or sub_rep(p["sub"])
            if p["remote_id"] in m.vnets:
                b = vrep(p["remote_id"])
            elif "hub:" + p["remote_id"] in nodes:
                b = "hub:" + p["remote_id"]
            else:
                b = ext_node(p["remote_id"], p["remote_name"], p["remote_tenant"])
            add_edge(a, b, "bypass", label="bypass" if p["cls"] != "hub-hub" else "",
                     cls=("xt " if "cross-tenant" in p["flags"] else "") + ("bad" if p["state"] not in ("Connected", "Unknown") else ""),
                     info=f"{p['vnet_name']} -> {p['remote_name']} ({p['cls']}; {p['flags']})",
                     added=bool(delta and p["id"] in delta.get("peer_added", ())))
    if delta:
        for p in delta.get("peer_removed", []):
            if p["sub"] in scope:
                a = vrep(p["vnet"]) or sub_rep(p["sub"])
                b = ("hub:" + p["remote_id"]) if "hub:" + p["remote_id"] in nodes else (vrep(p["remote_id"]) or ext_node(p["remote_id"], p["remote_name"]))
                add_edge(a, b, "removed", label="removed", info=f"Removed since {delta.get('base')}: {p['vnet_name']} -> {p['remote_name']}")
        for p in m.peerings:
            if p["id"] in delta.get("peer_added", ()) and p["sub"] in scope and p["cls"] == "spoke-hub":
                a = vrep(p["vnet"]) or sub_rep(p["sub"])
                add_edge(a, "hub:" + p["remote_id"], "added", label="new", info=f"New peering {p['vnet_name']} -> hub")

    # ---------- layers
    if "public" in layers:
        nodes["internet"] = node("internet", "Internet", "internet")
        for s in sorted(scope):
            ex = exps(s)
            if not ex:
                continue
            rep = sub_rep(s)
            if s in open_subs and s in scope:
                by_type = defaultdict(list)
                for e in ex:
                    by_type[e["type"]].append(e)
                for t, es in by_type.items():
                    worst = max((e["rating"] for e in es), key=lambda r: RATING_RANK[r])
                    pid = f"pub:{s}:{t}"
                    nodes[pid] = node(pid, f"{t} ×{len(es)}", "entry", exp=worst, sub=s, up=rep,
                                      info="; ".join(f"{e['name']} ({e['mechanism']}, {e['rating']})" for e in es[:8]))
                    add_edge(rep, pid, "contains", cls="r-" + worst)
            worst = max((e["rating"] for e in ex), key=lambda r: RATING_RANK[r])
            k = ("internet", rep, "public", "")
            if k in edges:
                edges[k]["data"]["count"] += len(ex)
                edges[k]["data"]["label"] = str(edges[k]["data"]["count"])
                if RATING_RANK[worst] > RATING_RANK[edges[k]["data"]["rating"]]:
                    edges[k]["data"]["rating"] = worst
                    edges[k]["classes"] = "public r-" + worst
            else:
                add_edge("internet", rep, "public", cls="r-" + worst, count=len(ex), label=str(len(ex)), rating=worst)

    if "pe" in layers:
        for (a, b), n in m.pe_pairs.items():
            if a in scope or b in scope:
                if a not in scope and b not in scope:
                    continue
                add_edge(sub_rep(a), sub_rep(b), "pe", count=n, label=str(n), info=f"{n} private endpoint(s)")
        for (a, b, t), n in m.pe_ext.items():
            if a in scope:
                add_edge(sub_rep(a), ext_node("sub:" + b, f"sub {b[:8]}" + (" (other tenant)" if t not in ("unknown", m.meta.get("home_tenant")) else ""), t),
                         "pe", count=n, label=str(n), cls="xt" if t not in ("unknown", m.meta.get("home_tenant")) else "")

    if "egress" in layers:
        for ip, nv in m.nvas.items():
            if nv["hub"] and "hub:" + nv["hub"] in nodes:
                nid = "nva:" + ip
                nodes[nid] = node(nid, f"NVA {ip}", "nva", info=f"{nv['hub_name']} · {nv['method']} · {nv['n_subnets']} subnet(s) route here")
                add_edge("hub:" + nv["hub"], nid, "nvalink")
        for s in sorted(scope):
            for ip, n in m.egress_ips.get(s, {}).items():
                nv = m.nvas.get(ip, {})
                tgt = "nva:" + ip
                if tgt not in nodes:
                    nodes[tgt] = node(tgt, f"NVA {ip}", "nva", faded=True, info=f"{nv.get('method', 'unmapped')}")
                add_edge(sub_rep(s), tgt, "egress", count=n, label="egress", info=f"{n} subnet(s) default-route to {ip}")
            if m.direct.get(s):
                nodes.setdefault("internet", node("internet", "Internet", "internet"))
                add_edge(sub_rep(s), "internet", "direct", count=m.direct[s], label="direct",
                         info=f"{m.direct[s]} workload subnet(s) egress directly to Internet")

    if "onprem" in layers:
        nodes["onprem"] = node("onprem", "On-premises / WAN", "onprem")
        for hid in in_scope_hubs:
            if m.hubs[hid]["er"]:
                add_edge("hub:" + hid, "onprem", "onprem", info=m.hubs[hid]["gateways"])
        for g in m.gateways:
            if g["kind"] in ("virtualnetworkgateways", "VPN gateway", "VPN connection", "Direct Connect", "Cloud VPN", "Interconnect attachment") and g["in_spoke"] and g["sub"] in scope:
                add_edge(sub_rep(g["sub"]), "onprem", "onprem", cls="bad", label="spoke GW", info=f"{g['name']} ({g['detail']})")

    for e in edges.values():
        for end in ("source", "target"):
            if e["data"][end] not in nodes:
                nodes[e["data"][end]] = node(e["data"][end], e["data"][end].split(":")[-1][:20], "external", faded=True)
    stats = {"subs_in_scope": len(scope), "nodes": len(nodes), "edges": len(edges), "expanded": bool(expand_all)}
    if delta:
        stats["changed_subs"] = sorted(s for s in (delta.get("subs") or {}) if s in scope)
    return {"nodes": list(nodes.values()), "edges": list(edges.values()), "stats": stats, "notes": notes}


def env_rank(e):
    return ENV_ORDER.index(e) if e in ENV_ORDER else 99


def cluster_id(m, s, group):
    """Spoke group: one box per group value (e.g. management group "Payments"), whatever hubs its subscriptions use."""
    return f"clu:{group}|{group_value(m.subs[s], group, m.hubs)}"


def env_id(m, s, group):
    return f"envg:{cluster_id(m, s, group)[4:]}|{m.subs[s]['env']}"


def app_id(m, s, group):
    base = cluster_id(m, s, group)[4:] + ("" if group == "env" else "|" + m.subs[s]["env"])
    return f"app:{base}|{m.subs[s]['app']}"


def node(nid, label, kind, faded=False, parent=None, parent_open=False, **data):
    d = {"id": nid, "label": label, "kind": kind}
    d.update({k: v for k, v in data.items() if v not in (None, "")})
    if parent:
        d["parent"] = parent
    classes = [kind]
    if faded:
        classes.append("faded")
    if data.get("sev"):
        classes.append("sev-" + data["sev"])
    if data.get("exp"):
        classes.append("exp-" + data["exp"])
    if data.get("env"):
        classes.append("env-" + data["env"])
    if parent_open:
        classes.append("open")
    if data.get("delta"):
        classes.append("changed")
    return {"data": d, "classes": " ".join(classes)}
