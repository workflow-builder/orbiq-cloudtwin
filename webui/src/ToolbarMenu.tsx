import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// Put menus outside scrollable graph and table panes so neither pane resizes.
export function ToolbarMenu({
  title,
  label,
  children,
  active = false,
}: {
  title: string;
  label: string;
  children: React.ReactNode;
  active?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null);
  const id = React.useId();
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      if (!anchor.current || !panel.current) return;
      const a = anchor.current.getBoundingClientRect(),
        menu = panel.current;
      const above = a.top - 12,
        below = innerHeight - a.bottom - 12;
      const up = below < 260 && above > below;
      menu.style.maxHeight =
        Math.min(380, Math.max(80, up ? above : below)) + "px";
      menu.style.left =
        Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, a.left)) + "px";
      menu.style.top =
        (up ? a.top - menu.offsetHeight - 5 : a.bottom + 5) + "px";
    };
    place();
    panel.current
      ?.querySelector<HTMLElement>(
        'input[type="search"],button:not([disabled])',
      )
      ?.focus({ preventScroll: true });
    const resize = new ResizeObserver(place);
    if (panel.current) resize.observe(panel.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (
        !panel.current?.contains(e.target as Node) &&
        !anchor.current?.contains(e.target as Node)
      )
        setOpen(false);
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        anchor.current?.focus();
      }
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <>
      <button
        type="button"
        ref={anchor}
        aria-controls={open ? id : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={active ? "ct-filtered" : ""}
        onClick={() => setOpen(!open)}
      >
        {label} ▾
      </button>
      {open &&
        createPortal(
          <div
            role="dialog"
            aria-label={title}
            id={id}
            className="ct-toolbar-menu"
            ref={panel}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}

export function ResourcesMenu({
  counts,
  hidden,
  change,
}: {
  counts: Map<string, number>;
  hidden: string[];
  change: (v: string[]) => void;
}) {
  const [filter, setFilter] = useState("");
  const types = Array.from(counts.keys()).sort(
    (a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b),
  );
  const off = new Set(hidden);
  const n = types.filter((t) => off.has(t)).length;
  return (
    <ToolbarMenu
      title="Diagram resources"
      active={n > 0}
      label={n ? "Resources (" + n + " hidden)" : "Resources"}
    >
      <div className="ct-pop-head">
        <b>Diagram resources</b>
        <button onClick={() => change([])}>All</button>
        <button onClick={() => change(types)}>None</button>
      </div>
      <input
        type="search"
        value={filter}
        placeholder="Filter types"
        aria-label="Filter diagram types"
        onChange={(e) => setFilter(e.target.value)}
      />
      <div className="ct-pop-list">
        {types
          .filter((t) => t.toLowerCase().includes(filter.toLowerCase()))
          .map((t) => (
            <label key={t}>
              <input
                type="checkbox"
                checked={!off.has(t)}
                onChange={() =>
                  change(
                    off.has(t) ? hidden.filter((h) => h !== t) : [...hidden, t],
                  )
                }
              />
              <span>{t}</span>
              <small>{counts.get(t)}</small>
            </label>
          ))}
      </div>
      <small>Counts follow the current scope. Tables keep all types.</small>
    </ToolbarMenu>
  );
}
