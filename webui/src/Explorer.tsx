import { SyncBar } from "./LiveSync";
import { Finder } from "./Finder";
import { Timeline } from "./Timeline";
import { useWalk, type WalkStart } from "./ResourceWalk";
import React, { useState, useEffect, useRef } from "react";
import { CloudTwinBrand } from "./CloudMark";
import {
  MapScope,
  resolve,
  path,
  severity,
  type Directory,
  type Subscription,
} from "./MapScope";
import {
  catalog,
  columnsFor,
  title,
  rowValues,
  type Row,
} from "./reviewColumns";
import { activeFile, bundle, excel, kpi } from "./MapReports";
import { ResourcesMenu } from "./ToolbarMenu";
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
import { download } from "./reports";
import type { View } from "./model";
import type { Props } from "./Review";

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
  edges: { data: Card }[];
  changed: string[];
  notes: string[];
  tabs: Record<string, number>;
  types: Record<string, number>;
  stats: { expanded: boolean; nodes: number; edges: number };
};
type Result = { rows: Row[]; total: number; limited?: boolean };
const layers = {
  public: "Internet exposure",
  egress: "Egress (NVA / direct internet)",
  pe: "Private endpoints across subscriptions",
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
      body.search || Object.keys(body.where ?? {}).length ? 200 : 0,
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

function walkTarget(tab: string, r: Row): WalkStart | undefined {
  if (tab === "Resources" && r.id) return { resourceId: String(r.id) };
  if (tab !== "Findings" || !r.resourceId) return;
  return {
    resourceId: String(r.resourceId),
    name: String(r.name),
    code: String(r.code || ""),
    rating: String(r.rating || ""),
    evidence: String(r.evidence || ""),
  };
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
          view?: View;
          branches?: string[];
          hide: string[];
          tree: typeof reset;
        } | null;
    } catch {}
    return null;
  });
  const [hide, filter] = useState<string[]>(savedView?.hide ?? []);
  const [tree, update] = useState(savedView?.tree ?? reset);
  const [api, ready] = useState<CanvasAPI>();
  const [legend, toggleLegend] = useState(
    () => window.innerWidth > 650 && initialLegend(),
  );
  const [choice, pick] = useState<Card>();
  const [tab, changeTab] = useState(
    hash.get("tab") || (props.compareTo ? "Drift" : "Selection"),
  );
  const [offset, page] = useState(0),
    [search, find] = useState(""),
    [resource, inspect] = useState("");
  const older = series.slice(series.indexOf(snap) + 1);
  const [manualBase, compare] = useState(
    older.find((s) => s.id === (props.compareTo || hash.get("compare")))?.id ??
      "",
  );
  const base = props.replay.active ? older[0]?.id || "" : manualBase;
  const [changesOnly, changes] = useState(!!base);
  const [view, scope] = useState<View>(
    savedView?.view ?? { ...emptyView, branches: savedView?.branches ?? [] },
  );
  const [error, warn] = useState("");
  const [order, sort] = useState({ sort: "", desc: false }),
    [where, filterBy] = useState<Record<string, string>>({});
  const [blind, conceal] = useState<Record<string, string[]>>({}),
    [moved, reorder] = useState<Record<string, string[]>>({});
  const [job, working] = useState(""),
    [report, reportText] = useState("");
  const stop = useRef<AbortController>();
  const [folded, fold] = useState(false),
    [released, release] = useState(false);
  const [blast, setBlast] = useState(""),
    [chain, setChain] = useState(""),
    [candidates, matches] = useState<Row[]>([]);
  const [investigation, mode] = useState("");
  const directory = useView<Directory>(browse, { id, op: "directory" });
  const dir = directory.data;
  const owners = React.useMemo(
    () => new Map(dir?.subscriptions.map((s) => [s.sub, s])),
    [dir],
  );
  const {
    active: walk,
    start: startWalk,
    owner: enterOwner,
  } = useWalk(snap, (key) => owners.get(key)?.name, browse);
  function enter(d: Card) {
    if (d.kind === "sub" && d.sub) enterOwner(d.sub, d.label);
    else if (d.kind === "vnet" && d.vnet && d.sub)
      enterOwner(d.sub, owners.get(d.sub)?.name || d.sub, {
        id: String(d.networkId || d.vnet),
        label: d.label,
      });
    else if (!d.is_open) flip(d);
  }
  const scoped = React.useMemo(
    () =>
      resolve(
        dir,
        view,
        names.leaves,
        snap.scope.startsWith("azure-tenant") ? "Whole tenant" : snap.scope,
      ),
    [dir, view],
  );
  const branches = scoped.ids;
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
  const graph = useView<Graph>(
    browse,
    !dir
      ? null
      : {
          ...common,
          op: "graph",
          ...tree,
          group,
          layers: active,
          hide,
          changesOnly,
        },
  );
  const compareMap =
    props.replay.active && !!before && !props.replay.gap && !changesOnly;
  const priorGraph = useView<Graph>(
    browse,
    dir && compareMap
      ? {
          ...common,
          id: before!.id,
          base: "",
          op: "graph",
          ...tree,
          group,
          layers: active,
          hide,
          changesOnly: false,
        }
      : null,
  );
  const data = graph.data;
  const drawing = !!data && (!compareMap || !!priorGraph.data);
  const frameError = !!directory.error || !!graph.error || !!priorGraph.error;
  const query =
    tab === "Blast radius"
      ? "blast"
      : tab === "Front chain"
        ? "chain"
        : "table";
  const wasReplaying = React.useRef(false);
  React.useLayoutEffect(() => {
    const reset = props.replay.active || wasReplaying.current;
    wasReplaying.current = props.replay.active;
    if (!reset) return;
    pick(undefined);
    release(false);
    page(0);
    matches([]);
    inspect("");
    changes(false);
    api?.clear();
    if (query !== "table" || (!base && tab === "Drift")) changeTab("Selection");
  }, [id, props.replay.active]);
  const selected =
    (choice && data?.nodes.find((n) => n.data.id === choice.id)?.data) ||
    choice;
  function members(d?: Card): string[] | undefined {
    if (!d) return;
    if (d.sub) return [d.sub];
    if (Array.isArray(d.members)) return d.members;
    if (d.kind === "hub")
      return scoped.list
        .filter((s) => s.hub_ids.includes(String(d.hub)))
        .map((s) => s.sub);
    if (["cluster", "envg", "app"].includes(d.kind))
      return scoped.list
        .filter((s) => path(s, group).includes(d.id))
        .map((s) => s.sub);
  }
  const endpoint = (id: unknown) =>
    data?.nodes.find((n) => n.data.id === id)?.data;
  const edgeA = endpoint(selected?.source),
    edgeB = endpoint(selected?.target);
  const picked = React.useMemo(() => {
    const a = members(edgeA),
      b = members(edgeB);
    if (a && b) {
      if (selected?.kind === "peering" || selected?.kind === "contains") {
        const other = new Set(b);
        return a.filter((s) => other.has(s));
      }
      return [...new Set([...a, ...b])];
    }
    return a || b || members(selected);
  }, [selected, edgeA, edgeB, scoped, group]);
  const activeIds =
    !released && picked ? (picked.length ? picked : ["\u0001"]) : branches;
  const subset = React.useMemo(() => {
    const ids = new Set(activeIds);
    return ids.size ? scoped.list.filter((s) => ids.has(s.sub)) : scoped.list;
  }, [scoped, JSON.stringify(activeIds)]);
  // Preserve both endpoints. A union of subscriptions alone loses the
  // relationship represented by an aggregated line.
  const selection = React.useMemo(() => {
    if (!selected || released) return;
    const d = selected;
    const left = members(edgeA ?? d) ?? [];
    const right = members(edgeB) ?? [];
    const ext = String(edgeB?.id ?? d.id);
    const network = [d, edgeA, edgeB].find((x) => x?.kind === "vnet");
    const hub = [d, edgeA, edgeB].find((x) => x?.kind === "hub");
    const entry = [d, edgeA, edgeB].find((x) => x?.kind === "entry");
    const nva = [d, edgeA, edgeB].find((x) => x?.kind === "nva");
    const local = String((d.source ? edgeA : network)?.vnet ?? "");
    const remote = String(
      hub?.hub ??
        (ext.startsWith("ext:")
          ? ext.replace(/^ext:(sub:)?/, "")
          : (edgeB?.vnet ?? "")),
    );
    const value = entry
      ? entry.id.slice(("pub:" + entry.sub + ":").length)
      : (nva?.id.slice(4) ?? "");
    const kind = entry
      ? "entry"
      : d.kind === "pe" && ext.startsWith("ext:sub:")
        ? "externalPE"
        : d.kind;
    if (
      ![
        "added",
        "removed",
        "externalPE",
        "pe",
        "external",
        "peering",
        "bypass",
        "entry",
        "public",
        "egress",
        "direct",
        "nva",
        "nvalink",
        "sub",
        "vnet",
        "hub",
        "onprem",
        "internet",
      ].includes(kind)
    )
      return;
    return { kind, left, right, local, remote, value };
  }, [selected, released, edgeA, edgeB, scoped, group]);
  const scopedCounts = useView<{ tabs: Record<string, number> }>(
    browse,
    !released && (picked || selection)
      ? { op: "counts", ...common, branches: activeIds, selection }
      : null,
  );
  const tableBody = {
    ...common,
    branches: activeIds,
    op: query,
    table: tab,
    selection,
    search,
    resource,
    where,
    ...order,
  };
  const result = useView<Result>(
    browse,
    !dir ||
      ["Selection", "Snapshots", "Risk"].includes(tab) ||
      (query !== "table" && !resource)
      ? null
      : { ...tableBody, offset },
  );
  const risk = React.useMemo(() => {
    if (tab !== "Risk") return [];
    const key = order.sort || "score",
      sign = order.sort ? (order.desc ? -1 : 1) : -1;
    return subset
      .filter(
        (s) =>
          (!search ||
            Object.values(s)
              .join(" ")
              .toLowerCase()
              .includes(search.toLowerCase())) &&
          Object.entries(where).every(([k, q]) =>
            String(s[k] ?? "")
              .toLowerCase()
              .includes(q.toLowerCase()),
          ),
      )
      .sort((a, b) => {
        const n =
          key === "max_sev" || key === "exposure_rating"
            ? severity(String(a[key])) - severity(String(b[key]))
            : String(a[key]).localeCompare(String(b[key]), undefined, {
                numeric: true,
              });
        return sign * n || a.name.localeCompare(b.name);
      });
  }, [subset, search, where, order, tab]);
  const pageData =
    tab === "Risk"
      ? { rows: risk.slice(offset, offset + 100), total: risk.length }
      : result.data;
  const pending = useRef<string>();
  const pane = useRef<HTMLDivElement>(null);
  useEffect(() => () => stop.current?.abort(), []);
  useEffect(() => {
    pane.current
      ?.querySelector("#tabs .on")
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [tab]);
  const anchor = useRef<string>();
  useEffect(() => {
    if (api && data && drawing) {
      api.setData(data, {
        anchor: anchor.current,
        changes: changesOnly,
        replay: props.replay.active
          ? { previous: priorGraph.data, partial: props.replay.gap }
          : undefined,
      });
      anchor.current = undefined;
      const target = pending.current;
      if (target && data.nodes.some((n) => n.data.id === target)) {
        pending.current = undefined;
        const first = requestAnimationFrame(() =>
          requestAnimationFrame(() => api.focus(target)),
        );
        return () => cancelAnimationFrame(first);
      }
    }
  }, [
    api,
    data,
    drawing,
    priorGraph.data,
    props.replay.active,
    props.replay.gap,
  ]);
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
      sessionStorage.setItem(stateKey, JSON.stringify({ view, tree, hide }));
    } catch {}
  }, [view, tree, hide]);
  function table(t: string, r = "", filters: Record<string, string> = {}) {
    changeTab(t);
    fold(false);
    page(0);
    find("");
    inspect(r);
    filterBy(filters);
    sort({
      sort:
        (
          {
            "Public exposure": "score",
            Findings: "rating",
            Hubs: "spokes",
            "Next hops": "subnets",
          } as Record<string, string>
        )[t] ?? "",
      desc: true,
    });
  }
  function clear() {
    pick(undefined);
    release(false);
    api?.clear();
    page(0);
    filterBy({});
    pending.current = undefined;
  }
  function setScope(next: View) {
    walk?.close();
    scope(next);
    clear();
    inspect("");
    update({ ...reset, hops: tree.hops });
    matches([]);
    find("");
    if (query !== "table") table("Selection");
  }
  function selectCard(d: Card) {
    pick(d);
    release(false);
    table("Selection");
  }
  function reveal(s: Subscription) {
    const key = "sub:" + s.sub;
    pending.current = key;
    changes(false);
    update({
      ...tree,
      focus: "",
      expand: [...new Set([...tree.expand, ...path(s, group).filter(Boolean)])],
      collapse: tree.collapse.filter((x) => !path(s, group).includes(x)),
    });
    selectCard({ id: key, kind: "sub", sub: s.sub, label: s.name });
    if (api?.focus(key)) pending.current = undefined;
  }
  function focus(d: Card) {
    selectCard(d);
    update({ ...reset, focus: d.id, hops: tree.hops });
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
  const filtered = !!(selected && (picked || selection) && !released);
  const counts =
    !released && (picked || selection)
      ? ({ ...scopedCounts.data?.tabs, Risk: subset.length } as Record<
          string,
          number
        >)
      : totals;
  const tabs = [
    ...new Set([
      "Selection",
      ...Object.keys(catalog).filter(
        (k) =>
          (k !== "Drift" || base) &&
          (provider === "azure" ||
            k === "Coverage" ||
            k === "Drift" ||
            k === "Risk" ||
            k === "Networks" ||
            totals[k]),
      ),
      "Resources",
      "Connections",
      ...Object.keys(totals)
        .filter((k) => k !== "Subscription risk")
        .sort(),
      "Snapshots",
    ]),
  ];
  const rows = (pageData?.rows ?? []).map(
    (r): Row =>
      query === "chain"
        ? { ...r, clientIp: guidance(r) }
        : rowValues(r, owners),
  );
  const cols = columnsFor(tab, rows, provider);
  // Only omit an empty column when the entire result fits here. Keep active
  // filters and sorts accessible even when no matching values remain.
  if (
    rows.length &&
    rows.length === pageData?.total &&
    !offset &&
    !search &&
    !Object.keys(where).length
  ) {
    for (const k of Object.keys(cols))
      if (order.sort !== k && !rows.some((r) => String(r[k] ?? "").trim()))
        delete cols[k];
  }
  const arranged = [
    ...new Set([...(moved[tab] ?? []), ...Object.keys(cols)]),
  ].filter((k) => Object.hasOwn(cols, k));
  const keys = arranged.filter((k) => !blind[tab]?.includes(k));
  const total = pageData?.total ?? 0;
  const presetNames: PresetName[] =
    provider !== "azure"
      ? []
      : query === "blast"
        ? [
            "resource",
            "paths",
            "integration",
            "exposure",
            "networks",
            "bypass",
            "hubs",
          ]
        : query === "chain"
          ? ["resource", "chain"]
          : tab === "Log coverage"
            ? ["checked", "workspaces", "missing"]
            : [];
  async function focusInvestigation() {
    await run(async (c) => {
      const members = new Set<string>();
      const tableName = query === "chain" ? "chain" : "focus";
      for (let offset = 0; ; ) {
        const data = await browse<Result>(
          { op: "preset", id, resource, table: tableName, take: 500, offset },
          c.signal,
        );
        for (const row of data.rows)
          if (row.owner && owners.has(String(row.owner)))
            members.add(String(row.owner));
        offset += data.rows.length;
        if (offset >= data.total || !data.rows.length) break;
      }
      if (members.size) setScope({ ...emptyView, branches: [...members] });
    });
  }
  const partial = partialReview(snap) || inventoryGaps(snap).length > 0;
  const inferred =
    dir &&
    Math.max(
      dir.inferred,
      snap.review?.find((r) => r.table === "Coverage" && r.name === "Hub")
        ?.count ?? 0,
    );
  const detailed = snap.collection?.detailed;
  const canExport = !!dir && !job;
  async function run(
    task: (c: {
      browse: Browse;
      signal: AbortSignal;
      progress: (s: string) => void;
    }) => Promise<void>,
  ) {
    if (stop.current) return;
    const ac = (stop.current = new AbortController());
    working("Preparing…");
    try {
      await task({ browse, signal: ac.signal, progress: working });
    } catch {
      if (!ac.signal.aborted)
        warn(
          "Could not finish the request. Retry or check the snapshot coverage.",
        );
    } finally {
      stop.current = undefined;
      working("");
    }
  }
  async function investigate(t: string, q: string) {
    const text = q.trim();
    if (!text) return;
    await run(async (c) => {
      mode(t);
      matches([]);
      const app = provider === "azure" && t === "Front chain",
        name = app
          ? text
              .replace(/^https?:\/\//i, "")
              .split("/")[0]
              .replace(/\.azurewebsites\.net$/i, "")
          : text;
      const res = await browse<Result>(
        {
          op: "preset",
          id,
          branches,
          table: "search",
          resource: app ? "app" : "",
          search: name,
        },
        c.signal,
      );
      const exact = res.rows.filter((r) =>
        [r.name, r.id, r.fqdn].some(
          (x) => String(x ?? "").toLowerCase() === name.toLowerCase(),
        ),
      );
      const choices = exact.length ? exact : res.rows;
      if (!choices.length)
        warn(
          "No matching " + (app ? "App Service" : "resource") + " in scope.",
        );
      else if (choices.length === 1 && res.total <= 100)
        table(t, String(choices[0].id));
      else {
        matches(choices);
        if (res.total > 100)
          warn(
            "Showing candidates from the first 100 matches. Narrow the search or scope.",
          );
      }
    });
  }
  const titleOf = (t: string) => title(t, provider);
  const nameOf = (d: Card) =>
    d.source
      ? [edgeA?.label, d.kind, edgeB?.label].filter(Boolean).join(" → ")
      : d.label || d.kind;
  const [hiddenSections, sectionsOff] = useState<string[]>([]);
  function setSections(value: boolean) {
    pane.current
      ?.querySelectorAll<HTMLDetailsElement>(".ct-section")
      .forEach((el) => (el.open = value));
  }
  const sections = selected ? detailSections(selected, !!base) : [];
  return (
    <>
      <div id="top" className="ct-map-top">
        {props.connector}
        <CloudTwinBrand />
        <label>
          Snapshot{" "}
          <select
            aria-label="Snapshot"
            title={label(snap)}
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
            disabled={props.replay.active}
            value={base}
            onChange={(e) => {
              compare(e.target.value);
              changes(!!e.target.value);
              clear();
              props.attach(undefined);
              table(e.target.value ? "Drift" : "Selection");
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
          Coverage:{" "}
          {provider === "azure" ? (
            <>
              {inferred ?? "…"} hub{inferred === 1 ? "" : "s"} inferred · deep
              scan:{" "}
              {detailed == null ? "unrecorded" : detailed ? "yes" : "not run"}
            </>
          ) : partial ? (
            "gaps"
          ) : (
            "details"
          )}
          {partial && " · Partial"}
        </button>
        <span className="scope-label" title={scoped.name}>
          Scope: {scoped.name}
        </span>
        <div className="ct-map-actions">
          <button
            disabled={!canExport}
            onClick={() =>
              run(async (c) =>
                reportText(
                  await kpi(
                    c,
                    snap,
                    branches,
                    scoped.name,
                    before,
                    totals.Drift,
                  ),
                ),
              )
            }
          >
            KPIs
          </button>
          <button
            className="primary"
            disabled={!canExport}
            onClick={() =>
              run((c) =>
                excel(
                  c,
                  snap,
                  branches,
                  scoped.name,
                  scoped.list,
                  owners,
                  before,
                  totals.Drift,
                ),
              )
            }
          >
            Export Excel
          </button>
          {props.newSnapshot}
          <button
            disabled={!canExport}
            title="Download the entire snapshot, including all scopes"
            onClick={() => run((c) => bundle(c, snap))}
          >
            Snapshot bundle
          </button>
        </div>
      </div>
      {report && (
        <dialog
          className="ct-kpis"
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onClose={() => reportText("")}
        >
          <div className="row">
            <button onClick={() => navigator.clipboard.writeText(report)}>
              Copy as text
            </button>
            <button onClick={() => download("KPIs.md", report)}>
              Download
            </button>
            <span className="spacer" />
            <button onClick={() => reportText("")}>Close</button>
          </div>
          <pre>{report}</pre>
        </dialog>
      )}
      <div id="app" className={"ct-map " + (side ? "side-open" : "")}>
        <aside id="side">
          <MapScope
            snap={snap}
            dir={dir}
            view={view}
            list={scoped.list}
            update={setScope}
            reveal={reveal}
            selected={selected?.sub}
            views={views}
            save={async (views) => {
              try {
                await edit({ action: "views", id, views });
                return true;
              } catch {
                warn("Could not save scopes.");
                return false;
              }
            }}
          />
          <section>
            <h3>Diagram</h3>
            <label>
              Group spokes by{" "}
              <select
                aria-label="Group by"
                value={group}
                onChange={(e) => {
                  groupBy(e.target.value as Group);
                  clear();
                  update({ ...reset, hops: tree.hops });
                }}
              >
                <option value="mg">{names.group}</option>
                <option value="env">Environment</option>
                <option value="region">Region</option>
                <option value="family">Hub family</option>
              </select>
            </label>
            <div className="sub-h">Layers</div>
            {Object.entries(layers).map(([k, v]) => (
              <label className="cb" key={k}>
                <input
                  type="checkbox"
                  checked={active.includes(k)}
                  onChange={() => {
                    clear();
                    showLayers(toggle(active, k));
                  }}
                />
                {k === "pe" && provider !== "azure"
                  ? "Private endpoints across " + names.leaves.toLowerCase()
                  : v}
              </label>
            ))}
          </section>
          <section>
            <h3>Investigate</h3>
            <div className="sub-h">Blast radius from a resource</div>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                investigate("Blast radius", blast);
              }}
            >
              <input
                aria-label="Blast radius from a resource"
                placeholder="resource name, e.g. a key vault"
                value={blast}
                onChange={(e) => setBlast(e.target.value)}
                maxLength={512}
              />
              <button>Go</button>
            </form>
            <div className="sub-h">
              Front chain {provider === "azure" && "for an App Service"}
            </div>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                investigate("Front chain", chain);
              }}
            >
              <input
                aria-label="Front chain"
                placeholder="app name or host"
                value={chain}
                onChange={(e) => setChain(e.target.value)}
                maxLength={512}
              />
              <button>Go</button>
            </form>
            {candidates.length > 0 && (
              <select
                aria-label="Matching resources"
                value=""
                onChange={(e) => {
                  if (e.target.value) {
                    table(investigation, e.target.value);
                    matches([]);
                  }
                }}
              >
                <option value="">Choose a resource…</option>
                {candidates.map((r) => (
                  <option key={String(r.id)} value={String(r.id)}>
                    {r.name} · {r.subscription} · {r.group} · {r.id}
                  </option>
                ))}
              </select>
            )}
            <label className="sub-h">
              Neighbourhood hops{" "}
              <select
                value={tree.hops}
                onChange={(e) => update({ ...tree, hops: +e.target.value })}
              >
                {[1, 2, 3].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <div className="row">
              <button onClick={() => table("Log coverage")}>
                Log coverage
              </button>
              <button
                onClick={() => {
                  clear();
                  update(reset);
                  matches([]);
                  setBlast("");
                  setChain("");
                  table("Selection");
                }}
              >
                Clear investigation
              </button>
            </div>
          </section>
          <section>
            <h3>Cloud source</h3>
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
            <div className="row">{props.controls}</div>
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
          <div
            id="graphPane"
            style={{
              height: folded
                ? "calc(100% - 40px)"
                : (walk ? Math.max(height, 70) : height) + "%",
            }}
          >
            <SyncBar
              live={props.live}
              snap={snap}
              hold={!!(walk || choice || resource || job || exporting)}
            />
            {walk ? (
              walk.toolbar
            ) : (
              <div id="gbar">
                <Finder
                  liveButton={props.liveButton}
                  key={snap.id}
                  snap={snap}
                  browse={browse}
                  start={startWalk}
                />
                <button className="ct-side-open" onClick={() => sidebar(!side)}>
                  Scope
                </button>
                <button
                  onClick={() => {
                    // Same guard as netmap: very large expansions freeze the page.
                    const n = scoped.list.length;
                    if (
                      n > 600 &&
                      !confirm(
                        `Show all ${n} ${names.leaves.toLowerCase()} individually? The diagram becomes very tall. You can narrow the scope first.`,
                      )
                    )
                      return;
                    update({ ...reset, all: true });
                  }}
                >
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
                    clear();
                    changes(false);
                  }}
                >
                  Reset
                </button>
                {base && (
                  <>
                    <button
                      aria-pressed={changesOnly}
                      onClick={() => changes(!changesOnly)}
                    >
                      Changes only
                    </button>
                    <button
                      onClick={() => {
                        const changed = new Set(data?.changed);
                        changes(true);
                        update({
                          ...reset,
                          all: false,
                          expand: [
                            ...new Set(
                              scoped.list
                                .filter((s) => changed.has(s.sub))
                                .flatMap((s) => path(s, group).filter(Boolean)),
                            ),
                          ],
                        });
                      }}
                    >
                      Open changes
                    </button>
                  </>
                )}
                <ResourcesMenu
                  counts={new Map(Object.entries(data?.types ?? {}))}
                  hidden={hide}
                  change={filter}
                />
                {tree.focus && (
                  <>
                    <button onClick={() => update(reset)}>Exit focus</button>
                    <select
                      aria-label="Focus depth"
                      value={tree.hops}
                      onChange={(e) =>
                        update({ ...tree, hops: +e.target.value })
                      }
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
            )}
            {job && (
              <div role="status" className="ct-map-note">
                {job}{" "}
                <button onClick={() => stop.current?.abort()}>Cancel</button>
              </div>
            )}
            {directory.error && (
              <div role="alert">
                Could not load the directory.{" "}
                <button onClick={directory.retry}>Retry</button>
              </div>
            )}
            {dir && !!dir.unresolved && (
              <div className="ct-map-note">
                {format(dir.unresolved)} spoke networks have no saved hub
                reference. A new network snapshot can refresh these links.
              </div>
            )}
            {priorGraph.error && (
              <div role="alert">
                Earlier map unavailable.{" "}
                <button onClick={priorGraph.retry}>Retry</button>
              </div>
            )}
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
            {props.replay.active && !drawing && (
              <div className="ct-time-loading" role="status">
                {frameError ? "Map unavailable" : "Loading capture…"}
              </div>
            )}
            <div
              id="cy"
              className={legend && !walk ? "ct-with-legend" : undefined}
            >
              <Diagram
                onReady={ready}
                opts={{
                  networkMap: true,
                  walk,
                  onDrill: enter,
                  boundary: snap.account,
                  units: {
                    networkName: net.singular,
                    networkPlural: net.plural,
                    ownerUnit:
                      provider === "azure"
                        ? "subs"
                        : names.leaves.toLowerCase(),
                  },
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
                  onNodeClick: selectCard,
                  onEdgeClick: selectCard,
                  onDeselect: clear,
                  onToggle: flip,
                  onExpand: flip,
                  onNodeDoubleClick: (d: Card) =>
                    d.kind === "sub" || d.kind === "vnet" ? enter(d) : flip(d),
                  onNodeContext: (d: Card) =>
                    ["cluster", "envg", "app", "hub", "sub", "vnet"].includes(
                      d.kind,
                    )
                      ? focus(d)
                      : selectCard(d),
                }}
              />
              {data && !walk && (
                <Legend
                  data={data}
                  group={groups[group]}
                  open={legend}
                  change={toggleLegend}
                  provider={provider}
                />
              )}
            </div>
            {!walk && (
              <Timeline
                replay={props.replay}
                labels={library.labels}
                loadMore={props.loadMore}
                ready={drawing && !!api}
                error={frameError}
                preview={
                  data?.nodes.find((n) => n.data.kind === "sub" && n.data.delta)
                    ?.data.label ??
                  data?.nodes.find((n) => n.data.delta)?.data.label
                }
                summary={
                  (totals.Drift ?? 0).toLocaleString() +
                  (totals.Drift === 1 ? " drift record" : " drift records")
                }
                inspect={() => table("Drift")}
              />
            )}
            <div className="ct-hint">
              {walk
                ? "Select a card to continue · Zoom out to go back · Recorded relationships only"
                : "Zoom into a group to open it · Double-click a " +
                  names.leaf.toLowerCase() +
                  " to explore its resources"}
            </div>
          </div>
          <div
            id="splitter"
            role="separator"
            onDoubleClick={() => fold(!folded)}
            title="Drag to resize or double-click to toggle tables"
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
          <div id="tablePane" ref={pane}>
            <div className="ct-tabrow">
              <div id="tabs">
                {tabs.map((k) => (
                  <button
                    key={k}
                    className={
                      (tab === k ? "on" : "") +
                      (filtered && !["Snapshots", "Selection"].includes(k)
                        ? " filtered"
                        : "")
                    }
                    title={
                      filtered && !["Snapshots", "Selection"].includes(k)
                        ? "Filtered to " + nameOf(selected)
                        : undefined
                    }
                    onClick={() => {
                      if (folded) fold(false);
                      table(k);
                    }}
                  >
                    {titleOf(k)}
                    {!["Snapshots", "Selection"].includes(k) && (
                      <span className="n">
                        {(!released && picked && !scopedCounts.data) || !data
                          ? "…"
                          : format(counts[k] ?? 0)}
                      </span>
                    )}
                  </button>
                ))}
              </div>
              {filtered && (
                <button
                  className="chip ct-filter-chip"
                  title="Clear table selection"
                  onClick={() => {
                    release(true);
                    filterBy({});
                    page(0);
                  }}
                >
                  Tabs filtered to: {nameOf(selected)}{" "}
                  {picked
                    ? "(" +
                      picked.length +
                      " " +
                      (picked.length === 1
                        ? names.leaf
                        : names.leaves
                      ).toLowerCase() +
                      ")"
                    : ""}{" "}
                  <b>✕</b>
                </button>
              )}
              <button
                className="ct-fold"
                aria-expanded={!folded}
                title={
                  folded
                    ? "Show the table / details panel"
                    : "Hide the table / details panel to give the diagram the full height"
                }
                onClick={() => fold(!folded)}
              >
                {folded ? "▴ Show panel" : "▾ Hide panel"}
              </button>
            </div>
            {!folded && (
              <>
                {tab === "Snapshots" ? (
                  props.historyPanel
                ) : (
                  <>
                    <div id="tbar">
                      {tab !== "Selection" && (
                        <>
                          {query === "table" ? (
                            <input
                              type="search"
                              placeholder={
                                "Filter " + titleOf(tab).toLowerCase()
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
                          ) : !pageData ? (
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
                              {(Object.keys(where).length > 0 || search) && (
                                <button
                                  onClick={() => {
                                    filterBy({});
                                    find("");
                                    page(0);
                                  }}
                                >
                                  Clear filters
                                </button>
                              )}
                            </>
                          )}
                          <span className="spacer" />
                          <ToolbarMenu
                            label="Columns"
                            title="Show and reorder columns"
                          >
                            <div className="ct-pop-head">
                              <b>{titleOf(tab)}</b>
                              <button
                                onClick={() => {
                                  conceal({ ...blind, [tab]: [] });
                                  reorder({ ...moved, [tab]: [] });
                                }}
                              >
                                Restore
                              </button>
                            </div>
                            <div className="ct-pop-list">
                              {arranged.map((k, i) => (
                                <div className="ct-move" key={k}>
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={keys.includes(k)}
                                      disabled={
                                        keys.length === 1 && keys[0] === k
                                      }
                                      onChange={() =>
                                        conceal({
                                          ...blind,
                                          [tab]: toggle(blind[tab] ?? [], k),
                                        })
                                      }
                                    />
                                    <span>{cols[k]}</span>
                                  </label>
                                  {[-1, 1].map((by) => (
                                    <button
                                      key={by}
                                      title={
                                        "Move " +
                                        cols[k] +
                                        (by < 0 ? " left" : " right")
                                      }
                                      disabled={!arranged[i + by]}
                                      onClick={() => {
                                        const a = arranged.slice();
                                        [a[i], a[i + by]] = [a[i + by], a[i]];
                                        reorder({ ...moved, [tab]: a });
                                      }}
                                    >
                                      {by < 0 ? "↑" : "↓"}
                                    </button>
                                  ))}
                                </div>
                              ))}
                            </div>
                          </ToolbarMenu>
                          {(["csv", "json"] as const).map((fmt) => (
                            <button
                              key={fmt}
                              disabled={!rows.length || !canExport}
                              onClick={() =>
                                run((c) =>
                                  activeFile(
                                    c,
                                    tableBody,
                                    tab === "Risk"
                                      ? risk
                                      : query === "table"
                                        ? undefined
                                        : rows,
                                    Object.fromEntries(
                                      keys.map((k) => [k, cols[k]]),
                                    ),
                                    owners,
                                    fmt,
                                  ),
                                )
                              }
                            >
                              {fmt.toUpperCase()}
                            </button>
                          ))}
                        </>
                      )}
                    </div>
                    {tab === "Selection" ? (
                      <div id="selPane" key={selected?.id}>
                        {!selected ? (
                          <div className="muted">
                            Click a box or line in the diagram, or a{" "}
                            {names.leaf.toLowerCase()} in the left panel, to see
                            its details here.
                          </div>
                        ) : (
                          <>
                            <div className="row ct-actions">
                              <h3>{nameOf(selected)}</h3>
                              {["cluster", "envg", "app"].includes(
                                selected.kind,
                              ) && (
                                <button
                                  className="primary"
                                  onClick={() => flip(selected)}
                                >
                                  {selected.is_open
                                    ? "Collapse in diagram"
                                    : selected.kind === "cluster" &&
                                        group !== "env"
                                      ? "Show its environments"
                                      : "Show its " +
                                        names.leaves.toLowerCase()}
                                </button>
                              )}
                              {selected.kind === "sub" && selected.sub && (
                                <button
                                  className="primary"
                                  onClick={() => flip(selected)}
                                >
                                  {tree.open.includes(selected.sub)
                                    ? "Hide " + net.plural
                                    : "Show " +
                                      net.plural +
                                      " & exposed services"}
                                </button>
                              )}
                              {selected.kind === "hub" && (
                                <button
                                  className="primary"
                                  onClick={() =>
                                    update({
                                      ...tree,
                                      expand: [
                                        ...new Set([
                                          ...tree.expand,
                                          ...subset.map(
                                            (s) => path(s, group)[0],
                                          ),
                                        ]),
                                      ],
                                      collapse: tree.collapse.filter(
                                        (k) =>
                                          !subset.some(
                                            (s) => path(s, group)[0] === k,
                                          ),
                                      ),
                                    })
                                  }
                                >
                                  Expand the spoke groups of this hub
                                </button>
                              )}
                              {[
                                "hub",
                                "sub",
                                "vnet",
                                "envg",
                                "cluster",
                                "app",
                              ].includes(selected.kind) && (
                                <button onClick={() => focus(selected)}>
                                  Neighbourhood
                                </button>
                              )}
                              {selected.kind === "sub" &&
                                !!selected.cluster && (
                                  <button
                                    onClick={() => {
                                      flip({
                                        id: String(selected.cluster),
                                        kind: "cluster",
                                        label: "",
                                        is_open: true,
                                      });
                                      clear();
                                    }}
                                  >
                                    Collapse its spoke group
                                  </button>
                                )}
                              {(selected.vnet || selected.kind === "sub") && (
                                <button
                                  onClick={() =>
                                    table(
                                      "Blast radius",
                                      selected.vnet || selected.sub,
                                    )
                                  }
                                >
                                  Blast radius
                                </button>
                              )}
                              {picked && !!picked.length && (
                                <button
                                  onClick={() => {
                                    release(false);
                                    table("Findings");
                                  }}
                                >
                                  Open in tables ({picked.length}{" "}
                                  {(picked.length === 1
                                    ? names.leaf
                                    : names.leaves
                                  ).toLowerCase()}
                                  )
                                </button>
                              )}
                              <button
                                onClick={() =>
                                  navigator.clipboard
                                    .writeText(
                                      pane.current?.querySelector<HTMLElement>(
                                        "#selPane",
                                      )?.innerText ?? "",
                                    )
                                    .catch(() => warn("Clipboard unavailable."))
                                }
                              >
                                Copy as text
                              </button>
                              <button onClick={clear}>Clear selection</button>
                            </div>
                            <div className="ct-props">
                              {selected.kind === "sub" &&
                              selected.sub &&
                              owners.has(selected.sub) ? (
                                <SubscriptionProps
                                  s={owners.get(selected.sub)!}
                                />
                              ) : (
                                selected.info
                              )}{" "}
                              {selected.kind !== "sub" &&
                                [
                                  "role",
                                  "env",
                                  "region",
                                  "family",
                                  "prefixes",
                                  "egress",
                                  "readable",
                                  "count",
                                  "n_findings",
                                  "n_exp",
                                  "n_apps",
                                  "n_hubs",
                                  "rating",
                                  "sev",
                                ].map(
                                  (k) =>
                                    !(
                                      k === "env" && selected.kind === "cluster"
                                    ) &&
                                    selected[k] !== undefined &&
                                    selected[k] !== "" && (
                                      <span key={k}>
                                        <b>
                                          {(
                                            {
                                              n_findings: "Findings",
                                              n_exp: "Exposed",
                                              n_apps: "Apps",
                                              n_hubs: "Hubs",
                                              sev: "Severity",
                                              env: "Environment",
                                            } as Record<string, string>
                                          )[k] ?? k}
                                        </b>{" "}
                                        {String(selected[k])}
                                      </span>
                                    ),
                                )}
                            </div>
                            <div className="ct-actions row">
                              <span>Show</span>
                              {sections.map((k) => (
                                <label key={k}>
                                  <input
                                    type="checkbox"
                                    checked={!hiddenSections.includes(k)}
                                    onChange={() =>
                                      sectionsOff(toggle(hiddenSections, k))
                                    }
                                  />
                                  {titleOf(k)}
                                </label>
                              ))}
                              <span className="spacer" />
                              <button onClick={() => setSections(true)}>
                                Expand all
                              </button>
                              <button onClick={() => setSections(false)}>
                                Collapse all
                              </button>
                            </div>
                            {["cluster", "envg", "hub"].includes(
                              selected.kind,
                            ) && (
                              <ApplicationGroups
                                subs={subset}
                                select={(s) => {
                                  setScope({ ...emptyView, branches: s });
                                }}
                              />
                            )}
                            {sections
                              .filter((k) => !hiddenSections.includes(k))
                              .map((t, i) => (
                                <DetailSection
                                  important={
                                    t === "Findings" &&
                                    ["cluster", "app", "envg"].includes(
                                      selected.kind,
                                    )
                                  }
                                  configured={
                                    t === "Public exposure" &&
                                    ["public", "internet"].includes(
                                      selected.kind,
                                    )
                                  }
                                  key={t}
                                  initial={i === 0}
                                  t={t}
                                  provider={provider}
                                  owners={owners}
                                  browse={browse}
                                  subset={subset}
                                  body={{
                                    ...common,
                                    branches: activeIds,
                                    selection,
                                  }}
                                  open={() => table(t)}
                                  walk={startWalk}
                                  reveal={reveal}
                                />
                              ))}
                          </>
                        )}
                      </div>
                    ) : (
                      <div
                        className={
                          presetNames.length
                            ? "ct-investigation"
                            : "ct-flat-table"
                        }
                      >
                        {presetNames.length > 0 && (
                          <>
                            {query !== "table" && (
                              <div className="row ct-actions">
                                <button onClick={focusInvestigation}>
                                  Show linked subscriptions on map
                                </button>
                              </div>
                            )}
                            {presetNames.map((kind) => (
                              <PresetSection
                                key={JSON.stringify([
                                  id,
                                  kind,
                                  resource,
                                  activeIds,
                                ])}
                                kind={kind}
                                browse={browse}
                                id={id}
                                resource={resource}
                                branches={activeIds}
                                owners={owners}
                                detailed={detailed}
                              />
                            ))}
                            <h4>
                              {query === "table"
                                ? "Diagnostic records"
                                : "Recorded links"}
                            </h4>
                          </>
                        )}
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
                              : "Hop 0 is the application. Later hops are upstream references. Verify additional proxies with logs."}{" "}
                            {result.data?.limited &&
                              "First 300 related resources shown."}
                          </div>
                        )}
                        <div className="ct-table" key={tab}>
                          <table>
                            <thead>
                              <tr>
                                {keys.map((k) => (
                                  <th
                                    key={k}
                                    aria-sort={
                                      order.sort === k
                                        ? order.desc
                                          ? "descending"
                                          : "ascending"
                                        : "none"
                                    }
                                  >
                                    <button
                                      className="ct-sort"
                                      disabled={
                                        query !== "table" ||
                                        [
                                          "fields",
                                          "before",
                                          "meaning",
                                          "after",
                                        ].includes(k)
                                      }
                                      onClick={() => {
                                        page(0);
                                        sort({
                                          sort: k,
                                          desc:
                                            order.sort === k
                                              ? !order.desc
                                              : false,
                                        });
                                      }}
                                    >
                                      {cols[k]}
                                      {order.sort === k
                                        ? order.desc
                                          ? " ↓"
                                          : " ↑"
                                        : ""}
                                    </button>
                                    {query === "table" &&
                                      ![
                                        "fields",
                                        "before",
                                        "meaning",
                                        "after",
                                      ].includes(k) && (
                                        <ColumnFilter
                                          k={k}
                                          title={cols[k]}
                                          value={where[k] ?? ""}
                                          change={(q) => {
                                            const w = { ...where };
                                            if (q) w[k] = q;
                                            else delete w[k];
                                            page(0);
                                            filterBy(w);
                                          }}
                                        />
                                      )}
                                  </th>
                                ))}
                                <th>Explore</th>
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map((r, i) => {
                                const target = walkTarget(tab, r);
                                const rid = String(
                                  tab === "Findings"
                                    ? r.resourceId || ""
                                    : r.id || r.resourceId || r.sub || "",
                                );
                                const owner = owners.get(
                                  String(r.owner || r.sub || r.id),
                                );
                                return (
                                  <tr
                                    key={i}
                                    className={
                                      target || (owner && tab !== "Findings")
                                        ? "ct-reveal"
                                        : ""
                                    }
                                    onClick={() => {
                                      if (target) return startWalk(target);
                                      if (tab === "Findings") return;
                                      if (owner) reveal(owner);
                                      else if (r.hubId) {
                                        const d = endpoint("hub:" + r.hubId);
                                        if (d) {
                                          selectCard(d);
                                          api?.focus(d.id);
                                        }
                                      }
                                    }}
                                  >
                                    {keys.map((k) => (
                                      <Cell
                                        key={k}
                                        v={r[k]}
                                        action={
                                          k === "name" && target
                                            ? () => startWalk(target)
                                            : undefined
                                        }
                                      />
                                    ))}
                                    <td onClick={(e) => e.stopPropagation()}>
                                      {target && (
                                        <button
                                          onClick={() => startWalk(target)}
                                        >
                                          Walk connections
                                        </button>
                                      )}
                                      {tab === "Findings" &&
                                        !target &&
                                        "No resource ID"}
                                      {rid && (
                                        <button
                                          onClick={() =>
                                            table("Blast radius", rid)
                                          }
                                        >
                                          Blast radius
                                        </button>
                                      )}{" "}
                                      {rid && tab !== "Risk" && (
                                        <button
                                          onClick={() =>
                                            table("Front chain", rid)
                                          }
                                        >
                                          Front chain
                                        </button>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                          {pageData && !total && (
                            <p>
                              {tab === "Log coverage" && detailed !== true
                                ? "Diagnostic settings were not recorded. Choose New snapshot and include diagnostic settings."
                                : "No matching records in this scope."}
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
function ColumnFilter({
  k,
  title,
  value,
  change,
}: {
  k: string;
  title: string;
  value: string;
  change: (q: string) => void;
}) {
  const props = {
    "aria-label": "Filter column " + title,
    value,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      change(e.target.value),
  };
  return ["rating", "severity", "max_sev", "exposure_rating"].includes(k) ? (
    <select {...props}>
      <option value="">All</option>
      {["Critical", "High", "Medium", "Low", "Info"].map((v) => (
        <option key={v}>{v}</option>
      ))}
    </select>
  ) : (
    <input {...props} type="search" placeholder="Filter…" maxLength={512} />
  );
}
function Cell({ v, action }: { v: Row[string]; action?: () => void }) {
  const text = Array.isArray(v) ? v.join(", ") : String(v ?? "").trim();
  if (action)
    return (
      <td>
        <button
          className="ct-walk-open"
          onClick={(e) => {
            e.stopPropagation();
            action();
          }}
        >
          {text}
        </button>
      </td>
    );
  return (
    <td title={text || "Not recorded or not applicable"}>
      {["Critical", "High", "Medium", "Low"].includes(text) ? (
        <span className={"pill " + text}>{text}</span>
      ) : (
        text || "—"
      )}
    </td>
  );
}
function detailSections(d: Card, base: boolean) {
  const byKind: Record<string, string[]> = {
    sub: [
      "Findings",
      "Public exposure",
      "Networks",
      "Peerings",
      "Endpoints",
      "Managed services",
    ],
    vnet: ["Subnets", "Peerings", "Endpoints", "Findings"],
    hub: ["Risk", "Hubs", "Next hops", "Peerings"],
    internet: ["Public exposure", "Public IPs"],
    entry: ["Public exposure", "Findings"],
    public: ["Public exposure"],
    onprem: ["Gateways", "Hubs"],
    nva: ["Next hops", "Subnets", "Egress"],
    nvalink: ["Next hops"],
    direct: ["Subnets", "Egress"],
    egress: ["Subnets", "Egress", "Next hops"],
    pe: ["Endpoints"],
    peering: ["Peerings", "Risk"],
    bypass: ["Peerings", "Risk"],
    added: ["Peerings"],
    removed: ["Peerings"],
    external: ["Peerings", "Endpoints"],
  };
  return [
    ...(base ? ["Drift"] : []),
    ...(byKind[d.kind] ?? ["Risk", "Findings", "Public exposure", "Networks"]),
  ];
}
function SubscriptionProps({ s }: { s: Subscription }) {
  return (
    <>
      {[
        "sub",
        "mg_path",
        "env",
        "env_src",
        "role",
        "hubs",
        "egress",
        "region",
        "prefixes",
        "n_resources",
        "score",
        "exposure_rating",
        "n_findings",
        "max_sev",
      ].map((k) => (
        <span key={k}>
          <b>{catalog.Risk.cols[k]}</b> {String(s[k] ?? "") || "—"}
        </span>
      ))}
    </>
  );
}
function ApplicationGroups({
  subs,
  select,
}: {
  subs: Subscription[];
  select: (ids: string[]) => void;
}) {
  const [showAll, expand] = useState(false);
  const apps = React.useMemo(() => {
    const groups = new Map<string, Subscription[]>();
    for (const s of subs) {
      if (!groups.has(s.app)) groups.set(s.app, []);
      groups.get(s.app)!.push(s);
    }
    return Array.from(groups, ([key, items]) => {
      const names = items.map((s) => s.name).sort();
      const worst = items.reduce(
        (a, s) => (severity(a) > severity(s.max_sev) ? a : s.max_sev),
        "",
      );
      return {
        app: items.length === 1 ? names[0] : key,
        items,
        worst,
        names: names.join(", "),
        envs: [...new Set(items.map((s) => s.env))].join(", "),
        findings: items.reduce((n, s) => n + Number(s.n_findings), 0),
        exposure: items.reduce((n, s) => n + Number(s.n_exp), 0),
      };
    }).sort(
      (a, b) =>
        severity(b.worst) - severity(a.worst) ||
        b.items.length - a.items.length ||
        a.app.localeCompare(b.app),
    );
  }, [subs]);
  return (
    <details className="ct-section">
      <summary>Application groups ({apps.length})</summary>
      <div className="ct-preview-grid">
        <table>
          <thead>
            <tr>
              {[
                "Application group",
                "#Subs",
                "Environments",
                "Worst finding",
                "#Findings",
                "#Exposed items",
                "Subscriptions",
              ].map((x) => (
                <th key={x}>{x}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {apps.slice(0, showAll ? undefined : 12).map((a) => (
              <tr key={a.items[0].sub}>
                <td>
                  <button onClick={() => select(a.items.map((s) => s.sub))}>
                    {a.app}
                  </button>
                </td>
                <td>{a.items.length}</td>
                <td>{a.envs}</td>
                <Cell v={a.worst} />
                <td>{a.findings}</td>
                <td>{a.exposure}</td>
                <td>{a.names}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {apps.length > 12 && (
        <button onClick={() => expand(!showAll)}>
          {showAll ? "Show first 12" : "Show all groups"}
        </button>
      )}
    </details>
  );
}
function DetailSection({
  initial,
  important,
  configured,
  t,
  provider,
  owners,
  browse,
  subset,
  body,
  open,
  walk,
  reveal,
}: {
  initial: boolean;
  important: boolean;
  configured: boolean;
  t: string;
  provider: Snapshot["provider"];
  owners: Map<string, Subscription>;
  browse: Browse;
  subset: Subscription[];
  body: Record<string, unknown>;
  open: () => void;
  walk: (start: WalkStart) => void;
  reveal: (s: Subscription) => void;
}) {
  const [expanded, show] = useState(initial);
  const result = useView<Result>(
    browse,
    // Collapsed sections still fetch one row so their heading shows the count (as in netmap).
    t !== "Risk"
      ? {
          ...body,
          op: "table",
          table: t,
          take: expanded ? 12 : 1,
          important,
          configured,
          sort:
            t === "Findings"
              ? "rating"
              : t === "Public exposure"
                ? "score"
                : "",
          desc: true,
        }
      : null,
  );
  const data =
    t === "Risk"
      ? { rows: subset.slice(0, 12), total: subset.length }
      : result.data;
  const rows = (data?.rows ?? []).map((r) => rowValues(r, owners));
  const cols = columnsFor(t, rows, provider),
    keys = Object.keys(cols).filter((k) =>
      rows.some((r) => String(r[k] ?? "").trim()),
    );
  return (
    <details
      className="ct-section"
      open={expanded}
      onToggle={(e) => show(e.currentTarget.open)}
    >
      <summary>
        {t === "Drift"
          ? "What changed since the comparison snapshot"
          : title(t, provider)}{" "}
        {important && "· Critical / High "}
        {data && "(" + format(data.total) + ")"}
      </summary>
      {expanded && (
        <>
          {result.error ? (
            <button onClick={result.retry}>Retry</button>
          ) : !data ? (
            "Loading…"
          ) : (
            <>
              <button onClick={open}>Open {title(t, provider)} table</button>{" "}
              {data.total > 12 && "Showing the first 12 records"}
              {rows.length > 0 && (
                <div className="ct-preview-grid">
                  <table>
                    <thead>
                      <tr>
                        {keys.map((k) => (
                          <th key={k}>{cols[k]}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => {
                        const target = walkTarget(t, r);
                        const owner = owners.get(String(r.owner || r.sub));
                        return (
                          <tr
                            key={i}
                            onClick={() =>
                              target
                                ? walk(target)
                                : t !== "Findings" && owner && reveal(owner)
                            }
                            className={
                              target || (owner && t !== "Findings")
                                ? "ct-reveal"
                                : ""
                            }
                          >
                            {keys.map((k) => (
                              <Cell
                                key={k}
                                v={
                                  t === "Findings" && !target && k === "name"
                                    ? r[k] + " · No resource ID"
                                    : r[k]
                                }
                                action={
                                  k === "name" && target
                                    ? () => walk(target)
                                    : undefined
                                }
                              />
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </>
      )}
    </details>
  );
}

const presetLabels = {
  resource: "Resource and network access",
  paths: "Private paths into the resource",
  integration: "Outbound VNet integration",
  exposure: "Configured internet exposure",
  networks: "Networks directly linked",
  bypass: "Direct peerings outside the hub",
  hubs: "Reach through hubs",
  chain: "Front chain and client IP",
  checked: "Diagnostic coverage",
  workspaces: "Workspace destinations",
  missing: "Resources without diagnostic settings",
};
type PresetName = keyof typeof presetLabels;
function PresetSection({
  kind,
  browse,
  id,
  resource,
  branches,
  owners,
  detailed,
}: {
  kind: PresetName;
  browse: Browse;
  id: string;
  resource: string;
  branches: string[];
  owners: Map<string, Subscription>;
  detailed?: boolean;
}) {
  const [offset, page] = useState(0);
  const [show, expand] = useState(true);
  const size = 25;
  const { data, error, retry } = useView<Result>(
    browse,
    show
      ? {
          op: "preset",
          table: kind,
          id,
          resource,
          branches,
          offset,
          take: size,
        }
      : null,
  );
  const rows = (data?.rows ?? []).map((row) => {
    const values: Row = {};
    for (const [key, value] of Object.entries(row)) {
      if (key === "id") continue;
      if (key === "owner")
        values.Subscription =
          owners.get(String(value))?.name ?? String(value ?? "");
      else if (key === "Remote sub" || key === "Workspace subscription")
        values[key] = owners.get(String(value))?.name ?? value;
      else values[key] = value;
    }
    if (kind === "chain") {
      const tag = String(row.Hop);
      const type =
        tag === "API Management"
          ? "apimanagement"
          : tag === "Application Gateway"
            ? "applicationgateway"
            : tag === "App Service"
              ? "web/sites"
              : "frontdoor";
      values["Client IP"] = guidance({ type });
      if (!row.Diagnostics)
        values.Diagnostics = detailed
          ? "Not checked"
          : "Additional settings not recorded";
      else if (row.Diagnostics === "ok" && String(row.Settings) === "0")
        values.Diagnostics = "No diagnostic settings";
    }
    return values;
  });
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) =>
    rows.some((r) => r[k] != null && r[k] !== ""),
  );
  return (
    <details
      className="ct-section"
      open={show}
      onToggle={(e) => expand(e.currentTarget.open)}
    >
      <summary>
        {presetLabels[kind]} {data && "(" + format(data.total) + ")"}
      </summary>
      {show &&
        (error ? (
          <button onClick={retry}>Retry</button>
        ) : !data ? (
          <p>Loading…</p>
        ) : (
          <>
            {kind === "chain" && (
              <div className="ct-map-note">
                External proxies such as Akamai are outside this inventory.
                Check edge logs and trusted forwarded headers to verify the
                original client.
                {offset === 0 &&
                  !rows.some((r) => r.Hop === "Application Gateway") &&
                  " No matching application gateway is recorded on this page."}
                {rows.some(
                  (r) =>
                    r.Hop === "App Service" &&
                    r["Public access"] === "public-all",
                ) &&
                  " This app allows public access. Check app logs for direct requests."}
              </div>
            )}
            {kind === "hubs" && (
              <p>
                Low confidence. Routing and firewall rules determine whether
                other spokes are reachable.
              </p>
            )}
            {kind === "networks" && (
              <p>
                Networks in the resource and private endpoint subscriptions.
                Membership alone does not establish access.
              </p>
            )}
            {!data.total ? (
              <p>No matching records in this snapshot.</p>
            ) : (
              <div className="ct-preview-grid">
                <table>
                  <thead>
                    <tr>
                      {keys.map((k) => (
                        <th key={k}>{k}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, i) => (
                      <tr key={i}>
                        {keys.map((k) => (
                          <td key={k}>
                            <Cell v={row[k]} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data.total > size && (
              <div className="row">
                <button disabled={!offset} onClick={() => page(offset - size)}>
                  Previous
                </button>
                {offset + 1}–{offset + rows.length} of {format(data.total)}
                <button
                  disabled={offset + size >= data.total}
                  onClick={() => page(offset + size)}
                >
                  Next
                </button>
              </div>
            )}
          </>
        ))}
    </details>
  );
}
