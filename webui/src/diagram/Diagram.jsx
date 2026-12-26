import React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow, ReactFlowProvider, BaseEdge, Background, Controls, MiniMap, MarkerType, ViewportPortal,
  useReactFlow, useNodesState, useEdgesState, getNodesBounds, getViewportForBounds,
} from "@xyflow/react";
import { toPng, toSvg } from "html-to-image";
import { replayGraph } from "./replay.js";
import { Boundaries, walkGraph, WalkNode, WalkLabels } from "./Walk.jsx";
import { nodeTypes as baseTypes, Cb, ENV, SEVC } from "./nodes.jsx";
import { layoutLR, assignCols, colOfNode, sizeOf, COLNAMES } from "./layout.js";

const nodeTypes = {...baseTypes,walk:WalkNode};
const EC = { attachment: "#0f766e", dependency: "#2563eb", crossTenant:"#7c3aed", peering: "#6556d9", bypass: "#dc2626", public: "#ef4444", pe: "#0891b2", egress: "#0f766e", direct: "#ea580c",
  nvalink: "#0f766e", onprem: "#475569", removed: "#9ca3af", added: "#16a34a", contains: "#64748b" };
const DASH = { attachment: "7 3", dependency: "2 3", pe: "2 5", egress: "7 5", direct: "7 5", removed: "6 5", nvalink: "2 4" };
const ARROW = new Set(["public", "egress", "direct"]);

function flag(classes, c) { return (" " + (classes || "") + " ").includes(" " + c + " "); }

// Keep cross-column layer paths above the hub cards and below the headings.
function LayerEdge({sourceX:x,sourceY:y,targetX:a,targetY:b,style,markerStart,markerEnd,data,interactionWidth}) {
  const offset = data.kind==="public" ? 0 : data.kind==="direct" ? 5 : 10;
  const path = "M"+x+","+y+" H"+(x+21+offset)+" V"+(Math.min(0,y,b)-20-offset)+" H"+(a-23-offset)+" V"+b+" H"+a;
  return <BaseEdge path={path} style={style} markerStart={markerStart} markerEnd={markerEnd} interactionWidth={interactionWidth}/>;
}
const edgeTypes = { layer:LayerEdge };

export function convert(g, opts = {}) {
  const networkMap = opts.networkMap;
  const nodes = g.nodes.map((n) => {
    const d = { ...n.data, faded: flag(n.classes, "faded"), changed: flag(n.classes, "changed") };
    if (networkMap) Object.assign(d, opts.units);
    const k = d.kind === "sub" && d.faded ? "external" : d.kind;
    const [w, h] = sizeOf(d.kind);
    return { id: d.id, type: nodeTypes[k] ? k : "external", data: d, position: { x: 0, y: 0 }, width: w, height: h,
      domAttributes: d.phase ? {"data-phase":d.phase} : undefined,
      style: { width: w, height: h }, draggable: d.phase!=="gone", connectable: false,
      ...(d.phase==="gone" ? {selectable:false,focusable:false} : {}) };
  });
  assignCols(nodes);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = [];
  g.edges.forEach((e) => {
    const d = e.data;
    const a = byId.get(d.source), b = byId.get(d.target);
    if (!a || !b) return;
    const ca = colOfNode(a), cb = colOfNode(b);
    const swap = ca > cb;
    const same = ca === cb;
    const kind = d.kind;
    let color = EC[kind] || "#94a3b8";
    if (kind === "public" && d.rating) color = SEVC[d.rating] || color;
    if (flag(e.classes, "xt")) color = EC.crossTenant;
    if (flag(e.classes, "bad")) color = "#dc2626";
    if(d.phase)color=({new:"#008764",changed:"#ba7200",gone:"#b84d63"})[d.phase];
    const faded = flag(e.classes, "faded");
    const width = d.phase ? 2.8 : kind === "contains" ? 1.6 : kind === "public" || kind === "direct" ? 1.4 :
      Math.min(6, 1.6 + Math.log2(d.count || 1) * 0.8) + (kind === "bypass" ? 1 : 0);
    const fromInternet = kind === "public" || kind === "direct";
    const dash = d.phase==="gone" ? "6 5" : flag(e.classes, "xt") || flag(e.classes, "bad") ? "8 5" : DASH[kind];
    const marker = ARROW.has(kind) ? { type: MarkerType.ArrowClosed, color, width: 16, height: 16 } : undefined;
    edges.push({
      id: d.id, className:d.phase?"ct-edge-"+d.phase:undefined, source: swap ? d.target : d.source, target: swap ? d.source : d.target,
      sourceHandle: same ? "rs" : "r", targetHandle: same ? "rt" : "l",
      // Same routing as netmap: stepped lines; Internet lines turn right next to the Internet box.
      type: !networkMap && ["public","egress","direct"].includes(kind) && Math.abs(ca-cb)>1 ? "layer" : same ? "default" : "smoothstep",
      data: { raw: d, kind, color, width, faded },
      ariaLabel: d.label || "Group membership",
      // Peering lines carry their subscription count ("n") as in netmap.
      label: !networkMap || kind === "contains" ? undefined : d.label || undefined,
      labelStyle: { fontSize: 10, fill: "#334155", fontWeight: 600 },
      labelBgStyle: { fill: "#fff", fillOpacity: 0.9 }, labelBgPadding: [3, 1], labelBgBorderRadius: 3,
      markerEnd: !swap ? marker : undefined, markerStart: swap ? marker : undefined,
      style: { stroke: color, strokeWidth: width, strokeDasharray: dash, opacity: faded ? 0.4 : fromInternet ? 0.45 : 0.9 },
      // Internet lines turn right next to the Internet box, so their vertical trunk runs in the empty gap, not through hubs
      pathOptions: same ? undefined : { borderRadius: 10, offset: 14, stepPosition: fromInternet ? 0.03 : 0.5 },
      interactionWidth: 14, zIndex: 0,
    });
  });
  const pos = layoutLR(nodes, g.edges.filter((e) => byId.has(e.data.source) && byId.has(e.data.target)));
  nodes.forEach((n) => (n.position = pos[n.id] || { x: 0, y: 0 }));
  return { nodes, edges };
}

function ColumnHeads({ nodes, headings }) {
  const cols = useMemo(() => {
    const used = new Map();
    let minY = Infinity;
    nodes.forEach((n) => { const c = colOfNode(n), prior = used.get(c); if (!prior || n.width > prior.width) used.set(c, n); minY = Math.min(minY, n.position.y); });
    return { used, minY: isFinite(minY) ? minY : 0 };
  }, [nodes]);
  return (
    <ViewportPortal>
      {(headings || COLNAMES).map((t, i) => cols.used.has(i) && (
        <div key={i} className="nm-colhead" title={t} style={{width:cols.used.get(i).width, transform: `translate(${cols.used.get(i).position.x}px, ${cols.minY - 46}px)` }}>{t || COLNAMES[i]}</div>
      ))}
    </ViewportPortal>
  );
}

function Inner({ opts, onReady }) {
  const rf = useReactFlow();
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [hover, setHover] = useState(null);
  const [selEdge, setSelEdge] = useState(null);
  // Selection is a path down the tree (e.g. hub → spoke group → environment → subscription). Clicking a box below the current one extends
  // the path; clicking a box already on the path unselects it and everything below it; any other box starts a new path.
  const [pins, setPinsState] = useState([]);
  const [changesOnly, setChangesOnly] = useState(false);  // comparing snapshots: fade what did not change
  const [changeHubs, setChangeHubs] = useState([]);       // hubs used by the changed subscriptions
  const pinsRef = useRef([]);
  const setPins = (p) => { pinsRef.current = p; setPinsState(p); };
  const markSelected = (id) => setNodes((ns) => ns.map((x) => (!!x.selected === (x.id === id) ? x : { ...x, selected: x.id === id })));

  // tree structure: parent (data.up), children, hub links (peering / NVA lines), all neighbours
  const tree = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const up = new Map(), kids = new Map(), hubsOf = new Map(), hubKids = new Map(), nb = new Map();
    const push = (m, k, v) => (m.get(k) || m.set(k, new Set()).get(k)).add(v);
    nodes.forEach((n) => { const u = n.data.up; if (u && byId.has(u) && u !== n.id) { up.set(n.id, u); push(kids, u, n.id); } });
    edges.forEach((e) => {
      const a = e.source, b = e.target;
      push(nb, a, b); push(nb, b, a);
      if (["peering","attachment","dependency","added","removed","nvalink"].includes(e.data.kind)) {
        if (byId.get(a)?.data.kind === "hub") { push(hubsOf, b, a); push(hubKids, a, b); }
        if (byId.get(b)?.data.kind === "hub") { push(hubsOf, a, b); push(hubKids, b, a); }
      }
    });
    return { byId, up, kids, hubsOf, hubKids, nb };
  }, [nodes, edges]);
  // hubs that matter for one box: its own subscriptions' hubs (group boxes list them; subscriptions/VNets name theirs)
  const hubsFor = useCallback((id) => {
    const d = tree.byId.get(id)?.data;
    if (!d) return [];
    if (d.kind === "hub") return [id];
    const hs = d.hubs || (d.hub ? ["hub:" + d.hub] : [...(tree.hubsOf.get(id) || [])]);
    return hs.filter((h) => tree.byId.has(h));
  }, [tree]);
  // the path up the tree (parents only) plus the hubs of the box itself, so deeper selections narrow the hubs too
  const ancestors = useCallback((id) => {
    const out = new Set();
    for (let cur = tree.up.get(id); cur && !out.has(cur); cur = tree.up.get(cur)) out.add(cur);
    hubsFor(id).forEach((h) => {
      out.add(h);
      (tree.nb.get(h) || []).forEach((x) => { if (tree.byId.get(x)?.data.kind === "nva") out.add(x); });
    });
    return out;
  }, [tree, hubsFor]);
  const descendants = useCallback((id) => {
    const out = new Set();
    const start = [...(tree.kids.get(id) || [])];
    if (tree.byId.get(id)?.data.kind === "hub") start.push(...(tree.hubKids.get(id) || []));
    const st = start;
    while (st.length) {
      const x = st.pop();
      if (out.has(x) || x === id) continue;
      out.add(x);
      (tree.kids.get(x) || []).forEach((k) => st.push(k));
    }
    return out;
  }, [tree]);

  // What is lit: the focused box, its path up (parents + hubs), its whole expanded subtree, and whatever touches that subtree
  // (Internet, private endpoints, bypass partners). Hover previews the same thing for the box under the mouse.
  const ancestorsRef = useRef(ancestors);
  ancestorsRef.current = ancestors;
  const selEdgeObj = useMemo(() => (selEdge ? edges.find((e) => e.id === selEdge) : null), [edges, selEdge]);
  const focus = hover ? { last: hover, chain: [hover] } : pins.length ? { last: pins[pins.length - 1], chain: pins } : null;
  const lit = useMemo(() => {
    if (!focus) return selEdgeObj ? { all: new Set([selEdgeObj.source, selEdgeObj.target]), core: new Set(), spread: new Set() } : null;
    const spread = new Set([focus.last, ...descendants(focus.last)]);
    const core = new Set([...focus.chain, ...spread, ...ancestors(focus.last)]);
    const all = new Set(core);
    spread.forEach((x) => (tree.nb.get(x) || []).forEach((y) => all.add(y)));
    return { all, core, spread };
  }, [focus?.last, focus?.chain.join(","), selEdgeObj, tree, ancestors, descendants]); // eslint-disable-line react-hooks/exhaustive-deps
  // changed boxes (Δ > 0), the path down to them and their hubs; everything else fades
  const changeLit = useMemo(() => {
    if (!changesOnly) return null;
    const changed = nodes.filter((n) => n.data.delta > 0 || n.data.changed);
    const keep = new Set();
    changed.forEach((n) => {
      keep.add(n.id);
      for (let cur = tree.up.get(n.id); cur; cur = tree.up.get(cur)) keep.add(cur);
    });
    changeHubs.forEach((h) => { if (tree.byId.has(h)) keep.add(h); });
    edges.forEach((e) => { if (e.data.kind === "added" || e.data.kind === "removed") { keep.add(e.source); keep.add(e.target); } });
    return { keep, changed: new Set(changed.map((n) => n.id)) };
  }, [changesOnly, changeHubs, nodes, edges, tree]);
  const viewNodes = useMemo(() => {
    if (!lit) return changeLit ? nodes.map((n) => (changeLit.keep.has(n.id) ? n : { ...n, className: "unchanged" })) : nodes;
    const chain = new Set(pins);
    const cur = pins[pins.length - 1];
    return nodes.map((n) => {
      if (!lit.all.has(n.id)) return { ...n, className: "dim" };
      if (n.id === cur) return { ...n, className: "pinned current" };
      if (chain.has(n.id)) return { ...n, className: "pinned" };
      return n;
    });
  }, [nodes, lit, pins, changeLit]);
  const viewEdges = useMemo(() => {
    if (!lit && !selEdge && changeLit) {
      return edges.map((e) => {
        const on = e.data.kind === "added" || e.data.kind === "removed" || (changeLit.keep.has(e.source) && changeLit.keep.has(e.target)
          && (changeLit.changed.has(e.source) || changeLit.changed.has(e.target)));
        return on ? { ...e, zIndex: 5 } : { ...e, style: { ...e.style, opacity: 0.06 } };
      });
    }
    if (!lit && !selEdge) return edges;
    return edges.map((e) => {
      const sel = selEdge === e.id;
      const hot = !!lit && !selEdge && ((lit.core.has(e.source) && lit.core.has(e.target)) || lit.spread.has(e.source) || lit.spread.has(e.target));
      const st = { ...e.style };
      if (sel) { st.stroke = "#5946df"; st.strokeWidth = (e.data.width || 2) + 2.5; st.opacity = 1; }
      else if (hot) { st.opacity = 1; st.strokeWidth = (e.data.width || 2) + 1.2; }
      else st.opacity = 0.1;
      return { ...e, style: st, zIndex: hot || sel ? 5 : e.zIndex, animated: (hot || sel) && e.data.kind !== "contains" && edges.length < 600 };
    });
  }, [edges, lit, selEdge, changeLit]);

  const walk = opts.walk;
  const detail = useMemo(()=>walk && walkGraph(walk),[walk]);
  const activeWalk = useRef(null);
  activeWalk.current=detail;
  const returning = useRef(null);
  const walkViews = useRef(new WeakMap());
  const gestureView = useRef(null);
  const gesture = useRef(null);
  const scale = useRef(null);
  const zoomBranch = useRef(null);
  const canvas = useRef(null);
  const pending = useRef(0);
  const framed = useRef(false);
  const fitSmart = useCallback((ns, anchor, explicit=false, changes=false) => {
    if (activeWalk.current) {
      const {width,height,grid}=activeWalk.current, el=canvas.current;
      if(!el)return;
      const fit=Math.min(1.15,(el.clientWidth-48)/width,(el.clientHeight-30)/height);
      const z=Math.max(grid && !explicit?Math.min(.88,Math.max(.65,(el.clientWidth-32)/width),(el.clientWidth-24)/370):.01,fit);
      rf.setViewport({x:(el.clientWidth-width*z)/2,y:Math.max(14,(el.clientHeight-height*z)/2),zoom:z});
      return;
    }
    const list = ns || rf.getNodes();
    const el = canvas.current;
    if (!list.length || !el?.clientHeight || !el.clientWidth) return;
    framed.current = true;
    const b = getNodesBounds(list);
    // The legend floats over the canvas, as in netmap. Leave room for it instead of shrinking the canvas.
    const legendW = opts.networkMap && el.clientWidth > 650 && el.closest(".ct-with-legend") ? 240 : 0;
    const width = el.clientWidth - 76 - legendW;
    const height = el.clientHeight - 84;
    if (anchor && zoomBranch.current===anchor.id) {
      zoomBranch.current=null;
      const parent=list.find(n=>n.id===anchor.id);
      if(parent){
        const child=list.find(n=>n.data.up===parent.id);
        const end=child || parent;
        const w=end.position.x+end.width-parent.position.x;
        const zoom=Math.max(.22,Math.min(1.12,(el.clientWidth-legendW-64)/w));
        rf.setViewport({x:32-parent.position.x*zoom,y:66-parent.position.y*zoom,zoom});
        return;
      }
    }
    if (opts.networkMap) {
      // Same framing and animation as netmap, so expanding and collapsing glide instead of jumping.
      const node = anchor && list.find((n) => n.id === anchor.id);
      if (node) {
        // Bring the box the user just expanded to the top-left; its children run right and down.
        const available = el.clientWidth - legendW;
        const childRight = list.reduce((right, n) => n.data.up === node.id
          ? Math.max(right, n.position.x + n.width - node.position.x) : right, node.width);
        const z = Math.min(1, Math.max(rf.getZoom(), 0.7), Math.max(0.5, (available - 48) / childRight));
        const left = Math.max(24, Math.min(available * 0.3, 380, available - childRight * z - 24));
        rf.setViewport({ x: left - node.position.x * z, y: 70 - node.position.y * z, zoom: z }, { duration: 350 });
        return;
      }
      if (changes) {
        // "Open changes": frame the changed subscriptions.
        const W = el.clientWidth - legendW, H = el.clientHeight;
        const z = Math.max(0.35, Math.min(1, (W - 80) / (b.width + 80), (H - 120) / (b.height + 120)));
        rf.setViewport({ x: 40 - b.x * z + Math.max(0, (W - 80 - b.width * z) / 2), y: 80 - b.y * z, zoom: z }, { duration: 400 });
        return;
      }
      // Start top-left at a readable zoom (never shrink a tall tree into a tiny strip); Fit zooms out fully.
      const W = Math.max(100, el.clientWidth - legendW - 50), H = Math.max(60, el.clientHeight - 90);
      const zFit = Math.min(W / b.width, H / b.height);
      const z = explicit ? Math.min(1, zFit) : zFit >= 0.6 ? Math.min(zFit, 1) : Math.max(0.4, Math.min(0.9, W / b.width));
      rf.setViewport({ x: 24 - b.x * z, y: 70 - b.y * z, zoom: z }, { duration: 250 });
      return;
    }
    // Keep the whole tree in view as branches open. Virtualize very large inventories.
    const fit = Math.min(1, width / b.width, height / b.height);
    const z = Math.max(list.length > 350 && (!explicit || list.length > 3000) ? 0.18 : 0.001, fit);
    // In a virtualized tree, keep the branch in place when opening a card far down the page.
    if (anchor && list.length > 350 && z > fit) {
      const node = list.find(n=>n.id===anchor.id);
      if (node) {
        const view = rf.getViewport();
        const right = Math.max(node.position.x+node.width,...list.filter(x=>x.data.up===anchor.id).map(x=>x.position.x+x.width));
        const x = Math.min(view.x+(anchor.x-node.position.x)*view.zoom,el.clientWidth-34-right*view.zoom);
        rf.setViewport({...view, x,y:view.y+(anchor.y-node.position.y)*view.zoom});
        return;
      }
    }
    rf.setViewport({
      x: 20 + Math.max(0, (width - b.width*z)/2) - b.x*z,
      y: 58 - b.y*z,
      zoom: z
    });
  }, [rf, opts.networkMap]);
  useEffect(() => {
    // Frame the map once the canvas has a size. After that, resizing (splitter, legend, window)
    // keeps the user's pan and zoom on the network map instead of re-fitting.
    const observer = new ResizeObserver(() => {
      // A large branch changes the pane height on entry and Back. Its layout
      // effect already positioned the camera, including any saved viewport.
      if (activeWalk.current?.grid) return;
      if (activeWalk.current || (!returning.current && (!opts.networkMap || !framed.current))) fitSmart();
    });
    observer.observe(canvas.current);
    return () => { observer.disconnect(); cancelAnimationFrame(pending.current); };
  }, [fitSmart]);

  useEffect(() => {
    onReady({
      setData: (g, o = {}) => {
        setChangesOnly(!!o.changes);
        setChangeHubs(o.changeHubs || []);
        const { nodes: n, edges: e } = convert(replayGraph(g,o.replay), opts);
        setReplaying(!!o.replay);
        setHover(null); setSelEdge(null);
        const keepPins = pinsRef.current.filter((p) => n.some((x) => x.id === p && x.data.phase!=="gone"));  // keep the selection path across reloads
        setPins(keepPins);
        n.forEach((x) => { if (x.id === keepPins[keepPins.length - 1]) x.selected = true; });
        const prev = o.anchor && rf.getNode(o.anchor);
        const anchor = prev && { id:prev.id, ...prev.position };
        setNodes(n); setEdges(e);
        cancelAnimationFrame(pending.current);
        // Two frames, as in netmap: React Flow measures the new boxes before the viewport moves.
        pending.current = requestAnimationFrame(() => { pending.current = requestAnimationFrame(() => {
          if (activeWalk.current) return;
          const changed = o.fitChanges ? n.filter((x) => x.data.delta > 0 && ["sub", "vnet", "entry"].includes(x.data.kind)) : [];
          if(o.replay && !anchor && !o.fitChanges && framed.current){
            // Keep the user's camera when the owner hierarchy is still in view.
            const v=rf.getViewport(), el=canvas.current;
            if(el && n.some(x=>x.data.phase!=="gone" && x.position.x*v.zoom+v.x<el.clientWidth &&
              (x.position.x+x.width)*v.zoom+v.x>0 && x.position.y*v.zoom+v.y<el.clientHeight &&
              (x.position.y+x.height)*v.zoom+v.y>0))return;
          }
          fitSmart(changed.length ? changed : n, anchor, false, changed.length > 0);
        }); });
        return n.length;
      },
      fit: () => fitSmart(undefined,undefined,true),
      has: (id) => !!rf.getNode(id),
      focus: (id) => {
        const n = rf.getNode(id);
        if (!n) return false;
        setPins([id]); setSelEdge(null); markSelected(id);
        rf.setCenter(n.position.x + (n.width || 200) / 2, n.position.y + (n.height || 40) / 2, { zoom: Math.max(rf.getZoom(), 0.95), duration: 400 });
        return true;
      },
      select: (id) => {  // from the side panel / tables: keep the path if the box sits below it, else start a new one
        const p = pinsRef.current;
        if (p[p.length - 1] === id) return;
        setPins(p.length && ancestorsRef.current(id).has(p[p.length - 1]) ? [...p, id] : [id]);
        setSelEdge(null); markSelected(id);
      },
      clear: () => { setPins([]); setSelEdge(null); markSelected(null); },
      exportImage: async (fmt) => {
        printAll(true);
        try {
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const ns = rf.getNodes();
        const b = getNodesBounds(ns);
        const pad = 60;
        const w = Math.min(9000, Math.ceil(b.width + pad * 2)), h = Math.min(9000, Math.ceil(b.height + pad * 2 + 60));
        const vp = getViewportForBounds(b, w, h, 0.00001, 1.5, 0.04);
        const el = document.querySelector(".nm-flow .react-flow__viewport");
        const o = { skipFonts:true, backgroundColor: "#ffffff", width: w, height: h, pixelRatio: fmt === "png" ? 1.5 : 1,
          style: { width: w + "px", height: h + "px", transform: `translate(${vp.x}px, ${vp.y + 30}px) scale(${vp.zoom})` } };
        return { data: fmt === "png" ? await toPng(el, o) : await toSvg(el, o), width: w, height: h };
        } finally { printAll(false); }
      },
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [printing, printAll] = useState(false);
  const [replaying,setReplaying] = useState(false);
  const [density, setDensity] = useState("normal");
  const big = (detail?.nodes ?? nodes).length > 350 && !printing;
  React.useLayoutEffect(()=>{
    if(walk){
      if(!returning.current) returning.current=gestureView.current || rf.getViewport();
      gestureView.current=null;
      setHover(null);
      const prior=walkViews.current.get(walk.step);
      if(prior)rf.setViewport(prior);
      else fitSmart();
      if(walk.total)return ()=>walkViews.current.set(walk.step,rf.getViewport());
    }else if(returning.current){
      rf.setViewport(returning.current);
      returning.current=null;
    }
  },[walk?.step,walk?.total,fitSmart]);

  function extendWalk(v){
    const scene=activeWalk.current;
    const el=canvas.current;
    if(scene?.extend && el && (scene.height-240)*v.zoom+v.y<=el.clientHeight)
      scene.extend();
  }

  // React Flow also emits moves for fit, resize, focus and animation.
  // Only a deliberate user scale gesture may cross a hierarchy level.
  function startZoom(e,v){
    if(!e || (e.type!=="wheel" && !e.touches))return;
    const rect=canvas.current.getBoundingClientRect();
    const touch=e.touches?.length===2;
    const x=touch?(e.touches[0].clientX+e.touches[1].clientX)/2:e.clientX;
    const y=touch?(e.touches[0].clientY+e.touches[1].clientY)/2:e.clientY;
    if(!Number.isFinite(x))return;
    const px=(x-rect.left-v.x)/v.zoom,py=(y-rect.top-v.y)/v.zoom;
    const target=(detail?.nodes||nodes).find(n=>px>=n.position.x && px<=n.position.x+n.width && py>=n.position.y && py<=n.position.y+n.height);
    gesture.current={zoom:v.zoom,view:v,target,walk:walk?.step};
  }
  function endZoom(e,v){
    if(walk)extendWalk(v);
    const g=gesture.current;gesture.current=null;
    if(!g||!e||g.walk!==walk?.step)return;
    const d=g.target?.data;
    if(d?.phase==="gone")return;
    const prior=scale.current;
    const same=prior && prior.id===d?.id && prior.step===walk?.step && performance.now()-prior.time<900
      && Math.abs(g.zoom-prior.end)<.01 && Math.sign(v.zoom-g.zoom)===Math.sign(prior.end-prior.start);
    const start=same?prior.start:g.zoom;
    scale.current={id:d?.id,step:walk?.step,start,end:v.zoom,time:performance.now()};
    if(v.zoom<start*.78){
      scale.current=null;
      if(walk){ if(!detail.grid || d?.grid)walk.back(); }
      else if(d){
        const parent=d.is_open?d:tree.byId.get(d.up)?.data;
        if(parent?.is_open){ zoomBranch.current=parent.id; opts.onExpand?.(parent); }
      }
    } else if(d && (v.zoom>start*1.22 || (v.zoom>=2.49 && v.zoom>g.zoom))){
      scale.current=null;
      if(walk){ if(!detail.grid || start>=.9)d.visit?.(); }
      else if(opts.onDrill){
        if(d.is_open && !(opts.networkMap && d.kind==="sub")){
          const child=nodes.find(n=>n.data.up===d.id);
          if(child)rf.setCenter(child.position.x+child.width/2,child.position.y+child.height/2,{zoom:1,duration:240});
        }else {
          zoomBranch.current= !d.is_open && ["cluster","app","envg","sub"].includes(d.kind) && !(opts.networkMap && d.kind==="sub") ? d.id : null;
          gestureView.current=g.view;
          opts.onDrill(d);
          requestAnimationFrame(()=>{gestureView.current=null;});
        }
      }
    }
  }
  return (
    <ReactFlow
      ref={canvas} className={"nm-flow nm-" + (printing ? "normal" : density) + (replaying ? " nm-replaying" : "")}
      panOnScroll={!!detail?.grid} zoomOnScroll={!detail?.grid}
      onMoveStart={startZoom} onMoveEnd={endZoom}
      onMove={(_, { zoom }) => setDensity(zoom < .55 ? "overview" : zoom > 1.2 ? "detail" : "normal")}
      nodes={detail?.nodes ?? viewNodes} edges={detail?.edges ?? viewEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      onNodesChange={detail ? undefined : onNodesChange} onEdgesChange={detail ? undefined : onEdgesChange}
      nodesConnectable={false} elementsSelectable minZoom={0.001} maxZoom={2.5}
      onlyRenderVisibleElements={big} proOptions={{ hideAttribution: true }}
      onNodeClick={(e, n) => {
        if(walk || n.data.phase==="gone")return;
        setSelEdge(null);
        const p = pinsRef.current;
        const i = p.indexOf(n.id);
        let next;
        if (i >= 0) next = p.slice(0, i);                                   // on the path: unselect it and everything below
        else if (p.length && ancestors(n.id).has(p[p.length - 1])) next = [...p, n.id];  // below the current box: go deeper
        else next = [n.id];                                                  // elsewhere: new selection
        setPins(next);
        const cur = next[next.length - 1];
        requestAnimationFrame(() => markSelected(cur || null));
        if (cur) opts.onNodeClick && opts.onNodeClick(tree.byId.get(cur).data);
        else opts.onDeselect && opts.onDeselect();
      }}
      zoomOnDoubleClick={false} onNodeDoubleClick={(e, n) => !walk && n.data.phase!=="gone" && opts.onNodeDoubleClick && opts.onNodeDoubleClick(n.data)}
      onNodeContextMenu={(e, n) => { if(walk || n.data.phase==="gone")return; e.preventDefault(); opts.onNodeContext && opts.onNodeContext(n.data); }}
      onEdgeClick={(e, ed) => {
        if(walk || ed.data.raw.phase==="gone")return;
        setPins([]); requestAnimationFrame(() => markSelected(null));
        if (selEdge === ed.id) { setSelEdge(null); opts.onDeselect && opts.onDeselect(); }  // second click: deselect
        else { setSelEdge(ed.id); opts.onEdgeClick && opts.onEdgeClick(ed.data.raw); }
      }}
      onPaneClick={() => {
        if(walk)return;
        const had = pinsRef.current.length || selEdge;
        setSelEdge(null); setPins([]); markSelected(null);
        if (had && opts.onDeselect) opts.onDeselect();
        opts.onPaneClick && opts.onPaneClick();
      }}
      onNodeMouseEnter={(e, n) => { if(walk)return; setHover(n.id); opts.onHover && opts.onHover(n.data, e, "node"); }}
      onNodeMouseLeave={() => { setHover(null); opts.onHoverEnd && opts.onHoverEnd(); }}
      onEdgeMouseEnter={(e, ed) => opts.onHover && opts.onHover(ed.data.raw, e, "edge")}
      onEdgeMouseLeave={() => opts.onHoverEnd && opts.onHoverEnd()}
      onMouseMove={(e) => opts.onMove && opts.onMove(e)}
    >
      {detail?<WalkLabels graph={detail}/>:<>
        <Boundaries nodes={nodes} account={opts.boundary}/>
        <ColumnHeads nodes={nodes} headings={opts.headings} />
      </>}
      <Background gap={24} size={1.2} color="#dbe3ee" />
      <Controls onFitView={() => fitSmart(undefined,undefined,true)} showInteractive={false} position={detail?.grid?"top-right":"bottom-right"}
        orientation={opts.networkMap && !walk ? "horizontal" : "vertical"} />
      {(!walk || detail.grid) && <MiniMap pannable zoomable position={walk?"top-left":"bottom-left"} nodeStrokeWidth={2} style={{ width: 130, height: 90 }}
        nodeColor={(n) => (n.id==="focus" ? "#38318c" : n.type === "hub" ? "#4338aa" : n.type === "internet" ? "#b91c1c" : ENV[n.data.env] || "#cbd5e1")} />}
    </ReactFlow>
  );
}

export default function Diagram({ opts, onReady }) {
  return (
    <Cb.Provider value={{ onDrill:opts.onDrill, onExpand: opts.onExpand, onToggle: opts.onToggle, onEnv: opts.onEnv }}>
      <ReactFlowProvider><Inner opts={opts} onReady={onReady} /></ReactFlowProvider>
    </Cb.Provider>
  );
}

export { EC, DASH, ARROW, ENV, SEVC };
