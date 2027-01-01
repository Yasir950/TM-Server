"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase, companyHeaders, displayName, activeStatus, inDnd, isAdmin, can, OWNER_ONLY, uploadImage, friendlyError, type Company, type Profile, type Role } from "@/lib/supabase";
import { signOut } from "@/lib/push";
import { Avatar, askConfirm, askText, Logo, Modal, SidePanel, StatusBadge, Tabs, avatarColor, btn, btnDanger, btnGhost, input, showAlert, inputBase } from "../ui";
import { plural } from "@/lib/format";
import { formatPhone, phoneError, withCode } from "@/lib/phone";
import { PhoneField } from "./PhoneField";
import { InCallIcon } from "./InCall";
import { UpgradeNote, capOf, promptUpgrade } from "./Upgrade";
import { useChat } from "./store";
import { ViewShell } from "./Views";
import { TwoStepSetting } from "./Security";
import { ReportModal, confirmBlock, deleteAccount } from "./Safety";
import { ForwardArrow, Icon } from "../icons";
import { appHref, appPath } from "@/lib/domains";
import { useResolvedTheme } from "@/lib/theme";

const INVITE_KEY = "tm-invite";
// Always absolute: without NEXT_PUBLIC_APP_URL appHref gives a bare path, which is useless pasted into an email or chat
export const inviteUrl = (token: string) => new URL(appHref(`/?invite=${encodeURIComponent(token)}`), window.location.origin).toString();
const roleLabel: Record<Role, string> = { owner: "Owner", admin: "Admin", member: "Member", guest: "Guest" };
const roleTag: Record<Role, string> = {
  owner: "bg-tm-blue text-tm-on-blue",
  admin: "bg-tm-blue-light text-tm-blue-dark",
  member: "bg-tm-green-light text-tm-green",
  guest: "bg-amber-50 text-amber-700",
};
const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { dateStyle: "medium" }) : "–");
// "a member", "an admin"
const withArticle = (role: Role) => `${role === "admin" || role === "owner" ? "an" : "a"} ${roleLabel[role].toLowerCase()}`;
// A company website as a link. Typed as "acme.com" it was used as-is, a relative link to a page of this app; anything
// that isn't http(s) after adding the scheme (javascript:, mailto:, …) is shown as plain text instead.
const websiteHref = (site: string) => {
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(site) ? site : `https://${site}`);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
};
// Email addresses typed, pasted or imported into the invite box. "Ana Lee <ana@acme.com>" (as copied from a mail
// client) counts as ana@acme.com. Anything else that isn't an address is returned in `invalid`, so it can be shown
// instead of being dropped without a word.
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}$/i;
const parseEmails = (text: string) => {
  const tokens = text
    .replace(/[^,;\n<>]*<([^<>]+)>/g, " $1 ")
    .split(/[\s,;]+/)
    .map((t) => t.replace(/^["'(]+|["').]+$/g, ""))
    .filter(Boolean);
  const valid = [...new Set(tokens.filter((t) => EMAIL.test(t)).map((t) => t.toLowerCase()))];
  const invalid = [...new Set(tokens.filter((t) => !EMAIL.test(t)))];
  return { valid, invalid };
};

const readInvite = () => {
  try {
    return localStorage.getItem(INVITE_KEY);
  } catch {
    return null;
  }
};
const clearInvite = () => {
  try {
    localStorage.removeItem(INVITE_KEY);
  } catch {}
};

// A workspace's own logo is part of Pro; on Free it shows its initial (plan is missing where it isn't known)
export function CompanyLogo({ company, size = 32 }: { company?: (Pick<Company, "name" | "logo_url"> & { plan?: string }) | null; size?: number }) {
  return (
    <div className="shrink-0 overflow-hidden rounded-[30%] bg-tm-blue text-tm-on-blue" style={{ width: size, height: size }}>
      {company?.logo_url && company.plan !== "free" ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={company.logo_url} alt="" className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full w-full items-center justify-center font-semibold" style={{ fontSize: size * 0.45 }}>
          {company?.name.slice(0, 1).toUpperCase() ?? "?"}
        </div>
      )}
    </div>
  );
}

function ImagePicker({ label, onFile }: { label: string; onFile: (f: File) => Promise<void> }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button type="button" className={btnGhost} disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? "Uploading…" : label}
      </button>
      <input
        ref={ref}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          setBusy(true);
          try {
            await onFile(f);
          } catch (err) {
            showAlert((err as Error).message, "Couldn't use this image");
          }
          setBusy(false);
        }}
      />
    </>
  );
}

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="block space-y-1 text-sm">
    <span className="text-zinc-500">{label}</span>
    {children}
  </label>
);

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="space-y-3 rounded-2xl border border-tm-line bg-tm-card p-4 sm:p-5">
    <h2 className="text-sm font-semibold text-zinc-500">{title}</h2>
    {children}
  </section>
);

// Onboarding: shown until the user belongs to a company -------------------

export function Onboarding({ onClose }: { onClose?: () => void }) {
  const { me, reload, superAdmin, enterCompany } = useChat();
  const dark = useResolvedTheme() === "dark";
  const [tab, setTab] = useState<"create" | "invite" | "find">("create");
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [token, setToken] = useState("");
  // The Find tab's search has its own field: it used to share `handle` with the Create tab, so a search rewrote the
  // handle of the company being created
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ id: string; name: string; logo_url: string | null; member_count: number } | null | undefined>();
  const [requests, setRequests] = useState<{ company_id: string; status: string; created_at: string }[]>([]);
  const [error, setError] = useState("");
  // While a create or join is on its way: the button says so and can't send it twice
  const [busy, setBusy] = useState(false);
  // An error belongs to what was tried: switching tabs or editing a field clears it
  const edit = <T,>(setter: (v: T) => void) => (v: T) => (setError(""), setter(v));
  const switchTab = (t: typeof tab) => (setError(""), setTab(t));
  // Deactivated in the company this account was using: the app lands here once that change arrives (realtime or
  // the next reload), and says why instead of leaving the person in a workspace where every request fails
  const [deactivated, setDeactivated] = useState(false);
  const meId = me?.id;
  const lastCompany = me?.current_company_id;
  useEffect(() => {
    if (onClose || !meId || !lastCompany) return;
    supabase
      .from("company_members")
      .select("status")
      .eq("user_id", meId)
      .eq("company_id", lastCompany)
      .maybeSingle()
      .then(({ data }) => setDeactivated(data?.status === "deactivated"));
  }, [onClose, meId, lastCompany]);

  useEffect(() => {
    if (!superAdmin) return;
    supabase.from("join_requests").select("company_id,status,created_at").then(({ data }) => setRequests(data ?? []));
  }, [superAdmin]);

  // create_company and accept_invite answer with the company's id: open it, starting the app over in it (in this
  // tab; other tabs and devices stay where they are)
  const run = async (p: () => PromiseLike<{ data: unknown; error: { message: string } | null }>) => {
    if (busy) return false;
    setError("");
    setBusy(true);
    const { data, error } = await p();
    if (error) return setBusy(false), setError(friendlyError(error)), false;
    // On success the page starts over, so the button stays busy
    if (typeof data === "string" && (await enterCompany(data))) return true;
    await reload();
    setBusy(false);
    onClose?.();
    return true;
  };

  const body = (
    <div className="space-y-4">
      {/* Finding companies by handle is for super admins only */}
      <Tabs
        tabs={superAdmin ? [["create", "Create"], ["invite", "Join with invite"], ["find", "Find"]] : [["create", "Create"], ["invite", "Join with invite"]]}
        value={tab}
        onChange={switchTab}
      />
      {tab === "create" && (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), run(() => supabase.rpc("create_company", { p_name: name.trim(), p_handle: handle })))}>
          <Field label="Company name">
            <input className={input} value={name} required autoFocus placeholder="e.g. Acme Inc." onChange={(e) => (setError(""), setName(e.target.value), setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 39)))} />
          </Field>
          <Field label="Company handle">
            <input className={input} value={handle} required pattern="[a-z0-9][a-z0-9\-]{1,38}" onChange={(e) => edit(setHandle)(e.target.value.toLowerCase())} />
            <span className="block text-xs text-zinc-400">Lowercase letters, numbers and dashes. Teammates use it to find you.</span>
          </Field>
          <button className={`${btn} w-full py-2.5`} disabled={busy}>{busy ? "Creating…" : "Create company"}</button>
        </form>
      )}
      {tab === "invite" && (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), run(() => supabase.rpc("accept_invite", { p_token: token.trim().split("invite=").pop() })))}>
          <Field label="Invite link or code">
            <input className={input} value={token} required onChange={(e) => edit(setToken)(e.target.value)} placeholder="https://…/?invite=…" />
            <span className="block text-xs text-zinc-400">Paste the link an admin sent you.</span>
          </Field>
          <button className={`${btn} w-full py-2.5`} disabled={busy}>{busy ? "Joining…" : "Join company"}</button>
        </form>
      )}
      {tab === "find" && superAdmin && (
        <div className="space-y-3">
          <form
            className="flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const { data } = await supabase.rpc("find_company", { p_handle: query.trim().toLowerCase().replace(/^@/, "") });
              setFound(data?.[0] ?? null);
            }}
          >
            <input className={input} value={query} onChange={(e) => edit(setQuery)(e.target.value)} placeholder="Company handle, e.g. acme" />
            <button className={`${btnGhost} shrink-0`}>Search</button>
          </form>
          {found === null && <p className="text-sm text-zinc-500">No company with that handle accepts join requests.</p>}
          {found && (
            <div className="flex items-center gap-3 rounded-xl border border-tm-line p-3">
              <CompanyLogo company={found} />
              <div className="flex-1">
                <div className="font-semibold">{found.name}</div>
                <div className="text-xs text-zinc-500">{plural(found.member_count, "member")}</div>
              </div>
              <button
                className={btn}
                onClick={async () => {
                  const { error } = await supabase.rpc("request_join", { p_company: found.id });
                  setError(error ? friendlyError(error) : "");
                  if (!error) setRequests((r) => [...r.filter((x) => x.company_id !== found.id), { company_id: found.id, status: "pending", created_at: new Date().toISOString() }]);
                }}
              >
                Request to join
              </button>
            </div>
          )}
          {requests.some((r) => r.status === "pending") && (
            <p className="text-sm text-zinc-500">
              {plural(requests.filter((r) => r.status === "pending").length, "join request")} waiting for an admin to approve.
            </p>
          )}
        </div>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );

  if (onClose) return <Modal title="Add or join a company" onClose={onClose}>{body}</Modal>;
  return (
    <div className="tm-screen flex flex-col items-center justify-center-safe bg-tm-surface px-4 py-12">
      <Logo height={48} light={dark} />
      <h1 className="mt-8 text-center text-3xl font-bold">Welcome{me ? `, ${displayName(me).split(" ")[0]}` : ""}</h1>
      {deactivated ? (
        <p role="alert" className="mt-2 max-w-sm text-center text-sm text-red-600">
          Your account in your company&apos;s workspace was deactivated by an admin, so you no longer have access to it. Ask an admin to reactivate it, or sign out.
        </p>
      ) : (
        <p className="mt-2 max-w-sm text-center text-sm text-zinc-500">Create a company for your team, or join one you&apos;ve been invited to.</p>
      )}
      <div className="tm-raised mt-8 w-full max-w-md rounded-2xl bg-tm-card p-6">{body}</div>
      <p className="mt-6 text-sm text-zinc-500">
        Not you?{" "}
        <button className="font-semibold text-tm-blue hover:underline" onClick={signOut}>
          Sign out
        </button>{" "}
        or{" "}
        <button className="font-semibold text-red-600 hover:underline" onClick={deleteAccount}>
          delete your account
        </button>
      </p>
    </div>
  );
}

// Workspace picker: after signing in with several workspaces, one is chosen before the app opens (as in Slack), so
// calls, presence and notifications only ever run in the launched one. Chat shows it while the store's needsPick is set.
export function WorkspacePicker() {
  const { companies, companyUnread, openCompany } = useChat();
  const dark = useResolvedTheme() === "dark";
  const [email, setEmail] = useState("");
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [opening, setOpening] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setEmail(data.session?.user.email ?? ""));
  }, []);
  const ids = companies.map((c) => c.id).join();
  useEffect(() => {
    let live = true;
    Promise.all(
      companies.map(async (c) => {
        const { count } = await supabase.from("company_members").select("user_id", { count: "exact", head: true }).eq("company_id", c.id).eq("status", "active");
        return [c.id, count ?? 0] as const;
      }),
    ).then((rows) => live && setCounts(Object.fromEntries(rows)));
    return () => {
      live = false;
    };
    // companies is a new array on every reload; the ids say whether the list changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);

  const open = async (id: string) => {
    if (opening) return;
    setOpening(id);
    if (!(await openCompany(id))) setOpening(null);
  };

  return (
    <div className="tm-screen flex flex-col items-center justify-center-safe overflow-y-auto bg-gradient-to-b from-tm-blue-light to-tm-surface px-4 py-12">
      <Logo height={48} light={dark} />
      <h1 className="mt-8 text-center text-3xl font-bold sm:text-4xl">Welcome back!</h1>
      <p className="mt-2 max-w-md text-center text-zinc-600">Choose a workspace to get started.</p>
      {/* shrink-0: with overflow-hidden, a short window would otherwise squeeze the card and cut off its last row */}
      <div className="tm-raised mt-8 w-full max-w-lg shrink-0 overflow-hidden rounded-2xl border border-tm-line bg-tm-card">
        {/* The app's navy chrome (top bar, rail, sidebar) heads the list */}
        <div className="bg-tm-rail px-5 py-3 text-sm text-tm-rail-muted">
          Workspaces for <b className="text-tm-on-rail">{email}</b>
        </div>
        <ul className="divide-y divide-tm-line">
          {companies.map((c) => {
            const badge = companyUnread[c.id];
            return (
              <li key={c.id} className="flex items-center gap-4 px-5 py-4 transition hover:bg-tm-blue-light/50">
                <CompanyLogo company={c} size={48} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-lg font-semibold">{c.name}</div>
                  <div className="flex items-center gap-2 text-sm text-zinc-500">
                    {c.id in counts && <span>{plural(counts[c.id], "member")}</span>}
                    {badge?.mentions ? (
                      <span className="rounded-full bg-red-600 px-1.5 text-xs font-semibold text-white">{badge.mentions} new</span>
                    ) : badge?.unread ? (
                      <span className="font-medium text-tm-blue">New activity</span>
                    ) : null}
                  </div>
                </div>
                <button className={`${btn} group inline-flex items-center justify-center gap-2 shrink-0 px-5`} disabled={!!opening} onClick={() => open(c.id)} aria-label={`Open ${c.name}`}>
                  {opening === c.id ? "Opening…" : <>Open <ForwardArrow /></>}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="mt-6 flex w-full max-w-lg flex-col items-center gap-3 rounded-2xl border border-tm-blue/15 bg-tm-card/70 px-5 py-4 text-center sm:flex-row sm:text-left">
        <p className="flex-1 text-sm text-zinc-600">Want to use Workchime with a different team?</p>
        <button className={`${btnGhost} shrink-0`} onClick={() => setAdding(true)}>
          Create or join a company
        </button>
      </div>
      <p className="mt-6 text-sm text-zinc-500">
        Not seeing your workspace?{" "}
        <button className="font-semibold text-tm-blue hover:underline" onClick={signOut}>
          Try a different email
        </button>
      </p>
      {adding && <Onboarding onClose={() => setAdding(false)} />}
    </div>
  );
}

// Accepts an invite opened from a link (saved before sign-in by lib/supabase)
export function InviteFromUrl() {
  const { reload, enterCompany } = useChat();
  const [token, setToken] = useState<string | null>(readInvite);
  const [info, setInfo] = useState<{ company_name: string; company_logo: string | null; role: Role; valid: boolean } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (token) supabase.rpc("invite_info", { p_token: token }).then(({ data }) => (data?.[0] ? setInfo(data[0]) : (clearInvite(), setToken(null))));
  }, [token]);

  if (!token || !info) return null;
  const close = () => (clearInvite(), setToken(null), window.history.replaceState(null, "", appPath("/")));
  return (
    <Modal title="Company invitation" onClose={close}>
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <CompanyLogo company={{ name: info.company_name, logo_url: info.company_logo }} size={44} />
          <p className="text-sm">
            You were invited to join <b>{info.company_name}</b> as {withArticle(info.role)}.
          </p>
        </div>
        {!info.valid && <p className="text-sm text-red-600">This invitation has expired or was revoked.</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button className={btnGhost} onClick={close}>Not now</button>
          {info.valid && (
            <button
              className={btn}
              onClick={async () => {
                const { data, error } = await supabase.rpc("accept_invite", { p_token: token });
                if (error) return setError(friendlyError(error));
                close();
                if (!data || !(await enterCompany(data))) await reload();
              }}
            >
              Join {info.company_name}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

// Top bar workspace menu ----------------------------------------------------

// One workspace at a time, as in Slack: the menu is about this workspace, and "Switch workspace" goes back to the
// picker instead of hopping between workspaces in place (which left calls and realtime rooms of the old one behind).
// Creating or joining another company is offered on the picker, not here.
export function CompanySwitcher() {
  const { company, companies, companyUnread, switchWorkspace, setView } = useChat();
  const [open, setOpen] = useState(false);
  // Something new in another workspace: a dot on the logo, and a line in the menu
  const others = companies.filter((c) => c.id !== company?.id);
  const elsewhere = others.some((c) => companyUnread[c.id]?.unread || companyUnread[c.id]?.mentions);
  return (
    <div className="relative min-w-0" onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      <button onClick={() => setOpen(!open)} aria-haspopup="true" aria-expanded={open} className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left transition hover:bg-tm-rail-tint/10">
        <span className="relative shrink-0">
          <CompanyLogo company={company} size={32} />
          {elsewhere && <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-red-600 ring-2 ring-tm-rail" aria-label="New activity in another workspace" />}
        </span>
        {/* Phones show just the logo: the name would truncate to nothing beside the search field */}
        <span className="hidden truncate text-lg font-semibold text-tm-on-rail sm:inline">{company?.name}</span>
        <Icon name="chevronDown" size={16} className="shrink-0 text-tm-rail-muted" />
      </button>
      {open && (
        <div className="tm-pop tm-float absolute top-10 left-0 z-40 w-64 max-w-[calc(100vw-1rem)] rounded-2xl bg-tm-card p-2 text-sm" onMouseLeave={() => setOpen(false)}>
          <div className="flex items-center gap-2 px-2 py-1.5">
            <CompanyLogo company={company} size={28} />
            <span className="flex-1 truncate font-semibold">{company?.name}</span>
          </div>
          <div className="my-1 h-px bg-tm-line" />
          <button onClick={() => (setOpen(false), setView("company"))} className="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-tm-blue-light">Company details</button>
          {others.length > 0 && (
            <button onClick={() => (setOpen(false), switchWorkspace())} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-tm-blue-light">
              <span className="flex-1">Switch workspace…</span>
              {elsewhere && <span className="h-2 w-2 rounded-full bg-red-600" aria-label="New activity in another workspace" />}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// Members directory -------------------------------------------------------

// Square profile photo that fills its box, or the person's initial on their avatar colour
function Photo({ profile, className = "" }: { profile?: Profile; className?: string }) {
  return profile?.avatar_url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={profile.avatar_url} alt="" className={`object-cover ${className}`} />
  ) : (
    <span className={`flex items-center justify-center text-5xl font-semibold text-white ${className}`} style={{ background: avatarColor(profile) }}>
      {displayName(profile).charAt(0).toUpperCase()}
    </span>
  );
}

// Presence dot colour and label, matching Avatar's online/away dot
const presence = (online: boolean, away: boolean) => (online && !away ? ["bg-tm-green", "Active"] : online ? ["bg-amber-400", "Away"] : ["bg-zinc-300", "Offline"]);

type PendingInvite = { id: string; email: string; role: Role; invited_by: string | null; created_at: string; expires_at: string; emailed_at: string | null; token: string };

// Who is in the company and active, as one string: changes when someone joins, leaves or is (de)activated, but not
// on the store's other reloads (each of which builds a new members object)
const rosterKey = (members: Record<string, { user_id: string; status: string }>) =>
  Object.values(members)
    .map((m) => `${m.user_id}:${m.status}`)
    .sort()
    .join();

// Runs `load` again when the window regains focus, so lists the database changes behind the page's back (an invite
// used, a join request sent) don't stay stale while the view is left open in a background tab
function useRefetchOnFocus(load: () => void) {
  useEffect(() => {
    const onFocus = () => document.visibilityState === "visible" && load();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [load]);
}

export function MembersView() {
  const { me, company, members, profiles, online, away, showMember } = useChat();
  const [q, setQ] = useState("");
  const [role, setRole] = useState("");
  const [status, setStatus] = useState("active");
  const [dept, setDept] = useState("");
  const [inviting, setInviting] = useState(false);
  const [pending, setPending] = useState<PendingInvite[]>([]);
  const [pendingNote, setPendingNote] = useState("");
  const admin = isAdmin(me);
  // The same rule invite_members enforces: members invite only when the company allows it (the button used to show
  // for every member and the RPC then refused)
  const canInvite = admin || (me.role === "member" && !!company?.members_can_invite);
  const loadPending = useCallback(() => {
    if (canInvite) supabase.rpc("pending_invites").then(({ data }) => setPending((data as PendingInvite[] | null) ?? []));
  }, [canInvite]);
  // Refetched whenever the member list changes too: someone joining through an invite is what takes it off the list
  const roster = rosterKey(members);
  useEffect(loadPending, [loadPending, roster]);
  useRefetchOnFocus(loadPending);
  const resend = async (i: PendingInvite) => {
    const r = await emailInvites([i.token]);
    setPendingNote(r.sent.length ? `Invitation emailed to ${i.email}` : r.error ?? `Already emailed to ${i.email} in the last 10 minutes`);
    loadPending();
  };
  const revoke = async (i: PendingInvite) => {
    if (!(await askConfirm(`Revoke the invitation for ${i.email}? Its link stops working.`, { confirmLabel: "Revoke", danger: true }))) return;
    const { error } = await supabase.rpc("revoke_invite", { p_id: i.id });
    setPendingNote(error ? friendlyError(error) : `Invitation for ${i.email} revoked`);
    loadPending();
  };
  const depts = [...new Set(Object.values(members).map((m) => m.department).filter(Boolean))].sort();
  const rows = Object.values(members)
    .filter((m) => (!role || m.role === role) && (!status || m.status === status) && (!dept || m.department === dept))
    .filter((m) => `${displayName(profiles[m.user_id])} ${profiles[m.user_id]?.username} ${m.designation} ${m.department} ${m.email ?? ""}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => displayName(profiles[a.user_id]).localeCompare(displayName(profiles[b.user_id])));
  const active = Object.values(members).filter((m) => m.status === "active");
  const activeNow = active.filter((m) => online.has(m.user_id) && !away.has(m.user_id)).length;

  return (
    <ViewShell
      icon="users"
      title="Members"
      subtitle={`${active.length} ${active.length === 1 ? "member" : "members"} · ${activeNow} active now`}
      action={canInvite && <button className={btn} onClick={() => setInviting(true)}>Invite people</button>}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <div className="relative w-full sm:max-w-xs">
            <Icon name="search" size={16} className="absolute top-3 left-3 text-zinc-400" />
            <input className={`${input} pl-9`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, title, department, email" />
          </div>
          <select className={`${inputBase} w-auto`} value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">All roles</option>
            {Object.entries(roleLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          {depts.length > 0 && (
            <select className={`${inputBase} w-auto`} value={dept} onChange={(e) => setDept(e.target.value)}>
              <option value="">All departments</option>
              {depts.map((d) => <option key={d}>{d}</option>)}
            </select>
          )}
          {admin && (
            <select className={`${inputBase} w-auto`} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="active">Active</option>
              <option value="deactivated">Deactivated</option>
              <option value="">All statuses</option>
            </select>
          )}
        </div>
        <p className="text-sm text-zinc-500">
          {rows.length} {rows.length === 1 ? "result" : "results"}
        </p>
        {/* People directory: a card per teammate, like Slack's */}
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2.5">
          {rows.map((m) => {
            const p = profiles[m.user_id];
            const [dot, label] = presence(online.has(m.user_id), away.has(m.user_id));
            return (
              <li key={m.user_id}>
                <button
                  onClick={() => showMember(m.user_id)}
                  className="tm-fade-up flex h-full w-full flex-col overflow-hidden rounded-xl border border-tm-line bg-tm-card text-left transition hover:-translate-y-px hover:border-tm-blue/30"
                >
                  <span className="relative block">
                    <Photo profile={p} className={`aspect-square w-full ${m.status === "deactivated" ? "opacity-50 grayscale" : ""}`} />
                    {m.status === "active" && <span title={label} className={`absolute right-1.5 bottom-1.5 h-3 w-3 rounded-full border-2 border-tm-ring ${dot}`} />}
                  </span>
                  <span className="block min-w-0 p-2">
                    <span className="flex items-center gap-1 text-sm font-semibold text-zinc-900">
                      <span className="truncate">{displayName(p)}</span>
                      <InCallIcon userId={p.id} />
                      <StatusBadge profile={p} />
                      {m.user_id === me.id && <span className="shrink-0 text-xs font-normal text-zinc-400">(you)</span>}
                    </span>
                    <span className="block truncate text-xs text-zinc-500">{m.designation || `@${p?.username}`}</span>
                    <span className="mt-1 flex flex-wrap gap-1 text-[10px] font-medium">
                      <span className={`rounded-md px-1.5 py-0.5 ${roleTag[m.role]}`}>{roleLabel[m.role]}</span>
                      {m.status === "deactivated" && <span className="rounded-md bg-red-50 px-1.5 py-0.5 text-red-600">Deactivated</span>}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {rows.length === 0 && <p className="py-12 text-center text-sm text-zinc-400">No members match</p>}
        {canInvite && pending.length > 0 && (
          <section className="space-y-2 border-t border-tm-line pt-4">
            <h3 className="text-sm font-semibold text-zinc-900">Pending invitations ({pending.length})</h3>
            {pendingNote && <p className="text-xs text-zinc-500">{pendingNote}</p>}
            <ul className="divide-y divide-tm-line rounded-xl border border-tm-line bg-tm-card text-sm">
              {pending.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate font-medium">{i.email}</span>
                  <span className="text-xs text-zinc-500">
                    {roleLabel[i.role]} · {i.emailed_at ? `emailed ${fmtDate(i.emailed_at)}` : "not emailed"} · expires {fmtDate(i.expires_at)}
                  </span>
                  <button className="text-tm-blue hover:underline" onClick={() => resend(i)}>Resend email</button>
                  <button className="text-tm-blue hover:underline" onClick={() => copyLink(i.token, setPendingNote)}>Copy link</button>
                  {admin && <button className="text-red-600 hover:underline" onClick={() => revoke(i)}>Revoke</button>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      {inviting && <InviteModal onClose={() => setInviting(false)} onInvited={loadPending} />}
    </ViewShell>
  );
}

// Copies an invite's join link and says so (the button used to give no sign that anything happened)
const copyLink = (token: string, note: (text: string) => void) =>
  navigator.clipboard.writeText(inviteUrl(token)).then(
    () => note("Link copied"),
    () => note("Couldn't copy the link. Your browser blocked access to the clipboard."),
  );

// Emails each new email invite its join link (api/invites/email). Resolves with the addresses that were emailed.
export async function emailInvites(tokens: string[]): Promise<{ sent: string[]; failed: string[]; error?: string }> {
  const { data: s } = await supabase.auth.getSession();
  const res = await fetch("/api/invites/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}`, ...companyHeaders() },
    body: JSON.stringify({ tokens }),
  }).catch(() => null);
  const body = (await res?.json().catch(() => null)) as { sent?: string[]; failed?: string[]; error?: string } | null;
  return { sent: body?.sent ?? [], failed: body?.failed ?? [], error: res?.ok ? undefined : (body?.error ?? "Couldn't send the invitation emails") };
}

function InviteModal({ onClose, onInvited }: { onClose: () => void; onInvited?: () => void }) {
  const { me, plan } = useChat();
  // Invitations can always be sent; on Free they can't be accepted once the workspace is full
  const full = !!plan?.max_members && plan.members >= plan.max_members;
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [links, setLinks] = useState<{ email: string; token: string; existing?: boolean }[]>([]);
  const [emailed, setEmailed] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Addresses that already belong to someone in the company: invite_members skips them instead of making an invite
  const [members, setMembers] = useState<string[]>([]);
  const csv = useRef<HTMLInputElement>(null);
  const send = async () => {
    const { valid: list, invalid } = parseEmails(emails);
    // Anything that isn't an address stops the send and stays in the box to fix (it used to be dropped silently)
    if (invalid.length) return setError(`${invalid.length === 1 ? "This isn't an email address" : "These aren't email addresses"}: ${invalid.join(", ")}. Fix or remove ${invalid.length === 1 ? "it" : "them"} and send again.`);
    if (!list.length) return setError("Enter at least one email address");
    setBusy(true);
    setError("");
    const { data, error } = await supabase.rpc("invite_members", { p_emails: list, p_role: role });
    setError(friendlyError(error));
    if (data) {
      const created = data as { email: string; token: string; existing: boolean }[];
      const invited = new Set(created.map((l) => l.email));
      setLinks(created);
      setMembers(list.filter((e) => !invited.has(e)));
      setEmails("");
      const r = created.length ? await emailInvites(created.map((l) => l.token)) : { sent: [], failed: [] };
      setEmailed(new Set(r.sent));
      if (r.error || r.failed.length) setError(`${r.error ?? "Some emails couldn't be sent"}. Copy the link for anyone not marked as emailed and send it yourself.`);
      onInvited?.();
    }
    setBusy(false);
  };
  // Only the file's cells with an @ go into the box: its other columns (names, headers) would all be flagged as
  // invalid. A malformed address still comes in, so it is pointed out on send rather than lost.
  const importCsv = async (f: File) => {
    const found = [...new Set((await f.text()).split(/[\s,;<>"']+/).filter((t) => t.includes("@")))];
    if (!found.length) return setError(`No email addresses found in ${f.name}`);
    setError("");
    setEmails((x) => [x.trim(), found.join("\n")].filter(Boolean).join("\n"));
  };
  return (
    <Modal title="Invite people" onClose={onClose}>
      <div className="space-y-3">
        {full && (
          <UpgradeNote cap="members" extra="You can still send invitations; people can join once there is room." onDone={onClose} />
        )}
        <Field label="Email addresses (comma or new line separated, or import a CSV)">
          <textarea className={`${input} h-24`} value={emails} onChange={(e) => (setError(""), setEmails(e.target.value))} placeholder="ana@acme.com, li@acme.com" />
        </Field>
        {/* The native file input (with its "No file chosen" text) is hidden behind a button styled like the others */}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={`${btnGhost} shrink-0 whitespace-nowrap`} onClick={() => csv.current?.click()}>
            Import CSV
          </button>
          <input
            ref={csv}
            type="file"
            accept=".csv,text/csv,text/plain"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) importCsv(f);
            }}
          />
          <select className={`${inputBase} ml-auto w-auto`} value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="Role">
            {isAdmin(me) && plan?.roles && <option value="admin">Admin</option>}
            <option value="member">Member</option>
            {plan?.guests && <option value="guest">Guest</option>}
          </select>
          <button className={`${btn} shrink-0 whitespace-nowrap`} onClick={send} disabled={busy}>{busy ? "Sending…" : "Send invites"}</button>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        {members.length > 0 && (
          <p className="text-sm text-zinc-500">
            Already in the company, so not invited: {members.join(", ")}
          </p>
        )}
        {links.length > 0 && (
          <div className="space-y-1 rounded-xl bg-tm-surface p-3 text-sm">
            <p className="text-zinc-500">Invitations (valid 30 days, single use). They also appear under Members as pending.</p>
            {links.map((l) => (
              <div key={l.token} className="flex items-center gap-2">
                <span className="flex-1 truncate">{l.email}</span>
                {/* A re-invite reuses the pending invite (same link) and re-sends it, at most once every 10 minutes */}
                <span className={emailed.has(l.email) ? "text-xs text-green-700" : "text-xs text-zinc-500"}>
                  {emailed.has(l.email) ? (l.existing ? "Already invited · emailed again" : "Emailed") : l.existing && !error ? "Already invited · emailed in the last 10 min" : "Not emailed"}
                </span>
                <button className="text-tm-blue hover:underline" onClick={() => navigator.clipboard.writeText(inviteUrl(l.token))}>Copy link</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

// Member details card -------------------------------------------------------

const InfoList = ({ title, rows }: { title: string; rows: [string, React.ReactNode][] }) => (
  <section className="space-y-2.5 border-t border-tm-line pt-4">
    <h4 className="text-sm font-semibold text-zinc-900">{title}</h4>
    <dl className="space-y-2 text-sm">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt className="text-xs text-zinc-500">{k}</dt>
          <dd className="truncate">{v}</dd>
        </div>
      ))}
    </dl>
  </section>
);

// Removing or deactivating someone. On a paid plan their seat is paid until the period ends and isn't refunded, so they
// keep access until then unless it is ended now.
function EndAccess({ person, how, until, onClose, onDone }: { person: Profile; how: "removed" | "deactivated"; until: string | null; onClose: () => void; onDone: (gone: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const remove = how === "removed";
  const end = async (now: boolean) => {
    setBusy(true);
    const { data, error } = remove
      ? await supabase.rpc("remove_member", { p_user: person.id, p_now: now })
      : await supabase.rpc("set_member_status", { p_user: person.id, p_active: false, p_now: now });
    setBusy(false);
    if (error) return setError(friendlyError(error));
    onClose();
    onDone(!data);
  };
  const verb = remove ? "Remove" : "Deactivate";
  return (
    <Modal title={`${verb} ${displayName(person)}?`} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-zinc-600">
          {remove ? "They lose access to the company's channels and projects. Their messages stay." : "They lose access to the company until an admin reactivates them. Their messages stay."}
          {until && ` Their seat is paid until ${fmtDate(until)} and isn't billed after that. There is no refund if you end their access earlier, but someone new can take the seat at no extra charge.`}
        </p>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button className={btnGhost} onClick={onClose} disabled={busy}>Cancel</button>
          {until && <button className={btn} onClick={() => end(false)} disabled={busy}>{verb} on {fmtDate(until)}</button>}
          <button className={btnDanger} onClick={() => end(true)} disabled={busy}>{verb} now</button>
        </div>
      </div>
    </Modal>
  );
}

// Profile pane docked on the right, opened by clicking anyone's name or card
export function MemberCard() {
  const { me, company, members, profiles, online, away, memberCard, showMember, setActive, setHuddle, reload, blocked, setBlocked, plan } = useChat();
  const [reporting, setReporting] = useState(false);
  const [ending, setEnding] = useState<"removed" | "deactivated" | null>(null);
  const m = memberCard ? members[memberCard] : undefined;
  const p = memberCard ? profiles[memberCard] : undefined;
  const [designation, setDesignation] = useState(m?.designation ?? "");
  const [department, setDepartment] = useState(m?.department ?? "");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  if (!m || !p) return null;
  const admin = isAdmin(me);
  const self = m.user_id === me.id;
  const status = activeStatus(p);
  const [dot, label] = presence(online.has(p.id), away.has(p.id));
  const close = () => showMember(null);
  const rpc = async (fn: string, args: object) => {
    const { error } = await supabase.rpc(fn, args);
    setError(friendlyError(error));
    if (!error) await reload();
  };
  // Opens (creating if needed) the DM with this person and returns its id
  const openDm = async () => {
    const { data, error } = await supabase.rpc("get_or_create_dm", { p_user_ids: [m.user_id] });
    if (error) return setError(friendlyError(error)), null;
    await reload();
    close();
    setActive(data);
    return data as string;
  };
  const contact: [string, React.ReactNode][] = [
    ["Email", m.email ? <a className="text-tm-blue hover:underline" href={`mailto:${m.email}`}>{m.email}</a> : "Hidden"],
    ["Phone", m.phone ? <a className="text-tm-blue hover:underline" href={`tel:${m.phone}`}>{formatPhone(m.phone)}</a> : "Not shared"],
  ];
  const about: [string, React.ReactNode][] = [
    ["Department", m.department || "–"],
    ["Role", roleLabel[m.role]],
    ["Joined", fmtDate(m.joined_at)],
    ...(admin
      ? ([
          ["Status", m.leaves_at ? `${m.leaves_how === "removed" ? "Removed" : "Deactivated"}, access until ${fmtDate(m.leaves_at)}` : m.status === "active" ? "Active" : "Deactivated"],
          ["Last sign-in", fmtDate(m.last_sign_in_at)],
          ["Invited by", m.invited_by ? displayName(profiles[m.invited_by]) : "–"],
        ] as [string, React.ReactNode][])
      : []),
  ];

  return (
    <SidePanel title="Profile" onClose={close}>
      <div className="space-y-5">
        <div className="flex justify-center">
          <Photo profile={p} className={`h-32 w-32 rounded-2xl ${m.status === "deactivated" ? "opacity-50 grayscale" : ""}`} />
        </div>
        <div className="space-y-1 text-center">
          <h3 className="text-xl font-bold text-zinc-900">
            {displayName(p)}
            {self && <span className="ml-1.5 text-sm font-normal text-zinc-400">(you)</span>}
          </h3>
          {m.designation && <p className="text-[15px] text-zinc-700">{m.designation}</p>}
          <p className="text-sm text-zinc-500">@{p.username}</p>
          {status && (
            <p className="flex items-center justify-center gap-1.5 pt-1 text-sm text-zinc-700">
              {status.emoji ? <span>{status.emoji}</span> : <Icon name="messages" size={15} className="text-zinc-400" />}
              <span className="truncate">{status.text}</span>
            </p>
          )}
          {m.status === "active" ? (
            <p className="flex items-center justify-center gap-2 pt-1 text-sm text-zinc-600">
              <span className={`h-2.5 w-2.5 rounded-full ${dot}`} />
              {label}
              {inDnd(p) && (
                <span className="inline-flex items-center gap-1 text-zinc-400">
                  · <Icon name="moon" size={13} /> Notifications paused
                </span>
              )}
            </p>
          ) : (
            <p className="pt-1 text-sm font-medium text-red-600">Deactivated</p>
          )}
        </div>
        <div className="flex gap-2">
          {self ? (
            <button className={`${btnGhost} flex-1`} onClick={() => setEditing(true)}>Edit profile</button>
          ) : (
            m.status === "active" && (
              <>
                <button className={`${btn} flex flex-1 items-center justify-center gap-2`} onClick={openDm}>
                  <Icon name="messages" size={16} />
                  Message
                </button>
                <button className={`${btnGhost} flex items-center justify-center`} title="Voice call" aria-label="Voice call" onClick={async () => { const id = await openDm(); if (id) setHuddle(id); }}>
                  <Icon name="phone" size={16} />
                </button>
                <button className={`${btnGhost} flex items-center justify-center`} title="Video call" aria-label="Video call" onClick={async () => { const id = await openDm(); if (id) setHuddle(id, true); }}>
                  <Icon name="video" size={16} />
                </button>
              </>
            )
          )}
        </div>
        <InfoList title="Contact information" rows={contact} />
        <InfoList title="About" rows={about} />
        {admin && !self && m.role !== "owner" && (
          <div className="space-y-3 rounded-xl border border-tm-line p-3">
            <div className="text-sm font-semibold text-zinc-500">Admin</div>
            <div className="grid grid-cols-2 gap-2">
              <input className={input} value={designation} onChange={(e) => setDesignation(e.target.value)} placeholder="Designation" />
              <input className={input} value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="Department" />
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                className={btnGhost}
                onClick={async () => {
                  const { error } = await supabase.from("company_members").update({ designation, department }).eq("company_id", me.current_company_id).eq("user_id", m.user_id);
                  setError(friendlyError(error));
                  if (!error) await reload();
                }}
              >
                Save details
              </button>
              <select className={`${inputBase} w-auto`} value={m.role} onChange={(e) => rpc("set_member_role", { p_user: m.user_id, p_role: e.target.value })}>
                {/* Admins and guests are Pro roles; someone who already has one keeps showing it */}
                {(plan?.roles || m.role === "admin") && <option value="admin">Admin</option>}
                <option value="member">Member</option>
                {(plan?.guests || m.role === "guest") && <option value="guest">Guest</option>}
              </select>
              {m.status === "active" && !m.leaves_at ? (
                plan?.provisioning && can(me, company, "remove_members") && (
                  <button className={btnGhost} onClick={() => setEnding("deactivated")}>
                    Deactivate
                  </button>
                )
              ) : (
                can(me, company, "remove_members") && (
                  <button className={btnGhost} onClick={() => rpc("set_member_status", { p_user: m.user_id, p_active: true })}>
                    {m.leaves_at ? "Keep in the company" : "Reactivate"}
                  </button>
                )
              )}
              {me.role === "owner" && m.status === "active" && (
                <button
                  className={btnGhost}
                  onClick={async () =>
                    (await askConfirm(`Make ${displayName(p)} the owner of the company? You will become an admin, and only they can give ownership back.`, { title: "Transfer ownership?", confirmLabel: "Transfer ownership", danger: true })) &&
                    rpc("transfer_ownership", { p_user: m.user_id })
                  }
                >
                  Transfer ownership
                </button>
              )}
              {can(me, company, "remove_members") && (
                <button className={`${btnGhost} text-red-600`} onClick={() => setEnding("removed")}>
                  Remove from company
                </button>
              )}
            </div>
          </div>
        )}
        {!self && (
          <div className="flex gap-2">
            <button className={`${btnGhost} flex flex-1 items-center justify-center gap-2`} onClick={async () => (blocked.has(p.id) || (await confirmBlock(p))) && setBlocked(p.id, !blocked.has(p.id))}>
              <Icon name="ban" size={16} />
              {blocked.has(p.id) ? "Unblock" : "Block"}
            </button>
            <button className={`${btnGhost} flex flex-1 items-center justify-center gap-2`} onClick={() => setReporting(true)}>
              <Icon name="flag" size={16} />
              Report
            </button>
          </div>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>
      {reporting && <ReportModal person={p} onClose={() => setReporting(false)} />}
      {ending && (
        <EndAccess
          person={p}
          how={ending}
          // Already leaving: what's left to choose is ending it now
          until={m.leaves_at || m.status !== "active" ? null : (plan?.paid_until ?? null)}
          onClose={() => setEnding(null)}
          onDone={async (gone) => {
            if (gone && ending === "removed") close();
            await reload();
          }}
        />
      )}
      {editing && <ProfileModal onClose={() => setEditing(false)} />}
    </SidePanel>
  );
}

// My profile -----------------------------------------------------------------

export function ProfileModal({ onClose }: { onClose: () => void }) {
  const { me, members, reload } = useChat();
  const mine = members[me.id];
  const [fullName, setFullName] = useState(me.full_name);
  const [username, setUsername] = useState(me.username);
  const [designation, setDesignation] = useState(mine?.designation ?? "");
  const [phone, setPhone] = useState(withCode(mine?.phone ?? ""));
  const [phoneVisible, setPhoneVisible] = useState(mine?.phone_visible ?? false);
  const [email, setEmail] = useState(mine?.email ?? "");
  // The account's real email and any change still waiting for confirmation, read from Supabase Auth
  // (members[].email only changes once a change is confirmed, so comparing against it re-sends emails)
  const [authEmail, setAuthEmail] = useState<{ current: string; pending: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      const current = data.user?.email ?? "";
      const pending = data.user?.new_email ?? "";
      setAuthEmail({ current, pending });
      if (current) setEmail(pending || current);
    });
  }, []);

  const save = async () => {
    const badPhone = phoneError(phone);
    if (badPhone) return setNotice(badPhone);
    const nextEmail = email.trim().toLowerCase();
    if (nextEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(nextEmail)) return setNotice("Enter a valid email address.");
    const current = (authEmail?.current ?? mine?.email ?? "").toLowerCase();
    const pending = (authEmail?.pending ?? "").toLowerCase();
    // Only ask Supabase to send confirmation emails for a genuinely new address
    const emailChanged = !!nextEmail && nextEmail !== current && nextEmail !== pending;

    setBusy(true);
    setNotice("");
    const [profileRes, memberRes] = await Promise.all([
      supabase.from("profiles").update({ full_name: fullName.trim(), username: username.trim().toLowerCase() }).eq("id", me.id),
      supabase.from("company_members").update({ designation: designation.trim(), phone, phone_visible: phoneVisible }).eq("company_id", me.current_company_id).eq("user_id", me.id),
    ]);
    const profileErr = profileRes.error ?? memberRes.error;
    if (profileErr) {
      setBusy(false);
      return setNotice(friendlyError(profileErr));
    }

    let emailMsg = "";
    if (emailChanged) {
      const { error } = await supabase.auth.updateUser({ email: nextEmail }, { emailRedirectTo: appHref("/") });
      if (!error) {
        setAuthEmail({ current, pending: nextEmail });
        emailMsg = ` Check ${current || "your old inbox"} and ${nextEmail} to confirm the new email address.`;
      } else if (error.status === 429 || /rate limit/i.test(error.message)) {
        emailMsg = " Your email wasn't changed: too many confirmation emails were sent recently. Please try again in an hour.";
      } else {
        emailMsg = ` Your email wasn't changed: ${error.message}`;
      }
    } else if (pending && nextEmail === pending) {
      emailMsg = ` Your change to ${pending} is still waiting for confirmation. Check both inboxes.`;
    }

    await reload();
    setBusy(false);
    setNotice(`Profile saved.${emailMsg}`);
  };

  return (
    <Modal title="Edit profile" onClose={onClose}>
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <Avatar profile={me} size={64} />
          <ImagePicker
            label="Upload photo"
            onFile={async (f) => {
              const url = await uploadImage(me.id, f);
              await supabase.from("profiles").update({ avatar_url: url }).eq("id", me.id);
              await reload();
            }}
          />
          {me.avatar_url && (
            <button className="text-sm text-zinc-500 hover:underline" onClick={async () => (await supabase.from("profiles").update({ avatar_url: null }).eq("id", me.id), reload())}>
              Remove
            </button>
          )}
        </div>
        <Field label="Full name"><input className={input} value={fullName} onChange={(e) => setFullName(e.target.value)} /></Field>
        <Field label="Username"><input className={input} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Used for @mentions" /></Field>
        <Field label="Designation"><input className={input} value={designation} onChange={(e) => setDesignation(e.target.value)} placeholder="e.g. Sales Manager" /></Field>
        <Field label="Email"><input className={input} type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <PhoneField label="Phone number" value={phone} onChange={setPhone} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={phoneVisible} onChange={(e) => setPhoneVisible(e.target.checked)} />
          Show my phone number to the company
        </label>
        {notice && <p className="text-sm text-zinc-600">{notice}</p>}
        <div className="flex justify-end gap-2">
          <button className={btnGhost} onClick={onClose}>Close</button>
          <button className={btn} onClick={save} disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
        <TwoStepSetting />
        <div className="border-t border-tm-line pt-3">
          <button className="text-sm font-medium text-red-600 hover:underline" onClick={deleteAccount}>Delete account</button>
        </div>
      </div>
    </Modal>
  );
}

// Company details + settings ------------------------------------------------

type Invite = { id: string; email: string | null; role: Role; token: string; uses: number; max_uses: number | null; expires_at: string; revoked_at: string | null; invited_by: string | null };

// The company profile fields an admin edits in the form below
const PROFILE_FIELDS = ["name", "handle", "email", "phone", "industry", "size", "website", "address", "description"] as const;
type ProfileField = (typeof PROFILE_FIELDS)[number];
const profileValue = (form: Company, k: ProfileField) => (k === "handle" ? form.handle.trim().toLowerCase() : form[k]);

export function CompanyView() {
  const { me, company, members, profiles, reload, showMember, plan } = useChat();
  const admin = isAdmin(me);
  const settings = can(me, company, "change_settings");
  const owner = me.role === "owner";
  const [form, setForm] = useState<Company>(company!);
  // The company as it was when the form last took it in. A save sends only the fields changed since then, and only
  // if they still hold these values, so two admins editing at once don't silently undo each other's changes.
  const [base, setBase] = useState<Company>(company!);
  const [seen, setSeen] = useState<Company>(company!);
  // Another admin's saved change (arriving over Realtime) fills the fields this admin hasn't touched. A field being
  // edited keeps the value it started from in base, so saving it over the other change is caught as a conflict.
  if (company && company !== seen) {
    setSeen(company);
    const touched = PROFILE_FIELDS.filter((k) => form[k] !== base[k]);
    setBase({ ...company, ...Object.fromEntries(touched.map((k) => [k, base[k]])) });
    setForm({ ...company, ...Object.fromEntries(touched.map((k) => [k, form[k]])) });
  }
  const [invites, setInvites] = useState<Invite[]>([]);
  const [requests, setRequests] = useState<{ user_id: string; full_name: string; username: string; email: string; created_at: string }[]>([]);
  const [domains, setDomains] = useState<string[]>([]);
  const [domain, setDomain] = useState("");
  const [link, setLink] = useState({ role: "member", days: "7", max: "" });
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  // The notice floats over the page (it used to sit at the top, scrolled out of sight) and fades after a while
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), notice.error ? 10_000 : 5000);
    return () => clearTimeout(t);
  }, [notice]);

  // Bumped after each change so the admin lists below refetch
  const [tick, setTick] = useState(0);
  const companyId = company?.id;

  const loadLists = useCallback(() => {
    if (!admin || !companyId) return;
    Promise.all([
      supabase.from("company_invites").select("*").eq("company_id", companyId).is("revoked_at", null).gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }),
      supabase.rpc("pending_join_requests"),
      supabase.from("company_domains").select("domain").eq("company_id", companyId),
    ]).then(([{ data: inv }, { data: req }, { data: dom }]) => {
      // Used-up invites can't be used any more, so they leave the list (PostgREST can't compare uses to max_uses)
      setInvites(((inv ?? []) as Invite[]).filter((i) => i.max_uses === null || i.uses < i.max_uses));
      setRequests(req ?? []);
      setDomains((dom ?? []).map((d) => d.domain));
    });
  }, [companyId, admin]);
  // Also refetched when the member list changes (someone joining is what uses an invite or settles a join request)
  // and when the window regains focus, so usage counts and used-up invites don't go stale while the page is open
  const roster = rosterKey(members);
  useEffect(loadLists, [loadLists, tick, roster]);
  useRefetchOnFocus(loadLists);

  if (!company) return null;
  const done = async (error: { message: string; code?: string; hint?: string | null } | null, ok: string) => {
    const cap = capOf(error);
    if (cap) promptUpgrade(cap);
    setNotice(error ? { text: friendlyError(error), error: true } : { text: ok });
    if (!error) {
      await reload();
      setTick((t) => t + 1);
    }
  };
  const set = (k: keyof Company) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  const active = Object.values(members).filter((m) => m.status === "active");
  const ownerProfile = profiles[company.owner_id ?? ""];
  // With no company phone, the owner's own number stands in. company_directory() leaves it empty for anyone who may
  // not see it, so an unshared number only shows to the owner and admins, and says so.
  const ownerMember = members[company.owner_id ?? ""];
  const phoneText = company.phone
    ? formatPhone(company.phone)
    : ownerMember?.phone
      ? `${formatPhone(ownerMember.phone)} (owner${ownerMember.phone_visible ? "" : ", only admins can see this"})`
      : "–";

  return (
    <ViewShell icon="users" title="Company" subtitle={company.name}>
      <div className="mx-auto max-w-3xl space-y-3 md:p-6">
        {notice && (
          <div
            role={notice.error ? "alert" : "status"}
            className={`tm-fade fixed bottom-20 left-1/2 z-50 w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-xl px-4 py-2 text-sm shadow-lg md:bottom-4 ${notice.error ? "bg-red-50 text-red-700" : "bg-tm-blue-light text-tm-blue-dark"}`}
          >
            {notice.text}
          </div>
        )}
        <Card title="Company details">
          <div className="flex items-center gap-4">
            <CompanyLogo company={company} size={64} />
            <div className="min-w-0 flex-1">
              <div className="text-lg font-semibold">{company.name}</div>
              <div className="text-sm text-zinc-500">@{company.handle} · {plural(active.length, "member")}</div>
            </div>
          </div>
          {company.description && <p className="text-sm">{company.description}</p>}
          <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-y-1.5 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
            {(
              [
                ["Owner", ownerProfile ? <button className="text-tm-blue hover:underline" onClick={() => showMember(ownerProfile.id)}>{displayName(ownerProfile)}</button> : "–"],
                ["Admins", active.filter((m) => m.role === "admin").map((m) => displayName(profiles[m.user_id])).join(", ") || "–"],
                ["Email", company.email || "–"],
                ["Phone", phoneText],
                ["Website", company.website ? (websiteHref(company.website) ? <a className="text-tm-blue hover:underline" href={websiteHref(company.website)!} target="_blank" rel="noreferrer">{company.website}</a> : company.website) : "–"],
                ["Industry", company.industry || "–"],
                ["Size", company.size || "–"],
                ["Address", company.address || "–"],
                ["Created", fmtDate(company.created_at)],
              ] as [string, React.ReactNode][]
            ).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-zinc-500">{k}</dt>
                <dd className="break-words">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>

        {admin && !settings && <p className="text-sm text-zinc-500">{OWNER_ONLY}</p>}
        {settings && (
          <Card title="Edit company profile">
            <div className="flex items-center gap-3">
              <CompanyLogo company={company} size={48} />
              {plan && !plan.branding && <span className="text-sm text-zinc-500">Your own logo is part of Pro.</span>}
              {plan?.branding && <ImagePicker
                label="Upload logo"
                onFile={async (f) => {
                  const url = await uploadImage(`company/${company.id}`, f);
                  const { error } = await supabase.from("companies").update({ logo_url: url }).eq("id", company.id);
                  await done(error, "Logo updated");
                }}
              />}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name"><input className={input} value={form.name} onChange={set("name")} /></Field>
              <Field label="URL handle"><input className={input} value={form.handle} onChange={set("handle")} disabled={!owner} /></Field>
              <Field label="Company email"><input className={input} type="email" value={form.email} onChange={set("email")} /></Field>
              <PhoneField label="Phone" value={form.phone} onChange={(phone) => setForm({ ...form, phone })} />
              <Field label="Industry"><input className={input} value={form.industry} onChange={set("industry")} /></Field>
              <Field label="Size">
                <select className={input} value={form.size} onChange={(e) => setForm({ ...form, size: e.target.value })}>
                  {["", "1–10", "11–50", "51–200", "201+"].map((s) => <option key={s} value={s}>{s || "–"}</option>)}
                </select>
              </Field>
              <Field label="Website"><input className={input} value={form.website} onChange={set("website")} placeholder="https://" /></Field>
              <Field label="Address"><input className={input} value={form.address} onChange={set("address")} /></Field>
            </div>
            <Field label="Description"><textarea className={`${input} h-20`} maxLength={500} value={form.description} onChange={set("description")} /></Field>
            <button
              className={btn}
              onClick={async () => {
                const changed = PROFILE_FIELDS.filter((k) => profileValue(form, k) !== base[k]);
                if (!changed.length) return setNotice({ text: "No changes to save" });
                const badPhone = changed.includes("phone") && phoneError(form.phone);
                if (badPhone) return setNotice({ text: badPhone, error: true });
                // Only the changed fields, and only while they still hold the values this form started from
                let q = supabase.from("companies").update(Object.fromEntries(changed.map((k) => [k, profileValue(form, k)]))).eq("id", company.id);
                for (const k of changed) q = q.eq(k, base[k]);
                const { data, error } = await q.select("id");
                if (!error && !data?.length) {
                  // The admin has now been told: the next save goes over the latest saved values
                  const { data: fresh } = await supabase.from("companies").select("*").eq("id", company.id).maybeSingle();
                  if (fresh) setBase(fresh as Company);
                  await reload();
                  return setNotice({ text: "Another admin changed this profile while you were editing. Your edits are still in the form: check them and save again.", error: true });
                }
                if (!error) setBase((b) => ({ ...b, ...Object.fromEntries(changed.map((k) => [k, profileValue(form, k)])) }));
                await done(error, "Company profile saved");
              }}
            >
              Save
            </button>
          </Card>
        )}

        {admin && (
          <Card title={`Join requests (${requests.length})`}>
            {requests.length === 0 && <p className="text-sm text-zinc-400">No pending requests</p>}
            {requests.map((r) => (
              <div key={r.user_id} className="flex items-center gap-2 text-sm">
                <span className="flex-1 truncate">
                  <b>{r.full_name || `@${r.username}`}</b> {r.email} · {fmtDate(r.created_at)}
                </span>
                <button className={btnGhost} onClick={async () => done((await supabase.rpc("review_join", { p_user: r.user_id, p_approve: false })).error, "Request declined")}>Decline</button>
                <button className={btn} onClick={async () => done((await supabase.rpc("review_join", { p_user: r.user_id, p_approve: true })).error, "Member added")}>Approve</button>
              </div>
            ))}
          </Card>
        )}

        {admin && (
          <Card title="Invitations and invite links">
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Role">
                <select className={input} value={link.role} onChange={(e) => setLink({ ...link, role: e.target.value })}>
                  <option value="member">Member</option>
                  {plan?.guests && <option value="guest">Guest</option>}
                </select>
              </Field>
              <Field label="Expires after">
                <select className={input} value={link.days} onChange={(e) => setLink({ ...link, days: e.target.value })}>
                  <option value="1">1 day</option>
                  <option value="7">7 days</option>
                  <option value="30">30 days</option>
                </select>
              </Field>
              <Field label="Max uses">
                <input className={`${inputBase} w-24`} type="number" min={1} value={link.max} onChange={(e) => setLink({ ...link, max: e.target.value })} placeholder="∞" />
              </Field>
              <button
                className={btn}
                onClick={async () => {
                  const { data, error } = await supabase.rpc("create_invite_link", { p_role: link.role, p_days: Number(link.days), p_max_uses: link.max ? Number(link.max) : null });
                  if (data) await navigator.clipboard.writeText(inviteUrl(data)).catch(() => {});
                  await done(error, "Invite link created and copied");
                }}
              >
                Create invite link
              </button>
            </div>
            <ul className="divide-y divide-tm-line text-sm">
              {invites.map((i) => (
                <li key={i.id} className="flex items-center gap-2 py-1.5">
                  <span className="flex-1 truncate">{i.email ?? "Invite link"} · {roleLabel[i.role]} · {i.uses}/{i.max_uses ?? "∞"} used · expires {fmtDate(i.expires_at)}</span>
                  <button className="text-tm-blue hover:underline" onClick={() => copyLink(i.token, (text) => setNotice({ text }))}>Copy</button>
                  <button
                    className="text-red-600 hover:underline"
                    onClick={async () =>
                      (await askConfirm(`Revoke ${i.email ? `the invitation for ${i.email}` : "this invite link"}? Its link stops working.`, { confirmLabel: "Revoke", danger: true })) &&
                      done((await supabase.rpc("revoke_invite", { p_id: i.id })).error, "Invite revoked")
                    }
                  >
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {admin && (
          <Card title="Join settings">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" disabled={!settings} checked={company.allow_join_requests} onChange={async (e) => done((await supabase.from("companies").update({ allow_join_requests: e.target.checked }).eq("id", company.id)).error, "Saved")} />
              People can find this company by its handle and request to join
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" disabled={!settings} checked={company.members_can_invite} onChange={async (e) => done((await supabase.from("companies").update({ members_can_invite: e.target.checked }).eq("id", company.id)).error, "Saved")} />
              Members can invite people
            </label>
            <div className="space-y-2">
              <div className="text-sm text-zinc-500">Approved email domains: anyone signing up with these joins automatically{owner ? "" : " (owner only)"}</div>
              {domains.map((d) => (
                <div key={d} className="flex items-center gap-2 text-sm">
                  <span className="flex-1">@{d}</span>
                  {owner && (
                    <button
                      className="text-red-600 hover:underline"
                      onClick={async () =>
                        (await askConfirm(`Remove @${d}? People who sign up with it will no longer join automatically. Current members stay.`, { confirmLabel: "Remove", danger: true })) &&
                        done((await supabase.from("company_domains").delete().eq("domain", d)).error, "Domain removed")
                      }
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
              {owner && (
                <form className="flex gap-2" onSubmit={async (e) => (e.preventDefault(), await done((await supabase.from("company_domains").insert({ domain: domain.trim().toLowerCase().replace(/^@/, ""), company_id: company.id })).error, "Domain added"), setDomain(""))}>
                  <input className={input} value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="acme.com" />
                  <button className={`${btnGhost} shrink-0 whitespace-nowrap`}>Add domain</button>
                </form>
              )}
            </div>
          </Card>
        )}

        <Card title="Danger zone">
          <div className="flex flex-wrap gap-2">
            {!owner && (
              <button className={btnGhost} onClick={async () => (await askConfirm(`Leave ${company.name}?`, { confirmLabel: "Leave", danger: true })) && done((await supabase.rpc("leave_company")).error, "You left the company")}>
                Leave company
              </button>
            )}
            {owner && (
              <button
                className={btnDanger}
                onClick={async () =>
                  (await askText("Delete company", `This deletes every channel, message and file in ${company.name}. Type the company handle "${company.handle}" to confirm.`, company.handle, { confirmLabel: "Delete company", danger: true, expect: company.handle })) !== null &&
                  done((await supabase.rpc("delete_company")).error, "Company deleted")
                }
              >
                Delete company
              </button>
            )}
            {owner && <p className="text-xs text-zinc-500">To leave, first transfer ownership from a member&apos;s details card.</p>}
          </div>
        </Card>
      </div>
    </ViewShell>
  );
}
