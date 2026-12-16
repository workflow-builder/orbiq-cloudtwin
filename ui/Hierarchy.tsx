import React, { useRef, useState } from "react";
import {
  Maximize2,
  Minus,
  Plus,
  Network,
  Server,
  Database,
  Layers,
  Cloud,
  Box,
} from "lucide-react";
import { columns, type Resource, type View } from "./model";
import { picture } from "./reports";

type Props = {
  rows: Resource[];
  scope: string;
  file: string;
  group: View["group"];
  selected: string;
  pick: (r: Resource) => void;
  changed: Set<string>;
  dark: boolean;
};
export function Hierarchy({
  rows,
  scope,
  file,
  group,
  selected,
  pick,
  changed,
  dark,
}: Props) {
  const canvas = useRef<SVGSVGElement>(null),
    box = useRef<HTMLDivElement>(null);
  const [scale, zoom] = useState(1),
    [error, warn] = useState(""),
    [page, go] = useState(0);
  const groups = new Map<string, Resource[]>();
  const layered = group === "type" && rows.every((r) => r.category);
  const offset = layered ? 294 : 0;
  const key = (r: Resource) =>
    layered ? JSON.stringify([r.category, r.type]) : (r[group] ?? "Unreported");
  const ordered = layered
    ? [...rows].sort((a, b) => a.category!.localeCompare(b.category!))
    : rows;
  for (const r of ordered) {
    const k = key(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  const [collapsed, set] = useState(
    () =>
      new Set(
        [...groups]
          .filter(
            ([, rs]) => rows.length > 16 && !rs.some((r) => r.id === selected),
          )
          .map(([k]) => k),
      ),
  );
  React.useEffect(() => {
    const found = rows.find((r) => r.id === selected);
    if (!found) return;
    const label = key(found);
    const index = all.findIndex((e) => e.r?.id === selected);
    if (index >= 0) go(Math.floor(index / 80));
    if (collapsed.has(label)) {
      const next = new Set(collapsed);
      next.delete(label);
      set(next);
    }
  }, [selected]);
  const [hide, fold] = useState(false);
  const all = [...groups].flatMap(([label, members]) =>
    collapsed.has(label)
      ? [{ label, r: null as Resource | null }]
      : members.map((r) => ({ label, r })),
  );
  const count = Math.ceil(all.length / 80);
  const current = Math.min(page, count - 1);
  const visible = all.slice(current * 80, current * 80 + 80);
  const height = Math.max(320, visible.length * 74 + 72),
    width = 876 + offset;
  const ink = dark ? "#f0f1ff" : "#1b1c32",
    sub = dark ? "#b2b9ce" : "#62657d",
    paper = dark ? "#1c1d27" : "#ffffff",
    accent = dark ? "#b4a9ff" : "#5846df",
    line = dark ? "#53566e" : "#babed5",
    bg = dark ? "#12131a" : "#f7f8fc",
    mint = dark ? "#61dbbd" : "#047761";
  const mid = (i: number) =>
    height / 2 + (i - (visible.length - 1) / 2) * 74 + 14;
  const paths: React.ReactNode[] = [],
    nodes: React.ReactNode[] = [];
  function link(x: number, y: number, x2: number, y2: number, active: boolean) {
    const center = (x + x2) / 2;
    paths.push(
      <path
        key={paths.length}
        fill="none"
        stroke={active ? accent : line}
        strokeWidth={active ? 2 : 1.4}
        d={["M", x, y, "C", center, y, center, y2, x2, y2].join(" ")}
      />,
    );
  }
  function node(
    x: number,
    y: number,
    label: string,
    info: string,
    active: boolean,
    click: () => void,
    delta: number,
    category?: string,
  ) {
    const [Icon, tint] =
      x === 28
        ? ([Cloud, accent] as const)
        : category === "Network"
          ? ([Network, dark ? "#60c5ff" : "#086eaf"] as const)
          : category === "Compute"
            ? ([Server, dark ? "#ffba76" : "#ad5106"] as const)
            : category === "Data"
              ? ([Database, mint] as const)
              : x === 616 + offset
                ? ([Box, mint] as const)
                : ([Layers, accent] as const);
    const cut = (s: string, n: number) =>
      s.length > n ? s.slice(0, n - 1) + "…" : s;
    nodes.push(
      <g
        key={nodes.length}
        transform={"translate(" + x + " " + (y - 28) + ")"}
        role="button"
        tabIndex={0}
        aria-label={label + " · " + info}
        aria-pressed={active}
        onClick={click}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            click();
          }
        }}
      >
        <title>{label + " · " + info}</title>
        <rect
          width="232"
          height="56"
          rx="10"
          fill={active ? (dark ? "#302953" : "#efedff") : paper}
          stroke={active ? accent : line}
          strokeWidth={active ? 2 : 1}
        />
        <circle cx="24" cy="28" r="16" fill={tint} opacity=".13" />
        <Icon
          x="15"
          y="19"
          width="18"
          height="18"
          color={tint}
          strokeWidth={1.8}
        />
        <text
          x="47"
          y="24"
          fontSize="14"
          fontWeight="600"
          fill={active ? accent : ink}
        >
          {cut(label, delta ? 16 : 21)}
        </text>
        <text x="47" y="43" fontSize="12" fill={sub}>
          {cut(info, 26)}
        </text>
        {!!delta && (
          <text
            x="220"
            y="23"
            textAnchor="end"
            fontSize="12"
            fontWeight="600"
            fill={accent}
          >
            Δ {delta}
          </text>
        )}
      </g>,
    );
  }
  const rootY = height / 2 + 14;
  node(
    28,
    rootY,
    scope,
    hide ? "▸ Expand scope" : "▾ " + rows.length + " records",
    false,
    () => fold(!hide),
    rows.filter((r) => changed.has(r.id)).length,
  );
  const categoryY = new Map<string, number>();
  if (!hide && layered) {
    const bands = new Map<string, number[]>();
    visible.forEach(({ label }, index) => {
      const category = groups.get(label)![0].category!;
      if (!bands.has(category)) bands.set(category, []);
      bands.get(category)!.push(index);
    });
    for (const [category, indices] of bands) {
      const y = (mid(indices[0]) + mid(indices[indices.length - 1])) / 2;
      categoryY.set(category, y);
      const members = rows.filter((r) => r.category === category);
      const keys = new Set(members.map(key));
      const closed = [...keys].every((k) => collapsed.has(k));
      const active = members.some((r) => r.id === selected);
      link(260, rootY, 322, y, active);
      node(
        322,
        y,
        category,
        (closed ? "▸ Expand" : "▾ Collapse") + " · " + members.length,
        active,
        () => {
          const next = new Set(collapsed);
          keys.forEach((k) => (closed ? next.delete(k) : next.add(k)));
          set(next);
        },
        members.filter((r) => changed.has(r.id)).length,
        category,
      );
    }
  }
  if (!hide)
    visible.forEach(({ label, r }, i) => {
      const first = visible.findIndex((e) => e.label === label),
        members = groups.get(label)!;
      const end = first + visible.filter((e) => e.label === label).length - 1,
        y = (mid(first) + mid(end)) / 2;
      if (first === i) {
        const active = members.some((m) => m.id === selected);
        link(
          260 + offset,
          categoryY.get(members[0].category!) ?? rootY,
          322 + offset,
          y,
          active,
        );
        node(
          322 + offset,
          y,
          members[0][group] ?? "Unreported",
          (collapsed.has(label) ? "▸ Expand" : "▾ Collapse") +
            " · " +
            members.length,
          active,
          () => {
            const next = new Set(collapsed);
            next.has(label) ? next.delete(label) : next.add(label);
            set(next);
          },
          members.filter((m) => changed.has(m.id)).length,
          members[0].category,
        );
      }
      if (r) {
        link(554 + offset, y, 616 + offset, mid(i), r.id === selected);
        node(
          616 + offset,
          mid(i),
          r.name,
          r.state + " · " + r.region,
          r.id === selected,
          () => pick(r),
          Number(changed.has(r.id)),
          r.category,
        );
      }
    });
  const drag = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  return (
    <>
      <div className="ct-tools">
        <button
          onClick={() => {
            set(new Set());
            fold(false);
            go(0);
          }}
        >
          Expand all
        </button>
        <button
          onClick={() => {
            set(new Set(groups.keys()));
            fold(false);
            go(0);
          }}
        >
          Collapse all
        </button>
        <button
          aria-label="Zoom out"
          onClick={() => zoom(Math.max(0.3, scale - 0.2))}
        >
          <Minus />
        </button>
        <button
          onClick={() =>
            zoom(
              Math.min(
                (box.current?.clientWidth ?? width) / width,
                (box.current?.clientHeight || 390) / height,
              ),
            )
          }
        >
          <Maximize2 />
          Fit
        </button>
        <button
          aria-label="Zoom in"
          onClick={() => zoom(Math.min(3, scale + 0.2))}
        >
          <Plus />
        </button>
        <button onClick={() => zoom(1)}>100%</button>
        {(["svg", "png"] as const).map((format) => (
          <button
            key={format}
            onClick={() =>
              picture(canvas.current!, file, format).catch(() =>
                warn("Image export failed. Try SVG."),
              )
            }
          >
            {format.toUpperCase()}
          </button>
        ))}
        {count > 1 && (
          <>
            <button disabled={!current} onClick={() => go(current - 1)}>
              Previous
            </button>
            Page {current + 1} / {count}
            <button
              disabled={current + 1 === count}
              onClick={() => go(current + 1)}
            >
              Next
            </button>
          </>
        )}
        {error}
      </div>
      <div
        ref={box}
        className="ct-canvas"
        onPointerDown={(e) => {
          if ((e.target as Element).closest("g") || e.pointerType !== "mouse")
            return;
          const el = e.currentTarget;
          el.setPointerCapture(e.pointerId);
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            left: el.scrollLeft,
            top: el.scrollTop,
          };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d)
            e.currentTarget.scrollTo(
              d.left + d.x - e.clientX,
              d.top + d.y - e.clientY,
            );
        }}
        onLostPointerCapture={() => (drag.current = null)}
      >
        <svg
          ref={canvas}
          className="ct-drawing"
          viewBox={"0 0 " + width + " " + height}
          width={width * scale}
          height={height * scale}
          fontFamily="system-ui,sans-serif"
          aria-label="CloudTwin inventory diagram"
        >
          <rect width={width} height={height} fill={bg} />
          <defs>
            <pattern
              id="ctdots"
              width="16"
              height="16"
              patternUnits="userSpaceOnUse"
            >
              <circle cx="1" cy="1" r=".85" fill={line} opacity=".5" />
            </pattern>
          </defs>
          <rect width={width} height={height} fill="url(#ctdots)" />
          {[
            "ORBIQ  /  CLOUDTWIN",
            ...(layered ? ["CATEGORY"] : []),
            columns[group].toUpperCase(),
            "RESOURCES",
          ].map((label, i) => (
            <text
              key={i}
              x={28 + i * 294}
              y="27"
              fontSize="11"
              letterSpacing="1.2"
              fill={sub}
            >
              {label}
            </text>
          ))}
          {paths}
          {nodes}
        </svg>
      </div>
    </>
  );
}
