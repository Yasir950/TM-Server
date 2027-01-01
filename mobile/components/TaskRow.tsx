import { Pressable, View } from "react-native";
import { Text } from "@/components/Text";
import { router } from "expo-router";
import type { Project, Task, TaskStatus } from "@/lib/supabase";
import { STATUSES, cardTint, datesLabel, overdue, priorityOf, statusColor, statusLabel, typeOf } from "@/lib/tasks";
import Choice from "./Choice";
import { useColors } from "./ui";
import { AssigneeStack, LabelChip } from "./TaskDetails";
import { FieldChips } from "./TaskFields";
import { TaskCover } from "./TaskFiles";
import { Icon } from "./Icon";

// A task in a board column, list or My tasks; the status chip moves it
export default function TaskRow({ task, project, onStatus }: { task: Task; project?: Project; onStatus?: (s: TaskStatus) => void }) {
  const C = useColors();
  const [bg, fg] = statusColor(C)[task.status];
  return (
    <Pressable onPress={() => router.push(`/task/${task.id}`)} style={({ pressed }) => [{ borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 12, gap: 8, overflow: "hidden", backgroundColor: pressed ? C.surface : (cardTint(task.card_color, C.bg) ?? C.bg) }]}>
      <TaskCover task={task} height={110} style={{ marginHorizontal: -12, marginTop: -12 }} />
      <Text style={[{ fontSize: 15 }, task.status === "done" && { color: C.muted, textDecorationLine: "line-through" }]}>{task.title}</Text>
      <FieldChips project={project} task={task} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Icon name={typeOf(task.type).icon} size={14} color={C[typeOf(task.type).color] as string} />
        <Text style={{ color: C.muted, fontSize: 12, fontWeight: "600" }}>
          {project ? `${project.key}-${task.number}` : `#${task.number}`}
        </Text>
        <Icon name={priorityOf(task.priority).icon} size={14} color={C[priorityOf(task.priority).color] as string} />
        {task.labels.slice(0, 2).map((l) => (
          <LabelChip key={l} project={project} name={l} />
        ))}
        {task.blocked && task.status !== "done" && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            <Icon name="slash" size={12} color={C.red} />
            <Text style={{ fontSize: 12, fontWeight: "600", color: C.red }}>Blocked</Text>
          </View>
        )}
        {(task.due_date || task.start_date) && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            <Icon name="calendar" size={12} color={overdue(task) ? C.red : C.muted} />
            <Text style={{ fontSize: 12, color: overdue(task) ? C.red : C.muted }}>{datesLabel(task)}</Text>
          </View>
        )}
        {task.checklist_total > 0 && (
          <View accessible accessibilityLabel={`${task.checklist_done} of ${task.checklist_total} checklist items done`} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            <Icon name="check-square" size={12} color={task.checklist_done === task.checklist_total ? C.greenText : C.muted} />
            <Text style={{ fontSize: 12, color: task.checklist_done === task.checklist_total ? C.greenText : C.muted }}>
              {task.checklist_done}/{task.checklist_total}
            </Text>
          </View>
        )}
        {task.attachment_count > 0 && (
          <View accessible accessibilityLabel={`${task.attachment_count} ${task.attachment_count === 1 ? "attachment" : "attachments"}`} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            <Icon name="paperclip" size={12} color={C.muted} />
            <Text style={{ fontSize: 12, color: C.muted }}>{task.attachment_count}</Text>
          </View>
        )}
        <View style={{ flex: 1 }} />
        {onStatus ? (
          <View style={{ backgroundColor: bg, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 }}>
            <Choice compact value={task.status} options={STATUSES.map(([value, label]) => ({ value, label }))} onChange={onStatus} />
          </View>
        ) : (
          <Text style={{ backgroundColor: bg, color: fg, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, fontSize: 12, overflow: "hidden" }}>{statusLabel[task.status]}</Text>
        )}
        <AssigneeStack ids={task.assignee_ids} />
      </View>
    </Pressable>
  );
}
