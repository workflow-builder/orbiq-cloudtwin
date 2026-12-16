import React from "react";
import {
  branchId,
  hierarchyLabels,
  isDirectory,
  type Resource,
  type View,
  type Snapshot,
} from "./model";

type Branch = {
  children: Map<string, Branch>;
  ids: Set<string>;
  leaves: Map<string, string>;
};
const branch = (): Branch => ({
  children: new Map(),
  ids: new Set(),
  leaves: new Map(),
});

export function ScopeTree({
  resources,
  provider,
  view,
  update,
}: {
  resources: Resource[];
  provider: Snapshot["provider"];
  view: View;
  update: (v: View) => void;
}) {
  const tree = React.useMemo(() => {
    const root = branch();
    for (const r of resources) {
      if (!r.management && !r.subscription) continue;
      const id = branchId(r);
      let parent = root;
      for (const part of (r.management || "Unassigned").split(" / ")) {
        if (!parent.children.has(part)) parent.children.set(part, branch());
        parent = parent.children.get(part)!;
        parent.ids.add(id);
      }
      root.ids.add(id);
      if (!isDirectory(r) && r.subscription)
        parent.leaves.set(id, r.subscription);
    }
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
          out.children.set(name, next);
          for (const id of next.ids) out.ids.add(id);
        }
      }
      for (const [id, name] of node.leaves)
        if (name.toLowerCase().includes(needle)) {
          out.leaves.set(id, name);
          out.ids.add(id);
        }
      return out;
    }
    return filter(tree);
  }, [tree, needle]);
  const selected = new Set(view.branches);
  if (!resources.some((r) => r.management)) return null;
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
  function render(node: Branch): React.ReactNode {
    return (
      <ul>
        {Array.from(node.children, ([segment, child]) => (
          <li key={"group-" + segment}>
            <details open>
              <summary>{checkbox(segment, child.ids)}</summary>
              {render(child)}
            </details>
          </li>
        ))}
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
        {names.groups} and {names.leaves.toLowerCase()}
      </summary>
      {selected.size > 0 && (
        <button onClick={() => update({ ...view, branches: [] })}>
          Show entire hierarchy
        </button>
      )}
      {tree.ids.size > 12 && (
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
