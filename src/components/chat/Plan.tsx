"use client";

import { useEffect, useRef, useState } from "react";
import { supabase, companyHeaders, fmtBytes, isAdmin, type Plan } from "@/lib/supabase";
import { PRO_PRICE, PRO_PRICE_YEARLY, YEARLY_SAVING } from "@/lib/plans";
import { btn, btnGhost, input } from "../ui";
import { Icon } from "../icons";
import { useChat } from "./store";

// The company's row of public.company_billing; only admins can read it. status is null before the first payment
type Billing = { status: string | null; billing_interval: "month" | "year" | null; seats: number | null; current_period_end: string | null; cancel_at_period_end: boolean };
const SUBSCRIBED = ["active", "trialing", "past_due"];

type Usage = { members: number; storage_bytes: number; webhooks: number; workflows: number };

const features: [keyof Plan, string][] = [
  ["guests", "Guest accounts"],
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

// A small "available on Pro" card used in place of locked admin tools
export function Locked({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-dashed border-tm-line bg-tm-surface/60 p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-500">
        {title}
        <span className="rounded-md bg-tm-blue px-1.5 py-0.5 text-[10px] font-semibold text-tm-on-blue">PRO</span>
      </h2>
      <p className="mt-1 text-sm text-zinc-500">{children}</p>
    </section>
  );
}

// Anything that adds or removes something the plan counts (workflows, webhooks, members) calls this so the
// usage meters on the open Admin page update instead of showing the count from when the page opened
export const usageChanged = () => window.dispatchEvent(new Event("tm-usage-changed"));

// Admin > Plan: the company's plan, how much of it is used, paying for Pro by card and asking about Enterprise
export default function PlanCard({ notify }: { notify: (s: string, error?: boolean) => void }) {
  const { company, plan, reload } = useChat();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [billing, setBilling] = useState<Billing | null>(null);
  const [interval, setBillingInterval] = useState<"month" | "year">("month");
  // Came from "Start on Pro" (PlanIntent): the payment options start open, and the card is brought into view, once
  const [asking, setAsking] = useState<"pro" | "enterprise" | null>(() => (plan?.id === "free" && typeof window !== "undefined" && localStorage.getItem("tm-plan-intent") === "pro" ? "pro" : null));
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (localStorage.getItem("tm-plan-intent") !== "pro") return;
    localStorage.removeItem("tm-plan-intent");
    if (asking) card.current?.scrollIntoView({ block: "center" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on mount
  }, []);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const load = () => {
      supabase.rpc("company_usage").then(({ data }) => setUsage(data as Usage));
      supabase
        .from("company_billing")
        .select("status, billing_interval, seats, current_period_end, cancel_at_period_end")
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
  const planId = plan?.id;
  // Paid while this window was in the background: pick up the new plan
  useEffect(() => {
    if (subscribed && planId === "free") reload();
  }, [subscribed, planId, reload]);

  if (!company || !plan) return null;
  const seats = Math.max(1, usage?.members ?? 1);
  const periodEnd = billing?.current_period_end && new Date(billing.current_period_end).toLocaleDateString(undefined, { dateStyle: "medium" });

  // Opens a Stripe page (the desktop app sends it to the browser)
  const openStripe = async (path: "checkout" | "portal") => {
    setBusy(true);
    const { data: s } = await supabase.auth.getSession();
    const res = await fetch(`/api/billing/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}`, ...companyHeaders() },
      body: JSON.stringify({ interval }),
    }).catch(() => null);
    const out = await res?.json().catch(() => ({}));
    setBusy(false);
    if (!res?.ok || !out?.url) return notify(out?.error ?? "The payment page could not be opened", true);
    window.location.assign(out.url);
  };

  const request = async () => {
    setBusy(true);
    const { data: s } = await supabase.auth.getSession();
    const res = await fetch("/api/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}`, ...companyHeaders() },
      body: JSON.stringify({ kind: "upgrade", plan: "enterprise", message: note }),
    });
    const out = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return notify(out.error ?? "The request could not be sent", true);
    setAsking(null);
    setNote("");
    notify("Thanks! Our team will contact you about Enterprise.");
    reload();
  };

  return (
    <section ref={card} className="rounded-2xl border border-tm-line bg-tm-card p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-[10rem] flex-1">
          <h2 className="text-sm font-semibold text-zinc-500">Plan</h2>
          <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className="text-2xl font-semibold">{plan.name}</span>
            <span className="text-sm whitespace-nowrap text-zinc-500">
              {plan.price_cents === null ? "custom pricing" : plan.price_cents === 0 ? "$0 forever" : `$${plan.price_cents / 100} / user / month`}
            </span>
          </p>
          {company.upgrade_requested_at && (
            <p className="mt-1 text-xs text-tm-blue-dark">
              Upgrade requested {new Date(company.upgrade_requested_at).toLocaleDateString(undefined, { dateStyle: "medium" })}. We&apos;ll be in touch by email.
            </p>
          )}
          {subscribed && billing && (
            <p className="mt-1 text-xs text-zinc-500">
              {billing.seats} {billing.seats === 1 ? "seat" : "seats"}, billed {billing.billing_interval === "year" ? "yearly" : "monthly"}.{" "}
              {billing.status === "past_due"
                ? "The last payment failed. Update your card in Manage billing."
                : periodEnd && (billing.cancel_at_period_end ? `Ends ${periodEnd}, then moves to Free.` : `Renews ${periodEnd}.`)}
            </p>
          )}
        </div>
        {plan.id === "free" && !asking && (
          <button className={btn} onClick={() => setAsking("pro")}>
            Upgrade to Pro · ${PRO_PRICE}/user/month
          </button>
        )}
        {/* On Pro without a subscription (a gift, or from before card payments) a company can add one */}
        {plan.id === "pro" && !subscribed && !asking && (
          <button className={btn} onClick={() => setAsking("pro")}>
            Set up payment
          </button>
        )}
        {subscribed && (
          <button className={btn} onClick={() => openStripe("portal")} disabled={busy}>
            Manage billing
          </button>
        )}
        {plan.id === "pro" && !asking && (
          <button className={btnGhost} onClick={() => setAsking("enterprise")}>
            Talk to us about Enterprise
          </button>
        )}
        <a href="/pricing" target="_blank" rel="noreferrer" className={btnGhost}>
          Compare plans
        </a>
      </div>

      {asking === "pro" && (
        <div className="tm-fade mt-4 rounded-xl bg-tm-surface p-4">
          <p className="text-sm text-zinc-600">
            Pro for {company.name}: up to 250 members, unlimited history, 25 GB storage, group calls, the employee tracker, AI summaries and writing help, guests, DLP, the audit log, custom retention and the Events API.
          </p>
          <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Billing period">
            {([["month", `Monthly · $${PRO_PRICE}/user`], ["year", `Yearly · $${PRO_PRICE_YEARLY}/user (save ${YEARLY_SAVING}%)`]] as const).map(([id, label]) => (
              <label key={id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${interval === id ? "border-tm-blue bg-tm-card font-medium" : "border-tm-line text-zinc-600"}`}>
                <input type="radio" name="billing-interval" checked={interval === id} onChange={() => setBillingInterval(id)} />
                {label}
              </label>
            ))}
          </div>
          {usage && (
            <p className="mt-3 text-sm text-zinc-600">
              {seats} active {seats === 1 ? "member" : "members"}, guests included:{" "}
              <b className="font-medium">
                ${(seats * (interval === "year" ? PRO_PRICE_YEARLY : PRO_PRICE)).toLocaleString()} a {interval}
              </b>
              . When people join or leave, your next invoice is adjusted.
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <button className={btn} onClick={() => openStripe("checkout")} disabled={busy || !usage}>
              {busy ? "Opening…" : "Continue to payment"}
            </button>
            <button className={btnGhost} onClick={() => setAsking(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {asking === "enterprise" && (
        <div className="tm-fade mt-4 rounded-xl bg-tm-surface p-4">
          <p className="text-sm text-zinc-600">Tell us what you need and we&apos;ll reach out about custom limits and pricing.</p>
          <textarea className={`${input} mt-3 min-h-20`} placeholder="Anything we should know? (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
          <div className="mt-3 flex gap-2">
            <button className={btn} onClick={request} disabled={busy}>
              {busy ? "Sending…" : "Send request"}
            </button>
            <button className={btnGhost} onClick={() => setAsking(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <Meter label="Members" used={usage?.members ?? 0} limit={plan.max_members} />
        <Meter label="File storage" used={usage?.storage_bytes ?? 0} limit={plan.storage_bytes} fmt={fmtBytes} />
        <Meter label="Webhooks" used={usage?.webhooks ?? 0} limit={plan.max_webhooks} />
        <Meter label="Workflows" used={usage?.workflows ?? 0} limit={plan.max_workflows} />
      </div>

      <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <span className="text-zinc-600">
          History: <b className="font-medium">{plan.history_days ? `${plan.history_days} days` : "unlimited"}</b>
        </span>
        <span className="text-zinc-600">
          Calls: <b className="font-medium">{plan.max_call_participants === 2 ? "1:1" : plan.max_call_participants === null ? "unlimited" : `up to ${plan.max_call_participants} people`}</b>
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
