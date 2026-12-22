import { useUploads, type Feed } from "./LiveSync";
import { ArrowLeft, Plus } from "lucide-react";
import { CloudTwinBrand } from "./CloudMark";
import type { Attachment, Lookup } from "./Analysis";
import { download } from "./reports";
import { useTimeline } from "./Timeline";
import { Review } from "./Review";
import { NetworkSketch } from "./NetworkSketch";
import React, { useState } from "react";
import {
  source,
  type Browse,
  type Snapshot,
  type Library,
  type Edit,
} from "./model";
import "./console.css";
import "./workspace.css";

type Props = {
  browse?: Browse;
  exportSnapshot?: (id: string, ticket?: string) => Promise<Blob>;
  initialId?: string;
  live?: Feed;
  checkUploads?: () => Promise<void>;
  preview?: React.ReactNode;
  readState?: "running" | "ready" | "failed";
  readProvider?: Snapshot["provider"];
  startSketch?: boolean;
  authorize?: boolean;
  resumeKey?: string;
  compareTo?: string;
  connect?: (
    snapshot: Snapshot | undefined,
    intent: "connector" | "snapshot" | "live",
  ) => void;
  demo?: boolean;
  history: Snapshot[];
  library: Library;
  edit: (e: Edit) => Promise<void>;
  loadMore?: () => void;
  lab?: string;
  lookup?: Lookup;
  publish?: (id: string, code: string, ticket?: string) => Promise<void>;
  issue?: () => Promise<string>;
  refresh: () => void;
};
export function CloudTwin({
  browse,
  exportSnapshot,
  initialId,
  live: localFeed,
  checkUploads,
  preview,
  readState,
  readProvider,
  startSketch,
  authorize,
  resumeKey,
  compareTo,
  connect,
  demo,
  history,
  lab,
  lookup,
  publish,
  issue,
  refresh,
  library,
  edit,
  loadMore,
}: Props) {
  // Keep the same diagram through automatic frame changes and stopping a feed.
  // Only an explicit switch of snapshot or source should reset its local state.
  const [revision, resetMap] = useState(0);
  const [watch, watchRead] = useState(false);
  React.useEffect(() => {
    if (!preview) watchRead(false);
  }, [!!preview]);
  const [sketch, draw] = useState(!!startSketch);
  const [selected, select] = useState(() => {
      try {
        return (
          initialId || (resumeKey && sessionStorage.getItem(resumeKey)) || ""
        );
      } catch {
        return initialId ?? "";
      }
    }),
    [dialog, open] = useState(!!authorize && !!issue);
  const [code, setCode] = useState(""),
    [message, status] = useState(""),
    [busy, setBusy] = useState(false);
  const [attachment, attach] = useState<Attachment>();
  const [include, setInclude] = useState(false);
  const snap = history.find((s) => s.id === selected) ?? history[0];
  const seen = new Set<string>();
  const sources = history.filter((s) => {
    const id = source(s);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const series = history
    .filter((s) => source(s) === source(snap))
    .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
  const uploads = useUploads(history, checkUploads);
  const feed = localFeed ?? uploads.feed;
  const following = !!feed && !!snap && source(snap) === source(feed.target);
  const replay = useTimeline(snap, series, choose, following);
  React.useEffect(() => {
    if (!selected || snap?.id === selected) return;
    if (loadMore) {
      loadMore();
      return;
    }
    select(snap?.id ?? "");
    try {
      if (resumeKey) sessionStorage.removeItem(resumeKey);
    } catch {}
  }, [selected, history.length, !!loadMore, snap?.id]);
  function choose(id: string) {
    try {
      if (resumeKey) sessionStorage.setItem(resumeKey, id);
    } catch {}
    attach(undefined);
    setInclude(false);
    select(id);
    status("");
    setCode("");
    open(false);
  }
  React.useEffect(() => {
    if (initialId && initialId !== selected) {
      replay.stop();
      resetMap((v) => v + 1);
      choose(initialId);
    }
  }, [initialId]);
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
        await publish(
          snap.id,
          code.trim(),
          include && attachment?.id === snap.id ? attachment.ticket : undefined,
        );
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
  const reading = readState === "running";
  const connector = connect ? (
    <button
      className="ct-connector"
      title={reading ? "A read is in progress" : "Back to the local connector"}
      disabled={reading}
      onClick={() => connect(snap, "connector")}
    >
      <ArrowLeft size={15} aria-hidden="true" /> Connector
    </button>
  ) : issue ? (
    <a
      className="ct-connector"
      title="Back to CloudTwin in Connectors"
      href="/lab/connectors"
    >
      <ArrowLeft size={15} aria-hidden="true" /> Connector
    </a>
  ) : null;
  function authorizeSnapshot() {
    status("");
    open(true);
  }
  const liveButton =
    !demo &&
    !feed &&
    snap &&
    (connect ? (
      <button
        disabled={reading}
        className="ct-live-start"
        title="Choose a read interval for this cloud source"
        onClick={() => connect(snap, "live")}
      >
        Live sync
      </button>
    ) : (
      checkUploads && (
        <button
          className="ct-live-start"
          title="Check for published snapshots every 30 seconds"
          onClick={() => uploads.start(snap)}
        >
          Follow uploads
        </button>
      )
    ));
  const newSnapshot = !demo && (connect || issue) && (
    <button
      className="ct-new-snapshot"
      title={
        reading
          ? "A read is in progress"
          : connect
            ? "Choose a cloud and approve a new snapshot in the connector"
            : "Use the local connector to take a new snapshot, then publish it here"
      }
      disabled={reading}
      onClick={connect ? () => connect(snap, "snapshot") : authorizeSnapshot}
    >
      <Plus size={15} aria-hidden="true" /> New snapshot
    </button>
  );
  const controls = (
    <>
      {preview && snap && (
        <button onClick={() => watchRead(true)}>Live preview</button>
      )}
      <button
        onClick={refresh}
        title="Refresh snapshot history"
        aria-label="Refresh"
      >
        ↻
      </button>
      <button
        className="primary"
        disabled={busy || (!!publish && !snap)}
        onClick={() => {
          if (snap) select(snap.id);
          status("");
          setInclude(false);
          open(true);
        }}
      >
        {action}
      </button>
    </>
  );
  return (
    <section className="ct-workspace">
      {sketch ? (
        <NetworkSketch
          initial={snap?.provider ?? readProvider ?? "azure"}
          close={() => draw(false)}
        />
      ) : preview && (!snap || watch) ? (
        <>
          <div id="top">
            {connector}
            <CloudTwinBrand />
            <span className="spacer" />
            {snap && (
              <button onClick={() => watchRead(false)}>
                Back to saved map
              </button>
            )}
            <button onClick={() => draw(true)}>Sketch a network</button>
          </div>
          {preview}
        </>
      ) : snap ? (
        <Review
          key={source(snap) + revision}
          live={
            feed
              ? {
                  ...feed,
                  paused:
                    !!replay.anchor ||
                    dialog ||
                    sketch ||
                    watch ||
                    busy ||
                    !following,
                  apply: () => {
                    replay.stop();
                    choose(feed.target.id);
                  },
                }
              : undefined
          }
          replay={replay}
          browse={browse}
          newSnapshot={newSnapshot}
          liveButton={liveButton}
          sketch={() => draw(true)}
          lookup={lookup}
          attach={attach}
          attachment={attachment}
          compareTo={
            snap.id === initialId && series.some((s) => s.id === compareTo)
              ? compareTo
              : undefined
          }
          {...{
            snap,
            series,
            sources,
            edit,
            library,
            loadMore,
            connector,
            connect:
              connect && !demo && readState !== "running"
                ? () => connect(snap, "snapshot")
                : undefined,
            controls,
            demo,
          }}
          select={(id) => {
            feed?.stop();
            resetMap((v) => v + 1);
            replay.stop();
            choose(id);
          }}
        />
      ) : (
        <>
          <div id="top">
            {connector}
            {newSnapshot}
            <div className="brand">
              <CloudTwinBrand />
            </div>
            <span className="spacer" />
            {controls}
          </div>
          {readState ? (
            <div className="ct-first-read">
              <h2>
                {readState === "failed"
                  ? "No snapshot was saved"
                  : "Preparing your first snapshot"}
              </h2>
              <p>
                {readState === "failed"
                  ? "Review the connection details above to try again."
                  : "Available inventory appears during the read. You can sketch a network in the meantime."}
              </p>
              <button onClick={() => draw(true)}>Sketch a network</button>
            </div>
          ) : (
            <div className="ct-panel">
              <h3>Bring in your first snapshot</h3>
              <button onClick={() => draw(true)}>Sketch a network</button>
              {publish ? (
                <p>Choose New snapshot to review the cloud and scope.</p>
              ) : (
                <p>
                  Run CloudTwin locally, then choose Connect CLI to authorize
                  one upload.{" "}
                  <a href="/lab/connectors">Download the Cloud CLI</a>
                </p>
              )}
            </div>
          )}
        </>
      )}
      {dialog && (
        <div
          className="ct-shade"
          onKeyDown={(e) => {
            if (e.key === "Escape" && !busy) {
              setCode("");
              open(false);
            }
          }}
        >
          <div role="dialog" aria-modal="true" aria-label={action}>
            <button
              autoFocus
              className="ct-close"
              disabled={busy}
              onClick={() => {
                setCode("");
                open(false);
              }}
            >
              Close
            </button>
            <div className="ct-panel">
              <h3>{publish ? "Review metadata" : "Authorize one upload"}</h3>
              {publish ? (
                <>
                  <p>
                    The entire saved snapshot, including all branches, goes to
                    the account that created the code. Review names, resource
                    IDs, linked subscription IDs, network addresses, inferred
                    hub names, listeners, workspace names, target tenant IDs,
                    NSG rules, DNS records, gateway backends, finding evidence
                    and ratings before publishing. Local history and CLI
                    credentials stay on this device.
                  </p>
                  <a href={lab} rel="noreferrer" target="_blank">
                    Sign in at {new URL(lab!).host} and select Connect CLI ↗
                  </a>
                  {attachment?.id === snap.id && (
                    <label>
                      <input
                        type="checkbox"
                        checked={include}
                        onChange={(e) => setInclude(e.target.checked)}
                      />{" "}
                      Include activity and actor identities (
                      {attachment.report.events.length} events). This replaces
                      any previous activity attachment for this snapshot.
                    </label>
                  )}
                  {snap.summary ||
                  snap.resources.length +
                    (snap.review?.length ?? 0) +
                    (snap.connections?.length ?? 0) >
                    10000 ? (
                    <p>
                      {(
                        snap.summary?.resources ?? snap.resources.length
                      ).toLocaleString()}{" "}
                      resources ·{" "}
                      {(
                        snap.summary?.connections ??
                        snap.connections?.length ??
                        0
                      ).toLocaleString()}{" "}
                      connections ·{" "}
                      {(
                        snap.summary?.review ??
                        snap.review?.length ??
                        0
                      ).toLocaleString()}{" "}
                      review records. CloudTwin uploads large snapshots in
                      batches.{" "}
                      <button
                        onClick={
                          snap.summary && exportSnapshot
                            ? async () => {
                                try {
                                  download(
                                    "cloudtwin-upload.json",
                                    await exportSnapshot(
                                      snap.id,
                                      include && attachment?.id === snap.id
                                        ? attachment.ticket
                                        : undefined,
                                    ),
                                  );
                                } catch {
                                  status(
                                    "Could not download the full snapshot.",
                                  );
                                }
                              }
                            : () =>
                                download(
                                  "cloudtwin-upload.json",
                                  JSON.stringify(
                                    include && attachment?.id === snap.id
                                      ? { ...snap, activity: attachment.report }
                                      : snap,
                                  ),
                                )
                        }
                      >
                        Review full JSON
                      </button>
                    </p>
                  ) : (
                    <pre>
                      {JSON.stringify(
                        include && attachment?.id === snap.id
                          ? { ...snap, activity: attachment.report }
                          : snap,
                        null,
                        2,
                      )}
                    </pre>
                  )}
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
                  ? publish
                    ? "Publishing…"
                    : "Working…"
                  : publish
                    ? "Confirm publish"
                    : "Generate upload code"}
              </button>
              <p role="status">{message}</p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
