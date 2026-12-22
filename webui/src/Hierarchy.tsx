import type { ActiveWalk } from "./ResourceWalk";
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
import { inventoryIndex, topology, type Overlay, type Item } from "./topology";
import {
  hierarchyLabels,
  networks,
  providerColumns,
  type Snapshot,
  type Resource,
  type View,
} from "./model";

export function Hierarchy({
  replay,
  walk,
  finder,
  openResource,
  resourcesMenu,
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
  initiallyExpanded = false,
  streaming = false,
  changesOnly,
  setChanges,
  reset,
}: {
  replay?: { added: Set<string>; gone: Set<string>; partial: boolean };
  walk?: ActiveWalk;
  finder?: React.ReactNode;
  openResource?: (id: string) => void;
  resourcesMenu: React.ReactNode;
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
  initiallyExpanded?: boolean;
  streaming?: boolean;
  changesOnly: boolean;
  setChanges: (v: boolean) => void;
  reset: () => void;
}) {
  const [api, ready] = useState<CanvasAPI>(),
    [legend, toggle] = useState(initialLegend),
    [error, warn] = useState("");
  const next = useRef<{ fitChanges?: boolean; anchor?: string }>({});
  // A type filter can remove an earlier sibling. Keep pins and folds tied to the original path.
  const [identify] = useState(() => {
    const ids = new Map<string, string>();
    return (key: string) => {
      if (!ids.has(key)) ids.set(key, "n" + ids.size);
      return ids.get(key)!;
    };
  });
  const large = rows.length > 350;
  const index = useMemo(() => inventoryIndex(rows, identify), [rows, identify]);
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
        identify,
        index,
      ),
    [rows, group, connections, changed, levels, large, overlay, provider],
  );
  function initialFolds() {
    if (
      !large &&
      (initiallyExpanded ||
        new Set(rows.map((r) => r.subscription ?? r.id)).size <= 12)
    )
      return new Set<string>();
    const folded = new Set(base.branches);
    // Show the organization before opening workloads. Expand shallow directories first.
    const children = new Map<string, number>();
    const directories = new Set<string>();
    for (const { data: d } of base.nodes) {
      if (!d.up) continue;
      children.set(d.up, (children.get(d.up) ?? 0) + 1);
      if (d.kind === "cluster") directories.add(d.up);
    }
    let budget = 60;
    for (const { data: d } of base.nodes
      .filter((n) => directories.has(n.data.id))
      .sort((a, b) => Number(a.data.column) - Number(b.data.column))) {
      if (d.up && folded.has(d.up)) continue;
      const count = children.get(d.id) ?? 0;
      if (count > budget && d.up) continue;
      folded.delete(d.id);
      budget -= count;
    }
    return folded;
  }
  const [folded, fold] = useState(initialFolds);
  // Fold new, busy branches as batches arrive. Preserve the user's existing expansions.
  const known = useRef(new Set<string>());
  const liveFolds = useMemo(() => {
    if (!streaming || !large) return folded;
    const next = new Set(folded);
    for (const n of base.nodes)
      if (n.data.kind === "sub" && !known.current.has(n.data.id))
        next.add(n.data.id);
    return next;
  }, [streaming, large, base, folded]);
  useEffect(() => {
    if (!streaming) return;
    known.current = new Set(base.branches);
    if (liveFolds.size !== folded.size) fold(liveFolds);
  }, [streaming, base, liveFolds, folded]);
  const data = useMemo(
    () =>
      large || folded.size || changesOnly
        ? topology(
            rows,
            group,
            connections,
            changed,
            liveFolds,
            levels,
            changesOnly,
            false,
            overlay,
            provider,
            identify,
            index,
            base,
          )
        : base,
    [base, liveFolds, changesOnly, large],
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

    next.current = { anchor: item.id };
    fold(updated);
  }
  useEffect(() => {
    if (!api) return;
    api.setData(data, { changes: changesOnly, replay, ...next.current });
    next.current = {};
  }, [data, changesOnly, api, replay]);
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
  const owners = useMemo(
    () =>
      large
        ? base.nodes.filter((n) => n.data.kind === "sub").map((n) => n.data.id)
        : [],
    [base, large],
  );
  function clear() {
    api?.clear();
    select();
  }
  return (
    <>
      {walk ? (
        walk.toolbar
      ) : (
        <div id="gbar">
          {finder}
          <button
            title={
              owners.length
                ? "Show every " +
                  hierarchyLabels[provider].leaf.toLowerCase() +
                  ". Open individual cards to see resources."
                : "Show every resource"
            }
            onClick={() => {
              clear();
              fold(new Set(owners));
            }}
          >
            Expand all
          </button>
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
              fold(initialFolds());
              reset();
            }}
          >
            Reset
          </button>
          {resourcesMenu}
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
                        .filter((n) => !n.data.delta || n.data.range)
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
            {rows.length - (replay?.gone.size ?? 0)} resources ·{" "}
            {
              connections.filter(
                (c) => !("delta" in c) || c.delta !== "removed",
              ).length
            }{" "}
            links
            {owners.length > 0 &&
              data.nodes.some(
                (n) =>
                  n.data.kind === "sub" && !n.data.is_open && n.data.expandable,
              ) &&
              " · Open a card for resources"}
          </span>
          <span className="spacer" />
          {["png", "svg"].map((f) => (
            <button key={f} disabled={!rows.length} onClick={() => save(f)}>
              {f.toUpperCase()}
            </button>
          ))}
        </div>
      )}
      <div id="cy" className={legend && !walk ? "ct-with-legend" : undefined}>
        {rows.length || walk ? (
          <Diagram
            onReady={ready}
            opts={{
              headings: data.headings,
              boundary: openResource ? "Inventory" : undefined,
              walk,
              onDrill: (item: Item & { is_open?: boolean }) => {
                if (data.branches.includes(item.id)) {
                  if (!item.is_open) flip(item);
                } else if (item.members?.length === 1)
                  openResource?.(item.members[0].id);
              },
              onExpand: flip,
              onToggle: flip,
              onNodeClick: select,
              onEdgeClick: select,
              onDeselect: () => select(),
              onNodeDoubleClick: (item: Item) =>
                data.branches.includes(item.id)
                  ? flip(item)
                  : item.members?.length === 1 &&
                    openResource?.(item.members[0].id),
              onNodeContext: investigate,
            }}
          />
        ) : (
          <p>No matching records. Change the scope or check Coverage.</p>
        )}
      </div>
      {!walk && (
        <Legend
          data={data}
          group={group}
          provider={provider}
          open={legend}
          change={toggle}
        />
      )}
      {error && <span role="alert">{error}</span>}
    </>
  );
}

const legendPreference = "orbiq-cloudtwin-legend-hidden";
export function initialLegend() {
  try {
    return localStorage.getItem(legendPreference) !== "1";
  } catch {
    return true;
  }
}

export function Legend({
  data,
  group,
  provider,
  open,
  change,
}: {
  provider: Snapshot["provider"];
  data: {
    nodes: {
      data: {
        kind: string;
        readable?: unknown;
        envs?: object;
        env?: unknown;
        sev?: unknown;
        [key: string]: unknown;
      };
    }[];
    edges: { data: { kind: string } }[];
  };
  group: View["group"];
  open: boolean;
  change: (value: boolean) => void;
}) {
  const modeKey = "orbiq-cloudtwin-legend-visible-only";
  const [visibleOnly, setVisibleOnly] = useState(() => {
    try {
      return localStorage.getItem(modeKey) === "1";
    } catch {
      return false;
    }
  });
  const { kinds, flags, envs, severity, lines } = useMemo(() => {
    const kinds = new Set<string>(),
      flags = new Set<string>(),
      envs = new Set<string>(),
      severity = new Set<string>();
    for (const { data: d } of data.nodes) {
      kinds.add(d.kind === "hub" && !d.readable ? "referenced" : d.kind);
      if (!["cluster", "envg", "app", "sub"].includes(d.kind)) continue;
      if (d.kind === "cluster")
        Object.keys(d.envs ?? {}).forEach((v) => envs.add(v));
      else envs.add(String(d.env || "unknown"));
      if (d.sev) severity.add(String(d.sev));
      for (const f of [
        "n_exp",
        "n_pe_in",
        "gatewayCount",
        "egressTotals",
        "delta",
      ])
        if (d[f]) flags.add(f);
    }
    return {
      kinds,
      flags,
      envs,
      severity,
      lines: new Set(data.edges.map((e) => e.data.kind)),
    };
  }, [data]);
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
        {open && (
          <label className="legend-filter">
            <input
              type="checkbox"
              checked={visibleOnly}
              onChange={(event) => {
                const checked = event.target.checked;
                setVisibleOnly(checked);
                try {
                  localStorage.setItem(modeKey, checked ? "1" : "");
                } catch {}
              }}
            />
            Visible only
          </label>
        )}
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
        {!visibleOnly ? (
          <>
            <div className="lgrp">
              <div className="lsec">Boxes</div>
              {swatch("Internet", {
                background: "#b91c1c",
                borderColor: "#b91c1c",
                borderRadius: 8,
              })}
              {swatch("On-prem / WAN", {
                background: "#334155",
                borderColor: "#334155",
              })}
              {swatch("Hub", { background: "#4338aa", borderColor: "#4338aa" })}
              {swatch("Hub, inferred (not readable)", {
                background:
                  "repeating-linear-gradient(135deg,#2b4a80,#2b4a80 4px,#335590 4px,#335590 8px)",
                border: "1.5px dashed #a5b4fc",
              })}
              {swatch("NVA / firewall", {
                background: "#ecfdf5",
                borderColor: EC.egress,
              })}
              {swatch(
                "Spoke group (e.g. " +
                  hierarchyLabels[provider].group.toLowerCase() +
                  ")",
                { borderLeft: "7px solid #4338aa" },
              )}
              {swatch("Environment (prd, pprd, test, dev…)", {
                borderLeft: "7px solid " + ENV.pprd,
              })}
              {swatch("Application group (same name)", {
                borderLeft: "7px solid #5946df",
                background: "#f4f2ff",
              })}
              {swatch(hierarchyLabels[provider].leaf, {})}
              {swatch(networks[provider].singular, { background: "#f1f5f9" })}
              {swatch("Exposed service type", {
                background: "#fff7f7",
                borderLeft: "5px solid " + EC.public,
              })}
              {swatch("Outside scope / unreadable", {
                borderStyle: "dashed",
                background: "#fafafa",
              })}
            </div>
            <div className="lgrp">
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
                    style={{ background: color, color: "white" }}
                  >
                    {name}
                  </span>
                ))}
              </div>
              <div className="lsec">Badges</div>
              <div className="li">
                <span className="bdg exposed">⚠ n exposed</span>Internet-facing
                items
              </div>
              <div className="li">
                <span className="bdg bypass">⇄ n bypass</span>Spoke-to-spoke
                peerings inside
              </div>
              <div className="li">
                <span className="bdg pe">⋯ n PE</span>Private endpoints inside
              </div>
              <div className="li">
                <span className="bdg changed">changed</span>Since compared
                snapshot
              </div>
            </div>
            <div className="lgrp">
              <div className="lsec">Lines</div>
              {line(
                "peering",
                "Peering to hub (n = " +
                  hierarchyLabels[provider].leaves.toLowerCase() +
                  ")",
              )}
              {line("contains", "Belongs to (group → member)")}
              {line("public", "Internet exposure (colour = rating)")}
              {line("bypass", "Hub bypass peering")}
              {line("bypass", "Broken peering", "8 5")}
              {line("crossTenant", "Cross-tenant", "8 5")}
              {line(
                "pe",
                provider === "azure"
                  ? "Private endpoints across subs"
                  : "Private endpoints",
              )}
              {line("egress", "Egress via NVA")}
              {line("direct", "Direct internet egress")}
              {line("onprem", "On-prem link")}
              {lines.has("attachment") && line("attachment", "Attachment")}
              {lines.has("dependency") && line("dependency", "Dependency")}
            </div>
          </>
        ) : (
          <>
            {!kinds.size && <p>No visible resources.</p>}
            {!!kinds.size && <div className="lsec">Boxes</div>}
            {kinds.has("internet") &&
              swatch("Internet", { background: "#b91c1c", borderRadius: 8 })}
            {kinds.has("nva") &&
              swatch("NVA egress", {
                background: "#ecfdf5",
                borderColor: EC.egress,
              })}
            {kinds.has("onprem") &&
              swatch("On-prem / gateways", { background: "#334155" })}
            {kinds.has("hub") &&
              swatch("Hub / connection source", { background: "#4338aa" })}
            {kinds.has("referenced") &&
              swatch("Hub, referenced only", {
                background:
                  "repeating-linear-gradient(135deg,#2b4a80,#2b4a80 4px,#335590 4px,#335590 8px)",
                border: "1.5px dashed #a5b4fc",
              })}
            {kinds.has("cluster") &&
              swatch(providerColumns(provider)[group], {
                borderLeft: "7px solid #4338aa",
              })}
            {kinds.has("envg") &&
              swatch("Environment", {
                borderLeft: "7px solid " + (ENV[[...envs][0]] ?? ENV.unknown),
              })}
            {kinds.has("app") &&
              swatch("Application group", { background: "#f4f2ff" })}
            {kinds.has("sub") &&
              swatch(
                group === "network" ? "Subnet" : hierarchyLabels[provider].leaf,
                {},
              )}
            {kinds.has("vnet") && swatch("Resource", { background: "#f1f5f9" })}
            {kinds.has("entry") &&
              swatch("Exposure review", {
                background: "#fff7f7",
                borderLeft: "5px solid " + EC.public,
              })}
            {kinds.has("unchanged") &&
              swatch("Unchanged resources", { borderStyle: "dashed" })}
            {group !== "network" && !!envs.size && (
              <>
                <div className="lsec">Environment</div>
                <div className="envgrid">
                  {[...envs].sort().map((name) => (
                    <span key={name}>
                      <i style={{ background: ENV[name] ?? ENV.unknown }} />
                      {name}
                    </span>
                  ))}
                </div>
              </>
            )}
            {!!severity.size && (
              <>
                <div className="lsec">Worst finding (border / badge)</div>
                <div className="sevs">
                  {Object.entries(SEVC)
                    .filter(([name]) => severity.has(name))
                    .map(([name, color]) => (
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
              </>
            )}
            {!!flags.size && <div className="lsec">Badges</div>}
            {flags.has("n_exp") && (
              <div className="li">
                <span className="nm-flag">⚠ n</span>Exposure records
              </div>
            )}
            {flags.has("n_pe_in") && (
              <div className="li">
                <span className="nm-flag pe">⋯ n PE</span>
                {provider === "azure"
                  ? "Cross-subscription endpoints"
                  : provider === "aws"
                    ? "VPC endpoints"
                    : "Private Service Connect"}
              </div>
            )}
            {flags.has("gatewayCount") && (
              <div className="li">
                <span className="nm-flag gateway">n GW</span>Gateway records
              </div>
            )}
            {flags.has("egressTotals") && (
              <div className="li">
                <span className="nm-flag egress">Egress</span>Hover for
                classifications
              </div>
            )}
            {flags.has("delta") && (
              <div className="li">
                <span className="nm-flag delta">Δ n</span>Changed since
                comparison
              </div>
            )}
            {!!lines.size && <div className="lsec">Lines</div>}
            {lines.has("direct") && line("direct", "Direct egress")}
            {lines.has("egress") && line("egress", "Egress via NVA")}
            {lines.has("public") && line("public", "Configured exposure")}
            {lines.has("pe") && line("pe", "Private endpoint")}
            {lines.has("peering") && line("peering", "Peering")}
            {lines.has("bypass") && line("bypass", "Hub bypass peering")}
            {lines.has("onprem") && line("onprem", "On-premises gateway")}
            {lines.has("nvalink") && line("nvalink", "Hub next hop")}
            {lines.has("attachment") && line("attachment", "Attachment")}
            {lines.has("dependency") && line("dependency", "Dependency")}
            {lines.has("contains") && line("contains", "Group membership")}
            {lines.has("added") && line("added", "Added since comparison")}
            {lines.has("removed") &&
              line("removed", "Removed since comparison")}
            {(kinds.has("internet") || kinds.has("onprem")) && (
              <p>Scope totals do not establish connectivity.</p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
