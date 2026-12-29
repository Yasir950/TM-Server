import { useState } from "react";
import { Alert, Linking, ScrollView, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { supabase, activeStatus, displayName, inDnd, isAdmin, can, type Role } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { formatPhone } from "@/lib/phone";
import { friendlyError } from "@/lib/errors";
import Choice from "@/components/Choice";
import { Avatar, Button, GhostButton, Label, useExpiry, useColors, useField } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { isExpoGo } from "@/lib/runtime";
import { confirmBlock } from "@/lib/safety";

// Admin section of a member's profile (port of MemberCard's admin box in src/components/chat/Company.tsx)
function AdminTools({ userId }: { userId: string }) {
  const C = useColors();
  const field = useField();
  const { me, company, profiles, members, reload, plan } = useChat();
  const m = members[userId];
  const name = displayName(profiles[userId]);
  const [designation, setDesignation] = useState(m.designation);
  const [department, setDepartment] = useState(m.department);
  const [error, setError] = useState("");
  const rpc = async (fn: string, args: object) => {
    const { error } = await supabase.rpc(fn, args);
    setError(friendlyError(error));
    if (!error) await reload();
    return !error;
  };
  // Someone whose seat is paid for keeps access until that period ends, unless it is ended now (as on the web)
  const until = m.leaves_at || m.status !== "active" ? null : (plan?.paid_until ?? null);
  const end = (how: "removed" | "deactivated") => {
    const verb = how === "removed" ? "Remove" : "Deactivate";
    const go = async (now: boolean) => {
      const { data, error } =
        how === "removed"
          ? await supabase.rpc("remove_member", { p_user: userId, p_now: now })
          : await supabase.rpc("set_member_status", { p_user: userId, p_active: false, p_now: now });
      setError(friendlyError(error));
      if (error) return;
      await reload();
      if (how === "removed" && !data) router.back();
    };
    const date = until && new Date(until).toLocaleDateString();
    Alert.alert(
      `${verb} ${name}?`,
      (how === "removed" ? "They lose access to its channels and projects. Their messages stay." : "They lose access until an admin reactivates them. Their messages stay.") +
        (date ? ` Their access can also stay on until ${date}.` : ""),
      [
        { text: "Cancel", style: "cancel" },
        ...(date ? [{ text: `${verb} on ${date}`, onPress: () => go(false) }] : []),
        { text: `${verb} now`, style: "destructive" as const, onPress: () => go(true) },
      ],
    );
  };
  const confirm = (title: string, msg: string, go: () => void) =>
    Alert.alert(title, msg, [
      { text: "Cancel", style: "cancel" },
      { text: "Confirm", style: "destructive", onPress: go },
    ]);
  return (
    <View style={{ borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 12, gap: 10 }}>
      <Label>Admin</Label>
      <TextInput style={field} placeholder="Designation" value={designation} onChangeText={setDesignation} />
      <TextInput style={field} placeholder="Department" value={department} onChangeText={setDepartment} />
      <GhostButton
        title="Save details"
        onPress={async () => {
          const { error } = await supabase.from("company_members").update({ designation, department }).eq("company_id", me.current_company_id).eq("user_id", userId);
          setError(friendlyError(error));
          if (!error) reload();
        }}
      />
      <Choice
        value={m.role}
        options={(["admin", "member", "guest"] as Role[]).filter((r) => r === m.role || r === "member" || (r === "admin" ? plan?.roles : plan?.guests)).map((r) => ({ value: r, label: `Role: ${r[0].toUpperCase()}${r.slice(1)}` }))}
        onChange={(r) => rpc("set_member_role", { p_user: userId, p_role: r })}
      />
      {m.status === "active" && !m.leaves_at ? (
        plan?.provisioning && can(me, company, "remove_members") && <GhostButton title="Deactivate" onPress={() => end("deactivated")} />
      ) : can(me, company, "remove_members") && (
        <GhostButton title={m.leaves_at ? "Keep in the company" : "Reactivate"} onPress={() => rpc("set_member_status", { p_user: userId, p_active: true })} />
      )}
      {me.role === "owner" && m.status === "active" && (
        <GhostButton title="Transfer ownership" onPress={() => confirm(`Make ${name} the owner?`, "You will become an admin.", () => rpc("transfer_ownership", { p_user: userId }))} />
      )}
      {can(me, company, "remove_members") && <GhostButton title="Remove from company" danger onPress={() => end("removed")} />}
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
    </View>
  );
}

// A person's profile: status, title, contact details the viewer may see, and a Message button
export default function MemberScreen() {
  const C = useColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { uid, me, profiles, members, online, away, reload, blocked, setBlocked } = useChat();
  const p = profiles[id];
  const m = members[id];
  useExpiry(p);
  if (!p) return null;
  const status = activeStatus(p);

  async function message() {
    const { data, error } = await supabase.rpc("get_or_create_dm", { p_user_ids: [id] });
    if (error) return alert(friendlyError(error));
    await reload();
    router.replace(`/c/${data}`);
  }

  async function startCall(video = false) {
    const { data, error } = await supabase.rpc("get_or_create_dm", { p_user_ids: [id] });
    if (error) return alert(friendlyError(error));
    await reload();
    router.replace(`/call/${data}${video ? "?video=1" : ""}`);
  }

  const row = (label: string, value?: string | null, onPress?: () => void) =>
    value ? (
      <View style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: C.line }}>
        <Text style={{ color: C.muted, fontSize: 12 }}>{label}</Text>
        <Text style={{ fontSize: 16, color: onPress ? C.blue : C.text }} onPress={onPress}>
          {value}
        </Text>
      </View>
    ) : null;

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 20, gap: 14 }}>
      <Stack.Screen options={{ title: displayName(p) }} />
      <View style={{ alignItems: "center", gap: 8 }}>
        <Avatar p={p} size={96} />
        <Text style={{ fontSize: 22, fontWeight: "800" }}>{displayName(p)}</Text>
        {!!m?.designation && <Text style={{ color: C.muted }}>{m.designation}</Text>}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: online.has(id) ? (away.has(id) ? C.amber : C.green) : C.faint }} />
          <Text style={{ color: C.muted }}>{online.has(id) ? (away.has(id) ? "Away" : "Active") : "Offline"}</Text>
          {inDnd(p) && (
            <>
              <Icon name="moon" size={13} />
              <Text style={{ color: C.muted }}>Notifications paused</Text>
            </>
          )}
        </View>
        {status && <Text>{`${status.emoji} ${status.text}`.trim()}</Text>}
      </View>
      <Button title={id === uid ? "Message yourself" : "Message"} onPress={message} />
      {id === uid && <GhostButton title="Edit profile" onPress={() => router.push("/profile")} />}
      {id !== uid && !isExpoGo && (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <GhostButton icon="phone" title="Voice call" onPress={() => startCall()} />
          </View>
          <View style={{ flex: 1 }}>
            <GhostButton icon="video" title="Video call" onPress={() => startCall(true)} />
          </View>
        </View>
      )}
      <View>
        {row("Username", `@${p.username}`)}
        {row("Role", m?.role && m.role[0].toUpperCase() + m.role.slice(1))}
        {row("Access until", m?.leaves_at && new Date(m.leaves_at).toLocaleDateString())}
        {row("Department", m?.department)}
        {row("Email", m?.email, m?.email ? () => Linking.openURL(`mailto:${m.email}`) : undefined)}
        {row("Phone", m?.phone && formatPhone(m.phone), m?.phone ? () => Linking.openURL(`tel:${m.phone}`) : undefined)}
        {row("Joined", m?.joined_at && new Date(m.joined_at).toLocaleDateString())}
        {row("Last signed in", m?.last_sign_in_at && new Date(m.last_sign_in_at).toLocaleString())}
      </View>
      {id !== uid && (
        <>
          {blocked.has(id) ? <GhostButton title="Unblock" onPress={() => setBlocked(id, false)} /> : <GhostButton title="Block" danger onPress={() => confirmBlock(p, () => setBlocked(id, true))} />}
          <GhostButton title="Report" danger onPress={() => router.push(`/report?u=${id}`)} />
        </>
      )}
      {isAdmin(me) && id !== uid && m && m.role !== "owner" && <AdminTools userId={id} />}
    </ScrollView>
  );
}
