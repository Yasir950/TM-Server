import { createContext, forwardRef, useContext, type ComponentRef } from "react";
import { useColors } from "@/lib/theme";
import { Platform, StyleSheet, Text as RNText, TextInput as RNTextInput, type TextInputProps, type TextProps, type TextStyle } from "react-native";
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

// Named faces for places that take a fontFamily directly (navigation headers, tab labels, badges)
export const FONT = {
  regular: "Inter_400Regular",
  medium: "Inter_500Medium",
  semibold: "Inter_600SemiBold",
  bold: "Inter_700Bold",
} as const;

// "monospace" only exists on Android; iOS needs a real family name or it warns and falls back to the system font
export const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

// Text still grows with the phone's text-size setting, but stops before fixed rows, badges and chips break apart
export const MAX_FONT_SCALE = 1.4;

const WEIGHTS: Record<string, string> = {
  "100": "400Regular", "200": "400Regular", "300": "400Regular", "400": "400Regular", normal: "400Regular",
  "500": "500Medium", "600": "600SemiBold", "700": "700Bold", bold: "700Bold", "800": "800ExtraBold", "900": "800ExtraBold",
};

// Android ignores fontWeight on custom fonts, so each weight maps to its own Inter file.
// A style that sets its own fontFamily (monospace code) is left alone.
type Face = { fontWeight?: TextStyle["fontWeight"]; fontStyle?: TextStyle["fontStyle"]; fontFamily?: string; color?: TextStyle["color"] };
export function interFont(style?: Face): TextStyle {
  if (style?.fontFamily) return {};
  const weight = WEIGHTS[String(style?.fontWeight ?? "400")] ?? "400Regular";
  return { fontFamily: `Inter_${weight}${style?.fontStyle === "italic" ? "_Italic" : ""}`, fontWeight: "normal", fontStyle: "normal" };
}

// Nested Text inherits its parent's weight and slant, as plain React Native text does
const Parent = createContext<Face>({});

export const Text = forwardRef<ComponentRef<typeof RNText>, TextProps>(function Text({ style, children, maxFontSizeMultiplier = MAX_FONT_SCALE, ...props }, ref) {
  const parent = useContext(Parent);
  const C = useColors();
  const own = StyleSheet.flatten(style) ?? {};
  // Text with no color of its own is the theme's ink (the platform default is black, unreadable on dark); nested text inherits its parent's
  const color = own.color ?? parent.color ?? C.text;
  const face: Face = {
    color,
    fontWeight: own.fontWeight ?? parent.fontWeight,
    fontStyle: own.fontStyle ?? parent.fontStyle,
    fontFamily: own.fontFamily ?? parent.fontFamily,
  };
  return (
    <RNText ref={ref} maxFontSizeMultiplier={maxFontSizeMultiplier} {...props} style={[{ color }, style, interFont(face)]}>
      <Parent.Provider value={face}>{children}</Parent.Provider>
    </RNText>
  );
});

// Placeholders in the muted grey (web zinc-400: 4.8:1 on white, 5.8:1 on the dark card); the platform default hint color is too faint (near invisible on Android)

export const TextInput = forwardRef<ComponentRef<typeof RNTextInput>, TextInputProps>(function TextInput({ style, placeholderTextColor, maxFontSizeMultiplier = MAX_FONT_SCALE, ...props }, ref) {
  const C = useColors();
  return <RNTextInput ref={ref} {...props} maxFontSizeMultiplier={maxFontSizeMultiplier} placeholderTextColor={placeholderTextColor ?? C.faint} selectionColor={C.blue} keyboardAppearance={C.dark ? "dark" : "light"} style={[{ color: C.text }, style, interFont(StyleSheet.flatten(style) ?? undefined)]} />;
});

export type { TextProps, TextInputProps };
