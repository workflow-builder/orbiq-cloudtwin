import React, { useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  Handle,
  Position,
  MarkerType,
  ViewportPortal,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  AppWindow,
  Boxes,
  Chrome,
  Code2,
  Cpu,
  Database,
  Globe,
  Layers,
  Minus,
  Plus,
  Server,
  Terminal,
  Network,
  ChevronRight,
  Box,
  Bot,
} from "lucide-react";
import {
  type Card,
  type MachineSnapshot,
  type Expansion,
  age,
  cores,
  cpu,
  groups,
  layout,
  machineTree,
  memory,
  pct,
  processStatus,
} from "./machineModel";

type MachineNode = Node<
  {
    card: Card;
    snap: MachineSnapshot;
    activate: (card: Card) => void;
    active: boolean;
  },
  "machine"
>;
const nodeTypes = { machine: MachineTile };
function Icon({ item }: { item: Card }) {
  const name = item.label.toLowerCase();
  if (["chatgpt", "claude", "ollama", "gemini", "codex"].includes(name))
    return <Bot aria-hidden="true" />;
  const Symbol =
    item.kind === "group"
      ? [Globe, Terminal, Server, Cpu][groups.indexOf(item.category!)]
      : name.includes("chrome")
        ? Chrome
        : name.includes("postgres")
          ? Database
          : name.includes("docker")
            ? Boxes
            : name.startsWith("tcp")
              ? Network
              : name.includes("code")
                ? Code2
                : item.kind === "app"
                  ? AppWindow
                  : item.kind === "summary"
                    ? Layers
                    : Box;
  return <Symbol aria-hidden="true" />;
}
function Computer() {
  return (
    <svg className="mt-laptop" viewBox="0 0 144 99" aria-hidden="true">
      <path d="M35 9h74q6 0 6 6v55H29V15q0-6 6-6" fill="#d9dbff" />
      <rect x="33" y="13" width="78" height="54" rx="2" fill="#212152" />
      <path d="M29 70h86l17 15q0 5-6 5H18q-6 0-6-5z" fill="#acaef1" />
      <path d="M29 70h86l17 15H12z" fill="#e7eaff" />
      <path d="M35 73h74l9 7H26z" fill="#6469ab" />
      <path
        d="M32 75h80M29 78h86M43 72l-4 8M57 72l-3 8M71 72v8M85 72l3 8M99 72l4 8"
        stroke="#c3c3f5"
      />
      <path
        d="M48 40h13V28h36M61 40v12h36M78 28v24M78 40h19"
        stroke="#adacee"
        fill="none"
        strokeWidth="2"
      />
      <rect x="41" y="33" width="14" height="14" rx="2" fill="#b4a3ff" />
      <rect x="66" y="22" width="13" height="11" rx="2" fill="#5ee7cd" />
      <rect x="66" y="46" width="13" height="11" rx="2" fill="#79baff" />
      {[25, 37, 49].map((y) => (
        <rect
          key={y}
          x="91"
          y={y}
          width="12"
          height="6"
          rx="1"
          fill="#e2e6ff"
        />
      ))}
    </svg>
  );
}
function MachineTile({ data }: NodeProps<MachineNode>) {
  const { card: z, snap, activate, active } = data;
  const p = z.process,
    host = z.kind === "host",
    more = z.kind === "more",
    isTree = z.share != null;
  const amount = p && !isTree ? p.cpu : cpu(z.rows);
  const metric = p && !isTree ? pct(p.cpu) : cores(z.rows);
  const tag = p ? "PID " + p.pid : "";
  return (
    <>
      {!host && (
        <Handle type="target" position={Position.Left} isConnectable={false} />
      )}
      <button
        type="button"
        data-type={z.kind}
        data-group={groups.indexOf(z.category!)}
        className={"mt-tile " + (active ? "mt-active" : "")}
        aria-expanded={more ? undefined : !!z.expanded}
        aria-label={[z.label, z.sub].filter(Boolean).join(" ")}
        title={p ? p.name + " · " + tag : z.label}
        onClick={() => activate(z)}
      >
        {host ? (
          <>
            <Computer />
            <b>{z.label}</b>
            <small>{snap.hardware.chip}</small>
            <span className="mt-host-stats">
              <span>
                Processes<b>{snap.processes.length}</b>
              </span>
              <span>
                RAM
                <b>
                  {snap.hardware.ram
                    ? Math.round(snap.hardware.ram / 2 ** 30) + " GB"
                    : "—"}
                </b>
              </span>
            </span>
          </>
        ) : p ? (
          <>
            <span className="mt-pair">
              <b>{z.label}</b>
              <Toggle expanded={z.expanded} />
            </span>
            <span className="mt-pair">
              <small>{z.sub}</small>
              <strong className={(amount ?? 0) > 50 ? "mt-hot" : ""}>
                {metric}
              </strong>
            </span>
            {isTree && (
              <>
                <span className="mt-bar">
                  <i style={{ width: Math.min(100, z.share! * 100) + "%" }} />
                </span>
                <small>{z.note}</small>
              </>
            )}
            {z.expanded && !z.children.length && (
              <span className="mt-facts">
                <span>
                  {processStatus(p)} · {memory(p.rss)} RSS
                </span>
                <span>Parent PID {p.parent}</span>
                <span>Up {age(p.elapsed)}</span>
                {p.ports.length > 0 && (
                  <span>Local TCP {p.ports.join(", ")}</span>
                )}
              </span>
            )}
          </>
        ) : (
          <>
            {!more && <Icon item={z} />}
            <span className="mt-body">
              <b>{z.label}</b>
              <small>{z.sub}</small>
              {z.kind === "app" && amount != null && amount > 50 && (
                <strong className="mt-hot">{metric}</strong>
              )}
            </span>
            {more ? <ChevronRight /> : <Toggle expanded={z.expanded} />}
          </>
        )}
      </button>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
}
function Toggle({ expanded }: { expanded?: boolean }) {
  return (
    <span className="mt-toggle" aria-hidden="true">
      {expanded ? <Minus /> : <Plus />}
    </span>
  );
}
export function MachineGraph({
  snap,
  state,
  setState,
  viewport,
  select,
  selected,
}: {
  snap: MachineSnapshot;
  state: Expansion;
  setState: (next: Expansion) => void;
  viewport: React.MutableRefObject<Viewport | undefined>;
  select: (id: string) => void;
  selected: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [flow, setFlow] = useState<ReactFlowInstance<MachineNode>>();
  const places = useMemo(() => {
    const root = machineTree(snap, state);
    root.expanded = root.children.some((g) => g.expanded);
    return layout(root);
  }, [snap, state]);
  const focused = places.find((p) => p.node.id === selected)?.node;
  const trail = new Set<string>();
  const byId = new Map(places.map((p) => [p.node.id, p.node]));
  for (let it = focused; it; it = it.parent ? byId.get(it.parent) : undefined)
    trail.add(it.id);
  function activate(card: Card) {
    const open = new Set(state.open);
    if (card.kind === "more") {
      setState({
        ...state,
        pages: { ...state.pages, [card.target!]: Number(card.note) },
      });
      select(card.target!);
      return;
    }
    if (card.kind === "host") {
      const all = card.expanded ? new Set<string>() : new Set<string>(groups);
      setState({ open: all, pages: {} });
      select("machine");
      return;
    }
    const key = card.target || card.id;
    if (open.has(key)) open.delete(key);
    else open.add(key);
    setState({ ...state, open });
    select(card.id);
    // Keep the clicked card visible while making room for the next column.
    if (flow && ref.current) {
      const next = layout(machineTree(snap, { ...state, open }));
      const point = next.find((v) => v.node.id === card.id);
      const last = next.find((v) => v.node.parent === key);
      if (!point) return;
      const { x, y, zoom: previous } = flow.getViewport();
      const box = ref.current.getBoundingClientRect();
      const right = last ?? point;
      const fit = (box.width - 44) / (right.x + right.width);
      const zoom =
        previous <= 1.1 && fit >= 0.73 ? Math.min(previous, fit) : previous;
      const left = Math.max(
        12 - point.x * zoom,
        Math.min(x, box.width - 16 - (right.x + right.width) * zoom),
      );
      const top = Math.max(
        12 - point.y * zoom,
        Math.min(y, box.height - 48 - (point.y + point.height) * zoom),
      );
      void flow.setViewport(
        { x: fit >= zoom ? Math.max(left, 18) : left, y: top, zoom },
        { duration: 180 },
      );
    }
  }
  const nodes: MachineNode[] = places.map(({ node, x, y, width, height }) => ({
    id: node.id,
    type: "machine",
    data: { card: node, snap, activate, active: trail.has(node.id) },
    position: { x, y },
    width,
    height,
    draggable: false,
    selectable: false,
    connectable: false,
    focusable: false,
  }));
  const edges = places.flatMap(({ node, depth }) => {
    if (!node.parent) return [];
    const accent = depth > 2 || trail.has(node.id);
    return [
      {
        id: "edge:" + node.id,
        source: node.parent,
        target: node.id,
        type: "smoothstep",
        pathOptions: { borderRadius: 10, offset: 16 },
        style: {
          stroke: accent ? "var(--vio)" : "var(--wire)",
          strokeWidth: trail.has(node.id) ? 2 : 1.4,
        },
        markerEnd:
          depth > 2
            ? {
                type: MarkerType.Arrow,
                color: "var(--vio)",
                width: 14,
                height: 14,
              }
            : undefined,
      },
    ];
  });
  return (
    <>
      <div className="mt-graph" ref={ref}>
        <ReactFlow<MachineNode>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          minZoom={0.15}
          maxZoom={2.2}
          fitView={!viewport.current}
          defaultViewport={viewport.current}
          fitViewOptions={{ padding: 0.15, minZoom: 0.55, maxZoom: 1.1 }}
          onInit={setFlow}
          onMoveEnd={(_, v) => {
            viewport.current = v;
          }}
          nodesConnectable={false}
          nodesDraggable={false}
          elementsSelectable={false}
          edgesFocusable={false}
          proOptions={{ hideAttribution: true }}
        >
          <ViewportPortal>
            {places
              .filter((p) => p.node.kind === "group" && p.node.expanded)
              .map((group) => {
                const region = places.filter(
                  (p) =>
                    p.node.category === group.node.category && p.depth <= 3,
                );
                const top = Math.min(...region.map((p) => p.y));
                const bottom = Math.max(...region.map((p) => p.y + p.height));
                const right = Math.max(...region.map((p) => p.x + p.width));
                return (
                  <div
                    aria-hidden="true"
                    key={group.node.id}
                    className="mt-zone"
                    data-group={groups.indexOf(group.node.category!)}
                    style={{
                      left: group.x - 10,
                      top: top - 6,
                      width: right - group.x + 20,
                      height: bottom - top + 12,
                    }}
                  />
                );
              })}
            {[...new Map(places.map((p) => [p.depth, p])).values()].map(
              ({ depth, x, width }) => (
                <span
                  key={depth}
                  className="mt-column"
                  style={{ left: x, width }}
                >
                  {[
                    "Machine",
                    "Groups",
                    "Apps & services",
                    "Details",
                    "Processes",
                  ][depth] || "Child processes"}
                </span>
              ),
            )}
          </ViewportPortal>
          <Background gap={17} size={1.15} color="var(--rule)" />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      <div className="mt-legend">
        {focused && focused.kind !== "host" ? (
          <>
            <b>{focused.process?.name || focused.label}</b>
            <span>
              {focused.process
                ? "PID " +
                  focused.process.pid +
                  " · Parent " +
                  focused.process.parent
                : focused.rows.length + " processes"}
            </span>
            <span>
              {focused.process
                ? pct(focused.process.cpu) + " CPU"
                : cores(focused.rows)}
            </span>
            {focused.process && (
              <span>
                {memory(focused.process.rss)} RSS ·{" "}
                {age(focused.process.elapsed)}
              </span>
            )}
          </>
        ) : (
          <>
            <b>System map</b>
            <span>Use + to expand a branch</span>
            <span>Drag to pan · Scroll to zoom</span>
          </>
        )}
        <span className="mt-end">
          100% CPU = 1 core · {snap.seconds.toFixed(2)} s sample
        </span>
      </div>
    </>
  );
}
