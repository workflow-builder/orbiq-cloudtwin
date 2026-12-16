import React, { useMemo, useState, useEffect, useRef } from "react";
import Diagram, { type CanvasAPI } from "./diagram/Diagram";
import "@xyflow/react/dist/style.css";
import "./diagram/diagram.css";
import { topology, type Overlay, type Item } from "./topology";
import { type Snapshot, type Resource, type View } from "./model";

export function Hierarchy({
  rows,
  group,
  connections,
  overlay,
  changed,
  compare,
  select,
  investigate,
  focus,
  file,
  levels,
  changesOnly,
  setChanges,
  reset,
}: {
  overlay: Overlay;
  rows: Resource[];
  group: View["group"];
  connections: NonNullable<Snapshot["connections"]>;
  changed: Set<string>;
  compare: boolean;
  select: (i?: Item) => void;
  investigate: (i: Item) => void;
  focus: Resource | undefined;
  file: string;
  levels: boolean;
  changesOnly: boolean;
  setChanges: (v: boolean) => void;
  reset: () => void;
}) {
  const [api, ready] = useState<CanvasAPI>(),
    [legend, toggle] = useState(false),
    [error, warn] = useState("");
  const next = useRef<{ keep?: string; fitChanges?: boolean }>({});
  const large = rows.length > 350;
  const base = useMemo(
    () =>
      topology(
        rows,
        group,
        connections,
        changed,
        new Set(),
        levels,
        false,
        large,
        overlay,
      ),
    [rows, group, connections, changed, levels, large, overlay],
  );
  const [folded, fold] = useState(
    () =>
      new Set(
        new Set(rows.map((r) => r.subscription ?? r.id)).size > 12 ||
        rows.length > 350
          ? base.branches
          : [],
      ),
  );
  const data = useMemo(
    () =>
      large || folded.size || changesOnly
        ? topology(
            rows,
            group,
            connections,
            changed,
            folded,
            levels,
            changesOnly,
            false,
            overlay,
          )
        : base,
    [base, folded, changesOnly, large],
  );
  function flip(item: Item) {
    if (!data.branches.includes(item.id)) return;
    const updated = new Set(folded);
    if (updated.has(item.id)) updated.delete(item.id);
    else {
      updated.add(item.id);
      for (const r of item.members) {
        const path = data.paths.get(r.id) ?? [];
        path.slice(path.indexOf(item.id) + 1).forEach((id) => updated.add(id));
      }
    }
    next.current = { keep: item.id };
    fold(updated);
  }
  useEffect(() => {
    if (!api) return;
    api.setData(data, { changes: changesOnly, ...next.current });
    next.current = {};
  }, [data, changesOnly, api]);
  useEffect(() => {
    if (!focus || !api) return;
    const path = base.paths.get(focus.id) ?? [];
    if (path.some((k) => folded.has(k))) {
      fold(new Set([...folded].filter((k) => !path.includes(k))));
      return;
    }
    const id = data.boxes.get(focus.id);
    if (id) {
      const timer = setTimeout(() => api.focus(id), 320);
      return () => clearTimeout(timer);
    }
  }, [focus, api, folded, base]);
  async function save(format: string) {
    if (!api) return;
    if (data.nodes.length > 350) {
      warn(
        "Narrow the scope to 350 visible boxes before exporting the diagram.",
      );
      return;
    }
    warn("");
    try {
      const { data } = await api.exportImage(format);
      const a = document.createElement("a");
      a.download = file + "." + format;
      a.href = data;
      a.click();
    } catch {
      warn("Image export failed. Try a smaller scope.");
    }
  }
  function clear() {
    api?.clear();
    select();
  }
  return (
    <>
      <div id="gbar">
        <button onClick={() => fold(new Set())}>Expand all</button>
        <button
          onClick={() => {
            clear();
            fold(new Set(base.branches));
          }}
        >
          Collapse all
        </button>
        <button onClick={() => api?.fit()}>Fit</button>
        <button
          onClick={() => {
            clear();
            fold(new Set(base.branches));
            reset();
          }}
        >
          Reset
        </button>
        {compare && (
          <>
            <button
              aria-pressed={changesOnly}
              onClick={() => {
                clear();
                setChanges(!changesOnly);
              }}
            >
              Changes only
            </button>
            <button
              onClick={() => {
                clear();
                next.current = { fitChanges: true };
                setChanges(true);
                fold(
                  new Set(
                    base.nodes
                      .filter((n) => !n.data.delta)
                      .map((n) => n.data.id),
                  ),
                );
              }}
            >
              Open changes
            </button>
          </>
        )}
        <span className="muted">
          {rows.length} resources · {connections.length} links
        </span>
        <span className="spacer" />
        {["png", "svg"].map((f) => (
          <button key={f} disabled={!rows.length} onClick={() => save(f)}>
            {f.toUpperCase()}
          </button>
        ))}
      </div>
      <div id="cy">
        {rows.length ? (
          <Diagram
            onReady={ready}
            opts={{
              headings: data.headings,
              onExpand: flip,
              onToggle: flip,
              onNodeClick: select,
              onEdgeClick: select,
              onDeselect: () => select(),
              onNodeDoubleClick: flip,
              onNodeContext: investigate,
            }}
          />
        ) : (
          <p>No matching records. Change the scope or check Coverage.</p>
        )}
      </div>
      <button className="ct-key" onClick={() => toggle(!legend)}>
        Legend {legend ? "−" : "+"}
      </button>
      {legend && (
        <div className="ct-legend">
          Scope totals summarize records. They do not establish reachability.
          <br />
          PE · cross-subscription endpoint · GW · gateway
          <br />
          Hover Egress for the recorded classifications.
          <br />
          Gray · group membership
          <br />
          Violet · recorded links
          <br />
          Green · added · dashed gray · removed
          <br />Δ · changed since comparison
        </div>
      )}
      {error && <span role="alert">{error}</span>}
    </>
  );
}
