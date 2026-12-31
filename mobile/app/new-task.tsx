import { useEffect, useState } from "react";
import { ScrollView, Switch, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { router, useLocalSearchParams } from "expo-router";
import { supabase, type Message, type TaskPriority, type TaskStatus, type TaskType } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { PRIORITIES, TYPES, taskFromMessage, writableProjects, type TaskDates } from "@/lib/tasks";
import Choice from "@/components/Choice";
import { AssigneePicker, DatesFields } from "@/components/TaskDetails";
import { Button, Label, useColors, useField } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { taskError } from "@/lib/format";

// Port of CreateTask; ?p= project, ?s= status column, ?m= the chat message it is made from
export default function NewTask() {
  const C = useColors();
  const field = useField();
  const params = useLocalSearchParams<{ p?: string; s?: TaskStatus; m?: string }>();
  const { me, profiles, projects } = useChat();
  const writable = writableProjects(me, projects);
  const [pid, setPid] = useState(params.p ?? writable[0]?.id ?? "");
  const project = projects.find((p) => p.id === pid);
  const [title, setTitle] = useState("");
  const [type, setType] = useState<TaskType>("task");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [assignees, setAssignees] = useState<string[]>([]);
  const [dates, setDates] = useState<TaskDates>({ start_date: null, due_date: null, due_at: null, remind_minutes: null });
  const [description, setDescription] = useState("");
  const [another, setAnother] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The message's text fills in the title and description, unless something was typed before it loaded
  useEffect(() => {
    if (!params.m) return;
    supabase
      .from("messages")
      .select("*")
      .eq("id", params.m)
      .maybeSingle()
      .then(({ data }) => {
        if (!data) return setError("This message was deleted, or can't be opened.");
        const draft = taskFromMessage(data as Message, profiles);
        setTitle((v) => v || draft.title);
        setDescription((v) => v || draft.description);
      });
    // Only once: names loading later must not bring back text the person has cleared
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.m]);
  const inProject = (id: string) => !!project?.project_members.some((m) => m.user_id === id);

  async function submit() {
    if (!project) return setError("Pick a project");
    setBusy(true);
    setError("");
    const { data, error } = await supabase
      .from("tasks")
      .insert({
        project_id: project.id,
        title: title.trim(),
        type,
        priority,
        status: params.s ?? "todo",
        assignee_ids: assignees.filter(inProject),
        ...dates,
        description: description.trim(),
        ...(params.m ? { source_message_id: params.m } : {}),
      })
      .select()
      .single();
    setBusy(false);
    if (error) return setError(taskError(error.message));
    if (another) {
      setTitle("");
      setDescription("");
    } else router.replace(`/task/${data.id}`);
  }

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
      <View>
        <Label>Project</Label>
        <Choice value={pid} options={writable.map((p) => ({ value: p.id, label: `${p.name} (${p.key})` }))} onChange={setPid} placeholder="Pick a project" />
      </View>
      <TextInput style={field} autoFocus maxLength={300} placeholder="Summary" value={title} onChangeText={setTitle} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Label>Type</Label>
          <Choice value={type} options={TYPES.map((t) => ({ value: t.id, label: t.label, icon: <Icon name={t.icon} size={16} color={C[t.color] as string} /> }))} onChange={setType} />
        </View>
        <View style={{ flex: 1 }}>
          <Label>Priority</Label>
          <Choice value={priority} options={PRIORITIES.map((p) => ({ value: p.id, label: p.label, icon: <Icon name={p.icon} size={16} color={C[p.color] as string} /> }))} onChange={setPriority} />
        </View>
      </View>
      <AssigneePicker project={project} value={assignees.filter(inProject)} onChange={setAssignees} />
      <DatesFields value={dates} onSave={(patch) => setDates((d) => ({ ...d, ...patch }))} />
      <TextInput style={[field, { minHeight: 90, textAlignVertical: "top" }]} multiline placeholder="Description (optional). Markdown works here." value={description} onChangeText={setDescription} />
      {params.m ? (
        <Text style={{ color: C.muted, fontSize: 12 }}>Everyone in the project can read this text. The task links back to the message.</Text>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text>Create another</Text>
          <Switch value={another} onValueChange={setAnother} />
        </View>
      )}
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
      <Button title={busy ? "Creating…" : "Create task"} disabled={busy || !title.trim() || !project} onPress={submit} />
    </ScrollView>
  );
}
