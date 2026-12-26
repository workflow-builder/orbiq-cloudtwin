import React from "react";
import {
  branchId,
  hierarchyLabels,
  isDirectory,
  isOwner,
  type Resource,
  type View,
  type Snapshot,
} from "./model";

type Branch = {
  children: Map<string, Branch>;
  ids: Set<string>;
  leaves: Map<string, string>;
  count: number;
};
const branch = (): Branch => ({
  children: new Map(),
  ids: new Set(),
  leaves: new Map(),
  count: 0,
});

export function ScopeTree({
  resources,
  provider,
  view,
  update,
  map,
}: {
  resources: Resource[];
  provider: Snapshot["provider"];
  view: View;
  update: (v: View) => void;
  map?: boolean;
}) {
  const tree = React.useMemo(() => {
    const root = branch();
    const directory = resources.filter((r) => isOwner(r) || isDirectory(r));
    // Organization snapshots list their owners separately from the workloads.
    const entries = directory.some(isOwner) ? directory : resources;
    for (const r of entries) {
      const label = r.subscription || (isOwner(r) ? r.name : undefined);
      if (!r.management && !label) continue;
      const id = branchId(r);
      let parent = root;
      for (const part of (r.management || "Unassigned").split(" / ")) {
        if (!parent.children.has(part)) parent.children.set(part, branch());
        parent = parent.children.get(part)!;
        parent.ids.add(id);
      }
      root.ids.add(id);
      if (!isDirectory(r) && label) parent.leaves.set(id, label);
    }
    function total(node: Branch): number {
      node.count = node.leaves.size;
      node.children = new Map(
        [...node.children].sort(([a], [b]) => a.localeCompare(b)),
      );
      node.leaves = new Map(
        [...node.leaves].sort(([, a], [, b]) => a.localeCompare(b)),
      );
      for (const child of node.children.values()) node.count += total(child);
      return node.count;
    }
    total(root);
    return root;
  }, [resources]);
  const [query, setQuery] = React.useState("");
  const needle = query.trim().toLowerCase();
  // Search only this picker. Keep each match's ancestors and never tick hidden leaves.
  const matching = React.useMemo(() => {
    if (!needle) return tree;
    function filter(node: Branch): Branch {
      const out = branch();
      for (const [name, child] of node.children) {
        const next = name.toLowerCase().includes(needle)
          ? child
          : filter(child);
        if (next.ids.size) {
          out.count += next.count;
          out.children.set(name, next);
          for (const id of next.ids) out.ids.add(id);
        }
      }
      for (const [id, name] of node.leaves)
        if (
          name.toLowerCase().includes(needle) ||
          id.toLowerCase().includes(needle)
        ) {
          out.count++;
          out.leaves.set(id, name);
          out.ids.add(id);
        }
      return out;
    }
    return filter(tree);
  }, [tree, needle]);
  const selected = new Set(view.branches);
  const [expanded, expand] = React.useState<Record<string, boolean>>({});
  if (!tree.children.size) return null;
  function checkbox(label: string, ids: Set<string>) {
    let count = 0;
    for (const id of ids) if (selected.has(id)) count++;
    const all = count === ids.size;
    return (
      <label>
        <input
          type="checkbox"
          checked={all}
          ref={(el) => {
            if (el) el.indeterminate = count > 0 && !all;
          }}
          onChange={() => {
            const next = new Set(selected);
            for (const id of ids)
              if (all) next.delete(id);
              else next.add(id);
            update({ ...view, branches: Array.from(next) });
          }}
        />
        {label}
      </label>
    );
  }
  function render(node: Branch, path: string[] = []): React.ReactNode {
    return (
      <ul>
        {Array.from(node.children, ([segment, child]) => {
          const next = [...path, segment];
          const key = JSON.stringify([needle, ...next]);
          const open =
            expanded[key] ??
            (needle
              ? child.leaves.size < 50
              : path.length < 3 && child.leaves.size < 35);
          return (
            <li key={"group-" + segment}>
              <details
                open={open}
                onToggle={(event) => {
                  if (event.target !== event.currentTarget) return;
                  const value = event.currentTarget.open;
                  if (value !== open)
                    expand((prev) => ({ ...prev, [key]: value }));
                }}
              >
                <summary>
                  {checkbox(segment, child.ids)}{" "}
                  <span className="ct-owner-count" title={names.leaves}>
                    {child.count.toLocaleString()}
                  </span>
                </summary>
                {open && render(child, next)}
              </details>
            </li>
          );
        })}
        {Array.from(node.leaves, ([key, label]) => (
          <li key={"leaf-" + key}>{checkbox(label, new Set([key]))}</li>
        ))}
      </ul>
    );
  }
  const names = hierarchyLabels[provider];
  return (
    <details open className="ct-tree">
      <summary>
        {names.groups} and {names.leaves.toLowerCase()}{" "}
        <span className="ct-owner-count">{tree.count.toLocaleString()}</span>
      </summary>
      {map ? (
        <button onClick={() => update({ ...view, branches: [] })}>
          clear ticks
        </button>
      ) : (
        selected.size > 0 && (
          <button onClick={() => update({ ...view, branches: [] })}>
            Show entire hierarchy
          </button>
        )
      )}
      {!map && tree.ids.size > 12 && (
        <input
          type="search"
          placeholder="Find in hierarchy"
          aria-label="Find in hierarchy"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {needle && !matching.ids.size ? (
        <div className="muted">No matches</div>
      ) : (
        <div className="ct-branches" key={needle}>
          {render(matching)}
        </div>
      )}
    </details>
  );
}
