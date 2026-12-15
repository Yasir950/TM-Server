import { createContext, forwardRef, useContext } from "react";
import { StyleSheet, Text as RNText, TextInput as RNTextInput, type TextInputProps, type TextProps, type TextStyle } from "react-native";
import {
  Inter_400Regular,
  Inter_400Regular_Italic,
  Inter_500Medium,
  Inter_500Medium_Italic,
  Inter_600SemiBold,
  Inter_600SemiBold_Italic,
  Inter_700Bold,
  Inter_700Bold_Italic,
  Inter_800ExtraBold,
  Inter_800ExtraBold_Italic,
} from "@expo-google-fonts/inter";

// Inter is the brand typeface (docs/04_Brand_Guidelines). Loaded once in app/_layout.tsx.
export const INTER_FONTS = {
  Inter_400Regular,
  Inter_400Regular_Italic,
  Inter_500Medium,
  Inter_500Medium_Italic,
  Inter_600SemiBold,
  Inter_600SemiBold_Italic,
  Inter_700Bold,
  Inter_700Bold_Italic,
  Inter_800ExtraBold,
  Inter_800ExtraBold_Italic,
};

const WEIGHTS: Record<string, string> = {
  "100": "400Regular", "200": "400Regular", "300": "400Regular", "400": "400Regular", normal: "400Regular",
  "500": "500Medium", "600": "600SemiBold", "700": "700Bold", bold: "700Bold", "800": "800ExtraBold", "900": "800ExtraBold",
};

// Android ignores fontWeight on custom fonts, so each weight maps to its own Inter file.
// A style that sets its own fontFamily (monospace code) is left alone.
type Face = { fontWeight?: TextStyle["fontWeight"]; fontStyle?: TextStyle["fontStyle"]; fontFamily?: string };
export function interFont(style?: Face): TextStyle {
  if (style?.fontFamily) return {};
  const weight = WEIGHTS[String(style?.fontWeight ?? "400")] ?? "400Regular";
  return { fontFamily: `Inter_${weight}${style?.fontStyle === "italic" ? "_Italic" : ""}`, fontWeight: "normal", fontStyle: "normal" };
}

// Nested Text inherits its parent's weight and slant, as plain React Native text does
const Parent = createContext<Face>({});

export const Text = forwardRef<RNText, TextProps>(function Text({ style, children, ...props }, ref) {
  const parent = useContext(Parent);
  const own = StyleSheet.flatten(style) ?? {};
  const face: Face = {
    fontWeight: own.fontWeight ?? parent.fontWeight,
    fontStyle: own.fontStyle ?? parent.fontStyle,
    fontFamily: own.fontFamily ?? parent.fontFamily,
  };
  return (
    <RNText ref={ref} {...props} style={[style, interFont(face)]}>
      <Parent.Provider value={face}>{children}</Parent.Provider>
    </RNText>
  );
});

// Placeholders in a muted Ink that reads on white; the platform default hint color is too faint (near invisible on Android)
export const PLACEHOLDER = "#7a8499";

export const TextInput = forwardRef<RNTextInput, TextInputProps>(function TextInput({ style, placeholderTextColor = PLACEHOLDER, ...props }, ref) {
  return <RNTextInput ref={ref} {...props} placeholderTextColor={placeholderTextColor} style={[{ color: "#17223d" }, style, interFont(StyleSheet.flatten(style))]} />;
});

export type { TextProps, TextInputProps };
