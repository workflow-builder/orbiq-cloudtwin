// Rebuild each frame from a snapshot pair. Scrubbing backwards or skipping a
// frame must produce the same scene as playing straight through the series.
export function replayGraph(graph, frame) {
  if (!frame) return graph;
  const { previous, added, gone, partial } = frame;
  const old = new Map(previous?.nodes.map((n) => [n.data.id, n]));
  const live = new Set(graph.nodes.map((n) => n.data.id));
  const nodes = graph.nodes.map((n) => {
    const d = n.data,
      prior = old.get(d.id)?.data;
    let phase = "";
    if (!partial && previous && !prior) phase = "new";
    if (!partial && added && d.members?.length) {
      if (d.members.every((m) => gone.has(m.id))) phase = "gone";
      else if (d.members.every((m) => added.has(m.id))) phase = "new";
    }
    if (
      !phase &&
      (d.delta ||
        (prior &&
          [
            "label",
            "count",
            "role",
            "prefixes",
            "region",
            "sev",
            "exp",
            "n_exp",
            "n_findings",
            "egress",
          ].some((k) => d[k] !== prior[k])))
    )
      phase = "changed";
    return phase ? { ...n, data: { ...d, phase } } : n;
  });
  if (previous && !partial)
    for (const n of previous.nodes) {
      if (!live.has(n.data.id))
        nodes.push({ ...n, data: { ...n.data, phase: "gone" } });
    }

  // Edge serial numbers are local to a frame. Pair by actual endpoints and type.
  const key = (d) => JSON.stringify([d.kind, d.source, d.target]);
  const pair = (d) => JSON.stringify([d.source, d.target]);
  const priorLinks = new Map(previous?.edges.map((e) => [key(e.data), e.data]));
  const links = new Set(graph.edges.map((e) => key(e.data)));
  const explicit = new Set(
    graph.edges
      .filter((e) => ["removed", "added"].includes(e.data.kind))
      .map((e) => pair(e.data)),
  );
  const edges = graph.edges
    .filter((e) => !partial || !["added", "removed"].includes(e.data.kind))
    .map((e) => {
      const d = e.data,
        p = priorLinks.get(key(d));
      let phase = "";
      if (!partial && d.kind === "removed") phase = "gone";
      else if (!partial && (d.kind === "added" || (previous && !p)))
        phase = "new";
      else if (p && (d.count !== p.count || d.rating !== p.rating))
        phase = "changed";
      return phase ? { ...e, data: { ...d, phase } } : e;
    });
  if (previous && !partial)
    for (const e of previous.edges) {
      if (links.has(key(e.data)) || explicit.has(pair(e.data))) continue;
      edges.push({
        ...e,
        data: { ...e.data, id: "prior-" + e.data.id, phase: "gone" },
      });
    }
  return { nodes, edges };
}
