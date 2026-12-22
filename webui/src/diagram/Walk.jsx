import React, { useMemo } from "react";
import { Handle, Position, ViewportPortal } from "@xyflow/react";
import { ArrowRight, Boxes, Layers, Network } from "lucide-react";

// Frames follow the same parent references as the layout. A declared link
// between two resources must never move either one into the other's boundary.
export function Boundaries({ nodes, account }) {
  const frames = useMemo(() => {
    const boxes = new Map(
      nodes.map((n) => [
        n.id,
        {
          x: n.position.x,
          y: n.position.y,
          r: n.position.x + n.width,
          b: n.position.y + n.height,
          kind: n.data.kind,
          label: n.data.label,
          id: n.id,
          children: 0,
        },
      ]),
    );
    const all = {
      x: Infinity,
      y: Infinity,
      r: -Infinity,
      b: -Infinity,
      id: "organization",
      kind: "organization",
      label: account,
      children: 0,
    };
    function include(p, b) {
      p.x = Math.min(p.x, b.x);
      p.y = Math.min(p.y, b.y);
      p.r = Math.max(p.r, b.r);
      p.b = Math.max(p.b, b.b);
      p.children++;
    }
    for (const n of [...nodes].sort((a, b) => b.position.x - a.position.x)) {
      const box = boxes.get(n.id),
        parent = boxes.get(n.data.up);
      if (box.children) {
        box.x -= 7;
        box.r += 7;
        box.y -= 6;
        box.b += 6;
      }
      if (
        parent &&
        parent.x < box.x &&
        ["cluster", "app", "envg", "sub"].includes(parent.kind)
      )
        include(parent, box);
      else if (account && ["cluster", "app", "envg", "sub"].includes(box.kind))
        include(all, box);
    }
    if (all.children) {
      all.x -= 12;
      all.r += 12;
      all.y -= 10;
      all.b += 10;
    }
    return [all, ...boxes.values()].filter((b) => b.children);
  }, [nodes, account]);
  return (
    <ViewportPortal>
      {frames.map((b) => (
        <div
          key={b.id}
          aria-hidden="true"
          className={"nm-frame nm-frame-" + b.kind}
          data-boundary={b.label}
          style={{ left: b.x, top: b.y, width: b.r - b.x, height: b.b - b.y }}
        />
      ))}
    </ViewportPortal>
  );
}

export function WalkNode({ data: d }) {
  if (d.visit)
    return (
      <div className="ct-walk-edge">
        <Handle type="target" position={Position.Left} />
        <button
          className="nodrag nopan"
          title={[d.label, d.info, d.id].filter(Boolean).join("\n")}
          onClick={d.visit}
        >
          {d.kind === "contains" ? <Layers size={17} /> : <Network size={17} />}
          <span>
            <strong>{d.label}</strong>
            <small>{d.info}</small>
            {d.showId && <code>{d.id}</code>}
          </span>
          <ArrowRight size={16} />
        </button>
      </div>
    );
  let content = (
    <article className="nm-current">
      <div>
        <Boxes size={15} />
        {d.exact ? "Selected resource" : "Current scope"}
      </div>
      <strong title={d.title}>{d.title}</strong>
      <span title={d.info}>{d.info}</span>
      {d.root && (
        <code className="nodrag nopan nowheel" title={d.root.id}>
          {d.root.id}
        </code>
      )}
      {d.finding?.name && (
        <p title={d.finding.evidence}>
          {[d.finding.rating, d.finding.code, d.finding.name]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {d.status && <small>{d.status}</small>}
    </article>
  );
  for (let i = d.bounds.length - 1; i >= 0; i--) {
    const [level, label] = d.bounds[i];
    content = (
      <section className={"nm-shell nm-depth-" + i}>
        <div title={label}>
          <b>{level}</b> {label}
        </div>
        {content}
      </section>
    );
  }
  return (
    <>
      {content}
      <Handle type="source" position={Position.Right} />
    </>
  );
}

export function walkGraph(walk) {
  const nodes = [],
    edges = [];
  const height =
    142 +
    walk.bounds.length * 40 +
    (walk.finding?.name ? 38 : 0) +
    (walk.status ? 26 : 0);
  const h = Math.max(height, walk.cards.length * 86);
  function add(id, x, y, width, height, data) {
    nodes.push({
      id,
      type: "walk",
      position: { x, y },
      width,
      height,
      style: { width, height },
      data,
      draggable: false,
      selectable: false,
      focusable: false,
      connectable: false,
    });
  }
  add("focus", 0, (h - height) / 2, 370, height, walk);
  walk.cards.forEach((c, i) => {
    const id = "next-" + i;
    add(id, 535, (h - walk.cards.length * 86) / 2 + i * 86 + 6, 295, 74, c);
    const color =
      { dependency: "#3268b8", attachment: "#007d76", peering: "#6556d9" }[
        c.kind
      ] || "#667a98";
    const label =
      c.kind === "contains"
        ? "contains"
        : (c.kind === "peering" ? "↔ " : c.side === "incoming" ? "← " : "→ ") +
          c.kind;
    edges.push({
      id: "link-" + i,
      source: "focus",
      target: id,
      type: "smoothstep",
      pathOptions: { stepPosition: 0.18, borderRadius: 8 },
      selectable: false,
      focusable: false,
      style: {
        stroke: color,
        strokeWidth: 1.8,
        strokeDasharray: c.kind === "attachment" ? "6 3" : undefined,
      },
      data: { label, color },
      ariaLabel: label,
    });
  });
  return { nodes, edges, height: h, width: edges.length ? 830 : 370 };
}
export function WalkLabels({ graph }) {
  return (
    <ViewportPortal>
      {graph.edges.map((e, i) => (
        <span
          key={e.id}
          className="nm-relation"
          style={{
            left: 420,
            top: graph.nodes[i + 1].position.y + 26,
            color: e.data.color,
          }}
        >
          {e.data.label}
        </span>
      ))}
    </ViewportPortal>
  );
}
