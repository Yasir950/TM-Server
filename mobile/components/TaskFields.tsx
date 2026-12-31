import { useState } from "react";
import { Platform, Switch, View } from "react-native";
import { Text } from "@/components/Text";
import type { FieldValue, Project, ProjectField, Task } from "@/lib/supabase";
import { LABEL_COLORS, cardFields, dateValue, parseNumber, projectFields } from "@/lib/tasks";
import Choice from "./Choice";
import WhenPicker from "./WhenPicker";
import { SavingInput } from "./TaskDetails";
import { GhostButton, Label, TapText, useColors, useField } from "./ui";

// Port of src/components/chat/TaskFields.tsx: a project's custom fields on its tasks. The fields themselves are set up in
// the web app's project settings.

export function TaskFields({ project, task, onSet }: { project: Project; task: Task; onSet: (field: ProjectField, value: FieldValue | null) => void }) {
  const C = useColors();
  return projectFields(project).map((f) => {
    const value = task.fields?.[f.id];
    if (f.kind === "checkbox")
      return (
        <View key={f.id} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <Text style={{ flexShrink: 1 }}>{f.name}</Text>
          <Switch value={value === true} accessibilityLabel={f.name} onValueChange={(on) => onSet(f, on || null)} />
        </View>
      );
    return (
      <View key={f.id}>
        <Label>{f.name}</Label>
        {f.kind === "select" ? (
          <Choice
            value={typeof value === "string" ? value : ""}
            options={[{ value: "", label: "None" }, ...f.options.map((o) => ({ value: o.id, label: o.name, icon: o.color ? <View style={{ width: 14, height: 14, borderRadius: 4, backgroundColor: LABEL_COLORS[o.color]?.[0] }} /> : undefined }))]}
            onChange={(v) => onSet(f, v || null)}
          />
        ) : f.kind === "date" ? (
          value ? (
            <View style={{ gap: 6 }}>
              <WhenPicker past mode="date" value={new Date(`${value}T00:00`)} onChange={(d) => onSet(f, dateValue(d))} />
              <TapText style={{ color: C.muted }} onPress={() => onSet(f, null)}>
                Remove date
              </TapText>
            </View>
          ) : (
            <GhostButton title="Add a date" onPress={() => onSet(f, dateValue(new Date()))} />
          )
        ) : (
          <ValueInput field={f} value={value === undefined ? "" : String(value)} onSave={(v) => onSet(f, v)} />
        )}
      </View>
    );
  });
}

// Saved when leaving it; what can't be read as a number is put back
function ValueInput({ field: f, value, onSave }: { field: ProjectField; value: string; onSave: (v: FieldValue | null) => void }) {
  const field = useField();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <SavingInput
      style={field}
      value={draft ?? value}
      accessibilityLabel={f.name}
      placeholder="None"
      maxLength={1000}
      // iOS's number pads have no minus sign
      keyboardType={f.kind === "number" ? Platform.select({ ios: "numbers-and-punctuation", default: "numeric" }) : "default"}
      onChangeText={setDraft}
      onBlur={() => {
        if (draft === null) return;
        const text = draft.trim();
        setDraft(null);
        if (text === value) return;
        if (!text) return onSave(null);
        if (f.kind !== "number") return onSave(text);
        const n = parseNumber(text);
        if (n !== undefined && String(n) !== value) onSave(n);
      }}
    />
  );
}

export function FieldChips({ project, task }: { project?: Project; task: Task }) {
  const C = useColors();
  const shown = cardFields(project, task);
  if (!shown.length) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {shown.map(({ field, text, color }) => {
        const [bg, fg] = (color && LABEL_COLORS[color]) || [C.surface, C.text];
        return (
          <View key={field.id} style={{ backgroundColor: bg, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1, maxWidth: "100%" }}>
            <Text numberOfLines={1} style={{ fontSize: 11, color: fg }}>
              {field.kind === "checkbox" ? `✓ ${field.name}` : `${field.name}: ${text}`}
            </Text>
          </View>
        );
      })}
    </View>
  );
}
