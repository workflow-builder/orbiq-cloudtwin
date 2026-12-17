"""Streaming spreadsheet generation for offline reports."""
from collections import defaultdict
from pathlib import Path


def workbook(snapshot, baseline=None, drift=None):
    try:
        from openpyxl import Workbook
        from openpyxl.cell import WriteOnlyCell
        from openpyxl.styles import Font, PatternFill
        from openpyxl.utils import get_column_letter
    except ImportError:
        raise ValueError("Excel export requires openpyxl in the connector's Python environment.") from None
    if __package__:
        from .reports import kpi_rows, compare_rows
        from .views import category
    else:
        from reports import kpi_rows, compare_rows
        from views import category
    doc = Workbook(write_only=True)
    heading = Font(color="FFFFFF",bold=True)
    fill = PatternFill("solid",fgColor="5846DF")

    def sheet(title, headers, rows):
        ws = doc.create_sheet(title)
        ws.freeze_panes = "A2"
        def cell(v,header=False):
            c = WriteOnlyCell(ws,value=v)
            if isinstance(v,str):
                c.data_type = "s"
            if header:
                c.font, c.fill = heading, fill
            return c
        for i in range(1,len(headers)+1):
            ws.column_dimensions[get_column_letter(i)].width = 48 if i==1 else 28
        ws.append([cell(h,True) for h in headers])
        n=1
        for row in rows:
            ws.append([cell(v) if v is not None and v!="" else None for v in row])
            n+=1
        ws.auto_filter.ref = "A1:"+get_column_letter(len(headers))+str(n)

    def records(title, items):
        if not items:
            return
        available = {k for r in items for k in r} - {"basis"}
        fields = [k for k in ("name","type","subscription","owner","region","state","change","fields","before","after","id") if k in available]
        fields.extend(sorted(available.difference(fields)))
        sheet(title,fields,([r.get(k) for k in fields] for r in items))

    metrics = list(kpi_rows(snapshot,baseline))
    info = [(key,snapshot[key]) for key in ("provider","account","scope","capturedAt","id")]
    if baseline:
        info.append(("Compared with",baseline["capturedAt"]))
    sheet("Snapshot",["CloudTwin","Value"],info)
    sheet("KPIs",["Metric","Current","Baseline","Change"],metrics)
    records("CloudTwin", snapshot["resources"])
    groups = defaultdict(list)
    for r in snapshot["resources"]:
        kind = category(r)
        if kind not in ("Inventory","Referenced hub"):
            groups[kind].append(r)
    for r in snapshot.get("review",[]):
        groups[r["table"]].append(r)
    for title, items in groups.items():
        records(title,items)
    records("Connections",snapshot.get("connections"))
    if drift is not None:
        sheet("Drift",["Resource","Type","Change","Field","Before","After","Meaning","ID"],
              ([r.get(k) for k in ("name","type","change","fields","before","after","meaning","id")] for r in drift))
    elif baseline:
        sheet("Drift",["Resource","Field","Before","After","ID"],compare_rows(baseline,snapshot))
    path = Path("cloudtwin-"+snapshot["id"]+".xlsx")
    with path.open("xb") as output:
        doc.save(output)
    return path
