"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase, companyHeaders, friendlyError, isAdmin, can, OWNER_ONLY, type Company } from "@/lib/supabase";
import { SUPPORT_WHATSAPP_URL } from "@/lib/brand";
import { SSO, SSO_NAME, signInWith, type SsoProvider } from "@/lib/sso";
import { signOut } from "@/lib/push";
import { exportWorkspace } from "@/lib/export";
import { useCustomEmoji } from "@/lib/emoji";
import { LoadingScreen, Logo, Modal, askConfirm, btn, btnGhost, input, inputBase } from "../ui";
import { brandVars } from "@/lib/brand-color";
import { ColorPicker } from "../ColorPicker";
import { Icon } from "../icons";
import { AdminCard } from "./AdminCard";
import type { AdminTab } from "./adminTab";
import { CompanyLogo } from "./Company";
import { useChat } from "./store";
import { Locked } from "./Locked";

const select = "rounded-lg border border-tm-line bg-tm-card px-2 py-2 text-sm";
type Notify = (s: string, error?: boolean) => void;

// Two-step sign-in ----------------------------------------------------------

// Asks for the code of the authenticator app, setting the app up first when there is none yet
export function TwoStep({ onDone }: { onDone: () => void }) {
  const [factor, setFactor] = useState<{ id: string; qr?: string; secret?: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    (async () => {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (!live) return;
      if (error) return setError(error.message);
      const ready = data.totp[0];
      if (ready) return setFactor({ id: ready.id });
      // Left over from a set-up that wasn't finished
      for (const f of data.all) if (f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
      const { data: made, error: failed } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Authenticator ${Date.now()}` });
      if (!live) return;
      if (failed) return setError(failed.message);
      setFactor({ id: made.id, qr: made.totp.qr_code, secret: made.totp.secret });
    })();
    return () => {
      live = false;
    };
  }, []);
  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factor) return;
    setBusy(true);
    setError("");
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.trim() });
    setBusy(false);
    if (!error) return onDone();
    setCode("");
    setError(/invalid|expired/i.test(error.message) ? "That code is wrong or has expired. Try the current one." : error.message);
  };
  return (
    <form onSubmit={verify} className="space-y-3 text-left">
      {factor?.qr ? (
        <>
          <p className="text-sm text-zinc-600">Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password), then enter the 6-digit code it shows.</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={factor.qr} alt="QR code for your authenticator app" className="mx-auto h-44 w-44 rounded-lg bg-white p-2" />
          <p className="text-xs break-all text-zinc-500">Can&apos;t scan it? Enter this key: <code>{factor.secret}</code></p>
        </>
      ) : (
        <p className="text-sm text-zinc-600">{factor ? "Enter the 6-digit code from your authenticator app." : "Loading…"}</p>
      )}
      <input className={input} inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} placeholder="123456" aria-label="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      <button className={`${btn} w-full`} disabled={busy || !factor || code.length !== 6}>
        {busy ? "Checking…" : "Verify"}
      </button>
    </form>
  );
}

// In the profile: turning it on or off for oneself
export function TwoStepSetting() {
  const [on, setOn] = useState<boolean | null>(null);
  const [open, setOpen] = useState<"on" | "off" | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => void supabase.auth.mfa.listFactors().then(({ data }) => setOn(!!data?.totp.length)), []);
  useEffect(load, [load]);
  const off = async () => {
    setOpen(null);
    const { data } = await supabase.auth.mfa.listFactors();
    for (const f of data?.totp ?? []) {
      const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id });
      if (error) return setError(error.message);
    }
    await supabase.auth.refreshSession();
    load();
  };
  return (
    <div className="flex items-center gap-3 border-t border-tm-line pt-3 text-sm">
      <span className="min-w-0 flex-1">
        <span className="block font-medium">Two-step sign-in</span>
        <span className="text-xs text-zinc-500">{on ? "On. Workspaces that require it ask for a code from your authenticator app." : "Adds a code from an authenticator app, for workspaces that require it."}</span>
        {error && <span className="block text-xs text-red-600">{error}</span>}
      </span>
      {on !== null && (
        <button type="button" className={btnGhost} onClick={async () => (on ? (await askConfirm("Turn off two-step sign-in? Workspaces that require it won't open until you set it up again.", { confirmLabel: "Turn off", danger: true })) && setOpen("off") : setOpen("on"))}>
          {on ? "Turn off" : "Set up"}
        </button>
      )}
      {open && (
        <Modal title={open === "on" ? "Set up two-step sign-in" : "Confirm it's you"} onClose={() => setOpen(null)}>
          <TwoStep onDone={() => (open === "off" ? off() : (setOpen(null), load()))} />
        </Modal>
      )}
    </div>
  );
}

type Gate = { company_id: string; name: string; need: "2fa" | "sso"; provider: SsoProvider | null };

// Before the app: workspaces that want more than this sign-in had. The database gives no access to them until then, so
// this only explains it and offers the way in; other workspaces open without it.
export function SecurityGate({ children }: { children: React.ReactNode }) {
  const [gates, setGates] = useState<Gate[] | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [error, setError] = useState("");
  const load = useCallback(() => void supabase.rpc("workspace_gates").then(({ data, error }) => setGates(error ? (g) => g ?? [] : ((data ?? []) as Gate[]))), []);
  useEffect(() => {
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);
  if (!gates) return <LoadingScreen />;
  const gate = gates.find((g) => !skipped.includes(g.company_id));
  if (!gate) return <div key={gates.length} className="contents">{children}</div>;
  const provider = SSO_NAME[gate.provider ?? "google"];
  return (
    <div className="tm-screen flex flex-col items-center justify-center-safe bg-tm-card px-4 py-12 text-center">
      <Logo height={48} />
      <h1 className="mt-8 text-2xl font-bold">{gate.need === "2fa" ? "Two-step sign-in" : `Sign in with ${provider}`}</h1>
      <p className="mt-2 max-w-sm text-sm text-zinc-500">
        {gate.name} requires {gate.need === "2fa" ? "a code from an authenticator app." : `its members to sign in with ${provider}.`}
      </p>
      <div className="mt-6 w-full max-w-sm">
        {gate.need === "2fa" ? (
          <TwoStep key={gate.company_id} onDone={load} />
        ) : window.workchime ? (
          <p className="text-sm text-zinc-600">Sign out, then choose “Continue with {provider}” when your browser opens.</p>
        ) : (
          <button className={`${btn} w-full`} onClick={async () => setError((await signInWith(gate.provider ?? "google")).error?.message ?? "")}>
            Continue with {provider}
          </button>
        )}
        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      </div>
      <div className="mt-6 flex gap-2">
        <button className={btnGhost} onClick={() => setSkipped((s) => [...s, gate.company_id])}>Not now</button>
        <button className={btnGhost} onClick={signOut}>Sign out</button>
      </div>
    </div>
  );
}

// Admin cards ---------------------------------------------------------------

// The Pro cards of one section of Admin (Admin.tsx)
export function ProAdminCards({ section, notify }: { section: AdminTab; notify: Notify }) {
  const { me, company, plan, reload } = useChat();
  if (!company || !plan) return null;
  const owner = me.role === "owner";
  const save = async (patch: Partial<Company>, ok = "Saved") => {
    if (!can(me, company, "change_settings")) return notify(OWNER_ONLY, true);
    const { error } = await supabase.from("companies").update(patch).eq("id", company.id);
    notify(error ? friendlyError(error) : ok, !!error);
    if (!error) await reload();
  };
  return (
    <>
      {section === "members" && (plan.roles ? <Permissions company={company} owner={owner} save={save} /> : <Locked title="Roles and permissions">Make people admins or guests, and choose who can create channels, invite, remove members and change settings. On Free, everyone except the owner has the same permissions.</Locked>)}
      {section === "security" && (plan.two_factor ? <SignInRules company={company} owner={owner} save={save} /> : <Locked title="Sign-in security">Require two-step sign-in, or sign-in with Google or Microsoft, for everyone in the workspace.</Locked>)}
      {section === "branding" && (plan.branding ? <Branding company={company} save={save} /> : <Locked title="Branding">Show your own logo and color in the app instead of Workchime&apos;s.</Locked>)}
      {section === "branding" && (plan.custom_emoji ? <EmojiCard notify={notify} /> : <Locked title="Custom emoji">Add your own emoji for messages and reactions.</Locked>)}
      {section === "data" && (plan.data_export || (owner && plan.state === "downgraded") ? <ExportCard notify={notify} /> : <Locked title="Data export">Download the workspace&apos;s channels, messages and files.</Locked>)}
    </>
  );
}

function Permissions({ company, owner, save }: { company: Company; owner: boolean; save: (p: Partial<Company>) => void }) {
  const p = company.permissions ?? {};
  const row = (label: string, value: string, options: [string, string][], onChange: (v: string) => void) => (
    <label key={label} className="flex flex-col gap-1.5 py-1.5 text-sm sm:flex-row sm:items-center sm:gap-3">
      <span className="sm:flex-1">{label}</span>
      <select className={select} value={value} disabled={!owner} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
  const set = (k: string) => (v: string) => save({ permissions: { ...p, [k]: v } });
  const admins: [string, string][] = [["admin", "Owner and admins"], ["owner", "Owner only"]];
  return (
    <AdminCard icon="settings" title="Roles and permissions" hint={`Give people a role in the list below. Guests only see the channels they're added to.${owner ? "" : " Only the owner can change this."}`}>
      {row("Create channels", p.create_channels ?? "member", [["member", "Everyone except guests"], ...admins], set("create_channels"))}
      {row("Invite people", company.members_can_invite ? "member" : "admin", [["member", "Everyone except guests"], admins[0]], (v) => save({ members_can_invite: v === "member" }))}
      {row("Remove and deactivate members", p.remove_members ?? "admin", admins, set("remove_members"))}
      {row("Remove people from channels", p.remove_from_channels ?? "member", [["member", "Channel creator, owner and admins"], admins[0]], set("remove_from_channels"))}
      {row("Remove the owner from public channels", p.remove_owner ?? "owner", [["owner", "Not allowed"], ["member", "Anyone who can remove people"]], set("remove_owner"))}
      {row("Change workspace settings", p.change_settings ?? "admin", admins, set("change_settings"))}
    </AdminCard>
  );
}

function SignInRules({ company, owner, save }: { company: Company; owner: boolean; save: (p: Partial<Company>, ok?: string) => void }) {
  const [verify, setVerify] = useState(false);
  const turnOn = async () => {
    if (!(await askConfirm("Everyone in this workspace will need an authenticator app to open it, starting now.", { title: "Require two-step sign-in", confirmLabel: "Require it" }))) return;
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (data?.currentLevel === "aal2") save({ require_2fa: true }, "Two-step sign-in is now required");
    else setVerify(true);
  };
  const providers = SSO.concat(company.require_sso && !SSO.includes(company.require_sso) ? [company.require_sso] : []);
  return (
    <AdminCard icon="lock" title="Sign-in security" hint={owner ? "Applies to every member, on every device." : "Only the owner can change this."}>
      <label className="flex items-center gap-2 py-1.5 text-sm">
        <input type="checkbox" disabled={!owner} checked={company.require_2fa} onChange={(e) => (e.target.checked ? turnOn() : save({ require_2fa: false }, "Two-step sign-in is no longer required"))} />
        Require two-step sign-in (authenticator app)
      </label>
      <label className="flex items-center gap-3 py-1.5 text-sm">
        <span className="flex-1">
          Require sign-in with
          {!providers.length && <span className="block text-xs text-zinc-500">Google and Microsoft sign-in aren&apos;t set up on this server yet.</span>}
        </span>
        <select
          className={select}
          disabled={!owner || !providers.length}
          value={company.require_sso ?? ""}
          onChange={async (e) => {
            const v = (e.target.value || null) as SsoProvider | null;
            if (v && !(await askConfirm(`Members will only be able to open this workspace after signing in with ${SSO_NAME[v]}.`, { title: `Require ${SSO_NAME[v]}`, confirmLabel: "Require it" }))) return;
            save({ require_sso: v });
          }}
        >
          <option value="">Any method</option>
          {providers.map((p) => <option key={p} value={p}>{SSO_NAME[p]}</option>)}
        </select>
      </label>
      {verify && (
        <Modal title="First, set it up for yourself" onClose={() => setVerify(false)}>
          <TwoStep onDone={() => (setVerify(false), save({ require_2fa: true }, "Two-step sign-in is now required"))} />
        </Modal>
      )}
    </AdminCard>
  );
}

// Starting points for the workspace color; any other works too (lib/brand-color.ts)
const BRAND_PRESETS: [string, string][] = [
  ["#0b105f", "Navy"],
  ["#0563ce", "Blue"],
  ["#0e7490", "Teal"],
  ["#166534", "Green"],
  ["#b91c1c", "Red"],
  ["#6d28d9", "Purple"],
  ["#fbbf24", "Amber"],
  ["#dbeafe", "Sky"],
];

function Branding({ company, save }: { company: Company; save: (p: Partial<Company>, ok?: string) => void }) {
  const [color, setColor] = useState(company.brand_color ?? "#0b105f");
  return (
    <AdminCard icon="palette" title="Branding" hint="Your name, logo and color, shown to members instead of Workchime's. Name and logo are under Company.">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <ColorPicker label="Workspace color" value={color} onChange={setColor} presets={BRAND_PRESETS} />
          <button className={btn} disabled={color === company.brand_color} onClick={() => save({ brand_color: color }, "Color saved")}>Save color</button>
          {company.brand_color && <button className={btnGhost} onClick={() => (setColor("#0b105f"), save({ brand_color: null }, "Color reset"))}>Reset</button>}
        </div>
        <BrandPreview company={company} color={color} />
      </div>
    </AdminCard>
  );
}

// The sidebar in the color being picked, before it is saved
function BrandPreview({ company, color }: { company: Company; color: string }) {
  const row = "flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs";
  return (
    <div role="img" aria-label="Preview of the sidebar in this color" style={brandVars(color) as React.CSSProperties} className="tm-sidebar w-full max-w-xs rounded-xl border border-tm-line p-3">
      <div className="mb-2 flex items-center gap-2 px-1">
        <CompanyLogo company={company} size={24} />
        <span className="truncate text-sm font-semibold">{company.name}</span>
      </div>
      <div className={`${row} bg-tm-card font-semibold shadow-[inset_3px_0_0_var(--tm-cyan)]`}><Icon name="hash" size={14} /> general</div>
      <div className={`${row} text-zinc-600`}><Icon name="hash" size={14} className="text-zinc-400" /> announcements</div>
      <div className={`${row} text-zinc-400`}><Icon name="plus" size={14} /> Browse channels</div>
    </div>
  );
}

function EmojiCard({ notify }: { notify: Notify }) {
  const { company, reload } = useChat();
  const emoji = useCustomEmoji();
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const clean = name.trim().toLowerCase().replace(/^:|:$/g, "");
  const add = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!file || !company) return;
    const form = e.currentTarget;
    if (file.size > 256 * 1024) return notify("Emoji images can be up to 256 KB.", true);
    setBusy(true);
    const path = `company/${company.id}/emoji-${crypto.randomUUID()}`;
    const up = await supabase.storage.from("avatars").upload(path, file, { contentType: file.type });
    const { error } = up.error ? up : await supabase.from("custom_emoji").insert({ company_id: company.id, name: clean, url: supabase.storage.from("avatars").getPublicUrl(path).data.publicUrl });
    setBusy(false);
    if (error) return notify(/duplicate/i.test(error.message) ? `:${clean}: already exists.` : friendlyError(error), true);
    notify(`:${clean}: added`);
    setName("");
    setFile(null);
    form.reset();
    await reload();
  };
  return (
    <AdminCard icon="smile" title="Custom emoji" hint="Type :name: in a message, or pick one as a reaction.">
      <div className="flex flex-wrap gap-2">
        {Object.entries(emoji).map(([n, url]) => (
          <span key={n} className="flex items-center gap-1.5 rounded-lg bg-tm-surface px-2 py-1 text-xs">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={url} alt="" className="h-5 w-auto" /> :{n}:
            <button
              aria-label={`Remove :${n}:`}
              className="text-zinc-400 hover:text-red-600"
              onClick={async () => {
                if (!(await askConfirm(`Remove :${n}:? Messages and reactions that use it show its name instead.`, { confirmLabel: "Remove", danger: true }))) return;
                const { error } = await supabase.from("custom_emoji").delete().eq("company_id", company!.id).eq("name", n);
                if (error) notify(friendlyError(error), true);
                await reload();
              }}
            >
              ✕
            </button>
          </span>
        ))}
      </div>
      <form onSubmit={add} className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <input className={`${inputBase} w-36`} placeholder="name" aria-label="Emoji name" value={name} onChange={(e) => setName(e.target.value)} />
        <input type="file" accept="image/png,image/jpeg,image/webp" aria-label="Emoji image" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="max-w-56 text-xs" />
        <button className={btn} disabled={busy || !file || !/^[a-z0-9_+-]{2,32}$/.test(clean)}>{busy ? "Adding…" : "Add"}</button>
      </form>
    </AdminCard>
  );
}

function ExportCard({ notify }: { notify: Notify }) {
  const [status, setStatus] = useState<string | null>(null);
  return (
    <AdminCard icon="download" title="Data export" hint="A ZIP with the members, channels and messages as JSON, and a list of files with download links that work for 7 days. Direct messages are left out, except your own. Every export is recorded.">
      <button
        className={btn}
        disabled={status !== null}
        onClick={async () => {
          setStatus("Starting…");
          try {
            const r = await exportWorkspace(setStatus);
            notify(`Exported ${r.messages.toLocaleString()} messages and ${r.files.toLocaleString()} file links`);
          } catch (e) {
            notify(friendlyError(e as Error), true);
          }
          setStatus(null);
        }}
      >
        {status ?? "Export data"}
      </button>
    </AdminCard>
  );
}

// Help > Contact support: Pro workspaces are answered first
export function SupportModal({ onClose }: { onClose: () => void }) {
  const { plan, me } = useChat();
  const [text, setText] = useState("");
  const [state, setState] = useState<"" | "busy" | "sent">("");
  const [error, setError] = useState("");
  const target = plan?.priority_support ? "within 4 business hours" : "within 2 business days";
  const send = async () => {
    setState("busy");
    setError("");
    const { data: s } = await supabase.auth.getSession();
    const res = await fetch("/api/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}`, ...companyHeaders() },
      body: JSON.stringify({ kind: "support", message: text }),
    }).catch(() => null);
    if (res?.ok) return setState("sent");
    setError(((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "Your message couldn't be sent. Try again.");
    setState("");
  };
  return (
    <Modal title="Contact support" onClose={onClose}>
      {state === "sent" ? (
        <p className="text-sm text-zinc-600">Thanks. We&apos;ll reply by email; we aim to answer {target}.</p>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-zinc-600">Tell us what&apos;s going on. We reply by email and aim to answer {target}.</p>
          <textarea className={`${input} h-32`} maxLength={5000} autoFocus aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} />
          {(plan?.members ?? 0) > 25 && plan?.id === "pro" && isAdmin(me) && <p className="text-xs text-zinc-500">Teams over 25 people get help with onboarding: tell us what you&apos;d like set up.</p>}
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button className={btn} disabled={state === "busy" || !text.trim()} onClick={send}>{state === "busy" ? "Sending…" : "Send"}</button>
            {plan?.priority_support && <a className={btnGhost} href={SUPPORT_WHATSAPP_URL} target="_blank" rel="noreferrer">Message us on WhatsApp</a>}
          </div>
        </div>
      )}
    </Modal>
  );
}
