import React, { useEffect, useRef, useState } from "react";
import { Radio, RefreshCw } from "lucide-react";
import {
  labels,
  source,
  incompleteMap,
  inventoryGaps,
  partialReview,
  type Snapshot,
} from "./model";

export const partial = (s?: Snapshot) =>
  !!s &&
  (inventoryGaps(s).length > 0 ||
    partialReview(s) ||
    incompleteMap(s) ||
    !!s.review?.some(
      (r) => r.table === "Coverage" && r.category === "Partial",
    ));

export function coverageGap(snap: Snapshot, before?: Snapshot) {
  return (
    partial(snap) ||
    partial(before) ||
    (!!before &&
      (snap.collection?.version !== before.collection?.version ||
        snap.collection?.detailed !== before.collection?.detailed))
  );
}

export type Feed = {
  target: Snapshot;
  checked?: number;
  interval: number;
  checking: boolean;
  unchanged?: boolean;
  error?: string;
  hosted?: boolean;
  stop: () => void;
  now?: () => void;
};

// Hosted sessions only read the owner's published history. Cloud CLI parameters
// and the authority to repeat a collection stay in the local connector.
export function useUploads(history: Snapshot[], refresh?: () => Promise<void>) {
  const [key, follow] = useState("");
  const [status, set] = useState<{
    checking: boolean;
    checked?: number;
    error?: string;
  }>({ checking: false });
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    let timer: number;
    async function poll() {
      set((s) => ({ ...s, checking: true }));
      try {
        await latest.current?.();
        if (!cancelled) set({ checking: false, checked: Date.now() });
      } catch {
        if (!cancelled)
          set((s) => ({
            ...s,
            checking: false,
            error: "History unavailable. Retrying…",
          }));
      }
      if (!cancelled) timer = window.setTimeout(poll, 30000);
    }
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key]);
  const target = key
    ? history
        .filter((s) => source(s) === key)
        .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt))[0]
    : undefined;
  const feed: Feed | undefined = target
    ? { ...status, target, interval: 30, hosted: true, stop: () => follow("") }
    : undefined;
  return {
    feed,
    start: (s: Snapshot) => {
      set({ checking: true });
      follow(source(s));
    },
  };
}

export type LiveView = Feed & { apply: () => void; paused: boolean };
export function SyncBar({
  live,
  snap,
  hold,
}: {
  live?: LiveView;
  snap: Snapshot;
  hold: boolean;
}) {
  const pending = live && snap.id !== live.target.id;
  const blocked = hold || live?.paused;
  const [waiting, wait] = useState(false);
  useEffect(() => {
    if (!pending || blocked || !live) return;
    // A result can arrive while the snapshot picker or search dialog is open.
    const dialog = document.querySelector("dialog[open]");
    if (dialog) {
      const resume = () => wait((v) => !v);
      dialog.addEventListener("close", resume);
      return () => dialog.removeEventListener("close", resume);
    }
    live.apply();
  }, [pending, blocked, live?.target.id, waiting]);
  if (!live) return null;
  const time = (v: number) => new Date(v).toLocaleTimeString();
  const unit =
    live.interval < 60 ? live.interval + "s" : live.interval / 60 + " min";
  return (
    <div
      className="ct-sync"
      data-warning={!!live.error || partial(live.target)}
    >
      <strong>
        <Radio size={15} />
        {live.hosted
          ? "Following uploads"
          : live.error
            ? "Sync stopped"
            : "Live sync"}
      </strong>
      <span>
        {labels[live.target.provider]} · {unit}
      </span>
      <span role="status">
        {live.error ||
          (live.checking
            ? "Checking…"
            : live.checked
              ? (live.unchanged ? "No changes · " : "Checked ") +
                time(live.checked)
              : "Waiting…")}
        {partial(live.target) ? " · Partial coverage" : ""}
        {pending ? " · New capture waiting" : blocked ? " · View held" : ""}
      </span>
      {pending && !hold && <button onClick={live.apply}>Show latest</button>}
      {live.now && !live.error && (
        <button disabled={live.checking} onClick={live.now}>
          <RefreshCw size={12} /> Sync now
        </button>
      )}
      <button onClick={live.stop}>
        {live.error && !live.hosted
          ? "Dismiss"
          : live.hosted
            ? "Stop following"
            : "Stop sync"}
      </button>
    </div>
  );
}
