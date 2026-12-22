import React from "react";
import { Boxes, Database, Folder, HardDrive, Network, Route, Server, Globe, Cloud } from "lucide-react";
import { createContext, memo, useContext } from "react";
import { Handle, Position } from "@xyflow/react";

export const ENV = { Production: "#5946df", Staging: "#0d9488", prd: "#5946df", pprd: "#7c3aed", test: "#0d9488", dev: "#16a34a", dit: "#15803d", sbx: "#9ca3af", lab: "#a8a29e", decom: "#6b7280", unknown: "#cbd5e1" };
export const SEVC = { Critical: "#c00000", High: "#b54708", Medium: "#88620c", Low: "#25629a" };
export const Cb = createContext({});

// Invisible handles: left in, right out, plus right-side in/out for links inside one column.
function Handles() {
  return (
    <>
      <Handle type="target" position={Position.Left} id="l" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="rs" isConnectable={false} />
      <Handle type="target" position={Position.Right} id="rt" isConnectable={false} />
    </>
  );
}
// Buttons inside a node must not start a drag/pan, otherwise the click is swallowed.
function Btn({ onClick, title, className = "", children }) {
  return (
    <button type="button" title={title} className={"nm-btn nodrag nopan " + className}
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onClick && onClick(e); }}>
      {children}
    </button>
  );
}
const Sev = ({ v }) => (v ? <span className="nm-sev" style={{ background: SEVC[v] }}>{v}</span> : null);
const cls = (d, base) => [base, d.faded && "faded", d.changed && "changed", d.sev && "sev", d.is_open && "open"].filter(Boolean).join(" ");
const border = (d) => (d.sev ? { borderColor: SEVC[d.sev] } : {});

function Flags({ d }) {
  return (
    <div className="nm-flags">
      {d.delta > 0 && <span className="nm-flag delta" title="Changes since the compared snapshot (see the Drift tab)">Δ {d.delta}</span>}
      {d.n_exp > 0 && <span className={"nm-flag exp-" + d.exp} title="Internet-facing items (configured exposure)">⚠ {d.n_exp} exposed</span>}
      {d.n_bypass > 0 && <span className="nm-flag bypass" title="Spoke-to-spoke peerings inside this group (bypass the hub firewall)">⇄ {d.n_bypass} bypass</span>}
      {d.egressTotals && <span className="nm-flag egress" title={d.egressTotals}>Egress</span>}
      {d.gatewayCount > 0 && <span className="nm-flag gateway" title="Gateway records">{d.gatewayCount} GW</span>}
      {d.n_pe_in > 0 && <span className="nm-flag pe" title="Recorded private endpoints">⋯ {d.n_pe_in} PE</span>}
    </div>
  );
}
function EnvDots({ envs }) {
  return Object.entries(envs || {}).map(([e, n]) => (
    <span key={e} className="envc"><i style={{ background: ENV[e] || ENV.unknown }} />{e} {n}</span>
  ));
}

export const HubNode = memo(({ data: d }) => (
  <div className={"nm-hub" + (d.readable ? "" : " inferred") + (d.changed ? " changed" : "")}>
    <Handles />
    <div className="nm-hub-h"><span className="ic">◆</span><b title={d.label}>{d.label}</b></div>
    <div className="nm-hub-m">
      <span>{String(d.family || "").replace(/ \(.*\)/, "")}</span><span>{d.region}</span>{!d.readable && <span className="tag">inferred</span>}
    </div>
    <div className="nm-hub-f"><b>{d.count}</b> {d.n_spokes != null ? "spokes in scope · "+d.n_spokes+" total" : d.unit || "connections"}</div>
  </div>
));

export const ClusterNode = memo(({ data: d }) => {
  const cb = useContext(Cb);
  return (
    <div className={cls(d, "nm-card nm-cluster")} style={border(d)}>
      <Handles />
      <div className="bar" style={{ background: "#4338aa" }} />
      <div className="body">
        <div className="t" title={d.label}>{d.label}</div>
        <div className="meta"><span className="cnt">{d.count} {d.unit || d.ownerUnit || "subs"}</span><span>{d.n_apps} {d.unit ? "types" : "apps"}</span>{d.n_hubs > 1 && <span>{d.n_hubs} hubs</span>}</div>
        <div className="meta" title={d.location}>{d.location || <EnvDots envs={d.envs} />}</div>
      </div>
      <div className="side">
        <Sev v={d.sev} />
        {d.expandable !== false && <Btn onClick={() => cb.onExpand && cb.onExpand(d)} title={d.is_open ? "Collapse this group" : "Expand group"}>
          {d.is_open ? "◂ Collapse" : "Expand ▸"}
        </Btn>}
      </div>
      <Flags d={d} />
    </div>
  );
});

export const EnvNode = memo(({ data: d }) => {
  const cb = useContext(Cb);
  return (
    <div className={cls(d, "nm-card nm-envg")} style={border(d)}>
      <Handles />
      <div className="bar" style={{ background: ENV[d.env] || ENV.unknown }} />
      <div className="body">
        <div className="t"><span className="envname" style={{ color: d.env==="unknown" ? "#526178" : ENV[d.env] || "#475569" }}>{String(d.label).toUpperCase()}</span></div>
        <div className="meta"><span className="cnt">{d.count} {d.unit || d.ownerUnit || "subs"}</span><span>{d.n_apps} {d.unit ? "types" : "apps"}</span></div>
      </div>
      <div className="side">
        <Sev v={d.sev} />
        <Btn onClick={() => cb.onExpand && cb.onExpand(d)} title={d.is_open ? "Collapse" : `Show the ${d.label} resources`}>
          {d.is_open ? "◂" : "Expand ▸"}
        </Btn>
      </div>
      <Flags d={d} />
    </div>
  );
});

export const AppNode = memo(({ data: d }) => {
  const cb = useContext(Cb);
  return (
    <div className={cls(d, "nm-card nm-app")} style={border(d)}>
      <Handles />
      <div className="bar" style={{ background: ENV[d.env] || ENV.unknown }} />
      <div className="body">
        <div className="t" title={d.info}>{d.label}</div>
        <div className="meta"><span className="cnt">{d.count} {d.unit || d.ownerUnit || "subs"}</span><span>related</span></div>
      </div>
      <div className="side">
        <Sev v={d.sev} />
        <Btn onClick={() => cb.onExpand && cb.onExpand(d)} title={d.is_open ? "Hide its subscriptions" : "Show its subscriptions"}>
          {d.is_open ? "◂" : "Expand ▸"}
        </Btn>
      </div>
      <Flags d={d} />
    </div>
  );
});

export const SubNode = memo(({ data: d }) => {
  const cb = useContext(Cb);
  // Network map cards (built by the server like netmap) carry VNet counts; inventory cards carry items.
  const net = d.column == null && !d.faded;
  return (
    <div className={cls(d, "nm-card nm-sub")} style={border(d)}>
      <Handles />
      {!net && <Flags d={{...d, delta:0}} />}
      <i className="dot" style={{ background: ENV[d.env] || ENV.unknown }} />
      <div className="body">
        <div className="t" title={d.label}>{d.label}</div>
        <div className="meta">
          <span>{d.location || d.env}</span>
          {d.count > 0 && <span>{net ? `${d.count} ${d.count > 1 ? d.networkPlural || "VNets" : d.networkName || "VNet"}` : `${d.count} items`}</span>}
          {d.n_findings > 0 && <span>{d.n_findings} {d.n_findings===1?"finding":"findings"}</span>}
          {net && d.n_exp > 0 && <span className={"exptxt exp-" + d.exp} title="Internet-facing items (configured exposure)">⚠ {d.n_exp}</span>}
          {d.delta > 0 && <span className="deltatxt" title="Changes since the compared snapshot">Δ {d.delta}</span>}
        </div>
      </div>
      <div className="side">
        <Sev v={d.sev} />
        <div className="nm-actions">
        {net && d.sub && cb.onDrill && <Btn title={"Explore resources in " + d.label} onClick={()=>cb.onDrill(d)}>Explore</Btn>}
        {d.expandable !== false && !d.faded && (d.count > 0 || d.n_exp > 0) && (
          <Btn onClick={() => cb.onToggle && cb.onToggle(d)} title={net ? `Show / hide ${d.networkPlural || "VNets"} and exposed services` : "Show or hide resources"}>
            {d.is_open ? "◂ Hide" : net ? `${d.networkPlural || "VNets"} ▸` : "Open ▸"}
          </Btn>
        )}
        </div>
      </div>
    </div>
  );
});

function ResourceIcon({ d }) {
  const type = d.members?.[0]?.type || "network";
  const Icon = /database|sql|rds|dynamo/i.test(type) ? Database
    : /storage|bucket|volume|s3::/i.test(type) ? HardDrive
    : /virtual.?machine|instance|compute|server/i.test(type) ? Server
    : /subnet|gateway|route/i.test(type) ? Route
    : /network|vpc|vnet/i.test(type) ? Network
    : /folder|group|project|account|subscription/i.test(type) ? Folder
    : /web|site|app service/i.test(type) ? Globe
    : /container|cluster/i.test(type) ? Boxes : Cloud;
  return <Icon className="ic" size={14} aria-hidden="true" />;
}

export const VNetNode = memo(({ data: d }) => (
  <div className={cls(d, "nm-chip nm-vnet")}>
    <Handles />
    <ResourceIcon d={d} /><span className="t" title={d.info || d.label}>{d.label}</span><span className="sub">{d.prefixes}</span>
    {d.members?.length === 1 && <span className="nm-close-label" title={d.members[0].id}>
      {[d.members[0].region, d.members[0].state].filter(v => v && v !== d.prefixes).join(" · ")}
    </span>}
  </div>
));
export const EntryNode = memo(({ data: d }) => (
  <div className="nm-chip nm-entry" style={{ borderLeftColor: SEVC[d.exp] || "#ef4444" }}>
    <Handles />
    <span className="ic">⚠</span><span className="t" title={d.info || d.label}>{d.label}</span><Sev v={d.exp} />
  </div>
));
export const InternetNode = memo(({ data: d }) => (
  <div className="nm-big nm-internet"><Handles /><Globe className="ic" size={17} aria-hidden="true" /><b>{d.label}</b></div>
));
export const OnpremNode = memo(({ data: d }) => (
  <div className="nm-big nm-onprem"><Handles /><Network className="ic" size={17} aria-hidden="true" /><b>{d.label}</b></div>
));
export const NvaNode = memo(({ data: d }) => (
  <div className="nm-chip nm-nva"><Handles /><span className="ic">⬡</span><span className="t">{d.label}</span></div>
));
export const ExternalNode = memo(({ data: d }) => (
  <div className="nm-chip nm-ext"><Handles /><span className="ic">⬚</span><span className="t" title={d.label}>{d.label}</span></div>
));
export const SiblingsNode = memo(({ data: d }) => (
  <div className="nm-chip nm-sib"><Handles /><span className="ic">⋯</span><span className="t">{d.label}</span><span className="sub">shared hub</span></div>
));

export const UnchangedNode = memo(({ data: d }) => (
  <div className="nm-chip nm-unchanged" title={d.info}>
    <Handles />
    <span className="ic">≡</span><span className="t">{d.label}</span>
  </div>
));

export const nodeTypes = {
  hub: HubNode, cluster: ClusterNode, envg: EnvNode, app: AppNode, sub: SubNode, vnet: VNetNode, entry: EntryNode, internet: InternetNode,
  onprem: OnpremNode, nva: NvaNode, external: ExternalNode, siblings: SiblingsNode, unchanged: UnchangedNode,
};
