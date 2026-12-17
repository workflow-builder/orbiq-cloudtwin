"""Compare offline rule bodies and classification tables with a local reference checkout."""
import ast
import json
from pathlib import Path
import sys

root=Path(__file__).resolve().parents[1]
reference=Path(sys.argv[1])


def definitions(folder,file):
    source=(folder/"nm"/file).read_text(encoding="utf-8")
    if file=="analyze.py" and folder==reference:
        # Do not infer a tenant for an unreadable network, or sort missing regions.
        source=source.replace('"tenant": self.tenant_of(sub_of(rid)) or self.home_tenant}',
                              '"tenant": self.tenant_of(sub_of(rid)) or "unknown"}')
        source=source.replace('sorted({v["location"] for v in vs})',
                              'sorted({v["location"] for v in vs if v.get("location")})')
    tree=ast.parse(source)
    entries={}
    for node in tree.body:
        if isinstance(node,ast.ClassDef) and node.name=="Analysis":
            for method in node.body:
                if isinstance(method,ast.FunctionDef):
                    if method.name=="infer_env":
                        # The environment classifier is shared with snapshot import.
                        if folder==root:
                            wrapper=ast.parse('return infer_environment(name, tags, mgpath, self.cfg["environment_tokens"])')
                            if ast.dump(ast.Module(body=method.body,type_ignores=[]))!=ast.dump(wrapper):
                                raise SystemExit("Environment classifier arguments differ")
                            method=next(fn for fn in tree.body if getattr(fn,"name","")=="infer_environment")
                        body=ast.unparse(method.body).replace("self.cfg['environment_tokens']", "tokens")
                        entries["infer_env"]=ast.dump(ast.parse(body))
                    else:
                        entries[method.name]=ast.dump(method)
        if isinstance(node,ast.FunctionDef) and node.name!="run":
            entries[node.name]=ast.dump(node)
        if isinstance(node,ast.Assign) and isinstance(node.targets[0],ast.Name):
            entries[node.targets[0].id]=ast.dump(node)
    return entries


for file in ("analyze.py","queries.py"):
    expected=definitions(reference,file)
    actual=definitions(root,file)
    # CloudTwin resolves arbitrary-depth trees and owns its SQLite history and output projection.
    for name in ("hierarchy","history","write"):
        expected.pop(name,None)
    for name,body in expected.items():
        if actual.get(name)!=body:
            raise SystemExit(f"{file} differs in {name}")
    print(file,len(expected),"reference definitions matched")


missing={f.name for f in (reference/"nm").glob("*.py") if not (root/"nm"/f.name).is_file()}
if missing:
    raise SystemExit(f"Missing modules {sorted(missing)}")

tree=ast.parse((reference/"nm/diff.py").read_text(encoding="utf-8"))
specs=next(n.value for n in tree.body if isinstance(n,ast.Assign) and getattr(n.targets[0],"id","")=="SPECS")
rules={}
for key,entry in zip(specs.keys,specs.values):
    identity,fields,_,label=entry.elts
    keys=ast.literal_eval(identity)
    rules[ast.literal_eval(key)]=dict(label=ast.literal_eval(label),keys=[keys] if isinstance(keys,str) else list(keys),
                                     fields=ast.literal_eval(fields))
if rules!=json.loads((root/"config/network-drift.json").read_text()):
    raise SystemExit("Network drift specification differs")
print(len(rules),"drift specifications and reference module inventory matched")


def scoring(folder):
    settings=json.loads((folder/"config/scoring.json").read_text())
    settings.pop("_comment",None)
    return settings


if scoring(root)!=scoring(reference):
    raise SystemExit("Scoring differs")
print("Scoring configuration matched")

# Optional read-only round trip. Print counts only, never names, IDs or settings.
if "--snapshots" in sys.argv:
    import sqlite3
    from contextlib import closing
    from collections import Counter
    sys.path.insert(0,str(root))
    from nm import reports, assessment, scoring
    profile=scoring.profile(assessment.config())
    for path in sorted((reference/"snapshots").glob("*.sqlite")):
        with closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True)) as conn:
            conn.execute("PRAGMA trusted_schema=OFF")
            original=ast.parse((reference/"nm/diff.py").read_text(encoding="utf-8"))
            kpis=next(n.value for n in original.body if isinstance(n,ast.Assign) and n.targets[0].id=="KPI_DEFS")
            expected_kpis={label:conn.execute(sql.format(s="1=1")).fetchone()[0] for _,label,sql in ast.literal_eval(kpis)}
            if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='diag'").fetchone() and conn.execute("SELECT count(*) FROM diag").fetchone()[0]:
                checked,ok=conn.execute("SELECT count(*),sum(n_settings>0) FROM diag WHERE status='ok'").fetchone()
                if checked:
                    expected_kpis["Checked resources with diagnostic settings (%)"]=round(100*ok/checked,1)
            inferred=conn.execute("SELECT count(*) FROM hubs WHERE readable=0").fetchone()[0]
            expected=Counter(conn.execute("SELECT mechanism,score,rating FROM exposure"))
            owners=Counter(conn.execute("SELECT score,exposure_rating FROM subs WHERE exposure_rating IS NOT NULL AND exposure_rating!=''"))
        _,rows,_,_,review=reports.read_inventory(path,with_review=True)
        actual_kpis=reports.metrics(dict(resources=rows,review=review))
        if any(actual_kpis.get(label)!=value for label,value in expected_kpis.items()):
            raise SystemExit("Report KPI totals differ")
        print(len(expected_kpis),"network KPI totals matched")
        references={r["id"] for r in rows if r.get("category")=="Hub"}
        hub_ids={r["hubId"] for r in review if r["table"]=="Hubs" and r.get("state")=="Inferred"}
        if len(references|hub_ids)!=inferred or not references.issubset(hub_ids):
            raise SystemExit("Inferred hub coverage differs from the map")
        print("Inferred hub identities matched",inferred)
        snapshot,n,total=scoring.rescore(dict(resources=rows,review=review),profile)
        actual=Counter((r["mechanism"],int(r["score"]),r["rating"]) for r in snapshot["review"] if r["table"]=="Public exposure")
        after=Counter((int(r["exposureScore"]),r["exposure"]) for r in snapshot["resources"] if r.get("category")=="Subscription" and "exposureScore" in r)
        print("Offline inputs",n,"of",total,"exposure differences",sum((expected-actual).values()),"subscription differences",sum((owners-after).values()))
        if actual!=expected or after!=owners or n!=total:
            raise SystemExit("Review differs from recorded scores")
