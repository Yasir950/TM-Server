import { useState } from "react";
import { ScrollView, Share, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { supabase, isAdmin, webAppUrl, WEB_URL, type Role, companyHeaders } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { friendlyError, PRO_LIFTS_IT } from "@/lib/errors";
import { showsPlans } from "@/lib/runtime";
import Choice from "@/components/Choice";
import { Button, Label, useColors, useField } from "@/components/ui";

const inviteUrl = (token: string) => webAppUrl(`?invite=${encodeURIComponent(token)}`);

// Emails the join links through the web app's /api/invites/email, like the web InviteModal. Before this the phone
// only made links, so invites created here always showed "not emailed" under Members.
// Addresses typed or pasted into the box. "Ana Lee <ana@acme.com>" (as copied from a mail client) counts as
// ana@acme.com. Anything else that isn't an address is returned in `invalid`, so it can be shown instead of being
// dropped without a word.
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

async function emailInvites(tokens: string[]): Promise<{ sent: string[]; failed: string[]; error?: string }> {
  const { data: s } = await supabase.auth.getSession();
  const res = await fetch(`${WEB_URL}/api/invites/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}`, ...companyHeaders() },
    body: JSON.stringify({ tokens }),
  }).catch(() => null);
  const body = (await res?.json().catch(() => null)) as { sent?: string[]; failed?: string[]; error?: string } | null;
  return { sent: body?.sent ?? [], failed: body?.failed ?? [], error: res?.ok ? undefined : (body?.error ?? "Couldn't send the invitation emails") };
}

// Port of InviteModal: one single-use join link per email address, emailed and shareable from the phone
export default function Invite() {
  const C = useColors();
  const field = useField();
  const { me, plan } = useChat();
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [links, setLinks] = useState<{ email: string; token: string }[]>([]);
  const [emailed, setEmailed] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Addresses that already belong to someone in the company: invite_members skips them instead of making an invite
  const [already, setAlready] = useState<string[]>([]);

  async function send() {
    if (busy) return;
    const { valid: list, invalid } = parseEmails(emails);
    // Anything that isn't an address stops the send and stays in the box to fix (it used to be dropped silently)
    if (invalid.length) return setError(`${invalid.length === 1 ? "This isn't an email address" : "These aren't email addresses"}: ${invalid.join(", ")}. Fix or remove ${invalid.length === 1 ? "it" : "them"} and send again.`);
    if (!list.length) return setError("Enter at least one email address");
    setBusy(true);
    setError("");
    const { data, error } = await supabase.rpc("invite_members", { p_emails: list, p_role: role });
    setError(friendlyError(error));
    if (data) {
      const created = data as { email: string; token: string }[];
      const invited = new Set(created.map((l) => l.email.toLowerCase()));
      setLinks(created);
      setAlready(list.filter((e) => !invited.has(e)));
      setEmails("");
      const r = created.length ? await emailInvites(created.map((l) => l.token)) : { sent: [], failed: [] as string[], error: undefined };
      setEmailed(new Set(r.sent));
      if (r.error || r.failed.length) setError(`${r.error ?? "Some emails couldn't be sent"}. Share the link with anyone not marked as emailed.`);
    }
    setBusy(false);
  }

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
      {!!plan?.max_members && plan.members >= plan.max_members && (
        <Text style={{ color: C.muted }}>This workspace has all {plan.max_members} members it can have. You can still send invitations; people can join once there is room.{showsPlans && plan.id === "free" ? ` ${PRO_LIFTS_IT}` : ""}</Text>
      )}
      <Label>Email addresses (comma or new line separated)</Label>
      <TextInput style={[field, { minHeight: 90, textAlignVertical: "top" }]} multiline autoCapitalize="none" keyboardType="email-address" placeholder="ana@acme.com, li@acme.com" value={emails} onChangeText={(v) => (setError(""), setEmails(v))} />
      <Choice
        value={role}
        options={[...(isAdmin(me) && plan?.roles ? [{ value: "admin" as Role, label: "Admin" }] : []), { value: "member" as Role, label: "Member" }, ...(plan?.guests ? [{ value: "guest" as Role, label: "Guest" }] : [])]}
        onChange={setRole}
      />
      <Button title={busy ? "Sending…" : "Send invites"} disabled={busy} onPress={send} />
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
      {already.length > 0 && <Text style={{ color: C.muted }}>Already in the company, so not invited: {already.join(", ")}</Text>}
      {links.length > 0 && (
        <View style={{ backgroundColor: C.surface, borderRadius: 10, padding: 12, gap: 8 }}>
          <Text style={{ color: C.muted }}>Join links (valid 30 days, single use). Share the link with anyone not marked as emailed:</Text>
          {links.map((l) => (
            <View key={l.token} style={{ flexDirection: "row" }}>
              <Text style={{ flex: 1 }} numberOfLines={1}>
                {l.email}
              </Text>
              <Text style={{ color: emailed.has(l.email) ? C.greenText : C.muted, fontSize: 12, marginRight: 12 }}>{emailed.has(l.email) ? "Emailed" : "Not emailed"}</Text>
              <Text style={{ color: C.blue, fontWeight: "600" }} onPress={() => Share.share({ message: `Join us on Workchime: ${inviteUrl(l.token)}` })}>
                Share link
              </Text>
            </View>
          ))}
        </View>
      )}
    </ScrollView>
  );
}
