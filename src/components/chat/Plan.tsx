"use client";

import { useEffect, useRef, useState } from "react";
import { supabase, companyHeaders, fmtBytes, isAdmin, type Plan } from "@/lib/supabase";
import { PRO_PRICE, PRO_PRICE_YEARLY } from "@/lib/plans";
import { btn, btnGhost } from "../ui";
import { Icon } from "../icons";
import { useChat } from "./store";
import { useStartTrial } from "./Upgrade";

// The company's row of public.company_billing; only admins can read it. status is null before the first payment
type Billing = {
  status: string | null;
  billing_interval: "month" | "year" | null;
  // Paid for in this period, and what the next invoice bills
  seats: number | null;
  next_seats: number | null;
  next_interval: "month" | "year" | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
};
const SUBSCRIBED = ["active", "trialing", "past_due"];

type Usage = { members: number; guests: number; seats: number; channels: number; storage_bytes: number; storage_quota: number; webhooks: number; workflows: number };

const features: [keyof Plan, string][] = [
  ["guests", "Guest accounts"],
  ["roles", "Admin role and permissions"],
  ["meeting_scheduling", "Meeting scheduling"],
  ["reminders", "Reminders"],
  ["group_screen_share", "Screen sharing in group calls"],
  // One flag covers both AI features (/api/ai/summarize and /api/ai/rewrite)
  ["ai_summaries", "AI summaries and writing help"],
  ["events_api", "Events API"],
  ["dlp", "Data loss prevention"],
  ["audit_log", "Audit log"],
  ["custom_retention", "Custom message retention"],
  ["employee_tracking", "Employee tracker"],
];

// After "Start on Pro" on the pricing page: once the new company exists, an admin is taken to Admin > Plan, where the
// card opens the payment options (a new company always starts on Free).
// Coming back from Stripe (?billing=…) also opens Admin > Plan, and after a payment refreshes until the webhook has
// stored the subscription, which usually takes a second or two.
export function PlanIntent() {
  const { me, plan, reload, setView } = useChat();
  const [back] = useState(() => (typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("billing")));
  const handled = useRef(false);
  useEffect(() => {
    if (!back || !plan || handled.current) return;
    handled.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("billing");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    if (!isAdmin(me)) return;
    setView("admin");
    if (back === "success") {
      for (const s of [1, 3, 6, 12, 25]) {
        setTimeout(() => {
          reload();
          usageChanged();
        }, s * 1000);
      }
    }
  }, [back, me, plan, reload, setView]);
  useEffect(() => {
    if (localStorage.getItem("tm-plan-intent") !== "pro" || !plan) return;
    if (plan.id !== "free" || !isAdmin(me)) return localStorage.removeItem("tm-plan-intent");
    setView("admin");
  }, [me, plan, setView]);
  return null;
}

function Meter({ label, used, limit, fmt = (n: number) => n.toLocaleString() }: { label: string; used: number; limit: number | null; fmt?: (n: number) => string }) {
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <div>
      <div className="flex justify-between text-sm">
        <span className="text-zinc-600">{label}</span>
        <span className="tabular-nums text-zinc-500">
          {fmt(used)} {limit ? `of ${fmt(limit)}` : "· unlimited"}
        </span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-tm-surface">
        {limit ? <div className={`h-full rounded-full transition-all ${pct >= 90 ? "bg-red-500" : pct >= 70 ? "bg-amber-400" : "bg-tm-blue"}`} style={{ width: `${Math.max(pct, used ? 2 : 0)}%` }} /> : null}
      </div>
    </div>
  );
}

// Anything that adds or removes something the plan counts (workflows, webhooks, members) calls this so the
// usage meters on the open Admin page update instead of showing the count from when the page opened
export const usageChanged = () => window.dispatchEvent(new Event("tm-usage-changed"));

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

/** Calls one of the billing routes as the signed-in person */
export async function billingCall(path: "checkout" | "portal" | "interval", body: object = {}): Promise<{ url?: string; error?: string }> {
  const { data: s } = await supabase.auth.getSession();
  const res = await fetch(`/api/billing/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}`, ...companyHeaders() },
    body: JSON.stringify(body),
  }).catch(() => null);
  const out = (await res?.json().catch(() => null)) as { url?: string; error?: string } | null;
  return res?.ok ? (out ?? {}) : { error: out?.error ?? "The payment page could not be opened" };
}

// Admin > Plan: where the workspace stands, how much of the plan is used, and (for the owner) paying for Pro
export default function PlanCard({ notify }: { notify: (s: string, error?: boolean) => void }) {
  const { me, company, plan, reload } = useChat();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [billing, setBilling] = useState<Billing | null>(null);
  const [interval, setBillingInterval] = useState<"month" | "year">("month");
  // Came from "Start on Pro" (PlanIntent): the payment options start open, and the card is brought into view, once
  const [asking, setAsking] = useState(() => plan?.id === "free" && typeof window !== "undefined" && localStorage.getItem("tm-plan-intent") === "pro");
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (localStorage.getItem("tm-plan-intent") !== "pro") return;
    localStorage.removeItem("tm-plan-intent");
    if (asking) card.current?.scrollIntoView({ block: "center" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on mount
  }, []);
  // "Upgrade to Pro" in an upgrade prompt while this page is already open
  useEffect(() => {
    const ask = () => {
      localStorage.removeItem("tm-plan-intent");
      setAsking(true);
      card.current?.scrollIntoView({ block: "center" });
    };
    window.addEventListener("tm-plan-ask", ask);
    return () => window.removeEventListener("tm-plan-ask", ask);
  }, []);
  const trial = useStartTrial();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const load = () => {
      supabase.rpc("company_usage").then(({ data }) => setUsage(data as Usage));
      supabase
        .from("company_billing")
        .select("status, billing_interval, seats, next_seats, next_interval, current_period_end, cancel_at_period_end")
        .maybeSingle()
        .then(({ data }) => setBilling(data as Billing | null));
    };
    load();
    window.addEventListener("tm-usage-changed", load);
    // The desktop app opens Stripe in the browser, so the change happens while this window is in the background
    window.addEventListener("focus", load);
    return () => {
      window.removeEventListener("tm-usage-changed", load);
      window.removeEventListener("focus", load);
    };
  }, []);

  const subscribed = !!billing?.status && SUBSCRIBED.includes(billing.status);
  const active = billing?.status === "active";
  const state = plan?.state;
  // Paid while this window was in the background: pick up the new plan
  useEffect(() => {
    if (active && state && state !== "active") reload();
  }, [active, state, reload]);

  if (!company || !plan) return null;
  const owner = me.role === "owner";
  const seats = Math.max(1, usage?.seats ?? 1);
  const price = (n: number, per: "month" | "year") => `$${(n * (per === "year" ? PRO_PRICE_YEARLY : PRO_PRICE)).toLocaleString()}`;
  const now = billing?.billing_interval ?? "month";
  const other = now === "year" ? "month" : "year";
  const name = (i: "month" | "year") => (i === "year" ? "yearly" : "monthly");

  // Opens a Stripe page (the desktop app sends it to the browser)
  const openStripe = async (path: "checkout" | "portal") => {
    setBusy(true);
    const out = await billingCall(path, { interval });
    setBusy(false);
    if (!out.url) return notify(out.error ?? "The payment page could not be opened", true);
    window.location.assign(out.url);
  };
  const switchTo = async (to: "month" | "year") => {
    setBusy(true);
    const out = await billingCall("interval", { interval: to });
    setBusy(false);
    if (out.error) return notify(out.error, true);
    notify(to === now ? `Billing stays ${name(to)}` : `Billing changes to ${name(to)} on ${billing?.current_period_end ? day(billing.current_period_end) : "the next renewal"}`);
    usageChanged();
  };

  return (
    <section ref={card} className="rounded-2xl border border-tm-line bg-tm-card p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-[10rem] flex-1">
          <h2 className="text-sm font-semibold text-zinc-500">Plan</h2>
          <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className="text-2xl font-semibold">{state === "trial" ? "Pro trial" : plan.name}</span>
            <span className="text-sm whitespace-nowrap text-zinc-500">
              {plan.id === "free" ? "$0 forever" : state === "trial" ? "free, no card needed" : plan.complimentary ? "complimentary" : `$${PRO_PRICE} / user / month or $${PRO_PRICE_YEARLY} / year`}
            </span>
          </p>
          {plan.trial_ends_at && <p className="mt-1 text-xs text-zinc-500">Ends {day(plan.trial_ends_at)}, then moves to the Free limits. Nothing is deleted.</p>}
          {plan.grace_ends_at && (
            <p className="mt-1 text-xs font-medium text-red-600">
              The last payment failed. Everything keeps working until {day(plan.grace_ends_at)}; update the card in Manage billing before then to stay on Pro.
            </p>
          )}
          {state === "downgraded" && (
            <p className="mt-1 text-xs text-zinc-600">
              This workspace was on Pro and now has the Free limits. Nothing was deleted: older messages are hidden, and files over 5 GB and members beyond 10 are read-only until Pro is paid for again.
            </p>
          )}
          {subscribed && billing && state === "active" && (
            <p className="mt-1 text-xs text-zinc-500">
              {billing.seats} {billing.seats === 1 ? "seat" : "seats"}, billed {name(now)}.{" "}
              {billing.current_period_end &&
                (billing.cancel_at_period_end
                  ? `Ends ${day(billing.current_period_end)}, then moves to the Free limits.`
                  : `Renews ${day(billing.current_period_end)}${billing.next_interval ? ` as ${name(billing.next_interval)}` : ""} for ${billing.next_seats ?? billing.seats} ${(billing.next_seats ?? billing.seats) === 1 ? "seat" : "seats"} (${price(billing.next_seats ?? billing.seats ?? 1, billing.next_interval ?? now)}), plus the part of this period for anyone added since.`)}
            </p>
          )}
        </div>
        {plan.can_start_trial && !asking && (
          <button className={btnGhost} disabled={trial.busy} onClick={async () => (await trial.start()) && notify("Your 14-day Pro trial has started")}>
            {trial.busy ? "Starting…" : "Try Pro free for 14 days"}
          </button>
        )}
        {owner && !subscribed && !asking && (
          <button className={btn} onClick={() => setAsking(true)}>
            {plan.complimentary ? "Set up payment" : `Upgrade to Pro · $${PRO_PRICE}/user/month`}
          </button>
        )}
        {owner && subscribed && (
          <button className={btn} onClick={() => openStripe("portal")} disabled={busy}>
            Manage billing
          </button>
        )}
        {owner && active && !billing?.cancel_at_period_end && (
          <button className={btnGhost} onClick={() => switchTo(billing?.next_interval ? now : other)} disabled={busy}>
            {billing?.next_interval ? `Stay ${name(now)}` : `Change to ${name(other)}`}
          </button>
        )}
        <a href="/pricing" target="_blank" rel="noreferrer" className={btnGhost}>
          Compare plans
        </a>
      </div>
      {plan.can_start_trial && !asking && <p className="mt-3 text-sm text-zinc-600">The trial needs no card and can be used once. After 14 days the Free limits apply again unless you upgrade; nothing is deleted.</p>}
      {!owner && plan.id === "free" && <p className="mt-3 text-sm text-zinc-600">Only the workspace owner can upgrade and manage billing.</p>}

      {asking && (
        <div className="tm-fade mt-4 rounded-xl bg-tm-surface p-4">
          <p className="text-sm text-zinc-600">
            Pro for {company.name}: unlimited members, channels and message history, 100 GB of storage per member, bigger group calls with no time limit, roles, guests, scheduling, reminders, AI summaries and writing help, the audit log and custom retention.
          </p>
          <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Billing period">
            {([["month", `Monthly · $${PRO_PRICE}/user`], ["year", `Yearly · $${PRO_PRICE_YEARLY}/user (two months free)`]] as const).map(([id, label]) => (
              <label key={id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${interval === id ? "border-tm-blue bg-tm-card font-medium" : "border-tm-line text-zinc-600"}`}>
                <input type="radio" name="billing-interval" checked={interval === id} onChange={() => setBillingInterval(id)} />
                {label}
              </label>
            ))}
          </div>
          {usage && (
            <p className="mt-3 text-sm text-zinc-600">
              {seats} {seats === 1 ? "seat" : "seats"} (every active member, the owner included; 5 guests are free):{" "}
              <b className="font-medium">
                {price(seats, interval)} a {interval}, charged today
              </b>
              . People who join later are added to your next invoice for the part of the period they&apos;re in. People who leave stop being billed at the next renewal, without a refund.
              {state === "trial" && " Paying now ends the trial and starts the first paid period."}
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <button className={btn} onClick={() => openStripe("checkout")} disabled={busy || !usage}>
              {busy ? "Opening…" : "Continue to payment"}
            </button>
            <button className={btnGhost} onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <Meter label="Members" used={usage?.members ?? 0} limit={plan.max_members} />
        <Meter label="Channels" used={usage?.channels ?? 0} limit={plan.max_channels} />
        <Meter label="File storage" used={usage?.storage_bytes ?? 0} limit={plan.storage_bytes} fmt={fmtBytes} />
        <Meter label="Webhooks" used={usage?.webhooks ?? 0} limit={plan.max_webhooks} />
        <Meter label="Workflows" used={usage?.workflows ?? 0} limit={plan.max_workflows} />
      </div>

      <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <span className="text-zinc-600">
          History: <b className="font-medium">{plan.history_days ? `${plan.history_days} days` : "unlimited"}</b>
        </span>
        <span className="text-zinc-600">
          Calls: <b className="font-medium">{`up to ${Math.min(plan.max_call_participants ?? Infinity, plan.call_capacity)} people${plan.max_group_call_minutes ? `, ${plan.max_group_call_minutes} minutes for groups` : ", no time limit"}`}</b>
        </span>
        <span className="text-zinc-600">
          Largest file: <b className="font-medium">{plan.max_file_bytes ? fmtBytes(plan.max_file_bytes) : "unlimited"}</b>
        </span>
        {features.map(([k, label]) => (
          <span key={k} className={`inline-flex items-center gap-1 ${plan[k] ? "text-zinc-700" : "text-zinc-400 line-through"}`}>
            {plan[k] && <Icon name="check" size={13} className="text-tm-green" />}
            {label}
          </span>
        ))}
      </div>
    </section>
  );
}
