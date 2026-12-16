import { ScopeTree } from "./ScopeTree";
import React, { useState } from "react";
import { ArrowDown, ArrowUp, Download, SlidersHorizontal } from "lucide-react";
import { Hierarchy } from "./Hierarchy";
import { report } from "./reports";
import {
  columns,
  keys,
  facets,
  emptyView,
  matches,
  metrics,
  source,
  changes,
  viewSchema,
  type Edit,
  type Library,
  type Snapshot,
  type Resource,
  type View,
  type Column,
} from "./model";

const display = (s: Snapshot) =>
  new Date(s.capturedAt).toLocaleString() + " · " + s.id.slice(0, 6);
type Props = {
  series: Snapshot[];
  snap: Snapshot;
  tab: string;
  dark: boolean;
  show: (tab: string) => void;
  select: (id: string) => void;
  library: Library;
  edit: (e: Edit) => Promise<void>;
  loadMore?: () => void;
};
function InventoryTable({
  rows,
  active,
  pick,
  available,
}: {
  rows: Resource[];
  active: string;
  pick: (r: Resource) => void;
  available: Column[];
}) {
  const [order, move] = useState(keys),
    [hidden, hide] = useState<Column[]>(["id", "management"]),
    [sort, orderBy] = useState<Column>("name"),
    [reverse, flip] = useState(false),
    [term, filter] = useState<Partial<Record<Column, string>>>({});
  const visible = order.filter(
    (k) => available.includes(k) && !hidden.includes(k),
  );
  const sorted = rows
    .filter((r) =>
      visible.every(
        (k) => !term[k] || r[k]?.toLowerCase().includes(term[k]!.toLowerCase()),
      ),
    )
    .sort(
      (a, b) =>
        (reverse ? -1 : 1) *
        (a[sort] ?? "").localeCompare(b[sort] ?? "", undefined, {
          numeric: true,
        }),
    );
  return (
    <>
      <details className="ct-settings">
        <summary>Columns & order · {sorted.length} matching rows</summary>
        {order
          .filter((k) => available.includes(k))
          .map((k) => (
            <div className="ct-row" key={k}>
              <label>
                <input
                  type="checkbox"
                  disabled={k === "name"}
                  checked={!hidden.includes(k)}
                  onChange={() =>
                    hide(
                      hidden.includes(k)
                        ? hidden.filter((v) => v !== k)
                        : [...hidden, k],
                    )
                  }
                />
                {columns[k]}
              </label>
              <button
                onClick={() => move([k, ...order.filter((v) => v !== k)])}
              >
                Move first
              </button>
            </div>
          ))}
      </details>
      <div className="ct-table">
        <table>
          <thead>
            <tr>
              {visible.map((k) => (
                <th
                  key={k}
                  aria-sort={
                    sort === k ? (reverse ? "descending" : "ascending") : "none"
                  }
                >
                  <button
                    onClick={() => {
                      flip(sort === k && !reverse);
                      orderBy(k);
                    }}
                  >
                    {columns[k]}
                    {sort === k && (reverse ? <ArrowDown /> : <ArrowUp />)}
                  </button>
                  <input
                    aria-label={"Filter " + columns[k]}
                    value={term[k] ?? ""}
                    placeholder="Filter"
                    onChange={(e) => filter({ ...term, [k]: e.target.value })}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.id} className={active === r.id ? "ct-highlight" : ""}>
                {visible.map((k) => (
                  <td key={k}>
                    {k === "name" ? (
                      <button onClick={() => pick(r)}>{r.name}</button>
                    ) : (
                      (r[k] ?? "—")
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function History({
  snap,
  series,
  select,
  library,
  loadMore,
  save,
}: Props & { save: (e: Edit) => Promise<boolean> }) {
  const [checked, mark] = useState(false),
    [days, age] = useState("90"),
    [review, preview] = useState<string[]>([]);
  return (
    <>
      <div className="ct-panel">
        <h3>Snapshot retention</h3>
        <p>
          Labels protect snapshots from pruning. The most recent snapshot in
          this source is always kept.
        </p>
        <div className="ct-row">
          Older than{" "}
          <input
            aria-label="Age in days"
            type="number"
            min="1"
            value={days}
            onChange={(e) => {
              age(e.target.value);
              preview([]);
              mark(false);
            }}
          />{" "}
          days
          <button
            disabled={!Number.isInteger(+days) || +days < 1}
            onClick={() => {
              mark(true);
              preview(
                series
                  .slice(1)
                  .filter(
                    (s) =>
                      !library.labels[s.id] &&
                      Date.parse(s.capturedAt) <
                        Date.now() - Number(days) * 86400000,
                  )
                  .slice(0, 500)
                  .map((s) => s.id),
              );
            }}
          >
            Preview pruning
          </button>
          {checked && !review.length && <span>No eligible snapshots.</span>}
          {review.length > 0 && (
            <>
              <button
                onClick={() => {
                  preview([]);
                  mark(false);
                }}
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  if (await save({ action: "prune", ids: review })) {
                    preview([]);
                    mark(false);
                    select(series[0].id);
                  }
                }}
              >
                Permanently delete {review.length} marked
              </button>
            </>
          )}
        </div>
      </div>
      {series.map((s) => (
        <form
          key={s.id + library.labels[s.id]}
          className="ct-tools"
          onSubmit={async (e) => {
            e.preventDefault();
            const label = String(
              new FormData(e.currentTarget).get("label"),
            ).trim();
            if (await save({ action: "label", id: s.id, label })) preview([]);
          }}
        >
          <b>
            {review.includes(s.id) ? "Marked for deletion · " : ""}
            {display(s)}
          </b>{" "}
          {s.resources.length} records
          <input
            name="label"
            aria-label={"Label " + s.id}
            placeholder="Optional label"
            maxLength={60}
            defaultValue={library.labels[s.id] ?? ""}
          />
          <button>Save label</button>
          <button
            type="button"
            aria-pressed={snap.id === s.id}
            onClick={() => select(s.id)}
          >
            View snapshot
          </button>
        </form>
      ))}
      {loadMore && <button onClick={loadMore}>Load earlier snapshots</button>}
    </>
  );
}

export function Review(props: Props) {
  const { series, snap, tab, dark, show, select, library, edit } = props;
  const [baseline, compare] = useState(""),
    [view, setView] = useState<View>(emptyView),
    [focus, pick] = useState(""),
    [changedOnly, changesOnly] = useState(false),
    [panel, setPanel] = useState("Selection"),
    [message, notify] = useState("");
  const older = series.slice(series.indexOf(snap) + 1),
    previous = older.find((s) => s.id === baseline) ?? older[0];
  const options = library.views[source(snap)] ?? [];
  const diff = changes(snap, previous);
  const current = snap.resources.filter((r) => matches(r, view)),
    prior = previous?.resources.filter((r) => matches(r, view)) ?? [];
  const index = new Map(current.map((r) => [r.id, r]));
  const ids = new Set([...current, ...prior].map((r) => r.id));
  const scoped = diff.filter((d) => ids.has(d.id)),
    changed = new Set(scoped.map((d) => d.id));
  const rows =
    changedOnly && previous
      ? current.filter((r) => changed.has(r.id))
      : current;
  const available = keys.filter((k) => snap.resources.some((r) => !!r[k]));
  const group = available.includes(view.group) ? view.group : "type";
  const detail = rows.find((r) => r.id === focus) ?? rows[0];
  const selectedChanges = scoped.filter((d) => d.id === detail?.id);
  const label = (s: Snapshot) =>
    [library.labels[s.id], display(s)].filter(Boolean).join(" · ");
  function locate(r: Resource) {
    pick(r.id);
    setPanel("Selection");
    show("Topology");
  }
  async function save(e: Edit) {
    try {
      await edit(e);
      notify(e.action === "prune" ? "Pruned selected snapshots." : "Saved.");
      return true;
    } catch {
      notify(
        "Could not save. Refresh to check the current history and try again.",
      );
      return false;
    }
  }
  function saveView() {
    const parsed = viewSchema.safeParse({ ...view, name: view.name.trim() });
    if (!parsed.success)
      return notify("Enter a view name and select up to 100 values per field.");
    const views = [
      ...options.filter((v) => v.name !== parsed.data.name),
      parsed.data,
    ];
    if (views.length > 30)
      return notify("Remove a saved view before adding another.");
    void save({ action: "views", id: snap.id, views });
  }
  function exportFile(format: string) {
    report(format, snap, current, scoped, view, previous, prior);
  }
  const stats = metrics(current),
    priorStats = metrics(prior);
  const coverage = [
    ...new Set([...(snap.missing ?? []), ...(previous?.missing ?? [])]),
  ];
  return (
    <>
      <div className="ct-tools">
        <label>
          Snapshot{" "}
          <select
            aria-label="Snapshot"
            value={snap.id}
            onChange={(e) => select(e.target.value)}
          >
            {series.map((s) => (
              <option key={s.id} value={s.id}>
                {label(s)}
              </option>
            ))}
          </select>
        </label>
        {!!previous && (
          <label>
            Compare with{" "}
            <select
              aria-label="Baseline"
              value={previous.id}
              onChange={(e) => compare(e.target.value)}
            >
              {older.map((s) => (
                <option key={s.id} value={s.id}>
                  {label(s)}
                </option>
              ))}
            </select>
          </label>
        )}
        <button className="ct-right" onClick={() => exportFile("csv")}>
          <Download />
          CSV
        </button>
        <button onClick={() => exportFile("json")}>JSON</button>
      </div>
      {message && (
        <div className="ct-note" role="status">
          {message}
        </div>
      )}
      {tab === "Snapshots" ? (
        <History {...props} save={save} />
      ) : (
        <>
          <div className="ct-tools">
            <input
              aria-label="Filter resources"
              maxLength={150}
              placeholder="Search inventory"
              value={view.search}
              onChange={(e) => setView({ ...view, search: e.target.value })}
            />
            <label>
              Group by{" "}
              <select
                aria-label="Group by"
                value={group}
                onChange={(e) =>
                  setView({ ...view, group: e.target.value as View["group"] })
                }
              >
                {facets
                  .filter((k) => available.includes(k))
                  .map((k) => (
                    <option key={k} value={k}>
                      {columns[k]}
                    </option>
                  ))}
              </select>
            </label>
            <small>
              {current.length} of {snap.resources.length} records
            </small>
            <button
              onClick={() => {
                setView(emptyView);
                changesOnly(false);
                pick("");
                notify("");
              }}
            >
              Reset scope
            </button>
          </div>
          <details className="ct-settings">
            <summary>
              <SlidersHorizontal /> Filters & saved views ·{" "}
              {Object.values(view.filters).flat().length} selected
            </summary>
            <div className="ct-row">
              <input
                placeholder="View name"
                aria-label="View name"
                value={view.name}
                maxLength={60}
                onChange={(e) => setView({ ...view, name: e.target.value })}
              />
              <button onClick={saveView}>Save view</button>
              {options.map((v) => (
                <span key={v.name}>
                  <button onClick={() => setView(v)}>{v.name}</button>
                  <button
                    aria-label={"Remove " + v.name}
                    onClick={() =>
                      save({
                        action: "views",
                        id: snap.id,
                        views: options.filter((o) => o.name !== v.name),
                      })
                    }
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
            <ScopeTree
              resources={snap.resources}
              view={view}
              update={setView}
            />
            <div className="ct-facets">
              {facets
                .filter((k) => available.includes(k) || view.filters[k]?.length)
                .map((k) => {
                  const values = view.filters[k] ?? [];
                  return (
                    <fieldset key={k}>
                      <legend>{columns[k]}</legend>
                      {[
                        ...new Set([
                          ...values,
                          ...snap.resources.map((r) => r[k] ?? "Unreported"),
                        ]),
                      ]
                        .sort()
                        .map((v) => (
                          <label key={v}>
                            <input
                              type="checkbox"
                              checked={values.includes(v)}
                              onChange={() =>
                                setView({
                                  ...view,
                                  filters: {
                                    ...view.filters,
                                    [k]: values.includes(v)
                                      ? values.filter((x) => x !== v)
                                      : [...values, v],
                                  },
                                })
                              }
                            />
                            {v}
                          </label>
                        ))}
                    </fieldset>
                  );
                })}
            </div>
          </details>
          {tab === "Topology" && (
            <>
              <div className="ct-tools">
                <b>{snap.scope}</b>
                <small>
                  Scope →{" "}
                  {group === "type" &&
                  rows.length > 0 &&
                  rows.every((r) => r.category)
                    ? "Category → "
                    : ""}
                  {columns[group]} → Resource
                </small>
                {previous && (
                  <button
                    className="ct-right"
                    aria-pressed={changedOnly}
                    onClick={() => changesOnly(!changedOnly)}
                  >
                    Changes only · {changed.size}
                  </button>
                )}
                <button onClick={() => show("Coverage")}>
                  Coverage
                  {coverage.length ? " · " + coverage.length + " gaps" : ""}
                </button>
              </div>
              {rows.length ? (
                <Hierarchy
                  key={JSON.stringify([
                    snap.id,
                    group,
                    view.filters,
                    view.search,
                    changedOnly,
                  ])}
                  group={group}
                  rows={rows}
                  dark={dark}
                  selected={detail.id}
                  pick={locate}
                  scope={snap.scope}
                  file={snap.id}
                  changed={changed}
                />
              ) : (
                <p className="ct-panel">
                  {snap.resources.length === 0
                    ? "This snapshot contains zero records. Open Overview to see what was checked."
                    : "No current records match. Reset the scope or check Changes."}
                </p>
              )}
              <div className="ct-tools">
                {["Selection", "Inventory", "Hide panel"].map((n) => (
                  <button
                    key={n}
                    aria-pressed={panel === n}
                    onClick={() => setPanel(n)}
                  >
                    {n}
                  </button>
                ))}
              </div>
              {panel === "Selection" && detail && (
                <>
                  <div className="ct-detail">
                    {available.map((k) => (
                      <div key={k}>
                        <small>{columns[k].toUpperCase()}</small>
                        <b>{detail[k] ?? "—"}</b>
                      </div>
                    ))}
                  </div>
                  {selectedChanges.map((d) => (
                    <div className="ct-note" key={d.field}>
                      Δ {d.field} · {d.previous} → {d.current}
                    </div>
                  ))}
                </>
              )}
              {panel === "Inventory" && (
                <InventoryTable
                  available={available}
                  rows={rows}
                  active={detail?.id}
                  pick={locate}
                />
              )}
              <div className="ct-note">
                Lines represent inventory membership. Δ marks a difference from
                the baseline. Image exports include the displayed page.
              </div>
            </>
          )}
          {tab === "Resources" && (
            <InventoryTable
              rows={current}
              available={available}
              active={detail?.id}
              pick={(r) => {
                changesOnly(false);
                locate(r);
              }}
            />
          )}
          {tab === "Changes" &&
            (!previous ? (
              <p className="ct-panel">No earlier snapshot in this scope.</p>
            ) : (
              <>
                <div className="ct-tools">
                  {scoped.length} changes · {changed.size} records
                  <button onClick={() => exportFile("changes.csv")}>
                    Changes CSV
                  </button>
                  <button
                    onClick={() => {
                      changesOnly(true);
                      show("Topology");
                    }}
                  >
                    Open changes on map
                  </button>
                </div>
                {coverage.length > 0 && (
                  <div className="ct-note">
                    Excluded missing categories · {coverage.join(", ")}
                  </div>
                )}
                <div className="ct-table">
                  <table>
                    <thead>
                      <tr>
                        <th>Resource</th>
                        <th>Field</th>
                        <th>Before</th>
                        <th>After</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scoped.map((d) => {
                        const r = index.get(d.id);
                        return (
                          <tr key={d.id + d.field}>
                            <td>
                              {r ? (
                                <button onClick={() => locate(r)}>
                                  {d.name}
                                </button>
                              ) : (
                                d.name
                              )}
                            </td>
                            <td>{d.field}</td>
                            <td>{d.previous}</td>
                            <td>{d.current}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="ct-note">
                  Visibility can change with permissions. Missing records do not
                  confirm deletion.
                </p>
              </>
            ))}
          {tab === "Coverage" && (
            <div className="ct-panel">
              <h3>Data coverage</h3>
              <p>
                {snap.account === "legacy-summary"
                  ? "Legacy aggregate counts only. State holds the recorded count."
                  : snap.account === "legacy-inventory"
                    ? "Selected inventory tables from a completed local snapshot."
                    : snap.account === "demo"
                      ? "Fictional demo data."
                      : {
                          azure: "Resources in one Azure resource group.",
                          aws: "Logical resources in one CloudFormation stack.",
                          gcp:
                            snap.scope === "project-wide"
                              ? "Compute Engine, Cloud Run, Cloud SQL and Cloud Storage in the selected project."
                              : "Compute Engine instances only.",
                        }[snap.provider]}
              </p>
              <p>
                Missing categories ·{" "}
                {snap.missing?.join(", ") || "None reported"}
              </p>
              <p>
                Records show what the collecting account could read at capture
                time. Inventory alone cannot establish completeness or network
                reachability.
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>Reported</th>
                    <th>Unavailable</th>
                  </tr>
                </thead>
                <tbody>
                  {available.map((k) => {
                    const n = current.filter(
                      (r) => r[k] && r[k] !== "Unreported",
                    ).length;
                    return (
                      <tr key={k}>
                        <td>{columns[k]}</td>
                        <td>{n}</td>
                        <td>{current.length - n}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {tab === "Reports" && (
            <div className="ct-panel">
              <h3>Periodic review</h3>
              <p>
                {view.name || snap.scope} · {label(snap)}
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Inventory KPI</th>
                    <th>Current</th>
                    <th>Baseline</th>
                    <th>Change</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.map(([name, n], i) => (
                    <tr key={name}>
                      <td>{name}</td>
                      <td>{n}</td>
                      <td>{previous ? priorStats[i][1] : "—"}</td>
                      <td>{previous ? n - priorStats[i][1] : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="ct-row">
                <button
                  className="ct-primary"
                  onClick={() => exportFile("xlsx")}
                >
                  Excel workbook
                </button>
                <button onClick={() => exportFile("md")}>KPI Markdown</button>
                <button onClick={() => exportFile("zip")}>
                  Full snapshot ZIP
                </button>
              </div>
              <p>
                CSV, JSON, KPIs and Excel follow the scope filters. The ZIP
                includes the full snapshot, current view and scoped reports.
                Publishing also sends the full snapshot.
              </p>
            </div>
          )}
        </>
      )}
    </>
  );
}
