import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Dimensions, Keyboard, LayoutAnimation, Platform, View, type KeyboardEvent, type StyleProp, type ViewStyle } from "react-native";

// Neither platform shrinks the app for the on-screen keyboard any more (iOS never did; Android stopped with edge-to-edge
// from Android 15), so a text box near the bottom of a screen (the composer, forms, the sign-in button) ended up under
// it. KeyboardArea makes room on both: while the keyboard is open it pads its content by the keyboard's height, so the
// screen inside shrinks to the space above it and scroll views can scroll the focused field into view. One place for
// every screen, instead of a KeyboardAvoidingView per screen.

const Height = createContext(0);

// How much of the screen the on-screen keyboard covers; 0 while it is closed
export const useKeyboardHeight = () => useContext(Height);

export function KeyboardProvider({ children }: { children: ReactNode }) {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const ios = Platform.OS === "ios";
    // iOS announces the keyboard before it moves, so the screen can resize alongside it; Android only after
    const update = (e: KeyboardEvent | null) => {
      if (ios && e?.duration) LayoutAnimation.configureNext({ duration: e.duration, update: { duration: e.duration, type: LayoutAnimation.Types.keyboard } });
      if (!e) return setHeight(0);
      // Measured from the keyboard's top edge to the bottom of the screen, so the gesture bar / home indicator under it
      // is included. A hardware keyboard's slim suggestion strip reports a show too; only a real on-screen keyboard counts.
      const covered = Dimensions.get("screen").height - e.endCoordinates.screenY;
      setHeight(e.endCoordinates.height > 120 ? Math.max(0, covered) : 0);
    };
    const show = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", update);
    // A size change (another keyboard, the emoji panel, predictive bar) on iOS
    const change = ios ? Keyboard.addListener("keyboardWillChangeFrame", update) : null;
    const hide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", (e) => {
      if (ios && e?.duration) LayoutAnimation.configureNext({ duration: e.duration, update: { duration: e.duration, type: LayoutAnimation.Types.keyboard } });
      setHeight(0);
    });
    return () => {
      show.remove();
      change?.remove();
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
