import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { router } from "expo-router";
import { supabase } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { suggestKey } from "@/lib/tasks";
import PeoplePicker from "@/components/PeoplePicker";
import { Button, Label, useColors, useField } from "@/components/ui";

const KEY_RULE = /^[A-Z][A-Z0-9]{1,9}$/;
// A key held by a project the person can't see is only "not available": naming it as taken would reveal that project
const projectError = (msg: string, key: string, known: boolean) => {
  if (/already exists/i.test(msg)) return known ? `${key} is already used by another project. Pick a different key.` : `${key} isn't available. Pick a different key.`;
  if (/key must be/i.test(msg)) return "The key must be 2-10 letters or digits and start with a letter.";
  if (/guests cannot/i.test(msg)) return "Guests can't create projects. Ask a member of your workspace to create it.";
  if (/name/i.test(msg) && /check/i.test(msg)) return "Give the project a name (up to 80 characters).";
  return `Couldn't create the project. ${msg.charAt(0).toUpperCase()}${msg.slice(1)}${/[.!?]$/.test(msg) ? "" : "."}`;
};

export default function NewProject() {
  const C = useColors();
  const field = useField();
  const { uid, reloadProjects } = useChat();
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [keyEdited, setKeyEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [people, setPeople] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shownKey = keyEdited ? key : suggestKey(name);
  const keyValid = KEY_RULE.test(shownKey);
  // Whether the shown key is already used by a project this person can see, checked as it's typed
  // (project_key_taken answers yes/no for that exact key and nothing about the project)
  const [taken, setTaken] = useState<{ key: string; taken: boolean } | null>(null);
  const keyTaken = taken?.key === shownKey && taken.taken;
  useEffect(() => {
    if (!keyValid) return;
    let alive = true;
    const t = setTimeout(
      () =>
        supabase.rpc("project_key_taken", { p_key: shownKey }).then(({ data, error }) => {
          if (alive && !error) setTaken({ key: shownKey, taken: !!data });
        }),
      300,
    );
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [shownKey, keyValid]);
  const keyProblem = !shownKey ? "" : !keyValid ? (shownKey.length < 2 ? "The key needs at least 2 characters." : "The key must start with a letter.") : keyTaken ? `${shownKey} is already used by another project. Pick a different key.` : "";

  async function submit() {
    setBusy(true);
    setError("");
    const { data, error } = await supabase.rpc("create_project", { p_name: name.trim(), p_key: shownKey, p_description: description.trim(), p_members: people });
    if (error) {
      setError(projectError(error.message, shownKey, keyTaken));
      return setBusy(false);
    }
    await reloadProjects();
    router.replace(`/project/${data}`);
  }

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Label>Name</Label>
          <TextInput style={field} maxLength={80} placeholder="e.g. Website relaunch" value={name}
            onChangeText={(v) => {
              setName(v);
              setError("");
            }} />
        </View>
        <View style={{ width: 100 }}>
          <Label>Key</Label>
          <TextInput
            style={field}
            maxLength={10}
            autoCapitalize="characters"
            value={shownKey}
            onChangeText={(v) => {
              setKeyEdited(true);
              setError("");
              setKey(v.toUpperCase().replace(/[^A-Z0-9]/g, ""));
            }}
          />
        </View>
      </View>
      <Text style={{ color: keyProblem ? C.red : C.muted, fontSize: 12 }}>{keyProblem || `Tasks get keys like ${shownKey || "KEY"}-1.`}</Text>
      <TextInput style={[field, { minHeight: 70, textAlignVertical: "top" }]} multiline maxLength={2000} placeholder="Description (optional)" value={description} onChangeText={setDescription} />
      <Label>People</Label>
      <View style={{ height: 280 }}>
        <PeoplePicker exclude={[uid]} picked={people} setPicked={setPeople} />
      </View>
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
      <Button title={busy ? "Creating…" : "Create project"} disabled={busy || !name.trim() || !keyValid || keyTaken} onPress={submit} />
    </ScrollView>
  );
}
