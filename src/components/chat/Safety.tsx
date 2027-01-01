"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase, displayName, friendlyError, type Message, type Profile } from "@/lib/supabase";
import { signOut } from "@/lib/push";
import { fullDate, plural } from "@/lib/format";
import { APP_NAME } from "@/lib/brand";
import { Modal, RowSkeleton, askConfirm, askText, btn, btnGhost, input, showAlert } from "../ui";
import { Icon } from "../icons";

// Reporting, blocking and deleting your account (supabase/migrations/20261228000000_account_deletion_reports_blocks.sql)

const REASONS = [
  ["spam", "Spam or scam"],
  ["harassment", "Harassment or bullying"],
  ["hate", "Hate speech"],
  ["sexual", "Sexual content"],
  ["violence", "Violence or threats"],
  ["other", "Something else"],
] as const;
type Reason = (typeof REASONS)[number][0];
const reasonLabel = Object.fromEntries(REASONS) as Record<Reason, string>;

// Reports a message, or (without one) the person
export function ReportModal({ person, message, onClose }: { person?: Profile; message?: Message; onClose: () => void }) {
  const [reason, setReason] = useState<Reason | null>(null);
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  async function send() {
    if (!reason) return setError("Choose a reason.");
    setBusy(true);
    setError("");
    const { error } = await supabase.rpc("report_content", { p_reason: reason, p_message: message?.id ?? null, p_user: message ? null : person?.id, p_details: details });
    setBusy(false);
    if (error) return setError(friendlyError(error));
    setSent(true);
  }

  return (
    <Modal title={sent ? "Report sent" : message ? "Report message" : `Report ${displayName(person)}`} onClose={onClose}>
      {sent ? (
        <div className="space-y-4">
          <p className="text-sm text-zinc-600">Thanks. Your admins and the {APP_NAME} team will look at it. You can also block this person from their profile.</p>
          <div className="flex justify-end">
            <button className={btn} onClick={onClose}>Done</button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-zinc-600">
            Your admins and the {APP_NAME} team will see {message ? "this message, " : ""}your name and what you write here. The person you report won&apos;t be told.
          </p>
          <fieldset className="space-y-1">
            <legend className="sr-only">Reason</legend>
            {REASONS.map(([id, label]) => (
              <label key={id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-tm-surface">
                <input type="radio" name="report-reason" checked={reason === id} onChange={() => (setReason(id), setError(""))} />
                {label}
              </label>
            ))}
          </fieldset>
          <textarea className={input} rows={3} maxLength={2000} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Anything else we should know? (optional)" aria-label="Details" />
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
          <div className="flex justify-end gap-2">
            <button className={btnGhost} onClick={onClose}>Cancel</button>
            <button className={btn} onClick={send} disabled={busy}>{busy ? "Sending…" : "Send report"}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

export const confirmBlock = (p?: Profile) =>
  askConfirm(
    `You won't see ${displayName(p)}'s messages or get their notifications and calls, and neither of you can send direct messages to the other. They won't be told. You can unblock them from their profile.`,
    { title: `Block ${displayName(p)}?`, confirmLabel: "Block", danger: true },
  );

// Asks, deletes the account on the server and signs out here. Works without a workspace too.
export async function deleteAccount() {
  const typed = await askText(
    "Delete your account?",
    "This permanently deletes your profile, messages, files, and the threads and meetings you started, including other people's replies in those threads. A company only you are in is deleted too. This can't be undone. Type DELETE to confirm.",
    "DELETE",
    { confirmLabel: "Delete account", danger: true, expect: "DELETE" },
  );
  if (typed === null) return;
  const { data } = await supabase.auth.getSession();
  const out = await fetch("/api/account/delete", { method: "POST", headers: { Authorization: `Bearer ${data.session?.access_token}` } })
    .then(async (res) => (res.ok ? null : (((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Your account couldn't be deleted. Please try again.")))
    .catch(() => "Couldn't reach the server. Check your connection and try again.");
  if (out) return showAlert(out, "Your account wasn't deleted");
  await signOut();
}

type Report = {
  id: string;
  company_name: string;
  reported_name: string;
  reporter_name: string | null;
  message_id: string | null;
  message_body: string | null;
  message_files: number;
  message_deleted: boolean;
  reason: Reason;
  details: string;
  created_at: string;
  resolved_at: string | null;
  priority: boolean;
};

// One company's reports (the Admin page), or without companyId every company's (Super admin)
// onOpen: told how many are open, each time they load
export function Reports({ companyId, notify, onOpen }: { onOpen?: (open: number) => void; companyId?: string; notify: (text: string, error?: boolean) => void }) {
  const [rows, setRows] = useState<Report[] | null>(null);
  const [showDone, setShowDone] = useState(false);
  const load = useCallback(
    () => supabase.rpc("list_reports", { p_company: companyId ?? null }).then(({ data, error }) => (error ? (setRows([]), notify(friendlyError(error), true)) : (setRows((data as Report[]) ?? []), onOpen?.(((data as Report[]) ?? []).filter((r) => !r.resolved_at).length)))),
    [companyId, notify, onOpen],
  );
  useEffect(() => {
    load();
  }, [load]);

  async function resolve(r: Report, remove: boolean) {
    if (remove && !(await askConfirm(`Delete this message from ${r.reported_name} for everyone? This can't be undone.`, { title: "Delete message", confirmLabel: "Delete", danger: true }))) return;
    const { error } = await supabase.rpc("resolve_report", { p_id: r.id, p_remove: remove });
    notify(error ? friendlyError(error) : remove ? "Message deleted and report closed" : "Report closed", !!error);
    if (!error) load();
  }

  const shown = rows?.filter((r) => showDone || !r.resolved_at);
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-sm text-zinc-600">
        <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
        Show closed reports
      </label>
      {!shown && <RowSkeleton count={2} />}
      {shown?.length === 0 && <p className="text-sm text-zinc-500">No open reports.</p>}
      <ul className="space-y-2">
        {shown?.map((r) => (
          <li key={r.id} className={`space-y-2 rounded-xl border border-tm-line bg-tm-card p-4 text-sm ${r.resolved_at ? "opacity-60" : ""}`}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Icon name="flag" size={15} className="text-red-600" />
              <span className="font-semibold">{reasonLabel[r.reason]}</span>
              <span className="text-zinc-500">
                {r.reported_name}, reported by {r.reporter_name ?? "a deleted account"}
                {!companyId && ` · ${r.company_name}`}
              </span>
              {!companyId && r.priority && <span className="rounded-md bg-tm-blue px-1.5 py-0.5 text-[10px] font-semibold text-tm-on-blue">PRIORITY</span>}
              <time dateTime={r.created_at} className="ml-auto text-xs text-zinc-400">{fullDate(r.created_at)}</time>
            </div>
            {r.message_body !== null && (
              <p className="rounded-lg bg-tm-surface px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere] text-zinc-700">
                {r.message_body || <i>No text</i>}
                {r.message_files > 0 && <span className="text-zinc-500"> ({plural(r.message_files, "file")})</span>}
              </p>
            )}
            {r.details && <p className="[overflow-wrap:anywhere] whitespace-pre-wrap text-zinc-600">“{r.details}”</p>}
            {!r.resolved_at && (
              <div className="flex flex-wrap gap-2">
                {r.message_body !== null && !r.message_deleted && <button className={`${btnGhost} text-red-600`} onClick={() => resolve(r, true)}>Delete message</button>}
                <button className={btnGhost} onClick={() => resolve(r, false)}>Close report</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
