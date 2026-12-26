"""Paged and filtered results from indexed snapshots."""
import re
if __package__:
    from . import details
else:
    import details
import json
if __package__:
    from .scope import scope_filter
else:
    from scope import scope_filter

if __package__:
    from .diff import drift_sql
else:
    from diff import drift_sql

def metric_rows(conn, sid, branches):
    clause,args = scope_filter(list(branches))
    sql = """SELECT section, json_extract(body,'$.rating'),json_extract(body,'$.code'),
                    json_extract(body,'$.state'),json_extract(body,'$.settings'),
                    CASE WHEN section='Log coverage' THEN count(DISTINCT rid)
                         ELSE sum(json_extract(body,'$.count')) END
             FROM view_rows WHERE sid=? AND section IN ('Findings','Public exposure','Log coverage')"""
    return dict(groups=[dict(table=t,rating=r,code=c,state=s,settings=n,count=v)
                        for t,r,c,s,n,v in conn.execute(sql+clause+" GROUP BY 1,2,3,4,5",(sid,*args))])


def table(conn, sid, base, branches, req, model, review="[]"):
    name = req["table"]
    offset = req.get("offset", 0)
    term = req.get("search","").strip().lower()
    if not isinstance(name,str) or len(term)>512 or type(offset) is not int or not 0<=offset<=1000000:
        raise ValueError("Bad page")
    take = req.get("take",100)
    filters = req.get("where",{})
    sort = req.get("sort","")
    if (type(take) is not int or not 1<=take<=500 or not isinstance(filters,dict) or len(filters)>64
            or any(not isinstance(v,str) or len(v)>512 for v in filters.values())
            or any(not re.fullmatch("[a-zA-Z][a-zA-Z0-9_]{0,60}",k) for k in [*filters,*([sort] if sort else [])])):
        raise ValueError("Invalid column")
    if name == "Risk":
        ids = [k for k in model.risks if (not branches or k in branches) and
               (not term or term in (model.subs[k]["name"]+" "+k).lower())]
        return dict(rows=[{k:v for k,v in model.subs[key].items() if k!="hub_ids"} for key in ids[offset:offset+take]], total=len(ids))
    if name == "Drift" and base:
        sql, args = drift_sql(sid,base)
        # Sort, filter and page inventory and review changes together. The compact
        # review delta is cached per viewer, never the full pair of snapshots.
        sql = ("SELECT body,change,prior FROM (SELECT *, 0 AS part FROM (" + sql + ") "
               "UNION ALL SELECT json_extract(value,'$.owner'),key,value,NULL,"
               "json_extract(value,'$.change'),1 FROM json_each(?)) WHERE 1=1")
        data,full=review
        if full:
            sql="""SELECT body,change,prior FROM (SELECT json_extract(value,'$.owner') owner, key rid,
                value body,NULL prior,json_extract(value,'$.change') change, 1 part FROM json_each(?)) WHERE 1=1"""
            args=()
        args += (data,)
        if branches:
            sql += " AND (owner='' OR owner IN (SELECT value FROM json_each(?)))"
            args += (json.dumps(list(branches)),)
    else:
        column = "kind" if name in ("Networks","Endpoints","Subnets","Workspaces","Managed services","Public IPs") else "section"
        clause, scope = scope_filter(list(branches))
        if name=="Managed services":
            sql="SELECT body,NULL,NULL FROM view_rows WHERE sid=? AND kind IN ('Managed services','Workspaces')"+clause
            args=(sid,*scope)
        elif name=="Log coverage":
            sql="""SELECT body,NULL,NULL FROM (
                 SELECT min(n) n,owner,
                  CASE WHEN count(*)>1 THEN json_set(body,'$.workspace',group_concat(json_extract(body,'$.workspace'),', ')) ELSE body END body
                 FROM view_rows WHERE sid=? AND section='Log coverage'"""+clause+"""
                 GROUP BY coalesce(nullif(rid,''),cast(n AS text))) WHERE 1=1"""
            args=(sid,*scope)
        elif name == "Review rows":
            sql = "SELECT body,NULL,NULL FROM view_rows WHERE sid=? AND section NOT IN ('Resources','Connections','Activity')"+clause
            args = (sid,*scope)
        else:
            sql = f"SELECT body,NULL,NULL FROM view_rows WHERE sid=? AND {column}=?"+clause
            prior = base and name=="Peerings" and (req.get("selection") or {}).get("kind")=="removed"
            args = (base if prior else sid,name,*scope)
    clause, params = details.predicate(req.get("selection"), name)
    sql += clause
    args += params
    if term:
        matches = ["instr(lower(body),?)>0"]
        args += (term,)
        if name not in ("Drift", "Log coverage"):
            for field in ("owner", "peer") if name=="Connections" else ("owner",):
                matches.append(f"""instr(lower({field}),?)>0 OR {field} IN (
                    SELECT rid FROM view_rows WHERE sid=? AND kind='Owners'
                    AND instr(lower(json_extract(body,'$.name')),?)>0)""")
                args += (term, args[0], term)
        sql += " AND ("+" OR ".join(matches)+")"
    def col(key):
        if name=="Drift" and base and key=="change":
            return "change"
        field = "json_extract(body,'$."+key+"')"
        if key in ("subscription","management") and name!="Drift":
            label="name" if key=="subscription" else "management"
            return ("coalesce("+field+",(SELECT json_extract(o.body,'$."+label+"') FROM view_rows o "
                "WHERE o.sid=view_rows.sid AND o.section='Resources' AND o.rid=view_rows.owner AND o.kind='Owners' LIMIT 1))")
        return field
    if req.get("important") and name=="Findings":
        sql += " AND json_extract(body,'$.rating') IN ('Critical','High')"
    if req.get("configured") and name=="Public exposure":
        sql += " AND coalesce(json_extract(body,'$.mechanism'),'') NOT IN ('Infrastructure public IP','PaaS public-vnet-only')"
    for key,value in filters.items():
        if key=="subscription" and name not in ("Drift","Log coverage"):
            sql += " AND (instr(lower(owner),lower(?))>0 OR instr(lower("+col(key)+"),lower(?))>0)"
            args += (value,value)
        elif key in ("rating","severity","id","resourceId","networkId","hubId","owner","remoteId","egress_ip","entry") and not (key=="entry" and name=="Public exposure"):
            if key=="networkId":
                sql += " AND lower("+col(key)+")=lower(?)"
                args += (value,)
                continue
            sql += " AND "+col(key)+"=?"
            args += (value,)
        else:
            sql += " AND instr(lower("+col(key)+"),lower(?))>0"
            args += (value,)
    total = conn.execute("SELECT count(*) FROM ("+sql+")", args).fetchone()[0]
    order = "part,rid" if name == "Drift" and base else "n"
    if sort:
        key = col(sort)
        if sort in ("score","exposureScore","priority","count","settings","spokes","subnets","listeners","publicListeners","ipRules","privateEndpoints") or sort.startswith("n_"):
            key = "CAST("+key+" AS REAL)"
        elif sort in ("rating","severity"):
            key = "CASE "+key+" WHEN 'Critical' THEN 4 WHEN 'High' THEN 3 WHEN 'Medium' THEN 2 WHEN 'Low' THEN 1 ELSE 0 END"
        else:
            key = "lower("+key+")"
        order = key+(" DESC" if req.get("desc") else " ASC")+" NULLS LAST, "+order
    rows = []
    for body, change, prior in conn.execute(sql+" ORDER BY "+order+" LIMIT ? OFFSET ?", (*args,take,offset)):
        row = json.loads(body)
        if change and "change" not in row:
            old = json.loads(prior) if prior else {}
            fields = ", ".join(k for k in sorted(row.keys() | old.keys()) if row.get(k)!=old.get(k)) if old else ""
            row = dict(change=change, fields=fields, **row)
            if old:
                row["before"] = " · ".join(f"{k} = {old.get(k,'—')}" for k in fields.split(", "))
                row["after"] = " · ".join(f"{k} = {row.get(k,'—')}" for k in fields.split(", "))
            row["meaning"] = {"Added":"Newly present in inventory", "Removed":"No longer in inventory",
                              "Changed":"Recorded configuration or metadata changed"}[change]
        rows.append(row)
    return dict(rows=rows,total=total)
