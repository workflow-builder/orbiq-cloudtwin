import assert from "node:assert/strict";
import { replayGraph } from "../webui/src/diagram/replay.js";

const node = (id, count = 1) => ({ data: { id, count, members: [{ id }] } });
const edge = (id, target, kind = "dependency") => ({
  data: { id, source: "a", target, kind },
});
const previous = {
  nodes: [node("a"), node("b"), node("c")],
  edges: [edge("1", "b"), edge("2", "c")],
};
const current = {
  nodes: [node("a", 2), node("b"), node("d")],
  edges: [edge("1", "d"), edge("2", "b")],
};
const phases = (items) => items.map(({data}) => data.phase);
const result = replayGraph(current, { previous });
assert.deepEqual(phases(result.nodes), ["changed", undefined, "new", "gone"]);
assert.deepEqual(phases(result.edges), ["new", undefined, "gone"]);
assert.equal(result.edges[2].data.target, "c");
assert.equal(new Set(result.edges.map(e => e.data.id)).size, 3);
assert.deepEqual(replayGraph(current, { previous }), result);
assert.deepEqual(phases(current.nodes), [undefined, undefined, undefined]);
assert.equal(replayGraph(current), current);

const compact = {
  nodes: [node("d"), node("c")],
  edges: [edge("1", "d", "added"), edge("2", "c", "removed")],
};
const frame = { added: new Set(["d"]), gone: new Set(["c"]) };
const annotated = replayGraph(compact, frame);
assert.deepEqual(phases(annotated.nodes), ["new", "gone"]);
assert.deepEqual(phases(annotated.edges), ["new", "gone"]);
const partial = replayGraph(compact, { ...frame, partial: true });
assert.deepEqual(phases(partial.nodes), [undefined, undefined]);
assert.deepEqual(partial.edges, []);
console.log("Replay markers, link identity and incomplete coverage passed");
