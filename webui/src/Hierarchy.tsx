import React, { useMemo, useState, useEffect, useRef } from "react";
import Diagram, {
  type CanvasAPI,
  EC,
  DASH,
  ENV,
  SEVC,
  ARROW,
} from "./diagram/Diagram";
import "@xyflow/react/dist/style.css";
import "./diagram/diagram.css";
import { topology, type Overlay, type Item } from "./topology";
import {
  hierarchyLabels,
  type Snapshot,
  type Resource,
  type View,
} from "./model";

export function Hierarchy({
  provider,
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
  provider: Snapshot["provider"];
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
    [legend, toggle] = useState(initialLegend),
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
        provider,
      ),
    [rows, group, connections, changed, levels, large, overlay, provider],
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
            provider,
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
  const priorLegend = useRef(legend);
  useEffect(() => {
    if (priorLegend.current !== legend) api?.fit();
    priorLegend.current = legend;
  }, [legend, api]);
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
      <div id="cy" className={legend ? "ct-with-legend" : undefined}>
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
      <Legend provider={provider} open={legend} change={toggle} />
      {error && <span role="alert">{error}</span>}
    </>
  );
}

const legendPreference = "orbiq-cloudtwin-legend-hidden";
function initialLegend() {
  try {
    return localStorage.getItem(legendPreference) !== "1";
  } catch {
    return true;
  }
}

function Legend({
  provider,
  open,
  change,
}: {
  provider: Snapshot["provider"];
  open: boolean;
  change: (value: boolean) => void;
}) {
  function swatch(text: string, style: React.CSSProperties) {
    return (
      <div className="li">
        <i className="sw" style={style} aria-hidden />
        {text}
      </div>
    );
  }
  function line(
    kind: string,
    text: string,
    dash = DASH[kind],
    arrow = ARROW.has(kind),
  ) {
    const color = EC[kind];
    return (
      <div className="li">
        <svg aria-hidden width="30" height="10" viewBox="0 0 30 10">
          <line
            x1="1"
            y1="5"
            x2={arrow ? 22 : 29}
            y2="5"
            stroke={color}
            strokeWidth={3}
            strokeDasharray={dash}
          />
          {arrow && <polygon points="21,0 29,5 21,10" fill={color} />}
        </svg>
        {text}
      </div>
    );
  }
  return (
    <section
      id="legend"
      className={open ? "" : "folded"}
      aria-label="Diagram legend"
    >
      <div className="lhead">
        <b>Legend</b>
        <button
          id="legendBtn"
          type="button"
          aria-controls="legendBody"
          aria-expanded={open}
          onClick={() => {
            change(!open);
            try {
              localStorage.setItem(legendPreference, open ? "1" : "");
            } catch {
              /* Storage may be disabled. */
            }
          }}
        >
          {open ? "Hide" : "Show"}
        </button>
      </div>
      <div id="legendBody" hidden={!open} tabIndex={open ? 0 : -1}>
        <div className="lsec">Boxes</div>
        {swatch("Internet", { background: "#b91c1c", borderRadius: 8 })}
        {swatch("On-prem / gateways", { background: "#334155" })}
        {swatch("Hub / connection source", { background: "#4338aa" })}
        {swatch("Hub, referenced only", {
          background:
            "repeating-linear-gradient(135deg,#2b4a80,#2b4a80 4px,#335590 4px,#335590 8px)",
          border: "1.5px dashed #a5b4fc",
        })}
        {swatch("NVA / firewall", {
          background: "#ecfdf5",
          borderColor: EC.egress,
        })}
        {swatch(hierarchyLabels[provider].group, {
          borderLeft: "7px solid #4338aa",
        })}
        {swatch("Environment", { borderLeft: "7px solid " + ENV.pprd })}
        {swatch("Application group", {
          borderLeft: "7px solid #5946df",
          background: "#f8fafc",
        })}
        {swatch(hierarchyLabels[provider].leaf, {})}
        {swatch("VNet / resource", { background: "#f1f5f9" })}
        {swatch("Exposed service type", {
          background: "#fff7f7",
          borderLeft: "5px solid " + EC.public,
        })}
        {swatch("Outside scope / unreadable", {
          borderStyle: "dashed",
          background: "#fafafa",
        })}
        <div className="lsec">Environment</div>
        <div className="envgrid">
          {Object.entries(ENV).map(([name, color]) => (
            <span key={name}>
              <i style={{ background: color }} />
              {name}
            </span>
          ))}
        </div>
        <div className="lsec">Worst finding (border / badge)</div>
        <div className="sevs">
          {Object.entries(SEVC).map(([name, color]) => (
            <span
              key={name}
              style={{
                background: color,
                color: name === "Medium" ? "#312103" : "white",
              }}
            >
              {name}
            </span>
          ))}
        </div>
        <div className="lsec">Badges</div>
        <div className="li">
          <span className="nm-flag">⚠ n exposed</span>Internet-facing items
        </div>
        <div className="li">
          <span className="nm-flag bypass">⇄ n bypass</span>Spoke peerings
        </div>
        <div className="li">
          <span className="nm-flag pe">⋯ n PE</span>Cross-subscription endpoints
        </div>
        <div className="li">
          <span className="nm-flag gateway">n GW</span>Gateway records
        </div>
        <div className="li">
          <span className="nm-flag egress">Egress</span>Hover for
          classifications
        </div>
        <div className="li">
          <span className="nm-flag delta">Δ n</span>Changed since comparison
        </div>
        <div className="lsec">Lines</div>
        {line("peering", "Peering / declared link")}
        {line("contains", "Group membership")}
        {line("added", "Added since comparison")}
        {line("removed", "Removed since comparison")}
        {line("public", "Internet exposure")}
        {line("bypass", "Hub bypass peering")}
        {line("bypass", "Broken peering", "8 5")}
        {line("crossTenant", "Cross-tenant", "8 5")}
        {line("pe", "Cross-subscription endpoints")}
        {line("egress", "Egress via NVA")}
        {line("direct", "Direct internet egress")}
        {line("onprem", "On-prem link")}
        <p>
          Reference symbols may be absent from this snapshot. Scope totals do
          not establish connectivity.
        </p>
      </div>
    </section>
  );
}
