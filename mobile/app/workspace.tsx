import { ScrollView } from "react-native";
import { router } from "expo-router";
import { WorkspaceForm } from "@/components/WorkspaceForm";
import { useColors } from "@/components/ui";

export default function Workspace() {
  const C = useColors();
  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
      <WorkspaceForm onDone={() => router.back()} />
    </ScrollView>
  );
}
