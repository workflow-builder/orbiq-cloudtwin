import { build } from "esbuild";
import assert from "node:assert/strict";

const { outputFiles } = await build({
  stdin: {
    contents:
      'export { topology, inventoryIndex } from "./topology"; export { layoutLR, sizeOf } from "./diagram/layout.js";',
    resolveDir: "webui/src",
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { topology, inventoryIndex, layoutLR, sizeOf } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);

function checkLayout(graph) {
  const nodes = graph.nodes.map(({ data }) => ({ id: data.id, data }));
  const pos = layoutLR(nodes, graph.edges);
  const index = new Map(nodes.map((n) => [n.id, n]));
  for (const [i, a] of nodes.entries()) {
    const { x, y } = pos[a.id];
    assert(Number.isFinite(x) && Number.isFinite(y));
    const [w, h] = sizeOf(a.data.kind);
    if (a.data.up) assert.equal(a.col, index.get(a.data.up).col + 1);
    for (const b of nodes.slice(i + 1)) {
      const at = pos[b.id],
        [bw, bh] = sizeOf(b.data.kind);
      assert(
        x + w + 60 <= at.x ||
          at.x + bw + 60 <= x ||
          y + h + 12 <= at.y ||
          at.y + bh + 12 <= y,
        a.id + " collides with " + b.id,
      );
    }
  }
}

for (const provider of ["azure", "aws", "gcp"]) {
  const paths = [
    "Root",
    "Root / North",
    "Root / South / Shared",
    "Root / North / Shared",
    Array.from({ length: 55 }, (_, i) => "Unit" + i).join(" / "),
  ];
  const rows = paths.flatMap((management, i) =>
    [0, 1, 2].map((j) => ({
      management,
      id: i + "-" + j,
      name: "Service " + i + "-" + j,
      subscription: "Store-" + i,
      environment: "Production",
      type: "Type " + i,
      category: "Group " + i,
    })),
  );
  const links = rows
    .slice(0, 3)
    .map((r) => ({ source: r.id, target: "1-0", kind: "attachment" }));
  const draw = (group, folded = new Set()) =>
    topology(
      rows,
      group,
      links,
      new Set(),
      folded,
      true,
      false,
      false,
      undefined,
      provider,
    );
  const all = draw("management");
  assert.equal(all.nodes.filter((n) => n.data.label === "Shared").length, 2);
  assert.equal(
    all.nodes.filter((n) => n.data.kind === "vnet").length,
    rows.length,
  );
  assert(all.headings.length > 55);
  for (const { data: edge } of all.edges)
    if (edge.kind === "attachment")
      assert.equal(
        all.nodes.find((n) => n.data.id === edge.target).data.column,
        2,
      );
  checkLayout(all);
  const north = all.nodes.find((n) => n.data.label === "North");
  const folded = draw("management", new Set([north.data.id]));
  assert(folded.nodes.some((n) => n.data.label === "South"));
  assert.equal(folded.nodes.filter((n) => n.data.label === "Shared").length, 1);
  checkLayout(folded);
  const byCategory = draw("category");
  assert.equal(
    byCategory.nodes.filter((n) => n.data.kind === "cluster").length,
    paths.length,
  );
  checkLayout(byCategory);
}
console.log(
  "Deep and uneven hierarchies, category completeness and node spacing passed",
);

// A collapsed scope should keep the original paths while skipping its hidden subtrees.
const large = Array.from({ length: 10000 }, (_, i) => ({
  id: String(i), name: "instance-" + i, type: "Compute", state: "Ready", region: "west",
  management: "Root / Division " + (i % 4), subscription: "Orders-prod-" + (i%20),
}));
const index = inventoryIndex(large);
const id = (value) => value;
const render = (closed, outline, tree) =>
  topology(large, "management", [], new Set(), closed, true, false, outline,
    undefined, "azure", id, index, tree);
const tree = render(new Set(), true);
const closed = new Set(tree.branches);
const visible = render(closed, false, tree);
assert.equal(visible.nodes.length, 1);
assert.equal(visible.paths.size, large.length);
assert.equal(visible.paths, tree.paths);
assert.deepEqual(visible.nodes, render(closed, false).nodes);
for (const key of visible.paths.get("9999")) closed.delete(key);
const expanded = render(closed, false, tree);
assert(expanded.nodes.some(n=>n.data.label === "instance-9999"));
assert.deepEqual(expanded.nodes, render(closed, false).nodes);
