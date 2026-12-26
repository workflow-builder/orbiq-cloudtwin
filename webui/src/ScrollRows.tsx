import React, { useEffect, useRef, useState } from "react";
import type { Browse } from "./model";

type Batch<T> = { rows: T[]; total: number; limited?: boolean };

// Keep the marker inside the scrolling container. The button also works
// with keyboard navigation and offers an explicit retry after a failed read.
export function MoreRows({
  more,
  load,
  failed,
  busy,
}: {
  more: boolean;
  load: () => void;
  failed?: boolean;
  busy?: boolean;
}) {
  const marker = useRef<HTMLButtonElement>(null);
  const next = useRef(load);
  next.current = load;
  useEffect(() => {
    if (!more || !marker.current || busy || failed) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) next.current();
    });
    observer.observe(marker.current);
    return () => observer.disconnect();
  }, [more, busy, failed, load]);
  if (!more) return null;
  return (
    <button
      className="ct-more-rows"
      ref={marker}
      onClick={load}
      disabled={busy}
    >
      {failed ? "Retry loading more" : busy ? "Loading…" : "Load more"}
    </button>
  );
}

// Reset immediately on scope, sort, snapshot or search changes. A stale
// response must never append rows to a different result.
export function useScrollRows<T>(
  browse: Browse,
  body: Record<string, unknown> | null,
) {
  const key = JSON.stringify(body);
  const [state, set] = useState<{
    key: string;
    data?: Batch<T>;
    error?: boolean;
    busy?: boolean;
  }>();
  const current = state?.key === key ? state : undefined;
  const data = current?.data;
  const [attempt, request] = useState(0);
  useEffect(() => {
    if (!body) {
      set(undefined);
      return;
    }
    const ac = new AbortController();
    const offset = data?.rows.length ?? 0;
    set({ key, data, busy: true });
    const timer = setTimeout(
      async () => {
        try {
          const batch = await browse<Batch<T>>({ ...body, offset }, ac.signal);
          if (ac.signal.aborted) return;
          if (!batch.rows.length && offset < batch.total)
            throw Error("Incomplete batch");
          set({
            key,
            data:
              offset && data
                ? { ...batch, rows: data.rows.concat(batch.rows) }
                : batch,
          });
        } catch {
          if (!ac.signal.aborted) set({ key, data, error: true });
        }
      },
      !offset && (body.search || Object.keys(body.where ?? {}).length)
        ? 200
        : 0,
    );
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [key, attempt]);
  const retry = React.useCallback(() => request((v) => v + 1), []);
  return {
    key,
    data,
    error: !data && current?.error,
    retry,
    marker: (
      <MoreRows
        more={!!data && data.rows.length < data.total}
        load={retry}
        failed={current?.error}
        busy={current?.busy}
      />
    ),
  };
}
