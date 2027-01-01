"use client";

import { useEffect, useState } from "react";
import { friendlyError, supabase } from "@/lib/supabase";
import { PRO_PRICE, PRO_PRICE_YEARLY } from "@/lib/plans";
import { Modal, btn, btnGhost, showAlert } from "../ui";
import { Icon } from "../icons";
import { setAdminTab } from "./adminTab";
import { useChat } from "./store";

// The moments a Free workspace reaches a cap: what happened, and what Pro changes about it
export type Cap = "members" | "history" | "storage" | "call_size" | "channels";
const CAPS: Record<Cap, { title: string; hit: string; pro: string }> = {
  members: { title: "This workspace is full", hit: "The Free plan holds 10 members, the owner included.", pro: "Pro has no member limit." },
  history: { title: "Older messages are archived", hit: "The Free plan shows and searches the last 90 days. Older messages and their files are kept, not deleted.", pro: "Pro brings all of them back at once." },
  storage: { title: "File storage is full", hit: "This workspace has used the 5 GB of file storage on the Free plan.", pro: "Pro has 100 GB for every member, shared by the workspace." },
  call_size: { title: "This call is full", hit: "Group calls on the Free plan hold up to 3 people.", pro: "Pro has bigger group calls with no time limit." },
  channels: { title: "All 5 channels are in use", hit: "The Free plan has 5 channels, public and private together. You can archive one to make room.", pro: "Pro has unlimited channels." },
};
const PRICE = `$${PRO_PRICE} per user a month, or $${PRO_PRICE_YEARLY} per user a year.`;

/** Opens the prompt for a cap. Only for what someone just tried to do, never on its own. */
export const promptUpgrade = (cap: Cap) => window.dispatchEvent(new CustomEvent("tm-upgrade", { detail: cap }));

/** The cap a database error is about, if there is a prompt for it */
export const capOf = (error: { hint?: string | null } | null | undefined): Cap | null => {
  const cap = error?.hint?.startsWith("upgrade:") ? error.hint.slice(8) : "";
  return Object.hasOwn(CAPS, cap) ? (cap as Cap) : null;
};

/** Starts the workspace's one free trial. Resolves true once it runs. */
export function useStartTrial() {
  const { reload } = useChat();
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    const { error } = await supabase.rpc("start_trial");
    if (!error) await reload();
    setBusy(false);
    if (error) await showAlert(friendlyError(error), "The trial didn't start");
    return !error;
  };
  return { start, busy };
}

// The owner can act; everyone else is told who can
function Actions({ onDone, children }: { onDone?: () => void; children?: React.ReactNode }) {
  const { me, plan, setView } = useChat();
  const trial = useStartTrial();
  if (me.role !== "owner")
    return (
      <>
        <p className="mt-2 text-sm text-zinc-600">The workspace owner can upgrade.</p>
        {children && <div className="mt-4 flex justify-end">{children}</div>}
      </>
    );
  const upgrade = () => {
    localStorage.setItem("tm-plan-intent", "pro");
    setAdminTab("plan");
    setView("admin");
    window.dispatchEvent(new Event("tm-plan-ask"));
    onDone?.();
  };
  return (
    <div className="mt-4 flex flex-wrap justify-end gap-2">
      {children}
      {plan?.can_start_trial && (
        <button type="button" className={btnGhost} disabled={trial.busy} onClick={async () => (await trial.start()) && onDone?.()}>
          {trial.busy ? "Starting…" : "Try Pro free for 14 days"}
        </button>
      )}
      <button type="button" className={btn} onClick={upgrade}>
        Upgrade to Pro
      </button>
    </div>
  );
}

/** The same message inside a page or dialog. Shows only on the Free limits. */
export function UpgradeNote({ cap, extra, onDone }: { cap: Cap; extra?: string; onDone?: () => void }) {
  const { plan } = useChat();
  if (plan?.id !== "free") return null;
  const c = CAPS[cap];
  return (
    <div className="rounded-xl bg-tm-surface p-3 text-left text-sm text-zinc-600">
      <p>
        {c.hit} {extra} <b className="font-medium">{c.pro}</b> {PRICE}
      </p>
      <Actions onDone={onDone} />
    </div>
  );
}

/** Mounted once: shows the prompt promptUpgrade() asks for */
export function UpgradePrompt() {
  const { plan } = useChat();
  const [cap, setCap] = useState<Cap | null>(null);
  useEffect(() => {
    const open = (e: Event) => setCap((e as CustomEvent<Cap>).detail);
    window.addEventListener("tm-upgrade", open);
    return () => window.removeEventListener("tm-upgrade", open);
  }, []);
  if (!cap || plan?.id !== "free") return null;
  const close = () => setCap(null);
  return (
    <Modal title={CAPS[cap].title} onClose={close}>
      <p className="text-sm text-zinc-600">{CAPS[cap].hit}</p>
      <p className="mt-2 text-sm text-zinc-600">
        <b className="font-medium">{CAPS[cap].pro}</b> {PRICE}
      </p>
      <Actions onDone={close}>
        <button type="button" className={btnGhost} onClick={close}>
          Not now
        </button>
      </Actions>
    </Modal>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

/** One line above the app for the owner: a failed payment, the last days of a trial, or a workspace that left Pro */
export function PlanBanner() {
  const { me, plan, setView } = useChat();
  // Closed until the plan changes again; a failed payment stays, since the workspace is about to lose Pro
  const key = `tm-plan-banner-${me.current_company_id}`;
  const [closed, setClosed] = useState(() => localStorage.getItem(key));
  const [now] = useState(() => Date.now());
  if (me.role !== "owner" || !plan) return null;
  const { state, grace_ends_at: grace, trial_ends_at: trial } = plan;
  const text =
    state === "grace" && grace
      ? `Your last payment failed. Pro keeps working until ${day(grace)}.`
      : state === "trial" && trial && Date.parse(trial) - now < 3 * 86400_000
        ? `Your Pro trial ends ${day(trial)}. After that the Free limits apply and nothing is deleted.`
        : state === "downgraded"
          ? "This workspace has the Free limits. Nothing was deleted, and everything comes back with Pro."
          : "";
  const id = `${state}:${trial ?? ""}`;
  if (!text || (state !== "grace" && closed === id)) return null;
  return (
    <div role="status" className={`flex shrink-0 items-center gap-3 px-4 py-2 text-sm ${state === "grace" ? "bg-red-600 text-white" : "bg-tm-blue-light text-tm-blue-dark"}`}>
      <span className="min-w-0 flex-1">{text}</span>
      <button className="shrink-0 font-semibold underline" onClick={() => (setAdminTab("plan"), setView("admin"))}>
        {state === "grace" ? "Update card" : "See plan"}
      </button>
      {state !== "grace" && (
        <button
          aria-label="Dismiss"
          title="Dismiss"
          onClick={() => {
            localStorage.setItem(key, id);
            setClosed(id);
          }}
        >
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}
