import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { View, type ColorValue, type StyleProp, type TextStyle } from "react-native";
import { Text } from "@/components/Text";
import { useColors } from "@/lib/theme";

// Single-color stroke icons (Feather, the set the web's Lucide-style icons come from). Tinted by `color`, never multicolor emoji.
const extra = { hand: "hand-back-right-outline", bug: "bug-outline", pin: "pin-outline", equal: "equal" } as const;
export type IconName = keyof typeof Feather.glyphMap | keyof typeof extra;
type IconColor = string | Exclude<ColorValue, string | number | null>;

export function Icon({ name, size = 18, color: tint, style }: { name: IconName; size?: number; color?: IconColor; style?: StyleProp<TextStyle> }) {
  const C = useColors();
  const color = tint ?? C.muted;
  // Decorative: the glyph is a private-use character, which screen readers read out as a blank ", " before the label
  const a11y = { accessible: false, importantForAccessibility: "no" as const, accessibilityElementsHidden: true };
  if (name in extra) return <MaterialCommunityIcons name={extra[name as keyof typeof extra]} size={size} color={color} style={style} {...a11y} />;
  return <Feather name={name as keyof typeof Feather.glyphMap} size={size} color={color} style={style} {...a11y} />;
}

// Header title for a channel: lock/hash icon + name (DMs have no icon)
export function ChannelTitle({ kind, text, color }: { kind: string; text: string; color: IconColor }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
      {kind !== "dm" && <Icon name={channelIcon(kind)} size={16} color={color} />}
      <Text style={{ color, fontSize: 17, fontWeight: "600", flexShrink: 1 }} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

export const channelIcon = (kind: string): IconName => (kind === "private" ? "lock" : kind === "dm" ? "at-sign" : "hash");
