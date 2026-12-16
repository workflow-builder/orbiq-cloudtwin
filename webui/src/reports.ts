import { strToU8, zipSync } from "fflate";
import {
  scopedReview,
  reviewKeys,
  reviewFields,
  providerColumns,
  explain,
  type Column,
  keys,
  metrics,
  type Resource,
  type Snapshot,
  type Change,
  type View,
} from "./model";

type Grid = string[][];
export function download(file: string, body: string | Blob | Uint8Array) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    body instanceof Blob
      ? body
      : new Blob([typeof body === "string" ? body : Uint8Array.from(body)]),
  );
  a.download = "ORBIQ-CloudTwin-" + file;
  a.click();
  const url = a.href;
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
const xml = (v: string) =>
  v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
export const csv = (grid: Grid) =>
  grid
    .map((row) =>
      row
        .map(
          (v) =>
            '"' +
            (/^\s*[=+@-]/.test(v) ? "'" : "") +
            v.replaceAll('"', '""') +
            '"',
        )
        .join(","),
    )
    .join("\r\n");
const office =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const sheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rels = (items: string[]) =>
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  items.join("") +
  "</Relationships>";
const relationship = (id: number, type: string, target: string) =>
  '<Relationship Id="r' +
  id +
  '" Type="' +
  office +
  "/" +
  type +
  '" Target="' +
  target +
  '"/>';
// Inline strings keep provider names literal even if they begin with '='.
export function workbook(sheets: Record<string, Grid>) {
  const files: Record<string, Uint8Array> = {};
  const types: string[] = [],
    links: string[] = [],
    names: string[] = [];
  function add(path: string, type: string, data: string) {
    files[path] = strToU8(data);
    types.push(
      '<Override PartName="/' +
        path +
        '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.' +
        type +
        '+xml"/>',
    );
  }
  for (const [name, grid] of Object.entries(sheets)) {
    const id = names.length + 1,
      path = "worksheets/sheet" + id + ".xml";
    names.push(
      '<sheet name="' +
        xml(name) +
        '" sheetId="' +
        id +
        '" r:id="r' +
        id +
        '"/>',
    );
    links.push(relationship(id, "worksheet", path));
    const rows = grid
      .map(
        (row, i) =>
          '<row r="' +
          (i + 1) +
          '">' +
          row
            .map(
              (v, j) =>
                '<c r="' +
                String.fromCharCode(65 + j) +
                (i + 1) +
                '" t="inlineStr"><is><t xml:space="preserve">' +
                xml(v) +
                "</t></is></c>",
            )
            .join("") +
          "</row>",
      )
      .join("");
    add(
      "xl/" + path,
      "worksheet",
      '<worksheet xmlns="' +
        sheet +
        '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="' +
        grid[0].length +
        '" width="28" customWidth="1"/></cols><sheetData>' +
        rows +
        '</sheetData><autoFilter ref="A1:' +
        String.fromCharCode(64 + grid[0].length) +
        grid.length +
        '"/></worksheet>',
    );
  }
  add(
    "xl/workbook.xml",
    "sheet.main",
    '<workbook xmlns="' +
      sheet +
      '" xmlns:r="' +
      office +
      '"><sheets>' +
      names.join("") +
      "</sheets></workbook>",
  );
  files["_rels/.rels"] = strToU8(
    rels([relationship(1, "officeDocument", "xl/workbook.xml")]),
  );
  files["xl/_rels/workbook.xml.rels"] = strToU8(rels(links));
  files["[Content_Types].xml"] = strToU8(
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      types.join("") +
      "</Types>",
  );
  return zipSync(files);
}
export function report(
  format: string,
  s: Snapshot,
  rows: Resource[],
  diff: Change[],
  view: View,
  previous?: Snapshot,
  prior: Resource[] = [],
  fields: Column[] = keys,
  scope?: string[],
) {
  const columns = providerColumns(s.provider);
  const file = s.id + (scope?.length ? ".scope." : ".") + format;
  const ids = new Set(rows.map((r) => r.id));
  const connections = s.connections?.filter(
    (c) => ids.has(c.source) && ids.has(c.target),
  );
  const grid = [
    fields.map((k) => columns[k]),
    ...rows.map((r) => fields.map((k) => r[k] ?? "")),
  ];
  const review = scopedReview(s, rows);
  const audit = [
    [
      "Table",
      columns.subscription + " ID",
      "Name",
      "Count",
      ...reviewKeys.map((k) => reviewFields[k]),
    ],
    ...(review ?? []).map((r) => [
      r.table,
      r.owner ?? "",
      r.name,
      String(r.count),
      ...reviewKeys.map((k) => r[k] ?? ""),
    ]),
  ];
  const drift = [
    ["Resource", "Field", "Before", "After", "ID", "What it means"],
    ...diff.map((d) => [
      d.name,
      d.field,
      d.previous,
      d.current,
      d.id,
      explain(d),
    ]),
  ];
  const previousStats = previous ? metrics(prior) : undefined;
  const stats = [
    ["Metric", "Current", "Baseline"],
    ...metrics(rows).map(([name, value], i) => [
      name,
      String(value),
      previousStats ? String(previousStats[i][1]) : "—",
    ]),
  ];
  const overview = [
    ["ORBIQ CloudTwin", "Scope"],
    ["Source", s.provider],
    ["Account", s.account],
    ["Scope", scope?.length ? s.scope + " · selected branches only" : s.scope],
    ["Captured", s.capturedAt],
    ["Compared with", previous?.capturedAt ?? "None"],
    ["Missing categories", s.missing?.join(", ") || "None reported"],
    ...(s.checks ?? []).map((c) => [
      c.kind,
      "error" in c ? c.error : String(c.count) + " records before filtering",
    ]),
    ["Filter", JSON.stringify(view)],
  ];
  const md = [
    "# ORBIQ CloudTwin",
    s.capturedAt,
    "",
    ...stats.map(
      (row, i) =>
        "| " +
        row.join(" | ") +
        " |" +
        (i === 0 ? "\n| --- | ---: | ---: |" : ""),
    ),
  ].join("\n");
  if (format === "xlsx")
    download(
      file,
      workbook({
        Overview: overview,
        Inventory: grid,
        Changes: drift,
        Connections: [
          ["Source", "Target", "Kind"],
          ...(connections ?? []).map((c) => [c.source, c.target, c.kind]),
        ],
        KPIs: stats,
        Review: audit,
      }),
    );
  if (format === "csv") download(file, csv(grid));
  if (format === "changes.csv") download(file, csv(drift));
  if (format === "md") download(file, md);
  if (format === "json")
    download(
      file,
      JSON.stringify(
        {
          ...s,
          checks: rows.length === s.resources.length ? s.checks : undefined,
          activity: s.activity && {
            ...s.activity,
            events: s.activity.events.filter((e) => ids.has(e.resourceId)),
          },
          resources: rows,
          review,
          connections,
        },
        null,
        2,
      ),
    );
  if (format === "zip")
    download(
      file,
      zipSync({
        [scope?.length ? "scope.json" : "snapshot.json"]: strToU8(
          JSON.stringify(s),
        ),
        ...(scope?.length
          ? { "branches.json": strToU8(JSON.stringify(scope)) }
          : {}),
        "view.json": strToU8(JSON.stringify(view)),
        "inventory.csv": strToU8(csv(grid)),
        "changes.csv": strToU8(csv(drift)),
        "review.csv": strToU8(csv(audit)),
        "KPIs.md": strToU8(md),
      }),
    );
}
