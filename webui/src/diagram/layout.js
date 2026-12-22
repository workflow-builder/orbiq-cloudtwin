// Left-to-right tree layout.
// Columns: Internet/on-prem | hubs | spoke groups | environments | application groups | subscriptions | VNets & services | outside.
// Spoke groups are the roots; every box is top-aligned with its first child (data.up = parent id), so all columns start at
// the top. Hubs stack from the top, ordered by where the groups they serve are.
export const SIZE = {
  hub: [230, 92], cluster: [270, 66], envg: [200, 50], app: [250, 50], sub: [280, 52], vnet: [270, 34], entry: [250, 30],
  internet: [160, 64], onprem: [160, 58], nva: [170, 34], external: [250, 34], siblings: [250, 40], unchanged: [210, 30],
};
// Fixed column positions (same as netmap) so columns never shift when a branch opens. A column only moves
// right when a wider card in the previous column would otherwise overlap it.
export const COLX = [0, 290, 610, 950, 1220, 1540, 1900, 2250];
export const COLNAMES = ["Internet · on-prem", "Hubs", "Spoke groups", "Environments", "Subscriptions · app groups", "Subscriptions · VNets", "VNets · exposed services", "Outside scope · unreadable"];
const COL = { internet: 0, onprem: 0, hub: 1, nva: 1, cluster: 2, siblings: 2, envg: 3, unchanged: 4, app: 4, sub: 5, vnet: 6, entry: 6 };
export const colOf = (kind) => COL[kind] ?? 7;
// A box's column follows its parent: subscriptions directly under an environment share the application-group column
// (so a column fills from the top), members of an application group go one column further, VNets/services one beyond that.
export const colOfNode = (n) => n.col ?? (n.data.kind === "sub" && n.data.faded ? 7 : colOf(n.data.kind));
export function assignCols(nodes) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const col = (n, depth = 0) => {
    if (n.col != null) return n.col;
    const d = n.data;
    // Network and inventory views place their own columns.
    if (d.column != null) return (n.col = d.column);
    let c = d.kind === "sub" && d.faded ? 7 : colOf(d.kind);
    const up = d.up && byId.get(d.up);
    if (up && !d.faded && depth < 8 && ["sub", "app", "vnet", "entry", "unchanged"].includes(d.kind)) {
      const pc = col(up, depth + 1);
      if (pc >= 2 && pc < 6) c = pc + 1;
    }
    return (n.col = Math.min(c, 7));
  };
  nodes.forEach((n) => col(n));
  return nodes;
}
export const sizeOf = (kind) => SIZE[kind] || [240, 34];
const SEV = { Critical: 4, High: 3, Medium: 2, Low: 1 };
const ENVR = ["prd", "pprd", "test", "dev", "sbx", "lab", "decom", "unknown"];
const GAP = { cluster: 22, siblings: 18, envg: 14, unchanged: 8, app: 10, sub: 8, vnet: 6, entry: 6 };
const lab = (n) => String(n.data.label || "");
const risk = (n) => (SEV[n.data.sev] || 0) * 10 + (SEV[n.data.exp] || 0);

export function layoutLR(nodes, edges) {
  assignCols(nodes);
  // Fixed netmap column positions; only push a column right if the widest card before it would overlap.
  const inventory = nodes.some((n) => n.data.column != null);
  const widths = new Map();
  for (const n of nodes) {
    const c = colOfNode(n);
    widths.set(c, Math.max(widths.get(c) || 0, sizeOf(n.data.kind)[0]));
  }
  const xOf = new Map();
  let left = 0;
  for (const c of [...widths.keys()].sort((a,b) => a-b)) {
    const x = inventory ? left : Math.max(COLX[c] ?? left, left);
    xOf.set(c, x);
    left = x + widths.get(c) + (inventory ? 86 : 40);
  }
  // Hubs and Internet keep their columns even when the first frame has none of them.
  if (!xOf.has(0)) xOf.set(0, COLX[0]);
  if (!xOf.has(1)) xOf.set(1, COLX[1]);
  const pos = {};
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = {};
  const hasParent = new Set();
  nodes.forEach((n) => {
    const up = n.data.up;
    if (up && byId.has(up) && colOfNode(n) > colOfNode(byId.get(up)) && colOfNode(byId.get(up)) >= 2) {
      (kids[up] ??= []).push(n); hasParent.add(n.id);
    }
  });
  const order = (a, b) => {
    if (a.data.kind === "envg" && b.data.kind === "envg") return ENVR.indexOf(a.data.env) - ENVR.indexOf(b.data.env);
    return (a.data.kind === b.data.kind ? 0 : a.data.kind === "vnet" ? -1 : b.data.kind === "vnet" ? 1 : 0) ||
      (b.data.kind === "app") - (a.data.kind === "app") || risk(b) - risk(a) || lab(a).localeCompare(lab(b));
  };
  Object.values(kids).forEach((l) => l.sort(order));
  const gapOf = (n) => Math.max(kids[n.id] ? 18 : inventory ? 14 : 0, GAP[n.data.kind] ?? 10);
  const memo = {};
  const kidsH = (n) => { const ks = kids[n.id] || []; return ks.reduce((t, k) => t + measure(k) + gapOf(k), 0) - (ks.length ? gapOf(ks[ks.length - 1]) : 0); };
  const measure = (n) => (memo[n.id] ??= Math.max(sizeOf(n.data.kind)[1], kidsH(n) + (kids[n.id] ? 16 : 0)));
  const place = (n, y) => {
    const H = measure(n);
    let cy = y + 8;
    (kids[n.id] || []).forEach((k) => { place(k, cy); cy += measure(k) + gapOf(k); });
    pos[n.id] = { x: xOf.get(colOfNode(n)), y };
    return H;
  };

  // roots (spoke groups etc.), ordered by their main hub so links to the hub column cross as little as possible
  const hubs = nodes.filter((n) => n.data.kind === "hub")
    .sort((a, b) => String(a.data.family).localeCompare(String(b.data.family)) || lab(a).localeCompare(lab(b)));
  const hubRank = new Map(hubs.map((h, i) => [h.data.hub, i]));
  const roots = nodes.filter((n) => !hasParent.has(n.id) && colOfNode(n) >= 2 && (n.data.column != null || colOfNode(n) <= 6))
    .sort((a, b) => (hubRank.get(a.data.hub) ?? 99) - (hubRank.get(b.data.hub) ?? 99) || (b.data.kind === "cluster") - (a.data.kind === "cluster") ||
      (b.data.count || 0) - (a.data.count || 0) || lab(a).localeCompare(lab(b)));
  let y = 0;
  roots.forEach((r) => { y += place(r, y) + gapOf(r); });

  // hubs (with their NVAs underneath) level with the weighted centre of the groups that peer to them
  const nvaOf = {};
  edges.forEach((e) => { if (e.data.kind === "nvalink" && byId.has(e.data.target)) (nvaOf[e.data.source] ??= []).push(byId.get(e.data.target)); });
  const centre = (id) => (pos[id] ? pos[id].y + sizeOf(byId.get(id).data.kind)[1] / 2 : null);
  const want = {};
  edges.forEach((e) => {
    const d = e.data;
    if (!["peering","dependency","attachment","added","removed"].includes(d.kind)) return;
    const [h, o] = byId.get(d.target)?.data.kind === "hub" ? [d.target, d.source] : [d.source, d.target];
    const c = centre(o);
    if (c == null || byId.get(h)?.data.kind !== "hub") return;
    const w = d.count || 1;
    want[h] = want[h] || [0, 0]; want[h][0] += c * w; want[h][1] += w;
  });
  const stackH = (h) => sizeOf("hub")[1] + (nvaOf[h.id] || []).length * 42 + 10;
  let last = 0;
  hubs.map((h) => [h, want[h.id] ? want[h.id][0] / want[h.id][1] : y]).sort((a, b) => a[1] - b[1]).forEach(([h]) => {
    const top = last;
    pos[h.id] = { x: xOf.get(1), y: top };
    (nvaOf[h.id] || []).forEach((v, i) => (pos[v.id] = { x: xOf.get(1) + 30, y: top + sizeOf("hub")[1] + 12 + i * 42 }));
    last = top + stackH(h) + 30;
  });

  const nbr = {};
  edges.forEach((e) => { (nbr[e.data.source] ??= []).push(e.data.target); (nbr[e.data.target] ??= []).push(e.data.source); });
  const side = (list, x) => {
    const arr = list.map((n) => {
      const ys = (nbr[n.id] || []).map(centre).filter((v) => v != null);
      return [n, ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : y / 2];
    }).sort((a, b) => a[1] - b[1]);
    let l = -1e9;
    arr.forEach(([n, c]) => { const h = sizeOf(n.data.kind)[1]; const top = Math.max(c - h / 2, l); pos[n.id] = { x, y: top }; l = top + h + 40; });
  };
  let t0 = 0;  // Internet / on-prem: stacked from the top
  nodes.filter((n) => colOfNode(n) === 0).sort((a, b) => (colOf(a.data.kind)-colOf(b.data.kind) || Number(b.data.kind==="internet")-Number(a.data.kind==="internet"))).forEach((n) => {
    pos[n.id] = { x: xOf.get(0), y: t0 }; t0 += sizeOf(n.data.kind)[1] + 40;
  });
  side(nodes.filter((n) => !pos[n.id]), xOf.get(7) ?? left);
  return pos;
}
