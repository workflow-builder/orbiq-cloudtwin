"""First-seen history for comparable captures. Live activity is handled by activity.py."""
def finding_history(conn, snap):
    """Carry first-seen dates only across captures of the same source."""
    findings = [r for r in snap.get("review", ()) if r.get("fid") and r["table"]=="Findings"]
    if not findings:
        return
    previous = conn.execute("""SELECT m.sid FROM view_meta m JOIN snapshots s ON s.id=m.sid
            WHERE m.account=? AND m.provider=? AND m.scope=? AND s.captured<?
            AND EXISTS(SELECT 1 FROM view_rows r WHERE r.sid=m.sid AND r.section='Subscription risk')
            ORDER BY s.captured DESC,s.rowid DESC LIMIT 1""",
            (snap["account"],snap["provider"],snap["scope"],snap["capturedAt"])).fetchone()
    prior = {}
    if previous:
        prior = dict(conn.execute("""SELECT json_extract(body,'$.fid'),json_extract(body,'$.first_seen')
             FROM view_rows WHERE sid=? AND section='Findings' AND json_extract(body,'$.fid') IS NOT NULL""",previous))
    for item in findings:
        if item.get("first_seen"):
            continue
        item["first_seen"] = prior.get(item["fid"]) or snap["capturedAt"]
        if prior:
            item["new"] = "No" if item["fid"] in prior else "Yes"
