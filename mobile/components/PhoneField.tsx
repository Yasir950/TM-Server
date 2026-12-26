import { useState } from "react";
import { FlatList, Modal, Pressable, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { KeyboardArea } from "@/lib/keyboard";
import { COUNTRIES, joinPhone, phonePattern, splitPhone, type CountryCode } from "@/lib/phone";
import { Icon } from "./Icon";
import { useColors, useField } from "./ui";

// Port of src/components/chat/PhoneField.tsx: a country code picker beside the number. `value` is the whole number
// (+442079460000); check it with phoneError on save.
export default function PhoneField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const C = useColors();
  const field = useField();
  const [parts, setParts] = useState(() => splitPhone(value));
  const [seen, setSeen] = useState(value);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Changed from outside (another admin's save): take it in. Our own edits set `seen` first, so typing isn't reformatted.
  if (value !== seen) {
    setSeen(value);
    setParts(splitPhone(value));
  }
  const edit = (country: CountryCode | "", text: string) => {
    const next = joinPhone(country, text);
    setParts({ country, text });
    setSeen(next);
    onChange(next);
  };
  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const dial = COUNTRIES.find((c) => c.code === parts.country)?.dial;
  const q = query.trim().toLowerCase();
  const found = q ? COUNTRIES.filter((c) => c.name.toLowerCase().includes(q) || c.dial.startsWith(q.startsWith("+") ? q : `+${q}`) || c.code.toLowerCase() === q) : COUNTRIES;

  return (
    <View style={{ flexDirection: "row", gap: 8 }}>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel="Phone country code" accessibilityValue={{ text: dial ?? "Not chosen" }} style={[field, { flexDirection: "row", alignItems: "center", gap: 6 }]}>
        <Text style={{ color: dial ? C.text : C.muted }}>{dial ? `${parts.country} ${dial}` : "Code"}</Text>
        <Icon name="chevron-down" size={14} />
      </Pressable>
      <TextInput
        style={[field, { flex: 1 }]}
        value={parts.text}
        onChangeText={(t) => edit(parts.country, t.replace(/[^\d\s()+.-]/g, ""))}
        // A whole number pasted or autofilled with its +code moves the code into the picker
        onBlur={() => {
          const tidy = splitPhone(seen);
          // Countries sharing a code (GB/GG): keep the one that was picked
          const shared = COUNTRIES.find((c) => c.code === tidy.country)?.dial === dial;
          if (seen && tidy.country) setParts(shared ? { ...tidy, country: parts.country } : tidy);
        }}
        placeholder={phonePattern(parts.country)}
        accessibilityLabel="Phone number"
        keyboardType="phone-pad"
        autoComplete="tel"
      />
      <Modal visible={open} transparent animationType="slide" onRequestClose={close}>
        <KeyboardArea>
          <Pressable style={{ flex: 1, backgroundColor: C.scrim }} onPress={close} />
          <View style={{ backgroundColor: C.bg, borderTopLeftRadius: 16, borderTopRightRadius: 16, height: "70%", padding: 12 }}>
            <TextInput style={field} value={query} onChangeText={setQuery} placeholder="Search country or code" autoCorrect={false} />
            <FlatList
              data={found}
              keyExtractor={(c) => c.code}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item: c }) => (
                <Pressable
                  onPress={() => {
                    // A number typed with another country's code keeps only its local part
                    edit(c.code, parts.text.trim().startsWith("+") ? splitPhone(parts.text).text.replace(/^\+/, "") : parts.text);
                    close();
                  }}
                  style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 8, paddingVertical: 14 }, pressed && { backgroundColor: C.surface }]}
                >
                  <Text style={{ flex: 1, fontSize: 16, fontWeight: c.code === parts.country ? "800" : "400" }}>{c.name}</Text>
                  <Text style={{ color: C.muted }}>{c.dial}</Text>
                </Pressable>
              )}
              ListEmptyComponent={<Text style={{ color: C.muted, padding: 12 }}>No country found</Text>}
            />
          </View>
        </KeyboardArea>
      </Modal>
    </View>
  );
}
