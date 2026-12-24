import { useEffect, useState } from "react";
import { Image, Pressable, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { supabase } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { friendlyError } from "@/lib/errors";
import { Button, GhostButton, Label, Segmented, useField, useColors } from "./ui";

type Found = { id: string; name: string; logo_url: string | null; member_count: number };

// Port of Onboarding (src/components/chat/Company.tsx): create a company, join with an invite, or (super admins) find one by handle
export function WorkspaceForm({ onDone }: { onDone?: () => void }) {
  const C = useColors();
  const field = useField();
  const { reload, superAdmin, enterCompany } = useChat();
  const [tab, setTab] = useState<"create" | "invite" | "find">("create");
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [token, setToken] = useState("");
  const [found, setFound] = useState<Found | null | undefined>();
  const [requests, setRequests] = useState<{ company_id: string; status: string }[]>([]);
  const [error, setError] = useState("");
  // While a create or join is on its way the button says so and can't send it twice
  const [busy, setBusy] = useState(false);
  // An error belongs to what was tried: switching tabs or editing a field clears it
  const edit = <T,>(setter: (v: T) => void) => (v: T) => {
    setError("");
    setter(v);
  };

  useEffect(() => {
    if (!superAdmin) return;
    supabase.from("join_requests").select("company_id,status").then(({ data }) => setRequests(data ?? []));
  }, [superAdmin]);

  // create_company and accept_invite answer with the company's id: open it on this device (the app remounts in it)
  const run = async (p: () => PromiseLike<{ data: unknown; error: { message: string; code?: string; details?: string } | null }>) => {
    if (busy) return;
    setError("");
    setBusy(true);
    const { data, error } = await p();
    if (error) {
      setBusy(false);
      return setError(friendlyError(error));
    }
    if (typeof data !== "string" || !(await enterCompany(data))) await reload();
    setBusy(false);
    onDone?.();
  };

  return (
    <View style={{ gap: 12 }}>
      <Segmented
        // Finding companies by handle is for super admins only
        tabs={[
          ["create", "Create"],
          ["invite", "Invite"],
          ...(superAdmin ? [["find", "Find"] as ["find", string]] : []),
        ]}
        value={tab}
        onChange={edit(setTab)}
      />
      {tab === "create" && (
        <>
          <Label>Company name</Label>
          <TextInput
            style={field}
            placeholder="e.g. Acme Inc."
            value={name}
            onChangeText={(v) => {
              setError("");
              setName(v);
              setHandle(v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 39));
            }}
          />
          <Label>Company handle</Label>
          <TextInput style={field} autoCapitalize="none" value={handle} onChangeText={edit((v: string) => setHandle(v.toLowerCase()))} />
          <Text style={{ color: C.muted, fontSize: 12 }}>Lowercase letters, numbers and dashes. Teammates use it to find you.</Text>
          <Button title={busy ? "Creating…" : "Create company"} disabled={busy || !name.trim() || !/^[a-z0-9][a-z0-9-]{1,38}$/.test(handle)} onPress={() => run(() => supabase.rpc("create_company", { p_name: name, p_handle: handle }))} />
        </>
      )}
      {tab === "invite" && (
        <>
          <Label>Invite link or code</Label>
          <TextInput style={field} autoCapitalize="none" placeholder="https://…/?invite=…" value={token} onChangeText={edit(setToken)} />
          <Button title={busy ? "Joining…" : "Join company"} disabled={busy || !token.trim()} onPress={() => run(() => supabase.rpc("accept_invite", { p_token: token.trim().split("invite=").pop() }))} />
        </>
      )}
      {tab === "find" && superAdmin && (
        <>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <TextInput style={[field, { flex: 1 }]} autoCapitalize="none" placeholder="Company handle, e.g. acme" value={handle} onChangeText={edit(setHandle)} />
            <GhostButton
              title="Search"
              onPress={async () => {
                setError("");
                const { data, error } = await supabase.rpc("find_company", { p_handle: handle });
                if (error) return setError(friendlyError(error));
                setFound(data?.[0] ?? null);
              }}
            />
          </View>
          {found === null && <Text style={{ color: C.muted }}>No company with that handle accepts join requests.</Text>}
          {found && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 12 }}>
              {found.logo_url && <Image source={{ uri: found.logo_url }} style={{ width: 36, height: 36, borderRadius: 8 }} />}
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: "700" }}>{found.name}</Text>
                <Text style={{ color: C.muted, fontSize: 12 }}>{found.member_count} members</Text>
              </View>
              <Pressable
                onPress={async () => {
                  setError("");
                  const { error } = await supabase.rpc("request_join", { p_company: found.id });
                  setError(friendlyError(error));
                  if (!error) setRequests((r) => [...r.filter((x) => x.company_id !== found.id), { company_id: found.id, status: "pending" }]);
                }}
                style={{ backgroundColor: C.blue, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 }}
              >
                <Text style={{ color: C.onBlue, fontWeight: "700" }}>Request to join</Text>
              </Pressable>
            </View>
          )}
          {requests.some((r) => r.status === "pending") && (
            <Text style={{ color: C.muted }}>{requests.filter((r) => r.status === "pending").length} join request(s) waiting for an admin to approve.</Text>
          )}
        </>
      )}
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
    </View>
  );
}
