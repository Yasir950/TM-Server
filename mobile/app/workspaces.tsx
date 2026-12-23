import { Image, Pressable, ScrollView, View } from "react-native";
import { router } from "expo-router";
import { Text } from "@/components/Text";
import { useChat } from "@/lib/store";
import { Badge, useColors } from "@/components/ui";
import { Icon } from "@/components/Icon";
import type { Company } from "@/lib/supabase";

// Every workspace this account belongs to, with what's new in each (like Slack's workspace switcher). Opened from the
// Home header and the You tab. Switching changes this device only; other devices stay where they are.
export default function Workspaces() {
  const C = useColors();
  const { company, companies, companyUnread, switchCompany } = useChat();
  const pick = async (c: Company) => {
    if (c.id !== company?.id && !(await switchCompany(c.id))) return;
    router.dismissTo("/");
  };
  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ paddingVertical: 8 }}>
      {companies.map((c) => {
        const current = c.id === company?.id;
        const badge = current ? undefined : companyUnread[c.id];
        return (
          <Pressable
            key={c.id}
            onPress={() => pick(c)}
            accessibilityRole="button"
            accessibilityState={{ selected: current }}
            accessibilityLabel={`${c.name}${badge?.mentions ? `, ${badge.mentions} mentions` : badge?.unread ? ", unread messages" : ""}`}
            style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingVertical: 12 }, pressed && { backgroundColor: C.surface }]}
          >
            {c.logo_url ? (
              <Image source={{ uri: c.logo_url }} style={{ width: 36, height: 36, borderRadius: 8 }} />
            ) : (
              <View style={{ width: 36, height: 36, borderRadius: 8, backgroundColor: C.blue, alignItems: "center", justifyContent: "center" }}>
                <Text style={{ color: "#fff", fontWeight: "700", fontSize: 16 }}>{c.name.charAt(0).toUpperCase()}</Text>
              </View>
            )}
            <Text style={{ flex: 1, fontSize: 16, fontWeight: badge?.unread || current ? "700" : "400" }} numberOfLines={1}>
              {c.name}
            </Text>
            {badge?.mentions ? <Badge n={badge.mentions} /> : badge?.unread ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: C.muted }} /> : null}
            {current && <Icon name="check" size={20} color={C.blue} />}
          </Pressable>
        );
      })}
      <Pressable
        onPress={() => router.push("/workspace")}
        accessibilityRole="button"
        style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingVertical: 14, marginTop: 4, borderTopWidth: 1, borderColor: C.line }, pressed && { backgroundColor: C.surface }]}
      >
        <View style={{ width: 36, alignItems: "center" }}>
          <Icon name="plus" size={20} color={C.text} />
        </View>
        <Text style={{ fontSize: 16 }}>Add or join a company</Text>
      </Pressable>
    </ScrollView>
  );
}
