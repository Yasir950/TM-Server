# Meetings

A meeting is a [Meet call](huddles-and-calls.md) booked for a set time in a channel or DM. When it starts, every invitee's
app rings them with the same incoming-call dialog as a direct call, and a "starting now" message is posted in the
conversation. Meetings are available on every plan ("Scheduled meetings" is enabled for Free, Pro and Enterprise in
[plans.ts](../src/lib/plans.ts)), and work on web, desktop and mobile.

## What users can do

### Schedule

Entry points: **Schedule** on the Meetings view, the schedule action in a channel/DM header
([ChannelView.tsx](../src/components/chat/ChannelView.tsx) opens `ScheduleMeeting` with that conversation preselected), and on
mobile the [schedule](../mobile/app/schedule.tsx) screen (`?c=<channelId>` preselects the conversation).

The "Schedule a meeting" form has:

| Field | Rules |
| --- | --- |
| Title | Required, max 200 chars |
| Date, time | Defaults to the next half hour at least 15 minutes away; must not be in the past (client allows 1 minute of slack, server 5 minutes) |
| Duration | 15, 30, 45, 60, 90 or 120 min in the UI (server allows 5-480) |
| Where | "New Meet with the people invited" (creates or reuses a DM via `get_or_create_dm`), or any non-archived conversation you are a member of |
| Invite | Search by name. Eligible: DM members; private channel members; for a public channel, its members or any non-guest. "Invite everyone here" fills in all members of a DM/private channel. At least one invitee is required |
| Agenda or notes | Optional, max 2000 chars |

An error under the form ("Pick a start time in the future", "Invite at least one person", or one from the server) is cleared as
soon as any field changes; **Schedule** checks again.

On success a message from the "Meetings" bot is posted: "📅 Scheduled *Title* for <when> (<n> min). Everyone invited will be
called when it starts." The `<when>` label (e.g. "Mon, Dec 22, 3:30 PM PST") is built by the server from `p_starts_at` in the
organizer's time zone, which the web client sends as `p_time_zone` (the browser's IANA zone); an unknown or missing zone falls
back to UTC. Invitees are mentioned.

### Meetings view

`MeetingsView` (sidebar view `"meetings"`) lists meetings you are invited to: upcoming and live first, then a "Past and
cancelled" section. Each card shows the date, time range, place ("Direct call" or `#channel`), organizer, description,
up to 8 invitee avatars (accepted get a green dot, declined are greyed out) and "N going", which counts only people who
accepted (the organizer always has); hovering lists every invitee with "going", "declined" or "no reply yet".

- **Going / Decline**: invitees other than the organizer can respond until the meeting ends (`respond_meeting`). The server
  also refuses responses to cancelled or ended meetings and from the organizer.
- **Cancel meeting**: organizer only, after a confirmation. Posts "🚫 Cancelled *Title*" with invitees mentioned.
- **Join**: shown while live; joins the conversation's call and opens the conversation if you can see it.
- Cards refresh every 15 seconds so live and past states change on time.

### Banner and ringing

- `MeetingBanner` shows under a conversation's header from 15 minutes before start until the end ("starts at 10:00" or
  "is happening now · until 10:30", with **Join** while live). It is hidden while you are in that call.
- 5 minutes before start each invitee (not declined, meeting not cancelled) gets a chime and a system notification
  "<title> starts at <time>" (web/desktop, when notifications are allowed and not in DND).
- From the start time until the earlier of the meeting end or 10 minutes after start, invitees are rung once per browser
  (keys `tm:meeting:soon:<id>` and `tm:meeting:ring:<id>` in localStorage). The dialog reads "Scheduled Meet starting", shows
  the organizer and how many have joined, and keeps ringing while no one has joined yet. The desktop app shows its ring window.
- The organizer is not rung by their own meeting: they get a chime and a 30-second toast "<title> is starting · Your meeting ·
  click to join the call" instead (and their 5-minute heads-up says they'll be reminded to join). The mobile app still rings
  the organizer.
- Starting an ad-hoc call in a conversation with a live meeting does not ring everyone again.

## How it works

```mermaid
sequenceDiagram
  participant O as Organizer client
  participant DB as Postgres
  participant I as Invitee client
  O->>DB: rpc schedule_meeting(...)
  DB-->>DB: insert meetings, meeting_invitees, "Scheduled" message
  DB-->>I: realtime change on meetings / meeting_invitees
  I->>I: reloadMeetings(); 5-second timer checks start times
  Note over I: start - 5 min: chime + notification
  Note over I: start: setRing({meeting}) -> IncomingHuddle
  I->>DB: rpc fire_meetings() every 30 s (or pg_cron every minute)
  DB-->>DB: post "is starting now" once, set started_at
```

- [store.tsx](../src/components/chat/store.tsx) loads `meetings` with `meeting_invitees(user_id, response)` and
  `channels(name, kind, company_id)`, subscribes to postgres changes on both tables (channel `meetings`), and filters to the
  current company.
- The heads-up and ring logic runs client-side every 5 seconds (`HEADS_UP = 5 min`, `RING_WINDOW = 10 min`). There is no
  server-side ring push for meetings; only clients that are open ring.
- `fire_meetings()` is called by each client every 30 seconds (it only processes meetings the caller is invited to) and by
  pg_cron (`tm-meetings`, every minute) where the extension exists. Rows use `for update skip locked`, so the announcement is posted once.
- Helpers `meetingEnd` / `meetingLive` live in [supabase.ts](../src/lib/supabase.ts).

## Data model

Defined in [20261102060000_meetings.sql](../supabase/migrations/20261102060000_meetings.sql); `schedule_meeting`,
`respond_meeting` and `fire_meetings` were replaced in [20261223050000_p2_meetings_calls.sql](../supabase/migrations/20261223050000_p2_meetings_calls.sql).

### `meetings`

| Column | Notes |
| --- | --- |
| `id` | uuid PK |
| `channel_id` | conversation whose call is used; cascade delete |
| `title` | 1-200 chars after trim |
| `description` | max 2000 chars, default '' |
| `starts_at` | timestamptz |
| `duration_minutes` | 5-480, default 30 |
| `created_by` | organizer, defaults to `auth.uid()` |
| `started_at` | set by `fire_meetings()` once announced |
| `cancelled_at` | set by `cancel_meeting()` |

Indexes: `meetings_due_idx` (partial, not started and not cancelled), `meetings_channel_idx`.

### `meeting_invitees`

PK `(meeting_id, user_id)`; `response` is `pending`, `accepted` or `declined`. The organizer is always an invitee with `accepted`.

### Security

- RLS select: `meetings` readable if `is_invited(id)` or `can_read(channel_id)`; invitees readable on the same basis via the meeting.
- No insert/update/delete policies: all writes go through security-definer RPCs.
- Both tables are in the `supabase_realtime` publication.

### RPCs

| Function | Behaviour |
| --- | --- |
| `schedule_meeting(p_channel, p_title, p_starts_at, p_duration, p_invitees, p_description, p_when_label, p_time_zone)` | Caller must be a member; channel not archived; start no more than 5 minutes in the past; every invitee must be an active company member who is a channel member, or a non-guest for a public channel. Inserts the meeting and invitees, posts the "Scheduled" message with the time formatted server-side in `p_time_zone` (UTC if missing/unknown). `p_when_label` is still accepted for older clients but ignored. Returns the id |
| `respond_meeting(p_id, p_response)` | `accepted` or `declined`, only for your own invite; refused for a cancelled or ended meeting and for the organizer ("cancel it instead") |
| `cancel_meeting(p_id)` | Organizer only, once; posts the "Cancelled" message |
| `fire_meetings()` | First runs `close_stale_calls()` (see [Huddles and calls](huddles-and-calls.md)), then posts "📞 *Title* is starting now…" mentioning non-declined invitees, unless the meeting already ended (then it is closed silently). Sets `started_at`. Returns the count |
| `is_invited(mid)` | RLS helper |

## Configuration

Optional: enable `pg_cron` before running the migration so announcements are posted even when no invitee has the app open.
Without it, the first invitee client to open after the start time posts the announcement.

## Platform differences

- **Web/desktop**: `MeetingsView`, `ScheduleMeeting`, `MeetingBanner` in [Meetings.tsx](../src/components/chat/Meetings.tsx).
- **Mobile**: [meetings.tsx](../mobile/app/meetings.tsx) and [schedule.tsx](../mobile/app/schedule.tsx) are ports of the web
  components with the same RPCs; durations use a segmented control (15m to 2h). The mobile schedule screen still sends only
  `p_when_label` and no `p_time_zone`, so meetings scheduled from the phone are announced in UTC. Meeting rings are handled in
  [calls-impl.tsx](../mobile/lib/calls-impl.tsx) once per device (development builds only), and the mobile store also calls `fire_meetings`.

## Code map

- [Meetings.tsx](../src/components/chat/Meetings.tsx): schedule form, meeting cards, list view, banner, `useNow`.
- [store.tsx](../src/components/chat/store.tsx): loading, realtime, heads-up/ring timer, `fire_meetings` polling.
- [Huddle.tsx](../src/components/chat/Huddle.tsx): `IncomingHuddle` renders the meeting ring.
- [ChannelView.tsx](../src/components/chat/ChannelView.tsx): banner and schedule entry point.
- [mobile/app/meetings.tsx](../mobile/app/meetings.tsx), [mobile/app/schedule.tsx](../mobile/app/schedule.tsx): mobile screens.
- [20261102060000_meetings.sql](../supabase/migrations/20261102060000_meetings.sql): schema, RLS, RPCs, cron.
- [20261223050000_p2_meetings_calls.sql](../supabase/migrations/20261223050000_p2_meetings_calls.sql): server-side time label, `respond_meeting` checks.

## Limitations and notes

- No recurring meetings, no editing after scheduling (only cancel), and no calendar (ICS) export.
- Rings are client-side only: an invitee whose app is closed is not rung by push for a meeting, only by the "starting now" message notification.
- Invitee eligibility is checked at scheduling time only; someone who later leaves the channel stays invited.
- Meetings scheduled from the mobile app are labelled in UTC (it doesn't send `p_time_zone` yet).
- The client form and server disagree slightly on the past-time tolerance (1 vs 5 minutes) and on duration range (UI list vs 5-480).
