import { useState } from "react";
import { ScrollView, Share, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { supabase, isAdmin, webAppUrl, WEB_URL, type Role } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import Choice from "@/components/Choice";
import { Button, C, Label, field } from "@/components/ui";

const inviteUrl = (token: string) => webAppUrl(`?invite=${encodeURIComponent(token)}`);

// Emails the join links through the web app's /api/invites/email, like the web InviteModal. Before this the phone
// only made links, so invites created here always showed "not emailed" under Members.
async function emailInvites(tokens: string[]): Promise<{ sent: string[]; error?: string }> {
  const { data: s } = await supabase.auth.getSession();
  const res = await fetch(`${WEB_URL}/api/invites/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}` },
    body: JSON.stringify({ tokens }),
  }).catch(() => null);
  const body = (await res?.json().catch(() => null)) as { sent?: string[]; error?: string } | null;
  return { sent: body?.sent ?? [], error: res?.ok ? undefined : (body?.error ?? "Couldn't send the invitation emails") };
}

// Port of InviteModal: one single-use join link per email address, emailed and shareable from the phone
export default function Invite() {
  const { me } = useChat();
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [links, setLinks] = useState<{ email: string; token: string }[]>([]);
  const [emailed, setEmailed] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");

  async function send() {
    const list = [...new Set(emails.match(/[^\s,;<>"]+@[^\s,;<>"]+\.[a-z]{2,}/gi) ?? [])];
    if (!list.length) return setError("Enter at least one email address");
    const { data, error } = await supabase.rpc("invite_members", { p_emails: list, p_role: role });
    setError(error?.message ?? "");
    if (data) {
      const created = data as { email: string; token: string }[];
      setLinks(created);
      setEmails("");
      const r = await emailInvites(created.map((l) => l.token));
      setEmailed(new Set(r.sent));
      if (r.error) setError(`${r.error}. Share the link with anyone not marked as emailed.`);
    }
  }

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
      <Label>Email addresses (comma or new line separated)</Label>
      <TextInput style={[field, { minHeight: 90, textAlignVertical: "top" }]} multiline autoCapitalize="none" keyboardType="email-address" placeholder="ana@acme.com, li@acme.com" value={emails} onChangeText={setEmails} />
      <Choice
        value={role}
        options={[...(isAdmin(me) ? [{ value: "admin" as Role, label: "Admin" }] : []), { value: "member", label: "Member" }, { value: "guest", label: "Guest" }]}
        onChange={setRole}
      />
      <Button title="Send invites" onPress={send} />
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
      {links.length > 0 && (
        <View style={{ backgroundColor: "#f6f6f6", borderRadius: 10, padding: 12, gap: 8 }}>
          <Text style={{ color: C.muted }}>Join links (valid 30 days, single use). Share the link with anyone not marked as emailed:</Text>
          {links.map((l) => (
            <View key={l.token} style={{ flexDirection: "row" }}>
              <Text style={{ flex: 1 }} numberOfLines={1}>
                {l.email}
              </Text>
              <Text style={{ color: emailed.has(l.email) ? C.green : C.muted, fontSize: 12, marginRight: 12 }}>{emailed.has(l.email) ? "Emailed" : "Not emailed"}</Text>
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
