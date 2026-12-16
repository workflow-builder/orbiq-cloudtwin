"""Annotations live outside immutable snapshots."""
import json


def source(s):
    return json.dumps([s["provider"],s["account"],s["scope"]],separators=(",",":"))


def library(conn):
    labels = dict(conn.execute("SELECT id,label FROM labels"))
    views = {k:json.loads(v) for k,v in conn.execute("SELECT source,views FROM saved_views")}
    return dict(labels=labels, views=views)


def edit(conn, req):
    conn.execute("BEGIN IMMEDIATE")
    if req["action"] == "prune":
        ids = req["ids"]
        if not isinstance(ids,list) or not 1 <= len(ids) <= 500:
            raise ValueError("Invalid selection")
        for sid in ids:
            if conn.execute("DELETE FROM snapshots WHERE id=? AND NOT EXISTS(SELECT 1 FROM labels WHERE id=?)",
                            (sid,sid)).rowcount != 1:
                raise ValueError("Snapshot missing or labelled")
        return
    sid = req["id"]
    # Editing a label or a saved scope needs only the immutable header.
    indexed = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='view_meta'").fetchone()
    row = indexed and conn.execute("SELECT account,provider,scope FROM view_meta WHERE sid=?", (sid,)).fetchone()
    if row:
        snapshot = dict(zip(("account","provider","scope"), row))
    else:
        snapshot = json.loads(conn.execute("SELECT payload FROM snapshots WHERE id=?", (sid,)).fetchone()[0])
    if req["action"] == "label":
        label = req["label"]
        if not isinstance(label,str) or len(label)>60:
            raise ValueError("Invalid label")
        if label.strip():
            conn.execute("INSERT OR REPLACE INTO labels VALUES(?,?)",(sid,label.strip()))
        else:
            conn.execute("DELETE FROM labels WHERE id=?",(sid,))
    elif req["action"] == "views":
        views = req["views"]
        if not isinstance(views,list) or len(views)>30:
            raise ValueError("Invalid views")
        conn.execute("INSERT OR REPLACE INTO saved_views VALUES(?,?)",(source(snapshot),json.dumps(views)))
    else:
        raise ValueError("Unknown edit")
