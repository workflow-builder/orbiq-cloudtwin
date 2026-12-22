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
const size = 6;

// Use the same direct, declared edges in full and server-paged snapshots.
function localPage(snap: Snapshot, id: string, offset: number): Page {
  const nodes = new Map(snap.resources.map((r) => [r.id, r]));
  const root = nodes.get(id);
  if (!root) return { rows: [], total: 0 };
  const rows: Neighbor[] = [{ ...root, side: "self", relation: "" }];
  let total = 1;
  for (const link of snap.connections ?? []) {
    const outgoing = link.source === id;
    if (!outgoing && link.target !== id) continue;
    const other = nodes.get(outgoing ? link.target : link.source);
    if (!other) continue;
    total += 1;
    if (total - 1 <= offset || rows.length > size) continue;
    rows.push({
      ...other,
      side: outgoing ? "outgoing" : "incoming",
      relation: link.kind,
    });
  }
  return { rows, total };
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
  offset: number;
};
type Session = { snapshot: string; finding?: WalkStart; steps: Step[] };
type Row = Neighbor & { amount?: number };
const resource = (id: string, name = ""): Step => ({
  id,
  name,
  level: "walk",
  offset: 0,
});

// A walk is a viewport of the current snapshot. The underlying graph remains
// mounted so leaving the branch restores its positions, pins and table state.
export function useWalk(
  snap: Snapshot,
  ownerName: (id: string) => string | undefined,
  browse?: Browse,
) {
  const [session, set] = useState<Session>();
  const [attempt, retry] = useState(0);
  const [details, showIds] = useState(false);
  const [reply, receive] = useState<{
    step: Step;
    page?: Page;
    failed?: boolean;
  }>();
  const trail = session?.snapshot === snap.id ? session.steps : [];
  const step = trail[trail.length - 1];
  const finding = session?.finding;
  const crumb = useRef<HTMLElement>(null);
  const local = useMemo(
    () => (step && !browse ? localPage(snap, step.id, step.offset) : undefined),
    [snap, step, browse],
  );
  useEffect(() => {
    if (!step || !browse) return;
    const ac = new AbortController();
    const get = (skip: number, take: number) =>
      browse<Page>(
        {
          id: snap.id,
          op: "preset",
          table: step.level,
          resource: step.level === "walk" ? step.id : step.network || "",
          branches: step.owner ? [step.owner] : [],
          search: step.subnet || "",
          offset: skip,
          take,
        },
        ac.signal,
      );
    const request =
      step.level === "walk"
        ? step.offset
          ? Promise.all([get(0, 1), get(step.offset + 1, size)]).then(
              ([root, others]) => ({
                ...root,
                rows: root.rows.concat(others.rows),
              }),
            )
          : get(0, size + 1)
        : get(step.offset, size);
    request
      .then((page) => {
        if (!ac.signal.aborted) receive({ step, page });
      })
      .catch(() => {
        if (!ac.signal.aborted) receive({ step, failed: true });
      });
    return () => ac.abort();
  }, [step, browse, attempt, snap.id]);
  function close() {
    set(undefined);
  }
  function start(f: WalkStart) {
    set({ snapshot: snap.id, finding: f, steps: [resource(f.resourceId)] });
  }
  function owner(
    id: string,
    label: string,
    network?: { id: string; label: string },
  ) {
    const steps: Step[] = [
      { owner: id, level: "walkNetworks", id, name: label, offset: 0 },
    ];
    if (network)
      steps.push({
        owner: id,
        level: "walkSubnets",
        id: network.id,
        name: network.label,
        network: network.id,
        networkName: network.label,
        offset: 0,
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
  const data = local ?? (reply?.step === step ? reply?.page : undefined);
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
  const page = (offset: number) =>
    set({ ...session, steps: [...trail.slice(0, -1), { ...step, offset }] });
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
        offset: 0,
      };
    if (step.level === "walkSubnets")
      next = {
        ...step,
        subnet: r.id,
        level: "walkItems",
        name: label(r),
        id: r.id,
        offset: 0,
      };
    const prior = trail.findIndex(
      (s) => s.level === next.level && s.id === next.id,
    );
    if (prior >= 0) return go(prior);
    set({
      ...session!,
      steps: [...trail.slice(0, -1), { ...step, name: title }, next],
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
  const cards = list.map((r, i) => ({
    label: label(r),
    id: r.id,
    kind: r.relation || "contains",
    side: r.side,
    info: r.amount
      ? r.amount + (Number(r.amount) === 1 ? " resource" : " resources")
      : [r.type, exact ? placement(r) : r.region].filter(Boolean).join(" · "),
    showId:
      details || list.some((other, j) => j !== i && label(other) === label(r)),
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
              {s.name}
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
      {failed && (
        <button
          onClick={() => {
            receive(undefined);
            retry(attempt + 1);
          }}
        >
          Retry
        </button>
      )}
      {total > size && (
        <button
          disabled={!step.offset}
          onClick={() => page(step.offset - size)}
        >
          Previous
        </button>
      )}
      <span>
        {total > size
          ? step.offset + 1 + "–" + Math.min(step.offset + size, total) + " / "
          : ""}
        {total} {unit}
      </span>
      {total > size && (
        <button
          disabled={step.offset + size >= total}
          onClick={() => page(step.offset + size)}
        >
          Next
        </button>
      )}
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
