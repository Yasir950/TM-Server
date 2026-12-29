import { useEffect, useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, View } from "react-native";
import { Text } from "@/components/Text";
import { useChat } from "@/lib/store";
import { supabase } from "@/lib/supabase";
import { signOut } from "@/lib/push";
import { Badge, Button, GhostButton, useColors } from "./ui";
import { WorkspaceForm } from "./WorkspaceForm";
import { Icon } from "./Icon";

// After signing in with several workspaces, one is launched before the app opens (as in Slack), so calls, presence and
// notifications only ever run in that one. app/_layout.tsx shows this while the store's needsPick is set. Port of
// WorkspacePicker in src/components/chat/Company.tsx.
export function WorkspacePicker() {
  const C = useColors();
  const { companies, companyUnread, openCompany } = useChat();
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
      ids.split(",").filter(Boolean).map(async (id) => {
        const { count } = await supabase.from("company_members").select("user_id", { count: "exact", head: true }).eq("company_id", id).eq("status", "active");
        return [id, count ?? 0] as const;
      }),
    ).then((rows) => live && setCounts(Object.fromEntries(rows)));
    return () => {
      live = false;
    };
  }, [ids]);

  const open = async (id: string) => {
    if (opening) return;
    setOpening(id);
    if (!(await openCompany(id))) setOpening(null);
  };

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 20, paddingTop: 64, gap: 16 }} keyboardShouldPersistTaps="handled">
      <Text style={{ fontSize: 30, fontWeight: "800", color: C.navy, textAlign: "center" }}>Workchime</Text>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 26, fontWeight: "800", textAlign: "center" }}>Welcome back!</Text>
        <Text style={{ color: C.muted, textAlign: "center", fontSize: 15 }}>Choose a workspace to get started.</Text>
      </View>
      <View style={{ borderWidth: 1, borderColor: C.line, borderRadius: 14, overflow: "hidden", backgroundColor: C.bg }}>
        {/* The app's navy chrome heads the list, as on the web */}
        <View style={{ paddingHorizontal: 16, paddingVertical: 10, backgroundColor: C.rail }}>
          <Text style={{ color: "rgba(255,255,255,0.7)", fontSize: 13 }}>
            Workspaces for <Text style={{ fontWeight: "700", color: "#fff", fontSize: 13 }}>{email}</Text>
          </Text>
        </View>
        {companies.map((c, i) => {
          const badge = companyUnread[c.id];
          return (
            <View key={c.id} style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderTopWidth: i ? 1 : 0, borderColor: C.line }}>
              {c.logo_url && c.plan !== "free" ? (
                <Image source={{ uri: c.logo_url }} style={{ width: 44, height: 44, borderRadius: 10 }} />
              ) : (
                <View style={{ width: 44, height: 44, borderRadius: 10, backgroundColor: C.blue, alignItems: "center", justifyContent: "center" }}>
                  <Text style={{ color: "#fff", fontWeight: "700", fontSize: 18 }}>{c.name.charAt(0).toUpperCase()}</Text>
                </View>
              )}
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 16, fontWeight: "700" }} numberOfLines={1}>
                  {c.name}
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  {c.id in counts && <Text style={{ color: C.muted, fontSize: 13 }}>{`${counts[c.id]} ${counts[c.id] === 1 ? "member" : "members"}`}</Text>}
                  {badge?.mentions ? <Badge n={badge.mentions} /> : badge?.unread ? <Text style={{ fontSize: 13, fontWeight: "600", color: C.blue }}>New activity</Text> : null}
                </View>
              </View>
              <Pressable
                onPress={() => open(c.id)}
                disabled={!!opening}
                accessibilityRole="button"
                accessibilityLabel={`Open ${c.name}`}
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: C.blue, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 9, opacity: pressed || (opening && opening !== c.id) ? 0.6 : 1 })}
              >
                {opening === c.id ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <>
                    <Text style={{ color: "#fff", fontWeight: "700" }}>Open</Text>
                    <Icon name="arrow-right" size={16} color="#fff" />
                  </>
                )}
              </Pressable>
            </View>
          );
        })}
      </View>
      {adding ? (
        <View style={{ gap: 12 }}>
          <WorkspaceForm />
          <GhostButton title="Cancel" onPress={() => setAdding(false)} />
        </View>
      ) : (
        <Button title="Create or join a company" onPress={() => setAdding(true)} />
      )}
      <Pressable onPress={signOut} accessibilityRole="button">
        <Text style={{ color: C.muted, textAlign: "center" }}>
          Not seeing your workspace? <Text style={{ color: C.blue, fontWeight: "600" }}>Try a different email</Text>
        </Text>
      </Pressable>
    </ScrollView>
  );
}
