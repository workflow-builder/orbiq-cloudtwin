import { Overview } from "./Overview";
import { CloudMark } from "./CloudMark";
import { Review } from "./Review";
import React, { useState } from "react";
import {
  LayoutDashboard,
  Boxes,
  ClipboardList,
  ChartColumn,
  History,
  Upload,
  SunMoon,
  GitCompare,
  Workflow,
} from "lucide-react";
import {
  source,
  labels,
  type Snapshot,
  type Library,
  type Edit,
} from "./model";
import "./console.css";

type Props = {
  initialId?: string;
  connect?: () => void;
  demo?: boolean;
  history: Snapshot[];
  library: Library;
  edit: (e: Edit) => Promise<void>;
  loadMore?: () => void;
  lab?: string;
  publish?: (id: string, code: string) => Promise<void>;
  issue?: () => Promise<string>;
  refresh: () => void;
};
export function CloudTwin({
  initialId,
  connect,
  demo,
  history,
  lab,
  publish,
  issue,
  refresh,
  library,
  edit,
  loadMore,
}: Props) {
  const [selected, select] = useState(initialId ?? ""),
    [tab, show] = useState(demo ? "Topology" : "Overview");
  const [code, setCode] = useState(""),
    [message, status] = useState(""),
    [busy, setBusy] = useState(false);
  const [dark, toggle] = useState(
    () =>
      document.documentElement.classList.contains("dark") ||
      (!document.documentElement.classList.contains("light") &&
        matchMedia("(prefers-color-scheme: dark)").matches),
  );
  const snap = history.find((s) => s.id === selected) ?? history[0];
  const seen = new Set<string>();
  const sources = history.filter((s) => {
    const id = source(s);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const series = history.filter((s) => source(s) === source(snap));
  function choose(id: string) {
    select(id);
    status("");
    setCode("");
    show(demo ? "Topology" : "Overview");
  }
  async function submit() {
    setBusy(true);
    status("");
    try {
      if (issue) {
        setCode(await issue());
        status(
          "Valid for five minutes and one upload. Keep this code private.",
        );
      } else if (publish) {
        await publish(snap.id, code.trim());
        setCode("");
        status("Published. Refresh CloudTwin in Lab to view the snapshot.");
      }
    } catch {
      status(
        "Could not complete the request. Check connectivity, snapshot size and code.",
      );
    } finally {
      setBusy(false);
    }
  }
  const action = publish ? "Publish to ORBIQ" : "Connect CLI";
  return (
    <section className={"ct-console " + (dark ? "ct-night" : "")}>
      <header>
        <strong>ORBIQ</strong>
        <span>/</span> Infrastructure{" "}
        <span className="ct-right">
          {demo
            ? "● Temporary demo"
            : publish
              ? "● Local only"
              : "Personal workspace"}
        </span>
        <button onClick={() => toggle(!dark)} aria-label="Toggle color theme">
          <SunMoon />
        </button>
      </header>
      <div className="ct-title">
        <h2>CloudTwin</h2>
        {connect && <button onClick={connect}>Read cloud metadata</button>}
        <button className="ct-right" onClick={refresh}>
          {publish ? "Reload history" : "Refresh"}
        </button>
        <button
          className="ct-primary"
          disabled={busy || (!!publish && !snap)}
          onClick={() => {
            if (snap) select(snap.id);
            show(action);
            status("");
          }}
        >
          <Upload />
          {action}
        </button>
      </div>
      <nav>
        {[
          ["Overview", LayoutDashboard],
          ["Topology", Workflow],
          ["Resources", Boxes],
          ["Changes", GitCompare],
          ["Snapshots", History],
          ["Coverage", ClipboardList],
          ["Reports", ChartColumn],
        ].map(([title, Icon]) => (
          <button
            key={String(title)}
            aria-pressed={tab === title}
            onClick={() => show(String(title))}
          >
            <Icon />
            {String(title)}
          </button>
        ))}
      </nav>
      <div className="ct-layout">
        <aside>
          <small>CLOUD SOURCES</small>
          {sources.map((s) => (
            <button
              key={s.id}
              aria-pressed={source(s) === source(snap)}
              onClick={() => choose(s.id)}
            >
              <CloudMark provider={s.provider} />
              <span>
                {labels[s.provider]}
                <small>
                  {s.account} / {s.scope}
                </small>
              </span>
            </button>
          ))}
          {!snap && <p>No snapshots yet</p>}
          {loadMore && <button onClick={loadMore}>Load older sources</button>}
        </aside>
        <div className="ct-body">
          {tab === action ? (
            <div className="ct-panel">
              <h3>{publish ? "Review metadata" : "Authorize one upload"}</h3>
              {publish ? (
                <>
                  <p>
                    Only this snapshot goes to the account that created the
                    code. Check all names and resource IDs before publishing.
                    Local history and CLI credentials stay on this device.
                  </p>
                  <a href={lab} rel="noreferrer" target="_blank">
                    Sign in at {new URL(lab!).host} and select Connect CLI ↗
                  </a>
                  <pre>{JSON.stringify(snap, null, 2)}</pre>
                  <input
                    aria-label="Single-use code"
                    placeholder="Single-use code"
                    autoComplete="off"
                    type="password"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </>
              ) : (
                <>
                  <p>
                    Paste the code into your own local CloudTwin console or
                    terminal. A new code replaces the previous one.
                  </p>
                  {code && (
                    <input
                      readOnly
                      aria-label="Upload code"
                      value={code}
                      onFocus={(e) => e.target.select()}
                    />
                  )}
                </>
              )}
              <button
                className="ct-primary"
                disabled={busy || (!!publish && code.trim().length !== 43)}
                onClick={submit}
              >
                {busy
                  ? "Working…"
                  : publish
                    ? "Confirm publish"
                    : "Generate upload code"}
              </button>
              <p role="status">{message}</p>
            </div>
          ) : !snap ? (
            <div className="ct-panel">
              <h3>
                {publish
                  ? "Capture a scope in your terminal"
                  : "Bring in your first snapshot"}
              </h3>
              {publish ? (
                <>
                  <p>
                    Use the connector’s Capture or Demo command, then refresh.
                  </p>
                  <code>orbiq-cloudtwin demo</code>
                </>
              ) : (
                <a href="/lab/connectors">Download the Cloud CLI →</a>
              )}
            </div>
          ) : tab === "Overview" ? (
            <Overview snap={snap} show={show} connect={connect} />
          ) : (
            <Review
              key={source(snap)}
              {...{
                snap,
                series,
                tab,
                dark,
                show,
                select,
                library,
                edit,
                loadMore,
              }}
            />
          )}
        </div>
      </div>
      <footer>
        {publish
          ? demo
            ? "Fictional data · Demo ends when the terminal stops"
            : "Stored on this device · Manual publishing"
          : "Personal snapshot history"}
        {snap?.account === "demo" && " · Fictional sample"}
      </footer>
    </section>
  );
}
