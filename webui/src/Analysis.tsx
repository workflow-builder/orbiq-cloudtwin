import React, { useState } from "react";
import {
  scoringSchema,
  type Activity,
  type Scoring,
  type Snapshot,
} from "./model";

export type Lookup = (args: {
  id: string;
  baseline: string;
  profile?: string;
  project?: string;
  region?: string;
}) => Promise<{ ticket: string; report: Activity }>;
export type Attachment = { id: string; ticket: string; report: Activity };
const sources = {
  azure: "Azure Resource Graph",
  aws: "AWS CloudTrail",
  gcp: "Google Cloud Audit Logs",
};

export function ActivityTools({
  snap,
  previous,
  lookup,
  attach,
  activity,
}: {
  snap: Snapshot;
  previous: Snapshot;
  lookup?: Lookup;
  attach: (value: Attachment) => void;
  activity?: Activity;
}) {
  const [busy, wait] = useState(false),
    [error, warn] = useState("");
  const provider = snap.provider;
  return (
    <div className="ct-activity">
      <b>{sources[provider]} · Activity</b>
      {activity && (
        <div>
          {activity.events.length} matching events · {activity.start} –{" "}
          {activity.end}
          {activity.partial && " · Partial results. Narrow the comparison."}
        </div>
      )}
      {!lookup && !activity && (
        <p>
          No activity attached for this comparison. In the local console, select
          this baseline in Drift, read activity and include it when publishing.
        </p>
      )}
      {lookup && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const extra = Object.fromEntries(new FormData(e.currentTarget));
            wait(true);
            warn("");
            try {
              const result = await lookup({
                id: snap.id,
                baseline: previous.id,
                ...extra,
              });
              attach({ id: snap.id, ...result });
            } catch (err) {
              warn((err as Error).message);
            } finally {
              wait(false);
            }
          }}
        >
          <small>
            Read event times, actors, clients and field names for this interval
            plus 10 minutes on each side. Local only unless you include activity
            when publishing.
            {provider === "azure"
              ? " Azure keeps recent changes for 14 days."
              : provider === "aws"
                ? " Only the selected profile account and region are queried."
                : " Reads Admin Activity for one project."}
          </small>
          {provider === "aws" && (
            <label>
              Profile <input name="profile" placeholder="default" />
            </label>
          )}
          {provider === "aws" && snap.scope.startsWith("aws-config-") && (
            <label>
              Region <input name="region" required />
            </label>
          )}
          {provider === "gcp" && snap.scope === "gcp-organization" && (
            <label>
              Project number <input name="project" required />
            </label>
          )}
          <button disabled={busy}>
            {busy ? "Reading activity…" : "Read activity"}
          </button>
          {error && <span role="alert">{error}</span>}
        </form>
      )}
      <small>
        Events are correlated by resource and time. Unmatched or unavailable
        events cannot establish who made a change.
      </small>
    </div>
  );
}

export function ActivityCell({ events }: { events?: Activity["events"] }) {
  if (!events?.length) return <>No matching record</>;
  const item = (e: Activity["events"][number], i: number) => (
    <div key={i}>
      {e.at.slice(5, 16).replace("T", " ")} UTC · {e.action} by {e.actor} ·{" "}
      {e.client}
      {e.fields.length > 0 && " · " + e.fields.join(", ")}
    </div>
  );
  return (
    <div className="ct-events">
      {events.slice(0, 3).map(item)}
      {events.length > 3 && (
        <details>
          <summary>{events.length - 3} more</summary>
          {events.slice(3).map(item)}
        </details>
      )}
    </div>
  );
}

const defaults: Scoring = {
  weights: {},
  multiplier: 1.5,
  ratings: { Critical: 70, High: 40, Medium: 20 },
};
function even(value: number) {
  const n = Math.floor(value);
  return value - n === 0.5 && n % 2 === 0 ? n : Math.round(value);
}
function rating(n: number, r: Scoring["ratings"]) {
  return n >= r.Critical
    ? "Critical"
    : n >= r.High
      ? "High"
      : n >= r.Medium
        ? "Medium"
        : "Low";
}
export function rescore(snap: Snapshot, profile: Scoring): Snapshot {
  const scores = new Map<string, number>();
  const totals = new Map<string, { count: number; max: number }>();
  const review = snap.review?.map((row) => {
    if (
      row.table !== "Public exposure" ||
      !row.score ||
      !/^\d+$/.test(row.score)
    )
      return row;
    let score = Number(row.score);
    if (
      row.fixedBase !== undefined ||
      row.factors?.every((k) => typeof profile.weights[k] === "number")
    ) {
      const base = (row.factors ?? []).reduce(
        (sum, k) => sum + profile.weights[k],
        row.fixedBase ?? 0,
      );
      score = even(base * (row.environment === "prd" ? profile.multiplier : 1));
    }
    if (row.owner && row.mechanism !== "Infrastructure public IP") {
      const total = totals.get(row.owner) ?? { max: 0, count: 0 };
      totals.set(row.owner, {
        max: Math.max(score, total.max),
        count: total.count + 1,
      });
    }
    if (row.resourceId)
      scores.set(
        row.resourceId,
        Math.max(scores.get(row.resourceId) ?? 0, score),
      );
    return {
      ...row,
      score: String(score),
      rating: rating(score, profile.ratings),
    };
  });
  const resources = snap.resources.map((row) => {
    const group = totals.get(row.id);
    const score =
      group &&
      ["Account", "Subscription", "Project"].includes(row.category ?? "")
        ? group.max + Math.min(20, 2 * (group.count - 1))
        : scores.get(row.id);
    return score === undefined
      ? row
      : {
          ...row,
          exposureScore: String(score),
          exposure: rating(score, profile.ratings),
        };
  });
  return { ...snap, resources, review, scoring: profile };
}

export function ScoringPanel({
  snap,
  previous,
  value,
  apply,
}: {
  snap: Snapshot;
  previous?: Snapshot;
  value?: Scoring;
  apply: (s?: Scoring) => void;
}) {
  const [error, warn] = useState("");
  const profile = value ?? snap.scoring ?? previous?.scoring ?? defaults;
  const rows = [...(snap.review ?? []), ...(previous?.review ?? [])].filter(
    (r) => r.table === "Public exposure" && r.score && /^\d+$/.test(r.score),
  );
  const factors = Array.from(
    new Set(rows.flatMap((r) => r.factors ?? [])),
  ).sort();
  if (!rows.length)
    return <p>No scored exposure records in this comparison.</p>;
  const numeric = (key: string, n: number, label: string, max = 1000) => (
    <label key={key}>
      {label}
      <input
        type="number"
        required
        min={0}
        max={max}
        step={key === "multiplier" ? "any" : 1}
        name={key}
        defaultValue={n}
      />
    </label>
  );
  return (
    <details className="ct-scoring">
      <summary>Offline rescoring{value ? " · Preview active" : ""}</summary>
      <p>
        Recalculate the snapshot and its baseline together.{" "}
        {
          rows.filter((r) => r.factors?.length || r.fixedBase !== undefined)
            .length
        }{" "}
        of {rows.length} exposures have scoring inputs. The rest keep their
        scores and use the new rating thresholds. Findings keep their recorded
        severity.
      </p>
      <form
        key={JSON.stringify(profile)}
        onSubmit={(e) => {
          e.preventDefault();
          const d = new FormData(e.currentTarget);
          const n = (key: string) => Number(d.get(key));
          const weights = { ...profile.weights };
          for (const k of factors) weights[k] = n(k);
          const parsed = scoringSchema.safeParse({
            weights,
            multiplier: n("multiplier"),
            ratings: {
              Critical: n("Critical"),
              High: n("High"),
              Medium: n("Medium"),
            },
          });
          if (!parsed.success)
            return warn(
              "Critical must exceed High, and High must exceed Medium. Check all numeric inputs.",
            );
          warn("");
          apply(parsed.data);
        }}
      >
        <div>
          {numeric("Critical", profile.ratings.Critical, "Critical ≥")}
          {numeric("High", profile.ratings.High, "High ≥")}
          {numeric("Medium", profile.ratings.Medium, "Medium ≥")}
          {numeric("multiplier", profile.multiplier, "Production ×", 10)}
          {factors.map((k) =>
            numeric(k, profile.weights[k] ?? 0, k.replaceAll("_", " ")),
          )}
        </div>
        <button className="primary">Apply scores</button>{" "}
        <button
          type="reset"
          onClick={() => {
            apply(undefined);
            warn("");
          }}
        >
          Restore captured scores
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
      <small>
        Preview changes the map, review and exports in this tab. Publishing uses
        the original snapshot. Save a new copy with the local analyze command.
      </small>
    </details>
  );
}
