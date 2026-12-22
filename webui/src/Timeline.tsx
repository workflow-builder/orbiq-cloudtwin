import React, { useState } from "react";
import { ChevronLeft, ChevronRight, History, X } from "lucide-react";
import {
  incompleteMap,
  inventoryGaps,
  partialReview,
  type Snapshot,
} from "./model";

const stamp = (s: Snapshot) =>
  new Date(s.capturedAt).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
export const partial = (s?: Snapshot) =>
  !!s &&
  (inventoryGaps(s).length > 0 ||
    partialReview(s) ||
    incompleteMap(s) ||
    !!s.review?.some(
      (r) => r.table === "Coverage" && r.category === "Partial",
    ));

export function useTimeline(
  snap: Snapshot | undefined,
  series: Snapshot[],
  choose: (id: string) => void,
  live = false,
) {
  const [anchor, anchorAt] = useState("");
  const active = !!anchor && series.some((s) => s.id === anchor);
  const frames = series.slice().reverse();
  const at = snap ? frames.indexOf(snap) : -1;
  const before = frames[at - 1];
  const gap =
    !!snap &&
    (partial(snap) ||
      partial(before) ||
      (!!before &&
        (snap.collection?.version !== before.collection?.version ||
          snap.collection?.detailed !== before.collection?.detailed)));
  function seek(i: number) {
    const frame = frames[i];
    if (!snap || !frame) return;
    if (!active) anchorAt(snap.id);
    if (frame.id !== snap.id) choose(frame.id);
  }
  function stop() {
    anchorAt("");
  }
  return {
    anchor: active ? anchor : "",
    active: active || live,
    frames,
    at,
    before,
    gap,
    seek,
    stop,
    restore: () => {
      stop();
      if (active) choose(anchor);
    },
  };
}
export type Replay = ReturnType<typeof useTimeline>;

export function Timeline({
  replay,
  ready = true,
  error = false,
  summary,
  preview,
  inspect,
  loadMore,
  labels,
}: {
  replay: Replay;
  ready?: boolean;
  error?: boolean;
  summary: string;
  preview?: string;
  inspect: () => void;
  loadMore?: () => void;
  labels: Record<string, string>;
}) {
  const { frames, at, active, seek, before, gap } = replay;
  const last = frames.length - 1;
  const now = frames[at];
  const [hover, setHover] = useState<number>();
  if (!now || last < 0 || (!last && !loadMore)) return null;
  const name = (s: Snapshot) =>
    [labels[s.id], stamp(s)].filter(Boolean).join(" · ");
  const position = last ? (100 * at) / last : 100;
  const skip = Math.max(1, Math.ceil(last / 60));
  return (
    <section className="ct-time" aria-label="Snapshot timeline">
      <div className="ct-time-keys">
        <button
          disabled={at <= 0}
          aria-label="Previous capture"
          onClick={() => seek(at - 1)}
        >
          <ChevronLeft size={16} />
        </button>
        <button
          disabled={at >= last}
          aria-label="Next capture"
          onClick={() => seek(at + 1)}
        >
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="ct-time-track">
        <div className="ct-time-caption">
          <strong title={name(now)}>{name(now)}</strong>
          <span>
            {at + 1} / {frames.length}
          </span>
          {loadMore && <button onClick={loadMore}>Load earlier</button>}
          {active && before && ready && !gap && preview && (
            <span className="ct-time-preview" title={preview}>
              {preview}
            </span>
          )}
          {active && gap && (
            <b title="Visibility can change with permissions, collection depth or version.">
              Coverage differs or is partial
            </b>
          )}
        </div>
        <div
          className="ct-time-rail"
          onPointerLeave={() => setHover(undefined)}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setHover(
              Math.round(
                last *
                  Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)),
              ),
            );
          }}
          style={{ "--progress": position + "%" } as React.CSSProperties}
        >
          {hover !== undefined && last > 0 && frames[hover] && (
            <span
              className="ct-time-tip"
              style={{ left: (100 * hover) / last + "%" }}
            >
              {name(frames[hover])}
              {partial(frames[hover]) ? " · Partial" : ""}
            </span>
          )}
          {frames.map((s, i) =>
            i % skip && i !== last ? null : (
              <i
                key={s.id}
                style={{ left: (last ? (100 * i) / last : 100) + "%" }}
                className={partial(s) ? "gap" : ""}
              />
            ),
          )}
          <input
            type="range"
            min={0}
            max={last}
            step={1}
            value={at}
            disabled={!last}
            aria-label="Snapshot position"
            aria-valuetext={name(now)}
            onChange={(e) => seek(Number(e.target.value))}
          />
        </div>
      </div>
      <div className="ct-time-state" aria-live="polite">
        {active ? (
          <>
            <button
              disabled={!ready || !before || error}
              onClick={inspect}
              title={
                before
                  ? "Compare with " + name(before)
                  : "First loaded snapshot"
              }
            >
              {error
                ? "Map unavailable"
                : !ready
                  ? "Loading map…"
                  : before
                    ? summary
                    : "Starting snapshot"}
            </button>
            {before && (
              <small>
                {gap ? (
                  "Check Coverage"
                ) : (
                  <>
                    <i>+ New</i> <i>Δ Changed</i> <i>− Not seen</i>
                  </>
                )}
              </small>
            )}
          </>
        ) : (
          <span>
            <History size={15} /> Snapshot timeline
          </span>
        )}
      </div>
      <div className="ct-time-actions">
        <button
          disabled={at === last}
          title="Latest capture"
          onClick={() => seek(last)}
        >
          Latest
        </button>
        {replay.anchor && (
          <button
            aria-label="Return to original snapshot"
            title="Restore the original snapshot"
            onClick={replay.restore}
          >
            <X size={15} />
          </button>
        )}
      </div>
    </section>
  );
}
