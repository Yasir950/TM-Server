# Huddles and calls (Meet)

Workchime's voice/video calls are branded **Meet** (`CALL = "Meet"` in [brand.ts](../src/lib/brand.ts)); the code calls them
"huddles". Any channel or DM can have one live call. Calls are peer-to-peer mesh WebRTC: Supabase Realtime carries
signalling, presence and rings, and no media server is involved. Calls work in the web app, the Electron desktop app
(own call window, ring window, screen picker) and the native mobile app (development/EAS builds only, not Expo Go).

## What users can do

- **Start or join a call** from the channel/DM header (the phone button for voice, the camera button to
  join with video on, or the green "Join" pill when one is running,
  [ChannelView.tsx](../src/components/chat/ChannelView.tsx)), from a member card ([Company.tsx](../src/components/chat/Company.tsx)
  opens a DM and calls it) or from a meeting ([Meetings](meetings.md)).
- **Ringing.** Starting a call that is not already running rings everyone else in the conversation: the DM members, or all
  `channel_members` of a channel. The caller hears a ringback tone and sees "Calling…" while those rings last (up to 30
  seconds); after that the call stays open, stops ringing and shows "No answer". If everyone rung declines before anyone
  answers, the ringback stops at once and the call shows "Declined". With nobody to ring (a channel with no other members,
  or a live meeting already calling everyone) there is no ringback or "Calling…": the call just waits for others to join.
  If a scheduled meeting in that channel is live, the meeting's own ring is used instead.
- **Incoming call dialog** (`IncomingHuddle`): avatar, "X is calling you" / channel name / "Scheduled Meet starting", with
  Answer and Decline. Rings for 30 seconds, plays a ringtone (silent in DND), flashes the tab title, and stops at once if the
  caller hangs up. Declining tells the caller ("X declined").
- **In the call:** mute/unmute, camera on/off, share screen (desktop browsers only), raise/lower hand (with a sound for
  others), emoji reactions (👍 ❤️ 😂 🎉 👏 😮 🙏 🔥), pin a person or screen to the main stage, full screen, add people (search
  members, "Invite" rings them, "Ringing…" while pending), minimize to a draggable floating box (position stored in
  `localStorage["tm:huddle-pos"]`; until it is dragged it docks bottom-left, or just above the composer where it would cover
  the composer's controls, shortened on a short window), and leave. A speaking indicator shows who is talking. Starting a screen share
  automatically expands the call for others and focuses the screen.
- **In-call indicator:** a green phone icon next to anyone currently in any call in the workspace
  ([InCall.tsx](../src/components/chat/InCall.tsx)); it never reveals which call.
- **Call summary:** when the last person leaves, a message with a `call` block is posted: "Call ended · <length>" or
  "Missed call" if nobody else joined. If the last person closed the tab (or every client crashed), the server posts the
  same card once nobody has been back for 90 seconds (`close_stale_calls`, below).
- **Reconnecting.** A dropped realtime connection or a peer whose presence vanished shows "Reconnecting…" in the status and
  an amber banner ("Connection lost. Reconnecting…" / "Someone's connection dropped. Reconnecting…") until it recovers.
- **One call per person.** Joining in another tab hands the call over quietly; the other tab shows a "Meet open elsewhere"
  bar (`HuddleElsewhere`) with *Move the call to this tab* and *Leave*; like the docked call box, it sits just above the composer instead of covering its buttons. Joining on another device moves the call there with
  a "Meet moved" toast. A reload within 60 seconds rejoins the same call with the same mute state.

### Plan limits

`plans.max_call_participants` caps people per call. `setHuddle` refuses to join a full call with "This call is full. The
<plan> plan allows up to N people…" (plus an upgrade hint on Free). The server enforces the same cap: `join_call` raises the
same message when the call has no room (the call closes with an alert), and Realtime authorization refuses the call's
`huddle:<channel>` room to anyone `call_has_room` rejects.

| Plan | max_call_participants |
| --- | --- |
| Free | 3 (30 minutes for group calls; 1:1 has no limit) |
| Pro | 100 (`call_capacity()` allows 10 until there is a media server) |

Values from [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql); see [Plans and billing](plans-and-billing.md).

## How it works

### Two realtime rooms

| Room | Presence key | Carries |
| --- | --- | --- |
| `huddles` (workspace-wide, opened by `ChatProvider` in [store.tsx](../src/components/chat/store.tsx)) | user id; each tab/device tracks `{ channel, tab, at }` | Who is in which call (`huddles` map), and broadcasts `ring`, `decline`, `cancel`, `ring-handled`, `leave-call` |
| `huddle:<channelId>` (per call, opened by [Huddle.tsx](../src/components/chat/Huddle.tsx)) | `<userId>:<tab><n>` with `{ muted, sharing, camera, hand, since, people }` | Broadcasts `signal` (SDP/ICE addressed `to` a key) and `react` |

### Media and signalling

1. On mount, `Huddle` fetches ICE servers (`/api/turn`) while asking for the microphone (echo cancellation, noise
   suppression, AGC). Without a mic the user can still listen and share.
2. On presence `sync`, for each other participant not yet connected, **only the lower key offers**, so two peers never offer at once.
3. Each `RTCPeerConnection` gets three fixed transceivers `[audio (mic), video (screen), video (camera)]`. Mute, camera and
   screen share swap tracks with `replaceTrack`, so the connection is negotiated once and never mid-call.
4. Signalling steps per peer run on a promise chain so they stay ordered. When `connectionState` becomes `failed`, the offering
   side restarts ICE (at most every 5 seconds); a connection found `failed`/`disconnected` on the next presence sync is restarted too.
   Each connection carries a random `cid` in its signals, so a fresh connection from a peer (after a drop) replaces the old one;
   a `reset` signal asks the other side to drop its connection and have the lower key dial again. Older clients and mobile send neither.
5. A presence `leave` drops a peer only when the key has no presences left (re-tracking state shows up as leave+join). Peers that
   send a `cid` are kept for a 15-second grace period (a short realtime outage looks like leaving); a deliberate leave broadcasts
   `bye` so others drop the peer at once. Peers without a `cid` (older clients, mobile) are dropped immediately.
6. The earliest `since` across presence is the call start; `people` accumulates attendees so the last person out can log them all.
7. Before subscribing, the web client calls `join_call(p_channel, p_key)` (key = its presence key) and repeats it every 20 seconds
   as a heartbeat. Leaving calls `leave_call`; on `pagehide` the tab broadcasts `bye` and sends `leave_call` with a `keepalive`
   fetch (`p_alone = true` when it was the last one in), so the server can log the call if nobody returns.

### Rings

- `ringHuddle(channelId, to)` broadcasts `ring` on `huddles` and calls RPC `push_ring(p_channel, p_to)` for closed apps.
  Each callee is tracked in `rung` for 30 s (exposed as `ringing`).
- Hanging up before anyone answered broadcasts `cancel` and calls `push_cancel_ring`, which turns the push into a missed call.
- Answering or declining calls `ringHandled()`: broadcast `ring-handled` to the user's own devices plus RPC
  `push_ring_handled`, so closed browsers/phones stop ringing. Declines in one tab also go to other tabs via `BroadcastChannel("tm:call:<uid>")`.
- A ring is ignored if the user is already in that call here or on another device.
- When the window is not focused (web), a `requireInteraction` system notification "X is calling you" is shown; desktop instead
  calls `window.workchime.ring(...)` for its ring window and handles Answer/Decline via `onRingAction`.
- Scheduled meetings ring in the same dialog (see [Meetings](meetings.md)).

### Call window (desktop)

In Electron (`window.workchime` present, not a touch device), the call opens in a separate window: `window.open("/call",
"tm-call")` loads [public/call.html](../public/call.html) (a placeholder with `data-call-window`), then `dressCallWindow` copies the
app's stylesheets in and the call UI is rendered into it with a React portal. Elsewhere the call opens full-screen in the app
and "Back to chats" shrinks it to the floating box. See [Desktop app](desktop-app.md) for the ring window and screen picker.

### Mobile

[calls-impl.tsx](../mobile/lib/calls-impl.tsx) reimplements the same protocol with `react-native-webrtc` (same rooms, same
three transceivers, same lower-key-offers rule, same `logCall` message shape; it does not call `join_call`, so mobile
participants are not counted toward the server-side cap and don't get the server-posted summary) and `react-native-incall-manager` for ringtone and
speakerphone. Extra controls: speaker toggle and flip camera. [calls.tsx](../mobile/lib/calls.tsx) loads it only when
`supportsNativeCalls` (not Expo Go, native WebRTC module present); otherwise a no-op call state is returned and
[app/call/[id].tsx](../mobile/app/call/[id].tsx) shows "Calls are unavailable in Expo Go".

Lock-screen rings ([callkit.ts](../mobile/lib/callkit.ts), loaded from `index.js` before the app so it runs headless):

- **iOS:** PushKit VoIP push, reported to CallKit natively in `AppDelegate` (patched by [withVoip.js](../mobile/plugins/withVoip.js));
  the channel id is the CallKit call UUID. Answering in the app hands the audio session to CallKit.
- **Android:** a data-only push wakes a background task that shows a full-screen notifee notification with Answer/Decline over
  the lock screen (`showWhenLocked`, `turnScreenOn`). During a call a microphone-type foreground service ("call in progress",
  with Hang up) keeps the mic alive in the background.
- Declining from the system screen needs no running app: it uses Realtime's REST broadcast and the `push_ring_handled` RPC.

Screen sharing from the phone: Android uses react-native-webrtc's MediaProjection service (started only after consent); iOS uses
a ReplayKit Broadcast Upload extension in [targets/broadcast](../mobile/targets/broadcast) (`WorkchimeBroadcast`, app group
`group.app.workchime.mobile`), which forwards every third frame over a socket to the app.

Push delivery (Web Push, Expo, APNs VoIP) is documented in [Notifications](notifications.md).

## Data model

Live call state (media, mute, hands) lives in Realtime presence. The server keeps a small record of who is in each call,
written only by the RPCs below (RLS on, no direct grants). The summary is a row in `messages`
(`blocks: [{ type: "call", duration, people }]`).

| Object | Purpose | Migration |
| --- | --- | --- |
| `plans.max_call_participants` | Per-call participant cap | [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql) |
| `call_participants` (`channel_id`, `key`, `user_id`, `joined_at`, `seen_at`) | One row per joined web tab, kept fresh by heartbeats; rows older than 45 s don't count | [20261223050000_p2_meetings_calls.sql](../supabase/migrations/20261223050000_p2_meetings_calls.sql) |
| `call_sessions` (`channel_id` PK, `started_at`, `people`, `last_user`, `closed_at`) | The running call per conversation: start, attendees, who left last | same |
| `call_has_room(p_channel)` | True when the caller is already in the call or fewer other people than the plan allows are | same |
| `join_call(p_channel, p_key)` | Join / 20-second heartbeat. Requires `can_read`, key must start with `<uid>:`; takes an advisory lock per call so two people can't take the last place; runs `close_stale_calls`, raises "This call is full…" when `call_has_room` is false | same |
| `leave_call(p_channel, p_key, p_alone)` | Removes the tab; `p_alone` marks the session closed for `close_stale_calls` to log | same |
| `close_stale_calls()` | Posts "Call ended · <length>" / "Missed call" for calls nobody has been in for 90 s, unless a call card was already posted since the call started; run from `fire_meetings()` (clients poll it every 30 s, pg_cron every minute). Not callable by clients | same |
| `can_use_topic` (`huddle:<channel>`) | Realtime authorization for the call room: `can_read(channel) and call_has_room(channel)` | same |
| `push_ring(p_channel, p_to)` | Push a ring to closed apps | [20261103000000_push_notifications.sql](../supabase/migrations/20261103000000_push_notifications.sql) |
| `push_cancel_ring(p_channel, p_to)` | Caller hung up: replace ring with missed call (same tag `huddle:<channel>`). Requires membership; only active company members, not the caller | [20261103010000_cancel_ring.sql](../supabase/migrations/20261103010000_cancel_ring.sql) |
| `push_ring_handled(p_channel, p_answered)` | Answered/declined: push only to the caller's own devices | [20261110000000_ring_handled.sql](../supabase/migrations/20261110000000_ring_handled.sql) |
| `device_tokens.device_id`, platform `ios_voip`, `save_device_token(token, platform, device)`, `push_to` | VoIP tokens per installation so an iPhone rings via CallKit and not twice | [20261112000000_voip_push.sql](../supabase/migrations/20261112000000_voip_push.sql) |

## API routes

### `GET /api/turn`

[route.ts](../src/app/api/turn/route.ts). Auth: `Authorization: Bearer <supabase access token>` (verified with `auth.getUser`), else 401.
Returns `{ iceServers: RTCIceServer[] }` with `Cache-Control: private, no-store`. The first configured provider wins:

1. Cloudflare TURN: generates credentials with a 12-hour TTL and strips port-53 URLs (browsers block them).
2. Metered: fetches credentials from `https://<domain>/api/v1/turn/credentials`.
3. Neither configured: `{ iceServers: [] }`. Provider error: 502 `{ iceServers: [], error: "turn_unavailable" }`.

The client always prepends Google STUN servers and the optional static `NEXT_PUBLIC_TURN_*` relay.

## Configuration

| Variable | Used by | Purpose |
| --- | --- | --- |
| `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_API_TOKEN` | `/api/turn` | Cloudflare TURN credentials |
| `METERED_TURN_DOMAIN`, `METERED_TURN_API_KEY` | `/api/turn` | Metered Open Relay credentials |
| `NEXT_PUBLIC_TURN_URL` (comma-separated), `NEXT_PUBLIC_TURN_USERNAME`, `NEXT_PUBLIC_TURN_CREDENTIAL` | Huddle.tsx | Static self-hosted TURN relay (credentials are public) |
| `EXPO_PUBLIC_WEB_URL` | mobile | Base URL for `/api/turn` from the phone |
| `APNS_*` | `/api/push/send` | iOS VoIP pushes; see [Notifications](notifications.md) |

Without any TURN, calls between users behind strict NATs/firewalls will fail to connect.

## Platform differences

| | Web | Desktop | Mobile |
| --- | --- | --- | --- |
| Call UI | Full-screen in app, minimizable box | Separate `tm-call` window | `/call/[id]` screen plus in-call bar |
| Screen share | `getDisplayMedia` (not on touch devices/iOS) | Custom picker | Android MediaProjection; iOS ReplayKit extension |
| Incoming ring when closed | Web Push via service worker | Tray app stays running; ring window | CallKit (iOS) / full-screen notification (Android) |
| Full screen | Yes (not on phones) | Yes | n/a |

## Code map

- [Huddle.tsx](../src/components/chat/Huddle.tsx): call UI, WebRTC mesh, call window, `HuddleElsewhere`, `InvitePeople`, `IncomingHuddle`, tones, `logCall`.
- [20261223050000_p2_meetings_calls.sql](../supabase/migrations/20261223050000_p2_meetings_calls.sql): `call_participants`, `call_sessions`, `join_call`, `leave_call`, `close_stale_calls`, `can_use_topic`.
- [store.tsx](../src/components/chat/store.tsx): `huddles` room, rings, `setHuddle` (plan cap, cancel, auto-ring), `inviteToHuddle`, `dismissRing`, tab handoff, `RESUME_KEY`.
- [InCall.tsx](../src/components/chat/InCall.tsx): in-call phone indicator.
- [public/call.html](../public/call.html): blank page for the desktop call window.
- [api/turn/route.ts](../src/app/api/turn/route.ts): TURN credentials.
- [mobile/lib/calls.tsx](../mobile/lib/calls.tsx), [calls-impl.tsx](../mobile/lib/calls-impl.tsx): mobile call provider.
- [mobile/lib/callkit.ts](../mobile/lib/callkit.ts): CallKit / Android full-screen call / ongoing-call service.
- [mobile/components/NativeCallScreen.tsx](../mobile/components/NativeCallScreen.tsx), [CallOverlays.tsx](../mobile/components/CallOverlays.tsx): mobile call screen, incoming sheet and in-call bar.
- [mobile/plugins/withVoip.js](../mobile/plugins/withVoip.js), [mobile/targets/broadcast](../mobile/targets/broadcast): native config.

## Limitations and notes

- Mesh topology: each participant uploads its media to every other one, which is why the cap is 10. There is no SFU and no recording.
- The participant cap is enforced on the server (`join_call`, `call_has_room` in Realtime authorization) for web clients. The mobile
  app doesn't register with `join_call`, so mobile participants aren't counted toward the cap.
- The call summary message is written by whichever client sees itself last in presence; if that client closes or crashes, the server
  posts it after 90 seconds (web calls only).
- Rings to a channel go to all channel members, including those who may be offline; the 30-second window is client-side.
- Mobile calls require a development or EAS build; in Expo Go they are disabled entirely.
