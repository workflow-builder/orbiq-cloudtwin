import React, { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Play,
  Pause,
  History,
  X,
} from "lucide-react";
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
const short = (s: Snapshot) =>
  new Date(s.capturedAt).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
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
) {
  const [anchor, anchorAt] = useState("");
  const [playing, play] = useState(false);
  const [speed, setSpeed] = useState(1);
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
  function seek(i: number, run = false) {
    const frame = frames[i];
    if (!snap || !frame) return;
    if (!active) anchorAt(snap.id);
    play(run && i < frames.length - 1);
    if (frame.id !== snap.id) choose(frame.id);
  }
  function stop() {
    play(false);
    anchorAt("");
  }
  return {
    anchor: active ? anchor : "",
    active,
    frames,
    at,
    before,
    gap,
    playing: active && playing,
    speed,
    setSpeed,
    seek,
    stop,
    pause: () => play(false),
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
  const { frames, at, active, playing, speed, seek, before, gap } = replay;
  const last = frames.length - 1;
  const now = frames[at];
  const [hover, setHover] = useState<number>();
  const next = useRef(replay);
  next.current = replay;
  useEffect(() => {
    if (!playing) return;
    if (error || at >= last) {
      next.current.pause();
      return;
    }
    if (!ready) return;
    const handle = setTimeout(
      () => next.current.seek(at + 1, true),
      2600 / speed,
    );
    return () => clearTimeout(handle);
  }, [playing, ready, error, now?.id, at, last, speed]);
  useEffect(() => {
    const pause = () => {
      if (document.hidden) next.current.pause();
    };
    document.addEventListener("visibilitychange", pause);
    return () => document.removeEventListener("visibilitychange", pause);
  }, []);
  if (!now || last < 0 || (!last && !loadMore)) return null;
  const name = (s: Snapshot) =>
    [labels[s.id], stamp(s)].filter(Boolean).join(" · ");
  const position = last ? (100 * at) / last : 100;
  const skip = Math.max(1, Math.ceil(last / 60));
  return (
    <section className="ct-time" aria-label="Snapshot timeline">
      <div className="ct-time-keys">
        <button
          className="primary"
          disabled={!last}
          aria-label={playing ? "Pause replay" : "Play replay"}
          title={
            playing
              ? "Pause replay"
              : at === last
                ? "Replay from the first loaded capture"
                : "Play from this capture"
          }
          onClick={() =>
            playing ? replay.pause() : seek(at === last ? 0 : at, true)
          }
        >
          {playing ? <Pause size={14} /> : <Play size={14} />}{" "}
          {playing ? "Pause" : "Play"}
        </button>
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
        <select
          aria-label="Playback speed"
          value={speed}
          onChange={(e) => replay.setSpeed(Number(e.target.value))}
        >
          {[0.5, 1, 2, 4].map((v) => (
            <option key={v} value={v}>
              {v}×
            </option>
          ))}
        </select>
      </div>
      <div className="ct-time-track">
        <div className="ct-time-caption">
          <strong title={name(now)}>{name(now)}</strong>
          <span>
            {at + 1} / {frames.length}
          </span>
          {loadMore && (
            <button
              onClick={() => {
                replay.pause();
                loadMore();
              }}
            >
              Load earlier
            </button>
          )}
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
            aria-label="Replay capture"
            aria-valuetext={name(now)}
            onChange={(e) => seek(Number(e.target.value))}
          />
        </div>
        <div className="ct-time-dates">
          <span>{short(frames[0])}</span>
          <span>{short(frames[last])}</span>
        </div>
      </div>
      <div className="ct-time-state" aria-live="polite">
        {active ? (
          <>
            <button
              disabled={!ready || !before || error}
              onClick={() => {
                replay.pause();
                inspect();
              }}
              title={
                before
                  ? "Compare with " + name(before)
                  : "First loaded snapshot"
              }
            >
              {error
                ? "Replay paused"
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
        {active && (
          <button
            aria-label="Exit replay"
            title="Restore the snapshot from before replay"
            onClick={replay.restore}
          >
            <X size={15} />
          </button>
        )}
      </div>
    </section>
  );
}
