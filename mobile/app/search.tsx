import { useEffect, useState } from "react";
import { FlatList, Pressable, ScrollView, View } from "react-native";
import { Text, TextInput, MONO } from "@/components/Text";
import { router } from "expo-router";
import { supabase, displayName, type Message } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { showsPlans } from "@/lib/runtime";
import ResultCard from "@/components/ResultCard";
import { Icon, channelIcon } from "@/components/Icon";
import { Avatar, Empty, useColors, useField } from "@/components/ui";

// Prefix match on every word ("check" finds "checklist"), all words required, as on the web. "quoted words" must appear
// together in that order and -word leaves out messages containing that word. Text splits on anything but letters and
// digits, as Postgres' parser does, so nothing typed can break the tsquery syntax.
const words = (s: string) => s.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
const searchQuery = (text: string) => {
  const parts: string[] = [];
  for (const [, phrase, token] of text.matchAll(/"([^"]*)"?|(\S+)/g)) {
    if (phrase !== undefined) {
      const w = words(phrase);
      if (w.length) parts.push(w.length === 1 ? `${w[0]}:*` : `(${w.join(" <-> ")})`);
    } else if (token.length > 1 && token.startsWith("-")) parts.push(...words(token).map((w) => `!${w}`));
    else parts.push(...words(token).map((w) => `${w}:*`));
  }
  return parts.join(" & ");
};
// Midnight starting a YYYY-MM-DD day (plus `add` days) in the user's own time zone, as an instant. A bare date meant
// midnight UTC, so on:/before:/after: were off by the user's UTC offset.
const dayStart = (d: string, add = 0) => {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day + add).toISOString();
};

const FILTERS = ["has:link", "has:file", "type:image", "type:video", "type:pdf", "has:pin", "is:thread"];

// Jump to a conversation or person, and full-text message search with the web app's modifiers:
// from:@name in:#channel before:/after:/on:YYYY-MM-DD "exact phrase" -exclude has:link has:file has:pin is:thread
export default function Search() {
  const C = useColors();
  const field = useField();
  const { me, profiles, channels, memberships, superAdmin, channelTitle, plan } = useChat();
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  // What the messages below were searched for: follows the typing after a short pause, so results preview live
  const [searched, setSearched] = useState("");
  const [results, setResults] = useState<Message[] | null>(null);

  useEffect(() => {
    const t = setTimeout(() => query.trim().length !== 1 && setSearched(query), 300);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (!searched.trim()) return setResults(null);
    let live = true;
    (async () => {
      const none = "00000000-0000-0000-0000-000000000000";
      let text = searched;
      // Only the current workspace: RLS also lets through public channels of the person's other companies.
      // Only conversations they are in, unless in:#channel names another public channel. Super admins search everything
      // in the company they opened, as their lists show it.
      const mine = !superAdmin && !/\bin:#?[\w-]+/i.test(text);
      let q = supabase
        .from("messages")
        .select(mine ? "*, channels!inner(company_id, name, channel_members!inner(user_id))" : "*, channels!inner(company_id, name)")
        .eq("channels.company_id", me.current_company_id ?? none)
        .is("deleted_at", null);
      if (mine) q = q.eq("channels.channel_members.user_id", me.id);
      const take = (re: RegExp) => {
        const m = text.match(re);
        if (m) text = text.replace(m[0], " ");
        return m?.[1];
      };
      const from = take(/\bfrom:@?([\w.-]+)/i);
      if (from) q = q.eq("user_id", Object.values(profiles).find((x) => x.username.toLowerCase() === from.toLowerCase())?.id ?? none);
      const inCh = take(/\bin:#?([\w-]+)/i);
      // Names are stored lowercase
      if (inCh) q = q.eq("channels.name", inCh.toLowerCase());
      const before = take(/\bbefore:(\d{4}-\d{2}-\d{2})\b/i);
      if (before) q = q.lt("created_at", dayStart(before));
      const after = take(/\bafter:(\d{4}-\d{2}-\d{2})\b/i);
      if (after) q = q.gte("created_at", dayStart(after, 1));
      const on = take(/\bon:(\d{4}-\d{2}-\d{2})\b/i);
      if (on) q = q.gte("created_at", dayStart(on)).lt("created_at", dayStart(on, 1));
      if (take(/\bhas:file\b()/i) !== undefined) q = q.neq("attachments", "[]");
      const type = take(/\btype:([\w.+-]+)/i)?.toLowerCase();
      if (type) q = q.ilike("file_names", ["image", "video", "audio"].includes(type) ? `%|${type}/%` : `%.${type}|%`);
      if (take(/\bhas:link\b()/i) !== undefined) q = q.ilike("body", "%http%");
      if (take(/\bhas:pin\b()/i) !== undefined) q = q.not("pinned_at", "is", null);
      if (take(/\bis:thread\b()/i) !== undefined) q = q.not("parent_id", "is", null);
      const tsquery = searchQuery(text);
      if (tsquery) q = q.textSearch("fts", tsquery, { config: "simple" });
      const { data } = await q.order("created_at", { ascending: false }).limit(50);
      if (live) setResults((data as unknown as Message[]) ?? []);
    })();
    return () => {
      live = false;
    };
  }, [searched, profiles, me.id, me.current_company_id, superAdmin]);

  // Searches right away, without the pause, and hides the jump rows
  const submit = (q: string) => {
    setSubmitted(q);
    setSearched(q);
  };
  const toggle = (f: string) => {
    const words = query.split(/\s+/).filter(Boolean);
    const next = words.includes(f) ? words.filter((w) => w !== f).join(" ") : [...words, f].join(" ");
    setQuery(next);
    submit(next);
  };

  // Quick jump while typing, above the message previews
  const ql = query.toLowerCase().trim().replace(/^[@#]/, "");
  const jump =
    ql && !/:/.test(ql) && query !== submitted
      ? [
          ...Object.values(channels)
            .filter((c) => (memberships[c.id] || superAdmin) && channelTitle(c).toLowerCase().includes(ql))
            .slice(0, 5)
            .map((c) => ({ key: c.id, label: c.kind === "dm" ? channelTitle(c) : c.name, kind: c.kind, go: () => router.replace(`/c/${c.id}`), p: undefined })),
          ...Object.values(profiles)
            .filter((p) => `${p.full_name} ${p.username}`.toLowerCase().includes(ql))
            .slice(0, 5)
            .map((p) => ({ key: p.id, label: displayName(p), kind: "", go: () => router.replace(`/member/${p.id}`), p })),
        ]
      : [];

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <View style={{ padding: 12, gap: 8 }}>
        <TextInput style={field} autoFocus placeholder="Search messages, channels and people" value={query} onChangeText={setQuery} onSubmitEditing={() => submit(query)} returnKeyType="search" autoCapitalize="none" />
        <ScrollView horizontal contentContainerStyle={{ gap: 6 }} showsHorizontalScrollIndicator={false}>
          {FILTERS.map((f) => {
            const on = query.split(/\s+/).includes(f);
            return (
              <Pressable key={f} onPress={() => toggle(f)} style={{ borderWidth: 1, borderColor: on ? C.blue : C.line, backgroundColor: on ? C.blueLight : C.bg, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4 }}>
                <Text style={{ fontFamily: MONO, fontSize: 12, color: on ? C.blue : C.muted }}>{f}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <Text style={{ color: C.muted, fontSize: 11 }}>Also: from:@name in:#channel before:/after:/on:YYYY-MM-DD "exact phrase" -exclude</Text>
      </View>
      <FlatList
        data={results ?? []}
        keyExtractor={(m) => m.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <>
            {jump.map((j) => (
              <Pressable key={j.key} onPress={j.go} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 10 }}>
                {/* The icon was a literal "#" for every conversation: DMs and private channels too, and doubled with "#name" */}
                {j.p ? <Avatar p={j.p} size={28} /> : <View style={{ width: 28, alignItems: "center" }}><Icon name={channelIcon(j.kind)} size={18} /></View>}
                <Text style={{ fontSize: 16 }}>{j.label}</Text>
              </Pressable>
            ))}
            {results && <Text style={{ color: C.muted, paddingHorizontal: 16, paddingTop: jump.length ? 12 : 0 }}>{`${results.length}${results.length === 50 ? "+" : ""} messages`}</Text>}
          </>
        }
        ListEmptyComponent={results ? <Empty icon="search" text="No messages matched in your channels and DMs. Try fewer words, or in:#channel to search a public channel you haven't joined." /> : undefined}
        ListFooterComponent={results && plan?.history_days ? <Text style={{ color: C.muted, fontSize: 12, textAlign: "center", padding: 16 }}>Search covers the last {plan.history_days} days. Older messages are kept{showsPlans ? " and come back on Pro ($5 per user a month)" : ""}.</Text> : undefined}
        renderItem={({ item }) => <ResultCard m={item} />}
      />
    </View>
  );
}
