import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Palette } from "@/lib/theme";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { Text } from "@/components/Text";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeyboardHeight } from "@/lib/keyboard";
import { supabase, displayName, meetingEnd, meetingLive, type Channel, type Reaction } from "@/lib/supabase";
import { friendlyError } from "@/lib/errors";
import { useChat } from "@/lib/store";
import { useMessages } from "@/lib/useMessages";
import { useNow } from "@/lib/useNow";
import { dayLabel, timeOf } from "@/lib/format";
import MessageRow from "./MessageRow";
import Composer from "./Composer";
import RowBoundary from "./RowBoundary";
import { useColors } from "./ui";
import { Icon } from "./Icon";
import { isExpoGo, showsPlans } from "@/lib/runtime";
import { joinTyping, sendTyping } from "@/lib/typing";

// A channel's messages (parentId null) or one thread, with a composer. focusId scrolls to that message.
// `channel` is given for one the store doesn't hold (a public channel opened from a link without being in it)
export default function Conversation({ channelId, parentId, focusId, channel }: { channelId: string; parentId: string | null; focusId?: string; channel?: Channel }) {
  const s = useStyles();
  const C = useColors();
  const { uid, me, profiles, memberships, channels, superAdmin, setOpen, markRead, markThreadRead, updateMembership, reload, dmMembers, blocked, setBlocked, plan } = useChat();
  const ch = channels[channelId] ?? channel;
  const member = !!memberships[channelId];
  // The other person in a 1:1 DM, when blocked: neither side can post (the database refuses it too)
  const others = ch?.kind === "dm" ? (dmMembers[channelId] ?? []).filter((id) => id !== uid) : [];
  const blockedPeer = others.length === 1 && blocked.has(others[0]) ? others[0] : null;
  const [joinError, setJoinError] = useState("");
  const [joining, setJoining] = useState(false);
  async function join() {
    if (joining) return;
    setJoining(true);
    setJoinError("");
    const { error } = await supabase.from("channel_members").insert({ channel_id: channelId, user_id: uid });
    if (error) setJoinError(friendlyError(error));
    else await reload();
    setJoining(false);
  }
  // Opening a DM this person closed puts it back in their lists
  const hiddenAt = memberships[channelId]?.hidden_at;
  useEffect(() => {
    if (hiddenAt && !parentId) updateMembership(channelId, { hidden_at: null });
  }, [channelId, hiddenAt, parentId, updateMembership]);
  const { messages, reactions, upsert, loading, loadingOlder, hasMore, loadOlder, toggleReaction } = useMessages(channelId, parentId);
  // On Free the oldest message shown can be where the plan's history starts, not where the conversation does
  const [archived, setArchived] = useState(false);
  const historyDays = plan?.history_days;
  useEffect(() => {
    if (!historyDays || parentId) return;
    let live = true;
    supabase.rpc("has_archived_messages", { p_channel: channelId }).then(({ data }) => live && setArchived(!!data));
    return () => {
      live = false;
    };
  }, [channelId, parentId, historyDays]);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const lastTyped = useRef(0);
  const list = useRef<FlatList>(null);
  // The app root makes room for an open keyboard (lib/keyboard). With it closed the composer has to clear the gesture bar
  // (Android) or home indicator (iOS), which the screen extends under. (On Android the inset itself grows to include an
  // open keyboard, so it is only used while the keyboard is closed.)
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  // Read cursor when the conversation opened, for the "New" divider. While the conversation is open the cursor keeps
  // moving forward as messages are read, so only a move backwards (Mark unread) shows the divider at once.
  const [readAt, setReadAt] = useState(() => memberships[channelId]?.last_read_at ?? "");
  const cursor = memberships[channelId]?.last_read_at ?? "";
  const prevCursor = useRef(cursor);
  useEffect(() => {
    if (cursor && prevCursor.current && cursor < prevCursor.current) setReadAt(cursor);
    prevCursor.current = cursor;
  }, [cursor]);

  // While a conversation is on screen its messages count as read
  useEffect(() => {
    if (parentId) return markThreadRead(parentId);
    setOpen(channelId);
    markRead(channelId);
    return () => setOpen(null);
  }, [channelId, parentId, setOpen, markRead, markThreadRead, messages.length]);

  // Typing indicators: the same broadcast room the web app uses, scoped to this thread or to the channel itself
  // (a thread's keystrokes used to show as typing in the channel, and the channel's in every thread)
  useEffect(() => {
    const leave = joinTyping(channelId, (p) => {
      if (typeof p.user !== "string" || p.user === uid) return;
      if ((typeof p.thread === "string" ? p.thread : null) !== parentId) return;
      const user = p.user;
      setTyping((t) => ({ ...t, [user]: Date.now() }));
    });
    const t = setInterval(() => setTyping((all) => Object.fromEntries(Object.entries(all).filter(([, at]) => Date.now() - at < 4000))), 1000);
    return () => {
      clearInterval(t);
      leave();
    };
  }, [channelId, parentId, uid]);

  const onTyping = useCallback(() => {
    if (Date.now() - lastTyped.current < 2000) return;
    lastTyped.current = Date.now();
    sendTyping(channelId, me.id, parentId);
  }, [channelId, parentId, me.id]);

  // A message from someone ends their typing state
  const newest = messages[0];
  useEffect(() => {
    if (newest) setTyping((t) => (t[newest.user_id] ? Object.fromEntries(Object.entries(t).filter(([id]) => id !== newest.user_id)) : t));
  }, [newest]);

  const byMessage = useMemo(() => {
    const m: Record<string, Reaction[]> = {};
    for (const r of reactions) (m[r.message_id] ??= []).push(r);
    return m;
  }, [reactions]);

  // Jump to a linked message. It may be older than the first page, so earlier pages are loaded until it is there, then
  // the list scrolls once. Loading more history is held back while the jump runs: an older page arriving mid-scroll
  // moved the target out from under it.
  const jumped = useRef<string | null>(null);
  const jumping = useRef(false);
  const focusIndex = focusId ? messages.findIndex((x) => x.id === focusId) : -1;
  useEffect(() => {
    if (!focusId || loading || jumped.current === focusId) return;
    if (focusIndex < 0) {
      jumping.current = true;
      if (!hasMore && !loadingOlder) jumping.current = false; // not in this conversation (deleted, or no access)
      // A short pause between pages, so a failing connection retries gently instead of in a tight loop
      const more = hasMore && !loadingOlder ? setTimeout(loadOlder, 250) : undefined;
      return () => clearTimeout(more);
    }
    jumped.current = focusId;
    jumping.current = true;
    const t = setTimeout(() => list.current?.scrollToIndex({ index: focusIndex, viewPosition: 0.5, animated: true }), 300);
    // Let the scroll (and any re-layout it triggers) settle before history paging resumes
    const done = setTimeout(() => (jumping.current = false), 1500);
    return () => {
      clearTimeout(t);
      clearTimeout(done);
    };
  }, [focusId, loading, focusIndex, hasMore, loadingOlder, loadOlder]);

  // "New messages" / jump-to-latest: the list is inverted, so offset 0 is the newest message
  const offset = useRef(0);
  const [away, setAway] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = e.nativeEvent.contentOffset.y;
    const far = offset.current > 400;
    setAway((a) => (a === far ? a : far));
    if (offset.current < 80) setUnseen((n) => (n ? 0 : n));
  }, []);
  const seenNewest = useRef<string | null>(null);
  useEffect(() => {
    // The first load only sets the baseline; later arrivals from other people count while the reader is up in history
    if (seenNewest.current && newest && newest.id !== seenNewest.current && newest.user_id !== uid && offset.current > 80) setUnseen((n) => n + 1);
    if (newest) seenNewest.current = newest.id;
  }, [newest, uid]);
  const jumpToLatest = () => {
    list.current?.scrollToOffset({ offset: 0, animated: true });
    setUnseen(0);
  };

  if (loading) return <ActivityIndicator style={{ flex: 1 }} />;
  const typers = Object.keys(typing).map((id) => displayName(profiles[id]));

  return (
    <View style={{ flex: 1, backgroundColor: C.bg, paddingBottom: keyboard > 0 ? 0 : insets.bottom }}>
      {!parentId && <MeetingBanner channelId={channelId} />}
      <View style={{ flex: 1 }}>
      <FlatList
        ref={list}
        inverted
        data={messages}
        keyExtractor={(m) => m.id}
        onEndReached={() => !jumping.current && loadOlder()}
        onEndReachedThreshold={0.3}
        onScroll={onScroll}
        scrollEventThrottle={100}
        ListFooterComponent={loadingOlder ? <ActivityIndicator style={{ marginVertical: 12 }} /> : archived && !loading && !hasMore ? <Text style={s.day}>Messages older than {plan?.history_days} days are archived{showsPlans ? " on the Free plan and come back on Pro ($5 per user a month)" : ""}. Nothing is deleted.</Text> : undefined}
        // The target wasn't measured yet (rows differ in height): scroll to where it should be, then ask again once the rows around it exist
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          list.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
          setTimeout(() => list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false }), 300);
        }}
        renderItem={({ item, index }) => {
          const older = messages[index + 1];
          const newDay = !older || dayLabel(older.created_at) !== dayLabel(item.created_at);
          const isNew = !parentId && readAt && item.created_at > readAt && (!older || older.created_at <= readAt) && item.user_id !== uid;
          // Consecutive messages from one person within 5 minutes share a header
          const grouped = !newDay && !isNew && older.user_id === item.user_id && !older.bot_name && !item.bot_name && Date.parse(item.created_at) - Date.parse(older.created_at) < 300_000;
          return (
            <View style={item.id === focusId && s.focus}>
              {newDay && <Text style={s.day}>{dayLabel(item.created_at)}</Text>}
              {isNew && (
                <View style={s.newRow}>
                  <View style={s.newLine} />
                  <Text style={s.newText}>New</Text>
                </View>
              )}
              <RowBoundary>
                <MessageRow msg={item} grouped={grouped} inThread={!!parentId} reactions={byMessage[item.id] ?? []} onReact={(e) => toggleReaction(item, e, uid)} />
              </RowBoundary>
              {parentId && item.id === parentId && messages.length > 1 && (
                <Text style={s.replyCount}>
                  {messages.length - 1} {messages.length === 2 ? "reply" : "replies"}
                </Text>
              )}
            </View>
          );
        }}
      />
      {/* Outside the list: an inverted list flips its empty component too (both axes on Android), which mirrored this text */}
      {!loading && messages.length === 0 && (
        <View style={s.emptyWrap} pointerEvents="none">
          <Text style={s.empty}>No messages yet. Say hello</Text>
        </View>
      )}
      {(unseen > 0 || away) && (
        <Pressable onPress={jumpToLatest} style={s.latest}>
          <Icon name="arrow-down" size={14} color={C.onBlue} />
          <Text style={s.latestText}>{unseen > 0 ? `${unseen} new ${unseen === 1 ? "message" : "messages"}` : "Jump to latest"}</Text>
        </Pressable>
      )}
      </View>
      <Text style={s.typing}>{typers.length ? `${typers.join(", ")} ${typers.length > 1 ? "are" : "is"} typing…` : " "}</Text>
      {ch?.archived ? (
        <View style={s.notice}>
          <Icon name="archive" size={15} color={C.muted} />
          <Text style={{ color: C.muted, flex: 1 }}>This channel is archived. You can read its history, but no one can post.</Text>
        </View>
      ) : ch && !member ? (
        <View style={s.notice}>
          <Text style={{ color: C.muted, flex: 1 }}>
            {superAdmin ? "You're viewing this as a super admin. You aren't a member, so you can read but not post." : `You're viewing #${ch.name}. Join to post and get its notifications.`}
          </Text>
          {!superAdmin && (
            <Text onPress={join} style={s.join}>
              {joining ? "Joining…" : "Join"}
            </Text>
          )}
          {!!joinError && <Text style={{ color: C.red, width: "100%" }}>{joinError}</Text>}
        </View>
      ) : blockedPeer ? (
        <View style={s.notice}>
          <Text style={{ color: C.muted, flex: 1 }}>You blocked {displayName(profiles[blockedPeer])}. Unblock them to send a message.</Text>
          <Text onPress={() => setBlocked(blockedPeer, false)} style={s.join} accessibilityRole="button">
            Unblock
          </Text>
        </View>
      ) : plan && !plan.can_post ? (
        <View style={s.notice}>
          <Text style={{ color: C.muted, flex: 1 }}>This workspace has more members than its limit, so you can read but not post. Its owner can remove members{showsPlans ? " or upgrade to Pro" : ""}.</Text>
        </View>
      ) : (
        <Composer channelId={channelId} parentId={parentId} onSent={upsert} onTyping={onTyping} />
      )}
    </View>
  );
}

// Strip at the top while one of this conversation's meetings is live or starts within 15 minutes
function MeetingBanner({ channelId }: { channelId: string }) {
  const s = useStyles();
  const C = useColors();
  const { meetings } = useChat();
  const now = useNow(15_000);
  const m = meetings.find((x) => x.channel_id === channelId && !x.cancelled_at && Date.parse(x.starts_at) - 15 * 60_000 <= now && now < meetingEnd(x));
  if (!m) return null;
  const live = meetingLive(m, now);
  return (
    <View style={s.banner}>
      <Icon name="calendar" size={15} color={C.text} />
      <Text style={{ flex: 1 }} numberOfLines={1}>
        <Text style={{ fontWeight: "700" }}>{m.title}</Text>
        {live ? ` is happening now · until ${timeOf(new Date(meetingEnd(m)).toISOString())}` : ` starts at ${timeOf(m.starts_at)}`}
      </Text>
      {live && !isExpoGo && (
        <Text onPress={() => router.push(`/call/${channelId}`)} style={s.join}>
          Join
        </Text>
      )}
    </View>
  );
}

const makeStyles = (C: Palette) => StyleSheet.create({
  banner: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: C.blueLight, paddingHorizontal: 14, paddingVertical: 8 },
  join: { backgroundColor: C.blue, color: C.onBlue, fontWeight: "700", paddingHorizontal: 12, paddingVertical: 4, borderRadius: 6, overflow: "hidden" },
  notice: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, padding: 14, margin: 8, borderRadius: 12, backgroundColor: C.surface },
  day: { textAlign: "center", color: C.muted, fontSize: 12, fontWeight: "600", marginVertical: 10 },
  emptyWrap: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, justifyContent: "flex-end" },
  empty: { textAlign: "center", color: C.muted, padding: 30 },
  typing: { fontSize: 12, color: C.muted, paddingHorizontal: 14, height: 16 },
  focus: { backgroundColor: C.amberBg },
  newRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, marginTop: 8 },
  newLine: { flex: 1, height: 1, backgroundColor: C.red },
  newText: { color: C.red, fontSize: 12, fontWeight: "700", marginLeft: 6 },
  latest: { position: "absolute", bottom: 10, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: C.blue, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 8 },
  latestText: { color: C.onBlue, fontWeight: "700", fontSize: 13 },
  replyCount: { color: C.muted, fontSize: 12, paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: 1, borderColor: C.line },
});
const useStyles = () => {
  const C = useColors();
  return useMemo(() => makeStyles(C), [C]);
};
