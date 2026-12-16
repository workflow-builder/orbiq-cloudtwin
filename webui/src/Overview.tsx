import React from "react";
import {
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  Database,
  Layers,
} from "lucide-react";
import { inventoryGaps, partialReview, labels, type Snapshot } from "./model";

export function Overview({
  snap,
  show,
  connect,
}: {
  snap: Snapshot;
  show: (s: string) => void;
  connect?: () => void;
}) {
  const rows = snap.resources;
  const oldGcp =
    snap.provider === "gcp" && snap.account !== "demo" && !snap.checks;
  const partial = !!inventoryGaps(snap).length;
  const types = Array.from(new Set(rows.map((r) => r.type)));
  const regions = new Set(
    rows.map((r) => r.region).filter((x) => x !== "Unreported" && x !== "All"),
  );
  const checks =
    snap.checks ??
    (oldGcp
      ? [{ kind: "Compute instance", count: rows.length }]
      : [{ kind: "Inventory records", count: rows.length }]);
  return (
    <div className="ct-overview">
      <div className="ct-overhead">
        <div>
          <small>
            {labels[snap.provider]}　/　{snap.scope}
          </small>
          <h2>{snap.account}</h2>
        </div>
        <div>
          <small>Saved on</small>
          {new Date(snap.capturedAt).toLocaleString()}
        </div>
      </div>
      <div className="ct-stats">
        {[
          [rows.length, "Records"],
          [types.length, "Resource types"],
          [regions.size, "Locations"],
        ].map(([value, label]) => (
          <div key={label}>
            <small>{label}</small>
            <b>{value}</b>
          </div>
        ))}
      </div>
      <div className="ct-result">
        <h3>
          {partial || !rows.length ? <AlertTriangle /> : <CheckCircle2 />}{" "}
          {partial
            ? "Partial inventory"
            : partialReview(snap)
              ? "Saved with gaps in the exposure review"
              : !rows.length
                ? "No resources returned"
                : oldGcp
                  ? "VM inventory only"
                  : "Inventory saved"}
        </h3>
        {oldGcp ? (
          <p>
            This earlier read checked only Compute Engine VMs. Cloud Run, Cloud
            SQL and storage buckets were never checked.
          </p>
        ) : partial ? (
          <p>
            Unavailable services are excluded from comparisons. See the results
            below before relying on this snapshot.
          </p>
        ) : !rows.length ? (
          <p>
            The completed checks returned zero records. Verify the selected
            account and scope before trying again.
          </p>
        ) : null}
        {partialReview(snap) && (
          <p>
            Open Coverage for the affected datasets. The records that were read
            are available.
          </p>
        )}
        {snap.review
          ?.filter((r) => r.table === "Coverage" && r.category === "Excluded")
          .map((r) => (
            <div className="ct-check" key={r.name}>
              <span>{r.name}</span>
              <strong>{r.count}</strong>
            </div>
          ))}
        {checks.map((c) => (
          <div key={c.kind} className="ct-check">
            <span>
              <Database /> {c.kind}
            </span>
            {"error" in c ? (
              <b
                className={
                  inventoryGaps(snap).includes(c.kind) ? "ct-warning" : ""
                }
              >
                {c.error}
              </b>
            ) : (
              <strong>
                {c.count} {c.count === 1 ? "record" : "records"}
              </strong>
            )}
          </div>
        ))}
        <div className="ct-row">
          {rows.length > 0 && (
            <button className="ct-primary" onClick={() => show("Topology")}>
              <Layers />
              Explore map
            </button>
          )}
          {connect && (
            <button
              className={!rows.length ? "ct-primary" : ""}
              onClick={connect}
            >
              {oldGcp ? "Review project setup" : "Review connection"}
              <ArrowRight />
            </button>
          )}
          <button onClick={() => show("Coverage")}>Review coverage</button>
        </div>
      </div>
    </div>
  );
}
