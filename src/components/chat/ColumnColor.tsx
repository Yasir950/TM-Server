"use client";

import { useEffect, useRef, useState } from "react";
import { COLUMN_COLORS, columnTint } from "@/lib/tasks";
import { Icon } from "../icons";

// The palette button in a board column's header: a few light backgrounds, or the default. It opens over the column, which
// must be `relative`.
export function ColumnColor({ label, value, onChange, disabled }: { label: string; value?: string; onChange: (color: string | null) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", outside);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  const swatch = (name: string | null) => {
    const on = (value ?? null) === name;
    return (
      <button
        key={name ?? "default"}
        type="button"
        disabled={disabled}
        title={name ?? "default"}
        aria-label={`${name ?? "default"} background`}
        aria-pressed={on}
        onClick={() => {
          setOpen(false);
          if (!on) onChange(name);
        }}
        style={{ background: columnTint(name) ?? "var(--tm-surface)" }}
        className={`flex h-7 items-center justify-center rounded-lg border text-zinc-700 transition hover:border-tm-blue ${on ? "border-tm-blue" : "border-tm-line"}`}
      >
        {on && <Icon name="check" size={13} />}
      </button>
    );
  };
  return (
    <div ref={root} className="ml-auto flex">
      <button type="button" title="Column color" aria-label={`${label} column color`} aria-expanded={open} onClick={() => setOpen(!open)} className="rounded-md p-1 text-zinc-500 transition hover:bg-tm-card hover:text-tm-blue">
        <Icon name="palette" size={14} />
      </button>
      {open && (
        <div role="group" aria-label={`${label} column color`} className="tm-pop tm-float absolute inset-x-2 top-10 z-20 grid grid-cols-5 gap-1.5 rounded-xl bg-tm-card p-2">
          {[null, ...Object.keys(COLUMN_COLORS)].map(swatch)}
        </div>
      )}
    </div>
  );
}
