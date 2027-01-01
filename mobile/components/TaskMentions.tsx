import { useRef, useState, type ComponentRef } from "react";
import { Pressable, View } from "react-native";
import { router } from "expo-router";
import { Text, TextInput } from "@/components/Text";
import { displayName, type Profile, type Project } from "@/lib/supabase";
import { mentionParts, mentionText } from "@/lib/format";
import { useChat } from "@/lib/store";
import { Avatar, useColors, useField } from "./ui";
import { Icon } from "./Icon";

// Port of src/components/chat/TaskMentions.tsx: @mentions in task comments. The database reads them from the saved text.

// Who can open the project, and so can be mentioned on its tasks
export function useMentionable(project: Project | undefined): Profile[] {
  const { profiles, members } = useChat();
  const inProject = new Set(project?.project_members.map((m) => m.user_id));
  return Object.values(profiles).filter((p) => {
    const m = members[p.id];
    return m?.status === "active" && (m.role === "owner" || m.role === "admin" || inProject.has(p.id));
  });
}

export function CommentText({ body }: { body: string }) {
  const C = useColors();
  const { profiles } = useChat();
  return (
    <Text>
      {mentionParts(body, Object.values(profiles)).map((part, i) =>
        typeof part === "string" ? (
          part
        ) : (
          <Text key={i} style={{ color: C.mentionFg, backgroundColor: C.mentionBg, fontWeight: "600" }} accessibilityRole="link" onPress={() => router.push(`/member/${part.id}`)}>
            @{displayName(part)}
          </Text>
        ),
      )}
    </Text>
  );
}

// A comment box that suggests people while an @name is typed
export function MentionInput({ value, onChange, people, placeholder }: { value: string; onChange: (v: string) => void; people: Profile[]; placeholder?: string }) {
  const C = useColors();
  const field = useField();
  const { me } = useChat();
  const box = useRef<ComponentRef<typeof TextInput>>(null);
  const [caret, setCaret] = useState(value.length);
  const typed = /(?:^|\s)@([\w.-]*)$/.exec(value.slice(0, caret));
  const q = typed?.[1].toLowerCase() ?? "";
  const found = typed ? people.filter((p) => p.id !== me.id && `${p.username} ${p.full_name}`.toLowerCase().includes(q)).slice(0, 6) : [];
  const write = (text: string, from: number) => {
    onChange(value.slice(0, from) + text + value.slice(caret));
    setCaret(from + text.length);
    box.current?.focus();
  };
  return (
    <View style={{ flex: 1 }}>
      {found.length > 0 && (
        <View style={{ borderWidth: 1, borderColor: C.line, borderRadius: 8, marginBottom: 8, backgroundColor: C.bg }}>
          {found.map((p) => {
            const name = mentionText(p, people);
            return (
              <Pressable key={p.id} onPress={() => write(`${name} `, caret - q.length)} accessibilityRole="button" accessibilityLabel={`Mention ${displayName(p)}`} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, minHeight: 44 }}>
                <Avatar p={p} size={24} />
                <Text style={{ fontWeight: "700", flexShrink: 1 }} numberOfLines={1}>
                  {displayName(p)}
                </Text>
                {!!p.full_name?.trim() && name === p.username && <Text style={{ color: C.muted }}>@{p.username}</Text>}
              </Pressable>
            );
          })}
        </View>
      )}
      <View>
        <TextInput ref={box} style={[field, { paddingRight: 40 }]} multiline maxLength={10000} placeholder={placeholder} value={value} onChangeText={onChange} onSelectionChange={(e) => setCaret(e.nativeEvent.selection.end)} />
        <Pressable accessibilityRole="button" accessibilityLabel="Mention someone" hitSlop={8} onPress={() => write(caret && !/\s/.test(value[caret - 1] ?? " ") ? " @" : "@", caret)} style={{ position: "absolute", right: 10, top: 0, bottom: 0, justifyContent: "center" }}>
          <Icon name="at-sign" size={18} color={C.muted} />
        </Pressable>
      </View>
    </View>
  );
}
