import { Overview } from "./Overview";
import { labels } from "./model";
import { CloudMark } from "./CloudMark";
import type { Item } from "./topology";
import { ScopeTree } from "./ScopeTree";
import React, { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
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
  controls: React.ReactNode;
  connect?: () => void;
  sources: Snapshot[];
  demo?: boolean;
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
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData("text/plain", k)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = e.dataTransfer.getData("text/plain") as Column;
                    if (!order.includes(from) || from === k) return;
                    const next = order.filter((v) => v !== from);
                    next.splice(order.indexOf(k), 0, from);
                    move(next);
                  }}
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
  const {
    series,
    snap,
    select,
    library,
    edit,
    controls,
    sources,
    connect,
    demo,
  } = props;
  const initial: View = {
    ...emptyView,
    group: snap.resources.some((r) => r.management)
      ? "management"
      : snap.resources.some((r) => r.category)
        ? "category"
        : "type",
  };
  const [tab, setTab] = useState(
      snap.missing?.length || !snap.resources.length ? "Overview" : "Resources",
    ),
    [baseline, compare] = useState(""),
    [view, setView] = useState<View>(initial),
    [choice, choose] = useState<Item>(),
    [focus, pick] = useState<Resource>(),
    [changedOnly, changesOnly] = useState(false),
    [message, notify] = useState(""),
    [height, resize] = useState(58),
    [full, maximize] = useState(false),
    [levels, setLevels] = useState(true),
    [links, setLinks] = useState(true),
    [types, filterTypes] = useState<string[]>([]),
    [drawer, details] = useState<Resource>(),
    [side, sidebar] = useState(false);
  const older = series.slice(series.indexOf(snap) + 1);
  const previous =
    baseline === "none"
      ? undefined
      : (older.find((s) => s.id === baseline) ?? older[0]);
  const options = library.views[source(snap)] ?? [];
  const label = (s: Snapshot) =>
    [library.labels[s.id], display(s)].filter(Boolean).join(" · ");
  const available = keys.filter((k) => snap.resources.some((r) => !!r[k]));
  const group = available.includes(view.group) ? view.group : "type";
  const key = JSON.stringify([
    snap.id,
    view.search,
    view.filters,
    group,
    levels,
    types,
    links,
  ]);
  const { current, prior, scoped, index, changed, rows, connections, shown } =
    React.useMemo(() => {
      const current = snap.resources.filter((r) => matches(r, view));
      const prior = previous?.resources.filter((r) => matches(r, view)) ?? [];
      const index = new Map(current.map((r) => [r.id, r]));
      const ids = new Set([...current, ...prior].map((r) => r.id));
      const scoped = changes(snap, previous).filter((d) => ids.has(d.id));
      const changed = new Set(scoped.map((d) => d.id));
      const rows = current.filter((r) => !types.includes(r.type));
      const visible = new Set(rows.map((r) => r.id));
      const connections = (snap.connections ?? []).filter(
        (c) => index.has(c.source) && index.has(c.target),
      );
      const shown = links
        ? connections.filter(
            (c) => visible.has(c.source) && visible.has(c.target),
          )
        : [];
      return {
        current,
        prior,
        scoped,
        index,
        changed,
        rows,
        connections,
        shown,
      };
    }, [key, previous?.id]);
  React.useEffect(() => {
    choose(undefined);
    pick(undefined);
    details(undefined);
    notify("");
  }, [view.search, JSON.stringify(view.filters), group, levels, links]);
  function show(t: string) {
    setTab(t === "Topology" ? "Resources" : t);
    maximize(false);
  }
  function locate(r: Resource) {
    changesOnly(false);
    if (types.includes(r.type)) filterTypes(types.filter((t) => t !== r.type));
    pick(r);
    details(r);
  }
  function selectBox(i?: Item) {
    choose(i);
    pick(undefined);
    details(undefined);
    show(i ? "Selection" : "Resources");
  }
  function reset() {
    setView(initial);
    filterTypes([]);
    setLinks(true);
    setLevels(true);
    changesOnly(false);
    selectBox();
  }
  function toggle(field: Column, value: string) {
    const list = view.filters[field] ?? [];
    setView({
      ...view,
      filters: {
        ...view.filters,
        [field]: list.includes(value)
          ? list.filter((v) => v !== value)
          : [...list, value],
      },
    });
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
  function saveView(name: string) {
    const parsed = viewSchema.safeParse({ ...view, name });
    if (!parsed.success)
      return notify("Enter a view name and select up to 100 values per field.");
    const views = [
      ...options.filter((v) => v.name !== parsed.data.name),
      parsed.data,
    ];
    if (views.length > 30)
      return notify("Remove a saved view before adding another.");
    void save({ action: "views", id: snap.id, views }).then((ok) => {
      if (ok) setView(parsed.data);
    });
  }
  function exportFile(format: string) {
    report(format, snap, current, scoped, view, previous, prior);
  }
  const stats = metrics(current),
    priorStats = metrics(prior);
  const coverage = [
    ...new Set([...(snap.missing ?? []), ...(previous?.missing ?? [])]),
  ];
  const typeCounts = new Map<string, number>();
  for (const r of snap.resources)
    typeCounts.set(r.type, (typeCounts.get(r.type) ?? 0) + 1);
  const resourceTypes = [...new Set(current.map((r) => r.type))].sort();
  const subsets: [string, Resource[]][] = [
    ["Subscriptions", current.filter((r) => r.category === "Subscription")],
    [
      "Networks",
      current.filter(
        (r) =>
          /virtual network|^vpc|subnet|virtualnetworks/i.test(
            r.type + " " + r.category,
          ) ||
          r.type === "VPC" ||
          r.category === "Virtual network",
      ),
    ],
    ["Gateways", current.filter((r) => /gateway/i.test(r.type))],
    [
      "Private endpoints",
      current.filter((r) => r.category === "Private endpoint"),
    ],
    ["Services", current.filter((r) => r.category === "Managed service")],
  ];
  const selectedIds = new Set(choice?.members.map((r) => r.id));
  const selectedChanges = scoped.filter((d) => selectedIds.has(d.id));
  const subset = subsets.find(([k]) => k === tab);
  const tableRows =
    tab === "Selection"
      ? (choice?.members ?? [])
      : subset
        ? subset[1]
        : current;
  const tabs = [
    "Selection",
    "Resources",
    ...subsets.filter(([, rs]) => rs.length).map(([k]) => k),
    "Connections",
    "Changes",
    "Coverage",
    "Snapshots",
    "Overview",
    "Reports",
  ];
  React.useEffect(() => {
    if (!tabs.includes(tab)) setTab("Resources");
  }, [tab, key]);
  function moveSplitter(e: React.PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.parentElement!.getBoundingClientRect();
    resize(
      Math.min(85, Math.max(20, (100 * (e.clientY - rect.top)) / rect.height)),
    );
  }
  return (
    <>
      <div id="top">
        <button className="ct-side-toggle" onClick={() => sidebar(!side)}>
          Scope
        </button>
        <div className="brand">
          <span className="logo">◈</span> ORBIQ CloudTwin
        </div>
        <label>
          Snapshot{" "}
          <select
            aria-label="Snapshot"
            value={snap.id}
            onChange={(e) => {
              compare("");
              select(e.target.value);
            }}
          >
            {series.map((s) => (
              <option key={s.id} value={s.id}>
                {label(s)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Compare with{" "}
          <select
            aria-label="Baseline"
            value={previous?.id ?? "none"}
            onChange={(e) => {
              compare(e.target.value);
              changesOnly(e.target.value !== "none");
            }}
          >
            <option value="none">— none —</option>
            {older.map((s) => (
              <option key={s.id} value={s.id}>
                {label(s)}
              </option>
            ))}
          </select>
        </label>
        <button className="chip warn" onClick={() => show("Coverage")}>
          Coverage{coverage.length ? " · " + coverage.length : ""}
        </button>
        <span className="spacer" />
        <button onClick={() => show("Reports")}>KPIs</button>
        <button className="primary" onClick={() => exportFile("xlsx")}>
          Export Excel
        </button>
        <button onClick={() => exportFile("zip")}>Snapshot bundle</button>
        {controls}
      </div>
      <div id="app" className={side ? "side-open" : ""}>
        <aside id="side">
          <section>
            <h3>Scope {demo && <small>· Demo</small>}</h3>
            <select
              className="ct-source"
              aria-label="Cloud source"
              value={source(snap)}
              onChange={(e) =>
                select(sources.find((s) => source(s) === e.target.value)!.id)
              }
            >
              {sources.map((s) => (
                <option key={s.id} value={source(s)}>
                  {labels[s.provider]} · {s.account} / {s.scope}
                </option>
              ))}
            </select>
            {props.loadMore && (
              <button onClick={props.loadMore}>Load older sources</button>
            )}
            <input
              type="search"
              aria-label="Filter resources"
              placeholder="Filter by name, region or type…"
              maxLength={150}
              value={view.search}
              onChange={(e) => setView({ ...view, search: e.target.value })}
            />
            <div className="row">
              <select
                aria-label="Saved scopes"
                value={
                  options.some((v) => v.name === view.name) ? view.name : ""
                }
                onChange={(e) =>
                  setView(
                    options.find((v) => v.name === e.target.value) ?? initial,
                  )
                }
              >
                <option value="">Saved scopes…</option>
                {options.map((v) => (
                  <option key={v.name}>{v.name}</option>
                ))}
              </select>
              <button
                onClick={() => {
                  const name = window.prompt("Scope name", view.name)?.trim();
                  if (name) saveView(name);
                }}
              >
                Save
              </button>
              <button
                aria-label="Delete saved scope"
                disabled={!options.some((v) => v.name === view.name)}
                onClick={async () => {
                  if (
                    await save({
                      action: "views",
                      id: snap.id,
                      views: options.filter((v) => v.name !== view.name),
                    })
                  )
                    setView({ ...view, name: "" });
                }}
              >
                ✕
              </button>
            </div>
            <ScopeTree
              resources={snap.resources}
              view={view}
              update={setView}
            />
            <details>
              <summary>
                More filters ({Object.values(view.filters).flat().length})
              </summary>
              {facets
                .filter((k) => available.includes(k) && k !== "type")
                .map((k) => (
                  <div key={k}>
                    <div className="sub-h">{columns[k]}</div>
                    <div className="chips">
                      {[
                        ...new Set(
                          snap.resources.map((r) => r[k] ?? "Unreported"),
                        ),
                      ]
                        .sort()
                        .map((v) => (
                          <button
                            key={v}
                            aria-pressed={!!view.filters[k]?.includes(v)}
                            onClick={() => toggle(k, v)}
                          >
                            {v}
                          </button>
                        ))}
                    </div>
                  </div>
                ))}
            </details>
            <div className="sub-h">
              <span>
                {current.length} of {snap.resources.length} records
              </span>
              <button onClick={reset}>Reset scope</button>
            </div>
            <div className="tree">
              {[...typeCounts.keys()].sort().map((t) => (
                <label key={t} className="cb">
                  <input
                    type="checkbox"
                    checked={!!view.filters.type?.includes(t)}
                    onChange={() => toggle("type", t)}
                  />
                  {t} <span className="cnt">{typeCounts.get(t)}</span>
                </label>
              ))}
            </div>
          </section>
          <section>
            <h3>Diagram</h3>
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
            <div className="sub-h">Layers</div>
            <label className="cb">
              <input
                type="checkbox"
                checked={links}
                onChange={() => setLinks(!links)}
              />
              Declared connections ({connections.length})
            </label>
            {(available.includes("environment") ||
              available.includes("subscription")) && (
              <label className="cb">
                <input
                  type="checkbox"
                  checked={levels}
                  onChange={() => setLevels(!levels)}
                />
                Environments & subscriptions
              </label>
            )}
            <details>
              <summary>Resources · {resourceTypes.length} types</summary>
              {resourceTypes.map((t) => (
                <label className="cb" key={t}>
                  <input
                    type="checkbox"
                    checked={!types.includes(t)}
                    onChange={() =>
                      filterTypes(
                        types.includes(t)
                          ? types.filter((k) => k !== t)
                          : [...types, t],
                      )
                    }
                  />
                  {t}
                </label>
              ))}
            </details>
          </section>
          <section>
            <h3>Inspect</h3>
            <div className="row">
              <CloudMark provider={snap.provider} />
              <b>{snap.scope}</b>
            </div>
            <div className="muted">
              {connections.length
                ? "Select a box or line to inspect its records."
                : "Inventory hierarchy only. No declared connections in this scope."}
            </div>
            {demo && <p>Fictional data · temporary session</p>}
            <div role="status">{message}</div>
          </section>
        </aside>
        <div id="main">
          <div id="graphPane" style={{ height: full ? "100%" : height + "%" }}>
            <Hierarchy
              key={key}
              rows={rows}
              group={group}
              connections={shown}
              changed={changed}
              compare={!!previous}
              select={selectBox}
              focus={focus}
              file={snap.id}
              levels={levels}
              changesOnly={changedOnly}
              setChanges={changesOnly}
              reset={() => {
                filterTypes([]);
                changesOnly(false);
              }}
            />
            {full && (
              <button className="ct-restore" onClick={() => maximize(false)}>
                Show panel
              </button>
            )}
          </div>
          {!full && (
            <>
              <div
                id="splitter"
                role="separator"
                tabIndex={0}
                aria-label="Resize table"
                aria-orientation="horizontal"
                aria-valuenow={Math.round(height)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                    e.preventDefault();
                    resize(
                      Math.max(
                        20,
                        Math.min(85, height + (e.key === "ArrowUp" ? -3 : 3)),
                      ),
                    );
                  }
                }}
                onPointerDown={(e) =>
                  e.currentTarget.setPointerCapture(e.pointerId)
                }
                onPointerMove={(e) => {
                  if (e.currentTarget.hasPointerCapture(e.pointerId))
                    moveSplitter(e);
                }}
                onDoubleClick={() => maximize(true)}
              />
              <div id="tablePane">
                <div id="tabs">
                  {tabs.map((t) => (
                    <button
                      className={tab === t ? "on" : ""}
                      key={t}
                      onClick={() => show(t)}
                    >
                      {t === "Changes" ? "Drift" : t}
                    </button>
                  ))}
                  <span className="spacer" />
                  <button onClick={() => maximize(true)}>Hide panel</button>
                </div>
                {(tab === "Selection" || tab === "Resources" || subset) && (
                  <>
                    {tab === "Selection" && selectedChanges.length > 0 && (
                      <div className="ct-deltas">
                        <b>What changed since {previous && label(previous)}</b>
                        {selectedChanges.map((d, i) => (
                          <div key={i}>
                            {d.name} · {d.field}　{d.previous} → {d.current}
                          </div>
                        ))}
                      </div>
                    )}
                    <div id="tbar">
                      <span>
                        {tab === "Selection"
                          ? choice?.label || "Select a box or line"
                          : ""}
                      </span>
                      <span className="muted">{tableRows.length} rows</span>
                      <span className="spacer" />
                      {["csv", "json"].map((f) => (
                        <button
                          key={f}
                          onClick={() =>
                            report(
                              f,
                              snap,
                              tableRows,
                              scoped,
                              view,
                              previous,
                              prior,
                            )
                          }
                        >
                          {f.toUpperCase()}
                        </button>
                      ))}
                    </div>
                    <InventoryTable
                      key={tab}
                      rows={tableRows}
                      active={focus?.id ?? ""}
                      pick={locate}
                      available={available}
                    />
                  </>
                )}
                {tab === "Connections" && (
                  <div className="ct-table">
                    {connections.length ? (
                      <table>
                        <thead>
                          <tr>
                            <th>Source</th>
                            <th>Relationship</th>
                            <th>Target</th>
                          </tr>
                        </thead>
                        <tbody>
                          {connections.map((c, i) => (
                            <tr key={i}>
                              <td>
                                <button
                                  onClick={() => locate(index.get(c.source)!)}
                                >
                                  {index.get(c.source)!.name}
                                </button>
                              </td>
                              <td>{c.kind}</td>
                              <td>
                                <button
                                  onClick={() => locate(index.get(c.target)!)}
                                >
                                  {index.get(c.target)!.name}
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      <p>No connections were supplied for these records.</p>
                    )}
                  </div>
                )}
                {tab === "Snapshots" && <History {...props} save={save} />}
                {tab === "Overview" && (
                  <Overview snap={snap} show={show} connect={connect} />
                )}
                {tab === "Changes" &&
                  (!previous ? (
                    <p className="ct-panel">
                      No earlier snapshot in this scope.
                    </p>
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
                            show("Resources");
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
                                <tr
                                  key={JSON.stringify([
                                    d.id,
                                    d.field,
                                    d.previous,
                                    d.current,
                                  ])}
                                >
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
                        Visibility can change with permissions. Missing records
                        do not confirm deletion.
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
                      Records show what the collecting account could read at
                      capture time. Inventory alone cannot establish
                      completeness or network reachability.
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
                      <button onClick={() => exportFile("md")}>
                        KPI Markdown
                      </button>
                      <button onClick={() => exportFile("zip")}>
                        Full snapshot ZIP
                      </button>
                    </div>
                    <p>
                      CSV, JSON, KPIs and Excel follow the scope filters. The
                      ZIP includes the full snapshot, current view and scoped
                      reports. Publishing also sends the full snapshot.
                    </p>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
        {drawer && (
          <aside id="drawer">
            <button
              className="ct-close"
              onClick={() => {
                details(undefined);
                pick(undefined);
              }}
            >
              Close
            </button>
            <h3>{drawer.name}</h3>
            <dl>
              {available.map((k) => (
                <React.Fragment key={k}>
                  <dt>{columns[k]}</dt>
                  <dd>{drawer[k] ?? "—"}</dd>
                </React.Fragment>
              ))}
            </dl>
          </aside>
        )}
      </div>
    </>
  );
}
