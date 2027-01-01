import { useCallback, useState } from "react";
import { Alert, Image, Platform, Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";
import { randomUUID } from "expo-crypto";
import { Text } from "@/components/Text";
import { supabase, displayName, fmtBytes, type Task, type TaskAttachment } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { showsPlans } from "@/lib/runtime";
import { friendlyError } from "@/lib/errors";
import { openFile, readFile, storageName, useSignedUrl } from "@/lib/files";
import { COLUMN_COLORS, LABEL_COLORS, cardTint, TASK_FILES, TASK_FILE_MAX, canCover, when } from "@/lib/tasks";
import ImageViewer from "./ImageViewer";
import { GhostButton, Label, TapText, useColors } from "./ui";
import { Icon } from "./Icon";

// Port of src/components/chat/TaskFiles.tsx: a task's files and its cover. Files are in the private bucket "task-files",
// at <project>/<task>/<uuid>/<name>.

type Cover = Pick<Task, "cover_path" | "cover_color">;

export function TaskCover({ task, height, style }: { task: Cover; height: number; style?: StyleProp<ViewStyle> }) {
  if (task.cover_path) return <CoverImage key={task.cover_path} path={task.cover_path} height={height} style={style} />;
  const paint = task.cover_color ? LABEL_COLORS[task.cover_color] : undefined;
  return paint ? <View style={[{ height: 32, backgroundColor: paint[0] }, style]} /> : null;
}

function CoverImage({ path, height, style }: { path: string; height: number; style?: StyleProp<ViewStyle> }) {
  const C = useColors();
  const [url, resign] = useSignedUrl(path, TASK_FILES);
  return <View style={[{ height, backgroundColor: C.surface, overflow: "hidden" }, style]}>{!!url && <Image source={{ uri: url }} style={{ flex: 1 }} resizeMode="cover" onError={resign} />}</View>;
}

// The background of the task's card
export function CardColorPicker({ value, onChange }: { value: string | null; onChange: (color: string | null) => void }) {
  const C = useColors();
  return (
    <View>
      <Label>Task color</Label>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {[null, ...Object.keys(COLUMN_COLORS)].map((name) => {
          const on = value === name;
          return (
            <Pressable
              key={name ?? "default"}
              accessibilityRole="button"
              accessibilityLabel={`${name ?? "default"} task color`}
              accessibilityState={{ selected: on }}
              onPress={() => !on && onChange(name)}
              style={{ width: 44, height: 44, borderRadius: 8, backgroundColor: cardTint(name, C.bg) ?? C.bg, borderWidth: on ? 3 : 1, borderColor: on ? C.blue : C.line }}
            />
          );
        })}
      </View>
    </View>
  );
}

export function CoverPicker({ task, onChange }: { task: Cover; onChange: (patch: Partial<Cover>) => void }) {
  const C = useColors();
  return (
    <View>
      <Label>Cover</Label>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {Object.entries(LABEL_COLORS).map(([name, [bg]]) => {
          const on = task.cover_color === name;
          return (
            <Pressable
              key={name}
              accessibilityRole="button"
              accessibilityLabel={`${name} cover`}
              accessibilityState={{ selected: on }}
              onPress={() => onChange({ cover_color: name, cover_path: null })}
              style={{ width: 44, height: 44, borderRadius: 8, backgroundColor: bg, borderWidth: on ? 3 : 1, borderColor: on ? C.blue : C.line }}
            />
          );
        })}
      </View>
      {task.cover_path || task.cover_color ? (
        <TapText style={{ color: C.muted, marginTop: 6 }} onPress={() => onChange({ cover_color: null, cover_path: null })}>
          Remove cover
        </TapText>
      ) : (
        <Text style={{ color: C.muted, fontSize: 12, marginTop: 6 }}>A color, or an image from the attachments.</Text>
      )}
    </View>
  );
}

type Picked = { uri: string; name: string; type: string; size: number };

// `reload` reads the list again; the screen also does so whenever the task changes, which adding or deleting a file does
export function Attachments({ task, files, reload, canManage, readOnly, onCover }: { task: Task; files: TaskAttachment[]; reload: () => void; canManage: boolean; readOnly: boolean; onCover: (path: string | null) => void }) {
  const C = useColors();
  const { me, profiles, plan } = useChat();
  const [uploading, setUploading] = useState("");

  const upload = async (list: Picked[]) => {
    const failed: string[] = [];
    for (const f of list) {
      setUploading(f.name);
      const problem = await uploadOne(f).catch((e: Error) => `${f.name} couldn't be uploaded: ${e.message}`);
      if (problem) failed.push(problem);
    }
    setUploading("");
    reload();
    if (failed.length) Alert.alert("Couldn't attach everything", failed.join("\n\n"));
  };
  // Undefined once it is attached, or what went wrong
  const uploadOne = async (f: Picked): Promise<string | undefined> => {
    const tooBig = (size: number) => (size > TASK_FILE_MAX ? `${f.name} is too large. Files on a task can be up to ${fmtBytes(TASK_FILE_MAX)}.` : undefined);
    if (tooBig(f.size)) return tooBig(f.size);
    const data = await readFile(f.uri);
    if (tooBig(data.byteLength)) return tooBig(data.byteLength);
    const path = `${task.project_id}/${task.id}/${randomUUID()}/${storageName(f.name)}`;
    const up = await supabase.storage.from(TASK_FILES).upload(path, data, { contentType: f.type });
    // Within the file size limit, so a refusal is the workspace's storage (Storage passes on only the code)
    if (up.error && /storage_full|code: 22023|row-level security|policy/i.test(up.error.message))
      return `${f.name} couldn't be uploaded: this workspace has used all of its file storage, or you can't add files to this project.${showsPlans && plan?.id === "free" ? " Pro has more storage, and the workspace owner can upgrade in the web app." : ""}`;
    if (up.error) return `${f.name} couldn't be uploaded: ${friendlyError(up.error)}`;
    const { error } = await supabase.from("task_attachments").insert({ task_id: task.id, name: f.name.slice(0, 255), path });
    if (!error) return;
    await supabase.storage.from(TASK_FILES).remove([path]);
    return `${f.name} couldn't be attached: ${error.message}`;
  };

  const picked = (assets: { uri: string; name?: string | null; fileName?: string | null; mimeType?: string | null; size?: number; fileSize?: number }[]) =>
    upload(assets.map((a) => ({ uri: a.uri, name: a.name ?? a.fileName ?? a.uri.split("/").pop() ?? "file", type: a.mimeType ?? "application/octet-stream", size: a.size ?? a.fileSize ?? 0 })));
  const library = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images", "videos"], allowsMultipleSelection: true, quality: 0.85 });
    if (!r.canceled) picked(r.assets);
  };
  const camera = async () => {
    if (!(await ImagePicker.requestCameraPermissionsAsync()).granted) return Alert.alert("Camera access is off", "Allow it in Settings to take photos.");
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.85 });
    if (!r.canceled) picked(r.assets.map((a) => ({ ...a, fileName: "Photo.jpg" })));
  };
  const file = async () => {
    const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (!r.canceled) picked(r.assets);
  };
  // Android's Alert shows at most three buttons; a tap beside it cancels
  const attach = () =>
    Alert.alert(
      "Attach",
      undefined,
      [{ text: "File", onPress: file }, { text: "Take photo", onPress: camera }, { text: "Photo or video", onPress: library }, ...(Platform.OS === "ios" ? [{ text: "Cancel", style: "cancel" as const }] : [])],
      { cancelable: true },
    );

  const remove = (a: TaskAttachment) =>
    Alert.alert(`Delete ${a.name}?`, "This can't be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          // Through Storage first, which also frees the space; deleting the row removes whatever is left
          await supabase.storage.from(TASK_FILES).remove([a.path]);
          const { error } = await supabase.from("task_attachments").delete().eq("id", a.id);
          if (error) Alert.alert("Couldn't delete the attachment", error.message);
          reload();
        },
      },
    ]);

  if (readOnly && !files.length) return null;
  return (
    <View style={{ gap: 10 }}>
      <Label>Attachments</Label>
      {files.map((a) => (
        <View key={a.id} style={{ flexDirection: "row", gap: 12 }}>
          <Thumb a={a} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontWeight: "600" }} numberOfLines={1}>
              {a.name}
            </Text>
            <Text style={{ color: C.muted, fontSize: 12 }}>
              {fmtBytes(a.size)} · {displayName(profiles[a.uploaded_by])} · {when(a.created_at)}
            </Text>
            {!readOnly && (
              <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 18 }}>
                {canCover(a.type) && (
                  <TapText style={{ color: C.blue }} onPress={() => onCover(task.cover_path === a.path ? null : a.path)}>
                    {task.cover_path === a.path ? "Remove cover" : "Make cover"}
                  </TapText>
                )}
                {(canManage || a.uploaded_by === me.id) && (
                  <TapText style={{ color: C.red }} onPress={() => remove(a)}>
                    Delete
                  </TapText>
                )}
              </View>
            )}
          </View>
        </View>
      ))}
      {!!uploading && <Text style={{ color: C.muted }}>Uploading {uploading}…</Text>}
      {!readOnly && !uploading && <GhostButton icon="paperclip" title={`Attach files (up to ${fmtBytes(TASK_FILE_MAX)} each)`} onPress={attach} />}
    </View>
  );
}

const box = { width: 72, height: 54, borderRadius: 8, overflow: "hidden", alignItems: "center", justifyContent: "center" } as const;

function Thumb({ a }: { a: TaskAttachment }) {
  const C = useColors();
  if (canCover(a.type)) return <ImageThumb a={a} />;
  return (
    <Pressable onPress={() => openFile(a.path, a.name, TASK_FILES)} accessibilityRole="button" accessibilityLabel={`Open ${a.name}`} style={[box, { backgroundColor: C.surface }]}>
      <Icon name={a.type.startsWith("video/") ? "film" : "paperclip"} size={20} color={C.blue} />
    </Pressable>
  );
}

function ImageThumb({ a }: { a: TaskAttachment }) {
  const C = useColors();
  const [url, resign] = useSignedUrl(a.path, TASK_FILES);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`Open image ${a.name}`} style={[box, { backgroundColor: C.surface }]}>
        {!!url && <Image source={{ uri: url }} style={{ width: box.width, height: box.height }} resizeMode="cover" onError={resign} />}
      </Pressable>
      {open && !!url && <ImageViewer key={url} url={url} path={a.path} name={a.name} bucket={TASK_FILES} onError={resign} onClose={close} />}
    </>
  );
}
