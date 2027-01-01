import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, Switch, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { Stack, router, useLocalSearchParams } from "expo-router";
import * as Clipboard from "expo-clipboard";
import { supabase, displayName, webAppUrl, type FieldValue, type Project, type ProjectField, type Task, type TaskActivity, type TaskAttachment, type TaskComment, type TaskStatus } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { PRIORITIES, STATUSES, TYPES, canColorTasks, canManage, dayText, historyField, priorityOf, statusLabel, typeOf, when } from "@/lib/tasks";
import Choice from "@/components/Choice";
import { AssigneePicker, Checklists, DatesFields, Labels, Markdown, SavingInput, useChecklists } from "@/components/TaskDetails";
import { CommentText, MentionInput, useMentionable } from "@/components/TaskMentions";
import { nameMentions, resolveMentions } from "@/lib/format";
import { TaskFields } from "@/components/TaskFields";
import { Attachments, CardColorPicker, CoverPicker, TaskCover } from "@/components/TaskFiles";
import { Avatar, Empty, GhostButton, Label, Segmented, TapText, useColors, useField } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { taskError } from "@/lib/format";
import { onResync } from "@/lib/resync";

type TaskWithProject = Task & { projects: Project | null };

// Port of TaskDialog (src/components/chat/Projects.tsx)
export default function TaskScreen() {
  const C = useColors();
  const field = useField();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me, profiles, projects, notifications, markNotificationsRead } = useChat();
  const [task, setTask] = useState<TaskWithProject | null | undefined>(undefined);
  const [comments, setComments] = useState<TaskComment[]>([]);
  const [activity, setActivity] = useState<TaskActivity[]>([]);
  const [tab, setTab] = useState<"comments" | "history">("comments");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [writing, setWriting] = useState(false);
  const [files, setFiles] = useState<TaskAttachment[]>([]);
  // Typing and the other person's saves: a title or description someone else saves must not wipe what is being typed.
  // `*Synced` is the last version known from the database; a draft still equal to it is untouched and follows live
  // changes, a draft that differs is left alone. The description's synced value is also what a save is checked against.
  const titleDraft = useRef("");
  const titleSynced = useRef("");
  const descDraft = useRef("");
  const descBase = useRef("");

  // Opening a task reads its notifications, however it was opened
  const unreadHere = notifications.filter((n) => n.task_id === id && !n.read_at).map((n) => n.id).join(",");
  useEffect(() => {
    if (unreadHere) markNotificationsRead(unreadHere.split(","));
  }, [unreadHere, markNotificationsRead]);

  const { lists: checklists, setLists: setChecklists, load: loadChecklists, save: saveChecklist } = useChecklists(id);
  const loadFiles = useCallback(
    () =>
      supabase
        .from("task_attachments")
        .select("*")
        .eq("task_id", id)
        .order("created_at", { ascending: false })
        .then(({ data, error }) => !error && setFiles((data as TaskAttachment[]) ?? [])),
    [id],
  );

  useEffect(() => {
    const loadTask = () =>
      supabase
        .from("tasks")
        .select("*, projects(*, project_members(*), project_labels(*), project_fields(*))")
        .eq("id", id)
        .maybeSingle()
        .then(({ data, error }) => {
          // A failed refetch keeps the task on screen
          if (error) return;
          setTask((data as TaskWithProject) ?? null);
          if (data) {
            if (titleDraft.current === titleSynced.current) {
              titleDraft.current = data.title;
              setTitle(data.title);
            }
            titleSynced.current = data.title;
            if (descDraft.current === descBase.current) {
              descDraft.current = data.description;
              setDescription(data.description);
              descBase.current = data.description;
            }
          }
        });
    const loadComments = () =>
      supabase
        .from("task_comments")
        .select("*")
        .eq("task_id", id)
        .order("created_at")
        .then(({ data, error }) => !error && setComments((data as TaskComment[]) ?? []));
    const loadActivity = () =>
      supabase
        .from("task_activity")
        .select("*")
        .eq("task_id", id)
        .order("created_at", { ascending: false })
        .then(({ data, error }) => !error && setActivity((data as TaskActivity[]) ?? []));
    loadTask();
    loadComments();
    loadActivity();
    loadChecklists();
    loadFiles();
    const off = onResync(() => (loadTask(), loadComments(), loadActivity(), loadChecklists(), loadFiles()));
    const ch = supabase
      .channel(`task:${id}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "tasks", filter: `id=eq.${id}` }, () => (loadTask(), loadChecklists(), loadFiles()))
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "tasks" }, ({ old }) => (old as Task).id === id && setTask(null))
      .on("postgres_changes", { event: "*", schema: "public", table: "task_comments", filter: `task_id=eq.${id}` }, () => loadComments())
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "task_activity", filter: `task_id=eq.${id}` }, () => loadActivity())
      .subscribe();
    return () => {
      off();
      supabase.removeChannel(ch);
    };
  }, [id, loadChecklists, loadFiles]);

  if (task === undefined) return null;
  // The store's copy follows label colors and people live
  const project = projects.find((p) => p.id === task?.project_id) ?? task?.projects;
  if (!task || !project) return <Empty icon="layers" text="This task was deleted, or you're not in its project." />;

  const key = `${project.key}-${task.number}`;
  const manage = canManage(me, project);
  // An archived project's tasks are read-only here as on its board; the database refuses changes as well
  const readOnly = project.archived;
  const canDelete = (manage || task.reporter_id === me.id) && !readOnly;

  const save = async (patch: Partial<Task>) => {
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, task[k as keyof Task]])) as Partial<Task>;
    setTask((t) => (t ? { ...t, ...patch } : t));
    const { error } = await supabase.from("tasks").update(patch).eq("id", task.id);
    if (error) {
      // Put the field back so the task doesn't look saved when it wasn't
      setTask((t) => (t ? { ...t, ...before } : t));
      Alert.alert("Couldn't save", taskError(error.message));
    }
    return !error;
  };
  // One custom field at a time (set_task_field), so people filling in different ones don't undo each other
  const saveField = async (f: ProjectField, value: FieldValue | null) => {
    const put = (v: FieldValue | null | undefined) =>
      setTask((t) => {
        if (!t) return t;
        const fields = { ...t.fields };
        if (v === null || v === undefined) delete fields[f.id];
        else fields[f.id] = v;
        return { ...t, fields };
      });
    const before = task.fields?.[f.id];
    put(value);
    const { error } = await supabase.rpc("set_task_field", { p_task: task.id, p_field: f.id, p_value: value });
    if (!error) return;
    put(before);
    Alert.alert("Couldn't save", taskError(error.message));
  };
  // Unless forced, refuses when the stored description is no longer the one the edit started from (someone else saved
  // meanwhile), so their text isn't replaced without the editor knowing
  const saveDescription = async (force = false) => {
    const v = description.trim();
    if (v === task.description) return;
    if (!force) {
      const { data } = await supabase.from("tasks").select("description").eq("id", task.id).maybeSingle();
      if (data && data.description !== descBase.current) {
        return Alert.alert("Someone else changed this description", "Save anyway replaces their version with yours. Use theirs discards your changes.", [
          { text: "Keep editing", style: "cancel" },
          {
            text: "Use theirs",
            onPress: () => {
              descDraft.current = data.description;
              descBase.current = data.description;
              setDescription(data.description);
              setTask((t) => (t ? { ...t, description: data.description } : t));
            },
          },
          { text: "Save anyway", style: "destructive", onPress: () => saveDescription(true) },
        ]);
      }
    }
    if (await save({ description: v })) {
      descBase.current = v;
      descDraft.current = v;
      setDescription(v);
    }
  };
  const remove = () =>
    Alert.alert(`Delete ${key}?`, "Its comments and history are deleted too.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const { error } = await supabase.from("tasks").delete().eq("id", task.id);
          if (error) Alert.alert("Couldn't delete", error.message);
          else router.back();
        },
      },
    ]);
  // Back to the message the task was made from; people in the project may not be in its conversation
  const openSource = async () => {
    const { data: m, error } = await supabase.from("messages").select("id, channel_id, parent_id").eq("id", task.source_message_id!).maybeSingle();
    if (error || !m) return Alert.alert("Can't open this conversation", "The message was deleted, or it's in a conversation you're not part of.");
    router.push(m.parent_id ? `/t/${m.parent_id}?c=${m.channel_id}` : `/c/${m.channel_id}?m=${m.id}`);
  };
  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
      <Stack.Screen
        options={{
          title: key,
          headerRight: () => (
            <Pressable onPress={() => Clipboard.setStringAsync(webAppUrl(`?task=${task.id}`))} hitSlop={10}>
              <Text style={{ color: "#fff" }}>Copy link</Text>
            </Pressable>
          ),
        }}
      />
      <TaskCover task={task} height={150} style={{ borderRadius: 12 }} />
      <Text style={{ color: C.blue }} onPress={() => router.push(`/project/${project.id}`)}>
        {project.name}
      </Text>
      {!!task.source_message_id && (
        <Text style={{ color: C.blue }} onPress={openSource} accessibilityRole="link">
          View original conversation
        </Text>
      )}
      {readOnly && <Text style={{ padding: 10, borderRadius: 10, backgroundColor: C.surface, color: C.muted }}>This project is archived, so this task is read-only.</Text>}
      <View pointerEvents={readOnly ? "none" : "auto"} style={{ gap: 14 }}>
      <SavingInput
        style={[field, { fontSize: 18, fontWeight: "700" }]}
        multiline
        value={title}
        onChangeText={(v) => {
          titleDraft.current = v;
          setTitle(v);
        }}
        onBlur={async () => {
          const v = title.trim();
          if (v && v !== task.title && (await save({ title: v }))) titleSynced.current = v;
        }}
      />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Label>Status</Label>
          <Choice value={task.status} options={STATUSES.map(([value, l]) => ({ value, label: l }))} onChange={(s: TaskStatus) => save({ status: s })} />
        </View>
        <View style={{ flex: 1 }}>
          <Label>Priority</Label>
          <Choice value={task.priority} options={PRIORITIES.map((p) => ({ value: p.id, label: p.label, icon: <Icon name={p.icon} size={16} color={C[p.color] as string} /> }))} onChange={(p) => save({ priority: p })} />
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Label>Type</Label>
          <Choice value={task.type} options={TYPES.map((t) => ({ value: t.id, label: t.label, icon: <Icon name={t.icon} size={16} color={C[t.color] as string} /> }))} onChange={(t) => save({ type: t })} />
        </View>
        <View style={{ flex: 1 }}>
          <Label>Estimate (points)</Label>
          <TextInput
            style={field}
            keyboardType="decimal-pad"
            defaultValue={task.estimate?.toString() ?? ""}
            onEndEditing={(e) => {
              const v = e.nativeEvent.text.trim();
              save({ estimate: v === "" ? null : Math.max(0, Number(v) || 0) });
            }}
          />
        </View>
      </View>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={task.blocked ? { color: C.red, fontWeight: "600" } : undefined}>Blocked</Text>
          <Switch value={task.blocked} accessibilityLabel="Blocked" onValueChange={(blocked) => void save({ blocked, ...(blocked ? {} : { blocked_reason: "" }) })} />
        </View>
        {task.blocked && (
          <TextInput
            key={task.blocked_reason}
            style={field}
            maxLength={500}
            placeholder="What is it waiting for?"
            defaultValue={task.blocked_reason}
            onEndEditing={(e) => {
              const v = e.nativeEvent.text.trim();
              if (v !== task.blocked_reason) save({ blocked_reason: v });
            }}
          />
        )}
      </View>
      <AssigneePicker project={project} value={task.assignee_ids} onChange={(assignee_ids) => save({ assignee_ids })} />
      <DatesFields value={task} status={task.status} onSave={save} />
      <Labels project={project} canManage={manage} value={task.labels} onChange={(labels) => save({ labels })} />
      <TaskFields project={project} task={task} onSet={saveField} />
      <CoverPicker task={task} onChange={save} />
      {canColorTasks(me, project) && <CardColorPicker value={task.card_color} onChange={(card_color) => save({ card_color })} />}
      <View>
        <Label>Description</Label>
        {/* Formatted until it is tapped; a draft that isn't saved yet stays open */}
        {writing || !description.trim() || description.trim() !== task.description ? (
          <SavingInput
            style={[field, { minHeight: 100, textAlignVertical: "top" }]}
            multiline
            autoFocus={writing}
            maxLength={20000}
            placeholder="Add a description. Markdown works here."
            value={description}
            onFocus={() => setWriting(true)}
            onChangeText={(v) => {
              descDraft.current = v;
              setDescription(v);
            }}
            onBlur={() => {
              setWriting(false);
              saveDescription();
            }}
          />
        ) : (
          <View style={{ gap: 6 }}>
            <Markdown text={task.description} />
            {!readOnly && <TapText style={{ color: C.blue }} onPress={() => setWriting(true)}>Edit description</TapText>}
          </View>
        )}
      </View>
      <Checklists taskId={task.id} lists={checklists} setLists={setChecklists} save={saveChecklist} readOnly={readOnly} />
      </View>
      <Attachments task={task} files={files} reload={loadFiles} canManage={manage} readOnly={readOnly} onCover={(cover_path) => save(cover_path ? { cover_path, cover_color: null } : { cover_path })} />
      <Text style={{ color: C.muted, fontSize: 12 }}>
        Reported by {task.reporter_id ? displayName(profiles[task.reporter_id]) : "someone"} · created {when(task.created_at)} · updated {when(task.updated_at)}
      </Text>
      {canDelete && <GhostButton title={`Delete ${key}`} danger onPress={remove} />}

      <Segmented
        tabs={[
          ["comments", `Comments ${comments.length || ""}`],
          ["history", "History"],
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "comments" ? <Comments taskId={task.id} project={project} comments={comments} canModerate={manage} readOnly={readOnly} /> : <History activity={activity} />}
    </ScrollView>
  );
}

function Comments({ taskId, project, comments, canModerate, readOnly }: { taskId: string; project?: Project; comments: TaskComment[]; canModerate: boolean; readOnly: boolean }) {
  const C = useColors();
  const { me, profiles } = useChat();
  const [body, setBody] = useState("");
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const people = useMentionable(project);

  async function post() {
    if (!body.trim()) return;
    const { error } = await supabase.from("task_comments").insert({ task_id: taskId, body: resolveMentions(body.trim(), people).body });
    if (error) return Alert.alert("Couldn't comment", taskError(error.message));
    setBody("");
  }
  const saveEdit = async () => {
    if (!editing?.body.trim()) return;
    const { error } = await supabase.from("task_comments").update({ body: resolveMentions(editing.body.trim(), people).body }).eq("id", editing.id);
    if (error) return Alert.alert("Couldn't save", taskError(error.message));
    setEditing(null);
  };
  const remove = (cid: string) =>
    Alert.alert("Delete this comment?", undefined, [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => supabase.from("task_comments").delete().eq("id", cid).then() },
    ]);

  return (
    <View style={{ gap: 14 }}>
      {!readOnly && (
      <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-end" }}>
        <Avatar p={me} size={30} />
        <MentionInput placeholder="Add a comment" value={body} onChange={setBody} people={people} />
        <Text style={{ color: C.blue, fontWeight: "700", padding: 8 }} onPress={post}>
          Post
        </Text>
      </View>
      )}
      {comments.map((c) => (
        <View key={c.id} style={{ flexDirection: "row", gap: 8 }}>
          <Avatar p={profiles[c.user_id]} size={30} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text>
              <Text style={{ fontWeight: "700" }}>{displayName(profiles[c.user_id])}</Text>
              <Text style={{ color: C.muted, fontSize: 12 }}>
                {"  "}
                {when(c.created_at)}
                {c.edited_at ? " (edited)" : ""}
              </Text>
            </Text>
            {editing?.id === c.id ? (
              <>
                <MentionInput value={editing.body} onChange={(b) => setEditing({ id: c.id, body: b })} people={people} />
                <View style={{ flexDirection: "row", gap: 16 }}>
                  <TapText style={{ color: C.blue, fontWeight: "600" }} onPress={saveEdit}>
                    Save
                  </TapText>
                  <TapText style={{ color: C.muted }} onPress={() => setEditing(null)}>
                    Cancel
                  </TapText>
                </View>
              </>
            ) : (
              <CommentText body={c.body} />
            )}
            {editing?.id !== c.id && !readOnly && (c.user_id === me.id || canModerate) && (
              <View style={{ flexDirection: "row", gap: 16 }}>
                {c.user_id === me.id && (
                  <TapText style={{ color: C.muted, fontSize: 12 }} onPress={() => setEditing({ id: c.id, body: nameMentions(c.body, people) })}>
                    Edit
                  </TapText>
                )}
                <TapText style={{ color: C.muted, fontSize: 12 }} onPress={() => remove(c.id)}>
                  Delete
                </TapText>
              </View>
            )}
          </View>
        </View>
      ))}
    </View>
  );
}

function History({ activity }: { activity: TaskActivity[] }) {
  const C = useColors();
  const { profiles } = useChat();
  const show = (field: string, v: string | null) => {
    if (v === null || v === "") return "none";
    if (field === "assignee") return displayName(profiles[v]);
    if (field === "status") return statusLabel[v as TaskStatus] ?? v;
    if (field === "priority") return priorityOf(v as Task["priority"])?.label ?? v;
    if (field === "type") return typeOf(v as Task["type"])?.label ?? v;
    if (field === "due_date" || field === "start_date") return dayText(v, true);
    if (field === "due_time") return new Date(v).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    if (historyField(field) && /^\d{4}-\d{2}-\d{2}$/.test(v)) return dayText(v, true);
    return v;
  };
  const names: Record<string, string> = { status: "status", priority: "priority", type: "type", assignee: "assignee", title: "summary", due_date: "due date", due_time: "due time", start_date: "start date" };
  if (!activity.length) return <Text style={{ color: C.muted }}>No changes yet.</Text>;
  return (
    <View style={{ gap: 12 }}>
      {activity.map((a) => (
        <View key={a.id} style={{ flexDirection: "row", gap: 8 }}>
          <Avatar p={a.user_id ? profiles[a.user_id] : undefined} size={24} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: C.muted }}>
              <Text style={{ fontWeight: "700", color: C.text }}>{a.user_id ? displayName(profiles[a.user_id]) : a.new_value === "automation" ? "Automation" : "Someone"}</Text>{" "}
              {a.field === "created" ? (
                "created the task"
              ) : a.field === "blocked" ? (
                a.new_value === "yes" ? "marked the task as blocked" : "marked the task as no longer blocked"
              ) : a.field === "attachment" ? (
                <>
                  {a.new_value ? "attached" : "deleted the attachment"} <Text style={{ fontWeight: "600", color: C.text }}>{a.new_value ?? a.old_value}</Text>
                </>
              ) : a.field === "assignee" && !(a.old_value && a.new_value) ? (
                <>
                  {a.new_value ? "assigned" : "unassigned"} <Text style={{ fontWeight: "600", color: C.text }}>{show("assignee", a.new_value ?? a.old_value)}</Text>
                </>
              ) : (
                <>
                  changed {historyField(a.field) ?? `the ${names[a.field] ?? a.field}`} from <Text style={{ fontWeight: "600", color: C.text }}>{show(a.field, a.old_value)}</Text> to{" "}
                  <Text style={{ fontWeight: "600", color: C.text }}>{show(a.field, a.new_value)}</Text>
                </>
              )}
            </Text>
            <Text style={{ color: C.muted, fontSize: 12 }}>{when(a.created_at)}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}
