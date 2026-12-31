import { Modal, Platform, Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardArea, useKeyboardHeight } from "@/lib/keyboard";
import { useColors } from "./ui";

// Android: a Modal covers the area behind the system's bars only when asked, and the screen showed below the sheet
// otherwise. For every transparent Modal.
export const COVER_SCREEN = { transparent: true, statusBarTranslucent: true, navigationBarTranslucent: true } as const;

// The room a sheet leaves for Android's navigation bar. On iOS the sheets' own bottom padding clears the home indicator.
export const useBarBelow = () => {
  const { bottom } = useSafeAreaInsets();
  return Platform.OS === "android" ? bottom : 0;
};

// A bottom sheet; a tap above it closes it. `keyboard` for one with a text box: a Modal is its own window, so the sheet
// has to be lifted above the keyboard itself.
export default function Sheet({ visible = true, onClose, style, keyboard, children }: { visible?: boolean; onClose: () => void; style?: StyleProp<ViewStyle>; keyboard?: boolean; children: React.ReactNode }) {
  const C = useColors();
  const bar = useBarBelow();
  const lifted = useKeyboardHeight() > 0 && keyboard;
  const Area = keyboard ? KeyboardArea : View;
  return (
    <Modal visible={visible} {...COVER_SCREEN} animationType="slide" onRequestClose={onClose}>
      <Area style={{ flex: 1 }}>
        <Pressable accessibilityLabel="Close" style={{ flex: 1, backgroundColor: C.scrim }} onPress={onClose} />
        {/* Over the end of the dimmed area, which then shows behind the rounded corners */}
        <View style={[{ marginTop: -16, backgroundColor: C.bg, borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingBottom: 30 }, style]}>{children}</View>
        {/* Below the sheet rather than its padding, so sheets with a set height keep their room */}
        {!lifted && bar > 0 && <View style={{ height: bar + 1, marginTop: -1, backgroundColor: C.bg }} />}
      </Area>
    </Modal>
  );
}
