"use client";

import { useCallback, useEffect, useMemo, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { supabase, displayName, activeStatus, inDnd, type Profile } from "@/lib/supabase";
import { APP_NAME, RAIL } from "@/lib/brand";
import { useCustomEmoji } from "@/lib/emoji";
import { timeOrDay, type MentionUsers } from "@/lib/format";
import { Icon } from "./icons";

// Avatar backgrounds: the brand blues plus a few darker companions, all readable under white initials
const palette = ["#0563ce", "#0b105f", "#1008d9", "#0a84c6", "#3b5bdb", "#0e7490"];
export const avatarColor = (profile?: Profile) => palette[(profile?.id.charCodeAt(0) ?? 0) % palette.length];

// Lowercased username -> what an @mention chip shows; a mention of `meId` gets the amber "that's you" pill
export const mentionUsers = (profiles: Record<string, Profile>, meId?: string): MentionUsers =>
  new Map(Object.values(profiles).map((p) => [p.username.toLowerCase(), { id: p.id, name: displayName(p), avatar: p.avatar_url, color: avatarColor(p), self: p.id === meId }]));

// A custom status and Do Not Disturb are checked against the clock as they render, so nothing redrew them when
// they ran out: the emoji or the moon stayed up until something else changed. This re-renders at the earlier of the
// two expiry times (and again at the later one).
export function useExpiry(profile?: Profile) {
  const [tick, setTick] = useState(0);
  const status = profile?.status_expires_at;
  const dnd = profile?.dnd_until;
  useEffect(() => {
    const waits = [status, dnd].map((t) => (t ? Date.parse(t) - Date.now() : NaN)).filter((ms) => ms > 0);
    if (!waits.length) return;
    // setTimeout overflows past ~24.8 days; a longer wait just checks again then
    const t = setTimeout(() => setTick((n) => n + 1), Math.min(Math.min(...waits) + 50, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [status, dnd, tick]);
}

// Shown to others too, like Slack's "z" on the presence dot, so they know a message won't reach this person right away
export const dndTitle = (p?: Profile) => (p?.dnd_until ? `Notifications paused until ${timeOrDay(p.dnd_until)}` : "Notifications paused");

export function Avatar({ profile, size = 36, online, away }: { profile?: Profile; size?: number; online?: boolean; away?: boolean }) {
  const name = displayName(profile);
  const color = avatarColor(profile);
  useExpiry(online === undefined ? undefined : profile);
  const dnd = online !== undefined && inDnd(profile);
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      {profile?.avatar_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={profile.avatar_url} alt="" className="h-full w-full rounded-[30%] object-cover" />
      ) : (
        <div
          className="flex h-full w-full items-center justify-center rounded-[30%] font-semibold text-white"
          style={{ background: color, fontSize: size * 0.42 }}
        >
          {name.charAt(0).toUpperCase()}
        </div>
      )}
      {online !== undefined && (
        <span
          title={dnd ? dndTitle(profile) : undefined}
          className={`absolute -right-0.5 -bottom-0.5 flex h-3 w-3 items-center justify-center rounded-full border-2 border-tm-ring transition-colors ${
            online && !away ? "bg-tm-green" : online ? "bg-amber-400" : "bg-zinc-300"
          }`}
        >
          {dnd && (
            <>
              <span aria-hidden className="text-[7px] leading-none font-bold text-white">z</span>
              <span className="sr-only">{dndTitle(profile)}</span>
            </>
          )}
        </span>
      )}
    </div>
  );
}

// A person's custom status: the emoji (text on hover), or emoji + text when there's room
// With room for text (the DM header, member lists), Do Not Disturb shows too, as a moon
export function StatusBadge({ profile, withText }: { profile?: Profile; withText?: boolean }) {
  useExpiry(profile);
  const s = activeStatus(profile);
  const dnd = withText && inDnd(profile) && (
    <span title={dndTitle(profile)} className="inline-flex shrink-0 text-zinc-400">
      <Icon name="moon" size={14} />
      <span className="sr-only">{dndTitle(profile)}</span>
    </span>
  );
  if (!s) return dnd || null;
  return (
    <span title={s.text} className="inline-flex min-w-0 shrink items-center gap-1">
      {s.emoji ? <span className="shrink-0">{s.emoji}</span> : <Icon name="messages" size={14} className="text-zinc-400" />}
      {withText && s.text && <span className="truncate text-sm font-normal text-zinc-500">{s.text}</span>}
      {dnd}
    </span>
  );
}

// The horizontal logo (app icon + Midnight wordmark, public/asset/Logo.svg), scaled by height. `light` forces the
// reverse artwork (for dark backgrounds) on or off; left out, it follows the theme: the white wordmark in dark mode,
// where the navy one disappeared into the background (sign-in and sign-up). CSS picks the image, so it is right
// from the first paint, before React knows the theme.
export function Logo({ height = 40, light }: { height?: number; light?: boolean }) {
  const img = (reverse: boolean, className = "") => (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={reverse ? "/asset/LogoReverse.svg" : "/asset/Logo.svg"}
      alt={APP_NAME}
      height={height}
      width={height * 4}
      className={`shrink-0 select-none ${className}`}
      style={{ height, width: "auto" }}
    />
  );
  if (light !== undefined) return img(light);
  return (
    <>
      {img(false, "tm-logo-day")}
      {img(true, "tm-logo-night")}
    </>
  );
}

// The app icon on its own; `animated` has a soft highlight sweep across it once a minute
export function Mark({ size = 24, className = "", animated }: { size?: number; className?: string; animated?: boolean }) {
  const src = animated ? "/asset/AppIconAnimated.svg" : "/asset/AppIcon.svg";
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" width={size} height={size} className={`shrink-0 select-none ${className}`} />;
}

// Full-screen loader shown while the app works out who is signed in: the app icon breathes
export function LoadingScreen() {
  return (
    <div role="status" aria-label="Loading" className="tm-fade tm-screen flex flex-col items-center justify-center gap-5 bg-tm-card">
      <Mark size={72} className="tm-loader" animated />
      <span className="tm-loader-name text-lg font-bold tracking-[-0.02em] text-tm-navy">{APP_NAME}</span>
    </div>
  );
}

// Docked right pane beside the conversation, like Slack's profile and channel details: the main view narrows to make room.
// The wide one (channel details) docks only from xl; narrower windows show it in the conversation's place (Chat.tsx).
export function SidePanel({ title, onClose, children, wide }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <aside
      className={`tm-slide-in flex min-w-0 flex-1 flex-col overflow-hidden bg-tm-card max-md:pb-[env(safe-area-inset-bottom)] md:border-l md:border-tm-line ${wide ? "xl:w-[460px] xl:flex-none xl:shrink-0" : "lg:w-[400px] lg:flex-none lg:shrink-0"}`}
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-tm-line px-3 md:px-5">
        <h2 className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-lg font-semibold">{title}</h2>
        <button onClick={onClose} className="tm-hit rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700" aria-label="Close">
          ✕
        </button>
      </header>
      <div className="flex-1 overflow-y-auto p-4 md:p-5">{children}</div>
    </aside>
  );
}

// Tab and Shift+Tab stay inside the dialog; focus moves into it on open and back to what opened it on close
const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
// `opener` is read before the dialog renders: by the time effects run, an autoFocus field inside it already has focus
// React focuses an autoFocus field itself and never writes the autofocus attribute, so `[autofocus]` finds nothing.
// The field it focused is remembered instead: when the effect runs again (React's development double run, after the
// cleanup handed focus back to the opener) focus goes back to that field, not to the dialog box.
export function useDialogFocus(ref: React.RefObject<HTMLElement | null>, opener: Element | null) {
  const initial = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const box = ref.current;
    const doc = box?.ownerDocument ?? document;
    // Not `instanceof HTMLElement`: a dialog in the call window belongs to that window's document and classes
    const focused = doc.activeElement as HTMLElement | null;
    if (box && focused && focused !== box && box.contains(focused)) initial.current ??= focused;
    else if (box) (initial.current && box.contains(initial.current) ? initial.current : (box.querySelector<HTMLElement>("[autofocus]") ?? box)).focus();
    const trap = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !box) return;
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (doc.activeElement === first || doc.activeElement === box)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && doc.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    box?.addEventListener("keydown", trap);
    return () => {
      box?.removeEventListener("keydown", trap);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [ref, opener]);
}

export function Modal(props: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean | "xl" }) {
  // Rendered into the <body> of the document it was opened in (the call window has its own), so it never takes on
  // the colors or stacking of the place that opened it, such as the navy sidebar
  const marker = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement));
  useLayoutEffect(() => setHost(marker.current?.ownerDocument.body ?? null), []);
  return (
    <>
      <span ref={marker} hidden />
      {host && createPortal(<ModalBox {...props} opener={opener} />, host)}
    </>
  );
}

// Dialogs open right now, newest last
const openDialogs: HTMLElement[] = [];

function ModalBox({ title, onClose, children, wide, opener }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean | "xl"; opener: Element | null }) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogFocus(box, opener);
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    openDialogs.push(el);
    const win = el.ownerDocument.defaultView ?? window;
    // Escape closes only the dialog on top: a confirm over a form closes the confirm, not both
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && openDialogs[openDialogs.length - 1] === el && close.current();
    win.addEventListener("keydown", onKey);
    return () => {
      win.removeEventListener("keydown", onKey);
      openDialogs.splice(openDialogs.indexOf(el), 1);
    };
  }, []);
  return (
    // React passes events from a portal up to the component that rendered it, so clicks and keys in a dialog opened
    // from a list row, the main view or the profile pane reached their handlers (and page shortcuts) underneath.
    // Escape still goes through, to the listener above.
    <div
      className="tm-fade fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/25 p-3 pt-[max(6vh,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-[2px] md:p-4 md:pt-[10vh]"
      onMouseDown={onClose}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`tm-pop tm-float w-full rounded-2xl bg-tm-card focus:outline-none ${wide === "xl" ? "max-w-4xl" : wide ? "max-w-2xl" : "max-w-lg"}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-3 sm:px-6 sm:pt-5">
          <h2 id={titleId} className="min-w-0 text-lg font-semibold break-words">{title}</h2>
          <button onClick={onClose} className="tm-hit shrink-0 rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700" aria-label="Close">
            ✕
          </button>
        </div>
        <div className="px-4 pb-4 sm:px-6 sm:pb-6">{children}</div>
      </div>
    </div>
  );
}

// window.prompt() as a dialog of the app's own: the desktop app (Electron) has no prompt(). Resolves with the text or null.
// `expect` makes it a type-to-confirm dialog for destructive actions: the (red, when `danger`) confirm button stays
// disabled until the text matches, so a typo no longer closes the dialog with nothing happening and no word why.
type AskTextOptions = { confirmLabel?: string; danger?: boolean; expect?: string };
export function askText(title: string, message: string, placeholder = "", options: AskTextOptions = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const host = document.body.appendChild(document.createElement("div"));
    import("react-dom/client").then(({ createRoot }) => {
      const root = createRoot(host);
      const done = (v: string | null) => {
        root.unmount();
        host.remove();
        resolve(v);
      };
      root.render(<AskText title={title} message={message} placeholder={placeholder} done={done} {...options} />);
    });
  });
}

// window.confirm() as a dialog of the app's own. The native one returns false without showing anything when the
// browser suppresses dialogs (embedded views, automation, "prevent this page from creating dialogs"), which made
// every delete silently do nothing. Resolves true only when the person presses the confirm button.
export function askConfirm(message: string, { title = "Are you sure?", confirmLabel = "OK", cancelLabel = "Cancel", danger = false, cancel = true } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const host = document.body.appendChild(document.createElement("div"));
    import("react-dom/client").then(({ createRoot }) => {
      const root = createRoot(host);
      const done = (v: boolean) => {
        root.unmount();
        host.remove();
        resolve(v);
      };
      root.render(
        <Modal title={title} onClose={() => done(false)}>
          {/* Names in the message (a project, a file) can be one long word that would run out of the dialog */}
          <p className="text-sm text-zinc-600 [overflow-wrap:anywhere]">{message}</p>
          <div className="mt-5 flex justify-end gap-2">
            {cancel && (
              <button type="button" className={btnGhost} onClick={() => done(false)}>
                {cancelLabel}
              </button>
            )}
            <button type="button" autoFocus className={danger ? btnDanger : btn} onClick={() => done(true)}>
              {confirmLabel}
            </button>
          </div>
        </Modal>,
      );
    });
  });
}

// window.alert() as a dialog of the app's own, for the same reason as askConfirm
export function showAlert(message: string, title = "Something went wrong"): Promise<void> {
  return askConfirm(message, { title, confirmLabel: "OK", cancel: false }).then(() => undefined);
}

function AskText({ title, message, placeholder, done, confirmLabel = "OK", danger, expect }: AskTextOptions & { title: string; message: string; placeholder: string; done: (v: string | null) => void }) {
  const [v, setV] = useState("");
  const ok = expect === undefined ? !!v.trim() : v.trim() === expect;
  return (
    <Modal title={title} onClose={() => done(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) done(expect === undefined ? v : v.trim());
        }}
      >
        <p className="text-sm text-zinc-600 [overflow-wrap:anywhere]">{message}</p>
        <input autoFocus className={`${input} mt-3`} value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className={btnGhost} onClick={() => done(null)}>
            Cancel
          </button>
          <button className={danger ? btnDanger : btn} disabled={!ok}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export const btn =
  "rounded-xl bg-tm-blue px-4 py-2 text-sm font-semibold text-tm-on-blue transition hover:bg-tm-blue-dark active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100";
// A separate constant, not btn plus bg-red-600: both background classes would be on the element and Tailwind's own
// order (not the order in className) picks the winner, which left every "danger" confirm button blue
export const btnDanger =
  "rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-700 active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100";
export const btnGhost = "rounded-xl border border-tm-line bg-tm-card px-4 py-2 text-sm font-medium transition hover:bg-tm-surface active:scale-[0.98]";
// inputBase has no width, for fields that set their own (w-24, w-auto, …): w-full would otherwise win over them
export const inputBase =
  "rounded-xl border border-tm-line bg-tm-surface px-3.5 py-2.5 text-sm outline-none transition focus:border-tm-blue/50 focus:bg-tm-card focus:ring-4 focus:ring-tm-blue/10";
export const input = `w-full ${inputBase}`;

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="mb-4 flex gap-1 rounded-xl bg-tm-surface p-1">
      {tabs.map(([id, label]) => (
        <button
          key={id}
          onClick={() => onChange(id)}
          className={`min-w-0 flex-1 rounded-lg px-1.5 py-1.5 text-sm font-medium whitespace-nowrap transition sm:px-3 ${value === id ? "tm-raised bg-tm-card text-tm-blue" : "text-zinc-500 hover:text-zinc-800"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

// Placeholder block shown while content loads; size and shape come from className
export const Skeleton = ({ className = "", style }: { className?: string; style?: React.CSSProperties }) => (
  <div className={`animate-pulse rounded-md bg-zinc-200/70 motion-reduce:animate-none ${className}`} style={style} />
);

// Varied line widths so stacked placeholders don't look like a grid
const widths = ["w-3/4", "w-1/2", "w-2/3", "w-5/6", "w-2/5"];

// Message rows: avatar, name + time, a line or two of body (matches MessageItem's spacing)
export function MessageSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading messages">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex gap-3 px-6 pt-2.5 pb-1">
          <Skeleton className="h-9 w-9 shrink-0 rounded-[30%]" />
          <div className="flex-1 space-y-2 pt-0.5">
            <div className="flex gap-2">
              <Skeleton className="h-3.5 w-28" />
              <Skeleton className="h-3.5 w-10" />
            </div>
            <Skeleton className={`h-3.5 ${widths[i % widths.length]}`} />
            {i % 3 === 0 && <Skeleton className={`h-3.5 ${widths[(i + 2) % widths.length]}`} />}
          </div>
        </div>
      ))}
    </div>
  );
}

// Bordered result cards, as in the Threads, Saved, Search and Reminders views
export function CardSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-2" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex gap-3 rounded-2xl border border-tm-line bg-tm-card p-4">
          <Skeleton className="h-[34px] w-[34px] shrink-0 rounded-[30%]" />
          <div className="flex-1 space-y-2 pt-0.5">
            <Skeleton className="h-3.5 w-40" />
            <Skeleton className={`h-3.5 ${widths[i % widths.length]}`} />
          </div>
        </div>
      ))}
    </div>
  );
}

// Compact list rows: icon/avatar and two short lines, for sidebar panels and modal lists
export function RowSkeleton({ count = 5, size = 32 }: { count?: number; size?: number }) {
  return (
    <div className="space-y-1" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-2.5 px-2.5 py-2">
          {size > 0 && <Skeleton className="shrink-0 rounded-lg" style={{ width: size, height: size }} />}
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3 w-24" />
            <Skeleton className={`h-3 ${widths[i % widths.length]}`} />
          </div>
        </div>
      ))}
    </div>
  );
}

// The whole app frame while the workspace boots: top bar, rail, sidebar and a conversation
export function AppSkeleton() {
  return (
    <div className="flex h-full flex-col" style={{ background: RAIL }} aria-busy="true" aria-label="Loading">
      <div className="flex h-12 shrink-0 items-center gap-4 px-4">
        <div className="h-8 w-8 shrink-0 animate-pulse rounded-[25%] bg-white/15 motion-reduce:animate-none" />
        <div className="mx-auto h-8 w-full max-w-xl animate-pulse rounded-xl bg-white/10 motion-reduce:animate-none" />
        <div className="h-[30px] w-[30px] shrink-0 animate-pulse rounded-[30%] bg-white/15 motion-reduce:animate-none" />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="hidden w-12 shrink-0 flex-col items-center gap-2 pt-3 md:flex">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-9 w-9 animate-pulse rounded-xl bg-white/10 motion-reduce:animate-none" />
          ))}
        </div>
        <div className="flex min-w-0 flex-1 bg-tm-surface md:gap-2 md:rounded-tl-2xl md:p-2">
          <div className="w-full shrink-0 space-y-2 px-2 pt-3 md:w-64 md:p-0 md:pt-1.5">
            <Skeleton className="mx-2.5 mb-4 h-6 w-32" />
            {Array.from({ length: 9 }, (_, i) => (
              <div key={i} className={`flex items-center gap-2.5 px-2.5 py-1 ${i === 4 ? "mt-6" : ""}`}>
                <Skeleton className="h-4 w-4 shrink-0" />
                <Skeleton className={`h-3.5 ${widths[i % widths.length]}`} />
              </div>
            ))}
          </div>
          <div className="tm-raised hidden min-w-0 flex-1 flex-col overflow-hidden bg-tm-card md:flex md:rounded-2xl">
            <div className="flex h-14 shrink-0 items-center border-b border-tm-line px-6">
              <Skeleton className="h-5 w-40" />
            </div>
            <div className="flex-1 overflow-hidden pt-2">
              <MessageSkeleton count={7} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const EmojiPicker = dynamic(() => import("emoji-picker-react"), { ssr: false });

// `toggle`: the button that opens the picker. A press on it is left to its own click, which closes the picker;
// counted as a click outside, the picker closed on mousedown and the click opened it again.
// plain: without the workspace's own emoji
export function EmojiPopover({ onPick, onClose, className = "", toggle, plain }: { plain?: boolean; onPick: (emoji: string) => void; onClose: () => void; className?: string; toggle?: React.RefObject<HTMLElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const custom = useCustomEmoji();
  const customEmojis = useMemo(() => Object.entries(custom).map(([name, imgUrl]) => ({ id: name, names: [name], imgUrl })), [custom]);
  useEffect(() => {
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && !toggle?.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [onClose, toggle]);
  return (
    // Phones: pinned to the bottom of the screen like a sheet, since a 380px picker beside a message gets cut off
    <div
      ref={ref}
      className={`tm-pop tm-float absolute z-40 overflow-hidden rounded-2xl ${className} max-sm:fixed max-sm:top-auto max-sm:right-auto max-sm:bottom-[max(0.5rem,env(safe-area-inset-bottom))] max-sm:left-1/2 max-sm:-translate-x-1/2`}
    >
      <EmojiPicker customEmojis={plain ? undefined : customEmojis} onEmojiClick={(e) => onPick(e.isCustom ? `:${e.names[0]}:` : e.emoji)} theme={(document.documentElement.dataset.theme === "dark" ? "dark" : "light") as never} lazyLoadEmojis previewConfig={{ showPreview: false }} width="min(320px, calc(100vw - 2rem))" height={380} />
    </div>
  );
}

// Signed URLs last an hour; a cached one is reused until 5 minutes before it runs out, then signed again
const SIGNED_TTL = 3600;
const urlCache = new Map<string, { url: string; exp: number }>();
const freshUrl = (key: string) => {
  const hit = urlCache.get(key);
  return hit && hit.exp - Date.now() > 5 * 60_000 ? hit : undefined;
};

// With download set, the link saves the file under that name (object keys only carry a sanitized one).
// Returns the URL and `resign`, for an <img> or <video> whose URL failed to load (expired while the page was open).
export function useSignedUrl(path: string, download?: string, bucket = "attachments") {
  const key = `${bucket}/${path}${download ? `\n${download}` : ""}`;
  const [url, setUrl] = useState(() => freshUrl(key)?.url ?? null);
  const [attempt, setAttempt] = useState(0);
  const retried = useRef<string | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // File links get a new URL before the old one expires. Media keeps the URL it loaded with (a new src would
    // restart playback) and calls resign if it later fails.
    const schedule = (exp: number) => {
      if (download) timer = setTimeout(load, Math.max(exp - Date.now() - 5 * 60_000, 1000));
    };
    function load() {
      const hit = freshUrl(key);
      if (hit) {
        setUrl(hit.url);
        schedule(hit.exp);
        return;
      }
      supabase.storage
        .from(bucket)
        .createSignedUrl(path, SIGNED_TTL, download ? { download } : undefined)
        .then(({ data }) => {
          if (!live || !data) return;
          const exp = Date.now() + SIGNED_TTL * 1000;
          urlCache.set(key, { url: data.signedUrl, exp });
          setUrl(data.signedUrl);
          schedule(exp);
        });
    }
    load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, path, download, bucket, attempt]);
  // One retry per URL, so a file that is really gone doesn't loop
  const resign = useCallback(() => {
    if (!url || retried.current === url) return;
    retried.current = url;
    if (urlCache.get(key)?.url === url) urlCache.delete(key);
    setAttempt((a) => a + 1);
  }, [key, url]);
  return [url, resign] as const;
}

// Saves an attachment without leaving the app: a fresh short-lived URL whose response says "attachment"
// (a cross-origin <a download> is ignored by browsers and would open the file in this tab instead)
export async function downloadAttachment(path: string, name: string, bucket = "attachments") {
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, 60, { download: name });
  if (error || !data) return showAlert(`Couldn't download ${name}: ${error?.message ?? "unknown error"}`);
  const a = Object.assign(document.createElement("a"), { href: data.signedUrl, rel: "noopener" });
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// An image over the page. Esc closes only this, not the dialog it was opened from.
export function ImageViewer({ url, path, name, bucket, onError, onClose }: { url: string; path: string; name: string; bucket?: string; onError: () => void; onClose: () => void }) {
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label={name} className="tm-fade fixed inset-0 z-50 flex flex-col bg-slate-950/85 backdrop-blur-sm" onClick={onClose}>
      <div className="flex items-center justify-between px-5 py-3 text-sm text-white/80" onClick={(e) => e.stopPropagation()}>
        <span className="truncate">{name}</span>
        <div className="flex gap-2">
          <button onClick={() => downloadAttachment(path, name, bucket)} className="rounded-lg px-3 py-1 transition hover:bg-white/10">
            Download
          </button>
          <button onClick={onClose} aria-label="Close" autoFocus className="rounded-lg px-3 py-1 transition hover:bg-white/10">
            ✕
          </button>
        </div>
      </div>
      <div className="flex flex-1 items-center justify-center overflow-auto p-6">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt={name}
          onError={onError}
          onClick={(e) => {
            e.stopPropagation();
            setZoom(!zoom);
          }}
          className={`tm-pop rounded-lg transition-transform duration-300 ${zoom ? "max-w-none scale-150 cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain"}`}
        />
      </div>
    </div>
  );
}
