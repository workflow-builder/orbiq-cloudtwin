"""Snapshot branch membership, including incoming private endpoints."""
import json
from collections import Counter

def scope_filter(branches):
    if not branches:
        return "", ()
    data = json.dumps(branches)
    return (" AND (section IN ('Coverage','Hubs','Next hops','NVA next hops') "
            "OR (kind='Endpoints' AND json_extract(body,'$.targetOwner') IN (SELECT value FROM json_each(?))) "
            "OR (owner IN (SELECT value FROM json_each(?)) "
            "AND (section!='Connections' OR peer IN (SELECT value FROM json_each(?)))))", (data,data,data))


def counts(conn, sid, branches):
    clause, args = scope_filter(branches)
    out = Counter()
    for section, kind, n in conn.execute("SELECT section,kind,CASE WHEN section='Log coverage' THEN count(distinct coalesce(nullif(rid,''),cast(n AS text))) ELSE count(*) END FROM view_rows WHERE sid=?"+clause+
                                         " GROUP BY section,kind", (sid, *args)):
        out[section] += n
        if section == "Resources" and kind not in ("Inventory","Owners","Referenced hub"):
            out[kind] += n
    if out.get("Workspaces"):
        out["Managed services"] += out["Workspaces"]
    return out

def resolve(snapshot, groups=None, match=None, regions=None, environments=None):
    """Resolve report filters from recorded owner paths and network names."""
    import re
    from collections import defaultdict
    if not (groups or match or regions or environments):
        return None
    try:
        pattern = re.compile(match, re.I) if match else None
    except re.error:
        raise ValueError("Invalid --match expression.") from None
    wanted = {g.casefold() for g in groups or []}
    paths, networks = {}, defaultdict(list)
    for r in snapshot["resources"]:
        if r.get("category") in ("Subscription","Project","Account"):
            paths[r["id"]] = {part.strip().casefold() for part in r.get("management","").split("/") if part.strip()}
        if pattern and (r.get("category") in ("Virtual network","VNet","VPC","VPC network")
                        or r.get("type","").lower()=="microsoft.network/virtualnetworks"):
            networks[r.get("owner")].append(r["name"])
    if wanted.difference(*paths.values()):
        raise ValueError("Management group not found. Use its recorded display name.")
    risk = {r["owner"]:r for r in snapshot.get("review",[]) if r["table"]=="Subscription risk" and r.get("owner")}
    selected = set()
    for r in snapshot["resources"]:
        key = r["id"]
        if key not in paths or (wanted and paths[key].isdisjoint(wanted)):
            continue
        attrs = risk.get(key,{})
        if regions and attrs.get("region",r.get("region")) not in regions:
            continue
        if environments and attrs.get("environment",r.get("environment")) not in environments:
            continue
        if pattern and not (pattern.search(r["name"]) or pattern.search(" ".join(networks[key]))):
            continue
        selected.add(key)
    if not selected:
        raise ValueError("No subscriptions, accounts or projects match these filters.")
    return selected


def subset(snapshot, selected):
    if selected is None:
        return snapshot
    rows = [r for r in snapshot["resources"] if r.get("owner",r["id"]) in selected or (r.get("category")=="Private endpoint" and r.get("targetOwner") in selected)]
    ids = {r["id"] for r in rows}
    return dict(snapshot, resources=rows,
                connections=[e for e in snapshot.get("connections",[]) if e["source"] in ids and e["target"] in ids],
                review=[r for r in snapshot.get("review",[]) if r.get("owner") in selected
                        or r.get("resourceId") in ids or r["table"] in ("Coverage","Hubs","Next hops","NVA next hops")])
