import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Layers,
  Monitor,
  Network,
  RefreshCw,
  Workflow,
} from "lucide-react";
import type { Viewport } from "@xyflow/react";
import { CloudTwinBrand } from "./CloudMark";
import { MachineGraph } from "./MachineGraph";
import {
  type MachineSnapshot,
  type Expansion,
  type ProcessRow,
  type Interval,
  groups,
  byCpu,
  pct,
  memory,
  age,
  stateLabel,
  processStatus,
  executableName,
  classify,
  machineTree,
} from "./machineModel";
import "./machine.css";

const tabs = [
  "System map",
  "Agent activity",
  "CPU activity",
  "Processes",
] as const;
const icons = [Network, Workflow, Activity, Layers];
type View = (typeof tabs)[number];
const clock = (value: number) => new Date(value).toLocaleTimeString();
type Capture = (
  agents: boolean,
  signal: AbortSignal,
) => Promise<MachineSnapshot>;
export function Machine({
  capture,
  close,
}: {
  capture: Capture;
  close: () => void;
}) {
  const [snap, setSnap] = useState<MachineSnapshot>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [agents, allow] = useState(false),
    [view, setView] = useState<View>("System map");
  const [branches, setBranches] = useState<Expansion>({
    open: new Set([groups[0], groups[1]]),
    pages: {},
  });
  const [selected, select] = useState("");
  const viewport = useRef<Viewport>();
  const pending = useRef<AbortController>();
  const [night, setNight] = useState(
    () => matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setNight(scheme.matches);
    scheme.addEventListener("change", sync);
    return () => {
      scheme.removeEventListener("change", sync);
      pending.current?.abort();
    };
  }, []);
  async function read(include = agents) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    setBusy(true);
    try {
      const next = await capture(include, controller.signal);
      if (controller.signal.aborted) return;
      if (!snap) {
        // Prefer a browser with several instances. A headless server may only have services.
        const open = new Set<string>();
        const available = machineTree(next, {
          open: new Set(groups),
          pages: {},
        }).children;
        const first = available[0];
        if (first) open.add(first.id);
        if (
          available[1] &&
          first.children.length + available[1].children.length <= 9
        )
          open.add(available[1].id);
        const browser = first?.children.find((app) => app.multipleBrowsers);
        if (browser?.target) open.add(browser.target);
        setBranches({ open, pages: {} });
      }
      setSnap(next);
    } catch (e) {
      if (!controller.signal.aborted)
        setError(
          e instanceof Error ? e.message : "Could not read this computer.",
        );
    } finally {
      pending.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function consent(checked: boolean) {
    allow(checked);
    if (!checked && snap) setSnap({ ...snap, agents: undefined });
  }
  const inProgress = snap?.agents?.threads.filter((t) =>
    t.turns.some(([, end]) => end === null),
  ).length;
  const optIn = (
    <label className="mt-consent">
      <input
        type="checkbox"
        checked={agents}
        disabled={busy}
        onChange={(e) => consent(e.target.checked)}
      />{" "}
      Include Codex activity from the last five minutes
    </label>
  );
  return (
    <section
      aria-label="This computer"
      className={"ct-console mt-machine" + (night ? " ct-night" : "")}
    >
      <header>
        <CloudTwinBrand />
        <button type="button" onClick={close}>
          <ArrowLeft /> Connector
        </button>
        <span className="mt-system">
          <Monitor /> This computer
        </span>
        {snap && (
          <span>
            {snap.hardware.os} · {snap.hardware.chip}{" "}
            {snap.hardware.cores ? "· " + snap.hardware.cores + " cores" : ""}
          </span>
        )}
        <span className="mt-end mt-private">Local only</span>
      </header>
      {error && (
        <div className="mt-alert" role="alert">
          {error} {snap && "Showing the previous read."}
        </div>
      )}
      {!snap ? (
        <div className="mt-start">
          <div className="mt-machine-icon">
            <Monitor size={28} />
          </div>
          <h2>Map this computer</h2>
          <p>
            Read the Windows, macOS or Linux machine running this connector.
            Follow apps to their child processes, CPU usage, resident memory and
            local TCP listeners. Check the local Docker container count when
            available.
          </p>
          {optIn}
          <p className="mt-hint">
            Optional activity reads local Codex event files for turn and tool
            timings. The map receives anonymized intervals. Prompts, responses
            and tool arguments stay out of the report.
          </p>
          <button
            type="button"
            className="ct-primary"
            disabled={busy}
            onClick={() => read()}
          >
            <Cpu />
            {busy ? "Reading this computer…" : "Read this computer"}
          </button>
          <p className="mt-hint">
            One read per request. No upload or saved snapshot. Return to
            Connector to clear the view.
          </p>
        </div>
      ) : (
        <>
          <nav aria-label="Machine views">
            {tabs.map((t, i) => {
              const Symbol = icons[i];
              return (
                <button
                  key={t}
                  aria-label={t}
                  aria-pressed={view === t}
                  onClick={() => setView(t)}
                >
                  <Symbol />
                  {t}
                  {t === "Agent activity" && inProgress != null && (
                    <span className="mt-badge">{inProgress}</span>
                  )}
                </button>
              );
            })}
            {view === "System map" && (
              <button
                onClick={() => {
                  setBranches({
                    open: groups.some((g) => branches.open.has(g))
                      ? new Set()
                      : new Set(groups),
                    pages: {},
                  });
                  select("");
                }}
              >
                {groups.some((g) => branches.open.has(g))
                  ? "Collapse all"
                  : "Expand groups"}
              </button>
            )}
            <span className="mt-end" role="status">
              {snap.processes.length} processes · {clock(snap.captured)}
            </span>
            <button disabled={busy} onClick={() => read()}>
              <RefreshCw />
              {busy ? "Reading…" : "Refresh"}
            </button>
          </nav>
          {snap.warnings.length > 0 && (
            <div role="status" className="mt-alert">
              {snap.warnings.join(" ")}
            </div>
          )}
          {view === "System map" && (
            <MachineGraph
              snap={snap}
              state={branches}
              setState={setBranches}
              viewport={viewport}
              selected={selected}
              select={select}
            />
          )}
          {view === "Agent activity" && (
            <div className="mt-pane">
              <div className="mt-controls">{optIn}</div>
              {!snap.agents ? (
                <div className="mt-empty">
                  <Workflow />
                  <h3>
                    {snap.agents === null
                      ? "No Codex event directory found"
                      : "Codex activity is optional"}
                  </h3>
                  <p>
                    Enable activity and refresh to count recent turns and tool
                    calls from local Codex records. The report excludes prompts
                    and tool arguments.
                  </p>
                </div>
              ) : (
                <AgentActivity snap={snap} key={snap.captured} />
              )}
              <Tools rows={snap.processes} />
            </div>
          )}
          {view === "CPU activity" && <CPU snap={snap} />}
          {view === "Processes" && <Processes snap={snap} />}
        </>
      )}
    </section>
  );
}

function Tools({ rows }: { rows: ProcessRow[] }) {
  const names = [
    "codex",
    "opencode",
    "claude",
    "copilot-runtime",
    "ollama",
    "gemini",
  ];
  const counts = names
    .map((name) => ({
      name,
      n: rows.filter((p) => executableName(p) === name).length,
    }))
    .filter((x) => x.n);
  return (
    <div className="mt-tools">
      <b>Process names</b>
      {counts.length
        ? counts.map(({ name, n }) => (
            <span key={name}>
              {name} · {n}
            </span>
          ))
        : "No recognized tools"}
      <small>Process counts alone cannot confirm active agents.</small>
    </div>
  );
}
function AgentActivity({ snap }: { snap: MachineSnapshot }) {
  const { threads, window: period, partial } = snap.agents!;
  const [choice, setChoice] = useState(0);
  const active = threads.filter((t) => t.turns.some((v) => v[1] === null));
  const sub = threads.filter((t) => t.subagent);
  const calls = threads.flatMap((t) => t.calls);
  const begin = snap.captured - period * 1000;
  const selected = threads[choice];
  const title = (i: number) =>
    (threads[i].subagent ? "Subagent " : "Thread ") + (i + 1);
  const block = ([a, b]: Interval) => (
    <i
      style={{
        left: (a * 100) / period + "%",
        width:
          "max(2px, " + (Math.max(0, (b ?? period) - a) * 100) / period + "%)",
      }}
    />
  );
  const bins = Array.from(
    { length: 5 },
    (_, i) =>
      (selected?.subagent ? selected.turns : selected?.calls || []).filter(
        ([v]) => v >= i * 60 && v < (i + 1) * 60,
      ).length,
  );
  return (
    <>
      <div className="mt-title">
        <Workflow />
        <h2>Codex activity</h2>
        <span className="mt-end">
          {clock(begin)} – {clock(snap.captured)}
        </span>
      </div>
      {partial && (
        <p className="mt-alert">
          Partial coverage. Some records were unavailable or outside the read
          limits.
        </p>
      )}
      <div className="mt-counts">
        <span>
          <b>{active.length}</b>Open turns observed
        </span>
        <span>
          <b>{calls.length}</b>Tool calls in 5 min
        </span>
        <span>
          <b>
            {sub.flatMap((t) => t.turns).filter((t) => t[1] != null).length}
          </b>
          Subagent turns finished
        </span>
        <span>
          <b>—</b>Model calls unavailable
        </span>
      </div>
      {!threads.length ? (
        <div className="mt-empty">
          No recent Codex turn or tool events found.
        </div>
      ) : (
        <div className="mt-timeline">
          <div className="mt-axis">
            <span>Thread</span>
            <span className="mt-axis-times">
              {[0, 1, 2, 3, 4, 5].map((m) => (
                <span key={m}>{m === 5 ? "Read" : m - 5 + "m"}</span>
              ))}
            </span>
            <span>Calls</span>
          </div>
          {threads.map((t, i) => (
            <button
              key={i}
              className={"mt-lane" + (t.subagent ? " mt-subagent" : "")}
              aria-pressed={i === choice}
              onClick={() => setChoice(i)}
            >
              <span>
                <b>{title(i)}</b>
                <small>
                  {t.turns.some((v) => v[1] == null)
                    ? "Open at read"
                    : t.turns.length
                      ? t.turns.length + " finished"
                      : "Status unknown"}
                </small>
              </span>
              <span className="mt-range" aria-hidden="true">
                {t.turns.map((v, j) => (
                  <React.Fragment key={j}>{block(v)}</React.Fragment>
                ))}
                <span className="mt-calls">
                  {t.calls.map((v, j) => (
                    <React.Fragment key={j}>{block(v)}</React.Fragment>
                  ))}
                </span>
              </span>
              <b>{t.calls.length}</b>
            </button>
          ))}
          <div className="mt-legend">
            <span>Shaded band · Turn</span>
            <span>Solid marks · Tool calls</span>
            <span className="mt-private">Teal · Subagent</span>
          </div>
          <div className="mt-bins">
            <b>
              {title(choice)} · {selected.subagent ? "Turns" : "Tool calls"} per
              minute
            </b>
            <div>
              {bins.map((n, i) => (
                <span key={i}>
                  <small>{clock(begin + i * 60000)}</small>
                  <span className="mt-bar">
                    <i
                      style={{ width: (100 * n) / Math.max(1, ...bins) + "%" }}
                    />
                  </span>
                  {n}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
      <p className="mt-hint">
        An open turn has a recorded start without a matching end at read time.
        It can be waiting or interrupted. Coverage is limited to recent local
        Codex events.
      </p>
    </>
  );
}
function CPU({ snap }: { snap: MachineSnapshot }) {
  const [selected, pick] = useState<number>();
  const top = snap.processes
    .filter((p) => (p.cpu ?? 0) > 0)
    .sort(byCpu)
    .slice(0, 24);
  const byId = new Map(snap.processes.map((p) => [p.pid, p]));
  const parents = new Map<number, ProcessRow[]>();
  for (const p of top) {
    if (!parents.has(p.parent)) parents.set(p.parent, []);
    parents.get(p.parent)!.push(p);
  }
  const max = Math.max(100, ...top.map((p) => p.cpu!));
  return (
    <div className="mt-pane">
      <div className="mt-title">
        <Cpu />
        <h2>CPU activity</h2>
        <span className="mt-end">
          Top {top.length} · {snap.seconds.toFixed(2)} s sample · 100% = one
          core
        </span>
      </div>
      {!top.length && <p>No measurable CPU activity in this sample.</p>}
      {[...parents].map(([id, list]) => (
        <div className="mt-family" key={id}>
          <div className="mt-parent">
            <b>{byId.get(id)?.name || "Parent unavailable"}</b>
            <small>PID {id}</small>
          </div>
          <div>
            {list.map((p) => (
              <button
                key={p.pid}
                aria-expanded={selected === p.pid}
                onClick={() => pick(selected === p.pid ? undefined : p.pid)}
              >
                <span>
                  {p.name}
                  <small>PID {p.pid}</small>
                </span>
                <span className="mt-bar">
                  <i style={{ width: (100 * p.cpu!) / max + "%" }} />
                </span>
                <strong className={p.cpu! > 50 ? "mt-hot" : ""}>
                  {pct(p.cpu)}
                </strong>
                {selected === p.pid && (
                  <span className="mt-extra">
                    {processStatus(p)} · {memory(p.rss)} RSS ·{" "}
                    {age(p.elapsed)} elapsed
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
const commonCols = [
  "name",
  "pid",
  "parent",
  "cpu",
  "rss",
  "elapsed",
] as const;
const headings = {
  name: "Process",
  pid: "PID",
  parent: "Parent PID",
  cpu: "CPU",
  rss: "RSS",
  elapsed: "Elapsed",
  state: "State",
  threads: "Threads",
};
function Processes({ snap }: { snap: MachineSnapshot }) {
  const windows = snap.hardware.os.startsWith("Windows");
  const cols = [...commonCols, windows ? "threads" : "state"] as const;
  const [q, query] = useState(""),
    [page, go] = useState(0),
    [sort, order] = useState<(typeof cols)[number]>("cpu"),
    [desc, reverse] = useState(true);
  const [selected, select] = useState<number>();
  const rows = useMemo(
    () =>
      snap.processes
        .filter((p) =>
          [p.name, p.app, p.pid, p.parent, ...p.ports, ...classify(p)]
            .join(" ")
            .toLowerCase()
            .includes(q.toLowerCase().trim()),
        )
        .sort((a, b) => {
          const x = a[sort] ?? -1,
            y = b[sort] ?? -1;
          return (
            (desc ? -1 : 1) *
              (typeof x === "number"
                ? x - Number(y)
                : x.localeCompare(String(y))) || a.pid - b.pid
          );
        }),
    [q, sort, desc, snap],
  );
  const offset =
    Math.min(page, Math.max(0, Math.ceil(rows.length / 40) - 1)) * 40;
  const related = (p: ProcessRow) => (
    <button
      key={p.pid}
      onClick={() => {
        query(String(p.pid));
        go(0);
        select(p.pid);
      }}
    >
      {p.name} · {p.pid}
    </button>
  );
  return (
    <div className="mt-pane">
      <div className="mt-controls">
        <input
          type="search"
          aria-label="Search processes"
          placeholder="Process, app, PID or local port"
          value={q}
          onChange={(e) => {
            query(e.target.value);
            go(0);
          }}
        />
        <span className="mt-end">
          {rows.length ? offset + 1 : 0}–{Math.min(offset + 40, rows.length)} of{" "}
          {rows.length}
        </span>
        <button
          aria-label="Previous processes"
          disabled={!offset}
          onClick={() => go(offset / 40 - 1)}
        >
          <ChevronLeft />
        </button>
        <button
          aria-label="Next processes"
          disabled={offset + 40 >= rows.length}
          onClick={() => go(offset / 40 + 1)}
        >
          <ChevronRight />
        </button>
      </div>
      <div className="mt-table">
        <table>
          <thead>
            <tr>
              {cols.map((c) => (
                <th
                  key={c}
                  aria-sort={
                    sort === c ? (desc ? "descending" : "ascending") : undefined
                  }
                >
                  <button
                    onClick={() => {
                      reverse(sort === c ? !desc : c !== "name");
                      order(c);
                      go(0);
                    }}
                  >
                    {headings[c]} {sort === c ? (desc ? "↓" : "↑") : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(offset, offset + 40).map((p) => {
              const parent = snap.processes.find((r) => r.pid === p.parent);
              const kids =
                selected === p.pid
                  ? snap.processes.filter((r) => r.parent === p.pid)
                  : [];
              return (
                <React.Fragment key={p.pid}>
                  <tr>
                    <td>
                      <button
                        aria-expanded={selected === p.pid}
                        onClick={() =>
                          select(selected === p.pid ? undefined : p.pid)
                        }
                      >
                        {p.name}
                      </button>
                      {!!p.ports.length && (
                        <small>Local TCP {p.ports.join(", ")}</small>
                      )}
                    </td>
                    <td>{p.pid}</td>
                    <td>{p.parent}</td>
                    <td className={(p.cpu ?? 0) > 50 ? "mt-hot" : ""}>
                      {pct(p.cpu)}
                    </td>
                    <td>{memory(p.rss)}</td>
                    <td>{age(p.elapsed)}</td>
                    <td>{windows ? p.threads ?? "—" : stateLabel(p.state)}</td>
                  </tr>
                  {selected === p.pid && (
                    <tr>
                      <td colSpan={7} className="mt-relations">
                        <b>{classify(p).join(" / ")}</b> · Parent{" "}
                        {parent ? related(parent) : "unavailable"} ·{" "}
                        {kids.length} {kids.length === 1 ? "child" : "children"}{" "}
                        {kids.slice(0, 20).map(related)}
                        {kids.length > 20 && (
                          <button onClick={() => query(String(p.pid))}>
                            See all related PIDs
                          </button>
                        )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-hint">
        RSS is resident memory and can include shared pages. A dash means a
        measurement was unavailable. Ports are selected loopback TCP listeners.
        {windows && " Windows can limit readings for protected processes."}
      </p>
    </div>
  );
}
