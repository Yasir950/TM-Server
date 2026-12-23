import { useEffect, useMemo, useState } from "react";
import { Image, Pressable, StyleSheet, View, type PressableProps, type TextStyle } from "react-native";
import { Text } from "@/components/Text";
import { displayName, inDnd, type Profile } from "@/lib/supabase";
import { Icon, type IconName } from "@/components/Icon";
import { makeField, useColors, useField, type Palette } from "@/lib/theme";

export { makeField, useColors, useField };

// Avatar backgrounds: the brand blues plus a few darker companions, all readable under white initials (same as the web)
const COLORS = ["#0563ce", "#0b105f", "#1008d9", "#0a84c6", "#3b5bdb", "#0e7490"];
const colorFor = (id: string) => COLORS[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % COLORS.length];

// Re-renders when this person's status or Do-not-disturb runs out, so the UI doesn't keep showing a lapsed one
// (inDnd and activeStatus are only evaluated when something renders)
export function useExpiry(p?: Profile) {
  const [, tick] = useState(0);
  const status = p?.status_expires_at;
  const dnd = p?.dnd_until;
  useEffect(() => {
    const waits = [status, dnd].map((t) => (t ? Date.parse(t) - Date.now() : NaN)).filter((ms) => ms > 0);
    if (!waits.length) return;
    // setTimeout can't wait longer than about 24 days
    const t = setTimeout(() => tick((n) => n + 1), Math.min(Math.min(...waits) + 250, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [status, dnd]);
}

export function Avatar({ p, size = 36, online }: { p?: Profile; size?: number; online?: boolean }) {
  const r = size * 0.22;
  const C = useColors();
  const s = useS();
  useExpiry(p);
  // Do-not-disturb is shown to others too: a moon in place of the presence dot
  const paused = online !== undefined && inDnd(p);
  return (
    <View style={{ width: size, height: size }}>
      {p?.avatar_url ? (
        <Image source={{ uri: p.avatar_url }} style={{ width: size, height: size, borderRadius: r }} />
      ) : (
        <View style={{ width: size, height: size, borderRadius: r, backgroundColor: colorFor(p?.id ?? "?"), alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: size * 0.42 }}>{displayName(p).charAt(0).toUpperCase()}</Text>
        </View>
      )}
      {paused ? (
        <View accessible accessibilityLabel="Notifications paused" style={s.moon}>
          <Icon name="moon" size={9} color={C.muted} />
        </View>
      ) : (
        online !== undefined && <View style={[s.dot, { backgroundColor: online ? C.green : C.faint }]} />
      )}
    </View>
  );
}

export function Button({ title, disabled, ...rest }: PressableProps & { title: string }) {
  const s = useS();
  return (
    <Pressable {...rest} disabled={disabled} style={({ pressed }) => [s.btn, (pressed || disabled) && { opacity: 0.6 }]}>
      <Text style={s.btnText}>{title}</Text>
    </Pressable>
  );
}

export function Badge({ n }: { n: number }) {
  const s = useS();
  return n ? (
    <View style={s.badge}>
      <Text style={s.badgeText}>{n > 99 ? "99+" : n}</Text>
    </View>
  ) : null;
}

// Pill-style tab switcher
export function Segmented<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (v: T) => void }) {
  const C = useColors();
  const s = useS();
  return (
    <View style={s.seg}>
      {tabs.map(([k, label]) => (
        <Pressable key={k} onPress={() => onChange(k)} style={[s.segItem, value === k && s.segOn]}>
          <Text style={{ color: value === k ? C.blue : C.muted, fontWeight: "600", fontSize: 13 }} numberOfLines={1}>
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

export const GhostButton = ({ title, onPress, danger, icon }: { title: string; onPress: () => void; danger?: boolean; icon?: IconName }) => {
  const C = useColors();
  const s = useS();
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [s.ghost, pressed && { backgroundColor: C.surface }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {icon && <Icon name={icon} size={16} color={danger ? C.red : C.text} />}
        {!!title && <Text style={{ color: danger ? C.red : C.text, fontWeight: "600" }}>{title}</Text>}
      </View>
    </Pressable>
  );
};

// A small text action ("Edit", "Delete", "Copy", "✕"): the words stay small, the touch area grows to about 44pt.
// `label` is what a screen reader says when the visible text is a symbol.
export const TapText = ({ children, onPress, style, label }: { children: React.ReactNode; onPress: () => void; style?: TextStyle; label?: string }) => (
  <Pressable onPress={onPress} hitSlop={{ top: 16, bottom: 16, left: 12, right: 12 }} accessibilityRole="button" accessibilityLabel={label}>
    <Text style={style}>{children}</Text>
  </Pressable>
);

export const Empty = ({ icon, text }: { icon: IconName; text: string }) => {
  const C = useColors();
  return (
    <View style={{ alignItems: "center", padding: 32, gap: 8 }}>
      <Icon name={icon} size={32} color={C.faint} />
      <Text style={{ color: C.muted, textAlign: "center" }}>{text}</Text>
    </View>
  );
};

export const Label = ({ children }: { children: React.ReactNode }) => <Text style={useS().label}>{children}</Text>;

const makeStyles = (C: Palette) =>
  StyleSheet.create({
    seg: { flexDirection: "row", backgroundColor: C.surface, borderRadius: 10, padding: 3, margin: 12 },
    segItem: { flex: 1, alignItems: "center", paddingVertical: 7, borderRadius: 8 },
    segOn: { backgroundColor: C.bg },
    ghost: { borderWidth: 1, borderColor: C.lineStrong, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10, alignItems: "center" },
    label: { fontWeight: "700", color: C.muted, fontSize: 13, marginBottom: 6 },
    moon: { position: "absolute", right: -3, bottom: -3, width: 14, height: 14, borderRadius: 7, backgroundColor: C.ring, alignItems: "center", justifyContent: "center" },
    dot: { position: "absolute", right: -2, bottom: -2, width: 11, height: 11, borderRadius: 6, borderWidth: 2, borderColor: C.ring },
    btn: { backgroundColor: C.blue, borderRadius: 8, paddingVertical: 13, alignItems: "center" },
    btnText: { color: C.onBlue, fontWeight: "700", fontSize: 16 },
    badge: { minWidth: 20, height: 20, borderRadius: 10, backgroundColor: C.redFill, paddingHorizontal: 6, alignItems: "center", justifyContent: "center" },
    badgeText: { color: "#ffffff", fontSize: 12, fontWeight: "700" },
  });
const useS = () => {
  const C = useColors();
  return useMemo(() => makeStyles(C), [C]);
};

export type Notice = { text: string; error?: boolean } | null;

// Feedback that floats over the screen, so it is seen wherever a long page is scrolled; it fades after a while
// (errors stay longer) and a tap dismisses it. Errors are red, successes are not.
export function Toast({ notice, onDone }: { notice: Notice; onDone: () => void }) {
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(onDone, notice.error ? 10_000 : 5000);
    return () => clearTimeout(t);
  }, [notice, onDone]);
  const C = useColors();
  if (!notice) return null;
  return (
    <Pressable
      onPress={onDone}
      accessibilityRole={notice.error ? "alert" : undefined}
      accessibilityLiveRegion="polite"
      style={{ position: "absolute", left: 16, right: 16, bottom: 24, backgroundColor: notice.error ? C.redBg : C.blueLight, borderColor: notice.error ? C.redLine : C.blueLight, borderWidth: 1, borderRadius: 12, padding: 12, elevation: 4 }}
    >
      <Text style={{ color: notice.error ? C.redText : C.blue }}>{notice.text}</Text>
    </Pressable>
  );
}
