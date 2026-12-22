"""Read-only investigations over indexed configuration data."""
import json
OWNERS = {"Subscription","Account","Project"}

def investigation(conn, sid, rid, op):
    if not isinstance(rid,str) or len(rid)>1024:
        raise ValueError("Bad resource")
    def one(key):
        row = conn.execute("SELECT body,owner FROM view_rows WHERE sid=? AND section='Resources' AND rid=?", (sid,key)).fetchone()
        return (json.loads(row[0]), row[1]) if row else (None,None)
    start, sub = one(rid)
    if not start:
        return dict(rows=[], total=0)
    # Follow declared relationships only. Peerings describe a potential path, not effective access.
    seen, frontier = {rid}, [rid]
    out = []
    if op=="blast":
        # Scope membership is context. Only traverse actual connections from those networks.
        if start.get("category") in OWNERS:
            frontier=[]
            for body, in conn.execute("SELECT body FROM view_rows WHERE sid=? AND owner=? AND kind='Networks' ORDER BY n LIMIT 301", (sid,sub)):
                network=json.loads(body)
                seen.add(network["id"])
                frontier.append(network["id"])
                out.append(dict(hop=0,via="Network in scope",name=network["name"],type=network["type"],
                                owner=sub,id=network["id"],role=network.get("role",""),egress=network.get("egress","")))
                if len(out)>=300:
                    return dict(rows=out,total=len(out),limited=True)
        else:
            out.append(dict(hop=0,name=start["name"],type=start["type"],access=start.get("access",""),exposure=start.get("exposure","")))
    if op == "chain":
        out.append(dict(hop=0,name=start["name"],type=start["type"],settings=start.get("settings","Unknown")))
    for depth in range(1,5):
        if not frontier:
            break
        nxt = []
        for key in frontier:
            sql = """SELECT body FROM view_rows WHERE sid=? AND section='Connections'
                     AND rid=? UNION ALL SELECT body FROM view_rows WHERE sid=? AND section='Connections' AND target=?"""
            for body, in conn.execute(sql,(sid,key,sid,key)):
                link = json.loads(body)
                if op=="chain" and (link["kind"] not in ("dependency","attachment") or link["target"]!=key):
                    continue
                other = link["target"] if link["source"]==key else link["source"]
                if other in seen:
                    continue
                resource, owner = one(other)
                if op=="chain" and link["kind"]=="attachment" and resource and resource["type"].lower() not in ("microsoft.network/applicationgateways","microsoft.apimanagement/service","microsoft.network/frontdoors","microsoft.cdn/profiles"):
                    continue
                if resource:
                    seen.add(other)
                    out.append(dict(hop=depth,via=link["kind"],name=resource["name"],type=resource["type"],
                                    owner=owner,id=other,settings=resource.get("settings","Unknown")))
                    if len(out)>=300:
                        return dict(rows=out,total=len(out),limited=True)
                    nxt.append(other)
        frontier = nxt
    if op == "chain":
        for body, in conn.execute("""SELECT body FROM view_rows WHERE sid=? AND owner=? AND section='Resources'
              AND lower(json_extract(body,'$.type'))='microsoft.apimanagement/service' LIMIT 30""", (sid,sub)):
            r=json.loads(body)
            if r["id"] not in seen:
                out.append(dict(hop="Candidate",name=r["name"],type=r["type"],via="Same subscription only",settings=r.get("settings","Unknown")))
    return dict(rows=out,total=len(out))

if __package__:
    from .assessment import config
else:
    from assessment import config
import re
QUERIES=config("presets.json")


def preset(conn, sid, req, branches):
    """Only templates shipped in the release can be executed. Bind every user value."""
    key=req.get("table")
    rid=req.get("resource","")
    offset,take=req.get("offset",0),req.get("take",100)
    term=req.get("search","")
    if (key not in QUERIES or type(offset) is not int or type(take) is not int or
            not 0<=offset<=1000000 or not 1<=take<=500 or not isinstance(rid,str) or len(rid)>1024 or
            not isinstance(term,str) or len(term)>512):
        raise ValueError("Invalid investigation")
    sql=re.sub(r"(?:(\w+)\.)?@(\w+)",lambda m: "json_extract("+((m[1]+".") if m[1] else "")+
               "body,'$."+m[2]+"')",QUERIES[key])
    sql=sql.replace(":scope","branch IN (SELECT value FROM json_each(:branches))" if branches else "1=1")
    args=dict(sid=sid,branches=json.dumps(list(branches)),rid=rid,take=take,offset=offset,
              term="%"+term.lower()+"%",query=term if key=="walkItems" else term.lower())
    if key=="lookup":
        words=term.lower().split()
        if len(words)>16:
            raise ValueError("Too many search terms")
        args.update({"word"+str(i):word for i,word in enumerate(words)})
        sql=sql.replace(":matches"," AND ".join("instr(haystack,:word"+str(i)+")>0" for i in range(len(words))) or "1=1")
    prefix="WITH r AS NOT MATERIALIZED (SELECT owner AS branch,rid,n,section,kind,target,body FROM view_rows WHERE sid=:sid), result AS ("+sql+") "
    cursor=conn.execute(prefix+"SELECT *,count(*) OVER() AS total FROM result LIMIT :take OFFSET :offset",args)
    cols=[d[0] for d in cursor.description][:-1]
    rows=cursor.fetchall()
    total=rows[0][-1] if rows else (conn.execute(prefix+"SELECT count(*) FROM result",args).fetchone()[0] if offset else 0)
    return dict(total=total,rows=[dict(zip(cols,row)) for row in rows])
