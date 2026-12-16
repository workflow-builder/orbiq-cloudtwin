import React from "react";
import type { Resource, View } from "./model";

type Branch = {
  children: Map<string, Branch>;
  paths: Set<string>;
  names: Set<string>;
};
const branch = (): Branch => ({
  children: new Map(),
  paths: new Set(),
  names: new Set(),
});

// A parent checkbox applies to its descendants. Use full paths for exact
// matching so similarly named branches stay independent.
export function ScopeTree({
  resources,
  view,
  update,
}: {
  resources: Resource[];
  view: View;
  update: (v: View) => void;
}) {
  const tree = React.useMemo(() => {
    const tree = branch();
    for (const row of resources) {
      if (!row.management) continue;
      let node = tree;
      for (const segment of row.management.split(" / ")) {
        let child = node.children.get(segment);
        if (!child) {
          child = branch();
          node.children.set(segment, child);
        }
        node = child;
        node.paths.add(row.management);
      }
      if (row.subscription) node.names.add(row.subscription);
    }
    return tree;
  }, [resources]);
  if (!tree.children.size) return null;
  function checkbox(
    label: string,
    key: "management" | "subscription",
    items: string[],
  ) {
    const values = view.filters[key] ?? [];
    const count = items.filter((v) => values.includes(v)).length;
    const all = count === items.length;
    return (
      <label>
        <input
          type="checkbox"
          checked={all}
          ref={(el) => {
            if (el) el.indeterminate = count > 0 && !all;
          }}
          onChange={() => {
            const next = new Set(values);
            for (const id of items) {
              if (all) next.delete(id);
              else next.add(id);
            }
            update({
              ...view,
              filters: { ...view.filters, [key]: Array.from(next) },
            });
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
          <li key={segment}>
            <details open>
              <summary>
                {checkbox(segment, "management", [...child.paths])}
              </summary>
              {render(child)}
            </details>
          </li>
        ))}
        {Array.from(node.names, (name) => (
          <li key={"sub-" + name}>{checkbox(name, "subscription", [name])}</li>
        ))}
      </ul>
    );
  }
  return (
    <details open className="ct-tree">
      <summary>
        {resources.some((r) => r.subscription)
          ? "Management groups and subscriptions"
          : "Groups"}
      </summary>
      <p>
        Select a parent to include its descendants. An empty selection includes
        all groups.
      </p>
      {render(tree)}
    </details>
  );
}
