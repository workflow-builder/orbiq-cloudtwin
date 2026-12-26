import React, { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import {
  hierarchyLabels,
  isOwner,
  labels,
  type Browse,
  type Snapshot,
} from "./model";
import { useScrollRows } from "./ScrollRows";
import type { WalkStart } from "./ResourceWalk";

type Hit = {
  section: string;
  record: string;
  linked?: string;
  destination?: string;
  ownername?: string;
  targetowner?: string;
};
type Results = { total: number; rows: Hit[] };
const take = 30;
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
  const buckets: Hit[][] = [[], [], [], [], []];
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
    const source = resources.get(id);
    const branch = String(
      source?.owner ??
        row.owner ??
        (source && isOwner(source) ? id : snap.account),
    );
    const target = connection ? resources.get(String(row.target)) : undefined;
    const targetbranch =
      target?.owner ?? (target && isOwner(target) ? target.id : undefined);
    const ownername = resources.get(branch)?.name;
    const targetowner = targetbranch
      ? resources.get(targetbranch)?.name
      : undefined;
    const record = JSON.stringify(row);
    const text = [
      section,
      record,
      linked,
      destination,
      branch,
      ownername,
      targetbranch,
      targetowner,
    ]
      .join(" ")
      .toLowerCase();
    if (!words.every((w) => text.includes(w))) return;
    const rank =
      query &&
      [id, row.name].some((v) => String(v ?? "").toLowerCase() === query)
        ? section === "Resources"
          ? 0
          : 1
        : section === "Resources"
          ? 2
          : section === "Findings"
            ? 3
            : 4;
    if (buckets[rank].length < offset + take)
      buckets[rank].push({
        section,
        record,
        linked,
        destination,
        ownername,
        targetowner,
      });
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
    [group, filter] = useState("");
  const query = text.trim().toLowerCase();
  const invalid = query.split(/\s+/).length > 16;
  function show() {
    filter("");
    type("");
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
  const readLocal: Browse = async <T,>(request: Record<string, unknown>) =>
    local(snap, query, group, Number(request.offset)) as T;
  const {
    data: result,
    error: failed,
    retry,
    marker,
    key,
  } = useScrollRows<Hit>(
    browse ?? readLocal,
    mode && !invalid
      ? {
          id: snap.id,
          op: "preset",
          table: "lookup",
          resource: group,
          search: query,
          take,
        }
      : null,
  );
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
              placeholder={`Resource, ${hierarchyLabels[snap.provider].leaf.toLowerCase()} name or ID, region, finding…`}
              value={text}
              maxLength={512}
              onChange={(e) => {
                type(e.target.value);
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
          <div className="ct-hits" key={key}>
            {invalid ? (
              "Use up to 16 words."
            ) : failed ? (
              <button onClick={retry}>Retry search</button>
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
                  connection &&
                  hit.targetowner &&
                  hit.targetowner !== hit.ownername
                    ? "Target · " + hit.targetowner
                    : "",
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
            {marker}
          </div>
          <footer>
            <span role="status">
              {result?.total
                ? result.rows.length.toLocaleString() +
                  " of " +
                  result.total.toLocaleString() +
                  " records"
                : ""}
            </span>
          </footer>
        </dialog>
      )}
    </>
  );
}
