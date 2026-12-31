import { Fragment, useMemo, type ReactElement, type ReactNode } from "react";
import { useColors, type Palette } from "@/lib/theme";
import { router } from "expo-router";
import { Image, Linking, StyleSheet, View } from "react-native";
import { useCustomEmoji } from "@/lib/emoji";
import { Text, MONO } from "@/components/Text";
import { useChat } from "@/lib/store";
import { displayName, type Profile } from "@/lib/supabase";

// Native rendering of Slack-style mrkdwn, same rules as src/lib/format.ts renderBody:
// *bold* _italic_ ~strike~ `code` ```block``` > quote, - / 1. lists, [text](url), bare links, @mentions, #channels
export default function Body({ text }: { text: string }) {
  const s = useStyles();
  const C = useColors();
  const st = useMemo(() => makeInline(C), [C]);
  const { profiles, channels } = useChat();
  const users = new Map(Object.values(profiles).map((p) => [p.username.toLowerCase(), p]));
  const chans = new Set(Object.values(channels).map((c) => (c.name ?? "").toLowerCase()));
  const emoji = useCustomEmoji();
  const fmt = (s: string, k: string) => withEmoji(inline(s, k, users, chans, st), emoji);

  const out: ReactNode[] = [];
  text.split(/```/).forEach((part, i) => {
    if (i % 2 === 1) {
      out.push(
        <Text key={`pre${i}`} style={s.pre} selectable>
          {part.replace(/^\n/, "").replace(/\n$/, "")}
        </Text>,
      );
      return;
    }
    part = part.replace(i > 0 ? /^\n/ : /^$/, "").replace(/\n$/, "");
    if (!part) return;
    // Consecutive lines of one kind make one block
    const groups: { kind: "text" | "quote" | "list"; lines: string[] }[] = [];
    for (const line of part.split("\n")) {
      const kind = /^>(?: |$)/.test(line) ? "quote" : LIST.test(line) ? "list" : "text";
      const last = groups[groups.length - 1];
      if (last?.kind === kind) last.lines.push(line);
      else groups.push({ kind, lines: [line] });
    }
    groups.forEach((g, j) => {
      const k = `${i}.${j}`;
      if (g.kind === "quote")
        out.push(
          <View key={k} style={s.quote}>
            <Text style={s.text}>{g.lines.map((l, n) => [n > 0 && "\n", ...fmt(l.replace(/^> ?/, ""), `${k}.${n}`)])}</Text>
          </View>,
        );
      else if (g.kind === "list")
        g.lines.forEach((l, n) => {
          const [, sp, num, body] = LIST.exec(l)!;
          out.push(
            <View key={`${k}.${n}`} style={{ flexDirection: "row", paddingLeft: 4 + Math.floor(sp.length / 2) * 16 }}>
              <Text style={[s.text, { width: 20 }]}>{num ? `${num}.` : "•"}</Text>
              <Text style={[s.text, { flex: 1 }]}>{fmt(body, `${k}.${n}`)}</Text>
            </View>,
          );
        });
      else out.push(<Text key={k} style={s.text} selectable>{g.lines.map((l, n) => [n > 0 && "\n", ...fmt(l, `${k}.${n}`)])}</Text>);
    });
  });
  return <View>{out}</View>;
}

// What a line is made of: plain text and styled pieces
type Node = string | ReactElement;
// :name: in the plain parts of a line becomes the workspace's own emoji
function withEmoji(nodes: Node[], emoji: Record<string, string>): Node[] {
  return nodes.flatMap((n, i) =>
    typeof n !== "string"
      ? [n]
      : n.split(/(:[a-z0-9_+-]{2,32}:)/).map((p, j) => {
          const url = j % 2 ? emoji[p.slice(1, -1)] : undefined;
          return url ? <Image key={`e${i}.${j}`} source={{ uri: url }} style={{ width: 20, height: 20 }} accessibilityLabel={p} /> : p;
        }),
  );
}

const LIST = /^( *)(?:[-•]|(\d+)\.) (.*)$/;
// One token per alternative: code, [text](url), bare url, *bold*, _italic_, ~strike~, @mention, #channel
// _italic_ may hold underscores ("/me renames snake_case"): it ends at an underscore not followed by a letter or digit
// A bare url stops before "<", ">" or '"', as on the web ("<https://x.com>" links just the address)
const TOKEN = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)])|(?<=^|[\s(])\*([^*\n]+)\*|(?<=^|[\s(])_([^\s_](?:[^\n]*?[^\s_])??)_(?![a-z0-9_])|(?<=^|[\s(])~([^~\n]+)~|(?<=^|\s)@([a-z0-9_.-]+)|(?<=^|\s)#([a-z0-9_-]+)/gi;

function inline(s: string, key: string, users: Map<string, Profile>, chans: Set<string>, st: ReturnType<typeof makeInline>): Node[] {
  const out: Node[] = [];
  let last = 0;
  let n = 0;
  for (const m of s.matchAll(TOKEN)) {
    if (m.index! > last) out.push(s.slice(last, m.index));
    last = m.index! + m[0].length;
    const k = `${key}:${n++}`;
    const [, code, ltext, lurl, url, bold, ital, strike, at, hash] = m;
    if (code) out.push(<Text key={k} style={st.code}>{code}</Text>);
    else if (ltext) out.push(<Text key={k} style={st.link} onPress={() => Linking.openURL(lurl)}>{ltext}</Text>);
    else if (url) out.push(<Text key={k} style={st.link} onPress={() => Linking.openURL(url)}>{url}</Text>);
    else if (bold) out.push(<Text key={k} style={{ fontWeight: "700" }}>{inline(bold, k, users, chans, st)}</Text>);
    else if (ital) out.push(<Text key={k} style={{ fontStyle: "italic" }}>{inline(ital, k, users, chans, st)}</Text>);
    else if (strike) out.push(<Text key={k} style={{ textDecorationLine: "line-through" }}>{inline(strike, k, users, chans, st)}</Text>);
    else if (at) {
      // Read the way notifications are: a trailing "." or "-" is punctuation unless it is part of a real username,
      // and @everyone / @here end at a word boundary ("@everyone," and "@here." still mention)
      let name = at;
      while (name && !users.has(name.toLowerCase()) && /[.-]$/.test(name)) name = name.slice(0, -1);
      if (!name || !users.has(name.toLowerCase())) name = /^(everyone|channel|here)(?![a-z0-9_])/i.exec(at)?.[1] ?? "";
      if (name && (users.has(name.toLowerCase()) || /^(everyone|channel|here)$/i.test(name))) {
        const p = users.get(name.toLowerCase());
        out.push(
          <Fragment key={k}>
            {p ? (
              <Text style={st.mention} accessibilityRole="link" onPress={() => router.push(`/member/${p.id}`)}>@{displayName(p)}</Text>
            ) : (
              <Text style={st.mention}>@{name}</Text>
            )}
            {at.slice(name.length)}
          </Fragment>,
        );
      } else out.push(<Fragment key={k}>{m[0]}</Fragment>);
    }
    else if (hash) out.push(chans.has(hash.toLowerCase()) ? <Text key={k} style={st.mention}>#{hash}</Text> : <Fragment key={k}>{m[0]}</Fragment>);
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

const makeInline = (C: Palette) =>
  StyleSheet.create({
    code: { fontFamily: MONO, backgroundColor: C.surface, color: C.codeFg, fontSize: 13 },
    link: { color: C.blue },
    mention: { color: C.mentionFg, backgroundColor: C.mentionBg, fontWeight: "600" },
  });
const makeStyles = (C: Palette) => StyleSheet.create({
  text: { fontSize: 15, color: C.text, lineHeight: 21 },
  pre: { fontFamily: MONO, fontSize: 13, backgroundColor: C.surface, borderWidth: 1, borderColor: C.line, borderRadius: 6, padding: 8, marginVertical: 4 },
  quote: { borderLeftWidth: 4, borderColor: C.lineStrong, paddingLeft: 10, marginVertical: 2 },
});
const useStyles = () => {
  const C = useColors();
  return useMemo(() => makeStyles(C), [C]);
};
