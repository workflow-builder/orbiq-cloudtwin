import { Zip, ZipDeflate, strToU8 } from "fflate";
import { csv, download } from "./reports";
import {
  catalog,
  columnsFor,
  kpiLabels,
  rowValues,
  title,
  type Row,
} from "./reviewColumns";
import type { Browse, Snapshot } from "./model";

type Call = {
  browse: Browse;
  signal: AbortSignal;
  progress: (s: string) => void;
};
type Page = { rows: Row[]; total: number };
export async function* pages(
  c: Call,
  body: Record<string, unknown>,
  local?: Row[],
) {
  let offset = 0;
  do {
    if (c.signal.aborted) throw new Error("Cancelled");
    const result = local
      ? { rows: local.slice(offset, offset + 500), total: local.length }
      : await c.browse<Page>(
          { ...body, op: "table", offset, take: 500 },
          c.signal,
        );
    if (!result.rows.length && offset < result.total)
      throw Error("Incomplete page");
    offset += result.rows.length;
    c.progress(
      body.table +
        " · " +
        offset.toLocaleString() +
        " / " +
        result.total.toLocaleString(),
    );
    yield result.rows;
    if (offset >= result.total) return;
    await new Promise((res) => setTimeout(res, 0));
  } while (true);
}
export async function activeFile(
  c: Call,
  body: Record<string, unknown>,
  local: Row[] | undefined,
  cols: Record<string, string>,
  owners: Map<string, Row>,
  fmt: "csv" | "json",
) {
  const chunks: BlobPart[] = [fmt === "csv" ? csv([Object.values(cols)]) : "["];
  let first = true;
  for await (const rows of pages(c, body, local)) {
    const grid = rows.map((r) => {
      const values = rowValues(r, owners);
      return Object.keys(cols).map((k) => String(values[k] ?? ""));
    });
    chunks.push(
      new Blob([
        fmt === "csv"
          ? "\r\n" + csv(grid)
          : grid
              .map((values) => {
                const start = first ? "" : ",";
                first = false;
                return (
                  start +
                  JSON.stringify(
                    Object.fromEntries(
                      Object.keys(cols).map((k, i) => [k, values[i]]),
                    ),
                  )
                );
              })
              .join(""),
      ]),
    );
  }
  if (fmt === "json") chunks.push("]");
  download(body.table + "." + fmt, new Blob(chunks));
}
export async function kpi(
  c: Call,
  snap: Snapshot,
  branches: string[],
  scope: string,
  prev?: Snapshot,
  drift?: number,
) {
  async function get(id: string) {
    const { groups } = await c.browse<{ groups: Row[] }>(
      { op: "metrics", branches, id },
      c.signal,
    );
    const codes = [
      "EXP-004",
      "EXP-001",
      "EXP-003",
      "NET-006",
      "NET-001",
      "NET-003",
      "NET-005",
      "EXP-007",
      "NET-008",
      "EXP-006",
    ];
    const totals = Array<number>(kpiLabels.length).fill(0);
    let checked = 0,
      settings = 0;
    for (const r of groups) {
      const n = Number(r.count);
      if (r.table === "Log coverage" && r.state === "ok") {
        checked += n;
        if (Number(r.settings) > 0) settings += n;
      }
      if (
        r.table === "Public exposure" &&
        ["Critical", "High"].includes(String(r.rating))
      )
        totals[2] += n;
      if (r.table !== "Findings") continue;
      if (r.rating === "Critical") totals[0] += n;
      if (r.rating === "High") totals[1] += n;
      const i = codes.indexOf(
        r.code === "EXP-008" && r.rating === "High"
          ? "NET-003"
          : String(r.code),
      );
      if (i >= 0) totals[3 + i] += n;
    }
    return [
      ...totals,
      checked ? Math.round((settings * 1000) / checked) / 10 : null,
    ];
  }
  const current = await get(snap.id),
    prior = prev ? await get(prev.id) : null;
  return [
    "### Network exposure KPIs · " + scope,
    "",
    snap.capturedAt + (prev ? " compared with " + prev.capturedAt : ""),
    "",
    "| KPI | Value |" + (prior ? " Previous | Change |" : ""),
    "|---|---:|" + (prior ? "---:|---:|" : ""),
    ...[...kpiLabels, "Checked resources with diagnostic settings (%)"].map(
      (label, i) => {
        const a = current[i],
          b = prior?.[i];
        return (
          "| " +
          label +
          " | " +
          (a ?? "n/a") +
          " |" +
          (prior
            ? " " +
              (b ?? "n/a") +
              " | " +
              (a != null && b != null ? Math.round((a - b) * 10) / 10 : "") +
              " |"
            : "")
        );
      },
    ),
    ...(prev ? ["", "Resource changes · " + (drift ?? "n/a")] : []),
    "",
    "Based on recorded configuration. Check coverage for missing data.",
  ].join("\n");
}
// Compress one page at a time. Only the finished compressed chunks survive a page.
function archive() {
  const parts: BlobPart[] = [];
  let complete = false;
  const zip = new Zip((err, chunk, final) => {
    if (err) throw err;
    parts.push(new Blob([Uint8Array.from(chunk)]));
    complete = final;
  });
  function entry(name: string) {
    const file = new ZipDeflate(name, { level: 1 });
    zip.add(file);
    return (text: string, last = false) => file.push(strToU8(text), last);
  }
  return {
    entry,
    finish(name: string) {
      zip.end();
      if (!complete) throw Error("Incomplete export");
      download(name, new Blob(parts));
    },
  };
}
export async function bundle(c: Call, s: Snapshot) {
  const out = archive(),
    write = out.entry("snapshot.json");
  const { summary, resources, connections, activity, review, ...head } = s;
  write(JSON.stringify(head).slice(0, -1));
  async function section(key: string, table: string, count?: number) {
    write(',"' + key + '":[');
    let n = 0;
    for await (const rows of pages(c, { id: s.id, table })) {
      if (rows.length)
        write((n ? "," : "") + JSON.stringify(rows).slice(1, -1));
      n += rows.length;
    }
    if (count != null && count !== n) throw Error("Archive count mismatch");
    write("]");
  }
  await section(
    "resources",
    "Resources",
    summary?.resources ?? resources.length,
  );
  if (connections || summary?.connections)
    await section(
      "connections",
      "Connections",
      summary?.connections ?? connections?.length,
    );
  if (review || summary?.review)
    await section("review", "Review rows", summary?.review ?? review?.length);
  if (activity) {
    const { events, ...meta } = activity;
    write(',"activity":' + JSON.stringify(meta).slice(0, -1));
    await section("events", "Activity");
    write("}");
  }
  write("}", true);
  out.entry("KPIs.md")(await kpi(c, s, [], "Full snapshot"), true);
  out.finish(s.id + ".zip");
}
const xml = (v: unknown) =>
  String(v ?? "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const office =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const sheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rels = (body: string) =>
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  body +
  "</Relationships>";
const rel = (id: number, type: string, path: string) =>
  '<Relationship Id="r' +
  id +
  '" Type="' +
  office +
  "/" +
  type +
  '" Target="' +
  path +
  '"/>';
export async function excel(
  c: Call,
  s: Snapshot,
  branches: string[],
  scope: string,
  subs: Row[],
  owners: Map<string, Row>,
  previous?: Snapshot,
  drift?: number,
) {
  const out = archive();
  let index = 0,
    links = "",
    names = "",
    types = "";
  function start(label: string) {
    const id = ++index,
      path = "worksheets/sheet" + id + ".xml";
    names +=
      '<sheet name="' +
      xml(label) +
      '" sheetId="' +
      id +
      '" r:id="r' +
      id +
      '"/>';
    links += rel(id, "worksheet", path);
    types +=
      '<Override PartName="/xl/' +
      path +
      '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
    const write = out.entry("xl/" + path);
    write(
      '<worksheet xmlns="' +
        sheet +
        '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="32" width="24" customWidth="1"/></cols><sheetData>',
    );
    let n = 0;
    return {
      add(grid: unknown[][]) {
        write(
          grid
            .map(
              (row) =>
                '<row r="' +
                ++n +
                '">' +
                row
                  .map(
                    (v, i) =>
                      '<c r="' +
                      String.fromCharCode(65 + i) +
                      n +
                      '" t="inlineStr"><is><t xml:space="preserve">' +
                      xml(v) +
                      "</t></is></c>",
                  )
                  .join("") +
                "</row>",
            )
            .join(""),
        );
      },
      end() {
        write("</sheetData></worksheet>", true);
      },
    };
  }
  const overview = start("KPIs");
  overview.add(
    (await kpi(c, s, branches, scope, previous, drift))
      .split("\n")
      .map((line) =>
        line.startsWith("|") ? line.split("|").slice(1, -1) : [line],
      ),
  );
  overview.end();
  for (const key of Object.keys(catalog)) {
    if (key === "Drift" && !previous) continue;
    const page = start(title(key, s.provider)),
      cols = columnsFor(key, [], s.provider);
    page.add([Object.values(cols)]);
    for await (const rows of pages(
      c,
      {
        id: s.id,
        branches,
        table: key,
        base: key === "Drift" ? previous?.id : undefined,
      },
      key === "Risk" ? subs : undefined,
    )) {
      page.add(
        rows.map((row) => {
          const r = rowValues(row, owners);
          return Object.keys(cols).map((k) => r[k]);
        }),
      );
    }
    page.end();
  }
  out.entry("xl/workbook.xml")(
    '<workbook xmlns="' +
      sheet +
      '" xmlns:r="' +
      office +
      '"><sheets>' +
      names +
      "</sheets></workbook>",
    true,
  );
  out.entry("_rels/.rels")(
    rels(rel(1, "officeDocument", "xl/workbook.xml")),
    true,
  );
  out.entry("xl/_rels/workbook.xml.rels")(rels(links), true);
  out.entry("[Content_Types].xml")(
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      types +
      "</Types>",
    true,
  );
  out.finish(s.id + ".xlsx");
}
