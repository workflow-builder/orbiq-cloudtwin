import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, X } from "lucide-react";
import { CloudMark } from "./CloudMark";
import { hierarchyLabels, networks, type Browse, type Snapshot } from "./model";

type Node = {
  id: string;
  name: string;
  type: string;
  state?: string;
  region?: string;
  owner?: string;
  subscription?: string;
  network?: string;
  subnet?: string;
};
type Neighbor = Node & { side: string; relation: string };
type Page = { rows: Neighbor[]; total: number };
export type WalkStart = {
  resourceId: string;
  name?: string;
  code?: string;
  rating?: string;
  evidence?: string;
};
// Batch size controls reads only. Visible cards never replace an earlier batch.
const batch = 120;

// Use the same direct, declared edges in full and server-paged snapshots.
function localPage(snap: Snapshot, step: Step): Page {
  if (step.level === "walkItems") {
    const rows = snap.resources
      .filter((r) => r.owner === step.owner)
      .map((r) => ({ ...r, side: "", relation: "contains" }));
    return { rows, total: rows.length };
  }
  const id = step.id;
  const nodes = new Map(snap.resources.map((r) => [r.id, r]));
  const root = nodes.get(id);
  if (!root) return { rows: [], total: 0 };
  const rows: Neighbor[] = [{ ...root, side: "self", relation: "" }];
  for (const link of snap.connections ?? []) {
    const outgoing = link.source === id;
    if (!outgoing && link.target !== id) continue;
    const other = nodes.get(outgoing ? link.target : link.source);
    if (!other) continue;
    rows.push({
      ...other,
      side: outgoing ? "outgoing" : "incoming",
      relation: link.kind,
    });
  }
  return { rows, total: rows.length };
}

type Level = "walkNetworks" | "walkSubnets" | "walkItems" | "walk";
type Step = {
  level: Level;
  owner?: string;
  network?: string;
  networkName?: string;
  subnet?: string;
  id: string;
  name: string;
};
type Session = { snapshot: string; finding?: WalkStart; steps: Step[] };
type Row = Neighbor & { amount?: number };
const resource = (id: string, name = ""): Step => ({
  id,
  name,
  level: "walk",
});

// A walk is a viewport of the current snapshot. The underlying graph remains
// mounted so leaving the branch restores its positions, pins and table state.
export function useWalk(
  snap: Snapshot,
  ownerName: (id: string) => string | undefined,
  browse?: Browse,
) {
  const [session, set] = useState<Session>();
  const [details, showIds] = useState(false);
  const trail = session?.snapshot === snap.id ? session.steps : [];
  const step = trail[trail.length - 1];
  const finding = session?.finding;
  const crumb = useRef<HTMLElement>(null);
  // The step is also the identity used to restore the camera on Back.
  const cache = useRef(new WeakMap<Step, Page>());
  const [request, requestMore] = useState<{ step: Step; offset: number }>();
  const [reply, receive] = useState<{ step: Step; failed?: boolean }>();
  const local = useMemo(
    () => (step && !browse ? localPage(snap, step) : undefined),
    [snap, step, !!browse],
  );
  const data = step ? (local ?? cache.current.get(step)) : undefined;
  const offset = request && request.step === step ? request.offset : 0;
  const pending =
    !!step &&
    !!browse &&
    (!data || (offset === data.rows.length && offset < data.total));
  useEffect(() => {
    if (!step || !browse || !pending) return;
    const ac = new AbortController();
    browse<Page>(
      {
        id: snap.id,
        op: "preset",
        table: step.level,
        resource: step.level === "walk" ? step.id : step.network || "",
        branches: step.owner ? [step.owner] : [],
        search: step.subnet || "",
        offset,
        take: batch + (step.level === "walk" && !offset ? 1 : 0),
      },
      ac.signal,
    )
      .then((page) => {
        if (ac.signal.aborted) return;
        if (!page.rows.length && offset < page.total)
          throw Error("Incomplete resource batch");
        cache.current.set(step, {
          total: page.total,
          rows: offset && data ? data.rows.concat(page.rows) : page.rows,
        });
        receive({ step });
      })
      .catch(() => {
        if (!ac.signal.aborted) receive({ step, failed: true });
      });
    return () => ac.abort();
  }, [snap.id, step, browse, request, pending, offset]);
  function close() {
    set(undefined);
  }
  function start(f: WalkStart) {
    const label = ownerName(f.resourceId);
    if (label && !f.name) {
      if (browse) return owner(f.resourceId, label);
      set({
        snapshot: snap.id,
        steps: [
          {
            level: "walkItems",
            owner: f.resourceId,
            id: f.resourceId,
            name: label,
          },
        ],
      });
      return;
    }
    set({ snapshot: snap.id, finding: f, steps: [resource(f.resourceId)] });
  }
  function owner(
    id: string,
    label: string,
    network?: { id: string; label: string },
  ) {
    const steps: Step[] = [
      { owner: id, level: "walkNetworks", id, name: label },
    ];
    if (network)
      steps.push({
        owner: id,
        level: "walkSubnets",
        id: network.id,
        name: network.label,
        network: network.id,
        networkName: network.label,
      });
    set({ snapshot: snap.id, steps });
  }
  function go(i: number) {
    if (i < 0) close();
    else if (session) set({ ...session, steps: trail.slice(0, i + 1) });
  }
  function back() {
    go(trail.length - 2);
  }
  useEffect(() => {
    if (!step) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [step]);
  const exact = step?.level === "walk";
  const root =
    exact && data?.rows[0]?.side === "self" && data.rows[0].id === step.id
      ? data.rows[0]
      : undefined;
  const title = root?.name || step?.name || "Resource";
  useEffect(() => {
    if (crumb.current) crumb.current.scrollLeft = crumb.current.scrollWidth;
  }, [title, step]);
  if (!step || !session) return { start, owner, active: undefined };
  const total = Math.max(0, (data?.total ?? 0) - (exact ? 1 : 0));
  const extend = () => {
    receive(undefined);
    requestMore({ step, offset: data?.rows.length ?? 0 });
  };
  const names = hierarchyLabels[snap.provider];
  const net = networks[snap.provider].singular;
  const label = (r: Row) =>
    step.level === "walkNetworks"
      ? r.name || r.id || "No network recorded"
      : step.level === "walkSubnets"
        ? r.id || "Network level"
        : r.name;
  function visit(r: Row) {
    let next = resource(r.id, r.name);
    if (step.level === "walkNetworks")
      next = {
        ...step,
        network: r.id,
        networkName: label(r),
        level: r.id ? "walkSubnets" : "walkItems",
        name: label(r),
        id: r.id,
      };
    if (step.level === "walkSubnets")
      next = {
        ...step,
        subnet: r.id,
        level: "walkItems",
        name: label(r),
        id: r.id,
      };
    const prior = trail.findIndex(
      (s) => s.level === next.level && s.id === next.id,
    );
    if (prior >= 0) return go(prior);
    set({
      ...session!,
      steps: [...trail, next],
    });
  }
  const ownerLabel = (r: Node) =>
    (r.owner && ownerName(r.owner)) || r.subscription || r.owner;
  const placement = (r: Node) =>
    [ownerLabel(r), r.region, r.network, r.subnet].filter(Boolean).join(" / ");
  const bounds = [
    [names.leaf, root ? ownerLabel(root) : step.owner && ownerName(step.owner)],
    [net, root ? root.network : step.network && step.networkName],
    ["Subnet", root ? root.subnet : step.subnet],
  ].filter(([, value]) => !!value);
  const list: Row[] = data?.rows.slice(exact ? 1 : 0) ?? [];
  const failed = reply?.step === step && reply.failed;
  const status = failed
    ? "Could not read this snapshot"
    : !data
      ? "Loading…"
      : exact && !root
        ? "Resource absent from inventory"
        : !total
          ? exact
            ? "No direct connections recorded"
            : "No resources recorded here"
          : "";
  const namesSeen = new Set<string>(),
    duplicates = new Set<string>();
  for (const item of list) {
    const name = label(item);
    if (namesSeen.has(name)) duplicates.add(name);
    namesSeen.add(name);
  }
  const cards = list.map((r) => ({
    label: label(r),
    id: r.id,
    kind: r.relation || "contains",
    side: r.side,
    info: r.amount
      ? r.amount + (Number(r.amount) === 1 ? " resource" : " resources")
      : [r.type, exact ? placement(r) : r.region].filter(Boolean).join(" · "),
    showId: details || duplicates.has(label(r)),
    visit: () => visit(r),
  }));
  const unit =
    (exact
      ? "link"
      : step.level === "walkNetworks"
        ? net + " group"
        : step.level === "walkSubnets"
          ? "placement"
          : "resource") + (total === 1 ? "" : "s");
  const toolbar = (
    <div className="ct-trail">
      <button onClick={back}>
        <ArrowLeft size={14} /> Back
      </button>
      <CloudMark provider={snap.provider} />
      <nav aria-label="Resource history" ref={crumb}>
        <button onClick={close} title={snap.account}>
          {snap.account}
        </button>
        {trail.slice(0, -1).map((s, i) => (
          <React.Fragment key={i}>
            <ChevronRight size={12} />
            <button title={s.id} onClick={() => go(i)}>
              {s.name ||
                cache.current.get(s)?.rows[0]?.name ||
                snap.resources.find((r) => r.id === s.id)?.name ||
                s.id}
            </button>
          </React.Fragment>
        ))}
        <ChevronRight size={12} />
        <strong>{title}</strong>
      </nav>
      {!!cards.length && (exact || step.level === "walkItems") && (
        <button aria-pressed={details} onClick={() => showIds(!details)}>
          {details ? "Hide IDs" : "Show IDs"}
        </button>
      )}
      {failed && <button onClick={extend}>Retry</button>}
      <span role="status">
        {data && (
          <>
            {total.toLocaleString()} {unit}
          </>
        )}
        {failed
          ? " · Read failed"
          : pending
            ? " Loading…"
            : cards.length < total
              ? " · Pan down for more"
              : null}
      </span>
      <button aria-label="Return to map" onClick={close}>
        <X size={15} />
      </button>
    </div>
  );
  return {
    start,
    owner,
    active: {
      step,
      toolbar,
      close,
      back,
      root,
      title,
      exact,
      cards,
      total,
      extend: !pending && !failed && cards.length < total ? extend : undefined,
      bounds,
      status,
      finding: trail.length === 1 ? finding : undefined,
      info: root
        ? [root.type, root.region, root.state].filter(Boolean).join(" · ")
        : step.level === "walkNetworks"
          ? names.leaf
          : step.level === "walkSubnets"
            ? net
            : "Resource placement",
    },
  };
}
export type ActiveWalk = ReturnType<typeof useWalk>["active"];
