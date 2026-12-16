"""Compare offline rule bodies and classification tables with a local reference checkout."""
import ast
import json
from pathlib import Path
import sys

root=Path(__file__).resolve().parents[1]
reference=Path(sys.argv[1])


def definitions(folder,file):
    tree=ast.parse((folder/"nm"/file).read_text(encoding="utf-8"))
    entries={}
    for node in tree.body:
        if isinstance(node,ast.ClassDef) and node.name=="Analysis":
            for method in node.body:
                if isinstance(method,ast.FunctionDef):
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


def scoring(folder):
    settings=json.loads((folder/"config/scoring.json").read_text())
    settings.pop("_comment",None)
    return settings


if scoring(root)!=scoring(reference):
    raise SystemExit("Scoring differs")
print("Scoring configuration matched")
