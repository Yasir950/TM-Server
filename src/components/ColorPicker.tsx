"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { inputBase, useDialogFocus } from "./ui";

// Hue 0-360, saturation and brightness 0-1
type Hsv = { h: number; s: number; v: number };

const clamp = (n: number, max = 1) => Math.min(Math.max(n, 0), max);

function toHex({ h, s, v }: Hsv) {
  const channel = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, "0");
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}

function fromHex(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const v = Math.max(r, g, b);
  const d = v - Math.min(r, g, b);
  const h = !d ? 0 : v === r ? ((g - b) / d + 6) % 6 : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: v ? d / v : 0, v };
}

// "0b105f", "#0B105F" or, once typing is done, the short "#15f"
function parseHex(text: string, short: boolean) {
  const t = text.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{6}$/.test(t)) return `#${t}`;
  return short && /^[0-9a-f]{3}$/.test(t) ? `#${t.replace(/./g, "$&$&")}` : null;
}

// Chrome, Edge and the desktop app only; the button is left out elsewhere
type EyeDropperWindow = Window & { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } };

const thumb = "pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white shadow-[0_0_0_1px_rgb(0_0_0/0.25),0_1px_4px_rgb(0_0_0/0.35)]";

// A swatch button that opens the picker. `value` and what `onChange` gets are always #rrggbb.
export function ColorPicker({ value, onChange, label, presets = [] }: { value: string; onChange: (hex: string) => void; label: string; presets?: [hex: string, name: string][] }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={`${label}, ${value}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="h-9 w-14 cursor-pointer rounded-lg border border-tm-line bg-tm-card p-1 transition hover:border-tm-line-strong"
      >
        <span className="block h-full w-full rounded-[5px] shadow-[inset_0_0_0_1px_rgb(0_0_0/0.1)]" style={{ background: value }} />
      </button>
      {open && createPortal(<Panel value={value.toLowerCase()} onChange={onChange} label={label} presets={presets} anchor={button} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function Panel({ value, onChange, label, presets, anchor, onClose }: { value: string; onChange: (hex: string) => void; label: string; presets: [string, string][]; anchor: React.RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement);
  useDialogFocus(box, opener);

  // The hex value alone forgets the hue of greys and black, so the last pick is kept while it still matches the value
  const [picked, setPicked] = useState(() => fromHex(value));
  const hsv = toHex(picked) === value ? picked : fromHex(value);
  const pick = (next: Hsv) => {
    setPicked(next);
    onChange(toHex(next));
  };
  const [draft, setDraft] = useState<string | null>(null); // the hex field while it is being typed in
  const commit = () => {
    const hex = draft !== null && parseHex(draft, true);
    if (hex) onChange(hex);
    setDraft(null);
  };

  // Under the button, or above it when there is no room, and following it when the page scrolls
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      const at = anchor.current?.getBoundingClientRect();
      if (!el || !at) return;
      const below = at.bottom + 8;
      const top = below + el.offsetHeight > window.innerHeight - 8 ? at.top - 8 - el.offsetHeight : below;
      el.style.top = `${Math.max(8, Math.min(top, window.innerHeight - el.offsetHeight - 8))}px`;
      el.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - el.offsetWidth - 8))}px`;
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor]);

  useEffect(() => {
    // A press on the button is left to its own click, which closes the picker
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [anchor, onClose]);

  // Press or drag: where the pointer is, as 0-1 across and down the element
  const drag = (move: (x: number, y: number) => void) => {
    const at = (e: React.PointerEvent<HTMLElement>) => {
      const r = e.currentTarget.getBoundingClientRect();
      move(clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height));
    };
    return {
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        if (e.button) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        at(e);
      },
      onPointerMove: (e: React.PointerEvent<HTMLElement>) => e.currentTarget.hasPointerCapture(e.pointerId) && at(e),
    };
  };
  // Arrow keys, ten times as far with Shift
  const arrows = (move: (x: number, y: number) => void) => (e: React.KeyboardEvent) => {
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!by) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    move(by[0] * step, by[1] * step);
  };

  const Dropper = (window as EyeDropperWindow).EyeDropper;
  const pure = toHex({ h: hsv.h, s: 1, v: 1 });
  return (
    <div ref={box} role="dialog" aria-label={label} tabIndex={-1} className="tm-pop tm-float fixed z-40 w-64 rounded-2xl bg-tm-card p-3">
      {presets.length > 0 && (
        <div className="mb-3 flex justify-between">
          {presets.map(([hex, name]) => (
            <button
              key={hex}
              type="button"
              title={name}
              aria-label={name}
              aria-pressed={hex === value}
              onClick={() => onChange(hex)}
              className={`h-6 w-6 rounded-full transition hover:scale-110 ${hex === value ? "ring-2 ring-tm-blue ring-offset-2 ring-offset-tm-card" : "shadow-[inset_0_0_0_1px_rgb(100_116_139/0.35)]"}`}
              style={{ background: hex }}
            />
          ))}
        </div>
      )}
      <div
        role="slider"
        tabIndex={0}
        aria-label="Saturation and brightness"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(hsv.s * 100)}
        aria-valuetext={`Saturation ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%`}
        className="relative h-40 cursor-crosshair touch-none rounded-xl"
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${pure})` }}
        {...drag((x, y) => pick({ ...hsv, s: x, v: 1 - y }))}
        onKeyDown={arrows((x, y) => pick({ ...hsv, s: clamp(hsv.s + x / 100), v: clamp(hsv.v + y / 100) }))}
      >
        <span className={thumb} style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: value }} />
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Hue"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv.h)}
        className="relative mt-3 h-3 cursor-pointer touch-none rounded-full"
        style={{ background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)" }}
        {...drag((x) => pick({ ...hsv, h: x * 360 }))}
        onKeyDown={arrows((x, y) => pick({ ...hsv, h: clamp(hsv.h + x + y, 360) }))}
      >
        <span className={`${thumb} top-1/2`} style={{ left: `${(hsv.h / 360) * 100}%`, background: pure }} />
      </div>
      <div className="mt-3 flex items-center gap-2">
        <input
          aria-label="Hex code"
          value={draft ?? value.toUpperCase()}
          onChange={(e) => {
            setDraft(e.target.value);
            const hex = parseHex(e.target.value, false);
            if (hex) onChange(hex);
          }}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), commit())}
          onFocus={(e) => e.target.select()}
          maxLength={9}
          spellCheck={false}
          autoComplete="off"
          className={`${inputBase} min-w-0 flex-1 font-mono`}
        />
        {Dropper && (
          <button
            type="button"
            title="Pick a color from the screen"
            aria-label="Pick a color from the screen"
            // Escape while picking rejects: the color stays as it was
            onClick={() => new Dropper().open().then((r) => onChange(r.sRGBHex.toLowerCase()), () => {})}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-tm-line text-zinc-500 transition hover:bg-tm-surface hover:text-tm-ink"
          >
            <Icon name="pipette" />
          </button>
        )}
      </div>
    </div>
  );
}
