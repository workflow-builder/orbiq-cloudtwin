import React, { useState, useMemo } from "react";
import { ScopeTree } from "./ScopeTree";
import {
  hierarchyLabels,
  levelsOfSeverity,
  emptyView,
  type View,
  type Snapshot,
} from "./model";
import { ENV } from "./diagram/Diagram";
import type { Row } from "./reviewColumns";

export type Subscription = Row & {
  sub: string;
  name: string;
  env: string;
  role: string;
  region: string;
  max_sev: string;
  score: number;
  mg_name: string;
  mg_path: string;
  hub_family: string;
  hub_ids: string[];
  vnames: string[];
  app: string;
};
export type Directory = {
  subscriptions: Subscription[];
  inferred: number;
  unresolved: number;
};
export const severity = (s: string) =>
  Math.max(0, ["", "Low", "Medium", "High", "Critical"].indexOf(s));
const axes = {
  environment: "Environment",
  region: "Region",
  role: "Role",
} as const;
function value(s: Subscription, k: string) {
  return String(k === "environment" ? s.env : s[k] || "none");
}
export function resolve(
  d: Directory | undefined,
  v: View,
  noun: string,
  all: string,
) {
  const chosen = new Set(v.branches),
    subs = d?.subscriptions ?? [],
    q = v.search.trim();
  let match = (v: string) => v.toLowerCase().includes(q.toLowerCase());
  if (q) {
    try {
      const re = new RegExp(q, "i");
      match = (v) => re.test(v);
    } catch {}
  }
  const filters = Object.entries(v.filters).filter(
    ([k, a]) => Object.hasOwn(axes, k) && a.length,
  );
  const chosenCount=subs.filter(s=>chosen.has(s.sub)).length;
  const label = [
    chosen.size
      ? chosen.size > 2
        ? chosenCount + " " + noun.toLowerCase()
        : subs
            .filter((s) => chosen.has(s.sub))
            .map((s) => s.name)
            .join(" + ") || "Selected scope"
      : "",
    q && "/" + q + "/",
    ...filters.flatMap(([, vs]) => vs),
    v.minimum && "≥" + v.minimum,
  ]
    .filter(Boolean)
    .join(" + ");
  if (!label) return { list: subs, name: all, ids: [] as string[] };
  const list = subs.filter(
    (s) =>
      (!chosen.size || chosen.has(s.sub)) &&
      (!q || match(s.name) || match(s.sub) || s.vnames.some(match)) &&
      filters.every(([k, a]) => a.includes(value(s, k))) &&
      (!v.minimum || severity(s.max_sev) >= severity(v.minimum)),
  );
  // An empty branch array means the full tenant. A non-matching filter must stay empty.
  return {
    list,
    name: label,
    ids: list.length ? list.map((s) => s.sub) : ["\u0001"],
  };
}
export function path(s: Subscription, group: string) {
  const base =
    group +
    "|" +
    (group === "mg"
      ? s.mg_name || "No management group"
      : group === "family"
        ? s.hub_family || "no hub"
        : group === "region"
          ? s.region || "no network"
          : s.env);
  return [
    "clu:" + base,
    group === "env" ? "" : "envg:" + base + "|" + s.env,
    "app:" + base + (group === "env" ? "" : "|" + s.env) + "|" + s.app,
  ];
}
function SubList({
  list,
  noun,
  selected,
  reveal,
}: {
  list: Subscription[];
  noun: string;
  selected?: string;
  reveal: (s: Subscription) => void;
}) {
  const [byName, sort] = useState(false),
    [scroll, move] = useState(0);
  const sorted = useMemo(
    () =>
      [...list].sort(
        (a, b) =>
          (byName
            ? 0
            : severity(b.max_sev) - severity(a.max_sev) || b.score - a.score) ||
          a.name.localeCompare(b.name),
      ),
    [byName, list],
  );
  const start = Math.min(
    Math.max(0, sorted.length - 14),
    Math.max(0, Math.floor(scroll / 25) - 3),
  );
  return (
    <>
      <div className="sub-h">
        <span>
          {list.length.toLocaleString()} {noun.toLowerCase()} in scope
        </span>
        <button onClick={() => sort(!byName)}>
          sort: {byName ? "name" : "risk"}
        </button>
      </div>
      <div
        className="ct-sublist"
        aria-label={noun + " in scope"}
        onScroll={(e) => move(e.currentTarget.scrollTop)}
      >
        <div style={{ height: sorted.length * 25, position: "relative" }}>
          {sorted.slice(start, start + 14).map((s, i) => (
            <button
              key={s.sub}
              style={{ top: (start + i) * 25 }}
              onClick={() => reveal(s)}
              aria-pressed={s.sub === selected}
              title={[s.sub, s.mg_path, s.env, s.role].filter(Boolean).join(" · ")}
            >
              <i style={{ background: ENV[s.env] || ENV.unknown }} />
              <span>{s.name}</span>
              {s.max_sev && <b className={"pill " + s.max_sev}>{s.max_sev}</b>}
            </button>
          ))}
        </div>
        {!list.length && <p>No matches in scope</p>}
      </div>
    </>
  );
}
export function MapScope({
  snap,
  dir,
  view,
  update,
  list,
  views,
  save,
  selected,
  reveal,
}: {
  snap: Snapshot;
  dir?: Directory;
  view: View;
  update: (v: View) => void;
  list: Subscription[];
  views: View[];
  save: (vs: View[]) => Promise<boolean>;
  selected?: string;
  reveal: (s: Subscription) => void;
}) {
  const names = hierarchyLabels[snap.provider];
  async function store() {
    const name = prompt("Name for this scope", view.name)?.trim();
    if (!name) return;
    if (name.length > 60) {
      alert("Choose a name up to 60 characters.");
      return;
    }
    if (
      views.some((v) => v.name === name) &&
      !confirm("Replace the saved scope “" + name + "”?")
    )
      return;
    const saved = { ...view, name };
    if (await save([...views.filter((v) => v.name !== name), saved]))
      update(saved);
  }
  function change(v: Partial<View>) {
    update({ ...view, ...v, name: "" });
  }
  return (
    <section>
      <div className="sub-h">
        <h3>Scope</h3>
        <button onClick={() => update(emptyView)}>Directory</button>
      </div>
      <input
        type="search"
        autoComplete="off"
        value={view.search}
        maxLength={150}
        onChange={(e) => change({ search: e.target.value })}
        placeholder="Name, ID or network (text or regex)…"
        aria-label="Filter by name"
      />
      <div className="row ct-saved">
        <select
          aria-label="Saved scopes"
          value={view.name}
          onChange={(e) =>
            update(views.find((v) => v.name === e.target.value) ?? emptyView)
          }
        >
          <option value="">Saved scopes…</option>
          {views.map((v) => (
            <option key={v.name}>{v.name}</option>
          ))}
        </select>
        <button onClick={store}>Save</button>
        <button
          aria-label="Delete saved scope"
          disabled={!view.name}
          onClick={async () => {
            if (
              confirm("Delete saved scope “" + view.name + "”?") &&
              (await save(views.filter((v) => v.name !== view.name)))
            )
              change({});
          }}
        >
          ✕
        </button>
      </div>
      <ScopeTree
        provider={snap.provider}
        resources={snap.resources}
        view={view}
        update={(v) => change({ branches: v.branches })}
        map
      />
      <details className="ct-more">
        <summary>More filters (environment, region, role, severity)</summary>
        {Object.entries(axes).map(([key, label]) => {
          const active = view.filters[key] ?? [],
            counts = new Map<string, number>(active.map((x) => [x, 0]));
          for (const s of dir?.subscriptions ?? []) {
            const x = value(s, key);
            counts.set(x, (counts.get(x) ?? 0) + 1);
          }
          return (
            <React.Fragment key={key}>
              <div className="sub-h">{label}</div>
              <div className="chips">
                {[...counts]
                  .sort((a, b) => b[1] - a[1])
                  .map(([x, n]) => (
                    <button
                      key={x}
                      aria-pressed={active.includes(x)}
                      onClick={() =>
                        change({
                          filters: {
                            ...view.filters,
                            [key]: active.includes(x)
                              ? active.filter((k) => k !== x)
                              : [...active, x],
                          },
                        })
                      }
                    >
                      {x} · {n}
                    </button>
                  ))}
              </div>
            </React.Fragment>
          );
        })}
        <label className="sub-h">
          Max finding severity ≥
          <select
            value={view.minimum ?? ""}
            onChange={(e) =>
              change({
                minimum: (e.target.value || undefined) as View["minimum"],
              })
            }
          >
            <option value="">any</option>
            {levelsOfSeverity.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
      </details>
      {dir && (
        <SubList
          list={list}
          noun={names.leaves}
          selected={selected}
          reveal={reveal}
        />
      )}
    </section>
  );
}
