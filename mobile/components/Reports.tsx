import { useCallback, useEffect, useState } from "react";
import { Alert, Switch, View } from "react-native";
import { Text } from "@/components/Text";
import { supabase } from "@/lib/supabase";
import { friendlyError } from "@/lib/errors";
import { dayLabel, timeOf } from "@/lib/format";
import { REPORT_REASONS, type ReportReason } from "@/lib/safety";
import { GhostButton, useColors } from "./ui";

type Report = {
  id: string;
  company_name: string;
  reported_name: string;
  reporter_name: string | null;
  message_body: string | null;
  message_files: number;
  message_deleted: boolean;
  reason: ReportReason;
  details: string;
  created_at: string;
  resolved_at: string | null;
};
const reasonLabel = Object.fromEntries(REPORT_REASONS) as Record<ReportReason, string>;

// One company's reports (Admin), or without companyId every company's (Super admin)
export default function Reports({ companyId, notify }: { companyId?: string; notify: (text: string, error?: boolean) => void }) {
  const C = useColors();
  const [rows, setRows] = useState<Report[] | null>(null);
  const [showDone, setShowDone] = useState(false);
  const load = useCallback(
    () => supabase.rpc("list_reports", { p_company: companyId ?? null }).then(({ data, error }) => (error ? (setRows([]), notify(friendlyError(error), true)) : setRows((data as Report[]) ?? []))),
    [companyId, notify],
  );
  useEffect(() => {
    load();
  }, [load]);

  const resolve = async (r: Report, remove: boolean) => {
    const { error } = await supabase.rpc("resolve_report", { p_id: r.id, p_remove: remove });
    notify(error ? friendlyError(error) : remove ? "Message deleted and report closed" : "Report closed", !!error);
    if (!error) load();
  };
  const remove = (r: Report) =>
    Alert.alert("Delete message?", `This deletes the message from ${r.reported_name} for everyone. It can't be undone.`, [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => resolve(r, true) },
    ]);

  const shown = rows?.filter((r) => showDone || !r.resolved_at);
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Switch value={showDone} onValueChange={setShowDone} />
        <Text>Show closed reports</Text>
      </View>
      {shown?.length === 0 && <Text style={{ color: C.muted }}>No open reports.</Text>}
      {shown?.map((r) => (
        <View key={r.id} style={{ borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 12, gap: 6, opacity: r.resolved_at ? 0.6 : 1 }}>
          <Text style={{ fontWeight: "800" }}>{reasonLabel[r.reason]}</Text>
          <Text style={{ color: C.muted, fontSize: 12 }}>
            {r.reported_name}, reported by {r.reporter_name ?? "a deleted account"}
            {companyId ? "" : ` · ${r.company_name}`} · {dayLabel(r.created_at)} {timeOf(r.created_at)}
          </Text>
          {r.message_body !== null && (
            <Text style={{ backgroundColor: C.surface, borderRadius: 8, padding: 10, overflow: "hidden" }}>
              {r.message_body || "No text"}
              {r.message_files > 0 ? ` (${r.message_files} ${r.message_files === 1 ? "file" : "files"})` : ""}
            </Text>
          )}
          {!!r.details && <Text>“{r.details}”</Text>}
          {!r.resolved_at && (
            <>
              {r.message_body !== null && !r.message_deleted && <GhostButton title="Delete message" danger onPress={() => remove(r)} />}
              <GhostButton title="Close report" onPress={() => resolve(r, false)} />
            </>
          )}
        </View>
      ))}
    </View>
  );
}
