import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text } from "@/components/Text";
import { Stack, router } from "expo-router";
import { supabase, displayName, type Project } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { randomUUID } from "expo-crypto";
import { onResync } from "@/lib/resync";
import { Empty, Label, useColors } from "@/components/ui";

// Port of ProjectList (src/components/chat/Projects.tsx)
export default function Projects() {
  const C = useColors();
  const { uid, me, profiles, projects } = useChat();
  // null until the first load, so the cards don't claim "0 open · 0 done" meanwhile
  const [counts, setCounts] = useState<Record<string, { open: number; done: number; mine: number }> | null>(null);
  const ids = projects.map((p) => p.id).join(",");

  // Counts follow task changes live (RLS limits the events to tasks this person can see); bursts reload once
  useEffect(() => {
    if (!ids) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      supabase
        .from("tasks")
        .select("project_id,status,assignee_ids")
        .in("project_id", ids.split(","))
        .then(({ data, error }) => {
          if (!alive || error) return;
          const next: Record<string, { open: number; done: number; mine: number }> = {};
          for (const t of data ?? []) {
            const c = (next[t.project_id] ??= { open: 0, done: 0, mine: 0 });
            if (t.status === "done") c.done++;
            else {
              c.open++;
              if (t.assignee_ids.includes(uid)) c.mine++;
            }
          }
          setCounts(next);
        });
    load();
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(load, 400);
    };
    const off = onResync(load);
    const ch = supabase
      .channel(`project-counts:${randomUUID()}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, later)
      .subscribe();
    return () => {
      alive = false;
      clearTimeout(timer);
      off();
      supabase.removeChannel(ch);
    };
  }, [ids, uid]);

  const card = (p: Project) => {
    const c = counts?.[p.id] ?? { open: 0, done: 0, mine: 0 };
    const total = c.open + c.done;
    return (
      <Pressable key={p.id} onPress={() => router.push(`/project/${p.id}`)} style={{ borderWidth: 1, borderColor: C.line, borderRadius: 14, padding: 14, gap: 6, opacity: p.archived ? 0.6 : 1 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={{ width: 36, height: 36, borderRadius: 8, backgroundColor: C.rail, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: "#fff", fontWeight: "800", fontSize: 11 }}>{p.key.slice(0, 4)}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontWeight: "800", fontSize: 16 }}>{p.name}</Text>
            <Text style={{ color: C.muted, fontSize: 12 }}>
              {p.key} · {p.project_members.length} {p.project_members.length === 1 ? "person" : "people"}{p.lead_id ? ` · Lead ${displayName(profiles[p.lead_id])}` : ""}
            </Text>
          </View>
        </View>
        {!!p.description && (
          <Text numberOfLines={2} style={{ color: C.muted }}>
            {p.description}
          </Text>
        )}
        <View style={{ height: 6, backgroundColor: C.surface, borderRadius: 3, overflow: "hidden" }}>
          <View style={{ height: 6, width: `${total ? (c.done / total) * 100 : 0}%`, backgroundColor: C.green }} />
        </View>
        <Text style={{ color: C.muted, fontSize: 12 }}>
          {counts ? `${c.open} open · ${c.done} done${c.mine ? ` · ${c.mine} assigned to you` : ""}` : "Loading tasks…"}
        </Text>
      </Pressable>
    );
  };

  const active = projects.filter((p) => !p.archived);
  const archived = projects.filter((p) => p.archived);
  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, gap: 10 }}>
      {me.role !== "guest" && (
        <Stack.Screen
          options={{
            headerRight: () => (
              <Pressable onPress={() => router.push("/new-project")} hitSlop={10}>
                <Text style={{ color: "#fff", fontSize: 26 }}>＋</Text>
              </Pressable>
            ),
          }}
        />
      )}
      {!projects.length && <Empty icon="trello" text="No projects yet. Create one to track work on a board." />}
      {active.map(card)}
      {archived.length > 0 && <Label>Archived</Label>}
      {archived.map(card)}
    </ScrollView>
  );
}
