import { useState } from "react";
import { useMemo } from "react";
import { useColors, type Palette } from "@/lib/theme";
import { FlatList, Image, Modal, Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { KeyboardArea } from "@/lib/keyboard";
import { useCustomEmoji } from "@/lib/emoji";

// A compact picker; the keyboard's emoji key covers anything not listed (type it into search and tap Use)
const EMOJI = "😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 🤗 🤔 🤐 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 😴 😷 🤒 🤯 🥳 😎 🤓 😕 😟 😮 😲 😳 🥺 😢 😭 😱 😤 😡 👍 👎 👌 ✌️ 🤞 🤝 👏 🙌 🙏 💪 👀 👋 ✋ 👉 👈 ☝️ 👆 👇 ❤️ 🧡 💛 💚 💙 💜 🖤 💔 💯 ✅ ❌ ⚠️ ❓ ❗ 🔥 ✨ ⭐ 🎉 🎊 🎁 🏆 🚀 💡 📌 📎 📅 ⏰ ☕ 🍕 🍰 🍻 🌟 🌈 ☀️ 🌧️ ⚡ 💤 💬 👑 🙈 🙉 🙊 🐛 🤖 💻 📈 📉 💰".split(" ");

export default function EmojiPicker({ visible, onClose, onPick, plain }: { plain?: boolean; visible: boolean; onClose: () => void; onPick: (e: string) => void }) {
  const C = useColors();
  const s = useStyles();
  const [own, setOwn] = useState("");
  const all = useCustomEmoji();
  const custom = plain ? {} : all;
  const pick = (e: string) => {
    onPick(e);
    setOwn("");
    onClose();
  };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* A Modal is its own window: lift the sheet above the keyboard while its search box is in use */}
      <KeyboardArea>
      <Pressable style={{ flex: 1, backgroundColor: C.scrim }} onPress={onClose} />
      <View style={s.sheet}>
        <View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}>
          <TextInput style={s.input} placeholder="Or type any emoji" value={own} onChangeText={setOwn} />
          {!!own.trim() && (
            <Pressable onPress={() => pick(own.trim())} style={s.use}>
              <Text style={{ color: C.onBlue, fontWeight: "700" }}>Use</Text>
            </Pressable>
          )}
        </View>
        <FlatList
          ListHeaderComponent={
            Object.keys(custom).length ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12, paddingVertical: 6 }}>
                {Object.entries(custom).map(([name, url]) => (
                  <Pressable key={name} onPress={() => pick(`:${name}:`)} accessibilityRole="button" accessibilityLabel={name}>
                    <Image source={{ uri: url }} style={{ width: 30, height: 30 }} />
                  </Pressable>
                ))}
              </View>
            ) : undefined
          }
          data={EMOJI}
          numColumns={8}
          keyExtractor={(e) => e}
          renderItem={({ item }) => (
            <Pressable onPress={() => pick(item)} style={s.cell}>
              <Text style={{ fontSize: 26 }}>{item}</Text>
            </Pressable>
          )}
        />
      </View>
      </KeyboardArea>
    </Modal>
  );
}

const makeStyles = (C: Palette) => StyleSheet.create({
  sheet: { backgroundColor: C.bg, height: 360, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 12 },
  input: { flex: 1, borderWidth: 1, borderColor: C.lineStrong, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  use: { backgroundColor: C.blue, borderRadius: 8, paddingHorizontal: 14, justifyContent: "center" },
  cell: { flex: 1, alignItems: "center", paddingVertical: 6 },
});
const useStyles = () => {
  const C = useColors();
  return useMemo(() => makeStyles(C), [C]);
};
