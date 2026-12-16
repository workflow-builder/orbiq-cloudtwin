import { ToolbarMenu, ResourcesMenu } from "./ToolbarMenu";
import { Overview } from "./Overview";
import {
  type Browse,
  inventoryGaps,
  incompleteMap,
  partialReview,
  labels,
} from "./model";
import { CloudMark, CloudTwinBrand } from "./CloudMark";
import {
  type Item,
  type Layer,
  layerNames,
  initialLayers,
  layerData,
  isPrivateEndpoint,
} from "./topology";
import { ScopeTree } from "./ScopeTree";
import React, { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Hierarchy } from "./Hierarchy";
import { report, download, csv } from "./reports";
import {
  scopedReview,
  branchId,
  hierarchyLabels,
  isOwner,
  isDirectory,
  candidates,
  investigation,
  reviewFields,
  reviewKeys,
  type ReviewRow,
  isApplication,
  collectionGaps,
  namePattern,
  providerColumns,
  networks,
  isNetwork,
  isSubnet,
  explain,
  levelsOfSeverity,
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
import {
  ActivityTools,
  ActivityCell,
  ScoringPanel,
  rescore,
  type Attachment,
  type Lookup,
} from "./Analysis";
import type { Scoring, Activity } from "./model";
type Props = {
  browse?: Browse;
  changeScope?: React.ReactNode;
  sketch: () => void;
  attach: (a?: Attachment) => void;
  attachment?: Attachment;
  lookup?: Lookup;
  series: Snapshot[];
  snap: Snapshot;
  connector?: React.ReactNode;
  controls: React.ReactNode;
  connect?: () => void;
  sources: Snapshot[];
  demo?: boolean;
  compareTo?: string;
  select: (id: string) => void;
  library: Library;
  edit: (e: Edit) => Promise<void>;
  loadMore?: () => void;
};
function Facet({
  title,
  field,
  rows,
  selected,
  toggle,
}: {
  title: string;
  field: Column;
  rows: Resource[];
  selected?: string[];
  toggle: (value: string) => void;
}) {
  const [query, search] = useState("");
  const [limit, show] = useState(80);
  const values = React.useMemo(
    () => Array.from(new Set(rows.map((r) => r[field] ?? "Unreported"))).sort(),
    [rows, field],
  );
  const filtered = query
    ? values.filter((v) => v.toLowerCase().includes(query.toLowerCase()))
    : values;
  return (
    <div>
      <div className="sub-h">{title}</div>
      {values.length > 80 && (
        <input
          type="search"
          placeholder={"Find " + title}
          aria-label={"Find " + title}
          value={query}
          onChange={(e) => {
            search(e.target.value);
            show(80);
          }}
        />
      )}
      <div className="chips">
        {filtered.slice(0, limit).map((v) => (
          <button
            key={v}
            aria-pressed={!!selected?.includes(v)}
            onClick={() => toggle(v)}
          >
            {v}
          </button>
        ))}
        {filtered.length > limit && (
          <button onClick={() => show(limit + 80)}>
            Show more ({filtered.length - limit})
          </button>
        )}
      </div>
    </div>
  );
}

function InventoryTable({
  columns,
  rows,
  active,
  pick,
  available,
  exportRows,
}: {
  columns: ReturnType<typeof providerColumns>;
  rows: Resource[];
  active: string;
  pick: (r: Resource) => void;
  available: Column[];
  exportRows: (rows: Resource[], format: string, columns: Column[]) => void;
}) {
  const [order, move] = useState(keys),
    [hidden, hide] = useState<Column[]>(["id", "management"]),
    [sort, orderBy] = useState<Column>("name"),
    [reverse, flip] = useState(false),
    [term, filter] = useState<Partial<Record<Column, string>>>({});
  const [page, go] = useState(0);
  const collator = React.useMemo(
    () => new Intl.Collator(undefined, { numeric: true }),
    [],
  );
  const visible = order.filter(
    (k) => available.includes(k) && !hidden.includes(k),
  );
  const sorted = React.useMemo(
    () =>
      rows
        .filter((r) =>
          visible.every(
            (k) =>
              !term[k] || r[k]?.toLowerCase().includes(term[k]!.toLowerCase()),
          ),
        )
        .sort(
          (a, b) =>
            (reverse ? -1 : 1) * collator.compare(a[sort] ?? "", b[sort] ?? ""),
        ),
    [rows, term, order, hidden, sort, reverse],
  );
  const last = Math.max(0, Math.ceil(sorted.length / 200) - 1);
  const current = Math.min(page, last);
  React.useEffect(() => go(0), [term, sort, rows]);

  return (
    <>
      <div id="tbar">
        <span className="muted">
          {sorted.length} {sorted.length === 1 ? "row" : "rows"}
        </span>
        {last > 0 && (
          <>
            <button disabled={!current} onClick={() => go(current - 1)}>
              Previous
            </button>
            {current + 1} / {last + 1}
            <button disabled={current === last} onClick={() => go(current + 1)}>
              Next
            </button>
          </>
        )}
        <span className="spacer" />
        <ToolbarMenu title="Columns and order" label="Columns">
          <div className="ct-pop-head">
            <b>Columns & order</b>
            <button
              onClick={() => {
                move(keys);
                hide(["id", "management"]);
              }}
            >
              Reset columns
            </button>
          </div>
          <div className="ct-pop-list">
            {order
              .filter((k) => available.includes(k))
              .map((k, i, list) => {
                function shift(step: number) {
                  const next = [...order],
                    a = next.indexOf(k),
                    b = next.indexOf(list[i + step]);
                  if (b >= 0) {
                    [next[a], next[b]] = [next[b], next[a]];
                    move(next);
                  }
                }
                return (
                  <div className="ct-pop-row" key={k}>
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
                      disabled={!i}
                      aria-label={"Move " + columns[k] + " up"}
                      onClick={() => shift(-1)}
                    >
                      ↑
                    </button>
                    <button
                      disabled={i === list.length - 1}
                      aria-label={"Move " + columns[k] + " down"}
                      onClick={() => shift(1)}
                    >
                      ↓
                    </button>
                  </div>
                );
              })}
          </div>
        </ToolbarMenu>
        {["csv", "json"].map((f) => (
          <button key={f} onClick={() => exportRows(sorted, f, visible)}>
            {f.toUpperCase()}
          </button>
        ))}
      </div>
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
            {sorted.slice(current * 200, current * 200 + 200).map((r) => (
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

async function loadRows(
  header: Snapshot,
  branches: string[],
  browse: Browse,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const { summary, ...s } = header;
  const result: Snapshot = { ...s, resources: [] };
  if (s.connections) result.connections = [];
  if (s.review) result.review = [];
  if (s.activity) result.activity = { ...s.activity, events: [] };
  let offset: number | null = 0;
  while (offset !== null) {
    const page = await browse(header.id, branches, offset, signal);
    if (signal.aborted) throw Error("Cancelled");
    const dest: unknown[] | undefined =
      page.kind === "events" ? result.activity?.events : result[page.kind];
    if (!dest || (page.next !== null && page.next <= offset))
      throw Error("Invalid snapshot page");
    for (const r of page.rows) dest.push(r);
    progress(result.resources.length);
    offset = page.next;
  }
  if (
    !branches.length &&
    summary &&
    (result.resources.length !== summary.resources ||
      (result.connections?.length ?? 0) !== summary.connections ||
      (result.review?.length ?? 0) !== summary.review)
  )
    throw Error("Incomplete snapshot");
  if (branches.length)
    result.checks = [
      { kind: "Selected scope", count: result.resources.length },
      ...(s.checks ?? []).filter((c) => "error" in c),
    ];
  return result;
}

export function Review(props: Props) {
  const { snap, series, browse, library, select } = props;
  const [selection, setSelection] = useState<View>(emptyView);
  const [requested, request] = useState<string[] | undefined>();
  const [loaded, store] = useState<Snapshot>();
  const [count, progress] = useState(0);
  const [error, fail] = useState(false);
  const rows = snap.resources;
  const names = hierarchyLabels[snap.provider];
  const overlay = React.useMemo(
    () => ({
      active: [],
      data: layerData(snap.summary ? rows : [], [], snap.provider),
    }),
    [snap],
  );
  const empty = React.useMemo(() => new Set<string>(), []);
  const noLinks = React.useMemo(() => [], []);
  React.useEffect(() => {
    if (!requested || !browse || !snap.summary) return;
    const task = new AbortController();
    progress(0);
    fail(false);
    loadRows(snap, requested, browse, task.signal, progress)
      .then((result) => {
        if (!task.signal.aborted) store(result);
      })
      .catch(() => {
        if (!task.signal.aborted) {
          fail(true);
          request(undefined);
        }
      });
    return () => task.abort();
  }, [requested, snap]);
  if (!snap.summary) return <Detail {...props} />;
  if (loaded && requested)
    return (
      <Detail
        {...props}
        snap={loaded}
        series={series.map((s) => (s.id === snap.id ? loaded : s))}
        changeScope={
          <button
            className="chip"
            onClick={() => {
              store(undefined);
              request(undefined);
            }}
          >
            {requested.length ? "Change scope" : "Directory"}
          </button>
        }
        loadedBranches={requested}
      />
    );
  const selected = selection.branches ?? [];
  const ownerCount = rows.filter(isOwner).length;
  const label = (s: Snapshot) =>
    [library.labels[s.id], display(s)].filter(Boolean).join(" · ");
  function choose(item?: Item) {
    if (item)
      setSelection({
        ...emptyView,
        branches: Array.from(new Set(item.members.map((r) => r.owner ?? r.id))),
      });
  }
  return (
    <>
      <div id="top">
        {props.connector}
        <CloudTwinBrand />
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
        <span className="spacer" />
        {props.controls}
      </div>
      <div className="ct-sketch ct-directory">
        <aside id="side">
          <section>
            <h3>Scope</h3>
            <select
              aria-label="Cloud source"
              value={source(snap)}
              onChange={(e) =>
                select(
                  props.sources.find((s) => source(s) === e.target.value)!.id,
                )
              }
            >
              {props.sources.map((s) => (
                <option key={s.id} value={source(s)}>
                  {labels[s.provider]} · {s.account} / {s.scope}
                </option>
              ))}
            </select>
            {props.loadMore && (
              <button onClick={props.loadMore}>Load older sources</button>
            )}
            <p>
              <b>{snap.summary.resources.toLocaleString()}</b> records ·{" "}
              {snap.summary.connections.toLocaleString()} connections
            </p>
            {ownerCount > 0 && (
              <p>
                Select {names.leaves.toLowerCase()} or a{" "}
                {names.group.toLowerCase()} to load its resources and internal
                connections.
              </p>
            )}
            {partialReview(snap) || inventoryGaps(snap).length > 0 ? (
              <p className="ct-warning">
                Saved with coverage gaps. Open Coverage in the map for details.
              </p>
            ) : null}
            <div className="ct-load-actions">
              {requested ? (
                <>
                  <span role="status">
                    Loading scope · {count.toLocaleString()} records
                  </span>
                  <button onClick={() => request(undefined)}>Cancel</button>
                </>
              ) : (
                <>
                  {ownerCount > 0 && (
                    <button
                      className="primary"
                      disabled={!selected.length}
                      onClick={() => request(selected)}
                    >
                      Open selected scope
                    </button>
                  )}
                  <button
                    className={ownerCount ? "" : "primary"}
                    onClick={() => request([])}
                  >
                    Load entire snapshot
                  </button>
                </>
              )}
            </div>
            {error && (
              <p role="alert">
                Could not load this scope. Retry or refresh history.
              </p>
            )}
            {ownerCount > 0 && (
              <ScopeTree
                resources={rows}
                view={selection}
                provider={snap.provider}
                update={(v) => {
                  request(undefined);
                  setSelection(v);
                }}
              />
            )}
          </section>
        </aside>
        <div id="graphPane">
          {rows.length > 0 ? (
            <Hierarchy
              provider={snap.provider}
              rows={rows}
              connections={noLinks}
              resourcesMenu={null}
              group="management"
              overlay={overlay}
              changed={empty}
              compare={false}
              levels
              select={choose}
              investigate={choose}
              focus={undefined}
              file="cloudtwin-directory"
              changesOnly={false}
              setChanges={() => {}}
              reset={() => setSelection(emptyView)}
            />
          ) : (
            <div className="ct-sketch-empty">
              <CloudTwinBrand />
              <h2>{snap.summary.resources.toLocaleString()} saved records</h2>
              <p>
                Open this snapshot to load its resources, connections and
                review.
              </p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function Detail(props: Props & { loadedBranches?: string[] }) {
  const {
    series: originals,
    snap: captured,
    select,
    library,
    edit,
    controls,
    sources,
    connect,
    demo,
  } = props;
  const [profile, apply] = useState<Scoring>();
  const [moreFilters, showFilters] = useState(false);
  const series = React.useMemo(
    () => (profile ? originals.map((s) => rescore(s, profile)) : originals),
    [originals, profile],
  );
  const snap = series[originals.indexOf(captured)];
  const columns = providerColumns(snap.provider);
  const initial: View = {
    ...emptyView,
    group: snap.resources.some((r) => r.management)
      ? "management"
      : snap.resources.some((r) => r.category)
        ? "category"
        : "type",
  };
  const [tab, setTab] = useState(
      inventoryGaps(snap).length || !snap.resources.length
        ? "Overview"
        : props.compareTo
          ? "Changes"
          : "Resources",
    ),
    [baseline, compare] = useState(props.compareTo ?? ""),
    [loadedBaseline, setBaseline] = useState<Snapshot>(),
    [baselineError, setBaselineError] = useState(false),
    [view, setView] = useState<View>(initial),
    [choice, choose] = useState<Item>(),
    [focus, pick] = useState<Resource>(),
    [changedOnly, changesOnly] = useState(!!props.compareTo),
    [message, notify] = useState(""),
    [page, setPage] = useState(0),
    [height, resize] = useState(58),
    [full, maximize] = useState(false),
    [levels, setLevels] = useState(true),
    [active, setActive] = useState<Layer[]>(initialLayers),
    [query, setQuery] = useState(""),
    [app, setApp] = useState(""),
    [result, setResult] = useState<{
      title: string;
      items: Resource[];
      onMap: boolean;
      review?: {
        apps: boolean;
        matches: Resource[];
        focus: Resource;
        sections: [string, string][];
      };
    }>(),
    [layers, setLayers] = useState<string[]>([]),
    [neighbours, inspect] = useState<Item>(),
    [hops, setHops] = useState(1),
    [links, setLinks] = useState(true),
    [types, filterTypes] = useState<string[]>([]),
    [drawer, details] = useState<Resource>(),
    [side, sidebar] = useState(false);
  const older = series.slice(series.indexOf(snap) + 1);
  const desired =
    baseline === "none"
      ? undefined
      : (older.find((s) => s.id === baseline) ??
        (older[0]?.summary ? undefined : older[0]));
  const previous = React.useMemo(() => {
    if (desired?.summary)
      return loadedBaseline?.id === desired.id
        ? profile
          ? rescore(loadedBaseline, profile)
          : loadedBaseline
        : undefined;
    if (!desired || !props.loadedBranches?.length) return desired;
    const included = new Set(props.loadedBranches);
    const resources = desired.resources.filter((r) =>
      included.has(branchId(r)),
    );
    const ids = new Set(resources.map((r) => r.id));
    return {
      ...desired,
      resources,
      review: scopedReview(desired, resources),
      connections: desired.connections?.filter(
        (c) => ids.has(c.source) && ids.has(c.target),
      ),
    };
  }, [desired, loadedBaseline, profile, props.loadedBranches]);
  React.useEffect(() => {
    setBaselineError(false);
    if (!desired?.summary || !props.browse) return;
    const task = new AbortController();
    loadRows(
      desired,
      props.loadedBranches ?? [],
      props.browse,
      task.signal,
      () => {},
    )
      .then((s) => {
        if (!task.signal.aborted) setBaseline(s);
      })
      .catch(() => {
        if (!task.signal.aborted) setBaselineError(true);
      });
    return () => task.abort();
  }, [desired?.id]);
  const attached =
    props.attachment?.id === snap.id ? props.attachment.report : snap.activity;
  const activity =
    previous && attached?.baseline === previous.id ? attached : undefined;
  const byResource = React.useMemo(() => {
    const grouped = new Map<string, Activity["events"]>();
    for (const event of activity?.events ?? []) {
      if (!grouped.has(event.resourceId)) grouped.set(event.resourceId, []);
      grouped.get(event.resourceId)!.push(event);
    }
    return grouped;
  }, [activity]);
  const options = library.views[source(snap)] ?? [];
  const label = (s: Snapshot) =>
    [library.labels[s.id], display(s)].filter(Boolean).join(" · ");
  const available = React.useMemo(
    () => keys.filter((k) => snap.resources.some((r) => !!r[k])),
    [snap.resources],
  );
  const group = available.includes(view.group) ? view.group : "type";
  const names = hierarchyLabels[snap.provider];
  const scopeKey = JSON.stringify([
    view.search,
    view.filters,
    view.minimum,
    view.branches,
  ]);
  const key = JSON.stringify([
    snap.id,
    view.search,
    view.filters,
    view.branches,
    view.minimum,
    layers,
    result?.onMap ? result.title : "",
    neighbours?.id,
    hops,
    group,
    levels,
    links,
  ]);
  const pattern = React.useMemo(() => namePattern(view.search), [view.search]);
  const { current, prior, scoped, index, changed, rows, connections, shown } =
    React.useMemo(() => {
      const current = snap.resources.filter((r) => matches(r, view, pattern));
      const prior =
        previous?.resources.filter((r) => matches(r, view, pattern)) ?? [];
      const index = new Map(current.map((r) => [r.id, r]));
      const ids = new Set([...current, ...prior].map((r) => r.id));
      const scoped = changes(snap, previous).filter((d) => ids.has(d.id));
      const changed = new Set(scoped.map((d) => d.id));
      // Retain referenced source cards as diagram context without changing table scope.
      const context = new Map<string, Resource>();
      const lookup = new Map(snap.resources.map((r) => [r.id, r]));
      for (const c of snap.connections ?? []) {
        if (
          index.has(c.target) &&
          !index.has(c.source) &&
          lookup.has(c.source)
        ) {
          context.set(c.source, lookup.get(c.source)!);
        }
      }
      const included = new Set(neighbours?.members.map((r) => r.id));
      const within = (snap.connections ?? []).filter(
        (c) =>
          (index.has(c.source) || context.has(c.source)) &&
          index.has(c.target) &&
          !layers.includes(c.kind),
      );
      if (neighbours)
        for (let i = 0; i < hops; i++) {
          const from = new Set(included);
          for (const c of within) {
            if (from.has(c.source)) included.add(c.target);
            if (from.has(c.target)) included.add(c.source);
          }
        }
      const hiddenTypes = new Set(types);
      const rows = result?.onMap
        ? result.items.filter((r) => !hiddenTypes.has(r.type))
        : current.filter(
            (r) =>
              !hiddenTypes.has(r.type) && (!neighbours || included.has(r.id)),
          );
      if (links && !result?.onMap) {
        const targets = new Set(rows.map((r) => r.id));
        const extra = new Set(
          within
            .filter((c) => context.has(c.source) && targets.has(c.target))
            .map((c) => c.source),
        );
        for (const id of extra)
          if (!hiddenTypes.has(context.get(id)!.type))
            rows.push(context.get(id)!);
      }
      const visible = new Set(rows.map((r) => r.id));
      const connections = (snap.connections ?? []).filter(
        (c) => index.has(c.source) && index.has(c.target),
      );
      const encoded = (c: { source: string; target: string; kind: string }) =>
        JSON.stringify([c.source, c.target, c.kind]);
      const known =
        !!previous?.connections &&
        !!snap.connections &&
        !incompleteMap(snap) &&
        !incompleteMap(previous);
      const old = new Set(previous?.connections?.map(encoded));
      const next = new Set(snap.connections?.map(encoded));
      const annotated = within.map((c) => ({
        ...c,
        delta: known && !old.has(encoded(c)) ? "added" : "",
      }));
      if (known)
        for (const c of previous!.connections!)
          if (!layers.includes(c.kind) && !next.has(encoded(c)))
            annotated.push({ ...c, delta: "removed" });
      const shown = links
        ? annotated.filter(
            (c) => visible.has(c.source) && visible.has(c.target),
          )
        : [];
      for (const c of shown)
        if (c.delta) {
          changed.add(c.source);
          changed.add(c.target);
        }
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
    }, [key, types, snap, previous, result?.onMap ? result : undefined]);
  React.useEffect(() => {
    choose(undefined);
    pick(undefined);
    details(undefined);
    notify("");
  }, [
    view.search,
    JSON.stringify(view.filters),
    view.branches,
    view.minimum,
    group,
    levels,
    links,
    layers,
    neighbours,
    hops,
  ]);
  React.useEffect(() => {
    setResult(undefined);
    inspect(undefined);
  }, [scopeKey]);
  function clearInvestigation() {
    inspect(undefined);
    setResult(undefined);
    setQuery("");
    setApp("");
    selectBox();
  }
  function investigate(title: string, items: Resource[]) {
    inspect(undefined);
    selectBox();
    setResult({ title, items, onMap: false });
    show("Investigation");
  }
  function inspectRecord(
    matches: Resource[],
    apps: boolean,
    focus = matches[0],
  ) {
    const title = apps ? "Front chain" : "Blast radius";
    if (!focus) return investigate(title, []);
    inspect(undefined);
    selectBox();
    const { items, sections } = investigation(
      focus,
      apps,
      index,
      connections,
      snap.provider,
    );
    setResult({
      title: title + " · " + focus.name,
      items,
      onMap: false,
      review: { matches, apps, focus, sections },
    });
    show("Investigation");
  }
  function searchRecords(text: string, apps = false) {
    if (text.trim()) inspectRecord(candidates(current, text, apps), apps);
  }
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
    if (i?.id === "layer-nva" || i?.id === "layer-outbound") {
      show("Egress");
      return;
    }
    if (i?.id === "layer-public") {
      show("Public exposure");
      return;
    }
    if (i?.id === "layer-gateways") {
      show("Gateways");
      return;
    }
    choose(i);
    pick(undefined);
    details(undefined);
    show(i ? "Selection" : "Resources");
  }
  function reset() {
    setActive(initialLayers);
    clearInvestigation();
    setView(initial);
    filterTypes([]);
    setLinks(true);
    setLayers([]);
    inspect(undefined);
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
    report(
      format,
      snap,
      current,
      scoped,
      view,
      previous,
      prior,
      keys,
      props.loadedBranches,
    );
  }
  const stats = React.useMemo(() => metrics(current), [current]),
    priorStats = React.useMemo(() => metrics(prior), [prior]);
  const gaps = React.useMemo(
    () => collectionGaps(snap, previous),
    [snap, previous],
  );
  const coverage = [
    ...new Set([...inventoryGaps(snap), ...inventoryGaps(previous)]),
  ];
  const displayed = result?.onMap ? result.items : current;
  const typeCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of displayed)
      counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
    return counts;
  }, [displayed]);

  const audits = React.useMemo(
    () => scopedReview(snap, current) ?? [],
    [snap, current],
  );
  const info = React.useMemo(
    () => layerData(current, audits, snap.provider),
    [current, audits, snap.provider],
  );
  const overlay = React.useMemo(() => {
    const restricted = !!neighbours || !!result?.onMap || types.length > 0;
    if (!restricted) return { active, data: info };
    const visible = rows.filter((r) => index.has(r.id));
    return {
      active,
      data: layerData(
        visible,
        scopedReview(snap, visible) ?? [],
        snap.provider,
      ),
    };
  }, [active, info, rows, index, snap, neighbours, result?.onMap, types]);
  const logs = React.useMemo(
    () => current.filter((r) => r.category === "Diagnostics" || !!r.settings),
    [current],
  );
  const coverageReview = snap.review?.find(
    (r) => r.table === "Coverage" && r.name === "Azure configuration review",
  );
  const reviewed =
    !!coverageReview || snap.review?.some((r) => r.table === "Public exposure");
  const exposureNotice = !reviewed
    ? "Exposure not assessed in this snapshot."
    : coverageReview?.category === "Partial"
      ? "Partial exposure review. Check missing data in Coverage."
      : !coverageReview
        ? snap.provider === "azure"
          ? "Grouped exposure totals only."
          : "Configuration only · effective access unknown."
        : "";
  const peLabel =
    snap.provider === "azure"
      ? "Cross-subscription PE"
      : snap.provider === "aws"
        ? "VPC endpoints"
        : "Private Service Connect";
  const layerLabels =
    snap.provider === "azure"
      ? layerNames
      : {
          ...layerNames,
          pe: peLabel,
          onprem: "Gateways",
          egress: "Recorded egress",
        };
  const subsets = React.useMemo<[string, Resource[]][]>(
    () => [
      [names.groups, current.filter(isDirectory)],
      [names.leaves, current.filter(isOwner)],
      [networks[snap.provider].plural, current.filter(isNetwork)],
      ["Subnets", current.filter(isSubnet)],
      ["Egress", info.egress],
      ["Gateways", info.gateways],
      [
        "Private endpoints",
        snap.provider === "azure" ? current.filter(isPrivateEndpoint) : [],
      ],
      [peLabel, info.cross],
      [
        "PaaS network access",
        current.filter((r) => r.category === "Managed service"),
      ],
      [
        "Public IPs",
        current.filter(
          (r) =>
            r.category === "Public IP" ||
            r.type.toLowerCase().endsWith("/publicipaddresses"),
        ),
      ],
      [
        "App Gateways",
        current.filter(
          (r) =>
            r.category === "Application gateway" ||
            r.type.toLowerCase().endsWith("/applicationgateways"),
        ),
      ],
      ["Hubs", current.filter((r) => r.role?.toLowerCase() === "hub")],
      ["Log coverage", logs],
    ],
    [current, info, logs, snap.provider],
  );
  const ownerNames = React.useMemo(
    () => new Map(snap.resources.filter(isOwner).map((r) => [r.id, r.name])),
    [snap.resources],
  );

  const auditTabs = [
    ...new Set([
      ...(snap.review ?? [])
        .map((q) => q.table)
        .filter((t) => t !== "Coverage"),
      ...(coverageReview ? ["Public exposure" as const] : []),
    ]),
  ];
  const auditRows = (
    tab === "Coverage"
      ? (snap.review ?? [])
      : tab === "Public exposure"
        ? (scopedReview(
            snap,
            rows.filter((r) => index.has(r.id)),
          ) ?? [])
        : audits
  ).filter((r) => r.table === tab);
  const selectedIds = new Set(choice?.members.map((r) => r.id));
  const selectedChanges = scoped.filter((d) => selectedIds.has(d.id));
  const investigationChanges = React.useMemo(() => {
    if (!result?.review || !previous) return [];
    const included = new Set(result.items.map((r) => r.id));
    return scoped.filter((d) => included.has(d.id));
  }, [result, previous, scoped]);
  const subset = subsets.find(([k]) => k === tab);
  const tableRows =
    tab === "Investigation" && result
      ? result.items
      : tab === "Selection"
        ? (choice?.members ?? [])
        : subset
          ? subset[1]
          : current;
  const tabs = [
    ...(result ? ["Investigation"] : []),
    "Selection",
    "Resources",
    ...subsets.filter(([, rs]) => rs.length).map(([k]) => k),
    ...(snap.connections?.some((c) => c.kind === "peering")
      ? ["Peerings"]
      : []),
    "Connections",
    ...auditTabs,
    "Changes",
    "Coverage",
    "Snapshots",
    "Overview",
    "Reports",
  ];
  React.useEffect(() => {
    if (!tabs.includes(tab)) setTab("Resources");
  }, [tab, key, result]);
  const displayedLinks =
    tab === "Peerings"
      ? connections.filter((c) => c.kind === "peering")
      : connections;
  React.useEffect(() => setPage(0), [tab, key, previous?.id]);
  function pages(count: number) {
    return (
      count > 200 && (
        <div className="ct-tools">
          <button disabled={!page} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          {page + 1} / {Math.ceil(count / 200)} · {count} rows
          <button
            disabled={(page + 1) * 200 >= count}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </div>
      )
    );
  }
  function moveSplitter(e: React.PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.parentElement!.getBoundingClientRect();
    resize(
      Math.min(85, Math.max(20, (100 * (e.clientY - rect.top)) / rect.height)),
    );
  }
  return (
    <>
      <div id="top">
        {props.connector}
        <button className="ct-side-toggle" onClick={() => sidebar(!side)}>
          Scope
        </button>
        <div className="brand">
          <CloudTwinBrand />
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
            value={desired?.id ?? "none"}
            onChange={(e) => {
              props.attach(undefined);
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
        {desired?.summary && !previous && (
          <span role="status">
            {baselineError ? "Baseline unavailable" : "Loading baseline…"}
          </span>
        )}
        {props.changeScope}
        <button className="chip warn" onClick={() => show("Coverage")}>
          Coverage
          {partialReview(snap)
            ? " · Gaps"
            : coverage.length
              ? " · " + coverage.length
              : ""}
        </button>
        {profile && (
          <button onClick={() => apply(undefined)}>Reset score preview</button>
        )}
        <span className="spacer" />
        <button onClick={() => show("Reports")}>KPIs</button>
        <button className="primary" onClick={() => exportFile("xlsx")}>
          Export Excel
        </button>
        <button onClick={() => exportFile("zip")}>
          {props.loadedBranches?.length ? "Scope bundle" : "Snapshot bundle"}
        </button>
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
              title="Search all fields or use /pattern/ for names, such as /^app-|prod$/."
              placeholder="Filter by name, region or type…"
              maxLength={150}
              aria-invalid={pattern === false}
              value={view.search}
              onChange={(e) => setView({ ...view, search: e.target.value })}
            />
            <div className="row">
              {pattern === false && (
                <small role="alert">
                  Invalid pattern. Use simple name expressions, such as
                  /prod|test/.
                </small>
              )}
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
            {!!props.loadedBranches?.length && (
              <p>
                Selected scope · internal connections only. Use Change scope to
                include other branches.
              </p>
            )}
            <ScopeTree
              provider={snap.provider}
              resources={snap.resources}
              view={view}
              update={setView}
            />
            <details onToggle={(e) => showFilters(e.currentTarget.open)}>
              <summary>
                More filters ({Object.values(view.filters).flat().length})
              </summary>
              {available.includes("severity") && (
                <label>
                  Minimum severity{" "}
                  <select
                    value={view.minimum ?? ""}
                    onChange={(e) =>
                      setView({
                        ...view,
                        minimum: (e.target.value ||
                          undefined) as View["minimum"],
                      })
                    }
                  >
                    <option value="">Any</option>
                    {levelsOfSeverity.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
              )}
              {moreFilters &&
                facets
                  .filter((k) => available.includes(k))
                  .map((k) => (
                    <Facet
                      key={k}
                      title={columns[k]}
                      field={k}
                      rows={snap.resources}
                      selected={view.filters[k]}
                      toggle={(v) => toggle(k, v)}
                    />
                  ))}
            </details>
            <div className="sub-h">
              <span>
                {current.length} of {snap.resources.length} records
              </span>
              <button onClick={reset}>Reset scope</button>
            </div>
          </section>
          <section>
            <div className="ct-section-title">
              <h3>Diagram</h3>
              <button onClick={props.sketch}>Sketch a network</button>
            </div>
            {available.includes("network") && (
              <div className="ct-modes ct-map-mode">
                <button
                  aria-pressed={group !== "network"}
                  onClick={() => setView({ ...view, group: initial.group })}
                >
                  Inventory
                </button>
                <button
                  aria-pressed={group === "network"}
                  onClick={() => setView({ ...view, group: "network" })}
                >
                  Network view
                </button>
              </div>
            )}
            {group === "network" && (
              <p className="muted">
                {networks[snap.provider].scope} Unmapped resources have no
                confirmed placement.
              </p>
            )}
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
            {(Object.keys(layerNames) as Layer[]).map((k) => {
              const count =
                k === "public" ? overlay.data.counts.public : info.counts[k];
              const target = {
                public: "Public exposure",
                egress: "Egress",
                pe: peLabel,
                onprem: "Gateways",
              }[k];
              return (
                <div className="ct-layer" key={k}>
                  <label className="cb">
                    <input
                      type="checkbox"
                      checked={!!count && active.includes(k)}
                      disabled={!count}
                      onChange={() =>
                        setActive(
                          active.includes(k)
                            ? active.filter((id) => id !== k)
                            : [...active, k],
                        )
                      }
                    />
                    {layerLabels[k]}
                  </label>
                  {count ? (
                    <button
                      title={"View " + target}
                      aria-label={"View " + target}
                      onClick={() => show(target)}
                    >
                      {count}
                    </button>
                  ) : k === "public" && coverageReview ? (
                    <button
                      title="Review configuration coverage"
                      onClick={() => show("Public exposure")}
                    >
                      {coverageReview.category === "Partial" ? "?" : "0"}
                    </button>
                  ) : (
                    <span
                      className="muted"
                      title="No matching evidence in this scope"
                    >
                      —
                    </span>
                  )}
                </div>
              );
            })}
            {exposureNotice && <p className="muted">{exposureNotice}</p>}
            {Object.values(info.counts).some((n) => !n) && (
              <div className="muted">
                — No matching records in this scope.{" "}
                <button onClick={() => show("Coverage")}>Check coverage</button>
              </div>
            )}
            {info.unknown > 0 && (
              <div className="muted">
                Endpoint scope unknown for {info.unknown} records.
                {snap.account === "legacy-inventory"
                  ? " Reimport the original snapshot for available classifications."
                  : ""}
              </div>
            )}
            <details>
              <summary>Connection settings</summary>
              <label className="cb">
                <input
                  type="checkbox"
                  checked={links}
                  onChange={() => setLinks(!links)}
                />
                Declared connections ({connections.length})
              </label>
              {links &&
                [...new Set(connections.map((c) => c.kind))].map((k) => (
                  <label key={k} className="cb">
                    <input
                      type="checkbox"
                      checked={!layers.includes(k)}
                      onChange={() =>
                        setLayers(
                          layers.includes(k)
                            ? layers.filter((l) => l !== k)
                            : [...layers, k],
                        )
                      }
                    />
                    {k} ({connections.filter((c) => c.kind === k).length})
                  </label>
                ))}
              {(available.includes("environment") ||
                available.includes("subscription")) && (
                <label className="cb">
                  <input
                    type="checkbox"
                    checked={levels}
                    onChange={() => setLevels(!levels)}
                  />
                  Environments & {names.leaves.toLowerCase()}
                </label>
              )}
            </details>
          </section>
          <section>
            <h3>Investigate</h3>
            <div className="sub-h">Blast radius · change impact</div>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                searchRecords(query);
              }}
            >
              <input
                aria-label="Investigate resource"
                placeholder="Resource name or ID"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button aria-label="Find resource" disabled={!query.trim()}>
                Go
              </button>
            </form>
            <div className="sub-h">Front chain · recorded stages</div>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                searchRecords(app, true);
              }}
            >
              <input
                aria-label="Investigate App Service"
                placeholder="Application name or ID"
                value={app}
                onChange={(e) => setApp(e.target.value)}
              />
              <button aria-label="Find App Service" disabled={!app.trim()}>
                Go
              </button>
            </form>
            <label>
              Neighbourhood hops{" "}
              <select
                value={hops}
                disabled={!links || !connections.length}
                onChange={(e) => setHops(Number(e.target.value))}
              >
                {[1, 2, 3].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            {links && !!connections.length && (
              <div className="muted">
                Right-click a box for its recorded neighbours.
              </div>
            )}
            <div className="row">
              <button onClick={() => investigate("Log coverage", logs)}>
                Log coverage
              </button>
              <button
                disabled={!result && !neighbours && !query && !app}
                onClick={clearInvestigation}
              >
                Clear investigation
              </button>
            </div>
            {(neighbours || result?.onMap) && (
              <div role="status" className="ct-note">
                Temporary map · {neighbours?.label ?? result?.title}
              </div>
            )}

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
              provider={snap.provider}
              resourcesMenu={
                <ResourcesMenu
                  counts={typeCounts}
                  hidden={types}
                  change={filterTypes}
                />
              }
              group={group}
              connections={shown}
              overlay={overlay}
              changed={changed}
              compare={!!previous}
              select={selectBox}
              investigate={(i) => {
                if (i.id === "layer-public" || i.id === "layer-gateways") {
                  selectBox(i);
                  return;
                }
                setResult(undefined);
                inspect(i);
                show("Resources");
              }}
              focus={focus}
              file={snap.id}
              levels={levels}
              changesOnly={changedOnly}
              setChanges={changesOnly}
              reset={() => {
                filterTypes([]);
                clearInvestigation();
                setActive(initialLayers);
                setLinks(true);
                setLayers([]);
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
                {tab === "Investigation" && result && (
                  <div className="ct-note">
                    <b>{result.title}</b> · {result.items.length} records.
                    {result.review && result.review.matches.length > 1 && (
                      <select
                        aria-label="Choose matching record"
                        value={result.review.focus.id}
                        onChange={(e) => {
                          const review = result.review!;
                          inspectRecord(
                            review.matches,
                            review.apps,
                            review.matches.find((r) => r.id === e.target.value),
                          );
                        }}
                      >
                        {result.review.matches.length > 100 && (
                          <option disabled>
                            First 100 of {result.review.matches.length} matches
                            · narrow the search
                          </option>
                        )}
                        {result.review.matches.slice(0, 100).map((r) => (
                          <option key={r.id} value={r.id}>
                            {[r.name, r.type, r.subscription, r.group, r.id]
                              .filter(Boolean)
                              .join(" · ")}
                          </option>
                        ))}
                      </select>
                    )}{" "}
                    {result.items.length > 0 ? (
                      <button
                        onClick={() => {
                          changesOnly(false);
                          setResult({ ...result, onMap: !result.onMap });
                        }}
                      >
                        {result.onMap ? "Restore map" : "Show on map"}
                      </button>
                    ) : result.title === "Log coverage" ? (
                      "No diagnostic records in this scope. Check the collection settings."
                    ) : (
                      "No match in this scope. Check the name or filters."
                    )}
                    {result.review && (
                      <>
                        <div className="ct-stages">
                          {result.review.sections.map(([label, value]) => (
                            <div key={label}>
                              <b>{label}</b>
                              <span>{value}</span>
                            </div>
                          ))}
                        </div>
                        {investigationChanges.length > 0 && previous && (
                          <details>
                            <summary>
                              {investigationChanges.length} changes in these
                              records since {label(previous)}
                            </summary>
                            {investigationChanges
                              .slice(0, 100)
                              .map((change, i) => (
                                <div key={i}>
                                  {change.name} · {change.field}　
                                  {change.previous || "—"} →{" "}
                                  {change.current || "—"}
                                </div>
                              ))}
                            {investigationChanges.length > 100 && (
                              <span>
                                First 100 changes shown. Open Drift for the full
                                list.
                              </span>
                            )}
                          </details>
                        )}
                        <span className="muted">
                          {result.review.apps
                            ? "Only attachments are confirmed. Inventory in scope does not establish a traffic route."
                            : "Only direct declared dependencies count toward change impact. Missing links leave impact unknown."}
                        </span>
                      </>
                    )}
                  </div>
                )}
                {(tab === "Selection" ||
                  tab === "Resources" ||
                  tab === "Investigation" ||
                  subset) && (
                  <>
                    {tab === "Selection" && selectedChanges.length > 0 && (
                      <div className="ct-deltas">
                        <b>What changed since {previous && label(previous)}</b>
                        {selectedChanges.length > 100 && (
                          <p>
                            First 100 changes. Use Drift for the complete list.
                          </p>
                        )}
                        {selectedChanges.slice(0, 100).map((d, i) => (
                          <div key={i}>
                            {d.name} · {d.field}　{d.previous} → {d.current} ·{" "}
                            {explain(d)}
                            {activity && (
                              <ActivityCell events={byResource.get(d.id)} />
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    {tab === "Selection" && (
                      <div className="ct-note">
                        {choice?.label || "Select a box or line"}
                      </div>
                    )}
                    <InventoryTable
                      columns={columns}
                      key={
                        tab === "Investigation"
                          ? result?.title + String(result?.review?.focus.id)
                          : tab
                      }
                      rows={tableRows}
                      active={focus?.id ?? ""}
                      pick={locate}
                      available={available}
                      exportRows={(rs, f, cols) =>
                        report(
                          f,
                          snap,
                          rs,
                          scoped,
                          view,
                          previous,
                          prior,
                          cols,
                          props.loadedBranches,
                        )
                      }
                    />
                  </>
                )}
                {auditTabs.some((t) => t === tab) && (
                  <Audit
                    key={tab}
                    rows={auditRows}
                    locate={(id) => {
                      const row = index.get(id);
                      if (row) {
                        show("Resources");
                        locate(row);
                      }
                    }}
                    names={ownerNames}
                    title={tab}
                    baseline={
                      previous &&
                      !gaps.detailed &&
                      !types.length &&
                      !neighbours &&
                      !result?.onMap &&
                      tab === "Public exposure" &&
                      !previous.missing?.includes(tab)
                        ? scopedReview(previous, prior)?.filter(
                            (r) => r.table === tab,
                          )
                        : undefined
                    }
                  />
                )}
                {(tab === "Connections" || tab === "Peerings") && (
                  <div className="ct-table">
                    {pages(displayedLinks.length)}
                    <div className="ct-tools">
                      <button
                        onClick={() =>
                          download(
                            tab + ".csv",
                            csv([
                              ["Source", "Relationship", "Target"],
                              ...displayedLinks.map((c) => [
                                index.get(c.source)!.name,
                                c.kind,
                                index.get(c.target)!.name,
                              ]),
                            ]),
                          )
                        }
                      >
                        CSV
                      </button>
                      <button
                        onClick={() =>
                          download(
                            tab + ".json",
                            JSON.stringify(displayedLinks),
                          )
                        }
                      >
                        JSON
                      </button>
                    </div>
                    {displayedLinks.length ? (
                      <table>
                        <thead>
                          <tr>
                            <th>Source</th>
                            <th>Relationship</th>
                            <th>Target</th>
                          </tr>
                        </thead>
                        <tbody>
                          {displayedLinks
                            .slice(page * 200, page * 200 + 200)
                            .map((c, i) => (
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
                        {pages(scoped.length)}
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
                      <ActivityTools
                        key={previous.id}
                        snap={snap}
                        previous={previous}
                        lookup={props.lookup}
                        attach={props.attach}
                        activity={activity}
                      />
                      {activity && activity.events.length > 0 && (
                        <details className="ct-activity">
                          <summary>View activity for this scope</summary>
                          {Array.from(byResource, ([id, events]) => {
                            const r = index.get(id);
                            return (
                              r && (
                                <div key={id}>
                                  <b>{r.name}</b>
                                  <ActivityCell events={events} />
                                </div>
                              )
                            );
                          })}
                        </details>
                      )}
                      {(incompleteMap(snap) || incompleteMap(previous)) && (
                        <div className="ct-note">
                          A dataset is incomplete. Visibility and connection
                          changes are omitted.
                        </div>
                      )}
                      {gaps.detailed && (
                        <div className="ct-note">
                          Collection depth changed. Diagnostics excluded.
                        </div>
                      )}
                      {gaps.version && (
                        <div className="ct-note">
                          Collection version changed from{" "}
                          {previous?.collection?.version} to{" "}
                          {snap.collection?.version}.
                          {gaps.excluded.size > 0 &&
                            " Excluded service types recorded in only one version · " +
                              [...gaps.excluded].join(", ")}
                        </div>
                      )}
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
                              <th>What it means</th>
                              {activity && <th>Activity · UTC</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {scoped
                              .slice(page * 200, page * 200 + 200)
                              .map((d) => {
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
                                    <td title={explain(d)}>{explain(d)}</td>
                                    {activity && (
                                      <td>
                                        <ActivityCell
                                          events={byResource.get(d.id)}
                                        />
                                      </td>
                                    )}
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
                      {exposureNotice ||
                        "Exposure review · " + coverageReview?.category}{" "}
                      {snap.provider === "azure" && !reviewed
                        ? "Use the Resource Graph subscription or tenant option to assess supported services."
                        : ""}
                    </p>
                    {snap.collection && (
                      <p>
                        Collection {snap.collection.version}
                        {snap.collection.detailed === undefined
                          ? ""
                          : snap.collection.detailed
                            ? " · Detailed"
                            : " · Standard"}
                      </p>
                    )}
                    {auditRows.length > 0 && (
                      <Audit rows={auditRows} names={ownerNames} title={tab} />
                    )}
                    <p>
                      {snap.account === "legacy-summary"
                        ? "Legacy aggregate counts only. State holds the recorded count."
                        : snap.account === "legacy-inventory"
                          ? "Selected inventory tables from a completed local snapshot."
                          : snap.account === "demo"
                            ? "Fictional demo data."
                            : {
                                azure: [
                                  "azure-tenant-network",
                                  "azure-subscription-network",
                                ].includes(snap.scope)
                                  ? "Network and exposure only. Includes network topology and supported services. Other resource types are outside this snapshot."
                                  : snap.scope === "azure-tenant"
                                    ? "Tenant inventory from Azure Resource Graph. Inaccessible subscriptions are outside this snapshot."
                                    : snap.scope === "azure-resource-list"
                                      ? "Basic Azure subscription inventory."
                                      : snap.scope === "azure-subscription"
                                        ? "Subscription inventory from Azure Resource Graph."
                                        : "Resources in one Azure resource group.",
                                aws:
                                  snap.scope === "aws-region"
                                    ? "Regional network and compute inventory."
                                    : snap.scope === "aws-organization"
                                      ? "AWS Organizations directory only. Include a Config aggregator to add resource records."
                                      : snap.scope.startsWith("aws-config-")
                                        ? "AWS Organizations directory and resources recorded by the selected AWS Config aggregator."
                                        : "Logical resources in one CloudFormation stack.",
                                gcp:
                                  snap.scope === "gcp-organization"
                                    ? "Google Cloud organization inventory from Cloud Asset Inventory."
                                    : snap.scope === "project-wide"
                                      ? "Compute Engine, VPC networks, subnets, Cloud Run, Cloud SQL and Cloud Storage in the selected project."
                                      : "Compute Engine instances only.",
                              }[snap.provider]}
                    </p>
                    <p>
                      Missing categories ·{" "}
                      {inventoryGaps(snap).join(", ") || "None reported"}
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
                    <ScoringPanel
                      snap={captured}
                      previous={previous}
                      value={profile}
                      apply={apply}
                    />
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
            <div className="row">
              <button onClick={() => inspectRecord([drawer], false)}>
                Blast radius
              </button>
              {isApplication(drawer) && (
                <button onClick={() => inspectRecord([drawer], true)}>
                  Front chain
                </button>
              )}
            </div>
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

function Audit({
  locate,
  rows,
  names,
  title,
  baseline,
}: {
  locate?: (id: string) => void;
  rows: ReviewRow[];
  names: Map<string, string>;
  title: string;
  baseline?: ReviewRow[];
}) {
  const [filter, setFilter] = useState(""),
    [limit, more] = useState(200),
    [sort, setSort] = useState(() =>
      title === "Public exposure" && rows.some((r) => r.score)
        ? 3 + reviewKeys.filter((k) => rows.some((r) => r[k])).indexOf("score")
        : 2,
    ),
    [reverse, flip] = useState(true),
    [rating, setRating] = useState(""),
    [confidence, setConfidence] = useState("");
  const exposure = title === "Public exposure",
    policy = title === "Access policies";
  const fields = reviewKeys.filter((k) => rows.some((r) => r[k]));
  const heading = [
    "Scope",
    exposure || policy ? "Type" : title === "Findings" ? "Finding" : "Review",
    "Count",
    ...fields.map((k) => reviewFields[k]),
  ];
  const scope = (r: ReviewRow) =>
    r.owner ? (names.get(r.owner) ?? "Unavailable") : "Snapshot";
  const values = (r: ReviewRow) => [
    scope(r),
    r.name,
    String(r.count),
    ...fields.map((k) => r[k] ?? "—"),
  ];
  const matches = (r: ReviewRow) =>
    (!rating || r.rating === rating) &&
    (!confidence || r.confidence === confidence) &&
    (!filter ||
      values(r).join(" ").toLowerCase().includes(filter.toLowerCase()));
  const collator = new Intl.Collator(undefined, { numeric: true });
  const filtered = rows
    .filter(matches)
    .map((r) => ({ r, cells: values(r) }))
    .sort(
      (a, b) =>
        (reverse ? -1 : 1) *
        collator.compare(a.cells[sort] ?? "", b.cells[sort] ?? ""),
    );
  const grid = [heading, ...filtered.map((v) => v.cells)];
  const total = filtered.reduce((sum, v) => sum + v.r.count, 0);
  const comparable =
    baseline?.length &&
    rows.length &&
    reviewKeys.every((k) => fields.includes(k) === baseline.some((r) => r[k]));
  const delta = comparable
    ? total - baseline!.filter(matches).reduce((sum, r) => sum + r.count, 0)
    : undefined;
  return (
    <>
      <div className="ct-tools">
        <b>
          {title} · {total.toLocaleString()} records
        </b>
        {delta !== undefined && (
          <span>
            {delta > 0 ? "+" : ""}
            {delta} vs baseline
          </span>
        )}
        {fields.includes("rating") && (
          <select
            aria-label="Filter rating"
            value={rating}
            onChange={(e) => setRating(e.target.value)}
          >
            <option value="">All ratings</option>
            {[...new Set(rows.map((r) => r.rating).filter(Boolean))]
              .sort()
              .map((v) => (
                <option key={v}>{v}</option>
              ))}
          </select>
        )}
        {fields.includes("confidence") && (
          <select
            aria-label="Filter confidence"
            value={confidence}
            onChange={(e) => setConfidence(e.target.value)}
          >
            <option value="">All confidence levels</option>
            {[...new Set(rows.map((r) => r.confidence).filter(Boolean))]
              .sort()
              .map((v) => (
                <option key={v}>{v}</option>
              ))}
          </select>
        )}
        <input
          aria-label="Filter totals"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={
            fields.includes("resource")
              ? "Filter resources and findings"
              : "Filter totals"
          }
        />
        <button onClick={() => download(title + ".csv", csv(grid))}>CSV</button>
        <button
          onClick={() =>
            download(
              title + ".json",
              JSON.stringify(
                filtered.map(({ r }) => ({
                  scope: scope(r),
                  category: r.name,
                  count: r.count,
                  ...Object.fromEntries(
                    fields.map((k) => [
                      k === "category" ? "classification" : k,
                      r[k],
                    ]),
                  ),
                })),
              ),
            )
          }
        >
          JSON
        </button>
      </div>
      {exposure && (
        <div className="ct-note">
          {!rows.length
            ? "No review entries in this scope. Check Coverage for missing data."
            : fields.length
              ? fields.includes("resource")
                ? "Configuration review only. A public policy or an account that allows anonymous blobs does not prove public data access. Select a resource to locate it."
                : "Recorded configuration by subscription or snapshot. Counts include all records in each matching group."
              : "This snapshot contains only totals. Reimport the original database for available detail."}
        </div>
      )}
      {policy && (
        <div className="ct-note">
          Only resources reporting a public network access setting are counted.
          This policy alone cannot establish internet reachability.
        </div>
      )}
      <div className="ct-table">
        <table>
          <thead>
            <tr>
              {heading.map((name, i) => (
                <th key={name}>
                  <button
                    onClick={() => {
                      setSort(i);
                      flip(i === sort ? !reverse : false);
                    }}
                  >
                    {name}
                    {i === sort ? (reverse ? " ↓" : " ↑") : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.slice(0, limit).map(({ cells, r }, i) => (
              <tr key={i}>
                {cells.map((value, j) => (
                  <td key={j} title={value}>
                    {j >= 3 &&
                    fields[j - 3] === "resource" &&
                    r.resourceId &&
                    locate ? (
                      <button onClick={() => locate(r.resourceId!)}>
                        {value}
                      </button>
                    ) : (
                      value
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {filtered.length > limit && (
          <button onClick={() => more(limit + 200)}>Show more</button>
        )}
      </div>
    </>
  );
}
