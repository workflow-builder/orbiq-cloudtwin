"""Reapply exposure weights without credentials or the original resource properties."""
from copy import deepcopy


class Weight(int):
    """Preserve factor names across the reference engine's additive score rules."""
    def __new__(cls, value, keys):
        item = super().__new__(cls, value)
        item.keys = keys
        return item

    def __add__(self, other):
        if other == 0 and not isinstance(other, Weight):
            return self
        if isinstance(other, Weight):
            return Weight(int(self) + int(other), self.keys + other.keys)
        return int(self) + other

    __radd__ = __add__


def record(config):
    return {k: Weight(v, (k,)) if type(v) is int and k != "prod_multiplier" else v
            for k, v in config.items()}


def profile(config, overrides=None):
    weights = {k:v for k,v in config.items() if type(v) is int and k!="prod_multiplier"}
    ratings = config["ratings"].copy()
    settings = overrides if overrides is not None else {}
    if not isinstance(settings, dict):
        raise ValueError("Expected a scoring object.")
    for k,v in settings.items():
        if k in weights:
            weights[k] = v
        elif k == "ratings" and isinstance(v,dict) and v.keys() <= ratings.keys():
            ratings.update(v)
        elif k not in ("_comment","prod_multiplier") and (k not in config or v!=config[k]):
            raise ValueError("Only numeric weights, prod_multiplier and ratings can be changed offline.")
    multiplier = settings.get("prod_multiplier", config["prod_multiplier"])
    if (any(type(v) is not int or not 0<=v<=1000 for v in [*weights.values(),*ratings.values()])
            or type(multiplier) not in (int,float) or not 0<=multiplier<=10
            or not ratings["Critical"]>ratings["High"]>ratings["Medium"]):
        raise ValueError("Invalid weights, multiplier or rating thresholds.")
    return dict(weights=weights, ratings=ratings, multiplier=multiplier)


def rollup(resources, review, settings):
    by_owner = {}
    for r in review:
        if (r.get("owner") and r["table"]=="Public exposure" and r.get("mechanism")!="Infrastructure public IP"
                and str(r.get("score","")).isdigit()):
            by_owner.setdefault(r["owner"],[]).append(int(r["score"]))
    for r in resources:
        if r.get("category") in ("Subscription","Account","Project") and r["id"] in by_owner:
            scores=by_owner[r["id"]]
            score=max(scores)+min(20,2*(len(scores)-1))
            rating=next((k for k in ("Critical","High","Medium") if score>=settings["ratings"][k]),"Low")
            r.update(exposure=rating,exposureScore=str(score))


def rescore(snapshot, settings):
    snap = deepcopy(snapshot)
    thresholds = settings["ratings"]
    scores = {}
    total = weighted = 0
    def rating(score):
        return next((k for k in ("Critical","High","Medium") if score>=thresholds[k]), "Low")
    for row in snap.get("review", []):
        if row["table"]!="Public exposure" or not str(row.get("score","")).isdigit():
            continue
        total += 1
        score = int(row["score"])
        if row.get("factors") or "fixedBase" in row:
            base = row.get("fixedBase",0) + sum(settings["weights"][k] for k in row.get("factors",[]))
            score = round(base * (settings["multiplier"] if row.get("environment")=="prd" else 1))
            weighted += 1
        row.update(score=str(score), rating=rating(score))
        if row.get("basis", [""])[0]=="exposure":
            row["basis"][3]=row["rating"]
        key = row.get("resourceId")
        scores[key] = max(scores.get(key,0),score)
    if not total:
        raise ValueError("No scored exposures in this snapshot.")
    for resource in snap["resources"]:
        if resource["id"] in scores:
            score = scores[resource["id"]]
            resource.update(exposure=rating(score), exposureScore=str(score))
    rollup(snap["resources"],snap.get("review",[]),settings)
    snap["scoring"] = settings
    return snap, weighted, total
