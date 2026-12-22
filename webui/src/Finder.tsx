import React, { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { labels, type Browse, type Snapshot } from "./model";
import type { WalkStart } from "./ResourceWalk";

type Hit = {
  section: string;
  record: string;
  linked?: string;
  destination?: string;
  ownername?: string;
};
type Results = { total: number; rows: Hit[] };
const take = 10;
const categories = ["", "Resources", "Connections", "Findings", "Review"];
// Full snapshots use the same document and ordering as the paged lookup preset.
function local(
  snap: Snapshot,
  query: string,
  group: string,
  offset: number,
): Results {
  const resources = new Map(snap.resources.map((r) => [r.id, r]));
  const words = query.split(/\s+/);
  const buckets: Hit[][] = [[], [], [], []];
  let total = 0;
  function add(section: string, row: { [key: string]: unknown }) {
    if (
      group &&
      group !== section &&
      !(group === "Review" && !categories.includes(section))
    )
      return;
    const connection = section === "Connections";
    const id = String(
      connection ? row.source : (row.id ?? row.resourceId ?? ""),
    );
    const linked =
      section === "Resources" ? undefined : resources.get(id)?.name;
    const destination = connection
      ? resources.get(String(row.target))?.name
      : undefined;
    const ownername = resources.get(
      String(resources.get(id)?.owner ?? row.owner ?? ""),
    )?.name;
    const record = JSON.stringify(row);
    const text = [section, record, linked, destination, ownername]
      .join(" ")
      .toLowerCase();
    if (!words.every((w) => text.includes(w))) return;
    const rank =
      query &&
      [id, row.name].some((v) => String(v ?? "").toLowerCase() === query)
        ? 0
        : section === "Resources"
          ? 1
          : section === "Findings"
            ? 2
            : 3;
    if (buckets[rank].length < offset + take)
      buckets[rank].push({ section, record, linked, destination, ownername });
    total++;
  }
  for (const r of snap.resources) add("Resources", r);
  for (const r of snap.connections ?? []) add("Connections", r);
  for (const r of snap.review ?? []) add(r.table, r);
  return { total, rows: buckets.flat().slice(offset, offset + take) };
}

type Props = {
  snap: Snapshot;
  browse?: Browse;
  start: (f: WalkStart) => void;
  liveButton?: React.ReactNode;
};
export function Finder({ snap, browse, start, liveButton }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [mode, open] = useState(false);
  const [text, type] = useState(""),
    [group, filter] = useState(""),
    [offset, page] = useState(0);
  const [result, set] = useState<Results>(),
    [failed, fail] = useState(false),
    [attempt, retry] = useState(0);
  const query = text.trim().toLowerCase();
  const invalid = query.split(/\s+/).length > 16;
  function show() {
    filter("");
    page(0);
    set(undefined);
    type("");
    fail(false);
    open(true);
  }
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "k" &&
        !document.querySelector('dialog[open],[aria-modal="true"]')
      ) {
        e.preventDefault();
        show();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  useEffect(() => {
    if (mode) {
      dialog.current?.showModal();
      input.current?.focus();
    }
  }, [mode]);
  useEffect(() => {
    if (!mode || invalid) return;
    const ac = new AbortController();
    const timer = setTimeout(
      async () => {
        try {
          const data = browse
            ? await browse<Results>(
                {
                  id: snap.id,
                  op: "preset",
                  table: "lookup",
                  resource: group,
                  search: query,
                  take,
                  offset,
                },
                ac.signal,
              )
            : local(snap, query, group, offset);
          if (!ac.signal.aborted) set(data);
        } catch {
          if (!ac.signal.aborted) fail(true);
        }
      },
      query ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [snap, mode, group, query, offset, browse, attempt, invalid]);
  function change(next: number) {
    page(next);
    set(undefined);
    fail(false);
    retry((v) => v + 1);
  }
  function jump(resourceId: string, r: Record<string, string>) {
    dialog.current?.close();
    start({
      resourceId,
      ...(r.table === "Findings"
        ? { name: r.name, code: r.code, rating: r.rating, evidence: r.evidence }
        : {}),
    });
  }
  return (
    <>
      <button
        className="ct-find"
        onClick={() => show()}
        title="Search the whole snapshot (Ctrl or ⌘ K)"
      >
        <Search size={14} /> Search
      </button>
      {liveButton}
      {mode && (
        <dialog
          ref={dialog}
          aria-label="Search snapshot"
          className="ct-finder"
          onClose={() => open(false)}
        >
          <header>
            <strong>Search snapshot</strong>
            <span>
              {labels[snap.provider]} · {snap.account} · {snap.scope}
            </span>
            <button
              aria-label="Close search"
              onClick={() => dialog.current?.close()}
            >
              <X size={16} />
            </button>
          </header>
          <div className="ct-find-query">
            <Search size={17} />
            <input
              ref={input}
              type="search"
              aria-label="Search snapshot records"
              placeholder="Name, ID, IP, region, type, finding or evidence…"
              value={text}
              maxLength={512}
              onChange={(e) => {
                type(e.target.value);
                change(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter")
                  dialog.current
                    ?.querySelector<HTMLButtonElement>(".ct-hit button")
                    ?.click();
              }}
            />
            <select
              aria-label="Record type"
              value={group}
              onChange={(e) => {
                filter(e.target.value);
                change(0);
              }}
            >
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c || "All records"}
                </option>
              ))}
            </select>
          </div>
          <div className="ct-find-note">
            Whole snapshot · All words must match · Scope filters ignored
          </div>
          <div className="ct-hits" key={offset + "-" + query + "-" + group}>
            {invalid ? (
              "Use up to 16 words."
            ) : failed ? (
              <button onClick={() => change(offset)}>Retry search</button>
            ) : !result ? (
              "Searching…"
            ) : !result.total ? (
              "No matches. Try fewer words or another record type."
            ) : (
              result.rows.map((hit, i) => {
                const r = JSON.parse(hit.record) as Record<string, string>;
                // Review rows can also carry a source address. Only a link has
                // resource IDs at both ends.
                const connection = hit.section === "Connections";
                const id = connection ? r.source : r.id || r.resourceId;
                const title = connection
                  ? [hit.linked || r.source, hit.destination || r.target].join(
                      " → ",
                    )
                  : r.name || r.resource || id || hit.section;
                const meta = [
                  hit.section,
                  hit.ownername || r.subscription || r.owner,
                  r.type || r.kind,
                  r.region,
                  r.rating,
                  r.code,
                  hit.linked && !connection ? hit.linked : "",
                ]
                  .filter(Boolean)
                  .join(" · ");
                const content = (
                  <>
                    <strong>{title}</strong>
                    <small>{meta}</small>
                    {id && <code>{id}</code>}
                  </>
                );
                return (
                  <div className="ct-hit" key={i}>
                    {id ? (
                      <button onClick={() => jump(id, r)}>{content}</button>
                    ) : (
                      <div>{content}</div>
                    )}
                    {connection && r.target && (
                      <button onClick={() => jump(r.target, r)}>
                        Open target
                      </button>
                    )}
                    <details>
                      <summary>Fields</summary>
                      <dl>
                        {Object.entries(r).map(([k, v]) => (
                          <React.Fragment key={k}>
                            <dt>{k}</dt>
                            <dd>
                              {typeof v === "object"
                                ? JSON.stringify(v)
                                : String(v)}
                            </dd>
                          </React.Fragment>
                        ))}
                      </dl>
                    </details>
                  </div>
                );
              })
            )}
          </div>
          <footer>
            <span role="status">
              {result?.total
                ? offset +
                  1 +
                  "–" +
                  (offset + result.rows.length) +
                  " of " +
                  result.total.toLocaleString()
                : ""}
            </span>
            <button disabled={!offset} onClick={() => change(offset - take)}>
              Previous
            </button>
            <button
              disabled={!result || offset + take >= result.total}
              onClick={() => change(offset + take)}
            >
              Next
            </button>
          </footer>
        </dialog>
      )}
    </>
  );
}
