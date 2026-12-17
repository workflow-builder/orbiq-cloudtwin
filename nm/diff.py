"""Comparison of saved snapshots and their recorded network facts."""
import json
from collections import Counter
if __package__:
    from .assessment import config
else:
    from assessment import config

def drift_sql(sid, base):
    # Match the immutable IDs. Query only the requested fields, never either snapshot document.
    sql = """SELECT a.owner,a.rid,a.body,b.body AS prior,
             CASE WHEN b.rid IS NULL THEN 'Added' ELSE 'Changed' END AS change
             FROM view_rows a LEFT JOIN view_rows b ON b.sid=? AND b.section='Resources' AND b.rid=a.rid
             WHERE a.sid=? AND a.section='Resources' AND (b.rid IS NULL OR b.body!=a.body)
             UNION ALL SELECT a.owner,a.rid,a.body,NULL,'Removed' FROM view_rows a
             WHERE a.sid=? AND a.section='Resources' AND NOT EXISTS
             (SELECT 1 FROM view_rows b WHERE b.sid=? AND b.section='Resources' AND b.rid=a.rid)"""
    return sql, (base,sid,base,sid)


# The hosted query uses the same identity and comparison fields.
NETWORK_RULES = config("network-drift.json")
REVIEW_DRIFT = config("review-drift.json")


def review_drift(conn, sid, base):
    """Compare review records, retaining duplicates and isolating subscription owners."""
    def load(snap):
        out = {}
        occurrences = Counter()
        for section, owner, body in conn.execute(
                "SELECT section,owner,body FROM view_rows WHERE sid=? AND section IN (%s) ORDER BY section,n"
                % ",".join("?"*len(REVIEW_DRIFT)), (snap,*REVIEW_DRIFT)):
            r = json.loads(body)
            key = (section, owner, *(str(r.get(k, "")) for k in REVIEW_DRIFT[section]["keys"]))
            occurrences[key] += 1
            out[key, occurrences[key]] = (section, owner, r)
        return out
    old, new = load(base), load(sid)
    rows, removed, added = [], [], set()
    def emit(change, section, owner, r, fields="", before="", after=""):
        spec = REVIEW_DRIFT[section]
        label = spec["label"]
        if section == "Peerings":
            name = f"{r.get('name','')} -> {r.get('resource','')}"
        elif section == "Findings":
            name = f"{r.get('code','')} {r.get('name','')}: {r.get('resource','')}".strip()
        elif section == "NSG rules" and r.get("rule"):
            name = f"{r['name']} / {r['rule']}"
        else:
            name = r.get("resource") or r.get("name", "")
        shown = {"Added":"Opened", "Removed":"Closed"}.get(change, change) if section=="Findings" else change
        row = dict(change=shown, type=label, name=name, owner=owner, fields=fields, before=before, after=after,
                   id=r.get("resourceId") or r.get("hubId") or "", rating=r.get("rating", ""),
                   meaning=spec.get(change.lower(), "Recorded configuration changed."))
        if r.get("subscription"):
            row["subscription"] = r["subscription"]
        rows.append(row)

    for key, item in new.items():
        section, owner, r = item
        if key not in old:
            emit("Added", *item)
            if section == "Peerings" and r.get("resourceId") and r.get("remoteId"):
                added.add(r["resourceId"]+"|"+r["remoteId"])
            continue
        o = old[key][2]
        diff = [f for f in REVIEW_DRIFT[section]["fields"] if str(o.get(f, "")) != str(r.get(f, ""))]
        if diff:
            emit("Changed", section, owner, r, ", ".join(diff),
                 " · ".join(f"{f} = {o.get(f, '—')}" for f in diff), " · ".join(f"{f} = {r.get(f, '—')}" for f in diff))
    for key, item in old.items():
        if key in new:
            continue
        section, owner, r = item
        emit("Removed", *item)
        if section == "Peerings" and r.get("resourceId") and r.get("remoteId"):
            removed.append(dict(sub=owner, vnet=r["resourceId"], vnet_name=r["name"],
                                remote_id=r["remoteId"], remote_name=r.get("resource","")))
    order = {"Added":0,"Opened":0,"Changed":1,"Removed":2,"Closed":2}
    rows.sort(key=lambda r: (order[r["change"]], r["type"], r["name"]))
    return rows, removed, added

# A snapshot without this profile predates the field-level projection. Its
# inventory and six-family comparison still work, without fabricating fields.
def network_changes(conn, sid, base):
    def profile(key):
        value=conn.execute("SELECT body FROM view_rows WHERE sid=? AND section='Coverage' AND json_extract(body,'$.basis[0]')='profile' LIMIT 1",(key,)).fetchone()
        return json.loads(value[0])["basis"] if value else None
    a,b=profile(base),profile(sid)
    if not a or not b:
        return
    def load(key):
        out={}
        for owner,body in conn.execute("""SELECT owner,body FROM view_rows WHERE sid=?
              AND section NOT IN ('Connections','Activity') AND instr(body,'"basis"')>0
              ORDER BY section,n""",(key,)):
            r=json.loads(body)
            if r.get("basis",[None])[0] in NETWORK_RULES:
                out[tuple(r["basis"][:2])] = (owner,r)
        return out
    old,new=load(base),load(sid)
    gaps, missing, excluded, gap_owners=set(),0,set(),set()
    unique=set(a[4:])^set(b[4:])
    for items in (old,new):
        for (family,k),(owner,r) in items.items():
            if family=="paas" and r.get("serviceType") in unique:
                excluded.add(r["id"])
            if family=="vnets" and r.get("missingSubnets"):
                gaps.add(k)
                gap_owners.add(owner)
                missing+=int(r["missingSubnets"])
    rows,removed,added=[],[],set()
    def note(field,message,before="",after=""):
        rows.append(dict(change="Note",type="comparison",name=message,owner="",fields=field,
            before=before,after=after,meaning=message,id=""))
    if excluded:
        note("coverage",f"{len(excluded)} resources covered by only one collector excluded from comparison.")
    if a[1]!=b[1]:
        note("version","Collector versions differ. Derived values may change.",a[1],b[1])
    if a[2:4]!=b[2:4]:
        note("deep scan","Collection depth or settings filter changed.",a[2],b[2])
    if gaps:
        note("collection gap",f"{missing} missing subnets across {len(gaps)} networks. Confirm affected changes with a fresh read.")
    for family,key in old.keys()|new.keys():
        prior=old.get((family,key))
        current=new.get((family,key))
        owner,r=current or prior
        rid=r.get("resourceId") or r.get("id") or r.get("hubId") or (owner if family=="subs" else "")
        if family in ("paas","exposure","findings") and rid in excluded:
            continue
        spec=NETWORK_RULES[family]
        name=r["name"]
        if family=="peerings":
            name+=" → "+r.get("resource","")
        elif family=="nsg_rules":
            name+=" / "+r.get("rule","")
        elif family in ("exposure","findings"):
            name=r.get("resource",name)+" · "+str(r.get("code") or r.get("mechanism") or name)
        change="Changed" if prior and current else ("Added" if current else "Removed")
        if family=="findings":
            change={"Added":"Opened","Removed":"Closed"}.get(change,change)
        if family=="peerings" and not prior:
            added.add(rid+"|"+r["remoteId"])
        if family=="peerings" and not current:
            removed.append(dict(sub=owner,vnet=rid,vnet_name=r["name"],remote_id=r["remoteId"],remote_name=r.get("resource","")))
        common=dict(change=change,name=name,owner=owner,type=spec["label"],id=rid,key=key)
        if r.get("targetOwner"): common["targetOwner"]=r["targetOwner"]
        if r.get("remoteId"): common["remoteId"]=r["remoteId"]
        if change!="Changed":
            summary=" · ".join(filter(None,r["basis"][2:]))[:512]
            rows.append(dict(common,fields="",before=summary if prior else "",after=summary if current else "",
                meaning="Newly recorded in this scope." if current else "No longer recorded. Check coverage and resource status."))
            continue
        for i,field in enumerate(spec["fields"],2):
            was,now=prior[1]["basis"][i],r["basis"][i]
            if was==now:
                continue
            suspect=field in ("egress","role","hub","n_subnets_no_nsg") and (key in gaps or (family=="subs" and owner in gap_owners))
            meaning="Recorded "+field.replace("_"," ")+" changed."
            if suspect: meaning="Possible collection gap. Verify subnet coverage before acting."
            elif field in ("egress","role","rating","cls","severity","public_access","n_spokes","env"):
                meaning="Derived "+field.replace("_"," ")+" changed. Check the inputs and collector versions."
            rows.append(dict(common,fields=field,before=was,after=now,meaning=meaning,suspect=suspect))
    rank={"Note":0,"Added":1,"Opened":1,"Changed":2,"Removed":3,"Closed":3}
    rows.sort(key=lambda r:(rank[r["change"]],r["type"],r["name"],r.get("key",""),r["fields"]))
    return rows,removed,added
