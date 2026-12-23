import { Component, type ReactNode } from "react";
import { View } from "react-native";
import { Text } from "@/components/Text";
import { useColors } from "./ui";

const Failed = () => {
  const C = useColors();
  return <Text style={{ color: C.muted, fontStyle: "italic" }}>This message couldn't be displayed.</Text>;
};

// One message that fails to render shows a placeholder instead of taking the whole conversation (and the app) down
// with it. Keyed by message id at the call site, so an edit that fixes the row gets a fresh try.
export default class RowBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn("A message couldn't be displayed", error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <View style={{ paddingHorizontal: 14, paddingVertical: 8 }}>
        <Failed />
      </View>
    );
  }
}
