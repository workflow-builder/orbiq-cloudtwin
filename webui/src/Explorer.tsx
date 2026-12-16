import React, { useState, useEffect, useRef } from "react";
import { CloudTwinBrand } from "./CloudMark";
import { ScopeTree } from "./ScopeTree";
import { Legend, initialLegend } from "./Hierarchy";
import Diagram, { type CanvasAPI } from "./diagram/Diagram";
import { ToolbarMenu } from "./ToolbarMenu";
import { ActivityTools } from "./Analysis";
import {
  emptyView,
  hierarchyLabels,
  networks,
  labels,
  source,
  partialReview,
  inventoryGaps,
  isOwner,
  type Browse,
  type Snapshot,
} from "./model";
import { csv, download, workbook } from "./reports";
import type { Props } from "./Review";

type Row = Record<string, string | number | string[] | boolean>;
type Card = {
  id: string;
  kind: string;
  label: string;
  info?: string;
  sub?: string;
  vnet?: string;
  is_open?: boolean;
  up?: string;
  readable?: boolean;
  [key: string]: unknown;
};
type Graph = {
  nodes: { data: Card }[];
  edges: { data: { kind: string } }[];
  notes: string[];
  tabs: Record<string, number>;
  types: Record<string, number>;
  stats: { expanded: boolean };
};
type Result = { rows: Row[]; total: number; limited?: boolean };
const layers = {
  public: "Internet exposure",
  pe: "Private endpoints",
  egress: "Egress",
  onprem: "On-prem / gateways",
};
const groups = {
  mg: "management",
  family: "family",
  env: "environment",
  region: "region",
} as const;
type Group = keyof typeof groups;
const reset = {
  expand: [] as string[],
  collapse: [] as string[],
  open: [] as string[],
  all: undefined as boolean | undefined,
  focus: "",
  hops: 1,
};
const toggle = (a: string[], v: string) =>
  a.includes(v) ? a.filter((x) => x !== v) : [...a, v];
const format = (n: number) => n.toLocaleString();
const title = (k: string) =>
  ({
    sub: "ID",
    mg_path: "Management path",
    mg_name: "Group",
    max_sev: "Highest severity",
    n_findings: "Findings",
    n_vnets: "Networks",
    env: "Environment",
    hub_family: "Hub family",
    id: "ID",
    resourceId: "Resource ID",
    targetTenant: "Target tenant",
    entry: "Entry IP",
    remoteId: "Remote ID",
    clientIp: "Client IP",
  })[k] ?? k.replace(/([A-Z])/g, " $1").replace(/^./, (x) => x.toUpperCase());
function guidance(r: Row) {
  const type = String(r.type).toLowerCase();
  if (type.includes("applicationgateway"))
    return "Application Gateway access log · immediate peer. Check forwarded headers for the original client.";
  if (type.includes("apimanagement"))
    return "API Management · CallerIpAddress identifies the previous hop. Check header logging policy.";
  if (type.includes("frontdoor") || type.includes("cdn/profiles"))
    return "Front Door access log · clientIp can be an upstream proxy.";
  if (type.includes("web/sites"))
    return "App Service HTTP logs · CIp is the connecting peer. Check trusted proxy headers in application logs.";
  return "Verify the client address at this hop in the provider logs.";
}

// Only a view description goes over the wire. Slow replies cannot replace a newer scope.
function useView<T>(browse: Browse, body: Record<string, unknown> | null) {
  const key = JSON.stringify(body);
  const [state, set] = useState<{ key: string; data?: T; error?: boolean }>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!body) return;
    const ac = new AbortController();
    const timer = setTimeout(
      () => {
        browse<T>(body, ac.signal)
          .then((data) => {
            if (!ac.signal.aborted) set({ key, data });
          })
          .catch(() => {
            if (!ac.signal.aborted) set({ key, error: true });
          });
      },
      body.search ? 240 : 0,
    );
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [key, attempt]);
  return {
    data: state?.key === key ? state.data : undefined,
    error: state?.key === key && state.error,
    retry() {
      set(undefined);
      retry(attempt + 1);
    },
  };
}
function restore(id: string) {
  const h = new URLSearchParams(location.hash.slice(1));
  return h.get("ct") === id ? h : new URLSearchParams();
}

export function Explorer(
  props: Props & {
    browse: Browse;
    compact?: () => void;
    historyPanel: React.ReactNode;
  },
) {
  const { snap, series, browse, edit, library, select } = props;
  const { id, provider } = snap,
    names = hierarchyLabels[provider],
    net = networks[provider];
  const [hash] = useState(() => restore(id));
  const [group, groupBy] = useState<Group>(
    Object.hasOwn(groups, hash.get("group") ?? "")
      ? (hash.get("group") as Group)
      : "mg",
  );
  const [active, showLayers] = useState(() =>
    hash.has("layers")
      ? hash
          .get("layers")!
          .split(",")
          .filter((k) => Object.hasOwn(layers, k))
      : ["public"],
  );
  // Keep resource IDs, selected branches and focus names out of the URL.
  const stateKey = "ct-view-" + id;
  const [savedView] = useState(() => {
    try {
      if (hash.has("ct"))
        return JSON.parse(sessionStorage.getItem(stateKey) ?? "null") as {
          branches: string[];
          hide: string[];
          tree: typeof reset;
        } | null;
    } catch {}
    return null;
  });
  const [hide, filter] = useState<string[]>(savedView?.hide ?? []);
  const [tree, update] = useState(savedView?.tree ?? reset);
  const [api, ready] = useState<CanvasAPI>();
  const [legend, toggleLegend] = useState(initialLegend);
  const [selected, pick] = useState<Card>();
  const [tab, changeTab] = useState(hash.get("tab") || "Risk");
  const [offset, page] = useState(0),
    [search, find] = useState(""),
    [resource, inspect] = useState("");
  const older = series.slice(series.indexOf(snap) + 1);
  const [base, compare] = useState(
    older.find((s) => s.id === (props.compareTo || hash.get("compare")))?.id ??
      "",
  );
  const [changesOnly, changes] = useState(false);
  const [branches, scope] = useState<string[]>(savedView?.branches ?? []);
  const [saved, name] = useState(""),
    [error, warn] = useState("");
  const [side, sidebar] = useState(false);
  const [height, resize] = useState(57);
  const [exporting, wait] = useState(false);
  const views = library.views[source(snap)] ?? [];
  const before = older.find((s) => s.id === base);
  const label = (s: Snapshot) =>
    [
      library.labels[s.id],
      new Date(s.capturedAt).toLocaleString(),
      s.id.slice(0, 6),
    ]
      .filter(Boolean)
      .join(" · ");
  const common = { id, branches, base };
  const graph = useView<Graph>(browse, {
    ...common,
    op: "graph",
    ...tree,
    group,
    layers: active,
    hide,
    changesOnly,
  });
  const data = graph.data;
  const query =
    tab === "Blast radius"
      ? "blast"
      : tab === "Front chain"
        ? "chain"
        : "table";
  const [opened, markOpen] = useState(false);
  useEffect(() => {
    if (data) markOpen(true);
  }, [data]);
  const result = useView<Result>(
    browse,
    tab === "Snapshots" || !opened || (query !== "table" && !resource)
      ? null
      : {
          ...common,
          branches: tab === "Networks" && resource ? [resource] : branches,
          op: query,
          table: tab,
          offset,
          search,
          resource,
        },
  );
  const anchor = useRef<string>();
  useEffect(() => {
    if (api && data) {
      api.setData(data, { anchor: anchor.current, changes: changesOnly });
      anchor.current = undefined;
    }
  }, [api, data]);
  useEffect(() => {
    const state = new URLSearchParams({
      ct: id,
      group,
      layers: active.join(","),
      tab: query === "table" ? tab : "Resources",
    });
    if (base) state.set("compare", base);
    history.replaceState(
      history.state,
      "",
      location.pathname + location.search + "#" + state,
    );
  }, [id, group, active, tab, base]);
  useEffect(() => {
    try {
      sessionStorage.setItem(
        stateKey,
        JSON.stringify({ branches, tree, hide }),
      );
    } catch {}
  }, [branches, tree, hide]);
  function table(t: string, r = "") {
    changeTab(t);
    page(0);
    find("");
    inspect(r);
  }
  function setScope(ids: string[]) {
    scope(ids);
    inspect("");
    update(reset);
    pick(undefined);
    page(0);
    if (query !== "table") table("Risk");
  }
  function flip(d: Card) {
    anchor.current = d.id;
    if (d.kind === "sub" && d.sub) {
      update({ ...tree, open: toggle(tree.open, d.sub) });
      return;
    }
    if (!["cluster", "envg", "app"].includes(d.kind)) return;
    const down = new Set([d.id]);
    for (const { data: n } of data?.nodes ?? [])
      if (n.up && down.has(n.up)) down.add(n.id);
    const expand = tree.expand.filter((id) => !down.has(id)),
      collapse = tree.collapse.filter((id) => !down.has(id));
    if (d.is_open) collapse.push(d.id);
    else expand.push(d.id);
    update({
      ...tree,
      expand,
      collapse,
      open: tree.open.filter((s) => !down.has("sub:" + s)),
    });
  }
  async function image(format: string) {
    try {
      const a = document.createElement("a");
      a.download = "CloudTwin-" + id + "." + format;
      a.href = (await api!.exportImage(format)).data;
      a.click();
    } catch {
      warn("Image export failed. Try SVG or collapse a branch.");
    }
  }
  const totals = data?.tabs ?? {};
  const tabs = Array.from(
    new Set([
      "Risk",
      "Resources",
      "Networks",
      "Connections",
      "Public exposure",
      "Findings",
      ...(base ? ["Drift"] : []),
      ...Object.keys(totals)
        .filter((k) => k !== "Subscription risk")
        .sort(),
      "Coverage",
      "Snapshots",
    ]),
  );
  const rows = (result.data?.rows ?? []).map(
    (row): Row =>
      query === "chain" ? { ...row, clientIp: guidance(row) } : row,
  );
  const keys = Array.from(new Set(rows.flatMap((r) => Object.keys(r)))).filter(
    (k) => !["table", "factors", "fixedBase"].includes(k),
  );
  const priority = [
    "change",
    "hop",
    "name",
    "score",
    "max_sev",
    "rating",
    "resource",
    "mechanism",
    "type",
    "state",
    "clientIp",
    "via",
    "owner",
    "region",
  ];
  keys.sort(
    (a, b) => (priority.indexOf(a) + 1 || 99) - (priority.indexOf(b) + 1 || 99),
  );
  const total = result.data?.total ?? 0;
  const grid = [
    keys.map(title),
    ...rows.map((r) => keys.map((k) => String(r[k] ?? ""))),
  ];
  const partial = partialReview(snap) || inventoryGaps(snap).length > 0;
  const hasOwners = snap.resources.some(isOwner);
  const scopeName = branches.length
    ? format(branches.filter((k) => !k.startsWith("group:")).length) +
      " selected"
    : "Directory";
  const showNetworks = (s: string) => {
    update({ ...tree, open: Array.from(new Set([...tree.open, s])) });
    table("Networks", s);
  };
  async function saveScope() {
    try {
      await edit({
        action: "views",
        id,
        views: [
          ...views.filter((v) => v.name !== saved.trim()),
          { ...emptyView, branches, name: saved.trim() },
        ],
      });
      name("");
    } catch {
      warn("Could not save scope.");
    }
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
            value={id}
            onChange={(e) => select(e.target.value)}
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
            value={base}
            onChange={(e) => {
              compare(e.target.value);
              changes(false);
              props.attach(undefined);
              if (!e.target.value && tab === "Drift") table("Risk");
            }}
          >
            <option value="">— none —</option>
            {older.map((s) => (
              <option key={s.id} value={s.id}>
                {label(s)}
              </option>
            ))}
          </select>
        </label>
        <button
          className={partial ? "chip warn" : "chip"}
          onClick={() => table("Coverage")}
        >
          {partial ? "Coverage gaps" : "Coverage"}
        </button>
        <span className="spacer" />
        {props.controls}
      </div>
      <div id="app" className={side ? "side-open" : ""}>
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
              <b>{format(snap.summary?.resources ?? snap.resources.length)}</b>{" "}
              records ·{" "}
              {format(
                snap.summary?.connections ?? snap.connections?.length ?? 0,
              )}{" "}
              connections
            </p>
            {hasOwners && (
              <>
                <button
                  onClick={() => setScope([])}
                  aria-pressed={!branches.length}
                >
                  Directory
                </button>{" "}
                <span className="muted">
                  {branches.length
                    ? scopeName
                    : "All " + names.leaves.toLowerCase()}
                </span>
                <ScopeTree
                  resources={snap.resources}
                  view={{ ...emptyView, branches }}
                  provider={provider}
                  update={(v) => setScope(v.branches ?? [])}
                />
                <details>
                  <summary>Saved scopes</summary>
                  {views.map((v) => (
                    <button
                      key={v.name}
                      onClick={() => setScope(v.branches ?? [])}
                    >
                      {v.name}
                    </button>
                  ))}
                  <input
                    placeholder="Scope name"
                    value={saved}
                    maxLength={60}
                    onChange={(e) => name(e.target.value)}
                  />
                  <button disabled={!saved.trim()} onClick={saveScope}>
                    Save scope
                  </button>
                </details>
              </>
            )}
          </section>
          <section>
            <h3>Group by</h3>
            <select
              aria-label="Group by"
              value={group}
              onChange={(e) => {
                groupBy(e.target.value as Group);
                update(reset);
                pick(undefined);
              }}
            >
              <option value="mg">{names.group}</option>
              <option value="family">Hub family</option>
              <option value="env">Environment</option>
              <option value="region">Region</option>
            </select>
            <h3>Layers</h3>
            {Object.entries(layers).map(([k, v]) => (
              <label className="cb" key={k}>
                <input
                  type="checkbox"
                  checked={active.includes(k)}
                  onChange={() => showLayers(toggle(active, k))}
                />
                {v}
              </label>
            ))}
          </section>
          <section>
            <button onClick={props.sketch}>Sketch a network</button>{" "}
            {props.compact && (
              <button onClick={props.compact}>Inventory workspace</button>
            )}
          </section>
          {!snap.review?.some((r) => r.table === "Subscription risk") &&
            provider === "azure" &&
            !snap.collection?.version?.startsWith("2026-12-16") && (
              <p className="muted">
                This snapshot may lack peering state, next hops and listener
                details. Only recorded data is shown.
              </p>
            )}
        </aside>
        <div id="main">
          <div id="graphPane" style={{ height: height + "%" }}>
            <div id="gbar">
              <button className="ct-side-open" onClick={() => sidebar(!side)}>
                Scope
              </button>
              <button onClick={() => update({ ...reset, all: true })}>
                Expand all
              </button>
              <button onClick={() => update({ ...reset, all: false })}>
                Collapse all
              </button>
              <button onClick={() => api?.fit()}>Fit</button>
              <button
                onClick={() => {
                  update(reset);
                  filter([]);
                  pick(undefined);
                  api?.clear();
                  changes(false);
                }}
              >
                Reset
              </button>
              <ToolbarMenu
                title="Filter exposed resource types"
                label="Resources"
                active={!!hide.length}
              >
                <button onClick={() => filter([])}>Show all</button>
                {Object.entries(data?.types ?? {}).map(([k, n]) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      checked={!hide.includes(k)}
                      onChange={() => filter(toggle(hide, k))}
                    />{" "}
                    {k} · {format(n)}
                  </label>
                ))}
                {data && !Object.keys(data.types).length && (
                  <p>No exposures in scope</p>
                )}
              </ToolbarMenu>
              {base && (
                <button
                  aria-pressed={changesOnly}
                  onClick={() => changes(!changesOnly)}
                >
                  Changes only
                </button>
              )}
              {tree.focus && (
                <>
                  <button onClick={() => update(reset)}>Exit focus</button>
                  <select
                    aria-label="Focus depth"
                    value={tree.hops}
                    onChange={(e) => update({ ...tree, hops: +e.target.value })}
                  >
                    {[1, 2, 3].map((h) => (
                      <option key={h} value={h}>
                        {h} hop{h > 1 ? "s" : ""}
                      </option>
                    ))}
                  </select>
                </>
              )}
              <span className="muted">
                {data
                  ? format(totals.Resources ?? 0) +
                    " resources · " +
                    format(totals.Connections ?? 0) +
                    " links"
                  : graph.error
                    ? ""
                    : "Opening saved map…"}
              </span>
              <span className="spacer" />
              {["png", "svg"].map((fmt) => (
                <button
                  key={fmt}
                  disabled={!data || exporting}
                  onClick={async () => {
                    wait(true);
                    try {
                      await image(fmt);
                    } finally {
                      wait(false);
                    }
                  }}
                >
                  {fmt.toUpperCase()}
                </button>
              ))}
            </div>
            {graph.error && (
              <div role="alert">
                Could not open the saved map.{" "}
                <button onClick={graph.retry}>Retry</button>
              </div>
            )}
            {data?.notes.map((n) => (
              <div key={n} className="ct-map-note">
                {n}
              </div>
            ))}
            {error && (
              <div role="alert">
                {error}
                <button onClick={() => warn("")}>Dismiss</button>
              </div>
            )}
            <div id="cy" className={legend ? "ct-with-legend" : undefined}>
              <Diagram
                onReady={ready}
                opts={{
                  networkMap: true,
                  headings: [
                    "Internet · on-prem",
                    "Hubs",
                    "Spoke groups",
                    "Environments",
                    names.leaves + " · app groups",
                    names.leaves + " · " + net.plural,
                    net.plural + " · exposed services",
                    "Outside scope · unreadable",
                  ],
                  onNodeClick: pick,
                  onEdgeClick: pick,
                  onDeselect: () => pick(undefined),
                  onToggle: flip,
                  onExpand: flip,
                  onNodeDoubleClick: flip,
                  onNodeContext: pick,
                }}
              />
            </div>
            {data && (
              <Legend
                data={data}
                group={groups[group]}
                open={legend}
                change={toggleLegend}
                provider={provider}
              />
            )}
            {selected && (
              <div className="ct-map-note">
                <button onClick={() => pick(undefined)}>Close</button>{" "}
                <b>{selected.label || selected.kind}</b> {selected.info}
                {["cluster", "envg", "app", "hub", "sub", "vnet"].includes(
                  selected.kind,
                ) && (
                  <button
                    onClick={() => update({ ...reset, focus: selected.id })}
                  >
                    Focus
                  </button>
                )}
                {selected.sub && (
                  <button onClick={() => showNetworks(selected.sub!)}>
                    Show {net.plural}
                  </button>
                )}
                {(selected.vnet || (selected.sub && hasOwners)) && (
                  <button
                    onClick={() =>
                      table("Blast radius", selected.vnet || selected.sub!)
                    }
                  >
                    Blast radius
                  </button>
                )}
              </div>
            )}
          </div>
          <div
            id="splitter"
            role="separator"
            onPointerDown={(e) =>
              e.currentTarget.setPointerCapture(e.pointerId)
            }
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                const rect =
                  e.currentTarget.parentElement!.getBoundingClientRect();
                resize(
                  Math.min(
                    83,
                    Math.max(20, (100 * (e.clientY - rect.top)) / rect.height),
                  ),
                );
              }
            }}
          />
          <div id="tablePane">
            <div id="tabs">
              {tabs.map((k) => (
                <button
                  key={k}
                  className={tab === k ? "on" : ""}
                  onClick={() => table(k)}
                >
                  {k === "Risk"
                    ? names.leaves
                    : k === "Networks"
                      ? net.plural
                      : k}{" "}
                  {k !== "Snapshots" && (
                    <span className="n">{format(totals[k] ?? 0)}</span>
                  )}
                </button>
              ))}
            </div>
            {tab === "Snapshots" ? (
              props.historyPanel
            ) : (
              <>
                <div id="tbar">
                  {tab === "Networks" && resource && (
                    <button onClick={() => table("Networks")}>
                      Show all {net.plural}
                    </button>
                  )}
                  {query === "table" ? (
                    <input
                      type="search"
                      placeholder={
                        tab === "Resources"
                          ? "Filter resources"
                          : "Filter " + tab.toLowerCase()
                      }
                      value={search}
                      maxLength={512}
                      onChange={(e) => {
                        page(0);
                        find(e.target.value);
                      }}
                    />
                  ) : (
                    <>
                      <button onClick={() => table("Resources")}>
                        ← Resources
                      </button>
                      <b>{tab}</b>
                    </>
                  )}
                  {result.error ? (
                    <span role="alert">
                      Could not open this table.{" "}
                      <button onClick={result.retry}>Retry</button>
                    </span>
                  ) : !result.data ? (
                    <span>Loading…</span>
                  ) : (
                    <span>
                      {total
                        ? format(offset + 1) +
                          "–" +
                          format(offset + rows.length)
                        : 0}{" "}
                      of {format(total)} records
                    </span>
                  )}
                  {query === "table" && (
                    <>
                      <button
                        disabled={!offset}
                        onClick={() => page(offset - 100)}
                      >
                        Previous
                      </button>
                      <button
                        disabled={offset + 100 >= total}
                        onClick={() => page(offset + 100)}
                      >
                        Next
                      </button>
                    </>
                  )}
                  <span className="spacer" />
                  <button
                    disabled={!rows.length}
                    onClick={() => download(tab + ".csv", csv(grid))}
                  >
                    Page CSV
                  </button>
                  <button
                    disabled={!rows.length}
                    onClick={() =>
                      download(tab + ".xlsx", workbook({ [tab]: grid }))
                    }
                  >
                    Page Excel
                  </button>
                </div>
                {tab === "Drift" && before && (
                  <ActivityTools
                    snap={snap}
                    previous={before}
                    lookup={props.lookup}
                    attach={props.attach}
                    activity={props.attachment?.report}
                  />
                )}
                {tab === "Coverage" &&
                  inventoryGaps(snap).map((g) => <p key={g}>{g}</p>)}
                {query !== "table" && (
                  <div className="ct-map-note">
                    {query === "blast"
                      ? "Recorded links within four hops, including peerings. Routing and firewall policy determine actual reachability."
                      : "Hop 0 is the application. Later hops are upstream references. Verify any additional proxies with logs."}{" "}
                    {result.data?.limited &&
                      "First 300 related resources shown."}
                  </div>
                )}
                <div className="ct-table">
                  <table>
                    <thead>
                      <tr>
                        <th>Explore</th>
                        {keys.map((k) => (
                          <th key={k}>{title(k)}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => {
                        const rid = String(r.id || r.resourceId || r.sub || "");
                        return (
                          <tr key={i}>
                            <td>
                              {tab === "Risk" && (
                                <button
                                  onClick={() => showNetworks(String(r.sub))}
                                >
                                  Show {net.plural}
                                </button>
                              )}
                              {rid && (
                                <button
                                  onClick={() => table("Blast radius", rid)}
                                >
                                  Blast radius
                                </button>
                              )}
                              {rid && tab !== "Risk" && (
                                <button
                                  onClick={() => table("Front chain", rid)}
                                >
                                  Front chain
                                </button>
                              )}
                            </td>
                            {keys.map((k) => (
                              <td key={k} title={String(r[k] ?? "")}>
                                {String(r[k] ?? "")}
                              </td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {result.data && !total && (
                    <p>No matching records in this scope.</p>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
