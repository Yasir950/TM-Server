import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Dimensions, Keyboard, Platform, View, type StyleProp, type ViewStyle } from "react-native";

// Android 15+ draws apps edge to edge and no longer shrinks the window for the on-screen keyboard, so every text box near
// the bottom of a screen (the composer, forms, the sign-in button) ended up under it. KeyboardArea brings the old
// behaviour back: while the keyboard is open it pads its content by the keyboard's height, so the screen inside shrinks to
// the space above it and scroll views can scroll the focused field into view. iOS is untouched (it keeps
// KeyboardAvoidingView where a screen needs it).

const Height = createContext(0);

// How much of the screen the on-screen keyboard covers, in dp; 0 while it is closed (and always on iOS)
export const useKeyboardHeight = () => useContext(Height);

export function KeyboardProvider({ children }: { children: ReactNode }) {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const show = Keyboard.addListener("keyboardDidShow", (e) => {
      // Measured from the keyboard's top edge to the bottom of the screen, so the navigation bar under it is included.
      // A hardware keyboard's slim suggestion strip reports a show too; only a real on-screen keyboard counts.
      const covered = Dimensions.get("screen").height - e.endCoordinates.screenY;
      setHeight(e.endCoordinates.height > 120 ? Math.max(0, covered) : 0);
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return <Height.Provider value={height}>{children}</Height.Provider>;
}

// The app's root uses it, and so does each Modal with a text box (a Modal is its own window, outside the root's padding)
export function KeyboardArea({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const height = useKeyboardHeight();
  return <View style={[{ flex: 1 }, style, height > 0 && { paddingBottom: height }]}>{children}</View>;
}
