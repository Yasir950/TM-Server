import { useState } from "react";
import { ScrollView, Switch, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { router } from "expo-router";
import { supabase } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { slug } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import { Button, Label, useColors, useField } from "@/components/ui";

export default function NewChannel() {
  const C = useColors();
  const field = useField();
  const { reload } = useChat();
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [priv, setPriv] = useState(false);
  const [error, setError] = useState("");

  // The database's limit too (normalize_channel_name)
  const NAME_MAX = 80;
  const clean = slug(name).slice(0, NAME_MAX);
  // Something typed was left out of the name: say why, instead of characters silently not appearing
  const dropped = !!name.trim() && clean !== name.trim().toLowerCase().replace(/\s+/g, "-");
  const [busy, setBusy] = useState(false);

  async function create() {
    if (busy) return;
    if (!clean) return setError("Give the channel a name.");
    setError("");
    setBusy(true);
    const { data, error } = await supabase.rpc("create_channel", { p_name: clean, p_kind: priv ? "private" : "public", p_topic: topic });
    setBusy(false);
    if (error) {
      const m = error.message;
      return setError(
        m.includes("channels_name_key")
          ? "That name is already taken."
          : m.includes("channels_name_not_blank") || m.includes("channel name is required")
            ? "Give the channel a name."
            : m.includes("channel name is too long")
              ? `Channel names can be at most ${NAME_MAX} characters.`
              : friendlyError(error),
      );
    }
    await reload();
    router.replace(`/c/${data}`);
  }

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, gap: 16 }} keyboardShouldPersistTaps="handled">
      <View>
        <Label>Name</Label>
        <TextInput style={field} placeholder="e.g. plan-budget" autoCapitalize="none" value={name} onChangeText={(t) => { setName(t); setError(""); }} />
        {!!name && <Text style={{ color: C.muted, marginTop: 4 }}>#{clean}</Text>}
        {dropped && <Text style={{ color: C.muted, fontSize: 12, marginTop: 2 }}>Channel names use lowercase letters, numbers, hyphens and underscores, up to {NAME_MAX} characters.</Text>}
      </View>
      <View>
        <Label>Topic (optional)</Label>
        <TextInput style={field} placeholder="What's it about?" value={topic} onChangeText={(t) => { setTopic(t); setError(""); }} />
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontWeight: "700", fontSize: 16 }}>Make private</Text>
          <Text style={{ color: C.muted }}>Only invited people can find and join it</Text>
        </View>
        <Switch value={priv} onValueChange={(v) => { setPriv(v); setError(""); }} />
      </View>
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
      <Button title={busy ? "Creating…" : "Create channel"} disabled={!clean || busy} onPress={create} />
    </ScrollView>
  );
}
