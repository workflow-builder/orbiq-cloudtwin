"""Compile the selected node or link into a bound predicate on indexed facts."""
import json
import re
if __package__:
    from .assessment import config
else:
    from assessment import config

RULES = config("selection.json")


def rule_map(selection):
    if not selection:
        return {}
    if not isinstance(selection, dict) or selection.get("kind") not in RULES:
        raise ValueError("Invalid selection")
    for field in ("local","remote","value"):
        value = selection.get(field,"")
        if not isinstance(value,str) or len(value)>4096:
            raise ValueError("Invalid selection identifier")
    for field in ("left","right"):
        ids=selection.get(field,[])
        if not isinstance(ids,list) or len(ids)>20000 or any(not isinstance(v,str) or len(v)>4096 for v in ids):
            raise ValueError("Invalid selection members")
    return RULES[selection["kind"]]


def predicate(selection, table):
    template = rule_map(selection).get(table)
    if not template:
        return "", ()
    args=[]
    def bind(match):
        prefix, name = match.groups()
        if prefix=="@":
            return "owner" if name=="owner" else "json_extract(body,'$."+name+"')"
        if prefix=="#":
            args.append(json.dumps(selection.get(name,[])))
            return "(SELECT value FROM json_each(?))"
        args.append(selection.get(name,""))
        return "?"
    return " AND ("+re.sub(r"([@:#])([a-zA-Z_][a-zA-Z_0-9]*)",bind,template)+")",tuple(args)
