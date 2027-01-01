import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { supabase, displayName, type Checklist, type ChecklistItem, type Project, type Task } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { taskError } from "@/lib/format";
import { LABEL_COLORS, dateValue, dueColumns, dueDay, dueTime, labelColor, markdownBlocks, overdue, reminderOptions, reminderPassed, reminderWithoutTime, type TaskDates } from "@/lib/tasks";
import Body from "./Body";
import Choice from "./Choice";
import Sheet from "./Sheet";
import WhenPicker from "./WhenPicker";
import { Avatar, GhostButton, Label, TapText, useColors, useField } from "./ui";
import { Icon } from "./Icon";

// Ports of src/components/chat/TaskDetails.tsx: description, assignees, dates, labels and checklists of a task

const MIN = 44;

export function Markdown({ text }: { text: string }) {
  const C = useColors();
  return (
    <View style={{ gap: 6 }}>
      {markdownBlocks(text).map((b, i) =>
        b.kind === "heading" ? (
          <Text key={i} accessibilityRole="header" style={{ fontSize: [20, 17, 15][Math.min(b.level, 3) - 1], fontWeight: "700" }}>
            {b.text.replace(/[*_~`]/g, "")}
          </Text>
        ) : b.kind === "rule" ? (
          <View key={i} style={{ height: 1, backgroundColor: C.line }} />
        ) : b.kind === "check" ? (
          <View key={i} style={{ flexDirection: "row", gap: 8, paddingLeft: b.indent * 8 }}>
            <Icon name={b.done ? "check-square" : "square"} size={17} color={C.muted} />
            <View style={{ flex: 1, opacity: b.done ? 0.6 : 1 }}>
              <Body text={b.text} />
            </View>
          </View>
        ) : (
          <Body key={i} text={b.text} />
        ),
      )}
    </View>
  );
}

// Assignees ---------------------------------------------------------------------------------------------------------

export function AssigneeStack({ ids, size = 22 }: { ids: string[]; size?: number }) {
  const C = useColors();
  const { profiles } = useChat();
  if (!ids.length) return null;
  return (
    <View accessible accessibilityLabel={`Assigned to ${ids.map((id) => displayName(profiles[id])).join(", ")}`} style={{ flexDirection: "row", alignItems: "center" }}>
      {ids.slice(0, 3).map((id, i) => (
        <View key={id} style={{ marginLeft: i ? -5 : 0 }}>
          <Avatar p={profiles[id]} size={size} />
        </View>
      ))}
      {ids.length > 3 && <Text style={{ marginLeft: 4, fontSize: 11, color: C.muted }}>+{ids.length - 3}</Text>}
    </View>
  );
}

export function AssigneePicker({ project, value, onChange }: { project?: Project; value: string[]; onChange: (ids: string[]) => void }) {
  const C = useColors();
  const field = useField();
  const { profiles } = useChat();
  const [open, setOpen] = useState(false);
  // Someone who has left the project can still be on a finished task: listed, so they can be taken off
  const people = [...new Set([...value, ...(project?.project_members ?? []).map((m) => m.user_id)])].sort((a, b) => displayName(profiles[a]).localeCompare(displayName(profiles[b])));
  return (
    <View>
      <Label>Assignees</Label>
      <Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={[field, { flexDirection: "row", alignItems: "center", gap: 8 }]}>
        <AssigneeStack ids={value} />
        <Text style={{ flex: 1, color: value.length ? C.text : C.muted }} numberOfLines={1}>
          {value.map((id) => displayName(profiles[id])).join(", ") || "Unassigned"}
        </Text>
        <Icon name="chevron-down" size={14} />
      </Pressable>
      {open && (
        <Sheet onClose={() => setOpen(false)} style={{ maxHeight: "60%" }}>
          <ScrollView>
            {people.map((id) => {
              const on = value.includes(id);
              return (
                <Pressable
                  key={id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  onPress={() => onChange(on ? value.filter((x) => x !== id) : [...value, id])}
                  style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 20, paddingVertical: 10 }, pressed && { backgroundColor: C.surface }]}
                >
                  <Avatar p={profiles[id]} size={30} />
                  <Text style={{ flex: 1, fontSize: 16 }}>{displayName(profiles[id])}</Text>
                  <Icon name={on ? "check-square" : "square"} size={20} color={on ? C.blue : C.lineStrong} />
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={{ paddingHorizontal: 20, paddingTop: 10 }}>
            <GhostButton title="Done" onPress={() => setOpen(false)} />
          </View>
        </Sheet>
      )}
    </View>
  );
}

// Dates -------------------------------------------------------------------------------------------------------------

const local = (day: string, time = "00:00") => new Date(`${day}T${time}`);
const timeValue = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

export function DatesFields({ value, status, onSave }: { value: TaskDates; status?: Task["status"]; onSave: (patch: Partial<TaskDates>) => void }) {
  const C = useColors();
  const day = dueDay(value);
  const time = dueTime(value);
  const late = !!status && overdue({ ...value, status } as Task);
  const link = { color: C.muted };
  return (
    <>
      <View>
        <Label>Start date</Label>
        {value.start_date ? (
          <View style={{ gap: 6 }}>
            <WhenPicker past mode="date" value={local(value.start_date)} onChange={(d) => onSave({ start_date: dateValue(d) })} />
            <TapText style={link} onPress={() => onSave({ start_date: null })}>
              Remove start date
            </TapText>
          </View>
        ) : (
          <GhostButton title="Add start date" onPress={() => onSave({ start_date: day && day < dateValue(new Date()) ? day : dateValue(new Date()) })} />
        )}
      </View>
      <View>
        <Label>Due date</Label>
        {day ? (
          <View style={{ gap: 6 }}>
            <WhenPicker past mode={time ? "datetime" : "date"} value={local(day, time || undefined)} onChange={(d) => onSave(dueColumns(dateValue(d), time && timeValue(d)))} />
            {late && <Text style={{ color: C.red, fontWeight: "600" }}>Overdue</Text>}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 18 }}>
              {time ? (
                <TapText style={link} onPress={() => onSave({ ...dueColumns(day, ""), remind_minutes: reminderWithoutTime(value.remind_minutes) })}>
                  Remove time
                </TapText>
              ) : (
                <TapText style={{ color: C.blue }} onPress={() => onSave(dueColumns(day, "17:00"))}>
                  Add a time
                </TapText>
              )}
              <TapText style={link} onPress={() => onSave({ due_date: null, due_at: null, remind_minutes: null })}>
                Remove due date
              </TapText>
            </View>
          </View>
        ) : (
          <GhostButton
            title="Add due date"
            onPress={() => {
              const week = dateValue(new Date(Date.now() + 7 * 86400_000));
              onSave(dueColumns(value.start_date && value.start_date > week ? value.start_date : week, ""));
            }}
          />
        )}
      </View>
      {!!day && (
        <View>
          <Label>Reminder</Label>
          <Choice
            value={value.remind_minutes === null ? "" : String(value.remind_minutes)}
            options={[{ value: "", label: "None" }, ...reminderOptions(value)]}
            onChange={(v) => onSave({ remind_minutes: v === "" ? null : Number(v) })}
          />
          {status !== "done" && reminderPassed(value) && <Text style={{ color: C.muted, fontSize: 12, marginTop: 4 }}>That time has passed, so nothing more will be sent.</Text>}
        </View>
      )}
    </>
  );
}

// Labels ------------------------------------------------------------------------------------------------------------

export function LabelChip({ project, name, size = 11 }: { project?: Project; name: string; size?: number }) {
  const C = useColors();
  const [bg, fg] = labelColor(project, name) ?? [C.surface, C.text];
  return (
    <View style={{ backgroundColor: bg, borderRadius: 4, paddingHorizontal: size > 11 ? 8 : 5, paddingVertical: size > 11 ? 4 : 1, maxWidth: "100%" }}>
      <Text numberOfLines={1} style={{ fontSize: size, color: fg }}>
        {name}
      </Text>
    </View>
  );
}

// Labels belong to the project: a color chosen here shows on every task with that label
export function Labels({ project, canManage, value, onChange }: { project: Project; canManage: boolean; value: string[]; onChange: (v: string[]) => void }) {
  const C = useColors();
  const field = useField();
  const { reloadProjects } = useChat();
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const open = editing !== null && value.includes(editing) ? editing : null;
  const current = project.project_labels.find((l) => l.name === open)?.color ?? null;
  const add = (name: string) => {
    const l = name.trim().toLowerCase();
    if (l && !value.includes(l)) onChange([...value, l]);
    setDraft("");
  };
  const paint = async (color: string | null) => {
    const { error } = await supabase.from("project_labels").upsert({ project_id: project.id, name: open, color });
    if (error) return Alert.alert("Couldn't change the color", taskError(error.message));
    reloadProjects();
  };
  const removeEverywhere = () =>
    Alert.alert(`Delete the label "${open}"?`, `It is removed from all tasks in ${project.name}.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const { error } = await supabase.rpc("delete_project_label", { p_project: project.id, p_name: open });
          if (error) return Alert.alert("Couldn't delete the label", taskError(error.message));
          setEditing(null);
          reloadProjects();
        },
      },
    ]);
  const needle = draft.trim().toLowerCase();
  const unused = project.project_labels.filter((l) => !value.includes(l.name) && l.name.includes(needle)).slice(0, 8);
  const swatch = (color: string | null, bg: string) => (
    <Pressable
      key={color ?? "standard"}
      accessibilityRole="button"
      accessibilityLabel={color ? `${color} label` : "Standard color"}
      accessibilityState={{ selected: current === color }}
      onPress={() => paint(color)}
      style={{ width: MIN, height: MIN, borderRadius: 8, backgroundColor: bg, borderWidth: current === color ? 3 : 1, borderColor: current === color ? C.blue : C.line }}
    />
  );
  return (
    <View>
      <Label>Labels</Label>
      {value.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
          {value.map((l) => (
            <Pressable key={l} onPress={() => setEditing(l)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Label ${l}: change color or remove`} style={{ maxWidth: "100%" }}>
              <LabelChip project={project} name={l} size={14} />
            </Pressable>
          ))}
        </View>
      )}
      <TextInput style={field} placeholder="Add a label" maxLength={30} value={draft} onChangeText={setDraft} onSubmitEditing={() => add(draft)} autoCapitalize="none" />
      {unused.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
          {unused.map((l) => (
            <Pressable key={l.name} onPress={() => add(l.name)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Add label ${l.name}`} style={{ flexDirection: "row", alignItems: "center", gap: 2, opacity: 0.75, maxWidth: "100%" }}>
              <Icon name="plus" size={12} />
              <LabelChip project={project} name={l.name} size={12} />
            </Pressable>
          ))}
        </View>
      )}
      {open && (
        <Sheet onClose={() => setEditing(null)} style={{ maxHeight: "60%" }}>
          <View style={{ padding: 20, gap: 14 }}>
            <LabelChip project={project} name={open} size={16} />
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {swatch(null, C.surface)}
              {Object.entries(LABEL_COLORS).map(([name, [bg]]) => swatch(name, bg))}
            </View>
            <Text style={{ color: C.muted, fontSize: 12 }}>The color applies to this label across the project.</Text>
            <GhostButton
              title="Remove from this task"
              onPress={() => {
                onChange(value.filter((x) => x !== open));
                setEditing(null);
              }}
            />
            {canManage && <GhostButton title="Delete from project" danger onPress={removeEverywhere} />}
          </View>
        </Sheet>
      )}
    </View>
  );
}

// Checklists --------------------------------------------------------------------------------------------------------

// A task's checklists, shown as changed before the database answers. Every change updates the task, which reloads them, so
// a reload can hold values from before the latest click. `load` therefore drops a result that is no longer the newest or
// that a change overtook, and `save` sends changes one at a time, in order, and reloads after the last.
export function useChecklists(taskId: string) {
  const [lists, setLists] = useState<Checklist[]>([]);
  const latest = useRef(0);
  const pending = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const load = useCallback(async () => {
    if (pending.current) return;
    const mine = ++latest.current;
    const { data, error } = await supabase.from("task_checklists").select("*, task_checklist_items(*)").eq("task_id", taskId).order("position");
    if (!error && mine === latest.current) setLists((data as Checklist[]) ?? []);
  }, [taskId]);
  const save = useCallback(
    <T,>(change: () => PromiseLike<T>): Promise<T> => {
      pending.current++;
      latest.current++;
      const result = queue.current.then(change).finally(() => {
        if (!--pending.current) load();
      });
      queue.current = result.catch(() => {});
      return result;
    },
    [load],
  );
  return { lists, setLists, load, save };
}

export function Checklists({ taskId, lists, setLists, save, readOnly }: { taskId: string; lists: Checklist[]; setLists: React.Dispatch<React.SetStateAction<Checklist[]>>; save: ReturnType<typeof useChecklists>["save"]; readOnly: boolean }) {
  const C = useColors();
  const field = useField();
  const failed = (message: string) => {
    Alert.alert("Couldn't save", taskError(message));
  };
  const patchItems = (listId: string, fn: (items: ChecklistItem[]) => ChecklistItem[]) => setLists((ls) => ls.map((l) => (l.id === listId ? { ...l, task_checklist_items: fn(l.task_checklist_items) } : l)));
  const saveItem = async (item: ChecklistItem, patch: Partial<Pick<ChecklistItem, "done" | "body">>) => {
    patchItems(item.checklist_id, (items) => items.map((i) => (i.id === item.id ? { ...i, ...patch } : i)));
    const { error } = await save(() => supabase.from("task_checklist_items").update(patch).eq("id", item.id));
    if (error) failed(error.message);
  };
  const removeItem = async (item: ChecklistItem) => {
    patchItems(item.checklist_id, (items) => items.filter((i) => i.id !== item.id));
    const { error } = await save(() => supabase.from("task_checklist_items").delete().eq("id", item.id));
    if (error) failed(error.message);
  };
  const addItem = async (list: Checklist, body: string) => {
    const position = Math.max(0, ...list.task_checklist_items.map((i) => i.position)) + 1;
    const { error } = await save(() => supabase.from("task_checklist_items").insert({ checklist_id: list.id, body, position }));
    if (error) {
      failed(error.message);
      return false;
    }
    return true;
  };
  const addList = async () => {
    const { error } = await save(() => supabase.from("task_checklists").insert({ task_id: taskId, position: Math.max(0, ...lists.map((l) => l.position)) + 1 }));
    if (error) return failed(error.message);
  };
  const rename = async (list: Checklist, title: string) => {
    const { error } = await save(() => supabase.from("task_checklists").update({ title }).eq("id", list.id));
    if (error) return failed(error.message);
  };
  const removeList = (list: Checklist) =>
    Alert.alert(`Delete "${list.title}"?`, "Its items are deleted too.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const { error } = await save(() => supabase.from("task_checklists").delete().eq("id", list.id));
          if (error) return failed(error.message);
        },
      },
    ]);
  return (
    <View style={{ gap: 14 }}>
      {lists.map((l) => {
        const items = [...l.task_checklist_items].sort((a, b) => a.position - b.position);
        const done = items.filter((i) => i.done).length;
        return (
          <View key={l.id} style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <LineInput value={l.title} max={200} label="Checklist name" onSave={(v) => rename(l, v)} style={{ flex: 1, fontWeight: "700", fontSize: 15, color: C.text, paddingVertical: 6 }} />
              <Text style={{ color: C.muted, fontSize: 12 }}>
                {done}/{items.length}
              </Text>
              {!readOnly && (
                <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${l.title}`} hitSlop={10} onPress={() => removeList(l)}>
                  <Icon name="trash-2" size={16} color={C.muted} />
                </Pressable>
              )}
            </View>
            <View style={{ height: 5, borderRadius: 3, backgroundColor: C.surface, overflow: "hidden" }}>
              <View style={{ height: 5, width: `${items.length ? (done / items.length) * 100 : 0}%`, backgroundColor: done === items.length ? C.green : C.blue }} />
            </View>
            {items.map((i) => (
              <View key={i.id} style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: MIN }}>
                <Pressable accessibilityRole="checkbox" accessibilityLabel={i.body} accessibilityState={{ checked: i.done }} hitSlop={10} onPress={() => saveItem(i, { done: !i.done })}>
                  <Icon name={i.done ? "check-square" : "square"} size={20} color={i.done ? C.blue : C.lineStrong} />
                </Pressable>
                <LineInput value={i.body} max={1000} label="Checklist item" onSave={(body) => saveItem(i, { body })} style={{ flex: 1, fontSize: 15, color: i.done ? C.muted : C.text, textDecorationLine: i.done ? "line-through" : "none", paddingVertical: 6 }} />
                {!readOnly && (
                  <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${i.body}`} hitSlop={10} onPress={() => removeItem(i)}>
                    <Icon name="x" size={16} color={C.muted} />
                  </Pressable>
                )}
              </View>
            ))}
            {!readOnly && <AddItem style={field} onAdd={(body) => addItem(l, body)} />}
          </View>
        );
      })}
      {!readOnly && <GhostButton title="Add a checklist" onPress={addList} />}
    </View>
  );
}

// A field that saves when it is left. Going back with the cursor still in it removes the field without a blur, which
// would lose what was typed, so onBlur runs then as well.
export function SavingInput({ onFocus, onBlur, ...rest }: Omit<React.ComponentProps<typeof TextInput>, "onFocus" | "onBlur"> & { onFocus?: () => void; onBlur: () => void }) {
  const focused = useRef(false);
  const leave = useRef(onBlur);
  useEffect(() => {
    leave.current = onBlur;
  });
  useEffect(
    () => () => {
      if (focused.current) leave.current();
    },
    [],
  );
  return (
    <TextInput
      {...rest}
      onFocus={() => {
        focused.current = true;
        onFocus?.();
      }}
      onBlur={() => {
        focused.current = false;
        onBlur();
      }}
    />
  );
}

// Text edited in place, saved when leaving it. Follows other people's changes unless it is being typed in.
function LineInput({ value, max, label, onSave, style }: { value: string; max: number; label: string; onSave: (v: string) => void; style: React.ComponentProps<typeof TextInput>["style"] }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <SavingInput
      style={style}
      multiline
      submitBehavior="blurAndSubmit"
      maxLength={max}
      accessibilityLabel={label}
      value={draft ?? value}
      onFocus={() => setDraft(value)}
      onChangeText={(v) => setDraft(v.replace(/\n/g, " "))}
      onBlur={() => {
        const v = draft?.trim();
        setDraft(null);
        if (v && v !== value) onSave(v);
      }}
    />
  );
}

function AddItem({ style, onAdd }: { style: React.ComponentProps<typeof TextInput>["style"]; onAdd: (body: string) => Promise<boolean> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    if (await onAdd(text.trim())) setText("");
    setBusy(false);
  };
  return <TextInput style={style} placeholder="Add an item" accessibilityLabel="Add an item" maxLength={1000} value={text} onChangeText={setText} submitBehavior="submit" returnKeyType="done" onSubmitEditing={add} />;
}
